/**
 * MIEMBROS SIN MARCAR DE CONJUNTOS MARCADOS «ADULTOS» (2-ene, encargo 31 de BiblioLud, AF-3 pasos 2-4).
 *
 * El propietario ha decidido que, para un invitado, mande la marca de CADA documento: «si la obra está marcada y el
 * tomo no, se podrá ver ese tomo». Hoy el filtro oculta también por la marca de la obra o la colección, así que hay
 * documentos sin marcar que solo oculta su conjunto: con la regla nueva APARECERÍAN DE GOLPE. Antes de cambiar el
 * filtro (paso 5, que no hace este script) hay que saber cuáles son y marcar los que deben seguir ocultos.
 *
 *   ENSAYO (por defecto, no escribe NADA en la base): para cada obra y colección marcadas, sus miembros que no tienen
 *   `nsfw: true`, separando los que NO TIENEN el campo de los que lo tienen en `false` (estos pueden ser los que el
 *   propietario desmarcó a mano… o un lote, o la marca quitada a otro conjunto suyo: no se distinguen). Informe en
 *   logs/informes/ y guion (48 h) para --ejecutar.
 *     node scripts/nsfw-miembros-de-conjuntos.js [--excepto <lista.txt>]
 *
 *   MIGRACIÓN (paso 3): `nsfw: true` a esos miembros, MENOS los que el propietario señale en `--excepto` (un fichero
 *   con los _id de los que desmarcó él: vale el propio informe con las líneas que sobran borradas, o cualquier texto
 *   — se toman los identificadores de 24 caracteres que traiga). Solo lo que fijó el ensayo; cada documento se vuelve
 *   a mirar (sigue en un conjunto marcado, sigue sin marca, no ha cambiado de conjunto). Pide copia de la base de
 *   menos de 24 h (node scripts/copia-base.js; --hay-copia si la hiciste por otro lado), --esperados = los que se van
 *   a marcar, y --forzar-alcance por encima de SCRIPT_TOPE_ALCANCE. Diario en logs/diarios/ para --deshacer.
 *     node scripts/nsfw-miembros-de-conjuntos.js --excepto <lista.txt> --esperados <n> [--forzar-alcance] --ejecutar
 *     node scripts/nsfw-miembros-de-conjuntos.js --deshacer logs/diarios/nsfw-miembros-de-conjuntos-<fecha>.jsonl [--ejecutar]
 *
 *   COMPROBACIÓN (paso 4): repetir el ENSAYO con el mismo --excepto. Debe quedar EXACTAMENTE la lista señalada
 *   («Quedarían visibles: solo los señalados ✔»). Si sale uno más, no seguir con el paso 5.
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { abrirGuion, sigueIgual } from '../src/utils/guion-seco.js';
import { anunciarAlcance, vetoAlcance, abrirDiario, deshacerDiario } from '../src/utils/alcance-scripts.js';
import { progreso } from '../src/utils/progreso-cli.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = 'nsfw-miembros-de-conjuntos';
const args = process.argv.slice(2);
const valor = (op) => { const i = args.indexOf(op); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };
const EJECUTAR = args.includes('--ejecutar');
const FORZAR = args.includes('--forzar-alcance');
const HAY_COPIA = args.includes('--hay-copia');
const EXCEPTO = valor('--excepto');
const ESPERADOS = valor('--esperados') != null ? Number(valor('--esperados')) : null;
const DESHACER = valor('--deshacer');

// El guion no depende de --excepto (el propietario lo escribe DESPUÉS de leer el informe): solo de la versión.
const guion = abrirGuion(SCRIPT, { parametros: { version: 1 }, maxEdadHoras: 48 });

/** Los _id de 24 caracteres hexadecimales que trae un fichero de texto (la lista de excepciones del propietario). */
function leerExcepciones(ruta) {
    if (!ruta) return new Set();
    const texto = fs.readFileSync(path.resolve(ruta), 'utf8');
    return new Set((texto.match(/\b[0-9a-f]{24}\b/gi) || []).map((x) => x.toLowerCase()));
}

/** ¿Hay una copia de la base de menos de 24 h en logs/copias-bd? (como referencias-colgantes) */
function copiaReciente() {
    const dir = path.join(RAIZ, 'logs', 'copias-bd');
    try {
        return fs.readdirSync(dir).some((n) => {
            const st = fs.statSync(path.join(dir, n));
            return st.isDirectory() && Date.now() - st.mtimeMs < 24 * 3600_000;
        });
    } catch { return false; }
}

/** Obras y colecciones marcadas, y los miembros suyos que no tienen `nsfw: true`. */
async function buscar(db) {
    const [obras, colecciones] = await Promise.all([
        db.collection('obras').find({ nsfw: true }, { projection: { titulo: 1 } }).toArray(),
        db.collection('colecciones').find({ nsfw: true }, { projection: { nombre: 1, tipo: 1 } }).toArray(),
    ]);
    const conjuntos = new Map();   // 'o:<id>' | 'c:<id>' → { tipo, nombre, miembros: [] }
    for (const o of obras) conjuntos.set('o:' + o._id, { tipo: 'obra', id: String(o._id), nombre: o.titulo || '(sin título)', miembros: [] });
    for (const c of colecciones) conjuntos.set('c:' + c._id, { tipo: c.tipo === 'revista' ? 'revista' : 'colección', id: String(c._id), nombre: c.nombre || '(sin nombre)', miembros: [] });

    const filtro = {
        nsfw: { $ne: true },
        $or: [{ obra: { $in: obras.map((o) => o._id) } }, { coleccion: { $in: colecciones.map((c) => c._id) } }],
    };
    const total = obras.length || colecciones.length ? await db.collection('biblioteca').countDocuments(filtro) : 0;
    const barra = progreso(total, 'Miembros sin marcar');
    const docs = [];
    if (total) {
        const cursor = db.collection('biblioteca').find(filtro, { projection: { titulo: 1, nsfw: 1, obra: 1, coleccion: 1 } });
        for await (const d of cursor) {
            docs.push(d);
            // Un documento puede estar en una obra Y una colección marcadas: sale en las dos, se marca una vez.
            if (d.obra && conjuntos.has('o:' + d.obra)) conjuntos.get('o:' + d.obra).miembros.push(d);
            if (d.coleccion && conjuntos.has('c:' + d.coleccion)) conjuntos.get('c:' + d.coleccion).miembros.push(d);
            barra.paso(d.titulo);
        }
    }
    barra.fin();
    return { obras: obras.length, colecciones: colecciones.length, conjuntos: [...conjuntos.values()].filter((c) => c.miembros.length), docs };
}

const clase = (d) => (d.nsfw === false ? 'false' : 'sin campo');

async function ensayo(db) {
    console.log('\n🔍 ENSAYO · miembros sin marcar de obras y colecciones marcadas para adultos (no se escribe nada)\n');
    const excepto = leerExcepciones(EXCEPTO);
    const r = await buscar(db);
    const sinCampo = r.docs.filter((d) => clase(d) === 'sin campo');
    const enFalse = r.docs.filter((d) => clase(d) === 'false');
    const señalados = r.docs.filter((d) => excepto.has(String(d._id)));
    const aMarcar = r.docs.filter((d) => !excepto.has(String(d._id)));

    // Informe: por conjunto, con los títulos; primero los que tienen `false` (los dudosos).
    const lineas = [
        `MIEMBROS SIN MARCAR DE CONJUNTOS MARCADOS · ${new Date().toISOString()}`,
        `Obras marcadas: ${r.obras} · colecciones/revistas marcadas: ${r.colecciones} · con miembros sin marcar: ${r.conjuntos.length}`,
        `Documentos que hoy oculta SOLO su conjunto y que con la regla nueva se verían: ${r.docs.length}`,
        `  · sin el campo nsfw: ${sinCampo.length}`,
        `  · con nsfw: false (puede ser un desmarcado a mano… o no): ${enFalse.length}`,
        '',
        'Para el paso 3: copia este fichero, deja SOLO las líneas de los documentos que desmarcaste tú (los que deben',
        'verse) y pásalo con --excepto. Los demás se marcarán. Se toman los identificadores de 24 caracteres.',
        '',
    ];
    const ordenados = [...r.conjuntos].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    for (const c of ordenados) {
        const f = c.miembros.filter((d) => clase(d) === 'false').length;
        lineas.push(`── ${c.tipo} «${c.nombre}» (${c.id}) · ${c.miembros.length} sin marcar (${f} en false)`);
        const porClase = [...c.miembros].sort((a, b) => (clase(a) === clase(b) ? String(a.titulo).localeCompare(String(b.titulo), 'es') : clase(a) === 'false' ? -1 : 1));
        for (const d of porClase) lineas.push(`   ${d._id} · [${clase(d)}]${excepto.has(String(d._id)) ? ' [SEÑALADO]' : ''} · ${d.titulo || '(sin título)'}`);
        lineas.push('');
    }
    const dir = path.join(RAIZ, 'logs', 'informes');
    fs.mkdirSync(dir, { recursive: true });
    const informe = path.join(dir, `${SCRIPT}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`);
    fs.writeFileSync(informe, lineas.join('\n'), 'utf8');

    console.log(lineas.slice(0, 5).join('\n'));
    console.log(`\n📄 Informe completo: ${informe}`);
    if (EXCEPTO) {
        const noEstan = [...excepto].filter((id) => !r.docs.some((d) => String(d._id) === id));
        console.log(`\n--excepto: ${excepto.size} identificador(es); ${señalados.length} son miembros sin marcar de un conjunto marcado${noEstan.length ? `, ${noEstan.length} no (ya marcados, fuera de un conjunto marcado o inexistentes)` : ''}.`);
        // Paso 4: tras la migración, lo que queda sin marcar debe ser EXACTAMENTE lo señalado.
        console.log(aMarcar.length === 0
            ? '✔ Quedarían visibles: solo los señalados. Se puede pasar al paso 5 (cambiar el filtro).'
            : `✖ Quedarían visibles ${aMarcar.length} documento(s) NO señalado(s): no sigas con el paso 5 (o márcalos con --ejecutar).`);
    }
    console.log(`\nSe marcarían con --ejecutar: ${aMarcar.length}${EXCEPTO ? ` (todos menos los ${señalados.length} señalados)` : ''}.`);
    anunciarAlcance(aMarcar.length);

    // Guion: todos los candidatos (las excepciones se aplican al ejecutar, con el --excepto de entonces).
    await guion.guardar(r.docs.map((d) => ({
        _id: String(d._id), titulo: d.titulo || null,
        antes: { nsfw: d.nsfw ?? null, obra: d.obra ?? null, coleccion: d.coleccion ?? null },
    })), { total: r.docs.length, sin_campo: sinCampo.length, en_false: enFalse.length });
}

async function ejecutar(db) {
    console.log('\n✍️  EJECUCIÓN · marcar los miembros sin marcar de conjuntos marcados\n');
    const plan = await guion.leer();
    if (!plan) {
        console.log('❌ No hay un ensayo reciente (48 h) que aplicar. Lanza antes el ensayo (sin --ejecutar), revisa el informe y vuelve.');
        return;
    }
    if (!EXCEPTO) {
        console.log('❌ Falta --excepto <lista>: la lista de los que desmarcaste tú y deben verse. Si no hay ninguno, pasa un fichero vacío (a propósito).');
        return;
    }
    if (!HAY_COPIA && !copiaReciente()) {
        console.log('❌ No hay una copia de la base de menos de 24 h en logs/copias-bd. Haz antes node scripts/copia-base.js (o --hay-copia si la hiciste por otro lado).');
        return;
    }
    const excepto = leerExcepciones(EXCEPTO);
    const acciones = plan.acciones.filter((a) => !excepto.has(a._id));
    anunciarAlcance(acciones.length);
    const veto = vetoAlcance(acciones.length, { ejecutar: true, esperados: ESPERADOS, exigirEsperados: true, forzar: FORZAR });
    if (veto) { console.log(`❌ ${veto}`); return; }

    const [obrasM, colsM] = await Promise.all([
        db.collection('obras').find({ nsfw: true }, { projection: { _id: 1 } }).toArray(),
        db.collection('colecciones').find({ nsfw: true }, { projection: { _id: 1 } }).toArray(),
    ]);
    const marcadas = new Set([...obrasM.map((o) => 'o:' + o._id), ...colsM.map((c) => 'c:' + c._id)]);
    const diario = await abrirDiario(SCRIPT);
    const barra = progreso(acciones.length, 'Marcando');
    let marcados = 0, saltados = 0;
    for (const a of acciones) {
        const doc = await db.collection('biblioteca').findOne({ _id: new ObjectId(a._id) });
        // Se vuelve a mirar: que exista, que siga sin marca, en el mismo conjunto, y que ese conjunto siga marcado.
        const enMarcado = doc && ((doc.obra && marcadas.has('o:' + doc.obra)) || (doc.coleccion && marcadas.has('c:' + doc.coleccion)));
        if (!doc || doc.nsfw === true || !enMarcado || !sigueIgual(doc, a.antes)) {
            saltados++;
            barra.nota(`   ↷ ${a._id} «${a.titulo || ''}»: ya no está como en el ensayo → se salta`);
            barra.paso(a.titulo);
            continue;
        }
        const filtro = { _id: doc._id, nsfw: doc.nsfw === undefined ? { $exists: false } : doc.nsfw };
        const r = await db.collection('biblioteca').updateOne(filtro, { $set: { nsfw: true, fecha_actualizacion: new Date() } });
        if (!r.modifiedCount) { saltados++; barra.paso(a.titulo); continue; }
        await diario.campos('biblioteca', doc, { ...doc, nsfw: true }, ['nsfw']);
        marcados++;
        barra.paso(a.titulo);
    }
    barra.fin();
    await guion.archivar();
    console.log(`\nMarcados: ${marcados} · saltados: ${saltados} · señalados que se quedan como estaban: ${plan.acciones.length - acciones.length}`);
    console.log(`Diario: ${diario.ruta} (--deshacer <diario> lo devuelve).`);
    console.log('Ahora repite el ENSAYO con el mismo --excepto (paso 4): debe quedar solo lo señalado.');
}

async function main() {
    const db = await conectarDB();
    if (DESHACER) {
        const r = await deshacerDiario(db, DESHACER, { ejecutar: EJECUTAR });
        console.log(JSON.stringify(r, null, 2));
    } else if (EJECUTAR) await ejecutar(db);
    else await ensayo(db);
    process.exit(0);
}

main().catch((e) => { console.error('❌', e); process.exit(1); });
