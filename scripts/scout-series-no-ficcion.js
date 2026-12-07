/**
 * SCOUT — saca de `<raíz>/_SCOUT/_SERIES` las series que NO son de ficción (documentales, programas de TV) y las
 * lleva a `_SCOUT/_DOCUMENTALES` (usuario, 7-dic: «_SERIES son series de ficción»). Gemelo de la regla del motor
 * (src/utils/scout.js · esSerieDeFiccion), que ya decide así lo que clasifica a partir de ahora.
 *
 * Decide con la guía de cada carpeta (`_guia.json`, bloque `scout.datos`): ficción solo si IMDb le dio géneros y
 * ninguno es de no ficción; sin géneros → documental/programa de TV. Una carpeta sin guía de SCOUT no se toca.
 *
 * Uso (seco por defecto):
 *   node scripts/scout-series-no-ficcion.js "M:/" [--dejar "a|b"] [--ejecutar]
 *   --dejar: textos (sin mayúsculas) de nombres de carpeta que se quedan en _SERIES aunque no tengan géneros de ficción
 *            (una serie de ficción que IMDb no reconoció: «Once Upon a Time», «Get A Life»).
 * Al ejecutar: renombra (mismo volumen, instantáneo) a un nombre libre en _DOCUMENTALES, actualiza la guía
 * (categoria documental, carpeta, datos.es_serie, indicio) y anota cada movimiento en
 * logs/scout/movimientos-<fecha>.jsonl, que `node scripts/scout.js --deshacer <diario> --ejecutar` deshace.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { progreso } from '../src/utils/progreso-cli.js';
import { destinoLibre } from '../src/utils/mover-arbol.js';
import { CARPETA_SCOUT, CATEGORIAS, esSerieDeFiccion } from '../src/utils/scout.js';
import { NOMBRE_GUIA } from '../src/utils/guia-ingesta.js';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ejecutar = args.includes('--ejecutar');
const iDejar = args.indexOf('--dejar');
const dejar = iDejar >= 0 ? String(args[iDejar + 1] || '').toLowerCase().split('|').filter(Boolean) : [];
const raiz = args.find((a, i) => !a.startsWith('--') && i !== iDejar + 1);
if (!raiz) {
  console.log('Uso: node scripts/scout-series-no-ficcion.js "<raíz con _SCOUT>" [--ejecutar]');
  process.exit(1);
}

const dirSeries = path.join(raiz, CARPETA_SCOUT, CATEGORIAS.serie);
const dirDocus = path.join(raiz, CARPETA_SCOUT, CATEGORIAS.documental);
const entradas = (await fs.readdir(dirSeries, { withFileTypes: true })).filter((e) => e.isDirectory());
console.log(`📺 ${entradas.length} carpeta(s) en ${dirSeries} — ${ejecutar ? 'EJECUTANDO' : 'seco (nada se mueve)'}`);

const sello = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', 'h');
const diario = path.join(RAIZ_REPO, 'logs', 'scout', `movimientos-${sello}.jsonl`);
const ficcion = [];
const aMover = [];
const sinGuia = [];
const p = progreso(entradas.length, 'Revisando');
for (const e of entradas) {
  const dir = path.join(dirSeries, e.name);
  let guia = null;
  try { guia = JSON.parse(await fs.readFile(path.join(dir, NOMBRE_GUIA), 'utf8')); } catch { /* sin guía */ }
  if (!guia?.scout || guia.perfil?.origen !== 'scout') { sinGuia.push(e.name); p.paso(e.name); continue; }
  const datos = guia.scout.datos || {};
  if (esSerieDeFiccion(datos)) { ficcion.push(`${e.name}  [${datos.generos.join(', ')}]`); p.paso(e.name); continue; }
  if (dejar.some((d) => e.name.toLowerCase().includes(d))) { ficcion.push(`${e.name}  [--dejar]`); p.paso(e.name); continue; }
  aMover.push({ nombre: e.name, dir, guia, porque: datos.generos?.length ? `géneros IMDb ${datos.generos.join(', ')}` : 'sin géneros de ficción en IMDb' });
  p.paso(e.name);
}
p.fin();

console.log(`\n🎭 Se quedan en _SERIES (ficción): ${ficcion.length}`);
for (const x of ficcion) console.log(`   ${x}`);
console.log(`\n🎥 A _DOCUMENTALES: ${aMover.length}`);
for (const x of aMover) console.log(`   ${x.nombre}  (${x.porque})`);
if (sinGuia.length) {
  console.log(`\n✋ Sin guía de SCOUT (no se tocan): ${sinGuia.length}`);
  for (const x of sinGuia) console.log(`   ${x}`);
}
if (!ejecutar) {
  console.log('\n(seco) Repite con --ejecutar para moverlas.');
  process.exit(0);
}

await fs.mkdir(dirDocus, { recursive: true });
await fs.mkdir(path.dirname(diario), { recursive: true });
let hechos = 0;
const pe = progreso(aMover.length, 'Moviendo');
for (const x of aMover) {
  try {
    const destino = await destinoLibre(path.join(dirDocus, x.nombre));
    await fs.rename(x.dir, destino);
    // La guía dice ahora dónde está y por qué; sigue diciendo que es una serie.
    const s = x.guia.scout;
    s.categoria = 'documental';
    s.carpeta = CATEGORIAS.documental;
    s.datos = { ...(s.datos || {}), es_serie: true };
    s.indicios = [...(s.indicios || []), `serie de no ficción (${x.porque}) → _DOCUMENTALES; _SERIES es solo ficción`];
    await fs.writeFile(path.join(destino, NOMBRE_GUIA), JSON.stringify(x.guia, null, 2), 'utf8');
    await fs.appendFile(diario, JSON.stringify({ fecha: new Date().toISOString(), categoria: 'documental', origen: x.dir, destino }) + '\n');
    hechos++;
  } catch (err) {
    pe.nota(`❌ ${x.nombre}: ${err.code || err.message}`);
  }
  pe.paso(x.nombre);
}
pe.fin();
console.log(`\n✅ ${hechos} de ${aMover.length} movida(s) a _DOCUMENTALES. Diario (para deshacer): ${diario}`);
