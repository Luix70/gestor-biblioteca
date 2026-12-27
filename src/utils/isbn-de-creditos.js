/**
 * EL ISBN DE LA PÁGINA DE CRÉDITOS, para lo ya catalogado — motor de scripts/isbn-de-creditos.js.
 *
 * Regla del usuario (25-dic): el ISBN impreso en la página de créditos del propio fichero prevalece; de los que lista,
 * el de la edición electrónica de su formato (PDF, EPUB), o la electrónica sin más; si solo lista los del papel, uno de
 * ellos antes que uno que los créditos no mencionan. La ingesta ya lo aplica (lector-pdf, orquestador·EPUB,
 * isbn-archivo, con la misma elección: isbn-formato·elegirIsbnDeCreditos); esto lo aplica a las fichas que entraron
 * antes. Medido 25-dic: de 72.636 fichas digitales, 7.788 tienen en sus créditos un ISBN de ebook distinto del suyo.
 *
 * Al cambiar el ISBN: el anterior pasa a `isbns_alternativos` (nada se pierde) y los de los créditos se guardan con su
 * etiqueta. `fecha_actualizacion` sube, así que la campaña «Versiones del mismo libro» une luego la ficha con la que ya
 * tuviera ese ISBN (otro formato del mismo libro). Si el ISBN anterior NO aparece en los créditos, sus datos (título,
 * autores, editorial…) pueden ser de otro libro: la ficha se apunta en la selección SELECCION_CREDITOS.
 */
import { ObjectId } from 'mongodb';
import { carpetaDeDoc, archivoOriginal } from '../mantenimiento/util-mantenimiento.js';
import { creditosDeArchivo } from './isbn-archivo.js';
import { elegirIsbnDeCreditos, subformatoDeFichero, rolesDeCreditos } from './isbn-formato.js';
import { validarISBN, isbn10a13 } from './identificadores.js';
import { indexarDoc } from './indice-busqueda.js';
import { crearSeleccion, anadirDocs } from './selecciones.js';

export const SELECCION_CREDITOS = 'ISBN de los créditos por revisar';

/** Campos que necesita la decisión (y los que se comparan antes de aplicar: `antes`). */
export const PROY_CREDITOS = {
    isbn: 1, isbn_fichero: 1, isbns_alternativos: 1, titulo: 1, nombre_archivo: 1, ruta_base: 1, formatos: 1, obra: 1,
    volumen_numero: 1, tipo_recurso: 1, isbn_provisional: 1, isbn_dudoso: 1, versiones: 1,
};

const comparable = (v) => { const x = v ? validarISBN(v) : null; return x ? (isbn10a13(x) || x) : null; };

/**
 * ¿Puede tener una página de créditos que decida su ISBN? Libro digital en PDF, EPUB o MOBI/AZW3, que no sea tomo de una obra
 * (sus créditos listan los ISBN de todos los tomos y el del conjunto: eso lo decide la lógica de tomos), ni con un ISBN
 * provisional o dudoso (los eligió la identificación de edición, que ya sabe que el fichero no traía uno).
 */
export function esCandidatoCreditos(doc) {
    if (!doc || doc.tipo_recurso !== 'libro' || !doc.nombre_archivo) return false;
    if ((doc.formatos || []).includes('papel')) return false;
    if (doc.obra || doc.volumen_numero != null) return false;
    if (doc.isbn_provisional || doc.isbn_dudoso) return false;
    // MOBI/AZW3 también desde el 27-dic (sus créditos, al principio o al final: lector-mobi·textoCreditosMobi).
    return !!subformatoDeFichero(doc.nombre_archivo);
}

/**
 * Lee la página de créditos del fichero de `doc` y decide. Solo LEE.
 * @returns {Promise<{ clase: 'cambiar'|'igual'|'se-queda'|'sin-creditos'|'sin-fichero', isbn?, motivo?, revisar?, creditos? }>}
 */
export async function decidirIsbnDeCreditos(doc) {
    const abs = await archivoOriginal(carpetaDeDoc(doc), doc.nombre_archivo).catch(() => null);
    if (!abs) return { clase: 'sin-fichero' };
    const creditos = await creditosDeArchivo(abs);
    if (!creditos.length) return { clase: 'sin-creditos' };
    const sub = subformatoDeFichero(doc.nombre_archivo);
    // El ISBN que lleva ESTE fichero: el de la ficha, o su isbn_fichero si la ficha unida lleva el de otra versión.
    const actual = doc.isbn_fichero || doc.isbn || null;
    const eleccion = elegirIsbnDeCreditos(creditos, sub, actual);
    // ¿Está el ISBN actual en los créditos? Si no, lo que se dedujo de él puede ser de otro libro.
    const kActual = comparable(actual);
    const enCreditos = !!kActual && creditos.some((c) => comparable(c.isbn) === kActual);
    if (!eleccion) {
        // Se queda: o ya es el de sus créditos, o es uno que los créditos no imprimen y no listan un electrónico
        // mejor (Harvard: solo catalogan la edición impresa; el ISBN del PDF está en el nombre).
        return { clase: enCreditos ? 'igual' : 'se-queda', creditos: rolesDeCreditos(creditos) };
    }
    const revisar = !!kActual && !enCreditos;
    return { clase: 'cambiar', isbn: eleccion.isbn, motivo: eleccion.motivo, revisar, creditos: rolesDeCreditos(creditos) };
}

/**
 * Aplica la decisión: nuevo ISBN, el anterior a los alternativos, los de los créditos con su etiqueta.
 * @param decision  { isbn, motivo, revisar, creditos } de decidirIsbnDeCreditos (o del guion del seco)
 */
export async function aplicarIsbnDeCreditos(db, doc, decision) {
    const col = db.collection('biblioteca');
    // De 13 cifras también lo que ya decidió un seco anterior con el ISBN tal cual lo imprimían los créditos (de 10).
    const valido = validarISBN(decision.isbn);
    const nuevo = valido ? (isbn10a13(valido) || valido) : null;
    if (!nuevo) return { ok: false, motivo: 'ISBN no válido' };
    // ¿Es el ISBN de la ficha o solo el de su fichero principal (una ficha unida que lleva el de otra versión)?
    const delFichero = !!doc.isbn_fichero && comparable(doc.isbn_fichero) !== comparable(doc.isbn);
    const anterior = delFichero ? doc.isbn_fichero : doc.isbn;
    const kNuevo = comparable(nuevo);

    // Alternativos: los que había (sin el nuevo), el anterior y los de los créditos con su etiqueta.
    const alts = [];
    const vistos = new Set([delFichero ? comparable(doc.isbn) : kNuevo].filter(Boolean));
    const meter = (a) => {
        const k = comparable(a?.isbn);
        if (!k || vistos.has(k)) return;
        vistos.add(k);
        const x = { isbn: validarISBN(a.isbn), rol: a.rol || 'otro', fuente: a.fuente || 'cip' };
        if (a.etiqueta) x.etiqueta = String(a.etiqueta).slice(0, 40);
        alts.push(x);
    };
    for (const a of doc.isbns_alternativos || []) meter(a);
    if (anterior) {
        const enCreditos = (decision.creditos || []).find((c) => comparable(c.isbn) === comparable(anterior));
        meter(enCreditos ? { ...enCreditos, fuente: 'cip' } : { isbn: anterior, rol: 'otro', fuente: 'anterior' });
    }
    for (const c of decision.creditos || []) meter({ ...c, fuente: 'cip' });

    const set = { fecha_actualizacion: new Date() };
    if (delFichero) set.isbn_fichero = nuevo; else set.isbn = nuevo;
    if (alts.length) set.isbns_alternativos = alts;
    await col.updateOne({ _id: doc._id }, {
        $set: set,
        $push: { alertas_agente: `ISBN ${nuevo} (antes ${anterior || 'ninguno'}) porque ${decision.motivo}; el anterior se conserva en los ISBN alternativos.${decision.revisar ? ' El anterior NO aparece en los créditos: lo que se dedujo de él (título, autores, editorial…) puede ser de otro libro — revisar.' : ''}` },
    });
    await indexarDoc(db, doc._id).catch(() => {});
    return { ok: true };
}

/** Las fichas cuyo ISBN anterior no estaba en sus créditos, a la selección de revisión (se añaden, no se reemplazan). */
export async function apuntarCreditosParaRevisar(db, ids) {
    if (!ids.length) return;
    const ya = await db.collection('selecciones').findOne({ nombre: SELECCION_CREDITOS }, { projection: { _id: 1 } });
    const lista = ids.map((x) => new ObjectId(String(x)));
    if (ya) await anadirDocs(db, ya._id, lista);
    else await crearSeleccion(db, {
        nombre: SELECCION_CREDITOS, docs: lista,
        descripcion: 'Su ISBN se cambió por el de su PÁGINA DE CRÉDITOS, y el que tenía no aparece en ellos: lo que se dedujo de aquel (título, autores, editorial, sinopsis, CDU) puede ser de otro libro. Compara la ficha con el fichero.',
    });
}
