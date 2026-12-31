/**
 * Gestión MANUAL de las imágenes (carrusel) de un documento desde la ficha: reordenar, eliminar, añadir
 * y reemplazar (resultado de editar en el cliente: rotar/recortar/perspectiva). Las imágenes nuevas/
 * editadas llegan en base64 (el navegador edita en un canvas; no hay sharp/SIMD en el NAS). Borrar/
 * reemplazar RECICLA el fichero viejo a la Papelera (recuperable). El ORDEN manda: la 1.ª es la portada.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import { carpetaDeDoc, webDeDoc } from '../mantenimiento/util-mantenimiento.js';
import { reciclar } from './papelera.js';
import { firmaImagen } from './imagen-base64.js';

const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
const MAX_BYTES = 25 * 1024 * 1024; // tope por imagen decodificada (defensa)

/**
 * Carga el documento con sus imágenes NORMALIZADAS: si `imagenes[]` está vacío pero tiene `portada`, la portada es la
 * primera (y única) imagen. Sin esto, una ficha con solo `portada` (74 medidas el 15-nov: libros HTML, audiolibros,
 * software, PDF antiguos) no dejaba quitar la portada («imagen no encontrada») y una imagen añadida no la sustituía.
 */
async function cargarDoc(db, id) {
    const _id = oid(id);
    const doc = _id ? await db.collection('biblioteca').findOne({ _id }) : null;
    if (!doc) return null;
    // La lista TAL COMO SE LEYÓ, para escribir solo si nadie la ha cambiado entre medias (encargo 22, W-12).
    Object.defineProperty(doc, '_imagenesLeidas', { value: doc.imagenes, enumerable: false });
    if (!(doc.imagenes || []).length && doc.portada) doc.imagenes = [{ ruta: doc.portada, tipo: 'portada', origen: 'previa' }];
    return doc;
}

// Las imágenes de la ficha se escriben ENTERAS (el orden manda), así que entre leer y escribir otra petición podía
// añadir una y perderse (W-12). Ahora se escribe con la condición «la lista sigue como la leí»; si no, se relee y
// se vuelve a calcular (hasta INTENTOS veces).
const INTENTOS = 4;
const filtroSinCambios = (doc) => {
    const leidas = doc._imagenesLeidas;
    return Array.isArray(leidas) && leidas.length ? { _id: doc._id, imagenes: leidas } : { _id: doc._id, 'imagenes.0': { $exists: false } };
};
// Repite `paso(doc)` (que devuelve { imagenes, portada } o { ok:false… }) hasta escribirlo sin conflicto.
async function conReintento(db, id, paso) {
    for (let i = 0; i < INTENTOS; i++) {
        const doc = await cargarDoc(db, id);
        if (!doc) return { ok: false, motivo: 'documento no encontrado' };
        const r = await paso(doc);
        if (!r || r.ok === false) return r;
        const w = await setImagenes(db, doc, r.imagenes, r.portada);
        if (w.ok) return { ...w, ...(r.extra || {}) };
    }
    return { ok: false, motivo: 'las imágenes de la ficha han cambiado mientras tanto; vuelve a intentarlo', conflicto: true };
}

// Nombre NUEVO para una imagen: la hora sola se repetía con dos a la vez en la misma ficha (W-10).
const nombreImagen = (prefijo, ext) => `${prefijo}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
// Escribe sin pisar nunca un fichero que ya esté (flag 'wx').
async function escribirNuevo(carpeta, prefijo, buf, ext) {
    for (let i = 0; i < 5; i++) {
        const nombre = nombreImagen(prefijo, ext);
        try { await fs.writeFile(path.join(carpeta, nombre), buf, { flag: 'wx' }); return nombre; }
        catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    throw new Error('no se encontró un nombre libre para la imagen');
}

/**
 * El fichero de una imagen, SOLO si es una imagen de la propia ficha: está directamente en la carpeta del documento.
 * Una imagen que vive dentro del contenido (la portada de un libro HTML en «…/images/cover.jpg», que es una página
 * del libro) no se recicla al quitarla de la ficha: es parte del libro. Antes se tomaba solo el NOMBRE del fichero
 * y se buscaba en la raíz de la carpeta, que podía ser otro fichero con el mismo nombre.
 */
function fsDe(doc, ruta) {
    const base = String(doc.ruta_base || '').replace(/\/+$/, '');
    const r = String(ruta || '');
    if (!base || !r.startsWith(base + '/')) return null;
    const resto = r.slice(base.length + 1);
    if (!resto || resto.includes('/')) return null;
    return path.join(carpetaDeDoc(doc), decodeURIComponent(resto));
}
// Recicla el fichero de una imagen de la ficha (no hace nada si no es suyo o ya no está).
async function reciclarImagen(doc, ruta, etiqueta) {
    const abs = fsDe(doc, ruta);
    if (abs) await reciclar([abs], etiqueta).catch(() => { /* fichero ya ausente */ });
}

// data URL o base64 puro → { buf, ext } (jpg|png|webp) o null. Manda el CONTENIDO (los primeros bytes), no el tipo
// que dice el `data:` ni la falta de él (W-11: antes cualquier texto se guardaba como «.jpg»).
function decodB64(b64) {
    if (!b64 || typeof b64 !== 'string') return null;
    const m = b64.match(/^data:image\/(jpe?g|png|webp);base64,(.+)$/i);
    const data = m ? m[2] : b64.replace(/^data:[^,]*,/, '');
    let buf; try { buf = Buffer.from(data, 'base64'); } catch { return null; }
    if (!buf.length || buf.length > MAX_BYTES) return null;
    const ext = firmaImagen(buf);
    return ext ? { buf, ext } : null;
}

// Escribe el carrusel SOLO si sigue como se leyó (W-12). { ok:false, conflicto:true } si otro lo cambió.
async function setImagenes(db, doc, imagenes, portada) {
    const upd = { $set: { imagenes, fecha_actualizacion: new Date() } };
    if (portada) upd.$set.portada = portada; else upd.$unset = { portada: '' };
    const r = await db.collection('biblioteca').updateOne(filtroSinCambios(doc), upd);
    if (!r.matchedCount) return { ok: false, conflicto: true };
    return { ok: true, imagenes, portada: portada || null };
}

// Reordenar: `orden` = lista de rutas en el nuevo orden. La 1.ª pasa a ser la portada.
export async function reordenarImagenes(db, id, orden = []) {
    return conReintento(db, id, async (doc) => {
        const actuales = (doc.imagenes || []).map((im) => ({ ...im }));   // copias: la lista leída no se toca
        const porRuta = new Map(actuales.map(im => [im.ruta, im]));
        const nuevas = [];
        for (const r of orden) { const im = porRuta.get(r); if (im && !nuevas.includes(im)) nuevas.push(im); }
        for (const im of actuales) if (!nuevas.includes(im)) nuevas.push(im); // los no listados, al final
        if (!nuevas.length) return { ok: false, motivo: 'sin imágenes' };
        nuevas.forEach((im, i) => { im.tipo = i === 0 ? 'portada' : (im.tipo === 'portada' ? 'otra' : (im.tipo || 'otra')); });
        return { imagenes: nuevas, portada: nuevas[0].ruta };
    });
}

// Eliminar una imagen: recicla su fichero y la quita del carrusel (recoloca la portada si hacía falta).
export async function eliminarImagen(db, id, ruta) {
    let docFinal = null;
    const r = await conReintento(db, id, async (doc) => {
        if (!(doc.imagenes || []).some(x => x.ruta === ruta)) return { ok: false, motivo: 'imagen no encontrada' };
        docFinal = doc;
        const nuevas = (doc.imagenes || []).filter(x => x.ruta !== ruta).map((im) => ({ ...im }));
        if (nuevas.length) nuevas[0].tipo = 'portada';
        return { imagenes: nuevas, portada: nuevas[0] ? nuevas[0].ruta : null };
    });
    // El fichero se recicla DESPUÉS de quitarlo de la ficha (si la escritura no sale, la imagen sigue entera).
    if (r?.ok && docFinal) await reciclarImagen(docFinal, ruta, 'imagen-ficha');
    return r;
}

// Núcleo compartido: escribe el buffer de una imagen en la carpeta del doc y la inserta en el carrusel.
// `comoPortada` = true → va la 1.ª (portada) y la portada anterior baja a 'otra' (las demás se conservan);
// false → va al final. `origen` queda en la imagen ('manual' = la puso una persona: nada automático la sustituye).
// Devuelve el resultado de setImagenes.
async function escribirImagen(db, doc, d, comoPortada, origen = 'manual') {
    const carpeta = carpetaDeDoc(doc); await fs.mkdir(carpeta, { recursive: true });
    const nombre = await escribirNuevo(carpeta, comoPortada ? 'portada' : 'otra', d.buf, d.ext);
    const web = `${webDeDoc(doc)}/${nombre}`;
    const r = await conReintento(db, doc._id, async (actual) => {
        const previas = actual.imagenes || [];
        if (comoPortada) {
            // La entrante = portada; la portada previa (y cualquier otra marcada) baja a 'otra'; NINGUNA se borra.
            const resto = previas.map(im => ({ ...im, tipo: im.tipo === 'portada' ? 'otra' : (im.tipo || 'otra') }));
            return { imagenes: [{ ruta: web, tipo: 'portada', origen }, ...resto], portada: web };
        }
        const nuevas = [...previas.map((im) => ({ ...im })), { ruta: web, tipo: previas.length ? 'otra' : 'portada', origen }];
        return { imagenes: nuevas, portada: actual.portada || web };
    });
    // No se pudo apuntar en la ficha: el fichero recién escrito no se queda suelto en la carpeta.
    if (!r?.ok) await fs.rm(path.join(carpeta, nombre), { force: true }).catch(() => {});
    return r;
}

// Añadir una imagen que ya está en memoria (una portada descargada): mismo núcleo que `anadirImagen`.
// `formato` = el de medirImagen ('jpeg' | 'png' | 'webp'…).
export async function anadirImagenBuffer(db, id, buf, { formato = 'jpeg', comoPortada = false, origen = 'manual' } = {}) {
    const doc = await cargarDoc(db, id); if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    if (!buf?.length || buf.length > MAX_BYTES) return { ok: false, motivo: 'imagen inválida' };
    // El formato lo dicen los bytes (W-11); el `formato` que se pasa solo vale si coincide o no se sabe.
    const ext = firmaImagen(buf) || null;
    if (!ext) return { ok: false, motivo: 'imagen inválida' };
    void formato;
    return escribirImagen(db, doc, { buf, ext }, comoPortada === true, origen);
}

// Añadir una imagen nueva (base64) al carrusel. Por defecto al FINAL; con {comoPortada:true} la coloca
// la PRIMERA (portada), conservando las imágenes previas.
export async function anadirImagen(db, id, base64, opts = {}) {
    const doc = await cargarDoc(db, id); if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    const d = decodB64(base64); if (!d) return { ok: false, motivo: 'imagen inválida' };
    return escribirImagen(db, doc, d, opts.comoPortada === true);
}

// Asignar la MISMA imagen de portada a una SELECCIÓN de documentos: en cada uno la imagen entrante pasa a ser
// la PORTADA (la 1.ª del carrusel) SIN borrar las imágenes que ya tuvieran (la portada anterior queda como una
// más). Escribe una copia del fichero en la carpeta de cada documento. Decodifica el base64 una sola vez.
// Encargo 22 (W-9): tope propio (PORTADA_LOTE_MAX, la petición espera a que acaben todas), las fichas protegidas
// (`locked`) se saltan salvo `aunqueEsteProtegida`, y `fallidos_ids` dice con cuáles falló y por qué.
export async function anadirPortadaLote(db, ids, base64, { aunqueEsteProtegida = false } = {}) {
    const lista = Array.isArray(ids) ? ids : [];
    const tope = Number(process.env.PORTADA_LOTE_MAX) || 300;
    if (lista.length > tope) return { ok: false, codigo: 413, motivo: `demasiadas fichas para una portada común (máximo ${tope})`, maximo: tope };
    const d = decodB64(base64); if (!d) return { ok: false, motivo: 'imagen inválida' };
    let aplicados = 0, fallidos = 0; const errores = []; const fallidosIds = [];
    const falla = (id, motivo) => { fallidos++; fallidosIds.push({ id: String(id), motivo }); if (errores.length < 3) errores.push(motivo); };
    for (const id of lista) {
        try {
            const doc = await cargarDoc(db, id);
            if (!doc) { falla(id, 'documento no encontrado'); continue; }
            if (doc.locked && !aunqueEsteProtegida) { falla(id, 'ficha protegida (locked)'); continue; }
            const r = await escribirImagen(db, doc, d, true);
            if (r?.ok) aplicados++; else falla(id, r?.motivo || 'no se pudo escribir');
        } catch (e) { falla(id, e.message); }
    }
    return { ok: true, aplicados, fallidos, errores, fallidos_ids: fallidosIds };
}

// Reemplazar una imagen por su versión EDITADA (rotada/recortada/con perspectiva): escribe un fichero
// NUEVO (evita problemas de caché del navegador) y recicla el viejo.
export async function reemplazarImagen(db, id, ruta, base64) {
    const doc = await cargarDoc(db, id); if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    if (!(doc.imagenes || []).some(x => x.ruta === ruta)) return { ok: false, motivo: 'imagen no encontrada' };
    const d = decodB64(base64); if (!d) return { ok: false, motivo: 'imagen inválida' };
    const carpeta = carpetaDeDoc(doc); await fs.mkdir(carpeta, { recursive: true });
    const nombre = await escribirNuevo(carpeta, 'edit', d.buf, d.ext);
    const web = `${webDeDoc(doc)}/${nombre}`;
    const r = await conReintento(db, id, async (actual) => {
        if (!(actual.imagenes || []).some(x => x.ruta === ruta)) return { ok: false, motivo: 'imagen no encontrada' };
        const nuevas = (actual.imagenes || []).map(x => x.ruta === ruta ? { ...x, ruta: web } : { ...x });
        return { imagenes: nuevas, portada: actual.portada === ruta ? web : (actual.portada || null) };
    });
    // La vieja se recicla solo si la nueva quedó apuntada; si no, la nueva no se queda suelta.
    if (r?.ok) await reciclarImagen(doc, ruta, 'imagen-editada');
    else await fs.rm(path.join(carpeta, nombre), { force: true }).catch(() => {});
    return r;
}
