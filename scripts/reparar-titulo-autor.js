/**
 * Fichas con el AUTOR como título («Henry Chadwick» en «Henry Chadwick - East and West. The Making of a Rift in the
 * Church (…).pdf»). La ingesta leía «Autor - Título» al revés (arreglado el 22-dic en parsear-nombre·ladoDeAutores y
 * en motor-enriquecimiento); esto repara lo ya catalogado. Motor: src/utils/titulo-autor.js.
 *
 * Por ficha: el título del Fichero por su ISBN si está en el nombre del fichero; si no, el del nombre leído con la
 * regla nueva. Y las que la regla no ve (28-dic: el nombre no trae señal fuerte de título, «Leonard Cottrell - Realms of
 * Gold…», y el título repite a un autor de la propia ficha): solo si el Fichero tiene una OBRA de ese autor con el
 * título de detrás del guion (titulo-autor·tituloPorObraDelAutor, el mismo que usa la ingesta); si no lo confirma, a
 * la selección de revisión. Si la ficha tiene un ISBN cuyo título en el Fichero es otro, se marca `isbn_sospechoso`. Los autores que eran un trozo del título salen; si no queda ninguno, los del nombre. Se aplica con
 * editarDocumento (sube fecha_actualizacion: la campaña de sidecars los reescribe y la de «Versiones del mismo libro»
 * une después las que ahora tengan el mismo título que otra versión). Las revistas y lo que no se sabe arreglar van a
 * la selección «Título = autor por revisar». Nunca toca una ficha bloqueada (`locked`).
 *
 * Uso (dry-run por defecto):
 *   node scripts/reparar-titulo-autor.js                 diagnóstico: cuántas, ejemplos, selección de revisión
 *   node scripts/reparar-titulo-autor.js --ejecutar      aplica
 *   … --limite N    como mucho N fichas        … --id <id>    una sola
 *   … --sin-seleccion  no crea la selección
 *   node scripts/reparar-titulo-autor.js --revisar-reparadas [--ejecutar]
 *        repasa las fichas que arregló la pasada del 22-dic con el lector y el motor corregidos el 23-dic: vuelve al
 *        título de antes las que no tenían el autor como título («Thorne» en «Black Holes and Time Warps… - Thorne»)
 *        y corrige las que tomaron el título de otro libro del Fichero (marcando su ISBN como sospechoso)
 *
 * ⚠ Antes de --ejecutar, COPIA DE LA BASE (node scripts/copia-base.js o D:\Bibliobak\CopiaBase.ps1).
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { decidirArregloTituloAutor, tieneTituloAutor, tituloIgualAlPrimerTramo, revisarReparacionTituloAutor, tituloEsAutorDeLaFicha, tituloPorObraDelAutor, mismaPersonaFichero } from '../src/utils/titulo-autor.js';
import { mismoTituloLibro, tituloCasaBusqueda, tituloEnNombreFichero } from '../src/utils/titulo-libro.js';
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
const REVISAR = args.includes('--revisar-reparadas');
const NOMBRE_SELECCION = 'Título = autor por revisar';

const db = await conectarDB();
const col = db.collection('biblioteca');
console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 DIAGNÓSTICO'} · fichas con el autor como título${REVISAR ? ' · REVISIÓN de la pasada del 22-dic' : ''}\n`);

// ── Modo revisión: las fichas que arregló la pasada del 22-dic, con el motor corregido ──────────────────────────
if (REVISAR) {
    const nombresDe = new Map();
    for await (const a of db.collection('autores').find({}, { projection: { nombre: 1 } })) nombresDe.set(String(a._id), a.nombre);
    const filtroR = ID ? { _id: new ObjectId(ID) } : { alertas_agente: /era el autor .*Reparación 22-dic/, locked: { $ne: true } };
    const docs = await col.find(filtroR, { projection: { titulo: 1, subtitulo: 1, nombre_archivo: 1, isbn: 1, autores: 1, alertas_agente: 1 } }).toArray();
    const cambios = [];
    const pr = progreso(docs.length, 'Revisando');
    for (const d of docs) {
        pr.paso(String(d.titulo || ''));
        const nombres = (d.autores || []).map((x) => nombresDe.get(String(x))).filter(Boolean);
        const autoridad = d.isbn ? await buscarAutoridadPorISBN(variantesISBN(d.isbn), { enLinea: false }).catch(() => null) : null;
        const r = revisarReparacionTituloAutor(d, nombres, autoridad);
        if (r) cambios.push({ d, r });
    }
    pr.fin();
    cerrarFicheroLocal();
    console.log(`\n=== REVISIÓN ===\n   reparadas el 22-dic: ${docs.length} · mal arregladas: ${cambios.length} (ISBN de otro libro: ${cambios.filter((c) => c.r.isbnSospechoso).length})`);
    for (const { d, r } of cambios.slice(0, 40)) console.log(`   · «${d.titulo}» → «${r.titulo}»${r.isbnSospechoso ? ' ⚠ISBN' : ''}  · ${String(d.nombre_archivo).slice(0, 70)}`);
    if (!EJECUTAR) {
        console.log(`\nNo se ha cambiado nada. Con --ejecutar se corregirían ${cambios.length} fichas.\n`);
        process.exit(0);
    }
    let ok = 0, fallos = 0;
    const pe = progreso(cambios.length, 'Corrigiendo');
    for (const { d, r } of cambios) {
        pe.paso(r.titulo);
        try {
            const campos = { titulo: r.titulo };
            if (r.subtitulo) campos.subtitulo = r.subtitulo;
            const e = await editarDocumento(db, String(d._id), campos);
            if (!e.ok) { fallos++; pe.nota(`   ⛔ ${d._id}: ${e.motivo}`); continue; }
            const upd = { $push: { alertas_agente: `Título revisado: ${r.motivo}. Reparación 23-dic.` } };
            if (r.isbnSospechoso) upd.$set = { isbn_sospechoso: `el ISBN ${d.isbn} es de otro libro según el Fichero (título distinto)`, revision_requerida: true };
            await col.updateOne({ _id: d._id }, upd);
            ok++;
        } catch (e) { fallos++; pe.nota(`   ⛔ ${d._id}: ${e.message}`); }
    }
    console.log(`\n=== RESUMEN ===\n   corregidas: ${ok}${fallos ? ` · fallos: ${fallos}` : ''} · ${pe.fin()}\n`);
    process.exit(0);
}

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
    // Y las que repiten como título a un autor suyo que va delante del guion (las decide el Fichero por la obra del autor).
    if (tieneTituloAutor(d) || (d.isbn && tituloIgualAlPrimerTramo(d)) || tituloEsAutorDeLaFicha(d, nombres)) candidatas.push({ doc: d, nombres });
}
p1.fin();
console.log(`   ${candidatas.length} de ${total} fichas candidatas (autor como título, o dudosas que decide el Fichero).\n`);

// ── 2. Decidir (Fichero por ISBN, sin red) ───────────────────────────────────────────────────────────────
const arreglos = [], revisar = [], sinConfirmar = [];
const st = { autoridad: 0, nombre: 0, 'obra-del-autor': 0, autores: 0, revista: 0, sinArreglo: 0, sinConfirmar: 0, isbnSospechoso: 0 };
const lista = candidatas.slice(0, LIMITE);
const p2 = progreso(lista.length, 'Decidiendo');
for (const { doc, nombres } of lista) {
    p2.paso(String(doc.titulo || ''));
    // Una REVISTA con este fallo suele ser una cabecera inventada con el nombre de los autores: eso no se arregla
    // cambiando el título (hay que rehacer la ficha), así que va a revisión.
    if (doc.tipo_recurso !== 'libro') { st.revista++; revisar.push(doc._id); continue; }
    let autoridad = null;
    if (doc.isbn) autoridad = await buscarAutoridadPorISBN(variantesISBN(doc.isbn), { enLinea: false }).catch(() => null);
    let a = decidirArregloTituloAutor(doc, nombres, autoridad);
    // La regla no lo ve, pero el título repite a su autor: que lo confirme la obra del autor en el Fichero.
    if (!a && tituloEsAutorDeLaFicha(doc, nombres)) {
        const r = await tituloPorObraDelAutor(doc, nombres);
        if (!r) { st.sinConfirmar++; revisar.push(doc._id); sinConfirmar.push(doc); continue; }
        a = { titulo: r.titulo, fuente: 'obra-del-autor', motivo: r.motivo };
        const sub = String(doc.subtitulo || '').trim();
        if (r.subtitulo && (sub.length < 3 || !String(doc.nombre_archivo).toLowerCase().includes(sub.toLowerCase()))) a.subtitulo = r.subtitulo;
        // Su ISBN da en el Fichero OTRO título: el ISBN es de otro libro (no se quita: se marca para revisarlo). Salvo que
        // el registro del ISBN tenga a su vez de título al autor («William Allan»): roto es ese registro, no el ISBN.
        // Y no cuenta como «otro libro» el mismo dicho de otra manera («Recherchers sur…», con su subtítulo, en mayúsculas).
        // Ni el título de la autoridad escrito entero en el nombre del fichero sin contar la puntuación: el Fichero guarda
        // «… in Egypt Ad 306335» y el nombre dice «(AD 306–335)» (aviso falso del seco del 29-dic).
        const compacto = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const enElNombreCompacto = (t) => compacto(t).length >= 12 && compacto(doc.nombre_archivo).includes(compacto(t));
        const mismoLibro = (t) => mismoTituloLibro(t, r.titulo) || tituloCasaBusqueda(r.titulo, t) || tituloCasaBusqueda(t, r.titulo)
            || tituloEnNombreFichero(t, doc.nombre_archivo) || enElNombreCompacto(t);
        if (doc.isbn && autoridad?.titulo && !mismoLibro(autoridad.titulo)
            && !mismaPersonaFichero(autoridad.titulo, doc.titulo)) { a.isbnSospechoso = autoridad.titulo; st.isbnSospechoso++; }
    }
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
console.log(`      · obra del autor en el Fichero  : ${st['obra-del-autor']}${st.isbnSospechoso ? ` (de ellas, ${st.isbnSospechoso} con un ISBN de otro libro → isbn_sospechoso)` : ''}`);
console.log(`      · además, autores corregidos    : ${st.autores}`);
console.log(`   a revisión                       : ${revisar.length} (revistas ${st.revista}, sin arreglo claro ${st.sinArreglo}, título = su autor sin obra en el Fichero ${st.sinConfirmar})`);
console.log(`   dudosas que el Fichero no confirma (se quedan como están): ${st.descartadas || 0}`);
console.log('\n   Ejemplos:');
// Todas las de la obra del autor (son pocas y conviene verlas) y 15 de las demás.
for (const { doc, nombres, a } of [...arreglos.filter((x) => x.a.fuente === 'obra-del-autor'), ...arreglos.filter((x) => x.a.fuente !== 'obra-del-autor').slice(0, 15)]) {
    console.log(`   · «${doc.titulo}» → «${a.titulo}»${a.subtitulo ? ` : «${a.subtitulo.slice(0, 50)}»` : ''}`
        + `${a.autores ? `  · autores [${nombres.join('; ').slice(0, 50)}] → [${a.autores.join('; ').slice(0, 50)}]` : ''}  (${a.fuente})`
        + `${a.isbnSospechoso ? `  ⚠ su ISBN es de «${String(a.isbnSospechoso).slice(0, 40)}»` : ''}`);
}

if (sinConfirmar.length) {
    console.log(`\n   Título = su autor, pero el Fichero no tiene esa obra (a revisión; a veces el mal puesto es el AUTOR):`);
    for (const d of sinConfirmar) console.log(`   · ${d._id} «${d.titulo}»  · ${String(d.nombre_archivo).slice(0, 90)}`);
}

if (SELECCION && !ID) {
    const descripcion = 'Fichas con el autor como título que no se arreglan solas: revistas (cabecera inventada con el nombre de los autores), sin un título claro, o que repiten como título a su autor sin que el Fichero tenga esa obra (a veces lo que está mal es el AUTOR: «Numerical Recipes in C»). Corrige el título (o el autor) a mano, o «🧹 Reidentificar desde el contenido».';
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
        const upd = { $push: { alertas_agente: `Título corregido: era el autor (${a.motivo}). Reparación ${a.fuente === 'obra-del-autor' ? '28-dic' : '22-dic'}.` } };
        if (a.isbnSospechoso) upd.$set = { isbn_sospechoso: `el ISBN ${doc.isbn} es de «${a.isbnSospechoso}» según el Fichero, no de «${a.titulo}»`, revision_requerida: true };
        await col.updateOne({ _id: doc._id }, upd);
        hecho.ok++;
    } catch (e) { hecho.fallos++; p3.nota(`   ⛔ ${doc._id}: ${e.message}`); }
}
const dur = p3.fin();
console.log(`\n=== RESUMEN ===\n   arregladas: ${hecho.ok}${hecho.fallos ? ` · fallos: ${hecho.fallos}` : ''} · ${dur}`);
console.log('   Repite el diagnóstico: deberían quedar solo las de revisión.\n');
process.exit(0);
