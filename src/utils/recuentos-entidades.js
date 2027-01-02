/**
 * RECUENTO DE LIBROS GUARDADO EN CADA AUTOR Y EDITORIAL (28-dic, revisión externa punto 8).
 *
 * Por qué: las páginas «Autores» y «Editoriales» calculaban el nº de libros de CADA entidad en cada petición (una
 * agregación sobre toda `biblioteca`: 20 s para 99.275 personas en el PC) y luego, para ordenar, leían como mucho
 * 5.000 entidades en su orden natural. Dos problemas: lento (25 s por página de Autores) y MAL — con 87.269 autores
 * con libros, solo se contaban y ordenaban los 5.000 primeros (`capado:true`, `total:5000`): el que más libros tiene
 * podía no salir. Ahora cada entidad lleva su recuento y la lista es un find indexado + paginación.
 *
 * Campos (solo cuando el recuento es > 0; a 0 se QUITAN — así el índice parcial no crece con las ~12.000 personas
 * del volcado sin libros y «sin libros» = el campo no existe):
 *   · autores.n_libros      — libros en los que la persona INTERVIENE (autor o colaborador), cada libro una vez;
 *   · autores.n_como_autor  — libros en los que es autor principal (`biblioteca.autores`);
 *   · editoriales.n_libros  — libros con esa `biblioteca.editorial`.
 * Es exactamente lo que contaban `recuentoPorAutor`/`recuentoPorEditorial` (la respuesta de la API no cambia de
 * forma: sigue devolviendo `n_libros` por entidad).
 *
 * Quién lo mantiene (una sola puerta, este módulo):
 *   · al momento, las acciones que cambian autorías o editoriales a la vista del usuario: edición de una ficha,
 *     borrado de documentos, fusiones/reasignaciones/quitar/explotar de Autores y Editoriales, y el alta de la
 *     ingesta (`recontarRefsDeDocs` / `recontarPersonas` / `recontarEditoriales`, nunca lanzan);
 *   · todo lo demás (Conformador, campañas, scripts que tocan autores) lo concilia la campaña «recuentos»
 *     (`mantenimiento/campanas.js`), que rehace el recuento COMPLETO cada `RECUENTOS_CADA_H` horas y solo escribe
 *     lo que cambió (`recontarTodo`). La primera pasada rellena todos.
 * Mientras la primera pasada no se ha hecho, las listas siguen con el cálculo de antes (`recuentosListos`).
 */
import { ObjectId } from 'mongodb';
import { recontarColecciones } from './recuentos-colecciones.js';

// Colación de las listas (nombre ordenado como en español, sin distinguir mayúsculas ni acentos). Los índices de
// recuento la llevan, porque un índice solo sirve a una ordenación por texto con su MISMA colación.
export const COLACION_LISTAS = { locale: 'es', strength: 1 };

const AJUSTE_ID = 'recuentos';           // ajustes/_id:'recuentos' → { completo: Date, duracion_s, cambios }
const TAM_LOTE_ESCRITURA = 1000;

const aOid = (v) => {
    if (v instanceof ObjectId) return v;
    if (v && typeof v === 'object' && v._id) return aOid(v._id);
    return typeof v === 'string' && ObjectId.isValid(v) ? new ObjectId(v) : null;
};

/** Ids únicos (ObjectId) de una lista mezclada de ObjectId / strings / nulos. */
function idsUnicos(lista) {
    const vistos = new Map();
    for (const v of lista || []) {
        const o = aOid(v);
        if (o) vistos.set(String(o), o);
    }
    return [...vistos.values()];
}

// ── Índices (una vez por proceso; setup-mongo.js también los crea) ──────────────────────────────────────────
let _indices = null;
export function asegurarIndicesRecuentos(db) {
    if (_indices) return _indices;
    _indices = (async () => {
        const parcial = { partialFilterExpression: { n_libros: { $gt: 0 } }, collation: COLACION_LISTAS };
        await db.collection('autores').createIndex({ n_libros: -1, nombre: 1 }, { ...parcial, name: 'idx_n_libros' }).catch(() => {});
        await db.collection('editoriales').createIndex({ n_libros: -1, nombre: 1 }, { ...parcial, name: 'idx_n_libros' }).catch(() => {});
        // Los libros de una editorial (recuento por editorial y su ficha) — sin él, cada consulta era un COLLSCAN.
        await db.collection('biblioteca').createIndex({ editorial: 1 }, { sparse: true, name: 'idx_editorial' }).catch(() => {});
    })();
    return _indices;
}

// ── Recuento de un CONJUNTO de entidades ─────────────────────────────────────────────────────────────────────

// Etapas que, por documento, sacan la UNIÓN de sus autores y de las personas de sus colaboraciones (un libro cuenta
// una vez por persona aunque sea autor y traductor a la vez) y si la persona es autor principal.
const ETAPAS_PERSONAS = [
    { $project: {
        autores: { $ifNull: ['$autores', []] },
        personas: { $setUnion: [
            { $ifNull: ['$autores', []] },
            { $map: { input: { $ifNull: ['$contribuciones', []] }, as: 'c', in: '$$c.persona' } },
        ] },
    } },
    { $unwind: '$personas' },
];
const AGRUPAR_PERSONAS = { $group: {
    _id: '$personas',
    n: { $sum: 1 },
    a: { $sum: { $cond: [{ $in: ['$personas', '$autores'] }, 1, 0] } },
} };

/** Escribe { n_libros, n_como_autor } (o los quita a 0) en lotes. `filas` = [{ _id, n, a }]. */
async function escribirPersonas(db, filas) {
    const ops = filas.map(({ _id, n, a }) => {
        const set = {}, unset = {};
        if (n > 0) set.n_libros = n; else unset.n_libros = '';
        if (a > 0) set.n_como_autor = a; else unset.n_como_autor = '';
        const update = {};
        if (Object.keys(set).length) update.$set = set;
        if (Object.keys(unset).length) update.$unset = unset;
        return { updateOne: { filter: { _id }, update } };
    });
    for (let i = 0; i < ops.length; i += TAM_LOTE_ESCRITURA) {
        await db.collection('autores').bulkWrite(ops.slice(i, i + TAM_LOTE_ESCRITURA), { ordered: false });
    }
    return ops.length;
}

async function escribirEditoriales(db, filas) {
    const ops = filas.map(({ _id, n }) => ({
        updateOne: { filter: { _id }, update: n > 0 ? { $set: { n_libros: n } } : { $unset: { n_libros: '' } } },
    }));
    for (let i = 0; i < ops.length; i += TAM_LOTE_ESCRITURA) {
        await db.collection('editoriales').bulkWrite(ops.slice(i, i + TAM_LOTE_ESCRITURA), { ordered: false });
    }
    return ops.length;
}

/** Recuenta estas PERSONAS (autor o colaborador) y guarda su recuento. Devuelve cuántas se escribieron. */
export async function recontarPersonas(db, ids) {
    const oids = idsUnicos(ids);
    if (!oids.length) return 0;
    const filas = await db.collection('biblioteca').aggregate([
        // Por índice: idx autores_1 + idx_contrib_persona.
        { $match: { $or: [{ autores: { $in: oids } }, { 'contribuciones.persona': { $in: oids } }] } },
        ...ETAPAS_PERSONAS,
        { $match: { personas: { $in: oids } } },
        AGRUPAR_PERSONAS,
    ]).toArray();
    const porId = new Map(filas.map((f) => [String(f._id), f]));
    // Las que ya no salen en ningún libro también se escriben (a 0 → se les quita el campo).
    return escribirPersonas(db, oids.map((_id) => porId.get(String(_id)) || { _id, n: 0, a: 0 }));
}

/** Recuenta estas EDITORIALES y guarda su recuento. */
export async function recontarEditoriales(db, ids) {
    const oids = idsUnicos(ids);
    if (!oids.length) return 0;
    await asegurarIndicesRecuentos(db);
    const filas = await db.collection('biblioteca').aggregate([
        { $match: { editorial: { $in: oids } } },
        { $group: { _id: '$editorial', n: { $sum: 1 } } },
    ]).toArray();
    const porId = new Map(filas.map((f) => [String(f._id), f]));
    return escribirEditoriales(db, oids.map((_id) => porId.get(String(_id)) || { _id, n: 0 }));
}

/** Personas y editorial a las que apunta un documento (en cualquier forma: ids o strings de la ingesta). */
export function refsDeDoc(doc) {
    if (!doc) return { personas: [], editoriales: [], colecciones: [] };
    const personas = [
        ...(Array.isArray(doc.autores) ? doc.autores : []),
        ...(Array.isArray(doc.contribuciones) ? doc.contribuciones.map((c) => c?.persona) : []),
    ];
    // La colección también (encargo 30, AE-11: su nº de miembros, portadas y última fecha van guardados en ella).
    return { personas, editoriales: doc.editorial ? [doc.editorial] : [], colecciones: doc.coleccion ? [doc.coleccion] : [] };
}

/**
 * Tras cambiar o borrar documentos: recuenta las personas y editoriales de TODAS las versiones dadas (la de antes y
 * la de después — así cuenta tanto quien entra como quien sale). Nunca lanza: un fallo aquí no puede tumbar la
 * edición ni el borrado (la campaña «recuentos» lo concilia después).
 */
export async function recontarRefsDeDocs(db, ...docs) {
    try {
        const personas = [], editoriales = [], colecciones = [];
        for (const d of docs.flat()) {
            const r = refsDeDoc(d);
            personas.push(...r.personas);
            editoriales.push(...r.editoriales);
            colecciones.push(...r.colecciones);
        }
        await recontarPersonas(db, personas);
        await recontarEditoriales(db, editoriales);
        await recontarColecciones(db, colecciones);
    } catch (e) {
        console.warn(`⚠ recuentos: no se pudo recontar tras el cambio (${e.message}); lo concilia la campaña «recuentos».`);
    }
}

/** Tras dar de alta (o fusionar en) una ficha: recuenta las personas y editorial que tiene AHORA. Nunca lanza. */
export async function recontarDocPorId(db, id) {
    const _id = aOid(id);
    if (!_id) return;
    try {
        const doc = await db.collection('biblioteca').findOne({ _id }, { projection: { autores: 1, contribuciones: 1, editorial: 1, coleccion: 1 } });
        if (doc) await recontarRefsDeDocs(db, doc);
    } catch { /* lo concilia la campaña «recuentos» */ }
}

/** Igual que recontarPersonas/recontarEditoriales, pero sin lanzar nunca (para las acciones del panel). */
export async function recontarSinFallar(db, { personas = [], editoriales = [] } = {}) {
    try {
        await recontarPersonas(db, personas);
        await recontarEditoriales(db, editoriales);
    } catch (e) {
        console.warn(`⚠ recuentos: no se pudo recontar (${e.message}); lo concilia la campaña «recuentos».`);
    }
}

// ── Recuento COMPLETO (campaña «recuentos» y primera pasada) ─────────────────────────────────────────────────

/**
 * Rehace el recuento de TODAS las personas y editoriales y escribe solo lo que cambió (valor distinto, o campo a
 * quitar porque ya no tiene libros). `onProgreso(fase, hechos, total)` opcional. Devuelve el resumen.
 * `escribir:false` (el seco del script) solo cuenta: no escribe NADA, ni los índices ni la fecha del recuento.
 */
export async function recontarTodo(db, { onProgreso, escribir = true } = {}) {
    const t0 = Date.now();
    if (escribir) await asegurarIndicesRecuentos(db);
    const bib = db.collection('biblioteca');

    // 1) Recuento real (las dos agregaciones de siempre, una sola vez).
    onProgreso?.('contando personas', 0, 1);
    const reales = new Map();
    for (const f of await bib.aggregate([...ETAPAS_PERSONAS, AGRUPAR_PERSONAS], { allowDiskUse: true }).toArray()) {
        if (f._id instanceof ObjectId) reales.set(String(f._id), f);
    }
    onProgreso?.('contando editoriales', 0, 1);
    const realesEd = new Map();
    for (const f of await bib.aggregate([
        { $match: { editorial: { $type: 'objectId' } } },
        { $group: { _id: '$editorial', n: { $sum: 1 } } },
    ], { allowDiskUse: true }).toArray()) realesEd.set(String(f._id), f);

    // 2) Lo guardado ahora, para escribir solo las diferencias.
    const cambiosPersonas = [];
    const autores = await db.collection('autores').find({}, { projection: { n_libros: 1, n_como_autor: 1 } }).toArray();
    for (const a of autores) {
        const r = reales.get(String(a._id)) || { n: 0, a: 0 };
        if ((a.n_libros || 0) !== r.n || (a.n_como_autor || 0) !== r.a) cambiosPersonas.push({ _id: a._id, n: r.n, a: r.a });
    }
    const cambiosEd = [];
    const editoriales = await db.collection('editoriales').find({}, { projection: { n_libros: 1 } }).toArray();
    for (const e of editoriales) {
        const n = realesEd.get(String(e._id))?.n || 0;
        if ((e.n_libros || 0) !== n) cambiosEd.push({ _id: e._id, n });
    }

    const resumen = {
        personas: autores.length, personasConLibros: reales.size, personasCambiadas: cambiosPersonas.length,
        editoriales: editoriales.length, editorialesConLibros: realesEd.size, editorialesCambiadas: cambiosEd.length,
        // Para el informe del seco: unos cuantos ejemplos de lo que cambiaría.
        ejemplosPersonas: cambiosPersonas.slice(0, 5), ejemplosEditoriales: cambiosEd.slice(0, 5),
    };
    if (!escribir) return { ...resumen, duracion_s: Math.round((Date.now() - t0) / 1000) };

    // 3) Escritura por lotes (con progreso: la primera pasada son ~90.000 personas).
    const total = cambiosPersonas.length + cambiosEd.length;
    let hechos = 0;
    for (let i = 0; i < cambiosPersonas.length; i += TAM_LOTE_ESCRITURA) {
        hechos += await escribirPersonas(db, cambiosPersonas.slice(i, i + TAM_LOTE_ESCRITURA));
        onProgreso?.('escribiendo', hechos, total);
    }
    for (let i = 0; i < cambiosEd.length; i += TAM_LOTE_ESCRITURA) {
        hechos += await escribirEditoriales(db, cambiosEd.slice(i, i + TAM_LOTE_ESCRITURA));
        onProgreso?.('escribiendo', hechos, total);
    }

    resumen.duracion_s = Math.round((Date.now() - t0) / 1000);
    await db.collection('ajustes').updateOne(
        { _id: AJUSTE_ID },
        { $set: { completo: new Date(), duracion_s: resumen.duracion_s, cambios: cambiosPersonas.length + cambiosEd.length } },
        { upsert: true },
    );
    _listos = true;
    return resumen;
}

/** Fecha del último recuento completo (null = nunca). */
export async function ultimoRecuentoCompleto(db) {
    const a = await db.collection('ajustes').findOne({ _id: AJUSTE_ID }, { projection: { completo: 1 } }).catch(() => null);
    return a?.completo || null;
}

// ¿Están los recuentos guardados? (tras la primera pasada completa). Cacheado: una vez sí, ya no cambia.
let _listos = false;
export async function recuentosListos(db) {
    if (_listos) return true;
    _listos = !!(await ultimoRecuentoCompleto(db));
    return _listos;
}
