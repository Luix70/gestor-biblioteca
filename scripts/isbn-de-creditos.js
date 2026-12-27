#!/usr/bin/env node
/**
 * isbn-de-creditos.js — El ISBN de la PÁGINA DE CRÉDITOS para las fichas ya catalogadas (regla del usuario, 25-dic).
 *
 * El ISBN impreso en los créditos del propio fichero prevalece sobre el del nombre, el de los metadatos y el de una
 * autoridad; de los que lista, el de la EDICIÓN ELECTRÓNICA de su formato (PDF, EPUB), o la electrónica sin más; si
 * solo lista los del papel, uno de ellos antes que uno que no menciona. La ingesta ya lo hace; esto, para lo que entró
 * antes. Motor: src/utils/isbn-de-creditos.js (elección: utils/isbn-formato.js, la misma de la ingesta).
 *
 * El ISBN anterior se conserva en `isbns_alternativos`. Al subir `fecha_actualizacion`, la campaña «Versiones del
 * mismo libro» une después la ficha con la que ya tuviera ese ISBN. Las fichas cuyo ISBN anterior no aparece en sus
 * créditos van a la selección «ISBN de los créditos por revisar» (sus datos pueden ser de otro libro).
 *
 * Lee el FICHERO de cada ficha (las primeras páginas de un PDF, el comienzo de un EPUB): corre en el NAS, donde están.
 * El seco guarda un guion (utils/guion-seco.js) que un --ejecutar con los mismos parámetros aplica sin volver a leer.
 *
 * Alcance (libros digitales en PDF, EPUB o MOBI/AZW3 con ISBN; no tomos de una obra ni ISBN provisionales/dudosos):
 *   (por defecto)     los que tienen en sus créditos un ISBN de EBOOK distinto del suyo (medido 25-dic: ~7.800)
 *   --con-creditos    todos los que tienen ISBN alternativos de sus créditos (~19.000)
 *   --mobi            todos los MOBI/AZW3 con ISBN (~1.400): hasta el 27-dic no se leían sus créditos (solo el EXTH),
 *                     así que ninguno tiene ISBN alternativos de ellos y el alcance por defecto no los ve
 *   --todos           todos (lee ~70.000 ficheros: horas)
 *   --id <ObjectId>   uno solo
 *   --limite N        tope de candidatos (para probar)
 *
 * Uso (en el NAS):
 *   sudo docker exec -t gestor-biblioteca node scripts/isbn-de-creditos.js                (seco)
 *   sudo docker exec -t gestor-biblioteca node scripts/isbn-de-creditos.js --ejecutar     (con COPIA de la base)
 */
import 'dotenv/config';
import '../src/utils/log-script.js';
import '../src/config.js';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { progreso } from '../src/utils/progreso-cli.js';
import { abrirGuion, sigueIgual } from '../src/utils/guion-seco.js';
import { formatoDeIsbn } from '../src/utils/isbn-formato.js';
import { validarISBN, isbn10a13 } from '../src/utils/identificadores.js';
import {
    PROY_CREDITOS, SELECCION_CREDITOS, esCandidatoCreditos, decidirIsbnDeCreditos, aplicarIsbnDeCreditos, apuntarCreditosParaRevisar,
} from '../src/utils/isbn-de-creditos.js';

const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const TODOS = args.includes('--todos');
const CON_CREDITOS = args.includes('--con-creditos');
const MOBI = args.includes('--mobi');
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const ID = arg('--id');
const LIMITE = (() => { const n = parseInt(arg('--limite'), 10); return Number.isFinite(n) && n > 0 ? n : Infinity; })();
const comparable = (v) => { const x = v ? validarISBN(v) : null; return x ? (isbn10a13(x) || x) : null; };

/** ¿Lista sus créditos (guardados en la ficha) un ISBN de ebook distinto del suyo? Filtro barato, sin leer ficheros. */
function conEbookDistinto(doc) {
    const suyo = comparable(doc.isbn_fichero || doc.isbn);
    return (doc.isbns_alternativos || []).some((a) => (!a.fuente || a.fuente === 'cip') && formatoDeIsbn(a) === 'ebook' && comparable(a.isbn) !== suyo);
}
const conCreditos = (doc) => (doc.isbns_alternativos || []).some((a) => !a.fuente || a.fuente === 'cip');

async function principal() {
    const db = await conectarDB();
    const col = db.collection('biblioteca');
    const t0 = Date.now();
    const alcance = ID ? `id ${ID}` : TODOS ? 'todos' : MOBI ? 'mobi' : CON_CREDITOS ? 'con-creditos' : 'ebook-distinto';
    console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 DIAGNÓSTICO (en seco: no se escribe nada)'} · ISBN de la página de créditos · alcance: ${alcance}\n`);

    const guion = abrirGuion('isbn-de-creditos', {
        // «reglas»: sube cuando cambia lo que se decide, para que un guion de un seco anterior no se aplique (25-dic: v2).
        parametros: { alcance, limite: LIMITE === Infinity ? null : LIMITE, reglas: 3 },
    });
    let plan = EJECUTAR ? await guion.leer() : null;

    if (!plan) {
        // Candidatos (proyección ligera; el filtro de alcance, en memoria).
        const ext = MOBI ? '\\.(mobi|azw3?|prc)$' : '\\.(pdf|epub|mobi|azw3?|prc)$';
        const filtro = ID ? { _id: new ObjectId(ID) } : { tipo_recurso: 'libro', isbn: { $exists: true, $ne: null }, nombre_archivo: { $regex: ext, $options: 'i' } };
        const docs = (await col.find(filtro, { projection: PROY_CREDITOS }).toArray())
            .filter(esCandidatoCreditos)
            .filter((d) => ID || TODOS || MOBI || (CON_CREDITOS ? conCreditos(d) : conEbookDistinto(d)))
            .slice(0, LIMITE);
        console.log(`   candidatos: ${docs.length}`);
        const clases = { cambiar: 0, igual: 0, 'se-queda': 0, 'sin-creditos': 0, 'sin-fichero': 0 };
        const motivos = {};
        const acciones = [];
        const p = progreso(docs.length, 'Leyendo páginas de créditos');
        for (const d of docs) {
            p.paso(String(d.titulo || '').slice(0, 50));
            const r = await decidirIsbnDeCreditos(d).catch(() => ({ clase: 'sin-fichero' }));
            clases[r.clase] = (clases[r.clase] || 0) + 1;
            if (r.clase !== 'cambiar') continue;
            const k = `${r.motivo.replace(/ en (PDF|EPUB|Kindle\/MOBI)/, ' en su formato')}${r.revisar ? ' · el anterior NO está en los créditos' : ''}`;
            motivos[k] = (motivos[k] || 0) + 1;
            acciones.push({
                id: String(d._id), titulo: d.titulo, nombre: d.nombre_archivo,
                antes: { isbn: d.isbn ?? null, isbn_fichero: d.isbn_fichero ?? null },
                isbn: r.isbn, motivo: r.motivo, revisar: r.revisar, creditos: r.creditos,
            });
        }
        p.fin();
        plan = { acciones, resumen: { clases, motivos } };
        console.log(`\n   cambian de ISBN                 : ${clases.cambiar}`);
        console.log(`   ya llevan el de sus créditos    : ${clases.igual}`);
        console.log(`   se quedan con uno que no listan : ${clases['se-queda']}  (los créditos no dan un electrónico mejor)`);
        console.log(`   sin página de créditos legible  : ${clases['sin-creditos']}`);
        console.log(`   sin fichero en disco            : ${clases['sin-fichero']}`);
        console.log('   por qué:');
        for (const [m, n] of Object.entries(motivos).sort((a, b) => b[1] - a[1])) console.log(`     · ${m}: ${n}`);
        console.log('   ejemplos:');
        for (const a of acciones.slice(0, 15)) console.log(`     · «${String(a.titulo).slice(0, 60)}» [${a.nombre}] ${a.antes.isbn_fichero || a.antes.isbn} → ${a.isbn}${a.revisar ? ' ⚠' : ''}`);
        if (!EJECUTAR) {
            await guion.guardar(acciones, plan.resumen);
            const revisar = acciones.filter((a) => a.revisar).length;
            console.log(`\nNo se ha cambiado nada. Con --ejecutar: ${acciones.length} fichas al ISBN de sus créditos${revisar ? ` (${revisar} a «${SELECCION_CREDITOS}»)` : ''}. Haz COPIA de la base antes.`);
            console.log(`Tiempo: ${Math.round((Date.now() - t0) / 1000)} s\n`);
            return;
        }
    }

    // EJECUCIÓN: solo lo que no ha cambiado desde el seco.
    const st = { aplicadas: 0, cambiadas: 0, fallos: 0 };
    const aRevisar = [];
    const p2 = progreso(plan.acciones.length, 'Cambiando al ISBN de los créditos');
    for (const a of plan.acciones) {
        p2.paso(String(a.titulo || '').slice(0, 50));
        const doc = await col.findOne({ _id: new ObjectId(a.id) }, { projection: PROY_CREDITOS });
        if (!doc || !sigueIgual(doc, a.antes)) { st.cambiadas++; continue; }
        const r = await aplicarIsbnDeCreditos(db, doc, a).catch((e) => ({ ok: false, motivo: e.message }));
        if (!r.ok) { st.fallos++; p2.nota(`   ⛔ «${a.titulo}»: ${r.motivo}`); continue; }
        st.aplicadas++;
        if (a.revisar) aRevisar.push(a.id);
    }
    p2.fin();
    await apuntarCreditosParaRevisar(db, aRevisar);
    await guion.archivar();
    console.log('\n=== RESUMEN ===');
    console.log(`  fichas con el ISBN de sus créditos : ${st.aplicadas}  (el anterior, en sus ISBN alternativos)`);
    if (aRevisar.length) console.log(`  a «${SELECCION_CREDITOS}»   : ${aRevisar.length}`);
    if (st.cambiadas) console.log(`  cambiadas desde el seco (saltadas) : ${st.cambiadas}`);
    if (st.fallos) console.log(`  fallos                             : ${st.fallos}`);
    console.log('  La campaña «Versiones del mismo libro» unirá las que ahora compartan ISBN con otra ficha del mismo título.');
    console.log(`  tiempo: ${Math.round((Date.now() - t0) / 1000)} s\n`);
}

principal().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
