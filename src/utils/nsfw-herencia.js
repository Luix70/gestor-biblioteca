/**
 * ENTRAR EN UN CONJUNTO MARCADO «ADULTOS» MARCA AL QUE ENTRA (2-ene, encargo 31 de BiblioLud, AF-3 paso 1).
 *
 * Por qué: el propietario ha decidido que, para un invitado, mande la marca de CADA documento («si la obra está
 * marcada y el tomo no, se podrá ver ese tomo»). Hasta ahora el filtro ocultaba también por la marca de la obra o la
 * colección, y eso tapaba los caminos que meten un documento en un conjunto marcado SIN marcarlo (agrupar, fundir,
 * tareas del Conformador que le encuentran la serie, re-enriquecer, referencias colgantes…). Con la regla nueva
 * serían una fuga continua. Así que, ANTES de cambiar el filtro, todo camino que meta un documento en una obra o una
 * colección marcada le pone `nsfw: true`, por esta única puerta.
 *
 * Solo al ENTRAR: si el documento ya estaba en ese conjunto (una tarea que vuelve a escribir la misma colección, un
 * re-enriquecido que pone el mismo nombre), no se toca — el propietario puede haberlo desmarcado a mano, y eso manda.
 * Salir de un conjunto no quita nada (la marca del documento es suya).
 *
 * La ingesta de un documento NUEVO hace lo mismo en `motor-catalogo.js` (NSFW HEREDADO, antes de insertar).
 */
import { ObjectId } from 'mongodb';

const aOid = (v) => {
    if (v instanceof ObjectId) return v;
    if (v && typeof v === 'object' && v._id) return aOid(v._id);
    return typeof v === 'string' && ObjectId.isValid(v) ? new ObjectId(v) : null;
};
const mismo = (a, b) => !!a && !!b && String(aOid(a) || a) === String(aOid(b) || b);

/** ¿Está marcada para adultos la obra o la colección dada? (cualquiera de las dos basta) */
export async function conjuntoMarcado(db, { coleccion = null, obra = null } = {}) {
    const consultas = [];
    const col = aOid(coleccion), ob = aOid(obra);
    if (col) consultas.push(db.collection('colecciones').countDocuments({ _id: col, nsfw: true }, { limit: 1 }));
    if (ob) consultas.push(db.collection('obras').countDocuments({ _id: ob, nsfw: true }, { limit: 1 }));
    if (!consultas.length) return false;
    return (await Promise.all(consultas)).some((n) => n > 0);
}

/**
 * Antes de guardar un `set` sobre un documento: si ese `set` lo mete en una obra o colección MARCADA en la que no
 * estaba, le añade `nsfw: true` (y devuelve el mismo objeto). Lee el documento AHORA (su obra, su colección y su
 * marca), así que no depende de lo que haya proyectado quien llama. Nunca lanza: ante un fallo de lectura, marca
 * (ante la duda, oculto) solo si el conjunto de destino está marcado; si no se puede saber ni eso, lo deja.
 *   · `docOId`: el _id del documento (o el doc, de él se toma el _id).
 *   · Un `set.nsfw` ya puesto por quien llama (una edición a mano) manda: no se toca.
 */
export async function nsfwAlEntrar(db, docOId, set) {
    if (!set || set.nsfw !== undefined) return set;
    const entraCol = set.coleccion ? aOid(set.coleccion) : null;
    const entraObra = set.obra ? aOid(set.obra) : null;
    if (!entraCol && !entraObra) return set;
    const _id = aOid(docOId);
    let actual = null;
    try {
        actual = _id ? await db.collection('biblioteca').findOne({ _id }, { projection: { nsfw: 1, obra: 1, coleccion: 1 } }) : null;
    } catch { actual = null; }
    if (actual?.nsfw === true) return set;
    // Solo cuenta el conjunto al que ENTRA (no aquel en el que ya estaba).
    const colNueva = entraCol && !mismo(entraCol, actual?.coleccion) ? entraCol : null;
    const obraNueva = entraObra && !mismo(entraObra, actual?.obra) ? entraObra : null;
    if (!colNueva && !obraNueva) return set;
    try {
        if (await conjuntoMarcado(db, { coleccion: colNueva, obra: obraNueva })) set.nsfw = true;
    } catch { /* no se sabe si el conjunto está marcado: se deja (lo verá el ensayo de AF-3) */ }
    return set;
}

/**
 * Para los caminos que meten VARIOS documentos de una vez en un conjunto (fundir colecciones u obras): si el
 * conjunto de destino está marcado, marca a los que ENTRAN (los ids dados: quien llama pasa solo los que venían de
 * fuera) que no lo estén. Devuelve cuántos marcó. Nunca lanza.
 */
export async function marcarEntrantesEnConjunto(db, ids, { coleccion = null, obra = null } = {}) {
    try {
        const oids = (ids || []).map(aOid).filter(Boolean);
        if (!oids.length || !(await conjuntoMarcado(db, { coleccion, obra }))) return 0;
        const r = await db.collection('biblioteca').updateMany(
            { _id: { $in: oids }, nsfw: { $ne: true } },
            { $set: { nsfw: true, fecha_actualizacion: new Date() } },
        );
        return r.modifiedCount || 0;
    } catch (e) {
        console.warn(`⚠ nsfw: no se pudo marcar a los que entran en un conjunto marcado (${e.message})`);
        return 0;
    }
}
