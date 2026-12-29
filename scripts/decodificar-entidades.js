/**
 * DESHACER LAS ENTIDADES HTML que quedaron guardadas en los textos (28-dic).
 *
 * Por qué: las descripciones de Google Books y OpenLibrary, el <dc:description> de los EPUB y algunos MOBI traen
 * el texto con entidades y etiquetas HTML, y cada lector solo deshacía unas pocas (&amp;, &lt;, &nbsp;…). Así
 * quedaron «Broca&#x2019;s Brain», «Science &amp; Conservation», «A Reading of Hegel's &lt;em&gt;Phenomenology
 * &lt;/em&gt;», sinopsis con «&#8212;», «&break;» o «&#147;…&#148;». Medido el 28-dic: ~990 fichas (55 títulos,
 * 35 subtítulos, 868 sinopsis, 20 listas de materias, 6 nombres de colección) y 7 colecciones/editoriales/obras.
 * La ingesta ya las limpia (utils/entidades-html.js, en la puerta de motor-catalogo, el relleno de huecos, los
 * lectores y los buscadores); esto limpia lo que entró antes.
 *
 * Qué hace (con la MISMA función que la ingesta, `limpiarTextoHtml`):
 *   · LIBROS: título, subtítulo, título original, edición, sinopsis (conserva los párrafos), materias y nombre de
 *     colección. Un texto que quedara vacío se quita (el título nunca: esa ficha se lista y no se toca).
 *   · EDITORIALES, COLECCIONES, OBRAS y AUTORES: nombre/título, nombres alternativos y descripción. Si el nombre
 *     limpio ya lo tiene OTRA entidad, no se renombra: se lista para fusionarlas a mano en el panel.
 *   · MARCAS DE NO ALFABETIZACIÓN del catálogo en títulos y nombres («<<Le>> cours d'hydraulique» → «Le cours…»,
 *     «<<Aarhus=Århus>> studies» → «Aarhus studies»), con la misma función de la ingesta. No en la sinopsis.
 * No mueve carpetas ni ficheros. Los libros tocados reciben fecha_actualizacion (la campaña «sidecars» regenera
 * su registro.json) y se reindexan en la búsqueda.
 *
 * En el NAS. Copia de la base antes (D:\Bibliobak\CopiaBase.ps1 en el PC):
 *   sudo docker exec -t gestor-biblioteca node scripts/decodificar-entidades.js              (seco: solo informa)
 *   sudo docker exec -t gestor-biblioteca node scripts/decodificar-entidades.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { limpiarTextosLibros, limpiarTextosEntidades } from '../src/utils/limpiar-textos-bd.js';

const EJECUTAR = process.argv.includes('--ejecutar');

// Lo que delata HTML en un texto: una entidad o una etiqueta conocida (la consulta en Mongo; el filtro fino lo
// hace `tieneHtml`, que solo da sí si limpiar CAMBIA algo).
// También la marca de no alfabetización de los catálogos («<<Le>> cours d'hydraulique», 28-dic).
// (El motor, compartido con scripts/reparar-mojibake.js, está en src/utils/limpiar-textos-bd.js.)
const PATRON_HTML = '&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,9});|<\\s*/?\\s*(i|em|b|strong|p|br|sup|sub|span|div|u|small)\\b|<<[^<>]{1,61}>>';

async function main() {
    const db = await conectarDB();
    console.log(EJECUTAR ? '\n⚙️  EJECUCIÓN · entidades HTML en los textos' : '\n🔍 SECO · entidades HTML en los textos (no se cambia nada)');

    const libros = await limpiarTextosLibros(db, { patron: PATRON_HTML, ejecutar: EJECUTAR });
    const entidades = await limpiarTextosEntidades(db, { patron: PATRON_HTML, ejecutar: EJECUTAR });

    console.log('\n=== RESUMEN ===');
    console.log(`libros ${EJECUTAR ? 'limpiados' : 'a limpiar'}: ${libros} · editoriales/colecciones/obras/autores: ${entidades}`);
    if (!EJECUTAR) console.log('No se ha cambiado nada. Con --ejecutar se limpian (haz COPIA de la base antes).');
    else console.log('Repite el seco: debería dar 0 (salvo los que se listen para revisar a mano).');
}

main().then(() => process.exit(0)).catch((e) => {
    console.error(e);
    process.exit(1);
});
