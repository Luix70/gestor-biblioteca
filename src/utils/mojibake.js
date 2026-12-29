/**
 * MOJIBAKE: texto UTF-8 que alguien leyó como Latin-1/Windows-1252 y volvió a guardar (29-dic).
 *
 *   «Galdós» → «GaldÃ³s» · «Señor» → «SeÃ±or» · «Anna’s» → «Annaâ€™s» · «NIÑO» → «NIÃ\u0091O»
 *   y a veces DOS veces: «Burger King®» → «Burger KingÃ‚Â®» (Copy Cat Recipes).
 *
 * De dónde vino: las subidas del panel (multer leía el nombre en Latin-1; arreglado en app.js con
 * `defParamCharset:'utf8'`), nombres de dentro de comprimidos y algunos metadatos. Del nombre del fichero pasó al
 * título y a los autores. Medido el 29-dic: 165 fichas, 24 autores, 3 editoriales.
 *
 * Cómo se repara SIN adivinar: cada carácter de 0x00-0xFF (o de los 27 que Windows-1252 pone en 0x80-0x9F) se
 * vuelve a su BYTE, y solo se sustituye un tramo que forme una secuencia UTF-8 VÁLIDA y completa (un byte de
 * cabecera y exactamente sus bytes de continuación). Así un texto mezclado («Teoría cuÃ¡ntica») arregla lo roto y
 * deja lo bueno («í» seguida de «a» no es una secuencia). Y solo se toca un texto que lleve la FIRMA inequívoca
 * («Ã» o «Â» seguidas de un byte de continuación, o «â» seguida de dos): en un texto normal no aparecen. Se repite
 * mientras quede firma (doble codificación), hasta 3 veces.
 */

// Windows-1252 en 0x80-0x9F: el carácter que muestra → su byte. (Latin-1 deja ahí los controles C1, U+0080-U+009F,
// que se vuelven a su byte directamente.)
const CP1252 = new Map([
    [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87],
    [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91],
    [0x2019, 0x92], [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97], [0x02dc, 0x98],
    [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);

// Carácter → byte que representa en una lectura Latin-1/1252, o -1 si no es de ese juego.
function byteDe(caracter) {
    const c = caracter.codePointAt(0);
    if (c <= 0xff) return c;
    return CP1252.has(c) ? CP1252.get(c) : -1;
}

const esContinuacion = (b) => b >= 0x80 && b <= 0xbf;
// Cuántos bytes de continuación pide un byte de cabecera UTF-8 (0 = no es cabecera de una secuencia multibyte).
function continuacionesDe(b) {
    if (b >= 0xc2 && b <= 0xdf) return 1;
    if (b >= 0xe0 && b <= 0xef) return 2;
    if (b >= 0xf0 && b <= 0xf4) return 3;
    return 0;
}

// Juego de caracteres que pueden ser un byte de continuación leído en 1252/Latin-1 (para la firma en regex).
const CONT = '\\u0080-\\u00bf\\u20ac\\u201a\\u0192\\u201e\\u2026\\u2020\\u2021\\u02c6\\u2030\\u0160\\u2039\\u0152\\u017d'
    + '\\u2018\\u2019\\u201c\\u201d\\u2022\\u2013\\u2014\\u02dc\\u2122\\u0161\\u203a\\u0153\\u017e\\u0178';
// FIRMA: «Ã»/«Â» + una continuación (letras latinas acentuadas, «®», «©»…) o «â» + dos (comillas, rayas, «™»).
const RE_FIRMA = new RegExp(`[\\u00c2\\u00c3][${CONT}]|\\u00e2[${CONT}]{2}`);

// La misma firma para una consulta `$regex` de Mongo: Atlas (PCRE) no entiende «\uXXXX», así que van los caracteres
// tal cual. Solo PRESELECCIONA; `tieneMojibake`/`repararMojibake` deciden.
export const PATRON_MOJIBAKE_BD = RE_FIRMA.source.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** ¿Lleva este texto la firma del mojibake? */
export function tieneMojibake(texto) {
    return typeof texto === 'string' && RE_FIRMA.test(texto);
}

// Una pasada: sustituye cada tramo que sea una secuencia UTF-8 válida y completa por el carácter que codifica.
function unaPasada(texto) {
    const chars = [...texto];
    let salida = '';
    let i = 0;
    while (i < chars.length) {
        const b0 = byteDe(chars[i]);
        const n = b0 >= 0 ? continuacionesDe(b0) : 0;
        if (n) {
            const bytes = [b0];
            for (let k = 1; k <= n && i + k < chars.length; k++) {
                const b = byteDe(chars[i + k]);
                if (!esContinuacion(b)) break;
                bytes.push(b);
            }
            if (bytes.length === n + 1) {
                // fatal:true → una secuencia sobrelarga o un sustituto no se aceptan (lanza y se deja el tramo).
                try {
                    salida += new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
                    i += n + 1;
                    continue;
                } catch { /* no es UTF-8 válido: se deja tal cual */ }
            }
        }
        salida += chars[i];
        i++;
    }
    return salida;
}

/**
 * Texto con el mojibake deshecho (el mismo valor si no es un texto o no lleva la firma). Normaliza a NFC.
 */
export function repararMojibake(texto) {
    if (!tieneMojibake(texto)) return texto;
    let s = texto;
    for (let vuelta = 0; vuelta < 3 && tieneMojibake(s); vuelta++) {
        const siguiente = unaPasada(s);
        if (siguiente === s) break;
        s = siguiente;
    }
    // «â€» sin su tercer byte = «”» (U+201D = E2 80 9D): 0x9D no existe en Windows-1252 y se pierde al pasar por
    // él («The purpose of â€œEvil Geniusâ€ is…»). Es el único byte perdido que se puede deducir; los demás huecos
    // («16thÃ¢18th»: ¿raya o guion?) se quedan como estén.
    s = s.replace(RE_COMILLA_PERDIDA, '\u201d');
    return s.normalize('NFC');
}
const RE_COMILLA_PERDIDA = new RegExp(`\\u00e2\\u20ac(?![${CONT}])`, 'g');
