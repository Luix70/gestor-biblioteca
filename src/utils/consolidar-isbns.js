/**
 * CONSOLIDAR UNA FICHA CON TODOS SUS ISBN — una ficha, varias versiones, la información de todas.
 *
 * Regla del usuario (25-dic): el escaneo en PDF de un libro y su edición electrónica son UNA ficha; lo importante es
 * la obra (autores, sinopsis, CDU), cada fichero conserva el ISBN de SUS créditos (`versiones[].isbn`, y el del
 * principal en `isbn_fichero` cuando el de la ficha es otro) y el ISBN principal es intercambiable. Y la información
 * total sale de consultar la autoridad con CADA ISBN distinto: si para el ISBN del EPUB la BNE da un autor que el del
 * PDF no trae, se AÑADE (a los autores o a los colaboradores) — nunca se reemplaza: no se pierde información.
 *
 * Qué hace, con cada ISBN de la ficha (el suyo, el del fichero principal, los de sus versiones y los alternativos de
 * sus créditos — no los de un tomo ni el del conjunto):
 *   · pide la autoridad (`autoridad-isbn·buscarAutoridadPorISBN`: Fichero local y, si hace falta, la BNE en línea);
 *   · la usa SOLO si su título es el de la ficha (`titulo-libro·mismoTituloLibro`): un ISBN alternativo puede ser de
 *     otro libro (los de una lista de «otros títulos», un ISBN mal leído) y traería a su autor (lección del 23-dic:
 *     «Steve Cavanagh» en «El acusado» de Chesterton);
 *   · AÑADE los autores y colaboradores que falten (misma persona = `mismoNombreAutor` / `mismaPersonaLaxa`; los
 *     artefactos —cuentas, «Unknown»— nunca), y rellena huecos (`huecos-autoridad·huecosEscalares`: sinopsis,
 *     páginas, materias por unión, la CDU de la BNE a `cdu_autoridad`, que el Conformador aplica por su prioridad).
 * Personas: solo por `resolver-persona·resolverPersona` (la puerta única). En seco no se resuelve nada (eso CREARÍA
 * autores en la base): solo se informa.
 *
 * Lo usa fusionar-versiones·fusionarDocumentos al unir versiones (mismo ISBN o misma edición con otro ISBN).
 */
import { ObjectId } from 'mongodb';
import { buscarAutoridadPorISBN } from './autoridad-isbn.js';
import { huecosEscalares, mismoNombreAutor } from './huecos-autoridad.js';
import { mismaPersonaLaxa } from './autor-basura.js';
import { esAutorArtefacto } from './parsear-nombre.js';
import { resolverPersona } from './resolver-persona.js';
import { mismoTituloLibro } from './titulo-libro.js';
import { validarISBN, variantesISBN, isbn10a13 } from './identificadores.js';

const MAX_ISBNS = 6;   // una ficha con más ISBN es rara; cada uno es una consulta (y quizá una a la BNE en línea)
const comparable = (v) => { const x = v ? validarISBN(v) : null; return x ? (isbn10a13(x) || x) : null; };
const mismaPersona = (a, b) => mismoNombreAutor(a, b) || mismaPersonaLaxa(a, b);

/** Los ISBN distintos de una ficha que pueden ser de ESTE libro (en orden: el suyo primero). */
export function isbnsDeLaFicha(doc) {
    const lista = [doc?.isbn, doc?.isbn_fichero, ...(doc?.versiones || []).map((v) => v?.isbn)];
    for (const a of doc?.isbns_alternativos || []) {
        if (!a?.isbn || a.rol === 'obra' || a.rol === 'volumen') continue;
        if (a.fuente && !['cip', 'version', 'manual'].includes(a.fuente)) continue;
        lista.push(a.isbn);
    }
    const vistos = new Set();
    const out = [];
    for (const i of lista) {
        const k = comparable(i);
        if (!k || vistos.has(k)) continue;
        vistos.add(k);
        out.push(validarISBN(i));
    }
    return out.slice(0, MAX_ISBNS);
}

/**
 * @param opts.aplicar  false = solo dice qué añadiría (sin resolver personas ni escribir)
 * @param opts.enLinea  false = solo el Fichero local
 * @returns {Promise<{ isbns: number, consultados: number, autores: string[], colaboradores: string[], huecos: string[] }|null>}
 */
export async function consolidarPorIsbns(db, id, { aplicar = true, enLinea = true } = {}) {
    const col = db.collection('biblioteca');
    const doc = await col.findOne({ _id: new ObjectId(String(id)) });
    if (!doc || doc.tipo_recurso === 'revista') return null;
    const isbns = isbnsDeLaFicha(doc);
    if (!isbns.length) return null;

    // Nombres de lo que ya tiene la ficha (en la base son referencias).
    const idsPersonas = [...(doc.autores || []), ...(doc.contribuciones || []).map((c) => c?.persona)].filter(Boolean);
    const personas = idsPersonas.length
        ? new Map((await db.collection('autores').find({ _id: { $in: idsPersonas } }, { projection: { nombre: 1 } }).toArray()).map((p) => [String(p._id), p.nombre]))
        : new Map();
    const autoresYa = (doc.autores || []).map((a) => personas.get(String(a))).filter(Boolean);
    const contribYa = (doc.contribuciones || []).map((c) => ({ nombre: personas.get(String(c?.persona)), rol: c?.rol })).filter((c) => c.nombre);

    const nuevosAutores = [];
    const nuevasContrib = [];
    let base = { ...doc };   // lo que se va sabiendo: un hueco rellenado por un ISBN no lo rellena otra vez el siguiente
    const set = {};
    const huecos = [];
    let consultados = 0;
    for (const isbn of isbns) {
        const reg = await buscarAutoridadPorISBN(variantesISBN(isbn), { enLinea }).catch(() => null);
        if (!reg?.titulo || !mismoTituloLibro(doc.titulo, reg.titulo)) continue;
        consultados++;
        const todasPersonas = () => [...autoresYa, ...nuevosAutores, ...contribYa.map((c) => c.nombre), ...nuevasContrib.map((c) => c.nombre)];
        for (const nombre of reg.autores || []) {
            if (!nombre || esAutorArtefacto(nombre)) continue;
            if (todasPersonas().some((x) => mismaPersona(x, nombre))) continue;
            nuevosAutores.push(nombre);
        }
        for (const c of reg.contribuciones_nombres || []) {
            if (!c?.nombre || !c.rol || c.rol === 'autor' || esAutorArtefacto(c.nombre)) continue;
            // Una persona que ya es autora no es además su traductora (las fichas de autoridad la repiten con otro rol).
            if ([...autoresYa, ...nuevosAutores].some((x) => mismaPersona(x, c.nombre))) continue;
            if ([...contribYa, ...nuevasContrib].some((x) => x.rol === c.rol && mismaPersona(x.nombre, c.nombre))) continue;
            nuevasContrib.push({ nombre: c.nombre, rol: c.rol });
        }
        const h = huecosEscalares(base, reg);
        Object.assign(set, h.set);
        base = { ...base, ...h.set };
        for (const c of h.cambios) if (!huecos.includes(c.campo)) huecos.push(c.campo);
    }
    const resumen = { isbns: isbns.length, consultados, autores: nuevosAutores, colaboradores: nuevasContrib.map((c) => `${c.nombre} (${c.rol})`), huecos };
    if (!aplicar || (!nuevosAutores.length && !nuevasContrib.length && !huecos.length)) return resumen;

    // Personas → referencias, por la puerta única.
    if (nuevosAutores.length) {
        const ids = [];
        for (const n of nuevosAutores) {
            const p = await resolverPersona(db, n).catch(() => null);
            if (p?._id && !(doc.autores || []).some((a) => String(a) === String(p._id)) && !ids.some((x) => String(x) === String(p._id))) ids.push(p._id);
        }
        if (ids.length) set.autores = [...(doc.autores || []), ...ids];
    }
    if (nuevasContrib.length) {
        const contribs = [...(doc.contribuciones || [])];
        for (const c of nuevasContrib) {
            const p = await resolverPersona(db, c.nombre).catch(() => null);
            if (p?._id && !contribs.some((x) => String(x.persona) === String(p._id) && x.rol === c.rol)) contribs.push({ persona: p._id, rol: c.rol });
        }
        if (contribs.length > (doc.contribuciones || []).length) set.contribuciones = contribs;
    }
    if (!Object.keys(set).length) return resumen;
    const partes = [
        resumen.autores.length ? `autores añadidos: ${resumen.autores.join(', ')}` : null,
        resumen.colaboradores.length ? `colaboradores añadidos: ${resumen.colaboradores.join(', ')}` : null,
        huecos.length ? `huecos rellenados: ${huecos.join(', ')}` : null,
    ].filter(Boolean);
    await col.updateOne({ _id: doc._id }, {
        $set: { ...set, fecha_actualizacion: new Date() },
        $push: { alertas_agente: `Datos consolidados con sus ${consultados} ISBN (${partes.join('; ')}). Nada se ha quitado.` },
    });
    return resumen;
}
