import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'path';
import { extraerISSNs, validarISBN, variantesISBN } from './identificadores.js';
import { parsearNombre, esTituloArtefacto } from './parsear-nombre.js';
import { esAutorDeMetadatosBasura, depurarAutoresDeMetadatos } from './autor-basura.js';
import { idiomaDeTexto } from './idioma-texto.js';
import { extraerISBNsConRol, parsearVolumen } from './multivolumen.js';
import { parsearBloqueCatalogacion, cduImpresa } from './cip.js';
import { timeoutPoppler } from './timeout-poppler.js';
import { arxivDeTexto, arxivDeTitulo, arxivDeNombre } from './arxiv-id.js';
import { isbnsDeCreditos, elegirIsbnDeCreditos, rolesDeCreditos } from './isbn-formato.js';

const execFileP = promisify(execFile);

// Solo se extrae texto de las primeras/últimas páginas: ISBN/ISSN/título viven en las
// páginas iniciales (portada, créditos, colofón). Configurable por si hiciera falta.
const PAG_FRENTE = Number(process.env.PDF_PAGINAS_FRENTE || 15);
const PAG_FONDO  = Number(process.env.PDF_PAGINAS_FONDO  || 5);

/**
 * Extrae metadatos del PDF (título, autor, número de páginas) mediante pdfinfo.
 * Al ser un proceso externo, no consume heap de Node aunque el PDF sea enorme.
 */
async function pdfInfo(ruta, timeout) {
    const to = timeout || await timeoutPoppler(ruta);
    try {
        const { stdout } = await execFileP('pdfinfo', [ruta], { timeout: to });
        const campo = (nombre) => {
            const m = stdout.match(new RegExp(`^${nombre}:\\s*(.+)`, 'mi'));
            return m ? m[1].trim() : null;
        };
        return {
            title:   campo('Title'),
            author:  campo('Author'),
            subject: campo('Subject'),   // en artículos, la CITA completa + DOI (Frontiers/Springer la ponen aquí)
            keywords: campo('Keywords'),
            pages:   parseInt(campo('Pages') || '0') || 0,
        };
    } catch (e) {
        // DIAGNÓSTICO (visible en el log del NAS): distingue TIMEOUT (fichero grande/lento) de error real.
        console.warn(`[lector-pdf] pdfinfo falló en "${path.basename(ruta)}": ${e.killed ? `TIMEOUT tras ${to} ms` : ((e.stderr || e.message || '').split('\n')[0])}`);
        return { title: null, author: null, subject: null, keywords: null, pages: 0 };
    }
}

/**
 * Extrae texto de un rango de páginas usando pdftotext.
 * Devuelve cadena vacía ante cualquier error (PDF escaneado, cifrado, poppler ausente).
 * El texto va a stdout (-) y nunca toca el disco; el buffer máximo limita el uso de RAM.
 */
async function pdfText(ruta, desde, hasta, timeout) {
    if (desde > hasta) return '';
    const to = timeout || await timeoutPoppler(ruta);
    try {
        const { stdout } = await execFileP(
            'pdftotext',
            ['-f', String(desde), '-l', String(hasta), '-nopgbrk', '-enc', 'UTF-8', ruta, '-'],
            { timeout: to, maxBuffer: 8 * 1024 * 1024 }, // 8 MB: ~8000 pág de texto puro
        );
        return stdout;
    } catch (e) {
        const err = (e.stderr || e.message || '');
        // PÁGINA FUERA DE RANGO (el doc tiene menos páginas de las pedidas): benigno y ESPERADO en PDFs
        // cortos (p. ej. tantear páginas de créditos). Se devuelve '' SIN loguear (no es un fallo real).
        if (/Wrong page range|can not be after the last page/i.test(err)) return '';
        // DIAGNÓSTICO real: TIMEOUT (fichero grande) o desbordamiento de maxBuffer (texto enorme) o error.
        const motivo = e.killed ? `TIMEOUT tras ${to} ms` : (/maxBuffer/i.test(e.message || '') ? 'maxBuffer excedido (texto muy largo)' : err.split('\n')[0]);
        console.warn(`[lector-pdf] pdftotext p${desde}-${hasta} falló en "${path.basename(ruta)}": ${motivo}.`);
        return '';
    }
}

/**
 * Texto de UNA página concreta (1-indexada). Útil para evaluar si la página 1 de un PDF es la
 * cubierta (poco/ningún texto) o ya la primera página de texto (el digitalizador extrajo la
 * cubierta a un fichero aparte). Cadena vacía ante cualquier error.
 */
export async function textoPagina(rutaArchivo, n) {
    return pdfText(rutaArchivo, n, n);
}

/** Texto de un RANGO de páginas [desde, hasta] en UNA sola llamada. poppler recorta 'hasta' al total del
 *  documento (no falla si el doc es más corto, mientras 'desde' sea válida) → evita tantear página a página. */
export async function textoRango(rutaArchivo, desde, hasta) {
    return pdfText(rutaArchivo, desde, hasta);
}

/**
 * Busca TODOS los ISBN-10/13 válidos en texto libre. Tolera prefijos "ISBN:", guiones y
 * espacios, y valida el dígito de control (un número de 13 cifras cualquiera NO es un ISBN).
 * Devuelve un array sin duplicados, ya normalizado.
 */
/**
 * Intenta extraer el número de issue del texto de la revista.
 * Patrones: "N°2", "Nº 3", "Issue 12", "Numéro 4", "Número 5".
 */
function extraerNumeroIssue(texto) {
    if (!texto) return null;
    const m = texto.match(/N[°º]\s*(\d+)|(?:issue|num[eé]ro?|n[úu]mero)\s*[#°º]?\s*(\d+)/i);
    return m ? parseInt(m[1] ?? m[2]) : null;
}

/**
 * ¿La capa de texto del PDF es UTILIZABLE (libro digital real) o basura (OCR ilegible / extracción rota)?
 * No basta la longitud: muchos escaneos traen una capa OCR larga pero ininteligible. Heurística por
 * idioma-agnóstica: exige una proporción alta de LETRAS (no símbolos sueltos) y suficientes PALABRAS
 * "de verdad" (≥4 letras con vocal). Conservadora: solo declara INUTILIZABLE lo claramente roto.
 */
function textoPdfUtil(texto) {
    const t = String(texto || '');
    if (t.replace(/\s/g, '').length < 200) return false;          // muy poco texto → no fiable
    const sinEsp = t.replace(/\s+/g, '');
    const letras = (t.match(/[A-Za-zÀ-ÿ]/g) || []).length;
    const alphaRatio = letras / Math.max(1, sinEsp.length);       // ¿son letras o símbolos/ruido?
    const palabras = t.match(/[A-Za-zÀ-ÿ]{2,}/g) || [];
    const reales = palabras.filter(w => w.length >= 4 && /[aeiouáéíóúàèìòùäëïöüy]/i.test(w)).length;
    return alphaRatio >= 0.6 && reales >= 40;                     // bastantes letras y palabras reales
}

// `enTexto`: `texto` es el CUERPO de un documento, no un nombre de fichero. Ahí diez cifras seguidas sin la palabra
// «ISBN» cerca no son un ISBN: una de cada once pasa el dígito de control por casualidad (teléfonos, referencias,
// tablas). Con guiones, o de 13 cifras con su 978/979, sí se aceptan: tienen forma de ISBN por sí solas — pero solo
// si los grupos son los de un ISBN y van separados por GUIONES: 4 en uno de 10 cifras (0-13-192756-6), como mucho 5
// en uno de 13. Un teléfono («1-314-995-3200», 3 grupos) o las celdas de una tabla («4 5 9 8 1 9 7 7 1 4»,
// «6 3 1300 1400») no lo son (5-nov: nueve «ISBN» así en un CHM de bioestadística, y el primero se usaba de pivote).
export function extraerISBNs(texto, { enTexto = false } = {}) {   // exportada: la reutiliza el lector de Word (mismo criterio de captura)
    if (!texto) return [];
    // Sin más cifras pegadas delante ni detrás: unas cifras dentro de un número más largo no son un ISBN (8-oct: la
    // hora de subida «1791441939492-…» daba el «ISBN» 1791441939, que pasa el dígito de control de un ISBN-10).
    const re = /(?:ISBN(?:-1[03])?:?\s*)?(?<![0-9])((?:97[89][-\s]?)?(?:[0-9][-\s]?){9}[0-9Xx])(?![0-9])/g;
    const out = new Set();
    let m;
    while ((m = re.exec(texto)) !== null) {
        const v = validarISBN(m[1]);
        if (!v) continue;
        if (enTexto && !/ISBN|Book Number/i.test(texto.slice(Math.max(0, m.index - 40), m.index + m[0].length - m[1].length))) {
            const grupos = m[1].split('-').length;
            const de13 = m[1].replace(/[^0-9Xx]/g, '').length === 13;
            if (/\s/.test(m[1])) continue;                      // separado por espacios: celdas de tabla, no un ISBN
            if (de13 ? grupos > 5 : grupos !== 4) continue;   // 10 cifras seguidas (1 grupo) tampoco: ver arriba
        }
        out.add(v);
    }
    return [...out];
}

// DOI = pivote del ARTÍCULO (como el ISBN lo es del libro). Formato: 10.<registrante 4-9 díg>/<sufijo>. En
// artículos aparece en el cuerpo y/o el info-dict (Subject/Keywords) como «doi: 10.…» o «https://doi.org/10.…».
// Se toma el PRIMERO, se limpia la puntuación de cierre pegada y se normaliza a minúsculas (los DOI son
// insensibles a mayúsculas; Crossref los canoniza así). Devuelve el DOI o null. Un DOI Springer de LIBRO lleva
// el ISBN incrustado (10.1007/978-…) → también se guarda, pero no clasifica nada por sí solo.
export function extraerDOI(texto) {
    const m = String(texto || '').match(/\b10\.\d{4,9}\/[^\s"'<>)\]}]+/i);
    if (!m) return null;
    return m[0].replace(/[.,;:)\]>]+$/, '').toLowerCase();
}

// Normaliza un NOMBRE DE ARCHIVO antes de buscarle un ISBN. Los ficheros de Springer se descargan como su
// DOI: «10.1007@978-3-319-38992-9.pdf», y el «@» suele venir URL-CODIFICADO como «%40» → los dígitos «40»
// se pegan al «978» y rompen la extracción del ISBN (que ES el 978-3-319-38992-9). Se decodifica el %XX y
// se sustituyen los separadores de DOI (@,/) por un carácter NO-dígito que corta la ristra sin ser un
// separador de ISBN válido (un espacio SÍ lo sería y volvería a pegar los dígitos del prefijo «10.1007»).
function nombreParaISBN(nombre) {
    let t = String(nombre || '');
    try { t = decodeURIComponent(t); } catch (_) { /* %XX inválido: se usa tal cual */ }
    return t.replace(/[@/\\]/g, '#');
}

/**
 * Extrae metadatos de un PDF: info-dict, capa de texto e ISBN.
 * Usa pdfinfo + pdftotext (poppler) en lugar de pdf.js/unpdf para evitar OOM en el NAS:
 * los procesos externos manejan su propia memoria y no saturan el heap de Node.
 * Marca `texto_legible=false` cuando el PDF es (probablemente) escaneado sin OCR,
 * para que el orquestador escale a visión/IA.
 */
export async function extraerMetadatosPdf(rutaArchivo) {
    const nombre = path.basename(rutaArchivo);
    try {
        // Timeout de poppler ADAPTATIVO al tamaño (se calcula UNA vez y se reutiliza en todas las llamadas):
        // un PDF de cientos de MB no cabe en 30 s en el Atom → antes se declaraba «ilegible» sin serlo.
        const to = await timeoutPoppler(rutaArchivo);
        // 1. Info-dict + número de páginas vía pdfinfo
        const info = await pdfInfo(rutaArchivo, to);

        // Descartar títulos que son artefactos de metadatos mal formados: campo vacío, solo
        // espacio, el nombre de otro campo seguido de ":" (ej. "Subject:"), o un artefacto del
        // productor (ruta/nombre de fichero fuente "C:\X.DVI", "…​.indd", "Microsoft Word - …").
        // Si se descarta, más abajo se cae al título del NOMBRE DE ARCHIVO (mucho más fiable).
        const tituloInfo = info.title && !info.title.trim().endsWith(':') && info.title.trim().length > 1
            && !esTituloArtefacto(info.title) ? info.title.trim() : null;
        // Igual con el autor: descartar créditos de composición/sello de build (no es un autor).
        // Y la CUENTA de quien lo hizo o lo escaneó («Administrator», «cmolinab», «QuangNguyen»): forma de usuario.
        const autorInfo = info.author && !esAutorDeMetadatosBasura(info.author) ? [info.author] : [];

        const datos = {
            titulo:       tituloInfo,
            autores:      autorInfo,
            isbn:         null,
            idioma:       null,
            año_edicion:  null,
            paginas:      info.pages  || null,
            texto_legible: false,
        };

        // 2. Texto de cabecera y pie (rango de páginas, no el libro entero)
        let texto = '';
        const total = info.pages;
        if (total > 0) {
            const hastaFrente = Math.min(PAG_FRENTE, total);
            texto += await pdfText(rutaArchivo, 1, hastaFrente, to);
            // Solo el FRENTE: la marca lateral de arXiv va en la primera página; las referencias del final citan
            // otros preprints, que no son este documento.
            datos.texto_frente = texto;
            const desdeFondo = Math.max(hastaFrente + 1, total - PAG_FONDO + 1);
            if (desdeFondo <= total) {
                texto += await pdfText(rutaArchivo, desdeFondo, total, to);
            }
        } else {
            // pdfinfo no devolvió páginas (PDF cifrado/dañado): intentar las primeras
            texto = await pdfText(rutaArchivo, 1, PAG_FRENTE, to);
        }

        datos.texto_legible = texto.replace(/\s/g, '').length > 200;
        // ¿Es texto UTILIZABLE (libro digital de verdad) o una capa OCR basura? No basta la longitud:
        // muchos escaneos traen una capa OCR ilegible. Si el texto no es usable, se tratará como ESCANEO.
        datos.texto_util = textoPdfUtil(texto);
        // PDF estructuralmente ILEGIBLE: pdfinfo no halló páginas (0) y no hay texto extraíble.
        // Un PDF válido (incl. escaneado) siempre tiene ≥1 página; 0 = xref/estructura dañada.
        // Se marca aquí, en el primer paso, para descartarlo a Cuarentena cuanto antes.
        if ((info.pages || 0) === 0 && !datos.texto_legible) datos.pdf_ilegible = true;
        // ISSN: TODOS los del texto (impreso + e-ISSN del CIP). El primero es el `issn` principal; el resto
        // quedan como candidatos para resolver el nombre de la serie/cabecera (más caminos, ver principio
        // «identificar primero»). Campo interno (no se persiste).
        const issns = extraerISSNs(texto);
        datos.issn = issns[0] || null;
        datos.issn_candidatos = issns;

        // 3. Pistas del nombre de archivo (revista fechada, ISBN en el nombre, colección, etc.)
        const parsed = parsearNombre(nombre);
        // Título del NOMBRE solo si no es un ARTEFACTO (un DOI «10.1007@978-…», etc.): se DECODIFICA antes
        // el %-encoding (para recuperar un título real codificado, «C%C3%B3digo»→«Código»; y para que un DOI
        // URL-codificado se reconozca como artefacto). Si es artefacto, se deja null → lo rellena el
        // Fichero/APIs por ISBN (mucho más fiable que un nombre de descarga).
        if (!datos.titulo && parsed.titulo) {
            let t = parsed.titulo;
            try { if (/%[0-9A-Fa-f]{2}/.test(t)) t = decodeURIComponent(t); } catch (_) { /* %XX inválido */ }
            if (!esTituloArtefacto(t)) datos.titulo = t;
        }
        // El «Author» del PDF suele ser quien lo escaneó o lo subió («Bruno» en «Cortazar, Julio - Rayuela.pdf», «Rene
        // Contreras» en «Eliot, George - Middlemarch.pdf»): si el NOMBRE del fichero dice sin duda que el autor es otro
        // (firma ePubLibre, «Apellido, Nombre - Título»), mandan los del nombre (autor-basura, 23-dic).
        if (datos.autores.length) datos.autores = depurarAutoresDeMetadatos(datos.autores, nombre).autores;
        if (!datos.autores.length) datos.autores = parsed.autores;
        if (parsed.coleccion_nombre) {
            datos.coleccion_nombre = parsed.coleccion_nombre;
            if (parsed.coleccion_numero) datos.coleccion_numero = parsed.coleccion_numero;
        }
        if (parsed.editorial) datos.editorial = parsed.editorial; // editorial del corchete ePubLibre
        if (parsed.esFechada) {
            datos.esFechada       = true;
            datos.año_edicion     = parsed.año_edicion;
            datos.idioma          = parsed.idioma;
            if (parsed.mes_publicacion) datos.mes_publicacion = parsed.mes_publicacion;
        }

        // Número de issue extraído del texto (p. ej. "N°2", "Issue 12").
        const numIssue = extraerNumeroIssue(texto);
        if (numIssue) datos.numero_issue = numIssue;

        // ISBN con ROL (créditos de obra multivolumen): "(obra completa)" vs "(tomo I)".
        const isbnsRol = extraerISBNsConRol(texto);
        if (isbnsRol.length) datos.isbns_rol = isbnsRol;

        // BLOQUE CIP (Catalogación en Publicación): registro casi-MARC impreso en la página de
        // créditos. Aporta Dewey/LC (→ CDU SIN IA), ISBN(s) con rol, materias LCSH y autor/título
        // fiables, todo leído del propio fichero (fuente de archivo, máxima confianza).
        const cip = parsearBloqueCatalogacion(texto);
        if (cip) datos.cip = cip;
        // CDU IMPRESA en los créditos (la decidieron autor y editorial): máxima prioridad tras la manual.
        const cduImp = cduImpresa(texto);
        if (cduImp) datos.cdu_impresa = cduImp;

        // Número de tomo desde el NOMBRE DE ARCHIVO ("… Vol. 4 - S-Z"): fuente fiable y propia de
        // ESTE fichero. Imprescindible cuando un tomo se cataloga SUELTO (llegó/estabilizó antes que
        // los demás y la discriminación por carpeta no lo agrupa): así no se le asigna un número
        // ajeno. El prefijo da nombre a la obra sin el sufijo del tomo.
        const vol = parsearVolumen(nombre);
        if (vol) {
            datos.volumen_numero = vol.numero;
            if (vol.titulo)  datos.volumen_titulo = vol.titulo;
            if (vol.prefijo) datos.obra_titulo = vol.prefijo;
        }

        // ISBN: candidatos para BÚSQUEDA (cuerpo del texto + nombre + CIP), ampliados a 10/13. Se distingue
        // la PROCEDENCIA: un ISBN del CUERPO del texto es solo una PISTA (puede ser el de un libro anunciado
        // o reseñado DENTRO de una revista). Un ISBN PROPIO —el nombre de archivo ES un ISBN, va incrustado
        // en él, o procede del bloque CIP— es señal FUERTE de libro. El discriminador usa `isbn_propio`
        // (no el del cuerpo) para decidir "es libro", así un ISBN espurio no convierte una revista en libro.
        const candidatos = new Set();
        const propios = new Set();
        for (const x of extraerISBNs(texto, { enTexto: true })) for (const v of variantesISBN(x)) candidatos.add(v);                 // cuerpo → pista
        if (parsed.isbn) for (const v of variantesISBN(parsed.isbn)) { candidatos.add(v); propios.add(v); }       // el nombre ES un ISBN
        for (const x of extraerISBNs(nombreParaISBN(nombre))) for (const v of variantesISBN(x)) { candidatos.add(v); propios.add(v); } // ISBN incrustado en el nombre (incl. DOI Springer)
        for (const c of (cip?.isbns || [])) for (const v of variantesISBN(c.isbn || c)) { candidatos.add(v); propios.add(v); } // CIP
        // El ISBN del CONJUNTO («ISBN … (Set)», «(obra completa)») no es el de ESTE libro: sigue como pista, pero no
        // como propio. Era el primero de los créditos y se quedaba como ISBN del documento (medido el 30-sep: 196
        // documentos —tomos de enciclopedias, títulos de una serie— compartían el del conjunto). Va a isbn_obra.
        for (const r of isbnsRol) if (r.rol === 'obra') for (const v of variantesISBN(r.isbn)) propios.delete(v);
        datos.isbn_candidatos = [...candidatos];
        datos.isbn_propio = [...propios].find(c => c.length === 13) || [...propios][0] || null;
        // El ISBN principal PREFIERE el PROPIO (del nombre/DOI/CIP: autoritativo) al del cuerpo: un libro
        // lista en el cuerpo su ISBN de tapa dura Y el de ebook; el del DOI/nombre es el que resuelve en el
        // Fichero/OL (caso Springer: cuerpo ...912 de papel, DOI ...929 de ebook = el catalogado).
        // (Tampoco aquí el del conjunto: si solo queda ese, el documento va sin ISBN y lo lleva como isbn_obra.)
        const delConjunto = new Set(isbnsRol.filter((r) => r.rol === 'obra').flatMap((r) => variantesISBN(r.isbn)));
        const delCuerpo = datos.isbn_candidatos.filter((c) => !delConjunto.has(c));
        datos.isbn = datos.isbn_propio || delCuerpo.find(c => c.length === 13) || delCuerpo[0] || null;

        // LA PÁGINA DE CRÉDITOS MANDA (usuario, 25-dic): el ISBN impreso en los créditos de ESTE fichero prevalece
        // sobre el del nombre y el de los metadatos, y de los que lista, el de la edición electrónica en PDF (o la
        // electrónica sin más); si solo lista los del papel, uno de ellos antes que uno que no menciona
        // (utils/isbn-formato.js). Solo el FRENTE del libro: al final suelen anunciarse otros títulos.
        const creditos = isbnsDeCreditos(datos.texto_frente || '');
        if (creditos.length) {
            const nuevos = rolesDeCreditos(creditos).filter((r) => !isbnsRol.some((x) => x.isbn === r.isbn));
            if (nuevos.length) datos.isbns_rol = [...isbnsRol, ...nuevos];
            const eleccion = elegirIsbnDeCreditos(creditos, 'pdf', datos.isbn);
            if (eleccion && !delConjunto.has(eleccion.isbn)) {
                const antes = datos.isbn;
                datos.isbn = eleccion.isbn;
                datos.isbn_propio = eleccion.isbn;
                datos.isbn_creditos = eleccion.isbn;   // interno: isbn-archivo lo antepone al del nombre
                for (const v of variantesISBN(eleccion.isbn)) if (!datos.isbn_candidatos.includes(v)) datos.isbn_candidatos.push(v);
                datos.alertas_agente = [...(datos.alertas_agente || []),
                    `ISBN ${eleccion.isbn} ${antes ? `(en vez de ${antes}) ` : ''}porque ${eleccion.motivo}.`];
            } else if (!eleccion && datos.isbn) {
                datos.isbn_creditos = datos.isbn;   // el que ya tenía está en los créditos
            }
        }

        // DOI (pivote del artículo): del cuerpo + del info-dict (Subject/Keywords/Title) + del nombre. Se guarda
        // tal cual; más adelante resuelve la metadata por Crossref y ayuda a clasificar 'articulo'. No fuerza tipo.
        const doi = extraerDOI([texto, info.subject, info.keywords, info.title, nombre].filter(Boolean).join('\n'));
        if (doi) datos.doi = doi;

        // IDENTIFICADOR ARXIV (pivote del preprint, como el DOI del artículo): la marca lateral de la primera página
        // («arXiv:hep-th/9912205v3 [hep-th] 23 Aug 2005»), o un Title/nombre de fichero que lo sea. La ficha la
        // resuelve el enriquecedor (buscador-arxiv) y el orquestador decide artículo/libro.
        const arxiv = arxivDeTexto(datos.texto_frente || texto) || arxivDeTitulo(info.title) || arxivDeNombre(nombre);
        if (arxiv) {
            datos.arxiv_id = arxiv.id;
            if (arxiv.version) datos.arxiv_version = arxiv.version;
        }
        delete datos.texto_frente;

        // IDIOMA por el texto, si nada lo dijo: sin esto caía al «es» por defecto (un libro de Wrox en inglés quedaba
        // en español). Solo con capa de texto útil y una lengua que gane con claridad (utils/idioma-texto.js).
        if (!datos.idioma && datos.texto_legible) datos.idioma = idiomaDeTexto(texto) || null;

        return datos;
    } catch (e) {
        // PDF ilegible: devolvemos lo mínimo viable para no romper la cadena
        const parsed = parsearNombre(nombre);
        const candidatos = parsed.isbn ? variantesISBN(parsed.isbn) : [];
        return {
            titulo:        parsed.titulo,
            autores:       parsed.autores,
            año_edicion:   parsed.año_edicion || null,
            isbn:          candidatos.find(c => c.length === 13) || candidatos[0] || null,
            isbn_candidatos: candidatos,
            idioma:        parsed.idioma || null,
            texto_legible: false,
            pdf_ilegible:  true, // ni pdfinfo ni pdftotext pudieron leerlo → fichero dañado
            _error:        e.message,
        };
    }
}
