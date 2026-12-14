/**
 * COLECCIÓN DE AUDIOLIBROS — una carpeta con VARIOS audiolibros (una serie de audio; p. ej. «Joseph Campbell»
 * con muchos títulos) se cataloga como UNA colección cuyos miembros son documentos:
 *   · un AUDIOLIBRO por LIBRO (subcarpeta con audio), con su playlist agrupada por apartado/disco (`grupo`);
 *   · un documento por PDF (guías/notas), también miembro de la colección (no se pierden ni se «esconden»).
 * La estructura de disco se conserva VERBATIM (ruta_fija): Colección → Libro → apartado/disco → pistas.
 *
 * A diferencia del audiolibro suelto (audiolibro.js), aquí CADA subcarpeta de primer nivel es UN libro (un
 * audiolibro), y sus sub-subcarpetas son APARTADOS/DISCOS de ese libro (no libros distintos). El vídeo y demás
 * material no catalogable se preserva verbatim. Identificación barata: ID3 + ISBN del NOMBRE de carpeta
 * (…-9781565117358) → Fichero (OL+BNE); nunca inventa autor.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../database.js';
import { DIR_CDU, MARCA_RUTA_FIJA, carpetaDeDoc } from '../mantenimiento/util-mantenimiento.js';
import { audiolibroConMismasPistas, mismoAudio } from './audio-de-documento.js';   // ya catalogado con otro título
import { buscarEnFicheroLocal } from './buscador-local.js';
import { buscarAutoridadPorISBN } from './autoridad-isbn.js';
import { cduDeGenero, deducirIdioma, etiquetaDisco, leerISBNdeImagenes, mejorTituloPista } from './audiolibro.js';
import { arbolCDU } from './cdu-arbol.js';
import { resolverCabecera } from './colecciones.js';
import { indexarDoc } from './indice-busqueda.js';
import { esDocumentoLeible, esMaterialNotable, esVideo, formatoDocumento } from './criba-material.js';
import { agregarMetadatos, esAudio, leerMetadatosAudio } from './lector-audio.js';
import { reciclarCarpeta } from './papelera.js';
import { resolverPersona } from './resolver-persona.js';
import { resolverEditorial as resolverEditorialComun } from './resolver-editorial.js';

// Carpeta OCULTA de portadas derivadas, misma convención que audiolibro.js (la sirve express con dotfiles:allow).
const DIR_PORTADAS = '.portadas';
import { copiarVerificado, huella, renderizarPortadaMiembro } from './transmedia.js';

const EXT_IMG = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff'];
const esImagen = (n) => EXT_IMG.includes(path.extname(n).toLowerCase());
const esPdf = (n) => path.extname(n).toLowerCase() === '.pdf';
// `esVideo` viene de criba-material.js (FUENTE ÚNICA, compartida con transmedia).
// Basura de sistema/descargas parciales que NO se cataloga NI se lista en el manifiesto (ruido, no contenido).
const esRuido = (n) => /^thumbs\.db$/i.test(n) || /\.(!ut|part|crdownload|tmp|ds_store|nfo|sfv|url|m3u|m3u8)$/i.test(n);
const ignorar = (n) => n.startsWith('.') || n.startsWith('@') || n.startsWith('#') || /^thumbs\.db$/i.test(n);
const porRelNat = (a, b) => a.rel.localeCompare(b.rel, 'es', { numeric: true });

/** Lista TODOS los ficheros de un árbol con su ruta relativa (POSIX). Nunca lanza. */
async function listarFicheros(raiz) {
    const salida = [];
    const pila = [raiz];
    while (pila.length) {
        const dir = pila.pop();
        let entradas;
        try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entradas) {
            if (ignorar(e.name)) continue;
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) { pila.push(abs); continue; }
            salida.push({ abs, rel: path.relative(raiz, abs).split(path.sep).join('/'), nombre: e.name });
        }
    }
    return salida;
}

/** ISBN-13 (978/979…) embebido en un nombre de carpeta/fichero. Solo el 13 (fiable); el 10 en nombres da
 *  falsos positivos con años/códigos, así que se omite. */
function isbnDeNombre(nombre) {
    const m = String(nombre || '').replace(/[^0-9]/g, ' ').match(/(97[89]\d{10})/);
    return m ? m[1] : null;
}

/** Etiqueta CORTA del apartado/disco de un libro: «[Disc 1] - …» → «Disc 1»; «1_Origins_of_…» → «1 · Origins
 *  of …»; si no, el nombre con los guiones bajos como espacios. */
function etiquetaGrupo(nombre) {
    const n = String(nombre || '');
    const corta = etiquetaDisco(n);                 // «… CD1» / «… Disco 2» al final
    if (corta !== n) return corta;
    const disc = n.match(/\[?\s*(cd|disco?|disc|vol(?:umen)?)\s*\.?\s*(\d+)\s*\]?/i); // [Disc 1], Disc 2… en medio
    if (disc) return `${/cd/i.test(disc[1]) ? 'CD' : /vol/i.test(disc[1]) ? 'Vol' : 'Disc'} ${disc[2]}`;
    const sec = n.match(/^\s*(\d+)[\s._-]+(.+)$/);   // «1_Origins…» → sección numerada
    if (sec) return `${sec[1]} · ${sec[2].replace(/_/g, ' ').trim()}`;
    return n.replace(/_/g, ' ').trim();
}

// Título aseado (nombre de carpeta/fichero → sin ISBN, extensión, guiones bajos, basura de ripeo).
function limpiarTitulo(nombre) {
    return String(nombre || '')
        .replace(/\.(mp3|m4a|m4b|flac|wav|ogg|opus|aac|wma)$/i, '') // carpeta llamada «…Grail_Legends.mp3»
        .replace(/97[89][\d-]{10,}/g, ' ')          // ISBN pegado
        .replace(/\[[^\]]*\]/g, ' ')                 // [MP3] [192kbps]…
        .replace(/_/g, ' ')
        .replace(new RegExp('\\s+[\\[(]?(mp3|wma|m4a|m4b|flac|aac|ogg|opus)[\\])]?\\s*$', 'i'), '') // «Kant in 90 Minutes wma» (formato al final del nombre de carpeta)
        .replace(/\s{2,}/g, ' ')
        .replace(/^[\s\-–—_]+|[\s\-–—_]+$/g, '')
        .trim();
}
function tituloPista(nombre) {
    return path.basename(nombre, path.extname(nombre)).replace(/^\d+[\s.\-_]+/, '').replace(/_/g, ' ').trim();
}
// (mejorTituloPista se importa de audiolibro.js: elige el título más rico entre ID3 y nombre de fichero.)
// Grupo (obra) a partir del NOMBRE de fichero cuando el libro es una carpeta PLANA con las obras codificadas
// en el nombre («Autor -- Obra -- Disc 01 of 10.mp3» → «Obra»). Así el selector de la playlist separa las
// obras aunque no haya subcarpetas (caso Feynman). null si no sigue ese patrón.
function grupoDeNombre(nombre) {
    const partes = path.basename(nombre, path.extname(nombre)).split(/\s+--\s+/);
    return partes.length >= 3 ? partes[1].replace(/\s{2,}/g, ' ').trim() : null;
}

// Clave de OBRA de un fichero de una carpeta PLANA con varias obras («Autor -- Obra -- Disc N of M»): la
// obra SIN el sufijo de disco/lección, para que «Six Easy Pieces, Lecture 1..6» colapsen en «Six Easy
// Pieces». null si el nombre no sigue el patrón «A -- B -- C».
const RE_SUBOBRA = new RegExp('[,;:]?\\s*(lecture|lecci[óo]n|disc|disco|disque|part|parte|cd|vol(?:umen|ume)?)\\s*\\.?\\s*\\d+.*$', 'i');
function claveObra(nombre) {
    const partes = path.basename(nombre, path.extname(nombre)).split(/\s+--\s+/);
    if (partes.length < 3) return null;
    const obra = (partes[1] || '').trim();
    return (obra.replace(RE_SUBOBRA, '').replace(/\s{2,}/g, ' ').trim() || obra) || null;
}
// Grupo (sub-obra) DENTRO de una obra plana: si el segmento-obra difiere de la clave (p. ej. «Six Easy
// Pieces, Lecture 1» vs «Six Easy Pieces») → el sufijo («Lecture 1»); si coincide → null (los «Disc N of M»
// son solo el orden de pistas, no grupos útiles).
function grupoEnObra(nombre, clave) {
    const partes = path.basename(nombre, path.extname(nombre)).split(/\s+--\s+/);
    const obra = (partes[1] || '').trim();
    if (!obra || !clave || obra.toLowerCase() === String(clave).toLowerCase()) return null;
    return obra.slice(clave.length).replace(/^[\s,;:.\-–—]+/, '').trim() || null;
}
// Agrupa los AUDIOS de una carpeta PLANA en OBRAS (por claveObra) → un «libro» virtual por obra (con `plano`
// para que la ingesta sepa que los ficheros cuelgan directamente de la raíz de la colección, no de subcarpeta).
async function librosPlanos(dir) {
    const todos = await listarFicheros(dir);
    const audios = todos.filter((f) => esAudio(f.nombre));
    const imagenes = todos.filter((f) => esImagen(f.nombre)); // compartidas por la carpeta → al 1er libro (no perderlas)
    const grupos = new Map();
    for (const f of audios) {
        const k = claveObra(f.nombre) || limpiarTitulo(path.basename(dir));
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push({ ...f, grupoForzado: grupoEnObra(f.nombre, k) });
    }
    const libros = [...grupos.entries()].map(([nombre, fs]) => ({ nombre, files: fs, plano: true }));
    if (libros.length && imagenes.length) libros[0].files = [...libros[0].files, ...imagenes]; // imágenes al primero
    return libros;
}

// Obra de un fichero de audio SUELTO: el nombre sin la numeración de pista/disco («01 of 02 - X», «X - 03»,
// «X Disc 2», «Track 05»). Dos pistas de un mismo libro dan la misma clave; vacío si solo era numeración.
const RE_NUM_INICIO = new RegExp('^\\s*(\\d+(\\s*of\\s*\\d+)?|track\\s*\\d+)[\\s.\\-_]*', 'i');
const RE_NUM_FINAL = new RegExp('[\\s.\\-_,]*((cd|dis[ck]o?|part[e]?|track|pista)\\s*\\d+(\\s*of\\s*\\d+)?|\\d+(\\s*of\\s*\\d+)?)\\s*$', 'i');
function obraDeFicheroSuelto(nombre) {
    return limpiarTitulo(path.basename(nombre, path.extname(nombre)))
        .replace(RE_NUM_INICIO, '').replace(RE_NUM_FINAL, '').trim();
}

/**
 * Audios SUELTOS en la raíz de una colección MIXTA (junto a carpetas-libro) → libros virtuales PLANOS, uno por
 * obra (claveObra «A -- B -- C» o el nombre sin numeración). Solo ficheros DIRECTOS de `dir`: los de las
 * subcarpetas ya son sus propios libros. Las imágenes de la raíz no se reparten (la portada de cada carpeta-libro
 * es la suya; la colección se copia entera, así que no se pierden).
 */
async function librosSueltosEnRaiz(dir) {
    const directos = (await listarFicheros(dir)).filter((f) => !f.rel.includes('/') && esAudio(f.nombre));
    const grupos = new Map();
    for (const f of directos) {
        const k = claveObra(f.nombre) || obraDeFicheroSuelto(f.nombre) || limpiarTitulo(path.basename(dir));
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push({ ...f, grupoForzado: null });
    }
    return [...grupos.entries()].map(([nombre, files]) => ({ nombre, files, plano: true }));
}

/**
 * Analiza UN libro (subcarpeta de primer nivel de la colección): devuelve su AUDIOLIBRO (si tiene audio) con
 * la playlist agrupada por apartado/disco + ISBN/Fichero, y sus PDFs (miembros aparte). `files` son los
 * ficheros del libro con `rel` RELATIVO al propio libro.
 */
async function analizarLibro(nombreLibro, files, { plano = false } = {}) {
    const audios = files.filter((f) => esAudio(f.nombre)).sort(porRelNat);
    // DOCUMENTOS del libro: TODOS los formatos con lector propio (pdf, epub, mobi, azw3, djvu, cbz, chm,
    // docx…), no solo PDF. Antes solo se miraban los PDF y un EPUB/MOBI caía en «otros» → manifiesto →
    // INVISIBLE, con el origen ya reciclado a la Papelera (caso real: «Mammoth Books», 59 epub + 16 mobi).
    const pdfs = files.filter((f) => esDocumentoLeible(f.nombre)).sort(porRelNat);
    const imgs = files.filter((f) => esImagen(f.nombre)).sort(porRelNat);

    // Imágenes del LIBRO (a nivel de libro, NO solo del audiolibro): así, si el libro no tiene audio (p. ej.
    // «Transformations»: PDFs+vídeos+pics), sus imágenes NO se pierden — se adjuntan a sus PDFs/vídeos.
    const imagenesLibro = imgs.map((f) => ({ rel: f.rel }));
    // PORTADA COMPARTIDA del libro. Una imagen con NOMBRE DE CUBIERTA (cover/folder/portada/front) siempre vale.
    // Una imagen SUELTA (sin ese nombre) solo se comparte como portada si el libro es un AUDIOLIBRO (la carátula
    // es común a todas las pistas) o un ÚNICO documento; con VARIOS documentos distintos NO se comparte —una
    // imagen suelta suele ser un mapa/ilustración, no la cubierta de todos—: cada documento saca la SUYA (1ª
    // página) y la imagen va al carrusel. (Antes «|| imgs[0]» promocionaba cualquier imagen a portada de todos:
    // p. ej. un mapa «East-NE-full.jpg» quedaba de cubierta de los 4 tomos de Gibbon.)
    const coverNombrada = imgs.find((f) => /(^|\/)(cover|folder|portada|front)/i.test(f.rel));
    const imagenSuelta = (audios.length > 0 || pdfs.length <= 1) ? imgs[0] : null;
    const portadaLibroRel = (coverNombrada || imagenSuelta)?.rel || null;

    let audiolibro = null;
    if (audios.length) {
        const metas = [];
        for (const a of audios) metas.push(await leerMetadatosAudio(a.abs));
        const agg = agregarMetadatos(metas);

        // Título del LIBRO: en una colección organizada por carpetas, el NOMBRE DE CARPETA es el título
        // fiable (cada carpeta = un libro). El álbum del ID3 es un respaldo poco fiable aquí (viene con el
        // disco/sección —«[Disc 1]…»— o directamente mal etiquetado: p. ej. «Buddhism» con álbum «The
        // Eastern Way»). Se usa solo si la carpeta no da nada.
        const albums = [...new Set(metas.filter(Boolean).map((m) => m.album).filter(Boolean))];
        let titulo = limpiarTitulo(nombreLibro) || (albums.length === 1 ? albums[0] : null) || 'Audiolibro';
        let autor = agg.autor || null;
        let anio = agg.anio || null;
        let cdu = cduDeGenero(agg.genero);
        let idioma = deducirIdioma([titulo, autor, nombreLibro].filter(Boolean).join(' '));
        let editorial = null, sinopsis = null, dewey = null, lcc = null, ficheroHit = false;

        // ISBN: del NOMBRE de carpeta (…-9781565117358) primero; si no, del código de barras de una imagen.
        let isbn = isbnDeNombre(nombreLibro);
        if (!isbn) { const bi = await leerISBNdeImagenes(imgs.map((f) => ({ abs: f.abs, rel: f.rel, clase: 'portada' }))); isbn = bi?.isbn || null; }
        if (isbn) {
            const f = await buscarAutoridadPorISBN([isbn]).catch(() => null);   // Fichero → BNE si falta
            if (f && f.titulo) {
                ficheroHit = true;
                if (!autor && f.autores?.length) autor = f.autores[0];
                if (!anio && f.año_edicion) anio = Number(f.año_edicion) || anio;
                if (f.cdu) cdu = f.cdu;
                if (f.idioma) idioma = f.idioma;
                editorial = f.editorial || null; sinopsis = f.sinopsis || null; dewey = f.dewey || null; lcc = f.lcc || null;
            }
        }

        const pistas = audios.map((f, i) => ({
            rel: f.rel,
            titulo: mejorTituloPista(metas[i], f.nombre), // nunca pierde el nombre de fichero si el ID3 es genérico
            // Grupo: en una obra plana viene FORZADO (sub-obra/disco, p. ej. «Lecture 1»); si no, del apartado/
            // disco (subcarpeta) o de la obra codificada en el nombre.
            grupo: f.grupoForzado !== undefined ? f.grupoForzado : (f.rel.includes('/') ? etiquetaGrupo(f.rel.split('/')[0]) : grupoDeNombre(f.nombre)),
            duracion: (metas[i] && metas[i].duracion) || null,
        }));

        audiolibro = {
            titulo, autor, anio, cdu, idioma, isbn, editorial, sinopsis, dewey, lcc, ficheroHit,
            narrador: agg.narrador, genero: agg.genero, coral: agg.coral, duracionTotal: agg.duracionTotal,
            audios: pistas,
            imagenes: imagenesLibro,
            portadaRel: portadaLibroRel,
            // Carátula EMBEBIDA en los mp3 (ID3/APIC). `agregarMetadatos` ya la busca en TODAS las pistas; aquí
            // solo se conserva por si el libro no trae imagen suelta (ver más abajo, al insertar el doc).
            portadaEmbebida: agg.portadaEmbebida || null,
        };
    }

    // Cada documento lleva su FORMATO real (no todos son 'pdf'), para que la ficha lo abra con su lector.
    const pdfsOut = pdfs.map((f) => ({
        rel: f.rel,
        titulo: limpiarTitulo(path.basename(f.nombre, path.extname(f.nombre))),
        formato: formatoDocumento(f.nombre) || 'pdf',
    }));
    // VÍDEOS: se catalogan como documentos miembro (descargables) → nada de contenido queda invisible.
    const videosOut = files.filter((f) => esVideo(f.nombre)).sort(porRelNat)
        .map((f) => ({ rel: f.rel, titulo: limpiarTitulo(path.basename(f.nombre, path.extname(f.nombre))), ext: path.extname(f.nombre).slice(1).toLowerCase() }));
    // Lo que NINGÚN visor abre (ni audio, ni PDF, ni vídeo, ni imagen) se parte en dos con la CRIBA:
    //   · MATERIAL notable (.docx/.lit/.nrg/.iso…) → FICHA propia: buscable y descargable, nunca se queda solo
    //     en disco (invariante: lo que entra y no es duplicado exacto acaba con un registro que apunta a él).
    //   · el RESTO (código fuente, recursos de una app, READMEs…) → MANIFIESTO: se preserva y se deja
    //     constancia, pero no ensucia el catálogo con miles de .cpp/.h. Ver utils/criba-material.js.
    // OJO: hay que excluir TODOS los documentos leíbles (no solo los PDF). Si no, un EPUB entraba a la vez en
    // `pdfs` (catalogado) y en `otros` (manifiesto): contado dos veces y anunciado como «sin catalogar».
    const sinVisor = files.filter((f) => !esAudio(f.nombre) && !esDocumentoLeible(f.nombre) && !esVideo(f.nombre) && !esImagen(f.nombre) && !esRuido(f.nombre));
    const material = [], otros = [];
    for (const f of sinVisor.sort(porRelNat)) {
        let bytes = null;
        try { bytes = (await fs.stat(f.abs)).size; } catch { /* sin stat: la criba decide por formato y nombre */ }
        if (esMaterialNotable(f.rel, bytes))
            material.push({ rel: f.rel, titulo: limpiarTitulo(path.basename(f.nombre, path.extname(f.nombre))), ext: path.extname(f.nombre).slice(1).toLowerCase() });
        else otros.push(f.rel);
    }
    return { nombre: nombreLibro, audiolibro, pdfs: pdfsOut, videos: videosOut, material, otros, plano, imagenes: imagenesLibro, portadaRel: portadaLibroRel };
}

/** ¿Es una PARTE (disco/sección) de un libro, y no un libro/colección por sí misma? Discos «[Disc 1]»,
 *  «CD2», «Vol 3», o secciones numeradas «1_Origins…», «1996-Inward_Journey_1». */
function esParte(nombre) {
    return /(^|[\s[(_-])(cd|dis[ck]o?|disque|vol(?:umen)?)\s*\.?\s*\d+/i.test(nombre) || /^\s*\d+[\s._-]/.test(nombre);
}

/**
 * Clasifica una carpeta por su contenido:
 *   'libro' → audiolibro (audio DIRECTO, o subcarpetas con audio que son TODAS partes disco/sección);
 *   'grupo' → colección/autor (sus subcarpetas con audio son LIBROS, no partes);
 *   'pdf'   → sin audio pero con PDFs (p. ej. «Transformations…»: un libro solo-PDF, miembro de la colección);
 *   'vacio' → nada catalogable.
 */
async function clasificar(dir) {
    let ents; try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return 'vacio'; }
    ents = ents.filter((e) => !ignorar(e.name));
    const audioDir = ents.filter((e) => e.isFile() && esAudio(e.name));
    const subdirs = ents.filter((e) => e.isDirectory());
    const conAudio = [];
    for (const s of subdirs) {
        const fs2 = await listarFicheros(path.join(dir, s.name));
        if (fs2.some((f) => esAudio(f.nombre))) conAudio.push(s.name);
    }
    // COLECCIÓN MIXTA: audio suelto en la raíz Y ≥2 subcarpetas-libro (no discos/partes). Caso real 5-dic
    // «Paul Strathern - 20 Philosophers in 90 Minutes»: 18 libros en carpetas + Kierkegaard y San Agustín como
    // mp3 sueltos. Antes el audio de la raíz decidía «un solo libro» y la colección no se detectaba nunca
    // (con la guía forzando «colección», el vigilante la reintentaba cada 10 s). Con UNA sola subcarpeta se
    // sigue tratando como un libro (pistas sueltas + un «Bonus»), que es lo prudente.
    const librosEnSub = conAudio.filter((n) => !esParte(n));
    if (audioDir.length && librosEnSub.length >= 2) return 'grupo';
    if (audioDir.length) {
        // Carpeta PLANA: ¿varias OBRAS codificadas en el nombre («Autor -- Obra -- Disc N»)? → colección de
        // obras (grupo-plano); si es una sola obra → un libro.
        const claves = new Set(audioDir.map((e) => claveObra(e.name)).filter(Boolean));
        return claves.size >= 2 ? 'grupo-plano' : 'libro';
    }
    if (conAudio.length) return conAudio.every(esParte) ? 'libro' : 'grupo';
    return ents.some((e) => e.isFile() && esPdf(e.name)) || (await listarFicheros(dir)).some((f) => esPdf(f.nombre)) ? 'pdf' : 'vacio';
}

/**
 * Recolecta las COLECCIONES de un árbol: una carpeta 'grupo' cuyos hijos incluyen 'libro'/'pdf' ES una
 * colección (nombre = su nombre); un 'grupo' con solo hijos 'grupo' (contenedor de colecciones, p. ej. la
 * carpeta soltada con varios autores) se RECURRE. Así funciona tanto si sueltas un autor como varios.
 */
async function recolectarColecciones(dir, salida) {
    const clase = await clasificar(dir);
    // Carpeta PLANA con varias obras en el nombre (caso Feynman) → colección de OBRAS (libros virtuales).
    if (clase === 'grupo-plano') {
        salida.push({ nombre: limpiarTitulo(path.basename(dir)), dir, libros: await librosPlanos(dir) });
        return;
    }
    if (clase !== 'grupo') return;
    let ents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    ents = ents.filter((e) => e.isDirectory() && !ignorar(e.name));
    const hijos = [];
    for (const e of ents) { const abs = path.join(dir, e.name); hijos.push({ name: e.name, abs, clase: await clasificar(abs) }); }
    const libros = hijos.filter((h) => h.clase === 'libro' || h.clase === 'pdf').map((h) => ({ nombre: h.name, abs: h.abs }));
    // Obras SUELTAS en la raíz de la colección (mp3 de un libro entero junto a las carpetas-libro): cada una es
    // un libro virtual PLANO más; si no, quedaban fuera del catálogo (y, reciclado el origen, invisibles).
    libros.push(...await librosSueltosEnRaiz(dir));
    if (libros.length) salida.push({ nombre: limpiarTitulo(path.basename(dir)), dir, libros });
    // Recurre en sub-grupos (colecciones más profundas: autores) y en carpetas planas anidadas.
    for (const g of hijos.filter((h) => h.clase === 'grupo' || h.clase === 'grupo-plano')) await recolectarColecciones(g.abs, salida);
}

/**
 * Analiza una carpeta soltada como una o varias COLECCIONES de audiolibros (sin efectos). Detección
 * recursiva: cada carpeta «padre de libros» es una colección; cada libro (subcarpeta con audio directo o en
 * partes disco/sección, o solo-PDF) es un miembro.
 */
/** Detección LIGERA (sin leer ID3, solo estructura de ficheros) para el vigilante: ¿el drop es una COLECCIÓN
 *  de audiolibros? Sí si se detecta alguna colección con ≥2 libros/obras (1 solo = audiolibro suelto). */
// Fracción MÍNIMA de «libros» (subcarpetas-obra) con AUDIO para considerar la carpeta una COLECCIÓN DE
// AUDIOLIBROS. Por debajo es una colección de LIBROS (aunque traiga algún audio suelto): se cataloga por el
// camino de LIBROS (identificación completa: ISBN, portada propia, metadatos), no verbatim por el de audiolibros.
const AUDIO_FRACCION_MIN = Number(process.env.COLECCION_AUDIO_FRACCION_MIN || 0.5);

// ¿Los «libros» detectados son mayoritariamente AUDIO? Recorre los ficheros de cada libro y mira si hay audio.
async function librosSonDeAudio(cols) {
    let total = 0, conAudio = 0;
    for (const c of cols) {
        for (const l of c.libros) {
            total++;
            const files = l.files || await listarFicheros(l.abs);
            if (files.some((f) => esAudio(f.nombre))) conAudio++;
        }
    }
    return total > 0 && (conAudio / total) >= AUDIO_FRACCION_MIN;
}

/**
 * ¿Es la carpeta una COLECCIÓN DE AUDIOLIBROS? Exige DOS cosas: (1) ≥2 «libros» (subcarpetas-obra) y (2) que sean
 * AUDIO-DOMINANTES. Antes bastaba (1): una colección de LIBROS (Loeb, «TXtras», etc.) con ≥2 subcarpetas se
 * tragaba por este camino y sus libros se catalogaban VERBATIM por nombre —sin ISBN ni portada propia, con una
 * cubierta compartida a menudo equivocada—. Ahora, sin audio, se deja para el catalogado por LIBRO.
 */
export async function esColeccionAudiolibros(dir) {
    const cols = [];
    await recolectarColecciones(dir, cols);
    if (!cols.some((c) => c.libros.length >= 2)) return false;
    return await librosSonDeAudio(cols);
}

export async function analizarColeccionAudiolibros(dir) {
    const encontradas = [];
    await recolectarColecciones(dir, encontradas);
    const colecciones = [];
    for (const c of encontradas) {
        const miembros = [];
        for (const l of c.libros) {
            const files = l.files || await listarFicheros(l.abs); // libro-carpeta o libro virtual (obra plana)
            miembros.push(await analizarLibro(l.nombre, files, { plano: !!l.plano }));
        }
        const nAudiolibros = miembros.filter((m) => m.audiolibro).length;
        const nPdfs = miembros.reduce((s, m) => s + m.pdfs.length, 0);
        const nVideos = miembros.reduce((s, m) => s + m.videos.length, 0);
        const nOtros = miembros.reduce((s, m) => s + m.otros.length, 0);
        const nMaterial = miembros.reduce((s, m) => s + (m.material?.length || 0), 0);
        colecciones.push({ nombre: c.nombre, dir: c.dir, miembros, totales: { audiolibros: nAudiolibros, pdfs: nPdfs, videos: nVideos, material: nMaterial, otros: nOtros } });
    }
    return { colecciones };
}

// ── INGESTA: copia verbatim + colección + miembros (audiolibros, PDFs, vídeos) + manifiesto ──────────────

const webDe = (abs) => '/recursos/' + path.relative(DIR_CDU, abs).split(path.sep).join('/');
const posix = (rel) => rel.split('/');
const moda = (vals) => { const c = new Map(); for (const v of vals) if (v) c.set(v, (c.get(v) || 0) + 1); let m = null, n = 0; for (const [v, k] of c) if (k > n) { n = k; m = v; } return m; };
function limpiarUndefined(obj) { const o = {}; for (const [k, v] of Object.entries(obj)) if (v !== undefined) o[k] = v; return o; }

async function resolverEditorialRef(db, nombre) {
    return resolverEditorialComun(db, nombre);   // por nombre o grafía (utils/resolver-editorial.js)
}

/**
 * Ingesta REAL de una colección de audiolibros. Por cada colección detectada: copia su carpeta VERBATIM a
 * `<cdu>/audiolibros/<colección>/`, crea la `colección` y sus MIEMBROS (un audiolibro por libro con su
 * playlist; un doc por PDF; un doc por VÍDEO —descargable— para que NADA quede invisible), escribe un
 * MANIFIESTO de lo no catalogable, y solo tras VERIFICAR la copia recicla el origen. AÑADIR siempre, BORRAR
 * nunca: los duplicados por título se CONSERVAN (no se fusionan).
 */
export async function ingestarColeccionAudiolibros(dir, { db: dbArg, reciclarOrigen = true } = {}) {
    const db = dbArg || await conectarDB();
    const { colecciones } = await analizarColeccionAudiolibros(dir);
    if (!colecciones.length) return { ok: false, motivo: 'no se detectó ninguna colección de audiolibros' };
    // DE DENTRO HACIA FUERA. La detección puede devolver colecciones ANIDADAS (una colección dentro de otra:
    // «mammoth Books» y, dentro, «…Best New Horror-Volume 17»). Como cada una copia su carpeta y luego RECICLA
    // su origen, procesar la PADRE primero se llevaba la carpeta entera —incluida la hija— y al llegar a la
    // hija su origen ya no existía: se copiaba NADA y sus documentos quedaban apuntando a una carpeta vacía
    // (los mp3 inalcanzables del caso real). Procesando las más PROFUNDAS primero, cada colección copia y
    // recicla lo suyo, la padre ya no la incluye, y no hay contenido duplicado ni rutas colgando.
    colecciones.sort((a, b) => b.dir.split(/[\\/]/).length - a.dir.split(/[\\/]/).length);

    const bib = db.collection('biblioteca');
    const resultados = [];

    for (const c of colecciones) {
        // YA CATALOGADO CON OTRO TÍTULO (14-dic): el anti-duplicados de abajo compara títulos dentro de la colección,
        // y un audiolibro que entró antes SUELTO (con el título del ID3) se volvía a catalogar aquí con el de su
        // carpeta — 15 audios de Hot English, dos fichas y dos copias en disco cada uno. Un miembro que es SOLO audio
        // (sin PDF, vídeo ni material) y cuyas pistas son, byte a byte, las de una ficha existente, no se copia: su
        // carpeta de origen va a la Papelera (se puede recuperar) y se sigue con los demás.
        const repetidos = [];
        for (const m of c.miembros) {
            if (!m.audiolibro || m.plano || (m.pdfs || []).length || (m.videos || []).length || (m.material || []).length) continue;
            const previo = await audiolibroConMismasPistas(db, (m.audiolibro.audios || []).map((a) => a.rel)).catch(() => null);
            if (!previo) continue;
            const dirMiembro = path.join(c.dir, m.nombre);
            if (!(await mismoAudio(dirMiembro, carpetaDeDoc(previo), { bytes: true }).catch(() => false))) continue;
            if (await reciclarCarpeta(dirMiembro, 'audiolibro-ya-catalogado')) {
                console.log(`  ♻️  «${m.nombre}»: mismas pistas que «${previo.titulo}» (${previo._id}), ya catalogado → Papelera.`);
                repetidos.push(m);
            }
        }
        if (repetidos.length) {
            c.miembros = c.miembros.filter((m) => !repetidos.includes(m));
            if (!c.miembros.length) {
                resultados.push({ coleccion: c.nombre, ok: false, permanente: true, motivo: 'todos sus audiolibros ya estaban catalogados (mismas pistas)' });
                continue;
            }
        }

        // Anti-duplicados MIEMBRO A MIEMBRO (mismo criterio que transmedia.js). El guardián «todo o nada»
        // anterior rechazaba la colección ENTERA si ya existía con aunque fuera 1 documento → lo que FALTABA no
        // entraba NUNCA: una colección incompleta era INCOMPLETABLE. Ahora se compara el plan con lo YA
        // catalogado y se cataloga SOLO LO QUE FALTA. Claves: audiolibros por `titulo`, PDFs/vídeos por
        // `nombre_archivo`. Si ya está TODO → permanente, sin copiar en balde (un re-drop no duplica ni malgasta).
        const prev = await db.collection('colecciones').findOne(
            { nombre: c.nombre }, { collation: { locale: 'es', strength: 1 }, projection: { _id: 1 } });
        let yaFichero = new Set(), yaAudio = new Set();
        if (prev) {
            const previos = await bib.find({ coleccion: prev._id }, { projection: { nombre_archivo: 1, titulo: 1, naturaleza: 1 } }).toArray();
            yaFichero = new Set(previos.map((d) => d.nombre_archivo).filter(Boolean));
            yaAudio = new Set(previos.filter((d) => d.naturaleza === 'audiolibro').map((d) => d.titulo).filter(Boolean));
            const falta = c.miembros.some((m) =>
                (m.audiolibro && !yaAudio.has(m.audiolibro.titulo))
                || (m.pdfs || []).some((p) => !yaFichero.has(path.basename(p.rel)))
                || (m.videos || []).some((v) => !yaFichero.has(path.basename(v.rel)))
                || (m.material || []).some((x) => !yaFichero.has(path.basename(x.rel))));
            if (!falta) {
                resultados.push({ coleccion: c.nombre, ok: false, permanente: true, motivo: `ya existe COMPLETA (${previos.length} documento/s): no se re-cataloga` });
                continue;
            }
            console.log(`  ↻ «${c.nombre}» ya existe con ${previos.length} documento/s: se COMPLETA con lo que falta.`);
        }

        // CDU / idioma de la colección: los más comunes entre sus audiolibros (o por defecto).
        const cdu = moda(c.miembros.map((m) => m.audiolibro?.cdu)) || '82';
        const idiomaCol = moda(c.miembros.map((m) => m.audiolibro?.idioma)) || 'es';
        const segs = arbolCDU(cdu).segmentos;
        let carpetaCol = path.join(DIR_CDU, ...segs, 'audiolibros', c.nombre);
        let webCol = webDe(carpetaCol);

        // 1) COPIA VERBATIM + verificación (conserva el origen si el origen aún cambiaba).
        // Al COMPLETAR (la colección ya existía) NO se limpia el destino: se fusiona sobre lo que hay, para no
        // borrar las portadas derivadas ni los ficheros de los documentos ya catalogados.
        const { integra, huella: copiado, destino } = await copiarVerificado(c.dir, carpetaCol, { limpiarDestino: !prev });
        if (!integra) { resultados.push({ coleccion: c.nombre, ok: false, motivo: 'copia no íntegra (origen aún cambiaba): se conserva el origen' }); continue; }
        if (destino && destino !== carpetaCol) { carpetaCol = destino; webCol = webDe(destino); }
        await fs.writeFile(path.join(carpetaCol, MARCA_RUTA_FIJA), `coleccion-audiolibros: ${c.nombre}\n`).catch(() => {});

        // 2) Colección.
        const { _id: colId } = await resolverCabecera(db, {
            nombre: c.nombre, tipo: 'audiolibros', cdu,
            descripcion: `Colección de audiolibros · ${c.totales.audiolibros} audiolibro(s) · ${c.totales.pdfs} PDF(s)${c.totales.videos ? ` · ${c.totales.videos} vídeo(s)` : ''}.`,
        });
        await db.collection('colecciones').updateOne({ _id: colId }, { $set: { raiz_web: webCol, ruta_fija: true } });

        const base = (extra) => limpiarUndefined({
            cdu, idioma: idiomaCol, ubicacion: { ambito: 'Sin asignar', estanteria: 'Sin asignar' },
            coleccion: colId, coleccion_nombre: c.nombre, ruta_fija: true, estado_verificacion: 'completado',
            fecha_ingreso: new Date(), fecha_creacion: new Date(), ...extra,
        });
        const cacheAutor = new Map();
        const resolverAutor = async (nombre) => {
            if (!nombre) return [];
            if (!cacheAutor.has(nombre)) { const r = await resolverPersona(db, nombre).catch(() => null); cacheAutor.set(nombre, r?._id || null); }
            const id = cacheAutor.get(nombre);
            return id ? [id] : [];
        };

        let insertados = 0;
        const manifiesto = [];
        for (const m of c.miembros) {
            // Obra PLANA: sus ficheros cuelgan directamente de la raíz de la colección (no de una subcarpeta),
            // así que su base es la de la colección; sus `rel` ya son los nombres de fichero.
            const webLibro = m.plano ? webCol : `${webCol}/${m.nombre}`;
            const absLibro = m.plano ? carpetaCol : path.join(carpetaCol, m.nombre);

            // Imágenes del LIBRO (cover + ilustraciones). La PORTADA (cover.jpg) se pone en TODOS los docs del
            // libro; las ILUSTRACIONES van al carrusel del audiolibro, o —si el libro no tiene audio (p. ej.
            // «Transformations»: solo PDFs+vídeos)— al primer PDF/vídeo, para que NO se pierdan.
            let webPortadaLibro = m.portadaRel ? `${webLibro}/${m.portadaRel}` : null;
            // Si el libro NO trae imagen suelta (cover.jpg…) pero sus mp3 SÍ llevan carátula embebida (ID3),
            // se extrae a `.portadas/`. Esto ya lo hacía el audiolibro SUELTO (audiolibro.js) y aquí faltaba:
            // dos caminos paralelos y a este le faltaba la capacidad, así que los miembros de una colección se
            // quedaban SIN portada aunque la carátula estuviera en los ficheros (caso «The Mammoth Book of Best
            // New Horror v17», 23 pistas con carátula y ficha en blanco).
            if (!webPortadaLibro && m.audiolibro?.portadaEmbebida?.buffer?.length) {
                const emb = m.audiolibro.portadaEmbebida;
                const dirP = path.join(absLibro, DIR_PORTADAS);
                const nom = `portada.${String(emb.mime || '').includes('png') ? 'png' : 'jpg'}`;
                try {
                    await fs.mkdir(dirP, { recursive: true });
                    await fs.writeFile(path.join(dirP, nom), emb.buffer);
                    webPortadaLibro = `${webLibro}/${DIR_PORTADAS}/${nom}`;
                } catch { /* si no se puede escribir, el doc queda sin portada: reparar-portadas la sacará luego */ }
            }
            const imagenesLibro = (m.imagenes || []).map((im) => ({ ruta: `${webLibro}/${im.rel}`, tipo: (m.portadaRel && im.rel === m.portadaRel) ? 'portada' : 'otra' }));
            let imagenesSinDueno = m.audiolibro ? null : (imagenesLibro.length ? imagenesLibro : null); // se colocan en el 1er PDF/vídeo

            // 3a) AUDIOLIBRO del libro (si ya estaba catalogado, se salta: no se duplica).
            if (m.audiolibro && !yaAudio.has(m.audiolibro.titulo)) {
                const a = m.audiolibro;
                const _id = new ObjectId();
                const autores = await resolverAutor(a.coral ? null : a.autor);
                const editorial = a.editorial ? await resolverEditorialRef(db, a.editorial) : null;
                const audios = a.audios.map((x, i) => ({ ruta: `${webLibro}/${x.rel}`, titulo: x.titulo, orden: i + 1, grupo: x.grupo || undefined, duracion: x.duracion || undefined }));
                await bib.insertOne(base({
                    _id, tipo_recurso: 'libro', naturaleza: 'audiolibro', titulo: a.titulo, cdu: a.cdu, idioma: a.idioma,
                    formatos: ['audio'], autores: autores.length ? autores : undefined, editorial: editorial || undefined,
                    isbn: a.isbn || undefined, 'año_edicion': a.anio || undefined, dewey: a.dewey || undefined, lcc: a.lcc || undefined,
                    sinopsis: a.sinopsis || undefined, narrador: a.narrador || undefined,
                    ruta_base: webLibro, portada: webPortadaLibro || undefined,
                    imagenes: imagenesLibro.length ? imagenesLibro : undefined, audios,
                }));
                await indexarDoc(db, _id).catch(() => {});
                insertados++;
            }

            // 3b) DOCUMENTOS del libro (pdf, epub, mobi, azw3, djvu, cbz, chm…) → documentos miembro, cada uno
            //     con SU formato. Portada = cover.jpg del libro si la hay; si no, la 1ª página rasterizada (solo
            //     sale en PDF; en los demás devuelve null sin romper nada). El PRIMER documento hereda las
            //     ilustraciones del libro si nadie más las tiene.
            for (const p of m.pdfs) {
                if (yaFichero.has(path.basename(p.rel))) continue;   // ya catalogado → no duplicar
                const _id = new ObjectId();
                const d = path.posix.dirname(p.rel);
                const rutaBase = d === '.' ? webLibro : `${webLibro}/${d}`;
                const absPdf = path.join(absLibro, ...posix(p.rel));
                const portada = webPortadaLibro || await renderizarPortadaMiembro(absPdf, carpetaCol, webCol, _id);
                await bib.insertOne(base({
                    _id, tipo_recurso: 'libro', titulo: p.titulo, formatos: [p.formato || 'pdf'],
                    ruta_base: rutaBase, nombre_archivo: path.basename(p.rel), portada: portada || undefined,
                    imagenes: imagenesSinDueno && imagenesSinDueno.length ? imagenesSinDueno : undefined,
                }));
                imagenesSinDueno = null; // ya colocadas
                await indexarDoc(db, _id).catch(() => {});
                insertados++;
            }

            // 3c) VÍDEOS del libro → documentos miembro (descargables; sin visor, pero VISIBLES → no se pierden).
            for (const v of m.videos) {
                if (yaFichero.has(path.basename(v.rel))) continue;   // ya catalogado → no duplicar
                const _id = new ObjectId();
                const d = path.posix.dirname(v.rel);
                const rutaBase = d === '.' ? webLibro : `${webLibro}/${d}`;
                await bib.insertOne(base({
                    _id, tipo_recurso: 'libro', naturaleza: 'video', titulo: v.titulo, formatos: ['video'],
                    ruta_base: rutaBase, nombre_archivo: path.basename(v.rel),
                    portada: webPortadaLibro || undefined,
                    imagenes: imagenesSinDueno && imagenesSinDueno.length ? imagenesSinDueno : undefined,
                }));
                imagenesSinDueno = null;
                await indexarDoc(db, _id).catch(() => {});
                insertados++;
            }

            // 3d) MATERIAL NOTABLE (.docx/.lit/.nrg/.iso…): documento miembro SIN visor pero VISIBLE (buscable y
            //      descargable) → cumple el invariante de no dejar nada solo en disco. Lo que NO pasa la criba
            //      (código fuente, recursos, READMEs) va al manifiesto: preservado, pero sin ensuciar el catálogo.
            for (const x of m.material || []) {
                if (yaFichero.has(path.basename(x.rel))) continue;   // ya catalogado → no duplicar
                const _id = new ObjectId();
                const d = path.posix.dirname(x.rel);
                const rutaBase = d === '.' ? webLibro : `${webLibro}/${d}`;
                await bib.insertOne(base({
                    _id, tipo_recurso: 'libro', naturaleza: 'material', titulo: x.titulo, formatos: ['material'],
                    ruta_base: rutaBase, nombre_archivo: path.basename(x.rel),
                    portada: webPortadaLibro || undefined,
                    imagenes: imagenesSinDueno && imagenesSinDueno.length ? imagenesSinDueno : undefined,
                }));
                imagenesSinDueno = null;
                await indexarDoc(db, _id).catch(() => {});
                insertados++;
            }

            for (const o of m.otros) manifiesto.push(`${m.nombre}/${o}`);
        }

        // 4) MANIFIESTO de lo NO catalogado (para que se sepa que está ahí). Se escribe SIEMPRE (aunque vacío,
        //    deja constancia de que se revisó). Va en la raíz de la colección (ruta_fija, no se poda).
        const manif = [
            `Colección: ${c.nombre}`,
            `Catalogado: ${c.totales.audiolibros} audiolibro(s), ${c.totales.pdfs} PDF(s), ${c.totales.videos} vídeo(s), ${c.totales.material || 0} material notable.`,
            '',
            manifiesto.length ? `Ficheros PRESERVADOS pero NO catalogados (${manifiesto.length}) — están aquí, en esta carpeta:` : 'No hay ficheros sin catalogar.',
            ...manifiesto.map((x) => `  · ${x}`),
        ].join('\n');
        await fs.writeFile(path.join(carpetaCol, '_contenido.txt'), manif + '\n').catch(() => {});

        // 5) Reciclar el origen SOLO si no cambió desde la copia.
        let reciclado = false;
        if (reciclarOrigen) {
            const ahora = await huella(c.dir);
            if (ahora.n === copiado.n && ahora.bytes === copiado.bytes) { await reciclarCarpeta(c.dir, 'coleccion-audiolibros').catch(() => {}); reciclado = true; }
        }
        resultados.push({ coleccion: c.nombre, ok: true, insertados, videos: c.totales.videos, sinCatalogar: manifiesto.length, web: webCol, reciclado });
    }

    const ok = resultados.some((r) => r.ok);
    const permanente = !ok && resultados.length > 0 && resultados.every((r) => r.permanente);
    return { ok, resultados, permanente };
}
