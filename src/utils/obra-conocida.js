/**
 * ¿ES ESTE NOMBRE UNA OBRA CONOCIDA? — «Yourcenar.MemoriasDeAdriano», «Ken Follett - Los pilares de la tierra (mp3)».
 *
 * Para SCOUT (5-dic, idea del usuario): una carpeta de audio cuyo nombre es «autor + título» de un libro que existe es,
 * casi seguro, la versión AUDIOLIBRO de esa obra, aunque el libro no esté en nuestra biblioteca. Se consulta:
 *   1. el FICHERO local (volcado OL+BNE, 58 M registros): ¿hay un libro con ese título de ese autor?
 *      (buscador-local·buscarEdicionesEnFichero: palabras del título en la columna título + apellido en autores);
 *   2. la BIBLIOTECA (Mongo, si hay conexión): ¿lo tenemos ya? (título exacto, sin mayúsculas ni acentos).
 *
 * El nombre se trocea de todas las formas razonables (autor delante o detrás, «-» como separador, CamelCase) y una
 * coincidencia solo vale si TODAS las palabras significativas del título del nombre están en el título del registro y
 * el apellido del autor está en sus autores. Las consultas son baratas (sin comodines ni ranking) y se cachean.
 */
import { buscarEdicionesEnFichero } from './buscador-local.js';

// Ruido de los nombres de carpetas de audio/vídeo: formatos, calidades, marcas de audiolibro, discos.
const RUIDO = new RegExp([
  '\\b(mp3|m4a|m4b|aac|flac|ogg|wma|wav|opus|\\d{2,3}\\s*kbps|kbps|vbr|cbr|320|192|128|64)\\b',
  '\\b(audio\\s*-?\\s*libros?|audio\\s*-?\\s*books?|audiolibro|audiobook|unabridged|abridged|integral|completo|complete)\\b',
  '\\b(cd|disco?|disc|parte?|part|vol(umen)?)\\s*\\d+\\b',
  '\\b(le[ií]do\\s+por|narrad[oa]\\s+por|read\\s+by|narrated\\s+by)\\b.*$',
  '\\[[^\\]]*\\]|\\([^)]*\\)',
].join('|'), 'gi');
const VACIAS = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'y', 'e', 'o', 'a', 'al', 'en', 'por', 'para', 'con',
  'the', 'of', 'and', 'an', 'to', 'in', 'on', 'for', 'le', 'les', 'des', 'du', 'et', 'il', 'lo', 'di', 'der', 'die', 'das', 'und']);

const sinAcentos = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const palabras = (s) => sinAcentos(s).match(/[\p{L}\p{N}]+/gu) || [];
const significativas = (s) => palabras(s).filter((w) => w.length >= 2 && !VACIAS.has(w));

/** «Yourcenar.MemoriasDeAdriano_128kbps» → «Yourcenar Memorias De Adriano». */
export function limpiarNombreObra(nombre) {
  return String(nombre || '')
    .replace(/\.[a-z0-9]{2,4}$/i, '')                      // extensión
    .replace(/([a-záéíóúñ])([A-ZÁÉÍÓÚÑ])/g, '$1 $2')       // CamelCase
    .replace(/[._]+/g, ' ')
    .replace(RUIDO, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Las particiones (autor, título) que se prueban, de más a menos probable:
 *   «A - B» → (A, B) y (B, A);  sin separador → autor = 1-3 primeras palabras o 1-3 últimas.
 */
export function particiones(nombreLimpio) {
  const out = [];
  const partes = nombreLimpio.split(/\s+[-–—]\s+|\s*[-–—]{2,}\s*/).map((s) => s.trim()).filter(Boolean);
  if (partes.length >= 2) {
    out.push({ autor: partes[0], titulo: partes.slice(1).join(' ') });
    out.push({ autor: partes[partes.length - 1], titulo: partes.slice(0, -1).join(' ') });
    return out;
  }
  const w = nombreLimpio.split(/\s+/);
  for (let k = 1; k <= Math.min(3, w.length - 1); k++) {
    out.push({ autor: w.slice(0, k).join(' '), titulo: w.slice(k).join(' ') });
    out.push({ autor: w.slice(-k).join(' '), titulo: w.slice(0, -k).join(' ') });
  }
  return out;
}

/** ¿El registro casa con (autor, título)? Todas las palabras del título del nombre en el suyo y el apellido en autores. */
function casa(fila, { autor, titulo }) {
  const tituloFila = new Set(palabras(`${fila.titulo} ${fila.subtitulo || ''}`));
  const delTitulo = significativas(titulo);
  if (!delTitulo.length || !delTitulo.every((w) => tituloFila.has(w))) return false;
  // Y que el título del registro no sea mucho más largo (un «Adriano» no es «Memorias de Adriano»): ≥ 60 % cubierto.
  const principal = significativas(String(fila.titulo).split(/\s[:.\-–—]\s|:\s/)[0]);
  if (principal.length && delTitulo.length / principal.length < 0.6) return false;
  const autores = sinAcentos((fila.autores || []).join(' '));
  return significativas(autor).filter((w) => w.length >= 3).some((w) => autores.includes(w));
}

/**
 * Las EDICIONES del Fichero de una obra cuyo título y autor ya se conocen (p. ej. por las etiquetas ID3 de un
 * audiolibro), con el mismo rigor que la búsqueda por nombre: todas las palabras del título en el del registro y el
 * apellido en sus autores. Son ediciones (la impresa, otro audio…), así que el llamador solo debe tomar de ellas lo
 * que es de la OBRA (CDU, idioma, sinopsis), nunca el ISBN ni la editorial.
 * @returns {Promise<Array|null>} null = sin Fichero
 */
export async function edicionesDeLaObra(titulo, autor, { limite = 40 } = {}) {
  const p = { titulo, autor };
  if (significativas(titulo).length === 0 || significativas(autor).filter((w) => w.length >= 3).length === 0) return [];
  const filas = await buscarEdicionesEnFichero(titulo, autor, { limite });
  if (filas === null) return null;
  return filas.filter((f) => casa(f, p));
}

const cache = new Map();

/**
 * @param {string} nombre  nombre de la carpeta (o del fichero)
 * @param {{db?: import('mongodb').Db}} opts  db: para mirar si la biblioteca ya tiene el libro (opcional)
 * @returns {Promise<null|{autor:string, titulo:string, isbn:string|null, idioma:string|null, anio:number|null,
 *           enBiblioteca:boolean, fuente:'fichero'|'biblioteca'}>}  null = no es una obra conocida (o no hay Fichero)
 */
export async function buscarObraConocida(nombre, { db = null } = {}) {
  const limpio = limpiarNombreObra(nombre);
  if (cache.has(limpio)) return cache.get(limpio);
  let hallada = null;
  for (const p of particiones(limpio)) {
    if (significativas(p.titulo).length === 0 || significativas(p.autor).filter((w) => w.length >= 3).length === 0) continue;
    const filas = await buscarEdicionesEnFichero(p.titulo, p.autor, { limite: 40 });
    if (filas === null) break;   // sin Fichero: no se puede cotejar
    const f = filas.find((x) => casa(x, p));
    if (f) {
      hallada = { autor: f.autores[0] || p.autor, titulo: f.titulo, isbn: f.isbn, idioma: f.idioma, anio: f.anio, enBiblioteca: false, fuente: 'fichero' };
      break;
    }
  }
  if (db) {
    try {
      // ¿Lo tenemos? Por el título hallado en el Fichero, o por cada partición si el Fichero no dijo nada.
      const titulos = hallada ? [hallada.titulo] : particiones(limpio).map((p) => p.titulo);
      for (const t of titulos) {
        if (significativas(t).length < 2) continue;
        const doc = await db.collection('biblioteca').findOne({ titulo: t }, { collation: { locale: 'es', strength: 1 }, projection: { titulo: 1, isbn: 1 } });
        if (doc) { hallada = { ...(hallada || { autor: null, idioma: null, anio: null, fuente: 'biblioteca' }), titulo: doc.titulo, isbn: hallada?.isbn || doc.isbn || null, enBiblioteca: true }; break; }
      }
    } catch { /* sin Mongo: solo el Fichero */ }
  }
  cache.set(limpio, hallada);
  return hallada;
}
