#!/usr/bin/env node
/**
 * AGRUPA VARIOS DOCUMENTOS SUELTOS EN UNA OBRA MULTIVOLUMEN, bajo UNA sola CDU y UNA sola carpeta.
 *
 * Para qué: una colección que se cataloga tomo a tomo sin ISBN ni capa de texto (unos cbz de láminas, por
 * ejemplo) hace que el clasificador tenga que ADIVINAR la CDU en cada volumen. El resultado real con los
 * grabados de la Encyclopédie fueron 16 documentos repartidos por SEIS CDU distintas —siete de ellas en el
 * comodín `000` y una en «literatura española»—, cada una en su carpeta. Ninguno es un error de catalogación
 * recuperable con más datos: es que no hay datos. Se arregla a mano, y esto lo automatiza.
 *
 * Deja exactamente lo que habría dejado una ingesta normal de obra multivolumen:
 *   <clase>/<division>/<cdu>/obras/<obra>/vol-1, vol-2, …   (ver utils/rutas.js · rutaCatalogo)
 *
 *   node scripts/agrupar-en-obra.js --patron "<regex sobre nombre_archivo>" --titulo "<título de la obra>" \
 *                                   --cdu <cdu>                                   (ENSAYO: lista y guarda el guion)
 *   node scripts/agrupar-en-obra.js … --esperados <n> --ejecutar                  (aplica SOLO lo del ensayo)
 *   node scripts/agrupar-en-obra.js --deshacer logs/diarios/agrupar-en-obra-<fecha>.jsonl [--ejecutar]
 *
 * Frenos (encargo 29 de BiblioLud, AD-3: con `--patron ".*"` metía TODO el catálogo en una obra, le cambiaba la
 * materia, movía sus carpetas y borraba las colecciones vacías, sin diario):
 *   · el ENSAYO fija a qué fichas alcanza (guion de 24 h con lo que vio de cada una); --ejecutar solo toca esas, y
 *     cada una solo si sigue igual. Sin ensayo con los mismos parámetros, --ejecutar se niega;
 *   · con --ejecutar, --esperados es OBLIGATORIO y tiene que ser el número del ensayo;
 *   · por encima de SCRIPT_TOPE_ALCANCE (200, config.js) fichas, no sin --forzar-alcance;
 *   · DIARIO en logs/diarios/ con cada campo de antes, cada carpeta movida, la obra y las colecciones retiradas
 *     (archivadas por retirar-grupo, ya no borradas): --deshacer lo devuelve.
 *
 * ⚠ ANTES DE `--ejecutar`: copia de seguridad de la base de datos. Los ficheros se MUEVEN (nunca se borran) y si
 * la carpeta destino ya existe, ese tomo se salta.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { rutaCatalogo } from '../src/utils/rutas.js';
import { resolverObra, registrarVolumenEnObra } from '../src/utils/obras.js';
import { retirarGrupoVacio } from '../src/utils/retirar-grupo.js';
import { abrirGuion, sigueIgual } from '../src/utils/guion-seco.js';
import { anunciarAlcance, vetoAlcance, abrirDiario, deshacerDiario, topeAlcance } from '../src/utils/alcance-scripts.js';
import { reindexarDocs } from '../src/utils/indice-busqueda.js';
import { otroDocEnCarpeta } from '../src/utils/carpeta-en-uso.js';
import { nsfwAlEntrar } from '../src/utils/nsfw-herencia.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const DIR_CDU = (() => { const v = process.env.PATH_CDU || 'CDU'; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); })();
const escribir = (s = '') => process.stdout.write(s + '\n');   // NO console.log: consola-timestamp lo silenciaría

const args = process.argv.slice(2);
const valor = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const EJECUTAR = args.includes('--ejecutar');
const FORZAR = args.includes('--forzar-alcance');
const DESHACER = valor('--deshacer');
const patron = valor('--patron');
const tituloObra = valor('--titulo');
const cduObra = valor('--cdu');
const esperados = valor('--esperados') != null ? Number(valor('--esperados')) : null;

// Lo que el ensayo guarda de cada ficha y --ejecutar vuelve a comparar (sigueIgual).
const CAMPOS_VISTOS = ['nombre_archivo', 'ruta_base', 'cdu', 'obra', 'volumen_numero', 'coleccion'];
// Lo que el arreglo cambia (va al diario con su valor de antes).
// `nsfw`: si la obra de destino está marcada para adultos, el tomo entra marcado (encargo 31, AF-3) — y el diario lo deshace.
const CAMPOS_CAMBIADOS = ['cdu', 'obra', 'volumen_numero', 'ruta_base', 'portada', 'imagenes', 'textos', 'audios', 'coleccion', 'clave_numero', 'nsfw'];
const CAMPOS_OBRA = ['volumenes', 'volumenes_sin_numero', 'volumenes_presentes', 'total_volumenes', 'completa', 'revision_requerida'];

/** Ruta FÍSICA de un `ruta_base` web (`/recursos/a/b/c` → <DIR_CDU>/a/b/c). */
const aDisco = (web) => path.join(DIR_CDU, String(web || '').replace(/^\/recursos\/?/, ''));

const db = await conectarDB();

if (DESHACER) {
    const r = await deshacerDiario(db, DESHACER, { ejecutar: EJECUTAR });
    escribir(`\n${EJECUTAR ? '↩️  Deshecho' : '🔍 Se podrían deshacer'}: ${r.hechos} de ${r.lineas} anotación(es).`);
    for (const x of r.no.slice(0, 30)) escribir(`   · no: ${x.linea.tipo} ${x.linea._id || x.linea.id || x.linea.a || ''} — ${x.motivo}`);
    if (!EJECUTAR) escribir('   (ensayo: repite con --ejecutar para deshacerlo)');
    escribir('');
    process.exit(0);
}

if (!patron || !tituloObra || !cduObra) {
    escribir('\nFaltan argumentos.');
    escribir('  node scripts/agrupar-en-obra.js --patron "<regex>" --titulo "<obra>" --cdu <cdu> [--esperados n --ejecutar]\n');
    process.exit(1);
}

const guion = abrirGuion('agrupar-en-obra', { parametros: { version: 2, patron, titulo: tituloObra, cdu: cduObra } });

escribir(`\n${EJECUTAR ? '⚙️  EJECUTAR' : '🔍 ENSAYO'} · agrupar en obra «${tituloObra}» (CDU ${cduObra})`);
escribir(`   patrón: ${patron}`);

// ── Qué fichas: en el ensayo se buscan; al ejecutar, las del ensayo y nada más ──
let acciones;
if (!EJECUTAR) {
    const docs = await db.collection('biblioteca')
        .find({ nombre_archivo: { $regex: patron, $options: 'i' } })
        .sort({ nombre_archivo: 1 })   // el orden natural del nombre ES el orden de los tomos
        .toArray();
    acciones = docs.map((d, i) => ({
        _id: String(d._id), volumen: i + 1, nombre_archivo: d.nombre_archivo,
        antes: Object.fromEntries(CAMPOS_VISTOS.map((k) => [k, d[k] ?? null])),
    }));
} else {
    const g = await guion.leer();
    if (!g) {
        escribir('\n⛔ No hay un ensayo válido con estos mismos parámetros (o caducó: 24 h). Lanza primero el ensayo (sin');
        escribir('   --ejecutar): fija qué fichas se tocan, y --ejecutar solo toca esas.\n');
        process.exit(1);
    }
    acciones = g.acciones;
}
anunciarAlcance(acciones.length);
escribir(`   ${acciones.length} documento(s)${EJECUTAR ? ' del ensayo' : ' encontrados'} (tope sin --forzar-alcance: ${topeAlcance()})\n`);
if (!acciones.length) { escribir('Nada que hacer.\n'); process.exit(1); }

const veto = vetoAlcance(acciones.length, { ejecutar: EJECUTAR, esperados, exigirEsperados: true, forzar: FORZAR });
if (veto) {
    escribir(`⛔ ${veto}.`);
    for (const a of acciones.slice(0, 40)) escribir(`     · ${a.nombre_archivo}`);
    if (acciones.length > 40) escribir(`     … y ${acciones.length - 40} más`);
    escribir('');
    if (EJECUTAR) process.exit(1);
}

// La obra: se resuelve (o se crea) ANTES, porque su _id forma parte de la ruta de cada tomo.
let obraId = null, obraSeg = null, obraAntes = null;
if (EJECUTAR) {
    const obra = await resolverObra(db, { titulo: tituloObra, cdu: cduObra, total: acciones.length });
    obraId = obra._id;
    obraSeg = obra.isbn_obra || obra.titulo || String(obra._id);
    obraAntes = obra.creada ? null : await db.collection('obras').findOne({ _id: obraId });
    escribir(`   obra ${obra.creada ? 'CREADA' : 'reutilizada'}: ${obraId}\n`);
} else {
    const ya = await db.collection('obras').findOne({ titulo: tituloObra });
    obraId = ya?._id || '<nueva>';
    obraSeg = ya?.isbn_obra || ya?.titulo || tituloObra;
    escribir(`   obra: ${ya ? 'ya existe · ' + obraId : 'se crearía'}\n`);
}

const diario = EJECUTAR ? await abrirDiario('agrupar-en-obra') : null;
// La obra CREADA va la primera al diario: al deshacer (al revés) se mira la última, ya sin tomos, y se retira.
if (EJECUTAR && !obraAntes) await diario.creada('obra', obraId);
let movidos = 0, saltados = 0;
const coleccionesHuerfanas = new Set();
const carpetasDejadas = [];
const tocados = [];

for (const a of acciones) {
    const d = await db.collection('biblioteca').findOne({ _id: new ObjectId(a._id) });
    const volumen = a.volumen;
    escribir(`  vol-${String(volumen).padStart(2, ' ')} · ${a.nombre_archivo}`);
    if (!d) { escribir('         ⚠ la ficha ya no existe → se salta'); saltados++; continue; }
    if (EJECUTAR && !sigueIgual(d, a.antes)) { escribir('         ⚠ cambió desde el ensayo → se salta (vuelve a ensayar si hace falta)'); saltados++; continue; }
    const destino = rutaCatalogo({
        cdu: cduObra, tipo_recurso: d.tipo_recurso || 'libro', id: d._id,
        obra: obraSeg, volumen_numero: volumen,
    });
    const origenDisco = aDisco(d.ruta_base);
    const destinoDisco = aDisco(destino.web);
    escribir(`         cdu  ${d.cdu} → ${cduObra}`);
    escribir(`         de   ${d.ruta_base}`);
    escribir(`         a    ${destino.web}`);

    // Una carpeta que comparte con otra ficha (o que tiene otra dentro) no se mueve: el rename se llevaría los
    // ficheros de la otra y su ruta quedaría apuntando a la nada.
    const vecina = d.ruta_base ? await otroDocEnCarpeta(db, d.ruta_base, [d._id]) : null;
    if (vecina) {
        escribir(`         ⚠ su carpeta la comparte «${vecina.titulo || vecina._id}» → se salta (revísalo a mano)`);
        saltados++;
        continue;
    }

    if (d.coleccion) coleccionesHuerfanas.add(String(d.coleccion));
    if (!EJECUTAR) { movidos++; continue; }

    // MOVER la carpeta. Si el destino ya existe no se fusiona nada: se avisa y se deja el documento como
    // está. Fusionar a ciegas es la clase de atajo que hace perder ficheros.
    if (origenDisco !== destinoDisco) {
        if (await fs.stat(destinoDisco).then(() => true).catch(() => false)) {
            escribir('         ⚠ el destino YA existe → se salta (revísalo a mano)');
            saltados++;
            continue;
        }
        try {
            await fs.mkdir(path.dirname(destinoDisco), { recursive: true });
            await fs.rename(origenDisco, destinoDisco);
            await diario.mover(origenDisco, destinoDisco);
            carpetasDejadas.push(origenDisco);
        } catch (e) {
            escribir(`         ✖ no se pudo mover (${e.message}) → se salta, el documento queda intacto`);
            saltados++;
            continue;
        }
    }

    // Y AHORA la base de datos. Todas las rutas internas (portada, carrusel —texto u objeto {ruta}—, textos,
    // audios) cuelgan de ruta_base: se reemplaza el prefijo, que es exactamente lo que cambia.
    const rebase = (p) => (typeof p === 'string' && p.startsWith(d.ruta_base) ? destino.web + p.slice(d.ruta_base.length) : p);
    const rebaseLista = (lista) => lista.map((x) => (x && typeof x === 'object' && typeof x.ruta === 'string' ? { ...x, ruta: rebase(x.ruta) } : rebase(x)));
    const marcaAdultos = (await nsfwAlEntrar(db, d._id, { obra: obraId })).nsfw === true;
    await db.collection('biblioteca').updateOne({ _id: d._id }, {
        $set: {
            ...(marcaAdultos ? { nsfw: true } : {}),
            cdu: cduObra,
            obra: obraId,
            volumen_numero: volumen,
            ruta_base: destino.web,
            fecha_actualizacion: new Date(),
            ...(d.portada ? { portada: rebase(d.portada) } : {}),
            ...(Array.isArray(d.imagenes) ? { imagenes: rebaseLista(d.imagenes) } : {}),
            ...(Array.isArray(d.textos) ? { textos: rebaseLista(d.textos) } : {}),
            ...(Array.isArray(d.audios) ? { audios: rebaseLista(d.audios) } : {}),
        },
        // La colección de un solo miembro que arrastraba cada tomo es ruido: la obra la sustituye.
        $unset: { coleccion: '', clave_numero: '' },
    });
    const despues = await db.collection('biblioteca').findOne({ _id: d._id });
    await diario.campos('biblioteca', d, despues, CAMPOS_CAMBIADOS);
    await registrarVolumenEnObra(db, obraId, volumen, d._id, acciones.length);
    tocados.push(d._id);
    movidos++;
}

if (EJECUTAR) {
    // La obra, como quedó (su inventario): al diario con lo de antes. Si se CREÓ, deshacer la deja sin tomos y la
    // retira el panel o limpiar-huerfanos (archivada), no este script.
    if (obraAntes) {
        const obraDespues = await db.collection('obras').findOne({ _id: obraId });
        await diario.campos('obras', obraAntes, obraDespues, CAMPOS_OBRA);
    }
    // Carpetas madre que hayan quedado VACÍAS tras mover los tomos. Solo si están literalmente vacías: la regla
    // de la casa es que una carpeta con ficheros NO se toca.
    for (const origen of carpetasDejadas) {
        let dir = path.dirname(origen);
        for (let n = 0; n < 3; n++) {
            const dentro = await fs.readdir(dir).catch(() => null);
            if (!dentro || dentro.length) break;
            await fs.rmdir(dir).catch(() => {});
            dir = path.dirname(dir);
        }
    }
    // Colecciones que se han quedado sin ningún miembro: se RETIRAN (copia en colecciones_retiradas y lo que las
    // nombra suelto o marcado), nunca se borran a secas; deshacer las devuelve desde la copia.
    for (const cid of coleccionesHuerfanas) {
        let _id; try { _id = new ObjectId(cid); } catch { continue; }
        if (await retirarGrupoVacio(db, 'coleccion', _id, { origen: 'agrupar-en-obra', motivo: `sus miembros pasaron a la obra «${tituloObra}»` })) {
            await diario.retirada('coleccion', _id);
            escribir(`  🧹 colección vacía retirada (archivada): ${cid}`);
        }
    }
    if (tocados.length) await reindexarDocs(db, tocados).catch((e) => escribir(`  ⚠ índice de búsqueda: ${e.message}`));
}

escribir(`\n${'─'.repeat(70)}`);
escribir(`  ${EJECUTAR ? 'Agrupados' : 'Se agruparían'}: ${movidos}` + (saltados ? ` · saltados: ${saltados}` : ''));
if (!EJECUTAR) {
    await guion.guardar(acciones, { patron, titulo: tituloObra, cdu: cduObra, n: acciones.length });
    escribir('\n  (ENSAYO) No se ha tocado nada. El guion fija ESTAS fichas: --ejecutar solo tocará estas.');
    escribir(`  Para aplicarlo: los mismos parámetros + --esperados ${acciones.length} --ejecutar.`);
    escribir('  ⚠ Haz COPIA DE SEGURIDAD de la base de datos antes.\n');
} else {
    await guion.archivar();
    escribir(`\n  Obra ${obraId} con ${movidos} volumen(es). Diario: ${diario.ruta}`);
    escribir(`  Para deshacerlo: node scripts/agrupar-en-obra.js --deshacer "${diario.ruta}" [--ejecutar]\n`);
}
process.exit(0);
