/**
 * FICHAS DE LECTURA — registros de lectura PERSONALES, enlazados a un documento, una obra o
 * una colección. Una misma entidad puede tener VARIAS (relecturas, varios lectores). Viven en su propia
 * colección `fichas_lectura` (no en `biblioteca`) para no ensuciar el pipeline ni el $jsonSchema: son datos
 * del propietario, no de catalogación.
 *
 * Identidad del enlace: (`ambito`, `ref`) — `ambito` ∈ {documento, obra, coleccion}, `ref` = _id de la
 * entidad en su colección. Índice `idx_ambito_ref` (scripts/setup-mongo.js).
 *
 * DUEÑO (29-dic, petición de BiblioLud): cada ficha guarda en `creada_por` la cuenta que la creó, tomada SIEMPRE
 * de la sesión (nunca del cuerpo de la petición) e inmutable al editar. El administrador ve y toca todas; un
 * invitado solo las suyas (filtradas en la propia consulta a Mongo). Las respuestas añaden `mia` (booleano):
 * ¿la ficha es de quien pregunta? Las fichas anteriores a este campo se asignan a la cuenta del administrador
 * con `scripts/asignar-fichas-lectura.js`.
 *
 * El texto rico (`notas_html`) se SANEA siempre al guardar (defensa en profundidad; ver utils/sanear-html.js):
 * se almacena y se re-inyecta en la página, así que un `<script>` guardado sería un XSS persistente.
 */
import { ObjectId } from 'mongodb';
import { sanearHtml } from './sanear-html.js';

// Colección Mongo de la entidad enlazada, por ámbito. Sirve además para VALIDAR que la entidad existe.
// `seleccion` reutiliza toda esta maquinaria para el COMENTARIO de una selección personal: es, literalmente,
// «una ficha de lectura de la colección» (texto rico, saneado, con imágenes) sin inventar un modelo nuevo.
export const COL_POR_AMBITO = { documento: 'biblioteca', obra: 'obras', coleccion: 'colecciones', seleccion: 'selecciones' };
const ESTADOS = new Set(['por_leer', 'leyendo', 'leido', 'abandonado']);

// 'YYYY-MM-DD' (o ISO) → Date; vacío/ inválido → null.
function parseFecha(v) {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Convierte el `body` de entrada en {$set, $unset} aplicando solo los campos PRESENTES (para no pisar los que
 * no se envían) y validándolos. Un campo de fecha presente pero vacío → $unset (permite «borrar» una fecha).
 */
export function camposFicha(body = {}) {
    const set = {}, unset = {};
    if ('titulo_ficha' in body) set.titulo_ficha = String(body.titulo_ficha || '').slice(0, 200).trim();
    if ('lector' in body) set.lector = String(body.lector || '').slice(0, 120).trim();
    if ('estado' in body && ESTADOS.has(body.estado)) set.estado = body.estado;
    if ('valoracion' in body) {
        const v = Math.round(Number(body.valoracion));
        set.valoracion = v >= 0 && v <= 5 ? v : 0;
    }
    if ('fecha_inicio' in body) { const f = parseFecha(body.fecha_inicio); if (f) set.fecha_inicio = f; else unset.fecha_inicio = ''; }
    if ('fecha_fin' in body) { const f = parseFecha(body.fecha_fin); if (f) set.fecha_fin = f; else unset.fecha_fin = ''; }
    if ('notas_html' in body) set.notas_html = sanearHtml(String(body.notas_html || ''));
    return { set, unset };
}

/** ¿Existe la entidad (documento/obra/colección) a la que se quiere enlazar la ficha? */
export async function entidadExiste(db, ambito, ref) {
    const col = COL_POR_AMBITO[ambito];
    if (!col || !ObjectId.isValid(ref)) return false;
    const e = await db.collection(col).findOne({ _id: new ObjectId(ref) }, { projection: { _id: 1 } });
    return !!e;
}

// Filtro de DUEÑO: sin `creadaPor` (administrador) no restringe nada; con él, solo las fichas de esa cuenta.
function filtroDueno(creadaPor) {
    return creadaPor ? { creada_por: creadaPor } : {};
}

/** Añade `mia` (¿la ficha es de `usuario`?) sin tocar el resto de campos de la respuesta. */
export function conMia(ficha, usuario) {
    if (!ficha) return ficha;
    return { ...ficha, mia: !!usuario && ficha.creada_por === usuario };
}

/** Una ficha por _id (o null). */
export async function obtenerFicha(db, id) {
    if (!ObjectId.isValid(id)) return null;
    return db.collection('fichas_lectura').findOne({ _id: new ObjectId(id) });
}

/** Cuántas fichas tiene una cuenta (para el tope de los invitados). */
export async function contarFichasDe(db, creadaPor) {
    return db.collection('fichas_lectura').countDocuments({ creada_por: creadaPor });
}

/**
 * Fichas de una entidad, más nuevas primero (por fecha de actualización). `opciones.creadaPor` = solo las de esa
 * cuenta (lo que ve un invitado); sin él, todas (administrador).
 */
export async function listarFichas(db, ambito, ref, { creadaPor = null } = {}) {
    if (!COL_POR_AMBITO[ambito] || !ObjectId.isValid(ref)) return [];
    return db.collection('fichas_lectura')
        .find({ ambito, ref: new ObjectId(ref), ...filtroDueno(creadaPor) })
        .sort({ fecha_actualizacion: -1 })
        .toArray();
}

/**
 * Crea una ficha (borrador) enlazada a una entidad ya validada. Devuelve el doc insertado. `opciones.creadaPor` =
 * la cuenta de la SESIÓN; un `creada_por` que viniera en el cuerpo se ignora (`camposFicha` no lo admite).
 */
export async function crearFicha(db, { ambito, ref, ...resto }, { creadaPor = null } = {}) {
    const { set } = camposFicha(resto);
    const ahora = new Date();
    const ficha = {
        ambito,
        ref: new ObjectId(ref),
        titulo_ficha: set.titulo_ficha || '',
        lector: set.lector || '',
        estado: set.estado || 'por_leer',
        valoracion: set.valoracion ?? 0,
        notas_html: set.notas_html || '',
        ...(set.fecha_inicio ? { fecha_inicio: set.fecha_inicio } : {}),
        ...(set.fecha_fin ? { fecha_fin: set.fecha_fin } : {}),
        ...(creadaPor ? { creada_por: creadaPor } : {}),
        fecha_creacion: ahora,
        fecha_actualizacion: ahora,
    };
    const r = await db.collection('fichas_lectura').insertOne(ficha);
    return { ...ficha, _id: r.insertedId };
}

/**
 * Actualiza los campos presentes de una ficha. Devuelve la ficha resultante o null si no existe (o, con
 * `opciones.creadaPor`, si no es de esa cuenta: el filtro va en la propia escritura, sin ventana entre comprobar
 * y escribir). `creada_por` NUNCA se cambia: `camposFicha` no lo admite.
 */
export async function actualizarFicha(db, id, body, { creadaPor = null } = {}) {
    if (!ObjectId.isValid(id)) return null;
    const { set, unset } = camposFicha(body);
    set.fecha_actualizacion = new Date();
    const upd = { $set: set };
    if (Object.keys(unset).length) upd.$unset = unset;
    const r = await db.collection('fichas_lectura').findOneAndUpdate(
        { _id: new ObjectId(id), ...filtroDueno(creadaPor) }, upd, { returnDocument: 'after' });
    // Driver v6 devuelve el DOCUMENTO directamente (o null); v4/5 lo envolvían en {value}. `r?.value ?? r`
    // cubre ambos SIN petar cuando no se encuentra (r === null → devuelve null).
    return r?.value ?? r ?? null;
}

/**
 * Borra TODAS las fichas de lectura de unas entidades (al borrar una selección) y manda las imágenes de cada una
 * (`.fichas-lectura/<id>/`) a la Papelera, como al borrar una sola (encargo 15 de BiblioLud, P-5; antes se quedaban
 * sueltas). Devuelve cuántas se borraron y cuántas eran de OTRA cuenta que `cuenta` (para decirlo).
 */
export async function retirarFichasDe(db, ambito, refs, { cuenta = null } = {}) {
    const lista = (Array.isArray(refs) ? refs : [refs]).filter(Boolean);
    if (!lista.length) return { borradas: 0, ajenas: 0 };
    const col = db.collection('fichas_lectura');
    const fichas = await col.find({ ambito, ref: { $in: lista } }, { projection: { _id: 1, creada_por: 1 } }).toArray().catch(() => []);
    if (!fichas.length) return { borradas: 0, ajenas: 0 };
    await col.deleteMany({ _id: { $in: fichas.map((f) => f._id) } });
    const [{ default: path }, { DIR_CDU }, { reciclarCarpeta }, { stat }] = await Promise.all([
        import('node:path'), import('../mantenimiento/util-mantenimiento.js'), import('./papelera.js'), import('node:fs/promises'),
    ]);
    for (const f of fichas) {
        const dir = path.join(DIR_CDU, '.fichas-lectura', String(f._id));
        if (await stat(dir).then((s) => s.isDirectory(), () => false)) await reciclarCarpeta(dir, `ficha-lectura-borrada-${f._id}`).catch(() => null);
    }
    const ajenas = cuenta ? fichas.filter((f) => f.creada_por && f.creada_por !== cuenta).length : 0;
    return { borradas: fichas.length, ajenas };
}

/** Borra una ficha (con `opciones.creadaPor`, solo si es de esa cuenta). Devuelve la borrada (para reciclar sus imágenes) o null. */
export async function borrarFicha(db, id, { creadaPor = null } = {}) {
    if (!ObjectId.isValid(id)) return null;
    const r = await db.collection('fichas_lectura').findOneAndDelete({ _id: new ObjectId(id), ...filtroDueno(creadaPor) });
    return r?.value ?? r ?? null; // v6 → documento (o null); v4/5 → {value}
}

/*
 * ─── FICHAS DE UN DOCUMENTO ELIMINADO (encargo 18 de BiblioLud, S-1 — decisión del propietario: se conservan) ─────
 * Son trabajo de su autor y no se borran con el documento. Al eliminarlo (sin que vuelva con su mismo _id, como al
 * reprocesar), sus fichas guardan `documento_eliminado: true`, el título que tenía (`documento_titulo`) y la fecha
 * (`documento_eliminado_fecha`). Al LEERLAS se mira además si el documento existe: así lo dicen también las fichas de
 * documentos eliminados antes de este cambio, y si el documento vuelve con su id (restaurado), deja de decirse.
 */

/** Marca las fichas de lectura de `doc` (que se va a eliminar). Nunca lanza: borrar el documento no debe fallar por ellas. */
export async function marcarFichasDeDocumentoEliminado(db, doc) {
    if (!doc?._id) return 0;
    const set = { documento_eliminado: true, documento_eliminado_fecha: new Date() };
    if (doc.titulo) set.documento_titulo = String(doc.titulo).slice(0, 500);
    const r = await db.collection('fichas_lectura').updateMany({ ambito: 'documento', ref: doc._id }, { $set: set }).catch(() => null);
    return r?.modifiedCount || 0;
}

/**
 * Las fichas, con el estado de su documento: `documento_eliminado` (true si ya no existe; las demás no lo llevan) y,
 * si existe, sin restos de una marca anterior. Un documento FUNDIDO en otro (redirección) no está eliminado: lleva
 * `documento_redirigido_a` con el _id del que lo absorbió. Una consulta por cada colección, para toda la lista.
 */
export async function conEstadoDocumento(db, fichas) {
    const lista = Array.isArray(fichas) ? fichas : [];
    const refs = [...new Set(lista.filter((f) => f?.ambito === 'documento' && f.ref).map((f) => String(f.ref)))]
        .filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    if (!refs.length) return lista;
    const [vivos, redirs] = await Promise.all([
        db.collection('biblioteca').find({ _id: { $in: refs } }, { projection: { _id: 1 } }).toArray(),
        db.collection('redirecciones').find({ _id: { $in: refs } }, { projection: { a: 1 } }).toArray().catch(() => []),
    ]);
    const existe = new Set(vivos.map((d) => String(d._id)));
    const redirigido = new Map(redirs.map((r) => [String(r._id), r.a ? String(r.a) : null]));
    return lista.map((f) => {
        if (f?.ambito !== 'documento' || !f.ref) return f;
        const id = String(f.ref);
        const { documento_eliminado: _e, documento_eliminado_fecha: _f, documento_titulo: _t, ...resto } = f;
        if (existe.has(id)) return resto;
        if (redirigido.get(id)) return { ...resto, documento_redirigido_a: redirigido.get(id) };
        return { ...f, documento_eliminado: true };
    });
}
