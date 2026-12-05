// ¿QUÉ ES un audio suelto sin nombre útil? («Th.Wo.Im.Th.mp3»: sin título ni álbum en el ID3, solo el artista
// «Michael Gates», y una carátula incrustada). Usuario, 5-dic: «contiene esta carátula que podría ser enviada a visión
// para transcribirla y obtener el título del audiolibro y el autor».
//
// De menos a más coste:
//   1. INICIALES contra el Fichero, sin IA: «Th.Wo.Im.Th» son las primeras letras de «The Word I'm Thinking Of»; entre
//      las obras del artista del ID3 (= el autor) se busca el título que encaja con esas abreviaturas.
//   2. VISIÓN sobre la carátula incrustada: título, subtítulo, autor, narrador, editorial y si es un audiolibro o un
//      disco. Una sola llamada, solo si lo anterior no lo resolvió (y con la política de IA que mande).
// Después, el autor + título se cotejan con el Fichero (obra-conocida) para tener el ISBN del libro.

import { buscarPorAutorEnFichero } from './buscador-local.js';
import { conVision, extraerJSON } from './vision.js';

/** Palabras comparables: minúsculas, sin tildes, «I'm» → «im». */
const palabrasDe = (s) => String(s || '').toLowerCase().normalize('NFD').replace(new RegExp('[̀-ͯ]', 'g'), '')
  .replace(/['’]/g, '').match(/[a-z0-9]+/g) || [];

/**
 * ¿Es `nombre` una ABREVIATURA de `titulo`? Cada trozo del nombre («Th», «Wo», «Im», «Th») es el principio de una
 * palabra del título, en orden y seguidas desde la primera; al título le pueden sobrar hasta 2 palabras al final
 * («… Thinking Of»). Hacen falta 3 trozos o más (con 2 casarían demasiados títulos).
 */
export function casaAbreviatura(nombre, titulo) {
  const trozos = String(nombre || '').split(/[._\s-]+/).map((t) => palabrasDe(t)[0]).filter(Boolean);
  const palabras = palabrasDe(titulo);
  if (trozos.length < 3 || palabras.length < trozos.length || palabras.length > trozos.length + 2) return false;
  return trozos.every((t, i) => palabras[i].startsWith(t));
}

/** El título de `autor` del que `nombre` es abreviatura (Fichero, sin IA), o null. */
export async function tituloPorIniciales(nombre, autor) {
  if (!autor) return null;
  const obras = await buscarPorAutorEnFichero(autor).catch(() => null);
  if (!obras?.length) return null;
  const casan = obras.filter((o) => casaAbreviatura(nombre, o.titulo));
  if (!casan.length) return null;
  // Varias ediciones del mismo título: vale cualquiera (la del ISBN, si la hay).
  const titulos = new Set(casan.map((o) => palabrasDe(o.titulo).join(' ')));
  if (titulos.size > 1) return null;   // dos títulos distintos encajan: ambiguo
  const o = casan.find((x) => x.isbn) || casan[0];
  return { titulo: o.titulo, subtitulo: o.subtitulo || undefined, autor: o.autores[0] || autor, isbn: o.isbn || undefined, fuente: 'iniciales + Fichero' };
}

const PROMPT_CARATULA = `Esta es la carátula incrustada en un fichero de audio. Transcribe lo que está IMPRESO en ella.
Responde SOLO con JSON:
{"titulo": "...", "subtitulo": "... o null", "autor": "... o null", "narrador": "... o null", "editorial": "... o null",
 "tipo": "audiolibro" | "musica" | "podcast" | "desconocido"}
- "autor" es el escritor del libro (o el artista si es un disco). "narrador" solo si pone «read by»/«narrated by»/«leído por».
- "tipo": audiolibro si es un libro leído (un título de libro, «unabridged», «read by», «audiobook»…), musica si es un disco.
- No inventes: lo que no esté impreso, null.`;

/**
 * Lee la CARÁTULA con visión. `portada` = { buffer, mime? } (la de lector-audio). Devuelve
 * { titulo, subtitulo?, autor?, narrador?, editorial?, tipo, fuente } o null.
 */
export async function leerCaratula(portada) {
  if (!portada?.buffer?.length) return null;
  const base64 = Buffer.from(portada.buffer.data || portada.buffer).toString('base64');
  try {
    const txt = await conVision({ prompt: PROMPT_CARATULA, imagenes: [{ base64, mimeType: portada.mime || portada.formato || 'image/jpeg' }] });
    const r = extraerJSON(txt);
    if (!r?.titulo || typeof r.titulo !== 'string') return null;
    const limpio = (x) => (typeof x === 'string' && x.trim() && !/^(null|none|n\/a|-)$/i.test(x.trim()) ? x.trim() : undefined);
    return { titulo: r.titulo.trim(), subtitulo: limpio(r.subtitulo), autor: limpio(r.autor), narrador: limpio(r.narrador),
      editorial: limpio(r.editorial), tipo: ['audiolibro', 'musica', 'podcast'].includes(r.tipo) ? r.tipo : 'desconocido', fuente: 'carátula (visión)' };
  } catch (e) {
    console.warn(`   [audio] la carátula no se pudo leer con visión: ${e.message}`);
    return null;
  }
}
