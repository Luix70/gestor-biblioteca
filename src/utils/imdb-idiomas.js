/**
 * IDIOMA ORIGINAL de películas, documentales y series (usuario, 6-dic: «para filtrar por idioma; lo uso para aprender
 * inglés, francés y alemán»).
 *
 * Los volcados de IMDb NO traen el idioma original (title.akas marca el título original, pero sin idioma). Wikidata sí:
 * P364 «idioma original de la obra» en los elementos que llevan P345 «id de IMDb». Una sola consulta SPARQL a QLever
 * (servicio de consultas a Wikidata de la Univ. de Friburgo, sin clave, pensado para respuestas grandes) devuelve
 * ~374.000 pares id→idioma en un par de segundos; los servicios oficiales de Wikidata cortan a los 60 s.
 *
 * Se guarda una COPIA de la respuesta (TSV) junto a los volcados de IMDb, para que una reconstrucción de imdb.db
 * (scripts/etl-imdb.js) vuelva a cargar la tabla sin depender de la red. Tabla:
 *   idiomas_originales(id INTEGER, idioma TEXT)   id = el número del tt; idioma = ISO 639-1 (o 639-3 si no tiene)
 * Una obra puede tener varios (Jules et Jim: fr, en, de), sin orden de importancia: Wikidata no lo da.
 * Cobertura medida (6-dic): 358.000 títulos — casi todo el cine y la TV conocidos; lo oscuro no la tiene.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

export const NOMBRE_TSV = 'wikidata-idioma-original.tsv';

const QLEVER = 'https://qlever.cs.uni-freiburg.de/api/wikidata';
// P218 = ISO 639-1 (dos letras); P220 = ISO 639-3, para los idiomas que no tienen código de dos.
const CONSULTA = `PREFIX wdt: <http://www.wikidata.org/prop/direct/>
SELECT ?imdb ?c1 ?c3 WHERE {
  ?item wdt:P345 ?imdb .
  ?item wdt:P364 ?lang .
  OPTIONAL { ?lang wdt:P218 ?c1 }
  OPTIONAL { ?lang wdt:P220 ?c3 }
  FILTER(STRSTARTS(?imdb, "tt"))
}`;

/** Descarga la tabla de Wikidata y la deja en `rutaTsv`. Devuelve el nº de filas. */
export async function descargarIdiomasWikidata(rutaTsv) {
  const resp = await fetch(QLEVER, {
    method: 'POST',
    headers: { Accept: 'text/tab-separated-values', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ query: CONSULTA }),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!resp.ok) throw new Error(`QLever respondió ${resp.status}`);
  const texto = await resp.text();
  if (!texto.startsWith('?imdb')) throw new Error(`respuesta inesperada de QLever: ${texto.slice(0, 120)}`);
  // Se escribe a un .tmp y se renombra: una descarga cortada nunca sustituye a una buena.
  await fs.writeFile(`${rutaTsv}.tmp`, texto, 'utf8');
  await fs.rename(`${rutaTsv}.tmp`, rutaTsv);
  return texto.split('\n').length - 2;
}

/** «"tt0055032"» → 55032; «"fr"» → «fr». */
const sinComillas = (s) => (s || '').trim().replace(/^"|"$/g, '');

/**
 * Carga el TSV en la tabla `idiomas_originales` de una imdb.db abierta en escritura (better-sqlite3). La rehace
 * entera (es pequeña: ~370.000 filas, unos segundos). Devuelve { filas, titulos }.
 */
export async function cargarIdiomasEnImdb(db, rutaTsv) {
  const texto = await fs.readFile(rutaTsv, 'utf8');
  db.exec(`
    DROP TABLE IF EXISTS idiomas_originales;
    CREATE TABLE idiomas_originales (id INTEGER, idioma TEXT);
  `);
  const insertar = db.prepare('INSERT INTO idiomas_originales (id, idioma) VALUES (?, ?)');
  const vistos = new Set();
  const titulos = new Set();
  const lote = db.transaction((lineas) => {
    for (const linea of lineas) {
      const [imdb, c1, c3] = linea.split('\t').map(sinComillas);
      const id = Number(imdb.replace(/^tt/, ''));
      const idioma = (c1 || c3 || '').toLowerCase();
      if (!id || !idioma) continue;
      const clave = `${id}|${idioma}`;
      if (vistos.has(clave)) continue;          // un idioma con dos códigos 639-3 da filas repetidas
      vistos.add(clave);
      titulos.add(id);
      insertar.run(id, idioma);
    }
  });
  lote(texto.split('\n').slice(1).filter(Boolean));
  db.exec('CREATE INDEX IF NOT EXISTS idiomas_originales_id ON idiomas_originales (id);');
  const fecha = (await fs.stat(rutaTsv)).mtime.toISOString().slice(0, 10);
  db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run('fecha_idiomas', fecha);
  return { filas: vistos.size, titulos: titulos.size };
}

/** Ruta del TSV junto a los volcados de IMDb. */
export const rutaTsvIdiomas = (dirVolcados) => path.join(dirVolcados, NOMBRE_TSV);
