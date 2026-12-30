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

// ─── Rol entre paréntesis pegado al nombre ─────────────────────────────────────────────────────────────────
// Los PDF de varias editoriales universitarias (Chicago, SUNY, MIT, Stanford…, por la plataforma que los
// distribuye) traen en su metadato de autor «Abbott, Andrew(Author)», «Nic Fields (Author), Peter Dennis
// (Illustrator)», «Jody Enders (Editor and Translator)». Hasta el 30-dic esa cadena entraba ENTERA como una
// persona: 581 autores con el rol pegado (562 «(Author)»), 126 de ellos repetidos junto a su ficha limpia.
// Aquí se lee el rol de cada persona; el rol que no es «autor» pasa a `contribuciones` (depurarAutores).
const PALABRAS_ROL = [
    ['autor', /^(?:authors?|auth\.?|aut\.?|autor(?:a|es|as)?|auteur(?:e|s)?|verfasser(?:in)?|writer)$/],
    ['editor', /^(?:editors?|editor(?:a|es|as)|eds?\.?|edited|hrsg\.?|herausgeber(?:in)?|[ée]diteur(?:s)?)$/],
    ['traductor', /^(?:translators?|traductor(?:a|es|as)?|traducteur(?:s)?|[üu]bersetzer(?:in)?|trad\.?|trans\.?|transl\.?|tr\.)$/],
    ['ilustrador', /^(?:illustrators?|ilustrador(?:a|es|as)?|illustrat(?:eur|ions)|illus\.?|ill\.)$/],
    ['prologuista', /^(?:introduction|intro\.?|foreword|preface|prologue|pr[óo]logo|prologuista)$/],
    ['compilador', /^(?:compilers?|compilador(?:a|es|as)?|comps?\.)$/],
    ['anotador', /^(?:annotators?|annotations|anotador(?:a)?)$/],
    ['colaborador', /^(?:contributors?|colaborador(?:a|es|as)?|afterword|narrator|narrador(?:a)?)$/],
];
const RE_PARENTESIS = /\(\s*([^()]{1,40}?)\s*(?:\)|$)/g;

/** Roles canónicos de lo que va entre paréntesis («Editor and Translator» → ['editor','traductor']), o null si
 *  no es un rol (fechas, un apodo, «(Che)»…). */
function rolesDeParentesis(interior) {
    const palabras = String(interior || '').toLowerCase().split(/\s*(?:,|&|\/|\band\b|\by\b|\bet\b|\bund\b)\s*/).filter(Boolean);
    if (!palabras.length) return null;
    const roles = [];
    for (const w of palabras) {
        const par = PALABRAS_ROL.find(([, re]) => re.test(w));
        if (!par) return null;
        if (!roles.includes(par[0])) roles.push(par[0]);
    }
    return { roles, plural: palabras.some((w) => /s\.?$/.test(w) && !/^(?:trans|ills?|eds?|comps?)\.?$/.test(w)) || /\b(?:eds|comps)\b/.test(interior.toLowerCase()) };
}

// Partículas de apellido: «Van Schurman, Anna Maria», «de Gournay, Marie le Jars», «Block de Behar, Lisa» son
// UNA persona en forma «Apellido, Nombre» aunque los dos lados tengan varias palabras.
const RE_PARTICULA_APELLIDO = /(?:^|\s)(?:van|von|de|del|della|der|den|da|das|do|dos|di|du|la|le|ten|ter|zu|vom|bin|ibn|al|el)(?:\s|$)/i;

/** Palabras de un trozo que cuentan como nombre (sin iniciales sueltas de una letra). */
function palabrasDeNombre(x) {
    return String(x || '').split(/\s+/).filter((w) => w.replace(/\./g, '').length > 1);
}

/** ¿Es «A, B» una LISTA de dos personas («Hans Reichenbach, Maria Reichenbach») y no «Apellido, Nombre»?
 *  Lista si cada lado es un nombre entero (2+ palabras) y el izquierdo no lleva partícula de apellido. Con tres
 *  o más lados enteros es siempre lista. */
function esListaPorComas(partes) {
    if (partes.length < 2) return false;
    if (!partes.every((x) => palabrasDeNombre(x).length >= 2)) return false;
    if (partes.length >= 3) return true;
    return !RE_PARTICULA_APELLIDO.test(partes[0]);
}

/** Separa por « y » solo si a cada lado hay un nombre entero (2+ palabras): «Robert Gerwarth y Erez Manela» son
 *  dos personas; «José Ortega y Gasset» es una. El lado izquierdo se mira desde su última coma. */
function partirPorY(parte) {
    const trozos = parte.split(/\s+y\s+/);
    if (trozos.length < 2) return [parte];
    const salida = [trozos[0]];
    for (let i = 1; i < trozos.length; i++) {
        const izquierda = salida[salida.length - 1].split(',').pop();
        if (palabrasDeNombre(izquierda).length >= 2 && palabrasDeNombre(trozos[i]).length >= 2) salida.push(trozos[i]);
        else salida[salida.length - 1] += ` y ${trozos[i]}`;
    }
    return salida;
}

/** Una persona por trozo: separa «A, B» solo si es una lista de nombres enteros (`esListaPorComas`); «Abbott,
 *  Andrew» («Apellido, Nombre») se queda junto. También por « and », « & », « ; » y « y » entre nombres enteros. */
function personasDeTrozo(trozo) {
    const t = String(trozo || '').replace(/^[\s,;&]+|[\s,;&]+$/g, '').replace(/^(?:and|y|et|und)\s+/i, '').trim();
    if (!t) return [];
    const porConjuncion = t.split(/\s*(?:;|&|\band\b)\s*/i).flatMap(partirPorY)
        .map((x) => x.replace(/^[\s,;&]+|[\s,;&]+$/g, '').trim()).filter(Boolean);
    const salida = [];
    for (const parte of porConjuncion) {
        const porComa = parte.split(/\s*,\s*/).filter(Boolean);
        salida.push(...(esListaPorComas(porComa) ? porComa : [parte]));
    }
    return salida;
}

/**
 * Personas y roles de una cadena de autor con el rol entre paréntesis. null si no lleva ningún rol así (entonces
 * la cadena se trata como siempre). Cada rol se aplica a la ÚLTIMA persona de su trozo; las anteriores de ese
 * trozo son autores, salvo que el rol vaya en plural («A and B (editors)» = dos editores). Lo que sigue al último
 * paréntesis tras un separador son más autores; pegado sin separador («J. m. (editor) Edmonds») es parte del nombre.
 * @returns {{nombre:string, rol:string}[]|null}
 */
export function personasConRol(texto) {
    const s = String(texto || '');
    const salida = [];
    let cursor = 0;
    let alguno = false;
    for (const m of s.matchAll(RE_PARENTESIS)) {
        const r = rolesDeParentesis(m[1]);
        if (!r) continue;
        alguno = true;
        let nombres = personasDeTrozo(s.slice(cursor, m.index));
        let fin = m.index + m[0].length;
        // «Carson (Ed.), A.J.», «Kaldellis (ed.), Anthony»: el apellido solo, el rol y DESPUÉS el nombre de pila
        // tras una coma (hasta el final o el siguiente separador) → «Carson, A.J.».
        if (nombres.length === 1 && !/\s/.test(nombres[0])) {
            const pila = s.slice(fin).match(/^\s*,\s*([^,;&()\d]{1,40}?)\s*$/);
            if (pila && palabrasDeNombre(pila[1]).length <= 2 && !/\band\b|\sy\s/i.test(pila[1])) {
                nombres = [`${nombres[0]}, ${pila[1].trim()}`];
                fin = s.length;
            }
        }
        nombres.forEach((nombre, i) => {
            const ultimo = i === nombres.length - 1;
            const roles = ultimo || r.plural ? r.roles : ['autor'];
            for (const rol of roles) salida.push({ nombre, rol });
        });
        cursor = fin;
    }
    if (!alguno) return null;
    const resto = s.slice(cursor);
    if (resto.trim()) {
        if (/^\s*(?:[,;&]|and\b|y\b)/i.test(resto) || !salida.length) {
            for (const nombre of personasDeTrozo(resto)) salida.push({ nombre, rol: 'autor' });
        } else if (/^[\s\p{L}.'’-]+$/u.test(resto)) {
            // Pegado y hecho de palabras: completa el nombre de la persona anterior («J. m. (editor) Edmonds»;
            // todas sus entradas, si tenía dos roles).
            const anterior = salida[salida.length - 1].nombre;
            for (const p of salida) if (p.nombre === anterior) p.nombre = `${anterior} ${resto.trim()}`;
        }
        // Si no, es basura de catálogo pegada tras el rol («(eds.) 2000», «(ed.) (Wiley, 1999) WW», «(ed.) (Hu»):
        // un año, otro paréntesis con editorial/año… No es parte de ningún nombre y se descarta.
    }
    const limpias = salida.map((p) => ({ nombre: p.nombre.replace(/\s+/g, ' ').replace(/^[\s,;]+|[\s,;]+$/g, '').trim(), rol: p.rol })).filter((p) => p.nombre);
    return limpias.length ? limpias : null;
}

/** El nombre sin un rol entre paréntesis AL FINAL («Abbott, Andrew(Author)» → «Abbott, Andrew»). */
export function quitarRolDelNombre(nombre) {
    const s = String(nombre || '');
    const m = s.match(/\s*\(\s*([^()]{1,40}?)\s*\)?\s*$/);
    if (!m || !rolesDeParentesis(m[1])) return s;
    return s.slice(0, m.index).replace(/[\s,;]+$/, '').trim() || s;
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
    // 2b) Un rol pegado al final («Abbott, Andrew(Author)»): no es parte del nombre (ver personasConRol).
    s = quitarRolDelNombre(s);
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
        // Rol entre paréntesis («Nic Fields (Author), Peter Dennis (Illustrator)»): cada persona con el suyo.
        const conRol = personasConRol(x);
        if (conRol) {
            for (const p of conRol) if (p.rol !== 'autor') contribuciones.push({ nombre: p.nombre, rol: p.rol });
            return conRol.filter((p) => p.rol === 'autor').map((p) => p.nombre);
        }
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
