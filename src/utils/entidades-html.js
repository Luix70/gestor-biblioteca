/**
 * Entidades HTML y etiquetas sueltas en los TEXTOS de una ficha («Broca&#x2019;s Brain», «Science &amp;
 * Conservation», «A Reading of Hegel's &lt;em&gt;Phenomenology&lt;/em&gt;», «… five key media: &break;&break;
 * Watercolor&break; Oils…»). Medido el 28-dic: ~990 fichas (55 títulos, 35 subtítulos, 868 sinopsis, 20 listas de
 * materias, 6 nombres de colección) más 7 colecciones/editoriales/obras.
 *
 * DE DÓNDE VIENEN: las descripciones de Google Books y OpenLibrary, el <dc:description> de los EPUB (Calibre lo
 * guarda como HTML escapado), los metadatos de algunos MOBI y las filas del Fichero. Cada lector tenía su propia
 * mini-lista de reemplazos (&amp;, &lt;, &nbsp;…) y se le escapaban las numéricas (&#8212;, &#x2019;) y las
 * que Windows-1252 cuela como &#147;/&#x93; (comillas tipográficas).
 *
 * Fuente ÚNICA de la limpieza. La usan:
 *   · `motor-catalogo·sanearValoresDeTexto` — la puerta de TODA alta o fusión en la ingesta;
 *   · `huecos-autoridad·huecosEscalares` — el relleno de huecos de una ficha ya catalogada;
 *   · los lectores y buscadores que traen texto con HTML (EPUB/OPF, Google Books, sinopsis por ISBN);
 *   · los nombres de personas, editoriales y colecciones antes de resolverlos;
 *   · `scripts/decodificar-entidades.js` — lo que ya estaba en la base.
 * Desde el 29-dic deshace también el MOJIBAKE (`utils/mojibake.js`: «GaldÃ³s» → «Galdós») por las mismas puertas.
 */
import { repararMojibake } from './mojibake.js';

// Entidades con nombre que aparecen de verdad en textos bibliográficos (Latin-1, tipografía, griego). Una
// entidad desconocida se deja TAL CUAL: mejor un «&foo;» visible que inventar un carácter.
const NOMBRADAS = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwnj: '', zwj: '', lrm: '', rlm: '',
    ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·', prime: '′', Prime: '″',
    lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»',
    lsaquo: '‹', rsaquo: '›', dagger: '†', Dagger: '‡', permil: '‰', trade: '™', reg: '®', copy: '©',
    euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', deg: '°', plusmn: '±', times: '×',
    divide: '÷', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ',
    iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', acute: '´', uml: '¨', cedil: '¸', macr: '¯', not: '¬',
    brvbar: '¦', curren: '¤', circ: 'ˆ', tilde: '˜', fnof: 'ƒ', oelig: 'œ', OElig: 'Œ', scaron: 'š',
    Scaron: 'Š', Yuml: 'Ÿ', szlig: 'ß', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔',
    // «&break;» no es HTML: lo deja Google Books en las sinopsis donde había un salto de línea.
    break: '\n',
};

// Letras acentuadas de Latin-1 con nombre: la vocal/consonante + el diacrítico (&eacute; → é, &Ntilde; → Ñ).
const DIACRITICOS = { acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303', uml: '\u0308', ring: '\u030A', cedil: '\u0327' };
const RE_LETRA_CON_DIACRITICO = /^([a-zA-Z])(acute|grave|circ|tilde|uml|ring|cedil)$/;
const LETRAS_ESPECIALES = { aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', eth: 'ð', ETH: 'Ð', thorn: 'þ', THORN: 'Þ' };

// Griego: &alpha; … &omega; y sus mayúsculas (títulos de matemáticas y física).
const GRIEGO = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu',
    'nu', 'xi', 'omicron', 'pi', 'rho', null, 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega'];

function entidadConNombre(nombre) {
    if (Object.prototype.hasOwnProperty.call(NOMBRADAS, nombre)) return NOMBRADAS[nombre];
    if (LETRAS_ESPECIALES[nombre]) return LETRAS_ESPECIALES[nombre];
    const m = nombre.match(RE_LETRA_CON_DIACRITICO);
    if (m) return (m[1] + DIACRITICOS[m[2]]).normalize('NFC');
    const iMinuscula = GRIEGO.indexOf(nombre);
    if (iMinuscula >= 0) return String.fromCodePoint(0x3B1 + iMinuscula);
    const iMayuscula = GRIEGO.indexOf(nombre.charAt(0).toLowerCase() + nombre.slice(1));
    if (iMayuscula >= 0 && /^[A-Z]/.test(nombre)) return String.fromCodePoint(0x391 + iMayuscula);
    if (nombre === 'sigmaf') return 'ς';
    // Las entidades de HTML distinguen mayúsculas, pero algunos conversores escriben «&AMP;» o «&NBSP;».
    const minus = nombre.toLowerCase();
    if (minus !== nombre && Object.prototype.hasOwnProperty.call(NOMBRADAS, minus)) return NOMBRADAS[minus];
    return null;
}

// Windows-1252: un «&#147;» o «&#x93;» es la comilla “ que el conversor tomó por su byte (en Unicode, 128-159
// son caracteres de control que nadie escribe a propósito).
const CP1252 = {
    128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡', 136: 'ˆ', 137: '‰', 138: 'Š', 139: '‹',
    140: 'Œ', 142: 'Ž', 145: '‘', 146: '’', 147: '“', 148: '”', 149: '•', 150: '–', 151: '—', 152: '˜', 153: '™',
    154: 'š', 155: '›', 156: 'œ', 158: 'ž', 159: 'Ÿ',
};

function caracterDeCodigo(codigo) {
    if (!Number.isFinite(codigo) || codigo < 0 || codigo > 0x10FFFF) return null;
    if (codigo >= 128 && codigo <= 159) return CP1252[codigo] ?? '';
    if (codigo === 13) return '\n';              // «medicine. &#13;&#13;In Kitchen…»: el salto de párrafo de Windows
    if (codigo >= 0xD800 && codigo <= 0xDFFF) return null;
    try { return String.fromCodePoint(codigo); } catch { return null; }
}

const RE_ENTIDAD = /&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,9});/gi;

/**
 * Deshace las entidades HTML de un texto (numéricas, hexadecimales y con nombre). Dos vueltas, porque algunas
 * fuentes las escapan dos veces («&amp;#8217;»). No toca etiquetas ni espacios: eso es `limpiarTextoHtml`.
 */
export function decodificarEntidades(texto) {
    if (typeof texto !== 'string' || !texto.includes('&')) return texto;
    let s = texto;
    for (let vuelta = 0; vuelta < 2 && s.includes('&'); vuelta++) {
        const antes = s;
        s = s.replace(RE_ENTIDAD, (entera, cuerpo) => {
            let c;
            if (cuerpo[0] === '#') {
                const hex = cuerpo[1] === 'x' || cuerpo[1] === 'X';
                c = caracterDeCodigo(Number.parseInt(cuerpo.slice(hex ? 2 : 1), hex ? 16 : 10));
            } else {
                c = entidadConNombre(cuerpo);
            }
            return c ?? entera;
        });
        if (s === antes) break;
    }
    return s;
}

// Etiquetas de HTML que se cuelan en títulos y sinopsis. Solo NOMBRES CONOCIDOS: así «(<30 km error)» o
// «a<b» no se toman por etiquetas.
const ETIQUETAS = 'a|abbr|b|big|blockquote|br|cite|code|dd|div|dl|dt|em|font|h[1-6]|hr|i|li|ol|p|q|s|scp|small|'
    + 'span|strike|strong|sub|sup|tt|u|ul';
const RE_ETIQUETA_BLOQUE = new RegExp(`<\\s*(?:br|hr)\\s*/?\\s*>|<\\s*/?\\s*(?:p|div|li|ul|ol|dl|dd|dt|blockquote|h[1-6])\\b[^<>]*>`, 'gi');
const RE_ETIQUETA_EN_LINEA = new RegExp(`<\\s*(/?)\\s*(${ETIQUETAS})\\b[^<>]*>`, 'gi');

/**
 * Quita las etiquetas HTML conocidas. Las de bloque (<p>, <br>, <li>…) son un salto de línea. Las de LÍNEA
 * (<i>, <em>, <strong>…) solo si están EMPAREJADAS (apertura y cierre en el mismo texto): una suelta no es
 * marcado sino parte del texto — la colección «<Strong> Ideas Series» es la serie «Strong Ideas» del MIT, y
 * quitarla dejaba «Ideas Series». Tras un exponente pegado a una palabra («2<sup>e</sup>édition») queda un espacio.
 */
function quitarEtiquetas(s) {
    if (!s.includes('<')) return s;
    const abiertas = new Set();
    const cerradas = new Set();
    for (const m of s.matchAll(RE_ETIQUETA_EN_LINEA)) (m[1] ? cerradas : abiertas).add(m[2].toLowerCase());
    return s
        .replace(RE_ETIQUETA_BLOQUE, '\n')
        .replace(/<\s*\/\s*(sup|sub)\s*>(?=\p{L})/giu, ' ')
        .replace(RE_ETIQUETA_EN_LINEA, (entera, _cierre, nombre) => {
            const n = nombre.toLowerCase();
            return abiertas.has(n) && cerradas.has(n) ? '' : entera;
        });
}

// Caracteres invisibles que no aportan nada en un dato (unión de palabras, ancho cero, BOM).
const RE_INVISIBLES = /[\u200B\u2060\uFEFF\u00AD]/g;
// Espacios «raros» (duro, fino, estrecho…) → espacio normal: el buscador y las comparaciones los tratan igual.
const RE_ESPACIOS_RAROS = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

// MARCAS DE NO ALFABETIZACIÓN de los catálogos (BNE/Aleph, MARC): el artículo inicial que no cuenta al ordenar
// va entre «<<…>>» («<<Le>> cours d'hydraulique», «<<The>> Cambridge…»), y con «=» la forma de ordenación
// («<<Aarhus=Århus>> studies…» se lee «Aarhus», se ordena «Århus»). Es notación interna del catálogo, no texto:
// se deja la palabra tal cual se lee. Corta (≤ 30) y sin «<>» dentro, para no tocar unas comillas «<<…>>»
// tecleadas a mano en un texto largo; y solo en textos de UNA línea (títulos, nombres), nunca en la sinopsis.
const RE_NO_ALFABETIZAR = /<<([^<>=]{1,30})(?:=[^<>]{1,30})?>>/g;

/** «<<Le>> cours» → «Le cours»; «<<Aarhus=Århus>> studies» → «Aarhus studies». */
export function quitarMarcasNoAlfabetizar(texto) {
    if (typeof texto !== 'string') return texto;
    return texto.replace(RE_NO_ALFABETIZAR, (_, seLee) => seLee.trim());
}

/**
 * Texto limpio para guardar en la ficha: entidades deshechas, etiquetas HTML conocidas quitadas, invisibles
 * fuera y espacios ordenados.
 *  · `multilinea` (sinopsis): los saltos de párrafo (<p>, <br>, &break;, U+2028) se conservan como «\n» (el panel
 *    muestra la sinopsis con `white-space: pre-wrap`), como mucho una línea en blanco seguida;
 *  · si no (títulos, nombres): todo en una línea.
 * Devuelve el mismo valor si no es un texto.
 */
export function limpiarTextoHtml(texto, { multilinea = false } = {}) {
    if (typeof texto !== 'string') return texto;
    // Primero el MOJIBAKE (UTF-8 leído como Latin-1: «GaldÃ³s» → «Galdós»; utils/mojibake.js, 29-dic): esta es la
    // puerta de texto común de la ingesta y de los nombres de autores/editoriales/colecciones.
    let s = decodificarEntidades(repararMojibake(texto));
    // Tras decodificar pueden aparecer etiquetas que venían escapadas («&lt;em&gt;» → «<em>»).
    s = quitarEtiquetas(s).normalize('NFC');   // NFC: «Schro&#776;dinger» = o + diéresis combinante → «ö»
    s = s.replace(RE_INVISIBLES, '').replace(RE_ESPACIOS_RAROS, ' ').replace(/[\u2028\u2029]/g, '\n').replace(/\r\n?/g, '\n');
    if (multilinea) {
        s = s.split('\n').map((linea) => linea.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n');
    } else {
        s = quitarMarcasNoAlfabetizar(s).replace(/\s+/g, ' ');
    }
    return s.trim();
}

/**
 * ¿Tiene este texto algo que `limpiarTextoHtml` cambiaría por ser HTML (entidad o etiqueta conocida) o una marca
 * de no alfabetización del catálogo («<<Le>>»)? Las marcas cuentan solo en textos de una línea (`multilinea`
 * falso), igual que al limpiar.
 */
export function tieneHtml(texto, { multilinea = false } = {}) {
    if (typeof texto !== 'string') return false;
    let s = quitarEtiquetas(decodificarEntidades(repararMojibake(texto)));
    if (!multilinea) s = quitarMarcasNoAlfabetizar(s);
    return s !== texto;
}

// Campos de TEXTO de una ficha (`biblioteca`) que se limpian. Lista cerrada a propósito: `nombre_archivo`,
// `ruta_base`, `imagenes`… pueden llevar un «&amp;» que es parte del NOMBRE REAL del fichero en disco.
// `autores`/`editorial`/`coleccion` son textos solo durante la ingesta (luego son ObjectId: se saltan solos).
export const CAMPOS_TEXTO_DOC = {
    titulo: 'linea', subtitulo: 'linea', titulo_original: 'linea', edicion: 'linea', coleccion_nombre: 'linea',
    editorial: 'linea', coleccion: 'linea', libro_contenedor: 'linea',
    sinopsis: 'multilinea',
    palabras_clave: 'lista', autores: 'lista',
    contribuciones_nombres: 'personas',
};

/**
 * Limpia en el sitio los campos de texto de una ficha (ver CAMPOS_TEXTO_DOC). Un texto que queda vacío se quita
 * (nunca se guarda un vacío: el $jsonSchema lo rechaza). Devuelve la lista de campos que cambiaron.
 */
export function limpiarEntidadesDoc(doc) {
    const cambiados = [];
    if (!doc || typeof doc !== 'object') return cambiados;
    for (const [campo, tipo] of Object.entries(CAMPOS_TEXTO_DOC)) {
        const valor = doc[campo];
        if (valor === undefined || valor === null) continue;

        if (tipo === 'linea' || tipo === 'multilinea') {
            if (typeof valor !== 'string' || !tieneHtml(valor, { multilinea: tipo === 'multilinea' })) continue;
            const limpio = limpiarTextoHtml(valor, { multilinea: tipo === 'multilinea' });
            if (limpio) doc[campo] = limpio;
            else delete doc[campo];
            cambiados.push(campo);
        } else if (tipo === 'lista' && Array.isArray(valor)) {
            if (!valor.some((x) => tieneHtml(x))) continue;
            const limpia = valor
                .map((x) => (typeof x === 'string' ? limpiarTextoHtml(x) : x))
                .filter((x) => x !== '');
            // Las materias limpias pueden quedar repetidas («A&amp;B» y «A&B»): fuera las copias.
            doc[campo] = campo === 'palabras_clave' ? [...new Set(limpia)] : limpia;
            cambiados.push(campo);
        } else if (tipo === 'personas' && Array.isArray(valor)) {
            if (!valor.some((p) => tieneHtml(p?.nombre))) continue;
            doc[campo] = valor.map((p) => (p && typeof p.nombre === 'string' ? { ...p, nombre: limpiarTextoHtml(p.nombre) } : p));
            cambiados.push(campo);
        }
    }
    return cambiados;
}
