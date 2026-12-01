/**
 * SANEAR LOS «NULL» ESCRITOS COMO TEXTO (1-dic).
 *
 * Por qué: algunos modelos de IA (y alguna API) responden "null", "None" o "N/A" —la palabra— en vez de dejar el
 * dato vacío. Ese texto pasaba todos los filtros de vacío y se guardaba como dato: hay una editorial llamada «null»
 * con 74 libros, autores «NONE» y «n/a», sinopsis «N/A», subtítulos «None» y hasta un título «NONE». La ingesta ya
 * los quita (motor-catalogo · sanearValoresDeTexto, resolver-editorial); esto limpia lo que entró antes.
 *
 * Qué hace:
 *   · EDITORIALES con ese nombre: sus libros quedan sin editorial y la editorial se borra (explotarEditorial, que
 *     también la quita de las colecciones y obras que la nombren). La editorial real la pueden rellenar después la
 *     campaña «Huecos de metadatos» o scripts/editoriales-por-prefijo.js.
 *   · AUTORES con ese nombre: se quitan de los libros (de autores[] y de contribuciones[]) y se borran.
 *   · COLECCIONES con ese nombre: se borran solo si no tienen ningún libro (si tienen, se listan y no se tocan).
 *   · Campos de los LIBROS: un campo de primer nivel con ese texto se quita; en una lista (palabras clave…) se
 *     quita el elemento. El TÍTULO no puede quedar vacío (es obligatorio): se toma del nombre del fichero.
 *
 * No borra ningún libro. Los libros tocados reciben fecha_actualizacion (la campaña «sidecars» regenera su
 * registro.json) y se reindexan en la búsqueda.
 *
 * En el NAS. Copia de la base antes (D:\Bibliobak\CopiaBase.ps1 en el PC):
 *   sudo docker exec -t gestor-biblioteca node scripts/sanear-textos-nulos.js              (seco: solo informa)
 *   sudo docker exec -t gestor-biblioteca node scripts/sanear-textos-nulos.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import path from 'node:path';
import { conectarDB } from '../src/database.js';
import { explotarEditorial } from '../src/utils/gestion-editoriales.js';
import { quitarAutorDeDocs } from '../src/utils/gestion-autores.js';
import { parsearNombre, tituloDeNombreDeLote, tituloDesdeNombre } from '../src/utils/parsear-nombre.js';
import { indexarDoc } from '../src/utils/indice-busqueda.js';
import { progreso } from '../src/utils/progreso-cli.js';

const EJECUTAR = process.argv.includes('--ejecutar');

// La misma lista que la puerta de la ingesta (motor-catalogo · RE_TEXTO_VACIO). Como cadena para la consulta en Mongo.
const PATRON = '^\\s*(null|undefined|none|nan|n/a|n\\.a\\.|-)\\s*$';
const RE_VACIO = new RegExp(PATRON, 'i');
const esTextoVacio = (v) => typeof v === 'string' && RE_VACIO.test(v);

/** Título sacado del nombre del fichero, con las mismas reglas que la ingesta; null si no sale nada usable. */
function tituloDelFichero(nombre) {
  if (!nombre) return null;
  const t = tituloDeNombreDeLote(nombre) || parsearNombre(nombre)?.titulo || tituloDesdeNombre(nombre)
    || path.basename(nombre, path.extname(nombre));
  // En los nombres de fichero «_ » está en lugar de «:», que Windows no admite («Sandman_ Dream Hunters»).
  const limpio = t ? String(t).replace(/_\s/g, ': ').replace(/\s+/g, ' ').trim() : '';
  return limpio && !esTextoVacio(limpio) ? limpio : null;
}

const db = await conectarDB();
const bib = db.collection('biblioteca');
console.log(`\n${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 SECO (no se cambia nada; --ejecutar para aplicar)'} · sanear «null» escritos como texto\n`);

// ── 1. Editoriales ───────────────────────────────────────────────────────────────────────────────────────────
const editoriales = await db.collection('editoriales').find({ nombre: { $regex: PATRON, $options: 'i' } }, { projection: { nombre: 1 } }).toArray();
console.log(`🏢 Editoriales con nombre vacío: ${editoriales.length}`);
let librosSinEditorial = 0;
for (const e of editoriales) {
  const libros = await bib.countDocuments({ editorial: e._id });
  librosSinEditorial += libros;
  if (EJECUTAR) {
    const r = await explotarEditorial(db, e._id);
    console.log(`   «${e.nombre}»: ${r.ok ? `${r.liberados} libro(s) sin editorial, editorial borrada` : `NO: ${r.motivo}`}`);
  } else {
    console.log(`   «${e.nombre}»: ${libros} libro(s) quedarían sin editorial; la editorial se borraría`);
  }
}

// ── 2. Autores ───────────────────────────────────────────────────────────────────────────────────────────────
const autores = await db.collection('autores').find({ nombre: { $regex: PATRON, $options: 'i' } }, { projection: { nombre: 1 } }).toArray();
console.log(`\n✍️  Autores con nombre vacío: ${autores.length}`);
for (const a of autores) {
  const libros = await bib.countDocuments({ $or: [{ autores: a._id }, { 'contribuciones.persona': a._id }] });
  if (EJECUTAR) {
    const r = await quitarAutorDeDocs(db, a._id);
    console.log(`   «${a.nombre}»: ${r.ok ? `quitado de ${r.quitados} libro(s)${r.autorBorrado ? ', autor borrado' : ` (quedan ${r.restantes})`}` : `NO: ${r.motivo}`}`);
  } else {
    console.log(`   «${a.nombre}»: se quitaría de ${libros} libro(s) y se borraría`);
  }
}

// ── 3. Colecciones ───────────────────────────────────────────────────────────────────────────────────────────
const colecciones = await db.collection('colecciones').find({ nombre: { $regex: PATRON, $options: 'i' } }, { projection: { nombre: 1 } }).toArray();
console.log(`\n📚 Colecciones con nombre vacío: ${colecciones.length}`);
for (const c of colecciones) {
  const libros = await bib.countDocuments({ coleccion: c._id });
  if (libros) { console.log(`   «${c.nombre}» (${c._id}): tiene ${libros} libro(s) → NO se toca, revísala a mano`); continue; }
  if (EJECUTAR) await db.collection('colecciones').deleteOne({ _id: c._id });
  console.log(`   «${c.nombre}» (${c._id}): sin libros → ${EJECUTAR ? 'borrada' : 'se borraría'}`);
}

// ── 4. Campos de los libros ──────────────────────────────────────────────────────────────────────────────────
// Se busca en el servidor cualquier campo de primer nivel que sea ese texto, o una lista que lo contenga, sin
// traerse los ~60.000 documentos.
const coincide = { $regexMatch: { input: '$$c.v', regex: PATRON, options: 'i' } };
const afectados = await bib.aggregate([
  { $match: { $expr: { $anyElementTrue: { $map: {
    input: { $objectToArray: '$$ROOT' }, as: 'c',
    in: { $cond: [
      { $eq: [{ $type: '$$c.v' }, 'string'] }, coincide,
      { $cond: [
        { $eq: [{ $type: '$$c.v' }, 'array'] },
        { $anyElementTrue: { $map: { input: '$$c.v', as: 'x', in: { $and: [
          { $eq: [{ $type: '$$x' }, 'string'] }, { $regexMatch: { input: '$$x', regex: PATRON, options: 'i' } },
        ] } } } },
        false,
      ] },
    ] },
  } } } } },
]).toArray();

console.log(`\n📖 Libros con algún campo vacío escrito como texto: ${afectados.length}`);
const porCampo = {};
const sinTitulo = [];
const p = progreso(afectados.length, 'Libros');
for (const doc of afectados) {
  p.paso(doc.titulo);
  const $set = {};
  const $unset = {};
  for (const [campo, valor] of Object.entries(doc)) {
    if (esTextoVacio(valor)) {
      porCampo[campo] = (porCampo[campo] || 0) + 1;
      if (campo === 'titulo') {
        const nuevo = tituloDelFichero(doc.nombre_archivo);
        if (nuevo) { $set.titulo = nuevo; p.nota(`   título «${valor}» → «${nuevo}» (${doc.nombre_archivo})`); }
        else sinTitulo.push(doc);
      } else {
        $unset[campo] = '';
        p.nota(`   ${campo} «${valor}» se quita · ${doc.titulo} (${doc._id})`);
      }
    } else if (Array.isArray(valor) && valor.some(esTextoVacio)) {
      porCampo[campo] = (porCampo[campo] || 0) + 1;
      const limpia = valor.filter((x) => !esTextoVacio(x));
      // Nunca guardar una lista vacía (el $jsonSchema rechaza vacíos en opcionales).
      if (limpia.length) $set[campo] = limpia; else $unset[campo] = '';
      p.nota(`   ${campo}: fuera ${valor.filter(esTextoVacio).map((x) => `«${x}»`).join(', ')} · ${doc.titulo} (${doc._id})`);
    }
  }
  if (!Object.keys($set).length && !Object.keys($unset).length) continue;
  if (EJECUTAR) {
    $set.fecha_actualizacion = new Date();
    const cambio = { $set };
    if (Object.keys($unset).length) cambio.$unset = $unset;
    await bib.updateOne({ _id: doc._id }, cambio);
    await indexarDoc(db, doc._id);
  }
}
const duracion = p.fin();

// ── Resumen ──────────────────────────────────────────────────────────────────────────────────────────────────
console.log(`\n── Resumen (${duracion}) ──`);
console.log(`   Editoriales: ${editoriales.length} (${librosSinEditorial} libro(s) sin editorial)`);
console.log(`   Autores: ${autores.length} · Colecciones: ${colecciones.length}`);
for (const [campo, n] of Object.entries(porCampo).sort((a, b) => b[1] - a[1])) console.log(`   ${campo}: ${n} libro(s)`);
if (sinTitulo.length) {
  console.log(`\n⚠️  ${sinTitulo.length} libro(s) con título vacío sin nombre de fichero del que sacarlo (no se tocan):`);
  for (const d of sinTitulo) console.log(`   ${d._id}`);
}
console.log(EJECUTAR ? '\n✅ Hecho. Vuelve a ejecutarlo en seco: debe salir todo a 0.' : '\n(Seco: nada cambiado. Añade --ejecutar para aplicar.)');
process.exit(0);
