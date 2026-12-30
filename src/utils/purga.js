import { ObjectId } from 'mongodb';
import { eliminarDocumento } from './reproceso.js';
import { retirarGrupoVacio } from './retirar-grupo.js';

/**
 * Purga una OBRA multivolumen mal catalogada para re-ingerirla limpia: elimina la obra y TODOS sus tomos de
 * `biblioteca`, y MUEVE sus carpetas CDU a la Papelera (política "nunca borrar"). Reutilizable desde el script
 * `scripts/purgar-multipart.js` y desde el panel (POST /api/obras/purgar).
 *
 * Encargo 16 de BiblioLud (Q-15):
 *   · se identifica por `id` (lo seguro) o por `clave` (isbn_obra o título); con una clave que casa con VARIAS obras
 *     se niega y las lista (antes se quedaba con la primera: con dos iguales, borraba la otra);
 *   · cada tomo sale por `reproceso·eliminarDocumento` — su carpeta ENTERA a la Papelera con manifiesto y, solo si la
 *     Papelera la admitió, se borra la ficha; si alguna no entra, se para y lo dice (antes reciclaba el primer nivel
 *     y hacía `fs.rm` del resto: lo que colgara de una subcarpeta se borraba sin pasar por la Papelera);
 *   · la obra se retira con copia en `obras_retiradas` (utils/retirar-grupo.js);
 *   · la contraseña la pide la ruta del panel (el script es del administrador).
 *
 * @param clave     isbn_obra o título de la obra (o, en `opciones.id`, su _id)
 * @param ejecutar  false = SIMULACIÓN (no toca nada); true = aplica
 * @returns { ok, simulacion, obra, tomos|eliminados, motivo?, obras? }
 */
export async function purgarObra(db, clave, { ejecutar = false, id = null } = {}) {
    const obras = db.collection('obras');
    const bib = db.collection('biblioteca');

    let obra = null;
    if (id) {
        if (!ObjectId.isValid(String(id))) return { ok: false, motivo: 'id de obra inválido' };
        obra = await obras.findOne({ _id: new ObjectId(String(id)) });
        if (!obra) return { ok: false, motivo: `No hay obra con id ${id}.` };
    } else {
        const candidatas = await obras.find({ $or: [{ isbn_obra: clave }, { titulo: clave }] }, { projection: { titulo: 1, isbn_obra: 1 } }).limit(20).toArray();
        if (!candidatas.length) return { ok: false, motivo: `No hay obra con isbn_obra/título "${clave}".` };
        if (candidatas.length > 1) {
            const conTomos = await Promise.all(candidatas.map(async (o) => ({
                _id: String(o._id), titulo: o.titulo, isbn_obra: o.isbn_obra || null, tomos: await bib.countDocuments({ obra: o._id }),
            })));
            return { ok: false, motivo: `"${clave}" casa con ${candidatas.length} obras: indica cuál por su id`, obras: conTomos };
        }
        obra = await obras.findOne({ _id: candidatas[0]._id });
    }

    const tomos = await bib.find({ obra: obra._id }).toArray();
    const detalle = tomos.map(t => ({ _id: String(t._id), vol: t.volumen_numero ?? null, isbn: t.isbn || null, titulo: t.titulo }));
    const cabecera = { _id: String(obra._id), titulo: obra.titulo, isbn_obra: obra.isbn_obra || null };

    if (!ejecutar) return { ok: true, simulacion: true, obra: cabecera, tomos: detalle };

    let eliminados = 0;
    for (const t of tomos) {
        const r = await eliminarDocumento(db, t);
        if (!r?.ok) {
            return {
                ok: false, simulacion: false, obra: cabecera, eliminados,
                motivo: `se paró en «${t.titulo}»: ${r?.motivo || 'la Papelera no admitió su carpeta'} (ese tomo y los siguientes siguen catalogados)`,
            };
        }
        eliminados++;
    }
    await retirarGrupoVacio(db, 'obra', obra._id, { origen: 'purgar-obra', motivo: 'purgada para re-ingerirla' });
    return { ok: true, simulacion: false, obra: cabecera, eliminados };
}
