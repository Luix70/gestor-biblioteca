/**
 * CONSULTAS al índice local de IMDb (`imdb.db`, lo construye scripts/etl-imdb.js con los volcados públicos de
 * datasets.imdbws.com — uso personal, no comercial).
 *
 * Para qué: SCOUT (y mañana la videoteca) adivina por el NOMBRE si una carpeta es película, documental o serie
 * («FDR.A.Presidency.Revealed.2005.1of2.mkv» salía película 72 % / documental 28 %). IMDb lo SABE: el título de
 * 2005 «FDR: A Presidency Revealed» es un tvMovie con género Documentary. Sin red, sin IA, en milisegundos.
 *
 *   buscarEnImdb(titulo, {anio, tipos, limite})  → candidatos ordenados (título exacto en cualquier idioma, año, votos)
 *   identificarAudiovisual(titulo, {anio})       → { tipo: pelicula|documental|serie|corto…, documental, ficha, seguro } o null
 *   claveTitulo(texto)                            → la clave de comparación (la usa también el ETL: UNA sola regla)
 *
 * Solo lectura y síncrono (better-sqlite3), todas las consultas por índice. Sin `imdb.db`, `disponible()` es false
 * y todo devuelve vacío/null — nunca rompe a quien llama.
 * Ruta: PATH_IMDB, o `imdb.db` junto a fichero.db (PATH_FICHERO).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Dónde está (o se construye) imdb.db. */
export function rutaImdb() {
  const v = process.env.PATH_IMDB;
  if (v && v.trim()) return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
  const f = process.env.PATH_FICHERO;
  const base = f && path.isAbsolute(f) ? f : path.resolve(RAIZ, f || 'Fichero');
  const junto = path.join(/\.db$/i.test(base) ? path.dirname(base) : base, 'imdb.db');
  // Si junto al Fichero indicado no está, la de la carpeta Fichero de la app: «scout --fichero U:\Fichero\fichero.db»
  // buscaba U:\Fichero\imdb.db, que no existe (se construyó en D:\gestor-biblioteca\Fichero), y el seco de M: salió
  // ENTERO sin IMDb ni idioma original, sin un solo aviso (7-dic).
  const deLaApp = path.join(RAIZ, 'Fichero', 'imdb.db');
  return fs.existsSync(junto) || !fs.existsSync(deLaApp) ? junto : deLaApp;
}

// Artículos iniciales que no distinguen («The Matrix» = «Matrix»), en los idiomas habituales de los ripeos.
const ARTICULOS = new Set(['the', 'a', 'an', 'el', 'la', 'los', 'las', 'le', 'les', 'l', 'il', 'lo', 'gli', 'i',
  'der', 'die', 'das', 'de', 'het', 'o', 'os', 'as', 'un', 'una', 'une']);

/**
 * Clave de comparación de un título: minúsculas, sin tildes, «&» = «and», solo letras y cifras separadas por un
 * espacio, sin artículo inicial. «FDR: A Presidency Revealed» y «FDR.A.Presidency.Revealed» dan la misma.
 */
/** Artículos y preposiciones que un ripeo cambia sin cambiar el título («de la» / «del», «the»…). */
const VACIAS = new Set(['a', 'al', 'an', 'and', 'de', 'del', 'des', 'di', 'du', 'e', 'el', 'en', 'et', 'i', 'il', 'la', 'las',
  'le', 'les', 'lo', 'los', 'of', 'the', 'un', 'una', 'une', 'y']);

export function claveTitulo(texto) {
  const palabras = String(texto || '')
    .toLowerCase()
    .normalize('NFD').replace(new RegExp('[̀-ͯ]', 'g'), '')
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .match(/[\p{L}\p{N}]+/gu) || [];
  if (palabras.length > 1 && ARTICULOS.has(palabras[0])) palabras.shift();
  return palabras.join(' ');
}

let db = null, intentado = false;
const stmts = {};

function abrir() {
  if (intentado) return db;
  intentado = true;
  const ruta = rutaImdb();
  if (!fs.existsSync(ruta)) return null;
  try {
    db = new Database(ruta, { readonly: true, fileMustExist: true });
    // Todos los títulos cuyo nombre (original, principal o cualquier «aka») tiene esa clave.
    stmts.porClave = db.prepare(`
      SELECT t.*, n.titulo AS nombre_casado, n.region
        FROM nombres n JOIN titulos t ON t.id = n.id
       WHERE n.clave = ?
       LIMIT 400`);
    // Títulos que EMPIEZAN por la clave seguida de más palabras («hearts of darkness» → «hearts of darkness a
    // filmmakers apocalypse»): las claves solo tienen letras, cifras y espacios, así que el rango [«k », «k!») es
    // exactamente «k + espacio + lo que sea», por índice.
    stmts.porPrefijo = db.prepare(`
      SELECT t.*, n.titulo AS nombre_casado, n.region
        FROM nombres n JOIN titulos t ON t.id = n.id
       WHERE n.clave >= ? AND n.clave < ?
       LIMIT 2000`);
    stmts.persona = db.prepare('SELECT nombre FROM personas WHERE id = ?');
    stmts.serie = db.prepare('SELECT titulo, anio FROM titulos WHERE id = ?');
    stmts.meta = db.prepare('SELECT v FROM meta WHERE k = ?');
    // Idioma original (Wikidata, scripts/imdb-idiomas.js): una imdb.db anterior no tiene la tabla y funciona igual.
    try {
      stmts.idiomas = db.prepare('SELECT idioma FROM idiomas_originales WHERE id = ?').pluck();
    } catch {
      stmts.idiomas = null;
    }
  } catch (e) {
    console.warn(`   [imdb] no se pudo abrir ${ruta}: ${e.message}`);
    db = null;
  }
  return db;
}

/** ¿Está construido el índice? */
export function disponible() {
  return !!abrir();
}

/** Cierra la conexión (tests y scripts que la reabren). */
export function cerrarImdb() {
  try { db?.close(); } catch { /* ya cerrada */ }
  db = null; intentado = false;
  for (const k of Object.keys(stmts)) delete stmts[k];
}

/** La ficha en forma cómoda: géneros como lista, directores por nombre, enlace a IMDb. */
function fichaDe(fila) {
  const generos = fila.generos ? fila.generos.split(',') : [];
  const directores = (fila.directores || '').split(',').filter(Boolean)
    .map((id) => stmts.persona.get(Number(id))?.nombre)
    .filter(Boolean);
  return {
    imdb: `tt${String(fila.id).padStart(7, '0')}`,
    tipo_imdb: fila.tipo,
    titulo: fila.titulo,
    titulo_original: fila.original && fila.original !== fila.titulo ? fila.original : undefined,
    anio: fila.anio || null,
    anio_fin: fila.anio_fin || undefined,
    minutos: fila.minutos || undefined,
    generos,
    nota: fila.nota ?? undefined,
    votos: fila.votos || 0,
    temporadas: fila.temporadas || undefined,
    episodios: fila.episodios || undefined,
    directores: directores.length ? directores : undefined,
    adulto: fila.adulto ? true : undefined,
    idioma_original: (() => {
      // Un episodio casi nunca tiene el suyo en Wikidata: vale el de su serie.
      let l = stmts.idiomas?.all(fila.id) || [];
      if (!l.length && fila.padre) l = stmts.idiomas?.all(fila.padre) || [];
      return l.length ? l : undefined;
    })(),
    // Episodio documental: la serie a la que pertenece («Secret History», 9x4).
    ...(fila.tipo === 'tvEpisode' && fila.padre ? (() => {
      const serie = stmts.serie.get(fila.padre);
      return { serie: serie?.titulo, serie_imdb: `tt${String(fila.padre).padStart(7, '0')}`, temporada: fila.temporada ?? undefined, episodio: fila.episodio ?? undefined };
    })() : {}),
    nombre_casado: fila.nombre_casado,
    por_prefijo: fila.por_prefijo ? true : undefined,   // casó «Título» con «Título: subtítulo» (mismo año)
    por_variante: fila.por_variante ? true : undefined, // casó cambiando solo artículos/preposiciones («de la» → «del»)
    url: `https://www.imdb.com/title/tt${String(fila.id).padStart(7, '0')}/`,
  };
}

/**
 * Títulos de IMDb que se llaman EXACTAMENTE así (en cualquier idioma/región), mejor primero:
 * año igual > año ±1 > sin año pedido; a igualdad, más votos (la obra conocida antes que el homónimo oscuro).
 * Con `anio`, los que distan más de 1 año se descartan (salvo series: su año es el de inicio).
 * @param {string} titulo
 * `episodios`: 'documentales' (por defecto: un documental suelto puede ser un episodio de una serie de la tele),
 * 'todos' o 'ninguno'. Los de FICCIÓN quedan fuera por defecto: sus títulos («Pilot», «The Beginning», «Helvetica»…)
 * casarían con cualquier película; para ellos está `episodioDeSerie` (serie + temporada + nº).
 * @param {{anio?:number, tipos?:string[], limite?:number, episodios?:'documentales'|'todos'|'ninguno'}} [op]
 */
export function buscarEnImdb(titulo, { anio = null, tipos = null, limite = 10, episodios = 'documentales' } = {}) {
  if (!abrir()) return [];
  const clave = claveTitulo(titulo);
  if (clave.length < 2) return [];
  const vistos = new Map();
  const recoger = (filas) => {
    for (const f of filas) {
      if (tipos && !tipos.includes(f.tipo)) continue;
      if (f.tipo === 'tvEpisode' && episodios !== 'todos' && !(episodios === 'documentales' && /Documentary/.test(f.generos || ''))) continue;
      if (!vistos.has(f.id)) vistos.set(f.id, f);   // un título casa a veces por varios «aka»: una vez basta
    }
  };
  recoger(stmts.porClave.all(clave));
  const esSerie = (f) => f.tipo === 'tvSeries' || f.tipo === 'tvMiniSeries';
  const distancia = (f) => {
    if (!anio || !f.anio) return anio ? 5 : 0;
    if (esSerie(f) && f.anio <= anio && anio <= (f.anio_fin || f.anio + 30)) return 0;   // una temporada dentro
    return Math.abs(f.anio - anio);
  };
  // Con año, ¿alguno casa por año? Si no, el título del fichero puede ser el de IMDb sin su subtítulo («Flight
  // from Death» = «Flight from Death: The Quest for Immortality», 2003): se buscan los que EMPIEZAN así, pero solo
  // se aceptan con el MISMO año (sin año, un prefijo casaría con demasiado).
  const conAnio = () => [...vistos.values()].some((f) => f.anio && distancia(f) <= 1);
  if (anio && !conAnio() && clave.split(' ').length >= 2) {
    recoger(stmts.porPrefijo.all(`${clave} `, `${clave}!`).filter((f) => f.anio === anio).map((f) => ({ ...f, por_prefijo: 1 })));
  }
  // VARIANTE del título en artículos/preposiciones: el ripeo escribe «Al filo de LA mañana» y el aka de IMDb es
  // «Al filo DEL mañana» (Edge of Tomorrow, 2014; usuario, 7-dic). Solo si no casó nada exacto y quedan ≥ 3 palabras
  // con contenido (o 2 en un título de ≥ 4 palabras): se miran los títulos que empiezan por la primera palabra con contenido y se comparan sin esas
  // palabras vacías. Todas las demás palabras tienen que ser las mismas y en el mismo orden.
  if (!vistos.size) {
    const esqueleto = (k) => k.split(' ').filter((w) => !VACIAS.has(w)).join(' ');
    const mio = esqueleto(clave);
    const palabras = clave.split(' ');
    const nContenido = mio.split(' ').length;
    if (nContenido >= 3 || (nContenido === 2 && palabras.length >= 4)) {
      const inicio = palabras.slice(0, palabras.indexOf(mio.split(' ')[0]) + 1).join(' ');
      const filas = stmts.porPrefijo.all(`${inicio} `, `${inicio}!`).filter((f) => esqueleto(claveTitulo(f.nombre_casado || '')) === mio);
      recoger(filas.map((f) => ({ ...f, por_variante: 1 })));
    }
  }
  // Un candidato SIN año no compite con los que casan por año (la serie «Hearts of Darkness» sin fecha frente al
  // documental de 1991).
  const hayFechados = conAnio();
  return [...vistos.values()]
    .filter((f) => !anio || (f.anio ? distancia(f) <= 1 : !hayFechados))
    // A igual año, la obra antes que un episodio que se llame igual; luego, los votos.
    .sort((a, b) => distancia(a) - distancia(b) || (a.tipo === 'tvEpisode') - (b.tipo === 'tvEpisode') || (b.votos || 0) - (a.votos || 0))
    .slice(0, limite)
    .map(fichaDe);
}

// Tipo de IMDb → tipo de SCOUT. El género Documentary manda sobre el formato (un tvMovie documental es documental).
const TIPO_SCOUT = {
  movie: 'pelicula', tvMovie: 'pelicula', video: 'pelicula',
  short: 'corto', tvShort: 'corto',
  tvSeries: 'serie', tvMiniSeries: 'serie',
  tvSpecial: 'especial',
  tvEpisode: 'episodio',   // un episodio documental (con el género) se trata como documental: una obra suelta
};

/**
 * El tipo SCOUT de una ficha de IMDb. Una serie de documentales sigue siendo una SERIE (va unida; usuario, 5-dic,
 * «faith_01…06»): el género solo convierte en documental lo que es una obra suelta (película, tvMovie, especial, corto).
 */
export function tipoScoutDe(ficha) {
  const t = TIPO_SCOUT[ficha.tipo_imdb] || 'pelicula';
  const generos = ficha.generos || [];
  if (t !== 'serie' && generos.includes('Documentary')) return 'documental';
  // Un telefilme o especial de televisión SIN ningún género de ficción y con géneros de no ficción (History,
  // Biography, News…) es un documental de la tele aunque IMDb no le ponga «Documentary»: «Vincent Van Gogh: A
  // Self-Portrait» (1961, tvMovie · History) iba a _CINE (9-dic). Una película de cine no: «Polanski» (2009, movie ·
  // Biography, Drama) es ficción, y el cine biográfico lleva casi siempre Drama.
  if (['tvMovie', 'tvSpecial'].includes(ficha.tipo_imdb) && generos.length
    && generos.every((g) => GENEROS_NO_FICCION.has(g))) return 'documental';
  return t;
}
const GENEROS_NO_FICCION = new Set(['History', 'Biography', 'News']);   // (Music/Sport: un concierto o un partido no son documentales)

/**
 * ¿Qué es esta obra audiovisual según IMDb? Devuelve
 *   { tipo:'documental'|'pelicula'|'serie'|'corto'|'especial', ficha, candidatos, seguro }
 * o null si IMDb no la conoce. `seguro` = un solo candidato, o el primero con el año exacto y muchos más votos que
 * el segundo (los homónimos existen: «Legion» hay decenas). Sin año y con varios candidatos de TIPOS distintos,
 * no es seguro.
 */
export function identificarAudiovisual(titulo, { anio = null } = {}) {
  const candidatos = buscarEnImdb(titulo, { anio, limite: 5 });
  if (!candidatos.length) return null;
  const [primero, segundo] = candidatos;
  const tipoDe = tipoScoutDe;
  // Pedido con año y el primero no lo tiene: nada que lo confirme.
  if (anio && !primero.anio) return { tipo: tipoDe(primero), documental: primero.generos.includes('Documentary'), ficha: primero, candidatos, seguro: false };
  let seguro = candidatos.length === 1;
  if (!seguro && anio && primero.anio === anio && (!segundo || segundo.anio !== anio)) seguro = true;
  if (!seguro && primero.votos >= 10 * Math.max(segundo?.votos || 0, 1) && primero.votos >= 1000) seguro = true;
  if (!seguro && candidatos.every((c) => tipoDe(c) === tipoDe(primero))) seguro = true;   // todos dicen lo mismo
  return { tipo: tipoDe(primero), documental: primero.generos.includes('Documentary'), ficha: primero, candidatos, seguro };
}

/**
 * La obra de un IDENTIFICADOR de IMDb («tt0137523», o el enlace «imdb.com/title/tt0137523/» de una nota .nfo), con
 * su tipo SCOUT. Es la prueba más firme que puede traer una descarga: no hay homónimos (usuario, 7-dic: a _CINE solo
 * lo identificado por IMDb «o por la descripción adjunta»). null si no está o no hay imdb.db.
 * @returns {{tipo:string, documental:boolean, ficha:object, candidatos:object[], seguro:true}|null}
 */
export function identificarPorId(id) {
  if (!abrir()) return null;
  const m = String(id || '').match(/tt(\d{6,9})/i);
  if (!m) return null;
  stmts.porId ||= db.prepare('SELECT * FROM titulos WHERE id = ?');
  const fila = stmts.porId.get(Number(m[1]));
  if (!fila) return null;
  const ficha = fichaDe(fila);
  const t = TIPO_SCOUT[ficha.tipo_imdb] || 'pelicula';
  const tipo = t !== 'serie' && ficha.generos.includes('Documentary') ? 'documental' : t;
  return { tipo, documental: ficha.generos.includes('Documentary'), ficha, candidatos: [ficha], seguro: true };
}

/**
 * El EPISODIO `temporada`x`episodio` de la serie `titulo` («Breaking Bad», 1, 2 → «Cat's in the Bag…»), para
 * clasificar episodios de series descargadas (usuario, 6-dic). La serie es la más votada con ese título (o la del año,
 * si se da). Devuelve { serie: <ficha>, episodio: <ficha> | null } o null si la serie no está.
 */
export function episodioDeSerie(titulo, temporada, episodio, { anio = null } = {}) {
  if (!abrir()) return null;
  const [serie] = buscarEnImdb(titulo, { anio, tipos: ['tvSeries', 'tvMiniSeries'], limite: 1, episodios: 'ninguno' });
  if (!serie) return null;
  stmts.episodio ||= db.prepare('SELECT * FROM titulos WHERE padre = ? AND temporada = ? AND episodio = ? LIMIT 1');
  const fila = stmts.episodio.get(Number(serie.imdb.slice(2)), temporada, episodio);
  return { serie, episodio: fila ? fichaDe(fila) : null };
}

/** Fecha de los volcados con que se construyó (meta del ETL), o null. */
export function fechaVolcado() {
  if (!abrir()) return null;
  return stmts.meta.get('fecha_volcado')?.v || null;
}
