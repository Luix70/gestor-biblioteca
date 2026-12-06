#!/usr/bin/env node
/**
 * ETL DE IMDb — construye `imdb.db` (SQLite, junto a fichero.db) con los volcados públicos de IMDb
 * (https://datasets.imdbws.com, uso personal y no comercial: https://developer.imdb.com/non-commercial-datasets/).
 *
 * Por qué (5-dic): SCOUT decide película / documental / serie por el NOMBRE del fichero, y el nombre no basta
 * («FDR.A.Presidency.Revealed.2005.1of2» salía película 72 %; «cualquiera se da cuenta de que es un documental»).
 * IMDb tiene el tipo (movie, tvMovie, tvSeries…), los géneros (Documentary), el año, la duración, la nota y los
 * títulos en cada idioma. Decisión del usuario: SQLite local (no el Atlas auxiliar: no cabe sin recortar).
 *
 * Es un trabajo de UNA VEZ (se repite cuando se bajen volcados nuevos). REANUDA por fases si se interrumpe. Como
 * series.db, es DERIVADO y reconstruible: no va en git ni en el despliegue. Se construye en `imdb.db.tmp` y solo al
 * terminar se renombra (quien consulta nunca ve un índice a medias).
 *
 *   node scripts/etl-imdb.js [--origen U:\_DUMPEDCATALOGS\Imdb] [--destino <ruta\imdb.db>] [--desde-cero]
 *   (en el PC; luego copiar imdb.db a la carpeta del Fichero del NAS)
 *
 * Ficheros (.tsv.gz, tabuladores, «\N» = vacío):
 *   title.basics   IMPRESCINDIBLE — tipo, títulos, año, minutos, géneros
 *   title.ratings  nota y votos (el homónimo famoso antes que el oscuro)
 *   title.episode  nº de episodios y temporadas de cada serie (los episodios en sí no se guardan)
 *   title.akas     títulos en cada idioma/región («El Padrino» → The Godfather)
 *   title.crew     directores            name.basics  sus nombres (solo los que se usan)
 *   wikidata-idioma-original.tsv  idioma original (no viene en IMDb; lo baja scripts/imdb-idiomas.js de Wikidata)
 * Los opcionales que falten se saltan con aviso; se pueden añadir después con --desde-cero.
 *
 * Qué se guarda: todo lo que no es episodio ni videojuego (movie, tvMovie, video, short, tvShort, tvSeries,
 * tvMiniSeries, tvSpecial), adultos incluidos con su marca; y los episodios con título propio (~4,5 M, documentales
 * y de ficción), con su serie, temporada y número.
 * Tablas:
 *   titulos(id, tipo, titulo, original, anio, anio_fin, minutos, generos, adulto, nota, votos, temporadas, episodios,
 *           directores, padre, temporada, episodio)   — padre/temporada/episodio solo en los episodios
 *   nombres(id, clave, titulo, region, fuente)   — clave = buscador-imdb·claveTitulo (UNA sola regla con la consulta)
 *   personas(id, nombre)      meta(k, v)
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import Database from 'better-sqlite3';
import { progreso } from '../src/utils/progreso-cli.js';
import { claveTitulo, rutaImdb } from '../src/utils/buscador-imdb.js';
import { cargarIdiomasEnImdb, rutaTsvIdiomas } from '../src/utils/imdb-idiomas.js';

const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const DESDE_CERO = args.includes('--desde-cero');
const ORIGEN = arg('--origen') || process.env.IMDB_VOLCADOS || 'U:/_DUMPEDCATALOGS/Imdb';
const DESTINO = arg('--destino') || rutaImdb();
const TMP = `${DESTINO}.tmp`;

const TIPOS_GUARDADOS = new Set(['movie', 'tvMovie', 'video', 'short', 'tvShort', 'tvSeries', 'tvMiniSeries', 'tvSpecial']);
// EPISODIOS con título propio (~4,5 M de 10 M), con su serie, temporada y número:
//   · los DOCUMENTALES (usuario, 5-dic: «The Lost Legions of Varus», 2001, no salía — es el 9x4 de «Secret History»):
//     muchos documentales sueltos son episodios de una serie de la tele;
//   · y los de FICCIÓN (usuario, 6-dic: «nos podría ser útil en el futuro para clasificar los episodios de las series
//     descargadas»): «Breaking.Bad.S01E02.mkv» → serie + 1x02 → «Cat's in the Bag…».
// «Episode #1.2», «Folge 12», «12/03/2001»: sin título propio, no se guardan (la numeración ya está en la serie).
const RE_EPISODIO_SIN_TITULO = /^(episode|épisode|episodio|epizod|folge|afl(evering)?|cap[ií]tulo|programa|part|parte|#|\d)[\s#.\d/:-]*$|^[\d\s.#/:-]+$/i;
const guardarEpisodio = (tipo, titulo) => tipo === 'tvEpisode' && !RE_EPISODIO_SIN_TITULO.test(String(titulo).trim());
const LOTE = 50_000;   // filas por transacción

const fichero = (nombre) => path.join(ORIGEN, `${nombre}.tsv.gz`);
const hay = (nombre) => fs.existsSync(fichero(nombre));

if (!hay('title.basics')) {
  console.error(`Falta ${fichero('title.basics')} (imprescindible). Bájalo de https://datasets.imdbws.com/`);
  process.exit(1);
}
if (DESDE_CERO && fs.existsSync(TMP)) fs.rmSync(TMP);

const db = new Database(TMP);
db.pragma('journal_mode = OFF');   // derivado y reconstruible: velocidad antes que durabilidad
db.pragma('synchronous = OFF');
db.pragma('cache_size = -200000'); // ~200 MB de caché para los UPDATE por id
db.exec(`
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS titulos (
    id INTEGER PRIMARY KEY, tipo TEXT, titulo TEXT, original TEXT, anio INTEGER, anio_fin INTEGER,
    minutos INTEGER, generos TEXT, adulto INTEGER, nota REAL, votos INTEGER,
    temporadas INTEGER, episodios INTEGER, directores TEXT,
    padre INTEGER, temporada INTEGER, episodio INTEGER
  );
  CREATE TABLE IF NOT EXISTS nombres (id INTEGER, clave TEXT, titulo TEXT, region TEXT, fuente INTEGER);
  CREATE TABLE IF NOT EXISTS personas (id INTEGER PRIMARY KEY, nombre TEXT);
`);
const leerMeta = (k) => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null;
const ponerMeta = (k, v) => db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
const faseHecha = (f) => leerMeta(`fase_${f}`) === 'hecha';
const marcarFase = (f) => ponerMeta(`fase_${f}`, 'hecha');

/** «tt0123456» / «nm0000001» → 123456 / 1 (enteros: 3 M ids caben en un Set sin gastar cientos de MB). */
const idNum = (s) => Number(String(s).slice(2));
const nulo = (v) => (v === '\\N' || v === '' || v === undefined ? null : v);
const entero = (v) => { const n = Number(nulo(v)); return Number.isFinite(n) && nulo(v) !== null ? n : null; };

/**
 * Recorre un .tsv.gz fila a fila (sin la cabecera), con progreso por bytes comprimidos leídos (el total se
 * conoce; las filas no). `alLote(filas)` recibe bloques de LOTE filas ya partidas por tabuladores.
 */
async function recorrer(nombre, etiqueta, alLote) {
  const ruta = fichero(nombre);
  const total = fs.statSync(ruta).size;
  const MB = 1024 * 1024;
  const p = progreso(Math.ceil(total / MB), etiqueta);
  const crudo = fs.createReadStream(ruta);
  const lineas = readline.createInterface({ input: crudo.pipe(zlib.createGunzip()), crlfDelay: Infinity });
  let cabecera = true, lote = [], filas = 0, mbHechos = 0;
  const vaciar = () => {
    if (lote.length) alLote(lote);
    lote = [];
    const mb = Math.floor(crudo.bytesRead / MB);
    if (mb > mbHechos) { p.paso(`${filas.toLocaleString('es')} filas`, mb - mbHechos); mbHechos = mb; }
  };
  for await (const linea of lineas) {
    if (cabecera) { cabecera = false; continue; }
    lote.push(linea.split('\t'));
    filas++;
    if (lote.length >= LOTE) vaciar();
  }
  vaciar();
  const t = p.fin();
  console.log(`   ${etiqueta}: ${filas.toLocaleString('es')} filas en ${t}`);
  return filas;
}

console.log(`\n🎬 ETL de IMDb · ${ORIGEN} → ${DESTINO}\n`);
const t0 = Date.now();

// ─── FASE 1: title.basics → titulos + nombres (principal y original) ──────────────────────────────────────────
// tconst titleType primaryTitle originalTitle isAdult startYear endYear runtimeMinutes genres
if (!faseHecha('basics')) {
  db.exec('DELETE FROM titulos; DELETE FROM nombres;');
  const insTitulo = db.prepare(`INSERT INTO titulos (id, tipo, titulo, original, anio, anio_fin, minutos, generos, adulto)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insNombre = db.prepare('INSERT INTO nombres (id, clave, titulo, region, fuente) VALUES (?, ?, ?, ?, 0)');
  const guardar = db.transaction((filas) => {
    for (const [tconst, tipo, principal, original, adulto, desde, hasta, minutos, generos] of filas) {
      if (!TIPOS_GUARDADOS.has(tipo) && !guardarEpisodio(tipo, principal)) continue;
      const id = idNum(tconst);
      insTitulo.run(id, tipo, principal, nulo(original), entero(desde), entero(hasta), entero(minutos), nulo(generos), adulto === '1' ? 1 : 0);
      const c1 = claveTitulo(principal);
      if (c1) insNombre.run(id, c1, principal, null);
      const c2 = claveTitulo(original);
      if (c2 && c2 !== c1) insNombre.run(id, c2, original, 'original');
    }
  });
  await recorrer('title.basics', 'Títulos', guardar);
  marcarFase('basics');
}
const guardados = new Set(db.prepare('SELECT id FROM titulos').pluck().all());
console.log(`   ${guardados.size.toLocaleString('es')} títulos guardados (sin videojuegos ni episodios sin título propio).`);

// ─── FASE 2: title.ratings → nota y votos ─────────────────────────────────────────────────────────────────
// tconst averageRating numVotes
if (!faseHecha('ratings') && hay('title.ratings')) {
  const upd = db.prepare('UPDATE titulos SET nota = ?, votos = ? WHERE id = ?');
  await recorrer('title.ratings', 'Notas', db.transaction((filas) => {
    for (const [tconst, nota, votos] of filas) {
      const id = idNum(tconst);
      if (guardados.has(id)) upd.run(Number(nota), Number(votos), id);
    }
  }));
  marcarFase('ratings');
} else if (!hay('title.ratings')) console.warn('   ⚠ falta title.ratings: sin notas ni votos (los homónimos se ordenarán peor).');

// ─── FASE 3: title.episode → nº de episodios y temporadas de cada serie ────────────────────────────────────────
// tconst parentTconst seasonNumber episodeNumber  (los episodios no se guardan: solo se cuentan)
if (!faseHecha('episode') && hay('title.episode')) {
  const porSerie = new Map();   // id de la serie → [episodios, temporada máxima]
  const deEpisodio = [];         // episodios documentales guardados: [id, serie, temporada, nº]
  await recorrer('title.episode', 'Episodios', (filas) => {
    for (const [hijo, padre, temporada, numero] of filas) {
      const idHijo = idNum(hijo);
      if (guardados.has(idHijo)) deEpisodio.push([idHijo, idNum(padre), entero(temporada), entero(numero)]);
      const id = idNum(padre);
      if (!guardados.has(id)) continue;
      const a = porSerie.get(id) || [0, 0];
      a[0]++;
      a[1] = Math.max(a[1], entero(temporada) || 0);
      porSerie.set(id, a);
    }
  });
  const upd = db.prepare('UPDATE titulos SET episodios = ?, temporadas = ? WHERE id = ?');
  db.transaction(() => { for (const [id, [n, t]] of porSerie) upd.run(n, t || null, id); })();
  const updEp = db.prepare('UPDATE titulos SET padre = ?, temporada = ?, episodio = ? WHERE id = ?');
  db.transaction(() => { for (const [id, padre, t, e] of deEpisodio) updEp.run(padre, t, e, id); })();
  console.log(`   ${deEpisodio.length.toLocaleString('es')} episodios con su serie, temporada y número.`);
  console.log(`   ${porSerie.size.toLocaleString('es')} series con episodios.`);
  marcarFase('episode');
} else if (!hay('title.episode')) console.warn('   ⚠ falta title.episode: las series no llevarán nº de episodios.');

// ─── FASE 4: title.akas → nombres en cada idioma/región ─────────────────────────────────────────────────────
// titleId ordering title region language types attributes isOriginalTitle   (viene ordenado por titleId)
if (!faseHecha('akas') && hay('title.akas')) {
  // El índice por título ANTES de la fase: para cada título se miran sus nombres ya guardados, y sin índice cada
  // consulta recorría los millones de filas (5-dic: 22 min sin acabar el primer lote).
  db.exec('CREATE INDEX IF NOT EXISTS nombres_id ON nombres (id);');
  db.exec('DELETE FROM nombres WHERE fuente = 1;');
  const yaTiene = db.prepare('SELECT clave FROM nombres WHERE id = ?').pluck();
  const insNombre = db.prepare('INSERT INTO nombres (id, clave, titulo, region, fuente) VALUES (?, ?, ?, ?, 1)');
  // Claves ya guardadas del título en curso (el fichero va agrupado por título: basta recordar uno).
  let actual = -1, claves = new Set();
  await recorrer('title.akas', 'Títulos en otros idiomas', db.transaction((filas) => {
    for (const [tconst, , titulo, region] of filas) {
      const id = idNum(tconst);
      if (!guardados.has(id)) continue;
      if (id !== actual) { actual = id; claves = new Set(yaTiene.all(id)); }
      const c = claveTitulo(titulo);
      if (!c || claves.has(c)) continue;   // el mismo nombre en 30 regiones: una fila
      claves.add(c);
      insNombre.run(id, c, titulo, nulo(region));
    }
  }));
  marcarFase('akas');
} else if (!hay('title.akas')) console.warn('   ⚠ falta title.akas: solo se buscará por el título principal y el original.');

// ─── FASE 5: title.crew → directores ────────────────────────────────────────────────────────────────────────
// tconst directors writers
if (!faseHecha('crew') && hay('title.crew')) {
  const upd = db.prepare('UPDATE titulos SET directores = ? WHERE id = ?');
  await recorrer('title.crew', 'Directores', db.transaction((filas) => {
    for (const [tconst, directores] of filas) {
      const id = idNum(tconst);
      if (!guardados.has(id) || !nulo(directores)) continue;
      upd.run(directores.split(',').slice(0, 5).map(idNum).join(','), id);
    }
  }));
  marcarFase('crew');
} else if (!hay('title.crew')) console.warn('   ⚠ falta title.crew: sin directores.');

// ─── FASE 6: name.basics → nombres de los directores que se usan ─────────────────────────────────────────────
// nconst primaryName birthYear deathYear primaryProfession knownForTitles
if (!faseHecha('names') && hay('name.basics') && faseHecha('crew')) {
  const usados = new Set();
  for (const d of db.prepare('SELECT directores FROM titulos WHERE directores IS NOT NULL').pluck().iterate()) {
    for (const x of d.split(',')) usados.add(Number(x));
  }
  db.exec('DELETE FROM personas;');
  const ins = db.prepare('INSERT OR IGNORE INTO personas (id, nombre) VALUES (?, ?)');
  await recorrer('name.basics', 'Personas', db.transaction((filas) => {
    for (const [nconst, nombre] of filas) {
      const id = idNum(nconst);
      if (usados.has(id)) ins.run(id, nombre);
    }
  }));
  marcarFase('names');
}

// ─── FASE 7: índices, metadatos y relevo atómico ───────────────────────────────────────────────────────────
console.log('   Creando índices…');
db.exec(`
  CREATE INDEX IF NOT EXISTS nombres_clave ON nombres (clave);
  CREATE INDEX IF NOT EXISTS nombres_id ON nombres (id);
  CREATE INDEX IF NOT EXISTS titulos_episodio ON titulos (padre, temporada, episodio) WHERE padre IS NOT NULL;
`);
ponerMeta('fecha_volcado', fs.statSync(fichero('title.basics')).mtime.toISOString().slice(0, 10));
ponerMeta('construido', new Date().toISOString());
ponerMeta('ficheros', ['title.basics', 'title.ratings', 'title.episode', 'title.akas', 'title.crew', 'name.basics'].filter(hay).join(','));
// Idioma original (Wikidata): si hay copia descargada por scripts/imdb-idiomas.js, una reconstrucción la recarga.
if (fs.existsSync(rutaTsvIdiomas(ORIGEN))) {
  const r = await cargarIdiomasEnImdb(db, rutaTsvIdiomas(ORIGEN));
  console.log(`   Idioma original (Wikidata): ${r.titulos.toLocaleString('es')} títulos`);
} else {
  console.log('   (sin idioma original: node scripts/imdb-idiomas.js lo descarga de Wikidata y lo añade)');
}
const n = db.prepare('SELECT (SELECT count(*) FROM titulos) t, (SELECT count(*) FROM nombres) n, (SELECT count(*) FROM personas) p').get();
db.close();
if (fs.existsSync(DESTINO)) fs.rmSync(DESTINO);
fs.renameSync(TMP, DESTINO);

const mb = (fs.statSync(DESTINO).size / 1024 / 1024).toFixed(0);
console.log(`\n✅ ${DESTINO} (${mb} MB): ${n.t.toLocaleString('es')} títulos, ${n.n.toLocaleString('es')} nombres, ` +
  `${n.p.toLocaleString('es')} personas · ${((Date.now() - t0) / 60000).toFixed(1)} min`);
console.log('   Cópialo a la carpeta del Fichero del NAS (junto a fichero.db) para que SCOUT lo use allí.\n');
