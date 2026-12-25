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
 * del papel, regla del usuario 25-dic).
 */

// Etiquetas de un TOMO o del CONJUNTO: su ISBN no es el de este libro sea cual sea el formato («Vol II, ebk»).
const RE_TOMO_O_SET = /\b(?:vol(?:ume)?s?|tomo|band)\b[.,]?\s*(?:[0-9]{1,3}|[ivxlcdm]{1,7})\b|\bv\.\s*\d|\bset\b|\bobra\b/i;
const RE_EBOOK = /e-?books?|\bebk\b|electr[oó]nic|digital|online|\bweb\b|e-?isbn|e-?pdf|\bu?pdf\b|e-?pub|\bmobi\b|kindle|\bprc\b|\bazw3?\b|adobe|glassbook|\bobook\b|e-?reader/i;
const RE_PAPEL = /hard\s*(?:cover|back)|\bhbk\b|\bhb\b|\bhc\b|cloth|\bcl\b|cased|\bcsd\b|paper\s*back|\bpbk\b|\bpb\b|soft\s*cover|trade\s*paper|\bppr\b|r[uú]stica|tapa|print|library\s*binding|alk(?:aline)?\.?\s*paper|acid-free/i;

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
