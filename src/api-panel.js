import express from 'express';
import { resumenTrafico } from './utils/trafico-atlas.js';
import { resumenUsoIA } from './utils/uso-ia.js';
import { estadoSubidas } from './utils/subidas-en-curso.js';
import { ObjectId } from 'mongodb';
import { conectarDB } from './database.js';
import { configurarVigilante, estadoVigilante, estadoConformador, ejecutarCampanaAhora, ejecutarCampanaCompleta, pararCampanaCompleta, estadoDrenaje, INBOX } from './vigilante.js';
import { arbolInbox, escribirGuia, leerGuia, leerGuiaDetallada, rutaInboxSegura, normalizarPatron, NOMBRE_GUIA } from './utils/guia-ingesta.js';
import { carpetaReservada, reservaDentro } from './utils/inspeccion-auto.js';
import { estadoPreproceso, lotesPreproceso } from './preproceso.js';
import { detectarPatron, extraerCamposPorPatron } from './utils/detector-patron.js';
import { listarCampanas, guardarAjusteCampana, campanasEncendidas, fijarCampanasEncendidas } from './mantenimiento/campanas.js';
import {
    infoPapelera, contenidoPapelera, vaciarPapelera, explorarPapelera, rutaFicheroPapelera,
    listarCuarentena, reingestarCuarentena, descartarCuarentena, descartarCategoria, reingestarTodosDuplicados, reingestarCategoria, reingestarSeleccion, estadoReingestaCategoria, ingestaPorDia,
} from './utils/inspeccion.js';
import { restaurar, reciclar, reciclarCarpeta } from './utils/papelera.js';
import { normalizarDOI } from './utils/buscador-crossref.js';
import { normalizarArxiv } from './utils/arxiv-id.js';
import { variantesISBN, validarISSN } from './utils/identificadores.js';
import { verificarPasswordAdmin, firmarCompartir, firmarDescarga, validarCompartir, validar, tokenDe, hayAdminBootstrap, listarUsuarios as listarUsuariosArranque, firmarPrefijoRecursos } from './auth.js';
import { urlFirmadaRecurso, conTestigoRecurso, recursosConSesion } from './utils/sesion-recursos.js';
import { vetoDeCarpeta, esAdjuntoDeFicha, argBsdtar, entradasDescargables, EXCLUIR_SIDECARS_BSDTAR, nombresCrudosDeFicha } from './utils/descarga-carpeta.js';
import { registrarEnlace, listarEnlaces, revocarEnlace, refrescarRetirados, antiguosValenInforme, caducidadPedida } from './utils/enlaces-compartidos.js';

// La lista de enlaces retirados se lee al arrancar (validarCompartir la consulta en memoria).
refrescarRetirados();
import { registrar, ipDe, registrarVista, registrarDescarga, debeRegistrar, listarActividad, resumenActividad, actividadPorDia, usuariosDelRegistro, ultimoAccesoPorUsuario } from './utils/registro-actividad.js';
import { listarUsuariosBD, crearUsuario, editarUsuario, borrarUsuario, contarAdminsActivosBD, buscarUsuario } from './utils/usuarios-db.js';
import { compararDuplicado, resolverDuplicado } from './utils/duplicados.js';
import { lanzarIntegridad, estadoIntegridad, ultimoInformeIntegridad } from './integridad.js';
import { lanzarEmparejado, estadoEmparejado } from './utils/emparejar-portadas.js';
import { lanzarInspeccionManual, estadoInspeccionManual, aplicarInspeccionManual, descartarInspeccionManual } from './utils/inspeccion-manual.js';
import { lanzarReextraccion, estadoReextraccion, cancelarReextraccion } from './utils/reextraer-imagenes.js';
import { lanzarPortadaSospechosa, estadoPortadaSospechosa, cancelarPortadaSospechosa, desmarcarArtefactosDeDocs } from './utils/portadas-sospechosas.js';
import { listarArtefactos, retirarArtefactos } from './utils/portadas-artefacto.js';
import { lanzarRegenerarHash, estadoRegenerarHash, cancelarRegenerarHash } from './utils/hash-doc.js';
import { lanzarFusion, estadoFusion, planFusionManual } from './utils/fusionar-versiones.js';
import { versionesDeDoc, separarVersion, eliminarFicherosDeDoc } from './utils/versiones-doc.js';
import { coCapitulosDe, unirCapitulos, lanzarUnirCapitulos, estadoUnirCapitulos } from './utils/unir-capitulos.js';
import { lanzarReidentificacion, estadoReidentificacion, cancelarReidentificacion, elegirEdicion } from './utils/reidentificar-doc.js';
import { lanzarCompletarSinopsis, estadoCompletarSinopsis, cancelarCompletarSinopsis } from './utils/completar-sinopsis.js';
import { informeTexto, informeHtml } from './utils/informe-integridad.js';
import { informePlanHtml } from './utils/informe-plan.js';
import { planificarInbox } from './vigilante.js';
import { guardarPlan, listarPlanes, leerPlan } from './utils/planes-guardados.js';
import { utilidadInbox, OPERACIONES, OPERACIONES_PELIGROSAS } from './utils/utilidades-inbox.js';
import { ensayarSaneo, lanzarSaneador, estadoSaneador } from './sanear-catalogo.js';
import { purgarObra } from './utils/purga.js';
import { reprocesarDocumento, eliminarDocumento } from './utils/reproceso.js';
import { tomarTurnoConEspera } from './utils/turno-pesado.js';
import { cotejarContenido, paginasIniciales, pistasDelContenido } from './utils/contenido-ficha.js';   // «🧹 Reidentificar desde el contenido»
import { ficheroDelDoc } from './utils/hash-doc.js';
import { reordenarImagenes, eliminarImagen, anadirImagen, reemplazarImagen, anadirPortadaLote } from './utils/imagenes-doc.js';
import { asignarAutorLote, asignarContribuidorLote, asignarEditorialLote, asignarCduLote, asignarSoporteLote, asignarValoracionLote, asignarNsfwLote } from './utils/lote-metadatos.js';
import { reordenarAudios } from './utils/audios-doc.js';
import { leerLomosImagen, leerLomosRecortados, emparejarLomos, confianzaDe } from './utils/lector-lomos.js';
import { editarDocumento } from './utils/editar-doc.js';
import { editarColeccion, editarObra } from './utils/editar-grupos.js';
import { buscar as buscarIndice, buscarPalabrasClave, estadoIndice, lanzarReindexado, estadoReindexado, indexarDoc } from './utils/indice-busqueda.js';
import { descubrirEnFichero } from './utils/fichero-descubrir.js';
import { asignarColeccion, asignarObra } from './utils/agrupar-docs.js';
import { fusionarColecciones, explotarColeccion, eliminarColeccionVacia, fusionarObras, explotarObra, eliminarObraVacia, expulsarDeGrupo } from './utils/gestion-grupos.js';
import { listarAutores, fichaAutor, editarAutor, fusionarAutores, guardarFotoAutor, quitarAutorDeDocs, reasignarDocsAAutor, cambiarRolEnDocs, eliminarAutoresVacios, eliminarAutoresConAutoria, imagenesDeObras } from './utils/gestion-autores.js';
import { listarEditoriales, fichaEditorial, editarEditorial, fusionarEditoriales, borrarEditorial, guardarLogoEditorial, imagenesDeLibros, quitarEditorialDeDocs, reasignarDocsAEditorial, explotarEditorial } from './utils/gestion-editoriales.js';
import { lanzarReclasificacion, estadoReclasificacion, aplicarUltimaReclasificacion } from './utils/reclasificar-editorial.js';
import { enriquecerAutor } from './utils/enriquecer-autor.js';
import { listarUbicacionesGestion, crearUbicaciones, renombrarUbicacion, moverEstanteria, fusionarEstanteria, explotarUbicacion, eliminarUbicacion, asignarUbicacion, quitarUbicacion, ordenarEstanterias, ordenarLibros, librosDeEstanteria, registrarNfcUbicacion } from './utils/gestion-ubicaciones.js';
import { reenriquecerDoc } from './utils/reenriquecer.js';
import { investigarIdentificador, aplicarCotejo, alcanceCompartidos } from './utils/cotejo.js';
import { cduSinIAActivo, setCduSinIA, inspeccionIAActiva, setInspeccionIA, ajusteIngestaGuardado } from './utils/ajustes-ingesta.js';
import { analizarAFondo, aplicarAFondo } from './mantenimiento/enriquecer-a-fondo.js';
import { conformarAlIngerir, saludDocumento, dessellarTareas } from './mantenimiento/conformador.js';
import { conPoliticaIA, politicaIA } from './utils/politica-ia.js';
import { carpetaDeDoc, DIR_CDU, archivoOriginal } from './mantenimiento/util-mantenimiento.js';
import { spawn } from 'node:child_process';
import { readdir, stat, mkdir, rename } from 'node:fs/promises';
import { leerImagenesMobi, leerTextoMobi } from './utils/lector-mobi.js';
import { leerImagenesEpub } from './utils/lector-epub.js';
import { contarPaginasComic, leerPaginaComic } from './utils/comic-paginas.js';
import { contarPaginasDjvu, leerPaginaDjvu } from './utils/djvu.js';
import { indiceChm, paginaChmInline } from './utils/lector-chm.js';
import { leerWord } from './utils/lector-word.js';
import path from 'node:path';

const EXT_PAGINABLE = new Set(['.cbz', '.cbr', '.cb7', '.djvu', '.djv']);
import { resolverObraPorIsbn } from './utils/obra-autoridad.js';
import { reconstruirInventarioObra, MAX_TOMOS } from './utils/obras.js';
import { ultimasLineas, infoLog, purgarLog } from './utils/registro-logs.js';
import { CATEGORIAS_SCRIPTS, catalogoParaPanel, scriptPorId, construirArgv } from './utils/catalogo-scripts.js';
import { listarFichas, crearFicha, actualizarFicha, borrarFicha, entidadExiste, COL_POR_AMBITO, conMia, obtenerFicha, contarFichasDe, conEstadoDocumento } from './utils/fichas-lectura.js';
import { sanearHtml } from './utils/sanear-html.js';
import { listarSelecciones, crearSeleccion, editarSeleccion, borrarSeleccion, borrarSelecciones, fusionarSelecciones, seleccionesDeDocs, anadirDocs, quitarDocs, reemplazarDocs,
         fichaSeleccion, docsDeSeleccion, seleccionesDeDoc, conDueno, duenoDeSeleccion, contarSeleccionesDe } from './utils/selecciones.js';
import { lanzarScript, estadoEjecutor, detenerScript } from './utils/ejecutor-scripts.js';
import { setVerboso, getVerboso } from './utils/consola-timestamp.js';
import { estadoVision, configurarProveedor, probarProveedor } from './utils/vision.js';
import { resolverNombres } from './utils/registro.js';
import { sanitizarCDU } from './utils/cdu-arbol.js';
import { fuentesCopia, procesarSaneamiento, estadoSaneamiento, repararDeposito, rutaReemplazo, descartarReemplazo } from './utils/saneamiento.js';
import { describirCDU, regenerarDescripcionCDU } from './utils/descripcion-cdu.js';
import { verificacionDe } from './utils/descripcion-protegida.js';
import { describirClasificacion, descripcionVigente, regenerarDescripcionClasificacion } from './utils/descripcion-clasificacion.js';
import { altaPorISBN } from './servicio-ingesta.js';
import { descargarImagenSegura } from './utils/descarga-segura.js';
import { portadasPorTitulo } from './utils/portadas-isbn.js';
import { cotejarPortadas, elegirPortadaCandidata } from './utils/portadas-cotejo.js';
import { buscarUnISBN, iniciarLoteISBN, estadoLoteISBN } from './utils/lote-isbn.js';
import { confirmarEditorial } from './utils/confirmar-editorial.js';
import { serieCompletaDeColeccion } from './utils/serie-completa.js';
import { condicionesNsfw, conCondiciones, cuantosOcultos, docOcultoPorNsfw } from './utils/filtro-nsfw.js';
import { ocultosPorEntidad } from './utils/recuentos-ocultos.js';
import { coleccionesListas, etapasRecuento } from './utils/recuentos-colecciones.js';
import { iniciarTrabajoLote, motivoOcupado, trabajoLoteEnCurso, estadoConHistorial } from './utils/trabajos-lote.js';
import { motivoElementoProtegido } from './utils/completar-doc.js'; // qué de la carpeta no es un adjunto (M-16)

// Proyección mínima de un documento para mostrarlo como "tomo" en la vista de obra.
// `valoracion` (las estrellas, encargo 30 AE-10): las listas de tomos y números no las traían.
const PROY_VOL = { titulo: 1, volumen_titulo: 1, volumen_numero: 1, formatos: 1, isbn: 1, portada: 1, paginas: 1, tipo_recurso: 1, nsfw: 1, locked: 1, nfc: 1, valoracion: 1 };

// Estado del BORRADO MASIVO en curso (trabajo de fondo con progreso + cancelación). Vive lo que dure el
// proceso, como el de reindexado: borrar N documentos mueve N carpetas a la Papelera y eso tarda minutos.
let trabajoBorrado = { en_curso: false, total: 0, hechos: 0, eliminados: 0, fallidos: 0, cancelar: false, titulo: '', error: null };

// Raíz que puede EXPLORAR el explorador de archivos: si el doc cuelga de un árbol preservado (marcador
// `.ruta_fija`/`.transmedia` — colección transmedia o de audiolibros), sube hasta esa raíz para poder navegar
// TODA la colección; si no, la propia carpeta del documento. Confinado al árbol CDU.
async function raizExplorable(baseDir) {
    let cur = baseDir;
    for (let i = 0; i < 10; i++) {
        const tiene = await stat(path.join(cur, '.ruta_fija')).then(() => true, () => false)
            || await stat(path.join(cur, '.transmedia')).then(() => true, () => false);
        if (tiene) return cur;
        const up = path.dirname(cur);
        if (up === cur || !path.resolve(up).startsWith(path.resolve(DIR_CDU))) break;
        cur = up;
    }
    return baseDir;
}

/**
 * Lo que un invitado no debe ver bajo `raiz` (la carpeta de una colección con varios miembros): las carpetas y los
 * ficheros de las fichas ocultas por el filtro NSFW. Una sola consulta por el índice de `ruta_base` (prefijo
 * anclado). `oculta(abs)` = esa ruta es la carpeta o el fichero de una ficha oculta; `dentroDeOculta(abs)` = está
 * dentro de la carpeta de una (para no dejar entrar con `?sub=`). La raíz misma nunca se oculta entera: ahí solo
 * se quitan los ficheros de las ocultas.
 */
async function rutasOcultasBajo(db, raiz, condiciones) {
    const web = '/recursos/' + path.relative(DIR_CDU, raiz).split(path.sep).join('/');
    const prefijo = new RegExp('^' + web.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(/|$)');
    const docs = await db.collection('biblioteca').find(
        { $and: [{ ruta_base: prefijo }, { $nor: [{ $and: condiciones }] }] },
        { projection: { ruta_base: 1, nombre_archivo: 1, 'versiones.nombre_archivo': 1, adjuntos: 1, 'audios.ruta': 1, 'textos.ruta': 1, portada: 1, imagenes: 1 } }).limit(5000).toArray();
    const abs = (rutaWeb) => path.resolve(DIR_CDU, ...String(rutaWeb).replace(/^\/recursos\/?/, '').split('/'));
    // `carpetas`: la carpeta entera de una oculta (y todo lo de dentro). `entradas`: lo de PRIMER nivel de una oculta
    // dentro de su carpeta — fichero, versiones, adjuntos, pistas, textos, imágenes (descarga-carpeta·nombresCrudosDeFicha,
    // la misma regla que /descargar y /recursos: encargo 28, AC-8; antes solo el fichero y las versiones, y la carpeta
    // del adjunto de la hermana para adultos salía en la lista). Lo que cuelga de una entrada también se oculta.
    const carpetas = new Set(), entradas = new Set();
    const raizAbs = path.resolve(raiz);
    for (const d of docs) {
        const c = abs(d.ruta_base);
        if (c !== raizAbs) carpetas.add(c);
        for (const n of nombresCrudosDeFicha(d)) entradas.add(path.join(c, n));
    }
    const bajo = (r, c) => r === c || r.startsWith(c + path.sep);
    return {
        oculta: (a) => { const r = path.resolve(a); return carpetas.has(r) || entradas.has(r); },
        dentroDeOculta: (a) => { const r = path.resolve(a); return [...carpetas].some((c) => bajo(r, c)) || [...entradas].some((e) => bajo(r, e)); },
    };
}

// Ruta (en /recursos) del fichero original de un documento, SIN codificar: el front la %-codifica por
// segmentos al usarla (así funciona aunque la carpeta tenga caracteres heredados como '#', '%', espacios).
const urlArchivo = (doc) => (doc.ruta_base && doc.nombre_archivo)
    ? `${doc.ruta_base}/${doc.nombre_archivo}` : null;

// La carpeta (y el fichero) de un documento como RUTA DE RED de Windows («\\172.16.0.250\biblioteca digital\CDU\7\…»),
// para abrirla en el Explorador desde el PC. `/recursos/…` es la carpeta CDU servida; RUTA_RED_CDU es esa misma
// carpeta vista desde la red (config.js / .env). Sin RUTA_RED_CDU no se devuelve nada (el panel oculta los botones).
function rutaDeRed(doc) {
    const base = String(process.env.RUTA_RED_CDU || '').replace(/[\\/]+$/, '');
    if (!base || !doc.ruta_base || !doc.ruta_base.startsWith('/recursos/')) return {};
    const rel = doc.ruta_base.slice('/recursos/'.length).split('/').filter(Boolean);
    const carpeta = [base, ...rel].join('\\');
    return { carpeta_red: carpeta, archivo_red: doc.nombre_archivo ? `${carpeta}\\${doc.nombre_archivo}` : null };
}

// Bytes de un fichero o suma recursiva de una carpeta — para reflejar en la ficha el TAMAÑO ESPERADO de las
// descargas (el ZIP «Todo», «Solo el libro», cada adjunto). Best-effort: NUNCA lanza (un fichero que se borre
// a mitad no debe tumbar la ficha) y acota la profundidad por si un symlink crea un ciclo.
async function bytesDeRuta(p, prof = 0) {
    if (prof > 12) return 0;
    let st;
    try { st = await stat(p); } catch { return 0; }
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let ents;
    try { ents = await readdir(p, { withFileTypes: true }); } catch { return 0; }
    let total = 0;
    for (const e of ents) total += await bytesDeRuta(path.join(p, e.name), prof + 1);
    return total;
}

// Tamaños esperados de las descargas de un documento, RESPETANDO lo que ESE rol se llevaría (un invitado no
// descarga los adjuntos «solo admin» ni los sidecars registro.json/.marc.xml — que son una copia del registro).
// Un único recorrido del árbol; `total` = ZIP «Todo», `principal` = «Solo el libro», `adjuntos` = por adjunto,
// `audio` = la playlist. Devuelve null si la carpeta no existe (la UI simplemente no muestra tamaño).
async function tamanosDescarga(doc, esAdmin) {
    const baseDir = carpetaDeDoc(doc);
    if (!baseDir || !path.resolve(baseDir).startsWith(path.resolve(DIR_CDU))) return null;
    let ents;
    try { ents = await readdir(baseDir, { withFileTypes: true }); } catch { return null; }
    const adjSoloAdmin = new Set((doc.adjuntos || []).filter((a) => a.soloAdmin).map((a) => a.nombre));
    const nombresAdj = new Set((doc.adjuntos || []).map((a) => a.nombre));
    const SIDECARS = new Set(['registro.json', 'registro.marc.xml']);
    const adjuntos = {};
    let total = 0, principal = null;
    for (const e of ents) {
        const b = await bytesDeRuta(path.join(baseDir, e.name));
        if (e.name === doc.nombre_archivo) principal = b;
        if (nombresAdj.has(e.name)) adjuntos[e.name] = b;
        // Lo que ESTE rol se llevaría con «Todo (ZIP)».
        if (!esAdmin && (adjSoloAdmin.has(e.name) || SIDECARS.has(e.name))) continue;
        total += b;
    }
    // Playlist del audiolibro (que=audio): suma de las pistas, resueltas dentro de la carpeta.
    let audio = null;
    if (Array.isArray(doc.audios) && doc.audios.length) {
        const base = String(doc.ruta_base).replace(/\/$/, '');
        let s = 0;
        for (const a of doc.audios) {
            const u = String(a?.ruta || '');
            if (!u.startsWith(base + '/')) continue;
            s += await bytesDeRuta(path.join(baseDir, u.slice(base.length + 1)));
        }
        audio = s;
    }
    return { total, principal, adjuntos, audio };
}

// Descripción legible (ES/EN) de un código CDU desde 'cdu_descripciones' (clave = código saneado).
async function cduDesc(db, cdu) {
    if (!cdu) return null;
    const codigo = sanitizarCDU(cdu);
    if (!codigo) return null;
    return await db.collection('cdu_descripciones').findOne(
        { codigo }, { projection: { titulo_es: 1, descripcion_es: 1, titulo_en: 1, descripcion_en: 1 } });
}

// Resuelve un ObjectId → nombre (editorial/colección/obra…) sin reventar si falta.
async function nombrePorId(db, coleccion, id, campo = 'nombre') {
    if (!id) return null;
    const d = await db.collection(coleccion).findOne({ _id: id }, { projection: { [campo]: 1 } });
    return d ? d[campo] : null;
}

// Escapa una cadena para usarla literal dentro de una expresión regular de MongoDB.
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Tope de una selección por lista de ids en el catálogo (mismo que el de `soloIds`). Por encima se recorta
// y se AVISA (no en silencio). Para ver una colección entera sin tope, usar el filtro por `coleccion`.
const MAX_IDS_SELECCION = 5000;

// BÚSQUEDA POR CAMPOS estilo Google: «titulo:…», «autor:…», «editorial:…», «subtitulo:…», «coleccion:…»,
// «isbn:…», «issn:…» (como el modo #palabras-clave, pero por campo). Un campo puede ir NEGADO con un «-»
// delante para EXCLUIR: «titulo:Osprey -isbn:0140110925» = título contiene «Osprey» pero SIN ese ISBN. Devuelve
// {campos, camposNeg, libre}: los positivos (deben cumplirse), los negados (deben NO cumplirse) y el texto LIBRE
// restante (para el FTS normal). El valor de un campo llega HASTA el siguiente campo, así que puede llevar
// espacios: «titulo:Men at Arms autor:Windrow».
const _CAMPOS_BUSQUEDA = { titulo: 'titulo', 'título': 'titulo', title: 'titulo', autor: 'autor', autores: 'autor', author: 'autor', editorial: 'editorial', publisher: 'editorial', subtitulo: 'subtitulo', 'subtítulo': 'subtitulo', coleccion: 'coleccion', 'colección': 'coleccion', serie: 'coleccion', isbn: 'isbn', issn: 'issn' };
function parsearCamposBusqueda(q) {
    const claves = Object.keys(_CAMPOS_BUSQUEDA);
    // Marca de campo: un «-» opcional (exclusión) + la clave + «:». Se captura el signo y la clave, y el valor
    // se toma hasta la SIGUIENTE marca (o el final), localizando las marcas por posición (más robusto que split).
    const marcaRe = new RegExp('(?:^|\\s)(-?)(' + claves.join('|') + '):', 'ig');
    const marcas = [...q.matchAll(marcaRe)];
    if (!marcas.length) return { campos: {}, camposNeg: {}, libre: q };
    const campos = {}, camposNeg = {};
    const libre = q.slice(0, marcas[0].index).trim();   // lo anterior a la 1ª marca = texto libre
    for (let i = 0; i < marcas.length; i++) {
        const m = marcas[i];
        const campo = _CAMPOS_BUSQUEDA[String(m[2]).toLowerCase()];
        const desde = m.index + m[0].length;
        const hasta = i + 1 < marcas.length ? marcas[i + 1].index : q.length;
        const valor = q.slice(desde, hasta).trim();
        if (!campo || !valor) continue;
        const dest = m[1] === '-' ? camposNeg : campos;
        dest[campo] = dest[campo] ? dest[campo] + ' ' + valor : valor;
    }
    return { campos, camposNeg, libre };
}

// Condición Mongo POSITIVA de un par campo:valor (la negación la envuelve el llamador en $nor). Devuelve null si
// el campo no se reconoce. Autor/editorial resuelven el nombre → ids; isbn/issn casan por sus variantes/normalizado.
async function condicionCampoBusqueda(db, campo, valor) {
    const rxDe = (v) => ({ $regex: escapeRegex(v), $options: 'i' });
    // COMODÍN DE EXISTENCIA: «campo:*» = el campo está PRESENTE y no vacío (p. ej. «isbn:*» = tiene ISBN;
    // negado, «-isbn:*» = sin ISBN). Combinable: «coleccion:X isbn:* -isbn:YYYY» = de X, con ISBN, salvo YYYY.
    if (valor === '*') {
        if (campo === 'autor') return { 'autores.0': { $exists: true } };
        if (campo === 'editorial') return { editorial: { $exists: true, $ne: null } };
        if (campo === 'coleccion') return { coleccion: { $exists: true, $ne: null } };
        // Resto de campos = cadena presente y no vacía.
        const f = { titulo: 'titulo', subtitulo: 'subtitulo', isbn: 'isbn', issn: 'issn' }[campo];
        return f ? { [f]: { $exists: true, $nin: [null, ''] } } : null;
    }
    if (campo === 'titulo') return { $or: [{ titulo: rxDe(valor) }, { titulo_original: rxDe(valor) }, { obra_titulo: rxDe(valor) }] };
    if (campo === 'subtitulo') return { subtitulo: rxDe(valor) };
    if (campo === 'coleccion') return { coleccion_nombre: rxDe(valor) };
    if (campo === 'autor') {
        const ids = (await db.collection('autores').find({ $or: [{ nombre: rxDe(valor) }, { nombres_alternativos: rxDe(valor) }] }, { projection: { _id: 1 } }).limit(300).toArray()).map(a => a._id);
        return { autores: { $in: ids } };   // vacío → $in:[] (positivo: nada; con $nor: excluye nada — lo correcto)
    }
    if (campo === 'editorial') {
        const ids = (await db.collection('editoriales').find({ $or: [{ nombre: rxDe(valor) }, { nombres_alternativos: rxDe(valor) }] }, { projection: { _id: 1 } }).limit(300).toArray()).map(e => e._id);
        return { editorial: { $in: ids } };
    }
    if (campo === 'isbn') {
        // Un ISBN válido casa por sus DOS variantes (10/13); si no es válido (parcial), regex por los dígitos.
        const vars = variantesISBN(valor);
        // También el ISBN PROBABLE (edición sin confirmar): quien busca por el ISBN de su ejemplar debe encontrarlo.
        const cond = vars.length ? { $in: vars } : { $regex: escapeRegex(valor.replace(/[^0-9Xx]/g, '')), $options: 'i' };
        return { $or: [{ isbn: cond }, { isbn_probable: cond }] };
    }
    if (campo === 'issn') {
        const norm = validarISSN(valor);   // "NNNN-NNNC" si es válido
        return norm ? { issn: norm } : { issn: { $regex: escapeRegex(valor.replace(/[^0-9Xx-]/g, '')), $options: 'i' } };
    }
    return null;
}

// Filtros "especiales" del Dashboard → condición sobre 'biblioteca' (clic en un contador para ver
// EXACTAMENTE esos documentos en la Búsqueda). Los de obras resuelven a sus tomos vía la colección 'obras'.
const ausenteCampo = (campo) => ({ $or: [{ [campo]: { $exists: false } }, { [campo]: null }, { [campo]: '' }] });
async function filtroEspecial(db, nombre) {
    switch (nombre) {
        case 'sin_isbn':         return { tipo_recurso: 'libro', ...ausenteCampo('isbn') };
        case 'edicion_por_elegir': return { 'ediciones_candidatas.0': { $exists: true }, isbn_provisional: { $ne: true } };
        case 'isbn_provisional': return { isbn_provisional: true };
        case 'isbn_dudoso': return { isbn_dudoso: true };
        case 'sin_autor':        return { tipo_recurso: 'libro', $or: [{ autores: { $exists: false } }, { autores: { $size: 0 } }] };
        case 'sin_hash':         return ausenteCampo('hash_contenido');
        case 'sin_portada':      return ausenteCampo('portada');
        case 'cdu_generica':     return { cdu: { $in: ['00', '0', '000'] } };
        case 'pendientes':       return { estado_verificacion: 'pendiente' };
        case 'sin_coleccion':    return ausenteCampo('coleccion');
        case 'revision':         return { revision_requerida: true };
        case 'tomos_sin_numero': return { obra: { $exists: true }, $or: [{ volumen_numero: { $exists: false } }, { volumen_numero: null }] };
        case 'obras_incompletas': {
            const ids = (await db.collection('obras').find({ completa: false }, { projection: { _id: 1 } }).toArray()).map(o => o._id);
            return { obra: { $in: ids } };
        }
        case 'obras_revision': {
            const ids = (await db.collection('obras').find({ revision_requerida: true }, { projection: { _id: 1 } }).toArray()).map(o => o._id);
            return { obra: { $in: ids } };
        }
        default: return null;
    }
}

// Ajuste GLOBAL persistido (colección `ajustes`, doc _id:'guest_nsfw'): ahora NO es un permiso, sino el ESTADO
// POR DEFECTO de la casilla 🔞 del filtro de búsqueda para quien SÍ tiene permiso (lo decide el admin en
// «Usuarios»). enabled=true → la casilla arranca marcada (NSFW incluido por defecto). Cacheado 10 s.
let _guestNsfw = null, _guestNsfwTs = 0;
export async function nsfwPorDefecto() {
    if (_guestNsfw !== null && Date.now() - _guestNsfwTs < 10000) return _guestNsfw;
    // Por DEFECTO (ajuste sin configurar) → TRUE: los usuarios autorizados ven todo (incluido NSFW) por defecto;
    // el admin puede DESACTIVARLo en Mantenimiento. Si el ajuste existe, manda su valor.
    try { const d = await conectarDB().then((db) => db.collection('ajustes').findOne({ _id: 'guest_nsfw' })); _guestNsfw = d ? !!d.enabled : true; }
    catch { _guestNsfw = true; }
    _guestNsfwTs = Date.now();
    return _guestNsfw;
}

// Permiso NSFW POR USUARIO. El admin lo decide por credencial (campo `nsfw` en la colección `usuarios`); un
// invitado sin ficha en BD (de arranque .env) NO tiene permiso. Cacheado por usuario 10 s; el cache se
// invalida al crear/editar un usuario.
const _nsfwUsuario = new Map(); // usuario -> { v: bool, ts: ms }
export async function usuarioPuedeNsfw(usuario) {
    if (!usuario) return false;
    const c = _nsfwUsuario.get(usuario);
    if (c && Date.now() - c.ts < 10000) return c.v;
    let v;
    try { const u = await buscarUsuario(usuario); v = !!(u && u.nsfw); } catch { v = false; }
    _nsfwUsuario.set(usuario, { v, ts: Date.now() });
    return v;
}

// ¿Hay que OCULTAR el NSFW a esta sesión? Nunca al admin; a un invitado, salvo que TENGA permiso (individual
// o, si es de arranque, el global). `sess` = req.usuario ({usuario, rol}).
async function ocultarNsfw(sess) {
    if (!sess || sess.rol === 'admin') return false;
    return !(await usuarioPuedeNsfw(sess.usuario));
}

// NSFW para INVITADOS (guest): no ven docs marcados nsfw NI los que pertenezcan a una obra/colección
// marcada nsfw (propaga hacia abajo) — salvo que el ajuste les permita verlo. Array de condiciones a
// AND-ear, o null si no hay que ocultar nada (admin, o invitados con permiso NSFW). La REGLA vive en
// `utils/filtro-nsfw.js`, una sola para todas las lecturas que enseñan fichas (catálogo, autor, editorial,
// obra, colección, serie completa, estanterías, versiones…); aquí solo se decide QUIÉN la sufre.
async function condicionNsfwDocs(db, sess) {
    if (!(await ocultarNsfw(sess))) return null; // admin, o invitado con permiso NSFW → ve todo
    return condicionesNsfw(db);
}

// Lo que un invitado no ve de una ficha: las marcas personales del admin (`leido`, `like`) y el UID de la etiqueta
// NFC (copiarlo basta para falsificar la etiqueta). `nfc` se queda con su fecha: el libro tiene etiqueta.
function ocultarMarcasPersonales(ficha) {
    delete ficha.leido;
    delete ficha.like;
    if (ficha.nfc && typeof ficha.nfc === 'object') {
        const { uid: _uid, ...resto } = ficha.nfc;
        ficha.nfc = resto;
    }
    return ficha;
}

// ¿Está OCULTO este doc para un invitado? (nsfw propio o de su obra/colección.)
const docOcultoParaGuest = (db, doc) => docOcultoPorNsfw(db, doc);

/**
 * Guía que se GUARDA desde el Inspector: la del formulario FUSIONADA con la que ya había.
 *
 * El formulario solo maneja la acción, el alcance, el tipo probable, la colección y las acciones por fichero. Antes
 * la guía se SUSTITUÍA entera, así que cambiar la acción de una carpeta borraba lo que el formulario no enseña: su
 * patrón de nombres, sus grupos y adjuntos, las acciones por fichero no tocadas y, con la inspección con IA de
 * serie, las pistas del agente (cabecera e ISSN de una revista, CDU de materia, editorial, detalle de un desglose).
 * Reglas: lo del formulario MANDA (un campo suyo vacío = borrado); lo demás se conserva. Al editarla, la guía pasa
 * a ser TUYA: se quita origen:'agente', y el agente ya no la reescribirá. Si pones una colección a mano, se quita el
 * «sin colección» del agente (si no, la tuya se ignoraría).
 */
const CAMPOS_PERFIL_FORMULARIO = ['tipo_probable', 'coleccion'];
export function fusionarGuiaInspector(actual, entrante) {
    if (!actual) return entrante;
    const perfil = { ...(actual.perfil || {}) };
    for (const k of CAMPOS_PERFIL_FORMULARIO) delete perfil[k];
    Object.assign(perfil, entrante.perfil || {});
    delete perfil.origen;
    if (perfil.coleccion) delete perfil.sin_coleccion;
    return {
        ...actual,
        ...entrante,
        perfil,
        archivos: fusionarArchivosGuia(actual.archivos, entrante.archivos),
    };
}

/**
 * Decisiones por FICHERO (comprimidos) de una guía: se FUNDEN por nombre (L-6, encargo 12 de BiblioLud, 30-dic).
 * Antes `archivos` se sustituía entero, y el panel manda solo los ficheros que ve: en una carpeta de más de 200
 * entradas se borraban las decisiones de los que quedaron fuera de la lista. Ahora cada nombre que llega manda;
 * `null` quita la decisión de ese fichero (vuelve a su defecto); lo que no llega se conserva.
 */
export function fusionarArchivosGuia(actuales, entrantes) {
    if (!entrantes || typeof entrantes !== 'object') return actuales;
    const out = { ...(actuales || {}) };
    for (const [nombre, spec] of Object.entries(entrantes)) {
        if (spec === null) delete out[nombre];
        else out[nombre] = spec;
    }
    return out;
}

/**
 * Rutas del PANEL DE CONTROL (montadas bajo /api). Acciones de operación: vigilante, papelera,
 * cuarentena, purga de obras, ingesta por día. (Mantenimiento y estadísticas viven en app.js.)
 */
// LECTURAS SOLO PARA EL ADMINISTRADOR (28-dic, revisión externa). `autenticar` deja pasar todo GET a cualquier
// sesión (solo cierra las mutaciones), así que un invitado podía leer los REGISTROS del servidor y los NOMBRES de
// todo lo que hay en el Inbox, la Cuarentena y la Papelera. Estas rutas son del trabajo de administración (no
// del catálogo): mismo 403 que las demás rutas de admin, la forma de su respuesta para el admin no cambia.
// Se quedan abiertas a invitados las lecturas del CATÁLOGO (que ya filtran NSFW) y los indicadores agregados
// sin nombres que el panel les enseña a propósito (cabecera /estado, Dashboard). El tráfico de Atlas y el uso de IA
// pasaron a ser solo del administrador (encargo 20, U-9: «diagnósticos y mantenimiento, solo administradores»).
//  · exactas: la ruta tal cual;  · prefijos: la ruta y todo lo que cuelga de ella («/cuarentena/…»).
// Tipos de documento que admite el $jsonSchema de `biblioteca` (tipo_recurso): «🔀 Cambiar tipo» no guarda otro.
const TIPOS_RECURSO = ['libro', 'revista', 'articulo', 'apuntes', 'capitulo', 'software'];

const LECTURAS_SOLO_ADMIN = new Set([
    '/documentos/completar-sinopsis/estado', '/documentos/eliminar-lote/estado', '/isbn/lote/estado',
    '/sanear/estado', '/busqueda/reindexar/estado', '/campanas',
    '/documentos/unir-capitulos/estado',   // título e ids de la última unión (encargo 13, M-8)
    // Los demás trabajos por lotes llevan el título de la ficha en curso (también si es de adultos) — encargo 15, P-13:
    '/documentos/reextraer-imagenes/estado', '/documentos/portada-sospechosa/estado', '/documentos/regenerar-hash/estado',
    '/documentos/reidentificar-isbn/estado', '/documentos/fusionar-versiones/estado', '/emparejar-portadas/estado',
    '/editoriales/reclasificar/estado',
    // Diagnósticos (encargo 18, S-2: «el invitado no necesita ejecutar diagnósticos»): el índice de búsqueda.
    '/busqueda/estado',
    // Consumo de IA y tráfico con Atlas (encargo 20, U-9).
    '/uso-ia', '/trafico-atlas',
]);
// (Las SELECCIONES no van aquí: cada cuenta lee las suyas y el admin todas — se filtran en sus propias rutas.)
const PREFIJOS_SOLO_ADMIN = ['/compartidos', '/logs', '/inbox', '/cuarentena', '/papelera', '/saneamiento', '/isbn/', '/portadas-artefacto',
    '/integridad', '/preproceso'];   // estado e informe del diagnóstico de Integridad (S-2)
// Rutas con un id en medio.
const PATRONES_SOLO_ADMIN = [
    /^\/documentos\/[^/]+\/co-capitulos$/,   // títulos de OTRAS fichas (también de adultos): herramienta de admin (M-8)
    /^\/documentos\/[^/]+\/salud$/,          // diagnóstico de mantenimiento de una ficha (S-2; el panel ya la enseñaba solo al admin)
];

/**
 * La ruta TAL COMO LA ENRUTA EXPRESS (encargo 27, AB-3). Express casa las rutas sin distinguir mayúsculas y con la
 * barra final opcional, así que «/api/Compartidos» o «/api/uso-ia/» llegaban a su ruta de admin y la comparación
 * exacta de abajo no las reconocía. Se compara en minúsculas, sin barras finales, con las barras repetidas juntas y
 * con los %XX deshechos (si una secuencia no se puede deshacer se compara tal cual: sigue cerrada por prefijo).
 */
export function rutaNormalizadaParaVeto(ruta) {
    let r = String(ruta || '');
    try { r = decodeURIComponent(r); } catch { /* secuencia rota: se compara tal cual */ }
    r = r.toLowerCase().replace(/\/{2,}/g, '/');
    while (r.length > 1 && r.endsWith('/')) r = r.slice(0, -1);
    return r || '/';
}

/** ¿Es esta lectura (GET) solo para el administrador? Pura: la usa el middleware y se puede probar sola. */
export function lecturaSoloAdmin(rutaOriginal) {
    const ruta = rutaNormalizadaParaVeto(rutaOriginal);
    if (LECTURAS_SOLO_ADMIN.has(ruta)) return true;
    if (PATRONES_SOLO_ADMIN.some((re) => re.test(ruta))) return true;
    return PREFIJOS_SOLO_ADMIN.some((p) => (p.endsWith('/') ? ruta.startsWith(p) : ruta === p || ruta.startsWith(p + '/')));
}

/** Para las pruebas: las tres listas (exactas, prefijos, patrones). */
export const _listasSoloAdmin = { exactas: LECTURAS_SOLO_ADMIN, prefijos: PREFIJOS_SOLO_ADMIN, patrones: PATRONES_SOLO_ADMIN };

/**
 * ¿Por qué esta ficha ya no es solo «el alta que acabo de subir»? Texto del motivo, o null si se puede descartar.
 * Más de un fichero (versiones unidas a ella, varios textos) u otras fichas fundidas en ella (redirecciones que
 * apuntan aquí: fusionar versiones, unir capítulos, adjuntar el audio de un número).
 */
async function motivoParaNoDescartar(db, doc) {
    const versiones = (doc.versiones || []).filter((v) => v?.nombre_archivo).length;
    if (versiones) return `la ficha tiene ${versiones + 1} ficheros (se le ${versiones === 1 ? 'añadió una versión' : `añadieron ${versiones} versiones`})`;
    if ((doc.textos || []).length > 1) return `la ficha reúne ${doc.textos.length} ficheros`;
    const absorbidas = await db.collection('redirecciones').countDocuments({ a: doc._id }, { limit: 1 });
    if (absorbidas) return 'otra ficha se unió a esta';
    return null;
}

export function rutasPanel() {
    const r = express.Router();

    // Puerta de las lecturas de administración (ver LECTURAS_SOLO_ADMIN). Las mutaciones ya las cierra
    // `autenticar`; aquí solo los GET (y HEAD, que Express atiende con el mismo manejador).
    r.use((req, res, next) => {
        if ((req.method === 'GET' || req.method === 'HEAD') && req.usuario?.rol !== 'admin' && lecturaSoloAdmin(req.path))
            return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        next();
    });

    // Tope común de las ACCIONES POR LOTES (encargo 15, P-14): ninguna lo tenía. Cualquier POST de documentos,
    // autores o editoriales que reciba una lista `ids` más larga que LOTE_ACCION_MAX se rechaza con 413 sin hacer
    // nada. (Las selecciones tienen sus propios topes por cuenta.)
    r.use((req, res, next) => {
        if (req.method !== 'POST' || !/^\/(documentos|autores|editoriales)\//.test(req.path)) return next();
        if (req.path === '/documentos/por-ids' || req.path === '/documentos/orden') return next();   // lecturas (ordenar / ver una selección)
        const ids = req.body?.ids;
        const n = Array.isArray(ids) ? ids.length : (typeof ids === 'string' ? ids.split(',').filter(Boolean).length : 0);
        const tope = Number(process.env.LOTE_ACCION_MAX) || 5000;
        if (n > tope) return res.status(413).json({ ok: false, motivo: `demasiados documentos para una sola acción (${n}; como mucho ${tope})`, tope });
        next();
    });

    // Estado consolidado (vigilante + conformador + ajustes «CDU sin IA» e «Inspección con IA») para la cabecera y
    // la página Entrada.
    // Tráfico con Atlas de los últimos 7 días (su tope del plan gratuito: 10 GB en ventana móvil). utils/trafico-atlas.js
    // ?dias=1-90 (AE-8): el detalle por día abarca ese periodo (con horas donde se guardaron); los totales y el % siguen
    // siendo los de la ventana de 7 días de Atlas.
    r.get('/trafico-atlas', async (req, res) => {
        try { res.json({ ok: true, ...(await resumenTrafico(await conectarDB(), { dias: req.query.dias })) }); }
        catch (e) { res.status(500).json({ ok: false, error: e.message }); }
    });
    // Uso de IA por día y por origen (campañas, Conformador, ingesta, scripts): llamadas, tokens y coste de la de pago.
    // utils/uso-ia.js. `dias` (1-90, por defecto 30).
    r.get('/uso-ia', async (req, res) => {
        try {
            const dias = Math.min(90, Math.max(1, Number(req.query.dias) || 30));
            res.json({ ok: true, ...(await resumenUsoIA(await conectarDB(), { dias })) });
        } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
    });
    r.get('/estado', (req, res) => {
        // A un invitado, del Conformador solo lo que pinta el punto de la cabecera (modo y si hay una pasada manual):
        // el resto (pendientes, política de IA, pasada) es de mantenimiento (encargo 20, U-9).
        const conf = estadoConformador();
        const conformador = req.usuario?.rol === 'admin' ? conf : { modo: conf.modo, mantenimientoManual: conf.mantenimientoManual };
        res.json({ vigilante: estadoVigilante(), conformador, cduSinIA: cduSinIAActivo(), inspeccionIA: inspeccionIAActiva(), subidas: estadoSubidas() });
    });

    // Pausar / reanudar el vigilante. Body { activo: bool }.
    r.post('/vigilante', (req, res) => {
        const { activo } = req.body || {};
        if (typeof activo !== 'boolean') return res.status(400).json({ ok: false, motivo: 'falta { activo: true|false }' });
        res.json({ ok: true, ...configurarVigilante({ activo }) });
    });

    // ¿Llegó a la BD? (encargo 20, U-7): `guardado` y, si no, un aviso — tras un reinicio volvería lo de antes.
    const avisoGuardado = () => (ajusteIngestaGuardado() ? { guardado: true }
        : { guardado: false, aviso: 'No se pudo guardar en la base de datos: vale hasta el próximo reinicio.' });

    // «CDU sin IA» en la ingesta: interruptor EN CALIENTE (junto al del Vigilante). Body { activo: bool }.
    r.post('/ingesta/cdu-sin-ia', async (req, res) => {
        const { activo } = req.body || {};
        if (typeof activo !== 'boolean') return res.status(400).json({ ok: false, motivo: 'falta { activo: true|false }' });
        const cduSinIA = await setCduSinIA(activo);
        res.json({ ok: true, cduSinIA, ...avisoGuardado() });
    });

    // «Inspección con IA» de las carpetas complejas del Inbox antes de ingerirlas (agente de estructura, de serie).
    // Interruptor EN CALIENTE junto a los anteriores. Body { activo: bool }.
    r.post('/ingesta/inspeccion-ia', async (req, res) => {
        const { activo } = req.body || {};
        if (typeof activo !== 'boolean') return res.status(400).json({ ok: false, motivo: 'falta { activo: true|false }' });
        const inspeccionIA = await setInspeccionIA(activo);
        res.json({ ok: true, inspeccionIA, ...avisoGuardado() });
    });

    // Ingesta por día (gráfica). ?dias=30
    r.get('/ingesta', async (req, res) => {
        try {
            // Un invitado no cuenta lo que no puede ver (material para adultos).
            const condiciones = await condicionNsfwDocs(await conectarDB(), req.usuario);
            res.json(await ingestaPorDia(Math.min(365, Math.max(1, Number(req.query.dias) || 30)), { condiciones }));
        }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Papelera (Recycling) ──
    r.get('/papelera', async (req, res) => {
        try { res.json(await infoPapelera()); } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/papelera/contenido', async (req, res) => {
        try { res.json({ sub: req.query.sub || null, ficheros: await contenidoPapelera(req.query.sub) }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // EXPLORAR el árbol real de una subcarpeta (navegable) + DESCARGAR un fichero suelto de la Papelera. Solo
    // admin (la Papelera puede contener cualquier cosa). La descarga lleva &token= (un <a download> no manda
    // el Bearer; la puerta `autenticar` lee el token de la query).
    r.get('/papelera/explorar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json({ ok: true, ...(await explorarPapelera(req.query.sub, req.query.ruta)) });
        } catch (e) { res.status(400).json({ ok: false, motivo: e.message }); }
    });
    r.get('/papelera/fichero', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).send('solo administradores');
            const abs = rutaFicheroPapelera(req.query.sub, req.query.ruta);
            if (!abs) return res.status(400).send('ruta no permitida');
            if (!(await stat(abs).then((s) => s.isFile(), () => false))) return res.status(404).send('fichero no encontrado');
            res.download(abs, path.basename(abs));
        } catch (e) { if (!res.headersSent) res.status(500).send(e.message); }
    });
    // VACIAR (borrado DEFINITIVO): solo admin y con su contraseña, sea una subcarpeta o toda la Papelera (esta,
    // solo con `todo: true` explícito). Si algo no se pudo borrar, ok:false con el motivo (29-dic, informe §C).
    r.post('/papelera/vaciar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!(await verificarPasswordAdmin(req.body?.password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            const r2 = await vaciarPapelera(req.body?.sub ?? null, { todo: req.body?.todo === true });
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Restaurar una subcarpeta a su ubicación original (usa el manifiesto). Solo admin.
    r.post('/papelera/restaurar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!req.body?.sub) return res.status(400).json({ ok: false, motivo: 'falta la subcarpeta' });
            res.json(await restaurar(req.body.sub));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Cuarentena ──
    r.get('/cuarentena', async (req, res) => {
        try { res.json(await listarCuarentena()); } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/cuarentena/reingestar', async (req, res) => {
        try {
            // Vuelve a la carpeta del Inbox de la que salió; `pistas` opcionales { isbn, titulo, autores }.
            const r2 = await reingestarCuarentena(req.body?.id, { aSuSitio: true, pistas: req.body?.pistas || null });
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Descartar un depósito: a la Papelera (carpeta intacta) + fuera de Cuarentena. Body { id }.
    r.post('/cuarentena/descartar', async (req, res) => {
        try {
            const r2 = await descartarCuarentena(req.body?.id);
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Descartar una CATEGORÍA entera (destructivo) → exige re-confirmar la contraseña de admin.
    r.post('/cuarentena/categoria/descartar', async (req, res) => {
        const { cat, password } = req.body || {};
        if (!(await verificarPasswordAdmin(password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
        try { res.json(await descartarCategoria(cat)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Comparar un duplicado: catalogado vs entrante (tamaño/páginas/fecha/legible + recomendación).
    r.get('/cuarentena/duplicado', async (req, res) => {
        try {
            const r2 = await compararDuplicado(req.query.id);
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Resolver un duplicado. Body { id, quedarse: 'existente'|'entrante'|'ambos' }. (POST → solo admin.)
    r.post('/cuarentena/duplicado/resolver', async (req, res) => {
        try {
            const { id, quedarse } = req.body || {};
            const r2 = await resolverDuplicado(id, quedarse);
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Reingestar TODA una categoría (otros, no-identificados…) en segundo plano: cada depósito vuelve a la
    // carpeta del Inbox de la que salió. Una a la vez. Body { cat }.
    r.post('/cuarentena/categoria/reingestar', async (req, res) => {
        try {
            const r2 = await reingestarCategoria(req.body?.cat);
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/cuarentena/reingestar-seleccion', async (req, res) => {
        try {
            const r2 = await reingestarSeleccion(req.body?.ids);
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/cuarentena/categoria/reingestar/estado', (req, res) => res.json(estadoReingestaCategoria()));
    // Reprocesar TODO Cuarentena/duplicados (vuelven al Inbox; la lógica actual los resuelve sola).
    r.post('/cuarentena/duplicados/reprocesar-todos', async (req, res) => {
        try { res.json(await reingestarTodosDuplicados()); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Fuentes de "buscar copia" para sanear ilegibles (configurables en config.js / .env FUENTES_COPIA).
    r.get('/saneamiento/fuentes', (req, res) => res.json({ ok: true, fuentes: fuentesCopia() }));

    // Procesar EN LOTE (segundo plano) las copias preparadas. Body { ids:[...] }. (POST → solo admin.)
    r.post('/saneamiento/procesar', (req, res) => {
        const r2 = procesarSaneamiento(req.body?.ids);
        res.status(r2.ok ? 202 : 409).json(r2);
    });
    // Progreso del trabajo de saneamiento por lotes (para el panel).
    r.get('/saneamiento/estado', (req, res) => res.json(estadoSaneamiento()));

    // INTENTAR REPARAR el PDF roto de un depósito (qpdf). NO cataloga: deja el candidato en staging y devuelve
    // el INFORME (páginas recuperadas, bytes, sospecha de mutilación) para que lo inspecciones y decidas.
    r.post('/saneamiento/reparar', async (req, res) => {
        try { res.json(await repararDeposito(String(req.body?.id || ''))); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // DESCARTAR el candidato (reparación que no convence / copia que no valía) conservando el ORIGINAL en
    // Cuarentena. El otro «descartar» tira el depósito ENTERO; este solo deshace el intento.
    r.post('/saneamiento/descartar-reemplazo', async (req, res) => {
        try { res.json(await descartarReemplazo(String(req.body?.id || ''))); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // INSPECCIONAR el candidato reparado ANTES de decidir: sirve el PDF en staging (inline, para el visor).
    r.get('/saneamiento/reemplazo', async (req, res) => {
        try {
            const p = await rutaReemplazo(String(req.query?.id || ''));
            if (!p) return res.status(404).json({ ok: false, motivo: 'no hay candidato preparado en ese depósito' });
            res.setHeader('Content-Disposition', 'inline');
            // `dotfiles:'allow'` es IMPRESCINDIBLE: el candidato vive en la subcarpeta oculta «.reemplazo/» y
            // res.sendFile, por defecto (dotfiles:'ignore'), responde 404 a CUALQUIER ruta que contenga un
            // segmento que empiece por punto — aunque el fichero exista. Es el mismo motivo por el que el
            // estático de /recursos lo lleva puesto (para «.portadas»/«.fichas-lectura»).
            res.sendFile(p, { dotfiles: 'allow' }, (err) => {
                if (err && !res.headersSent) res.status(500).json({ ok: false, motivo: err.message });
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Integridad: proceso PESADO → se ejecuta en 2º plano y el panel sondea el progreso (así un proxy
    //    no corta la petición larga, que daba 405). POST arranca; GET /integridad/estado da fase + informe. ──
    r.post('/integridad', (req, res) => {
        // Solo administradores (S-2). La puerta de mutaciones ya no dejaba llegar aquí a un invitado; se dice igual.
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(lanzarIntegridad({ reparar: req.body?.reparar === true }));
    });
    // `ahora` (V-24): la hora del SERVIDOR, para que otro equipo con otro reloj sepa si el diagnóstico es reciente.
    r.get('/integridad/estado', (req, res) => res.json({ ...estadoIntegridad(), ahora: new Date().toISOString() }));

    // ── Emparejar PORTADAS/.opf de una carpeta del Inbox con una SELECCIÓN guardada (rescate de cubiertas que
    //    quedaron sueltas al ingerir una colección Calibre). Proceso PESADO → 2º plano + sondeo. Solo admin. ──
    r.post('/emparejar-portadas', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const sub = String(req.body?.carpeta || '').trim();
        const abs = sub ? rutaInboxSegura(INBOX, sub) : INBOX;
        if (!abs) return res.status(400).json({ ok: false, motivo: 'carpeta fuera del Inbox' });
        const seleccionId = String(req.body?.seleccion || '').trim();
        if (!seleccionId) return res.status(400).json({ ok: false, motivo: 'falta la selección de destino' });
        // aplicar=false ⇒ DRY-RUN (solo informa qué emparejaría); metadatos por defecto ON (rellena huecos del .opf).
        res.json(lanzarEmparejado({ dir: abs, seleccionId, aplicar: req.body?.aplicar === true, aplicarMeta: req.body?.metadatos !== false }));
    });
    r.get('/emparejar-portadas/estado', (req, res) => res.json(estadoEmparejado()));

    // ── RE-EXTRAER imágenes de catalogación (portada + 5+1) desde el propio fichero, sobre una selección. Proceso
    //    PESADO (rasteriza por documento) → 2º plano + sondeo + cancelación. Solo admin. `modo:'portada'` = solo la
    //    cubierta; por defecto (o 'imagenes') = portada + páginas frontales + contraportada. ──
    r.post('/documentos/reextraer-imagenes', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(lanzarReextraccion({ ids: req.body?.ids, solo5mas1: req.body?.modo !== 'portada' }));
    });
    r.get('/documentos/reextraer-imagenes/estado', (req, res) => res.json(estadoReextraccion()));
    r.post('/documentos/reextraer-imagenes/cancelar', (req, res) => res.json(cancelarReextraccion()));

    // ── PORTADA SOSPECHOSA (una imagen que es la «portada» de libros distintos): sobre una selección o un documento,
    //    modo 'quitar' | 'reextraer' (omitiendo la sospechosa) | 'texto' (primera página de texto). Solo cambia la
    //    portada (conserva las demás imágenes); lo compartido por 2+ del lote se registra como artefacto. ──
    r.post('/documentos/portada-sospechosa', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(lanzarPortadaSospechosa({ ids: req.body?.ids, modo: req.body?.modo, rango: req.body?.rango, portadaN: req.body?.portadaN, registrar: req.body?.registrar !== false }));
    });
    // «No era falsa» (P-7): quita del registro de portadas falsas las apuntadas con estos documentos.
    r.post('/documentos/portada-sospechosa/desmarcar', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try { res.json(await desmarcarArtefactosDeDocs(await conectarDB(), req.body?.ids)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // El registro de portadas falsas (lectura de admin, prefijo en PREFIJOS_SOLO_ADMIN) y quitar entradas por su id.
    r.get('/portadas-artefacto', async (req, res) => {
        try { res.json({ ok: true, artefactos: await listarArtefactos(await conectarDB(), { conRetirados: req.query.retirados === '1', limite: req.query.limite }) }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/portadas-artefacto/retirar', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const ids = (Array.isArray(req.body?.ids) ? req.body.ids : [req.body?.id]).filter(Boolean).map(String);
        if (!ids.length) return res.status(400).json({ ok: false, motivo: 'falta el id del registro' });
        try { res.json({ ok: true, retirados: await retirarArtefactos(await conectarDB(), { ids }, { motivo: 'retirada en el panel' }) }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/documentos/portada-sospechosa/estado', (req, res) => res.json(estadoPortadaSospechosa()));
    r.post('/documentos/portada-sospechosa/cancelar', (req, res) => res.json(cancelarPortadaSospechosa()));

    // ── CONFIRMAR EDITORIAL: el usuario da por buena la editorial de los documentos (tras mirar la portada, p. ej.)
    //    → `editorial_confirmada` + salen de las selecciones «Editorial sin confirmar/a revisar». Rápido (un
    //    updateMany): síncrono. {quitar:true} deshace la marca. Solo admin. ──
    r.post('/documentos/confirmar-editorial', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try {
            const db = await conectarDB();
            res.json(await confirmarEditorial(db, req.body?.ids || [], { quitar: !!req.body?.quitar, motivo: req.body?.quitar ? null : 'revisada a mano en el panel.' }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── REGENERAR HASH: recalcula el SHA-256 del fichero (tras modificarlo: quitar una página, anotarlo…) y guarda
    //    su huella. El anterior queda en hashes_anteriores. Lee el fichero entero → 2º plano. Solo admin. ──
    r.post('/documentos/regenerar-hash', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(lanzarRegenerarHash({ ids: req.body?.ids }));
    });
    r.get('/documentos/regenerar-hash/estado', (req, res) => res.json(estadoRegenerarHash()));
    r.post('/documentos/regenerar-hash/cancelar', (req, res) => res.json(cancelarRegenerarHash()));

    // ── FUSIONAR VERSIONES: los documentos elegidos son el MISMO libro → uno solo, conservando todos los ficheros
    //    como versiones (utils/fusionar-versiones.js); también formatos distintos (una ficha por libro). Solo admin. ──
    r.post('/documentos/fusionar-versiones', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(lanzarFusion({ ids: req.body?.ids, principal: req.body?.principal }));
    });
    r.get('/documentos/fusionar-versiones/estado', (req, res) => res.json(estadoFusion()));
    // El PLAN (sin tocar nada) para el diálogo: los documentos, cuál se queda y los avisos.
    r.post('/documentos/fusionar-versiones/plan', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try { res.json(await planFusionManual(await conectarDB(), req.body?.ids)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── UNIR CAPÍTULOS (utils/unir-capitulos.js): documentos que son capítulos de UN libro (se colaron uno a uno)
    //    → un solo PDF cosido con índice, los capítulos como adjunto «Capítulos/». La ficha pide los CO-CAPÍTULOS
    //    candidatos de un documento; la selección pide el PLAN (seco, síncrono) y luego lanza la unión (2º plano). ──
    r.get('/documentos/:id/co-capitulos', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            res.json(await coCapitulosDe(await conectarDB(), req.params.id));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/unir-capitulos/plan', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try {
            const { ids, titulo, forzar } = req.body || {};
            const lista = (Array.isArray(ids) ? ids : []).filter((x) => ObjectId.isValid(String(x)));
            res.json(await unirCapitulos(await conectarDB(), lista, { aplicar: false, titulo: titulo || null, forzar: !!forzar }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/unir-capitulos', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const { ids, titulo, forzar } = req.body || {};
        res.json(lanzarUnirCapitulos({ ids, titulo: titulo || null, forzar: !!forzar }));
    });
    r.get('/documentos/unir-capitulos/estado', (req, res) => res.json(estadoUnirCapitulos()));

    // ── RE-IDENTIFICAR (recuperar el ISBN del propio fichero + pivote al Fichero/APIs, SIN IA), sobre una
    //    selección. Para los miembros de colección que se catalogaron por nombre y quedaron SIN ISBN (TXtras).
    //    2º plano + sondeo + cancelación. Solo admin (crea autores/editoriales, escribe documentos). ──
    r.post('/documentos/reidentificar-isbn', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const { ids, forzar, isbnManual, conIA, cdu } = req.body || {};
        res.json(lanzarReidentificacion({ ids, forzar: !!forzar, isbnManual: isbnManual || null, conIA: !!conIA, cdu: !!cdu }));
    });
    r.get('/documentos/reidentificar-isbn/estado', (req, res) => res.json(estadoReidentificacion()));
    // ELEGIR LA EDICIÓN entre las candidatas de una identificación ambigua (ficha → «¿Cuál es tu edición?»).
    // { isbn } aplica esa edición como ISBN manual; { ninguna: true } descarta las candidatas. Solo admin.
    r.post('/documentos/:id/elegir-edicion', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try {
            const db = await conectarDB();
            res.json(await elegirEdicion(db, req.params.id, { isbn: req.body?.isbn || null, ninguna: !!req.body?.ninguna }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/reidentificar-isbn/cancelar', (req, res) => res.json(cancelarReidentificacion()));

    /**
     * BUSCAR SINOPSIS por ISBN (sin IA) para una selección o un solo documento. Mismo motor que la tarea del
     * Conformador y el backfill de consola (utils/completar-sinopsis.js).
     *   · forzar       reemplaza la sinopsis existente (por defecto solo rellena huecos)
     *   · soloFichero  solo el volcado local: cero red, cero riesgo de bloqueo por uso de las APIs
     */
    r.post('/documentos/completar-sinopsis', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const { ids, forzar, soloFichero } = req.body || {};
        res.json(lanzarCompletarSinopsis({ ids, forzar: !!forzar, soloFichero: !!soloFichero }));
    });
    r.get('/documentos/completar-sinopsis/estado', (req, res) => res.json(estadoCompletarSinopsis()));
    r.post('/documentos/completar-sinopsis/cancelar', (req, res) => res.json(cancelarCompletarSinopsis()));
    /**
     * Origen ABSOLUTO del panel, para los enlaces del informe HTML (se descarga y se abre desde el DISCO: uno
     * relativo apuntaría a file:/// y no llevaría a ninguna parte).
     *
     * Lo dice el CLIENTE (`?base=`), no el servidor, porque solo el navegador sabe por dónde entra de verdad.
     * Detrás de un proxy inverso `req.protocol` vale «http» aunque el usuario esté en https://…:4443 —Express
     * no mira X-Forwarded-Proto sin `trust proxy`— y los enlaces salían con http contra un puerto HTTPS:
     * «400 Bad Request · The plain HTTP request was sent to HTTPS port» (nginx). Adivinarlo desde aquí es
     * frágil: depende de cómo esté configurado un nginx que no controlamos.
     * Se VALIDA (solo http/https, y se queda el origen): acaba dentro de un href del fichero descargado.
     */
    const origenDelPanel = (req) => {
        const dado = String(req.query.base || '');
        if (dado) {
            try {
                const u = new URL(dado);
                if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
            } catch { /* base inservible → se cae al respaldo */ }
        }
        // Respaldo (CLI, o un cliente que no lo mande): X-Forwarded-Proto si el proxy lo pone, y si no, lo que
        // vea Express. Puede equivocarse de esquema, pero es lo único que hay sin preguntar al navegador.
        const proto = String(req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
        return `${proto}://${req.get('host')}`;
    };

    // Informe DETALLADO del último diagnóstico, en HTML (para trabajarlo: ramas desplegables + enlace a la
    // ficha de cada documento) o en texto plano (para archivarlo y compararlo con el del mes que viene).
    // NO vuelve a ejecutar nada: rinde el informe que ya está en memoria (con las listas COMPLETAS, que el
    // sondeo de progreso no manda). Solo admin: es un volcado de la estructura entera del archivo.
    const servirInforme = (html) => (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).type('text/plain').send('Solo administradores.');
        const inf = ultimoInformeIntegridad();
        if (!inf) return res.status(404).type('text/plain').send('No hay ningún diagnóstico ejecutado en esta sesión. Pulsa «Diagnosticar» primero.');
        const sello = new Date(inf.ts).toISOString().slice(0, 16).replace(/[:T]/g, '-');
        const base = html ? origenDelPanel(req) : '';
        res.type(html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8')
            .set('Content-Disposition', `attachment; filename="integridad-${sello}.${html ? 'html' : 'txt'}"`)
            .send(html ? informeHtml(inf, { base }) : informeTexto(inf));
    };
    r.get('/integridad/informe.html', servirInforme(true));
    r.get('/integridad/informe.txt', servirInforme(false));

    /**
     * EXPLORAR una carpeta del árbol CDU (solo lectura). Existe para que TODA ruta del informe de integridad
     * sea abrible: el usuario quiere entrar en las 160 «ramas vacías» y comprobar con sus ojos que están
     * vacías, y una ruta que no se puede abrir no sirve de nada.
     *
     * ¿Por qué un endpoint y no enlazar a /recursos? Porque `express.static` NO lista directorios (eso es
     * serve-index, que no está montado) y /recursos es PÚBLICO: activar el listado ahí dejaría la biblioteca
     * entera navegable por cualquiera que llegue al NAS. Aquí se lista bajo sesión de ADMIN y sin servir un
     * solo byte de contenido (solo nombres y tamaños; los ficheros los sigue sirviendo /recursos).
     */
    r.get('/carpeta', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const web = String(req.query.ruta || '');
            const rel = web.startsWith('/recursos/') ? web.slice('/recursos/'.length) : web;
            // Blindaje: se resuelve contra la raíz y se comprueba con `path.relative` que no se sale con «..».
            // (No con `startsWith`: path.resolve normaliza los separadores y comparar cadenas a pelo mezcla
            //  «/» con «\» y rechaza rutas legítimas — o peor, acepta «CDU-otro» como si fuera «CDU».)
            const raiz = path.resolve(DIR_CDU);
            const abs = path.resolve(raiz, ...rel.split('/').filter(Boolean));
            const dentro = path.relative(raiz, abs);
            if (dentro.startsWith('..') || path.isAbsolute(dentro)) return res.status(400).json({ ok: false, motivo: 'ruta fuera del árbol CDU' });
            const st = await stat(abs).catch(() => null);
            if (!st || !st.isDirectory()) return res.status(404).json({ ok: false, motivo: 'la carpeta no existe' });
            const t = await arbolInbox(DIR_CDU, { desde: abs, profundidad: 4 });
            res.json({ ok: true, ruta: web, arbol: t.hijos, truncado: t.truncado });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Campañas de fondo (backfill autorreparable al reposo): listar estado+config+pendientes,
    //    ajustar (activa/lote/cada-N-min) y disparar una tanda ahora. Config y disparo = solo admin. ──
    r.get('/campanas', async (req, res) => {
        try {
            const db = await conectarDB();
            res.json({ ok: true, campanas: await listarCampanas(db), drenaje: estadoDrenaje(), encendidas: await campanasEncendidas(db) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Interruptor GENERAL (todas a la vez). Declarada ANTES de '/campanas/:id' para que «encendidas» no se tome por un id.
    r.post('/campanas/encendidas', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        // Un booleano o nada (encargo 20, U-4): antes «"false"», 0 o null las ENCENDÍAN todas.
        if (typeof req.body?.encendidas !== 'boolean') return res.status(400).json({ ok: false, motivo: 'encendidas: true o false' });
        try { res.json(await fijarCampanasEncendidas(await conectarDB(), req.body.encendidas)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/campanas/:id', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const r2 = await guardarAjusteCampana(await conectarDB(), req.params.id, req.body || {});
            res.status(r2.ok ? 200 : (r2.codigo || 400)).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/campanas/:id/ejecutar', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const r2 = ejecutarCampanaAhora(req.params.id);
        res.status(r2.ok ? 202 : (r2.codigo || 409)).json(r2);
    });
    // Backfill COMPLETO (drena la campaña hasta 0 en 2º plano) y su detención.
    r.post('/campanas/:id/completar', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const r2 = ejecutarCampanaCompleta(req.params.id);
        res.status(r2.ok ? 202 : (r2.codigo || 409)).json(r2);
    });
    r.post('/campanas/completar/detener', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(pararCampanaCompleta());
    });

    // ── Visión (rotación multi-proveedor): estado, activar/desactivar y PROBAR una clave. Solo admin.
    //    No expone secretos (solo enmascarados). Las claves se gestionan en .env (numeradas). ──
    r.get('/vision/proveedores', async (req, res) => {
        try { if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json({ ok: true, proveedores: await estadoVision() }); } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/vision/proveedor', async (req, res) => {
        try { if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await configurarProveedor(req.body?.id, { enabled: req.body?.enabled === true })); } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/vision/probar', async (req, res) => {
        try { if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await probarProveedor(req.body?.id)); } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Sanear catálogo: re-deriva con el pipeline actual (re-home #, portadas, re-clasificar). admin. ──
    r.post('/sanear', async (req, res) => {        // DRY-RUN (diagnóstico): síncrono y rápido
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            // Uno a la vez (V-20) y guardado como último ensayo en /sanear/estado (V-11).
            const inf = await ensayarSaneo();
            if (inf?.ok === false) return res.status(inf.codigo || 409).json({ ok: false, motivo: inf.motivo });
            res.json({ ok: true, ...inf });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/sanear/ejecutar', (req, res) => {     // EJECUTA en 2º plano (puede tardar / usar IA)
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(lanzarSaneador({ reclasificar: req.body?.reclasificar === true }));
    });
    r.get('/sanear/estado', (req, res) => res.json(estadoSaneador()));

    // ── NSFW por defecto en el filtro: estado por defecto de la casilla 🔞 para quien tiene permiso (conmutar
    //    solo admin). Ya NO es un permiso: el permiso lo decide el admin por usuario en «Usuarios». ──
    r.get('/ajustes/guest-nsfw', async (req, res) => {
        try { res.json({ ok: true, enabled: await nsfwPorDefecto() }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/ajustes/guest-nsfw', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try {
            const enabled = !!req.body?.enabled;
            const db = await conectarDB();
            await db.collection('ajustes').updateOne({ _id: 'guest_nsfw' }, { $set: { enabled } }, { upsert: true });
            _guestNsfw = enabled; _guestNsfwTs = Date.now();   // refrescar caché al instante
            res.json({ ok: true, enabled });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Búsqueda (índice FTS local): estado + reconstrucción en 2º plano (con progreso, sin 405). El
    //    índice se mantiene solo al ingerir/editar/borrar; reindexar es para la 1ª carga o una recuperación. ──
    r.get('/busqueda/estado', async (req, res) => {
        try { res.json({ ok: true, indice: await estadoIndice(), trabajo: estadoReindexado() }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/busqueda/reindexar', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try { res.json(lanzarReindexado(await conectarDB())); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/busqueda/reindexar/estado', (req, res) => res.json(estadoReindexado()));

    // ── Purga de obra multivolumen (simulación por defecto; ejecutar:true aplica) ──
    //    Por `id` (lo seguro) o por `clave`; con una clave que casa con varias obras se niega y las lista. Ejecutarla
    //    borra la obra y TODOS sus tomos: pide la contraseña de administrador (encargo 16 de BiblioLud, Q-15).
    r.post('/obras/purgar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const { clave, ejecutar, id } = req.body || {};
            if (!clave && !id) return res.status(400).json({ ok: false, motivo: 'falta { id } o { clave: isbn_obra|título }' });
            if (ejecutar === true && !(await verificarPasswordAdmin(req.body?.password))) {
                return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            }
            const db = await conectarDB();
            res.json(await purgarObra(db, String(clave || ''), { ejecutar: ejecutar === true, id: id || null }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Re-consultar a la autoridad el título/sinopsis de una obra por su isbn_obra (botón del panel).
    r.post('/obras/requery', async (req, res) => {
        try {
            const id = req.body?.id;
            if (!id || !ObjectId.isValid(id)) return res.status(400).json({ ok: false, motivo: 'falta { id } válido' });
            const db = await conectarDB();
            // `soloPropuesta: true` → no escribe: enseña el título y la descripción que pondría (Q-12).
            res.json(await resolverObraPorIsbn(db, new ObjectId(id), { force: true, soloPropuesta: req.body?.soloPropuesta === true }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Logs (vista en vivo + tamaño + purga) ──
    r.get('/logs', (req, res) => res.json({ lineas: ultimasLineas(Math.min(2000, Math.max(20, Number(req.query.n) || 400))) }));
    r.get('/logs/info', (req, res) => res.json({ ...infoLog(), verbose: getVerboso() }));
    r.post('/logs/purgar', async (req, res) => {
        const { dias, todo, conRotadas, password } = req.body || {};
        // Vaciarlo ENTERO borra la única constancia de lo que pasó (y de las llamadas de pago): pide la contraseña
        // (encargo 21, V-18). Recortar a N días, no.
        if (todo === true && !(await verificarPasswordAdmin(password))) {
            return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
        }
        res.json(purgarLog({ dias, todo: todo === true, conRotadas: conRotadas === true }));
    });
    // Verbosidad del log: OFF = simple (titulares + resúmenes + avisos); ON = detallado. Solo admin.
    r.post('/logs/verbose', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        setVerboso(req.body?.verbose === true);
        res.json({ ok: true, verbose: getVerboso() });
    });

    // ── Ejecutar SCRIPTS de mantenimiento desde el panel (Mantenimiento) ──
    // Lista blanca en catalogo-scripts.js: el cliente manda un `id` + valores, NUNCA una ruta ni un comando.
    // El argv se construye aquí (array → spawn sin shell) y la salida va al visor de logs. Solo admin; y si es
    // APLICAR (no dry-run), se re-confirma la contraseña de admin, como el resto de acciones destructivas.
    r.get('/scripts', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json({ ok: true, categorias: CATEGORIAS_SCRIPTS, scripts: catalogoParaPanel() });
    });
    r.get('/scripts/estado', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        res.json(estadoEjecutor());
    });
    r.post('/scripts/ejecutar', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const { id, valores, aplicar, password } = req.body || {};
        const script = scriptPorId(id);
        if (!script) return res.status(400).json({ ok: false, motivo: 'script no permitido' });
        // APLICAR (de verdad) exige contraseña; los scripts SIN modo de aplicación (diagnóstico / reconstrucción
        // derivada) se ejecutan sin ella. Un script con `aplica` que se lanza en dry-run tampoco la pide.
        const esAplicar = !!aplicar && !!script.aplica;
        // `pideClave`: los que escriben sin tener ensayo (setup-mongo) la piden siempre (V-16).
        if ((esAplicar || script.pideClave) && !(await verificarPasswordAdmin(password))) {
            return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
        }
        const armado = construirArgv(script, valores, esAplicar);
        if (!armado.ok) return res.status(400).json({ ok: false, motivo: armado.motivo });
        const r0 = lanzarScript({ id: script.id, argv: armado.argv, aplicar: esAplicar, valores: valores && typeof valores === 'object' ? valores : null });
        if (!r0.ok) return res.status(409).json(r0);
        res.json({ ok: true, aplicar: esAplicar, argv: armado.argv });
    });
    r.post('/scripts/detener', (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        const r0 = detenerScript({ forzar: req.body?.forzar === true });
        if (r0.codigo) return res.status(r0.codigo).json(r0);
        res.json(r0);
    });

    // Lista de obras (con su estado de completitud) para el panel.
    r.get('/obras', async (req, res) => {
        try {
            const db = await conectarDB();
            const filtroObras = await ocultarNsfw(req.usuario) ? { nsfw: { $ne: true } } : {};
            const obras = await db.collection('obras')
                .find(filtroObras, { projection: { titulo: 1, isbn_obra: 1, total_volumenes: 1, volumenes_presentes: 1, completa: 1, revision_requerida: 1, nsfw: 1, valoracion: 1 } })
                .sort({ revision_requerida: -1, completa: 1, titulo: 1 }).limit(500).toArray();
            // Hasta 3 portadas de tomos (para la cubierta apilada / previsualización).
            const portO = obras.length ? await db.collection('biblioteca').aggregate([
                { $match: { obra: { $in: obras.map(o => o._id) }, portada: { $exists: true, $ne: null } } },
                { $group: { _id: '$obra', portadas: { $push: '$portada' } } },
            ]).toArray() : [];
            const mapaP = new Map(portO.map(x => [String(x._id), (x.portadas || []).slice(0, 3)]));
            res.json(obras.map(o => { const ps = mapaP.get(String(o._id)) || []; return { ...o, _id: String(o._id), portada: ps[0] || null, portadas: ps }; }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Búsqueda + navegación del catálogo (página "Búsqueda"). Sin `q` = navegar todo (recientes).
    // Filtros: q (título/subtítulo/obra/colección/palabras_clave/nombre_archivo/ISBN/ISSN + autor/editorial
    // por nombre), tipo (libro|revista), cdu (prefijo), orden (reciente|titulo|antiguo). Paginado (24).
    // Devuelve fichas mínimas con autores ya resueltos (vía $lookup) para pintar tarjetas con portada.
    // Handler del catálogo. Registrado en GET y POST: con selecciones GRANDES (miles de ids en «Mostrar
    // selección») la URL del GET revienta el límite (414 URI Too Long), así que el cliente manda los `ids` por
    // POST en el body (el resto de filtros siguen en la query). `ids` se lee de la query O del body.
    const catalogoHandler = async (req, res) => {
        try {
            const db = await conectarDB();
            let q = (req.query.q || '').trim();
            const tipo = req.query.tipo;
            const cdu = (req.query.cdu || '').trim();
            const orden = req.query.orden || 'reciente';
            const page = Math.max(1, Number(req.query.page) || 1);
            // Tamaño de página: por defecto 24 (vista iconos); la vista «detalles» pide 100. Acotado a [1,100].
            const porPagina = Math.min(100, Math.max(1, Number(req.query.porPagina) || 24));

            // REGISTRO DE ACTIVIDAD — búsquedas (texto y/o CDU). Solo si hay término de búsqueda (no en cada
            // ajuste de filtro), con anti-avalancha por (usuario, q, cdu, tipo) para no anotar cada tecla ni
            // cada página. Fire-and-forget (no bloquea la respuesta).
            if ((q || cdu) && debeRegistrar(`b:${req.usuario?.usuario || '?'}:${q}|${cdu}|${tipo || ''}`, 15000)) {
                registrar({ tipo: 'busqueda', usuario: req.usuario?.usuario || null, rol: req.usuario?.rol || null,
                    ip: ipDe(req), detalle: { q: q || null, cdu: cdu || null, tipo: tipo || null } });
            }

            const match = {};
            // Tipo: libro/revista por tipo_recurso; 'comic' por naturaleza (un cómic puede ser libro=GN o
            // revista/serie, así que se filtra por su clase, no por tipo_recurso).
            if (['libro', 'revista', 'articulo', 'apuntes', 'capitulo', 'software'].includes(tipo)) match.tipo_recurso = tipo;
            else if (tipo === 'comic') match.naturaleza = { $in: ['comic', 'novela-grafica'] };
            // Soporte: 'papel' = escaneado/físico (formatos incluye 'papel'); 'digital' = el resto
            // (epub/pdf/mobi/djvu/cbz…). Vacío = ambos.
            const soporte = String(req.query.soporte || '').trim();
            // Filtro por FORMATO concreto (pdf/epub/mobi/cbz/cbr/cb7/djvu/audio/video/papel): 'formatos' es un
            // array, así que casa por contenido. Un formato concreto implica soporte digital → PREVALECE sobre
            // 'soporte' (audio = audiolibros; video = vídeos de colecciones/transmedia).
            const FORMATOS_FILTRO = ['pdf', 'epub', 'mobi', 'cbz', 'cbr', 'cb7', 'djvu', 'audio', 'video', 'papel'];
            const formato = String(req.query.formato || '').trim().toLowerCase();
            if (FORMATOS_FILTRO.includes(formato)) match.formatos = formato;
            else if (soporte === 'papel') match.formatos = 'papel';
            else if (soporte === 'digital') match.formatos = { $ne: 'papel' };
            // Fichas con VERSIONES (varios ficheros del mismo libro: otros formatos o escaneos), para revisarlas.
            // «multi» = solo las de VARIOS FORMATOS distintos; «versiones» = cualquiera con más de un fichero.
            if (formato === 'versiones') match['versiones.0'] = { $exists: true };
            else if (formato === 'multi') match['formatos.1'] = { $exists: true };
            // Ubicación: por ámbito y, dentro de él, por estantería (la estantería sin ámbito sería
            // ambigua —un «Estante 1» puede existir en varios ámbitos—, así que solo cuenta con ámbito).
            const ambito = String(req.query.ambito || '').trim();
            if (ambito) {
                match['ubicacion.ambito'] = ambito;
                const estanteria = String(req.query.estanteria || '').trim();
                if (estanteria) match['ubicacion.estanteria'] = estanteria;
            }
            // CDU: por defecto por PREFIJO (incluye las sub-CDUs: «159» trae «159.1», «159.9»…). Con
            // `cduExacto=1` («CDU estricta») casa SOLO ese código, sin descendientes.
            if (cdu) match.cdu = (String(req.query.cduExacto || '') === '1') ? cdu : { $regex: '^' + escapeRegex(cdu) };
            // Filtro EXACTO por clasificación (clic en el contador de la ficha/dashboard).
            const clasSistema = String(req.query.clasSistema || '').toLowerCase();
            const clasCodigo = String(req.query.clasCodigo || '').trim();
            if (['cdu', 'dewey', 'lcc'].includes(clasSistema) && clasCodigo) match[clasSistema] = clasCodigo;
            // Filtro por MATERIA exacta (clic en una palabra clave de la ficha), sin distinguir mayúsculas.
            const materia = String(req.query.materia || '').trim();
            if (materia) match.palabras_clave = { $regex: '^' + escapeRegex(materia) + '$', $options: 'i' };
            // Filtro por colección (clic en la colección desde la ficha).
            const colId = String(req.query.coleccion || '').trim();
            if (colId && ObjectId.isValid(colId)) match.coleccion = new ObjectId(colId);
            // Filtro por FECHA DE INGRESO (rango, AAAA-MM-DD). Para localizar y SELECCIONAR una tanda por su
            // fecha de catalogación (p. ej. la de una ingesta con portadas mal, y re-extraerlas después). `hasta`
            // cubre el día entero. Si no hay `fecha_ingreso` (docs muy antiguos), simplemente no casan.
            // Días UTC, los dos (29-dic, informe de BiblioLud): `desde` ya empezaba a medianoche UTC, pero `hasta`
            // acababa a medianoche del servidor (España) y lo que entraba en la última hora UTC del día se perdía.
            const fDesde = String(req.query.desde || '').trim();
            const fHasta = String(req.query.hasta || '').trim();
            if (fDesde || fHasta) {
                const rango = {};
                if (fDesde) { const d = new Date(fDesde); if (!isNaN(d.getTime())) rango.$gte = d; }
                if (fHasta) { const h = new Date(fHasta); if (!isNaN(h.getTime())) { h.setUTCHours(23, 59, 59, 999); rango.$lte = h; } }
                if (Object.keys(rango).length) match.fecha_ingreso = rango;
            }
            // Búsqueda de texto: si el ÍNDICE FTS local está disponible lo usa (rápido, ranqueado e
            // INSENSIBLE A ACENTOS: "matematicas" encuentra "Matemáticas"), devolviendo _id por relevancia;
            // si no, CAE a la búsqueda Mongo $regex de siempre. Los IDENTIFICADORES (ISBN/ISSN, tolerando
            // separadores + ISSN de serie en la colección) van SIEMPRE por Mongo, en unión con el texto.
            // Búsqueda ESTRICTA (frase exacta): con estricto=1, el FTS exige la frase completa adyacente en
            // orden («history of philosophy»), no cada palabra suelta. Por defecto (laxo) casa todas las palabras
            // en cualquier posición.
            const estricto = String(req.query.estricto || '') === '1';

            // BÚSQUEDA POR CAMPOS (titulo:/autor:/editorial:/subtitulo:/coleccion:, estilo Google): se aplican como
            // AND (via `camposExtras` → `extras`) y lo que quede del texto pasa al FTS. Un campo sin coincidencias
            // fuerza «sin resultados» (id imposible), no ignora el filtro.
            const camposExtras = [];
            if (q && !q.trim().startsWith('#')) {
                const { campos, camposNeg, libre } = parsearCamposBusqueda(q);
                if (Object.keys(campos).length || Object.keys(camposNeg).length) {
                    // POSITIVOS: deben cumplirse (AND). NEGADOS: deben NO cumplirse → se envuelven en $nor.
                    for (const [campo, valor] of Object.entries(campos)) {
                        const cond = await condicionCampoBusqueda(db, campo, valor);
                        if (cond) camposExtras.push(cond);
                    }
                    for (const [campo, valor] of Object.entries(camposNeg)) {
                        const cond = await condicionCampoBusqueda(db, campo, valor);
                        if (cond) camposExtras.push({ $nor: [cond] });
                    }
                    q = libre; // el resto (texto sin campo) va al FTS; si queda vacío, no hay búsqueda de texto libre
                }
            }

            let idsRanked = null, ordenRelevancia = false;
            if (q) {
                const or = [];
                // MODO PALABRAS CLAVE: si la consulta EMPIEZA por «#», busca EXCLUSIVAMENTE en las palabras
                // clave (NO en título/autor/etc.), con los que casan MÁS keywords delante. Cada palabra clave va
                // de un «#» AL SIGUIENTE, así que PUEDE llevar ESPACIOS: «#Divulgación científica #Álgebra» = dos
                // keywords (la primera con espacio). El «_» también vale como espacio, por compatibilidad
                // («#Divulgación_científica»). Insensible a acentos/mayúsculas (lo da el tokenizer del índice).
                const qTrim = q.trim();
                const modoKw = qTrim.startsWith('#');
                const keywords = modoKw ? qTrim.split('#').map(s => s.replace(/_/g, ' ').trim()).filter(Boolean) : [];
                if (modoKw) {
                    const ids = await buscarPalabrasClave(keywords, { limite: 1000 }).catch(() => null);
                    if (ids) {
                        idsRanked = ids;
                        ordenRelevancia = orden === 'reciente';   // por defecto, por nº de keywords + relevancia
                        or.push(ids.length ? { _id: { $in: ids.map(id => new ObjectId(id)) } } : { _id: { $in: [] } });
                    } else {
                        // Índice no disponible → Mongo directo sobre palabras_clave (case-insensitive; no quita
                        // acentos, pero es solo el respaldo mientras no exista el índice).
                        const rxs = keywords.map(k => ({ palabras_clave: { $regex: escapeRegex(k), $options: 'i' } }));
                        or.push(rxs.length ? { $or: rxs } : { _id: { $in: [] } });
                    }
                } else {
                const ftsIds = await buscarIndice(q, { limite: 1000, estricto }).catch(() => null);
                if (ftsIds) {
                    idsRanked = ftsIds;
                    if (ftsIds.length) or.push({ _id: { $in: ftsIds.map(id => new ObjectId(id)) } });
                    ordenRelevancia = orden === 'reciente';   // por defecto, ordenar por relevancia
                    // VARIANTES de autor/editorial (por Mongo, como los identificadores): el FTS indexa solo el
                    // nombre PRINCIPAL; las grafías alternativas (otros alfabetos, formas castellanizadas,
                    // seudónimos) viven en el registro de autoridad. Se resuelven aquí y sus documentos se UNEN a
                    // los aciertos del FTS → «Жюль Верн» o «Julio Verne» encuentran a «Verne, Jules».
                    // A PROPÓSITO no se indexan en el FTS: engordarían la columna `autores` y el bm25 penaliza por
                    // LONGITUD de campo, hundiendo en el ranking a los autores con muchas variantes (se comprobó:
                    // con las variantes dentro, «Verne» devolvía «Vernet, Juan» por delante de Jules Verne).
                    if (q.length >= 3) {
                        const rxAlt = { $regex: escapeRegex(q), $options: 'i' };
                        const [autsAlt, edsAlt] = await Promise.all([
                            db.collection('autores').find({ nombres_alternativos: rxAlt }, { projection: { _id: 1 } }).limit(80).toArray(),
                            db.collection('editoriales').find({ nombres_alternativos: rxAlt }, { projection: { _id: 1 } }).limit(80).toArray(),
                        ]);
                        if (autsAlt.length) or.push({ autores: { $in: autsAlt.map(a => a._id) } });
                        if (edsAlt.length) or.push({ editorial: { $in: edsAlt.map(e => e._id) } });
                    }
                } else {
                    const rx = { $regex: escapeRegex(q), $options: 'i' };
                    or.push({ titulo: rx }, { titulo_original: rx }, { titulos_originales: rx }, { subtitulo: rx },
                        { obra_titulo: rx }, { coleccion_nombre: rx }, { palabras_clave: rx }, { nombre_archivo: rx });
                    // Autores/editoriales: se busca también por sus GRAFÍAS ALTERNATIVAS (otros alfabetos, formas
                    // castellanizadas, seudónimos) → «Жюль Верн» o «Julio Verne» encuentran a «Verne, Jules».
                    const porNombre = { $or: [{ nombre: rx }, { nombres_alternativos: rx }] };
                    const [autores, edits] = await Promise.all([
                        db.collection('autores').find(porNombre, { projection: { _id: 1 } }).limit(80).toArray(),
                        db.collection('editoriales').find(porNombre, { projection: { _id: 1 } }).limit(80).toArray(),
                    ]);
                    if (autores.length) or.push({ autores: { $in: autores.map(a => a._id) } });
                    if (edits.length) or.push({ editorial: { $in: edits.map(e => e._id) } });
                }
                // Identificadores (SIEMPRE Mongo): el ISSN se guarda CON guion (1699-7913) y el ISBN sin él.
                const qId = q.replace(/[^0-9Xx]/g, '');
                if (qId.length >= 8) {
                    const irx = { $regex: '^' + qId.split('').join('[\\s-]?'), $options: 'i' };
                    or.push({ isbn: irx }, { issn: irx }, { isbn_obra: irx }, { 'isbns_alternativos.isbn': irx }, { isbn_probable: irx });
                    // El ISSN de una serie de libros vive en la COLECCIÓN (no en el libro): buscar la
                    // cabecera/serie por su ISSN y traer sus miembros.
                    const colsISSN = await db.collection('colecciones').find({ issn: irx }, { projection: { _id: 1 } }).limit(50).toArray();
                    if (colsISSN.length) or.push({ coleccion: { $in: colsISSN.map(c => c._id) } });
                }
                // DOI (artículos): la consulta trae «10.xxxx/…» (o su URL doi.org/) → busca por el campo `doi`
                // (los DOI se guardan normalizados en minúsculas).
                const qDoi = normalizarDOI(q);
                if (qDoi) or.push({ doi: qDoi });
                // Identificador arXiv («hep-th/9912205», «arXiv:0806.1234v1», la URL de arxiv.org): campo `arxiv.id`.
                const qArxiv = normalizarArxiv(q);
                if (qArxiv) or.push({ 'arxiv.id': qArxiv.id });
                } // fin del modo normal (no #kw)
                // Con q SIEMPRE filtramos por $or; si quedó vacío (FTS sin aciertos y sin identificador) →
                // "sin resultados" en vez de devolver el catálogo entero.
                match.$or = or.length ? or : [{ _id: { $in: [] } }];
            }

            // Filtros del Dashboard: por día de ingesta y/o por contador especial (se combinan con AND).
            const extras = [];
            let seleccionTruncada = 0; // >0 = la selección por ids superó el tope y se recortó (se avisa en la respuesta)
            extras.push(...camposExtras); // filtros por campo (titulo:/autor:/editorial:…), AND con el resto
            const dia = String(req.query.dia || '').trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(dia)) {
                // Día UTC, como las barras de `/ingesta` de las que sale (29-dic: iba en hora local y no cuadraba).
                const d0 = new Date(dia + 'T00:00:00Z');
                const d1 = new Date(d0.getTime() + 86400000);
                extras.push({ fecha_ingreso: { $gte: d0, $lt: d1 } });
            }
            // Los atajos de DEFECTOS (sin_isbn, edicion_por_elegir…) son de mantenimiento: solo para el admin; a un
            // invitado se le ignoran, como `leido` y `like` (29-dic, informe de BiblioLud).
            const fe = req.usuario?.rol === 'admin' ? await filtroEspecial(db, String(req.query.filtro || '').trim()) : null;
            if (fe) extras.push(fe);
            // Filtro por VALORACIÓN (estrellas): CSV de valores 0..5 (multi-selección, p. ej. "0,1,2").
            // 0 = sin valorar (valoracion ausente/null/0). Si están los 6, no filtra (equivale a "todas").
            const estrellas = [...new Set(String(req.query.estrellas || '').split(',')
                .map(s => parseInt(s, 10)).filter(n => n >= 0 && n <= 5))];
            if (estrellas.length && estrellas.length < 6) {
                const ors = [];
                const pos = estrellas.filter(n => n > 0);
                if (pos.length) ors.push({ valoracion: { $in: pos } });
                if (estrellas.includes(0)) ors.push({ valoracion: { $in: [0, null] } }, { valoracion: { $exists: false } });
                extras.push({ $or: ors });
            }
            // Filtros PRIVADOS DEL ADMIN (progreso de lectura y pulgar). Son campos del administrador, no
            // visibles a invitados: si un invitado colara el parámetro, se IGNORA (solo se aplican para admin).
            if (req.usuario?.rol === 'admin') {
                // LEÍDO (progreso 0..5): CSV multi-selección, IGUAL que estrellas. 0 = sin leer (ausente/null/0).
                const leidos = [...new Set(String(req.query.leido || '').split(',')
                    .map(s => parseInt(s, 10)).filter(n => n >= 0 && n <= 5))];
                if (leidos.length && leidos.length < 6) {
                    const ors = [];
                    const pos = leidos.filter(n => n > 0);
                    if (pos.length) ors.push({ leido: { $in: pos } });
                    if (leidos.includes(0)) ors.push({ leido: { $in: [0, null] } }, { leido: { $exists: false } });
                    extras.push({ $or: ors });
                }
                // ME GUSTA: 'up' 👍 / 'down' 👎 / 'sin' (sin voto).
                const lk = String(req.query.like || '');
                if (lk === 'up') extras.push({ like: 'up' });
                else if (lk === 'down') extras.push({ like: 'down' });
                else if (lk === 'sin') extras.push({ $or: [{ like: { $exists: false } }, { like: null }] });
            }
            // Control 🔞 NSFW de la Búsqueda (junto a Estrellas): 'solo' = únicamente lo marcado nsfw;
            // 'excluir' = ocultar todo lo nsfw (los docs sin el campo cuentan como no-nsfw).
            const nf = String(req.query.nsfw || '');
            if (nf === 'solo') extras.push({ nsfw: true });
            else if (nf === 'excluir') extras.push({ nsfw: { $ne: true } });
            // Filtro por ETIQUETA NFC: 'con' = ya tiene etiqueta grabada; 'sin' = aún no.
            const nfc = String(req.query.nfc || '');
            if (nfc === 'con') extras.push({ 'nfc.fecha_vinculacion': { $exists: true } });
            else if (nfc === 'sin') extras.push({ 'nfc.fecha_vinculacion': { $exists: false } });
            // Filtro por AUTOR/CONTRIBUYENTE (desde la ficha del autor → "ver sus libros en Búsqueda").
            // Incluye tanto los libros donde figura como autor (`autores`) como donde es traductor,
            // ilustrador, etc. (`contribuciones.persona`). Va en `extras` (AND) para coexistir con `q`.
            const autId = String(req.query.autor || '').trim();
            if (autId && ObjectId.isValid(autId)) {
                const oid = new ObjectId(autId);
                extras.push({ $or: [{ autores: oid }, { 'contribuciones.persona': oid }] });
            }
            // Filtro por EDITORIAL (clic en «Ver en Catálogo» desde la ficha de editorial). Por ObjectId.
            const ediId = String(req.query.editorial || '').trim();
            if (ediId && ObjectId.isValid(ediId)) extras.push({ editorial: new ObjectId(ediId) });
            // Filtro por lista EXPLÍCITA de ids (una selección enviada desde la ficha del autor a la
            // Búsqueda). CSV de ObjectId; se acota a 1000 para no abusar del pipeline. Si el CSV no trae
            // ningún id válido, fuerza "sin resultados" (id imposible) en vez de ignorar el filtro.
            // `ids` de la query O del body (POST) — con selecciones grandes van en el body para no reventar la URL.
            const idsCsv = String(req.query.ids || (Array.isArray(req.body?.ids) ? req.body.ids.join(',') : req.body?.ids) || '').trim();
            if (idsCsv) {
                // Tope de seguridad = el mismo que `soloIds` (5000). Antes eran 1000 y una selección grande (p. ej.
                // una colección de 1167) se recortaba EN SILENCIO; ahora, si supera el tope, se AVISA en la respuesta.
                const validos = idsCsv.split(',').map(s => s.trim()).filter(s => ObjectId.isValid(s));
                if (validos.length > MAX_IDS_SELECCION) seleccionTruncada = validos.length;
                const oids = validos.slice(0, MAX_IDS_SELECCION).map(s => new ObjectId(s));
                extras.push({ _id: { $in: oids.length ? oids : [new ObjectId()] } });
            }
            // Filtro por VARIAS colecciones / VARIAS obras (selección enviada desde la página de Colecciones/
            // Obras al Catálogo). CSV de ObjectId.
            const oidsDe = (csv) => String(csv || '').split(',').map(s => s.trim()).filter(s => ObjectId.isValid(s)).slice(0, 500).map(s => new ObjectId(s));
            const colsCsv = oidsDe(req.query.colecciones);
            if (colsCsv.length) extras.push({ coleccion: { $in: colsCsv } });
            const obrasCsv = oidsDe(req.query.obras);
            if (obrasCsv.length) extras.push({ obra: { $in: obrasCsv } });
            // SELECCIÓN PERSONAL: la pertenencia vive en la selección, así que se traduce a un `_id $in` —
            // el mismo mecanismo que ya usan el filtro por ids y los aciertos del índice de búsqueda.
            // La selección vale para el admin y para su DUEÑO; para cualquier otro es como si no existiera: resultado
            // VACÍO (nunca el catálogo entero sin filtrar, que es lo que daba ignorarla).
            if (req.query.seleccion) {
                const dueno = req.usuario?.rol === 'admin' ? null : await duenoDeSeleccion(db, String(req.query.seleccion));
                const permitida = req.usuario?.rol === 'admin' || (dueno && dueno.creada_por === req.usuario?.usuario);
                const idsSel = permitida ? await docsDeSeleccion(db, String(req.query.seleccion)) : [];
                extras.push({ _id: { $in: idsSel.length ? idsSel : [new ObjectId()] } });
            }
            // NSFW: los invitados no ven material marcado (ni el que cuelga de una obra/colección nsfw).
            const nsfwCond = await condicionNsfwDocs(db, req.usuario);
            if (nsfwCond) extras.push(...nsfwCond);
            const consulta = extras.length ? { $and: [...(Object.keys(match).length ? [match] : []), ...extras] } : match;

            // ORDEN: `orden` = CAMPO por el que ordenar, `dir` = asc|desc. Campos: fecha (ingreso), titulo
            // (alfabético), autor, posicion (físico en estantería), obra (obra+volumen), coleccion
            // (colección+nº). Compatibilidad: 'reciente'=fecha desc, 'antiguo'=fecha asc. Los nulos van al
            // final. Con collation español (acentos/mayúsculas indiferentes) en los órdenes de texto.
            const CAMPO_ORDEN = { reciente: 'fecha', antiguo: 'fecha', fecha: 'fecha', titulo: 'titulo', autor: 'autor', posicion: 'posicion', obra: 'obra', coleccion: 'coleccion', paginas: 'paginas', editorial: 'editorial', azar: 'azar' };
            const campoOrden = CAMPO_ORDEN[orden] || 'fecha';
            const dirRaw = String(req.query.dir || '').toLowerCase();
            const s = dirRaw === 'asc' ? 1 : dirRaw === 'desc' ? -1
                : orden === 'antiguo' ? 1 : campoOrden === 'fecha' ? -1 : 1; // por defecto: fecha desc, el resto asc
            const opciones = ['titulo', 'autor', 'editorial', 'obra', 'coleccion', 'posicion'].includes(campoOrden)
                ? { collation: { locale: 'es', strength: 1 } } : {};
            // ORDEN — se separan las etapas PREVIAS (cálculo de claves) del propio $sort para poder PROYECTAR a un
            // documento LIGERO (solo _id + las claves de orden) ANTES de ordenar.
            // POR QUÉ (escalabilidad): MongoDB ordena en MEMORIA (tope 32 MB) y en Atlas M0 `allowDiskUse` NO está
            // permitido. El optimizador convierte $sort+$skip+$limit en un top-K cuyo buffer vale (skip + limit)
            // DOCUMENTOS COMPLETOS: con 24/pág, en la página ~410 eran ~9.900 docs × ~3,4 KB ≈ 33 MB → «Sort
            // exceeded memory limit». Ordenando documentos DIMINUTOS (~40-150 B) el mismo buffer baja a ~1 MB, así
            // que escala a páginas hondas y a 10× documentos. Después se traen SOLO los documentos completos de la
            // página (por _id), preservando el orden. RELEVANCIA (bm25 de idsRanked) cuando hay FTS y no se pidió
            // un orden explícito; los aciertos por identificador fuera del ranking caen al final con _rank grande.
            // SEMILLA del orden aleatorio: hace que cada barajada sea distinta pero ESTABLE entre páginas (si
            // cambiara por página, la paginación se rompería: docs repetidos o saltados). El cliente la fija al
            // elegir «aleatorio» y la renueva al «rebarajar». Se sanea (va como literal en $concat).
            const seedAzar = String(req.query.seed || '1').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 40) || '1';
            const porOrden = (ordenRelevancia && idsRanked && idsRanked.length)
                ? { pre: [
                        { $addFields: { _rank: { $indexOfArray: [idsRanked, { $toString: '$_id' }] } } },
                        { $addFields: { _rank: { $cond: [{ $lt: ['$_rank', 0] }, 1e9, '$_rank'] } } },
                    ],
                    orden: { _rank: 1, fecha_ingreso: -1 } }
                : campoOrden === 'azar'
                ? { pre: [
                        // ALEATORIO manteniendo JUNTOS los tomos de una obra: la clave de barajado es POR GRUPO
                        // (obra, o el propio _id si es suelto). $toHashedIndexKey(seed:grupo) da un pseudo-aleatorio
                        // DETERMINISTA por grupo (misma obra → misma clave → tomos contiguos), estable para una
                        // semilla dada. Dentro de la obra se ordena por nº de volumen. _grp desempata para que dos
                        // obras que colisionen en el hash NO se entrelacen. (MongoDB 8; operador verificado.)
                        { $addFields: { _grp: { $ifNull: ['$obra', '$_id'] } } },
                        { $addFields: {
                            _rk: { $toHashedIndexKey: { $concat: [seedAzar, ':', { $toString: '$_grp' }] } },
                            _vn: { $convert: { input: '$volumen_numero', to: 'double', onError: 1e9, onNull: 1e9 } },
                            _tb: '$_id',   // desempate ÚNICO (orden total → paginación estable aunque haya empates de (_rk,_grp,_vn))
                        } },
                    ],
                    orden: { _rk: 1, _grp: 1, _vn: 1, _tb: 1 } }
                : campoOrden === 'posicion'
                ? { pre: [
                        // «Posición en la estantería» = orden FÍSICO combinado: ámbito → estantería → posición dentro
                        // de la estantería. _pos es NUMÉRICO ($convert) para que 2 vaya antes que 11; sin posición
                        // asignada (o sin ubicación) cae al final (1e9 / 'zzzzzzzz'). Con collation español en el texto.
                        { $addFields: {
                            _amb: { $ifNull: ['$ubicacion.ambito', 'zzzzzzzz'] },
                            _est: { $ifNull: ['$ubicacion.estanteria', 'zzzzzzzz'] },
                            _pos: { $convert: { input: '$orden_estanteria', to: 'double', onError: 1e9, onNull: 1e9 } },
                        } },
                    ],
                    orden: { _amb: s, _est: s, _pos: s, titulo: 1 } }
                : campoOrden === 'autor'
                ? { pre: [
                        // El $lookup materializa el array _auS; la proyección ligera lo DESCARTA antes del $sort.
                        { $lookup: { from: 'autores', localField: 'autores', foreignField: '_id', as: '_auS' } },
                        { $addFields: { _auNom: { $ifNull: [{ $arrayElemAt: ['$_auS.nombre', 0] }, 'zzzzzzzz'] } } },
                    ],
                    orden: { _auNom: s, titulo: 1 } }
                : campoOrden === 'editorial'
                ? { pre: [
                        // Por EDITORIAL (para revisar en bloque las de un mismo sello, con sus portadas a la vista).
                        // Igual que el autor: el $lookup se descarta en la proyección ligera. Sin editorial, al final.
                        { $lookup: { from: 'editoriales', localField: 'editorial', foreignField: '_id', as: '_edS' } },
                        { $addFields: { _edNom: { $ifNull: [{ $arrayElemAt: ['$_edS.nombre', 0] }, 'zzzzzzzz'] } } },
                    ],
                    orden: { _edNom: s, titulo: 1 } }
                : campoOrden === 'obra'
                ? { pre: [
                        // _vn NUMÉRICO ($convert): volumen_numero puede venir como string → sin convertir, el orden
                        // sería alfanumérico (11 antes que 2). onError/onNull 1e9 = sin número al final.
                        { $addFields: { _ot: { $ifNull: ['$obra_titulo', 'zzzzzzzz'] }, _vn: { $convert: { input: '$volumen_numero', to: 'double', onError: 1e9, onNull: 1e9 } } } },
                    ],
                    orden: { _ot: s, _vn: s, titulo: 1 } }
                : campoOrden === 'coleccion'
                ? { pre: [
                        // _cnum NUMÉRICO ($convert): coleccion_numero SE GUARDA COMO STRING → sin convertir, «11»
                        // ordenaría antes que «2». onError/onNull 1e9 = sin número (o no numérico) al final.
                        { $addFields: { _cn: { $ifNull: ['$coleccion_nombre', 'zzzzzzzz'] }, _cnum: { $convert: { input: '$coleccion_numero', to: 'double', onError: 1e9, onNull: 1e9 } } } },
                    ],
                    orden: { _cn: s, _cnum: s, titulo: 1 } }
                : campoOrden === 'paginas'
                ? { pre: [
                        // Nº de PÁGINAS: _pag NUMÉRICO ($convert; `paginas` puede faltar o venir como string).
                        // _pagFalta=1 para los que NO tienen páginas → van SIEMPRE al final (en asc y desc),
                        // como el resto de nulos; el desempate final es por título.
                        { $addFields: {
                            _pag: { $convert: { input: '$paginas', to: 'double', onError: 0, onNull: 0 } },
                            _pagFalta: { $cond: [{ $gt: [{ $convert: { input: '$paginas', to: 'double', onError: 0, onNull: 0 } }, 0] }, 0, 1] },
                        } },
                    ],
                    orden: { _pagFalta: 1, _pag: s, titulo: 1 } }
                : { pre: [], orden: campoOrden === 'titulo' ? { titulo: s } : { fecha_ingreso: s } };

            // Proyección LIGERA: _id + EXACTAMENTE las claves del $sort. Nada más entra al ordenador.
            const projClaves = { _id: 1 };
            for (const k of Object.keys(porOrden.orden)) projClaves[k] = 1;
            // Etapas que ORDENAN documentos diminutos y devuelven _ids ya ordenados.
            const etapasIds = [...porOrden.pre, { $project: projClaves }, { $sort: porOrden.orden }];

            // COLAPSO DE OBRAS (por defecto; `agrupar=0` lo desactiva): los N tomos de una obra multivolumen
            // salen como UNA tarjeta, no como N casi idénticas que inundan el catálogo. Se agrupa AQUÍ, en la
            // etapa de ids, porque hacerlo en el cliente sería falso: una página de 24 con 12 tomos mostraría
            // 13 tarjetas (páginas irregulares), una obra a caballo entre dos páginas se colapsaría PARTIDA y
            // el contador de resultados mentiría. Además así los tomos quedan CONTIGUOS por construcción, sin
            // pelearse con el orden elegido (reciente/título/autor).
            // El $group va DESPUÉS del $sort para que `$first` sea el tomo que toca según ese orden; como
            // $group no conserva el orden, se re-ordena por las MISMAS claves (que se arrastran con $first).
            const agrupar = String(req.query.agrupar ?? '1') !== '0';
            // CABECERAS COLAPSADAS (`cabeceras=1`, opcional): los números de una REVISTA salen como UNA tarjeta por
            // cabecera (Don Miki: 1 tarjeta, no 692). Mismo mecanismo que las obras, en la misma etapa de ids, para que
            // la paginación y el recuento sigan diciendo la verdad. Solo los documentos tipo revista con colección;
            // el resto se agrupa por obra (si `agrupar`) o va suelto.
            const cabeceras = String(req.query.cabeceras || '') === '1';
            const agruparEfectivo = agrupar || cabeceras;
            const esNumeroDeCabecera = { $and: [{ $eq: ['$tipo_recurso', 'revista'] }, { $gt: ['$coleccion', null] }] };
            const sinCabecera = agrupar ? { $ifNull: ['$obra', '$_id'] } : '$_id';
            const claveGrupo = cabeceras ? { $cond: [esNumeroDeCabecera, '$coleccion', sinCabecera] } : sinCabecera;
            const clavesOrden = Object.keys(porOrden.orden);
            // ESCALABLE (5-oct): antes se ORDENABA todo el catálogo para que cada grupo se quedara con su primer tomo
            // ($sort → $group con $first) y después se ordenaban los grupos. Con un orden sin índice (aleatorio, autor,
            // editorial) ese primer $sort era en memoria sobre los 64.000 documentos y pasaba del tope de 32 MB de Atlas
            // («Sort exceeded memory limit»), y empeoraba con cada libro nuevo. Ahora:
            //   1. $group SIN ordenar: cada grupo elige su representante con $top (el primero según el orden pedido),
            //      que solo guarda un documento por grupo;
            //   2. un ÚNICO $sort sobre los GRUPOS, seguido de $skip/$limit: Mongo lo convierte en un «top-K» que solo
            //      retiene (página × tamaño) grupos, no todos.
            // `id` desempata (orden total → paginación estable aunque las claves coincidan).
            const representante = { id: '$_id', obra: '$obra', coleccion: '$coleccion' };
            for (const k of clavesOrden) representante[k] = `$${k}`;
            const grupoObra = {
                _id: claveGrupo,
                rep: { $top: { sortBy: porOrden.orden, output: representante } },
                n: { $sum: 1 },
                cabecera: { $max: cabeceras ? { $cond: [esNumeroDeCabecera, 1, 0] } : 0 },
            };
            // SOLO SE AGRUPA LO QUE SE PUEDE AGRUPAR (26-dic): el $group sobre TODO el catálogo guarda un grupo por
            // documento suelto, y con 95.000 pasó del tope de 100 MB del $group en el Atlas gratuito (sin allowDiskUse:
            // «Exceeded memory limit for $group») con cualquier orden que calcula claves antes (autor, editorial,
            // colección, posición, aleatorio; fecha y título aún cabían). Ahora el catálogo va en DOS ramas que se
            // juntan antes del $sort:
            //   · los SUELTOS (sin obra; sin cabecera si se colapsan) salen tal cual, ya con la forma del grupo (n=1);
            //   · los que AGRUPAN (tomos de una obra, números de una cabecera: ~12.000) pasan por el $group.
            // El $sort+$skip+$limit final sigue siendo un top-K sobre filas diminutas.
            const condAgrupable = agrupar && cabeceras
                ? { $or: [{ obra: { $ne: null } }, { tipo_recurso: 'revista', coleccion: { $ne: null } }] }
                : agrupar ? { obra: { $ne: null } } : { tipo_recurso: 'revista', coleccion: { $ne: null } };
            const proyectarSuelto = { _id: 0, id: '$_id', obra: 1, coleccion: 1, n: { $literal: 1 }, cabecera: { $literal: 0 } };
            for (const k of clavesOrden) proyectarSuelto[k] = 1;
            const etapasIdsAgr = [
                // Rama de los sueltos (el $match de la consulta va delante, en la tubería que usa estas etapas).
                { $match: { $nor: [condAgrupable] } },
                ...porOrden.pre,
                { $project: proyectarSuelto },
                // Rama de los que agrupan: la misma consulta, solo ellos, y el $group de siempre.
                { $unionWith: { coll: 'biblioteca', pipeline: [
                    { $match: { $and: [consulta, condAgrupable] } },
                    ...porOrden.pre,
                    { $project: { ...projClaves, obra: 1, coleccion: 1, tipo_recurso: 1 } },
                    { $group: grupoObra },
                    { $replaceWith: { $mergeObjects: ['$rep', { n: '$n', cabecera: '$cabecera' }] } },
                ] } },
                { $sort: { ...porOrden.orden, id: 1 } },
            ];

            // Campos de la tarjeta del Catálogo (los únicos que viajan al cliente).
            const PROY_TARJETA = {
                titulo: 1, subtitulo: 1, portada: 1, formatos: 1, cdu: 1, isbn: 1, issn: 1, paginas: 1,
                tipo_recurso: 1, 'año_edicion': 1, volumen_numero: 1, obra_titulo: 1, nsfw: 1, locked: 1,
                valoracion: 1, naturaleza: 1, orden_estanteria: 1, autores: '$_au.nombre',
                // Marcas personales y UID de la etiqueta NFC: solo para el admin (29-dic). Al invitado, `nfc` le llega
                // con su fecha de vinculación (sigue sabiendo que el libro tiene etiqueta) y sin `uid`.
                ...(req.usuario?.rol === 'admin' ? { leido: 1, like: 1, nfc: 1 } : { 'nfc.fecha_vinculacion': 1 }),
                // Estantería física del libro: la rejilla la necesita y no venía (29-dic).
                ubicacion: 1,
                editorial_nombre: { $arrayElemAt: ['$_ed.nombre', 0] },   // se enseña al ordenar por editorial
                editorial_confirmada: 1,
                coleccion: 1, coleccion_nombre: 1,   // para el distintivo «pertenece a una colección»
                obra: 1,                             // para colapsar la obra multivolumen en una tarjeta
                // Nº de VERSIONES (otros ficheros del mismo libro): marca «🗂️ N» en la carátula y «multi» en la etiqueta.
                n_versiones: { $size: { $ifNull: ['$versiones', []] } },
                // Nº de imágenes del carrusel (para el contador de la miniatura). Misma semántica que la ficha:
                // el tamaño de `imagenes[]` si lo hay; si no, 1 cuando existe portada; 0 si no hay nada. Así el
                // cliente pinta el badge solo cuando hay MÁS de una (una rejilla llena de «1» sería ruido).
                n_imagenes: {
                    $let: {
                        vars: { n: { $size: { $ifNull: ['$imagenes', []] } } },
                        in: { $cond: ['$$n', '$$n', { $cond: [{ $ifNull: ['$portada', false] }, 1, 0] }] },
                    },
                },
            };

            // Modo SOLO-IDS: devuelve TODOS los _id que casan (todas las páginas) para «seleccionar todos los
            // resultados» y para la NAVEGACIÓN de la ficha. Usa el MISMO orden que la vista (para que
            // anterior/siguiente sigan el orden visible). Respeta cada filtro. Sin paginar; tope de seguridad.
            if (String(req.query.soloIds || '') === '1') {
                const idsAll = await db.collection('biblioteca').aggregate(
                    [{ $match: consulta }, ...etapasIds, { $limit: 5000 }, { $project: { _id: 1 } }],
                    opciones,
                ).toArray();
                return res.json({ ok: true, soloIds: true, ids: idsAll.map(x => String(x._id)) });
            }
            // Total: con colapso, lo que se cuenta son GRUPOS (una obra = 1 resultado), no documentos — si no,
            // la paginación y el «N resultados» mentirían respecto a lo que se ve.
            // (Con colapso: los sueltos se cuentan sin $group, y solo se agrupan los que agrupan — mismo tope de memoria.)
            const total = agruparEfectivo
                ? (await db.collection('biblioteca').countDocuments({ $and: [consulta, { $nor: [condAgrupable] }] }, opciones))
                    + ((await db.collection('biblioteca').aggregate([
                        { $match: { $and: [consulta, condAgrupable] } },
                        { $group: { _id: claveGrupo } },
                        { $count: 'n' },
                    ], opciones).toArray())[0]?.n || 0)
                : await db.collection('biblioteca').countDocuments(consulta);
            // SOLO EL TOTAL (`soloTotal=1`, 29-dic, informe de BiblioLud): quien solo quiere el recuento pedía
            // `porPagina=1` y pagaba además la consulta de la página con su orden. Misma forma de respuesta, con
            // `docs` vacío.
            if (String(req.query.soloTotal || '') === '1') {
                return res.json({
                    ok: true, total, page, porPagina, paginas: Math.max(1, Math.ceil(total / porPagina)),
                    agrupado: agrupar, cabeceras,
                    ...(seleccionTruncada ? { seleccionTruncada, seleccionTope: MAX_IDS_SELECCION } : {}),
                    docs: [],
                });
            }
            // 1) _ids de la PÁGINA, ya ordenados (el $sort trabaja sobre documentos diminutos → sin tope de 32 MB).
            //    Con colapso, cada fila es un GRUPO: `_id` = el tomo REPRESENTANTE y `n` = cuántos tomos tiene.
            const filasPagina = await db.collection('biblioteca').aggregate([
                { $match: consulta }, ...(agruparEfectivo ? etapasIdsAgr : etapasIds),
                { $skip: (page - 1) * porPagina }, { $limit: porPagina },
                agruparEfectivo ? { $project: { _id: '$id', obra: 1, n: 1, coleccion: 1, cabecera: 1 } } : { $project: { _id: 1 } },
            ], opciones).toArray();
            const idsPagina = filasPagina.map(x => x._id);
            // Tomos por obra, SOLO de las que agrupan de verdad (n > 1): una «obra» de un tomo se pinta normal. (Una fila
            // de CABECERA no cuenta como obra aunque su número representante sea tomo de algo.)
            const nPorObra = new Map(filasPagina.filter(f => f.obra && f.n > 1 && !f.cabecera).map(f => [String(f.obra), f.n]));
            // Números por cabecera colapsada (solo las que juntan varios) y el documento que la representa.
            const nPorCabecera = new Map(filasPagina.filter(f => f.cabecera && f.n > 1).map(f => [String(f.coleccion), f.n]));
            const representaCabecera = new Set(filasPagina.filter(f => f.cabecera && f.n > 1).map(f => String(f._id)));
            // 2) Documentos COMPLETOS de esa página (autores resueltos) y REORDENADOS como venían de la página
            //    ($in no conserva el orden). Sin $sort aquí: son `porPagina` documentos como mucho.
            let docs = [];
            if (idsPagina.length) {
                const crudos = await db.collection('biblioteca').aggregate([
                    { $match: { _id: { $in: idsPagina } } },
                    { $lookup: { from: 'autores', localField: 'autores', foreignField: '_id', as: '_au' } },
                    { $lookup: { from: 'editoriales', localField: 'editorial', foreignField: '_id', as: '_ed' } },
                    { $project: PROY_TARJETA },
                ]).toArray();
                const porId = new Map(crudos.map(d => [String(d._id), d]));
                docs = idsPagina.map(id => porId.get(String(id))).filter(Boolean);
            }

            // DISTINTIVO «pertenece a una colección»: solo tiene sentido si la colección tiene MÁS DE UN
            // documento (una de uno no agrupa nada). Contar por tarjeta sería un $lookup por documento (caro);
            // se resuelve con UN solo $group sobre las colecciones DE ESTA PÁGINA (≤ porPagina ids distintos).
            const idsCol = [...new Set(docs.filter(d => d.coleccion).map(d => String(d.coleccion)))].map(x => new ObjectId(x));
            const nCol = new Map();
            if (idsCol.length) {
                const cuentas = await db.collection('biblioteca').aggregate([
                    { $match: { coleccion: { $in: idsCol } } },
                    { $group: { _id: '$coleccion', n: { $sum: 1 } } },
                ]).toArray();
                for (const c of cuentas) nCol.set(String(c._id), c.n);
            }

            // Nº de tomos de las obras de ESTA PÁGINA. Se calcula SIEMPRE, agrupando o no: colapsado lo usa
            // para la tarjeta única; EXPANDIDO lo usa para TEÑIR los tomos de una obra mayor (y distinguirlos
            // de las obras de un solo volumen). Un solo $group sobre las obras de la página, como en colecciones.
            const idsObraPag = [...new Set(docs.filter(d => d.obra).map(d => String(d.obra)))].map(x => new ObjectId(x));
            if (idsObraPag.length) {
                const cuentasO = await db.collection('biblioteca').aggregate([
                    { $match: { obra: { $in: idsObraPag } } },
                    { $group: { _id: '$obra', n: { $sum: 1 } } },
                ]).toArray();
                for (const c of cuentasO) nPorObra.set(String(c._id), c.n);   // completa/confirma lo del grupo
            }

            // Portadas para la cubierta APILADA de las obras colapsadas de esta página (mismo patrón que la
            // Estantería): un solo $group, hasta 3 portadas por obra. Solo hacen falta al COLAPSAR.
            const idsObra = agrupar ? [...nPorObra.keys()].map(x => new ObjectId(x)) : [];
            const portObra = new Map();
            if (idsObra.length) {
                const po = await db.collection('biblioteca').aggregate([
                    // Solo de tomos que esta sesión puede ver (encargo 31): la cubierta apilada enseñaba la portada de un
                    // tomo oculto de una obra sin marcar.
                    { $match: conCondiciones({ obra: { $in: idsObra }, portada: { $exists: true, $ne: null } }, nsfwCond) },
                    { $group: { _id: '$obra', portadas: { $push: '$portada' } } },
                ]).toArray();
                for (const x of po) portObra.set(String(x._id), (x.portadas || []).slice(0, 3));
            }

            // Portadas de las cabeceras colapsadas: las de sus TRES ÚLTIMOS números (por clave AAAA-MM), para la
            // cubierta apilada. Un solo $group sobre las cabeceras de esta página.
            const portCabecera = new Map();
            if (nPorCabecera.size) {
                const pc = await db.collection('biblioteca').aggregate([
                    { $match: conCondiciones({ coleccion: { $in: [...nPorCabecera.keys()].map(x => new ObjectId(x)) }, tipo_recurso: 'revista', portada: { $exists: true, $ne: null } }, nsfwCond) },
                    { $sort: { clave_numero: -1, fecha_ingreso: -1 } },
                    { $group: { _id: '$coleccion', portadas: { $push: '$portada' } } },
                ]).toArray();
                for (const x of pc) portCabecera.set(String(x._id), (x.portadas || []).slice(0, 3));
            }

            // Estrellas y marca de adultos DEL CONJUNTO (encargo 31, AF-1) para la tarjeta que representa a una obra o a
            // una revista colapsada: las de la obra / la colección, no las del tomo o número que la representa. Una
            // lectura para todas las de la página (obras y colecciones a la vez).
            const marcasGrupo = new Map();   // 'o:<id>' | 'c:<id>' → { valoracion, nsfw }
            {
                const idsObraGrupo = agrupar ? [...nPorObra.entries()].filter(([, n]) => n > 1).map(([k]) => new ObjectId(k)) : [];
                const idsColGrupo = [...nPorCabecera.entries()].filter(([, n]) => n > 1).map(([k]) => new ObjectId(k));
                const proy = { projection: { valoracion: 1, nsfw: 1 } };
                const [obrasG, colsG] = await Promise.all([
                    idsObraGrupo.length ? db.collection('obras').find({ _id: { $in: idsObraGrupo } }, proy).toArray() : [],
                    idsColGrupo.length ? db.collection('colecciones').find({ _id: { $in: idsColGrupo } }, proy).toArray() : [],
                ]);
                for (const o of obrasG) marcasGrupo.set('o:' + o._id, { valoracion: o.valoracion || 0, nsfw: o.nsfw === true });
                for (const c of colsG) marcasGrupo.set('c:' + c._id, { valoracion: c.valoracion || 0, nsfw: c.nsfw === true });
            }

            res.json({
                ok: true, total, page, porPagina, paginas: Math.max(1, Math.ceil(total / porPagina)),
                agrupado: agrupar,
                cabeceras,
                // Aviso de recorte: la selección por ids superó el tope (para que el cliente lo muestre, no lo oculte).
                ...(seleccionTruncada ? { seleccionTruncada, seleccionTope: MAX_IDS_SELECCION } : {}),
                docs: docs.map(d => {
                    const nc = d.coleccion ? (nCol.get(String(d.coleccion)) || 0) : 0;
                    const claveObra = d.obra ? String(d.obra) : null;
                    const esCab = representaCabecera.has(String(d._id));
                    const nObra = claveObra && !esCab ? nPorObra.get(claveObra) : undefined;
                    const nCab = esCab ? nPorCabecera.get(String(d.coleccion)) : undefined;
                    // La tarjeta es de un CONJUNTO si colapsa una obra (con agrupar) o una revista: sus marcas, las del conjunto.
                    const marcaGrupo = nCab > 1 ? marcasGrupo.get('c:' + d.coleccion)
                        : (agrupar && nObra > 1 ? marcasGrupo.get('o:' + claveObra) : null);
                    return {
                        ...d, _id: String(d._id),
                        coleccion: d.coleccion ? String(d.coleccion) : undefined,
                        coleccion_n: nc > 1 ? nc : undefined,   // solo si AGRUPA (más de un documento)
                        obra: claveObra || undefined,
                        // `obra_n` = tomos de su obra (solo si son VARIOS). Con `agrupado`, el cliente decide:
                        //   · colapsado → UNA tarjeta con cubierta apilada, abre la ficha de la OBRA
                        //   · expandido → tarjeta normal TEÑIDA (es un tomo de una obra mayor, no un libro suelto)
                        obra_n: nObra && nObra > 1 ? nObra : undefined,
                        obra_portadas: agrupar && nObra > 1 ? (portObra.get(claveObra) || (d.portada ? [d.portada] : [])) : undefined,
                        // `cabecera_n` = números de su revista, solo en la tarjeta que REPRESENTA a la cabecera colapsada.
                        cabecera_n: nCab && nCab > 1 ? nCab : undefined,
                        cabecera_portadas: nCab > 1 ? (portCabecera.get(String(d.coleccion)) || (d.portada ? [d.portada] : [])) : undefined,
                        grupo_valoracion: marcaGrupo ? marcaGrupo.valoracion : undefined,
                        grupo_nsfw: marcaGrupo ? marcaGrupo.nsfw : undefined,
                    };
                }),
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    };
    r.get('/catalogo', catalogoHandler);
    r.post('/catalogo', catalogoHandler); // mismos filtros; el body puede traer `ids` (selecciones grandes)

    // Fichas MÍNIMAS por lista de _ids — para «ver selección» (título + si tiene NFC + ubicación). Admin.
    r.post('/documentos/por-ids', async (req, res) => {
        try {
            const ids = ((req.body && req.body.ids) || []).filter(x => ObjectId.isValid(x)).map(x => new ObjectId(x)).slice(0, 2000);
            if (!ids.length) return res.json({ ok: true, docs: [] });
            const db = await conectarDB();
            const cond = { _id: { $in: ids } };
            const nsfwCond = await condicionNsfwDocs(db, req.usuario);
            const consulta = nsfwCond ? { $and: [cond, ...nsfwCond] } : cond;
            const docs = await db.collection('biblioteca').find(consulta, { projection: { titulo: 1, nfc: 1, ubicacion: 1 } }).limit(2000).toArray();
            res.json({ ok: true, docs: docs.map(d => ({ _id: String(d._id), titulo: d.titulo || null, nfc: !!(d.nfc && (d.nfc.fecha_vinculacion || d.nfc.uid)), ubicacion: d.ubicacion || null })) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── DESCUBRIR: busca en el FICHERO (OL+BNE, 58,7 M) libros que NO tienes — FTS por título/subtítulo/
    //    autor — y propone enlaces de adquisición (FUENTES_COPIA). Marca los que YA están en la biblioteca
    //    (por ISBN). Solo admin (son enlaces de adquisición, como el saneamiento de ilegibles). ──
    r.get('/descubrir', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const q = (req.query.q || '').trim();
            if (q.length < 2) return res.json({ ok: true, disponible: true, candidatos: [] });
            // Corre en un WORKER (no bloquea el event loop; better-sqlite3 es síncrono). Bajo demanda.
            const cands = await descubrirEnFichero(q, { limite: 100 });
            if (cands === null) return res.json({ ok: true, disponible: false, candidatos: [], motivo: 'Fichero sin índice de texto o no disponible' });
            const db = await conectarDB();
            const isbns = cands.map(c => c.isbn).filter(Boolean);
            const owned = new Set((isbns.length
                ? await db.collection('biblioteca').find({ isbn: { $in: isbns } }, { projection: { isbn: 1 } }).toArray()
                : []).map(d => d.isbn));
            const fuentes = fuentesCopia();
            const candidatos = cands.map(c => {
                const consulta = encodeURIComponent([c.titulo, (c.autores || []).join(' ')].filter(Boolean).join(' ').trim());
                return {
                    ...c,
                    enBiblioteca: c.isbn ? owned.has(c.isbn) : false,
                    enlaces: fuentes.map(f => ({ nombre: f.nombre, url: String(f.url).replace('{q}', consulta) })),
                };
            });
            res.json({ ok: true, disponible: true, candidatos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Detalle de UNA obra: cabecera resuelta (editorial/colección/CDU+descripción) + inventario de
    // tomos — presentes con su ficha mínima (portada/formatos/título), ausentes como hueco — para
    // la vista de drill-down del panel (obra → tomo → ficha).
    r.get('/obras/:id', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const obra = await db.collection('obras').findOne({ _id: new ObjectId(req.params.id) });
            if (!obra) return res.status(404).json({ ok: false, motivo: 'obra no encontrada' });
            if (await ocultarNsfw(req.usuario) && obra.nsfw) return res.status(404).json({ ok: false, motivo: 'obra no encontrada' });
            registrarVista(req, req.usuario, 'obra', obra._id, { titulo: obra.titulo }); // registro de actividad

            // NSFW (utils/filtro-nsfw.js): un tomo oculto para esta sesión se enseña como HUECO (presente:false,
            // doc:null) — indistinguible de uno que no se tiene — y no cuenta en `volumenes_presentes`.
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            const idsPresentes = (obra.volumenes || []).filter(v => v && v._id).map(v => v._id);
            const idsSin = (obra.volumenes_sin_numero || []).filter(Boolean);
            const todos = [...idsPresentes, ...idsSin];
            const filtroTomos = { _id: { $in: todos } };
            const docs = todos.length
                ? await db.collection('biblioteca').find(conCondiciones(filtroTomos, condiciones), { projection: PROY_VOL }).toArray()
                : [];
            const ocultos = todos.length ? await cuantosOcultos(db, filtroTomos, condiciones) : 0;
            // El UID de la etiqueta NFC de cada tomo solo para el admin (ocultarMarcasPersonales).
            const esAdmin = req.usuario?.rol === 'admin';
            // `valoracion` siempre, también 0 (AF-4: que falte sería «no se sabe», no «sin valorar»).
            const mapa = new Map(docs.map(d => [String(d._id), esAdmin ? { ...d, _id: String(d._id), valoracion: d.valoracion || 0 } : ocultarMarcasPersonales({ ...d, _id: String(d._id), valoracion: d.valoracion || 0 })]));
            const visible = (v) => !!v._id && (!condiciones || mapa.has(String(v._id)));

            const volumenes = (obra.volumenes || []).map(v => ({
                numero: v.numero, presente: visible(v),
                doc: visible(v) ? (mapa.get(String(v._id)) || null) : null,
            }));
            const sin_numero = idsSin.map(id => mapa.get(String(id))).filter(Boolean);

            res.json({
                ok: true,
                obra: {
                    _id: String(obra._id), titulo: obra.titulo, isbn_obra: obra.isbn_obra || null,
                    cdu: obra.cdu || null, cdu_desc: await cduDesc(db, obra.cdu),
                    descripcion: obra.descripcion || null,
                    editorial: await nombrePorId(db, 'editoriales', obra.editorial),
                    coleccion: await nombrePorId(db, 'colecciones', obra.coleccion),
                    fecha_inicio: obra.fecha_inicio || null, fecha_fin: obra.fecha_fin || null,
                    total_volumenes: obra.total_volumenes || 0, volumenes_presentes: Math.max(0, (obra.volumenes_presentes || 0) - ocultos),
                    completa: !!obra.completa, revision_requerida: !!obra.revision_requerida,
                    valoracion: obra.valoracion || 0, nsfw: !!obra.nsfw,
                },
                volumenes, sin_numero,
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Editar los datos propios de la OBRA (título, descripción, ISBN de obra, editorial, CDU, total de tomos,
    // fechas inicio/fin).
    r.post('/obras/:id/editar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await editarObra(await conectarDB(), req.params.id, req.body || {}));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Numerar / renumerar los tomos de una obra a mano (no había forma de hacerlo tras la ingesta).
    //   body.numeros = { "<docId>": <nº|""> }  ("" ⇒ deja el tomo SIN número, nunca null)
    //   body.total   = total de tomos de la obra, opcional (para marcar cuántos faltan).
    // Reescribe el `volumen_numero` de cada doc indicado y reconstruye el inventario de la obra.
    r.post('/obras/:id/numerar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const obraId = new ObjectId(req.params.id);
            const obra = await db.collection('obras').findOne({ _id: obraId });
            if (!obra) return res.status(404).json({ ok: false, motivo: 'obra no encontrada' });
            const numeros = (req.body && req.body.numeros) || {};
            // Un número es un ENTERO de 1 al tope (OBRA_MAX_TOMOS): antes «3-4» se guardaba como 3 y lo demás se ignoraba
            // sin decirlo, y un número enorme agotaba la memoria del inventario (Q-11). Lo que no vale va a `ignorados`.
            const tope = MAX_TOMOS();
            const ignorados = [];
            const ahora = new Date();
            for (const [docId, val] of Object.entries(numeros)) {
                if (!ObjectId.isValid(docId)) { ignorados.push({ _id: docId, valor: val, motivo: 'id inválido' }); continue; }
                const filtro = { _id: new ObjectId(docId), obra: obraId }; // solo miembros de ESTA obra
                // `fecha_actualizacion`: sin ella, la campaña de sidecars no rehacía registro.json con el número nuevo.
                if (val === '' || val == null) {
                    await db.collection('biblioteca').updateOne(filtro, { $unset: { volumen_numero: '' }, $set: { fecha_actualizacion: ahora } });
                    continue;
                }
                const txt = String(val).trim();
                const n = /^\d+$/.test(txt) ? parseInt(txt, 10) : NaN;
                if (!(n >= 1 && n <= tope)) { ignorados.push({ _id: docId, valor: val, motivo: `no es un número de tomo entre 1 y ${tope}` }); continue; }
                const r2 = await db.collection('biblioteca').updateOne(filtro, { $set: { volumen_numero: n, fecha_actualizacion: ahora } });
                if (!r2.matchedCount) ignorados.push({ _id: docId, valor: val, motivo: 'no es un tomo de esta obra' });
            }
            const totRaw = req.body && req.body.total;
            let total = null;
            if (totRaw != null && totRaw !== '') {
                const t = /^\d+$/.test(String(totRaw).trim()) ? parseInt(String(totRaw).trim(), 10) : NaN;
                if (t >= 1 && t <= tope) total = t;
                else ignorados.push({ total: totRaw, motivo: `el total tiene que ser un número entre 1 y ${tope}` });
            }
            const inv = await reconstruirInventarioObra(db, obraId, { total });
            res.json({ ok: true, ...inv, ...(ignorados.length ? { ignorados } : {}) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Lista de COLECCIONES (cabeceras de revista + series de libros) para el panel. ?tipo=revista|libro.
    r.get('/colecciones', async (req, res) => {
        try {
            const db = await conectarDB();
            const tipo = req.query.tipo;
            const filtro = await ocultarNsfw(req.usuario) ? { nsfw: { $ne: true } } : {};
            // Un invitado sin permiso: miembros, portadas y números solo de lo que puede ver (29-dic).
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            const ocultosCol = (await ocultosPorEntidad(db, condiciones)).colecciones;
            if (tipo === 'revista') filtro.tipo = 'revista';
            else if (tipo === 'libro') filtro.tipo = { $ne: 'revista' }; // libro o legado (sin tipo)
            // La página de Colecciones filtra en el CLIENTE sobre lo que recibe, así que hay que devolverlas
            // TODAS: con un tope de 1000 y >1000 colecciones, las alfabéticamente tardías quedaban fuera y no
            // aparecían ni en la búsqueda (bug: «Series on knots…» invisible con 1510 colecciones). El tope
            // alto es sólo una salvaguarda; si algún día se superara, pasar a búsqueda server-side (?q=).
            // Recuento GUARDADO en cada colección (utils/recuentos-colecciones.js, encargo 30 AE-11): la agregación de
            // toda la biblioteca en cada petición tardaba más de un minuto. Hasta la primera pasada de la campaña
            // «recuentos», el cálculo de antes.
            const guardados = await coleccionesListas(db);
            const proyCol = { nombre: 1, tipo: 1, issn: 1, numeros_presentes: 1, revision_requerida: 1, nsfw: 1, valoracion: 1, fecha_creacion: 1 };
            if (guardados) Object.assign(proyCol, { n_miembros: 1, portadas_muestra: 1, fecha_ultima_insercion: 1 });
            const cols = await db.collection('colecciones')
                .find(filtro, { projection: proyCol })
                .sort({ revision_requerida: -1, nombre: 1 }).limit(20000).toArray();
            // Nº de miembros + hasta 3 portadas (para la cubierta apilada) + fecha del miembro MÁS RECIENTE («última
            // inserción»), de un tirón, por agregación. OJO: `$push` de TODAS las portadas revienta el límite de
            // 100 MB del $group en colecciones enormes (p. ej. Oxford Bookworms, 868 miembros) → error en el Atlas
            // gratuito (sin allowDiskUse). Se usa `$firstN` (n=6, luego se filtran nulos y se cortan a 3): memoria
            // ACOTADA, sin necesitar disco.
            let mapa;
            if (guardados) {
                mapa = new Map(cols.filter((c) => c.n_miembros > 0).map((c) => [String(c._id), {
                    n: c.n_miembros, portadas: c.portadas_muestra || [], ultimaInsercion: c.fecha_ultima_insercion || null,
                }]));
                // Un invitado sin permiso: las colecciones con miembros OCULTOS se recalculan en vivo (solo esas, pocas):
                // lo guardado cuenta a todos y una portada guardada podría ser la de un miembro oculto.
                const conOcultos = condiciones ? cols.filter((c) => ocultosCol.get(String(c._id))).map((c) => c._id) : [];
                if (conOcultos.length) {
                    for (const id of conOcultos) mapa.delete(String(id));
                    const vivas = await db.collection('biblioteca')
                        .aggregate(etapasRecuento(conCondiciones({ coleccion: { $in: conOcultos } }, condiciones))).toArray();
                    for (const x of vivas) mapa.set(String(x._id), x);
                }
            } else {
                const agg = cols.length ? await db.collection('biblioteca')
                    .aggregate(etapasRecuento(conCondiciones({ coleccion: { $in: cols.map(c => c._id) } }, condiciones))).toArray() : [];
                mapa = new Map(agg.map(x => [String(x._id), x]));
            }
            // …y fuera las que solo tienen miembros ocultos (una colección vacía de verdad sí se enseña).
            const visibles = condiciones ? cols.filter((c) => !(ocultosCol.get(String(c._id)) && !mapa.has(String(c._id)))) : cols;
            const items = visibles.map(({ n_miembros: _n, portadas_muestra: _p, fecha_ultima_insercion: _f, ...c }) => {
                const a = mapa.get(String(c._id));
                const ps = (a?.portadas || []).filter(Boolean).slice(0, 3);
                // `fecha_creacion` no existía en las colecciones más antiguas: el _id de Mongo lleva su propio
                // timestamp de creación embebido (primeros 4 bytes) → fallback gratuito, siempre disponible.
                const fechaCreacion = c.fecha_creacion || c._id.getTimestamp();
                const oculto = ocultosCol.get(String(c._id)) || 0;
                return {
                    ...c, _id: String(c._id), tipo: c.tipo || 'libro', miembros: a?.n || 0,
                    ...(oculto && c.numeros_presentes ? { numeros_presentes: Math.max(0, c.numeros_presentes - oculto) } : {}),
                    portada: ps[0] || null, portadas: ps,
                    fecha_creacion: fechaCreacion, fecha_ultima_insercion: a?.ultimaInsercion || null,
                };
            });
            // Orden pedido por el cliente (además del filtro por tipo). Por defecto (sin `orden`, u orden
            // desconocido) se conserva el de Mongo (revisar primero, luego alfabético) — no se reordena de más.
            // Las colecciones sin fecha de última inserción (recién creadas, aún sin miembro) van SIEMPRE al
            // final, sea cual sea la dirección: no hay «último» que comparar.
            const dirNum = (d) => (d ? new Date(d).getTime() : null);
            const porFecha = (campo, asc) => (x, y) => {
                const a = dirNum(x[campo]), b = dirNum(y[campo]);
                if (a == null && b == null) return 0;
                if (a == null) return 1;
                if (b == null) return -1;
                return asc ? a - b : b - a;
            };
            const COMPARADORES = {
                creacion_asc: porFecha('fecha_creacion', true), creacion_desc: porFecha('fecha_creacion', false),
                insercion_asc: porFecha('fecha_ultima_insercion', true), insercion_desc: porFecha('fecha_ultima_insercion', false),
                miembros_asc: (x, y) => x.miembros - y.miembros, miembros_desc: (x, y) => y.miembros - x.miembros,
            };
            const cmp = COMPARADORES[String(req.query.orden || '')];
            if (cmp) items.sort(cmp);
            // Por páginas, si se pide (AE-11): ?limite=N&desde=M. La respuesta sigue siendo la lista (otra forma
            // rompería a los clientes); el total va en la cabecera X-Total-Count. Sin ellos, todas como siempre.
            const entero = (v) => (/^\d+$/.test(String(v ?? '').trim()) ? parseInt(String(v).trim(), 10) : null);
            const limite = entero(req.query.limite), desde = entero(req.query.desde) || 0;
            if ((req.query.limite != null && !(limite > 0)) || (req.query.desde != null && entero(req.query.desde) == null)) {
                return res.status(400).json({ ok: false, motivo: 'limite tiene que ser un entero mayor que 0 y desde un entero desde 0' });
            }
            res.set('X-Total-Count', String(items.length));
            res.json(limite ? items.slice(desde, desde + limite) : (desde ? items.slice(desde) : items));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Mapa de ubicaciones: ámbito → estanterías, derivado de los documentos ya catalogados. Alimenta los
    // desplegables del Inbox y de la edición; la estantería va ASOCIADA a su ámbito (puede haber un
    // «Estante 1» en «Comedor» y otro distinto en «Biblioteca»). Se enriquece solo, según se da de alta.
    r.get('/ubicaciones', async (req, res) => {
        try {
            const db = await conectarDB();
            const agg = await db.collection('biblioteca').aggregate([
                { $match: { 'ubicacion.ambito': { $nin: [null, '', 'Sin asignar'] } } },
                { $group: { _id: '$ubicacion.ambito', estanterias: { $addToSet: '$ubicacion.estanteria' } } },
                { $sort: { _id: 1 } },
            ]).toArray();
            const colar = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
            // Unir el REGISTRO (estanterías/ámbitos pre-creados, aún sin libros) para que aparezcan en los
            // desplegables aunque ninguna obra los use todavía. `orden` (asignado al reordenar, Fase 2) fija la
            // secuencia; las que no lo tienen van al final, alfanuméricas — mismo criterio que la gestión.
            const mapa = new Map(agg.map(a => [a._id, new Map((a.estanterias || []).filter(e => e && e !== 'Sin asignar').map(e => [e, Infinity]))]));
            for (const row of await db.collection('ubicaciones').find({}).toArray()) {
                const a = String(row.ambito || '').trim(); if (!a) continue;
                if (!mapa.has(a)) mapa.set(a, new Map());
                const e = String(row.estanteria || '').trim();
                if (e && e !== 'Sin asignar' && (!mapa.get(a).has(e) || Number.isFinite(row.orden))) mapa.get(a).set(e, Number.isFinite(row.orden) ? row.orden : Infinity);
            }
            const ordenar = (m) => [...m.entries()].sort((x, y) => (x[1] - y[1]) || colar(x[0], y[0])).map(([e]) => e);
            const ambitos = [...mapa.entries()].sort((x, y) => colar(x[0], y[0]))
                .map(([ambito, ests]) => ({ ambito, estanterias: ordenar(ests) }));
            res.json({ ok: true, ambitos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Gestión de ubicaciones (estanterías como colecciones): árbol + crear(lote)/renombrar/mover/
    //    fusionar/explotar/eliminar/asignar/nfc. Las mutaciones (POST) ya las restringe `autenticar` a admin.
    r.get('/ubicaciones/gestion', async (req, res) => {
        try {
            const db = await conectarDB();
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            res.json({ ok: true, ambitos: await listarUbicacionesGestion(db, { condiciones, sinNfc: req.usuario?.rol !== 'admin' }) });
        }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Libros de una estantería en su orden físico (para el modal «Ordenar estantería» y la lista de la balda).
    // Enseña títulos y portadas → el MISMO filtro NSFW que `/catalogo` (`condicionNsfwDocs` → utils/filtro-nsfw.js: null para el admin o
    // el invitado con permiso NSFW; si no, ni las fichas marcadas ni las de una obra/colección marcada).
    r.get('/ubicaciones/libros', async (req, res) => {
        try {
            const db = await conectarDB();
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            res.json(await librosDeEstanteria(db, { ambito: req.query.ambito, estanteria: req.query.estanteria, condiciones }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    const ubicPost = (ruta, fn) => r.post('/ubicaciones/' + ruta, async (req, res) => {
        try { res.json(await fn(await conectarDB(), req.body || {})); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    ubicPost('crear', crearUbicaciones);
    ubicPost('renombrar', renombrarUbicacion);
    ubicPost('mover', moverEstanteria);
    ubicPost('fusionar', fusionarEstanteria);
    ubicPost('explotar', explotarUbicacion);
    ubicPost('eliminar', eliminarUbicacion);
    ubicPost('asignar', asignarUbicacion);
    ubicPost('quitar', quitarUbicacion);
    ubicPost('ordenar', ordenarEstanterias);        // reordenar ESTANTERÍAS dentro del ámbito
    ubicPost('orden-libros', ordenarLibros);        // reordenar LIBROS dentro de una estantería
    ubicPost('nfc', registrarNfcUbicacion);

    // Detalle de UNA colección: cabecera/serie resuelta (editorial/CDU+descripción) + sus miembros
    // (números de revista en orden cronológico, o libros de la serie) para el drill-down del panel.
    // ── LA SERIE COMPLETA de una colección (utils/serie-completa.js): todos sus libros según el Fichero (con número) y
    //    Crossref (por ISSN), con los que tienes marcados y los huecos. Para «👻 Ver colección completa» (carátulas
    //    fantasma) y «📋 Lista» en la ficha de la colección. Local, sin red ni IA. Los enlaces para conseguir lo que
    //    falta (FUENTES_COPIA) solo para administradores, como en Descubrir. ──
    r.get('/colecciones/:id/completa', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const colId = new ObjectId(req.params.id);
            // NSFW (utils/filtro-nsfw.js): una colección marcada no existe para esta sesión, y de las demás no se
            // enseña como «lo tienes» un libro oculto (queda como hueco de la serie).
            if (await ocultarNsfw(req.usuario)) {
                const col = await db.collection('colecciones').findOne({ _id: colId }, { projection: { nsfw: 1 } });
                if (col?.nsfw) return res.status(404).json({ ok: false, motivo: 'colección no encontrada' });
            }
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            const r2 = await serieCompletaDeColeccion(db, colId, { condiciones });
            if (r2.ok && r2.disponible && req.usuario?.rol === 'admin') {
                const fuentes = fuentesCopia();
                for (const x of [...r2.numeradas, ...r2.sin_numero]) {
                    if (x.tengo) continue;
                    const consulta = encodeURIComponent(x.isbn || x.titulo || '');
                    x.enlaces = fuentes.map((f) => ({ nombre: f.nombre, url: String(f.url).replace('{q}', consulta) }));
                }
            }
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.get('/colecciones/:id', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const col = await db.collection('colecciones').findOne({ _id: new ObjectId(req.params.id) });
            if (!col) return res.status(404).json({ ok: false, motivo: 'colección no encontrada' });
            if (await ocultarNsfw(req.usuario) && col.nsfw) return res.status(404).json({ ok: false, motivo: 'colección no encontrada' });
            registrarVista(req, req.usuario, 'coleccion', col._id, { titulo: col.nombre }); // registro de actividad

            const esRevista = col.tipo === 'revista';
            // NSFW (utils/filtro-nsfw.js): la MISMA regla que el catálogo. Antes solo se miraba la marca propia
            // del miembro, y un libro de una OBRA marcada seguía saliendo en la colección.
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            const matchMiembros = conCondiciones({ coleccion: col._id }, condiciones);
            const ocultos = await cuantosOcultos(db, { coleccion: col._id }, condiciones);
            const proy = { ...PROY_VOL, clave_numero: 1, 'año_edicion': 1, mes_publicacion: 1, numero_issue: 1, coleccion_numero: 1, coleccion_numero_auto: 1,
                // Transmedia: para agrupar/filtrar los miembros por nivel (Stage) y rol del material.
                // `autores` (ObjectId) se resuelve a nombres abajo, para el filtro por título/autor del panel.
                nivel: 1, rol_material: 1, unidad: 1, naturaleza: 1, autores: 1 };
            // Revista → por clave/fecha. Libro → por Nº de colección NUMÉRICO (coleccion_numero es string, así
            // que $convert a double; sin número al final) para que la ficha de la serie salga 1,2,…,11 (no 1,11,2).
            const miembros = esRevista
                ? await db.collection('biblioteca').find(matchMiembros, { projection: proy })
                    .sort({ clave_numero: 1, 'año_edicion': 1 }).limit(2000).toArray()
                : await db.collection('biblioteca').aggregate([
                    { $match: matchMiembros },
                    { $addFields: { _cnum: { $convert: { input: '$coleccion_numero', to: 'double', onError: 1e9, onNull: 1e9 } } } },
                    { $sort: { _cnum: 1, titulo: 1 } },
                    { $limit: 2000 },
                    { $project: proy },
                  ]).toArray();

            // Resolver los nombres de autor de TODOS los miembros en UNA sola consulta (para el filtro por
            // título/autor del panel): se sustituye el array de ObjectId por el de nombres.
            const autIds = [...new Set(miembros.flatMap((m) => (m.autores || []).map(String)))];
            const autMap = new Map();
            if (autIds.length) {
                const docsAut = await db.collection('autores')
                    .find({ _id: { $in: autIds.map((id) => new ObjectId(id)) } }, { projection: { nombre: 1 } }).toArray();
                docsAut.forEach((a) => autMap.set(String(a._id), a.nombre));
            }
            for (const m of miembros) m.autores = (m.autores || []).map((id) => autMap.get(String(id))).filter(Boolean);

            res.json({
                ok: true,
                coleccion: {
                    _id: String(col._id), nombre: col.nombre, tipo: col.tipo || 'libro', issn: col.issn || null,
                    descripcion: col.descripcion || null, cdu: col.cdu || null, cdu_desc: await cduDesc(db, col.cdu),
                    editorial: await nombrePorId(db, 'editoriales', col.editorial),
                    fecha_inicio: col.fecha_inicio || null, fecha_fin: col.fecha_fin || null,
                    numeros_presentes: col.numeros_presentes ? Math.max(0, col.numeros_presentes - ocultos) : (esRevista ? miembros.length : 0),
                    revision_requerida: !!col.revision_requerida,
                    valoracion: col.valoracion || 0, nsfw: !!col.nsfw,
                },
                // Sin el UID de la etiqueta NFC de cada miembro para un invitado (ocultarMarcasPersonales).
                // `valoracion` siempre, también 0 (AF-4).
                miembros: miembros.map(d => (req.usuario?.rol === 'admin' ? { ...d, _id: String(d._id), valoracion: d.valoracion || 0 } : ocultarMarcasPersonales({ ...d, _id: String(d._id), valoracion: d.valoracion || 0 }))),
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Editar los datos propios de la COLECCIÓN (nombre, descripción, ISSN, editorial, CDU, fechas inicio/fin).
    r.post('/colecciones/:id/editar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await editarColeccion(await conectarDB(), req.params.id, req.body || {}));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Numerar / renumerar a mano los miembros de una colección de LIBROS. Un número puesto A MANO es
    // EDITORIAL y PREVALECE (coleccion_numero_auto:false); uno del «orden automático» se marca auto
    // (auto[docId]=true) para que un futuro número editorial pueda desplazarlo. Vacío = SIN número (válido:
    // hay colecciones sin numerar). body.numeros={docId:nº|""}, body.auto={docId:true}.
    r.post('/colecciones/:id/numerar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const colId = new ObjectId(req.params.id);
            const col = await db.collection('colecciones').findOne({ _id: colId });
            if (!col) return res.status(404).json({ ok: false, motivo: 'colección no encontrada' });
            const numeros = (req.body && req.body.numeros) || {};
            const auto = (req.body && req.body.auto) || {};
            // El número de una colección puede no ser un entero («12 bis», «III»), pero tiene un largo razonable; y cada
            // miembro apunta `fecha_actualizacion` para que su registro.json se rehaga con el número nuevo (Q-11).
            const ignorados = [];
            const ahora = new Date();
            for (const [docId, val] of Object.entries(numeros)) {
                if (!ObjectId.isValid(docId)) { ignorados.push({ _id: docId, valor: val, motivo: 'id inválido' }); continue; }
                const filtro = { _id: new ObjectId(docId), coleccion: colId }; // solo miembros de ESTA colección
                if (val === '' || val == null) {
                    await db.collection('biblioteca').updateOne(filtro, { $unset: { coleccion_numero: '', coleccion_numero_auto: '' }, $set: { fecha_actualizacion: ahora } });
                    continue;
                }
                const txt = String(val).trim();
                if (!txt || txt.length > 20) { ignorados.push({ _id: docId, valor: val, motivo: 'número vacío o de más de 20 caracteres' }); continue; }
                const r2 = await db.collection('biblioteca').updateOne(filtro, { $set: { coleccion_numero: txt, coleccion_numero_auto: !!auto[docId], fecha_actualizacion: ahora } });
                if (!r2.matchedCount) ignorados.push({ _id: docId, valor: val, motivo: 'no es un miembro de esta colección' });
            }
            const n = await db.collection('biblioteca').countDocuments({ coleccion: colId });
            await db.collection('colecciones').updateOne({ _id: colId }, { $set: { numeros_presentes: n, fecha_actualizacion: ahora } });
            res.json({ ok: true, miembros: n, ...(ignorados.length ? { ignorados } : {}) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // NUMERAR POR LOMOS: recibe una o varias FOTOS de los cantos de los libros de una serie (base64), lee
    // cada lomo con visión (título + número impreso + bbox) y los EMPAREJA con los miembros de la colección
    // por parecido de título. Devuelve una PROPUESTA para que el admin revise/ajuste antes de aplicarla (el
    // cliente recorta los lomos y llama a /numerar + /imagenes/anadir). No modifica nada aquí.
    r.post('/colecciones/:id/lomos', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const entrada = entradaDeLomos(req, MAX_LOMOS_COLECCION);
            if (entrada.error) return res.status(400).json({ ok: false, motivo: entrada.error });
            const db = await conectarDB();
            const colId = new ObjectId(req.params.id);
            const col = await db.collection('colecciones').findOne({ _id: colId });
            if (!col) return res.status(404).json({ ok: false, motivo: 'colección no encontrada' });
            const miembros = await db.collection('biblioteca')
                .find({ coleccion: colId })
                .project({ titulo: 1, isbn: 1, portada: 1, coleccion_numero: 1, volumen_numero: 1 })
                .toArray();
            if (!miembros.length) return res.status(400).json({ ok: false, motivo: 'la colección no tiene libros que numerar' });
            // Numerar: se ordena por el nº leído, y el nº de colección NO sirve de prueba (es lo que se corrige).
            const r2 = await analizarLomos({ ...entrada, candidatos: miembros, ordenarPorNumero: true, usarNumeroColeccion: false });
            if (r2.todoFallo) return res.status(502).json(respuestaFalloLomos(r2, entrada));
            res.json({
                ok: true, propuesta: r2.propuesta, sin_emparejar_miembros: r2.sinEmparejar, imagenes_n: entrada.imagenes.length,
                ...(r2.vacio ? { aviso: avisoLomosVacio(r2) } : {}),
                ...extrasDeLomos(r2, entrada),
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Lectura de lomos, común a la colección (numerar) y a la estantería (ordenar) ──────────────────────
    // Límites de lo que se lee de una vez. Lo que pase de ahí NO se lee, y la respuesta lo dice con
    // `recortado: true`, `recibidas` y `max` (encargo 24, Y-9: antes se recortaba sin decirlo). No se rechaza:
    // el panel antiguo manda todos los recortes que hace y dejaría de funcionar con una estantería larga.
    const MAX_LOMOS_COLECCION = 60;
    const MAX_LOMOS_ESTANTERIA = 80;
    const MAX_FOTOS_LOMOS = 8;

    // Lee del cuerpo `recortados`, `imagenes` e `ia` ('todas' por defecto, como antes | 'gratis': solo
    // proveedores gratuitos — Y-10). Devuelve { recortados, imagenes, ia, recibidas, max } o { error }.
    function entradaDeLomos(req, maxRecortados) {
        const recortados = !!req.body?.recortados; // true = cada imagen ya es UN lomo aislado (por el navegador)
        const todas = Array.isArray(req.body?.imagenes) ? req.body.imagenes : [];
        if (!todas.length) return { error: 'no se recibieron fotos de los lomos' };
        const ia = req.body?.ia ?? 'todas';
        if (!['todas', 'gratis'].includes(ia)) return { error: 'ia debe ser todas o gratis (leer lomos necesita visión)' };
        const max = recortados ? maxRecortados : MAX_FOTOS_LOMOS;
        return { recortados, imagenes: todas.slice(0, max), ia, recibidas: todas.length, max };
    }

    // Campos NUEVOS de la respuesta (la forma de siempre no cambia): qué no se pudo leer y por qué, quién
    // leyó (modo y proveedores) y, si hubo que recortar, cuántas llegaron y cuántas caben.
    function extrasDeLomos(r2, entrada) {
        return {
            fallidos: r2.fallidos,
            ia: r2.ia,
            ...(entrada.recibidas > entrada.max ? { recortado: true, recibidas: entrada.recibidas, max: entrada.max } : {}),
        };
    }
    function avisoLomosVacio(r2) {
        return r2.fallidos.length
            ? `La visión no detectó lomos legibles en lo que pudo leer; ${r2.fallidos.length} no se leyeron (ver fallidos).`
            : 'La visión no detectó lomos legibles.';
    }
    // Falló TODO (ninguna imagen se pudo leer): es un error, no «no hay lomos» (Y-8).
    function respuestaFalloLomos(r2, entrada) {
        return {
            ok: false,
            motivo: `la visión no pudo leer ningún lomo: ${r2.fallidos[0]?.motivo || 'sin respuesta'}`,
            imagenes_n: entrada.imagenes.length,
            ...extrasDeLomos(r2, entrada),
        };
    }

    // Lee los lomos (recortados por el navegador o fotos completas) con VISIÓN y los EMPAREJA con los
    // `candidatos` ([{_id, titulo, portada?, volumen_numero?, coleccion_numero?}]) por parecido de título y
    // número de tomo (emparejarLomos). La colección numera (ordenarPorNumero:true, ordena por el nº leído); la
    // estantería ordena (ordenarPorNumero:false, conserva el ORDEN FÍSICO de los recortes izquierda→derecha).
    // Toda la visión corre bajo la política `ia` (conPoliticaIA). Devuelve { propuesta, sinEmparejar, vacio,
    // fallidos: [{img, posicion, motivo}], todoFallo, ia: {modo, proveedores, de_pago, sin_ia_por_politica} }.
    async function analizarLomos({ recortados, imagenes, ia = 'todas', candidatos, ordenarPorNumero = false, usarNumeroColeccion = false }) {
        const partir = (s) => {
            const m = /^data:([^;]+);base64,([\s\S]+)$/.exec(String(s || ''));
            return m ? { mimeType: m[1], base64: m[2] } : { mimeType: 'image/jpeg', base64: String(s || '').replace(/^data:[^,]*,/, '') };
        };
        return conPoliticaIA(ia, async () => {
            const todos = [];
            const fallidos = [];
            if (recortados) {
                // El navegador ya aisló y enderezó cada lomo: una lectura por imagen (sin bbox), en lotes.
                const ls = await leerLomosRecortados(imagenes.map(partir));
                ls.forEach((l, i) => {
                    if (l.fallo) fallidos.push({ img: i, posicion: i + 1, motivo: l.fallo });
                    else if (l.titulo || l.numero || l.texto) todos.push({ ...l, orden: i + 1, bbox: null, img: i });
                });
            } else {
                // Fotos completas: la visión localiza y lee cada lomo (con bbox). Secuencial (no dispara 429).
                for (let i = 0; i < imagenes.length; i++) {
                    try {
                        const ls = await leerLomosImagen(partir(imagenes[i]));
                        for (const l of ls) todos.push({ ...l, img: i });
                    } catch (e) {
                        const motivo = String(e?.message || e).slice(0, 300);
                        console.warn(`   ↻ lomos: la imagen ${i + 1} falló (${motivo}).`);
                        fallidos.push({ img: i, posicion: i + 1, motivo });
                    }
                }
            }
            const pol = politicaIA();
            const infoIA = {
                modo: ia,
                proveedores: [...new Set((pol?.usados || []).map((u) => u.proveedor))],
                de_pago: (pol?.usados || []).some((u) => u.tier === 'paid'),
                sin_ia_por_politica: (pol?.bloqueos || 0) > 0,
            };
            const todoFallo = imagenes.length > 0 && fallidos.length === imagenes.length;
            if (!todos.length) {
                return {
                    propuesta: [], sinEmparejar: candidatos.map((m) => ({ _id: String(m._id), titulo: m.titulo })),
                    vacio: true, fallidos, todoFallo, ia: infoIA,
                };
            }
            const { asignacion, miembroUsado } = emparejarLomos(todos, candidatos, 0.3, { usarNumeroColeccion });
            const propuesta = todos.map((l, li) => {
                const a = asignacion.get(li);
                const m = a ? candidatos[a.mi] : null;
                return {
                    img: l.img,
                    bbox: l.bbox,
                    orden: l.orden,
                    titulo_detectado: l.titulo,
                    autor: l.autor,
                    numero: l.numero,
                    texto: l.texto,
                    doc_id: m ? String(m._id) : null,
                    doc_titulo: m ? m.titulo : null,
                    doc_portada: m ? m.portada || null : null,
                    doc_numero_actual: m && m.coleccion_numero != null ? String(m.coleccion_numero) : '',
                    // Y-11: una ambigua (otro libro empataba: tomos de título igual sin número) no pasa de 59.
                    confianza: confianzaDe(a),
                    ambiguo: !!a?.ambiguo,
                };
            });
            // Ordena por el número leído (los que lo traen primero) y luego por confianza, para una revisión cómoda.
            if (ordenarPorNumero) {
                propuesta.sort((x, y) => {
                    const nx = x.numero ? parseInt(x.numero, 10) : 1e9, ny = y.numero ? parseInt(y.numero, 10) : 1e9;
                    return nx - ny || y.confianza - x.confianza;
                });
            }
            const sinEmparejar = candidatos.filter((_, mi) => !miembroUsado.has(mi)).map((m) => ({ _id: String(m._id), titulo: m.titulo }));
            return { propuesta, sinEmparejar, vacio: false, fallidos, todoFallo: false, ia: infoIA };
        });
    }

    // Ordenar una ESTANTERÍA por la foto de sus lomos: empareja cada lomo con un libro de la estantería. El
    // orden de la propuesta = el de los recortes (izquierda→derecha); el cliente reordena la lista y el admin
    // corrige antes de guardar (híbrido). No numera ni mueve ficheros.
    r.post('/ubicaciones/lomos', async (req, res) => {
        try {
            const entrada = entradaDeLomos(req, MAX_LOMOS_ESTANTERIA);
            if (entrada.error) return res.status(400).json({ ok: false, motivo: entrada.error });
            const db = await conectarDB();
            const { docs } = await librosDeEstanteria(db, { ambito: req.body?.ambito, estanteria: req.body?.estanteria });
            const candidatos = (docs || []).map((d) => ({
                _id: d._id, titulo: d.titulo, portada: d.portada,
                volumen_numero: d.volumen_numero, coleccion_numero: d.coleccion_numero,
            }));
            if (!candidatos.length) return res.status(400).json({ ok: false, motivo: 'la estantería no tiene libros' });
            // Ordenar: aquí el nº de colección SÍ sirve para separar dos libros de título igual.
            const r2 = await analizarLomos({ ...entrada, candidatos, ordenarPorNumero: false, usarNumeroColeccion: true });
            if (r2.todoFallo) return res.status(502).json(respuestaFalloLomos(r2, entrada));
            res.json({
                ok: true, propuesta: r2.propuesta, sin_emparejar: r2.sinEmparejar, imagenes_n: entrada.imagenes.length,
                aviso: r2.vacio ? avisoLomosVacio(r2) : undefined,
                ...extrasDeLomos(r2, entrada),
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Ficha COMPLETA de un documento: nombres resueltos (autores/editorial/colección/CDU+descripción),
    // imágenes y portada, y la URL del fichero original (servido en /recursos) para previsualizar
    // (PDF embebido), abrir en pestaña o descargar. Se omiten los ObjectId crudos y campos internos.
    r.get('/documentos/:id', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            let doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            // Documento FUSIONADO en otro (versiones del mismo libro): su id redirige al principal, para que los
            // enlaces guardados y las etiquetas NFC impresas sigan abriendo el libro.
            if (!doc) {
                const red = await db.collection('redirecciones').findOne({ _id: new ObjectId(req.params.id) });
                if (red?.a) doc = await db.collection('biblioteca').findOne({ _id: red.a });
            }
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc))
                return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });

            const { autores, autores_ids, editorial, contribuciones } = await resolverNombres(db, doc);
            const colDoc = doc.coleccion
                ? await db.collection('colecciones').findOne({ _id: doc.coleccion }, { projection: { nombre: 1, tipo: 1, issn: 1 } })
                : null;
            const coleccion = colDoc?.nombre || doc.coleccion_nombre || null;
            const obra = doc.obra
                ? { _id: String(doc.obra), titulo: await nombrePorId(db, 'obras', doc.obra, 'titulo') } : null;

            const limpio = { ...doc, _id: String(doc._id) };
            for (const k of ['autores', 'editorial', 'coleccion', 'coleccion_nombre', 'obra', 'contribuciones',
                '_portadas_remotas', 'mantenimiento', 'mantenimiento_firma']) delete limpio[k];
            // Marcas PERSONALES del administrador (cuánto leyó, si le gustó) y el UID de la etiqueta NFC del libro: no
            // son para un invitado (29-dic, informe de BiblioLud). Le llegan sin ellas, como a un libro sin marcar.
            if (req.usuario?.rol !== 'admin') ocultarMarcasPersonales(limpio);
            // Adjuntos marcados «solo admin»: un INVITADO no los ve (ni en la lista ni en el badge). El admin sí.
            if (Array.isArray(limpio.adjuntos) && req.usuario?.rol !== 'admin') {
                limpio.adjuntos = limpio.adjuntos.filter((a) => !a.soloAdmin);
                limpio.material_adjunto = limpio.adjuntos.length;
            }

            // Clasificaciones (CDU/Dewey/LCC): código + título CONCISO (de caché, SIN IA aquí) + nº de
            // documentos con ese mismo código. El texto extenso se pide aparte en GET /clasificacion.
            const coll = db.collection('biblioteca');
            const cdesc = await cduDesc(db, doc.cdu);
            const tituloCache = async (sistema, codigo) => {
                if (!codigo) return null;
                // La que se ENSEÑA (rehecha a mano › oficial del LC Outline › la de IA): ver descripcionVigente.
                const d = await descripcionVigente(db, sistema, codigo);
                return d?.titulo_es || null;
            };
            const clasificaciones = [];
            if (doc.cdu)   clasificaciones.push({ sistema: 'cdu',   codigo: doc.cdu,   titulo: cdesc?.titulo_es || null, n: await coll.countDocuments({ cdu: doc.cdu }) });
            if (doc.dewey) clasificaciones.push({ sistema: 'dewey', codigo: doc.dewey, titulo: await tituloCache('dewey', doc.dewey), n: await coll.countDocuments({ dewey: doc.dewey }) });
            if (doc.lcc)   clasificaciones.push({ sistema: 'lcc',   codigo: doc.lcc,   titulo: await tituloCache('lcc', doc.lcc), n: await coll.countDocuments({ lcc: doc.lcc }) });

            // Tamaño esperado de las descargas (ZIP «Todo», «Solo el libro», cada adjunto, la playlist) para
            // reflejarlo en los enlaces. Best-effort: si la carpeta no está, `tamanos` viene null y no se muestra.
            limpio.tamanos = await tamanosDescarga(doc, req.usuario?.rol === 'admin').catch(() => null);

            // Descargas FIRMADAS de vida corta (informe de BiblioLud J, 30-dic): el fichero, la carpeta entera
            // («todo», ZIP) y cada adjunto, con un testigo `s` de este documento que caduca a los
            // DESCARGA_FIRMADA_MIN minutos. Así un cliente que no pone el testigo de sesión en la dirección puede bajar
            // un fichero grande, o uno oculto a invitados que esta sesión sí ve. Campos añadidos; un libro en papel
            // no tiene nada que bajar (null).
            const idTxt = String(doc._id);
            const esDigitalFicha = !(doc.formatos || []).includes('papel') || !!doc.nombre_archivo;
            const firma = esDigitalFicha && doc.ruta_base ? firmarDescarga(idTxt, { admin: req.usuario?.rol === 'admin', usuario: req.usuario?.usuario, rol: req.usuario?.rol, sesion: tokenDe(req) }) : null;
            const firmada = (consulta) => (firma ? `/api/descargar/${idTxt}?${consulta}&s=${encodeURIComponent(firma.token)}` : null);
            const descargas = {
                descarga_url: doc.nombre_archivo ? firmada('que=archivo') : firmada('que=principal'),
                descarga_todo_url: firmada('que=todo'),
                descarga_caduca: firma ? new Date(firma.exp).toISOString() : null,
                // El testigo solo, para que el panel arme sus otras descargas (pistas, solo el libro) con `&s=` en vez
                // de poner la sesión en la dirección (encargo 26, menor). Campo añadido.
                descarga_testigo: firma ? firma.token : null,
            };
            if (firma && Array.isArray(limpio.adjuntos)) {
                limpio.adjuntos = limpio.adjuntos.map((a) => (a && a.nombre && !/[\\/]/.test(a.nombre)
                    ? { ...a, descarga_url: firmada('adjunto=' + encodeURIComponent(a.nombre)) } : a));
            }
            // ¿Lo ve un invitado sin permiso NSFW? (la marca propia, la de su obra o la de su colección; antes solo
            // venía la propia `nsfw`). Campo añadido.
            const ocultoAInvitados = await docOcultoPorNsfw(db, doc);
            // Libro HTML (encargo 17 de BiblioLud): dirección FIRMADA de su página de entrada. Se abre con origen
            // opaco (CSP sandbox) y sus imágenes y estilos no llevarían la cookie de /recursos; con el testigo en
            // la ruta, sus direcciones relativas lo heredan. Vale RECURSOS_FIRMADO_H horas. Campo añadido.
            let htmlUrl = null;
            if (doc.html?.entrada && doc.ruta_base) {
                // Con la huella de ESTA sesión: cerrarla anula el enlace (encargo 19, T-5).
                const pref = firmarPrefijoRecursos(String(doc.ruta_base).replace(/\/+$/, ''), {
                    usuario: req.usuario?.usuario, rol: req.usuario?.rol, horas: Number(process.env.RECURSOS_FIRMADO_H) || 2,
                    sesion: tokenDe(req) });
                htmlUrl = urlFirmadaRecurso(pref.token, `${String(doc.ruta_base).replace(/\/+$/, '')}/${doc.html.entrada}`);
            }

            registrarVista(req, req.usuario, 'documento', doc._id, { titulo: doc.titulo }); // registro de actividad

            res.json({
                ok: true, doc: limpio, autores, autores_ids, editorial, coleccion, contribuciones,
                editorial_id: doc.editorial ? String(doc.editorial) : null,   // para enlazar la editorial de la ficha al Catálogo filtrado
                coleccion_id: doc.coleccion ? String(doc.coleccion) : null,
                coleccion_tipo: colDoc?.tipo || null, coleccion_issn: colDoc?.issn || null,
                cdu_desc: cdesc, clasificaciones, obra,
                archivo_url: urlArchivo(doc), nombre_archivo: doc.nombre_archivo || null,
                ...descargas,
                oculto_a_invitados: ocultoAInvitados,
                html_url: htmlUrl,
                // Ruta de RED (Windows) de su carpeta y de su fichero: «📋 Copiar ruta» / «📂 Abrir carpeta». Solo admin.
                ...(req.usuario?.rol === 'admin' ? rutaDeRed(doc) : {}),
                // Una ficha con solo `portada` (sin imagenes[]) la enseña como su primera imagen: así el editor de
                // imágenes puede quitarla o ponerle otra (ver imagenes-doc·cargarDoc).
                imagenes: (doc.imagenes || []).length ? doc.imagenes : (doc.portada ? [{ ruta: doc.portada, tipo: 'portada', origen: 'previa' }] : []),
                portada: doc.portada || null,
                audios: doc.audios || [],   // audiolibro / lectura con audio: playlist para el reproductor
                textos: doc.textos || [],   // varios textos (PDF/EPUB/anexo…): selector del visor
            });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ORDENAR una lista de documentos (por ids) según un criterio — para el etiquetado NFC por lotes, que
    // recibía los ids en orden de SELECCIÓN (aleatorio). Devuelve los ids ordenados. criterio:
    //   'ingreso'   → por fecha/hora de ingreso (asc).
    //   'coleccion' → por colección/obra y nº de volumen (numérico) y luego título.
    r.post('/documentos/orden', async (req, res) => {
        try {
            const b = req.body || {};
            const oids = (Array.isArray(b.ids) ? b.ids : []).filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id));
            if (!oids.length) return res.json({ ok: true, ids: [] });
            const db = await conectarDB();
            const docs = await db.collection('biblioteca').find(
                { _id: { $in: oids } },
                { projection: { fecha_ingreso: 1, coleccion_nombre: 1, coleccion_numero: 1, volumen_numero: 1, obra_titulo: 1, titulo: 1 } },
            ).toArray();
            const ms = (d) => { const t = d.fecha_ingreso ? new Date(d.fecha_ingreso).getTime() : 0; return Number.isFinite(t) ? t : 0; };
            const num = (d) => { const v = parseInt(d.coleccion_numero != null ? d.coleccion_numero : d.volumen_numero, 10); return Number.isFinite(v) ? v : Infinity; };
            const grupo = (d) => String(d.coleccion_nombre || d.obra_titulo || '￿'); // sin colección → al final
            const porTitulo = (a, c) => String(a.titulo || '').localeCompare(String(c.titulo || ''), 'es', { numeric: true });
            if (b.criterio === 'coleccion') {
                docs.sort((a, c) => grupo(a).localeCompare(grupo(c), 'es', { numeric: true }) || num(a) - num(c) || porTitulo(a, c));
            } else { // 'ingreso' (por defecto)
                docs.sort((a, c) => ms(a) - ms(c) || porTitulo(a, c));
            }
            res.json({ ok: true, ids: docs.map(d => String(d._id)) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // VALORACIÓN (estrellas 0..5, estilo Lightroom) y NSFW para documentos / obras / colecciones (solo
    // admin). La valoración es INDEPENDIENTE por nivel: una colección 1★ puede tener un documento 5★.
    // NSFW en una obra/colección PROPAGA a sus miembros actuales Y futuros vía el filtro de invitados
    // (condicionNsfwDocs/docOcultoParaGuest comprueban el nsfw del padre en cada consulta).
    const COLS_RATING = { documentos: 'biblioteca', obras: 'obras', colecciones: 'colecciones' };
    for (const [ruta, coleccion] of Object.entries(COLS_RATING)) {
        r.post(`/${ruta}/:id/valoracion`, async (req, res) => {
            try {
                if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
                if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
                const v = Math.round(Number(req.body?.valoracion));
                if (!(v >= 0 && v <= 5)) return res.status(400).json({ ok: false, motivo: 'valoración fuera de rango (0..5)' });
                const db = await conectarDB();
                const r2 = await db.collection(coleccion).updateOne({ _id: new ObjectId(req.params.id) }, { $set: { valoracion: v, fecha_actualizacion: new Date() } });
                if (!r2.matchedCount) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
                res.json({ ok: true, valoracion: v });
            } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
        });
        r.post(`/${ruta}/:id/nsfw`, async (req, res) => {
            try {
                if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
                if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
                const nsfw = !!req.body?.nsfw;
                const db = await conectarDB();
                const _id = new ObjectId(req.params.id);
                const r2 = await db.collection(coleccion).updateOne({ _id }, { $set: { nsfw, fecha_actualizacion: new Date() } });
                if (!r2.matchedCount) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
                // PROPAGAR a los miembros ACTUALES (obra/colección). Los FUTUROS heredan en la ingesta
                // (motor-catalogo) y, para invitados, el filtro nsfw del padre ya los oculta igualmente.
                // `propagado` = los que CAMBIAN; `miembros` = cuántos tiene el conjunto (encargo 31, AF-2: «de cuántos»).
                let propagado = 0, miembros = 0;
                const campoMiembro = ruta === 'obras' ? 'obra' : ruta === 'colecciones' ? 'coleccion' : null;
                if (campoMiembro) {
                    const rm = await db.collection('biblioteca').updateMany({ [campoMiembro]: _id }, { $set: { nsfw } });
                    propagado = rm.modifiedCount;
                    miembros = rm.matchedCount;
                }
                res.json({ ok: true, nsfw, propagado, ...(campoMiembro ? { miembros } : {}) });
            } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
        });
    }

    // LEÍDO (PROGRESO de lectura 0..5) y ME GUSTA (👍/👎) — SOLO documentos, SOLO admin. Son marcas PRIVADAS del
    // administrador (progreso personal de lectura + pulgar), invisibles a invitados. Análogas a la valoración,
    // pero: 'leido' es PROGRESO (leí el libro entero / medio / algunos capítulos), no una nota; 'like' es un
    // pulgar arriba/abajo. Se guardan con $set y se BORRAN con $unset (0 / sin voto → el campo desaparece).
    r.post('/documentos/:id/leido', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const v = Math.round(Number(req.body?.leido));
            if (!(v >= 0 && v <= 5)) return res.status(400).json({ ok: false, motivo: 'leído fuera de rango (0..5)' });
            const db = await conectarDB();
            const upd = v > 0
                ? { $set: { leido: v, fecha_actualizacion: new Date() } }
                : { $unset: { leido: '' }, $set: { fecha_actualizacion: new Date() } };
            const r2 = await db.collection('biblioteca').updateOne({ _id: new ObjectId(req.params.id) }, upd);
            if (!r2.matchedCount) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
            res.json({ ok: true, leido: v });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // ADJUNTOS (admin): marcar/quitar «solo admin» y BORRAR un adjunto (a la Papelera, recuperable). El
    // `nombre` es la entrada de PRIMER NIVEL en la carpeta (única en disco); se valida que sea un segmento
    // simple (sin «/», «\» ni «..») para no salir de la carpeta.
    const segmentoSimple = (n) => !!n && !/[\\/]/.test(n) && n !== '..' && n !== '.';
    r.post('/documentos/:id/adjuntos/soloadmin', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const nombre = String(req.body?.nombre || '');
            const soloAdmin = !!req.body?.soloAdmin;
            if (!segmentoSimple(nombre)) return res.status(400).json({ ok: false, motivo: 'adjunto no válido' });
            const db = await conectarDB();
            const r2 = await db.collection('biblioteca').updateOne(
                { _id: new ObjectId(req.params.id), 'adjuntos.nombre': nombre },
                { $set: { 'adjuntos.$.soloAdmin': soloAdmin, fecha_actualizacion: new Date() } });
            if (!r2.matchedCount) return res.status(404).json({ ok: false, motivo: 'adjunto no encontrado' });
            res.json({ ok: true, nombre, soloAdmin });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/adjuntos/borrar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const nombre = String(req.body?.nombre || '');
            if (!segmentoSimple(nombre)) return res.status(400).json({ ok: false, motivo: 'adjunto no válido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) }, {
                projection: { ruta_base: 1, adjuntos: 1, titulo: 1, nombre_archivo: 1, versiones: 1, audios: 1, textos: 1, imagenes: 1, portada: 1 },
            });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            // Solo se quita lo que la ficha tiene APUNTADO como adjunto (M-16): antes valía cualquier entrada del primer
            // nivel de la carpeta (registro.json, el PDF principal, Capítulos/…). Y aunque conste, no lo que la ficha usa
            // (una carpeta Audio/ apuntada como adjunto lleva las pistas del reproductor).
            if (!(doc.adjuntos || []).some((a) => a?.nombre === nombre)) return res.status(404).json({ ok: false, motivo: 'adjunto no encontrado' });
            const protegido = motivoElementoProtegido(doc, nombre);
            if (protegido) return res.status(409).json({ ok: false, motivo: `no se quita «${nombre}»: ${protegido}` });
            const carpeta = carpetaDeDoc(doc);
            const abs = path.resolve(path.join(carpeta, nombre));
            if (abs !== path.resolve(carpeta) && !abs.startsWith(path.resolve(carpeta) + path.sep))
                return res.status(400).json({ ok: false, motivo: 'ruta no permitida' });
            // A la PAPELERA (nunca borrar): reciclar el fichero/carpeta del adjunto.
            const conta = await stat(abs).then((s) => s.isDirectory(), () => null);
            if (conta === null) { /* ya no está en disco: solo se quita del registro */ }
            else if (conta) await reciclarCarpeta(abs, `adjunto-borrado-${doc.titulo || doc._id}`).catch(() => null);
            else await reciclar([abs], `adjunto-borrado-${doc.titulo || doc._id}`).catch(() => null);
            // Si la Papelera no lo admitió, sigue en la carpeta: la ficha no deja de nombrarlo (M-7).
            if (conta !== null && await stat(abs).then(() => true, () => false))
                return res.status(500).json({ ok: false, motivo: 'la Papelera no admitió el adjunto: sigue en su carpeta y en la ficha' });
            const adjuntos = (doc.adjuntos || []).filter((a) => a.nombre !== nombre);
            await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: { adjuntos, material_adjunto: adjuntos.length, fecha_actualizacion: new Date() } });
            res.json({ ok: true, nombre, material_adjunto: adjuntos.length });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/like', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const raw = req.body?.like;
            const like = raw === 'up' || raw === 'down' ? raw : null;
            const db = await conectarDB();
            const upd = like
                ? { $set: { like, fecha_actualizacion: new Date() } }
                : { $unset: { like: '' }, $set: { fecha_actualizacion: new Date() } };
            const r2 = await db.collection('biblioteca').updateOne({ _id: new ObjectId(req.params.id) }, upd);
            if (!r2.matchedCount) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
            res.json({ ok: true, like });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ─────────────────────────────────────────────────────────────────────────────────────────────────────
    // FICHAS DE LECTURA: registros de lectura personales enlazados a un documento/obra/colección (o el comentario
    // de una selección). Cada ficha es de la cuenta que la creó (`creada_por`, de la SESIÓN): el administrador ve
    // y toca todas; un invitado solo las suyas, y solo sobre lo que puede ver (NSFW). La puerta general de
    // escrituras (`auth.js·autenticar`) deja pasar a los invitados SOLO estas rutas (`ESCRITURAS_INVITADO`); el
    // dueño se comprueba aquí. La imagen del texto rico se sube por multipart en app.js
    // (POST /fichas-lectura/:id/imagen). Carpeta de imágenes de una ficha: DIR_CDU/.fichas-lectura/<fichaId>/.
    // ─────────────────────────────────────────────────────────────────────────────────────────────────────
    const esAdminFicha = (req) => req.usuario?.rol === 'admin';
    // Cuenta por la que se filtran las fichas: null (todas) para el administrador; la suya para un invitado.
    const duenoFiltro = (req) => (esAdminFicha(req) ? null : req.usuario?.usuario || '\u0000sin-usuario');
    const kb = (v) => Buffer.byteLength(String(v || ''), 'utf8') / 1024;
    // Tope del texto rico YA saneado (lo que se guardaría). null = cabe; si no, el motivo.
    const textoDemasiadoGrande = (req, body) => {
        if (!body || !('notas_html' in body)) return null;
        const tope = Number(esAdminFicha(req) ? process.env.FICHAS_LECTURA_NOTAS_KB : process.env.FICHAS_LECTURA_NOTAS_KB_INVITADO) || 200;
        return kb(sanearHtml(String(body.notas_html || ''))) > tope ? `las notas superan el tamaño máximo (${tope} KB)` : null;
    };
    // ¿Puede esta sesión ver la entidad enlazada? Una `seleccion` es solo del administrador; un documento, obra o
    // colección oculta por NSFW no existe para un invitado sin permiso (mismo 404 que su ficha).
    //   → null si puede, o {status, motivo}.
    const accesoEntidadFicha = async (db, req, ambito, ref) => {
        if (esAdminFicha(req)) return null;
        // La nota de una SELECCIÓN: solo sobre una selección suya (las selecciones son de cada cuenta, §G).
        if (ambito === 'seleccion') {
            const d = await duenoDeSeleccion(db, ref);
            if (!d || d.efimera) return { status: 404, motivo: 'la entidad enlazada no existe' };
            return d.creada_por === req.usuario?.usuario ? null : { status: 403, motivo: 'esa selección no es tuya' };
        }
        if (!(await ocultarNsfw(req.usuario))) return null;
        const id = new ObjectId(ref);
        if (ambito === 'documento') {
            const doc = await db.collection('biblioteca').findOne({ _id: id }, { projection: { nsfw: 1, obra: 1, coleccion: 1 } });
            if (doc && (await docOcultoPorNsfw(db, doc))) return { status: 404, motivo: 'la entidad enlazada no existe' };
        } else {
            const ent = await db.collection(COL_POR_AMBITO[ambito]).findOne({ _id: id }, { projection: { nsfw: 1 } });
            if (ent?.nsfw) return { status: 404, motivo: 'la entidad enlazada no existe' };
        }
        return null;
    };
    // LISTAR las fichas de una entidad: GET /fichas-lectura?ambito=documento&ref=<id>
    r.get('/fichas-lectura', async (req, res) => {
        try {
            const { ambito, ref } = req.query;
            if (!COL_POR_AMBITO[ambito] || !ObjectId.isValid(ref)) return res.status(400).json({ ok: false, motivo: 'ámbito/ref inválidos' });
            const db = await conectarDB();
            const veto = await accesoEntidadFicha(db, req, ambito, ref);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            const fichas = await conEstadoDocumento(db, await listarFichas(db, ambito, ref, { creadaPor: duenoFiltro(req) }));
            res.json({ ok: true, fichas: fichas.map((f) => conMia(f, req.usuario?.usuario)) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // CREAR una ficha (borrador) enlazada a una entidad: POST /fichas-lectura { ambito, ref, ...campos }
    r.post('/fichas-lectura', async (req, res) => {
        try {
            const { ambito, ref } = req.body || {};
            if (!COL_POR_AMBITO[ambito] || !ObjectId.isValid(ref)) return res.status(400).json({ ok: false, motivo: 'ámbito/ref inválidos' });
            const db = await conectarDB();
            const veto = await accesoEntidadFicha(db, req, ambito, ref);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            if (!(await entidadExiste(db, ambito, ref))) return res.status(404).json({ ok: false, motivo: 'la entidad enlazada no existe' });
            const grande = textoDemasiadoGrande(req, req.body);
            if (grande) return res.status(413).json({ ok: false, motivo: grande });
            if (!esAdminFicha(req)) {
                const tope = Number(process.env.FICHAS_LECTURA_MAX_INVITADO) || 200;
                if ((await contarFichasDe(db, req.usuario.usuario)) >= tope)
                    return res.status(409).json({ ok: false, motivo: `has llegado al máximo de fichas de lectura (${tope})` });
            }
            const ficha = await crearFicha(db, req.body || {}, { creadaPor: req.usuario?.usuario || null });
            res.json({ ok: true, ficha: conMia(ficha, req.usuario?.usuario) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Ficha existente que esta sesión puede MODIFICAR: el administrador, cualquiera; un invitado, solo una suya
    // (ajena → 403) y solo si aún puede ver aquello a lo que está enlazada. → {ficha} o {status, motivo}.
    const fichaModificable = async (db, req, id) => {
        const ficha = await obtenerFicha(db, id);
        if (!ficha) return { status: 404, motivo: 'ficha no encontrada' };
        if (esAdminFicha(req)) return { ficha };
        if (ficha.creada_por !== req.usuario?.usuario) return { status: 403, motivo: 'esa ficha de lectura no es tuya' };
        const veto = await accesoEntidadFicha(db, req, ficha.ambito, String(ficha.ref));
        return veto || { ficha };
    };
    // ACTUALIZAR los campos presentes de una ficha: POST /fichas-lectura/:id { ...campos }
    r.post('/fichas-lectura/:id', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const acc = await fichaModificable(db, req, req.params.id);
            if (!acc.ficha) return res.status(acc.status).json({ ok: false, motivo: acc.motivo });
            const grande = textoDemasiadoGrande(req, req.body);
            if (grande) return res.status(413).json({ ok: false, motivo: grande });
            const ficha = await actualizarFicha(db, req.params.id, req.body || {}, { creadaPor: duenoFiltro(req) });
            if (!ficha) return res.status(404).json({ ok: false, motivo: 'ficha no encontrada' });
            const [conEstado] = await conEstadoDocumento(db, [ficha]);   // S-1: ¿sigue existiendo su documento?
            res.json({ ok: true, ficha: conMia(conEstado, req.usuario?.usuario) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // BORRAR una ficha (y reciclar su carpeta de imágenes a la Papelera, nunca borrado duro).
    r.post('/fichas-lectura/:id/borrar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const acc = await fichaModificable(db, req, req.params.id);
            if (!acc.ficha) return res.status(acc.status).json({ ok: false, motivo: acc.motivo });
            const ficha = await borrarFicha(db, req.params.id, { creadaPor: duenoFiltro(req) });
            if (!ficha) return res.status(404).json({ ok: false, motivo: 'ficha no encontrada' });
            const carpetaImgs = path.join(DIR_CDU, '.fichas-lectura', String(ficha._id));
            const existe = await stat(carpetaImgs).then((s) => s.isDirectory(), () => false);
            if (existe) await reciclarCarpeta(carpetaImgs, `ficha-lectura-borrada-${ficha._id}`).catch(() => {});
            res.json({ ok: true });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Campos relevantes a comparar antes/después de conformar para mostrar "qué cambió".
    const CAMPOS_DIFF = ['titulo', 'subtitulo', 'cdu', 'dewey', 'lcc', 'lccn', 'portada', 'ruta_base',
        'nombre_archivo', 'sinopsis', 'año_edicion', 'idioma', 'estado_verificacion', 'isbn', 'issn'];
    const snapshot = (d) => { const o = {}; for (const k of CAMPOS_DIFF) o[k] = d?.[k] ?? null; o.imagenes = (d?.imagenes || []).length; return o; };
    const diffSnap = (a, b) => {
        const out = [];
        for (const k of [...CAMPOS_DIFF, 'imagenes']) {
            const va = a[k], vb = b[k];
            if (JSON.stringify(va) !== JSON.stringify(vb)) out.push({ campo: k, de: va, a: vb });
        }
        return out;
    };

    // CONFORMADOR para UN documento (botón de la ficha): ejecuta las tareas de mantenimiento (portada,
    // re-clasificar CDU + mover carpeta, regenerar sidecars…) solo sobre este doc. Devuelve los cambios.
    r.post('/documentos/:id/conformar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const col = db.collection('biblioteca');
            const id = new ObjectId(req.params.id);
            const antes = await col.findOne({ _id: id });
            if (!antes) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            // `sinIA` (opción del cliente, P-17): como en «Enriquecer», ninguna IA; lo que la necesitaba queda pendiente.
            const r2 = await conformarAlIngerir(id, { sinIA: !!(req.body && req.body.sinIA) });
            if (!r2.ok) return res.json({ ok: false, motivo: r2.motivo === 'locked' ? 'documento bloqueado (locked): el Conformador no lo toca' : (r2.motivo === 'fuera-de-contenedor' ? 'el Conformador solo corre en el NAS (junto a los ficheros)' : r2.motivo) });
            const despues = await col.findOne({ _id: id });
            res.json({ ok: true, cambios: diffSnap(snapshot(antes), snapshot(despues)), n: r2.cambios, ...(r2.tareas_sin_ia ? { tareas_sin_ia: r2.tareas_sin_ia } : {}) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // EDICIÓN MANUAL de un documento (ficha → ✏️ Editar; solo admin): lista blanca de campos + lock.
    r.post('/documentos/:id/editar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await editarDocumento(await conectarDB(), req.params.id, req.body || {}));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ENRIQUECEDOR para UN documento (botón de la ficha): re-consulta APIs/IA y mejora el registro
    // (rellena huecos; corrige título/autor solo si eran basura). Devuelve la lista de cambios.
    r.post('/documentos/:id/enriquecer', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            if (doc.locked) return res.json({ ok: false, motivo: 'documento bloqueado (locked)' });
            // `sinIA` (opción del cliente): impide la única IA del enriquecimiento (clasificar la CDU por texto).
            const r2 = await reenriquecerDoc(db, doc, { sinIA: !!(req.body && req.body.sinIA) });
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // COTEJAR POR ISBN/ISSN (botón junto al identificador): recopila TODO del Fichero + APIs (con o sin IA) y lo
    // coteja con lo del documento, para reemplazar lo que se elija (los cambios se aplican en /aplicar). Admin
    // (POST → la puerta de autenticar ya lo restringe; los invitados nunca disparan IA).
    r.post('/documentos/:id/cotejar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            res.json(await investigarIdentificador(db, doc, { usarIA: req.body?.usarIA === true }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // APLICAR el cotejo: reemplaza los campos elegidos por los entrantes (editarDocumento → reubica si cambia la
    // CDU) y regenera sidecars. alcance: 'doc' (este) | 'compartidos' (los que comparten el ISBN — nunca por ISSN —,
    // con tope; `docIds` opcional = la lista que enseñó /cotejar, y solo se tocan los que de verdad lo comparten).
    r.post('/documentos/:id/cotejar/aplicar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const campos = (req.body && typeof req.body.campos === 'object' && req.body.campos) || {};
            let docIds = [doc._id];
            if (req.body?.alcance === 'compartidos') {
                const alc = await alcanceCompartidos(db, doc, Array.isArray(req.body?.docIds) ? req.body.docIds : null);
                if (!alc.ok) return res.json({ ok: false, motivo: alc.motivo });
                docIds = alc.ids;
            }
            res.json({ ...(await aplicarCotejo(db, { docIds, campos })), alcanceDocs: docIds.length });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // COTEJAR + APLICAR en UN paso (para el cotejo EN LOTE): investiga por ISBN/ISSN (Fichero + APIs, con/sin IA)
    // y aplica los `campos` ELEGIDOS solo DONDE el entrante DIFIERE. Reutiliza investigarIdentificador +
    // aplicarCotejo (que reubica la carpeta si cambia la CDU y regenera sidecars). Admin (autenticar guarda POST).
    r.post('/documentos/:id/cotejar-aplicar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            if (doc.locked) return res.json({ ok: false, motivo: 'documento bloqueado (locked)' });
            const inv = await investigarIdentificador(db, doc, { usarIA: req.body?.usarIA === true });
            if (!inv.ok) return res.json({ ok: false, motivo: inv.motivo, sinIdentificador: /ISBN ni ISSN/i.test(inv.motivo || '') });
            const elegidos = new Set(Array.isArray(req.body?.campos) ? req.body.campos : []);
            const campos = {};
            for (const c of inv.campos) if (c.difiere && elegidos.has(c.campo) && c.entrante != null && c.entrante !== '') campos[c.campo] = c.entrante;
            if (!Object.keys(campos).length) return res.json({ ok: true, cambios: [], sinCambios: true });
            const r2 = await aplicarCotejo(db, { docIds: [doc._id], campos });
            res.json({ ok: r2.ok !== false, cambios: Object.keys(campos), reubicada: (r2.reubicadas || 0) > 0, motivo: (r2.errores || [])[0] || null });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // COMPLETAR A FONDO — modo SUPERVISADO (ficha). Previsualizar: lee las páginas del propio libro con la
    // visión y devuelve el BALANCE (antes/después) + calidad + `propuesta`, SIN escribir nada. Admin.
    r.post('/documentos/:id/a-fondo', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            // `ia`: 'todas' (por defecto, como antes) | 'gratis' | 'ninguna' (encargo 22, W-6). La respuesta añade `ia`:
            // el modo y qué proveedor contestó (vacío = no hizo falta IA, o no la hubo).
            const modo = req.body?.ia ?? 'todas';
            if (!['todas', 'gratis', 'ninguna'].includes(modo)) return res.status(400).json({ ok: false, motivo: 'ia debe ser todas, gratis o ninguna' });
            const r2 = await conPoliticaIA(modo, async () => {
                const a = await analizarAFondo(db, doc);
                const pol = politicaIA();
                return { ...a, ia: { modo, proveedores: [...new Set((pol?.usados || []).map((u) => u.proveedor))],
                    de_pago: (pol?.usados || []).some((u) => u.tier === 'paid'), sin_ia_por_politica: (pol?.bloqueos || 0) > 0 } };
            });
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Aplicar los campos elegidos del balance (resuelve nombres→personas y persiste). Admin.
    r.post('/documentos/:id/a-fondo/aplicar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            if (doc.locked) return res.json({ ok: false, motivo: 'documento bloqueado (locked)' });
            // Los campos a aplicar se dicen siempre (W-5): sin ellos, antes se aplicaba TODO lo que trajera la propuesta.
            const campos = req.body?.campos;
            if (!Array.isArray(campos) || !campos.length || !campos.every((c) => typeof c === 'string'))
                return res.status(400).json({ ok: false, motivo: 'campos: la lista de lo que se aplica' });
            const propuesta = req.body?.propuesta;
            if (!propuesta || typeof propuesta !== 'object' || Array.isArray(propuesta)) return res.status(400).json({ ok: false, motivo: 'propuesta no válida' });
            const r2 = await aplicarAFondo(db, doc, propuesta, campos, { reclasificar: req.body?.reclasificar === true });
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // SALUD de un documento (ficha → 🩺): checklist de las tareas de mantenimiento (hecha / aplica / versión)
    // + firma global. Solo lectura.
    r.get('/documentos/:id/salud', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            // Lo oculto a un invitado no existe para él, tampoco aquí (como la ficha; informe de BiblioLud J).
            if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc)) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            res.json({ ok: true, salud: saludDocumento(doc) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // DES-SELLAR tareas (checkboxes desmarcados en la ficha): fuerza que el Conformador las repita. `tareas`
    // vacío = todas. La ejecución real la hace luego «Conformar» (o el Conformador al reposo). Admin.
    r.post('/documentos/:id/salud/dessellar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            // `tareas: [...]` (ids del Conformador) o `todas: true` (encargo 30, AE-2): lista vacía o con una tarea que
            // no existe → 400; ficha protegida → 409; documento que no existe → 404.
            const ids = Array.isArray(req.body?.tareas) ? req.body.tareas : [];
            const r2 = await dessellarTareas(await conectarDB(), new ObjectId(req.params.id), ids, { todas: req.body?.todas === true });
            if (r2.ok) return res.json(r2);
            const estado = r2.motivo === 'sin-doc' ? 404 : r2.motivo === 'locked' ? 409 : 400;
            res.status(estado).json({ ...r2, motivo: r2.error || r2.motivo, codigo: r2.motivo });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // REPROCESAR un documento (botón de la ficha): lo devuelve al Inbox para re-catalogarlo de cero,
    // recicla su carpeta CDU (sidecars/imágenes) y borra el doc. Requiere contraseña de admin.
    r.post('/documentos/:id/reprocesar', async (req, res) => {
        try {
            if (!(await verificarPasswordAdmin(req.body?.password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            // conservar=true (por defecto): reproceso CONSERVADOR (sidecar → mantiene ubicación/colección/ISBN/
            // NFC…). conservar=false: proceso NUEVO desde cero (sin sidecar → re-identifica todo; para arreglar
            // un dato guardado erróneo, p. ej. un ISBN equivocado que se re-leería del CIP).
            // conservar='identidad': «🧹 Reidentificar desde el contenido» — conserva lo del usuario (_id, ubicación,
            // valoración, NFC, colección) y suelta lo bibliográfico (ISBN incluido); `datos` = título/autores/tipo/libro
            // que la persona confirmó a partir de lo que dice el propio fichero (utils/reproceso·sidecarPreservar).
            const conservar = req.body?.conservar === 'identidad' ? 'identidad' : req.body?.conservar !== false;
            const datos = conservar === 'identidad' && req.body?.datos && typeof req.body.datos === 'object' ? req.body.datos : null;
            const r2 = await reprocesarDocumento(db, doc, { conservar, datos, aunqueEsteProtegida: req.body?.aunqueEsteProtegida === true });
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ¿QUÉ DICE EL PROPIO FICHERO? Para «🧹 Reidentificar desde el contenido» y «🔁 Sustituir fichero»: si la ficha casa
    // con su fichero (nombre y primeras páginas), las pistas que trae el fichero (cabeceras, autor, libro al que
    // pertenece) y los enlaces para buscar una copia. Solo lee: no cambia nada. Sin IA ni red.
    r.get('/documentos/:id/contenido', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) },
                { projection: { titulo: 1, nombre_archivo: 1, ruta_base: 1, formatos: 1, tipo_recurso: 1, libro_contenedor: 1, autores: 1 } });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const abs = await ficheroDelDoc(doc).catch(() => null);
            const paginas = abs ? await paginasIniciales(abs) : [];
            const cotejo = await cotejarContenido(doc, { abs, paginas });
            const pistas = pistasDelContenido(paginas);
            // Lo que se buscaría para dar con el libro entero: el libro al que pertenece si se sabe, si no el título.
            const consulta = pistas.sugerencia.libro || doc.libro_contenedor || pistas.sugerencia.titulo || doc.titulo || '';
            res.json({ ok: true, fichero: abs ? doc.nombre_archivo : null, cotejo, pistas, consulta, fuentes: fuentesCopia(), tipo_recurso: doc.tipo_recurso });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // CAMBIAR TIPO (individual o LOTE): reclasifica a mano el tipo_recurso y/o la marca de cómic (naturaleza). Rápido
    // y fiable cuando el usuario SABE lo que es (p. ej. una serie de libros Apress con ISSN que la ingesta temprana
    // marcó revista). NO re-aloja el fichero por sí solo (la Integridad/Conformador ajustan ruta_base luego, o un
    // reproceso lo re-archiva en libros/). Solo admin.
    //   · `tipo`: uno de TIPOS_RECURSO (los del $jsonSchema). Otro valor → 400; antes se guardaba «libro» sin decirlo,
    //     y «Capítulo»/«Software» del diálogo convertían la ficha en libro (encargo 13 de BiblioLud, M-4). Sin `tipo`
    //     y con `comic:true` vale «libro», como siempre.
    //   · `comic`: true marca cómic; false QUITA la marca (solo si la ficha es 'comic'); ausente no la toca.
    r.post('/documentos/cambiar-tipo', async (req, res) => {
        try {
            if (!(await verificarPasswordAdmin(req.body?.password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
            if (!ids.length) return res.status(400).json({ ok: false, motivo: 'sin documentos' });
            const maximo = Number(process.env.CAMBIAR_TIPO_MAX) || 5000;
            if (ids.length > maximo) return res.status(413).json({ ok: false, motivo: `demasiados documentos de una vez (${ids.length}; máximo ${maximo})` });
            const pedido = req.body?.tipo;
            const comicPedido = req.body?.comic;
            let tipo;
            if (pedido == null || pedido === '') {
                if (comicPedido !== true) return res.status(400).json({ ok: false, motivo: `falta el tipo (${TIPOS_RECURSO.join(', ')})` });
                tipo = 'libro';
            } else if (TIPOS_RECURSO.includes(pedido)) {
                tipo = pedido;
            } else {
                return res.status(400).json({ ok: false, motivo: `tipo desconocido «${String(pedido).slice(0, 40)}» (admitidos: ${TIPOS_RECURSO.join(', ')})` });
            }
            const comic = comicPedido === true;
            const db = await conectarDB();
            const bib = db.collection('biblioteca');
            const set = { tipo_recurso: tipo, fecha_actualizacion: new Date() };
            if (comic) set.naturaleza = 'comic';
            const r2 = await bib.updateMany({ _id: { $in: ids } }, { $set: set });
            let sinComic = 0;
            if (comicPedido === false) {
                const r3 = await bib.updateMany({ _id: { $in: ids }, naturaleza: 'comic' }, { $unset: { naturaleza: '' }, $set: { fecha_actualizacion: new Date() } });
                sinComic = r3.modifiedCount;
            }
            res.json({ ok: true, modificados: r2.modifiedCount, tipo, comic, ...(sinComic ? { sin_comic: sinComic } : {}) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ELIMINAR un documento (botón de la ficha): borra el registro de Mongo y RECICLA su carpeta CDU
    // (sidecars/imágenes/original) a la Papelera — recuperable. Requiere contraseña de admin.
    r.post('/documentos/:id/eliminar', async (req, res) => {
        try {
            if (!(await verificarPasswordAdmin(req.body?.password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const r2 = await eliminarDocumento(db, doc);
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // VERSIONES de una ficha (otros formatos/escaneos del mismo libro, utils/versiones-doc.js): verlas, separar una a
    // su propia ficha, o mandar ficheros concretos a la Papelera (con contraseña). Eliminar TODOS = /eliminar.
    r.get('/documentos/:id/versiones', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            // NSFW: la misma comprobación que la ficha (`GET /documentos/:id`) — oculto = no existe.
            if (await ocultarNsfw(req.usuario)) {
                const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) }, { projection: { nsfw: 1, obra: 1, coleccion: 1 } });
                if (doc && await docOcultoParaGuest(db, doc)) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            }
            res.json(await versionesDeDoc(db, req.params.id));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/versiones/separar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const nombre = String(req.body?.nombre || '');
            if (!nombre) return res.status(400).json({ ok: false, motivo: 'falta el fichero' });
            res.json(await separarVersion(await conectarDB(), req.params.id, nombre));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/versiones/eliminar', async (req, res) => {
        try {
            if (!(await verificarPasswordAdmin(req.body?.password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const nombres = Array.isArray(req.body?.nombres) ? req.body.nombres.map(String) : [];
            res.json(await eliminarFicherosDeDoc(await conectarDB(), req.params.id, nombres));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // DESCARTAR un alta RECIÉN creada (botón «Cancelar» en la revisión supervisada): borra SIN contraseña
    // pero SOLO si el documento es muy reciente (recién catalogado en este flujo de alta). Recicla a la
    // Papelera (recuperable). Para borrar documentos ya asentados se usa /eliminar (con contraseña).
    //
    // Y solo si la ficha sigue siendo EL ALTA y nada más (29-dic, informe de BiblioLud): una ficha reciente a la
    // que la ingesta añadió otro fichero («versión») o en la que se fundió otra ficha ya no es «lo que acabo de
    // subir», y borrarla se llevaba todo. Comprobación y borrado se hacen CON EL TURNO de trabajo pesado tomado:
    // la ingesta (vigilante y subidas) lo toma por unidad, así que nadie puede añadir un fichero entre medias.
    r.post('/documentos/:id/descartar', async (req, res) => {
        let soltar = null;
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            soltar = await tomarTurnoConEspera('Cancelar un alta', 120000);
            if (!soltar) return res.status(409).json({ ok: false, motivo: 'el servidor está catalogando: vuelve a intentarlo en un momento' });
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const t = doc.fecha_ingreso ? new Date(doc.fecha_ingreso).getTime() : 0;
            if (!t || (Date.now() - t) > 30 * 60 * 1000)
                return res.status(403).json({ ok: false, motivo: 'solo se descarta un alta reciente; para borrarlo usa Eliminar (con contraseña)' });
            const motivo = await motivoParaNoDescartar(db, doc);
            if (motivo) return res.status(409).json({ ok: false, motivo: `${motivo}: ya no es solo el alta; para borrarlo usa Eliminar (con contraseña)` });
            const r2 = await eliminarDocumento(db, doc);
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
        finally { if (soltar) soltar(); }
    });

    // Borrado MASIVO desde la Búsqueda (solo admin, contraseña). Recicla la carpeta de cada doc a la Papelera
    // (recuperable), igual que el borrado individual. Es un TRABAJO DE FONDO con progreso y CANCELACIÓN: cada
    // documento implica mover su carpeta a la Papelera, así que 500 tardan minutos — hacerlo dentro de la
    // petición dejaba al usuario a ciegas y sin salida (y el navegador acababa cortando por timeout). Mismo
    // patrón que Integridad / reindexar Búsqueda: POST lanza, GET .../estado informa, POST .../cancelar para.
    r.post('/documentos/eliminar-lote', async (req, res) => {
        try {
            if (!(await verificarPasswordAdmin(req.body?.password))) return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(id => ObjectId.isValid(id));
            if (!ids.length) return res.status(400).json({ ok: false, motivo: 'sin documentos válidos' });
            if (trabajoBorrado.en_curso) return res.status(409).json({ ok: false, motivo: 'ya hay un borrado en curso' });
            // Un solo trabajo por lotes a la vez (P-15): no se borra lo que otro trabajo está tocando.
            if (trabajoLoteEnCurso()) return res.status(409).json({ ok: false, motivo: motivoOcupado() });
            const db = await conectarDB();
            // Las fichas protegidas (`locked`) se saltan salvo que se diga (W-7); se cuentan y se listan.
            const aunqueProtegidas = req.body?.aunqueEsteProtegida === true;
            trabajoBorrado = { en_curso: true, total: ids.length, hechos: 0, eliminados: 0, fallidos: 0, sin_reciclar_carpeta: 0, protegidas: 0, protegidas_ids: [], cancelar: false, titulo: '', error: null };
            const turno = iniciarTrabajoLote('eliminar-lote', 'Eliminar en lote', () => trabajoBorrado);   // estado en disco (P-16)
            (async () => {
                for (const id of ids) {
                    if (trabajoBorrado.cancelar) break;   // CANCELADO: lo ya borrado se queda borrado (está en la Papelera)
                    try {
                        const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(id) });
                        if (!doc) { trabajoBorrado.fallidos++; continue; }
                        trabajoBorrado.titulo = doc.titulo || '';
                        if (doc.locked && !aunqueProtegidas) {
                            trabajoBorrado.protegidas++;
                            if (trabajoBorrado.protegidas_ids.length < 200) trabajoBorrado.protegidas_ids.push(String(doc._id));
                            continue;
                        }
                        const r2 = await eliminarDocumento(db, doc);
                        if (r2?.ok !== false) {
                            trabajoBorrado.eliminados++;
                            // P-18: la ficha se fue pero su carpeta no (compartida con otra ficha): se cuenta aparte.
                            if (!r2?.reciclada) trabajoBorrado.sin_reciclar_carpeta++;
                        } else trabajoBorrado.fallidos++;
                    } catch { trabajoBorrado.fallidos++; }
                    finally { trabajoBorrado.hechos++; }
                }
                trabajoBorrado.en_curso = false;
                turno?.fin();
            })().catch((e) => { trabajoBorrado.error = e.message; trabajoBorrado.en_curso = false; turno?.fin(); });
            res.json({ ok: true, lanzado: true, total: ids.length });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Progreso del borrado en curso (lo consulta el panel para pintar la barra).
    r.get('/documentos/eliminar-lote/estado', (req, res) => res.json({ ok: true, ...estadoConHistorial('eliminar-lote', trabajoBorrado) }));
    // CANCELAR: se detiene ANTES del siguiente documento. Lo ya borrado se queda borrado, pero está en la
    // Papelera (recuperable), fiel a la política de nunca perder nada.
    r.post('/documentos/eliminar-lote/cancelar', (req, res) => {
        if (!trabajoBorrado.en_curso) return res.json({ ok: false, motivo: 'no hay ningún borrado en curso' });
        trabajoBorrado.cancelar = true;
        res.json({ ok: true, cancelando: true, hechos: trabajoBorrado.hechos, total: trabajoBorrado.total });
    });

    // AÑADIR PALABRAS CLAVE A UN LOTE (admin): las palabras (CSV) se AÑADEN —union con $addToSet— a las que ya
    // tiene cada documento; NUNCA se reemplazan. Se reindexa cada afectado (palabras_clave alimenta el índice
    // FTS, y así la búsqueda «#kw» las ve al instante).
    // ASIGNAR EN LOTE metadatos a una selección: autor / contribuidor(rol) / editorial / CDU(+reubica). Un solo
    // endpoint que despacha por `op`. (Palabras clave y portada tienen los suyos, ya existentes, más abajo.)
    r.post('/documentos/lote/metadatos', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const { op, ids } = req.body || {};
            const db = await conectarDB();
            let r2;
            if (op === 'autor') r2 = await asignarAutorLote(db, ids, req.body);
            else if (op === 'contribuidor') r2 = await asignarContribuidorLote(db, ids, req.body);
            else if (op === 'editorial') r2 = await asignarEditorialLote(db, ids, req.body);
            else if (op === 'cdu') r2 = await asignarCduLote(db, ids, req.body?.cdu);
            else if (op === 'soporte') r2 = await asignarSoporteLote(db, ids, req.body);
            else if (op === 'valoracion') r2 = await asignarValoracionLote(db, ids, req.body);
            else if (op === 'nsfw') r2 = await asignarNsfwLote(db, ids, req.body);
            else return res.status(400).json({ ok: false, motivo: 'operación no válida' });
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.post('/documentos/palabras-clave-lote', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(id => ObjectId.isValid(id));
            if (!ids.length) return res.status(400).json({ ok: false, motivo: 'sin documentos válidos' });
            // Separadas por comas; se limpian, se quitan vacías y las repetidas EXACTAS (el $addToSet dedup el
            // resto contra lo que ya tuviera cada doc). Tope de 50 para no abusar de una sola llamada.
            const palabras = [...new Set(String(req.body?.palabras || '').split(',').map(s => s.trim()).filter(Boolean))];
            if (!palabras.length) return res.status(400).json({ ok: false, motivo: 'no hay palabras clave que añadir' });
            if (palabras.length > 50) return res.status(400).json({ ok: false, motivo: 'demasiadas palabras clave de golpe (máx 50)' });
            const db = await conectarDB();
            const r2 = await db.collection('biblioteca').updateMany(
                { _id: { $in: ids.map(id => new ObjectId(id)) } },
                { $addToSet: { palabras_clave: { $each: palabras } }, $set: { fecha_actualizacion: new Date() } },
            );
            for (const id of ids) await indexarDoc(db, id);   // best-effort (indexarDoc nunca lanza)
            res.json({ ok: true, documentos: r2.modifiedCount, palabras });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── Imágenes del carrusel (gestión manual desde la ficha; las mutaciones ya las restringe a admin
    //    `autenticar`). Editar (rotar/recortar/perspectiva) se hace en el CLIENTE y llega en base64. ──
    r.post('/documentos/:id/imagenes/orden', async (req, res) => {
        try { res.json(await reordenarImagenes(await conectarDB(), req.params.id, req.body?.orden || [])); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Reordenar las PISTAS (playlist) de un audiolibro: `orden` = rutas en el nuevo orden.
    r.post('/documentos/:id/audios/orden', async (req, res) => {
        try { res.json(await reordenarAudios(await conectarDB(), req.params.id, req.body?.orden || [])); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // EXPLORADOR DE ARCHIVOS (independiente del dispositivo): lista la carpeta del documento y su subárbol,
    // para VER y DESCARGAR todo lo que hay (incluido lo no catalogado: vídeos, extras…). Raíz = la de la
    // COLECCIÓN si el doc cuelga de un árbol `ruta_fija` (así se navega toda la colección desde cualquier
    // miembro); si no, la propia carpeta del doc. `sub` = subcarpeta relativa (navegación). Confinado al árbol.
    r.get('/documentos/:id/archivos', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne(
                { _id: new ObjectId(req.params.id) }, { projection: { ruta_base: 1, titulo: 1, adjuntos: 1, nsfw: 1, obra: 1, coleccion: 1 } });
            if (!doc || !doc.ruta_base) return res.status(404).json({ ok: false, motivo: 'documento sin carpeta' });
            // Un invitado sin permiso no lista la carpeta de una ficha que no puede ver (como la ficha: 404), ni,
            // dentro de una colección, las carpetas y ficheros de los miembros ocultos (29-dic, informe de BiblioLud).
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            if (condiciones && await docOcultoParaGuest(db, doc)) return res.status(404).json({ ok: false, motivo: 'documento sin carpeta' });
            const raiz = await raizExplorable(carpetaDeDoc(doc));
            const ocultos = condiciones ? await rutasOcultasBajo(db, raiz, condiciones) : null;
            const sub = String(req.query.sub || '').replace(/^[\\/]+/, '');
            const objetivo = path.resolve(path.join(raiz, sub));
            if (objetivo !== path.resolve(raiz) && !objetivo.startsWith(path.resolve(raiz) + path.sep))
                return res.status(400).json({ ok: false, motivo: 'ruta no permitida' });
            // Adjuntos «solo admin»: un INVITADO no los ve en la lista NI puede entrar en ellos con ?sub=.
            const esAdmin = req.usuario?.rol === 'admin';
            const adjSoloAdmin = new Set((doc.adjuntos || []).filter((a) => a.soloAdmin).map((a) => a.nombre));
            if (!esAdmin && sub && adjSoloAdmin.has(sub.split(/[\\/]/)[0]))
                return res.status(403).json({ ok: false, motivo: 'material solo para administradores' });
            if (ocultos && ocultos.dentroDeOculta(objetivo)) return res.status(404).json({ ok: false, motivo: 'carpeta no encontrada' });
            let ents; try { ents = await readdir(objetivo, { withFileTypes: true }); }
            catch { return res.status(404).json({ ok: false, motivo: 'carpeta no encontrada' }); }
            const entradas = [];
            for (const e of ents) {
                if (e.name === '.ruta_fija' || e.name === '.transmedia') continue; // marcadores internos
                if (!esAdmin && !sub && adjSoloAdmin.has(e.name)) continue; // adjunto solo-admin: oculto a invitados
                // Los sidecars son una copia de la ficha (progreso de lectura, ubicación, adjuntos «solo admin»):
                // tampoco los descarga `/descargar` sin testigo de administrador.
                if (!esAdmin && /^registro\.(json|marc\.xml)$/i.test(e.name)) continue;
                const abs = path.join(objetivo, e.name);
                if (ocultos && ocultos.oculta(abs)) continue;   // carpeta o fichero de una ficha oculta
                let bytes = 0; if (e.isFile()) { try { bytes = (await stat(abs)).size; } catch { /* */ } }
                entradas.push({ nombre: e.name, dir: e.isDirectory(), bytes, web: '/recursos/' + path.relative(DIR_CDU, abs).split(path.sep).join('/') });
            }
            entradas.sort((a, b) => (Number(b.dir) - Number(a.dir)) || a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
            res.json({ ok: true, raiz: path.basename(raiz), sub, entradas });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // DOCUMENTO CRUDO: el registro EXACTO de Mongo, tal cual, en JSON (para inspección desde la ficha). No se
    // limpia nada (a diferencia de la ficha, que resuelve autores/editorial y oculta los campos de
    // mantenimiento): aquí se ve lo que hay. Solo ADMIN (expone rutas, hashes y campos internos). Solo lectura.
    // El driver serializa ObjectId → hex y Date → ISO al pasar por res.json (toJSON de BSON).
    r.get('/documentos/:id/crudo', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const doc = await (await conectarDB()).collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            res.json({ ok: true, doc });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/imagenes/eliminar', async (req, res) => {
        try { res.json(await eliminarImagen(await conectarDB(), req.params.id, req.body?.ruta)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/imagenes/anadir', async (req, res) => {
        try { res.json(await anadirImagen(await conectarDB(), req.params.id, req.body?.base64)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/imagenes/reemplazar', async (req, res) => {
        try { res.json(await reemplazarImagen(await conectarDB(), req.params.id, req.body?.ruta, req.body?.base64)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // PORTADAS CANDIDATAS de la ficha (utils/portadas-cotejo.js). «Buscar» reúne las de su ISBN y las de su título y
    // autor y las guarda (sin tocar la portada); «Elegir» pone una de esas como portada (la anterior queda en el
    // carrusel). Solo se descargan URLs de la lista guardada del propio documento.
    r.post('/documentos/:id/portadas/buscar', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const autor = doc.autores?.length
                ? (await db.collection('autores').findOne({ _id: doc.autores[0] }, { projection: { nombre: 1 } }))?.nombre || ''
                : '';
            const r2 = await cotejarPortadas(db, doc, { isbn: doc.isbn || null, titulo: doc.titulo || '', autor, ponerSola: false });
            res.json({ ok: true, candidatas: r2.candidatas });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/:id/portadas/elegir', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            res.json(await elegirPortadaCandidata(db, doc, String(req.body?.url || '')));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Asignar la MISMA portada (base64) a una SELECCIÓN de documentos: en cada uno se añade como portada sin
    // borrar las imágenes que ya tenga. Solo admin (el guard global de mutación ya lo garantiza).
    r.post('/documentos/portada-lote', async (req, res) => {
        try {
            const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
            if (!ids.length) return res.status(400).json({ ok: false, motivo: 'no se recibieron documentos' });
            const r2 = await anadirPortadaLote(await conectarDB(), ids, req.body?.base64, { aunqueEsteProtegida: req.body?.aunqueEsteProtegida === true });
            if (r2.codigo) return res.status(r2.codigo).json(r2);
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Dimensiones físicas del libro (cm), estimadas en el cliente sobre la alfombrilla reglada (solo admin).
    r.post('/documentos/:id/dimensiones', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const a = Number(req.body?.ancho_cm), h = Number(req.body?.alto_cm);
            const set = { fecha_actualizacion: new Date() }, unset = {};
            const ok = (v) => Number.isFinite(v) && v > 0 && v < 200;       // cordura: 0–200 cm
            if (ok(a)) set.ancho_cm = Math.round(a * 10) / 10; else unset.ancho_cm = '';
            if (ok(h)) set.alto_cm = Math.round(h * 10) / 10; else unset.alto_cm = '';
            const upd = { $set: set }; if (Object.keys(unset).length) upd.$unset = unset;
            const db = await conectarDB();
            const r2 = await db.collection('biblioteca').updateOne({ _id: new ObjectId(req.params.id) }, upd);
            if (!r2.matchedCount) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            res.json({ ok: true, ancho_cm: set.ancho_cm ?? null, alto_cm: set.alto_cm ?? null });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // VINCULAR ETIQUETA NFC: al grabar con éxito se marca el documento (fecha + UID único de la etiqueta,
    // si el navegador lo expone). Permite filtrar "con/sin etiqueta". {borrar:true} desvincula.
    r.post('/documentos/:id/nfc', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const _id = new ObjectId(req.params.id);
            if (req.body?.borrar) {
                const r2 = await db.collection('biblioteca').updateOne({ _id }, { $unset: { nfc: '' } });
                return res.json({ ok: r2.matchedCount > 0, vinculada: false });
            }
            // Primero, que el documento EXISTA (encargo 24, Y-5): antes se le quitaba la etiqueta al otro libro y
            // después se descubría que este id ya no estaba → 404 y el otro sin etiqueta.
            if (!await db.collection('biblioteca').findOne({ _id }, { projection: { _id: 1 } }))
                return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const set = { 'nfc.fecha_vinculacion': new Date() };
            const unset = {};
            const uid = req.body?.uid ? String(req.body.uid).trim().slice(0, 64) : '';
            // Sin número de etiqueta (el móvil no lo da) se BORRA el de la etiqueta anterior (Y-6): si no, el libro
            // quedaba con la dirección nueva y el número viejo, y ese número lo «reclamaba» otra etiqueta.
            if (uid) set['nfc.uid'] = uid; else unset['nfc.uid'] = '';
            if (req.body?.url) set['nfc.url_vinculada'] = String(req.body.url).slice(0, 300);
            // ANTI-DUPLICADO: una etiqueta física (UID) solo puede estar en UN sitio. Si este UID ya estaba en OTRO
            // documento, la etiqueta se ha sobrescrito → desvincúlalo de aquél y avisa (reasignado). Y si era la
            // etiqueta de una ESTANTERÍA (Y-7), la estantería deja de tenerla (`reasignado_ubicacion`).
            let reasignado = null, reasignadoUbicacion = null;
            if (uid) {
                const otro = await db.collection('biblioteca').findOne({ 'nfc.uid': uid, _id: { $ne: _id } }, { projection: { titulo: 1 } });
                if (otro) {
                    await db.collection('biblioteca').updateOne({ _id: otro._id, 'nfc.uid': uid }, { $unset: { nfc: '' } });
                    reasignado = { id: String(otro._id), titulo: otro.titulo || '' };
                }
                const est = await db.collection('ubicaciones').findOne({ nfc_uid: uid }, { projection: { ambito: 1, estanteria: 1 } });
                if (est) {
                    await db.collection('ubicaciones').updateOne({ _id: est._id, nfc_uid: uid }, { $set: { nfc_uid: null, nfc_grabada: false } });
                    reasignadoUbicacion = { ambito: est.ambito, estanteria: est.estanteria };
                }
            }
            const upd = { $set: set };
            if (Object.keys(unset).length) upd.$unset = unset;
            const r2 = await db.collection('biblioteca').updateOne({ _id }, upd);
            res.json({ ok: r2.matchedCount > 0, vinculada: true, uid: uid || null, reasignado, reasignado_ubicacion: reasignadoUbicacion });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // PREVISUALIZACIÓN paginada (cómic .cbz/.cbr/.cb7 y .djvu): nº de páginas + página N como imagen,
    // BAJO DEMANDA. Cómics: del comprimido (adm-zip/bsdtar). DjVu: rasterizando solo esa página (ddjvu→
    // pdftoppm). El visor del panel pide una página por vez (no se convierte el documento entero).
    // Ruta del fichero del documento, TOLERANTE a la forma Unicode del nombre (el disco puede tener «и»+acento donde la
    // BD tiene «й»: el DjVu ruso no se podía paginar). Si no aparece, la ruta literal (el llamador dará «no existe»).
    const rutaFicheroDoc = async (doc) => (await archivoOriginal(carpetaDeDoc(doc), doc.nombre_archivo).catch(() => null))
        || path.join(carpetaDeDoc(doc), doc.nombre_archivo);
    // EL FICHERO QUE SE PIDE (`?f=`, el elegido en el selector de textos de la ficha): el principal o uno de sus
    // otros ficheros — una VERSIÓN unida (`versiones[]`) o un texto (`textos[]`) —, que viven en su misma carpeta.
    // Sin `f`, el principal; un nombre que no es de la ficha, null (nunca se abre otro fichero de la carpeta).
    // Antes estos visores abrían SIEMPRE el principal: tras unir versiones (26-dic), el AZW3 de una ficha cuyo
    // principal es el EPUB o el PDF daba «no es un MOBI/AZW/EPUB».
    const ficheroPedido = (doc, f) => {
        const pedido = path.basename(String(f || ''));
        if (!pedido) return doc.nombre_archivo || '';
        const propios = new Set([
            doc.nombre_archivo,
            ...(doc.versiones || []).map((v) => v && v.nombre_archivo),
            ...(doc.textos || []).map((t) => String((t && t.ruta) || '').split('/').pop()),
        ].filter(Boolean));
        const decodificar = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
        for (const n of propios) if (n === pedido || decodificar(n) === pedido) return decodificar(n);
        return null;
    };
    // La ficha con `nombre_archivo` = el fichero pedido (para rutaFicheroDoc), o null con el error ya enviado.
    const conFicheroPedido = (req, res, doc) => {
        const nombre = ficheroPedido(doc, req.query.f);
        if (nombre === null) { res.status(400).json({ ok: false, motivo: 'ese fichero no es de este documento' }); return null; }
        return { ...doc, nombre_archivo: nombre };
    };
    const docPaginable = async (req, res) => {
        if (!ObjectId.isValid(req.params.id)) { res.status(400).json({ ok: false, motivo: 'id inválido' }); return null; }
        const db = await conectarDB();
        const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
        if (!doc) { res.status(404).json({ ok: false, motivo: 'documento no encontrado' }); return null; }
        if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc)) { res.status(404).json({ ok: false, motivo: 'documento no encontrado' }); return null; }
        const elegido = conFicheroPedido(req, res, doc); if (!elegido) return null;
        if (!elegido.nombre_archivo || !EXT_PAGINABLE.has(path.extname(elegido.nombre_archivo).toLowerCase())) { res.status(400).json({ ok: false, motivo: 'no es paginable (.cbz/.cbr/.cb7/.djvu)' }); return null; }
        return rutaFicheroDoc(elegido);
    };
    const esDjvu = (ruta) => ['.djvu', '.djv'].includes(path.extname(ruta).toLowerCase());
    r.get('/documentos/:id/paginas', async (req, res) => {
        try {
            const ruta = await docPaginable(req, res);
            if (!ruta) return;
            res.json({ ok: true, paginas: esDjvu(ruta) ? await contarPaginasDjvu(ruta) : await contarPaginasComic(ruta) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/documentos/:id/paginas/:n', async (req, res) => {
        try {
            const ruta = await docPaginable(req, res);
            if (!ruta) return;
            const n = Math.max(0, parseInt(req.params.n, 10) || 0);
            // `?r=` (DPI) SOLO para DjVu: el visor pide las miniaturas a baja resolución (rápidas y ligeras,
            // no asfixian al Atom) y la imagen a añadir al carrusel a resolución plena. Los cómics lo ignoran.
            const dpi = req.query.r ? Math.max(36, Math.min(200, parseInt(req.query.r, 10) || 150)) : 150;
            // `?w=` (solo cómics): tope de ANCHO en px para no servir una lámina de 6000 px que el navegador
            // descodificaría a ~237 MB. Lo pide la EXTRACCIÓN al añadir una página al carrusel. Los cómics
            // ignoran `?r` (eso es DPI de DjVu); el DjVu ignora `?w` (ya se acota por DPI).
            const anchoMax = req.query.w ? Math.max(200, Math.min(4000, parseInt(req.query.w, 10) || 0)) || null : null;
            // Si el CLIENTE se desconecta (cerró la rejilla, cambió de página, canceló), no rasterizar de
            // balde: la cola DjVu comprueba `vivo` antes de gastar el Atom en una página que ya nadie verá.
            let vivo = true;
            res.on('close', () => { if (!res.writableEnded) vivo = false; });
            const pag = esDjvu(ruta) ? await leerPaginaDjvu(ruta, n, dpi, () => vivo) : await leerPaginaComic(ruta, n, { anchoMax });
            if (!pag) return res.status(404).json({ ok: false, motivo: 'página no encontrada' });
            res.set('Content-Type', pag.mimeType);
            res.set('Cache-Control', 'private, max-age=600');
            res.send(pag.buffer);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // MOBI/AZW/AZW3 para «🖹 Del documento» (no tienen «páginas», pero sí imágenes embebidas y texto).
    // Se resuelve el fichero .mobi/.azw/.azw3 del documento (o null con el error ya enviado).
    const docMobi = async (req, res) => {
        if (!ObjectId.isValid(req.params.id)) { res.status(400).json({ ok: false, motivo: 'id inválido' }); return null; }
        const db = await conectarDB();
        const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
        if (!doc) { res.status(404).json({ ok: false, motivo: 'documento no encontrado' }); return null; }
        if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc)) { res.status(404).json({ ok: false, motivo: 'documento no encontrado' }); return null; }
        const elegido = conFicheroPedido(req, res, doc); if (!elegido) return null;
        const ext = path.extname(elegido.nombre_archivo || '').toLowerCase();
        if (!['.mobi', '.azw', '.azw3', '.epub'].includes(ext)) { res.status(400).json({ ok: false, motivo: 'no es un MOBI/AZW/EPUB' }); return null; }
        // Usa el nombre_archivo del PROPIO documento (no el 1.º de la carpeta): correcto aunque varios libros
        // compartan carpeta — o el de la versión pedida. El `formato` decide el extractor (epub ordenado por spine
        // vs registros MOBI).
        return { doc, ruta: await rutaFicheroDoc(elegido), formato: ext === '.epub' ? 'epub' : 'mobi' };
    };
    const leerImagenesDoc = (m) => (m.formato === 'epub' ? leerImagenesEpub(m.ruta, { max: 120 }) : leerImagenesMobi(m.ruta, { max: 120 }));
    // Nº de imágenes embebidas (para la rejilla perezosa; NO devuelve las imágenes: se piden una a una).
    r.get('/documentos/:id/imagenes-embebidas', async (req, res) => {
        try {
            const m = await docMobi(req, res); if (!m) return;
            const r0 = await leerImagenesDoc(m);
            res.json({ ok: true, total: r0.total, drm: !!r0.drm });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Imagen embebida N (0-based) — servida como binario para la miniatura/extracción.
    r.get('/documentos/:id/imagenes-embebidas/:n', async (req, res) => {
        try {
            const m = await docMobi(req, res); if (!m) return;
            const r0 = await leerImagenesDoc(m);
            const im = r0.imagenes[Math.max(0, parseInt(req.params.n, 10) || 0)];
            if (!im) return res.status(404).json({ ok: false, motivo: 'imagen no encontrada' });
            // epub = PEREZOSO: se decodifica SOLO esta imagen ahora (im.entry.getData()); mobi ya trae el buffer.
            const buf = im.buf || (im.entry && im.entry.getData());
            if (!buf) return res.status(404).json({ ok: false, motivo: 'imagen no encontrada' });
            res.set('Content-Type', im.ext === 'png' ? 'image/png' : im.ext === 'gif' ? 'image/gif' : 'image/jpeg');
            res.set('Cache-Control', 'private, max-age=600');
            res.send(buf);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Texto plano (best-effort) para RASTERIZAR una página cuando el MOBI no tiene imágenes (o se quiere una
    // página de texto). El navegador lo dibuja en un canvas. Devuelve también el título catalogado del doc.
    r.get('/documentos/:id/pagina-texto', async (req, res) => {
        try {
            const m = await docMobi(req, res); if (!m) return;
            const r0 = await leerTextoMobi(m.ruta, { maxChars: 4000 });
            res.json({ ok: true, drm: !!r0.drm, noSoportado: !!r0.noSoportado, html: r0.html || '', titulo: m.doc.titulo || '' });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // CHM (HTML compilado): PREVISUALIZACIÓN en el panel. El fichero se extrae una vez (cacheado) y cada tema
    // se sirve como HTML AUTOCONTENIDO (imágenes/CSS incrustados) → el cliente lo pinta en un iframe sandbox.
    // Resuelve el .chm del documento (o null con el error ya enviado).
    const docChm = async (req, res) => {
        if (!ObjectId.isValid(req.params.id)) { res.status(400).json({ ok: false, motivo: 'id inválido' }); return null; }
        const db = await conectarDB();
        const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
        if (!doc) { res.status(404).json({ ok: false, motivo: 'documento no encontrado' }); return null; }
        if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc)) { res.status(404).json({ ok: false, motivo: 'documento no encontrado' }); return null; }
        const elegido = conFicheroPedido(req, res, doc); if (!elegido) return null;
        if (path.extname(elegido.nombre_archivo || '').toLowerCase() !== '.chm') { res.status(400).json({ ok: false, motivo: 'no es un CHM' }); return null; }
        return { doc, ruta: await rutaFicheroDoc(elegido) };
    };
    // WORD (.docx/.doc) → HTML para el visor de la ficha. El .docx se lee con adm-zip+cheerio (sin dependencias
    // nuevas); el .doc necesita antiword/catdoc en el servidor y, si no están, se avisa con claridad y queda la
    // descarga (el documento SIGUE catalogado: nunca se pierde, solo no se previsualiza).
    r.get('/documentos/:id/word', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc)) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const sub = ficheroPedido(doc, req.query.f);   // `f`: otro texto/versión del doc (selector de textos[])
            if (sub === null) return res.status(400).json({ ok: false, motivo: 'ese fichero no es de este documento' });
            if (!/\.(docx?)$/i.test(sub)) return res.status(400).json({ ok: false, motivo: 'no es un documento de Word' });
            const abs = path.join(carpetaDeDoc(doc), path.basename(sub));
            const w = await leerWord(abs);
            if (w.sinHerramienta) return res.json({ ok: false, motivo: 'La previsualización de .doc (Word 97-2003) requiere antiword o catdoc en el servidor. El documento está catalogado: puedes descargarlo.' });
            if (!w.html) return res.json({ ok: false, motivo: w.error ? `No se pudo leer el documento: ${w.error}` : 'El documento no tiene contenido legible.' });
            res.json({ ok: true, html: w.html, titulo: w.titulo || doc.titulo || '', autor: w.autor || null, formato: w.formato });
        } catch (e) { res.status(200).json({ ok: false, motivo: e.message }); }
    });
    // Índice + página de entrada (autocontenida) del CHM.
    r.get('/documentos/:id/chm', async (req, res) => {
        try {
            const m = await docChm(req, res); if (!m) return;
            const { toc, entrada } = await indiceChm(m.ruta);
            if (!entrada) return res.json({ ok: true, toc, entrada: null, html: '', titulo: m.doc.titulo || '' });
            const html = await paginaChmInline(m.ruta, entrada);
            res.json({ ok: true, toc, entrada, html: html || '', titulo: m.doc.titulo || '' });
        } catch (e) {
            // Sin libchm-bin (extract_chmLib ENOENT) o CHM corrupto: aviso claro, no 500 opaco.
            res.status(200).json({ ok: false, motivo: /ENOENT/.test(e.message) ? 'La previsualización de CHM requiere libchm-bin en el servidor.' : e.message });
        }
    });
    // Un tema concreto (autocontenido) — al navegar por el índice. href relativo a la raíz del CHM.
    r.get('/documentos/:id/chm/pagina', async (req, res) => {
        try {
            const m = await docChm(req, res); if (!m) return;
            const html = await paginaChmInline(m.ruta, String(req.query.href || ''));
            if (html == null) return res.status(404).json({ ok: false, motivo: 'tema no encontrado' });
            res.json({ ok: true, html });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // INGESTA GUIADA · EXPLORADOR del Inbox. El usuario recorre el árbol y marca por CARPETA una acción
    // (normal/omitir/aplanar/explotar/intacta) + un perfil de pistas; se registra en `_guia.json` y el
    // vigilante lo obedece. GET público (solo lista nombres); POST (guardar) lo restringe `autenticar` a admin.
    // CARGA DIFERIDA: por defecto se mandan solo los primeros niveles (rápido con un Inbox enorme) y el
    // Inspector pide cada rama al desplegarla, con `?sub=<ruta relativa>`. `rutaInboxSegura` impide que un
    // «sub» con «..» se salga del Inbox.
    r.get('/inbox/arbol', async (req, res) => {
        try {
            const sub = String(req.query.sub || '');
            const raiz = sub ? rutaInboxSegura(INBOX, sub) : INBOX;
            if (!raiz) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' });
            const prof = Math.min(Math.max(Number(req.query.profundidad) || 2, 1), 8);
            // Las rutas de los nodos son SIEMPRE relativas a la raíz del Inbox (son la clave de la guía), así
            // que al pedir una rama se sigue midiendo desde INBOX, no desde la subcarpeta.
            const r2 = await arbolInbox(INBOX, { profundidad: prof, desde: raiz });
            // `guia` = la guía ENTERA de la carpeta pedida (también la raíz), o null (L-4, encargo 12 de BiblioLud,
            // 30-dic): «Adjuntar a…» la leía de aquí y no venía, así que partía de una guía vacía y al guardar
            // borraba el tipo, la colección y los adjuntos anteriores de la carpeta madre. Campo nuevo.
            const guia = await leerGuia(raiz).catch(() => null);
            res.json({ ok: true, arbol: r2.hijos, truncado: r2.truncado, nodos: r2.nodos, guia: guia || null, ...(r2.error ? { error: r2.error } : {}) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // INFORME DEL PLAN (HTML, admin): qué se va a ingerir y —cotejando contra el catálogo— qué entró de
    // verdad. Es la otra mitad del dry-run: sin esto, comprobar una ingesta de 121 unidades es ir a mano por
    // el catálogo, y con ese esfuerzo nadie comprueba nada. El cotejo va por `nombre_archivo`, que es lo que
    // sobrevive a la ingesta (el título se normaliza y la ruta cambia; el nombre del fichero se conserva).
    r.get('/inbox/plan.html', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).type('text/plain').send('Solo administradores.');
            // ?plan=<id> → COTEJA un plan GUARDADO (el Inbox ya estará vacío tras ingerir: sin esto no hay
            // contra qué comparar, y entre planificar y comprobar pueden pasar horas o reiniciarse la máquina).
            // Sin ?plan → se calcula del Inbox actual y se GUARDA, para poder comprobarlo más tarde.
            const idPlan = String(req.query.plan || '');
            let plan, guardado = null;
            if (idPlan) {
                plan = await leerPlan(idPlan);
                if (!plan) return res.status(404).type('text/plain').send('No existe ese plan guardado.');
                guardado = idPlan;
            } else {
                plan = await planificarInbox();
                guardado = await guardarPlan(plan);
            }
            // Un solo viaje a Mongo con TODOS los nombres del plan (nada de una consulta por fichero).
            const nombres = [...new Set((plan.unidades || []).flatMap((u) => u.ficheros || []))];
            const catalogados = new Map();
            if (nombres.length) {
                const db = await conectarDB();
                const docs = await db.collection('biblioteca')
                    .find({ nombre_archivo: { $in: nombres } }, { projection: { titulo: 1, nombre_archivo: 1 } }).toArray();
                for (const d of docs) catalogados.set(d.nombre_archivo, d);
            }
            // «ejecutado» = ya hay algo de este plan en el catálogo → se JUZGA. Si no, es una previsión.
            const html = informePlanHtml(plan, { catalogados, ejecutado: catalogados.size > 0, base: origenDelPanel(req) });
            const sello = new Date(plan.ts).toISOString().slice(0, 16).replace(/[:T]/g, '-');
            res.type('text/html; charset=utf-8')
                .set('X-Plan-Guardado', guardado || '')
                .set('Content-Disposition', `attachment; filename="plan-ingesta-${sello}.html"`)
                .send(html);
        } catch (e) { res.status(500).type('text/plain').send('No se pudo generar el informe: ' + e.message); }
    });

    // Planes guardados, para poder volver a comprobarlos días después.
    r.get('/inbox/planes', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try { res.json({ ok: true, planes: await listarPlanes() }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // UTILIDADES del Inbox: preparar a mano un árbol complejo ANTES de ingerir (expandir, aplanar, limpiar,
    // comprimir). Llaman a las MISMAS funciones que el vigilante — no hay una segunda implementación «manual»
    // que pueda divergir. `previsualizar` (por defecto) informa sin tocar nada: con «propagar» un clic puede
    // afectar a cientos de elementos y eso hay que verlo ANTES.
    // ── Guardas comunes de la preparación a mano (encargo 23 de BiblioLud, 31-dic) ──────────────────────────────
    const relInbox = (abs) => path.relative(path.resolve(INBOX), abs).split(path.sep).join('/') || '(raíz del Inbox)';
    /**
     * X-7: ¿se puede tocar el árbol ahora? No con el Vigilante activo; tampoco recién pausado mientras TERMINA la
     * ingesta que tenía a medias (`procesando`: pausar no la corta), ni en una carpeta reservada por una inspección del
     * panel (ni la que la contiene). Antes solo se miraba `activo`, y agrupar no miraba nada.
     */
    const vetoVigilanteInbox = (absolutas) => {
        const v = estadoVigilante() || {};
        if (v.activo) return 'PAUSA el Vigilante antes de preparar el árbol: si él cataloga mientras tú mueves ficheros, os pisáis.';
        if (v.procesando && /^Ingesta/i.test(String(v.actividad || ''))) {
            return 'El Vigilante está en pausa, pero aún termina la ingesta que tenía a medias: espera a que acabe (lo verás en Mantenimiento).';
        }
        for (const a of absolutas) {
            if (carpetaReservada(a) || reservaDentro(a)) return `«${relInbox(a)}» está en revisión en el panel (inspección con IA): aplícala o descártala antes.`;
        }
        return null;
    };
    /**
     * X-2: ni la carpeta de entrada entera (`rutaInboxSegura(INBOX, '')` es el propio Inbox: con «eliminar», `fs.rm`
     * recursivo se lo llevaba todo sin Papelera) ni dos rutas en las que una contenga a la otra (se actuaría dos veces
     * sobre lo mismo, la segunda sobre algo que ya cambió).
     */
    const vetoRutasInbox = (absolutas) => {
        const raiz = path.resolve(INBOX);
        if (absolutas.some((a) => a === raiz)) return 'no se puede actuar sobre la carpeta de entrada entera: elige lo que haya dentro';
        const ordenadas = [...new Set(absolutas)].sort();
        if (ordenadas.length !== absolutas.length) return 'la misma ruta está dos veces en la selección';
        for (const a of ordenadas) {
            const dentro = ordenadas.find((b) => b !== a && b.startsWith(a + path.sep));
            if (dentro) return `«${relInbox(dentro)}» está dentro de «${relInbox(a)}», que también has seleccionado: elige una de las dos`;
        }
        return null;
    };
    /** X-1/X-10: un nombre de carpeta nuevo. Sin barras ni «:*?"<>|», y nunca «.», «..» ni uno que empiece por punto. */
    const nombreCarpetaNueva = (valor) => {
        const n = String(valor ?? '').trim().replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
        if (!n || n.startsWith('.') || n.length > 200) return null;
        return n;
    };

    r.post('/inbox/utilidad', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const operacion = String(req.body?.operacion || '');
            if (!OPERACIONES.includes(operacion)) return res.status(400).json({ ok: false, motivo: 'operación no válida' });
            const rutas = Array.isArray(req.body?.rutas) ? req.body.rutas : [];
            if (!rutas.length) return res.status(400).json({ ok: false, motivo: 'no has seleccionado nada' });
            // GUARDA: preparar el árbol a mano MIENTRAS el vigilante lo está catalogando es una condición de
            // carrera — él expande y mueve por su cuenta, tú aplanas por la tuya, y el resultado es imprevisible
            // (ficheros a medio mover, unidades clasificadas sobre un árbol que ya cambió). Se exige pausarlo.
            // Solo bloquea la EJECUCIÓN: previsualizar es de solo lectura y siempre se permite.
            // Retirar/BORRAR exige la contraseña de admin. `eliminar` no tiene vuelta atrás y con selección
            // múltiple un clic se lleva mucho: la contraseña obliga a parar y pensar.
            if (req.body?.ejecutar === true && OPERACIONES_PELIGROSAS.includes(operacion)) {
                if (!(await verificarPasswordAdmin(String(req.body?.password || ""))))
                    return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
            }
            // Cada ruta se valida contra el Inbox: nada de «..» ni de salirse del árbol, ni el Inbox entero (X-2).
            const absolutas = [];
            for (const r0 of rutas) {
                const a = rutaInboxSegura(INBOX, String(r0 || ''));
                if (!a) return res.status(400).json({ ok: false, motivo: `ruta fuera del Inbox: ${r0}` });
                absolutas.push(a);
            }
            const vetoRutas = vetoRutasInbox(absolutas);
            if (vetoRutas) return res.status(400).json({ ok: false, motivo: vetoRutas });
            if (req.body?.ejecutar === true) {
                const veto = vetoVigilanteInbox(absolutas);
                if (veto) return res.status(409).json({ ok: false, motivo: veto });
            }
            // `extra` lleva los parámetros propios de cada operación: `soloUnicas` (aplanar: disolver solo los
            // envoltorios de un único fichero) y `nuevo`/`de`/`a` (renombrar). El panel YA los enviaba, pero
            // aquí se descartaban: la casilla de aplanar no hacía nada y RENOMBRAR se quedaba sin el nombre.
            const extra = (req.body && typeof req.body.extra === 'object' && req.body.extra) || {};
            res.json(await utilidadInbox({
                operacion, absolutas,
                propagar: req.body?.propagar === true,
                ejecutar: req.body?.ejecutar === true,
                extra,
            }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.post('/inbox/guia', async (req, res) => {
        try {
            const abs = rutaInboxSegura(INBOX, String(req.body?.ruta || ''));
            if (!abs) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' });
            const st = await stat(abs).catch(() => null);
            if (!st || !st.isDirectory()) return res.status(404).json({ ok: false, motivo: 'carpeta no encontrada' });
            // X-13: una guía que está y no se entiende no se sustituye a ciegas; con `reemplazarIlegible` se aparta al lado.
            const actual = await leerGuiaDetallada(abs);
            if (actual.existe && !actual.guia && req.body?.reemplazarIlegible !== true) {
                return res.status(409).json({ ok: false, codigo: 'guia_ilegible', motivo: `la guía de esta carpeta ${actual.error}: no se escribe encima. Envía reemplazarIlegible:true para apartarla al lado y guardar la nueva` });
            }
            const guia = await escribirGuia(abs, fusionarGuiaInspector(actual.guia, req.body?.guia || {}), { apartarIlegible: req.body?.reemplazarIlegible === true });
            res.json({ ok: true, guia });
        } catch (e) { res.status(e.codigo === 'GUIA_ILEGIBLE' ? 409 : 500).json({ ok: false, ...(e.codigo === 'GUIA_ILEGIBLE' ? { codigo: 'guia_ilegible' } : {}), motivo: e.message }); }
    });

    // Nombres de los FICHEROS (no carpetas, no _guia.json, no ocultos) de una carpeta del Inbox — para el
    // detector de patrones. No recursivo (una colección con patrón vive en UNA carpeta).
    const nombresDocumentos = async (abs) => {
        const ents = await readdir(abs, { withFileTypes: true }).catch(() => []);
        return ents.filter((e) => e.isFile() && e.name !== NOMBRE_GUIA && !e.name.startsWith('.') && /\.[a-z0-9]{2,5}$/i.test(e.name)).map((e) => e.name);
    };

    // DETECTAR PATRÓN de nombres de una carpeta: propone un `patron` (marcadores + separador + posiciones→campo)
    // + una vista previa (dry-run) del primer puñado de ficheros. Solo lectura. El guardado va por /inbox/guia.
    r.post('/inbox/detectar-patron', async (req, res) => {
        try {
            const abs = rutaInboxSegura(INBOX, String(req.body?.sub || ''));
            if (!abs) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' });
            const nombres = await nombresDocumentos(abs);
            if (nombres.length < 2) return res.json({ ok: true, deteccion: null, total: nombres.length, motivo: 'hacen falta ≥2 ficheros para inferir un patrón' });
            const det = detectarPatron(nombres);
            const preview = nombres.slice(0, 12).map((n) => ({ nombre: n, campos: det ? extraerCamposPorPatron(n, det.patron) : {} }));
            res.json({ ok: true, deteccion: det, total: nombres.length, preview });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // GUARDAR el patrón de una carpeta: MERGE sobre la guía existente (conserva accion/perfil/grupos…), solo
    // fija o limpia `patron`. Un patrón vacío/nulo lo QUITA.
    r.post('/inbox/patron', async (req, res) => {
        try {
            const abs = rutaInboxSegura(INBOX, String(req.body?.ruta || ''));
            if (!abs) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' });
            const st = await stat(abs).catch(() => null);
            if (!st || !st.isDirectory()) return res.status(404).json({ ok: false, motivo: 'carpeta no encontrada' });
            const actual = await leerGuiaDetallada(abs);
            if (actual.existe && !actual.guia) return res.status(409).json({ ok: false, codigo: 'guia_ilegible', motivo: `la guía de esta carpeta ${actual.error}: no se escribe encima` });
            const guia = actual.guia || {};
            const patron = normalizarPatron(req.body?.patron);
            if (patron) guia.patron = patron; else delete guia.patron;
            // X-11: tocarla a mano la hace TUYA, como en /inbox/guia. Con `perfil.origen:'agente'` la inspección automática
            // la reescribía entera y se perdía el patrón.
            if (guia.perfil) delete guia.perfil.origen;
            await escribirGuia(abs, guia);
            res.json({ ok: true, patron: patron || null });
        } catch (e) { res.status(e.codigo === 'GUIA_ILEGIBLE' ? 409 : 500).json({ ok: false, motivo: e.message }); }
    });

    // DRY-RUN de un patrón EDITADO por el usuario: aplica el `patron` a TODOS los ficheros y devuelve, por
    // fichero, los campos que extraería (validados). No cataloga ni escribe nada.
    r.post('/inbox/patron/probar', async (req, res) => {
        try {
            const abs = rutaInboxSegura(INBOX, String(req.body?.sub || ''));
            if (!abs) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' });
            const patron = normalizarPatron(req.body?.patron);
            const nombres = await nombresDocumentos(abs);
            const filas = nombres.map((n) => ({ nombre: n, campos: patron ? extraerCamposPorPatron(n, patron) : {} }));
            res.json({ ok: true, patron, total: nombres.length, filas: filas.slice(0, 80) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Padre común (absoluto) de varias rutas absolutas (dónde crear la subcarpeta / dónde guardar el grupo).
    const padreComunAbs = (abss) => {
        const dirs = abss.map((a) => path.dirname(a).split(path.sep));
        let comun = dirs[0] || [];
        for (const d of dirs.slice(1)) { let i = 0; while (i < comun.length && i < d.length && comun[i] === d[i]) i++; comun = comun.slice(0, i); }
        return comun.join(path.sep) || path.parse(abss[0]).root;
    };
    // AGRUPADO A: mueve los ficheros seleccionados a una NUEVA subcarpeta (en su padre común) — ahora mismo.
    // La autodetección del vigilante la tratará luego (audio→audiolibro, docs→colección, etc.).
    // 🤖 INSPECCIÓN CON IA A DEMANDA de una carpeta del Inspector (utils/inspeccion-manual.js), en dos pasos como el
    // «🧩 Patrón»: PROPONER en segundo plano (puede tardar minutos: se sondea el estado) → APLICAR las guías que
    // elijas. Mientras decides, su carpeta de primer nivel queda reservada: el vigilante no la toca. Solo admin.
    const soloAdminInspeccion = (req, res) => { if (req.usuario?.rol !== 'admin') { res.status(403).json({ ok: false, motivo: 'solo administradores' }); return false; } return true; };
    r.post('/inbox/inspeccion', async (req, res) => {
        try {
            if (!soloAdminInspeccion(req, res)) return;
            const sub = String(req.body?.sub || '').replace(/^[/\\]+/, '');
            const abs = sub ? rutaInboxSegura(INBOX, sub) : null;
            // La RAÍZ del Inbox no: inspeccionarla como un solo árbol mezclaría todos los drops en una interpretación.
            if (!abs || abs === path.resolve(INBOX)) return res.status(400).json({ ok: false, motivo: 'elige una carpeta del Inbox' });
            const st = await stat(abs).catch(() => null);
            if (!st || !st.isDirectory()) return res.status(404).json({ ok: false, motivo: 'carpeta no encontrada' });
            const reserva = path.join(path.resolve(INBOX), sub.split(/[/\\]/)[0]);   // su carpeta de PRIMER nivel
            const r2 = lanzarInspeccionManual({ abs, sub, reserva, repetir: !!req.body?.repetir, descartarAnterior: !!req.body?.descartarAnterior });
            res.status(r2.ok ? 200 : 409).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/inbox/inspeccion/estado', (req, res) => {
        if (!soloAdminInspeccion(req, res)) return;
        res.json(estadoInspeccionManual());
    });
    r.post('/inbox/inspeccion/aplicar', async (req, res) => {
        try {
            if (!soloAdminInspeccion(req, res)) return;
            const rutas = Array.isArray(req.body?.rutas) ? req.body.rutas.map(String) : [];
            const r2 = await aplicarInspeccionManual({ sub: String(req.body?.sub || ''), rutas });
            res.status(r2.ok ? 200 : 409).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/inbox/inspeccion/descartar', (req, res) => {
        if (!soloAdminInspeccion(req, res)) return;
        res.json(descartarInspeccionManual({ sub: String(req.body?.sub || '') }));
    });

    r.post('/inbox/agrupar-carpeta', async (req, res) => {
        try {
            const rutas = Array.isArray(req.body?.rutas) ? req.body.rutas : [];
            if (!rutas.length || !String(req.body?.nombre || '').trim()) return res.status(400).json({ ok: false, motivo: 'faltan ficheros o nombre' });
            // X-1: «..» como nombre era la carpeta de ENCIMA (con ficheros de la raíz del Inbox, la de la aplicación, que
            // se pierde al recrear el contenedor). Se rechazan «.», «..» y los que empiezan por punto (el vigilante no ve
            // una carpeta oculta: los ficheros desaparecerían de la entrada).
            const nombre = nombreCarpetaNueva(req.body?.nombre);
            if (!nombre) return res.status(400).json({ ok: false, motivo: 'nombre de carpeta no válido (ni vacío, ni «.», «..», ni empezando por punto)' });
            const abss = [];
            for (const r0 of rutas) { const a = rutaInboxSegura(INBOX, r0); if (!a) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' }); abss.push(a); }
            const vetoRutas = vetoRutasInbox(abss);
            if (vetoRutas) return res.status(400).json({ ok: false, motivo: vetoRutas });
            const padre = padreComunAbs(abss);
            // El destino, también por la puerta del Inbox, y justo debajo de su padre común.
            const destino = rutaInboxSegura(INBOX, path.relative(path.resolve(INBOX), path.join(padre, nombre)));
            if (!destino || destino === path.resolve(INBOX) || path.dirname(destino) !== padre) return res.status(400).json({ ok: false, motivo: 'la carpeta quedaría fuera del Inbox' });
            const veto = vetoVigilanteInbox([...abss, destino]);
            if (veto) return res.status(409).json({ ok: false, motivo: veto });
            const yaEstaba = await stat(destino).catch(() => null);
            if (yaEstaba && !yaEstaba.isDirectory()) return res.status(409).json({ ok: false, motivo: `ya hay un FICHERO llamado «${nombre}» ahí` });
            await mkdir(destino, { recursive: true });
            // X-8: lo que no se mueve, se dice (antes se saltaba en silencio), y si la carpeta ya existía también.
            let movidos = 0;
            const noMovidos = [];
            for (const a of abss) {
                const st = await stat(a).catch(() => null);
                if (!st) { noMovidos.push({ ruta: relInbox(a), motivo: 'no existe' }); continue; }
                if (!st.isFile()) { noMovidos.push({ ruta: relInbox(a), motivo: 'no es un fichero (agrupar solo mueve ficheros)' }); continue; }
                const ext = path.extname(a), base = path.basename(a, ext);
                let d = path.join(destino, path.basename(a));
                for (let i = 2; await stat(d).then(() => true).catch(() => false); i++) d = path.join(destino, `${base} (${i})${ext}`);
                try { await rename(a, d); movidos++; }
                catch (e) { noMovidos.push({ ruta: relInbox(a), motivo: e.message }); }
            }
            res.json({ ok: true, movidos, carpeta: relInbox(destino), carpeta_existia: Boolean(yaEstaba), no_movidos: noMovidos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // AGRUPADO B: marca los ficheros seleccionados como UN grupo (audiolibro/obra) en el _guia.json de su
    // padre común. NO mueve nada ahora: el vigilante los agrupa al procesar (aplicarAccionesGuiaFs).
    // X-10 (encargo 23 de BiblioLud): admite `nombre` (la subcarpeta y el título del grupo; dos grupos del mismo tipo
    // ya no se llaman igual ni acaban en la misma subcarpeta), un tipo que no se conoce es un 400 (antes se tomaba por
    // audiolibro), y un grupo se puede QUITAR (/inbox/grupo/quitar). X-11: marcarlo hace tuya la guía. X-13: no se
    // escribe sobre una guía que no se puede leer.
    const TIPOS_GRUPO = ['audiolibro', 'obra'];
    r.post('/inbox/grupo', async (req, res) => {
        try {
            const rutas = Array.isArray(req.body?.rutas) ? req.body.rutas : [];
            const tipo = req.body?.tipo == null || req.body.tipo === '' ? 'audiolibro' : String(req.body.tipo);
            if (!TIPOS_GRUPO.includes(tipo)) return res.status(400).json({ ok: false, motivo: `tipo de grupo desconocido: «${tipo}» (audiolibro u obra)` });
            if (!rutas.length) return res.status(400).json({ ok: false, motivo: 'faltan ficheros' });
            let nombre = null;
            if (req.body?.nombre != null && String(req.body.nombre).trim()) {
                nombre = nombreCarpetaNueva(req.body.nombre);
                if (!nombre) return res.status(400).json({ ok: false, motivo: 'nombre de grupo no válido (ni «.», «..», ni empezando por punto)' });
            }
            const abss = [];
            for (const r0 of rutas) { const a = rutaInboxSegura(INBOX, r0); if (!a) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' }); abss.push(a); }
            const vetoRutas = vetoRutasInbox(abss);
            if (vetoRutas) return res.status(400).json({ ok: false, motivo: vetoRutas });
            const padre = padreComunAbs(abss);
            const archivos = abss.map((a) => path.relative(padre, a).split(path.sep).join('/'));
            const actual = await leerGuiaDetallada(padre);
            if (actual.existe && !actual.guia) return res.status(409).json({ ok: false, codigo: 'guia_ilegible', motivo: `la guía de esa carpeta ${actual.error}: no se escribe encima` });
            const guia = actual.guia || {};
            const grupos = guia.grupos || [];
            // Nombre único entre los grupos de la carpeta (sin distinguir mayúsculas): « (2)», « (3)»…
            const base = nombre || (tipo === 'obra' ? 'Obra' : 'Audiolibro');
            const usados = new Set(grupos.map((g) => String(g.nombre || '').toLowerCase()));
            let final = base;
            for (let i = 2; usados.has(final.toLowerCase()); i++) final = `${base} (${i})`;
            guia.grupos = [...grupos, { tipo, nombre: final, archivos }];
            if (guia.perfil) delete guia.perfil.origen;
            await escribirGuia(padre, guia);
            res.json({ ok: true, n: archivos.length, tipo, nombre: final, carpeta: relInbox(padre) });
        } catch (e) { res.status(e.codigo === 'GUIA_ILEGIBLE' ? 409 : 500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/inbox/grupo/quitar', async (req, res) => {
        try {
            const abs = rutaInboxSegura(INBOX, String(req.body?.carpeta ?? ''));
            if (!abs) return res.status(400).json({ ok: false, motivo: 'ruta fuera del Inbox' });
            const nombre = String(req.body?.nombre || '').trim();
            if (!nombre) return res.status(400).json({ ok: false, motivo: 'falta el nombre del grupo' });
            const actual = await leerGuiaDetallada(abs);
            if (actual.existe && !actual.guia) return res.status(409).json({ ok: false, codigo: 'guia_ilegible', motivo: `la guía de esa carpeta ${actual.error}: no se escribe encima` });
            const grupos = actual.guia?.grupos || [];
            const quedan = grupos.filter((g) => String(g.nombre || '').toLowerCase() !== nombre.toLowerCase());
            if (quedan.length === grupos.length) return res.status(404).json({ ok: false, motivo: `no hay ningún grupo «${nombre}» en esa carpeta` });
            const guia = { ...actual.guia, grupos: quedan };
            if (guia.perfil) delete guia.perfil.origen;
            await escribirGuia(abs, guia);
            res.json({ ok: true, quitados: grupos.length - quedan.length, quedan: quedan.map((g) => ({ tipo: g.tipo, nombre: g.nombre, n: g.archivos.length })) });
        } catch (e) { res.status(e.codigo === 'GUIA_ILEGIBLE' ? 409 : 500).json({ ok: false, motivo: e.message }); }
    });

    // PREPROCESO, solo leer y solo administradores (encargo 23 de BiblioLud, petición): qué hace ahora (del latido, en
    // memoria) y qué espera cada carpeta dejada + los últimos pasos al Inbox (anotado al decidirlo, no recorriendo el
    // disco). Las dos cosas en rutas aparte: la primera se puede pedir a menudo.
    r.get('/preproceso/estado', (req, res) => {
        res.json({ ok: true, ...estadoPreproceso() });
    });
    r.get('/preproceso/lotes', (req, res) => {
        res.json({ ok: true, ...lotesPreproceso() });
    });

    // ÁRBOL de ficheros de un documento (SOLO LECTURA) — para la previsualización del SOFTWARE (paquete
    // verbatim en bloque): explorador navegable, sin editar ni servir binarios. Reutiliza arbolInbox.
    r.get('/documentos/:id/arbol', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            if (await ocultarNsfw(req.usuario) && await docOcultoParaGuest(db, doc)) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            // `arbolInbox` devuelve {hijos, truncado, nodos}; el cliente espera el ARRAY en `arbol`. (Aquí se
            // pide el árbol ENTERO —profundidad 8, sin carga diferida—: el paquete de un documento es
            // acotado, y el tope POR CARPETA ya evita que una carpeta gigante se desmadre.)
            const raiz = carpetaDeDoc(doc);
            const t = await arbolInbox(raiz, { profundidad: 8, maxNodos: 5000 });
            // Las mismas reglas que el explorador /archivos (informe de BiblioLud J, 30-dic): a un invitado no se le
            // nombran los adjuntos «solo administradores» ni los sidecars registro.* (copia de la ficha), y sin permiso
            // NSFW tampoco las carpetas y ficheros de los miembros ocultos de una colección.
            const esAdmin = req.usuario?.rol === 'admin';
            const condiciones = await condicionNsfwDocs(db, req.usuario);
            let arbol = t.hijos;
            if (!esAdmin || condiciones) {
                const adjSoloAdmin = new Set((doc.adjuntos || []).filter((a) => a.soloAdmin).map((a) => a.nombre));
                const ocultos = condiciones ? await rutasOcultasBajo(db, raiz, condiciones) : null;
                const filtrar = (nodos, nivel) => (nodos || [])
                    .filter((n) => {
                        if (!esAdmin && nivel === 0 && adjSoloAdmin.has(n.nombre)) return false;
                        if (!esAdmin && n.tipo === 'file' && /^registro\.(json|marc\.xml)$/i.test(n.nombre)) return false;
                        if (ocultos && ocultos.oculta(path.join(raiz, ...String(n.ruta || n.nombre).split('/')))) return false;
                        return true;
                    })
                    .map((n) => (Array.isArray(n.hijos) ? { ...n, hijos: filtrar(n.hijos, nivel + 1) } : n));
                arbol = filtrar(arbol, 0);
            }
            res.json({ ok: true, arbol, truncado: t.truncado });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // AGRUPADO MANUAL (selección múltiple en Búsqueda, solo admin): meter N documentos en una colección
    // o una obra (existente o nueva).
    r.post('/documentos/agrupar/coleccion', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const { ids, coleccionId, nombre, tipo } = req.body || {};
            if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ ok: false, motivo: 'sin documentos seleccionados' });
            res.json(await asignarColeccion(await conectarDB(), ids, { coleccionId, nombre, tipo }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // EXPULSAR de su obra / colección los documentos seleccionados (no el grupo entero: eso es «explotar»).
    // El documento NO se borra: queda suelto, con sus ficheros. Se limpian los datos de pertenencia
    // (`volumen_numero`/`obra_titulo` en obra) y, si el grupo se queda vacío, se borra.
    r.post('/documentos/expulsar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const { ids, tipo } = req.body || {};
            if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ ok: false, motivo: 'sin documentos seleccionados' });
            if (!['obra', 'coleccion'].includes(tipo)) return res.status(400).json({ ok: false, motivo: 'tipo debe ser obra|coleccion' });
            res.json(await expulsarDeGrupo(await conectarDB(), tipo, ids));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/documentos/agrupar/obra', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            const { ids, obraId, titulo } = req.body || {};
            if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ ok: false, motivo: 'sin documentos seleccionados' });
            res.json(await asignarObra(await conectarDB(), ids, { obraId, titulo }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // GESTIÓN DE GRUPOS (revisión humana, solo admin): fusionar / explotar / eliminar-vacía colecciones y
    // obras. Sin pérdida de datos (vínculos en Mongo + borrar el padre abstracto vacío; al fusionar obras, los
    // tomos absorbidos se mudan además a la carpeta de la obra destino, con su CDU).
    const grupo = (fn, arg) => async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await fn(await conectarDB(), ...arg(req.body || {})));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    };
    r.post('/colecciones/fusionar', grupo(fusionarColecciones, b => [b.ids || [], b.destino]));
    r.post('/colecciones/explotar', grupo(explotarColeccion, b => [b.id]));
    r.post('/colecciones/eliminar', grupo(eliminarColeccionVacia, b => [b.id]));
    r.post('/obras/fusionar', grupo(fusionarObras, b => [b.ids || [], b.destino]));
    r.post('/obras/explotar', grupo(explotarObra, b => [b.id]));
    r.post('/obras/eliminar', grupo(eliminarObraVacia, b => [b.id]));

    // ── AUTORES (página «Autores»): buscar/listar + ficha (lectura, cualquier rol); editar/fusionar/foto
    //    (mutaciones → solo admin, ya lo garantiza el guardián global de no-GET). ──────────────────────────
    r.get('/autores', async (req, res) => {
        try {
            const q = String(req.query.q || '');
            const limite = Number(req.query.limite) || 60; // autores por página
            const pagina = Number(req.query.pagina) || 1;
            const foto = String(req.query.foto || '');   // 'si' | 'no' | ''
            const bio = String(req.query.bio || '');      // 'si' | 'no' | ''
            const orden = String(req.query.orden || 'libros'); // 'libros' | 'nombre'
            const rol = String(req.query.rol || '');      // '' | autor | traductor | ilustrador | …
            const minLibros = Number(req.query.minLibros) || 0; // ≥ N obras
            const sinLibros = req.query.sinLibros === '1' || req.query.sinLibros === 'true'; // solo autores con 0 libros
            const soloIds = req.query.soloIds === '1';   // «☑ Todos»: todos los del filtro, en ligero
            const db = await conectarDB();
            // Un invitado sin permiso NSFW no cuenta lo que no puede ver (utils/recuentos-ocultos.js).
            const ocultos = (await ocultosPorEntidad(db, await condicionNsfwDocs(db, req.usuario))).personas;
            const r = await listarAutores(db, { q, limite, pagina, foto, bio, orden, rol, minLibros, sinLibros, soloIds, ocultos });
            res.json({ ok: true, ...r }); // { autores, total, pagina, porPagina, capado }
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Eliminar autores por id, SOLO los que no figuran en ningún documento (los referenciados se conservan).
    r.post('/autores/eliminar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            // quitarAutoria: además de los vacíos, los que TIENEN libros: se les quita la autoría y se borran (los
            // documentos se conservan). Sin él, solo se borran los vacíos (los que tienen libros se cuentan y se dejan).
            const db = await conectarDB();
            res.json(req.body?.quitarAutoria
                ? await eliminarAutoresConAutoria(db, req.body?.ids || [])
                : await eliminarAutoresVacios(db, req.body?.ids || []));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Todas las imágenes de las obras del autor (para elegir su foto de una de ellas).
    r.get('/autores/:id/imagenes-obras', async (req, res) => {
        try {
            const db = await conectarDB();
            res.json(await imagenesDeObras(db, req.params.id, { condiciones: await condicionNsfwDocs(db, req.usuario) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/autores/:id', async (req, res) => {
        try {
            // NSFW (utils/filtro-nsfw.js): sus libros, con la misma regla que el catálogo.
            const db = await conectarDB();
            const ficha = await fichaAutor(db, req.params.id, { condiciones: await condicionNsfwDocs(db, req.usuario) });
            if (!ficha) return res.status(404).json({ ok: false, motivo: 'autor no encontrado' });
            registrarVista(req, req.usuario, 'autor', req.params.id, { titulo: ficha.nombre || ficha.autor?.nombre || null }); // registro
            res.json({ ok: true, ...ficha });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/autores/fusionar', grupo(fusionarAutores, b => [b.destino, b.ids || []]));
    // Quitar el autor de sus documentos (todos o los `ids` dados) → doc SIN ese autor; borra el autor si
    // queda sin obras (nunca con obras). Para revistas/anónimos o para deshacer una autoría errónea.
    r.post('/autores/:id/quitar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await quitarAutorDeDocs(await conectarDB(), req.params.id, req.body?.ids || null, { todos: req.body?.todos === true }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Cambiar el ROL de esta persona (:id) en los documentos indicados (body.ids; null = todos): p. ej. de
    // «autor» a «prologuista». Mueve la persona entre autores[] y contribuciones[] según el rol destino.
    r.post('/autores/:id/rol', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await cambiarRolEnDocs(await conectarDB(), req.params.id, String(req.body?.rol || ''), req.body?.ids || null, { todos: req.body?.todos === true }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Reasignar los documentos indicados de ESTE autor (:id) a OTRO (body.destino) — «enviar los
    // seleccionados a otro autor». El viejo se conserva si le quedan libros; si no, se borra.
    r.post('/autores/:id/reasignar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await reasignarDocsAAutor(await conectarDB(), req.body?.ids || [], req.params.id, req.body?.destino));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/autores/:id/editar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await editarAutor(await conectarDB(), req.params.id, req.body || {}));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/autores/:id/foto', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await guardarFotoAutor(await conectarDB(), req.params.id, (req.body || {}).base64));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Autocompletar (web): rellena foto/biografía/seudónimos/fechas desde OpenLibrary + Wikidata + Wikipedia
    // (sin clave, sin IA). Conservador (solo huecos) salvo body.sobrescribir. Solo admin (dispara red).
    r.post('/autores/:id/enriquecer-web', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            // `soloPropuesta: true` → no escribe nada: devuelve lo que aplicaría y con quién casó cada fuente (Q-5).
            res.json(await enriquecerAutor(await conectarDB(), req.params.id, { sobrescribir: !!(req.body || {}).sobrescribir, soloPropuesta: (req.body || {}).soloPropuesta === true }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ── EDITORIALES (página «Editoriales», gemela de Autores): buscar/listar + ficha (lectura, cualquier
    //    rol); editar/fusionar/borrar (mutaciones → solo admin, ya lo garantiza el guardián global). ────────
    r.get('/editoriales', async (req, res) => {
        try {
            const q = String(req.query.q || '');
            const limite = Number(req.query.limite) || 60; // editoriales por página
            const pagina = Number(req.query.pagina) || 1;
            const orden = String(req.query.orden || 'libros'); // 'libros' | 'nombre'
            const db = await conectarDB();
            const ocultos = (await ocultosPorEntidad(db, await condicionNsfwDocs(db, req.usuario))).editoriales;
            const r2 = await listarEditoriales(db, { q, limite, pagina, orden, ocultos });
            res.json({ ok: true, ...r2 }); // { editoriales, total, pagina, porPagina, capado }
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Todas las imágenes de los libros de la editorial (para elegir su LOGO de una de ellas y recortarlo luego).
    r.get('/editoriales/:id/imagenes-libros', async (req, res) => {
        try {
            const db = await conectarDB();
            res.json(await imagenesDeLibros(db, req.params.id, { condiciones: await condicionNsfwDocs(db, req.usuario) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/editoriales/:id', async (req, res) => {
        try {
            // NSFW (utils/filtro-nsfw.js): sus libros, con la misma regla que el catálogo.
            const db = await conectarDB();
            const ficha = await fichaEditorial(db, req.params.id, { condiciones: await condicionNsfwDocs(db, req.usuario) });
            if (!ficha) return res.status(404).json({ ok: false, motivo: 'editorial no encontrada' });
            res.json({ ok: true, ...ficha });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // LOGO de la editorial (base64: subido del dispositivo o recortado de una imagen de un libro suyo).
    r.post('/editoriales/:id/logo', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await guardarLogoEditorial(await conectarDB(), req.params.id, (req.body || {}).base64));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/editoriales/fusionar', grupo(fusionarEditoriales, b => [b.destino, b.ids || []]));
    // Quitar la editorial de los documentos indicados (o de TODOS los suyos) → quedan SIN editorial; borra la
    // editorial si queda vacía. Para «quitar la editorial de los seleccionados» desde la ficha.
    r.post('/editoriales/:id/quitar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await quitarEditorialDeDocs(await conectarDB(), req.params.id, req.body?.ids || null, { todos: req.body?.todos === true }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // Reasignar los documentos indicados de ESTA editorial (:id) a OTRA (body.destino) — «enviar los
    // seleccionados a otra editorial». La vieja se conserva si le quedan libros; si no, se borra.
    r.post('/editoriales/:id/reasignar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await reasignarDocsAEditorial(await conectarDB(), req.body?.ids || [], req.params.id, req.body?.destino));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // EXPLOTAR: liberar TODOS los libros de la editorial (quedan sin editorial) y borrarla. Distinto de
    // fusionar (reasigna) y de borrar (solo vacías).
    r.post('/editoriales/:id/explotar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await explotarEditorial(await conectarDB(), req.params.id));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // ── RECLASIFICADOR del campo `editorial` de una selección de libros (cascada fichero→OL→Google→IA opt-in).
    //    Proceso con RED por libro → 2º plano + sondeo, como Integridad/Reindexar. Flujo: 1) lanzar el DRY-RUN,
    //    2) sondear el estado (progreso + informe por transición), 3) confirmar → aplicar el plan previsualizado.
    r.post('/editoriales/reclasificar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(lanzarReclasificacion(await conectarDB(), req.body?.ids || [], { usarIA: !!req.body?.usarIA, usuario: req.usuario?.usuario || null }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/editoriales/reclasificar/estado', (req, res) => res.json({ ok: true, ...estadoReclasificacion() }));
    r.post('/editoriales/reclasificar/aplicar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await aplicarUltimaReclasificacion(await conectarDB(), { id: req.body?.id || null }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/editoriales/:id/editar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await editarEditorial(await conectarDB(), req.params.id, req.body || {}));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/editoriales/:id/borrar', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
            res.json(await borrarEditorial(await conectarDB(), req.params.id));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Descripción (título conciso + texto extenso, ES) de un código de clasificación — de CACHÉ o
    // generada por IA al momento. CDU → cdu_descripciones/describirCDU; Dewey/LCC →
    // clasificacion_descripciones/describirClasificacion. Alimenta el popup ⓘ de la ficha/dashboard.
    // REHACER la descripción de un código CDU (botón «↻» junto a la CDU en la ficha; solo admin, como todo lo que no
    // es GET). { codigo, conIA }: sin IA = texto oficial del UDC Summary o compuesto con sus piezas oficiales.
    r.post('/clasificacion/regenerar', async (req, res) => {
        try {
            const codigo = String(req.body?.codigo || '').trim();
            if (!codigo) return res.status(400).json({ ok: false, motivo: 'falta el código' });
            const db = await conectarDB();
            // Dewey y LCC también (13-oct): sin IA = LC Outline / equivalencia en la CDU; con IA = con referencias.
            const sistema = String(req.body?.sistema || 'cdu').toLowerCase();
            // La oficial y la verificada a mano no se rehacen salvo `aunqueEsteVerificada: true` (409 con motivo). `ia`
            // dice QUÉ IA puede usar con conIA (encargo 30, AE-1 b): 'gratis' o 'todas' (por defecto, como antes); la
            // respuesta añade `ia` (modo y qué proveedor contestó) y `verificado`/`verificacion` de la nueva.
            const conIA = !!req.body?.conIA;
            const modo = req.body?.ia ?? 'todas';
            if (!['todas', 'gratis'].includes(modo)) return res.status(400).json({ ok: false, motivo: 'ia debe ser todas o gratis' });
            const aunqueEsteVerificada = req.body?.aunqueEsteVerificada === true;
            const { d, ia } = await conPoliticaIA(conIA ? modo : 'ninguna', async () => {
                const d = sistema === 'cdu'
                    ? await regenerarDescripcionCDU(db, codigo, { conIA, aunqueEsteVerificada })
                    : await regenerarDescripcionClasificacion(db, sistema, codigo, { conIA, soloGratis: conIA && modo === 'gratis', aunqueEsteVerificada });
                const pol = politicaIA();
                return { d, ia: { modo: conIA ? modo : 'ninguna', proveedores: [...new Set((pol?.usados || []).map((u) => u.proveedor))],
                    de_pago: (pol?.usados || []).some((u) => u.tier === 'paid') } };
            });
            res.json({ ok: true, titulo: d.titulo_es, descripcion: d.descripcion_es, fuente: d.fuente,
                verificado: verificacionDe(d) === 'oficial' || verificacionDe(d) === 'manual', verificacion: verificacionDe(d), ia });
        } catch (e) {
            if (e.codigo === 'DESCRIPCION_PROTEGIDA') return res.status(409).json({ ok: false, motivo: e.message, codigo: e.codigo, protegida: e.motivoCorto });
            res.status(422).json({ ok: false, motivo: e.message });
        }
    });

    // `verificado` (encargo 30, AE-1): true = oficial o corregida a mano (rehacerla pide aunqueEsteVerificada);
    // `verificacion`: 'oficial' | 'manual' | 'compuesta' (deducida por el programa sin IA, se puede rehacer) | null.
    const verificacionPublica = (d) => {
        const v = verificacionDe(d);
        return { verificado: v === 'oficial' || v === 'manual', verificacion: v };
    };
    r.get('/clasificacion', async (req, res) => {
        try {
            const sistema = String(req.query.sistema || '').toLowerCase();
            const codigo = String(req.query.codigo || '').trim();
            if (!codigo) return res.status(400).json({ ok: false, motivo: 'falta el código' });
            const db = await conectarDB();
            // Solo el ADMIN puede GENERAR (IA + escritura en la caché de descripciones). El invitado
            // NO dispara IA ni escribe en BD: lee la caché y, si falta, recibe null. (Cumple "los
            // invitados no cambian nada en la BD" y la regla de MINIMIZAR IA — sin coste por invitado.)
            const esAdmin = req.usuario?.rol === 'admin';
            if (sistema === 'cdu') {
                const cod = sanitizarCDU(codigo);
                let d = await db.collection('cdu_descripciones').findOne({ codigo: cod });
                if (!d && esAdmin) d = await describirCDU(db, codigo);
                // `fuente:'udcs'` = el texto oficial del UDC Summary (hay que citar al Consorcio UDC, licencia CC BY-SA).
                return res.json({ ok: true, sistema, codigo, titulo: d?.titulo_es || null, descripcion: d?.descripcion_es || null, fuente: d?.fuente || null, ...verificacionPublica(d) });
            }
            if (sistema === 'dewey' || sistema === 'lcc') {
                let d = await descripcionVigente(db, sistema, codigo);
                if (!d && esAdmin) d = await describirClasificacion(db, sistema, codigo);
                return res.json({ ok: true, sistema, codigo, titulo: d?.titulo_es || null, descripcion: d?.descripcion_es || null, fuente: d?.fuente || null, ...verificacionPublica(d) });
            }
            return res.status(400).json({ ok: false, motivo: 'sistema inválido (cdu|dewey|lcc)' });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // BUSCAR CDU POR DESCRIPCIÓN: «Historia» → lista de códigos cuya materia (titulo_es) contiene ese texto,
    // para poder elegir el código sin conocerlo. También casa un CÓDIGO tecleado (prefijo). Insensible a
    // mayúsculas y ACENTOS: se filtra en memoria sobre titulo_es (corto; la descripción larga NO se proyecta,
    // pesa mucho). cdu_descripciones es pequeña (~6k) → un escaneo por consulta es barato. Solo se ofrecen
    // códigos que TIENEN documentos en la biblioteca (una materia sin libros no sirve para filtrar el catálogo).
    r.get('/cdu/descripciones', async (req, res) => {
        try {
            const q = String(req.query.q || '').trim();
            if (q.length < 2) return res.json({ ok: true, resultados: [] });
            const DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');
            const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(DIACRITICOS, '');
            const nq = norm(q);
            const esCodigo = /^[\d.\-:'()/+ ]+$/.test(q);
            // Solo se ofrecen materias con las que se puede filtrar de verdad: las que tienen algún libro, también
            // bajo una SUB-CDU (prefijo). Descripciones y prefijos salen de una caché (`materiasConLibros`).
            const { descs, prefijos } = await materiasConLibros(await conectarDB());
            const tieneLibros = (cod) => prefijos.has(cod);
            const cand = descs
                .filter((d) => norm(d.titulo_es).includes(nq) || (esCodigo && String(d.codigo).startsWith(q)))
                .filter((d) => tieneLibros(String(d.codigo)))
                .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true }))
                .slice(0, 30)
                .map((d) => ({ codigo: String(d.codigo), titulo: d.titulo_es }));
            res.json({ ok: true, resultados: cand });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // INGRESO POR ISBN — 1) LOOKUP: valida el ISBN, recupera metadatos (Fichero local + huecos rellenados
    // online) y reúne candidatas de portada. GET (lectura); no crea nada todavía. La lógica vive en
    // utils/lote-isbn.js (buscarUnISBN) para compartirla con el LOTE (búsqueda masiva) sin duplicarla.
    r.get('/isbn/:isbn', async (req, res) => {
        try {
            const r2 = await buscarUnISBN(req.params.isbn);
            if (!r2.ok) return res.status(400).json(r2);
            res.json(r2); // { ok, isbn, encontrado, fuente: 'fichero'|'fichero+online'|'online'|null, meta, portadas, cdu_desc }
        } catch (e) {
            res.status(500).json({ ok: false, motivo: e.message });
        }
    });

    // INGRESO POR ISBN — LOTE: busca (sin crear nada) una LISTA de ISBNs en segundo plano — pegados desde
    // el portapapeles o subidos en un .txt (el front ya los separa). 1) iniciar 2) sondear el progreso.
    // El alta de cada uno sigue yendo por el YA EXISTENTE POST /isbn/alta, uno a uno, desde el front —
    // así lo erróneo/incompleto se queda tal cual en pantalla para completarlo o reintentarlo a mano.
    r.post('/isbn/lote/iniciar', (req, res) => {
        const entradas = req.body?.isbns;
        res.json(iniciarLoteISBN(entradas));
    });
    r.get('/isbn/lote/estado', (req, res) => {
        res.json({ ok: true, ...estadoLoteISBN() });
    });

    // INGRESO POR ISBN — 2) ALTA: crea el documento con los metadatos validados + portada(s) elegidas (admin).
    // completar=1 → enriquecer (APIs) + resolver CDU síncronamente; si no, alta rápida (pendiente).
    r.post('/isbn/alta', async (req, res) => {
        try {
            const b = req.body || {};
            const meta = b.meta || {};
            const completar = !!b.completar;
            // «Crear» (rápido, sin enriquecer) exige que el título ya esté puesto. «Completar y crear» SÍ puede
            // seguir sin título: altaPorISBN enriquecerá con las APIs/IA y ahí se rellenará (o fallará con un
            // mensaje claro si no hay datos en ninguna fuente). Así un ISBN nuevo se resuelve por «Completar».
            if (!meta.titulo && !completar) {
                return res.status(400).json({
                    ok: false,
                    motivo: 'Falta el título. Escríbelo, o pulsa «Completar y crear» para recuperarlo de las APIs.',
                });
            }
            const autores = Array.isArray(meta.autores) ? meta.autores
                : (meta.autores ? String(meta.autores).split(/[;,]/).map(s => s.trim()).filter(Boolean) : []);
            const base = {
                isbn: meta.isbn || b.isbn || null, titulo: meta.titulo || null, subtitulo: meta.subtitulo || null,
                autores, contribuciones_nombres: Array.isArray(meta.contribuciones_nombres) ? meta.contribuciones_nombres : [],
                editorial: meta.editorial || null, idioma: meta.idioma || null, paginas: meta.paginas || null,
                'año_edicion': meta['año_edicion'] || meta.anio || null, dewey: meta.dewey || null, lcc: meta.lcc || null,
                cdu: meta.cdu || null, sinopsis: meta.sinopsis || null,
                categorias: Array.isArray(meta.categorias) ? meta.categorias : [], coleccion_nombre: meta.coleccion_nombre || null,
                palabras_clave: Array.isArray(meta.palabras_clave) ? meta.palabras_clave : [],
            };
            const activos = [];
            for (const im of (b.imagenes || [])) { if (im && im.url) activos.push({ tipo: im.tipo || 'imagen', url: im.url, origen: 'isbn-web' }); }
            for (const s of (b.subidas || [])) { if (s && s.base64) activos.push({ tipo: s.tipo || 'imagen', base64: String(s.base64).replace(/^data:[^,]+,/, ''), origen: 'isbn-subida' }); }
            if (activos.length && !activos.some(a => a.tipo === 'portada')) activos[0].tipo = 'portada';
            const ubic = b.ubicacion || {};
            const dim = b.dimensiones || null;
            const r2 = await altaPorISBN({ base, activos, contexto: { ambito: ubic.ambito, estanteria: ubic.estanteria, coleccion: b.coleccion, obra: b.obra, dimensiones: dim }, completar });
            res.json({ ok: true, ...r2 });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // PROXY DE IMAGEN (admin): baja una imagen remota y la sirve desde NUESTRO origen, para poder conformarla
    // en el navegador (canvas) sin CORS. La descarga la hace `descargarImagenSegura` (encargo 24, Y-4): antes se
    // comparaba solo el TEXTO del nombre (no veía a qué resolvía el DNS, las IPv6, 0.0.0.0 ni adónde redirigía),
    // ahora se resuelve y se comprueba cada salto, se conecta a la dirección comprobada, hay tope de bytes durante
    // la descarga y la imagen se reconoce por sus bytes. Mismos códigos de respuesta que antes.
    r.get('/proxy-imagen', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).send('solo admin');
            const url = String(req.query.url || '');
            let d;
            try {
                d = await descargarImagenSegura(url, { timeoutMs: 12000 });
            } catch (e) {
                const porCodigo = {
                    ESQUEMA: [400, 'url o esquema no permitido'], DESTINO_PRIVADO: [400, 'destino no permitido'],
                    DEMASIADO_GRANDE: [413, 'imagen demasiado grande'], NO_ES_IMAGEN: [415, 'no es una imagen'],
                };
                const [estado, texto] = porCodigo[e.codigo] || [502, 'no disponible'];
                return res.status(estado).send(texto);
            }
            const TIPOS = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
            res.setHeader('Content-Type', TIPOS[d.tipo]);
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.send(d.buffer);
        } catch (e) { res.status(500).send('error'); }
    });

    // BUSCAR MÁS PORTADAS por TÍTULO+AUTOR, sin clave ni cuota (Google cerró la Custom Search JSON API a
    // clientes nuevos). Fuentes keyless: OpenLibrary Search (varias ediciones) + Apple Books/iTunes (carátula
    // a 600 px). Se miden (sin sharp), se deduplican y se ordenan por resolución. Complementa a las candidatas
    // por ISBN del lookup (OpenLibrary/Amazon/Google Books).
    r.get('/buscar-portadas', async (req, res) => {
        try {
            if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo admin' });
            const isbn = String(req.query.isbn || '').trim();
            const titulo = String(req.query.titulo || '').trim();
            const autor = String(req.query.autor || '').trim();
            const out = await portadasPorTitulo(titulo, autor, isbn);
            res.json({ ok: true, disponible: true, portadas: out.slice(0, 12) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Caducidad de un enlace compartido: `body.ttlMs` OBLIGATORIO (encargo 30, AE-12 b) — ms de vigencia, 0 = sin
    // caducidad a propósito; ausente o fuera de plazo → 400 (utils/enlaces-compartidos·caducidadPedida).

    // COMPARTIR (QR): enlace acotado a ESTE documento (admin), con caducidad opcional (ttlMs). Para medios
    // digitales el token autoriza además la descarga; el front construye la URL (origin + '/?s=' + token) y su QR.
    r.post('/documentos/:id/compartir', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(req.params.id) }, { projection: { formatos: 1, titulo: 1, nsfw: 1, obra: 1, coleccion: 1 } });
            if (!doc) return res.status(404).json({ ok: false, motivo: 'documento no encontrado' });
            const esDigital = !(doc.formatos || []).includes('papel');
            const paraAdultos = (await docOcultoPorNsfw(db, doc)) ? 1 : 0;
            const c = await compartirRegistrado(db, req, { tipo: 'doc', id: req.params.id, titulo: doc.titulo, descarga: esDigital, paraAdultos });
            if (!c.ok) return res.status(c.codigo).json(c);
            res.json({ ok: true, token: c.token, descarga: esDigital, ...c.campos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Compartir una COLECCIÓN o una OBRA: un enlace público con TODOS sus miembros y su descarga. Mismo token
    // firmado, con `tipo`. Tiene que existir (W-13: antes daba un enlace a nada y decía que sí).
    r.post('/colecciones/:id/compartir', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const c = await compartirGrupo(req, 'coleccion', req.params.id);
            if (!c.ok) return res.status(c.codigo).json(c);
            res.json({ ok: true, token: c.token, ...c.campos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ─── ENLACES COMPARTIDOS (encargo 22 de BiblioLud, W-1): cuáles hay y retirarlos. Solo administrador (la puerta
    //     de mutaciones cierra el POST; el GET va en LECTURAS_SOLO_ADMIN). Retirar uno cierra su vista, sus ficheros
    //     y sus descargas al momento. Los de antes del registro no salen: no se apuntaron.
    r.get('/compartidos', async (req, res) => {
        try {
            const db = await conectarDB();
            // `total` = cuántos hay con ese filtro (antes, los de esta respuesta); paginada con `limite`/`desde`
            // (AE-12). `estado` admite también 'anulado' (firmado con una clave de firma que ya no es la de ahora: no
            // abre, AE-3); `antiguos_valen` es null si la clave cambió desde que se empezó a apuntar.
            const r2 = await listarEnlaces(db, {
                estado: ['vigente', 'caducado', 'retirado', 'anulado'].includes(req.query.estado) ? req.query.estado : null,
                tipo: typeof req.query.tipo === 'string' ? req.query.tipo : null,
                objetivo: typeof req.query.objetivo === 'string' ? req.query.objetivo : null,
                limite: req.query.limite,
                desde: req.query.desde,
            });
            res.json({ ok: true, ...r2, antiguos_valen: antiguosValenInforme() });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/compartidos/:id/revocar', async (req, res) => {
        try {
            const db = await conectarDB();
            const rr = await revocarEnlace(db, req.params.id, req.usuario?.usuario || null);
            if (!rr.ok) return res.status(rr.codigo || 400).json(rr);
            res.json({ ok: true, id: req.params.id, ya_estaba: !!rr.ya });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // ── SELECCIONES PERSONALES: agrupaciones arbitrarias y curadas (un libro puede estar en VARIAS). La
    //    pertenencia vive en la propia selección (`docs[]`), no en el libro → el pipeline ni se entera.
    //    El «comentario» de una selección son sus FICHAS DE LECTURA con ambito:'seleccion'. ──
    //    DUEÑO (29-dic, informe de BiblioLud §G): el administrador ve y toca todas; un invitado, solo las suyas
    //    (`creada_por` = la cuenta de la sesión; sin dueño = del admin). La puerta de escrituras (auth.js·
    //    ESCRITURAS_INVITADO) deja pasar a un invitado SOLO crear, editar, borrar, añadir/quitar/reemplazar y la
    //    consulta «de-documentos»; el dueño se comprueba aquí. Fusionar, borrar en lote y compartir: solo admin.
    //    A un invitado sin permiso NSFW no se le dejan meter ni ver (ni contar) documentos ocultos.
    const esAdminSel = (req) => req.usuario?.rol === 'admin';
    const duenoSel = (req) => (esAdminSel(req) ? null : req.usuario?.usuario || '\u0000sin-usuario');
    // De `ids`, los que esta sesión puede ver (todos para el admin o un invitado con permiso NSFW). Cadenas.
    const idsVisiblesSel = async (db, req, ids) => {
        const lista = (Array.isArray(ids) ? ids : String(ids || '').split(',')).map((x) => String(x).trim()).filter((x) => ObjectId.isValid(x));
        const cond = await condicionNsfwDocs(db, req.usuario);
        if (!cond || !lista.length) return lista;
        const vis = await db.collection('biblioteca')
            .find(conCondiciones({ _id: { $in: lista.map((x) => new ObjectId(x)) } }, cond), { projection: { _id: 1 } }).toArray();
        const ok = new Set(vis.map((d) => String(d._id)));
        return lista.filter((x) => ok.has(x));
    };
    // Cuántos de estos miembros ve la sesión (para el `n` de un invitado sin permiso NSFW).
    const contarVisiblesSel = async (db, cond, docs) => {
        if (!cond || !docs?.length) return (docs || []).length;
        return db.collection('biblioteca').countDocuments(conCondiciones({ _id: { $in: docs } }, cond));
    };
    // ¿Puede esta sesión MODIFICAR la selección? → null si sí, o {status, motivo}. Ajena → 403; inexistente o
    // efímera (respaldo de un enlace compartido: no se toca desde aquí) para un invitado → 404.
    const vetoSeleccion = async (db, req, id) => {
        if (!ObjectId.isValid(String(id))) return { status: 400, motivo: 'id inválido' };
        if (esAdminSel(req)) return null;
        const d = await duenoDeSeleccion(db, id);
        if (!d || d.efimera) return { status: 404, motivo: 'selección no encontrada' };
        if (d.creada_por !== req.usuario?.usuario) return { status: 403, motivo: 'esa selección no es tuya' };
        return null;
    };
    const topeDocsInvitado = () => Number(process.env.SELECCIONES_DOCS_MAX_INVITADO) || 2000;
    r.get('/selecciones', async (req, res) => {
        try {
            const db = await conectarDB();
            const cond = esAdminSel(req) ? null : await condicionNsfwDocs(db, req.usuario);
            const filas = await listarSelecciones(db, { creadaPor: duenoSel(req), conDocs: !!cond });
            const selecciones = [];
            for (const f of filas) {
                const { docs, ...resto } = f;
                if (cond) resto.n = await contarVisiblesSel(db, cond, docs);
                selecciones.push(conDueno(resto, req.usuario?.usuario));
            }
            res.json({ ok: true, selecciones });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.get('/selecciones/:id', async (req, res) => {
        try {
            const db = await conectarDB();
            const sel = await fichaSeleccion(db, req.params.id);
            // A un invitado, la ajena (o el respaldo efímero de un enlace) es como si no existiera.
            const ajena = sel && !esAdminSel(req) && (sel.efimera || (sel.creada_por || '') !== req.usuario?.usuario);
            if (!sel || ajena) return res.status(404).json({ ok: false, motivo: 'selección no encontrada' });
            if (!esAdminSel(req)) {
                const visibles = new Set(await idsVisiblesSel(db, req, (sel.docs || []).map(String)));
                sel.docs = (sel.docs || []).filter((d) => visibles.has(String(d)));
                sel.n = sel.docs.length;
            }
            res.json({ ok: true, seleccion: conDueno(sel, req.usuario?.usuario) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // CREAR: admite `docs` para que nazca YA poblada desde la selección múltiple del catálogo. El dueño, de la sesión.
    r.post('/selecciones', async (req, res) => {
        try {
            const db = await conectarDB();
            const body = req.body || {};
            if (esAdminSel(req)) return res.json(await crearSeleccion(db, { ...body, creadaPor: req.usuario?.usuario }));
            // Invitado: solo nombre, descripción y documentos que puede ver (nada de efímeras), con sus topes.
            const tope = Number(process.env.SELECCIONES_MAX_INVITADO) || 100;
            if ((await contarSeleccionesDe(db, req.usuario.usuario)) >= tope)
                return res.status(409).json({ ok: false, motivo: `has llegado al máximo de selecciones (${tope})` });
            const docs = await idsVisiblesSel(db, req, body.docs);
            if (docs.length > topeDocsInvitado())
                return res.status(413).json({ ok: false, motivo: `una selección admite como mucho ${topeDocsInvitado()} documentos` });
            res.json(await crearSeleccion(db, { nombre: body.nombre, descripcion: body.descripcion, docs, creadaPor: req.usuario.usuario }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/selecciones/:id/editar', async (req, res) => {
        try {
            const db = await conectarDB();
            const veto = await vetoSeleccion(db, req, req.params.id);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            res.json(await editarSeleccion(db, req.params.id, req.body || {}, { creadaPor: duenoSel(req) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // En LOTE (página Selecciones: marcar varias). Borrar NO toca los documentos; fusionar une sus documentos en la
    // primera marcada y borra las demás.
    // Selecciones que contienen alguno de los documentos dados (POST: pueden ser muchos ids). Las de la sesión.
    r.post('/selecciones/de-documentos', async (req, res) => {
        try {
            const sels = await seleccionesDeDocs(await conectarDB(), req.body?.ids, { creadaPor: duenoSel(req) });
            res.json({ ok: true, selecciones: sels.map((x) => conDueno(x, req.usuario?.usuario)) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/selecciones/borrar-lote', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try { res.json(await borrarSelecciones(await conectarDB(), req.body?.ids)); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/selecciones/fusionar', async (req, res) => {
        if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
        try {
            const r2 = await fusionarSelecciones(await conectarDB(), req.body?.ids, { nombre: req.body?.nombre });
            if (r2.codigo) return res.status(r2.codigo).json(r2);
            res.json(r2);
        }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/selecciones/:id/borrar', async (req, res) => {
        try {
            const db = await conectarDB();
            const veto = await vetoSeleccion(db, req, req.params.id);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            res.json(await borrarSeleccion(db, req.params.id, { creadaPor: duenoSel(req) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // AÑADIR / QUITAR miembros ($addToSet / $pull: añadir dos veces es inofensivo; los libros no se tocan).
    // Un invitado solo añade lo que puede ver y hasta su tope de documentos por selección.
    const cabenEnSeleccion = async (db, id, nuevos) => {
        const sel = await db.collection('selecciones').findOne({ _id: new ObjectId(String(id)) }, { projection: { docs: 1 } });
        const ya = new Set((sel?.docs || []).map(String));
        return ya.size + nuevos.filter((x) => !ya.has(String(x))).length <= topeDocsInvitado();
    };
    r.post('/selecciones/:id/anadir', async (req, res) => {
        try {
            const db = await conectarDB();
            const veto = await vetoSeleccion(db, req, req.params.id);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            const ids = esAdminSel(req) ? req.body?.ids : await idsVisiblesSel(db, req, req.body?.ids);
            if (!esAdminSel(req) && !(await cabenEnSeleccion(db, req.params.id, ids)))
                return res.status(413).json({ ok: false, motivo: `una selección admite como mucho ${topeDocsInvitado()} documentos` });
            res.json(await anadirDocs(db, req.params.id, ids, { creadaPor: duenoSel(req) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/selecciones/:id/reemplazar', async (req, res) => {
        try {
            const db = await conectarDB();
            const veto = await vetoSeleccion(db, req, req.params.id);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            const ids = esAdminSel(req) ? req.body?.ids : await idsVisiblesSel(db, req, req.body?.ids);
            if (!esAdminSel(req) && ids.length > topeDocsInvitado())
                return res.status(413).json({ ok: false, motivo: `una selección admite como mucho ${topeDocsInvitado()} documentos` });
            res.json(await reemplazarDocs(db, req.params.id, ids, { creadaPor: duenoSel(req) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    r.post('/selecciones/:id/quitar', async (req, res) => {
        try {
            const db = await conectarDB();
            const veto = await vetoSeleccion(db, req, req.params.id);
            if (veto) return res.status(veto.status).json({ ok: false, motivo: veto.motivo });
            res.json(await quitarDocs(db, req.params.id, req.body?.ids, { creadaPor: duenoSel(req) }));
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // ¿En qué selecciones está este documento? (consulta inversa por el índice sobre `docs`). Las de la sesión.
    r.get('/documentos/:id/selecciones', async (req, res) => {
        try {
            const sels = await seleccionesDeDoc(await conectarDB(), req.params.id, { creadaPor: duenoSel(req) });
            res.json({ ok: true, selecciones: sels.map((x) => conDueno(x, req.usuario?.usuario)) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    // COMPARTIR una selección: enlace/QR de SOLO LECTURA (previsualizar y descargar; nunca modificar), con
    // caducidad opcional. Si la selección es EFÍMERA (respaldo de un enlace ad-hoc), su TTL sigue al del enlace.
    r.post('/selecciones/:id/compartir', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const cad = caducidadPedida(req.body);
            if (!cad.ok) return res.status(cad.codigo).json(cad);
            const exp = cad.exp;
            const db = await conectarDB();
            const _id = new ObjectId(req.params.id);
            const sel = await db.collection('selecciones').findOne({ _id }, { projection: { efimera: 1 } });
            if (!sel) return res.status(404).json({ ok: false, motivo: 'selección no encontrada' });   // W-13
            if (sel?.efimera) await db.collection('selecciones').updateOne({ _id }, exp ? { $set: { exp: new Date(exp) } } : { $unset: { exp: '' } });
            const c = await compartirGrupo(req, 'seleccion', req.params.id);
            if (!c.ok) return res.status(c.codigo).json(c);
            res.json({ ok: true, token: c.token, ...c.campos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // COMPARTIR un CONJUNTO ad-hoc (resultados de una BÚSQUEDA o la SELECCIÓN marcada): crea una selección
    // EFÍMERA (oculta de la página Selecciones; con TTL que la auto-purga al caducar) y devuelve su enlace/QR.
    // Reutiliza toda la maquinaria de compartir selecciones. Devuelve { id, token }: el `id` permite regenerar
    // el enlace con otra caducidad (POST /selecciones/:id/compartir) SIN crear otra selección.
    r.post('/compartir/conjunto', async (req, res) => {
        try {
            const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
            if (!ids.length) return res.status(400).json({ ok: false, motivo: 'no hay documentos que compartir' });
            const cad = caducidadPedida(req.body);
            if (!cad.ok) return res.status(cad.codigo).json(cad);
            const ttlMs = Number(req.body.ttlMs);
            const nombre = String(req.body?.nombre || '').trim().slice(0, 120) || 'Compartido';
            const db = await conectarDB();
            const r2 = await crearSeleccion(db, { nombre, docs: ids, efimera: true, ttlMs });
            if (!r2.ok) return res.status(400).json(r2);
            const c = await compartirGrupo(req, 'seleccion', String(r2._id));
            if (!c.ok) return res.status(c.codigo).json(c);
            res.json({ ok: true, id: r2._id, n: r2.n, token: c.token, ...c.campos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.post('/obras/:id/compartir', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ ok: false, motivo: 'id inválido' });
            const c = await compartirGrupo(req, 'obra', req.params.id);
            if (!c.ok) return res.status(c.codigo).json(c);
            res.json({ ok: true, token: c.token, ...c.campos });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ─── GESTIÓN DE USUARIOS (solo admin) ────────────────────────────────────────────────────────────────
    // La lista pública para el desplegable del login vive en app.js (/api/usuarios, solo los de arranque). Aquí
    // va la gestión COMPLETA de credenciales en BD, bajo ruta distinta para no chocar con aquella. Las
    // mutaciones ya las bloquea la puerta a no-admins; los GET necesitan comprobar el rol explícitamente.
    const soloAdmin = (req, res) => {
        if (req.usuario?.rol !== 'admin') { res.status(403).json({ ok: false, motivo: 'solo administradores' }); return false; }
        return true;
    };

    r.get('/usuarios/gestion', async (req, res) => {
        if (!soloAdmin(req, res)) return;
        try {
            const [bd, ultimos] = await Promise.all([listarUsuariosBD(), ultimoAccesoPorUsuario()]);
            // Usuarios de ARRANQUE (.env): se muestran como fila de solo lectura (no se editan desde el panel).
            const arranque = listarUsuariosArranque().map((u) => ({
                user: u.user, rol: u.rol, arranque: true, activo: true,
                ultimo_acceso: ultimos[u.user] || null,
            }));
            const usuarios = bd.map((u) => ({
                id: String(u._id), user: u.user, rol: u.rol, activo: u.activo !== false, nsfw: !!u.nsfw, nota: u.nota || '',
                creado: u.creado || null, ultimo_acceso: ultimos[u.user] || null, arranque: false,
            }));
            res.json({ ok: true, usuarios, arranque });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.post('/usuarios/crear', async (req, res) => {
        try {
            const r2 = await crearUsuario(req.body || {});
            if (!r2.ok) return res.status(400).json(r2);
            _nsfwUsuario.clear(); // que el permiso NSFW recién asignado surta efecto sin esperar al cache
            res.json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.post('/usuarios/:id/editar', async (req, res) => {
        try {
            const b = req.body || {};
            // No dejar el sistema SIN admin: si esta edición quita el último admin activo (lo degrada o lo
            // desactiva) y no hay admin de arranque en el .env, se rechaza.
            const quitaAdmin = (b.rol && b.rol !== 'admin') || b.activo === false;
            if (quitaAdmin && !hayAdminBootstrap() && (await contarAdminsActivosBD()) <= 1) {
                const u = (await listarUsuariosBD()).find((x) => String(x._id) === req.params.id);
                if (u && u.rol === 'admin' && u.activo !== false)
                    return res.status(400).json({ ok: false, motivo: 'no puedes dejar el sistema sin ningún administrador' });
            }
            const r2 = await editarUsuario(req.params.id, b);
            if (r2.ok) _nsfwUsuario.clear(); // aplicar de inmediato el cambio de permiso NSFW / rol
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.post('/usuarios/:id/eliminar', async (req, res) => {
        try {
            if (!hayAdminBootstrap() && (await contarAdminsActivosBD()) <= 1) {
                const u = (await listarUsuariosBD()).find((x) => String(x._id) === req.params.id);
                if (u && u.rol === 'admin' && u.activo !== false)
                    return res.status(400).json({ ok: false, motivo: 'no puedes borrar el último administrador' });
            }
            const r2 = await borrarUsuario(req.params.id);
            res.status(r2.ok ? 200 : 400).json(r2);
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // ─── REGISTRO DE ACTIVIDAD (solo admin) ──────────────────────────────────────────────────────────────
    r.get('/registro', async (req, res) => {
        if (!soloAdmin(req, res)) return;
        try {
            res.json({ ok: true, ...(await listarActividad({
                tipo: req.query.tipo, usuario: req.query.usuario, entidad: req.query.entidad,
                q: req.query.q, desde: req.query.desde, hasta: req.query.hasta,
                page: req.query.page, porPagina: req.query.porPagina,
            })) });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.get('/registro/resumen', async (req, res) => {
        if (!soloAdmin(req, res)) return;
        try { res.json({ ok: true, ...(await resumenActividad({ dias: Number(req.query.dias) || 30 })) }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    // Recuento por día de accesos, intentos fallidos (por dirección) y acciones de administrador (AE-8). ?dias=1-90.
    r.get('/registro/por-dia', async (req, res) => {
        if (!soloAdmin(req, res)) return;
        try { res.json({ ok: true, ...(await actividadPorDia({ dias: Number(req.query.dias) || 30 })) }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    r.get('/registro/usuarios', async (req, res) => {
        if (!soloAdmin(req, res)) return;
        try { res.json({ ok: true, usuarios: await usuariosDelRegistro() }); }
        catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });

    return r;
}

/**
 * Lo que necesita el buscador de materias (`GET /cdu/descripciones`), en caché `MATERIAS_CACHE_MIN` (10 min): las
 * descripciones con título y el conjunto de TODOS los prefijos de las CDU que tienen algún libro. Antes se leía todo
 * en cada pulsación y cada candidata se comparaba con cada CDU presente en un bucle síncrono: con dos letras, miles
 * por miles, y el servidor dejaba de atender (29-dic, informe de BiblioLud). Con el conjunto, «¿tiene libros esta
 * materia?» es una consulta directa, con el mismo resultado que el `startsWith` de antes.
 */
let _materias = null;
async function materiasConLibros(db) {
    const MAX_MS = (Number(process.env.MATERIAS_CACHE_MIN) || 10) * 60000;
    if (_materias && Date.now() - _materias.t < MAX_MS) return _materias.promesa;
    const promesa = (async () => {
        const [descs, presentes] = await Promise.all([
            db.collection('cdu_descripciones').find({ titulo_es: { $ne: null } }, { projection: { codigo: 1, titulo_es: 1 } }).toArray(),
            db.collection('biblioteca').distinct('cdu'),
        ]);
        const prefijos = new Set();
        for (const c of presentes.filter(Boolean).map(String)) for (let i = 1; i <= c.length; i++) prefijos.add(c.slice(0, i));
        return { descs, prefijos };
    })();
    _materias = { t: Date.now(), promesa };
    promesa.catch(() => { _materias = null; });
    return promesa;
}

/**
 * ¿Puede quien pide `/descargar` llevarse un documento OCULTO por el filtro NSFW? Sí con una sesión que lo vea (admin,
 * o invitado con permiso NSFW) o con el testigo `s` de un enlace compartido que permite descargar y cubre este
 * documento (es él, o es de la obra/colección/selección compartida). El testigo de la sesión viaja en `token`.
 */
// ─── COMPARTIR CON REGISTRO (encargo 22 de BiblioLud, W-1/W-3) ─────────────────────────────────────────────────
/**
 * Firma un enlace de compartir y lo apunta en el registro (`enlaces`), con quien lo pidió. `body.sinAdultos`
 * (firmado dentro: `na`) deja fuera de la vista y las descargas lo que un invitado no vería. Devuelve
 * { ok, token, campos } — `campos` se añaden a la respuesta: `enlace_id`, `caduca`, `para_adultos`, `sin_adultos`.
 */
async function compartirRegistrado(db, req, { tipo, id, titulo, descarga, paraAdultos }) {
    const body = req.body || {};
    const cad = caducidadPedida(body);
    if (!cad.ok) return cad;
    const exp = cad.exp;
    const sinAdultos = body.sinAdultos === true;
    const adjuntos = !!body.adjuntos;
    const enlace = await registrarEnlace(db, {
        tipo, objetivo: id, titulo, descarga, adjuntos, sinAdultos, paraAdultos, exp, creadoPor: req.usuario?.usuario || null,
    });
    const token = firmarCompartir(id, { tipo, descarga, adjuntos, exp, enlace, sinAdultos });
    return {
        ok: true, token,
        campos: {
            enlace_id: enlace,
            caduca: exp ? new Date(exp).toISOString() : null,
            // Cuántos de lo compartido están marcados para adultos (propia marca, o la de su obra/colección) (W-3).
            para_adultos: paraAdultos,
            sin_adultos: sinAdultos,
        },
    };
}

/** Compartir una obra, colección o selección: que exista (W-13), cuántos para adultos lleva (W-3) y registrarlo. */
async function compartirGrupo(req, tipo, id) {
    const db = await conectarDB();
    const _id = new ObjectId(id);
    const coleccionBd = tipo === 'obra' ? 'obras' : tipo === 'coleccion' ? 'colecciones' : 'selecciones';
    const grupo = await db.collection(coleccionBd).findOne({ _id }, { projection: { nombre: 1, titulo: 1, nsfw: 1, docs: 1 } });
    if (!grupo) return { ok: false, codigo: 404, motivo: `${tipo === 'obra' ? 'obra' : tipo === 'coleccion' ? 'colección' : 'selección'} no encontrada` };
    const filtro = tipo === 'seleccion' ? { _id: { $in: grupo.docs || [] } } : { [tipo]: _id };
    const paraAdultos = grupo.nsfw
        ? await db.collection('biblioteca').countDocuments(filtro)
        : await cuantosOcultos(db, filtro, await condicionesNsfw(db));
    return compartirRegistrado(db, req, { tipo, id, titulo: grupo.nombre || grupo.titulo, descarga: true, paraAdultos });
}

// Lo que /descargar necesita de una ficha (y de las que comparten su carpeta).
const PROY_DESCARGA = {
    titulo: 1, ruta_base: 1, audios: 1, textos: 1, imagenes: 1, portada: 1, nombre_archivo: 1,
    'versiones.nombre_archivo': 1, adjuntos: 1, nsfw: 1, obra: 1, coleccion: 1,
};

/** Las fichas cuya carpeta es la de `doc` (él incluido). Casi siempre solo él. */
async function fichasDeCarpeta(db, doc) {
    const base = String(doc.ruta_base || '').replace(/\/+$/, '');
    if (!base) return [doc];
    const otras = await db.collection('biblioteca').find(
        { ruta_base: { $in: [base, base + '/'] }, _id: { $ne: doc._id } }, { projection: PROY_DESCARGA }).limit(500).toArray();
    return [doc, ...otras];
}

/** Las fichas cuya carpeta cuelga POR DEBAJO de la de `doc` (encargo 27, AB-4), con su ruta relativa `rel`. */
async function fichasAnidadas(db, doc) {
    const base = String(doc.ruta_base || '').replace(/\/+$/, '');
    if (!base) return [];
    const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const debajo = await db.collection('biblioteca').find(
        { ruta_base: { $regex: '^' + esc + '/.' }, _id: { $ne: doc._id } }, { projection: PROY_DESCARGA }).limit(2000).toArray();
    return debajo.map((f) => ({ doc: f, rel: String(f.ruta_base).replace(/\/+$/, '').slice(base.length + 1) }))
        .filter((a) => a.rel);
}

/**
 * El veto de /descargar para la carpeta de `doc` (encargo 26, AA-2): otra ficha de la misma carpeta se ve si quien
 * descarga es el administrador, si su sesión puede verla (no oculta por NSFW, o con permiso NSFW) o, sin sesión, si
 * su enlace la cubre. Sus ficheros, versiones, adjuntos, pistas e imágenes no entran si no se ve; lo «solo admin» de
 * cualquiera, solo para el administrador. Devuelve `{ vetado, fichas, anidadas }`: también las FICHAS ANIDADAS por
 * debajo (encargo 27, AB-4), cada una con su `visible`. El admin lo ve todo.
 */
async function planCarpetaDeDescarga(db, doc, { esAdmin, sess, enlace }) {
    if (esAdmin) return { vetado: () => false, fichas: [{ doc, propia: true }], anidadas: [] };
    const conNsfw = sess ? await usuarioPuedeNsfw(sess.usuario) : false;
    const seVe = async (f) => {
        if (sess) return conNsfw || !(await docOcultoPorNsfw(db, f));
        if (enlace) return enlaceCubreDoc(db, enlace, f);
        return false;
    };
    const fichas = [{ doc, propia: true }];
    for (const f of (await fichasDeCarpeta(db, doc)).slice(1)) fichas.push({ doc: f, propia: false, visible: await seVe(f) });
    const anidadas = [];
    for (const a of await fichasAnidadas(db, doc)) anidadas.push({ ...a, propia: false, visible: await seVe(a.doc) });
    return { vetado: vetoDeCarpeta(fichas), fichas, anidadas };
}

async function puedeDescargarOculto(db, req, doc) {
    const sess = validar(tokenDe(req));
    if (sess?.rol === 'admin') return true;
    if (sess && await usuarioPuedeNsfw(sess.usuario)) return true;
    const enlace = validarCompartir(String(req.query.s || ''), { descarga: true });
    if (!enlace || !enlace.descarga || !(await enlaceCubreDoc(db, enlace, doc))) return false;
    // El testigo de descarga de la FICHA vale lo que la cuenta que lo pidió: si el documento se marcó para adultos
    // después de abrirla, un invitado sin permiso ya no lo baja (encargo 26, menor; como html_url). Un enlace
    // compartido sí: compartir lo oculto es decisión de quien lo compartió.
    if (enlace.es_descarga && !enlace.admin) return !!(enlace.usuario && await usuarioPuedeNsfw(enlace.usuario));
    return true;
}

/**
 * ¿Cubre el enlace compartido (o el testigo de descarga de la ficha) a este documento? Es él, o es de la
 * obra/colección/selección compartida. La selección se mira en la BD en cada petición: borrarla o sacar el documento
 * corta sus descargas. (validarCompartir ya rechaza el enlace caducado.)
 */
async function enlaceCubreDoc(db, enlace, doc) {
    // «Sin lo marcado para adultos» (W-3): lo oculto a un invitado no lo cubre, aunque sea de lo compartido.
    if (enlace.sin_adultos && await docOcultoPorNsfw(db, doc)) return false;
    const id = String(doc._id);
    if (enlace.tipo === 'doc') return enlace.docId === id;
    if (enlace.tipo === 'obra') return String(doc.obra || '') === enlace.docId;
    if (enlace.tipo === 'coleccion') return String(doc.coleccion || '') === enlace.docId;
    if (enlace.tipo === 'seleccion' && ObjectId.isValid(enlace.docId)) {
        return !!(await db.collection('selecciones').findOne({ _id: new ObjectId(enlace.docId), docs: doc._id }, { projection: { _id: 1 } }));
    }
    return false;
}

// Las `descarga_url` de una vista compartida llevan su testigo (`&s=`): así `/descargar` deja bajar lo que ese
// enlace comparte aunque sea material para adultos, y nada más.
const conTestigo = (url, token) => (url && token && url.startsWith('/api/descargar/') ? `${url}&s=${encodeURIComponent(token)}` : url);

// Datos PÚBLICOS de una ficha (vista compartida por QR): solo lo bibliográfico + portada. SIN ubicación
// física, sin campos internos ni acceso al resto del catálogo. La descarga solo si el token la autoriza
// y el medio es digital (un libro en papel no tiene fichero que bajar).
async function fichaCompartida(docId, permiteDescarga, incluirAdjuntos = false, token = null, { sinAdultos = false } = {}) {
    if (!ObjectId.isValid(docId)) return null;
    const db = await conectarDB();
    const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(docId) });
    if (!doc) return null;
    if (sinAdultos && await docOcultoPorNsfw(db, doc)) return null;   // enlace «sin lo de adultos» (W-3)
    const { autores, editorial } = await resolverNombres(db, doc);
    const colDoc = doc.coleccion ? await db.collection('colecciones').findOne({ _id: doc.coleccion }, { projection: { nombre: 1 } }) : null;
    const cdesc = await cduDesc(db, doc.cdu);
    const esDigital = !(doc.formatos || []).includes('papel');
    const descargable = permiteDescarga && esDigital;
    const enZip = !!(incluirAdjuntos && doc.ruta_base);   // con adjuntos → ZIP «Todo»; si no, el fichero directo

    // Tamaño esperado de la descarga: el ZIP «Todo» (aproximado, se comprime) si van los adjuntos, o el fichero
    // principal (exacto) si no. Quien recibe el enlace nunca es admin → el tamaño ya viene filtrado.
    let descarga_bytes = null;
    if (descargable) {
        const t = await tamanosDescarga(doc, false).catch(() => null);
        if (t) descarga_bytes = enZip ? t.total : t.principal;
    }
    return {
        titulo: doc.titulo || '', subtitulo: doc.subtitulo || '',
        autores: autores || [], editorial: editorial || null,
        coleccion: colDoc?.nombre || doc.coleccion_nombre || null,
        cdu: doc.cdu || null, cdu_titulo: cdesc?.titulo_es || null,
        isbn: doc.isbn || null, issn: doc.issn || null,
        idioma: doc.idioma || null, tipo_recurso: doc.tipo_recurso || null,
        formatos: doc.formatos || [], es_digital: esDigital,
        // Las estrellas son del administrador, no del libro (W-14): la vista pública no las lleva (el campo se queda).
        valoracion: 0, sinopsis: doc.sinopsis || null,
        // Con /recursos cerrado (encargo 17), la portada lleva el testigo del enlace para que la vea quien no tiene sesión.
        portada: conTestigoRecurso(doc.portada || null, token),
        descarga_url: !descargable ? null
            : conTestigo(enZip ? '/api/descargar/' + String(doc._id) + '?que=todo' : '/api/descargar/' + String(doc._id) + '?que=archivo', token),
        nombre_archivo: descargable ? (doc.nombre_archivo || null) : null,
        descarga_bytes,
        descarga_zip: descargable && enZip,
    };
}

// Datos PÚBLICOS de un GRUPO compartido (colección u obra): su nombre + la lista de MIEMBROS (título, portada,
// año, volumen) con la URL de descarga de cada uno. SIN ubicación física ni acceso al resto del catálogo.
async function grupoCompartido(tipo, id, incluirAdjuntos = false, token = null, { sinAdultos = false } = {}) {
    if (!ObjectId.isValid(id)) return null;
    const db = await conectarDB();
    const PROY = { titulo: 1, portada: 1, formatos: 1, 'año_edicion': 1, volumen_numero: 1, coleccion_numero: 1, ruta_base: 1, nombre_archivo: 1, nsfw: 1, obra: 1, coleccion: 1 };
    let grupo, miembros;
    if (tipo === 'seleccion') {
        // SELECCIÓN PERSONAL: la pertenencia vive en la propia selección (`docs[]`) y su ORDEN es el que curó
        // el usuario, así que se respeta tal cual (no se re-ordena por volumen/nº como en obra/colección).
        grupo = await db.collection('selecciones').findOne({ _id: new ObjectId(id) });
        if (!grupo) return null;
        const ids = grupo.docs || [];
        const docs = ids.length ? await db.collection('biblioteca').find({ _id: { $in: ids } }, { projection: PROY }).toArray() : [];
        const porId = new Map(docs.map((d) => [String(d._id), d]));
        miembros = ids.map((i) => porId.get(String(i))).filter(Boolean);   // los borrados simplemente no salen
    } else {
        grupo = await db.collection(tipo === 'obra' ? 'obras' : 'colecciones').findOne({ _id: new ObjectId(id) });
        if (!grupo) return null;
        const campo = tipo === 'obra' ? 'obra' : 'coleccion';
        miembros = await db.collection('biblioteca').find({ [campo]: grupo._id }, { projection: PROY }).toArray();
        // Orden: obra por volumen; colección por nº de colección (numérico) → título.
        const num = (x) => { const n = parseInt(x, 10); return Number.isFinite(n) ? n : 1e9; };
        miembros.sort(tipo === 'obra'
            ? (a, b) => num(a.volumen_numero) - num(b.volumen_numero) || String(a.titulo || '').localeCompare(String(b.titulo || ''))
            : (a, b) => num(a.coleccion_numero) - num(b.coleccion_numero) || String(a.titulo || '').localeCompare(String(b.titulo || '')));
    }
    // Enlace «sin lo de adultos» (W-3): fuera lo que un invitado no vería; un grupo marcado entero, nada que enseñar.
    if (sinAdultos) {
        if (grupo.nsfw) return null;
        const visibles = [];
        for (const m of miembros) if (!(await docOcultoPorNsfw(db, m))) visibles.push(m);
        miembros = visibles;
    }
    // Tamaño esperado por miembro (y el total del ZIP grupal). Se recorre la carpeta de cada uno, así que se
    // acota a grupos no enormes para no cargar un endpoint PÚBLICO; por encima del tope, no se muestra tamaño.
    const calcularTam = miembros.length <= 150;
    let bytesTotal = 0, algunTam = false;
    const listaMiembros = [];
    for (const m of miembros) {
        const esDigital = !(m.formatos || []).includes('papel');
        const directo = urlArchivo(m);   // fichero directo (bajo /recursos, público) si es de un solo fichero
        // El material adjunto solo viaja si quien comparte lo autorizó (`incluirAdjuntos`), nunca por defecto.
        const zipCarpeta = incluirAdjuntos && m.ruta_base;
        let bytes = null;
        if (calcularTam && esDigital && m.ruta_base) {
            const t = await tamanosDescarga(m, false).catch(() => null);
            // Lo que ESE enlace descarga: la carpeta entera (con adjuntos) o solo el fichero principal.
            if (t) { bytes = zipCarpeta ? t.total : (t.principal ?? t.total); algunTam = true; if (bytes) bytesTotal += bytes; }
        }
        listaMiembros.push({
            id: String(m._id),
            titulo: m.titulo || '(sin título)',
            portada: conTestigoRecurso(m.portada || null, token),
            'año_edicion': m['año_edicion'] || null,
            volumen: m.volumen_numero ?? null,
            formatos: m.formatos || [],
            // Directo si hay un fichero (= SOLO el libro). Si no lo hay (escaneado multi-imagen) no queda
            // más remedio que la carpeta en ZIP, pero el endpoint ya excluye para no-admins los adjuntos
            // «solo admin» y los sidecars con datos personales.
            descarga_url: !esDigital ? null
                : conTestigo(zipCarpeta ? '/api/descargar/' + String(m._id) + '?que=todo'
                    : conTestigoRecurso(directo, token) || (m.ruta_base ? '/api/descargar/' + String(m._id) + '?que=principal' : null), token),
            descarga_bytes: bytes,
            // El fichero directo es exacto; una descarga en ZIP (carpeta con adjuntos, o escaneo multi-imagen) es aproximada.
            descarga_zip: !!(zipCarpeta || (esDigital && !directo && m.ruta_base)),
        });
    }
    return {
        grupo: true, tipo,
        nombre: grupo.nombre || grupo.titulo || '(sin nombre)',
        descripcion: grupo.descripcion || null,
        total: miembros.length,
        bytes_total: algunTam ? bytesTotal : null,   // suma esperada del ZIP «Descargar todo» (aprox: se comprime)
        miembros: listaMiembros,
    };
}

// Router PÚBLICO (montado ANTES de la puerta de autenticación en app.js): consumir un enlace de compartir.
// NO autentica ni abre el resto de la app: devuelve EXCLUSIVAMENTE la ficha de ese documento.
export function rutasPublicas() {
    const r = express.Router();

    // Descarga en ZIP (STREAMING, sin cargar en memoria) del contenido de un documento. Pública como
    // /recursos (mismo contenido, ya servido fichero a fichero). `que=audio` = solo las pistas (playlist
    // completa de un audiolibro); cualquier otro valor = TODA su carpeta ruta_base (imágenes y demás
    // incluidos). Usa bsdtar (libarchive-tools; C, sin SIMD → apto Atom) → sirve para audiolibros y para
    // colecciones grandes sin reventar la RAM.
    r.get('/descargar/:id', async (req, res) => {
        try {
            if (!ObjectId.isValid(req.params.id)) return res.status(400).send('id inválido');
            const db = await conectarDB();
            const doc = await db.collection('biblioteca').findOne(
                { _id: new ObjectId(req.params.id) }, { projection: PROY_DESCARGA });
            if (!doc || !doc.ruta_base) return res.status(404).send('documento sin carpeta descargable');
            // Material para adultos (29-dic, informe de BiblioLud): la ruta es pública (un <a download> no manda
            // cabeceras), pero lo oculto solo se descarga con una sesión que pueda verlo o con el testigo `s` del
            // enlace compartido que lo incluye (las vistas compartidas lo ponen en su `descarga_url`). Como la ficha: 404.
            if (await docOcultoPorNsfw(db, doc) && !(await puedeDescargarOculto(db, req, doc)))
                return res.status(404).send('documento sin carpeta descargable');
            const baseDir = carpetaDeDoc(doc);
            // Seguridad: la carpeta SIEMPRE debe caer dentro del árbol CDU (ruta_base la pone el servidor, no
            // el usuario; se valida igualmente para evitar cualquier fuga de ruta).
            if (!path.resolve(baseDir).startsWith(path.resolve(DIR_CDU))) return res.status(400).send('ruta no permitida');

            // rutasPublicas va ANTES de la puerta de autenticación, así que req.usuario no está puesto: el rol se
            // deriva del TOKEN del enlace (el <a download> lo lleva en &token= justo para esto). Sin token válido
            // (invitado sin sesión o enlace compartido) → NO admin → nunca se llevan los «solo admin» ni sidecars.
            const sess = validar(tokenDe(req));
            // …o del testigo de descarga firmado que la ficha de un ADMIN pone en sus enlaces (auth·firmarDescarga):
            // solo vale para ESTE documento y caduca.
            const enlaceDescarga = validarCompartir(String(req.query.s || ''), { descarga: true });
            const que = String(req.query.que || 'todo');
            const adjuntoQ = String(req.query.adjunto || '');
            // CON SESIÓN (encargo 19 de BiblioLud, T-3): sin una sesión, solo con un enlace `s` vigente que cubra este
            // documento y permita descargar; y uno «sin adjuntos» solo da el libro (fichero, principal o sus pistas),
            // nunca la carpeta ni un adjunto. Caducar el enlace, borrar la selección o sacar de ella el documento
            // corta la descarga. Como la ficha oculta: 404. (`RECURSOS_CON_SESION=0` lo abre como antes.)
            if (recursosConSesion() && !sess) {
                const vale = !!(enlaceDescarga && enlaceDescarga.descarga && await enlaceCubreDoc(db, enlaceDescarga, doc));
                const soloElLibro = ['archivo', 'principal', 'audio'].includes(que) && !adjuntoQ;
                if (!vale || (!enlaceDescarga.adjuntos && !soloElLibro))
                    return res.status(404).send('documento sin carpeta descargable');
            }
            const esAdmin = sess?.rol === 'admin'
                || (!!enlaceDescarga?.admin && enlaceDescarga.tipo === 'doc' && enlaceDescarga.docId === String(doc._id));
            // Quién descarga, para el registro: la sesión o, con un testigo firmado de este documento, la cuenta que lo
            // pidió (N-3). Solo para anotar: no da permisos.
            const quien = sess || (enlaceDescarga?.usuario && enlaceDescarga.docId === String(doc._id)
                ? { usuario: enlaceDescarga.usuario, rol: enlaceDescarga.rol } : null);
            const adjSoloAdmin = new Set((doc.adjuntos || []).filter((a) => a.soloAdmin).map((a) => a.nombre));
            const segmentoSimple = (n) => !!n && !/[\\/]/.test(n) && n !== '..' && n !== '.';
            // Carpeta compartida por varias fichas (encargo 26, AA-2): lo de primer nivel que es de otra ficha que quien
            // descarga no puede ver (oculta, o no cubierta por su enlace), y lo «solo admin» de cualquiera, no entra.
            // Y las fichas ANIDADAS (encargo 27, AB-4): la subcarpeta de una ficha que quien descarga no ve no entra.
            const plan = await planCarpetaDeDescarga(db, doc, { esAdmin, sess, enlace: enlaceDescarga });
            const vetado = plan.vetado;
            const entradasPermitidas = () => entradasDescargables({ baseDir, fichas: plan.fichas, anidadas: plan.anidadas, esAdmin });

            // FICHERO PRINCIPAL en crudo (sin ZIP): la descarga «⬇ Descargar» de la ficha. Se sirve el archivo
            // tal cual (tamaño exacto) y se registra la descarga. Va aquí para no pasar por bsdtar.
            if (que === 'archivo') {
                if (!doc.nombre_archivo) return res.status(404).send('el documento no tiene fichero principal');
                const abs = path.join(baseDir, doc.nombre_archivo);
                if (!(await stat(abs).then(() => true, () => false))) return res.status(404).send('fichero no encontrado');
                registrarDescarga(req, quien, doc._id, { titulo: doc.titulo, modo: 'archivo' });
                return res.download(abs, doc.nombre_archivo);
            }

            let objetivos; // rutas RELATIVAS a baseDir que entran en el ZIP
            let etq = '';
            if (que === 'audio') {
                const base = String(doc.ruta_base).replace(/\/$/, '');
                objetivos = (doc.audios || []).map((a) => String(a.ruta || ''))
                    .filter((u) => u.startsWith(base + '/')).map((u) => u.slice(base.length + 1))
                    .map((rel) => { try { return decodeURIComponent(rel); } catch { return rel; } })
                    // Las pistas de una carpeta marcada «solo admin» tampoco salen por aquí (AA-3), como en /recursos.
                    .filter((rel) => !vetado(rel.split('/')[0]));
                if (!objetivos.length) return res.status(404).send('el documento no tiene pistas de audio');
                etq = ' (audio)';
            } else if (que === 'principal') {
                // SOLO el documento principal (el libro), sin adjuntos ni sidecars.
                if (!doc.nombre_archivo) return res.status(404).send('el documento no tiene fichero principal');
                objetivos = [doc.nombre_archivo];
            } else if (adjuntoQ) {
                // UN adjunto concreto (carpeta o fichero de primer nivel). Un invitado no puede bajar los «solo admin».
                if (!segmentoSimple(adjuntoQ)) return res.status(400).send('adjunto no válido');
                if (!esAdmin && adjSoloAdmin.has(adjuntoQ)) return res.status(403).send('adjunto solo para administradores');
                // Quien no es administrador solo baja un adjunto INVENTARIADO de esta ficha (AA-2): no el fichero de
                // otra ficha que comparta la carpeta, ni una carpeta suelta cualquiera.
                if (!esAdmin && (!esAdjuntoDeFicha(doc, adjuntoQ) || vetado(adjuntoQ))) return res.status(404).send('adjunto no encontrado');
                if (!(await stat(path.join(baseDir, adjuntoQ)).then(() => true, () => false))) return res.status(404).send('adjunto no encontrado');
                objetivos = [adjuntoQ];
                // Un adjunto-carpeta con una ficha anidada dentro (AB-4): solo lo que de ella se puede ver.
                if (!esAdmin && plan.anidadas.some((a) => a.rel === adjuntoQ || a.rel.startsWith(adjuntoQ + '/'))) {
                    objetivos = (await entradasPermitidas()).filter((rel) => rel === adjuntoQ || rel.startsWith(adjuntoQ + '/'));
                    if (!objetivos.length) return res.status(404).send('adjunto no encontrado');
                }
                etq = ` (${adjuntoQ})`;
            } else {
                // TODA la carpeta: entradas de primer nivel (sin «./» que mete bsdtar con «.»). Un INVITADO no se
                // lleva los adjuntos marcados «solo admin».
                // Quien no es administrador: entrada a entrada, bajando a las subcarpetas que llevan una ficha anidada
                // (AB-4); el admin, la carpeta tal cual.
                objetivos = esAdmin
                    ? await readdir(baseDir).catch(() => [])
                    : (await entradasPermitidas()).filter((n) => !adjSoloAdmin.has(n));
                if (!objetivos.length) return res.status(404).send('no hay nada descargable');
            }
            // FUGA DE DATOS PERSONALES: `registro.json` es una COPIA del documento y solo se le quitan unos
            // pocos campos internos — conserva `leido` (progreso de lectura), `like`, `nsfw`, la UBICACIÓN
            // física y hasta el inventario `adjuntos[]` con los nombres de los marcados «solo admin». Nadie que
            // no sea admin debe recibirlo: ni un invitado ni, sobre todo, alguien con un enlace compartido.
            // (El .marc.xml se deriva de lo mismo.) El admin sí se los lleva: son SUS datos.
            // (A CUALQUIER NIVEL, AB-4: también el de una subcarpeta o el de una ficha anidada — EXCLUIR_SIDECARS_BSDTAR.)
            if (!esAdmin) objetivos = objetivos.filter((n) => n !== 'registro.json' && n !== 'registro.marc.xml');

            registrarDescarga(req, quien, doc._id, { titulo: doc.titulo, modo: adjuntoQ ? 'adjunto:' + adjuntoQ : que }); // registro de actividad

            const nombreZip = ((doc.titulo || 'contenido') + etq)
                .replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) + '.zip';
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(nombreZip)}`);
            // ZIP en streaming de TODA la carpeta (o solo las pistas). Se incluye todo verbatim (los
            // marcadores .ruta_fija/.portadas son inocuos; .portadas incluso trae la carátula extraída).
            const args = ['-c', '--format', 'zip', ...(esAdmin ? [] : EXCLUIR_SIDECARS_BSDTAR), '-f', '-', '-C', baseDir, ...objetivos.map(argBsdtar)];
            const tar = spawn('bsdtar', args);
            tar.stdout.pipe(res);
            tar.stderr.on('data', (d) => console.warn('[descargar] bsdtar:', String(d).trim()));
            tar.on('error', (e) => { if (!res.headersSent) res.status(500).end('bsdtar no disponible'); else res.destroy(); });
            req.on('close', () => tar.kill()); // si el cliente aborta la descarga, no dejar bsdtar colgado
        } catch (e) { if (!res.headersSent) res.status(500).send(e.message); }
    });

    // DESCARGAR TODO en un ZIP lo compartido (colección / obra / selección). Complementa la descarga
    // individual: quien recibe una selección de 20 libros no debería pulsar 20 veces.
    //
    // Las rutas van RELATIVAS AL ÁRBOL CDU a propósito: así cada entrada del ZIP es única aunque dos
    // documentos se llamen igual (dos «libro.pdf» aplastarían uno al otro con nombres planos).
    // PRIVACIDAD: por defecto solo el fichero PRINCIPAL de cada documento; si quien compartió autorizó el
    // material adjunto, va la carpeta entera pero EXCLUYENDO los sidecars (registro.json/.marc.xml, que son
    // una copia del registro con progreso de lectura, ubicación y el inventario de los «solo admin») y los
    // propios adjuntos marcados «solo administradores».
    r.get('/compartido/:token/zip', async (req, res) => {
        try {
            const info = validarCompartir(req.params.token);
            if (!info || info.tipo === 'doc') return res.status(404).send('enlace no válido');
            const db = await conectarDB();
            let ids = [];
            if (info.tipo === 'seleccion') {
                const sel = await db.collection('selecciones').findOne({ _id: new ObjectId(info.docId) }, { projection: { docs: 1, nombre: 1 } });
                if (!sel) return res.status(404).send('no encontrado');
                ids = sel.docs || [];
                var nombreGrupo = sel.nombre;
            } else {
                const campo = info.tipo === 'obra' ? 'obra' : 'coleccion';
                const grupo = await db.collection(info.tipo === 'obra' ? 'obras' : 'colecciones')
                    .findOne({ _id: new ObjectId(info.docId) }, { projection: { nombre: 1, titulo: 1 } });
                if (!grupo) return res.status(404).send('no encontrado');
                nombreGrupo = grupo.nombre || grupo.titulo;
                ids = (await db.collection('biblioteca').find({ [campo]: new ObjectId(info.docId) }, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
            }
            if (!ids.length) return res.status(404).send('no hay documentos');

            let docs = await db.collection('biblioteca')
                .find({ _id: { $in: ids } }, { projection: { ...PROY_DESCARGA, formatos: 1 } }).toArray();
            if (info.sin_adultos) {   // enlace «sin lo de adultos» (W-3)
                const visibles = [];
                for (const d of docs) if (!(await docOcultoPorNsfw(db, d))) visibles.push(d);
                docs = visibles;
            }
            const raizCdu = path.resolve(DIR_CDU);
            const objetivos = [];   // rutas relativas al árbol CDU
            // Los sidecars de cualquier nivel (los nombres son literales: sin caracteres de patrón).
            const excluir = EXCLUIR_SIDECARS_BSDTAR;
            const delGrupo = new Set(docs.map((d) => String(d._id)));
            const carpetasVistas = new Set();
            for (const d of docs) {
                if (!d.ruta_base || (d.formatos || []).includes('papel')) continue;   // el papel no se descarga
                const carpeta = path.resolve(carpetaDeDoc(d));
                if (!carpeta.startsWith(raizCdu)) continue;                            // nunca fuera del árbol
                const relCarpeta = path.relative(raizCdu, carpeta).split(path.sep).join('/');
                if (info.adjuntos) {
                    // Con el material: las entradas de primer nivel UNA A UNA (W-4/AA, antes la carpeta entera y los
                    // «solo admin» por --exclude, que bsdtar lee como PATRÓN: «Notas [privadas].pdf» salía). Fuera los
                    // sidecars, lo «solo admin» de cualquier ficha y lo de las fichas de la carpeta que no son del grupo
                    // (AA-2). Dos miembros en la misma carpeta: una sola vez.
                    if (carpetasVistas.has(relCarpeta)) continue;
                    carpetasVistas.add(relCarpeta);
                    // Las fichas ANIDADAS por debajo (AB-4): la subcarpeta de una que no es del grupo no entra (con
                    // «sin adultos», las ocultas ya no están en el grupo); la de una del grupo la mete su propia vuelta.
                    const deLaCarpeta = await fichasDeCarpeta(db, d);
                    const anidadas = (await fichasAnidadas(db, d))
                        .map((a) => ({ ...a, propia: delGrupo.has(String(a.doc._id)), visible: false }));
                    const entradas = await entradasDescargables({
                        baseDir: carpeta,
                        fichas: deLaCarpeta.map((f) => ({ doc: f, propia: delGrupo.has(String(f._id)), visible: false })),
                        anidadas, esAdmin: false, sinSidecars: true, omitirAnidadasPropias: true,
                    });
                    for (const n of entradas) objetivos.push(`${relCarpeta}/${n}`);
                } else if (d.nombre_archivo) {
                    objetivos.push(`${relCarpeta}/${d.nombre_archivo}`);
                }
            }
            if (!objetivos.length) return res.status(404).send('no hay nada descargable');

            // Registro de actividad: descarga de un GRUPO por enlace compartido (sin sesión → usuario anónimo).
            registrar({ tipo: 'descarga', usuario: null, rol: null, ip: ipDe(req),
                detalle: { entidad: info.tipo, id: String(info.docId), titulo: nombreGrupo || null, modo: 'grupo-zip', via: 'compartido', n: objetivos.length } });

            const nombreZip = String(nombreGrupo || 'documentos').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100) + '.zip';
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(nombreZip)}`);
            const hijo = spawn('bsdtar', ['-c', '--format', 'zip', ...excluir, '-f', '-', '-C', raizCdu, ...objetivos.map(argBsdtar)], { stdio: ['ignore', 'pipe', 'pipe'] });
            hijo.stdout.pipe(res);
            hijo.stderr.on('data', (b) => console.warn(`[zip compartido] ${String(b).trim()}`));
            hijo.on('error', () => { if (!res.headersSent) res.status(500).send('no se pudo generar el ZIP'); });
            req.on('close', () => hijo.kill('SIGKILL'));   // el cliente abortó: no dejar el proceso colgado
        } catch (e) { if (!res.headersSent) res.status(500).send(e.message); }
    });

    r.get('/compartido/:token', async (req, res) => {
        try {
            const info = validarCompartir(req.params.token);
            if (!info) return res.status(404).json({ ok: false, motivo: 'enlace no válido' });
            const ficha = info.tipo === 'doc'
                ? await fichaCompartida(info.docId, info.descarga, info.adjuntos, req.params.token, { sinAdultos: info.sin_adultos })
                : await grupoCompartido(info.tipo, info.docId, info.adjuntos, req.params.token, { sinAdultos: info.sin_adultos });
            if (!ficha) return res.status(404).json({ ok: false, motivo: 'no encontrado' });
            res.json({ ok: true, ficha });
        } catch (e) { res.status(500).json({ ok: false, motivo: e.message }); }
    });
    return r;
}
