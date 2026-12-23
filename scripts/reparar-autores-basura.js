/**
 * AUTORES QUE NO SON EL AUTOR (23-dic). Repara lo ya catalogado; la ingesta ya no los mete (lector-pdf, lector-epub,
 * huecos-autoridad·autoresConAncla con `protegidos`). Motor: src/utils/autor-basura.js · decidirArregloAutores.
 *
 * Tres arreglos por ficha:
 *   · NOMBRE — el nombre del fichero dice sin duda quién es el autor (firma ePubLibre, «Apellido, Nombre - Título»)
 *     y la ficha tiene a otra persona («Bruno» en «Cortazar, Julio - Rayuela.pdf», Steve Cavanagh en «Chesterton,
 *     G. K. - El acusado»): mandan los del nombre. Si el Fichero, por el ISBN de la ficha, trae a esa otra persona y
 *     un libro con otro título, el ISBN es de otro libro → `isbn_sospechoso` + `revision_requerida`. Si el Fichero
 *     trae a esa persona con ESTE mismo título, dos fuentes se contradicen → selección de revisión, no se toca.
 *   · HUECO — la ficha no tiene autores y el nombre los dice sin duda.
 *   · BASURA — cuentas y plantillas («Administrator», «test», «Apellidos, Nombres»), usuarios («cmolinab»,
 *     «QuangNguyen») que no salen del nombre del fichero, texto roto («4<8=8AB@0B>@»): se quitan; si no queda
 *     ninguno, los del Fichero por su ISBN cuando es este libro (mismo título); si no, la ficha queda sin autor.
 * Los autores clásicos de una palabra («Plutarch», «Homer», «Hergé») no se tocan. Nunca una ficha `locked` ni una
 * revista (un número de revista no tiene autor). Se aplica con editarDocumento (sube fecha_actualizacion: la campaña
 * de sidecars los reescribe).
 *
 * Uso (dry-run por defecto):
 *   node scripts/reparar-autores-basura.js                diagnóstico: cuántas, ejemplos, selección de revisión
 *   node scripts/reparar-autores-basura.js --ejecutar     aplica
 *   … --limite N   como mucho N arreglos   … --id <id>   una sola   … --sin-seleccion   no crea la selección
 *
 * ⚠ Antes de --ejecutar, COPIA DE LA BASE (node scripts/copia-base.js o D:\Bibliobak\CopiaBase.ps1).
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { decidirArregloAutores, mismaPersonaLaxa } from '../src/utils/autor-basura.js';
import { mismoTituloLibro } from '../src/utils/titulo-libro.js';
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
const NOMBRE_SELECCION = 'Autores por revisar';

const db = await conectarDB();
const col = db.collection('biblioteca');
console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 DIAGNÓSTICO'} · autores que no son el autor del libro\n`);

// ── 1. Candidatas (sin red ni Fichero: solo el nombre del fichero y los autores guardados) ─────────────────────
const autores = new Map();
for await (const a of db.collection('autores').find({}, { projection: { nombre: 1 } })) autores.set(String(a._id), a.nombre);
const filtro = ID
    ? { _id: new ObjectId(ID) }
    : { nombre_archivo: { $exists: true }, tipo_recurso: { $ne: 'revista' }, locked: { $ne: true } };
const total = await col.countDocuments(filtro);
const proy = { titulo: 1, nombre_archivo: 1, isbn: 1, autores: 1, tipo_recurso: 1 };
const candidatas = [];
const p1 = progreso(total, 'Examinando');
for await (const d of col.find(filtro, { projection: proy })) {
    p1.paso(String(d.titulo || ''));
    const nombres = (d.autores || []).map((x) => autores.get(String(x))).filter(Boolean);
    const a = decidirArregloAutores(d, nombres, null);
    if (a) candidatas.push({ doc: d, nombres, a });
}
p1.fin();
console.log(`   ${candidatas.length} de ${total} fichas con algo que arreglar en los autores.\n`);

// «Judith Swaddling, Philip Perkins» llega como UNA persona: por la forma no se distingue de «Ramos Pérez, José Luis».
// Se separa solo si cada parte ya es un autor de la biblioteca (la base sabe que son dos personas).
const claveAutor = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z]+/).filter(Boolean).sort().join(' ');
const conocidos = new Set([...autores.values()].map(claveAutor));
const separarConocidos = (lista) => lista.flatMap((a) => {
    const partes = String(a).split(/\s*,\s*/);
    return partes.length >= 2 && partes.every((p) => p.includes(' ') && conocidos.has(claveAutor(p))) ? partes : [a];
});
for (const c of candidatas) c.a.autores = separarConocidos(c.a.autores);

// ── 2. Contrastar con el Fichero por ISBN (sin red) lo que lo necesita ──────────────────────────────────────
//    · NOMBRE con ISBN: ¿el ISBN es de otro libro (sospechoso) o el Fichero dice lo mismo que la ficha (revisar)?
//    · BASURA sin ningún autor bueno: ¿el Fichero da los de este libro?
const arreglos = [], revisar = [];
const st = { nombre: 0, hueco: 0, basura: 0, quitarSinMas: 0, deFichero: 0, sospechoso: 0, contradicen: 0 };
const quitadosCuenta = new Map();
const lista = candidatas.slice(0, LIMITE);
const p2 = progreso(lista.length, 'Decidiendo');
for (const c of lista) {
    const { doc, nombres } = c;
    p2.paso(String(doc.titulo || ''));
    const necesitaFichero = doc.isbn && (c.a.tipo === 'nombre' || (c.a.tipo === 'basura' && !c.a.autores.length));
    let a = c.a;
    if (necesitaFichero) {
        const autoridad = await buscarAutoridadPorISBN(variantesISBN(doc.isbn), { enLinea: false }).catch(() => null);
        const otra = decidirArregloAutores(doc, nombres, autoridad, { mismoTitulo: mismoTituloLibro });
        if (otra) { otra.autores = separarConocidos(otra.autores); a = otra; }
        if (a.tipo === 'nombre' && autoridad?.autores?.length) {
            const traeALosDeLaFicha = autoridad.autores.some((x) => nombres.some((n) => mismaPersonaLaxa(String(x), n)));
            // El Fichero, por este ISBN, da a la misma persona que la ficha CON ESTE TÍTULO: el nombre del fichero y la
            // autoridad se contradicen y no hay con qué decidir.
            if (traeALosDeLaFicha && autoridad.titulo && mismoTituloLibro(doc.titulo, autoridad.titulo)) {
                st.contradicen++; revisar.push(doc._id); continue;
            }
        }
        if (a.tipo === 'basura' && a.autores.length) st.deFichero++;
    }
    st[a.tipo]++;
    if (a.tipo === 'basura' && !a.autores.length) st.quitarSinMas++;
    if (a.isbnSospechoso) st.sospechoso++;
    for (const q of a.quitados) quitadosCuenta.set(q, (quitadosCuenta.get(q) || 0) + 1);
    arreglos.push({ doc, nombres, a });
}
p2.fin();
cerrarFicheroLocal();

console.log('\n=== DIAGNÓSTICO ===');
console.log(`   se arreglan                                   : ${arreglos.length}`);
console.log(`      · el nombre del fichero dice otro autor    : ${st.nombre}  (de ellas, ISBN de otro libro → sospechoso: ${st.sospechoso})`);
console.log(`      · sin autores, los del nombre              : ${st.hueco}`);
console.log(`      · autor basura quitado                     : ${st.basura}  (con los del Fichero: ${st.deFichero} · sin autor: ${st.quitarSinMas})`);
console.log(`   a revisión (nombre y Fichero se contradicen)  : ${st.contradicen}`);
console.log(`\n   Autores quitados más repetidos: ${[...quitadosCuenta].sort((x, y) => y[1] - x[1]).slice(0, 25).map(([n, k]) => `${n}×${k}`).join(', ')}`);
for (const tipo of ['nombre', 'hueco', 'basura']) {
    const ej = arreglos.filter((x) => x.a.tipo === tipo).slice(0, 8);
    if (!ej.length) continue;
    console.log(`\n   Ejemplos (${tipo}):`);
    for (const { doc, nombres, a } of ej) {
        console.log(`   · [${nombres.join('; ').slice(0, 50)}] → [${a.autores.join('; ').slice(0, 50) || '—'}]${a.isbnSospechoso ? ' ⚠ISBN' : ''}  · ${String(doc.nombre_archivo).slice(0, 70)}`);
    }
}

if (SELECCION && !ID && revisar.length) {
    const descripcion = 'El nombre del fichero dice un autor y el Fichero, por el ISBN de la ficha, otro con el mismo título: no se sabe cuál es el bueno. Corrige el autor a mano o «🔎 Extraer ISBN».';
    const ya = await db.collection('selecciones').findOne({ nombre: NOMBRE_SELECCION }, { projection: { _id: 1 } });
    if (ya) { await reemplazarDocs(db, ya._id, revisar); await db.collection('selecciones').updateOne({ _id: ya._id }, { $set: { descripcion } }); }
    else await crearSeleccion(db, { nombre: NOMBRE_SELECCION, descripcion, docs: revisar });
    console.log(`\n📋 Selección «${NOMBRE_SELECCION}»: ${revisar.length} fichas.`);
}

if (!EJECUTAR) {
    console.log(`\nNo se ha cambiado nada. Con --ejecutar se arreglarían ${arreglos.length} fichas (haz COPIA DE LA BASE antes).\n`);
    process.exit(0);
}

// ── 3. Aplicar ────────────────────────────────────────────────────────────────────────────────────────────
const hecho = { ok: 0, fallos: 0 };
const p3 = progreso(arreglos.length, 'Arreglando');
for (const { doc, a } of arreglos) {
    p3.paso(String(doc.titulo || ''));
    try {
        // autores vacío → editarDocumento quita el campo (el esquema no admite una lista vacía útil).
        const r = await editarDocumento(db, String(doc._id), { autores: a.autores });
        if (!r.ok) { hecho.fallos++; p3.nota(`   ⛔ ${doc._id}: ${r.motivo}`); continue; }
        const upd = { $push: { alertas_agente: `Autores corregidos: ${a.motivo}. Reparación 23-dic.` } };
        if (a.isbnSospechoso) upd.$set = { isbn_sospechoso: `el ISBN ${doc.isbn} trae a «${a.quitados.join('; ').slice(0, 80)}», no al autor del fichero`, revision_requerida: true };
        await col.updateOne({ _id: doc._id }, upd);
        hecho.ok++;
    } catch (e) { hecho.fallos++; p3.nota(`   ⛔ ${doc._id}: ${e.message}`); }
}
const dur = p3.fin();
console.log(`\n=== RESUMEN ===\n   arregladas: ${hecho.ok}${hecho.fallos ? ` · fallos: ${hecho.fallos}` : ''} · ${dur}`);
console.log('   Repite el diagnóstico: deberían quedar solo las de revisión.\n');
process.exit(0);
