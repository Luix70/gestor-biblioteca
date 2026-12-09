/**
 * SCOUT — el «comprador» de la biblioteca (motor en src/utils/scout.js). Explora una carpeta con contenido diverso y la
 * CLASIFICA sin sacar nada de su unidad: todo se ordena en `<ruta>/SCOUT/<categoría>/`:
 *   _EBOOKS, _REVISTAS, _COMICS, _AUDIOLIBROS   biblioteca, en dos bandejas: Inbox/ (claro) y PreProceso/ (a investigar)
 *   _CINE, _DOCUMENTALES, _SERIES, _TRAINING, _MUSICA Y PODCASTS, _SOFTWARE, _PERSONALES
 *   _INDEFINIDOS                                lo que no se puede decidir, con candidatos y probabilidades
 * Cada unidad lleva su `_guia.json` (bloque `scout`: conclusión, confianza, candidatos, indicios, datos).
 *
 * Uso (seco por defecto: solo informa y guarda el guion):
 *   node scripts/scout.js "<ruta a explorar>" [opciones]
 *   node scripts/scout.js "<ruta a explorar>" [opciones] --ejecutar
 *   node scripts/scout.js --deshacer logs/scout/movimientos-<fecha>.jsonl [--ejecutar]
 *   node scripts/scout.js "<ruta>" --expandir [--ejecutar]   FASE PREVIA: abre los comprimidos (RAR por volúmenes, zip,
 *                         7z partido en .001…) cada uno en su carpeta, recursivamente, y BORRA el comprimido tras
 *                         verificar (no se quieren duplicados). No abre cómics, ISO, software ni láminas. Después, el
 *                         SCOUT normal clasifica el árbol ya legible.
 *
 * Opciones:
 *   --max-unidades <N>    tope de unidades a clasificar en una ejecución (sin tope por defecto)
 *   --sin-vision          no leer con visión la carátula de un audio suelto que ni su nombre ni su ID3 identifican
 *                         (por defecto se lee: una llamada por fichero así, con la rotación de proveedores gratis primero)
 *   --ia                  repasa con IA (gratis) las unidades de biblioteca: lo personal → _PERSONALES, lo dudoso → _INDEFINIDOS
 *   --solo-docs | --solo-av   solo una de las dos mitades
 *   --informe <ruta.txt>  dónde escribir el informe completo (por defecto logs/scout/)
 *   --fichero <ruta>      el fichero.db para cotejar nombres «autor + título» (desde el PC: "U:\\Fichero\\fichero.db").
 *                         Con él (y con Mongo, en solo lectura) una carpeta de audio que se llama como un libro conocido
 *                         («Yourcenar.MemoriasDeAdriano») se reconoce como audiolibro. Sin él, solo las reglas.
 *
 * Desde el PC sobre una unidad del NAS (U:, M:…) todo son renombrados dentro del NAS: instantáneo.
 * Antes, conviene el censo (scripts/scout-censo.js) para ver qué situaciones hay.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { progreso } from '../src/utils/progreso-cli.js';
import { abrirGuion } from '../src/utils/guion-seco.js';
import { huella, moverArbol, destinoLibre } from '../src/utils/mover-arbol.js';
import { escanear, carpetasDeRaiz, decidir, recuperarRestos, aplicarAccion, desenvolverUnidad, sigueComoEnSeco, destinoDe, CATEGORIAS, BANDEJAS, DE_BIBLIOTECA, CARPETA_SCOUT } from '../src/utils/scout.js';
import { conTexto, extraerJSON } from '../src/utils/vision.js';
import { buscarObraConocida } from '../src/utils/obra-conocida.js';
import { buscarEdicionesEnFichero } from '../src/utils/buscador-local.js';
import { conectarDB } from '../src/database.js';
import { resolverIssnCabecera } from '../src/utils/afinar-guias.js';
import { disponible as imdbDisponible, rutaImdb } from '../src/utils/buscador-imdb.js';

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opcion = (nombre, porDefecto = null) => { const i = args.indexOf(nombre); return i >= 0 && args[i + 1] ? args[i + 1] : porDefecto; };
const bandera = (nombre) => args.includes(nombre);
const conValor = new Set(['--max-unidades', '--informe', '--deshacer', '--fichero', '--lote', '--solo', '--tomar', '--excluir']);
const posicionales = args.filter((a, i) => !a.startsWith('--') && !conValor.has(args[i - 1]));

const EJECUTAR = bandera('--ejecutar');
const CON_IA = bandera('--ia');
const MAX_UNIDADES = Number(opcion('--max-unidades', 0)) || Infinity;
const DOCS = !bandera('--solo-av');
const AV = !bandera('--solo-docs');
const GB = (b) => `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
const sello = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', 'h');

if (opcion('--deshacer')) { await deshacer(opcion('--deshacer')); process.exit(0); }
if (bandera('--expandir')) { await expandirTodo(posicionales[0] ? path.resolve(posicionales[0]) : null); process.exit(0); }

const RAIZ = posicionales[0] ? path.resolve(posicionales[0]) : null;
if (!RAIZ || !(await fs.stat(RAIZ).catch(() => null))?.isDirectory()) {
  console.log('Uso: node scripts/scout.js "<ruta a explorar>" [--ejecutar] [--max-unidades N] [--ia] [--solo-docs|--solo-av]');
  console.log('     node scripts/scout.js --deshacer <movimientos.jsonl> [--ejecutar]');
  process.exit(1);
}

// ── LOTES (usuario, 7-dic: «¿podemos ir por lotes y verificando?») ──────────────────────────────────────────
// «--lote 1-200» = las carpetas de la raíz de la 1 a la 200 en orden alfabético (la lista, con --listar-raiz).
// Cada lote tiene su guion, su informe y su diario: se revisa, se ejecuta y se verifica antes del siguiente. Los
// ficheros sueltos de la raíz van en su propio lote: «--lote sueltos».
const LOTE = opcion('--lote');
let filtroRaiz = null;
let sueltosRaiz = true;
let etiquetaLote = '';
if (LOTE || bandera('--listar-raiz')) {
  const todas = await carpetasDeRaiz(RAIZ);
  if (bandera('--listar-raiz')) {
    todas.forEach((n, i) => console.log(`${String(i + 1).padStart(5)}  ${n}`));
    console.log(`\n${todas.length} carpeta(s) en la raíz. Lotes: --lote 1-200, --lote 201-400… (y --lote sueltos)`);
    process.exit(0);
  }
  if (LOTE === 'sueltos') {
    filtroRaiz = () => false;
    etiquetaLote = 'ficheros sueltos de la raíz';
  } else {
    const m = String(LOTE).match(/^(\d+)-(\d+)$/);
    if (!m) { console.log('--lote espera «desde-hasta» (p. ej. 1-200) o «sueltos»'); process.exit(1); }
    const desde = Number(m[1]);
    const hasta = Math.min(Number(m[2]), todas.length);
    const elegidas = new Set(todas.slice(desde - 1, hasta));
    filtroRaiz = (nombre) => elegidas.has(nombre);
    sueltosRaiz = false;
    etiquetaLote = `carpetas ${desde}–${hasta} de ${todas.length} («${todas[desde - 1]}» … «${todas[hasta - 1]}»)`;
  }
}

console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 SECO (no se mueve nada; --ejecutar para aplicar)'} · SCOUT en «${RAIZ}»`);
if (etiquetaLote) console.log(`   📦 Lote: ${etiquetaLote}`);
console.log(`   Clasifica dentro de ${path.join(RAIZ, CARPETA_SCOUT)}${CON_IA ? ' · con repaso de IA' : ''}${Number.isFinite(MAX_UNIDADES) ? ` · tope ${MAX_UNIDADES} unidades` : ''}\n`);

// ── 0. Restos de una ejecución cortada ───────────────────────────────────────────────────────────────────────
if (EJECUTAR) for (const r of await recuperarRestos(RAIZ)) console.log(`   ↩️  Recolocado de una ejecución cortada: ${r}`);

// ── 1-2. Recorrer y decidir (o reutilizar el guion del seco) ─────────────────────────────────────────────────
const guion = abrirGuion('scout', { parametros: { raiz: RAIZ, lote: LOTE || null, maxUnidades: Number.isFinite(MAX_UNIDADES) ? MAX_UNIDADES : null, ia: CON_IA, docs: DOCS, av: AV, version: 2 }, maxEdadHoras: 48 });
const plan = EJECUTAR ? await guion.leer() : null;
let acciones = plan?.acciones || null;

if (!acciones) {
  let carpetas = 0;
  const p1 = progreso(0, 'Recorriendo carpetas');
  const arbol = await escanear(RAIZ, { alPasar: (rel) => { carpetas++; p1.paso(rel); }, filtroRaiz, sueltosRaiz });
  console.log(`   📂 ${carpetas} carpeta(s) recorridas en ${p1.fin()} · ${arbol.tot.ficheros} fichero(s), ${GB(arbol.tot.bytes)}`);
  console.log(`      documentos ${arbol.tot.doc} · comprimidos con documentos ${arbol.tot.compDoc} · audiolibros ${arbol.tot.audiolibro} · vídeos ${arbol.tot.video} · audio ${arbol.tot.audio} · software ${arbol.tot.software}\n`);

  acciones = await decidir(arbol, { docs: DOCS, av: AV, vision: !bandera('--sin-vision'), progreso, ...(await prepararCotejo()) });
  if (CON_IA) await repasarConIA(acciones);

  let unidades = 0;
  for (const a of acciones) {
    if (a.tipo !== 'clasificar') continue;
    if (++unidades > MAX_UNIDADES) a.pendiente = true;
  }
  // Huella de cada carpeta que se moverá entera: el --ejecutar comprueba que no ha cambiado desde el seco.
  const aMover = acciones.filter((a) => a.tipo === 'clasificar' && !a.pendiente && !a.ficheros);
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
// Los DUPLICADOS van al final: borrarlos exige leer las dos copias enteras (SHA-256) y por SMB eso es ~1 min por
// carpeta; delante del resto (renombrados de segundos) la ETA salía de 250 h y parecía que no avanzaba (7-dic, M:).
let aplicables = acciones.filter((a) => a.tipo === 'clasificar' && !a.pendiente)
  .sort((x, y) => (x.cat.tipo === 'duplicado') - (y.cat.tipo === 'duplicado'));
// TANDAS (usuario, 7-dic: «ir por lotes y verificando… las de contenido más fácilmente identificable primero»): un
// solo seco y varias ejecuciones parciales sobre su guion. `--solo revista,musica` = solo esas clases; `--tomar N` =
// las N de MAYOR certeza (IMDb primero, luego por confianza). Lo ya aplicado en una tanda anterior (su origen ya no
// está) se salta en silencio, y el guion no se gasta hasta que no queda nada.
const SOLO = opcion('--solo') ? new Set(opcion('--solo').split(',').map((x) => x.trim())) : null;
const TOMAR = Number(opcion('--tomar', 0)) || 0;
const existe = async (p) => !!(await fs.stat(p).catch(() => null));
const yaAplicada = async (a) => (a.ficheros ? !(await Promise.all(a.ficheros.map((f) => existe(path.join(a.abs, f))))).some(Boolean) : !(await existe(a.abs)));
const vivas = [];
for (const a of aplicables) if (!(await yaAplicada(a))) vivas.push(a);
const yaHechas = aplicables.length - vivas.length;
aplicables = vivas;
if (SOLO) aplicables = aplicables.filter((a) => SOLO.has(a.cat.tipo));
// `--excluir "A|B"`: unidades del seco que NO se aplican (revisadas y mal detectadas: se quedan para un seco
// posterior, ya corregido). Casa por trozo de la ruta relativa o del nombre de un fichero suelto.
const EXCLUIR = opcion('--excluir') ? opcion('--excluir').split('|').map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
if (EXCLUIR.length) {
  const antes = aplicables.length;
  // Casa con la ruta de la unidad o con el nombre de alguno de sus ficheros (los sueltos de la raíz tienen rel vacío).
  const textoDe = (a) => [a.rel || '', ...(a.ficheros || [])].join('|').toLowerCase();
  aplicables = aplicables.filter((a) => !EXCLUIR.some((x) => textoDe(a).includes(x)));
  console.log(`   🚫 Excluidas a mano: ${antes - aplicables.length}`);
}
if (TOMAR) {
  const fuerza = (a) => (a.cat.datos?.imdb ? 2 : 0) + (a.cat.confianza || 0);
  aplicables = aplicables.sort((x, y) => fuerza(y) - fuerza(x)).slice(0, TOMAR);
}
const quedanTrasEsta = vivas.length - aplicables.length;
if (SOLO || TOMAR || yaHechas) console.log(`   🧺 Tanda: ${aplicables.length} unidad(es)${SOLO ? ` de ${[...SOLO].join(', ')}` : ''}${TOMAR ? ` (las de más certeza)` : ''} · ya aplicadas antes: ${yaHechas} · quedarán ${quedanTrasEsta}`);
const p3 = progreso(aplicables.length, 'Clasificando');
let hechas = 0, saltadas = 0, fallidas = 0;
// Lo movido en ESTA tanda (origen → destino): una copia idéntica cuyo original ya se ha movido se compara con el
// original en su sitio nuevo (lote 26-75, 7-dic: «Back To Basics. woodWorking» falló con ENOENT y se quedó).
const movidas = new Map();
for (const a of aplicables) {
  p3.paso(a.rel || path.basename(a.abs));
  try {
    if (!(await sigueComoEnSeco(a))) { saltadas++; p3.nota(`   ⏭  ha cambiado desde el seco, no se toca: ${a.rel}`); continue; }
    const { destino, original_en, comprimido_borrado, juntados, borrado, notas_descartadas } = await aplicarAccion(a, { raiz: RAIZ, movidas });
    if (destino && !a.ficheros) movidas.set(a.abs, destino);
    hechas++;
    await fs.appendFile(diario, JSON.stringify({ fecha: new Date(), categoria: a.cat.tipo, bandeja: a.cat.via, origen: a.abs, ficheros: a.ficheros, destino, original_en, comprimido_borrado, juntados, borrado, notas_descartadas }) + '\n');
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
// ENVOLTORIOS de lo que se QUEDA («M:\Female.Orgasm.Blueprint.part01\Female.Orgasm.Blueprint» → «M:\Female.Orgasm.Blueprint»;
// usuario, 9-dic): la carpeta de dentro sube al sitio del envoltorio y los envoltorios vacíos se retiran. Va al diario
// como un movimiento más (`desenvuelta`), así que --deshacer la devuelve a su sitio.
const aDesenvolver = acciones.filter((a) => a.tipo === 'dejar' && a.desenvolver
  && !EXCLUIR.some((x) => (a.rel || '').toLowerCase().includes(x)));
if (aDesenvolver.length) {
  const p4 = progreso(aDesenvolver.length, 'Quitando envoltorios de lo que se queda');
  let desenvueltas = 0;
  for (const a of aDesenvolver) {
    p4.paso(a.rel || path.basename(a.abs));
    try {
      const r = await desenvolverUnidad(a, { raiz: RAIZ });
      if (!r) continue;   // ya hecho en una tanda anterior, o cambió desde el seco
      desenvueltas++;
      await fs.appendFile(diario, JSON.stringify({ fecha: new Date(), categoria: 'desenvuelta', origen: a.abs, destino: r.destino,
        desenvuelta: true, envoltorios_retirados: r.envoltorios_retirados }) + '\n');
    } catch (e) {
      p4.nota(`   ❌ ${a.rel}: ${e.code || e.message}`);
    }
  }
  p4.fin();
  console.log(`   📦 ${desenvueltas} unidad(es) que se quedan, sacadas de sus envoltorios`);
}
// Con tandas pendientes el guion sigue vivo para la siguiente (hasta su caducidad de 48 h).
if (quedanTrasEsta > 0) console.log(`   📜 El guion sigue vivo: quedan ${quedanTrasEsta} unidad(es) para próximas tandas.`);
else await guion.archivar();
console.log(`\n✅ ${hechas} clasificada(s) · ${saltadas} saltada(s) por cambios · ${fallidas} con error · ${dur}`);
console.log(`   Diario (para deshacer): ${diario}`);
console.log(`   node scripts/scout.js --deshacer "${diario}" --ejecutar`);
const pendientes = acciones.filter((a) => a.pendiente).length;
if (pendientes) console.log(`   Quedan ${pendientes} unidad(es) para la próxima ejecución (tope de ${MAX_UNIDADES}).`);
process.exit(0);

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

/**
 * Repaso con IA (solo proveedores gratis): por cada unidad de BIBLIOTECA, ¿es de verdad material de biblioteca?
 * Lo personal pasa a _PERSONALES; lo ajeno o dudoso a _INDEFINIDOS (con el motivo). 40 unidades por llamada.
 */
async function repasarConIA(lista) {
  const candidatas = lista.filter((a) => a.tipo === 'clasificar' && DE_BIBLIOTECA.has(a.cat.tipo));
  const LOTE = 40;
  const p = progreso(candidatas.length, 'Repaso con IA');
  for (let i = 0; i < candidatas.length; i += LOTE) {
    const lote = candidatas.slice(i, i + LOTE);
    const prompt = `Eres bibliotecario. Para cada carpeta (ruta y algunos de sus ficheros), di si su contenido es MATERIAL DE BIBLIOTECA
(libros, revistas, cómics, artículos o papers, manuales publicados, partituras, apuntes de curso, audiolibros) o NO
(documentos personales o administrativos, documentación de trabajo, ficheros de un programa o juego, otra cosa).
Responde SOLO JSON: {"r":[{"i":<número>,"v":"biblioteca"|"personal"|"otro"|"dudoso","motivo":"<breve>"}]}

${lote.map((a, k) => `${k}. ${a.rel || '(raíz)'}\n   ${(a.muestra || a.ficheros || []).slice(0, 10).map((m) => path.basename(m)).join(' | ')}`).join('\n')}`;
    try {
      const r = extraerJSON(await conTexto({ prompt, json: true, soloGratis: true, sinRazonar: true }));
      for (const x of r?.r || []) {
        const a = lote[x.i];
        if (!a || x.v === 'biblioteca') continue;
        const motivo = `IA: ${x.v}${x.motivo ? ` (${x.motivo})` : ''}`;
        a.cat = {
          ...a.cat,
          tipo: x.v === 'personal' ? 'personal' : 'indefinido',
          via: null,
          indicios: [...(a.cat.indicios || []), motivo],
          conclusion: x.v === 'personal' ? 'documentos personales (IA)' : `${a.cat.conclusion} — ${motivo}`,
        };
      }
    } catch (e) {
      p.nota(`   ⚠️  Repaso con IA no disponible (${e.message}): esas unidades siguen su camino por las reglas.`);
    }
    p.paso('', lote.length);
  }
  p.fin();
}

/**
 * El cotejo «¿es este nombre un libro conocido?» (utils/obra-conocida.js): Fichero local y, si conecta, la biblioteca
 * (solo lectura). Sin ninguno de los dos, null: las carpetas de audio se deciden solo por sus reglas.
 */
async function prepararCotejo() {
  if (opcion('--fichero')) process.env.PATH_FICHERO = path.resolve(opcion('--fichero'));
  const hayFichero = (await buscarEdicionesEnFichero('prueba', 'prueba', { limite: 1 })) !== null;
  let db = null;
  try { db = await conectarDB(); } catch { db = null; }
  console.log(`   📚 Cotejo de obras conocidas: Fichero ${hayFichero ? 'sí' : 'NO (usa --fichero)'} · biblioteca ${db ? 'sí' : 'no'}`);
  // Sin imdb.db el cine sale sin título oficial, tipo de IMDb ni idioma original: que se VEA (7-dic, M: salió entero así).
  console.log(`   🎬 IMDb local: ${imdbDisponible() ? `sí (${rutaImdb()})` : `NO — no está ${rutaImdb()} (scripts/etl-imdb.js o PATH_IMDB)`}`);
  // Sin IMDb ningún vídeo llega a la certeza que pide _CINE/_DOCUMENTALES/_SERIES: se para, salvo que se pida a
  // sabiendas (--sin-imdb), para no repetir un seco entero inútil (7-dic).
  if (!imdbDisponible() && !bandera('--sin-imdb')) {
    console.error('\n❌ Sin imdb.db no se puede certificar el cine. Constrúyela (scripts/etl-imdb.js), indica PATH_IMDB, o repite con --sin-imdb.');
    process.exit(1);
  }
  // Obra conocida (audiolibros), obras en tomos ya catalogadas y la cabecera+ISSN de una tirada de revista: todo
  // solo LECTURA (Fichero, Mongo, Wikidata).
  return {
    obraConocida: hayFichero || db ? (nombre) => buscarObraConocida(nombre, { db }) : null,
    db,
    resolverIssn: (cabecera) => resolverIssnCabecera(cabecera),
  };
}

/** Clave de resumen: «_EBOOKS/Inbox», «_CINE», «dejar»… */
function claveDe(a) { return a.tipo === 'dejar' ? (a.estado === 'contenedor' ? '🔁 CONTENEDORES (SCOUT aparte)' : a.estado === 'sin-certeza' ? '✋ SIN CERTEZA (se quedan)' : '✋ se dejan')
  : `${CATEGORIAS[a.cat.tipo]}${a.cat.via ? `/${BANDEJAS[a.cat.via]}` : ''}${a.pendiente ? ' (pendiente)' : ''}` }

function resumenDe(lista) {
  const r = {};
  for (const a of lista) {
    const k = claveDe(a);
    r[k] = r[k] || { n: 0, bytes: 0 };
    r[k].n++; r[k].bytes += a.bytes || 0;
  }
  return r;
}

function textoInforme(lista) {
  const r = resumenDe(lista);
  const lineas = ['── RESUMEN ' + '─'.repeat(60)];
  for (const [k, v] of Object.entries(r).sort((a, b) => a[0].localeCompare(b[0]))) lineas.push(`   ${k.padEnd(40)} ${String(v.n).padStart(6)}   ${GB(v.bytes)}`);
  lineas.push('', '── DETALLE ' + '─'.repeat(60));
  const grupos = new Map();
  for (const a of lista) { const k = claveDe(a); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(a); }
  for (const [k, grupo] of [...grupos.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    lineas.push('', `## ${k} (${grupo.length})`);
    for (const a of grupo) {
      const origen = `${a.rel || '(raíz)'}${a.ficheros ? ` [${a.ficheros.slice(0, 3).join(', ')}${a.ficheros.length > 3 ? '…' : ''}]` : ''}`;
      lineas.push(origen);
      if (a.tipo === 'dejar') {
        lineas.push(`      ${a.motivo}${a.bytes ? ` · ${GB(a.bytes)}` : ''}`);
        if (a.desenvolver) lineas.push(`      ↥ sin envoltorio: queda en ${path.relative(RAIZ, a.desenvolver.destino)}`);
        // Lo que se queda por falta de certeza enseña lo que SE PROPONÍA, para decidir a mano.
        if (a.cat) lineas.push(`      propuesta: ${a.cat.conclusion} · ${a.cat.candidatos.slice(0, 3).map((x) => `${x.tipo} ${Math.round(x.prob * 100)} %`).join(', ')}`);
        if (a.cat?.indicios?.length) lineas.push(`      indicios: ${a.cat.indicios.slice(0, 5).join(' · ')}`);
        continue;
      }
      const c = a.cat;
      // Lo que se BORRA (copia idéntica, fichero suelto descartable) no tiene destino.
      const destino = a.descartar ? '✖ se borra' : a.duplicadoDe ? `✖ se borra (copia idéntica de ${path.relative(RAIZ, a.duplicadoDe) || '(raíz)'})` : path.relative(RAIZ, destinoDe(a, RAIZ));
      lineas.push(`      → ${destino}${a.bytes ? ` · ${GB(a.bytes)}` : ''}`);
      lineas.push(`      ${c.conclusion} · confianza ${Math.round(c.confianza * 100)} % · ${c.candidatos.slice(0, 3).map((x) => `${x.tipo} ${Math.round(x.prob * 100)} %`).join(', ')}`);
      if (c.indicios?.length) lineas.push(`      indicios: ${c.indicios.slice(0, 6).join(' · ')}`);
    }
  }
  return lineas.join('\n') + '\n';
}

/**
 * Deshace una ejecución a partir de su diario: cada destino vuelve a su origen (la carpeta, o los ficheros a su
 * carpeta). Seco por defecto. Si el origen ya está ocupado, se deja con otro nombre libre al lado (nunca se pisa).
 */
/**
 * FASE PREVIA «--expandir» (usuario, 5-dic): lo que no se puede saber sin abrirlo se abre. Cada comprimido en su
 * carpeta, recursivamente (lo que sale de uno se mira en la vuelta siguiente), y el comprimido se BORRA tras verificar.
 * Los multiparte incompletos y los que el extractor da por cortados van a SCOUT/_INCOMPLETOS/<nombre>/. En seco solo
 * informa de la primera vuelta (lo anidado no se ve sin abrir).
 */
async function expandirTodo(raiz) {
  if (!raiz || !(await fs.stat(raiz).catch(() => null))?.isDirectory()) {
    console.log('Uso: node scripts/scout.js "<ruta>" --expandir [--ejecutar]');
    process.exit(1);
  }
  // El mismo motor que la avanzadilla del NAS (scripts/preparar-unidad.js), solo la parte de los comprimidos.
  const { expandirArbol } = await import('../src/utils/preparar-unidad.js');
  console.log(`\n${EJECUTAR ? '⚙️  EXPANSIÓN' : '🔍 SECO de la expansión (no se abre ni se borra nada)'} · «${raiz}»\n`);
  const diario = path.join(RAIZ_APP, 'logs', 'scout', `expansiones-${sello.replace(/[: ]/g, '-')}.jsonl`);
  const { totales } = await expandirArbol(raiz, { ejecutar: EJECUTAR, diario: EJECUTAR ? diario : null });
  console.log(`\n✅ Expandidos ${totales.expandidos} (${totales.ficheros} ficheros) · mixtos ${totales.documentos} (${totales.docs_extraidos} documentos sacados) · a _INCOMPLETOS ${totales.incompletos} · con error ${totales.fallidos} · se quedan cerrados ${totales.dejados}`);
  if (EJECUTAR) console.log(`   Diario: ${diario}\n   Ahora: node scripts/scout.js "${raiz}"   (seco de la clasificación)`);
}

async function deshacer(rutaDiario) {
  const lineas = (await fs.readFile(rutaDiario, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)).reverse();
  console.log(`\n${EJECUTAR ? '⚙️  DESHACIENDO' : '🔍 SECO del deshacer'} · ${lineas.length} movimiento(s) de ${rutaDiario}\n`);
  const p = progreso(lineas.length, 'Deshaciendo');
  let hechas = 0, faltan = 0, fallidas = 0;
  for (const m of lineas) {
    p.paso(path.basename(m.destino || m.origen || ''));
    // Un fallo suelto (EBUSY: carpeta abierta en el Explorador; ECONNRESET del recurso compartido) no corta el resto:
    // se anota y se sigue; repetir el deshacer recoge lo que quedó (lo ya devuelto sale como «ya no está»). 7-dic.
    try {
    // Una copia idéntica BORRADA (comprobada byte a byte) no se puede devolver: su original sigue donde se dejó.
    if (m.borrado) {
      p.nota(m.borrado.duplicado_de ? `   ℹ️  copia idéntica borrada, no se deshace: ${m.origen} (= ${m.borrado.duplicado_de})`
        : `   ℹ️  descartable borrado, no se deshace: ${path.join(m.origen, (m.borrado.ficheros || [])[0] || '')} (${m.borrado.descartable})`);
      continue;
    }
    if (!m.destino || !(await fs.stat(m.destino).catch(() => null))) { faltan++; p.nota(`   ⚠️  ya no está: ${m.destino}`); continue; }
    if (!EJECUTAR) { hechas++; continue; }
    // Una unidad EXPANDIDA de un comprimido: lo expandido sobra (está en el comprimido) y el original vuelve a su sitio.
    if (m.original_en) {
      if (!(await fs.stat(m.original_en).catch(() => null))) { faltan++; p.nota(`   ⚠️  no está el original: ${m.original_en}`); continue; }
      await fs.mkdir(path.dirname(m.origen), { recursive: true });
      await moverArbol(m.original_en, await destinoLibre(m.origen));
      await fs.rm(m.destino, { recursive: true, force: true });
      hechas++;
      continue;
    }
    // Una unidad expandida cuyo comprimido se BORRÓ (solo tenía la anualidad y relleno): lo expandido es ya lo único que
    // hay, así que NO se borra; la guía de SCOUT sí se retira.
    if (m.comprimido_borrado) {
      await fs.rm(path.join(m.destino, '_guia.json'), { force: true }).catch(() => {});
      p.nota(`   ℹ️  «${m.comprimido_borrado}» se borró al expandirlo: lo expandido se queda en ${m.destino}`);
      hechas++;
      continue;
    }
    // Una PARTE que se juntó en la carpeta de otra (misma obra en dos carpetas): vuelve solo lo suyo, con su nombre
    // de origen, a su carpeta de origen; la carpeta común se queda para la otra parte (que, al deshacerse después —
    // el diario se recorre al revés —, se la lleva entera).
    if (m.juntados) {
      await fs.mkdir(m.origen, { recursive: true });
      for (const { de, en } of m.juntados) {
        const desde = path.join(m.destino, en);
        if (await fs.stat(desde).catch(() => null)) await moverArbol(desde, await destinoLibre(path.join(m.origen, de)));
      }
      hechas++;
      continue;
    }
    // Una unidad DESENVUELTA vuelve a meterse en su envoltorio. Por un nombre provisional: el envoltorio puede
    // llamarse como ella («B/B» → «B»), y moverla directamente sería meterla dentro de sí misma. Su guía (si tiene)
    // no es de SCOUT: se queda.
    if (m.desenvuelta) {
      const provisional = await destinoLibre(path.join(path.dirname(m.destino), `.scout-envolver-${path.basename(m.destino)}`));
      await moverArbol(m.destino, provisional);
      await fs.mkdir(path.dirname(m.origen), { recursive: true });
      await moverArbol(provisional, await destinoLibre(m.origen));
      hechas++;
      continue;
    }
    // La guía de SCOUT no vuelve: era suya.
    await fs.rm(path.join(m.destino, '_guia.json'), { force: true }).catch(() => {});
    if (m.ficheros) {
      await fs.mkdir(m.origen, { recursive: true });
      for (const f of m.ficheros) {
        const desde = path.join(m.destino, f);
        if (await fs.stat(desde).catch(() => null)) await moverArbol(desde, await destinoLibre(path.join(m.origen, f)));
      }
      await fs.rmdir(m.destino).catch(() => {});
    } else {
      await fs.mkdir(path.dirname(m.origen), { recursive: true });
      await moverArbol(m.destino, await destinoLibre(m.origen));
    }
    hechas++;
    } catch (e) {
      fallidas++;
      p.nota(`   ❌ ${m.destino}: ${e.code || e.message} (repite el deshacer para recogerlo)`);
    }
  }
  console.log(`\n${EJECUTAR ? '✅ Devueltos' : 'Se devolverían'}: ${hechas} · ya no estaban: ${faltan} · con error: ${fallidas} · ${p.fin()}`);
  if (!EJECUTAR) console.log('(Seco: repite con --ejecutar para deshacer de verdad.)');
}
