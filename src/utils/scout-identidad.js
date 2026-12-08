/**
 * SCOUT — IDENTIDAD de una unidad de biblioteca (5-dic, usuario): reconocer UNA VEZ lo que comparten sus documentos
 * para que la ingesta no tenga que deducirlo fichero a fichero.
 *
 *   · OBRA EN TOMOS («20th Century Art, 1900-10 New Ways of Seeing.pdf», «…, 1910-20 The Birth of Abstract Art.pdf»):
 *     todos los nombres empiezan por el mismo título y cada uno sigue con lo suyo. No llevan número de tomo (los
 *     distingue el periodo o el subtítulo), así que `sonTomosDeObra` no los ve. Se coteja con la BIBLIOTECA: si la
 *     obra ya está catalogada, el informe dice qué tomos ya tenemos y cuáles trae esta carpeta (los que COMPLETAN).
 *   · ANUALIDAD DE UNA REVISTA («Circuit Cellar. 2011. Magazine/246.pdf … 257.pdf»): la carpeta dice el nombre de la
 *     cabecera y el año; los ficheros son solo números. La cabecera y su ISSN se resuelven UNA vez
 *     (afinar-guias·resolverIssnCabecera: nombres → cabecera ya catalogada → Wikidata comprobado de vuelta) y van a
 *     la guía (perfil.cabecera / issn / periodo / numeracion): cada número entra luego sin identificarse por separado.
 *
 * Solo LEE (Mongo, Wikidata). Nunca crea cabeceras ni obras: eso lo hace la ingesta.
 */
import { claveTituloObra } from './obras-partidas.js';
import { periodoDeTexto, numeroDeNombre, mesesDeNombre, esTituloGenerico, capitalizarCabecera } from './revistas.js';

const RE_DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');
const sinExtension = (n) => String(n || '').replace(/\.[^.]+$/, '');
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '');

// ═══ OBRA EN TOMOS ═══════════════════════════════════════════════════════════════════════════════════════════

/**
 * El TÍTULO común de varios documentos, si todos empiezan por él y cada uno continúa con algo propio:
 * «20th Century Art, 1900-10 New Ways…» + «20th Century Art, 1910-20 The Birth…» → «20th Century Art».
 * Se corta en una frontera de palabra (o en un separador «,», «-», «:», «.»), y debe tener al menos dos palabras
 * con letras (un «Tema 1», «Capitulo» no es el título de una obra). Devuelve null si no hay tal título.
 */
export function tituloComunDeTomos(nombres) {
  const bases = [...new Set(nombres.map((n) => sinExtension(n).replace(/[_]+/g, ' ').trim()))];
  if (bases.length < 2) return null;
  // Prefijo común carácter a carácter, sin distinguir mayúsculas.
  let p = bases[0];
  for (const b of bases.slice(1)) {
    let i = 0;
    while (i < p.length && i < b.length && p[i].toLowerCase() === b[i].toLowerCase()) i++;
    p = p.slice(0, i);
  }
  // Retroceder hasta una frontera: lo que sigue en TODOS es un separador o un espacio.
  const frontera = (len) => bases.every((b) => len === b.length || /[\s,.;:\-–—(]/.test(b[len]));
  let len = p.length;
  while (len > 0 && !frontera(len)) len--;
  // «Isaac Asimov - Fundación», «Isaac Asimov - Yo, robot»: lo común tras « - » es el AUTOR, no una obra.
  if (bases.every((b) => /^\s+[-–—]\s/.test(b.slice(len)))) return null;
  let titulo = p.slice(0, len).replace(/[\s,.;:\-–—(]+$/, '').trim();
  // Un número suelto al final («Vol», «Tomo 1») no es parte del título común.
  titulo = titulo.replace(/\s+(vol(ume|umen)?|tomo|part[e]?|libro|book)\.?$/i, '').trim();
  const palabras = titulo.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (palabras.length < 2 || titulo.length < 8) return null;
  // Cada uno debe seguir con algo propio (si uno ES el título entero, es el volumen general o un duplicado).
  const restos = bases.map((b) => b.slice(len).replace(/^[\s,.;:\-–—]+/, '').trim());
  if (restos.some((r) => !r)) return null;
  if (new Set(restos.map(norm)).size !== restos.length) return null;
  return { titulo, partes: bases.map((b, i) => ({ fichero: b, resto: restos[i] })) };
}

/**
 * ¿La obra ya está en la biblioteca? Busca la obra por título (o título anterior, `titulos_alt`) y lista sus tomos
 * catalogados. Para cada fichero de esta carpeta dice si ya está (por nombre de fichero o por el resto de su
 * título) o si COMPLETA la obra. Solo lectura. `db` = la BD (o null: sin cotejo).
 * @returns {Promise<null|{obra_id, titulo, tomos_catalogados, ya_estan:string[], completan:string[]}>}
 */
export async function cotejarObraEnBiblioteca(db, titulo, partes) {
  if (!db || !titulo) return null;
  const clave = claveTituloObra(titulo);
  let obra = null;
  try {
    obra = await db.collection('obras').findOne(
      { $or: [{ titulo }, { titulos_alt: titulo }] },
      { collation: { locale: 'es', strength: 1 }, projection: { titulo: 1, total_volumenes: 1 } });
    if (!obra) {
      // Variantes del título («The 20th Century Art», puntos de nombre de fichero): por la clave de obra.
      const cand = await db.collection('obras').find(
        { titulo: { $regex: titulo.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
        { projection: { titulo: 1, titulos_alt: 1, total_volumenes: 1 } }).limit(50).toArray();
      obra = cand.find((o) => [o.titulo, ...(o.titulos_alt || [])].some((t) => claveTituloObra(t) === clave)) || null;
    }
  } catch { return null; }
  if (!obra) return null;
  const tomos = await db.collection('biblioteca').find(
    { obra: obra._id },
    { projection: { titulo: 1, volumen_titulo: 1, volumen_numero: 1, nombre_archivo: 1 } }).toArray();
  // Huella de cada tomo catalogado: su fichero y sus títulos, normalizados.
  const huellas = tomos.map((t) => [t.nombre_archivo && sinExtension(t.nombre_archivo), t.volumen_titulo, t.titulo]
    .filter(Boolean).map((x) => norm(x).replace(/[^a-z0-9]+/g, ' ').trim()));
  const ya_estan = [], completan = [];
  for (const { fichero, resto } of partes) {
    const f = norm(fichero).replace(/[^a-z0-9]+/g, ' ').trim();
    const r = norm(resto).replace(/[^a-z0-9]+/g, ' ').trim();
    const esta = huellas.some((h) => h.some((x) => x === f || (r.length >= 6 && x.includes(r))));
    (esta ? ya_estan : completan).push(fichero);
  }
  return { obra_id: String(obra._id), titulo: obra.titulo, tomos_catalogados: tomos.length, total_volumenes: obra.total_volumenes, ya_estan, completan };
}

// ═══ ANUALIDAD DE UNA REVISTA ═════════════════════════════════════════════════════════════════════════════

// Palabras que dicen «revista» en un nombre de carpeta (y que no forman parte del nombre de la cabecera).
const RE_PALABRA_REVISTA = new RegExp('\\b(magazines?|revistas?|zeitschriften?|riviste|rivista|journal\\s+issues|issues|n[uú]meros|anualidad|annual\\s+collection|full\\s+year|complete\\s+year|a[ñn]o\\s+completo)\\b', 'gi');

// Lo que añade quien sube la descarga: colección, parte, la web de origen, el formato.
const RE_RUIDO_DESCARGA = new RegExp('\\b(collections?|colecci[oó]n|part\\s*\\d+|avaxhm|avaxhome|true\\s*pdf|all|hq|pdf|ebooks?|full(?=\\s+(?:\\d{4}|collection)|\\s*$))\\b', 'gi');

/** ¿Los ficheros son solo NÚMEROS de revista («246.pdf», «07.pdf», «7-8.pdf»)? La mayoría (≥ 80 %). */
export function ficherosSonNumeros(nombres) {
  if (nombres.length < 2) return false;
  const numericos = nombres.filter((n) => numeroDeNombre(n) != null || mesesDeNombre(n) != null);
  return numericos.length >= nombres.length * 0.8;
}

// Nombres de mes (en, es, fr, de, it; completos o abreviados de 3+ letras) para reconocer «(February-March 2014)».
const RE_NOMBRE_MES = new RegExp('\\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?'
  + '|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre'
  + '|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre'
  + '|januar|februar|maerz|marz|juni|juli|oktober|dezember'
  + '|gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre)\\b', 'i');

/**
 * ¿Los ficheros son NÚMEROS FECHADOS de una misma cabecera? («Photoshop User 2014-01.pdf»,
 * «new-scientist-2013-01-05.pdf», «Kiplinger's Personal Finance 2014 01.pdf», «Nat'Images N 23 - Décembre
 * 2013-Janvier 2014.pdf», «Mother.Earth.News (April - May 2014).pdf»). Cada uno: un año + (un mes numérico pegado
 * al año o un nombre de mes), y lo que va DELANTE de la fecha —la cabecera— es el mismo en casi todos (≥ 80 %, al
 * menos 3 ficheros). Devuelve { cabecera, periodo } o null. Un año suelto no basta: «Python 2014.pdf» no es un número.
 */
export function ficherosFechados(nombres) {
  if (!nombres || nombres.length < 3) return null;
  const años = [];
  const cabeceras = new Map();   // clave normalizada → { texto, veces }
  let fechados = 0;
  for (const nombre of nombres) {
    // El año pegado a letras se separa: «Sauce Magazine-April2014.pdf», «…-August2014lr.pdf» (8-dic).
    const base = String(nombre).replace(/\.[^.]+$/, '')
      .replace(/(\p{L})(?=(19|20)\d\d(?!\d))/gu, '$1 ').replace(/(?<!\d)((?:19|20)\d\d)(?=\p{L})/gu, '$1 ');
    const plano = norm(base).replace(/[._]+/g, ' ');
    // El año suelto, o AAAAMM pegado («SkyAtNight201301.pdf»), que ya trae el mes.
    const pegado = plano.match(/(?<!\d)(19[5-9]\d|20[0-4]\d)(0[1-9]|1[0-2])(?!\d)/);
    const año = plano.match(/(?<!\d)(19[5-9]\d|20[0-4]\d)(?!\d)/) || pegado;
    if (!año) continue;
    const mesNumerico = !!pegado || new RegExp('(?<!\\d)' + año[1] + '[\\s-]+(0?[1-9]|1[0-2])(?!\\d)').test(plano);
    // O el Nº de la revista pegado al año («European_Oil_and_Gas_105_2014»): fecha suficiente para una anualidad
    // (la cabecera común de ≥ 80 % de los ficheros filtra los libros con un número suelto).
    const numeroConAño = new RegExp('(?<!\\d)#?\\d{2,4}[\\s-]+' + año[1] + '(?!\\d)|(?<!\\d)' + año[1] + '[\\s-]+#?\\d{2,4}(?!\\d)').test(plano);
    if (!mesNumerico && !numeroConAño && !RE_NOMBRE_MES.test(plano)) continue;
    // La cabecera = lo que hay antes del primer paréntesis, del primer nombre de mes, del año o de «N 23».
    // También ante el Nº suelto que precede a la fecha («Sciences_avenir_809_Juillet_2014» → «Sciences avenir»).
    const corte = Math.min(...[plano.search(/[([]/), plano.search(RE_NOMBRE_MES), plano.indexOf(año[1]), plano.search(/\b(n|no|nr|num|nº)\s*\d/),
      plano.search(/(?<=^|\s)#?\d{1,4}(?=\s)/)]
      .filter((i) => i >= 0));
    const delante = base.replace(/[._]+/g, ' ').slice(0, corte).replace(/[\s\-–,;:#]+$/, '').trim();
    const clave = palabrasDe(delante).join(' ');
    if (clave.length < 3) continue;
    fechados++;
    años.push(Number(año[1]));
    const previa = cabeceras.get(clave);
    cabeceras.set(clave, { texto: previa?.texto || delante, veces: (previa?.veces || 0) + 1 });
  }
  if (fechados < 3 || fechados < nombres.length * 0.8) return null;
  const [mayor] = [...cabeceras.values()].sort((a, b) => b.veces - a.veces);
  if (!mayor || mayor.veces < fechados * 0.8) return null;
  const desde = Math.min(...años), hasta = Math.max(...años);
  if (hasta - desde > 3) return null;   // una anualidad (o dos-tres), no un archivo de décadas mezcladas
  return { cabecera: capitalizarCabecera(mayor.texto.replace(/-+/g, ' ').replace(/\s{2,}/g, ' ')), periodo: { desde, hasta } };
}

/**
 * Cabecera, periodo y numeración que dice el nombre de la carpeta de una tirada: «Circuit Cellar. 2011. Magazine»
 * → { cabecera:'Circuit Cellar', periodo:{desde:2011,hasta:2011}, dice_revista:true }. null si no queda nombre.
 */
export function cabeceraDeCarpeta(nombreCarpeta) {
  const original = String(nombreCarpeta || '');
  const periodo = periodoDeTexto(original);
  const dice_revista = new RegExp(RE_PALABRA_REVISTA.source, 'i').test(original);
  // Los guiones como separadores de palabras («Discovery-Channel-India---2014-Full-Year-Issues-Collection») son
  // espacios cuando hay muchos; uno solo («art-ltd») se respeta.
  const separada = (original.match(/-/g) || []).length >= 3 ? original.replace(/-+/g, ' ') : original;
  let c = separada.replace(/[._]+/g, ' ')
    .replace(RE_PALABRA_REVISTA, ' ')
    // Morralla de la descarga, no del nombre (lote 26-75 y 142-341 de M:, 7-dic: «art-ltd ---Full-Year- -Collection»,
    // «Avaxhm Ispectrum Collection», «Desktop Engineering Collection part1»).
    .replace(RE_RUIDO_DESCARGA, ' ')
    .replace(/(?<!\d)(1[89]\d{2}|20\d{2})(\s*[-–]\s*(1[89]\d{2}|20\d{2}|\d{2}))?(?!\d)/g, ' ')
    .replace(/[()[\]{}]/g, ' ')
    .replace(/\s+[-–,;:]+\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–,;:]+|[\s\-–,;:]+$/g, '')
    .trim();
  if (!c || c.length < 3 || esTituloGenerico(c)) return null;
  return { cabecera: capitalizarCabecera(c), periodo, dice_revista };
}

/**
 * Identidad de una TIRADA de revista: cabecera + ISSN (resuelto una vez) + periodo + qué son los números.
 * `nombres` = ficheros de documento de la carpeta. `resolverIssn(cabecera)` = afinar-guias·resolverIssnCabecera
 * (inyectado: sin él no hay consulta de red/BD). Devuelve null si la carpeta no parece una tirada.
 */
export async function identificarTirada(nombreCarpeta, nombres, { resolverIssn = null } = {}) {
  let c = cabeceraDeCarpeta(nombreCarpeta);
  const numeros = ficherosSonNumeros(nombres);
  // Ficheros FECHADOS con la cabecera delante («Photoshop User 2014-01.pdf», «new-scientist-2013-01-05.pdf»,
  // «Mother Earth News (February-March 2014).pdf»): una anualidad igual que «01.pdf…12.pdf». Antes solo se
  // aceptaban números sueltos, y estas carpetas salían como «obra en 12 volúmenes» o «colección de 51 libros»
  // (lotes 354-746 de M:, 7-dic). La cabecera común de los ficheros manda si la carpeta tiene un nombre críptico
  // («MENfy2014» → «Mother Earth News»).
  const fechados = ficherosFechados(nombres);
  if (fechados) {
    const propia = c && palabrasDe(fechados.cabecera).join(' ').includes(palabrasDe(c.cabecera).join(' '));
    if (!c || !propia) c = { cabecera: fechados.cabecera, periodo: c?.periodo || fechados.periodo, dice_revista: c?.dice_revista || false };
    if (!c.periodo) c.periodo = fechados.periodo;
  }
  if (!c) return null;
  // Hace falta algo más que el nombre: la carpeta dice «revista»/«magazine», o lleva el año y los ficheros son
  // números, o los ficheros son números FECHADOS de una misma cabecera.
  if (!c.dice_revista && !(c.periodo && numeros) && !fechados) return null;
  const meses = nombres.filter((n) => mesesDeNombre(n) != null).length;
  // «1.pdf»…«12.pdf» en una carpeta de un año = los meses; números mayores = el nº de la revista.
  const numeracion = fechados && !numeros ? 'fecha' : !numeros ? null
    : meses === nombres.length && nombres.length <= 12 && c.periodo && c.periodo.desde === c.periodo.hasta ? 'mes' : 'numero';
  let issn = null, fuente_issn = null;
  if (resolverIssn) {
    const r = await resolverIssn(c.cabecera).catch(() => null);
    if (r?.issn) { issn = r.issn; fuente_issn = r.fuente; }
  }
  return { cabecera: c.cabecera, periodo: c.periodo, numeracion, issn, fuente_issn, numeros };
}

/** El perfil de guía de una tirada (solo los campos con valor). */
export function perfilDeTirada(t) {
  const p = { origen: 'scout', tipo_probable: 'revista', cabecera: t.cabecera, sin_coleccion: true };
  if (t.issn) p.issn = t.issn;
  if (t.periodo) p.periodo = t.periodo;
  if (t.numeracion) p.numeracion = t.numeracion;
  return p;
}

// ═══ CARPETA DE MATERIA («caja de libros de biología») ═════════════════════════════════════════════════════════

// Palabras que acompañan a una materia en un nombre de carpeta sin ser la materia.
const RUIDO_MATERIA = new Set(['books', 'book', 'ebooks', 'ebook', 'libros', 'libro', 'pdf', 'pdfs', 'collection', 'coleccion', 'library',
  'biblioteca', 'textbooks', 'texts', 'textos', 'manuals', 'manuales', 'misc', 'varios', 'various', 'and', 'y', 'de', 'of', 'the', 'en',
  'in', 'la', 'el', 'los', 'las', 'del', 'on', 'sobre', 'general', 'generales', 'theoretical', 'teorica', 'teoricas', 'sciences', 'ciencias',
  'science', 'ciencia', 'other', 'otras', 'otros']);
/** Raíz corta de una palabra (plural y terminaciones: «biology»/«biological»/«biología» → «biolog»). */
const palabrasMateria = (s) => palabrasDe(s).filter((w) => !RUIDO_MATERIA.has(w) && !/^\d+$/.test(w));
/**
 * ¿Dos palabras son la misma materia? Un prefijo común que solo deja fuera la terminación Y longitudes parecidas (≤ 3 letras de diferencia:
 * «biology»/«biological»/«biología»). Solo la raíz casaba «AsterixObCollection» con «Astéridas» (CDU 561.9) y
 * «electrici1ty» con «Electrochemistry» (544.6) — re-pasada de M:, 7-dic.
 */
const mismaMateria = (a, b) => {
  // Prefijo común que cubre la palabra salvo una terminación de ≤ 3 letras (y al menos 6).
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i >= Math.max(6, Math.min(a.length, b.length) - 3) && Math.abs(a.length - b.length) <= 3;
};
let resumenUdc = null;   // caché: [{ codigo, frases: [[raíces]] }]

/**
 * ¿El nombre de la carpeta es una MATERIA de la CDU? («Differential Equations Books» → 517.9 «Ecuaciones
 * diferenciales…»; «Biología» → 57). Sin IA: se busca en el UDC Summary (colección `udc_summary`) una frase de su
 * título (en español o en inglés, partido por los puntos) con EXACTAMENTE las mismas palabras significativas que el
 * nombre. Entre varias, la más general (código más corto). Devuelve { cdu, titulo } o null.
 *
 * Es una pista ORIENTATIVA para la ingesta (perfil.materia_cdu): solo rellena una CDU vacía o la precisa dentro de la
 * misma rama; si el libro dice otra cosa (la biografía de Newton entre los libros de ecuaciones), gana el libro.
 */
export async function materiaDeCarpeta(db, nombreCarpeta) {
  if (!db) return null;
  // Un nombre de PERSONA no es una materia (seco de M:, 6-dic: «Perry_ S. D_» —S. D. Perry, novelista— casó con
  // «perry», la sidra de pera, y sus 7 novelas iban a la CDU 663.3). Una inicial suelta («S.», «D_», «J R R»)
  // delata un autor; «A», «I», «Y», «O», «E», «U» sin punto son palabras («A Physics…», «Historia y…»).
  if (/(^|[\s,-])(\p{Lu}[._]|[B-DF-HJ-NP-TV-XZ](\s|$))/u.test(String(nombreCarpeta || ''))) return null;
  const buscadas = [...new Set(palabrasMateria(String(nombreCarpeta || '').replace(/[._]+/g, ' ')))];
  if (!buscadas.length || buscadas.length > 5) return null;
  if (!resumenUdc) {
    try {
      const filas = await db.collection('udc_summary').find(
        { codigo: /^\d/ }, { projection: { codigo: 1, 'es.titulo': 1, 'en.titulo': 1 } }).toArray();
      resumenUdc = filas.map((f) => ({
        codigo: f.codigo,
        titulo: f.es?.titulo || f.en?.titulo,
        unica: String(f.es?.titulo || f.en?.titulo || '').split(/\.\s+|;\s+/).filter(Boolean).length === 1,
        frases: [f.es?.titulo, f.en?.titulo].filter(Boolean)
          .flatMap((t) => t.split(/\.\s+|;\s+/)).map((fr) => [...new Set(palabrasMateria(fr))]).filter((p) => p.length),
      }));
    } catch { return null; }
  }
  const iguales = (a, b) => a.length === b.length && a.every((w) => b.some((x) => mismaMateria(w, x)));
  const casan = resumenUdc.filter((u) => u.frases.some((fr) => iguales(fr, buscadas)));
  if (!casan.length) return null;
  // Primero la entrada cuyo título ENTERO es esa materia («51 Mathematics» antes que «5 Mathematics. Natural
  // sciences»); entre iguales, la más general (código más corto).
  const entera = (u) => (u.unica ? 0 : 1);
  casan.sort((a, b) => entera(a) - entera(b) || a.codigo.length - b.codigo.length);
  return { cdu: casan[0].codigo, titulo: casan[0].titulo };
}

// ═══ COLECCIÓN DE LIBROS ════════════════════════════════════════════════════════════════════════════════════

// Palabras que dicen «colección» en un nombre de carpeta y no forman parte del nombre de la colección.
const RE_PALABRA_COLECCION = /\b(colecci[oó]n|collection|collezione|sammlung|cole[cç][aã]o|serie|series|saga|biblioteca\s+de|libros\s+de|books)\b/gi;
const palabrasDe = (s) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w.length > 1);

/**
 * ¿Una COLECCIÓN de libros? El nombre de la carpeta lo dice («Collection osez», «Colección Austral») o la
 * mayoría de los ficheros empiezan por la misma palabra que es su nombre («Osez - Le Bondage», «Osez la fessée»).
 * Devuelve { nombre, por } o null.
 */
// LOTES de descarga, no colecciones editoriales: «Computer Programming Internet Collection Part 1» (147 libros de
// cien editoriales), «Mega Pack», «Bundle», «eBooks Collection». Su nombre dice «Collection» pero lo que agrupa es
// el ripeador; como colección en el catálogo serían ruido (M:, 8-dic). Se reconocen por la numeración de la tanda
// («Part 1», «Vol 3», «CD2»…) detrás de «Collection», o por las palabras de lote.
const RE_LOTE_DESCARGA = /\b(collection|colecci[oó]n|pack|bundle)\b.*\b(part|parte|vol(ume)?|cd|dvd|disc|disco)\s*\d+\s*$|\b(mega\s*pack|megapack|bundle|ebooks?\s+collection|books\s+collection|torrent|aio|all\s+in\s+one)\b/i;
export const esLoteDeDescarga = (nombre) => RE_LOTE_DESCARGA.test(String(nombre || '').replace(/[._]+/g, ' '));

export function coleccionDeCarpeta(nombreCarpeta, nombres) {
  const original = String(nombreCarpeta || '');
  if (esLoteDeDescarga(original)) return null;
  const dice = new RegExp(RE_PALABRA_COLECCION.source, 'i').test(original);
  const nombre = original.replace(/[._]+/g, ' ').replace(RE_PALABRA_COLECCION, ' ').replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–,;:]+|[\s\-–,;:]+$/g, '').trim();
  if (!nombre || nombre.length < 2) return null;
  // ¿Los ficheros llevan el nombre de la colección delante?
  const clave = palabrasDe(nombre).join(' ');
  const conNombre = nombres.filter((n) => palabrasDe(sinExtension(n)).join(' ').startsWith(clave)).length;
  const prefijados = nombres.length >= 3 && conNombre >= nombres.length * 0.6;
  if (!dice && !prefijados) return null;
  return { nombre: nombre.length <= 3 ? nombre : nombre[0].toUpperCase() + nombre.slice(1), por: dice ? 'nombre de la carpeta' : 'prefijo de los ficheros', conNombre };
}

// Principios de título GENÉRICOS: «Encyclopedia of …», «Introduction to …», «Handbook of …» empiezan cien libros
// sin relación; 204 PDF de «Encyclopedias» con «Encyclopedia of» delante no son la colección «Encyclopedia of»
// (M:, 8-dic). Una frase de PRINCIPIO hecha solo de estas palabras no es una serie.
const PALABRAS_INICIO_GENERICO = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'in', 'on', 'for', 'de', 'del', 'la', 'el', 'los', 'las', 'a',
  'encyclopedia', 'encyclopaedia', 'enciclopedia', 'introduction', 'introduccion', 'handbook', 'manual', 'dictionary', 'diccionario',
  'history', 'historia', 'guide', 'guia', 'principles', 'principios', 'fundamentals', 'fundamentos', 'elements', 'essentials',
  'complete', 'companion', 'oxford', 'cambridge', 'art', 'science', 'theory', 'practical', 'modern', 'advanced', 'basic', 'beginning',
  'learning', 'mastering', 'programming', 'study', 'studies', 'atlas', 'world', 'new', 'illustrated']);
const esInicioGenerico = (frase) => frase.split(' ').every((w) => PALABRAS_INICIO_GENERICO.has(w));

// Coletillas que repiten muchos ficheros sin ser una serie: edición, formato, ripeador…
const RE_COLETILLA_NO_SERIE = /^(\d+(st|nd|rd|th)?\s+)?(ed|edition|edicion|ebook|e book|pdf|epub|mobi|retail|scan|ocr|true|vol|volume|tomo|by|www|com|org|net)\b|\b(edition|edicion|ebook|pdf|epub|retail|ocr|com|org|net)$/;

/**
 * COLECCIÓN entre documentos SUELTOS del mismo nivel (usuario, 5-dic: seis PDF en la raíz «Woodworker's Guide to
 * Carving Straight Talk for Today's Woodworker.PDF», «… to Joinery Straight Talk…», «Woodworking Machines Straight
 * Talk…» → «ha fallado en identificarlos como una colección»). El nombre de la serie va como COLETILLA común al final
 * (o, menos a menudo, delante): ≥ 2 palabras y ≥ 8 letras, en ≥ 3 ficheros, y no una coletilla de edición/formato.
 * Devuelve [{ nombre, miembros:[nombre de fichero], por:'final'|'principio' }] (la frase más larga y con más
 * ficheros primero; cada fichero en un solo grupo).
 */
export function coleccionesEntreSueltos(nombres) {
  const trozos = (n) => sinExtension(n).replace(/[._]+/g, ' ').split(/\s+/).filter(Boolean);
  const candidatas = new Map();   // «final|palabras normalizadas» → { por, k, ficheros:Set, ejemplo }
  for (const n of nombres) {
    const t = trozos(n);
    const p = t.map((w) => palabrasDe(w).join(''));
    for (let k = 2; k <= Math.min(8, t.length - 1); k++) {   // siempre queda al menos una palabra propia
      for (const por of ['final', 'principio']) {
        const sel = por === 'final' ? p.slice(-k) : p.slice(0, k);
        if (sel.some((w) => !w)) continue;
        const clave = `${por}|${sel.join(' ')}`;
        if (!candidatas.has(clave)) candidatas.set(clave, { por, k, ficheros: new Set(), ejemplo: (por === 'final' ? t.slice(-k) : t.slice(0, k)).join(' ') });
        candidatas.get(clave).ficheros.add(n);
      }
    }
  }
  const validas = [...candidatas.entries()]
    .map(([clave, c]) => ({ ...c, frase: clave.split('|')[1] }))
    .filter((c) => c.ficheros.size >= 3 && c.frase.replace(/[^a-z]/g, '').length >= 8 && !RE_COLETILLA_NO_SERIE.test(c.frase))
    .filter((c) => !(c.por === 'principio' && esInicioGenerico(c.frase)))
    // Una frase de PRINCIPIO que acaba antes de « - » es casi siempre un AUTOR («Stephen King - …»), no una serie.
    .filter((c) => c.por === 'final' || ![...c.ficheros].some((f) => new RegExp(`^${c.ejemplo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-–]`, 'i').test(sinExtension(f).replace(/[._]+/g, ' '))))
    .sort((a, b) => b.k - a.k || b.ficheros.size - a.ficheros.size);
  const usados = new Set();
  const grupos = [];
  for (const c of validas) {
    const libres = [...c.ficheros].filter((f) => !usados.has(f));
    if (libres.length < 3 || libres.length < c.ficheros.size * 0.75) continue;   // la frase larga ya repartió casi todo
    libres.forEach((f) => usados.add(f));
    grupos.push({ nombre: c.ejemplo.replace(/^[\s\-–,;:]+|[\s\-–,;:]+$/g, ''), miembros: libres, por: c.por });
  }
  return grupos;
}

/**
 * ¿La colección ya está en la biblioteca? Busca la colección de LIBROS por nombre (sin mayúsculas ni acentos) y
 * dice, de cada fichero de la carpeta, si ya está (por nombre de fichero o porque su título casa con el de un
 * miembro) o si es NUEVO para la colección. Solo lectura.
 */
export async function cotejarColeccionEnBiblioteca(db, nombre, ficheros) {
  if (!db || !nombre) return null;
  let col = null;
  try {
    col = await db.collection('colecciones').findOne(
      { nombre, tipo: { $ne: 'revista' } },
      { collation: { locale: 'es', strength: 1 }, projection: { nombre: 1 } });
  } catch { return null; }
  if (!col) return null;
  const miembros = await db.collection('biblioteca').find(
    { coleccion: col._id }, { projection: { titulo: 1, nombre_archivo: 1 } }).toArray();
  const claveCol = palabrasDe(col.nombre);
  // Palabras propias de un título (sin el nombre de la colección delante, que lo comparten todos).
  const propias = (s) => { const p = palabrasDe(s); let i = 0; while (i < claveCol.length && p[i] === claveCol[i]) i++; return p.slice(i); };
  // «Compacto» = solo letras y cifras, sin espacios: casa títulos pegados («Osezlamasturbationfminine») con nombres
  // de codificación rota («Osez la masturbation f+®minine» → la «é» se pierde igual en los dos).
  const compacto = (s) => norm(s).replace(/[^a-z0-9]+/g, '');
  const huellas = miembros.map((m) => ({
    archivo: m.nombre_archivo ? palabrasDe(sinExtension(m.nombre_archivo)).join(' ') : null,
    titulo: propias(m.titulo || ''),
    compactos: [m.titulo, m.nombre_archivo && sinExtension(m.nombre_archivo)].filter(Boolean).map(compacto),
  }));
  const ya_estan = [], nuevos = [];
  for (const f of ficheros) {
    const pa = palabrasDe(sinExtension(f)).join(' ');
    const pc = compacto(sinExtension(f));
    const pt = propias(sinExtension(f)).filter((w) => w.length > 2);
    const esta = huellas.some((h) => h.archivo === pa || (pc.length >= 10 && h.compactos.includes(pc)) || (pt.length && h.titulo.length
      && pt.filter((w) => h.titulo.includes(w)).length >= Math.max(1, Math.ceil(pt.length * 0.7))));
    (esta ? ya_estan : nuevos).push(f);
  }
  return { coleccion_id: String(col._id), nombre: col.nombre, miembros: miembros.length, ya_estan, nuevos };
}

// ═══ NÚMEROS DE REVISTA SIN NOMBRE («1401.pdf» … «1412.pdf») ════════════════════════════════════════════════

/**
 * ¿Los nombres son FECHAS AAMM («1401.pdf» = enero de 2014)? Todos, al menos 3, con meses 01-12 y un solo siglo.
 * Devuelve [{ nombre, anio, mes }] ordenados, o null. Un «1405.pdf» suelto es ambiguo (¿nº 1405?): por eso se piden
 * todos y varios.
 */
export function numerosAAMM(nombres) {
  if (nombres.length < 3) return null;
  const actual = new Date().getFullYear() % 100;
  const out = [];
  for (const nombre of nombres) {
    const m = sinExtension(nombre).match(/^(\d{2})(0[1-9]|1[0-2])$/);
    if (!m) return null;
    const yy = Number(m[1]);
    out.push({ nombre, anio: yy <= actual + 1 ? 2000 + yy : 1900 + yy, mes: Number(m[2]) });
  }
  if (new Set(out.map((x) => `${x.anio}-${x.mes}`)).size !== out.length) return null;
  return out.sort((a, b) => a.anio - b.anio || a.mes - b.mes);
}

// Palabras genéricas que acompañan al nombre de una cabecera catalogada y no se imprimen en la portada.
const RE_GENERICO_CABECERA = /\b(magazine|revista|zeitschrift|rivista|journal|edici[oó]n\s+espa[ñn]ola|spanish\s+edition)\b/gi;
let cabecerasCatalogadas = null;   // caché: [{ nombre, issn, clave }]

/**
 * ¿Qué CABECERA ya catalogada es este número? Se busca en el texto de su portada (las primeras páginas): primero un
 * ISSN que tenga una cabecera; si no, el NOMBRE de una cabecera (sin «Magazine»/«Revista», que la portada no
 * imprime), como palabras enteras y de al menos 6 letras; entre varias, la de nombre más largo («Scientific American
 * Mind» gana a «Scientific American» si lo pone). Solo lectura. Devuelve { cabecera, issn, por } o null.
 */
export async function cabeceraEnTexto(db, texto) {
  if (!db || !texto) return null;
  if (!cabecerasCatalogadas) {
    try {
      const filas = await db.collection('colecciones').find({ tipo: 'revista' }, { projection: { nombre: 1, issn: 1 } }).toArray();
      cabecerasCatalogadas = filas.map((f) => ({
        nombre: f.nombre, issn: f.issn || null,
        clave: palabrasDe(String(f.nombre || '').replace(RE_GENERICO_CABECERA, ' ')).join(' '),
      })).filter((f) => f.clave.replace(/\s/g, '').length >= 6);
    } catch { return null; }
  }
  // 1) ISSN impreso.
  for (const m of String(texto).matchAll(/\bISSN[:\s]*(\d{4})\s*[-–]?\s*(\d{3}[\dXx])\b/g)) {
    const issn = `${m[1]}-${m[2].toUpperCase()}`;
    const c = cabecerasCatalogadas.find((x) => x.issn === issn);
    if (c) return { cabecera: c.nombre, issn, por: `ISSN ${issn} impreso` };
  }
  // 2) El nombre. El texto en palabras, y también «pegado» (ScientificAmerican.com).
  const enPalabras = ` ${palabrasDe(texto).join(' ')} `;
  const pegado = enPalabras.replace(/\s/g, '');
  const casan = cabecerasCatalogadas.filter((c) => enPalabras.includes(` ${c.clave} `) || (c.clave.length >= 10 && pegado.includes(c.clave.replace(/\s/g, ''))));
  if (!casan.length) return null;
  casan.sort((a, b) => b.clave.length - a.clave.length || (b.issn ? 1 : 0) - (a.issn ? 1 : 0));
  return { cabecera: casan[0].nombre, issn: casan[0].issn, por: 'nombre en la portada' };
}

