/**
 * SUSTITUIR EL FICHERO DE UNA FICHA conservando la ficha (14-nov, petición del usuario).
 *
 * Para cuando la ficha es buena pero el fichero no: un capítulo suelto donde debería estar el libro entero, una
 * copia mutilada, otra edición. Se sube el fichero bueno (de Anna's Archive, Z-Library…) y la ficha se queda con
 * TODO lo que tiene —título, autores, ISBN, CDU, colección, ubicación, valoración, NFC, selecciones, fichas de
 * lectura—; solo cambian el fichero, su hash, sus páginas y las imágenes extraídas de él (portada y 5+1; las
 * imágenes añadidas a mano se conservan).
 *
 * Con el fichero ANTERIOR, la persona elige (`actual`):
 *   · 'papelera'   — se descarta: a la Papelera (recuperable hasta que se vacíe). Su hash pasa a
 *                    `hashes_anteriores`: si vuelve a entrar por el Inbox se reconoce como esta ficha y no se
 *                    cataloga otra vez.
 *   · 'reingestar' — es OTRO documento que merece su propia ficha: va al Inbox y se cataloga solo. Su hash NO se
 *                    guarda en esta ficha (si se guardara, la ingesta lo tomaría por esta y lo reciclaría).
 *   · 'revision'   — se aparta para mirarlo con calma: a `Cuarentena/revision/<título>-<id6>/` con su estado.json.
 *                    Aparece en la página Cuarentena con «Reingestar» y «Descartar». No va al Inbox, así que no se
 *                    vuelve a catalogar solo.
 * Nunca se borra nada: lo único que sale de la carpeta es el fichero anterior, y siempre hacia uno de esos tres sitios.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ObjectId } from 'mongodb';
import { carpetaDeDoc, EXT_DOC, numeroPaginasPdf, nombreEnDisco } from '../mantenimiento/util-mantenimiento.js';
import { calcularHashArchivo } from './hash-archivo.js';
import { reciclar } from './papelera.js';
import { cabecera, firmaValida } from './saneamiento.js';
import { FORMATO_POR_EXT } from '../orquestador.js';
import { reextraerImagenesDoc } from './reextraer-imagenes.js';
import { indexarDoc } from './indice-busqueda.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..', '..');
const resolver = (p, def) => { const v = p || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_INBOX = resolver(process.env.PATH_INBOX, 'Inbox');
const DIR_CUARENTENA = resolver(process.env.PATH_CUARENTENA, 'Cuarentena');
/** Categoría de Cuarentena para los ficheros apartados «para revisión». */
export const CATEGORIA_REVISION = 'revision';
export const DESTINOS_FICHERO_ACTUAL = ['papelera', 'reingestar', 'revision'];

const existe = (p) => fs.access(p).then(() => true).catch(() => false);
const nombreSeguro = (s) => (String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'documento');

/** `destino` libre: si ya existe, «nombre (2).ext», «nombre (3).ext»… (nunca se pisa nada). */
async function rutaLibre(destino) {
    if (!(await existe(destino))) return destino;
    const ext = path.extname(destino);
    const base = destino.slice(0, destino.length - ext.length);
    for (let i = 2; ; i++) {
        const otra = `${base} (${i})${ext}`;
        if (!(await existe(otra))) return otra;
    }
}

/**
 * Mueve un fichero sin riesgo: rename y, entre volúmenes distintos (EXDEV), copia → comprueba el tamaño → borra el
 * origen. Si la copia no cuadra, el origen se queda donde estaba.
 */
async function moverFichero(origen, destino) {
    await fs.mkdir(path.dirname(destino), { recursive: true });
    try {
        await fs.rename(origen, destino);
        return;
    } catch (e) {
        if (e.code !== 'EXDEV') throw e;
    }
    await fs.copyFile(origen, destino);
    const [a, b] = await Promise.all([fs.stat(origen), fs.stat(destino)]);
    if (a.size !== b.size) {
        await fs.rm(destino, { force: true }).catch(() => {});
        throw new Error('la copia no coincide en tamaño con el original: no se ha movido');
    }
    await fs.rm(origen);
}

/** ¿La ruta web de `textos[]` nombra el fichero `nombre`? (misma forma Unicode o no). */
function nombraFichero(ruta, nombre) {
    if (!ruta || !nombre) return false;
    const a = path.basename(String(ruta)).normalize('NFC');
    const b = path.basename(String(nombre)).normalize('NFC');
    return a === b;
}

/**
 * Lleva el fichero anterior (apartado como «.saliente-*» en su carpeta) a su destino, con su nombre de antes.
 * @returns {Promise<string>} dónde ha quedado
 */
async function sacarFicheroAnterior(apartado, nombreAnterior, actual, doc) {
    if (actual === 'papelera') {
        // Se le devuelve su nombre en un temporal hermano para que en la Papelera se llame como se llamaba.
        const conNombre = path.join(path.dirname(apartado), `.saliente-${Date.now()}`, nombreAnterior);
        await fs.mkdir(path.dirname(conNombre), { recursive: true });
        await fs.rename(apartado, conNombre);
        const sub = await reciclar([conNombre], `fichero-sustituido-${nombreSeguro(doc.titulo)}`);
        if (!sub || (await existe(conNombre))) {
            // reciclar CONSERVA el original si no pudo copiarlo: se devuelve a su apartado y lo trata quien llama.
            await fs.rename(conNombre, apartado).catch(() => {});
            await fs.rm(path.dirname(conNombre), { recursive: true, force: true }).catch(() => {});
            throw new Error('la Papelera no lo admitió');
        }
        await fs.rm(path.dirname(conNombre), { recursive: true, force: true }).catch(() => {});
        return path.join(sub, nombreAnterior);
    }
    if (actual === 'reingestar') {
        const destino = await rutaLibre(path.join(DIR_INBOX, nombreAnterior));
        await moverFichero(apartado, destino);
        return destino;
    }
    const dep = await rutaLibre(path.join(DIR_CUARENTENA, CATEGORIA_REVISION, `${nombreSeguro(doc.titulo)}-${String(doc._id).slice(-6)}`));
    await fs.mkdir(dep, { recursive: true });
    const destino = path.join(dep, nombreAnterior);
    await moverFichero(apartado, destino);
    // Lo que el panel de Cuarentena enseña de un depósito (título + motivo).
    await fs.writeFile(path.join(dep, 'estado.json'), JSON.stringify({
        titulo: `Retirado de «${doc.titulo}»`,
        error: { tipo: 'revision', mensaje: `Fichero sustituido en la ficha ${doc._id}: revisar qué es antes de reingestarlo o descartarlo.` },
        fecha: new Date().toISOString(),
        doc_id: String(doc._id),
        ruta_base: doc.ruta_base || null,
        hash: doc.hash_contenido || null,
    }, null, 2), 'utf8');
    return destino;
}

/**
 * @param {object} opciones
 * @param {string} opciones.rutaTmp         el fichero subido (temporal de multer)
 * @param {string} opciones.nombreOriginal  su nombre tal como lo subió la persona
 * @param {'papelera'|'reingestar'|'revision'} opciones.actual  qué hacer con el fichero que tenía la ficha
 * @returns {Promise<{ok, motivo?, nombre?, actual?, destinoActual?, imagenes?}>}
 */
export async function reemplazarFicheroDoc(db, id, { rutaTmp, nombreOriginal, actual = 'papelera' } = {}) {
    if (!ObjectId.isValid(String(id))) return { ok: false, motivo: 'id inválido' };
    if (!DESTINOS_FICHERO_ACTUAL.includes(actual)) return { ok: false, motivo: `destino del fichero actual no válido («${actual}»)` };
    if (!rutaTmp) return { ok: false, motivo: 'no se recibió el fichero nuevo' };
    const bib = db.collection('biblioteca');
    const doc = await bib.findOne({ _id: new ObjectId(String(id)) });
    if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    if ((doc.formatos || []).includes('papel')) return { ok: false, motivo: 'es un libro en papel: no tiene fichero que sustituir' };
    const carpeta = carpetaDeDoc(doc);
    if (!carpeta) return { ok: false, motivo: 'el documento no tiene carpeta (ruta_base)' };

    // 1) El fichero nuevo: un documento de verdad, no una página de error ni el mismo que ya tiene.
    const nombre = path.basename(String(nombreOriginal || '')).replace(/[<>:"\\|?*\x00-\x1f]+/g, ' ').trim();
    const ext = path.extname(nombre).toLowerCase();
    if (!nombre || !EXT_DOC.includes(ext)) return { ok: false, motivo: `formato no admitido (${ext || 'sin extensión'}): ${EXT_DOC.join(' ')}` };
    const st = await fs.stat(rutaTmp).catch(() => null);
    if (!st || st.size < 1024) return { ok: false, motivo: `el fichero está vacío o es demasiado pequeño (${st ? st.size : 0} B)` };
    if (!firmaValida(await cabecera(rutaTmp).catch(() => Buffer.alloc(8)), ext.slice(1))) {
        return { ok: false, motivo: `el fichero no parece un ${ext.slice(1).toUpperCase()} válido (¿una página de error de la descarga?)` };
    }
    const hash = await calcularHashArchivo(rutaTmp);
    if (doc.hash_contenido && hash === doc.hash_contenido) return { ok: false, motivo: 'es exactamente el mismo fichero que ya tiene la ficha' };
    const otro = await bib.findOne({ $or: [{ hash_contenido: hash }, { 'hashes_anteriores.hash': hash }], _id: { $ne: doc._id } }, { projection: { titulo: 1 } });
    if (otro) return { ok: false, motivo: `ese fichero ya está en la biblioteca: «${otro.titulo}» (${otro._id})`, duplicadoDe: String(otro._id) };

    // 2) El fichero actual: SOLO el que nombra la ficha (`nombre_archivo`, tolerando otra forma Unicode). Si no está,
    //    no se toma «el único documento de la carpeta»: podría ser una versión o un adjunto, y saldría de la carpeta
    //    sin que nada lo dijera (encargo 13 de BiblioLud, M-12). Sin él, solo se coloca el nuevo y no se toca nada más.
    let entradas = [];
    try { entradas = await fs.readdir(carpeta); } catch { /* carpeta aún no existe */ }
    const realActual = doc.nombre_archivo ? nombreEnDisco(entradas, path.basename(String(doc.nombre_archivo))) : null;
    const abs = realActual ? path.join(carpeta, realActual) : null;

    // 3) El nuevo entra primero en un temporal de la propia carpeta (por si se llama igual que el actual).
    await fs.mkdir(carpeta, { recursive: true });
    const marca = Date.now();
    const temporal = path.join(carpeta, `.entrante-${marca}${ext}`);
    // El actual se APARTA dentro de su carpeta (rename: instantáneo y reversible) y solo sale hacia su destino
    // DESPUÉS de guardar la ficha (M-2 bis): si algo falla antes, todo vuelve a como estaba; y un fichero que va al
    // Inbox no llega allí mientras la base aún lo tiene como el fichero de esta ficha.
    const apartado = abs ? path.join(carpeta, `.saliente-${marca}${path.extname(abs)}`) : null;
    let final = null;
    const deshacer = async () => {
        if (final && (await existe(final)) && !(await existe(temporal))) await fs.rename(final, temporal).catch(() => {});
        await fs.rm(temporal, { force: true }).catch(() => {});
        if (apartado && (await existe(apartado)) && !(await existe(abs))) await fs.rename(apartado, abs).catch(() => {});
    };
    try {
        await fs.copyFile(rutaTmp, temporal);
        if ((await fs.stat(temporal)).size !== st.size) throw new Error('la copia del fichero nuevo a su carpeta salió incompleta');
        if (abs) await fs.rename(abs, apartado);
        final = await rutaLibre(path.join(carpeta, nombre));
        await fs.rename(temporal, final);
    } catch (e) {
        await deshacer();
        return { ok: false, motivo: `${e.message}: no se ha cambiado nada` };
    }

    // 4) La ficha: mismo todo; nuevo fichero, hash, formato, páginas. Lo que describía al fichero ANTERIOR se pone
    //    al día (M-2): la entrada de `textos[]` que lo nombraba (el selector del lector), el índice de capítulos (era
    //    del PDF anterior) e `isbn_fichero` (el ISBN de aquel fichero, no del nuevo).
    const stFinal = await fs.stat(final);
    const fmtNuevo = FORMATO_POR_EXT[ext];
    const fmtViejo = doc.nombre_archivo ? FORMATO_POR_EXT[path.extname(doc.nombre_archivo).toLowerCase()] : null;
    // Otro texto del mismo formato (una versión) mantiene ese formato en la ficha.
    const otrosFormatos = new Set([
        ...(doc.versiones || []).map((v) => v.formato),
        ...(doc.textos || []).filter((t) => !nombraFichero(t.ruta, doc.nombre_archivo)).map((t) => t.formato),
    ].filter(Boolean));
    const formatos = [...new Set([
        ...(doc.formatos || []).filter((f) => f !== fmtViejo || otrosFormatos.has(f)),
        fmtNuevo,
    ].filter(Boolean))];
    const ahora = new Date();
    const set = {
        nombre_archivo: path.basename(final),
        formatos,
        hash_contenido: hash, hash_fecha: ahora, hash_mtime: stFinal.mtimeMs, hash_tamano: stFinal.size,
        fecha_actualizacion: ahora,
    };
    if (doc.tamanos) set['tamanos.principal'] = stFinal.size;
    if (Array.isArray(doc.textos) && doc.textos.some((t) => nombraFichero(t.ruta, doc.nombre_archivo))) {
        set.textos = doc.textos.map((t) => (nombraFichero(t.ruta, doc.nombre_archivo)
            ? { ...t, ruta: `${doc.ruta_base}/${path.basename(final)}`, titulo: path.basename(final, ext), formato: fmtNuevo || t.formato }
            : t));
    }
    const unset = {};
    if (ext === '.pdf') {
        const n = await numeroPaginasPdf(final).catch(() => 0);
        if (n) set.paginas = n;
        else if (doc.paginas) unset.paginas = '';
    } else if (doc.paginas) {
        unset.paginas = '';   // las páginas eran las del fichero anterior
    }
    if (doc.capitulos) unset.capitulos = '';
    if (doc.capitulos_incompleto) unset.capitulos_incompleto = '';
    if (doc.isbn_fichero) unset.isbn_fichero = '';
    const destinoLegible = { papelera: 'a la Papelera', reingestar: 'al Inbox (se catalogará aparte)', revision: 'a Cuarentena/revision' }[actual];
    const update = {
        $set: set,
        $push: { alertas_agente: `Fichero sustituido a mano: «${doc.nombre_archivo || '?'}» → «${path.basename(final)}»; el anterior, ${abs ? destinoLegible : 'no estaba en disco'}.` },
    };
    // Solo un fichero DESCARTADO deja su hash en la ficha (para reconocerlo si vuelve a entrar). El que va a
    // reingestarse o a revisión no: la ingesta lo tomaría por esta ficha y lo reciclaría sin catalogarlo.
    if (actual === 'papelera' && doc.hash_contenido) update.$push.hashes_anteriores = { hash: doc.hash_contenido, hasta: ahora };
    if (Object.keys(unset).length) update.$unset = unset;
    try {
        await bib.updateOne({ _id: doc._id }, update);
    } catch (e) {
        await deshacer();
        return { ok: false, motivo: `no se pudo guardar la ficha (${e.message}): no se ha cambiado nada` };
    }

    // 5) Ficha guardada: ahora sí, el anterior sale hacia donde se eligió. Si no puede salir, se queda en la carpeta
    //    con su nombre (o «… (anterior)») y se avisa: nunca se pierde.
    let destinoActual = null;
    let avisoActual = null;
    if (abs) {
        try {
            destinoActual = await sacarFicheroAnterior(apartado, path.basename(abs), actual, doc);
        } catch (e) {
            const queda = await rutaLibre(path.join(carpeta, realActual === path.basename(final)
                ? `${path.basename(realActual, path.extname(realActual))} (anterior)${path.extname(realActual)}`
                : realActual));
            await fs.rename(apartado, queda).catch(() => {});
            avisoActual = `el fichero anterior no pudo ir ${destinoLegible} (${e.message}): se ha quedado en la carpeta como «${path.basename(queda)}»`;
            await bib.updateOne({ _id: doc._id }, { $push: { alertas_agente: `⚠️ ${avisoActual}.` } }).catch(() => {});
        }
    }

    // 6) Las imágenes salían del fichero anterior: se vuelven a extraer del nuevo (las manuales se conservan).
    const actualizado = await bib.findOne({ _id: doc._id });
    const img = await reextraerImagenesDoc(db, actualizado, { solo5mas1: true }).catch((e) => ({ ok: false, motivo: e.message }));
    await indexarDoc(db, doc._id).catch(() => {});
    console.log(`🔁 Fichero sustituido en «${doc.titulo}» (${doc._id}): ${path.basename(final)}; el anterior → ${destinoActual || '(no estaba)'}.`);
    return {
        ok: true,
        nombre: path.basename(final),
        actual,
        destinoActual: destinoActual ? path.relative(RAIZ, String(destinoActual)) : null,
        imagenes: img.ok ? img.n : 0,
        avisoImagenes: img.ok ? null : img.motivo,
        ...(avisoActual ? { avisoActual } : {}),
    };
}
