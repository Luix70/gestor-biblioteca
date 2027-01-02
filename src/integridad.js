/**
 * INTEGRIDAD — tarea única que consolida los chequeos y reparaciones del archivo (los antiguos
 * scripts auditoria-integridad / resolver-duplicados). Una sola llamada: `verificarIntegridad({reparar})`.
 *
 *   reparar=false → DIAGNÓSTICO (no toca nada): devuelve un informe con cuentas y muestras.
 *   reparar=true  → DIAGNÓSTICO + REPARACIÓN SEGURA (todo va a la Papelera, nunca borra sin red):
 *       · poda ramas vacías / sin hojas (E)
 *       · deja la BD apuntando a la carpeta con el fichero (ruta_base desync, B); la sobrante solo se quita si está vacía
 *       · carpetas huérfanas (registro en disco sin documento en Mongo, B): solo si están vacías — casi nunca,
 *         porque guardan su registro.json; se listan para mirarlas a mano
 *       · deduplica por hash: se queda el mejor CUYO FICHERO ESTÁ con esa huella; retira solo los idénticos
 *         sin material propio (C)
 *       · Cuarentena/duplicados: retira solo los depósitos idénticos byte a byte a lo catalogado (los distintos
 *         los decides tú en Cuarentena)
 *   NO repara automáticamente: docs sin carpeta (A) ni docs sin el fichero original (D) — solo informa
 *   (requieren restaurar/recatalogar a mano).
 *
 * Se dispara a voluntad (panel / CLI scripts/integridad.js) o se programa (Task Scheduler de DSM).
 */
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { ObjectId } from 'mongodb';
import { conectarDB } from './database.js';
import { reciclar, reciclarCarpeta as reciclarArbolAPapelera, restaurar as restaurarDePapelera, dirPapelera } from './utils/papelera.js';
import { esTituloArtefacto } from './utils/parsear-nombre.js';
import { esDocumentoLeible, esMaterialNotable, esVideo } from './utils/criba-material.js';
import { calcularHashArchivo } from './utils/hash-archivo.js';
import { desindexarDoc } from './utils/indice-busqueda.js';
import { estadoHash, regenerarHashDoc } from './utils/hash-doc.js';
import { nombreEnDisco } from './mantenimiento/util-mantenimiento.js';
import { rutasImagenesFueraDeCarpeta } from './utils/rutas-imagenes.js';
import { otroDocEnCarpeta } from './utils/carpeta-en-uso.js';
import { iniciarTrabajoLote, motivoOcupado } from './utils/trabajos-lote.js';
import { tomarTurno } from './utils/turno-pesado.js';
import { ficherosDeArbol, loQueSoloTiene } from './utils/comparar-carpetas.js';
import { mismoTituloLibro } from './utils/titulo-libro.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const dir = (env, def) => { const v = process.env[env] || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_CDU = dir('PATH_CDU', 'CDU');
const DIR_CUARENTENA = dir('PATH_CUARENTENA', 'Cuarentena');

// Respaldo para documentos ANTIGUOS sin `nombre_archivo`. Se apoya en la FUENTE ÚNICA (criba-material.js) en
// vez de mantener otra lista: la de antes (['.epub','.pdf','.mobi','.cbr','.djvu','.zip','.rar']) ni siquiera
// cuadraba con FORMATOS_DOC de aquí abajo —le faltaban .cbz, .azw3, .cb7, .chm, .docx— y por eso denunciaba
// cómics y ebooks perfectamente presentes. Se añaden .zip/.rar (originales que no se llegaron a expandir).
// Sidecars que escribe el propio sistema: NUNCA son «el original» de nada (si contaran, una carpeta con solo
// el manifiesto parecería tener contenido y taparíamos un caso real).
const ES_SIDECAR = /^(registro\.json|registro\.marc\.xml|_contenido\.txt)$/i;
const esFicheroOriginal = (n) =>
    !ES_SIDECAR.test(n) && (esDocumentoLeible(n) || esVideo(n) || esMaterialNotable(n, Infinity) || /\.(zip|rar)$/i.test(n));
const EXT_IMG = ['.jpg', '.jpeg', '.png', '.webp', '.heic'];
// Formatos de DOCUMENTO: los que sí deben tener un fichero de texto/imagen como original. Un AUDIOLIBRO sin
// ninguno de estos es audio-only: su «original» son las pistas de audio, no un pdf/epub → NO cuenta como «sin
// fichero» (sus pistas las audita `docsConAudiosRotos`).
const FORMATOS_DOC = ['pdf', 'epub', 'mobi', 'azw3', 'cbr', 'cbz', 'cb7', 'djvu'];
// ¿Es un audiolibro audio-only (tiene audio y NO espera un fichero de documento)? Entonces la comprobación
// «falta el fichero original» no aplica. Un audiolibro CON pdf sí se comprueba.
const esAudioSinDoc = (d) => {
    const f = d.formatos || [];
    const tieneAudio = (Array.isArray(d.audios) && d.audios.length) || d.naturaleza === 'audiolibro' || f.includes('audio');
    return tieneAudio && !f.some((x) => FORMATOS_DOC.includes(x));
};
// Marcador de ÁRBOL PRESERVADO (transmedia/audiolibro): un fichero .ruta_fija en la raíz de un árbol
// protege TODO su subárbol — Integridad no lo poda, ni lo recicla como huérfano, ni lo reubica (estructura
// intacta, política «borrar nunca»). Los documentos de dentro llevan además `ruta_fija:true`.
const MARCA_RUTA_FIJA = '.ruta_fija';
// BASURA DEL SISTEMA, por su NOMBRE EXACTO (encargo 21, V-23). Antes se ignoraba todo lo que EMPEZARA por «.», «#» o
// «@»: una carpeta cuyos únicos ficheros fueran «#1 Bestseller.epub» o «@home.pdf» parecía VACÍA, se podaba como rama
// muerta y se borraba con fs.rm recursivo. Ahora solo es basura lo que el sistema crea solo, y todo lo demás cuenta
// como contenido (lo desconocido se CONSERVA). `@eaDir` son las miniaturas de Synology; `#recycle`, su papelera (se
// ignora al mirar, pero NUNCA se borra: puede guardar ficheros de alguien).
const BASURA_FICHEROS = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const BASURA_CARPETAS = new Set(['@eadir', '#recycle']);
const ignorar = (n) => BASURA_FICHEROS.has(String(n).toLowerCase()) || BASURA_CARPETAS.has(String(n).toLowerCase());
const ext = (n) => path.extname(n).toLowerCase();
// SHA-256 de un fichero VACÍO: dos libros distintos truncados a 0 bytes tienen esta huella y parecerían «idénticos»
// (encargo 27, AB-6). Nunca cuenta para deduplicar.
const HASH_FICHERO_VACIO = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
// Campos de la persona sobre su ejemplar: si se retira una ficha repetida, pasan a la que se queda donde esta no los
// tenga (encargo 27, AB-8). La ficha entera, además, se archiva.
const CAMPOS_PERSONALES = ['valoracion', 'like', 'leido', 'nfc', 'notas'];
const existe = (p) => fs.access(p).then(() => true).catch(() => false);
const webDe = (carpeta) => '/recursos/' + path.relative(DIR_CDU, carpeta).split(path.sep).join('/');
const absDe = (web) => web ? path.join(DIR_CDU, ...(web.startsWith('/recursos/') ? web.slice('/recursos/'.length) : web).split('/')) : null;
const tieneDocFichero = async (d) => { if (!d) return false; try { return (await fs.readdir(d)).some(esFicheroOriginal); } catch { return false; } };
/** Qué hay DE VERDAD en una carpeta (hasta 30 entradas, sin la basura del sistema), para el informe. */
const listarCarpeta = async (carpeta) => {
    try { return (await fs.readdir(carpeta)).filter(n => !ignorar(n)).sort().slice(0, 30); } catch { return []; }
};
const ficheroOriginal = async (carpeta) => { if (!carpeta) return null; try { const n = (await fs.readdir(carpeta)).find(esFicheroOriginal); return n ? path.join(carpeta, n) : null; } catch { return null; } };

/** ¿Hay ALGÚN fichero, a CUALQUIER profundidad, que no sea basura del sistema (@eaDir, .DS_Store, Thumbs.db)? */
async function tieneAlgunFichero(dir) {
    // Si no se puede leer, se supone que SÍ tiene: ante la duda, no se toca.
    let ents; try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return true; }
    for (const e of ents) {
        if (ignorar(e.name)) continue;
        if (e.isDirectory()) { if (await tieneAlgunFichero(path.join(dir, e.name))) return true; }
        else return true;   // fichero, enlace simbólico u otra cosa: cuenta como contenido
    }
    return false;
}

/**
 * Borra una carpeta que está VACÍA de verdad, sin `fs.rm` recursivo (encargo 21, V-23): primero quita la basura
 * conocida del sistema (Thumbs.db, .DS_Store, desktop.ini; las miniaturas `@eaDir`), después sus subcarpetas de abajo
 * arriba, y cada una con `fs.rmdir`, que FALLA si dentro queda algo. Así, si entre el diagnóstico y el borrado apareció
 * un fichero (o hay uno que no se ve), la carpeta se queda. `#recycle` no se borra nunca.
 * @returns {Promise<boolean>} true si la carpeta ya no existe.
 */
async function borrarCarpetaVacia(dir) {
    let ents; try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of ents) {
        const ruta = path.join(dir, e.name);
        const nombre = e.name.toLowerCase();
        if (e.isFile() && BASURA_FICHEROS.has(nombre)) await fs.unlink(ruta).catch(() => {});
        else if (e.isDirectory() && nombre === '@eadir') await fs.rm(ruta, { recursive: true, force: true }).catch(() => {});
        else if (e.isDirectory() && nombre !== '#recycle') await borrarCarpetaVacia(ruta);
    }
    try { await fs.rmdir(dir); return true; } catch { return false; }
}

/**
 * Retira una carpeta del árbol CDU. Tres desenlaces:
 *   · VACÍA (ni un fichero a ninguna profundidad) → se borra. No hay nada que perder.
 *   · CON FICHEROS → **NO SE TOCA**. Se marca «conservada» y el informe la señala para que la mires TÚ.
 *   · `aunConFicheros` → a la Papelera ENTERA (con manifiesto, restaurable). ÚNICO caso: el dedup por hash
 *     exacto, donde el fichero es byte a byte idéntico a otro que se conserva → no se pierde nada. Es la
 *     única eliminación que permite la política.
 *
 * La regla «si tiene ficheros, no se toca» la fija el usuario, y es mejor que lo que yo había puesto (mandarlo
 * a la Papelera con manifiesto): un manifiesto sirve para DESHACER, y él quiere DECIDIR antes. Además la
 * Papelera se vacía cada cierto tiempo, así que «reciclado» no es un sitio seguro para siempre.
 *
 * Y AQUÍ ESTABA EL AGUJERO GORDO: antes había una `reciclarCarpeta` propia (ignorando la de papelera.js) que
 * reciclaba los ficheros del PRIMER NIVEL y hacía `fs.rm(recursive)` con todo lo demás — lo que colgara de una
 * subcarpeta NO pasaba por la Papelera, se BORRABA. Con las pistas en `.../Audio/Version 1/*.mp3`, podar la
 * «rama muerta» Audio/ (sin ficheros directos) se llevaba los mp3 sin dejar rastro. Por ahí se fue «una
 * carpeta entera sin dejar rastro en Mongo».
 *
 * @returns {Promise<'borrada'|'reciclada'|'conservada'>}
 */
async function reciclarCarpeta(carpeta, etiqueta, { aunConFicheros = false } = {}) {
    if (!carpeta) return 'conservada';
    if (!(await tieneAlgunFichero(carpeta))) {
        // fs.rmdir (no recursivo): si al final queda algo dentro, la carpeta se conserva y se dice.
        if (await borrarCarpetaVacia(carpeta)) return 'borrada';
        console.warn(`  ⚠ ${webDe(carpeta)}: parecía vacía pero no se pudo quitar → NO se toca (${etiqueta}).`);
        return 'conservada';
    }
    if (!aunConFicheros) {
        console.warn(`  ⚠ ${webDe(carpeta)}: tiene ficheros → NO se toca (${etiqueta}). Revísala a mano.`);
        return 'conservada';
    }
    // Si la Papelera no la acepta (copia incompleta, sin espacio…), la carpeta sigue donde estaba: 'conservada'.
    return (await reciclarArbolAPapelera(carpeta, etiqueta)) ? 'reciclada' : 'conservada';
}

// Puntúa un documento para elegir el "mejor" de un grupo de copias idénticas (hash).
function puntuaDoc(d) {
    let s = 0;
    if (d.estado_verificacion === 'completado') s += 4;
    if (d.isbn) s += 3;
    if (d.titulo && !esTituloArtefacto(d.titulo)) s += 2;
    if (d.cdu && !/sin_clasificar/i.test(d.cdu)) s += 1;
    if (Array.isArray(d.autores) && d.autores.length) s += 1;
    if (d.sinopsis) s += 1;
    if (d.nombre_archivo && /\(\d+\)\.[^.]+$/.test(d.nombre_archivo)) s -= 2; // copia "(N)" del sistema de ficheros
    return s;
}

/**
 * Ejecuta el diagnóstico (y reparación si reparar=true) y devuelve un informe estructurado.
 */
export async function verificarIntegridad({ reparar = false, onProgress = null } = {}) {
    const prog = (fase, extra = {}) => { try { onProgress?.({ fase, ...extra }); } catch { /* el progreso nunca rompe */ } };
    prog('cargando');
    const db = await conectarDB();
    const col = db.collection('biblioteca');
    const docs = await col.find({}, { projection: { titulo: 1, ruta_base: 1, isbn: 1, issn: 1, nombre_archivo: 1, formatos: 1, audios: 1, naturaleza: 1, hash_contenido: 1, estado_verificacion: 1, cdu: 1, autores: 1, sinopsis: 1, obra: 1, ruta_fija: 1, portada: 1, hash_mtime: 1, hash_tamano: 1, hash_fecha: 1, fecha_ingreso: 1, paginas: 1, versiones: 1, archivos_originales: 1, imagenes: 1, adjuntos: 1, material_adjunto: 1 } }).toArray();
    const rutasWeb = new Set(docs.map(d => d.ruta_base).filter(Boolean));
    const porId = new Map(docs.map(d => [String(d._id), d]));

    const informe = {
        ts: new Date().toISOString(), reparar, totalDocs: docs.length,
        diagnostico: {}, reparado: reparar ? {} : null, muestras: {}, detalles: {},
    };
    const D = informe.diagnostico, R = informe.reparado, M = informe.muestras, T = informe.detalles;

    // `muestras` = lo que ve el panel (RECORTADA: se sondea cada 1,5 s, no puede ir cargada).
    // `detalles`  = la lista COMPLETA, para el informe .txt descargable (`estadoIntegridad` la quita del sondeo).
    // Las dos salen del MISMO mapeador: así jamás pueden contar cosas distintas.
    const anotar = (clave, lista, mapear, tope = 12) => {
        M[clave] = lista.slice(0, tope).map(mapear);
        T[clave] = lista.map(mapear);
    };
    // Ficha de un documento para los listados: lo justo para IDENTIFICARLO sin tener que abrir Mongo.
    const fichaDoc = (d, extra = {}) => ({
        id: String(d._id), titulo: d.titulo || '(sin título)', archivo: d.nombre_archivo || null,
        ruta: d.ruta_base || null, isbn: d.isbn || null, issn: d.issn || null,
        cdu: d.cdu || null, formatos: d.formatos || [], ...extra,
    });

    // ── NOMBRES CON OTRA FORMA UNICODE («й» compuesta en la BD, «и»+acento en el disco…): el fichero o la carpeta
    //    ESTÁN, pero no se encuentran al pedirlos byte a byte (visor, descarga, extracción). Se resuelve cada ruta
    //    TRAMO A TRAMO en el disco, admitiendo otra forma Unicode en cualquier carpeta o fichero del camino, y se
    //    acumulan por documento los cambios que necesita (carpeta, fichero, pistas, versiones, originales). ──
    const listados = new Map();   // carpeta absoluta → sus entradas (caché: muchas rutas comparten carpetas)
    const entradasDe = async (abs) => {
        if (!listados.has(abs)) listados.set(abs, await fs.readdir(abs).catch(() => null));
        return listados.get(abs);
    };
    /** La ruta web REAL en el disco (/recursos/…) de `web`, o null si algún tramo no existe en ninguna forma. */
    const rutaWebReal = async (web) => {
        const tramos = String(web || '').replace(/^\/recursos\//, '').split('/').filter(Boolean);
        if (!tramos.length) return null;
        let actual = DIR_CDU;
        const reales = [];
        for (const t of tramos) {
            const ents = await entradasDe(actual);
            const real = ents ? nombreEnDisco(ents, t) : null;
            if (!real) return null;
            reales.push(real);
            actual = path.join(actual, real);
        }
        return '/recursos/' + reales.join('/');
    };
    const unicode = new Map();   // id → { d, cambios:[{tipo, de, a}] }
    const anotarUnicode = (d, tipo, de, a) => {
        const k = String(d._id);
        if (!unicode.has(k)) unicode.set(k, { d, cambios: [] });
        unicode.get(k).cambios.push({ tipo, de, a });
    };
    // Carpeta REAL del documento (la corregida si su nombre tenía otra forma Unicode).
    const rutaBaseReal = (d) => unicode.get(String(d._id))?.cambios.find((c) => c.tipo === 'carpeta')?.a || d.ruta_base;

    // ── A. Docs sin carpeta en disco (solo informa) ──
    const sinCarpeta = [];
    let _iA = 0;
    for (const d of docs) {
        if (++_iA % 50 === 0) prog('docs-sin-carpeta', { i: _iA, total: docs.length });
        if (!d.ruta_base || await existe(absDe(d.ruta_base))) continue;
        // ¿Está con OTRA FORMA UNICODE en algún tramo del camino? Entonces no falta: se corrige la ruta.
        const real = await rutaWebReal(d.ruta_base);
        if (real && real !== d.ruta_base) anotarUnicode(d, 'carpeta', d.ruta_base, real);
        else sinCarpeta.push(d);
    }
    D.docsSinCarpeta = sinCarpeta.length;
    anotar('docsSinCarpeta', sinCarpeta, d => fichaDoc(d));

    // ── Docs SIN PORTADA (solo informa; es cosmético, no una pérdida). Se listan para poder atacarlos a mano:
    //    lo que `reparar-portadas` no puede resolver (un .chm, un audiolibro cuyos mp3 no traen carátula ni hay
    //    imagen en la carpeta) solo se arregla poniéndosela tú desde la ficha. El panel enlaza esta fila al
    //    Catálogo con el filtro `sin_portada`, que YA existía, para verlos todos juntos y actuar. ──
    const sinPortada = docs.filter(d => !d.portada);
    D.docsSinPortada = sinPortada.length;
    anotar('docsSinPortada', sinPortada, d => fichaDoc(d));

    // ── D. Docs cuya carpeta existe pero falta el fichero original (solo informa) ──
    prog('docs-sin-fichero', { i: 0, total: docs.length });
    const sinFichero = [];
    let _iD = 0;
    for (const d of docs) {
        if (++_iD % 50 === 0) prog('docs-sin-fichero', { i: _iD, total: docs.length });
        // 'papel' (sin fichero digital) y AUDIOLIBROS audio-only (su original son las pistas) no aplican.
        if ((d.formatos || []).includes('papel') || !d.ruta_base || esAudioSinDoc(d)) continue;
        const carpeta = absDe(rutaBaseReal(d));
        if (!await existe(carpeta)) continue;   // eso ya lo cuenta «docs sin carpeta»
        // Versiones fusionadas y originales de un documento de varios ficheros: con otra forma Unicode, se corrigen.
        const ents = await entradasDe(carpeta) || [];
        for (const v of (d.versiones || [])) {
            if (v?.nombre_archivo && !ents.includes(v.nombre_archivo)) {
                const real = nombreEnDisco(ents, v.nombre_archivo);
                if (real) anotarUnicode(d, 'version', v.nombre_archivo, real);
            }
        }
        for (const o of (Array.isArray(d.archivos_originales) ? d.archivos_originales : [])) {
            if (typeof o === 'string' && !ents.includes(o)) {
                const real = nombreEnDisco(ents, o);
                if (real) anotarUnicode(d, 'original', o, real);
            }
        }
        // NO SE ADIVINA POR EXTENSIÓN: el documento YA SABE cómo se llama su fichero (`nombre_archivo`), así
        // que se comprueba ESE. Antes se buscaba «algún fichero con una extensión de la lista EXT_DOC», una
        // lista estrecha que ni siquiera coincidía con FORMATOS_DOC de aquí al lado: le faltaban .cbz, .azw3,
        // .cb7, .chm, .docx y los vídeos → un cómic .cbz se denunciaba «sin fichero original» CON el .cbz al
        // lado (174 falsos positivos, confirmado por el usuario con «Don Miki 101»). Y lo peor: tanto ruido
        // ESCONDE los casos reales — una alarma que miente no la mira nadie.
        let falta = d.nombre_archivo
            ? !await existe(path.join(carpeta, d.nombre_archivo))
            : !await tieneDocFichero(carpeta);   // sin nombre_archivo (docs antiguos) → respaldo por extensión
        // ¿Está, pero con el nombre escrito en OTRA FORMA UNICODE («й» compuesta vs «и»+acento)? No falta: hay que
        // guardar en la BD el nombre REAL (el visor y la descarga lo piden byte a byte).
        if (falta && d.nombre_archivo) {
            const real = nombreEnDisco(ents, d.nombre_archivo);
            if (real) { anotarUnicode(d, 'fichero', d.nombre_archivo, real); falta = false; }
        }
        // Se apunta QUÉ HAY de verdad en la carpeta: con «falta el original», lo primero que quieres saber es
        // qué quedó. Si están la portada y los sidecars y no el pdf, el fichero se perdió; si no hay nada, la
        // carpeta es un cascarón. Sin esto hay que ir al NAS a mirar, y entonces el informe no sirve de nada.
        if (falta) sinFichero.push({ d, contenido: await listarCarpeta(carpeta) });
    }
    D.docsSinFicheroOriginal = sinFichero.length;
    anotar('docsSinFicheroOriginal', sinFichero, x => fichaDoc(x.d, { contenido: x.contenido }));

    // ── D-bis. AUDIOS ROTOS: docs cuyo `audios[]` apunta a ficheros que NO están en disco (solo informa) ──
    // PUNTO CIEGO que esto tapa: la comprobación de arriba EXCLUYE a los audiolibros (`esAudioSinDoc`) porque
    // su original no es un EXT_DOC — razonable, pero dejaba SIN AUDITAR justo a los que solo tienen audio. Un
    // audiolibro cuyos mp3 desaparecieron era INVISIBLE para la auditoría: el documento existe, se lista en el
    // catálogo, y solo al pulsar «reproducir» descubres que no hay nada. Caso real: una colección anidada cuya
    // padre recicló el origen antes de que se copiara la hija → docs apuntando a una carpeta vacía.
    prog('audios-rotos', { i: 0, total: docs.length });
    const audiosRotos = [];
    let _iAR = 0;
    for (const d of docs) {
        if (++_iAR % 50 === 0) prog('audios-rotos', { i: _iAR, total: docs.length });
        const pistas = Array.isArray(d.audios) ? d.audios : [];
        if (!pistas.length) continue;
        // Se anota QUÉ pistas faltan, no solo cuántas: en el informe, «faltan 3 de 12» no sirve para arreglar
        // nada — hace falta saber cuáles para ir a buscarlas a la Papelera o al origen.
        const rotas = [];
        for (const a of pistas) {
            const abs = absDe(a?.ruta);
            if (abs && await existe(abs)) continue;
            // ¿Está con otra forma Unicode (en su nombre o en alguna carpeta del camino)? Se corrige, no falta.
            const real = a?.ruta ? await rutaWebReal(a.ruta) : null;
            if (real && real !== a.ruta) anotarUnicode(d, 'pista', a.ruta, real);
            else rotas.push(a?.ruta || '(pista sin ruta)');
        }
        if (rotas.length) audiosRotos.push({ d, faltan: rotas.length, total: pistas.length, rotas });
    }
    D.docsConAudiosRotos = audiosRotos.length;
    anotar('docsConAudiosRotos', audiosRotos, x => fichaDoc(x.d, {
        faltan: `${x.faltan}/${x.total} pistas`, pistas: x.rotas,
    }));

    // ── Nombres con otra forma Unicode: informe y REPARACIÓN (se guarda en la BD la forma REAL del disco) ──
    const conUnicode = [...unicode.values()];
    D.nombreUnicodeDistinto = conUnicode.length;
    anotar('nombreUnicodeDistinto', conUnicode, x => fichaDoc(x.d, {
        cambios: x.cambios.map((c) => `${c.tipo}: ${c.a}`),
    }));
    if (reparar && conUnicode.length) {
        const nfc = (v) => String(v || '').normalize('NFC');
        let n = 0;
        for (const [k, x] of conUnicode.entries()) {
            prog('reparando', { i: k + 1, total: conUnicode.length });
            const full = await col.findOne({ _id: x.d._id }, {
                projection: { ruta_base: 1, portada: 1, imagenes: 1, textos: 1, audios: 1, versiones: 1, archivos_originales: 1, nombre_archivo: 1 },
            });
            if (!full) continue;
            const set = {};
            // 1) Carpeta: la ruta base y TODO lo que cuelga de ella (portada, imágenes, textos, pistas).
            const carpeta = x.cambios.find((c) => c.tipo === 'carpeta');
            const cambiarPrefijo = (ruta) => (carpeta && typeof ruta === 'string' && nfc(ruta).startsWith(nfc(carpeta.de) + '/'))
                ? carpeta.a + ruta.slice(carpeta.de.length) : ruta;
            let imagenes = full.imagenes, textos = full.textos, audios = full.audios, versiones = full.versiones, originales = full.archivos_originales;
            if (carpeta) {
                set.ruta_base = carpeta.a;
                if (full.portada) set.portada = cambiarPrefijo(full.portada);
                if (Array.isArray(imagenes)) imagenes = imagenes.map((im) => (im?.ruta ? { ...im, ruta: cambiarPrefijo(im.ruta) } : im));
                if (Array.isArray(textos)) textos = textos.map((t) => (t?.ruta ? { ...t, ruta: cambiarPrefijo(t.ruta) } : t));
                if (Array.isArray(audios)) audios = audios.map((a) => (a?.ruta ? { ...a, ruta: cambiarPrefijo(a.ruta) } : a));
            }
            // 2) Nombres de fichero (principal, versiones, originales) y su entrada en `textos[]`.
            const renombrar = (de, a) => {
                if (Array.isArray(textos)) textos = textos.map((t) => (t?.ruta && nfc(path.posix.basename(t.ruta)) === nfc(de))
                    ? { ...t, ruta: `${path.posix.dirname(t.ruta)}/${a}` } : t);
            };
            for (const c of x.cambios) {
                if (c.tipo === 'fichero') { set.nombre_archivo = c.a; renombrar(c.de, c.a); }
                if (c.tipo === 'version' && Array.isArray(versiones)) {
                    versiones = versiones.map((v) => (v && nfc(v.nombre_archivo) === nfc(c.de) ? { ...v, nombre_archivo: c.a } : v));
                    renombrar(c.de, c.a);
                }
                if (c.tipo === 'original' && Array.isArray(originales)) originales = originales.map((o) => (nfc(o) === nfc(c.de) ? c.a : o));
                // 3) Pistas: la ruta completa real.
                if (c.tipo === 'pista' && Array.isArray(audios)) audios = audios.map((a) => (a?.ruta && nfc(a.ruta) === nfc(cambiarPrefijo(c.de)) || nfc(a?.ruta) === nfc(c.de) ? { ...a, ruta: c.a } : a));
            }
            if (imagenes !== full.imagenes) set.imagenes = imagenes;
            if (textos !== full.textos) set.textos = textos;
            if (audios !== full.audios) set.audios = audios;
            if (versiones !== full.versiones) set.versiones = versiones;
            if (originales !== full.archivos_originales) set.archivos_originales = originales;
            if (Object.keys(set).length) { await col.updateOne({ _id: x.d._id }, { $set: set }); n++; }
        }
        R.nombresUnicodeCorregidos = n;
    }

    // ── D-ter. HASH DESACTUALIZADO: el fichero cambió DESPUÉS de calcular su hash (se le quitó una página, se
    //    anotó…). Detección BARATA por huella (tamaño + fecha de modificación guardados con el hash; sin leer el
    //    fichero). Con --reparar se recalcula: si sale igual (mover o restaurar carpetas también cambia la fecha),
    //    solo se anota la huella; si cambió, el hash nuevo y el anterior al historial (utils/hash-doc.js). ──
    prog('hash-desactualizado', { i: 0, total: docs.length });
    const hashViejos = [];
    let _iH = 0;
    for (const d of docs) {
        if (++_iH % 50 === 0) prog('hash-desactualizado', { i: _iH, total: docs.length });
        if (!d.hash_contenido || !d.nombre_archivo) continue;
        const e = await estadoHash(d).catch(() => null);
        if (e?.estado === 'sospechoso') hashViejos.push({ d, motivo: e.motivo });
    }
    D.hashDesactualizado = hashViejos.length;
    anotar('hashDesactualizado', hashViejos, x => fichaDoc(x.d, { motivo: x.motivo }));
    // (Regenerarlas es parte de la REPARACIÓN y va con el turno: ver repararIntegridad.)

    // ── D-quater. IMÁGENES FUERA DE SU CARPETA: `imagenes[]`/`portada` apuntan a una carpeta que ya no es la suya y
    //    el fichero no está allí (un movimiento cambió `ruta_base` y no ellas). La ficha enseña imágenes rotas aunque
    //    estén en la carpeta nueva (5-oct: 690 números de «Don Miki»). Con --reparar se reescriben a la carpeta actual
    //    si el fichero de ese nombre está en ella; si no aparece, la referencia se deja (nunca se borra). ──
    prog('imagenes-fuera', { i: 0, total: docs.length });
    const imagenesFuera = [];
    let _iIF = 0;
    for (const d of docs) {
        if (++_iIF % 50 === 0) prog('imagenes-fuera', { i: _iIF, total: docs.length });
        if (!d.ruta_base || (!d.portada && !(d.imagenes || []).length)) continue;
        const r = await rutasImagenesFueraDeCarpeta(d, absDe).catch(() => null);
        if (r) imagenesFuera.push({ d, ...r });
    }
    D.imagenesFueraDeCarpeta = imagenesFuera.length;
    anotar('imagenesFueraDeCarpeta', imagenesFuera, x => fichaDoc(x.d, {
        motivo: `${x.rotas} ruta(s) rota(s): ${x.arregladas} en su carpeta${x.sinArreglo ? `, ${x.sinArreglo} sin encontrar` : ''}`,
    }));
    if (reparar && imagenesFuera.length) {
        let n = 0;
        for (const [k, x] of imagenesFuera.entries()) {
            prog('imagenes-fuera', { i: k + 1, total: imagenesFuera.length });
            if (!Object.keys(x.set).length) continue;
            await col.updateOne({ _id: x.d._id }, { $set: { ...x.set, fecha_actualizacion: new Date() } });
            n++;
        }
        R.imagenesReubicadas = n;
    }

    // ── Recorrido del árbol CDU: hojas (registro/doc/img), ramas muertas, registro sin doc, huérfanas/desync ──
    prog('recorrido-arbol', { carpetas: 0 });
    const carpetasHuerfanas = [], rutaBaseDesync = [], registroSinDoc = [], sinHoja = new Set();
    let _carp = 0;
    async function recorrer(d) {
        if (++_carp % 50 === 0) prog('recorrido-arbol', { carpetas: _carp });
        let ents; try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return false; }
        // ÁRBOL PRESERVADO: el marcador .ruta_fija protege TODO el subárbol. Se cuenta como "con contenido"
        // (para que el padre no sea rama muerta) y NO se desciende → no se poda/recicla nada de dentro
        // (Audio/, Activities/, portadas…).
        if (ents.some(e => e.isFile() && e.name === MARCA_RUTA_FIJA)) return true;
        // Cualquier cosa que no sea carpeta ni basura conocida cuenta como fichero (también un enlace simbólico).
        const files = ents.filter(e => !e.isDirectory() && !ignorar(e.name)).map(e => e.name);
        const subdirs = ents.filter(e => e.isDirectory() && !ignorar(e.name));
        // Estos tres son para el DIAGNÓSTICO (distinguir «registro sin documento»), no para decidir qué se poda.
        const tieneDoc = files.some(esFicheroOriginal);
        const tieneImg = files.some(n => EXT_IMG.includes(ext(n)));
        const tieneReg = files.includes('registro.json');
        let hojaAbajo = false;
        for (const s of subdirs) hojaAbajo = (await recorrer(path.join(d, s.name))) || hojaAbajo;
        // CONTENIDO (lo que decide si esto es una «rama muerta» PODABLE) = CUALQUIER fichero que no sea basura
        // del sistema. NO una lista blanca de formatos.
        //
        // Esto es la lección del día entero. La lista blanca decide «no reconozco esta extensión → esto está
        // vacío → se poda», y ni la lista vieja ni la nueva contemplan .mp3/.m4b/.flac: una carpeta Audio/ con
        // las pistas de un audiolibro se declaraba VACÍA. Lo mismo le pasaría a cualquier formato que no
        // hayamos previsto — y siempre habrá uno. Una lista blanca puede fallar decidiendo qué se INDEXA; no
        // puede fallar decidiendo qué se BORRA. Aquí el defecto es CONSERVAR: se poda lo literalmente vacío.
        const contenido = files.length > 0;
        if (d !== DIR_CDU) {
            if (!contenido && !hojaAbajo) sinHoja.add(d);
            else if (tieneReg && !tieneDoc && !tieneImg) registroSinDoc.push(d);
            if (tieneReg) {
                const web = webDe(d);
                if (!rutasWeb.has(web)) {
                    let regId = null; try { regId = JSON.parse(await fs.readFile(path.join(d, 'registro.json'), 'utf8'))._id || null; } catch { /* */ }
                    if (regId && porId.has(String(regId))) rutaBaseDesync.push({ carpeta: d, web, doc: porId.get(String(regId)) });
                    else carpetasHuerfanas.push(d);
                }
            }
        }
        return contenido || hojaAbajo;
    }
    if (await existe(DIR_CDU)) await recorrer(DIR_CDU);
    const ramasMuertas = [...sinHoja].filter(d => !sinHoja.has(path.dirname(d)));
    D.ramasMuertas = ramasMuertas.length;
    D.registroSinDocumento = registroSinDoc.length;
    D.carpetasHuerfanas = carpetasHuerfanas.length;
    D.rutaBaseDesajustada = rutaBaseDesync.length;
    // Las carpetas que hay que MIRAR A MANO se listan CON SU CONTENIDO. Desde que la reparación no toca nada
    // que tenga ficheros, la decisión es del usuario — y no puede decidir a ciegas: sin esto hay que entrar al
    // NAS a mirarlas una a una, y entonces el informe no sirve para nada.
    // (Las ramas muertas NO: por definición están literalmente vacías, no hay nada que enseñar.)
    const conContenido = async (carpetas) => Promise.all(
        carpetas.map(async (c) => ({ ruta: webDe(c), contenido: await listarCarpeta(c) })),
    );
    anotar('ramasMuertas', ramasMuertas, webDe, 15);
    anotar('carpetasHuerfanas', await conContenido(carpetasHuerfanas), x => x);
    anotar('registroSinDocumento', await conContenido(registroSinDoc), x => x, 15);
    anotar('rutaBaseDesajustada', rutaBaseDesync, x => fichaDoc(x.doc, { enDisco: x.web, enBD: x.doc.ruta_base }));

    // ── F. Varios documentos comparten la MISMA ruta_base (rompe 1-doc↔1-carpeta). Solo informa: se
    //     arregla recatalogando a mano (botón «Reprocesar» de la ficha) — la carpeta tiene 2+ ficheros
    //     distintos y separarlos automáticamente sin riesgo no es trivial. ──
    const porRuta = new Map();
    for (const d of docs) {
        if (!d.ruta_base || d.ruta_fija) continue; // transmedia: varios miembros comparten carpeta A PROPÓSITO
        if (!porRuta.has(d.ruta_base)) porRuta.set(d.ruta_base, []);
        porRuta.get(d.ruta_base).push(d);
    }
    const rutaCompartida = [...porRuta.values()].filter(g => g.length > 1);
    D.rutaBaseCompartida = rutaCompartida.length;
    anotar('rutaBaseCompartida', rutaCompartida, g => ({ ruta: g[0].ruta_base, docs: g.map(d => fichaDoc(d)) }));

    // ── C. Duplicados exactos por hash ──
    prog('duplicados-hash');
    const hashDups = await col.aggregate([
        // Se EXCLUYEN los árboles preservados (ruta_fija): en transmedia, ficheros de igual hash conviven a
        // propósito y NUNCA se reciclan; ni se diagnostican como duplicados.
        // Ni la huella de un fichero VACÍO (AB-6): dos libros truncados a 0 bytes no son el mismo libro.
        { $match: { hash_contenido: { $exists: true, $nin: [null, HASH_FICHERO_VACIO] }, ruta_fija: { $ne: true } } },
        { $group: { _id: '$hash_contenido', n: { $sum: 1 }, ids: { $push: '$_id' } } },
        { $match: { n: { $gt: 1 } } },
    ]).toArray();
    D.hashDuplicadosGrupos = hashDups.length;
    D.hashDuplicadosDocs = hashDups.reduce((s, g) => s + (g.n - 1), 0); // sobrantes
    anotar('hashDuplicados', hashDups, g => ({
        hash: g._id,
        docs: g.ids.map(id => porId.get(String(id))).filter(Boolean).map(d => fichaDoc(d)),
    }));

    // ── Cuarentena/duplicados pendientes ──
    let depositos = [];
    try { depositos = (await fs.readdir(path.join(DIR_CUARENTENA, 'duplicados'), { withFileTypes: true })).filter(e => e.isDirectory()); } catch { /* */ }
    D.cuarentenaDuplicados = depositos.length;
    anotar('cuarentenaDuplicados', depositos, e => e.name, 15);

    if (!reparar) { prog('hecho'); return informe; }

    // La reparación toma el TURNO PESADO (encargo 21, V-7): espera a que la ingesta acabe la unidad que tenga entre
    // manos y no la deja empezar otra hasta terminar. Si no, podía quitar como «vacía» la carpeta que la ingesta
    // acababa de crear y aún no había llenado. (Solo dentro de este proceso: el CLI va aparte, ver su ayuda.)
    prog('esperando-ingesta');
    const soltarTurno = await tomarTurno('Integridad: reparar');
    try {
        return await repararIntegridad();
    } finally { soltarTurno(); }

    async function repararIntegridad() {

        // ════════════════════════ REPARACIÓN ════════════════════════
        // REGLA: si una carpeta tiene FICHEROS, no se toca — se deja y se señala para revisarla a mano. Solo
        // desaparece lo literalmente vacío (y los duplicados de hash exacto, que no pierden nada). Todas las
        // conservadas se juntan aquí para que el informe las liste: seguirán saliendo en el próximo diagnóstico.
        prog('reparando');

        // D-ter. Huellas desactualizadas: se recalculan AQUÍ, con el turno (antes iba en el diagnóstico, sin él). Un
        // fichero vacío no se recalcula (su huella sería la de cualquier otro vacío), y lo que se acaba de recalcular
        // no se deduplica en esta pasada: los grupos se calcularon con las huellas de antes (AB-6).
        const regenerados = new Set();
        if (hashViejos.length) {
            let cambiados = 0, alDia = 0, vacios = 0;
            for (const [n, x] of hashViejos.entries()) {
                prog('hash-desactualizado', { i: n + 1, total: hashViejos.length });
                const r = await regenerarHashDoc(db, x.d).catch(() => null);
                if (r?.vacio) vacios++;
                if (r?.ok) regenerados.add(String(x.d._id));
                if (r?.ok && r.cambiado) cambiados++;
                else if (r?.ok) alDia++;
            }
            R.hashesRegenerados = cambiados;
            R.hashesConfirmados = alDia;
            R.hashesVaciosNoRegenerados = vacios;
        }

        const conservadas = [];
        const retirar = async (carpeta, etiqueta, opts) => {
            const r = await reciclarCarpeta(carpeta, etiqueta, opts);
            if (r === 'conservada' && carpeta) conservadas.push({ carpeta: webDe(carpeta), motivo: etiqueta });
            return r;
        };

        // E. Podar ramas muertas (solo las vacías de verdad).
        let podadas = 0;
        for (const d of ramasMuertas) if (await retirar(d, 'rama-muerta') !== 'conservada') podadas++;
        R.ramasPodadas = podadas;

        // B. ruta_base desajustada: que la BD apunte a la carpeta con el fichero; retirar la otra si procede.
        let rutasReparadas = 0;
        for (const { carpeta, web, doc } of rutaBaseDesync) {
            const rbFolder = absDe(doc.ruta_base);
            // La carpeta sobrante casi siempre TIENE ficheros (es una copia), así que ahora se conserva y se
            // señala: el usuario decide. El ajuste de la BD (que es la reparación de verdad) sí se hace.
            if (await tieneDocFichero(rbFolder)) { if (await retirar(carpeta, 'carpeta-stale') !== 'conservada') rutasReparadas++; }
            else if (await tieneDocFichero(carpeta)) {
                await col.updateOne({ _id: doc._id }, { $set: { ruta_base: web } });
                // …y la portada y el carrusel con ella: solo con ruta_base, la ficha quedaba con las imágenes rotas.
                const completo = await col.findOne({ _id: doc._id }, { projection: { ruta_base: 1, portada: 1, imagenes: 1 } });
                const img = completo ? await rutasImagenesFueraDeCarpeta(completo, absDe).catch(() => null) : null;
                if (img && Object.keys(img.set).length) await col.updateOne({ _id: doc._id }, { $set: img.set });
                await retirar(rbFolder, 'carpeta-vacia');
                rutasReparadas++;
            }
        }
        R.rutasReparadas = rutasReparadas;

        // B. Carpetas huérfanas (registro sin doc en Mongo). Las que tengan ficheros NO se tocan: ahí puede estar
        // el documento de alguien, y el registro.json de dentro dice qué era → es justo lo que hay que mirar.
        let huerfanasRecicladas = 0;
        for (const d of carpetasHuerfanas) if (await retirar(d, 'carpeta-huerfana') !== 'conservada') huerfanasRecicladas++;
        R.carpetasHuerfanasRecicladas = huerfanasRecicladas;

        // C. Deduplicar por hash: conservar el mejor, reciclar el resto + borrar sus docs.
        //
        // Encargo 21 (V-2, V-6, V-22) — antes se elegía «el mejor» solo por la ficha (puntuaDoc) sin mirar el disco: si
        // ganaba una ficha que había PERDIDO su fichero, se reciclaba la carpeta de la otra, que era la única copia. Ahora:
        //   · el que se queda tiene que tener su fichero EN EL DISCO y con ESA huella (se recalcula el SHA-256); si el
        //     mejor por ficha no la tiene, se prueba el siguiente; si ninguno, el grupo no se toca y se cuenta;
        //   · el que se retira también: su fichero tiene que ser byte a byte el mismo (si cambió, ya no es un duplicado);
        //   · una ficha con versiones, material, adjuntos o audio propios no se retira (su carpeta guarda más que el
        //     fichero repetido): se cuenta para mirarla a mano;
        //   · al preguntar si otra ficha vive en la carpeta se excluye SOLO a la que se retira, no a todo el grupo: si
        //     la que se queda comparte carpeta (o cuelga de ella), la carpeta se queda y solo se va la ficha.
        const huellaVerificada = new Map();   // id → true/false (cada fichero se lee una sola vez)
        const ficheroDeDoc = async (d) => {
            if (!d.ruta_base || (d.formatos || []).includes('papel')) return null;
            const carpeta = absDe(rutaBaseReal(d));
            if (d.nombre_archivo) {
                const directo = path.join(carpeta, d.nombre_archivo);
                if (await existe(directo)) return directo;
                const real = nombreEnDisco(await entradasDe(carpeta) || [], d.nombre_archivo);
                return real ? path.join(carpeta, real) : null;
            }
            return ficheroOriginal(carpeta);   // documentos antiguos sin nombre_archivo
        };
        const tieneSuHuella = async (d, hash, { fresco = false } = {}) => {
            const k = String(d._id);
            if (fresco || !huellaVerificada.has(k)) {
                const ruta = await ficheroDeDoc(d);
                const h = ruta ? await calcularHashArchivo(ruta).catch(() => null) : null;
                huellaVerificada.set(k, !!h && h === hash);
            }
            return huellaVerificada.get(k);
        };
        const materialPropio = (d) => {
            const no = (v) => Array.isArray(v) ? v.length > 0 : !!v;
            const motivos = [];
            if (no(d.versiones)) motivos.push('versiones');
            if (no(d.adjuntos) || no(d.material_adjunto)) motivos.push('material adjunto');
            if (no(d.audios)) motivos.push('audio');
            if (Array.isArray(d.archivos_originales) && d.archivos_originales.length > 1) motivos.push('varios ficheros');
            if (no(d.textos) && d.textos.length > 1) motivos.push('varios textos');
            if (no(d.capitulos)) motivos.push('capítulos');
            if (d.libro_material) motivos.push('material del libro');
            return motivos;
        };

        // Ficheros de un árbol y «lo que la repetida tiene y la que se queda no»: utils/comparar-carpetas.js (AB-1,
        // encargo 28 AC-1/AC-2/AC-4), fuera de aquí para poder probarlo con carpetas de verdad y sin base de datos.
        const ficherosDe = (raiz) => ficherosDeArbol(raiz, { ignorar });
        const ficherosQueSoloTiene = (p, queda) => loQueSoloTiene(p, absDe(rutaBaseReal(p)), absDe(rutaBaseReal(queda)), { ignorar, esSidecar: (n) => ES_SIDECAR.test(n) });
        /** AB-8: la ficha entera de la repetida a biblioteca_fusionados (como al fundir versiones). */
        const archivarRepetida = async (p, queda) => {
            const ficha = { ...p };
            for (const k of ['mantenimiento', 'mantenimiento_firma', 'campanas']) delete ficha[k];
            try {
                await db.collection('biblioteca_fusionados').replaceOne({ _id: p._id },
                    { principal: queda._id, fecha_fusion: new Date(), motivo: 'duplicado por hash (Integridad)', ficha }, { upsert: true });
                return true;
            } catch (e) {
                console.warn(`  ⚠ ${p._id}: no se pudo archivar su ficha (${e.message}) → no se retira.`);
                return false;
            }
        };
        /** AB-8: estrellas, «me gusta», «leído», NFC y notas de la repetida pasan a la que se queda donde esta no los tenga;
         *  la marca para adultos se suma (si una de las dos la tenía, la que queda la lleva); la ubicación, solo si no
         *  tiene. Lo que no cabe (dos ubicaciones distintas) queda dicho en sus alertas. */
        const pasarCamposPersonales = async (p, queda) => {
            const set = {}, avisos = [];
            const vacio = (v) => v == null || v === '' || v === 0 || v === false || (typeof v === 'object' && !Object.keys(v).length);
            for (const k of CAMPOS_PERSONALES) if (!vacio(p[k]) && vacio(queda[k])) set[k] = p[k];
            if (p.nsfw === true && queda.nsfw !== true) set.nsfw = true;
            const ub = (u) => (u && (u.ambito || u.estanteria) ? `${u.ambito || ''}/${u.estanteria || ''}` : '');
            if (ub(p.ubicacion) && !ub(queda.ubicacion)) set.ubicacion = p.ubicacion;
            else if (ub(p.ubicacion) && ub(p.ubicacion) !== ub(queda.ubicacion)) avisos.push(`ubicación de la copia retirada: ${ub(p.ubicacion)}`);
            const upd = {};
            if (Object.keys(set).length) upd.$set = { ...set, fecha_actualizacion: new Date() };
            avisos.unshift(`Integridad: retirada la copia idéntica ${p._id} («${p.titulo || ''}»); su ficha está en biblioteca_fusionados${Object.keys(set).length ? ` y se trajo: ${Object.keys(set).join(', ')}` : ''}.`);
            upd.$push = { alertas_agente: { $each: avisos } };
            await col.updateOne({ _id: queda._id }, upd).catch((e) => console.warn(`  ⚠ ${queda._id}: no se pudieron pasar sus campos (${e.message}).`));
        };
        let hashEliminados = 0;
        const hashSinCopiaVerificada = [], hashNoRetirados = [];
        let _iC = 0;
        for (const g of hashDups) {
            prog('reparando-duplicados-hash', { i: ++_iC, total: hashDups.length });
            const grupo = g.ids.map(id => porId.get(String(id))).filter(Boolean);
            // No tocar: tomos de obra (identidad = obra+nº) NI árboles preservados (transmedia: dos PDF de igual
            // hash → un doc, pero AMBOS ficheros permanecen; el dedup no debe reciclar ninguno).
            if (grupo.length < 2 || grupo.some(d => d.obra || d.ruta_fija)) continue;
            if (grupo.some(d => regenerados.has(String(d._id)))) {
                hashNoRetirados.push({ hash: g._id, motivo: 'una de sus huellas se acaba de regenerar: se mira en la próxima pasada', docs: grupo.map(d => fichaDoc(d)) });
                continue;
            }
            grupo.sort((a, b) => puntuaDoc(b) - puntuaDoc(a));
            // El que se queda: el mejor por ficha CUYO FICHERO ESTÁ y es ese contenido.
            let queda = null;
            for (const d of grupo) if (await tieneSuHuella(d, g._id)) { queda = d; break; }
            if (!queda) {
                hashSinCopiaVerificada.push({ hash: g._id, docs: grupo.map(d => fichaDoc(d)) });
                continue;
            }
            for (const pDiag of grupo) {
                if (pDiag === queda) continue;
                const noRetirado = (motivo) => hashNoRetirados.push(fichaDoc(pDiag, { motivo, queda: String(queda._id) }));
                // AB-2: se decide con la ficha y el disco de AHORA, no con la foto del principio del diagnóstico (entre
                // medias, la ficha pudo ganar una versión, un adjunto o cambiar de carpeta).
                const p = await col.findOne({ _id: pDiag._id });
                const quedaAhora = await col.findOne({ _id: queda._id }, { projection: { ruta_base: 1, hash_contenido: 1, formatos: 1, nombre_archivo: 1, titulo: 1, ...Object.fromEntries(CAMPOS_PERSONALES.map((k) => [k, 1])), ubicacion: 1, nsfw: 1, obra: 1, ruta_fija: 1, hashes_anteriores: 1 } });
                if (!p || p.hash_contenido !== g._id || p.ruta_base !== pDiag.ruta_base) { noRetirado('la ficha cambió desde el diagnóstico'); continue; }
                if (!quedaAhora || quedaAhora.hash_contenido !== g._id) { noRetirado('la ficha que se iba a quedar cambió desde el diagnóstico'); continue; }
                if (p.locked) { noRetirado('protegida (locked)'); continue; }
                // Encargo 28, AC-3: los frenos del grupo (tomo de obra, árbol preservado) se vuelven a mirar en la ficha
                // de AHORA: la repetida pudo ganar una obra o una ruta fija mientras esperaba el turno.
                if (p.obra || p.ruta_fija || quedaAhora.obra || quedaAhora.ruta_fija) { noRetirado('ahora es tomo de una obra o tiene árbol preservado'); continue; }
                // AC-4 (residuo de AB-6): dos libros DISTINTOS cuyo fichero se sustituyó por el mismo contenido tienen
                // la misma huella nueva, y no por eso son el mismo libro. Si el contenido de alguna cambió después de
                // catalogarse (hashes_anteriores), solo se retira con el mismo título.
                const cambioDespues = (d) => Array.isArray(d.hashes_anteriores) && d.hashes_anteriores.length > 0;
                if ((cambioDespues(p) || cambioDespues(quedaAhora)) && !mismoTituloLibro(p.titulo || '', quedaAhora.titulo || '')) {
                    noRetirado('su fichero cambió después de catalogarse y los títulos no coinciden: pueden ser dos libros pisados con el mismo contenido');
                    continue;
                }
                const propio = materialPropio(p);
                if (propio.length) { noRetirado(`tiene ${propio.join(', ')} propios`); continue; }
                if (!(await tieneSuHuella(p, g._id, { fresco: true })) || !(await tieneSuHuella(quedaAhora, g._id, { fresco: true }))) {
                    noRetirado('su fichero (o el de la que se queda) no está o ya no es idéntico');
                    continue;
                }
                // ÚNICA excepción a «si tiene ficheros no se toca»: el fichero es BYTE A BYTE idéntico al del que
                // se conserva (comprobado arriba). Pero solo si TODO lo demás de su carpeta también está, idéntico, en la
                // carpeta de la que se queda (AB-1): un segundo PDF, un CD, un EPUB, Capítulos/… cuentan, por mucho que la
                // ficha no los declare. Aun así va a la Papelera ENTERA (con manifiesto), no se borra.
                // Y no si otro documento —incluido el que se queda— vive en esa carpeta o DENTRO de ella (anidada): se
                // iría con ella. Entonces se retira solo la ficha duplicada y la carpeta se queda.
                const vecino = p.ruta_base ? await otroDocEnCarpeta(db, p.ruta_base, [p._id]) : null;
                let enPapelera = null;
                let soloFicha = vecino ? `duplicado por hash con otro documento dentro («${vecino.titulo}»)` : null;
                let revisados = null;
                if (!vecino && p.ruta_base) {
                    const cmp = await ficherosQueSoloTiene(p, quedaAhora);
                    if (cmp === null) { noRetirado('no se pudo leer su carpeta o la de la que se queda'); continue; }
                    // AC-1: su carpeta cuelga de la de la que se queda → lo que tenga dentro es SUYO y no se puede comparar.
                    if (cmp.relacion === 'dentro') { noRetirado('su carpeta está dentro de la de la que se queda: míralas a mano'); continue; }
                    // La misma carpeta escrita de otra forma, o la que se queda cuelga de ella: se retira solo la ficha.
                    if (cmp.relacion) soloFicha = cmp.relacion === 'misma'
                        ? 'duplicado por hash en la MISMA carpeta (escrita de otra forma)'
                        : 'duplicado por hash con la que se queda dentro de su carpeta';
                    else if (cmp.faltan.length) {
                        noRetirado(`su carpeta tiene ${cmp.faltan.length} fichero(s) que no están en la de la que se queda: ${cmp.faltan.slice(0, 5).join(', ')}${cmp.faltan.length > 5 ? '…' : ''}`);
                        continue;
                    } else revisados = cmp.revisados;
                }
                // AB-8: la ficha ENTERA se archiva antes de nada (como al fundir versiones); si no se puede, no se retira.
                if (!(await archivarRepetida(p, quedaAhora))) { noRetirado('no se pudo archivar su ficha'); continue; }
                // Deshacer lo hecho: la carpeta vuelve de la Papelera y se quita la ficha archivada.
                const deshacer = async (motivo) => {
                    if (enPapelera) await restaurarDePapelera(path.relative(dirPapelera(), enPapelera).split(path.sep)[0]).catch(() => null);
                    await db.collection('biblioteca_fusionados').deleteOne({ _id: p._id, principal: quedaAhora._id }).catch(() => {});
                    noRetirado(motivo);
                };
                if (soloFicha) conservadas.push({ carpeta: p.ruta_base, motivo: soloFicha });
                else if (p.ruta_base) {
                    enPapelera = await reciclarArbolAPapelera(absDe(p.ruta_base), `hashdup-${p.isbn || p._id}`).catch(() => null);
                    if (!enPapelera) {   // la Papelera no la aceptó: la ficha tampoco se borra (si no, la carpeta quedaría huérfana)
                        await db.collection('biblioteca_fusionados').deleteOne({ _id: p._id, principal: quedaAhora._id }).catch(() => {});
                        noRetirado('la Papelera no aceptó su carpeta');
                        continue;
                    }
                    // AC-3: lo que se ha llevado la Papelera tiene que ser EXACTAMENTE lo que se comparó (mismos nombres y
                    // tamaños). Si entre la comparación y la copia entró un fichero (una versión nueva, un adjunto) o
                    // cambió uno, se devuelve todo y no se retira.
                    const copia = await ficherosDe(enPapelera);
                    const igual = copia && revisados && copia.length === revisados.size
                        && copia.every((f) => revisados.get(f.rel) === f.size);
                    if (!igual) { await deshacer('su carpeta cambió entre la comparación y el reciclado: se devolvió de la Papelera'); continue; }
                }
                // Borrado con comparación: si en el último instante la ficha cambió (huella, carpeta, fecha de cambio,
                // una versión, una obra, protegida), se deshace lo hecho. Y si Mongo falla, también (AC-3).
                let rB;
                try {
                    rB = await col.deleteOne({
                        _id: p._id, hash_contenido: g._id, ruta_base: p.ruta_base,
                        fecha_actualizacion: p.fecha_actualizacion ?? null,
                        'versiones.0': { $exists: false }, obra: null, ruta_fija: null, locked: { $ne: true },
                    });
                } catch (e) {
                    await deshacer(`no se pudo borrar su ficha (${e.message}): su carpeta se devolvió de la Papelera`);
                    continue;
                }
                if (!rB.deletedCount) {
                    await deshacer('la ficha cambió en el último momento: su carpeta se devolvió de la Papelera');
                    continue;
                }
                await pasarCamposPersonales(p, quedaAhora);
                await desindexarDoc(p._id).catch(() => {});
                // Quien llegue por el id retirado (enlaces, NFC, notas) va al que se queda.
                await db.collection('redirecciones').updateOne({ _id: p._id },
                    { $set: { a: queda._id, motivo: 'duplicado por hash (Integridad)', fecha: new Date() } }, { upsert: true }).catch(() => {});
                await db.collection('redirecciones').updateMany({ a: p._id }, { $set: { a: queda._id } }).catch(() => {});
                // Su contenido sigue en el que se conserva (byte a byte): sus fichas de lectura y sus selecciones pasan a
                // él (encargo 18, S-1: las fichas de lectura no se pierden con el documento).
                await db.collection('fichas_lectura').updateMany({ ambito: 'documento', ref: p._id }, { $set: { ref: queda._id } }).catch(() => {});
                await db.collection('selecciones').updateMany({ docs: p._id }, { $addToSet: { docs: queda._id } }).catch(() => {});
                await db.collection('selecciones').updateMany({ docs: p._id }, { $pull: { docs: p._id } }).catch(() => {});
                hashEliminados++;
            }
        }
        R.hashDuplicadosEliminados = hashEliminados;
        R.hashGruposSinCopiaVerificada = hashSinCopiaVerificada.length;
        anotar('hashGruposSinCopiaVerificada', hashSinCopiaVerificada, x => x);
        R.hashDuplicadosNoRetirados = hashNoRetirados.length;
        anotar('hashDuplicadosNoRetirados', hashNoRetirados, x => x);

        // Las carpetas que NO se han tocado por tener ficheros. Van al informe: seguirán apareciendo en el próximo
        // diagnóstico bajo su categoría, y ahora además se sabe que la reparación las dejó a propósito.
        R.carpetasConservadas = conservadas.length;
        anotar('carpetasConservadas', conservadas, x => x);

        // Cuarentena/duplicados (encargo 21, V-3). Antes se resolvían por TAMAÑO/FECHA (`ganaEntrante`): el más grande
        // sustituía al fichero de la ficha aunque fuera otra edición, solo se miraba el primer fichero del depósito y
        // el resto se reciclaba sin decirlo. Eso contradice la política (los de contenido distinto se quedan para que
        // los decidas tú). Ahora la reparación SOLO retira un depósito cuando TODO lo que trae es byte a byte el fichero
        // de la ficha, y ese fichero está en su carpeta con esa huella: entonces no aporta nada y va a la Papelera
        // entero. Lo demás se queda, contado, para el panel de Cuarentena.
        let cuarentenaResueltos = 0;
        const cuarentenaParaRevisar = [];
        for (const dep of depositos) {
            const depDir = path.join(DIR_CUARENTENA, 'duplicados', dep.name);
            try {
                const estado = JSON.parse(await fs.readFile(path.join(depDir, 'estado.json'), 'utf8'));
                const ents = await fs.readdir(depDir, { withFileTypes: true });
                if (ents.some(e => e.isDirectory())) { cuarentenaParaRevisar.push({ deposito: dep.name, motivo: 'tiene subcarpetas' }); continue; }
                const fichs = ents.filter(e => e.name !== 'estado.json' && !/\.meta\.json$/i.test(e.name) && !ignorar(e.name)).map(e => path.join(depDir, e.name));
                if (!fichs.length) { cuarentenaParaRevisar.push({ deposito: dep.name, motivo: 'no trae ningún fichero' }); continue; }
                const idEx = estado.documento_existente_id;
                const doc = (idEx && ObjectId.isValid(idEx)) ? await col.findOne({ _id: new ObjectId(idEx) }) : null;
                if (!doc?.hash_contenido || !(await tieneSuHuella(doc, doc.hash_contenido))) {
                    cuarentenaParaRevisar.push({ deposito: dep.name, motivo: doc ? 'el fichero de la ficha no está o no tiene su huella' : 'la ficha ya no existe' });
                    continue;
                }
                let identicos = true;
                for (const f of fichs) if ((await calcularHashArchivo(f).catch(() => null)) !== doc.hash_contenido) { identicos = false; break; }
                if (!identicos) { cuarentenaParaRevisar.push({ deposito: dep.name, motivo: 'contenido distinto: decídelo en Cuarentena' }); continue; }
                // Idéntico byte a byte a lo catalogado → a la Papelera ENTERO (nunca fs.rm).
                if (await reciclarArbolAPapelera(depDir, 'cuarentena-duplicado-identico')) cuarentenaResueltos++;
                else cuarentenaParaRevisar.push({ deposito: dep.name, motivo: 'idéntico, pero la Papelera no lo aceptó' });
            } catch (e) { cuarentenaParaRevisar.push({ deposito: dep.name, motivo: `no se pudo revisar: ${e.message}` }); }
        }
        R.cuarentenaResueltos = cuarentenaResueltos;
        R.cuarentenaParaRevisar = cuarentenaParaRevisar.length;
        anotar('cuarentenaParaRevisar', cuarentenaParaRevisar, x => x, 15);

        prog('hecho');
        return informe;
    }
}

// ── Ejecución en SEGUNDO PLANO (para el panel): la POST arranca y devuelve al instante; el progreso y el
//    informe final se consultan con estadoIntegridad(). Evita que un proxy corte la petición larga (405). ──
let trabajoInteg = { en_curso: false, fase: null, progreso: {}, reparar: false, ts: null, informe: null, error: null };
// El panel SONDEA esto cada 1,5 s → se le manda el informe SIN `detalles` (que puede traer miles de entradas:
// mandarlas en cada sondeo sería absurdo). El detalle completo se sirve UNA vez, bajo demanda, como .txt.
export function estadoIntegridad() {
    if (!trabajoInteg.informe) return { ...trabajoInteg };
    const { detalles, ...informeLigero } = trabajoInteg.informe;
    return { ...trabajoInteg, informe: informeLigero };
}
/** Informe COMPLETO (con `detalles`) del último diagnóstico, para el .txt descargable. */
export function ultimoInformeIntegridad() { return trabajoInteg.informe || null; }
export function lanzarIntegridad({ reparar = false } = {}) {
    if (trabajoInteg.en_curso) return { ok: false, motivo: 'ya hay una verificación en curso' };
    // El turno común de los trabajos por lotes (encargo 21, V-7): uno a la vez entre Integridad, el índice, sanear,
    // emparejar portadas, los scripts y los demás lotes del panel (700 MB de memoria).
    const turno = iniciarTrabajoLote('integridad', reparar ? 'Integridad (reparar)' : 'Integridad', () => estadoIntegridad());
    if (!turno) return { ok: false, motivo: motivoOcupado() };
    trabajoInteg = { en_curso: true, fase: 'cargando', progreso: {}, reparar: !!reparar, ts: new Date().toISOString(), informe: null, error: null };
    (async () => {
        try {
            const inf = await verificarIntegridad({ reparar, onProgress: (p) => { trabajoInteg.fase = p.fase; trabajoInteg.progreso = p; } });
            trabajoInteg.informe = inf;
        } catch (e) { trabajoInteg.error = e.message; }
        finally { trabajoInteg.en_curso = false; trabajoInteg.fase = 'hecho'; turno.fin(); }
    })();
    return { ok: true };
}
