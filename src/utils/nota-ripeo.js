// Las NOTAS que acompañan a un ripeo («i-Fresh Team.txt», «retrieve from vivid23 (avaxhome).txt», «X.nfo»):
// ¿publicidad del ripeador o información útil? (usuario, 5-dic: «si solo contienen publicidad del ripeador o enlaces
// son descartables, salvo que contengan información técnica o sinopsis del material: en ese caso se incorporan a la
// guía»).
//
// Función pura sobre el contenido (más un lector que entiende UTF-16, el de muchos .txt de Windows, y el arte ASCII
// de los .nfo). Sin red ni IA.

import fs from 'node:fs/promises';

/** Extensiones de nota de ripeo. */
export const RE_NOTA = /\.(txt|nfo|diz)$/i;
/** Tamaño máximo de una nota que se analiza (una más grande no es una nota: un libro en .txt, un registro…). */
export const MAX_NOTA = 64 * 1024;

/** Lee un texto en UTF-16 (con o sin BOM), UTF-8 o, si no, Latin-1 (el CP437 de los .nfo queda como símbolos). */
export function decodificarTexto(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const le = Buffer.from(buf.subarray(2));
    for (let i = 0; i + 1 < le.length; i += 2) [le[i], le[i + 1]] = [le[i + 1], le[i]];
    return le.toString('utf16le');
  }
  // UTF-16 sin BOM: la mitad de los bytes a cero.
  const muestra = buf.subarray(0, 400);
  const ceros = muestra.filter((b) => b === 0).length;
  if (muestra.length > 20 && ceros > muestra.length * 0.3) return buf.toString('utf16le');
  const utf8 = buf.toString('utf8');
  return utf8.includes('�') ? buf.toString('latin1') : utf8;
}

// Información TÉCNICA de un release (vídeo, audio, duración, idiomas…) y de CONTENIDO (sinopsis, reparto, director).
const RE_TECNICA = /\b(video|audio|codec|bit\s*rate|kbps|mbps|resolu(tion|ci[oó]n)|\d{3,4}\s*[x×]\s*\d{3,4}|fps|frame\s*rate|runtime|duraci[oó]n|duration|length|aspect|ratio|subtitles?|subt[ií]tulos|subs|languages?|idiomas?|channels?|canales|source|fuente|format|formato|container|size|tama[ñn]o)\b/gi;
const RE_CONTENIDO = /\b(plot|synopsis|sinopsis|storyline|argumento|summary|resumen|director|directed\s+by|dirigida|cast|starring|reparto|genre|g[eé]nero|imdb\s*rating|narrat(ed|or)|tracklist|track\s*list|episodes?|episodios?)\b/gi;
// Lo que dice un ripeador de sí mismo.
const RE_PUBLICIDAD = /\b(uploaded|upped|ripped|encoded|released|brought|presented)\s+(by|to\s+you)|\bvisit\b|\bdownload(ed)?\s+(from|at)|\bretrieve\s+from|\bjoin\s+us|\bseed(ing)?\b|\bthanks?\b|\bgreetz|\bteam\b|\bcrew\b|www\.|https?:\/\//i;

/**
 * Analiza el texto de una nota. Devuelve:
 *   { tipo: 'publicidad'|'informativa'|'vacia', texto, señales:string[] }
 * `texto` = la nota limpia (sin arte ASCII ni líneas vacías repetidas), lo que se incorporaría a la guía.
 */
export function analizarNota(textoBruto) {
  const lineas = String(textoBruto || '')
    .replace(/\r/g, '')
    .split('\n')
    // El arte ASCII/ANSI: líneas sin al menos 3 letras seguidas.
    .map((l) => l.replace(/[─-◿▀-▟]/g, ' ').replace(/\s+$/, ''))
    .filter((l) => /\p{L}{3,}/u.test(l));
  const texto = lineas.map((l) => l.trim()).join('\n').trim();
  if (!texto) return { tipo: 'vacia', texto: '', señales: ['sin texto'] };
  const sinEnlaces = texto.replace(/(https?:\/\/|www\.)\S+/gi, ' ');
  const tecnica = new Set((sinEnlaces.match(RE_TECNICA) || []).map((x) => x.toLowerCase()));
  const contenido = new Set((sinEnlaces.match(RE_CONTENIDO) || []).map((x) => x.toLowerCase()));
  // Prosa: un párrafo de verdad (≥ 25 palabras en una línea o en líneas seguidas sin publicidad).
  const prosa = lineas.filter((l) => !RE_PUBLICIDAD.test(l)).join(' ').split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  const señales = [];
  if (tecnica.size) señales.push(`datos técnicos: ${[...tecnica].slice(0, 5).join(', ')}`);
  if (contenido.size) señales.push(`contenido: ${[...contenido].slice(0, 5).join(', ')}`);
  // Una sinopsis es prosa sin publicidad: ≥ 30 palabras (lo que deja un ripeador de sí mismo son 5-15).
  const informativa = tecnica.size >= 3 || contenido.size >= 1 || prosa >= 30;
  if (informativa) return { tipo: 'informativa', texto: texto.slice(0, 8000), señales };
  señales.push(RE_PUBLICIDAD.test(texto) ? 'solo publicidad del ripeador / enlaces' : `${prosa} palabra(s) sin información`);
  return { tipo: 'publicidad', texto, señales };
}

/** Lee y analiza una nota del disco (null si no es una nota o es demasiado grande para serlo). */
export async function leerNota(ruta) {
  if (!RE_NOTA.test(ruta)) return null;
  const st = await fs.stat(ruta).catch(() => null);
  if (!st || st.size > MAX_NOTA) return null;
  const buf = await fs.readFile(ruta);
  return analizarNota(decodificarTexto(buf));
}
