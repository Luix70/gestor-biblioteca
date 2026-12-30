/**
 * ¿De quién es una imagen de la ficha? Por su `origen` (imagenes[].origen).
 *
 *   · DEL SISTEMA: lo que se sacó del fichero (páginas rasterizadas, cubierta embebida de un EPUB/MOBI) o se bajó de
 *     una fuente (OpenLibrary, Google Books, la portada remota por ISBN…). Se vuelve a generar cuando haga falta.
 *   · DEL USUARIO: todo lo demás — las fotos con las que se catalogó un libro de papel ('escaneo'), la portada de un
 *     fichero aparte ('covers'), lo subido en el alta por ISBN ('isbn-subida'), lo puesto a mano ('manual')… y lo que
 *     no dice su origen (fichas antiguas). Es el DATO ORIGINAL: no se sustituye ni se pierde.
 *
 * Fuente única para quien tenga que decidirlo (reproceso: qué viaja al Inbox; reextraer-imagenes: qué se conserva).
 * Antes cada uno tenía su lista y re-extraer solo conservaba 'manual': las fotos de un libro de papel se perdían de
 * la ficha (encargo 15 de BiblioLud, P-1).
 */
const RE_SISTEMA = /^(pdf[:-]|rasteriz|embebida|openlibrary|apple|fichero_local|remot|isbn-web|reextraccion|epub-|mobi-|google_books|previa|rango\b)/i;

/** ¿La generó el sistema (se puede volver a sacar o bajar)? */
export function esImagenDeSistema(origen) {
    return RE_SISTEMA.test(String(origen || ''));
}

/** ¿Es dato del usuario (no se re-genera)? Sin origen cuenta como del usuario: ante la duda, no se pierde. */
export function esImagenDeUsuario(origen) {
    return !esImagenDeSistema(origen);
}
