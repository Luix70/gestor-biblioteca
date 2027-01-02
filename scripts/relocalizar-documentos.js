#!/usr/bin/env node
/**
 * RELOCALIZA DOCUMENTOS CUYA CARPETA NO ESTÁ DONDE DICE LA BASE DE DATOS.
 *
 * `ruta_base` puede quedarse obsoleta cuando algo mueve carpetas por debajo. El caso que lo motivó: un número
 * ingerido SIN AÑO tenía como `ruta_base` la carpeta de la CABECERA entera (la versión antigua de
 * `rutaCatalogo` no le añadía segmento de número), así que al reubicar la serie se movió esa carpeta con las
 * de sus 27 hermanos dentro. Los ficheros NO se perdieron —siguen en el árbol— pero sus documentos apuntan a
 * un sitio que ya no existe.
 *
 * Esto lo arregla al revés: en vez de fiarse de la ruta, BUSCA EL FICHERO por su nombre en el árbol y corrige
 * `ruta_base` (y de paso portada e imágenes, que cuelgan de ella). No mueve NADA: solo repara la referencia.
 *
 *   node scripts/relocalizar-documentos.js [--coleccion <id>]                 (ENSAYO: guarda el guion)
 *   node scripts/relocalizar-documentos.js [--coleccion <id>] [--forzar-alcance] --ejecutar
 *   node scripts/relocalizar-documentos.js --deshacer logs/diarios/relocalizar-documentos-<fecha>.jsonl [--ejecutar]
 *
 * El ENSAYO fija qué fichas y a qué carpeta (encargo 29 de BiblioLud, AD-3): --ejecutar aplica el guion (24 h) a cada
 * ficha solo si sigue como la vio y su carpeta de antes sigue sin estar y la nueva sí; por encima de
 * SCRIPT_TOPE_ALCANCE (200) hace falta --forzar-alcance; cada corrección va a un DIARIO en logs/diarios/.
 *
 * Por DEFECTO es dry-run. Si un nombre de fichero aparece en VARIOS sitios no se toca ese documento: elegir a
 * ciegas entre dos candidatos es peor que dejarlo señalado para mirarlo.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { abrirGuion, sigueIgual } from '../src/utils/guion-seco.js';
import { anunciarAlcance, vetoAlcance, abrirDiario, deshacerDiario } from '../src/utils/alcance-scripts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const DIR_CDU = (() => { const v = process.env.PATH_CDU || 'CDU'; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); })();
const escribir = (s = '') => process.stdout.write(s + '\n');

const args = process.argv.slice(2);
const valor = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const EJECUTAR = args.includes('--ejecutar');
const idCol = valor('--coleccion');
const FORZAR = args.includes('--forzar-alcance');
const DESHACER = valor('--deshacer');
const CAMPOS = ['ruta_base', 'portada', 'imagenes', 'textos', 'audios'];

const aDisco = (web) => path.join(DIR_CDU, String(web || '').replace(/^\/recursos\/?/, ''));
const aWeb = (abs) => '/recursos/' + path.relative(DIR_CDU, abs).split(path.sep).join('/');

const db = await conectarDB();

if (DESHACER) {
    const r = await deshacerDiario(db, DESHACER, { ejecutar: EJECUTAR });
    escribir(`\n${EJECUTAR ? '↩️  Deshecho' : '🔍 Se podrían deshacer'}: ${r.hechos} de ${r.lineas} anotación(es).`);
    for (const x of r.no.slice(0, 30)) escribir(`   · no: ${x.linea._id || ''} — ${x.motivo}`);
    if (!EJECUTAR) escribir('   (ensayo: repite con --ejecutar para deshacerlo)');
    escribir('');
    process.exit(0);
}

const guion = abrirGuion('relocalizar-documentos', { parametros: { version: 2, coleccion: idCol || null } });
const existe = (abs) => fs.stat(abs).then(() => true).catch(() => false);
const rebaseDe = (d, nueva) => {
    const rebase = (x) => (typeof x === 'string' && x.startsWith(d.ruta_base) ? nueva + x.slice(d.ruta_base.length) : x);
    const lista = (l) => l.map((x) => (x && typeof x === 'object' && typeof x.ruta === 'string' ? { ...x, ruta: rebase(x.ruta) } : rebase(x)));
    return {
        ruta_base: nueva,
        fecha_actualizacion: new Date(),
        ...(d.portada ? { portada: rebase(d.portada) } : {}),
        ...(Array.isArray(d.imagenes) ? { imagenes: lista(d.imagenes) } : {}),
        ...(Array.isArray(d.textos) ? { textos: lista(d.textos) } : {}),
        ...(Array.isArray(d.audios) ? { audios: lista(d.audios) } : {}),
    };
};

// ── APLICAR: solo el guion del ensayo ─────────────────────────────────────────────────────────────────
if (EJECUTAR) {
    const g = await guion.leer();
    if (!g) {
        escribir('\n⛔ No hay un ensayo válido con estos mismos parámetros (o caducó: 24 h). Lanza primero el ensayo (sin --ejecutar).\n');
        process.exit(1);
    }
    anunciarAlcance(g.acciones.length);
    const veto = vetoAlcance(g.acciones.length, { ejecutar: true, forzar: FORZAR });
    if (veto) { escribir(`\n⛔ ${veto}.\n`); process.exit(1); }
    const diario = await abrirDiario('relocalizar-documentos');
    let hechos = 0, saltados = 0;
    for (const a of g.acciones) {
        const d = await db.collection('biblioteca').findOne({ _id: new ObjectId(a._id) });
        // Se vuelve a mirar todo: la ficha como la vio el ensayo, su carpeta de antes aún sin estar y la nueva, sí.
        const motivo = !d ? 'ya no existe'
            : !sigueIgual(d, a.antes) ? 'cambió desde el ensayo'
            : (await existe(aDisco(d.ruta_base))) ? 'su carpeta ya vuelve a estar donde dice'
            : !(await existe(aDisco(a.nueva))) ? 'la carpeta nueva ya no está'
            : null;
        if (motivo) { escribir(`  ⚠ ${a.titulo || a._id}: ${motivo} → se salta`); saltados++; continue; }
        await db.collection('biblioteca').updateOne({ _id: d._id, ruta_base: d.ruta_base }, { $set: rebaseDe(d, a.nueva) });
        await diario.campos('biblioteca', d, await db.collection('biblioteca').findOne({ _id: d._id }), CAMPOS);
        escribir(`  ✔ «${d.titulo}»  ${d.ruta_base} → ${a.nueva}`);
        hechos++;
    }
    await guion.archivar();
    escribir(`\n${'─'.repeat(70)}\n  Reparados: ${hechos}${saltados ? ` · saltados: ${saltados}` : ''}`);
    escribir(`  Diario: ${diario.ruta}\n  Para deshacerlo: node scripts/relocalizar-documentos.js --deshacer "${diario.ruta}" [--ejecutar]\n`);
    process.exit(0);
}

const filtro = {};
if (idCol) {
    try { filtro.coleccion = new ObjectId(idCol); } catch { escribir('\n⛔ id de colección no válido\n'); process.exit(1); }
}
const docs = await db.collection('biblioteca').find(filtro)
    .project({ titulo: 1, nombre_archivo: 1, ruta_base: 1, portada: 1, imagenes: 1, textos: 1, audios: 1 }).toArray();

escribir(`\n${EJECUTAR ? '⚙️  EJECUTAR' : '🔍 DRY-RUN'} · ${docs.length} documento(s) a comprobar\n`);

// 1) ¿Cuáles tienen la carpeta donde dicen? Se mira antes de recorrer el árbol: si no falta ninguno, no hay
//    que pagar el paseo por el disco.
const perdidos = [];
for (const d of docs) {
    if (!d.ruta_base) continue;
    if (await fs.stat(aDisco(d.ruta_base)).then(() => true).catch(() => false)) continue;
    perdidos.push(d);
}
escribir(`  ${perdidos.length} documento(s) apuntan a una carpeta que NO existe\n`);
if (!perdidos.length) { anunciarAlcance(0); escribir('  Nada que reparar.\n'); process.exit(0); }

// 2) Índice nombre-de-fichero → rutas, recorriendo el árbol UNA vez.
escribir('  Recorriendo el árbol de CDU…');
const indice = new Map();
async function recorrer(dir, nivel = 12) {
    if (nivel < 0) return;
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { await recorrer(p, nivel - 1); continue; }
        if (!indice.has(e.name)) indice.set(e.name, []);
        indice.get(e.name).push(p);
    }
}
await recorrer(DIR_CDU);
escribir(`  ${indice.size} nombre(s) de fichero indexados\n`);

let reparados = 0, ambiguos = 0, ausentes = 0;
const acciones = [];
for (const d of perdidos) {
    const nombre = d.nombre_archivo;
    const candidatos = nombre ? (indice.get(nombre) || []) : [];

    if (!candidatos.length) {
        escribir(`  ✖ «${d.titulo}»: su fichero «${nombre || '—'}» NO aparece en el árbol`);
        ausentes++;
        continue;
    }
    if (candidatos.length > 1) {
        escribir(`  ? «${d.titulo}»: «${nombre}» aparece en ${candidatos.length} sitios → se deja, míralo tú`);
        for (const c of candidatos.slice(0, 3)) escribir(`        ${aWeb(c)}`);
        ambiguos++;
        continue;
    }

    const nueva = aWeb(path.dirname(candidatos[0]));
    escribir(`  ✔ «${d.titulo}»`);
    escribir(`        ${d.ruta_base}`);
    escribir(`     →  ${nueva}`);
    reparados++;
    acciones.push({ _id: String(d._id), titulo: d.titulo || null, nueva, antes: { ruta_base: d.ruta_base, nombre_archivo: d.nombre_archivo ?? null } });
}

escribir(`\n${'─'.repeat(70)}`);
escribir(`  Se repararían: ${reparados}`
    + (ambiguos ? ` · ambiguos: ${ambiguos}` : '') + (ausentes ? ` · sin fichero: ${ausentes}` : ''));
anunciarAlcance(acciones.length);
await guion.guardar(acciones, { n: acciones.length });
const vetoEnsayo = vetoAlcance(acciones.length, { ejecutar: true, forzar: FORZAR });
if (vetoEnsayo) escribir(`\n  ⚠ Al aplicar: ${vetoEnsayo}.`);
escribir('\n  (DRY-RUN) No se ha tocado nada. El guion fija ESTAS fichas: repite con --ejecutar (mismos parámetros) para aplicarlo.\n');
process.exit(0);
