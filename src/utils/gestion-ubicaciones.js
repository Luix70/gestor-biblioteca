/**
 * Gestión de UBICACIONES (ámbito / estantería) como si fueran colecciones de estanterías — sin pérdida
 * de datos: la "pertenencia" de un libro a una estantería es su `ubicacion.{ambito,estanteria}` (strings),
 * que es la FUENTE DE VERDAD. Una colección `ubicaciones` guarda solo METADATOS (estanterías pre-creadas
 * vacías, NFC) — análoga a `colecciones` para las revistas/series.
 *
 *   crear      — da de alta estanterías (una o en lote) en un ámbito (registro; pueden quedar vacías).
 *   renombrar  — renombra un ámbito o una estantería (reescribe los docs + el registro).
 *   mover      — mueve una estantería a otro ámbito.
 *   fusionar   — vuelca los libros de una estantería en otra (destino) y borra la de origen.
 *   explotar   — deja los libros SIN ubicación (ámbito+estantería → 'Sin asignar') y borra el registro.
 *   eliminar   — borra una estantería/ámbito del registro solo si no le quedan libros.
 *   asignar    — pone una ubicación a un conjunto de documentos (alta masiva desde Búsqueda).
 *   nfc        — registra el UID de la etiqueta NFC de una estantería/ámbito.
 */
import { ObjectId } from 'mongodb';
import { conCondiciones } from './filtro-nsfw.js';

const SIN = 'Sin asignar';
const norm = (s) => String(s ?? '').trim();
const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
const cmp = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
// Orden de estanterías dentro de un ámbito: primero por el campo `orden` (que se asigna al REORDENAR desde el
// panel, Fase 2); las que aún no tienen orden van al final, alfanuméricas. Se usa aquí y en el mapa (api-panel).
const ordEst = (x, y) => (num(x.orden) - num(y.orden)) || cmp(x.estanteria, y.estanteria);
const num = (v) => (Number.isFinite(v) ? v : Infinity);
// Para arrastrar `orden` al reescribir un registro (renombrar) sin escribir `undefined` en Mongo.
const setOrden = (o) => (Number.isFinite(o) ? { orden: o } : {});
// Clave de estantería en el registro: null a nivel ámbito; el nombre si es una estantería real.
const claveEst = (e) => { const v = norm(e); return (v && v !== SIN) ? v : null; };

// Árbol para la página de gestión: ámbito → estanterías, con conteos (de los docs) + NFC (del registro).
// Para un invitado (29-dic, informe de BiblioLud): `condiciones` (utils/filtro-nsfw.js) deja fuera de los conteos lo
// que no puede ver, y `sinNfc` quita el UID de las etiquetas (llega `nfc: null`, como una estantería sin etiqueta):
// el UID es lo que hay que copiar para falsificar una etiqueta.
export async function listarUbicacionesGestion(db, { condiciones = null, sinNfc = false } = {}) {
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    const [agg, registro] = await Promise.all([
        bib.aggregate([
            ...(condiciones ? [{ $match: conCondiciones({}, condiciones) }] : []),
            { $group: { _id: { a: '$ubicacion.ambito', e: '$ubicacion.estanteria' }, n: { $sum: 1 } } },
        ]).toArray(),
        reg.find({}).toArray(),
    ]);
    const mapa = new Map();
    const getAmb = (a) => { if (!mapa.has(a)) mapa.set(a, { ambito: a, n: 0, nfc: null, ests: new Map() }); return mapa.get(a); };
    const getEst = (A, e) => { if (!A.ests.has(e)) A.ests.set(e, { estanteria: e, n: 0, nfc: null, orden: null }); return A.ests.get(e); };
    for (const x of agg) {
        const a = norm(x._id.a) || SIN, e = norm(x._id.e) || SIN;
        if (a === SIN) continue;                 // los libros sin ámbito no son una estantería gestionable
        const A = getAmb(a); A.n += x.n;
        if (e !== SIN) getEst(A, e).n += x.n;
    }
    for (const r of registro) {                  // mezclar registro: estanterías vacías pre-creadas + NFC
        const a = norm(r.ambito); if (!a) continue;
        const A = getAmb(a); const e = claveEst(r.estanteria);
        const uid = sinNfc ? null : r.nfc_uid;
        if (e == null) { if (uid) A.nfc = uid; }
        else { const E = getEst(A, e); if (uid) E.nfc = uid; if (Number.isFinite(r.orden)) E.orden = r.orden; }
    }
    return [...mapa.values()]
        .map((A) => ({ ambito: A.ambito, n: A.n, nfc: A.nfc, estanterias: [...A.ests.values()].sort(ordEst) }))
        .sort((x, y) => cmp(x.ambito, y.ambito));
}

// Crear estanterías (una o en lote) en un ámbito. Si `estanterias` viene vacío, registra el ámbito.
export async function crearUbicaciones(db, { ambito, estanterias = [] } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const reg = db.collection('ubicaciones');
    const lista = [...new Set((Array.isArray(estanterias) ? estanterias : []).map(norm).filter(Boolean))];
    let creadas = 0;
    const claves = lista.length ? lista : [null];
    for (const e of claves) {
        const r = await reg.updateOne({ ambito: a, estanteria: e },
            { $setOnInsert: { ambito: a, estanteria: e, fecha_creacion: new Date() } }, { upsert: true });
        if (r.upsertedCount) creadas++;
    }
    return { ok: true, creadas, total: lista.length };
}

// ¿A qué se refiere la petición: al ámbito ENTERO o a una estantería? Solo al ámbito si `estanteria` NO llega (Q-13):
// antes una estantería en blanco — o la llamada «Sin asignar» — se entendía como el ámbito entero al renombrar, vaciar
// y eliminar. Devuelve { ambito:true } | { e, reg } (`e` = valor en los libros, `reg` = clave en el registro: null
// para «Sin asignar») | { error }.
function objetivoDe(estanteria) {
    if (estanteria === undefined || estanteria === null) return { ambito: true };
    const v = norm(estanteria);
    if (!v) return { error: 'estantería vacía: para actuar sobre el ámbito entero, no envíes `estanteria`' };
    return { e: v, reg: v === SIN ? null : v };
}

// ¿Existe ya ese ámbito / esa estantería (en el registro o en algún libro)? Renombrar o mover a uno que ya existe los
// JUNTABA sin decirlo, y el NFC de la que llegaba pisaba el de la que estaba (Q-13): para juntar está /fusionar.
async function ambitoExiste(db, a) {
    return !!((await db.collection('ubicaciones').countDocuments({ ambito: a }, { limit: 1 }))
        || (await db.collection('biblioteca').countDocuments({ 'ubicacion.ambito': a }, { limit: 1 })));
}
async function estanteriaExiste(db, a, e) {
    return !!((await db.collection('ubicaciones').countDocuments({ ambito: a, estanteria: e }, { limit: 1 }))
        || (await db.collection('biblioteca').countDocuments({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e }, { limit: 1 })));
}

// Renombrar un ámbito (sin `estanteria`) o una estantería concreta. Reescribe docs + registro. Se niega si el nombre
// nuevo ya existe (Q-13).
export async function renombrarUbicacion(db, { ambito, estanteria, nuevoAmbito, nuevaEstanteria } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    const obj = objetivoDe(estanteria);
    if (obj.error) return { ok: false, motivo: obj.error };
    if (obj.ambito) {
        const na = norm(nuevoAmbito); if (!na) return { ok: false, motivo: 'nuevo ámbito requerido' };
        if (na === a) return { ok: true, modificados: 0 };
        if (na === SIN) return { ok: false, motivo: `«${SIN}» no es un nombre de ámbito` };
        if (await ambitoExiste(db, na)) return { ok: false, motivo: `ya existe el ámbito «${na}»: para juntarlos, fusiona sus estanterías`, existe: true };
        const r = await bib.updateMany({ 'ubicacion.ambito': a }, { $set: { 'ubicacion.ambito': na, fecha_actualizacion: new Date() } });
        for (const row of await reg.find({ ambito: a }).toArray()) {
            await reg.updateOne({ ambito: na, estanteria: row.estanteria },
                { $setOnInsert: { ambito: na, estanteria: row.estanteria, fecha_creacion: new Date() }, $set: { nfc_uid: row.nfc_uid || null, ...setOrden(row.orden) } }, { upsert: true });
            await reg.deleteOne({ _id: row._id });
        }
        return { ok: true, modificados: r.modifiedCount };
    }
    const { e } = obj;
    const ne = norm(nuevaEstanteria); if (!ne) return { ok: false, motivo: 'nuevo nombre requerido' };
    if (ne === e) return { ok: true, modificados: 0 };
    if (ne === SIN) return { ok: false, motivo: `«${SIN}» no es un nombre de estantería: para dejar los libros sin sitio, vacíala` };
    if (await estanteriaExiste(db, a, ne)) return { ok: false, motivo: `ya existe la estantería «${ne}» en «${a}»: para juntarlas, usa fusionar`, existe: true };
    const r = await bib.updateMany({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e }, { $set: { 'ubicacion.estanteria': ne, fecha_actualizacion: new Date() } });
    // «Sin asignar» no tiene fila propia en el registro (su clave null es la del ámbito): no se toca la del ámbito.
    const old = obj.reg ? await reg.findOne({ ambito: a, estanteria: obj.reg }) : null;
    await reg.updateOne({ ambito: a, estanteria: ne },
        { $setOnInsert: { ambito: a, estanteria: ne, fecha_creacion: new Date() }, $set: { nfc_uid: old?.nfc_uid || null, ...setOrden(old?.orden) } }, { upsert: true });
    if (old) await reg.deleteOne({ _id: old._id });
    return { ok: true, modificados: r.modifiedCount };
}

// Mover una estantería completa a otro ámbito (conserva su nombre y su NFC).
export async function moverEstanteria(db, { ambito, estanteria, nuevoAmbito } = {}) {
    const a = norm(ambito), e = claveEst(estanteria), na = norm(nuevoAmbito);
    if (!a || !e || !na) return { ok: false, motivo: 'faltan datos' };
    if (na === a) return { ok: true, modificados: 0 };
    // En el ámbito de destino ya hay una estantería con ese nombre: se juntaban sin decirlo (Q-13).
    if (await estanteriaExiste(db, na, e)) return { ok: false, motivo: `«${na}» ya tiene una estantería «${e}»: para juntarlas, usa fusionar`, existe: true };
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    const r = await bib.updateMany({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e }, { $set: { 'ubicacion.ambito': na, fecha_actualizacion: new Date() }, $unset: { orden_estanteria: '' } });
    const old = await reg.findOne({ ambito: a, estanteria: e });
    await reg.updateOne({ ambito: na, estanteria: e },
        { $setOnInsert: { ambito: na, estanteria: e, fecha_creacion: new Date() }, $set: { nfc_uid: old?.nfc_uid || null } }, { upsert: true });
    if (old) await reg.deleteOne({ _id: old._id });
    return { ok: true, modificados: r.modifiedCount };
}

// Fusionar una estantería (origen) en otra (destino). Vuelca sus libros y borra el origen del registro.
export async function fusionarEstanteria(db, { ambito, estanteria, destinoAmbito, destinoEstanteria } = {}) {
    const a = norm(ambito), e = claveEst(estanteria), da = norm(destinoAmbito), de = claveEst(destinoEstanteria);
    if (!a || !e || !da || !de) return { ok: false, motivo: 'faltan datos' };
    if (a === da && e === de) return { ok: false, motivo: 'origen y destino iguales' };
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    const r = await bib.updateMany({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e },
        { $set: { 'ubicacion.ambito': da, 'ubicacion.estanteria': de, fecha_actualizacion: new Date() }, $unset: { orden_estanteria: '' } });
    await reg.deleteOne({ ambito: a, estanteria: e });
    await reg.updateOne({ ambito: da, estanteria: de }, { $setOnInsert: { ambito: da, estanteria: de, fecha_creacion: new Date() } }, { upsert: true });
    return { ok: true, movidos: r.modifiedCount };
}

// Explotar: los libros de la estantería (o de todo el ámbito) quedan SIN ubicación. Borra del registro.
export async function explotarUbicacion(db, { ambito, estanteria } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const obj = objetivoDe(estanteria);   // en blanco ya no es «el ámbito entero» (Q-13)
    if (obj.error) return { ok: false, motivo: obj.error };
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    const filtro = !obj.ambito ? { 'ubicacion.ambito': a, 'ubicacion.estanteria': obj.e } : { 'ubicacion.ambito': a };
    // Cada libro guarda dónde estaba (`ubicacion_anterior`), como al quitar la ubicación (P-19).
    const r = await bib.updateMany(filtro, conSitioAnterior({ ubicacion: { ambito: SIN, estanteria: SIN } }));
    if (obj.ambito) await reg.deleteMany({ ambito: a });
    else if (obj.reg) await reg.deleteOne({ ambito: a, estanteria: obj.reg });
    return { ok: true, liberados: r.modifiedCount };
}

// Eliminar del registro una estantería/ámbito — solo si no le quedan libros (si no, explótala o muévelos).
export async function eliminarUbicacion(db, { ambito, estanteria } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const obj = objetivoDe(estanteria);   // en blanco ya no es «el ámbito entero» (Q-13)
    if (obj.error) return { ok: false, motivo: obj.error };
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    const filtro = !obj.ambito ? { 'ubicacion.ambito': a, 'ubicacion.estanteria': obj.e } : { 'ubicacion.ambito': a };
    const n = await bib.countDocuments(filtro);
    if (n > 0) return { ok: false, motivo: `tiene ${n} libro(s): explótala o muévelos primero` };
    if (obj.ambito) await reg.deleteMany({ ambito: a });
    else if (obj.reg) await reg.deleteOne({ ambito: a, estanteria: obj.reg });
    return { ok: true };
}

// Da posición física (orden_estanteria) a los libros de una estantería que aún NO la tienen, por ORDEN DE
// INGRESO (fecha_ingreso), CONTINUANDO tras la posición máxima ya asignada. No toca las posiciones existentes
// (respeta un orden manual previo). Así, al asignar una tanda a un estante, queda ordenada por defecto (por
// fecha/hora de ingreso) en vez de sin orden. Solo para estanterías reales (no a nivel de ámbito / «Sin asignar»).
async function completarOrdenPorIngreso(bib, a, e) {
    if (!e || e === SIN) return 0;
    // Posición máxima ya fijada en la estantería (los libros ya colocados no se tocan).
    const top = await bib.find({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e, orden_estanteria: { $type: 'number' } },
        { projection: { orden_estanteria: 1 } }).sort({ orden_estanteria: -1 }).limit(1).toArray();
    let sig = (top.length ? top[0].orden_estanteria : -1) + 1;
    // Los que NO tienen posición, por fecha de ingreso (ausente → al final por _id). Se numeran a partir de `sig`.
    const sinPos = await bib.find({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e, orden_estanteria: { $exists: false } },
        { projection: { _id: 1 } }).sort({ fecha_ingreso: 1, _id: 1 }).toArray();
    for (const d of sinPos) await bib.updateOne({ _id: d._id }, { $set: { orden_estanteria: sig++ } });
    return sinPos.length;
}

// Asignar una ubicación a un conjunto de documentos (alta masiva desde la Búsqueda).
export async function asignarUbicacion(db, { ids = [], ambito, estanteria } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const e = claveEst(estanteria);
    const oids = (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);
    if (!oids.length) return { ok: false, motivo: 'sin documentos' };
    const bib = db.collection('biblioteca'), reg = db.collection('ubicaciones');
    // Los medios DIGITALES (sin formato 'papel') NO van a un estante físico: se IGNORAN. Su "estante" es su
    // CDU (ver la ficha: la ubicación de un digital es su clasificación). Solo se asigna a los FÍSICOS.
    const fisicos = await bib.find({ _id: { $in: oids }, formatos: 'papel' }, { projection: { _id: 1 } }).toArray();
    const idsFisicos = fisicos.map(d => d._id);
    const saltadosDigital = oids.length - idsFisicos.length;
    if (!idsFisicos.length) return { ok: false, motivo: `los ${saltadosDigital} seleccionado(s) son digitales: no van a un estante físico`, saltadosDigital };
    // Al cambiar de estantería, la posición física antigua deja de valer → se limpia (entrará al final de la nueva).
    const r = await bib.updateMany({ _id: { $in: idsFisicos } },
        conSitioAnterior({ ubicacion: { ambito: a, estanteria: e || SIN } }));
    await reg.updateOne({ ambito: a, estanteria: e }, { $setOnInsert: { ambito: a, estanteria: e, fecha_creacion: new Date() } }, { upsert: true });
    // Orden automático por defecto: numera por fecha de ingreso los que quedaron sin posición (los recién
    // asignados, y de paso cualquier otro sin colocar de esa balda). El usuario puede reordenar luego a mano.
    const ordenados = await completarOrdenPorIngreso(bib, a, e);
    return { ok: true, n: r.modifiedCount, ambito: a, estanteria: e || SIN, saltadosDigital, ordenados };
}

// Reordenar las estanterías de un ámbito (Fase 2). `orden` es la LISTA de nombres en el orden deseado; a cada
// estantería del registro se le graba su índice en el campo `orden`. Upsert para no perder estanterías que
// tengan libros pero aún no estuvieran en el registro. No toca ningún libro (solo metadatos de presentación).
export async function ordenarEstanterias(db, { ambito, orden = [] } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const lista = [...new Set((Array.isArray(orden) ? orden : []).map(claveEst).filter(Boolean))];
    if (!lista.length) return { ok: false, motivo: 'sin estanterías' };
    const reg = db.collection('ubicaciones');
    for (let i = 0; i < lista.length; i++) {
        await reg.updateOne({ ambito: a, estanteria: lista[i] },
            { $set: { orden: i }, $setOnInsert: { ambito: a, estanteria: lista[i], fecha_creacion: new Date() } }, { upsert: true });
    }
    return { ok: true, n: lista.length };
}

/**
 * Actualización (en forma de pipeline) que pone la ubicación nueva y DEJA APUNTADA la de antes en
 * `ubicacion_anterior` {ambito, estanteria, orden_estanteria, fecha} (encargo 15, P-19: se perdía el sitio del libro
 * en la balda). La posición física antigua deja de valer: se quita `orden_estanteria`.
 */
function conSitioAnterior(nueva) {
    return [
        { $set: {
            ubicacion_anterior: {
                ambito: '$ubicacion.ambito', estanteria: '$ubicacion.estanteria',
                orden_estanteria: '$orden_estanteria', fecha: '$$NOW',
            },
            ...nueva,
            fecha_actualizacion: '$$NOW',
        } },
        { $unset: 'orden_estanteria' },
    ];
}

// QUITAR de estantería/ámbito: deja los libros SIN ubicación (no crea registro «Sin asignar»). Como «asignar», solo
// toca los de PAPEL (P-19): la ubicación de un digital es su CDU, no se cambia desde aquí.
export async function quitarUbicacion(db, { ids = [] } = {}) {
    const oids = (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);
    if (!oids.length) return { ok: false, motivo: 'sin documentos' };
    const bib = db.collection('biblioteca');
    const fisicos = (await bib.find({ _id: { $in: oids }, formatos: 'papel' }, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
    const saltadosDigital = oids.length - fisicos.length;
    if (!fisicos.length) return { ok: false, motivo: `los ${saltadosDigital} seleccionado(s) son digitales: no tienen estante físico`, saltadosDigital };
    const r = await bib.updateMany({ _id: { $in: fisicos } }, conSitioAnterior({ ubicacion: { ambito: SIN, estanteria: SIN } }));
    return { ok: true, n: r.modifiedCount, saltadosDigital };
}

// Ordenar los LIBROS dentro de una estantería según su posición FÍSICA (para localizarlos y hacer inventario).
// `ids` es la lista de documentos en el orden deseado; a cada uno se le graba su índice en `orden_estanteria`.
// Se restringe a los libros que realmente están en esa (ámbito, estantería) para no tocar nada de otra balda.
export async function ordenarLibros(db, { ambito, estanteria, ids = [] } = {}) {
    const a = norm(ambito), e = claveEst(estanteria);
    if (!a || !e) return { ok: false, motivo: 'faltan ámbito/estantería' };
    const oids = (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);
    if (!oids.length) return { ok: false, motivo: 'sin documentos' };
    const bib = db.collection('biblioteca');
    let n = 0;
    for (let i = 0; i < oids.length; i++) {
        const r = await bib.updateOne({ _id: oids[i], 'ubicacion.ambito': a, 'ubicacion.estanteria': e },
            { $set: { orden_estanteria: i, fecha_actualizacion: new Date() } });
        n += r.modifiedCount;
    }
    return { ok: true, n };
}

// Tope de libros que se devuelven de UNA estantería (una balda real no llega ni de lejos; es una red contra un
// «ámbito» mal asignado a miles de fichas). Si se alcanza, la respuesta lo dice (`recortado`, `total`).
const MAX_LIBROS_ESTANTERIA = 3000;

// Libros de una estantería en su orden físico (por `orden_estanteria`; los sin colocar, al final por título).
// Alimenta el modal «Ordenar estantería». Campos mínimos para pintar una lista arrastrable ligera.
//  · `condiciones`: condiciones EXTRA a AND-ear al filtro de la estantería. La ruta del panel pasa aquí las de
//    NSFW del invitado (las mismas que `/catalogo`: ni las fichas marcadas ni las de una obra/colección marcada),
//    porque esta lista enseña títulos y portadas (28-dic: un invitado veía en Ubicaciones lo que el catálogo le
//    oculta). Sin condiciones (admin, análisis de lomos) se ve todo.
export async function librosDeEstanteria(db, { ambito, estanteria, condiciones = null } = {}) {
    const a = norm(ambito), e = claveEst(estanteria);
    if (!a || !e) return { ok: false, motivo: 'faltan ámbito/estantería' };
    const filtro = conCondiciones({ 'ubicacion.ambito': a, 'ubicacion.estanteria': e }, condiciones);
    const docs = await db.collection('biblioteca').aggregate([
        { $match: filtro },
        { $addFields: { _pos: { $ifNull: ['$orden_estanteria', 1e9] } } },
        // Los ya COLOCADOS mandan por su posición; los que NO tienen posición se presentan por ORDEN DE
        // INGRESO (fecha_ingreso), no por título — así el orden inicial de la estantería coincide con el
        // de ingesta (al «Guardar orden» se fija ese). fecha_ingreso ausente → al final.
        { $sort: { _pos: 1, 'fecha_ingreso': 1, titulo: 1 } },
        // Uno de más: así se sabe si hubo que recortar sin un recuento aparte.
        { $limit: MAX_LIBROS_ESTANTERIA + 1 },
        { $lookup: { from: 'autores', localField: 'autores', foreignField: '_id', as: '_au' } },
        // volumen_numero/coleccion_numero: para que el emparejado de lomos distinga tomos de títulos iguales (encargo 24, Y-11).
        { $project: { titulo: 1, portada: 1, 'año_edicion': 1, orden_estanteria: 1, 'fecha_ingreso': 1, volumen_numero: 1, coleccion_numero: 1,
            // Las estrellas y la marca de adultos (encargo 30, AE-10): la lista de la estantería no las traía.
            // `valoracion` siempre, también 0 (AF-4); `nsfw` solo verdadero o falso.
            valoracion: { $ifNull: ['$valoracion', 0] }, nsfw: { $eq: ['$nsfw', true] }, autores: '$_au.nombre' } },
    ], { collation: { locale: 'es', strength: 1 } }).toArray();
    const respuesta = { ok: true, ambito: a, estanteria: e, docs: docs.slice(0, MAX_LIBROS_ESTANTERIA).map(d => ({ ...d, _id: String(d._id) })) };
    // Campos NUEVOS solo cuando se recorta (la forma de siempre no cambia): cuántos hay de verdad y que la
    // lista no está completa — «Guardar orden» sobre una lista recortada solo coloca los que se ven.
    if (docs.length > MAX_LIBROS_ESTANTERIA) {
        respuesta.recortado = true;
        respuesta.total = await db.collection('biblioteca').countDocuments(filtro);
        respuesta.aviso = `La estantería tiene ${respuesta.total} libros; solo se muestran los ${MAX_LIBROS_ESTANTERIA} primeros.`;
    }
    return respuesta;
}

// Registrar el UID de la etiqueta NFC de una estantería/ámbito (la escritura del tag es en el cliente).
export async function registrarNfcUbicacion(db, { ambito, estanteria, uid } = {}) {
    const a = norm(ambito); if (!a) return { ok: false, motivo: 'ámbito requerido' };
    const e = claveEst(estanteria);
    const reg = db.collection('ubicaciones');
    const u = norm(uid).slice(0, 64) || null;
    // Una etiqueta física está en UN solo sitio (encargo 24, Y-7): si ese número lo tenía un LIBRO u otra
    // ESTANTERÍA, se le quita y se dice (`reasignado`: libros; `reasignado_ubicacion`: estantería).
    const reasignado = [];
    let reasignadoUbicacion = null;
    if (u) {
        const libros = await db.collection('biblioteca').find({ 'nfc.uid': u }, { projection: { titulo: 1 } }).toArray();
        for (const l of libros) {
            await db.collection('biblioteca').updateOne({ _id: l._id, 'nfc.uid': u }, { $unset: { nfc: '' } });
            reasignado.push({ id: String(l._id), titulo: l.titulo || '' });
        }
        const otra = await reg.findOne({ nfc_uid: u, $or: [{ ambito: { $ne: a } }, { estanteria: { $ne: e } }] }, { projection: { ambito: 1, estanteria: 1 } });
        if (otra) {
            await reg.updateOne({ _id: otra._id, nfc_uid: u }, { $set: { nfc_uid: null, nfc_grabada: false } });
            reasignadoUbicacion = { ambito: otra.ambito, estanteria: otra.estanteria };
        }
    }
    await reg.updateOne({ ambito: a, estanteria: e },
        { $setOnInsert: { ambito: a, estanteria: e, fecha_creacion: new Date() }, $set: { nfc_uid: u, nfc_grabada: true } }, { upsert: true });
    return { ok: true, reasignado, reasignado_ubicacion: reasignadoUbicacion };
}
