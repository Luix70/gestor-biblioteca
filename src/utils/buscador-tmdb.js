/**
 * TMDB (The Movie Database) — segunda autoridad audiovisual de SCOUT, DETRÁS de la IMDb local (`buscador-imdb.js`).
 *
 * Por qué: la IMDb local solo encuentra lo que se escribe como en IMDb. Los nombres de las descargas llevan el título
 * en otro idioma («Alucarda, la hija de las tinieblas»), con faltas, pegado o mezclado con el director, y TMDB tiene
 * un buscador difuso, títulos alternativos en muchos idiomas y el enlace a IMDb (`external_ids.imdb_id`). Así que su
 * papel es casi siempre de TRADUCTOR: nombre torcido → id de IMDb → ficha de la IMDb local (la de siempre). Solo
 * cuando la obra no está en la IMDb local se usan los datos de TMDB tal cual.
 *
 * Coste: API gratuita con token (`TMDB_API_TOKEN` en .env, el «API Read Access Token» v4). Sin token, nada cambia.
 * Caché en disco (`logs/scout/cache-tmdb.json`): un repaso repetido de la misma unidad no vuelve a preguntar, y las
 * respuestas vacías también se guardan. Las llamadas van de una en una; un 429 espera lo que diga Retry-After.
 *
 * Solo lectura: nunca escribe nada en TMDB.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claveTitulo } from './buscador-imdb.js';

const API = 'https://api.themoviedb.org/3';
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUTA_CACHE = path.join(RAIZ, 'logs', 'scout', 'cache-tmdb.json');
const TIMEOUT_MS = 15000;

// Géneros de TMDB por id (los nombres en inglés son los mismos que usa IMDb: «Documentary», «History», «Drama»…,
// así que `buscador-imdb·tipoScoutDe` los entiende igual).
const GENEROS = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama',
  10751: 'Family', 14: 'Fantasy', 36: 'History', 27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance',
  878: 'Sci-Fi', 10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western',
  10759: 'Action', 10762: 'Family', 10763: 'News', 10764: 'Reality-TV', 10765: 'Sci-Fi', 10766: 'Drama',
  10767: 'Talk-Show', 10768: 'War',
};

/** ¿Hay token de TMDB? */
export const disponibleTmdb = () => Boolean(process.env.TMDB_API_TOKEN);

// ── Caché en disco ──────────────────────────────────────────────────────────────────────────────────────────────
let cache = null;
let cacheSucia = false;
function cargarCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(RUTA_CACHE, 'utf8')); } catch { cache = {}; }
  return cache;
}
/** Guarda la caché si cambió (al final de cada pasada; también la llama `pedir` cada 50 consultas nuevas). */
export function guardarCacheTmdb() {
  if (!cache || !cacheSucia) return;
  try {
    fs.mkdirSync(path.dirname(RUTA_CACHE), { recursive: true });
    fs.writeFileSync(RUTA_CACHE, JSON.stringify(cache));
    cacheSucia = false;
  } catch { /* una caché que no se guarda solo cuesta repetir consultas */ }
}

let nuevas = 0;
/**
 * GET a la API con caché. Devuelve el JSON, o null si no hay token, la red falla o TMDB no responde bien
 * (un fallo NO se guarda en la caché: la próxima pasada lo vuelve a intentar).
 */
async function pedir(ruta) {
  if (!disponibleTmdb()) return null;
  const c = cargarCache();
  if (Object.prototype.hasOwnProperty.call(c, ruta)) return c[ruta];
  for (let intento = 0; intento < 3; intento++) {
    let r;
    try {
      r = await fetch(`${API}${ruta}`, {
        headers: { Authorization: `Bearer ${process.env.TMDB_API_TOKEN}`, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (r.status === 429) {
      const espera = Math.min(Number(r.headers.get('retry-after')) || 2, 30);
      await new Promise((ok) => setTimeout(ok, espera * 1000));
      continue;
    }
    // 404 = no existe: es una respuesta (se guarda como null); cualquier otro error no.
    if (r.status === 404) { c[ruta] = null; cacheSucia = true; return null; }
    if (!r.ok) return null;
    const json = await r.json().catch(() => null);
    if (!json) return null;
    c[ruta] = json;
    cacheSucia = true;
    if (++nuevas % 50 === 0) guardarCacheTmdb();
    return json;
  }
  return null;
}

// ── Búsqueda ────────────────────────────────────────────────────────────────────────────────────────────────────
const anioDe = (fecha) => (/^\d{4}/.test(fecha || '') ? Number(fecha.slice(0, 4)) : null);

/**
 * Candidatos de TMDB para un título (películas y series; personas fuera). Cada uno:
 * { tmdb, medio:'movie'|'tv', titulo, titulo_original, anio, generos, idioma_original, votos, popularidad }.
 */
export async function buscarEnTmdb(titulo, { anio = null } = {}) {
  const q = String(titulo || '').trim();
  if (!q || !/\p{L}{2}/u.test(q)) return [];
  // search/multi no filtra por año; se pide sin él y el año se usa al decidir (un año mal puesto no lo esconde).
  const j = await pedir(`/search/multi?query=${encodeURIComponent(q)}&include_adult=false&language=en-US&page=1`);
  return (j?.results || [])
    .filter((x) => x.media_type === 'movie' || x.media_type === 'tv')
    .map((x) => ({
      tmdb: x.id,
      medio: x.media_type,
      titulo: x.title || x.name,
      titulo_original: x.original_title || x.original_name,
      anio: anioDe(x.release_date || x.first_air_date),
      generos: (x.genre_ids || []).map((g) => GENEROS[g]).filter(Boolean),
      idioma_original: x.original_language || undefined,
      votos: x.vote_count || 0,
      popularidad: x.popularity || 0,
      anio_pedido: anio || undefined,
    }));
}

/**
 * La ficha completa de un candidato, con la forma de las fichas de la IMDb local (`buscador-imdb·fichaDe`), para
 * que `scout·contrastarConImdb` la trate igual: título, año, tipo, géneros, minutos, nota, directores, idioma
 * original, y el id de IMDb si TMDB lo tiene (`imdb`) junto al suyo (`tmdb`).
 */
export async function fichaTmdb(medio, id) {
  const d = await pedir(`/${medio}/${id}?append_to_response=external_ids,credits,alternative_titles&language=en-US`);
  if (!d) return null;
  const directores = medio === 'movie'
    ? (d.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name)
    : (d.created_by || []).map((c) => c.name);
  // Títulos alternativos (otros países e idiomas): un nombre de descarga en español o en francés casa por aquí.
  const alternativos = (d.alternative_titles?.titles || d.alternative_titles?.results || []).map((t) => t.title).filter(Boolean);
  const imdb = d.external_ids?.imdb_id || d.imdb_id || undefined;
  return {
    imdb: /^tt\d+$/.test(imdb || '') ? imdb : undefined,
    tmdb: `${medio}/${id}`,
    // Los tipos de IMDb que entiende `tipoScoutDe`: una serie de TMDB es tvSeries; una película, movie.
    tipo_imdb: medio === 'tv' ? 'tvSeries' : 'movie',
    titulo: d.title || d.name,
    titulo_original: (d.original_title || d.original_name) !== (d.title || d.name) ? (d.original_title || d.original_name) : undefined,
    titulos_alternativos: alternativos.length ? alternativos : undefined,
    anio: anioDe(d.release_date || d.first_air_date),
    minutos: d.runtime || (d.episode_run_time || [])[0] || undefined,
    generos: (d.genres || []).map((g) => GENEROS[g.id] || g.name).filter(Boolean),
    nota: d.vote_average || undefined,
    votos: d.vote_count || 0,
    temporadas: d.number_of_seasons || undefined,
    episodios: d.number_of_episodes || undefined,
    directores: directores.length ? directores : undefined,
    idioma_original: d.original_language ? [d.original_language] : undefined,
  };
}

/** ¿Casa el título de un candidato (principal u original) con el buscado? Por clave: sin tildes, artículos ni signos. */
export function tituloCasaTmdb(candidato, titulo) {
  const k = claveTitulo(titulo);
  if (!k) return false;
  return [candidato.titulo, candidato.titulo_original, ...(candidato.titulos_alternativos || [])]
    .some((t) => t && claveTitulo(t) === k);
}
