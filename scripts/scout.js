/**
 * SCOUT — explora una unidad o carpeta y reparte lo que encuentra (motor en src/utils/scout.js):
 *   · documentos de biblioteca → al Inbox (un libro, una obra en tomos, un audiolibro) o a PreProceso (lo complejo);
 *   · cine, documentales, tutoriales, series y música → se quedan en la MISMA unidad, en `_CINE`, `_DOCUMENTALES`,
 *     `_TUTORIALES`, `_SERIES` y `_MUSICA` de su raíz, cada cosa en su carpeta con un `_guia.json` que dice qué es;
 *   · lo demás (software, documentos personales, audio dudoso) → se deja donde está y sale en el informe.
 *
 * Uso (seco por defecto: solo informa y guarda el guion):
 *   node scripts/scout.js "<ruta a explorar>" [opciones]
 *   node scripts/scout.js "<ruta a explorar>" [opciones] --ejecutar
 *
 * Opciones:
 *   --inbox <ruta>        Inbox de destino        (por defecto PATH_INBOX del .env)
 *   --preproceso <ruta>   PreProceso de destino   (por defecto PATH_PREPROCESO)
 *   --max-gb <N>          tope de GB que se mandan a la biblioteca en una ejecución (50). Lo que no quepa queda
 *                         para la siguiente: así no se atasca la ingesta. Lo audiovisual no cuenta (no sale de la unidad).
 *   --max-unidades <N>    tope de unidades a la biblioteca por ejecución (200)
 *   --ia                  repasa con IA (gratis) las unidades de documentos: aparta lo personal/ajeno a una biblioteca
 *   --solo-docs | --solo-av   solo una de las dos mitades
 *   --informe <ruta.txt>  dónde escribir el informe completo (por defecto logs/scout/)
 *
 * EN EL PC es lo más rápido: si la carpeta explorada y el Inbox están en la misma unidad compartida (p. ej. U:),
 * mover es un renombrado instantáneo en el NAS (no copia nada ni pasa por la papelera de DSM):
 *   node scripts/scout.js "U:\_SIN CLASIFICAR" --inbox "U:\Inbox" --preproceso "U:\PreProceso"
 * EN EL NAS hace falta que el contenedor vea la carpeta a explorar (un volumen montado).
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { progreso } from '../src/utils/progreso-cli.js';
import { abrirGuion } from '../src/utils/guion-seco.js';
import { huella } from '../src/utils/mover-arbol.js';
import { escanear, decidir, recuperarRestos, aplicarAccion, publicarDrop, sigueComoEnSeco, CARPETAS_AV } from '../src/utils/scout.js';
import { conTexto, extraerJSON } from '../src/utils/vision.js';

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opcion = (nombre, porDefecto = null) => { const i = args.indexOf(nombre); return i >= 0 && args[i + 1] ? args[i + 1] : porDefecto; };
const bandera = (nombre) => args.includes(nombre);
const conValor = new Set(['--inbox', '--preproceso', '--max-gb', '--max-unidades', '--informe']);
const posicionales = args.filter((a, i) => !a.startsWith('--') && !conValor.has(args[i - 1]));

const EJECUTAR = bandera('--ejecutar');
const CON_IA = bandera('--ia');
const RAIZ = posicionales[0] ? path.resolve(posicionales[0]) : null;
const resolverApp = (v, def) => path.resolve(RAIZ_APP, v || def);
const INBOX = path.resolve(opcion('--inbox') || resolverApp(process.env.PATH_INBOX, 'Inbox'));
const PREPROCESO = path.resolve(opcion('--preproceso') || resolverApp(process.env.PATH_PREPROCESO, 'PreProceso'));
const MAX_BYTES = (Number(opcion('--max-gb', 50)) || 50) * 1024 ** 3;
const MAX_UNIDADES = Number(opcion('--max-unidades', 200)) || 200;
const DOCS = !bandera('--solo-av');
const AV = !bandera('--solo-docs');

if (!RAIZ) {
  console.log('Uso: node scripts/scout.js "<ruta a explorar>" [--ejecutar] [--inbox R] [--preproceso R] [--max-gb N] [--max-unidades N] [--ia] [--solo-docs|--solo-av]');
  process.exit(1);
}
for (const [etq, dir] of [['explorar', RAIZ], ['Inbox', INBOX], ['PreProceso', PREPROCESO]]) {
  if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) { console.log(`❌ No existe la carpeta de ${etq}: ${dir}`); process.exit(1); }
}
// Nunca explorar dentro de los destinos (ni los destinos dentro de lo explorado más allá de la raíz, que se excluyen por nombre).
const dentro = (a, b) => path.relative(b, a) === '' || !path.relative(b, a).startsWith('..') && !path.isAbsolute(path.relative(b, a));
if (dentro(RAIZ, INBOX) || dentro(RAIZ, PREPROCESO)) { console.log('❌ La carpeta a explorar está dentro del Inbox o de PreProceso.'); process.exit(1); }

const GB = (b) => `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
const sello = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', 'h');
console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 SECO (no se mueve nada; --ejecutar para aplicar)'} · SCOUT en «${RAIZ}»`);
console.log(`   Inbox: ${INBOX}\n   PreProceso: ${PREPROCESO}\n   Tope a la biblioteca: ${GB(MAX_BYTES)} / ${MAX_UNIDADES} unidades${CON_IA ? ' · con repaso de IA' : ''}\n`);

// ── 0. Restos de una ejecución cortada ───────────────────────────────────────────────────────────────────────
if (EJECUTAR) {
  const restos = await recuperarRestos([INBOX, PREPROCESO, ...Object.values(CARPETAS_AV).map((c) => path.join(RAIZ, c))]);
  for (const r of restos) console.log(`   ↩️  Recuperado de una ejecución cortada: ${r}`);
}

// ── 1-2. Recorrer y decidir (o reutilizar el guion del seco) ─────────────────────────────────────────────────
const guion = abrirGuion('scout', { parametros: { raiz: RAIZ, inbox: INBOX, preproceso: PREPROCESO, maxBytes: MAX_BYTES, maxUnidades: MAX_UNIDADES, ia: CON_IA, docs: DOCS, av: AV } });
let plan = EJECUTAR ? await guion.leer() : null;
let acciones = plan?.acciones || null;

if (!acciones) {
  let carpetas = 0;
  const p1 = progreso(0, 'Recorriendo carpetas');
  const arbol = await escanear(RAIZ, { alPasar: (rel) => { carpetas++; p1.paso(rel); } });
  console.log(`   📂 ${carpetas} carpeta(s) recorridas en ${p1.fin()} · ${arbol.tot.ficheros} fichero(s), ${GB(arbol.tot.bytes)}`);
  console.log(`      documentos ${arbol.tot.doc} · comprimidos con documentos ${arbol.tot.compDoc} · audiolibros ${arbol.tot.audiolibro} · vídeos ${arbol.tot.video} · audio ${arbol.tot.audio} · software ${arbol.tot.software}\n`);

  acciones = await decidir(arbol, { docs: DOCS, av: AV });

  // Repaso con IA de las unidades de documentos: ¿es material de biblioteca?
  if (CON_IA) await repasarConIA(acciones);

  // Tope por ejecución (solo lo que sale hacia la biblioteca; el orden es el del recorrido).
  let bytes = 0, unidades = 0;
  for (const a of acciones) {
    if (a.tipo !== 'inbox' && a.tipo !== 'preproceso') continue;
    if (unidades + 1 > MAX_UNIDADES || bytes + (a.bytes || 0) > MAX_BYTES) { a.pendiente = true; continue; }
    unidades++; bytes += a.bytes || 0;
  }
  // Huella de cada carpeta que se moverá entera: el --ejecutar comprueba que no ha cambiado desde el seco.
  const aMover = acciones.filter((a) => !a.pendiente && a.tipo !== 'dejar' && !a.ficheros);
  const p2 = progreso(aMover.length, 'Huella de las unidades');
  for (const a of aMover) { p2.paso(a.rel); a.huella = await huella(a.abs).catch(() => null); }
  p2.fin();
  if (!EJECUTAR) await guion.guardar(acciones, resumenDe(acciones));
}

// ── Informe ──────────────────────────────────────────────────────────────────────────────────────────────────
const informe = textoInforme(acciones);
const rutaInforme = opcion('--informe') || path.join(RAIZ_APP, 'logs', 'scout', `informe-${sello.replace(/[: ]/g, '-')}.txt`);
await fs.mkdir(path.dirname(rutaInforme), { recursive: true });
await fs.writeFile(rutaInforme, informe, 'utf8');
console.log(informe.split('\n── DETALLE')[0]);
console.log(`   📝 Informe completo: ${rutaInforme}`);

if (!EJECUTAR) {
  console.log('\n(Seco: nada movido. Revisa el informe y repite con --ejecutar.)');
  process.exit(0);
}

// ── 3. Ejecutar ──────────────────────────────────────────────────────────────────────────────────────────────
const diario = path.join(RAIZ_APP, 'logs', 'scout', `movimientos-${sello.replace(/[: ]/g, '-')}.jsonl`);
const nombreDrop = `${path.basename(RAIZ) || 'unidad'} · scout ${sello.slice(0, 10)}`;
const preprocesoDrop = path.join(PREPROCESO, `.scout-${nombreDrop}`);
const aplicables = acciones.filter((a) => a.tipo !== 'dejar' && !a.pendiente);
const p3 = progreso(aplicables.length, 'Moviendo');
let hechas = 0, saltadas = 0, fallidas = 0;
for (const a of aplicables) {
  p3.paso(a.rel || path.basename(a.abs));
  try {
    if (!(await sigueComoEnSeco(a))) { saltadas++; p3.nota(`   ⏭  ha cambiado desde el seco, no se toca: ${a.rel}`); continue; }
    const { destino } = await aplicarAccion(a, { raiz: RAIZ, inbox: INBOX, preprocesoDrop });
    hechas++;
    await fs.appendFile(diario, JSON.stringify({ fecha: new Date(), tipo: a.tipo, origen: a.abs, ficheros: a.ficheros, destino, av: a.av?.tipo }) + '\n');
  } catch (e) {
    fallidas++;
    p3.nota(`   ❌ ${a.rel}: ${e.message}`);
  }
}
const dur = p3.fin();
// Las carpetas de origen que se han quedado VACÍAS se retiran, subiendo hasta la raíz explorada. `rmdir` solo borra
// una carpeta literalmente vacía: si queda cualquier cosa (un fichero no movido, un Thumbs.db), se queda.
let retiradas = 0;
for (const a of aplicables) {
  let dir = a.ficheros ? a.abs : path.dirname(a.abs);
  while (dir.length > RAIZ.length && dir.startsWith(RAIZ)) {
    try { await fs.rmdir(dir); retiradas++; } catch { break; }
    dir = path.dirname(dir);
  }
}
if (retiradas) console.log(`   🧹 ${retiradas} carpeta(s) de origen vacías retiradas`);
const drop = await publicarDrop(preprocesoDrop);
await guion.archivar();
console.log(`\n✅ ${hechas} movida(s) · ${saltadas} saltada(s) por cambios · ${fallidas} con error · ${dur}`);
if (drop) console.log(`   PreProceso: ${drop}`);
console.log(`   Diario (para deshacer): ${diario}`);
const pendientes = acciones.filter((a) => a.pendiente).length;
if (pendientes) console.log(`   Quedan ${pendientes} unidad(es) para la próxima ejecución (tope de ${GB(MAX_BYTES)} / ${MAX_UNIDADES}).`);
process.exit(0);

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

/**
 * Repaso con IA (solo proveedores gratis): por cada unidad de documentos, ¿es material de biblioteca (libros,
 * revistas, cómics, artículos, manuales publicados, apuntes) o algo personal / ajeno? Las que no lo sean, o sean
 * dudosas, se DEJAN (nunca se mete en la biblioteca algo que la IA ve personal). 40 unidades por llamada.
 */
async function repasarConIA(lista) {
  const candidatas = lista.filter((a) => a.tipo === 'inbox' || a.tipo === 'preproceso');
  const LOTE = 40;
  const p = progreso(candidatas.length, 'Repaso con IA');
  for (let i = 0; i < candidatas.length; i += LOTE) {
    const lote = candidatas.slice(i, i + LOTE);
    const prompt = `Eres bibliotecario. Para cada carpeta (ruta y algunos de sus ficheros), di si su contenido es MATERIAL DE BIBLIOTECA
(libros, revistas, cómics, artículos o papers, manuales publicados, partituras, apuntes de curso, audiolibros) o NO
(documentos personales o administrativos, documentación de trabajo, ficheros de un programa o juego, otra cosa).
Responde SOLO JSON: {"r":[{"i":<número>,"v":"biblioteca"|"personal"|"otro"|"dudoso","motivo":"<breve>"}]}

${lote.map((a, k) => `${k}. ${a.rel || '(raíz)'}\n   ${(a.muestra || []).slice(0, 10).map((m) => path.basename(m)).join(' | ')}`).join('\n')}`;
    try {
      const r = extraerJSON(await conTexto({ prompt, json: true, soloGratis: true, sinRazonar: true }));
      for (const x of r?.r || []) {
        const a = lote[x.i];
        if (!a || x.v === 'biblioteca') continue;
        a.tipoOriginal = a.tipo;
        a.tipo = 'dejar';
        a.motivo = `IA: ${x.v}${x.motivo ? ` (${x.motivo})` : ''}`;
      }
    } catch (e) {
      p.nota(`   ⚠️  Repaso con IA no disponible (${e.message}): esas unidades siguen su camino por las reglas.`);
    }
    p.paso('', lote.length);
  }
  p.fin();
}

function resumenDe(lista) {
  const r = {};
  for (const a of lista) {
    const k = a.pendiente ? `${a.tipo} (pendiente)` : a.tipo === 'av' ? `av:${a.av?.tipo}` : a.tipo;
    r[k] = r[k] || { n: 0, bytes: 0 };
    r[k].n++; r[k].bytes += a.bytes || 0;
  }
  return r;
}

function textoInforme(lista) {
  const r = resumenDe(lista);
  const etq = {
    inbox: '📥 Al Inbox', preproceso: '🧰 A PreProceso', dejar: '✋ Se dejan',
    'inbox (pendiente)': '⏳ Al Inbox, en otra ejecución', 'preproceso (pendiente)': '⏳ A PreProceso, en otra ejecución',
  };
  for (const [tipo, carpeta] of Object.entries(CARPETAS_AV)) etq[`av:${tipo}`] = `🎬 ${tipo} → ${carpeta}`;
  etq['av:musica'] = '🎵 música → _MUSICA';
  const lineas = ['── RESUMEN ' + '─'.repeat(60)];
  for (const [k, v] of Object.entries(r)) lineas.push(`   ${(etq[k] || k).padEnd(40)} ${String(v.n).padStart(6)}   ${GB(v.bytes)}`);
  lineas.push('', '── DETALLE ' + '─'.repeat(60));
  const orden = ['inbox', 'preproceso', 'av', 'dejar'];
  for (const tipo of orden) {
    const grupo = lista.filter((a) => a.tipo === tipo);
    if (!grupo.length) continue;
    lineas.push('', `## ${tipo.toUpperCase()} (${grupo.length})`);
    for (const a of grupo) {
      const que = a.av ? `${a.av.tipo}: «${a.av.artista ? a.av.artista + ' - ' : ''}${a.av.titulo}»${a.av.anio ? ` (${a.av.anio})` : ''}${a.av.tres_d ? ' 3D' : ''}${a.av.por_confirmar ? ' ¿?' : ''}` : a.motivo;
      lineas.push(`${a.pendiente ? '⏳ ' : ''}${a.rel || '(raíz)'}${a.ficheros ? ` [${a.ficheros.length} fichero(s): ${a.ficheros.slice(0, 3).join(', ')}${a.ficheros.length > 3 ? '…' : ''}]` : ''}`);
      lineas.push(`      ${que}${a.bytes ? ` · ${GB(a.bytes)}` : ''}`);
      if (a.av?.señales?.length) lineas.push(`      señales: ${a.av.señales.join(' · ')}`);
      else if (a.señales?.length) lineas.push(`      señales: ${a.señales.join(' · ')}`);
    }
  }
  return lineas.join('\n') + '\n';
}
