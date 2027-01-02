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
    // AE-6 (encargo 30): POST /documentos/:id/conformar obedece `sinIA` (ninguna llamada de IA; lo bloqueado no se
    // sella). Está desde el encargo 20.
    'conformar_sin_ia',
    // AE-1 (encargo 30): rehacer una explicación oficial o verificada a mano da 409 salvo aunqueEsteVerificada;
    // GET /clasificacion dice `verificado` y `verificacion`; /clasificacion/regenerar admite `ia`.
    'descripciones_protegidas',
    // AE-2 (encargo 30): /salud/dessellar exige `tareas` conocidas o `todas: true` y no toca una ficha protegida.
    'dessellar_estricto',
    // AE-3 y AE-12 (encargo 30): cada enlace apunta la huella de la clave de firma (estado 'anulado' si ya no es la de
    // ahora); GET /compartidos paginada (`limite`, `desde`, `total`, `siguiente`).
    'enlaces_con_huella_de_clave',
    // AE-12 b (encargo 30): compartir exige `ttlMs` (0 = sin caducidad a propósito); el plazo más largo, en
    // /api/version → `compartir_ttl_max_ms`.
    'compartir_ttl_obligatorio',
    // AE-9 (encargo 30): las «primeras líneas» de /documentos/:id/contenido parten los renglones largos (un EPUB ya
    // no sale vacío) y «¿escaneo sin OCR?» solo se dice de un PDF o un DjVu.
    'pistas_contenido_partidas',
    // AE-10 (encargo 30): `valoracion` en los tomos de obras y miembros de colecciones, en las fichas de autor y de
    // editorial; `valoracion` y `nsfw` en GET /ubicaciones/libros.
    'valoracion_en_listas',
    // AE-11 (encargo 30): GET /colecciones lee el recuento guardado (tras la primera pasada de la campaña
    // «recuentos») y admite `limite`/`desde` (total en la cabecera X-Total-Count).
    'colecciones_recuento_guardado',
    // AE-8 (encargo 30): GET /trafico-atlas?dias=1-90 (con horas donde se guardaron) y GET /registro/por-dia
    // (accesos, fallidos por dirección y acciones de administrador, que ahora se registran).
    'actividad_por_dia',
    // AF-1 (encargo 31): en GET /catalogo, la tarjeta que representa a una obra o una revista colapsada trae
    // `grupo_valoracion` y `grupo_nsfw` (los del conjunto).
    'catalogo_marcas_del_grupo',
    // AF-2 (encargo 31): POST /obras/:id/nsfw y /colecciones/:id/nsfw devuelven `miembros` además de `propagado`.
    'nsfw_conjunto_miembros',
    // AF-3 paso 1 (encargo 31): todo camino que mete un documento en una obra o colección marcada le pone nsfw:true
    // (solo al entrar). El filtro de invitados AÚN oculta por la marca del conjunto (paso 5, pendiente).
    'nsfw_al_entrar_en_conjunto',
    // AF-4 (encargo 31): `valoracion` siempre (0 si no tiene) en tomos, miembros y estanterías.
    'valoracion_siempre',
    // AG-1/AG-4 (encargo 32): GET /recursos/_proxy-imagen?url=… — el proxy de imagen con la cookie de /recursos, solo
    // administradores (401 sin sesión, 403 si no es admin; 400/413/415/502 como /api/proxy-imagen).
    'proxy_imagen_bajo_recursos',
]);
