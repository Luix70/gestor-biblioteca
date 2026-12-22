/**
 * Fichas con el AUTOR como título («Henry Chadwick» en «Henry Chadwick - East and West. The Making of a Rift in the
 * Church (…).pdf»). La ingesta leía «Autor - Título» al revés (arreglado el 22-dic en parsear-nombre·ladoDeAutores y
 * en motor-enriquecimiento); esto repara lo ya catalogado. Motor: src/utils/titulo-autor.js.
 *
 * Por ficha: el título del Fichero por su ISBN si está en el nombre del fichero; si no, el del nombre leído con la
 * regla nueva. Los autores que eran un trozo del título salen; si no queda ninguno, los del nombre. Se aplica con
 * editarDocumento (sube fecha_actualizacion: la campaña de sidecars los reescribe y la de «Versiones del mismo libro»
 * une después las que ahora tengan el mismo título que otra versión). Las revistas y lo que no se sabe arreglar van a
 * la selección «Título = autor por revisar». Nunca toca una ficha bloqueada (`locked`).
 *
 * Uso (dry-run por defecto):
 *   node scripts/reparar-titulo-autor.js                 diagnóstico: cuántas, ejemplos, selección de revisión
 *   node scripts/reparar-titulo-autor.js --ejecutar      aplica
 *   … --limite N    como mucho N fichas        … --id <id>    una sola
 *   … --sin-seleccion  no crea la selección
 *
 * ⚠ Antes de --ejecutar, COPIA DE LA BASE (node scripts/copia-base.js o D:\Bibliobak\CopiaBase.ps1).
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { decidirArregloTituloAutor, tieneTituloAutor, tituloIgualAlPrimerTramo } from '../src/utils/titulo-autor.js';
import { buscarAutoridadPorISBN } from '../src/utils/autoridad-isbn.js';
import { variantesISBN } from '../src/utils/identificadores.js';
import { editarDocumento } from '../src/utils/editar-doc.js';
import { crearSeleccion, reemplazarDocs } from '../src/utils/selecciones.js';
import { progreso } from '../src/utils/progreso-cli.js';
import { cerrarFicheroLocal } from '../src/utils/buscador-local.js';

const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const LIMITE = parseInt(arg('--limite'), 10) || Infinity;
const ID = arg('--id');
const SELECCION = !args.includes('--sin-seleccion');
const NOMBRE_SELECCION = 'Título = autor por revisar';

const db = await conectarDB();
const col = db.collection('biblioteca');
console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 DIAGNÓSTICO'} · fichas con el autor como título\n`);

// ── 1. Candidatas: nombre «A - B» y el título igual a A (o a uno de sus autores) ─────────────────────────────
const autores = new Map();
for await (const a of db.collection('autores').find({}, { projection: { nombre: 1 } })) autores.set(String(a._id), a.nombre);
const filtro = ID ? { _id: new ObjectId(ID) } : { nombre_archivo: / - /, locked: { $ne: true } };
const total = await col.countDocuments(filtro);
const proy = { titulo: 1, subtitulo: 1, nombre_archivo: 1, isbn: 1, autores: 1, tipo_recurso: 1, locked: 1 };
const candidatas = [];
const p1 = progreso(total, 'Buscando');
for await (const d of col.find(filtro, { projection: proy })) {
    p1.paso(String(d.titulo || ''));
    const nombres = (d.autores || []).map((x) => autores.get(String(x))).filter(Boolean);
    // Seguras por el nombre o por sus autores; y las dudosas (título = lo de delante del guion) si tienen ISBN, para
    // que decida la autoridad (sus autores) en el paso 2.
    if (tieneTituloAutor(d) || (d.isbn && tituloIgualAlPrimerTramo(d))) candidatas.push({ doc: d, nombres });
}
p1.fin();
console.log(`   ${candidatas.length} de ${total} fichas candidatas (autor como título, o dudosas que decide el Fichero).\n`);

// ── 2. Decidir (Fichero por ISBN, sin red) ───────────────────────────────────────────────────────────────
const arreglos = [], revisar = [];
const st = { autoridad: 0, nombre: 0, autores: 0, revista: 0, sinArreglo: 0 };
const lista = candidatas.slice(0, LIMITE);
const p2 = progreso(lista.length, 'Decidiendo');
for (const { doc, nombres } of lista) {
    p2.paso(String(doc.titulo || ''));
    // Una REVISTA con este fallo suele ser una cabecera inventada con el nombre de los autores: eso no se arregla
    // cambiando el título (hay que rehacer la ficha), así que va a revisión.
    if (doc.tipo_recurso !== 'libro') { st.revista++; revisar.push(doc._id); continue; }
    let autoridad = null;
    if (doc.isbn) autoridad = await buscarAutoridadPorISBN(variantesISBN(doc.isbn), { enLinea: false }).catch(() => null);
    const a = decidirArregloTituloAutor(doc, nombres, autoridad);
    if (!a) {
        // Una dudosa que la autoridad no confirma: no tenía el autor como título (no es para revisar).
        if (tieneTituloAutor(doc, autoridad?.autores || [])) { st.sinArreglo++; revisar.push(doc._id); }
        else st.descartadas = (st.descartadas || 0) + 1;
        continue;
    }
    st[a.fuente]++;
    if (a.autores) st.autores++;
    arreglos.push({ doc, nombres, a });
}
p2.fin();
cerrarFicheroLocal();

console.log('\n=== DIAGNÓSTICO ===');
console.log(`   se arreglan                      : ${arreglos.length}`);
console.log(`      · título del Fichero (por ISBN) : ${st.autoridad}`);
console.log(`      · título del nombre del fichero : ${st.nombre}`);
console.log(`      · además, autores corregidos    : ${st.autores}`);
console.log(`   a revisión                       : ${revisar.length} (revistas ${st.revista}, sin arreglo claro ${st.sinArreglo})`);
console.log(`   dudosas que el Fichero no confirma (se quedan como están): ${st.descartadas || 0}`);
console.log('\n   Ejemplos:');
for (const { doc, nombres, a } of arreglos.slice(0, 15)) {
    console.log(`   · «${doc.titulo}» → «${a.titulo}»${a.subtitulo ? ` : «${a.subtitulo.slice(0, 50)}»` : ''}`
        + `${a.autores ? `  · autores [${nombres.join('; ').slice(0, 50)}] → [${a.autores.join('; ').slice(0, 50)}]` : ''}  (${a.fuente})`);
}

if (SELECCION && !ID) {
    const descripcion = 'Fichas con el autor como título que no se arreglan solas: revistas (cabecera inventada con el nombre de los autores) o sin un título claro. Corrige el título a mano, o «🧹 Reidentificar desde el contenido».';
    const ya = await db.collection('selecciones').findOne({ nombre: NOMBRE_SELECCION }, { projection: { _id: 1 } });
    if (revisar.length) {
        if (ya) { await reemplazarDocs(db, ya._id, revisar); await db.collection('selecciones').updateOne({ _id: ya._id }, { $set: { descripcion } }); }
        else await crearSeleccion(db, { nombre: NOMBRE_SELECCION, descripcion, docs: revisar });
        console.log(`\n📋 Selección «${NOMBRE_SELECCION}»: ${revisar.length} fichas.`);
    }
}

if (!EJECUTAR) {
    console.log(`\nNo se ha cambiado nada. Con --ejecutar se arreglarían ${arreglos.length} fichas (haz COPIA DE LA BASE antes).\n`);
    process.exit(0);
}

// ── 3. Aplicar ────────────────────────────────────────────────────────────────────────────────────────────
const hecho = { ok: 0, fallos: 0 };
const p3 = progreso(arreglos.length, 'Arreglando');
for (const { doc, a } of arreglos) {
    p3.paso(a.titulo);
    try {
        const campos = { titulo: a.titulo };
        if (a.subtitulo) campos.subtitulo = a.subtitulo;
        if (a.autores) campos.autores = a.autores;
        const r = await editarDocumento(db, String(doc._id), campos);
        if (!r.ok) { hecho.fallos++; p3.nota(`   ⛔ ${doc._id}: ${r.motivo}`); continue; }
        await col.updateOne({ _id: doc._id }, { $push: { alertas_agente: `Título corregido: era el autor (${a.motivo}). Reparación 22-dic.` } });
        hecho.ok++;
    } catch (e) { hecho.fallos++; p3.nota(`   ⛔ ${doc._id}: ${e.message}`); }
}
const dur = p3.fin();
console.log(`\n=== RESUMEN ===\n   arregladas: ${hecho.ok}${hecho.fallos ? ` · fallos: ${hecho.fallos}` : ''} · ${dur}`);
console.log('   Repite el diagnóstico: deberían quedar solo las de revisión.\n');
process.exit(0);
