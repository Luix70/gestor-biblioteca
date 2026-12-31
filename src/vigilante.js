import './utils/consola-timestamp.js'; // marca de tiempo en todos los logs (debe ir lo primero)
import 'dotenv/config';
import './config.js';                  // ajustes por defecto (env > config); debe ir tras dotenv
import axios from 'axios';
// Timeout global para TODA llamada HTTP (ver app.js): evita que una API que no responde
// cuelgue el procesado del Inbox. Necesario también aquí por si se ejecuta en solitario.
axios.defaults.timeout = Number(process.env.HTTP_TIMEOUT_MS || 20000);
import chokidar from 'chokidar';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EXT_COMPRIMIDO, extContenedor, esContenedor, defectoContenedor } from './utils/contenedores.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { ingestarRecurso } from './servicio-ingesta.js';
import { agrupar, esImagen, filtrarDuplicadosNombre } from './utils/agrupador.js';
import { discriminarMultivolumenes } from './utils/multivolumen.js';
import { extraerArchivoComic as extraerComprimido, listarComprimido, ficherosDelListado, entradasQueFaltan } from './utils/extraer-archivo.js';
import { esComprimidoDeImagenes, destinoComic } from './utils/comprimido-imagenes.js';
import { esCdDePrograma, esCarpetaCdDePrograma } from './utils/cd-de-programa.js';
import { moverArbol, destinoLibre } from './utils/mover-arbol.js';
import { tomarTurno, intentarTurno, estadoTurno, conTurno } from './utils/turno-pesado.js';
import { reciclar, reciclarCarpeta } from './utils/papelera.js';
import { retirarCarpeta } from './utils/borrado-seguro.js';
import { esCarpetaTransmedia, esTransmediaFuerte, ingestarTransmedia, ingestarSoftware, ingestarIntacta, ingestarLibroConMaterial } from './utils/transmedia.js';
import { esCarpetaAudiolibro, ingestarAudiolibro, analizarAudiolibro } from './utils/audiolibro.js';
import { destinoDeCarpetaAudio, contieneAudiosDeDocumento, adjuntarAudio } from './utils/audio-de-documento.js'; // el audio de un número/libro va a SU ficha
import { esColeccionAudiolibros, ingestarColeccionAudiolibros } from './utils/coleccion-audiolibros.js';
import { esAudio } from './utils/lector-audio.js';
import { esDocumentoLeible } from './utils/criba-material.js';   // fuente ÚNICA de «qué es un documento» // FUENTE ÚNICA de extensiones de audio (ampliada: Audible .aax/.aa, etc.)
import { leerOPF, opfEsSignificativo } from './utils/lector-opf.js';   // .opf suelto (Calibre): metadatos + portada referenciada
import { leerGuia, escribirGuia, aplicarPerfilAContexto, guiaEsSignificativa, guiaConEstructura, perfilHeredado, NOMBRE_GUIA } from './utils/guia-ingesta.js';
import { prepararCarpeta, carpetaReservada } from './utils/inspeccion-auto.js';   // inspección con IA de las carpetas complejas (de serie)
import { tituloDeNombre } from './utils/afinar-guias.js';
import { AVISO_NO_CATALOGABLE, examinarCatalogable, escribirAvisoNoCatalogable } from './utils/no-catalogable.js';
import { examinarPortadaSinLibro, libroEnCarpetaSuperior, apartarPortadaSinLibro } from './utils/portada-sin-libro.js';
import { detectarLibroDesglosado, detectarDesglosePuro, esLibroPorCapitulos, pareceLibroPorCapitulos, libroEnteroEntrePartes, planCosido, sinCopiasParalelas, partesDeDesglose, sonTomosDeObra } from './utils/libro-desglosado.js';
import { partesContenidasEnLibro } from './utils/partes-contenidas.js';
import { convertirAPdf, hayLibreOffice, EXT_CONVERTIBLES } from './utils/convertir-a-pdf.js'; // libro + su desglose
import { unirPdfsReparando, paginasPdf } from './utils/qpdf.js'; // cose los capítulos de un desglose puro en un solo PDF
import { esLibroHtml } from './utils/libro-html.js'; // un libro en HTML sin guía → «intacta» (ficha de libro)
import { planEscaneo, materializarEscaneo } from './utils/escaneo-a-pdf.js'; // carpeta de páginas escaneadas → PDF
import { empaquetarImagenes, planEmpaquetado } from './utils/empaquetar-imagenes.js';
import { conectarDB, esFalloDeConexionMongo } from './database.js';
import { enviarACuarentena, enviarAReintentos, enviarAIlegibles, enviarADrm } from './gestor-fallos.js';
import { ejecutarMantenimiento, modoIAConformador, fijarModoIAConformador, MODOS_IA_CONFORMADOR, proximaEsperaIAConformador } from './mantenimiento/conformador.js';
import { rellenarDescripcionesFaltantes } from './mantenimiento/backfill-descripciones.js';
import { ejecutarCampanasDebidas, ejecutarCampana, leerAjustesCampanas, etiquetaCampana, campanaEnCurso, existeCampana, campanasEncendidas, registrarEsperaSinIA } from './mantenimiento/campanas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const resolver = (p, def) => {
    const v = p || def;
    return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
};

export const INBOX = resolver(process.env.PATH_INBOX, 'Inbox');
const PAUSA_MS = Number(process.env.PAUSA_INGESTA_MS || 1500);   // ritmo entre recursos (no saturar APIs)
const REPOSO_MS = Number(process.env.REPOSO_INBOX_MS || 2500);   // espera tras el último cambio antes de procesar
const ESTABILIDAD_MS    = Number(process.env.VIGILANTE_ESTABILIDAD_MS || 1500); // ventana para confirmar que un archivo terminó de escribirse
// Ventana de estabilidad de una CARPETA-drop entera: una carpeta grande (un transmedia de miles de ficheros /
// GB) tarda MINUTOS en copiarse y su copia tiene PAUSAS (red/SMB, creación de subcarpetas). No se procesa
// hasta que su HUELLA (nº de ficheros + bytes) no cambia durante esta ventana — generosa a propósito para no
// confundir una pausa con el fin de la copia. Bájala/súbela con VIGILANTE_CARPETA_ESTABLE_MS (ms). Aunque se
// disparara antes de tiempo, la ingesta lo detecta (la copia al CDU no cuadra) y CONSERVA el origen.
const CARPETA_ESTABLE_MS = Number(process.env.VIGILANTE_CARPETA_ESTABLE_MS || 45000);
const HUERFANO_TIMEOUT_MS = Number(process.env.INBOX_HUERFANO_MS || 600000);  // 10 min a 0 bytes → fantasma
const EXT_VALIDAS = ['.epub', '.pdf', '.jpg', '.jpeg', '.png', '.webp', '.heic', '.mobi', '.azw', '.azw3', '.cbr', '.cbz', '.cb7', '.djvu', '.djv', '.chm', '.docx', '.doc', '.zip', '.rar', '.7z', '.iso'];
// Ubicación por defecto para libros/revistas físicos llegados por Inbox (sin POST que la fije).
const UBICACION_INBOX = { ambito: 'Sin asignar', estanteria: 'Sin asignar (Inbox)' };

// Mantenimiento (Conformador): proceso durmiente que, tras un periodo de inactividad del Inbox,
// repasa la base de datos y conforma los documentos (portadas, nombres, sidecars...). Cede
// siempre a la ingesta.
//
// Modos (cambiables en caliente: interruptor del panel o POST /api/mantenimiento/modo):
//   'diferido'     — AUTOMÁTICO: una pasada tras MANTENIMIENTO_REPOSO_MS de inactividad del Inbox
//   'apagado'      — MANUAL: no corre solo; solo cuando se lanza a mano
//   'apagado-hasta'— apagado hasta conformadorApagadoHasta (ms epoch), luego vuelve a 'diferido'
//
// El MODO y la PASADA MANUAL son cosas independientes: la pasada manual (POST /api/mantenimiento) corre
// aunque el modo sea 'apagado', y se detiene con POST /api/mantenimiento/detener — que NO toca el modo.
// El modo se PERSISTE en Mongo (ajustes/_id:'conformador'); el .env (MANTENIMIENTO_ACTIVO=1 → 'diferido')
// solo da el valor inicial mientras nadie lo haya cambiado desde el panel.
const MANTENIMIENTO_REPOSO_MS = Number(process.env.MANTENIMIENTO_REPOSO_MS || 300000); // 5 min de Inbox inactivo

let temporizador = null;
let procesando = false;              // lock compartido: ingesta Y mantenimiento (nunca solapan)
let actividadActual = null;          // etiqueta legible de QUÉ tiene el lock (para el panel y el «ocupado»)
let mantManualEnCurso = false;       // bucle de mantenimiento manual en marcha (rondas paginadas)
// Arranca PAUSADO por defecto: observa el Inbox pero NO cataloga hasta activarlo desde el Panel de
// Control. VIGILANTE_AUTOSTART=1 lo arranca ya activo (comportamiento anterior).
let vigilanteActivo = process.env.VIGILANTE_AUTOSTART === '1'; // pausa/reanuda el procesado del Inbox (panel)
// ruta → timestamp (ms) de la primera vez que se vio el archivo con 0 bytes.
// Si supera HUERFANO_TIMEOUT_MS el archivo se trata como transferencia fallida y va a Cuarentena.
const huerfanosVistos = new Map();
let ultimaActividad = Date.now();    // último momento con actividad de ingesta
let fondoPrimero = 'mantenimiento';  // a quién le toca primero el reposo: el Conformador o las campañas (se turnan)
let ultimaRevisionMant = 0;          // última pasada de mantenimiento
// Lo que se sabe del trabajo del Conformador sin volver a contar (encargo 20, U-6): el último recuento de pendientes y
// cuándo se hizo, y lo hecho en la pasada manual en curso (o la última).
let pendientesConformador = null;    // { valor, en_espera_ia, fecha }
let pasadaManual = null;             // { inicio, fin, rondas, revisados, cambios, motivo_fin }
let despertarConformadorEn = null;   // dormido porque lo que queda espera IA: cuándo volver a mirar
// Carpetas-buzón de primer nivel que se DISUELVEN (se eliminan) cuando quedan vacías: obras
// multivolumen (finitas, se vacían al catalogar el último tomo), carpetas de UN solo documento y
// carpetas de imágenes (libro escaneado). NO se añaden las COLECCIONES (2+ documentos distintos),
// que persisten como buzón al que se siguen añadiendo números.
const dropsADisolver = new Set();

// --- Estado del Conformador ---
// Por defecto NO corre solo al quedar el Inbox inactivo: se dispara A MANO. El modo 'diferido' (auto al
// reposo) es OPT-IN: MANTENIMIENTO_ACTIVO=1, o el interruptor del panel (que se persiste y manda desde entonces).
let modoConformador = (process.env.MANTENIMIENTO_ACTIVO === '1') ? 'diferido' : 'apagado';
let conformadorApagadoHasta = null;  // ms epoch; solo para modo 'apagado-hasta'
let conformadorDormido = false;      // true cuando la cola está vacía; evita polls innecesarios a Mongo
let pararMantManual = false;         // señal de STOP del bucle de mantenimiento manual (detenerMantenimientoManual)

const esValida = (f) => EXT_VALIDAS.includes(path.extname(f).toLowerCase());

// Portada pre-extraída opcional: junto al documento (Book.jpg), o en una subcarpeta "covers"/
// "Covers" (la del drop o la del propio documento). Se ofrece como CANDIDATA a resolverPortada
// (compite por tamaño con la embebida/remota/rasterizada).
const EXT_PORTADA = ['.jpg', '.jpeg', '.png', '.webp'];

// Entradas que NO cuentan como contenido real (metadatos de Synology, ocultos).
const soloMetadatos = (n) => n.startsWith('@') || n.startsWith('#') || n.startsWith('.');
// (El antiguo `soloBasura` —basura = metadatos O extensión no válida— se retiró: evaluado sobre el primer
// nivel tomaba el NOMBRE de una subcarpeta por basura y podía borrar subcarpetas con documentos. Ahora la
// decisión de retirar una carpeta la toma `tieneContenidoCatalogable` (recursivo) + Papelera, nunca fs.rm.)

// CONTENIDO CONSERVABLE: material que el catalogador NO puede procesar todavía pero que NO debe borrarse
// (audio → audiolibros, aún sin tratamiento). El recolector de basura lo RESPETA y su carpeta se marca con
// un testigo .noborrar. (Ampliable a otros formatos cuando toque.)
const esConservable = (n) => esAudio(n); // `esAudio` importado de lector-audio.js (fuente única, ampliada)

// TESTIGO .noborrar: fichero que el usuario/vigilante deposita en la carpeta de PRIMER NIVEL de un drop con
// material no procesable (DRM, audio, formato desconocido) para que el recolector de basura NO la borre.
const TESTIGO = '.noborrar';
const tieneTestigo = (carpeta) => fs.access(path.join(carpeta, TESTIGO)).then(() => true).catch(() => false);
async function depositarTestigo(carpeta, motivo) {
    if (!carpeta || await tieneTestigo(carpeta)) return false;
    const txt = `Esta carpeta contiene material que el catalogador NO puede procesar todavía (${motivo}).\n`
        + `Se DEJA intacta a propósito; el recolector de basura la respeta por la presencia de este fichero.\n`
        + `Bórralo si quieres que se vuelva a intentar / se pueda limpiar.\n`;
    await fs.writeFile(path.join(carpeta, TESTIGO), txt, 'utf8').catch(() => {});
    return true;
}
// Retira el testigo .noborrar de una carpeta si se puso por un DRM (los DRM ya no se quedan en el Inbox: van a
// Cuarentena/drm). Con el testigo, la carpeta vacía se conservaría para siempre. Uno puesto por otro motivo se respeta.
async function retirarTestigoDrm(carpeta) {
    const t = path.join(carpeta, TESTIGO);
    const txt = await fs.readFile(t, 'utf8').catch(() => '');
    if (/\bDRM\b/.test(txt)) await fs.rm(t, { force: true }).catch(() => {});
}

// ¿La carpeta (o alguna subcarpeta) contiene material conservable? (recursivo, con tope de profundidad).
async function carpetaConservable(dir, nivel = 8) {
    if (nivel < 0) return false;
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entradas) {
        if (e.isFile() && esConservable(e.name)) return true;
        if (e.isDirectory() && !soloMetadatos(e.name) && await carpetaConservable(path.join(dir, e.name), nivel - 1)) return true;
    }
    return false;
}
// Ficheros omitidos (DRM/formato) YA vistos, para no reintentar leerlos en cada escaneo (se dejan en el
// Inbox pero no se reprocesan). En memoria (por sesión); el testigo .noborrar persiste en disco.
const _omitidos = new Set();

/** Subcarpeta "covers"/"Covers" (insensible a mayúsculas) dentro de 'carpeta', o null. */
async function subcarpetaCovers(carpeta) {
    try {
        const entradas = await fs.readdir(carpeta, { withFileTypes: true });
        const c = entradas.find(e => e.isDirectory() && /^covers$/i.test(e.name));
        return c ? path.join(carpeta, c.name) : null;
    } catch { return null; }
}

/** Directorios donde puede vivir la portada de un documento: subiendo desde su carpeta hasta la
 *  raíz del drop, en cada nivel el propio dir y su subcarpeta Covers/ (insensible a mayúsculas). */
async function dirsCandidatosPortada(carpetaTop, ficheroRuta) {
    const topAbs = path.resolve(carpetaTop);
    const dirs = [];
    let d = path.dirname(ficheroRuta);
    for (let i = 0; i < 12; i++) {
        dirs.push(d);
        const cov = await subcarpetaCovers(d);
        if (cov) dirs.push(cov);
        if (path.resolve(d) === topAbs) break;
        const padre = path.dirname(d);
        if (padre === d) break; // raíz del sistema de ficheros
        d = padre;
    }
    return dirs;
}

const existeRuta = (p) => fs.access(p).then(() => true).catch(() => false);

// Nombres GENÉRICOS de cubierta: el escaneador suele dejar la portada aparte SIN repetir el título del libro.
const NOMBRE_PORTADA_GENERICA = /^(cover|portada|cubierta|frontcover|front[-_ ]?cover)$/i;

/**
 * Cubierta de nombre GENÉRICO (cover.jpg/portada.jpg/cubierta.jpg…) en `dir`, SOLO si esa carpeta contiene como
 * mucho UN documento (con varios, una cubierta genérica sería ambigua entre ellos → no se toca). Devuelve la
 * ruta o null. Es lo que pidió el usuario: «una carpeta con el documento y un cover.jpg → úsalo de portada».
 */
async function portadaGenericaEn(dir) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return null; }
    if (ents.filter((e) => e.isFile() && esDocumentoLeible(e.name)).length > 1) return null;
    const gen = ents.find((e) => e.isFile()
        && EXT_PORTADA.includes(path.extname(e.name).toLowerCase())
        && NOMBRE_PORTADA_GENERICA.test(path.basename(e.name, path.extname(e.name))));
    return gen ? path.join(dir, gen.name) : null;
}

/** El .opf hermano del documento: 1) mismo nombre; 2) el ÚNICO .opf de una carpeta con ≤1 documento. null si no. */
async function buscarOpfHermano(ficheroRuta) {
    const dir = path.dirname(ficheroRuta);
    const mismo = path.join(dir, path.basename(ficheroRuta, path.extname(ficheroRuta)) + '.opf');
    if (await existeRuta(mismo)) return mismo;
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return null; }
    const opfs = ents.filter((e) => e.isFile() && /\.opf$/i.test(e.name));
    const docs = ents.filter((e) => e.isFile() && esDocumentoLeible(e.name));
    return (opfs.length === 1 && docs.length <= 1) ? path.join(dir, opfs[0].name) : null;
}

async function buscarPortadaPreextraida(carpetaTop, ficheroRuta) {
    if (!carpetaTop) return null;
    const base = path.basename(ficheroRuta, path.extname(ficheroRuta));
    for (const dir of await dirsCandidatosPortada(carpetaTop, ficheroRuta)) {
        for (const ext of EXT_PORTADA) {
            const p = path.join(dir, base + ext);
            if (await existeRuta(p)) return p; // gana la más cercana, por nombre (más precisa)
        }
    }
    // Fallback: cubierta de NOMBRE GENÉRICO (cover.jpg/portada.jpg) en la carpeta del documento o su Covers/.
    for (const dir of await dirsCandidatosPortada(carpetaTop, ficheroRuta)) {
        const gen = await portadaGenericaEn(dir);
        if (gen) return gen;
    }
    return null;
}

/** Rutas de TODAS las portadas candidatas EXISTENTES de un documento + su .opf (para reciclarlas tras
 *  catalogarlo — si no, un cover.jpg suelto quedaría en el Inbox y se re-catalogaría como un libro-imagen). */
async function rutasPortadasCandidatas(carpetaTop, ficheroRuta) {
    if (!carpetaTop) return [];
    const out = [];
    const base = path.basename(ficheroRuta, path.extname(ficheroRuta));
    for (const dir of await dirsCandidatosPortada(carpetaTop, ficheroRuta)) {
        for (const ext of EXT_PORTADA) {
            const p = path.join(dir, base + ext);
            if (await existeRuta(p)) out.push(p);
        }
        const gen = await portadaGenericaEn(dir);
        if (gen) out.push(gen);
    }
    const opf = await buscarOpfHermano(ficheroRuta);   // el .opf ya consumido: a la Papelera con las portadas
    if (opf) out.push(opf);
    return [...new Set(out)];
}

/** Poda (bottom-up) las SUBcarpetas de 'top' que quedaron vacías o solo con basura. No toca 'top' aquí; la
 *  retirada de la carpeta de primer nivel (cuando ya no queda nada que catalogar) la hace podarVaciosInbox. */
async function podarSubcarpetasVacias(top) {
    let entradas;
    try { entradas = await fs.readdir(top, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        if (!e.isDirectory() || soloMetadatos(e.name)) continue;
        const sub = path.join(top, e.name);
        await podarSubcarpetasVacias(sub); // primero las anidadas
        let restantes; try { restantes = await fs.readdir(sub); } catch { continue; }
        // Solo borrar si NO queda material CONSERVABLE (audio…) ni testigo .noborrar Y no hay NINGÚN documento/
        // imagen a cualquier profundidad. Antes se miraba solo el primer nivel (`restantes.every(soloBasura)`) y
        // el NOMBRE de una subcarpeta contaba como basura → podía borrar una subcarpeta intermedia cuyos hijos
        // eran subcarpetas LLENAS de documentos sin procesar.
        if (!restantes.includes(TESTIGO) && !(await carpetaConservable(sub)) && !(await tieneContenidoCatalogable(sub)))
            await retirarCarpeta(sub, 'subcarpeta-vacia'); // vacía/metadatos → fs.rm; cualquier fichero real → Papelera
    }
}

/**
 * Tras una pasada: poda subcarpetas vacías y, si la carpeta de PRIMER NIVEL ya no tiene NADA que catalogar,
 * la RETIRA del Inbox. NUEVA DIRECTIVA: las carpetas-colección YA NO se conservan como buzón vacío — se
 * borran cuando quedan vacías, con solo basura evidente (metadatos, sidecars _guia.json/.txt/.url, thumbs.db)
 * o con subcarpetas a su vez vacías. Se conservan SOLO mientras quede un documento no trivial (o material
 * conservable / testigo .noborrar). Para RE-añadir a una colección basta re-soltar una carpeta con su nombre
 * (listarUnidades la re-liga por coleccionExiste).
 */
async function podarVaciosInbox() {
    let entradas;
    try { entradas = await fs.readdir(INBOX, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        if (!e.isDirectory() || ignorarEntrada(e.name)) continue;
        const top = path.join(INBOX, e.name);
        if (await tieneTestigo(top)) continue;          // protegida por .noborrar: no se toca
        await podarSubcarpetasVacias(top);              // primero las subcarpetas vacías (más adentro)
        if (await nadaQueCatalogar(top)) {              // ya no queda nada catalogable → retirar la carpeta top
            // Retirada SEGURA (borrado-seguro): si por lo que sea aún hay contenido real o pesa > 10 MB, va a la
            // PAPELERA; solo si está vacía/metadatos se hace fs.rm. Si el reciclado falla, se CONSERVA (nunca
            // fs.rm a ciegas: es justo lo que se eliminó como riesgo).
            const r = await retirarCarpeta(top, 'inbox-sin-nada-que-catalogar');
            if (r === 'reciclada') console.log(`  ♻️  «${e.name}»: sin nada que catalogar → Papelera.`);
            else if (r === 'borrada-vacia') console.log(`  🗑️  «${e.name}»: vacía → retirada del Inbox.`);
        }
    }
    await limpiarGuiaRaiz();
}

/**
 * Limpia el `_guia.json` de la RAÍZ del Inbox. Las guías de las subcarpetas se van con su carpeta al podarla,
 * pero la raíz NO se poda nunca (es el Inbox), así que su guía se quedaba para siempre — y con acciones por
 * fichero que apuntaban a ficheros YA catalogados/retirados: sidecar obsoleto contaminando un Inbox vacío.
 * Se retiran las entradas de `archivos` cuyo fichero ya no está y, si la guía se queda sin nada que guiar, se
 * borra. Si aún guía algo (una acción pendiente, un perfil), se conserva.
 */
async function limpiarGuiaRaiz() {
    const guia = await leerGuia(INBOX);
    if (!guia) return;
    let cambia = false;
    for (const nombre of Object.keys(guia.archivos || {})) {
        if (!(await rutaExiste(path.join(INBOX, nombre)))) { delete guia.archivos[nombre]; cambia = true; }
    }
    if (!guiaEsSignificativa(guia)) {
        await fs.rm(path.join(INBOX, NOMBRE_GUIA), { force: true }).catch(() => {});
        console.log(`  🧹 Inbox: «${NOMBRE_GUIA}» retirado (ya no guiaba nada).`);
        return;
    }
    if (cambia) await escribirGuia(INBOX, guia).catch(() => {});
}

/**
 * Deposita el testigo .noborrar en las carpetas de PRIMER NIVEL del Inbox que contienen material no
 * procesable (audio, y lo que quede de un fichero OMITIDO por DRM/formato), para que el recolector de basura
 * NO las borre y quede constancia visible de que se dejan a propósito. No toca la RAÍZ del Inbox.
 */
async function protegerConservables() {
    let entradas;
    try { entradas = await fs.readdir(INBOX, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        if (!e.isDirectory() || ignorarEntrada(e.name)) continue;
        const top = path.join(INBOX, e.name);
        if (await tieneTestigo(top)) continue;
        if (await carpetaConservable(top)) {
            await depositarTestigo(top, 'audio u otro formato sin tratamiento');
            console.log(`  🛡️  «${e.name}»: material no procesable (audio/…) → protegida con ${TESTIGO} (no se borra).`);
        }
    }
}

/**
 * Disuelve (elimina) las carpetas-buzón de primer nivel marcadas en dropsADisolver que ya están
 * vacías: obras multivolumen completas, drops de UN solo documento y libros escaneados. A diferencia
 * de una colección —buzón que persiste para añadir números—, estas son finitas y su carpeta se retira
 * al vaciarse. Solo se borra si no queda ningún documento (solo metadatos de Synology @eaDir, etc.).
 */
// ¿Queda algún CONTENIDO catalogable (documento o imagen) a CUALQUIER profundidad? La comprobación de primer
// nivel (`restantes.every(soloBasura)`) tomaba el NOMBRE de una subcarpeta por «basura» (no tiene extensión
// válida) → podía disolver una carpeta que aún tenía subcarpetas LLENAS de documentos sin procesar. Esta mira
// recursivamente: si hay un solo documento/imagen dentro, la carpeta NO se toca (regla maestra del usuario).
// Comprimidos de CUALQUIER tipo (incluidos los compuestos .tar.gz y los no soportados .gz/.bz2/.xz): NUNCA son
// basura (regla del usuario). Cuentan como contenido → una carpeta que los tenga NO se retira (se deja para la
// próxima pasada, donde expandirComprimidos los abrirá o quedarán a la vista).
const RE_COMPRIMIDO = /(\.(zip|rar|7z|iso|tar|tgz|tbz|tbz2|txz|gz|bz2|xz|cab|arj|lzh|lha|ace|zipx))$|(\.tar\.(gz|bz2|xz))$/i;
async function tieneContenidoCatalogable(dir, nivel = 12) {
    if (nivel < 0) return true; // ante la duda (demasiado hondo), NO borrar
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of ents) {
        if (soloMetadatos(e.name)) continue;
        if (e.isFile()) { if (esValida(e.name) || esImagen(e.name) || RE_COMPRIMIDO.test(e.name)) return true; }
        else if (e.isDirectory() && await tieneContenidoCatalogable(path.join(dir, e.name), nivel - 1)) return true;
    }
    return false;
}

async function disolverDropsVacios() {
    for (const carpeta of [...dropsADisolver]) {
        let existe = true;
        try { await fs.readdir(carpeta); } catch { existe = false; }
        if (!existe) { dropsADisolver.delete(carpeta); continue; } // ya no existe
        // No disolver si queda material CONSERVABLE (audio…) o hay un testigo .noborrar (se deja intacta).
        if (await carpetaConservable(carpeta)) { dropsADisolver.delete(carpeta); continue; }
        // REGLA MAESTRA: si queda CUALQUIER documento/imagen/comprimido a cualquier profundidad → NO se toca; se
        // deja para la próxima pasada (cuando ya se hayan catalogado sus documentos). Esto evita el borrado de
        // subcarpetas con documentos pendientes que causó la pérdida de «Alexandrina.2.Ancient Greece».
        if (await tieneContenidoCatalogable(carpeta)) continue;
        // Retirada SEGURA: contenido real o > 10 MB → Papelera; solo vacío/metadatos → fs.rm (borrado-seguro).
        const r = await retirarCarpeta(carpeta, 'drop-disuelto');
        if (r !== 'conservada') dropsADisolver.delete(carpeta);
        if (r === 'reciclada') console.log(`  ♻️  «${path.basename(carpeta)}» → Papelera (retirada del Inbox).`);
        else if (r === 'borrada-vacia') console.log(`  🗑️  «${path.basename(carpeta)}» vacía → retirada del Inbox.`);
    }
}

/**
 * Documentos bibliográficos de un drop: TODOS los de la carpeta y sus subcarpetas a cualquier
 * profundidad, excluyendo cualquier carpeta "covers"/"Covers". Así, sea cual sea la estructura
 * interna, todos los documentos pertenecen a la colección = nombre de la carpeta del DROP:
 *   60 Revistas/ { Magazines/*.pdf, Covers/*.jpg }              → colección "60 Revistas"
 *   Mathematical Books Collection/ 20 Math books/ *.pdf         → se FUSIONA en "Mathematical…"
 * (cap de 8 niveles por seguridad; los symlinks no se siguen).
 */
// `sinContenedores`: sin los .zip/.rar/.7z/.iso. Es lo que hay que usar cuando los documentos van a ser UNIDADES
// (L-11, encargo 12 de BiblioLud, 30-dic): un comprimido lo trata SOLO expandirComprimidos —abrir, guardarlo intacto
// u omitirlo—, y si su carpeta iba en bloque se catalogaba CRUDO como un documento más de la colección, también el
// marcado «omitir» o el que esperaba la decisión. Para decidir si una carpeta está vacía SÍ cuentan (nadaQueCatalogar:
// una carpeta con un zip nunca se retira).
async function recopilarDocumentos(dir, nivel = 8, { sinContenedores = false } = {}) {
    const out = [];
    if (nivel < 0) return out;
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entradas) {
        if (ignorarEntrada(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isFile()) {
            if (esValida(e.name) && !esImagen(e.name) && !(sinContenedores && esContenedor(e.name))) out.push(p);
        } else if (e.isDirectory() && !/^covers$/i.test(e.name)) {
            out.push(...await recopilarDocumentos(p, nivel - 1, { sinContenedores }));
        }
    }
    return out;
}

// ¿Queda alguna IMAGEN catalogable (recursivo)? Un libro escaneado es una carpeta de imágenes: no se retira
// mientras tenga imágenes sin procesar. (covers/ se ignora: son portadas, no contenido.)
async function tieneImagenes(dir, nivel = 8) {
    if (nivel < 0) return false;
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entradas) {
        if (ignorarEntrada(e.name)) continue;
        if (e.isFile() && esImagen(e.name)) return true;
        if (e.isDirectory() && !/^covers$/i.test(e.name) && await tieneImagenes(path.join(dir, e.name), nivel - 1)) return true;
    }
    return false;
}

// NUEVA DIRECTIVA de limpieza: ¿la carpeta ya NO tiene NADA que catalogar (recursivo)? Es decir, ni un
// documento no trivial, ni imágenes, ni material conservable (audio). Solo queda BASURA (metadatos de
// Synology, ocultos, sidecars como _guia.json/.txt/.url, thumbs.db) y/o subcarpetas vacías. Antes las
// COLECCIONES se conservaban como buzón vacío; ahora se retiran en cuanto no queda nada que catalogar.
// (Comprobación RECURSIVA y por contenido —no por nombre— para nunca borrar una carpeta con documentos dentro.)
async function nadaQueCatalogar(dir) {
    if (await carpetaConservable(dir)) return false;            // audio u otro conservable
    if ((await recopilarDocumentos(dir)).length) return false; // documentos no triviales pendientes
    if (await tieneImagenes(dir)) return false;                // libro escaneado pendiente
    return true;
}

// Entradas a ignorar SIEMPRE en el Inbox: ocultos y carpetas de sistema de Synology
// (@eaDir con miniaturas/metadatos, @tmp, #recycle). Sin esto, @eaDir hace creer que el Inbox
// tiene contenido (bloquea el mantenimiento) y hasta intentaría catalogar sus miniaturas.
const ignorarEntrada = (nombre) => nombre.startsWith('.') || nombre.startsWith('@') || nombre.startsWith('#');

/** ¿Hay alguna unidad real de trabajo en el Inbox ahora mismo? (Misma lógica que listarUnidades.) */
async function inboxTieneArchivos() {
    return (await listarUnidades()).length > 0;
}

/** El mantenimiento solo CEDE el turno a la ingesta si el vigilante está ACTIVO. Si está PAUSADO, los
 *  ficheros del Inbox no se van a catalogar, así que el mantenimiento puede correr aunque los haya
 *  (ese es justo el caso de uso: pausar el vigilante para conformar el catálogo con el Inbox lleno). */
async function debeCederAIngesta() {
    return vigilanteActivo && await inboxTieneArchivos();
}

/**
 * Analiza el estado de escritura de una unidad del Inbox.
 *
 * Devuelve:
 *   'estable'    — tamaño > 0 y sin cambios: lista para procesar.
 *   'escribiendo'— tamaño 0 o aún cambiando: esperar el siguiente escaneo.
 *   'fantasma'   — lleva ≥ HUERFANO_TIMEOUT_MS con 0 bytes: transferencia fallida.
 *                  El llamante debe enviarla a Cuarentena y limpiar el Inbox.
 */
async function verificarEstabilidad(rutas) {
    const medir = () => Promise.all(rutas.map(r => fs.stat(r).then(s => s.size).catch(() => -1)));
    const a = await medir();

    if (a.some(s => s <= 0)) {
        // Registrar la primera vez que se ve el archivo a 0 bytes.
        const ahora = Date.now();
        for (const r of rutas) {
            if (!huerfanosVistos.has(r)) huerfanosVistos.set(r, ahora);
        }
        const primerVisto = Math.min(...rutas.map(r => huerfanosVistos.get(r) ?? ahora));
        if (ahora - primerVisto >= HUERFANO_TIMEOUT_MS) return 'fantasma';
        return 'escribiendo';
    }

    // Tamaño > 0: ya no es huérfano (la transferencia arrancó bien).
    for (const r of rutas) huerfanosVistos.delete(r);

    // Segunda medida para confirmar que el tamaño no está cambiando.
    await new Promise(res => setTimeout(res, ESTABILIDAD_MS));
    const b = await medir();
    return a.every((s, i) => s === b[i] && s > 0) ? 'estable' : 'escribiendo';
}

// ── Estabilidad de una CARPETA-drop completa (para drops grandes que tardan minutos) ────────────────────
// Firma anterior de cada carpeta del Inbox: `dir → { firma:'nFicheros:bytes', desde:epoch }`. Se compara
// entre escaneos para saber si la carpeta SIGUE creciendo (copiándose) o ya está QUIETA.
const huellaCarpetas = new Map();
// Carpetas ya detectadas como TRANSMEDIA (detección PEGAJOSA): una vez que una carpeta tiene audio, se trata
// SIEMPRE como transmedia aunque un escaneo posterior (copia a medias) no vea el audio todavía — así nunca
// cae por error a la vía normal (que fragmentaría el árbol). Se olvida cuando la carpeta desaparece del Inbox.
const transmediaVistas = new Set();
// Carpetas ya detectadas como AUDIOLIBRO puro (misma detección PEGAJOSA que transmedia): audio suelto sin
// estructura → 1 documento naturaleza:'audiolibro' (playlist + carrusel), no una colección.
const audiolibroVistas = new Set();
// Carpetas ya detectadas como COLECCIÓN de audiolibros (pegajoso): varios audiolibros → una colección con
// un doc por libro (+ PDFs/vídeos miembros). Se comprueba tras transmedia-fuerte y antes del audiolibro suelto.
const colAudioVistas = new Set();
// Carpetas de audio que esperan a que se catalogue su documento hermano (se anuncia una vez).
const audiosEsperandoDoc = new Set();
// Carpetas que dieron un resultado DEFINITIVO de duplicado (transmedia «ya existe la colección», audiolibro
// «ya catalogado»): se DEJAN de reintentar para no entrar en bucle (se reprocesarían en cada escaneo). El
// origen se conserva en el Inbox (con .noborrar); el usuario decide qué hacer. Se olvida al desaparecer.
const omitidasDefinitivas = new Set();
// Carpetas-unidad que fallaron SIN ser definitivas (copia no íntegra, nada detectado, error inesperado…): se
// APLAZAN `VIGILANTE_REINTENTO_FALLO_MIN` en vez de reintentarse en cada escaneo (cada 10 s el log se llenaba
// con el mismo «✗ … se CONSERVA el origen», 5-dic). ruta → instante (ms) a partir del cual se puede reintentar.
// En memoria: un reinicio lo olvida, y eso es una forma razonable de «reintentar ya».
const carpetasAplazadas = new Map();
function aplazarCarpeta(ruta, motivo) {
    const min = Number(process.env.VIGILANTE_REINTENTO_FALLO_MIN) || 360;
    const hasta = Date.now() + min * 60000;
    carpetasAplazadas.set(ruta, hasta);
    const hora = new Date(hasta).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    console.warn(`  ⏸️  ${path.basename(ruta)}: aplazada ${min} min (hasta las ${hora}) — ${motivo}. Reiniciar o mover la carpeta la reintenta antes.`);
}
function estaAplazada(ruta) {
    const hasta = carpetasAplazadas.get(ruta);
    if (!hasta) return false;
    if (Date.now() >= hasta) { carpetasAplazadas.delete(ruta); return false; }
    return true;
}
// Carpetas con acción OMITIR en su _guia.json (para no repetir el log en cada escaneo). Se olvida al desaparecer.
const omitidasGuia = new Set();
// Carpetas avisadas como NO CATALOGABLES (una vez por carpeta y arranque, no en cada escaneo).
const noCatalogablesAvisadas = new Set();
async function avisarNoCatalogable(ruta, contexto) {
    // En plan no se escribe ningún aviso (L-1: una guía «obra» sin documentos dejaba .NO_CATALOGABLE.txt al pedir
    // el informe del plan). El plan ya cuenta por qué se queda fuera.
    if (enModoPlan()) return;
    if (noCatalogablesAvisadas.has(ruta)) return;
    noCatalogablesAvisadas.add(ruta);
    const examen = await examinarCatalogable(ruta);
    const motivo = examen.motivo || contexto;
    console.warn(`  ✋ ${path.basename(ruta)}: NO CATALOGABLE — ${motivo} (${contexto}). Se queda en el Inbox; aviso en ${AVISO_NO_CATALOGABLE}.`);
    await escribirAvisoNoCatalogable(ruta, { ...examen, motivo }, { donde: 'se queda en el Inbox sin catalogar' });
}
// Escaneos de páginas que no se pudieron pasar a PDF (para avisar una vez, no en cada escaneo). Se olvida al reiniciar.
const escaneosFallidos = new Set();

/**
 * Huella de un árbol de carpeta: nº total de ficheros, bytes totales y el mtime MÁS RECIENTE. Recorre TODO
 * (pdf, mp3, covers, .txt…), no solo los documentos: así detecta que aún se están copiando audios o portadas.
 * Nunca lanza (ignora lo que desaparezca a media copia).
 */
async function huellaCarpeta(dir) {
    let nFicheros = 0, bytes = 0, maxMtime = 0;
    const pila = [dir];
    while (pila.length) {
        const actual = pila.pop();
        let entradas;
        try { entradas = await fs.readdir(actual, { withFileTypes: true }); } catch { continue; }
        for (const e of entradas) {
            if (ignorarEntrada(e.name)) continue;
            // El `_guia.json` es NUESTRO sidecar, no contenido que el usuario esté copiando. Contaba (empieza
            // por «_», no por «.», así que ignorarEntrada no lo salta) y su mtime era el más nuevo → al marcar
            // una acción en el Inspector la carpeta pasaba por «aún copiándose» durante toda la ventana de
            // estabilidad: el dry-run decía «copiándose» justo después de guardar la guía, y el vigilante
            // retrasaba el drop por haberlo guiado. Marcar una guía NO es copiar.
            if (e.name === NOMBRE_GUIA) continue;
            const p = path.join(actual, e.name);
            if (e.isDirectory()) { pila.push(p); continue; }
            try {
                const s = await fs.stat(p);
                nFicheros++;
                bytes += s.size;
                if (s.mtimeMs > maxMtime) maxMtime = s.mtimeMs;
            } catch { /* fichero desaparecido a media copia: se ignora */ }
        }
    }
    return { nFicheros, bytes, maxMtime };
}

/**
 * ¿La carpeta-drop TERMINÓ de copiarse? true si su huella (nº ficheros + bytes) lleva QUIETA al menos
 * CARPETA_ESTABLE_MS. Dos vías: (a) el fichero más nuevo ya es antiguo (nada se ha tocado en la ventana →
 * estable de inmediato, sin esperar otro escaneo); (b) la firma no cambia respecto al escaneo anterior
 * durante la ventana. Mientras la copia crece, la firma cambia y el reloj se reinicia → nunca se procesa a medias.
 */
export async function carpetaEstable(dir) {   // la usa también preproceso.js
    const { nFicheros, bytes, maxMtime } = await huellaCarpeta(dir);
    if (nFicheros === 0) return false; // vacía / aún sin ficheros escritos
    const firma = `${nFicheros}:${bytes}`;
    const ahora = Date.now();
    // (a) Ya asentada: nada se tocó en la ventana → estable sin esperar otro escaneo.
    if (ahora - maxMtime >= CARPETA_ESTABLE_MS) { huellaCarpetas.set(dir, { firma, desde: maxMtime }); return true; }
    // (b) Comparar con el escaneo anterior: si la firma cambió, sigue copiándose (reinicia el reloj).
    const previo = huellaCarpetas.get(dir);
    if (!previo || previo.firma !== firma) { huellaCarpetas.set(dir, { firma, desde: ahora }); return false; }
    return ahora - previo.desde >= CARPETA_ESTABLE_MS;
}

// Una carpeta de primer nivel SIN NINGÚN FICHERO visible —solo nuestras marcas (.inspeccion-ia.json, _guia.json…) o
// subcarpetas vacías— no se está copiando: es el CASCARÓN de un drop ya catalogado entero. carpetaEstable la daba por
// «aún copiándose» (nFicheros = 0) para siempre: «1. Prehistory», 18→22-dic, el mismo aviso cada 9 s. Para no
// confundirla con una copia que acaba de crear sus carpetas, todo su árbol (carpetas y marcas) debe llevar quieto
// CASCARON_QUIETO_MS. Con un testigo .noborrar en cualquier punto se respeta.
const CASCARON_QUIETO_MS = 10 * 60000;
async function esCascaronDeDrop(dir) {
    const quieto = Date.now() - CASCARON_QUIETO_MS;
    const pila = [dir];
    while (pila.length) {
        const actual = pila.pop();
        let st, entradas;
        try { st = await fs.stat(actual); entradas = await fs.readdir(actual, { withFileTypes: true }); } catch { return false; }
        if (st.mtimeMs > quieto) return false;
        for (const e of entradas) {
            const p = path.join(actual, e.name);
            if (e.isDirectory()) { if (!ignorarEntrada(e.name)) pila.push(p); continue; }
            if (e.name === TESTIGO) return false;
            if (!ignorarEntrada(e.name) && e.name !== NOMBRE_GUIA) return false;   // un fichero de verdad
            try { if ((await fs.stat(p)).mtimeMs > quieto) return false; } catch { /* desaparecido */ }
        }
    }
    return true;
}

/**
 * Construye las unidades de trabajo del Inbox:
 *   - cada subcarpeta se agrupa por su cuenta (imágenes juntas = un libro),
 *   - los archivos sueltos en la raíz: cada epub/pdf por su lado, todas las imágenes juntas.
 */
// ¿Existe ya una colección con ese NOMBRE? (case- y acento-insensible, igual que resolverCabecera).
// Permite tratar como colección una carpeta que coincide con una colección existente AUNQUE quede 1 solo
// documento dentro (p. ej. AÑADIR a una colección re-dropeando un libro en su carpeta). Best-effort.
async function coleccionExiste(nombre) {
    if (!nombre || !String(nombre).trim()) return false;
    try {
        const db = await conectarDB();
        const c = await db.collection('colecciones').findOne(
            { nombre: String(nombre).trim() },
            { collation: { locale: 'es', strength: 1 }, projection: { _id: 1 } });
        return !!c;
    } catch { return false; }
}

// ¿La carpeta `dir` tiene DESCENDIENTES con intención granular (una subcarpeta con guía significativa: acción
// ≠ normal, grupos, o un perfil con pistas)? Si es así, la carpeta NO debe ser tragada entera por la
// autodetección agresiva (colAudio/transmedia): se recurre en ella como un mini-Inbox. Recursivo y acotado.
async function tieneDescendientesGuiados(dir, nivel = 8) {
    if (nivel < 0) return false;
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entradas) {
        if (!e.isDirectory() || ignorarEntrada(e.name)) continue;
        const sub = path.join(dir, e.name);
        // Solo las guías con ESTRUCTURA (S-3): una que solo da pistas (idioma, materia…) no parte la madre.
        if (guiaConEstructura(await leerGuia(sub))) return true;
        if (await tieneDescendientesGuiados(sub, nivel - 1)) return true;
    }
    return false;
}

/**
 * ¿Hay, directamente en `dir`, algún LIBRO EN HTML? Decide si una carpeta sin documentos se recorre por dentro: un
 * libro HTML que se quedó atrás al catalogar los PDF de su carpeta no tiene otra forma de salir del Inbox.
 * Solo libros. Páginas web sueltas y .txt/.lit sin un documento principal NO se catalogan (regla del usuario, 14-nov:
 * una ficha de «material» que no cuelga de ningún libro es ruido; mejor que se queden donde están).
 */
async function tieneLibrosHtml(dir) {
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entradas) {
        if (e.isDirectory() && !ignorarEntrada(e.name) && await esLibroHtml(path.join(dir, e.name))) return true;
    }
    return false;
}

/** Cuenta, recursivamente, ficheros de AUDIO y de DOCUMENTO bajo `dir` (para decidir qué manda dentro). */
async function contarPorTipo(dir, nivel = 6) {
    let audio = 0, docs = 0;
    if (nivel < 0) return { audio, docs };
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return { audio, docs }; }
    for (const e of ents) {
        if (ignorarEntrada(e.name) || e.name === NOMBRE_GUIA) continue;
        if (e.isDirectory()) {
            const s = await contarPorTipo(path.join(dir, e.name), nivel - 1);
            audio += s.audio; docs += s.docs;
        } else if (esAudio(e.name)) audio++;
        else if (esDocumentoLeible(e.name) || esContenedor(e.name)) docs++;
    }
    return { audio, docs };
}

/**
 * ¿Carpeta MIXTA? Sus HIJOS son de dos naturalezas distintas: unos mandan audio y otros documentos.
 *
 * Sin esto, una descarga como «mammoth Books» (91 ebooks sueltos + UN audiolibro de 102 mp3) la reclamaba
 * entera `esColeccionAudiolibros` —que dispara si encuentra CUALQUIER colección anidada— y se procesaba con el
 * molde del audio: de ahí que «la mitad de los libros» no llegara al catálogo. La carpeta no es una colección
 * de audiolibros: es una BOLSA de cosas distintas.
 *
 * Se mira a nivel de HIJO, no de fichero, y eso es lo que preserva el caso legítimo: en una colección de
 * audiolibros de verdad (Campbell, Oxford) los PDF de guía viven DENTRO de cada libro-carpeta junto a su audio,
 * así que todos los hijos son «de audio» → NO es mixta y sigue yendo a colección. Aquí, en cambio, los ebooks
 * son hijos HERMANOS del audiolibro → mixta → se recorre como mini-Inbox y cada hijo se clasifica por su
 * cuenta. Cero intervención del usuario.
 */
async function esCarpetaMixta(dir) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    let hijosDoc = 0, hijosAudio = 0;
    for (const e of ents) {
        if (ignorarEntrada(e.name) || e.name === NOMBRE_GUIA) continue;
        if (!e.isDirectory()) {
            if (esAudio(e.name)) hijosAudio++;
            else if (esDocumentoLeible(e.name) || esContenedor(e.name)) hijosDoc++;
            continue;
        }
        const { audio, docs } = await contarPorTipo(path.join(dir, e.name));
        if (audio > docs) hijosAudio++;
        else if (docs > 0) hijosDoc++;
    }
    return hijosDoc >= 2 && hijosAudio >= 1;
}

async function listarUnidades() {
    const unidades = [];
    await clasificarDirectorio(INBOX, true, unidades);

    // Poda de las cachés por-carpeta: olvida las de PRIMER NIVEL que ya no están en el Inbox (procesadas/
    // retiradas), para que no crezcan sin fin. Una carpeta anidada (recurrida) no persiste su stickiness —
    // se re-evalúa en cada escaneo, lo cual es inocuo (la detección es determinista y, una vez catalogada,
    // desaparece del árbol).
    let dirs;
    try { dirs = (await fs.readdir(INBOX, { withFileTypes: true })).filter((e) => e.isDirectory()); } catch { dirs = []; }
    const dirsActuales = new Set(dirs.map((e) => path.join(INBOX, e.name)));
    for (const dir of huellaCarpetas.keys()) if (!dirsActuales.has(dir)) huellaCarpetas.delete(dir);
    for (const dir of transmediaVistas) if (!dirsActuales.has(dir)) transmediaVistas.delete(dir);
    for (const dir of audiolibroVistas) if (!dirsActuales.has(dir)) audiolibroVistas.delete(dir);
    for (const dir of colAudioVistas) if (!dirsActuales.has(dir)) colAudioVistas.delete(dir);
    // Estas tres guardan también carpetas ANIDADAS («College Books/Turbulent Skies»): compararlas con las del primer
    // nivel las olvidaba en cada escaneo, y el «no se reintenta» volvía a intentarse cada 10 s. Se olvida lo que ya
    // no existe en disco (se sacó del Inbox).
    for (const conjunto of [omitidasDefinitivas, omitidasGuia, noCatalogablesAvisadas, audiosEsperandoDoc]) {
        for (const dir of conjunto) if (!dirsActuales.has(dir) && !(await rutaExiste(dir))) conjunto.delete(dir);
    }
    for (const dir of carpetasAplazadas.keys()) if (!dirsActuales.has(dir) && !(await rutaExiste(dir))) carpetasAplazadas.delete(dir);

    // Unidades de CARPETA que ya fallaron sin remedio (libro + material sin libro, software duplicado…): la comprobación
    // de clasificarDirectorio solo mira el primer nivel, así que una anidada se volvía a intentar en cada escaneo.
    // Y los ficheros ya OMITIDOS en esta sesión (DRM, formato sin tratamiento): se quedan en el Inbox a propósito, pero
    // no son trabajo. Contarlos como unidades tenía al Vigilante girando sin fin —procesarUnidad los devolvía al
    // instante como «omitido», eso contaba como procesado y se volvía a listar— y, con el Inbox «con trabajo», el
    // mantenimiento cedía el turno para siempre (22-dic: dos .azw con DRM).
    return unidades.filter((u) => !(u.carpeta && (u.rutas || []).length === 1 && u.rutas[0] === u.carpeta
        && (omitidasDefinitivas.has(u.carpeta) || estaAplazada(u.carpeta))))
        .filter((u) => !((u.rutas || []).length && u.rutas.every((r) => _omitidos.has(r))));
}

// ══════════════════════════════ DRY-RUN: el PLAN, sin tocar nada ══════════════════════════════
/**
 * El PLAN quiere VER cosas que la ejecución debe saltarse (una carpeta pendiente de empaquetar: en ejecución
 * la resuelve el pre-paso antes de listar; en el plan hay que anunciarla). Es un interruptor, no una copia de
 * la lógica: la ruta de decisión sigue siendo UNA.
 */
// L-2 (encargo 12 de BiblioLud, 30-dic): era una variable del MÓDULO, así que mientras se calculaba un plan el
// vigilante, si en ese rato clasificaba de verdad, también se creía «en plan»: se saltaba la espera de la
// inspección con IA y de la reserva, no pasaba los escaneos a PDF y daba por unidad una carpeta «empaquetar» sin
// empaquetar. Ahora el modo va en el CONTEXTO asíncrono de la llamada: solo lo ve lo que cuelga de planificarInbox.
const contextoPlan = new AsyncLocalStorage();
const enModoPlan = () => contextoPlan.getStore()?.plan === true;

/** Marca una carpeta-buzón para disolverla al vaciarse. En plan no se marca nada: un plan no deja trabajo. */
function marcarParaDisolver(ruta) {
    if (!enModoPlan()) dropsADisolver.add(ruta);
}

// Portadas sin libro que esperan a que se catalogue su libro (que está más arriba): se avisa UNA vez por carpeta.
const portadasEsperando = new Set();

/**
 * Qué saldría de empaquetar esta carpeta. `planEmpaquetado` ES el dry-run del empaquetado: lo escribí para
 * esto — cuenta las láminas (incluidas las que viven DENTRO de comprimidos) y calcula los tomos por tamaño,
 * sin escribir ni un byte.
 */
async function describirEmpaquetado(u) {
    const nombre = path.basename(u.carpeta);
    const base = { ficheros: 0, carpeta: path.relative(INBOX, u.carpeta), tipo: 'empaquetar → cbz', titulo: nombre };
    // Primero PDF (preferencia del usuario): si todas las láminas caben en un PDF, el plan lo dice así.
    if (u.pdfPrimero) {
        const laminas = await listarLaminas(u.carpeta).catch(() => []);
        if (laminas.length && laminas.every((l) => RE_LAMINA_PDF.test(l))) {
            return {
                ...base, tipo: 'láminas → PDF', documentos: 1,
                efecto: `${laminas.length} láminas → «${nombre}.pdf» (1 documento, sus mismos bytes). Si el PDF no saliera, `
                    + 'se empaquetaría en .cbz. Los originales van a la Papelera TRAS verificar el PDF.',
            };
        }
    }
    try {
        const p = await planEmpaquetado(u.carpeta, { alcance: u.alcance });
        if (!p.tomos.length) return { ...base, documentos: 0, grave: true, motivo: 'sin láminas', efecto: 'no se han encontrado imágenes que empaquetar: la carpeta se quedaría como está. Revisa la acción.' };
        const paginas = p.tomos.reduce((s, t) => s + t.imagenes, 0);
        const mb = (p.tomos.reduce((s, t) => s + (t.bytes || 0), 0) / 1048576).toFixed(0);
        const deCompr = p.tomos.reduce((s, t) => s + (t.desdeComprimidos || 0), 0);
        return {
            ...base, documentos: p.tomos.length,
            efecto: `${paginas} láminas${deCompr ? ` (${deCompr} extraídas de comprimidos)` : ''} · ${mb} MB → `
                + `${p.tomos.length} cbz${p.multivolumen ? ' → obra multivolumen' : ' (1 documento)'}`
                + `: ${p.tomos.slice(0, 4).map((t) => `«${t.nombre}» ${t.imagenes} págs`).join(', ')}`
                + `${p.tomos.length > 4 ? `, … y ${p.tomos.length - 4} más` : ''}. Los originales van a la Papelera TRAS verificar el paquete.`,
        };
    } catch (e) {
        return { ...base, documentos: 0, grave: true, motivo: 'no se pudo planificar', efecto: `${e.message}. La carpeta se quedaría como está.` };
    }
}
/**
 * Qué HARÍA el vigilante con el Inbox tal y como está ahora, sin catalogar, mover ni borrar nada.
 *
 * LA DECISIÓN DE DISEÑO, y es la única que importa aquí: esto llama a `listarUnidades()`, la MISMA función que
 * decide de verdad. No hay un simulador aparte. Un simulador se desincronizaría del vigilante en la primera
 * semana y te enseñaría un plan que no es el que se va a ejecutar — que es exactamente la enfermedad (listas
 * paralelas que divergen) que llevamos días arreglando. Si el plan miente, es que el vigilante hace eso.
 *
 * Y LO QUE DE VERDAD RESPONDE: no solo qué se va a catalogar, sino **qué se va a quedar fuera y por qué**. Eso
 * es lo que no se puede averiguar mirando el resultado («muchos de esos libros fueron a la papelera sin
 * catalogarse… ¿por qué unos sí y otros no?»): lo que no sale, no sale, y no deja rastro que mirar.
 *
 * Es de SOLO LECTURA: no escribe en disco ni en Mongo. Sí ceba las cachés de detección pegajosa del vigilante
 * (transmediaVistas y compañía), que es lo que hace que el plan y la ejecución posterior COINCIDAN. La única
 * cola de acciones (`dropsADisolver`) se salva y se restaura: un plan no puede dejar trabajo pendiente.
 *
 * @returns {Promise<{unidades: object[], excluidos: object[], resumen: object}>}
 */
export async function planificarInbox() {
    // En su propio contexto: la clasificación real que corra a la vez (procesarCola) no se entera. Y no hay que
    // salvar ni restaurar `dropsADisolver` (al restaurarla se perdía lo que la ejecución real añadiera en ese rato):
    // en plan, marcarParaDisolver no añade nada.
    const unidades = await contextoPlan.run({ plan: true }, () => listarUnidades());

    const plan = [];
    // PRIMERO lo que pasa ANTES de clasificar: `procesarCola` corre `expandirComprimidos()` antes de listar
    // unidades, así que un contenedor pendiente SE VA A ABRIR y su contenido se clasificará después. El plan
    // tiene que decirlo: si no, enseña el árbol de AHORA y calla un paso que sí ocurre (y el usuario se queda
    // pensando que su .tgz no se toca). No se expande nada aquí: solo se anuncia.
    for (const c of await contenedoresPendientes(INBOX)) plan.push(c);

    for (const u of unidades) {
        // Un contenedor RECONOCIDO ya lo anunció `contenedoresPendientes` (se expandirá antes de clasificar y
        // nunca llegará aquí como unidad real). Repetirlo sería contarlo dos veces y contradecirse.
        const soloRuta = (u.rutas || []).length === 1 ? u.rutas[0] : null;
        if (soloRuta && esContenedor(path.basename(soloRuta))) continue;
        const d = u.esEmpaquetar ? await describirEmpaquetado(u) : describirUnidad(u);
        // Nombres de fichero de la unidad: con ellos, el informe puede COTEJAR después contra el catálogo
        // (biblioteca.nombre_archivo) y decir si cada cosa planeada acabó realmente dentro.
        d.ficheros = (u.rutas || []).filter((r) => !r.endsWith(path.sep)).map((r) => path.basename(r));
        // Nº de PISTAS de las unidades de audio: sin él no se puede verificar de un vistazo que cada
        // audiolibro es el que crees (el usuario detectó así que yo había contado dos como uno).
        if (d.contarAudio) {
            const { audio } = await contarPorTipo(d.contarAudio);
            d.efecto = `${audio} pista(s) · ${d.efecto}`;
            delete d.contarAudio;
        }
        plan.push(d);
    }

    // ── Lo que se queda DENTRO de una carpeta que sí se procesa. Aquí es donde se pierden las cosas de
    //    verdad: un .tgz dentro de «Mammoth Books» no es una unidad, así que no sale en el plan ni deja
    //    rastro — el usuario ve la carpeta catalogada y no sabe que 3 libros no han entrado. Solo se auditan
    //    las carpetas que se catalogan FICHERO A FICHERO: en transmedia/software/intacta/audiolibro la
    //    carpeta se conserva ENTERA, así que ahí nada se queda fuera.
    const preservada = (u) => u.esTransmedia || u.esSoftware || u.esIntacta || u.esLibroMaterial || u.esColeccionAudio || u.esAudiolibro || u.esAudioDeDocumento;
    // Los ficheros «usados» se cuentan de TODAS las unidades, no solo de las de esa carpeta: la auditoría es
    // RECURSIVA, así que al mirar una carpeta padre se topa con ficheros que pertenecen a unidades de sus
    // HIJAS. Con un conjunto por-carpeta se denunciaban como «no entran» 72 libros que sí se catalogan —
    // exactamente el ruido que hace que un informe deje de creerse.
    const usadas = new Set();
    for (const u of unidades) for (const r of u.rutas || []) usadas.add(r);
    const carpetas = new Set();
    for (const u of unidades) if (u.carpeta && !preservada(u)) carpetas.add(u.carpeta);
    // Las auditorías se solapan (se recorre desde la padre Y desde la hija) → un mismo fichero saldría varias
    // veces. Se deduplica por ruta: un aviso repetido es ruido, y el ruido es lo que hace que no se lea.
    const yaAvisado = new Set();
    for (const carpeta of carpetas) {
        for (const s of await auditarSobrantes(carpeta, usadas)) {
            const clave = path.join(carpeta, s.fichero);
            if (yaAvisado.has(clave)) continue;
            yaAvisado.add(clave);
            plan.push({
                tipo: 'sobrante', carpeta: path.relative(INBOX, carpeta), titulo: s.fichero,
                documentos: 0, efecto: s.detalle, motivo: s.motivo, grave: s.grave,
            });
        }
    }

    // ── Lo que NO va a entrar. Se calcula por DIFERENCIA: todo lo de primer nivel del Inbox que no aparece en
    //    ninguna unidad. Se hace así (y no anotándolo dentro de clasificarDirectorio) para no tener que tocar
    //    la ruta de decisión real por un informe: el plan observa, no interfiere.
    const tocado = new Set();
    for (const u of unidades) {
        for (const r of u.rutas || []) tocado.add(primerNivel(r));
        if (u.carpeta) tocado.add(primerNivel(u.carpeta));
    }
    const excluidos = [];
    // Adjuntos declarados en la RAÍZ: un dry-run es de solo lectura, así que NO materializa (no mueve el libro
    // y su carpeta a una subcarpeta libro-material). Sin esto, la carpeta adjunta se denunciaba como «sin
    // explicación → fallo», cuando en realidad SÍ tiene destino: viajará con su libro. Se lee la guía y se
    // reporta como tal (informativo), en vez de asustar con un falso agujero.
    const adjuntosRaiz = (await leerGuia(INBOX).catch(() => null))?.adjuntos || {};
    let entradas;
    try { entradas = await fs.readdir(INBOX, { withFileTypes: true }); } catch { entradas = []; }
    for (const e of entradas) {
        if (ignorarEntrada(e.name)) continue;
        const ruta = path.join(INBOX, e.name);
        if (tocado.has(ruta)) continue;
        if (adjuntosRaiz[e.name]) {
            excluidos.push({ nombre: e.name, ruta: e.name, motivo: '🔗 material adjunto',
                detalle: `viajará junto a «${adjuntosRaiz[e.name]}» (se conserva a su lado, no se cataloga aparte).`, grave: false });
            continue;
        }
        excluidos.push({ nombre: e.name, ruta: e.name, ...(await porQueFuera(ruta, e)) });
    }

    const resumen = { unidades: plan.length, documentos: plan.reduce((s, u) => s + (u.documentos || 0), 0), excluidos: excluidos.length };
    return { ts: new Date().toISOString(), unidades: plan, excluidos, resumen };
}

/**
 * Contenedores que NO se reconocen de ninguna manera: no están en EXT_VALIDAS (nadie los recoge como
 * documento) NI en EXT_COMPRIMIDO (nadie los expande). Son INVISIBLES: ni ficha, ni contenido, ni rastro.
 * Por aquí se fueron los Mammoth metidos en un .tgz — el usuario ya lo olió: «¿controlamos este tipo de
 * archivo comprimido?». No. Esta lista NO los soporta: sirve para DENUNCIARLOS en el plan, que es el primer
 * paso honesto (callarlos es lo que nos ha costado el día).
 */
// (La familia TAR y .nrg/.ipa/.dmg YA NO están aquí: se reconocen como contenedores — tar se expande, los
// opacos se conservan como software. Se quedan solo los que de verdad no sabemos abrir.)
const EXT_CONTENEDOR_NO_SOPORTADO = ['.gz', '.bz2', '.xz', '.cab', '.arj', '.lzh', '.lha', '.ace', '.zipx'];
/** Extensión, contemplando las dobles («.tar.gz»), que path.extname() parte en «.gz» y despista. */
function extLarga(nombre) {
    const n = nombre.toLowerCase();
    for (const e of EXT_CONTENEDOR_NO_SOPORTADO) if (e.includes('.tar.') && n.endsWith(e)) return e;
    return path.extname(n);
}

/**
 * Qué se queda DENTRO de una carpeta que sí se cataloga, sin entrar. Recursivo, ignorando covers/.
 * Solo se denuncia lo que puede DOLER: contenedores que no se abren (con documentos dentro que se pierden de
 * vista). Las imágenes son portadas y los .txt/.nfo/.url no se catalogan a propósito → no son noticia.
 */
async function auditarSobrantes(carpeta, usadas, nivel = 8) {
    const fuera = [];
    async function rec(dir, n) {
        if (n < 0) return;
        let ents;
        try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            if (ignorarEntrada(e.name)) continue;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (!/^covers$/i.test(e.name)) await rec(p, n - 1); continue; }
            if (usadas.has(p)) continue;
            // Un contenedor RECONOCIDO no es un sobrante: ya lo anuncia `contenedoresPendientes` (se expandirá
            // o se conservará como software). Sin esta guarda el plan se contradecía: decía a la vez que el
            // .tgz «se abre» y que «no se reconoce».
            if (esContenedor(e.name)) continue;
            const x = extLarga(e.name);
            const rel = path.relative(carpeta, p);
            // DESCARGA INCOMPLETA: no es un libro (está a medias), pero tampoco es basura — el usuario querrá
            // completarla o borrarla. Se AVISA en vez de ignorarla en silencio: «mínimas pérdidas» empieza por
            // saber qué hay. No es grave (no se pierde nada: el fichero se queda donde está).
            if (/\.(part|crdownload|opdownload|!ut|partial)$/i.test(e.name)) {
                fuera.push({ fichero: rel, motivo: 'descarga incompleta', grave: false,
                    detalle: 'está a medio bajar, así que NO se cataloga (sería un libro roto). Complétala o bórrala; se queda donde está.' });
                continue;
            }
            if (EXT_CONTENEDOR_NO_SOPORTADO.includes(x)) {
                fuera.push({ fichero: rel, motivo: 'contenedor NO soportado', grave: true,
                    detalle: `«${x}» no se reconoce: ni se cataloga ni se abre. Lo que haya dentro NO entra y no queda rastro. Extráelo a mano.` });
            } else if (esValida(e.name) && !esImagen(e.name)) {
                // Es un formato que SÍ se cataloga y aun así nadie lo recogió: eso no debería pasar nunca.
                fuera.push({ fichero: rel, motivo: '⚠ sin explicación', grave: true,
                    detalle: 'es un formato catalogable y no entra en ninguna unidad. Avisa: es un fallo.' });
            }
        }
    }
    await rec(carpeta, nivel);
    return fuera;
}

/**
 * Contenedores que `expandirComprimidos` abriría en la próxima pasada (recursivo, mismas reglas: guía de cada
 * carpeta, carpetas intacta/software/omitir no se recorren). SOLO OBSERVA: no expande ni toca nada.
 * Existe porque el plan se calcula sobre el árbol de AHORA, y la expansión ocurre ANTES de clasificar.
 */
async function contenedoresPendientes(dir, nivel = 6, out = []) {
    if (nivel < 0) return out;
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
    const guia = await leerGuia(dir);
    for (const e of ents) {
        if (ignorarEntrada(e.name)) continue;
        const ruta = path.join(dir, e.name);
        if (e.isDirectory()) {
            const g = await leerGuia(ruta);
            // «empaquetar» también queda fuera: el empaquetador abre los comprimidos ÉL MISMO (imagenesDe los
            // extrae a un temporal), así que pre-expandirlos aquí solo estorba.
            if (!['intacta', 'software', 'omitir', 'empaquetar'].includes(g?.accion)) await contenedoresPendientes(ruta, nivel - 1, out);
            continue;
        }
        if (!esContenedor(e.name)) continue;
        const spec = guia?.archivos?.[e.name] || {};
        const decidida = spec.accion || (spec.omitir ? 'omitir' : null);
        if (decidida === 'omitir') continue;   // ya sale como excluido por su propia vía
        const accion = decidida || defectoContenedor(e.name);
        const rel = path.relative(INBOX, ruta).split(path.sep).join('/');
        out.push(accion === 'software'
            ? { tipo: 'contenedor → software', titulo: rel, documentos: 1, carpeta: path.relative(INBOX, dir) || null,
                efecto: 'NO se abre: se conserva intacto y se cataloga como 1 registro de software.' }
            : { tipo: 'contenedor → se abre', titulo: rel, documentos: null, carpeta: path.relative(INBOX, dir) || null,
                efecto: `se EXPANDE a la carpeta «${baseSinContenedor(e.name)}» (junto a él) ANTES de clasificar, y su contenido se cataloga con este drop. El original va a la Papelera.` });
    }
    return out;
}
/** La entrada de PRIMER NIVEL del Inbox de la que cuelga una ruta (para casar unidades con lo que ves). */
function primerNivel(ruta) {
    const rel = path.relative(INBOX, ruta);
    if (!rel || rel.startsWith('..')) return ruta;
    return path.join(INBOX, rel.split(path.sep)[0]);
}

/** Por qué una entrada del Inbox no produce ninguna unidad. El orden replica el de clasificarDirectorio. */
async function porQueFuera(ruta, ent) {
    if (!ent.isDirectory()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (EXT_COMPRIMIDO.includes(ext)) {
            const g = await leerGuia(INBOX);
            const acc = g?.archivos?.[ent.name]?.accion;
            if (acc === 'omitir') return { motivo: 'omitir (guía)', detalle: 'marcado «omitir» en el Inspector.', grave: false };
            if (acc === 'software') return { motivo: 'software (guía)', detalle: 'se envolverá y catalogará INTACTO como 1 registro.', grave: false };
            return { motivo: 'contenedor', detalle: `se expandirá a carpeta antes de catalogar (o elige acción en el Inspector; ventana de ${Math.round(CONTENEDOR_ESPERA_MS / 60000)} min).`, grave: false };
        }
        if (!esValida(ent.name)) return { motivo: 'no catalogable', detalle: 'extensión que no se cataloga (.txt, .url, .nfo…).', grave: false };
        return { motivo: 'sin reconocer', detalle: 'no se ha reconocido como documento. NO se cataloga.', grave: true };
    }
    if (omitidasDefinitivas.has(ruta)) return { motivo: 'duplicado', detalle: 'ya catalogado (mismo hash): no se reintenta.', grave: false };
    const guia = await leerGuia(ruta);
    if (guia?.accion === 'omitir') return { motivo: 'omitir (guía)', detalle: 'marcada «omitir» en el Inspector.', grave: false };
    // VACÍA antes que «copiándose»: `carpetaEstable` devuelve false con 0 ficheros («vacía / aún sin ficheros
    // escritos»), así que sin esto una carpeta vacía se anunciaba como «aún se está copiando». Mentira, y de
    // las que te dejan esperando a que pase algo que no va a pasar.
    const { nFicheros } = await huellaCarpeta(ruta);
    if (!nFicheros) return { motivo: 'vacía', detalle: 'no hay ningún fichero dentro.', grave: false };
    if (!(await carpetaEstable(ruta))) return { motivo: 'copiándose', detalle: 'aún se está copiando: se procesará cuando termine.', grave: false };
    if (await nadaQueCatalogar(ruta)) return { motivo: 'sin contenido', detalle: 'no hay dentro nada catalogable (ni documentos, ni imágenes, ni audio).', grave: false };
    // Estable, con contenido, y aun así no produjo unidad: esto es un AGUJERO y hay que decirlo así.
    return { motivo: '⚠ sin explicación', detalle: 'tiene contenido y no se está copiando, pero no genera ninguna unidad. Avisa: es un fallo.', grave: true };
}

/** Traduce una unidad interna a lo que significa para el usuario: qué es, qué saldrá y qué pasa con la carpeta. */
function describirUnidad(u) {
    const nombre = (p) => path.basename(p || '');
    const base = { ficheros: (u.rutas || []).length, carpeta: u.carpeta ? path.relative(INBOX, u.carpeta) : null };
    if (u.esIntacta) return { ...base, tipo: 'intacta', titulo: nombre(u.carpeta), documentos: 1, efecto: 'se conserva la carpeta ÍNTEGRA y se cataloga como 1 registro.' };
    if (u.esSoftware) return { ...base, tipo: 'software', titulo: nombre(u.carpeta), documentos: 1, efecto: 'se copia verbatim y se cataloga como 1 registro de software (no se abre).' };
    if (u.esLibroMaterial) return { ...base, tipo: 'libro + material', titulo: nombre(u.carpeta), documentos: 1, efecto: 'el documento se cataloga como libro normal; el material viaja con él (verbatim).' };
    if (u.esObra) return { ...base, tipo: 'obra (tomo)', titulo: `${u.obra.titulo} · vol. ${u.obra.numero}/${u.obra.total}`, documentos: 1, efecto: `tomo ${u.obra.numero} de «${u.obra.titulo}»; la carpeta se disuelve al vaciarse.`, fichero: nombre(u.rutas?.[0]) };
    if (u.esTransmedia) return { ...base, tipo: 'transmedia', titulo: nombre(u.carpeta), documentos: null, efecto: 'estructura preservada (ruta_fija): un documento por cada fichero legible + el resto como material.' };
    if (u.esColeccionAudio) return { ...base, tipo: 'colección de audiolibros', titulo: nombre(u.carpeta), documentos: null, contarAudio: u.carpeta,
        efecto: 'una colección con un documento por libro (el audio manda).' };
    if (u.esAudioDeDocumento) return { ...base, tipo: 'audio de un documento', titulo: nombre(u.carpeta), documentos: 0, contarAudio: u.carpeta,
        efecto: `se adjunta a «${u.doc?.titulo || '?'}» (carpeta «Audio/» + reproductor en su ficha); no crea ficha propia.` };
    if (u.esAudiolibro) return { ...base, tipo: 'audiolibro', titulo: nombre(u.carpeta), documentos: 1, contarAudio: u.carpeta,
        efecto: '1 documento con playlist; las pistas se conservan (ruta_fija).' };
    if (u.esImagenes) return { ...base, tipo: 'libro escaneado', titulo: nombre(u.carpeta) || nombre(u.rutas?.[0]), documentos: 1, efecto: `1 documento a partir de ${(u.rutas || []).length} imágenes.` };
    return {
        ...base, tipo: u.coleccion ? 'documento (en colección)' : 'documento suelto',
        titulo: nombre(u.rutas?.[0]), documentos: 1, fichero: nombre(u.rutas?.[0]),
        efecto: u.coleccion ? `miembro de la colección «${u.coleccion}» (la carpeta se conserva).`
            : (u.carpeta ? 'se cataloga por su cuenta; la carpeta se disuelve al vaciarse.' : 'se cataloga por su cuenta.'),
    };
}

/**
 * Clasifica las entradas de UN directorio en unidades de trabajo. Se usa para el Inbox (esRaiz=true) y,
 * recursivamente, para una carpeta con intención granular dentro (esRaiz=false), tratada como un mini-Inbox:
 * cada hijo se detecta/guía por su cuenta en vez de ser tragado entero por la autodetección agresiva.
 */
async function clasificarDirectorio(dir, esRaiz, unidades) {
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); }
    catch { return; }

    const sueltos = [];

    for (const e of entradas) {
        if (ignorarEntrada(e.name)) continue; // ocultos + carpetas de sistema (@eaDir, #recycle...)
        const ruta = path.join(dir, e.name);
        if (e.isDirectory()) {
            // En la RAÍZ del Inbox: no reintentar un duplicado definitivo (evita reprocesar la misma carpeta en
            // cada escaneo) y ESPERAR a que termine la copia (un drop grande de miles de ficheros tarda minutos;
            // a medias se trataría como colección/pdf incompleto). En una carpeta ya recurrida no hace falta: su
            // carpeta de primer nivel ya superó ambas comprobaciones antes de recurrir.
            // Rechazada para siempre en esta sesión (duplicado, material sin documento…): a cualquier profundidad, o
            // una subcarpeta rechazada se reintentaría —y avisaría— en cada pasada.
            if (omitidasDefinitivas.has(ruta) || estaAplazada(ruta)) continue;
            if (esRaiz) {
                // Cascarón de un drop ya catalogado (sin ningún fichero): se retira ya; si no, esperaría «copiándose»
                // para siempre (la poda de después de un lote no llega si en esa pasada no se catalogó nada).
                if (!enModoPlan() && await esCascaronDeDrop(ruta)) {
                    const r = await retirarCarpeta(ruta, 'inbox-cascaron-vacio');
                    if (r === 'borrada-vacia') console.log(`  🗑️  «${e.name}»: ya no queda nada dentro (solo marcas) → retirada del Inbox.`);
                    else if (r === 'reciclada') console.log(`  ♻️  «${e.name}»: sin nada que catalogar → Papelera.`);
                    continue;
                }
                if (!(await carpetaEstable(ruta))) {
                    console.log(`  ⏳ ${e.name}: carpeta aún copiándose — se espera a que termine (no se procesa a medias).`);
                    continue;
                }
                // En revisión en el panel (L-14): ni el paso de escaneos a PDF de aquí abajo. prepararCarpeta lo avisa.
                if (!enModoPlan() && carpetaReservada(ruta)) {
                    await prepararCarpeta(ruta).catch(() => null);
                    continue;
                }
                // ESCANEO DE PÁGINAS → PDF (utils/escaneo-a-pdf.js): una carpeta sin documentos cuyo árbol son solo
                // páginas escaneadas (TIF, o muchas JPG/PNG) se convierte ANTES de nada en un PDF por libro (uno por
                // subcarpeta si las hay), y a partir de ahí es una carpeta de PDF como cualquier otra (la inspección
                // ya la ve así). Sin esto, una de TIF no daba ninguna unidad y una de JPG iba por la visión del «libro
                // en papel». Una guía con acción (empaquetar, intacta, omitir…) manda: entonces no se toca.
                if (!enModoPlan()) {
                    const guiaPrevia = await leerGuia(ruta);
                    const plan = (!guiaPrevia?.accion || guiaPrevia.accion === 'normal') ? await planEscaneo(ruta).catch(() => null) : null;
                    if (plan) {
                        const r = await materializarEscaneo(ruta, plan);
                        if (r.ok) {
                            console.log(`  📄 ${e.name}: escaneo de páginas → ${r.pdfs.map((p) => `«${p.nombre}» (${p.paginas} págs.)`).join(', ')}; originales a la Papelera.`);
                        } else if (!escaneosFallidos.has(ruta)) {
                            escaneosFallidos.add(ruta);
                            console.warn(`  ⚠️  ${e.name}: parece un escaneo de páginas pero no se pudo pasar a PDF (${r.motivo}); se deja como está.`);
                        }
                    }
                }
                // INSPECCIÓN CON IA (de serie, utils/inspeccion-auto.js): si la carpeta es compleja, el agente de
                // estructura interpreta su árbol y deja sus _guia.json ANTES de clasificarla, y lo de abajo ya las
                // obedece en este mismo escaneo. Si la IA falla, la carpeta ESPERA (seguir=false) y se reintenta;
                // las demás siguen. Nunca en modo PLAN: la vista previa del Inspector no debe gastar IA ni escribir.
                if (!enModoPlan()) {
                    const prep = await prepararCarpeta(ruta).catch((err) => {
                        console.warn(`  🧭 ${e.name}: fallo al preparar la inspección (${err.message}) → reglas de siempre.`);
                        return { seguir: true };
                    });
                    if (!prep.seguir) continue;
                }
            }
            // GUÍA de ingesta (_guia.json). aplanar/explotar ya se aplicaron en la pasada previa; aquí:
            //   · OMITIR  → NO catalogar nada de esta carpeta (se deja intacta en el Inbox).
            //   · INTACTA → conservar VERBATIM por la ruta transmedia (preserva la estructura + agrupa en colección).
            let guiaCarpeta = await leerGuia(ruta);
            // Una guía «obra» del AGENTE sobre una carpeta de CAPÍTULOS es un libro desglosado (4-nov: «Theory of
            // Machines», Ch-0 Index…chp-26, catalogado como obra de 27 «tomos»). La inspección ya lo corrige al
            // escribir la guía; esto cubre las guías escritas antes y las que llegan de fuera. La tuya (panel/a
            // mano) manda.
            if (guiaCarpeta?.accion === 'obra' && guiaCarpeta.perfil?.origen === 'agente'
                && await pareceLibroPorCapitulos(ruta, '', 0)) {
                console.log(`  📑 ${e.name}: guía «obra» del agente, pero sus documentos son capítulos → libro desglosado.`);
                guiaCarpeta = { ...guiaCarpeta, accion: 'desglose' };
            }
            // Y al revés: una guía «desglose» automática sobre TOMOS numerados es una obra (24-nov, «Courant R»:
            // Volume 1 y Volume 2 en .djvu, imposibles de coser y que tampoco debían coserse).
            if (guiaCarpeta?.accion === 'desglose' && ['agente', 'preproceso'].includes(guiaCarpeta.perfil?.origen)
                && await sonTomosDeObra(ruta)) {
                console.log(`  📚 ${e.name}: guía «desglose» automática, pero sus documentos son tomos → obra multivolumen.`);
                guiaCarpeta = { ...guiaCarpeta, accion: 'obra' };
            }
            if (guiaCarpeta?.accion === 'omitir') {
                if (!omitidasGuia.has(ruta)) {
                    omitidasGuia.add(ruta);
                    const porque = guiaCarpeta.perfil?.no_catalogable ? `: ${guiaCarpeta.perfil.no_catalogable}` : '';
                    console.log(`  ⏭️  ${e.name}: OMITIR (guía${porque}) — no se cataloga.`);
                }
                continue;
            }
            // AUDIO DE UN DOCUMENTO (14-dic): «Learn Hot English 2013 03 (audio)» junto a «Learn Hot English 2013 03.pdf»
            // es el audio de ESE número, no un audiolibro. Espera a que su documento se catalogue y se le adjunta (dentro
            // de su ficha: reproductor + carpeta «Audio/»). Antes se catalogaban como audiolibros sueltos (49 de Hot
            // English, 15 de ellos dos veces). Una guía tuya que diga otra cosa (audiolibro, transmedia…) manda.
            const guiaPropia = guiaCarpeta?.accion && guiaCarpeta.accion !== 'normal' && guiaCarpeta.perfil?.origen !== 'agente';
            if (!guiaPropia) {
                const adj = await destinoDeCarpetaAudio(await conectarDB(), ruta).catch(() => ({ estado: 'no' }));
                if (adj.estado === 'esperar') {
                    if (!audiosEsperandoDoc.has(ruta)) { audiosEsperandoDoc.add(ruta); console.log(`  🎧 ${e.name}: audio de un documento — ${adj.motivo}.`); }
                    continue;
                }
                if (adj.estado === 'adjuntar') {
                    unidades.push({ esAudioDeDocumento: true, carpeta: ruta, rutas: [ruta], doc: adj.doc });
                    continue;
                }
            }
            if (guiaCarpeta?.accion === 'intacta') {
                // INTACTA = «esto es UNA COSA: consérvala íntegra y déjame un registro». NO es transmedia (eso
                // es una colección de ficheros de VARIOS tipos que se catalogan por separado). Enrutarla por
                // transmedia era el fallo del test 67: su análisis no cuenta las imágenes, así que una carpeta
                // de 142 páginas escaneadas salía con CERO documentos y quedaba invisible.
                unidades.push({ esIntacta: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // LIBRO EN HTML sin guía que diga otra cosa (gemelo de PreProceso, que le pone la guía «intacta»): se
            // conserva entero con UNA ficha de libro. Sin esto, lo que llegaba sin pasar por PreProceso, o se quedaba
            // atrás al catalogar los PDF de su carpeta, esperaba en el Inbox para siempre sin un solo aviso (10-nov:
            // «The Elegant Universe», «Lucifer Principle»).
            if ((!guiaCarpeta?.accion || (guiaCarpeta.accion === 'normal' && guiaCarpeta.perfil?.origen === 'agente'))
                && await esLibroHtml(ruta)) {
                unidades.push({ esIntacta: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // CD DE PROGRAMA ya abierto (AUTORUN.INF en su raíz, casi ningún documento) sin guía que diga otra cosa:
            // software intacto, 1 registro (gemelo de PreProceso y de expandirUno; regla del usuario, 16-nov).
            if ((!guiaCarpeta?.accion || (guiaCarpeta.accion === 'normal' && guiaCarpeta.perfil?.origen === 'agente'))
                && await esCarpetaCdDePrograma(ruta)) {
                unidades.push({ esSoftware: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            if (guiaCarpeta?.accion === 'empaquetar') {
                // En EJECUCIÓN no se toca: la empaqueta `aplicarAccionesGuiaFs` ANTES de listar unidades, y
                // cuando se llega aquí la guía ya es 'obra'/'normal' y dentro hay cbz. Si se colara como
                // unidad (p. ej. si el empaquetado falló), procesarUnidad intentaría catalogar una CARPETA
                // como si fuera un fichero. Solo el PLAN la declara, que es justo donde hace falta saber en
                // qué se va a convertir ANTES de que pase.
                if (enModoPlan()) unidades.push({ esEmpaquetar: true, alcance: guiaCarpeta.alcance || 'subcarpetas', carpeta: ruta, rutas: [ruta], pdfPrimero: pdfPrimero(guiaCarpeta) });
                continue;
            }
            if (guiaCarpeta?.accion === 'software') {
                // Software (Libronix, etc.): categoría DEDICADA — se copia verbatim en BLOQUE y se cataloga
                // como UN registro naturaleza:'software' (ingestarSoftware). Su ficha lleva un explorador de
                // ficheros de solo lectura.
                unidades.push({ esSoftware: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            if (guiaCarpeta?.accion === 'libro-material') {
                // LIBRO + MATERIAL AUXILIAR: el documento principal se cataloga por el PIPELINE NORMAL
                // (tipo_recurso:'libro' de pleno derecho) y el material (código, datasets…) se conserva
                // verbatim junto a él (ruta_fija), visible en el explorador de la ficha. NO es transmedia.
                unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // RUTAS FORZADAS POR GUÍA (las escribe el agente de estructura; valen también a mano). Son las mismas
            // unidades que abajo decide la cascada de detectores, pero sin su margen de error: un audiolibro con dos
            // PDF de acompañamiento ya no cae en «transmedia débil», ni una carpeta con un curso en «audiolibro».
            if (guiaCarpeta?.accion === 'audiolibro') {
                audiolibroVistas.add(ruta);
                // porGuia: la guía dice que la carpeta ES un audiolibro → se cataloga entera, se llamen como se llamen
                // sus discos (ver audiolibro·detectarUnidades).
                unidades.push({ esAudiolibro: true, porGuia: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            if (guiaCarpeta?.accion === 'coleccion-audiolibros') {
                colAudioVistas.add(ruta);
                unidades.push({ esColeccionAudio: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            if (guiaCarpeta?.accion === 'transmedia') {
                transmediaVistas.add(ruta);
                unidades.push({ esTransmedia: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            if (guiaCarpeta?.accion === 'desglose') {
                // En PLAN solo se anuncia: coser fabrica un PDF y mueve las partes, y la vista previa no toca nada.
                if (enModoPlan()) { unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] }); continue; }
                const hecho = await materializarDesgloseGuiado(ruta, guiaCarpeta.desglose || {}, { dePersona: guiaDePersona(guiaCarpeta) });
                if (hecho === true) {
                    unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] });
                    continue;
                }
                // ESPERA: aún no se ha podido coser. Sigue en el Inbox, sin catalogar. Seguir con las reglas de
                // siempre convertía cada capítulo en un documento de una colección (1-nov: 29 libros → 1.085 docs).
                if (hecho === 'esperar') continue;
                // 'no-es-desglose' (quedan menos de dos documentos): sigue abajo con las reglas de siempre.
            }
            // LIBRO DESGLOSADO (AUTOMÁTICO): carpeta con UN libro entero + su desglose en capítulos/material.
            // Se distingue de una COLECCIÓN de libros por tres señales a la vez (nombre del fichero ≈ nombre de
            // la carpeta, dominio de tamaño y nombres de «parte»); ver utils/libro-desglosado.js. Solo se aplica
            // si el usuario NO ha guiado la carpeta: su guía siempre manda. Se espera a que termine de copiarse.
            // Una guía del AGENTE que solo aporta organización (colección, CDU…) NO lo desactiva: si el agente no
            // vio el desglose, este detector sigue siendo la red de siempre. Sí cede si la guía ya decide qué es
            // la carpeta (una acción).
            const guiaDecide = guiaEsSignificativa(guiaCarpeta)
                && (guiaCarpeta.perfil?.origen !== 'agente' || (guiaCarpeta.accion && guiaCarpeta.accion !== 'normal'));
            if (!guiaDecide) {
                const desg = await detectarLibroDesglosado(ruta);
                // L-1 (encargo 12): en PLAN solo se anuncia. materializarDesglose mueve las partes a «Desglose/»,
                // manda a la Papelera las ya contenidas y escribe la guía: el «Informe del plan» lo hacía de verdad.
                if (desg && enModoPlan() && await carpetaEstable(ruta)) {
                    unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] });
                    continue;
                }
                if (desg && await carpetaEstable(ruta) && await materializarDesglose(ruta, desg)) {
                    unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] });
                    continue;
                }
                // DESGLOSE PURO (solo las partes, sin el libro entero): se COSE con qpdf y pasa a ser el caso
                // de arriba. También el libro evidentemente por capítulos con partes .doc. Va por el mismo camino que
                // el guiado: si dentro está el libro entero se usa ese, y si no se puede coser, espera en el Inbox.
                // Un libro por capítulos nunca se cataloga trozo a trozo.
                if (!desg) {
                    const puro = await detectarDesglosePuro(ruta);
                    if ((puro || await esLibroPorCapitulos(ruta)) && await carpetaEstable(ruta)) {
                        if (enModoPlan()) { unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] }); continue; }
                        const hecho = await materializarDesgloseGuiado(ruta, { orden: puro?.partes || [] });
                        if (hecho === true) unidades.push({ esLibroMaterial: true, carpeta: ruta, rutas: [ruta] });
                        if (hecho !== 'no-es-desglose') continue;
                    }
                }
            }
            if (guiaCarpeta?.accion === 'obra') {
                // FORZAR obra multivolumen: TODOS los documentos de la carpeta son tomos de UNA obra cuyo
                // título es el nombre de la carpeta; el nº de tomo va por orden natural del nombre de fichero.
                const docsObra = filtrarDuplicadosNombre(await recopilarDocumentos(ruta, 8, { sinContenedores: true }))
                    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true }));
                if (docsObra.length) {
                    marcarParaDisolver(ruta);
                    docsObra.forEach((d, i) => unidades.push({
                        rutas: [d], esImagenes: false, carpeta: ruta, conservarCarpeta: false, esObra: true,
                        obra: { titulo: e.name, numero: i + 1, titulo_volumen: path.basename(d, path.extname(d)), total: docsObra.length },
                    }));
                } else {
                    // Sin un solo documento (un curso en vídeo, ficheros .dvi): antes se saltaba EN SILENCIO y la carpeta
                    // se quedaba en el Inbox para siempre sin que nadie lo supiera. Se avisa una vez y se deja dicho.
                    await avisarNoCatalogable(ruta, 'guía «obra» sin ningún documento');
                }
                continue;
            }
            // GRANULAR: la carpeta tiene DESCENDIENTES guiados (obra/software/audiolibro/perfil dentro) → se
            // trata como un mini-Inbox y se RECURRE, para NO dejar que la autodetección agresiva (transmedia /
            // colección de audiolibros) se trague todo el bloque e ignore las guías internas. Cada hijo se
            // detecta/guía por su cuenta (obra, software, audiolibro, colección, doc suelto…).
            // Una carpeta que GUARDA audios de documentos (el año de Hot English, o lo que queda de él cuando sus PDF
            // ya entraron) se recorre por dentro: si no, la cascada de abajo se la tragaba entera como «colección de
            // audiolibros» (13-dic).
            if (!guiaPropia && await contieneAudiosDeDocumento(await conectarDB(), ruta).catch(() => false)) {
                marcarParaDisolver(ruta);
                await clasificarDirectorio(ruta, false, unidades);
                continue;
            }
            if (await tieneDescendientesGuiados(ruta)) {
                marcarParaDisolver(ruta); // buzón que se disuelve al vaciarse (sus hijos se catalogan aparte)
                await clasificarDirectorio(ruta, false, unidades);
                continue;
            }
            // MIXTA: hijos de dos naturalezas (unos audio, otros documentos) → NO dejar que una heurística se
            // trague el bloque. Se recurre igual que con las guías, pero SIN que el usuario tenga que marcar
            // nada: es una bolsa de cosas distintas y cada hija se clasifica por su cuenta.
            if (await esCarpetaMixta(ruta)) {
                console.log(`  🧩 ${e.name}: carpeta MIXTA (audio + documentos) → se recorre por dentro.`);
                marcarParaDisolver(ruta);
                await clasificarDirectorio(ruta, false, unidades);
                continue;
            }
            // ENRUTADO POR PESO (audio vs PDF). Orden:
            // 1) TRANSMEDIA FUERTE: marcador .transmedia, contenido interactivo (CD-ROM) o estructura «Stage N»
            //    (lecturas graduadas) → el PDF/interactivo manda. Detección PEGAJOSA.
            if (transmediaVistas.has(ruta) || await esTransmediaFuerte(ruta)) {
                transmediaVistas.add(ruta);
                unidades.push({ esTransmedia: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // 2) COLECCIÓN DE AUDIOLIBROS: varios audiolibros (autor→libro→parte, o carpeta plana con las obras
            //    en el nombre) → una colección con un doc por libro (+ PDFs/vídeos miembros). El audio manda,
            //    aunque haya PDFs de guía. Detección pegajosa.
            if (colAudioVistas.has(ruta) || await esColeccionAudiolibros(ruta)) {
                colAudioVistas.add(ruta);
                unidades.push({ esColeccionAudio: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // 3) TRANSMEDIA DÉBIL: audio + ≥2 PDFs SIN estructura ni colección de audiolibros (lecturas con
            //    audio de apoyo). Se preserva verbatim como transmedia.
            if (await esCarpetaTransmedia(ruta)) {
                transmediaVistas.add(ruta);
                unidades.push({ esTransmedia: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // 4) AUDIOLIBRO PURO: audio suelto (una sola obra, sin estructura de colección) → UN documento con
            //    playlist + carrusel. Detección pegajosa.
            if (audiolibroVistas.has(ruta) || await esCarpetaAudiolibro(ruta)) {
                audiolibroVistas.add(ruta);
                unidades.push({ esAudiolibro: true, carpeta: ruta, rutas: [ruta] });
                continue;
            }
            // Documentos del drop: directos o en subcarpetas (Books/, Magazines/…; se excluye
            // covers/). Las imágenes son PORTADAS (no libros), y .txt/.url/etc. se descartan. La
            // COLECCIÓN y la carpeta persistente son el nombre del DROP (carpeta superior).
            // 2+ docs = colección; 1 solo doc NO es colección (la carpeta se descarta).
            const documentos = filtrarDuplicadosNombre(await recopilarDocumentos(ruta, 8, { sinContenedores: true }));
            if (documentos.length > 0) {
                // OBRAS MULTIVOLUMEN: cada subcarpeta con tomos "Vol. N" es UNA obra independiente
                // (no se funden las distintas obras de un mismo drop). Sus ficheros son tomos ligados
                // a la obra (nombre de la carpeta), no una colección de libros sueltos.
                const { obras, resto } = discriminarMultivolumenes(documentos);
                for (const obra of obras) {
                    marcarParaDisolver(ruta); // drop de obra(s): la carpeta-buzón se elimina al vaciarse
                    for (const v of obra.volumenes) unidades.push({
                        rutas: [v.ruta], esImagenes: false, carpeta: ruta, conservarCarpeta: false, esObra: true,
                        obra: { titulo: obra.titulo_obra, numero: v.numero, titulo_volumen: v.titulo, total: obra.total },
                    });
                }
                // Resto (no son tomos). Tres casos:
                //   · 1 documento → suelto; la carpeta se DISUELVE (deflate) al vaciarse.
                //   · 2+ con el MISMO nombre base (Book.pdf/.epub/.mobi) = "mismo libro, varios
                //     formatos": un documento POR formato (la dedup por ISBN+formato los separa), NO es
                //     colección, la carpeta se disuelve y comparten portada (mismo nombre base).
                //   · 2+ con nombres base DISTINTOS = colección (la carpeta PERSISTE como buzón).
                if (resto.length > 0) {
                    const base = (p) => path.basename(p, path.extname(p)).trim().toLowerCase().replace(/\s+/g, ' ');
                    const multiFormato = resto.length >= 2 && new Set(resto.map(base)).size === 1;
                    // Colección si hay 2+ documentos DISTINTOS, O si el NOMBRE de la carpeta coincide con una
                    // colección YA EXISTENTE. Esto último arregla AÑADIR a una colección re-dropeando un libro
                    // en su carpeta aunque quede SOLO ese (caso atajo/gap-fill: el resto ya estaba catalogado).
                    // LA GUÍA MANDA SOBRE LA REGLA PLANA. «Carpeta con 2+ documentos = colección» acierta con las
                    // SERIES, pero no con una carpeta de EDITORIAL («Cambridge.University.Press», 1.194 libros: la
                    // editorial ya es un dato del libro), de MATERIA («Algebra»: eso es su CDU) ni con un CAJÓN
                    // («useful»). Una guía con `sin_coleccion` (las escribe el agente de estructura) lo impide, y
                    // la carpeta se disuelve al vaciarse como cualquier drop suelto. Y si la guía da un nombre de
                    // colección —el CANÓNICO de la serie, «Cultural Memory in the Present» y no el de la carpeta—,
                    // se usa ese.
                    // Dentro de una tirada de REVISTA (esta guía u otra de más arriba da la cabecera), una carpeta por
                    // año o por tomo no forma colección propia: la agrupación de los números es la CABECERA (motor-
                    // catalogo, paso 2d). Sin esto, las subcarpetas «2019», «2020» que la IA dejó sin guía (dudosas)
                    // se convertían en colecciones de libros llamadas «2019».
                    const enTiradaRevista = !!(await perfilHeredado(ruta, INBOX).catch(() => ({}))).cabecera;
                    const sinColeccion = !!guiaCarpeta?.perfil?.sin_coleccion || enTiradaRevista;
                    const nombreColeccion = guiaCarpeta?.perfil?.coleccion || e.name;
                    let esColeccion = !sinColeccion && !multiFormato && resto.length >= 2;
                    if (!esColeccion && !sinColeccion && !multiFormato && await coleccionExiste(nombreColeccion)) esColeccion = true;
                    if (!esColeccion) marcarParaDisolver(ruta); // single-doc NUEVO, multi-formato o sin colección → deflate
                    for (const d of resto) unidades.push({
                        rutas: [d], esImagenes: false, carpeta: ruta,
                        conservarCarpeta: esColeccion,
                        coleccion: esColeccion ? nombreColeccion : undefined,
                    });
                }
            } else {
                // PORTADA SIN LIBRO (utils/portada-sin-libro.js): 1-2 imágenes con su .opf (o llamadas «cover»…) y
                // ningún documento NO son un escaneo, son la portada de un libro que no está. Antes salían fichas
                // falsas de «artículo» de 1 página (26-nov, exportación de Calibre: 28 fichas + 367 a ilegibles).
                // Si el libro está en una carpeta superior, espera a que se catalogue; si no, se aparta a
                // PreProceso/_Portadas sin libro/ con la misma ruta (decisión del usuario, 26-nov).
                const portadaSola = await examinarPortadaSinLibro(ruta);
                if (portadaSola) {
                    const libro = await libroEnCarpetaSuperior(ruta, INBOX, portadaSola);
                    if (libro) {
                        if (!portadasEsperando.has(ruta)) {
                            portadasEsperando.add(ruta);
                            console.log(`  🖼️  «${path.relative(INBOX, ruta)}»: es la portada de «${path.basename(libro)}» (más arriba) → espera a que se catalogue el libro.`);
                        }
                        continue;
                    }
                    if (!enModoPlan() && await carpetaEstable(ruta)) {
                        try {
                            const destino = await apartarPortadaSinLibro(ruta, { inbox: INBOX, preproceso: DIR_PREPROCESO });
                            console.log(`  🖼️  «${path.relative(INBOX, ruta)}»: solo la portada${portadaSola.opf ? ' y el .opf' : ''}, sin el libro → apartada a ${path.relative(DIR_PREPROCESO, destino)} (PreProceso).`);
                        } catch (err) {
                            console.warn(`  ⚠️  «${path.relative(INBOX, ruta)}»: portada sin libro que no se pudo apartar (${err.message}); se queda donde está.`);
                        }
                    }
                    continue;
                }
                // Sin documentos: imágenes DIRECTAS en la carpeta = un libro escaneado. La carpeta se
                // DISUELVE al vaciarse (no es un buzón de colección).
                const imagenes = (await fs.readdir(ruta)).map(n => path.join(ruta, n)).filter(esImagen);
                if (imagenes.length > 0) {
                    marcarParaDisolver(ruta);
                    unidades.push({ rutas: filtrarDuplicadosNombre(imagenes), esImagenes: true, carpeta: ruta, conservarCarpeta: false });
                } else if (await tieneLibrosHtml(ruta)) {
                    // Ningún documento, pero dentro hay libros HTML: se recorre por dentro para que cada uno reciba su
                    // ficha (antes la carpeta se saltaba entera).
                    marcarParaDisolver(ruta);
                    await clasificarDirectorio(ruta, false, unidades);
                } else {
                    // Ningún documento y las imágenes MÁS ABAJO («Barlowe/Unordered/*.jpg», «Luis Royo/…/traiding
                    // cards/<serie>/*.jpg»): antes no salía ninguna unidad ni ningún aviso y se quedaban en el Inbox
                    // para siempre (23-nov: más de 2.000 láminas de «_ARTE»). Cada conjunto de láminas se guía
                    // «empaquetar» (→ cbz, sus mismos bytes) y lo ejecuta la pasada previa del siguiente escaneo.
                    marcarParaDisolver(ruta);
                    await guiarLaminasSinGuia(ruta, unidades);
                }
            }
        } else if (esValida(e.name) && !EXT_COMPRIMIDO.includes(path.extname(e.name).toLowerCase())) {
            // Un COMPRIMIDO suelto (.zip/.rar/.7z) NO se cataloga NUNCA como documento crudo: lo maneja EN
            // EXCLUSIVA expandirComprimidos (expandir → carpeta → drop). Si aún se está copiando, se saltó
            // allí y debe ESPERAR al próximo escaneo — sin esta guarda se colaba aquí como unidad y se
            // catalogaba como «fmt:zip» sin contenido (perdía el escaneo real). Caso de reprocesado.
            sueltos.push(ruta);
        }
    }
    // Sueltos de ESTE directorio. En la raíz: cada uno por su cuenta, sin carpeta. En una carpeta recurrida:
    // agrupados igual (imágenes juntas = un libro; docs por su cuenta), pero LIGADOS a la carpeta para poder
    // disolverla al vaciarse.
    for (const u of agrupar(sueltos)) unidades.push({ ...u, carpeta: esRaiz ? null : dir });
    if (!esRaiz && sueltos.length) marcarParaDisolver(dir);
}


export async function limpiarInbox(unidad, { borrarCatalogados = false } = {}) {
    // Limpieza del Inbox tras procesar una unidad. Por defecto, política "nunca borrar": se MUEVE
    // todo a la Papelera (Recycling) en una subcarpeta serializada. PERO si borrarCatalogados=true
    // (éxito VERIFICADO: copia íntegra en el árbol CDU + documento en Mongo), los originales ya
    // catalogados se BORRAN permanentemente —son redundantes y solo inflarían la Papelera—; sus
    // portadas candidatas y los sidecars NO bibliográficos sí van a la Papelera (red de seguridad
    // para lo accesorio/ambiguo). La CARPETA (buzón de primer nivel del Inbox) NUNCA se toca; las
    // subcarpetas vacías las poda podarVaciosInbox tras la pasada.
    const aReciclar = borrarCatalogados ? [] : [...unidad.rutas];
    if (unidad.carpeta) {
        for (const r of unidad.rutas) aReciclar.push(...await rutasPortadasCandidatas(unidad.carpeta, r));
        // Drop puntual (no colección): sidecars sueltos (.txt/.url…) de la raíz de la carpeta.
        // CRÍTICO: NUNCA reciclar un documento bibliográfico válido (.pdf/.epub/imagen). Una obra
        // multivolumen reparte N tomos VÁLIDOS en la MISMA carpeta y se catalogan en unidades
        // distintas: retirar "todo lo que no sea metadato" se llevaba los tomos 2..N aún sin
        // procesar al limpiar el tomo 1 (pérdida de datos). Solo extensiones NO bibliográficas.
        if (!unidad.conservarCarpeta) {
            let entradas; try { entradas = await fs.readdir(unidad.carpeta, { withFileTypes: true }); } catch { entradas = []; }
            for (const e of entradas) {
                // NUNCA reciclar material CONSERVABLE (audio…): se deja intacto (lo protege .noborrar).
                // NI la GUÍA de la carpeta: es la instrucción que siguen los documentos que aún quedan por procesar.
                // Incidente real (14-sep): en «2DArtist_2012.collection» (revistas, sin colección de carpeta) la guía
                // se recicló tras ingerir el PRIMER número, y los seis siguientes, sin cabecera ni pista de tipo, crearon
                // cada uno su propia «cabecera» con el nombre del fichero. La guía se va con la carpeta al disolverla.
                if (e.name === NOMBRE_GUIA) continue;
                if (e.isFile() && !soloMetadatos(e.name) && !esValida(e.name) && !esConservable(e.name)) aReciclar.push(path.join(unidad.carpeta, e.name));
            }
        }
    }
    if (aReciclar.length) await reciclar(aReciclar, path.basename(unidad.rutas[0]));
    // Borrado permanente de los originales ya catalogados (su copia íntegra vive en el árbol CDU y
    // el documento en Mongo): redundantes → no se reciclan, se eliminan.
    if (borrarCatalogados) {
        for (const r of unidad.rutas) {
            await fs.chmod(r, 0o666).catch(() => {});
            await fs.rm(r, { force: true }).catch(() => {});
        }
    }
    // Sidecars de override (.meta.json) ya consumidos: el fichero que acompañaban abandona el Inbox,
    // así que se eliminan (son instrucciones, no datos) para no dejarlos huérfanos en la raíz.
    for (const r of unidad.rutas) {
        const sinExt = path.join(path.dirname(r), path.basename(r, path.extname(r)));
        for (const meta of [r + '.meta.json', sinExt + '.meta.json']) await fs.rm(meta, { force: true }).catch(() => {});
    }
}

async function procesarUnidad(unidad) {
    const etiqueta = `${path.basename(unidad.rutas[0])}${unidad.rutas.length > 1 ? ` (+${unidad.rutas.length - 1})` : ''}`;
    // Ya OMITIDO antes (DRM/formato): se dejó en el Inbox intacto; no reintentar leerlo en cada escaneo.
    if (unidad.rutas.every((r) => _omitidos.has(r))) return 'omitido';
    let contexto = unidad.esImagenes ? { ubicacion: UBICACION_INBOX } : {};
    // Drop por carpeta: ligar el recurso a la colección (nombre de carpeta) y autonumerar la serie.
    if (unidad.coleccion) { contexto.coleccion = unidad.coleccion; contexto.serieAuto = true; }
    if (unidad.obra) contexto.obra = unidad.obra; // tomo de obra multivolumen
    // PERFIL de ingesta: pistas de los `_guia.json` (sesga tipo/APIs/prompts, T4). Solo rellena huecos; la
    // colección/obra REAL del drop manda sobre la pista (ver aplicarPerfilAContexto).
    // HEREDADO, no solo el de la carpeta: se sube desde la carpeta del FICHERO hasta la raíz del Inbox y cada
    // pista la da la guía más cercana. El agente de estructura reparte el significado por niveles —en
    // «…/Cambridge.History.Collection/American History/…» la SERIE está dos niveles arriba y la MATERIA justo
    // encima— y un libro necesita las dos. Leyendo solo su carpeta perdía la serie.
    // Se parte de la carpeta del fichero (la más específica: recopilarDocumentos baja varios niveles, así que
    // puede estar por debajo de unidad.carpeta); en las unidades-carpeta (transmedia, software…) su primera
    // «ruta» ES la carpeta.
    {
        const primera = unidad.rutas?.[0];
        const desde = primera && primera !== unidad.carpeta ? path.dirname(primera) : unidad.carpeta;
        if (desde) {
            const perfil = await perfilHeredado(desde, INBOX).catch(() => ({}));
            if (Object.keys(perfil).length) contexto = aplicarPerfilAContexto(contexto, perfil);
        }
    }
    // PATRÓN DE NOMBRES: se lee de la carpeta REAL del fichero (donde vive el _guia.json con el patrón), para que
    // aplique aunque la unidad sea un documento suelto de una carpeta guiada. Lo aplica el orquestador FICHERO A
    // FICHERO (extraerCamposPorPatron, validado): un ISBN/año/autor inverosímil se descarta para ese fichero.
    if (unidad.rutas && unidad.rutas[0]) {
        const gPat = await leerGuia(path.dirname(unidad.rutas[0])).catch(() => null);
        if (gPat && gPat.patron) contexto.patronNombre = gPat.patron;
    }
    // PISTA DE RUTA: los nombres de las carpetas contenedoras (p. ej. «PSEUDOCIENCIAS / BIBLIOTECA DE
    // RELIGION») orientan la MATERIA/CDU. Viaja como pista en el perfil → prompts de IA (y clasificador CDU);
    // la realidad (ISBN/Fichero/CIP) sigue mandando. Se captura al procesar, ANTES de que el fichero salga
    // del Inbox — así, aunque luego se aplane/explote la carpeta, la pista ya viajó con el documento.
    if (unidad.rutas[0]) {
        const rel = path.relative(INBOX, path.dirname(unidad.rutas[0]));
        if (rel && !rel.startsWith('..')) contexto.perfil = { ...(contexto.perfil || {}), materia_ruta: rel.split(path.sep).join(' / ') };
    }
    // Portada pre-extraída en covers/ (si existe): candidata para la resolución de portada.
    if (!unidad.esImagenes && unidad.carpeta) {
        const portadaLocal = await buscarPortadaPreextraida(unidad.carpeta, unidad.rutas[0]);
        if (portadaLocal) contexto.portadaLocal = portadaLocal;
    }
    // METADATOS .opf (Calibre) hermano del fichero: se EXAMINAN AHORA para catalogar el documento que referencian
    // — aportan título/autor/editorial/colección/ISBN/sinopsis (el orquestador los aplica sin pisar lo del propio
    // fichero) y —clave— la PORTADA real que referencian (la que el escaneador dejó aparte y la ingesta ignoraba).
    if (!unidad.esImagenes && unidad.rutas[0]) {
        const opf = await buscarOpfHermano(unidad.rutas[0]);
        if (opf) {
            const meta = await leerOPF(opf);
            if (opfEsSignificativo(meta)) {
                contexto.opfMeta = meta;
                if (!contexto.portadaLocal && meta.cover_path && await existeRuta(meta.cover_path)) contexto.portadaLocal = meta.cover_path;
            }
        }
    }
    try {
        const r = await ingestarRecurso({ rutas: unidad.rutas, contexto });
        // Duplicado: el servicio ya dispuso del fichero (reciclado si idéntico por hash, o a
        // Cuarentena/duplicados si el contenido difiere). No hay nada que copiar ni limpiar.
        if (r.duplicado) {
            // El servicio YA dispuso del fichero entrante; etiquetar por `accion` (no inventar Cuarentena):
            //   borrado/restaurado = duplicado IDÉNTICO por hash (ya NO está en el Inbox; NO es Cuarentena);
            //   cuarentena         = mismo identificador pero CONTENIDO distinto → Cuarentena/duplicados.
            const MAPA = {
                borrado:    ['♻️', 'idéntico (mismo hash) → borrado', 'reciclado'],
                restaurado: ['♻️', 'fichero ausente restaurado con el entrante', 'reciclado'],
                reciclado: ['♻️', 'versión ANTERIOR de un documento cuyo fichero se modificó → Papelera', 'reciclado'],
                cuarentena: ['⚠️', 'contenido distinto → Cuarentena/duplicados', 'duplicado'],
            };
            const [ic, txt, cat] = MAPA[r.accion] || ['⚠️', `duplicado (${r.accion || '?'})`, 'duplicado'];
            console.log(`  ${ic}  ${etiqueta} → ${txt}; ya catalogado: ${r._id}.`);
            return cat;
        }
        console.log(`  ✅ ${etiqueta} → ${r.operacion} (${r.estado}) · ${r.rutaWeb}`);
        // SOLO se borra del Inbox si la copia al árbol CDU se verificó íntegra (tamaño origen ===
        // destino). Si no, se conserva el original para no perder datos; el próximo escaneo lo
        // reintentará (la copia es idempotente: sobrescribe el destino corrupto).
        if (r.copiaIntegra) {
            // Éxito VERIFICADO (copia íntegra en CDU + documento insertado en Mongo): el original del
            // Inbox es redundante → BORRADO PERMANENTE (no inflamos la Papelera con copias seguras).
            await limpiarInbox(unidad, { borrarCatalogados: !!r._id });
            if (r.operacion === 'version_anadida') return 'version';   // otro formato/escaneo → a la ficha existente
            return r.operacion === 'actualizacion' ? 'actualizado' : 'nuevo';
        } else {
            console.error(`  ⛔ ${etiqueta}: copia a CDU NO verificada → se CONSERVA el original en el Inbox (se reintentará).`);
            return 'conservado';
        }
    } catch (e) {
        if (e.tipo === 'omitir') {
            // No se puede (ni se debe) procesar todavía (DRM, formato sin tratamiento): NO se borra, NO va a
            // Cuarentena. Se DEJA en el Inbox intacto; se marca su carpeta con .noborrar (para el recolector)
            // y su ruta como omitida (para no reintentar en cada escaneo).
            for (const r of unidad.rutas) _omitidos.add(r);
            if (unidad.carpeta) await depositarTestigo(unidad.carpeta, e.message || 'formato no procesable');
            console.warn(`  🚫 ${etiqueta} → OMITIDO (se deja en el Inbox): ${e.message}`);
            return 'omitido';
        } else if (e.tipo === 'infraestructura' || esFalloDeConexionMongo(e)) {
            // `esFalloDeConexionMongo`: un error CRUDO del driver no trae `.tipo`, así que caía en el `else`
            // final y el fichero se archivaba como «sin identificar» —un juicio sobre su contenido— cuando en
            // realidad no se había podido ni consultar la BD. Pasó con 17 unidades seguidas («Topology is
            // closed»): 16 cbz recién empaquetados a Cuarentena. A Reintentos, que es reversible.
            const destino = await enviarAReintentos(unidad.rutas, {
                error: { tipo: e.tipo, mensaje: e.message },
                documento: e.documentoParcial || null,
            });
            console.error(`  🔁 ${etiqueta} → Reintentos (${e.message})`);
            await limpiarInbox(unidad); // sacar del Inbox para no reprocesar en bucle
            return 'reintento';
        } else if (e.tipo === 'drm') {
            // Fichero CIFRADO con DRM: no se puede leer y reintentarlo no cambia nada → Cuarentena/drm, donde se busca
            // y sube una copia sin DRM (decisión del usuario, 22-dic). Su carpeta pudo quedar con el testigo .noborrar
            // que se ponía cuando el DRM se dejaba en el Inbox: si el testigo era por el DRM, se retira (si queda
            // otro material conservable, protegerConservables lo vuelve a marcar).
            await enviarADrm(unidad.rutas, { titulo: etiqueta, mensaje: e.message });
            // En su carpeta de unidad y en la del propio fichero (el testigo pudo ponerse en cualquiera de las dos).
            const carpetas = new Set([unidad.carpeta, ...unidad.rutas.map((r) => path.dirname(r))].filter(Boolean));
            for (const c of carpetas) await retirarTestigoDrm(c);
            console.error(`  🔐 ${etiqueta} → Cuarentena/drm (${e.message})`);
            return 'drm';
        } else if (e.tipo === 'ilegible') {
            // Fichero estructuralmente dañado (EPUB/PDF corrupto): no es cuestión de catalogación
            // manual sino de conseguir una COPIA SANA → Cuarentena/ilegibles (depósito con sidecar);
            // se reemplaza desde el panel buscando una copia. Igual que los fantasmas de 0 bytes.
            await enviarAIlegibles(unidad.rutas, { titulo: etiqueta, mensaje: e.message });
            console.error(`  📛 ${etiqueta} → Cuarentena/ilegibles (ilegible: ${e.message})`);
            return 'ilegible';
        } else {
            // identificación imposible u otro error no recuperable → Cuarentena (manual).
            await enviarACuarentena(unidad.rutas, { error: { tipo: e.tipo || 'desconocido', mensaje: e.message } });
            console.error(`  🚫 ${etiqueta} → Cuarentena (${e.message})`);
            // La carpeta (buzón de primer nivel) no se borra; sus subcarpetas vacías las poda el barrido.
            return 'cuarentena';
        }
    }
}

// Resumen legible de un lote del Vigilante (solo categorías con cuenta). Lleva 📊 → visible en modo simple.
function resumenLote(t, totalUnidades) {
    const orden = [['nuevo', '✅ nuevos'], ['actualizado', '♻️ actualizados'], ['version', '🔗 versiones añadidas a su ficha'], ['reciclado', '⏭️ duplicados idénticos'],
        ['duplicado', '⚠️ duplicados a Cuarentena'], ['cuarentena', '🚫 sin identificar'], ['ilegible', '📛 ilegibles'],
        ['drm', '🔐 con DRM a Cuarentena'],
        ['omitido', '🚫 omitidos (DRM/audio/formato) — se dejan en el Inbox'],
        ['reintento', '🔁 a Reintentos'], ['conservado', '⛔ conservados (copia no íntegra)']];
    const partes = orden.filter(([k]) => t[k]).map(([k, lab]) => `${lab}: ${t[k]}`);
    return `📊 Lote terminado: ${totalUnidades} unidad(es) — ${partes.length ? partes.join(' · ') : 'sin cambios'}`;
}

// Formatos comprimidos GENÉRICOS que se EXPANDEN como si fueran una CARPETA (misma lógica de drop):
// imágenes sueltas → un libro escaneado; varios documentos → colección; "Vol N" → obra. NO incluye
// .cbz/.cbr/.cb7 (cómics = UN documento) ni .epub (es un zip, pero es un libro).
// bsdtar (libarchive) los lee todos (C plano, apto Atom): ZIP/RAR/RAR5/7z e ISO9660 (.iso → imagen de
// disco de una colección/escaneo, se expande igual que un .zip). Se recicla el original tras expandir.
// Contenedores que bsdtar SÍ sabe abrir → su defecto es EXPANDIR (comportamiento histórico).
// La familia TAR va incluida: bsdtar (libarchive) la abre NATIVAMENTE —detecta la compresión sola—, así que
// solo faltaba reconocerla. Sin ella, «The Mammoth Book of Tasteless Jokes.tgz» era INVISIBLE: ni se expandía
// (no estaba aquí) ni se catalogaba (no está en EXT_VALIDAS). Ni ficha, ni contenido, ni rastro.
// La lista de contenedores (abribles y OPACOS) y su acción por defecto viven en utils/contenedores.js: el explorador
// del Inbox del panel usa la misma (L-8, encargo 12 de BiblioLud).
/** Nombre base sin la extensión de contenedor (soporta «.tar.gz» → «X», no «X.tar»). */
const baseSinContenedor = (n) => {
    const x = extContenedor(n);
    return (x && n.toLowerCase().endsWith(x) ? n.slice(0, -x.length) : path.basename(n, path.extname(n))).trim() || 'archivo';
};
// VENTANA DE DECISIÓN de un contenedor sin acción explícita en la guía (ver expandirComprimidos): tiempo que
// se espera a que elijas en el Inspector antes de expandirlo por defecto. Sin ella, con el vigilante activo el
// .iso/.rar se expandía en el primer escaneo y la acción del Inspector era inalcanzable.
//   0 → expandir de inmediato (comportamiento histórico)   ·   -1 → nunca expandir sin decisión explícita
const CONTENEDOR_ESPERA_MS = Number(process.env.CONTENEDOR_ESPERA_MS ?? 300000);   // 5 min por defecto
const esperandoDecision = new Set();   // contenedores ya anunciados (para no repetir el aviso en cada escaneo)
const rutaExiste = (p) => fs.access(p).then(() => true).catch(() => false);

/**
 * PRE-PASO del Inbox: expande los comprimidos (.zip) SUELTOS de la raíz a una CARPETA del mismo nombre,
 * para que listarUnidades los trate IGUAL que un drop de carpeta (imágenes→libro escaneado, varios docs→
 * colección, "Vol N"→obra). El zip original se RECICLA (nunca se borra). Un zip corrupto → Cuarentena/
 * ilegibles. Aplana un único directorio raíz (evita Inbox/<base>/<base>/… y que las imágenes queden anidadas).
 */
// Devuelve los comprimidos que NO se pudieron abrir: [{ ruta, motivo }] (PreProceso los retiene con su carpeta).
// `opts.enPreproceso`: el que no se abre se queda donde está (en el Inbox se aparta a PreProceso).
export async function expandirComprimidos(dir = INBOX, nivel = 6, opts = {}) {   // la usa también preproceso.js
    const noExpandidos = [];
    if (nivel < 0) return noExpandidos;
    if (carpetaReservada(dir)) return noExpandidos;   // en revisión en el panel (L-14): no se abre nada dentro
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return noExpandidos; }
    // RECURSIVO: un contenedor DENTRO de una carpeta-drop también se abre. Antes solo se miraba la raíz del
    // Inbox, así que «Mammoth Books/The Mammoth Book of Tasteless Jokes.tgz» no se tocaba NUNCA y sus libros
    // no llegaban al catálogo. Se recurre ANTES de procesar esta carpeta, para que al clasificar el drop su
    // contenido ya esté expandido. Las carpetas marcadas «intacta/software/omitir» NO se tocan: ahí el usuario
    // ha dicho explícitamente que el bloque se conserva tal cual.
    for (const sub of entradas) {
        if (!sub.isDirectory() || ignorarEntrada(sub.name)) continue;
        const rutaSub = path.join(dir, sub.name);
        const g = await leerGuia(rutaSub);
        // NO se pre-expanden los comprimidos de una carpeta marcada «empaquetar»: el empaquetador los abre él
        // mismo (a un temporal, sin dejar rastro). Pre-expandirlos dejaba el contenido UN NIVEL MÁS ABAJO —
        // cada .rar en su propia carpeta— y entonces `imagenesDe`, que mira los ficheros DIRECTOS, no
        // encontraba ninguna lámina: cientos de carpetas creadas y ningún cbz.
        if (['intacta', 'software', 'omitir', 'empaquetar'].includes(g?.accion)) continue;
        noExpandidos.push(...await expandirComprimidos(rutaSub, nivel - 1, opts));
    }
    // ACCIÓN POR FICHERO elegida en el Inspector (guía de la carpeta): un contenedor complejo NO se puede
    // adivinar. El MISMO .iso puede ser un archivo de documentos (→ abrir) o una enciclopedia/instalador de
    // software (→ INTACTO): abrir este último metía cientos de vídeos y recursos como fichas sueltas. Por
    // defecto se sigue expandiendo (comportamiento histórico); el humano decide lo contrario en el Inspector.
    const guiaRaiz = await leerGuia(dir);
    for (const e of entradas) {
        if (!e.isFile() || ignorarEntrada(e.name)) continue;
        if (!esContenedor(e.name)) continue;
        const zip = path.join(dir, e.name);
        const spec = guiaRaiz?.archivos?.[e.name] || {};
        const decidido = spec.accion || (spec.omitir ? 'omitir' : null);   // null = el usuario aún no ha dicho nada
        if (decidido === 'omitir') {
            if (!omitidasGuia.has(zip)) { omitidasGuia.add(zip); console.log(`  ⏭️  ${e.name}: OMITIR (guía) — no se cataloga.`); }
            continue;
        }
        if (await verificarEstabilidad([zip]) !== 'estable') {   // no tocar un contenedor a medio copiar
            console.log(`  ⏳ ${e.name}: comprimido aún copiándose; se tratará en el próximo escaneo.`);
            continue;
        }
        // VENTANA DE DECISIÓN. Sin esto, la acción del Inspector era INALCANZABLE: con el vigilante activo el
        // contenedor se expandía en el primer escaneo tras el drop, así que cuando ibas a «inspeccionar antes»
        // el fichero ya no existía (era una carpeta) y solo podías marcar el resultado ya expandido. Ahora, si
        // NO hay decisión explícita, se espera CONTENEDOR_ESPERA_MS a que la tomes; pasada la ventana se expande
        // (comportamiento histórico → la ingesta desatendida sigue funcionando sola).
        //   ·  0  → expandir de inmediato (como antes)     · -1 → NUNCA expandir sin decisión explícita
        const porDefecto = defectoContenedor(e.name);   // opaco (.nrg/.ipa/.dmg…) → software; abrible → expandir
        if (!decidido && CONTENEDOR_ESPERA_MS !== 0) {
            const edad = await fs.stat(zip).then((s) => Date.now() - (s.mtimeMs || 0)).catch(() => Infinity);
            if (CONTENEDOR_ESPERA_MS < 0 || edad < CONTENEDOR_ESPERA_MS) {
                if (!esperandoDecision.has(zip)) {
                    esperandoDecision.add(zip);
                    const cuanto = CONTENEDOR_ESPERA_MS < 0 ? 'indefinidamente' : `${Math.round(CONTENEDOR_ESPERA_MS / 60000)} min`;
                    const dice = porDefecto === 'software' ? 'se guardará INTACTO (1 registro)' : 'se abrirá';
                    console.log(`  🤔 «${e.name}»: contenedor — esperando ${cuanto} tu decisión en el Inspector (📂 abrir y catalogar dentro · 💿 software intacto · ⏭️ omitir).${CONTENEDOR_ESPERA_MS < 0 ? '' : ` Si no dices nada, ${dice}.`}`);
                }
                continue;
            }
            console.log(`  ⌛ «${e.name}»: sin decisión en la ventana → ${porDefecto === 'software' ? 'se guarda INTACTO' : 'se abre'} (por defecto).`);
        }
        const accion = decidido || porDefecto;
        esperandoDecision.delete(zip);   // se actúa: deja de estar «a la espera» (y no crece el Set sin fin)
        const base = baseSinContenedor(e.name);
        if (accion === 'software') {
            await guardarComoSoftware(dir, e.name, zip, base, 'SOFTWARE (guía)');
            continue;
        }
        // Un fallo anterior no se reintenta en cada pasada: espera REINTENTO_EXPANDIR_MS, o a que el fichero cambie
        // (lo sustituyes por una copia buena). Mientras, sigue contando como «no expandido» (PreProceso lo retiene).
        const firmaZip = await fs.stat(zip).then((s) => `${s.size}:${s.mtimeMs}`).catch(() => '');
        const fallo = fallosExpandir.get(zip);
        if (fallo && fallo.firma === firmaZip && (fallo.permanente || Date.now() - fallo.t < REINTENTO_EXPANDIR_MS)) {
            noExpandidos.push({ ruta: zip, motivo: fallo.motivo });
            continue;
        }
        const r = await expandirUno(dir, e.name, zip, base, { decidido, nivel, opts });
        if (r.ok) {
            fallosExpandir.delete(zip);
            noExpandidos.push(...r.anidados);
            continue;
        }
        // NO SE PUDO ABRIR → nunca a Cuarentena como «dañado» ni a la Papelera (regla del usuario, 15-nov: «si no se
        // puede descomprimir, se queda en PreProceso, con su mensaje de error»). Medido: SCIENCE.zip, DIY.zip,
        // ANTHOLOGIES.zip y NEWS.zip, sanos, acabaron en Cuarentena/ilegibles porque el extractor tenía 5 minutos.
        console.warn(`  ⚠️  No se pudo abrir «${e.name}»: ${r.motivo}`);
        // SE QUEDA EN SU SITIO, con su aviso al lado, conservando su ubicación en el árbol (regla del usuario, 17-nov;
        // desde el Inbox, a PreProceso con la misma ruta). Es un pendiente, pero ya solo se retiene ÉL: PreProceso
        // pasa una unidad por libro o comprimido, no por carpeta, así que sus hermanos siguen al Inbox (16-nov: un
        // .rar dañado retenía los 530 libros de «500+ Electrical Engineering Books»). Un error del propio
        // comprimido (dañado, contraseña, incompleto, atascado) no se reintenta hasta que el fichero cambie; uno
        // pasajero (sin espacio en disco), cada REINTENTO_EXPANDIR_MS.
        const donde = await apartarNoExpandido(zip, r.motivo, { ...opts, transitorio: !!r.transitorio });
        fallosExpandir.set(donde, { firma: firmaZip, t: Date.now(), motivo: r.motivo, permanente: !r.transitorio });
        noExpandidos.push({ ruta: donde, motivo: `comprimido que no se pudo abrir: ${r.motivo}` });
    }
    return noExpandidos;
}

// ANTIGUA carpeta de apartados (16-nov). Desde el 17-nov un comprimido que no se puede abrir se queda en su sitio;
// PreProceso devuelve lo que quedara aquí a su ruta original (preproceso · devolverApartados).
export const CARPETA_NO_DESCOMPRIMIDOS = '_No se pudo descomprimir';

// Comprimidos que no se pudieron abrir: ruta → { firma (tamaño:mtime), t, motivo }. En memoria.
const fallosExpandir = new Map();
const REINTENTO_EXPANDIR_MS = 6 * 60 * 60 * 1000;
const DIR_PREPROCESO = resolver(process.env.PATH_PREPROCESO, 'PreProceso');
// Margen de disco para abrir un comprimido: su tamaño × 1,2 + 2 GB (lo extraído ocupa como poco lo comprimido; las
// imágenes y los PDF apenas comprimen). Sin espacio, bsdtar se quedaría a medias con el disco lleno.
const MARGEN_DISCO_BYTES = 2 * 1024 * 1024 * 1024;
const avisoNoExpandido = (nombre) => `.NO_SE_PUDO_DESCOMPRIMIR - ${nombre}.txt`;
const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/**
 * NO se abre: se conserva INTACTO y se cataloga como UN registro. Se envuelve en su propia carpeta con una guía
 * `accion:'software'` → lo recoge la unidad esSoftware (ingestarSoftware: copia verbatim en bloque + 1 documento
 * naturaleza:'software'). Reutiliza toda la maquinaria existente.
 */
async function guardarComoSoftware(dir, nombre, zip, base, porque) {
    const dirSw = await nombreLibre(dir, base);
    try {
        await fs.mkdir(dirSw, { recursive: true });
        await fs.rename(zip, path.join(dirSw, nombre));
        await escribirGuia(dirSw, { accion: 'software' });
        await fs.rm(path.join(dir, avisoNoExpandido(nombre)), { force: true }).catch(() => {});
        console.log(`  💿 «${nombre}»: ${porque} — se conserva INTACTO, sin abrir → 1 registro.`);
        return true;
    } catch (err) {
        console.warn(`  ⚠️  No se pudo preparar «${nombre}» como software: ${err.message} (se conserva).`);
        await retirarCarpeta(dirSw, 'software-prep-fallido');
        return false;
    }
}

/** Bytes libres en el disco de `dir`, o null si no se puede saber (Node sin fs.statfs). */
async function espacioLibre(dir) {
    if (typeof fs.statfs !== 'function') return null;
    try { const s = await fs.statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

// `entradasQueFaltan` vive en utils/extraer-archivo.js: la usan también las utilidades del Inbox (encargo 23, X-5).

/**
 * Abre UN comprimido junto a sí mismo. Devuelve { ok:true, anidados } (anidados = los comprimidos de DENTRO que a su
 * vez no se pudieron abrir) o { ok:false, motivo } — y entonces el comprimido sigue intacto donde estaba.
 *   1. Lo LISTA sin abrirlo: si ni eso se puede, está dañado o incompleto.
 *   2. Solo imágenes → es un cómic/libro de láminas: .cbz/.cbr/.cb7 sin abrirlo (utils/comprimido-imagenes.js). Un zip
 *      de láminas demasiado grande para un cbz se abre y su carpeta se guía «empaquetar» (tomos de CBZ_MAX_BYTES).
 *   3. Comprueba que hay ESPACIO.
 *   4. Extrae a un temporal oculto, sin tope de tiempo mientras avance (utils/extraer-archivo.js).
 *   5. VERIFICA que salieron todos los ficheros que lista. Solo entonces el original va a la Papelera.
 *   6. Abre en la MISMA pasada los comprimidos anidados (un zip de 30 GB con zips dentro).
 */
async function expandirUno(dir, nombre, zip, base, { decidido, nivel, opts }) {
    const bytesZip = await fs.stat(zip).then((s) => s.size).catch(() => 0);

    let entradas;
    try { entradas = await listarComprimido(zip); }
    catch (err) { return { ok: false, motivo: `no se puede leer ni su índice (¿dañado o incompleto?): ${err.message}` }; }

    // CD de un programa / CD que acompaña a un libro (AUTORUN.INF en la raíz y casi ningún documento): no se abre, se
    // guarda intacto como software (regla del usuario, 16-nov: Floyd «Electronic Devices CC 7e.iso»).
    if (!decidido && esCdDePrograma(entradas)) {
        return (await guardarComoSoftware(dir, nombre, zip, base, 'CD de programa (AUTORUN.INF)'))
            ? { ok: true, anidados: [] }
            : { ok: false, motivo: 'es un CD de programa, pero no se pudo preparar como software' };
    }

    // Si TÚ dijiste «abrir» en el Inspector, se abre aunque sean láminas.
    let empaquetar = false;
    if (!decidido && esComprimidoDeImagenes(entradas)) {
        const dest = destinoComic(nombre, bytesZip);
        if (dest?.ext) {
            const nuevo = await nombreLibre(dir, base + dest.ext);
            try {
                await fs.rename(zip, nuevo);
                await fs.rm(path.join(dir, avisoNoExpandido(nombre)), { force: true }).catch(() => {});
                console.log(`  🖼️  «${nombre}»: solo imágenes → «${path.basename(nuevo)}» (un cómic / libro de láminas; no se abre).`);
                return { ok: true, anidados: [] };
            } catch (err) {
                return { ok: false, motivo: `es un libro de láminas pero no se pudo renombrar a ${dest.ext}: ${err.message}` };
            }
        }
        empaquetar = Boolean(dest?.empaquetar);
    }

    const libre = await espacioLibre(dir);
    const necesita = Math.ceil(bytesZip * 1.2) + MARGEN_DISCO_BYTES;
    if (libre != null && libre < necesita) {
        return { ok: false, transitorio: true, motivo: `no hay espacio para abrirlo (necesita ~${gb(necesita)}, quedan ${gb(libre)}). Se reintentará` };
    }

    // El destino se crea JUNTO al contenedor (no siempre en la raíz del Inbox): así lo expandido queda dentro de su
    // drop y se clasifica con él.
    let destino = path.join(dir, base);
    for (let i = 2; await rutaExiste(destino); i++) destino = path.join(dir, `${base} (${i})`);
    const tmp = path.join(dir, `.expand-${Date.now()}`);   // oculto → ignorarEntrada lo salta
    const inicio = Date.now();
    if (bytesZip > 1024 ** 3) console.log(`  📦 «${nombre}» (${gb(bytesZip)}): abriendo… (puede tardar; no se interrumpe mientras avance)`);
    try {
        await fs.mkdir(tmp, { recursive: true });
        await extraerComprimido(zip, tmp);                   // bsdtar (zip/rar/7z) → al temporal
        // Verificación: CADA entrada que lista el comprimido existe en lo extraído (fichero o carpeta). Antes se
        // contaban ficheros, y un ISO lista también «.» (su raíz) y carpetas sin «/»: «salieron 450 de 451» en
        // ISOs sanos (16-nov). Con lsar los nombres no son fiables, así que solo con bsdtar. Un fallo a medias no
        // debe llevar el original a la Papelera.
        if (entradas.por === 'bsdtar') {
            const faltan = await entradasQueFaltan(tmp, entradas);
            if (faltan.length) {
                throw new Error(`extracción incompleta: faltan ${faltan.length} de ${ficherosDelListado(entradas).length} (${faltan.slice(0, 3).map((f) => `«${f}»`).join(', ')}${faltan.length > 3 ? '…' : ''})`);
            }
        }
        // Aplanar: si el zip contiene UN único directorio de nivel superior, usar SU contenido como raíz.
        const top = (await fs.readdir(tmp, { withFileTypes: true })).filter((d) => !ignorarEntrada(d.name));
        const raiz = (top.length === 1 && top[0].isDirectory()) ? path.join(tmp, top[0].name) : tmp;
        await fs.rename(raiz, destino);
        if (raiz !== tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    } catch (err) {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        return { ok: false, motivo: err.message };
    }
    if (empaquetar) {
        await escribirGuia(destino, { accion: 'empaquetar', alcance: 'todo', perfil: { origen: 'comprimido' } });
        console.log(`  🖼️  «${nombre}»: libro de láminas de ${gb(bytesZip)} (demasiado para un solo cbz) → se empaquetará en tomos.`);
    }
    await reciclar([zip], 'comprimido-expandido');       // política nunca-borrar: zip → Papelera
    // Si la Papelera no lo pudo copiar entero, el original se CONSERVA… y la siguiente pasada lo volvería a abrir
    // («X (2)»). Se aparta con un nombre oculto, que nada procesa ni borra (viaja con su carpeta).
    if (await rutaExiste(zip)) await fs.rename(zip, path.join(dir, `.ya-expandido - ${nombre}`)).catch(() => {});
    await fs.rm(path.join(dir, avisoNoExpandido(nombre)), { force: true }).catch(() => {});
    const min = Math.round((Date.now() - inicio) / 60000);
    console.log(`  📦 «${nombre}» expandido → carpeta «${path.basename(destino)}»${min ? ` (${min} min)` : ''} (se cataloga como drop de carpeta).`);
    // Comprimidos ANIDADOS: se abren ya, no en otra pasada. Si no, PreProceso inspeccionaba el árbol con zips cerrados
    // dentro y los pasaba así al Inbox.
    const anidados = await expandirComprimidos(destino, nivel - 1, opts);
    return { ok: true, anidados };
}

/** Ruta relativa de `abs` dentro de PreProceso o del Inbox (lo primero que case); si ninguno, su nombre. */
function relEnEntrada(abs) {
    for (const raiz of [DIR_PREPROCESO, INBOX]) {
        const rel = path.relative(raiz, abs);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    }
    return path.basename(abs);
}

/**
 * Un comprimido que no se pudo abrir. Nunca a la Papelera ni a Cuarentena (regla del usuario, 15-nov), y siempre con un
 * aviso al lado que dice el error. Se queda DONDE ESTÁ, conservando su ubicación en el árbol (17-nov); si estaba en el
 * Inbox, pasa a PreProceso con su misma ruta (en el Inbox se catalogaría como un .zip opaco). Devuelve dónde quedó.
 * `opts.transitorio`: el fallo es pasajero (sin espacio) y se reintentará solo.
 */
async function apartarNoExpandido(zip, motivo, opts) {
    const nombre = path.basename(zip);
    const rel = relEnEntrada(zip);
    let destino = null;
    if (!opts.enPreproceso) destino = path.join(DIR_PREPROCESO, rel);

    let donde = zip;
    if (destino) {
        destino = await destinoLibre(destino);
        try {
            await moverArbol(zip, destino);
            donde = destino;
            await fs.rm(path.join(path.dirname(zip), avisoNoExpandido(nombre)), { force: true }).catch(() => {});
            console.warn(`     → a «PreProceso/${path.relative(DIR_PREPROCESO, destino)}» (su misma ruta), con el error al lado. No se cataloga ni se borra; el resto de su carpeta sigue su camino.`);
        } catch (err) {
            if (opts.enPreproceso) {
                console.warn(`     → no se pudo apartar (${err.message}): se queda donde está, con su aviso.`);
            } else {
                // Desde el Inbox, antes que dejarlo allí (se catalogaría como un .zip opaco), a Cuarentena, que también
                // lo conserva entero.
                console.warn(`     → no se pudo apartar a PreProceso (${err.message}) → Cuarentena/ilegibles (se conserva).`);
                await enviarAIlegibles([zip], { titulo: nombre, mensaje: `comprimido no extraíble: ${motivo}` });
                return zip;
            }
        }
    }
    const transitorio = !!opts.transitorio;
    const texto = [
        `NO SE PUDO DESCOMPRIMIR · «${path.basename(donde)}»`,
        '',
        `Fecha: ${new Date().toLocaleString('es-ES')}`,
        `Tamaño: ${gb(await fs.stat(donde).then((s) => s.size).catch(() => 0))}`,
        `Estaba en: ${rel}`,
        '',
        `Error: ${motivo}`,
        '',
        'Qué pasa: se queda aquí, en su sitio y sin abrir; el resto de su carpeta sigue al Inbox. No se cataloga, no va a la Papelera ni a Cuarentena.',
        transitorio
            ? `Se reintenta solo cada ${Math.round(REINTENTO_EXPANDIR_MS / 3600000)} h, o en cuanto el fichero cambie. Si el error es de espacio, libera disco.`
            : 'Qué hacer: si está dañado o incompleto, sustitúyelo aquí mismo por una copia buena (al cambiar el fichero se reintenta solo), o sácalo si no lo quieres.',
        'Este aviso se puede borrar.',
    ].join('\n') + '\n';
    await fs.writeFile(path.join(path.dirname(donde), avisoNoExpandido(path.basename(donde))), texto).catch(() => {});
    return donde;
}

// Nombre libre en `dir` a partir de `nombre` (evita pisar; añade « (2)», « (3)»…).
async function nombreLibre(dir, nombre) {
    const ext = path.extname(nombre), base = path.basename(nombre, ext);
    let destino = path.join(dir, nombre);
    for (let i = 2; await rutaExiste(destino); i++) destino = path.join(dir, `${base} (${i})${ext}`);
    return destino;
}

// ¿Un FICHERO suelto ya terminó de copiarse? (mismo criterio que carpetaEstable pero por tamaño+mtime): un
// audio monolítico grande tarda en copiarse; moverlo a medias sería un error. Estable si (a) nada se tocó en
// la ventana, o (b) el tamaño no cambió respecto al escaneo anterior durante CARPETA_ESTABLE_MS.
const huellaFicheros = new Map(); // ruta → { tam, desde }
async function ficheroEstable(abs) {
    let st;
    try { st = await fs.stat(abs); } catch { return false; }
    if (!st.isFile() || st.size === 0) return false;
    const ahora = Date.now();
    if (ahora - (st.mtimeMs || 0) >= CARPETA_ESTABLE_MS) { huellaFicheros.set(abs, { tam: st.size, desde: st.mtimeMs || 0 }); return true; }
    const previo = huellaFicheros.get(abs);
    if (!previo || previo.tam !== st.size) { huellaFicheros.set(abs, { tam: st.size, desde: ahora }); return false; }
    return ahora - previo.desde >= CARPETA_ESTABLE_MS;
}

// PRE-PASO del Inbox: un audio MONOLÍTICO suelto en la RAÍZ (un fichero = un audiolibro entero) NO lo cataloga
// el pipeline por-fichero (detectarTipo='desconocido') → antes se ignoraba/perdía. Se ENVUELVE cada uno en su
// propia subcarpeta (nombre = el del fichero sin extensión) para que la autodetección lo trate como AUDIOLIBRO
// (esCarpetaAudiolibro → ingestarAudiolibro: ID3, portada embebida, playlist, ruta_fija). Solo ficheros ESTABLES
// (no a medio copiar) y NUNCA borra: mueve (rename) dentro del propio Inbox. Un audio que el usuario haya
// AGRUPADO en el Inspector ya lo movió antes procesarGruposGuia, así que aquí solo caen los realmente sueltos.
async function envolverAudiosSueltos() {
    let entradas;
    try { entradas = await fs.readdir(INBOX, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        if (!e.isFile() || ignorarEntrada(e.name) || !esAudio(e.name)) continue;
        const abs = path.join(INBOX, e.name);
        if (!(await ficheroEstable(abs))) { console.log(`  ⏳ audio «${e.name}»: aún copiándose — se espera a que termine.`); continue; }
        const base = path.basename(e.name, path.extname(e.name)).trim() || 'Audiolibro';
        const destinoDir = await nombreLibre(INBOX, base);
        try {
            await fs.mkdir(destinoDir, { recursive: true });
            await fs.rename(abs, path.join(destinoDir, e.name));
            huellaFicheros.delete(abs);
            console.log(`  🎧 Audio monolítico «${e.name}» → «${path.basename(destinoDir)}/» (se catalogará como audiolibro).`);
        } catch (err) {
            console.warn(`  ⚠️  No se pudo envolver el audio «${e.name}»: ${err.message} (se conserva suelto).`);
            await retirarCarpeta(destinoDir, 'audio-wrap-fallido'); // si el audio llegó a moverse dentro, va a la Papelera, no fs.rm
        }
    }
}

/**
 * PRE-PASO del Inbox: aplica las ACCIONES ESTRUCTURALES de `_guia.json` que MUTAN el sistema de ficheros,
 * ANTES de listar unidades (como expandirComprimidos). Cada acción es «mover» (nunca borrar contenido):
 *   · explotar → mueve el contenido de la carpeta a la carpeta que la contiene (el Inbox) y borra la envoltura.
 *   · aplanar  → si contiene UNA sola subcarpeta y ningún fichero suelto, promociona esa subcarpeta un nivel
 *                arriba (deshace `Descarga/NombreReal/…` → `NombreReal/…`) y borra la envoltura.
 * omitir/intacta NO mutan el FS (se resuelven en listarUnidades). Solo se tocan carpetas ESTABLES (copiadas).
 */
async function aplicarAccionesGuiaFs() {
    await recogerTemporalesHuerfanos(INBOX);   // los de una carpeta de primer nivel quedan en la raíz del Inbox
    let entradas;
    try { entradas = await fs.readdir(INBOX, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        if (!e.isDirectory() || ignorarEntrada(e.name)) continue;
        const dir = path.join(INBOX, e.name);
        // En revisión en el panel (L-14): ni adjuntos, ni explotar/aplanar, ni empaquetar. La reserva va por la carpeta
        // de primer nivel, así que su contenido tampoco sale de ella por un «explotar» mientras la revisas.
        if (carpetaReservada(dir)) continue;
        let guia;
        try { guia = await leerGuia(dir); } catch { guia = null; }
        // ADJUNTOS: se materializan SIEMPRE (con cualquier acción), porque son ortogonales a ella.
        if (guia?.adjuntos && Object.keys(guia.adjuntos).length) await materializarAdjuntos(dir, guia);
        if (!guia || !['explotar', 'aplanar', 'empaquetar'].includes(guia.accion)) {
            // «empaquetar» A CUALQUIER PROFUNDIDAD. Este bucle solo miraba el PRIMER nivel del Inbox, y desde que
            // PreProceso deja cada unidad en su ruta original (Inbox/_ARTE/MANGA/…/<libro de láminas>), las guías
            // «empaquetar» quedaban anidadas: nadie las ejecutaba y clasificarDirectorio las salta (espera que ya
            // estén hechas). 23-nov: nueve libros de láminas (4.000 imágenes) parados en el Inbox sin un aviso.
            const quieta = ['intacta', 'software', 'omitir'].includes(guia?.accion);
            if (!quieta && await carpetaEstable(dir)) await empaquetarGuiasAnidadas(dir);
            continue;
        }
        if (!(await carpetaEstable(dir))) continue; // aún copiándose → esperar al próximo escaneo
        if (guia.accion === 'empaquetar') { await empaquetarCarpetaGuiada(dir, guia); continue; }
        const consumida = await explotarOAplanar(dir, guia, INBOX);
        // L-12 (encargo 12 de BiblioLud, 30-dic): un «aplanar» que no se puede cumplir (la carpeta tiene algo más que
        // una subcarpeta) deja la carpeta como está y se procesa normal; sus guías «empaquetar» de dentro no se
        // ejecutaban nunca (clasificarDirectorio las salta, esperando que ya estén hechas) y las láminas se quedaban
        // paradas para siempre. Ahora se recorre por dentro como cualquier otra.
        if (!consumida && await rutaExiste(dir)) await empaquetarGuiasAnidadas(dir);
    }
    // ADJUNTOS A NIVEL RAÍZ: cuando el documento es un fichero SUELTO del Inbox y su carpeta también cuelga de
    // la raíz, el `_guia.json` con los adjuntos vive en la RAÍZ. El bucle de arriba solo mira SUBcarpetas, así
    // que esos adjuntos nunca se materializaban: el libro se catalogaba solo y su carpeta acababa en la
    // Papelera por «no genera unidad». (Caso real: «LaTeX Cookbook.pdf» + carpeta «LaTeX Cookbook_Code».)
    try {
        const guiaRaiz = await leerGuia(INBOX);
        if (guiaRaiz?.adjuntos && Object.keys(guiaRaiz.adjuntos).length) await materializarAdjuntos(INBOX, guiaRaiz);
    } catch { /* la raíz sin guía es lo normal */ }
}

/**
 * ADJUNTOS: «esta CARPETA viaja con ESTE documento» (código de ejemplo, datasets, imágenes de un libro).
 *
 * Se MATERIALIZA moviendo el documento y su(s) carpeta(s) a una subcarpeta propia marcada `libro-material`.
 * A partir de ahí no hay nada nuevo: `ingestarLibroConMaterial` cataloga el libro por el pipeline NORMAL y
 * conserva el material verbatim a su lado (ruta_fija, visible en el explorador «🗂️ Archivos» de la ficha).
 * Reusar en vez de inventar — y de paso el resto de la carpeta se sigue clasificando como siempre, que es lo
 * que `libro-material` a secas no permitía: esa acción se lleva TODO lo que haya en la carpeta.
 */
/**
 * LIBRO DESGLOSADO → drop «libro-material». Una carpeta con UN libro entero MÁS su desglose (capítulos,
 * portadilla, índice, apéndices…) se materializa moviendo las PARTES a una subcarpeta «Desglose» y fijando el
 * libro como principal en la guía. A partir de ahí es un `libro-material` normal: el libro se cataloga por el
 * PIPELINE ORDINARIO (ISBN/CDU/metadatos) y el desglose viaja con él como UNA carpeta adjunta —explorable
 * desde la ficha— sin perder nada. Fijar el principal es imprescindible: por tamaño se elegiría bien aquí,
 * pero el detector ya sabe CUÁL es y así no queda al azar.
 */
/**
 * Mueve una parte («ch01.pdf» o, si vivía en una subcarpeta de partes, «Chapters/ch01.pdf») a «Desglose/»,
 * conservando esa subcarpeta dentro. Devuelve true si la movió.
 */
async function moverParteADesglose(dir, sub, parte) {
    const src = path.join(dir, ...parte.split('/'));
    if (!(await rutaExiste(src))) return false;
    const dst = path.join(sub, ...parte.split('/'));
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.rename(src, dst);
    return true;
}
// Las subcarpetas de partes («Chapters/») quedan vacías tras mover sus capítulos: se retiran para que no viajen
// como «material» vacío junto al libro. rmdir SIN recursive: si les queda algo, se quedan (y ese algo viaja).
async function retirarSubcarpetasVaciadas(dir, partes) {
    for (const s of new Set(partes.filter((p) => p.includes('/')).map((p) => p.split('/')[0]))) {
        await fs.rmdir(path.join(dir, s)).catch(() => {});
    }
}

// Desgloses que no se pudieron coser: carpeta → cuándo reintentar. Un fallo de qpdf puede tardar media hora en
// repetirse, así que no se reintenta en cada escaneo. En memoria: reiniciar la app es una forma de forzar el reintento.
const COSIDO_REINTENTO_MS = 6 * 60 * 60 * 1000;
const cosidosAplazados = new Map();
const desglosesSinPdfAvisados = new Set();   // se avisa UNA vez, no en cada escaneo
// «Desglose» de una persona que no tiene dos partes que coser (L-17): se avisa una vez por carpeta.
const desglosesSinPartesAvisados = new Set();
/** ¿La guía la hizo una PERSONA (a mano o revisada en el panel) y no un proceso automático? */
const ORIGENES_AUTOMATICOS = new Set(['agente', 'preproceso', 'vigilante', 'comprimido', 'scout']);
export const guiaDePersona = (g) => !!g && !ORIGENES_AUTOMATICOS.has(g.perfil?.origen);
function desgloseEnEspera(dir) {
    const hasta = cosidosAplazados.get(dir);
    if (!hasta) return false;
    if (Date.now() < hasta) return true;
    cosidosAplazados.delete(dir);
    return false;
}

export async function materializarDesglose(dir, desg) {   // la usa también preproceso.js
    try {
        // EL LIBRO, A LA RAÍZ (18-nov). El libro entero puede estar en una subcarpeta («jam xp/jam xp.pdf», el PDF que
        // PreProceso hizo de los escaneos de esa subcarpeta), pero la guía «libro + material» solo admite un principal
        // en la raíz (guia-ingesta descarta un nombre con «/») y la ingesta lo busca allí: «Subversive Beauty» acabó
        // en «no hay documento principal en la raíz» y se quedó en el Inbox para siempre. Se sube a la raíz antes.
        if (desg.principal.includes('/')) {
            const origen = path.join(dir, ...desg.principal.split('/'));
            const destino = await nombreLibre(dir, path.basename(origen));
            await fs.rename(origen, destino);
            const subcarpeta = path.dirname(origen);
            if (!(await fs.readdir(subcarpeta).catch(() => ['x'])).length) await fs.rmdir(subcarpeta).catch(() => {});
            desg = { ...desg, principal: path.basename(destino) };
        }
        // Lo que ya está dentro del libro entero sobra y va a la Papelera. Solo se adjunta lo que aporta algo o lo que
        // no se ha podido comprobar (ver utils/partes-contenidas.js).
        const { contenidas, conservadas } = await partesContenidasEnLibro(dir, desg.principal, desg.partes);
        const sub = path.join(dir, 'Desglose');
        if (conservadas.length) await fs.mkdir(sub, { recursive: true });
        let movidas = 0;
        for (const parte of conservadas) if (await moverParteADesglose(dir, sub, parte)) movidas++;
        if (contenidas.length) await reciclar(contenidas.map((n) => path.join(dir, ...n.split('/'))), `partes contenidas ${path.basename(dir)}`);
        await retirarSubcarpetasVaciadas(dir, desg.partes);
        await escribirGuia(dir, { accion: 'libro-material', libro_material: { principal: desg.principal } });
        console.log(`  📚 «${path.basename(dir)}»: LIBRO DESGLOSADO → «${desg.principal}»${desg.dominio ? ` (×${desg.dominio} de tamaño)` : ''}: ${contenidas.length} parte(s) ya contenidas a la Papelera, ${movidas} a «Desglose/» (adjunto).`);
        return true;
    } catch (err) {
        console.warn(`  ⚠️  desglose: no se pudo preparar «${path.basename(dir)}» (${err.message}); se deja como estaba.`);
        return false;
    }
}

/**
 * DESGLOSE PURO → se COSE el libro y luego es el caso de arriba. La carpeta solo trae las partes (FrontMatter +
 * Chapter01..N + Appendix + Glossary + Index), sin el libro entero. Se unen en orden de lectura con qpdf (copia
 * de páginas, SIN re-renderizar → sin pérdida de calidad) en «<carpeta> (recompuesto).pdf», que pasa a ser el
 * principal, y los ORIGINALES viajan intactos en «Desglose/». Ventaja añadida: las primeras páginas del PDF
 * resultante SON el front matter, justo donde el pipeline busca ISBN/CIP → identificación autoritativa y sin IA.
 * Si qpdf no está o la unión falla, NO se toca nada: la carpeta espera en el Inbox y se reintenta cada 6 h.
 * El PDF se llama como la carpeta: sin metadatos propios, de ese nombre sale el título del documento.
 */
async function materializarDesglosePuro(dir, puro) {
    let nombre = `${path.basename(dir)}.pdf`;
    if (await rutaExiste(path.join(dir, nombre))) nombre = `${path.basename(dir)} (recompuesto).pdf`;
    const destino = path.join(dir, nombre);
    const rutas = puro.partes.map((p) => path.join(dir, ...p.split('/')));   // «Chapters/ch01.pdf» → ruta del sistema
    // Si una parte está dañada, se cose con una copia reparada de ella (los originales viajan intactos).
    const r = await unirPdfsReparando(rutas, destino);
    if (!r.ok) {
        await fs.rm(destino, { force: true }).catch(() => {});
        cosidosAplazados.set(dir, Date.now() + COSIDO_REINTENTO_MS);
        console.warn(`  ⚠️  «${path.basename(dir)}»: NO se pudo coser (${r.sinQpdf ? 'falta qpdf' : r.motivo}). Espera en el Inbox sin catalogar; se reintenta en 6 h.`);
        return false;
    }
    // Invariante barato: cada parte aporta al menos una página; menos páginas que partes = algo salió mal.
    if (r.paginas && r.paginas < puro.partes.length) {
        await fs.rm(destino, { force: true }).catch(() => {});
        cosidosAplazados.set(dir, Date.now() + COSIDO_REINTENTO_MS);
        console.warn(`  ⚠️  «${path.basename(dir)}»: el cosido salió con ${r.paginas} páginas para ${puro.partes.length} partes — se descarta por seguridad; espera en el Inbox.`);
        return false;
    }
    // ÍNDICE DE CAPÍTULOS del libro cosido: al coser se sabe cuántas páginas aporta cada parte, así que cada una
    // empieza donde acabó la anterior. Es lo que permite al visor saltar a un capítulo SIN partir el documento en
    // varios ficheros. Se mide ANTES de mover las partes a «Desglose/». Si una parte no se puede medir, o la suma
    // no cuadra con el PDF cosido, NO hay índice: uno descuadrado llevaría a la página equivocada.
    let capitulos = [];
    let pagina = 1;
    for (const parte of puro.partes) {
        const n = await paginasPdf(path.join(dir, ...parte.split('/')));
        if (!n) { capitulos = []; break; }
        capitulos.push({ titulo: puro.titulos?.[parte] || tituloDeNombre(parte), pagina });
        pagina += n;
    }
    if (capitulos.length && r.paginas && pagina - 1 !== r.paginas) capitulos = [];
    try {
        const sub = path.join(dir, 'Desglose');
        await fs.mkdir(sub, { recursive: true });
        // Viajan también los originales de las partes convertidas (el .doc junto a su PDF).
        const todas = [...puro.partes, ...(puro.acompanantes || [])];
        for (const parte of todas) await moverParteADesglose(dir, sub, parte);
        await retirarSubcarpetasVaciadas(dir, todas);
        await escribirGuia(dir, { accion: 'libro-material', libro_material: { principal: nombre, ...(capitulos.length ? { capitulos } : {}) } });
        console.log(`  🧵 «${path.basename(dir)}»: DESGLOSE PURO cosido → «${nombre}» (${r.paginas} págs. de ${puro.partes.length} partes`
            + `${capitulos.length ? `, índice de ${capitulos.length} capítulos` : ''}`
            + `${r.reparadas?.length ? `; reparada(s) para coser: ${r.reparadas.join(', ')}` : ''}); originales a «Desglose/».`);
        return true;
    } catch (err) {
        console.warn(`  ⚠️  desglose puro: no se pudo preparar «${path.basename(dir)}» (${err.message}); se deja como estaba.`);
        return false;
    }
}

/**
 * DESGLOSE GUIADO (accion:'desglose', la escribe el agente de estructura): el mismo destino que los dos casos
 * automáticos de arriba, pero con lo que la guía ya sabe — el libro entero si está, y el ORDEN de lectura y los
 * TÍTULOS de las partes, que el agente sacó del sumario cuando los nombres no lo decían («The Fall of Rome.pdf»).
 * Los detectores automáticos exigen nombres numerados; esto cubre lo que se les escapaba.
 *
 * Devuelve true si la carpeta quedó lista, 'esperar' si aún no se puede coser (partes sin PDF, qpdf falló o ausente)
 * o 'no-es-desglose' si le quedan menos de dos documentos. La guía ya dijo que esto es UN libro: en 'esperar' no se
 * cataloga nada. Las partes .doc las convierte scripts/convertir-partes-word.ps1 desde el PC (en el NAS no hay Word).
 */
export async function materializarDesgloseGuiado(dir, d = {}, { dePersona = false } = {}) {   // la usa también preproceso.js
    // Partes: las sueltas en la carpeta y las de sus subcarpetas de partes — las que nombra la guía
    // («Chapters/ch01.pdf») y las de nombre típico. Rutas relativas a la carpeta.
    let subsGuia = [...new Set([...(d.orden || []), d.principal || ''].filter((n) => n.includes('/')).map((n) => n.split('/')[0]))];
    let docs = await partesDeDesglose(dir, subsGuia);
    if (docs.length < 2 && dePersona) {
        // L-17 (encargo 12 de BiblioLud, 30-dic): con una guía que hizo una PERSONA, «L/{prologo.pdf, Textos/cap1.pdf,
        // Textos/cap2.pdf}» no contaba «Textos» (no tiene nombre de partes ni la nombra la guía) y la carpeta seguía
        // con las reglas de siempre: tres documentos en la colección «L», sin aviso. Se cuentan también las demás
        // subcarpetas de primer nivel; y si aun así no salen dos partes, se ESPERA y se avisa (la guía no se cumple).
        const todas = (await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
            .filter((e) => e.isDirectory() && !ignorarEntrada(e.name)).map((e) => e.name);
        const conTodas = await partesDeDesglose(dir, [...new Set([...subsGuia, ...todas])]);
        if (conTodas.length >= 2) {
            subsGuia = [...new Set([...subsGuia, ...todas])];
            docs = conTodas;
        } else {
            if (!desglosesSinPartesAvisados.has(dir)) {
                desglosesSinPartesAvisados.add(dir);
                console.warn(`  ⏸  «${path.basename(dir)}»: tu guía dice «desglose» pero solo hay ${conTodas.length} documento(s)`
                    + ' que coser (en la carpeta y sus subcarpetas de primer nivel). Espera en el Inbox sin catalogar: revisa la guía.');
            }
            return 'esperar';
        }
    }
    if (docs.length < 2) return 'no-es-desglose';
    desglosesSinPartesAvisados.delete(dir);
    if (desgloseEnEspera(dir)) return 'esperar';

    // Libro ENTERO presente: se cataloga él y los capítulos viajan de material (no se cose nada). Puede no venir en
    // la guía: el agente no siempre lo ve, y si la IA falló la guía solo trae el orden.
    const principal = d.principal && docs.includes(d.principal) ? d.principal : await libroEnteroEntrePartes(dir, docs);
    if (principal) {
        return await materializarDesglose(dir, { principal, partes: docs.filter((n) => n !== principal) }) ? true : 'esperar';
    }
    // Solo partes: se COSEN en el orden de la guía.
    let aCoser = d.solo_orden ? docs.filter((n) => d.orden?.includes(n)) : sinCopiasParalelas(docs);
    let plan = planCosido(aCoser, d.orden || [], d.titulos || {});
    // Partes .doc/.docx/.rtf sin su PDF: se convierten aquí, con LibreOffice, y el PDF queda junto al original.
    if (plan.sinPdf.length && plan.sinPdf.every((n) => EXT_CONVERTIBLES.has(path.extname(n).toLowerCase())) && await hayLibreOffice()) {
        console.log(`  🔄 «${path.basename(dir)}»: convirtiendo ${plan.sinPdf.length} parte(s) a PDF con LibreOffice…`);
        const fallidas = [];
        for (const n of plan.sinPdf) {
            const r = await convertirAPdf(path.join(dir, ...n.split('/')));
            if (!r.ok) fallidas.push(`${n} (${r.motivo})`);
        }
        if (fallidas.length) console.warn(`  ⚠️  «${path.basename(dir)}»: ${fallidas.length} parte(s) no se pudieron convertir: ${fallidas.slice(0, 3).join('; ')}`);
        const docsAhora = await partesDeDesglose(dir, subsGuia);
        aCoser = d.solo_orden ? docsAhora.filter((n) => d.orden?.includes(n) || d.orden?.includes(n.replace(/\.pdf$/i, '.doc'))) : sinCopiasParalelas(docsAhora);
        plan = planCosido(aCoser, d.orden || [], d.titulos || {});
        docs.splice(0, docs.length, ...docsAhora);
    }
    if (plan.sinPdf.length) {
        if (!desglosesSinPdfAvisados.has(dir)) {
            desglosesSinPdfAvisados.add(dir);
            console.warn(`  ⏸  «${path.basename(dir)}»: ${plan.sinPdf.length} parte(s) sin PDF (p. ej. «${plan.sinPdf[0]}») y sin el libro entero. Espera en el Inbox sin catalogar${await hayLibreOffice() ? '' : ' (falta LibreOffice: conviértelas con scripts/convertir-partes-word.ps1 en el PC)'}.`);
        }
        return 'esperar';
    }
    desglosesSinPdfAvisados.delete(dir);
    const acompanantes = docs.filter((n) => !plan.aCoser.includes(n));
    return await materializarDesglosePuro(dir, { partes: plan.aCoser, titulos: plan.titulos, acompanantes }) ? true : 'esperar';
}

async function materializarAdjuntos(dir, guia) {
    // Se agrupa al revés: un documento puede llevarse VARIAS carpetas.
    const porDoc = new Map();
    // Nombres de ESTA carpeta, nada de rutas: «..» o una barra sacarían el documento o el material de ella.
    const nombreSimple = (n) => typeof n === 'string' && n && n !== '.' && n !== '..' && !SEPARADOR.test(n);
    for (const [carpeta, doc] of Object.entries(guia.adjuntos || {})) {
        if (!nombreSimple(carpeta) || !nombreSimple(doc)) { console.warn(`  ⚠️  adjuntos: «${carpeta}» → «${doc}» no son nombres de esta carpeta; se ignora.`); continue; }
        if (!porDoc.has(doc)) porDoc.set(doc, []);
        porDoc.get(doc).push(carpeta);
    }
    // Estabilidad: no mover a MEDIO COPIAR (rename de un fichero que aún se escribe = corrupción). Carpeta →
    // carpetaEstable; fichero → ficheroEstable. Si algo no está listo, se espera al próximo escaneo.
    const estable = async (abs) => {
        try { return (await fs.stat(abs)).isDirectory() ? await carpetaEstable(abs) : await ficheroEstable(abs); }
        catch { return false; }
    };
    const materializados = new Set();   // claves «carpeta» YA movidas → se quitan de la guía (las demás esperan)
    for (const [doc, carpetas] of porDoc) {
        const absDoc = path.join(dir, doc);
        if (!(await rutaExiste(absDoc))) { console.warn(`  ⚠️  adjuntos: no está «${doc}» en «${path.basename(dir)}».`); continue; }
        const presentes = [];
        for (const c of carpetas) if (await rutaExiste(path.join(dir, c))) presentes.push(c);
        if (!presentes.length) { console.warn(`  ⚠️  adjuntos: ninguna carpeta de «${doc}» existe ya.`); continue; }
        // El documento y TODO su material tienen que estar copiados del todo antes de moverlos juntos.
        if (!(await estable(absDoc))) { console.log(`  ⏳ adjuntos: «${doc}» aún copiándose — se espera al próximo escaneo.`); continue; }
        let materialListo = true;
        for (const c of presentes) if (!(await estable(path.join(dir, c)))) { materialListo = false; break; }
        if (!materialListo) { console.log(`  ⏳ adjuntos: el material de «${doc}» aún se copia — se espera.`); continue; }
        try {
            const destino = await nombreLibre(dir, path.basename(doc, path.extname(doc)));
            await fs.mkdir(destino, { recursive: true });
            await fs.rename(absDoc, path.join(destino, doc));
            for (const c of presentes) { await fs.rename(path.join(dir, c), path.join(destino, c)); materializados.add(c); }
            await escribirGuia(destino, { accion: 'libro-material' });
            console.log(`  🔗 «${doc}» + ${presentes.length} carpeta(s) → «${path.basename(destino)}» (libro + material).`);
        } catch (err) {
            console.warn(`  ⚠️  adjuntos: no se pudo preparar «${doc}» (${err.message}); se deja como estaba.`);
        }
    }
    // Se quitan de la guía SOLO los adjuntos ya materializados; los que aún se copian se conservan para el
    // próximo escaneo (borrar el mapa entero, como antes, perdía los que no estaban listos todavía).
    if (materializados.size) {
        const resto = {};
        for (const [c, d] of Object.entries(guia.adjuntos || {})) if (!materializados.has(c)) resto[c] = d;
        try { await escribirGuia(dir, { ...guia, adjuntos: resto }); } catch { /* */ }
    }
}

/**
 * Mueve a «_no-convertibles/» las láminas que el empaquetador no pudo convertir a imagen, para que la
 * siguiente pasada empaquete el resto sin volver a tropezar con ellas.
 *
 * NO se borran: quedan ahí, con su nombre, para que el usuario las mire (un pdf corrupto, un formato raro).
 * El nombre de la carpeta empieza por «_», así que el recolector del vigilante ya la ignora — igual que hace
 * con `_guia.json` — y no se cataloga ni estorba.
 *
 * `fallidos` trae nombres de fichero (o «archivo.rar → lamina.pdf» si venía dentro de un comprimido); se busca
 * por el ÚLTIMO tramo, que es el nombre real del fichero en disco.
 */
async function apartarNoConvertibles(dir, fallidos, nivel = 6) {
    // Un fallo puede venir de un pdf SUELTO («I04178.pdf») o de uno DENTRO de un comprimido
    // («I04178.rar → lamina.pdf»). En el segundo caso el pdf NO existe en disco —lo que hay es el .rar—, así
    // que hay que poder mover CUALQUIERA de los dos nombres. Sin esto no se apartaría nada y volveríamos al
    // bucle infinito, justo lo que este arreglo venía a cerrar.
    const nombres = new Set();
    for (const f of fallidos) {
        for (const parte of String(f).split('→')) {
            const n = parte.trim();
            if (n) nombres.add(n);
        }
    }
    const destino = path.join(dir, '_no-convertibles');
    let movidas = 0;
    async function rec(d, n) {
        if (n < 0) return;
        let ents;
        try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            if (ignorarEntrada(e.name) || e.name === '_no-convertibles') continue;
            const p = path.join(d, e.name);
            if (e.isDirectory()) { await rec(p, n - 1); continue; }
            if (!nombres.has(e.name)) continue;
            try {
                await fs.mkdir(destino, { recursive: true });
                await fs.rename(p, await nombreLibre(destino, e.name));
                movidas++;
            } catch { /* si no se puede mover, se deja: peor sería perderla */ }
        }
    }
    await rec(dir, nivel);
    return movidas;
}

/**
 * ACCIÓN «empaquetar»: una carpeta de LÁMINAS SUELTAS (o de miles de .rar con una lámina cada uno) se
 * convierte en uno o varios `.cbz` ANTES de listar unidades. A partir de ahí no hay nada nuevo que inventar:
 * un cbz entra por la maquinaria de CÓMIC que ya existe y está probada (visor paginado, portada, descarga de
 * página suelta). Sin esto, esa carpeta genera MILES DE FICHAS BASURA, una por lámina.
 *
 * ORDEN DE OPERACIONES (política «nunca perder»): se empaqueta a un TEMPORAL y se VERIFICA lámina a lámina
 * (byte a byte, dentro de `empaquetarImagenes`) ANTES de retirar un solo original. Si algo falla, no se toca
 * nada y la carpeta se queda como estaba. Los originales van a la PAPELERA, jamás se borran.
 *
 * Y al terminar, si salieron VARIOS tomos, se reescribe la guía como `accion:'obra'`: así los cbz se catalogan
 * como los tomos de UNA obra multivolumen (el título es el nombre de la carpeta y el nº va por orden natural)
 * en vez de como una colección de cómics sueltos. Reutiliza lo que ya hace clasificarDirectorio.
 */
// Láminas que caben en un cbz (las mismas que acepta el empaquetador, GIF y BMP incluidos: un cbz guarda los bytes
// tal cual, no hay que convertirlas como para un PDF).
const RE_LAMINA = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?)$/i;
// Por debajo de esto, unas pocas imágenes sueltas (una infografía, tres capturas) no son un libro de láminas: se
// avisa y se quedan en el Inbox. El mismo umbral que separa un escaneo de unas fotos sueltas (escaneo-a-pdf).
const MIN_LAMINAS = () => Number(process.env.ESCANEO_PDF_MIN_PAGINAS || 12);

// Láminas que caben en un PDF SIN convertir (escaneo-a-pdf: JPG con sus mismos bytes, PNG sin pérdida, TIF con
// tiff2pdf). Un GIF/BMP/WebP no: entonces el conjunto va a .cbz.
const RE_LAMINA_PDF = /\.(jpe?g|png|tiff?)$/i;

/**
 * PREFERENCIA DEL USUARIO (23-nov): un libro de láminas va «preferentemente en PDF; si no, cbz como segunda opción».
 * Se intenta el PDF en las guías «empaquetar» AUTOMÁTICAS (zip grande de imágenes, conjunto de láminas que guía el
 * propio vigilante). No en las de PreProceso (ahí el PDF YA falló: por eso la guió) ni en las del usuario/panel
 * (si pidió cbz, es cbz), y una sola vez (`pdf_intentado`).
 */
const pdfPrimero = (guia) => ['comprimido', 'vigilante'].includes(guia?.perfil?.origen) && !guia?.pdf_intentado;

/** Láminas de un árbol en ORDEN DE LECTURA (las propias por nombre natural, luego cada subcarpeta). */
async function listarLaminas(dir, nivel = 8) {
    if (nivel < 0) return [];
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
    ents = ents.filter((e) => !ignorarEntrada(e.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const out = ents.filter((e) => e.isFile() && RE_LAMINA.test(e.name)).map((e) => path.join(dir, e.name));
    for (const e of ents) if (e.isDirectory()) out.push(...await listarLaminas(path.join(dir, e.name), nivel - 1));
    return out;
}

/** Borra las subcarpetas que hayan quedado VACÍAS (rmdir no borra una con algo dentro: nunca pierde nada). */
async function borrarSubcarpetasVacias(dir) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
        if (!e.isDirectory()) continue;
        const sub = path.join(dir, e.name);
        await borrarSubcarpetasVacias(sub);
        await fs.rmdir(sub).catch(() => {});
    }
}

/**
 * Intenta hacer de la carpeta de láminas UN PDF «<carpeta>.pdf» (escaneo-a-pdf: verifica el nº de páginas antes de
 * reciclar los originales). Solo si TODAS las láminas caben en un PDF y no hay ya documentos dentro (un cbz de una
 * pasada parcial anterior). Toma el TURNO PESADO: unir cientos de páginas con qpdf no debe coincidir con un paso
 * pesado de PreProceso (OOM del 17-nov). Aquí no hay deadlock: la pasada previa corre ANTES de que la ingesta coja
 * su turno. Devuelve { ok, paginas } o { ok:false, motivo }.
 */
async function laminasAPdf(dir) {
    const laminas = await listarLaminas(dir);
    if (!laminas.length) return { ok: false, motivo: 'sin láminas' };
    const noPdf = laminas.filter((l) => !RE_LAMINA_PDF.test(l));
    if (noPdf.length) return { ok: false, motivo: `${noPdf.length} lámina(s) GIF/BMP/WebP… (p. ej. «${path.basename(noPdf[0])}») no caben en un PDF sin convertir` };
    if ((await recopilarDocumentos(dir)).length) return { ok: false, motivo: 'ya hay documentos dentro (un empaquetado anterior a medias)' };
    const destino = path.join(dir, `${path.basename(dir)}.pdf`);
    // Aviso AL EMPEZAR: un PDF de cientos de láminas tarda minutos, y sin esta línea el Inbox parece parado.
    console.log(`  📄 «${path.basename(dir)}»: ${laminas.length} láminas → PDF… (puede tardar unos minutos)`);
    const r = await conTurno(`Láminas → PDF: ${path.basename(dir)}`,
        () => materializarEscaneo(dir, { tipo: 'libro', destino, paginas: laminas }));
    if (!r.ok) return r;
    await borrarSubcarpetasVacias(dir);
    return { ok: true, paginas: r.pdfs?.[0]?.paginas || laminas.length };
}

/** Nº de láminas de un árbol (recursivo). */
async function contarLaminas(dir, nivel = 8) {
    if (nivel < 0) return 0;
    let n = 0, ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return 0; }
    for (const e of ents) {
        if (ignorarEntrada(e.name)) continue;
        if (e.isDirectory()) n += await contarLaminas(path.join(dir, e.name), nivel - 1);
        else if (RE_LAMINA.test(e.name)) n++;
    }
    return n;
}

/**
 * Carpeta SIN documentos cuyas imágenes están en subcarpetas. Se baja hasta cada CONJUNTO de láminas (la primera
 * carpeta con imágenes propias) y se le escribe una guía «empaquetar» con alcance «todo»: sus subcarpetas
 * («Conceptions 3/pages») entran en el mismo cbz, y si pesa demasiado sale en tomos. Es el gemelo de lo que hacen
 * PreProceso con un escaneo que no pasa a PDF y `expandirUno` con un zip de solo imágenes.
 * Lo que manda una guía con acción no se toca. Un conjunto de menos de MIN_LAMINAS imágenes se avisa (no
 * catalogable) y se queda. En modo PLAN no se escribe nada: se anuncia el empaquetado.
 */
async function guiarLaminasSinGuia(dir, unidades, nivel = 6) {
    if (nivel < 0) return;
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    const propias = ents.filter((e) => e.isFile() && RE_LAMINA.test(e.name)).length;
    if (propias) {
        const total = await contarLaminas(dir);
        if (total < MIN_LAMINAS()) {
            if (!enModoPlan()) await avisarNoCatalogable(dir, `solo ${total} imagen(es) sueltas: no forman un libro de láminas (mínimo ${MIN_LAMINAS()})`);
            return;
        }
        if (enModoPlan()) {
            unidades.push({ esEmpaquetar: true, alcance: 'todo', carpeta: dir, rutas: [dir], pdfPrimero: true });
            return;
        }
        await escribirGuia(dir, { accion: 'empaquetar', alcance: 'todo', perfil: { origen: 'vigilante' } });
        console.log(`  🖼️  ${path.relative(INBOX, dir)}: ${total} láminas sin documento → PDF (o .cbz si no puede ser) en la próxima pasada.`);
        return;
    }
    for (const e of ents) {
        if (!e.isDirectory() || ignorarEntrada(e.name)) continue;
        const sub = path.join(dir, e.name);
        const guia = await leerGuia(sub).catch(() => null);
        if (guia?.accion && guia.accion !== 'normal') continue;   // la guía manda (y «empaquetar» ya se ejecuta sola)
        await guiarLaminasSinGuia(sub, unidades, nivel - 1);
    }
}

/**
 * TEMPORALES HUÉRFANOS del empaquetado («.empaquetando-<n>», junto a la carpeta que se empaquetaba). Quedan cuando la
 * app se reinicia a mitad (23-nov: un despliegue cortó «Fate complete material III» y dejó 837 MB de cbz ocultos en
 * el Inbox). Nadie los vuelve a mirar (empiezan por «.»), así que se recogen. A la PAPELERA, no se borran: si el
 * corte llegó después de reciclar los originales y antes de mover los cbz a su sitio, son la única copia.
 * Es seguro hacerlo aquí: el empaquetado corre solo dentro de procesarCola (nunca dos a la vez) y cada pasada borra
 * su temporal al acabar, así que cuando se llega a una carpeta no hay ninguno vivo.
 */
async function recogerTemporalesHuerfanos(dir) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
        if (!e.isDirectory() || !e.name.startsWith('.empaquetando-')) continue;
        const tmp = path.join(dir, e.name);
        const ficheros = await recopilarTodo(tmp);
        if (ficheros.length) await reciclar(ficheros, 'empaquetado-interrumpido');
        // Solo se quita la carpeta si ya no queda ningún fichero dentro (lo que no se pudo reciclar, se queda).
        if (!(await recopilarTodo(tmp)).length) await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        console.log(`  ♻️  Temporal de un empaquetado interrumpido junto a «${path.relative(INBOX, dir) || '.'}»: ${ficheros.length} fichero(s) a la Papelera.`);
    }
}

/**
 * Ejecuta las guías «empaquetar» que haya DENTRO de `dir` (a cualquier profundidad). No entra en lo que una guía
 * manda dejar quieto (intacta/software/omitir) ni en los temporales del propio empaquetado (empiezan por «.»).
 */
async function empaquetarGuiasAnidadas(dir, nivel = 8) {
    if (nivel < 0) return;
    await recogerTemporalesHuerfanos(dir);
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
        if (!e.isDirectory() || ignorarEntrada(e.name)) continue;
        const sub = path.join(dir, e.name);
        let guia;
        try { guia = await leerGuia(sub); } catch { guia = null; }
        // ADJUNTOS A CUALQUIER PROFUNDIDAD (encargo 23 de BiblioLud, X-12): solo se cumplían en la raíz y en el primer
        // nivel, y el panel deja ponerlos en cualquiera. Como en el primer nivel: con cualquier acción, antes que ella.
        if (guia?.adjuntos && Object.keys(guia.adjuntos).length && !['intacta', 'software', 'omitir'].includes(guia.accion)) {
            await materializarAdjuntos(sub, guia);
            try { guia = await leerGuia(sub); } catch { guia = null; }
        }
        if (guia?.accion === 'empaquetar') {
            if (await carpetaEstable(sub)) await empaquetarCarpetaGuiada(sub, guia);
            continue;
        }
        // «explotar» y «aplanar» A CUALQUIER PROFUNDIDAD (L-5, encargo 12): solo se ejecutaban en el primer nivel
        // del Inbox, y más adentro no pasaba nada y nadie lo decía (PreProceso deja casi todo anidado). Su contenido
        // sale a la carpeta que la CONTIENE, no a la raíz del Inbox. Lo liberado se trata en el próximo escaneo.
        if (['explotar', 'aplanar'].includes(guia?.accion)) {
            if (!(await carpetaEstable(sub))) continue;
            const consumida = await explotarOAplanar(sub, guia, dir);
            if (consumida) continue;
        }
        if (['intacta', 'software', 'omitir'].includes(guia?.accion)) continue;
        await empaquetarGuiasAnidadas(sub, nivel - 1);
    }
}

/**
 * Ejecuta «explotar» (los hijos salen a `padre` y la carpeta se retira) o «aplanar» (si solo tiene UNA subcarpeta y
 * ningún fichero, esa subcarpeta sube a `padre`). Devuelve true si la carpeta dejó de existir. Un «aplanar» que no
 * se puede cumplir deja la carpeta como está (se procesa normal) y lo dice en el registro una vez.
 */
const aplanarNoCumplido = new Set();
async function explotarOAplanar(dir, guia, padre) {
    const nombre = path.relative(INBOX, dir) || path.basename(dir);
    try {
        const hijos = (await fs.readdir(dir, { withFileTypes: true })).filter((h) => !ignorarEntrada(h.name) && h.name !== NOMBRE_GUIA);
        if (guia.accion === 'explotar') {
            for (const h of hijos) await fs.rename(path.join(dir, h.name), await nombreLibre(padre, h.name));
            await retirarCarpeta(dir, 'guia-explotar'); // solo _guia.json → fs.rm; si algún hijo no se movió → Papelera
            console.log(`  💥 «${nombre}»: EXPLOTAR (guía) → ${hijos.length} elemento(s) liberados en «${path.relative(INBOX, padre) || 'Inbox'}».`);
            return true;
        }
        const subs = hijos.filter((h) => h.isDirectory());
        const files = hijos.filter((h) => !h.isDirectory());
        if (subs.length === 1 && files.length === 0) {
            const inner = path.join(dir, subs[0].name);
            await fs.rename(inner, await nombreLibre(padre, subs[0].name)); // promociona la subcarpeta única
            await retirarCarpeta(dir, 'guia-aplanar'); // solo _guia.json → fs.rm; si quedara contenido → Papelera
            console.log(`  📂 «${nombre}»: APLANAR (guía) → «${subs[0].name}» promocionada un nivel.`);
            return true;
        }
        if (!aplanarNoCumplido.has(dir)) {
            aplanarNoCumplido.add(dir);
            console.warn(`  ⚠️  «${nombre}»: APLANAR (guía) no se puede cumplir — tiene ${subs.length} subcarpeta(s) y ${files.length}`
                + ' fichero(s), no una sola subcarpeta. Se procesa como si no tuviera esa acción.');
        }
        return false;
    } catch (err) {
        console.warn(`  ⚠️  Acción de guía «${guia.accion}» sobre «${nombre}» falló: ${err.message} (se conserva intacta).`);
        return !(await rutaExiste(dir));
    }
}

async function empaquetarCarpetaGuiada(dir, guia) {
    const nombre = path.basename(dir);
    // PRIMERO PDF (preferencia del usuario); el cbz —las mismas imágenes en un zip sin comprimir— es la red.
    if (pdfPrimero(guia)) {
        const pdf = await laminasAPdf(dir).catch((e) => ({ ok: false, motivo: e.message }));
        if (pdf.ok) {
            await escribirGuia(dir, { ...guia, accion: 'normal', alcance: undefined });
            console.log(`  📄 «${nombre}»: láminas → «${nombre}.pdf» (${pdf.paginas} páginas). Originales a la Papelera.`);
            return;
        }
        console.log(`  🖼️  «${nombre}»: no va a PDF (${pdf.motivo}) → se empaqueta en .cbz.`);
        guia = { ...guia, pdf_intentado: true };
        await escribirGuia(dir, guia).catch(() => {});
    }
    const alcance = guia.alcance === 'todo' ? 'todo' : 'subcarpetas';
    const tmp = path.join(path.dirname(dir), `.empaquetando-${Date.now()}`);
    try {
        const r = await empaquetarImagenes(dir, tmp, { alcance });
        if (!r.ok) {
            await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
            // APARTAR las láminas que no se pudieron convertir y DEJAR QUE EL RESTO SE EMPAQUETE.
            //
            // Antes se abortaba y la carpeta se quedaba intacta… pero la guía seguía diciendo «empaquetar», así
            // que el siguiente escaneo REPETÍA el trabajo entero: 12 horas por vuelta, para siempre. Un fallo
            // irrecuperable no puede reintentarse en bucle. Y abortar por UNA lámina mala de 2.766 tampoco es
            // proporcionado.
            // Las láminas problemáticas se MUEVEN a «_no-convertibles/» (no se borran: siguen ahí para que las
            // mires) y el subárbol queda listo para que la próxima pasada lo empaquete sin ellas.
            const malas = r.fallidos || [];
            if (malas.length) {
                const apartadas = await apartarNoConvertibles(dir, malas);
                if (apartadas > 0) {
                    console.warn(`  ⚠️  «${nombre}»: ${malas.length} lámina(s) no se pudieron convertir → apartadas en «_no-convertibles/» (${apartadas} movida(s)). Se empaquetará el resto en la próxima pasada.`);
                    return;   // la próxima vuelta ya no las encuentra y termina
                }
                // No se pudo apartar NINGUNA (no se localizan en disco): si se reintentara, volvería el bucle.
                console.warn(`  ⚠️  «${nombre}»: ${malas.length} lámina(s) no convertibles y NO se han podido localizar para apartarlas (${malas.slice(0, 3).join(', ')}). Se desmarca «empaquetar» para NO reintentar en bucle: revísalas y vuelve a marcar la carpeta.`);
                await escribirGuia(dir, { ...guia, accion: 'omitir', alcance: undefined }).catch(() => {});
                return;
            }
            // Otro motivo (no hay láminas, un cbz que no verifica…): NO se reintenta en bucle. Se desmarca la
            // acción para que el usuario lo vea y decida, en vez de dejar el Inbox girando en vano.
            console.warn(`  ⚠️  «${nombre}»: no se pudo empaquetar (${r.motivo}) → se CONSERVA intacta. Se desmarca «empaquetar» para NO reintentar en bucle; revísala y vuelve a marcarla.`);
            await escribirGuia(dir, { ...guia, accion: 'omitir', alcance: undefined }).catch(() => {});
            return;
        }
        // Verificado: ya se puede retirar el original. A la PAPELERA (nunca borrar), ficheros primero.
        const paginas = r.tomos.reduce((s, t) => s + t.paginas, 0);

        // PRIMERO, las láminas DAÑADAS o ILEGIBLES: se apartan a «_no-convertibles/», dentro de la propia
        // carpeta. No entran en el cbz (no se pudieron convertir) pero TAMPOCO se reciclan con el resto de
        // originales: se quedan en disco, agrupadas y a la vista. Hacerlo ANTES del reciclado es lo que da la
        // garantía — después ya se habrían ido a la Papelera mezcladas con las 2.000 buenas.
        const malas = r.fallidos || [];
        const apartadas = malas.length ? await apartarNoConvertibles(dir, malas) : 0;
        const avisoMalas = malas.length
            ? ` · ${malas.length} lámina(s) ilegibles conservadas en «_no-convertibles/»`
              + `${apartadas < malas.length ? ` (${malas.length - apartadas} no localizadas)` : ''}`
            : '';

        // Lo que NUNCA se recicla: los cbz de la raíz (son el RESULTADO —de esta pasada o de una parcial
        // anterior—, no material de origen) y lo apartado por ilegible.
        // Comparando por SEGMENTO, no por prefijo de texto: `NO_CONV + path.sep` dependía del separador del
        // sistema y decidía qué se va a la Papelera. Aquí no se juega con eso.
        const enNoConvertibles = (f) => path.relative(dir, f).split(SEPARADOR)[0] === '_no-convertibles';
        const conservado = (f) => (path.dirname(f) === dir && /\.cbz$/i.test(f)) || enNoConvertibles(f);
        // L-15/L-16 (encargo 12 de BiblioLud, 30-dic): se recicla SOLO lo que ha entrado en un cbz escrito y
        // verificado (`r.usados`). Antes se reciclaba todo el árbol menos los cbz: un PDF o un EPUB junto a las
        // láminas, un .txt, un comprimido que no se pudo abrir o las imágenes de una subcarpeta más honda acababan
        // en la Papelera sin catalogar. Lo que no ha entrado se queda en su sitio y se avisa.
        const reciclarUsados = async () => {
            const usados = (r.usados || []).filter((f) => !conservado(f));
            if (usados.length) await reciclar(usados, `empaquetado-cbz-${nombre}`);
        };
        const avisarRestos = async () => {
            const restos = (await recopilarTodo(dir)).filter((f) => !conservado(f));
            if (!restos.length) return '';
            const muestra = restos.slice(0, 4).map((f) => path.relative(dir, f)).join(', ');
            console.warn(`  ⚠️  «${nombre}»: ${restos.length} fichero(s) NO han entrado en el cbz y SE QUEDAN en la carpeta`
                + ` para catalogarse aparte: ${muestra}${restos.length > 4 ? ', …' : ''}.`);
            return ` · ${restos.length} fichero(s) que no eran láminas se quedan en la carpeta`;
        };

        if (r.parcial) {
            // Algún tomo no dio NI UNA lámina legible: no hay cbz suyo. Se recicla solo lo que sí quedó
            // empaquetado y verificado; lo demás se queda como está.
            await reciclarUsados();
            await quitarSubcarpetasVacias(dir);
            for (const t of r.tomos) await fs.rename(t.ruta, path.join(dir, path.basename(t.ruta)));
            await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
            const quedan = r.omitidos.map((o) => o.base).join(', ');
            console.warn(`  ⚠️  «${nombre}»: ${r.tomos.length} cbz hechos (${paginas} páginas)${avisoMalas}.`
                + ` SIN empaquetar por no tener ninguna lámina legible: ${quedan}.`);
            if (apartadas > 0) return;   // la guía sigue en «empaquetar»: la próxima pasada remata lo que queda
            await escribirGuia(dir, { ...guia, accion: 'omitir', alcance: undefined }).catch(() => {});
            return;
        }

        await reciclarUsados();
        // Las subcarpetas que han quedado VACÍAS se quitan; con algo dentro, se quedan (antes iban a la Papelera).
        await quitarSubcarpetasVacias(dir);
        const avisoRestos = await avisarRestos();
        // Los cbz ocupan ahora el sitio de las láminas.
        for (const t of r.tomos) await fs.rename(t.ruta, path.join(dir, path.basename(t.ruta)));
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});

        // Varios tomos = UNA obra multivolumen; uno solo = un documento normal (la carpeta se disuelve sola).
        // Se cuentan los cbz REALES de la carpeta, no los de esta pasada: con pasadas parciales, la última
        // puede traer un solo tomo y la obra tener quince.
        const totalCbz = (await fs.readdir(dir).catch(() => [])).filter((f) => /\.cbz$/i.test(f)).length;
        // Si han quedado DOCUMENTOS que no eran láminas (un PDF o un EPUB al lado, un comprimido que no se abrió),
        // la carpeta ya no es solo el escaneo: con «obra» serían tomos de él, con «normal» una colección sin
        // sentido. Se deja en «omitir» para que una persona decida, con todo en su sitio (nada a la Papelera).
        const docsSobrantes = (await recopilarDocumentos(dir))
            .filter((f) => !(path.dirname(f) === dir && /\.cbz$/i.test(f)) && !enNoConvertibles(f));
        if (docsSobrantes.length) {
            await escribirGuia(dir, { ...guia, accion: 'omitir', alcance: undefined });
            console.warn(`  ⚠️  «${nombre}»: empaquetado en ${totalCbz} cbz, pero quedan ${docsSobrantes.length} documento(s) que no`
                + ` eran láminas (${docsSobrantes.slice(0, 3).map((f) => path.relative(dir, f)).join(', ')}): la carpeta queda en`
                + ' «omitir» para que decidas qué es cada cosa. No se ha reciclado ninguno.');
            return;
        }
        await escribirGuia(dir, { ...guia, accion: totalCbz > 1 ? 'obra' : 'normal', alcance: undefined });
        console.log(`  📦 «${nombre}»: EMPAQUETAR (guía, ${alcance}) → ${r.tomos.length} cbz · ${paginas} páginas`
            + ` (${totalCbz} en total)${totalCbz > 1 ? ' → obra multivolumen' : ''}${avisoMalas}${avisoRestos}. Láminas originales a la Papelera.`);
    } catch (err) {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        console.warn(`  ⚠️  «${nombre}»: empaquetado falló (${err.message}) → se conserva intacta.`);
    }
}

/**
 * TODOS los ficheros de un árbol, para reciclarlos tras verificar el empaquetado.
 *
 * OJO con lo que se salta: aquí NO vale `ignorarEntrada`, que descarta todo lo que empieza por punto. Una
 * carpeta de datos del usuario puede llamarse «.jpg» (las enciclopedias de grabados traen ahí las versiones de
 * baja resolución) y entonces sus imágenes NO se recogían… pero la línea siguiente del llamante borra las
 * subcarpetas SIN filtrar los puntos → se BORRABAN sin pasar por la Papelera. El mismo fallo que cerramos en
 * integridad.js. Aquí el defecto es RECICLAR DE MÁS: la Papelera es recuperable; borrar, no.
 * Solo se saltan la basura real del sistema (@eaDir de Synology, #recycle, .DS_Store, Thumbs.db) y la guía.
 */
/**
 * Quita las subcarpetas de `dir` que no tengan NINGÚN fichero a ninguna profundidad (lo que queda tras reciclar las
 * láminas empaquetadas). Una con algo dentro se queda tal cual: no se recicla «lo que sobre» (L-15/L-16).
 * `_no-convertibles` nunca se toca. La basura del sistema (@eaDir, Thumbs.db…) no cuenta como contenido.
 */
async function quitarSubcarpetasVacias(dir) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const h of ents) {
        if (!h.isDirectory() || h.name === '_no-convertibles') continue;
        const sub = path.join(dir, h.name);
        if (!(await hayAlgunFichero(sub))) await fs.rm(sub, { recursive: true, force: true }).catch(() => {});
    }
}

/** ¿Hay algún fichero (no basura del sistema ni la guía) a CUALQUIER profundidad? Sin tope: recopilarTodo para a 8
 *  niveles, y decidir con él que una carpeta está vacía podría borrar lo que hubiera más hondo. Si no se puede leer
 *  una carpeta, se responde que sí (no se borra lo que no se ha podido mirar). */
async function hayAlgunFichero(dir) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return true; }
    for (const e of ents) {
        if (ES_BASURA_SISTEMA(e.name) || e.name === NOMBRE_GUIA) continue;
        if (!e.isDirectory()) return true;
        if (await hayAlgunFichero(path.join(dir, e.name))) return true;
    }
    return false;
}

const SEPARADOR = new RegExp('[/' + String.fromCharCode(92, 92) + ']');   // «/» o «\», sea cual sea el sistema
const ES_BASURA_SISTEMA = (n) => n.startsWith('@') || n.startsWith('#') || n === '.DS_Store' || n === 'Thumbs.db';
async function recopilarTodo(dir, nivel = 8) {
    const out = [];
    if (nivel < 0) return out;
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) {
        if (ES_BASURA_SISTEMA(e.name) || e.name === NOMBRE_GUIA) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...await recopilarTodo(p, nivel - 1));
        else out.push(p);
    }
    return out;
}

/**
 * PRE-PASO del Inbox (agrupado B): los GRUPOS declarados en un `_guia.json` (ficheros sueltos que forman UN
 * audiolibro/obra) se materializan MOVIÉNDOLOS a una subcarpeta, para que la autodetección del vigilante los
 * trate como una unidad (audio→audiolibro; una obra se marca con accion:'obra' en la subcarpeta). Recursivo
 * y acotado; solo carpetas ESTABLES; los grupos ya procesados se vacían del _guia.json.
 */
async function procesarGruposGuia(dir = INBOX, nivel = 8) {
    if (nivel < 0) return;
    if (carpetaReservada(dir)) return;   // en revisión en el panel (L-14)
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        if (e.isDirectory() && !ignorarEntrada(e.name)) await procesarGruposGuia(path.join(dir, e.name), nivel - 1);
    }
    let guia;
    try { guia = await leerGuia(dir); } catch { guia = null; }
    if (!guia || !guia.grupos || !guia.grupos.length) return;
    if (!(await carpetaEstable(dir))) return;
    const pendientes = [];   // grupos que no se pudieron mover enteros: se conservan en la guía
    for (const grupo of guia.grupos) {
        // El nombre es la subcarpeta y el título: nunca «.», «..» ni oculto (saldría de la carpeta o desaparecería).
        let nombre = String(grupo.nombre || '').replace(/[/\\:*?"<>|]/g, '_').trim();
        if (!nombre || nombre.startsWith('.')) nombre = grupo.tipo === 'obra' ? 'Obra' : 'Audiolibro';
        const presentes = [];
        for (const rel of grupo.archivos) {
            const partes = String(rel).split('/');
            if (partes.some((p) => !p || p === '.' || p === '..')) continue;   // nunca fuera de esta carpeta
            const a = path.join(dir, ...partes);
            if (await rutaExiste(a)) presentes.push(a);
        }
        if (!presentes.length) continue; // ya movidos/desaparecidos → se descarta al vaciar grupos
        // Encargo 23 de BiblioLud (X-10): una subcarpeta que YA existe no se reutiliza. Dos grupos «Audiolibro» acababan
        // en la misma, y el vigilante los catalogaba como uno.
        const destino = await nombreLibre(dir, nombre);
        await fs.mkdir(destino, { recursive: true });
        const fallidos = [];
        for (const a of presentes) {
            try { await fs.rename(a, await nombreLibre(destino, path.basename(a))); }
            catch (err) { fallidos.push(path.relative(dir, a).split(path.sep).join('/')); console.warn(`  ⚠️  Grupo «${nombre}»: no se pudo mover «${path.basename(a)}» (${err.message}).`); }
        }
        if (fallidos.length) pendientes.push({ ...grupo, archivos: fallidos });
        // Si la subcarpeta tomó otro nombre (« (2)»), la obra conserva el título del grupo.
        if (grupo.tipo === 'obra') {
            const perfil = path.basename(destino) !== nombre ? { obra: nombre } : undefined;
            await escribirGuia(destino, { accion: 'obra', ...(perfil ? { perfil } : {}) }).catch(() => {});
        }
        console.log(`  🧩 Grupo «${nombre}» (${grupo.tipo}): ${presentes.length - fallidos.length} fichero(s) → «${path.basename(destino)}/» (se agrupará como una unidad).`);
    }
    await escribirGuia(dir, { ...guia, grupos: pendientes }).catch(() => {}); // grupos consumidos (los fallidos, se quedan)
}

async function procesarCola() {
    if (procesando || !vigilanteActivo) return; // pausado desde el panel → los ficheros esperan en el Inbox
    procesando = true;
    actividadActual = 'Ingesta del Inbox';
    // El turno pesado de la unidad en curso (se suelta al pasar a la siguiente). Se declara FUERA del try: el
    // `finally` lo suelta, y declarado dentro no existía allí → ReferenceError en el `finally`, que se saltaba el
    // `procesando = false` y el turno quedaba tomado para siempre (19-nov: el Vigilante, el mantenimiento y los pasos
    // pesados de PreProceso parados desde el final de un lote hasta el siguiente reinicio).
    let soltarTurnoIngesta = null;
    try {
        let totalProcesadas = 0;
        const tally = {};
        await expandirComprimidos();          // .zip suelto → carpeta (drop) ANTES de listar unidades
        await procesarGruposGuia();           // guía: grupos de ficheros → subcarpetas (agrupado B)
        await envolverAudiosSueltos();        // audio monolítico suelto → subcarpeta → audiolibro (no ignorar)
        await aplicarAccionesGuiaFs();        // guía: explotar/aplanar (mutan FS) ANTES de listar unidades
        let unidades = await listarUnidades();
        if (unidades.length) ultimaActividad = Date.now(); // hay trabajo: posponer el mantenimiento
        while (unidades.length) {
            console.log(`\n📥 Procesando ${unidades.length} unidad(es) del Inbox...`);
            let procesadas = 0;
            for (const u of unidades) {
                // TURNO DE TRABAJO PESADO (utils/turno-pesado.js): UNA unidad cada vez, alternándose con los pasos
                // pesados de PreProceso. Sin esto, la ingesta rasterizaba mientras PreProceso cosía o inspeccionaba con
                // visión y el contenedor reventaba su tope de memoria (17-nov: dos OOM en una hora).
                soltarTurnoIngesta?.();
                soltarTurnoIngesta = await tomarTurno('Ingesta del Inbox');
                // PAUSA desde el panel: se detiene tras el documento en curso; el resto espera en el
                // Inbox y se reanuda al reactivar el vigilante (igual que el Mantenimiento cede el turno).
                if (!vigilanteActivo) break;
                // SOFTWARE (guía): copia verbatim EN BLOQUE + UN registro naturaleza:'software'. No pasa por
                // el pipeline por-fichero (no cataloga cada .exe/.dll). Recicla el origen tras verificar la copia.
                if (u.esSoftware) {
                    console.log(`\n💿 Software «${path.basename(u.carpeta)}»: catalogando (bloque verbatim, 1 registro)…`);
                    try {
                        const rs = await ingestarSoftware(u.carpeta);
                        if (rs.ok) {
                            console.log(`  ✔ software «${rs.titulo}» · ${rs.ficheros} ficheros · CDU ${rs.cdu} · ${rs.web}`);
                            tally.software = (tally.software || 0) + 1; procesadas++;
                        } else {
                            console.warn(`  ✗ software: ${rs.motivo} (se CONSERVA el origen)`);
                            if (rs.permanente) omitidasDefinitivas.add(u.carpeta);
                            else aplazarCarpeta(u.carpeta, rs.motivo);
                        }
                    } catch (err) { console.error(`  ✗ software falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // INTACTA (guía): la carpeta se conserva ÍNTEGRA en el árbol CDU y deja UN registro que apunta
                // a ella (naturaleza:'material', con su explorador). No se procesa su contenido.
                if (u.esIntacta) {
                    console.log(`\n📦 Intacta «${path.basename(u.carpeta)}»: conservando íntegra (1 registro)…`);
                    try {
                        const ri = await ingestarIntacta(u.carpeta);
                        if (ri.ok) {
                            console.log(`  ✔ «${ri.titulo}» · ${ri.ficheros} ficheros · CDU ${ri.cdu} · ${ri.web}`);
                            tally.intacta = (tally.intacta || 0) + 1; procesadas++;
                        } else {
                            console.warn(`  ✗ intacta: ${ri.motivo} (se CONSERVA el origen)`);
                            if (ri.permanente) omitidasDefinitivas.add(u.carpeta);
                            else aplazarCarpeta(u.carpeta, ri.motivo);
                        }
                    } catch (err) { console.error(`  ✗ intacta falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // LIBRO + MATERIAL AUXILIAR (guía): el documento principal por el PIPELINE NORMAL (libro de
                // pleno derecho, ISBN/CDU/metadatos) + el material (código, datasets…) conservado verbatim junto
                // a él (ruta_fija), visible en el explorador de la ficha. NO es transmedia ni colección.
                if (u.esLibroMaterial) {
                    console.log(`\n📖 Libro + material «${path.basename(u.carpeta)}»: catalogando el libro (pipeline normal) y adjuntando el material…`);
                    try {
                        const rlm = await ingestarLibroConMaterial(u.carpeta);
                        if (rlm.ok) {
                            console.log(`  ✔ libro «${rlm.titulo}»${rlm.duplicado ? ' (ya existía)' : ''} · ${rlm.material} elemento(s) de material adjunto · CDU ${rlm.cdu || '—'} · ${rlm.web || ''}`);
                            tally.libroMaterial = (tally.libroMaterial || 0) + 1; procesadas++;
                        } else {
                            console.warn(`  ✗ libro + material: ${rlm.motivo} (se CONSERVA el origen)`);
                            if (rlm.permanente) {
                                omitidasDefinitivas.add(u.carpeta);
                                await escribirAvisoNoCatalogable(u.carpeta, { motivo: rlm.motivo, porExtension: {}, faltanSfv: [] },
                                    { donde: 'se queda en el Inbox sin catalogar' });
                            } else aplazarCarpeta(u.carpeta, rlm.motivo);
                        }
                    } catch (err) { console.error(`  ✗ libro + material falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // TRANSMEDIA: copia el árbol verbatim al CDU + cataloga (un doc por PDF, audios, ruta_fija) y
                // recicla el origen SOLO tras verificar la copia. No pasa por el pipeline normal por-fichero.
                if (u.esTransmedia) {
                    console.log(`\n📦 Transmedia «${path.basename(u.carpeta)}»: catalogando (estructura preservada)…`);
                    try {
                        const rt = await ingestarTransmedia(u.carpeta);
                        if (rt.ok) {
                            console.log(rt.insertados
                                ? `  ✔ ${rt.insertados} documento(s) · CDU ${rt.cdu} · ${rt.web}`
                                : `  ✔ contenido preservado verbatim (0 documentos catalogables, p. ej. CD interactivo) · ${rt.web}`);
                            tally.transmedia = (tally.transmedia || 0) + 1; procesadas++;
                        } else {
                            console.warn(`  ✗ transmedia: ${rt.motivo} (se CONSERVA el origen)`);
                            if (rt.permanente) omitidasDefinitivas.add(u.carpeta); // duplicado real: no reintentar (evita bucle)
                            else aplazarCarpeta(u.carpeta, rt.motivo);
                        }
                    } catch (err) { console.error(`  ✗ transmedia falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // AUDIO DE UN DOCUMENTO: la carpeta se copia (verificada) a «Audio/» dentro de la carpeta del documento,
                // que gana la lista de pistas; el origen va a la Papelera. Una copia idéntica de un audio ya adjunto va
                // directa a la Papelera. Ver utils/audio-de-documento.js.
                if (u.esAudioDeDocumento) {
                    console.log(`\n🎧 Audio de «${u.doc.titulo}»: adjuntando «${path.basename(u.carpeta)}»…`);
                    try {
                        if (!(await carpetaEstable(u.carpeta))) { console.log('  ⏳ aún copiándose — se espera.'); continue; }
                        // Títulos de pista ricos (ID3), disco y duración: los mismos que tendría un audiolibro.
                        const plan = await analizarAudiolibro(u.carpeta, { unaObra: true }).catch(() => null);
                        const pistas = plan?.unidades?.[0]?.audios?.map((a) => ({ rel: a.rel, titulo: a.titulo, grupo: a.grupo, duracion: a.duracion })) || null;
                        const r = await adjuntarAudio(await conectarDB(), u.doc, u.carpeta, { pistas, mover: false, ejecutar: true });
                        if (r.ok) {
                            const que = r.accion === 'duplicado' ? 'copia idéntica de su audio → Papelera'
                                : r.accion === 'segunda-copia' ? `otra copia distinta, guardada en «${path.basename(r.destino)}»`
                                    : `${r.pistas} pistas en «${path.basename(r.destino)}»`;
                            console.log(`  ✔ ${que} · ${u.doc.ruta_base}`);
                            tally.audioDocumento = (tally.audioDocumento || 0) + 1; procesadas++;
                        } else {
                            console.warn(`  ✗ audio de documento: ${r.motivo} (se CONSERVA el origen)`);
                            aplazarCarpeta(u.carpeta, r.motivo);
                        }
                    } catch (err) { console.error(`  ✗ audio de documento falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // AUDIOLIBRO PURO: copia verbatim + 1 documento (playlist + carrusel) por audiolibro; recicla el
                // origen solo tras verificar la copia. No pasa por el pipeline normal por-fichero.
                if (u.esAudiolibro) {
                    console.log(`\n📀 Audiolibro «${path.basename(u.carpeta)}»: catalogando (playlist + carrusel)…`);
                    try {
                        const ra = await ingestarAudiolibro(u.carpeta, { unaObra: !!u.porGuia });
                        const oks = (ra.resultados || []).filter((r) => r.ok);
                        if (ra.ok) {
                            oks.forEach((r) => console.log(`  ✔ «${r.titulo}» · ${r.audios} pistas · ${r.imagenes} imágenes`));
                            // Lo que NO entró se dice: antes un éxito parcial callaba las partes descartadas («ya
                            // catalogado»), que se quedaban en el Inbox sin que el log lo contara (14-dic).
                            (ra.resultados || []).filter((r) => !r.ok)
                                .forEach((r) => console.warn(`  ⚠️  «${r.titulo}»: ${r.motivo} — esa parte se queda en el Inbox`));
                            tally.audiolibro = (tally.audiolibro || 0) + oks.length; procesadas++;
                        }
                        else {
                            console.warn(`  ✗ audiolibro: ${(ra.resultados || [])[0]?.motivo || 'sin resultado'} (se CONSERVA el origen)`);
                            if (ra.permanente) omitidasDefinitivas.add(u.carpeta); // ya catalogado: no reintentar (evita bucle)
                            else aplazarCarpeta(u.carpeta, (ra.resultados || [])[0]?.motivo || ra.motivo || 'sin resultado');
                        }
                    } catch (err) { console.error(`  ✗ audiolibro falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // COLECCIÓN DE AUDIOLIBROS: copia verbatim + una colección con un doc por libro (audiolibro),
                // por PDF y por vídeo; recicla el origen solo tras verificar la copia.
                if (u.esColeccionAudio) {
                    console.log(`\n📚 Colección de audiolibros «${path.basename(u.carpeta)}»: catalogando…`);
                    try {
                        const rc = await ingestarColeccionAudiolibros(u.carpeta, {});
                        const oks = (rc.resultados || []).filter((r) => r.ok);
                        // Motivo: el de la colección o, si no se detectó ninguna, el general (antes se perdía y el
                        // log decía solo «sin resultado»).
                        const motivoCol = (rc.resultados || [])[0]?.motivo || rc.motivo || 'sin resultado';
                        const definitivo = rc.permanente || (rc.resultados || []).some((r) => r.permanente);
                        if (rc.ok) { oks.forEach((r) => console.log(`  ✔ «${r.coleccion}» · ${r.insertados} miembro(s)${r.videos ? ` (incl. ${r.videos} vídeo/s)` : ''}`)); tally.coleccionAudio = (tally.coleccionAudio || 0) + oks.length; procesadas++; }
                        else if (!(rc.resultados || []).length) {
                            // NO HAY COLECCIÓN dentro (p. ej. la guía dijo «colección» de un único audiolibro de
                            // 20 pistas, «20 Philosophers in 90 Minutes», 5-dic): se intenta como AUDIOLIBRO suelto,
                            // que es lo que es. Si tampoco, se aplaza (no se reintenta cada 10 s).
                            console.warn(`  ✗ colección de audiolibros: ${motivoCol} → se intenta como AUDIOLIBRO suelto…`);
                            const ra = await ingestarAudiolibro(u.carpeta, {});
                            const oka = (ra.resultados || []).filter((r) => r.ok);
                            if (ra.ok) { oka.forEach((r) => console.log(`  ✔ «${r.titulo}» · ${r.audios} pistas · ${r.imagenes} imágenes`)); tally.audiolibro = (tally.audiolibro || 0) + oka.length; procesadas++; }
                            else {
                                const motivoA = (ra.resultados || [])[0]?.motivo || ra.motivo || 'sin resultado';
                                console.warn(`  ✗ audiolibro: ${motivoA} (se CONSERVA el origen)`);
                                if (ra.permanente) omitidasDefinitivas.add(u.carpeta);
                                else aplazarCarpeta(u.carpeta, `ni colección ni audiolibro (${motivoA})`);
                            }
                        } else {
                            console.warn(`  ✗ colección de audiolibros: ${motivoCol} (se CONSERVA el origen)`);
                            if (definitivo) omitidasDefinitivas.add(u.carpeta); // ya existe: no reintentar (evita bucle)
                            else aplazarCarpeta(u.carpeta, motivoCol);
                        }
                    } catch (err) { console.error(`  ✗ colección de audiolibros falló: ${err.message} (se CONSERVA el origen)`); aplazarCarpeta(u.carpeta, err.message); }
                    continue;
                }
                // Comprobar si el archivo terminó de escribirse (o es un fantasma de 0 bytes).
                const estabilidad = await verificarEstabilidad(u.rutas);
                if (estabilidad === 'fantasma') {
                    const nombre = `${path.basename(u.rutas[0])}${u.rutas.length > 1 ? ` (+${u.rutas.length - 1})` : ''}`;
                    console.warn(`  👻 ${nombre}: 0 bytes durante >${Math.round(HUERFANO_TIMEOUT_MS / 60000)} min → Cuarentena/ilegibles (redescargar y reemplazar).`);
                    await enviarAIlegibles(u.rutas, { titulo: path.basename(u.rutas[0]), mensaje: 'transferencia incompleta (0 bytes)' });
                    // La carpeta (buzón de primer nivel) no se borra.
                    for (const r of u.rutas) huerfanosVistos.delete(r);
                    tally.ilegible = (tally.ilegible || 0) + 1;
                    continue;
                }
                if (estabilidad !== 'estable') {
                    console.log(`  ⏳ ${path.basename(u.rutas[0])}: aún escribiéndose; se reintenta en el próximo escaneo.`);
                    continue;
                }
                const out = await procesarUnidad(u);
                if (out) tally[out] = (tally[out] || 0) + 1;
                // Un OMITIDO (DRM…) no es avance: si contara, una pasada solo de omitidos volvería a listar sin fin.
                if (out !== 'omitido') procesadas++;
                await new Promise(res => setTimeout(res, PAUSA_MS)); // ritmo
            }
            totalProcesadas += procesadas;
            if (!vigilanteActivo) { console.log(`  ⏸️  Vigilante PAUSADO: ingesta detenida (${totalProcesadas} procesada(s)); el resto espera en el Inbox.`); break; }
            // Si en una pasada completa no se procesó nada (todo inestable), salir y esperar al
            // próximo escaneo periódico — así no entramos en un bucle re-listando lo inestable.
            if (procesadas === 0) break;
            unidades = await listarUnidades(); // recoger lo que llegó mientras procesábamos
        }
        // Tras procesar: poda subcarpetas vacías (docs ya catalogados, covers/ ya consumidas) y RETIRA las
        // carpetas de primer nivel que ya no tienen nada que catalogar (vacías / solo basura / subcarpetas
        // vacías) — incluidas las colecciones (ya NO se conservan como buzón vacío). Se conserva solo lo que
        // aún tenga un documento no trivial, material conservable (audio) o testigo .noborrar.
        if (totalProcesadas > 0) {
            console.log(resumenLote(tally, totalProcesadas)); // RESUMEN del lote (visible también en modo simple)
            // La limpieza de carpetas (poda + disolución) SOLO cuando el Vigilante NO está en pausa: si se pausó
            // a mitad de un lote, pueden quedar documentos SIN PROCESAR en las carpetas y no deben tocarse hasta
            // terminar. (Este era el disparador del borrado de «Alexandrina.2.Ancient Greece».)
            if (vigilanteActivo) {
                await protegerConservables().catch(() => {}); // marca .noborrar (audio/omitidos) ANTES de podar
                await podarVaciosInbox().catch(() => {});
                await disolverDropsVacios().catch(() => {});
            }
        }
        // Anuncio de reposo: solo en la TRANSICIÓN (tras procesar algo y quedar el Inbox vacío),
        // no en cada escaneo en vacío (evita spam cada VIGILANTE_ESCANEO_MS).
        if (totalProcesadas > 0 && !(await inboxTieneArchivos())) {
            console.log(`📭 Inbox vacío — ${totalProcesadas} unidad(es) procesada(s); la app queda en reposo.`);
            conformadorDormido = false; // nueva(s) ingesta(s) → el Conformador puede tener trabajo
        }
    } finally {
        soltarTurnoIngesta?.();
        procesando = false;
        actividadActual = null;
    }
}

function programarScan() {
    ultimaActividad = Date.now(); // llegó algo: reinicia el reloj de inactividad del mantenimiento
    clearTimeout(temporizador);
    temporizador = setTimeout(() => procesarCola().catch(e => console.error('Vigilante:', e)), REPOSO_MS);
}

/** Una pasada (un lote) de mantenimiento bajo el lock compartido. No solapa con la ingesta. */
async function ejecutarPasadaMantenimiento() {
    if (procesando) return { ok: false, ocupado: true, motivo: 'ocupado: hay ingesta o mantenimiento en curso' };
    // El turno pesado, sin esperar: si PreProceso está cosiendo o inspeccionando, el mantenimiento vuelve en la
    // próxima vuelta en vez de sumar su memoria a la de PreProceso (utils/turno-pesado.js).
    const soltarTurno = intentarTurno('Mantenimiento (Conformador)');
    if (!soltarTurno) return { ok: false, ocupado: true, motivo: `ocupado: «${estadoTurno().dueno}» en curso` };
    procesando = true;
    actividadActual = 'Mantenimiento (Conformador)';
    try {
        const r = await ejecutarMantenimiento({ debeAbortar: debeCederAIngesta });
        ultimaRevisionMant = Date.now();
        ultimaActividad = Date.now(); // reinicia el reloj: esperar REPOSO antes del siguiente lote
        if (Number.isFinite(r.pendientes) && r.pendientes >= 0)
            pendientesConformador = { valor: r.pendientes, en_espera_ia: r.en_espera_ia || 0, fecha: new Date().toISOString() };

        // Relleno perezoso de descripciones de clasificación (CDU/Dewey/LCC) en tandas pequeñas: acota
        // el coste de IA y, cuando todo está descrito, no hace ninguna llamada. MANTENIMIENTO_DESC_LOTE=0
        // lo desactiva. Si genera o quedan pendientes, el Conformador NO se duerme (sigue rellenando).
        let desc = { generadas: 0, fallos: 0, pendientes: 0 };
        if (!r.abortado) {
            const lote = Number(process.env.MANTENIMIENTO_DESC_LOTE ?? 5);
            try { desc = await rellenarDescripcionesFaltantes({ limite: lote }); }
            catch (e) { console.error('Mantenimiento (descripciones):', e.message); }
            if (desc.generadas) console.log(`🧹 Conformador: ${desc.generadas} descripción(es) de clasificación generadas (faltan ${desc.pendientes}).`);
        }

        // Dormir SOLO si no queda trabajo ni de documentos ni de descripciones.
        if (!r.abortado && r.pendientes === 0 && desc.pendientes === 0) {
            conformadorDormido = true;
            if (r.revisados > 0)
                console.log('🧹 Conformador: cola vacía — en reposo hasta la próxima ingesta.');
        } else if (!r.abortado && r.revisados === 0 && r.en_espera_ia && !desc.generadas) {
            // Lo que queda espera IA (U-3): dormir hasta que venza la primera espera, sin recontar en cada vuelta.
            conformadorDormido = true;
            despertarConformadorEn = proximaEsperaIAConformador();
            console.log(`🧹 Conformador: quedan ${r.pendientes} pendientes, ${r.en_espera_ia} esperando IA (política «${modoIAConformador()}»)`
                + (despertarConformadorEn ? `; vuelve a mirar a las ${new Date(despertarConformadorEn).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}.` : '.'));
        }
        return { ok: true, ...r, descripciones: desc };
    } catch (e) {
        console.error('Mantenimiento:', e.message);
        return { ok: false, motivo: e.message };
    } finally {
        soltarTurno();
        procesando = false;
        actividadActual = null;
    }
}

/**
 * Pasada AUTOMÁTICA: solo si el Inbox lleva inactivo lo suficiente y nada más corre. Cede el
 * turno en cuanto algo llega al Inbox (debeAbortar). Por lotes: el siguiente tick continúa.
 */
async function quizasMantenimiento() {
    // ¿Expiró un apagado temporal?
    if (modoConformador === 'apagado-hasta' && Date.now() >= conformadorApagadoHasta) {
        modoConformador = 'diferido';
        conformadorApagadoHasta = null;
        conformadorDormido = false;
        console.log('🧹 Conformador: pausa temporal expirada → modo diferido.');
        guardarModoConformador(); // si no, tras un reinicio volvería a cargarse la pausa ya vencida
    }
    if (modoConformador === 'apagado' || modoConformador === 'apagado-hasta') return;
    // Dormido porque lo que quedaba esperaba IA: al vencer la espera, vuelve a probar.
    if (conformadorDormido && despertarConformadorEn && Date.now() >= despertarConformadorEn) {
        conformadorDormido = false;
        despertarConformadorEn = null;
    }
    if (procesando || conformadorDormido || mantManualEnCurso) return; // dormido = cola vacía; o ya hay manual en curso
    if (Date.now() - ultimaActividad < MANTENIMIENTO_REPOSO_MS) return;
    if (await debeCederAIngesta()) return; // prioridad a la ingesta SOLO si el vigilante está activo
    const r = await ejecutarPasadaMantenimiento();
    return !!r?.ok;
}

/**
 * Pasada de CAMPAÑAS DE FONDO (roles, huecos, autores, descripciones): independiente del Conformador
 * por-documento — cada campaña tiene su propio ajuste activa/lote/cadencia y decide dentro si le toca.
 * Se dispara al reposo, comparte el lock con la ingesta y le cede el turno. Es opt-in por campaña (todas
 * arrancan desactivadas), por eso no depende del modo del Conformador.
 */
async function quizasCampanas() {
    if (procesando || mantManualEnCurso) return;
    if (Date.now() - ultimaActividad < MANTENIMIENTO_REPOSO_MS) return;
    if (await debeCederAIngesta()) return;
    const soltarTurno = intentarTurno('Campañas de fondo');   // PreProceso en un paso pesado → a la próxima vuelta
    if (!soltarTurno) return;
    procesando = true;
    actividadActual = 'Campañas de fondo';
    try {
        const r = await ejecutarCampanasDebidas({ debeAbortar: debeCederAIngesta, alEmpezar: (id) => { actividadActual = `Campaña: ${etiquetaCampana(id)}`; } });
        if (r.lanzadas) ultimaActividad = Date.now(); // se hizo trabajo: reinicia el reloj de reposo
        return r.lanzadas > 0;
    } catch (e) {
        console.error('Campañas de fondo:', e.message);
        return false;
    } finally {
        soltarTurno();
        procesando = false;
        actividadActual = null;
    }
}

/**
 * Disparo MANUAL de UNA campaña (botón «Ejecutar ahora» del panel): lanza UNA tanda en segundo plano,
 * saltándose la espera de reposo pero respetando el lock y cediendo a la ingesta. Devuelve de inmediato.
 */
// Tanda suelta en curso («Ahora»): se puede detener (encargo 20, U-11) con /campanas/completar/detener.
let tandaManualId = null;
let pararTandaManual = false;

export function ejecutarCampanaAhora(id) {
    if (!existeCampana(id)) return { ok: false, codigo: 404, motivo: 'campaña desconocida' };
    if (procesando || mantManualEnCurso) {
        // Mensaje INFORMATIVO: dice QUÉ tiene el lock (ingesta / mantenimiento / otra campaña).
        const quien = actividadActual || (mantManualEnCurso ? 'Mantenimiento manual' : 'otro proceso');
        return { ok: false, motivo: `Ocupado: «${quien}» en curso. Se ejecuta un proceso pesado a la vez; espera a que termine.` };
    }
    const soltarTurno = intentarTurno(`Campaña: ${etiquetaCampana(id)}`);
    if (!soltarTurno) return { ok: false, motivo: `Ocupado: «${estadoTurno().dueno}» en curso. Se ejecuta un proceso pesado a la vez; espera a que termine.` };
    procesando = true;
    actividadActual = `Campaña: ${etiquetaCampana(id)}`;
    tandaManualId = id;
    pararTandaManual = false;
    (async () => {
        try {
            const db = await conectarDB();
            const cfg = await leerAjustesCampanas(db);
            const limite = (cfg[id] && cfg[id].lote) || 25; // una sola tanda del tamaño configurado
            // Cede a la ingesta y, ahora, también a la orden de detener (las campañas por fichas paran entre una y otra).
            const debeAbortar = async () => pararTandaManual || await debeCederAIngesta();
            const r = await ejecutarCampana(db, id, { limite, debeAbortar });
            console.log(`🎯 [Campaña ${id}] (manual) ${r.procesados} procesados · ${r.cambios} cambios · ${r.pendientes} pendientes`
                + (pararTandaManual ? ' · detenida por el usuario.' : '.'));
            if (r.sinIA) registrarEsperaSinIA(id);   // el planificador espera también (U-1)
        } catch (e) {
            console.error(`Campaña ${id} (manual):`, e.message);
        } finally {
            soltarTurno();
            procesando = false;
            actividadActual = null;
            tandaManualId = null;
            pararTandaManual = false;
        }
    })();
    return { ok: true, mensaje: `Campaña «${etiquetaCampana(id)}» lanzada (una tanda). Verás su progreso abajo.` };
}

// ── Backfill COMPLETO de una campaña (drenaje): encadena tandas hasta pendientes=0 ────────────
let drenajeId = null;       // id de la campaña que se está vaciando (o null)
let pararDrenaje = false;   // señal de STOP del drenaje
let finDrenaje = null;      // cómo acabó el último: { id, etiqueta, motivo, tandas, fecha } (encargo 20, U-1/U-12)

// «Completar» se ANOTA en la BD al empezar y se borra al acabar: si un reinicio lo corta, el arranque lo dice (U-12).
async function anotarDrenaje(id) {
    try {
        await (await conectarDB()).collection('ajustes').updateOne({ _id: 'campanas_drenaje' },
            id ? { $set: { id, inicio: new Date() } } : { $unset: { id: '', inicio: '' } }, { upsert: true });
    } catch { /* best-effort */ }
}
async function revisarDrenajeInterrumpido() {
    try {
        const d = await (await conectarDB()).collection('ajustes').findOne({ _id: 'campanas_drenaje' });
        if (!d?.id) return;
        finDrenaje = { id: d.id, etiqueta: etiquetaCampana(d.id), motivo: 'interrumpido por un reinicio del servidor', tandas: null, fecha: new Date().toISOString() };
        console.log(`🎯 «Completar» de «${etiquetaCampana(d.id)}» (empezado ${new Date(d.inicio).toLocaleString('es-ES')}) se cortó con el reinicio: no se reanuda solo.`);
        await anotarDrenaje(null);
    } catch { /* sin BD todavía */ }
}

/**
 * Vacía una campaña ENTERA en segundo plano: repite tandas hasta que no queden pendientes, cediendo el
 * turno a la ingesta entre tandas (respeta el lock único). Ideal para un backfill completo (p. ej. roles).
 * Solo uno a la vez. Devuelve de inmediato; el progreso y el nº de pendientes se ven en el panel.
 */
export function ejecutarCampanaCompleta(id) {
    if (!existeCampana(id)) return { ok: false, codigo: 404, motivo: 'campaña desconocida' };
    if (drenajeId) return { ok: false, motivo: `Ya hay un backfill completo en curso («${etiquetaCampana(drenajeId)}»). Deténlo antes.` };
    if (procesando || mantManualEnCurso) return { ok: false, motivo: `Ocupado: «${actividadActual || 'otro proceso'}» en curso. Inténtalo cuando termine.` };
    drenajeId = id;
    pararDrenaje = false;
    finDrenaje = null;
    const dormir = (s) => new Promise((r) => setTimeout(r, s * 1000));
    // Espera interrumpible (la orden de detener la corta).
    const esperarHasta = async (ts) => { while (!pararDrenaje && Date.now() < ts) await dormir(Math.min(10, Math.max(1, (ts - Date.now()) / 1000))); };
    let motivoFin = null;
    (async () => {
        let vueltas = 0;
        try {
            const db = await conectarDB();
            anotarDrenaje(id);
            // Pendientes de la tanda anterior: una tanda TERMINADA que no los baja, sea por lo que sea (sin IA, un
            // documento que falla siempre, un filtro que vuelve a coger lo sellado…), PARA el drenaje y lo dice. Antes
            // repetía la misma tanda cada segundo, sin fin, leyendo Atlas en cada vuelta (encargo 20, U-1).
            let antes = null;
            console.log(`🎯 Backfill COMPLETO de «${etiquetaCampana(id)}» iniciado.`);
            while (!pararDrenaje) {
                // El interruptor general también manda sobre «Completar» (U-12).
                if (!(await campanasEncendidas(db))) { motivoFin = 'las campañas se apagaron con el interruptor general'; break; }
                if (procesando || mantManualEnCurso) { await dormir(2); continue; } // otro proceso tiene el lock
                procesando = true;
                if (await debeCederAIngesta()) { procesando = false; await dormir(5); continue; } // prioridad a la ingesta
                const soltarTurno = intentarTurno(`Backfill: ${etiquetaCampana(id)}`);
                if (!soltarTurno) { procesando = false; await dormir(5); continue; } // PreProceso en un paso pesado
                actividadActual = `Backfill: ${etiquetaCampana(id)}`;
                let r = null;
                try {
                    const cfg = await leerAjustesCampanas(db);
                    const limite = (cfg[id] && cfg[id].lote) || 25;
                    r = await ejecutarCampana(db, id, { limite, debeAbortar: debeCederAIngesta });
                } finally {
                    soltarTurno();
                    procesando = false;
                    actividadActual = null;
                }
                vueltas++;
                if (r && r.pendientes === 0) { motivoFin = 'completo'; console.log(`🎯 Backfill «${etiquetaCampana(id)}» COMPLETO (${vueltas} tandas).`); break; }
                if (!r || r.abortado) { await dormir(5); continue; }   // cedió a la ingesta: no cuenta como tanda sin avance
                if (r.sinIAPorPolitica) {
                    // Con la política «ninguna» lo que queda necesita IA: esperar no lo arregla.
                    motivoFin = `quedan ${r.pendientes} que necesitan IA y la campaña tiene la IA en «ninguna»`;
                    console.log(`🎯 Backfill «${etiquetaCampana(id)}» PARADO: ${motivoFin}.`);
                    break;
                }
                if (r.sinIA) {
                    // Sin IA: espera lo mismo que el planificador (y se ve en `esperaIAHasta`), y vuelve a probar.
                    const hasta = registrarEsperaSinIA(id);
                    console.log(`🎯 Backfill «${etiquetaCampana(id)}»: sin IA disponible; espera hasta las ${new Date(hasta).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}.`);
                    await esperarHasta(hasta);
                    antes = null;
                    continue;
                }
                if (antes !== null && r.pendientes >= antes) {
                    motivoFin = `la última tanda no bajó los pendientes (${r.pendientes}): ${r.procesados} procesados, ${r.cambios} cambios`
                        + (r.fallidos ? `, ${r.fallidos} con error` : '') + '. Mira el registro; el planificador lo seguirá intentando a su ritmo';
                    console.log(`🎯 Backfill «${etiquetaCampana(id)}» PARADO: ${motivoFin}.`);
                    break;
                }
                if (antes === null && r.procesados === 0) {
                    motivoFin = `la tanda no procesó nada y quedan ${r.pendientes} pendientes (¿sin IA con la política «ninguna»?)`;
                    console.log(`🎯 Backfill «${etiquetaCampana(id)}» PARADO: ${motivoFin}.`);
                    break;
                }
                antes = r.pendientes;
                await dormir(1);
            }
            if (pararDrenaje) { motivoFin = 'detenido por el usuario'; console.log(`🎯 Backfill «${etiquetaCampana(id)}» detenido por el usuario.`); }
        } catch (e) {
            motivoFin = 'error: ' + e.message;
            console.error(`Backfill ${id}:`, e.message);
        } finally {
            finDrenaje = { id, etiqueta: etiquetaCampana(id), motivo: motivoFin || 'terminado', tandas: vueltas, fecha: new Date().toISOString() };
            anotarDrenaje(null);
            drenajeId = null;
            pararDrenaje = false;
        }
    })();
    return { ok: true, mensaje: `Backfill completo de «${etiquetaCampana(id)}» en marcha (se detiene solo al llegar a 0).` };
}

/** Detiene el backfill completo en curso (si lo hay) o, si no, la tanda suelta en curso («Ahora», U-11). */
export function pararCampanaCompleta() {
    if (drenajeId) {
        pararDrenaje = true;
        return { ok: true, mensaje: `Deteniendo el backfill de «${etiquetaCampana(drenajeId)}»…` };
    }
    if (tandaManualId) {
        pararTandaManual = true;
        return { ok: true, mensaje: `Deteniendo la tanda de «${etiquetaCampana(tandaManualId)}»: acaba la ficha en curso y para.` };
    }
    return { ok: false, motivo: 'no hay ningún backfill completo ni tanda en curso' };
}

/** Estado del backfill completo (para el panel). `tanda` = la tanda suelta en curso; `ultimo` = cómo acabó el último. */
export function estadoDrenaje() {
    return {
        id: drenajeId, etiqueta: drenajeId ? etiquetaCampana(drenajeId) : null,
        tanda: tandaManualId ? { id: tandaManualId, etiqueta: etiquetaCampana(tandaManualId), deteniendo: pararTandaManual } : null,
        ultimo: finDrenaje,
    };
}

/**
 * Disparo MANUAL del Conformador (vía API): vacía TODO el backlog en segundo plano, lote a lote,
 * saltándose la espera de inactividad. Cede a la ingesta entre lotes. Devuelve de inmediato.
 */
// Topes de la pasada manual (encargo 20, U-10).
export const MANT_INTERVALO_MAX_S = 24 * 3600;
export const MANT_ACTIVAR_MAX_S = 7 * 24 * 3600;

export function mantenimientoManual({ intervaloSegundos = 0, activarSegundos = 0 } = {}) {
    if (mantManualEnCurso) return { ok: false, motivo: 'ya hay un mantenimiento manual en curso' };
    const intN = Number(intervaloSegundos), actN = Number(activarSegundos);
    if (!Number.isFinite(intN) || intN < 0 || intN > MANT_INTERVALO_MAX_S)
        return { ok: false, codigo: 400, motivo: `intervalo: segundos entre rondas, de 0 a ${MANT_INTERVALO_MAX_S}` };
    if (!Number.isFinite(actN) || (actN !== -1 && (actN < 0 || actN > MANT_ACTIVAR_MAX_S)))
        return { ok: false, codigo: 400, motivo: `activar: 0 (ya), -1 (al quedar el Inbox inactivo) o segundos hasta ${MANT_ACTIVAR_MAX_S}` };
    mantManualEnCurso = true;
    pararMantManual = false;
    conformadorDormido = false; // forzar aunque la cola pareciera vacía
    const seg = Math.max(0, Number(intervaloSegundos) || 0);     // pausa entre rondas (0 = continuo)
    const activar = Number(activarSegundos) || 0;                // 0 = ya · >0 = tras N s · -1 = al quedar el Inbox inactivo
    const lote = Number(process.env.MANTENIMIENTO_LOTE || 25);
    const dormir = (s) => new Promise(r => setTimeout(r, s * 1000));
    (async () => {
        try {
            // — Arranque programado —
            if (activar === -1) {
                console.log('🧹 Mantenimiento manual: esperando a que el Inbox quede inactivo…');
                while (!pararMantManual && await debeCederAIngesta()) await dormir(10);
            } else if (activar > 0) {
                console.log(`🧹 Mantenimiento manual: arrancará en ${activar}s…`);
                for (let t = 0; t < activar && !pararMantManual; t += 5) await dormir(Math.min(5, activar - t));
            }
            if (pararMantManual) { console.log('🧹 Mantenimiento manual cancelado antes de arrancar.'); return; }

            // — Rondas de LOTE, cediendo a la ingesta y reintentando hasta vaciar el backlog —
            console.log(`🧹 Mantenimiento manual iniciado (${seg > 0 ? `pausa ${seg}s entre rondas de ${lote}` : 'continuo, sin pausa'}).`);
            pasadaManual = { inicio: new Date().toISOString(), fin: null, rondas: 0, revisados: 0, cambios: 0, motivo_fin: null };
            let esperaOcupado = 5, erroresSeguidos = 0;
            while (!pararMantManual) {
                const r = await ejecutarPasadaMantenimiento();
                if (!r.ok) {
                    // Ocupado (ingesta, otra campaña, PreProceso): espera cada vez más, hasta 2 min. Un ERROR de verdad
                    // (la BD no responde…) tres veces seguidas → para y lo dice (antes reintentaba cada 5 s sin fin).
                    if (!r.ocupado && ++erroresSeguidos >= 3) { pasadaManual.motivo_fin = 'error: ' + r.motivo; break; }
                    await dormir(Math.max(seg, esperaOcupado));
                    esperaOcupado = Math.min(esperaOcupado * 2, 120);
                    continue;
                }
                erroresSeguidos = 0;
                esperaOcupado = 5;
                if (r.abortado) { await dormir(Math.max(seg, 5)); continue; } // cedió a la ingesta → reintenta
                pasadaManual.rondas++;
                pasadaManual.revisados += r.revisados || 0;
                pasadaManual.cambios += r.cambios || 0;
                if (r.pendientes === 0) { pasadaManual.motivo_fin = 'completo'; console.log('🧹 Mantenimiento manual finalizado: backlog vacío.'); break; }
                if (!r.revisados && r.en_espera_ia) {
                    // Lo que queda espera IA (política del Conformador): repetir no adelanta nada.
                    pasadaManual.motivo_fin = `quedan ${r.pendientes} pendientes; ${r.en_espera_ia} esperan IA (política «${modoIAConformador()}»)`;
                    console.log(`🧹 Mantenimiento manual PARADO: ${pasadaManual.motivo_fin}.`);
                    break;
                }
                if (seg > 0) await dormir(seg);
            }
            if (pararMantManual) { pasadaManual.motivo_fin = 'detenido por el usuario'; console.log('🧹 Mantenimiento manual detenido por el usuario.'); }
        } finally {
            if (pasadaManual) { pasadaManual.fin = new Date().toISOString(); pasadaManual.motivo_fin ||= 'terminado'; }
            mantManualEnCurso = false; pararMantManual = false;
        }
    })().catch(e => { mantManualEnCurso = false; pararMantManual = false; console.error('Mantenimiento manual:', e.message); });

    const cuando = activar === -1 ? 'cuando el Inbox quede inactivo' : activar > 0 ? `en ${activar}s` : 'inmediatamente';
    return { ok: true, mensaje: `Mantenimiento programado (${cuando}; ${seg > 0 ? `${seg}s entre rondas de ${lote}` : 'continuo'}).` };
}

/**
 * Detiene el mantenimiento MANUAL en curso (o uno programado que aún espera su arranque) SIN tocar el modo.
 * Antes el panel lo paraba poniendo modo='apagado', y eso apagaba de paso el automático — sin forma de volver
 * a encenderlo desde el panel. El bucle mira la señal entre rondas: la ronda de 25 que esté a medias termina
 * (cortarla dejaría documentos a medio conformar).
 */
export function detenerMantenimientoManual() {
    if (!mantManualEnCurso) return { ok: false, motivo: 'no hay ningún mantenimiento manual en curso' };
    pararMantManual = true;
    return { ok: true, mensaje: 'Deteniendo el mantenimiento manual: acaba la ronda en curso y para. El modo no cambia.' };
}

/** Calcula el ms-epoch del siguiente hito temporal para 'apagado-hasta'. */
function calcularHasta(hasta) {
    const d = new Date();
    switch (hasta) {
        case 'proxima-hora':
            return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1, 0, 0, 0).getTime();
        case 'proximo-dia':
            return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
        case 'proxima-semana':
            return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7, 0, 0, 0, 0).getTime();
        default:
            return null;
    }
}

const MODOS_CONFORMADOR = ['diferido', 'apagado', 'apagado-hasta'];
// ¿Se ha cambiado el modo en ESTA sesión? La carga del arranque espera a Atlas; si en esos segundos alguien
// ya tocó el interruptor, su elección es más nueva que la guardada y la carga no debe pisarla.
let modoCambiadoEnSesion = false;

/**
 * Guarda el modo en Mongo (ajustes/_id:'conformador'). Sin esto, cada despliegue (git pull + contenedor
 * nuevo) lo devolvía EN SILENCIO al valor del .env: quien lo había encendido desde el panel creía que seguía
 * trabajando y llevaba días parado. Mismo patrón que «CDU sin IA» (utils/ajustes-ingesta.js). Best-effort:
 * si la BD falla, el modo sigue valiendo en memoria para esta sesión.
 */
async function guardarModoConformador() {
    try {
        await (await conectarDB()).collection('ajustes').updateOne(
            { _id: 'conformador' },
            { $set: { modo: modoConformador, apagadoHasta: conformadorApagadoHasta, ia: modoIAConformador(), fecha: new Date() } },
            { upsert: true });
        return true;
    } catch (e) {
        console.error('Conformador: no se pudo guardar el modo (queda solo en memoria):', e.message);
        return false;
    }
}

/** Carga el modo guardado (una vez, al arrancar). Si no hay nada guardado, se queda el del .env. */
async function cargarModoConformador() {
    try {
        const d = await (await conectarDB()).collection('ajustes').findOne({ _id: 'conformador' });
        if (!d || !MODOS_CONFORMADOR.includes(d.modo)) return false;
        if (modoCambiadoEnSesion) return true; // ya lo eligió alguien en el panel mientras cargaba
        if (MODOS_IA_CONFORMADOR.includes(d.ia)) fijarModoIAConformador(d.ia);   // su política de IA (U-3)
        modoConformador = d.modo;
        conformadorApagadoHasta = d.modo === 'apagado-hasta' ? (Number(d.apagadoHasta) || null) : null;
        // Una pausa temporal sin fecha no podría vencer nunca: se trata como manual. (Si ya venció mientras la
        // app estaba parada, la primera pasada de quizasMantenimiento la pasa a 'diferido' y lo guarda.)
        if (modoConformador === 'apagado-hasta' && !conformadorApagadoHasta) modoConformador = 'apagado';
        return true;
    } catch {
        return false; // sin BD todavía: se queda el valor del entorno
    }
}

/**
 * Cambia el modo del Conformador en caliente y lo guarda. NO toca una pasada manual en curso: para
 * eso está detenerMantenimientoManual (antes 'apagado' la paraba también, y apagar el automático y
 * parar la pasada eran la misma orden).
 * @param {object} opts
 * @param {'diferido'|'apagado'|'apagado-hasta'} opts.modo
 * @param {'proxima-hora'|'proximo-dia'|'proxima-semana'} [opts.hasta] — requerido si modo='apagado-hasta'
 */
export async function configurarConformador({ modo, hasta, ia } = {}) {
    // `ia` (encargo 20, U-3): la política de IA del Conformador, sola o junto con el modo.
    if (ia !== undefined && !MODOS_IA_CONFORMADOR.includes(ia))
        return { ok: false, motivo: `IA inválida: "${ia}". Valores: ${MODOS_IA_CONFORMADOR.join(', ')}.` };
    if (modo === undefined && ia !== undefined) {
        fijarModoIAConformador(ia);
        modoCambiadoEnSesion = true;
        conformadorDormido = false;          // con otra política, lo que esperaba IA puede avanzar
        despertarConformadorEn = null;
        console.log(`🧹 Conformador: IA → ${ia}`);
        const guardado = await guardarModoConformador();
        return { ok: true, ...estadoConformador(), guardado, ...(guardado ? {} : { aviso: 'No se pudo guardar en la base de datos: vale hasta el próximo reinicio.' }) };
    }
    if (!MODOS_CONFORMADOR.includes(modo))
        return { ok: false, motivo: `Modo inválido: "${modo}". Valores: diferido, apagado, apagado-hasta.` };

    if (modo === 'apagado-hasta') {
        const ts = calcularHasta(hasta);
        if (!ts)
            return { ok: false, motivo: `Periodo inválido: "${hasta}". Valores: proxima-hora, proximo-dia, proxima-semana.` };
        conformadorApagadoHasta = ts;
    } else {
        conformadorApagadoHasta = null;
    }

    modoConformador = modo;
    modoCambiadoEnSesion = true;
    if (ia !== undefined) fijarModoIAConformador(ia);
    if (modo === 'diferido') conformadorDormido = false;      // permitir que el auto compruebe pronto

    const info = modo === 'apagado-hasta'
        ? `apagado hasta ${new Date(conformadorApagadoHasta).toLocaleString('es-ES')}`
        : modo;
    console.log(`🧹 Conformador: modo → ${info}`);
    // Se ESPERA al guardado y se dice si no se pudo (U-7): tras un reinicio volvería el modo anterior.
    const guardado = await guardarModoConformador();
    return { ok: true, ...estadoConformador(), guardado, ...(guardado ? {} : { aviso: 'No se pudo guardar en la base de datos: vale hasta el próximo reinicio.' }) };
}

/** Devuelve el estado actual del Conformador (para GET /api/mantenimiento/estado y el panel). */
export function estadoConformador() {
    return {
        modo: modoConformador,
        dormido: conformadorDormido,
        mantenimientoManual: mantManualEnCurso,
        deteniendo: mantManualEnCurso && pararMantManual,    // se pidió parar; acaba la ronda en curso
        reposoMs: MANTENIMIENTO_REPOSO_MS,                   // para que el panel diga «tras N min» sin adivinarlo
        apagadoHasta: conformadorApagadoHasta ? new Date(conformadorApagadoHasta).toISOString() : null,
        ultimaRevision: ultimaRevisionMant ? new Date(ultimaRevisionMant).toISOString() : null,
        // Encargo 20: la política de IA (U-3), el último recuento de pendientes sin volver a contar y lo hecho en la
        // pasada manual en curso o la última (U-6). Campos añadidos.
        ia: modoIAConformador(),
        pendientes: pendientesConformador,
        pasada: pasadaManual,
        despertarPorIA: despertarConformadorEn ? new Date(despertarConformadorEn).toISOString() : null,
    };
}

/**
 * El interruptor del Vigilante SE RECUERDA entre reinicios (18-nov). Arrancaba siempre en pausa: tras un reinicio
 * inesperado (el OOM del 17-nov a las 23h, con 4.700 unidades en el Inbox) la ingesta quedaba parada EN SILENCIO
 * toda la noche hasta que alguien lo reactivaba en el panel. Ahora, si estaba activo, vuelve activo; si lo pausaste
 * tú, sigue en pausa; sin nada guardado (primera vez), manda VIGILANTE_AUTOSTART.
 *
 * En un FICHERO de logs/ y no en Mongo: Atlas lo comparte el PC, y un PC que arrancara la app heredaría el
 * «activo» del NAS y se pondría a catalogar su propio Inbox. logs/ es de cada máquina y el despliegue no lo toca
 * (el rsync lo excluye), así que sobrevive a reinicios y a despliegues.
 */
const FICHERO_ESTADO_VIGILANTE = path.join(
    path.isAbsolute(process.env.PATH_LOGS || 'logs') ? process.env.PATH_LOGS : path.resolve(RAIZ, process.env.PATH_LOGS || 'logs'),
    'estado-vigilante.json');

async function guardarEstadoVigilante() {
    try {
        await fs.mkdir(path.dirname(FICHERO_ESTADO_VIGILANTE), { recursive: true });
        await fs.writeFile(FICHERO_ESTADO_VIGILANTE, JSON.stringify({ activo: vigilanteActivo, fecha: new Date().toISOString() }, null, 2));
    } catch (e) {
        console.error('Vigilante: no se pudo guardar su estado (vale solo para esta sesión):', e.message);
    }
}

/** El estado guardado: true/false, o null si no hay nada guardado (o no se puede leer). */
async function cargarEstadoVigilante() {
    try {
        const d = JSON.parse(await fs.readFile(FICHERO_ESTADO_VIGILANTE, 'utf8'));
        return typeof d.activo === 'boolean' ? d.activo : null;
    } catch {
        return null;
    }
}

/** Pausa/reanuda el procesado del Inbox (sin parar la app). Pausado: los ficheros esperan. Se recuerda. */
export function configurarVigilante({ activo } = {}) {
    if (typeof activo === 'boolean') {
        vigilanteActivo = activo;
        console.log(`👁️  Vigilante ${activo ? 'REANUDADO' : 'PAUSADO'} desde el panel.`);
        guardarEstadoVigilante();    // en segundo plano: la respuesta no espera al disco
        if (activo) programarScan(); // al reanudar, procesa lo que se haya acumulado
    }
    return estadoVigilante();
}

/** Estado del vigilante (para el panel). `actividad` = qué tiene el lock ahora (o null si libre). */
export function estadoVigilante() {
    return { activo: vigilanteActivo, procesando, actividad: actividadActual };
}

export async function iniciarVigilante() {
    await fs.mkdir(INBOX, { recursive: true }).catch(() => {});
    // INBOX es la ruta INTERNA del contenedor (p. ej. /app/Inbox); el usuario ve la carpeta del HOST mapeada
    // por el bind mount (p. ej. "Biblioteca Digital/Inbox"). Se muestra INBOX_PUBLIC_PATH si está en .env.
    const inboxPublico = process.env.INBOX_PUBLIC_PATH || '';
    console.log(`👁️  Vigilante observando el Inbox${inboxPublico ? `: ${inboxPublico}` : ` (${INBOX} dentro del contenedor)`}`);
    // El interruptor como lo dejaste antes del reinicio (cargarEstadoVigilante); sin nada guardado, VIGILANTE_AUTOSTART.
    const guardadoVig = await cargarEstadoVigilante();
    if (guardadoVig !== null) vigilanteActivo = guardadoVig;
    const porque = guardadoVig === null ? 'VIGILANTE_AUTOSTART' : 'como estaba antes del reinicio';
    console.log(vigilanteActivo
        ? `   ▶️  Vigilante ACTIVO al arrancar (${porque}).`
        : `   ⏸️  Vigilante PAUSADO al arrancar (${porque}): actívalo desde el Panel de Control (los ficheros esperan en el Inbox).`);
    const sondeoMs = Number(process.env.VIGILANTE_POLL_MS || 1500);
    const watcher = chokidar.watch(INBOX, {
        ignoreInitial: false,
        awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 200 },
        depth: Number(process.env.VIGILANTE_DEPTH || 3), // Inbox/Colección/Subcarpeta/fichero = 3 niveles
        // En NAS/Docker los eventos inotify del host no siempre cruzan el bind mount
        // (sobre todo si el archivo se suelta por SMB/AFP): el evento 'add' nunca llega y
        // el Inbox parece "muerto". El sondeo recorre el Inbox cada VIGILANTE_POLL_MS y SÍ
        // detecta archivos nuevos. Activo por defecto; VIGILANTE_POLLING=0 lo desactiva
        // (p. ej. en local con inotify fiable, para no gastar CPU).
        usePolling: process.env.VIGILANTE_POLLING !== '0',
        interval: sondeoMs,
        binaryInterval: sondeoMs,
    });
    watcher.on('add', programarScan).on('addDir', programarScan);

    // Red de seguridad: en bind mounts de Synology los eventos de chokidar pueden no dispararse
    // nunca (el Inbox parece inerte aunque el archivo ya esté dentro del contenedor). Un escaneo
    // periódico llama a procesarCola directamente —que hace su propio fs.readdir— y garantiza la
    // recogida pase lo que pase con los eventos. El guard 'procesando' evita solapes con el
    // disparo por evento de chokidar. Ajustable con VIGILANTE_ESCANEO_MS.
    const escaneoMs = Number(process.env.VIGILANTE_ESCANEO_MS || 10000);
    setInterval(async () => {
        await procesarCola().catch(e => console.error('Vigilante (escaneo periódico):', e));
        // Con el Inbox inactivo, el trabajo de fondo: una pasada del Conformador o una tanda de las campañas que
        // les toque. SE TURNAN (27-dic): los dos esperan el mismo reposo y el que trabaja lo reinicia, así que con
        // el Conformador siempre con cola (6.000 pendientes desde el 18-dic) las campañas no corrieron en 9 días
        // —ni «Versiones del mismo libro» ni «sidecars»—. Quien trabajó cede el primer puesto al otro.
        const orden = fondoPrimero === 'campanas'
            ? [['campanas', quizasCampanas], ['mantenimiento', quizasMantenimiento]]
            : [['mantenimiento', quizasMantenimiento], ['campanas', quizasCampanas]];
        for (const [quien, fn] of orden) {
            const trabajo = await fn().catch(e => { console.error(`Vigilante (${quien}):`, e); return false; });
            if (trabajo) fondoPrimero = quien === 'campanas' ? 'mantenimiento' : 'campanas';
        }
    }, escaneoMs);

    // Y un primer barrido inmediato de lo que ya hubiera en el Inbox al arrancar.
    procesarCola().catch(e => console.error('Vigilante (escaneo inicial):', e));

    // Modo guardado desde el panel. Va DESPUÉS de montar el vigilante para que un Atlas lento no retrase la
    // vigilancia del Inbox; mientras tanto rige el del .env, y da igual: el automático exige 5 min de reposo.
    const guardado = await cargarModoConformador();
    revisarDrenajeInterrumpido();   // ¿un «Completar» cortado por el reinicio? (U-12)
    const origen = guardado ? 'elegido en el panel' : 'del .env';
    if (modoConformador === 'diferido') {
        console.log(`🧹 Conformador AUTOMÁTICO (${origen}): una pasada tras ${Math.round(MANTENIMIENTO_REPOSO_MS / 1000)}s de Inbox inactivo.`);
    } else if (modoConformador === 'apagado-hasta') {
        console.log(`🧹 Conformador en PAUSA (${origen}) hasta ${new Date(conformadorApagadoHasta).toLocaleString('es-ES')}; luego, automático.`);
    } else {
        console.log(`🧹 Conformador MANUAL (${origen}): no corre solo. Lánzalo desde el panel (Mantenimiento) o actívale el modo automático.`);
    }

    return watcher;
}

// Ejecución directa: `node src/vigilante.js`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    iniciarVigilante();
}
