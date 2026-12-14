/**
 * AUDIOLIBRO PURO — una carpeta cuyo contenido es esencialmente AUDIO (sin PDFs de lectura estructurados) se
 * cataloga como UN documento `naturaleza:'audiolibro'` (no una colección): todas las pistas van como PLAYLIST
 * y TODAS las imágenes que la acompañan (portada, contraportada, escaneos del libreto) al CARRUSEL — nada se
 * pierde. Es el «caso particular de transmedia sin PDF de lectura».
 *
 * Identificación 100% barata y SIN IA, por orden:
 *   1) TAGS de audio (music-metadata): `album`→título, `artist`/`albumartist`→autor, `year`→año,
 *      `comment`→narrador. Es la fuente principal (ver utils/lector-audio.js).
 *   2) NOMBRE de carpeta (limpiando basura de ripeo: «[Livre audio]», «[MP3]», «[192kbps]», «(CD MP3)»,
 *      «.partN») → corrobora/rellena autor·título·año.
 *   3) (Siguiente fase) código de barras de la CONTRAPORTADA → EAN/ISBN → Fichero/APIs para la edición.
 *
 * Principio rector, como en transmedia: AÑADIR siempre, BORRAR nunca, VERIFICAR la copia íntegra ANTES de
 * reciclar el origen. La estructura de disco se conserva VERBATIM (ruta_fija) — CDs y libreto intactos.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../database.js';
import { DIR_CDU, MARCA_RUTA_FIJA } from '../mantenimiento/util-mantenimiento.js';
import { arbolCDU } from './cdu-arbol.js';
import { buscarEquivalenciaExterna } from '../clasificador-cdu.js';
import { buscarAutoridadPorISBN } from './autoridad-isbn.js';
import { edicionesDeLaObra } from './obra-conocida.js';
import { decodificarCodigoBarras } from './codigo-barras.js';
import { indexarDoc } from './indice-busqueda.js';
import { agregarMetadatos, esAudio, leerMetadatosAudio } from './lector-audio.js';
import { leerBarrasLocal } from './lector-barras-local.js';
import { reciclarCarpeta } from './papelera.js';
import { resolverPersona } from './resolver-persona.js';
import { copiarVerificado, huella } from './transmedia.js';
import { resolverEditorial as resolverEditorialComun } from './resolver-editorial.js';

const EXT_IMG = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff'];
const esImagen = (n) => EXT_IMG.includes(path.extname(n).toLowerCase());
const esPdf = (n) => path.extname(n).toLowerCase() === '.pdf';
const ignorar = (n) => n.startsWith('.') || n.startsWith('@') || n.startsWith('#') || /^thumbs\.db$/i.test(n);

// Sufijo de DISCO al final del nombre de una carpeta: «CD1», «Le grand Meaulnes CD 2», «Disco 3», «Vol. 1».
// (new RegExp para no arriesgar la corrupción de literales con clases de caracteres.)
const RE_DISCO = new RegExp('[\\s._-]*(?:cd|dis[ck]o?|disque|parte?|vol(?:umen)?)\\s*\\.?\\s*\\d+\\s*$', 'i');
const esDisco = (nombre) => RE_DISCO.test(String(nombre || ''));
const baseSinDisco = (nombre) => String(nombre || '').replace(RE_DISCO, '').trim();
// Etiqueta CORTA del disco a partir del nombre de subcarpeta: «Le grand Meaulnes CD1» → «CD1» (para el
// selector Todo/CD1/CD2… de la playlist). Si no casa el patrón, el nombre de la subcarpeta tal cual.
export const etiquetaDisco = (nombre) => {
    const m = String(nombre || '').match(RE_DISCO);
    return m ? m[0].replace(/^[\s._-]+/, '').replace(/\s+/g, ' ').trim() : String(nombre || '');
};

const webDe = (abs) => '/recursos/' + path.relative(DIR_CDU, abs).split(path.sep).join('/');

/** Lista TODOS los ficheros de un árbol con su ruta relativa (POSIX). Nunca lanza. */
async function listarFicheros(raiz) {
    const salida = [];
    const pila = [raiz];
    while (pila.length) {
        const dir = pila.pop();
        let entradas;
        try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entradas) {
            if (ignorar(e.name)) continue;
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) { pila.push(abs); continue; }
            salida.push({ abs, rel: path.relative(raiz, abs).split(path.sep).join('/'), nombre: e.name });
        }
    }
    return salida;
}

// ── Nombre de carpeta → autor / título / año (fuente de respaldo del ID3) ────────────────────────────────

/** Quita la basura de ripeo del nombre de carpeta: «[Livre audio] Alain FOURNIER - Le Grand Meaulnes [MP3]
 *  [192kbps].part1» → «Alain FOURNIER - Le Grand Meaulnes». */
export function limpiarNombreCarpeta(nombre) {
    return String(nombre || '')
        .replace(/\.(part\d+|rar|zip|7z)$/i, '')          // sufijo de archivo/multiparte
        .replace(/\[[^\]]*\]/g, ' ')                       // [Livre audio] [MP3] [192kbps]…
        .replace(/\((?:cd|mp3|audio|audiolibro|flac|m4b|wma|ogg|kbps)[^)]*\)/gi, ' ') // (CD MP3), (audio)…
        .replace(/\b(cd\s*mp3|mp3|flac|\d+\s*kbps|vbr|cbr)\b/gi, ' ')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[\s\-–—_]+|[\s\-–—_]+$/g, '')
        .trim();
}

/** Extrae {autor, titulo, anio} de un nombre de carpeta ya limpio. Formatos: «Autor - Título»,
 *  «Año - Título», «Autor Año - Título». El año es cualquier 19xx/20xx. */
export function parseCarpeta(nombre) {
    const limpio = limpiarNombreCarpeta(nombre);
    const anio = (limpio.match(/\b(?:19|20)\d{2}\b/) || [])[0] || null;
    let autor = null, titulo = limpio;
    const i = limpio.indexOf(' - ');
    if (i > 0) {
        const izq = limpio.slice(0, i).trim();
        const der = limpio.slice(i + 3).trim();
        titulo = der || izq;
        // La izquierda es el autor SALVO que sea solo el año (p. ej. «2009 - From Shakespeare With Love»).
        const izqSinAnio = izq.replace(/\b(?:19|20)\d{2}\b/g, '').replace(/[\s\-–—]+$/g, '').trim();
        if (izqSinAnio) autor = izqSinAnio;
    }
    // Quita el año del título si quedó pegado.
    if (anio) titulo = titulo.replace(new RegExp('\\b' + anio + '\\b', 'g'), '').replace(/\s{2,}/g, ' ').trim();
    return { autor, titulo: titulo || limpio, anio: anio ? Number(anio) : null };
}

// Texto plano para comparar: minúsculas, sin acentos, solo letras y números separados por un espacio.
const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Separadores y año que quedan alrededor del autor: «. Robert J. Hutchinson. 2007» → «Robert J. Hutchinson».
// (new RegExp: las clases con guion y espacio se corrompían como literales.)
const RE_ANIO_SUELTO = new RegExp('\\b(?:19|20)\\d{2}\\b', 'g');
const RE_BORDES = new RegExp('^[\\s.,;:()\\[\\]_–—-]+|[\\s.,;:()\\[\\]_–—-]+$', 'g');
// Palabra de un nombre de persona: «Robert», «J.», «McCarthy», «O'Brien», «García-Márquez».
const RE_PALABRA_NOMBRE = new RegExp("^(?:\\p{Lu}\\.?|\\p{Lu}[\\p{L}'’-]+)$", 'u');

/**
 * Autor que SIGUE al título en el nombre de la carpeta: «The Politically Incorrect Guide to the Bible. Robert J.
 * Hutchinson. 2007» (14-dic: el audiolibro se catalogó sin autor). Partir ese nombre a ciegas es ambiguo — los
 * puntos de las iniciales parecen separadores —, pero cuando el título ya se sabe por el ID3 y el nombre EMPIEZA por
 * él, lo que queda detrás, sin el año ni los separadores, es el autor. Solo se acepta si parece un nombre de persona
 * (2-5 palabras con mayúscula o iniciales); si no, null y no se inventa nada.
 */
export function autorTrasTitulo(nombreCarpeta, titulo) {
    const limpio = limpiarNombreCarpeta(nombreCarpeta);
    const delTitulo = plano(titulo).split(' ').filter(Boolean);
    if (!delTitulo.length) return null;
    // Se recorren las palabras del nombre (con su posición) hasta cubrir las del título, en el mismo orden.
    const palabras = [...limpio.matchAll(/[\p{L}\p{N}]+/gu)];
    if (palabras.length <= delTitulo.length) return null;
    for (let i = 0; i < delTitulo.length; i++) {
        if (plano(palabras[i][0]) !== delTitulo[i]) return null;
    }
    const ultima = palabras[delTitulo.length - 1];
    const resto = limpio.slice(ultima.index + ultima[0].length)
        .replace(RE_ANIO_SUELTO, ' ')
        .replace(/\s{2,}/g, ' ')
        .replace(RE_BORDES, '')
        .trim();
    const trozos = resto.split(/\s+/).filter(Boolean);
    if (trozos.length < 2 || trozos.length > 5) return null;
    return trozos.every((t) => RE_PALABRA_NOMBRE.test(t)) ? resto : null;
}

/**
 * Datos de la OBRA desde el Fichero por título + autor, cuando la contraportada no dio un ISBN. Sin esto, todo
 * audiolibro sin etiqueta de género caía en la CDU 82 (literatura) por defecto: «The Politically Incorrect Guide to
 * the Bible» acabó en 8/82 (14-dic), cuando su edición impresa trae Dewey 220.1 y LCC BS480 → CDU 27.
 * Las filas son EDICIONES (la impresa, otros audios), así que solo se toma lo que es de la obra: la CDU (la del
 * registro, o traducida de su Dewey/LCC con la tabla determinista — sin IA y sin aprender nada en la caché), el
 * idioma y la sinopsis. Nunca el ISBN ni la editorial: serían los de otra edición.
 * @returns {Promise<null|{cdu, dewey, lcc, idioma, sinopsis}>}
 */
async function datosDeObraPorTitulo(titulo, autor) {
    if (!titulo || !autor) return null;
    const filas = await edicionesDeLaObra(titulo, autor).catch(() => null);
    if (!filas?.length) return null;
    const datos = { cdu: null, dewey: null, lcc: null, idioma: null, sinopsis: null };
    const isbns = [...new Set(filas.map((f) => f.isbn).filter(Boolean))].slice(0, 8);
    for (const isbn of isbns) {
        const a = await buscarAutoridadPorISBN([isbn], { enLinea: false }).catch(() => null);
        if (!a) continue;
        if (!datos.cdu && /^\d/.test(String(a.cdu || ''))) datos.cdu = a.cdu;   // con clase principal
        if (!datos.dewey && a.dewey) datos.dewey = a.dewey;
        if (!datos.lcc && a.lcc) datos.lcc = a.lcc;
        if (!datos.idioma && a.idioma) datos.idioma = a.idioma;
        if (!datos.sinopsis && a.sinopsis) datos.sinopsis = a.sinopsis;
        if (datos.cdu && datos.sinopsis) break;
    }
    if (!datos.cdu && datos.dewey) datos.cdu = await buscarEquivalenciaExterna('dewey', datos.dewey).catch(() => null);
    if (!datos.cdu && datos.lcc) datos.cdu = await buscarEquivalenciaExterna('lcc', datos.lcc).catch(() => null);
    if (!datos.idioma) datos.idioma = filas.find((f) => f.idioma)?.idioma || null;
    return datos;
}

// CDU deducida (editable) a partir del género del ID3. Por defecto 82 (Literatura).
export function cduDeGenero(genero) {
    const g = String(genero || '').toLowerCase();
    if (/poetry|poes[íi]a|vers/.test(g)) return '82-1';
    if (/biograph|biograf[íi]a/.test(g)) return '929';
    if (/drama|teatro|play/.test(g)) return '82-2';
    return '82';
}

// Idioma DEDUCIDO (editable): heurística ligera por acentos/palabras. No es autoritativo.
export function deducirIdioma(texto) {
    const t = ' ' + String(texto || '').toLowerCase() + ' ';
    if (/[ñ¿¡]|\b(por|del|los|las|mismo|él|según|niño)\b/.test(t)) return 'es';
    if (/[çœ]|\b(le|la|les|grand|livre|français|é\w+)\b/.test(t)) return 'fr';
    return 'en';
}

// Título limpio de una pista a partir del nombre de fichero, si el ID3 no trae título.
function tituloPistaDeArchivo(nombre) {
    let n = path.basename(nombre, path.extname(nombre)).replace(/_/g, ' ');
    const partes = n.split(/\s+--\s+/);
    if (partes.length >= 3) n = partes.slice(1).join(' — '); // «Autor -- Obra -- Parte» → «Obra — Parte»
    return n.replace(/^\d+[\s.\-]+/, '')      // «01 - », «1-01 »
        .replace(/\s*\[\d+\]\s*$/, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}
// ¿Un título de pista es GENÉRICO (no aporta info)? «Track 05», «Disc 01 of 10», «Pista 3», vacío, un número.
function esTituloGenerico(s) {
    const t = String(s || '').trim();
    return !t || t.length <= 2 || /^\d+$/.test(t) || /^(dis[ck]o?|track|pista|cd|part|parte|cara|side|vol(?:umen)?)\.?\s*\d+/i.test(t);
}
/**
 * Elige el título de pista MÁS RICO entre el del ID3 y el del nombre de fichero (petición del usuario: unos
 * mp3 traen el título completo en el fichero y el ID3 vacío, otros solo «Track 1»/«disk 0»). Reglas: descarta
 * los genéricos; si uno CONTIENE al otro, gana el que contiene (superset); si no, el más largo (más info).
 */
export function mejorTituloPista(meta, nombre) {
    const id3 = ((meta && meta.tituloPista) || '').trim();
    const arch = tituloPistaDeArchivo(nombre);
    const cand = [id3, arch].filter((s) => !esTituloGenerico(s));
    if (!cand.length) return arch || id3 || path.basename(nombre, path.extname(nombre));
    if (cand.length === 2) {
        const [a, b] = cand.map((s) => s.toLowerCase());
        if (a.includes(b)) return cand[0];
        if (b.includes(a)) return cand[1];
    }
    return cand.sort((x, y) => y.length - x.length)[0];
}

// Clasifica una imagen por su nombre: portada frontal / contraportada / libreto.
function claseImagen(nombre) {
    const n = nombre.toLowerCase();
    if (/back|trasera|contra|reverso/.test(n)) return 'contraportada';
    if (/front|frontal|cover|portada|car[áa]tula|caratula/.test(n)) return 'portada';
    return 'libreto';
}

/**
 * Lee un ISBN del CÓDIGO DE BARRAS de las imágenes (zxing local, sin IA). Prioriza contraportada → portada →
 * última del libreto (donde suele ir el EAN). Máx 3 intentos. Best-effort: null si no hay barras / no disponible.
 * @param {Array<{abs:string,rel:string,clase:string}>} imagenes
 */
export async function leerISBNdeImagenes(imagenes) {
    const orden = [
        ...imagenes.filter((i) => i.clase === 'contraportada'),
        ...imagenes.filter((i) => i.clase === 'portada'),
        ...imagenes.filter((i) => i.clase === 'libreto').slice(-1),
    ].slice(0, 3);
    for (const im of orden) {
        try {
            const buf = await fs.readFile(im.abs);
            const r = await leerBarrasLocal([buf]);
            const dec = r ? decodificarCodigoBarras(r.codigo_barras) : null;
            if (dec?.isbn) return { isbn: dec.isbn, imagen: im.rel };
        } catch { /* siguiente imagen */ }
    }
    return null;
}

// ── ANÁLISIS (sin efectos: no copia, no toca la BD) ──────────────────────────────────────────────────────

/**
 * Detecta las UNIDADES-audiolibro dentro de una carpeta soltada:
 *   · si hay audio DIRECTAMENTE en la carpeta → ella misma es UN audiolibro (con sus CDs/imágenes debajo);
 *   · si el audio solo está en subcarpetas → cada subcarpeta inmediata con audio es un audiolibro (contenedor,
 *     p. ej. «53.Audiolibros» con cuatro dentro).
 * Con `unaObra` (la guía de la carpeta dice «audiolibro»: quien la escribió vio el árbol y decidió que es UNA obra,
 * no una colección, que tiene su propia acción) la carpeta entera es la unidad, se llamen como se llamen sus discos.
 */
async function detectarUnidades(dir, { unaObra = false } = {}) {
    const files = await listarFicheros(dir);
    const audios = files.filter((f) => esAudio(f.nombre));
    if (!audios.length) return [];
    const directos = audios.some((a) => !a.rel.includes('/'));
    if (directos || unaObra) return [{ carpeta: dir, nombre: path.basename(dir), files }];
    const hijos = [...new Set(audios.map((a) => a.rel.split('/')[0]))];
    // DISCOS de UNA obra (CD1/CD2/CD3, «Título CD N», «Disco 2»…): si TODAS las subcarpetas con audio son
    // discos y comparten la MISMA base (sin el sufijo de disco), es UN SOLO audiolibro repartido en CDs, no
    // obras distintas → toda la carpeta es una unidad (evita partirlo y que el anti-duplicados descarte CD2/CD3).
    const bases = hijos.map(baseSinDisco);
    const soloDiscos = hijos.every(esDisco) && new Set(bases.map((b) => b.toLowerCase())).size === 1;
    if (soloDiscos) return [{ carpeta: dir, nombre: path.basename(dir), files }];
    return hijos.map((h) => ({
        carpeta: path.join(dir, h),
        nombre: h,
        files: files.filter((f) => f.rel === h || f.rel.startsWith(h + '/')).map((f) => ({
            ...f, rel: f.rel.slice(h.length + 1) || f.nombre,
        })),
    }));
}

/**
 * Plan de UN audiolibro a partir de sus ficheros (audios ordenados, imágenes, metadatos agregados).
 * `cacheMetas` (ruta → metadatos) evita releer las etiquetas cuando el mismo fichero se planifica dos veces
 * (al unir los discos de una obra, ver analizarAudiolibro).
 */
async function planUnidad(unidad, cacheMetas = new Map()) {
    const audiosF = unidad.files.filter((f) => esAudio(f.nombre))
        .sort((a, b) => a.rel.localeCompare(b.rel, 'es', { numeric: true })); // orden natural: CD1/01, CD1/02, CD2/01…
    const imagenesF = unidad.files.filter((f) => esImagen(f.nombre))
        .sort((a, b) => a.rel.localeCompare(b.rel, 'es', { numeric: true }));
    const pdfsF = unidad.files.filter((f) => esPdf(f.nombre));

    // Metadatos: se leen TODAS las pistas (para dar título propio a cada una en la playlist) y se agregan.
    const metas = [];
    for (const a of audiosF) {
        if (!cacheMetas.has(a.abs)) cacheMetas.set(a.abs, await leerMetadatosAudio(a.abs));
        metas.push(cacheMetas.get(a.abs));
    }
    const agg = agregarMetadatos(metas);

    // Título/autor/año: ID3 primero, nombre de carpeta como respaldo. Si el ID3 da el título pero no el autor, el
    // autor puede venir DETRÁS del título en el nombre de la carpeta («Título. Autor. Año»).
    const deCarpeta = parseCarpeta(unidad.nombre);
    let titulo = agg.titulo || deCarpeta.titulo || limpiarNombreCarpeta(unidad.nombre);
    let autor = agg.autor || deCarpeta.autor || (agg.titulo ? autorTrasTitulo(unidad.nombre, agg.titulo) : null) || null;
    let anio = agg.anio || deCarpeta.anio || null;
    let cdu = cduDeGenero(agg.genero);
    let idioma = deducirIdioma([titulo, autor, unidad.nombre].filter(Boolean).join(' '));

    // Imágenes clasificadas (con ruta absoluta, para leer el código de barras).
    const imagenes = imagenesF.map((f) => ({ abs: f.abs, rel: f.rel, clase: claseImagen(f.nombre) }));

    // ISBN por CÓDIGO DE BARRAS de la contra/portada (zxing local, sin IA) → PIVOTE al Fichero (OL+BNE):
    // rescata edición/autor/editorial/CDU/idioma/sinopsis, sobre todo cuando el ID3 no da autor (audiolibros
    // «corales» como los sonetos). CONSERVADOR: los datos del ID3/carpeta MANDAN; el Fichero solo RELLENA
    // huecos, salvo la CDU y el idioma, donde el dato AUTORITATIVO del Fichero gana a la deducción
    // (por género / por acentos) que es solo una estimación.
    const isbnInfo = await leerISBNdeImagenes(imagenes);
    let editorial = null, sinopsis = null, dewey = null, lcc = null, ficheroHit = false;
    if (isbnInfo) {
        const f = await buscarAutoridadPorISBN([isbnInfo.isbn]).catch(() => null);   // Fichero → BNE si falta
        if (f && f.titulo) {
            ficheroHit = true;
            if (!autor && f.autores?.length) autor = f.autores[0];
            if (!anio && f.año_edicion) anio = Number(f.año_edicion) || anio;
            if (f.cdu) cdu = f.cdu;                 // CDU autoritativa > deducción por género
            if (f.idioma) idioma = f.idioma;         // idioma autoritativo > heurística
            editorial = f.editorial || null;
            sinopsis = f.sinopsis || null;
            dewey = f.dewey || null;
            lcc = f.lcc || null;
        }
    }

    // Sin ISBN en la contraportada: la OBRA por título + autor en el Fichero (CDU, idioma, sinopsis; ver
    // datosDeObraPorTitulo). Como arriba, lo autoritativo gana a la deducción por género/acentos.
    if (!ficheroHit && autor) {
        const obra = await datosDeObraPorTitulo(titulo, autor);
        if (obra) {
            if (obra.cdu) cdu = obra.cdu;
            if (obra.idioma) idioma = obra.idioma;
            sinopsis = sinopsis || obra.sinopsis;
            dewey = dewey || obra.dewey;
            lcc = lcc || obra.lcc;
        }
    }

    // Portada: la imagen marcada «frontal/cover»; si no, la primera; si tampoco hay imágenes, la embebida.
    const portadaImg = imagenes.find((i) => i.clase === 'portada') || imagenes[0] || null;

    // Playlist: título de pista del ID3 (`common.title`) si lo hay; si no, el nombre de fichero aseado.
    // `grupo` = disco (CD1/CD2…) para el selector; `duracion` (s) para ordenar por duración.
    const audios = audiosF.map((f, i) => ({
        rel: f.rel,
        titulo: mejorTituloPista(metas[i], f.nombre), // el más rico entre ID3 y nombre de fichero
        grupo: f.rel.includes('/') ? etiquetaDisco(f.rel.split('/')[0]) : null,
        duracion: (metas[i] && metas[i].duracion) || null,
    }));

    return {
        carpeta: unidad.carpeta,
        nombreCarpeta: unidad.nombre,
        titulo, autor, anio, cdu, idioma,
        isbn: isbnInfo?.isbn || null, editorial, sinopsis, dewey, lcc, ficheroHit,
        narrador: agg.narrador, genero: agg.genero, coral: agg.coral, autorFuente: agg.autorFuente,
        duracionTotal: agg.duracionTotal,
        tienePortadaEmbebida: !!agg.portadaEmbebida,
        portadaEmbebida: agg.portadaEmbebida,   // {buffer,mime} o null (solo en ingesta)
        audios,
        imagenes: imagenes.map((i) => ({ rel: i.rel, clase: i.clase })),
        portadaRel: portadaImg ? portadaImg.rel : null,
        pdfs: pdfsF.map((f) => f.rel),
    };
}

/**
 * Analiza una carpeta soltada y devuelve el PLAN (una o varias unidades-audiolibro). Sin efectos.
 *
 * DISCOS CON NOMBRE DE OBRA (14-dic): «PIG to the Bible - 01» … «- 07» no llevan la palabra «CD»/«Disco», así que
 * detectarUnidades los tomaba por siete audiolibros distintos. Los siete tenían el MISMO título en el ID3, de modo
 * que se catalogó el primero que se procesó (el 07) y los otros seis se descartaron como «ya catalogado» y se
 * quedaron en el Inbox. El nombre no basta para saber si son discos (los tomos de una serie, «Harry Potter 1, 2…»,
 * también se diferencian solo en el número), pero el título SÍ: obras distintas tienen títulos distintos. Si todas
 * las unidades de la carpeta salen con el mismo título, son las partes de UNA obra → una sola unidad. Aunque el
 * título fuese genérico y fueran obras distintas, unirlas no pierde nada; partirlas tiraba todas menos una.
 * @param {{unaObra?: boolean}} opts  unaObra: la carpeta entera es un audiolibro (lo dice su guía)
 */
export async function analizarAudiolibro(dir, { unaObra = false } = {}) {
    const cacheMetas = new Map();
    const unidades = await detectarUnidades(dir, { unaObra });
    const planes = [];
    for (const u of unidades) planes.push(await planUnidad(u, cacheMetas));
    const clave = plano(planes[0]?.titulo);
    if (planes.length > 1 && clave && planes.every((p) => plano(p.titulo) === clave)) {
        const files = await listarFicheros(dir);
        const unida = await planUnidad({ carpeta: dir, nombre: path.basename(dir), files }, cacheMetas);
        return { dir, unidades: [unida], discosUnidos: planes.length };
    }
    return { dir, unidades: planes };
}

/** ¿La carpeta es (o contiene) un audiolibro? Heurística: hay audio y NO hay PDFs de lectura estructurados
 *  (una obra suelta puede traer 1 PDF de texto; muchos PDFs = otra cosa —libro/transmedia—). */
export async function esCarpetaAudiolibro(dir) {
    const files = await listarFicheros(dir);
    const audios = files.filter((f) => esAudio(f.nombre));
    const pdfs = files.filter((f) => esPdf(f.nombre));
    return audios.length > 0 && pdfs.length <= 1;
}

// ── INGESTA (copia verbatim + 1 documento por audiolibro) ────────────────────────────────────────────────

const DIR_PORTADAS = '.portadas';

/**
 * Ingesta REAL: por cada audiolibro detectado copia su carpeta VERBATIM a `<cdu>/audiolibros/<carpeta>/`,
 * crea UN documento `naturaleza:'audiolibro'` (playlist + carrusel con TODAS las imágenes) y, tras VERIFICAR
 * la copia, recicla el origen. No borra ni fusiona: un re-drop del mismo título se omite (anti-duplicados).
 * `unaObra`: la carpeta entera es UN audiolibro (su guía lo dice), ver detectarUnidades.
 */
export async function ingestarAudiolibro(dir, { db: dbArg, reciclarOrigen = true, unaObra = false } = {}) {
    const db = dbArg || await conectarDB();
    const { unidades } = await analizarAudiolibro(dir, { unaObra });
    if (!unidades.length) return { ok: false, motivo: 'no se encontró audio que catalogar' };

    const bib = db.collection('biblioteca');
    const resultados = [];
    let algunoConservado = false;

    for (const u of unidades) {
        // Anti-duplicados: si ya hay un audiolibro con ese título, no se re-cataloga (evita duplicar la copia).
        const previo = await bib.findOne(
            { naturaleza: 'audiolibro', titulo: u.titulo },
            { collation: { locale: 'es', strength: 1 }, projection: { _id: 1 } });
        if (previo) { resultados.push({ titulo: u.titulo, ok: false, motivo: 'ya catalogado' }); continue; }

        // Destino: <árbol CDU>/audiolibros/<nombre-carpeta>/ (estructura interna verbatim).
        const segsCdu = arbolCDU(u.cdu).segmentos;
        let carpetaDest = path.join(DIR_CDU, ...segsCdu, 'audiolibros', u.nombreCarpeta);

        // Si ya hay otra carpeta con ese nombre (otro audiolibro), copiarVerificado copia a un nombre libre al lado.
        const { integra, huella: copiado, destino } = await copiarVerificado(u.carpeta, carpetaDest);
        carpetaDest = destino || carpetaDest;
        const webDest = webDe(carpetaDest);
        if (!integra) { resultados.push({ titulo: u.titulo, ok: false, motivo: 'copia no íntegra (origen aún cambiaba): se conserva el origen' }); algunoConservado = true; continue; }
        await fs.writeFile(path.join(carpetaDest, MARCA_RUTA_FIJA), `audiolibro: ${u.titulo}\n`).catch(() => {});

        const _id = new ObjectId();
        const webRel = (rel) => `${webDest}/${rel}`;

        // Imágenes del carrusel = TODAS las que acompañan (portada primero, contraportada al final).
        const orden = { portada: 0, libreto: 1, contraportada: 2 };
        const imgs = [...u.imagenes].sort((a, b) => (orden[a.clase] - orden[b.clase]));
        const imagenes = imgs.map((im) => ({ ruta: webRel(im.rel), tipo: im.clase === 'portada' ? 'portada' : 'otra' }));
        let portada = u.portadaRel ? webRel(u.portadaRel) : null;

        // Si NO había imágenes sueltas pero SÍ carátula embebida en el audio, se extrae a `.portadas/`.
        if (!portada && u.portadaEmbebida) {
            const dirP = path.join(carpetaDest, DIR_PORTADAS);
            await fs.mkdir(dirP, { recursive: true }).catch(() => {});
            const nom = `${_id}.${(u.portadaEmbebida.mime || 'image/jpeg').includes('png') ? 'png' : 'jpg'}`;
            await fs.writeFile(path.join(dirP, nom), u.portadaEmbebida.buffer).catch(() => {});
            portada = `${webDest}/${DIR_PORTADAS}/${nom}`;
            imagenes.unshift({ ruta: portada, tipo: 'portada' });
        }

        const audios = u.audios.map((a, i) => ({ ruta: webRel(a.rel), titulo: a.titulo, orden: i + 1, grupo: a.grupo || undefined, duracion: a.duracion || undefined }));
        // Se resuelve el autor SIEMPRE que lo haya (incluido el que aportó el Fichero por ISBN a un audiolibro
        // coral): u.autor ya viene vacío si no había fuente fiable → nunca se inventa.
        const autores = u.autor ? await resolverAutor(db, u.autor) : [];
        const editorial = u.editorial ? await resolverEditorialRef(db, u.editorial) : null;
        const tienePdf = u.pdfs.length > 0;
        // VARIOS TEXTOS: los PDFs que acompañan al audio entran en `textos[]` (selector del visor de la ficha,
        // simétrico a la playlist de `audios[]`); el 1º sigue siendo el principal (`nombre_archivo`). Así, si
        // más tarde se COMPLETA el audiolibro con su EPUB (📎 Adjuntar), el selector los ofrece todos.
        const textos = u.pdfs.map((rel, i) => ({
            ruta: webRel(rel),
            titulo: path.basename(rel, path.extname(rel)).replace(/[_.]+/g, ' ').replace(/\s{2,}/g, ' ').trim(),
            formato: 'pdf',
            orden: i + 1,
        }));

        const doc = limpiarUndefined({
            _id,
            tipo_recurso: 'libro', naturaleza: 'audiolibro',
            titulo: u.titulo, cdu: u.cdu, idioma: u.idioma,
            formatos: tienePdf ? ['audio', 'pdf'] : ['audio'],
            ubicacion: { ambito: 'Sin asignar', estanteria: 'Sin asignar' },
            autores: autores.length ? autores : undefined,
            editorial: editorial || undefined,
            isbn: u.isbn || undefined,           // del código de barras de la contraportada
            'año_edicion': u.anio || undefined,
            dewey: u.dewey || undefined, lcc: u.lcc || undefined,
            sinopsis: u.sinopsis || undefined,
            narrador: u.narrador || undefined,
            ruta_base: webDest,
            // Si trae PDF del texto, se abre en el visor; se apunta el 1er PDF como archivo principal.
            nombre_archivo: tienePdf ? path.basename(u.pdfs[0]) : undefined,
            textos: textos.length ? textos : undefined,   // selector del visor (varios textos)
            portada: portada || undefined,
            imagenes: imagenes.length ? imagenes : undefined,
            audios,
            ruta_fija: true, estado_verificacion: 'completado',
            fecha_ingreso: new Date(), fecha_creacion: new Date(),
        });
        await bib.insertOne(doc);
        await indexarDoc(db, _id).catch(() => {});

        // Reciclar el origen SOLO si no cambió desde la copia (por si aún se estaba escribiendo).
        let origenReciclado = false;
        if (reciclarOrigen) {
            const ahora = await huella(u.carpeta);
            if (ahora.n === copiado.n && ahora.bytes === copiado.bytes) {
                // Si la carpeta soltada ERA la unidad, se recicla ella; si era un contenedor, solo esta subcarpeta.
                await reciclarCarpeta(u.carpeta, 'audiolibro-ingerido').catch(() => {});
                origenReciclado = true;
            }
        }
        resultados.push({ titulo: u.titulo, ok: true, autores: autores.length, audios: audios.length, imagenes: imagenes.length, web: webDest, origenReciclado });
    }

    const ok = resultados.some((r) => r.ok);
    // PERMANENTE: no se catalogó nada y TODO era «ya catalogado» (duplicado real, no una copia en curso) →
    // el vigilante debe DEJAR de reintentarlo (si no, la carpeta se reprocesa en cada escaneo = bucle).
    const permanente = !ok && resultados.length > 0 && resultados.every((r) => r.motivo === 'ya catalogado');
    return { ok, resultados, algunoConservado, permanente };
}

/** Resuelve un nombre de autor → [ObjectId] (check-then-create). Best-effort. */
async function resolverAutor(db, nombre) {
    const r = await resolverPersona(db, nombre).catch(() => null);
    return r?._id ? [r._id] : [];
}

/** Resuelve un nombre de editorial → ObjectId (check-then-create). El $jsonSchema exige ObjectId, no string. */
async function resolverEditorialRef(db, nombre) {
    return resolverEditorialComun(db, nombre);   // por nombre o grafía (utils/resolver-editorial.js)
}

function limpiarUndefined(obj) {
    const salida = {};
    for (const [k, v] of Object.entries(obj)) if (v !== undefined) salida[k] = v;
    return salida;
}
