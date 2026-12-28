/**
 * Cabeceras de lo que sirve `/recursos` (el árbol CDU: portadas, ficheros, libros HTML, material adjunto).
 *
 * AISLAMIENTO (28-dic): todo lo que hay bajo el árbol viene de descargas y no es de fiar. Un documento que el
 * navegador interprete como página ACTIVA (HTML, XHTML, SVG, XML con elementos XHTML, XSLT, RSS…) ejecutaría sus
 * scripts en el ORIGEN del panel: leería el token de localStorage y llamaría a la API como el usuario. Por eso va
 * con `Content-Security-Policy: sandbox` (origen opaco, sin allow-same-origin): sus scripts funcionan (menús y
 * simulaciones de los libros HTML) pero no ven el panel.
 *
 * Antes se decidía por extensión (html, htm, xhtml, svg) y se escapaban .xht, .xml, .shtml (text/html), .svgz,
 * .xsl/.xslt, .rss/.atom/.rdf… Ahora es al revés: el sandbox va en TODO salvo en lo que lo rompe. Para lo que no es
 * un documento (una portada cargada con <img>, un audio, un EPUB que el panel lee con fetch) la CSP no se aplica,
 * así que no estorba.
 *   · Fuera: PDF — el visor de PDF de Chrome no abre un documento con sandbox («bloqueado por Chrome»).
 *   · `X-Content-Type-Options: nosniff`: un fichero sin tipo conocido no se «adivina» como HTML.
 */
const RE_SIN_SANDBOX = /\.pdf$/i;
const RE_EN_LINEA = /\.(pdf|jpe?g|png|webp|gif|svg)$/i;

export const CSP_RECURSOS = 'sandbox allow-scripts allow-popups allow-forms allow-modals';

/** `setHeaders` de express.static para `/recursos` (lo usa app.js). */
export function cabecerasRecursos(res, ruta) {
    // Que el navegador PREVISUALICE (PDF, imágenes) en vez de descargar.
    if (RE_EN_LINEA.test(ruta)) res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!RE_SIN_SANDBOX.test(ruta)) res.setHeader('Content-Security-Policy', CSP_RECURSOS);
}
