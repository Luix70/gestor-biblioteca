/**
 * CENSO de SCOUT — inventario de las situaciones («eventualidades») que hay en una carpeta, SIN mover nada.
 * Motor: src/utils/scout-censo.js (recorre con scout·escanear y cruza con scout·decidir).
 *
 * Para qué: antes de soltar a SCOUT (el «comprador» de libros) sobre una carpeta desconocida, saber qué contiene
 * y cómo lo trataría: descargas a medias, comprimidos dañados o por volúmenes incompletos, extensiones engañosas,
 * PDF cortados o cifrados, nombres con ISBN o con la codificación rota, índices alfabéticos, duplicados, y lo que
 * SCOUT decidiría con cada unidad (Inbox, PreProceso, _CINE, _SERIES…, dejar). Lee solo cabeceras.
 *
 * Uso:
 *   node scripts/scout-censo.js "<ruta>" [--informe <ruta.txt>] [--sin-inventario]
 *
 * Salidas (logs/scout/):
 *   censo-<carpeta>-<fecha>.txt     el informe (resumen, eventualidades con su trato actual, extensiones, ejemplos)
 *   censo-<carpeta>-<fecha>.jsonl   un fichero por línea (ruta, tamaño, clase, firma, eventualidades) para consultas
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { progreso } from '../src/utils/progreso-cli.js';
import { escanear, decidir } from '../src/utils/scout.js';
import { censar, informeCenso } from '../src/utils/scout-censo.js';

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opcion = (nombre) => { const i = args.indexOf(nombre); return i >= 0 && args[i + 1] ? args[i + 1] : null; };
const posicionales = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--informe');
const RAIZ = posicionales[0] ? path.resolve(posicionales[0]) : null;

if (!RAIZ || !(await fsp.stat(RAIZ).catch(() => null))?.isDirectory()) {
  console.log('Uso: node scripts/scout-censo.js "<ruta a censar>" [--informe <ruta.txt>] [--sin-inventario]');
  process.exit(1);
}

const sello = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', 'h');
const nombre = (path.basename(RAIZ) || RAIZ.replace(/[:\\/]/g, '')).replace(/[^\w.\- ]/g, '_');
const base = path.join(RAIZ_APP, 'logs', 'scout', `censo-${nombre}-${sello}`);
await fsp.mkdir(path.dirname(base), { recursive: true });
const t0 = Date.now();

console.log(`\n🧮 CENSO SCOUT de «${RAIZ}» (solo lectura: no se mueve nada)\n`);

// 1. Recorrido (lista también el contenido de cada comprimido, sin extraerlo).
let carpetas = 0;
const p1 = progreso(0, 'Recorriendo carpetas');
const arbol = await escanear(RAIZ, { alPasar: (rel) => { carpetas++; p1.paso(rel); } });
console.log(`   📂 ${carpetas} carpeta(s) en ${p1.fin()} · ${arbol.tot.ficheros} fichero(s)`);

// 2. Lo que decidiría SCOUT con cada unidad.
const acciones = await decidir(arbol, { docs: true, av: true });
console.log(`   🧭 ${acciones.length} unidad(es) decididas`);

// 3. Censo: cabeceras + eventualidades + inventario.
const inventario = args.includes('--sin-inventario') ? null : fs.createWriteStream(`${base}.jsonl`, { encoding: 'utf8' });
const p3 = progreso(arbol.tot.ficheros, 'Leyendo cabeceras');
const resultado = await censar(arbol, {
  acciones,
  alPasar: (rel) => p3.paso(rel),
  inventario: inventario ? (linea) => inventario.write(JSON.stringify(linea) + '\n') : null,
});
const durCenso = p3.fin();
if (inventario) await new Promise((res) => inventario.end(res));

const minutos = Math.round((Date.now() - t0) / 60000);
const texto = informeCenso(resultado, { raiz: RAIZ, duracion: `${minutos} min` });
const rutaInforme = opcion('--informe') || `${base}.txt`;
await fsp.writeFile(rutaInforme, texto, 'utf8');

console.log(texto.split('══ 3.')[0]);
console.log(`   ⏱  cabeceras en ${durCenso}`);
console.log(`   📝 Informe: ${rutaInforme}`);
if (inventario) console.log(`   📋 Inventario: ${base}.jsonl`);
process.exit(0);
