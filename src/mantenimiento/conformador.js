import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { conectarDB } from '../database.js';
import { TAREAS } from './tareas.js';
import { carpetaDeDoc, carpetaExiste, aplicarCambio } from './util-mantenimiento.js';
import { conOrigenIA } from '../utils/uso-ia.js';
import { conPoliticaIA, politicaIA } from '../utils/politica-ia.js';

// Firma del conjunto de tareas+versiones. Un documento se considera "conforme" cuando su
// mantenimiento_firma coincide con esta. Añadir una tarea o subir una 'version' cambia la
// firma → todos los documentos vuelven a entrar en la cola de mantenimiento.
//
// Se guarda un RESUMEN corto, no la lista entera: la lista (≈355 caracteres) repetía en cada ficha lo que ya
// dice `mantenimiento` campo a campo, y solo se usa para comparar por igualdad. Eran ~27 MB de los 512 MB
// del Atlas gratuito (26-nov). La firma larga de la versión anterior se sigue aceptando como «conforme»
// (FIRMA_LARGA en las consultas) para no revisitar 76.000 fichas tras el despliegue; scripts/adelgazar-bd.js
// la sustituye por la corta. Las marcas especiales ('pendiente-…') no cambian.
const FIRMA_LARGA = TAREAS.map(t => `${t.id}:${t.version}`).join('|');
const FIRMA = 'v2:' + createHash('sha1').update(FIRMA_LARGA).digest('hex').slice(0, 12);
const NO_CONFORME = { mantenimiento_firma: { $nin: [FIRMA, FIRMA_LARGA] } };
export { FIRMA as FIRMA_MANTENIMIENTO, FIRMA_LARGA as FIRMA_MANTENIMIENTO_LARGA };
const LOTE = Number(process.env.MANTENIMIENTO_LOTE || 25);     // documentos por pasada
const PAUSA_MS = Number(process.env.MANTENIMIENTO_PAUSA_MS || 800); // ritmo entre documentos

// El mantenimiento SOLO debe correr donde viven los ficheros: el contenedor del NAS. Fuera de
// Docker (p. ej. un `npm start` local contra el mismo Atlas) "conformaría" en falso documentos
// cuyos ficheros están en el NAS y no aquí. /.dockerenv existe en todo contenedor Docker.
const EN_CONTENEDOR = fs.existsSync('/.dockerenv');
const PUEDE_MANTENER = EN_CONTENEDOR || process.env.MANTENIMIENTO_FORZAR === '1';

/*
 * POLÍTICA DE IA DEL CONFORMADOR (encargo 20 de BiblioLud, U-3): como las campañas, «todas» / «gratis» (solo los
 * proveedores gratuitos) / «ninguna». Antes no tenía ninguna y usaba también los de pago, sin más freno que apagarlos
 * para todos. La de serie la da CONFORMADOR_IA (config.js); la que se elige en el panel la guarda el vigilante con el
 * modo (ajustes/_id:'conformador'). Una tarea que la política (o la falta de servicio) deja sin IA NO se sella: el
 * documento no queda «conforme» y se aparta unas horas (abajo) para que no atasque la cola.
 */
export const MODOS_IA_CONFORMADOR = ['todas', 'gratis', 'ninguna'];
let modoIA = MODOS_IA_CONFORMADOR.includes(process.env.CONFORMADOR_IA) ? process.env.CONFORMADOR_IA : 'todas';
export function modoIAConformador() { return modoIA; }
export function fijarModoIAConformador(modo) {
    if (!MODOS_IA_CONFORMADOR.includes(modo)) return false;
    modoIA = modo;
    return true;
}

// Documentos que se quedaron sin IA: id → hasta cuándo se apartan (en memoria). Sin esto, los primeros 25 sin IA
// encabezaban cada lote para siempre y el resto de la cola no avanzaba.
const esperandoIA = new Map();
const ESPERA_IA_MS = (Number(process.env.CONFORMADOR_ESPERA_IA_MIN) || 120) * 60000;
function idsEsperandoIA() {
    const ahora = Date.now();
    const ids = [];
    for (const [id, { hasta, _id }] of esperandoIA) {
        if (hasta <= ahora) esperandoIA.delete(id);
        else ids.push(_id);
    }
    return ids;
}
/** Cuándo vence la primera espera por IA (para despertar al Conformador), o null. */
export function proximaEsperaIAConformador() {
    idsEsperandoIA();
    let min = null;
    for (const { hasta } of esperandoIA.values()) if (min === null || hasta < min) min = hasta;
    return min;
}

/**
 * Una pasada de mantenimiento: toma un lote de documentos aún no conformes a la firma actual,
 * ejecuta sobre cada uno las tareas que le falten (a su versión) y los sella. Cede el turno
 * en cuanto 'debeAbortar()' es true (p. ej. llegó algo al Inbox) — la ingesta tiene prioridad.
 *
 * @returns { revisados, cambios, pendientes, abortado }
 */
async function ejecutarMantenimientoInterno({ debeAbortar = async () => false } = {}) {
    if (!PUEDE_MANTENER) return { revisados: 0, cambios: 0, pendientes: 0, abortado: false };

    let db;
    try { db = await conectarDB(); } catch { return { revisados: 0, cambios: 0, pendientes: -1, abortado: true }; }
    const col = db.collection('biblioteca');

    // `locked` = fijado por intervención humana → el Conformador NO lo toca (ni lo cuenta como pendiente).
    // Los que se quedaron sin IA hace poco esperan (idsEsperandoIA): se cuentan como pendientes, pero no se toman.
    const apartados = idsEsperandoIA();
    const filtroLote = { ...NO_CONFORME, locked: { $ne: true }, ...(apartados.length ? { _id: { $nin: apartados } } : {}) };
    const docs = await col.find(filtroLote).limit(LOTE).toArray();
    if (!docs.length) {
        if (!apartados.length) return { revisados: 0, cambios: 0, pendientes: 0, abortado: false };
        const pendientes = await col.countDocuments({ ...NO_CONFORME, locked: { $ne: true } });
        return { revisados: 0, cambios: 0, pendientes, en_espera_ia: apartados.length, abortado: false };
    }

    console.log(`🧹 [Mantenimiento] Conformando hasta ${docs.length} documento(s)...`);
    let revisados = 0, cambios = 0;

    for (const doc of docs) {
        if (await debeAbortar()) {
            console.log('🧹 [Mantenimiento] Actividad en el Inbox → cedo el turno (se reanuda al quedar libre).');
            return { revisados, cambios, pendientes: -1, abortado: true };
        }
        cambios += await conformarDocumento(db, doc);
        revisados++;
        await new Promise(r => setTimeout(r, PAUSA_MS));
    }

    const pendientes = await col.countDocuments({ ...NO_CONFORME, locked: { $ne: true } });
    const enEspera = idsEsperandoIA().length;
    console.log(`🧹 [Mantenimiento] Lote: ${revisados} revisados · ${cambios} cambios · ${pendientes} pendientes`
        + (enEspera ? ` (${enEspera} esperando IA con la política «${modoIA}»)` : '') + '.');
    return { revisados, cambios, pendientes, abortado: false, ...(enEspera ? { en_espera_ia: enEspera } : {}) };
}

/**
 * Conforma UN documento: ejecuta sobre él las tareas que le falten (a su versión) y lo sella con la
 * firma actual. Devuelve el nº de cambios aplicados. Compartido por la pasada por lotes y por el
 * conformado al ingerir. NO comprueba `locked` ni `debeAbortar` (eso lo deciden los llamantes).
 */
async function conformarDocumento(db, doc) {
    const col = db.collection('biblioteca');
    let carpeta = carpetaDeDoc(doc);   // `let`: si una tarea MUEVE la carpeta, las siguientes trabajan en la nueva
    const existe = await carpetaExiste(carpeta);
    const sello = { ...(doc.mantenimiento || {}) };
    let cambios = 0;
    let sinSellar = 0;   // tareas que la política de IA dejó sin hacer (P-17): ni se sellan ni se da el doc por conforme

    if (existe) {
        for (const tarea of TAREAS) {
            if (sello[tarea.id] === tarea.version) continue; // ya hecha a esta versión
            const bloqueosAntes = politicaIA()?.bloqueos || 0;
            try {
                if (tarea.aplica(doc)) {
                    const cambio = await tarea.ejecutar(doc, { db });
                    if (cambio) {
                        // aplicar-cdu-bne / re-clasificar-cdu / cip-vision mueven la carpeta: registro.json va al nuevo
                        // destino, y las tareas siguientes de esta misma pasada ya trabajan allí.
                        const carpetaEfectiva = cambio.carpetaNueva || carpeta;
                        await aplicarCambio(col, doc, carpetaEfectiva, cambio);
                        if (cambio.carpetaNueva) carpeta = cambio.carpetaNueva;
                        Object.assign(doc, cambio.set || {});                 // reflejar para tareas posteriores
                        if (cambio.imagenesNuevas) doc.imagenes = [...(doc.imagenes || []), ...cambio.imagenesNuevas];
                        cambios++;
                        console.log(`   ✔ ${tarea.id} · ${doc.titulo || doc._id}`);
                    }
                }
            } catch (e) {
                console.warn(`   ⚠️ ${tarea.id} falló en "${doc.titulo || doc._id}": ${e.message}`);
            }
            // Si la política de IA en vigor («Conformar» sin IA) le negó la IA, la tarea NO se sella: la pasada normal
            // la repetirá con IA. Fuera de una política, nada cambia.
            if ((politicaIA()?.bloqueos || 0) > bloqueosAntes) { sinSellar++; continue; }
            sello[tarea.id] = tarea.version; // se sella aunque no aplicara/fallara (sin bucles)
        }
    } else {
        // Huérfano: el documento existe en Atlas pero su carpeta CDU no (ficheros borrados).
        // No hay nada que conformar; se sella IGUAL para no revisitarlo en cada pasada.
        console.warn(`   🗁  ${doc.titulo || doc._id}: sin carpeta CDU (huérfano); se sella sin acción.`);
    }

    await col.updateOne({ _id: doc._id }, { $set: { mantenimiento: sello, mantenimiento_firma: sinSellar ? null : FIRMA } });
    if (sinSellar) esperandoIA.set(String(doc._id), { hasta: Date.now() + ESPERA_IA_MS, _id: doc._id });
    return cambios;
}

/**
 * SALUD de un documento (para la ficha 🩺): por cada tarea de mantenimiento indica si está HECHA a su
 * versión actual, si le APLICA a este documento, y qué versión tiene sellada. Más la firma global y los
 * flags que afectan al Conformador (locked, cdu_manual). Solo lectura; no toca nada.
 */
export function saludDocumento(doc) {
    const sello = doc.mantenimiento || {};
    const tareas = TAREAS.map((t) => ({
        id: t.id,
        descripcion: t.descripcion,
        version: t.version,
        version_doc: sello[t.id] ?? null,
        hecha: sello[t.id] === t.version,
        aplica: (() => { try { return !!t.aplica(doc); } catch { return false; } })(),
    }));
    return {
        firma_actual: FIRMA,
        firma_doc: doc.mantenimiento_firma || null,
        conforme: doc.mantenimiento_firma === FIRMA || doc.mantenimiento_firma === FIRMA_LARGA,
        locked: !!doc.locked,
        cdu_manual: !!doc.cdu_manual,
        tareas,
    };
}

/**
 * Des-sella tareas concretas de un documento (checkboxes desmarcados en la ficha): quita su marca de
 * `mantenimiento` para que el Conformador VUELVA a ejecutarlas. `ids` vacío = des-sella TODAS. Además pone
 * `mantenimiento_firma` a null para que el documento se considere no-conforme y se revisite.
 */
// Encargo 30 de BiblioLud (AE-2): una lista VACÍA des-sellaba TODAS las tareas (un cuerpo mal escrito bastaba), un id
// desconocido dejaba la ficha como no conforme sin quitar nada, y no miraba `locked`. Ahora: todas solo con
// `todas: true`; sin tareas o con alguna desconocida → error (la ruta da 400); ficha protegida → no se toca (como
// «conformar»); si no había nada que quitar, la firma se queda como estaba.
export async function dessellarTareas(db, docId, ids = [], { todas = false } = {}) {
    const doc = await db.collection('biblioteca').findOne({ _id: docId }, { projection: { mantenimiento: 1, locked: 1 } });
    if (!doc) return { ok: false, motivo: 'sin-doc' };
    if (doc.locked) return { ok: false, motivo: 'locked', error: 'la ficha está protegida: desprotégela antes de repetir sus tareas' };
    const lista = Array.isArray(ids) ? ids.map(String) : [];
    if (!todas && !lista.length) return { ok: false, motivo: 'sin-tareas', error: 'di qué tareas (tareas: [...]) o todas: true' };
    const conocidas = new Set(TAREAS.map((t) => t.id));
    const desconocidas = lista.filter((id) => !conocidas.has(id));
    if (desconocidas.length) return { ok: false, motivo: 'tareas-desconocidas', error: `tareas que no existen: ${desconocidas.join(', ')}`, desconocidas };
    const sello = { ...(doc.mantenimiento || {}) };
    const aQuitar = todas ? Object.keys(sello) : lista;
    let dessellada = 0;
    for (const id of aQuitar) { if (id in sello) { delete sello[id]; dessellada++; } }
    if (!dessellada) return { ok: true, dessellada: 0 };
    await db.collection('biblioteca').updateOne(
        { _id: docId, locked: { $ne: true } },
        { $set: { mantenimiento: sello, mantenimiento_firma: null } },
    );
    return { ok: true, dessellada };
}

/**
 * Conforma AL VUELO el documento recién catalogado (por _id) — para "acertar desde el principio" en
 * ingestas sueltas/manuales (toggle CONFORMAR_AL_INGERIR u opción por petición). Respeta `locked` y
 * solo actúa donde el Conformador puede (contenedor del NAS, junto a los ficheros). Best-effort.
 */
async function conformarAlIngerirInterno(docId, { sinIA = false } = {}) {
    if (!PUEDE_MANTENER) return { ok: false, motivo: 'fuera-de-contenedor' };
    let db;
    try { db = await conectarDB(); } catch { return { ok: false, motivo: 'sin-bd' }; }
    const doc = await db.collection('biblioteca').findOne({ _id: docId });
    if (!doc) return { ok: false, motivo: 'sin-doc' };
    if (doc.locked) return { ok: false, motivo: 'locked' };
    // `sinIA` (ficha → «Conformar» sin IA, P-17): ninguna llamada de IA en todo el conformado (politica-ia).
    if (sinIA) {
        return conPoliticaIA('ninguna', async () => {
            const cambios = await conformarDocumento(db, doc);
            const sinIa = politicaIA()?.bloqueos || 0;
            return { ok: true, cambios, ...(sinIa ? { tareas_sin_ia: sinIa } : {}) };
        });
    }
    // Sin «sin IA» explícito, la política del Conformador (U-3).
    return conPoliticaIA(modoIA, async () => {
        const cambios = await conformarDocumento(db, doc);
        const sinIa = politicaIA()?.bloqueos || 0;
        return { ok: true, cambios, ...(sinIa ? { tareas_sin_ia: sinIa } : {}) };
    });
}

/**
 * ejecutarMantenimiento con su IA anotada a nombre de «conformador» en el contador de uso (utils/uso-ia.js) y bajo
 * la política de IA del Conformador (U-3).
 */
export function ejecutarMantenimiento(...args) {
    return conOrigenIA('conformador', () => conPoliticaIA(modoIA, () => ejecutarMantenimientoInterno(...args)));
}

/** conformarAlIngerir con su IA anotada a nombre de «conformador» en el contador de uso (utils/uso-ia.js). */
export function conformarAlIngerir(...args) {
    return conOrigenIA('conformador', () => conformarAlIngerirInterno(...args));
}
