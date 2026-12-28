import { explotarMencion } from './explotar-mencion.js';
import { limpiarTextoHtml } from './entidades-html.js';
/**
 * Normaliza el nombre de un autor tal y como puede venir del Fichero (BNE/OL): el volcado de la BNE une
 * varios contribuyentes con el marcador «/**​/» (autor /**​/ traductor /**​/ …) e incluye las FECHAS de vida
 * entre paréntesis. Aquí:
 *   1) nos quedamos con el PRIMER contribuyente (el autor); el resto (traductor, ilustrador…) se ignora de
 *      momento — la captura de TODOS los contribuyentes con su rol es una feature aparte (roles, pendiente).
 *   2) extraemos las fechas «(1857-1924)» → nacimiento/fallecimiento (campos biográficos del autor), y las
 *      QUITAMOS del nombre.
 *   3) limpiamos el marcador suelto y comas/espacios sobrantes.
 * @returns {{ nombre: string, nacimiento: number|null, fallecimiento: number|null }}
 */
/**
 * Separa una cadena de autor que en realidad contiene VARIAS personas unidas por un separador de coautoría
 * (« & », « ; », « / »): p. ej. «Carroll, Lewis & Gardner, Martin» → ["Carroll, Lewis", "Gardner, Martin"].
 * NO separa por « y » (ambiguo: puede ser parte de un apellido) ni toca el marcador «/**​/» de la BNE (ese
 * lleva ROLES y lo maneja el parser de contribuciones). Devuelve la lista de nombres (>=1).
 */
export function separarAutores(raw) {
    const s = String(raw || '').trim();
    if (!s) return [];
    if (/\/\*+\//.test(s)) return [s]; // mención BNE con roles: no partir aquí (la trata contribuciones.js)
    const partes = s.split(/\s*&\s*|\s*;\s*|\s+\/\s+/).map((x) => x.trim()).filter(Boolean);
    return partes.length ? partes : [s];
}

export function normalizarAutor(raw) {
    let s = limpiarTextoHtml(String(raw || ''));   // «O&#39;Brien, Flann» → «O'Brien, Flann»
    if (!s) return { nombre: '', nacimiento: null, fallecimiento: null };
    // 1) Solo el primer contribuyente (antes del primer marcador /**​/).
    s = s.split(/\/\*+\/?/)[0];
    // 2) Fechas de vida: (1857-1924) · (1939- ) · (n. 1939) · (1990). nacimiento[-fallecimiento].
    let nacimiento = null, fallecimiento = null;
    const m = s.match(/\(\s*(?:n\.\s*)?(\d{3,4})\s*[-–—]?\s*(\d{3,4})?\s*\)?/);
    if (m) {
        nacimiento = Number(m[1]) || null;
        fallecimiento = m[2] ? (Number(m[2]) || null) : null;
        s = s.slice(0, m.index) + s.slice(m.index + m[0].length);
    }
    // 3) Marcador suelto + espacios/comas/punto y coma sobrantes.
    s = s.replace(/\/\*+\/?/g, ' ').replace(/\s+/g, ' ').replace(/[\s,;]+$/, '').replace(/^[\s,;]+/, '').trim();
    // 4) Puntuación de más (7-oct: «Charles H.. Anderson» salía del nombre de fichero «Anderson,_Charles_H_.»;
    //    «Rene Chartrand -», «Noam Chomsky.»): puntos repetidos, un guion colgando y el punto final tras una
    //    palabra entera (no tras una inicial ni «Jr.»: «Tolkien, J. R. R.» lo conserva).
    s = s.replace(/\.{2,}/g, '.').replace(/\s+[-–—]+$/, '').replace(/(\p{L}{4,})\.$/u, '$1').trim();
    return { nombre: s, nacimiento, fallecimiento };
}

// ─── Grafías de una misma persona y listas sucias ──────────────────────────────────────────────────────────
const RE_DIACRITICOS_AUTOR = new RegExp('[\\u0300-\\u036f]', 'g');

/**
 * CLAVE de un nombre de autor: sin mayúsculas, acentos, puntuación ni espacios de más. «Tolkien, J. R. R.»,
 * «Tolkien, J.R.R.» y «TOLKIEN, J R R» dan la misma; «J. R. R. Tolkien» (otro orden) no. Mismo nombre escrito de
 * otra forma, nunca dos personas distintas: no tolera erratas ni cambia el orden de las palabras.
 */
export function claveAutor(nombre) {
    return String(nombre || '')
        .replace(/^\[\?\]_/, '')
        .toLowerCase()
        .normalize('NFD').replace(RE_DIACRITICOS_AUTOR, '')
        .replace(/[^a-z0-9]+/g, '')
        .trim();
}

// ─── «Apellido, Nombre» y «Nombre Apellido»: la misma persona (usuario 26-dic) ──────────────────────────────
// Medido el 26-dic: 6.069 parejas de autores («Orwell, George» / «George Orwell», «García Hortelano, Juan» / «Juan
// García Hortelano») en ~19.000 libros, porque claveAutor no cambia el orden de las palabras. La forma que se queda
// es «Apellido, Nombre» (decisión del usuario).
const RE_SUFIJO_NOMBRE = /^(?:jr|sr|ii|iii|iv|v|phd|ph\.\s*d|md|esq)\.?$/i;
const MAX_PALABRAS_PARTE = 4;   // «Gallego Urrutia, María Teresa» cabe; una lista de personas con comas, no

/**
 * Las PARTES de un nombre escrito «Apellido, Nombre[, Jr.]», o null si no tiene esa forma (sin coma; varias comas
 * que no son un sufijo — una lista de personas —; partes de más de 4 palabras — una institución —).
 * @returns {{ apellido: string, nombre: string, sufijo: string }|null}
 */
export function partesApellidoNombre(texto) {
    const t = String(texto || '').trim();
    if (!t.includes(',')) return null;
    const partes = t.split(',').map((x) => x.trim()).filter(Boolean);
    let sufijo = '';
    if (partes.length >= 3 && RE_SUFIJO_NOMBRE.test(partes[partes.length - 1])) sufijo = partes.pop();
    if (partes.length !== 2) return null;
    const [apellido, nombre] = partes;
    const palabras = (x) => x.split(/\s+/).length;
    if (palabras(apellido) > MAX_PALABRAS_PARTE || palabras(nombre) > MAX_PALABRAS_PARTE) return null;
    return { apellido, nombre, sufijo };
}

/**
 * CLAVE EN ORDEN NATURAL: la de claveAutor, pero leyendo «Apellido, Nombre» como «Nombre Apellido». «Orwell,
 * George» y «George Orwell» dan la misma. Un nombre sin coma da su claveAutor de siempre; uno con comas que no tiene
 * la forma «Apellido, Nombre» (partesApellidoNombre), null — no se empareja con nadie por el orden.
 */
export function claveAutorNatural(texto) {
    const t = String(texto || '').trim();
    if (!t.includes(',')) return claveAutor(t);
    const p = partesApellidoNombre(t);
    return p ? claveAutor(`${p.nombre} ${p.apellido} ${p.sufijo}`) : null;
}

/** ¿Está escrito «Apellido, Nombre»? */
export const esFormaApellidoNombre = (texto) => !!partesApellidoNombre(texto);

// Letras fuera del alfabeto latino dentro de un nombre latino: texto mal decodificado («Stojmenovic鑴よ仜, Ivan.»).
const RE_NO_LATINO = /[^\p{Script=Latin}\p{M}\s.,'’`´\-()]/u;

/**
 * NOMBRE CANÓNICO de un grupo de grafías de la MISMA persona en distinto orden (misma claveAutorNatural): la grafía
 * mejor escrita — sin restos de mala decodificación, limpia (normalizarAutor no la cambia: sin punto final ni «..»),
 * con mayúsculas y minúsculas, con acentos, con los espacios tras las iniciales —, puesta en la forma «Apellido,
 * Nombre». Cuántas palabras son apellido lo dice una grafía que ya está con coma («García Hortelano, Juan» → 2): de
 * «Juan García Hortelano» sale «García Hortelano, Juan». Si el resultado no conserva la clave (las palabras no se
 * corresponden), se queda la mejor de las que ya tienen coma, tal cual.
 * @param nombres grafías del grupo (al menos una con coma)
 */
export function nombreCanonicoApellidoNombre(nombres) {
    const lista = [...new Set((nombres || []).map((x) => String(x || '').trim()).filter(Boolean))];
    const conComa = lista.filter(esFormaApellidoNombre);
    if (!conComa.length) return null;
    const nota = (t) => [
        !RE_NO_LATINO.test(t),
        normalizarAutor(t).nombre === t,
        /\p{Ll}/u.test(t) && /\p{Lu}/u.test(t),
        /[À-ſ]/.test(t),
        (t.match(/\. /g) || []).length,
    ];
    const mejor = (a, b) => {
        const [x, y] = [nota(a), nota(b)];
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return Number(y[i]) - Number(x[i]);
        return 0;
    };
    const mejorConComa = [...conComa].sort(mejor)[0];
    const elegida = [...lista].sort(mejor)[0];
    if (esFormaApellidoNombre(elegida)) return elegida;
    // La mejor está en orden natural: se pone con coma, con tantas palabras de apellido como la mejor con coma.
    const ref = partesApellidoNombre(mejorConComa);
    let palabras = elegida.split(/\s+/);
    let sufijo = '';
    if (palabras.length > 2 && RE_SUFIJO_NOMBRE.test(palabras[palabras.length - 1].replace(/,$/, ''))) sufijo = palabras.pop().replace(/,$/, '');
    palabras = palabras.map((w) => w.replace(/,$/, ''));
    const nAp = ref.apellido.split(/\s+/).length;
    if (palabras.length <= nAp) return mejorConComa;
    const canon = `${palabras.slice(-nAp).join(' ')}, ${palabras.slice(0, -nAp).join(' ')}${sufijo ? `, ${sufijo}` : ''}`;
    return claveAutorNatural(canon) === claveAutorNatural(mejorConComa) ? canon : mejorConComa;
}

/**
 * DEPURA la lista de autores de un documento antes de resolverla: separa las cadenas con varias personas
 * («A & B & C»), quita los ARTEFACTOS uno a uno (antes solo si lo eran TODOS: «Canada Research Chair In
 * Theoretical Neuroscience Chris Eliasmith & Chris Eliasmith & Charles H. Anderson & Charles H.. Anderson» dejaba
 * los cuatro), y las grafías repetidas de la misma persona («Charles H. Anderson» / «Charles H.. Anderson»). Quita
 * también el que es otro de la lista con palabras de más delante («… Chris Eliasmith» con «Chris Eliasmith» al lado).
 * `esArtefacto` lo pasa quien llama (parsear-nombre · esAutorArtefacto; aquí no se importa para no crear un ciclo).
 * @returns {{ autores: string[], descartados: string[], contribuciones: Array<{nombre:string, rol:string}> }}
 */
export function depurarAutores(lista, { esArtefacto = () => false } = {}) {
    // Una mención con varias personas y roles («edited by A, B and C», «X • Illustrated by Y») se EXPLOTA
    // (explotar-mencion.js): los autores siguen aquí; editores, ilustradores… salen en `contribuciones`.
    const contribuciones = [];
    const expandir = (x) => {
        if (typeof x !== 'string') return [x];
        if (/\/\*+\//.test(x)) return [x];                      // mención BNE con roles: la trata contribuciones.js
        const m = explotarMencion(x);
        if (m.fiable && (m.personas.length > 1 || m.personas[0].rol !== 'autor')) {
            for (const p of m.personas) if (p.rol !== 'autor') contribuciones.push({ nombre: p.nombre, rol: p.rol });
            return m.personas.filter((p) => p.rol === 'autor').map((p) => p.nombre);
        }
        return separarAutores(x);
    };
    const partes = (Array.isArray(lista) ? lista : [lista])
        .flatMap(expandir)
        .filter((x) => x != null && x !== '');
    const descartados = [];
    const cadenas = partes.filter((x) => typeof x === 'string');
    const claves = cadenas.map((x) => claveAutor(normalizarAutor(x).nombre || x));
    const autores = [];
    const vistas = new Set();
    for (const x of partes) {
        if (typeof x !== 'string') { autores.push(x); continue; }     // ya resuelto (ObjectId)
        const nombre = normalizarAutor(x).nombre || x.trim();
        const k = claveAutor(nombre);
        if (!k || esArtefacto(nombre) || nombre.startsWith('[?]_')) { descartados.push(x); continue; }
        if (vistas.has(k)) { descartados.push(x); continue; }        // otra grafía de uno que ya está
        // «<cargo o institución> Chris Eliasmith» junto a «Chris Eliasmith»: el largo acaba en otro nombre de la lista.
        if (claves.some((otra) => otra !== k && otra.length >= 6 && k.length > otra.length + 8 && k.endsWith(otra))) {
            descartados.push(x);
            continue;
        }
        vistas.add(k);
        autores.push(x);
    }
    return { autores, descartados, contribuciones };
}
