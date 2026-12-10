/**
 * TÍTULOS DESMENTIDOS POR EL ISBN Y EL NOMBRE DEL FICHERO — detector (10-dic; gemelo en la ingesta:
 * motor-enriquecimiento, regla «tituloDesmentido», y en reidentificar-doc, regla «desmentido»).
 *
 * El título de los METADATOS de un PDF se tomaba como dato del fichero (manda sobre la autoridad) aunque fuera un
 * resto de plantilla: «Pagetit» en «Neuroscience of Psychoactive Substance Use and Dependence (WHO, 2004) WW.pdf»,
 * con el ISBN del CIP bien leído y el Fichero diciendo, por ese ISBN, el título que trae el nombre. Solo se
 * sustituían los títulos que `esTituloArtefacto` reconoce; el resto esperaba a una campaña.
 *
 * Regla (la misma en los tres sitios, `titulo-libro·tituloDesmentidoPorNombre`): la autoridad POR EL ISBN DE LA FICHA
 * dice otro título, el nombre del fichero contiene el de la autoridad y NO el de la ficha. Dos fuentes
 * independientes contra una.
 *
 * Solo consulta el Fichero local (sin red, sin IA). No escribe en las fichas: las reúne en una SELECCIÓN
 * («Título desmentido por ISBN y nombre») que se arregla con ⚙️ Acciones → «🔎 Extraer ISBN» marcando «forzar», o
 *   node scripts/reidentificar-sin-isbn.js --seleccion "<nombre de la selección>" --forzar --ejecutar
 *
 * Uso:
 *   node scripts/detectar-titulos-desmentidos.js                  → lista + crea la selección
 *   node scripts/detectar-titulos-desmentidos.js --sin-seleccion  → solo lista
 *   node scripts/detectar-titulos-desmentidos.js --desde 2026-12-01  → solo lo ingresado desde esa fecha
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { progreso } from '../src/utils/progreso-cli.js';
import { variantesISBN } from '../src/utils/identificadores.js';
import { buscarAutoridadPorISBN } from '../src/utils/autoridad-isbn.js';
import { tituloEnNombreFichero, tituloDesmentidoPorNombre } from '../src/utils/titulo-libro.js';
import { crearSeleccion } from '../src/utils/selecciones.js';

const SIN_SELECCION = process.argv.includes('--sin-seleccion');
const iDesde = process.argv.indexOf('--desde');
const DESDE = iDesde > 0 ? new Date(process.argv[iDesde + 1]) : null;

const db = await conectarDB();
const col = db.collection('biblioteca');

// Libros con ISBN y nombre de fichero (sin nombre no hay segunda fuente que corrobore).
const filtro = { isbn: { $exists: true, $ne: '' }, nombre_archivo: { $exists: true, $ne: '' }, tipo_recurso: { $ne: 'revista' } };
if (DESDE && !Number.isNaN(DESDE.getTime())) filtro.fecha_ingreso = { $gte: DESDE };
const total = await col.countDocuments(filtro);
console.log(`\n🔍 Fichas con ISBN y nombre de fichero: ${total}\n`);

const p = progreso(total, 'Cotejando con el Fichero');
const hallados = [];
let conAutoridad = 0;
for await (const d of col.find(filtro, { projection: { titulo: 1, isbn: 1, nombre_archivo: 1 } })) {
    p.paso(d.titulo);
    // Atajo barato antes de consultar el Fichero: si el título actual ya está en el nombre, no está desmentido.
    if (!d.titulo || tituloEnNombreFichero(d.titulo, d.nombre_archivo, { partes: true })) continue;
    const autoridad = await buscarAutoridadPorISBN(variantesISBN(d.isbn), { enLinea: false }).catch(() => null);
    if (!autoridad?.titulo) continue;
    conAutoridad++;
    if (!tituloDesmentidoPorNombre(d.titulo, autoridad.titulo, d.nombre_archivo)) continue;
    hallados.push(d);
    p.nota(`   · ${d._id} · «${String(d.titulo).slice(0, 40)}» → «${String(autoridad.titulo).slice(0, 60)}» · ${String(d.nombre_archivo).slice(0, 70)}`);
}
console.log(`   (${p.fin()}) Con título distinto del nombre y ficha en el Fichero: ${conAutoridad} · desmentidos: ${hallados.length}\n`);

if (hallados.length && !SIN_SELECCION) {
    const sel = await crearSeleccion(db, {
        nombre: `Título desmentido por ISBN y nombre (${hallados.length})`,
        descripcion: 'Fichas cuyo título (de los metadatos del fichero) contradicen a la vez la autoridad por su ISBN y el '
            + 'nombre del fichero. Arreglo: ⚙️ Acciones → «🔎 Extraer ISBN» con «forzar». scripts/detectar-titulos-desmentidos.js, 10-dic.',
        docs: hallados.map((d) => d._id),
    });
    console.log(`   📋 Selección creada: «${sel?.nombre || 'Título desmentido por ISBN y nombre'}» → Búsqueda → Selecciones.\n`);
}
process.exit(0);
