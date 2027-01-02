#!/usr/bin/env node
/**
 * reparar-portadas.js — Localiza y REPARA documentos SIN portada o con IMÁGENES DE CARRUSEL ROTAS
 * (entradas de `imagenes[]` cuyo fichero NO existe en disco — típico de una ingesta interrumpida o de un
 * fallo al materializar las imágenes). Por cada documento afectado:
 *   1) QUITA del carrusel las imágenes cuyo fichero falta (sanea las referencias muertas);
 *   2) si la PORTADA falta o su fichero no existe, la re-resuelve:
 *        a) reusa la 1.ª imagen VÁLIDA que quede en el carrusel, o
 *        b) si no queda ninguna, EXTRAE la 1.ª página / cubierta del fichero original (PDF/EPUB/DjVu/cómic)
 *           con `resolverPortada` (rasterizado / cubierta embebida / remota por ISBN) → nueva portada.
 *
 * DRY-RUN por defecto (no toca nada): informa de lo que haría. `--ejecutar` aplica. `--id <id>` para uno solo.
 * Reutiliza las utilidades de mantenimiento (no reimplementa el mapeo a disco ni la resolución de portada).
 *
 * ⚠ Antes de `--ejecutar`: haz COPIA DE SEGURIDAD de la BD — escribe ficheros de portada y actualiza documentos.
 *
 * RE-EXTRAER portadas EQUIVOCADAS (no solo las que faltan): `--forzar` vuelve al fichero ORIGINAL y re-extrae la
 * cubierta aunque ya haya una (para cuando la actual es válida como fichero pero errónea — p. ej. la portada
 * compartida que heredó un miembro de colección). Debe ACOTARSE el conjunto; opciones para elegirlo:
 *   --seleccion <id|nombre>   los documentos de una SELECCIÓN guardada (cúrala en el panel)
 *   --desde AAAA-MM-DD        los ingresados en/desde esa fecha (combinable con lo demás)
 *   --ultimos N               los N documentos MÁS recientes por fecha de ingreso
 *   --primeros N              los N MENOS recientes
 *   --id <ObjectId> | --patron "<regex del nombre de archivo>"
 *
 * Uso:
 *   node scripts/reparar-portadas.js                    (dry-run, TODO el catálogo — auditoría completa, lenta)
 *   node scripts/reparar-portadas.js --sin-portada     (dry-run, solo los que NO tienen portada — rápido)
 *   node scripts/reparar-portadas.js --id <ObjectId>   (dry-run, un documento)
 *   node scripts/reparar-portadas.js --forzar --seleccion "Portadas mal" --ejecutar   (re-extrae las de esa selección)
 *   node scripts/reparar-portadas.js --forzar --ultimos 500 --ejecutar                (re-extrae los 500 últimos)
 *   node scripts/reparar-portadas.js --forzar --desde 2026-08-30 --ejecutar           (re-extrae los de esa fecha en adelante)
 *   node scripts/reparar-portadas.js --ejecutar        (aplica; combinable con --sin-portada / --id / --seleccion / --desde / --ultimos)
 *
 * EL ENSAYO FIJA EL ALCANCE (encargo 29 de BiblioLud, AD-3): el dry-run guarda en un guion (24 h) los documentos en
 * los que haría algo, con su portada y su carrusel de entonces; --ejecutar con los mismos parámetros solo toca ESOS y
 * cada uno solo si no cambió. Sin ensayo válido, --ejecutar se niega — salvo con --id (un documento que nombras tú).
 * `--sin-portada` se SUMA a --id/--patron/--seleccion (antes se ignoraba), y `--forzar` sobre un lote NO re-extrae
 * la portada que puso el usuario (manual, foto del alta, subida: su entrada del carrusel lo dice); con --id, sí.
 *
 * Progreso: imprime una línea [i/N] por documento. Con `docker exec` AÑADE -t, si no Node bufferiza la salida
 * al no haber TTY y parece congelado: `docker exec -t gestor-biblioteca node scripts/reparar-portadas.js …`
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import path from 'path';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import { ObjectId } from 'mongodb';
// config.js siembra process.env (PATH_*, knobs) — se importa ANTES que los módulos que los leen.
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { detectarTipo } from '../src/orquestador.js';
import { carpetaDeDoc, webDeDoc, archivoOriginal, numeroPaginasPdf, escribirImagen } from '../src/mantenimiento/util-mantenimiento.js';
import { resolverPortada } from '../src/utils/resolver-portada.js';
import { bufferPortadaPorISBN } from '../src/utils/portadas-isbn.js';
import { extraerMetadatosEpub } from '../src/utils/lector-epub.js';
import { leerMobi } from '../src/utils/lector-mobi.js';
import { leerChm } from '../src/utils/lector-chm.js';
import { leerPaginaDjvu } from '../src/utils/djvu.js';
import { leerPaginaComic } from '../src/utils/comic-paginas.js';
import { corregirPolaridadBuffer, invertirPngBuffer } from '../src/utils/png-polaridad.js';
import { reducirPngBuffer } from '../src/utils/reducir-png.js';
import { leerMetadatosAudio } from '../src/utils/lector-audio.js';
import { esImagenDeSistema, esImagenDeUsuario } from '../src/utils/origen-imagen.js';
import { abrirGuion, sigueIgual } from '../src/utils/guion-seco.js';
import { anunciarAlcance } from '../src/utils/alcance-scripts.js';

const EJECUTAR = process.argv.includes('--ejecutar');
const idArg = (() => { const i = process.argv.indexOf('--id'); return i >= 0 ? process.argv[i + 1] : null; })();
const patronArg = (() => { const i = process.argv.indexOf('--patron'); return i >= 0 ? process.argv[i + 1] : null; })();
// `--forzar`: RE-EXTRAE la portada aunque ya haya una válida. Hace falta cuando la portada existente es
// correcta como fichero pero MALA como imagen — el caso real: las láminas bitonales se extrajeron en negativo,
// se arreglaron dentro del cbz, y las portadas (jpg, ya derivadas) siguieron invertidas. Reusar una imagen del
// carrusel no vale entonces: hay que volver al fichero original, que ahora sí está bien.
const FORZAR = process.argv.includes('--forzar');
// `--invertir`: fuerza la vuelta del NEGATIVO de la portada, para los frontispicios MUY densos donde la
// heurística de polaridad no acierta (lámina correcta ya oscura). Exige acotar, como --forzar.
const INVERTIR = process.argv.includes('--invertir');
// Acotado del conjunto (además de --id/--patron): una SELECCIÓN guardada (por id o por nombre) y/o por FECHA DE
// INGRESO. `--ultimos N` / `--primeros N` = los N más/menos recientes por fecha_ingreso. Pensado para arreglar
// EN LOTE las portadas equivocadas: se curan «los últimos 500», «los de una selección», «desde una fecha»…
const arg = (nombre) => { const i = process.argv.indexOf(nombre); return i >= 0 ? process.argv[i + 1] : null; };
const selArg = arg('--seleccion');
const desdeArg = arg('--desde');
const ultimosN = (() => { const v = arg('--ultimos'); const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; })();
const primerosN = (() => { const v = arg('--primeros'); const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; })();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const DIR_CDU = (() => { const v = process.env.PATH_CDU || 'CDU'; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); })();
// Mapea una ruta web (/recursos/…) al fichero en disco (mismo criterio que integridad.js).
const absDe = (web) => (web ? path.join(DIR_CDU, ...(web.startsWith('/recursos/') ? web.slice('/recursos/'.length) : web).split('/')) : null);
const existe = (p) => (p ? fs.access(p).then(() => true).catch(() => false) : Promise.resolve(false));
const urlPortadaOL = (isbn) => `https://covers.openlibrary.org/b/isbn/${String(isbn).replace(/[^0-9Xx]/g, '')}-L.jpg`;

const RE_IMG = /\.(jpe?g|png|webp)$/i;
const RE_NOMBRE_PORTADA = /(cover|folder|front|portada|car[áa]tula|caratula|album)/i;
// CONTRAportada/back/trasera NO son portada. Ojo: «contraportada» CONTIENE «portada», así que sin esta
// exclusión casaba como portada y, si pesaba más, GANABA — el libro se quedaba con la contracubierta de
// portada. Mismo criterio que audiolibro.js·clasificarImagen, que ya distinguía las dos caras.
const RE_NO_PORTADA = /(contra|back|trasera|reverso|spine|lomo)/i;
/**
 * Busca una imagen SUELTA en la carpeta del documento (recursiva, acotada) y devuelve su buffer.
 * Prefiere las que se llaman como una portada (cover/folder/front/portada…); si no, la MÁS GRANDE.
 * Descarta las miniaturas (<8 KB): son iconos y adornos, peor portada que ninguna.
 */
async function imagenSueltaEnCarpeta(carpeta, nivel = 3) {
    if (!carpeta || nivel < 0) return null;
    let ents;
    try { ents = await fs.readdir(carpeta, { withFileTypes: true }); } catch { return null; }
    const candidatas = [];
    for (const e of ents) {
        if (e.name.startsWith('.') || e.name.startsWith('@')) continue;
        const p = path.join(carpeta, e.name);
        if (e.isDirectory()) { const sub = await imagenSueltaEnCarpeta(p, nivel - 1); if (sub) return sub; continue; }
        if (!RE_IMG.test(e.name)) continue;
        const st = await fs.stat(p).catch(() => null);
        if (st && st.size >= 8 * 1024)
            candidatas.push({ p, size: st.size, portada: RE_NOMBRE_PORTADA.test(e.name) && !RE_NO_PORTADA.test(e.name) });
    }
    if (!candidatas.length) return null;
    candidatas.sort((a, b) => (b.portada - a.portada) || (b.size - a.size));
    return await fs.readFile(candidatas[0].p).catch(() => null);
}

/**
 * Deja una portada de cómic lista para servir: (1) corrige el NEGATIVO —automático por contenido, o forzado
 * con --invertir para los frontispicios densos que la heurística no acierta— y (2) la ENCOGE a ~1200 px, que
 * es lo que evita el «Out of Memory» del catálogo (una lámina de 6000 px se descodifica a ~237 MB solo para
 * pintar la miniatura). Todo en JS puro (el Atom no tiene sharp). Si algo no aplica, devuelve el buffer tal
 * cual: nunca se pierde la portada por no saber tratarla.
 */
function acondicionarPortada(buf) {
    let b = buf;
    try {
        if (INVERTIR) b = invertirPngBuffer(b) || b;
        else b = corregirPolaridadBuffer(b) || b;
    } catch { /* la portada se sirve igual */ }
    try { b = reducirPngBuffer(b, { anchoMax: 1200 }) || b; } catch { /* idem */ }
    return b;
}

// Extrae un buffer JPEG de la 1.ª página/cubierta del fichero ORIGINAL (según su tipo). null si no se puede.
async function portadaDelFichero(doc, carpeta) {
    // AUDIOLIBRO: no tiene fichero-documento (su contenido son las pistas), así que archivoOriginal no
    // encuentra nada y se daba por «irreparable». Pero la carátula va EMBEBIDA en los propios mp3 (ID3/APIC) y
    // `leerMetadatosAudio` ya la devuelve. Se prueban las primeras pistas: la carátula suele estar en todas,
    // pero no siempre en la primera.
    // Se miran TODAS las pistas (tope de seguridad 40), no solo las primeras: la carátula no siempre está en
    // la pista 1 — en un audiolibro de 23 la puede llevar solo alguna. La ingesta ya hacía esto
    // (`agregarMetadatos` → `validas.find(p => p.portada)`), así que reparar debe mirar igual de lejos; con un
    // tope de 5 se perdían carátulas que SÍ estaban. Leer el ID3 es barato (parseFile no escanea el audio).
    const pistas = Array.isArray(doc.audios) ? doc.audios : [];
    for (const a of pistas.slice(0, 40)) {
        const abs = absDe(a?.ruta);
        if (!abs || !(await existe(abs))) continue;
        const meta = await leerMetadatosAudio(abs).catch(() => null);
        if (meta?.portada?.buffer?.length) return meta.portada.buffer;
    }

    // Se prefiere el fichero del PROPIO documento (nombre_archivo): si la carpeta la comparten varios libros
    // (colección mal clasificada), sin esto se sacaría la portada del libro equivocado para todos.
    const original = await archivoOriginal(carpeta, doc.nombre_archivo);
    if (!original) {
        // ÚLTIMO RECURSO (sin fichero-documento: audiolibros, software/ISO catalogado por carpeta):
        //   1) una IMAGEN SUELTA en la carpeta, RECURSIVAMENTE. Los rips de audiolibro suelen traer
        //      cover.jpg/folder.jpg junto a las pistas, y aquí las pistas viven en una SUBCARPETA
        //      (…/VSI - Hinduism/VSI - Hinduism/01…mp3), así que un vistazo al primer nivel no la ve. Se
        //      prefiere un nombre de portada; si no, la imagen más grande.
        //   2) si tampoco hay, la PORTADA REMOTA por ISBN — un software/ISO con ISBN aún tiene rescate.
        const suelta = await imagenSueltaEnCarpeta(carpeta);
        if (suelta) return suelta;
        return await bufferPortadaPorISBN(doc.isbn);
    }
    const tipo = detectarTipo(original);
    // DjVu / cómic: la 1.ª página YA es un JPEG (leerPaginaDjvu/Comic) → se usa directamente (evita pdftoppm).
    if (tipo === 'djvu') { const p = await leerPaginaDjvu(original, 0).catch(() => null); return p?.buffer || null; }
    if (tipo === 'comic') {
        const p = await leerPaginaComic(original, 0).catch(() => null);
        return p?.buffer ? acondicionarPortada(p.buffer) : null;
    }
    // Cubierta EMBEBIDA según formato (gratis, sin IA, con los lectores propios que la INGESTA ya usa):
    //   EPUB → cubierta declarada / 1.ª en orden de lectura;  MOBI/AZW → registro de imagen por EXTH+coverOffset
    //   (los MOBI con DRM no la dan);  CHM → imagen «cover/front» o la JPG/PNG mayor del paquete (los CHM de
    //   solo texto no traen ninguna). Word/RAR/ZIP no llevan cubierta extraíble → caen en la remota por ISBN.
    //   PDF → resolverPortada rasteriza la 1.ª página SIGNIFICATIVA (saltando blancos).
    let embebida = null, numPaginas = 2;
    if (tipo === 'epub') embebida = (await extraerMetadatosEpub(original).catch(() => ({}))).cubierta_base64 || null;
    else if (tipo === 'mobi') { const m = await leerMobi(original).catch(() => null); if (m?.portada?.buf?.length) embebida = m.portada.buf.toString('base64'); }
    else if (tipo === 'chm') { const c = await leerChm(original).catch(() => null); if (c?.portada?.buf?.length) embebida = c.portada.buf.toString('base64'); }
    else if (tipo === 'pdf') numPaginas = (await numeroPaginasPdf(original)) || 2;
    const remotos = doc.isbn ? [{ origen: 'openlibrary', url: urlPortadaOL(doc.isbn) }] : [];
    const { portada } = await resolverPortada({ tipo: tipo || 'otro-formato', rutas: [original], numPaginas, embebidaBase64: embebida, remotos }).catch(() => ({}));
    if (portada) return Buffer.from(portada.base64, 'base64');
    // El fichero no dio cubierta (Word/RAR/ZIP sin imágenes, CHM de solo texto, MOBI con DRM) → ÚLTIMO RECURSO:
    // portada remota por ISBN reuniendo TODAS las fuentes que usa la ingesta (OpenLibrary + Amazon + Google Books).
    return await bufferPortadaPorISBN(doc.isbn);
}

async function main() {
    const db = await conectarDB();
    const col = db.collection('biblioteca');
    // Sin filtro se revisa el catálogo ENTERO (16k+ docs), comprobando en disco todas las imágenes de cada uno:
    // es la auditoría completa, pero tarda muchísimo. `--sin-portada` va directo a los que NO tienen portada —
    // que es el caso típico tras una operación (p. ej. separar carpetas compartidas deja las portadas a null
    // para re-extraerlas). Órdenes de magnitud más rápido y hace exactamente lo que hace falta.
    const soloSinPortada = process.argv.includes('--sin-portada');
    // SELECCIÓN guardada → sus documentos (acepta el _id de la selección o su nombre).
    let idsSeleccion = null;
    if (selArg) {
        let sel = ObjectId.isValid(selArg) ? await db.collection('selecciones').findOne({ _id: new ObjectId(selArg) }) : null;
        if (!sel) sel = await db.collection('selecciones').findOne({ nombre: selArg });
        if (!sel) { console.error(`⛔ selección no encontrada: «${selArg}»`); process.exit(1); }
        idsSeleccion = (sel.docs || []);
        if (!idsSeleccion.length) { console.error(`⛔ la selección «${sel.nombre}» está vacía.`); process.exit(1); }
        console.log(`📁 Selección «${sel.nombre}»: ${idsSeleccion.length} documento(s).`);
    }
    const filtro = idArg
        ? { _id: new ObjectId(idArg) }
        : idsSeleccion ? { _id: { $in: idsSeleccion } }
        : patronArg ? { nombre_archivo: { $regex: patronArg, $options: 'i' } }
        : {};
    // `--sin-portada` SE SUMA a lo anterior (encargo 29, AD-3): con --patron o --id se ignoraba y el script revisaba
    // —y con --forzar re-extraía— también los que SÍ tenían portada.
    if (soloSinPortada) filtro.$or = [{ portada: null }, { portada: { $exists: false } }, { portada: '' }];
    // Acotar por FECHA DE INGRESO (combinable con lo anterior): --desde AAAA-MM-DD.
    if (desdeArg) {
        const d = new Date(desdeArg);
        if (isNaN(d.getTime())) { console.error(`⛔ fecha inválida en --desde: «${desdeArg}» (usa AAAA-MM-DD).`); process.exit(1); }
        filtro.fecha_ingreso = { $gte: d };
    }

    // `--forzar`/`--invertir` re-extraen la portada AUNQUE ya haya una válida (para las EQUIVOCADAS) → re-extraerían
    // TODO el catálogo (16k+, rasterizando cada uno) si no se acota. Cualquiera de estos acota el conjunto:
    const acotado = idArg || patronArg || selArg || desdeArg || ultimosN || primerosN;
    if ((FORZAR || INVERTIR) && !acotado) {
        console.error('⛔ --forzar / --invertir necesitan acotar: --id / --patron / --seleccion / --desde AAAA-MM-DD / --ultimos N / --primeros N.');
        process.exit(1);
    }
    if (INVERTIR && !FORZAR) {
        console.error('⛔ --invertir se usa junto a --forzar (hay que RE-EXTRAER la portada para invertirla).');
        process.exit(1);
    }
    const proj = {
        titulo: 1, portada: 1, imagenes: 1, ruta_base: 1, cdu: 1, tipo_recurso: 1, isbn: 1, issn: 1, formatos: 1,
        nombre_archivo: 1, audios: 1, obra: 1, isbn_obra: 1, obra_titulo: 1, volumen_numero: 1, año_edicion: 1, mes_publicacion: 1,
    };
    // Snapshot de ids primero (el trabajo por-doc es lento: rasteriza; evita CursorNotFound de Atlas).
    // `--ultimos N` / `--primeros N`: ordena por FECHA DE INGRESO y limita a los N más / menos recientes.
    let cur = col.find(filtro, { projection: { _id: 1 } });
    if (ultimosN) cur = cur.sort({ fecha_ingreso: -1 }).limit(ultimosN);
    else if (primerosN) cur = cur.sort({ fecha_ingreso: 1 }).limit(primerosN);
    let ids = (await cur.toArray()).map((d) => d._id);

    // El guion: el ensayo apunta en qué documentos haría algo (y cómo los vio); al ejecutar, solo esos.
    const guion = abrirGuion('reparar-portadas', { parametros: {
        version: 2, id: idArg, patron: patronArg, seleccion: selArg, desde: desdeArg, ultimos: ultimosN, primeros: primerosN,
        sinPortada: soloSinPortada, forzar: FORZAR, invertir: INVERTIR,
    } });
    const vistoDe = (d) => ({ portada: d.portada ?? null, imagenes: d.imagenes ?? null, nombre_archivo: d.nombre_archivo ?? null });
    let delEnsayo = null;
    if (EJECUTAR && !idArg) {
        const g = await guion.leer();
        if (!g) {
            console.error('⛔ No hay un ensayo válido con estos mismos parámetros (o caducó: 24 h). Lanza primero el ensayo (sin --ejecutar).');
            process.exit(1);
        }
        delEnsayo = new Map(g.acciones.map((a) => [a._id, a.antes]));
        ids = [...delEnsayo.keys()].map((i) => new ObjectId(i));
    }
    const accionesEnsayo = [];
    console.log(`${EJECUTAR ? '⚙️  EJECUCIÓN' : '🔍 DRY-RUN'} · ${ids.length} documento(s) a revisar${idArg ? ` (id ${idArg})` : ''}${delEnsayo ? ' (los del ensayo)' : ''}\n`);

    const st = { revisados: 0, conImagenesRotas: 0, sinPortada: 0, reusadas: 0, extraidas: 0, irreparables: 0, docsTocados: 0 };
    for (const _id of ids) {
        const doc = await col.findOne({ _id }, { projection: proj });
        if (!doc) continue;
        st.revisados++;
        if (delEnsayo && !sigueIgual(doc, delEnsayo.get(String(_id)))) {
            process.stdout.write(`${doc._id} · ${(doc.titulo || '(sin título)').slice(0, 60)} → cambió desde el ensayo: se salta\n`);
            st.cambiados = (st.cambiados || 0) + 1;
            continue;
        }
        const carpeta = carpetaDeDoc(doc);
        const imgs = Array.isArray(doc.imagenes) ? doc.imagenes : [];

        // 1) Imágenes válidas vs rotas (fichero ausente en disco).
        const validas = [], rotas = [];
        for (const im of imgs) {
            const disco = absDe(im.ruta) || (im.ruta ? path.join(carpeta, path.basename(im.ruta)) : null);
            (await existe(disco)) ? validas.push(im) : rotas.push(im);
        }
        // 2) ¿La portada actual es válida (referenciada Y su fichero existe)?
        const portadaDisco = doc.portada ? (absDe(doc.portada) || path.join(carpeta, path.basename(doc.portada))) : null;
        const portadaOk = !!doc.portada && (await existe(portadaDisco));

        if (!FORZAR && !rotas.length && portadaOk) continue; // nada que reparar

        // La portada que PUSO EL USUARIO (manual, foto del alta, subida…: su entrada del carrusel lo dice) no se
        // re-extrae con --forzar sobre un lote (encargo 29, AD-3); con --id, sí: es ese libro y lo has pedido tú.
        // Sin origen no se salta (fichas antiguas), pero tampoco se pierde: se queda en el carrusel (más abajo).
        const origenPortada = imgs.find((im) => im && String(im.ruta || '').split('?')[0] === String(doc.portada || '').split('?')[0])?.origen || null;
        if (FORZAR && portadaOk && !idArg && origenPortada && esImagenDeUsuario(origenPortada) && !rotas.length) {
            const pos = `[${String(st.revisados).padStart(String(ids.length).length)}/${ids.length}]`;
            process.stdout.write(`${pos} ${doc._id} · ${(doc.titulo || '(sin título)').slice(0, 60)} → portada del usuario (${origenPortada}): no se re-extrae sin --id\n`);
            st.delUsuario = (st.delUsuario || 0) + 1;
            continue;
        }
        const portadaDelUsuario = !!origenPortada && esImagenDeUsuario(origenPortada);

        const set = {};
        if (rotas.length) { st.conImagenesRotas++; set.imagenes = validas; }

        let accion = '', motivo = '';
        // Con --forzar sobre un lote, la portada del usuario que sigue en disco no entra aquí (solo se podan las rotas).
        const forzarEsta = FORZAR && !(portadaDelUsuario && portadaOk && !idArg);
        if (forzarEsta || !portadaOk) {
            if (!portadaOk) st.sinPortada++;
            // Al FORZAR no se reusa nada del carrusel: esas imágenes son precisamente las que están mal.
            // Se vuelve al fichero original, que es el que se ha corregido.
            const reusar = FORZAR ? null : (validas.find((im) => im.tipo === 'portada') || validas[0]);
            if (reusar) {
                set.portada = reusar.ruta;
                accion = 'reusar';
            } else if (!(await archivoOriginal(carpeta, doc.nombre_archivo)) && !(doc.audios || []).length && !(await imagenSueltaEnCarpeta(carpeta)) && !doc.isbn) {
                // No hay NADA de donde sacarla: ni fichero-documento, ni pistas de audio, ni una imagen suelta en
                // su carpeta, ni ISBN para una portada remota. Esto sí es genuinamente irreparable (dry-run ya lo ve).
                accion = 'irreparable';
                motivo = 'no hay fichero original, ni pistas de audio, ni imagen en su carpeta, ni ISBN para portada remota';
            } else if (EJECUTAR) {
                const buf = await portadaDelFichero(doc, carpeta);
                if (Buffer.isBuffer(buf) && buf.length) {
                    const { web } = await escribirImagen(carpeta, webDeDoc(doc), buf, 'portada');
                    set.portada = web;
                    // La portada anterior solo sale del carrusel si la generó el sistema (se puede volver a sacar);
                    // la del usuario o la de origen desconocido se queda, detrás de la nueva: nunca se pierde.
                    const resto = FORZAR ? validas.filter((im) => im.ruta !== doc.portada || !esImagenDeSistema(im.origen)) : validas;
                    set.imagenes = [{ ruta: web, tipo: 'portada', origen: 'reparacion' }, ...resto];
                    accion = 'extraer';
                } else {
                    // SÍ había de dónde intentarlo (fichero, pistas de audio o ISBN) pero NINGÚN método dio imagen.
                    // Es un motivo MUY distinto de «no hay fichero» y hay que decirlo: si no, un fallo del extractor
                    // se confunde con la ausencia de fichero y se persigue el problema equivocado.
                    accion = 'irreparable';
                    motivo = (doc.audios || []).length
                        ? `${doc.audios.length} pista(s) de audio: ninguna trae carátula ID3 y no hay imagen suelta en su carpeta`
                        : 'formato sin cubierta extraíble (CHM de solo texto, Word/archivo sin imágenes, MOBI con DRM) y sin portada remota por ISBN';
                }
            } else {
                accion = 'extraer'; // dry-run: hay fichero → se PODRÍA extraer la 1.ª página
            }
            if (accion === 'reusar') st.reusadas++;
            else if (accion === 'extraer') st.extraidas++;
            else st.irreparables++;
        }
        // Irreparable con una portada que apunta a un fichero que YA NO EXISTE: se retira esa referencia muerta, como
        // las imágenes rotas del carrusel. Dejarla solo enseña un hueco roto en el catálogo y, encima, ata el documento
        // a una carpeta ajena (16-oct: 26 volúmenes de Gibbon apuntaban a un mapa de TXtras e impedían reciclarla).
        // Solo en ejecución real (en seco se cumpliría también, pero allí 'extraer' aún no se ha intentado).
        const unset = {};
        if (EJECUTAR && accion === 'irreparable' && doc.portada && !portadaOk) unset.portada = '';

        const marca = `${!portadaOk || forzarEsta ? '🖼️ ' : ''}${rotas.length ? `🧹${rotas.length} ` : ''}`;
        const cola = set.portada
            ? ` → portada (${accion === 'extraer' ? 'extraída de la 1.ª página' : 'reusada'}): ${path.basename(String(set.portada))}`
            : accion === 'extraer' ? ' → se extraería la portada de su fichero (ejecuta con --ejecutar)'
            // Al FORZAR también hay que decir por qué NO se pudo: si no, un documento con portada válida
            // que falla al re-extraer no imprimiría nada y parecería que ha ido bien.
            : (!portadaOk || forzarEsta ? ` → SIN reparar: ${motivo || 'no tiene imágenes válidas ni fichero original'}${unset.portada === '' ? ' (se retira la referencia rota)' : ''}` : '');

        // Contador i/N: rasterizar la 1.ª página de un PDF tarda segundos, así que sin saber cuánto queda el
        // proceso PARECE colgado. Se escribe por stdout directamente (no console.log) por si algún import
        // trajera consola-timestamp, que silencia las líneas sin marcador de titular.
        const pos = `[${String(st.revisados).padStart(String(ids.length).length)}/${ids.length}]`;
        process.stdout.write(`${pos} ${marca}${doc._id} · ${(doc.titulo || '(sin título)').slice(0, 60)}${cola}\n`);

        // Lo que el ensayo haría (algo que sanear o una portada que sacar): al guion, con cómo lo vio.
        if (!EJECUTAR && (Object.keys(set).length || accion === 'extraer' || (accion === 'irreparable' && doc.portada && !portadaOk))) accionesEnsayo.push({ _id: String(doc._id), antes: vistoDe(doc) });
        if (EJECUTAR && (Object.keys(set).length || Object.keys(unset).length)) {
            await col.updateOne({ _id }, {
                ...(Object.keys(set).length ? { $set: set } : {}),
                ...(Object.keys(unset).length ? { $unset: unset } : {}),
            });
            st.docsTocados++;
        }
    }

    console.log(`\n=== RESUMEN (${EJECUTAR ? 'APLICADO' : 'dry-run'}) ===`);
    console.log(`  revisados            : ${st.revisados}`);
    console.log(`  con imágenes rotas   : ${st.conImagenesRotas}  (referencias muertas saneadas)`);
    console.log(`  sin portada válida   : ${st.sinPortada}`);
    console.log(`     · reusando imagen : ${st.reusadas}`);
    console.log(`     · extrayendo pág. : ${st.extraidas}`);
    console.log(`     · irreparables    : ${st.irreparables}  (sin imágenes válidas ni fichero original)`);
    if (st.cambiados) console.log(`  cambiados tras ensayo: ${st.cambiados}  (no se tocan)`);
    if (st.delUsuario) console.log(`  portada del usuario  : ${st.delUsuario}  (no re-extraída: solo con --id)`);
    console.log(`  documentos tocados   : ${st.docsTocados}`);
    if (!EJECUTAR) {
        anunciarAlcance(accionesEnsayo.length);
        await guion.guardar(accionesEnsayo, { n: accionesEnsayo.length });
        console.log(`\n▶ El guion fija ESTOS ${accionesEnsayo.length} documento(s). Ejecuta con --ejecutar (mismos parámetros) para aplicar`);
        console.log('  (haz COPIA DE SEGURIDAD de la BD antes).');
    } else {
        anunciarAlcance(ids.length);
        if (delEnsayo) await guion.archivar();
    }
    process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
