/**
 * Buscador en el FICHERO LOCAL (fichero.db) — los volcados de Open Library + BNE en un SQLite
 * de solo lectura, construido por scripts/etl-fichero.js (esquema en scripts/etl-map.js).
 *
 * Es la AUTORIDAD PRINCIPAL de Tier 2: offline, sin red, ~instantáneo, y contiene lo que antes
 * pedíamos online a OpenLibrary y BNE. El pipeline lo consulta ANTES que las APIs online, que
 * quedan como fallback de FRESCURA (libros recientes que no están en el volcado).
 *
 * Un ISBN puede tener VARIAS filas (ediciones OL duplicadas + el registro BNE del mismo libro):
 * se fusionan dando prioridad a BNE para CDU/idioma/tema (catalogación profesional española) y a
 * OL para Dewey/LCC/portada/sinopsis. La fusión es "primer valor no nulo" sobre [BNE…, OL…].
 *
 * Degradación elegante: si falta el .db o better-sqlite3 no carga, el proveedor se DESACTIVA
 * (devuelve null) sin romper la ingesta — el pipeline sigue con las APIs online.
 *
 * Ruta del .db: PATH_FICHERO (.env). Si es un directorio → <dir>/fichero.db; si acaba en .db,
 * se usa tal cual. Por defecto 'Fichero/fichero.db' relativo a la raíz del repo (en el NAS,
 * /app/Fichero/fichero.db por el bind mount; ver docker-compose.yml).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extraerContribucionesBNE } from './contribuciones.js';
import { normalizarTituloBibliografico } from './titulos.js';
import { modernizarCDU, encabezamientoCDU } from './cdu-moderna.js';
import { limpiarNombreEditorial } from './editoriales-falsas.js';
import { primeraSerie } from './series-texto.js';
import { limpiarTextoHtml } from './entidades-html.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// La columna `autores` puede venir como MENCIÓN de la BNE («Apellido, Nombre, ( fechas)( autor) /**​/
// Otro( traductor)») o como nombres OL limpios unidos por «;». Devuelve autores LIMPIOS (sin roles/fechas/
// marcadores) + contribuciones con rol → así ni se cuela basura como autor ni se pierden los roles.
const RE_ROL_MENCION = /\/\*+\/|\(\s*(autor|coautor|traductor|traduc|ilustrad|ilustrac|dibuj|guionist|grabad|editor|edici|director|prolog|introduc|prefac|compil|selecc|antolog|anotad|notas|colaborad)/i;
function separarAutoresYRoles(raw) {
    const s = String(raw || '').trim();
    if (!s) return { autores: [], contribuciones_nombres: [] };
    if (RE_ROL_MENCION.test(s)) {
        const todos = extraerContribucionesBNE(s, { incluirAutor: true });
        const autores = todos.filter((c) => c.rol === 'autor').map((c) => c.nombre);
        const contribuciones_nombres = todos.filter((c) => c.rol && c.rol !== 'autor');
        if (autores.length || contribuciones_nombres.length) return { autores, contribuciones_nombres };
        // La mención no dejó nada reconocible → cae al reparto simple por «;».
    }
    return { autores: s.split(';').map((x) => x.trim()).filter(Boolean), contribuciones_nombres: [] };
}
const RAIZ = path.resolve(__dirname, '..', '..');
function resolverDB() {
    const v = process.env.PATH_FICHERO;
    const base = v && path.isAbsolute(v) ? v : path.resolve(RAIZ, v || 'Fichero');
    return /\.db$/i.test(base) ? base : path.join(base, 'fichero.db');
}

let db = null, stmt = null, stmtFts = null, stmtTitulo = null, stmtEdiciones = null, intentado = false, disponible = false;

/** Abre el .db una sola vez (lazy, solo-lectura). Devuelve si el proveedor está disponible. */
async function asegurarDB() {
    if (intentado) return disponible;
    intentado = true;
    const ruta = resolverDB();
    try {
        if (!fs.existsSync(ruta)) {
            console.warn(`⚠️  Fichero local no encontrado en ${ruta}: proveedor offline desactivado.`);
            return false;
        }
        const { default: Database } = await import('better-sqlite3');
        db = new Database(ruta, { readonly: true, fileMustExist: true });
        db.pragma('query_only = true');
        stmt = db.prepare('SELECT * FROM fichero WHERE isbn = ?');
        // Búsqueda de TEXTO (Descubrir): FTS5 sobre título/subtítulo/autores. Puede no existir en .db
        // antiguos → se prepara con guarda y, si falla, la función de texto se desactiva sola.
        try {
            stmtFts = db.prepare(`SELECT f.isbn, f.titulo, f.subtitulo, f.autores, f.editorial, f.anio_edicion,
                f.cdu, f.dewey, f.idioma, f.portada_url, f.coleccion_nombre FROM fichero_fts ft JOIN fichero f ON f.rowid = ft.rowid
                WHERE fichero_fts MATCH ? ORDER BY bm25(fichero_fts) LIMIT ?`);
        } catch (e) { stmtFts = null; console.warn(`⚠️  Fichero sin índice FTS (Descubrir desactivado): ${e.message}`); }
        disponible = true;
        console.log(`📖 Fichero local conectado: ${ruta}`);
    } catch (e) {
        console.warn(`⚠️  Fichero local no disponible (${e.message}): proveedor offline desactivado.`);
        disponible = false;
    }
    return disponible;
}

// Normaliza cualquier ISBN a la forma 13 (la que guarda el fichero).
function isbn13(raw) {
    const s = String(raw || '').toUpperCase().replace(/[^0-9X]/g, '');
    if (s.length === 13) return s;
    if (s.length === 10) {
        const core = '978' + s.slice(0, 9);
        let sum = 0; for (let i = 0; i < 12; i++) sum += (+core[i]) * (i % 2 ? 3 : 1);
        return core + ((10 - (sum % 10)) % 10);
    }
    return null;
}

// Fusiona las filas de un ISBN en un único registro (BNE primero, luego OL; primer valor no nulo).
function fusionar(filas) {
    const orden = [...filas.filter(f => f.fuente === 'bne'), ...filas.filter(f => f.fuente !== 'bne')];
    const primero = (c) => { for (const f of orden) { const v = f[c]; if (v !== null && v !== undefined && v !== '') return v; } return null; };
    const tituloBruto = primero('titulo');
    if (!tituloBruto) return null; // sin título no es un acierto útil
    // Limpia la puntuación ISBD del dump BNE (MARC 245): «::» → título/subtítulo y «:» colgante al final.
    const { titulo, subtitulo } = normalizarTituloBibliografico(tituloBruto, primero('subtitulo'));
    const lista = (s) => s ? String(s).split(';').map(x => x.trim()).filter(Boolean) : [];
    const { autores, contribuciones_nombres } = separarAutoresYRoles(primero('autores'));
    return {
        isbn: primero('isbn'),
        titulo,
        subtitulo,
        autores,
        contribuciones_nombres,   // [{nombre,rol}] (traductor/ilustrador/…) parseados de la mención BNE
        editorial: limpiarNombreEditorial(primero('editorial')),
        año_edicion: primero('anio_edicion'),
        idioma: primero('idioma'),
        dewey: primero('dewey'),
        lcc: primero('lcc'),
        cdu: modernizarCDU(primero('cdu')),   // el volcado BNE trae notación antigua (820 → 821.111)
        paginas: primero('paginas'),
        dimensiones: primero('dimensiones'),
        // El encabezamiento que la BNE pega a la CDU («929 Tesla, Nikola») es una materia: se guarda como tal.
        categorias: [...lista(primero('palabras_clave')), encabezamientoCDU(primero('cdu'))].filter(Boolean),
        coleccion_nombre: primeraSerie(primero('coleccion_nombre')),   // la BNE junta varias con « /**/ »
        sinopsis: limpiarTextoHtml(primero('sinopsis'), { multilinea: true }) || null,
        portada_url: primero('portada_url'),
        lengua_original: primero('lengua_original'),   // → idioma_original del documento (traducciones)
        fuentes: [...new Set(orden.map(f => f.fuente))],
    };
}

/**
 * Busca un ISBN (o varios candidatos 10/13) en el fichero local.
 * @returns {Promise<object|null>} null=proveedor no disponible · {}=no hallado · objeto=registro fusionado
 */
export async function buscarEnFicheroLocal({ isbns }) {
    if (!(await asegurarDB())) return null;
    const candidatos = [...new Set((Array.isArray(isbns) ? isbns : [isbns]).map(isbn13).filter(Boolean))];
    if (candidatos.length === 0) return {};
    try {
        for (const c of candidatos) {
            const filas = stmt.all(c);
            if (filas.length) {
                const r = fusionar(filas);
                if (r) return r;
            }
        }
        return {};
    } catch (e) {
        console.warn(`⚠️  Fichero local: error de consulta (${e.message}): omitido.`);
        return null;
    }
}

// Normaliza un título para comparar (minúsculas, sin acentos ni puntuación, espacios colapsados).
const RE_DIACR = new RegExp('[\\u0300-\\u036f]', 'g');
const normTitulo = (s) => String(s || '').toLowerCase().normalize('NFD').replace(RE_DIACR, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// ¿Casan dos títulos? ≥60% de los tokens (≥3 letras) del MÁS CORTO están en el otro (subconjunto tolerante:
// «Big Data Analytics» ⊂ «Big Data Analytics a Management Perspective»). Evita falsos casamientos por 1 palabra.
function tituloCasa(a, b) {
    const ta = new Set(a.split(' ').filter((t) => t.length >= 3));
    const tb = new Set(b.split(' ').filter((t) => t.length >= 3));
    if (ta.size < 1 || tb.size < 1) return false;
    let inter = 0;
    for (const t of (ta.size <= tb.size ? ta : tb)) if ((ta.size <= tb.size ? tb : ta).has(t)) inter++;
    return inter / Math.min(ta.size, tb.size) >= 0.6;
}

/**
 * CORROBORACIÓN AUTORITATIVA de un ISBN por TÍTULO. ¿Alguno de los `candidatos` (típicamente ISBN del
 * CUERPO del texto, que por sí solos son pista débil) corresponde a un libro REAL del Fichero cuyo TÍTULO
 * casa con `titulo` (el título nativo del doc o su nombre de archivo)? Si sí, ese ISBN deja de ser una
 * pista: el documento ES ese libro, aunque traiga un ISSN de serie. Offline, sin coste, sin IA.
 *
 * Evita el falso positivo clásico (una revista que reseña/anuncia un libro lleva su ISBN en el cuerpo): el
 * título de la revista NO casa con el del libro reseñado → no corrobora. Devuelve el isbn13 o null.
 */
export async function corroborarISBNporTitulo({ candidatos, titulo }) {
    const ref = normTitulo(titulo);
    const cands = [...new Set((Array.isArray(candidatos) ? candidatos : [candidatos]).map(isbn13).filter(Boolean))];
    if (!ref || ref.split(' ').filter((t) => t.length >= 3).length < 1 || !cands.length) return null;
    if (!(await asegurarDB())) return null;
    for (const c of cands) {
        try {
            const filas = stmt.all(c);
            if (!filas.length) continue;
            const r = fusionar(filas);
            if (r?.titulo && tituloCasa(ref, normTitulo(r.titulo))) return c;
        } catch { /* omitir candidato */ }
    }
    return null;
}

/**
 * DESCUBRIR: búsqueda de TEXTO en el Fichero (OL+BNE, 58,7 M) por título/subtítulo/autores (FTS5), para
 * proponer libros que NO están en la biblioteca. Dedup por ISBN (o título|autores si no hay ISBN).
 * @returns {Promise<Array|null>} candidatos · [] sin términos/sin resultados · null = no disponible (sin
 *          .db / sin índice FTS) → el llamante avisa de que Descubrir no está operativo.
 */
export async function buscarTextoEnFichero(q, { limite = 40 } = {}) {
    if (!(await asegurarDB()) || !stmtFts) return null;
    const tokens = String(q || '').toLowerCase().match(/[\p{L}\p{N}]+/gu);
    if (!tokens || !tokens.length) return [];
    const match = tokens.map(t => t + '*').join(' ');   // prefijo + AND implícito
    try {
        const filas = stmtFts.all(match, limite * 3);   // sobre-pedir para deduplicar por ISBN
        const vistos = new Set(), out = [];
        for (const f of filas) {
            const clave = f.isbn || `${(f.titulo || '').toLowerCase()}|${(f.autores || '').toLowerCase()}`;
            if (!clave || vistos.has(clave)) continue;
            vistos.add(clave);
            out.push({
                isbn: f.isbn || null, titulo: f.titulo || '', subtitulo: f.subtitulo || null,
                autores: f.autores ? f.autores.split(';').map(s => s.trim()).filter(Boolean) : [],
                editorial: limpiarNombreEditorial(f.editorial) || null, anio: f.anio_edicion || null,
                cdu: modernizarCDU(f.cdu) || null, dewey: f.dewey || null, idioma: f.idioma || null, portada_url: f.portada_url || null,
                // La colección identifica la edición («Ancora y Delfin -- 85»): la usa identificar-edicion.
                coleccion_nombre: primeraSerie(f.coleccion_nombre),
            });
            if (out.length >= limite) break;
        }
        return out;
    } catch (e) { console.warn(`[Fichero/FTS] consulta falló: ${e.message}`); return null; }
}

/**
 * Filas cuyo TÍTULO contiene EXACTAMENTE esa frase (columna `titulo` del FTS, sin prefijos ni ranking). Sirve
 * para encontrar registros que la búsqueda por título+autor no ve porque les falta el autor (los hay: el
 * «Vampiro» de Valdemar entró en OpenLibrary sin él). Sin ORDER BY bm25 a propósito: ordenar por relevancia
 * obliga a puntuar TODAS las coincidencias (medido: 7 s con «Love Story», bastante más en el Atom del NAS) y
 * además podía dejar fuera la fila buena; así tarda 10-20 ms y el llamador filtra por título exacto y editorial.
 * @returns {Promise<Array|null>} null = no disponible
 */
export async function buscarTituloEnFichero(titulo, { limite = 500 } = {}) {
    if (!(await asegurarDB())) return null;
    const palabras = String(titulo || '').toLowerCase().match(/[\p{L}\p{N}]+/gu);
    if (!palabras?.length) return [];
    try {
        if (!stmtTitulo) {
            stmtTitulo = db.prepare(`SELECT f.isbn, f.titulo, f.subtitulo, f.autores, f.editorial, f.anio_edicion, f.idioma,
                f.coleccion_nombre FROM fichero_fts ft JOIN fichero f ON f.rowid = ft.rowid WHERE fichero_fts MATCH ? LIMIT ?`);
        }
        return stmtTitulo.all(`titulo : "${palabras.join(' ')}"`, limite).map((f) => ({
            isbn: f.isbn || null, titulo: f.titulo || '', subtitulo: f.subtitulo || null,
            autores: f.autores ? f.autores.split(';').map((s) => s.trim()).filter(Boolean) : [],
            editorial: f.editorial || null, anio: f.anio_edicion || null, idioma: f.idioma || null,
            coleccion_nombre: primeraSerie(f.coleccion_nombre),
        }));
    } catch (e) { console.warn(`[Fichero/FTS] consulta por título falló: ${e.message}`); return null; }
}

// Palabras vacías: aparecen en millones de títulos y no distinguen nada. En una búsqueda FTS obligan a recorrer
// listas enormes; se quitan de la consulta (la comprobación fina del título se hace después, en JS).
const VACIAS_FTS = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'y', 'e', 'o', 'u', 'a', 'al', 'en',
    'por', 'para', 'con', 'sin', 'sobre', 'the', 'of', 'and', 'or', 'a', 'an', 'to', 'in', 'on', 'for', 'with', 'le', 'les', 'des',
    'du', 'et', 'il', 'lo', 'di', 'da', 'der', 'die', 'das', 'und', 'von', 'que', 'es', 'se', 'su', 'sus', 'mi', 'tu']);

/**
 * EDICIONES por título + autor, para IDENTIFICAR una edición (identificar-edicion.js). Consulta PRECISA y barata:
 * palabras significativas del título principal en la COLUMNA título (sin comodines, sin palabras vacías) y el
 * apellido del autor en la columna autores, SIN ordenar por relevancia.
 *
 * Por qué no `buscarTextoEnFichero`: aquella (la de «Descubrir») pone un comodín de prefijo a CADA palabra y ordena
 * por bm25. Con palabras cortas y comunes («la*», «de*») el FTS recorre millones de entradas y puntúa todas; en el
 * Atom del NAS una sola consulta pudo tardar más de una hora — y better-sqlite3 es SÍNCRONO: bloquea el proceso
 * entero (medido: reidentificar-sin-isbn se quedó una hora en el 4.º libro sin ni siquiera imprimir su progreso).
 * Esto la usaba también la ingesta de libros sin ISBN.
 * @returns {Promise<Array|null>} null = Fichero no disponible
 */
export async function buscarEdicionesEnFichero(titulo, autor = null, { limite = 200 } = {}) {
    if (!(await asegurarDB())) return null;
    // Título principal (sin subtítulo), sus palabras significativas (máx. 6); del autor, el apellido.
    const principal = String(titulo || '').split(/\s[:.\-–—]\s|:\s|\s\(/)[0];
    const palabras = (s) => (String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}]+/gu) || []);
    const delTitulo = [...new Set(palabras(principal).filter((w) => w.length >= 2 && !VACIAS_FTS.has(w)))].slice(0, 6);
    if (!delTitulo.length) return [];
    const apellido = String(autor || '').includes(',') ? String(autor).split(',')[0] : String(autor || '').trim().split(/\s+/).pop();
    const delAutor = palabras(apellido).filter((w) => w.length >= 3 && !VACIAS_FTS.has(w));
    const q = `titulo : (${delTitulo.join(' AND ')})` + (delAutor.length ? ` AND autores : (${delAutor.join(' AND ')})` : '');
    try {
        if (!stmtEdiciones) {
            stmtEdiciones = db.prepare(`SELECT f.isbn, f.titulo, f.subtitulo, f.autores, f.editorial, f.anio_edicion, f.idioma,
                f.coleccion_nombre FROM fichero_fts ft JOIN fichero f ON f.rowid = ft.rowid WHERE fichero_fts MATCH ? LIMIT ?`);
        }
        return stmtEdiciones.all(q, limite).map((f) => ({
            isbn: f.isbn || null, titulo: f.titulo || '', subtitulo: f.subtitulo || null,
            autores: f.autores ? f.autores.split(';').map((s) => s.trim()).filter(Boolean) : [],
            editorial: f.editorial || null, anio: f.anio_edicion || null, idioma: f.idioma || null,
            coleccion_nombre: primeraSerie(f.coleccion_nombre),
        }));
    } catch (e) { console.warn(`[Fichero/FTS] consulta de ediciones falló: ${e.message}`); return null; }
}

/**
 * OBRAS DE UN AUTOR (columna autores del FTS, sin comodines ni ranking): para reconocer un título del que solo se
 * tienen las INICIALES («Th.Wo.Im.Th.mp3» de «Michael Gates» = «The Word I'm Thinking Of»). El llamador filtra.
 * @returns {Promise<Array|null>} null = Fichero no disponible
 */
let stmtAutor = null;
export async function buscarPorAutorEnFichero(autor, { limite = 1000 } = {}) {
    if (!(await asegurarDB())) return null;
    const palabras = (String(autor || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}]+/gu) || [])
        .filter((w) => w.length >= 2 && !VACIAS_FTS.has(w));
    if (palabras.length < 2) return [];   // con una sola palabra («Gates») saldrían miles de autores
    try {
        if (!stmtAutor) {
            stmtAutor = db.prepare(`SELECT f.isbn, f.titulo, f.subtitulo, f.autores, f.editorial, f.anio_edicion, f.idioma
                FROM fichero_fts ft JOIN fichero f ON f.rowid = ft.rowid WHERE fichero_fts MATCH ? LIMIT ?`);
        }
        return stmtAutor.all(`autores : (${palabras.join(' AND ')})`, limite).map((f) => ({
            isbn: f.isbn || null, titulo: f.titulo || '', subtitulo: f.subtitulo || null,
            autores: f.autores ? f.autores.split(';').map((s) => s.trim()).filter(Boolean) : [],
            editorial: f.editorial || null, anio: f.anio_edicion || null, idioma: f.idioma || null,
        }));
    } catch (e) { console.warn(`[Fichero/FTS] consulta por autor falló: ${e.message}`); return null; }
}

/** Cierra el .db (para scripts/pruebas; en la app vive lo que dure el proceso). */
export function cerrarFicheroLocal() {
    if (db) { try { db.close(); } catch { /* ignore */ } db = null; stmt = null; stmtFts = null; stmtTitulo = null; stmtEdiciones = null; stmtAutor = null; intentado = false; disponible = false; }
}
