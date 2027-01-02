/**
 * RECUENTO DE MIEMBROS GUARDADO EN CADA COLECCIÓN (2-ene, encargo 30 de BiblioLud, AE-11).
 *
 * Por qué: `GET /colecciones` agrupaba la biblioteca ENTERA por colección en cada petición (nº de miembros, hasta 3
 * portadas para la cubierta apilada y la fecha del miembro más reciente): más de un minuto con 84.000 documentos.
 * Ahora cada colección lleva esos tres datos guardados y la lista es una lectura de `colecciones` — como los autores y
 * editoriales con `recuentos-entidades.js`, del que esto es el gemelo.
 *
 * Campos (solo cuando hay miembros; una colección vacía no los tiene — «sin miembros» = el campo no existe):
 *   · colecciones.n_miembros              — documentos con `biblioteca.coleccion` = su `_id`;
 *   · colecciones.portadas_muestra        — hasta 3 portadas de miembros (las mismas que daba la agregación);
 *   · colecciones.fecha_ultima_insercion  — la `fecha_ingreso` más reciente de sus miembros.
 *
 * Quién lo mantiene (una sola puerta, este módulo):
 *   · al momento: la edición y el borrado de fichas y el alta de la ingesta (a través de `recuentos-entidades.js·
 *     recontarRefsDeDocs`/`recontarDocPorId`, que ahora también recuentan la colección del doc) y las acciones de
 *     colección del panel (meter, sacar, fundir, explotar: `recontarColeccionesSinFallar`);
 *   · todo lo demás lo concilia la campaña «recuentos» con `recontarColeccionesTodo` (cada RECUENTOS_CADA_H horas,
 *     solo escribe lo que cambió). Mientras no se haya hecho la primera pasada, la lista sigue con el cálculo de
 *     antes (`coleccionesListas`).
 *
 * Los invitados sin permiso NSFW no ven lo oculto: la lista les resta los miembros ocultos (`ocultosPorEntidad`) y,
 * en las colecciones que tienen alguno, vuelve a sacar las portadas en vivo (solo de esas, que son pocas) — una
 * portada guardada podría ser la de un miembro oculto.
 */
import { ObjectId } from 'mongodb';

const AJUSTE_ID = 'recuentos';            // el mismo ajuste que autores/editoriales, con su propio campo
const CAMPO_AJUSTE = 'colecciones_completo';
const TAM_LOTE_ESCRITURA = 1000;
const PORTADAS_MUESTRA = 3;

const aOid = (v) => {
    if (v instanceof ObjectId) return v;
    if (v && typeof v === 'object' && v._id) return aOid(v._id);
    return typeof v === 'string' && ObjectId.isValid(v) ? new ObjectId(v) : null;
};

function idsUnicos(lista) {
    const vistos = new Map();
    for (const v of lista || []) {
        const o = aOid(v);
        if (o) vistos.set(String(o), o);
    }
    return [...vistos.values()];
}

// ── Índice (una vez por proceso; setup-mongo.js también lo crea) ────────────────────────────────────────────────
// Por colección y fecha de ingreso: sirve al recuento de un conjunto, a la «última inserción» y a la ficha de la
// colección. El `idx_coleccion` de siempre queda como estaba (otros lo usan por nombre en sus consultas).
let _indice = null;
export function asegurarIndiceColecciones(db) {
    if (_indice) return _indice;
    _indice = db.collection('biblioteca')
        .createIndex({ coleccion: 1, fecha_ingreso: -1 }, { sparse: true, name: 'idx_coleccion_fecha' })
        .catch(() => {});
    return _indice;
}

/**
 * La agregación de siempre (la que hacía `GET /colecciones`), sobre el `$match` dado. `$firstN` y no `$push`: con
 * colecciones de cientos de miembros un `$push` de todas las portadas pasaba los 100 MB del `$group` (Atlas
 * gratuito, sin disco). Se piden 6 y luego se quitan los nulos y se cortan a 3.
 */
export function etapasRecuento(match) {
    return [
        { $match: match },
        { $group: {
            _id: '$coleccion',
            n: { $sum: 1 },
            portadas: { $firstN: { input: '$portada', n: 6 } },
            ultimaInsercion: { $max: '$fecha_ingreso' },
        } },
    ];
}

/** Una fila de la agregación → lo que se guarda (o null = la colección no tiene miembros). */
function valoresDeFila(f) {
    if (!f || !f.n) return null;
    return {
        n_miembros: f.n,
        portadas_muestra: (f.portadas || []).filter(Boolean).slice(0, PORTADAS_MUESTRA),
        fecha_ultima_insercion: f.ultimaInsercion || null,
    };
}

// ¿Cambia lo guardado? (para escribir solo las diferencias)
function mismoValor(guardado, nuevo) {
    const a = {
        n: guardado.n_miembros || 0,
        p: JSON.stringify(guardado.portadas_muestra || []),
        f: guardado.fecha_ultima_insercion ? new Date(guardado.fecha_ultima_insercion).getTime() : null,
    };
    const b = {
        n: nuevo?.n_miembros || 0,
        p: JSON.stringify(nuevo?.portadas_muestra || []),
        f: nuevo?.fecha_ultima_insercion ? new Date(nuevo.fecha_ultima_insercion).getTime() : null,
    };
    return a.n === b.n && a.p === b.p && a.f === b.f;
}

// Una operación de escritura: con miembros → $set de los tres campos (la fecha solo si la hay); sin ellos → $unset.
function operacion(_id, valores) {
    if (!valores) {
        return { updateOne: { filter: { _id }, update: { $unset: { n_miembros: '', portadas_muestra: '', fecha_ultima_insercion: '' } } } };
    }
    const $set = { n_miembros: valores.n_miembros, portadas_muestra: valores.portadas_muestra };
    const update = { $set };
    if (valores.fecha_ultima_insercion) $set.fecha_ultima_insercion = valores.fecha_ultima_insercion;
    else update.$unset = { fecha_ultima_insercion: '' };
    return { updateOne: { filter: { _id }, update } };
}

/** Recuenta las colecciones dadas (ids en cualquier forma) y escribe lo que cambió. Devuelve cuántas cambiaron. */
export async function recontarColecciones(db, ids) {
    const oids = idsUnicos(ids);
    if (!oids.length) return 0;
    const filas = await db.collection('biblioteca').aggregate(etapasRecuento({ coleccion: { $in: oids } })).toArray();
    const porId = new Map(filas.map((f) => [String(f._id), f]));
    const guardadas = await db.collection('colecciones')
        .find({ _id: { $in: oids } }, { projection: { n_miembros: 1, portadas_muestra: 1, fecha_ultima_insercion: 1 } })
        .toArray();
    const ops = [];
    for (const c of guardadas) {
        const nuevo = valoresDeFila(porId.get(String(c._id)));
        if (!mismoValor(c, nuevo)) ops.push(operacion(c._id, nuevo));
    }
    if (ops.length) await db.collection('colecciones').bulkWrite(ops, { ordered: false });
    return ops.length;
}

/** Igual que `recontarColecciones`, pero sin lanzar nunca (para la edición, el borrado y las acciones del panel). */
export async function recontarColeccionesSinFallar(db, ids) {
    try {
        return await recontarColecciones(db, ids);
    } catch (e) {
        console.warn(`⚠ recuentos: no se pudo recontar colecciones (${e.message}); lo concilia la campaña «recuentos».`);
        return 0;
    }
}

/**
 * Rehace el recuento de TODAS las colecciones y escribe solo lo que cambió. `escribir:false` solo cuenta (el seco
 * del script): no escribe nada, ni el índice ni la fecha del recuento.
 */
export async function recontarColeccionesTodo(db, { onProgreso, escribir = true } = {}) {
    const t0 = Date.now();
    if (escribir) await asegurarIndiceColecciones(db);
    onProgreso?.('contando colecciones', 0, 1);
    const filas = await db.collection('biblioteca')
        .aggregate(etapasRecuento({ coleccion: { $type: 'objectId' } }), { allowDiskUse: true })
        .toArray();
    const porId = new Map(filas.map((f) => [String(f._id), f]));

    const guardadas = await db.collection('colecciones')
        .find({}, { projection: { n_miembros: 1, portadas_muestra: 1, fecha_ultima_insercion: 1 } })
        .toArray();
    const ops = [];
    for (const c of guardadas) {
        const nuevo = valoresDeFila(porId.get(String(c._id)));
        if (!mismoValor(c, nuevo)) ops.push(operacion(c._id, nuevo));
    }
    const resumen = { colecciones: guardadas.length, conMiembros: filas.length, cambiadas: ops.length };
    if (!escribir) return { ...resumen, duracion_s: Math.round((Date.now() - t0) / 1000) };

    for (let i = 0; i < ops.length; i += TAM_LOTE_ESCRITURA) {
        await db.collection('colecciones').bulkWrite(ops.slice(i, i + TAM_LOTE_ESCRITURA), { ordered: false });
        onProgreso?.('escribiendo', Math.min(i + TAM_LOTE_ESCRITURA, ops.length), ops.length);
    }
    resumen.duracion_s = Math.round((Date.now() - t0) / 1000);
    await db.collection('ajustes').updateOne(
        { _id: AJUSTE_ID },
        { $set: { [CAMPO_AJUSTE]: new Date(), colecciones_duracion_s: resumen.duracion_s } },
        { upsert: true },
    );
    _listas = true;
    return resumen;
}

/** Fecha del último recuento completo de colecciones (null = nunca). */
export async function ultimoRecuentoColecciones(db) {
    const a = await db.collection('ajustes').findOne({ _id: AJUSTE_ID }, { projection: { [CAMPO_AJUSTE]: 1 } }).catch(() => null);
    return a?.[CAMPO_AJUSTE] || null;
}

// ¿Están los recuentos guardados? (tras la primera pasada completa). Cacheado: una vez sí, ya no cambia.
let _listas = false;
export async function coleccionesListas(db) {
    if (_listas) return true;
    _listas = !!(await ultimoRecuentoColecciones(db));
    return _listas;
}
