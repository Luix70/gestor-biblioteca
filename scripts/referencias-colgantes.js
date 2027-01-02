/**
 * REFERENCIAS COLGANTES (encargo 25 de BiblioLud, «sección Z»): lo que apunta a una obra, colección, autor,
 * editorial o documento que ya no existe — restos de borrados anteriores al arreglo del encargo 16. Motor en
 * src/utils/referencias-colgantes.js (qué se revisa, qué se propone y por qué).
 *
 *   EN SECO (por defecto; no escribe NADA en la base, tampoco cachés): busca, propone y escribe
 *     · el informe logs/informes/referencias-colgantes-<fecha>.txt (por colección: título, a qué apuntaba y el nombre
 *       que tenía, y qué se haría: reapuntar / soltar / marcar huérfana / revisar a mano);
 *     · el guion logs/guiones/referencias-colgantes.json, que es lo que aplicará --ejecutar (válido 48 h).
 *     Con --selecciones crea además UNA selección por tipo de caso («Referencias colgantes: …») para revisarlas desde
 *     el panel: es lo único que escribe, y solo en `selecciones`.
 *
 *   --ejecutar  aplica el guion del último ensayo (nunca decide en la misma pasada; sin guion, no hace nada). Exige
 *     una copia reciente de la base (node scripts/copia-base.js, < 24 h en logs/copias-bd; --hay-copia si la hiciste
 *     por otro lado). Vuelve a mirar cada caso antes de tocarlo y se salta lo que haya cambiado. Diario para deshacer:
 *     logs/referencias-colgantes/deshacer-<fecha>.jsonl.
 *
 *   --solo-destino-registrado  reapunta SOLO con una fusión archivada o una redirección (en cadena): nada por nombre
 *     (ni alternativo, ni «fundida en «X»», ni misma grafía) ni por la serie / editorial que dicen sus miembros; lo demás
 *     se suelta o va a revisar. Va igual en el ensayo y en --ejecutar (encargo 28, AC-5).
 *     Sin la opción: un nombre solo vale EXACTO (tras NFC), ÚNICO entre nombres y alternativos de las vivas y, si es
 *     un alternativo, corroborado por un identificador (ISBN de obra, ISSN, editorial o un autor); la mayoría de sus
 *     miembros es sobre TODOS (≥60 % y al menos 2). Un tomo cuya casilla en la obra de destino es de otro va a revisar.
 *
 *   --deshacer <diario.jsonl> [--ejecutar]  vuelve atrás lo de ese diario (en seco: cuántos se podrían deshacer).
 *
 *   sudo docker exec -t gestor-biblioteca node scripts/referencias-colgantes.js
 *   sudo docker exec -t gestor-biblioteca node scripts/referencias-colgantes.js --selecciones
 *   sudo docker exec -t gestor-biblioteca node scripts/copia-base.js
 *   sudo docker exec -t gestor-biblioteca node scripts/referencias-colgantes.js --ejecutar
 */
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import 'dotenv/config';
import '../src/config.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conectarDB } from '../src/database.js';
import { progreso } from '../src/utils/progreso-cli.js';
import { abrirGuion } from '../src/utils/guion-seco.js';
import { crearSeleccion } from '../src/utils/selecciones.js';
import {
  cargarContexto, buscarCasos, aplicarCaso, deshacerLinea, lineaDiario, informeTexto, resumir, lineaCaso,
  docsDeCaso, reindexarTocados, claveCaso, POR_TIPO, ETIQUETA_ACCION,
} from '../src/utils/referencias-colgantes.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const SELECCIONES = args.includes('--selecciones');
const HAY_COPIA = args.includes('--hay-copia');
const SOLO_REGISTRADO = args.includes('--solo-destino-registrado');
const iDes = args.indexOf('--deshacer');
const DESHACER = iDes >= 0 ? args[iDes + 1] : null;
const sello = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const DIR_INFORMES = path.join(RAIZ, 'logs', 'informes');
const DIR_DIARIOS = path.join(RAIZ, 'logs', 'referencias-colgantes');
const EJEMPLOS = 5;

if (iDes >= 0 && (!DESHACER || DESHACER.startsWith('-'))) {
  console.error('❌ --deshacer necesita la ruta del diario (logs/referencias-colgantes/deshacer-….jsonl).');
  process.exit(1);
}
if (SELECCIONES && EJECUTAR) {
  console.error('❌ --selecciones va con el ensayo, no con --ejecutar.');
  process.exit(1);
}

const db = await conectarDB();
// El guion vale 48 h para el --ejecutar que vaya con las mismas opciones de decisión.
const guion = abrirGuion('referencias-colgantes', { parametros: { version: 2, soloRegistrado: SOLO_REGISTRADO }, maxEdadHoras: 48 });

if (DESHACER) await deshacer();
else if (EJECUTAR) await ejecutar();
else await ensayo();
process.exit(0);

// ─── Ensayo ────────────────────────────────────────────────────────────────────────────────────────────────────

async function ensayo() {
  console.log(`\n🔍 EN SECO · referencias a obras, colecciones, autores, editoriales y documentos que ya no existen${SELECCIONES ? ' (con selecciones de revisión)' : ''}\n`);
  const ctx = await cargarConProgreso();
  const casos = await buscarConProgreso(ctx);

  const r = resumir(casos);
  console.log(`\n📋 ${r.total} caso(s):`);
  for (const [tipo, x] of Object.entries(r.porTipo)) {
    console.log(`   · ${POR_TIPO[tipo].etiqueta} (${tipo}): ${x.total} — ${Object.entries(x.acciones).map(([a, n]) => `${ETIQUETA_ACCION[a] || a} ${n}`).join(', ')}`);
    for (const c of casos.filter((k) => k.tipo === tipo).slice(0, EJEMPLOS)) console.log(`        ${lineaCaso(c)}`);
  }

  await fsp.mkdir(DIR_INFORMES, { recursive: true });
  const rutaInforme = path.join(DIR_INFORMES, `referencias-colgantes-${sello}.txt`);
  await fsp.writeFile(rutaInforme, informeTexto(casos, { titulo: 'Referencias colgantes · ENSAYO (no se ha cambiado nada)' }));
  console.log(`\n📄 Informe completo: ${path.relative(RAIZ, rutaInforme)}`);
  await guion.guardar(casos, r);

  if (SELECCIONES) await crearSelecciones(ctx, casos);
  else console.log('   (para revisarlos desde el panel: vuelve a lanzarlo con --selecciones; crea una selección por tipo de caso y no toca nada más)');

  const aplicables = casos.filter((c) => c.accion !== 'revisar').length;
  console.log(`\n${aplicables} caso(s) se aplicarían; ${casos.length - aplicables} quedan para revisar a mano.`);
  if (aplicables) console.log('Para aplicar: primero  node scripts/copia-base.js  y luego  node scripts/referencias-colgantes.js --ejecutar');
}

async function cargarConProgreso() {
  let p = null;
  const ctx = await cargarContexto(db, {
    onFase: (texto, total) => { if (p) p.fin(); p = progreso(total || 1, `Cargando ${texto}`); },
    onPaso: () => p.paso(),
  });
  if (p) p.fin();
  console.log(`   Vivos: ${Object.entries(ctx.vivos).map(([k, v]) => `${k} ${v.size}`).join(' · ')}`);
  console.log(`   Archivados: ${Object.entries(ctx.archivo).map(([k, v]) => `${k} ${v.size}`).join(' · ')} · redirecciones ${ctx.redir.size}`);
  return ctx;
}

async function buscarConProgreso(ctx) {
  let p = null;
  const casos = await buscarCasos(db, ctx, {
    conMayoria: !SOLO_REGISTRADO,
    onFase: (col, total) => { if (p) p.fin(); p = progreso(total || 1, `Revisando ${col}`); },
    onPaso: (titulo) => p.paso(titulo),
  });
  if (p) p.fin();
  return casos;
}

/** Una selección por tipo con los documentos de biblioteca que tocan (los vivos). Lo único que escribe el ensayo. */
async function crearSelecciones(ctx, casos) {
  const porTipo = new Map();
  for (const c of casos) {
    if (!porTipo.has(c.tipo)) porTipo.set(c.tipo, []);
    porTipo.get(c.tipo).push(c);
  }
  const p = progreso(casos.length || 1, 'Preparando selecciones');
  const hechas = [];
  for (const [tipo, cs] of porTipo) {
    const ids = new Map();
    for (const c of cs) {
      p.paso(c.titulo);
      for (const id of await docsDeCaso(db, c)) if (ctx.vivos.documento.has(String(id))) ids.set(String(id), id);
    }
    if (!ids.size) continue;
    const r = await crearSeleccion(db, {
      nombre: `Referencias colgantes: ${POR_TIPO[tipo].etiqueta} (${cs.length})`,
      descripcion: `Ensayo de scripts/referencias-colgantes.js del ${new Date().toLocaleString('es-ES')}: ${cs.length} caso(s) de «${tipo}». El detalle (qué se haría con cada uno) está en el informe de logs/informes/.`,
      docs: [...ids.values()],
    });
    if (r.ok) hechas.push(`«${r.nombre}» (${r.n} documento(s))`);
  }
  p.fin();
  console.log(hechas.length ? `\n🗂️  Selecciones creadas:\n   ${hechas.join('\n   ')}` : '\n(ningún caso tiene documentos de la biblioteca que seleccionar)');
}

// ─── Ejecución ─────────────────────────────────────────────────────────────────────────────────────────────────

/** ¿Hay una copia de la base de menos de 24 h en logs/copias-bd? */
function copiaReciente() {
  const dir = path.join(RAIZ, 'logs', 'copias-bd');
  try {
    return fs.readdirSync(dir).some((n) => {
      const st = fs.statSync(path.join(dir, n));
      return st.isDirectory() && Date.now() - st.mtimeMs < 24 * 3600_000;
    });
  } catch { return false; }
}

async function ejecutar() {
  console.log('\n⚙️  EJECUCIÓN · referencias colgantes\n');
  const plan = await guion.leer();
  if (!plan) {
    console.log('❌ No hay un ensayo reciente (48 h) que aplicar. Lanza antes el ensayo (sin --ejecutar), revisa el informe y vuelve.');
    return;
  }
  if (!copiaReciente() && !HAY_COPIA) {
    console.log('❌ No veo una copia de la base de las últimas 24 h en logs/copias-bd. Haz antes  node scripts/copia-base.js');
    console.log('   (o, si la has hecho por otro lado —p. ej. la copia del PC—, añade --hay-copia).');
    return;
  }
  const casos = plan.acciones;
  await fsp.mkdir(DIR_DIARIOS, { recursive: true });
  const rutaDiario = path.join(DIR_DIARIOS, `deshacer-${sello}.jsonl`);
  const diario = fs.createWriteStream(rutaDiario, { flags: 'a' });
  const resultados = new Map();
  const cuenta = { aplicado: 0, saltado: 0, revisar: 0, error: 0 };
  const reindexar = [];
  const p = progreso(casos.length || 1, 'Aplicando');
  for (const c of casos) {
    p.paso(c.titulo);
    let res;
    try {
      res = await aplicarCaso(db, c, { reindexar });
    } catch (e) {
      res = { estado: 'error', motivo: e.message };
    }
    if (res.cambio) diario.write(lineaDiario(res.cambio) + '\n');
    cuenta[res.estado] = (cuenta[res.estado] || 0) + 1;
    resultados.set(claveCaso(c), res);
    if (res.estado === 'saltado' || res.estado === 'error') p.nota(`   ⚠ ${c.tipo} «${c.titulo}»: ${res.motivo}`);
  }
  p.fin();
  await new Promise((r) => diario.end(r));
  await reindexarTocados(db, reindexar);
  await guion.archivar();

  await fsp.mkdir(DIR_INFORMES, { recursive: true });
  const rutaInforme = path.join(DIR_INFORMES, `referencias-colgantes-${sello}-aplicado.txt`);
  await fsp.writeFile(rutaInforme, informeTexto(casos, { titulo: 'Referencias colgantes · APLICADO', resultados }));
  console.log(`\n✅ Aplicados ${cuenta.aplicado} · saltados ${cuenta.saltado} (cambiaron desde el ensayo) · a mano ${cuenta.revisar} · errores ${cuenta.error}`);
  console.log(`📄 Informe: ${path.relative(RAIZ, rutaInforme)}`);
  console.log(`↩️  Diario para deshacer: ${path.relative(RAIZ, rutaDiario)}  (node scripts/referencias-colgantes.js --deshacer ${path.relative(RAIZ, rutaDiario)} --ejecutar)`);
  console.log('   Comprobación: vuelve a lanzar el ensayo; solo deberían quedar los casos «revisar a mano».');
}

// ─── Deshacer ──────────────────────────────────────────────────────────────────────────────────────────────────

async function deshacer() {
  const ruta = path.isAbsolute(DESHACER) ? DESHACER : path.join(RAIZ, DESHACER);
  let lineas;
  try { lineas = (await fsp.readFile(ruta, 'utf8')).split('\n').filter((l) => l.trim()); } catch (e) {
    console.error(`❌ No puedo leer ${DESHACER}: ${e.message}`);
    return;
  }
  console.log(`\n${EJECUTAR ? '⚙️  DESHACIENDO' : '🔍 EN SECO (deshacer)'} · ${lineas.length} cambio(s) de ${path.basename(ruta)}\n`);
  const cuenta = {};
  const p = progreso(lineas.length || 1, EJECUTAR ? 'Deshaciendo' : 'Comprobando');
  // Del último al primero: dos cambios en la misma ficha se deshacen en orden inverso.
  for (const l of lineas.reverse()) {
    p.paso();
    let res;
    try { res = await deshacerLinea(db, l, { ejecutar: EJECUTAR }); } catch (e) { res = { estado: 'error', motivo: e.message }; }
    cuenta[res.estado] = (cuenta[res.estado] || 0) + 1;
  }
  p.fin();
  console.log(`Resultado: ${Object.entries(cuenta).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  if (!EJECUTAR) console.log('Para deshacerlo de verdad, añade --ejecutar.');
}
