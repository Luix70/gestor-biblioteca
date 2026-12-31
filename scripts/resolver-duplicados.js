/**
 * Resuelve AUTOMÁTICAMENTE el backlog de Cuarentena/duplicados con esta política:
 *
 *   · mismo HASH (fichero idéntico al catalogado)      → el depósito ENTERO a la Papelera (encargo 27, AB-7: antes
 *                                                         se borraba con fs.rm, sin Papelera).
 *   · formatos DISTINTOS (pdf vs epub…)                → CONSERVAR AMBOS (el entrante vuelve al
 *                                                         Inbox; la dedup por ISBN+formato lo cataloga
 *                                                         como documento aparte).
 *   · mismo formato, hash distinto                     → REVISAR: se deja el depósito para que lo decidas tú
 *                                                         en Cuarentena (encargo 21 de BiblioLud, V-3).
 *   · el documento catalogado ya no existe / sin fichero → REINGESTAR el entrante (recatalogar).
 *   · un depósito con más de un fichero                → REVISAR.
 *
 * Antes, con mismo formato y hash distinto, se quedaba EL MÁS GRANDE (o el más reciente): si ganaba el
 * catalogado, el entrante —otro contenido, quizá otra edición— se BORRABA con fs.rm, sin Papelera; si ganaba
 * el entrante, sustituía al fichero de la ficha. Eso va contra la política: lo que tiene contenido distinto no
 * se resuelve solo. Solo se borra la copia IDÉNTICA byte a byte (no aporta nada; decisión del propietario).
 *
 *   node scripts/resolver-duplicados.js              (DRY-RUN: decide y muestra, no toca nada)
 *   node scripts/resolver-duplicados.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { carpetaDeDoc, archivoOriginal } from '../src/mantenimiento/util-mantenimiento.js';
import { calcularHashArchivo } from '../src/utils/hash-archivo.js';
import { metricasFichero } from '../src/utils/duplicados.js';
import { reciclarCarpeta } from '../src/utils/papelera.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const resolver = (env, def) => { const v = process.env[env] || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_CUARENTENA = resolver('PATH_CUARENTENA', 'Cuarentena');
const DIR_INBOX = resolver('PATH_INBOX', 'Inbox');
const EJECUTAR = process.argv.includes('--ejecutar');

const mb = (b) => (b / 1e6).toFixed(1) + ' MB';

// Decide la acción según la política. Devuelve [accion, motivo].
function decidir(ex, en, hashIgual, nFicheros) {
    if (!en.existe) return ['revisar', 'el depósito no tiene fichero entrante'];
    if (nFicheros > 1) return ['revisar', `el depósito trae ${nFicheros} ficheros: míralo en Cuarentena`];
    if (!ex.existe) return ['reingestar', 'el catalogado no existe o no tiene fichero → recatalogar el entrante'];
    if (ex.formato !== en.formato) return ['ambos', `formatos distintos (${ex.formato} vs ${en.formato}) → documentos separados`];
    if (hashIgual) return ['borrar', 'mismo hash: es el mismo fichero'];
    return ['revisar', `mismo formato y contenido distinto (${mb(en.bytes)} vs ${mb(ex.bytes)}): decídelo en Cuarentena`];
}

/** El depósito ENTERO a la Papelera (con manifiesto, restaurable). Nunca fs.rm: si no la acepta, se queda donde está. */
async function aLaPapelera(depDir, etiqueta) {
    const r = await reciclarCarpeta(depDir, etiqueta);
    if (!r) console.error(`      ⚠ la Papelera no aceptó el depósito: se queda en Cuarentena`);
    return !!r;
}
async function nombreLibre(dir, nombre) {
    const ext = path.extname(nombre), base = path.basename(nombre, ext);
    let d = path.join(dir, nombre);
    for (let i = 2; await fs.access(d).then(() => true, () => false); i++) d = path.join(dir, `${base} (${i})${ext}`);
    return d;
}
async function aInbox(rutas) {
    await fs.mkdir(DIR_INBOX, { recursive: true });
    let ok = 0;
    for (const r of rutas) {
        // Nunca se pisa lo que ya haya en el Inbox: nombre libre + COPYFILE_EXCL.
        try { const d = await nombreLibre(DIR_INBOX, path.basename(r)); await fs.copyFile(r, d, fs.constants?.COPYFILE_EXCL ?? 1);
            const [a, b] = await Promise.all([fs.stat(r), fs.stat(d)]); if (a.size === b.size) ok++; } catch { /* sigue */ }
    }
    return ok === rutas.length;
}

async function main() {
    console.log(`\nResolución de Cuarentena/duplicados  [${EJECUTAR ? 'EJECUTAR' : 'DRY-RUN'}]`);
    const catDir = path.join(DIR_CUARENTENA, 'duplicados');
    let deps; try { deps = (await fs.readdir(catDir, { withFileTypes: true })).filter(d => d.isDirectory()); } catch { deps = []; }
    if (!deps.length) { console.log('  (no hay depósitos en Cuarentena/duplicados)'); process.exit(0); }

    const db = await conectarDB();
    const cuenta = {};
    for (const d of deps) {
        const depDir = path.join(catDir, d.name);
        let estado; try { estado = JSON.parse(await fs.readFile(path.join(depDir, 'estado.json'), 'utf8')); } catch { estado = {}; }
        const ficheros = (await fs.readdir(depDir).catch(() => [])).filter(n => n !== 'estado.json' && !/\.meta\.json$/i.test(n)).map(n => path.join(depDir, n));
        const entrante = ficheros[0] || null;
        const en = await metricasFichero(entrante);

        const idExist = estado.documento_existente_id;
        const doc = (idExist && ObjectId.isValid(idExist)) ? await db.collection('biblioteca').findOne({ _id: new ObjectId(idExist) }) : null;
        // El fichero de ESTA ficha (por su nombre), no el primero de la carpeta: en una carpeta compartida sería el de otra.
        const exFichero = doc ? await archivoOriginal(carpetaDeDoc(doc), doc.nombre_archivo || null) : null;
        const ex = await metricasFichero(exFichero);

        let hashIgual = false;
        if (ex.existe && en.existe && ex.bytes === en.bytes && ex.formato === en.formato) {
            const [h1, h2] = await Promise.all([calcularHashArchivo(ex.ruta).catch(() => null), calcularHashArchivo(en.ruta).catch(() => null)]);
            hashIgual = !!(h1 && h2 && h1 === h2);
        }
        const [accion, motivo] = decidir(ex, en, hashIgual, ficheros.length);
        cuenta[accion] = (cuenta[accion] || 0) + 1;
        console.log(`  • ${d.name}\n      ${accion.toUpperCase()} — ${motivo}`);

        if (!EJECUTAR) continue;
        try {
            if (accion === 'borrar') await aLaPapelera(depDir, 'cuarentena-duplicado-identico');
            // Copiado (y comprobado) al Inbox, lo que queda del depósito va a la Papelera, no se borra.
            else if (accion === 'ambos' || accion === 'reingestar') { if (await aInbox(ficheros)) await aLaPapelera(depDir, 'cuarentena-reingestado'); }
            // 'revisar' → se deja el depósito intacto
        } catch (e) { console.error(`      ⛔ error al aplicar: ${e.message}`); }
    }

    console.log(`\n${'─'.repeat(56)}\nRESUMEN [${EJECUTAR ? 'aplicado' : 'simulado'}]:`);
    for (const [a, n] of Object.entries(cuenta)) console.log(`  ${a}: ${n}`);
    if (!EJECUTAR) console.log('\n(simulación) Re-ejecuta con --ejecutar para aplicar.');
    process.exit(0);
}

main().catch(e => { console.error('ERROR FATAL:', e); process.exit(1); });
