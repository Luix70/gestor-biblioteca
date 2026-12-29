import { conectarDB } from './database.js';
import { sanitizarCDU } from './utils/cdu-arbol.js';
import { condicionesNsfw, conCondiciones } from './utils/filtro-nsfw.js';

/**
 * Estadísticas del catálogo para el endpoint GET /api/estadisticas.
 *   - total y reparto libros/revistas
 *   - revistas: cabeceras únicas con su nº de números (issues)
 *   - CDU: cada código con su descripción (ES/EN) y nº de documentos
 *   - defectos: libros sin ISBN, sin hash, sin portada, CDU genérica, pendientes…
 *
 * QUIÉN PREGUNTA (29-dic, informe de BiblioLud): un invitado recibía los defectos y las materias de todo, también de
 * lo marcado para adultos. Ahora:
 *   · `ocultarNsfw` → todo se cuenta sin los documentos ocultos (utils/filtro-nsfw.js, la misma regla del catálogo);
 *   · `conDefectos:false` (cualquier invitado) → `defectos` y `anomalias` llegan con la MISMA forma, a cero y con las
 *     listas vacías: son datos de mantenimiento, no del catálogo.
 * CACHÉ: era cara (tres $group sobre toda la colección y quince recuentos) y se calculaba en cada petición; ahora se
 * guarda `ESTADISTICAS_CACHE_S` (300 s) por público, y dos peticiones a la vez comparten el mismo cálculo. `detalle=0`
 * sale del mismo cálculo recortado.
 *
 * @param {object} opciones { detalle = true, ocultarNsfw = false, conDefectos = true }
 */
const CACHE_MS = (Number(process.env.ESTADISTICAS_CACHE_S) || 300) * 1000;
const cache = new Map();   // público → { t, promesa }

export async function obtenerEstadisticas({ detalle = true, ocultarNsfw = false, conDefectos = true } = {}) {
    const publico = `${ocultarNsfw ? 'sfw' : 'todo'}|${conDefectos ? 'defectos' : 'sin'}`;
    let c = cache.get(publico);
    if (!c || Date.now() - c.t > CACHE_MS) {
        c = { t: Date.now(), promesa: calcular({ ocultarNsfw, conDefectos }) };
        cache.set(publico, c);
        c.promesa.catch(() => cache.delete(publico));   // un fallo no se queda guardado
    }
    const completo = await c.promesa;
    return detalle ? completo : resumir(completo);
}

/** La misma respuesta sin las listas largas (lo que devolvía `detalle=0`). */
function resumir(e) {
    const { detalle: _r, ...revistas } = e.revistas;
    const { detalle: _c, ...cdu } = e.cdu;
    const { obras_revision_detalle: _o, ...anomalias } = e.anomalias;
    return { ...e, revistas, cdu, anomalias };
}

async function calcular({ ocultarNsfw, conDefectos }) {
    const db = await conectarDB();
    const col = db.collection('biblioteca');
    const condiciones = ocultarNsfw ? await condicionesNsfw(db) : null;
    // Filtro de los documentos que cuentan para este público (el mismo `filtro` para el admin).
    const f = (filtro = {}) => conCondiciones(filtro, condiciones);
    const ini = (filtro = {}) => (condiciones ? [{ $match: f(filtro) }] : (Object.keys(filtro).length ? [{ $match: filtro }] : []));

    // ── Totales por tipo ──────────────────────────────────────────────────────
    const [porTipo, revistasAgg, cduAgg, descs] = await Promise.all([
        col.aggregate([...ini(), { $group: { _id: '$tipo_recurso', n: { $sum: 1 } } }]).toArray(),
        // ── Revistas: cabeceras únicas (por ISSN, o título si no hay) con nº de números ──
        col.aggregate([
            ...ini({ tipo_recurso: 'revista' }),
            { $group: { _id: { $ifNull: ['$issn', '$titulo'] }, titulo: { $first: '$titulo' }, issn: { $first: '$issn' }, numeros: { $sum: 1 } } },
            { $sort: { numeros: -1, titulo: 1 } },
        ]).toArray(),
        // ── CDU: código → descripción + nº de documentos ──────────────────────────
        col.aggregate([...ini(), { $group: { _id: { $ifNull: ['$cdu', 'sin_cdu'] }, n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray(),
        db.collection('cdu_descripciones').find({}, { projection: { codigo: 1, titulo_es: 1, titulo_en: 1 } }).toArray(),
    ]);
    const tipos = Object.fromEntries(porTipo.map(t => [t._id || 'sin_tipo', t.n]));
    const total = porTipo.reduce((s, t) => s + t.n, 0);
    const revistas = {
        cabeceras: revistasAgg.length,
        total_numeros: revistasAgg.reduce((s, r) => s + r.numeros, 0),
        detalle: revistasAgg.map(r => ({ titulo: r.titulo, issn: r.issn || null, numeros: r.numeros })),
    };
    const descMap = new Map(descs.map(d => [d.codigo, d]));
    const cduDetalle = cduAgg.map(g => {
        const d = descMap.get(sanitizarCDU(g._id));
        return { cdu: g._id, titulo_es: d?.titulo_es || null, titulo_en: d?.titulo_en || null, documentos: g.n };
    });

    // ── Defectos (faltas a vigilar) ───────────────────────────────────────────
    const ausente = (campo) => ({ $or: [{ [campo]: { $exists: false } }, { [campo]: null }, { [campo]: '' }] });
    const CONSULTAS_DEFECTOS = {
        libros_sin_isbn:  { tipo_recurso: 'libro', ...ausente('isbn') },
        // Identificación ambigua: varias ediciones posibles guardadas en el doc, a la espera de que elijas una.
        edicion_por_elegir: { 'ediciones_candidatas.0': { $exists: true }, isbn_provisional: { $ne: true } },
        isbn_provisional: { isbn_provisional: true },
        isbn_dudoso: { isbn_dudoso: true },
        // LIBROS sin autor (solo libros, no revistas: la identidad de una revista es su cabecera/ISSN, no un autor).
        libros_sin_autor: { tipo_recurso: 'libro', $or: [{ autores: { $exists: false } }, { autores: { $size: 0 } }] },
        sin_hash:         ausente('hash_contenido'),
        sin_portada:      ausente('portada'),
        cdu_generica:     { cdu: { $in: ['00', '0', '000'] } },
        pendientes:       { estado_verificacion: 'pendiente' },
        sin_coleccion:    ausente('coleccion'),
    };
    const nombres = Object.keys(CONSULTAS_DEFECTOS);
    const defectos = Object.fromEntries(nombres.map((k) => [k, 0]));

    // ── Anomalías de obras multivolumen (a vigilar en ejecuciones desatendidas) ──
    // "obras incompletas" es esperable (hay obras que llegan a medias); pero revision_requerida y
    // los tomos sin número señalan que algo se guardó "desordenado" para NO perderlo → revisar.
    const anomalias = { obras_total: 0, obras_incompletas: 0, obras_revision: 0, tomos_sin_numero: 0, docs_revision: 0, obras_revision_detalle: [] };
    if (conDefectos) {
        const valores = await Promise.all(nombres.map((k) => col.countDocuments(f(CONSULTAS_DEFECTOS[k]))));
        nombres.forEach((k, i) => { defectos[k] = valores[i]; });
        const obrasCol = db.collection('obras');
        const sinObrasOcultas = ocultarNsfw ? { nsfw: { $ne: true } } : {};
        const [obrasRevision, obrasTotal, obrasIncompletas, tomosSinNumero, docsRevision] = await Promise.all([
            obrasCol.find({ revision_requerida: true, ...sinObrasOcultas }, { projection: { titulo: 1, isbn_obra: 1, total_volumenes: 1, volumenes_presentes: 1 } }).toArray(),
            obrasCol.countDocuments(sinObrasOcultas),
            obrasCol.countDocuments({ completa: false, ...sinObrasOcultas }),
            obrasCol.countDocuments({ 'volumenes_sin_numero.0': { $exists: true }, ...sinObrasOcultas }),
            col.countDocuments(f({ revision_requerida: true })),
        ]);
        Object.assign(anomalias, {
            obras_total: obrasTotal,
            obras_incompletas: obrasIncompletas,
            obras_revision: obrasRevision.length,
            tomos_sin_numero: tomosSinNumero,
            docs_revision: docsRevision,
            obras_revision_detalle: obrasRevision.map(o => ({
                titulo: o.titulo, isbn_obra: o.isbn_obra || null,
                tomos: `${o.volumenes_presentes || 0}/${o.total_volumenes || '?'}`,
            })),
        });
    }

    return {
        generado: new Date().toISOString(),
        total,
        libros: tipos.libro || 0,
        revistas_total: tipos.revista || 0,
        revistas,
        cdu: { distintos: cduDetalle.length, detalle: cduDetalle },
        colecciones: await db.collection('colecciones').countDocuments(ocultarNsfw ? { nsfw: { $ne: true } } : {}),
        defectos,
        anomalias,
    };
}
