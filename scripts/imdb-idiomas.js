#!/usr/bin/env node
/**
 * IDIOMA ORIGINAL en imdb.db (usuario, 6-dic: filtrar películas y documentales por idioma para aprender idiomas).
 * Descarga de Wikidata (QLever) los pares «id de IMDb → idioma original», guarda la copia junto a los volcados de IMDb
 * y la carga en la tabla `idiomas_originales` de la imdb.db YA construida, sin reconstruirla (unos segundos).
 * Detalle y cobertura en src/utils/imdb-idiomas.js.
 *
 *   node scripts/imdb-idiomas.js [--origen U:\_DUMPEDCATALOGS\Imdb] [--destino <ruta\imdb.db>] [--sin-descarga]
 *
 *   --sin-descarga   usa la copia ya descargada (para recargar sin red)
 * Se repite cuando se quiera refrescar (Wikidata crece). Después, copiar imdb.db al NAS si SCOUT corre allí.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { rutaImdb } from '../src/utils/buscador-imdb.js';
import { descargarIdiomasWikidata, cargarIdiomasEnImdb, rutaTsvIdiomas } from '../src/utils/imdb-idiomas.js';

const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const ORIGEN = arg('--origen') || process.env.IMDB_VOLCADOS || 'U:/_DUMPEDCATALOGS/Imdb';
const DESTINO = arg('--destino') || rutaImdb();
const tsv = rutaTsvIdiomas(ORIGEN);

if (!fs.existsSync(DESTINO)) {
  console.log(`❌ No existe ${DESTINO}: construye antes imdb.db con node scripts/etl-imdb.js`);
  process.exit(1);
}

const t0 = Date.now();
if (!args.includes('--sin-descarga')) {
  console.log('   Descargando de Wikidata (QLever) el idioma original de las obras con id de IMDb…');
  const filas = await descargarIdiomasWikidata(tsv);
  console.log(`   ${filas.toLocaleString('es')} filas → ${tsv}`);
} else if (!fs.existsSync(tsv)) {
  console.log(`❌ No hay copia descargada en ${tsv}`);
  process.exit(1);
}

console.log(`   Cargando en ${DESTINO}…`);
const db = new Database(DESTINO);
try {
  const r = await cargarIdiomasEnImdb(db, tsv);
  const top = db.prepare('SELECT idioma, count(*) n FROM idiomas_originales GROUP BY idioma ORDER BY n DESC LIMIT 8').all();
  console.log(`\n✅ ${r.titulos.toLocaleString('es')} títulos con idioma original (${r.filas.toLocaleString('es')} pares) en ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`   Más frecuentes: ${top.map((x) => `${x.idioma} ${x.n.toLocaleString('es')}`).join(' · ')}\n`);
} finally {
  db.close();
}
