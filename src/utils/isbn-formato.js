/**
 * ¿DE QUÉ FORMATO ES UN ISBN? — puro, sin red ni disco.
 *
 * Una editorial da un ISBN a cada formato de la misma edición: tapa dura, rústica, ebook (y a veces uno por
 * formato electrónico: PDF, EPUB, Kindle). La página de créditos lo dice entre paréntesis — «ISBN 978-1-138-74352-6
 * (hbk)», «ISBN 978-1-351-58368-8 (ebk)» — y el lector guarda esa etiqueta en `isbns_alternativos[].rol` /
 * `.etiqueta` (multivolumen·extraerISBNsConRol). Medido 25-dic: 18.827 fichas digitales con ISBN alternativos y más
 * de 200 grafías distintas de la etiqueta («ebk», «E-PDF», «Adobe eReader Format», «mobi (Kindle», «pbk. : alk.
 * paper»…). El Fichero (OpenLibrary/BNE) no lo sabe: su `tipo_documento` viene vacío.
 *
 * Lo usan fusionar-versiones·isbnDeLaEdicion (qué ISBN queda al unir la misma edición: el del ebook antes que el
 * del papel, regla del usuario 25-dic), y la ingesta y «Extraer ISBN» (lector-pdf, orquestador·EPUB, isbn-archivo:
 * isbnsDeCreditos + elegirIsbnDeCreditos, abajo) y scripts/isbn-de-creditos.js para lo ya catalogado.
 */
import { validarISBN, isbn10a13 } from './identificadores.js';

/** ISBN → clave comparable (el de 10 y el de 13 cifras de un mismo libro dan la misma). */
const comparableDefecto = (v) => { const x = v ? validarISBN(v) : null; return x ? (isbn10a13(x) || x) : null; };

/**
 * El ISBN elegido, en su forma de 13 cifras: los créditos antiguos lo imprimen de 10 («0-203-40535-8 (Master e-book
 * ISBN)», 304 de los 4.318 del seco del 25-dic), y la ficha lo lleva mejor de 13 (es el que dan las fuentes y el que
 * se ve en la ficha). 10 y 13 son el mismo número para todas las comparaciones (y la búsqueda prueba los dos).
 */
const enTrece = (v) => { const x = v ? validarISBN(v) : null; return x ? (isbn10a13(x) || x) : v; };

// Etiquetas de un TOMO o del CONJUNTO: su ISBN no es el de este libro sea cual sea el formato («Vol II, ebk»).
const RE_TOMO_O_SET = /\b(?:vol(?:ume)?s?|tomo|band)\b[.,]?\s*(?:[0-9]{1,3}|[ivxlcdm]{1,7})\b|\bv\.\s*\d|\bset\b|\bobra\b/i;
const RE_EBOOK = /\be[- ]?books?|\bebk\b|electr[oó]nic|digital|online|\bweb\b|e-?isbn|\be[- ]?pdf\b|\bu?pdf\b|\be[- ]?pub\b|\bmobi\b|kindle|\bprc\b|\bazw3?\b|adobe|glassbook|\bobook\b|e-?reader/i;
const RE_PAPEL = /hard\s*(?:cover|back)|\bhbk\b|\bhb\b|\bhc\b|cloth|\bcl\b|cased|\bcsd\b|paper\s*back|\bpaper\b|\bpbk\b|\bpb\b|soft\s*cover|trade\s*paper|\bppr\b|r[uú]stica|tapa|print|\bpapel\b|impres[oa]|library\s*binding|alk(?:aline)?\.?\s*paper|acid-free/i;

/**
 * 'ebook' | 'papel' | null para una entrada de ISBN con rol ({ rol, etiqueta }). null = no se sabe o es de un
 * tomo / del conjunto.
 */
export function formatoDeIsbn(entrada) {
    const rol = String(entrada?.rol || '');
    const etiqueta = String(entrada?.etiqueta || '');
    if (rol === 'obra' || rol === 'volumen') return null;
    const texto = `${rol} ${etiqueta}`;
    if (RE_TOMO_O_SET.test(texto)) return null;
    // «electronic : alk. paper» (sic, en algún CIP): manda lo electrónico.
    if (rol === 'ebook' || RE_EBOOK.test(texto)) return 'ebook';
    if (rol === 'tapa_dura' || rol === 'tapa_blanda' || RE_PAPEL.test(texto)) return 'papel';
    return null;
}

/**
 * De las fichas `docs`, el formato que sus créditos atribuyen a cada ISBN: Map(isbnComparable → 'ebook'|'papel').
 * Un ISBN que unos créditos llaman ebook y otros papel no se apunta (no se sabe).
 * @param comparable  función ISBN → clave comparable (13 cifras)
 */
export function formatosDeIsbnsDe(docs, comparable) {
    const vistos = new Map();
    for (const d of docs || []) {
        for (const a of d?.isbns_alternativos || []) {
            if (a?.fuente && a.fuente !== 'cip' && a.fuente !== 'manual') continue;
            const k = comparable(a?.isbn);
            const f = k ? formatoDeIsbn(a) : null;
            if (!f) continue;
            if (!vistos.has(k)) vistos.set(k, f);
            else if (vistos.get(k) !== f) vistos.set(k, 'dudoso');
        }
    }
    for (const [k, f] of vistos) if (f === 'dudoso') vistos.delete(k);
    return vistos;
}

// ── La PÁGINA DE CRÉDITOS del propio fichero ────────────────────────────────────────────────────────────────
//
// Regla del usuario (25-dic): «un ISBN extraído directamente de una página de créditos debe prevalecer» — sobre el
// del nombre del fichero, el de los metadatos (OPF/EXTH/info-dict) y el de una autoridad. Y, de los que lista, el de
// la EDICIÓN ELECTRÓNICA de su mismo formato; si no hay, el del papel antes que ninguno (un PDF que es el escaneo de
// un libro impreso solo tiene esos).

/** Formato electrónico concreto de una etiqueta: 'pdf' | 'epub' | 'mobi' | null (ebook sin más, o papel). */
export function subformatoDeEtiqueta(texto) {
    const t = String(texto || '');
    if (/\be[- ]?pub\b/i.test(t)) return 'epub';
    if (/\bmobi\b|kindle|\bprc\b|\bazw3?\b/i.test(t)) return 'mobi';
    if (/\bu?pdf\b|\be[- ]?pdf\b|adobe/i.test(t)) return 'pdf';
    return null;
}

/** Formato electrónico de un FICHERO por su extensión o su formato de ficha: 'pdf' | 'epub' | 'mobi' | null. */
export function subformatoDeFichero(nombreOFormato) {
    const x = String(nombreOFormato || '').toLowerCase().replace(/^.*\./, '');
    if (x === 'pdf') return 'pdf';
    if (x === 'epub') return 'epub';
    if (['mobi', 'azw', 'azw3', 'prc', 'kfx'].includes(x)) return 'mobi';
    return null;
}

// Señales de la página de CRÉDITOS (copyright): un ISBN se toma por «de los créditos» solo cerca de una de ellas.
const RE_SENAL_CREDITOS = /©|\(c\)\s*(?:19|20)\d\d|copyright|all rights reserved|(?:todos los )?derechos reservados|reservados todos|dep[oó]sito legal|printed in|impreso en|first published|primera edici[oó]n|published by|publicado por|cataloging|catalogaci[oó]n|library of congress|british library|edition published|edici[oó]n:/gi;
// …y NO tras una lista de OTROS libros («Also available», «Other titles in this series»).
const RE_OTROS_LIBROS = /also (?:available|by|in this series|published|of interest)|other (?:titles|books|volumes)|(?:titles|books) in (?:the|this) series|(?:of )?related (?:interest|titles)|recent titles|otros t[ií]tulos|del mismo autor|de la misma colecci[oó]n|in the same series|available from|forthcoming|de pr[oó]xima aparici[oó]n/gi;
const VENTANA_CREDITOS = 1500;
const MAX_CREDITOS = 6;   // más ISBN que esto junto a los créditos = una lista de otros títulos
// Etiqueta que va DETRÁS del número sin paréntesis: «ISBN 978-0-19-… hbk», «ISBN 978-… (ebook)».
const RE_SUFIJO = /^[ \t]*(?:\(([^)]{1,40})\)|[-–:,]?[ \t]*(e-?book|ebk|e-?pub|u?pdf|e-?pdf|mobi|kindle|print|paperback|hardback|hardcover|cloth|pbk|hbk|electronic|digital|online|papel|impreso|r[uú]stica)\b\.?(?![ \t]*(?:edition|edici[oó]n|isbn|version|versi[oó]n|format|formato)\b|[ \t]*:))/i;
const RE_ETIQUETA_DETRAS = /^[ \t]*((?:[a-z][\w.\-]*[ \t]+){1,4}?)ISBN(?=[ \t]+(?:e-?)?ISBN\b)/i;
const RE_NUMERO = /((?:97[89][-\s]?)?(?:[0-9][-\s.]?){9}[0-9Xx])(?![0-9])/y;   // «0 14 30.3603 3» (Penguin)
const RE_GUIONES_CRED = /[‐-―−]/g;

/**
 * Los ISBN de la página de CRÉDITOS de un texto (el frente de un PDF, las primeras páginas de un EPUB), en orden, con
 * lo que dice su etiqueta, delante o detrás del número: «ISBN 978-… (pbk)», «ISBN-13 (electronic): 978-…»
 * (Apress/Springer), «eBook ISBN: 978-…», «ISBN ebook: 978-…», «e-ISBN 978-…», «Print ISBN 978-…».
 * Solo los que están cerca de una señal de copyright y no tras una lista de otros libros.
 * @returns {Array<{isbn, etiqueta, formato: 'ebook'|'papel'|null, sub: 'pdf'|'epub'|'mobi'|null, tomo: boolean}>}
 */
export function isbnsDeCreditos(texto, validar = validarISBN) {
    const t = String(texto || '').replace(RE_GUIONES_CRED, '-');
    if (!t) return [];
    const senales = [...t.matchAll(RE_SENAL_CREDITOS)].map((m) => m.index);
    if (!senales.length) return [];
    const otros = [...t.matchAll(RE_OTROS_LIBROS)].map((m) => m.index);
    const out = [];
    const vistos = new Map();   // isbn → entrada de `out` (para juntar sus etiquetas)
    let fin = 0;   // fin de lo ya consumido (número + su etiqueta): el prefijo del siguiente empieza aquí
    for (const m of t.matchAll(/\b(e-?)?ISBN(?:-1[03])?\b/gi)) {
        const pos = m.index;
        if (pos < fin) continue;
        if (!senales.some((s) => Math.abs(s - pos) <= VENTANA_CREDITOS)) continue;
        if (otros.some((o) => o < pos && pos - o <= 600)) continue;
        // Entre la palabra ISBN y el número: «(electronic):», « ebook:», «:», «-13:»…
        let i = pos + m[0].length;
        const entre = t.slice(i, i + 50).match(/^\s*(?:\(([^)]{1,30})\))?\s*([a-záéíóúñ.\- ]{0,20}?)\s*[:#]?\s*(?=[0-9])/i);
        i += entre ? entre[0].length : 0;
        RE_NUMERO.lastIndex = i;
        const n = RE_NUMERO.exec(t);
        if (!n) continue;
        const limpio = n[1].replace(/[^0-9Xx]/g, '');
        const isbn = validar ? validar(limpio) : limpio;
        let finNumero = n.index + n[0].length;
        const suf = t.slice(finNumero, finNumero + 50).match(RE_SUFIJO);
        if (suf) finNumero += suf[0].length;
        // Etiqueta DETRÁS que acaba en «ISBN» justo antes de otro «ISBN» (Taylor & Francis: «ISBN 0-203-40535-8 Master
        // e-book ISBN ISBN 0-203-71359-1 (Adobe eReader Format)»): es de ESTE número, no prefijo del siguiente.
        const doble = suf ? null : t.slice(finNumero, finNumero + 50).match(RE_ETIQUETA_DETRAS);
        if (doble) finNumero += doble[0].length;
        // Prefijo en la misma línea, desde lo último consumido: «eBook ISBN», «Print ISBN», «ISBN papel». Se corta en el
        // último separador («|», «—», «;», «)», «. »): lo de antes es de otra cosa («…references and index.»).
        const desde = Math.max(fin, t.lastIndexOf('\n', pos) + 1, pos - 30);
        // Y se queda solo con las palabras finales: lo que lleve cifras delante es catalogación (Stanford:
        // «346.7304'8-dc23 2014028756 electronic» → «electronic»).
        const prefijo = t.slice(desde, pos).split(/[|;—–)]|\.\s/).pop().replace(/^.*\d/s, '');
        fin = finNumero;
        if (!isbn) continue;
        const etiqueta = [m[1] ? 'e-ISBN' : '', prefijo, entre?.[1], entre?.[2], suf?.[1], suf?.[2], doble?.[1]]
            .map((x) => String(x || '').trim()).filter(Boolean).join(' ').slice(0, 60);
        // El mismo ISBN puede salir varias veces con etiquetas distintas (Oxbow: «(digital)» y luego «(epub)»): se
        // juntan todas.
        if (vistos.has(isbn)) {
            const e = vistos.get(isbn);
            if (etiqueta && !e.partes.includes(etiqueta)) e.partes.push(etiqueta);
        } else {
            const e = { isbn, partes: etiqueta ? [etiqueta] : [] };
            vistos.set(isbn, e);
            out.push(e);
        }
    }
    const entradas = out.map(({ isbn, partes }) => {
        const etiqueta = partes.join(' | ').slice(0, 80) || null;
        const tomo = RE_TOMO_O_SET.test(etiqueta || '');
        const porParte = partes.map((x) => (/^e-ISBN/.test(x) ? 'ebook' : formatoDeIsbn({ etiqueta: x }))).filter(Boolean);
        // Unas partes dicen ebook y otras papel: no se sabe. Si alguna lo dice y ninguna lo contradice, eso.
        const formato = tomo ? null : new Set(porParte).size === 1 ? porParte[0] : null;
        const sub = formato === 'ebook' ? (partes.map(subformatoDeEtiqueta).find(Boolean) || null) : null;
        return { isbn, etiqueta, formato, sub, tomo, ajeno: partes.length > 0 && partes.every((x) => x.includes('•')) };
    });
    // Una LISTA de otros títulos junto a los créditos (Oxbow: «Deer and People • ISBN 978-…», una docena) no es de
    // este libro: con más de MAX_CREDITOS ISBN solo se quedan los que dicen su formato (papel / electrónico), y nunca
    // los que solo llevan «•» (separador de catálogo).
    const propias = entradas.filter((e) => !e.ajeno);
    const lista = propias.length > MAX_CREDITOS ? propias.filter((e) => e.formato || e.tomo) : propias;
    return lista.map(({ ajeno, ...e }) => e);
}

/**
 * De los ISBN de la página de créditos, el que debe llevar ESTE fichero (de formato `sub`: 'pdf'|'epub'|'mobi'),
 * o null si se queda el `actual`:
 *   1. el de la edición electrónica de SU formato («(PDF)» para un PDF, «(EPUB)» para un EPUB, «(Kindle)» para un
 *      MOBI/AZW);
 *   2. el de la edición electrónica sin más («(ebook)», «eISBN»);
 *   3. si el actual está en los créditos, se queda (es de este libro);
 *   4. SOLO si no hay ISBN actual: otro electrónico (el del EPUB para un PDF que no tiene uno propio) y, si no hay,
 *      el primero del papel (un escaneo de un libro impreso), antes que dejarlo sin ISBN.
 * Con algún ISBN de TOMO o del conjunto en los créditos, nada (lo decide la lógica de tomos: isbn-archivo·isbnSegunRol).
 * @param comparable función ISBN → clave comparable (10 y 13 iguales; por defecto la de identificadores)
 * @returns {{ isbn, motivo }|null}
 */
export function elegirIsbnDeCreditos(creditos, sub, actual, comparable = comparableDefecto) {
    const lista = (creditos || []).filter((c) => c?.isbn);
    if (!lista.length || lista.some((c) => c.tomo)) return null;
    const kActual = actual ? comparable(actual) : null;
    const esActual = (c) => kActual && comparable(c.isbn) === kActual;
    const elegir = (grupo, motivo) => {
        if (!grupo.length) return undefined;
        if (grupo.some(esActual)) return null;
        return { isbn: enTrece(grupo[0].isbn), motivo };
    };
    const nombreSub = { pdf: 'PDF', epub: 'EPUB', mobi: 'Kindle/MOBI' }[sub] || null;
    const pasos = [
        [lista.filter((c) => c.formato === 'ebook' && sub && c.sub === sub), `es el de la edición electrónica en ${nombreSub} según su página de créditos`],
        [lista.filter((c) => c.formato === 'ebook' && !c.sub), 'es el de la edición electrónica según su página de créditos'],
    ];
    for (const [grupo, motivo] of pasos) {
        const r = elegir(grupo, motivo);
        if (r !== undefined) return r;
    }
    if (lista.some(esActual)) return null;
    // Lo que sigue (el electrónico de OTRO formato, el del papel) solo rellena un ISBN que falta: si la ficha ya lleva
    // uno que los créditos no mencionan, puede ser el electrónico de este fichero que los créditos no imprimen
    // (Harvard: «The Library of Congress has cataloged the printed edition as follows: … ISBN … (alk. paper)», y el
    // ISBN del PDF solo en el nombre). Usuario: el del papel, «antes que dejarlo sin isbn».
    if (kActual) return null;
    const otroElectronico = lista.find((c) => c.formato === 'ebook');
    if (otroElectronico) return { isbn: enTrece(otroElectronico.isbn), motivo: 'es el de la edición electrónica según su página de créditos (de otro formato: este no tiene uno propio)' };
    return { isbn: enTrece(lista[0].isbn), motivo: 'es el de su página de créditos (no lista uno electrónico)' };
}

/**
 * Las entradas de créditos como `isbns_rol` (lo que motor-enriquecimiento guarda en `isbns_alternativos` con su rol y
 * etiqueta): así la ficha recuerda de qué formato es cada ISBN de su página de créditos.
 */
export function rolesDeCreditos(creditos) {
    return (creditos || []).filter((c) => c?.isbn && !c.tomo).map((c) => ({
        isbn: c.isbn,
        rol: c.formato === 'ebook' ? 'ebook' : 'otro',
        ...(c.etiqueta ? { etiqueta: c.etiqueta } : {}),
    }));
}
