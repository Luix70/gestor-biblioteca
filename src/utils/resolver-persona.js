/**
 * Resuelve el NOMBRE de una persona (autor/traductor/ilustrador/…) a su ObjectId en la colección `autores`,
 * con el patrón check-then-create que ya usaba motor-catalogo para los autores. Centralizado aquí para que
 * lo compartan la ingesta (autores + contribuciones) y los scripts de backfill, sin duplicar la lógica:
 *   · normalizarAutor: primer contribuyente del marcador BNE «/**​/» + fechas de vida → nacimiento/fallecimiento.
 *   · latinizarNombre: alfabeto no latino → principal LATINIZADO + grafía original en nombres_alternativos.
 * Empareja por nombre latinizado, nombre limpio o grafía alternativa; si no existe, lo crea. Best-effort:
 * si el nombre queda vacío tras limpiar, devuelve null (no crea basura).
 *
 * @returns {Promise<{_id: import('mongodb').ObjectId, creada: boolean, nombre: string}|null>}
 */
import { normalizarAutor, claveAutor, claveAutorNatural, esFormaApellidoNombre } from './autor-normalizar.js';
import { latinizarNombre } from './transliterar.js';

/**
 * Campos de CLAVE de un autor por su nombre: `clave` (claveAutor) y, solo si está escrito «Apellido, Nombre»,
 * `clave_natural` (la clave leída «Nombre Apellido»). Un nombre en orden natural no la necesita: su `clave` ya es
 * la natural. Así «George Orwell» encuentra a «Orwell, George» por `clave_natural` y al revés por `clave`, sin
 * guardar una segunda clave en los ~100.000 autores (espacio en el Atlas). Lo usan la ingesta, la edición y la
 * fusión de autores.
 */
export function clavesDeAutor(nombre) {
    const claves = { clave: claveAutor(nombre) };
    const natural = esFormaApellidoNombre(nombre) ? claveAutorNatural(nombre) : null;
    if (natural && natural !== claves.clave) claves.clave_natural = natural;
    return claves;
}

// Una vez por proceso: índices sobre `clave` y `clave_natural`, y las claves de los autores que aún no las tienen
// (`clave_natural`, desde el 26-dic: solo los escritos con coma).
let clavesAseguradas = null;
export function asegurarClavesAutores(db) {
    if (!clavesAseguradas) {
        clavesAseguradas = (async () => {
            const col = db.collection('autores');
            await col.createIndex({ clave: 1 }).catch(() => {});
            await col.createIndex({ clave_natural: 1 }, { sparse: true }).catch(() => {});
            const sinClave = await col.find({
                $or: [{ clave: { $exists: false } }, { nombre: /,/, clave_natural: { $exists: false } }],
            }, { projection: { nombre: 1 } }).toArray();
            for (let i = 0; i < sinClave.length; i += 1000) {
                const lote = sinClave.slice(i, i + 1000).map((a) => ({
                    updateOne: { filter: { _id: a._id }, update: { $set: clavesDeAutor(a.nombre) } },
                }));
                await col.bulkWrite(lote, { ordered: false });
            }
        })().catch((err) => {
            clavesAseguradas = null;   // se reintenta en la próxima resolución
            throw err;
        });
    }
    return clavesAseguradas;
}

// `escribir:false` (los secos): busca igual pero no crea ni retoca a nadie; una persona que no existe vuelve
// con `_id: null, creada: true` (la que SE CREARÍA).
export async function resolverPersona(db, autorStr, { escribir = true } = {}) {
    if (autorStr && typeof autorStr === 'object' && autorStr._bsontype === 'ObjectId') {
        return { _id: autorStr, creada: false, nombre: null }; // ya es un ObjectId
    }
    const bio = normalizarAutor(autorStr);
    const limpio = bio.nombre || String(autorStr || '').trim();
    if (!limpio) return null;
    const { nombre, alternativos } = latinizarNombre(limpio);
    const col = db.collection('autores');

    // Emparejado INSENSIBLE a mayúsculas Y acentos (collation strength:1): «JEAN TOUCHARD» = «Jean Touchard»
    // = «Jean Tóuchard» → la MISMA persona, no un autor nuevo. Sin esto, la visión (que lee el nombre en
    // mayúsculas de una portada) creaba un duplicado. El nombre canónico es el del PRIMERO creado; la grafía
    // distinta se guarda como nombres_alternativos (más abajo).
    // …y además por CLAVE (sin puntuación ni espacios): «Tolkien, J.R.R.» = «Tolkien, J. R. R.», «H.G.Wells» =
    // «H. G. Wells». La collation ignora mayúsculas y acentos pero no la puntuación (7-oct: 642 grupos de autores
    // repetidos así). Campo `clave` indexado; los autores antiguos lo reciben la primera vez (asegurarClavesAutores).
    const k = claveAutor(nombre);
    let existente = await col.findOne(
        { $or: [{ nombre }, { nombre: limpio }, { nombres_alternativos: limpio }] },
        { collation: { locale: 'es', strength: 1 } });
    if (!existente && k.length >= 4) {
        if (escribir) await asegurarClavesAutores(db).catch(() => {});
        existente = await col.findOne({ clave: k }, { sort: { _id: 1 } });
    }
    // …y en el OTRO ORDEN (26-dic, usuario: «Apellido, Nombre» y «Nombre Apellido» son la misma persona, y se queda
    // «Apellido, Nombre»). «Carolyne Larrington» encuentra a «Larrington, Carolyne» (su `clave_natural`) y al revés
    // (la `clave` del que está sin coma). Entre varios, el escrito con coma.
    let renombrar = null;
    const kn = claveAutorNatural(nombre);
    if (!existente && kn && kn.length >= 6) {
        if (escribir) await asegurarClavesAutores(db).catch(() => {});
        const cand = await col.find({ $or: [{ clave_natural: kn }, { clave: kn }] }, { sort: { _id: 1 }, limit: 5 }).toArray();
        existente = cand.find((a) => esFormaApellidoNombre(a.nombre)) || cand[0] || null;
        // Llega «Apellido, Nombre» y lo que había estaba sin coma: la ficha del autor pasa a la forma con coma (la
        // de antes queda como nombre alternativo). Solo si lo que llega está limpio (normalizarAutor no lo cambió).
        if (existente && esFormaApellidoNombre(nombre) && !esFormaApellidoNombre(existente.nombre) && nombre === limpio) {
            renombrar = nombre;
        }
    }
    if (existente) {
        const upd = {};
        const alternativo = renombrar ? existente.nombre : (limpio !== existente.nombre ? limpio : null);
        if (alternativo) upd.$addToSet = { nombres_alternativos: alternativo };
        const setBio = {};
        if (bio.nacimiento && !existente.nacimiento) setBio.nacimiento = bio.nacimiento;
        if (bio.fallecimiento && !existente.fallecimiento) setBio.fallecimiento = bio.fallecimiento;
        if (renombrar) Object.assign(setBio, { nombre: renombrar, ...clavesDeAutor(renombrar), fecha_actualizacion: new Date() });
        if (Object.keys(setBio).length) upd.$set = setBio;
        if (escribir && Object.keys(upd).length) await col.updateOne({ _id: existente._id }, upd).catch(() => {});
        return { _id: existente._id, creada: false, nombre: renombrar || existente.nombre };
    }

    if (!escribir) return { _id: null, creada: true, nombre };
    const doc = { nombre };
    if (k) Object.assign(doc, clavesDeAutor(nombre));
    if (alternativos.length) doc.nombres_alternativos = alternativos;
    if (bio.nacimiento) doc.nacimiento = bio.nacimiento;
    if (bio.fallecimiento) doc.fallecimiento = bio.fallecimiento;
    const nuevo = await col.insertOne(doc);
    return { _id: nuevo.insertedId, creada: true, nombre };
}
