/**
 * RECUENTO DE LIBROS DE AUTORES Y EDITORIALES — primera pasada (28-dic, revisión externa punto 8).
 *
 * Las páginas «Autores» y «Editoriales» leen ahora el nº de libros GUARDADO en cada entidad (`n_libros`,
 * `n_como_autor`; utils/recuentos-entidades.js) en vez de calcularlo en cada petición (~25 s por página, y solo
 * sobre los 5.000 primeros). Hasta que se hace la PRIMERA pasada completa, las listas siguen con el cálculo de
 * antes. Esta pasada la hace también sola la campaña «recuentos» (activa por defecto, cada RECUENTOS_CADA_H horas);
 * el script sirve para hacerla ya y ver qué cambia.
 *
 * Qué escribe (solo con --ejecutar): `n_libros`/`n_como_autor` en `autores` y `n_libros` en `editoriales` (solo si
 * > 0; a 0 se quitan), los índices `idx_n_libros` (autores, editoriales) e `idx_editorial` (biblioteca) y la fecha
 * del recuento en `ajustes/recuentos`. No toca ninguna ficha de libro. En seco no escribe NADA.
 *
 * Y desde el 2-ene (encargo 30, AE-11) también el de las COLECCIONES (utils/recuentos-colecciones.js): `n_miembros`,
 * `portadas_muestra` y `fecha_ultima_insercion` en `colecciones`, y el índice `idx_coleccion_fecha` (biblioteca).
 *
 *   sudo docker exec -t gestor-biblioteca node scripts/recontar-libros-entidades.js             (seco: solo cuenta)
 *   sudo docker exec -t gestor-biblioteca node scripts/recontar-libros-entidades.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { recontarTodo } from '../src/utils/recuentos-entidades.js';
import { recontarColeccionesTodo } from '../src/utils/recuentos-colecciones.js';
import { progreso } from '../src/utils/progreso-cli.js';

const EJECUTAR = process.argv.includes('--ejecutar');

async function main() {
    const db = await conectarDB();
    console.log(EJECUTAR ? '\n✍️  EJECUTAR · recuento de libros de autores y editoriales'
        : '\n🔍 SECO · recuento de libros de autores y editoriales (no se escribe nada)');

    // Las dos agregaciones no dan avance parcial: se anuncia la fase; la escritura sí lleva progreso con ETA.
    let barra = null, faseVista = '', escritos = 0;
    const r = await recontarTodo(db, {
        escribir: EJECUTAR,
        onProgreso: (fase, hechos, total) => {
            if (fase !== faseVista) {
                faseVista = fase;
                if (fase === 'escribiendo') barra = progreso(total, 'Escribiendo recuentos');
                else console.log(`   ⏳ ${fase}…`);
            }
            if (barra && fase === 'escribiendo') { barra.paso('', hechos - escritos); escritos = hechos; }
        },
    });
    barra?.fin();

    // Colecciones: una agregación y la escritura de las diferencias (con su propia barra).
    let barraCol = null, escritosCol = 0;
    const c = await recontarColeccionesTodo(db, {
        escribir: EJECUTAR,
        onProgreso: (fase, hechos, total) => {
            if (fase !== 'escribiendo') { console.log(`   ⏳ ${fase}…`); return; }
            if (!barraCol) barraCol = progreso(total, 'Escribiendo recuentos de colecciones');
            barraCol.paso('', hechos - escritosCol); escritosCol = hechos;
        },
    });
    barraCol?.fin();

    console.log('\n=== RESUMEN ===');
    console.log(`personas: ${r.personas} · con libros: ${r.personasConLibros} · recuentos ${EJECUTAR ? 'escritos' : 'a escribir'}: ${r.personasCambiadas}`);
    console.log(`editoriales: ${r.editoriales} · con libros: ${r.editorialesConLibros} · recuentos ${EJECUTAR ? 'escritos' : 'a escribir'}: ${r.editorialesCambiadas}`);
    console.log(`colecciones: ${c.colecciones} · con miembros: ${c.conMiembros} · recuentos ${EJECUTAR ? 'escritos' : 'a escribir'}: ${c.cambiadas}`);
    if (!EJECUTAR) {
        for (const e of r.ejemplosPersonas || []) console.log(`   autor ${e._id}: n_libros ${e.n}, como autor ${e.a}`);
        for (const e of r.ejemplosEditoriales || []) console.log(`   editorial ${e._id}: n_libros ${e.n}`);
        console.log('No se ha escrito nada. Con --ejecutar se guardan (solo recuentos derivados: no toca ningún libro).');
    } else {
        console.log(`Hecho en ${r.duracion_s} s. Las listas de Autores, Editoriales y Colecciones ya leen el recuento guardado.`);
    }
    process.exit(0);
}

main().catch((e) => { console.error('❌', e); process.exit(1); });
