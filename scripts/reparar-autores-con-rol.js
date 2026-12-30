/**
 * AUTORES CON EL ROL PEGADO AL NOMBRE: «Abbott, Andrew(Author)», «Nic Fields (Author), Peter Dennis (Illustrator)»,
 * «Jody Enders (Editor and Translator)» (30-dic).
 *
 * Venían del metadato de autor de los PDF de editoriales universitarias (Chicago, SUNY, MIT, Stanford…) y la cadena
 * entera se guardaba como UNA persona. Medido el 30-dic: 581 fichas de autor (562 «(Author)»), 600 libros, 126 de
 * ellas repetidas junto a la ficha limpia de la misma persona. La ingesta ya lo lee bien
 * (`autor-normalizar·personasConRol`, dentro de `depurarAutores`, y `normalizarAutor` quita un rol final); esto
 * arregla lo ya catalogado con el mismo motor (src/utils/autores-con-rol.js):
 *   · una persona y rol «autor» → se renombra sin el rol, o se fusiona en la ficha limpia si ya existe;
 *   · varias personas o editor/traductor/ilustrador… → en cada libro, cada persona con su papel (autores en
 *     `autores`, el resto en `contribuciones`; en un cómic el ilustrador es coautor), con `deshacer[]`; la ficha vieja
 *     se borra si queda sin libros;
 *   · lo que no parece una persona («The Reality of Cold Fusion (introduction)») se lista y no se toca.
 *
 * Copia de la base antes de --ejecutar:
 *   sudo docker exec -t gestor-biblioteca node scripts/reparar-autores-con-rol.js              (seco)
 *   sudo docker exec -t gestor-biblioteca node scripts/reparar-autores-con-rol.js --ejecutar
 *   --limite N   (solo los N primeros candidatos, para probar)
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { repararAutoresConRol } from '../src/utils/autores-con-rol.js';

const EJECUTAR = process.argv.includes('--ejecutar');
const iLim = process.argv.indexOf('--limite');
const LIMITE = iLim > 0 ? Number(process.argv[iLim + 1]) || 0 : 0;

function lista(titulo, items, max = 40) {
    console.log(`\n${titulo}: ${items.length}`);
    for (const x of items.slice(0, max)) console.log(`   ${x}`);
    if (items.length > max) console.log(`   … y ${items.length - max} más`);
}

async function main() {
    const db = await conectarDB();
    console.log(EJECUTAR
        ? '⚙️  EJECUCIÓN · autores con el rol pegado al nombre'
        : '🔍 SECO · autores con el rol pegado al nombre (no se cambia nada)');
    const r = await repararAutoresConRol(db, { ejecutar: EJECUTAR, limite: LIMITE });
    const v = EJECUTAR ? '' : ' (se haría)';

    lista(`✏️  Renombrados sin el rol${v}`, r.renombrados, 25);
    lista(`🔗 Fusionados en la ficha limpia que ya existía${v}`, r.fusionados, 25);
    lista(`👥 Repartidos en varias personas o con otro papel${v}`, r.repartidos, 60);
    lista('🏷️  Solo nombres alternativos con el rol', r.soloAlternativos, 20);
    lista('⚠️  Libros que se quedan sin autor (solo editores, traductores…: es lo normal en una obra colectiva)', r.sinAutores, 40);
    lista('✋ No parecen una persona: NO se tocan, míralos a mano', r.aMano, 40);
    if (r.errores.length) lista('❌ Errores', r.errores, 40);

    console.log('\n=== RESUMEN ===');
    console.log(`candidatos: ${r.candidatos} · renombrados: ${r.renombrados.length} · fusionados: ${r.fusionados.length} · `
        + `repartidos: ${r.repartidos.length} · solo alternativos: ${r.soloAlternativos.length} · a mano: ${r.aMano.length} · `
        + `libros afectados: ${r.librosTocados}`);
    console.log(EJECUTAR
        ? 'Repite el seco: debería dar 0 salvo los «a mano».'
        : 'No se ha cambiado nada. Con --ejecutar se aplica (haz COPIA de la base antes).');
    process.exit(r.errores.length ? 1 : 0);
}

main().catch((e) => { console.error('❌', e); process.exit(1); });
