#!/usr/bin/env node
/**
 * Devuelve a su ficha las VERSIONES que una fusión dejó fuera (27-dic).
 *
 * Al unir dos fichas, `fusionarDocumentos` movía el fichero principal de la ficha retirada a la carpeta de la que
 * se queda, pero NO las versiones que esa ficha ya tenía (venía de otra unión anterior: su AZW3 con su EPUB). Su
 * carpeta, con el fichero de la versión dentro, se iba a la Papelera. Medido: «Battles of the Dark Ages» quedó con
 * PDF + AZW3 y su EPUB en la Papelera. La fusión ya lo hace bien (utils/fusionar-versiones.js·anexarVersionHeredada);
 * esto arregla lo que se unió antes.
 *
 * Para cada ficha archivada en `biblioteca_fusionados` que tenía `versiones[]`, mira si la ficha que la absorbió
 * (siguiendo las redirecciones) tiene cada versión (por hash o por nombre+tamaño). La que falta se busca:
 *   1) en la carpeta de la ficha (ya está, solo falta la entrada);
 *   2) en la carpeta original de la retirada, si aún existe;
 *   3) en la Papelera, en las subcarpetas «…_fusion-<id del principal>» (con el mismo tamaño).
 * y con --ejecutar se lleva a la carpeta de la ficha y se añade a `versiones[]` y al selector de textos.
 * Nunca borra nada: lo que no se encuentra se lista.
 *
 *   node scripts/reparar-versiones-perdidas.js            (seco: lista lo que falta y dónde está)
 *   node scripts/reparar-versiones-perdidas.js --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { conectarDB } from '../src/database.js';
import { carpetaDeDoc } from '../src/mantenimiento/util-mantenimiento.js';
import { COLECCION_FUSIONADOS, anexarVersionHeredada, etiquetaTexto } from '../src/utils/fusionar-versiones.js';
import { dirPapelera } from '../src/utils/papelera.js';
import { regenerarSidecarsDoc } from '../src/utils/registro.js';
import { progreso } from '../src/utils/progreso-cli.js';

const EJECUTAR = process.argv.includes('--ejecutar');

const db = await conectarDB();
const bib = db.collection('biblioteca');

// La ficha que hoy tiene lo que absorbió `id` (una retirada puede haberse unido después a otra).
async function fichaActual(id) {
    let actual = id;
    for (let i = 0; i < 10; i++) {
        const doc = await bib.findOne({ _id: actual });
        if (doc) return doc;
        const r = await db.collection('redirecciones').findOne({ _id: actual });
        if (!r?.a) return null;
        actual = r.a;
    }
    return null;
}

// Subcarpetas de la Papelera de una fusión con ese principal (la etiqueta es «fusion-<id>»), leídas una vez.
const papelera = dirPapelera();
const subcarpetas = await fs.readdir(papelera).catch(() => []);
const subDeFusion = (idPrincipal) => subcarpetas.filter((n) => n.endsWith(`_fusion-${idPrincipal}`)).map((n) => path.join(papelera, n));

// Busca un fichero por nombre (y tamaño, si se sabe) dentro de un árbol. Devuelve su ruta o null.
async function buscarEn(dir, nombre, tamano) {
    let entradas;
    try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of entradas) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            const r = await buscarEn(p, nombre, tamano);
            if (r) return r;
        } else if (e.name === nombre) {
            const st = await fs.stat(p).catch(() => null);
            if (st && (!tamano || st.size === tamano)) return p;
        }
    }
    return null;
}

const archivadas = await db.collection(COLECCION_FUSIONADOS)
    .find({ 'ficha.versiones.0': { $exists: true } }, { projection: { principal: 1, 'ficha._id': 1, 'ficha.titulo': 1, 'ficha.ruta_base': 1, 'ficha.versiones': 1 } })
    .toArray();
console.log(`Fichas retiradas que tenían versiones propias: ${archivadas.length}`);

const cuenta = { ya: 0, enCarpeta: 0, enOriginal: 0, enPapelera: 0, noEncontrada: 0, sinFicha: 0, arregladas: 0 };
const faltan = [];
const prog = progreso(archivadas.length || 1, 'Revisando');
for (const a of archivadas) {
    prog.paso(a.ficha?.titulo);
    const p = await fichaActual(a.principal);
    if (!p) { cuenta.sinFicha++; continue; }
    const carpetaP = carpetaDeDoc(p);
    const hashes = new Set([p.hash_contenido, ...(p.versiones || []).map((v) => v?.hash_contenido)].filter(Boolean));
    const nombres = new Set([p.nombre_archivo, ...(p.versiones || []).map((v) => v?.nombre_archivo)].filter(Boolean));
    for (const v of a.ficha.versiones) {
        if (!v?.nombre_archivo) continue;
        if ((v.hash_contenido && hashes.has(v.hash_contenido)) || nombres.has(v.nombre_archivo)) { cuenta.ya++; continue; }
        // ¿Dónde está su fichero?
        let ruta = null, donde = null;
        const enP = path.join(carpetaP, v.nombre_archivo);
        const stP = await fs.stat(enP).catch(() => null);
        if (stP && (!v.tamano || stP.size === v.tamano)) { ruta = enP; donde = 'enCarpeta'; }
        if (!ruta && a.ficha.ruta_base) {
            const enO = path.join(carpetaDeDoc(a.ficha), v.nombre_archivo);
            const stO = await fs.stat(enO).catch(() => null);
            if (stO && (!v.tamano || stO.size === v.tamano)) { ruta = enO; donde = 'enOriginal'; }
        }
        if (!ruta) {
            for (const sub of subDeFusion(String(a.principal))) {
                ruta = await buscarEn(sub, v.nombre_archivo, v.tamano);
                if (ruta) { donde = 'enPapelera'; break; }
            }
        }
        if (!ruta) { cuenta.noEncontrada++; faltan.push(`${p._id} «${p.titulo}» — ${v.nombre_archivo}: NO encontrado`); continue; }
        cuenta[donde]++;
        faltan.push(`${p._id} «${p.titulo}» — ${v.nombre_archivo} (${donde === 'enPapelera' ? ruta : donde})`);
        if (!EJECUTAR) continue;

        // Con --ejecutar: a la carpeta de la ficha (si no está ya) y a sus versiones/textos.
        const versiones = [...(p.versiones || [])];
        const textos = [...(p.textos || [])];
        if (!textos.length && p.nombre_archivo && p.ruta_base) {
            const st = await fs.stat(path.join(carpetaP, p.nombre_archivo)).catch(() => null);
            const formato = path.extname(p.nombre_archivo).slice(1).toLowerCase();
            textos.push({ ruta: `${p.ruta_base}/${p.nombre_archivo}`, formato, orden: 1, titulo: etiquetaTexto({ formato, paginas: p.paginas, tamano: st?.size, principal: true }) });
        }
        const r = await anexarVersionHeredada({ v, carpetaO: path.dirname(ruta), carpetaP, rutaBaseP: p.ruta_base, hashesYa: hashes, versiones, textos });
        if (!r.nombre) { prog.nota(`  ⚠ ${p._id}: ${r.motivo}`); continue; }
        // El formato de la ficha (enum del esquema: los Kindle son «mobi»); ya suele estar por la unión de la fusión.
        const formato = ['azw3', 'azw', 'prc'].includes(v.formato) ? 'mobi' : v.formato;
        const update = {
            $set: { versiones, textos, fecha_actualizacion: new Date() },
            $push: { alertas_agente: `Versión «${r.nombre}» devuelta a la ficha (la fusión del ${new Date(v.fecha_fusion || Date.now()).toISOString().slice(0, 10)} la había dejado fuera).` },
        };
        if (formato && !(p.formatos || []).includes(formato)) update.$addToSet = { formatos: formato };
        await bib.updateOne({ _id: p._id }, update);
        p.versiones = versiones;
        p.textos = textos;
        nombres.add(r.nombre);
        const act = await bib.findOne({ _id: p._id });
        await regenerarSidecarsDoc(db, act, carpetaP).catch(() => {});
        cuenta.arregladas++;
    }
}
prog.fin();

console.log(`\nVersiones ya en su ficha       : ${cuenta.ya}`);
console.log(`Faltan en la ficha            : ${cuenta.enCarpeta + cuenta.enOriginal + cuenta.enPapelera + cuenta.noEncontrada}`);
console.log(`   · su fichero ya está en la carpeta : ${cuenta.enCarpeta}`);
console.log(`   · en la carpeta original           : ${cuenta.enOriginal}`);
console.log(`   · en la Papelera                   : ${cuenta.enPapelera}`);
console.log(`   · no encontrado                    : ${cuenta.noEncontrada}`);
if (cuenta.sinFicha) console.log(`Sin ficha que las absorbiera    : ${cuenta.sinFicha}`);
for (const l of faltan.slice(0, 40)) console.log(`   ${l}`);
if (faltan.length > 40) console.log(`   … y ${faltan.length - 40} más`);
console.log(EJECUTAR
    ? `\nDevueltas a su ficha: ${cuenta.arregladas}.`
    : '\nNo se ha cambiado nada. Con --ejecutar se devuelven a su ficha (haz COPIA de la base antes).');
process.exit(0);
