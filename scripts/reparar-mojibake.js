/**
 * DESHACER EL MOJIBAKE ya guardado: texto UTF-8 que se leyó como Latin-1/Windows-1252 (29-dic).
 *
 *   «Â¿Por quÃ© maltratamos…» → «¿Por qué maltratamos…» · «Heinrich BÃ¶ll» → «Heinrich Böll»
 *   «Burger KingÃ‚Â® Big KingÃ‚Â®.pdf» → «Burger King® Big King®.pdf» (dos veces mal leído)
 *
 * De dónde vino: las subidas del panel (multer leía el nombre del fichero en Latin-1; arreglado en app.js), nombres
 * de dentro de algunos comprimidos y metadatos. Del nombre del fichero pasó al título y a los autores. Medido desde
 * el PC el 29-dic: 165 fichas (153 con el nombre del fichero roto), 24 autores y 3 editoriales.
 * La ingesta ya lo deshace (utils/mojibake.js, dentro de la puerta de texto común `limpiarTextoHtml`, y el nombre con
 * el que el fichero entra en el árbol CDU, `servicio-ingesta·nombreEnCatalogo`); esto arregla lo que entró antes.
 *
 * Tres fases (la reparación es la misma función de la ingesta, que solo cambia tramos que son UTF-8 válido):
 *   1. TEXTOS DE LOS LIBROS: título, subtítulo, sinopsis, materias, nombre de colección… (motor compartido con
 *      decodificar-entidades.js: src/utils/limpiar-textos-bd.js).
 *   2. AUTORES, EDITORIALES, COLECCIONES y OBRAS: el nombre (con sus claves de búsqueda recalculadas). Si el nombre
 *      bueno ya lo tiene OTRO autor o editorial, es la misma (el nombre reparado es idéntico): se FUSIONA en ella
 *      con la fusión del panel, que mueve todas sus referencias (colecciones u obras: se listan).
 *   3. NOMBRES DE FICHERO: el fichero se RENOMBRA en su carpeta y la ficha se actualiza a la vez (`nombre_archivo`,
 *      `versiones[].nombre_archivo`, `textos[].ruta`, `archivos_originales`). No se toca si el fichero no está en el
 *      disco de esta máquina, si ya existe uno con el nombre bueno o si otra ficha usa ese mismo fichero. Si la
 *      base no se pudiera actualizar, el fichero vuelve a su nombre. No cambia el contenido (ni el hash).
 * Los libros tocados reciben fecha_actualizacion (la campaña «sidecars» regenera registro.json) y se reindexan.
 *
 * En el NAS (los ficheros están allí; desde el PC la fase 3 solo cuenta). Copia de la base antes:
 *   sudo docker exec -t gestor-biblioteca node scripts/reparar-mojibake.js              (seco: solo informa)
 *   sudo docker exec -t gestor-biblioteca node scripts/reparar-mojibake.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'fs/promises';
import path from 'path';
import { conectarDB } from '../src/database.js';
import { PATRON_MOJIBAKE_BD, repararMojibake, tieneMojibake } from '../src/utils/mojibake.js';
import { limpiarTextosLibros, limpiarTextosEntidades, recorta } from '../src/utils/limpiar-textos-bd.js';
import { carpetaDeDoc, nombreEnDisco } from '../src/mantenimiento/util-mantenimiento.js';
import { indexarDoc } from '../src/utils/indice-busqueda.js';
import { progreso } from '../src/utils/progreso-cli.js';

const EJECUTAR = process.argv.includes('--ejecutar');

// ¿Algún nombre de fichero del documento (el principal o el de una versión) lleva mojibake reparable?
function nombresRotos(doc) {
    const nombres = [doc.nombre_archivo, ...(doc.versiones || []).map((v) => v?.nombre_archivo)];
    return [...new Set(nombres.filter((n) => tieneMojibake(n) && repararMojibake(n) !== n))];
}

// El último tramo de una ruta web /recursos/…/<nombre>, para casar `textos[].ruta` con el fichero (se guardan sin
// codificar; un «%» suelto en un nombre no debe romper nada).
const nombreDeRuta = (ruta) => String(ruta || '').split('/').pop() || '';

/** Cambios de la ficha para que apunte a los ficheros renombrados (`mapa`: viejo → nuevo). */
function cambiosDeFicha(doc, mapa) {
    const nuevoDe = (n) => (n && mapa.has(n) ? mapa.get(n) : n);
    const set = {};
    if (mapa.has(doc.nombre_archivo)) set.nombre_archivo = mapa.get(doc.nombre_archivo);
    if (Array.isArray(doc.versiones) && doc.versiones.some((v) => mapa.has(v?.nombre_archivo))) {
        set.versiones = doc.versiones.map((v) => (v && mapa.has(v.nombre_archivo) ? { ...v, nombre_archivo: mapa.get(v.nombre_archivo) } : v));
    }
    if (Array.isArray(doc.textos) && doc.textos.some((t) => mapa.has(nombreDeRuta(t?.ruta)))) {
        set.textos = doc.textos.map((t) => {
            const n = nombreDeRuta(t?.ruta);
            if (!t || !mapa.has(n)) return t;
            return { ...t, ruta: `${t.ruta.slice(0, t.ruta.lastIndexOf('/') + 1)}${mapa.get(n)}` };
        });
    }
    if (Array.isArray(doc.archivos_originales) && doc.archivos_originales.some((n) => mapa.has(n))) {
        set.archivos_originales = doc.archivos_originales.map(nuevoDe);
    }
    return set;
}

async function repararNombresDeFichero(db) {
    const col = db.collection('biblioteca');
    const filtro = {
        $or: [
            { nombre_archivo: { $regex: PATRON_MOJIBAKE_BD } },
            { 'versiones.nombre_archivo': { $regex: PATRON_MOJIBAKE_BD } },
        ],
    };
    const proyeccion = { titulo: 1, ruta_base: 1, nombre_archivo: 1, versiones: 1, textos: 1, archivos_originales: 1, cdu: 1, tipo_recurso: 1, isbn: 1, issn: 1 };
    const docs = (await col.find(filtro, { projection: proyeccion }).toArray()).filter((d) => nombresRotos(d).length);
    console.log(`\n📄 Fichas con el nombre del fichero roto: ${docs.length}`);

    const cuenta = { renombrados: 0, fichas: 0, noEnDisco: 0, choque: 0, compartido: 0, fallo: 0 };
    const avisos = [];
    const ejemplos = [];
    const barra = progreso(docs.length, EJECUTAR ? 'Renombrando ficheros' : 'Revisando ficheros');

    for (const doc of docs) {
        const carpeta = carpetaDeDoc(doc);
        const entradas = await fs.readdir(carpeta).catch(() => null);
        const mapa = new Map();      // nombre guardado en la ficha → nombre bueno
        const enDisco = new Map();   // nombre guardado → nombre real en el disco (puede diferir en la forma Unicode)

        for (const viejo of nombresRotos(doc)) {
            const nuevo = repararMojibake(viejo);
            const real = entradas && nombreEnDisco(entradas, viejo);
            if (!real) { cuenta.noEnDisco++; continue; }
            if (nombreEnDisco(entradas, nuevo)) {
                cuenta.choque++;
                avisos.push(`${doc._id} ya hay un «${nuevo}» en su carpeta: no se renombra «${viejo}»`);
                continue;
            }
            // Otra ficha que use ESE mismo fichero de esa carpeta: renombrarlo la dejaría apuntando a la nada.
            const otra = await col.findOne({
                _id: { $ne: doc._id },
                ruta_base: doc.ruta_base,
                $or: [{ nombre_archivo: viejo }, { 'versiones.nombre_archivo': viejo }],
            }, { projection: { _id: 1 } });
            if (otra) {
                cuenta.compartido++;
                avisos.push(`${doc._id} «${viejo}» lo usa también ${otra._id}: no se renombra`);
                continue;
            }
            mapa.set(viejo, nuevo);
            enDisco.set(viejo, real);
        }

        if (mapa.size) {
            if (ejemplos.length < 12) ejemplos.push(`${doc._id}  ${[...mapa].map(([a, b]) => `«${recorta(a, 70)}»\n        → «${recorta(b, 70)}»`).join('\n        ')}`);
            if (EJECUTAR) {
                const hechos = [];
                try {
                    for (const [viejo, nuevo] of mapa) {
                        await fs.rename(path.join(carpeta, enDisco.get(viejo)), path.join(carpeta, nuevo));
                        hechos.push([enDisco.get(viejo), nuevo]);
                    }
                    const set = cambiosDeFicha(doc, mapa);
                    set.fecha_actualizacion = new Date();   // la campaña «sidecars» regenera su registro.json
                    await col.updateOne({ _id: doc._id }, { $set: set });
                    await indexarDoc(db, doc._id).catch(() => {});
                    cuenta.renombrados += hechos.length;
                    cuenta.fichas++;
                } catch (e) {
                    // La ficha y el disco no pueden quedar desparejados: lo renombrado vuelve a su nombre.
                    for (const [real, nuevo] of hechos.reverse()) await fs.rename(path.join(carpeta, nuevo), path.join(carpeta, real)).catch(() => {});
                    cuenta.fallo++;
                    avisos.push(`${doc._id} no se pudo renombrar (${e.message}): se deja como estaba`);
                }
            } else {
                cuenta.renombrados += mapa.size;
                cuenta.fichas++;
            }
        }
        barra.paso(doc.titulo);
    }
    barra.fin();

    console.log(`   ${EJECUTAR ? 'renombrados' : 'se renombrarían'}: ${cuenta.renombrados} fichero(s) de ${cuenta.fichas} ficha(s)`);
    if (cuenta.noEnDisco) console.log(`   no están en el disco de esta máquina: ${cuenta.noEnDisco} (en el NAS sí; desde el PC esta fase solo cuenta)`);
    if (cuenta.choque || cuenta.compartido || cuenta.fallo) console.log(`   sin tocar: ${cuenta.choque} con el nombre bueno ya ocupado · ${cuenta.compartido} compartidos con otra ficha · ${cuenta.fallo} con error`);
    for (const e of ejemplos) console.log(`       ${e}`);
    for (const a of avisos) console.log(`   ⚠ ${a}`);
    return cuenta.fichas;
}

async function main() {
    const db = await conectarDB();
    console.log(EJECUTAR ? '\n⚙️  EJECUCIÓN · mojibake en textos, nombres y ficheros' : '\n🔍 SECO · mojibake en textos, nombres y ficheros (no se cambia nada)');

    const libros = await limpiarTextosLibros(db, { patron: PATRON_MOJIBAKE_BD, ejecutar: EJECUTAR });
    const entidades = await limpiarTextosEntidades(db, { patron: PATRON_MOJIBAKE_BD, ejecutar: EJECUTAR, fusionarIguales: true });
    const ficheros = await repararNombresDeFichero(db);

    console.log('\n=== RESUMEN ===');
    console.log(`libros (textos) ${EJECUTAR ? 'reparados' : 'a reparar'}: ${libros} · autores/editoriales/colecciones/obras: ${entidades} · fichas con fichero renombrado: ${ficheros}`);
    if (!EJECUTAR) console.log('No se ha cambiado nada. Con --ejecutar se reparan (haz COPIA de la base antes).');
    else console.log('Repite el seco: debería dar 0 (salvo los que se listen para revisar a mano).');
}

main().then(() => process.exit(0)).catch((e) => {
    console.error(e);
    process.exit(1);
});
