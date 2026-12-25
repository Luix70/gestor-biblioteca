import { buscarMetadatosExternos, tituloBuscable } from './utils/proveedor-metadatos.js';
import { cduSinIAActivo } from './utils/ajustes-ingesta.js';
import { buscarPorDOI } from './utils/buscador-crossref.js';
import { fichaArxiv } from './utils/buscador-arxiv.js';
import { cduDeArxiv, materiasDeArxiv, tipoArxiv } from './utils/arxiv-id.js';
import { idiomaDeTexto } from './utils/idioma-texto.js';
import { mismoTituloLibro, tituloDesmentidoPorNombre } from './utils/titulo-libro.js';
import { autoresConAncla } from './utils/huecos-autoridad.js';
import { validarISBN, validarISSN, variantesISBN } from './utils/identificadores.js';
import { esTituloArtefacto, esAutorArtefacto } from './utils/parsear-nombre.js';
import { depurarAutores } from './utils/autor-normalizar.js';
import { parsearVolumen, totalDeclarado } from './utils/multivolumen.js';
import { tituloCabecera } from './utils/revistas.js';
import { buscarISSNporTitulo, buscarNombreDeISSNs } from './utils/buscador-issn-titulo.js';
// La lista de «editoriales» que no lo son (repackagers/re-editores de dominio público) es compartida —
// si el archivo/una API trae una de estas, una editorial real (APIs/colofón/colección) prevalece.
import { esEditorialFalsa } from './utils/editoriales-falsas.js';
import { esNombreRuido } from './utils/editorial-por-prefijo.js';
// Mapa determinista COLECCIÓN → editorial (gratis): muchas colecciones célebres son marca de UNA casa
// («Biblioteca Clásica Gredos»→Gredos…). Resuelve la editorial de los ebooks sin depender de la IA.
import { editorialDeColeccionMapa } from './utils/coleccion-editorial.js';
import { mejorCdu } from './utils/prioridad-cdu.js';
import { cduDeAutoridadFiable } from './utils/autoridad-isbn.js';
import { seriesDeAutoridad, elegirSerie, mismaSerie } from './utils/serie-autoridad.js';
import { separarMencionDelTitulo, capitalizarTitulo, tituloEnMayusculas, articuloDelNombre } from './utils/titulos.js';
import { explotarMencion } from './utils/explotar-mencion.js';

/**
 * Devuelve el primer valor "con contenido" de la lista.
 * Trata null, undefined, '' y arrays vacíos como ausencia de dato.
 */
function primerValido(...valores) {
    for (const v of valores) {
        if (v === null || v === undefined) continue;
        if (typeof v === 'string' && v.trim() === '') continue;
        if (Array.isArray(v) && v.length === 0) continue;
        return v;
    }
    return undefined;
}

/**
 * Nivel 2: enriquece los datos crudos de un lector (EPUB/PDF/visión) con fuentes externas.
 *
 * PRINCIPIO RECTOR — CONSERVADURISMO: el archivo es la fuente de verdad. Todo dato que el
 * archivo ya aporta NUNCA se sobrescribe con datos de Internet/IA; las fuentes externas solo
 * rellenan huecos.
 *
 * @param datosBase  datos crudos del lector (titulo, autores, isbn, editorial, sinopsis, ...)
 * @param contexto   { tipo_recurso, formatos, ubicacion } que el orquestador fija según el tipo
 */
export async function enriquecerMetadatos(datosBase, contexto = {}) {
    // Sinopsis nativa del archivo: puede llegar como 'sinopsis' o 'sinopsis_nativa' (lector-epub).
    const sinopsisEpub = primerValido(datosBase.sinopsis, datosBase.sinopsis_nativa);

    let documento = {
        ...datosBase,
        // El TIPO lo manda el CONTEXTO: es la decisión FINAL del orquestador (discriminador + política por nº de
        // páginas + override + formulario). `datosBase.tipo_recurso` solo llega de la visión/OCR, que es un parecer
        // previo: antes ganaba él, y un PDF escaneado de 3-4 páginas que la política pasaba a ARTÍCULO volvía a ser
        // «libro» porque la visión había dicho «libro» (79 docs entre el 3 y el 23-nov, con el aviso «→ ARTÍCULO»
        // en la ficha y el tipo sin cambiar).
        tipo_recurso: primerValido(contexto.tipo_recurso, datosBase.tipo_recurso) || 'libro',
        // El formato lo manda el CONTEXTO, no los datos extraídos: el orquestador lo deduce del fichero real
        // (su extensión), que es la fuente de verdad; `datosBase.formatos` puede venir de la visión IA, que no
        // puede saberlo. Solo se usa como reserva si el orquestador no lo fijó (lectores de cómic/djvu, que
        // rellenan ambos con el mismo valor).
        formatos: primerValido(contexto.formatos, datosBase.formatos) || ['digital'],
        estado_verificacion: 'pendiente',
        alertas_agente: Array.isArray(datosBase.alertas_agente) ? [...datosBase.alertas_agente] : [],
        ubicacion: primerValido(datosBase.ubicacion, contexto.ubicacion)
            || { ambito: 'Biblioteca Digital', estanteria: 'NAS' }
    };
    if (sinopsisEpub) documento.sinopsis = sinopsisEpub;
    delete documento.sinopsis_nativa;

    // ── ARXIV = pivote del PREPRINT (lector-pdf lo lee de la marca lateral, del Title o del nombre del fichero). La
    //    ficha de arXiv la escribió el autor al subirlo: título, autores, resumen, categorías (→ CDU sin IA), año y,
    //    si salió en una revista, su DOI, que el bloque siguiente resuelve en Crossref (revista de origen + ISSN).
    //    El título de arXiv sustituye al del nombre del fichero; los autores, con ancla (no se pierden coautores).
    //    Sin ISBN propio, a un preprint no se le busca en los catálogos de LIBROS (más abajo): por el título
    //    «Fields» solo se encontraría un libro homónimo. Degrada en silencio: sin respuesta, queda el identificador. ──
    const esPreprint = !!documento.arxiv_id && !datosBase.isbn_propio;
    if (documento.arxiv_id) {
        const fa = await fichaArxiv(documento.arxiv_id);
        documento.arxiv = { id: documento.arxiv_id, ...(documento.arxiv_version ? { version: documento.arxiv_version } : {}) };
        if (fa?.titulo) {
            if (!primerValido(documento.titulo) || !mismoTituloLibro(documento.titulo, fa.titulo)) {
                if (primerValido(documento.titulo)) documento.alertas_agente.push(`Título «${String(documento.titulo).slice(0, 60)}» sustituido por el de arXiv.`);
                documento.titulo = fa.titulo;
            }
            const anc = autoresConAncla(Array.isArray(documento.autores) ? documento.autores : [], fa.autores);
            if (anc.modo !== 'igual') documento.autores = anc.nombres;
            documento.sinopsis    = primerValido(documento.sinopsis, fa.sinopsis);
            documento.año_edicion = primerValido(documento.año_edicion, fa.año);
            documento.doi         = primerValido(documento.doi, fa.doi);
            documento.idioma      = primerValido(documento.idioma, idiomaDeTexto(`${fa.titulo}. ${fa.sinopsis || ''}`, { minimo: 8 }));
            const materias = materiasDeArxiv(fa.categorias);
            if (materias.length) documento.palabras_clave = [...new Set([...(documento.palabras_clave || []), ...materias])];
            const cdu = cduDeArxiv(fa.categorias);
            if (cdu && !primerValido(documento.cdu)) { documento.cdu = cdu; documento.cdu_fuente = 'arxiv'; }
            // Con la ficha se sabe si salió en una revista: entonces es un artículo aunque sea largo.
            if (esPreprint && ['articulo', 'libro'].includes(documento.tipo_recurso)) {
                documento.tipo_recurso = tipoArxiv({ paginas: documento.paginas || fa.paginas, enRevista: !!(fa.journal_ref || fa.doi) });
            }
            Object.assign(documento.arxiv, {
                version_ultima: fa.version,
                categorias: fa.categorias,
                ...(fa.comentario ? { comentario: fa.comentario } : {}),
                ...(fa.journal_ref ? { journal_ref: fa.journal_ref } : {}),
                ...(fa.fecha ? { fecha: fa.fecha } : {}),
                url: fa.url,
            });
            documento.alertas_agente.push(`Metadata resuelta por arXiv (${documento.arxiv_id}${cdu ? `, CDU ${cdu} por sus categorías` : ''}).`);
        } else if (fa === null) {
            documento.alertas_agente.push(`arXiv no respondió: queda el identificador ${documento.arxiv_id} (scripts/completar-arxiv.js lo completa).`);
        }
    }

    // ── DOI = pivote del ARTÍCULO (Crossref). Es al artículo lo que el Fichero-por-ISBN al libro: resuelve el DOI
    //    a su metadata AUTORITATIVA (título real, autores, revista de origen + ISSN, año, vol/nº/pp). Sustituye el
    //    título del NOMBRE del PDF (poco fiable en artículos) y rellena huecos; degrada en silencio (red/404). Los
    //    campos de REVISTA/CITA solo se aplican a artículos; el resto (título/autores/año) sirve a cualquier DOI. ──
    if (documento.doi) {
        const cr = await buscarPorDOI(documento.doi);
        if (cr) {
            const base = String(documento.nombre_archivo || '').replace(/\.[^.]+$/, '').trim();
            // El "título" de un artículo suele ser el NOMBRE del PDF (código/DOI) → poco fiable: Crossref manda.
            const tituloDudoso = !primerValido(documento.titulo) || esTituloArtefacto(documento.titulo) || documento.titulo === base;
            if (cr.titulo && tituloDudoso) documento.titulo = cr.titulo;
            documento.subtitulo   = primerValido(documento.subtitulo, cr.subtitulo);
            if ((!Array.isArray(documento.autores) || !documento.autores.length) && cr.autores.length) documento.autores = cr.autores;
            documento.editorial   = primerValido(documento.editorial, cr.editorial);
            documento.sinopsis    = primerValido(documento.sinopsis, cr.sinopsis);
            documento.año_edicion = primerValido(documento.año_edicion, cr.año);
            if (documento.tipo_recurso === 'articulo') {
                if (cr.revista) documento.revista = primerValido(documento.revista, cr.revista);   // revista de origen (→ cabecera)
                if (cr.issn.length && !primerValido(documento.issn)) { const v = validarISSN(cr.issn[0]); if (v) documento.issn = v; }
                // Cita (volumen/fascículo/páginas del artículo) bajo `articulo` para no colisionar con `paginas`
                // (= nº de páginas del libro).
                const cita = {};
                if (cr.volumen) cita.volumen = cr.volumen;
                if (cr.numero)  cita.numero  = cr.numero;
                if (cr.paginas) cita.paginas = cr.paginas;
                if (Object.keys(cita).length) documento.articulo = { ...(documento.articulo || {}), ...cita };
                if (Array.isArray(cr.palabras_clave) && cr.palabras_clave.length && !(documento.palabras_clave || []).length)
                    documento.palabras_clave = cr.palabras_clave;
            }
            documento.alertas_agente.push(`Metadata resuelta por Crossref (DOI ${documento.doi}).`);
        }
    }

    // Título NATIVO (del propio archivo), ANTES de enriquecer. Es normal que falte en PDFs sin
    // metadatos y nombrados por su ISBN: el título real se resuelve luego por identificador (no se
    // persiste nunca un título nulo — el $jsonSchema lo exige).
    const isbnPista = documento.isbn || (Array.isArray(datosBase.isbn_candidatos) && datosBase.isbn_candidatos[0]) || null;
    console.log(primerValido(documento.titulo)
        ? `[Enriquecedor] Título nativo del archivo: "${documento.titulo}"`
        : `[Enriquecedor] Sin título nativo en el archivo${isbnPista ? ` (ISBN ${isbnPista})` : ''}: se resolverá por identificador.`);

    // OBRA MULTIVOLUMEN: por drop de carpeta de tomos (contexto.obra) o por ISBN con rol en los
    // créditos. El nombre de carpeta / "(obra completa)" identifica la OBRA; "(tomo N)" el tomo.
    // El ISBN del tomo manda sobre el genérico del fichero; el título compuesto es autoritativo.
    const isbnsRol = Array.isArray(datosBase.isbns_rol) ? datosBase.isbns_rol : [];
    const isbnObraRol = isbnsRol.find(x => x.rol === 'obra');
    const rolVol = isbnsRol.filter(x => x.rol === 'volumen');
    // INDICIO DE TOMO POR TEXTO — común a TODOS los métodos de entrada (PDF/EPUB/imágenes/ISBN): si el
    // título, el subtítulo o el nombre de archivo traen "Vol./Tomo N" precedido del título de la OBRA, es
    // un tomo de obra multivolumen aunque NO venga por carpeta (contexto.obra) ni con ISBN-de-rol en los
    // créditos. Refuerza la detección para que sea igual sea cual sea la vía de entrada. Conservador:
    // solo si aún no hay volumen_numero (no pisa una detección estructurada previa: vision/carpeta/CIP) y
    // solo para libros no-cómic (una revista/número o un álbum de cómic suelto no son obras multivolumen).
    // Exige 'prefijo' (título de obra ANTES del "Vol N"): así "Vol. 3" a secas no inventa una obra sin nombre.
    let volTexto = null;
    if (documento.volumen_numero == null && documento.tipo_recurso !== 'revista' && documento.naturaleza !== 'comic') {
        for (const t of [documento.subtitulo, documento.nombre_archivo, datosBase.titulo, documento.titulo]) {
            const v = parsearVolumen(t);
            if (v && v.numero != null && v.prefijo) { volTexto = v; break; }
        }
    }
    if (contexto.obra || isbnObraRol || volTexto) {
        documento.obra_titulo = contexto.obra?.titulo || documento.obra_titulo || volTexto?.prefijo || documento.titulo;
        // nº total de tomos: del drop de carpeta o DECLARADO en el texto ("(3 vols)", "en 4 tomos").
        if (contexto.obra?.total) documento.obra_total = contexto.obra.total;
        else if (documento.obra_total == null) {
            const tot = totalDeclarado(documento.nombre_archivo) || totalDeclarado(datosBase.titulo);
            if (tot) documento.obra_total = tot;
        }
        // Número del tomo: del drop de carpeta (contexto), del propio fichero (volumen_numero ya fijado) o
        // del indicio de texto. NUNCA del "primer rol-volumen" de los créditos: ese número es del tomo 1,
        // no de ESTE tomo → un tomo suelto (sin contexto de carpeta) se catalogaba como Vol. 1 (caso real Vol 4→1).
        const numVol = contexto.obra?.numero ?? documento.volumen_numero ?? volTexto?.numero ?? null;
        if (numVol != null) documento.volumen_numero = numVol;
        if (contexto.obra?.titulo_volumen) documento.volumen_titulo = contexto.obra.titulo_volumen;
        else if (volTexto?.titulo && !primerValido(documento.volumen_titulo)) documento.volumen_titulo = volTexto.titulo;
        if (isbnObraRol) documento.isbn_obra = isbnObraRol.isbn;
        // ISBN del tomo = el de SU número. La página de créditos de CADA tomo lista TODOS los ISBN
        // del set ("ISBN … (Vol. 1)", "(Vol. 2)"…); coger el PRIMER rol-volumen hacía que todos los
        // tomos heredaran el ISBN del tomo 1 → colisión en el índice único `isbn` y fusión de tomos.
        // Se elige por número; si no hay match, NO se hereda un ISBN ajeno (el tomo va sin isbn:
        // lo identifica obra+volumen_numero).
        const isbnVolRol = numVol != null ? rolVol.find(x => x.numero === numVol) : null;
        if (isbnVolRol) documento.isbn = isbnVolRol.isbn;
        // Sin ISBN de rol para este tomo: NO heredar un ISBN arbitrario del texto (set, otro tomo, o
        // un código de barras espurio) — haría colisionar/fusionar los tomos. Un tomo confirmado por
        // carpeta (contexto.obra) o con otros ISBN de tomo en los créditos va SIN isbn (lo identifica
        // obra+volumen_numero); su ISBN propio se rellenará si más tarde aparece uno fiable.
        else if (rolVol.length > 0 || contexto.obra) delete documento.isbn;
        if (documento.volumen_numero != null && documento.obra_titulo) {
            documento.titulo = `${documento.obra_titulo} — Vol. ${documento.volumen_numero}${documento.volumen_titulo ? `: ${documento.volumen_titulo}` : ''}`;
        }
    }

    // BLOQUE CIP (Catalogación en Publicación) leído del propio fichero: registro casi-MARC de
    // alta confianza. Es FUENTE DE ARCHIVO (no Internet), así que rellena huecos con prioridad
    // sobre las APIs y —lo más valioso— aporta Dewey/LC para clasificar la CDU SIN IA.
    const cip = datosBase.cip || null;
    if (cip) {
        // El CIP rellena título/subtítulo/autor si faltan o NO son fiables (ISBN/ISSN/nombre-de-fichero/
        // artefacto). Se MARCA lo que viene del CIP (_cip*): su regex es FRÁGIL (mal-parsea subtítulos/autor),
        // así que luego la AUTORIDAD (fichero.db → OL → Google Books, por ISBN) lo sustituirá si la tiene.
        const tituloNoFiableCip = !!(validarISBN(documento.titulo) || validarISSN(documento.titulo) || esTituloArtefacto(documento.titulo));
        if ((!primerValido(documento.titulo) || tituloNoFiableCip) && cip.titulo) { documento.titulo = cip.titulo; documento._cipTitulo = true; }
        if (cip.subtitulo && !primerValido(documento.subtitulo)) { documento.subtitulo = cip.subtitulo; documento._cipSub = true; }
        if ((!documento.autores || documento.autores.length === 0) && cip.autor) { documento.autores = [cip.autor]; documento._cipAutor = true; }
        if (!primerValido(documento.coleccion_nombre) && cip.serie) documento.coleccion_nombre = cip.serie;
        if (!primerValido(documento.isbn) && cip.isbns?.length) documento.isbn = cip.isbns[0].isbn;
        if (cip.lccn) documento.lccn = cip.lccn;
        // Materias LCSH → palabras_clave (se fusionan; no se pierden las del archivo).
        if (cip.materias?.length) {
            const previas = Array.isArray(documento.palabras_clave) ? documento.palabras_clave : [];
            documento.palabras_clave = [...new Set([...previas, ...cip.materias])];
        }
        documento.alertas_agente.push('Datos del bloque CIP del propio fichero.');
    }

    // Qué falta (solo eso justifica tocar la red / la IA).
    const faltaSinopsis = !primerValido(documento.sinopsis);
    // CDU IMPRESA en los créditos del propio libro: por delante de cualquier otra salvo la manual.
    if (documento.cdu_impresa && documento.cdu_fuente !== 'manual') {
        documento.cdu = documento.cdu_impresa;
        documento.cdu_fuente = 'impresa';
        documento.alertas_agente.push(`CDU ${documento.cdu_impresa} impresa en la página de créditos del libro.`);
    }
    const faltaCdu = !primerValido(documento.cdu);

    // NÚMERO DE REVISTA (no un cómic seriado: ese sí tiene guionista y dibujante, y su argumento es una sinopsis).
    // Un número no tiene autor, y su «sinopsis» solo tiene sentido como extracto de su sumario, que sale del propio
    // fichero. Los catálogos de libros no aportan nada y, buscando por el título del número, traían los datos de un
    // libro homónimo (ver proveedor-metadatos · tituloBuscable). Su CDU es la de la PUBLICACIÓN: si la guía de la
    // carpeta la da, se aplica en servicio-ingesta (1ter) y aquí no se gasta nada en deducirla.
    const esRevistaPura = documento.tipo_recurso === 'revista' && documento.naturaleza !== 'comic';
    const cduDeGuia = !!(esRevistaPura && contexto.perfil?.materia_cdu);

    const autorPrincipal = (!esRevistaPura && documento.autores && documento.autores.length > 0) ? documento.autores[0] : '';
    const imagen = esRevistaPura ? null : (primerValido(datosBase.cubierta_base64, datosBase.imagen_adicional) || null);

    // ISBN como pivote: reunimos todos los candidatos del archivo (lectura del texto/nombre
    // ya recolectados por el lector, más las formas 10/13 del isbn principal) para que las
    // APIs los prueben uno a uno. El ISBN es la clave de búsqueda más fiable del archivo.
    // EXCEPCIÓN: ninguna revista usa ISBN para las APIs — el ISBN extraído del texto de una
    // revista suele ser un código de barras de un producto anunciado, un catálogo editorial o
    // una suscripción, nunca el identificador del número concreto, y provoca lookups incorrectos
    // (datos de un libro ajeno, como se comprobó con "Direction Italie" → Renacimiento italiano).
    const esRevista = documento.tipo_recurso === 'revista';
    const esTomo = !!(documento.obra_titulo || documento.isbn_obra);
    const isbnsArchivo = new Set();
    if (!esRevista) {
        if (esTomo && documento.isbn) {
            // Tomo de obra: la API se consulta SOLO con el ISBN PROPIO del tomo, no con los del set
            // ni los de los otros tomos (todos aparecen en sus créditos). Si no, la API podría
            // devolver datos de otro tomo y acabarían todos con el mismo ISBN (colisión/fusión).
            for (const v of variantesISBN(documento.isbn)) isbnsArchivo.add(v);
        } else {
            for (const x of (datosBase.isbn_candidatos || [])) for (const v of variantesISBN(x)) isbnsArchivo.add(v);
            for (const v of variantesISBN(documento.isbn)) isbnsArchivo.add(v);
            for (const c of (cip?.isbns || [])) for (const v of variantesISBN(c.isbn)) isbnsArchivo.add(v);
        }
    }
    if (esRevista) { delete documento.isbn; }

    // Pasar el idioma del archivo para filtrar la búsqueda por lengua: da con la edición en
    // español/inglés/etc. antes que con ediciones en otras lenguas (caso Anna Karenina).
    // El Dewey/LC del CIP (del propio fichero) se siembra como autoridad antes que las APIs.
    // OVERRIDE sin_apis: NO se consulta a ninguna autoridad (el usuario fuerza los datos; evita que
    // un título genérico vuelva a confundirse con un homónimo). datosExtra queda vacío → no rellena.
    const datosExtra = contexto.sinApis
        ? { isbn: null, titulo: null, autores: [], sinopsis: null, editorial: null, año_edicion: null,
            idioma: null, categorias: [], dewey: null, lcc: null, portadas_remotas: [], cdu: null,
            cdu_adicionales: [], coleccion_nombre: null, coleccion_numero: null, alertas: ['Sin APIs (override manual).'] }
        // Para una revista, la CDU se razona con el nombre de la CABECERA, no con el del número («Muy Historia»,
        // no «Muy Historia nº 57 – marzo 2014»).
        : await buscarMetadatosExternos(esRevistaPura ? (tituloCabecera(documento.titulo) || documento.titulo) : documento.titulo,
            autorPrincipal, esPreprint ? null : imagen, {
            revista: esRevistaPura,
            sinCatalogos: esPreprint ? `Preprint de arXiv ${documento.arxiv_id}` : null,
            incluirSinopsis: faltaSinopsis && !esRevistaPura,
            incluirCdu: faltaCdu && !cduDeGuia,
            isbnsArchivo: [...isbnsArchivo],
            idioma: documento.idioma || null,
            cipDewey: cip?.dewey || null,
            cipLcc: cip?.lc || null,
            // DIFERIR CDU: si el ajuste «CDU sin IA» está activo (config/.env INGESTA_CDU_SIN_IA, o el switch del
            // panel en caliente), no se gasta IA en la CDU durante la ingesta (solo caché + crosswalk determinista,
            // gratis). Lo que no resuelva cae a '000' abajo y lo afina re-clasificar-cdu a reposo con el cupo gratis.
            sinIA: cduSinIAActivo(),
        });

    // JERARQUÍA DE FIABILIDAD (usuario): la AUTORIDAD (fichero.db → OL → Google Books, por ISBN) es la fuente
    // PRINCIPAL de TÍTULO y AUTORES. MANDA sobre lo derivado del CIP-regex (frágil: mal-parsea el subtítulo o
    // pega el autor al título) y sobre un título/autor NO fiable (identificador, nombre-de-fichero, artefacto).
    // Solo un título/autor de FICHERO fiable y NO-CIP (p. ej. metadatos de un EPUB) se conserva (conservador).
    const tituloNoFiable = !!(validarISBN(documento.titulo) || validarISSN(documento.titulo) || esTituloArtefacto(documento.titulo));
    // Título del fichero DESMENTIDO: la autoridad se halló por el ISBN del PROPIO fichero, dice otro título, y el
    // NOMBRE del fichero le da la razón a ella y no al de los metadatos. Dos fuentes independientes contra una: el
    // título de los metadatos es un resto de plantilla o de otro documento. Caso 10-dic: «Pagetit» (metadatos del
    // PDF) en «Neuroscience of Psychoactive Substance Use and Dependence (WHO, 2004) WW.pdf», ISBN del CIP →
    // Fichero con ese mismo título; se quedaba «Pagetit» hasta que una campaña pasara por él.
    const autoridadPorIsbnPropio = !!datosExtra.isbn && variantesISBN(datosExtra.isbn).some((v) => isbnsArchivo.has(v));
    const tituloDesmentido = autoridadPorIsbnPropio && primerValido(documento.titulo) && primerValido(datosExtra.titulo)
        && tituloDesmentidoPorNombre(documento.titulo, datosExtra.titulo, documento.nombre_archivo,
            { autores: [...(documento.autores || []), ...(datosExtra.autores || [])].filter((x) => typeof x === 'string') });
    if ((documento._cipTitulo || tituloNoFiable || tituloDesmentido || !primerValido(documento.titulo)) && datosExtra.titulo) {
        if (primerValido(documento.titulo) && documento.titulo !== datosExtra.titulo)
            documento.alertas_agente.push(`Título "${String(documento.titulo).slice(0, 50)}" sustituido por el de la autoridad (más fiable que el CIP/nombre): "${String(datosExtra.titulo).slice(0, 50)}".`);
        documento.titulo = datosExtra.titulo;
        // El subtítulo del CIP acompaña al título del CIP: al sustituir el título, se toma el subtítulo de la autoridad.
        if (documento._cipSub) documento.subtitulo = datosExtra.subtitulo || null;
    }
    // Un número de revista NO tiene autor. El «Author» de los metadatos de un PDF de revista es el maquetador, el
    // escáner o quien lo subió; se deja constancia en las alertas (no se pierde) y no se crea una ficha de autor.
    if (esRevistaPura && Array.isArray(documento.autores) && documento.autores.length) {
        documento.alertas_agente.push(`Autor(es) del fichero «${documento.autores.join('; ').slice(0, 80)}» no asignado(s): un número de revista no tiene autor.`);
        documento.autores = [];
    }
    // Lista del fichero DEPURADA antes de decidir si vale: fuera los artefactos UNO A UNO y las grafías repetidas
    // (antes solo se descartaba si lo eran TODOS, y «Canada Research Chair … Chris Eliasmith & Chris Eliasmith &
    // Charles H. Anderson & Charles H.. Anderson» dejaba cuatro autores). Lo quitado queda en las alertas.
    if (Array.isArray(documento.autores) && documento.autores.length) {
        const dep = depurarAutores(documento.autores, { esArtefacto: esAutorArtefacto });
        if (dep.descartados.length) documento.alertas_agente.push(`Autor(es) del fichero descartado(s) (artefacto o repetido): «${dep.descartados.join('»; «').slice(0, 160)}».`);
        documento.autores = dep.autores;
        // Editores, ilustradores… sacados de una mención explotada («edited by A, B», «X • Illustrated by Y»).
        if (dep.contribuciones.length) documento.contribuciones_nombres = [...(documento.contribuciones_nombres || []), ...dep.contribuciones];
    }
    const autoresNoFiables = !documento.autores || documento.autores.length === 0
        || documento.autores.every((a) => esAutorArtefacto(a));
    if (!esRevistaPura && (documento._cipAutor || autoresNoFiables) && datosExtra.autores && datosExtra.autores.length > 0) {
        if (documento.autores && documento.autores.length && String(documento.autores[0]) !== String(datosExtra.autores[0]))
            documento.alertas_agente.push(`Autor "${String(documento.autores[0]).slice(0, 40)}" sustituido por el de la autoridad: "${String(datosExtra.autores[0]).slice(0, 40)}".`);
        documento.autores = datosExtra.autores;
    }

    // Fusión CONSERVADORA: el dato del archivo manda; lo externo solo rellena huecos.
    documento.sinopsis    = primerValido(documento.sinopsis, datosExtra.sinopsis);
    documento.subtitulo   = primerValido(documento.subtitulo, datosExtra.subtitulo);

    // Editorial: excepción al conservadurismo. En los ebooks el nombre suele venir MAL (un grupo de
    // maquetación: ePubLibre…) o vacío. La COLECCIÓN lo resuelve GRATIS y fiable para muchas casas célebres
    // («Áncora y Delfín»→Destino, «Letras Hispánicas»→Cátedra…) — mejor que las APIs, que para clásicos en
    // dominio público devuelven re-editores. El nombre de colección se toma del archivo o de las APIs.
    const nombreColeccion = primerValido(documento.coleccion_nombre, datosExtra.coleccion_nombre);
    const editorialDeColeccion = editorialDeColeccionMapa(nombreColeccion);
    // Una editorial de las APIs que sea a su vez un repackager/autopublicación (DigiCat, CreateSpace…) NO
    // vale como editorial real: se descarta aquí para que nunca gane (era el caso «DigiCat» original).
    // Tampoco un nombre de una o dos letras («se», «ge», «9e»: lecturas de un logotipo), que no es una editorial.
    const editorialAPI = esEditorialFalsa(datosExtra.editorial) || (datosExtra.editorial && esNombreRuido(datosExtra.editorial))
        ? null : datosExtra.editorial;
    if (esEditorialFalsa(documento.editorial)) {
        // El archivo trae un maquetador → prioriza la editorial real: colección (gratis) > APIs.
        // Si la «editorial» externa la LEYÓ LA VISIÓN en la cubierta, no vale aquí: la cubierta de un fichero de
        // maquetador es la del maquetador (la visión leía el logotipo de ePubLibre como «Seix Barral» o «se»: 444
        // libros, medido el 30-sep). La de un catálogo (Fichero, OpenLibrary, BNE…) sí.
        const editorialReal = primerValido(editorialDeColeccion, datosExtra.editorial_de_vision ? null : editorialAPI);
        if (editorialReal) {
            const via = editorialReal === editorialDeColeccion ? ' (deducida de la colección)' : '';
            documento.alertas_agente.push(`Editorial "${documento.editorial}" sustituida por la editorial real: "${editorialReal}"${via}.`);
            documento.editorial = editorialReal;
        }
        // Si nada aporta una real, se conserva la del archivo.
    } else if (documento.editorial) {
        // Ya hay una editorial real del archivo/visión: manda (conservador); las APIs no la pisan.
        documento.editorial = primerValido(documento.editorial, editorialAPI);
    } else {
        // Sin editorial: rellena el hueco. Colección (gratis, fiable) antes que las APIs.
        const relleno = primerValido(editorialDeColeccion, editorialAPI);
        if (relleno) {
            if (relleno === editorialDeColeccion) documento.alertas_agente.push(`Editorial "${relleno}" deducida de la colección "${nombreColeccion}".`);
            documento.editorial = relleno;
        }
    }
    documento.año_edicion = primerValido(documento.año_edicion, datosExtra.año_edicion);
    // Idioma: el del fichero; si no lo trae, el de las APIs; y antes que suponer «es» a ciegas, el que diga la guía
    // de la carpeta (en una revista lo lee la visión en la portada al inspeccionarla: un PDF escaneado sin capa
    // de texto no permite detectarlo).
    documento.idioma      = primerValido(documento.idioma, datosExtra.idioma, contexto.idioma_probable, contexto.perfil?.idioma_probable) || 'es';
    // CDU por PRIORIDAD (prioridad-cdu.js): manual > impresa > BNE/BnF > clasificador (equivalencia o IA). Una
    // CDU del fichero SIN procedencia es la que infirió la visión → rango de clasificador: la de la BNE, catalogada
    // por bibliotecarios, pasa por delante. A igual rango se queda la del fichero.
    {
        const elegida = mejorCdu([
            documento.cdu ? { cdu: documento.cdu, fuente: documento.cdu_fuente || 'clasificador' } : null,
            // Si el registro de la BNE no es de ESTE libro (el título no casa: ISBN probablemente ajeno), su CDU no
            // tiene la autoridad de la BNE para este documento: cuenta como deducida.
            datosExtra.cdu ? { cdu: datosExtra.cdu, fuente: (datosExtra.cdu_fuente === 'bne' && !cduDeAutoridadFiable(documento, datosExtra)) ? 'clasificador' : (datosExtra.cdu_fuente || 'clasificador') } : null,
        ]);
        if (elegida) {
            if (documento.cdu && elegida.cdu !== documento.cdu) documento.alertas_agente.push(`CDU ${documento.cdu} sustituida por ${elegida.cdu} (${elegida.fuente}: tiene prioridad).`);
            documento.cdu = elegida.cdu;
            documento.cdu_fuente = elegida.fuente;
        }
    }
    // Red de seguridad: si la CDU quedó sin resolver (p. ej. INGESTA_CDU_SIN_IA=1 y ni caché ni crosswalk la
    // dieron), cae al cajón '000' (válido para el esquema). `re-clasificar-cdu` la afina a reposo y mueve la carpeta.
    // Una revista con CDU en la guía no está «sin resolver»: la recibe en servicio-ingesta (1ter).
    if (!primerValido(documento.cdu)) {
        documento.cdu = '000';
        if (!cduDeGuia) documento.alertas_agente.push('CDU sin resolver en la ingesta (diferida): se afinará en mantenimiento (re-clasificar-cdu).');
    }
    if (datosExtra.cdu_adicionales && datosExtra.cdu_adicionales.length > 0)
        documento.cdu_adicionales = datosExtra.cdu_adicionales;

    // Persistir los códigos de clasificación de origen (Dewey/LC) cuando son fiables: del CIP
    // del propio fichero o de una autoridad (OpenLibrary/DNB). Conservan la procedencia de la
    // CDU y permiten re-derivarla o auditarla sin volver a consultar. El archivo manda.
    documento.dewey = primerValido(documento.dewey, datosExtra.dewey);
    documento.lcc   = primerValido(documento.lcc, datosExtra.lcc);
    documento.palabras_clave = primerValido(documento.palabras_clave, datosExtra.categorias);

    // Contribuciones con ROL (traductor/ilustrador/…): se ACUMULAN de TODAS las fuentes (archivo/visión +
    // Fichero + OpenLibrary), dedup por (nombre, rol) — «más información: bien». Antes se tomaba solo una
    // fuente (primerValido), perdiendo colaboradores. motor-catalogo las resuelve a personas.
    {
        const key = (c) => `${String(c.nombre || '').trim().toLowerCase()}|${c.rol || ''}`;
        const vistos = new Set(), combinadas = [];
        for (const c of [...(documento.contribuciones_nombres || []), ...(datosExtra.contribuciones_nombres || [])]) {
            if (!c || !c.nombre || !c.rol) continue;
            const k = key(c); if (vistos.has(k)) continue; vistos.add(k); combinadas.push({ nombre: String(c.nombre).trim(), rol: c.rol });
        }
        documento.contribuciones_nombres = combinadas.length ? combinadas : documento.contribuciones_nombres;
    }
    documento.idioma_original = primerValido(documento.idioma_original, datosExtra.idioma_original);

    // Colección/serie: el archivo (metadatos Calibre / nombre) manda; la visión rellena el hueco.
    // El número se guarda como cadena (preserva romanos como "XLVII" y árabes por igual).
    // PROCEDENCIA de la colección (coleccion_fuente): la del archivo (OPF, CIP, nombre) o la de la autoridad.
    const coleccionDelArchivo = primerValido(documento.coleccion_nombre);
    documento.coleccion_nombre = primerValido(documento.coleccion_nombre, datosExtra.coleccion_nombre);
    documento.coleccion_numero = primerValido(documento.coleccion_numero, datosExtra.coleccion_numero);
    if (documento.coleccion_nombre) documento.coleccion_fuente = coleccionDelArchivo ? 'archivo' : 'autoridad';
    if (documento.coleccion_numero != null) documento.coleccion_numero = String(documento.coleccion_numero);
    // ISSN de la SERIE (Crossref) — solo si la serie que queda es la misma que lo trajo; y el DOI del libro.
    if (datosExtra.coleccion_issn && documento.coleccion_nombre === datosExtra.coleccion_nombre && !documento.coleccion_issn) {
        documento.coleccion_issn = datosExtra.coleccion_issn;
    }
    documento.doi = primerValido(documento.doi, datosExtra.doi);

    // Drop por CARPETA: el nombre de la carpeta es una agrupación EXPLÍCITA del usuario y manda
    // sobre cualquier colección deducida del archivo. El número de serie del archivo (si lo hay)
    // se conserva; si no, motor-catalogo asignará el siguiente incremental.
    //
    // EXCEPCIÓN (regla del usuario, 1-oct): si el ISBN dice que el libro es de una SERIE EDITORIAL (series.db /
    // crossref.db, local y sin IA) y la carpeta no es esa serie, manda la serie: la carpeta suele ser un paquete de
    // descarga («MIT.Press.Nonfiction.Ebook-2021-PHC») o un tema, no una colección. Se avisa en las alertas.
    // Sin carpeta y sin colección, la serie de la autoridad rellena el hueco.
    const isbnSerie = !esRevista ? primerValido(documento.isbn, datosExtra.isbn) : null;
    const serieAutoridad = isbnSerie ? elegirSerie(seriesDeAutoridad(isbnSerie, { titulo: documento.titulo }), contexto.coleccion || documento.coleccion_nombre) : null;
    if (contexto.coleccion) {
        if (serieAutoridad && !mismaSerie(serieAutoridad.nombre, contexto.coleccion)) {
            documento.coleccion_nombre = serieAutoridad.nombre;
            if (serieAutoridad.numero) documento.coleccion_numero = String(serieAutoridad.numero);
            documento.coleccion_fuente = 'autoridad';
            documento.alertas_agente = [...(documento.alertas_agente || []),
                `Colección: la carpeta «${contexto.coleccion}» no es su serie; por el ISBN es de «${serieAutoridad.nombre}».`];
        } else {
            documento.coleccion_nombre = contexto.coleccion;
            documento.coleccion_fuente = serieAutoridad ? 'autoridad' : 'carpeta';
        }
    } else if (!documento.coleccion_nombre && serieAutoridad) {
        documento.coleccion_nombre = serieAutoridad.nombre;
        if (serieAutoridad.numero && !documento.coleccion_numero) documento.coleccion_numero = String(serieAutoridad.numero);
        documento.coleccion_fuente = 'autoridad';
    }
    // Campos físicos de la BNE: el archivo digital no los tiene; las APIs tampoco los aportan.
    if (datosExtra.paginas_bne && !documento.paginas)
        documento.paginas = datosExtra.paginas_bne;
    if (datosExtra.dimensiones_bne && !documento.dimensiones)
        documento.dimensiones = datosExtra.dimensiones_bne;

    // ISBN: si una autoridad resolvió un registro, su ISBN es el canónico/indexado y manda
    // (el archivo puede traer el de otra edición no indexada — case 14). Si ninguna API
    // resolvió, vale el del archivo. Se valida el dígito de control y se descarta si es basura.
    // Las revistas no tienen ISBN propio; cualquier ISBN que retorne la API para una búsqueda
    // por título de revista es de un libro homónimo, no del número de la publicación.
    if (datosBase._isbnBloqueado) {
        // Override "sin_isbn": el documento NO tiene ISBN; nunca se le adjudica el de un homónimo.
        delete documento.isbn;
    } else if (!esRevista) {
        // TOMO de obra: manda el ISBN de ROL del propio fichero ("… (Vol. N)"), NO la API. Las
        // autoridades suelen fundir todos los tomos en una sola edición y devuelven SIEMPRE el mismo
        // ISBN (el del set o el del tomo 1), lo que volvería a colisionar/fusionar los tomos.
        const isbnCandidato = esTomo
            ? primerValido(documento.isbn, datosExtra.isbn)
            : primerValido(datosExtra.isbn, documento.isbn);
        if (isbnCandidato) {
            const isbnValido = validarISBN(isbnCandidato);
            if (isbnValido) documento.isbn = isbnValido;
            else {
                documento.alertas_agente.push(`ISBN descartado por dígito de control inválido: "${isbnCandidato}".`);
                delete documento.isbn;
            }
        } else {
            delete documento.isbn;
        }
    }

    // Revista SIN ISSN (p. ej. cubierta sin código de barras legible): intentar resolverlo por el TÍTULO
    // (Wikidata) → así el número entra en su cabecera-colección por ISSN en vez de quedar suelto.
    // Conservador: solo periódicos con ISSN registrado en Wikidata; un fallo deja la revista sin ISSN.
    // No con la guía de una tirada: la cabecera y su ISSN (ya comprobado) los aplica servicio-ingesta, y un ISSN de
    // Wikidata para el título de un número («1», «Nº 57») sería de otra publicación y además CHOCARÍA con el de la
    // guía (1ter conserva el «del fichero» ante un choque). Tampoco con un título sin letras.
    const cabeceraDeGuia = !!(contexto.perfil?.cabecera || contexto.perfil?.issn);
    if (esRevista && !documento.issn && documento.titulo && !contexto.sinApis && !cabeceraDeGuia
        && tituloBuscable(tituloCabecera(documento.titulo) || documento.titulo)) {
        const cab = tituloCabecera(documento.titulo) || documento.titulo;
        const r = await buscarISSNporTitulo(cab, { idioma: documento.idioma });
        if (r?.issn) {
            documento.issn = r.issn;
            documento.alertas_agente.push(`ISSN ${r.issn} resuelto por título vía ${r.fuente}.`);
        }
    }

    // ISSN (revistas): misma validación.
    if (documento.issn) {
        const issnValido = validarISSN(documento.issn);
        if (issnValido) documento.issn = issnValido;
        else {
            documento.alertas_agente.push(`ISSN descartado por dígito de control inválido: "${documento.issn}".`);
            delete documento.issn;
        }
    }

    // SERIE de LIBROS con ISSN de serie pero SIN nombre de colección válido (o con uno-artefacto del fichero
    // —p. ej. un DOI de Springer—): resuelve el NOMBRE AUTORITATIVO de la serie por ISSN vía Wikidata
    // («Studies in Big Data», ISSN 2197-6503) para NO nombrar la colección con el nombre críptico del
    // fichero. Conservador: solo libros, solo si falta un nombre válido y hay ISSN registrado en Wikidata;
    // un fallo deja la colección con su ISSN (recuperable). motor-catalogo 2e usa este coleccion_nombre.
    if (!esRevista && documento.issn && !contexto.sinApis
        && (!primerValido(documento.coleccion_nombre) || esTituloArtefacto(documento.coleccion_nombre))) {
        // Prueba TODOS los ISSN capturados (impreso + e-ISSN del CIP): uno puede no estar indexado y el otro sí.
        const issns = [documento.issn, ...(Array.isArray(datosBase.issn_candidatos) ? datosBase.issn_candidatos : [])];
        const r = await buscarNombreDeISSNs(issns, { idioma: documento.idioma });
        if (r?.nombre) {
            documento.coleccion_nombre = r.nombre;
            documento.alertas_agente.push(`Nombre de serie «${r.nombre}» resuelto por ISSN vía ${r.fuente}.`);
        }
    }

    // Candidatos de portada remota para que el orquestador construya imagenes[] (campo interno).
    documento._portadas_remotas = datosExtra.portadas_remotas || [];

    // Trazabilidad.
    if (datosExtra.alertas && datosExtra.alertas.length > 0) {
        documento.alertas_agente.push(...datosExtra.alertas);
    }
    if (sinopsisEpub) {
        documento.alertas_agente.push("Sinopsis conservada del archivo original (no sobrescrita).");
    }

    // Estado de verificación: completado solo si hay título, CDU y un identificador válido
    // (ISBN para libros, ISSN para revistas).
    const tieneIdentificador = !!(documento.isbn || documento.issn);
    // Si el título SIGUE siendo un ARTEFACTO tras todo el enriquecimiento (ninguna autoridad lo sustituyó —
    // p. ej. no hay ISBN que buscar), NO se da por bueno aunque tenga CDU/identificador: se marca pendiente y
    // se SEÑALA para una investigación MÁS PROFUNDA (visión del propio libro en el Conformador / revisión en el
    // panel). Cubre las alucinaciones/artefactos de la última ingesta masiva («New Page 12», «Subject: … TeAM
    // YYePG», «Hawking FM»), que antes colaban como título real.
    const tituloEsArtefacto = !documento.titulo || esTituloArtefacto(documento.titulo);
    documento.estado_verificacion =
        (documento.titulo && !tituloEsArtefacto && documento.cdu && tieneIdentificador) ? 'completado' : 'pendiente';
    if (tituloEsArtefacto) {
        documento.revision_requerida = true;   // lo prioriza la cola de revisión del panel
        documento.titulo_artefacto = true;     // señal para el Conformador: relanzar la visión del libro
        documento.alertas_agente.push(`Título no fiable ("${String(documento.titulo || '—').slice(0, 50)}"): parece un artefacto del productor/OCR, no un título real → requiere investigación más profunda (visión del libro).`);
    } else if (documento.estado_verificacion === 'pendiente') {
        documento.alertas_agente.push("Identificación incompleta (sin ISBN/ISSN o sin CDU): requiere revisión humana.");
    }

    // TÍTULO LIMPIO (utils/titulos.js): (1) sin la mención de responsabilidad pegada («…; ED. BY JOHN DAINTITH.»,
    // «… (il. N. C. Wyeth; trad. Francisco Torres Oliver)»): sus personas pasan a autores (si no hay) o a
    // colaboraciones con su rol; (2) sin MAYÚSCULAS sostenidas: la grafía de la autoridad si dice lo mismo, o Title Case.
    {
        const sep = separarMencionDelTitulo(documento.titulo, explotarMencion);
        if (sep) {
            documento.alertas_agente.push(`Mención «${sep.mencion}» separada del título.`);
            documento.titulo = sep.titulo;
            const autoresPrevios = Array.isArray(documento.autores) ? documento.autores : [];
            const nuevosAutores = sep.personas.filter((p) => p.rol === 'autor').map((p) => p.nombre);
            if (!autoresPrevios.length && nuevosAutores.length) documento.autores = nuevosAutores;
            const otras = sep.personas.filter((p) => p.rol !== 'autor');
            if (otras.length) documento.contribuciones_nombres = [...(documento.contribuciones_nombres || []), ...otras];
        }
        for (const campo of ['titulo', 'subtitulo']) {
            const cap = capitalizarTitulo(documento[campo], { autoridad: campo === 'titulo' ? datosExtra?.titulo : datosExtra?.subtitulo });
            if (cap && cap !== documento[campo]) documento[campo] = cap;
        }
        // El artículo inicial que el registro de catálogo quitó y el nombre del fichero conserva («The Austrian…»).
        if (sep || tituloEnMayusculas(datosBase?.titulo)) {
            const conArticulo = articuloDelNombre(documento.titulo, documento.nombre_archivo);
            if (conArticulo) documento.titulo = conArticulo;
        }
    }

    // ISBNs ALTERNATIVOS (otras ediciones/encuadernaciones leídas de los créditos/CIP): se PERSISTEN con
    // su rol para no perderlos — el `isbn` primario es solo uno. Quedan drillables y buscables. Se
    // construyen de los `isbns_rol` ya extraídos del fichero (fuente de archivo), excluyendo el primario.
    {
        const vistos = new Set([documento.isbn].filter(Boolean));
        const alts = Array.isArray(documento.isbns_alternativos) ? [...documento.isbns_alternativos] : [];
        for (const x of isbnsRol) {
            const v = validarISBN(x.isbn); if (!v || vistos.has(v)) continue;
            vistos.add(v);
            const a = { isbn: v, rol: (x.rol && x.rol !== 'desconocido') ? x.rol : 'otro', fuente: 'cip' };
            if (x.etiqueta) a.etiqueta = String(x.etiqueta).slice(0, 40);
            alts.push(a);
        }
        if (alts.length) documento.isbns_alternativos = alts;
    }

    // Limpieza 1: descartar campos internos de los lectores que no deben persistirse
    // (evita guardar la portada base64 completa o banderas de proceso en MongoDB).
    // OJO: _portadas_remotas lo necesita el orquestador y lo elimina él después.
    // isbn_candidatos / issn_candidatos SE PERSISTEN (todos los identificadores vistos, para búsquedas más
    // refinadas). El resto son de proceso y no se guardan.
    const CAMPOS_INTERNOS = ['cdu_impresa', 'cubierta_base64', 'imagen_adicional', 'sinopsis_nativa', 'texto_legible', '_error', 'isbn_propio', 'esFechada', 'isbns_rol', 'cip', 'comic_serie', 'muestra_paginas', '_isbnBloqueado', '_cipTitulo', '_cipAutor', '_cipSub', 'arxiv_id', 'arxiv_version', 'isbn_creditos'];
    for (const k of CAMPOS_INTERNOS) delete documento[k];
    // Un ISBN DESCARTADO (de otro libro: utils/isbn-ajeno.js) nunca se guarda, aunque alguna fuente lo devuelva.
    if (documento.isbn && (documento.isbns_descartados || []).some((x) => variantesISBN(x).includes(documento.isbn))) {
        delete documento.isbn;
    }

    // Limpieza 2: ningún campo puede quedar como undefined/null/'' (rompería el $jsonSchema).
    Object.keys(documento).forEach(k => {
        const v = documento[k];
        if (v === undefined || v === null || v === '') delete documento[k];
    });

    return documento;
}
