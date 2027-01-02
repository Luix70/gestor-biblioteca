// src/config.js — Ajustes configurables del proyecto (NO secretos).
//
// FUENTE ÚNICA de los valores por defecto de todos los "tweakables" numéricos. Va en git, así que
// se edita tanto en el repositorio como en la app desplegada (en el NAS es /app/src/config.js por
// el bind mount; reinicia el contenedor para aplicar). Los SECRETOS y rutas NO van aquí: viven en
// `.env` (ver `.env.example`).
//
// Prioridad: variable de entorno (.env) > este fichero. Es decir:
//   - edita AQUÍ para un cambio permanente y compartido (viaja con git);
//   - usa `.env` en el NAS para un override puntual que SOBREVIVA a los despliegues (este fichero
//     se sobrescribe al desplegar desde git; `.env` está excluido del rsync).
//
// Se importa lo PRIMERO (tras dotenv) en app.js y vigilante.js: siembra process.env con estos
// valores para las claves que `.env` no haya fijado, de modo que el resto del código las lee con
// el habitual `process.env.X`.

export const AJUSTES = {
    // --- General ---
    PORT: 3000,                     // puerto de la API REST
    // Fuentes para "buscar copia" al sanear ilegibles de Cuarentena (JSON [{nombre,url}]; {q}=consulta).
    // Estos dominios ROTAN (Anna's Archive / Z-Library cambian de TLD a menudo): cuando uno deje de
    // resolver, edita su dominio aquí —o, mejor, en `.env` (FUENTES_COPIA, sobrevive a los despliegues)—.
    FUENTES_COPIA: JSON.stringify([
        { nombre: "Anna's Archive", url: 'https://annas-archive.gl/search?q={q}' },
        { nombre: 'Z-Library', url: 'https://z-library.sk/s/?q={q}' },
        { nombre: 'Libgen', url: 'https://libgen.bz/index.php?req={q}' },
        { nombre: 'Gutenberg', url: 'https://www.gutenberg.org/ebooks/search/?query={q}' },
    ]),
    // Ruta de RED (Windows) de la carpeta CDU, tal como la ve un PC de casa. El panel la usa para «📋 Copiar ruta» y
    // «📂 Abrir carpeta» de una ficha (herramientas/windows/instalar-abrir-carpeta.cmd). Vacía = botones ocultos.
    // Es la misma carpeta que el contenedor ve como PATH_CDU; si tu PC la monta con otra letra o nombre, cámbiala
    // en `.env` (RUTA_RED_CDU=...).
    RUTA_RED_CDU: String.raw`\\172.16.0.250\biblioteca digital\CDU`,
    HTTP_TIMEOUT_MS: 20000,         // timeout de TODA llamada HTTP a las APIs bibliográficas
    // Endurecimiento de las llamadas SALIENTES (utils/http.js) para no parecer un bot y evitar baneos de IP
    // (WAF/anti-bot). MIN_INTERVALO = separación mínima entre peticiones (ritmo de salida GLOBAL; ~5 req/s);
    // REINTENTOS = cuántas veces reintentar con backoff ante 429/502/503/504 o error de red (respeta Retry-After).
    HTTP_MIN_INTERVALO_MS: 200,
    HTTP_REINTENTOS: 3,
    // IA SATURADA (utils/vision.js): un 500/502/503/504 o «high demand / overloaded» NO es cuota, es un pico de
    // demanda pasajero del modelo (Gemini gratis lo da a menudo: «This model is currently experiencing high
    // demand»). Se reintenta el MISMO proveedor N veces con espera creciente (ms × intento) antes de pasar al
    // siguiente. Medido 18-dic: tras un 503, el reintento al segundo respondió 11 de 12 veces.
    VISION_REINTENTOS_SATURADO: 2,
    VISION_ESPERA_SATURADO_MS: 3000,
    // Registro de actividad (accesos/búsquedas/aperturas/descargas): días que se conserva cada evento antes de
    // caducar solo (índice TTL en registro_actividad.ts). Cambiarlo re-aplica el TTL al ejecutar setup-mongo.
    REGISTRO_TTL_DIAS: 365,
    // Borrado seguro (utils/borrado-seguro.js): por encima de este tamaño, una carpeta NUNCA se borra con
    // fs.rm — se mueve a la Papelera (recuperable). Solo se hace fs.rm de carpetas literalmente vacías o con
    // solo metadatos del sistema, y por debajo de este umbral.
    BORRADO_UMBRAL_PAPELERA_MB: 10,
    // Cota de tiempo por RECURSO ingerido: si el pipeline se ATASCA de verdad, se corta y el fichero va a
    // Cuarentena con aviso — nunca un cuelgue silencioso. HOLGADO (20 min): un PDF de cientos de MB tarda
    // VARIOS minutos legítimamente (poppler lo relee), y NO queremos mandar a Cuarentena un fichero bueno
    // solo por lento; es una red de seguridad para atascos reales, no una cota del camino normal.
    INGESTA_TIMEOUT_MS: 1200000,
    // Timeout de RECEPCIÓN de una petición HTTP (Node corta a los 5 min por defecto): una SUBIDA grande
    // (100+ MB) por un enlace lento se abortaría. Se sube a 20 min. (El PROCESADO posterior no lo limita
    // Node; su cota es INGESTA_TIMEOUT_MS.) OJO: un PROXY inverso delante (DSM) tiene su propio timeout.
    REQUEST_TIMEOUT_MS: 1200000,
    OL_TIMEOUT_MS: 20000,           // timeout de OpenLibrary; el circuit-breaker evita esperar en cada fallo
    DNB_TIMEOUT_MS: 15000,          // timeout de Deutsche Nationalbibliothek (SRU público)
    BNF_TIMEOUT_MS: 15000,          // timeout de la Bibliothèque nationale de France (SRU público)

    // --- Vigilante del Inbox ---
    PAUSA_INGESTA_MS: 1500,         // pausa entre recursos (no saturar APIs)
    REPOSO_INBOX_MS: 2500,          // espera tras el último cambio antes de procesar (ruta por eventos)
    VIGILANTE_POLL_MS: 1500,        // intervalo de sondeo de chokidar
    VIGILANTE_ESCANEO_MS: 10000,    // cada cuánto se reescanea el Inbox (red de seguridad del NAS)
    VIGILANTE_ESTABILIDAD_MS: 1500, // ventana para confirmar que un archivo terminó de escribirse
    // UNA FICHA POR LIBRO: un fichero nuevo que es otra versión (otro formato/escaneo, mismo ISBN y título) de un libro
    // ya catalogado se adjunta a su ficha (utils/fusionar-versiones.js · anexarComoVersionEnIngesta). '0' = cada
    // fichero vuelve a tener su propia ficha.
    VERSIONES_AL_INGERIR: '1',
    VIGILANTE_AUTOSTART: '0',       // '1' = arranca catalogando ya; por defecto arranca PAUSADO (se activa en el Panel)
    INBOX_HUERFANO_MS: 600000,      // tras este tiempo con 0 bytes → fantasma → Cuarentena (10 min)

    // --- Mantenimiento (Conformador) ---
    MANTENIMIENTO_REPOSO_MS: 300000, // Inbox inactivo necesario antes de una pasada (5 min)
    MANTENIMIENTO_LOTE: 25,          // documentos por pasada (disparo automático)
    CONFORMADOR_IA: 'todas',         // IA que puede usar el Conformador: todas | gratis | ninguna (el panel la cambia y la guarda; encargo 20, U-3 — la de serie la decide el propietario)
    CONFORMADOR_ESPERA_IA_MIN: 120,  // minutos que se aparta una ficha que se quedó sin IA antes de reintentarla
    // Recuento de libros guardado en autores/editoriales (utils/recuentos-entidades.js): la campaña «recuentos» lo
    // rehace COMPLETO cada tantas horas (las acciones del panel, la edición, el borrado y la ingesta ya lo
    // actualizan al momento; esto concilia lo que cambian el Conformador, otras campañas y los scripts).
    RECUENTOS_CADA_H: 6,
    MANTENIMIENTO_PAUSA_MS: 800,     // pausa entre documentos durante el mantenimiento
    MANTENIMIENTO_DESC_LOTE: 0,      // descripciones de clasificación (CDU/Dewey/LCC) por pasada del Conformador.
                                     // 0 = OFF (por defecto): se generan bajo demanda (al abrir el ⓘ). Para un
                                     // backfill controlado usa mejor la CAMPAÑA «descripciones» del panel (ajustable).
    INGESTA_CDU_SIN_IA: 0,           // 1 = la INGESTA no gasta IA en la CDU: usa solo caché + crosswalk determinista
                                     // (gratis). Lo que no resuelva queda en '000' y lo afina la tarea `re-clasificar-cdu`
                                     // a REPOSO (IA con el cupo GRATIS, repartida en días). Útil para lotes grandes o
                                     // cuando las claves gratis fallan (429/404); a cambio, un movimiento de carpeta posterior.
    INSPECCION_IA: 1,                // 1 = DE SERIE: cada carpeta COMPLEJA que llega al Inbox (2+ documentos, subcarpetas o
                                     // mezcla de tipos) la inspecciona el agente de estructura con IA ANTES de ingerirla y
                                     // deja sus _guia.json (utils/inspeccion-auto.js). Conmutable en caliente en el panel.
    IA_PRECIO_ENTRADA_USD_M: 0.30,   // tarifa de la IA de pago (Gemini 2.5 Flash), $ por millón de tokens de entrada — contador de uso de IA
    IA_PRECIO_SALIDA_USD_M: 2.50,    // … y de salida (los de razonamiento se cobran como salida)
    IA_USD_A_EUR: 0.92,              // cambio para mostrar el coste en euros
    ESCANEO_PDF_MIN_PAGINAS: 12,     // carpeta de la RAÍZ del Inbox de solo imágenes con al menos N páginas (o algún TIF) → un PDF por libro antes de clasificar (utils/escaneo-a-pdf.js); con menos, servicio-ingesta las une en un PDF al catalogarlas: nunca son «papel» si no vienen de una captura del panel
    VIGILANTE_REINTENTO_FALLO_MIN: 360, // carpeta-unidad (colección de audiolibros, transmedia, software…) que falló SIN ser definitiva: no se reintenta hasta pasados N min (o reinicio). Antes se reintentaba cada 10 s, en bucle (5-dic, «20 Philosophers in 90 Minutes»)
    INSPECCION_IA_REINTENTO_MIN: 15, // si la IA no responde, la carpeta ESPERA en el Inbox y se reintenta cada N min…
    INSPECCION_IA_ESPERA_MAX_H: 6,   // …hasta este tope; pasado, se ingiere con las reglas de siempre (sin guías de la IA)
    INSPECCION_IA_VISION: 1,         // 1 = en cada TIRADA DE REVISTAS, UNA llamada de visión con la portada, las primeras
                                     // páginas y la contraportada de su primer número: cabecera bien escrita, ISSN (confirmado),
                                     // editorial, idioma, CDU, descripción y nº+fecha de muestra (utils/afinar-guias.js)
    INSPECCION_IA_VISION_PAGINAS: 4, // páginas CON CONTENIDO del principio que se envían (+ la contraportada)
    INSPECCION_IA_VISION_ANCHO: 1000,// px de ancho de cada página enviada (legible sin pesar demasiado)
    INSPECCION_IA_VISION_MAX: 60,    // tope de tiradas leídas por inspección AUTOMÁTICA (bloquea al vigilante mientras dura)
    INSPECCION_IA_VISION_MAX_PANEL: 200, // …y desde el panel («🤖 IA»): se ve el progreso y se puede cancelar

    // --- Campañas de fondo (backfill autorreparable al reposo; ajustables en el panel) ---
    CAMPANAS_PAUSA_MS: 700,          // ritmo entre elementos de una tanda de campaña (respeta a las APIs)
    // Interruptor SIN IA de las campañas: una tanda que se queda sin ningún proveedor se corta en ese libro y la campaña
    // espera; al acabar la espera prueba con UN libro. Espera de la 1.ª prueba y tope (se dobla a cada fallo seguido).
    CAMPANAS_ESPERA_IA_MIN: 30,
    CAMPANAS_ESPERA_IA_MAX_MIN: 120,
    DESC_LOTE_IA: 6,                 // descripciones CDU/Dewey/LCC por LLAMADA de IA (batch → menos coste/llamadas)
    DESC_PAUSA_MS: 400,              // ritmo entre códigos al describir

    // --- Portadas (resolver-portada) ---
    PORTADA_ANCHO_OBJETIVO: 1000,   // ancho ideal; por debajo se intenta mejorar
    PORTADA_ANCHO_DECENTE: 500,     // si ya hay algo así de ancho, no se descargan portadas remotas
    PORTADA_ANCHO_MINIMO: 100,      // por debajo = imagen degenerada y se descarta (el 1x1 de OL)

    // --- Extracción de comprimidos (extraer-archivo) ---
    // SIN tope de tiempo total: una extracción que avanza no se interrumpe nunca (regla del usuario, 15-nov; con un
    // tope fijo de 5 min, los zip de 16-52 GB morían a mitad y se daban por dañados). Solo se para si se ATASCA:
    // estos minutos seguidos sin un fichero nuevo extraído ni el fichero en curso creciendo.
    EXTRAER_SIN_AVANCE_MIN: 20,
    // Cada cuántos minutos PreProceso (y una descompresión larga) dejan en el log una línea de «sigo con…», y PreProceso
    // actualiza `PreProceso/_ESTADO PREPROCESO.txt`. Para saber si trabaja o está bloqueado (16-nov).
    PREPROCESO_LATIDO_MIN: 5,

    // --- Empaquetado de láminas sueltas en cbz (empaquetar-imagenes) ---
    // Tope POR TOMO, en BYTES (no en nº de páginas): el visor abre el cbz cargándolo en MEMORIA (adm-zip), así
    // que lo que puede tumbar al Atom son los bytes. Por número se hacían las dos cosas mal: partía en dos un
    // diccionario de 400 páginas ligeras, y dejaba pasar un tomo de 300 escaneos enormes.
    CBZ_MAX_BYTES: 400 * 1024 * 1024,
    // Conversiones de PDF en paralelo. Son procesos externos (poppler) que esperan CPU/disco, así que de una
    // en una se desaprovechan los demás hilos del NAS. Con 3 el trabajo baja a menos de la mitad; no se sube
    // más porque cada pdftoppm puede comer bastante RAM y el contenedor tiene 1 GB.
    CBZ_CONCURRENCIA: 3,

    // --- PDF: extracción de texto, rasterizado y OCR ---
    PDF_PAGINAS_FRENTE: 15,         // nº de primeras páginas de las que se extrae texto (ISBN/título)
    PDF_PAGINAS_FONDO: 5,           // nº de últimas páginas de las que se extrae texto
    PDF_RASTER_ANCHO: 1024,         // ancho del rasterizado de portada (poppler)
    PDF_OCR_PAGINAS: 5,             // nº de primeras páginas (+ la última) a rasterizar para OCR/barras. OJO: la
                                    // página de CRÉDITOS/ISBN suele ser la 4ª-5ª → con menos se perdía. Mín. 5.
    PDF_OCR_ANCHO: 1600,            // ancho del rasterizado para OCR/barras (alto = ISBN en letra pequeña legible)
    // Salto de PÁGINAS EN BLANCO al extraer el 5+1: se sondea una ventana mayor midiendo la TINTA (render gris
    // diminuto de poppler) y se cogen las páginas con contenido, saltando las vacías / «intentionally left blank».
    PDF_SIGNIFICATIVA_ANCHO: 120,   // ancho (px) del render gris de medida de tinta (barato: solo para decidir)
    PDF_TINTA_MIN: 0.005,           // ≥ 0.5 % de píxeles con tinta ⇒ página significativa (por debajo = en blanco)
    PDF_OCR_VENTANA_EXTRA: 5,       // páginas de más que se sondean por delante/detrás para poder saltar blancos
    PREPROCESO_ESCANEO_MS: 300000,  // cada cuánto se revisa PreProceso (docs/preproceso.md). Una carpeta sin cambios solo se reanaliza cada 30 min
    QPDF_TIMEOUT_MS: 1800000,       // tope de coser/reparar un PDF (30 min). Con 5 min, 7 libros de 1-nov no se cosieron en el Atom: manda el nº de objetos del PDF, no los MB
    PDF_BARRAS_ANCHO: 2000,         // ancho equivalente de los recortes del código de barras (alto pero acotado para no asfixiar al Atom)
    // --- Topes ANTI-OOM del rasterizado (mediabox descomunal/corrupto) ---
    // Una página con el mediabox corrupto (p. ej. 60×200") rasterizada a resolución normal pide decenas de M px
    // (~cientos de MB) → OOM del contenedor → caída de la app. Tres redes: (1) desviar el PDF a Cuarentena antes
    // de tocarlo si la página es descomunal; (2) acotar el dpi de cada rasterizado por px; (3) rechazar un recorte
    // que se pase. Referencia: el mayor formato de imprenta (A0) mide ~3370 pts en el lado largo.
    PDF_PAGINA_MAX_PTS: 7200,       // >100" en el lado mayor ⇒ mediabox corrupto → Cuarentena/ilegibles (ingesta)
    PDF_BARRAS_MAX_PX: 3000,        // tope del lado mayor al rasterizar los recortes del código de barras
    PDF_RECORTE_MAX_PX: 24000000,   // tope de área de un recorte (rasterizarRecorte lo rechaza por encima)
    CBZ_PDF_MAX_PX: 24000000,       // tope de área al rasterizar una lámina PDF para el cbz (baja el dpi si hace falta)
    // Timeout de CADA llamada a poppler (pdfinfo/pdftotext/pdftoppm), ADAPTATIVO al tamaño del fichero: cada
    // llamada relee el PDF entero, y uno de cientos de MB no cabía en el timeout fijo de 30/60 s en el Atom
    // → un PDF VÁLIDO se declaraba «ilegible» y acababa en Cuarentena. Ahora: base + porMB·MB, acotado a max.
    PDF_TIMEOUT_BASE_MS: 45000,     // suelo (ficheros pequeños)
    PDF_TIMEOUT_POR_MB: 700,        // ms extra por MB (177 MB → ~168 s)
    PDF_TIMEOUT_MAX_MS: 240000,     // techo (4 min por llamada; un fichero pequeño roto sigue fallando rápido)

    // --- Clasificación por nº de páginas (solo PDF) ---
    // Un PDF ESCANEADO con MENOS de N páginas: si llega por una CAPTURA del panel → libro de 'papel' (el PDF se
    // conserva); si llega como fichero (Inbox, subir ficheros) → ARTÍCULO digital escaneado, salvo ISBN/CIP propio.
    // Con N o más páginas manda su identidad (libro/revista).
    CLASIF_PAPEL_MAX_PAGINAS: 12,
    // Un PDF LEGIBLE (con capa de texto) con MENOS de N páginas y SIN identidad propia de libro (ISBN/CIP
    // propio) → 'articulo' (si trae DOI) o 'capitulo' (fragmento de un libro), no un libro. Con N o más
    // páginas se decide libro/revista por el contenido (ISBN/ISSN), como siempre.
    CLASIF_CAPITULO_MAX_PAGINAS: 20,

    // --- DjVu (rasterizado bajo demanda para el visor / la extracción de imágenes) ---
    // Nº MÁXIMO de páginas DjVu que se rasterizan A LA VEZ. Cada una lanza ddjvu+pdftoppm (procesos nativos
    // pesados): el visor pide muchas miniaturas de golpe y, sin cola, una docena simultánea COLGABA el NAS
    // (Atom, 2 núcleos). 1 = seguro en el Atom; súbelo en una máquina con más núcleos.
    DJVU_CONCURRENCIA: 1,
    // Nº de páginas DjVu ya rasterizadas que se guardan en caché (memoria): re-ver o re-seleccionar una
    // página es instantáneo y no vuelve a gastar el Atom. Una página a 72 dpi ~30 KB, a 150 ~300 KB.
    DJVU_CACHE_PAGINAS: 300,

    // --- Fichas de lectura (cada cuenta las suyas; el administrador ve todas) ---
    // Topes para los INVITADOS (el administrador solo tiene el tope general del texto): que una cuenta de invitado
    // no pueda llenar la base (Atlas gratuito = 512 MB) ni el disco del NAS con sus notas.
    FICHAS_LECTURA_MAX_INVITADO: 200,          // fichas por cuenta de invitado
    FICHAS_LECTURA_NOTAS_KB: 200,              // tamaño máximo del texto rico (notas_html, ya saneado), cualquiera
    FICHAS_LECTURA_NOTAS_KB_INVITADO: 50,      // …y para un invitado
    FICHAS_LECTURA_IMAGEN_MB_INVITADO: 2,      // tamaño de cada imagen que sube un invitado (admin: 8 MB)
    FICHAS_LECTURA_IMAGENES_INVITADO: 20,      // imágenes por ficha de un invitado

    // --- Selecciones (cada cuenta las suyas; el administrador ve todas) — topes de los INVITADOS ---
    SELECCIONES_MAX_INVITADO: 100,             // selecciones por cuenta de invitado
    SELECCIONES_DOCS_MAX_INVITADO: 2000,       // documentos por selección de un invitado

    // --- Descargas desde la ficha ---
    DESCARGA_FIRMADA_MIN: 30,                  // minutos que vale su enlace firmado (`descarga_url`, `&s=`; auth·firmarDescarga)
    COMPARTIR_TTL_MAX_DIAS: 366,               // plazo MÁS LARGO que admite un enlace de compartir (encargo 30, AE-12 b): `ttlMs` es obligatorio, 0 = sin caducidad a propósito, y un plazo mayor que este → 400. Sale en /api/version (compartir_ttl_max_ms)
    COMPARTIR_ANTIGUOS_VALEN: 1,               // ¿siguen valiendo los enlaces de compartir de antes del registro (31-dic, sin identificador, no se pueden retirar uno a uno)? 1 = sí (decisión del propietario; 0 los anula todos)

    // --- /recursos con sesión (encargo 17 de BiblioLud; utils/sesion-recursos.js) ---
    RECURSOS_CON_SESION: 1,                    // 1 = /recursos y /api/descargar exigen sesión (cookie `recursos_sesion`/testigo) o el `s` de un enlace; 0 = TODO público (también sidecars, «solo admin», NSFW y notas): solo para salir del paso
    RECURSOS_FIRMADO_H: 2,                     // horas que vale la dirección firmada de un libro HTML (`html_url` de la ficha); cerrar la sesión la anula antes
    TRUST_PROXY: 'loopback, linklocal, uniquelocal', // de qué reenvíos se fía Express (X-Forwarded-For/-Proto): la red local; «true» = de todos
    PASSWORD_MIN: 8,                 // longitud mínima de una contraseña NUEVA del panel (las que ya existen siguen valiendo)

    // --- Acciones por lotes de la ficha ---
    CAMBIAR_TIPO_MAX: 5000,                    // tope de fichas por llamada a «🔀 Cambiar tipo» (413 por encima)
    LOTE_ACCION_MAX: 5000,                     // tope de `ids` en cualquier POST /documentos|autores|editoriales/… (413 por encima)
    PORTADA_LOTE_MAX: 300,                     // tope de fichas en «portada común» (POST /documentos/portada-lote espera a acabar; 413 por encima)
    SCRIPT_TOPE_ALCANCE: 200,                  // fichas que un script de reparación (agrupar-en-obra, reunir-numeros-revista…) cambia de una vez sin --forzar-alcance (encargo 29, AD-3)
    // Utilidades del Inbox (encargo 23 de BiblioLud, 31-dic). «comprimir» escribe un zip STORE en streaming (poca RAM),
    // pero una carpeta enorme tardaría horas y ocuparía el doble en disco mientras tanto: por encima, se niega.
    COMPRIMIR_MAX_BYTES: 3 * 1024 * 1024 * 1024,
    // «limpiar» no toca un fichero de 0 bytes modificado hace menos de estos minutos: puede ser uno que se está copiando.
    LIMPIAR_VACIOS_MIN: 10,
    OBRA_MAX_TOMOS: 1000,                      // nº de tomo / total de una obra admitido (más = error de dato; Q-11: mil millones agotaban la memoria)
    PORTADA_RANGO_MAX_PAGINAS: 30,             // «Portada sospechosa» por rango: como mucho tantas páginas rasterizadas
};

// Siembra process.env con los valores de AJUSTES que .env NO haya definido (env > config).
for (const [clave, valor] of Object.entries(AJUSTES)) {
    if (process.env[clave] === undefined || process.env[clave] === '') {
        process.env[clave] = String(valor);
    }
}

export default AJUSTES;
