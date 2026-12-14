/**
 * AUDIO DE UN DOCUMENTO — el material de audio que acompaña a un número de revista (o a un libro) va DENTRO de su
 * ficha, no como un audiolibro aparte (14-dic).
 *
 * Caso Hot English: cada año venía como
 *     Learn Hot English 2013/
 *       Learn Hot English 2013 03.pdf          ← el número (nº 132)
 *       Learn Hot English 2013 03 (audio)/     ← su audio
 * La inspección solo escribió la guía de revista; las subcarpetas «(audio)» se catalogaron como 49 audiolibros
 * sueltos (títulos del ID3: «Number 120 - January 2012», «Issue 11-2013», «Learn Hot English 03»; CDU 82), y 15 de
 * ellos dos veces, porque el envío venía repetido («….part1») y la «colección de audiolibros» no mira si cada miembro
 * ya estaba.
 *
 * Reglas:
 *   · EMPAREJAR por el NOMBRE: la carpeta de audio se llama como el fichero del documento más una marca de audio
 *     («(audio)», «audio», «mp3», «CD»…). Es la señal fuerte y la única que se aplica sola.
 *   · CORROBORAR con lo que dicen las pistas: el nº («HE 133 - trk 01», «Number 120») y la fecha («January 2012»,
 *     «Issue 11-2013»). Si contradicen al documento, no se adjunta: se informa.
 *   · Sin nombre común, por NÚMERO o FECHA dentro de la misma cabecera. Un número que solo tiene nº (o solo fecha)
 *     se FECHA POR SUS VECINOS (`fechaPorVecinos`): si los números de alrededor con nº y fecha avanzan al mismo paso
 *     que los meses, el del medio cae en su sitio. Si no cuadra (números dobles, especiales), no se inventa nada.
 *   · ADJUNTAR: la carpeta pasa a `<carpeta del documento>/Audio/`; el documento gana `audios[]` (el reproductor de
 *     la ficha ya lo sabe tocar), el formato «audio» y la entrada en `adjuntos[]`. Una segunda copia IDÉNTICA (byte
 *     a byte) va a la Papelera; una DISTINTA se conserva como «Audio (2)», sin tocar la lista de pistas.
 *
 * Consumidores: scripts/adjuntar-audio-documentos.js (lo ya catalogado: retira las fichas de audiolibro, con
 * redirección) y vigilante.js (la ingesta: la carpeta de audio espera a su documento y se le adjunta).
 */
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { carpetaDeDoc, DIR_CDU, MARCA_RUTA_FIJA } from '../mantenimiento/util-mantenimiento.js';
import { moverArbol, destinoLibre } from './mover-arbol.js';
import { reciclar, reciclarCarpeta, dirPapelera } from './papelera.js';
import { anotarMovimiento } from './diario-movimientos.js';
import { normalizarPermisos } from './permisos.js';
import { indexarDoc, desindexarDoc } from './indice-busqueda.js';
import { eliminarColeccionVacia } from './gestion-grupos.js';
import { esAudio } from './lector-audio.js';   // fuente única de extensiones de audio

// ── Utilidades puras ─────────────────────────────────────────────────────────────────────────────────────


/** Extensiones de documento con las que se busca «el fichero del mismo nombre». */
const EXT_DOCUMENTO = ['.pdf', '.epub', '.djvu', '.cbz', '.cbr', '.mobi', '.azw3', '.chm'];

/**
 * Marca de audio en un nombre de carpeta, como palabra suelta, entre paréntesis o corchetes, al principio o al final:
 * «X (audio)», «X [Audio CD]», «X - audio», «X mp3», «Audio X». Solo al borde: «Audio Engineering Handbook» no es el
 * audio de nada (la marca va al principio, pero el resto no es el nombre de ningún fichero, y eso se comprueba).
 */
const MARCA = '(?:audio(?:\\s*cds?)?|audios|mp3|cds?|tracks|pistas)';
const RE_MARCA_FINAL = new RegExp(`[\\s._-]*[\\(\\[]?\\s*${MARCA}\\s*[\\)\\]]?\\s*$`, 'i');
const RE_MARCA_INICIAL = new RegExp(`^\\s*[\\(\\[]?\\s*${MARCA}\\s*[\\)\\]]?[\\s._-]+`, 'i');

/**
 * Nombre de una carpeta de audio sin su marca: «Learn Hot English 2013 03 (audio)» → {base:«Learn Hot English 2013
 * 03», marcado:true}. Sin marca → {base: nombre, marcado:false}.
 */
export function nombreSinMarcaAudio(nombre) {
  const original = String(nombre || '').trim();
  let base = original.replace(RE_MARCA_FINAL, '').trim();
  if (base === original) base = original.replace(RE_MARCA_INICIAL, '').trim();
  const marcado = base !== original && base.length >= 3;
  return { base: marcado ? base : original, marcado };
}

/**
 * ¿Basta este nombre para buscar su documento en TODA la biblioteca? Un nombre genérico («2013 03», «CD 1», «01»)
 * casaría con el fichero de cualquier otra revista: solo vale como hermano en la misma carpeta. Hacen falta al
 * menos 6 letras.
 */
export function nombreDistintivo(base) {
  return (String(base || '').match(new RegExp('\\p{L}', 'gu')) || []).length >= 6;
}

/** Clave de comparación de nombres: sin extensión de documento, sin acentos, minúsculas, solo letras y dígitos. */
export function claveNombre(nombre) {
  let s = String(nombre || '').trim();
  const ext = path.extname(s).toLowerCase();
  if (EXT_DOCUMENTO.includes(ext)) s = s.slice(0, -ext.length);
  return s.normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '').toLowerCase()
    .replace(new RegExp('[^a-z0-9]+', 'g'), ' ').trim();
}

// Meses en los idiomas de las revistas que llegan (inglés, español, francés, alemán, italiano), por sus 3 letras.
const MESES = {
  jan: 1, ene: 1, gen: 1, janv: 1, jän: 1,
  feb: 2, fev: 2, fév: 2, febr: 2,
  mar: 3, mär: 3, mrz: 3,
  apr: 4, abr: 4, avr: 4,
  may: 5, mai: 5, mag: 5,
  jun: 6, jui: 6, giu: 6,
  jul: 7, lug: 7,
  aug: 8, ago: 8, aou: 8, aoû: 8,
  sep: 9, set: 9,
  oct: 10, okt: 10, ott: 10,
  nov: 11,
  dec: 12, dic: 12, déc: 12, dez: 12,
};
// «juin»/«juillet» comparten «jui»: se distinguen aparte.
function mesDePalabra(palabra) {
  const p = String(palabra || '').toLowerCase();
  if (p.startsWith('juin')) return 6;
  if (p.startsWith('juil')) return 7;
  return MESES[p.slice(0, 3)] || null;
}
const RE_MES_ANIO = new RegExp('\\b([a-zà-ÿ]{3,10})\\.?\\s+(?:de\\s+)?((?:19|20)\\d\\d)\\b', 'i');
const RE_MM_AAAA = new RegExp('\\b(0?[1-9]|1[0-2])\\s*[-/._]\\s*((?:19|20)\\d\\d)\\b');
const RE_AAAA_MM = new RegExp('\\b((?:19|20)\\d\\d)[\\s._-]+(0[1-9]|1[0-2])\\b');
const RE_NUMERO = new RegExp('\\b(?:HE|number|num|n[º°o]|no|nr|issue\\s+no|issue\\s+number)\\.?\\s*(\\d{1,4})\\b', 'i');

/** Fecha (año + mes) de un texto: «January 2012», «noviembre de 2014», «11-2013», «2013 03». O null. */
export function fechaDeTexto(texto) {
  const t = String(texto || '');
  let m = t.match(RE_MES_ANIO);
  if (m) {
    const mes = mesDePalabra(m[1]);
    if (mes) return { anio: Number(m[2]), mes };
  }
  m = t.match(RE_MM_AAAA);
  if (m) return { anio: Number(m[2]), mes: Number(m[1]) };
  m = t.match(RE_AAAA_MM);
  if (m) return { anio: Number(m[1]), mes: Number(m[2]) };
  return null;
}

/** Nº de número de un texto: «Number 120», «HE 133 - trk 01», «nº 57», «Issue No. 144». O null. */
export function numeroDeTexto(texto) {
  const m = String(texto || '').match(RE_NUMERO);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/**
 * Lo que dice el AUDIO de sí mismo: nº y fecha, del título y de los nombres de las pistas (el valor que más se
 * repite entre las pistas; con uno solo basta en el título). Nunca del nombre de la carpeta: ese es el que se usa
 * para emparejar, y corroborar con él mismo no corroboraría nada.
 */
export function identidadDeAudio({ titulo = '', pistas = [] } = {}) {
  const contar = (valores) => {
    const n = new Map();
    for (const v of valores.filter((x) => x != null)) n.set(v, (n.get(v) || 0) + 1);
    let mejor = null, max = 0;
    for (const [v, c] of n) if (c > max) { mejor = v; max = c; }
    return mejor;
  };
  const numero = numeroDeTexto(titulo) || contar(pistas.map((p) => numeroDeTexto(p)));
  const fechaT = fechaDeTexto(titulo);
  const fechaP = contar(pistas.map((p) => { const f = fechaDeTexto(p); return f ? `${f.anio}-${f.mes}` : null; }));
  const fecha = fechaT || (fechaP ? { anio: Number(fechaP.split('-')[0]), mes: Number(fechaP.split('-')[1]) } : null);
  return { numero: numero || null, anio: fecha?.anio || null, mes: fecha?.mes || null };
}

/** Nº y fecha que la FICHA de un número de revista ya sabe (nº, año/mes, clave). */
export function identidadDeNumero(doc = {}) {
  const deClave = String(doc.clave_numero || '').match(/^n(\d+)$/);
  const numero = parseInt(doc.numero_issue, 10) || (deClave ? Number(deClave[1]) : null);
  let anio = parseInt(doc.año_edicion, 10) || null, mes = parseInt(doc.mes_publicacion, 10) || null;
  const c = String(doc.clave_numero || '').match(/^(\d{4})-(\d{2})$/);
  if (c) { anio = Number(c[1]); mes = Number(c[2]); }
  return { numero: numero || null, anio, mes: mes >= 1 && mes <= 12 ? mes : null };
}

/** ¿Se contradicen dos identidades? Devuelve el motivo o null. Lo que falta en una de las dos no contradice. */
export function contradiccion(a = {}, b = {}) {
  if (a.numero && b.numero && a.numero !== b.numero) return `nº ${a.numero} ≠ nº ${b.numero}`;
  if (a.anio && b.anio && a.mes && b.mes && (a.anio !== b.anio || a.mes !== b.mes)) {
    return `${a.mes}/${a.anio} ≠ ${b.mes}/${b.anio}`;
  }
  return null;
}

const mesesDesde0 = (anio, mes) => anio * 12 + (mes - 1);

/**
 * FECHA POR LOS VECINOS: un número que solo tiene nº se fecha con los de su cabecera que tienen nº y fecha. Solo si
 * queda ENTRE dos anclas que avanzan al mismo paso (tantos números como meses: mensual sin dobles en medio); fuera de
 * ese caso no se adivina (un número doble o un especial descuadra la cuenta).
 * @param anclas [{numero, anio, mes}]  números de la misma cabecera con nº y fecha
 * @returns {{anio, mes}|null}
 */
export function fechaPorVecinos(anclas, numero) {
  const validas = anclas.filter((x) => x.numero && x.anio && x.mes).sort((a, b) => a.numero - b.numero);
  let antes = null, despues = null;
  for (const a of validas) {
    if (a.numero === numero) return { anio: a.anio, mes: a.mes };
    if (a.numero < numero) antes = a;
    else if (!despues) despues = a;
  }
  if (!antes || !despues) return null;
  const pasoNumeros = despues.numero - antes.numero;
  const pasoMeses = mesesDesde0(despues.anio, despues.mes) - mesesDesde0(antes.anio, antes.mes);
  if (pasoNumeros !== pasoMeses) return null;
  const m = mesesDesde0(antes.anio, antes.mes) + (numero - antes.numero);
  return { anio: Math.floor(m / 12), mes: (m % 12) + 1 };
}

/** Nº por los vecinos: el inverso de `fechaPorVecinos` (un número que solo tiene fecha). */
export function numeroPorVecinos(anclas, anio, mes) {
  const objetivo = mesesDesde0(anio, mes);
  const validas = anclas.filter((x) => x.numero && x.anio && x.mes)
    .map((x) => ({ ...x, m: mesesDesde0(x.anio, x.mes) })).sort((a, b) => a.m - b.m);
  let antes = null, despues = null;
  for (const a of validas) {
    if (a.m === objetivo) return a.numero;
    if (a.m < objetivo) antes = a;
    else if (!despues) despues = a;
  }
  if (!antes || !despues) return null;
  if (despues.numero - antes.numero !== despues.m - antes.m) return null;
  return antes.numero + (objetivo - antes.m);
}

// ── Disco ────────────────────────────────────────────────────────────────────────────────────────────────

/** Ficheros de un árbol (rutas relativas con «/») con su tamaño, sin ocultos. */
async function inventario(dir, rel = '') {
  const out = [];
  let ents = [];
  try { ents = await fs.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await inventario(dir, r));
    else {
      let bytes = 0;
      try { bytes = (await fs.stat(path.join(dir, r))).size; } catch { /* desapareció */ }
      out.push({ rel: r, bytes });
    }
  }
  return out;
}

/** Solo las pistas de audio del inventario, por nombre: lo que define «el mismo audio». */
async function pistasDe(dir) {
  return (await inventario(dir)).filter((f) => esAudio(f.rel)).sort((a, b) => a.rel.localeCompare(b.rel));
}

async function sha256(fichero) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    createReadStream(fichero).on('error', reject).on('data', (b) => h.update(b)).on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * ¿Dos carpetas tienen el MISMO audio? Mismas pistas (nombre relativo y tamaño) y, con `bytes:true`, el mismo
 * contenido byte a byte (SHA-256 de cada pista). Sin pistas en alguna → no.
 */
export async function mismoAudio(dirA, dirB, { bytes = false } = {}) {
  const [a, b] = await Promise.all([pistasDe(dirA), pistasDe(dirB)]);
  if (!a.length || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].rel !== b[i].rel || a[i].bytes !== b[i].bytes) return false;
  if (!bytes) return true;
  for (let i = 0; i < a.length; i++) {
    const [ha, hb] = await Promise.all([sha256(path.join(dirA, a[i].rel)), sha256(path.join(dirB, b[i].rel))]);
    if (ha !== hb) return false;
  }
  return true;
}

const existe = (p) => fs.access(p).then(() => true, () => false);

/**
 * Busca en la PAPELERA una carpeta de audio que falta en el árbol: mismo nombre de carpeta y las MISMAS pistas (por
 * nombre de fichero). La más reciente. Caso 13-dic: el audio de «Learn Hot English 2013 05» desapareció del árbol
 * (copiarVerificado borró la carpeta de la colección al completarla) y su original estaba reciclado del Inbox.
 * @param nombreCarpeta  la hoja de su ruta_base («Learn Hot English 2013 05 (audio)»)
 * @param pistas  nombres de fichero de sus pistas (de la ficha)
 */
export async function buscarAudioEnPapelera(nombreCarpeta, pistas = []) {
  const quiero = pistas.map((n) => path.basename(String(n)).toLowerCase()).sort();
  if (!quiero.length) return null;
  const raiz = dirPapelera();
  let series = [];
  try { series = (await fs.readdir(raiz, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse(); }
  catch { return null; }
  // Hasta 3 niveles por debajo de cada serie: <serie>/<carpeta reciclada>/<colección>/<audio>.
  async function buscar(dir, nivel) {
    let ents = [];
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const abs = path.join(dir, e.name);
      if (e.name === nombreCarpeta) {
        const suyas = (await pistasDe(abs)).map((f) => path.basename(f.rel).toLowerCase()).sort();
        if (suyas.length === quiero.length && suyas.every((n, i) => n === quiero[i])) return abs;
      }
      if (nivel < 3) { const r = await buscar(abs, nivel + 1); if (r) return r; }
    }
    return null;
  }
  for (const s of series) {
    const r = await buscar(path.join(raiz, s), 1);
    if (r) return r;
  }
  return null;
}

// Restos de la ficha de audiolibro que no son el audio: no viajan a la carpeta del documento.
const RESTOS_FICHA = ['registro.json', 'registro.marc.xml', MARCA_RUTA_FIJA, '_guia.json', '_contenido.txt'];

// ── Adjuntar (núcleo común a la reparación y a la ingesta) ─────────────────────────────────────────────

/**
 * Lleva una carpeta de audio DENTRO de la carpeta del documento y lo anota en su ficha.
 *
 * @param db
 * @param doc        el documento (revista o libro) — con _id, ruta_base, titulo, formatos, audios, adjuntos
 * @param origen     carpeta de audio (absoluta)
 * @param opts.pistas  playlist ya hecha [{rel, titulo, orden?, grupo?, duracion?}] (rel dentro de `origen`). Si falta,
 *                     se hace del inventario, por orden de nombre.
 * @param opts.mover   true: se MUEVE (reparación, dentro del árbol CDU; se anota para la copia de seguridad);
 *                     false: se COPIA verificada y el origen va a la Papelera (ingesta, desde el Inbox)
 * @param opts.ejecutar  false = solo decir qué haría
 * @returns {{ok, accion:'adjuntado'|'duplicado'|'segunda-copia', destino?, pistas?, motivo?}}
 */
export async function adjuntarAudio(db, doc, origen, { pistas = null, mover = true, ejecutar = false } = {}) {
  const carpetaDoc = carpetaDeDoc(doc);
  if (!(await existe(carpetaDoc))) return { ok: false, motivo: `no está la carpeta del documento (${carpetaDoc})` };
  if (!(await existe(origen))) return { ok: false, motivo: `no está la carpeta de audio (${origen})` };
  // Una carpeta de audio que ES la del documento, o la contiene, o está dentro de ella (transmedia: libro y audio en
  // la misma carpeta) no se mueve: moverla arrastraría al documento.
  // Si el audio ya está en una SUBCARPETA del documento (transmedia: «0582468280/019 Treasure Island Audio»), se
  // adjunta EN SU SITIO, sin mover nada.
  const dentro = (a, b) => { const r = path.relative(path.resolve(a), path.resolve(b)); return !r.startsWith('..') && !path.isAbsolute(r); };
  if (dentro(origen, carpetaDoc)) {
    return { ok: false, motivo: 'la carpeta del audio es (o contiene) la del documento: se deja como está' };
  }
  const enSuSitio = dentro(carpetaDoc, origen);

  // ¿Ya tiene audio? El mismo → duplicado (se retira); otro distinto → se guarda al lado como «Audio (2)».
  const yaTiene = Array.isArray(doc.audios) && doc.audios.length > 0;
  let carpetaAudioPrevia = null;
  if (yaTiene) {
    const rel = String(doc.audios[0].ruta || '').slice(String(doc.ruta_base || '').length + 1).split('/')[0];
    if (rel) carpetaAudioPrevia = path.join(carpetaDoc, rel);
  }
  if (carpetaAudioPrevia && await existe(carpetaAudioPrevia)) {
    const igual = await mismoAudio(origen, carpetaAudioPrevia, { bytes: ejecutar });
    if (igual) {
      if (ejecutar) await reciclarCarpeta(origen, `audio-duplicado-${doc._id}`);
      return { ok: true, accion: 'duplicado', destino: carpetaAudioPrevia };
    }
  }

  const destino = enSuSitio ? origen : await destinoLibre(path.join(carpetaDoc, 'Audio'));
  const relDestino = path.relative(carpetaDoc, destino).split(path.sep).join('/');   // «Audio» o la subcarpeta de siempre
  const nombreDestino = relDestino.split('/')[0];
  const lista = pistas || (await pistasDe(origen)).map((f, i) => ({ rel: f.rel, titulo: path.basename(f.rel, path.extname(f.rel)), orden: i + 1 }));
  if (!lista.length) return { ok: false, motivo: 'la carpeta no tiene pistas de audio' };
  const accion = yaTiene ? 'segunda-copia' : 'adjuntado';
  if (!ejecutar) return { ok: true, accion, destino, pistas: lista.length };

  // 1) Ficheros: mover (árbol CDU → árbol CDU, se anota para que la copia de seguridad replique el «mv») o copiar
  //    verificada desde el Inbox y mandar el origen a la Papelera.
  if (enSuSitio) {
    // nada que mover
  } else if (mover) {
    await moverArbol(origen, destino);
    await anotarMovimiento(DIR_CDU, origen, destino);
  } else {
    await moverArbol(origen, destino, { conservarOrigen: true });
    await reciclarCarpeta(origen, `audio-adjuntado-${doc._id}`);
  }
  // Los sidecars de la ficha de audiolibro y su marca no son audio: a la Papelera.
  await reciclar(RESTOS_FICHA.map((n) => path.join(destino, n)), `restos-ficha-audio-${doc._id}`);
  await normalizarPermisos(destino);
  // La carpeta del documento lleva ahora material: Integridad no debe podarla (árbol preservado). La FICHA no se
  // marca `ruta_fija`, para que pueda seguir moviéndose con su CDU (reubicarPorCdu se lleva también las pistas).
  await fs.writeFile(path.join(carpetaDoc, MARCA_RUTA_FIJA), `audio adjunto: ${doc.titulo || doc._id}\n`).catch(() => {});

  // 2) Ficha: playlist (solo la primera copia), formato, adjuntos.
  const web = `${doc.ruta_base}/${relDestino}`;
  const set = { fecha_actualizacion: new Date() };
  if (!yaTiene) {
    set.audios = lista.map((p, i) => {
      const a = { ruta: `${web}/${p.rel}`, titulo: p.titulo || path.basename(p.rel, path.extname(p.rel)), orden: i + 1 };
      if (p.grupo) a.grupo = p.grupo;
      if (p.duracion) a.duracion = p.duracion;
      return a;
    });
  }
  const formatos = [...new Set([...(doc.formatos || []), 'audio'])];
  set.formatos = formatos;
  const adjuntos = (Array.isArray(doc.adjuntos) ? doc.adjuntos : []).filter((a) => a.nombre !== nombreDestino);
  adjuntos.push({ nombre: nombreDestino, tipo: 'carpeta', soloAdmin: false, bytes: 0, fecha: new Date() });
  set.adjuntos = adjuntos;
  set.material_adjunto = adjuntos.length;
  const alerta = yaTiene
    ? `Otra copia de su audio, distinta de la primera, guardada en «${nombreDestino}» (${lista.length} pistas).`
    : `Audio del documento adjuntado: ${lista.length} pistas en «${nombreDestino}».`;
  await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: set, $push: { alertas_agente: alerta } });
  await indexarDoc(db, doc._id).catch(() => {});
  return { ok: true, accion, destino, pistas: lista.length };
}

// ── Lo ya catalogado: fichas de audiolibro que son el audio de un documento ───────────────────────────

const PROY_DOC = { titulo: 1, nombre_archivo: 1, ruta_base: 1, tipo_recurso: 1, formatos: 1, audios: 1, adjuntos: 1,
  coleccion: 1, coleccion_nombre: 1, numero_issue: 1, clave_numero: 1, año_edicion: 1, mes_publicacion: 1 };
const PROY_AUDIO = { titulo: 1, ruta_base: 1, audios: 1, coleccion: 1, coleccion_nombre: 1, fecha_ingreso: 1, autores: 1 };

/**
 * Empareja las fichas de AUDIOLIBRO con el documento cuyo fichero se llama como su carpeta (sin la marca de audio).
 * @param opts.ids  limitar a estas fichas de audio
 * @returns {Promise<{grupos: Array<{doc, audios:[{audio, identidad, contradice}]}>, sinPareja: number}>}
 */
export async function emparejarAudiosCatalogados(db, { ids = null } = {}) {
  const bib = db.collection('biblioteca');
  const filtroAudio = { naturaleza: 'audiolibro' };
  if (ids?.length) filtroAudio._id = { $in: ids.map((x) => new ObjectId(String(x))) };
  const audios = await bib.find(filtroAudio, { projection: PROY_AUDIO }).toArray();

  // Índice de documentos por su nombre de fichero, solo de los nombres que interesan (los de las carpetas de audio
  // con marca), para no recorrer las 88.000 fichas.
  const candidatos = new Map();   // nombre de fichero → audios que lo piden
  for (const a of audios) {
    const hoja = String(a.ruta_base || '').split('/').pop();
    const { base, marcado } = nombreSinMarcaAudio(hoja);
    if (!marcado || !nombreDistintivo(base)) continue;
    for (const ext of EXT_DOCUMENTO) {
      const n = base + ext;
      if (!candidatos.has(n)) candidatos.set(n, []);
      candidatos.get(n).push(a);
    }
  }
  const docs = candidatos.size
    ? await bib.find({ nombre_archivo: { $in: [...candidatos.keys()] }, naturaleza: { $ne: 'audiolibro' } }, { projection: PROY_DOC }).toArray()
    : [];

  const porDoc = new Map();
  const emparejados = new Set();
  for (const d of docs) {
    const piden = candidatos.get(d.nombre_archivo) || [];
    for (const a of piden) {
      if (emparejados.has(String(a._id))) continue;
      emparejados.add(String(a._id));
      const identidad = identidadDeAudio({ titulo: a.titulo, pistas: (a.audios || []).map((p) => path.basename(String(p.ruta || ''))) });
      // Se contrasta con el documento: su nº de ficha y la fecha que lleva su NOMBRE (que es el que casa con la
      // carpeta). La fecha de la ficha se informa aparte: puede ser ella la equivocada (nº 120 «febrero» = enero).
      const delDoc = identidadDeNumero(d);
      const fechaNombre = fechaDeTexto(path.basename(d.nombre_archivo, path.extname(d.nombre_archivo)));
      const contradice = contradiccion(identidad, { numero: delDoc.numero, anio: fechaNombre?.anio, mes: fechaNombre?.mes });
      const fechaFicha = contradiccion({ anio: identidad.anio || fechaNombre?.anio, mes: identidad.mes || fechaNombre?.mes }, { anio: delDoc.anio, mes: delDoc.mes });
      if (!porDoc.has(String(d._id))) porDoc.set(String(d._id), { doc: d, audios: [] });
      porDoc.get(String(d._id)).audios.push({ audio: a, identidad, contradice, fechaFicha });
    }
  }
  // Dentro de cada documento, primero la copia más antigua (la que se conserva si hay duplicadas).
  const grupos = [...porDoc.values()];
  for (const g of grupos) g.audios.sort((x, y) => new Date(x.audio.fecha_ingreso) - new Date(y.audio.fecha_ingreso));
  return { grupos, sinPareja: audios.length - emparejados.size };
}

/**
 * Retira la ficha de audiolibro cuyo audio ya vive en el documento: redirección al documento, selecciones y fichas
 * de lectura re-apuntadas, colección limpiada (y borrada si queda vacía, con su carpeta-contenedor si ya no guarda
 * más que sus propios restos).
 */
export async function retirarFichaAudio(db, audio, doc) {
  const bib = db.collection('biblioteca');
  await db.collection('redirecciones').updateOne({ _id: audio._id },
    { $set: { a: doc._id, motivo: 'audio adjuntado a su documento', fecha: new Date() } }, { upsert: true });
  await db.collection('redirecciones').updateMany({ a: audio._id }, { $set: { a: doc._id } });
  await db.collection('selecciones').updateMany({ docs: audio._id }, { $addToSet: { docs: doc._id } });
  await db.collection('selecciones').updateMany({ docs: audio._id }, { $pull: { docs: audio._id } });
  await db.collection('fichas_lectura').updateMany({ ambito: 'documento', ref: audio._id }, { $set: { ref: doc._id } });
  await bib.deleteOne({ _id: audio._id });
  await desindexarDoc(audio._id).catch(() => {});

  if (audio.coleccion) {
    await db.collection('colecciones').updateOne({ _id: audio.coleccion }, { $pull: { numeros: { _id: audio._id }, numeros_sin_fecha: audio._id } });
    const r = await eliminarColeccionVacia(db, audio.coleccion).catch(() => ({ ok: false }));
    if (r.ok) {
      // La carpeta de la colección (…/audiolibros/Learn Hot English 2013/) queda con su guía y su índice: si no
      // guarda NADA más, a la Papelera; si guarda algo, se deja (regla: una carpeta con ficheros no se toca).
      const contenedor = path.dirname(carpetaDeDoc(audio));
      const resto = (await inventario(contenedor)).filter((f) => !RESTOS_FICHA.includes(f.rel));
      if (!resto.length && path.resolve(contenedor) !== path.resolve(DIR_CDU)) await reciclarCarpeta(contenedor, 'coleccion-audio-vacia');
    }
  }
}

// ── Ingesta: un audiolibro que ya está catalogado con OTRO título ────────────────────────────────────

/**
 * La ficha de audiolibro que ya tiene EXACTAMENTE estas pistas (mismos nombres de fichero), o null. Para que una
 * «colección de audiolibros» no vuelva a catalogar uno que entró suelto con otro título: el 13-dic, 15 audios de
 * Hot English entraron dos veces — sueltos con el título del ID3 («Issue 01-2014») y en colección con el de la
 * carpeta («Learn Hot English 2014 01 (audio)») — y el anti-duplicados compara títulos. La confirmación byte a
 * byte la hace quien llama (`mismoAudio`), con la carpeta de la ficha encontrada.
 * @param rels  rutas relativas de las pistas del candidato
 */
export async function audiolibroConMismasPistas(db, rels = []) {
  const nombres = rels.map((r) => path.basename(String(r)).toLowerCase()).filter(esAudio).sort();
  if (!nombres.length) return null;
  const escapar = (s) => s.replace(new RegExp('[.*+?^${}()|[\\]\\\\]', 'g'), '\\$&');
  const candidatos = await db.collection('biblioteca').find(
    { naturaleza: 'audiolibro', 'audios.ruta': { $regex: `/${escapar(nombres[0])}$`, $options: 'i' } },
    { projection: { titulo: 1, ruta_base: 1, audios: 1 } }).limit(50).toArray();
  for (const c of candidatos) {
    const suyas = (c.audios || []).map((a) => path.basename(String(a.ruta || '')).toLowerCase()).sort();
    if (suyas.length === nombres.length && suyas.every((n, i) => n === nombres[i])) return c;
  }
  return null;
}

// ── Ingesta: una carpeta de audio del Inbox que acompaña a un documento ───────────────────────────────

/**
 * ¿Es esta carpeta el audio de un documento? Mira su nombre (sin la marca de audio) contra:
 *   1) un documento HERMANO en el Inbox (mismo nombre) → 'esperar' (se adjunta cuando se haya catalogado);
 *   2) un documento ya CATALOGADO con ese nombre de fichero → 'adjuntar';
 * y si no, 'no' (sigue las reglas de siempre: audiolibro…).
 * Solo carpetas cuyo nombre lleva la marca de audio y que tienen pistas.
 * @returns {Promise<{estado:'esperar'|'adjuntar'|'no', doc?, motivo?}>}
 */
export async function destinoDeCarpetaAudio(db, dirAudio) {
  const { base, marcado } = nombreSinMarcaAudio(path.basename(dirAudio));
  if (!marcado) return { estado: 'no' };
  const pistas = await pistasDe(dirAudio);
  if (!pistas.length) return { estado: 'no' };

  // 1) Su documento aún en el Inbox, al lado.
  const madre = path.dirname(dirAudio);
  let hermanos = [];
  try { hermanos = await fs.readdir(madre); } catch { /* sin madre legible */ }
  const clave = claveNombre(base);
  const hermano = hermanos.find((n) => EXT_DOCUMENTO.includes(path.extname(n).toLowerCase()) && claveNombre(n) === clave);
  if (hermano) return { estado: 'esperar', motivo: `espera a que se catalogue «${hermano}»` };

  // 2) Ya catalogado (el más reciente, si hubiera varios con el mismo nombre). Solo con un nombre distintivo.
  if (!nombreDistintivo(base)) return { estado: 'no' };
  const nombres = EXT_DOCUMENTO.map((e) => base + e);
  const doc = await db.collection('biblioteca').find(
    { nombre_archivo: { $in: nombres }, naturaleza: { $ne: 'audiolibro' } }, { projection: PROY_DOC })
    .sort({ fecha_ingreso: -1 }).limit(1).next();
  if (doc) return { estado: 'adjuntar', doc };
  return { estado: 'no' };
}

/** ¿Alguna subcarpeta DIRECTA es el audio de un documento? (para recorrer la carpeta por dentro en vez de tragársela
 *  entera como colección de audiolibros). */
export async function contieneAudiosDeDocumento(db, dir) {
  let ents = [];
  try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const r = await destinoDeCarpetaAudio(db, path.join(dir, e.name));
    if (r.estado !== 'no') return true;
  }
  return false;
}
