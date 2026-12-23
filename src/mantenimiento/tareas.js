import fs from 'fs/promises';
import path from 'path';
import { medirImagen } from '../utils/medir-imagen.js';
import { resolverPortada } from '../utils/resolver-portada.js';
import { rasterizarPaginas } from '../utils/rasterizar-pdf.js';
import { extraerMetadatosEpub } from '../utils/lector-epub.js';
import { carpetaDeDoc, webDeDoc, archivoOriginal, numeroPaginasPdf, escribirImagen, EXT_DOC, DIR_CDU, carpetaExiste, moverCarpetaConVerificacion, restaurarOriginalSiFalta, reubicarPorCdu, carpetaReflejaFicha, recolocarSegunCdu } from './util-mantenimiento.js';
import { arbolCDU } from '../utils/cdu-arbol.js';
import { buscarEnFicheroLocal } from '../utils/buscador-local.js';
import { buscarEnDNB } from '../utils/buscador-dnb.js';
import { buscarEnBNE } from '../utils/buscador-bne-sru.js';
import { huecosDesdeAutoridad, autoresConAncla, mismoNombreAutor } from '../utils/huecos-autoridad.js';
import { puedeSustituirCdu, fuenteCduDoc, rangoFuente, RANGO_CDU, cduNormalizada } from '../utils/prioridad-cdu.js';
import { buscarAutoridadPorISBN } from '../utils/autoridad-isbn.js';
import { cduDeAutoridadFiable } from '../utils/autoridad-isbn.js';
import { resolverCDU, lccACDUConTramos } from '../clasificador-cdu.js';
import { cduParaUbicar } from '../utils/cdu-moderna.js';
import { leerCIPdeImagenes } from '../agente.js';
import { calcularHashArchivo } from '../utils/hash-archivo.js';
import { parsearNombre, esTituloArtefacto } from '../utils/parsear-nombre.js';
import { resolverColeccion } from '../utils/colecciones.js';
import { buscarMetadatosExternos } from '../utils/proveedor-metadatos.js';
import { buscarSinopsis } from '../utils/completar-sinopsis.js'; // motor único de sinopsis (tarea + CLI + panel)
import { resolverObraPorIsbn } from '../utils/obra-autoridad.js';
import { validarISBN, validarISSN, variantesISBN } from '../utils/identificadores.js';
import { aRegistroLegible, escribirSidecars, resolverNombres } from '../utils/registro.js';
import { describirCDU } from '../utils/descripcion-cdu.js';
import { resolverEditorial as resolverEditorialComun } from '../utils/resolver-editorial.js';
import { resolverPersona } from '../utils/resolver-persona.js';
import { depurarAutores } from '../utils/autor-normalizar.js';
import { esAutorArtefacto, autoresSegurosDelNombre } from '../utils/parsear-nombre.js';

const ANCHO_OBJETIVO = Number(process.env.PORTADA_ANCHO_OBJETIVO || 1000);

// ¿CDU pobre? (ausente o genérica) — única condición para gastar una visión del CIP (al idle, una vez).
const cduPobre = (cdu) => !cdu || ['0', '00', '000'].includes(String(cdu).trim());
// Lee las primeras imágenes GUARDADAS de un escaneo (página de créditos = front matter) para la visión CIP.
async function leerImagenesDeDoc(doc, max = 6) {
    const carpeta = carpetaDeDoc(doc); if (!carpeta) return [];
    const out = [];
    for (const im of (doc.imagenes || []).slice(0, max)) {
        try { out.push({ data: await fs.readFile(path.join(carpeta, path.basename(im.ruta))), mimeType: 'image/jpeg' }); } catch { /* falta el fichero */ }
    }
    return out;
}

const tipoDeArchivo = (ruta) => {
    const ext = path.extname(ruta || '').toLowerCase();
    if (ext === '.epub') return 'epub';
    if (ext === '.pdf') return 'pdf';
    return EXT_DOC.includes(ext) ? 'otro-formato' : null;
};

const urlPortadaOpenLibrary = (isbn) =>
    `https://covers.openlibrary.org/b/isbn/${String(isbn).replace(/-/g, '')}-L.jpg?default=false`;

// ── Detección de documentos "degradados" (ingestados con APIs caídas) ──────────────────────
const normTit = (s) => String(s || '').toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]/g, '');

/** ¿El título es en realidad basura (nombre de archivo, identificador, artefacto o un código)? */
function tituloNoFiable(doc) {
    const t = doc.titulo || '';
    if (!t.trim()) return true;
    if (validarISBN(t) || validarISSN(t)) return true;
    if (esTituloArtefacto(t)) return true; // "C:\X.DVI", "…​.indd", "Microsoft Word - …", "Untitled"
    if (doc.nombre_archivo && normTit(t) === normTit(doc.nombre_archivo)) return true;
    if (!/\s/.test(t) && /\d/.test(t) && /[_\-.]/.test(t) && t.length > 8) return true; // "code-like"
    return false;
}

/** ¿El documento parece degradado y merece re-enriquecerse? (requiere ISBN como ancla). */
function esDegradado(doc) {
    if (!doc.isbn) return false;
    const cduMala = ['00', '0', '000'].includes(String(doc.cdu || ''));
    const apisCaidas = (doc.alertas_agente || []).some(a => /inalcanzable/i.test(a));
    const pendiente = doc.estado_verificacion === 'pendiente';
    return tituloNoFiable(doc) || cduMala || apisCaidas || pendiente;
}

// Por la puerta única de las personas (utils/resolver-persona.js): reconoce grafías («Tolkien, J.R.R.» =
// «Tolkien, J. R. R.»), latiniza y quita los artefactos y repetidos de la lista (autor-normalizar · depurarAutores).
async function resolverAutoresRef(db, nombres) {
    const out = [];
    for (const n of depurarAutores(nombres, { esArtefacto: esAutorArtefacto }).autores) {
        const r = await resolverPersona(db, n);
        if (r && !out.some((x) => String(x) === String(r._id))) out.push(r._id);
    }
    return out;
}
async function resolverEditorialRef(db, nombre) {
    return resolverEditorialComun(db, nombre);   // por nombre o grafía (utils/resolver-editorial.js)
}

/**
 * REGISTRO DE TAREAS DE MANTENIMIENTO.
 * Cada tarea: { id, version, descripcion, aplica(doc), ejecutar(doc, ctx) -> cambio|null }.
 * 'cambio' = { set?, imagenesNuevas?, alertas?, carpetaNueva? }.
 *   carpetaNueva: si la tarea movió la carpeta CDU, indicar la ruta nueva para que
 *   aplicarCambio escriba registro.json en el sitio correcto.
 * Subir 'version' fuerza re-pasar la tarea por todos los documentos.
 * Las tareas se ejecutan EN ORDEN. La cadena importa:
 *   restaurar-original (devuelve el .epub/.pdf a la carpeta si faltaba) → re-enriquecer-degradados
 *   (arregla el título) → re-clasificar-cdu (re-clasifica con el título ya bueno y mueve la carpeta,
 *   llevándose el original ya restaurado) → completar-hash-contenido (ya hay fichero que hashear)
 *   → … → regenerar-registros (reescribe los sidecars legibles al final).
 */
export const TAREAS = [

    {
        id: 'restaurar-original',
        version: 1,
        descripcion: 'Si a la carpeta le falta el .epub/.pdf, lo restaura desde Reintentos/Cuarentena antes de que las demás tareas trabajen sobre la carpeta.',
        // No aplica a escaneos ('papel': solo imágenes) ni a docs sin carpeta.
        aplica: (doc) => !!doc.ruta_base && !(doc.formatos || []).includes('papel'),
        async ejecutar(doc) {
            const carpeta = carpetaDeDoc(doc);
            let entradas;
            try { entradas = await fs.readdir(carpeta); } catch { return null; }
            if (entradas.some(n => EXT_DOC.includes(path.extname(n).toLowerCase()))) return null; // ya tiene original

            const nombres = [doc.nombre_archivo, ...(doc.archivos_originales || [])].filter(Boolean);
            const r = await restaurarOriginalSiFalta(carpeta, nombres);
            if (!r) return null; // no localizado: las demás tareas siguen con lo disponible (ISBN)
            return { alertas: [`Original restaurado por mantenimiento (${path.basename(r.origen)}).`] };
        },
    },

    {
        id: 'corregir-titulo-artefacto',
        version: 1,
        descripcion: 'Título-artefacto (C:\\…\\x.dvi, "…​.indd", "Microsoft Word - …", "Untitled") SIN ISBN: lo sustituye por el del nombre de archivo; si el nombre ES un ISBN, lo fija para que re-enriquecer-degradados (que corre después) busque el título real por autoridad en la MISMA pasada.',
        // Solo sin ISBN: los que SÍ tienen ISBN los arregla re-enriquecer-degradados (autoridad).
        aplica: (doc) => esTituloArtefacto(doc.titulo || '') && !doc.isbn && !!doc.nombre_archivo,
        async ejecutar(doc) {
            const p = parsearNombre(doc.nombre_archivo);
            const set = {};
            if (p.isbn) set.isbn = p.isbn;                                   // nombre que ES un ISBN
            else if (p.titulo && !esTituloArtefacto(p.titulo)) set.titulo = p.titulo;
            if (!set.titulo && !set.isbn) return null;
            return { set, alertas: [set.titulo
                ? `Título-artefacto "${doc.titulo}" corregido desde el nombre de archivo: "${set.titulo}".`
                : `ISBN ${set.isbn} recuperado del nombre de archivo (título "${doc.titulo}" pendiente de re-enriquecer).`] };
        },
    },

    {
        id: 're-enriquecer-degradados',
        version: 2,
        descripcion: 'Documentos con ISBN pero metadata pobre (lote con APIs caídas) o título-artefacto: re-busca por ISBN y sobrescribe título/autores/editorial basura; cae al nombre de archivo si la autoridad no responde; rellena huecos.',
        aplica: (doc) => esDegradado(doc),
        async ejecutar(doc, { db }) {
            const isbnVar = variantesISBN(doc.isbn);
            if (!isbnVar.length) return null;

            let datos;
            try {
                // CDU la resuelve re-clasificar-cdu (que corre justo después con el título ya bueno).
                datos = await buscarMetadatosExternos(doc.titulo || '', '', null, {
                    incluirSinopsis: true, incluirCdu: false, isbnsArchivo: isbnVar, idioma: doc.idioma || null,
                });
            } catch { datos = {}; }

            const garbage = tituloNoFiable(doc);
            const set = {};
            // Sobrescribe SOLO si el título actual es basura (sabemos que el registro es degradado):
            // autoridad (mejor) y, si no respondió, el título del NOMBRE DE ARCHIVO (siempre disponible).
            if (garbage && datos.titulo)        set.titulo    = datos.titulo;
            else if (garbage && doc.nombre_archivo) {
                const p = parsearNombre(doc.nombre_archivo);
                if (p.titulo && !esTituloArtefacto(p.titulo)) set.titulo = p.titulo;
            }
            if (garbage && datos.editorial)     set.editorial = await resolverEditorialRef(db, datos.editorial);
            // Autores: con título basura el registro está degradado, pero sus autores pueden ser buenos y la
            // autoridad listar MENOS (se perdían coautores). Unión si comparten alguno; sustitución si no.
            if (garbage && datos.autores?.length) {
                const actuales = doc.autores?.length
                    ? (await db.collection('autores').find({ _id: { $in: doc.autores } }, { projection: { nombre: 1 } }).toArray()).map((x) => x.nombre)
                    : [];
                const r = autoresConAncla(actuales, datos.autores, mismoNombreAutor, { protegidos: autoresSegurosDelNombre(doc.nombre_archivo) });
                if (r.modo !== 'igual') set.autores = await resolverAutoresRef(db, r.nombres);
            }
            // Huecos: TODO lo que traiga la autoridad y falte (función común; nunca sobrescribe).
            Object.assign(set, (await huecosDesdeAutoridad(db, doc, datos)).set);
            if (datos.coleccion_nombre && !doc.coleccion) {
                const ed = set.editorial || (typeof doc.editorial !== 'string' ? doc.editorial : null);
                const { _id } = await resolverColeccion(db, datos.coleccion_nombre, ed);
                set.coleccion = _id; set.coleccion_nombre = datos.coleccion_nombre;
                if (datos.coleccion_numero) set.coleccion_numero = String(datos.coleccion_numero);
            }

            if (Object.keys(set).length === 0) return null;
            return { set, alertas: ['Metadatos re-enriquecidos desde ISBN (lote degradado).'] };
        },
    },

    {
        id: 'cip-vision-escaneo',
        version: 1,
        descripcion: 'ÚLTIMO RECURSO (idle): escaneos (papel) con CDU ausente/genérica y SIN ISBN (no hay vía gratis por ISBN) → lee el bloque CIP de las páginas de créditos GUARDADAS (visión) para fijar la CDU por su Dewey/LCC/CDU IMPRESO (más fiable que inferirla) y rellenar idioma/título original. Una sola vez por doc; re-clasificar-cdu (posterior) reubica la carpeta.',
        // Solo donde NO hay alternativa gratis: papel (escaneo, sin texto), con imágenes guardadas, CDU
        // pobre y SIN ISBN (con ISBN, las fuentes gratis por ISBN ya intentan la CDU sin gastar visión).
        aplica: (doc) => (doc.formatos || []).includes('papel') && (doc.imagenes || []).length > 0 && cduPobre(doc.cdu) && !doc.isbn && !doc.obra,
        async ejecutar(doc) {
            const imgs = await leerImagenesDeDoc(doc);
            if (!imgs.length) return null;
            let cip;
            try { cip = await leerCIPdeImagenes(imgs); } catch (e) { console.warn(`   ⚠️ cip-vision falló: ${e.message}`); return null; }
            if (!cip || (!cip.dewey && !cip.lcc && !cip.cdu && !cip.isbn && !cip.idioma_original && !cip.titulo_original)) return null;
            const set = {}, alertas = [];
            // CDU: el CDU impreso manda; si no, mapear el Dewey/LCC impreso (caché→IA, se aprende).
            let cduNueva = (cip.cdu || '').trim() || null, fuente = cduNueva ? 'CIP impreso' : null;
            if (!cduNueva && (cip.dewey || cip.lcc)) {
                try { const r = await resolverCDU({ dewey: cip.dewey || null, lcc: cip.lcc || null, titulo: doc.titulo, sinopsis: doc.sinopsis }); if (r?.cdu) { cduNueva = r.cdu; fuente = r.fuente; } } catch { /* sin CDU */ }
            }
            if (cduNueva && cduNueva !== doc.cdu && puedeSustituirCdu(doc, cduNueva, fuente === 'CIP impreso' ? 'impresa' : 'clasificador')) {
                set.cdu = cduNueva;
                set.cdu_fuente = fuente === 'CIP impreso' ? 'impresa' : 'clasificador';
                if (cip.dewey) set.dewey = String(cip.dewey).trim();
                if (cip.lcc) set.lcc = String(cip.lcc).trim();
                alertas.push(`CDU fijada desde el CIP impreso del escaneo (${fuente}): ${cduNueva}.`);
            }
            if (cip.isbn && !doc.isbn) { const v = validarISBN(cip.isbn); if (v) { set.isbn = v; alertas.push(`ISBN ${v} leído del CIP impreso (visión, escaneo).`); } }
            if (cip.idioma_original && !doc.idioma_original) { set.idioma_original = String(cip.idioma_original).trim(); alertas.push('Idioma original del CIP.'); }
            if (cip.titulo_original && !doc.titulo_original) { set.titulo_original = String(cip.titulo_original).trim(); alertas.push('Título original del CIP.'); }
            if (!Object.keys(set).length) return null;
            // La CDU nueva MUEVE la carpeta aquí mismo. Antes se dejaba a re-clasificar-cdu, que solo mueve cuando SU
            // cálculo difiere del doc: con la CDU ya puesta no movía nada y la carpeta quedaba en el árbol viejo.
            let carpetaNueva = null;
            if (set.cdu) {
                const reub = await reubicarPorCdu(doc, set.cdu);
                if (reub?.set) Object.assign(set, reub.set);
                carpetaNueva = reub?.carpetaNueva || null;
                alertas.push(...(reub?.alertas || []));
            }
            return { set, alertas, carpetaNueva };
        },
    },

    {
        id: 'aplicar-cdu-bne',
        version: 1,
        descripcion: 'La CDU de la BNE (catalogada y revisada por bibliotecarios) tiene PRIORIDAD sobre la deducida (equivalencia Dewey/LCC o IA): si la BNE clasifica este ISBN de otra forma, se aplica y se MUEVE la carpeta a su árbol. Nunca toca una CDU manual ni una impresa en el propio libro, ni los tomos de una obra (comparten la de la obra). Fuente: la guardada (cdu_autoridad), el Fichero (volcado BNE) o, si falta, el catálogo en línea.',
        aplica: (doc) => doc.tipo_recurso === 'libro' && !doc.obra && !doc.cdu_manual
            && (!!doc.isbn || !!doc.cdu_autoridad) && rangoFuente(fuenteCduDoc(doc)) <= RANGO_CDU.bne,
        async ejecutar(doc) {
            // El registro de la BNE para este ISBN (Fichero → catálogo en línea). Hace falta aunque ya haya una
            // cdu_autoridad guardada: con él se comprueba que el ISBN sea de ESTE libro (el título debe casar).
            const reg = doc.isbn ? await buscarAutoridadPorISBN(variantesISBN(doc.isbn)).catch(() => null) : null;
            // Normalizada ANTES de comparar (notación moderna y religión actual: «294.3» → «24»).
            const cdu = cduNormalizada(reg?.cdu || doc.cdu_autoridad || null, doc);
            if (!cdu || !puedeSustituirCdu(doc, cdu, 'bne')) return null;
            if (reg && !cduDeAutoridadFiable(doc, reg)) {
                // El título de la BNE para este ISBN NO es el del documento: el ISBN es probablemente de OTRO libro
                // (medido: «Los caminos de la seda» con el ISBN de «Sin miedo»). No se clasifica por él; se avisa
                // y se marca para revisar. (Una CDU sin clase principal —solo auxiliares— tampoco se aplica, sin marcar.)
                if (!/^\d/.test(String(reg.cdu || '').trim())) return null;
                if (doc.isbn_sospechoso) return null;
                return {
                    set: { revision_requerida: true, isbn_sospechoso: `la BNE tiene el ISBN ${doc.isbn} como «${String(reg.titulo || '?').slice(0, 120)}»` },
                    alertas: [`ISBN ${doc.isbn} probablemente de OTRO libro: la BNE lo registra como «${String(reg.titulo || '?').slice(0, 80)}». No se aplica su CDU; revisa el ISBN.`],
                };
            }
            if (!reg && !doc.cdu_autoridad) return null;
            const reub = await reubicarPorCdu(doc, cdu);
            return {
                set: { ...(reub?.set || { cdu }), cdu_fuente: 'bne', cdu_autoridad: cdu },
                carpetaNueva: reub?.carpetaNueva || null,
                alertas: [`CDU ${doc.cdu || '∅'} → ${cdu} (BNE: catalogada por bibliotecarios; prioridad sobre la deducida).`, ...(reub?.alertas || [])],
            };
        },
    },

    {
        id: 're-clasificar-cdu',
        version: 2,
        descripcion: 'Re-clasifica la CDU con el pipeline Fichero→DNB→caché→IA y mueve los ficheros al nuevo árbol si cambió.',
        // Los tomos de una obra multivolumen NO se re-clasifican por separado: comparten la CDU de
        // la obra (un solo classmark). Su ruta va por <cdu>/obras/… y este movimiento no la entiende.
        // `cdu_manual`: el usuario fijó la CDU a mano en la ficha → es autoritativa, no se recalcula ni se pisa.
        aplica: (doc) => !doc.obra && !doc.cdu_manual,

        async ejecutar(doc, { db }) {
            const isbn = doc.isbn || null;

            // ── Paso 1: CDU de AUTORIDAD (la BNE cataloga en CDU): la guardada por «Extraer ISBN»/Enriquecedor
            //    (cdu_autoridad), la del Fichero (volcado BNE) o, si el volcado no la tiene —tiene huecos medidos,
            //    2016-2018 sobre todo—, la del catálogo en línea de la BNE. Antes que DNB/crosswalk/IA. ──────
            let cduNueva = null, cduAdicionales = [], fuente = null;
            if (doc.cdu_autoridad) { cduNueva = doc.cdu_autoridad; fuente = 'autoridad'; }
            if (!cduNueva && isbn) {
                const rec = await buscarEnFicheroLocal({ isbns: variantesISBN(isbn) });
                if (rec?.cdu) {
                    cduNueva = rec.cdu;
                    fuente = 'Fichero';
                }
            }
            if (!cduNueva && isbn) {
                const bne = await buscarEnBNE({ isbns: variantesISBN(isbn) }).catch(() => null);
                if (bne?.cdu) { cduNueva = bne.cdu; fuente = 'BNE'; }
            }

            // ── Paso 2: DNB → equivalencias_cdu cache/IA (si BNE no resolvió) ──────
            if (!cduNueva) {
                let dewey = doc.dewey || null;
                let lcc   = doc.lcc   || null;
                if (!dewey && !lcc && isbn) {
                    const infoDNB = await buscarEnDNB({ isbn });
                    if (infoDNB) { dewey = infoDNB.dewey; lcc = infoDNB.lcc; }
                }
                if (dewey || lcc) {
                    // Resolver autor: un único lookup indexado mejora la clasificación de ficción.
                    let autorNombre = null;
                    if (doc.autores?.length > 0) {
                        const autorDoc = await db.collection('autores')
                            .findOne({ _id: doc.autores[0] }, { projection: { nombre: 1 } });
                        if (autorDoc) autorNombre = autorDoc.nombre;
                    }
                    const { cdu, fuente: f } = await resolverCDU({
                        dewey, lcc,
                        categorias: doc.palabras_clave || [],
                        titulo: doc.titulo,
                        autor: autorNombre,
                        sinopsis: doc.sinopsis,
                    });
                    // DEWEY Y LCC EN DESACUERDO (25-oct): si los dos códigos del libro llevan a CLASES distintas, uno es de
                    // otro libro (medido: «What Are Gamma-Ray Bursts?», Dewey 222 = la Biblia, LCC QB471 = astronomía, y
                    // el Conformador la pasó a 27-23). Sin saber cuál, no se cambia nada: la CDU actual se queda.
                    // (Mismo criterio que Refinar CDU con los contaminados.)
                    const claseLcc = (String(lccACDUConTramos(lcc) || '').match(/^\d/) || [])[0];
                    const claseNueva = (String(cduParaUbicar(cdu) || cdu || '').match(/^\d/) || [])[0];
                    const enDesacuerdo = !!(dewey && claseLcc && claseNueva && claseLcc !== claseNueva);
                    if (cdu && cdu !== '000' && !enDesacuerdo) { cduNueva = cdu; fuente = `clasificador:${f}`; }
                }
            }

            // ── Sin resolución: mantener CDU actual ──────────────────────────────────
            if (!cduNueva) return null;
            // Normalizada antes de comparar: la de la BNE/Fichero puede venir en notación antigua («294.3» → «24»).
            cduNueva = cduNormalizada(cduNueva, doc);

            // ── Misma CDU: solo actualizar adicionales si cambiaron ──────────────────
            if (cduNueva === doc.cdu) {
                const mismos = JSON.stringify(cduAdicionales) === JSON.stringify(doc.cdu_adicionales || []);
                if (mismos) return null;
                return { set: { cdu_adicionales: cduAdicionales } };
            }

            // ── PRIORIDAD (prioridad-cdu.js): la del paso 1 es de la BNE; la de DNB/caché/IA, del clasificador.
            //    Una CDU del clasificador NUNCA sustituye a una impresa en el libro, de la BNE o manual. ────────
            const fuenteRango = /^(autoridad|Fichero|BNE)$/.test(fuente) ? 'bne' : 'clasificador';
            if (!puedeSustituirCdu(doc, cduNueva, fuenteRango)) return null;

            // ── CDU cambió: mover la carpeta (función común: verifica la copia y, si el destino es la carpeta de
            //    OTRO documento, usa una propia con sufijo — antes aquí quedaban «colisiones» sin mover). ─────────
            const reub = await reubicarPorCdu(doc, cduNueva);
            const set = { ...(reub?.set || { cdu: cduNueva }), cdu_fuente: fuenteRango };
            if (cduAdicionales.length) set.cdu_adicionales = cduAdicionales;
            return {
                set,
                carpetaNueva: reub?.carpetaNueva || null,
                alertas: [`CDU actualizada: "${doc.cdu}" → "${cduNueva}" [${fuente}].`, ...(reub?.alertas || [])],
            };
        },
    },


    {
        id: 'ubicar-segun-cdu',
        version: 1,
        descripcion: 'La carpeta debe reflejar la CDU (y el tipo) de la ficha, o buscar a mano sería imposible. Si no está en su árbol —lo dejaron así las colisiones antiguas de re-clasificar-cdu, que cambiaban la CDU en BD sin mover los ficheros—, se mueve allí; si el destino es la carpeta de OTRO documento, a una propia con sufijo. No toca miembros de colección de árbol fijo ni tomos de obra (viven en la carpeta de su colección/obra).',
        aplica: (doc) => !!doc.ruta_base && !carpetaReflejaFicha(doc),
        async ejecutar(doc) {
            const reub = await recolocarSegunCdu(doc);
            if (!reub?.set?.ruta_base || reub.set.ruta_base === doc.ruta_base) return null;
            return { set: reub.set, carpetaNueva: reub.carpetaNueva || null, alertas: [`Carpeta recolocada según la ficha (CDU ${doc.cdu}).`, ...(reub.alertas || [])] };
        },
    },

    {
        id: 'describir-cdu',
        version: 1,
        descripcion: 'DESACTIVADA: las descripciones de CDU se generan SOLO bajo demanda (al abrir el ⓘ en la ficha/dashboard) — generarlas en masa serían miles de llamadas de IA. (id/version intactos: no re-sella la cola.)',
        // Sin proactividad de IA (ver [[minimize-ai-ingestion]]). Para un backfill puntual: scripts/describir-clasificaciones.js --ejecutar.
        aplica: () => false,
        async ejecutar() { return null; },
    },

    {
        id: 'completar-sinopsis',
        version: 1,
        descripcion: 'Documentos CON ISBN y SIN sinopsis: la recupera por la cascada GRATUITA (Fichero local offline → OpenLibrary → Google Books). Sin IA. Solo rellena el hueco; jamás toca una sinopsis existente.',
        // POR QUÉ HACÍA FALTA UNA TAREA PROPIA: la sinopsis solo la rellenaba `re-enriquecer-degradados`, y su
        // condición es `esDegradado` (título no fiable, CDU genérica, APIs caídas o estado 'pendiente'). Un
        // documento LIMPIO pero sin sinopsis —el resultado típico de una ingesta sin IA— no cumple NINGUNA de
        // las cuatro, así que nunca se le buscaba: 37% del catálogo se quedaba sin sinopsis para siempre.
        // Coste: la cascada consulta PRIMERO el Fichero local (offline, gratis, sin red); solo sale a las APIs
        // lo que no esté en el volcado. Al ir por el Conformador, avanza al ralentí y no dispara límites de uso.
        aplica: (doc) => !!doc.isbn && !doc.sinopsis,
        async ejecutar(doc) {
            // Mismo motor que el backfill y la acción del panel (utils/completar-sinopsis.js): una sola
            // definición de «de dónde sale una sinopsis» para los tres consumidores.
            const { sinopsis } = await buscarSinopsis(doc);
            // OJO: el Conformador SELLA la tarea aunque devuelva null («sin bucles», conformador.js), así que un
            // documento que no encuentre sinopsis NO se reintenta por esta vía — tampoco si fue porque la API
            // estaba caída en ese momento. Para reintentar, el backfill (scripts/completar-sinopsis.js) y la
            // acción del panel, que no usan el sello y solo miran si el documento sigue sin sinopsis.
            if (!sinopsis) return null;
            return { set: { sinopsis }, alertas: ['Sinopsis recuperada por ISBN (fuentes gratuitas).'] };
        },
    },

    {
        id: 'completar-obra-por-isbn',
        version: 1,
        descripcion: 'Resuelve la obra multivolumen por su ISBN de obra (set): fija el TÍTULO de autoridad (mejor que el nombre de la carpeta del drop) y una DESCRIPCIÓN general. Una sola vez por obra.',
        // Solo tomos de obra. Modifica la OBRA (no el tomo); el primer tomo que la resuelva la rellena.
        aplica: (doc) => !!doc.obra && doc.volumen_numero != null,
        async ejecutar(doc, { db }) {
            // El isbn_obra es la autoridad del título (prevalece sobre el nombre de carpeta/fichero;
            // renombrar es seguro: la dedup de obra es por isbn_obra). Lógica compartida con la ingesta.
            const r = await resolverObraPorIsbn(db, doc.obra);
            if (!r.ok) return null; // ya resuelta, sin ancla, o API caída → otro tomo/pasada reintenta
            return { alertas: [`Obra resuelta por su ISBN de obra: "${r.titulo}".`] };
        },
    },

    {
        id: 'completar-hash-contenido',
        version: 1,
        descripcion: 'Calcula y guarda el SHA-256 del fichero original (identidad de contenido 1:1) y avisa de duplicados exactos preexistentes.',
        // Solo recursos de un único fichero: los libros escaneados (papel = varias imágenes)
        // no tienen un "original" único que hashear. Se omite si ya tiene hash.
        aplica: (doc) => !doc.hash_contenido && !(doc.formatos || []).includes('papel'),
        async ejecutar(doc, { db }) {
            const carpeta = carpetaDeDoc(doc);
            let docsEnCarpeta;
            try {
                const entradas = await fs.readdir(carpeta);
                docsEnCarpeta = entradas.filter(n => EXT_DOC.includes(path.extname(n).toLowerCase()));
            } catch {
                return null; // sin carpeta legible
            }
            if (docsEnCarpeta.length === 0) return null;
            // Carpeta multi-documento: pendiente de reingesta; hashear sería ambiguo.
            if (docsEnCarpeta.length > 1) {
                return { alertas: [`Carpeta con ${docsEnCarpeta.length} documentos: pendiente de reingesta (hash no calculado).`] };
            }

            const original = path.join(carpeta, docsEnCarpeta[0]);
            const hash = await calcularHashArchivo(original);

            // ¿Otro documento ya tiene este hash? → copia exacta preexistente en la biblioteca.
            const otro = await db.collection('biblioteca').findOne(
                { hash_contenido: hash, _id: { $ne: doc._id } },
                { projection: { _id: 1, titulo: 1 } }
            );

            // Con su HUELLA (tamaño + fecha de modificación): así se detecta si el fichero cambia después (hash-doc.js).
            const st = await fs.stat(original).catch(() => null);
            const set = { hash_contenido: hash, hash_fecha: new Date(), ...(st ? { hash_mtime: st.mtimeMs, hash_tamano: st.size } : {}) };
            if (!doc.nombre_archivo) set.nombre_archivo = docsEnCarpeta[0]; // de paso, fija el nombre
            const alertas = [];
            if (otro) {
                alertas.push(`Contenido idéntico (hash) al documento ${otro._id} ("${otro.titulo}"): duplicado exacto preexistente — revisar.`);
            }
            return { set, alertas };
        },
    },

    {
        id: 'completar-coleccion',
        version: 1,
        descripcion: 'Detecta la colección/volumen en el nombre de archivo (estilo ePubLibre) y la registra en colecciones.',
        aplica: (doc) => !doc.coleccion && !!doc.nombre_archivo,
        async ejecutar(doc, { db }) {
            const p = parsearNombre(doc.nombre_archivo);
            if (!p.coleccion_nombre) return null;
            const edId = (doc.editorial && typeof doc.editorial !== 'string') ? doc.editorial : null;
            const { _id, creada } = await resolverColeccion(db, p.coleccion_nombre, edId);
            const set = { coleccion: _id, coleccion_nombre: p.coleccion_nombre };
            if (p.coleccion_numero) set.coleccion_numero = String(p.coleccion_numero);
            const alertas = creada ? [`Nueva colección registrada: ${p.coleccion_nombre}`] : [];
            return { set, alertas };
        },
    },

    {
        id: 'completar-nombre-archivo',
        version: 1,
        descripcion: 'Rellena nombre_archivo con el nombre real del fichero en la carpeta CDU.',
        aplica: (doc) => !doc.nombre_archivo,
        async ejecutar(doc) {
            const carpeta = carpetaDeDoc(doc);
            const original = await archivoOriginal(carpeta, doc.nombre_archivo);
            if (!original) return null;
            return { set: { nombre_archivo: path.basename(original) } };
        },
    },

    {
        id: 'revisar-portada',
        version: 1,
        descripcion: 'Si la portada falta o es de baja calidad, la re-resuelve (embebida / remota / rasterizado).',
        // No se tocan los libros escaneados (formato 'papel'): su portada es la foto auténtica
        // que escaneó el usuario; no la sustituimos por una imagen remota.
        aplica: (doc) => !(doc.formatos || []).includes('papel'),
        async ejecutar(doc) {
            const carpeta = carpetaDeDoc(doc);

            // 1. Medir la portada actual.
            let anchoActual = 0;
            if (doc.portada) {
                const buf = await fs.readFile(path.join(carpeta, path.basename(doc.portada))).catch(() => null);
                const m = buf && medirImagen(buf);
                if (m) anchoActual = m.width;
            }
            if (anchoActual >= ANCHO_OBJETIVO) return null; // ya es buena

            // 2. Reunir fuentes y re-resolver.
            const original = await archivoOriginal(carpeta, doc.nombre_archivo);
            const tipo = tipoDeArchivo(original);
            let embebida = null, numPaginas = 2;
            if (tipo === 'epub') {
                embebida = (await extraerMetadatosEpub(original).catch(() => ({}))).cubierta_base64 || null;
            } else if (tipo === 'pdf') {
                numPaginas = (await numeroPaginasPdf(original)) || 2;
            }
            const remotos = doc.isbn ? [{ origen: 'openlibrary', url: urlPortadaOpenLibrary(doc.isbn) }] : [];

            const { portada } = await resolverPortada({
                tipo: tipo || 'otro-formato',
                rutas: original ? [original] : [],
                numPaginas, embebidaBase64: embebida, remotos,
            });
            if (!portada || portada.ancho <= anchoActual) return null; // no mejora

            const buffer = Buffer.from(portada.base64, 'base64');

            // 3a. Ya había portada: se sobrescribe el mismo fichero (la ruta no cambia).
            if (doc.portada) {
                await fs.writeFile(path.join(carpeta, path.basename(doc.portada)), buffer);
                return { alertas: [`Portada mejorada por mantenimiento (${anchoActual || 0}→${portada.ancho}px).`] };
            }
            // 3b. No había: se crea y se referencia.
            const { web } = await escribirImagen(carpeta, webDeDoc(doc), buffer, 'portada');
            return {
                set: { portada: web },
                imagenesNuevas: [{ ruta: web, tipo: 'portada', origen: portada.origen }],
                alertas: [`Portada añadida por mantenimiento (${portada.ancho}px).`],
            };
        },
    },

    {
        id: 'generar-sidecars-pdf',
        version: 1,
        descripcion: 'Rasteriza y guarda las 5 primeras páginas + la última de los PDF que no las tengan.',
        aplica: (doc) => Array.isArray(doc.formatos) && doc.formatos.includes('pdf'),
        async ejecutar(doc) {
            const yaPdf = (doc.imagenes || []).filter(im => /^pdf:/.test(im.origen || '')).length;
            if (yaPdf >= 6) return null; // ya tiene el juego completo

            const carpeta = carpetaDeDoc(doc);
            const original = await archivoOriginal(carpeta, doc.nombre_archivo);
            if (!original || tipoDeArchivo(original) !== 'pdf') return null;

            const numPaginas = (await numeroPaginasPdf(original)) || 5;
            const paginas = [1, 2, 3, 4, 5].filter(p => p <= numPaginas);
            if (numPaginas > 5) paginas.push(numPaginas);

            const renders = await rasterizarPaginas(original, { paginas, ancho: 1600 });
            if (!renders.length) return null; // sin poppler

            const existentes = new Set((doc.imagenes || []).map(im => im.origen));
            const web = webDeDoc(doc);
            const imagenesNuevas = [];
            for (const r of renders) {
                const origen = `pdf:${r.etiqueta}`;
                if (existentes.has(origen)) continue; // ya estaba
                const { web: rutaImg } = await escribirImagen(carpeta, web, r.buffer, r.etiqueta === 'portada' ? 'portada' : `pdfpag-${r.pagina}`);
                imagenesNuevas.push({ ruta: rutaImg, tipo: r.etiqueta === 'portada' ? 'portada' : 'otra', origen });
            }
            if (!imagenesNuevas.length) return null;
            return { imagenesNuevas, alertas: [`${imagenesNuevas.length} página(s) PDF añadidas como sidecar por mantenimiento.`] };
        },
    },

    {
        id: 'regenerar-registros',
        version: 1,
        descripcion: 'Reescribe registro.json y registro.marc.xml desde la BD (autores/editorial por nombre); va el último para reflejar la metadata y la carpeta ya finales.',
        aplica: (doc) => !!doc.ruta_base,
        async ejecutar(doc, { db }) {
            // doc ya refleja los cambios de las tareas anteriores (Object.assign en el conformador),
            // incluida la ruta_base nueva si re-clasificar-cdu movió la carpeta.
            const carpeta = carpetaDeDoc(doc);
            if (!await carpetaExiste(carpeta)) return null;
            const { autores, editorial, contribuciones } = await resolverNombres(db, doc);
            const legible = aRegistroLegible(doc, { autores, editorial, contribuciones });
            try { await escribirSidecars(carpeta, legible); } catch { /* best-effort */ }
            return null; // no cambia la BD; solo sincroniza los sidecars en disco
        },
    },
];
