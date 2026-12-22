/**
 * ¿MISMO TÍTULO DE LIBRO? Para decidir si dos documentos con el mismo ISBN son el MISMO libro (otra versión u otro
 * formato) o dos libros distintos que comparten un ISBN equivocado.
 *
 * Antes se exigía igualdad exacta, y el 30-sep salieron como «otro título» parejas que eran el mismo libro:
 *   «Colmillo Blanco (Ilustrado)» / «Colmillo Blanco» · «Un drama en Livonia (ilustrado)» / «Un drama en Livonia»
 *   «La flecha negra (Ilustrado)» / «La flecha negra» · «Tom Sawyer … - Tom Sawyer detective» / «… : … detective.»
 *   «The Elegant Universe: Superstrings, Hidden…» / «The Elegant Universe» (con y sin subtítulo)
 * Ahora se quitan los paréntesis y corchetes (ilustrado, trad., ed.…), y basta con que sean iguales, que uno sea el
 * comienzo del otro (subtítulo; el corto con 2+ palabras) o que difieran en 1-2 letras (títulos de 8+ letras).
 * «El monstruo subatómico» / «Isaac Asimov» o «El fin de la eternidad» / «The End of Eternity» siguen siendo
 * distintos (el segundo, otro idioma: se revisa a mano).
 */
import { ladoDeAutores } from './parsear-nombre.js';

const RE_DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');
const RE_PARENTESIS = new RegExp('\\([^()]*\\)|\\[[^\\]]*\\]', 'g');

/** Título reducido a letras y números, sin acentos ni lo que va entre paréntesis o corchetes. */
export function tituloComparable(titulo) {
    return String(titulo || '')
        .replace(RE_PARENTESIS, ' ')
        .toLowerCase()
        .normalize('NFD')
        .replace(RE_DIACRITICOS, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/** Distancia de edición (Levenshtein); devuelve 3 en cuanto se sabe que pasa de 2 (no hace falta más). */
function distanciaEdicion(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 3;
    let previa = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const fila = [i];
        for (let j = 1; j <= b.length; j++) {
            const sustituir = previa[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
            fila[j] = Math.min(previa[j] + 1, fila[j - 1] + 1, sustituir);
        }
        previa = fila;
    }
    return previa[b.length];
}

/** Los números del título (arábigos y romanos sueltos), en orden, como texto comparable. */
const RE_ROMANO = /^(?=[ivxlcdm]+$)m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/;
function numerosDe(comparable) {
    return comparable.split(' ').filter((t) => /^\d+$/.test(t) || RE_ROMANO.test(t)).join(' ');
}

/**
 * Errata de OCR en un número: «II3» por «113», «l0» por «10». Solo en palabras que MEZCLAN cifras con I/l (una
 * palabra solo de letras —«II», «Ill»— no se toca: es un romano o una palabra).
 */
const corregirNumerosOcr = (texto) => String(texto || '').replace(/\b(?=[Il|\d]*\d)[Il|\d]{2,}\b/g, (p) => p.replace(/[Il|]/g, '1'));

/**
 * Las PARTES de un título separadas por «:» o «,» con cuerpo («Microcosmos: cuatro mil millones de años…»,
 * «Constantinopla, El imperio olvidado», «Historia universal Asimov: El Imperio Romano»).
 */
const partesDelTitulo = (titulo) => String(titulo || '').replace(RE_PARENTESIS, ' ').split(/\s*[:,]\s+|\s+[-–—]\s+/)
    .map(tituloComparable).filter((p) => p.length >= 4);

export function mismoTituloLibro(a, b) {
    a = corregirNumerosOcr(a);
    b = corregirNumerosOcr(b);
    const A = tituloComparable(a);
    const B = tituloComparable(b);
    if (!A || !B) return false;
    if (A === B) return true;

    // Uno es entero una PARTE del otro (título y subtítulo separados por «:» o «,»): «Microcosmos» y «Microcosmos:
    // cuatro mil millones de años…»; «El Imperio Romano» y «Historia universal Asimov: El Imperio Romano». Medido en
    // el log del 1-oct: salían como «otro título» y el libro se quedaba sin su ISBN. Una palabra suelta vale solo si
    // tiene cuerpo (6+ letras) y los números coinciden: «Dune» / «Casa Capitular Dune» no tiene separador.
    const [cortoA, largoA] = A.length <= B.length ? [a, b] : [b, a];
    const corto0 = tituloComparable(cortoA);
    if (numerosDe(A) === numerosDe(B) && partesDelTitulo(largoA).slice(0, 2).concat(partesDelTitulo(largoA).slice(-1)).includes(corto0)
        && (corto0.split(' ').length >= 2 || corto0.length >= 6)) return true;

    // Los NÚMEROS deben coincidir: «El señor de los anillos 2» empieza por «El señor de los anillos», y «Tomo 1» /
    // «Tomo 2» se diferencian en una letra, pero son tomos distintos (el caso que motivó esta comprobación).
    // Precio: «El expediente 113» / «II3» queda como distinto → se revisa a mano (mejor que fusionar dos tomos).
    if (numerosDe(A) !== numerosDe(B)) return false;

    // Uno es el comienzo del otro: el mismo título con y sin subtítulo.
    const [corto, largo] = A.length <= B.length ? [A, B] : [B, A];
    if (corto.split(' ').length >= 2 && largo.startsWith(corto + ' ')) return true;

    // Una errata (OCR, tilde perdida, «113» / «II3»): solo en títulos con cuerpo, o «Ella» = «Eva».
    return corto.length >= 8 && distanciaEdicion(A, B) <= 2;
}

/**
 * Comparación MÁS HOLGADA, para títulos que aún arrastran restos del nombre del fichero: «Homer - Odyssey (Barnes &
 * Noble, 2003)» / «Odyssey (Barnes & Noble Classics Series)», «A Neolithic Ceremonial Complex…» / «Neolithic
 * Ceremonial Complex…», «STORK, P. (2008), Index of Verb Forms in Thucydides» / «Index of Verb Forms in Thucydides».
 * Mismo libro si los números coinciden y casi todas las palabras con cuerpo del título más corto están en el otro.
 * Sirve para decidir si dos documentos con el mismo ISBN son sospechosos (dos títulos) o no (dos copias); NO para
 * dar por bueno un ISBN.
 */
export function mismoLibroHolgado(a, b) {
    if (mismoTituloLibro(a, b)) return true;
    const A = tituloComparable(a);
    const B = tituloComparable(b);
    if (!A || !B || numerosDe(A) !== numerosDe(B)) return false;
    const palabras = (texto) => new Set(texto.split(' ').filter((w) => w.length > 3));
    const [corto, largo] = palabras(A).size <= palabras(B).size ? [palabras(A), palabras(B)] : [palabras(B), palabras(A)];
    if (corto.size < 2) return false;
    const comunes = [...corto].filter((w) => largo.has(w)).length;
    return comunes / corto.size >= 0.8;
}

/**
 * ¿El resultado de una BÚSQUEDA POR TÍTULO (sin ISBN) es este libro? Mucho más estricto que `mismoTituloLibro`,
 * porque aquí no hay ningún identificador que lo respalde: si se acepta, el libro se queda con el ISBN, la sinopsis,
 * la CDU y la portada de OTRO.
 *
 * Incidente (medido 14-nov): «The Cambridge Companion - Hobbes On Rhetoric.pdf» se leyó como título «The Cambridge
 * Companion»; OpenLibrary devolvió «Cambridge Companion to the Violin» (lo CONTIENE), se aceptó, y el capítulo sobre
 * Hobbes quedó catalogado como un libro sobre el violín (CDU 787.2), igual que otros dos de la misma colección.
 * «Uno es el comienzo del otro» vale para comparar dos ficheros con el mismo ISBN, no para dar por bueno un ISBN.
 *
 * Se acepta solo si:
 *   · son el mismo título (sin artículos iniciales, acentos ni paréntesis), con o sin el subtítulo del resultado;
 *   · el título PRINCIPAL del resultado (lo que va antes de «:», « - », «;» o «.») es el nuestro: añade un subtítulo
 *     de verdad, tras un separador, no palabras pegadas («… to the Violin»);
 *   · una de las PARTES de nuestro título (el fichero suele traer «Autor - Título», «Serie - Título») es el título
 *     del resultado, con cuerpo (2+ palabras o 6+ letras);
 *   · o difieren en una errata (1-2 letras, títulos de 8+ letras).
 * Los números tienen que coincidir (tomos).
 */
const RE_ARTICULO_INICIAL = /^(the|a|an|el|la|los|las|lo|le|les|l|der|die|das|il|gli|un|una|une)\s+/;
const RE_SEPARADOR_TITULO = /\s*(?::|;|\.\s|\s[-–—]\s)\s*/;
export function tituloCasaBusqueda(nuestro, suyo, subtituloSuyo = '') {
    const comp = (t) => tituloComparable(corregirNumerosOcr(t)).replace(RE_ARTICULO_INICIAL, '');
    const A = comp(nuestro);
    const T = comp(suyo);
    if (!A || !T) return false;
    if (numerosDe(A) !== numerosDe(comp([suyo, subtituloSuyo].filter(Boolean).join(' '))) && numerosDe(A) !== numerosDe(T)) return false;

    const conCuerpo = (t) => t.split(' ').length >= 2 || t.length >= 6;
    const casi = (x, y) => x === y || (Math.min(x.length, y.length) >= 8 && distanciaEdicion(x, y) <= 2);

    // Mismo título, con o sin el subtítulo del resultado.
    if (casi(A, T) || (subtituloSuyo && casi(A, comp(`${suyo} ${subtituloSuyo}`)))) return true;

    // El título principal del resultado (antes de su separador) es el nuestro.
    const principalSuyo = comp(String(suyo).split(RE_SEPARADOR_TITULO)[0]);
    if (principalSuyo && conCuerpo(principalSuyo) && casi(A, principalSuyo)) return true;

    // Una parte de nuestro título (separada por «:», « - », «;», «.») es el título del resultado.
    const partes = String(nuestro).replace(RE_PARENTESIS, ' ').split(RE_SEPARADOR_TITULO).map(comp).filter(Boolean);
    if (partes.length > 1 && partes.some((p) => conCuerpo(p) && (casi(p, T) || casi(p, principalSuyo)))) return true;
    return false;
}

// «xvii» → «17» (romanos bien escritos hasta 89); cualquier otra palabra se deja como está.
const ROMANOS = { i: 1, v: 5, x: 10, l: 50 };
const RE_ROMANO_CORTO = /^l?x{0,3}(?:ix|iv|v?i{0,3})$/;
function romanoAArabigo(w) {
    if (!w || !RE_ROMANO_CORTO.test(w)) return w;
    let n = 0;
    for (let k = 0; k < w.length; k++) {
        const v = ROMANOS[w[k]];
        const siguiente = ROMANOS[w[k + 1]] || 0;
        n += v < siguiente ? -v : v;
    }
    return n > 0 ? String(n) : w;
}

// Palabras que no distinguen un título de otro (artículos, preposiciones, conjunciones; es/en/fr/de/it).
const PALABRAS_VACIAS = new Set(('el la los las un una unos unas de del al y e o u en con por para sin sobre '
    + 'the a an of and or in on to for with from by at '
    + 'le les des du et au aux une dans pour '
    + 'der die das den dem des und ein eine von zu mit '
    + 'il lo gli dei delle della degli per').split(' '));

/**
 * PALABRAS QUE UN TÍTULO NUEVO AÑADE a las que ya decían el título actual y el nombre del fichero. Para decidir si
 * se puede CAMBIAR el título de un libro por el de la autoridad de su ISBN: si la autoridad trae una palabra que no
 * sale en ningún sitio («El cine ESPAÑOL contado con sencillez» para el fichero «El Cine contado con sencillez»,
 * «…: INVIERNO» para «…: Primavera»), no es una corrección del título: es OTRO libro de la serie, y el ISBN del
 * documento es probablemente el de ese otro. Cuentan los números y los romanos (Vol. 2 ≠ Vol. 3, XVII ≠ XX); no
 * cuenta lo que va entre paréntesis (la serie: «(Las crónicas de Dune 4)»).
 */
export function palabrasAnadidas(nuevo, ...referencias) {
    // Romanos y arábigos son lo mismo («Volume I» = «Volume 1»).
    const palabrasDe = (t) => tituloComparable(t).split(' ').filter(Boolean).map(romanoAArabigo);
    const conocidas = new Set(referencias.flatMap(palabrasDe));
    return [...new Set(palabrasDe(nuevo))]
        .filter((w) => w && !PALABRAS_VACIAS.has(w) && !conocidas.has(w))
        .filter((w) => w.length >= 3 || /^\d+$/.test(w) || /^[ivxlc]+$/.test(w));
}

/**
 * ¿Son CLARAMENTE dos libros distintos? Más estricto que «no es el mismo título»: no comparten NI UNA palabra con
 * cuerpo (4+ letras), contando también lo que va entre paréntesis. Sirve para decidir que un ISBN es de OTRO libro
 * («La conjura de los necios» / «Las cartas de Groucho»; «Kalka River 1223» / «Appleby and the Ospreys»), sin
 * tomar por ajeno el mismo libro con el título abreviado o con subtítulo («Amarte» / «Amarte. Pensar el amor…»,
 * «Fedro» / «El banquete: Fedro», «La guerra zulú» / «Hija de la tempestad (La guerra zulú II)»).
 * Medido el 14-oct: con «no es el mismo título», 279 libros con CDU de la BNE parecían tener un ISBN ajeno; casi
 * todos eran el mismo libro.
 */
export function tituloClaramenteDistinto(a, b) {
    // Por RAÍZ (5 primeras letras): «Poesía completa» y «Poesías completas» no son dos libros (seco del 14-oct).
    const palabras = (t) => new Set(String(t || '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '')
        .split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^\d+$/.test(w)).map((w) => w.slice(0, 5)));
    const A = palabras(a);
    const B = palabras(b);
    if (!A.size || !B.size) return false;   // sin palabras con cuerpo no se puede afirmar nada
    for (const w of A) if (B.has(w)) return false;
    return true;
}

// Sin artículo inicial (RE_ARTICULO_INICIAL, arriba): un nombre de fichero suele omitirlo o mandarlo al final
// («Believing_Primate», «Temptation to Exist, The»).
const sinArticulo = (comparable) => comparable.replace(RE_ARTICULO_INICIAL, '');
const conCuerpo = (c) => c.split(' ').length >= 2 || c.replace(/ /g, '').length >= 8;
const nombreComparable = (nombreFichero) =>
    ` ${tituloComparable(String(nombreFichero || '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_.]+/g, ' '))} `;
/** Parte principal del título (antes de «:» o « - »), comparable y sin artículo inicial. */
const principalDe = (titulo) => sinArticulo(tituloComparable(String(titulo || '').split(/\s*:\s+|\s+[-–—]\s+/)[0]));

/**
 * ¿Está el título en el NOMBRE del fichero? Su parte principal (antes de «:» o « - »), sin artículo inicial y con
 * cuerpo suficiente para no ser casualidad (2+ palabras u 8+ letras). Con `partes`, vale cualquiera de sus partes
 * («Química Analítica — Vol. 21: D. Harvey» está en «D. Harvey - Modern Analytical Chemistry.pdf»).
 */
export function tituloEnNombreFichero(titulo, nombreFichero, { partes = false } = {}) {
    const nombre = nombreComparable(nombreFichero);
    if (!nombre.trim()) return false;
    const trozos = [principalDe(titulo)];
    if (partes) {
        for (const t of String(titulo || '').split(/\s*[:;,]\s+|\s+[-–—]\s+/)) trozos.push(sinArticulo(tituloComparable(t)));
    }
    return trozos.some((c) => c && conCuerpo(c) && nombre.includes(` ${c} `));
}

/** Clave de un nombre de persona sin importar el orden («Chadwick, Henry» = «Henry Chadwick»). */
const clavePersona = (nombre) => tituloComparable(String(nombre || '').replace(/[,.]/g, ' ')).split(' ').filter(Boolean).sort().join(' ');

/**
 * ¿El título es en realidad el AUTOR? Igual (sin importar el orden de nombre y apellidos) a uno de `autores` (los
 * de la autoridad son fiables), o a lo de antes del primer « - » del nombre del fichero CUANDO eso es el autor según
 * la misma regla con que se lee el nombre (`parsear-nombre·ladoDeAutores`): en «¿Por qué es divertido el sexo? - Jared
 * Diamond.epub» lo de delante es el título, y que coincida no dice nada.
 * Caso 22-dic: la ingesta leía «Autor - Título» como «Título - Autor» (2.336 fichas en un mes).
 */
export function tituloEsElAutor(titulo, { nombreFichero = '', autores = [] } = {}) {
    const t = clavePersona(titulo);
    if (!t || !t.includes(' ')) return false;            // un nombre de persona tiene 2+ palabras
    if (autores.some((a) => clavePersona(a) === t)) return true;
    const nombre = String(nombreFichero || '').replace(/\.[a-z0-9]{1,5}$/i, '');
    const i = nombre.indexOf(' - ');
    if (i <= 0 || clavePersona(nombre.slice(0, i)) !== t) return false;
    return ladoDeAutores(nombre.slice(0, i), nombre.slice(i + 3)) === 'primero';
}

/**
 * ¿Desmienten el título de la ficha la autoridad POR SU ISBN y el nombre del fichero a la vez? Dos fuentes
 * independientes contra una: el título viene de los metadatos del fichero y es un resto de plantilla o de otro
 * documento («Pagetit» en «Neuroscience of Psychoactive Substance Use and Dependence (WHO, 2004) WW.pdf», 10-dic).
 * Regla única para la ingesta (motor-enriquecimiento), el cotejo (reidentificar-doc) y el detector
 * (scripts/detectar-titulos-desmentidos.js). Prudente:
 *   - el de la autoridad está en el nombre y el actual no (ni ninguna de sus partes);
 *   - no es el mismo libro (`mismoTituloLibro`) ni uno contiene al otro (el actual más completo: «Metaphysics
 *     Books Z and H» frente a «Metaphysics»; o parte del de la autoridad).
 */
export function tituloDesmentidoPorNombre(actual, autoridad, nombreFichero, { autores = [] } = {}) {
    if (!actual || !autoridad || !nombreFichero) return false;
    if (mismoTituloLibro(actual, autoridad)) return false;
    // El título actual es el AUTOR («Henry Chadwick - East and West…pdf» leído al revés): está en el nombre, pero como
    // autor. Basta con que el de la autoridad esté también en el nombre (y no sea, a su vez, el autor).
    if (tituloEsElAutor(actual, { nombreFichero, autores })) {
        return tituloEnNombreFichero(autoridad, nombreFichero) && !tituloEsElAutor(autoridad, { nombreFichero, autores });
    }
    const principal = principalDe(autoridad);
    if (!principal) return false;
    // Uno contiene al otro (sin espacios: «Le Morte Darthur» / «Le morte d'Arthur»): es el mismo libro dicho de otra
    // manera — el actual más completo («Metaphysics Books Z and H» / «Metaphysics») o parte del de la autoridad
    // («Una pista que despista» / «Mortadelo y Filemón: Una pista que despista»).
    const pegado = (t) => t.replace(/ /g, '');
    // El de la autoridad CON lo que lleva entre paréntesis o corchetes («Mortadelo y Filemón: [Una pista que despista]»).
    const pegadoEntero = (t) => String(t || '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '').replace(/[^a-z0-9]+/g, '');
    const actualPegado = pegado(sinArticulo(tituloComparable(actual)));
    if (!actualPegado || actualPegado.includes(pegado(principal))
        || pegadoEntero(autoridad).includes(actualPegado)) return false;
    return tituloEnNombreFichero(autoridad, nombreFichero) && !tituloEnNombreFichero(actual, nombreFichero, { partes: true });
}
