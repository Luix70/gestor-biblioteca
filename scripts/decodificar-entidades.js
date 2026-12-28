/**
 * DESHACER LAS ENTIDADES HTML que quedaron guardadas en los textos (28-dic).
 *
 * Por qué: las descripciones de Google Books y OpenLibrary, el <dc:description> de los EPUB y algunos MOBI traen
 * el texto con entidades y etiquetas HTML, y cada lector solo deshacía unas pocas (&amp;, &lt;, &nbsp;…). Así
 * quedaron «Broca&#x2019;s Brain», «Science &amp; Conservation», «A Reading of Hegel's &lt;em&gt;Phenomenology
 * &lt;/em&gt;», sinopsis con «&#8212;», «&break;» o «&#147;…&#148;». Medido el 28-dic: ~990 fichas (55 títulos,
 * 35 subtítulos, 868 sinopsis, 20 listas de materias, 6 nombres de colección) y 7 colecciones/editoriales/obras.
 * La ingesta ya las limpia (utils/entidades-html.js, en la puerta de motor-catalogo, el relleno de huecos, los
 * lectores y los buscadores); esto limpia lo que entró antes.
 *
 * Qué hace (con la MISMA función que la ingesta, `limpiarTextoHtml`):
 *   · LIBROS: título, subtítulo, título original, edición, sinopsis (conserva los párrafos), materias y nombre de
 *     colección. Un texto que quedara vacío se quita (el título nunca: esa ficha se lista y no se toca).
 *   · EDITORIALES, COLECCIONES, OBRAS y AUTORES: nombre/título, nombres alternativos y descripción. Si el nombre
 *     limpio ya lo tiene OTRA entidad, no se renombra: se lista para fusionarlas a mano en el panel.
 *   · MARCAS DE NO ALFABETIZACIÓN del catálogo en títulos y nombres («<<Le>> cours d'hydraulique» → «Le cours…»,
 *     «<<Aarhus=Århus>> studies» → «Aarhus studies»), con la misma función de la ingesta. No en la sinopsis.
 * No mueve carpetas ni ficheros. Los libros tocados reciben fecha_actualizacion (la campaña «sidecars» regenera
 * su registro.json) y se reindexan en la búsqueda.
 *
 * En el NAS. Copia de la base antes (D:\Bibliobak\CopiaBase.ps1 en el PC):
 *   sudo docker exec -t gestor-biblioteca node scripts/decodificar-entidades.js              (seco: solo informa)
 *   sudo docker exec -t gestor-biblioteca node scripts/decodificar-entidades.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { limpiarTextoHtml, limpiarEntidadesDoc, tieneHtml, CAMPOS_TEXTO_DOC } from '../src/utils/entidades-html.js';
import { actualizarClaves } from '../src/utils/resolver-editorial.js';
import { indexarDoc } from '../src/utils/indice-busqueda.js';
import { progreso } from '../src/utils/progreso-cli.js';

const EJECUTAR = process.argv.includes('--ejecutar');
const MAX_EJEMPLOS = 6;

// Lo que delata HTML en un texto: una entidad o una etiqueta conocida (la consulta en Mongo; el filtro fino lo
// hace `tieneHtml`, que solo da sí si limpiar CAMBIA algo).
// También la marca de no alfabetización de los catálogos («<<Le>> cours d'hydraulique», 28-dic).
const PATRON_HTML = '&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,9});|<\\s*/?\\s*(i|em|b|strong|p|br|sup|sub|span|div|u|small)\\b|<<[^<>]{1,61}>>';
const filtroCampo = (campo) => ({ [campo]: { $regex: PATRON_HTML, $options: 'i' } });

// Campos de los libros que se miran en la base: los de texto de CAMPOS_TEXTO_DOC que en la base SON texto
// (autores, editorial y colección ya son ObjectId; las contribuciones apuntan a `autores`).
const CAMPOS_LIBRO = Object.keys(CAMPOS_TEXTO_DOC).filter((c) => !['autores', 'editorial', 'coleccion', 'contribuciones_nombres'].includes(c));

const recorta = (s, n = 110) => {
    const t = String(Array.isArray(s) ? s.join(' | ') : s ?? '').replace(/\n/g, '⏎');
    return t.length > n ? `${t.slice(0, n)}…` : t;
};

async function repararLibros(db) {
    const col = db.collection('biblioteca');
    const proyeccion = Object.fromEntries(CAMPOS_LIBRO.map((c) => [c, 1]));
    const filtro = { $or: CAMPOS_LIBRO.map(filtroCampo) };
    const total = await col.countDocuments(filtro);
    console.log(`\n📚 Libros con entidades o etiquetas HTML en sus textos: ${total}`);

    const porCampo = {};
    const ejemplos = {};
    const sinTitulo = [];
    let tocados = 0;
    const barra = progreso(total, EJECUTAR ? 'Limpiando libros' : 'Revisando libros');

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

        if (EJECUTAR) {
            set.fecha_actualizacion = new Date();   // la campaña «sidecars» regenera su registro.json
            const upd = { $set: set };
            if (Object.keys(unset).length) upd.$unset = unset;
            await col.updateOne({ _id: doc._id }, upd);
            await indexarDoc(db, doc._id).catch(() => {});   // best-effort: el índice se puede rehacer entero
        }
        barra.paso();
    }
    barra.fin();

    console.log(`   ${EJECUTAR ? 'limpiados' : 'se limpiarían'}: ${tocados}`);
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
 * `listas` = listas de nombres alternativos.
 */
const ENTIDADES = [
    { coleccion: 'editoriales', nombre: 'nombre', textos: ['descripcion'], listas: ['nombres_alternativos'], claves: true },
    { coleccion: 'colecciones', nombre: 'nombre', textos: ['descripcion'], listas: [] },
    { coleccion: 'obras', nombre: 'titulo', textos: ['descripcion'], listas: ['titulos_alt'] },
    { coleccion: 'autores', nombre: 'nombre', textos: ['biografia'], listas: ['nombres_alternativos'] },
];

async function repararEntidades(db) {
    let tocadas = 0;
    const choques = [];
    for (const ent of ENTIDADES) {
        const col = db.collection(ent.coleccion);
        const campos = [ent.nombre, ...ent.textos, ...ent.listas];
        const filtro = { $or: campos.map(filtroCampo) };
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
                const otra = limpio && await col.findOne({ [ent.nombre]: limpio, _id: { $ne: e._id } }, { projection: { _id: 1 } });
                if (!limpio) lineas.push(`(el ${ent.nombre} quedaría vacío: no se toca)`);
                else if (otra) choques.push(`${ent.coleccion} ${e._id} «${e[ent.nombre]}» → «${limpio}» ya es ${otra._id}: fusiónalas en el panel`);
                else {
                    set[ent.nombre] = limpio;
                    lineas.push(`«${e[ent.nombre]}» → «${limpio}»`);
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
                if (EJECUTAR) {
                    const upd = { $set: { ...set, fecha_actualizacion: new Date() } };
                    if (Object.keys(unset).length) upd.$unset = unset;
                    await col.updateOne({ _id: e._id }, upd);
                    if (ent.claves) await actualizarClaves(db, e._id).catch(() => {});
                }
            } else if (lineas.length) {
                console.log(`   ${e._id}  ${lineas.join(' · ')}`);
            }
            barra.paso();
        }
        barra.fin();
    }
    if (choques.length) {
        console.log(`\n⚠ ${choques.length} con el nombre limpio ya en uso (no se renombran):`);
        for (const c of choques) console.log(`   ${c}`);
    }
    return tocadas;
}

async function main() {
    const db = await conectarDB();
    console.log(EJECUTAR ? '\n⚙️  EJECUCIÓN · entidades HTML en los textos' : '\n🔍 SECO · entidades HTML en los textos (no se cambia nada)');

    const libros = await repararLibros(db);
    const entidades = await repararEntidades(db);

    console.log('\n=== RESUMEN ===');
    console.log(`libros ${EJECUTAR ? 'limpiados' : 'a limpiar'}: ${libros} · editoriales/colecciones/obras/autores: ${entidades}`);
    if (!EJECUTAR) console.log('No se ha cambiado nada. Con --ejecutar se limpian (haz COPIA de la base antes).');
    else console.log('Repite el seco: debería dar 0 (salvo los que se listen para revisar a mano).');
}

main().then(() => process.exit(0)).catch((e) => {
    console.error(e);
    process.exit(1);
});
