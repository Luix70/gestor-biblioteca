/**
 * COMPLETAR un documento YA catalogado — adjuntarle los ficheros que le faltaban: el PDF/EPUB de un audiolibro
 * que solo tenía audio, o los audios de un libro que solo tenía texto. Es la cara «a posteriori» de la ingesta:
 * la biblioteca real se completa por partes (primero aparece el audio, meses después el texto).
 *
 * Los ficheros se COPIAN a la carpeta del propio documento y se registran EN ÉL:
 *   · audio → `audios[]`  (playlist del reproductor de la ficha)
 *   · texto → `textos[]`  (selector del visor: PDF / EPUB / anexo…)
 *   · lo demás → se queda en la carpeta como material (visible en «🗂️ Archivos»), sin visor.
 * El árbol se protege con `ruta_fija` para que Integridad no pode lo añadido.
 *
 * `textos[]` es SIMÉTRICO a `audios[]` ({ruta,titulo,formato,orden}) y RETROCOMPATIBLE: `nombre_archivo` sigue
 * siendo el texto PRINCIPAL (el que abre el visor por defecto); al añadir un 2º texto se SIEMBRA `textos[]` con
 * el que ya había, para que el selector los ofrezca todos. El $jsonSchema está abierto → no requiere setup-mongo.
 *
 * PRINCIPIO: solo AÑADE. Nunca borra ni pisa un fichero existente (si el nombre choca, se renombra « (2)»).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { carpetaDeDoc, DIR_CDU, MARCA_RUTA_FIJA } from '../mantenimiento/util-mantenimiento.js';
import { esAudio } from './lector-audio.js';
import { indexarDoc } from './indice-busqueda.js';
import { reciclar } from './papelera.js'; // la versión vieja de un adjunto reemplazado va a la Papelera (nunca borrar)

// Textos ABRIBLES en el visor de la ficha (los que sabe abrir `initLector`), ext → formato del $jsonSchema.
const FORMATO_TEXTO = {
    '.pdf': 'pdf', '.epub': 'epub', '.mobi': 'mobi', '.azw': 'mobi', '.azw3': 'mobi',
    '.djvu': 'djvu', '.djv': 'djvu', '.cbz': 'cbz', '.cbr': 'cbr', '.cb7': 'cb7', '.chm': 'chm',
    '.docx': 'docx', '.doc': 'doc',
};
const formatoDe = (n) => FORMATO_TEXTO[path.extname(n).toLowerCase()] || null;
const esTexto = (n) => !!formatoDe(n);

const webDe = (abs) => '/recursos/' + path.relative(DIR_CDU, abs).split(path.sep).join('/');
const tituloDe = (n) => path.basename(n, path.extname(n)).replace(/[_.]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

/** Nombre libre en `dir`: NUNCA se pisa un fichero existente (solo añadimos). */
async function nombreLibre(dir, nombre) {
    const ext = path.extname(nombre), base = path.basename(nombre, ext);
    let destino = path.join(dir, nombre);
    for (let i = 2; await fs.access(destino).then(() => true, () => false); i++) destino = path.join(dir, `${base} (${i})${ext}`);
    return destino;
}

// Limpia una ruta RELATIVA subida (webkitRelativePath): quita «..», rutas absolutas y segmentos vacíos → nunca
// escribe fuera de la carpeta del documento. Devuelve la ruta con el separador del sistema.
function sanearRel(rel) {
    const partes = String(rel || '')
        .split(/[\\/]+/)
        .map((s) => s.trim())
        .filter((s) => s && s !== '.' && s !== '..');
    return partes.join(path.sep);
}
// Ruta libre PRESERVANDO subcarpetas: si «Software/bin/run.exe» ya existe, prueba «Software/bin/run (2).exe».
async function rutaLibrePreservando(base, rel) {
    const destino0 = path.join(base, rel);
    if (!(await fs.access(destino0).then(() => true, () => false))) return destino0;
    const ext = path.extname(rel);
    const sinExt = rel.slice(0, rel.length - ext.length);
    for (let i = 2; ; i++) {
        const d = path.join(base, `${sinExt} (${i})${ext}`);
        if (!(await fs.access(d).then(() => true, () => false))) return d;
    }
}

/**
 * ¿Por qué un elemento de PRIMER NIVEL de la carpeta del documento NO puede tratarse como adjunto (M-16)? Devuelve
 * el motivo, o null si es material normal. Un adjunto es lo que ACOMPAÑA al libro; no lo son:
 *   · los sidecars y marcas (registro.json, registro.marc.xml, .ruta_fija, cualquier «.algo», *.meta.json): son la
 *     copia de la ficha y las marcas de la casa;
 *   · el fichero principal (`nombre_archivo`) y los de sus versiones (`versiones[].nombre_archivo`): son el libro;
 *   · una carpeta que contiene ficheros que la ficha NOMBRA (pistas de `audios[]`, textos del visor `textos[]`,
 *     imágenes o portada): quitarla dejaría el reproductor, el visor o el carrusel apuntando a nada;
 *   · «Capítulos/», donde «Unir capítulos» deja los capítulos originales: es su única copia por capítulo.
 * Lo usan «quitar adjunto» (se niega) y «adjuntar material» (no mete nada dentro de una de ellas: si lo hiciera, la
 * carpeta entera quedaría apuntada como adjunto y «quitarlo» después se llevaría, por ejemplo, los audios).
 */
export function motivoElementoProtegido(doc, nombre) {
    const n = String(nombre || '');
    if (!n) return 'nombre vacío';
    if (n.startsWith('.') || /^registro\.(json|marc\.xml)$/i.test(n) || /\.meta\.json$/i.test(n)) {
        return 'es una copia de la ficha o una marca del sistema, no un adjunto';
    }
    if (doc?.nombre_archivo && n === doc.nombre_archivo) return 'es el fichero principal del documento';
    if ((doc?.versiones || []).some((v) => v?.nombre_archivo === n)) return 'es el fichero de una versión del documento';
    if (n === 'Capítulos') return 'guarda los capítulos originales de «Unir capítulos» (su única copia por capítulo)';
    // Rutas web que la ficha nombra, bajo `${ruta_base}/<nombre>/…` o iguales a `${ruta_base}/<nombre>`.
    const base = String(doc?.ruta_base || '').replace(/\/+$/, '');
    if (base) {
        const dentro = (ruta) => {
            const r = String(ruta || '');
            return r === `${base}/${n}` || r.startsWith(`${base}/${n}/`);
        };
        if ((doc.audios || []).some((a) => dentro(a?.ruta))) return 'contiene pistas del reproductor de audio de la ficha';
        if ((doc.textos || []).some((t) => dentro(t?.ruta))) return 'contiene textos del visor de la ficha';
        if ((doc.imagenes || []).some((i) => dentro(typeof i === 'string' ? i : i?.ruta)) || dentro(doc.portada)) {
            return 'contiene imágenes o la portada de la ficha';
        }
    }
    return null;
}

/**
 * ADJUNTAR MATERIAL VERBATIM a un documento YA catalogado: una CARPETA entera (software de ejemplo, datasets)
 * o un fichero suelto (un PDF con la crítica del libro), encontrados DESPUÉS de ingerir. Se copian a la carpeta
 * del documento CONSERVANDO su estructura de subcarpetas, y quedan visibles en «🗂️ Archivos» y en la sección
 * «📎 Material» de la ficha. A diferencia de `completarDoc` (que clasifica cada fichero como audio/texto/visor),
 * aquí NADA se interpreta: es material que ACOMPAÑA al libro, tal cual. Solo AÑADE; nunca pisa (renombra « (2)»).
 * @param items [{ ruta: <abs temporal>, rel: <ruta relativa que preserva la carpeta, p. ej. "Soft/bin/x.exe"> }]
 */
export async function adjuntarMaterial(db, id, { items = [], soloAdmin = false } = {}) {
    if (!ObjectId.isValid(String(id))) return { ok: false, motivo: 'id inválido' };
    if (!items.length) return { ok: false, motivo: 'no se recibió nada que adjuntar' };
    const bib = db.collection('biblioteca');
    const doc = await bib.findOne({ _id: new ObjectId(String(id)) });
    if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    const carpeta = carpetaDeDoc(doc);
    if (!carpeta) return { ok: false, motivo: 'el documento no tiene carpeta (ruta_base) donde adjuntar' };
    await fs.mkdir(carpeta, { recursive: true });

    const topNuevos = new Set();   // elementos de primer nivel (carpeta o fichero) que se han añadido
    const rechazados = [];         // lo que iba DENTRO de una carpeta que no es material (M-16)
    let copiados = 0;
    for (const it of items) {
        const rel = sanearRel(it.rel);
        if (!rel) continue;
        // Dentro de una carpeta que la ficha usa (Audio/, la de sus textos, Capítulos/…) no se adjunta nada: la
        // carpeta entera pasaría a ser «un adjunto» y quitarlo se llevaría lo que la ficha nombra (M-16). Un
        // fichero SUELTO con el nombre del principal o de un sidecar no choca: la ruta libre le da « (2)».
        const partes = rel.split('/');
        if (partes.length > 1) {
            const motivo = motivoElementoProtegido(doc, partes[0]);
            if (motivo) { rechazados.push({ rel, motivo: `«${partes[0]}» ${motivo}` }); continue; }
        }
        const destino = await rutaLibrePreservando(carpeta, rel);
        try {
            await fs.mkdir(path.dirname(destino), { recursive: true });
            await fs.copyFile(it.ruta, destino);
            copiados++;
            // Elemento de PRIMER NIVEL: si el rel llevaba subcarpeta se toma la raíz; si no, el propio fichero
            // (con su posible « (2)» de la ruta libre → path.relative sobre el destino real).
            topNuevos.add(path.relative(carpeta, destino).split(path.sep)[0]);
        } catch (e) {
            console.warn(`[Adjuntar] no se pudo copiar «${rel}»: ${e.message}`);
        }
    }
    if (!copiados) {
        return rechazados.length
            ? { ok: false, motivo: `nada que adjuntar: ${rechazados[0].motivo}`, rechazados }
            : { ok: false, motivo: 'no se pudo copiar ningún fichero' };
    }

    // REGISTRO ESTRUCTURADO `adjuntos[]`: una entrada por elemento de PRIMER NIVEL (carpeta o fichero). Es lo
    // que permite marcar «solo admin» por adjunto, la descarga selectiva y el viaje en el reprocesado. Se FUNDE
    // con lo que ya hubiera (por `nombre`, que es único en disco). `material_adjunto` = nº de entradas (badge).
    const previos = Array.isArray(doc.adjuntos) ? doc.adjuntos : [];
    const porNombre = new Map(previos.map((a) => [a.nombre, a]));
    for (const nombre of topNuevos) {
        let tipo = 'fichero', bytes = 0;
        try { const st = await fs.stat(path.join(carpeta, nombre)); tipo = st.isDirectory() ? 'carpeta' : 'fichero'; bytes = st.isDirectory() ? 0 : st.size; } catch { /* recién copiado */ }
        // Añadir a un elemento que YA existía y estaba reservado no lo abre: «solo admin» se conserva (M-5). Lo
        // reservado se quita a mano, con su botón, nunca de paso al subir algo.
        const previo = porNombre.get(nombre);
        porNombre.set(nombre, { ...(previo || {}), nombre, tipo, soloAdmin: !!soloAdmin || !!previo?.soloAdmin, bytes, fecha: new Date() });
    }
    const adjuntos = [...porNombre.values()];

    await bib.updateOne({ _id: doc._id }, { $set: { adjuntos, ruta_fija: true, material_adjunto: adjuntos.length, fecha_actualizacion: new Date() } });
    await fs.writeFile(path.join(carpeta, MARCA_RUTA_FIJA), `material adjunto: ${doc.titulo || doc._id}\n`).catch(() => {});
    await indexarDoc(db, doc._id).catch(() => { /* índice best-effort */ });
    return {
        ok: true, _id: String(doc._id), copiados, elementos: topNuevos.size, material_adjunto: adjuntos.length,
        ...(rechazados.length ? { rechazados } : {}),
    };
}

/**
 * REEMPLAZAR un adjunto de tipo FICHERO por una versión nueva (flujo «descárgalo, edítalo, vuélvelo a subir»):
 * se recicla la versión vieja a la Papelera (nunca se pierde) y el fichero nuevo ocupa su sitio CONSERVANDO el
 * `nombre` del adjunto (su identidad y su enlace de descarga no cambian) y su marca `soloAdmin`. Solo aplica a
 * un adjunto `tipo:'fichero'` — una carpeta no se «reemplaza» por un fichero. Se actualizan bytes y fecha.
 * @param nombre  nombre del adjunto (entrada de primer nivel, única en disco).
 * @param rutaTmp ruta absoluta del fichero subido (temporal de multer).
 */
export async function reemplazarAdjunto(db, id, { nombre, rutaTmp } = {}) {
    if (!ObjectId.isValid(String(id))) return { ok: false, motivo: 'id inválido' };
    if (!nombre || /[\\/]/.test(nombre) || nombre === '..' || nombre === '.') return { ok: false, motivo: 'adjunto no válido' };
    if (!rutaTmp) return { ok: false, motivo: 'no se recibió el fichero de reemplazo' };
    const bib = db.collection('biblioteca');
    const doc = await bib.findOne({ _id: new ObjectId(String(id)) });
    if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    const carpeta = carpetaDeDoc(doc);
    if (!carpeta) return { ok: false, motivo: 'el documento no tiene carpeta (ruta_base)' };
    const adj = (doc.adjuntos || []).find((a) => a.nombre === nombre);
    if (!adj) return { ok: false, motivo: 'adjunto no encontrado' };
    if (adj.tipo === 'carpeta') return { ok: false, motivo: 'no se puede reemplazar una carpeta (solo un fichero)' };

    // Destino DENTRO de la carpeta del documento (guarda contra path traversal).
    const destino = path.resolve(path.join(carpeta, nombre));
    const raiz = path.resolve(carpeta);
    if (destino !== raiz && !destino.startsWith(raiz + path.sep)) return { ok: false, motivo: 'ruta no permitida' };

    // Reciclar la versión vieja (si está en disco) a la Papelera y colocar la nueva con el MISMO nombre.
    // Si la Papelera no lo admite, `reciclar` lo CONSERVA en su sitio: entonces no se sigue, o el copyFile lo pisaría
    // y la versión vieja se perdería (M-6).
    if (await fs.access(destino).then(() => true, () => false)) {
        await reciclar([destino], `adjunto-reemplazado-${doc.titulo || doc._id}`).catch(() => null);
        if (await fs.access(destino).then(() => true, () => false)) {
            return { ok: false, motivo: 'la Papelera no admitió la versión anterior del adjunto: no se ha cambiado nada' };
        }
    }
    try {
        await fs.copyFile(rutaTmp, destino);
    } catch (e) {
        return { ok: false, motivo: `no se pudo colocar el fichero nuevo (${e.message}); la versión anterior está en la Papelera` };
    }
    let bytes = 0; try { bytes = (await fs.stat(destino)).size; } catch { /* recién copiado */ }

    // Actualizar SOLO esta entrada de adjuntos[] (bytes + fecha); conservar soloAdmin y el resto.
    const adjuntos = (doc.adjuntos || []).map((a) => (a.nombre === nombre ? { ...a, tipo: 'fichero', bytes, fecha: new Date() } : a));
    await bib.updateOne({ _id: doc._id }, { $set: { adjuntos, ruta_fija: true, fecha_actualizacion: new Date() } });
    await indexarDoc(db, doc._id).catch(() => { /* índice best-effort */ });
    return { ok: true, _id: String(doc._id), nombre, bytes };
}

/**
 * Adjunta `ficheros` (ya subidos a un temporal) al documento `id`.
 * @param ficheros  [{ ruta: <abs del temporal>, nombre: <nombre original> }]
 * @param naturaleza 'audiolibro' → reclasifica a audiolibro; 'libro' → deja de serlo; null → no toca.
 */
export async function completarDoc(db, id, { ficheros = [], naturaleza = null } = {}) {
    if (!ObjectId.isValid(String(id))) return { ok: false, motivo: 'id inválido' };
    if (!ficheros.length) return { ok: false, motivo: 'no se recibió ningún fichero' };

    const bib = db.collection('biblioteca');
    const doc = await bib.findOne({ _id: new ObjectId(String(id)) });
    if (!doc) return { ok: false, motivo: 'documento no encontrado' };
    const carpeta = carpetaDeDoc(doc);
    if (!carpeta) return { ok: false, motivo: 'el documento no tiene carpeta (ruta_base) donde adjuntar' };
    await fs.mkdir(carpeta, { recursive: true });

    // Estado actual: se AMPLÍA, nunca se pisa.
    const audios = [...(doc.audios || [])];
    const textos = [...(doc.textos || [])];
    // Siembra retrocompatible: el texto principal que ya tenía el doc entra el PRIMERO en `textos[]`, para que
    // el selector del visor lo siga ofreciendo junto a los nuevos.
    if (!textos.length && doc.nombre_archivo && doc.ruta_base && esTexto(doc.nombre_archivo)) {
        textos.push({
            ruta: `${doc.ruta_base}/${doc.nombre_archivo}`,
            titulo: tituloDe(doc.nombre_archivo),
            formato: formatoDe(doc.nombre_archivo),
            orden: 1,
        });
    }

    const anadidos = { audio: 0, texto: 0, material: 0 };
    for (const f of ficheros) {
        const nombre = path.basename(f.nombre || f.ruta || '');
        if (!nombre) continue;
        const destino = await nombreLibre(carpeta, nombre);
        try {
            await fs.copyFile(f.ruta, destino);
        } catch (e) {
            console.warn(`[Completar] no se pudo copiar «${nombre}»: ${e.message}`);
            continue;
        }
        const web = webDe(destino);
        const nomFinal = path.basename(destino);
        if (esAudio(nomFinal)) { audios.push({ ruta: web, titulo: tituloDe(nomFinal), orden: audios.length + 1 }); anadidos.audio++; }
        else if (esTexto(nomFinal)) { textos.push({ ruta: web, titulo: tituloDe(nomFinal), formato: formatoDe(nomFinal), orden: textos.length + 1 }); anadidos.texto++; }
        else anadidos.material++;   // sin visor: se queda como material en la carpeta («🗂️ Archivos»)
    }
    if (!anadidos.audio && !anadidos.texto && !anadidos.material)
        return { ok: false, motivo: 'no se pudo copiar ningún fichero' };

    // `formatos` (enum del $jsonSchema): unión de lo que ya había + audio + el formato de cada texto.
    const formatos = new Set(doc.formatos || []);
    if (anadidos.audio) formatos.add('audio');
    for (const t of textos) if (t.formato) formatos.add(t.formato);

    const set = { formatos: [...formatos], ruta_fija: true, fecha_actualizacion: new Date() };
    if (audios.length) set.audios = audios.map((a, i) => ({ ...a, orden: i + 1 }));
    if (textos.length) set.textos = textos.map((t, i) => ({ ...t, orden: i + 1 }));
    // Si el doc no tenía texto principal (audiolibro puro) y ahora sí, el 1º pasa a abrir el visor.
    if (!doc.nombre_archivo && textos.length) set.nombre_archivo = path.basename(textos[0].ruta);
    // Destino elegido en el diálogo: el audio puede o no convertir la obra en audiolibro (un manual con audio
    // de apoyo NO es un audiolibro; una novela leída sí). Si no se pide nada, la naturaleza no se toca.
    if (naturaleza === 'audiolibro') set.naturaleza = 'audiolibro';
    const quitar = naturaleza === 'libro' && doc.naturaleza === 'audiolibro';   // deja de ser audiolibro

    // `$unset` y no `naturaleza: null`: el esquema lo admite, pero la regla de la casa es no guardar nulos.
    await bib.updateOne({ _id: doc._id }, quitar ? { $set: set, $unset: { naturaleza: '' } } : { $set: set });
    // Marcador del árbol preservado: el explorador de la ficha sube hasta él y muestra TODO lo adjuntado, e
    // Integridad deja de considerar «huérfanos» los ficheros nuevos de la carpeta.
    await fs.writeFile(path.join(carpeta, MARCA_RUTA_FIJA), `completado: ${doc.titulo || doc._id}\n`).catch(() => {});
    await indexarDoc(db, doc._id).catch(() => { /* índice best-effort */ });

    return {
        ok: true, _id: String(doc._id), anadidos,
        audios: audios.length, textos: textos.length, formatos: [...formatos],
        naturaleza: quitar ? null : (set.naturaleza !== undefined ? set.naturaleza : (doc.naturaleza || null)),
    };
}
