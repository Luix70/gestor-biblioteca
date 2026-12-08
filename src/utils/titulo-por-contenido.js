/**
 * TÍTULO POR CONTENIDO, confirmado por el Fichero (sin IA, sin red).
 *
 * Último recurso de la ingesta antes de mandar un documento a Cuarentena/no-identificados por «ni título ni
 * ISBN»: lee las primeras páginas con texto, arma candidatos de título con las primeras líneas cortas de la
 * portadilla y los busca en el Fichero local. Solo acepta un registro del Fichero cuando:
 *   · su título es el mismo libro que el candidato (`titulo-libro·mismoTituloLibro`), y
 *   · el APELLIDO de alguno de sus autores aparece impreso en esas primeras páginas.
 * Las dos cosas a la vez: un título genérico («Physics») casa con cien registros, pero solo uno lleva además al
 * autor que el propio libro imprime.
 *
 * Caso que lo motivó (8-dic): «09611938106, 0961193810.pdf», 419 páginas con capa de texto. El nombre solo traía
 * ISBN mal escritos (el libro imprime «ISBN 0-9611938-10-6», con un dígito de más) y el PDF no tenía título en
 * sus metadatos; la ingesta lo mandó a Cuarentena sin mirar que la página 1 dice «PHYSICAL SCIENCE CONCEPTS» y
 * la 2 sus cuatro autores. El Fichero tiene ese libro (OpenLibrary, Grant W. Mason, 1997).
 */
import { paginasIniciales } from './contenido-ficha.js';
import { buscarTextoEnFichero } from './buscador-local.js';
import { mismoTituloLibro } from './titulo-libro.js';
import { esTituloArtefacto } from './parsear-nombre.js';

/** Líneas con texto de una página, con los espacios normalizados. */
const lineasDe = (texto) => String(texto || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** Texto sin acentos y en minúsculas, para buscar un apellido dentro de las páginas. */
const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Candidatos de título: las primeras líneas CORTAS de cada página (una portadilla parte el título en varias
 * líneas: «PHYSICAL / SCIENCE / CONCEPTS»), unidas de una a cuatro seguidas. Del más largo al más corto: un título
 * completo es más específico que su primera palabra.
 */
export function candidatosDeTitulo(paginas) {
    const vistos = new Set();
    const candidatos = [];
    for (const texto of paginas.slice(0, 3)) {
        const cortas = lineasDe(texto).slice(0, 6).filter((l) => l.length <= 80 && /\p{L}{3}/u.test(l));
        for (let desde = 0; desde < cortas.length; desde++) {
            for (let n = 4; n >= 1; n--) {
                const trozo = cortas.slice(desde, desde + n);
                if (trozo.length < n) continue;
                const titulo = trozo.join(' ');
                const palabras = titulo.split(' ').filter((p) => /\p{L}{2}/u.test(p)).length;
                // Al menos dos palabras y nada de basura de maquetación («Contents», «Preface»…).
                if (palabras < 2 || titulo.length > 120 || esTituloArtefacto(titulo)) continue;
                if (/^(contents|table of contents|preface|index|indice|índice|copyright)\b/i.test(titulo)) continue;
                const k = plano(titulo);
                if (vistos.has(k)) continue;
                vistos.add(k);
                candidatos.push(titulo);
            }
        }
    }
    return candidatos.slice(0, 12);
}

/** Apellido de un autor tal como lo guarda el Fichero («Grant W. Mason» o «Mason, Grant W.»). */
function apellido(autor) {
    const a = String(autor || '').trim();
    if (!a) return '';
    if (a.includes(',')) return a.split(',')[0].trim();
    const partes = a.split(/\s+/);
    return partes[partes.length - 1];
}

/**
 * Identifica el documento por el texto de sus primeras páginas, confirmado por el Fichero.
 * @param {string} abs ruta del PDF/EPUB
 * @returns {Promise<null|{titulo, subtitulo?, autores?, editorial?, año_edicion?, idioma?, isbn?, candidato}>}
 */
export async function identificarPorContenido(abs) {
    const paginas = await paginasIniciales(abs, { paginas: 4 }).catch(() => []);
    const texto = plano(paginas.join('\n'));
    if (texto.replace(/\s/g, '').length < 40) return null;   // sin capa de texto: nada que leer

    for (const candidato of candidatosDeTitulo(paginas)) {
        const filas = await buscarTextoEnFichero(candidato, { limite: 15 }).catch(() => null);
        if (!Array.isArray(filas)) return null;   // Fichero no disponible
        for (const f of filas) {
            if (!f.titulo || !mismoTituloLibro(f.titulo, candidato)) continue;
            const autores = Array.isArray(f.autores) ? f.autores : [];
            // El autor impreso en el propio libro es la prueba: sin él, un título genérico casaría con cualquiera.
            const confirma = autores.some((a) => {
                const ap = plano(apellido(a));
                return ap.length >= 3 && new RegExp(`\\b${ap.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(texto);
            });
            if (!confirma) continue;
            // Título + autor confirman la OBRA, no la EDICIÓN: «Introduction to Operations Research» de Hillier casó
            // con la edición de 2014 (y su ISBN) siendo el PDF de 2004. Los datos de edición solo se toman cuando
            // las propias páginas los imprimen: el año, una palabra de la editorial, los dígitos del ISBN.
            const datos = { titulo: f.titulo, candidato };
            if (f.subtitulo) datos.subtitulo = f.subtitulo;
            if (autores.length) datos.autores = autores;
            if (f.idioma) datos.idioma = f.idioma;
            const digitos = texto.replace(/[^0-9x]/g, '');
            const anioImpreso = f.anio && new RegExp(`\\b${f.anio}\\b`).test(texto);
            const palabrasEditorial = plano(f.editorial).split(/[^\p{L}]+/u).filter((p) => p.length >= 5);
            const editorialImpresa = palabrasEditorial.some((p) => texto.includes(p));
            if (anioImpreso && editorialImpresa) {
                datos.año_edicion = f.anio;
                datos.editorial = f.editorial;
            }
            if (f.isbn && digitos.includes(String(f.isbn).toLowerCase())) datos.isbn = f.isbn;
            return datos;
        }
    }
    return null;
}
