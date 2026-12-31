/**
 * SCOUT — EXPANSIÓN PREVIA de comprimidos (usuario, 5-dic): lo que no se puede saber sin abrirlo se abre.
 *
 *   «DVD1_A_Angus77.part1/DVD1_A.part01.rar … part23.rar»: un RAR por volúmenes; dentro, un árbol A/<autor>/<libro>.ZIP.
 *   «We Are Legion (1080p HD).m4v.7z.001 … .003»: un 7z partido.
 *
 * Reglas (del usuario):
 *   · Cada comprimido se expande en SU carpeta, con su nombre (sin «.part01.rar», «.7z.001», «.zip»…): nunca se mezcla
 *     el contenido de dos comprimidos ni con el de la carpeta donde estaba. Si trae una sola carpeta arriba, esa es la
 *     carpeta (con el nombre del comprimido); si trae UN solo fichero, queda suelto en su sitio (no puede mezclarse).
 *   · RECURSIVO: los comprimidos que salen de otro se expanden igual (los .ZIP de cada libro del DVD).
 *   · Verificado (están todas las entradas listadas, ninguna vacía si no lo estaba) el comprimido se BORRA, con todas
 *     sus partes: no se quieren duplicados comprimido/descomprimido. Si algo falla, no se borra nada y se informa.
 *   · No se abren: cómics (.cbz/.cbr/.cb7), imágenes de disco (.iso/.img/.nrg) ni lo que se lista como SOFTWARE
 *     (un instalador se conserva intacto) o como solo IMÁGENES (un cómic sin renombrar: lo resuelve el vigilante).
 *
 * Extractores: zip/7z/tar/rar de un volumen → bsdtar (en Windows, System32\tar.exe). RAR por volúmenes → UnRAR.exe
 * (WinRAR, en el PC) o unar (NAS). 7z/zip PARTIDOS en .001/.002… son un corte del fichero: se juntan las partes en un
 * temporal y se abre con bsdtar.
 */
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { destinoLibre } from './mover-arbol.js';

const execFileCrudo = promisify(execFile);

/**
 * Lanza un extractor con la ENTRADA CERRADA (incidente 6-dic: un .rar cifrado dejó a UnRAR esperando la contraseña
 * por teclado 9 horas y paró toda la preparación de M:). Si algún extractor pregunta algo, recibe fin de entrada y
 * falla en el acto en vez de esperar a nadie. A UnRAR, además, se le pasa «-p-» (no preguntar contraseña).
 */
function execFileP(...args) {
  const promesa = execFileCrudo(...args);
  promesa.child?.stdin?.end();
  return promesa;
}

const TAR_LECTOR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';
const UNRAR_WIN = ['C:\\Program Files\\WinRAR\\UnRAR.exe', 'C:\\Program Files (x86)\\WinRAR\\UnRAR.exe'];

// ── Reconocer comprimidos y sus partes ──────────────────────────────────────────────────────────────────────

/** Nunca se abren: cómics, imágenes de disco. */
const RE_NO_SE_ABRE = /\.(cbz|cbr|cb7|iso|img|nrg|mdf|mds|bin|cue|dmg|udf|cdi|b5i|isz|vcd)$/i;   // cómics e imágenes de disco: nunca se borran
/**
 * ¿Es el PRIMER fichero de un comprimido (el que se abre)? Devuelve { base, tipo, multiparte } o null.
 *   «X.part01.rar»/«X.part1.rar» → base «X», rar multiparte · «X.rar» (con «X.r00» al lado) → rar multiparte
 *   «X.7z.001»/«X.zip.001» → base «X», partido · «X.zip»/«X.7z»/«X.rar»/«X.tar.gz» → base «X»
 * Las demás partes («.part02.rar», «.r00», «.7z.002») NO son primeras.
 */
export function primeraParte(nombre, hermanos = []) {
  if (RE_NO_SE_ABRE.test(nombre)) return null;
  // «X.part01.rar», y también «X Part1.RAR» / «X_part1.rar» (5-dic, DVD1_A/Anon: «Como Recargar Cartuchos De Tinta
  // Part1.RAR … Part3.RAR» se abrían cada uno por su lado y fallaban).
  let m = nombre.match(/^(.*?)([\s._-])part0*(\d+)\.rar$/i);
  if (m) return Number(m[3]) === 1 ? { base: m[1], sep: m[2], tipo: 'rar', multiparte: true } : null;
  m = nombre.match(/^(.*)\.(7z|zip|rar|tar)\.0*(\d{1,3})$/i);
  if (m) return Number(m[3]) === 1 ? { base: m[1], tipo: m[2].toLowerCase(), partido: true, multiparte: true } : null;
  m = nombre.match(/^(.*)\.(zip|7z|rar|tar|tgz|tar\.gz|tar\.bz2|tar\.xz)$/i);
  if (!m) return null;
  const tipo = m[2].toLowerCase();
  // «X.rar» con «X.r00», «X.r01»… al lado: RAR por volúmenes al estilo antiguo.
  const antiguo = tipo === 'rar' && hermanos.some((h) => h.toLowerCase().startsWith(`${m[1].toLowerCase()}.r`) && /\.r\d{2}$/i.test(h));
  return { base: m[1], tipo, multiparte: antiguo };
}

/** Todas las partes de un comprimido (la primera incluida), en orden. */
export function partesDe(nombre, hermanos) {
  const p = primeraParte(nombre, hermanos);
  if (!p || !p.multiparte) return [nombre];
  const b = p.base.toLowerCase();
  if (p.sep !== undefined) {
    // RAR «.partN»: la misma base, el mismo separador y «partN.rar».
    const escapar = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${escapar(p.base)}${escapar(p.sep)}part0*(\\d+)\\.rar$`, 'i');
    return hermanos.filter((h) => re.test(h)).sort((a, c) => Number(a.match(re)[1]) - Number(c.match(re)[1]));
  }
  const casan = hermanos.filter((h) => {
    const x = h.toLowerCase();
    if (!x.startsWith(b + '.')) return false;
    const resto = x.slice(b.length);
    return /^\.part\d+\.rar$/.test(resto) || /^\.(7z|zip|rar|tar)\.\d{1,3}$/.test(resto) || /^\.r\d{2}$/.test(resto) || resto === '.rar';
  });
  const orden = (x) => Number((x.match(/(\d+)(\.rar)?$/i) || [0, x.toLowerCase().endsWith('.rar') ? -1 : 0])[1]);
  return casan.sort((a, c) => orden(a) - orden(c));
}

// ── Listar y extraer ─────────────────────────────────────────────────────────────────────────────────────────

async function unrar() {
  if (process.platform !== 'win32') return null;
  for (const u of UNRAR_WIN) if (await fs.access(u).then(() => true, () => false)) return u;
  return null;
}

/** Junta las partes de un 7z/zip partido en un temporal (son un corte del fichero). */
async function juntarPartes(dir, partes, destino) {
  const out = createWriteStream(destino);
  for (const p of partes) {
    await pipeline(createReadStream(path.join(dir, p)), out, { end: false });
  }
  await new Promise((ok, mal) => out.end((e) => (e ? mal(e) : ok())));
}

/**
 * Entradas (FICHEROS, sin directorios) de un comprimido. Un nombre que es prefijo «<nombre>/» de otro es una carpeta.
 * `archivo` = ruta del fichero que se abre (para un partido, el temporal ya juntado).
 */
async function listarFicheros(archivo, { rarMulti = false } = {}) {
  let lineas = [];
  const u = rarMulti ? await unrar() : null;
  if (u) {
    const { stdout } = await execFileP(u, ['lb', '-p-', archivo], { maxBuffer: 256 << 20, timeout: 600000 });
    lineas = stdout.split(/\r?\n/);
  } else if (rarMulti) {
    const { stdout } = await execFileP('lsar', [archivo], { maxBuffer: 256 << 20, timeout: 600000 });
    lineas = stdout.split(/\r?\n/).slice(1);
  } else {
    const { stdout } = await execFileP(TAR_LECTOR, ['-tf', path.basename(archivo)], { cwd: path.dirname(archivo), maxBuffer: 256 << 20, timeout: 600000 });
    lineas = stdout.split(/\r?\n/);
  }
  const todas = lineas.map((l) => l.trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean);
  const dirs = new Set();
  for (const e of todas) {
    const partes = e.replace(/\/$/, '').split('/');
    for (let i = 1; i < partes.length; i++) dirs.add(partes.slice(0, i).join('/'));
  }
  return todas.filter((e) => !e.endsWith('/') && !dirs.has(e));
}

/**
 * LISTADO CON TAMAÑOS de un comprimido, sin extraer nada (usuario, 6-dic: «¿es necesario abrir todo un comprimido
 * para saber si es software?» — no: su índice lo dice). Cuesta poco: un ZIP o un 7z guardan el índice al final, una
 * ISO al principio, un RAR una cabecera por fichero (en uno por volúmenes se leen las de cada parte).
 *   rar (cualquiera)  → PC: «UnRAR l» · NAS: «lsar -j» (JSON)
 *   el resto          → bsdtar -tv (en Windows, System32\tar.exe)
 * Los PARTIDOS («.7z.001») no se pueden listar sin juntar las partes (el índice del 7z está al final del todo):
 * devuelve null y quien llama decide.
 * @returns {Promise<{ entradas: {ruta:string, bytes:number}[], por:string } | null>}  Lanza si no se puede leer.
 */
export async function listarConTamanos(dir, nombre, hermanos = [nombre]) {
  const p = primeraParte(nombre, hermanos);
  if (!p || p.partido) return null;
  const archivo = path.join(dir, nombre);
  const opciones = { maxBuffer: 256 << 20, timeout: 600000 };
  let entradas = [];
  let por;
  if (p.tipo === 'rar' && (await unrar())) {
    // «UnRAR l»: las columnas salen traducidas («Tamaño», «Nombre»), así que se reconoce la FORMA de la línea:
    // atributos (7 caracteres) · tamaño · fecha AAAA-MM-DD · hora · nombre. Una carpeta lleva «D» en los atributos.
    const { stdout } = await execFileP(await unrar(), ['l', '-p-', archivo], opciones);
    const re = /^\s*(\S{7,})\s+(\d+)\s+\d{4}-\d\d-\d\d\s+\d\d:\d\d\s+(.+?)\s*$/;
    for (const linea of stdout.split(/\r?\n/)) {
      const m = linea.match(re);
      if (m && !m[1].includes('D')) entradas.push({ ruta: m[3], bytes: Number(m[2]) });
    }
    por = 'unrar';
  } else if (p.tipo === 'rar' && process.platform !== 'win32') {
    const { stdout } = await execFileP('lsar', ['-j', archivo], opciones);
    for (const e of JSON.parse(stdout).lsarContents || []) {
      if (!e.XADIsDirectory) entradas.push({ ruta: e.XADFileName, bytes: Number(e.XADFileSize) || 0 });
    }
    por = 'lsar';
  } else {
    // bsdtar -tv: «-rw-r--r--  0 0  0   12345 dic. 06 11:45 ruta/fichero» (el mes, en el idioma del sistema).
    const { stdout } = await execFileP(TAR_LECTOR, ['-tvf', path.basename(archivo)], { ...opciones, cwd: dir });
    const re = /^([-dlbcps])[-rwxsStT]{9}\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+\S+\s(.+)$/;
    for (const linea of stdout.split(/\r?\n/)) {
      const m = linea.match(re);
      if (m && m[1] === '-') entradas.push({ ruta: m[3], bytes: Number(m[2]) });
    }
    por = 'bsdtar';
  }
  // En un RAR por volúmenes, un fichero partido entre dos volúmenes sale en los dos: una vez, con su tamaño mayor.
  const unicas = new Map();
  for (const e of entradas) {
    const clave = e.ruta.replace(/\\/g, '/');
    if (!unicas.has(clave) || unicas.get(clave).bytes < e.bytes) unicas.set(clave, { ruta: clave, bytes: e.bytes });
  }
  return { entradas: [...unicas.values()], por };
}

/**
 * ¿Está YA DESARROLLADO al lado? (usuario, 7-dic: «un audiolibro en el que residía el comprimido junto con su
 * desarrollo… una vez esté descomprimido, se deseche el rar» — «ASecularAge.part1»: 1,2 GB de rar junto a su carpeta).
 * Cierto si CADA entrada del listado está en el disco con el mismo nombre y el mismo tamaño, bajo la carpeta del
 * comprimido o bajo su carpeta homónima (la que deja expandirComprimido). Un solo fichero que falte o difiera → no.
 * @param {{ruta:string, bytes:number}[]} entradas  de listarConTamanos
 * @returns {Promise<string|null>} la carpeta donde está el desarrollo, o null
 */
export async function desarrolloAlLado(dir, base, entradas) {
  if (!entradas?.length) return null;
  const tamano = async (p) => (await fs.stat(p).catch(() => null))?.size ?? -1;
  const casaEn = async (raizDesarrollo, quitar = '') => {
    for (const e of entradas) {
      const rel = quitar ? e.ruta.slice(quitar.length) : e.ruta;
      if ((await tamano(path.join(raizDesarrollo, ...rel.split('/')))) !== e.bytes) return false;
    }
    return true;
  };
  // Tal cual (el comprimido traía su carpeta arriba, o sus ficheros sueltos) o dentro de la carpeta homónima.
  if (await casaEn(dir)) return dir;
  if (await casaEn(path.join(dir, base))) return path.join(dir, base);
  // Una sola carpeta arriba que al expandir tomó el nombre del comprimido.
  const arriba = new Set(entradas.map((e) => e.ruta.split('/')[0]));
  if (arriba.size === 1 && entradas.every((e) => e.ruta.includes('/'))) {
    const top = [...arriba][0] + '/';
    if (await casaEn(path.join(dir, base), top)) return path.join(dir, base);
  }
  return null;
}

/**
 * Extrae SOLO las `rutas` indicadas de un comprimido a `destino` (los documentos de un comprimido mixto). Devuelve
 * cuántas están después en `destino`. El comprimido no se toca.
 */
export async function extraerEntradas(dir, nombre, rutas, destino) {
  const p = primeraParte(nombre, [nombre]);
  await fs.mkdir(destino, { recursive: true });
  const lista = path.join(destino, `.scout-lista-${process.pid}.txt`);
  const largo = { maxBuffer: 64 << 20, timeout: 12 * 3600 * 1000 };
  const archivo = path.join(dir, nombre);
  try {
    if (p?.tipo === 'rar' && (await unrar())) {
      // UnRAR: «@lista» con las rutas tal como las guarda el RAR (con «\» en Windows).
      await fs.writeFile(lista, rutas.map((r) => r.replace(/\//g, '\\')).join('\r\n') + '\r\n', 'utf8');
      await execFileP(await unrar(), ['x', '-p-', '-o-', '-inul', '-y', '-scfl', archivo, `@${lista}`, destino + path.sep], largo);
    } else if (p?.tipo === 'rar' && process.platform !== 'win32') {
      // unar acepta las rutas como argumentos.
      await execFileP('unar', ['-force-overwrite', '-no-directory', '-output-directory', destino, archivo, ...rutas], largo);
    } else {
      await fs.writeFile(lista, rutas.join('\n') + '\n', 'utf8');
      await execFileP(TAR_LECTOR, ['-xf', path.basename(archivo), '-C', destino, '-T', lista], { ...largo, cwd: dir });
    }
  } finally {
    await fs.rm(lista, { force: true });
  }
  let n = 0;
  for (const r of rutas) if (await fs.stat(path.join(destino, ...r.split('/'))).catch(() => null)) n++;
  return n;
}

/** Extrae `archivo` dentro de `dir` (vacío). */
async function extraerEn(archivo, dir, { rarMulti = false } = {}) {
  const largo = { maxBuffer: 64 << 20, timeout: 12 * 3600 * 1000 };
  if (rarMulti) {
    const u = await unrar();
    if (u) { await execFileP(u, ['x', '-p-', '-o-', '-inul', '-y', archivo, dir + path.sep], largo); return; }
    await execFileP('unar', ['-force-overwrite', '-no-directory', '-output-directory', dir, archivo], largo);
    return;
  }
  await execFileP(TAR_LECTOR, ['-xf', path.basename(archivo), '-C', dir], { ...largo, cwd: path.dirname(archivo) });
}

/** Lista recursiva de ficheros bajo `dir` (rutas relativas con «/»). */
async function ficherosBajo(dir, rel = '') {
  const out = [];
  for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await ficherosBajo(dir, r)));
    else out.push(r);
  }
  return out;
}

let contador = 0;

/**
 * Expande UN comprimido de `dir` (su primera parte `nombre`). Devuelve
 *   { ok:true, resultado:<ruta de la carpeta o fichero>, ficheros:N, borradas:[partes] }  o  { ok:false, motivo }.
 * Nada se borra si la verificación no cuadra.
 * `conservarPartes`: no borra las partes; las devuelve en `partes` para que quien llama las lleve a la Papelera (las
 * utilidades del Inbox, encargo 23 de BiblioLud: allí nada se borra, todo va a la Papelera).
 */
export async function expandirComprimido(dir, nombre, hermanos, { conservarPartes = false } = {}) {
  const p = primeraParte(nombre, hermanos);
  if (!p) return { ok: false, motivo: 'no es la primera parte de un comprimido' };
  const partes = partesDe(nombre, hermanos);
  const tmp = path.join(dir, `.scout-x-${process.pid}-${Date.now()}-${++contador}`);
  let juntado = null;
  try {
    await fs.mkdir(tmp, { recursive: true });
    let archivo = path.join(dir, nombre);
    if (p.partido) {
      juntado = path.join(dir, `.scout-j-${process.pid}-${contador}.${p.tipo}`);
      await juntarPartes(dir, partes, juntado);
      archivo = juntado;
    }
    // CUALQUIER rar con UnRAR/unar, no solo los multiparte: el lector de bsdtar no sabe RAR con filtros, PPMd ni muchos
    // RAR5 («Parsing filters is unsupported», «Invalid PPMd sequence», 5-dic).
    const rarMulti = p.tipo === 'rar';
    let listadas = null;
    try { listadas = await listarFicheros(archivo, { rarMulti }); } catch { listadas = null; }
    await extraerEn(archivo, tmp, { rarMulti });
    const salidos = await ficherosBajo(tmp);
    if (!salidos.length) throw new Error('no salió ningún fichero');
    // Verificación: cada fichero listado tiene que estar (por su nombre; en Windows algunos nombres se adaptan, así que
    // se cuenta además el total). Sin listado, al menos el mismo número que se pudo extraer y nada a medias.
    if (listadas?.length) {
      const nombresSalidos = new Set(salidos.map((s) => path.posix.basename(s).toLowerCase()));
      const faltan = listadas.filter((e) => !nombresSalidos.has(path.posix.basename(e).toLowerCase()));
      if (faltan.length && salidos.length < listadas.length) throw new Error(`faltan ${faltan.length} de ${listadas.length} entradas (p. ej. «${faltan[0]}»)`);
    }
    // Colocación: una carpeta arriba → esa carpeta con el nombre del comprimido; un fichero → suelto; varios → carpeta.
    const arriba = await fs.readdir(tmp, { withFileTypes: true });
    let resultado;
    if (arriba.length === 1 && arriba[0].isFile()) {
      resultado = await destinoLibre(path.join(dir, arriba[0].name));
      await fs.rename(path.join(tmp, arriba[0].name), resultado);
    } else if (arriba.length === 1 && arriba[0].isDirectory()) {
      resultado = await destinoLibre(path.join(dir, p.base));
      await fs.rename(path.join(tmp, arriba[0].name), resultado);
    } else {
      resultado = await destinoLibre(path.join(dir, p.base));
      await fs.rename(tmp, resultado);
    }
    // Verificado y colocado: fuera el comprimido, con todas sus partes.
    if (conservarPartes) return { ok: true, resultado, ficheros: salidos.length, borradas: [], partes };
    for (const parte of partes) await fs.rm(path.join(dir, parte), { force: true });
    return { ok: true, resultado, ficheros: salidos.length, borradas: partes };
  } catch (e) {
    return { ok: false, motivo: String(e.stderr || e.message || e).split('\n')[0].slice(0, 200) };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    if (juntado) await fs.rm(juntado, { force: true }).catch(() => {});
  }
}

// ── Incompletos (usuario, 5-dic): a SCOUT/_INCOMPLETOS/<su nombre>/ ─────────────────────────────────────────────

/** Extensiones de una DESCARGA a medias (navegadores, torrent, gestores de descarga). */
export const RE_DESCARGA_INCOMPLETA = /\.(part|crdownload|download|partial|!ut|!qb|!qB|bc!|aria2|opdownload|tmp)$/i;

/**
 * ¿Le faltan partes a un comprimido por volúmenes? Huecos en la numeración, o una parte intermedia más pequeña que
 * la primera (las partes de un corte miden lo mismo salvo la última). Sin la última no se puede saber por la
 * numeración: lo dirá el extractor («falta el volumen siguiente»). Devuelve el motivo o null.
 */
export async function multiparteIncompleto(dir, partes) {
  if (partes.length < 2) {
    // Una sola parte de un multiparte: «X.part01.rar» sin las demás, o «X.7z.001» solo.
    const p = primeraParte(partes[0] || '', partes);
    return p?.multiparte ? 'solo está la primera parte' : null;
  }
  const num = (x) => Number((x.match(/(\d+)(\.rar)?$/i) || [0, 0])[1]);
  const nums = partes.filter((x) => !/\.rar$/i.test(x) || /\.part\d+\.rar$/i.test(x)).map(num).sort((a, b) => a - b);
  for (let i = 1; i < nums.length; i++) if (nums[i] !== nums[i - 1] + 1) return `falta la parte ${nums[i - 1] + 1}`;
  const tam = [];
  for (const p of partes) tam.push((await fs.stat(path.join(dir, p)).catch(() => ({ size: 0 }))).size);
  const intermedias = tam.slice(0, -1);
  if (intermedias.some((t) => t !== intermedias[0])) return 'partes intermedias de tamaño distinto (alguna a medio bajar)';
  return null;
}

/** ¿El error del extractor dice que el comprimido está cortado o le falta un volumen? */
export const RE_ERROR_INCOMPLETO = /volume|volumen|unexpected end|truncated|eof|premature|incomplete|missing|need.*next|corrupt/i;

/**
 * Lleva a `<raiz>/SCOUT/_INCOMPLETOS/<base>/` los ficheros `nombres` de `dir` (todas las partes juntas, en su propia
 * subcarpeta: nunca se mezclan dos incompletos), con una nota del motivo. Devuelve la carpeta.
 */
export async function moverAIncompletos(raiz, dir, nombres, base, motivo) {
  const destino = await destinoLibre(path.join(raiz, '_SCOUT', '_INCOMPLETOS', String(base || nombres[0]).replace(/[<>:"/\\|?*]/g, '_').trim() || 'incompleto'));
  await fs.mkdir(destino, { recursive: true });
  for (const n of nombres) await fs.rename(path.join(dir, n), path.join(destino, n));
  await fs.writeFile(path.join(destino, '_INCOMPLETO.txt'),
    `Incompleto: ${motivo}\nEstaba en: ${dir}\nFicheros: ${nombres.join(', ')}\n(SCOUT, ${new Date().toISOString().slice(0, 10)})\n`, 'utf8');
  return destino;
}

// ── El árbol ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Comprimidos a expandir bajo `raiz` (sin entrar en SCOUT ni en carpetas excluidas): [{ dir, nombre, partes, bytes }].
 * `quedarse(dir, nombre)` → motivo para NO abrirlo (software, solo imágenes…) o null.
 */
export async function buscarComprimidos(raiz, { excluir = () => false, quedarse = async () => null, alPasar = () => {} } = {}) {
  const out = [], dejados = [];
  async function visitar(dir, nivel) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    alPasar(dir);
    const nombres = ents.filter((e) => e.isFile()).map((e) => e.name);
    for (const n of nombres) {
      if (n.startsWith('.scout-')) continue;
      if (!primeraParte(n, nombres)) continue;
      const partes = partesDe(n, nombres);
      let bytes = 0;
      for (const p of partes) bytes += (await fs.stat(path.join(dir, p)).catch(() => ({ size: 0 }))).size;
      const motivo = await quedarse(path.join(dir, n));
      (motivo ? dejados : out).push({ dir, nombre: n, partes, bytes, motivo });
    }
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || excluir(e.name, nivel)) continue;
      await visitar(path.join(dir, e.name), nivel + 1);
    }
  }
  await visitar(path.resolve(raiz), 0);
  return { aExpandir: out, dejados };
}

// ── Fichas de las imágenes de disco (las escribe preparar-unidad; las lee scout·detalleComprimido) ──────────────

/** Sufijo de la ficha de una imagen de disco: «X.iso» → «X.iso.scout.json». */
export const SUFIJO_FICHA = '.scout.json';
export const VERSION_FICHA = 1;

/**
 * La ficha de una imagen si existe y sigue valiendo (la misma imagen: tamaño y fecha). Con ella SCOUT no vuelve a
 * listar la imagen, que por la red es lo lento (usuario, 6-dic).
 */
export async function leerFichaImagen(rutaImagen) {
  try {
    const ficha = JSON.parse(await fs.readFile(rutaImagen + SUFIJO_FICHA, 'utf8'));
    const st = await fs.stat(rutaImagen);
    if (ficha.version !== VERSION_FICHA || ficha.bytes !== st.size || Math.abs((ficha.mtime || 0) - st.mtimeMs) > 2000) return null;
    return ficha;
  } catch { return null; }
}
