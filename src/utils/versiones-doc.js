/**
 * VERSIONES de una ficha: los otros formatos y escaneos del mismo libro que cuelgan de ella (`versiones[]`, ver
 * utils/fusionar-versiones.js). Tres operaciones, las tres desde la ficha:
 *
 *   · `versionesDeDoc`        — qué ficheros tiene (el principal y cada versión: formato, páginas, tamaño, si está en
 *                                disco) y, de cada versión, lo que decía SU ficha antes de unirse (archivada entera en
 *                                `biblioteca_fusionados`): título, año, editorial, idioma.
 *   · `separarVersion`        — una versión que resulta ser otra cosa (otra edición, otra traducción, un extracto) vuelve
 *                                a tener SU PROPIA ficha: la archivada, con su id de siempre (y se quita su redirección),
 *                                o, si no hay archivo, una copia de la principal. Su fichero pasa a su carpeta propia.
 *                                Queda marcada `version_separada`, para que nada la vuelva a unir sola.
 *   · `eliminarFicherosDeDoc` — ficheros concretos que no aportan nada → Papelera. Si se elimina el fichero PRINCIPAL,
 *                                la primera versión que queda ocupa su lugar. Sus hashes pasan a `hashes_anteriores`:
 *                                si el mismo fichero vuelve por el Inbox, la ingesta lo reconoce y lo recicla en vez de
 *                                catalogarlo otra vez. Eliminar TODOS los ficheros es eliminar el documento (otra ruta).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { carpetaDeDoc } from '../mantenimiento/util-mantenimiento.js';
import { FORMATO_POR_EXT } from '../orquestador.js';
import { reciclar } from './papelera.js';
import { indexarDoc } from './indice-busqueda.js';
import { regenerarSidecarsDoc } from './registro.js';
import { reextraerImagenesDoc } from './reextraer-imagenes.js';
import { COLECCION_FUSIONADOS, etiquetaTexto } from './fusionar-versiones.js';

const aId = (x) => (x instanceof ObjectId ? x : new ObjectId(String(x)));
const existe = (p) => fs.access(p).then(() => true).catch(() => false);

/** Valor de `formatos` (el del esquema) que corresponde a un fichero: «x.azw3» → «mobi». */
export const formatoDeFichero = (nombre) => {
    const ext = path.extname(String(nombre || '')).toLowerCase();
    return FORMATO_POR_EXT[ext] || ext.slice(1) || null;
};

/** Mueve un fichero (rename; entre volúmenes, copia verificada + borrado). */
async function mover(origen, destino) {
    try { await fs.rename(origen, destino); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
    await fs.copyFile(origen, destino);
    const [a, b] = await Promise.all([fs.stat(origen), fs.stat(destino)]);
    if (a.size !== b.size) { await fs.rm(destino, { force: true }); throw new Error('copia incompleta'); }
    await fs.rm(origen, { force: true });
}

/**
 * `formatos` tras quitar unos ficheros: sale el formato de un fichero quitado solo si ningún fichero que queda lo
 * tiene (quitar el PDF escaneado no quita «pdf» si queda otro PDF). Lo que no es de un fichero («papel», «audio»)
 * se queda.
 */
function formatosTrasQuitar(formatos, quitados, quedan) {
    const siguen = new Set(quedan.map(formatoDeFichero).filter(Boolean));
    const fuera = new Set(quitados.map(formatoDeFichero).filter((f) => f && !siguen.has(f)));
    const res = (formatos || []).filter((f) => !fuera.has(f));
    for (const f of siguen) if (!res.includes(f)) res.push(f);
    return res;
}

// ── Ver ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Los ficheros de una ficha: `{ ok, titulo, ficheros: [{ nombre, formato, paginas, tamano, existe, url, principal,
 * doc_origen?, fecha_fusion?, ficha? }] }`. `ficha` = lo que decía la ficha de esa versión antes de unirse.
 */
export async function versionesDeDoc(db, id) {
    const doc = await db.collection('biblioteca').findOne({ _id: aId(id) },
        { projection: { titulo: 1, ruta_base: 1, nombre_archivo: 1, paginas: 1, versiones: 1, cdu: 1, tipo_recurso: 1, isbn: 1, isbn_fichero: 1 } });
    if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    const carpeta = carpetaDeDoc(doc);

    // Lo que sabía cada ficha retirada (clúster auxiliar). Una sola consulta para todas.
    const origenes = (doc.versiones || []).map((v) => v.doc_origen).filter(Boolean);
    const archivadas = new Map();
    if (origenes.length) {
        const arch = await db.collection(COLECCION_FUSIONADOS).find({ _id: { $in: origenes } }, {
            projection: { 'ficha.titulo': 1, 'ficha.subtitulo': 1, 'ficha.año_edicion': 1, 'ficha.idioma': 1, 'ficha.editorial': 1, 'ficha.paginas': 1, fecha_fusion: 1 },
        }).toArray().catch(() => []);
        // Nombres de las editoriales (la ficha guarda la referencia).
        const edIds = arch.map((a) => a.ficha?.editorial).filter((e) => e instanceof ObjectId);
        const eds = edIds.length
            ? new Map((await db.collection('editoriales').find({ _id: { $in: edIds } }, { projection: { nombre: 1 } }).toArray()).map((e) => [String(e._id), e.nombre]))
            : new Map();
        for (const a of arch) {
            const f = a.ficha || {};
            archivadas.set(String(a._id), {
                titulo: f.titulo || null, subtitulo: f.subtitulo || null, año: f.año_edicion || null, idioma: f.idioma || null,
                editorial: f.editorial ? eds.get(String(f.editorial)) || null : null,
            });
        }
    }

    const describir = async (nombre, extra) => {
        const st = carpeta ? await fs.stat(path.join(carpeta, nombre)).catch(() => null) : null;
        return {
            nombre, formato: formatoDeFichero(nombre), existe: !!st, tamano: st?.size || extra.tamano || null,
            url: doc.ruta_base ? `${doc.ruta_base}/${nombre}` : null, ...extra,
        };
    };
    const ficheros = [];
    // El ISBN de CADA fichero (el de sus créditos): el del principal es `isbn_fichero` si el de la ficha es otro.
    if (doc.nombre_archivo) ficheros.push(await describir(doc.nombre_archivo, { principal: true, paginas: doc.paginas || null, isbn: doc.isbn_fichero || doc.isbn || null }));
    for (const v of doc.versiones || []) {
        if (!v?.nombre_archivo) continue;
        ficheros.push(await describir(v.nombre_archivo, {
            principal: false, paginas: v.paginas || null, tamano: v.tamano || null, titulo: v.titulo || null, isbn: v.isbn || null,
            doc_origen: v.doc_origen ? String(v.doc_origen) : null, fecha_fusion: v.fecha_fusion || null,
            ficha: v.doc_origen ? archivadas.get(String(v.doc_origen)) || null : null,
        }));
    }
    return { ok: true, id: String(doc._id), titulo: doc.titulo, ficheros };
}

// ── Separar ───────────────────────────────────────────────────────────────────────────────────────────────

// Lo que NO pasa a la ficha separada: es de la principal (sus versiones, sus imágenes, su estado interno) o se
// rehace (portada, sidecars, mantenimiento). Tampoco lo que nombra FICHEROS que se quedan en la carpeta de la
// principal —material, audio, índice de capítulos, árbol fijo, capítulos unidos—: la separada solo se lleva su
// fichero, y heredarlos la haría señalar cosas que no están en la suya (encargo 13 de BiblioLud, M-3).
const NO_PASA = ['versiones', 'textos', 'imagenes', 'portada', 'sidecars_fecha', 'mantenimiento', 'mantenimiento_firma',
    'campanas', 'colecciones_adicionales', 'cdus_alternativas', 'nfc', 'ruta_base', 'portadas_candidatas',
    'adjuntos', 'material_adjunto', 'audios', 'capitulos', 'capitulos_incompleto', 'ruta_fija', 'documentos_fusionados'];

/**
 * Saca la versión `nombre` de la ficha `id` a su propia ficha. Devuelve `{ ok, id, restaurada }` (`restaurada` = se
 * recuperó la ficha que tenía antes de unirse, con su id) o `{ ok:false, motivo }`.
 */
export async function separarVersion(db, id, nombre) {
    const col = db.collection('biblioteca');
    const principal = await col.findOne({ _id: aId(id) });
    if (!principal) return { ok: false, motivo: 'documento no encontrado' };
    const v = (principal.versiones || []).find((x) => x?.nombre_archivo === nombre);
    if (!v) return { ok: false, motivo: 'esa versión no está en la ficha (¿se separó o eliminó ya?)' };
    const carpetaP = carpetaDeDoc(principal);
    const origen = path.join(carpetaP, v.nombre_archivo);
    if (!(await existe(origen))) return { ok: false, motivo: `el fichero «${v.nombre_archivo}» no está en la carpeta de la ficha` };

    // 1) La ficha: la que tenía antes de unirse (con su id de siempre: enlaces, selecciones antiguas, NFC…) o, si no
    //    está archivada (o su id volvió a usarse), una copia de la principal con lo propio de este fichero.
    let nueva = null;
    let restaurada = false;
    if (v.doc_origen) {
        const arch = await db.collection(COLECCION_FUSIONADOS).findOne({ _id: aId(v.doc_origen) }).catch(() => null);
        const ocupado = arch?.ficha ? await col.findOne({ _id: arch.ficha._id }, { projection: { _id: 1 } }) : null;
        if (arch?.ficha && !ocupado) { nueva = { ...arch.ficha }; restaurada = true; }
    }
    if (!nueva) {
        nueva = { ...principal, _id: new ObjectId() };
        if (v.titulo) nueva.titulo = v.titulo;
        // Su ISBN, el de sus créditos (el de la ficha unida podía ser el de otra versión).
        if (v.isbn) nueva.isbn = v.isbn;
        delete nueva.isbn_fichero;
        // Una copia NO hereda lo que es tuyo de la principal (valoración, lectura) ni su historial.
        for (const k of ['valoracion', 'like', 'leido', 'hashes_anteriores', 'alertas_agente', 'fecha_actualizacion']) delete nueva[k];
    }
    for (const k of NO_PASA) delete nueva[k];
    const ahora = new Date();
    Object.assign(nueva, {
        nombre_archivo: v.nombre_archivo,
        formatos: [formatoDeFichero(v.nombre_archivo)].filter(Boolean),
        fecha_actualizacion: ahora,
        version_separada: { de: principal._id, fecha: ahora },
        alertas_agente: [...(nueva.alertas_agente || []),
            `Separada a mano de la ficha ${principal._id} («${principal.titulo}»), donde era una versión del mismo libro. No se vuelve a unir sola.`],
    });
    if (v.paginas) nueva.paginas = v.paginas;
    if (v.hash_contenido) Object.assign(nueva, { hash_contenido: v.hash_contenido, hash_tamano: v.tamano || null, hash_mtime: v.hash_mtime || null, hash_fecha: ahora });
    for (const k of Object.keys(nueva)) if (nueva[k] == null) delete nueva[k];   // el esquema rechaza los null

    // 2) Su carpeta: hermana de la de la principal, con el sufijo de su id (como cualquier carpeta desambiguada).
    //    El Conformador la recoloca luego según su CDU si la ficha restaurada tenía otra.
    const sufijo = String(nueva._id).slice(-6);
    const carpetaN = `${carpetaP}-${sufijo}`;
    nueva.ruta_base = `${principal.ruta_base}-${sufijo}`;
    await fs.mkdir(carpetaN, { recursive: true });
    const destino = path.join(carpetaN, v.nombre_archivo);
    await mover(origen, destino);

    // 3) La ficha nueva. Si la base la rechaza, el fichero vuelve a su sitio y no cambia nada.
    try {
        await col.insertOne(nueva);
    } catch (e) {
        await mover(destino, origen).catch(() => {});
        await fs.rmdir(carpetaN).catch(() => {});
        return { ok: false, motivo: `la base rechazó la ficha separada: ${e.message}` };
    }
    if (restaurada) {
        await db.collection('redirecciones').deleteOne({ _id: nueva._id }).catch(() => {});
        await db.collection(COLECCION_FUSIONADOS).deleteOne({ _id: nueva._id }).catch(() => {});
    }

    // 4) La principal, sin esa versión.
    const versiones = (principal.versiones || []).filter((x) => x !== v);
    const rutaV = `${principal.ruta_base}/${v.nombre_archivo}`;
    const textos = (principal.textos || []).filter((t) => t?.ruta !== rutaV);
    const quedan = [principal.nombre_archivo, ...versiones.map((x) => x.nombre_archivo)].filter(Boolean);
    const set = {
        versiones,
        formatos: formatosTrasQuitar(principal.formatos, [v.nombre_archivo], quedan),
        fecha_actualizacion: ahora,
    };
    const update = { $set: set, $push: { alertas_agente: `Versión «${v.nombre_archivo}» separada a su propia ficha (${nueva._id}).` } };
    const quitar = {};
    if (textos.length > 1) set.textos = textos; else quitar.textos = '';
    // Si el ISBN de la ficha era el de la versión que se va, vuelve el del fichero principal.
    if (principal.isbn_fichero && v.isbn && String(v.isbn) === String(principal.isbn)) {
        set.isbn = principal.isbn_fichero;
        quitar.isbn_fichero = '';
    }
    if (Object.keys(quitar).length) update.$unset = quitar;
    await col.updateOne({ _id: principal._id }, update);

    // 5) Portada de la separada (de su propio fichero), sidecars de las dos e índice de búsqueda.
    const insertada = await col.findOne({ _id: nueva._id });
    if (insertada) await reextraerImagenesDoc(db, insertada).catch(() => null);
    for (const d of [await col.findOne({ _id: nueva._id }), await col.findOne({ _id: principal._id })]) {
        if (!d) continue;
        await regenerarSidecarsDoc(db, d, carpetaDeDoc(d)).catch(() => {});
        await indexarDoc(db, d._id).catch(() => {});
    }
    return { ok: true, id: String(nueva._id), restaurada };
}

// ── Eliminar ficheros concretos ──────────────────────────────────────────────────────────────────────────

/**
 * Manda a la Papelera los ficheros `nombres` de la ficha `id` (versiones y/o el principal). Devuelve `{ ok,
 * eliminados, conservados, principal? }`. Si son TODOS, no hace nada y devuelve `{ ok:false, todos:true }`: eso es
 * eliminar el documento.
 */
export async function eliminarFicherosDeDoc(db, id, nombres) {
    const col = db.collection('biblioteca');
    const doc = await col.findOne({ _id: aId(id) });
    if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    const todos = [doc.nombre_archivo, ...(doc.versiones || []).map((v) => v?.nombre_archivo)].filter(Boolean);
    const quitar = [...new Set((nombres || []).filter((n) => todos.includes(n)))];
    if (!quitar.length) return { ok: false, motivo: 'ninguno de esos ficheros es de esta ficha' };
    if (quitar.length === todos.length) return { ok: false, todos: true, motivo: 'son todos sus ficheros: eso es eliminar el documento entero' };
    // «Nunca todos» se decide también por el DISCO (M-14): si los que se quedarían no están en su carpeta, la ficha
    // se quedaría sin ningún fichero. El nuevo principal será el primero que quede y SÍ esté.
    const carpetaDoc = carpetaDeDoc(doc);
    const quedanEnDisco = [];
    for (const n of todos) if (!quitar.includes(n) && (await existe(path.join(carpetaDoc, n)))) quedanEnDisco.push(n);
    if (!quedanEnDisco.length) {
        return { ok: false, motivo: `los ficheros que se quedarían (${todos.filter((n) => !quitar.includes(n)).join(', ')}) no están en su carpeta: la ficha se quedaría sin ningún fichero. No se ha tocado nada.` };
    }

    // 1) A la Papelera. `reciclar` copia, verifica y borra; lo que no consigue mover lo CONSERVA, así que la ficha solo
    //    deja de apuntar a los ficheros que de verdad ya no están.
    const carpeta = carpetaDeDoc(doc);
    await reciclar(quitar.map((n) => path.join(carpeta, n)), `versiones-${doc._id}`);
    const eliminados = [], conservados = [];
    for (const n of quitar) ((await existe(path.join(carpeta, n))) ? conservados : eliminados).push(n);
    if (!eliminados.length) return { ok: false, motivo: 'no se pudo mover ninguno a la Papelera (siguen en su sitio)', conservados };
    const fuera = new Set(eliminados);

    // 2) Hashes de lo eliminado → `hashes_anteriores` (si vuelve por el Inbox, se reconoce y se recicla).
    const ahora = new Date();
    const hashDe = new Map([[doc.nombre_archivo, doc.hash_contenido], ...(doc.versiones || []).map((v) => [v.nombre_archivo, v.hash_contenido])]);
    const anteriores = eliminados.map((n) => hashDe.get(n)).filter(Boolean)
        .map((hash) => ({ hash, hasta: ahora, motivo: 'versión eliminada a mano' }));

    // 3) Versiones que quedan; si se fue el PRINCIPAL, la primera que queda ocupa su lugar.
    let versiones = (doc.versiones || []).filter((v) => !fuera.has(v?.nombre_archivo));
    const set = { fecha_actualizacion: ahora };
    const unset = {};
    let nuevoPrincipal = null;
    if (fuera.has(doc.nombre_archivo)) {
        const i = versiones.findIndex((v) => quedanEnDisco.includes(v?.nombre_archivo));
        nuevoPrincipal = versiones.splice(i < 0 ? 0 : i, 1)[0];
        Object.assign(set, { nombre_archivo: nuevoPrincipal.nombre_archivo, hash_fecha: ahora });
        if (nuevoPrincipal.hash_contenido) set.hash_contenido = nuevoPrincipal.hash_contenido; else unset.hash_contenido = '';
        if (nuevoPrincipal.tamano) set.hash_tamano = nuevoPrincipal.tamano; else unset.hash_tamano = '';
        if (nuevoPrincipal.hash_mtime) set.hash_mtime = nuevoPrincipal.hash_mtime; else unset.hash_mtime = '';
        if (nuevoPrincipal.paginas) set.paginas = nuevoPrincipal.paginas; else unset.paginas = '';
        // El ISBN del fichero que pasa a principal (el de sus créditos), si no es el de la ficha.
        if (nuevoPrincipal.isbn && String(nuevoPrincipal.isbn) !== String(doc.isbn)) set.isbn_fichero = nuevoPrincipal.isbn;
        else unset.isbn_fichero = '';
    }
    set.versiones = versiones;
    const quedan = todos.filter((n) => !fuera.has(n));
    set.formatos = formatosTrasQuitar(doc.formatos, eliminados, quedan);

    // 4) Selector de textos del visor: fuera los eliminados; el nuevo principal, con su etiqueta de principal.
    const rutaDe = (n) => `${doc.ruta_base}/${n}`;
    let textos = (doc.textos || []).filter((t) => !eliminados.some((n) => t?.ruta === rutaDe(n)));
    if (nuevoPrincipal) {
        textos = textos.map((t) => (t.ruta === rutaDe(nuevoPrincipal.nombre_archivo)
            ? { ...t, version: undefined, titulo: etiquetaTexto({ formato: formatoDeFichero(nuevoPrincipal.nombre_archivo), paginas: nuevoPrincipal.paginas, tamano: nuevoPrincipal.tamano, principal: true }) }
            : t)).map((t) => JSON.parse(JSON.stringify(t)));   // fuera las claves undefined
        textos.sort((a, b) => (a.ruta === rutaDe(nuevoPrincipal.nombre_archivo) ? -1 : b.ruta === rutaDe(nuevoPrincipal.nombre_archivo) ? 1 : 0));
        textos.forEach((t, i) => { t.orden = i + 1; });
    }
    if (textos.length > 1) set.textos = textos; else unset.textos = '';

    const update = {
        $set: set,
        $push: {
            alertas_agente: `Ficheros eliminados a mano (Papelera): ${eliminados.join(', ')}.${nuevoPrincipal ? ` Nuevo fichero principal: ${nuevoPrincipal.nombre_archivo}.` : ''}`,
            ...(anteriores.length ? { hashes_anteriores: { $each: anteriores } } : {}),
        },
    };
    if (Object.keys(unset).length) update.$unset = unset;
    await col.updateOne({ _id: doc._id }, update);

    const act = await col.findOne({ _id: doc._id });
    await regenerarSidecarsDoc(db, act, carpetaDeDoc(act)).catch(() => {});
    await indexarDoc(db, doc._id).catch(() => {});
    return { ok: true, eliminados, conservados, principal: nuevoPrincipal?.nombre_archivo || null };
}
