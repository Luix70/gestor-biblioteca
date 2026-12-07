#!/usr/bin/env node
/**
 * PREPARAR UNA UNIDAD para SCOUT — la «avanzadilla» (usuario, 6-dic): abre los comprimidos y deja leídas las imágenes
 * de disco para que SCOUT no tenga que hacerlo. Reglas y detalle en src/utils/preparar-unidad.js:
 *   · zip/rar/7z/tar (multiparte incluidos): MÍNIMA ACCIÓN — se LISTA cada uno y solo se abre lo de biblioteca
 *     (documentos ≥ 40 % de los bytes: carpeta homónima, recursivo, comprobado y BORRADO el comprimido); de un mixto
 *     se sacan solo los documentos y el comprimido se conserva; instaladores, DVD, vídeo, música, código y cómics se
 *     quedan intactos (con su ficha «X.zip.scout.json», que SCOUT reutiliza); incompletos → _INCOMPLETOS/.
 *   · imágenes de disco (.iso .nrg .img .mdf .bin .dmg…) → se CONSERVAN; ficha «X.iso.scout.json» siempre, y si traen
 *     documentos, se extraen solo esos y la imagen se guarda con ellos en «X/».
 *
 * Seco por defecto (solo dice qué haría). Pensado para el NAS (los discos están allí: sin red de por medio), pero
 * corre igual en el PC contra una unidad de red.
 *
 *   node scripts/preparar-unidad.js "<ruta>" [--ejecutar] [--solo-comprimidos | --solo-imagenes | --solo-desarrollados] [--lista <fichero>]
 *
 *   Un comprimido YA DESARROLLADO al lado (todo lo que lista está fuera, mismo nombre y tamaño) se borra siempre: es
 *   una copia redundante («A Secular Age», 7-dic). `--solo-desarrollados` hace SOLO eso (no abre ni decide nada):
 *   sirve para limpiar lo que ya está clasificado en _SCOUT.
 *
 *   El seco ya lista y decide: dice cuántos se abrirían y cuántos GB habría que descomprimir.
 *   REPARTO PC/NAS (usuario, 6-dic: «delegando en el PC o en el NAS según convenga»): lo pesado, en el NAS (disco
 *   local, sin red). Lo que un equipo no pudo listar o abrir queda en logs/scout/pendientes-<pc|nas>-<fecha>.txt
 *   (rutas relativas a la raíz, válidas en los dos) y el OTRO lo trata con --lista <ese fichero>: el PC tiene UnRAR
 *   (RAR modernos); el bsdtar del NAS trae códecs que el tar de Windows no («LZMA codec is unsupported»).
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
import { expandirArbol, inspeccionarImagenes, leerLista, MARCA_PREPARADA } from '../src/utils/preparar-unidad.js';

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const SOLO_COMPRIMIDOS = args.includes('--solo-comprimidos');
const SOLO_DESARROLLADOS = args.includes('--solo-desarrollados');
const SOLO_COMPRIMIDOS_O_DESARROLLADOS = SOLO_COMPRIMIDOS || SOLO_DESARROLLADOS;
const SOLO_IMAGENES = args.includes('--solo-imagenes');
const iLista = args.indexOf('--lista');
const RUTA_LISTA = iLista >= 0 ? args[iLista + 1] : null;
const raiz = args.find((a, i) => !a.startsWith('--') && !(iLista >= 0 && i === iLista + 1));

if (!raiz || !(await fs.stat(raiz).catch(() => null))?.isDirectory()) {
  console.log('Uso: node scripts/preparar-unidad.js "<ruta>" [--ejecutar] [--solo-comprimidos | --solo-imagenes | --solo-desarrollados] [--lista <fichero>]');
  process.exit(1);
}

const sello = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
const diario = path.join(RAIZ_APP, 'logs', 'scout', `preparar-${sello}.jsonl`);
const rutaEstado = path.join(RAIZ_APP, 'logs', 'preparar-unidad-estado.txt');
const EQUIPO = process.platform === 'win32' ? 'pc' : 'nas';
const rutaPendientes = path.join(RAIZ_APP, 'logs', 'scout', `pendientes-${EQUIPO}-${sello}.txt`);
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
    await estado('1/2 comprimidos (listar, decidir; abrir solo lo de biblioteca)');
    const lista = RUTA_LISTA ? await leerLista(RUTA_LISTA) : null;
    if (lista) console.log(`   Solo los ${lista.size} comprimido(s) de ${RUTA_LISTA}\n`);
    // El estado se reescribe como mucho una vez por minuto (antes solo al cambiar de fase: se quedaba congelado horas).
    let ultimoEstado = 0;
    const alAvanzar = ({ fase, totales }) => {
      if (Date.now() - ultimoEstado < 60000) return;
      ultimoEstado = Date.now();
      estado(`1/2 comprimidos · ${fase}`, { comprimidos: totales });
    };
    comprimidos = await expandirArbol(raiz, { ejecutar: EJECUTAR, diario: EJECUTAR ? diario : null, lista, soloDesarrollados: SOLO_DESARROLLADOS, alAvanzar });
    const t = comprimidos.totales;
    console.log(`
   ♻️  Ya desarrollados al lado: ${t.ya_desarrollados} comprimido(s) · ${t.gb_liberados} GB ${EJECUTAR ? 'liberados' : 'se liberarían'}`);
    console.log(`\n   📦 Comprimidos: ${t.listados} listados · ${t.ya_decididos} ya decididos en otra pasada · ${t.sin_listar} sin poder listar · ${t.partidos} partidos`);
    console.log(`      ${EJECUTAR ? 'Abiertos' : 'Se abrirían'}: ${t.abrir} enteros + ${t.documentos} mixtos (solo sus documentos) · ${t.gb_a_descomprimir} GB a descomprimir`);
    if (EJECUTAR) console.log(`      Resultado: ${t.expandidos} expandidos (${t.ficheros} ficheros) · ${t.docs_extraidos} documentos sacados de mixtos · ${t.incompletos} a _INCOMPLETOS · ${t.fallidos} con error`);
    else console.log(`      Incompletos (irían a _INCOMPLETOS): ${t.incompletos}`);
    console.log(`      Se quedan cerrados: ${t.dejados}`);
    for (const [motivo, m] of Object.entries(comprimidos.motivos).sort((a, b) => b[1].bytes - a[1].bytes)) {
      console.log(`         ✋ ${String(m.n).padStart(5)} · ${String((m.bytes / 1024 ** 3).toFixed(1)).padStart(6)} GB · ${motivo}`);
    }
    if (comprimidos.ejemplosAbrir.length) {
      console.log(`\n   Ejemplos de lo que ${EJECUTAR ? 'se abrió' : 'se abriría'}:`);
      for (const e of comprimidos.ejemplosAbrir) console.log(`      ${e}`);
    }
    for (const f of comprimidos.fallidos.slice(0, 30)) console.log(`      ❌ ${f.rel} — ${f.motivo}`);
    if (comprimidos.pendientes.length) {
      // Para el otro equipo: rutas relativas a la raíz (valen en «M:\» y en «/discos/…»).
      const cabecera = [`# Pendientes de ${EQUIPO.toUpperCase()} · ${raiz} · ${new Date().toISOString()}`,
        `# Trátalos desde el ${EQUIPO === 'pc' ? 'NAS' : 'PC'}: node scripts/preparar-unidad.js <raiz> --ejecutar --lista <este fichero>`];
      const lineas = comprimidos.pendientes.flatMap((x) => [`# ${x.motivo}`, x.rel]);
      await fs.mkdir(path.dirname(rutaPendientes), { recursive: true });
      await fs.writeFile(rutaPendientes, [...cabecera, ...lineas].join('\n') + '\n', 'utf8');
      console.log(`\n   ⏭️  ${comprimidos.pendientes.length} pendiente(s) para el ${EQUIPO === 'pc' ? 'NAS' : 'PC'}: ${rutaPendientes}`);
    }
  }
  if (!SOLO_COMPRIMIDOS_O_DESARROLLADOS) {
    await estado('2/2 imágenes de disco (ficha + documentos)', { comprimidos: comprimidos?.totales });
    imagenes = await inspeccionarImagenes(raiz, { ejecutar: EJECUTAR, diario: EJECUTAR ? diario : null });
    console.log(`\n   💿 Imágenes: ${imagenes.imagenes} · ya leídas ${imagenes.ya_leidas} · leídas ahora ${imagenes.leidas} · ilegibles ${imagenes.ilegibles} · con documentos ${imagenes.con_documentos} (${imagenes.documentos} extraídos)`);
  }
  if (EJECUTAR && !SOLO_DESARROLLADOS) {
    await fs.writeFile(path.join(raiz, MARCA_PREPARADA), JSON.stringify({ fecha: new Date(), comprimidos: comprimidos?.totales, imagenes, diario: path.relative(RAIZ_APP, diario) }, null, 2), 'utf8');
  }
  await estado('TERMINADO', { comprimidos: comprimidos?.totales, fallidos: comprimidos?.fallidos?.length, pendientes: comprimidos?.pendientes?.length, imagenes });
  console.log(`\n✅ Terminado en ${((Date.now() - inicio) / 60000).toFixed(0)} min.${EJECUTAR ? ` Diario: ${diario}` : ' (Seco: repite con --ejecutar.)'}`);
  console.log(`   Siguiente: node scripts/scout.js "${raiz}"   (seco de la clasificación)\n`);
} catch (e) {
  await estado(`ERROR: ${e.message}`, { comprimidos: comprimidos?.totales, imagenes });
  console.error(`\n❌ ${e.stack || e.message}`);
  process.exit(1);
}
