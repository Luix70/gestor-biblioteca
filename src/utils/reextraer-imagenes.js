/**
 * RE-EXTRAER las imágenes de catalogación de un documento desde su PROPIO fichero (acción de la Búsqueda sobre
 * la selección). Vuelve al fichero original y regenera la PORTADA y —si se pide— las imágenes de catalogación
 * (5 páginas frontales + contraportada, con salto de páginas en blanco), REEMPLAZANDO las actuales (equivocadas
 * o compartidas). Reutiliza toda la extracción de la ingesta (rasterizarFrontalesPdf, cubierta EPUB, muestra
 * DjVu, páginas de cómic). ANTI-PÉRDIDA: conserva las imágenes DEL USUARIO (utils/origen-imagen.js), y los
 * ficheros de imagen viejos quedan en disco (no se borran; escribirImagen crea ficheros nuevos).
 *
 * Trabajo en 2º plano con progreso + cancelación (mismo patrón que el borrado en lote).
 */
import { ObjectId } from 'mongodb';
import { conectarDB } from '../database.js';
import { carpetaDeDoc, webDeDoc, archivoOriginal, numeroPaginasPdf, escribirImagen } from '../mantenimiento/util-mantenimiento.js';
import { detectarTipo } from '../orquestador.js';
import { rasterizarFrontalesPdf } from './ocr-pdf.js';
import { extraerMetadatosEpub } from './lector-epub.js';
import { leerMobi } from './lector-mobi.js';
import { leerChm } from './lector-chm.js';
import { paginasMuestraDjvu } from './djvu.js';
import { leerPaginaComic } from './comic-paginas.js';
import { bufferPortadaPorISBN } from './portadas-isbn.js';
import { indexarDoc } from './indice-busqueda.js';
import { cargarArtefactos, esImagenArtefacto } from './portadas-artefacto.js';
import { esImagenDeUsuario } from './origen-imagen.js';
import { iniciarTrabajoLote, motivoOcupado, trabajoLoteEnCurso, estadoConHistorial } from './trabajos-lote.js';

/**
 * Re-extrae las imágenes de UN documento. `solo5mas1=true` → portada + páginas de catalogación (5+1); false →
 * solo la portada. Devuelve { ok, n } o { ok:false, motivo }. Best-effort (nunca lanza al llamador del lote).
 */
export async function reextraerImagenesDoc(db, doc, { solo5mas1 = true } = {}) {
    const carpeta = carpetaDeDoc(doc);
    // Se pasa el nombre_archivo del propio documento: si la carpeta la comparten varios libros (colección mal
    // clasificada), sin esto se sacaría la portada del fichero equivocado. (Ver archivoOriginal.)
    const original = await archivoOriginal(carpeta, doc.nombre_archivo).catch(() => null);
    const tipo = original ? detectarTipo(original) : null;

    let buffers = [];
    try {
        if (tipo === 'pdf') {
            const nPag = doc.paginas || (await numeroPaginasPdf(original).catch(() => 0)) || 2;
            const renders = await rasterizarFrontalesPdf(original, nPag);   // portada + frontales + contraportada (salta blancos)
            buffers = solo5mas1 ? renders.map((r) => r.buffer) : renders.slice(0, 1).map((r) => r.buffer);
        } else if (tipo === 'djvu') {
            const m = await paginasMuestraDjvu(original).catch(() => null);
            const b64 = solo5mas1 ? (m?.muestra || []).map((x) => x.base64) : [m?.cubierta_base64];
            buffers = b64.filter(Boolean).map((s) => Buffer.from(s, 'base64'));
        } else if (tipo === 'epub') {
            const cub = (await extraerMetadatosEpub(original).catch(() => ({}))).cubierta_base64;
            if (cub) buffers = [Buffer.from(cub, 'base64')];
        } else if (tipo === 'comic') {
            const n = solo5mas1 ? 5 : 1;
            for (let i = 0; i < n; i++) { const p = await leerPaginaComic(original, i).catch(() => null); if (p?.buffer) buffers.push(p.buffer); else break; }
        } else if (tipo === 'mobi') {
            // MOBI/AZW: solo cubierta embebida (EXTH+coverOffset), no hay secuencia de páginas que rasterizar.
            const m = await leerMobi(original).catch(() => null);
            if (m?.portada?.buf?.length) buffers = [m.portada.buf];
        } else if (tipo === 'chm') {
            // CHM: imagen «cover/front» o la JPG/PNG mayor del paquete (los de solo texto no traen ninguna).
            const c = await leerChm(original).catch(() => null);
            if (c?.portada?.buf?.length) buffers = [c.portada.buf];
        }
    } catch (e) { return { ok: false, motivo: e.message }; }

    // Sin fichero del que sacar nada y con IMÁGENES PROPIAS (las fotos de un libro de papel, una portada subida): no
    // se toca. Lo único que se podría poner es una portada bajada por el ISBN, que no es la de este ejemplar (P-1).
    const propias = (doc.imagenes || []).filter((im) => im && esImagenDeUsuario(im.origen));
    if (!buffers.length && !original && propias.length) {
        return { ok: false, motivo: `sin fichero del que sacar imágenes y con ${propias.length} imagen(es) propias (fotos): no se cambian` };
    }

    // Último recurso: formatos sin cubierta extraíble (Word/RAR/ZIP), CHM de solo texto, MOBI con DRM, o un
    // documento SIN fichero (software/ISO catalogado por carpeta) → PORTADA REMOTA por ISBN reuniendo TODAS las
    // fuentes que ya usa la ingesta (OpenLibrary + Amazon + Google Books), no solo OpenLibrary.
    buffers = buffers.filter((b) => Buffer.isBuffer(b) && b.length);
    // PORTADA ARTEFACTO (una imagen que es la «portada» de libros distintos: banner de un grupo de ripeo, logo de un
    // maquetador…): fuera. Si no queda ninguna, se cae a la portada remota por ISBN (abajo).
    await cargarArtefactos();
    buffers = buffers.filter((b) => !esImagenArtefacto(b));
    if (!buffers.length && doc.isbn) { const r = await bufferPortadaPorISBN(doc.isbn); if (r) buffers = [r]; }
    if (!buffers.length)
        return { ok: false, motivo: original ? `no se pudo extraer ninguna imagen (${tipo})` : 'sin fichero original ni portada remota por ISBN' };

    // Conserva las imágenes DEL USUARIO (fotos del libro de papel, portada subida, añadidas a mano… — criterio único
    // de utils/origen-imagen.js): no se pierden (P-1). Las del SISTEMA se reemplazan por las recién extraídas (sus
    // ficheros viejos quedan en disco, sin referenciar → nunca se borra nada aquí). «Solo la portada» cambia SOLO la
    // portada: las demás imágenes del sistema (páginas de catalogación) se quedan (P-4).
    const nuevas = [];
    for (const [i, buf] of buffers.entries()) {
        const { web } = await escribirImagen(carpeta, webDeDoc(doc), buf, i === 0 ? 'portada' : 'pagina');
        nuevas.push({ ruta: web, tipo: i === 0 ? 'portada' : 'otra', origen: 'reextraccion' });
    }
    const portadaVieja = doc.portada || null;
    const seQuedan = (doc.imagenes || []).filter((im) => im && (esImagenDeUsuario(im.origen)
        || (!solo5mas1 && im.ruta !== portadaVieja && im.tipo !== 'portada')));
    const imagenes = [...nuevas, ...seQuedan.map((im) => ({ ...im, tipo: 'otra' }))];
    await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: { imagenes, portada: nuevas[0].ruta, fecha_actualizacion: new Date() } });
    await indexarDoc(db, doc._id).catch(() => {});
    return { ok: true, n: nuevas.length };
}

// ── LOTE en 2º plano (para la acción de la Búsqueda sobre la selección) ──────────────────────────────────
const PROY = { titulo: 1, imagenes: 1, portada: 1, ruta_base: 1, paginas: 1, formatos: 1, nombre_archivo: 1, cdu: 1, isbn: 1 };
let trabajo = { en_curso: false, total: 0, hechos: 0, ok: 0, fallidos: 0, titulo: '', cancelar: false, ts: null };
export function estadoReextraccion() { return estadoConHistorial('reextraer-imagenes', { ...trabajo }); }
export function cancelarReextraccion() {
    // Sin trabajo en curso se dice (P-10), como /documentos/eliminar-lote/cancelar.
    if (!trabajo.en_curso) return { ok: false, motivo: 'no hay ningún trabajo en curso' };
    trabajo.cancelar = true;
    return { ok: true, cancelando: true, hechos: trabajo.hechos, total: trabajo.total };
}

export function lanzarReextraccion({ ids, solo5mas1 = true } = {}) {
    if (trabajo.en_curso) return { ok: false, motivo: 'ya hay una re-extracción en curso' };
    const lista = (Array.isArray(ids) ? ids : String(ids || '').split(','))
        .map((x) => String(x).trim()).filter((x) => ObjectId.isValid(x)).map((x) => new ObjectId(x));
    if (!lista.length) return { ok: false, motivo: 'no se recibió ningún documento válido' };
    // Un solo trabajo por lotes a la vez, sea cual sea (P-15; utils/trabajos-lote.js).
    if (trabajoLoteEnCurso()) return { ok: false, motivo: motivoOcupado() };
    trabajo = { en_curso: true, total: lista.length, hechos: 0, ok: 0, fallidos: 0, titulo: '', cancelar: false, ts: new Date().toISOString() };
    const turno = iniciarTrabajoLote('reextraer-imagenes', 'Re-extraer imágenes', () => trabajo);   // guarda su estado en disco (P-16)
    (async () => {
        try {
            const db = await conectarDB();
            for (const _id of lista) {
                if (trabajo.cancelar) break;
                const doc = await db.collection('biblioteca').findOne({ _id }, { projection: PROY }).catch(() => null);
                trabajo.titulo = doc?.titulo || '';
                if (doc) {
                    try { const r = await reextraerImagenesDoc(db, doc, { solo5mas1 }); if (r.ok) trabajo.ok++; else trabajo.fallidos++; }
                    catch { trabajo.fallidos++; }
                } else trabajo.fallidos++;
                trabajo.hechos++;
            }
        } catch { /* el lote nunca tumba el servidor */ }
        finally { trabajo.en_curso = false; turno?.fin(); }
    })();
    return { ok: true, total: lista.length };
}
