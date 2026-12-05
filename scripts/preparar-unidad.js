#!/usr/bin/env node
/**
 * PREPARAR UNA UNIDAD para SCOUT — la «avanzadilla» (usuario, 6-dic): abre los comprimidos y deja leídas las imágenes
 * de disco para que SCOUT no tenga que hacerlo. Reglas y detalle en src/utils/preparar-unidad.js:
 *   · zip/rar/7z/tar (multiparte y partidos incluidos) → cada uno en su carpeta homónima, recursivo, comprobado y
 *     BORRADO el comprimido; instaladores y cómics no se abren; incompletos → _INCOMPLETOS/.
 *   · imágenes de disco (.iso .nrg .img .mdf .bin .dmg…) → se CONSERVAN; ficha «X.iso.scout.json» siempre, y si traen
 *     documentos, se extraen solo esos y la imagen se guarda con ellos en «X/».
 *
 * Seco por defecto (solo dice qué haría). Pensado para el NAS (los discos están allí: sin red de por medio), pero
 * corre igual en el PC contra una unidad de red.
 *
 *   node scripts/preparar-unidad.js "<ruta>" [--ejecutar] [--solo-comprimidos | --solo-imagenes]
 *
 * En el NAS, como contenedor de un solo uso (no toca el de la app ni su memoria):
 *   sudo docker run --rm -d --name preparar-usb --memory 400m \
 *     -v /volume1/docker/GestorBiblioteca:/app -v /volumeUSB2/usbshare:/discos/usbshare2 -w /app \
 *     <imagen-del-gestor> node scripts/preparar-unidad.js /discos/usbshare2 --ejecutar
 *
 * PROGRESO: se ve en el registro logs/scripts/preparar-unidad-<fecha>.log (con hora en cada línea) y en el ESTADO
 * logs/preparar-unidad-estado.txt (fase, contadores, última actividad), que se reescribe al pasar de fase y al acabar.
 * Desde el PC: \\172.16.0.250\docker\GestorBiblioteca\logs\. Diario de lo hecho: logs/scout/preparar-*.jsonl.
 * Se puede parar y relanzar: lo ya expandido no se repite y las imágenes con ficha al día se saltan.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandirArbol, inspeccionarImagenes, MARCA_PREPARADA } from '../src/utils/preparar-unidad.js';

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const SOLO_COMPRIMIDOS = args.includes('--solo-comprimidos');
const SOLO_IMAGENES = args.includes('--solo-imagenes');
const raiz = args.find((a) => !a.startsWith('--'));

if (!raiz || !(await fs.stat(raiz).catch(() => null))?.isDirectory()) {
  console.log('Uso: node scripts/preparar-unidad.js "<ruta>" [--ejecutar] [--solo-comprimidos | --solo-imagenes]');
  process.exit(1);
}

const sello = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
const diario = path.join(RAIZ_APP, 'logs', 'scout', `preparar-${sello}.jsonl`);
const rutaEstado = path.join(RAIZ_APP, 'logs', 'preparar-unidad-estado.txt');
const inicio = new Date();

/** Estado legible para consultar el progreso desde fuera (se reescribe entero). */
async function estado(fase, extra = {}) {
  const lineas = [
    `PREPARAR UNIDAD · ${raiz}`,
    `modo: ${EJECUTAR ? 'EJECUCIÓN' : 'seco'} · empezó ${inicio.toLocaleString('es')} · ahora ${new Date().toLocaleString('es')}`,
    `fase: ${fase}`,
    ...Object.entries(extra).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`),
    `registro detallado: logs/scripts/preparar-unidad-*.log · diario: ${path.relative(RAIZ_APP, diario)}`,
  ];
  await fs.mkdir(path.dirname(rutaEstado), { recursive: true });
  await fs.writeFile(rutaEstado, lineas.join('\n') + '\n', 'utf8').catch(() => {});
}

console.log(`\n${EJECUTAR ? '⚙️  PREPARACIÓN' : '🔍 SECO de la preparación (no se abre, mueve ni borra nada)'} · «${raiz}»\n`);
let comprimidos = null, imagenes = null;
try {
  if (!SOLO_IMAGENES) {
    await estado('1/2 comprimidos (abrir, comprobar y borrar)');
    comprimidos = await expandirArbol(raiz, { ejecutar: EJECUTAR, diario: EJECUTAR ? diario : null });
    const t = comprimidos.totales;
    console.log(`\n   📦 Comprimidos: expandidos ${t.expandidos} (${t.ficheros} ficheros) · a _INCOMPLETOS ${t.incompletos} · con error ${t.fallidos} · no se abren ${t.dejados}`);
    for (const f of comprimidos.fallidos.slice(0, 30)) console.log(`      ❌ ${path.relative(raiz, path.join(f.dir, f.nombre))} — ${f.motivo}`);
    if (comprimidos.fallidos.length) console.log('      (siguen intactos: en el NAS no hay UnRAR; ábrelos desde el PC con scripts/scout.js --expandir)');
  }
  if (!SOLO_COMPRIMIDOS) {
    await estado('2/2 imágenes de disco (ficha + documentos)', { comprimidos: comprimidos?.totales });
    imagenes = await inspeccionarImagenes(raiz, { ejecutar: EJECUTAR, diario: EJECUTAR ? diario : null });
    console.log(`\n   💿 Imágenes: ${imagenes.imagenes} · ya leídas ${imagenes.ya_leidas} · leídas ahora ${imagenes.leidas} · ilegibles ${imagenes.ilegibles} · con documentos ${imagenes.con_documentos} (${imagenes.documentos} extraídos)`);
  }
  if (EJECUTAR) {
    await fs.writeFile(path.join(raiz, MARCA_PREPARADA), JSON.stringify({ fecha: new Date(), comprimidos: comprimidos?.totales, imagenes, diario: path.relative(RAIZ_APP, diario) }, null, 2), 'utf8');
  }
  await estado('TERMINADO', { comprimidos: comprimidos?.totales, fallidos: comprimidos?.fallidos?.length, imagenes });
  console.log(`\n✅ Terminado en ${((Date.now() - inicio) / 60000).toFixed(0)} min.${EJECUTAR ? ` Diario: ${diario}` : ' (Seco: repite con --ejecutar.)'}`);
  console.log(`   Siguiente: node scripts/scout.js "${raiz}"   (seco de la clasificación)\n`);
} catch (e) {
  await estado(`ERROR: ${e.message}`, { comprimidos: comprimidos?.totales, imagenes });
  console.error(`\n❌ ${e.stack || e.message}`);
  process.exit(1);
}
