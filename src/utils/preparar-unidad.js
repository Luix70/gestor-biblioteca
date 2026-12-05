/**
 * PREPARAR UNA UNIDAD antes de SCOUT: la «avanzadilla» que abre los comprimidos y deja leídas las imágenes de disco,
 * para que SCOUT no tenga que hacerlo (usuario, 6-dic: «un script en el NAS que vaya por delante descomprimiendo las
 * carpetas para que luego el scout no tenga que hacerlo»). Lo usan `scripts/preparar-unidad.js` (pensado para correr
 * EN EL NAS, donde están los discos: sin red de por medio) y `scripts/scout.js --expandir` (desde el PC).
 *
 * Reglas (del usuario):
 *   · ZIP, RAR, 7z, tar… (también por volúmenes «.part01.rar», «X Part1.RAR», «.r00», y partidos «.7z.001»): se
 *     abren SIEMPRE, cada uno en una carpeta con su mismo nombre, recursivamente; comprobado lo extraído, el comprimido
 *     SE BORRA (no se quieren duplicados comprimido/descomprimido). Instaladores y cómics (solo imágenes) no se abren.
 *     Incompletos → _INCOMPLETOS/<base>/. Lo que no se pudo abrir se queda intacto y se lista (en el NAS no hay UnRAR:
 *     algún RAR moderno o con filtros necesitará una pasada desde el PC).
 *   · IMÁGENES DE DISCO (.iso .nrg .img .mdf .bin .dmg…): se CONSERVAN siempre — pueden ser unidades complejas que se
 *     usan montándolas (un programa, una copia de un DVD). Se leen para inspección:
 *       1. SIEMPRE una ficha junto a la imagen, «X.iso.scout.json»: el listado, la cuenta por tipos y lo que parece
 *          (software, DVD de vídeo, CD de música, documentos…). SCOUT la lee en vez de volver a listar la imagen
 *          (`scout·detalleComprimido`), que por la red es lo lento.
 *       2. Si dentro hay DOCUMENTOS (un CD de libros o revistas, no un instalador ni un DVD): se extraen SOLO los
 *          documentos y la imagen se guarda con ellos en una carpeta con su nombre, «X/X.iso» + «X/<documentos>»,
 *          para que viajen juntos como una unidad.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { progreso } from './progreso-cli.js';
import { buscarComprimidos, expandirComprimido, multiparteIncompleto, moverAIncompletos, primeraParte, RE_ERROR_INCOMPLETO,
  leerFichaImagen, SUFIJO_FICHA, VERSION_FICHA } from './scout-expandir.js';
import { detalleComprimido } from './scout.js';

const execFileP = promisify(execFile);
const GB = (b) => `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1)} GB`;

// Carpetas de la raíz que no son material por preparar.
const EXCLUIR_RAIZ = ['scout', 'cdu', 'inbox', 'preproceso', 'cuarentena', 'papelera', 'fichero', '_incompletos', '#recycle', '$recycle.bin', 'system volume information', '@eadir'];
const excluir = (nombre, nivel) => nivel === 0 && EXCLUIR_RAIZ.includes(nombre.toLowerCase());

/** Imágenes de disco: se leen, nunca se borran. (.cue es el descriptor de un .bin: se lee el .bin.) */
export const RE_IMAGEN_DISCO = /\.(iso|nrg|img|mdf|bin|dmg|udf|cdi|b5i|isz|vcd)$/i;
/** Marca de carpeta preparada (en la raíz que se preparó). */
export const MARCA_PREPARADA = '.scout-preparado.json';

// ═══ 1. COMPRIMIDOS ═════════════════════════════════════════════════════════════════════════════════════════

/**
 * Abre todos los comprimidos bajo `raiz` (hasta 8 vueltas: lo que sale de uno puede traer otros). En seco solo
 * lista. Escribe cada resultado en `diario` (JSONL). Devuelve los totales y la lista de los que fallaron.
 */
export async function expandirArbol(raiz, { ejecutar = false, diario = null, log = console.log } = {}) {
  // No se abren los instaladores (software intacto) ni los comprimidos de solo imágenes (cómics).
  const quedarse = async (ruta) => {
    const d = await detalleComprimido(ruta).catch(() => null);
    if (d?.clase === 'software') return 'software (se conserva intacto)';
    if (d?.clase === 'imagenes') return 'solo imágenes (cómic: lo renombra el vigilante a .cbz)';
    return null;
  };
  if (diario) await fs.mkdir(path.dirname(diario), { recursive: true });
  const totales = { expandidos: 0, ficheros: 0, incompletos: 0, fallidos: 0, dejados: 0 };
  const fallidos = [];
  for (let vuelta = 1; vuelta <= 8; vuelta++) {
    const p0 = progreso(0, `Buscando comprimidos (vuelta ${vuelta})`);
    const { aExpandir, dejados } = await buscarComprimidos(raiz, { excluir, quedarse, alPasar: (d) => p0.paso(path.relative(raiz, d)) });
    p0.fin();
    if (vuelta === 1) {
      totales.dejados = dejados.length;
      for (const d of dejados.slice(0, 20)) log(`   ✋ ${path.relative(raiz, path.join(d.dir, d.nombre))} — ${d.motivo}`);
    }
    // Los que ya fallaron en una vuelta anterior no se reintentan en esta.
    const pendientes = aExpandir.filter((c) => !fallidos.some((f) => f.dir === c.dir && f.nombre === c.nombre));
    if (!pendientes.length) break;
    const bytes = pendientes.reduce((s, c) => s + c.bytes, 0);
    log(`   Vuelta ${vuelta}: ${pendientes.length} comprimido(s), ${GB(bytes)}`);
    if (!ejecutar) {
      for (const c of pendientes.slice(0, 40)) {
        const inc = await multiparteIncompleto(c.dir, c.partes);
        log(`   ${inc ? '⚠️ ' : '📦'} ${path.relative(raiz, path.join(c.dir, c.nombre))}${c.partes.length > 1 ? ` (+${c.partes.length - 1} parte(s))` : ''} · ${GB(c.bytes)}${inc ? ` → _INCOMPLETOS: ${inc}` : ''}`);
      }
      if (pendientes.length > 40) log(`   … y ${pendientes.length - 40} más`);
      log('   (Seco: lo que salga de estos comprimidos se verá al expandir.)');
      break;
    }
    const p = progreso(pendientes.length, `Expandiendo (vuelta ${vuelta})`);
    for (const c of pendientes) {
      p.paso(c.nombre);
      const base = primeraParte(c.nombre, c.partes)?.base || c.nombre;
      const inc = await multiparteIncompleto(c.dir, c.partes);
      let r;
      if (inc) r = { ok: false, motivo: inc, incompleto: true };
      else {
        const hermanos = await fs.readdir(c.dir).catch(() => c.partes);
        r = await expandirComprimido(c.dir, c.nombre, hermanos);
        if (!r.ok && c.partes.length > 1 && RE_ERROR_INCOMPLETO.test(r.motivo)) r.incompleto = true;
      }
      if (r.ok) { totales.expandidos++; totales.ficheros += r.ficheros; }
      else if (r.incompleto) {
        r.destino = await moverAIncompletos(raiz, c.dir, c.partes, base, r.motivo).catch((e) => { r.motivo += ` · no se pudo apartar: ${e.message}`; return null; });
        totales.incompletos++;
        p.nota(`   ⚠️  incompleto: ${path.relative(raiz, path.join(c.dir, c.nombre))} — ${r.motivo}`);
      } else {
        totales.fallidos++;
        fallidos.push({ dir: c.dir, nombre: c.nombre, motivo: r.motivo });
        p.nota(`   ❌ ${path.relative(raiz, path.join(c.dir, c.nombre))} — ${r.motivo}`);
      }
      if (diario) await fs.appendFile(diario, JSON.stringify({ fecha: new Date(), dir: c.dir, comprimido: c.nombre, partes: c.partes, ...r }) + '\n');
    }
    p.fin();
  }
  return { totales, fallidos };
}

// ═══ 2. IMÁGENES DE DISCO ═══════════════════════════════════════════════════════════════════════════════════

/** El lector: bsdtar (lee ISO 9660/UDF). En Windows el del SISTEMA, con ruta relativa (con «M:\…» falla). */
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';

/** Imágenes de disco bajo `raiz`: [{ dir, nombre, bytes, mtime }]. */
async function buscarImagenes(raiz, alPasar = () => {}) {
  const out = [];
  async function visitar(dir, nivel) {
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    alPasar(dir);
    for (const e of ents) {
      if (e.isFile() && RE_IMAGEN_DISCO.test(e.name)) {
        const st = await fs.stat(path.join(dir, e.name)).catch(() => null);
        if (st) out.push({ dir, nombre: e.name, bytes: st.size, mtime: st.mtimeMs });
      }
    }
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || excluir(e.name, nivel)) continue;
      await visitar(path.join(dir, e.name), nivel + 1);
    }
  }
  await visitar(path.resolve(raiz), 0);
  return out;
}

/** Extrae de la imagen SOLO las entradas `docs` en `destino` (lista de ficheros por -T). Devuelve cuántas salieron. */
async function extraerDocumentos(rutaImagen, docs, destino) {
  await fs.mkdir(destino, { recursive: true });
  const lista = path.join(destino, `.scout-lista-${process.pid}.txt`);
  await fs.writeFile(lista, docs.join('\n') + '\n', 'utf8');
  try {
    await execFileP(TAR, ['-xf', path.basename(rutaImagen), '-C', destino, '-T', lista],
      { cwd: path.dirname(rutaImagen), maxBuffer: 64 << 20, timeout: 6 * 3600 * 1000 });
  } finally {
    await fs.rm(lista, { force: true });
  }
  let n = 0;
  for (const d of docs) if (await fs.stat(path.join(destino, d.replace(/^\.?\//, ''))).catch(() => null)) n++;
  return n;
}

/**
 * Lee cada imagen de disco: ficha siempre; si trae documentos (y no es un instalador ni un DVD), los extrae y guarda
 * la imagen con ellos en una carpeta con su nombre. En seco solo dice qué haría. Devuelve los totales.
 */
export async function inspeccionarImagenes(raiz, { ejecutar = false, diario = null, log = console.log } = {}) {
  const p0 = progreso(0, 'Buscando imágenes de disco');
  const imagenes = await buscarImagenes(raiz, (d) => p0.paso(path.relative(raiz, d)));
  p0.fin();
  const totales = { imagenes: imagenes.length, ya_leidas: 0, leidas: 0, ilegibles: 0, con_documentos: 0, documentos: 0 };
  if (!imagenes.length) return totales;
  log(`   💿 ${imagenes.length} imagen(es) de disco, ${GB(imagenes.reduce((s, i) => s + i.bytes, 0))}`);
  const p = progreso(imagenes.length, 'Leyendo imágenes de disco');
  for (const img of imagenes) {
    p.paso(img.nombre);
    const ruta = path.join(img.dir, img.nombre);
    if (await leerFichaImagen(ruta)) { totales.ya_leidas++; continue; }
    const d = await detalleComprimido(ruta, { sinFicha: true, todosLosDocs: true }).catch((e) => ({ clase: 'dudoso', error: e.message, cuenta: {}, docs: [] }));
    const legible = !d.error && d.entradas > 0;
    const conDocs = legible && d.clase === 'doc' && d.docs?.length > 0;
    const parece = !legible ? 'ilegible' : { software: 'software (instalador)', video: 'vídeo (DVD/BD)', audio: 'audio', doc: 'documentos', imagenes: 'láminas/imágenes' }[d.clase] || d.clase;
    if (!legible) totales.ilegibles++; else totales.leidas++;
    if (!ejecutar) {
      p.nota(`   💿 ${path.relative(raiz, ruta)} · ${GB(img.bytes)} → ${parece}${conDocs ? `: se extraerían ${d.docs.length} documento(s) a «${path.parse(img.nombre).name}/»` : ''}`);
      continue;
    }
    const ficha = { version: VERSION_FICHA, imagen: img.nombre, bytes: img.bytes, mtime: img.mtime, fecha: new Date().toISOString(),
      legible, error: d.error || undefined, parece, detalle: d };
    let rutaFinal = ruta;
    if (conDocs) {
      // La imagen y sus documentos, juntos en «X/»: si «X/» ya existe (y no es esto), «X (disco)/».
      const base = path.parse(img.nombre).name;
      let carpeta = path.join(img.dir, base);
      if (await fs.stat(carpeta).catch(() => null)) carpeta = path.join(img.dir, `${base} (disco)`);
      await fs.mkdir(carpeta, { recursive: true });
      rutaFinal = path.join(carpeta, img.nombre);
      await fs.rename(ruta, rutaFinal);
      try {
        const n = await extraerDocumentos(rutaFinal, d.docs, carpeta);
        ficha.documentos_extraidos = n;
        totales.con_documentos++; totales.documentos += n;
        p.nota(`   📄 ${path.relative(raiz, rutaFinal)}: ${n} documento(s) extraídos junto a la imagen`);
      } catch (e) {
        ficha.error_extraccion = String(e.stderr || e.message).split('\n')[0].slice(0, 200);
        p.nota(`   ❌ ${path.relative(raiz, rutaFinal)}: no se pudieron extraer los documentos — ${ficha.error_extraccion}`);
      }
    }
    await fs.writeFile(rutaFinal + SUFIJO_FICHA, JSON.stringify(ficha, null, 2), 'utf8');
    if (diario) await fs.appendFile(diario, JSON.stringify({ fecha: new Date(), imagen: ruta, movida_a: rutaFinal !== ruta ? rutaFinal : undefined, parece, documentos: ficha.documentos_extraidos }) + '\n');
  }
  p.fin();
  return totales;
}
