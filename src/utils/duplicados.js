/**
 * Resolución de DUPLICADOS de Cuarentena (panel).
 *
 * Cuando un fichero entrante comparte identificador (isbn→issn→título) con un documento ya
 * catalogado PERO su contenido difiere, servicio-ingesta lo deja en Cuarentena/duplicados/<dep>/
 * (con su estado.json y `documento_existente_id`). Aquí se COMPARA el catalogado con el entrante
 * y, con la decisión del usuario, se RESUELVE:
 *
 *   - quedarse 'existente' → el entrante se descarta a la Papelera; el catalogado queda intacto.
 *   - quedarse 'entrante'  → se retira el catalogado (carpeta a la Papelera + se borra su doc) y el
 *                            entrante vuelve al Inbox para RE-CATALOGARSE limpio (reusa el pipeline;
 *                            el documento resultante es nuevo y correcto). Política de desempate por
 *                            defecto (la recomendación): el MÁS GRANDE / con MÁS PÁGINAS.
 *
 * Seguridad: política "nunca borrar" (todo va a Papelera vía reciclar; un depósito/carpeta solo se
 * elimina cuando se confirma que sus ficheros de datos ya están reciclados). Un TOMO de obra
 * multivolumen NO se puede sustituir por aquí (rompería la obra) → se rechaza con aviso.
 */
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../database.js';
import { carpetaDeDoc, archivoOriginal, numeroPaginasPdf } from '../mantenimiento/util-mantenimiento.js';
import { calcularHashArchivo } from './hash-archivo.js';
import { constants as fsConst } from 'fs';
import { reciclar, reciclarCarpeta } from './papelera.js';
import { destinoLibre } from './mover-arbol.js';
import { retirarRestoDeDeposito } from './deposito-cuarentena.js';
import { otroDocEnCarpeta } from './carpeta-en-uso.js';
import { eliminarDocumento } from './reproceso.js';
import { resolverNombres, aRegistroLegible, escribirSidecars } from './registro.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..', '..');
const resolver = (p, def) => { const v = p || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_CUARENTENA = resolver(process.env.PATH_CUARENTENA, 'Cuarentena');
const DIR_INBOX = resolver(process.env.PATH_INBOX, 'Inbox');

// Resuelve el id relativo ("duplicados/<dep>") a una carpeta REAL bajo Cuarentena (anti-traversal).
function depositoDe(idRel) {
    const partes = String(idRel || '').split('/').map(s => path.basename(s)).filter(Boolean);
    if (partes.length < 2) return null;
    return path.join(DIR_CUARENTENA, ...partes);
}

// Métricas de un fichero para comparar: tamaño, páginas (PDF), fecha, formato y si es LEGIBLE.
export async function metricasFichero(ruta) {
    if (!ruta) return { existe: false, legible: false };
    let st; try { st = await fs.stat(ruta); } catch { return { existe: false, legible: false }; }
    const ext = path.extname(ruta).toLowerCase();
    let paginas = null;
    if (ext === '.pdf') paginas = await numeroPaginasPdf(ruta).catch(() => null);
    // PDF legible = pdfinfo dio páginas (>0); otros formatos: basta que no sea de 0 bytes.
    const legible = st.size > 0 && (ext === '.pdf' ? !!(paginas && paginas > 0) : true);
    return { existe: true, ruta, archivo: path.basename(ruta), bytes: st.size, mtime: st.mtimeMs, paginas, legible, ext, formato: ext.slice(1) };
}
const metricas = metricasFichero; // alias interno (compararDuplicado lo usa).

// Política de desempate "mismo formato, contenido distinto": gana el MÁS GRANDE; empate de tamaño
// → el MÁS RECIENTE. Si el catalogado no tiene fichero, gana el entrante (lo aporta).
export function ganaEntrante(ex, en) {
    if (!en.existe) return false;
    if (!ex.existe) return true;
    if (en.bytes !== ex.bytes) return en.bytes > ex.bytes;
    return en.mtime > ex.mtime;
}

/**
 * Sustituye el fichero del documento `doc` por `ficheroNuevo` y SINCRONIZA la BD: actualiza
 * nombre_archivo, hash_contenido y paginas, y regenera registro.json/.marc.xml. El fichero viejo
 * (distinto) va a la Papelera. NO toca el `ficheroNuevo` de origen (eso lo decide el llamante).
 * Lo usan tanto la ingesta en vivo (servicio-ingesta) como el script de backlog.
 */
export async function reemplazarFicheroDeDoc(doc, ficheroNuevo) {
    const db = await conectarDB();
    const carpeta = carpetaDeDoc(doc);
    await fs.mkdir(carpeta, { recursive: true });
    const viejo = await archivoOriginal(carpeta, doc.nombre_archivo);
    if (viejo) await reciclar([viejo], `reemplazado-${doc.isbn || doc.titulo || String(doc._id)}`);
    const destino = path.join(carpeta, path.basename(ficheroNuevo));
    await fs.copyFile(ficheroNuevo, destino);
    const hash = await calcularHashArchivo(destino).catch(() => null);
    const paginas = path.extname(destino).toLowerCase() === '.pdf' ? await numeroPaginasPdf(destino).catch(() => null) : null;
    const set = { nombre_archivo: path.basename(ficheroNuevo) };
    if (hash) set.hash_contenido = hash;
    if (paginas) set.paginas = paginas;
    await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: set });
    const docAct = { ...doc, ...set };
    const nombres = await resolverNombres(db, docAct);
    await escribirSidecars(carpeta, aRegistroLegible(docAct, nombres)).catch(() => {});
    return { _id: doc._id, ...set };
}

// Desempate (política "más grande / más páginas") + guardas de legibilidad e identidad.
// Exportada para poder testearla sin Mongo ni ficheros.
export function decidir(ex, en, identico) {
    if (!en.existe || !en.legible) return ['existente', 'el entrante no es legible'];
    if (!ex.existe || !ex.legible) return ['entrante', 'el catalogado no está o no es legible'];
    if (identico) return ['existente', 'contenido idéntico (mismo hash)'];
    if (ex.paginas != null && en.paginas != null && ex.paginas !== en.paginas)
        return en.paginas > ex.paginas
            ? ['entrante', `más páginas (${en.paginas} vs ${ex.paginas})`]
            : ['existente', `más páginas (${ex.paginas} vs ${en.paginas})`];
    if (en.bytes !== ex.bytes)
        return en.bytes > ex.bytes
            ? ['entrante', `mayor tamaño (${(en.bytes / 1e6).toFixed(1)} vs ${(ex.bytes / 1e6).toFixed(1)} MB)`]
            : ['existente', `mayor tamaño (${(ex.bytes / 1e6).toFixed(1)} vs ${(en.bytes / 1e6).toFixed(1)} MB)`];
    return ['existente', 'empate: se conserva el catalogado'];
}

/** Compara el documento catalogado con el fichero entrante de un depósito de duplicados. */
export async function compararDuplicado(idRel) {
    const depDir = depositoDe(idRel);
    if (!depDir) return { ok: false, motivo: 'identificador de depósito inválido' };
    let estado; try { estado = JSON.parse(await fs.readFile(path.join(depDir, 'estado.json'), 'utf8')); }
    catch { return { ok: false, motivo: 'depósito sin estado.json' }; }

    // Entrante: el (único) fichero del depósito.
    const ents = await fs.readdir(depDir).catch(() => []);
    const archEntrante = ents.find(n => n !== 'estado.json');
    const en = await metricas(archEntrante ? path.join(depDir, archEntrante) : null);

    // Catalogado: documento de Mongo + su fichero en el árbol CDU.
    const idExist = estado.documento_existente_id;
    let doc = null, rutaEx = null, ex = { existe: false, legible: false };
    if (idExist && ObjectId.isValid(idExist)) {
        const db = await conectarDB();
        doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(idExist) });
        if (doc) { rutaEx = await archivoOriginal(carpetaDeDoc(doc), doc.nombre_archivo); ex = await metricas(rutaEx); }
    }

    // Idéntico solo si MISMO tamaño (pre-filtro barato) y mismo hash.
    let identico = false;
    if (ex.existe && en.existe && ex.bytes === en.bytes) {
        const [h1, h2] = await Promise.all([
            calcularHashArchivo(rutaEx).catch(() => null),
            calcularHashArchivo(path.join(depDir, archEntrante)).catch(() => null),
        ]);
        identico = !!(h1 && h2 && h1 === h2);
    }

    const [recomendado, motivo] = decidir(ex, en, identico);
    return {
        ok: true,
        id: idRel,
        titulo: estado.titulo || doc?.titulo || null,
        identificador: estado.identificador || null,
        existente: doc
            ? { _id: String(doc._id), titulo: doc.titulo || null, isbn: doc.isbn || doc.issn || null,
                año_edicion: doc.año_edicion || null, es_obra: !!doc.obra, ...ex }
            : { existe: false, legible: false, motivo: 'documento no encontrado en Mongo (posible huérfano)' },
        entrante: en,
        identico, recomendado, motivo,
    };
}

// ── Paso al Inbox en dos tiempos ──────────────────────────────────────────────────────────────────────────
// Antes se copiaba directamente al nombre final y DESPUÉS se escribía el .meta.json (el vigilante podía coger el
// fichero sin sus pistas) y, en «entrante», la ficha catalogada ya estaba borrada cuando se descubría que la copia
// fallaba (informe de BiblioLud I-3). Ahora: 1) cada fichero se copia al Inbox con un nombre OCULTO («.entrante-…»,
// el vigilante ignora lo que empieza por punto) y se comprueba su tamaño; 2) solo si todos llegaron enteros se
// hace lo irreversible; 3) se escriben las pistas y se renombran a su nombre libre («X (2).pdf» si ya hay uno:
// nunca se pisa nada del Inbox, I-5).

/** Copia los ficheros del depósito al Inbox con nombre oculto. {ok, preparados:[{origen,tmp}], motivo}. */
async function prepararEnInbox(ficheros) {
    await fs.mkdir(DIR_INBOX, { recursive: true });
    const preparados = [];
    for (const f of ficheros) {
        const tmp = path.join(DIR_INBOX, `.entrante-${Date.now()}-${preparados.length}-${path.basename(f)}`);
        try {
            await fs.copyFile(f, tmp, fsConst.COPYFILE_EXCL);
            preparados.push({ origen: f, tmp });
            const [o, d] = await Promise.all([fs.stat(f), fs.stat(tmp)]);
            if (o.size !== d.size) throw new Error(`copia incompleta (${d.size} de ${o.size} bytes)`);
        } catch (e) {
            await deshacerPreparados(preparados);
            return { ok: false, preparados: [], motivo: `no se pudo copiar «${path.basename(f)}» al Inbox (${e.message})` };
        }
    }
    return { ok: true, preparados };
}

async function deshacerPreparados(preparados) {
    for (const p of preparados) await fs.rm(p.tmp, { force: true }).catch(() => {});
}

/** Da a cada copia oculta su nombre libre en el Inbox (con su .meta.json ANTES, si lo lleva) y quita el original del
 *  depósito. Devuelve cuántos quedaron en el Inbox. */
async function confirmarEnInbox(preparados, meta = null) {
    let movidos = 0;
    for (const p of preparados) {
        try {
            const destino = await destinoLibre(path.join(DIR_INBOX, path.basename(p.origen)));
            if (meta) await fs.writeFile(destino + '.meta.json', JSON.stringify(meta, null, 2), 'utf8');
            await fs.rename(p.tmp, destino);
            await fs.rm(p.origen, { force: true });
            movidos++;
        } catch (e) {
            console.warn(`⚠️ Duplicados: «${path.basename(p.origen)}» se quedó como ${p.tmp} (${e.message}).`);
        }
    }
    return movidos;
}

/** Ficheros del entrante (solo ficheros: una subcarpeta del depósito se va con su resto a la Papelera). */
async function ficherosDelDeposito(depDir) {
    const ents = await fs.readdir(depDir, { withFileTypes: true }).catch(() => []);
    return ents.filter((e) => e.isFile() && e.name !== 'estado.json').map((e) => path.join(depDir, e.name));
}

/**
 * Resuelve un depósito de duplicados con la decisión del usuario.
 * @param {string} idRel    "duplicados/<dep>"
 * @param {'existente'|'entrante'|'ambos'} quedarse  cuál se conserva
 * Siempre que algo no se hace, la respuesta lleva `motivo` (ok:false) y nada ha cambiado.
 */
export async function resolverDuplicado(idRel, quedarse) {
    if (!['existente', 'entrante', 'ambos'].includes(quedarse))
        return { ok: false, motivo: "quedarse debe ser 'existente', 'entrante' o 'ambos'" };
    const depDir = depositoDe(idRel);
    if (!depDir) return { ok: false, motivo: 'identificador de depósito inválido' };
    let estado; try { estado = JSON.parse(await fs.readFile(path.join(depDir, 'estado.json'), 'utf8')); }
    catch { return { ok: false, motivo: 'depósito sin estado.json' }; }
    const etiqueta = estado.identificador || estado.titulo || 'recurso';
    const ficherosEntrante = await ficherosDelDeposito(depDir);

    // ── Conservar el CATALOGADO: el depósito ENTERO (entrante, sus subcarpetas y su estado) a la Papelera. ──
    if (quedarse === 'existente') {
        const dest = await reciclarCarpeta(depDir, `duplicado-descartado-${etiqueta}`, 'duplicados');
        if (!dest) return { ok: false, motivo: 'no se pudo mover el depósito a la Papelera (sin cambios)' };
        return { ok: true, accion: 'entrante-descartado', deposito_eliminado: true, aviso: null };
    }

    if (!ficherosEntrante.length) return { ok: false, motivo: 'el depósito no tiene el fichero entrante (sin cambios)' };

    // ── Conservar AMBOS: el catalogado queda intacto y el entrante vuelve al Inbox con un override
    //    forzar_nuevo (.meta.json) para catalogarse como documento DISTINTO (otra edición/ejemplar). ──
    if (quedarse === 'ambos') {
        const prep = await prepararEnInbox(ficherosEntrante);
        if (!prep.ok) return { ok: false, motivo: `${prep.motivo} (sin cambios)` };
        const movidos = await confirmarEnInbox(prep.preparados, { forzar_nuevo: true });
        if (movidos === ficherosEntrante.length) await retirarRestoDeDeposito(depDir, 'duplicados', 'duplicado-resto');
        return { ok: movidos > 0, accion: 'entrante-reingestado-como-distinto', movidos, total: ficherosEntrante.length,
            aviso: movidos === ficherosEntrante.length ? null : 'algún fichero no se pudo mover al Inbox: depósito conservado' };
    }

    // ── Conservar el ENTRANTE: retirar el catalogado y re-catalogar el entrante limpio. ──
    const idExist = estado.documento_existente_id;
    const db = await conectarDB();
    const doc = (idExist && ObjectId.isValid(idExist))
        ? await db.collection('biblioteca').findOne({ _id: new ObjectId(idExist) }) : null;

    // Todo lo que impide hacerlo se mira ANTES de tocar nada (I-2).
    if (doc?.obra)
        return { ok: false, motivo: 'el catalogado es un TOMO de obra multivolumen: resuélvelo desde Obras para no romper la obra (sin cambios)' };
    if (doc && Array.isArray(doc.versiones) && doc.versiones.length)
        return { ok: false, motivo: `el catalogado tiene ${doc.versiones.length} versión(es) fusionada(s) en su ficha: resuélvelo desde «🗂️ Versiones» para no perderlas (sin cambios)` };
    if (doc && !doc.ruta_base) {
        // Sin `ruta_base` no se sabe cuál es su carpeta: la que se calcula por su CDU puede ser la de OTRA ficha, y
        // otroDocEnCarpeta no tiene con qué comprobarlo (encargo 14 de BiblioLud, N-5).
        return { ok: false, motivo: 'la ficha catalogada no tiene carpeta registrada (ruta_base): no se sabe qué carpeta retirar; resuélvelo a mano (sin cambios)' };
    }
    if (doc) {
        // Una carpeta que es también de OTRA ficha (o con otra dentro) no se recicla: se llevaría sus ficheros.
        const otro = await otroDocEnCarpeta(db, doc.ruta_base, [doc._id]);
        if (otro) return { ok: false, motivo: `la carpeta del catalogado es también de la ficha ${otro._id}: resuélvelo a mano (sin cambios)` };
    }

    // 1) El entrante, copiado y comprobado en el Inbox (oculto) ANTES de retirar nada (I-3).
    const prep = await prepararEnInbox(ficherosEntrante);
    if (!prep.ok) return { ok: false, motivo: `${prep.motivo} (sin cambios)` };

    if (doc) {
        // 2) La carpeta del catalogado ENTERA a la Papelera (copia el árbol, verifica nº de ficheros y bytes, y solo
        //    entonces borra el origen). Si no se pudo, el origen sigue intacto y de verdad no ha cambiado nada.
        const carpeta = carpetaDeDoc(doc);
        const hayCarpeta = await fs.stat(carpeta).then((st) => st.isDirectory(), () => false);
        if (hayCarpeta) {
            const reciclada = await reciclarCarpeta(carpeta, `reemplazado-${doc.isbn || doc.titulo || String(doc._id)}`,
                path.basename(path.dirname(carpeta)));
            if (!reciclada) {
                await deshacerPreparados(prep.preparados);
                return { ok: false, motivo: 'no se pudo reciclar la carpeta del catalogado: acción cancelada (sin cambios)' };
            }
        }
        // 3) La ficha, con TODO lo que la nombra: colección, obra, índice de búsqueda y recuentos de autores
        //    (reproceso·eliminarDocumento; antes un deleteOne suelto que además se tragaba su error, I-4).
        try {
            await eliminarDocumento(db, doc);
        } catch (e) {
            await deshacerPreparados(prep.preparados);
            return { ok: false, motivo: `la carpeta del catalogado ya está en la Papelera (se puede restaurar), pero no se pudo borrar su ficha: ${e.message}` };
        }
    }

    // 4) El entrante pasa a su nombre libre en el Inbox; lo que quede del depósito, a la Papelera.
    const movidos = await confirmarEnInbox(prep.preparados);
    if (movidos === ficherosEntrante.length) await retirarRestoDeDeposito(depDir, 'duplicados', 'duplicado-resto');
    return {
        ok: movidos > 0,
        accion: 'catalogado-retirado-y-entrante-reingestado',
        doc_eliminado: doc ? String(doc._id) : null,
        movidos, total: ficherosEntrante.length,
        aviso: movidos === ficherosEntrante.length ? null : 'algún fichero del entrante no se pudo mover al Inbox: depósito conservado',
        ...(movidos > 0 ? {} : { motivo: 'el entrante no llegó al Inbox: sigue en el depósito' }),
    };
}
