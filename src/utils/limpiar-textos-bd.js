/**
 * LIMPIAR LOS TEXTOS YA GUARDADOS en la base con la MISMA función que la ingesta (`entidades-html·limpiarTextoHtml`:
 * entidades y etiquetas HTML, marcas «<<Le>>» de no alfabetización y, desde el 29-dic, el MOJIBAKE). Es el motor de
 * dos scripts de reparación, que solo cambian QUÉ buscan en Mongo (`patron`):
 *   · scripts/decodificar-entidades.js (28-dic) — «Broca&#x2019;s Brain», «&lt;em&gt;», «<<Le>>»;
 *   · scripts/reparar-mojibake.js (29-dic)       — «GaldÃ³s», «SeÃ±or», «Burger KingÃ‚Â®».
 * La consulta solo PRESELECCIONA; el filtro fino lo hace `tieneHtml`, que da sí solo si limpiar CAMBIA algo.
 *
 *   · LIBROS: los campos de texto de `CAMPOS_TEXTO_DOC` (título, subtítulo, sinopsis con sus párrafos, materias,
 *     nombre de colección…). Un texto que quedara vacío se quita; el título nunca: esa ficha se lista y no se toca.
 *     Los tocados reciben fecha_actualizacion (la campaña «sidecars» regenera su registro.json) y se reindexan.
 *   · EDITORIALES, COLECCIONES, OBRAS y AUTORES: nombre/título, nombres alternativos y descripción. Si el nombre
 *     limpio ya lo tiene OTRA entidad, no se renombra: se lista para fusionarlas a mano en el panel. Al renombrar
 *     se recalculan las claves de búsqueda (editoriales `claves`; autores `clave`/`clave_natural`), o la puerta de
 *     entrada (resolver-editorial / resolver-persona) no encontraría el nombre bueno y crearía otro.
 * No mueve carpetas ni ficheros. En seco (`ejecutar` falso) no escribe NADA.
 */
import { limpiarTextoHtml, limpiarEntidadesDoc, tieneHtml, CAMPOS_TEXTO_DOC } from './entidades-html.js';
import { actualizarClaves } from './resolver-editorial.js';
import { clavesDeAutor } from './resolver-persona.js';
import { indexarDoc } from './indice-busqueda.js';
import { progreso } from './progreso-cli.js';
import { fusionarAutores } from './gestion-autores.js';
import { fusionarEditoriales } from './gestion-editoriales.js';

const MAX_EJEMPLOS = 6;

// Campos de los libros que se miran en la base: los de texto de CAMPOS_TEXTO_DOC que en la base SON texto
// (autores, editorial y colección ya son ObjectId; las contribuciones apuntan a `autores`).
const CAMPOS_LIBRO = Object.keys(CAMPOS_TEXTO_DOC).filter((c) => !['autores', 'editorial', 'coleccion', 'contribuciones_nombres'].includes(c));

export const recorta = (s, n = 110) => {
    const t = String(Array.isArray(s) ? s.join(' | ') : s ?? '').replace(/\n/g, '⏎');
    return t.length > n ? `${t.slice(0, n)}…` : t;
};

const filtroCampo = (patron) => (campo) => ({ [campo]: { $regex: patron, $options: 'i' } });

/** Limpia los textos de los LIBROS que casan con `patron`. Devuelve cuántos se tocaron (o se tocarían). */
export async function limpiarTextosLibros(db, { patron, ejecutar = false }) {
    const col = db.collection('biblioteca');
    const proyeccion = Object.fromEntries(CAMPOS_LIBRO.map((c) => [c, 1]));
    const filtro = { $or: CAMPOS_LIBRO.map(filtroCampo(patron)) };
    const total = await col.countDocuments(filtro);
    console.log(`\n📚 Libros candidatos: ${total}`);

    const porCampo = {};
    const ejemplos = {};
    const sinTitulo = [];
    let tocados = 0;
    const barra = progreso(total, ejecutar ? 'Limpiando libros' : 'Revisando libros');

    for await (const doc of col.find(filtro, { projection: proyeccion })) {
        const copia = { ...doc };
        const cambiados = limpiarEntidadesDoc(copia);
        if (!cambiados.length) { barra.paso(); continue; }

        if (!copia.titulo) {   // el título es obligatorio: nunca se deja una ficha sin él
            sinTitulo.push(`${doc._id} «${recorta(doc.titulo, 60)}»`);
            barra.paso();
            continue;
        }

        const set = {};
        const unset = {};
        for (const c of cambiados) {
            porCampo[c] = (porCampo[c] || 0) + 1;
            (ejemplos[c] ||= []).length < MAX_EJEMPLOS && ejemplos[c].push(`${doc._id}  «${recorta(doc[c])}»\n        → «${recorta(copia[c])}»`);
            if (copia[c] === undefined || (Array.isArray(copia[c]) && !copia[c].length)) unset[c] = '';
            else set[c] = copia[c];
        }
        tocados++;

        if (ejecutar) {
            set.fecha_actualizacion = new Date();   // la campaña «sidecars» regenera su registro.json
            const upd = { $set: set };
            if (Object.keys(unset).length) upd.$unset = unset;
            await col.updateOne({ _id: doc._id }, upd);
            await indexarDoc(db, doc._id).catch(() => {});   // best-effort: el índice se puede rehacer entero
        }
        barra.paso();
    }
    barra.fin();

    console.log(`   ${ejecutar ? 'limpiados' : 'se limpiarían'}: ${tocados}`);
    for (const [c, n] of Object.entries(porCampo).sort((a, b) => b[1] - a[1])) {
        console.log(`   · ${c}: ${n}`);
        for (const e of ejemplos[c]) console.log(`       ${e}`);
    }
    if (sinTitulo.length) {
        console.log(`   ⚠ ${sinTitulo.length} se quedarían SIN TÍTULO al limpiarlo — no se tocan, corrígelas a mano:`);
        for (const s of sinTitulo) console.log(`       ${s}`);
    }
    return tocados;
}

/**
 * Entidades con nombre propio. `nombre` = el campo del nombre (único o casi); `textos` = otros campos de texto;
 * `listas` = listas de nombres alternativos; `claves` = cómo se recalculan sus claves de búsqueda al renombrar.
 */
const ENTIDADES = [
    { coleccion: 'editoriales', nombre: 'nombre', textos: ['descripcion'], listas: ['nombres_alternativos'], claves: 'editorial', fusionar: fusionarEditoriales },
    { coleccion: 'colecciones', nombre: 'nombre', textos: ['descripcion'], listas: [] },
    { coleccion: 'obras', nombre: 'titulo', textos: ['descripcion'], listas: ['titulos_alt'] },
    { coleccion: 'autores', nombre: 'nombre', textos: ['biografia'], listas: ['nombres_alternativos'], claves: 'autor', fusionar: fusionarAutores },
];

/**
 * Limpia nombres y textos de las ENTIDADES que casan con `patron`. Devuelve cuántas se tocaron (o se tocarían).
 * `fusionarIguales`: si el nombre limpio ya lo tiene OTRO autor/editorial, se FUSIONA en él (con
 * gestion-autores·fusionarAutores / gestion-editoriales·fusionarEditoriales, que mueven todas sus referencias) en
 * vez de listarlo. Solo para una limpieza que no puede equivocarse de persona (el mojibake: el nombre reparado es
 * EL MISMO, byte a byte); las entidades HTML se siguen listando para decidir a mano.
 */
/**
 * Tras fundir la entidad sucia en la limpia, la fusión copia el nombre absorbido (y sus alternativos) a los
 * `nombres_alternativos` del destino: es lo correcto para una grafía distinta, pero aquí ese nombre ES la versión
 * estropeada («JÃ¶rg RÃ¼pke», 30-dic: 2 autores se quedaron con el mojibake como alternativo). Se limpian las listas
 * del destino con el mismo limpiador, sin duplicados ni el nombre principal.
 */
async function limpiarListasTrasFusion(col, ent, destinoId) {
    const destino = await col.findOne({ _id: destinoId }, { projection: { [ent.nombre]: 1, ...Object.fromEntries(ent.listas.map((c) => [c, 1])) } });
    if (!destino) return;
    const set = {};
    const unset = {};
    for (const c of ent.listas) {
        if (!Array.isArray(destino[c]) || !destino[c].some((x) => tieneHtml(x))) continue;
        const limpia = [...new Set(destino[c].map((x) => limpiarTextoHtml(x)).filter((x) => x && x !== destino[ent.nombre]))];
        if (limpia.length) set[c] = limpia; else unset[c] = '';
    }
    if (!Object.keys(set).length && !Object.keys(unset).length) return;
    const upd = { $set: { ...set, fecha_actualizacion: new Date() } };
    if (Object.keys(unset).length) upd.$unset = unset;
    await col.updateOne({ _id: destinoId }, upd);
}

export async function limpiarTextosEntidades(db, { patron, ejecutar = false, fusionarIguales = false }) {
    let tocadas = 0;
    const choques = [];
    const fusiones = [];
    for (const ent of ENTIDADES) {
        const col = db.collection(ent.coleccion);
        const campos = [ent.nombre, ...ent.textos, ...ent.listas];
        const filtro = { $or: campos.map(filtroCampo(patron)) };
        const lista = await col.find(filtro, { projection: Object.fromEntries(campos.map((c) => [c, 1])) }).toArray();
        if (!lista.length) continue;
        console.log(`\n🏷️  ${ent.coleccion}: ${lista.length}`);
        const barra = progreso(lista.length, `Revisando ${ent.coleccion}`);

        for (const e of lista) {
            const set = {};
            const unset = {};
            const lineas = [];

            if (tieneHtml(e[ent.nombre])) {
                const limpio = limpiarTextoHtml(e[ent.nombre]);
                // ¿Ya hay OTRA con ese nombre? Para una persona cuenta también la clave («Rüpke, Jörg» = «Jörg Rüpke»):
                // es lo que haría coincidir resolver-persona, así que sería la misma persona dos veces.
                const k = ent.claves === 'autor' && limpio ? clavesDeAutor(limpio).clave : null;
                const mismoNombre = k
                    ? { $or: [{ [ent.nombre]: limpio }, { clave: k }, { clave_natural: k }] }
                    : { [ent.nombre]: limpio };
                const otra = limpio && await col.findOne({ ...mismoNombre, _id: { $ne: e._id } }, { projection: { _id: 1 } });
                if (!limpio) lineas.push(`(el ${ent.nombre} quedaría vacío: no se toca)`);
                else if (otra && fusionarIguales && ent.fusionar) {
                    // Misma entidad con el nombre bien escrito: esta se funde en aquella (que se queda con el nombre).
                    fusiones.push(`${ent.coleccion} ${e._id} «${e[ent.nombre]}» → ${ejecutar ? 'fusionada en' : 'se fusionaría en'} ${otra._id} «${limpio}»`);
                    if (ejecutar) {
                        const r = await ent.fusionar(db, String(otra._id), [String(e._id)]);
                        if (!r?.ok) fusiones.push(`   ⚠ no se pudo fusionar ${e._id}: ${r?.motivo || 'error'}`);
                        else await limpiarListasTrasFusion(col, ent, otra._id);
                    }
                    tocadas++;
                    barra.paso();
                    continue;
                }
                else if (otra) choques.push(`${ent.coleccion} ${e._id} «${e[ent.nombre]}» → «${limpio}» ya es ${otra._id}: fusiónalas en el panel`);
                else {
                    set[ent.nombre] = limpio;
                    lineas.push(`«${e[ent.nombre]}» → «${limpio}»`);
                    if (ent.claves === 'autor') {
                        const claves = clavesDeAutor(limpio);
                        Object.assign(set, claves);
                        if (!claves.clave_natural) unset.clave_natural = '';
                    }
                }
            }
            for (const c of ent.textos) {
                if (!tieneHtml(e[c], { multilinea: true })) continue;
                const limpio = limpiarTextoHtml(e[c], { multilinea: true });
                if (limpio) set[c] = limpio; else unset[c] = '';
                lineas.push(`${c}: «${recorta(e[c], 70)}» → «${recorta(limpio, 70)}»`);
            }
            for (const c of ent.listas) {
                if (!Array.isArray(e[c]) || !e[c].some((x) => tieneHtml(x))) continue;
                const nombreFinal = set[ent.nombre] || e[ent.nombre];
                const limpia = [...new Set(e[c].map((x) => limpiarTextoHtml(x)).filter((x) => x && x !== nombreFinal))];
                if (limpia.length) set[c] = limpia; else unset[c] = '';
                lineas.push(`${c}: ${recorta(e[c], 70)} → ${recorta(limpia, 70)}`);
            }

            if (Object.keys(set).length || Object.keys(unset).length) {
                tocadas++;
                console.log(`   ${e._id}  ${lineas.join(' · ')}`);
                if (ejecutar) {
                    const upd = { $set: { ...set, fecha_actualizacion: new Date() } };
                    if (Object.keys(unset).length) upd.$unset = unset;
                    await col.updateOne({ _id: e._id }, upd);
                    if (ent.claves === 'editorial') await actualizarClaves(db, e._id).catch(() => {});
                }
            } else if (lineas.length) {
                console.log(`   ${e._id}  ${lineas.join(' · ')}`);
            }
            barra.paso();
        }
        barra.fin();
    }
    if (fusiones.length) {
        console.log(`\n🔗 Con el nombre bueno ya en otra entidad (la misma): ${fusiones.length}`);
        for (const f of fusiones) console.log(`   ${f}`);
    }
    if (choques.length) {
        console.log(`\n⚠ ${choques.length} con el nombre limpio ya en uso (no se renombran):`);
        for (const c of choques) console.log(`   ${c}`);
    }
    return tocadas;
}
