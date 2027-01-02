// ── CAPACIDADES DEL SERVIDOR (encargo 29 de BiblioLud, AD-1) ───────────────────────────────────────────────────
// Lista de textos FIJOS, uno por arreglo que cambia lo que un cliente puede prometer. Sale en GET /api/version
// (`capacidades`). Reglas para quien la lea: un texto que no conozca se pasa por alto; uno que falte es «no».
// Reglas para quien la escriba: un texto, una vez publicado, no cambia de nombre ni de significado; se añade aquí
// EN EL MISMO COMMIT que el arreglo (así lo dice exactamente el código que corre, desplegado o no), y no se quita
// mientras el arreglo siga ahí. Antes el cliente lo deducía de señales que cambiaban a la vez por otro motivo
// (p. ej. que el script «integridad» dejase de tener «aplicar»), y eso se rompe en cuanto una de ellas vuelve a cambiar.
export const CAPACIDADES = Object.freeze([
    // AB-4 (encargo 27): /descargar y el ZIP de grupo dejan fuera las fichas OCULTAS guardadas dentro de la carpeta
    // de otra (subcarpetas), y los sidecars a cualquier profundidad.
    'descargas_sin_fichas_anidadas',
    // AC-8 (encargo 28): en una carpeta compartida, el invitado no recibe ni ve listados los textos, adjuntos, audios
    // ni imágenes de una ficha oculta (/recursos, /recursos-firmado, enlaces compartidos, /documentos/:id/archivos).
    'carpeta_compartida_sin_ocultos',
    // AD-3 (encargo 29): los scripts que cambian muchas fichas aplican SOLO lo que fijó su ensayo (guion), tienen
    // tope (SCRIPT_TOPE_ALCANCE) y /api/scripts/estado da `alcance` (el último recuento del ensayo).
    'scripts_alcance_del_ensayo',
    // AD-2 (encargo 29): en GET /api/scripts, `ia: null` = sin clasificar; `'no'` = comprobado que no usa IA.
    'scripts_ia_sin_clasificar_es_null',
]);
