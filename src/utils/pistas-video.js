/**
 * IDIOMAS DE LAS PISTAS DE UN VÍDEO (usuario, 6-dic: «audio: fr, es · subtítulos: fr, en», para buscar películas y
 * documentales con los que aprender idiomas).
 *
 * Por qué un lector propio y no music-metadata (que ya está instalado): medido sobre M:\SIN CLASIFICAR, music-metadata
 * recorre el MKV entero para leerlo (11-59 s por fichero a través de la red) y en MP4 no devuelve el idioma. Aquí se
 * leen solo las CABECERAS, saltando de elemento en elemento con lecturas pequeñas y sin pasar por los datos:
 *   · Matroska/WebM (.mkv .mka .mk3d .webm): Segment → SeekHead / Tracks → TrackEntry (TrackType, Language,
 *     LanguageBCP47, Name, CodecID, FlagDefault, FlagForced). Si las pistas no están antes del primer Cluster, se usa
 *     la posición que da el SeekHead.
 *   · MP4/MOV (.mp4 .m4v .mov): moov → trak → mdia → mdhd (idioma ISO 639-2 empaquetado), elng (BCP-47 si lo hay),
 *     hdlr (vide/soun/sbtl/text/subt/clcp) y udta/name.
 * AVI y MPEG-PS/TS no guardan idioma de pista de forma fiable → null (nada que decir, no un error).
 *
 * Matroska: si una pista no trae Language, el estándar dice que es «eng»; aquí se respeta. «und» (indeterminado)
 * se descarta. Los idiomas salen en ISO 639-1 cuando hay equivalencia (eng → en, fre/fra → fr, ger/deu → de…).
 *
 * Solo lectura; nunca lanza: ante un fichero raro o truncado devuelve lo que haya podido leer o null.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_LECTURA = 64 * 1024 * 1024;     // un elemento Tracks o una caja moov mayores que esto no son normales

// ISO 639-2 (B y T) → ISO 639-1, para los idiomas que aparecen de verdad en las pistas.
const ISO3_A_2 = {
  eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', por: 'pt', cat: 'ca', glg: 'gl',
  baq: 'eu', eus: 'eu', dut: 'nl', nld: 'nl', rus: 'ru', jpn: 'ja', chi: 'zh', zho: 'zh', kor: 'ko', ara: 'ar',
  heb: 'he', gre: 'el', ell: 'el', tur: 'tr', pol: 'pl', cze: 'cs', ces: 'cs', slo: 'sk', slk: 'sk', hun: 'hu',
  rum: 'ro', ron: 'ro', bul: 'bg', scr: 'hr', hrv: 'hr', srp: 'sr', slv: 'sl', ukr: 'uk', swe: 'sv', nor: 'no',
  nob: 'nb', nno: 'nn', dan: 'da', fin: 'fi', ice: 'is', isl: 'is', est: 'et', lav: 'lv', lit: 'lt', hin: 'hi',
  tha: 'th', vie: 'vi', ind: 'id', may: 'ms', msa: 'ms', per: 'fa', fas: 'fa', lat: 'la', gle: 'ga', wel: 'cy',
  cym: 'cy', tam: 'ta', ben: 'bn', urd: 'ur', fil: 'tl', tgl: 'tl',
};

/** Normaliza un código de idioma de pista (ISO 639-2, 639-1 o BCP-47) a ISO 639-1 si se puede; null si no dice nada. */
export function idiomaDePista(codigo) {
  if (!codigo) return null;
  const c = String(codigo).trim().toLowerCase().split(/[-_]/)[0];   // BCP-47 «fr-CA» → «fr»
  if (!c || c === 'und' || c === 'mis' || c === 'mul' || c === 'zxx' || c === 'qaa') return null;
  if (c.length === 2) return c;
  return ISO3_A_2[c] || c;
}

/** Lee `n` bytes en `pos` (menos si el fichero acaba antes). */
async function leer(fh, pos, n) {
  const buf = Buffer.alloc(n);
  const { bytesRead } = await fh.read(buf, 0, n, pos);
  return buf.subarray(0, bytesRead);
}

// ── Matroska ────────────────────────────────────────────────────────────────────────────────────────────────────

const MKV = {
  EBML: 0x1a45dfa3, SEGMENTO: 0x18538067, SEEKHEAD: 0x114d9b74, SEEK: 0x4dbb, SEEK_ID: 0x53ab, SEEK_POS: 0x53ac,
  PISTAS: 0x1654ae6b, PISTA: 0xae, TIPO: 0x83, IDIOMA: 0x22b59c, IDIOMA_BCP47: 0x22b59d, NOMBRE: 0x536e,
  CODEC: 0x86, POR_DEFECTO: 0x88, FORZADA: 0x55aa, CLUSTER: 0x1f43b675,
  // Segment > Info: escala de tiempo (ns por unidad, 1.000.000 si falta) y duración (float, en esas unidades).
  INFO: 0x1549a966, ESCALA_TIEMPO: 0x2ad7b1, DURACION: 0x4489,
};

/** Lee un ID EBML (con sus bits de longitud) en buf[i]: { id, largo } o null. */
function idEbml(buf, i) {
  const b = buf[i];
  if (b === undefined) return null;
  let largo = 1;
  while (largo <= 4 && !(b & (0x80 >> (largo - 1)))) largo++;
  if (largo > 4 || i + largo > buf.length) return null;
  let id = 0;
  for (let k = 0; k < largo; k++) id = id * 256 + buf[i + k];
  return { id, largo };
}

/** Lee un tamaño EBML (vint) en buf[i]: { valor, largo, desconocido } o null. */
function tamanoEbml(buf, i) {
  const b = buf[i];
  if (b === undefined) return null;
  let largo = 1;
  while (largo <= 8 && !(b & (0x80 >> (largo - 1)))) largo++;
  if (largo > 8 || i + largo > buf.length) return null;
  let valor = b & (0xff >> largo);
  let todoUnos = valor === (0xff >> largo);
  for (let k = 1; k < largo; k++) {
    valor = valor * 256 + buf[i + k];
    if (buf[i + k] !== 0xff) todoUnos = false;
  }
  return { valor, largo, desconocido: todoUnos };
}

/** Recorre los hijos de un elemento ya leído en memoria: [{ id, ini, fin }]. */
function hijosEbml(buf, desde = 0, hasta = buf.length) {
  const hijos = [];
  let i = desde;
  while (i < hasta) {
    const id = idEbml(buf, i);
    if (!id) break;
    const t = tamanoEbml(buf, i + id.largo);
    if (!t) break;
    const ini = i + id.largo + t.largo;
    const fin = t.desconocido ? hasta : Math.min(hasta, ini + t.valor);
    hijos.push({ id: id.id, ini, fin });
    i = fin;
  }
  return hijos;
}

const uintEbml = (buf, h) => { let v = 0; for (let k = h.ini; k < h.fin; k++) v = v * 256 + buf[k]; return v; };
const textoEbml = (buf, h) => buf.subarray(h.ini, h.fin).toString('utf8').replace(/\0+$/, '');

/** Pistas de un elemento Tracks ya leído. */
function pistasMatroska(buf) {
  const TIPOS = { 1: 'video', 2: 'audio', 17: 'subtitulos' };
  const pistas = [];
  for (const e of hijosEbml(buf)) {
    if (e.id !== MKV.PISTA) continue;
    const p = { tipo: null, idioma: 'eng', bcp47: null, nombre: null, codec: null, por_defecto: true, forzada: false };
    for (const h of hijosEbml(buf, e.ini, e.fin)) {
      if (h.id === MKV.TIPO) p.tipo = TIPOS[uintEbml(buf, h)] || null;
      else if (h.id === MKV.IDIOMA) p.idioma = textoEbml(buf, h);
      else if (h.id === MKV.IDIOMA_BCP47) p.bcp47 = textoEbml(buf, h);
      else if (h.id === MKV.NOMBRE) p.nombre = textoEbml(buf, h);
      else if (h.id === MKV.CODEC) p.codec = textoEbml(buf, h);
      else if (h.id === MKV.POR_DEFECTO) p.por_defecto = uintEbml(buf, h) === 1;
      else if (h.id === MKV.FORZADA) p.forzada = uintEbml(buf, h) === 1;
    }
    if (!p.tipo) continue;
    pistas.push({
      tipo: p.tipo,
      idioma: idiomaDePista(p.bcp47 || p.idioma),
      ...(p.nombre ? { nombre: p.nombre } : {}),
      ...(p.codec ? { codec: p.codec } : {}),
      ...(p.forzada ? { forzada: true } : {}),
    });
  }
  return pistas;
}

/**
 * Contenido (Buffer) del elemento de primer nivel `idBuscado` del Segment de un Matroska, o null. Salta de cabecera
 * en cabecera sin leer los datos; si llega a los Cluster sin verlo, va adonde diga el SeekHead.
 */
async function elementoDeSegmento(fh, tamFichero, idBuscado) {
  // Cabecera EBML y comienzo del Segment.
  const cab = await leer(fh, 0, 64);
  const ebml = idEbml(cab, 0);
  if (!ebml || ebml.id !== MKV.EBML) return null;
  const tEbml = tamanoEbml(cab, ebml.largo);
  let pos = ebml.largo + tEbml.largo + tEbml.valor;
  const s = await leer(fh, pos, 16);
  const seg = idEbml(s, 0);
  if (!seg || seg.id !== MKV.SEGMENTO) return null;
  const tSeg = tamanoEbml(s, seg.largo);
  const iniSegmento = pos + seg.largo + tSeg.largo;
  pos = iniSegmento;

  let posSeekHead = null;
  // Hijos de primer nivel del Segment, leyendo solo sus cabeceras (máx. 200 saltos).
  for (let saltos = 0; saltos < 200 && pos < tamFichero; saltos++) {
    const h = await leer(fh, pos, 16);
    const id = idEbml(h, 0);
    if (!id) break;
    const t = tamanoEbml(h, id.largo);
    if (!t) break;
    const ini = pos + id.largo + t.largo;
    if (id.id === idBuscado) {
      if (t.desconocido || t.valor > MAX_LECTURA) return null;
      return leer(fh, ini, t.valor);
    }
    if (id.id === MKV.SEEKHEAD && !t.desconocido && t.valor < 1024 * 1024) {
      const sh = await leer(fh, ini, t.valor);
      for (const seek of hijosEbml(sh)) {
        if (seek.id !== MKV.SEEK) continue;
        let sid = null, spos = null;
        for (const c of hijosEbml(sh, seek.ini, seek.fin)) {
          if (c.id === MKV.SEEK_ID) sid = uintEbml(sh, c);
          else if (c.id === MKV.SEEK_POS) spos = uintEbml(sh, c);
        }
        if (sid === idBuscado && spos != null) posSeekHead = iniSegmento + spos;
      }
    }
    // Llegados a los datos (o a un elemento de tamaño desconocido) sin ver las pistas: saltar a donde diga el SeekHead.
    if (id.id === MKV.CLUSTER || t.desconocido) {
      if (posSeekHead != null && posSeekHead !== pos) { pos = posSeekHead; posSeekHead = null; continue; }
      break;
    }
    pos = ini + t.valor;
  }
  return null;
}

async function leerMatroska(fh, tamFichero) {
  const buf = await elementoDeSegmento(fh, tamFichero, MKV.PISTAS);
  return buf ? pistasMatroska(buf) : null;
}

/** Duración en segundos de un Matroska (Segment > Info > Duration × TimecodeScale), o null. */
async function duracionMatroska(fh, tamFichero) {
  const info = await elementoDeSegmento(fh, tamFichero, MKV.INFO);
  if (!info) return null;
  let escala = 1e6, duracion = null;
  for (const h of hijosEbml(info)) {
    if (h.id === MKV.ESCALA_TIEMPO) escala = uintEbml(info, h) || 1e6;
    else if (h.id === MKV.DURACION) {
      const largo = h.fin - h.ini;
      if (largo === 4) duracion = info.readFloatBE(h.ini);
      else if (largo === 8) duracion = info.readDoubleBE(h.ini);
    }
  }
  return duracion > 0 ? (duracion * escala) / 1e9 : null;
}

// ── MP4 / MOV ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Cajas hijas de un trozo ya leído: [{ tipo, ini, fin }] (ini = comienzo del contenido). */
function cajas(buf, desde = 0, hasta = buf.length) {
  const res = [];
  let i = desde;
  while (i + 8 <= hasta) {
    let tam = buf.readUInt32BE(i);
    const tipo = buf.toString('latin1', i + 4, i + 8);
    let cab = 8;
    if (tam === 1) {
      if (i + 16 > hasta) break;
      tam = Number(buf.readBigUInt64BE(i + 8));
      cab = 16;
    } else if (tam === 0) tam = hasta - i;
    if (tam < cab) break;
    res.push({ tipo, ini: i + cab, fin: Math.min(hasta, i + tam) });
    i += tam;
  }
  return res;
}

const hija = (buf, caja, tipo) => cajas(buf, caja.ini, caja.fin).find((c) => c.tipo === tipo);

function pistasMp4(moov) {
  const TIPOS = { vide: 'video', soun: 'audio', sbtl: 'subtitulos', text: 'subtitulos', subt: 'subtitulos', clcp: 'subtitulos' };
  const pistas = [];
  for (const trak of cajas(moov).filter((c) => c.tipo === 'trak')) {
    const mdia = hija(moov, trak, 'mdia');
    if (!mdia) continue;
    const hdlr = hija(moov, mdia, 'hdlr');
    const tipo = hdlr ? TIPOS[moov.toString('latin1', hdlr.ini + 8, hdlr.ini + 12)] : null;
    if (!tipo) continue;
    let idioma = null;
    const elng = hija(moov, mdia, 'elng');
    if (elng) idioma = moov.toString('utf8', elng.ini + 4, elng.fin).replace(/\0+$/, '');
    const mdhd = hija(moov, mdia, 'mdhd');
    if (!idioma && mdhd) {
      const v1 = moov[mdhd.ini] === 1;
      const off = mdhd.ini + (v1 ? 32 : 20);
      if (off + 2 <= mdhd.fin) {
        const n = moov.readUInt16BE(off);
        // Tres letras de 5 bits (+0x60). Valores < 0x400 son códigos de idioma de Macintosh: no se interpretan.
        if (n >= 0x400) idioma = String.fromCharCode(((n >> 10) & 31) + 0x60, ((n >> 5) & 31) + 0x60, (n & 31) + 0x60);
      }
    }
    let nombre = null;
    const udta = hija(moov, trak, 'udta');
    const nm = udta && hija(moov, udta, 'name');
    if (nm) nombre = moov.toString('utf8', nm.ini, nm.fin).replace(/\0+$/, '').trim() || null;
    pistas.push({ tipo, idioma: idiomaDePista(idioma), ...(nombre ? { nombre } : {}) });
  }
  return pistas;
}

/** Contenido (Buffer) de la caja moov de un MP4/MOV, o null. Salta de caja en caja de primer nivel. */
async function moovDe(fh, tamFichero) {
  let pos = 0;
  for (let saltos = 0; saltos < 100 && pos + 8 <= tamFichero; saltos++) {
    const h = await leer(fh, pos, 16);
    if (h.length < 8) break;
    let tam = h.readUInt32BE(0);
    const tipo = h.toString('latin1', 4, 8);
    let cab = 8;
    if (tam === 1) { tam = Number(h.readBigUInt64BE(8)); cab = 16; }
    else if (tam === 0) tam = tamFichero - pos;
    if (tam < cab || !/^[\x20-\x7e]{4}$/.test(tipo)) break;
    if (tipo === 'moov') {
      if (tam - cab > MAX_LECTURA) return null;
      return leer(fh, pos + cab, tam - cab);
    }
    pos += tam;
  }
  return null;
}

async function leerMp4(fh, tamFichero) {
  const moov = await moovDe(fh, tamFichero);
  return moov ? pistasMp4(moov) : null;
}

/** Duración en segundos de un MP4/MOV (moov > mvhd: duración ÷ escala de tiempo), o null. */
async function duracionMp4(fh, tamFichero) {
  const moov = await moovDe(fh, tamFichero);
  const mvhd = moov && cajas(moov).find((c) => c.tipo === 'mvhd');
  if (!mvhd) return null;
  const v1 = moov[mvhd.ini] === 1;
  // versión 0: creación(4) modificación(4) escala(4) duración(4); versión 1: creación(8) modificación(8) escala(4) duración(8)
  const escala = moov.readUInt32BE(mvhd.ini + (v1 ? 20 : 12));
  const duracion = v1 ? Number(moov.readBigUInt64BE(mvhd.ini + 24)) : moov.readUInt32BE(mvhd.ini + 16);
  return escala > 0 && duracion > 0 ? duracion / escala : null;
}

// ── AVI ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Duración en segundos de un AVI: la cabecera principal «avih» (justo al principio: RIFF…AVI LIST…hdrl avih) da los
 * microsegundos por fotograma y el número de fotogramas. Un AVI de más de 1 GB (OpenDML) cuenta en avih solo los del
 * primer trozo: el número es entonces el mínimo, no el total — para distinguir 50 min de 100 basta.
 */
async function duracionAvi(fh) {
  const cab = await leer(fh, 0, 512);
  if (cab.length < 64 || cab.toString('latin1', 0, 4) !== 'RIFF' || cab.toString('latin1', 8, 12) !== 'AVI ') return null;
  const i = cab.indexOf('avih', 12, 'latin1');
  if (i < 0 || i + 8 + 20 > cab.length) return null;
  const usPorFotograma = cab.readUInt32LE(i + 8);
  const fotogramas = cab.readUInt32LE(i + 8 + 16);
  return usPorFotograma > 0 && fotogramas > 0 ? (usPorFotograma * fotogramas) / 1e6 : null;
}

// ── Entrada ─────────────────────────────────────────────────────────────────────────────────────────────────────

const RE_MATROSKA = /\.(mkv|mka|mk3d|webm)$/i;
const RE_MP4 = /\.(mp4|m4v|mov|m4a|3gp)$/i;

/**
 * Pistas de un vídeo: [{ tipo:'video'|'audio'|'subtitulos', idioma (ISO 639-1 o null), nombre?, codec?, forzada? }]
 * o null si el formato no guarda pistas con idioma (avi, mpg…) o no se pudo leer.
 */
export async function pistasDeVideo(ruta) {
  const ext = path.extname(ruta);
  if (!RE_MATROSKA.test(ext) && !RE_MP4.test(ext)) return null;
  let fh;
  try {
    fh = await fs.open(ruta, 'r');
    const { size } = await fh.stat();
    // Por la extensión se elige el primer intento; un .mp4 que en realidad es Matroska (o al revés) también se lee.
    const orden = RE_MATROSKA.test(ext) ? [leerMatroska, leerMp4] : [leerMp4, leerMatroska];
    for (const lector of orden) {
      const r = await lector(fh, size).catch(() => null);
      if (r) return r;
    }
    return null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/**
 * Resumen de idiomas de una o varias copias (episodios, partes): { audio:[…], subtitulos:[…] } sin repetidos, en el
 * orden en que aparecen; null si ningún fichero dijo nada. Las pistas de subtítulos externos (.srt junto al vídeo)
 * no están aquí: las detecta el nombre (`nombre-audiovisual`).
 */
export async function idiomasDeVideos(rutas, { max = 3 } = {}) {
  const audio = [], subtitulos = [];
  let alguno = false;
  for (const r of rutas.slice(0, max)) {
    const pistas = await pistasDeVideo(r);
    if (!pistas) continue;
    alguno = true;
    for (const p of pistas) {
      if (!p.idioma) continue;
      const lista = p.tipo === 'audio' ? audio : p.tipo === 'subtitulos' ? subtitulos : null;
      if (lista && !lista.includes(p.idioma)) lista.push(p.idioma);
    }
  }
  return alguno ? { audio, subtitulos } : null;
}

/**
 * Duración de un vídeo en SEGUNDOS leyendo solo su cabecera (Matroska, MP4/MOV, AVI), o null si el formato no la
 * guarda a mano (mpg, vob, ts) o no se pudo leer. Sirve para distinguir un documental de televisión (≈ 45-60 min) de
 * un largometraje (≥ 80 min) cuando el nombre no lo dice (scout·certeza).
 */
export async function duracionDeVideo(ruta) {
  const ext = path.extname(ruta);
  const lectores = RE_MATROSKA.test(ext) ? [duracionMatroska, duracionMp4]
    : RE_MP4.test(ext) ? [duracionMp4, duracionMatroska]
      : /\.(avi|divx)$/i.test(ext) ? [duracionAvi] : null;
  if (!lectores) return null;
  let fh;
  try {
    fh = await fs.open(ruta, 'r');
    const { size } = await fh.stat();
    for (const lector of lectores) {
      const r = await lector(fh, size).catch(() => null);
      if (r) return r;
    }
    return null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}
