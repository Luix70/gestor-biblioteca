/**
 * RETIRAR (archivar y borrar) una obra, una colección, un autor o una editorial — la ÚNICA puerta por la que estas
 * entidades salen de la base (encargos 15 y 16 de BiblioLud, P-3 y Q-1/Q-16).
 *
 * Antes cada acción las borraba con un `deleteOne` suelto: sin copia y sin mirar quién más las nombraba. Ahora:
 *   1. la ficha ENTERA se copia antes en su archivo (`obras_retiradas`, `colecciones_retiradas`, `autores_retirados`,
 *      `editoriales_retiradas`; clúster auxiliar, database.js) con `_id_original` y `retirada: {fecha, origen,
 *      motivo, fundida_en?}`. Si la copia falla, NO se borra;
 *   2. en obras y colecciones, lo que la nombra se MUEVE a la de destino (fusión) o se SUELTA (deshacer / quedarse
 *      vacía) — `moverReferenciasGrupo`: las fichas de lectura, `obras.coleccion` y las fichas archivadas al unir
 *      versiones (`biblioteca_fusionados.ficha`, que «Separar» restauraría apuntando a nada).
 * Mismo formato de archivo que scripts/reorganizar-colecciones.js y scripts/fusionar-grafias-editoriales.js.
 */
const ARCHIVO = { obra: 'obras_retiradas', coleccion: 'colecciones_retiradas', autor: 'autores_retirados', editorial: 'editoriales_retiradas' };
const ORIGEN = { obra: 'obras', coleccion: 'colecciones', autor: 'autores', editorial: 'editoriales' };

/**
 * Copia la entidad `ent` (el documento entero, ya leído) en su archivo. Idempotente por `_id_original`: si una pasada
 * se cortó entre la copia y el borrado, la siguiente no la duplica.
 * @returns {Promise<boolean>} true si la copia está guardada.
 */
export async function archivarEntidad(db, tipo, ent, { origen = 'panel', motivo = '', extra = {} } = {}) {
    if (!ARCHIVO[tipo] || !ent?._id) return false;
    const { _id, ...copia } = ent;
    try {
        await db.collection(ARCHIVO[tipo]).updateOne({ _id_original: _id }, {
            $setOnInsert: { ...copia, _id_original: _id, retirada: { fecha: new Date(), origen, motivo, ...extra } },
        }, { upsert: true });
        return true;
    } catch (e) {
        console.warn(`⚠️  ${tipo} «${ent.titulo || ent.nombre || _id}»: no se pudo archivar (${e.message}); se conserva.`);
        return false;
    }
}

/**
 * Archiva y borra una entidad por su id. Para autores y editoriales: quien llama ya ha comprobado que nadie la nombra.
 * @returns {Promise<boolean>} true si se retiró; false si no existía o no se pudo copiar (se queda como estaba).
 */
export async function retirarEntidad(db, tipo, id, opciones = {}) {
    if (!ARCHIVO[tipo] || !id) return false;
    const ent = await db.collection(ORIGEN[tipo]).findOne({ _id: id });
    if (!ent) return false;
    if (!(await archivarEntidad(db, tipo, ent, opciones))) return false;
    await db.collection(ORIGEN[tipo]).deleteOne({ _id: id });
    return true;
}

/**
 * Lo que NOMBRA a una obra o colección, fuera de sus miembros, pasa a `destino` (una fusión) o se suelta (null).
 *   · fichas de lectura (`ambito` obra|coleccion, `ref`): con destino se re-apuntan; sin él NO se borran (son de su
 *     autor): conservan su `ref` — el `_id_original` de la copia archivada — y llevan `huerfana` {nombre, fecha,
 *     motivo}, para poder devolverlas si se restaura;
 *   · `obras.coleccion` (solo colecciones): la serie a la que pertenece una obra;
 *   · `biblioteca_fusionados.ficha.{obra|coleccion}` y sus copias del nombre: con destino, el nuevo; sin él, fuera
 *     (con los campos de pertenencia, como al deshacer el grupo de una ficha viva).
 * Best-effort por partes: un fallo se avisa y no deja a medias lo demás.
 * @returns {{fichas:number, obras:number, archivadas:number}}
 */
export async function moverReferenciasGrupo(db, tipo, viejos = [], destino = null, { motivo = '' } = {}) {
    const ids = (Array.isArray(viejos) ? viejos : [viejos]).filter(Boolean);
    const cuenta = { fichas: 0, obras: 0, archivadas: 0 };
    if (!ids.length || !ORIGEN[tipo] || (tipo !== 'obra' && tipo !== 'coleccion')) return cuenta;
    const ahora = new Date();
    const esObra = tipo === 'obra';
    const nombreDe = (g) => (g ? (esObra ? g.titulo : g.nombre) : null);

    const intentar = async (que, fn) => {
        try { return await fn(); } catch (e) { console.warn(`⚠️  ${tipo}: no se pudieron mover ${que} (${e.message}).`); return null; }
    };

    // 1) Fichas de lectura.
    const rF = await intentar('las fichas de lectura', () => (destino
        ? db.collection('fichas_lectura').updateMany({ ambito: tipo, ref: { $in: ids } },
            { $set: { ref: destino._id, fecha_actualizacion: ahora }, $unset: { huerfana: '' } })
        : db.collection('fichas_lectura').updateMany({ ambito: tipo, ref: { $in: ids }, huerfana: { $exists: false } },
            { $set: { huerfana: { fecha: ahora, motivo: motivo || `${esObra ? 'la obra' : 'la colección'} se retiró` }, fecha_actualizacion: ahora } })));
    cuenta.fichas = rF?.modifiedCount || 0;

    // 2) Obras que pertenecen a la colección.
    if (!esObra) {
        const rO = await intentar('las obras de la colección', () => db.collection('obras').updateMany({ coleccion: { $in: ids } }, destino
            ? { $set: { coleccion: destino._id, fecha_actualizacion: ahora } }
            : { $unset: { coleccion: '' }, $set: { fecha_actualizacion: ahora } }));
        cuenta.obras = rO?.modifiedCount || 0;
    }

    // 3) Fichas archivadas al unir versiones.
    const campo = esObra ? 'ficha.obra' : 'ficha.coleccion';
    const upd = destino
        ? { $set: esObra ? { 'ficha.obra': destino._id, 'ficha.obra_titulo': nombreDe(destino) } : { 'ficha.coleccion': destino._id, 'ficha.coleccion_nombre': nombreDe(destino) } }
        : { $unset: esObra
            ? { 'ficha.obra': '', 'ficha.obra_titulo': '', 'ficha.volumen_numero': '', 'ficha.volumen_titulo': '', 'ficha.isbn_obra': '' }
            : { 'ficha.coleccion': '', 'ficha.coleccion_nombre': '', 'ficha.clave_numero': '', 'ficha.coleccion_numero': '', 'ficha.coleccion_numero_auto': '' } };
    const rA = await intentar('las fichas archivadas', () => db.collection('biblioteca_fusionados').updateMany({ [campo]: { $in: ids } }, upd));
    cuenta.archivadas = rA?.modifiedCount || 0;
    return cuenta;
}

/**
 * Retira una obra o colección que se ha quedado SIN MIEMBROS: copia, borra y mueve o suelta lo que la nombra.
 * @param {'obra'|'coleccion'} tipo
 * @param opciones.fundidaEn  la obra/colección de destino si es una FUSIÓN (sus referencias pasan a ella).
 * @returns {Promise<boolean>} true si se retiró (copiada + borrada); false si no existía, aún tiene miembros o no se
 *   pudo copiar (entonces se queda como estaba, con lo que la nombra intacto).
 */
export async function retirarGrupoVacio(db, tipo, id, { origen = 'panel', motivo = 'se quedó sin miembros', fundidaEn = null } = {}) {
    if (tipo !== 'obra' && tipo !== 'coleccion') return false;
    if (!id) return false;
    const campo = tipo === 'obra' ? 'obra' : 'coleccion';
    // Se vuelve a mirar justo antes: entre quien llama y aquí pudo entrar un miembro.
    if (await db.collection('biblioteca').countDocuments({ [campo]: id }, { limit: 1 })) return false;
    const extra = fundidaEn ? { fundida_en: fundidaEn._id } : {};
    if (!(await retirarEntidad(db, tipo, id, { origen, motivo, extra }))) return false;
    await moverReferenciasGrupo(db, tipo, [id], fundidaEn, { motivo });
    return true;
}
