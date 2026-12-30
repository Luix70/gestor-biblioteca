/**
 * ASIGNACIÓN EN LOTE de metadatos a una SELECCIÓN de documentos del catálogo. Cada operación reutiliza la
 * MISMA maquinaria que la edición de UN documento —resolverPersona (nombre→ObjectId, insensible a mayúsculas/
 * acentos, crea si es nuevo), editarDocumento (que ya reubica la carpeta al cambiar la CDU)— para no tener una
 * segunda implementación que pueda divergir (el fallo recurrente de este proyecto).
 *
 * SEMÁNTICA (elegida a conciencia):
 *   · autor y contribuidor → ADITIVOS ($addToSet): en un lote NUNCA se pisa la autoría existente (sería
 *     destructivo sin querer). Un libro sin autor recibe el nuevo; uno que ya tenía autor gana un coautor.
 *     Para quitar/cambiar rol están las acciones de la página de Autores.
 *   · editorial → REEMPLAZA: un documento tiene UNA editorial.
 *   · cdu → REEMPLAZA + REUBICA la carpeta (vía editarDocumento) y marca cdu_manual (el Conformador no la pisa).
 */
import { ObjectId } from 'mongodb';
import { resolverPersona } from './resolver-persona.js';
import { editarDocumento } from './editar-doc.js';
import { indexarDoc } from './indice-busqueda.js';
import { ROLES_VALIDOS } from './contribuciones.js';
import { resolverEditorial as resolverEditorialComun } from './resolver-editorial.js';
import { cduBienFormada } from '../clasificador-cdu.js';

const oid = (x) => (ObjectId.isValid(String(x)) ? new ObjectId(String(x)) : null);
const oids = (ids) => (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);

/** Resuelve una persona por id (si viene de un selector y existe) o por nombre (resolverPersona: crea si es nuevo). */
async function resolverPersonaFlex(db, { persona, personaId } = {}) {
    if (personaId && oid(personaId)) {
        const ex = await db.collection('autores').findOne({ _id: oid(personaId) }, { projection: { _id: 1 } });
        if (ex) return ex._id;
    }
    const nombre = String(persona || '').trim();
    if (!nombre) return null;
    // resolverPersona devuelve { _id, creada, nombre } (NO el ObjectId): hay que quedarse con el _id, o se
    // guardaría el objeto entero como `persona` y la ficha mostraría «⚠ [object Object]».
    const r = await resolverPersona(db, nombre);
    return r ? r._id : null;
}

/** Resuelve una editorial por id, o por nombre con match INSENSIBLE a mayúsculas/acentos (evita duplicar «Cambridge»/«cambridge»). */
async function resolverEditorialFlex(db, { editorial, editorialId } = {}) {
    if (editorialId && oid(editorialId)) {
        const ex = await db.collection('editoriales').findOne({ _id: oid(editorialId) }, { projection: { _id: 1 } });
        if (ex) return ex._id;
    }
    return resolverEditorialComun(db, editorial);   // por nombre o grafía (utils/resolver-editorial.js)
}

const reindexar = async (db, lista) => { for (const id of lista) await indexarDoc(db, id).catch(() => {}); };

/** AÑADE a `persona` como AUTOR de cada documento (aditivo; no duplica). */
export async function asignarAutorLote(db, ids, params) {
    const pid = await resolverPersonaFlex(db, params);
    if (!pid) return { ok: false, motivo: 'indica un autor (nombre)' };
    const lista = oids(ids);
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    const r = await db.collection('biblioteca').updateMany({ _id: { $in: lista } },
        { $addToSet: { autores: pid }, $set: { fecha_actualizacion: new Date() } });
    await reindexar(db, lista);
    return { ok: true, aplicados: r.modifiedCount, persona: String(pid) };
}

/** AÑADE a `persona` como CONTRIBUIDOR con `rol` (traductor/ilustrador/prologuista…) en cada documento (aditivo; no duplica). */
export async function asignarContribuidorLote(db, ids, params) {
    const rol = String(params?.rol || '');
    if (rol === 'autor') return { ok: false, motivo: 'para el rol «autor» usa Asignar autor' };
    if (!ROLES_VALIDOS.includes(rol)) return { ok: false, motivo: `rol no válido: ${rol}` };
    const pid = await resolverPersonaFlex(db, params);
    if (!pid) return { ok: false, motivo: 'indica una persona (nombre)' };
    const lista = oids(ids);
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    // $addToSet con el objeto exacto {persona,rol} deduplica la MISMA persona en el MISMO rol.
    const r = await db.collection('biblioteca').updateMany({ _id: { $in: lista } },
        { $addToSet: { contribuciones: { persona: pid, rol } }, $set: { fecha_actualizacion: new Date() } });
    await reindexar(db, lista);
    return { ok: true, aplicados: r.modifiedCount, rol };
}

/** FIJA la editorial de cada documento (reemplaza: un doc tiene una editorial). */
export async function asignarEditorialLote(db, ids, params) {
    const eid = await resolverEditorialFlex(db, params);
    if (!eid) return { ok: false, motivo: 'indica una editorial (nombre)' };
    const lista = oids(ids);
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    const r = await db.collection('biblioteca').updateMany({ _id: { $in: lista } },
        { $set: { editorial: eid, fecha_actualizacion: new Date() } });
    await reindexar(db, lista);
    return { ok: true, aplicados: r.modifiedCount, editorial: String(eid) };
}

/**
 * FIJA la CDU de cada documento y REUBICA su carpeta. Se hace documento a documento con editarDocumento porque
 * la reubicación implica mover ficheros y remapear ruta_base/portada/imágenes: es la misma cirugía que la
 * edición manual, no un simple $set. Marca cdu_manual (el Conformador no la vuelve a calcular).
 */
export async function asignarCduLote(db, ids, cdu) {
    const c = String(cdu || '').trim();
    if (!c) return { ok: false, motivo: 'indica una CDU' };
    // La misma comprobación que ya se aplica a la CDU de la IA (P-12): «hola» se guardaba y movía todas las
    // carpetas del lote a `hola/`.
    if (!cduBienFormada(c)) return { ok: false, motivo: `«${c}» no es una CDU válida` };
    const lista = (Array.isArray(ids) ? ids : []).map((x) => String(x)).filter((x) => ObjectId.isValid(x));
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    let aplicados = 0, fallidos = 0, reubicadas = 0;
    const errores = [];
    for (const id of lista) {
        try {
            const r = await editarDocumento(db, id, { cdu: c });
            if (r.ok) {
                aplicados++;
                if ((r.avisos || []).some((a) => /CDU →|movidos|reubic/i.test(a))) reubicadas++;
            } else { fallidos++; if (r.motivo) errores.push(r.motivo); }
        } catch (e) { fallidos++; errores.push(e.message); }
    }
    return { ok: true, aplicados, fallidos, reubicadas, errores: errores.slice(0, 3) };
}

/**
 * REASIGNA EL SOPORTE (papel ↔ digital) de una selección, y opcionalmente el `tipo_recurso` (libro/revista/
 * artículo/apuntes/capítulo). A DIGITAL, editarDocumento RECUPERA el fichero real (pdf/epub/djvu…) de la carpeta
 * de cada documento y fija su formato — para PDFs mal catalogados como «papel». Documento a documento (cada uno
 * mira SU carpeta); informa de cuántos no tenían fichero digital recuperable.
 */
export async function asignarSoporteLote(db, ids, { soporte, tipo } = {}) {
    const s = soporte === 'digital' ? 'digital' : soporte === 'papel' ? 'papel' : null;
    if (!s) return { ok: false, motivo: "indica un soporte: 'digital' o 'papel'" };
    const lista = (Array.isArray(ids) ? ids : []).map(String).filter((x) => ObjectId.isValid(x));
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    const t = ['libro', 'revista', 'articulo', 'apuntes', 'capitulo', 'software'].includes(tipo) ? tipo : null;
    let aplicados = 0, fallidos = 0, sinFichero = 0;
    const errores = [];
    for (const id of lista) {
        try {
            const campos = { soporte: s };
            if (t) campos.tipo_recurso = t;
            const r = await editarDocumento(db, id, campos);
            if (r.ok) {
                aplicados++;
                if ((r.avisos || []).some((a) => /no se encontró ningún fichero digital/i.test(a))) sinFichero++;
            } else { fallidos++; if (r.motivo) errores.push(r.motivo); }
        } catch (e) { fallidos++; errores.push(e.message); }
    }
    return { ok: true, aplicados, fallidos, sinFichero, errores: errores.slice(0, 3) };
}

/**
 * PONE o QUITA la VALORACIÓN (estrellas 1..5) de una selección. 0 = quitarla: el campo se BORRA ($unset), que es
 * lo mismo que «sin valorar» para el filtro de estrellas del Catálogo (ausente, null y 0 cuentan igual). Mismo
 * rango y misma semántica que la valoración de un documento desde la ficha (POST /documentos/:id/valoracion).
 */
export async function asignarValoracionLote(db, ids, { valoracion } = {}) {
    const v = Math.round(Number(valoracion));
    if (!(v >= 0 && v <= 5)) return { ok: false, motivo: 'valoración fuera de rango (0..5)' };
    const lista = oids(ids);
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    const cambio = v > 0
        ? { $set: { valoracion: v, fecha_actualizacion: new Date() } }
        : { $unset: { valoracion: '' }, $set: { fecha_actualizacion: new Date() } };
    const r = await db.collection('biblioteca').updateMany({ _id: { $in: lista } }, cambio);
    return { ok: true, aplicados: r.modifiedCount, valoracion: v };
}

/**
 * PONE o QUITA la marca NSFW de una selección de DOCUMENTOS (como el interruptor de la ficha). Quitarla de un
 * documento no lo enseña a los invitados si su obra o colección sigue marcada NSFW: el filtro de invitados mira
 * también la del padre (por eso se avisa de cuántos están en ese caso).
 */
export async function asignarNsfwLote(db, ids, { nsfw } = {}) {
    // Hay que decirlo (P-20): sin `nsfw` se entendía «quitar la marca» y se enseñaba a los invitados lo oculto.
    const SI = [true, 'true', 1, '1'], NO = [false, 'false', 0, '0'];
    if (!SI.includes(nsfw) && !NO.includes(nsfw)) return { ok: false, motivo: 'indica nsfw: true (marcar) o false (quitar la marca)' };
    const marcar = SI.includes(nsfw);
    const lista = oids(ids);
    if (!lista.length) return { ok: false, motivo: 'no hay documentos seleccionados' };
    const r = await db.collection('biblioteca').updateMany({ _id: { $in: lista } },
        { $set: { nsfw: marcar, fecha_actualizacion: new Date() } });
    // Al QUITARLA: ¿cuántos siguen ocultos a invitados por el NSFW de su obra o colección?
    let ocultosPorPadre = 0;
    if (!marcar) {
        const docs = await db.collection('biblioteca').find({ _id: { $in: lista } }, { projection: { obra: 1, coleccion: 1 } }).toArray();
        const padres = async (col, campo) => {
            const idsPadre = [...new Set(docs.map((d) => d[campo]).filter(Boolean).map(String))].map((x) => new ObjectId(x));
            if (!idsPadre.length) return new Set();
            const marcados = await db.collection(col).find({ _id: { $in: idsPadre }, nsfw: true }, { projection: { _id: 1 } }).toArray();
            return new Set(marcados.map((p) => String(p._id)));
        };
        const obrasNsfw = await padres('obras', 'obra');
        const colsNsfw = await padres('colecciones', 'coleccion');
        ocultosPorPadre = docs.filter((d) => obrasNsfw.has(String(d.obra)) || colsNsfw.has(String(d.coleccion))).length;
    }
    return { ok: true, aplicados: r.modifiedCount, nsfw: marcar, ocultosPorPadre };
}
