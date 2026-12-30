import fs from 'fs/promises';
import path from 'path';
import { extraerMetadatosEpub, isbnsEnTextoEpub, textoInicialEpub } from './utils/lector-epub.js';
import { parsearBloqueCatalogacion, cduImpresa } from './utils/cip.js';
import { cargarArtefactos, esImagenArtefacto } from './utils/portadas-artefacto.js';
import { recuperarOriginalesDeFichero } from './utils/titulo-original.js';
import { extraerMetadatosPdf, textoPagina } from './utils/lector-pdf.js';
import { medirImagen } from './utils/medir-imagen.js';
import { analizarImagenesRecurso } from './agente.js';
import { enriquecerMetadatos } from './motor-enriquecimiento.js';
import { buscarEnFicheroLocal, corroborarISBNporTitulo } from './utils/buscador-local.js';
import { ErrorIdentificacion, ErrorInfraestructura, ErrorRecursoIlegible, ErrorDrm } from './errores.js';
import { parsearNombre, esTituloArtefacto, tituloDesdeNombre } from './utils/parsear-nombre.js';
import { extraerCamposPorPatron } from './utils/detector-patron.js';
import { leerMobi, textoCreditosMobi } from './utils/lector-mobi.js';
import { idiomaDeTexto } from './utils/idioma-texto.js';
import { leerChm } from './utils/lector-chm.js';
import { leerWord } from './utils/lector-word.js';
import { extraerISBNs } from './utils/lector-pdf.js';
import { pareceSerieLibros, esEditorialDeLibros, mesesDeNombre, numeroDeNombre } from './utils/revistas.js';
import { clasificarTipo, clasificarPorPaginas } from './utils/discriminador.js';
import { tipoArxiv } from './utils/arxiv-id.js';
import { interpretarIdentificadores } from './utils/interpretar-identificadores.js';
import { extraerMetadatosComic } from './utils/lector-comic.js';
import { validarISBN, validarISSN, variantesISBN } from './utils/identificadores.js';
import { resolverPortada } from './utils/resolver-portada.js';
import { rasterizarFrontalesPdf, ocrDesdeRenders } from './utils/ocr-pdf.js';
import { pdfEsImagen, paginaDescomunal } from './utils/rasterizar-pdf.js';
import { leerCodigoBarrasPorVision, leerIdentificadorDeImagenes } from './utils/lector-barras.js';
import { paginasMuestraDjvu } from './utils/djvu.js';
import { clasificarPorNombre } from './utils/revista-por-nombre.js';
import { isbnDeOtroLibro } from './utils/isbn-ajeno.js';
import { mismoTituloLibro } from './utils/titulo-libro.js';
import { identificarPorContenido } from './utils/titulo-por-contenido.js'; // título impreso + Fichero, antes de Cuarentena
import { isbnDelNombreFichero, isbnEstaEnNombre, tituloDeNombreConIsbn } from './utils/isbn-nombre.js';
import { isbnsDeCreditos, elegirIsbnDeCreditos, rolesDeCreditos } from './utils/isbn-formato.js';

/**
 * PDF escaneado identificado por visión/OCR cuando el NOMBRE trae un ISBN: el ISBN del fichero manda (es su
 * registro; la visión solo vio una imagen). Si lo visto lleva otro título que no casa con el del nombre, se toma el
 * del nombre (va emparejado con ese ISBN) y se pide revisión; lo visto queda en una alerta. Muta `datos`.
 */
async function imponerIsbnDelNombre(datos, isbnNombre, nombre, visto) {
    // Nombres con VARIOS ISBN («0143113453_0749386061_…_0140092501.pdf»): si lo que leyó la visión es uno de ellos,
    // la lectura decide cuál es el de este ejemplar y no hay nada que imponer.
    const vistoIsbn = visto?.isbn ? validarISBN(visto.isbn) : null;
    if (vistoIsbn && isbnEstaEnNombre(nombre, vistoIsbn)) return;
    const variantes = variantesISBN(isbnNombre);
    const vioOtro = vistoIsbn && !variantes.includes(vistoIsbn);
    datos.isbn = isbnNombre;
    datos.isbn_propio = isbnNombre;
    datos.isbn_candidatos = [...new Set([...variantes, ...(datos.isbn_candidatos || [])])];
    const alertas = datos.alertas_agente || (datos.alertas_agente = []);
    if (vioOtro) alertas.push(`ISBN ${isbnNombre} del NOMBRE del fichero: manda sobre el ${visto.isbn} que leyó la visión.`);

    const delNombre = tituloDeNombreConIsbn(nombre);
    if (!datos.titulo || !delNombre || mismoTituloLibro(datos.titulo, delNombre)) {
        if (!datos.titulo && delNombre) datos.titulo = delNombre;
        return;
    }
    // ¿El título visto es el de ESE ISBN (Fichero local)? Entonces el nombre solo lo abrevia: se queda lo visto.
    if (await corroborarISBNporTitulo({ candidatos: [isbnNombre], titulo: datos.titulo }).catch(() => null)) return;
    alertas.push(`La visión leyó «${datos.titulo}», que no casa con el nombre del fichero («${delNombre}», ISBN ${isbnNombre}): se toma el del nombre; revisar.`);
    datos.titulo = delNombre;
    datos.revision_requerida = true;
}

const EXT_IMAGEN =['.jpg', '.jpeg', '.png', '.webp', '.heic'];

// Portada: ancho mínimo legible (igual que resolverPortada) y nº de caracteres a partir del cual
// se considera que la página 1 de un PDF es texto (no cubierta).
const PORTADA_ANCHO_MINIMO = Number(process.env.PORTADA_ANCHO_MINIMO || 100);
const PAG1_TEXTO_UMBRAL = Number(process.env.PORTADA_PAG1_TEXTO_UMBRAL || 250);
// (Antes existían PDF_EXPLOTAR_MAX/ANCHO para EXPLOTAR un PDF escaneado a decenas de JPG marcándolo 'papel';
//  eso perdía el enlace al PDF y bloateaba la ficha — retirado. Un PDF escaneado se CONSERVA como fichero
//  digital + ≤6 páginas frontales de vista previa; ver la rama esEscaneado más abajo.)

// Tipo MIME real de cada imagen (Gemini soporta jpeg/png/webp/heic de forma nativa).
// Ya no reprocesamos con sharp: enviamos los bytes originales etiquetados con su MIME correcto.
const MIME_IMAGEN = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic',
};
const mimeDeImagen = (ruta) => MIME_IMAGEN[path.extname(ruta).toLowerCase()] || 'image/jpeg';

// Formato (enum del esquema) según extensión. Puerta abierta a nuevos formatos:
// epub/pdf/imágenes tienen lector propio; el resto se catalogan por nombre + APIs (sin leer
// el contenido todavía) y quedan 'pendiente' hasta implementar su lector.
const EXT_COMIC = ['.cbr', '.cbz', '.cb7'];

// AZW/AZW3 (Kindle) son de la familia MOBI: se leen con el mismo lector y se etiquetan como formato 'mobi'
// (evita ampliar el enum del esquema; el fichero conserva su extensión real en disco).
const EXT_MOBI = ['.mobi', '.azw', '.azw3'];

export const FORMATO_POR_EXT = {   // exportado: lo usa también utils/reemplazar-fichero.js
    '.epub': 'epub', '.pdf': 'pdf',
    '.mobi': 'mobi', '.azw': 'mobi', '.azw3': 'mobi',
    '.cbr': 'cbr', '.cbz': 'cbz', '.cb7': 'cb7', '.djvu': 'djvu', '.djv': 'djvu', '.chm': 'chm', '.zip': 'zip', '.rar': 'rar',
    '.docx': 'docx', '.doc': 'doc',
};

export function detectarTipo(ruta) {
    const ext = path.extname(ruta).toLowerCase();
    if (ext === '.epub') return 'epub';
    if (ext === '.pdf') return 'pdf';
    if (EXT_IMAGEN.includes(ext)) return 'imagen';
    if (EXT_COMIC.includes(ext)) return 'comic';
    if (ext === '.djvu' || ext === '.djv') return 'djvu';
    if (ext === '.chm') return 'chm';              // CHM → lector propio (libchm-bin: título/ISBN/portada)
    if (ext === '.docx' || ext === '.doc') return 'word'; // Word → lector propio (.docx=ZIP OOXML; .doc=antiword)
    if (EXT_MOBI.includes(ext)) return 'mobi';     // MOBI/AZW/AZW3 → lector propio (EXTH + DRM + portada)
    if (FORMATO_POR_EXT[ext]) return 'otro-formato';
    return 'desconocido';
}

// Metadatos de respaldo a partir del nombre de archivo (delega en el parser compartido,
// que distingue libros con autores de revistas fechadas).
// Funde el resultado del OCR de visión sobre un PDF escaneado. El nombre del archivo NO es
// fiable en estos casos (basura tipo "(ebook - pdf) Título"), así que la visión MANDA: se
// descartan título/autores del nombre y se conservan de 'base' solo los campos técnicos. Las
// APIs rellenarán los huecos después, usando el ISBN leído por OCR como pivote.
function fusionarOcr(base, ocr) {
    const arr = (v) => (Array.isArray(v) ? v : []);
    return {
        paginas: base.paginas,
        texto_legible: base.texto_legible,
        titulo: ocr.titulo || null,
        autores: arr(ocr.autores),
        isbn: ocr.isbn || null,
        issn: ocr.issn || null,                       // del código de barras 977 (revista)
        numero_issue: ocr.numero_issue ?? null,       // nº de ejemplar leído del texto de portada
        mes_publicacion: ocr.mes_publicacion ?? null, // mes leído del texto de portada (1-12)
        editorial: ocr.editorial || null,
        año_edicion: ocr.año_edicion || null,
        idioma: ocr.idioma || null,
        cdu: ocr.cdu || null,
        sinopsis: ocr.sinopsis || null,
        palabras_clave: arr(ocr.palabras_clave),
    };
}

// ── OVERRIDE manual (sidecar) ────────────────────────────────────────────────
// Para FORZAR la catalogación de un documento mal identificado (p. ej. "Guns" confundido por las
// APIs con "Guns, Germs and Steel"): se deja junto al fichero un JSON "<fichero>.meta.json" (o
// "<base>.meta.json") con los campos a imponer. Mandan sobre el archivo Y las APIs. Claves
// especiales: "sin_apis": true (no consultar APIs/IA — usa solo archivo+override), "sin_isbn": true
// (el documento NO tiene ISBN; evita que se le adjudique el de un homónimo) y "forzar_nuevo": true
// (OMITE la deduplicación: cataloga el fichero como documento DISTINTO aunque comparta ISBN/título
// con uno ya existente — "conservar ambos"; lo usa el panel para reingestar duplicados que en
// realidad son ediciones/ejemplares diferentes).
const CAMPOS_OVERRIDE = ['titulo', 'subtitulo', 'autores', 'editorial', 'cdu', 'idioma', 'año_edicion',
    'sinopsis', 'palabras_clave', 'coleccion_nombre', 'coleccion_numero', 'tipo_recurso',
    'obra_titulo', 'volumen_numero', 'isbn_obra', 'ubicacion',
    // Libro al que pertenece un capítulo/artículo suelto, tal como lo imprime su cabecera de página («The Cambridge
    // Companion to Hobbes»): lo fija «🧹 Reidentificar desde el contenido» (utils/reproceso.js, modo identidad).
    'libro_contenedor'];

export async function leerOverride(rutaArchivo) {
    const sinExt = path.join(path.dirname(rutaArchivo), path.basename(rutaArchivo, path.extname(rutaArchivo)));
    for (const c of [rutaArchivo + '.meta.json', sinExt + '.meta.json']) {
        try { const j = JSON.parse(await fs.readFile(c, 'utf8')); if (j && typeof j === 'object') return j; }
        catch { /* no existe o JSON inválido: probar el siguiente */ }
    }
    return null;
}

/** Aplica el override a datosBase (in situ) y devuelve { sinApis, forzarNuevo }. */
function aplicarOverride(datosBase, override) {
    for (const k of CAMPOS_OVERRIDE) {
        if (override[k] !== undefined && override[k] !== null) datosBase[k] = override[k];
    }
    if (override.isbn) { const v = validarISBN(override.isbn); if (v) { datosBase.isbn = v; datosBase.isbn_candidatos = variantesISBN(v); } }
    if (override.issn) { const v = validarISSN(override.issn); if (v) datosBase.issn = v; }
    if (override.sin_isbn === true) { delete datosBase.isbn; datosBase.isbn_candidatos = []; datosBase._isbnBloqueado = true; }
    // _id PRESERVADO (reprocesado): se marca para reusarlo al insertar (motor-catalogo), así el documento
    // re-catalogado conserva su identidad y la etiqueta NFC / obra / deep-links siguen siendo válidos.
    if (override._id) datosBase._id_preservado = String(override._id);
    // Campos CURADOS por el usuario que se PRESERVAN en un reprocesado (no bibliográficos, no se re-derivan).
    if (override.orden_estanteria != null) datosBase.orden_estanteria = override.orden_estanteria; // posición en la balda
    if (override.valoracion != null) datosBase.valoracion = override.valoracion;
    if (override.nsfw != null) datosBase.nsfw = override.nsfw;
    // Marcas personales del administrador (👍/👎 y progreso de lectura 1..5) que el reproceso guarda (M-1).
    if (override.like === 'up' || override.like === 'down') datosBase.like = override.like;
    { const l = Math.round(Number(override.leido)); if (l >= 1 && l <= 5) datosBase.leido = l; }
    if (override.nfc) {
        // El sidecar es JSON: las FECHAS viajan como string. Hay que REVIVIRLAS a Date o el $jsonSchema
        // (nfc.fecha_vinculacion es 'date') rechaza el documento y lo manda a Cuarentena.
        const nfc = { ...override.nfc };
        for (const k of ['fecha_vinculacion', 'fecha']) {
            if (typeof nfc[k] === 'string') { const d = new Date(nfc[k]); if (!isNaN(d)) nfc[k] = d; }
        }
        datosBase.nfc = nfc;
    }
    const sinApis = override.sin_apis === true || override.forzar === true;
    const forzarNuevo = override.forzar_nuevo === true;
    datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
        `Override manual (.meta.json) aplicado${sinApis ? ' · sin APIs' : ''}${forzarNuevo ? ' · forzar nuevo (sin dedup)' : ''}.`];
    return { sinApis, forzarNuevo };
}

function metadatosDesdeNombre(ruta) {
    const p = parsearNombre(path.basename(ruta));
    const datos = { titulo: p.titulo, autores: p.autores };
    if (p.isbn) datos.isbn = p.isbn;   // el nombre era un ISBN: que las APIs resuelvan el resto
    if (p.esFechada) { datos.año_edicion = p.año_edicion; datos.idioma = p.idioma; }
    if (p.coleccion_nombre) {
        datos.coleccion_nombre = p.coleccion_nombre;
        if (p.coleccion_numero) datos.coleccion_numero = p.coleccion_numero;
    }
    if (p.editorial) datos.editorial = p.editorial;
    return datos;
}

// Un segmento de carpeta que es claramente un SELLO DE FECHA/HORA de descarga (p. ej. «15012015-1445» =
// DDMMYYYY-HHMM): 6-8 dígitos + separador + 2-6 dígitos, TODO el nombre. NO es un ISBN, aunque 10 de sus cifras
// pasen el dígito de control por casualidad (visto de verdad: «15012015-1445» → «1501201514» valida como ISBN-10).
// Se salta para no consultar el Fichero en balde; la corroboración lo rechazaría igual, pero esto lo ataja antes.
const pareceSelloDeFecha = (s) => /^\d{6,8}[-_.]\d{2,6}$/.test(String(s || '').trim());

/**
 * ISBN(s) VÁLIDOS que aparecen en el nombre de la carpeta contenedora o de sus carpetas ANIDADAS (hasta
 * `maxNiveles` hacia arriba desde el fichero). Devuelve [{ isbn, seg }] (seg = el nombre de carpeta de origen,
 * para el log), sin duplicados y saltando los segmentos que son sellos de fecha. No decide nada: son CANDIDATOS
 * que luego se corroboran contra el documento.
 */
function isbnsDeCarpetas(rutaArchivo, maxNiveles = 4) {
    const out = new Map();   // isbn validado (normalizado) → segmento de origen
    let dir = path.dirname(path.resolve(rutaArchivo));
    for (let i = 0; i < maxNiveles; i++) {
        const seg = path.basename(dir);
        const padre = path.dirname(dir);
        if (!seg || padre === dir) break;          // raíz del sistema de ficheros
        if (!pareceSelloDeFecha(seg)) {
            for (const isbn of extraerISBNs(seg)) if (!out.has(isbn)) out.set(isbn, seg);
        }
        dir = padre;
    }
    return [...out.entries()].map(([isbn, seg]) => ({ isbn, seg }));
}

/**
 * ISBN EN EL NOMBRE DE LA CARPETA (o de una anidada), CORROBORADO. Diseño (petición del usuario): una secuencia
 * de la carpeta que ES un ISBN válido se toma como CANDIDATO y se VALIDA inspeccionando el documento; si no
 * corrobora, se ignora y sigue el procedimiento habitual. Reglas (conservadoras, «identificar, no adivinar»):
 *   · NO actúa si el fichero ya trajo un ISBN propio (manda el del fichero: p. ej. carpeta «0130970697» con dos
 *     PDFs de ISBN distinto → cada uno conserva el SUYO) ni si el usuario marcó «sin_isbn».
 *   · Se corrobora de dos formas, la 1ª más fuerte: (a) el candidato YA aparece entre los ISBN del propio
 *     documento (cuerpo/nombre/visión) → CONFIRMADO por el contenido; (b) resuelve en el Fichero a un libro cuyo
 *     TÍTULO casa con el del documento (o el de su nombre) → corroborado (`corroborarISBNporTitulo`).
 *   · Solo al corroborar se asciende a `isbn_propio` (pivote → Fichero/APIs sin IA). Si NADA corrobora, no toca
 *     nada (el sello de fecha «1501201514» del otro lote muere aquí: ni está en el contenido ni casa por título).
 * Muta datosBase in situ. Best-effort: nunca lanza.
 */
async function corroborarISBNdeCarpeta(datosBase, rutaArchivo) {
    try {
        if (datosBase.isbn_propio || datosBase._isbnBloqueado) return;
        const candidatos = isbnsDeCarpetas(rutaArchivo);
        if (!candidatos.length) return;
        const propios = new Set(datosBase.isbn_candidatos || []);
        const refTitulo = datosBase.titulo || tituloDesdeNombre(path.basename(rutaArchivo)) || '';
        for (const { isbn, seg } of candidatos) {
            const vs = variantesISBN(isbn);
            const enContenido = vs.some((v) => propios.has(v));
            const ok = enContenido ? isbn : await corroborarISBNporTitulo({ candidatos: vs, titulo: refTitulo });
            if (!ok) continue;
            const norm = validarISBN(ok) || ok;
            datosBase.isbn = datosBase.isbn || norm;
            datosBase.isbn_propio = norm;
            datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(norm)])];
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []), enContenido
                ? `ISBN ${norm} del nombre de la carpeta «${seg}» CONFIRMADO por el contenido del documento → identificación sin IA.`
                : `ISBN ${norm} del nombre de la carpeta «${seg}» corroborado por título en el Fichero → identificación sin IA.`];
            console.log(`[Orquestador] ISBN de carpeta «${seg}» ${enContenido ? 'confirmado por contenido' : 'corroborado por título'} (${norm}) para ${path.basename(rutaArchivo)}.`);
            return;
        }
    } catch (e) { console.warn(`[Orquestador] corroboración ISBN-de-carpeta omitida en "${path.basename(rutaArchivo)}": ${e.message}`); }
}

// TÍTULO/IDIOMA ORIGINAL (obras traducidas) desde la PÁGINA DE CRÉDITOS del propio fichero (EPUB/PDF), GRATIS
// y sin IA — ya en la INGESTA (la IA solo mira la portada, no el texto de créditos, así que se le escapaba y
// quedaba para el Conformador). Solo se rellenan HUECOS y solo si DIFIEREN del título/idioma del documento.
// Best-effort: nunca rompe la ingesta (fichero raro, escaneado sin texto, etc.).
async function rellenarOriginalesDesdeFichero(datosBase, ruta) {
    try {
        const res = await recuperarOriginalesDeFichero(ruta, datosBase.titulo);
        if (res.titulo_original && !datosBase.titulo_original) datosBase.titulo_original = res.titulo_original;
        if (res.titulos_originales.length && !(datosBase.titulos_originales || []).length) datosBase.titulos_originales = res.titulos_originales;
        if (res.idioma_original && res.idioma_original !== datosBase.idioma && !datosBase.idioma_original) datosBase.idioma_original = res.idioma_original;
    } catch { /* best-effort */ }
}

// Aprovecha los EXTRAS que la lectura de identificador por visión (leerIdentificadorDeImagenes) captó de
// paso —título/subtítulo/autores/editorial/año/idioma/nº de ejemplar— para rellenar HUECOS de datosBase, y
// suma TODOS los ISBN/ISSN vistos como candidatos. Conservador: NUNCA pisa un valor ya presente (manda el
// archivo/nombre); solo llena lo vacío. Así una llamada de visión que ya se paga da el máximo de info sin
// una 2ª llamada (útil en cómic/djvu, que no ejecutan analizarImagenesRecurso).
function fusionarExtrasVision(datosBase, id) {
    if (!id) return;
    const vacio = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0);
    if (vacio(datosBase.titulo) && id.titulo) datosBase.titulo = id.titulo;
    if (vacio(datosBase.subtitulo) && id.subtitulo) datosBase.subtitulo = id.subtitulo;
    if (vacio(datosBase.autores) && id.autores?.length) datosBase.autores = id.autores;
    if (vacio(datosBase.editorial) && id.editorial) datosBase.editorial = id.editorial;
    if (vacio(datosBase.año_edicion) && id.anio) datosBase.año_edicion = id.anio;
    if (vacio(datosBase.idioma) && id.idioma) datosBase.idioma = id.idioma;
    if (vacio(datosBase.numero_issue) && id.numero_issue != null) datosBase.numero_issue = id.numero_issue;
    if (id.isbns?.length) datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...id.isbns.flatMap(variantesISBN)])];
    if (id.issns?.length) datosBase.issn_candidatos = [...new Set([...(datosBase.issn_candidatos || []), ...id.issns])];
}

// Heurística: ¿el título parece el de una publicación periódica?
// Señales: marcadores de número/año, palabras clave, "review/magazine", o un mes + año
// (es/en/fr), patrón muy típico de revistas (p. ej. "… Février-Mars 2017").
const MESES = '(?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic|jan|apr|aug|dec|janv|févr|fevr|avr|mai|juin|juil|aoû|aou|déc|dec|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|january|february|march|april|june|july|august|september|october|november|december|janvier|février|fevrier|mars|avril|juillet|septembre|octobre|novembre|décembre)';
function pareceRevista(titulo) {
    const t = titulo || '';
    if (/n[úu]m(?:ero)?\.?\s*[\wIVXLC]+|a[ñn]o\s+[IVXLC0-9]+|revista|bolet[íi]n|índice literario|magazine|review|gazette|journal/i.test(t)) return true;
    if (new RegExp(`${MESES}[a-zé]*[-\\s/]*${MESES}?[a-zé]*\\s*[-,]?\\s*(19|20)\\d{2}`, 'i').test(t)) return true;
    return false;
}

/**
 * Orquestador universal (Tier 0–4). Recibe un recurso (1 archivo o un grupo de imágenes
 * del MISMO libro) y devuelve { documento, activos }.
 *   - documento: listo para enriquecer/persistir (sin resolver aún autores/editorial→ObjectId).
 *   - activos:   imágenes a guardar [{ tipo, origen, base64?, rutaOrigen?, url? }]; la primera es la portada.
 *
 * @param entrada { rutas: string[], contexto?: { ubicacion } }
 */
export async function procesarRecurso(entrada) {
    const rutas = entrada.rutas;
    const contexto = entrada.contexto || {};
    if (!rutas || rutas.length === 0) throw new Error("procesarRecurso: 'rutas' vacío");

    // PATRÓN DE NOMBRES (guía de la carpeta): se EXTRAE YA, al principio, para dos cosas: (1) ADELANTAR el ISBN
    // al fast-path del PDF escaneado (identificar por Fichero SIN gastar VISIÓN IA) y (2) reutilizar los campos
    // más abajo sin re-extraer. Validado: extraerCamposPorPatron descarta lo inverosímil.
    if (contexto.patronNombre) {
        contexto._camposPatron = extraerCamposPorPatron(path.basename(rutas[0]), contexto.patronNombre);
        if (contexto._camposPatron.isbn && !contexto.isbn) { contexto.isbn = contexto._camposPatron.isbn; contexto.isbn_origen = 'patron'; } // → fast-path sin visión
    }

    const tipo = detectarTipo(rutas[0]);
    console.log(`[Orquestador] ${path.basename(rutas[0])} · tipo=${tipo} · extrayendo metadatos del archivo...`);
    // PISTA del PERFIL de ingesta (usuario, vía _guia.json / tarjeta «Condicionar»): sesgo T4 para el
    // discriminador — NUNCA pisa una señal fuerte (ISBN/CIP/ISSN/serie); solo orienta lo ambiguo.
    const hintPerfil = { hintTipo: contexto.perfil?.tipo_probable || null, hintNaturaleza: contexto.perfil?.naturaleza || null };
    let datosBase, formatos, tipo_recurso;
    let activos = [];
    let escaneadoSinTexto = false;
    let escaneadoGuiado = false;   // escaneo de una tirada de revistas guiada: identificado por la guía, sin visión
    let isbnDelArchivo = false;

    if (tipo === 'epub') {
        // TIER 1 · metadatos nativos del EPUB
        datosBase = await extraerMetadatosEpub(rutas[0]);
        // Cubierta embebida que es una PORTADA ARTEFACTO conocida (el logo de un maquetador, la misma imagen en
        // libros distintos): se descarta y resolverPortada buscará la real (remota por ISBN…).
        if (datosBase.cubierta_base64) {
            await cargarArtefactos();
            if (esImagenArtefacto(Buffer.from(datosBase.cubierta_base64, 'base64'))) {
                delete datosBase.cubierta_base64;
                datosBase.alertas_agente = [...(datosBase.alertas_agente || []), 'Cubierta embebida descartada: es una portada artefacto conocida (la misma imagen en libros distintos).'];
            }
        }
        formatos = ['epub'];
        tipo_recurso = 'libro';
        // FICHERO DEFECTUOSO: EPUB con ZIP/OPF dañado → a Cuarentena/ilegibles (no se cataloga).
        if (datosBase.recurso_ilegible) {
            throw new ErrorRecursoIlegible(`EPUB ilegible (ZIP/OPF dañado): ${path.basename(rutas[0])}. Requiere una copia mejor.`);
        }
        // Título/idioma original del propio EPUB (página de créditos), gratis y sin IA.
        await rellenarOriginalesDesdeFichero(datosBase, rutas[0]);
        // LAS PÁGINAS DE CRÉDITOS DEL EPUB, que hasta ahora no se miraban. Un EPUB no siempre declara el ISBN
        // en el OPF (o el ripeo se lo quitó), pero su texto inicial suele traerlo impreso y, en los libros
        // anglosajones, el BLOQUE CIP entero: Dewey, LC, LCCN y materias — es decir, la CDU SIN IA. Es
        // exactamente lo que ya se hace con las primeras páginas de un PDF; aquí sale aún más barato porque no
        // hay que rasterizar nada. Todo offline.
        const textoCreditos = await textoInicialEpub(rutas[0]);
        const cipEpub = textoCreditos ? parsearBloqueCatalogacion(textoCreditos) : null;
        const cduImpEpub = textoCreditos ? cduImpresa(textoCreditos) : null;
        if (cduImpEpub) datosBase.cdu_impresa = cduImpEpub;   // la decidieron autor y editorial
        if (cipEpub) {
            datosBase.cip = cipEpub;                       // lo consume motor-enriquecimiento (Dewey/LC → CDU)
            if (cipEpub.isbns?.length) datosBase.isbns_rol = cipEpub.isbns.map((x) => ({ isbn: x.isbn, rol: x.etiqueta || 'desconocido' }));
        }
        // ISBN, por orden de confianza. Todas las vías son del PROPIO fichero, gratis y sin IA (mismo criterio
        // que `utils/isbn-archivo.js`):
        //   1. El del bloque CIP: es el registro de catalogación DE ESTE libro → propio.
        //   2. Un ISBN incrustado en el NOMBRE (así se nombran, p. ej., los de University Press) → propio.
        //   3. Un ISBN suelto del texto NO es autoritativo (el libro puede citar el de otra obra): solo se
        //      acepta si CORROBORA por título contra el Fichero, como el cuerpo de un PDF.
        if (!datosBase.isbn) {
            const nombreEpub = path.basename(rutas[0]);
            const delCip = cipEpub?.isbns?.map((x) => validarISBN(x.isbn)).find(Boolean) || null;
            const delNombre = extraerISBNs(nombreEpub).map((x) => validarISBN(x)).find(Boolean);
            if (delCip) {
                datosBase.isbn = delCip;
                datosBase.isbn_propio = delCip;
                datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `ISBN ${delCip} del bloque CIP impreso en el EPUB (el OPF no lo trae).`];
            } else if (delNombre) {
                datosBase.isbn = delNombre;
                datosBase.isbn_propio = delNombre;
                datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `ISBN ${delNombre} tomado del nombre del fichero (el OPF no lo trae).`];
            } else {
                const candidatos = await isbnsEnTextoEpub(rutas[0], { texto: textoCreditos });
                const corroborado = candidatos.length
                    ? await corroborarISBNporTitulo({ candidatos, titulo: datosBase.titulo || nombreEpub }).catch(() => null)
                    : null;
                if (corroborado) {
                    datosBase.isbn = corroborado;
                    datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `ISBN ${corroborado} leído en la página de créditos del EPUB y corroborado por título en el Fichero.`];
                }
            }
        }
        // LA PÁGINA DE CRÉDITOS MANDA (usuario, 25-dic), también sobre el ISBN del OPF (los metadatos los pone quien
        // hizo el fichero; a veces el del papel, a veces el de otra edición): de los que lista, el de la edición
        // electrónica en EPUB, o la electrónica sin más; si solo lista los del papel, uno de ellos antes que uno que
        // no menciona (utils/isbn-formato.js). Las etiquetas se guardan para los ISBN alternativos.
        if (textoCreditos) {
            const creditos = isbnsDeCreditos(textoCreditos);
            if (creditos.length) {
                const roles = rolesDeCreditos(creditos).filter((r) => !(datosBase.isbns_rol || []).some((x) => validarISBN(x.isbn) === r.isbn));
                if (roles.length) datosBase.isbns_rol = [...(datosBase.isbns_rol || []), ...roles];
                const eleccion = elegirIsbnDeCreditos(creditos, 'epub', datosBase.isbn);
                if (eleccion) {
                    const antes = datosBase.isbn;
                    datosBase.isbn = eleccion.isbn;
                    datosBase.isbn_propio = eleccion.isbn;
                    datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                        `ISBN ${eleccion.isbn} ${antes ? `(en vez de ${antes}, el de los metadatos) ` : ''}porque ${eleccion.motivo}.`];
                }
            }
        }
        // La cubierta embebida se resuelve más abajo (resolverPortada), midiéndola frente a las
        // portadas remotas; aquí solo se conserva en datosBase para la pista de visión.

    } else if (tipo === 'pdf') {
        // PÁGINA DESCOMUNAL (mediabox corrupto, p. ej. 60×200"): se comprueba con pdfinfo ANTES de tocar el
        // rasterizador. Una página así rasterizada pediría decenas de M px (~cientos de MB) → OOM del contenedor
        // → caída de la app (le pasó con «…Philosophy off Law…»). No es un problema de catalogación sino de tener
        // una COPIA SANA, así que va a Cuarentena/ilegibles sin intentar leerla. (Los topes de píxeles de
        // lector-barras/rasterizarRecorte son la segunda red; esto evita incluso llegar ahí.)
        const dim = await paginaDescomunal(rutas[0]);
        if (dim.descomunal) {
            throw new ErrorRecursoIlegible(
                `PDF con página descomunal (${dim.pulgadas}", mediabox corrupto): ${path.basename(rutas[0])}. Requiere una copia sana.`);
        }

        // TIER 1 · capa de texto + info-dict
        datosBase = await extraerMetadatosPdf(rutas[0]);
        formatos = ['pdf'];

        // Sidecars + SEGUNDA OPINIÓN sobre la legibilidad: rasteriza las portadas con poppler (las 5
        // primeras + la última; la 1ª hace de portada para resolverPortada). Se hace ANTES del veredicto
        // de "ilegible": un PDF que el parser de TEXTO rechaza (cifrado/raro) o que sufrió un fallo
        // TRANSITORIO de E/S (p. ej. leído sobre una unidad de red mapeada, o abierto a la vez en Acrobat)
        // puede rasterizarse sin problema → NO es ilegible, es un escaneado y se procesa por OCR/visión/
        // barras. (Sin poppler, renders=[].)
        const renders = await rasterizarFrontalesPdf(rutas[0], datosBase.paginas);

        // FICHERO DEFECTUOSO: ilegible SÓLO si NI el parser de texto NI poppler pudieron con él. Así un
        // PDF legible (que Acrobat abre) que el parser tropezó, o un glitch puntual de red, ya NO va a
        // Cuarentena por error.
        if (datosBase.pdf_ilegible && renders.length === 0) {
            throw new ErrorRecursoIlegible(`PDF ilegible (ni el parser ni poppler pudieron leerlo): ${path.basename(rutas[0])}. Requiere una copia mejor.`);
        }
        if (datosBase.pdf_ilegible) {
            datosBase.pdf_ilegible = false;          // poppler SÍ lo rasterizó → procesable como escaneado
            datosBase.texto_legible = false;
            datosBase.texto_util = false;
            if (!datosBase.paginas && renders.length) datosBase.paginas = Math.max(...renders.map(r => r.pagina));
        }
        // Título/idioma original de la página de créditos del PDF (capa de texto), gratis y sin IA. En un PDF
        // escaneado sin texto devuelve vacío y no hace nada (lo recuperará el Conformador con la visión CIP).
        await rellenarOriginalesDesdeFichero(datosBase, rutas[0]);

        // CORROBORACIÓN AUTORITATIVA (offline, Fichero) — «identificar PRIMERO, clasificar después»: un
        // ISBN del CUERPO es solo pista… salvo que el Fichero lo resuelva a un LIBRO REAL cuyo TÍTULO casa
        // con el del doc / su nombre. Entonces el documento ES ese libro y su ISBN pasa a PROPIO → se
        // clasifica libro aunque traiga un ISSN de serie y aunque el nombre sea significativo (no un
        // ISBN/DOI). Se intenta SIEMPRE que aún no hay ISBN propio y el nombre no es fechado (un nombre
        // fechado / un 977 son señal fuerte de periódico y mandan). El falso positivo «revista que reseña
        // un libro» se descarta solo: el título de la revista NO casa con el del libro reseñado.
        // Antes esto se saltaba si el nombre era FECHADO (por miedo a un periódico). Pero la corroboración ES
        // la salvaguarda: solo promociona el ISBN si el TÍTULO que le da el Fichero CASA con el del doc/nombre
        // — un libro con nombre de release fechado («JQuery.UI.Themes.Beginners.Guide.Jul.2011», ISBN válido en
        // la página de créditos) casa y pasa a LIBRO; el ISBN de un anuncio dentro de una revista NO casa (su
        // título no es el de la revista) → la revista sigue siendo revista. Sin esto, un libro con fecha en el
        // nombre veía su ISBN degradado a «pista» y acababa en Cuarentena. El nombre se des-puntúa para que
        // case con el título del Fichero (que va con espacios, no con puntos).
        if (!datosBase.isbn_propio && (datosBase.isbn_candidatos || []).length) {
            const refTitulo = datosBase.titulo || tituloDesdeNombre(path.basename(rutas[0]))
                || path.basename(rutas[0]).replace(/\.[^.]+$/, '');
            const isbnOk = await corroborarISBNporTitulo({ candidatos: datosBase.isbn_candidatos, titulo: refTitulo });
            if (isbnOk) {
                datosBase.isbn_propio = isbnOk;
                if (!datosBase.isbn) datosBase.isbn = isbnOk;
                // Un release fechado NO es un número de revista: al confirmarse como libro por ISBN, se retira la
                // marca de «fechado» y el mes (un libro no tiene mes de publicación) para que no lo arrastre a revista.
                datosBase.esFechada = false;
                delete datosBase.mes_publicacion;
                datosBase.alertas_agente = datosBase.alertas_agente || [];
                datosBase.alertas_agente.push(`ISBN ${isbnOk} corroborado por título en el Fichero → libro.`);
            }
        }

        // libro vs revista (DISCRIMINADOR por confianza): una señal débil (ISBN del CUERPO del texto, que
        // puede ser de un libro anunciado dentro de una revista) nunca pisa a una fuerte (ISBN PROPIO /
        // CIP / serie editorial → libro;  nombre fechado / ISSN 977 → revista). El 977/impreso lo añade
        // luego el lector de barras; aquí va la decisión provisional con texto + nombre.
        // Intérprete unificado de identificadores (fase 2·2): reúne TODOS los ISBN/ISSN y decide qué es
        // cada uno → señales por confianza para el discriminador. El 977/impreso lo resuelve luego el lector
        // de barras (aquí el ISSN del cuerpo es solo pista, vía issnCandidatos).
        const edLibro = esEditorialDeLibros(path.basename(rutas[0])) || esEditorialDeLibros(datosBase.coleccion_nombre);
        // NÚMERO DE REVISTA POR EL NOMBRE más allá de la fecha que entiende parsearNombre: «Crochet Now Issue 3»,
        // «Linux Format Magazine 5», «2021 07 01 Crochet Now», «WatercolorArtistFall2023» (utils/revista-por-nombre,
        // el criterio de scripts/revistas-como-libro: lo que ese script corregía, ahora entra bien). Cuenta como un
        // nombre fechado: un ISBN propio o un CIP siguen mandando (libroFuerte en clasificarTipo).
        const porNombre = datosBase.esFechada ? null
            : clasificarPorNombre({ nombre_archivo: path.basename(rutas[0]), titulo: datosBase.titulo, naturaleza: datosBase.naturaleza }, null);
        const revistaPorNombre = porNombre?.clase === 'revista';
        const interp = interpretarIdentificadores({
            isbnCandidatos: datosBase.isbn_candidatos || (datosBase.isbn ? [datosBase.isbn] : []),
            isbnPropio: datosBase.isbn_propio,                          // CIP / nombre-es-ISBN / incrustado
            isbnsRol: datosBase.isbns_rol,
            isbnObra: datosBase.isbn_obra,
            cip: !!datosBase.cip,
            issnCandidatos: datosBase.issn_candidatos || (datosBase.issn ? [datosBase.issn] : []),
            esFechada: !!datosBase.esFechada || revistaPorNombre,
            volumenNumero: datosBase.volumen_numero,
            obraTitulo: datosBase.obra_titulo,
            pareceSerieLibros: pareceSerieLibros(datosBase.titulo),
            editorialLibro: edLibro,
            pareceRevista: pareceRevista(datosBase.titulo),
            titulo: datosBase.titulo,
        });
        // ARTÍCULO por DOI (pivote, como el ISBN del libro): un DOI de REVISTA (sin ISBN incrustado) y SIN ISBN
        // propio ⇒ artículo. Un DOI de LIBRO Springer lleva el ISBN incrustado (…/978…) → queda libro (no artículo).
        const doiDigitos = String(datosBase.doi || '').replace(/[^0-9]/g, '');
        const articuloDoi = !!datosBase.doi && !datosBase.isbn_propio && !/97[89]\d{7}/.test(doiDigitos);
        // PREPRINT DE ARXIV (identificador propio, como el DOI): sin ISBN propio no es un número de revista aunque la
        // marca lateral lleve una fecha (10-nov: 49 entraron así, cada uno con su cabecera falsa). Es un artículo, o
        // un LIBRO si es largo (apuntes, tratados: arxiv-id·tipoArxiv); el enriquecedor lo revisa con la ficha.
        const articuloArxiv = !!datosBase.arxiv_id && !datosBase.isbn_propio;
        const clasif = clasificarTipo({ ...interp.senales, articuloDoi: articuloDoi || articuloArxiv, ...hintPerfil });
        tipo_recurso = clasif.tipo_recurso;
        if (articuloArxiv) {
            tipo_recurso = tipoArxiv({ paginas: datosBase.paginas });
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                `Preprint de arXiv ${datosBase.arxiv_id} (${datosBase.paginas || '?'} págs.) → ${tipo_recurso}.`];
        }
        // Revista por su nombre: la fecha y el número que dice el nombre rellenan los huecos (la clave del número).
        if (tipo_recurso === 'revista' && revistaPorNombre) {
            const { anio, mes, numero } = porNombre.datos || {};
            if (anio && !datosBase.año_edicion) datosBase.año_edicion = anio;
            if (mes && datosBase.mes_publicacion == null) datosBase.mes_publicacion = mes;
            if (numero && datosBase.numero_issue == null) datosBase.numero_issue = numero;
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `Revista por el nombre del fichero (${porNombre.motivo}).`];
        }
        // El ISBN del CUERPO de un artículo es de un LIBRO CITADO en las referencias, no del artículo: se descarta
        // (si no, se usaría como identidad y resolvería el libro equivocado en el Fichero/APIs). El pivote es el DOI.
        if ((tipo_recurso === 'articulo' || articuloArxiv) && !datosBase.isbn_propio) {
            delete datosBase.isbn; datosBase.isbn_candidatos = [];
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                `${articuloArxiv ? `Preprint de arXiv ${datosBase.arxiv_id}` : `Artículo detectado por DOI ${datosBase.doi}`}; ISBN(s) del cuerpo descartados (referencias).`];
        }
        isbnDelArchivo = !!datosBase.isbn_propio; // solo el ISBN PROPIO (no el del cuerpo) cuenta como fiable
        // LIBRO con ISSN de SERIE: el ISBN identifica el LIBRO, el ISSN identifica su COLECCIÓN. Se da cuando
        // hay señal de libro (ISBN/CIP propio, o editorial de-solo-libros como Apress) + un ISSN → issn_clase
        // 'serie'. Se GUARDA el ISSN en el libro; motor-catalogo (2e) crea/reusa la colección tipo:'libro' por
        // ese ISSN y luego lo retira del libro (su identidad sigue siendo el ISBN). Así cualquier libro con
        // ISBN e ISSN queda AGRUPADO en su serie por el ISSN (Springer «Lecture Notes…», series Apress, etc.).
        if (tipo_recurso === 'libro' && !datosBase.issn
            && interp.identidad && interp.identidad.issn && interp.identidad.issn_clase === 'serie') {
            datosBase.issn = interp.identidad.issn;
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                `ISSN de SERIE ${interp.identidad.issn} guardado para agrupar la colección de libros.`];
        }

        // ¿Es realmente un ESCANEO? Tres señales (cualquiera basta):
        //  1) sin capa de texto;
        //  2) la capa de texto NO es UTILIZABLE (OCR basura / extracción rota) — muy común;
        //  3) PDF de imágenes con capa OCR (Adobe Scan/Lens): pdfEsImagen lo detecta por productor + fuentes.
        // Así un escaneo con OCR ilegible deja de catalogarse como "libro digital en PDF".
        const esEscaneado = !datosBase.texto_legible || !datosBase.texto_util || await pdfEsImagen(rutas[0]);
        // TIRADA DE REVISTAS GUIADA: la inspección de la carpeta (con la portada del primer número leída por visión)
        // ya dio la cabecera, su ISSN COMPROBADO, la CDU, la editorial y el idioma (servicio-ingesta los aplica en
        // 1ter). Leerle a CADA número el código de barras o identificarlo por visión es pagar otra vez lo que ya se
        // sabe: la IA se gastó UNA vez, al inspeccionar. `fechaPorNombre`: la fecha o el nº del número salen de su
        // nombre (fechado, «3.pdf» = marzo si la guía dice que son meses, «57.pdf» = nº 57 si dice que son números).
        const perfilGuia = contexto.perfil || {};
        const nombreFich = path.basename(rutas[0]);
        const revistaGuiada = perfilGuia.tipo_probable === 'revista' && !!perfilGuia.cabecera && !!perfilGuia.issn;
        const numNombre = numeroDeNombre(nombreFich);
        const fechaPorNombre = parsearNombre(nombreFich).esFechada
            || (perfilGuia.numeracion === 'mes' && !!mesesDeNombre(nombreFich))
            // «1» … «12» sin calibrar con la portada puede ser un mes: no basta para ahorrarse la visión.
            || (perfilGuia.numeracion === 'numero' && numNombre != null && (perfilGuia.numeracion_verificada || numNombre > 12));
        // (Con ISBN propio o bloque CIP es un LIBRO que cayó en la carpeta, y sigue su camino de siempre.)
        if (esEscaneado && revistaGuiada && fechaPorNombre && !datosBase.isbn_propio && !datosBase.cip) {
            // Escaneo de una tirada guiada: sin visión por número. Título provisional = el nombre del fichero (1ter lo
            // compone con la cabecera: «L'Histoire nº 425 (julio-agosto 2016)»); fecha del nombre; ISSN de la guía.
            escaneadoGuiado = true;
            for (const r of renders) {
                activos.push({ tipo: r.etiqueta === 'portada' ? 'portada' : 'otra', origen: `pdf:${r.etiqueta}`, base64: r.buffer.toString('base64') });
            }
            const fn = parsearNombre(nombreFich);
            datosBase = {
                titulo: tituloDesdeNombre(nombreFich) || nombreFich.replace(/\.[^.]+$/, ''), tipo_recurso: 'revista', issn: perfilGuia.issn,
                paginas: datosBase.paginas, texto_legible: false,
                ...(fn.esFechada ? { año_edicion: fn.año_edicion, ...(fn.mes_publicacion != null ? { mes_publicacion: fn.mes_publicacion } : {}) } : {}),
                alertas_agente: [`PDF escaneado de una tirada GUIADA («${perfilGuia.cabecera}», ISSN ${perfilGuia.issn}): identificado por la guía y el nombre del fichero, sin visión IA por número.`],
            };
            tipo_recurso = 'revista';
            console.log(`[Orquestador] Escaneo de tirada guiada «${perfilGuia.cabecera}»: sin visión IA por número.`);
        } else if (esEscaneado) {
            // PDF cuyo TEXTO no es fiable (escaneo con/sin OCR: Adobe Scan / cámara / Lens). Se IDENTIFICA por
            // VISIÓN sobre las páginas rasterizadas (como un grupo de imágenes), pero SIGUE SIENDO UN FICHERO
            // DIGITAL que CONSERVAMOS: el formato queda 'pdf' (no 'papel') y el PDF se copia a la carpeta como
            // el fichero del documento (copiarArchivos). Su nombre suele ser la FECHA del escaneo ("Adobe Scan
            // Jun 29, 2024"), por eso aquí NO se aplica la heurística nombre-fechado→revista.
            //
            // ⚠ NO se EXPLOTA el PDF a decenas de JPG (antes: hasta PDF_EXPLOTAR_MAX páginas + formatos=['papel']).
            // Aquello PERDÍA el enlace al PDF y bloateaba la ficha con 60 imágenes — bug de PÉRDIDA DE DATOS al
            // ingerir/reprocesar. Ahora solo se guardan las páginas FRONTALES (≤6: 5 primeras + última) como
            // sidecars de vista previa; el PDF completo queda accesible como el fichero del documento.
            escaneadoSinTexto = true;
            // formatos queda ['pdf'] (fijado arriba) — es un PDF digital, no 'papel'.
            for (const r of renders) {
                activos.push({ tipo: r.etiqueta === 'portada' ? 'portada' : 'otra', origen: `pdf:${r.etiqueta}`, base64: r.buffer.toString('base64') });
            }
            const tecnicos = { paginas: datosBase.paginas, isbns_rol: datosBase.isbns_rol, cip: datosBase.cip };
            // El ISBN que trae el NOMBRE del fichero («9780321179142 - Sanders, Bill - Reality….pdf») es del
            // fichero, no una pista: la visión no lo puede pisar (abajo `datosBase` se sustituye por lo que vio).
            // Antes solo contaba el de contexto.isbn: el 26-nov un escaneo con ese nombre salió «Learning Flash
            // Media Server 3» (título leído por visión → ISBN 0596515901 por búsqueda de título).
            const isbnNombre = isbnDelNombreFichero(nombreFich, datosBase.isbn_propio);
            const isbnForm = (contexto.isbn ? validarISBN(contexto.isbn) : null) || isbnNombre;
            let local = null;
            if (isbnForm) local = await buscarEnFicheroLocal({ isbns: [isbnForm] }).catch(() => null);
            if (isbnForm && local && local.titulo) {
                // FAST-PATH: ISBN conocido y en el Fichero local → sin visión IA.
                datosBase = { isbn: isbnForm, isbn_propio: isbnForm, isbn_candidatos: variantesISBN(isbnForm),
                    titulo: local.titulo, tipo_recurso: 'libro', paginas: tecnicos.paginas, texto_legible: false,
                    alertas_agente: [`PDF escaneado: ISBN ${isbnForm} hallado en el Fichero local → identificado sin visión IA.`] };
                isbnDelArchivo = true; tipo_recurso = 'libro';
                console.log(`[Orquestador] PDF escaneado con ISBN ${isbnForm} en Fichero: FAST-PATH (sin visión IA).`);
            } else {
                const imgs = renders.map(r => ({ data: r.buffer, mimeType: 'image/png' }));
                let visto = null;
                if (imgs.length) { try { visto = await analizarImagenesRecurso(imgs, null, { perfil: contexto.perfil }); } catch (e) { console.warn(`[PDF escaneado] visión falló: ${e.message}; OCR de reserva.`); } }
                if (visto && (visto.titulo || visto.isbn || visto.issn)) {
                    datosBase = { ...visto, paginas: tecnicos.paginas, texto_legible: false };
                    isbnDelArchivo = !!visto.isbn;
                    tipo_recurso = visto.tipo_recurso || tipo_recurso;
                    datosBase.alertas_agente = ['PDF con texto no fiable: identificado por VISIÓN sobre las páginas; se CONSERVA el PDF (digital) + páginas frontales como vista previa.'];
                    if (visto.isbn) datosBase.alertas_agente.push(`ISBN ${visto.isbn} leído de las páginas por VISIÓN IA (servidor); no se usó lector de código de barras dedicado.`);
                    if (isbnNombre) await imponerIsbnDelNombre(datosBase, isbnNombre, nombreFich, visto);
                    isbnDelArchivo = isbnDelArchivo || !!isbnNombre;
                } else {
                    // Reserva: OCR clásico sobre los renders.
                    const v = await ocrDesdeRenders(renders);
                    if (v && (v.titulo || v.isbn || v.issn)) { datosBase = fusionarOcr(datosBase, v); isbnDelArchivo = !!v.isbn; if (v.tipo_recurso) tipo_recurso = v.tipo_recurso; }
                    datosBase.alertas_agente = ['PDF escaneado, OCR de reserva (visión no concluyente): páginas como sidecars para revisión.'];
                    if (isbnNombre) { await imponerIsbnDelNombre(datosBase, isbnNombre, nombreFich, v); isbnDelArchivo = true; }
                }
                if (tecnicos.isbns_rol) datosBase.isbns_rol = tecnicos.isbns_rol;
                if (tecnicos.cip) datosBase.cip = tecnicos.cip;
            }
        } else {
            // PDF DIGITAL (con capa de texto): se conserva el PDF; sus páginas clave (portada + créditos +
            // contraportada) van como SIDECARS (preview/portada), no se explota en imágenes.
            for (const r of renders) {
                activos.push({ tipo: r.etiqueta === 'portada' ? 'portada' : 'otra', origen: `pdf:${r.etiqueta}`, base64: r.buffer.toString('base64') });
            }
            // La FECHA DEL NOMBRE es autoridad para el nº de revista ("Title YYYY-MM" / "Title Mes Año") —
            // el curador lo nombró con la fecha real del número; un nº mensual NO es un libro. (En
            // ESCANEADOS no se aplica: su nombre es la fecha del escaneo.)
            const fechaNombre = parsearNombre(path.basename(rutas[0]));
            // El nombre fechado marca «nº de revista» SOLO si NO hay señal FUERTE de libro. Un bloque CIP o
            // un ISBN PROPIO ⇒ LIBRO (regla de confianza de CLAUDE.md: CIP/ISBN propio mandan sobre todo),
            // aunque el nombre lleve una fecha: en un ripeo suele ser la etiqueta de RELEASE del grupo
            // («…Jan.2010.eBook-ELOHiM»), no un número mensual. Sin esta guarda, un libro con su ISBN en el
            // bloque CIP («Oxford.Extreme.Politics.Jan.2010…») se catalogaba como revista y PERDÍA su ISBN
            // (descartado a la espera de un ISSN inexistente), creando además una cabecera/colección falsa.
            // (Un preprint de arXiv tampoco es un número: su identificador propio manda, como el ISBN/CIP.)
            const señalFuerteLibro = !!datosBase.cip || !!datosBase.isbn_propio || !!datosBase.arxiv_id
                || (Array.isArray(datosBase.isbns_rol) && datosBase.isbns_rol.length > 0);
            if (fechaNombre.esFechada && !señalFuerteLibro) {
                datosBase.año_edicion = fechaNombre.año_edicion;
                if (fechaNombre.mes_publicacion != null) datosBase.mes_publicacion = fechaNombre.mes_publicacion;
                if (datosBase.isbn) datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                    `ISBN ${datosBase.isbn} descartado: nombre de revista fechado → el identificador es el ISSN.`];
                tipo_recurso = 'revista';
                delete datosBase.isbn;
                datosBase.isbn_candidatos = [];
            } else if (fechaNombre.esFechada) {
                // Nombre fechado PERO con CIP/ISBN propio → es un LIBRO: se CONSERVA el ISBN y NO se toma la
                // fecha del nombre como año/mes (es la fecha del release, no la de edición; la resolverán el
                // CIP/las APIs por el ISBN).
                datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                    `Fecha del nombre ignorada: hay bloque CIP/ISBN propio → es un LIBRO (la fecha del nombre es una etiqueta de release, no un nº de revista).`];
            }
        }

        // CÓDIGO DE BARRAS (recorte→visión): lee el EAN-13 de la cubierta cuando falta el identificador
        // PROPIO del tipo. Una REVISTA necesita su ISSN aunque el OCR le haya colado un ISBN espurio (las
        // revistas no llevan ISBN); un LIBRO necesita su ISBN. 977→ISSN/revista, 978/979→ISBN. Recortes a
        // alta resolución (la visión lee bien un recorte enfocado). No gasta visión si el id propio ya está.
        // En una tirada GUIADA (cabecera + ISSN comprobado en la guía) solo el intento LOCAL (zxing, gratis): la visión
        // gastaría una llamada por número para leer el ISSN que la guía ya trae.
        // (Un preprint de arXiv no lleva código de barras: su identificador ya está.)
        if (!datosBase.issn && !datosBase.arxiv_id && (!datosBase.isbn || tipo_recurso === 'revista')) {
            const bc = await leerCodigoBarrasPorVision(rutas[0], datosBase.paginas, renders, { soloLocal: revistaGuiada });
            if (bc) {
                if (bc.issn) datosBase.issn = bc.issn;
                if (bc.isbn) { datosBase.isbn = bc.isbn; isbnDelArchivo = true; }
                if (bc.mes_publicacion && datosBase.mes_publicacion == null) datosBase.mes_publicacion = bc.mes_publicacion;
                if (bc.esRevista && !bc.isbn) tipo_recurso = 'revista'; // un 977 = periódico (los libros llevan 978/979)
                datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                    `Código de barras (recorte→visión): ${bc.issn || bc.isbn}${bc.mes_publicacion ? ' · mes ' + bc.mes_publicacion : ''}.`];
                console.log(`[Barras] EAN-13 leído de la cubierta → ${bc.issn || bc.isbn}`);
            }
        }

    } else if (tipo === 'imagen') {
        // FAST-PATH por ISBN (código de barras leído en el MÓVIL → formulario): si ese ISBN está en el
        // Fichero local, NO se gasta VISIÓN IA — se identifica por ISBN (Fichero → APIs) y las fotos son
        // solo la portada/escaneo. Sin ISBN, o si no está en el Fichero, se cae a la visión de siempre.
        const isbnForm = contexto.isbn ? validarISBN(contexto.isbn) : null;
        let local = null;
        if (isbnForm) local = await buscarEnFicheroLocal({ isbns: [isbnForm] }).catch(() => null);
        if (isbnForm && local && local.titulo) {
            datosBase = {
                isbn: isbnForm, isbn_propio: isbnForm, isbn_candidatos: variantesISBN(isbnForm),
                titulo: local.titulo, tipo_recurso: 'libro',
                alertas_agente: [`ISBN ${isbnForm} (formulario/código de barras) hallado en el Fichero local → identificado sin visión IA.`],
            };
            console.log(`[Orquestador] Imagen con ISBN ${isbnForm} en Fichero: FAST-PATH (sin visión IA).`);
        } else {
            // TIER 3 · libro físico: visión multimodal sobre el grupo de imágenes.
            // Sin reprocesado local (sin sharp): se envían los bytes originales con su MIME real.
            // El redimensionado/orientación de fotos escaneadas se delega al front-end emisor.
            const imagenes = [];
            for (const r of rutas) {
                imagenes.push({ data: await fs.readFile(r), mimeType: mimeDeImagen(r) });
            }
            try {
                datosBase = await analizarImagenesRecurso(imagenes, null, { perfil: contexto.perfil });
            } catch (e) {
                // Sin texto ni metadatos, si la visión falla no hay forma de identificar el libro.
                throw new ErrorIdentificacion(`Visión IA falló sobre el grupo de imágenes: ${e.message}`);
            }
            if (datosBase.isbn) datosBase.alertas_agente = [...(datosBase.alertas_agente || []),
                `ISBN ${datosBase.isbn} leído de las imágenes por VISIÓN IA (servidor); el código de barras no se leyó en el móvil.`];
        }
        formatos = ['papel'];
        tipo_recurso = datosBase.tipo_recurso || 'libro';
        // CONSOLIDACIÓN (fase 2, unifica el escaneo con el PDF): la visión da su propio veredicto de tipo,
        // pero puede equivocarse (una monografía con ISSN de serie —Springer— leída como «revista»). Si dijo
        // REVISTA y hay un ISBN que el Fichero CORROBORA como un libro real (su título casa), es un LIBRO. Es
        // seguro: una revista de verdad no tiene un ISBN de libro cuyo título coincida con el suyo. Offline.
        if (tipo_recurso === 'revista' && !datosBase.esFechada && (datosBase.isbn_candidatos || []).length) {
            const refTitulo = datosBase.titulo || path.basename(rutas[0]).replace(/\.[^.]+$/, '');
            const isbnOk = await corroborarISBNporTitulo({ candidatos: datosBase.isbn_candidatos, titulo: refTitulo });
            if (isbnOk) {
                tipo_recurso = 'libro';
                datosBase.isbn_propio = datosBase.isbn_propio || isbnOk;
                if (!datosBase.isbn) datosBase.isbn = isbnOk;
                datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `Reclasificado a LIBRO: ISBN ${isbnOk} corroborado por título en el Fichero.`];
            }
        }
        // Cada imagen aportada es un activo local; la primera se marca como portada.
        rutas.forEach((r, i) => activos.push({
            tipo: i === 0 ? 'portada' : 'otra',
            origen: 'escaneo',
            rutaOrigen: r
        }));

    } else if (tipo === 'comic') {
        // CÓMIC (.cbz/.cbr/.cb7): portada (CBZ→adm-zip, CBR/CB7→bsdtar) + clasificación serie/álbum. naturaleza:'comic'.
        datosBase = await extraerMetadatosComic(rutas[0]);
        formatos = datosBase.formatos;
        // Diagnóstico (titular: visible en modo simple): ¿se extrajo la PORTADA del comprimido al ingerir?
        console.log(`  📕 Cómic «${path.basename(rutas[0])}»: ${datosBase.paginas || 0} pág · portada ${datosBase.cubierta_base64 ? 'extraída ✓' : 'NO ✗'} · ${datosBase.muestra_paginas?.length || 0} de muestra${(datosBase.alertas_agente || []).length ? ' · ' + datosBase.alertas_agente.join('; ') : ''}`);
        // VISIÓN sobre las páginas de muestra (5 primeras + última, como un PDF): busca el código de barras /
        // ISBN / ISSN impreso. El ISBN es el PIVOTE para identificar el cómic por Fichero/APIs. Una sola
        // llamada; se omite si el nombre ya trajo un ISBN propio (coste mínimo).
        if (datosBase.muestra_paginas?.length && !datosBase.isbn_propio) {
            try {
                const id = await leerIdentificadorDeImagenes(datosBase.muestra_paginas);
                if (id?.isbn) {
                    datosBase.isbn = id.isbn; datosBase.isbn_propio = id.isbn;
                    datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(id.isbn)])];
                    datosBase.alertas_agente.push(`ISBN leído de las páginas (visión): ${id.isbn}.`);
                    console.log(`[Cómic] ISBN de las páginas → ${id.isbn}`);
                }
                if (id?.issn) {
                    datosBase.issn = id.issn;
                    if (id.mes_publicacion && !datosBase.mes_publicacion) datosBase.mes_publicacion = id.mes_publicacion;
                    datosBase.alertas_agente.push(`ISSN leído de las páginas (visión): ${id.issn}.`);
                    console.log(`[Cómic] ISSN de las páginas → ${id.issn}`);
                }
                // Aprovecha la MISMA llamada: título/autores/editorial/año/nº + todos los ISBN/ISSN vistos.
                fusionarExtrasVision(datosBase, id);
            } catch (e) {
                datosBase.alertas_agente.push(`Lectura de identificador por visión falló: ${e.message}`);
            }
        }
        const clasif = clasificarTipo({ ...interpretarIdentificadores({
            esComic: true,
            comicSerie: datosBase.comic_serie,
            esFechada: !!datosBase.esFechada,
            isbnPropio: datosBase.isbn_propio || null,
            isbnCandidatos: datosBase.isbn_candidatos,
            issnBarras977: datosBase.issn,           // el ISSN del cómic viene del barras 977 ⇒ cómic-revista
            titulo: datosBase.titulo,
        }).senales, ...hintPerfil });
        tipo_recurso = clasif.tipo_recurso;          // revista (nº de serie / ISSN) | libro (álbum/novela gráfica)
        datosBase.naturaleza = clasif.naturaleza;    // 'comic'
        // Un cómic-LIBRO (álbum/novela gráfica suelto) NO es una obra multivolumen: obra_titulo se fijó
        // SOLO para agrupar una SERIE-revista por cabecera. Si quedó como libro (p. ej. trae ISBN), se
        // descarta — si no, motor-catalogo lo enruta al árbol de obras y, SIN volumen_numero, los
        // ejemplares colisionan todos en obras/<serie>/vol-x. Como libro, cada ejemplar es su propio doc.
        if (tipo_recurso === 'libro') delete datosBase.obra_titulo;
        delete datosBase.muestra_paginas;            // páginas de muestra: solo para la visión, no se persisten

    } else if (tipo === 'djvu') {
        // DjVu (normalmente un LIBRO escaneado): metadatos del nombre + rasterizado de páginas de muestra
        // (ddjvu→pdftoppm) → VISIÓN para código de barras / ISBN / ISSN, igual que un cómic o un PDF.
        datosBase = metadatosDesdeNombre(rutas[0]);
        datosBase.formatos = ['djvu'];
        formatos = ['djvu'];
        datosBase.alertas_agente = datosBase.alertas_agente || [];
        if (datosBase.isbn) datosBase.isbn_propio = datosBase.isbn; // el nombre ERA un ISBN (señal fuerte)
        try {
            const { paginas, cubierta_base64, muestra } = await paginasMuestraDjvu(rutas[0]);
            if (paginas) datosBase.paginas = paginas;
            if (cubierta_base64) datosBase.cubierta_base64 = cubierta_base64;
            if (muestra?.length) datosBase.muestra_paginas = muestra;
            else datosBase.alertas_agente.push('DjVu: no se pudieron rasterizar páginas para la visión.');
        } catch (e) {
            datosBase.alertas_agente.push(`DjVu: rasterizado de páginas falló (${e.message}).`);
        }
        if (datosBase.muestra_paginas?.length && !datosBase.isbn_propio) {
            try {
                const id = await leerIdentificadorDeImagenes(datosBase.muestra_paginas);
                if (id?.isbn) {
                    datosBase.isbn = id.isbn; datosBase.isbn_propio = id.isbn;
                    datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(id.isbn)])];
                    datosBase.alertas_agente.push(`ISBN leído de las páginas (visión): ${id.isbn}.`);
                    console.log(`[DjVu] ISBN de las páginas → ${id.isbn}`);
                }
                if (id?.issn) {
                    datosBase.issn = id.issn;
                    if (id.mes_publicacion && !datosBase.mes_publicacion) datosBase.mes_publicacion = id.mes_publicacion;
                    datosBase.alertas_agente.push(`ISSN leído de las páginas (visión): ${id.issn}.`);
                    console.log(`[DjVu] ISSN de las páginas → ${id.issn}`);
                }
                // Aprovecha la MISMA llamada: título/autores/editorial/año/idioma + todos los ISBN/ISSN vistos.
                fusionarExtrasVision(datosBase, id);
            } catch (e) {
                datosBase.alertas_agente.push(`Lectura de identificador por visión falló: ${e.message}`);
            }
        }
        const clasif = clasificarTipo({ ...interpretarIdentificadores({
            isbnPropio: datosBase.isbn_propio || null,
            isbnCandidatos: datosBase.isbn_candidatos,
            issnBarras977: datosBase.issn,                // un 977-ISSN escaneado ⇒ revista
            pareceSerieLibros: pareceSerieLibros(datosBase.titulo),
            editorialLibro: esEditorialDeLibros(path.basename(rutas[0])) || esEditorialDeLibros(datosBase.coleccion_nombre),
            pareceRevista: pareceRevista(datosBase.titulo || ''),
            titulo: datosBase.titulo,
        }).senales, ...hintPerfil });
        tipo_recurso = clasif.tipo_recurso;               // libro (por defecto) | revista (ISSN / título de revista)
        delete datosBase.muestra_paginas;                 // solo para la visión, no se persiste

    } else if (tipo === 'mobi') {
        // MOBI / AZW / AZW3 (Kindle/Mobipocket): lector propio en JS puro (EXTH → título/autor/editorial/
        // ISBN + portada embebida). El EXTH del fichero MANDA sobre el nombre (más fiable) y el ISBN sirve
        // de PIVOTE barato para el enriquecimiento (minimiza IA). DRM ⇒ no legible → Cuarentena/drm (se busca y
        // sube allí una copia sin DRM; nunca se borra).
        const ext = path.extname(rutas[0]).toLowerCase();
        let mobi;
        try { mobi = await leerMobi(rutas[0]); }
        catch (e) { mobi = { drm: false, error: e.message }; }   // error de E/S → seguir por nombre
        if (mobi.drm) throw new ErrorDrm(`Fichero con DRM (${ext}): no se puede leer su contenido sin la clave del dispositivo; hace falta una copia sin DRM.`);

        datosBase = metadatosDesdeNombre(rutas[0]);              // respaldo por nombre
        if (mobi.titulo && !esTituloArtefacto(mobi.titulo)) datosBase.titulo = mobi.titulo;
        if (mobi.autores?.length) datosBase.autores = mobi.autores;
        if (mobi.editorial) datosBase.editorial = mobi.editorial;
        if (mobi.isbn) {
            const v = validarISBN(mobi.isbn);
            if (v) { datosBase.isbn = v; datosBase.isbn_propio = v; datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(v)])]; }
        }
        if (mobi.portada?.buf) datosBase.cubierta_base64 = mobi.portada.buf.toString('base64'); // la mide resolverPortada
        datosBase.alertas_agente = [`Formato ${ext}: leído con el lector MOBI${mobi.isbn ? ` · ISBN ${mobi.isbn}` : ''}${mobi.portada ? ' · portada embebida' : ''}${mobi.error ? ` · (${mobi.error}, se cataloga por nombre)` : ''}.`];
        // LA PÁGINA DE CRÉDITOS MANDA también en MOBI/AZW3 (27-dic; antes solo el EXTH): al principio o al FINAL del
        // libro (Hachette/Hyperion la ponen detrás). Misma elección que el EPUB/PDF (utils/isbn-formato.js): la
        // edición electrónica en Kindle, o la electrónica sin más… Medido: el AZW3 de «1453» (Crowley) sin ISBN en el
        // EXTH tomó por título el de otra edición, y sus créditos daban el «eBook Edition ISBN» del EPUB hermano.
        const textoMobi = mobi.error ? '' : await textoCreditosMobi(rutas[0]);
        if (textoMobi) {
            const creditos = isbnsDeCreditos(textoMobi);
            if (creditos.length) {
                const roles = rolesDeCreditos(creditos).filter((r) => !(datosBase.isbns_rol || []).some((x) => validarISBN(x.isbn) === r.isbn));
                if (roles.length) datosBase.isbns_rol = [...(datosBase.isbns_rol || []), ...roles];
                const eleccion = elegirIsbnDeCreditos(creditos, 'mobi', datosBase.isbn);
                if (eleccion) {
                    const antes = datosBase.isbn;
                    datosBase.isbn = eleccion.isbn;
                    datosBase.isbn_propio = eleccion.isbn;
                    datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(eleccion.isbn)])];
                    datosBase.alertas_agente.push(`ISBN ${eleccion.isbn} ${antes ? `(en vez de ${antes}, el del EXTH) ` : ''}porque ${eleccion.motivo}.`);
                }
            }
        }
        // IDIOMA: el del EXTH 524; si no lo trae, el del texto (antes caía al «es» por defecto: el AZW3 inglés de
        // «1453» quedó en español y la regla de misma edición lo separó del EPUB por «idioma distinto»).
        const idiomaMobi = mobi.idioma || (textoMobi ? idiomaDeTexto(textoMobi) : null);
        if (idiomaMobi && !datosBase.idioma) datosBase.idioma = idiomaMobi;
        // TÍTULO/IDIOMA ORIGINAL de una traducción, de esos mismos créditos (como el EPUB/PDF; la campaña
        // «Título e idioma original» también lee ya MOBI/AZW3).
        if (textoMobi) await rellenarOriginalesDesdeFichero(datosBase, rutas[0]);
        formatos = [FORMATO_POR_EXT[ext] || 'mobi'];
        tipo_recurso = 'libro';

    } else if (tipo === 'chm') {
        // CHM (HTML compilado: manuales/libros técnicos): lector propio con libchm-bin (extract_chmLib →
        // título/ISBN/ISSN/portada del HTML+imágenes, sin IA). El título del CHM y su ISBN son el PIVOTE
        // barato para el enriquecimiento. Si falta libchm-bin o el CHM está corrupto → catalogación por nombre.
        let chm;
        try { chm = await leerChm(rutas[0]); }
        catch (e) { chm = { error: e.message }; }        // sin libchm-bin / corrupto → seguir por nombre
        datosBase = metadatosDesdeNombre(rutas[0]);       // respaldo por nombre
        if (chm.titulo && !esTituloArtefacto(chm.titulo)) datosBase.titulo = chm.titulo;
        // La ficha del PROPIO libro (cabecera de Safari: «By … Publisher: … Print ISBN-13: … Pages: …»): manda sobre el
        // nombre del fichero, como el EXTH de un MOBI. «Foster - Nanotechnology - Science, Innovation and
        // Opportunity.chm» dio por autores «Nanotechnology» y «Science, Innovation and Opportunity».
        if (chm.autores?.length) datosBase.autores = chm.autores;
        if (chm.editorial) datosBase.editorial = chm.editorial;
        if (chm.anio && !datosBase.año_edicion) datosBase.año_edicion = chm.anio;
        if (chm.paginas && !datosBase.paginas) datosBase.paginas = chm.paginas;
        if (chm.isbn_propio) {
            // Su ISBN es el del libro (no una pista del cuerpo): pivote fiable, como el del CIP de un PDF.
            datosBase.isbn = chm.isbn_propio;
            datosBase.isbn_propio = chm.isbn_propio;
            isbnDelArchivo = true;
        }
        if ((chm.isbn_candidatos || []).length) {
            // El ISBN del CUERPO del CHM es PISTA (podría ser de un libro citado): entra como candidato para el
            // enriquecimiento (el Fichero/APIs lo corroboran), y se usa como pivote provisional si no hay otro.
            const cands = [...new Set([...(chm.isbn_candidatos || []).flatMap(variantesISBN)])];
            datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...cands])];
            if (chm.isbn && !datosBase.isbn) datosBase.isbn = validarISBN(chm.isbn) || null;
        }
        if (chm.issn && !datosBase.issn) datosBase.issn = validarISSN(chm.issn) || datosBase.issn;
        if (chm.portada?.buf) datosBase.cubierta_base64 = chm.portada.buf.toString('base64'); // la mide resolverPortada
        datosBase.alertas_agente = [`Formato chm: leído con libchm-bin${chm.titulo ? ` · título "${chm.titulo}"` : ''}${chm.isbn_propio ? ` · ISBN ${chm.isbn_propio} (del propio libro)` : chm.isbn ? ` · ISBN ${chm.isbn} (del cuerpo, pista)` : ''}${chm.portada ? ` · portada (${chm.portada_origen})` : ''}${chm.error ? ` · (${chm.error}, catalogado por nombre)` : ''}.`];
        formatos = ['chm'];
        tipo_recurso = 'libro';

    } else if (tipo === 'word') {
        // WORD (.docx/.doc): lector propio SIN dependencias nuevas (.docx = ZIP OOXML → adm-zip + cheerio).
        // `docProps/core.xml` da TÍTULO/AUTOR/IDIOMA de verdad: identificación GRATIS y sin IA (la fuente más
        // barata, como el ID3 de un audiolibro) → manda sobre el nombre de fichero. El ISBN del CUERPO es solo
        // PISTA (podría ser de un libro citado): entra como candidato y lo corrobora el Fichero/APIs.
        // Un .doc sin antiword/catdoc, o un fichero corrupto → catalogación por nombre (nunca se pierde).
        const w = await leerWord(rutas[0]);
        datosBase = metadatosDesdeNombre(rutas[0]);              // respaldo por nombre
        if (w.titulo && !esTituloArtefacto(w.titulo)) datosBase.titulo = w.titulo;
        if (w.autor && !(datosBase.autores || []).length) datosBase.autores = [w.autor];
        if (w.idioma && !datosBase.idioma) datosBase.idioma = String(w.idioma).slice(0, 2).toLowerCase();
        if (w.descripcion && !datosBase.sinopsis) datosBase.sinopsis = w.descripcion;
        const isbnsW = [...extraerISBNs(w.texto || '', { enTexto: true }), ...extraerISBNs(path.basename(rutas[0]))];
        if (isbnsW.length) {
            datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...isbnsW.flatMap(variantesISBN)])];
            if (!datosBase.isbn) datosBase.isbn = validarISBN(isbnsW[0]) || null;
        }
        datosBase.alertas_agente = [`Formato ${w.formato}: ${w.sinHerramienta
            ? 'sin antiword/catdoc → catalogado por nombre (instálalos para previsualizar .doc)'
            : `leído${w.titulo ? ` · título "${w.titulo}"` : ''}${w.autor ? ` · autor "${w.autor}"` : ''}${w.texto ? ` · ${w.texto.length} car.` : ''}`}${w.error ? ` · (${w.error})` : ''}.`];
        formatos = [w.formato];
        tipo_recurso = 'libro';

    } else if (tipo === 'otro-formato') {
        // Puerta abierta: formato conocido sin lector propio aún (djvu/zip/rar; los cómics .cbz/.cbr/.cb7 tienen su rama).
        datosBase = metadatosDesdeNombre(rutas[0]);
        datosBase.alertas_agente = [`Formato "${path.extname(rutas[0])}" sin lector de contenido: catalogado por nombre + APIs.`];
        formatos = [FORMATO_POR_EXT[path.extname(rutas[0]).toLowerCase()]];
        tipo_recurso = 'libro';

    } else {
        throw new ErrorIdentificacion(`Tipo de archivo no soportado: ${path.basename(rutas[0])}`);
    }

    // OVERRIDE manual (sidecar .meta.json): el usuario FUERZA campos para corregir una identificación
    // errónea. Se aplica ANTES de enriquecer: sus valores guían/bloquean el enriquecimiento (un ISBN
    // correcto pasa a ser el pivote; sin_apis evita que las APIs vuelvan a confundirlo).
    let sinApis = false, forzarNuevo = false;
    const override = await leerOverride(rutas[0]);
    if (override) {
        ({ sinApis, forzarNuevo } = aplicarOverride(datosBase, override));
        if (override.tipo_recurso) tipo_recurso = override.tipo_recurso;
        console.log(`[Orquestador] Override manual aplicado a ${path.basename(rutas[0])}${sinApis ? ' (sin APIs)' : ''}${forzarNuevo ? ' (forzar nuevo)' : ''}.`);
    }

    // PATRÓN DE NOMBRES: aplica al documento los campos YA extraídos del nombre (contexto._camposPatron, sacados
    // al principio). El ISBN ya se adelantó a contexto.isbn (fast-path sin visión). Aquí: título/autor solo
    // RELLENAN (no pisan un título ya resuelto por el ISBN vía Fichero/metadatos nativos, mejor que un nombre de
    // fichero); editorial/año/colección/nº se fijan como autoridad del usuario para la colección. Ya VALIDADO.
    if (contexto._camposPatron) {
        const c = contexto._camposPatron;
        const aplicados = [];
        if (c.titulo && (!datosBase.titulo || esTituloArtefacto(datosBase.titulo))) { datosBase.titulo = c.titulo; if (c.subtitulo) datosBase.subtitulo = c.subtitulo; aplicados.push('título'); }
        if (c.autores && c.autores.length && !(datosBase.autores || []).length) { datosBase.autores = c.autores; aplicados.push('autor'); }
        if (c['año_edicion'] && !datosBase['año_edicion']) { datosBase['año_edicion'] = c['año_edicion']; aplicados.push('año'); }
        if (c.mes_publicacion && !datosBase.mes_publicacion) { datosBase.mes_publicacion = c.mes_publicacion; aplicados.push('mes'); }
        if (c.editorial) { datosBase.editorial = c.editorial; aplicados.push('editorial'); }
        if (c.coleccion_nombre) { datosBase.coleccion_nombre = c.coleccion_nombre; aplicados.push('colección'); }
        if (c.coleccion_numero) { datosBase.coleccion_numero = c.coleccion_numero; aplicados.push('nº colección'); }
        if (aplicados.length) datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `Patrón de nombres de la carpeta aplicó: ${aplicados.join(', ')}.`];
    }

    // METADATOS DEL .opf (Calibre) hermano del fichero: catalogación FIABLE hecha por una persona. Se aplica
    // como el patrón: título/autores/contribuciones RELLENAN huecos (manda lo extraído del propio fichero);
    // editorial/colección/idioma/sinopsis/materias como autoridad del .opf (rellenan si faltan); y el ISBN del
    // .opf, que es el registro de ESTE fichero, se toma como `isbn_propio` (pivote Fichero/APIs SIN IA) salvo
    // que el usuario haya marcado sin_isbn. La PORTADA referenciada ya viajó como contexto.portadaLocal.
    if (contexto.opfMeta) {
        const o = contexto.opfMeta;
        const aplic = [];
        if (o.titulo && (!datosBase.titulo || esTituloArtefacto(datosBase.titulo))) { datosBase.titulo = o.titulo; aplic.push('título'); }
        if (o.autores && o.autores.length && !(datosBase.autores || []).length) { datosBase.autores = o.autores; aplic.push('autores'); }
        if (o.contribuciones && o.contribuciones.length && !(datosBase.contribuciones || []).length) { datosBase.contribuciones = o.contribuciones; aplic.push('contribuciones'); }
        if (o.editorial && !datosBase.editorial) { datosBase.editorial = o.editorial; aplic.push('editorial'); }
        if (o.serie_nombre && !datosBase.coleccion_nombre) { datosBase.coleccion_nombre = o.serie_nombre; if (o.serie_indice) datosBase.coleccion_numero = o.serie_indice; aplic.push('colección'); }
        if (o.idioma && !datosBase.idioma) { datosBase.idioma = o.idioma; aplic.push('idioma'); }
        if (o.año_edicion && !datosBase['año_edicion']) { datosBase['año_edicion'] = o.año_edicion; aplic.push('año'); }
        if (o.sinopsis && !datosBase.sinopsis) { datosBase.sinopsis = o.sinopsis; aplic.push('sinopsis'); }
        if (o.materias && o.materias.length && !(datosBase.palabras_clave || []).length) { datosBase.palabras_clave = o.materias; aplic.push('materias'); }
        if (o.isbn && !datosBase._isbnBloqueado) {
            const v = validarISBN(o.isbn);
            if (v) {
                if (!datosBase.isbn) datosBase.isbn = v;
                datosBase.isbn_propio = datosBase.isbn_propio || v;
                datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(v)])];
                aplic.push('ISBN');
            }
        }
        if (aplic.length) datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `Metadatos del .opf (Calibre) aplicaron: ${aplic.join(', ')}.`];
    }

    // ISBN provisto por el usuario (formulario del Inbox): AUTORIDAD (como un override.isbn) → la
    // identificación es directa y barata, y cuenta como señal fuerte de LIBRO (isbn_propio).
    if (contexto.isbn) {
        const v = validarISBN(contexto.isbn);
        if (v) {
            datosBase.isbn = v; datosBase.isbn_propio = v;
            datosBase.isbn_candidatos = [...new Set([...(datosBase.isbn_candidatos || []), ...variantesISBN(v)])];
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []), contexto.isbn_origen === 'movil'
                ? `ISBN ${v} leído del CÓDIGO DE BARRAS en el móvil (cliente, antes de subir).`
                : contexto.isbn_origen === 'patron'
                    ? `ISBN ${v} extraído del NOMBRE por el patrón de la carpeta (→ identificación por Fichero, sin visión IA).`
                    : `ISBN ${v} aportado en el formulario de la subida.`];
            console.log(`[Orquestador] ISBN del formulario aplicado a ${path.basename(rutas[0])}: ${v}.`);
        }
    }

    // Editorial / ISSN / CDU aportados en el formulario del Inbox: AUTORIDAD del usuario (para catalogar una
    // serie larga sin re-teclear). Se aplican SOBRE lo extraído del fichero (el repackager tipo ePubLibre no
    // vale) y el enriquecimiento conservador ya no los pisa (rellena huecos alrededor). CDU fijada = no gasta IA.
    if (contexto.editorial) {
        datosBase.editorial = String(contexto.editorial).trim();
        datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `Editorial «${datosBase.editorial}» aportada en el formulario de la subida.`];
    }
    if (contexto.issn) {
        const vs = validarISSN(contexto.issn);
        if (vs) { datosBase.issn = vs; datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `ISSN ${vs} aportado en el formulario de la subida.`]; }
    }
    if (contexto.cdu) {
        datosBase.cdu = String(contexto.cdu).trim();
        datosBase.cdu_fuente = 'manual';   // la has puesto tú: manda sobre todo (prioridad-cdu.js)
        datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `CDU ${datosBase.cdu} fijada en el formulario de la subida.`];
    }

    // ISBN EN EL NOMBRE DE LA CARPETA (o de una anidada): si el fichero no trajo un ISBN propio y una carpeta del
    // camino lleva una secuencia que ES un ISBN válido, se toma como CANDIDATO y se VALIDA contra el documento
    // (aparece en su contenido, o resuelve en el Fichero a un título que casa). Si corrobora → ISBN propio
    // (identificación por Fichero/APIs sin IA); si no, se ignora y sigue el procedimiento habitual. Va DESPUÉS de
    // override/patrón/formulario (esas fuentes mandan) y ANTES del enriquecimiento (para que el ISBN pivote).
    await corroborarISBNdeCarpeta(datosBase, rutas[0]);

    // POLÍTICA POR Nº DE PÁGINAS (solo PDF), tras identificar (ISBN/ISSN/visión) para no pisar una identidad
    // fuerte: un ESCANEO fino (< umbral) → libro de 'papel' (el PDF se conserva igual); un PDF LEGIBLE y corto
    // SIN ISBN/CIP propio → 'articulo' (si trae DOI) o 'capitulo' (fragmento). ≥ umbral: sin cambios (manda
    // el discriminador: libro/revista por ISBN/ISSN). Ver `clasificarPorPaginas` (discriminador.js).
    if (tipo === 'pdf') {
        const pol = clasificarPorPaginas({
            paginas: datosBase.paginas,
            escaneado: escaneadoSinTexto,
            tipoActual: tipo_recurso,
            doi: datosBase.doi,
            idFuerte: !!(datosBase.isbn_propio || datosBase.cip),
            // Lo que sostiene una REVISTA corta: su ISSN, o la cabecera que fija la guía de su carpeta.
            periodicoFuerte: !!(datosBase.issn || contexto.perfil?.cabecera || contexto.perfil?.issn),
            soportePapel: contexto.soporte === 'papel',
        });
        if (pol.tipo_recurso) {
            tipo_recurso = pol.tipo_recurso;
            datosBase.tipo_recurso = tipo_recurso;   // que ningún parecer previo (visión) lo contradiga después
            // Un artículo no es un número: fuera la clave de número que dio el nombre fechado.
            if (tipo_recurso !== 'revista') delete datosBase.clave_numero;
        }
        if (pol.formato) formatos = [pol.formato];
        if (pol.alerta) {
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []), pol.alerta];
            console.log(`[Orquestador] Política por páginas: ${pol.alerta}`);
        }
    }

    // Tipo (libro/revista) forzado en el formulario del Inbox: autoridad del usuario, gana sobre la política por
    // páginas y sobre la deducción por identificadores (p. ej. forzar 'revista' en un fascículo sin ISSN legible).
    if (contexto.tipo_recurso && ['libro', 'revista'].includes(contexto.tipo_recurso)) {
        if (tipo_recurso !== contexto.tipo_recurso) datosBase.alertas_agente = [...(datosBase.alertas_agente || []), `Tipo forzado a «${contexto.tipo_recurso}» en el formulario de la subida.`];
        tipo_recurso = contexto.tipo_recurso;
    }

    // ISBN DE OTRO LIBRO en los metadatos del EPUB/MOBI (14-oct; utils/isbn-ajeno.js). El ISBN del OPF/EXTH se daba
    // por bueno sin mirar el título, y un fichero maquetado con el ISBN de otro libro heredaba todo lo de ese otro
    // libro: «La conjura de los necios» con el de «Las cartas de Groucho» → CDU 929 y sus materias. Si la autoridad
    // de ese ISBN es un título CLARAMENTE distinto del que declara el propio fichero, Y de otro autor (si no, es una
    // traducción u otra edición del mismo libro: «Hija de la fortuna» / «Daughter of Fortune»), el ISBN no se adopta (queda en
    // isbns_descartados) y el libro sigue como uno sin ISBN (la edición se busca por título y autor). Solo con el
    // título de los metadatos del mismo fichero: en un PDF el «título» puede ser basura («Microsoft Word - doc1»).
    if (['epub', 'mobi'].includes(tipo) && datosBase.isbn && datosBase.titulo && !esTituloArtefacto(datosBase.titulo)) {
        const otro = await isbnDeOtroLibro(datosBase.isbn, datosBase.titulo, datosBase.autores || [], datosBase.idioma || null).catch(() => null);
        if (otro) {
            const aviso = `El ISBN ${datosBase.isbn} de los metadatos del fichero es de «${otro.titulo}», otro libro: no se adopta (queda en isbns_descartados).`;
            console.log(`[Orquestador] ⚠️ ${aviso}`);
            datosBase.alertas_agente = [...(datosBase.alertas_agente || []), aviso];
            datosBase.isbns_descartados = [datosBase.isbn];
            delete datosBase.isbn;
            delete datosBase.isbn_propio;
        }
    }

    // TIER 2–4 · enriquecimiento conservador (APIs + IA solo para huecos)
    const documento = await enriquecerMetadatos(datosBase, {
        tipo_recurso,
        formatos,
        ubicacion: contexto.ubicacion,
        coleccion: contexto.coleccion,   // drop por carpeta: colección autoritativa
        obra: contexto.obra,             // tomo de obra multivolumen (titulo, numero, titulo_volumen)
        sinApis,                         // override sin_apis: no consultar APIs/IA
        // Perfil de la GUÍA de la carpeta (heredado): en una tirada de revistas dice que la CDU, la cabecera y su ISSN
        // ya se saben (no se deducen por número) y el idioma (antes que suponer «es»). Sin pasarlo, el enriquecimiento
        // no lo veía y deducía por su cuenta lo que la guía ya traía (medido en la prueba del 15-sep).
        perfil: contexto.perfil,
        idioma_probable: contexto.idioma_probable,
    });

    // Portada de calidad (las imágenes escaneadas ya son su propia portada; no se tocan).
    // Mide la cubierta embebida y las remotas, descarta las degeneradas (1x1 de OpenLibrary)
    // y, si ninguna llega al ancho objetivo y es un PDF, rasteriza páginas clave con poppler.
    if (tipo !== 'imagen' && !activos.some(a => a.tipo === 'portada')) {
        // Portada pre-extraída (covers/ del drop por carpeta): otra candidata que compite por tamaño.
        let preextraidaBase64 = null;
        if (contexto.portadaLocal) {
            try { preextraidaBase64 = (await fs.readFile(contexto.portadaLocal)).toString('base64'); } catch { /* ilegible: se ignora */ }
        }
        const { portada, extras } = await resolverPortada({
            tipo,
            rutas,
            numPaginas: datosBase.paginas || 2,
            embebidaBase64: datosBase.cubierta_base64 || datosBase.imagen_adicional || null,
            preextraidaBase64,
            remotos: Array.isArray(documento._portadas_remotas) ? documento._portadas_remotas : [],
        });
        if (portada) activos.push({ tipo: 'portada', origen: portada.origen, base64: portada.base64 });
        for (const ex of extras) activos.push({ tipo: 'otra', origen: ex.origen, base64: ex.base64 });
    }

    // PDF + candidata externa de portada (covers/ o fichero suelto): algunos digitalizadores
    // extraen la cubierta a un fichero aparte, así que la página 1 del PDF que rasterizamos es en
    // realidad la primera página de TEXTO, no la cubierta. Solo cuando HAY candidata externa lo
    // evaluamos: si la página 1 parece texto, la candidata ES la cubierta; si no, gana la más
    // ancha ("widest wins" también para PDF). El raster desplazado queda como sidecar.
    if (tipo === 'pdf' && contexto.portadaLocal) {
        try {
            const candBuf = await fs.readFile(contexto.portadaLocal);
            const candM = medirImagen(candBuf);
            if (candM && candM.width >= PORTADA_ANCHO_MINIMO) {
                const idx = activos.findIndex(a => a.tipo === 'portada');
                const rasterM = idx >= 0 ? medirImagen(Buffer.from(activos[idx].base64, 'base64')) : null;
                const texto1 = await textoPagina(rutas[0], 1);
                const pag1EsTexto = texto1.replace(/\s/g, '').length > PAG1_TEXTO_UMBRAL;
                const usarCandidata = !rasterM || pag1EsTexto || candM.width > rasterM.width;
                if (usarCandidata) {
                    if (idx >= 0) activos[idx].tipo = 'otra'; // el raster de la pág.1 pasa a sidecar
                    activos.unshift({ tipo: 'portada', origen: 'covers', base64: candBuf.toString('base64') });
                    documento.alertas_agente.push(pag1EsTexto
                        ? 'Portada tomada del fichero externo (la página 1 del PDF es texto, no cubierta).'
                        : 'Portada tomada del fichero externo (mayor resolución que la página 1).');
                }
            }
        } catch { /* candidata ilegible: se conserva la portada rasterizada */ }
    }
    delete documento._portadas_remotas;

    // Regla conservadora: un PDF escaneado sin ISBN propio no puede darse por verificado;
    // cualquier coincidencia de API es una conjetura a partir de un título débil. (No aplica al escaneo de una tirada
    // GUIADA: su identidad —cabecera e ISSN comprobado— la da la guía, no una conjetura sobre el título.)
    if (escaneadoSinTexto && !isbnDelArchivo && !escaneadoGuiado) {
        documento.estado_verificacion = 'pendiente';
        documento.alertas_agente.push("Identificación NO verificada (PDF escaneado, sin OCR): requiere revisión humana.");
    }

    // Sin título: pero un ISBN/ISSN válido ES un identificador fuerte. No se descarta a Cuarentena
    // solo porque las APIs no resolvieran el título ahora (caídas, o ISBN no indexado en las libres):
    // se cataloga como PENDIENTE con el identificador de título provisional, y el Conformador
    // (re-enriquecer-degradados) recuperará el título real buscando por ISBN cuando se pueda.
    // Solo va a Cuarentena lo que NO tiene ni título ni identificador (irreconocible de verdad).
    if (!documento.titulo || !String(documento.titulo).trim()) {
        const identificador = documento.isbn || documento.issn;
        // ÚLTIMO RECURSO antes de Cuarentena: el NOMBRE DE FICHERO, des-puntuado, como título provisional.
        // Un release con puntos («McGraw.Hill,.Calculus.Demystified.(2003)») no es título AS-IS —por eso el
        // parser lo dejó vacío— pero quitados los puntos SÍ lo es. Sin esto, un libro perfectamente legible
        // sin ISBN resoluble (un escaneo, o un ISBN que se descartó) acababa en Cuarentena. Los artefactos
        // de verdad (watermark de productor, DOI, un ISBN suelto) siguen dando null → siguen yendo a Cuarentena.
        const tituloNombre = tituloDesdeNombre(path.basename(rutas[0]));
        // Antes del nombre y de Cuarentena: el TÍTULO IMPRESO en las primeras páginas, confirmado por el Fichero
        // (mismo título + un autor del registro impreso en esas páginas). Sin IA. Caso 8-dic: «09611938106,
        // 0961193810.pdf» (ISBN mal escritos en el nombre y en el libro) acabó en Cuarentena con «PHYSICAL SCIENCE
        // CONCEPTS» y sus autores en las páginas 1-2. Solo datos de OBRA, salvo lo que las páginas impriman.
        const porContenido = !identificador && ['.pdf', '.epub'].includes(path.extname(rutas[0]).toLowerCase())
            ? await identificarPorContenido(rutas[0]).catch(() => null)
            : null;
        if (porContenido) {
            const { candidato, ...datos } = porContenido;
            for (const [k, v] of Object.entries(datos)) {
                // Lo que ya trae el documento (del fichero) manda; el Fichero solo rellena huecos.
                const vacio = documento[k] === undefined || documento[k] === null || documento[k] === ''
                    || (Array.isArray(documento[k]) && !documento[k].length);
                if (vacio || k === 'titulo') documento[k] = v;
            }
            // El Fichero es un catálogo de LIBROS: lo que confirma es un libro, no un número de revista (salvo ISSN).
            if (documento.tipo_recurso === 'revista' && !documento.issn) {
                documento.tipo_recurso = 'libro';
                delete documento.mes_publicacion;
                delete documento.clave_numero;
            }
            documento.estado_verificacion = 'pendiente';
            documento.alertas_agente.push(`Título leído en las primeras páginas («${candidato}») y confirmado por el Fichero local (título y autor «${(datos.autores || []).join('; ')}»). Sin ISBN fiable: queda PENDIENTE para identificar la edición.`);
        } else if (identificador) {
            documento.titulo = tituloNombre || String(identificador);
            documento.estado_verificacion = 'pendiente';
            documento.alertas_agente.push(`Sin título resoluble ahora; catalogado como pendiente con ${documento.isbn ? 'ISBN' : 'ISSN'} ${identificador} (se reintentará por identificador).`);
        } else if (tituloNombre) {
            documento.titulo = tituloNombre;
            documento.estado_verificacion = 'pendiente';
            documento.alertas_agente.push(`Sin identificador ni título en el contenido; catalogado como PENDIENTE con el título tomado del nombre del fichero («${tituloNombre}»). El Conformador lo perfeccionará.`);
        } else {
            throw new ErrorIdentificacion(`No se pudo identificar ni título ni ISBN/ISSN para: ${path.basename(rutas[0])}`);
        }
    }

    return { documento, activos, forzarNuevo };
}
