/**
 * QUÉ ES UN «CONTENEDOR» (comprimido o imagen de disco) — una sola lista para el vigilante y el explorador del
 * Inbox del panel (L-8, encargo 12 de BiblioLud, 30-dic). Antes cada uno tenía la suya: el panel ofrecía decidir
 * sobre .gz/.bz2/.xz/.cab, que el vigilante no reconocía (la decisión no servía de nada), y no ofrecía .tbz/.txz/
 * .mds/.bin/.cue, que el vigilante sí trata.
 *
 * Dos clases:
 *   · ABRIBLES (bsdtar/UnRAR los listan y extraen): su acción por defecto es «expandir» (abrir y catalogar dentro).
 *   · OPACOS (imagen de Nero, paquete de app iOS/macOS, imagen de disco…): no se pueden abrir, así que «expandir» no
 *     es una opción; su defecto es «software» (se guardan intactos, un registro).
 */
import path from 'node:path';

export const EXT_COMPRIMIDO = ['.zip', '.rar', '.7z', '.iso', '.tar', '.tgz', '.tar.gz', '.tbz', '.tbz2', '.tar.bz2', '.txz', '.tar.xz'];
export const EXT_CONTENEDOR_OPACO = ['.nrg', '.ipa', '.dmg', '.mdf', '.mds', '.cdi', '.ccd', '.img', '.bin', '.cue'];

/** Extensión de contenedor, contemplando las COMPUESTAS: path.extname('x.tar.gz') devuelve solo '.gz'. */
export function extContenedor(nombre) {
    const b = String(nombre).toLowerCase();
    for (const e of ['.tar.gz', '.tar.bz2', '.tar.xz']) if (b.endsWith(e)) return e;
    return path.extname(b);
}

/** ¿Es un comprimido o imagen de disco que el vigilante trata como contenedor? */
export function esContenedor(nombre) {
    const x = extContenedor(nombre);
    return EXT_COMPRIMIDO.includes(x) || EXT_CONTENEDOR_OPACO.includes(x);
}

/** ¿Es un contenedor que NO se puede abrir? (su única salida es guardarlo intacto u omitirlo) */
export function esContenedorOpaco(nombre) {
    return EXT_CONTENEDOR_OPACO.includes(extContenedor(nombre));
}

/** Qué se hace con un contenedor si nadie decide: los opacos se guardan intactos; los abribles se abren. */
export function defectoContenedor(nombre) {
    return esContenedorOpaco(nombre) ? 'software' : 'expandir';
}
