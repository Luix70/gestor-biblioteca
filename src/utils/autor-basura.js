/**
 * AUTORES QUE NO SON EL AUTOR DEL LIBRO (23-dic).
 *
 * Medido en la biblioteca: ~970 libros con un «autor» que es la cuenta del ordenador o del que escaneó el PDF
 * («Administrator», «test», «QuangNguyen», «cmolinab», «Bruno» en Rayuela) y ~100 cuyo nombre de fichero dice sin
 * duda quién es el autor («Eliot, George - Middlemarch.pdf», «Chesterton, G. K. - El acusado [72792] (r1.0).epub») y
 * la ficha tiene a otra persona: el «Author» del PDF (Rene Contreras, que lo escaneó) o los autores de una autoridad
 * consultada por un ISBN que es de OTRO libro (Steve Cavanagh, Ray Bradbury…).
 *
 * Tres piezas, una sola fuente para la ingesta y para la reparación:
 *   · `parsear-nombre·esAutorArtefacto` — cuentas y plantillas («Administrator», «Apellidos, Nombres»), texto mal
 *     descodificado («4<8=8AB@0B>@»). Vale para cualquier origen: lo usan todas las puertas de autores.
 *   · `pareceUsuario` — la FORMA de un nombre de usuario (todo minúsculas «cmolinab», pegado en camello
 *     «QuangNguyen», letras y cifras «user123»). Solo para METADATOS (Author del PDF, dc:creator del EPUB): un nombre
 *     de fichero en minúsculas («tolkien - the hobbit.epub») sí trae al autor.
 *   · `autoresDesmentidos` — los autores del NOMBRE del fichero cuando son inequívocos
 *     (`parsear-nombre·autoresSegurosDelNombre`) y ninguno de los que se quieren poner es esa persona.
 *
 * Gemelos: `lector-pdf` y `lector-epub` (metadatos del fichero), `huecos-autoridad·autoresConAncla` (opción
 * `protegidos`: una autoridad no sustituye a los autores que el nombre del fichero confirma) y
 * `scripts/reparar-autores-basura.js` (lo ya catalogado; motor: `decidirArregloAutores`).
 */
import { esAutorArtefacto, esAutorCuenta, autoresSegurosDelNombre } from './parsear-nombre.js';

const sinAcentos = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const palabras = (s) => sinAcentos(s).split(/[^a-z]+/).filter((w) => w.length >= 3);

// Prefijos de apellido que llevan una mayúscula dentro y no son un usuario pegado: MacDonald, VanDyke, FitzGerald…
const RE_PREFIJO_APELLIDO = /^(?:mac|mc|van|von|fitz|des|del|della|dela|ter|ten)/i;

/**
 * ¿Tiene FORMA de nombre de usuario? Una sola «palabra» (sin espacios) y: todo en minúsculas («cmolinab», «dagleyk»),
 * letras con cifras («user123», «jsmith2»), o dos palabras pegadas en camello («QuangNguyen», «CerealRipper»,
 * «someAuthor», «WinuE»). Un nombre propio de una palabra con mayúscula inicial («Bruno», «Plutarch», «Hergé») NO:
 * por la forma no se distingue de un autor clásico.
 */
// Editoriales y marcas que firman como autor y se escriben pegadas (no son un usuario): guías de estudio, manuales.
const MARCAS_PEGADAS = new Set(['sparknotes', 'cliffsnotes', 'marangraphics', 'openstax', 'howexpert', 'barcharts',
    'quickstudy', 'learningexpress', 'prepscholar', 'bookrags', 'gradesaver', 'shmoop', 'lonelyplanet', 'wikibooks',
    'techrepublic', 'oreilly', 'packtpub', 'apress', 'sitepoint', 'smashingmagazine', 'idealibros']);

export function pareceUsuario(nombre) {
    const t = String(nombre || '').trim();
    if (!t || /\s/.test(t) || t.length < 3) return false;
    if (MARCAS_PEGADAS.has(t.toLowerCase().replace(/[^a-z]/g, ''))) return false;
    if (/^[\p{Ll}\d._-]+$/u.test(t) && /\p{Ll}/u.test(t)) return true;                // todo minúsculas
    if (/\p{L}/u.test(t) && /\d/.test(t)) return true;                                 // letras y cifras
    if (/^\p{Ll}+\p{Lu}/u.test(t)) return true;                                        // «someAuthor»
    const camello = t.match(/^\p{Lu}(\p{Ll}{2,})\p{Lu}/u);                            // «QuangNguyen», «WinuE»
    if (camello && !RE_PREFIJO_APELLIDO.test(t)) return true;
    return false;
}

/** Autor que no vale venga de donde venga (cuenta, plantilla, texto roto, crédito de composición…). */
export const esAutorBasura = (nombre) => esAutorArtefacto(nombre);

/**
 * Lo que la REPARACIÓN quita sin más: cuentas, plantillas y texto roto (`esAutorCuenta`). No el resto de reglas de
 * `esAutorArtefacto` (frases de 7+ palabras, créditos…): medido, ahí caen autores corporativos legítimos («International
 * Symposium on…», «National Research Council (U.S.)…») y listas mal unidas con personas reales dentro.
 */
const esCuentaOBasura = (nombre) => esAutorCuenta(nombre);

/** Autor de METADATOS que no vale: lo anterior o con forma de nombre de usuario. */
export const esAutorDeMetadatosBasura = (nombre) => esAutorArtefacto(nombre) || pareceUsuario(nombre);

/**
 * ¿Es la misma persona, con tolerancia de idioma? «Herodotus» = «Herodoto de Halicarnaso», «Plutarch» = «Plutarco»,
 * «Fyodor Dostoevsky» = «Dostoyevski, Fiodor», «Anton Chekhov» = «Chéjov, Antón»: basta una palabra igual (de 4+
 * letras) o con 5+ letras iniciales comunes. Laxa a propósito: aquí un falso «es la misma» solo deja las cosas
 * como estaban.
 */
export function mismaPersonaLaxa(a, b) {
    // Iguales letra a letra sin importar el orden ni la puntuación («Yu, Li» = «Li Yu», «N.M. Kay» = «N. M. Kay»).
    const clave = (s) => sinAcentos(s).split(/[^a-z]+/).filter(Boolean).sort().join('');
    if (clave(a) && clave(a) === clave(b)) return true;
    const A = palabras(a), B = palabras(b);
    for (const x of A) {
        for (const y of B) {
            if (x === y) return true;                                           // «Tzu», «Paz», «Rao»
            const [corta, larga] = x.length <= y.length ? [x, y] : [y, x];
            if (corta.length >= 4 && larga.startsWith(corta)) return true;     // «Ovid» = «Ovidio»
            let i = 0;
            while (i < x.length && i < y.length && x[i] === y[i]) i++;
            if (i >= 5) return true;                                            // «Plutarch» = «Plutarco»
            if (corta.length >= 6 && distanciaUno(x, y)) return true;          // «Prichard» = «Pichard»
        }
    }
    return false;
}

/** ¿Difieren en una sola letra (quitada, puesta o cambiada)? */
function distanciaUno(x, y) {
    if (Math.abs(x.length - y.length) > 1) return false;
    let i = 0, j = 0, dif = 0;
    while (i < x.length && j < y.length) {
        if (x[i] === y[j]) { i++; j++; continue; }
        if (++dif > 1) return false;
        if (x.length > y.length) i++;
        else if (y.length > x.length) j++;
        else { i++; j++; }
    }
    return dif + (x.length - i) + (y.length - j) <= 1;
}

/**
 * ¿Desmiente el nombre del fichero a estos autores? Devuelve los autores INEQUÍVOCOS del nombre si ninguno de
 * `nombres` es una de esas personas; si no (coinciden, o el nombre no dice nada seguro), null.
 */
export function autoresDesmentidos(nombres = [], nombreArchivo) {
    const seguros = autoresSegurosDelNombre(nombreArchivo);
    if (!seguros.length || !nombres.length) return null;
    const alguno = nombres.some((n) => seguros.some((s) => mismaPersonaLaxa(n, s)));
    return alguno ? null : seguros;
}

/**
 * Autores de METADATOS de un fichero (Author del PDF, dc:creator del EPUB) depurados al leerlo: fuera las cuentas y
 * usuarios, y si el nombre del fichero dice sin duda que el autor es otro, mandan los del nombre.
 * @returns { autores, descartados }
 */
export function depurarAutoresDeMetadatos(autores = [], nombreArchivo) {
    const validos = autores.filter((a) => a && !esAutorDeMetadatosBasura(a));
    const descartados = autores.filter((a) => a && esAutorDeMetadatosBasura(a));
    const delNombre = autoresDesmentidos(validos, nombreArchivo);
    if (delNombre) return { autores: delNombre, descartados: [...descartados, ...validos] };
    return { autores: validos, descartados };
}

/** ¿Aparece alguna palabra del autor en el nombre del fichero? (entonces vino de ahí y no es un usuario del PDF). */
function autorEnNombreFichero(nombre, nombreArchivo) {
    const n = new Set(palabras(nombreArchivo));
    return palabras(nombre).some((w) => n.has(w));
}

/**
 * ¿Es el «autor» un trozo del TÍTULO? («Relational Databases», «Can conscious experience affect brain activity»:
 * la lectura al revés del nombre lo metió como autor.) Está entero en el nombre del fichero y tiene 2+ palabras.
 */
function autorEsTrozoDelNombre(nombre, nombreArchivo) {
    const comp = (s) => ` ${sinAcentos(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;
    const a = comp(nombre).trim();
    return a.includes(' ') && comp(nombreArchivo).includes(` ${a} `)
        && !autoresSegurosDelNombre(nombreArchivo).some((s) => mismaPersonaLaxa(s, nombre));
}

/**
 * ¿Respalda el nombre del fichero a un autor guardado? Una de sus palabras (4+ letras) está en el nombre y no es un
 * trozo del título: «Homer» en «W. B. Stanford - The Odyssey of Homer», «Thucydides» en «K. J. Dover - Thucydides Book
 * VII» (comentarios de un clásico: OpenLibrary pone al clásico de autor). Ese no se quita.
 */
function autorRespaldadoPorNombre(nombre, nombreArchivo) {
    if (autorEsTrozoDelNombre(nombre, nombreArchivo)) return false;
    const n = new Set(palabras(nombreArchivo));
    return palabras(nombre).some((w) => w.length >= 4 && n.has(w));
}

/**
 * Qué cambiar en los autores de una ficha ya catalogada. Puro (la autoridad la pasa quien llama).
 * @param doc        { nombre_archivo, isbn, titulo }
 * @param nombres    nombres de sus autores actuales
 * @param autoridad  registro del Fichero por su ISBN ({ titulo, autores }) o null
 * @returns null | { autores: string[] (vacío = quitar), quitados, tipo: 'nombre'|'hueco'|'basura', motivo,
 *                   isbnSospechoso }
 */
export function decidirArregloAutores(doc, nombres = [], autoridad = null, { mismoTitulo = null } = {}) {
    const nombre = doc?.nombre_archivo;
    if (!nombre) return null;
    const seguros = autoresSegurosDelNombre(nombre);
    const autoresAutoridad = (autoridad?.autores || []).map(String);

    // 1) Sin autores y el nombre dice con seguridad quién es.
    if (!nombres.length) {
        return seguros.length ? { autores: seguros, quitados: [], tipo: 'hueco', motivo: 'sin autores; los del nombre del fichero', isbnSospechoso: false } : null;
    }

    // 2) El nombre del fichero dice sin duda que el autor es otro: mandan los del nombre. Si la autoridad por el ISBN
    //    de la ficha trae a esos autores equivocados, el ISBN es de otro libro.
    const delNombre = autoresDesmentidos(nombres, nombre);
    if (delNombre && !nombres.some((n) => autorRespaldadoPorNombre(n, nombre))) {
        const isbnSospechoso = !!doc.isbn && autoresAutoridad.some((a) => nombres.some((n) => mismaPersonaLaxa(a, n)))
            && !autoresAutoridad.some((a) => delNombre.some((s) => mismaPersonaLaxa(a, s)));
        return { autores: delNombre, quitados: nombres, tipo: 'nombre', isbnSospechoso,
            motivo: `el nombre del fichero dice «${delNombre.join('; ')}», no «${nombres.join('; ')}»` };
    }

    // 3) Autores basura: cuentas/plantillas siempre; forma de usuario solo si no salió del nombre del fichero.
    const basura = nombres.filter((n) => esCuentaOBasura(n) || (pareceUsuario(n) && !autorEnNombreFichero(n, nombre)));
    if (!basura.length) return null;
    const resto = nombres.filter((n) => !basura.includes(n));
    let autores = resto;
    let de = 'los demás de la ficha';
    // Sin ninguno bueno: los de la autoridad por su ISBN, si es este libro (mismo título).
    if (!autores.length && autoresAutoridad.length && (mismoTitulo ? mismoTitulo(doc.titulo, autoridad?.titulo) : false)) {
        autores = autoresAutoridad.filter((a) => !esAutorBasura(a));
        de = 'los del Fichero por su ISBN';
    }
    if (!autores.length) de = 'se quita (no hay otro fiable)';
    return { autores, quitados: basura, tipo: 'basura', isbnSospechoso: false,
        motivo: `autor basura «${basura.join('; ')}» → ${de}` };
}
