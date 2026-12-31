/**
 * SANEAR-CATÁLOGO — re-deriva el catálogo con el pipeline ACTUAL para deshacer el daño de ingestas
 * antiguas (carpetas con '#', portadas que faltan, cómics mal archivados como obra). Complementa a
 * integridad.js (que arregla la ESTRUCTURA: huérfanos, dups por hash, ramas muertas): sanear arregla
 * el CONTENIDO/colocación. NO PIERDE DATOS: mover = rename atómico / copia+verificación; lo que se
 * retira va a la Papelera; el re-ingreso copia ANTES a un staging y solo recicla la carpeta vieja.
 *
 * Tareas:
 *   T1 RE-HOME  (sin red): docs con caracteres rompe-URL (#, %, control) en ruta_base → mover a la ruta
 *      saneada con `reubicarPorCdu(…, {recolocar, sanearNombres})`, el mismo que usa todo lo demás: se lleva a
 *      las fichas que comparten la carpeta y a las anidadas, y las pistas y textos (encargo 21, V-4). Los
 *      árboles preservados (`ruta_fija`) y los tomos de obra no se mueven: se cuentan para mirarlos a mano.
 *   T2 PORTADA  (sin red): docs con fichero presente pero SIN portada (o portada perdida) → re-extraer
 *      y materializar la cubierta (cómic/PDF).
 *   T3 RE-CLASIFICAR (solo con reclasificar=true; puede usar APIs/visión): cómics mal archivados como
 *      tomo de obra → REPROCESAR (`reprocesarDocumento`, conservador): vuelve al Inbox con su sidecar —mismo
 *      _id, estrellas, ubicación, NFC, marcas— sin la obra, y la ingesta lo cataloga de nuevo. Antes se
 *      borraba la ficha y se ingería al momento: si fallaba, la ficha no volvía (encargo 21, V-5).
 *
 * Dry-run por defecto. El panel lo lanza en 2º plano (lanzarSaneador / estadoSaneador).
 */
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { conectarDB } from './database.js';
import { carpetaDeDoc, reubicarPorCdu, aplicarCambio } from './mantenimiento/util-mantenimiento.js';
import { resolverPortada } from './utils/resolver-portada.js';
import { extraerMetadatosComic } from './utils/lector-comic.js';
import { reprocesarDocumento } from './utils/reproceso.js';
import { iniciarTrabajoLote, motivoOcupado } from './utils/trabajos-lote.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const dirEnv = (env, def) => { const v = process.env[env] || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_CDU = dirEnv('PATH_CDU', 'CDU');

const RE_ROTO = new RegExp('[#%\\u0000-\\u001f]');             // rompe la URL de /recursos (#, %, control)
const EXT_PORTADA = new Set(['.cbz', '.cbr', '.cb7', '.pdf']); // de estos sé re-extraer cubierta sin red
const existe = (p) => p ? fs.access(p).then(() => true).catch(() => false) : Promise.resolve(false);
const absDe = (web) => (web && web.startsWith('/recursos/')) ? path.join(DIR_CDU, web.slice('/recursos/'.length)) : null;

const PROY = { titulo: 1, ruta_base: 1, nombre_archivo: 1, formatos: 1, portada: 1, imagenes: 1, cdu: 1,
    tipo_recurso: 1, isbn: 1, issn: 1, isbn_obra: 1, naturaleza: 1, obra: 1, obra_titulo: 1, coleccion: 1,
    'año_edicion': 1, mes_publicacion: 1, volumen_numero: 1, paginas: 1, autores: 1, editorial: 1,
    subtitulo: 1, sinopsis: 1, idioma: 1, ruta_fija: 1 };

// ── estado para el panel (un saneo a la vez) ──
let trabajo = { en_curso: false, fase: null, total: 0, hechos: 0, ts: null, informe: null, error: null };
export function estadoSaneador() {
    // `ultimo_ensayo` (campo nuevo): fecha y cuentas del último dry-run, sin las muestras.
    const ensayo = ultimoEnsayo ? { ts: ultimoEnsayo.ts, total: ultimoEnsayo.total, diagnostico: ultimoEnsayo.diagnostico } : null;
    return { ...trabajo, ultimo_ensayo: ensayo };
}

/**
 * T1 — lleva la carpeta del doc a la ruta SANEADA (sin '#'/%/control). Va por `reubicarPorCdu` (encargo 21, V-4):
 * si la comparten otras fichas se mueve con todas (o no se mueve, si van a sitios distintos), las anidadas van con
 * ella y las pistas (`audios`) y los textos se reescriben. Los árboles preservados (`ruta_fija`: colecciones
 * transmedia, audiolibros, libros con material) y los tomos de obra NO se mueven.
 * @returns {Promise<{ok:boolean, motivo?:string}>}
 */
async function reHome(db, doc) {
    if (doc.ruta_fija) return { ok: false, motivo: 'árbol preservado (ruta_fija): no se mueve' };
    if (doc.obra) return { ok: false, motivo: 'tomo de obra: vive en la carpeta de su obra' };
    const col = db.collection('biblioteca');
    // El doc COMPLETO: aplicarCambio une las alertas con las que ya tiene (con una proyección se perderían).
    const completo = await col.findOne({ _id: doc._id });
    if (!completo) return { ok: false, motivo: 'la ficha ya no existe' };
    // Ya se movió con otra ficha que compartía su carpeta (reubicarPorCdu se lleva a todas): hecho.
    if (!RE_ROTO.test(completo.ruta_base || '')) return { ok: true, conOtra: true };
    const reub = await reubicarPorCdu(completo, completo.cdu, { recolocar: true, sanearNombres: true });
    if (!reub?.carpetaNueva || !reub.set?.ruta_base) {
        return { ok: false, motivo: reub?.alertas?.[0] || 'no se pudo mover (sin carpeta en disco, carpeta compartida con otra CDU o destino ocupado)' };
    }
    await aplicarCambio(col, completo, reub.carpetaNueva, {
        set: reub.set,
        alertas: [`Carpeta saneada (caracteres que rompían la URL): «${completo.ruta_base}» → «${reub.set.ruta_base}».`, ...(reub.alertas || [])],
    });
    return { ok: true };
}

/** T2 — re-extrae y materializa la cubierta de un doc que la perdió (cómic/PDF). */
async function recuperarPortada(db, doc) {
    const carpeta = absDe(doc.ruta_base) || carpetaDeDoc(doc);
    const file = (carpeta && doc.nombre_archivo) ? path.join(carpeta, doc.nombre_archivo) : null;
    if (!file || !(await existe(file))) return false;
    const ext = path.extname(doc.nombre_archivo).toLowerCase();
    let embebida = null, tipo = 'otro';
    if (['.cbz', '.cbr', '.cb7'].includes(ext)) { embebida = (await extraerMetadatosComic(file)).cubierta_base64 || null; tipo = 'comic'; }
    else if (ext === '.pdf') tipo = 'pdf';
    else return false;
    const { portada } = await resolverPortada({ tipo, rutas: [file], numPaginas: doc.paginas || 2, embebidaBase64: embebida });
    if (!portada) return false;
    await fs.writeFile(path.join(carpeta, 'portada-1.jpg'), Buffer.from(portada.base64, 'base64'));
    const ruta = `${doc.ruta_base}/portada-1.jpg`;
    const imagenes = [{ ruta, tipo: 'portada', origen: portada.origen }, ...((doc.imagenes || []).filter(im => im.ruta !== ruta))];
    await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: { portada: ruta, imagenes } });
    return true;
}

/**
 * T3 — vuelve a catalogar el cómic por el REPROCESO conservador (encargo 21, V-5). Antes se eliminaba la ficha y se
 * ingería el fichero al momento: si la ingesta fallaba, la ficha no volvía y solo quedaba lo de la Papelera; y si
 * salía bien, la ficha era otra (sin estrellas, ubicación, NFC, selecciones ni notas). Ahora va al Inbox con su
 * sidecar (mismo _id y lo tuyo) y con su material; la ingesta lo cataloga de nuevo. Se le quita la obra al sidecar
 * —eso es justo lo que estaba mal—: si no, volvería a entrar como tomo.
 */
async function reIngerirEnSitio(db, doc) {
    const completo = await db.collection('biblioteca').findOne({ _id: doc._id });
    if (!completo) return { ok: false, motivo: 'la ficha ya no existe' };
    const sinObra = { ...completo, obra_titulo: undefined, volumen_numero: undefined, isbn_obra: undefined };
    const r = await reprocesarDocumento(db, sinObra, { conservar: true });
    return r?.ok ? { ok: true, inbox: r.inbox } : { ok: false, motivo: r?.motivo || 'no se pudo reprocesar' };
}

/**
 * Diagnostica (y, con ejecutar=true, sanea) el catálogo. Devuelve un informe estructurado.
 * @param {{ejecutar?:boolean, reclasificar?:boolean, limite?:number, onProgress?:Function}} opts
 */
export async function sanearCatalogo({ ejecutar = false, reclasificar = false, limite = Infinity, onProgress = null } = {}) {
    const db = await conectarDB();
    const col = db.collection('biblioteca');
    const docs = await col.find({}, { projection: PROY }).limit(Number.isFinite(limite) ? limite : 0).toArray();
    onProgress?.({ total: docs.length });

    const D = { rehome: 0, portada: 0, reclasificar: 0 };
    // `rehome_saltados`: carpetas con «#»/«%» que NO se movieron (árbol preservado, tomo de obra, compartida con otra
    // CDU…), con el motivo en `muestras.rehome_saltados`. Campo nuevo: lo de antes sigue igual.
    const H = { rehome: 0, portada: 0, reclasificar: 0, errores: 0, rehome_saltados: 0 };
    const M = { rehome: [], portada: [], reclasificar: [], rehome_saltados: [] };
    const muestra = (k, doc) => { if (M[k].length < 12) M[k].push({ id: String(doc._id), titulo: doc.titulo || null, ruta: doc.ruta_base || null }); };

    let hechos = 0;
    for (const doc of docs) {
        const esReclass = doc.naturaleza === 'comic' && !!doc.obra;        // cómic mal archivado como obra
        const esRehome = RE_ROTO.test(doc.ruta_base || '');
        const ext = doc.nombre_archivo ? path.extname(doc.nombre_archivo).toLowerCase() : '';
        const carpeta = absDe(doc.ruta_base);
        const portValida = !!doc.portada && await existe(absDe(doc.portada));
        const fileExiste = !!(doc.nombre_archivo && carpeta && await existe(path.join(carpeta, doc.nombre_archivo)));
        const esPortada = !portValida && fileExiste && EXT_PORTADA.has(ext);

        if (esReclass) { D.reclasificar++; muestra('reclasificar', doc); }
        if (esRehome) { D.rehome++; muestra('rehome', doc); }
        if (esPortada) { D.portada++; muestra('portada', doc); }

        if (ejecutar) {
            try {
                if (esReclass && reclasificar) {
                    const r = await reIngerirEnSitio(db, doc);
                    if (r.ok) H.reclasificar++;
                    else { H.errores++; console.warn(`   ⚠️  sanear ${doc._id}: ${r.motivo}`); }
                } else {
                    if (esRehome) {
                        const r = await reHome(db, doc);
                        if (r.ok) H.rehome++;
                        else {
                            H.rehome_saltados++;
                            if (M.rehome_saltados.length < 12) M.rehome_saltados.push({ id: String(doc._id), titulo: doc.titulo || null, ruta: doc.ruta_base || null, motivo: r.motivo });
                        }
                    }
                    // tras re-home la ruta cambió: recargar el doc para recuperar la portada en el sitio nuevo
                    if (esPortada) { const d2 = esRehome ? (await col.findOne({ _id: doc._id }, { projection: PROY })) : doc; if (d2 && await recuperarPortada(db, d2)) H.portada++; }
                }
            } catch (e) { H.errores++; console.warn(`   ⚠️  sanear ${doc._id}: ${e.message}`); }
            await new Promise(r => setTimeout(r, (esReclass && reclasificar) ? 800 : 40)); // ritmo (re-ingesta cede más)
        }
        hechos++; onProgress?.({ hechos });
    }
    return { ts: new Date().toISOString(), ejecutar, reclasificar, total: docs.length, diagnostico: D, hecho: ejecutar ? H : null, muestras: M };
}

// El último ENSAYO (dry-run) que se hizo, para que quien aplique sepa sobre qué datos se decidió (encargo 21, V-11).
let ultimoEnsayo = null;
let ensayoEnCurso = false;

/**
 * El ensayo (dry-run) del panel: lo de siempre, pero de uno en uno (V-20) y guardado para `/sanear/estado`.
 * @returns {Promise<object>} el informe, o `{ ok:false, motivo, codigo:409 }` si ya hay uno en curso
 */
export async function ensayarSaneo() {
    if (ensayoEnCurso) return { ok: false, codigo: 409, motivo: 'ya hay un ensayo de saneo en curso' };
    ensayoEnCurso = true;
    try {
        const inf = await sanearCatalogo({ ejecutar: false });
        ultimoEnsayo = inf;
        return inf;
    } finally { ensayoEnCurso = false; }
}

/** Lanza el saneo en SEGUNDO PLANO (para el panel). Devuelve de inmediato; progreso en estadoSaneador(). */
export function lanzarSaneador({ reclasificar = false } = {}) {
    if (trabajo.en_curso) return { ok: false, motivo: 'ya hay un saneo en curso' };
    // El turno común de los trabajos por lotes (encargo 21, V-7): ni Integridad, ni la reconstrucción del índice,
    // ni un script, ni otro lote a la vez con 700 MB de memoria.
    const turno = iniciarTrabajoLote('sanear', 'Sanear catálogo', () => estadoSaneador());
    if (!turno) return { ok: false, motivo: motivoOcupado() };
    trabajo = { en_curso: true, fase: 'saneando', total: 0, hechos: 0, ts: new Date().toISOString(), informe: null, error: null, reclasificar: !!reclasificar };
    (async () => {
        try {
            const inf = await sanearCatalogo({ ejecutar: true, reclasificar, onProgress: (p) => { if (p.total != null) trabajo.total = p.total; if (p.hechos != null) trabajo.hechos = p.hechos; } });
            trabajo.informe = inf;
        } catch (e) { trabajo.error = e.message; }
        finally { trabajo.en_curso = false; trabajo.fase = 'hecho'; turno.fin(); }
    })();
    return { ok: true };
}
