/**
 * REFERENCIAS COLGANTES (encargo 25 de BiblioLud, «sección Z»): lo que todavía apunta a una obra, una colección, un
 * autor, una editorial o un documento que YA NO EXISTE.
 *
 * Desde el encargo 16 toda entidad que sale de la base pasa por utils/retirar-grupo.js (copia archivada + mover o
 * soltar lo que la nombra). Lo anterior a ese arreglo —borrados sueltos del panel, scripts de reorganización— dejó
 * referencias a nada: obras cuya serie se disolvió, fichas archivadas al unir versiones cuyo principal se fundió
 * después en otro, selecciones con documentos que ya no están… Este módulo las ENCUENTRA, dice adónde fue a parar
 * cada cosa cuando consta, y aplica el arreglo caso a caso. Lo usa scripts/referencias-colgantes.js.
 *
 * Reglas (las del encargo):
 *   · REAPUNTAR siempre que conste el destino: una fusión archivada (`retirada.fundida_en` / `fundido_en`, siguiendo
 *     la cadena), una redirección de documentos (`redirecciones`, también en cadena), el nombre de la retirada
 *     guardado como nombre alternativo de una viva (`obras.titulos_alt`, `colecciones.nombres_alt`,
 *     `nombres_alternativos`), o —para una obra o colección sin destino— la serie / editorial de la mayoría de sus
 *     miembros. Nunca por un nombre que solo se PARECE: dos series pueden llamarse igual.
 *   · Sin destino: SOLTAR la referencia (quitar el campo, nada más) donde soltarla no pierde nada que no esté en el
 *     diario; MARCAR `huerfana` las fichas de lectura de grupo (nunca se tocan sus notas ni se borran: encargo 18);
 *     REVISAR (no se toca, solo se informa) donde soltar quitaría un dato del libro (su autor, su editorial) o la
 *     decisión es del propietario (la obra está archivada y se podría restaurar).
 *   · NADA SE BORRA: ni fichas de lectura, ni obras, ni documentos. Solo cambian campos, y cada cambio va al diario
 *     con el valor que tenía (deshacer).
 *
 * Referenciadores revisados (Z-1): biblioteca (obra, coleccion, colecciones_adicionales[].coleccion, autores[],
 * contribuciones[].persona, editorial, documentos_fusionados[].ficha.{obra,coleccion}); obras (coleccion, editorial,
 * volumenes[]._id, volumenes_sin_numero[], numeros[]._id, numeros_sin_fecha[]); colecciones (editorial, numeros[]._id,
 * numeros_sin_fecha[]); fichas_lectura (ref de documento/obra/colección/selección); selecciones (docs[]);
 * biblioteca_fusionados (principal, ficha.{obra,coleccion,autores,contribuciones,editorial}); redirecciones (a);
 * enlaces (objetivo; solo informativo).
 */
import { ObjectId, BSON } from 'mongodb';
import { sigueIgual } from './guion-seco.js';
import { registrarVolumenEnObra } from './obras.js';
import { recontarRefsDeDocs } from './recuentos-entidades.js';
import { reindexarDocs } from './indice-busqueda.js';
import { nsfwAlEntrar } from './nsfw-herencia.js';

const MAYORIA = 0.6;

// Colección de la base de cada clase de entidad, y el campo de su nombre.
const COL_ENTIDAD = { obra: 'obras', coleccion: 'colecciones', autor: 'autores', editorial: 'editoriales', documento: 'biblioteca', seleccion: 'selecciones' };
const ARCHIVO_ENTIDAD = { obra: 'obras_retiradas', coleccion: 'colecciones_retiradas', autor: 'autores_retirados', editorial: 'editoriales_retiradas' };
const CAMPO_NOMBRE = { obra: 'titulo', coleccion: 'nombre', autor: 'nombre', editorial: 'nombre', documento: 'titulo', seleccion: 'nombre' };
const NOMBRE_ENTIDAD = { obra: 'obra', coleccion: 'colección', autor: 'autor', editorial: 'editorial', documento: 'documento', seleccion: 'selección' };

// Lo que hace de un documento miembro de su obra / colección (lo mismo que suelta «Deshacer» en el panel,
// gestion-grupos·PERTENENCIA_*), salvo `isbn_obra`: es un identificador del libro y no se pierde.
const PERTENENCIA_OBRA = ['obra', 'obra_titulo', 'volumen_numero', 'volumen_titulo'];
const PERTENENCIA_COLECCION = ['coleccion', 'coleccion_nombre', 'clave_numero', 'coleccion_numero', 'coleccion_numero_auto'];
// …y en una ficha archivada (biblioteca_fusionados / documentos_fusionados), como retirar-grupo·moverReferenciasGrupo.
const PERTENENCIA_OBRA_ARCHIVADA = ['obra', 'obra_titulo', 'volumen_numero', 'volumen_titulo', 'isbn_obra'];
const PERTENENCIA_COLECCION_ARCHIVADA = PERTENENCIA_COLECCION;

const txt = (v) => (v == null ? null : String(v));
const esId = (v) => v instanceof ObjectId || (v && v._bsontype === 'ObjectId');
const oid = (s) => (esId(s) ? s : new ObjectId(String(s)));
const mismo = (a, b) => a != null && b != null && String(a) === String(b);

/** Valor de una ruta con puntos («ficha.obra») en un documento. */
function valorEn(doc, ruta) {
    return ruta.split('.').reduce((v, k) => (v == null ? undefined : v[k]), doc);
}

// ─── Contexto: qué existe, qué se archivó y adónde fue ──────────────────────────────────────────────────────────

/**
 * Carga los ids vivos de cada entidad, las copias archivadas (nombre + destino de la fusión) y las redirecciones.
 * Solo LEE. `onFase(texto, total)` / `onPaso()` para la barra de progreso.
 */
export async function cargarContexto(db, { onFase = () => {}, onPaso = () => {} } = {}) {
    const ctx = { vivos: {}, archivo: {}, redir: new Map(), hayEnlaces: false, cacheNombre: new Map(), cacheDocsFus: new Map() };
    for (const [clase, col] of Object.entries(COL_ENTIDAD)) {
        const total = await db.collection(col).estimatedDocumentCount().catch(() => 0);
        onFase(`ids de ${col}`, total);
        const set = new Set();
        for await (const d of db.collection(col).find({}, { projection: { _id: 1 } })) { set.add(String(d._id)); onPaso(); }
        ctx.vivos[clase] = set;
    }
    for (const [clase, col] of Object.entries(ARCHIVO_ENTIDAD)) {
        const total = await db.collection(col).estimatedDocumentCount().catch(() => 0);
        onFase(`archivo ${col}`, total);
        const mapa = new Map();
        const proy = { _id_original: 1, [CAMPO_NOMBRE[clase]]: 1, retirada: 1 };
        for await (const r of db.collection(col).find({}, { projection: proy })) {
            onPaso();
            if (!r._id_original) continue;
            mapa.set(String(r._id_original), {
                nombre: r[CAMPO_NOMBRE[clase]] || null,
                fundida_en: txt(r.retirada?.fundida_en || r.retirada?.fundido_en),
                motivo: r.retirada?.motivo || null,
                origen: r.retirada?.origen || null,
            });
        }
        ctx.archivo[clase] = mapa;
    }
    const totalRed = await db.collection('redirecciones').estimatedDocumentCount().catch(() => 0);
    onFase('redirecciones', totalRed);
    for await (const r of db.collection('redirecciones').find({}, { projection: { a: 1 } })) {
        onPaso();
        if (r.a) ctx.redir.set(String(r._id), String(r.a));
    }
    ctx.hayEnlaces = (await db.listCollections({ name: 'enlaces' }, { nameOnly: true }).toArray()).length > 0;
    return ctx;
}

const vivo = (ctx, clase, id) => !!id && ctx.vivos[clase]?.has(String(id));

/** Nombre de una entidad VIVA (cacheado). */
async function nombreVivo(db, ctx, clase, id) {
    const k = `${clase}:${id}`;
    if (ctx.cacheNombre.has(k)) return ctx.cacheNombre.get(k);
    const campo = CAMPO_NOMBRE[clase];
    const e = await db.collection(COL_ENTIDAD[clase]).findOne({ _id: oid(id) }, { projection: { [campo]: 1 } }).catch(() => null);
    const n = e?.[campo] || null;
    ctx.cacheNombre.set(k, n);
    return n;
}

/**
 * El nombre que tenía una entidad que ya no existe: el de su copia archivada; si no hay copia, el que el
 * referenciador guardaba copiado (`obra_titulo`, `coleccion_nombre`…); para un documento, el de su ficha archivada
 * al fundirlo. @returns {{nombre, fuente}|{nombre:null}}
 */
async function nombreConocido(db, ctx, clase, id, copia = null) {
    const a = ctx.archivo[clase]?.get(String(id));
    if (a?.nombre) return { nombre: a.nombre, fuente: `copia en ${ARCHIVO_ENTIDAD[clase]}` };
    if (copia) return { nombre: copia, fuente: 'nombre copiado en la ficha' };
    if (clase === 'obra' || clase === 'coleccion') {
        // Sin copia archivada: el nombre que guardaba copiado alguno de sus miembros (o una versión archivada).
        const k = `${clase}:${id}`;
        if (!ctx.cacheNombre.has(`muerta:${k}`)) {
            const campo = clase === 'obra' ? 'obra' : 'coleccion';
            const campoNombre = clase === 'obra' ? 'obra_titulo' : 'coleccion_nombre';
            const filtro = { [campo]: oid(id), [campoNombre]: { $type: 'string' } };
            const m = await db.collection('biblioteca').findOne(filtro, { projection: { [campoNombre]: 1 } }).catch(() => null);
            let n = m?.[campoNombre] ? { nombre: m[campoNombre], fuente: 'nombre copiado en sus miembros' } : null;
            if (!n) {
                const f = await db.collection('biblioteca_fusionados').findOne({ [`ficha.${campo}`]: oid(id) }, { projection: { [`ficha.${campoNombre}`]: 1 } }).catch(() => null);
                if (f?.ficha?.[campoNombre]) n = { nombre: f.ficha[campoNombre], fuente: 'nombre copiado en una ficha archivada' };
            }
            ctx.cacheNombre.set(`muerta:${k}`, n);
        }
        const n = ctx.cacheNombre.get(`muerta:${k}`);
        if (n) return n;
    }
    if (clase === 'documento') {
        if (!ctx.cacheDocsFus.has(String(id))) {
            const f = await db.collection('biblioteca_fusionados').findOne({ _id: oid(id) }, { projection: { 'ficha.titulo': 1 } }).catch(() => null);
            ctx.cacheDocsFus.set(String(id), f?.ficha?.titulo || null);
        }
        const t = ctx.cacheDocsFus.get(String(id));
        if (t) return { nombre: t, fuente: 'ficha archivada en biblioteca_fusionados' };
    }
    return { nombre: null, fuente: null };
}

/** Sigue una cadena (fusión archivada o redirección) hasta una entidad viva. */
function seguirCadena(ctx, clase, id) {
    const vistos = new Set();
    let actual = String(id);
    while (!vivo(ctx, clase, actual)) {
        if (vistos.has(actual)) return null;
        vistos.add(actual);
        const sig = clase === 'documento' ? ctx.redir.get(actual) : ctx.archivo[clase]?.get(actual)?.fundida_en;
        if (!sig) return null;
        actual = String(sig);
    }
    return actual === String(id) ? null : actual;
}

const CAMPO_ALT = { obra: 'titulos_alt', coleccion: 'nombres_alt', autor: 'nombres_alternativos', editorial: 'nombres_alternativos' };
const nfc = (t) => String(t ?? '').normalize('NFC');

/**
 * La ÚNICA entidad viva que se llama EXACTAMENTE `nombre` (byte a byte tras NFC: «Crítica» ≠ «Critica», «José Pérez» ≠
 * «Jose Perez») en su nombre alternativo — o, con `tambienNombre`, también en su nombre. La unicidad se mide contra
 * nombres Y alternativos de todas las vivas: si otra se llama igual (o lo tiene de alternativo), no hay destino.
 * Encargo 28, AC-5: antes se buscaba con la colación (sin acentos ni mayúsculas) y solo entre los alternativos, así que
 * un tomo de Borges de «Obras completas» acababa en «Sigmund Freud. Obras» aunque otra obra viva se llamara así.
 * @returns {Promise<string|null>} id
 */
async function unicaPorNombre(db, clase, nombre, { tambienNombre = false } = {}) {
    const campoAlt = CAMPO_ALT[clase];
    if (!nombre || !campoAlt) return null;
    const campoNombre = CAMPO_NOMBRE[clase];
    const exacto = nfc(nombre);
    // Las dos formas de escribir lo mismo en Unicode (compuesta y descompuesta), y nada más.
    const formas = [...new Set([exacto, exacto.normalize('NFD'), String(nombre)])];
    const filas = await db.collection(COL_ENTIDAD[clase]).find(
        { $or: [{ [campoAlt]: { $in: formas } }, { [campoNombre]: { $in: formas } }] },
        { projection: { _id: 1, [campoNombre]: 1, [campoAlt]: 1 }, limit: 20 },
    ).toArray().catch(() => []);
    const porNombre = [], porAlt = [];
    for (const f of filas) {
        if (nfc(f[campoNombre]) === exacto) porNombre.push(f);
        else if ((Array.isArray(f[campoAlt]) ? f[campoAlt] : [f[campoAlt]]).some((a) => nfc(a) === exacto)) porAlt.push(f);
    }
    const todas = [...porNombre, ...porAlt];
    if (todas.length !== 1) return null;   // ninguna, o dos que se llaman igual: no se elige
    if (!tambienNombre && !porAlt.length) return null;
    return String(todas[0]._id);
}

/**
 * ¿Lo corrobora algún identificador? El referenciador (la ficha, obra o colección que apuntaba a la muerta) y el
 * destino propuesto tienen que compartir algo más que el nombre: el ISBN de la obra, el ISSN, la editorial o un autor
 * de sus libros (encargo 28, AC-5). Solo para obras y colecciones; autores y editoriales no tienen con qué.
 */
async function corroboraDestino(db, clase, destId, caso) {
    if (clase !== 'obra' && clase !== 'coleccion') return false;
    const dest = await db.collection(COL_ENTIDAD[clase]).findOne({ _id: oid(destId) }, { projection: { editorial: 1, isbn_obra: 1, issn: 1 } }).catch(() => null);
    const ref = await db.collection(caso.coleccion).findOne({ _id: oid(caso._id) }, { projection: { autores: 1, editorial: 1, isbn_obra: 1, issn: 1, coleccion_issn: 1 } }).catch(() => null);
    if (!dest || !ref) return false;
    if (dest.isbn_obra && ref.isbn_obra && String(dest.isbn_obra) === String(ref.isbn_obra)) return true;
    if (dest.issn && [ref.issn, ref.coleccion_issn].some((x) => x && String(x) === String(dest.issn))) return true;
    if (dest.editorial && ref.editorial && mismo(dest.editorial, ref.editorial)) return true;
    // Un autor en común: el de la ficha, o los de los libros de la obra/colección que apuntaba.
    let autores = Array.isArray(ref.autores) ? ref.autores.filter(esId) : [];
    if (!autores.length && (caso.coleccion === 'obras' || caso.coleccion === 'colecciones')) {
        const campo = caso.coleccion === 'obras' ? 'obra' : 'coleccion';
        const miembros = await db.collection('biblioteca').find({ [campo]: oid(caso._id) }, { projection: { autores: 1 }, limit: 200 }).toArray().catch(() => []);
        autores = miembros.flatMap((m) => (Array.isArray(m.autores) ? m.autores.filter(esId) : []));
    }
    if (!autores.length) return false;
    const campoDest = clase === 'obra' ? 'obra' : 'coleccion';
    return !!(await db.collection('biblioteca').findOne({ [campoDest]: oid(destId), autores: { $in: autores } }, { projection: { _id: 1 } }).catch(() => null));
}

/**
 * Adónde fue a parar una entidad que ya no existe, si consta: {id, via, base} o null. `base` dice de qué salió la
 * decisión, para volver a mirarla antes de aplicar (AC-9).
 *   documentos: redirección (en cadena);
 *   obras/colecciones/autores/editoriales: fusión archivada (en cadena) → «fundida en «X»» del motivo de la copia
 *   (colecciones de scripts antiguos que no guardaban el id) → su nombre registrado como alternativo de una viva, con
 *   un identificador que lo corrobore → (personas) la misma grafía exacta, si solo hay una.
 * `soloRegistrado` (--solo-destino-registrado): solo la cadena de fusiones/redirecciones; nada por nombre (AC-5).
 */
async function destinoDe(db, ctx, clase, id, nombre, { soloRegistrado = false, caso = null } = {}) {
    const porCadena = seguirCadena(ctx, clase, id);
    if (porCadena) return { id: porCadena, via: clase === 'documento' ? 'redirección' : 'fusión archivada', base: { tipo: 'cadena' } };
    if (soloRegistrado || clase === 'documento' || clase === 'seleccion') return null;
    const motivo = ctx.archivo[clase]?.get(String(id))?.motivo || '';
    const m = /fundid[ao] en «(.+?)»/.exec(motivo);
    if (m) {
        const porMotivo = await unicaPorNombre(db, clase, m[1], { tambienNombre: true });
        if (porMotivo) return { id: porMotivo, via: `fundida en «${m[1]}» (copia archivada)`, base: { tipo: 'nombre', nombre: m[1], tambienNombre: true } };
    }
    const porAlt = await unicaPorNombre(db, clase, nombre);
    if (porAlt && caso && await corroboraDestino(db, clase, porAlt, caso)) {
        return { id: porAlt, via: 'su nombre consta como alternativo de esta (y lo corrobora un identificador)', base: { tipo: 'nombre', nombre, tambienNombre: false, corroborar: true } };
    }
    if (clase === 'autor') {
        const porNombre = await unicaPorNombre(db, clase, nombre, { tambienNombre: true });
        if (porNombre) return { id: porNombre, via: 'misma grafía exacta (única)', base: { tipo: 'nombre', nombre, tambienNombre: true } };
    }
    return null;
}

/**
 * La entidad viva (serie o editorial) de la MAYORÍA (≥60 %) de TODOS los miembros de una obra/colección — no solo de
 * los que tienen una — y al menos de 2 (o del único, si tiene uno solo). Encargo 28, AC-7: una obra de 10 tomos con
 * uno solo en una serie ajena se reapuntaba a ella como «1 de 1 de sus tomos». `esVivo(id)` dice si el candidato
 * existe (del contexto al buscar; de la base al volver a mirar). @returns {{id, via, base}|null}
 */
async function deLaMayoria(db, { campoMiembro, idGrupo, clase, esVivo }) {
    const campo = clase === 'coleccion' ? 'coleccion' : 'editorial';
    const [filas, total] = await Promise.all([
        db.collection('biblioteca').aggregate([
            { $match: { [campoMiembro]: oid(idGrupo), [campo]: { $type: 'objectId' } } },
            { $group: { _id: `$${campo}`, n: { $sum: 1 } } },
            { $sort: { n: -1 } },
        ]).toArray().catch(() => []),
        db.collection('biblioteca').countDocuments({ [campoMiembro]: oid(idGrupo) }).catch(() => 0),
    ]);
    const vivas = [];
    for (const f of filas) if (await esVivo(f._id)) vivas.push(f);
    if (!vivas.length || !total) return null;
    const { n } = vivas[0];
    if (n / total < MAYORIA) return null;
    if (n < 2 && total > 1) return null;
    const que = campoMiembro === 'obra' ? 'tomos' : 'miembros';
    return { id: String(vivas[0]._id), via: `la de ${n} de ${total} de sus ${que}`, base: { tipo: 'mayoria', n, total } };
}

/** ¿La casilla del tomo `d` en la obra `destId` la ocupa OTRO documento que existe? (AC-6) → su id, o null. */
async function casillaOcupada(db, d, destId) {
    const numero = Number(d.volumen_numero);
    if (!Number.isInteger(numero) || numero < 1) return null;
    const obra = await db.collection('obras').findOne({ _id: oid(destId) }, { projection: { volumenes: 1 } }).catch(() => null);
    const v = (obra?.volumenes || []).find((x) => x && Number(x.numero) === numero && x._id && !mismo(x._id, d._id));
    if (!v) return null;
    return (await db.collection('biblioteca').countDocuments({ _id: v._id }, { limit: 1 })) ? String(v._id) : null;
}

// ─── Tipos de caso ──────────────────────────────────────────────────────────────────────────────────────────────
//
// Cada tipo dice: en qué colección está el referenciador (`col`), qué campos leer (`proy`), qué referencias
// encuentra en una ficha (`refs` → [{ref, clase, copia?}] — lo mismo se usa al buscar y al volver a mirar antes de
// aplicar), qué hacer sin destino (`sinDestino`) y cómo queda la ficha (`cambiar(doc, ref, destino)` → {set, unset}
// sobre la ficha ACTUAL, para que dos casos en la misma ficha se apliquen uno tras otro sin pisarse).

/** Reescribe una lista de ids: `ref` pasa a `dest` (sin repetir) o sale. */
function listaReapuntada(lista, ref, dest) {
    const out = [];
    for (const x of lista || []) {
        const v = mismo(x, ref) ? (dest ? oid(dest) : null) : x;
        if (v && !out.some((y) => mismo(y, v))) out.push(v);
    }
    return out;
}

/** Inventario de una obra tras quitar o cambiar un tomo: casillas, presentes y «completa». */
function inventarioObra(doc, ref, destino) {
    // Si el documento de destino ya ocupa otra casilla, esta se queda vacía (no se repite un tomo).
    const yaEsta = destino && [...(doc.volumenes || []).map((v) => v?._id), ...(doc.volumenes_sin_numero || []),
        ...(doc.numeros || []).map((n) => n?._id), ...(doc.numeros_sin_fecha || [])].some((x) => mismo(x, destino));
    const dest = yaEsta ? null : destino;
    const volumenes = (doc.volumenes || []).map((v) => (v && mismo(v._id, ref) ? { ...v, _id: dest ? oid(dest) : null } : v));
    const sin = listaReapuntada(doc.volumenes_sin_numero, ref, dest);
    const ids = new Set();
    for (const v of volumenes) if (v?._id) ids.add(String(v._id));
    const set = { volumenes, volumenes_sin_numero: sin, volumenes_presentes: ids.size };
    const total = volumenes.length;
    set.completa = total > 0 && ids.size === total && sin.length === 0;
    if (doc.numeros || doc.numeros_sin_fecha) {
        const numeros = (doc.numeros || []).map((n) => (n && mismo(n._id, ref) ? (dest ? { ...n, _id: oid(dest) } : null) : n)).filter(Boolean);
        set.numeros = numeros;
        set.numeros_sin_fecha = listaReapuntada(doc.numeros_sin_fecha, ref, dest);
        set.numeros_presentes = numeros.length;
    }
    return set;
}

/** Inventario de una cabecera tras quitar o cambiar un número. */
function inventarioColeccion(doc, ref, destino) {
    const yaEsta = destino && [...(doc.numeros || []).map((n) => n?._id), ...(doc.numeros_sin_fecha || [])].some((x) => mismo(x, destino));
    const dest = yaEsta ? null : destino;
    const numeros = (doc.numeros || []).map((n) => (n && mismo(n._id, ref) ? (dest ? { ...n, _id: oid(dest) } : null) : n)).filter(Boolean);
    return { numeros, numeros_presentes: numeros.length, numeros_sin_fecha: listaReapuntada(doc.numeros_sin_fecha, ref, dest) };
}

/** Elemento de `documentos_fusionados` con su obra/colección reapuntada o soltada. */
function fusionadoInterno(doc, ref, dest, destNombre, esObra) {
    const lista = (doc.documentos_fusionados || []).map((f) => {
        const ficha = f?.ficha;
        if (!ficha || !mismo(esObra ? ficha.obra : ficha.coleccion, ref)) return f;
        const nueva = { ...ficha };
        if (dest) {
            if (esObra) { nueva.obra = oid(dest); if (destNombre) nueva.obra_titulo = destNombre; }
            else { nueva.coleccion = oid(dest); if (destNombre) nueva.coleccion_nombre = destNombre; }
        } else {
            for (const k of (esObra ? PERTENENCIA_OBRA_ARCHIVADA : PERTENENCIA_COLECCION_ARCHIVADA)) delete nueva[k];
        }
        return { ...f, ficha: nueva };
    });
    return { set: { documentos_fusionados: lista }, unset: [] };
}

export const TIPOS = [
    // ── biblioteca ──
    {
        tipo: 'doc-obra', etiqueta: 'documentos con su obra borrada', col: 'biblioteca', proy: { obra: 1, obra_titulo: 1, volumen_numero: 1 },
        refs: (d) => (esId(d.obra) ? [{ ref: String(d.obra), clase: 'obra', copia: d.obra_titulo }] : []),
        // Un tomo con la obra borrada pero ARCHIVADA: lo natural sería restaurar la obra (decide el propietario).
        sinDestino: (ctx, r) => (ctx.archivo.obra.has(r.ref) ? ['revisar', 'la obra está archivada en obras_retiradas: restaurarla o soltar el tomo lo decides tú'] : ['soltar']),
        cambiar: (d, ref, dest, destNombre) => (dest
            ? { set: { obra: oid(dest), ...(destNombre ? { obra_titulo: destNombre } : {}) }, unset: [] }
            : { set: {}, unset: PERTENENCIA_OBRA.filter((k) => d[k] !== undefined) }),
        // AC-6: si en la obra de destino su casilla ya es de OTRO tomo que existe, se mira a mano (no se desplaza a nadie).
        frenoDestino: async (db, d, dest) => {
            const otro = await casillaOcupada(db, d, dest);
            return otro ? ['revisar', `en la obra de destino la casilla ${d.volumen_numero} ya es del documento ${otro}: decide tú cuál es`] : null;
        },
        despues: async (db, d, ref, dest) => { if (dest) await registrarVolumenEnObra(db, oid(dest), d.volumen_numero ?? null, d._id); },
        // Lo que `despues` toca en la entidad de destino: va al diario con su valor anterior, para poder deshacerlo (AC-6).
        tocaEnDestino: { coleccion: 'obras', rutas: ['volumenes', 'volumenes_sin_numero', 'volumenes_presentes', 'total_volumenes', 'completa', 'revision_requerida', 'fecha_actualizacion'] },
        seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-coleccion', etiqueta: 'documentos con su colección borrada', col: 'biblioteca', proy: { coleccion: 1, coleccion_nombre: 1, tipo_recurso: 1 },
        refs: (d) => (esId(d.coleccion) ? [{ ref: String(d.coleccion), clase: 'coleccion', copia: d.coleccion_nombre }] : []),
        sinDestino: (ctx, r) => (ctx.archivo.coleccion.has(r.ref) ? ['revisar', 'la colección está archivada en colecciones_retiradas: restaurarla o soltar el documento lo decides tú'] : ['soltar']),
        // Un NÚMERO de revista reapuntado tendría que entrar en el inventario de su cabecera: eso, desde el panel.
        conDestino: (d) => (d.tipo_recurso === 'revista' ? ['revisar', 'es un número de revista: reapúntalo desde el panel (Agrupar), que lo registra en la cabecera'] : null),
        cambiar: (d, ref, dest, destNombre) => (dest
            ? { set: { coleccion: oid(dest), ...(destNombre ? { coleccion_nombre: destNombre } : {}) }, unset: [] }
            : { set: {}, unset: PERTENENCIA_COLECCION.filter((k) => d[k] !== undefined) }),
        seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-coleccion-adicional', etiqueta: 'colecciones de otras versiones (colecciones_adicionales) borradas', col: 'biblioteca', proy: { colecciones_adicionales: 1, coleccion: 1 },
        refs: (d) => (Array.isArray(d.colecciones_adicionales) ? d.colecciones_adicionales.filter((c) => esId(c?.coleccion)).map((c) => ({ ref: String(c.coleccion), clase: 'coleccion', copia: c.coleccion_nombre })) : []),
        sinDestino: () => ['soltar'],
        // Sin destino se quita solo el id: el nombre y el número de la serie de esa versión se quedan como dato.
        cambiar: (d, ref, dest, destNombre) => {
            const lista = [];
            for (const c of d.colecciones_adicionales || []) {
                if (!c || !mismo(c.coleccion, ref)) { lista.push(c); continue; }
                if (!dest) { const { coleccion, ...resto } = c; lista.push(resto); continue; }
                // La de destino ya es la colección del documento o ya está en la lista: el elemento sobra.
                if (mismo(d.coleccion, dest) || (d.colecciones_adicionales || []).some((o) => o !== c && mismo(o?.coleccion, dest))) continue;
                lista.push({ ...c, coleccion: oid(dest), ...(destNombre ? { coleccion_nombre: destNombre } : {}) });
            }
            return { set: { colecciones_adicionales: lista }, unset: [] };
        },
        seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-autor', etiqueta: 'documentos con un autor borrado', col: 'biblioteca', proy: { autores: 1, contribuciones: 1, editorial: 1 },
        refs: (d) => (Array.isArray(d.autores) ? d.autores.filter(esId).map((a) => ({ ref: String(a), clase: 'autor' })) : []),
        // Quitar el autor de un libro es perder un dato: sin destino, a mano.
        sinDestino: () => ['revisar', 'quitarlo dejaría el libro sin ese autor: corrígelo a mano (el nombre que tenía va en el informe)'],
        cambiar: (d, ref, dest) => ({ set: { autores: listaReapuntada(d.autores, ref, dest) }, unset: [] }),
        recontar: true, seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-colaborador', etiqueta: 'documentos con un colaborador (contribuciones) borrado', col: 'biblioteca', proy: { autores: 1, contribuciones: 1, editorial: 1 },
        refs: (d) => (Array.isArray(d.contribuciones) ? d.contribuciones.filter((c) => esId(c?.persona)).map((c) => ({ ref: String(c.persona), clase: 'autor' })) : []),
        sinDestino: () => ['revisar', 'quitarlo dejaría el libro sin ese colaborador: corrígelo a mano'],
        cambiar: (d, ref, dest) => {
            const lista = [];
            for (const c of d.contribuciones || []) {
                const v = c && mismo(c.persona, ref) ? { ...c, persona: oid(dest) } : c;
                if (!lista.some((o) => mismo(o?.persona, v?.persona) && (o?.rol || null) === (v?.rol || null))) lista.push(v);
            }
            return { set: { contribuciones: lista }, unset: [] };
        },
        recontar: true, seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-editorial', etiqueta: 'documentos con su editorial borrada', col: 'biblioteca', proy: { autores: 1, contribuciones: 1, editorial: 1 },
        refs: (d) => (esId(d.editorial) ? [{ ref: String(d.editorial), clase: 'editorial' }] : []),
        sinDestino: () => ['revisar', 'quitarla dejaría el libro sin editorial: corrígela a mano'],
        cambiar: (d, ref, dest) => ({ set: { editorial: oid(dest) }, unset: [] }),
        recontar: true, seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-fusionado-obra', etiqueta: 'fichas fundidas dentro de un documento (documentos_fusionados) con la obra borrada', col: 'biblioteca', proy: { documentos_fusionados: 1 },
        refs: (d) => (d.documentos_fusionados || []).filter((f) => esId(f?.ficha?.obra)).map((f) => ({ ref: String(f.ficha.obra), clase: 'obra', copia: f.ficha.obra_titulo })),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest, destNombre) => fusionadoInterno(d, ref, dest, destNombre, true),
        seleccion: (d) => [d._id],
    },
    {
        tipo: 'doc-fusionado-coleccion', etiqueta: 'fichas fundidas dentro de un documento (documentos_fusionados) con la colección borrada', col: 'biblioteca', proy: { documentos_fusionados: 1 },
        refs: (d) => (d.documentos_fusionados || []).filter((f) => esId(f?.ficha?.coleccion)).map((f) => ({ ref: String(f.ficha.coleccion), clase: 'coleccion', copia: f.ficha.coleccion_nombre })),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest, destNombre) => fusionadoInterno(d, ref, dest, destNombre, false),
        seleccion: (d) => [d._id],
    },

    // ── obras ──
    {
        tipo: 'obra-coleccion', etiqueta: 'obras cuya serie (colección) ya no existe', col: 'obras', proy: { titulo: 1, coleccion: 1 },
        refs: (d) => (esId(d.coleccion) ? [{ ref: String(d.coleccion), clase: 'coleccion' }] : []),
        mayoria: { campoMiembro: 'obra', clase: 'coleccion' },
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest) => (dest ? { set: { coleccion: oid(dest) }, unset: [] } : { set: {}, unset: ['coleccion'] }),
        seleccion: 'miembros-obra',
    },
    {
        tipo: 'obra-editorial', etiqueta: 'obras cuya editorial ya no existe', col: 'obras', proy: { titulo: 1, editorial: 1 },
        refs: (d) => (esId(d.editorial) ? [{ ref: String(d.editorial), clase: 'editorial' }] : []),
        mayoria: { campoMiembro: 'obra', clase: 'editorial' },
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest) => (dest ? { set: { editorial: oid(dest) }, unset: [] } : { set: {}, unset: ['editorial'] }),
        seleccion: 'miembros-obra',
    },
    {
        tipo: 'obra-tomo', etiqueta: 'casillas del inventario de una obra con un tomo que ya no existe', col: 'obras',
        proy: { titulo: 1, volumenes: 1, volumenes_sin_numero: 1, numeros: 1, numeros_sin_fecha: 1 },
        refs: (d) => [
            ...(d.volumenes || []).filter((v) => esId(v?._id)).map((v) => v._id),
            ...(d.volumenes_sin_numero || []).filter(esId),
            ...(d.numeros || []).filter((n) => esId(n?._id)).map((n) => n._id),
            ...(d.numeros_sin_fecha || []).filter(esId),
        ].map((id) => ({ ref: String(id), clase: 'documento' })),
        // El documento al que redirige solo vale si es tomo de ESTA obra.
        destinoValido: (dest, d) => mismo(dest.obra, d._id),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest) => ({ set: inventarioObra(d, ref, dest), unset: [] }),
        seleccion: (d, ref, dest) => (dest ? [oid(dest)] : []),
    },

    // ── colecciones ──
    {
        tipo: 'coleccion-editorial', etiqueta: 'colecciones cuya editorial ya no existe', col: 'colecciones', proy: { nombre: 1, editorial: 1 },
        refs: (d) => (esId(d.editorial) ? [{ ref: String(d.editorial), clase: 'editorial' }] : []),
        mayoria: { campoMiembro: 'coleccion', clase: 'editorial' },
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest) => (dest ? { set: { editorial: oid(dest) }, unset: [] } : { set: {}, unset: ['editorial'] }),
        seleccion: 'miembros-coleccion',
    },
    {
        tipo: 'coleccion-numero', etiqueta: 'números del inventario de una cabecera que ya no existen', col: 'colecciones',
        proy: { nombre: 1, numeros: 1, numeros_sin_fecha: 1 },
        refs: (d) => [
            ...(d.numeros || []).filter((n) => esId(n?._id)).map((n) => n._id),
            ...(d.numeros_sin_fecha || []).filter(esId),
        ].map((id) => ({ ref: String(id), clase: 'documento' })),
        destinoValido: (dest, d) => mismo(dest.coleccion, d._id),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest) => ({ set: inventarioColeccion(d, ref, dest), unset: [] }),
        seleccion: (d, ref, dest) => (dest ? [oid(dest)] : []),
    },

    // ── fichas de lectura (se conservan SIEMPRE: encargo 18) ──
    {
        tipo: 'nota-grupo', etiqueta: 'fichas de lectura de una obra, colección o selección que ya no existe', col: 'fichas_lectura',
        proy: { ambito: 1, ref: 1, huerfana: 1, titulo_ficha: 1, creada_por: 1 },
        // Las ya marcadas huérfanas están atendidas (se ven así en el panel y en BiblioLud): no son caso.
        refs: (d) => (['obra', 'coleccion', 'seleccion'].includes(d.ambito) && esId(d.ref) && !d.huerfana ? [{ ref: String(d.ref), clase: d.ambito }] : []),
        sinDestino: () => ['marcar-huerfana'],
        cambiar: (d, ref, dest, destNombre, caso) => (dest
            ? { set: { ref: oid(dest) }, unset: ['huerfana'].filter((k) => d[k] !== undefined) }
            : { set: { huerfana: {
                fecha: new Date(),
                motivo: `${{ obra: 'la obra', coleccion: 'la colección', seleccion: 'la selección' }[d.ambito]} ya no existe`,
                ...(caso.ref_nombre ? { nombre: caso.ref_nombre } : {}),
            } }, unset: [] }),
        seleccion: () => [],
    },
    {
        tipo: 'nota-documento', etiqueta: 'fichas de lectura de un documento que ya no existe', col: 'fichas_lectura',
        proy: { ambito: 1, ref: 1, documento_eliminado: 1, titulo_ficha: 1, creada_por: 1 },
        refs: (d) => (d.ambito === 'documento' && esId(d.ref) && !d.documento_eliminado ? [{ ref: String(d.ref), clase: 'documento' }] : []),
        // Sin redirección se marca como hace hoy el borrado (fichas-lectura·marcarFichasDeDocumentoEliminado).
        sinDestino: () => ['marcar-eliminado'],
        cambiar: (d, ref, dest, destNombre, caso) => (dest
            ? { set: { ref: oid(dest) }, unset: [] }
            : { set: { documento_eliminado: true, documento_eliminado_fecha: new Date(), ...(caso.ref_nombre ? { documento_titulo: String(caso.ref_nombre).slice(0, 500) } : {}) }, unset: [] }),
        seleccion: (d, ref, dest) => (dest ? [oid(dest)] : []),
    },

    // ── selecciones ──
    {
        tipo: 'seleccion-doc', etiqueta: 'selecciones con documentos que ya no existen', col: 'selecciones', proy: { nombre: 1, docs: 1, creada_por: 1 },
        refs: (d) => (d.docs || []).filter(esId).map((x) => ({ ref: String(x), clase: 'documento' })),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest) => ({ set: { docs: listaReapuntada(d.docs, ref, dest) }, unset: [] }),
        seleccion: () => [],
    },

    // ── fichas archivadas al unir versiones ──
    {
        tipo: 'archivada-principal', etiqueta: 'fichas archivadas (biblioteca_fusionados) cuyo principal ya no existe', col: 'biblioteca_fusionados',
        proy: { principal: 1, 'ficha.titulo': 1 },
        refs: (d) => (esId(d.principal) ? [{ ref: String(d.principal), clase: 'documento' }] : []),
        sinDestino: () => ['revisar', 'el registro que la absorbió ya no existe ni redirige a otro'],
        cambiar: (d, ref, dest) => ({ set: { principal: oid(dest) }, unset: [] }),
        seleccion: (d, ref, dest) => (dest ? [oid(dest)] : []),
    },
    {
        tipo: 'archivada-obra', etiqueta: 'fichas archivadas con la obra borrada', col: 'biblioteca_fusionados',
        proy: { principal: 1, 'ficha.titulo': 1, 'ficha.obra': 1, 'ficha.obra_titulo': 1 },
        refs: (d) => (esId(d.ficha?.obra) ? [{ ref: String(d.ficha.obra), clase: 'obra', copia: d.ficha.obra_titulo }] : []),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest, destNombre) => (dest
            ? { set: { 'ficha.obra': oid(dest), ...(destNombre ? { 'ficha.obra_titulo': destNombre } : {}) }, unset: [] }
            : { set: {}, unset: PERTENENCIA_OBRA_ARCHIVADA.map((k) => `ficha.${k}`).filter((k) => valorEn(d, k) !== undefined) }),
        seleccion: (d) => [d.principal],
    },
    {
        tipo: 'archivada-coleccion', etiqueta: 'fichas archivadas con la colección borrada', col: 'biblioteca_fusionados',
        proy: { principal: 1, 'ficha.titulo': 1, 'ficha.coleccion': 1, 'ficha.coleccion_nombre': 1 },
        refs: (d) => (esId(d.ficha?.coleccion) ? [{ ref: String(d.ficha.coleccion), clase: 'coleccion', copia: d.ficha.coleccion_nombre }] : []),
        sinDestino: () => ['soltar'],
        cambiar: (d, ref, dest, destNombre) => (dest
            ? { set: { 'ficha.coleccion': oid(dest), ...(destNombre ? { 'ficha.coleccion_nombre': destNombre } : {}) }, unset: [] }
            : { set: {}, unset: PERTENENCIA_COLECCION_ARCHIVADA.map((k) => `ficha.${k}`).filter((k) => valorEn(d, k) !== undefined) }),
        seleccion: (d) => [d.principal],
    },
    {
        tipo: 'archivada-autor', etiqueta: 'fichas archivadas con un autor o colaborador borrado', col: 'biblioteca_fusionados',
        proy: { principal: 1, 'ficha.titulo': 1, 'ficha.autores': 1, 'ficha.contribuciones': 1 },
        refs: (d) => [
            ...(d.ficha?.autores || []).filter(esId),
            ...(d.ficha?.contribuciones || []).filter((c) => esId(c?.persona)).map((c) => c.persona),
        ].map((id) => ({ ref: String(id), clase: 'autor' })),
        sinDestino: () => ['revisar', 'es la copia archivada de una versión: sin destino se deja como está'],
        cambiar: (d, ref, dest) => {
            const set = {};
            if (d.ficha?.autores) set['ficha.autores'] = listaReapuntada(d.ficha.autores, ref, dest);
            if (d.ficha?.contribuciones) set['ficha.contribuciones'] = d.ficha.contribuciones.map((c) => (c && mismo(c.persona, ref) ? { ...c, persona: oid(dest) } : c));
            return { set, unset: [] };
        },
        seleccion: (d) => [d.principal],
    },
    {
        tipo: 'archivada-editorial', etiqueta: 'fichas archivadas con la editorial borrada', col: 'biblioteca_fusionados',
        proy: { principal: 1, 'ficha.titulo': 1, 'ficha.editorial': 1 },
        refs: (d) => (esId(d.ficha?.editorial) ? [{ ref: String(d.ficha.editorial), clase: 'editorial' }] : []),
        sinDestino: () => ['revisar', 'es la copia archivada de una versión: sin destino se deja como está'],
        cambiar: (d, ref, dest) => ({ set: { 'ficha.editorial': oid(dest) }, unset: [] }),
        seleccion: (d) => [d.principal],
    },

    // ── redirecciones ──
    {
        tipo: 'redireccion', etiqueta: 'redirecciones a un documento que ya no existe', col: 'redirecciones', proy: { a: 1 },
        refs: (d) => (esId(d.a) ? [{ ref: String(d.a), clase: 'documento' }] : []),
        sinDestino: () => ['revisar', 'el documento de destino ya no existe ni redirige a otro'],
        cambiar: (d, ref, dest) => ({ set: { a: oid(dest) }, unset: [] }),
        seleccion: (d, ref, dest) => (dest ? [oid(dest)] : []),
    },

    // ── enlaces compartidos (solo informativo: el enlace ya da 404) ──
    {
        tipo: 'enlace', etiqueta: 'enlaces compartidos vigentes a algo que ya no existe', col: 'enlaces', proy: { tipo: 1, objetivo: 1, titulo: 1, revocado: 1, caduca: 1 },
        soloSiExiste: true,
        refs: (d) => {
            const clase = { doc: 'documento', documento: 'documento', obra: 'obra', coleccion: 'coleccion', seleccion: 'seleccion', autor: 'autor', editorial: 'editorial' }[d.tipo];
            const vigente = d.revocado !== true && !(d.caduca && new Date(d.caduca) < new Date());
            return clase && vigente && ObjectId.isValid(String(d.objetivo || '')) ? [{ ref: String(d.objetivo), clase }] : [];
        },
        sinDestino: () => ['revisar', 'el enlace ya no abre nada (404): retíralo desde «🗂️ Enlaces» si quieres'],
        conDestino: () => ['revisar', 'el enlace sigue firmado para el id antiguo: comparte de nuevo el destino si hace falta'],
        cambiar: () => null,
        seleccion: (d, ref, dest) => (dest ? [oid(dest)] : []),
    },
];

export const POR_TIPO = Object.fromEntries(TIPOS.map((t) => [t.tipo, t]));
export const ETIQUETA_ACCION = {
    reapuntar: 'reapuntar', soltar: 'soltar la referencia', 'marcar-huerfana': 'marcar huérfana', 'marcar-eliminado': 'marcar «documento eliminado»', revisar: 'revisar a mano',
};

/** Título legible de un referenciador. */
function tituloDe(col, d) {
    if (col === 'biblioteca') return d.titulo || String(d._id);
    if (col === 'obras') return d.titulo || String(d._id);
    if (col === 'colecciones' || col === 'selecciones') return d.nombre || String(d._id);
    if (col === 'fichas_lectura') return `${d.titulo_ficha || 'ficha de lectura'}${d.creada_por ? ` (de ${d.creada_por})` : ''}`;
    if (col === 'biblioteca_fusionados') return d.ficha?.titulo || String(d._id);
    if (col === 'redirecciones') return `redirección ${d._id}`;
    if (col === 'enlaces') return d.titulo || `enlace ${d._id}`;
    return String(d._id);
}

// ─── Buscar ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Recorre cada referenciador y devuelve los casos (JSON puro, para el guion del seco). Solo LEE.
 * Caso: { tipo, coleccion, _id, titulo, ref, ref_clase, ref_nombre, ref_nombre_fuente, accion, destino,
 *         destino_nombre, via, motivo, antes }.
 */
export async function buscarCasos(db, ctx, { onFase = () => {}, onPaso = () => {}, onCaso = () => {}, conMayoria = true, soloRegistrado = !conMayoria } = {}) {
    const casos = [];
    const porColeccion = new Map();
    for (const t of TIPOS) {
        if (t.soloSiExiste && !ctx.hayEnlaces) continue;
        if (!porColeccion.has(t.col)) porColeccion.set(t.col, []);
        porColeccion.get(t.col).push(t);
    }
    for (const [col, tipos] of porColeccion) {
        const proy = { titulo: 1, nombre: 1 };
        for (const t of tipos) Object.assign(proy, t.proy);
        // Una ruta («ficha.titulo») y su padre («ficha») no pueden ir juntas en la proyección.
        for (const k of Object.keys(proy)) if (k.includes('.') && proy[k.split('.')[0]]) delete proy[k];
        const total = await db.collection(col).estimatedDocumentCount().catch(() => 0);
        onFase(col, total);
        for await (const d of db.collection(col).find({}, { projection: proy })) {
            onPaso(tituloDe(col, d));
            for (const t of tipos) {
                // Una ficha que nombra varias veces lo mismo (35 capítulos fundidos de una obra borrada) es UN caso:
                // el arreglo los corrige todos a la vez.
                const vistas = new Set();
                for (const r of t.refs(d)) {
                    if (vivo(ctx, r.clase, r.ref) || vistas.has(r.ref)) continue;
                    vistas.add(r.ref);
                    const caso = await decidirCaso(db, ctx, t, d, r, { conMayoria, soloRegistrado });
                    casos.push(caso);
                    onCaso(caso);
                }
            }
        }
    }
    return casos;
}

/** Decide qué hacer con una referencia a nada. */
async function decidirCaso(db, ctx, t, d, r, { conMayoria = true, soloRegistrado = !conMayoria } = {}) {
    const nombre = await nombreConocido(db, ctx, r.clase, r.ref, r.copia || null);
    const caso = {
        tipo: t.tipo, coleccion: t.col, _id: String(d._id), titulo: tituloDe(t.col, d),
        ref: r.ref, ref_clase: r.clase, ref_nombre: nombre.nombre, ref_nombre_fuente: nombre.fuente,
        accion: null, destino: null, destino_nombre: null, via: null, motivo: null,
        // Lo que se vuelve a mirar antes de aplicar (guion-seco·sigueIgual): que la ficha siga apuntando ahí.
        antes: { apunta: true },
    };
    let dest = await destinoDe(db, ctx, r.clase, r.ref, nombre.nombre, { soloRegistrado, caso });
    if (dest && t.destinoValido) {
        const fila = await db.collection(COL_ENTIDAD[r.clase]).findOne({ _id: oid(dest.id) }, { projection: { obra: 1, coleccion: 1 } }).catch(() => null);
        if (!fila || !t.destinoValido(fila, d)) {
            caso.motivo = `redirige a ${dest.id}, que no es de este grupo`;
            dest = null;
        }
    }
    // Sin destino registrado, la serie / editorial que dicen sus miembros (se puede apagar: --solo-destino-registrado).
    if (!dest && t.mayoria && conMayoria && !soloRegistrado) {
        dest = await deLaMayoria(db, { ...t.mayoria, idGrupo: d._id, esVivo: (id) => vivo(ctx, t.mayoria.clase, id) });
    }
    if (dest) {
        caso.destino = dest.id;
        caso.via = dest.via;
        // De qué salió la decisión (AC-9): --ejecutar lo vuelve a calcular y, si ya no da lo mismo, salta el caso.
        caso.base = dest.base || null;
        caso.destino_nombre = await nombreVivo(db, ctx, r.clase, dest.id);
        const freno = (t.conDestino ? t.conDestino(d) : null) || (t.frenoDestino ? await t.frenoDestino(db, d, dest.id) : null);
        if (freno) [caso.accion, caso.motivo] = freno;
        else caso.accion = 'reapuntar';
    } else {
        const [accion, motivo] = t.sinDestino(ctx, r);
        caso.accion = accion;
        if (motivo) caso.motivo = caso.motivo ? `${caso.motivo}; ${motivo}` : motivo;
    }
    return caso;
}

/** Los documentos de biblioteca que una selección de revisión debe llevar para este caso. */
export async function docsDeCaso(db, caso) {
    const t = POR_TIPO[caso.tipo];
    if (!t?.seleccion) return [];
    if (t.seleccion === 'miembros-obra' || t.seleccion === 'miembros-coleccion') {
        const campo = t.seleccion === 'miembros-obra' ? 'obra' : 'coleccion';
        const filas = await db.collection('biblioteca').find({ [campo]: oid(caso._id) }, { projection: { _id: 1 }, limit: 200 }).toArray().catch(() => []);
        return filas.map((f) => f._id);
    }
    const d = await db.collection(caso.coleccion).findOne({ _id: oid(caso._id) }, { projection: { principal: 1 } }).catch(() => null);
    if (!d) return [];
    return t.seleccion({ ...d, _id: oid(caso._id) }, caso.ref, caso.destino).filter(Boolean);
}

// ─── Aplicar ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Aplica UN caso del guion, volviendo a mirarlo todo: que la ficha siga apuntando a esa referencia (sigueIgual), que
 * la referencia siga sin existir y que el destino siga vivo. Escribe con comparación (la ficha tal como se leyó) y
 * devuelve el cambio para el diario: { estado: 'aplicado'|'saltado'|'revisar', motivo?, cambio? }.
 *   cambio = { coleccion, _id, tipo, ref, accion, destino, rutas: [{ruta, antes, despues}] }
 */
export async function aplicarCaso(db, caso, { reindexar = [] } = {}) {
    const t = POR_TIPO[caso.tipo];
    if (!t) return { estado: 'saltado', motivo: 'tipo de caso desconocido' };
    if (caso.accion === 'revisar') return { estado: 'revisar', motivo: caso.motivo || 'a mano' };
    const col = db.collection(caso.coleccion);
    const doc = await col.findOne({ _id: oid(caso._id) });
    if (!doc) return { estado: 'saltado', motivo: 'la ficha ya no existe' };
    const vista = { apunta: t.refs(doc).some((r) => r.ref === caso.ref) };
    if (!sigueIgual(vista, caso.antes)) return { estado: 'saltado', motivo: 'ya no apunta ahí (cambió desde el ensayo)' };
    const colRef = COL_ENTIDAD[caso.ref_clase];
    if (await db.collection(colRef).countDocuments({ _id: oid(caso.ref) }, { limit: 1 })) {
        return { estado: 'saltado', motivo: `la ${NOMBRE_ENTIDAD[caso.ref_clase]} vuelve a existir` };
    }
    let destNombre = null;
    if (caso.accion === 'reapuntar') {
        const campo = CAMPO_NOMBRE[caso.ref_clase];
        const dest = await db.collection(colRef).findOne({ _id: oid(caso.destino) }, { projection: { [campo]: 1, obra: 1, coleccion: 1 } });
        if (!dest) return { estado: 'saltado', motivo: 'el destino ya no existe' };
        if (t.destinoValido && !t.destinoValido(dest, doc)) return { estado: 'saltado', motivo: 'el destino ya no es de este grupo' };
        destNombre = dest[campo] || caso.destino_nombre || null;
        // AC-9: la decisión se vuelve a tomar con lo de AHORA; si ya no sale el mismo destino, no se aplica.
        const motivoCambio = await decisionCambiada(db, t, doc, caso);
        if (motivoCambio) return { estado: 'saltado', motivo: motivoCambio };
        if (t.frenoDestino) {
            const freno = await t.frenoDestino(db, doc, caso.destino);
            if (freno) return { estado: 'revisar', motivo: freno[1] };
        }
    }
    const cambio = t.cambiar(doc, caso.ref, caso.accion === 'reapuntar' ? caso.destino : null, destNombre, caso);
    if (!cambio) return { estado: 'revisar', motivo: caso.motivo || 'a mano' };
    const rutas = [...Object.keys(cambio.set), ...cambio.unset];
    if (!rutas.length) return { estado: 'saltado', motivo: 'no había nada que cambiar' };

    // Escritura con comparación: si entre la lectura y aquí alguien tocó esos campos, no se aplica.
    const filtro = { _id: doc._id };
    for (const r of rutas) {
        const v = valorEn(doc, r);
        filtro[r] = v === undefined ? { $exists: false } : v;
    }
    const upd = {};
    const set = { ...cambio.set };
    // Un documento reapuntado a una obra/colección marcada para adultos entra marcado (encargo 31, AF-3). `nsfw` no
    // va en el filtro de comparación (no estaba en `rutas`), pero sí al diario (despues lo trae).
    if (caso.coleccion === 'biblioteca' && (set.obra || set.coleccion)) await nsfwAlEntrar(db, doc._id, set);
    if (['biblioteca', 'obras', 'colecciones', 'selecciones', 'fichas_lectura'].includes(caso.coleccion)) set.fecha_actualizacion = new Date();
    if (Object.keys(set).length) upd.$set = set;
    if (cambio.unset.length) upd.$unset = Object.fromEntries(cambio.unset.map((k) => [k, '']));
    const r = await col.updateOne(filtro, upd);
    if (!r.matchedCount) return { estado: 'saltado', motivo: 'la ficha cambió mientras se aplicaba' };

    const despues = await col.findOne({ _id: doc._id });
    const registro = {
        fecha: new Date(), coleccion: caso.coleccion, _id: doc._id, tipo: caso.tipo, ref: caso.ref, accion: caso.accion,
        destino: caso.destino || null,
        // + la marca de adultos si la puso al entrar (AF-3): así el diario también la deshace.
        rutas: [...rutas, ...(set.nsfw === true && !rutas.includes('nsfw') ? ['nsfw'] : [])]
            .map((ruta) => ({ ruta, antes: valorEn(doc, ruta), despues: valorEn(despues, ruta) })),
    };
    // Lo que va con el cambio (best-effort: el cambio ya está hecho y en el diario). Lo que toque en la entidad de
    // destino (la casilla de la obra) va también al diario, con su valor de antes (AC-6).
    const destinoTocado = caso.accion === 'reapuntar' && t.tocaEnDestino ? t.tocaEnDestino : null;
    const antesDestino = destinoTocado ? await db.collection(destinoTocado.coleccion).findOne({ _id: oid(caso.destino) }) : null;
    try { if (t.despues) await t.despues(db, doc, caso.ref, caso.accion === 'reapuntar' ? caso.destino : null); } catch (e) { console.warn(`⚠️  ${caso.tipo} ${caso._id}: ${e.message}`); }
    if (destinoTocado && antesDestino) {
        const trasDestino = await db.collection(destinoTocado.coleccion).findOne({ _id: antesDestino._id });
        const rutasD = destinoTocado.rutas.filter((ruta) => JSON.stringify(valorEn(antesDestino, ruta)) !== JSON.stringify(valorEn(trasDestino, ruta)));
        if (rutasD.length) {
            registro.extra = [{
                coleccion: destinoTocado.coleccion, _id: antesDestino._id,
                rutas: rutasD.map((ruta) => ({ ruta, antes: valorEn(antesDestino, ruta), despues: valorEn(trasDestino, ruta) })),
            }];
        }
    }
    if (t.recontar) await recontarRefsDeDocs(db, doc, despues);
    if (caso.coleccion === 'biblioteca') reindexar.push(doc._id);
    return { estado: 'aplicado', cambio: registro };
}

/** Reindexa en el buscador los documentos tocados (best-effort). */
export async function reindexarTocados(db, ids) {
    if (!ids.length) return;
    try { await reindexarDocs(db, ids); } catch (e) { console.warn(`⚠️  índice de búsqueda: ${e.message}`); }
}

/** Una línea del diario (EJSON canónico: los ObjectId y las fechas vuelven a serlo al deshacer). */
export const lineaDiario = (cambio) => BSON.EJSON.stringify(cambio, { relaxed: false });

/**
 * Deshace una línea del diario: solo si cada campo sigue con el valor que dejó el arreglo (si alguien lo cambió
 * después, no se pisa). `ejecutar:false` = solo dice si se podría. @returns {{estado, motivo?}}
 */
export async function deshacerLinea(db, linea, { ejecutar = false } = {}) {
    const c = typeof linea === 'string' ? BSON.EJSON.parse(linea, { relaxed: false }) : linea;
    // Primero se comprueba TODO (la ficha y lo que se tocó en el destino): o se deshace entero, o nada.
    const partes = [c, ...(c.extra || [])];
    for (const parte of partes) {
        const { filtro } = paraDeshacer(parte);
        if (!(await db.collection(parte.coleccion).countDocuments(filtro, { limit: 1 }))) {
            return { estado: 'no', motivo: parte === c
                ? 'la ficha cambió después del arreglo (o ya se deshizo)'
                : `la ${parte.coleccion === 'obras' ? 'obra' : 'entidad'} de destino cambió después del arreglo` };
        }
    }
    if (!ejecutar) return { estado: 'se puede' };
    // Lo del destino antes que la ficha: si algo falla a medias, la ficha sigue como la dejó el arreglo y se puede
    // reintentar (lo ya deshecho no vuelve a casar y se dice).
    for (const parte of [...(c.extra || []), c]) {
        const { filtro, upd } = paraDeshacer(parte);
        const r = await db.collection(parte.coleccion).updateOne(filtro, upd);
        if (!r.matchedCount) return { estado: 'no', motivo: 'cambió mientras se deshacía' };
    }
    return { estado: 'deshecho' };
}

/** Filtro (cada campo con el valor que dejó el arreglo) y actualización (el valor de antes) de una parte del diario. */
function paraDeshacer(parte) {
    const filtro = { _id: parte._id };
    const set = {}, unset = {};
    for (const { ruta, antes, despues } of parte.rutas || []) {
        // fecha_actualizacion no se compara: la pone cualquiera; se restaura si la tocó el arreglo.
        if (ruta !== 'fecha_actualizacion') filtro[ruta] = despues === undefined ? { $exists: false } : despues;
        if (antes === undefined) unset[ruta] = ''; else set[ruta] = antes;
    }
    if (!('fecha_actualizacion' in set) && ['biblioteca', 'obras', 'colecciones', 'selecciones', 'fichas_lectura'].includes(parte.coleccion)) {
        set.fecha_actualizacion = new Date();
    }
    const upd = {};
    if (Object.keys(set).length) upd.$set = set;
    if (Object.keys(unset).length) upd.$unset = unset;
    return { filtro, upd };
}

/**
 * AC-9: ¿sigue saliendo el mismo destino con lo de ahora? Vuelve a calcular lo que dio el destino en el ensayo (`base`):
 * la mayoría de sus miembros, o el nombre (exacto, único y —si hizo falta— corroborado). Una cadena de fusiones o
 * redirecciones es un registro y no cambia. @returns {Promise<string|null>} el motivo para no aplicar, o null.
 */
async function decisionCambiada(db, t, doc, caso) {
    const base = caso.base;
    if (!base || base.tipo === 'cadena') return null;
    if (base.tipo === 'mayoria') {
        if (!t.mayoria) return 'el ensayo decidió por mayoría en un caso que ya no la admite';
        const colVivo = COL_ENTIDAD[t.mayoria.clase];
        const ahora = await deLaMayoria(db, { ...t.mayoria, idGrupo: doc._id,
            esVivo: async (id) => !!(await db.collection(colVivo).countDocuments({ _id: oid(id) }, { limit: 1 })) });
        if (!ahora) return 'sus miembros ya no dan una mayoría (cambiaron desde el ensayo)';
        if (ahora.id !== String(caso.destino)) return `la mayoría de sus miembros es ahora otra (${ahora.id})`;
        return null;
    }
    if (base.tipo === 'nombre') {
        const id = await unicaPorNombre(db, caso.ref_clase, base.nombre, { tambienNombre: !!base.tambienNombre });
        if (id !== String(caso.destino)) return 'el nombre ya no lleva a esa entidad (o ya no es la única)';
        if (base.corroborar && !(await corroboraDestino(db, caso.ref_clase, caso.destino, caso))) return 'ya no lo corrobora ningún identificador';
        return null;
    }
    return null;
}

// ─── Informe ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Recuento por tipo y acción. */
export function resumir(casos) {
    const porTipo = {};
    for (const c of casos) {
        const r = (porTipo[c.tipo] ||= { total: 0, acciones: {} });
        r.total++;
        r.acciones[c.accion] = (r.acciones[c.accion] || 0) + 1;
    }
    return { total: casos.length, porTipo };
}

/** Una línea legible de un caso. */
export function lineaCaso(c) {
    const ref = `${NOMBRE_ENTIDAD[c.ref_clase]} ${c.ref}${c.ref_nombre ? ` «${c.ref_nombre}»` : ''}${c.ref_nombre_fuente ? ` (${c.ref_nombre_fuente})` : ''}`;
    let que = ETIQUETA_ACCION[c.accion] || c.accion;
    if (c.destino) que += ` → ${c.destino_nombre ? `«${c.destino_nombre}» ` : ''}[${c.destino}] (${c.via})`;
    if (c.motivo) que += ` — ${c.motivo}`;
    return `«${c.titulo}» [${c._id}] · apuntaba a ${ref} · ${que}`;
}

/** Informe completo en texto, agrupado por colección de la base y por tipo de caso. */
export function informeTexto(casos, { titulo = 'Referencias colgantes', resultados = null } = {}) {
    const out = [`${titulo} — ${new Date().toISOString()}`, `Total: ${casos.length} caso(s).`, ''];
    const porCol = new Map();
    for (const c of casos) {
        if (!porCol.has(c.coleccion)) porCol.set(c.coleccion, []);
        porCol.get(c.coleccion).push(c);
    }
    if (!casos.length) out.push('No hay referencias a nada. ✔');
    for (const [col, lista] of porCol) {
        out.push(`══ ${col}: ${lista.length} caso(s) ══`);
        const porTipo = new Map();
        for (const c of lista) {
            if (!porTipo.has(c.tipo)) porTipo.set(c.tipo, []);
            porTipo.get(c.tipo).push(c);
        }
        for (const [tipo, cs] of porTipo) {
            const acciones = {};
            for (const c of cs) acciones[c.accion] = (acciones[c.accion] || 0) + 1;
            out.push('', `── ${POR_TIPO[tipo]?.etiqueta || tipo} (${tipo}): ${cs.length} · ${Object.entries(acciones).map(([a, n]) => `${ETIQUETA_ACCION[a] || a} ${n}`).join(' · ')}`);
            for (const c of cs) {
                const res = resultados?.get(`${c.coleccion}:${c._id}:${c.tipo}:${c.ref}`);
                out.push(`   ${lineaCaso(c)}${res ? `  ⇒ ${res.estado}${res.motivo ? ` (${res.motivo})` : ''}` : ''}`);
            }
        }
        out.push('');
    }
    return out.join('\n');
}

export const claveCaso = (c) => `${c.coleccion}:${c._id}:${c.tipo}:${c.ref}`;
