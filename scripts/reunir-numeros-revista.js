/**
 * REUNIR LOS NÚMEROS DE UNA REVISTA EN SU CABECERA (reparación).
 *
 * Para cuando los números de una misma publicación acabaron repartidos en «cabeceras» de UN solo número. Caso real
 * (14-sep-2026, 2DArtist 2012): la guía de la carpeta se recicló tras ingerir el primer número (fallo ya corregido
 * en vigilante · limpiarInbox) y los seis siguientes, sin cabecera ni pista de tipo, crearon cada uno su propia
 * cabecera («2DAIssue.074.»…), con el título sacado del nombre del fichero y CDU 000.
 *
 * Sobre los números de revista cuyo FICHERO casa con --fichero:
 *   · los cuelga de la cabecera --cabecera (la crea si no existe) con su clave de número, y BORRA las cabeceras que
 *     se queden vacías — el mismo camino que «Agrupar en colección» del panel (agrupar-docs · asignarColeccion);
 *   · un título que sea solo un resto del nombre del fichero pasa a «Cabecera nº 73 (enero 2012)» (revistas ·
 *     tituloDeNumero); un título de verdad se conserva;
 *   · la CDU GENÉRICA (vacía/0/000) pasa a la de --cdu o, sin él, a la de la CABECERA si ya tiene una buena,
 *     MOVIENDO la carpeta, por el camino del Conformador (reubicarPorCdu + aplicarCambio: diario de movimientos
 *     para la copia USB, sidecars al día, SIN cdu_manual — es una CDU automática), y la cabecera la toma también.
 *     Una CDU que ya no sea genérica no se toca.
 *
 *   node scripts/reunir-numeros-revista.js --cabecera "2DArtist" --fichero "2DAIssue" --cdu 741   (DRY-RUN: guarda el guion)
 *   … --esperados 7 --ejecutar   → en el NAS, donde están las carpetas:
 *   sudo docker exec gestor-biblioteca node scripts/reunir-numeros-revista.js --cabecera "2DArtist" --fichero "2DAIssue" --cdu 741 --esperados 7 --ejecutar
 *   node scripts/reunir-numeros-revista.js --deshacer logs/diarios/reunir-numeros-revista-<fecha>.jsonl [--ejecutar]
 *
 * Frenos (encargo 29 de BiblioLud, AD-3: con «--fichero .» alcanzaba TODAS las revistas del catálogo): --fichero
 * necesita al menos 4 letras; el ENSAYO fija qué números se tocan (guion de 24 h) y --ejecutar solo toca esos, cada
 * uno solo si no cambió; --esperados es obligatorio con --ejecutar y tiene que ser el número del ensayo; por encima de
 * SCRIPT_TOPE_ALCANCE (200) hace falta --forzar-alcance; y un DIARIO en logs/diarios/ (campos de antes, carpetas
 * movidas, cabeceras retiradas o creada) que --deshacer devuelve.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { asignarColeccion } from '../src/utils/agrupar-docs.js';
import { tituloDeNumero, tituloEsDelFichero } from '../src/utils/revistas.js';
import { indexarDoc } from '../src/utils/indice-busqueda.js';
import { reubicarPorCdu, aplicarCambio, carpetaDeDoc, carpetaExiste } from '../src/mantenimiento/util-mantenimiento.js';
import { abrirGuion, sigueIgual } from '../src/utils/guion-seco.js';
import { anunciarAlcance, vetoAlcance, abrirDiario, deshacerDiario, topeAlcance } from '../src/utils/alcance-scripts.js';

const args = process.argv.slice(2);
const valor = (flag) => { const i = args.indexOf(flag); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };
const CABECERA = valor('--cabecera');
const FICHERO = valor('--fichero');
const CDU = valor('--cdu');
const EJECUTAR = args.includes('--ejecutar');
const FORZAR = args.includes('--forzar-alcance');
const DESHACER = valor('--deshacer');
const ESPERADOS = valor('--esperados') != null ? Number(valor('--esperados')) : null;
const MIN_LETRAS_FICHERO = 4;

// Lo que el ensayo guarda de cada número y --ejecutar vuelve a comparar.
const CAMPOS_VISTOS = ['nombre_archivo', 'tipo_recurso', 'coleccion', 'titulo', 'cdu', 'ruta_base'];
// Lo que el arreglo puede cambiar, en el número y en los que comparten o cuelgan de su carpeta (reubicarPorCdu).
const CAMPOS_DOC = ['coleccion', 'coleccion_nombre', 'coleccion_fuente', 'clave_numero', 'coleccion_numero', 'titulo', 'cdu',
    'cdu_fuente', 'ruta_base', 'portada', 'imagenes', 'textos', 'audios'];
const CAMPOS_RUTAS = ['ruta_base', 'portada', 'imagenes', 'textos', 'audios'];
const CAMPOS_CABECERA = ['numeros', 'numeros_sin_fecha', 'cdu'];

const generica = (c) => ['', '0', '000'].includes(String(c || '').trim());
const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Los documentos que comparten la carpeta del número o cuelgan de ella (reubicarPorCdu también los mueve). */
async function vecinosDeCarpeta(bib, doc) {
    const base = String(doc.ruta_base || '').replace(/\/+$/, '');
    if (!base) return [];
    return bib.find({ _id: { $ne: doc._id }, $or: [{ ruta_base: base }, { ruta_base: { $regex: `^${escaparRegex(base)}/` } }] })
        .project(Object.fromEntries(CAMPOS_RUTAS.map((k) => [k, 1]))).toArray();
}

async function main() {
    const db = await conectarDB();
    if (DESHACER) {
        const r = await deshacerDiario(db, DESHACER, { ejecutar: EJECUTAR });
        console.log(`\n   ${EJECUTAR ? '↩️  Deshecho' : '🔍 Se podrían deshacer'}: ${r.hechos} de ${r.lineas} anotación(es).`);
        for (const x of r.no.slice(0, 30)) console.log(`   · no: ${x.linea.tipo} ${x.linea._id || x.linea.id || x.linea.a || ''} — ${x.motivo}`);
        if (!EJECUTAR) console.log('   (ensayo: repite con --ejecutar para deshacerlo)');
        console.log('   Nota: las fichas de lectura que la retirada de una cabecera dejó «huérfanas» no se vuelven a enlazar solas.\n');
        process.exit(0);
    }
    if (!CABECERA || !FICHERO) {
        console.error('Uso: node scripts/reunir-numeros-revista.js --cabecera "<nombre>" --fichero "<parte del nombre de fichero>" [--cdu <cdu>] [--esperados n --ejecutar]');
        process.exit(1);
    }
    // «--fichero .» o «--fichero 2» casaban con casi todo: al menos MIN_LETRAS_FICHERO letras (o cifras).
    if ((String(FICHERO).match(/[\p{L}\p{N}]/gu) || []).length < MIN_LETRAS_FICHERO) {
        console.error(`\n   ❌ --fichero necesita al menos ${MIN_LETRAS_FICHERO} letras o cifras: «${FICHERO}» alcanzaría demasiadas revistas.\n`);
        process.exit(1);
    }
    const bib = db.collection('biblioteca');
    const cols = db.collection('colecciones');
    const guion = abrirGuion('reunir-numeros-revista', { parametros: { version: 2, cabecera: CABECERA, fichero: FICHERO, cdu: CDU || null } });

    let docs;
    let accionesGuion = null;
    if (!EJECUTAR) {
        docs = await bib.find({ tipo_recurso: 'revista', nombre_archivo: new RegExp(escaparRegex(FICHERO), 'i') })
            .sort({ 'año_edicion': 1, mes_publicacion: 1, numero_issue: 1 }).toArray();
    } else {
        // Al ejecutar, SOLO los números del ensayo, y cada uno solo si sigue como lo vio.
        const g = await guion.leer();
        if (!g) {
            console.error('\n   ❌ No hay un ensayo válido con estos mismos parámetros (o caducó: 24 h). Lanza primero el ensayo (sin --ejecutar).\n');
            process.exit(1);
        }
        accionesGuion = g.acciones;
        docs = [];
        for (const a of accionesGuion) {
            const d = await bib.findOne({ _id: new ObjectId(a._id) });
            if (!d) { console.log(`   · ${a.nombre_archivo}: la ficha ya no existe → se salta`); continue; }
            if (!sigueIgual(d, a.antes)) { console.log(`   · ${a.nombre_archivo}: cambió desde el ensayo → se salta`); continue; }
            docs.push(d);
        }
    }
    const alcance = EJECUTAR ? accionesGuion.length : docs.length;
    anunciarAlcance(alcance);
    if (!docs.length) { console.log(`\n   Ningún número de revista con «${FICHERO}» en el nombre del fichero${EJECUTAR ? ' que siga como en el ensayo' : ''}.\n`); process.exit(0); }
    const veto = vetoAlcance(alcance, { ejecutar: EJECUTAR, esperados: ESPERADOS, exigirEsperados: true, forzar: FORZAR });
    if (veto) {
        console.log(`\n   ⛔ ${veto}.`);
        if (EJECUTAR) process.exit(1);
    }

    const cab = await cols.findOne({ nombre: CABECERA, tipo: 'revista' }, { collation: { locale: 'es', strength: 1 } });
    // Sin --cdu, la de la CABECERA si ya no es genérica: la corrige el primer número que entra con la CDU que dio el
    // agente al inspeccionar la carpeta, y así los números viejos quedan con la misma, sin adivinarla aquí.
    const cduObjetivo = CDU || (cab && !generica(cab.cdu) ? cab.cdu : null);
    const idsCab = new Set(docs.map((d) => String(d.coleccion || '')).filter(Boolean));
    const nombresCab = await cols.find({ _id: { $in: docs.map((d) => d.coleccion).filter(Boolean) } }, { projection: { nombre: 1 } }).toArray();

    console.log(`\n📰 Reunir ${docs.length} número(s) («${FICHERO}») en la cabecera «${CABECERA}»`
        + `${cab ? ` (existe${cab.issn ? `, ISSN ${cab.issn}` : ''}${cab.cdu ? `, CDU ${cab.cdu}` : ''})` : ' (NUEVA)'}`
        + `${cduObjetivo ? ` · CDU para los números con 000: ${cduObjetivo}${CDU ? '' : ' (la de la cabecera)'}` : ' · sin CDU que aplicar (usa --cdu)'}`);
    console.log(`   Hoy repartidos en ${idsCab.size} cabecera(s): ${nombresCab.map((c) => `«${c.nombre}»`).join(', ')}\n`);

    const plan = docs.map((d) => ({
        doc: d,
        mueveCabecera: !cab || String(d.coleccion || '') !== String(cab._id),
        titulo: tituloEsDelFichero(d.titulo, d.nombre_archivo) ? tituloDeNumero(CABECERA, d) : null,
        cdu: cduObjetivo && generica(d.cdu) ? cduObjetivo : null,
    }));
    for (const p of plan) {
        const cambios = [p.mueveCabecera && `cabecera «${p.doc.coleccion_nombre || '—'}» → «${CABECERA}»`,
            p.titulo && `título «${p.doc.titulo}» → «${p.titulo}»`, p.cdu && `CDU ${p.doc.cdu || '—'} → ${p.cdu} (mueve la carpeta)`].filter(Boolean);
        console.log(`   · ${p.doc.nombre_archivo}\n       ${cambios.length ? cambios.join('\n       ') : 'ya estaba bien'}`);
    }

    if (!EJECUTAR) {
        await guion.guardar(docs.map((d) => ({
            _id: String(d._id), nombre_archivo: d.nombre_archivo,
            antes: Object.fromEntries(CAMPOS_VISTOS.map((k) => [k, d[k] ?? null])),
        })), { n: docs.length });
        console.log(`\n   (DRY-RUN: no se ha tocado nada. El guion fija ESTOS ${docs.length} número(s) — tope sin --forzar-alcance: ${topeAlcance()}.`);
        console.log(`    Para aplicarlo: los mismos parámetros + --esperados ${docs.length} --ejecutar, en el NAS si hay cambios de CDU.)\n`);
        process.exit(0);
    }

    // SALVAGUARDA (como reparar-cdu-contaminada): mover carpetas exige estar donde viven. Fuera del NAS,
    // reubicarPorCdu cambiaría la ruta en Mongo SIN mover la carpeta y base y disco quedarían desincronizados.
    if (plan.some((p) => p.cdu)) {
        let vistas = 0;
        for (const p of plan) if (await carpetaExiste(carpetaDeDoc(p.doc))) vistas++;
        if (vistas < Math.ceil(plan.length / 2)) {
            console.error(`\n   ❌ Solo ${vistas} de ${plan.length} carpetas existen en ESTA máquina: ejecútalo en el NAS (ver cabecera).\n`);
            process.exit(1);
        }
    }

    const diario = await abrirDiario('reunir-numeros-revista');
    const cabAntes = cab ? await cols.findOne({ _id: cab._id }) : null;

    // 1) Cabecera: el camino de «Agrupar en colección» (clave de número + inventario + RETIRA —archivadas— las que
    //    se vacían). Cada número, antes y después, al diario.
    const r = await asignarColeccion(db, docs.map((d) => String(d._id)), cab ? { coleccionId: String(cab._id), fuente: 'guia' } : { nombre: CABECERA, tipo: 'revista', fuente: 'guia' });
    if (!r.ok) { console.error(`\n   ❌ ${r.motivo}\n`); process.exit(1); }
    // Cabecera creada: la primera del diario, para que al deshacer (al revés) se mire ya sin números y se retire.
    if (!cab) await diario.creada('coleccion', new ObjectId(r.coleccion._id));
    for (const d of docs) await diario.campos('biblioteca', d, await bib.findOne({ _id: d._id }), CAMPOS_DOC);
    for (const id of r.retiradas || []) await diario.retirada('coleccion', new ObjectId(id));
    console.log(`\n   ✔ ${r.n} número(s) en «${r.coleccion.nombre}»; cabeceras vaciadas y retiradas (archivadas): ${r.vaciadas}`);

    // 2) Título y CDU, documento a documento (releído: la cabecera acaba de cambiar).
    let hechos = 0, movidos = 0, fallos = 0;
    for (const p of plan) {
        try {
            const doc = await bib.findOne({ _id: p.doc._id });
            const vecinos = p.cdu ? await vecinosDeCarpeta(bib, doc) : [];
            const set = {};
            const alertas = [];
            if (p.titulo) { set.titulo = p.titulo; alertas.push(`Título del nombre del fichero → «${p.titulo}» (reunir-numeros-revista).`); }
            let carpeta = carpetaDeDoc(doc);
            if (p.cdu) {
                const reub = await reubicarPorCdu(doc, p.cdu);
                if (reub) {
                    Object.assign(set, reub.set);
                    alertas.push(...reub.alertas);
                    carpeta = carpetaDeDoc({ ...doc, ...reub.set });
                    if (reub.set.ruta_base && reub.set.ruta_base !== doc.ruta_base) movidos++;
                }
            }
            if (Object.keys(set).length) await aplicarCambio(bib, doc, carpeta, { set, alertas });
            // Al diario: la carpeta movida y los campos del número y de los que se movieron con ella.
            const despues = await bib.findOne({ _id: doc._id });
            if (despues && despues.ruta_base !== doc.ruta_base) await diario.mover(carpetaDeDoc(doc), carpetaDeDoc(despues));
            await diario.campos('biblioteca', doc, despues, CAMPOS_DOC);
            for (const v of vecinos) await diario.campos('biblioteca', v, await bib.findOne({ _id: v._id }), CAMPOS_RUTAS);
            await indexarDoc(db, doc._id);   // el título entra en la búsqueda
            hechos++;
        } catch (e) {
            fallos++;
            console.warn(`   ⚠️  ${p.doc.nombre_archivo}: ${e.message}`);
        }
    }

    // 3) La cabecera toma la CDU si la suya es genérica.
    if (cduObjetivo) {
        const c = await cols.findOne({ _id: new ObjectId(r.coleccion._id) });
        if (c && generica(c.cdu)) {
            await cols.updateOne({ _id: c._id }, { $set: { cdu: cduObjetivo, fecha_actualizacion: new Date() } });
            console.log(`   ✔ CDU de la cabecera: ${c.cdu || '(vacía)'} → ${cduObjetivo}`);
        }
    }
    if (cabAntes) await diario.campos('colecciones', cabAntes, await cols.findOne({ _id: cabAntes._id }), CAMPOS_CABECERA);
    await guion.archivar();
    console.log(`   ✔ Números actualizados: ${hechos} · carpetas movidas: ${movidos}${fallos ? ` · ⚠️ fallos: ${fallos}` : ''}`);
    console.log(`   Diario: ${diario.ruta}\n   Para deshacerlo: node scripts/reunir-numeros-revista.js --deshacer "${diario.ruta}" [--ejecutar]\n`);
    process.exit(fallos ? 1 : 0);
}

main().catch((e) => { console.error('❌', e); process.exit(1); });
