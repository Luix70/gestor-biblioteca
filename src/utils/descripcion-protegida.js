// ── ¿SE PUEDE REHACER ESTA EXPLICACIÓN DE UN CÓDIGO? (encargo 30 de BiblioLud, AE-1) ────────────────────────────
// «Rehacer» (↻ en la ficha, POST /clasificacion/regenerar) sustituía cualquier explicación guardada: también el texto
// OFICIAL (UDC Summary, LC Classification Outline) y las corregidas A MANO. Con IA, un código oficial acababa con texto
// de la IA y sin verificar. La vieja se archivaba (…_retiradas), pero la viva se perdía.
//
// Hay dos clases de «verificada» y no son lo mismo:
//   · OFICIAL: fuente 'udcs' (CDU) o 'lcco' (LCC). Es el texto de la autoridad.
//   · A MANO: verificado:true con cualquier otra fuente que no sea una composición del programa.
//   · COMPUESTA por el programa sin IA a partir de piezas oficiales ('udcs-compuesta' en CDU; 'cdu-equivalente' en
//     Dewey, que además se guarda verificado:true): se puede rehacer, es una deducción.
const OFICIALES = { udcs: 'es el texto oficial del UDC Summary', lcco: 'es el texto oficial del LC Classification Outline' };
const COMPUESTAS = new Set(['udcs-compuesta', 'cdu-equivalente']);

/** Cómo está verificada: 'oficial' | 'manual' | 'compuesta' | null (sin verificar). */
export function verificacionDe(d) {
    if (!d) return null;
    if (OFICIALES[d.fuente]) return 'oficial';
    if (COMPUESTAS.has(d.fuente)) return 'compuesta';
    if (d.verificado === true) return 'manual';
    return null;
}

/** Motivo para NO rehacerla (oficial o verificada a mano), o null. */
export function motivoDescripcionProtegida(d) {
    const v = verificacionDe(d);
    if (v === 'oficial') return OFICIALES[d.fuente];
    if (v === 'manual') return 'está verificada a mano';
    return null;
}

/** Error con código para quien llama (la ruta lo convierte en 409). */
export function errorDescripcionProtegida(motivo) {
    const e = new Error(`no se rehace: ${motivo} (para rehacerla igualmente, aunqueEsteVerificada: true)`);
    e.codigo = 'DESCRIPCION_PROTEGIDA';
    e.motivoCorto = motivo;
    return e;
}
