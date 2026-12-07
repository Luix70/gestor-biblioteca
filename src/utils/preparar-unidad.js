/**
 * PREPARAR UNA UNIDAD antes de SCOUT: la «avanzadilla» que abre los comprimidos y deja leídas las imágenes de disco,
 * para que SCOUT no tenga que hacerlo (usuario, 6-dic: «un script en el NAS que vaya por delante descomprimiendo las
 * carpetas para que luego el scout no tenga que hacerlo»). Lo usan `scripts/preparar-unidad.js` (pensado para correr
 * EN EL NAS, donde están los discos: sin red de por medio) y `scripts/scout.js --expandir` (desde el PC).
 *
 * Reglas (del usuario):
 *   · ZIP, RAR, 7z, tar… (también por volúmenes «.part01.rar», «X Part1.RAR», «.r00»): MÍNIMA ACCIÓN (6-dic) — se
 *     LISTA cada uno (nombres y tamaños, sin descomprimir) y se decide por el peso de lo que trae (`decidirApertura`):
 *       de biblioteca (documentos ≥ 40 % de los bytes) → se abre en una carpeta con su nombre, recursivamente, y
 *         comprobado lo extraído SE BORRA (no se quieren duplicados comprimido/descomprimido);
 *       mixto (≥ 5 documentos o ≥ 20 MB de ellos, pero minoría) → se sacan SOLO los documentos a «X/» y el
 *         comprimido se conserva con ellos;
 *       instalador, DVD, vídeo, música, láminas, código → intacto.
 *     La decisión queda en una ficha «X.zip.scout.json» (SCOUT la lee en vez de volver a listar; otra pasada no lo
 *     repite). Incompletos → _INCOMPLETOS/<base>/. Lo que este equipo no pudo listar o abrir va a una lista de
 *     PENDIENTES para el otro (`--lista`): el NAS no tiene UnRAR (RAR modernos) y al tar de Windows le faltan códecs
 *     que el bsdtar del NAS trae. Partidos «.7z.001»: no se listan sin juntarlos → pendientes.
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
  leerFichaImagen, SUFIJO_FICHA, VERSION_FICHA, listarConTamanos, extraerEntradas, desarrolloAlLado } from './scout-expandir.js';
import { detalleComprimido, detalleDeListado, claseDe } from './scout.js';
import { destinoLibre } from './mover-arbol.js';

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
//
// PRINCIPIO DE MÍNIMA ACCIÓN (usuario, 6-dic): primero se LISTA cada comprimido (su índice: nombres y tamaños, sin
// descomprimir) y solo se abre lo que el listado dice que es de BIBLIOTECA. La primera versión abría a ciegas: de los
// 66 primeros comprimidos de M:, unos 40 eran software (plantillas web, wordpress, cracks, actualizaciones de
// Cinema 4D) y se descomprimían gigas por la red para nada.

const MB = 1024 ** 2;
/** Proporción de bytes en documentos a partir de la cual un comprimido es «de biblioteca» y se abre entero. */
const UMBRAL_DOCS_ABRIR = 0.4;
/** Un comprimido que no llega pero trae al menos esto en documentos es MIXTO: se sacan solo los documentos. */
const MIXTO_MIN_DOCS = 5;
const MIXTO_MIN_BYTES = 20 * MB;

/**
 * ¿Qué hacer con un comprimido, a la vista de su listado con tamaños? Pura (sin disco).
 *   abrir       → se expande entero (y se borra tras comprobarlo): documentos ≥ 40 % de los bytes, o casi todo
 *                 son otros comprimidos (hay que mirar dentro)
 *   documentos  → MIXTO: se sacan solo los documentos y el comprimido se conserva a su lado
 *   dejar       → intacto: instalador, DVD, vídeo, música, láminas (cómic), código, vacío
 * @param {{ruta:string, bytes:number}[]} entradas
 * @returns {{ accion:'abrir'|'documentos'|'dejar', motivo:string, docs:string[], detalle:object }}
 */
export function decidirApertura(entradas) {
  const detalle = detalleDeListado(entradas.map((e) => e.ruta), { todosLosDocs: true });
  const bytes = { doc: 0, comprimido: 0, total: 0 };
  const porClase = {};
  for (const e of entradas) {
    const c = claseDe(e.ruta);
    const clase = c === 'audiolibro' ? 'doc' : c;
    porClase[clase] = (porClase[clase] || 0) + e.bytes;
    if (clase === 'doc') bytes.doc += e.bytes;
    if (clase === 'comprimido') bytes.comprimido += e.bytes;
    bytes.total += e.bytes;
  }
  const docs = detalle.docs || [];
  const pct = (b) => (bytes.total ? Math.round((100 * b) / bytes.total) : 0);
  const res = (accion, motivo) => ({ accion, motivo, docs: accion === 'dejar' ? [] : docs, detalle: { ...detalle, bytes: porClase } });

  if (!entradas.length) return res('dejar', 'vacío');
  if (detalle.dvd) return res('dejar', 'DVD/BD de vídeo');
  // Un instalador se conserva intacto salvo que sea, en realidad, un CD de libros con su visor (casi todo documentos).
  if (detalle.instalador && bytes.doc < bytes.total * 0.8) return res('dejar', 'software (instalador)');
  if (detalle.clase === 'imagenes' && !bytes.doc) return res('dejar', 'solo imágenes (cómic o láminas: lo resuelve el vigilante)');
  if (bytes.doc && bytes.doc >= bytes.total * UMBRAL_DOCS_ABRIR) return res('abrir', `documentos (${pct(bytes.doc)} %)`);
  if (bytes.comprimido >= bytes.total * 0.5) return res('abrir', `trae otros comprimidos (${pct(bytes.comprimido)} %)`);
  if (docs.length >= MIXTO_MIN_DOCS || bytes.doc >= MIXTO_MIN_BYTES) {
    return res('documentos', `mixto: ${docs.length} documento(s), ${pct(bytes.doc)} % de los bytes`);
  }
  // Lo que domina por bytes da el motivo.
  const dominante = Object.entries(porClase).sort((a, b) => b[1] - a[1])[0]?.[0] || 'otro';
  const nombres = { software: 'software', video: 'vídeo', audio: 'audio (música o audiolibro: lo decide SCOUT)', imagen: 'imágenes', otro: 'código/otros ficheros', doc: 'pocos documentos' };
  return res('dejar', nombres[dominante] || dominante);
}

/** Ficha del comprimido junto a su primera parte («X.zip.scout.json»): SCOUT la lee en vez de volver a listarlo. */
async function escribirFicha(dir, nombre, decision, extra = {}) {
  const st = await fs.stat(path.join(dir, nombre)).catch(() => null);
  if (!st) return;
  const ficha = { version: VERSION_FICHA, comprimido: nombre, bytes: st.size, mtime: st.mtimeMs, fecha: new Date().toISOString(),
    decision: decision.accion, motivo: decision.motivo, detalle: decision.detalle, ...extra };
  await fs.writeFile(path.join(dir, nombre + SUFIJO_FICHA), JSON.stringify(ficha, null, 2), 'utf8').catch(() => {});
}

/** Ruta relativa a la raíz con «/» (sirve igual en el PC, «M:\…», y en el NAS, «/discos/…»). */
const relativa = (raiz, abs) => path.relative(raiz, abs).split(path.sep).join('/');

/**
 * Lee una lista de comprimidos a tratar (`--lista`): una ruta RELATIVA a la raíz por línea (la de su primera parte);
 * «#» comenta. La escriben las pasadas anteriores como «pendientes-<equipo>-*.txt».
 */
export async function leerLista(rutaLista) {
  const texto = await fs.readFile(rutaLista, 'utf8');
  return new Set(texto.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
}

/**
 * Abre bajo `raiz` lo que merece abrirse. En seco solo lista y decide (y dice cuánto habría que descomprimir).
 *   1. Recorrido: los comprimidos (sin los que ya tienen ficha al día: decididos en otra pasada).
 *   2. Listado + decisión de cada uno (lo barato).
 *   3. Ejecución, de menor a mayor: abrir / sacar documentos; lo que sale se vuelve a mirar (hasta 8 vueltas, solo
 *      dentro de lo que salió, sin recorrer otra vez todo el disco).
 * `lista` (Set de rutas relativas) restringe la primera vuelta a esos comprimidos. Lo que no se pudo listar o abrir
 * con las herramientas de ESTE equipo va a `pendientes` (para el otro: el NAS no tiene UnRAR; al tar de Windows le
 * faltan códecs que el bsdtar del NAS sí trae).
 */
export async function expandirArbol(raiz, { ejecutar = false, diario = null, lista = null, soloDesarrollados = false, log = console.log, alAvanzar = () => {} } = {}) {
  raiz = path.resolve(raiz);
  if (diario) await fs.mkdir(path.dirname(diario), { recursive: true });
  const anotar = async (obj) => { if (diario) await fs.appendFile(diario, JSON.stringify({ fecha: new Date(), ...obj }) + '\n'); };
  const totales = { listados: 0, abrir: 0, documentos: 0, dejados: 0, ya_decididos: 0, sin_listar: 0, partidos: 0,
    expandidos: 0, ficheros: 0, docs_extraidos: 0, incompletos: 0, fallidos: 0, gb_a_descomprimir: 0,
    ya_desarrollados: 0, gb_liberados: 0 };
  const motivos = {};            // motivo de «dejar» → { n, bytes }
  const pendientes = [];         // { rel, motivo } para el otro equipo
  const fallidos = [];
  const ejemplosAbrir = [];

  let raices = [raiz];
  for (let vuelta = 1; vuelta <= 8 && raices.length; vuelta++) {
    // 1. Recorrido (en la vuelta 1, todo; después, solo lo que salió en la anterior).
    const p0 = progreso(0, `Buscando comprimidos (vuelta ${vuelta})`);
    let candidatos = [];
    for (const r of raices) {
      const st = await fs.stat(r).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) {
        const { aExpandir } = await buscarComprimidos(r, { excluir: r === raiz ? excluir : () => false, alPasar: (d) => p0.paso(path.relative(raiz, d)) });
        candidatos.push(...aExpandir);
      } else if (primeraParte(path.basename(r), [path.basename(r)])) {
        candidatos.push({ dir: path.dirname(r), nombre: path.basename(r), partes: [path.basename(r)], bytes: st.size });
      }
    }
    p0.fin();
    if (vuelta === 1 && lista) candidatos = candidatos.filter((c) => lista.has(relativa(raiz, path.join(c.dir, c.nombre))));
    if (!candidatos.length) break;

    // 2. Listar y decidir.
    const decididos = [];
    const p1 = progreso(candidatos.length, `Listando y decidiendo (vuelta ${vuelta})`);
    for (const c of candidatos) {
      p1.paso(c.nombre);
      const rutaPrimera = path.join(c.dir, c.nombre);
      const rel = relativa(raiz, rutaPrimera);
      if (await leerFichaImagen(rutaPrimera)) { totales.ya_decididos++; continue; }   // decidido en otra pasada
      const incompleto = await multiparteIncompleto(c.dir, c.partes);
      if (incompleto) {
        totales.incompletos++;
        decididos.push({ ...c, decision: { accion: 'incompleto', motivo: incompleto } });
        continue;
      }
      let listado;
      try {
        listado = await listarConTamanos(c.dir, c.nombre, c.partes);
      } catch (e) {
        const motivo = `no se pudo listar: ${String(e.stderr || e.message).split('\n').find((l) => l.trim()) || 'error'}`.slice(0, 200);
        totales.sin_listar++;
        if (RE_ERROR_INCOMPLETO.test(motivo) && c.partes.length > 1) {
          totales.incompletos++;
          decididos.push({ ...c, decision: { accion: 'incompleto', motivo } });
        } else pendientes.push({ rel, motivo });
        await anotar({ comprimido: rel, decision: 'sin-listar', motivo });
        continue;
      }
      if (!listado) {   // partido («.7z.001»): no se lista sin juntarlo
        totales.partidos++;
        pendientes.push({ rel, motivo: 'partido en .001/.002…: hay que juntarlo para mirarlo' });
        continue;
      }
      totales.listados++;
      // YA DESARROLLADO al lado (todo lo que lista está en el disco, mismo nombre y tamaño): el comprimido sobra y se
      // borra con todas sus partes, sea cual sea su contenido (usuario, 7-dic, «A Secular Age»: rar de 1,2 GB junto
      // a su carpeta). Nada se pierde: cada fichero está fuera, idéntico en tamaño.
      const baseC = primeraParte(c.nombre, c.partes)?.base || c.nombre;
      const desarrollo = await desarrolloAlLado(c.dir, baseC, listado.entradas).catch(() => null);
      if (desarrollo) {
        totales.ya_desarrollados++;
        totales.gb_liberados += c.bytes / 1024 ** 3;
        p1.nota(`   ♻️  ya desarrollado en «${relativa(raiz, desarrollo) || '.'}»: ${rel} (${GB(c.bytes)})${ejecutar ? ' → borrado' : ' → se borraría'}`);
        if (ejecutar) for (const parte of c.partes) await fs.rm(path.join(c.dir, parte), { force: true });
        await anotar({ comprimido: rel, decision: 'ya-desarrollado', desarrollo, partes: c.partes, entradas: listado.entradas.length, borrado: ejecutar });
        continue;
      }
      // `--solo-desarrollados`: solo se retiran los redundantes; nada se abre ni se decide.
      if (soloDesarrollados) continue;
      const decision = decidirApertura(listado.entradas);
      const bytesDentro = listado.entradas.reduce((s, e) => s + e.bytes, 0);
      decididos.push({ ...c, decision, bytesDentro });
      if (decision.accion === 'dejar') {
        totales.dejados++;
        const m = (motivos[decision.motivo] ||= { n: 0, bytes: 0 });
        m.n++; m.bytes += c.bytes;
        if (ejecutar) await escribirFicha(c.dir, c.nombre, decision);
        await anotar({ comprimido: rel, decision: 'dejar', motivo: decision.motivo });
      } else {
        totales[decision.accion]++;
        const aDescomprimir = decision.accion === 'abrir' ? bytesDentro : decision.detalle.bytes.doc || 0;
        totales.gb_a_descomprimir += aDescomprimir / 1024 ** 3;
        if (ejemplosAbrir.length < 40) ejemplosAbrir.push(`${decision.accion === 'abrir' ? '📦' : '📄'} ${rel} · ${GB(c.bytes)} → ${decision.motivo}`);
      }
      alAvanzar({ fase: `vuelta ${vuelta}: listando ${p1.hechos}/${candidatos.length}`, totales });
    }
    p1.fin();
    if (!ejecutar) break;   // en seco no hay vueltas siguientes: lo de dentro no se ve sin abrir

    // 3. Ejecutar: incompletos aparte; abrir / sacar documentos, de los pequeños a los grandes (lo rápido primero).
    const aTratar = decididos.filter((d) => d.decision.accion !== 'dejar').sort((a, b) => a.bytes - b.bytes);
    const totalMB = Math.max(1, Math.round(aTratar.reduce((s, d) => s + (d.bytesDentro || d.bytes), 0) / MB));
    const p2 = progreso(totalMB, `Expandiendo, en MB (vuelta ${vuelta})`);
    const salieron = [];
    for (const d of aTratar) {
      p2.paso(d.nombre, Math.round((d.bytesDentro || d.bytes) / MB));
      const rel = relativa(raiz, path.join(d.dir, d.nombre));
      const base = primeraParte(d.nombre, d.partes)?.base || d.nombre;
      if (d.decision.accion === 'incompleto') {
        const destino = await moverAIncompletos(raiz, d.dir, d.partes, base, d.decision.motivo).catch((e) => `no se pudo apartar: ${e.message}`);
        p2.nota(`   ⚠️  incompleto: ${rel} — ${d.decision.motivo}`);
        await anotar({ comprimido: rel, decision: 'incompleto', motivo: d.decision.motivo, destino });
        continue;
      }
      if (d.decision.accion === 'abrir') {
        const hermanos = await fs.readdir(d.dir).catch(() => d.partes);
        const r = await expandirComprimido(d.dir, d.nombre, hermanos);
        if (r.ok) {
          totales.expandidos++; totales.ficheros += r.ficheros;
          salieron.push(r.resultado);
        } else if (d.partes.length > 1 && RE_ERROR_INCOMPLETO.test(r.motivo)) {
          await moverAIncompletos(raiz, d.dir, d.partes, base, r.motivo).catch(() => null);
          totales.incompletos++;
        } else {
          totales.fallidos++;
          fallidos.push({ rel, motivo: r.motivo });
          pendientes.push({ rel, motivo: r.motivo });
          p2.nota(`   ❌ ${rel} — ${r.motivo}`);
        }
        await anotar({ comprimido: rel, decision: 'abrir', motivo: d.decision.motivo, partes: d.partes, ...r });
      } else {
        // MIXTO: el comprimido y sus documentos, juntos en «X/» (como las imágenes de disco); el comprimido se conserva.
        let carpeta = path.join(d.dir, base);
        if (await fs.stat(carpeta).catch(() => null)) carpeta = await destinoLibre(path.join(d.dir, `${base} (documentos)`));
        try {
          await fs.mkdir(carpeta, { recursive: true });
          for (const parte of d.partes) await fs.rename(path.join(d.dir, parte), path.join(carpeta, parte));
          const n = await extraerEntradas(carpeta, d.nombre, d.decision.docs, carpeta);
          totales.docs_extraidos += n;
          await escribirFicha(carpeta, d.nombre, d.decision, { documentos_extraidos: n });
          salieron.push(carpeta);
          p2.nota(`   📄 ${rel}: ${n} documento(s) sacados junto al comprimido`);
          await anotar({ comprimido: rel, decision: 'documentos', motivo: d.decision.motivo, carpeta, documentos: n });
        } catch (e) {
          const motivo = String(e.stderr || e.message).split('\n')[0].slice(0, 200);
          totales.fallidos++;
          fallidos.push({ rel, motivo });
          pendientes.push({ rel: relativa(raiz, path.join(carpeta, d.nombre)), motivo });
          p2.nota(`   ❌ ${rel} (documentos) — ${motivo}`);
          await anotar({ comprimido: rel, decision: 'documentos', motivo, error: true, carpeta });
        }
      }
      alAvanzar({ fase: `vuelta ${vuelta}: expandiendo ${aTratar.indexOf(d) + 1}/${aTratar.length}`, totales });
    }
    p2.fin();
    raices = salieron;
  }
  totales.gb_a_descomprimir = Math.round(totales.gb_a_descomprimir * 10) / 10;
  totales.gb_liberados = Math.round(totales.gb_liberados * 10) / 10;
  return { totales, motivos, pendientes, fallidos, ejemplosAbrir };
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
