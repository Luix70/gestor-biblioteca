/**
 * SELECCIONES PERSONALES — agrupaciones ARBITRARIAS y curadas por el usuario («Libros para leer este verano»,
 * «Recomendados», «Pendientes de encuadernar»). Un documento puede estar en VARIAS a la vez.
 *
 * POR QUÉ NO SE REUTILIZA `colecciones`: una colección NO es una agrupación, es una construcción de IDENTIDAD
 * y de disposición en disco — un número de revista se deduplica por (coleccion, clave_numero) y su carpeta es
 * `revistas/<cabecera>/<año>`. El documento necesita conocer su colección EN LA INGESTA para calcular su
 * identidad y su ruta, así que invertir esa relación rompería justo la maquinaria antipérdida. Además la
 * cardinalidad 1:1 ahí es CORRECTA (un número pertenece a una sola cabecera). Y «Cambridge University Press»
 * ya está cubierto por `editorial`, que es entidad propia.
 *
 * AQUÍ, EN CAMBIO, SÍ SE INVIERTE LA RELACIÓN: la pertenencia vive en el documento de la SELECCIÓN (`docs[]`),
 * no en el libro. En este concepto no hay identidad, ni carpeta, ni ingesta de por medio, así que invertir no
 * cuesta nada: añadir/quitar es un $addToSet/$pull y el pipeline ni se entera. La consulta inversa («¿en qué
 * selecciones está este libro?») la resuelve el índice sobre `docs`.
 *
 * El COMENTARIO de una selección NO vive aquí: reutiliza las FICHAS DE LECTURA con `ambito:'seleccion'`
 * (texto rico, saneado, con imágenes) — es «una ficha de lectura de la colección», como pidió el usuario.
 *
 * DUEÑO (29-dic, informe de BiblioLud §G; igual que las fichas de lectura): cada selección guarda en `creada_por` la
 * cuenta que la creó, tomada de la SESIÓN e inmutable. El administrador ve y toca todas; un invitado, solo las suyas.
 * Una selección SIN `creada_por` es del ADMINISTRADOR: así nacen las de los scripts de mantenimiento («… por
 * revisar», «Portada sospechosa…») — `crearSeleccion` les pone la cuenta del admin, y las que se insertan a mano
 * en la colección, sin dueño, tampoco las ve un invitado (su filtro es `creada_por: <él>`). Las antiguas se
 * asignan con scripts/asignar-creada-por.js. Las respuestas añaden `creada_por` y `mia` (`conDueno`).
 */
import { ObjectId } from 'mongodb';
import { retirarFichasDe } from './fichas-lectura.js';

/**
 * Cuenta del administrador «de la casa»: la de arranque del panel (como auth.js: PANEL_ADMIN_USER, o «Luis»). Dueña
 * de las selecciones que crean los scripts y de las que no tienen dueño.
 */
export function cuentaAdministrador() {
    return process.env.PANEL_ADMIN_USER || 'Luis';
}

// Filtro de DUEÑO: sin `creadaPor` (administrador) no restringe; con él, solo las de esa cuenta.
const filtroDueno = (creadaPor) => (creadaPor ? { creada_por: creadaPor } : {});

/** Añade `creada_por` (el efectivo: sin dueño = el administrador) y `mia` sin quitar nada de la respuesta. */
export function conDueno(sel, usuario) {
    if (!sel) return sel;
    const creadaPor = sel.creada_por || cuentaAdministrador();
    return { ...sel, creada_por: creadaPor, mia: !!usuario && creadaPor === usuario };
}

/** Dueño efectivo de una selección (o null si no existe). */
export async function duenoDeSeleccion(db, id) {
    const _id = oidSel(id);
    if (!_id) return null;
    const sel = await db.collection('selecciones').findOne({ _id }, { projection: { creada_por: 1, efimera: 1 } });
    if (!sel) return null;
    return { creada_por: sel.creada_por || cuentaAdministrador(), efimera: !!sel.efimera };
}

/** Cuántas selecciones (no efímeras) tiene una cuenta: para el tope de los invitados. */
export async function contarSeleccionesDe(db, creadaPor) {
    return db.collection('selecciones').countDocuments({ creada_por: creadaPor, efimera: { $ne: true } });
}
const oidSel = (v) => (ObjectId.isValid(String(v)) ? new ObjectId(String(v)) : null);

const oid = (v) => (ObjectId.isValid(String(v)) ? new ObjectId(String(v)) : null);
/** Normaliza una lista de ids (CSV o array) a ObjectId únicos. */
export function idsValidos(lista) {
    const arr = Array.isArray(lista) ? lista : String(lista || '').split(',');
    const vistos = new Set();
    const out = [];
    for (const x of arr) {
        const o = oid(String(x).trim());
        if (o && !vistos.has(String(o))) { vistos.add(String(o)); out.push(o); }
    }
    return out;
}

const limpiar = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Avisos de lo que `limpiar` RECORTA (encargo 15, P-11: el nombre y la nota se cortaban a 120 y 2.000 letras sin
 * decirlo). Solo lo que se pasó; la respuesta añade `avisos` cuando hay alguno.
 */
function avisosDeRecorte({ nombre, descripcion } = {}) {
    const avisos = [];
    const largo = (x) => String(x || '').replace(/\s+/g, ' ').trim().length;
    if (nombre != null && largo(nombre) > 120) avisos.push(`el nombre se ha recortado a 120 caracteres (tenía ${largo(nombre)})`);
    if (descripcion != null && largo(descripcion) > 2000) avisos.push(`la nota se ha recortado a 2.000 caracteres (tenía ${largo(descripcion)})`);
    return avisos.length ? { avisos } : {};
}

/** Todas las selecciones con su nº de documentos (para la página «Selecciones»). Las EFÍMERAS (respaldo de un
 *  enlace compartido de una búsqueda/selección ad-hoc) NO se listan: no son colecciones curadas del usuario. */
export async function listarSelecciones(db, { creadaPor = null, conDocs = false } = {}) {
    const filas = await db.collection('selecciones').aggregate([
        { $match: { efimera: { $ne: true }, ...filtroDueno(creadaPor) } },
        // `conDocs`: también la lista de miembros (para descontar a un invitado los que no puede ver; no sale en la respuesta).
        { $project: { nombre: 1, descripcion: 1, fecha_creacion: 1, fecha_actualizacion: 1, portada: 1, creada_por: 1, n: { $size: { $ifNull: ['$docs', []] } }, ...(conDocs ? { docs: 1 } : {}) } },
        { $sort: { fecha_actualizacion: -1 } },
    ]).toArray();
    return filas;
}

/**
 * Crea una selección. `docs` (opcional) = miembros iniciales — así nace ya poblada desde el catálogo.
 * `efimera:true` la marca como RESPALDO de un enlace compartido (no se muestra en la página «Selecciones»); con
 * `ttlMs` se le pone `exp` (fecha) para que un índice TTL la auto-purgue al caducar el enlace.
 */
export async function crearSeleccion(db, { nombre, descripcion, docs, efimera = false, ttlMs = 0, creadaPor = null } = {}) {
    const nom = limpiar(nombre, 120);
    if (!nom) return { ok: false, motivo: 'la selección necesita un nombre' };
    const ahora = new Date();
    const sel = {
        nombre: nom,
        descripcion: limpiar(descripcion, 2000),
        docs: idsValidos(docs),
        // Dueño: la cuenta de la SESIÓN que la pide (api-panel la pasa); sin ella —un script, la ingesta— es del
        // administrador. Nunca sale del cuerpo de la petición.
        creada_por: creadaPor || cuentaAdministrador(),
        fecha_creacion: ahora,
        fecha_actualizacion: ahora,
    };
    if (efimera) sel.efimera = true;
    if (efimera && Number.isFinite(ttlMs) && ttlMs > 0) sel.exp = new Date(Date.now() + ttlMs); // TTL: auto-purga
    const r = await db.collection('selecciones').insertOne(sel);
    return { ok: true, _id: String(r.insertedId), nombre: sel.nombre, n: sel.docs.length, creada_por: sel.creada_por, ...avisosDeRecorte({ nombre, descripcion }) };
}

/** Renombra / re-describe una selección (los miembros se tocan con anadirDocs/quitarDocs). */
export async function editarSeleccion(db, id, { nombre, descripcion } = {}, { creadaPor = null } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const set = { fecha_actualizacion: new Date() };
    if (nombre !== undefined) {
        const nom = limpiar(nombre, 120);
        if (!nom) return { ok: false, motivo: 'el nombre no puede quedar vacío' };
        set.nombre = nom;
    }
    if (descripcion !== undefined) set.descripcion = limpiar(descripcion, 2000);
    const r = await db.collection('selecciones').updateOne({ _id, ...filtroDueno(creadaPor) }, { $set: set });
    if (!r.matchedCount) return { ok: false, motivo: 'selección no encontrada' };
    return { ok: true, ...avisosDeRecorte({ nombre, descripcion }) };
}

/** Borra la selección. NO toca los documentos: una selección es solo una vista, nunca contiene los libros. */
export async function borrarSeleccion(db, id, { creadaPor = null } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const r = await db.collection('selecciones').deleteOne({ _id, ...filtroDueno(creadaPor) });
    if (!r.deletedCount) return { ok: false, motivo: 'selección no encontrada' };
    // Se llevan por delante también sus fichas de lectura (el «comentario» de la selección ya no aplica); sus imágenes,
    // a la Papelera. Se dice cuántas, y cuántas eran de otra cuenta (P-5).
    const f = await retirarFichasDe(db, 'seleccion', [_id], { cuenta: creadaPor }).catch(() => ({ borradas: 0, ajenas: 0 }));
    return { ok: true, fichas_borradas: f.borradas, ...(f.ajenas ? { fichas_ajenas: f.ajenas } : {}) };
}

/**
 * Borra VARIAS selecciones. Como `borrarSeleccion`: los documentos NO se tocan (quedan en la base y en el disco;
 * solo dejan de estar en esas selecciones). Devuelve cuántas se borraron.
 */
export async function borrarSelecciones(db, ids) {
    const lista = (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);
    if (!lista.length) return { ok: false, motivo: 'no se recibió ninguna selección' };
    const r = await db.collection('selecciones').deleteMany({ _id: { $in: lista } });
    const f = await retirarFichasDe(db, 'seleccion', lista).catch(() => ({ borradas: 0 }));
    return { ok: true, borradas: r.deletedCount, fichas_borradas: f.borradas };
}

/**
 * FUSIONA varias selecciones en una: la primera recibe los documentos de todas (sin duplicados) y, si se da,
 * el nombre nuevo; las demás se borran. Sus comentarios (fichas de lectura) pasan a la que queda. Los documentos
 * no se tocan.
 */
export async function fusionarSelecciones(db, ids, { nombre = null } = {}) {
    const lista = (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);
    if (lista.length < 2) return { ok: false, motivo: 'elige al menos dos selecciones' };
    const sels = await db.collection('selecciones').find({ _id: { $in: lista } }).toArray();
    // Todas las pedidas, o ninguna (encargo 22, W-8): antes, si faltaba la primera, se quedaba con otra cualquiera.
    const pedidas = [...new Set(lista.map(String))];
    const faltan = pedidas.filter((id) => !sels.some((s) => String(s._id) === id));
    if (faltan.length) return { ok: false, motivo: `no se encontró ${faltan.length === 1 ? 'una de las selecciones' : faltan.length + ' de las selecciones'}`, faltan };
    if (sels.length < 2) return { ok: false, motivo: 'elige al menos dos selecciones' };
    // Todas de la MISMA cuenta (W-8): fusionar borra las demás, y no se borra lo de otra persona. Sin dueño = del admin.
    const admin = cuentaAdministrador();
    const duenos = [...new Set(sels.map((s) => s.creada_por || admin))];
    if (duenos.length > 1) return { ok: false, codigo: 409, motivo: 'las selecciones son de cuentas distintas: no se fusionan', cuentas: duenos };
    const destino = sels.find((s) => String(s._id) === String(lista[0]));
    const otras = sels.filter((s) => s !== destino);
    const vistos = new Set();
    const docs = [];
    for (const s of [destino, ...otras]) for (const d of (s.docs || [])) if (!vistos.has(String(d))) { vistos.add(String(d)); docs.push(d); }
    const set = { docs, fecha_actualizacion: new Date() };
    const nom = limpiar(nombre, 120);
    if (nom) set.nombre = nom;
    await db.collection('selecciones').updateOne({ _id: destino._id }, { $set: set });
    const idsOtras = otras.map((s) => s._id);
    await db.collection('fichas_lectura').updateMany({ ambito: 'seleccion', ref: { $in: idsOtras } }, { $set: { ref: destino._id } }).catch(() => {});
    await db.collection('selecciones').deleteMany({ _id: { $in: idsOtras } });
    return { ok: true, _id: String(destino._id), nombre: nom || destino.nombre, n: docs.length, fusionadas: idsOtras.length, ...avisosDeRecorte({ nombre }) };
}

/** AÑADE documentos ($addToSet: nunca duplica, así que «añadir otra vez» es inofensivo). */
export async function anadirDocs(db, id, ids, { creadaPor = null } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const nuevos = idsValidos(ids);
    if (!nuevos.length) return { ok: false, motivo: 'no se recibió ningún documento' };
    const r = await db.collection('selecciones').findOneAndUpdate(
        { _id, ...filtroDueno(creadaPor) },
        { $addToSet: { docs: { $each: nuevos } }, $set: { fecha_actualizacion: new Date() } },
        { returnDocument: 'before' },
    );
    const sel = r?.value ?? r;
    if (!sel) return { ok: false, motivo: 'selección no encontrada' };
    // `anadidos` = los que NO estaban (P-8; antes contaba los enviados). Se mira la selección de ANTES del cambio.
    const yaEstaban = new Set((sel.docs || []).map(String));
    const anadidos = new Set(nuevos.map(String).filter((x) => !yaEstaban.has(x))).size;
    return { ok: true, nombre: sel.nombre, n: (sel.docs || []).length + anadidos, anadidos };
}

/** QUITA documentos de la selección (los libros no se tocan). */
export async function quitarDocs(db, id, ids, { creadaPor = null } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const fuera = idsValidos(ids);
    if (!fuera.length) return { ok: false, motivo: 'no se recibió ningún documento' };
    const r = await db.collection('selecciones').findOneAndUpdate(
        { _id, ...filtroDueno(creadaPor) }, { $pull: { docs: { $in: fuera } }, $set: { fecha_actualizacion: new Date() } }, { returnDocument: 'after' },
    );
    const sel = r?.value ?? r;
    if (!sel) return { ok: false, motivo: 'selección no encontrada' };
    return { ok: true, n: (sel.docs || []).length };
}

/**
 * REEMPLAZA por completo los miembros de la selección por `ids`. Pensado para «rehacer» una selección desde
 * el catálogo sin tener que vaciarla a mano. Devuelve también cuántos había ANTES, para poder decir con
 * claridad qué se ha sustituido (no es lo mismo reemplazar 3 que 300).
 */
export async function reemplazarDocs(db, id, ids, { creadaPor = null } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const nuevos = idsValidos(ids);
    if (!nuevos.length) return { ok: false, motivo: 'no se recibió ningún documento (para vaciarla, bórrala)' };
    const antes = await db.collection('selecciones').findOne({ _id, ...filtroDueno(creadaPor) }, { projection: { docs: 1, nombre: 1 } });
    if (!antes) return { ok: false, motivo: 'selección no encontrada' };
    await db.collection('selecciones').updateOne({ _id, ...filtroDueno(creadaPor) }, { $set: { docs: nuevos, fecha_actualizacion: new Date() } });
    return { ok: true, nombre: antes.nombre, n: nuevos.length, nAntes: (antes.docs || []).length };
}

/** Una selección con sus datos (los documentos se piden al catálogo con ?seleccion=<id>, que ya pagina). */
export async function fichaSeleccion(db, id) {
    const _id = oid(id);
    if (!_id) return null;
    const sel = await db.collection('selecciones').findOne({ _id });
    if (!sel) return null;
    return { ...sel, n: (sel.docs || []).length };
}

/** Ids de los documentos de una selección (los usa el filtro del catálogo). [] si no existe. */
export async function docsDeSeleccion(db, id) {
    const _id = oid(id);
    if (!_id) return [];
    const sel = await db.collection('selecciones').findOne({ _id }, { projection: { docs: 1 } });
    return sel?.docs || [];
}

/** ¿En qué selecciones está este documento? (consulta inversa, la resuelve el índice sobre `docs`). */
/**
 * Selecciones que contienen ALGUNO de estos documentos, con cuántos de ellos hay en cada una (`enEsta`). Para
 * «Quitar de selección»: solo tiene sentido ofrecer las listas en las que están.
 */
export async function seleccionesDeDocs(db, ids, { creadaPor = null } = {}) {
    const lista = idsValidos(ids);
    if (!lista.length) return [];
    return db.collection('selecciones').aggregate([
        { $match: { docs: { $in: lista }, ...filtroDueno(creadaPor) } },
        { $project: { nombre: 1, creada_por: 1, n: { $size: { $ifNull: ['$docs', []] } }, enEsta: { $size: { $setIntersection: ['$docs', lista] } } } },
        { $sort: { nombre: 1 } },
    ]).toArray();
}

export async function seleccionesDeDoc(db, docId, { creadaPor = null } = {}) {
    const _id = oid(docId);
    if (!_id) return [];
    return db.collection('selecciones')
        .find({ docs: _id, ...filtroDueno(creadaPor) }, { projection: { nombre: 1, creada_por: 1 } })
        .sort({ nombre: 1 })
        .toArray();
}
