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
import { testigoRecursos, validarTestigoRecursos, validarPrefijoRecursos, validarCompartir, validar } from '../auth.js';

export const COOKIE_RECURSOS = 'recursos_sesion';
const RUTA_COOKIE = '/recursos';
const SIDECARS = /^registro\.(json|marc\.xml)$/i;
const RE_IMAGEN = /\.(jpe?g|png|webp|gif)$/i;
const CACHE_MS = 2 * 60 * 1000;
const CACHE_MAX = 5000;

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

/** Quita la cookie (mismos atributos y ruta, Max-Age=0). */
export function quitarCookieRecursos(req, res) {
  res.cookie(COOKIE_RECURSOS, '', { ...atributos(req), maxAge: 0 });
}

// ── Caché pequeña con caducidad ──────────────────────────────────────────────────────────────────────────────

function cache() {
  const m = new Map();
  return {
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
export function crearPuertaRecursos({ conectarDB, puedeNsfw }) {
  const docsPorCarpeta = cache();   // ruta web de carpeta → docs con esa ruta_base (o los de su antepasado)
  const duenoFicha = cache();       // id de ficha de lectura → creada_por (o null)
  const marcasNsfw = cache();       // 'obras' / 'colecciones' → Set de ids marcados nsfw
  const permisoNsfw = cache();      // usuario → bool

  // Los documentos dueños de la carpeta de `segs` (la ruta_base más larga que la contiene).
  async function docsDeRuta(db, segs) {
    const carpeta = '/recursos/' + segs.slice(0, -1).join('/');
    const enCache = docsPorCarpeta.get(carpeta);
    if (enCache !== undefined) return enCache;
    const candidatos = [];
    for (let i = segs.length - 1; i >= 1; i--) candidatos.push('/recursos/' + segs.slice(0, i).join('/'));
    const docs = await db.collection('biblioteca').find(
      { ruta_base: { $in: candidatos.flatMap((c) => [c, c + '/']) } },
      { projection: { ruta_base: 1, nsfw: 1, obra: 1, coleccion: 1, nombre_archivo: 1, 'versiones.nombre_archivo': 1, adjuntos: 1 } },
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
  const esSoloAdmin = (d, nombre) => (d.adjuntos || []).some((a) => a?.soloAdmin && a.nombre === nombre);
  const esAdjunto = (d, nombre) => (d.adjuntos || []).some((a) => a?.nombre === nombre);
  const esSuFichero = (d, nombre) => nombre === d.nombre_archivo || (d.versiones || []).some((v) => v?.nombre_archivo === nombre);

  // ¿Cubre el enlace compartido `enlace` a este documento? (como api-panel·puedeDescargarOculto)
  async function cubre(db, enlace, d) {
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
    if (segs[0] === '.fichas-lectura') return false;
    const { docs, base } = await docsDeRuta(db, segs);
    // Ruta que no es de ningún documento (la portada derivada de una colección en «<colección>/.portadas/»…):
    // solo una IMAGEN, que es lo que la vista compartida pinta de ahí.
    if (!base) return RE_IMAGEN.test(segs[segs.length - 1]);
    const nivel = primerNivel(segs, base);
    for (const d of docs) {
      if (!(await cubre(db, enlace, d))) continue;
      if (nivel && esSoloAdmin(d, nivel)) return false;
      if (nivel && esAdjunto(d, nivel) && !enlace.adjuntos) return false;
      // Un documento suelto compartido sin descarga enseña su ficha y su portada, no su fichero.
      if (nivel && esSuFichero(d, nivel) && enlace.tipo === 'doc' && !enlace.descarga) return false;
      return true;
    }
    return false;
  }

  // 3) Invitado: motivo para negarle esta ruta (o null).
  async function motivoInvitado(db, sess, segs) {
    if (SIDECARS.test(segs[segs.length - 1])) return 'solo administradores';
    if (segs[0] === '.fichas-lectura') {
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
    if (!base) return null;
    const nivel = primerNivel(segs, base);
    if (nivel && docs.some((d) => esSoloAdmin(d, nivel))) return 'material solo para administradores';
    if (!(await invitadoVeNsfw(sess.usuario))) {
      const ocultos = [];
      for (const d of docs) if (await ocultoPorNsfw(db, d)) ocultos.push(d);
      // Carpeta compartida por varias fichas: se cierra entera solo si lo están todas; si no, los ficheros de las ocultas.
      if (ocultos.length && ocultos.length === docs.length) return 'solo administradores';
      if (nivel && ocultos.some((d) => esSuFichero(d, nivel))) return 'solo administradores';
    }
    return null;
  }

  return async function puertaRecursos(req, res, next) {
    if (!recursosConSesion()) return next();
    // Con sesión, nada de cachés compartidas (R: un intermediario no debe guardar lo de una cuenta para otra).
    res.setHeader('Cache-Control', 'private, max-age=0');
    let rel;
    try { rel = decodeURIComponent(req.path || ''); } catch { return res.status(400).json({ ok: false, motivo: 'ruta no válida' }); }
    const segs = rel.split('/').filter(Boolean);
    if (segs.some((s) => s === '..' || s.includes('\\'))) return res.status(400).json({ ok: false, motivo: 'ruta no válida' });
    try {
      const enlaceTxt = typeof req.query?.s === 'string' ? req.query.s : '';
      const enlace = enlaceTxt ? validarCompartir(enlaceTxt) : null;
      if (enlace && segs.length && await permitePorEnlace(await conectarDB(), enlace, segs)) return next();

      const auth = String(req.headers.authorization || '');
      const sess = validarTestigoRecursos(leerCookie(req, COOKIE_RECURSOS))
        || (auth.startsWith('Bearer ') ? validar(auth.slice(7)) : null);
      if (!sess) return res.status(401).json({ ok: false, motivo: 'no autenticado' });
      if (sess.rol === 'admin' || !segs.length) return next();
      const motivo = await motivoInvitado(await conectarDB(), sess, segs);
      if (motivo) return res.status(403).json({ ok: false, motivo });
      return next();
    } catch (e) {
      // La BD no responde: el admin no ha llegado aquí (pasa antes); a un invitado no se le abre a ciegas.
      return res.status(503).json({ ok: false, motivo: 'no se pudo comprobar el permiso: ' + e.message });
    }
  };
}

/**
 * Middleware para `app.use('/recursos-firmado', …)`: «/<testigo>/<ruta bajo /recursos>». Comprueba el testigo de
 * prefijo (auth·firmarPrefijoRecursos), que la ruta esté bajo SU prefijo y, si es de invitado, que no pida un
 * sidecar ni material «solo admin» del primer nivel; luego reescribe la URL y la sirve el mismo estático.
 */
export function crearPuertaRecursosFirmado({ estatico, conectarDB }) {
  return async function puertaFirmada(req, res, next) {
    const m = /^\/([^/]+)(\/.*)?$/.exec(req.url || '');
    if (!m) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
    const firma = validarPrefijoRecursos(m[1]);
    if (!firma) return res.status(401).json({ ok: false, motivo: 'enlace caducado o no válido' });
    const resto = m[2] || '/';
    let rel;
    try { rel = decodeURIComponent(resto.split('?')[0]); } catch { return res.status(400).json({ ok: false, motivo: 'ruta no válida' }); }
    const segs = rel.split('/').filter(Boolean);
    if (segs.some((s) => s === '..' || s.includes('\\'))) return res.status(400).json({ ok: false, motivo: 'ruta no válida' });
    const prefijo = firma.prefijo.replace(/^\/recursos\/?/, '').split('/').filter(Boolean);
    if (segs.length <= prefijo.length || prefijo.some((p, i) => segs[i] !== p))
      return res.status(403).json({ ok: false, motivo: 'fuera del documento de este enlace' });
    if (firma.rol !== 'admin') {
      if (SIDECARS.test(segs[segs.length - 1])) return res.status(403).json({ ok: false, motivo: 'solo administradores' });
      try {
        const db = await conectarDB();
        const d = await db.collection('biblioteca').findOne(
          { ruta_base: { $in: [firma.prefijo, firma.prefijo + '/'] } }, { projection: { adjuntos: 1 } });
        const nivel = segs[prefijo.length];
        if (d && (d.adjuntos || []).some((a) => a?.soloAdmin && a.nombre === nivel))
          return res.status(403).json({ ok: false, motivo: 'material solo para administradores' });
      } catch (e) {
        return res.status(503).json({ ok: false, motivo: 'no se pudo comprobar el permiso: ' + e.message });
      }
    }
    res.setHeader('Cache-Control', 'private, max-age=0');
    req.url = resto;
    return estatico(req, res, next);
  };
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
