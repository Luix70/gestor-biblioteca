/**
 * FUSIONAR VERSIONES — un libro catalogado varias veces (mismo ISBN y mismo título: otro escaneo, otra conversión,
 * una revisión… u OTRO FORMATO: el PDF, el EPUB y el MOBI del mismo libro) pasa a ser UN documento.
 *
 * Decisiones del usuario: 2026-09-29 (se CONSERVAN TODOS LOS FICHEROS y solo se fusiona solo lo SEGURO; el resto va a
 * selecciones para revisar a mano) y 2026-12-22 (UNA FICHA POR LIBRO: los formatos distintos también son versiones
 * — tres fichas con los mismos datos eran redundantes —, y la ingesta adjunta la versión nueva a la ficha que ya
 * existe en vez de crear otra; ver `anexarComoVersionEnIngesta`).
 *
 *   · PRINCIPAL: el que más trabajo tuyo lleva (valoración, CDU manual, notas…), después el más completo, el fichero
 *     más grande y, a igualdad, el más antiguo (conserva su id: enlaces, etiquetas NFC). En la ingesta, siempre el
 *     que YA estaba catalogado.
 *   · DATOS (CONSERVADOR, regla del usuario: se AGREGA, no se borra): el principal hereda lo que le falte; AUTORES,
 *     COLABORADORES, MATERIAS y FORMATOS se UNEN; la CDU queda la de mayor prioridad (manual > impresa > BNE >
 *     deducida) y las demás se anotan; si están en COLECCIONES distintas, las otras quedan en
 *     `colecciones_adicionales`. Cada documento retirado se ARCHIVA ENTERO (títulos, sinopsis, ubicación,
 *     valoración, notas, alertas…) en la colección `biblioteca_fusionados`, que vive en el clúster AUXILIAR (no
 *     dentro del principal: eso no ahorraba nada en la base principal, que es la que tiene el límite de 512 MB).
 *   · FICHEROS: los de las otras versiones se MUEVEN a la carpeta del principal y quedan en `versiones[]`, una
 *     entrada LIGERA (formato, nombre, hash, tamaño, páginas, documento de origen; ~200 B frente a los ~3 KB de una
 *     ficha) y en `textos[]` (selector del visor). Sus hashes se siguen reconociendo si vuelven por el Inbox.
 *   · REFERENCIAS: selecciones, fichas de lectura y el inventario de su colección pasan a apuntar al principal; el
 *     id retirado queda en `redirecciones` (la ficha lo abre en el principal: enlaces y NFC siguen valiendo).
 *   · LO DEMÁS de la carpeta retirada (imágenes derivadas, sidecars) va a la Papelera; las imágenes añadidas a mano
 *     pasan al carrusel del principal (y todas, si el principal no tenía portada).
 *
 * SEGURO = mismo ISBN, mismo título, ninguno tomo de una obra ni con distinto nº de colección real (tomos de una
 * colección comparten portada), sin indicios de TOMO distinto en el nombre/título, sin ISBN provisional/dudoso/
 * sospechoso, ninguno material derivado (solucionario, ejercicios…), como mucho 5 versiones (más suele ser un ISBN
 * compartido) y, entre ficheros del MISMO formato con páginas conocidas, sin que uno tenga menos de la mitad que otro
 * (¿un extracto, un capítulo?). TÍTULOS DISTINTOS con el mismo ISBN no son versiones: el ISBN está mal.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../database.js';
import { carpetaDeDoc, archivoOriginal } from '../mantenimiento/util-mantenimiento.js';
import { calcularHashArchivo } from './hash-archivo.js';
import { reciclarCarpeta } from './papelera.js';
import { indexarDoc, desindexarDoc } from './indice-busqueda.js';
import { nsfwAlEntrar } from './nsfw-herencia.js';
import { regenerarSidecarsDoc } from './registro.js';
import { validarISBN, isbn10a13 } from './identificadores.js';
import { mejorCdu, fuenteCduDoc, aplicarCduConPrioridad } from './prioridad-cdu.js';
import { esMaterialDerivado } from './identificar-edicion.js';
import { otroDocEnCarpeta } from './carpeta-en-uso.js';
import { crearSeleccion, anadirDocs } from './selecciones.js';
import { tituloEsElAutor } from './titulo-libro.js';
import { isbnEstaEnNombre } from './isbn-nombre.js';
import { editorialPorPrefijoISBN, claveEditorial } from './editorial-por-prefijo.js';
import { formatosDeIsbnsDe } from './isbn-formato.js';
import { consolidarPorIsbns } from './consolidar-isbns.js';
import { mismoNombreAutor } from './huecos-autoridad.js';
import { iniciarTrabajoLote, motivoOcupado, trabajoLoteEnCurso, estadoConHistorial } from './trabajos-lote.js';

/** ISBN comparable: SIEMPRE en 13 dígitos (un ISBN-10 y su ISBN-13 son el mismo libro). */
export const isbnComparable = (v) => { const x = v ? validarISBN(v) : null; return x ? (isbn10a13(x) || x) : null; };

const MAX_SEGURO = 4;               // versiones por grupo para fusionar solo (5+ con un ISBN: casi siempre un error; usuario, 22-dic)
const MIN_FRACCION_PAGINAS = 0.5;   // mismo formato: la versión más corta debe tener al menos la mitad de páginas
const NATURALEZAS_COMPUESTAS = new Set(['libro-html', 'libro-material', 'material', 'audiolibro', 'software', 'libro-desglosado']);

// ── Clasificar un grupo ────────────────────────────────────────────────────────────────────────────────

const RE_DIAC = new RegExp(String.raw`[̀-ͯ]`, 'g');
// Artículo inicial, que unos ficheros llevan y otros no («The King's Two Bodies» / «King's Two Bodies», 22-dic).
const RE_ARTICULO = /^(?:the|a|an|el|la|los|las|lo|un|una|le|les|l'|il|der|die|das|ein|eine)\s+|^l'/;
/** Título principal comparable (sin artículo inicial, subtítulo, acentos ni signos). */
const tituloBase = (s) => String(s || '').toLowerCase().normalize('NFD').replace(RE_DIAC, '')
    .split(/\s[:.\-–—(]\s?|:\s/)[0].trim().replace(/[’‘]/g, "'").replace(RE_ARTICULO, '').replace(/[^a-z0-9]/g, '');
const mismoTitulo = (a, b) => {
    const x = tituloBase(a), y = tituloBase(b);
    if (!x || !y) return false;
    const n = Math.min(15, x.length, y.length);
    return x.slice(0, n) === y.slice(0, n);
};
/**
 * ¿Es un ejemplar en PAPEL? Un objeto físico, con su estantería y su etiqueta NFC: nunca se une con otro documento,
 * ni con su PDF/EPUB ni con otro ejemplar en papel, AUNQUE TENGAN EL MISMO ISBN (usuario, 22-dic). Comparten los
 * datos bibliográficos, pero el ejemplar es otra cosa.
 */
export const esPapel = (d) => (d?.formatos || []).includes('papel');
/** ¿El título del documento es el AUTOR de su nombre de fichero («Carl Sagan - Cosmos.pdf» → «Carl Sagan»)? */
const tituloEsAutorDelNombre = (d) => tituloEsElAutor(d.titulo, { nombreFichero: d.nombre_archivo });
// Indicio de TOMO/volumen en el nombre de fichero o el título («Vol. 3», «Tomo II», «Book 2», «Part 1»).
const RE_TOMO = new RegExp(String.raw`\b(?:vol(?:ume|umen)?|tomo|t|book|libro|part|parte|band)\.?\s*(\d{1,3}|[ivxlc]{1,6})\b`, 'i');
const tomoDe = (d) => {
    const m = RE_TOMO.exec(`${d.titulo || ''} ${d.nombre_archivo || ''}`);
    return m ? m[1].toLowerCase() : null;
};

/** Los formatos de un documento, como texto comparable («epub+pdf»). */
/**
 * ¿Qué es este grupo (documentos con el mismo ISBN)? `tamanos` (Map id→bytes) solo sirve para avisar de que falta
 * el fichero de alguno: el tamaño ya no frena (otro escaneo a otra resolución también es una versión del libro).
 * @returns {{ clase: 'seguro'|'revisar'|'isbn-compartido', motivo: string }}
 */
export function clasificarGrupo(docs, { tamanos = null } = {}) {
    // Red por si alguien pasa un grupo sin filtrar (gruposDeVersiones ya los deja fuera).
    if (docs.some(esPapel)) return { clase: 'revisar', motivo: 'alguno es un ejemplar en papel (no se une con otros)' };
    const titulos = docs.map((d) => d.titulo);
    if (!titulos.every((t) => mismoTitulo(t, titulos[0]))) {
        return { clase: 'isbn-compartido', motivo: 'títulos distintos con el mismo ISBN: el ISBN está mal en alguno' };
    }
    const freno = frenosDeGrupo(docs, { tamanos });
    if (freno) return freno;
    const nFormatos = new Set(docs.map((d) => (d.formatos || [])[0] || '')).size;
    return { clase: 'seguro', motivo: nFormatos > 1 ? 'mismo ISBN y título; formatos distintos' : 'mismo ISBN, formato y título' };
}

/**
 * Lo que impide unir SOLO un grupo de documentos que parecen el mismo libro (sea por el mismo ISBN o por ser la
 * misma edición con otro ISBN, utils/misma-edicion.js): tomos, material derivado, ISBN dudoso, páginas muy
 * distintas… Devuelve `{ clase: 'revisar', motivo }` o null si nada lo impide.
 */
export function frenosDeGrupo(docs, { tamanos = null } = {}) {
    if (docs.some(esPapel)) return { clase: 'revisar', motivo: 'alguno es un ejemplar en papel (no se une con otros)' };
    // Con el CANDADO (`locked`: fijado por una persona): la unión automática no lo toca; a mano sí se puede (encargo 20, U-8).
    if (docs.some((d) => d.locked)) return { clase: 'revisar', motivo: 'alguno está fijado a mano (candado): no se une solo' };
    // Material derivado de un libro (ejercicios, solucionario, test…): cada uno es un documento distinto aunque
    // compartan ISBN y el título empiece igual — nunca se fusionan solos.
    if (docs.some((d) => esMaterialDerivado(d.titulo))) return { clase: 'revisar', motivo: 'material derivado (ejercicios, solucionario, test…): no se fusiona solo' };
    if (docs.some((d) => d.obra)) return { clase: 'revisar', motivo: 'alguno es tomo de una obra' };
    // Lo que no es UN fichero de libro (libro HTML, libro con material, audiolibro…) o vive en el árbol FIJO de una
    // colección (moverlo a otra carpeta rompería esa estructura): a mano.
    if (docs.some((d) => NATURALEZAS_COMPUESTAS.has(d.naturaleza))) return { clase: 'revisar', motivo: 'alguno no es un fichero de libro suelto (libro HTML, con material, audiolibro…)' };
    if (docs.some((d) => d.ruta_fija)) return { clase: 'revisar', motivo: 'alguno vive en el árbol fijo de una colección' };
    // Con MATERIAL en su carpeta (adjuntos, pistas de audio, capítulos): al retirarlo, su carpeta iría a la Papelera
    // con ese material dentro.
    if (docs.some((d) => d.libro_material || (d.adjuntos || []).length || (d.audios || []).length)) return { clase: 'revisar', motivo: 'alguno lleva material propio (adjuntos, audio…)' };
    // Nº de colección REAL: no automático (el que se asigna en orden a los miembros de una colección-carpeta: dos
    // versiones del mismo libro reciben el 29 y el 30 — medido: 880 de 1.002 grupos frenados por esto) y escrito en
    // el propio título o nombre de fichero («[Blackwater 05]»). Solo frena si hay DOS números reales distintos.
    const numReal = (d) => {
        const n = String(d.coleccion_numero || '').trim();
        if (!n || d.coleccion_numero_auto) return null;
        const texto = `${d.titulo || ''} ${d.nombre_archivo || ''}`;
        return new RegExp(String.raw`(^|\D)0*${n.replace(/^0+/, '')}(\D|$)`).test(texto) ? n.replace(/^0+/, '') : null;
    };
    const numsCol = new Set(docs.map(numReal).filter(Boolean));
    if (numsCol.size > 1) return { clase: 'revisar', motivo: 'distinto nº de colección (¿tomos de una colección?)' };
    if (docs.length > MAX_SEGURO) return { clase: 'revisar', motivo: `${docs.length} versiones: posible ISBN compartido` };
    // El «título» es el AUTOR (nombre «Autor - Título» leído al revés en la ingesta): dos libros distintos del mismo
    // autor con un ISBN mal puesto parecerían el mismo libro («Carl Sagan» ×5, medido 22-dic).
    if (docs.some(tituloEsAutorDelNombre)) return { clase: 'revisar', motivo: 'el título es el autor (no se sabe qué libro es)' };
    if (docs.some((d) => d.isbn_provisional || d.isbn_dudoso || d.isbn_sospechoso)) return { clase: 'revisar', motivo: 'ISBN provisional, dudoso o sospechoso' };
    const tomos = new Set(docs.map(tomoDe).filter(Boolean));
    if (tomos.size > 1 || (tomos.size === 1 && docs.some((d) => !tomoDe(d)))) return { clase: 'revisar', motivo: 'posibles tomos distintos' };
    // Páginas: solo se comparan ficheros del MISMO formato (un EPUB o un MOBI no tienen páginas fijas). Una versión
    // con menos de la mitad que otra no es otro escaneo del libro: es un extracto, un capítulo o un tomo.
    const porFormato = new Map();
    for (const d of docs) {
        const p = parseInt(d.paginas, 10);
        if (!p) continue;
        const f = (d.formatos || [])[0] || '';
        if (!porFormato.has(f)) porFormato.set(f, []);
        porFormato.get(f).push(p);
    }
    for (const [f, pags] of porFormato) {
        const mayor = Math.max(...pags), menor = Math.min(...pags);
        if (pags.length > 1 && menor < mayor * MIN_FRACCION_PAGINAS) {
            return { clase: 'revisar', motivo: `páginas muy distintas en ${f || 'el mismo formato'} (${menor}–${mayor}: ¿extracto, capítulo?)` };
        }
    }
    if (tamanos && docs.some((d) => !tamanos.get(String(d._id)))) return { clase: 'revisar', motivo: 'falta el fichero de alguno' };
    return null;
}

/** Campos que hacen falta para clasificar un grupo. */
export const PROY_GRUPO = { isbn: 1, titulo: 1, paginas: 1, obra: 1, nombre_archivo: 1, isbn_provisional: 1, isbn_dudoso: 1, isbn_sospechoso: 1,
    fecha_ingreso: 1, formatos: 1, coleccion_numero: 1, coleccion_numero_auto: 1, ruta_base: 1, tipo_recurso: 1, naturaleza: 1, ruta_fija: 1,
    libro_material: 1, 'adjuntos.nombre': 1, 'audios.ruta': 1, version_separada: 1, locked: 1 };

/** Grupos de documentos con el mismo ISBN (2 o más), sea cual sea su formato. */
export async function gruposDeVersiones(db, { isbn = null } = {}) {
    // El ISBN se agrupa en su forma de 13 dígitos (la agregación no sabe convertir un ISBN-10), así que se agrupa
    // aquí: 184968667X y 9781849686679 son el MISMO libro.
    // Fuera las versiones SEPARADAS a mano de su ficha («🧬 Versiones → Separar», utils/versiones-doc.js): decidiste
    // que van aparte, y ni el script ni la campaña ni la ingesta las vuelven a unir solas. Y fuera el PAPEL (ver
    // `esPapel`).
    const filtro = { isbn: { $exists: true, $nin: [null, ''] }, tipo_recurso: 'libro', version_separada: { $exists: false }, formatos: { $ne: 'papel' } };
    if (isbn) filtro.isbn = { $in: variantesDe(isbn) };
    const docs = await db.collection('biblioteca').find(filtro, { projection: PROY_GRUPO }).toArray();
    const grupos = new Map();
    for (const d of docs) {
        const i13 = isbnComparable(d.isbn);
        if (!i13) continue;
        if (!grupos.has(i13)) grupos.set(i13, { _id: { isbn: i13 }, docs: [] });
        grupos.get(i13).docs.push(d);
    }
    return [...grupos.values()].filter((g) => g.docs.length > 1);
}
/** Las formas con las que un ISBN puede estar guardado (10 y 13 dígitos). */
function variantesDe(isbn) {
    const x = validarISBN(isbn);
    if (!x) return [isbn];
    const i13 = isbn10a13(x) || x;
    const out = new Set([isbn, x, i13]);
    if (i13.startsWith('978')) {
        // ISBN-10 a partir del 13 (solo prefijo 978): 9 dígitos centrales + dígito de control.
        const nueve = i13.slice(3, 12);
        let suma = 0;
        for (let k = 0; k < 9; k++) suma += (10 - k) * Number(nueve[k]);
        const c = (11 - (suma % 11)) % 11;
        out.add(nueve + (c === 10 ? 'X' : String(c)));
    }
    return [...out];
}

/** Map id → tamaño en bytes del fichero de cada documento (null si no está). */
export async function tamanosDe(docs) {
    const m = new Map();
    for (const d of docs) {
        const f = d.nombre_archivo ? await archivoOriginal(carpetaDeDoc(d), d.nombre_archivo).catch(() => null) : null;
        const st = f ? await fs.stat(f).catch(() => null) : null;
        m.set(String(d._id), st ? st.size : null);
    }
    return m;
}

// ── Elegir el principal ────────────────────────────────────────────────────────────────────────────────

const vacio = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const CAMPOS_COMPLETITUD = ['sinopsis', 'autores', 'editorial', 'paginas', 'año_edicion', 'portada', 'dewey', 'lcc', 'subtitulo', 'palabras_clave', 'contribuciones'];

function puntosPrincipal(d, tamano) {
    const humano = (d.valoracion ? 3 : 0) + (d.cdu_manual ? 3 : 0) + (d.notas ? 2 : 0)
        + ((d.imagenes || []).some((im) => im?.origen === 'manual') ? 1 : 0) + (d.dimensiones_medidas ? 1 : 0);
    const completo = CAMPOS_COMPLETITUD.filter((c) => !vacio(d[c])).length
        + (d.estado_verificacion === 'completado' ? 2 : 0) + (/^0+$/.test(String(d.cdu || '0')) ? 0 : 1);
    return [humano, completo, tamano || 0, -(new Date(d.fecha_ingreso || 0).getTime())];
}

// ── Fusionar ───────────────────────────────────────────────────────────────────────────────────────────

// Campos que NO se heredan: identidad y ficheros del propio documento, estado interno de mantenimiento.
const NO_HEREDAR = new Set(['_id', 'ruta_base', 'nombre_archivo', 'isbn_fichero', 'hash_contenido', 'hash_fecha', 'hash_mtime', 'hash_tamano',
    'hashes_anteriores', 'imagenes', 'portada', 'fecha_ingreso', 'fecha_actualizacion', 'mantenimiento', 'mantenimiento_firma',
    'campanas', 'alertas_agente', 'versiones', 'sidecars_fecha', 'version_separada', 'ediciones_candidatas', 'ediciones_candidatas_fecha',
    'archivos_originales', 'audios', 'ruta_fija', 'estado_verificacion', 'formatos', 'recuperar_isbn_intentos',
    'recuperar_isbn_ultimo_intento', 'edicion_ultimo_intento', 'textos', 'colecciones_adicionales', 'documentos_fusionados',
    'cdus_alternativas', 'isbns_alternativos']);

/** Nombre libre en `dir` para `nombre` (si ya existe: «X (versión 2).pdf», «X (versión 3).pdf»…). */
/**
 * Lleva a la carpeta del principal (`carpetaP`) el fichero de una versión `v` que tenía otra ficha (en `carpetaO`)
 * y la añade a `versiones`/`textos` con su entrada tal cual (nombre libre si choca). Una idéntica a otra que la ficha
 * ya tiene (`hashesYa`) no se duplica. Devuelve { nombre } o { motivo }. Lo usan la fusión y su reparación.
 */
export async function anexarVersionHeredada({ v, carpetaO, carpetaP, rutaBaseP, hashesYa, versiones, textos }) {
    if (v.hash_contenido && hashesYa.has(v.hash_contenido)) return { motivo: 'idéntica a un fichero que la ficha ya tiene' };
    const origen = path.join(carpetaO, v.nombre_archivo);
    const st0 = await fs.stat(origen).catch(() => null);
    if (!st0) return { motivo: 'su fichero no está en disco' };
    let nombre = v.nombre_archivo;
    if (path.resolve(carpetaO) !== path.resolve(carpetaP)) {
        nombre = await nombreLibre(carpetaP, v.nombre_archivo);
        await mover(origen, path.join(carpetaP, nombre));
    }
    const st = await fs.stat(path.join(carpetaP, nombre)).catch(() => null);
    const version = { ...v, nombre_archivo: nombre, tamano: st?.size || v.tamano };
    if (st) version.hash_mtime = st.mtimeMs;
    versiones.push(version);
    if (v.hash_contenido) hashesYa.add(v.hash_contenido);
    const formato = v.formato || formatoDe(nombre);
    textos.push({
        ruta: `${rutaBaseP}/${nombre}`, formato, orden: textos.length + 1, version: true,
        titulo: etiquetaTexto({ formato, paginas: v.paginas, tamano: st?.size, n: versiones.length + 1 }),
    });
    return { nombre };
}

async function nombreLibre(dir, nombre) {
    const ext = path.extname(nombre), base = path.basename(nombre, ext);
    for (let k = 1; k < 100; k++) {
        const cand = k === 1 ? nombre : `${base} (versión ${k})${ext}`;
        try { await fs.access(path.join(dir, cand)); } catch { return cand; }
    }
    return `${base} (versión ${Date.now()})${ext}`;
}

/** Mueve un fichero (rename; entre volúmenes, copia verificada + borrado). */
async function mover(origen, destino) {
    try { await fs.rename(origen, destino); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
    await fs.copyFile(origen, destino);
    const [a, b] = await Promise.all([fs.stat(origen), fs.stat(destino)]);
    if (a.size !== b.size) throw new Error('copia incompleta');
    await fs.rm(origen, { force: true });
}

/** Colección (clúster AUXILIAR, ver database.js·COLECCIONES_AUXILIARES) donde se archiva entera cada ficha retirada. */
export const COLECCION_FUSIONADOS = 'biblioteca_fusionados';

/** Formato de un fichero por su extensión («pdf», «epub»…). */
const formatoDe = (n) => path.extname(String(n || '')).slice(1).toLowerCase();

/** Etiqueta de un texto en el selector del visor: «PDF · 320 págs. · 12.4 MB». */
export function etiquetaTexto({ formato, paginas, tamano, principal = false, n = null }) {
    const partes = [(formato || 'fichero').toUpperCase() + (principal ? ' (principal)' : n ? ` (versión ${n})` : '')];
    if (paginas) partes.push(`${paginas} págs.`);
    if (tamano) partes.push(`${(tamano / 1048576).toFixed(1)} MB`);
    return partes.join(' · ');
}

/** Un ISBN válido, en 13 cifras (un ISBN-10 pasa a su forma de 13; lo inválido, tal cual). */
function enTrece(isbn) {
    const valido = isbn ? validarISBN(isbn) : null;
    return valido ? (isbn10a13(valido) || valido) : isbn;
}

/**
 * MISMA EDICIÓN CON OTRO ISBN: ¿cuál de los ISBN se queda como el de la ficha?
 *
 * El principal se elige por trabajo humano, completitud y tamaño, NO por su ISBN. Orden (regla del usuario 25-dic:
 * para un libro electrónico, el ISBN de la edición electrónica si existe; si no, el del papel, antes que ninguno):
 *   1. el que los CRÉDITOS de alguna de las fichas llaman ebook («(ebk)», «(E-PDF)», «(Kindle)»…; isbn-formato.js);
 *   2. el que va ESCRITO en el nombre de alguno de los ficheros (el registro de ese fichero). Medido 24-dic: «Read &
 *      Think French», ficheros «0071702334RTF.*» = la 2.ª edición, pero el EPUB llevaba el ISBN de la 3.ª;
 *   3. si el prefijo del ISBN del principal es, en la biblioteca, de OTRA editorial (el ISBN de otro libro: «The
 *      Vikings» de Mentz con el de «Norse Mythology» de Oxford; «Apología & Flórida» de Gredos con el de la Loeb),
 *      el único de los demás que no la contradice. Que el prefijo de otro «case» mejor no basta: los prefijos de
 *      papel son los más vistos y el ebook perdía siempre (978-1-351 de Taylor & Francis → 978-1-138);
 *   4. si nada decide, el del principal (los demás, a `isbns_alternativos`: no se pierde ninguno).
 * Solo LEE. Devuelve { isbn, motivo } o null (= se queda el del principal).
 */
export async function isbnDeLaEdicion(db, docs, principal) {
    // ISBN distintos del grupo (en 13 cifras: un ISBN-10 y su 13 son el mismo). El que se elige se guarda SIEMPRE en
    // 13 cifras, aunque la ficha o el nombre del fichero lo traigan en 10 (seco del NAS 26-dic: «The Universe Inside
    // You» → 1848313535, «Developing Analytic Talent» → 1118810090); como en isbn-formato·elegirIsbnDeCreditos.
    const candidatos = new Map();   // comparable → { isbn, doc }
    for (const d of docs) {
        const k = isbnComparable(d.isbn);
        if (k && !candidatos.has(k)) candidatos.set(k, { isbn: enTrece(d.isbn), doc: d });
    }
    if (candidatos.size < 2) return null;
    const actual = isbnComparable(principal.isbn);

    // 1) El del EBOOK según los créditos. Solo si es UNO (una editorial da a veces uno por formato electrónico: PDF,
    //    EPUB y Kindle; entonces se queda el que ya hay, si es uno de ellos).
    const formatos = formatosDeIsbnsDe(docs, isbnComparable);
    const deEbook = [...candidatos.keys()].filter((k) => formatos.get(k) === 'ebook');
    if (deEbook.includes(actual)) return null;
    if (deEbook.length === 1) return { isbn: candidatos.get(deEbook[0]).isbn, motivo: 'es el de la edición electrónica según los créditos' };
    if (deEbook.length > 1) return null;

    // 2) Escrito en el nombre de algún fichero. Solo si es UNO (con dos en los nombres, no decide).
    const enNombre = [...candidatos.entries()]
        .filter(([, c]) => docs.some((d) => d.nombre_archivo && isbnEstaEnNombre(d.nombre_archivo, c.isbn)));
    if (enNombre.length === 1) {
        const [k, c] = enNombre[0];
        return k === actual ? null : { isbn: c.isbn, motivo: 'es el que va escrito en el nombre del fichero' };
    }
    if (enNombre.length > 1) return null;

    // 3) Prefijo de la editorial. La editorial de la ficha: la del principal, o la de cualquiera del grupo.
    const idEditorial = principal.editorial || docs.find((d) => d.editorial)?.editorial;
    if (!idEditorial) return null;
    const ed = await db.collection('editoriales').findOne({ _id: idEditorial }, { projection: { nombre: 1 } }).catch(() => null);
    const clave = ed?.nombre ? claveEditorial(ed.nombre) : null;
    if (!clave) return null;
    // Qué dice el prefijo de cada ISBN: 'casa' (su editorial dominante en la biblioteca es la de la ficha),
    // 'contradice' (es OTRA: Oxford para un libro autoeditado) o 'nada' (sin mayoría clara). Sin contar el propio
    // documento: su editorial es justo lo que se está comprobando.
    const veredicto = async (c) => {
        const dom = await editorialPorPrefijoISBN(db, c.isbn, { excluirId: c.doc._id }).catch(() => null);
        return !dom ? 'nada' : dom.clave === clave ? 'casa' : 'contradice';
    };
    // El del principal primero: si su prefijo ya es el de la editorial, se queda (y no hace falta mirar los demás).
    const vActual = candidatos.has(actual) ? await veredicto(candidatos.get(actual)) : 'nada';
    if (vActual === 'casa') return null;
    const otros = [];
    for (const [k, c] of candidatos) if (k !== actual) otros.push({ c, v: await veredicto(c) });
    // 3) Solo si el del principal es de OTRA editorial y uno solo de los demás no la contradice.
    const noContradicen = otros.filter((o) => o.v !== 'contradice');
    if (vActual === 'contradice' && noContradicen.length === 1) {
        return { isbn: noContradicen[0].c.isbn, motivo: `el prefijo del ISBN que tenía es de otra editorial, no de «${ed.nombre}»` };
    }
    return null;
}

/**
 * Fusiona los documentos `ids` en uno. Devuelve { ok, principal, retirados, versiones, motivo? }.
 *   · `aplicar=false`  → solo dice qué haría.
 *   · `principalId`    → fuerza cuál queda (la ingesta: siempre el que ya estaba catalogado).
 *   · `porEdicion`     → no comparten ISBN: son la MISMA EDICIÓN con otro ISBN (el del ebook y el impreso, el del
 *                        EPUB y el del PDF; utils/misma-edicion.js). Cambia el texto de la alerta y el ISBN que
 *                        queda en la ficha lo decide `isbnDeLaEdicion` (no el principal): a menudo UNA de las fichas
 *                        trae el ISBN de otro libro o de otra edición.
 *
 * ISBN de los retirados que no son el de la ficha que queda: NO se pierden. Van a `isbns_alternativos` (rol «otro»,
 * fuente «version», etiqueta = su formato) —la búsqueda por ISBN ya mira ahí— y a la entrada de su versión.
 */
/**
 * Por qué ESTE documento no puede ser el que se RETIRA en una fusión (sí puede ser el que se queda): su carpeta o su
 * ficha llevan algo más que su fichero, y al retirarlo se iría a la Papelera con su carpeta o quedaría colgando —
 * adjuntos o pistas de audio, un libro HTML/con material/audiolibro, el árbol fijo de una colección, el tomo de una
 * obra (su inventario apunta a él). La fusión automática ya no los toca (frenosDeGrupo); a mano (panel) se elige
 * otro como principal. null si se puede retirar.
 */
export function motivoNoRetirable(d) {
    if (esPapel(d)) return 'es un ejemplar en papel';
    if (NATURALEZAS_COMPUESTAS.has(d.naturaleza)) return `no es un fichero de libro suelto (${d.naturaleza})`;
    if (d.ruta_fija) return 'vive en el árbol fijo de una colección';
    if (d.libro_material || (d.adjuntos || []).length || (d.audios || []).length) return 'lleva material propio (adjuntos, audio…)';
    if (d.obra) return 'es tomo de una obra';
    return null;
}

export async function fusionarDocumentos(db, ids, { aplicar = true, principalId = null, porEdicion = false } = {}) {
    const col = db.collection('biblioteca');
    const docs = await col.find({ _id: { $in: ids.map((x) => (typeof x === 'string' ? new ObjectId(x) : x)) } }).toArray();
    if (docs.length < 2) return { ok: false, motivo: 'hacen falta al menos dos documentos' };
    // Tampoco a mano («Fusionar versiones» del panel): un ejemplar en papel tiene su propia ficha.
    if (docs.some(esPapel)) return { ok: false, motivo: 'uno de ellos es un ejemplar en PAPEL: no se une con otros documentos aunque tengan el mismo ISBN' };

    // Fichero de cada uno (para el tamaño y para moverlo).
    const fichero = new Map();
    for (const d of docs) {
        const f = d.nombre_archivo ? await archivoOriginal(carpetaDeDoc(d), d.nombre_archivo).catch(() => null) : null;
        const st = f ? await fs.stat(f).catch(() => null) : null;
        fichero.set(String(d._id), st ? { ruta: f, tamano: st.size } : null);
    }
    const orden = [...docs].sort((a, b) => {
        const pa = puntosPrincipal(a, fichero.get(String(a._id))?.tamano), pb = puntosPrincipal(b, fichero.get(String(b._id))?.tamano);
        for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
        return 0;
    });
    const forzado = principalId ? orden.find((d) => String(d._id) === String(principalId)) : null;
    if (principalId && !forzado) return { ok: false, motivo: 'el documento elegido para quedarse no está entre los que se unen' };
    // El que no se puede retirar (con material propio, tomo de obra…) se queda, si nadie ha elegido otro.
    const fijos = orden.filter(motivoNoRetirable);
    const principal = forzado || (fijos.length === 1 ? fijos[0] : orden[0]);
    const otros = orden.filter((d) => d !== principal);
    const noRetirable = otros.find(motivoNoRetirable);
    if (noRetirable) {
        return { ok: false, motivo: `«${noRetirable.titulo}» no se puede retirar: ${motivoNoRetirable(noRetirable)}${fijos.length > 1 ? ' (y hay más de uno así: no se pueden unir)' : ' (elige que se quede ese)'}` };
    }
    const resumen = { ok: true, principal: { id: String(principal._id), titulo: principal.titulo }, retirados: otros.map((d) => String(d._id)), versiones: [] };
    // Misma edición con otro ISBN: el ISBN de la ficha, decidido aparte (ver isbnDeLaEdicion).
    const cambioIsbn = porEdicion ? await isbnDeLaEdicion(db, docs, principal) : null;
    if (cambioIsbn) resumen.isbn = cambioIsbn;
    if (!aplicar) return resumen;

    const carpetaP = carpetaDeDoc(principal);
    if (!carpetaP) return { ok: false, motivo: 'el principal no tiene carpeta' };
    await fs.mkdir(carpetaP, { recursive: true });

    const set = {};
    if (cambioIsbn) {
        set.isbn = cambioIsbn.isbn;
        // El fichero principal conserva SU ISBN (el de sus créditos): el de la ficha es intercambiable (usuario 25-dic).
        if (principal.isbn && !principal.isbn_fichero) set.isbn_fichero = principal.isbn;
    }
    // El ISBN que tendrá la ficha (el elegido, el del principal o el primero que se herede).
    const isbnFicha = () => isbnComparable(set.isbn || principal.isbn);
    const union = { palabras_clave: new Set(principal.palabras_clave || []) };
    // Nombres de las personas (autores y colaboradores de todos): la misma persona puede estar dos veces en
    // `autores` con otra grafía («Larrington, Carolyne» en el AZW3, «Carolyne Larrington» en el EPUB) — unir por
    // ObjectId la pondría dos veces en la ficha.
    const idsPersonas = [...new Set(docs.flatMap((d) => [...(d.autores || []), ...(d.contribuciones || []).map((c) => c?.persona)]).filter(Boolean).map(String))];
    const nombrePersona = new Map((await db.collection('autores').find({ _id: { $in: idsPersonas.map((x) => new ObjectId(x)) } }, { projection: { nombre: 1 } }).toArray()).map((p) => [String(p._id), p.nombre]));
    const mismaPersona = (a, b) => String(a) === String(b)
        || (nombrePersona.has(String(a)) && nombrePersona.has(String(b)) && mismoNombreAutor(nombrePersona.get(String(a)), nombrePersona.get(String(b))));
    let contribuciones = [...(principal.contribuciones || [])];
    const autores = [...(principal.autores || [])];
    const colAdicionales = [...(principal.colecciones_adicionales || [])];
    const cdus = [principal.cdu ? { cdu: principal.cdu, fuente: fuenteCduDoc(principal) } : null];
    const cdusAlternativas = [...(principal.cdus_alternativas || [])];
    const versiones = [...(principal.versiones || [])];
    // ISBN alternativos: los del principal + los de cada retirado (los suyos alternativos y el suyo propio).
    const isbnsAlt = [...(principal.isbns_alternativos || [])];
    // Si el ISBN de la ficha cambia, el que tenía el principal pasa también a los alternativos.
    if (cambioIsbn && principal.isbn) {
        isbnsAlt.push({ isbn: principal.isbn, rol: 'otro', fuente: 'version', etiqueta: String(formatoDe(principal.nombre_archivo) || (principal.formatos || [])[0] || '').toUpperCase().slice(0, 40) || undefined });
    }
    // Selector de textos del visor (`textos[]`): el principal primero y cada versión después, para poder abrirlas
    // desde la ficha.
    const textos = [...(principal.textos || [])];
    if (!textos.length && principal.nombre_archivo && principal.ruta_base) {
        const formato = formatoDe(principal.nombre_archivo);
        textos.push({
            ruta: `${principal.ruta_base}/${principal.nombre_archivo}`, formato, orden: 1,
            titulo: etiquetaTexto({ formato, paginas: principal.paginas, tamano: fichero.get(String(principal._id))?.tamano, principal: true }),
        });
    }
    // Formatos: la UNIÓN (la ficha única dice que el libro está en PDF, EPUB y MOBI).
    const formatos = [...new Set([...(principal.formatos || []), ...otros.flatMap((o) => o.formatos || [])])];
    // Hashes que la ficha ya tiene (el suyo y los de sus versiones): una versión idéntica no se duplica.
    const hashesYa = new Set([principal.hash_contenido, ...(principal.versiones || []).map((v) => v?.hash_contenido)].filter(Boolean));
    // Si el principal no tiene portada, se queda con las imágenes del primero que sí la tenga.
    let sinPortada = !principal.portada;
    const imagenesExtra = [];
    const set_portada = {};
    const alertas = [];

    for (const o of otros) {
        // 0) La ficha ENTERA del retirado al ARCHIVO del clúster auxiliar (solo fuera el estado interno de
        //     mantenimiento): nada de lo que sabía se pierde —se podría reconstruir tal cual— y la base principal,
        //     la del límite de 512 MB, no carga con ella. Si no se puede archivar, NO se retira.
        const ficha = { ...o };
        for (const k of ['mantenimiento', 'mantenimiento_firma', 'campanas']) delete ficha[k];
        try {
            await db.collection(COLECCION_FUSIONADOS).replaceOne(
                { _id: o._id }, { principal: principal._id, fecha_fusion: new Date(), motivo: porEdicion ? 'misma edición (otro ISBN)' : 'versión del mismo libro', ficha }, { upsert: true });
        } catch (e) {
            alertas.push(`Versión ${o._id}: no se pudo archivar su ficha (${e.message}); se deja como documento aparte.`);
            resumen.retirados = resumen.retirados.filter((x) => x !== String(o._id));
            continue;
        }
        // 1) Datos: lo que al principal le falte.
        for (const [k, v] of Object.entries(o)) {
            if (NO_HEREDAR.has(k) || vacio(v)) continue;
            if (k === 'palabras_clave') { for (const x of v) union.palabras_clave.add(x); continue; }
            if (k === 'autores') {   // se UNEN (nunca se quita un autor)
                for (const a of v) if (!autores.some((x) => mismaPersona(x, a))) autores.push(a);
                continue;
            }
            if (k === 'cdu' || k === 'cdu_fuente' || k === 'cdu_manual') continue;   // se decide abajo, por prioridad
            if (k === 'isbn') { if (vacio(principal.isbn) && vacio(set.isbn)) set.isbn = v; continue; }
            if (k === 'coleccion' || k === 'coleccion_nombre' || k === 'coleccion_numero' || k === 'coleccion_numero_auto') continue;   // abajo
            if (k === 'contribuciones') {
                for (const c of v) if (!contribuciones.some((x) => mismaPersona(x.persona, c.persona) && x.rol === c.rol)) contribuciones.push(c);
                continue;
            }
            if (vacio(principal[k]) && vacio(set[k])) set[k] = v;
        }
        // 1b) CDU: candidata por su prioridad; 1c) colección: la del principal manda, las demás se anotan.
        if (o.cdu) cdus.push({ cdu: o.cdu, fuente: fuenteCduDoc(o) });
        if (o.coleccion || o.coleccion_nombre) {
            const mismaCol = (principal.coleccion && o.coleccion && String(principal.coleccion) === String(o.coleccion))
                || (!principal.coleccion && !o.coleccion && principal.coleccion_nombre === o.coleccion_nombre);
            if (!principal.coleccion && !principal.coleccion_nombre && !set.coleccion && !set.coleccion_nombre) {
                for (const k of ['coleccion', 'coleccion_nombre', 'coleccion_numero', 'coleccion_numero_auto']) if (!vacio(o[k])) set[k] = o[k];
            } else if (!mismaCol) {
                colAdicionales.push({ coleccion: o.coleccion || null, coleccion_nombre: o.coleccion_nombre || null, coleccion_numero: o.coleccion_numero || null, doc_origen: o._id });
            }
        }
        // 2) Fichero → carpeta del principal, como versión (entrada LIGERA: lo que identifica y describe el fichero).
        const f = fichero.get(String(o._id));
        if (f) {
            const hashO = o.hash_contenido || await calcularHashArchivo(f.ruta).catch(() => null);
            if (hashO && hashesYa.has(hashO)) {
                alertas.push(`Versión ${o._id}: fichero IDÉNTICO a uno que la ficha ya tiene (no se duplica; va a la Papelera con su carpeta).`);
            } else {
                const destinoNombre = await nombreLibre(carpetaP, o.nombre_archivo);
                await mover(f.ruta, path.join(carpetaP, destinoNombre));
                const st = await fs.stat(path.join(carpetaP, destinoNombre)).catch(() => null);
                const formato = formatoDe(destinoNombre) || (o.formatos || [])[0] || null;
                const version = {
                    formato, nombre_archivo: destinoNombre, hash_contenido: hashO || null, tamano: st?.size || f.tamano,
                    paginas: o.paginas || null, doc_origen: o._id, fecha_ingreso: o.fecha_ingreso || null, fecha_fusion: new Date(),
                };
                if (st) Object.assign(version, { hash_mtime: st.mtimeMs });
                // Su título solo si es otro (una edición con subtítulo distinto): el resto ya está en la ficha.
                if (o.titulo && o.titulo !== principal.titulo) version.titulo = o.titulo;
                // Su ISBN, SIEMPRE (el de sus créditos): cada fichero queda identificado por el suyo aunque coincida con
                // el de la ficha, que es intercambiable (usuario 25-dic: «cada versión tendrá su enlace identificada con el
                // isbn de sus créditos»). Uno que ya traía su propio isbn_fichero (venía de otra unión) lo conserva.
                const isbnVersion = o.isbn_fichero || o.isbn;
                if (isbnVersion) version.isbn = isbnVersion;
                for (const k of Object.keys(version)) if (version[k] == null) delete version[k];
                versiones.push(version);
                if (hashO) hashesYa.add(hashO);
                resumen.versiones.push(destinoNombre);
                textos.push({
                    ruta: `${principal.ruta_base}/${destinoNombre}`, formato, orden: textos.length + 1, version: true,
                    titulo: etiquetaTexto({ formato, paginas: o.paginas, tamano: st?.size, n: versiones.length + 1 }),
                });
            }
        } else alertas.push(`Versión ${o._id}: sin fichero en disco (solo se heredan sus datos).`);
        // 2') Las VERSIONES QUE YA TENÍA el retirado (venía de otra unión: su AZW3 con su EPUB) pasan también al
        //     principal, con su entrada tal cual. Antes solo se movía su fichero principal, y su carpeta —con el
        //     fichero de la versión dentro— iba a la Papelera (27-dic, «Battles of the Dark Ages»: el EPUB se perdió de
        //     la ficha; reparación en scripts/reparar-versiones-perdidas.js).
        for (const v of (o.versiones || [])) {
            if (!v?.nombre_archivo) continue;
            const r = await anexarVersionHeredada({ v, carpetaO: carpetaDeDoc(o), carpetaP, rutaBaseP: principal.ruta_base, hashesYa, versiones, textos });
            if (r.nombre) resumen.versiones.push(r.nombre);
            else alertas.push(`Versión ${v.nombre_archivo} (de ${o._id}): ${r.motivo}.`);
        }
        // 2a) Sus ISBN (el propio y sus alternativos) a los alternativos de la ficha: se sigue encontrando por ellos.
        for (const a of (o.isbns_alternativos || [])) if (a?.isbn) isbnsAlt.push(a);
        if (o.isbn) isbnsAlt.push({ isbn: o.isbn, rol: 'otro', fuente: 'version', etiqueta: String(formatoDe(o.nombre_archivo) || (o.formatos || [])[0] || '').toUpperCase().slice(0, 40) || undefined });
        // 2b) Principal SIN portada: se queda con las imágenes (portada + carrusel) de esta versión.
        if (sinPortada && o.portada) {
            const copiadas = [];
            for (const im of (o.imagenes || []).filter((x) => x?.ruta && x.origen !== 'manual')) {
                const nombre = await nombreLibre(carpetaP, path.basename(im.ruta));
                try {
                    await fs.copyFile(path.join(carpetaDeDoc(o), path.basename(im.ruta)), path.join(carpetaP, nombre));
                    copiadas.push({ de: im.ruta, im: { ...im, ruta: `${principal.ruta_base}/${nombre}` } });
                } catch { /* esa imagen no está en disco */ }
            }
            const portada = copiadas.find((c) => c.de === o.portada);
            if (portada) {
                set_portada.portada = portada.im.ruta;
                imagenesExtra.push(...copiadas.map((c) => c.im));
                sinPortada = false;
            }
        }
        // 3) Imágenes añadidas A MANO: al carrusel del principal (las derivadas se regeneran; van a la Papelera).
        for (const im of (o.imagenes || []).filter((x) => x?.origen === 'manual')) {
            const orig = path.join(carpetaDeDoc(o), path.basename(im.ruta));
            const nombre = await nombreLibre(carpetaP, path.basename(im.ruta));
            try {
                await fs.copyFile(orig, path.join(carpetaP, nombre));
                imagenesExtra.push({ ...im, ruta: `${principal.ruta_base}/${nombre}`, tipo: 'otra' });
            } catch { /* la imagen no está: nada que conservar */ }
        }
        // 4) Referencias → principal.
        await db.collection('selecciones').updateMany({ docs: o._id }, { $addToSet: { docs: principal._id } });
        await db.collection('selecciones').updateMany({ docs: o._id }, { $pull: { docs: o._id } });
        await db.collection('fichas_lectura').updateMany({ ambito: 'documento', ref: o._id }, { $set: { ref: principal._id } });
        if (o.coleccion) {
            await db.collection('colecciones').updateOne({ _id: o.coleccion }, { $pull: { numeros: { _id: o._id }, numeros_sin_fecha: o._id } });
        }
        await db.collection('redirecciones').updateOne({ _id: o._id }, { $set: { a: principal._id, motivo: 'fusión de versiones', fecha: new Date() } }, { upsert: true });
        // Si otros documentos redirigían a este, ahora al principal.
        await db.collection('redirecciones').updateMany({ a: o._id }, { $set: { a: principal._id } });
        // 5) Retirar el documento; su carpeta (ya sin el fichero) a la Papelera.
        await col.deleteOne({ _id: o._id });
        await desindexarDoc(o._id).catch(() => {});
        const carpetaO = carpetaDeDoc(o);
        if (carpetaO && path.resolve(carpetaO) !== path.resolve(carpetaP)) {
            const otroUsa = await otroDocEnCarpeta(db, o.ruta_base, [o._id]);   // también uno anidado dentro
            if (!otroUsa) await reciclarCarpeta(carpetaO, `fusion-${principal._id}`, path.basename(path.dirname(carpetaO))).catch(() => null);
        }
    }

    if (union.palabras_clave.size > (principal.palabras_clave || []).length) set.palabras_clave = [...union.palabras_clave];
    if (autores.length > (principal.autores || []).length) set.autores = autores;
    if (colAdicionales.length) set.colecciones_adicionales = colAdicionales;
    if (formatos.length > (principal.formatos || []).length) set.formatos = formatos;
    Object.assign(set, set_portada);
    // CDU: la de mayor prioridad; las distintas que no ganan quedan anotadas.
    const candidatas = cdus.filter(Boolean);
    const ganadora = candidatas.length ? mejorCdu(candidatas) : null;
    for (const c of candidatas) {
        if (ganadora && c.cdu !== ganadora.cdu && !cdusAlternativas.some((x) => x.cdu === c.cdu)) cdusAlternativas.push(c);
    }
    if (cdusAlternativas.length) set.cdus_alternativas = cdusAlternativas;
    // ISBN alternativos sin repetir y sin el de la ficha (en 13 cifras: un ISBN-10 y su 13 son el mismo).
    {
        const vistos = new Set([isbnFicha()].filter(Boolean));
        const limpios = [];
        for (const a of isbnsAlt) {
            const k = isbnComparable(a.isbn);
            if (!k || vistos.has(k)) continue;
            vistos.add(k);
            const x = { ...a };
            for (const c of Object.keys(x)) if (x[c] == null || x[c] === '') delete x[c];
            limpios.push(x);
        }
        if (limpios.length) set.isbns_alternativos = limpios;
    }
    if (contribuciones.length > (principal.contribuciones || []).length) set.contribuciones = contribuciones;
    set.versiones = versiones;
    if (textos.length > 1) set.textos = textos;
    set.fecha_actualizacion = new Date();
    if (otros.some((o) => o.estado_verificacion === 'completado') && principal.estado_verificacion !== 'completado') set.estado_verificacion = 'completado';
    if (cambioIsbn) alertas.push(`ISBN de la ficha: ${cambioIsbn.isbn} (antes ${principal.isbn}), porque ${cambioIsbn.motivo}; el otro se conserva en los ISBN alternativos.`);
    const update = {
        $set: set,
        $push: { alertas_agente: { $each: [`Fusionadas ${otros.length} versión(es) del mismo libro (${porEdicion ? 'misma edición con otro ISBN: misma editorial, año y autores' : 'mismo ISBN'}): ${otros.map((o) => o._id).join(', ')}. Sus ficheros se conservan como versiones; sus fichas, en ${COLECCION_FUSIONADOS}.`, ...alertas] } },
    };
    if (imagenesExtra.length) update.$push.imagenes = { $each: imagenesExtra };
    await nsfwAlEntrar(db, principal._id, set);   // si hereda la colección de una versión y está marcada (AF-3)
    await col.updateOne({ _id: principal._id }, update);
    let act = await col.findOne({ _id: principal._id });
    if (ganadora && ganadora.cdu !== principal.cdu) {
        const rc = await aplicarCduConPrioridad(db, act, ganadora.cdu, ganadora.fuente).catch(() => null);
        if (rc?.aplicada) {
            // Una CDU que pusiste A MANO en la otra versión sigue siendo manual en el principal.
            if (ganadora.fuente === 'manual') await col.updateOne({ _id: principal._id }, { $set: { cdu_manual: true, cdu_fuente: 'manual' } });
            resumen.cdu = `${principal.cdu || '∅'} → ${ganadora.cdu}`;
            act = await col.findOne({ _id: principal._id });
        }
    }
    // Con TODOS sus ISBN (el suyo, el de cada versión, los alternativos de sus créditos): los autores y colaboradores
    // que la autoridad dé para cualquiera de ellos se AÑADEN; los huecos se rellenan; nada se quita (consolidar-isbns).
    const cons = await consolidarPorIsbns(db, principal._id).catch(() => null);
    if (cons && (cons.autores.length || cons.colaboradores.length || cons.huecos.length)) {
        resumen.consolidado = cons;
        act = await col.findOne({ _id: principal._id });
    }
    await regenerarSidecarsDoc(db, act, carpetaDeDoc(act)).catch(() => {});
    await indexarDoc(db, principal._id).catch(() => {});
    return resumen;
}

// ── GEMELO EN LA INGESTA (y en el mantenimiento): la versión nueva se adjunta a la ficha que ya existe ────────

/**
 * ¿`id` es OTRA VERSIÓN de un libro que ya está catalogado (mismo ISBN y título: otro formato u otro escaneo)? Si el
 * grupo es SEGURO se fusiona; si no, se apuntan en la selección «Versiones por revisar» para decidir a mano. Nunca lanza.
 *
 * Lo usan dos caminos, que solo difieren en QUIÉN queda de principal:
 *   · la ingesta (`anexarComoVersionEnIngesta`): `id` acaba de entrar → principal = la ficha que ya estaba (la más
 *     antigua), que conserva su id, su carpeta, tu valoración y sus etiquetas NFC;
 *   · la campaña «Versiones del mismo libro» (`fusionarVersionesDeDoc`): `id` acaba de RECIBIR (o cambiar) su ISBN
 *     después de la ingesta —campaña, Conformador, «Extraer ISBN», «¿Cuál es tu edición?», edición a mano— → principal
 *     por la regla general (más trabajo humano → más completa → fichero mayor → más antigua), como el script.
 * @returns {Promise<null | { fusionado: boolean, principal?: string, motivo?: string, revisar?: boolean }>}
 */
async function fusionarConSusVersiones(db, id, { principalElPrevio }) {
    try {
        const col = db.collection('biblioteca');
        const doc = await col.findOne({ _id: new ObjectId(String(id)) }, { projection: PROY_GRUPO });
        if (!doc || doc.tipo_recurso !== 'libro' || !doc.isbn || doc.obra || !doc.nombre_archivo || doc.version_separada || esPapel(doc)) return null;
        const otros = await col.find(
            { _id: { $ne: doc._id }, isbn: { $in: variantesDe(doc.isbn) }, tipo_recurso: 'libro', version_separada: { $exists: false }, formatos: { $ne: 'papel' } },
            { projection: PROY_GRUPO },
        ).toArray();
        if (!otros.length) return null;
        // Solo los que tienen el MISMO título: con otro título no es el mismo libro (ISBN compartido o mal puesto) y
        // eso no se resuelve aquí.
        const mismos = otros.filter((d) => mismoTitulo(d.titulo, doc.titulo));
        if (!mismos.length) return null;
        const grupo = [...mismos, doc];
        const c = clasificarGrupo(grupo, { tamanos: await tamanosDe(grupo) });
        if (c.clase !== 'seguro') {
            await apuntarParaRevisar(db, grupo.map((d) => d._id), c.motivo);
            return { fusionado: false, revisar: true, motivo: c.motivo };
        }
        // En la ingesta, el principal es el que ya estaba (el más antiguo si había varios sin fusionar entre sí).
        const principalId = principalElPrevio
            ? [...mismos].sort((a, b) => new Date(a.fecha_ingreso || 0) - new Date(b.fecha_ingreso || 0))[0]._id
            : null;
        const r = await fusionarDocumentos(db, grupo.map((d) => d._id), { principalId });
        if (!r.ok) return { fusionado: false, motivo: r.motivo };
        return { fusionado: true, principal: r.principal.id, retirados: r.retirados, motivo: c.motivo, versiones: r.versiones };
    } catch (e) {
        console.warn(`   ⚠ [versiones] ${id}: ${e.message}`);
        return null;
    }
}

/**
 * Ingesta (servicio-ingesta, paso 5d): tras catalogar `id` (recién insertado, fichero ya copiado). `fusionado` es true
 * solo si el NUEVO quedó como versión de la ficha previa. `VERSIONES_AL_INGERIR=0` lo desactiva.
 */
export async function anexarComoVersionEnIngesta(db, id) {
    if (process.env.VERSIONES_AL_INGERIR === '0') return null;
    const r = await fusionarConSusVersiones(db, id, { principalElPrevio: true });
    if (r?.fusionado) r.fusionado = (r.retirados || []).includes(String(id));
    return r;
}

/** Mantenimiento: `id` recibió o cambió su ISBN después de la ingesta. Ver la campaña «versiones» (campanas.js). */
export function fusionarVersionesDeDoc(db, id) {
    return fusionarConSusVersiones(db, id, { principalElPrevio: false });
}

// ── MARCA DE AGUA de la campaña «Versiones del mismo libro» ───────────────────────────────────────────────────
// La campaña mira los libros con ISBN MODIFICADOS después de la marca (fecha_actualizacion; todo el que pone un ISBN
// la sube: editarDocumento, aplicarCambio del Conformador, reidentificarDoc, enriquecer-a-fondo…). No necesita un
// campo por ficha (Atlas va justo): una sola marca en `ajustes`. La marca NO existe hasta que el atraso se ha fusionado
// entero con «scripts/fusionar-versiones.js --ejecutar» (con copia y tu OK): antes de eso la campaña no hace nada, para
// no ir fusionando el atraso a escondidas.
const AJUSTE_MARCA = 'versiones';

/** La marca actual `{ fecha, id }` o null si el atraso aún no se ha fusionado. */
export async function marcaVersiones(db) {
    const a = await db.collection('ajustes').findOne({ _id: AJUSTE_MARCA }).catch(() => null);
    return a?.marca?.fecha ? { fecha: new Date(a.marca.fecha), id: a.marca.id || null } : null;
}

/** Fija la marca (el script, al acabar el atraso; la campaña, al avanzar). */
export async function fijarMarcaVersiones(db, fecha, id = null, extra = {}) {
    await db.collection('ajustes').updateOne(
        { _id: AJUSTE_MARCA },
        { $set: { marca: { fecha: new Date(fecha), id: id ? new ObjectId(String(id)) : null }, ...extra } },
        { upsert: true },
    );
}

/** Filtro de los libros con ISBN modificados después de la marca (orden estable por fecha + _id). */
export function filtroTrasMarca(marca) {
    const tras = marca.id
        ? { $or: [{ fecha_actualizacion: { $gt: marca.fecha } }, { fecha_actualizacion: marca.fecha, _id: { $gt: marca.id } }] }
        : { fecha_actualizacion: { $gt: marca.fecha } };
    return { tipo_recurso: 'libro', isbn: { $exists: true, $nin: [null, ''] }, ...tras };
}

/** Añade documentos a la selección «Versiones por revisar» (la crea si no existe). */
async function apuntarParaRevisar(db, ids, motivo) {
    const nombre = 'Versiones por revisar';
    const sel = await db.collection('selecciones').findOne({ nombre }, { projection: { _id: 1 } });
    if (sel) return anadirDocs(db, sel._id, ids);
    return crearSeleccion(db, {
        nombre, docs: ids,
        descripcion: `Mismo ISBN y título, pero no se fusionan solos (p. ej. ${motivo}). Ordena por ISBN: cada grupo sale junto. Si son el mismo libro, «🔗 Fusionar versiones» (conserva todos los ficheros).`,
    });
}

// ── LOTE en 2º plano (acción «🔗 Fusionar versiones» sobre una selección) ────────────────────────────────

let trabajo = { en_curso: false, fase: '', resultado: null, error: null };
export function estadoFusion() { return estadoConHistorial('fusionar-versiones', { ...trabajo }); }

/**
 * Lo que va a pasar al unir A MANO los documentos elegidos en el panel, sin tocar nada: cada documento (con su
 * fichero, formato, ISBN y páginas), cuál se quedaría (la regla general, o el único que no se puede retirar), cuáles
 * no se pueden retirar y por qué, y los AVISOS que la fusión automática habría puesto (títulos distintos, tomos,
 * páginas muy distintas, ISBN dudoso…) — a mano mandas tú, pero lo ves antes.
 */
export async function planFusionManual(db, ids) {
    const lista = [...new Set((Array.isArray(ids) ? ids : String(ids || '').split(',')).map((x) => String(x).trim()).filter((x) => ObjectId.isValid(x)))];
    if (lista.length < 2) return { ok: false, motivo: 'elige al menos dos documentos' };
    const docs = await db.collection('biblioteca').find({ _id: { $in: lista.map((x) => new ObjectId(x)) } }).toArray();
    if (docs.length < 2) return { ok: false, motivo: 'no se encuentran los documentos (¿ya se unieron?)' };
    if (docs.some(esPapel)) return { ok: false, motivo: 'uno de ellos es un ejemplar en PAPEL: no se une con otros documentos aunque tengan el mismo ISBN' };
    const idsAutores = [...new Set(docs.flatMap((d) => d.autores || []).map(String))].map((x) => new ObjectId(x));
    const nombres = new Map((await db.collection('autores').find({ _id: { $in: idsAutores } }, { projection: { nombre: 1 } }).toArray()).map((a) => [String(a._id), a.nombre]));
    const seco = await fusionarDocumentos(db, lista, { aplicar: false });
    const avisos = [];
    if (!docs.every((d) => mismoTitulo(d.titulo, docs[0].titulo))) avisos.push('Los títulos no coinciden: asegúrate de que es el mismo libro.');
    const isbns = new Set(docs.map((d) => isbnComparable(d.isbn)).filter(Boolean));
    if (isbns.size > 1) avisos.push('Tienen ISBN distintos: la ficha unida conserva todos (cada fichero el suyo).');
    const freno = frenosDeGrupo(docs.filter((d) => !esPapel(d)));
    if (freno && !/papel/.test(freno.motivo)) avisos.push(`La fusión automática no los uniría: ${freno.motivo}.`);
    const fijos = docs.filter(motivoNoRetirable);
    if (fijos.length > 1) return { ok: false, motivo: `más de uno no se puede retirar (${fijos.map((d) => `«${d.titulo}»: ${motivoNoRetirable(d)}`).join('; ')})` };
    return {
        ok: true,
        principal: seco.ok ? seco.principal.id : String(fijos[0]?._id || docs[0]._id),
        avisos,
        docs: docs.map((d) => ({
            _id: String(d._id), titulo: d.titulo, nombre_archivo: d.nombre_archivo || null, formatos: d.formatos || [],
            isbn: d.isbn || null, paginas: d.paginas || null, año_edicion: d['año_edicion'] || null, cdu: d.cdu || null,
            portada: d.portada || null, autores: (d.autores || []).map((a) => nombres.get(String(a))).filter(Boolean),
            n_versiones: (d.versiones || []).length, fecha_ingreso: d.fecha_ingreso || null,
            no_retirable: motivoNoRetirable(d),
        })),
    };
}

/** Fusiona los documentos elegidos en el panel (los que tú has decidido que son el mismo libro). */
export function lanzarFusion({ ids, principal = null } = {}) {
    if (trabajo.en_curso) return { ok: false, motivo: 'ya hay una fusión en curso' };
    const lista = (Array.isArray(ids) ? ids : String(ids || '').split(',')).map((x) => String(x).trim()).filter((x) => ObjectId.isValid(x));
    if (lista.length < 2) return { ok: false, motivo: 'elige al menos dos documentos' };
    // Un solo trabajo por lotes a la vez, sea cual sea (P-15; utils/trabajos-lote.js).
    if (trabajoLoteEnCurso()) return { ok: false, motivo: motivoOcupado() };
    trabajo = { en_curso: true, fase: 'fusionando', resultado: null, error: null };
    const turno = iniciarTrabajoLote('fusionar-versiones', 'Fusionar versiones', () => trabajo);   // guarda su estado en disco (P-16)
    (async () => {
        try { trabajo.resultado = await fusionarDocumentos(await conectarDB(), lista, { principalId: principal && ObjectId.isValid(String(principal)) ? String(principal) : null }); }
        catch (e) { trabajo.error = e.message; }
        finally { trabajo.en_curso = false; turno?.fin(); }
    })();
    return { ok: true, total: lista.length };
}
