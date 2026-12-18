#!/usr/bin/env node
/**
 * comparar-razonamiento.js — ¿Pierde calidad «Completar a fondo» si Gemini NO razona?
 *
 * Gemini 2.5 Flash «razona» por defecto: antes de contestar escribe un borrador interno (que no se ve) y lo cobra como
 * SALIDA, la tarifa cara. En la lectura de páginas de «Completar a fondo» eran ~3.100 tokens por libro, el 80 % de lo
 * que costaba la llamada de pago. Este script manda las MISMAS imágenes con la MISMA plantilla
 * (plantilla-vision·PROMPT_VISION_COMPLETO) a la clave de PAGO dos veces — con razonamiento y sin él — y compara,
 * campo a campo, lo que devuelve cada una, además de los tokens y el coste de cada modo.
 *
 * Los libros son candidatos REALES de la campaña (autor puesto a la editorial o sin autor, con imágenes en disco).
 * No escribe nada en la base de datos. Gasta IA de pago: unos 2 céntimos por libro (las dos llamadas).
 *
 * Uso (donde estén las imágenes: en el NAS, o en el PC con PATH_CDU=U:/CDU):
 *   node scripts/comparar-razonamiento.js                 20 libros
 *   … --muestra 40                                        nº de libros
 *   … --informe logs/comparar-razonamiento.txt            además, el detalle libro a libro
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import path from 'node:path';
import fs from 'node:fs/promises';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { conectarDB } from '../src/database.js';
import { PROMPT_VISION_COMPLETO, normalizarExtraccionVision, evaluarCalidadExtraccion } from '../src/utils/plantilla-vision.js';
import { extraerJSON } from '../src/utils/vision.js';
import { anotarUsoIA, volcarUsoIA, conOrigenIA, costeEur } from '../src/utils/uso-ia.js';
import { PLACEHOLDERS_AUTOR } from '../src/utils/creditos-portada.js';
import { carpetaDeDoc } from '../src/mantenimiento/util-mantenimiento.js';
import { progreso } from '../src/utils/progreso-cli.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const MUESTRA = Math.max(1, Number(arg('--muestra')) || 20);
const INFORME = arg('--informe');
const MAX_IMAGENES = 6;   // las mismas que lee la campaña (enriquecer-a-fondo·leerImagenesDeDoc)
const CLAVE = (process.env.GEMINI_API_KEY_PAID || '').trim();
const MODELO = process.env.GEMINI_MODELO || 'gemini-2.5-flash';
const PRECIO = [Number(process.env.IA_PRECIO_ENTRADA_USD_M) || 0.30, Number(process.env.IA_PRECIO_SALIDA_USD_M) || 2.50];

// ── Comparación tolerante: ¿es el MISMO dato, aunque esté escrito distinto? ──
const plano = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
const igual = (a, b) => plano(a) === plano(b);
const mismoConjunto = (a = [], b = []) => {
    const A = new Set(a.map(plano).filter(Boolean));
    const B = new Set(b.map(plano).filter(Boolean));
    return A.size === B.size && [...A].every((x) => B.has(x));
};
const vacio = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

// Campos que se comparan: cómo sacarlos de la extracción normalizada y cómo decidir si coinciden.
const CAMPOS = [
    ['título', (n) => n.titulo, igual],
    ['subtítulo', (n) => n.subtitulo, igual],
    ['autores', (n) => n.autores, mismoConjunto],
    ['roles', (n) => n.contribuciones.map((c) => `${c.nombre}|${c.rol}`), mismoConjunto],
    ['editorial', (n) => n.editorial, igual],
    ['año', (n) => n['año_edicion'], (a, b) => a === b],
    ['idioma', (n) => n.idioma, igual],
    ['ISBN', (n) => n.isbn, mismoConjunto],
    ['colección', (n) => n.coleccion_nombre, igual],
    ['CDU', (n) => n.cdu, igual],
];

/** Una llamada a la clave de pago; devuelve la extracción normalizada + tokens + coste + ms. */
async function leer(imagenes, razonar) {
    const generationConfig = { responseMimeType: 'application/json' };
    // EXPLÍCITO en los dos modos: desde dic-2026 gemini-2.5-flash ya no razona si no se le pide (medido 18-dic: 0
    // tokens de razonamiento sin thinkingConfig), así que «sin decir nada» ya no es el modo «con razonar» de
    // octubre-noviembre (2.500-3.900 tokens por libro). -1 = razonamiento DINÁMICO (el modelo decide cuánto).
    generationConfig.thinkingConfig = { thinkingBudget: razonar ? -1 : 0 };
    const modelo = new GoogleGenerativeAI(CLAVE).getGenerativeModel({ model: MODELO, generationConfig });
    const t0 = Date.now();
    const res = await modelo.generateContent([PROMPT_VISION_COMPLETO, ...imagenes]);
    const ms = Date.now() - t0;
    const u = res.response.usageMetadata || {};
    const uso = { entrada: u.promptTokenCount || 0, salida: u.candidatesTokenCount || 0, razon: u.thoughtsTokenCount || 0 };
    let texto = '';
    try { texto = res.response.text(); } catch { /* respuesta bloqueada */ }
    // Al contador de uso de IA (Mantenimiento → Uso de IA), para que el gasto de la prueba conste.
    anotarUsoIA({ proveedor: 'GEMINI_API_KEY_PAID', tier: 'paid', precio: PRECIO, modelo: MODELO,
        tarea: 'plantilla', respuesta: texto, uso });
    // Sin JSON legible (respuesta bloqueada o rota): extracción vacía, que puntúa 0 y se cuenta como fallo del modo.
    const n = normalizarExtraccionVision(extraerJSON(texto) || {});
    const fallo = !extraerJSON(texto);
    return { n, fallo, uso, ms, eur: costeEur({ ...uso, precio: PRECIO }), calidad: evaluarCalidadExtraccion(n) };
}

async function imagenesDe(doc) {
    const carpeta = carpetaDeDoc(doc);
    if (!carpeta) return [];
    const out = [];
    for (const im of (doc.imagenes || []).slice(0, MAX_IMAGENES)) {
        try {
            const data = await fs.readFile(path.join(carpeta, path.basename(im.ruta)));
            out.push({ inlineData: { data: data.toString('base64'), mimeType: 'image/jpeg' } });
        } catch { /* falta el fichero */ }
    }
    return out;
}

async function main() {
    if (!CLAVE) throw new Error('Falta GEMINI_API_KEY_PAID en .env');
    const db = await conectarDB();

    // Candidatos de la campaña «Completar a fondo»: autor placeholder (la editorial colada) o sin autor, con imágenes.
    const re = new RegExp('^(' + PLACEHOLDERS_AUTOR.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$', 'i');
    const ph = (await db.collection('autores').find({ nombre: re }, { projection: { _id: 1 } }).toArray()).map((a) => a._id);
    const docs = await db.collection('biblioteca').aggregate([
        { $match: { 'imagenes.0': { $exists: true }, tipo_recurso: 'libro',
            $or: [{ autores: { $in: ph.length ? ph : [null] } }, { autores: { $size: 0 } }, { autores: { $exists: false } }] } },
        { $sample: { size: MUESTRA * 3 } },   // de más: algunos no tendrán las imágenes en disco
        { $project: { titulo: 1, ruta_base: 1, imagenes: 1, portada: 1 } },
    ]).toArray();

    const p = progreso(MUESTRA, 'Libros (con y sin razonar)');
    const filas = [];
    const coinciden = Object.fromEntries(CAMPOS.map(([c]) => [c, { igual: 0, soloCon: 0, soloSin: 0, distinto: 0 }]));
    const total = { con: { eur: 0, ms: 0, razon: 0, salida: 0, entrada: 0, calidad: 0, merece: 0, fallos: 0 },
        sin: { eur: 0, ms: 0, razon: 0, salida: 0, entrada: 0, calidad: 0, merece: 0, fallos: 0 } };

    for (const doc of docs) {
        if (filas.length >= MUESTRA) break;
        const imagenes = await imagenesDe(doc);
        if (!imagenes.length) continue;
        p.paso(doc.titulo);
        let con, sin;
        try {
            con = await leer(imagenes, true);
            sin = await leer(imagenes, false);
        } catch (e) {
            p.nota(`⚠️ ${doc._id} «${doc.titulo}»: ${String(e.message).replace(/\s+/g, ' ').slice(0, 140)}`);
            continue;
        }
        const difs = [];
        for (const [campo, sacar, cmp] of CAMPOS) {
            const a = sacar(con.n);
            const b = sacar(sin.n);
            const k = coinciden[campo];
            if (vacio(a) && vacio(b)) k.igual++;
            else if (vacio(b)) { k.soloCon++; difs.push(`${campo}: solo CON razonar → ${JSON.stringify(a)}`); }
            else if (vacio(a)) { k.soloSin++; difs.push(`${campo}: solo SIN razonar → ${JSON.stringify(b)}`); }
            else if (cmp(a, b)) k.igual++;
            else { k.distinto++; difs.push(`${campo}: CON ${JSON.stringify(a)} | SIN ${JSON.stringify(b)}`); }
        }
        for (const [modo, r] of [['con', con], ['sin', sin]]) {
            const t = total[modo];
            t.eur += r.eur; t.ms += r.ms; t.razon += r.uso.razon; t.salida += r.uso.salida; t.entrada += r.uso.entrada;
            t.calidad += r.calidad.puntuacion; if (r.calidad.merecePena) t.merece++; if (r.fallo) t.fallos++;
        }
        filas.push({ id: String(doc._id), titulo: doc.titulo, difs, con, sin });
        p.nota(`📖 ${doc._id} «${String(doc.titulo).slice(0, 50)}» · calidad ${con.calidad.puntuacion}→${sin.calidad.puntuacion}`
            + ` · ${difs.length ? difs.length + ' diferencia(s)' : 'idénticos'}`);
    }
    console.log(`\nHecho en ${p.fin()}.`);

    const n = filas.length;
    if (!n) { console.log('Ningún libro con imágenes en disco (¿PATH_CDU apunta al árbol del NAS?).'); return; }
    const linea = (modo, t) => `  ${modo.padEnd(12)} ${(t.eur / n * 100).toFixed(3)} cént/libro · ${(t.eur / n * 8000).toFixed(2)} € por 8.000`
        + ` · entrada ${Math.round(t.entrada / n)} · salida ${Math.round(t.salida / n)} · razonamiento ${Math.round(t.razon / n)} tokens`
        + ` · ${(t.ms / n / 1000).toFixed(1)} s · calidad media ${Math.round(t.calidad / n)} · merecen la pena ${t.merece}/${n}`
        + ` · sin JSON ${t.fallos}`;
    const resumen = [
        `\n═══ ${n} libros · ${MODELO} (clave de pago) ═══`,
        linea('CON razonar', total.con),
        linea('SIN razonar', total.sin),
        '\nCampo        iguales  solo-CON  solo-SIN  distintos',
        ...CAMPOS.map(([c]) => {
            const k = coinciden[c];
            return `  ${c.padEnd(11)} ${String(k.igual).padStart(6)} ${String(k.soloCon).padStart(9)} ${String(k.soloSin).padStart(9)} ${String(k.distinto).padStart(10)}`;
        }),
    ].join('\n');
    console.log(resumen);

    if (INFORME) {
        const detalle = filas.map((f) => [`\n── ${f.id} «${f.titulo}»`,
            `   CON: calidad ${f.con.calidad.puntuacion} (${f.con.calidad.señales.join(', ')})`,
            `   SIN: calidad ${f.sin.calidad.puntuacion} (${f.sin.calidad.señales.join(', ')})`,
            ...(f.difs.length ? f.difs.map((d) => `   · ${d}`) : ['   · idénticos'])].join('\n'));
        await fs.mkdir(path.dirname(path.resolve(INFORME)), { recursive: true });
        await fs.writeFile(INFORME, resumen + '\n' + detalle.join('\n') + '\n');
        console.log(`\nDetalle libro a libro: ${INFORME}`);
    }
}

await conOrigenIA('comparar-razonamiento', main).catch((e) => { console.error('❌', e.message); process.exitCode = 1; });
await volcarUsoIA();
process.exit();
