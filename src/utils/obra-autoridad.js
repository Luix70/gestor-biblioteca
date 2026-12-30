import { buscarMetadatosExternos } from './proveedor-metadatos.js';
import { variantesISBN } from './identificadores.js';
import { refrescarNombreEnMiembros } from './editar-grupos.js';

/**
 * Resuelve el TÍTULO (y la descripción) de una obra multivolumen consultando las autoridades por su
 * `isbn_obra` (el ISBN del set). Es la fuente fiable del título de la obra — mejor que el nombre de la
 * carpeta o del fichero del tomo. Reutilizado por: la ingesta (al CREAR la obra), el Conformador
 * (completar-obra-por-isbn) y el panel (botón "re-consultar").
 *
 * @param force          true = re-consulta aunque la obra ya estuviera resuelta (botón del panel).
 * @param soloPropuesta  true = no escribe nada: devuelve lo que pondría (`propuesta`) para enseñarlo antes (Q-12).
 * @returns { ok, titulo?, descripcion?, motivo?, tomos_actualizados?, propuesta? }
 *
 * Al aplicar (encargo 16 de BiblioLud, Q-12): la descripción que se sustituye se guarda en `descripciones_anteriores`
 * (las 5 últimas; antes se perdía), y el título nuevo se copia también en los tomos (`obra_titulo`, que usan la
 * búsqueda, el orden y el MARC 490) — antes se quedaban con el viejo, y luego ni editando la obra se arreglaba,
 * porque el suyo ya no era ni el anterior ni el nuevo.
 */
export async function resolverObraPorIsbn(db, obraId, { force = false, soloPropuesta = false } = {}) {
    const col = db.collection('obras');
    const obra = await col.findOne({ _id: obraId });
    if (!obra) return { ok: false, motivo: 'obra no encontrada' };
    if (!obra.isbn_obra) return { ok: false, motivo: 'la obra no tiene isbn_obra' };
    if (obra.resuelta_isbn && !force) return { ok: false, motivo: 'ya resuelta' };

    let datos;
    try {
        datos = await buscarMetadatosExternos(obra.titulo || '', '', null, {
            incluirSinopsis: true, incluirCdu: false, isbnsArchivo: variantesISBN(obra.isbn_obra),
        });
    } catch (e) { return { ok: false, motivo: `autoridad no disponible (${e.message})` }; }

    const set = {};
    if (datos.titulo)   set.titulo = datos.titulo;       // el isbn_obra manda sobre el nombre de carpeta/fichero
    if (datos.sinopsis) set.descripcion = datos.sinopsis;
    if (!set.titulo && !set.descripcion) return { ok: false, motivo: 'la autoridad no devolvió datos para ese ISBN' };

    if (soloPropuesta) {
        const tomos = set.titulo && set.titulo !== obra.titulo ? await db.collection('biblioteca').countDocuments({ obra: obraId }) : 0;
        return {
            ok: true, solo_propuesta: true,
            propuesta: { titulo: set.titulo || null, descripcion: set.descripcion || null },
            actual: { titulo: obra.titulo || null, descripcion: obra.descripcion || null },
            ...(tomos ? { tomos } : {}),
        };
    }

    set.resuelta_isbn = true;
    set.fecha_actualizacion = new Date();
    // El título que se pierde se guarda en `titulos_alt`: los tomos que lleguen después sin isbn_obra (otra
    // tirada sin la ficha CIP del set) traen ese nombre viejo y resolverObra los encuentra por él.
    const update = { $set: set };
    if (set.titulo && obra.titulo && set.titulo !== obra.titulo) update.$addToSet = { titulos_alt: obra.titulo };
    // La descripción que se sustituye no se pierde (Q-12).
    if (set.descripcion && obra.descripcion && set.descripcion !== obra.descripcion) {
        update.$push = { descripciones_anteriores: { $each: [{ texto: obra.descripcion, fecha: new Date(), motivo: 'reconsulta por isbn_obra' }], $slice: -5 } };
    }
    await col.updateOne({ _id: obraId }, update);
    // El título nuevo en la copia de cada tomo (búsqueda, orden, MARC 490): las copias que eran el anterior (en
    // cualquier grafía) o faltaban.
    let tomosActualizados = 0;
    if (set.titulo && set.titulo !== obra.titulo) {
        tomosActualizados = await refrescarNombreEnMiembros(db, { ref: 'obra', campo: 'obra_titulo', id: obraId, anterior: obra.titulo, nuevo: set.titulo }).catch(() => 0);
    }
    return {
        ok: true, titulo: set.titulo || obra.titulo, descripcion: set.descripcion || obra.descripcion || null,
        ...(tomosActualizados ? { tomos_actualizados: tomosActualizados } : {}),
    };
}
