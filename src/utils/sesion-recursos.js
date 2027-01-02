/**
 * `/recursos` CON SESIÓN (encargo 17 de BiblioLud, 30-dic).
 *
 * El árbol CDU (portadas, ficheros, libros HTML, imágenes de las notas de lectura) se servía SIN sesión: sabiendo
 * la ruta, cualquiera llegaba a todo. Un <img>, un <audio> o el lector de PDF no pueden mandar `Authorization`, así
 * que la sesión viaja aquí en una COOKIE (`recursos_sesion`), que ponen POST /api/login y GET /api/yo y quita
 * POST /api/logout. La cookie lleva un testigo DERIVADO del de sesión (auth·testigoRecursos), que no vale para la
 * API. Lo que deja pasar la puerta, por orden:
 *
 *   1. El testigo `?s=` de un ENLACE COMPARTIDO que cubre el documento de esa carpeta (la vista pública por QR lo
 *      pone en sus portadas y ficheros): sin él la vista compartida se quedaría sin imágenes.
 *   2. La cookie (o `Authorization: Bearer`, para quien pida con fetch). Sin ninguna → 401 (no 404 ni una página:
 *      así un cliente distingue «sesión caducada» de «no existe»).
 *   3. Para un INVITADO, además (R-7) → 403: los sidecars `registro.json`/`registro.marc.xml` (copia de la ficha,
 *      con marcas personales), el material «solo admin», las carpetas de las fichas ocultas por el filtro NSFW (si
 *      no tiene permiso) y las imágenes de las notas de lectura de OTRA cuenta.
 *
 * `RECURSOS_CON_SESION=0` (config.js / .env) vuelve a lo anterior (público) sin desplegar: las cookies se siguen
 * poniendo, solo no se exigen. Los clientes lo saben por `recursos_con_sesion` en /api/version y /api/yo.
 *
 * Saber de qué documento es una ruta cuesta una consulta (índice de `ruta_base`), y solo para invitados; se guarda
 * unos minutos por carpeta. Una ruta que no es de ningún documento conocido (portadas de colección, logos…) pasa.
 */
import { ObjectId } from 'mongodb';
import fs from 'node:fs/promises';
import path from 'node:path';
import parseurl from 'parseurl';
import { testigoRecursos, validarTestigoRecursos, validarPrefijoRecursos, validarCompartir, validar } from '../auth.js';
import { esNombreDeFicha } from './descarga-carpeta.js';

export const COOKIE_RECURSOS = 'recursos_sesion';
const RUTA_COOKIE = '/recursos';
const SIDECARS = /^registro\.(json|marc\.xml)$/i;
const RE_IMAGEN = /\.(jpe?g|png|webp|gif)$/i;
const CACHE_MS = 2 * 60 * 1000;
const CACHE_MAX = 5000;
const EN_WINDOWS = process.platform === 'win32';
// Nombres de fichero: en Windows (el PC, no el NAS) el disco no distingue mayúsculas, así que la comparación tampoco.
const mismoNombre = (a, b) => (EN_WINDOWS ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);
const RE_ID = /^[0-9a-f]{24}$/i;

/** ¿Exige sesión /recursos? (por defecto sí; `RECURSOS_CON_SESION=0` lo apaga). */
export function recursosConSesion() {
  return String(process.env.RECURSOS_CON_SESION ?? '1') !== '0';
}

// ── La cookie ────────────────────────────────────────────────────────────────────────────────────────────────

/** Valor de una cookie de la cabecera `Cookie` (sin dependencias: express no trae cookie-parser). */
export function leerCookie(req, nombre) {
  const cab = String(req.headers?.cookie || '');
  for (const trozo of cab.split(';')) {
    const i = trozo.indexOf('=');
    if (i < 0) continue;
    if (trozo.slice(0, i).trim() !== nombre) continue;
    const v = trozo.slice(i + 1).trim();
    try { return decodeURIComponent(v); } catch { return v; }
  }
  return null;
}

// Atributos (R-3): HttpOnly, SameSite=Lax, SIN Domain (llega a través del proxy de BiblioLud, otra máquina y otro
// puerto: con Domain la rechazaría). Secure cuando la petición es HTTPS (`trust proxy` lee X-Forwarded-Proto): por
// http directo al NAS una cookie Secure no se guardaría y todas las imágenes darían 401.
function atributos(req) {
  return { httpOnly: true, sameSite: 'lax', secure: !!req.secure, path: RUTA_COOKIE };
}

/** Pone (o renueva) la cookie para un testigo de sesión válido. Devuelve true si la puso. */
export function ponerCookieRecursos(req, res, tokenSesion) {
  const t = testigoRecursos(tokenSesion);
  if (!t) return false;
  res.cookie(COOKIE_RECURSOS, t.valor, { ...atributos(req), maxAge: Math.max(0, t.exp - Date.now()) });
  return true;
}

/**
 * La sesión de una petición a /recursos: la cookie (testigo derivado) o, si no, la cabecera Authorization con la
 * sesión de /api. null = ninguna válida (caducada, revocada, cuenta cambiada…). La usan la puerta y el proxy de
 * imagen bajo /recursos (encargo 32, AG-1).
 */
export function sesionDeRecursos(req) {
  const auth = String(req.headers?.authorization || '');
  return validarTestigoRecursos(leerCookie(req, COOKIE_RECURSOS))
    || (auth.startsWith('Bearer ') ? validar(auth.slice(7)) : null);
}

/** Quita la cookie (mismos atributos y ruta, Max-Age=0). */
export function quitarCookieRecursos(req, res) {
  res.cookie(COOKIE_RECURSOS, '', { ...atributos(req), maxAge: 0 });
}

// ── La ruta pedida, ya normalizada (encargo 19, T-2 y T-4) ───────────────────────────────────────────────────

/**
 * Segmentos de una ruta bajo /recursos tal como se va a SERVIR, o null si no es válida. Antes solo se rechazaba «..» y
 * los segmentos vacíos se tiraban: «/<carpeta>/./priv/x.pdf» o «registro.json/.» se decidían como otra ruta y `send`
 * los servía normalizados. Ahora (ya decodificado) un segmento «.», «..» o vacío, una «\» o un \0 → no válida; en
 * Windows también «:» (flujos `::$DATA`) y el punto o espacio final (Windows los quita). Con barra final la petición es
 * de una carpeta y el estático serviría su index.html: se decide sobre esa ruta (T-4).
 */
export function segmentosDeRuta(rutaCodificada) {
  let rel;
  try { rel = decodeURIComponent(String(rutaCodificada || '')); } catch { return null; }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const partes = rel.split('/');
  if (partes[0] === '') partes.shift();   // la «/» del principio
  let carpeta = false;
  if (partes.length && partes[partes.length - 1] === '') { partes.pop(); carpeta = true; }
  for (const p of partes) {
    if (p === '' || p === '.' || p === '..') return null;
    if (EN_WINDOWS && (p.includes(':') || /[. ]$/.test(p))) return null;
  }
  if (carpeta && partes.length) partes.push('index.html');
  return partes;
}

/**
 * ¿Es `segs` el fichero real que se va a servir, dentro del árbol? `express.static` sigue los enlaces simbólicos, y en
 * Windows otra grafía (mayúsculas, punto final) llega al mismo fichero: se compara la ruta REAL con la pedida. Lo que
 * no existe se deja pasar (el estático dará 404).
 */
let _raizReal = null;
async function esRutaReal(raiz, segs) {
  if (!raiz || !segs.length) return true;
  if (!_raizReal) _raizReal = await fs.realpath(raiz).catch(() => path.resolve(raiz));
  const pedida = path.join(_raizReal, ...segs);
  const real = await fs.realpath(pedida).catch(() => null);
  if (real === null) return true;
  return real === pedida;
}

// ── Caché pequeña con caducidad ──────────────────────────────────────────────────────────────────────────────

function cache() {
  const m = new Map();
  return {
    clear() { m.clear(); },
    get(k) {
      const e = m.get(k);
      if (!e) return undefined;
      if (Date.now() - e.t > CACHE_MS) { m.delete(k); return undefined; }
      return e.v;
    },
    set(k, v) {
      if (m.size >= CACHE_MAX) m.delete(m.keys().next().value);   // el más antiguo
      m.set(k, { v, t: Date.now() });
    },
  };
}

// ── La puerta ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Middleware para `app.use('/recursos', puerta, express.static(...))`. `conectarDB` y `puedeNsfw(usuario)` se
 * inyectan (api-panel ya los tiene; así este módulo no importa el router).
 */
// Cachés de la puerta, del MÓDULO (las dos puertas las comparten) para poder vaciarlas al marcar algo.
const docsPorCarpeta = cache();   // ruta web de carpeta → docs con esa ruta_base (o los de su antepasado)
const duenoFicha = cache();       // id de ficha de lectura → creada_por (o null)
const marcasNsfw = cache();       // 'obras' / 'colecciones' → Set de ids marcados nsfw
const permisoNsfw = cache();      // usuario → bool
const docPorId = cache();         // id → doc (portadas derivadas de colección «.portadas/<id>.jpg»)

/**
 * Olvida lo que la puerta tenía guardado (encargo 19, menor): marcar NSFW o «solo admin», cambiar el permiso NSFW de
 * una cuenta o mover una carpeta se aplica en la siguiente petición, no a los 2 minutos.
 */
export function olvidarPermisosRecursos() {
  for (const c of [docsPorCarpeta, duenoFicha, marcasNsfw, permisoNsfw, docPorId]) c.clear();
}

// Lo necesario para saber qué nombres de su carpeta son de cada ficha (descarga-carpeta·nombresDeFicha): fichero,
// versiones, adjuntos, pistas, textos e imágenes (encargo 28, AC-8).
const PROY_PUERTA = { ruta_base: 1, nsfw: 1, obra: 1, coleccion: 1, nombre_archivo: 1, 'versiones.nombre_archivo': 1, adjuntos: 1, 'audios.ruta': 1, 'textos.ruta': 1, portada: 1, imagenes: 1 };

export function crearPuertaRecursos({ conectarDB, puedeNsfw, raiz = null }) {

  // Los documentos dueños de la carpeta de `segs` (la ruta_base más larga que la contiene).
  async function docsDeRuta(db, segs) {
    const carpeta = '/recursos/' + segs.slice(0, -1).join('/');
    const enCache = docsPorCarpeta.get(carpeta);
    if (enCache !== undefined) return enCache;
    const candidatos = [];
    for (let i = segs.length - 1; i >= 1; i--) candidatos.push('/recursos/' + segs.slice(0, i).join('/'));
    const docs = await db.collection('biblioteca').find(
      { ruta_base: { $in: candidatos.flatMap((c) => [c, c + '/']) } },
      { projection: PROY_PUERTA },
    ).limit(50).toArray();
    let mejor = [];
    let largo = -1;
    for (const d of docs) {
      const rb = String(d.ruta_base).replace(/\/+$/, '');
      if (rb.length > largo) { largo = rb.length; mejor = [d]; } else if (rb.length === largo) mejor.push(d);
    }
    const r = { docs: mejor, base: largo >= 0 ? String(mejor[0].ruta_base).replace(/\/+$/, '') : null };
    docsPorCarpeta.set(carpeta, r);
    return r;
  }

  async function idsNsfw(db, coleccion) {
    let s = marcasNsfw.get(coleccion);
    if (!s) {
      const filas = await db.collection(coleccion).find({ nsfw: true }, { projection: { _id: 1 } }).toArray();
      s = new Set(filas.map((f) => String(f._id)));
      marcasNsfw.set(coleccion, s);
    }
    return s;
  }

  async function ocultoPorNsfw(db, d) {
    if (d.nsfw) return true;
    if (d.obra && (await idsNsfw(db, 'obras')).has(String(d.obra))) return true;
    if (d.coleccion && (await idsNsfw(db, 'colecciones')).has(String(d.coleccion))) return true;
    return false;
  }

  async function invitadoVeNsfw(usuario) {
    let v = permisoNsfw.get(usuario);
    if (v === undefined) { v = !!(await puedeNsfw(usuario).catch(() => false)); permisoNsfw.set(usuario, v); }
    return v;
  }

  // Lo que queda dentro de la carpeta del doc: el primer nivel decide si es el fichero, una versión o un adjunto.
  const primerNivel = (segs, base) => {
    const prof = base.replace(/^\/recursos\/?/, '').split('/').filter(Boolean).length;
    return segs[prof] ?? null;
  };
  const esSoloAdmin = (d, nombre) => (d.adjuntos || []).some((a) => a?.soloAdmin && mismoNombre(a.nombre, nombre));
  const esAdjunto = (d, nombre) => (d.adjuntos || []).some((a) => a?.nombre && mismoNombre(a.nombre, nombre));
  const esSuFichero = (d, nombre) => (!!d.nombre_archivo && mismoNombre(nombre, d.nombre_archivo))
    || (d.versiones || []).some((v) => v?.nombre_archivo && mismoNombre(v.nombre_archivo, nombre));
  const esDeFichas = (segs) => mismoNombre(segs[0], '.fichas-lectura');

  // Portada derivada de un miembro de colección («<colección>/.portadas/<id>.jpg»): el documento cuyo es (o null).
  async function docDePortadaDerivada(db, segs) {
    if (segs.length < 2 || !mismoNombre(segs[segs.length - 2], '.portadas')) return null;
    const id = segs[segs.length - 1].replace(/\.[^.]+$/, '');
    if (!RE_ID.test(id)) return null;
    let d = docPorId.get(id);
    if (d === undefined) {
      d = await db.collection('biblioteca').findOne({ _id: new ObjectId(id) }, { projection: PROY_PUERTA });
      docPorId.set(id, d);
    }
    return d;
  }

  // ¿Cubre el enlace compartido `enlace` a este documento? (como api-panel·puedeDescargarOculto)
  async function cubre(db, enlace, d) {
    if (enlace.sin_adultos && await ocultoPorNsfw(db, d)) return false;   // enlace «sin lo de adultos» (encargo 22, W-3)
    if (enlace.tipo === 'doc') return enlace.docId === String(d._id);
    if (enlace.tipo === 'obra') return String(d.obra || '') === enlace.docId;
    if (enlace.tipo === 'coleccion') return String(d.coleccion || '') === enlace.docId;
    if (enlace.tipo === 'seleccion' && ObjectId.isValid(enlace.docId)) {
      return !!(await db.collection('selecciones').findOne({ _id: new ObjectId(enlace.docId), docs: d._id }, { projection: { _id: 1 } }));
    }
    return false;
  }

  // 1) Enlace compartido: deja ver lo que la vista pública enseña de SUS documentos, y nada más.
  async function permitePorEnlace(db, enlace, segs) {
    if (SIDECARS.test(segs[segs.length - 1])) return false;
    if (esDeFichas(segs)) return false;
    const { docs, base } = await docsDeRuta(db, segs);
    // Ruta que no es de ningún documento: solo la portada derivada de un miembro de colección
    // («<colección>/.portadas/<id>.jpg»), que es lo que la vista compartida pinta de ahí, y solo si el enlace cubre a
    // ese miembro (antes valía cualquier imagen del árbol).
    if (!base) {
      if (!RE_IMAGEN.test(segs[segs.length - 1])) return false;
      const d = await docDePortadaDerivada(db, segs);
      return !!d && await cubre(db, enlace, d);
    }
    const nivel = primerNivel(segs, base);
    const cubiertos = [];
    const otros = [];
    for (const d of docs) (await cubre(db, enlace, d) ? cubiertos : otros).push(d);
    if (!cubiertos.length) return false;
    if (nivel) {
      // Carpeta compartida por varias fichas (T-7): el fichero o el adjunto de una ficha que el enlace NO cubre no se da.
      // «De una ficha» = su fichero, versiones, adjuntos, pistas, textos o imágenes: la misma regla que /descargar.
      const deCubierto = cubiertos.some((d) => esNombreDeFicha(d, nivel));
      if (!deCubierto && otros.some((d) => esNombreDeFicha(d, nivel))) return false;
      if (cubiertos.some((d) => esSoloAdmin(d, nivel))) return false;
      if (!enlace.adjuntos && cubiertos.some((d) => esAdjunto(d, nivel))) return false;
      // Un documento suelto compartido sin descarga enseña su ficha y su portada, no su fichero.
      if (enlace.tipo === 'doc' && !enlace.descarga && cubiertos.some((d) => esSuFichero(d, nivel))) return false;
    }
    return true;
  }

  // 3) Invitado: motivo para negarle esta ruta (o null).
  async function motivoInvitado(db, sess, segs) {
    if (SIDECARS.test(segs[segs.length - 1])) return 'solo administradores';
    if (esDeFichas(segs)) {
      const id = segs[1];
      if (!id || !ObjectId.isValid(id)) return 'solo administradores';
      let dueno = duenoFicha.get(id);
      if (dueno === undefined) {
        const f = await db.collection('fichas_lectura').findOne({ _id: new ObjectId(id) }, { projection: { creada_por: 1 } });
        dueno = f ? (f.creada_por || null) : null;
        duenoFicha.set(id, dueno);
      }
      return dueno && dueno === sess.usuario ? null : 'nota de lectura de otra cuenta';
    }
    const { docs, base } = await docsDeRuta(db, segs);
    if (!base) {
      // La portada derivada de un miembro de colección oculto por NSFW (o de una colección marcada) tampoco.
      const d = await docDePortadaDerivada(db, segs);
      if (d && !(await invitadoVeNsfw(sess.usuario)) && await ocultoPorNsfw(db, d)) return 'solo administradores';
      return null;
    }
    const nivel = primerNivel(segs, base);
    if (nivel && docs.some((d) => esSoloAdmin(d, nivel))) return 'material solo para administradores';
    if (!(await invitadoVeNsfw(sess.usuario))) {
      const ocultos = [];
      for (const d of docs) if (await ocultoPorNsfw(db, d)) ocultos.push(d);
      // Carpeta compartida por varias fichas: se cierra entera solo si lo están todas; si no, los ficheros de las ocultas.
      if (ocultos.length && ocultos.length === docs.length) return 'solo administradores';
      // Encargo 28, AC-8: de una oculta es TODO lo suyo de primer nivel (fichero, versiones, adjuntos, pistas,
      // textos, imágenes), como en /descargar; antes solo el fichero y las versiones, y un invitado bajaba los textos,
      // adjuntos y audios de la hermana para adultos. Si una ficha visible usa el mismo nombre, se da.
      if (nivel && ocultos.some((d) => esNombreDeFicha(d, nivel))
        && !docs.some((d) => !ocultos.includes(d) && esNombreDeFicha(d, nivel))) return 'solo administradores';
    }
    return null;
  }

  async function puertaRecursos(req, res, next) {
    if (!recursosConSesion()) return next();
    // Con sesión, nada de cachés compartidas (R: un intermediario no debe guardar lo de una cuenta para otra).
    res.setHeader('Cache-Control', 'private, max-age=0');
    // La ruta se toma con la MISMA función que usa el estático (parseurl: corta en «?» y en «#»), para que lo que se
    // decide sea lo que se sirve (encargo 26, AA-1).
    const segs = segmentosDeRuta(rutaComoElEstatico(req.url));
    if (!segs) return res.status(400).json({ ok: false, motivo: 'ruta no válida' });
    try {
      // Lo que se decide es lo que se sirve: un enlace simbólico (o, en Windows, otra grafía) no lleva a otro sitio.
      if (!(await esRutaReal(raiz, segs))) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
      const enlaceTxt = typeof req.query?.s === 'string' ? req.query.s : '';
      const enlace = enlaceTxt ? validarCompartir(enlaceTxt) : null;
      if (enlace && segs.length && await permitePorEnlace(await conectarDB(), enlace, segs)) return next();

      const sess = sesionDeRecursos(req);
      if (!sess) return res.status(401).json({ ok: false, motivo: 'no autenticado' });
      if (sess.rol === 'admin' || !segs.length) return next();
      const motivo = await motivoInvitado(await conectarDB(), sess, segs);
      if (motivo) return res.status(403).json({ ok: false, motivo });
      return next();
    } catch (e) {
      // La BD no responde: el admin no ha llegado aquí (pasa antes); a un invitado no se le abre a ciegas.
      return res.status(503).json({ ok: false, motivo: 'no se pudo comprobar el permiso: ' + e.message });
    }
  }
  // El mismo filtro del invitado, para la otra puerta (encargo 27, AB-5).
  puertaRecursos.motivoInvitado = motivoInvitado;
  return puertaRecursos;
}

/**
 * Middleware para `app.use('/recursos-firmado', …)`: «/<testigo>/<ruta bajo /recursos>». Comprueba el testigo de
 * prefijo (auth·firmarPrefijoRecursos), que la ruta esté bajo SU prefijo y, si es de invitado, que no pida un
 * sidecar ni material «solo admin» del primer nivel; luego reescribe la URL y la sirve el mismo estático.
 *
 * Encargo 27, AB-5: además pasa la ruta REAL por el mismo filtro del invitado que /recursos (`motivoInvitado`): el
 * testigo de un libro HTML servía el PDF oculto de otra ficha de la misma carpeta, el de una ficha anidada por
 * debajo y lo «solo admin» de esta.
 */
export function crearPuertaRecursosFirmado({ estatico, conectarDB, puedeNsfw = async () => false, raiz = null }) {
  const { motivoInvitado } = crearPuertaRecursos({ conectarDB, puedeNsfw, raiz });
  return async function puertaFirmada(req, res, next) {
    // Que el testigo de la ruta no salga en la cabecera Referer de lo que el libro pida fuera (T-6).
    res.setHeader('Referrer-Policy', 'no-referrer');
    const m = /^\/([^/]+)(\/.*)?$/.exec(req.url || '');
    if (!m) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
    const firma = validarPrefijoRecursos(m[1]);
    if (!firma) return res.status(401).json({ ok: false, motivo: 'enlace caducado o no válido' });
    const resto = m[2] || '/';
    // Como la otra puerta: parseurl, no `split('?')` — «priv.pdf#» llegaba al estático como «priv.pdf» sin pasar por
    // el filtro del invitado (encargo 26, AA-1).
    const segs = segmentosDeRuta(rutaComoElEstatico(resto));
    if (!segs) return res.status(400).json({ ok: false, motivo: 'ruta no válida' });
    const prefijo = firma.prefijo.replace(/^\/recursos\/?/, '').split('/').filter(Boolean);
    if (segs.length <= prefijo.length || prefijo.some((p, i) => !mismoNombre(segs[i], p)))
      return res.status(403).json({ ok: false, motivo: 'fuera del documento de este enlace' });
    try {
      if (!(await esRutaReal(raiz, segs))) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
      if (firma.rol !== 'admin') {
        if (SIDECARS.test(segs[segs.length - 1])) return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const db = await conectarDB();
        const d = await db.collection('biblioteca').findOne(
          { ruta_base: { $in: [firma.prefijo, firma.prefijo + '/'] } }, { projection: PROY_PUERTA });
        const nivel = segs[prefijo.length];
        if (d && (d.adjuntos || []).some((a) => a?.soloAdmin && mismoNombre(a.nombre, nivel)))
          return res.status(403).json({ ok: false, motivo: 'material solo para administradores' });
        // Marcada NSFW DESPUÉS de abrir el libro (T-5): el invitado sin permiso ya no sigue leyéndolo.
        if (d && await ocultoPorNsfwSuelto(db, d) && !(await puedeNsfw(firma.usuario).catch(() => false)))
          return res.status(404).json({ ok: false, motivo: 'no encontrado' });
        // El filtro del invitado sobre la ruta real (AB-5): la ficha dueña es la de la carpeta MÁS honda que la
        // contiene (otra que comparta la carpeta, o una anidada).
        const motivo = await motivoInvitado(db, { usuario: firma.usuario, rol: firma.rol }, segs);
        if (motivo) return res.status(403).json({ ok: false, motivo });
      }
    } catch (e) {
      return res.status(503).json({ ok: false, motivo: 'no se pudo comprobar el permiso: ' + e.message });
    }
    res.setHeader('Cache-Control', 'private, max-age=0');
    req.url = resto;
    return estatico(req, res, next);
  };
}

// La marca NSFW de un documento, la de su obra o la de su colección (sin caché: una consulta por petición de invitado).
async function ocultoPorNsfwSuelto(db, d) {
  if (d.nsfw) return true;
  if (d.obra && (await db.collection('obras').findOne({ _id: d.obra }, { projection: { nsfw: 1 } }))?.nsfw) return true;
  if (d.coleccion && (await db.collection('colecciones').findOne({ _id: d.coleccion }, { projection: { nsfw: 1 } }))?.nsfw) return true;
  return false;
}

/** La ruta de `url` tal como la entiende express.static (parseurl); '' si no se puede leer. */
export function rutaComoElEstatico(url) {
  try { return parseurl({ url: String(url || '/') })?.pathname || ''; } catch { return ''; }
}

/** Dirección firmada de un fichero bajo la carpeta de un documento: «/recursos-firmado/<t>/<ruta codificada>». */
export function urlFirmadaRecurso(token, rutaWeb) {
  const rel = String(rutaWeb).replace(/^\/recursos\/?/, '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `/recursos-firmado/${token}/${rel}`;
}

/** Añade el testigo `s` de un enlace compartido a una dirección de /recursos (sin codificar la ruta). */
export function conTestigoRecurso(url, token) {
  if (!url || !token || !String(url).startsWith('/recursos/')) return url;
  return `${url}${String(url).includes('?') ? '&' : '?'}s=${encodeURIComponent(token)}`;
}
