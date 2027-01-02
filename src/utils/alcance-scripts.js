// ── ALCANCE DE LOS SCRIPTS QUE CAMBIAN MUCHAS FICHAS (encargo 29 de BiblioLud, AD-3) ───────────────────────────
// Tres scripts con un patrón de más (`.*`, `.`) cambiaban el catálogo entero: lo metían en una obra, movían sus
// carpetas y borraban las colecciones vacías, sin diario. Lo común, aquí:
//
//   · TOPE: por encima de SCRIPT_TOPE_ALCANCE fichas (config.js) no se aplica sin --forzar-alcance.
//   · EL ENSAYO FIJA EL ALCANCE: el ensayo guarda la lista de fichas (con lo que vio de cada una) en su guion
//     (guion-seco); --ejecutar solo toca ESAS, y cada una solo si sigue como la vio el ensayo (sigueIgual). Lo que
//     haya entrado entretanto no se toca. Sin ensayo válido, --ejecutar se niega.
//   · `ALCANCE`: una línea de máquina («@@ALCANCE n») que el ejecutor del panel recoge como `alcance` en
//     /api/scripts/estado, para que un cliente no tenga que leer la frase del registro.
//   · DIARIO: cada campo que cambia (con su valor de antes y de después), cada carpeta que se mueve y cada grupo que se
//     retira van a logs/diarios/<script>-<fecha>.jsonl; `deshacerDiario` lo devuelve todo (al revés, y solo lo que
//     sigue como lo dejó el script: lo que alguien cambió después no se pisa).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BSON } from 'mongodb';
import { retirarGrupoVacio } from './retirar-grupo.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR_DIARIOS = path.join(RAIZ, 'logs', 'diarios');

/** Fichas que un script puede cambiar de una vez sin --forzar-alcance. */
export function topeAlcance() {
    const n = Number(process.env.SCRIPT_TOPE_ALCANCE);
    return Number.isFinite(n) && n > 0 ? n : 200;
}

/** La línea de máquina con el alcance (el ejecutor del panel la convierte en `alcance`). */
export function anunciarAlcance(n) {
    process.stdout.write(`@@ALCANCE ${Number(n) || 0}\n`);
}

/**
 * ¿Se puede aplicar a `n` fichas? Devuelve el motivo para NO hacerlo, o null.
 * `esperados`: si se da, tiene que ser exactamente `n`; `exigirEsperados`: con --ejecutar es obligatorio.
 */
export function vetoAlcance(n, { ejecutar = false, esperados = null, exigirEsperados = false, forzar = false } = {}) {
    if (ejecutar && exigirEsperados && (esperados == null || !Number.isFinite(esperados))) {
        return 'con --ejecutar hace falta --esperados <n> (cuántas fichas esperas tocar): es la red contra un patrón de más';
    }
    if (esperados != null && Number.isFinite(esperados) && n !== esperados) {
        return `se esperaban ${esperados} ficha(s) y el criterio alcanza ${n}: no se toca nada (afina el criterio)`;
    }
    const tope = topeAlcance();
    if (ejecutar && n > tope && !forzar) {
        return `alcanza ${n} fichas, más que el tope de ${tope} (SCRIPT_TOPE_ALCANCE): revisa el criterio o, si es lo que quieres, añade --forzar-alcance`;
    }
    return null;
}

/** Valor de una ruta con puntos en un documento. */
const valorEn = (doc, ruta) => ruta.split('.').reduce((v, k) => (v == null ? undefined : v[k]), doc);
const igualesJSON = (a, b) => BSON.EJSON.stringify(a ?? null, { relaxed: false }) === BSON.EJSON.stringify(b ?? null, { relaxed: false });

/**
 * Abre el diario de una ejecución. Cada anotación se escribe en el momento (si el script se corta, lo hecho está).
 * @returns {{ruta, campos(coleccion, antes, despues, rutas), mover(de, a), retirada(tipo, id), creada(tipo, id), n}}
 */
export async function abrirDiario(script) {
    await fs.mkdir(DIR_DIARIOS, { recursive: true });
    const sello = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const ruta = path.join(DIR_DIARIOS, `${script}-${sello}.jsonl`);
    let n = 0;
    const escribir = async (linea) => {
        await fs.appendFile(ruta, BSON.EJSON.stringify({ fecha: new Date(), ...linea }, { relaxed: false }) + '\n');
        n++;
    };
    return {
        ruta,
        get n() { return n; },
        /** Los campos `rutas` de un documento, antes y después (solo los que cambiaron). */
        async campos(coleccion, antes, despues, rutas) {
            if (!antes || !despues) return;
            // «No existía» se anota aparte (sin_antes / sin_despues): EJSON escribe undefined como null, y al deshacer
            // hay que QUITAR el campo, no ponerlo a null (el $jsonSchema rechaza, p. ej., obra: null).
            const cambios = rutas
                .filter((r) => !igualesJSON(valorEn(antes, r), valorEn(despues, r)))
                .map((r) => {
                    const a = valorEn(antes, r), d = valorEn(despues, r);
                    return { ruta: r, antes: a ?? null, despues: d ?? null, ...(a === undefined ? { sin_antes: true } : {}), ...(d === undefined ? { sin_despues: true } : {}) };
                });
            if (cambios.length) await escribir({ tipo: 'campos', coleccion, _id: antes._id, rutas: cambios });
        },
        /** Una carpeta movida en disco (rutas absolutas). */
        async mover(de, a) {
            if (de && a && de !== a) await escribir({ tipo: 'mover', de, a });
        },
        /** Una obra/colección retirada (archivada por retirar-grupo). */
        async retirada(tipo, id) {
            if (id) await escribir({ tipo: 'retirada', clase: tipo, id });
        },
        /** Una obra/colección CREADA por el script: al deshacer, si se queda sin miembros, se retira (archivada). */
        async creada(tipo, id) {
            if (id) await escribir({ tipo: 'creada', clase: tipo, id });
        },
    };
}

const ARCHIVO = { obra: ['obras', 'obras_retiradas'], coleccion: ['colecciones', 'colecciones_retiradas'] };

/**
 * Deshace un diario, del final al principio. `ejecutar:false` = solo dice qué se podría.
 *   · campos: solo si cada campo sigue con el valor que dejó el script (comparación en la escritura);
 *   · mover: la carpeta vuelve si sigue donde la dejó y su sitio de antes está libre;
 *   · retirada: la obra/colección vuelve desde su copia archivada si no existe otra con su id;
 *   · creada: la obra/colección que creó el script se retira (archivada) si se ha quedado sin miembros.
 * @returns {Promise<{hechos:number, no:Array<{linea, motivo}>, lineas:number}>}
 */
export async function deshacerDiario(db, rutaDiario, { ejecutar = false } = {}) {
    const texto = await fs.readFile(rutaDiario, 'utf8');
    const lineas = texto.split('\n').filter((l) => l.trim()).map((l) => BSON.EJSON.parse(l, { relaxed: false }));
    const no = [];
    let hechos = 0;
    for (const l of lineas.reverse()) {
        try {
            if (l.tipo === 'campos') {
                const filtro = { _id: l._id };
                const set = {}, unset = {};
                for (const { ruta, antes, despues, sin_antes, sin_despues } of l.rutas || []) {
                    if (ruta !== 'fecha_actualizacion') filtro[ruta] = sin_despues || despues === undefined ? { $exists: false } : despues;
                    if (sin_antes || antes === undefined) unset[ruta] = ''; else set[ruta] = antes;
                }
                const col = db.collection(l.coleccion);
                if (!ejecutar) {
                    if (await col.countDocuments(filtro, { limit: 1 })) hechos++;
                    else no.push({ linea: l, motivo: 'la ficha cambió después (o ya se deshizo)' });
                    continue;
                }
                const upd = {};
                if (Object.keys(set).length) upd.$set = set;
                if (Object.keys(unset).length) upd.$unset = unset;
                const r = await col.updateOne(filtro, upd);
                if (r.matchedCount) hechos++; else no.push({ linea: l, motivo: 'la ficha cambió después (o ya se deshizo)' });
            } else if (l.tipo === 'mover') {
                const estaAlli = await fs.stat(l.a).then(() => true, () => false);
                const libre = !(await fs.stat(l.de).then(() => true, () => false));
                if (!estaAlli || !libre) { no.push({ linea: l, motivo: !estaAlli ? 'la carpeta ya no está donde la dejó' : 'su sitio de antes está ocupado' }); continue; }
                if (ejecutar) {
                    await fs.mkdir(path.dirname(l.de), { recursive: true });
                    await fs.rename(l.a, l.de);
                }
                hechos++;
            } else if (l.tipo === 'creada') {
                // Va antes en el diario que los miembros que se le pusieron, así que al deshacer (al revés) se mira
                // cuando ya se los han quitado: vacía → se retira como cualquier grupo vacío; con miembros, se queda.
                const campo = l.clase === 'obra' ? 'obra' : 'coleccion';
                if (await db.collection('biblioteca').countDocuments({ [campo]: l.id }, { limit: 1 })) {
                    no.push({ linea: l, motivo: 'tiene miembros: se queda' });
                    continue;
                }
                if (ejecutar && !(await retirarGrupoVacio(db, l.clase, l.id, { origen: 'deshacer-diario', motivo: 'la creó un script que se deshizo' }))) {
                    no.push({ linea: l, motivo: 'no se pudo retirar' });
                    continue;
                }
                hechos++;
            } else if (l.tipo === 'retirada') {
                const [viva, archivo] = ARCHIVO[l.clase] || [];
                if (!viva) { no.push({ linea: l, motivo: 'clase desconocida' }); continue; }
                if (await db.collection(viva).countDocuments({ _id: l.id }, { limit: 1 })) { no.push({ linea: l, motivo: 'ya existe' }); continue; }
                const copia = await db.collection(archivo).findOne({ _id_original: l.id });
                if (!copia) { no.push({ linea: l, motivo: 'no está su copia archivada' }); continue; }
                if (ejecutar) {
                    const { _id, _id_original, retirada, ...resto } = copia;
                    await db.collection(viva).insertOne({ ...resto, _id: _id_original, fecha_actualizacion: new Date() });
                    await db.collection(archivo).deleteOne({ _id });
                }
                hechos++;
            }
        } catch (e) {
            no.push({ linea: l, motivo: e.message });
        }
    }
    return { hechos, no, lineas: lineas.length };
}
