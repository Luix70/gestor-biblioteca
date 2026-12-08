/**
 * ¿MÚSICA O AUDIOLIBRO? — decide qué es una carpeta de AUDIO sin documentos, sin IA.
 *
 * Por qué hace falta: para la ingesta, «carpeta con audio y como mucho un PDF» es un audiolibro
 * (audiolibro·esCarpetaAudiolibro), porque al Inbox solo llegan cosas de la biblioteca. SCOUT, en cambio, recorre
 * unidades enteras donde conviven discos ripeados y audiolibros, y un ripeo de CD tratado como audiolibro acabaría
 * catalogado en la biblioteca con el grupo como «autor». Hay que separarlos ANTES.
 *
 * Se suman indicios de cada lado; gana el que saque 2 o más puntos de ventaja; si no, «dudoso» (no se mueve, se
 * informa). Los indicios fuertes valen 3:
 *   AUDIOLIBRO: .m4b/.aa/.aax (formatos de audiolibro), «audiolibro/audiobook/unabridged/leído por…» en el nombre o
 *               la ruta, género ID3 «Audiobook/Speech/Hörbuch», narrador en los comentarios, pistas «Capítulo N»,
 *               pistas largas (media > 15 min), libro en PDF/EPUB al lado.
 *   MÚSICA:     .cue + .log de ripeo (EAC/XLD) — la huella de un CD ripeado —, formatos sin pérdida (FLAC/APE/WV),
 *               género ID3 musical, «Artista - Álbum (Año)», «Discography/OST/Greatest Hits/320kbps»,
 *               6-30 pistas de 2-10 minutos (la forma de un disco).
 *   PODCAST:    «podcast/episodio/episode/Ep. N» en el nombre o la ruta, género ID3 «Podcast», ficheros con fecha
 *               («2019-05-03 …»), muchos episodios de 20-90 min, un feed .rss/.xml/.opml al lado.
 *
 * Además de la decisión devuelve `probabilidades` (los puntos +1 de cada lado, normalizados): SCOUT las guarda en la
 * _guia.json de lo que no puede decidir (_INDEFINIDOS: «¿música o podcast?»).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { leerMetadatosAudio, esAudio } from './lector-audio.js';

const RE_NOMBRE_AUDIOLIBRO = /\b(audio\s*-?\s*libros?|audio\s*-?\s*books?|livres?\s*audio|h[öo]rb[üu]ch(er)?|audiolibro|unabridged|abridged|integral|narrad[oa]|narrated|le[íi]do\s+por|read\s+by|dramatizad[oa]|radioteatro|radionovela)\b/i;
const RE_PISTA_CAPITULO = /\b(cap[ií]tulo|chapter|chapitre|kapitel|capitolo|parte|part|track\s*\d{3})\b/i;
const RE_GENERO_AUDIOLIBRO = /\b(audio\s*books?|audiolibros?|speech|spoken(\s*word)?|h[öo]rbuch|books?\s*&?\s*spoken|literatura|literature|lectura|narrativa|cuentos?|lectures?|conferencias?)\b/i;
const RE_GENERO_MUSICA = /\b(rock|pop|jazz|blues|classical|cl[aá]sica|soundtrack|banda\s*sonora|electronic|electr[oó]nica|dance|house|techno|metal|punk|folk|country|reggae|hip[\s-]?hop|rap|r&b|soul|funk|disco|flamenco|salsa|tango|bolero|latin|world|new\s*age|ambient|indie|alternative|gospel|opera|[oó]pera|chanson|canci[oó]n|copla|rumba|ska|grunge|trance|instrumental|orchestral|piano|guitar)\b/i;
const RE_NOMBRE_MUSICA = /\b(discograf[ií]a|discography|greatest\s+hits|grandes\s+[eé]xitos|best\s+of|lo\s+mejor\s+de|ost|soundtrack|banda\s+sonora|remaster(ed)?|deluxe(\s+edition)?|flac|ape|320\s*kbps|lossless|vinyl|vinilo|single|ep|lp)\b/i;
const RE_NOMBRE_PODCAST = new RegExp('\\b(podcasts?|episodios?|episodes?|ep\\.?\\s*\\d{1,4}|programa\\s*\\d+|radio\\s*show|feed)\\b', 'i');
// Libreto de un disco: por su nombre o por la carpeta de escaneos/carátulas donde está.
const RE_LIBRETO = /(^|[\\/])(scans?|escaneos?|artwork|art|covers?|car[aá]tulas?|booklets?|libretos?|inlays?)[\\/]|booklet|libreto|inlay|liner\s*notes/i;
// Formas y catálogos de la música clásica, y la música tradicional india (no aparecen en títulos de audiolibros).
const RE_OBRA_MUSICAL = new RegExp('\\b(symphon(y|ie|ies)|sinfon[ií]as?|sinfonie|concert(o|i|os)|klavierkonzert(e)?|violinkonzert|sonat(a|e|as|en)'
  + '|quartet(t|te)?s?|cuarteto|quintet(t|te)?|trio\\s+(no|op)|lieder|nocturnes?|pr[eé]ludes?|preludios?|fugues?|cantat(a|as|e|en)'
  + '|requiem|oratori(o|um)|opera\\s+(arias|omnia)|arias|ouverture|overture|suites?\\s+(no|for|pour|bwv)|variations|etudes?|walz(er|es)'
  + '|op\\.?\\s*\\d+|opus\\s*\\d+|bwv\\s*\\d+|kv?\\.?\\s*\\d{2,3}[a-z]?\\b|hob\\.?\\s*[ivx]+|d\\.?\\s*\\d{3}\\b|rv\\s*\\d+'
  + '|ragas?|raag|sitar|sarod|santoor|shehnai|sarangi|tabla|bansuri|carnatic|hindustani|gregorian|gregoriano|plainchant)\\b', 'i');
// Lo inequívoco, para la ruta: catálogos (Op., BWV, KV, Hob., D, RV), una forma con número o tonalidad («Symphony No.
// 3», «Concerto in D»), la música india y el gregoriano.
const RE_OBRA_MUSICAL_RUTA = new RegExp('\\b(op\\.?\\s*\\d+|opus\\s*\\d+|bwv\\s*\\d+|kv\\.?\\s*\\d{2,3}|hob\\.?\\s*[ivx]+|rv\\s*\\d+'
  + '|(symphon\\w*|sinfon\\w*|concert\\w*|sonat\\w*|quartet\\w*|cuarteto|klavierkonzert\\w*|cantat\\w*|suite)\\s+(no|nr|n[º°]|in|en|op|bwv)\\b'
  + '|ragas?|raag|sitar|sarod|santoor|shehnai|sarangi|tabla|bansuri|carnatic|hindustani|gregorian|gregoriano|plainchant)\\b', 'i');
// …o por llamarse como el NÚMERO DE CATÁLOGO del sello («HMX2908164.pdf», «CDH55455.pdf»): unas letras y 4+ cifras.
const RE_NUMERO_CATALOGO = /^[a-z]{1,5}[\s_-]?\d{4,}([\s_-]?[a-z0-9]{1,3})?$/i;

/** ¿Es el LIBRETO de un disco (y no el libro de un audiolibro o de un curso)? `ruta` = nombre o ruta relativa. */
export function esLibretoDeDisco(ruta) {
  const s = String(ruta || '');
  return RE_LIBRETO.test(s) || RE_NUMERO_CATALOGO.test(path.parse(s).name);
}
const RE_FECHA_PISTA = new RegExp('(?<!\\d)(19|20)\\d{2}[-_.](0[1-9]|1[0-2])[-_.](0[1-9]|[12]\\d|3[01])(?!\\d)');
const RE_GENERO_PODCAST = new RegExp('\\bpodcasts?\\b', 'i');
// Lo que dice el .txt/.nfo que acompaña: la ficha de un audiolibro o la de un disco.
const RE_TXT_AUDIOLIBRO = new RegExp('narrad[oa]r?|narrated|le[ií]d[oa]\\s+por|read\\s+by|unabridged|sinopsis|synopsis|audio\\s*-?\\s*libro|audio\\s*-?\\s*book|\\bcap[ií]tulos?\\b|\\bchapters?\\b', 'i');
const RE_TXT_DISCO = new RegExp('tracklist|track\\s*list|ripped|exact\\s*audio\\s*copy|\\blabel\\b|\\bsello\\b|\\bkbps\\b|genre\\s*:', 'i');
const EXT_AUDIOLIBRO = new Set(['.m4b', '.aa', '.aax']);
const EXT_SIN_PERDIDA = new Set(['.flac', '.ape', '.wv', '.alac', '.aiff', '.aif']);

/**
 * @param {string} dir  carpeta de audio (sus ficheros directos; los «CD1/CD2» de debajo también cuentan)
 * @param {{rutaRel?:string, leerEtiquetas?:boolean, obraConocida?:(nombre:string)=>Promise<object|null>}} opts
 *   leerEtiquetas: abrir 3 pistas para el ID3 (por defecto sí); obraConocida: cotejo del nombre con el Fichero/la
 *   biblioteca (utils/obra-conocida.js) — un «autor + título» de un libro que existe es un audiolibro.
 * @returns {Promise<{tipo:'musica'|'audiolibro'|'podcast'|'dudoso', puntos:{musica:number, audiolibro:number, podcast:number}, probabilidades:object, señales:string[],
 *           artista?:string|null, titulo?:string|null, anio?:number|null, pistas:number}>}
 */
export async function musicaOAudiolibro(dir, { rutaRel = '', leerEtiquetas = true, obraConocida = null } = {}) {
  const ficheros = await listarHastaNivel2(dir);
  const audios = ficheros.filter((f) => esAudio(f.n)).sort((a, b) => a.rel.localeCompare(b.rel, 'es', { numeric: true }));
  const pts = { musica: 0, audiolibro: 0, podcast: 0 };
  const señales = [];
  const ICONO = { musica: '🎵', audiolibro: '📖', podcast: '🎙️' };
  const sumar = (lado, n, texto) => { pts[lado] += n; señales.push(`${ICONO[lado]} ${texto}`); };
  const nombre = path.basename(dir);
  const textoRuta = `${rutaRel} ${nombre}`.replace(/[._]/g, ' ');

  // ── Formato ─────────────────────────────────────────────────────────────────────────────────────────────
  const exts = new Set(audios.map((f) => path.extname(f.n).toLowerCase()));
  if ([...exts].some((e) => EXT_AUDIOLIBRO.has(e))) sumar('audiolibro', 3, 'formato de audiolibro (.m4b/.aa/.aax)');
  if ([...exts].some((e) => EXT_SIN_PERDIDA.has(e))) sumar('musica', 2, 'audio sin pérdida (FLAC/APE/WV)');

  // ── Ficheros de un ripeo de CD ──────────────────────────────────────────────────────────────────────────
  const tieneCue = ficheros.some((f) => /\.cue$/i.test(f.n));
  const logs = ficheros.filter((f) => /\.log$/i.test(f.n));
  let logDeRipeo = false;
  for (const l of logs.slice(0, 2)) {
    try {
      const txt = (await fs.readFile(l.abs)).subarray(0, 4000).toString('latin1');
      if (/exact\s*audio\s*copy|\bEAC\b|\bXLD\b|X\s*Lossless\s*Decoder|dBpoweramp|CUETools|AccurateRip/i.test(txt)) { logDeRipeo = true; break; }
    } catch { /* ilegible: no cuenta */ }
  }
  if (logDeRipeo) sumar('musica', 3, 'log de ripeo (EAC/XLD/dBpoweramp)');
  else if (tieneCue) sumar('musica', 2, 'hoja .cue de un CD');
  if (ficheros.some((f) => /\.(accurip|m3u8?)$/i.test(f.n))) sumar('musica', 1, 'lista .m3u/.accurip');

  // ── Nombres ─────────────────────────────────────────────────────────────────────────────────────────────
  if (RE_NOMBRE_AUDIOLIBRO.test(textoRuta)) sumar('audiolibro', 3, 'la ruta dice audiolibro');
  if (RE_NOMBRE_MUSICA.test(textoRuta)) sumar('musica', 2, 'la ruta dice discografía/OST/FLAC…');
  if (RE_NOMBRE_PODCAST.test(textoRuta)) sumar('podcast', 3, 'la ruta dice podcast/episodio');
  const episodios = audios.filter((f) => RE_NOMBRE_PODCAST.test(f.n.replace(/[._]/g, ' ')) || RE_FECHA_PISTA.test(f.n)).length;
  if (audios.length >= 2 && episodios >= audios.length / 2) sumar('podcast', 2, `${episodios} pista(s) con «episodio» o fecha`);
  if (ficheros.some((f) => /\.(rss|opml)$/i.test(f.n) || /^feed\.xml$/i.test(f.n))) sumar('podcast', 2, 'feed RSS/OPML al lado');
  const capitulos = audios.filter((f) => RE_PISTA_CAPITULO.test(f.n.replace(/[._]/g, ' '))).length;
  if (audios.length && capitulos >= audios.length / 2) sumar('audiolibro', 2, `${capitulos} pista(s) «Capítulo/Chapter/Parte»`);
  // El LIBRETO de un disco («Scans/booklet.pdf», «Artwork/CDH55455.pdf», «digibooklet.pdf») no es el libro de un
  // audiolibro: lo dicen su nombre o la carpeta de escaneos donde está (segundo seco de M:, 6-dic: Satie, Couperin).
  const esLibreto = (f) => esLibretoDeDisco(f.rel || f.n);
  const libros = ficheros.filter((f) => /\.(pdf|epub|mobi|azw3?)$/i.test(f.n));
  if (libros.length && libros.every(esLibreto)) sumar('musica', 1, 'libreto del disco en PDF');
  else if (libros.length) sumar('audiolibro', 1, 'libro en PDF/EPUB al lado');
  // ── Textos acompañantes (.txt/.nfo): la ficha de un audiolibro («Narrador: …», sinopsis, capítulos) o la de un disco
  //    (lista de pistas, «ripped with EAC», sello). Se leen los dos primeros, 8 KB de cada uno.
  for (const t of ficheros.filter((x) => /\.(txt|nfo)$/i.test(x.n)).slice(0, 2)) {
    try {
      const txt = (await fs.readFile(t.abs)).subarray(0, 8192).toString('latin1');
      if (RE_TXT_AUDIOLIBRO.test(txt)) sumar('audiolibro', 2, `«${t.n}» describe un audiolibro`);
      else if (RE_TXT_DISCO.test(txt)) sumar('musica', 1, `«${t.n}» describe un disco`);
      else if (/podcast|episod/i.test(txt)) sumar('podcast', 1, `«${t.n}» habla de episodios`);
    } catch { /* ilegible: no cuenta */ }
  }

  // ── ¿Obra conocida? «Yourcenar.MemoriasDeAdriano» = autor + título de un libro que existe → audiolibro.
  let obra = null;
  let obraFuerteSinPruebas = false;   // se contó fuerte (+4) ANTES de ver las etiquetas y la forma de las pistas
  if (obraConocida) {
    try { obra = await obraConocida(nombre); } catch { obra = null; }
    // Con huella clara de DISCO ripeado (log de EAC, .cue, FLAC: ≥3 puntos ya) el nombre coincidente pesa poco: hay libros
    // con título de álbum y el grupo como autor (el de letras de «The Wall», de Pink Floyd, está en el Fichero).
    const fuerte = pts.musica < 3;
    if (obra) sumar('audiolibro', fuerte ? 4 : 1, `«${obra.titulo}»${obra.autor ? ` de ${obra.autor}` : ''} es un libro conocido (${obra.enBiblioteca ? 'lo tiene la biblioteca' : 'Fichero'})${fuerte ? '' : ', pero la carpeta es un disco ripeado'}`);
    if (!fuerte) obra = null;   // los datos del disco mandan
    obraFuerteSinPruebas = !!obra;
  }

  // ── Formas de la MÚSICA CLÁSICA o tradicional en la ruta o las pistas («Symphony No.3», «Op.161, D887», «BWV 4»,
  //    «Klavierkonzerte», «Raga», «Sarod»): sus movimientos de 15-25 min y sus etiquetas pobres la hacían pasar por
  //    audiolibro (segundo seco de M:, 6-dic: RCA Red Seal, Philips Original Jackets, Mahler, Saaz — 130 discos dudosos).
  //    Una palabra suelta en un título no basta («Volume 4 - A Sensual Symphony» es un audiolibro): en las PISTAS la
  //    forma tiene que repetirse (≥ 2 y ≥ 30 %); en la RUTA solo cuentan las inequívocas (nº de catálogo, «Symphony No.»,
  //    raga e instrumentos indios, gregoriano).
  const conForma = audios.filter((f) => RE_OBRA_MUSICAL.test(f.n.replace(/[._]/g, ' ')));
  const enRuta = textoRuta.match(RE_OBRA_MUSICAL_RUTA);
  if (conForma.length >= Math.max(2, audios.length * 0.3)) sumar('musica', 3, `${conForma.length} pista(s) con forma musical («${conForma[0].n.replace(/[._]/g, ' ').match(RE_OBRA_MUSICAL)[0].trim()}»)`);
  else if (enRuta) sumar('musica', 3, `forma musical en la ruta («${enRuta[0].trim()}»)`);

  const mAlbum = nombre.match(/^(.+?)\s+-\s+(?:(\d{4})\s+-\s+)?(.+?)(?:\s*[\[(](\d{4})[\])])?(?:\s*[\[(][^\])]*[\])])*$/);
  if (mAlbum && (mAlbum[2] || mAlbum[4])) sumar('musica', 1, 'nombre «Artista - Álbum (Año)»');

  // ── Etiquetas ID3 de 3 pistas (primera, central, última) ─────────────────────────────────────────────────
  let artista = null, titulo = null, anio = null;
  if (leerEtiquetas && audios.length) {
    const muestra = [...new Set([0, Math.floor(audios.length / 2), audios.length - 1])].map((i) => audios[i]);
    const metas = (await Promise.all(muestra.map((f) => leerMetadatosAudio(f.abs)))).filter(Boolean);
    const generos = metas.map((m) => m.genero).filter(Boolean).join(' ');
    if (generos && RE_GENERO_PODCAST.test(generos)) sumar('podcast', 3, `género ID3 «${generos.slice(0, 30)}»`);
    else if (generos && RE_GENERO_AUDIOLIBRO.test(generos)) sumar('audiolibro', 3, `género ID3 «${generos.slice(0, 30)}»`);
    else if (generos && RE_GENERO_MUSICA.test(generos)) sumar('musica', 3, `género ID3 «${generos.slice(0, 30)}»`);
    if (metas.some((m) => m.narrador)) sumar('audiolibro', 2, 'narrador en las etiquetas');
    const duraciones = metas.map((m) => m.duracion).filter((d) => d > 0);
    if (duraciones.length) {
      const media = duraciones.reduce((s, d) => s + d, 0) / duraciones.length;
      // Pistas largas: audiolibro… o podcast, si ya hay indicios de podcast (episodios de 20-90 min).
      if (media > 15 * 60 && pts.podcast > 0 && media <= 100 * 60) sumar('podcast', 1, `episodios de ~${Math.round(media / 60)} min`);
      // Con .cue o log de ripeo una pista larga es la IMAGEN de un CD entero (un FLAC por disco), no un capítulo.
      else if (media > 15 * 60 && !tieneCue && !logDeRipeo) sumar('audiolibro', 2, `pistas largas (media ${Math.round(media / 60)} min)`);
      else if (media >= 120 && media <= 600 && audios.length >= 6 && audios.length <= 30) sumar('musica', 2, `${audios.length} pistas de ~${Math.round(media / 60)} min (forma de disco)`);
    }
    artista = metas.map((m) => m.albumArtist || m.artista).find(Boolean) || null;
    titulo = metas.map((m) => m.album).find(Boolean) || null;
    anio = metas.map((m) => m.anio).find(Boolean) || null;
  }
  // ── El libro conocido por el NOMBRE se contó fuerte porque aún no había huella de disco; si las etiquetas y la forma
  //    de las pistas la dan después (género ID3 de música, 6-30 pistas de 2-10 min, forma musical), pesa como débil:
  //    «Erik Satie - 3 Gymnopedies & other piano works (Pascal Roge) [mp3]» con su libreto escaneado es un CD ripeado,
  //    aunque la partitura «3 Gymnopédies» de Satie esté en el Fichero (usuario, 8-dic).
  if (obraFuerteSinPruebas && pts.musica >= 3) {
    sumar('audiolibro', -3, `…pero las etiquetas y las pistas son de un disco: el libro conocido pesa poco`);
    obra = null;
  }
  // ── ¿Obra conocida por las ETIQUETAS? La carpeta dice solo el título («Cyrano de Bergerac/Disc 01…03») y el autor
  //    está en el ID3 (artista «Edmond Rostand», álbum «Cyrano de Bergerac»): «autor - título» de un libro que existe
  //    es un audiolibro, partido en discos por la capacidad del CD (usuario, 5-dic), no un disco de música.
  if (obraConocida && !obra && artista && titulo && !señales.some((s) => s.includes('es un libro conocido'))) {
    let porEtiquetas = null;
    try { porEtiquetas = await obraConocida(`${artista} - ${titulo}`); } catch { porEtiquetas = null; }
    if (porEtiquetas) {
      const fuerte = pts.musica < 3;
      sumar('audiolibro', fuerte ? 4 : 1, `«${porEtiquetas.titulo}» de ${porEtiquetas.autor || artista} (etiquetas ID3) es un libro conocido (${porEtiquetas.enBiblioteca ? 'lo tiene la biblioteca' : 'Fichero'})${fuerte ? '' : ', pero la carpeta es un disco ripeado'}`);
      if (fuerte) obra = porEtiquetas;
    }
  }
  // Muchas pistas cortas numeradas sin otra pista: típico de un audiolibro troceado en «Track 001…200».
  if (audios.length > 40 && pts.musica === 0) sumar('audiolibro', 1, `${audios.length} pistas`);

  if (!artista && mAlbum) artista = mAlbum[1].trim();
  if (!titulo && mAlbum) titulo = mAlbum[3].trim();
  if (!anio && mAlbum) anio = Number(mAlbum[2] || mAlbum[4]) || null;

  // Gana el lado con 2 o más puntos de ventaja sobre el segundo; si no, «dudoso».
  const orden = Object.entries(pts).sort((a, b) => b[1] - a[1]);
  const tipo = orden[0][1] - orden[1][1] >= 2 ? orden[0][0] : 'dudoso';
  // Probabilidades: (puntos + 1) normalizados, para que «sin indicios» quede repartido y no en 0/0.
  const suma = orden.reduce((s, [, v]) => s + v + 1, 0);
  const probabilidades = Object.fromEntries(orden.map(([k, v]) => [k, Math.round(((v + 1) / suma) * 100) / 100]));
  return { tipo, puntos: pts, probabilidades, señales, artista, titulo: titulo || nombre, anio, pistas: audios.length, obra };
}

/** Ficheros de la carpeta y de sus subcarpetas directas (los discos «CD1», «CD2» de un mismo álbum). */
async function listarHastaNivel2(dir) {
  const out = [];
  let ents = [];
  try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.') || e.name.startsWith('@')) continue;
    const abs = path.join(dir, e.name);
    if (e.isFile()) out.push({ n: e.name, rel: e.name, abs });
    else if (e.isDirectory()) {
      let sub = [];
      try { sub = await fs.readdir(abs, { withFileTypes: true }); } catch { continue; }
      for (const s of sub) if (s.isFile()) out.push({ n: s.name, rel: `${e.name}/${s.name}`, abs: path.join(abs, s.name) });
    }
  }
  return out;
}
