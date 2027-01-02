/**
 * Gestión MANUAL de grupos (colecciones / obras) para la fase de revisión humana — sin pérdida de datos:
 * solo cambian VÍNCULOS en Mongo (coleccion/obra de los documentos) y se RETIRA el padre ABSTRACTO (que no
 * tiene ficheros propios) con copia en obras_/colecciones_retiradas y moviendo o soltando lo que lo nombra
 * (utils/retirar-grupo.js; encargo 16 de BiblioLud, Q-1/Q-16). Los documentos miembros y sus ficheros NO se tocan.
 *
 *   fusionar*  — mueve los miembros de varios grupos a uno destino y borra los vacíos. (Obras: los tomos
 *                absorbidos se mudan además a la carpeta de la obra destino, con su CDU — ver fusionarObras.)
 *   explotar*  — libera los miembros como documentos sueltos (quita el vínculo) y borra el grupo.
 *   eliminar*Vacia — borra un grupo solo si no le quedan miembros.
 */
import { ObjectId } from 'mongodb';
import { claveNumero } from './revistas.js';
import { registrarNumeroEnColeccion } from './colecciones.js';
import { registrarVolumenEnObra, reconstruirInventarioObra } from './obras.js';
import { retirarGrupoVacio } from './retirar-grupo.js';
import { recontarColeccionesSinFallar } from './recuentos-colecciones.js';
import { marcarEntrantesEnConjunto } from './nsfw-herencia.js';
import { indexarDoc } from './indice-busqueda.js';

const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);

// Campos de PERTENENCIA que se quitan a un miembro al deshacer su grupo (o al sacarlo). En colecciones también
// `coleccion_numero_auto` (Q-19: quedaba la marca de «número deducido» de un número que ya no existe).
const PERTENENCIA_OBRA = { obra: '', obra_titulo: '', volumen_numero: '', volumen_titulo: '', isbn_obra: '' };
const PERTENENCIA_COLECCION = { coleccion: '', coleccion_nombre: '', clave_numero: '', coleccion_numero: '', coleccion_numero_auto: '' };

// El nombre (o el título) va copiado en cada miembro y entra en el índice de búsqueda: tras cambiarlo, reindexar.
async function reindexar(db, ids) {
    for (const id of ids) await indexarDoc(db, id).catch(() => { /* índice best-effort */ });
}

// Tipo de una colección: 'revista' o 'libro' (ausente = libro, el legado).
const tipoColeccion = (c) => (c?.tipo === 'revista' ? 'revista' : 'libro');

// Campos ESCALARES que una fusión rellena en el destino desde los absorbidos, solo si al destino le faltan (como
// hacen los autores al fusionarse). Nunca se pisa lo que el destino ya tiene.
const HUECOS_COLECCION = ['descripcion', 'editorial', 'cdu', 'naturaleza', 'fecha_inicio', 'fecha_fin', 'issn'];
const HUECOS_OBRA = ['descripcion', 'editorial', 'coleccion', 'cdu', 'isbn_obra', 'total_volumenes', 'fecha_inicio', 'fecha_fin'];
const vacio = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

// ── COLECCIONES ───────────────────────────────────────────────────────────────
/**
 * FUSIONA colecciones en `destinoId`. Sus miembros pasan al destino, lo que las nombra también (fichas de lectura,
 * obras, fichas archivadas: retirar-grupo·moverReferenciasGrupo) y cada absorbida se RETIRA con copia en
 * `colecciones_retiradas` (Q-1, Q-16). Su nombre queda como `nombres_alt` del destino y su ISSN como `issn` (si al
 * destino le falta) o `issns_alt`: así el siguiente número que llegue con ellos se cuelga del destino en vez de
 * volver a crearla (colecciones·resolverCabecera los mira). Los demás datos rellenan huecos (Q-2).
 * Se niega a juntar una revista con una colección de libros (Q-2): no comparten modelo (números vs. volúmenes).
 */
export async function fusionarColecciones(db, ids = [], destinoId) {
    const col = db.collection('colecciones'), bib = db.collection('biblioteca');
    const dest = oid(destinoId) && await col.findOne({ _id: oid(destinoId) });
    if (!dest) return { ok: false, motivo: 'colección destino no encontrada' };
    const otrasIds = [...new Set(ids.map(String))].map(oid).filter((x) => x && String(x) !== String(dest._id));
    const otras = otrasIds.length ? await col.find({ _id: { $in: otrasIds } }).toArray() : [];
    if (!otras.length) return { ok: false, motivo: 'no hay otras colecciones que fusionar' };
    const distintas = otras.filter((c) => tipoColeccion(c) !== tipoColeccion(dest));
    if (distintas.length) {
        return {
            ok: false,
            motivo: `no se juntan una revista y una colección de libros: «${dest.nombre}» es de ${tipoColeccion(dest) === 'revista' ? 'revista' : 'libros'} y ${distintas.map((c) => `«${c.nombre}»`).join(', ')} no`,
            distintas: distintas.map((c) => ({ _id: String(c._id), nombre: c.nombre, tipo: tipoColeccion(c) })),
        };
    }

    // Lo que el destino gana: nombres y ISSN de las absorbidas, y los huecos rellenos.
    const nombresAlt = new Set(dest.nombres_alt || []);
    const issnsAlt = new Set(dest.issns_alt || []);
    const huecos = {};
    for (const c of otras) {
        for (const n of [c.nombre, ...(c.nombres_alt || [])]) if (n && n !== dest.nombre) nombresAlt.add(n);
        for (const i of [c.issn, ...(c.issns_alt || [])]) if (i && i !== dest.issn) issnsAlt.add(i);
        for (const k of HUECOS_COLECCION) if (vacio(dest[k]) && vacio(huecos[k]) && !vacio(c[k])) huecos[k] = c[k];
        if (c.nsfw && !dest.nsfw) huecos.nsfw = true;   // privacidad: si una lo estaba, el conjunto también
    }
    if (huecos.issn) issnsAlt.delete(huecos.issn);

    let movidos = 0, fusionadas = 0;
    const tocados = [];
    const noRetiradas = [];
    for (const c of otras) {
        for (const doc of await bib.find({ coleccion: c._id }).toArray()) {
            const set = { coleccion: dest._id, coleccion_nombre: dest.nombre, fecha_actualizacion: new Date() };
            if (dest.tipo === 'revista') { const cn = claveNumero(doc); if (cn) set.clave_numero = cn; }
            await bib.updateOne({ _id: doc._id }, { $set: set });
            if (dest.tipo === 'revista') await registrarNumeroEnColeccion(db, dest._id, {
                clave: set.clave_numero || null, 'año': doc.año_edicion ?? null, mes: doc.mes_publicacion ?? null, numero_issue: doc.numero_issue ?? null,
            }, doc._id);
            tocados.push(doc._id);
            movidos++;
        }
        // Copia en colecciones_retiradas + referencias al destino, y solo entonces se borra.
        if (await retirarGrupoVacio(db, 'coleccion', c._id, { origen: 'fusionar-colecciones', motivo: `fundida en «${dest.nombre}»`, fundidaEn: dest })) fusionadas++;
        else noRetiradas.push(c.nombre);
    }
    // El destino, DESPUÉS de retirar las absorbidas: su ISSN tiene índice único y no puede estar en dos a la vez.
    const set = { ...huecos, fecha_actualizacion: new Date() };
    if (nombresAlt.size) set.nombres_alt = [...nombresAlt].sort();
    if (issnsAlt.size) set.issns_alt = [...issnsAlt].sort();
    await col.updateOne({ _id: dest._id }, { $set: set }).catch(async (e) => {
        // Si una absorbida no se pudo retirar, su ISSN sigue ocupado: se guarda sin él (queda en issns_alt).
        if (!set.issn) throw e;
        const { issn, ...sinIssn } = set;
        await col.updateOne({ _id: dest._id }, { $set: { ...sinIssn, issns_alt: [...new Set([...(sinIssn.issns_alt || []), issn])].sort() } });
    });
    // Los que ENTRAN en el destino, si éste está (o ha quedado) marcado para adultos, entran marcados (AF-3); los que
    // ya eran suyos no se tocan.
    const marcadosAlEntrar = await marcarEntrantesEnConjunto(db, tocados, { coleccion: dest._id });
    await reindexar(db, tocados);
    await recontarColeccionesSinFallar(db, [dest._id]);   // sus miembros guardados (AE-11)
    return {
        ok: true, movidos, fusionadas, destino: { _id: String(dest._id), nombre: dest.nombre },
        ...(marcadosAlEntrar ? { marcados_adultos: marcadosAlEntrar } : {}),
        ...(Object.keys(huecos).length ? { rellenados: Object.keys(huecos) } : {}),
        ...(noRetiradas.length ? { avisos: noRetiradas.map((n) => `«${n}» se vació pero no se pudo archivar: se conserva`) } : {}),
    };
}

/** DESHACE una colección: sus miembros quedan sueltos, lo que la nombra se suelta y ella se retira con copia. */
export async function explotarColeccion(db, id) {
    const col = db.collection('colecciones'), bib = db.collection('biblioteca');
    const c = oid(id) && await col.findOne({ _id: oid(id) });
    if (!c) return { ok: false, motivo: 'colección no encontrada' };
    const miembros = await bib.find({ coleccion: c._id }, { projection: { _id: 1 } }).toArray();
    const r = await bib.updateMany({ coleccion: c._id }, { $unset: PERTENENCIA_COLECCION, $set: { fecha_actualizacion: new Date() } });
    const retirada = await retirarGrupoVacio(db, 'coleccion', c._id, { origen: 'explotar-coleccion', motivo: 'deshecha a mano' });
    await reindexar(db, miembros.map((m) => m._id));
    return { ok: true, liberados: r.modifiedCount, nombre: c.nombre, ...(retirada ? {} : { aviso: 'no se pudo archivar: la colección se conserva vacía' }) };
}

/** Retira (con copia) una colección SIN miembros; con miembros, se niega. */
export async function eliminarColeccionVacia(db, id) {
    const bib = db.collection('biblioteca');
    if (!oid(id)) return { ok: false, motivo: 'id inválido' };
    const n = await bib.countDocuments({ coleccion: oid(id) });
    if (n > 0) return { ok: false, motivo: `tiene ${n} miembro(s): explótala o muévelos primero` };
    if (!(await db.collection('colecciones').countDocuments({ _id: oid(id) }, { limit: 1 }))) return { ok: true };
    if (!(await retirarGrupoVacio(db, 'coleccion', oid(id), { origen: 'eliminar-coleccion', motivo: 'eliminada vacía' }))) {
        return { ok: false, motivo: 'no se pudo archivar la colección: se conserva' };
    }
    return { ok: true };
}

// ── OBRAS ───────────────────────────────────────────────────────────────────
export async function fusionarObras(db, ids = [], destinoId) {
    const obras = db.collection('obras'), bib = db.collection('biblioteca');
    const dest = oid(destinoId) && await obras.findOne({ _id: oid(destinoId) });
    if (!dest) return { ok: false, motivo: 'obra destino no encontrada' };
    const otras = [...new Set(ids.map(String))].map(oid).filter(x => x && String(x) !== String(dest._id));
    let movidos = 0, fusionadas = 0;
    const avisos = [];
    const tocados = [];
    const huecos = {};
    for (const obid of otras) {
        // Los títulos de la obra absorbida pasan a `titulos_alt` del destino: un tomo que llegue más tarde con
        // ese nombre se cuelga del destino en vez de recrear la obra que se acaba de fusionar.
        // (Si ya no existe pero algún tomo la sigue nombrando, esos tomos se mudan igual al destino.)
        const absorbida = (await obras.findOne({ _id: obid })) || { titulo: null };
        const alt = [absorbida?.titulo, ...(absorbida?.titulos_alt || [])].filter(x => x && x !== dest.titulo);
        if (alt.length) await obras.updateOne({ _id: dest._id }, { $addToSet: { titulos_alt: { $each: alt } } });
        // Sus datos rellenan los huecos del destino (descripción, ISBN de la obra, editorial…), sin pisar nada.
        for (const k of HUECOS_OBRA) if (vacio(dest[k]) && vacio(huecos[k]) && !vacio(absorbida[k])) huecos[k] = absorbida[k];
        if (absorbida.nsfw && !dest.nsfw) huecos.nsfw = true;
        for (const doc of await bib.find({ obra: obid }).toArray()) {
            const set = { obra: dest._id, obra_titulo: dest.titulo, fecha_actualizacion: new Date() };
            if (dest.isbn_obra) set.isbn_obra = dest.isbn_obra;
            const update = { $set: set };
            // Cada tomo absorbido se muda a la carpeta de la obra destino (la carpeta refleja la ficha): si no,
            // la obra queda unida en la base pero partida en dos ramas del árbol CDU.
            const mudanza = await mudarTomoAObra(db, doc, dest).catch((e) => ({ avisos: [`no se pudo mover su carpeta: ${e.message}`] }));
            Object.assign(set, mudanza.set || {});
            if (mudanza.avisos?.length) update.$push = { alertas_agente: { $each: mudanza.avisos } };
            await bib.updateOne({ _id: doc._id }, update);
            await registrarVolumenEnObra(db, dest._id, doc.volumen_numero ?? null, doc._id);
            if (mudanza.set?.ruta_base) {
                const { regenerarSidecarsDoc } = await import('./registro.js');
                const { carpetaDeDoc } = await import('../mantenimiento/util-mantenimiento.js');
                const nuevo = { ...doc, ...set };
                await regenerarSidecarsDoc(db, nuevo, carpetaDeDoc(nuevo)).catch(() => {});
            }
            avisos.push(...(mudanza.avisos || []).map((a) => `«${doc.titulo}»: ${a}`));
            tocados.push(doc._id);
            movidos++;
        }
        // Copia en obras_retiradas + fichas de lectura y fichas archivadas al destino; solo entonces se borra (Q-1, Q-16).
        if (await retirarGrupoVacio(db, 'obra', obid, { origen: 'fusionar-obras', motivo: `fundida en «${dest.titulo}»`, fundidaEn: dest })) fusionadas++;
        else if (absorbida._id) avisos.push(`«${absorbida.titulo}» se vació pero no se pudo archivar: se conserva`);
    }
    if (Object.keys(huecos).length) await obras.updateOne({ _id: dest._id }, { $set: { ...huecos, fecha_actualizacion: new Date() } });
    // Inventario rehecho desde los tomos: si dos obras traían el mismo número, el segundo queda «sin número»
    // (revisión) en vez de pisar al primero en el inventario.
    if (otras.length) await reconstruirInventarioObra(db, dest._id);
    const marcadosAlEntrar = await marcarEntrantesEnConjunto(db, tocados, { obra: dest._id });   // AF-3, como en colecciones
    await reindexar(db, tocados);
    return {
        ok: true, movidos, fusionadas, avisos, destino: { _id: String(dest._id), titulo: dest.titulo },
        ...(marcadosAlEntrar ? { marcados_adultos: marcadosAlEntrar } : {}),
        ...(Object.keys(huecos).length ? { rellenados: Object.keys(huecos) } : {}),
    };
}

/**
 * Muda la carpeta de un tomo a la carpeta de la obra `dest` («…/obras/<obra>/<vol-N>»), con la CDU de la obra
 * (todos los tomos comparten classmark). Devuelve `{ set, avisos }` con lo que hay que guardar en el tomo; no
 * escribe el documento. No mueve nada si: el tomo ya vive allí, la obra destino no tiene aún carpeta (ningún tomo
 * con «/obras/»), la carpeta del tomo no está en este disco, o el tomo tiene CDU manual distinta (decisión tuya).
 * Si en el destino ya hay una carpeta con ese nombre (otro tomo con el mismo número), usa «<nombre>-<id6>».
 */
async function mudarTomoAObra(db, doc, dest) {
    const { carpetaDeDoc, carpetaExiste, moverCarpetaConVerificacion } = await import('../mantenimiento/util-mantenimiento.js');
    const baseDe = (web) => { const m = String(web || '').match(/^(.*\/obras\/[^/]+)\//); return m ? m[1] : null; };
    const otro = await db.collection('biblioteca').findOne(
        { obra: dest._id, _id: { $ne: doc._id }, ruta_base: /\/obras\// }, { projection: { ruta_base: 1 } });
    const baseDestino = baseDe(otro?.ruta_base);
    if (!baseDestino || !doc.ruta_base || doc.ruta_base.startsWith(baseDestino + '/')) return { set: {}, avisos: [] };

    const cduObra = dest.cdu || null;
    if (doc.cdu_manual && cduObra && doc.cdu !== cduObra) {
        return { set: {}, avisos: [`unido a la obra «${dest.titulo}», pero su carpeta no se mueve: tiene CDU manual «${doc.cdu}» y la obra «${cduObra}».`] };
    }
    const origen = carpetaDeDoc(doc);
    if (!(await carpetaExiste(origen))) {
        return { set: {}, avisos: [`unido a la obra «${dest.titulo}»; su carpeta no está en este disco: no se mueve.`] };
    }

    let hoja = doc.ruta_base.split('/').pop();
    let rutaNueva = `${baseDestino}/${hoja}`;
    if (await carpetaExiste(carpetaDeDoc({ ruta_base: rutaNueva }))) {
        hoja = `${hoja}-${String(doc._id).slice(-6)}`;
        rutaNueva = `${baseDestino}/${hoja}`;
    }
    const destino = carpetaDeDoc({ ruta_base: rutaNueva });
    const ficheros = [doc.portada, ...(doc.imagenes || []).map((i) => i.ruta)].filter(Boolean).map((p) => p.split('/').pop());
    await moverCarpetaConVerificacion(origen, destino, ficheros);
    // La carpeta de la obra vieja queda vacía tras mudar su último tomo: rmdir solo borra un directorio VACÍO.
    const { rmdir } = await import('node:fs/promises');
    const { dirname } = await import('node:path');
    if (baseDe(doc.ruta_base)) await rmdir(dirname(origen)).catch(() => {});

    // Carpeta movida = ruta_base + portada + imágenes + textos/audios, juntos (si no, el carrusel se rompe).
    const vieja = doc.ruta_base;
    const remap = (p) => (p && p.startsWith(vieja + '/') ? rutaNueva + p.slice(vieja.length) : p);
    const remapLista = (l) => l.map((x) => ({ ...x, ruta: remap(x.ruta) }));
    const set = { ruta_base: rutaNueva };
    if (doc.portada) set.portada = remap(doc.portada);
    if (doc.imagenes?.length) set.imagenes = remapLista(doc.imagenes);
    if (doc.textos?.length) set.textos = remapLista(doc.textos);
    if (doc.audios?.length) set.audios = remapLista(doc.audios);
    const avisos = [`Unido a la obra «${dest.titulo}»: carpeta movida a «${rutaNueva}».`];
    if (cduObra && doc.cdu !== cduObra) {
        set.cdu = cduObra;
        avisos.push(`CDU «${doc.cdu}» → «${cduObra}», la de su obra.`);
    }
    return { set, avisos };
}

export async function explotarObra(db, id) {
    const obras = db.collection('obras'), bib = db.collection('biblioteca');
    const o = oid(id) && await obras.findOne({ _id: oid(id) });
    if (!o) return { ok: false, motivo: 'obra no encontrada' };
    const tomos = await bib.find({ obra: o._id }, { projection: { _id: 1 } }).toArray();
    const r = await bib.updateMany({ obra: o._id }, { $unset: PERTENENCIA_OBRA, $set: { fecha_actualizacion: new Date() } });
    // Copia en obras_retiradas; sus fichas de lectura quedan «huérfanas» (no se borran) y las fichas archivadas sueltan
    // la obra (Q-1, Q-16).
    const retirada = await retirarGrupoVacio(db, 'obra', o._id, { origen: 'explotar-obra', motivo: 'deshecha a mano' });
    await reindexar(db, tomos.map((t) => t._id));
    return { ok: true, liberados: r.modifiedCount, titulo: o.titulo, ...(retirada ? {} : { aviso: 'no se pudo archivar: la obra se conserva vacía' }) };
}

/**
 * EXPULSAR documentos de su obra / colección (selección concreta, no el grupo entero como `explotar*`).
 * El documento NO se borra: queda suelto en el catálogo, con sus mismos ficheros. Se limpian SOLO los datos de
 * pertenencia (mismos campos que explotar*: en obra, también `volumen_numero`, que fuera de ella no significa
 * nada). Si el grupo se queda VACÍO se BORRA: una obra/colección sin miembros es un fantasma que solo estorba
 * en las estanterías y en los selectores.
 * @param tipo 'obra' | 'coleccion'
 */
export async function expulsarDeGrupo(db, tipo, ids = []) {
    const esObra = tipo === 'obra';
    const bib = db.collection('biblioteca');
    const campo = esObra ? 'obra' : 'coleccion';
    const limpiar = esObra ? PERTENENCIA_OBRA : PERTENENCIA_COLECCION;

    const docs = (await bib.find({ _id: { $in: ids.map(oid).filter(Boolean) } }, { projection: { [campo]: 1 } }).toArray());
    const afectados = [...new Set(docs.map(d => d[campo]).filter(Boolean).map(String))];
    if (!docs.length) return { ok: false, motivo: 'sin documentos válidos' };

    const r = await bib.updateMany({ _id: { $in: docs.map(d => d._id) } }, { $unset: limpiar, $set: { fecha_actualizacion: new Date() } });

    // Los grupos que se quedan sin miembros se RETIRAN (copia entera en obras_/colecciones_retiradas, P-3); los que
    // sobreviven, reconstruyen su inventario para que no sigan listando tomos que ya no están.
    const vaciados = [];
    for (const g of afectados) {
        const quedan = await bib.countDocuments({ [campo]: oid(g) });
        if (quedan === 0) { if (await retirarGrupoVacio(db, esObra ? 'obra' : 'coleccion', oid(g), { origen: 'sacar-de-grupo' })) vaciados.push(g); }
        else if (esObra) await reconstruirInventarioObra(db, oid(g)).catch(() => {});
        else await recontarColeccionesSinFallar(db, [g]);   // sus miembros guardados (AE-11)
    }
    await reindexar(db, docs.map((d) => d._id));
    return { ok: true, n: r.modifiedCount, vaciados: vaciados.length };
}

export async function eliminarObraVacia(db, id) {
    const bib = db.collection('biblioteca');
    if (!oid(id)) return { ok: false, motivo: 'id inválido' };
    const n = await bib.countDocuments({ obra: oid(id) });
    if (n > 0) return { ok: false, motivo: `tiene ${n} tomo(s): explótala o muévelos primero` };
    if (!(await db.collection('obras').countDocuments({ _id: oid(id) }, { limit: 1 }))) return { ok: true };
    if (!(await retirarGrupoVacio(db, 'obra', oid(id), { origen: 'eliminar-obra', motivo: 'eliminada vacía' }))) {
        return { ok: false, motivo: 'no se pudo archivar la obra: se conserva' };
    }
    return { ok: true };
}
