/**
 * RETIRAR una obra o una colección que se ha quedado SIN MIEMBROS (encargo 15 de BiblioLud, P-3).
 *
 * Agrupar, sacar de un grupo o unir capítulos borraban la obra/colección vacía con su descripción, sus imágenes, su
 * ISSN o su ISBN de obra — sin Papelera y, al sacar, sin que nadie lo pidiera. Ahora la ficha ENTERA se copia antes en
 * `obras_retiradas` / `colecciones_retiradas` (clúster auxiliar, como los demás archivos: database.js) con
 * `_id_original` y `retirada: {fecha, origen, motivo}`, y solo entonces se borra. Mismo formato que
 * scripts/reorganizar-colecciones.js·retirarColeccion. Si la copia falla, no se borra.
 */
const ARCHIVO = { obra: 'obras_retiradas', coleccion: 'colecciones_retiradas' };
const ORIGEN = { obra: 'obras', coleccion: 'colecciones' };

/**
 * @param {'obra'|'coleccion'} tipo
 * @returns {Promise<boolean>} true si se retiró (copiada + borrada); false si no existía, aún tiene miembros o no se
 *   pudo copiar (entonces se queda como estaba).
 */
export async function retirarGrupoVacio(db, tipo, id, { origen = 'panel', motivo = 'se quedó sin miembros' } = {}) {
    if (!ARCHIVO[tipo] || !id) return false;
    const campo = tipo === 'obra' ? 'obra' : 'coleccion';
    // Se vuelve a mirar justo antes: entre quien llama y aquí pudo entrar un miembro.
    if (await db.collection('biblioteca').countDocuments({ [campo]: id }, { limit: 1 })) return false;
    const g = await db.collection(ORIGEN[tipo]).findOne({ _id: id });
    if (!g) return false;
    const { _id, ...copia } = g;
    try {
        // Por _id_original: si una pasada se cortó entre la copia y el borrado, la siguiente no duplica la copia.
        await db.collection(ARCHIVO[tipo]).updateOne({ _id_original: _id }, {
            $setOnInsert: { ...copia, _id_original: _id, retirada: { fecha: new Date(), origen, motivo } },
        }, { upsert: true });
    } catch (e) {
        console.warn(`⚠️  ${tipo} «${g.titulo || g.nombre || _id}» vacía: no se pudo archivar (${e.message}); se conserva.`);
        return false;
    }
    await db.collection(ORIGEN[tipo]).deleteOne({ _id });
    return true;
}
