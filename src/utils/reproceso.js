/**
 * Acciones de un documento desde la ficha del panel que retiran su carpeta del árbol CDU:
 *   · reprocesarDocumento — lo DEVUELVE al Inbox para re-catalogarlo de cero.
 *   · eliminarDocumento   — lo BORRA del catálogo (sin re-ingestar).
 *
 * Ambas: borran el documento de Mongo, lo desvinculan del inventario de su cabecera/colección y de su
 * obra, y RECICLAN su carpeta CDU entera (sidecars, imágenes, registro.json/.marc.xml y el original) a la
 * Papelera — "nunca borrar": es recuperable. reprocesar copia ANTES el original al Inbox (y el Vigilante,
 * si está ACTIVO, lo vuelve a catalogar; si no, espera ahí).
 */
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import AdmZip from 'adm-zip';
import { carpetaDeDoc, EXT_DOC } from '../mantenimiento/util-mantenimiento.js';
import { reciclarCarpeta } from './papelera.js';
import { desindexarDoc } from './indice-busqueda.js';
import { otroDocEnCarpeta } from './carpeta-en-uso.js';
import { recontarRefsDeDocs } from './recuentos-entidades.js';
import { escribirGuia } from './guia-ingesta.js'; // folder-drop «libro-material» (el material viaja al reprocesar)

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..', '..');
const resolver = (p, def) => { const v = p || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_INBOX = resolver(process.env.PATH_INBOX, 'Inbox');

const existe = (p) => fs.access(p).then(() => true).catch(() => false);

/** Borra el doc, lo saca del inventario de su colección y de su obra, y recicla su carpeta CDU. */
async function desvincularYReciclar(db, doc, etiqueta) {
    const carpeta = carpetaDeDoc(doc);
    await db.collection('biblioteca').deleteOne({ _id: doc._id });
    await desindexarDoc(doc._id);   // quitar del índice de búsqueda (re-ingesta lo re-añade)
    await recontarRefsDeDocs(db, doc); // sus autores/editorial tienen un libro menos (utils/recuentos-entidades.js)

    // Quitar de la cabecera/colección (números) y recalcular su recuento.
    if (doc.coleccion) {
        const col = db.collection('colecciones');
        await col.updateOne({ _id: doc.coleccion }, { $pull: { numeros: { _id: doc._id }, numeros_sin_fecha: doc._id } });
        const cab = await col.findOne({ _id: doc.coleccion });
        if (cab) await col.updateOne({ _id: doc.coleccion }, { $set: {
            numeros_presentes: (cab.numeros || []).length,
            revision_requerida: (cab.numeros_sin_fecha || []).length > 0,
        } });
    }

    // Quitar de la obra multivolumen: el hueco del tomo queda como "falta" (_id:null); recalcular.
    if (doc.obra) {
        const col = db.collection('obras');
        const obra = await col.findOne({ _id: doc.obra });
        if (obra) {
            const volumenes = (obra.volumenes || []).map(v => (v && String(v._id) === String(doc._id)) ? { ...v, _id: null } : v);
            const sin = (obra.volumenes_sin_numero || []).filter(id => String(id) !== String(doc._id));
            const presentes = volumenes.filter(v => v && v._id).length;
            const maxNum = obra.total_volumenes || volumenes.length;
            await col.updateOne({ _id: doc.obra }, { $set: {
                volumenes, volumenes_sin_numero: sin, volumenes_presentes: presentes,
                completa: presentes === maxNum && sin.length === 0, fecha_actualizacion: new Date(),
            } });
        }
    }

    // NO reciclar la carpeta si OTRO documento sigue apuntando a ella: es una carpeta COMPARTIDA por colisión
    // de ruta_base (varios docs, misma carpeta). Reciclarla se llevaría los ficheros de los demás a la Papelera
    // — y al reprocesar el siguiente su fichero ya no estaría. Se recicla solo cuando la deja el ÚLTIMO doc
    // (para entonces los ficheros de todos ya se copiaron al Inbox, así que no se pierde nada). Esto además
    // hace SEGURO el botón «Reprocesar» del panel sobre una carpeta compartida, que antes no lo era.
    // También si otro vive DENTRO (carpeta anidada): reciclarla se llevaría la suya (utils/carpeta-en-uso.js).
    const otro = await otroDocEnCarpeta(db, doc.ruta_base, [doc._id]);
    if (otro) { console.log(`  ↔ otros documentos viven en esta carpeta o dentro de ella («${otro.titulo}»): NO se recicla.`); return false; }
    const reciclada = await reciclarCarpeta(carpeta, etiqueta, path.basename(path.dirname(carpeta)));
    return !!reciclada;
}

// ¿El `origen` de una imagen es una EXTRACCIÓN DEL SISTEMA (no un dato del usuario)? Las páginas de un PDF
// rasterizado, portadas embebidas de EPUB o descargadas de la web son derivadas → se re-generan al re-
// ingerir (con las mejoras de extracción/número actuales). Los ESCANEOS del usuario ('escaneo', 'covers',
// 'subida'…) son el DATO ORIGINAL → hay que conservarlos.
const ORIGEN_SISTEMA = /^(pdf:|rasteriz|embebida|openlibrary|apple|fichero_local|remot|isbn-web)/i;
const esImagenUsuario = (origen) => !ORIGEN_SISTEMA.test(String(origen || ''));
// Nombre de fichero seguro a partir del título (para el zip/imagen que se suelta en el Inbox).
const nombreSeguro = (s) => (String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'escaneo');

/**
 * Devuelve el documento al Inbox para re-catalogarlo:
 *   · Si tiene un FICHERO original (pdf/epub/mobi/…) → se envía ese fichero; sus imágenes son extracciones
 *     del sistema y se descartan (se re-extraen al re-ingerir).
 *   · Si es un ESCANEO (imágenes suministradas por el usuario, sin fichero-documento) → se envían TODAS sus
 *     imágenes de contenido: una sola tal cual, o VARIAS empaquetadas en un ZIP (el Vigilante lo expande a
 *     una carpeta-drop y las re-cataloga como un único libro escaneado). Así no se pierde ninguna.
 */
// Sidecar de PRESERVACIÓN (.meta.json) para un reprocesado: los datos CURADOS por el usuario que deben
// SOBREVIVIR a la reingesta (no se re-derivan). El resto —título, autores, CDU, subtítulo, identificadores…—
// lo vuelve a calcular el pipeline. Así reprocesar para arreglar la ficha NO pierde ubicación/colección/nº.
//
// Modo `'identidad'` («Reidentificar desde el contenido», 14-nov): para una ficha cuyo CONTENIDO no es el de su
// fichero (el capítulo sobre Hobbes catalogado como un libro sobre el violín). Se conserva lo TUYO —_id, ubicación,
// valoración, NSFW, NFC, la colección de su carpeta y la obra— y se suelta todo lo bibliográfico, ISBN incluido (era
// el de otro libro: un reproceso conservador lo volvería a imponer). `datos` = lo que la persona confirmó en el
// panel a partir de lo que dice el propio fichero (título, autores, tipo, libro al que pertenece): entra como dato
// del fichero, así que ninguna autoridad lo pisa.
function sidecarPreservar(doc, { modo = 'conservar', datos = null } = {}) {
    const s = {};
    const identidad = modo === 'identidad';
    // El _id se PRESERVA: reprocesar es «los mismos datos de identidad, solo enriquecer». Así la etiqueta
    // NFC (que lleva grabado ?doc=<_id>), la obra (volumenes[]) y cualquier deep-link siguen apuntando bien.
    if (doc._id) s._id = String(doc._id);
    if (doc.coleccion_nombre) s.coleccion_nombre = doc.coleccion_nombre;
    // El nº en la colección deducido solo (coleccion_numero_auto) puede venir del dato equivocado: en modo identidad
    // se vuelve a deducir.
    if (doc.coleccion_numero != null && !(identidad && doc.coleccion_numero_auto)) s.coleccion_numero = doc.coleccion_numero;
    if (doc.obra_titulo) s.obra_titulo = doc.obra_titulo;
    if (doc.volumen_numero != null) s.volumen_numero = doc.volumen_numero;
    if (doc.isbn_obra && !identidad) s.isbn_obra = doc.isbn_obra;
    if (doc.isbn && !identidad) s.isbn = doc.isbn;
    if (doc.ubicacion && (doc.ubicacion.ambito || doc.ubicacion.estanteria)) s.ubicacion = doc.ubicacion;
    if (doc.orden_estanteria != null) s.orden_estanteria = doc.orden_estanteria; // posición física en la balda
    if (doc.valoracion) s.valoracion = doc.valoracion;
    if (doc.nsfw) s.nsfw = true;
    if (doc.nfc && (doc.nfc.uid || doc.nfc.fecha_vinculacion)) s.nfc = doc.nfc;
    if (identidad && datos) {
        const texto = (v, max = 300) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
        if (texto(datos.titulo)) s.titulo = texto(datos.titulo);
        const autores = (Array.isArray(datos.autores) ? datos.autores : String(datos.autores || '').split(/\s*;\s*/))
            .map((a) => texto(a, 120)).filter(Boolean);
        if (autores.length) s.autores = autores;
        if (texto(datos.libro_contenedor)) s.libro_contenedor = texto(datos.libro_contenedor);
        if (TIPOS_IDENTIDAD.has(datos.tipo_recurso)) s.tipo_recurso = datos.tipo_recurso;
    }
    return s;
}
// Tipos que se pueden fijar al reidentificar (los de «🔀 Cambiar tipo» que tienen sentido para un fichero suelto).
const TIPOS_IDENTIDAD = new Set(['libro', 'capitulo', 'articulo', 'apuntes', 'revista']);
async function escribirSidecar(rutaFichero, doc, opciones) {
    const s = sidecarPreservar(doc, opciones);
    if (Object.keys(s).length) { try { await fs.writeFile(rutaFichero + '.meta.json', JSON.stringify(s, null, 2)); } catch { /* best-effort */ } }
}

/**
 * Reprocesa un LIBRO que lleva MATERIAL ADJUNTO (`adjuntos[]`): lo devuelve al Inbox como una CARPETA-DROP
 * «libro-material» con el libro + su sidecar de identidad + el material (cada adjunto de primer nivel) + una
 * guía que FIJA el principal (para que una crítica/anexo grande no lo usurpe) y PRESERVA el flag «solo admin»
 * de cada adjunto. El vigilante recataloga el libro por el pipeline normal y re-adjunta el material intacto
 * (ingestarLibroConMaterial). Así el material VIAJA con el libro en vez de quedarse (recuperable) en la Papelera.
 */
async function reprocesarLibroConMaterial(db, doc, { conservar, carpeta, nombre, id6, sidecar }) {
    const origenPrincipal = path.join(carpeta, nombre);
    let tam = -1;
    try { tam = (await fs.stat(origenPrincipal)).size; } catch { /* no existe */ }
    if (tam <= 0) return { ok: false, motivo: 'no se encuentra el fichero del libro en su carpeta CDU: no se puede reprocesar' };

    // Carpeta-drop propia en el Inbox: «<título> (reproc <id6>)» (nombre seguro + único).
    const base = `${nombreSeguro(doc.titulo)} (reproc ${id6})`;
    let dropDir = path.join(DIR_INBOX, base);
    if (await existe(dropDir)) dropDir = path.join(DIR_INBOX, `${base}-${id6}b`);
    await fs.mkdir(dropDir, { recursive: true });

    // 1) El LIBRO + su sidecar de preservación (identidad: _id, ubicación, colección, valoración, nsfw, nfc…).
    await fs.copyFile(origenPrincipal, path.join(dropDir, nombre));
    if (conservar) await escribirSidecar(path.join(dropDir, nombre), doc, sidecar);

    // 2) El MATERIAL: cada adjunto de primer nivel (adjuntos[].nombre) viaja tal cual (carpeta → copia recursiva).
    //    Se conservan sus metadatos (soloAdmin) para re-aplicarlos tras recatalogar.
    const adjuntosMeta = [];
    let copiados = 0, ausentes = 0;
    for (const a of doc.adjuntos) {
        const src = path.join(carpeta, a.nombre);
        if (!(await existe(src))) { console.warn(`  ⚠️  adjunto «${a.nombre}» no está en disco: no viaja.`); ausentes++; continue; }
        const dst = path.join(dropDir, a.nombre);
        try {
            const st = await fs.stat(src);
            if (st.isDirectory()) await fs.cp(src, dst, { recursive: true, force: true });
            else await fs.copyFile(src, dst);
            adjuntosMeta.push({ nombre: a.nombre, soloAdmin: !!a.soloAdmin });
            copiados++;
        } catch (e) { console.warn(`  ⚠️  adjunto «${a.nombre}» no copiado: ${e.message}`); }
    }

    // 3) La GUÍA «libro-material»: PRINCIPAL fijado explícitamente + metadatos de adjuntos (soloAdmin).
    await escribirGuia(dropDir, { accion: 'libro-material', libro_material: { principal: nombre, adjuntos: adjuntosMeta } });

    // 4) TODO copiado al Inbox → ahora sí se recicla la carpeta CDU original (su material ya está duplicado).
    const reciclada = await desvincularYReciclar(db, doc, 'reprocesado');
    return { ok: true, inbox: path.basename(dropDir), material: copiados, materialAusente: ausentes, libroMaterial: true, reciclada, conservar };
}

/**
 * @param {object} [opciones]
 * @param {boolean} [opciones.conservar=true]  true = CONSERVADOR (escribe el sidecar .meta.json → preserva
 *   _id, ubicación, colección, obra, ISBN, valoración, NSFW, NFC; solo re-deriva los metadatos bibliográficos).
 *   false = PROCESO COMPLETAMENTE NUEVO (sin sidecar): re-identifica TODO desde cero (nuevo _id; se re-lee el
 *   CIP y se recalcula ISBN/título/autor/colección…). Útil cuando el dato guardado es ERRÓNEO (p. ej. un ISBN
 *   equivocado que un reproceso conservador volvería a imponer).
 */
export async function reprocesarDocumento(db, doc, { conservar = true, datos = null } = {}) {
    // conservar: true = conservador · false = nuevo desde cero · 'identidad' = desde el contenido (ver sidecarPreservar).
    const sidecar = { modo: conservar === 'identidad' ? 'identidad' : 'conservar', datos };
    const carpeta = carpetaDeDoc(doc);
    const nombre = doc.nombre_archivo || '';
    const tieneDocOriginal = nombre && EXT_DOC.includes(path.extname(nombre).toLowerCase());
    const id6 = String(doc._id).slice(-6);
    await fs.mkdir(DIR_INBOX, { recursive: true });

    // ── LIBRO CON MATERIAL ADJUNTO (adjuntos[]): el material debe VIAJAR con el libro al reprocesar. Se arma un
    //    folder-drop «libro-material» (recatalogado por el pipeline normal + material re-adjuntado). Requiere
    //    fichero principal (un escaneo puro no es libro-material; ahí el material queda recuperable en Papelera). ──
    const conMaterial = Array.isArray(doc.adjuntos) && doc.adjuntos.length > 0;
    if (conMaterial && tieneDocOriginal) {
        return reprocesarLibroConMaterial(db, doc, { conservar, carpeta, nombre, id6, sidecar });
    }
    if (conMaterial && !tieneDocOriginal) {
        console.warn(`  ⚠️  ${doc._id}: material adjunto en un escaneo (sin fichero principal): irá a la Papelera (recuperable), no viaja al reprocesar.`);
    }

    // ── Documento con fichero original (pdf/epub/…): enviar el fichero; descartar sidecars del sistema. ──
    if (tieneDocOriginal) {
        const origen = path.join(carpeta, nombre);
        let tam = -1;
        try { tam = (await fs.stat(origen)).size; } catch { /* no existe */ }
        if (tam <= 0) return { ok: false, motivo: 'no se encuentra el fichero original en su carpeta CDU: no se puede reprocesar' };
        let destino = path.join(DIR_INBOX, nombre);
        if (await existe(destino)) {
            const ext = path.extname(nombre);
            destino = path.join(DIR_INBOX, `${path.basename(nombre, ext)} (reproc ${id6})${ext}`);
        }
        await fs.copyFile(origen, destino);
        if (conservar) await escribirSidecar(destino, doc, sidecar); // preserva ubicación/colección/nº/isbn/valoración/nsfw/nfc
        // VERSIONES fusionadas (utils/fusionar-versiones.js): sus ficheros viven en esta carpeta y la carpeta va a la
        // Papelera → viajan TAMBIÉN al Inbox, para que no queden solo en la Papelera (que se vacía). Entran como
        // documentos aparte; la fusión de versiones los volverá a reunir.
        const versionesEnviadas = [];
        for (const v of (doc.versiones || [])) {
            const vOrigen = path.join(carpeta, v.nombre_archivo || '');
            if (!v.nombre_archivo || !(await existe(vOrigen))) continue;
            let vDestino = path.join(DIR_INBOX, v.nombre_archivo);
            if (await existe(vDestino)) {
                const ext = path.extname(v.nombre_archivo);
                vDestino = path.join(DIR_INBOX, `${path.basename(v.nombre_archivo, ext)} (reproc ${id6} v${versionesEnviadas.length + 2})${ext}`);
            }
            await fs.copyFile(vOrigen, vDestino);
            versionesEnviadas.push(path.basename(vDestino));
        }
        const reciclada = await desvincularYReciclar(db, doc, 'reprocesado');
        return { ok: true, inbox: path.basename(destino), versiones: versionesEnviadas, reciclada, conservar };
    }

    // ── Escaneo (imágenes = dato del usuario): reunir TODAS las imágenes de contenido y enviarlas. ──
    const imgs = [];
    for (const im of (doc.imagenes || [])) {
        if (!esImagenUsuario(im.origen)) continue;   // saltar extracciones del sistema
        const p = path.join(carpeta, path.basename(im.ruta || ''));
        if (await existe(p)) imgs.push(p);
    }
    // Fallback: si el filtro dejó 0 pero nombre_archivo es una imagen que existe, usarla.
    if (!imgs.length && nombre) { const p = path.join(carpeta, nombre); if (await existe(p)) imgs.push(p); }
    if (!imgs.length) return { ok: false, motivo: 'no se encontraron las imágenes del escaneo en su carpeta CDU: no se puede reprocesar' };

    // Orden CURADO: la PORTADA primero, luego el resto en el orden guardado (doc.imagenes). Al reingerir, la
    // 1ª imagen se toma como portada — sin esto, la reingesta reordena y elige una portada equivocada.
    const portadaBase = doc.portada && path.basename(doc.portada);
    if (portadaBase) { const i = imgs.findIndex((p) => path.basename(p) === portadaBase); if (i > 0) imgs.unshift(imgs.splice(i, 1)[0]); }

    const base = nombreSeguro(doc.titulo);
    let inbox;
    if (imgs.length === 1) {
        // Una sola imagen → enviarla tal cual + su sidecar de preservación.
        let destino = path.join(DIR_INBOX, path.basename(imgs[0]));
        if (await existe(destino)) destino = path.join(DIR_INBOX, `${base} (reproc ${id6})${path.extname(imgs[0]) || '.jpg'}`);
        await fs.copyFile(imgs[0], destino);
        if (conservar) await escribirSidecar(destino, doc, sidecar);
        inbox = path.basename(destino);
    } else {
        // Varias imágenes → ZIP (el Vigilante lo expande y re-cataloga como un único libro escaneado). Se
        // PREFIJAN 001_,002_… para que la expansión conserve el orden y la 1ª (portada) siga siendo la portada.
        const zip = new AdmZip();
        const nombres = imgs.map((p, i) => `${String(i + 1).padStart(3, '0')}_${path.basename(p)}`);
        imgs.forEach((p, i) => zip.addLocalFile(p, '', nombres[i]));
        // Sidecar de preservación DENTRO del zip, emparejado con la 1ª imagen (para que leerOverride lo halle).
        const s = conservar ? sidecarPreservar(doc, sidecar) : {};
        if (Object.keys(s).length && nombres[0]) zip.addFile(`${nombres[0]}.meta.json`, Buffer.from(JSON.stringify(s, null, 2)));
        let destino = path.join(DIR_INBOX, `${base} (reproc ${id6}).zip`);
        if (await existe(destino)) destino = path.join(DIR_INBOX, `${base} (reproc ${id6}-${Date.now().toString().slice(-4)}).zip`);
        zip.writeZip(destino);
        inbox = path.basename(destino);
    }

    const reciclada = await desvincularYReciclar(db, doc, 'reprocesado');
    return { ok: true, inbox, imagenes: imgs.length, reciclada, conservar };
}

/** Elimina el documento del catálogo: borra el registro y recicla su carpeta CDU (recuperable en Papelera). */
export async function eliminarDocumento(db, doc) {
    const reciclada = await desvincularYReciclar(db, doc, 'eliminado');
    return { ok: true, reciclada };
}
