/**
 * SCOUT — explorador de unidades y carpetas (5-dic). Recorre un árbol que NO es de la biblioteca (un disco, una
 * carpeta de descargas, «_SIN CLASIFICAR») y decide qué es cada cosa:
 *
 *   · DOCUMENTOS de biblioteca (libros, revistas, cómics, audiolibros):
 *       - una carpeta con UN documento (en uno o varios formatos), o una OBRA en volúmenes claramente numerados,
 *         o un audiolibro → al INBOX, directamente (las reglas de la ingesta ya aciertan ahí, sin IA);
 *       - cualquier otra carpeta con documentos (colecciones, mezclas, subcarpetas, comprimidos…) → a PRE-PROCESO,
 *         conservando su ruta relativa, donde la inspección con IA la interpreta.
 *   · AUDIOVISUAL (decisión del usuario, 5-dic): se queda en la MISMA unidad, ordenado en carpetas de la raíz
 *     (`_CINE`, `_DOCUMENTALES`, `_TUTORIALES`, `_SERIES`, `_MUSICA`), cada cosa en su carpeta con un `_guia.json`
 *     que dice qué es (`audiovisual`: tipo, título, año, 3D…) para un tratamiento futuro. La guía lleva
 *     `accion:'omitir'`: si alguna vez acaba en el Inbox, no se cataloga como un libro.
 *   · Lo que no es nada de eso (software, documentos personales, música/audio dudoso) → se DEJA y se informa.
 *
 * Principios (los de siempre): no se borra nada; mover = copiar, verificar y solo entonces borrar el origen
 * (utils/mover-arbol.js; en la misma unidad es un simple rename); el seco no toca nada y deja un guion que el
 * `--ejecutar` aplica comprobando que cada cosa sigue como estaba; cada movimiento queda en un diario
 * (logs/scout/) para poder deshacerlo.
 *
 * Mientras se copia, el destino es invisible para el vigilante y PreProceso (carpeta «.scout-…»); al terminar se
 * renombra. Si un corte deja una de esas carpetas a medias, la siguiente ejecución la hace visible
 * (`recuperarRestos`): lo movido nunca se queda escondido.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatoDocumento, esVideo, esImagenArchivo } from './criba-material.js';
import { esAudio } from './lector-audio.js';
import { evaluarComplejidad } from './inspeccion-auto.js';
import { sonTomosDeObra } from './libro-desglosado.js';
import { esCarpetaCdDePrograma } from './cd-de-programa.js';
import { esLibroHtml } from './libro-html.js';
import { listarComprimido } from './extraer-archivo.js';
import { moverArbol, destinoLibre, huella } from './mover-arbol.js';
import { NOMBRE_GUIA, leerGuia } from './guia-ingesta.js';
import { clasificarCarpetaVideo, parsearNombreAudiovisual, pistasDeClase, esMuestra } from './nombre-audiovisual.js';
import { musicaOAudiolibro } from './musica-o-audiolibro.js';

const execFileP = promisify(execFile);

// Carpetas de la raíz donde se ordena lo audiovisual, por tipo. Un concierto es música en vídeo: va con la música.
export const CARPETAS_AV = {
  pelicula: '_CINE',
  documental: '_DOCUMENTALES',
  tutorial: '_TUTORIALES',
  serie: '_SERIES',
  concierto: '_MUSICA',
  musica: '_MUSICA',
};

// Carpetas de la raíz que SCOUT no recorre: las de la propia aplicación y las suyas de destino.
const EXCLUIR_RAIZ = new Set(['cdu', 'inbox', 'preproceso', 'cuarentena', 'recycling', 'reintentos', 'fichero',
  '_dumpedcatalogs', 'papelera', ...Object.values(CARPETAS_AV).map((c) => c.toLowerCase())]);
const esAccesorio = (n) => n.startsWith('.') || n.startsWith('@') || n.startsWith('#') || n.startsWith('$')
  || /^(thumbs\.db|desktop\.ini|system volume information|recycler)$/i.test(n);
const SUB_PORTADAS = /^(covers?|portadas?|cubiertas?|artwork|scans?)$/i;

// Clases de fichero que importan para decidir.
const EXT_COMPRIMIDO = /\.(zip|rar|7z|tar|tgz|gz|bz2|xz|cbz|cbr|cb7)$/i;
const EXT_SOFTWARE = /\.(exe|msi|dmg|apk|ipa|app|iso|nrg|mdf|mds|bin|cue|img|ccd|cdi|jar|deb|rpm|pkg)$/i;
const EXT_DOC_EXTRA = /\.(fb2|lit|pdb|prc|rtf|odt)$/i;   // ebooks/textos que el lector no abre, pero son libros
const EXT_AUDIOLIBRO = /\.(m4b|aa|aax)$/i;
// Segunda y siguientes partes de un comprimido por volúmenes: se mira solo la primera.
const RE_PARTE_NO_PRIMERA = /\.(part0*([2-9]|\d{2,})\.rar|r\d{2}|z\d{2}|7z\.0*([2-9]|\d{2,}))$/i;

// Documentos PERSONALES o administrativos: nunca a la biblioteca (se dejan y se informa).
const RE_PERSONAL = /\b(factura|facturas|n[oó]mina|n[oó]minas|extracto|recibo|dni|nie|pasaporte|contrato|presupuesto|curr[ií]cul(um|o)|\bcv\b|declaraci[oó]n|hacienda|irpf|renta\s*20\d\d|p[oó]liza|seguro|albar[aá]n|ticket|invoice|receipt|payslip|bank\s*statement|tax\s*return|escritura|hipoteca|certificado\s+de|vida\s+laboral|justificante|multa)\b/i;

// Límites de una unidad que se manda ENTERA a PreProceso. Por encima se baja un nivel: PreProceso está pensado
// para dejes manejables (una colección, una serie), no para «_SIN CLASIFICAR» de 1 TB de golpe.
const MAX_DOCS_UNIDAD = Number(process.env.SCOUT_MAX_DOCS_UNIDAD) || 300;
const MAX_BYTES_UNIDAD = (Number(process.env.SCOUT_MAX_GB_UNIDAD) || 30) * 1024 ** 3;

// ═══ 1. RECORRIDO ═══════════════════════════════════════════════════════════════════════════════════════════

/** Clase de un fichero por su nombre: doc | comprimido | video | audio | audiolibro | imagen | software | otro. */
function claseDe(nombre) {
  if (EXT_AUDIOLIBRO.test(nombre)) return 'audiolibro';
  if (formatoDocumento(nombre) || EXT_DOC_EXTRA.test(nombre)) return 'doc';
  if (/\.(cbz|cbr|cb7)$/i.test(nombre)) return 'doc';
  if (EXT_COMPRIMIDO.test(nombre)) return 'comprimido';
  if (esVideo(nombre)) return 'video';
  if (esAudio(nombre)) return 'audio';
  if (esImagenArchivo(nombre)) return 'imagen';
  if (EXT_SOFTWARE.test(nombre)) return 'software';
  return 'otro';
}

/**
 * Qué hay dentro de un comprimido, sin abrirlo: doc | video | audio | software | imagenes | dudoso.
 * En Windows no hay bsdtar con ese nombre, pero `tar` (el de Windows 10) ES bsdtar.
 */
async function mirarComprimido(ruta) {
  return (await detalleComprimido(ruta)).clase;
}

/**
 * Lo mismo con el DETALLE que usa el censo (utils/scout-censo.js): cuántas entradas, de qué clase, si trae
 * otros comprimidos dentro y, si no se pudo listar, el error (dañado, cifrado, formato raro).
 * @returns {Promise<{clase:string, entradas:number, cuenta:object, anidados:number, ejemplos:string[], error?:string}>}
 */
export async function detalleComprimido(ruta) {
  let entradas = null;
  let error = null;
  try { entradas = await listarComprimido(ruta); } catch (e1) {
    try {
      const { stdout } = await execFileP('tar', ['-tf', ruta], { maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
      entradas = stdout.split(/\r?\n/).filter(Boolean);
    } catch (e2) { error = String(e2.stderr || e2.message || e1.message || 'ilegible').split('\n')[0].slice(0, 160); }
  }
  const cuenta = { doc: 0, video: 0, audio: 0, software: 0, imagen: 0, comprimido: 0, otro: 0 };
  if (!entradas) return { clase: 'dudoso', entradas: 0, cuenta, anidados: 0, ejemplos: [], error };
  const ficheros = entradas.filter((x) => !x.endsWith('/'));
  for (const f of ficheros) {
    const c = claseDe(f);
    if (c === 'doc' || c === 'audiolibro') cuenta.doc++;
    else if (c in cuenta) cuenta[c]++;
    else cuenta.otro++;
  }
  const clase = !ficheros.length ? 'dudoso'
    : cuenta.doc ? 'doc'
      : cuenta.software ? 'software'
        : cuenta.video ? 'video'
          : cuenta.audio ? 'audio'
            : cuenta.imagen >= ficheros.length * 0.8 ? 'imagenes'   // láminas: un cómic o un escaneo
              : cuenta.comprimido ? 'dudoso'                         // solo otros comprimidos: hay que abrirlo
                : 'otro';
  return { clase, entradas: ficheros.length, cuenta, anidados: cuenta.comprimido, ejemplos: ficheros.slice(0, 5), error };
}

/**
 * Recorre el árbol y devuelve un nodo por carpeta con sus ficheros clasificados y los totales de su subárbol.
 * Solo lee directorios y tamaños (y la lista de los comprimidos), nunca el contenido de un documento.
 */
export async function escanear(raiz, { profundidadMax = 14, alPasar = () => {} } = {}) {
  async function nodo(abs, rel, nivel) {
    alPasar(rel || path.basename(abs));
    const n = { abs, rel, nombre: path.basename(abs), ficheros: [], hijos: [], tieneGuia: false,
      tot: { doc: 0, audiolibro: 0, compDoc: 0, video: 0, vbytes: 0, audio: 0, software: 0, bytes: 0, ficheros: 0 } };
    let ents = [];
    try { ents = await fs.readdir(abs, { withFileTypes: true }); } catch { n.ilegible = true; return n; }
    for (const e of ents) {
      if (esAccesorio(e.name)) continue;
      const hijoAbs = path.join(abs, e.name);
      if (e.isDirectory()) {
        if (nivel === 0 && EXCLUIR_RAIZ.has(e.name.toLowerCase())) continue;
        if (nivel >= profundidadMax) continue;
        n.hijos.push(await nodo(hijoAbs, rel ? `${rel}/${e.name}` : e.name, nivel + 1));
      } else if (e.isFile()) {
        if (e.name === NOMBRE_GUIA) { n.tieneGuia = true; continue; }
        let b = 0;
        try { b = (await fs.stat(hijoAbs)).size; } catch { /* sin tamaño */ }
        let clase = claseDe(e.name);
        let comp = null;
        if (clase === 'comprimido') {
          if (RE_PARTE_NO_PRIMERA.test(e.name)) clase = 'parte';
          else { comp = await detalleComprimido(hijoAbs); clase = `comprimido:${comp.clase}`; }
        }
        n.ficheros.push(comp ? { n: e.name, b, clase, comp } : { n: e.name, b, clase });
      }
    }
    // Totales del subárbol (los del propio nivel + los de los hijos).
    const t = n.tot;
    for (const f of n.ficheros) {
      t.bytes += f.b; t.ficheros++;
      if (f.clase === 'doc') t.doc++;
      else if (f.clase === 'audiolibro') t.audiolibro++;
      else if (f.clase === 'comprimido:doc' || f.clase === 'comprimido:imagenes' || f.clase === 'comprimido:dudoso') t.compDoc++;
      else if (f.clase === 'video' || f.clase === 'comprimido:video') { t.video++; t.vbytes += f.b; }
      else if (f.clase === 'audio' || f.clase === 'comprimido:audio') t.audio++;
      else if (f.clase === 'software' || f.clase === 'comprimido:software') t.software++;
    }
    for (const h of n.hijos) for (const k of Object.keys(t)) t[k] += h.tot[k];
    return n;
  }
  return nodo(path.resolve(raiz), '', 0);
}

// ═══ 2. DECISIÓN ════════════════════════════════════════════════════════════════════════════════════════════

const libDe = (t) => t.doc + t.audiolibro + t.compDoc;
const subUtiles = (n) => n.hijos.filter((h) => !SUB_PORTADAS.test(h.nombre) && h.tot.ficheros > 0);
// Documentos propios de la carpeta que merecen ir a la biblioteca. Fuera, uno a uno (el censo lo destapó, 5-dic):
// los de 0 bytes (nada que catalogar) y los de nombre PERSONAL (una «factura 2023.pdf» suelta entre libros
// viajaba con ellos; la comprobación de «personal» solo miraba la carpeta entera).
const docsPropios = (n) => n.ficheros.filter((f) => ['doc', 'audiolibro', 'comprimido:doc', 'comprimido:imagenes', 'comprimido:dudoso', 'parte'].includes(f.clase)
  && f.b > 0 && !RE_PERSONAL.test(f.n.replace(/[._]/g, ' ')));
const muestraNombres = (n, max = 12) => {
  const out = [];
  const visitar = (x) => { for (const f of x.ficheros) if (out.length < max && /^(doc|audiolibro|comprimido)/.test(f.clase)) out.push(x.rel ? `${x.rel}/${f.n}` : f.n); for (const h of x.hijos) visitar(h); };
  visitar(n);
  return out;
};

/** ¿Parece un lote de documentos PERSONALES? (la mitad o más de sus nombres, o el nombre de la carpeta) */
function pareceePersonal(n) {
  if (RE_PERSONAL.test(n.nombre.replace(/[._]/g, ' '))) return true;
  const nombres = muestraNombres(n, 40);
  return nombres.length >= 2 && nombres.filter((x) => RE_PERSONAL.test(path.basename(x).replace(/[._]/g, ' '))).length >= nombres.length / 2;
}

/**
 * ¿Es audiovisual aunque traiga algún documento? Un curso en vídeo con su cuaderno en PDF, una película con el
 * libreto: el vídeo domina (≥ 80 % de los bytes) y los documentos son pocos.
 */
const dominaVideo = (n) => !!n.rel && n.tot.video > 0 && n.tot.vbytes >= n.tot.bytes * 0.8 && libDe(n.tot) <= Math.max(2, Math.floor(n.tot.video / 5));

// Subcarpetas que son PARTES de una misma cosa: temporadas, discos, módulos o lecciones numeradas. Una carpeta cuyas
// subcarpetas son todas así es UNA unidad (la serie, el álbum, el curso), no varias.
const RE_PARTE = /^(season|temporada|serie|s|cd|dis[ck]o?|disc|dvd|vol(umen|ume)?|m[oó]dulo|module|secci[oó]n|section|unit|unidad|parte?|chapter|cap[ií]tulo|lesson|lecci[oó]n|semana|week|day|d[ií]a)[\s._-]*\d+|^\d{1,3}([\s._-]|$)/i;
/** El principio común (en letras y números) de varios nombres: «Asterix 01», «Asterix 02» → «asterix». */
const RE_DIACRITICOS = new RegExp('[\u0300-\u036f]', 'g');
function prefijoComun(nombres) {
  if (nombres.length < 2) return '';
  const norm = nombres.map((x) => x.toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '').replace(/[^a-z0-9]+/g, ' ').trim());
  let p = norm[0];
  for (const x of norm.slice(1)) { while (p && !x.startsWith(p)) p = p.slice(0, -1); }
  return p.replace(/\s*\d*$/, '').trim();
}
const hijosSonPartes = (n) => {
  const subs = subUtiles(n);
  return subs.length > 0 && subs.every((h) => RE_PARTE.test(h.nombre) || SUB_PORTADAS.test(h.nombre) || /^(extras?|subs?|subt[ií]tulos|subtitles|bonus|featurettes?|materiales?|resources|recursos|ejercicios|exercises)$/i.test(h.nombre));
};

/**
 * Decide qué hacer con cada parte del árbol. Devuelve la lista de ACCIONES:
 *   { tipo:'inbox'|'preproceso'|'av'|'dejar', abs, rel, ficheros?:string[], motivo, n, bytes, muestra?, av? }
 * `ficheros` (opcional) = solo esos ficheros de la carpeta (los sueltos de una carpeta contenedora).
 */
export async function decidir(raizNodo, { docs = true, av = true } = {}) {
  const acciones = [];
  const accion = (a) => acciones.push(a);

  async function visitar(n) {
    if (n.ilegible) { accion({ tipo: 'dejar', abs: n.abs, rel: n.rel, motivo: 'carpeta ilegible' }); return; }
    const t = n.tot;
    const lib = libDe(t);

    // ── Sin documentos: audiovisual, o nada que hacer ───────────────────────────────────────────────────────
    if (lib === 0 || (av && dominaVideo(n))) {
      if (av && (t.video || t.audio)) await decidirAudiovisual(n);
      return;
    }
    if (!docs) { for (const h of n.hijos) await visitar(h); return; }

    // ── Con documentos ──────────────────────────────────────────────────────────────────────────────────────
    if (await esCarpetaCdDePrograma(n.abs)) {
      accion({ tipo: 'dejar', abs: n.abs, rel: n.rel, motivo: 'CD de programa (software)', n: t.ficheros, bytes: t.bytes });
      return;
    }
    if (pareceePersonal(n)) {
      accion({ tipo: 'dejar', abs: n.abs, rel: n.rel, motivo: 'parecen documentos personales', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 6) });
      return;
    }
    const subs = subUtiles(n);
    if (n.rel && await esLibroHtml(n.abs)) {
      accion({ tipo: 'preproceso', abs: n.abs, rel: n.rel, motivo: 'libro en HTML', n: lib, bytes: t.bytes, muestra: muestraNombres(n) });
      return;
    }
    if (n.rel && !subs.length) {
      // Carpeta sin subcarpetas: ¿un libro, una obra en tomos, o algo más complejo?
      const soloComprimidos = n.ficheros.every((f) => !/^(doc|audiolibro)$/.test(f.clase));
      const { compleja } = await evaluarComplejidad(n.abs);
      if (!compleja && !soloComprimidos) {
        accion({ tipo: 'inbox', abs: n.abs, rel: n.rel, motivo: 'un documento', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 4) });
        return;
      }
      if (await sonTomosDeObra(n.abs)) {
        accion({ tipo: 'inbox', abs: n.abs, rel: n.rel, motivo: `obra en ${t.doc} volúmenes numerados`, n: lib, bytes: t.bytes, muestra: muestraNombres(n, 4) });
        return;
      }
      // Solo audio + algún documento de acompañamiento: ¿un audiolibro?
      if (t.audio && t.doc <= 1 && !t.video) {
        const ma = await musicaOAudiolibro(n.abs, { rutaRel: n.rel });
        if (ma.tipo === 'audiolibro') {
          accion({ tipo: 'inbox', abs: n.abs, rel: n.rel, motivo: 'audiolibro', n: ma.pistas, bytes: t.bytes, señales: ma.señales });
          return;
        }
      }
    }
    // Carpeta compleja pero manejable: entera a PreProceso (con su estructura). Un CONTENEDOR puro (sin documentos
    // propios, solo subcarpetas) no se manda entero salvo que sus subcarpetas sean partes de una misma cosa (tomos,
    // números, una serie con prefijo común): «Libros/» con tres libros sin relación se reparte libro a libro, para
    // que cada uno vaya directo al Inbox si es simple; «Astérix/» con sus álbumes va junta (la serie es contexto).
    const contenedorPuro = !docsPropios(n).length;
    const unaSerie = hijosSonPartes(n) || prefijoComun(subs.map((h) => h.nombre)).length >= 5;
    if (n.rel && lib <= MAX_DOCS_UNIDAD && t.bytes <= MAX_BYTES_UNIDAD && (!contenedorPuro || unaSerie)) {
      accion({ tipo: 'preproceso', abs: n.abs, rel: n.rel, motivo: subs.length ? `${lib} documento(s) en ${subs.length + 1} carpeta(s)` : `${lib} documento(s)`, n: lib, bytes: t.bytes, muestra: muestraNombres(n) });
      return;
    }
    // Demasiado grande (o la raíz): sus ficheros sueltos van juntos a PreProceso y se baja a cada subcarpeta.
    const sueltos = docsPropios(n);
    if (sueltos.length) {
      // Con cada documento viajan sus acompañantes del mismo nombre (la portada «X.jpg» de «X.pdf», su «X.opf»…).
      const bases = new Set(sueltos.map((f) => path.parse(f.n).name.toLowerCase()));
      const grupo = n.ficheros.filter((f) => bases.has(path.parse(f.n).name.toLowerCase()) || sueltos.includes(f)).map((f) => f.n);
      accion({ tipo: 'preproceso', abs: n.abs, rel: n.rel, ficheros: grupo, motivo: `${sueltos.length} documento(s) sueltos de una carpeta grande`,
        n: sueltos.length, bytes: n.ficheros.filter((f) => grupo.includes(f.n)).reduce((s, f) => s + f.b, 0), muestra: grupo.slice(0, 12) });
    }
    for (const h of n.hijos) await visitar(h);
  }

  /** Lo audiovisual de una carpeta sin documentos (o donde domina el vídeo). */
  async function decidirAudiovisual(n) {
    const videos = n.ficheros.filter((f) => f.clase === 'video');
    const audios = n.ficheros.filter((f) => f.clase === 'audio');
    // Una carpeta que ya tiene guía del usuario (o de otro agente) no se reinterpreta.
    if (n.tieneGuia) {
      const g = await leerGuia(n.abs);
      if (g && g.perfil?.origen !== 'scout') { accion({ tipo: 'dejar', abs: n.abs, rel: n.rel, motivo: 'ya tiene _guia.json propia' }); return; }
    }
    const unaSolaCosa = !!n.rel && hijosSonPartes(n);
    if (videos.length || (unaSolaCosa && n.tot.video)) {
      const otros = n.ficheros.filter((f) => f.clase !== 'video').map((f) => f.n);
      // Los vídeos de las subcarpetas cuentan si la carpeta es UNA cosa (temporadas, módulos de un curso, CD1/CD2).
      const todosVideos = [];
      const recoger = (x) => { for (const f of x.ficheros) if (f.clase === 'video') todosVideos.push({ n: f.n, b: f.b }); for (const h of x.hijos) recoger(h); };
      recoger(n);
      const c = clasificarCarpetaVideo({ nombre: n.nombre, rutaRel: n.rel, videos: todosVideos, otros });
      if (c.tipo === 'coleccion-videos' || (!n.rel && videos.length)) {
        // Varias películas sueltas en la misma carpeta (o vídeos en la raíz): cada una a su carpeta.
        for (const v of videos.filter((v) => !esMuestra(v.n))) {
          const p = parsearNombreAudiovisual(v.n);
          const pistas = pistasDeClase(`${n.rel} ${v.n}`);
          const tipo = pistas.includes('documental') ? 'documental' : pistas.includes('tutorial') ? 'tutorial' : 'pelicula';
          const base = path.parse(v.n).name.toLowerCase();
          const acomp = n.ficheros.filter((f) => f.n !== v.n && path.parse(f.n).name.toLowerCase().startsWith(base)).map((f) => f.n);
          accion({ tipo: 'av', abs: n.abs, rel: n.rel, ficheros: [v.n, ...acomp], motivo: `${tipo} (fichero suelto)`, n: 1, bytes: v.b,
            av: { tipo, titulo: p.titulo || v.n, anio: p.anio, tres_d: p.tres_d || undefined, calidad: p.calidad, idiomas: p.idiomas,
              confianza: pistas.length ? 'media' : 'baja', por_confirmar: true, señales: pistas } });
        }
        for (const h of n.hijos) await visitar(h);
        return;
      }
      accion({ tipo: 'av', abs: n.abs, rel: n.rel, motivo: c.tipo, n: todosVideos.length, bytes: n.tot.bytes, av: c });
      return;
    }
    // En la raíz nunca: sería mover la unidad entera.
    if (n.rel && (audios.length || (unaSolaCosa && n.tot.audio))) {
      const ma = await musicaOAudiolibro(n.abs, { rutaRel: n.rel });
      if (ma.tipo === 'musica') {
        accion({ tipo: 'av', abs: n.abs, rel: n.rel, motivo: 'musica', n: ma.pistas, bytes: n.tot.bytes,
          av: { tipo: 'musica', artista: ma.artista, titulo: ma.titulo, anio: ma.anio, pistas: ma.pistas, confianza: 'media', por_confirmar: false, señales: ma.señales } });
        return;
      }
      if (ma.tipo === 'audiolibro') {
        accion({ tipo: 'inbox', abs: n.abs, rel: n.rel, motivo: 'audiolibro', n: ma.pistas, bytes: n.tot.bytes, señales: ma.señales });
        return;
      }
      accion({ tipo: 'dejar', abs: n.abs, rel: n.rel, motivo: `audio dudoso (música ${ma.puntos.musica} · audiolibro ${ma.puntos.audiolibro})`, n: ma.pistas, bytes: n.tot.bytes, señales: ma.señales });
    }
    // Sin vídeo ni audio propios: lo audiovisual está más abajo.
    for (const h of n.hijos) await visitar(h);
  }

  await visitar(raizNodo);
  return acciones;
}

// ═══ 3. EJECUCIÓN ═══════════════════════════════════════════════════════════════════════════════════════════

const OCULTA = '.scout-';
const existe = (p) => fs.access(p).then(() => true, () => false);

/**
 * Restos de una ejecución cortada: carpetas «.scout-X» que se quedaron a medio camino en un destino. Se renombran
 * a «X» (con un nombre libre): lo que se movió tiene que verse. Devuelve la lista de recuperadas.
 */
export async function recuperarRestos(dirs) {
  const hechas = [];
  for (const dir of dirs) {
    let ents = [];
    try { ents = await fs.readdir(dir); } catch { continue; }
    for (const e of ents) {
      if (!e.startsWith(OCULTA)) continue;
      const visible = await destinoLibre(path.join(dir, e.slice(OCULTA.length)));
      await fs.rename(path.join(dir, e), visible);
      hechas.push(visible);
    }
  }
  return hechas;
}

/** Nombre de carpeta seguro en Windows y Linux. */
const nombreSeguro = (s) => String(s || 'sin nombre').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 150) || 'sin nombre';

/** Mueve una carpeta entera o solo algunos de sus ficheros a `final`, pasando por la oculta «.scout-…». */
async function moverUnidad(a, final) {
  const oculta = path.join(path.dirname(final), OCULTA + path.basename(final));
  if (!a.ficheros) {
    await moverArbol(a.abs, oculta);
  } else {
    await fs.mkdir(oculta, { recursive: true });
    const hechos = [];
    try {
      for (const f of a.ficheros) {
        await moverArbol(path.join(a.abs, f), path.join(oculta, f));
        hechos.push(f);
      }
    } catch (e) {
      // Se devuelve lo ya movido a su sitio: o todo, o nada.
      for (const f of hechos) await moverArbol(path.join(oculta, f), path.join(a.abs, f)).catch(() => {});
      await fs.rm(oculta, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }
  await fs.mkdir(path.dirname(final), { recursive: true });
  await fs.rename(oculta, final);
}

/** ¿Sigue el origen como lo vio el seco? (existe y con los mismos ficheros y bytes) */
export async function sigueComoEnSeco(a) {
  if (!a.ficheros) {
    if (!(await existe(a.abs))) return false;
    if (a.huella == null) return true;
    const h = await huella(a.abs).catch(() => null);
    return !!h && h.n === a.huella.n && h.bytes === a.huella.bytes;
  }
  for (const f of a.ficheros) if (!(await existe(path.join(a.abs, f)))) return false;
  return true;
}

/**
 * Aplica UNA acción. `destinos` = { raiz, inbox, preprocesoDrop } (preprocesoDrop: la carpeta OCULTA del deje de
 * esta ejecución en PreProceso; se hace visible al final con `publicarDrop`). Devuelve { destino }.
 */
export async function aplicarAccion(a, { raiz, inbox, preprocesoDrop }) {
  if (a.tipo === 'inbox') {
    const nombre = a.ficheros ? path.parse(a.ficheros[0]).name : path.basename(a.abs);
    const final = await destinoLibre(path.join(inbox, nombreSeguro(nombre)));
    await moverUnidad(a, final);
    return { destino: final };
  }
  if (a.tipo === 'preproceso') {
    // La ruta relativa se conserva dentro del deje: la inspección ve la carpeta de la serie, de la materia…
    const enDrop = path.join(preprocesoDrop, ...a.rel.split('/').filter(Boolean));
    if (a.ficheros) {
      // Sueltos de una carpeta grande: a la carpeta que les corresponde (la misma ruta relativa), sin pisar nada.
      await fs.mkdir(enDrop, { recursive: true });
      for (const f of a.ficheros) await moverArbol(path.join(a.abs, f), await destinoLibre(path.join(enDrop, f)));
      return { destino: enDrop };
    }
    const final = await destinoLibre(enDrop);
    await fs.mkdir(path.dirname(final), { recursive: true });
    await moverArbol(a.abs, final);
    return { destino: final };
  }
  if (a.tipo === 'av') {
    const carpetaTipo = CARPETAS_AV[a.av.tipo] || CARPETAS_AV.pelicula;
    const titulo = a.av.tipo === 'musica' && a.av.artista ? `${a.av.artista} - ${a.av.titulo}` : a.av.titulo;
    // Una obra suelta (película, documental, concierto) se llama «Título (año)»: el nombre de su carpeta de origen
    // puede ser genérico («Pelis»). Una serie, un curso o un disco conservan el suyo, que suele ser el título.
    const obraSuelta = a.ficheros || ['pelicula', 'documental', 'concierto'].includes(a.av.tipo);
    const nombre = obraSuelta
      ? nombreSeguro(a.av.anio ? `${titulo} (${a.av.anio})` : titulo)
      : path.basename(a.abs);
    const final = await destinoLibre(path.join(raiz, carpetaTipo, nombre));
    await moverUnidad(a, final);
    await escribirGuiaAudiovisual(final, a.av);
    return { destino: final };
  }
  return { destino: null };
}

/** El `_guia.json` de una carpeta audiovisual: qué es, para tratarlo en el futuro; y que no se catalogue como libro. */
export async function escribirGuiaAudiovisual(dir, av) {
  const ruta = path.join(dir, NOMBRE_GUIA);
  let previa = null;
  try { previa = JSON.parse(await fs.readFile(ruta, 'utf8')); } catch { /* no había */ }
  if (previa && previa.perfil?.origen && previa.perfil.origen !== 'scout') return false;   // del usuario: no se toca
  const limpio = Object.fromEntries(Object.entries(av).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length)));
  const guia = { accion: 'omitir', perfil: { origen: 'scout' }, audiovisual: { ...limpio, fecha: new Date().toISOString().slice(0, 10), version: 1 } };
  await fs.writeFile(ruta, JSON.stringify(guia, null, 2), 'utf8');
  return true;
}

/** Hace visible el deje de PreProceso de esta ejecución (si se llegó a crear). */
export async function publicarDrop(preprocesoDrop) {
  if (!(await existe(preprocesoDrop))) return null;
  const visible = await destinoLibre(path.join(path.dirname(preprocesoDrop), path.basename(preprocesoDrop).slice(OCULTA.length)));
  await fs.rename(preprocesoDrop, visible);
  return visible;
}
