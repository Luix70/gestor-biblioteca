/**
 * MISMA EDICIÓN, OTRO ISBN — una ficha por libro también cuando las dos fichas NO comparten ISBN pero son la misma
 * edición: el ISBN del ebook y el del impreso, el del EPUB y el del MOBI que la editorial registra aparte, o un
 * fichero sin ISBN junto a la misma tirada con él. Caso que lo motivó (24-dic): «The Family Medici» (Hollingsworth,
 * Pegasus Books, 2018) en .epub (9781681777108) y en .azw3 (9781643131504), dos fichas con los mismos datos.
 *
 * Decisión del usuario (24-dic): SOLO LA MISMA EDICIÓN. Nunca se unen fichas con
 *   · distinta EDITORIAL, distinto AÑO de edición o distintos TRADUCTORES (son otra edición u otra traducción);
 *   · ni las de un CLÁSICO con muchas ediciones (Jane Eyre, Dune…): cada edición conserva su ficha.
 *
 * MISMA EDICIÓN (se une sola) =
 *   · mismo título COMPLETO (sin artículo inicial, acentos ni signos; «(Ilustrado)», «(ed. Alba)» ya lo hacen otro);
 *   · los mismos autores (tolerante a orden y grafía: «Hollingsworth, Mary» = «Mary Hollingsworth»);
 *   · la misma editorial REAL y el mismo año de edición, los dos conocidos en todas — o, si a alguna le falta uno
 *     de los dos, el MISMO NOMBRE DE FICHERO (la misma tirada convertida a otro formato: «X [Retail].epub» y
 *     «X [Retail].azw3»);
 *   · traductores: si dos fichas los tienen, alguno en común;
 *   · idioma: el mismo, o el mismo nombre de fichero (el idioma de una de las dos está mal: el .azw3 del Medici
 *     decía «es»);
 *   · y ninguno de los frenos de siempre (fusionar-versiones·frenosDeGrupo: papel, tomos, material derivado, ISBN
 *     dudoso, más de 4, páginas muy distintas…).
 * CLÁSICO = la obra (título + autor) tiene en la biblioteca 3 o más editoriales, o 3 o más años de edición
 * distintos. Ahí solo se une la misma tirada (mismo nombre de fichero); lo demás, aunque coincidan editorial y año
 * (el año guardado de un clásico suele ser el de la obra, 1847), se queda separado y se anota para revisar.
 * Un año anterior a 1970 en una ficha con ISBN no es el de la edición (el ISBN no existía): cuenta como desconocido.
 *
 * Lo usan: scripts/fusionar-versiones.js --misma-edicion (el atraso), la ingesta (servicio-ingesta, paso 5d, tras el
 * mismo ISBN) y la campaña «Versiones del mismo libro» (cuando el atraso ya está hecho, ver `ajustes.versiones`).
 */
import { ObjectId } from 'mongodb';
import { fusionarDocumentos, frenosDeGrupo, tamanosDe, isbnComparable, esPapel, PROY_GRUPO } from './fusionar-versiones.js';
import { mismoNombreAutor } from './huecos-autoridad.js';
import { claveUtil } from './resolver-editorial.js';
import { isbn13a10 } from './identificadores.js';
import { buscar as buscarEnIndice } from './indice-busqueda.js';
import { crearSeleccion, anadirDocs } from './selecciones.js';
import { edicionesDeCreditosDe, mismaEdicionPorCreditos } from './edicion-creditos.js';

const MAX_EDICION = 4;                 // como en las versiones por ISBN
const MIN_EDICIONES_CLASICO = 3;       // editoriales o años distintos de una obra para tratarla como clásico
const AÑO_ISBN = 1970;                 // antes no había ISBN: un año menor en una ficha con ISBN es el de la obra
export const SELECCION_EDICIONES = 'Ediciones por revisar';

/** Campos que necesita la regla (los del grupo por ISBN + los que distinguen una edición). */
export const PROY_EDICION = { ...PROY_GRUPO, autores: 1, editorial: 1, 'año_edicion': 1, idioma: 1, contribuciones: 1, isbns_alternativos: 1,
    isbn_fichero: 1, 'versiones.isbn': 1, subtitulo: 1 };

// ── Enlace por los CRÉDITOS: la editorial dice que el otro ISBN es otro formato de ESTE libro ──────────────
//
// Caso (25-dic): «The Norse Myths» (Larrington, Thames & Hudson) en .epub (9780500773772, 2016) y .azw3
// (9780500773789, 2017): la página de créditos del EPUB lista «e-ISBN for USA only 978-0-500-77378-9». El año de la
// ficha del AZW3 es el de ese e-ISBN, no otra edición: los créditos de un libro solo listan los formatos de SU
// edición (impreso, ebook, el ebook de otro país). Salvo cuando la etiqueta dice otra cosa: «first published as …»,
// «previous edition», «2nd ed.» — esos no enlazan.
const RE_OTRA_EDICION_ETIQUETA = /\b(?:first|originally|previously|formerly)\s+published|published\s+as\b|\bas\s+[A-Z]|previous|earlier|anterior|\d+\s*(?:st|nd|rd|th|ª|º|e)\.?\s*ed|\bed(?:ition|ici[oó]n)\s*\d|\b(?:second|third|fourth|fifth|revised|segunda|tercera)\s+ed/i;

/** Los ISBN que lleva el FICHERO (o los ficheros) de una ficha: el suyo, su isbn_fichero y los de sus versiones. */
function isbnsPropios(d) {
    return [d.isbn, d.isbn_fichero, ...(d.versiones || []).map((v) => v?.isbn)].map(isbnComparable).filter(Boolean);
}

/** Los ISBN que los CRÉDITOS de una ficha nombran como otro formato de su misma edición. */
function isbnsDeSusCreditos(d) {
    return (d.isbns_alternativos || [])
        .filter((a) => a?.fuente === 'cip' && a.isbn && !['obra', 'volumen'].includes(a.rol) && !RE_OTRA_EDICION_ETIQUETA.test(a.etiqueta || ''))
        .map((a) => isbnComparable(a.isbn)).filter(Boolean);
}

/** ¿Los créditos de `a` nombran un ISBN de `b`, o al revés? */
export function enlazadasPorCreditos(a, b) {
    const pa = new Set(isbnsPropios(a)), pb = new Set(isbnsPropios(b));
    return isbnsDeSusCreditos(a).some((k) => pb.has(k)) || isbnsDeSusCreditos(b).some((k) => pa.has(k));
}

/** ¿Todo el grupo queda conectado por enlaces de créditos? (dos fichas: uno basta) */
function grupoEnlazadoPorCreditos(docs) {
    const vistos = new Set([0]);
    const pila = [0];
    while (pila.length) {
        const i = pila.pop();
        docs.forEach((d, j) => {
            if (!vistos.has(j) && enlazadasPorCreditos(docs[i], d)) { vistos.add(j); pila.push(j); }
        });
    }
    return vistos.size === docs.length;
}

// ── Claves comparables ───────────────────────────────────────────────────────────────────────────────────

const RE_DIAC = new RegExp(String.raw`[̀-ͯ]`, 'g');
const RE_ARTICULO = /^(?:the|a|an|el|la|los|las|lo|un|una|le|les|il|der|die|das|ein|eine)\s+|^l'/;
const normal = (s) => String(s || '').toLowerCase().normalize('NFD').replace(RE_DIAC, '').replace(/[’‘`]/g, "'");

/** Título COMPLETO comparable: «The Family Medici» = «Family Medici»; «Primer amor (Ilustrado)» ≠ «Primer amor». */
export function claveTituloEdicion(titulo) {
    return normal(titulo).trim().replace(RE_ARTICULO, '').replace(/[^a-z0-9]/g, '');
}

/**
 * Título PRINCIPAL comparable: lo que va antes del primer «:» («The Vikings - Philosophy and History… : All you
 * need to know…» → «The Vikings - Philosophy and History…»). Reúne en una familia la ficha con subtítulo y la que no
 * lo tiene; clasificarMismaEdicion decide luego con el título completo.
 */
export function claveTituloPrincipal(titulo, subtitulo = null) {
    const t = String(titulo || '');
    const sinSub = tituloSinSuSubtitulo(t, subtitulo);
    if (sinSub) return claveTituloEdicion(sinSub);
    const i = t.indexOf(':');
    const principal = i >= 0 ? claveTituloEdicion(t.slice(0, i)) : '';
    return principal.length >= 4 ? principal : claveTituloEdicion(t);
}

/**
 * El título SIN su propio subtítulo cuando lo lleva pegado detrás con otro separador que «:» («Battles of the Dark
 * Ages - British Battlefields AD 410 to 1065», subtítulo «British battlefields AD 410 to 1065» → «Battles of the Dark
 * Ages»), o null. Medido 27-dic: el PDF de Marren no entraba en la familia de su AZW3 («Battles of the Dark Ages»)
 * porque la clave principal solo cortaba por «:».
 */
export function tituloSinSuSubtitulo(titulo, subtitulo) {
    const ks = claveTituloEdicion(subtitulo);
    if (ks.length < 4) return null;
    // Se prueba en cada separador (el título principal puede llevar un « - » propio).
    const partes = String(titulo || '').split(/(\s[-–—]\s|:|\.\s)/);
    for (let i = 1; i < partes.length; i += 2) {
        const antes = partes.slice(0, i).join('').trim(), despues = partes.slice(i + 1).join('').trim();
        if (antes.length >= 4 && claveTituloEdicion(despues) === ks) return antes;
    }
    return null;
}

// Etiquetas de la DESCARGA en el nombre del fichero, no del libro: «[Retail]», «(Z-Library)», «[EPUB]», «(True PDF)».
// Medido 25-dic: «George Mentz - The Vikings… .epub» y «… [Retail].azw» no contaban como el mismo fichero.
const RE_ETIQUETA_DESCARGA = /\s*[[(](?:retail|true\s*pdf|z-?lib(?:rary|\.org)?|libgen(?:\.\w+)?|e-?book|kindle(?:\s*edition)?|epub|pdf|mobi|azw3?|ocr)[\])]/gi;

/**
 * Nombre de fichero sin extensión, sin «(versión N)» (lo que pone la fusión al repetirse un nombre), sin la marca de
 * revisión de ePubLibre «(r1.1)» (otra revisión de la misma tirada) ni las etiquetas de la descarga.
 */
export function raizFichero(nombre) {
    return normal(nombre)
        .replace(/\.[a-z0-9]{2,5}$/, '')
        .replace(/\s*\(versi[oó]n \d+\)\s*$/, '')
        .replace(/\s*\(r\d+(?:\.\d+)?[^)]*\)/g, '')
        .replace(RE_ETIQUETA_DESCARGA, '')
        .replace(/[^a-z0-9]/g, '');
}

/** Formato del fichero (por la extensión; si no, el de la ficha). */
const formatoDeDoc = (d) => (String(d.nombre_archivo || '').match(/\.([a-z0-9]{2,5})$/i)?.[1] || (d.formatos || [])[0] || '').toLowerCase();

/** Id de ePubLibre del nombre («… [52841] (r1.0).epub» → 52841). */
const idEpl = (d) => String(d.nombre_archivo || '').match(/\[(\d{3,6})\]/)?.[1] || null;

// TOMO en el título o el nombre del fichero, también en palabras o pegado con «_» («Volume One», «vol_2», «Tomo II»):
// los tomos de una obra llevan cada uno su ISBN, y la misma editorial y año — parecen la misma edición sin serlo
// (medido 24-dic: «Graphene Science Handbook» ×3, «The Oxford World History of Empire» Volume One/Two).
const PALABRA_NUM = 'one|two|three|four|five|six|seven|eight|nine|ten|uno|dos|tres|cuatro|cinco|seis|primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]';
const RE_TOMO_AMPLIO = new RegExp(String.raw`(?:^|[^a-z])(?:vol(?:ume|umen)?|tomo|book|libro|part|parte|band|t)[\s._-]*(\d{1,3}|[ivxlc]{1,6}|${PALABRA_NUM})(?![a-z])`, 'gi');
// EDICIÓN y AÑO escritos en el nombre del fichero (o el título): «(6th Edition)», «3e», «2ª edición», «Second
// Edition», «… 2016.pdf». La ficha guarda a veces el mismo año para dos ediciones (medido 24-dic: «Classical and
// Quantum Dynamics», 3.ª de 2001 en DjVu y la de 2016 en PDF, las dos con «2001»).
const ORDINAL = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
    primera: 1, segunda: 2, tercera: 3, cuarta: 4, quinta: 5, sexta: 6, septima: 7, octava: 8, novena: 9, decima: 10 };
const RE_EDICION_NUM = /(?:^|[^a-z0-9])(\d{1,2})\s*(?:st|nd|rd|th|ª|a|º|o|e|eme|er|ere)?\.?\s*(?:ed(?:ition|icion|\.)?|edn|aufl(?:age)?)(?![a-z])|(?:^|[^a-z0-9])(\d{1,2})e(?=[\s,)\]_.-]|$)/gi;
const RE_EDICION_PAL = new RegExp(String.raw`\b(${Object.keys(ORDINAL).join('|')})\s+(?:edition|edicion)\b`, 'gi');
function edicionesDe(d) {
    const s = new Set();
    for (const texto of [d.titulo, d.nombre_archivo]) {
        const t = normal(texto);
        for (const m of t.matchAll(RE_EDICION_NUM)) { const n = parseInt(m[1] || m[2], 10); if (n >= 1 && n <= 30) s.add(n); }
        for (const m of t.matchAll(RE_EDICION_PAL)) s.add(ORDINAL[m[1].toLowerCase()]);
    }
    return s;
}
/** Años escritos en el nombre del fichero que no están en el título («… 2016.pdf», «(Springer, 2001)»). */
function añosDelNombre(d) {
    const delTitulo = new Set(String(d.titulo || '').match(/\b(1[5-9]\d\d|20[0-3]\d)\b/g) || []);
    return new Set((String(d.nombre_archivo || '').match(/(?<!\d)(1[5-9]\d\d|20[0-3]\d)(?!\d)/g) || []).filter((a) => !delTitulo.has(a)));
}
const disjuntos = (a, b) => a.size && b.size && ![...a].some((x) => b.has(x));

function tomosDe(d) {
    const s = new Set();
    for (const texto of [d.titulo, String(d.nombre_archivo || '').replace(/\.[a-z0-9]{2,5}$/i, '')]) {
        for (const m of normal(texto).matchAll(RE_TOMO_AMPLIO)) s.add(m[1]);
    }
    return [...s].sort().join(',');
}

/** Clave de un autor para agrupar: su palabra más larga («hollingsworth», en «Mary Hollingsworth» o «Hollingsworth, Mary»). */
function claveAutor(nombre) {
    const t = normal(nombre).split(/[^a-z]+/).filter((x) => x.length >= 2);
    if (!t.length) return '';
    return t.sort((a, b) => b.length - a.length || (a < b ? 1 : -1))[0];
}

/** Clave de la OBRA (título principal + un autor): reúne todas las ediciones que se compararán entre sí. */
export function claveObraEdicion(titulo, nombresAutores, subtitulo = null) {
    const t = claveTituloPrincipal(titulo, subtitulo);
    const a = (nombresAutores || []).map(claveAutor).filter(Boolean).sort()[0];
    return t.length >= 4 && a ? `${t}|${a}` : null;
}

const IDIOMA_DESCONOCIDO = new Set(['', 'un', 'und', 'mul', 'zxx']);
const idiomaDe = (d) => (IDIOMA_DESCONOCIDO.has(String(d.idioma || '').toLowerCase()) ? null : String(d.idioma).toLowerCase());

/** Año de EDICIÓN fiable (null si falta, es absurdo o, con ISBN, es anterior al ISBN: entonces es el de la obra). */
function añoEdicion(d) {
    const a = parseInt(d['año_edicion'], 10);
    if (!a || a < 1450 || a > new Date().getFullYear() + 1) return null;
    if (d.isbn && a < AÑO_ISBN) return null;
    return a;
}

/** ¿Las dos listas de nombres son las mismas personas? (cada una de la corta está en la larga). */
function mismasPersonas(a, b) {
    if (!a.length || !b.length) return false;
    const [corta, larga] = a.length <= b.length ? [a, b] : [b, a];
    return corta.every((x) => larga.some((y) => mismoNombreAutor(x, y)));
}
const algunaComun = (a, b) => a.some((x) => b.some((y) => mismoNombreAutor(x, y)));

// ── Nombres de autores, traductores y editoriales ─────────────────────────────────────────────────────────

/**
 * Datos legibles de cada documento para comparar ediciones: Map id → { autores: [nombres], traductores: [nombres],
 * editorial: clave de la editorial REAL o null (ePubLibre y demás no son editoriales) }.
 * `cache` (opcional, el script): { autores: Map id→nombre, editoriales: Map id→nombre } ya cargados enteros.
 */
export async function datosDeEdicion(db, docs, cache = null) {
    const idsAut = new Set(), idsEd = new Set();
    for (const d of docs) {
        for (const a of d.autores || []) idsAut.add(String(a));
        for (const c of d.contribuciones || []) if (c?.rol === 'traductor' && c.persona) idsAut.add(String(c.persona));
        if (d.editorial) idsEd.add(String(d.editorial));
    }
    const nombreAut = cache?.autores || new Map((await db.collection('autores')
        .find({ _id: { $in: [...idsAut].map((x) => new ObjectId(x)) } }, { projection: { nombre: 1 } }).toArray())
        .map((a) => [String(a._id), a.nombre]));
    const nombreEd = cache?.editoriales || new Map((await db.collection('editoriales')
        .find({ _id: { $in: [...idsEd].map((x) => new ObjectId(x)) } }, { projection: { nombre: 1 } }).toArray())
        .map((e) => [String(e._id), e.nombre]));
    const m = new Map();
    for (const d of docs) {
        const ed = d.editorial ? nombreEd.get(String(d.editorial)) : null;
        m.set(String(d._id), {
            autores: (d.autores || []).map((a) => nombreAut.get(String(a))).filter(Boolean),
            traductores: (d.contribuciones || []).filter((c) => c?.rol === 'traductor' && c.persona)
                .map((c) => nombreAut.get(String(c.persona))).filter(Boolean),
            editorial: ed ? claveUtil(ed) : null,
        });
    }
    return m;
}

// ── La regla ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * ¿Es CLÁSICO lo que tiene este grupo? Se cuenta con las fichas de la familia de SU título (el completo del grupo, o
 * el principal sin subtítulo): la familia reúne por el título antes de «:», y «Python: X» y «Python: Y» del mismo
 * autor no son ediciones de la misma obra.
 */
function clasicoDelGrupo(familia, grupo, datos) {
    const claves = new Set(grupo.map((d) => claveTituloEdicion(d.titulo)));
    const propias = familia.filter((d) => {
        const k = claveTituloEdicion(d.titulo);
        return claves.has(k) || k === claveTituloPrincipal(d.titulo, d.subtitulo);
    });
    return esObraClasica(propias, datos);
}

/** ¿Es la obra un CLÁSICO con muchas ediciones? (todas las fichas de esa obra, con sus datos). */
export function esObraClasica(familia, datos) {
    const editoriales = new Set(familia.map((d) => datos.get(String(d._id))?.editorial).filter(Boolean));
    const años = new Set(familia.map(añoEdicion).filter(Boolean));
    return editoriales.size >= MIN_EDICIONES_CLASICO || años.size >= MIN_EDICIONES_CLASICO;
}

/**
 * Dos PDF de la MISMA edición que no son dos tomos: el ESCANEO del libro impreso y su PDF electrónico (usuario 25-dic:
 * «se deben fusionar en un solo documento la edición en PDF escaneada de un libro y su versión electrónica»). No hay
 * campo que marque un escaneo, así que se mide: el mismo número de páginas (±15 %) y uno con 3+ veces más bytes por
 * página (imágenes frente a texto). Los tomos de una obra —el caso por el que existe el freno de mismo formato—
 * nacen digitales los dos y pesan por página lo mismo. Sin los tamaños (en el PC, o sin fichero), no se sabe → false.
 */
function escaneoYSuElectronico(docs, formatos, tamanos) {
    if (!tamanos || docs.length !== 2 || formatos[0] !== 'pdf' || formatos[1] !== 'pdf') return false;
    const [a, b] = docs.map((d) => ({ pag: Number(d.paginas) || 0, bytes: tamanos.get(String(d._id)) || 0 }));
    if (!a.pag || !b.pag || !a.bytes || !b.bytes) return false;
    if (Math.abs(a.pag - b.pag) > 0.15 * Math.max(a.pag, b.pag)) return false;
    const [poco, mucho] = [a.bytes / a.pag, b.bytes / b.pag].sort((x, y) => x - y);
    return mucho >= 3 * poco;
}

/**
 * ¿Es este grupo la MISMA EDICIÓN? `datos` = datosDeEdicion; `clasico` = la obra tiene muchas ediciones.
 * @returns {{ clase: 'seguro'|'revisar'|'otra-edicion', motivo: string }}
 *   · 'otra-edicion': no son la misma edición (o no se sabe y la regla del usuario dice separarlas) — no se apuntan.
 *   · 'revisar': parece la misma edición, pero algo impide unirla sola — a «Ediciones por revisar».
 */
export function clasificarMismaEdicion(docs, datos, { clasico = false, tamanos = null, creditosEdicion = null } = {}) {
    if (docs.length < 2) return { clase: 'otra-edicion', motivo: 'un solo documento' };
    if (docs.some(esPapel)) return { clase: 'otra-edicion', motivo: 'un ejemplar en papel no se une con otros' };
    const info = (d) => datos.get(String(d._id)) || { autores: [], traductores: [], editorial: null };
    // Título completo y autores: si no, no es ni la misma obra. Excepción: uno es el otro con un SUBTÍTULO añadido
    // («X» y «X: subtítulo»); se decide abajo (solo se une solo si es el mismo fichero en otro formato).
    const claves = [...new Set(docs.map((d) => claveTituloEdicion(d.titulo)))].sort((a, b) => a.length - b.length);
    const largo = claves.length === 2 ? docs.find((d) => claveTituloEdicion(d.titulo) === claves[1]) : null;
    const conSubtitulo = !!largo && claveTituloPrincipal(largo.titulo, largo.subtitulo) === claves[0];
    if (claves.length > 1 && !conSubtitulo) return { clase: 'otra-edicion', motivo: 'título distinto' };
    // Una ficha SIN autores (el EPUB de BookRags no los trae; el AZW3, sí) no contradice: vale si es la misma tirada
    // (el mismo nombre de fichero en otro formato). Las que los tienen, las mismas personas.
    const tiradaUnica = new Set(docs.map((d) => raizFichero(d.nombre_archivo))).size === 1 && raizFichero(docs[0].nombre_archivo).length >= 8;
    const conAutores = docs.filter((d) => info(d).autores.length);
    if (conAutores.length < docs.length && !tiradaUnica) return { clase: 'otra-edicion', motivo: 'autores distintos (alguna sin autores)' };
    for (let i = 1; i < conAutores.length; i++) {
        if (!mismasPersonas(info(conAutores[0]).autores, info(conAutores[i]).autores)) return { clase: 'otra-edicion', motivo: 'autores distintos' };
    }
    // Traductores: dos fichas que los tienen y no comparten ninguno son dos traducciones.
    const conTrad = docs.map((d) => info(d).traductores).filter((t) => t.length);
    for (let i = 0; i < conTrad.length; i++) {
        for (let j = i + 1; j < conTrad.length; j++) {
            if (!algunaComun(conTrad[i], conTrad[j])) return { clase: 'otra-edicion', motivo: 'traductores distintos' };
        }
    }
    // Editorial y año: los conocidos, todos iguales.
    const editoriales = new Set(docs.map((d) => info(d).editorial).filter(Boolean));
    if (editoriales.size > 1) return { clase: 'otra-edicion', motivo: 'editorial distinta' };
    // Los créditos de una nombran el ISBN de la otra como otro formato de su edición: lo dice la editorial. El año
    // guardado puede ser el de ese ISBN (el e-ISBN de EE. UU. un año después), así que no frena.
    const porCreditos = grupoEnlazadoPorCreditos(docs);
    const años = new Set(docs.map(añoEdicion).filter(Boolean));
    // …salvo que la página de CRÉDITOS de cada fichero diga la misma edición (el mismo año de primera publicación y
    // ninguna edición posterior): el año guardado es el del ISBN consultado, y la tapa dura, la rústica y el ebook de
    // una edición llevan cada uno el suyo (utils/edicion-creditos.js; «Battles of the Dark Ages», 2006 y 2009).
    const añoCreditos = años.size > 1 && !porCreditos ? mismaEdicionPorCreditos(docs, creditosEdicion, años) : null;
    if (años.size > 1 && !porCreditos && !añoCreditos) return { clase: 'otra-edicion', motivo: 'año de edición distinto' };
    // Otra edición o año escritos en el NOMBRE (aunque la ficha diga el mismo año).
    for (let i = 0; !porCreditos && i < docs.length; i++) {
        for (let j = i + 1; j < docs.length; j++) {
            if (disjuntos(edicionesDe(docs[i]), edicionesDe(docs[j]))) return { clase: 'otra-edicion', motivo: 'el nombre del fichero dice otra edición' };
            if (disjuntos(añosDelNombre(docs[i]), añosDelNombre(docs[j]))) return { clase: 'otra-edicion', motivo: 'el nombre del fichero dice otro año' };
        }
    }
    // La misma TIRADA: el mismo nombre de fichero (otro formato de la misma descarga).
    const raices = new Set(docs.map((d) => raizFichero(d.nombre_archivo)));
    const mismaTirada = raices.size === 1 && [...raices][0].length >= 8;
    const segura = mismaTirada || porCreditos;   // lo que sí dice que es la misma edición aunque falten datos
    const idiomas = new Set(docs.map(idiomaDe).filter(Boolean));
    if (idiomas.size > 1 && !segura) return { clase: 'otra-edicion', motivo: 'idioma distinto' };
    // Tomos: si alguno lleva marca de tomo, todos la misma.
    const tomos = new Set(docs.map(tomosDe));
    if (tomos.size > 1) return { clase: 'revisar', motivo: 'posibles tomos distintos de una obra (cada uno con su ISBN)' };
    // MISMO FORMATO con otro ISBN: los tomos de una obra (todos PDF) o dos ediciones; el par impreso/ebook de la misma
    // edición es un fichero de cada formato. Excepción: otra revisión del mismo ePubLibre (mismo [id]).
    const formatos = docs.map(formatoDeDoc);
    const ids = new Set(docs.map(idEpl));
    const mismoEpl = ids.size === 1 && [...ids][0] !== null;
    if (new Set(formatos).size < formatos.length && !mismoEpl && !escaneoYSuElectronico(docs, formatos, tamanos)) {
        return { clase: 'revisar', motivo: 'mismo formato con distinto ISBN (¿otro tomo u otra edición?)' };
    }
    if (conSubtitulo && !segura) return { clase: 'revisar', motivo: 'una lleva subtítulo y la otra no (¿la misma edición?)' };
    const faltan = docs.some((d) => !info(d).editorial || !añoEdicion(d));
    if (faltan && !segura) return { clase: 'revisar', motivo: 'falta la editorial o el año de alguna (no se sabe si es la misma edición)' };
    if (clasico && !segura) return { clase: 'revisar', motivo: 'obra con muchas ediciones (clásico): solo se une la misma tirada; cada edición conserva su ficha' };
    if (docs.length > MAX_EDICION) return { clase: 'revisar', motivo: `${docs.length} fichas de la misma edición: demasiadas para unirlas solas` };
    const freno = frenosDeGrupo(docs, { tamanos });
    if (freno) return freno;
    const motivo = porCreditos ? 'sus créditos nombran el otro ISBN como otro formato de la misma edición'
        : añoCreditos ? `sus créditos dicen la misma edición (publicada por primera vez en ${añoCreditos}; el año guardado es el de cada ISBN)`
        : mismaTirada ? 'misma tirada en otro formato, otro ISBN' : 'misma edición (editorial, año y autores), otro ISBN';
    return { clase: 'seguro', motivo };
}

/**
 * Parte una OBRA (todas sus fichas) en grupos candidatos a misma edición: dos fichas van juntas si tienen la misma
 * editorial y el mismo año (conocidos) o el mismo nombre de fichero. Los grupos cuyas fichas tienen TODAS el mismo
 * ISBN no salen: son de la fusión por ISBN de siempre.
 */
export function gruposDeUnaObra(familia, datos) {
    const n = familia.length;
    const padre = familia.map((_, i) => i);
    const raiz = (i) => (padre[i] === i ? i : (padre[i] = raiz(padre[i])));
    const clave = familia.map((d) => {
        const ed = datos.get(String(d._id))?.editorial, a = añoEdicion(d);
        return ed && a ? `${ed}|${a}` : null;
    });
    const fich = familia.map((d) => raizFichero(d.nombre_archivo));
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            if ((clave[i] && clave[i] === clave[j]) || (fich[i].length >= 8 && fich[i] === fich[j]) || enlazadasPorCreditos(familia[i], familia[j])) {
                padre[raiz(i)] = raiz(j);
            }
        }
    }
    const grupos = new Map();
    familia.forEach((d, i) => { const r = raiz(i); if (!grupos.has(r)) grupos.set(r, []); grupos.get(r).push(d); });
    return [...grupos.values()].filter((g) => {
        if (g.length < 2) return false;
        const isbns = new Set(g.map((d) => isbnComparable(d.isbn) || `sin-${d._id}`));
        return isbns.size > 1;
    });
}

// ── El atraso (script) ───────────────────────────────────────────────────────────────────────────────────

/**
 * Todos los grupos candidatos de la biblioteca, clasificados SIN mirar el disco (el script mide los ficheros solo de
 * los que lo necesitan). Devuelve [{ clave, docs, clasico }].
 */
export async function gruposMismaEdicion(db, { onProgreso = null } = {}) {
    const filtro = { tipo_recurso: 'libro', version_separada: { $exists: false }, formatos: { $ne: 'papel' }, nombre_archivo: { $exists: true } };
    const docs = await db.collection('biblioteca').find(filtro, { projection: PROY_EDICION }).toArray();
    const cache = {
        autores: new Map((await db.collection('autores').find({}, { projection: { nombre: 1 } }).toArray()).map((a) => [String(a._id), a.nombre])),
        editoriales: new Map((await db.collection('editoriales').find({}, { projection: { nombre: 1 } }).toArray()).map((e) => [String(e._id), e.nombre])),
    };
    const datos = await datosDeEdicion(db, docs, cache);
    const familias = new Map();
    const sinAutores = [];
    // título principal + nombre de fichero → familia (para colocar las fichas sin autores en la de su misma tirada)
    const porTirada = new Map();
    const tirada = (d) => {
        const t = claveTituloPrincipal(d.titulo, d.subtitulo), r = raizFichero(d.nombre_archivo);
        return t.length >= 4 && r.length >= 8 ? `${t}|${r}` : null;
    };
    for (const d of docs) {
        const k = claveObraEdicion(d.titulo, datos.get(String(d._id)).autores, d.subtitulo);
        if (!k) { sinAutores.push(d); continue; }
        if (!familias.has(k)) familias.set(k, []);
        familias.get(k).push(d);
        const kt = tirada(d);
        if (kt && !porTirada.has(kt)) porTirada.set(kt, k);
    }
    for (const d of sinAutores) {
        const kt = tirada(d);
        if (!kt) continue;
        const k = porTirada.get(kt) || `~${kt}`;   // con una ficha con autores de su tirada, o entre ellas
        if (!familias.has(k)) familias.set(k, []);
        familias.get(k).push(d);
    }
    const out = [];
    let i = 0;
    for (const [clave, familia] of familias) {
        if (onProgreso) onProgreso(++i, familias.size);
        if (familia.length < 2) continue;
        for (const g of gruposDeUnaObra(familia, datos)) out.push({ clave, docs: g, clasico: clasicoDelGrupo(familia, g, datos) });
    }
    return { grupos: out, datos };
}

// ── Ingesta y campaña: ¿esta ficha es la misma edición que otra ya catalogada? ─────────────────────────────

/** Las fichas de la misma OBRA que `doc` (mismo título completo y autor), por el índice de búsqueda. */
async function familiaDe(db, doc, datosDoc) {
    const k = claveObraEdicion(doc.titulo, datosDoc.autores, doc.subtitulo);
    // Sin autores: solo la misma tirada (título principal + el mismo nombre de fichero en otro formato).
    const kt = claveTituloPrincipal(doc.titulo, doc.subtitulo);
    const raiz = raizFichero(doc.nombre_archivo);
    if (!k && (kt.length < 4 || raiz.length < 8)) return null;
    const deSuFamilia = (d, autores) => {
        const kd = claveObraEdicion(d.titulo, autores, d.subtitulo);
        if (k && kd) return kd === k;
        return claveTituloPrincipal(d.titulo, d.subtitulo) === kt && raizFichero(d.nombre_archivo) === raiz;
    };
    const col = db.collection('biblioteca');
    const filtro = { _id: { $ne: doc._id }, tipo_recurso: 'libro', version_separada: { $exists: false }, formatos: { $ne: 'papel' } };
    // Candidatos: (1) el título exacto en Mongo, sin mayúsculas ni acentos (índice idx_titulo_es, collation es/1),
    //   con y sin artículo inicial («The Family Medici» / «Family Medici»); (2) el índice local FTS, el título como
    //   frase (encuentra «… : subtítulo»). Los dos: el índice puede no tener aún lo recién catalogado.
    const titulo = String(doc.titulo || '').trim();
    const sinArticulo = titulo.replace(/^(?:the|a|an|el|la|los|las|un|una|le|les|il|der|die|das)\s+|^l'/i, '');
    // También su título PRINCIPAL (sin el subtítulo tras «:»): la otra ficha puede no llevarlo.
    // …o el que queda sin su subtítulo pegado con « - » («Battles of the Dark Ages - British Battlefields…»).
    const principal = tituloSinSuSubtitulo(titulo, doc.subtitulo) || (titulo.includes(':') ? titulo.slice(0, titulo.indexOf(':')).trim() : null);
    const principalSinArt = principal ? principal.replace(/^(?:the|a|an|el|la|los|las|un|una|le|les|il|der|die|das)\s+|^l'/i, '') : null;
    const variantes = [...new Set([titulo, sinArticulo, `The ${sinArticulo}`, principal, principalSinArt, principalSinArt && `The ${principalSinArt}`].filter((x) => x && x.length >= 4))];
    const porTitulo = await col.find({ ...filtro, titulo: { $in: variantes } }, { projection: PROY_EDICION })
        .collation({ locale: 'es', strength: 1 }).limit(300).toArray();
    const ids = (await buscarEnIndice(titulo, { estricto: true, limite: 300 }).catch(() => null)) || [];
    const ya = new Set([String(doc._id), ...porTitulo.map((d) => String(d._id))]);
    const resto = ids.filter((x) => ObjectId.isValid(x) && !ya.has(String(x))).map((x) => new ObjectId(x));
    const porIndice = resto.length ? await col.find({ ...filtro, _id: { $in: resto } }, { projection: PROY_EDICION }).toArray() : [];
    // (3) Por ISBN: las fichas cuyo ISBN nombran los créditos de esta, y las que nombran en los suyos el de esta.
    const ya2 = new Set([...ya, ...porIndice.map((d) => String(d._id))]);
    const nombrados = isbnsDeSusCreditos(doc);
    const propios = isbnsPropios(doc);
    const variantesIsbn = (ks) => ks.flatMap((k) => [k, k.length === 13 && k.startsWith('978') ? isbn13a10(k) : null]).filter(Boolean);
    const porIsbn = (nombrados.length || propios.length) ? (await col.find({ ...filtro, $or: [
        ...(nombrados.length ? [{ isbn: { $in: variantesIsbn(nombrados) } }] : []),
        ...(propios.length ? [{ 'isbns_alternativos.isbn': { $in: variantesIsbn(propios) } }] : []),
    ] }, { projection: PROY_EDICION }).limit(50).toArray()).filter((d) => !ya2.has(String(d._id))) : [];
    const cand = [...porTitulo, ...porIndice, ...porIsbn];
    const datos = await datosDeEdicion(db, cand);
    datos.set(String(doc._id), datosDoc);
    const familia = [doc, ...cand.filter((d) => deSuFamilia(d, datos.get(String(d._id)).autores))];
    return { familia, datos };
}

/**
 * ¿`id` es la MISMA EDICIÓN (con otro ISBN, o sin él) de una ficha que ya existe? Si es seguro, se unen; si no
 * se sabe, se apuntan en «Ediciones por revisar» (salvo los clásicos: esos se quedan separados sin más). Nunca lanza.
 * `principalElPrevio`: la ingesta (queda la ficha que ya estaba); la campaña usa la regla general.
 */
/**
 * Solo DECIDE (no escribe nada): el grupo de misma edición de `id` y su clase, o null si no tiene compañeras.
 * @returns {Promise<null | { doc, grupo, clase, motivo, clasico }>}
 */
export async function mismaEdicionDe(db, id) {
    const col = db.collection('biblioteca');
    const doc = await col.findOne({ _id: new ObjectId(String(id)) }, { projection: PROY_EDICION });
    if (!doc || doc.tipo_recurso !== 'libro' || doc.obra || !doc.nombre_archivo || doc.version_separada || esPapel(doc)) return null;
    const datosDoc = (await datosDeEdicion(db, [doc])).get(String(doc._id));
    const fam = await familiaDe(db, doc, datosDoc);
    if (!fam || fam.familia.length < 2) return null;
    const grupo = gruposDeUnaObra(fam.familia, fam.datos).find((g) => g.some((d) => String(d._id) === String(doc._id)));
    if (!grupo) return null;
    const clasico = clasicoDelGrupo(fam.familia, grupo, fam.datos);
    const tamanos = await tamanosDe(grupo);
    let c = clasificarMismaEdicion(grupo, fam.datos, { clasico, tamanos });
    // Solo los separados por el año guardado leen sus páginas de créditos (es leer los ficheros).
    if (c.clase === 'otra-edicion' && c.motivo === 'año de edición distinto') {
        c = clasificarMismaEdicion(grupo, fam.datos, { clasico, tamanos, creditosEdicion: await edicionesDeCreditosDe(grupo) });
    }
    return { doc, grupo, clasico, ...c };
}

async function unirMismaEdicion(db, id, { principalElPrevio }) {
    try {
        const m = await mismaEdicionDe(db, id);
        if (!m || m.clase === 'otra-edicion') return null;
        const { doc, grupo, clasico } = m;
        const c = m;
        if (c.clase === 'revisar') {
            if (!clasico) await apuntarEdicionesParaRevisar(db, grupo.map((d) => d._id), c.motivo);
            return { fusionado: false, revisar: !clasico, motivo: c.motivo, porEdicion: true };
        }
        const otros = grupo.filter((d) => String(d._id) !== String(doc._id));
        const principalId = principalElPrevio
            ? [...otros].sort((a, b) => new Date(a.fecha_ingreso || 0) - new Date(b.fecha_ingreso || 0))[0]._id
            : null;
        const r = await fusionarDocumentos(db, grupo.map((d) => d._id), { principalId, porEdicion: true });
        if (!r.ok) return { fusionado: false, motivo: r.motivo, porEdicion: true };
        return { fusionado: true, principal: r.principal.id, retirados: r.retirados, motivo: c.motivo, versiones: r.versiones, porEdicion: true };
    } catch (e) {
        console.warn(`   ⚠ [misma edición] ${id}: ${e.message}`);
        return null;
    }
}

/** Ingesta (paso 5d, cuando no había otra ficha con su ISBN). `MISMA_EDICION_AL_INGERIR=0` lo desactiva. */
export async function anexarMismaEdicionEnIngesta(db, id) {
    if (process.env.MISMA_EDICION_AL_INGERIR === '0' || process.env.VERSIONES_AL_INGERIR === '0') return null;
    const r = await unirMismaEdicion(db, id, { principalElPrevio: true });
    if (r?.fusionado) r.fusionado = (r.retirados || []).includes(String(id));
    return r;
}

/** Campaña «Versiones del mismo libro» (solo cuando el atraso de misma edición ya se ha unido: `mismaEdicionAlDia`). */
export function unirMismaEdicionDeDoc(db, id) {
    return unirMismaEdicion(db, id, { principalElPrevio: false });
}

/** ¿Se ha unido ya el atraso de misma edición? (lo marca el script al acabar una pasada completa). */
export async function mismaEdicionAlDia(db) {
    const a = await db.collection('ajustes').findOne({ _id: 'versiones' }, { projection: { misma_edicion: 1 } }).catch(() => null);
    return !!a?.misma_edicion;
}
export async function marcarMismaEdicionAlDia(db, origen) {
    await db.collection('ajustes').updateOne({ _id: 'versiones' }, { $set: { misma_edicion: { fecha: new Date(), origen } } }, { upsert: true });
}

/** Añade documentos a «Ediciones por revisar» (la crea si no existe). */
export async function apuntarEdicionesParaRevisar(db, ids, motivo) {
    const sel = await db.collection('selecciones').findOne({ nombre: SELECCION_EDICIONES }, { projection: { _id: 1 } });
    if (sel) return anadirDocs(db, sel._id, ids);
    return crearSeleccion(db, {
        nombre: SELECCION_EDICIONES, docs: ids,
        descripcion: `Parecen la MISMA EDICIÓN con otro ISBN (mismo título, autores${motivo ? `; p. ej. ${motivo}` : ''}), pero no se unen solos. Ordena por título: cada grupo sale junto. Si son la misma edición, «🔗 Fusionar versiones»; si no, déjalos.`,
    });
}
