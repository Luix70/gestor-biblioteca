/**
 * Autores con el ROL pegado al nombre: «Abbott, Andrew(Author)», «Nic Fields (Author), Peter Dennis
 * (Illustrator)», «Jody Enders (Editor and Translator)» (30-dic).
 *
 * Venían del metadato de autor de los PDF de varias editoriales universitarias, y la cadena entraba entera
 * como UNA persona: 581 fichas de autor, 600 libros, 126 de ellas repetidas junto a la ficha limpia de la misma
 * persona. La ingesta ya lo lee bien (`autor-normalizar·personasConRol`, dentro de `depurarAutores`); esto
 * arregla lo que ya está catalogado, con la misma función:
 *
 *   · UNA persona y rol «autor» (562 de 581): la ficha se RENOMBRA sin el rol, o, si la persona ya existe con el
 *     nombre limpio, se FUSIONA en ella (`gestion-autores·fusionarAutores`, que mueve todas sus referencias).
 *   · Varias personas, o un rol que no es «autor» (editor, traductor, ilustrador…): en cada libro, la ficha se
 *     sustituye por cada persona con su papel — autores en `autores`, el resto en `contribuciones` (en un
 *     cómic, el ilustrador es coautor) — y la ficha vieja se borra si queda sin libros. Cada libro guarda en
 *     `deshacer[]` sus autores y colaboraciones de antes.
 *   · Lo que no parece una persona («The Reality of Cold Fusion (introduction)», «… Gale Group») no se toca:
 *     se lista para mirarlo a mano.
 *   · Los nombres alternativos con el rol pegado pierden el rol.
 *
 * Un seco no escribe nada (ni crea personas: `resolverPersona(…, {escribir:false})`).
 */
import { ObjectId } from 'mongodb';
import { personasConRol, quitarRolDelNombre } from './autor-normalizar.js';
import { resolverPersona, clavesDeAutor } from './resolver-persona.js';
import { fusionarAutores, eliminarAutoresVacios } from './gestion-autores.js';
import { esComicPorDatos } from './contribuciones.js';
import { recontarRefsDeDocs } from './recuentos-entidades.js';
import { indexarDoc } from './indice-busqueda.js';
import { progreso } from './progreso-cli.js';

// Candidatos en Mongo (amplio; la decisión fina la toma personasConRol).
const PATRON_ROL = '\\(\\s*(authors?|autor|editors?|editora?s?|eds?\\.|translators?|traductor|illustrators?|introduction|foreword|preface|contributors?|narrator|compilers?|afterword|hrsg)';

// Un «nombre» que es un título o una entidad, no una persona: no se reparte, se lista.
const RE_NO_PERSONA = /^(?:the|a|an|el|la|los|las|le|les)\s|\b(?:group|inc\.?|press|publish(?:ing|ers?)|verlag|society|dictionary|association|institute|university|company|corporation)\b/i;

const PROY_DOC = { autores: 1, contribuciones: 1, titulo: 1, naturaleza: 1, formatos: 1, cdu: 1, tipo_documento: 1 };

/** Ids de los libros que nombran a esta persona (como autor o como colaborador). */
async function librosDe(db, id) {
    return db.collection('biblioteca')
        .find({ $or: [{ autores: id }, { 'contribuciones.persona': id }] }, { projection: PROY_DOC })
        .toArray();
}

/** Alternativos sin el rol pegado, sin repetidos y sin el nombre principal. null si no cambian. */
function alternativosLimpios(lista, nombreFinal) {
    if (!Array.isArray(lista) || !lista.length) return null;
    const limpia = [...new Set(lista.map((x) => quitarRolDelNombre(x)).filter((x) => x && x !== nombreFinal))];
    const igual = limpia.length === lista.length && limpia.every((x, i) => x === lista[i]);
    return igual ? null : limpia;
}

/**
 * @returns {Promise<object>} resumen con las listas para el informe del script.
 */
export async function repararAutoresConRol(db, { ejecutar = false, limite = 0 } = {}) {
    const col = db.collection('autores');
    const filtro = { $or: [
        { nombre: { $regex: PATRON_ROL, $options: 'i' } },
        { nombres_alternativos: { $regex: PATRON_ROL, $options: 'i' } },
    ] };
    let candidatos = await col.find(filtro, { projection: { nombre: 1, nombres_alternativos: 1 } }).toArray();
    if (limite > 0) candidatos = candidatos.slice(0, limite);

    const r = {
        candidatos: candidatos.length,
        renombrados: [], fusionados: [], repartidos: [], soloAlternativos: [], aMano: [], sinAutores: [], errores: [],
        librosTocados: 0,
    };
    const docsTocados = new Set();
    const barra = progreso(candidatos.length, 'Autores con el rol pegado');

    for (const e of candidatos) {
        try {
            const personas = personasConRol(e.nombre);

            // ── Sin rol en el nombre principal: solo los alternativos.
            if (!personas) {
                const alts = alternativosLimpios(e.nombres_alternativos, e.nombre);
                if (alts) {
                    r.soloAlternativos.push(`${e._id} «${e.nombre}»`);
                    if (ejecutar) await col.updateOne({ _id: e._id }, alts.length
                        ? { $set: { nombres_alternativos: alts, fecha_actualizacion: new Date() } }
                        : { $unset: { nombres_alternativos: '' }, $set: { fecha_actualizacion: new Date() } });
                }
                barra.paso();
                continue;
            }

            // ── Algo que no es una persona: a mano.
            if (personas.some((p) => RE_NO_PERSONA.test(p.nombre))) {
                const libros = await librosDe(db, e._id);
                r.aMano.push(`${e._id} «${e.nombre}» → ${personas.map((p) => `${p.nombre} (${p.rol})`).join(', ')} · libros: ${libros.map((d) => d._id).join(', ')}`);
                barra.paso();
                continue;
            }

            // ── Una persona y es el autor: renombrar o fusionar con la que ya existe.
            if (personas.length === 1 && personas[0].rol === 'autor') {
                const limpio = personas[0].nombre;
                const otra = await resolverPersona(db, limpio, { escribir: false });
                const libros = await librosDe(db, e._id);
                if (otra?._id && String(otra._id) !== String(e._id)) {
                    r.fusionados.push(`${e._id} «${e.nombre}» → ${otra._id} «${otra.nombre}» (${libros.length} libro/s)`);
                    if (ejecutar) {
                        const f = await fusionarAutores(db, String(otra._id), [String(e._id)]);
                        if (!f?.ok) throw new Error(f?.motivo || 'no se pudo fusionar');
                        // La fusión guarda el nombre absorbido como alternativo: con el rol pegado no sirve de nada.
                        const destino = await col.findOne({ _id: otra._id }, { projection: { nombre: 1, nombres_alternativos: 1 } });
                        const alts = alternativosLimpios(destino?.nombres_alternativos, destino?.nombre);
                        if (alts) await col.updateOne({ _id: otra._id }, alts.length
                            ? { $set: { nombres_alternativos: alts } } : { $unset: { nombres_alternativos: '' } });
                    }
                } else {
                    r.renombrados.push(`${e._id} «${e.nombre}» → «${limpio}» (${libros.length} libro/s)`);
                    if (ejecutar) {
                        const claves = clavesDeAutor(limpio);
                        const set = { nombre: limpio, ...claves, fecha_actualizacion: new Date() };
                        const upd = { $set: set };
                        const alts = alternativosLimpios(e.nombres_alternativos, limpio);
                        if (alts?.length) set.nombres_alternativos = alts;
                        const unset = {};
                        if (alts && !alts.length) unset.nombres_alternativos = '';
                        if (!claves.clave_natural) unset.clave_natural = '';
                        if (Object.keys(unset).length) upd.$unset = unset;
                        await col.updateOne({ _id: e._id }, upd);
                        // Sus libros llevan su nombre en registro.json y en el índice de búsqueda.
                        if (libros.length) await db.collection('biblioteca').updateMany(
                            { _id: { $in: libros.map((d) => d._id) } }, { $set: { fecha_actualizacion: new Date() } });
                    }
                }
                libros.forEach((d) => docsTocados.add(String(d._id)));
                barra.paso();
                continue;
            }

            // ── Varias personas o un papel que no es «autor»: repartir en cada libro.
            const libros = await librosDe(db, e._id);
            const ids = new Map();   // nombre → ObjectId (o null en el seco, si se crearía)
            for (const p of personas) {
                if (ids.has(p.nombre)) continue;
                const res = await resolverPersona(db, p.nombre, { escribir: ejecutar });
                ids.set(p.nombre, res?._id || null);
            }
            const etiqueta = personas.map((p) => `${p.nombre} (${p.rol}${ids.get(p.nombre) ? '' : ', nueva'})`).join(', ');
            r.repartidos.push(`${e._id} «${e.nombre}» → ${etiqueta} · ${libros.length} libro/s`);

            const antes = [];
            const despues = [];
            for (const d of libros) {
                const comic = esComicPorDatos(d);
                const autores = [];
                const vistosA = new Set();
                const ponerAutor = (id, nombre) => {
                    const k = id ? String(id) : `nuevo:${nombre}`;
                    if (!vistosA.has(k)) { vistosA.add(k); autores.push(id); }
                };
                const contribuciones = [];
                const vistosC = new Set();
                const ponerContrib = (id, rol, nombre) => {
                    const k = `${id ? String(id) : `nuevo:${nombre}`}|${rol}`;
                    if (!vistosC.has(k)) { vistosC.add(k); contribuciones.push({ persona: id, rol }); }
                };
                for (const a of d.autores || []) {
                    if (String(a) !== String(e._id)) { ponerAutor(a); continue; }
                    for (const p of personas) {
                        const id = ids.get(p.nombre);
                        if (p.rol === 'autor' || (comic && p.rol === 'ilustrador')) ponerAutor(id, p.nombre);
                        else ponerContrib(id, p.rol, p.nombre);
                    }
                }
                for (const c of d.contribuciones || []) {
                    if (String(c.persona) !== String(e._id)) { ponerContrib(c.persona, c.rol); continue; }
                    // Ya era colaboradora: su papel es el de la colaboración, salvo que el paréntesis diga otro.
                    for (const p of personas) ponerContrib(ids.get(p.nombre), p.rol === 'autor' ? c.rol : p.rol, p.nombre);
                }
                if (!autores.length) r.sinAutores.push(`${d._id} «${d.titulo}» (solo ${personas.map((p) => p.rol).join('/')})`);
                docsTocados.add(String(d._id));
                if (!ejecutar) continue;

                const set = { fecha_actualizacion: new Date() };
                const unset = {};
                if (autores.length) set.autores = autores; else unset.autores = '';
                if (contribuciones.length) set.contribuciones = contribuciones; else unset.contribuciones = '';
                const upd = { $set: set, $push: { deshacer: {
                    fecha: new Date(), origen: 'reparar-autores-con-rol',
                    antes: { autores: d.autores ?? [], contribuciones: d.contribuciones ?? [] },
                } } };
                if (Object.keys(unset).length) upd.$unset = unset;
                await db.collection('biblioteca').updateOne({ _id: d._id }, upd);
                antes.push(d);
                despues.push({ ...d, autores, contribuciones });
            }
            if (ejecutar) {
                await recontarRefsDeDocs(db, antes, despues);
                // La ficha vieja, ya sin libros, se borra (se conserva si tiene biografía, foto o fechas).
                await eliminarAutoresVacios(db, [String(e._id)]);
            }
        } catch (err) {
            r.errores.push(`${e._id} «${e.nombre}»: ${err.message}`);
        }
        barra.paso();
    }
    barra.fin();

    r.librosTocados = docsTocados.size;
    if (ejecutar && docsTocados.size) {
        const b = progreso(docsTocados.size, 'Reindexando la búsqueda');
        for (const id of docsTocados) { await indexarDoc(db, new ObjectId(id)).catch(() => {}); b.paso(); }
        b.fin();
    }
    return r;
}
