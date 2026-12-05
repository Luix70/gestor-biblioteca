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
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { leerMetadatosAudio, esAudio } from './lector-audio.js';

const RE_NOMBRE_AUDIOLIBRO = /\b(audio\s*-?\s*libros?|audio\s*-?\s*books?|livres?\s*audio|h[öo]rb[üu]ch(er)?|audiolibro|unabridged|abridged|integral|narrad[oa]|narrated|le[íi]do\s+por|read\s+by|dramatizad[oa]|radioteatro|radionovela)\b/i;
const RE_PISTA_CAPITULO = /\b(cap[ií]tulo|chapter|chapitre|kapitel|capitolo|parte|part|track\s*\d{3})\b/i;
const RE_GENERO_AUDIOLIBRO = /\b(audio\s*books?|audiolibros?|speech|spoken(\s*word)?|h[öo]rbuch|books?\s*&?\s*spoken|literatura|literature|lectura|narrativa|cuentos?)\b/i;
const RE_GENERO_MUSICA = /\b(rock|pop|jazz|blues|classical|cl[aá]sica|soundtrack|banda\s*sonora|electronic|electr[oó]nica|dance|house|techno|metal|punk|folk|country|reggae|hip[\s-]?hop|rap|r&b|soul|funk|disco|flamenco|salsa|tango|bolero|latin|world|new\s*age|ambient|indie|alternative|gospel|opera|[oó]pera|chanson|canci[oó]n|copla|rumba|ska|grunge|trance|instrumental|orchestral|piano|guitar)\b/i;
const RE_NOMBRE_MUSICA = /\b(discograf[ií]a|discography|greatest\s+hits|grandes\s+[eé]xitos|best\s+of|lo\s+mejor\s+de|ost|soundtrack|banda\s+sonora|remaster(ed)?|deluxe(\s+edition)?|flac|ape|320\s*kbps|lossless|vinyl|vinilo|single|ep|lp)\b/i;
const EXT_AUDIOLIBRO = new Set(['.m4b', '.aa', '.aax']);
const EXT_SIN_PERDIDA = new Set(['.flac', '.ape', '.wv', '.alac', '.aiff', '.aif']);

/**
 * @param {string} dir  carpeta de audio (sus ficheros directos; los «CD1/CD2» de debajo también cuentan)
 * @param {{rutaRel?:string, leerEtiquetas?:boolean}} opts  leerEtiquetas: abrir 3 pistas para el ID3 (por defecto sí)
 * @returns {Promise<{tipo:'musica'|'audiolibro'|'dudoso', puntos:{musica:number, audiolibro:number}, señales:string[],
 *           artista?:string|null, titulo?:string|null, anio?:number|null, pistas:number}>}
 */
export async function musicaOAudiolibro(dir, { rutaRel = '', leerEtiquetas = true } = {}) {
  const ficheros = await listarHastaNivel2(dir);
  const audios = ficheros.filter((f) => esAudio(f.n)).sort((a, b) => a.rel.localeCompare(b.rel, 'es', { numeric: true }));
  const pts = { musica: 0, audiolibro: 0 };
  const señales = [];
  const sumar = (lado, n, texto) => { pts[lado] += n; señales.push(`${lado === 'musica' ? '🎵' : '📖'} ${texto}`); };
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
  const capitulos = audios.filter((f) => RE_PISTA_CAPITULO.test(f.n.replace(/[._]/g, ' '))).length;
  if (audios.length && capitulos >= audios.length / 2) sumar('audiolibro', 2, `${capitulos} pista(s) «Capítulo/Chapter/Parte»`);
  const libroAlLado = ficheros.some((f) => /\.(pdf|epub|mobi|azw3?)$/i.test(f.n));
  if (libroAlLado) sumar('audiolibro', 1, 'libro en PDF/EPUB al lado');
  const mAlbum = nombre.match(/^(.+?)\s+-\s+(?:(\d{4})\s+-\s+)?(.+?)(?:\s*[\[(](\d{4})[\])])?(?:\s*[\[(][^\])]*[\])])*$/);
  if (mAlbum && (mAlbum[2] || mAlbum[4])) sumar('musica', 1, 'nombre «Artista - Álbum (Año)»');

  // ── Etiquetas ID3 de 3 pistas (primera, central, última) ─────────────────────────────────────────────────
  let artista = null, titulo = null, anio = null;
  if (leerEtiquetas && audios.length) {
    const muestra = [...new Set([0, Math.floor(audios.length / 2), audios.length - 1])].map((i) => audios[i]);
    const metas = (await Promise.all(muestra.map((f) => leerMetadatosAudio(f.abs)))).filter(Boolean);
    const generos = metas.map((m) => m.genero).filter(Boolean).join(' ');
    if (generos && RE_GENERO_AUDIOLIBRO.test(generos)) sumar('audiolibro', 3, `género ID3 «${generos.slice(0, 30)}»`);
    else if (generos && RE_GENERO_MUSICA.test(generos)) sumar('musica', 3, `género ID3 «${generos.slice(0, 30)}»`);
    if (metas.some((m) => m.narrador)) sumar('audiolibro', 2, 'narrador en las etiquetas');
    const duraciones = metas.map((m) => m.duracion).filter((d) => d > 0);
    if (duraciones.length) {
      const media = duraciones.reduce((s, d) => s + d, 0) / duraciones.length;
      if (media > 15 * 60) sumar('audiolibro', 2, `pistas largas (media ${Math.round(media / 60)} min)`);
      else if (media >= 120 && media <= 600 && audios.length >= 6 && audios.length <= 30) sumar('musica', 2, `${audios.length} pistas de ~${Math.round(media / 60)} min (forma de disco)`);
    }
    artista = metas.map((m) => m.albumArtist || m.artista).find(Boolean) || null;
    titulo = metas.map((m) => m.album).find(Boolean) || null;
    anio = metas.map((m) => m.anio).find(Boolean) || null;
  }
  // Muchas pistas cortas numeradas sin otra pista: típico de un audiolibro troceado en «Track 001…200».
  if (audios.length > 40 && pts.musica === 0) sumar('audiolibro', 1, `${audios.length} pistas`);

  if (!artista && mAlbum) artista = mAlbum[1].trim();
  if (!titulo && mAlbum) titulo = mAlbum[3].trim();
  if (!anio && mAlbum) anio = Number(mAlbum[2] || mAlbum[4]) || null;

  const tipo = pts.musica - pts.audiolibro >= 2 ? 'musica'
    : pts.audiolibro - pts.musica >= 2 ? 'audiolibro' : 'dudoso';
  return { tipo, puntos: pts, señales, artista, titulo: titulo || nombre, anio, pistas: audios.length };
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
