#!/usr/bin/env node
/**
 * FUSIONAR VERSIONES — UNA FICHA POR LIBRO. Libros catalogados varias veces con el mismo ISBN y el mismo título:
 * otro formato (el PDF, el EPUB y el MOBI del mismo libro) u otro fichero del mismo formato (otro escaneo, otra
 * conversión). Motor y reglas: src/utils/fusionar-versiones.js (el mismo que usa la ingesta, paso 5d, para que los
 * que lleguen a partir de ahora entren ya como versión de su ficha).
 *
 * Por defecto NO toca ningún documento: clasifica los grupos, calcula lo que se ahorraría en la base de datos y
 * crea SELECCIONES para revisar:
 *   · «Versiones por revisar»  (una sola; ordenar por ISBN) — mismo libro, pero algo impide unirlo solo (posibles
 *                              tomos, ISBN provisional/dudoso, material derivado, nº de colección distinto, más de
 *                              5 versiones, páginas muy distintas en el mismo formato…)
 *   · «ISBN compartido»        (una sola) — títulos DISTINTOS con el mismo ISBN: no son versiones, el ISBN está mal
 * Con --ejecutar une los SEGUROS: una sola ficha, con los ficheros de todas las versiones en su carpeta
 * (`versiones[]` + selector de textos del visor), las fichas retiradas archivadas ENTERAS en `biblioteca_fusionados`
 * (clúster auxiliar) y sus ids redirigiendo a la que queda.
 *
 *   sudo docker exec -t gestor-biblioteca node scripts/fusionar-versiones.js                 (diagnóstico + selecciones)
 *   sudo docker exec -t gestor-biblioteca node scripts/fusionar-versiones.js --ejecutar      (une los seguros)
 *   … --isbn <ISBN>        un solo grupo
 *   … --limite N           como mucho N grupos (para probar)
 *   … --solo-formatos      solo los grupos de formatos distintos (PDF + EPUB…)
 *   … --mismo-formato      solo los grupos del mismo formato (otro escaneo…)
 *   … --sin-selecciones    no crea selecciones
 *   … --marcar-al-dia      no une nada: solo activa la campaña «Versiones del mismo libro» desde ahora
 *
 * Al acabar un --ejecutar COMPLETO (sin --isbn/--limite/--solo-formatos/--mismo-formato) fija la marca de esa campaña,
 * que a partir de ahí une sola los ISBN que se pongan o cambien DESPUÉS de la ingesta (campañas, Conformador, «Extraer
 * ISBN», «¿Cuál es tu edición?», edición a mano). Antes de esa marca la campaña no hace nada (el atraso es de este script).
 *
 * ⚠ Antes de --ejecutar: COPIA DE SEGURIDAD de la base de datos (node scripts/copia-base.js). Reanudable: lo unido
 * ya no forma grupo.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { gruposDeVersiones, clasificarGrupo, tamanosDe, fusionarDocumentos, marcaVersiones, fijarMarcaVersiones } from '../src/utils/fusionar-versiones.js';
import { crearSeleccion, reemplazarDocs } from '../src/utils/selecciones.js';
import { progreso } from '../src/utils/progreso-cli.js';

const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const SELECCIONES = !args.includes('--sin-selecciones');
const SOLO_FORMATOS = args.includes('--solo-formatos');
const MISMO_FORMATO = args.includes('--mismo-formato');
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const ISBN = arg('--isbn');
const LIMITE = parseInt(arg('--limite'), 10) || Infinity;

const db = await conectarDB();
const INICIO = new Date();   // la marca de la campaña: lo modificado DURANTE esta pasada se vuelve a mirar

// --marcar-al-dia: solo enciende la campaña «Versiones del mismo libro» (marca = ahora) sin unir el atraso.
if (args.includes('--marcar-al-dia')) {
    await fijarMarcaVersiones(db, INICIO, null, { origen: 'marcar-al-dia' });
    console.log(`\n✅ Marca fijada (${INICIO.toISOString()}): la campaña mirará solo los ISBN puestos o cambiados desde ahora.\n`);
    process.exit(0);
}
const nFormatos = (g) => new Set(g.docs.map((d) => (d.formatos || [])[0] || '')).size;
let grupos = await gruposDeVersiones(db, { isbn: ISBN });
if (SOLO_FORMATOS) grupos = grupos.filter((g) => nFormatos(g) > 1);
if (MISMO_FORMATO) grupos = grupos.filter((g) => nFormatos(g) === 1);
console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 DIAGNÓSTICO'} · ${grupos.length} grupo(s) de documentos con el mismo ISBN\n`);

// ── 1. Clasificar (mide el fichero de cada uno con stat, no lo lee) ──────────────────────────────────────────
const t0 = Date.now();
const clases = { seguro: [], revisar: [], 'isbn-compartido': [] };
const motivos = {};
const p1 = progreso(grupos.length, 'Clasificando');
for (const g of grupos) {
    const tamanos = await tamanosDe(g.docs);
    const c = clasificarGrupo(g.docs, { tamanos });
    clases[c.clase].push({ ...g, motivo: c.motivo });
    const clave = c.motivo.replace(/\(.*\)/, '').trim();
    motivos[clave] = (motivos[clave] || 0) + 1;
    p1.paso(String(g.docs[0].titulo || ''));
}
p1.fin();

// Lo que pesa en la base PRINCIPAL lo que se retiraría (tamaño BSON medio de la colección + su parte de índices):
// es una estimación; la medida real es la de Atlas antes y después.
const docsDe = (l) => l.reduce((s, g) => s + g.docs.length, 0);
const sobrantes = clases.seguro.reduce((s, g) => s + g.docs.length - 1, 0);
let bytesPorDoc = 3300;
try {
    const st = await db.command({ collStats: 'biblioteca' });
    if (st?.count) bytesPorDoc = (st.size + (st.totalIndexSize || 0)) / st.count;
} catch { /* sin permiso para collStats: la media medida el 22-dic */ }
const mb = (b) => (b / 1048576).toFixed(1);

const conFormatos = clases.seguro.filter((g) => nFormatos(g) > 1);
console.log(`   SEGUROS (se unen con --ejecutar)    : ${clases.seguro.length} grupos · ${docsDe(clases.seguro)} documentos → quedarían ${clases.seguro.length}`);
console.log(`      · de formatos distintos           : ${conFormatos.length} grupos`);
console.log(`      · del mismo formato               : ${clases.seguro.length - conFormatos.length} grupos`);
console.log(`   por revisar                          : ${clases.revisar.length} grupos · ${docsDe(clases.revisar)} documentos`);
console.log(`   ISBN compartido (títulos distintos)  : ${clases['isbn-compartido'].length} grupos · ${docsDe(clases['isbn-compartido'])} documentos`);
console.log(`   ahorro estimado en la base principal : ~${mb(sobrantes * Math.max(0, bytesPorDoc - 250))} MB (${sobrantes} fichas de ~${Math.round(bytesPorDoc)} B, menos ~250 B de cada versión)`);
console.log('   motivos:');
for (const [m, n] of Object.entries(motivos).sort((a, b) => b[1] - a[1])) console.log(`     · ${m}: ${n}`);

// ── 2. Selecciones para revisar ─────────────────────────────────────────────────────────────────────────
// UNA selección por clase, no una por grupo: el 6-oct una pasada en seco creó 3.082 («Versiones por revisar <ISBN>»
// y «ISBN compartido <ISBN>») y ahogaron la lista de selecciones. En la selección, ordenar por ISBN junta cada grupo.
// Las antiguas de un grupo («<clase> <ISBN> (N)») se retiran al rehacerla.
async function seleccion(nombre, lista, descripcion) {
    const ids = lista.flatMap((g) => g.docs.map((d) => d._id));
    const col = db.collection('selecciones');
    const viejas = await col.deleteMany({ nombre: { $regex: `^${nombre} [0-9X-]+ \\(\\d+\\)$` } });
    if (viejas.deletedCount) console.log(`   (retiradas ${viejas.deletedCount} selecciones antiguas «${nombre} <ISBN>»)`);
    if (!ids.length) return;
    const ya = await col.findOne({ nombre }, { projection: { _id: 1 } });
    if (ya) {
        await reemplazarDocs(db, ya._id, ids);
        await col.updateOne({ _id: ya._id }, { $set: { descripcion } });
    } else {
        await crearSeleccion(db, { nombre, descripcion, docs: ids });
    }
}
if (SELECCIONES && !ISBN && !SOLO_FORMATOS && !MISMO_FORMATO) {
    await seleccion('Versiones por revisar', clases.revisar,
        'Mismo ISBN y título, pero no se unen solos (posibles tomos, ISBN provisional o dudoso, material derivado, páginas muy distintas en el mismo formato…). Ordena por ISBN: cada grupo sale junto. Si son el mismo libro, «🔗 Fusionar versiones» (una ficha, conserva todos los ficheros).');
    await seleccion('ISBN compartido', clases['isbn-compartido'],
        'Títulos DISTINTOS con el mismo ISBN: no son versiones; el ISBN está mal en alguno (o es de relleno). Ordena por ISBN y corrige el de los que no sean.');
    console.log(`\n📋 Selecciones: «Versiones por revisar» (${docsDe(clases.revisar)} documentos, ${clases.revisar.length} grupos) y «ISBN compartido» (${docsDe(clases['isbn-compartido'])}, ${clases['isbn-compartido'].length} grupos).`);
}

// ── 3. Unir los seguros ─────────────────────────────────────────────────────────────────────────────────
if (!EJECUTAR) {
    console.log(`\nNo se ha unido nada. Con --ejecutar se unirían ${clases.seguro.length} grupos (haz COPIA DE SEGURIDAD antes).\n`);
    process.exit(0);
}
// El índice de los hashes de versiones (la ingesta los busca en cada fichero nuevo).
await db.collection('biblioteca').createIndex({ 'versiones.hash_contenido': 1 }, { sparse: true, name: 'idx_versiones_hash' }).catch(() => {});

const lista = clases.seguro.slice(0, LIMITE);
const st = { unidos: 0, retirados: 0, versiones: 0, fallos: 0 };
const p2 = progreso(lista.length, 'Uniendo');
for (const g of lista) {
    p2.paso(String(g.docs[0].titulo || ''));
    try {
        const r = await fusionarDocumentos(db, g.docs.map((d) => d._id));
        if (!r.ok) { st.fallos++; p2.nota(`   ⛔ ${g._id.isbn}: ${r.motivo}`); continue; }
        st.unidos++; st.retirados += r.retirados.length; st.versiones += r.versiones.length;
    } catch (e) { st.fallos++; p2.nota(`   ⛔ ${g._id.isbn}: ${e.message}`); }
}
const dur = p2.fin();
// Atraso entero hecho (sin filtros ni límite) → la campaña «Versiones del mismo libro» toma el relevo desde aquí.
const PASADA_COMPLETA = !ISBN && LIMITE === Infinity && !SOLO_FORMATOS && !MISMO_FORMATO;
if (PASADA_COMPLETA && !(await marcaVersiones(db))) {
    await fijarMarcaVersiones(db, INICIO, null, { origen: 'fusionar-versiones --ejecutar' });
    console.log('\n🎯 Campaña «Versiones del mismo libro» activada: desde ahora une sola los ISBN que se pongan después de la ingesta.');
}
console.log('\n=== RESUMEN ===');
console.log(`  grupos unidos                    : ${st.unidos}`);
console.log(`  fichas retiradas                 : ${st.retirados}  (archivadas en biblioteca_fusionados; su id redirige)`);
console.log(`  ficheros conservados como versión: ${st.versiones}`);
if (st.fallos) console.log(`  fallos                           : ${st.fallos}`);
console.log(`  tiempo: ${dur} (total ${Math.round((Date.now() - t0) / 1000)} s)\n`);
process.exit(0);
