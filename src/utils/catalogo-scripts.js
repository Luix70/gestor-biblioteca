/**
 * CATÁLOGO DE SCRIPTS EJECUTABLES DESDE EL PANEL (Mantenimiento → «Ejecutar script»).
 *
 * Es la LISTA BLANCA: solo se puede lanzar lo que está aquí. El panel nunca recibe una ruta ni un comando —
 * manda un `id` de esta tabla y unos VALORES para los parámetros declarados; el servidor construye el argv y
 * lanza `node scripts/<id>.js …argv` con spawn (array de argumentos, SIN shell), así que un valor con
 * «; rm -rf» viaja como un único argumento a Node, no se interpreta. Cada script, además, es DRY-RUN por
 * defecto y valida sus propias entradas.
 *
 * Modelo de un parámetro:
 *   { nombre, flag?, tipo, etiqueta, ayuda?, ejemplo?, requerido?, multi? }
 *     tipo 'texto'|'numero' → input; si hay `flag` se emite «flag valor», si no, es POSICIONAL (solo el valor).
 *     tipo 'switch'         → checkbox; emite el `flag` a secas cuando está activo.
 *     multi:true            → varias líneas → varios argumentos (rutas, ids…).
 *
 * `aplica`: el flag que significa «hazlo de verdad» (por defecto '--ejecutar'; en integridad es '--reparar').
 *   null = el script no tiene modo de aplicación (diagnóstico solo-lectura, o reconstrucción derivada segura):
 *   se ejecuta sin contraseña. Cuando `aplica` NO es null, el modo APLICAR exige contraseña de admin.
 */

// Categorías (orden de presentación en el desplegable).
export const CATEGORIAS_SCRIPTS = [
    'Diagnóstico', 'Integridad y disco', 'Cuarentena y duplicados',
    'Obras, series y colecciones', 'Revistas', 'Autores y editoriales',
    'Metadatos y clasificación', 'Imágenes y portadas', 'Inbox', 'Infraestructura',
];

const S = (o) => o; // azúcar para legibilidad

export const CATALOGO_SCRIPTS = [
    // ── Diagnóstico (solo lectura; sin contraseña) ───────────────────────────
    S({ id: 'dry-run', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Qué haría el vigilante con el Inbox actual (sin tocar nada)',
        proposito: 'Llama a la MISMA función que decide de verdad (planificarInbox). Muestra qué se catalogaría y, sobre todo, QUÉ SE QUEDA FUERA Y POR QUÉ. No cataloga, mueve ni borra.',
        params: [{ nombre: 'json', flag: '--json', tipo: 'switch', etiqueta: 'Salida JSON' }] }),
    S({ id: 'diagnostico-revistas', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Revistas conflacionadas / carpetas colisionadas',
        proposito: 'Distingue REGISTRO PERDIDO (fichero en disco sin documento) de COLISIÓN DE CARPETA (varios documentos en la misma carpeta). Solo informa.', params: [] }),
    S({ id: 'diagnostico-revistas-libro', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Revistas que en realidad son libros',
        proposito: 'Colecciones-revista de 1 miembro y documentos revista con señal de libro (CIP / ISBN propio / editorial / serie). No escribe.',
        params: [{ nombre: 'lista', flag: '--lista', tipo: 'switch', etiqueta: 'Detalle por documento' }] }),
    S({ id: 'buscar-sin-autor', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Documentos sin ningún autor ni contribuyente',
        proposito: 'Lista los documentos que quedaron sin autor. Filtro opcional por texto en título/nombre de archivo. No escribe nada.',
        params: [{ nombre: 'filtro', tipo: 'texto', etiqueta: 'Filtro (opcional)', ejemplo: 'visualization' }] }),
    S({ id: 'auditoria-integridad', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Auditoría de integridad por-ítem (detallada, solo lectura)',
        proposito: 'La auditoría antigua con salida CLI minuciosa. El paso consolidado y CON reparación es «integridad».', params: [] }),
    S({ id: 'muestra-fichero', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Qué roles/idioma son recuperables del Fichero local',
        proposito: 'Mide, sin mover el .db de varios GB, qué información de roles y de idioma original trae el volcado — para afinar las campañas de fondo.', params: [] }),
    S({ id: 'verificar-gemini', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Comprueba que las claves Gemini del .env funcionan',
        proposito: 'Una llamada mínima por clave contra el modelo que usa la app. No escribe nada; enmascara las claves en la salida.', params: [] }),
    S({ id: 'listar-modelos-groq', cat: 'Diagnóstico', escribe: false, aplica: null,
        resumen: 'Lista los modelos que Groq ofrece HOY y marca los de visión',
        proposito: 'Para arreglar el «404 model_not_found» cuando Groq jubila un modelo: consulta GET /models con tu clave del .env, marca los multimodales y te dice si el GROQ_MODELO configurado ya no está en la lista. Luego pones el nuevo en .env y reinicias. No escribe nada ni imprime la clave.', params: [] }),

    // ── Integridad y disco ───────────────────────────────────────────────────
    // Solo DIAGNÓSTICO desde aquí (encargo 27, AB-2): un script del panel es OTRO proceso, sin el turno de la ingesta.
    // La reparación se lanza desde la tarjeta Integridad del panel, que sí lo comparte.
    S({ id: 'integridad', cat: 'Integridad y disco', escribe: false, aplica: null,
        resumen: 'Diagnostica DB↔disco en una pasada (la reparación, desde la tarjeta Integridad)',
        proposito: 'Consolida auditoría + duplicados + recolector + dedup por hash. Aquí solo DIAGNOSTICA: no toca nada. Para reparar, usa la tarjeta Integridad de Mantenimiento (comparte el turno con la ingesta). Escribe además un informe detallado si das nombre.',
        // El informe se escribe SIEMPRE en logs/informes/ con el nombre que des (encargo 21, V-21): antes valía
        // cualquier ruta, también en el ensayo y sin contraseña.
        params: [{ nombre: 'informe', flag: '--informe', tipo: 'texto', soloNombreEnLogs: true, etiqueta: 'Nombre del informe (opcional; se guarda en logs/informes/)', ejemplo: 'integridad.txt' }] }),
    S({ id: 'limpiar-huerfanos', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar',
        resumen: 'Poda autores/editoriales sin referencias y obras/colecciones vacías',
        proposito: 'Borra lo que nada más limpia: autores y editoriales con 0 documentos y obras/colecciones sin miembros. Se recrean solos si un documento futuro los necesita.', params: [] }),
    S({ id: 'referencias-colgantes', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Referencias a obras, colecciones, autores, editoriales o documentos que ya no existen',
        proposito: 'Busca lo que apunta a nada (fichas de lectura, obras.coleccion, inventarios, selecciones, fichas archivadas, redirecciones…) y propone REAPUNTAR cuando una fusión o una redirección dice adónde fue, o SOLTAR el campo; las fichas de lectura sin destino se marcan huérfanas y lo que quitaría un dato del libro (autor, editorial) queda para revisar a mano. Nada se borra. El ensayo no escribe en la base (solo el informe en logs/informes y el guion); con «selecciones» crea una selección por tipo de caso. Aplicar usa el guion del último ensayo (48 h), exige una copia de la base de menos de 24 h y deja un diario para deshacer (--deshacer <diario> desde la consola).',
        params: [
            { nombre: 'selecciones', flag: '--selecciones', tipo: 'switch', etiqueta: 'Crear una selección por tipo de caso (solo en el ensayo; escribe en «selecciones»)' },
            { nombre: 'registrado', flag: '--solo-destino-registrado', tipo: 'switch', etiqueta: 'Reapuntar solo con fusión/redirección registrada (sin la serie que dicen los tomos)', ayuda: 'Debe ir igual en el ensayo y al aplicar.' },
            { nombre: 'haycopia', flag: '--hay-copia', tipo: 'switch', etiqueta: 'Ya hay una copia de la base hecha fuera (p. ej. la del PC)', ayuda: 'Solo al aplicar.' },
        ] }),
    S({ id: 'regenerar-registros', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar',
        resumen: 'Regenera los sidecars registro.json / .marc.xml desde Mongo',
        proposito: 'Reescribe los dos sidecars de cada carpeta con los datos actuales de la base (resolviendo autores/editorial a nombres). Útil tras correcciones masivas. No toca nada más.', params: [] }),
    S({ id: 'inspeccionar-estructura', cat: 'Inbox', escribe: true, aplica: '--escribir',
        resumen: 'Agente de estructura: interpreta un árbol de carpetas y escribe las guías (_guia.json) para aprovecharlo',
        proposito: 'Dice qué es cada carpeta —colección, serie, editorial, materia con su CDU, obra o cajón— y lo convierte en _guia.json, que el vigilante obedece: las editoriales y materias dejan de convertirse en colecciones, las series toman su nombre canónico, y cada libro hereda la colección de su serie y la CDU de su materia (que rellena o precisa la suya; si la contradice, avisa). Señales locales gratis + IA en UNA llamada por cada 50 carpetas. Sin aplicar solo enseña el plan. NUNCA pisa una guía tuya; las carpetas dudosas solo con «incluir dudosas».',
        params: [
            { nombre: 'ruta', tipo: 'texto', requerido: true, etiqueta: 'Ruta del árbol', ejemplo: '/app/Inbox/University Press Collection' },
            { nombre: 'dudosas', flag: '--incluir-dudosas', tipo: 'switch', etiqueta: 'Escribir también las carpetas dudosas (confianza baja)' },
            { nombre: 'sinia', flag: '--sin-ia', tipo: 'switch', etiqueta: 'Solo señales locales (no llama a la IA)' },
        ] }),
    S({ id: 'reparar-cdu-contaminada', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Repara la CDU de los documentos que heredaron una equivalencia de clase contaminada',
        proposito: 'Complemento de auditar-equivalencias-cdu: aquel cura la CACHÉ; esto corrige los DOCUMENTOS ya guardados con la CDU mala (física como análisis numérico, matemáticas como IA, religión como ocultismo…). Solo repara lo que sabe reparar: deja QA75-76 (informática), «QA» sin número y la clase GN (mitad antropología física, mitad etnología). NO marca cdu_manual: son CDU automáticas. MUEVE carpetas: ejecutar en el NAS y con copia hecha.',
        params: [] }),
    S({ id: 'reunir-numeros-revista', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Reúne en UNA cabecera los números de una revista repartidos en cabeceras de un solo número',
        proposito: 'Para los números cuyo FICHERO contiene el texto indicado (al menos 4 letras): los cuelga de la cabecera (la crea si no existe) y retira (archivadas) las que se queden vacías; cambia el título que sea solo un resto del nombre del fichero por «Cabecera nº 73 (enero 2012)»; y pasa la CDU genérica (000) a la indicada o, si no se indica, a la de la cabecera. Caso que lo motivó: 2DArtist 2012, cuya guía se recicló tras el primer número. Si cambia la CDU MUEVE carpetas: ejecutar en el NAS. El ENSAYO fija qué números se tocan; aplicar exige el nº esperado del ensayo y deja un diario que «deshacer» devuelve.',
        params: [
            { nombre: 'cabecera', flag: '--cabecera', tipo: 'texto', etiqueta: 'Cabecera (nombre de la revista)', ejemplo: '2DArtist' },
            { nombre: 'fichero', flag: '--fichero', tipo: 'texto', etiqueta: 'Texto que llevan sus nombres de fichero', ejemplo: '2DAIssue' },
            { nombre: 'cdu', flag: '--cdu', tipo: 'texto', etiqueta: 'CDU para los números con 000 (opcional)', ejemplo: '741' },
            { nombre: 'esperados', flag: '--esperados', tipo: 'numero', etiqueta: 'Nº esperado (obligatorio al aplicar)', ejemplo: '7', ayuda: 'Al aplicar es obligatorio y tiene que ser el número que dio el ensayo.' },
            { nombre: 'forzaralcance', flag: '--forzar-alcance', tipo: 'switch', etiqueta: 'Forzar alcance (más de 200 números)' },
            { nombre: 'deshacer', flag: '--deshacer', tipo: 'texto', etiqueta: 'Deshacer un diario (en vez de reunir)', ejemplo: 'logs/diarios/reunir-numeros-revista-2027-01-02T10-00-00.jsonl' },
        ] }),
    S({ id: 'sanear-numeros-revista', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Quita a los números de revista los datos de un LIBRO homónimo (autor, sinopsis, editorial, Dewey) y afina su fecha',
        proposito: 'Hasta el 15-sep-2026 cada número de revista se buscaba por su TÍTULO en OpenLibrary/Google Books: «11.pdf» de L\'Histoire se llevó la ficha de «11/22/63» de Stephen King (sinopsis, autor, editorial, año, Dewey → CDU). Sin cabecera: todos los números afectados — quita autores (una revista no tiene), la sinopsis que NO habla de la revista, la editorial que no es la de la revista, las categorías de libro, Dewey/LCC, y corrige el año por el del nombre del fichero; conserva lo bueno (las sinopsis de la IA que vio el número, la editorial común) y NO toca lo que parece un libro catalogado como revista (lo lista). Con cabecera: además renombra, fija CDU/editorial/idioma/descripción y rehace fecha, nº y títulos con el periodo y la numeración de la carpeta. Con CDU MUEVE carpetas: ejecutar en el NAS. El ENSAYO fija qué números se tocan: aplicar solo toca esos (y cada uno solo si no cambió). Después, «limpiar-huerfanos».',
        params: [
            { nombre: 'contaminadas', flag: '--contaminadas', tipo: 'switch', etiqueta: 'Todos los números afectados (sin cabecera)' },
            { nombre: 'cabecera', flag: '--cabecera', tipo: 'texto', etiqueta: 'O solo esta cabecera', ejemplo: "l'historie" },
            { nombre: 'nombre', flag: '--nombre', tipo: 'texto', etiqueta: 'Nuevo nombre de la cabecera', ejemplo: "L'Histoire" },
            { nombre: 'cdu', flag: '--cdu', tipo: 'texto', etiqueta: 'CDU de la publicación', ejemplo: '94' },
            { nombre: 'editorial', flag: '--editorial', tipo: 'texto', etiqueta: 'Editorial de la publicación', ejemplo: 'Sophia Publications' },
            { nombre: 'idioma', flag: '--idioma', tipo: 'texto', etiqueta: 'Idioma de los números (ISO)', ejemplo: 'fr' },
            { nombre: 'descripcion', flag: '--descripcion', tipo: 'texto', etiqueta: 'Descripción de la cabecera', ejemplo: 'Revista francesa de divulgación histórica.' },
            { nombre: 'periodo', flag: '--periodo', tipo: 'texto', etiqueta: 'Años de la tirada', ejemplo: '2016 o 2009-2016' },
            { nombre: 'meses', flag: '--meses-del-nombre', tipo: 'switch', etiqueta: 'Los ficheros se llaman por el MES (1.pdf … 12.pdf, 7-8.pdf)' },
            { nombre: 'muestra', flag: '--muestra', tipo: 'texto', etiqueta: 'Nº y fecha de un número conocido', ejemplo: '419@2016-01' },
            { nombre: 'periodicidad', flag: '--periodicidad', tipo: 'texto', etiqueta: 'Periodicidad', ejemplo: 'mensual' },
        ] }),
    S({ id: 'auditar-equivalencias-cdu', cat: 'Metadatos y clasificación', escribe: true, aplica: '--reparar',
        resumen: 'Detecta equivalencias CDU aprendidas que contradicen a la tabla',
        proposito: 'La caché aprendida se consulta ANTES que la tabla, y el LCC se busca por CLASE: una decisión de la IA sobre UN libro («qa → inteligencia artificial») se convertía en regla para TODA la clase (242 libros de matemáticas). Distingue la contaminación de clase (se repara) de las equivalencias específicas que difieren de la tabla (NO se tocan: suelen ser más finas que ella). --reparar solo corrige la CACHÉ; los documentos afectados van aparte porque MUEVEN carpetas.',
        params: [] }),
    S({ id: 'completar-sinopsis', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Recupera la sinopsis por ISBN de los documentos que no la tienen',
        proposito: 'El 37% del catálogo no tenía sinopsis: la única tarea que la rellenaba (re-enriquecer-degradados) solo entra en documentos DEGRADADOS, y una ingesta sin IA deja documentos limpios pero vacíos. Busca por ISBN en el Fichero local (offline) y, si no está, en OpenLibrary y Google Books. SIN IA. OJO: el Fichero casi no tiene sinopsis (OpenLibrary la guarda en la OBRA y el volcado solo cargó EDICIONES: de 16.556, «solo fichero» recuperó 1), así que la vía útil son las APIs, con pausa y en tandas con «límite». Reanudable: sin «forzar» solo toca los que siguen sin sinopsis.',
        params: [
            { nombre: 'solofichero', flag: '--solo-fichero', tipo: 'switch', etiqueta: 'Solo Fichero local (sin red, sin riesgo de bloqueo)' },
            { nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Máximo de documentos', ejemplo: '500' },
            { nombre: 'pausa', flag: '--pausa', tipo: 'numero', etiqueta: 'Pausa entre documentos en ms (freno anti-bloqueo)', ejemplo: '400' },
            { nombre: 'forzar', flag: '--forzar', tipo: 'switch', etiqueta: 'Reemplazar la sinopsis existente' },
            { nombre: 'id', flag: '--id', tipo: 'texto', etiqueta: 'Un solo documento', ejemplo: '6a5e2b291d9c072868af9ff2' },
        ] }),
    S({ id: 'normalizar-permisos', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar',
        resumen: 'Deja todo el árbol CDU legible (carpetas 755, ficheros 644)',
        proposito: 'El material que entra de fuera trae sus propios permisos (copyFile/cp preservan el modo, rename conserva el del directorio): quedan carpetas sin bit de travesía que la app SÍ lee (corre con privilegios) pero que un rsync de copia de seguridad con otro usuario SALTA EN SILENCIO — huecos invisibles en el backup. Esto los normaliza. La ingesta ya lo hace sola con lo nuevo; esto arregla lo antiguo. Ejecutar en el NAS.',
        params: [
            { nombre: 'ruta', flag: '--ruta', tipo: 'texto', etiqueta: 'Limitar a una rama del árbol (para probar antes)', ejemplo: '8/82/82/audiolibros' },
        ] }),
    S({ id: 'separar-carpetas-compartidas', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar',
        resumen: 'Da carpeta propia a documentos que comparten una por colisión',
        proposito: 'Cuando varios documentos comparten una carpeta y se pisan los sidecars/portadas (el catálogo los tiene bien, solo mal alojados), mueve cada uno a su carpeta adyacente y corrige la BD. No reingesta ni usa IA.', params: [] }),
    S({ id: 'relocalizar-documentos', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar',
        resumen: 'Corrige ruta_base obsoletas buscando el fichero en el árbol',
        proposito: 'Cuando la carpeta de un documento no está donde dice la base, busca el fichero por su nombre en el árbol y corrige la ruta (y portada/imágenes/textos/audios). No mueve nada. Si el nombre aparece en varios sitios, no elige: lo señala. El ENSAYO fija qué fichas y a qué carpeta; aplicar solo hace eso, con diario que «deshacer» devuelve; más de 200, «forzar alcance».',
        params: [
            { nombre: 'coleccion', flag: '--coleccion', tipo: 'texto', etiqueta: 'Id de colección (opcional)', ejemplo: '6a53bbb3c0a40089cd18b956' },
            { nombre: 'forzaralcance', flag: '--forzar-alcance', tipo: 'switch', etiqueta: 'Forzar alcance (más de 200 fichas)' },
            { nombre: 'deshacer', flag: '--deshacer', tipo: 'texto', etiqueta: 'Deshacer un diario (en vez de relocalizar)', ejemplo: 'logs/diarios/relocalizar-documentos-2027-01-02T10-00-00.jsonl' },
        ] }),
    S({ id: 'restaurar-originales', cat: 'Integridad y disco', escribe: true, aplica: '--ejecutar',
        resumen: 'Recupera el fichero original desaparecido de la carpeta de un doc',
        proposito: 'Busca el .epub/.pdf que falta en Reintentos/Inbox/Cuarentena y lo copia de vuelta (copia NO destructiva; no borra el respaldo). No toca Mongo.', params: [] }),

    // ── Cuarentena y duplicados ──────────────────────────────────────────────
    S({ id: 'organizar-cuarentena', cat: 'Cuarentena y duplicados', escribe: true, aplica: '--ejecutar',
        resumen: 'Ordena Cuarentena en subcarpetas por categoría',
        proposito: 'Clasifica los depósitos en duplicados / no-identificados / otros. Hashea cada fichero y lo compara con la biblioteca para detectar duplicados reales.', params: [] }),
    S({ id: 'reprocesar-cuarentena', cat: 'Cuarentena y duplicados', escribe: true, aplica: '--ejecutar',
        resumen: 'Devuelve depósitos de Cuarentena al Inbox para recatalogar',
        proposito: 'Reingiere con el pipeline actual (que ya no descarta lo que tiene ISBN/ISSN válido). Mueve por rename atómico; borra el depósito solo tras confirmar la salida.', params: [] }),
    S({ id: 'resolver-duplicados', cat: 'Cuarentena y duplicados', escribe: true, aplica: '--ejecutar',
        resumen: 'Auto-resuelve el backlog de Cuarentena/duplicados',
        proposito: 'Mismo hash → borra el entrante (copia idéntica); formato distinto → conserva ambos (el entrante vuelve al Inbox); mismo formato y contenido distinto → lo deja en Cuarentena para que lo decidas tú.', params: [] }),
    S({ id: 'purgar-duplicados', cat: 'Cuarentena y duplicados', escribe: true, aplica: '--ejecutar',
        resumen: 'Purga SEGURA de Cuarentena/duplicados',
        proposito: 'Re-verifica por contenido que el gemelo catalogado sigue en disco ANTES de borrar. Si no está, no borra: podría ser la única copia.', params: [] }),
    S({ id: 'purgar-ilegibles', cat: 'Cuarentena y duplicados', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Retira PDFs catalogados ilegibles (estructura dañada)',
        proposito: 'Mueve el fichero a Cuarentena/ilegibles y borra su documento + carpeta. Necesita poppler. Deja de haber registros apuntando a ficheros rotos.', params: [] }),
    S({ id: 'sanear-catalogo', cat: 'Cuarentena y duplicados', escribe: true, aplica: '--ejecutar',
        resumen: 'Sanea el catálogo con el pipeline actual (re-home + portadas)',
        proposito: 'Deshace daños de ingestas viejas, sin red y sin pérdida. Con «reclasificar» re-ingiere cómics mal archivados (usa IA).',
        params: [
            { nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite (para probar)', ejemplo: '50' },
            { nombre: 'reclasificar', flag: '--reclasificar', tipo: 'switch', etiqueta: 'Reclasificar cómics (usa IA)' },
        ] }),

    // ── Obras, series y colecciones ──────────────────────────────────────────
    S({ id: 'agrupar-en-obra', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Agrupa documentos sueltos en UNA obra multivolumen',
        proposito: 'Reúne varios documentos bajo una sola CDU y una carpeta (<cdu>/obras/<obra>/vol-N). Para colecciones catalogadas tomo a tomo sin ISBN. Mueve ficheros (nunca borra); si el destino existe, salta ese tomo; las colecciones que queden vacías se RETIRAN (archivadas). El ENSAYO fija a qué fichas alcanza: aplicar solo toca esas (y cada una solo si no cambió), exige el nº esperado del ensayo y, por encima del tope (200), «forzar alcance». Deja un diario en logs/diarios/ que «deshacer» devuelve. ⚠ Copia de seguridad antes de aplicar.',
        params: [
            { nombre: 'patron', flag: '--patron', tipo: 'texto', etiqueta: 'Patrón (regex sobre nombre_archivo)', ejemplo: 'Encyclopedie.*cbz$' },
            { nombre: 'titulo', flag: '--titulo', tipo: 'texto', etiqueta: 'Título de la obra', ejemplo: 'Grabados de la Encyclopédie' },
            { nombre: 'cdu', flag: '--cdu', tipo: 'texto', etiqueta: 'CDU', ejemplo: '76' },
            { nombre: 'esperados', flag: '--esperados', tipo: 'numero', etiqueta: 'Nº esperado (obligatorio al aplicar)', ejemplo: '16', ayuda: 'Al aplicar es obligatorio y tiene que ser el número que dio el ensayo; si no, no toca nada.' },
            { nombre: 'forzaralcance', flag: '--forzar-alcance', tipo: 'switch', etiqueta: 'Forzar alcance (más de 200 fichas)' },
            { nombre: 'deshacer', flag: '--deshacer', tipo: 'texto', etiqueta: 'Deshacer un diario (en vez de agrupar)', ejemplo: 'logs/diarios/agrupar-en-obra-2027-01-02T10-00-00.jsonl' },
        ] }),
    S({ id: 'unificar-serie-revista', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Unifica una serie (colección de números) catalogada a trozos',
        proposito: 'Un tipo, una CDU, una carpeta (<cdu>/revistas/<issn>/<clave>). El título manda sobre el numero_issue guardado. El ENSAYO fija qué números y a qué carpeta; aplicar solo hace eso (y a cada número solo si no cambió), exige el nº esperado del ensayo y, por encima de 200, «forzar alcance». Deja un diario que «deshacer» devuelve. ⚠ Copia de seguridad antes: toca cientos de documentos.',
        params: [
            { nombre: 'coleccion', flag: '--coleccion', tipo: 'texto', etiqueta: 'Id de colección', ejemplo: '6a53bbb3c0a40089cd18b956' },
            { nombre: 'cdu', flag: '--cdu', tipo: 'texto', etiqueta: 'CDU', ejemplo: '741.5' },
            { nombre: 'esperados', flag: '--esperados', tipo: 'numero', etiqueta: 'Nº esperado (obligatorio al aplicar)', ejemplo: '692', ayuda: 'Al aplicar es obligatorio y tiene que ser el número que dio el ensayo.' },
            { nombre: 'forzaralcance', flag: '--forzar-alcance', tipo: 'switch', etiqueta: 'Forzar alcance (más de 200 números)' },
            { nombre: 'deshacer', flag: '--deshacer', tipo: 'texto', etiqueta: 'Deshacer un diario (en vez de unificar)', ejemplo: 'logs/diarios/unificar-serie-revista-2027-01-02T10-00-00.jsonl' },
        ] }),
    S({ id: 'agrupar-hermanos', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Agrupa en obras los tomos con nº romano/final en el título',
        proposito: '«Título, I» · «Título, II» que la ingesta no detecta sola. SEGURO: exige ≥2 hermanos con el mismo prefijo y números distintos.', params: [] }),
    S({ id: 'consolidar-obras', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Reúne los tomos dispersos de una obra en su carpeta canónica',
        proposito: 'Reubica cada tomo a <cdu>/obras/<obra>/vol-N. Córrelo después de «backfill-volumen-tomo» si hubo colisiones vol-x.', params: [] }),
    S({ id: 'backfill-volumen-tomo', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Rellena volumen_numero en tomos que lo tenían nulo',
        proposito: 'Re-parsea el número desde el nombre («…Vol1.pdf»). No mueve carpetas (eso lo hace «consolidar-obras» después).', params: [] }),
    S({ id: 'consolidar-colecciones', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Funde colecciones de libros duplicadas por nº en el nombre',
        proposito: '«Alianza Cien 15» + «Alianza 100 10» → una sola + coleccion_numero.', params: [] }),
    S({ id: 'unificar-colecciones', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Funde colecciones iguales por mayúsculas/acentos/ISSN',
        proposito: 'Agrupa por componentes conexos (nombre normalizado o ISSN compartido), elige canónica y reasigna miembros.', params: [] }),
    S({ id: 'limpiar-colecciones-falsas', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Libro colgando de una colección-basura de 1 miembro',
        proposito: 'Reprocesa «nuevo desde cero» (re-lee el CIP) el libro que quedó ligado a una colección falsa, y borra la colección vacía.', params: [] }),
    S({ id: 'sanear-colecciones-issn', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Colecciones con nombre-placeholder → nombre real por ISSN',
        proposito: 'Su propio ISSN, un DOI de Springer o «Creator:…» como nombre → nombre real por ISSN (Wikidata, sin IA); funde o renombra.', params: [] }),
    S({ id: 'sanear-nombres-serie-issn', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar',
        resumen: 'Serie cuyo nombre es un título de libro → nombre por ISSN',
        proposito: 'La 1ª monografía se llevó su título a la cabecera. Resuelve el nombre autoritativo por ISSN (Wikidata → ISSN Portal). Solo renombra.', params: [] }),
    S({ id: 'purgar-multipart', cat: 'Obras, series y colecciones', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Purga una obra multivolumen mal catalogada para re-ingerir',
        proposito: 'Borra la obra + tomos de la BD y MUEVE sus carpetas a la Papelera (recuperable).',
        params: [{ nombre: 'objetivo', tipo: 'texto', requerido: true, multi: true, etiqueta: 'ISBN de obra o título (uno por línea)', ejemplo: '0787653624' }] }),

    // ── Revistas ─────────────────────────────────────────────────────────────
    S({ id: 'reclasificar-libros', cat: 'Revistas', escribe: true, aplica: '--ejecutar',
        resumen: 'Libros mal clasificados como revista → libro',
        proposito: 'Por señal fuerte (ISBN en el nombre, título-artefacto). Solo BD, reversible.', params: [] }),
    S({ id: 'reclasificar-revistas-a-libros', cat: 'Revistas', escribe: true, aplica: '--ejecutar',
        resumen: '«Revista» que es libro por colección-de-1 con señal fuerte',
        proposito: 'CIP o prefijo de editorial y sin ISSN: reprocesa nuevo desde cero y borra la colección falsa.', params: [] }),
    S({ id: 'reclasificar-revistas-por-senal', cat: 'Revistas', escribe: true, aplica: '--ejecutar',
        resumen: 'Revistas que son libro por CIP / ISBN propio / editorial',
        proposito: 'Complementa al anterior (no por colección, sino por señal directa).', params: [] }),

    // ── Autores y editoriales ────────────────────────────────────────────────
    S({ id: 'enriquecer-autores', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Foto + bio + seudónimos de autores (gratis, sin IA)',
        proposito: 'Desde OpenLibrary + Wikidata + Wikipedia, en tandas de 25. Solo autores con libros a los que les falte. Conservador salvo «sobrescribir».',
        params: [
            { nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite', ejemplo: '50' },
            { nombre: 'sobrescribir', flag: '--sobrescribir', tipo: 'switch', etiqueta: 'Sobrescribir lo existente' },
        ] }),
    S({ id: 'roles-autores', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Contribuciones (traductor/ilustrador…) e idioma original',
        proposito: 'Desde OpenLibrary + Fichero por ISBN, SIN IA, tandas de 25. Conservador: no pisa lo que ya haya.',
        params: [{ nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite', ejemplo: '100' }] }),
    S({ id: 'separar-autores-fusionados', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Un registro de autor que son varias personas → una por nombre',
        proposito: 'Reparte «Rochegrosse & Rackham & Clarke» en una persona por nombre, resuelta como en la ingesta.', params: [] }),
    S({ id: 'unificar-autores-grafia', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Funde autores iguales por mayúsculas/acentos',
        proposito: '«JEAN TOUCHARD» = «Jean Touchard». ESTRICTO: por nombre normalizado, nunca por parecido.', params: [] }),
    S({ id: 'recuperar-contribuciones', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Repara contribuciones que apuntan a un autor inexistente',
        proposito: 'Reconstruye el nombre por ISBN (Fichero + OpenLibrary, sin IA) y lo re-resuelve. Solo toca refs rotas.', params: [] }),
    S({ id: 'marcar-autores-basura', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Marca «[?]_» los autores artefacto (Creator:, URLs, ISBNs)',
        proposito: 'Para filtrarlos en el panel y reingerir a mano. NO borra: solo renombra. Con «quitar» retira el prefijo.',
        params: [{ nombre: 'quitar', flag: '--quitar', tipo: 'switch', etiqueta: 'Quitar el prefijo en vez de ponerlo' }] }),
    S({ id: 'reclasificar-editoriales', cat: 'Autores y editoriales', escribe: true, aplica: '--ejecutar',
        resumen: 'Reclasifica el campo editorial en lote (cascada de fuentes)',
        proposito: 'Busca la casa real (Fichero → OpenLibrary → Google → IA opcional) e informa por transición. Para depurar en masa (p. ej. «ePubLibre»).',
        params: [
            { nombre: 'editorial', flag: '--editorial', tipo: 'texto', etiqueta: 'Editorial a corregir', ejemplo: 'ePubLibre' },
            { nombre: 'id', flag: '--id', tipo: 'texto', etiqueta: 'Id de una editorial (alternativa)' },
            { nombre: 'sin', flag: '--sin-editorial', tipo: 'switch', etiqueta: 'Solo los que no tienen editorial' },
            { nombre: 'todos', flag: '--todos', tipo: 'switch', etiqueta: 'Todos' },
            { nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite', ejemplo: '500' },
            { nombre: 'ia', flag: '--ia', tipo: 'switch', etiqueta: 'Permitir IA (de pago)' },
        ] }),

    // ── Metadatos y clasificación ────────────────────────────────────────────
    S({ id: 'cotejar-por-isbn', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Corrige título y CDU con autoridad del Fichero (por ISBN, sin IA)',
        proposito: 'Para libros con ISBN, el TÍTULO y la CDU del Fichero local (OL+BNE) PRIMAN sobre los catalogados (escaneos descuidados: título = nombre de la serie/editorial, truncado, artefacto; CDU 000). La CDU DIRECTA de BNE prima aunque difiera; la derivada del Dewey/LC por crosswalk (más gruesa) solo rellena una CDU 000/ausente. SALVAGUARDA: solo se aplica si el ISBN se CORROBORA por el nombre de archivo (evita el ISBN equivocado o COMPARTIDO tipo Osprey). Cambiar la CDU MUEVE la carpeta. Alcance con «títulos»/«CDU» (ambos si no marcas ninguno). «Solo informe CDU» compara sin tocar. Offline, sin IA. ⚠ Copia de seguridad antes de aplicar (toca muchos documentos).',
        params: [
            { nombre: 'titulos', flag: '--titulos', tipo: 'switch', etiqueta: 'Corregir títulos' },
            { nombre: 'cdu', flag: '--cdu', tipo: 'switch', etiqueta: 'Corregir CDU (mueve la carpeta)' },
            { nombre: 'solo000', flag: '--solo-000', tipo: 'switch', etiqueta: 'Solo CDU 000 (sin clasificar)' },
            { nombre: 'clasificacion', flag: '--clasificacion', tipo: 'switch', etiqueta: 'Solo informe de CDU (lectura)' },
            { nombre: 'desde', flag: '--desde', tipo: 'texto', etiqueta: 'Desde fecha de ingreso (YYYY-MM-DD)', ejemplo: '2026-01-01' },
            { nombre: 'ultimos', flag: '--ultimos', tipo: 'numero', etiqueta: 'Solo los N últimos (por ingreso)', ejemplo: '1000' },
            { nombre: 'primeros', flag: '--primeros', tipo: 'numero', etiqueta: 'Solo los N primeros (por ingreso)', ejemplo: '1000' },
            { nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Ojear N (sin ordenar)', ejemplo: '200' },
        ] }),
    S({ id: 'limpiar-titulos', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Limpia la puntuación ISBD de los títulos (« :» final y «::»)',
        proposito: 'Muchos títulos del volcado BNE (MARC 245) arrastran un «:» colgante al final o un «::» que separa TÍTULO :: SUBTÍTULO. Los quita: divide en «::» (el resto pasa al subtítulo solo si no tenía uno) y suelta los dos-puntos finales. NO toca un «:» interior legítimo («Sapiens: de animales a dioses»). Es la misma limpieza que ya aplica la ingesta al leer del Fichero; aquí se propaga a lo ya catalogado. Solo texto (no mueve carpetas). DRY-RUN por defecto.',
        params: [{ nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite (para probar)', ejemplo: '200' }] }),
    S({ id: 're-enriquecer-degradados', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Re-enriquece (sobrescribiendo) lotes ingeridos con APIs caídas',
        proposito: 'Título = nombre de archivo, cdu «00», sin autor… Con un ISBN, rellena autor/editorial desde OL/Fichero (autoritativo). No mueve ficheros.', params: [] }),
    S({ id: 'reidentificar-sin-isbn', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Recupera el ISBN del propio fichero (miembros de colección) + pivote al Fichero/APIs',
        proposito: 'Los miembros de colección (p. ej. TXtras) se catalogaron por el nombre SIN abrir el fichero → 0 ISBN. Abre EPUB/PDF/MOBI, extrae el ISBN (SIN IA) y, con él, rellena título/autor/editorial/sinopsis/idioma desde el Fichero y las APIs gratuitas. Solo huecos; reanudable (solo mira los sin ISBN). Por defecto: miembros de colección. Debe correr donde estén los ficheros.',
        params: [
            { nombre: 'coleccion', flag: '--coleccion', tipo: 'texto', etiqueta: 'Colección (id o nombre)', ejemplo: 'TXtras' },
            { nombre: 'todos', flag: '--todos', tipo: 'switch', etiqueta: 'TODOS los sin ISBN (no solo colecciones)' },
            { nombre: 'forzar', flag: '--forzar', tipo: 'switch', etiqueta: 'Forzar aunque ya tenga ISBN (re-cotejar; exige acotar)' },
            { nombre: 'conia', flag: '--con-ia', tipo: 'switch', etiqueta: 'Con IA (leer ISBN por barras/visión + enriquecer)' },
            { nombre: 'cdu', flag: '--cdu', tipo: 'switch', etiqueta: 'Investigar/forzar CDU del Dewey/LCC (crosswalk; mueve carpeta)' },
            { nombre: 'sinapis', flag: '--sin-apis', tipo: 'switch', etiqueta: 'Solo Fichero local (sin OpenLibrary/Google)' },
            { nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite (para probar)', ejemplo: '20' },
        ] }),
    S({ id: 'recuperar-titulo-original', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Backfill del título original (obras traducidas), sin IA',
        proposito: 'Abre el EPUB/PDF y lee «Título original:» de la página de créditos. Debe correr donde estén los ficheros.', params: [] }),
    S({ id: 'reparar-pdf-como-papel', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Repara PDF/EPUB digitales marcados por error como «papel»',
        proposito: 'Re-etiqueta digital, recorta a 6 imágenes (resto a la Papelera), restaura el fichero si faltaba y corrige la BD.', params: [] }),
    S({ id: 'describir-clasificaciones', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Backfill de descripciones CDU+Dewey+LCC que faltan (IA+caché)',
        proposito: 'La versión «de una sentada» de lo que el Conformador hace en tandas.',
        params: [{ nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite (para probar)', ejemplo: '20' }] }),

    // ── Imágenes y portadas ──────────────────────────────────────────────────
    S({ id: 'reparar-portadas', cat: 'Imágenes y portadas', escribe: true, aplica: '--ejecutar',
        resumen: 'Repara portadas faltantes / imágenes de carrusel rotas',
        proposito: 'Poda referencias muertas y re-resuelve la portada con el LECTOR de cada formato (PDF/DjVu/cómic 1ª página, EPUB cubierta declarada, MOBI/AZW por EXTH, CHM imagen del paquete). Si el fichero no da cubierta (Word/RAR/ZIP, CHM de solo texto, MOBI con DRM) o no hay fichero (software/ISO), último recurso: portada REMOTA por ISBN (OpenLibrary + Amazon + Google Books). «forzar» re-extrae aunque exista (exige acotar con id o patrón) y, salvo con id, respeta la portada puesta por el usuario; «invertir» fuerza la vuelta del negativo. «Solo sin portada» se suma a id/patrón. El ENSAYO fija a qué documentos alcanza: aplicar (salvo con id) solo toca esos.',
        params: [
            { nombre: 'sinportada', flag: '--sin-portada', tipo: 'switch', etiqueta: 'Solo los que NO tienen portada (rápido; se suma a id/patrón)' },
            { nombre: 'id', flag: '--id', tipo: 'texto', etiqueta: 'Id de un documento', ejemplo: '6a5e2b291d9c072868af9ff2' },
            { nombre: 'patron', flag: '--patron', tipo: 'texto', etiqueta: 'Patrón (regex sobre nombre_archivo)', ejemplo: 'Encyclopedie.*cbz$' },
            { nombre: 'forzar', flag: '--forzar', tipo: 'switch', etiqueta: 'Re-extraer aunque exista (exige id o patrón)' },
            { nombre: 'invertir', flag: '--invertir', tipo: 'switch', etiqueta: 'Invertir el negativo (con «forzar»)' },
        ] }),
    S({ id: 'diagnosticar-irreparables', cat: 'Imágenes y portadas', escribe: false, aplica: null,
        resumen: 'Por qué un documento está sin portada y si es recuperable',
        proposito: 'Solo diagnóstico (no escribe). Para cada documento sin portada prueba en orden: fichero rasterizable → cubierta embebida (EPUB/MOBI/CHM) → imagen suelta en la carpeta → carátula ID3 de audio → portada remota por ISBN. Resume cuántos son recuperables y cuántos IRREPARABLES de verdad, con el motivo. «remoto» comprueba de verdad la portada por ISBN (hace red).',
        params: [
            { nombre: 'remoto', flag: '--remoto', tipo: 'switch', etiqueta: 'Comprobar de verdad la portada remota por ISBN (red)' },
            { nombre: 'id', flag: '--id', tipo: 'texto', etiqueta: 'Id de un documento', ejemplo: '6a5e2b291d9c072868af9ff2' },
        ] }),
    S({ id: 'corregir-polaridad-cbz', cat: 'Imágenes y portadas', escribe: true, aplica: '--ejecutar',
        resumen: 'Corrige láminas bitonales en negativo dentro de un cbz',
        proposito: 'Reescribe cada PNG con la paleta al revés SIN recomprimir (minutos). Verifica página a página; idempotente. Se le da una ruta de cbz o una carpeta.',
        params: [{ nombre: 'ruta', tipo: 'texto', requerido: true, multi: true, etiqueta: 'Ruta(s) de cbz o carpeta (una por línea)', ejemplo: '/app/CDU/7/76/76/obras/Grabados de la Encyclopédie' }] }),

    // ── Inbox ────────────────────────────────────────────────────────────────
    S({ id: 'utilidades', cat: 'Inbox', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Operaciones manuales sobre carpetas del Inbox',
        proposito: 'expandir · aplanar · limpiar · comprimir · renombrar, previas a la ingesta. Rehúsa aplicar si el vigilante está activo. Las rutas son relativas al Inbox; admite comodín «carpeta/*».',
        params: [
            { nombre: 'operacion', tipo: 'texto', requerido: true, etiqueta: 'Operación', ejemplo: 'aplanar', ayuda: 'expandir · expandir-aqui · aplanar · limpiar · comprimir · renombrar' },
            { nombre: 'rutas', tipo: 'texto', requerido: true, multi: true, etiqueta: 'Ruta(s) relativas al Inbox (una por línea)', ejemplo: 'Grabados/*' },
            { nombre: 'propagar', flag: '--propagar', tipo: 'switch', etiqueta: 'Propagar a subcarpetas' },
            { nombre: 'unicas', flag: '--solo-unicas', tipo: 'switch', etiqueta: '(aplanar) solo carpetas de 1 fichero' },
        ] }),

    // ── Infraestructura ──────────────────────────────────────────────────────
    S({ id: 'reindexar-busqueda', cat: 'Infraestructura', escribe: false, aplica: null,
        resumen: 'Reconstruye el índice de búsqueda (busqueda.db)',
        proposito: 'Derivado y seguro: vacía y re-inserta desde Mongo. Úsalo tras el 1er despliegue o una recuperación. Mientras no exista, la búsqueda cae a $regex.', params: [] }),
    // Cambia índices y validadores de la base y no tiene ensayo: pide la contraseña aunque no tenga modo «aplicar»
    // (encargo 21, V-16).
    S({ id: 'setup-mongo', cat: 'Infraestructura', escribe: true, aplica: null, pideClave: true,
        resumen: 'Crea índices + validadores de Mongo (idempotente)',
        proposito: 'Seguro de ejecutar varias veces. Córrelo tras tocar el esquema.', params: [] }),
    S({ id: 'describir-cdus', cat: 'Metadatos y clasificación', escribe: true, aplica: '--ejecutar',
        resumen: 'Backfill de descripciones SOLO-CDU (predecesora)',
        proposito: 'Variante solo-CDU de «describir-clasificaciones».',
        params: [{ nombre: 'limite', flag: '--limite', tipo: 'numero', etiqueta: 'Límite', ejemplo: '5' }] }),
    S({ id: 'retirar-bne-cdus', cat: 'Infraestructura', escribe: true, aplica: '--ejecutar', peligroso: true,
        resumen: 'Elimina de Atlas la colección retirada bne_cdus',
        proposito: 'Redundante: el Fichero trae el volcado BNE completo. Muestra tamaño en dry-run.', params: [] }),
];

const POR_ID = new Map(CATALOGO_SCRIPTS.map((s) => [s.id, s]));

/** Un script de la lista blanca por id, o null si no está permitido. */
export function scriptPorId(id) {
    return POR_ID.get(String(id || '')) || null;
}

/**
 * Valor de un parámetro válido: sin caracteres de control (nada que rompa un argumento o inyecte líneas) y que NO
 * EMPIECE POR GUION (encargo 21, V-1). Los scripts buscan sus opciones en cualquier posición
 * (`process.argv.includes('--ejecutar')`), así que un «--ejecutar» escrito en una casilla de texto convertía un
 * ensayo en una aplicación de verdad sin pedir la contraseña. Se mira cada línea de un `multi` por separado.
 */
function valorLimpio(v, { multi = false } = {}) {
    const s = String(v);
    // Nunca NUL. En multi se permiten saltos de línea (se separan fuera); en simple, no.
    if (s.includes('\0')) return null;
    if (!multi && /[\r\n]/.test(s)) return null;
    if (/^\s*-/.test(s)) return null;
    return s;
}

// QUIÉN GASTA IA (encargo 21, V-14), para que el panel lo diga antes de lanzar. «puede»: llega al clasificador de
// CDU, a las descripciones o al agente, que usan la IA como último recurso; «opcional»: solo con su interruptor;
// «minima»: una llamada de prueba por clave; «no»: COMPROBADO que no la usa. La rotación de visión usa primero los
// proveedores gratuitos: Gemini de pago solo si está activado y los gratuitos se han agotado.
// Lo que NO está aquí sale `ia: null` («Sin clasificar», encargo 29, AD-2): un script nuevo no se anuncia como
// gratuito sin que nadie lo haya mirado. Cómo se comprobaron los «no» (2-ene-2027): por sus imports no llegan a
// utils/vision.js ni a utils/gemini.js; los que sí llegan se miró a mano qué camino siguen —dry-run (modo plan: no
// inspecciona), completar-sinopsis (sinIA explícito), separar-carpetas-compartidas (re-extracción sin IA),
// reparar-portadas y diagnosticar-irreparables (solo detectarTipo del orquestador), utilidades (operaciones de disco)—.
const SIN_IA_COMPROBADO = [
    'dry-run', 'diagnostico-revistas', 'diagnostico-revistas-libro', 'buscar-sin-autor', 'auditoria-integridad',
    'muestra-fichero', 'listar-modelos-groq', 'integridad', 'limpiar-huerfanos', 'referencias-colgantes',
    'regenerar-registros', 'reunir-numeros-revista', 'sanear-numeros-revista', 'completar-sinopsis',
    'normalizar-permisos', 'separar-carpetas-compartidas', 'relocalizar-documentos', 'restaurar-originales',
    'organizar-cuarentena', 'reprocesar-cuarentena', 'resolver-duplicados', 'purgar-duplicados', 'purgar-ilegibles',
    'sanear-catalogo', 'agrupar-en-obra', 'unificar-serie-revista', 'agrupar-hermanos', 'consolidar-obras',
    'backfill-volumen-tomo', 'consolidar-colecciones', 'unificar-colecciones', 'limpiar-colecciones-falsas',
    'sanear-colecciones-issn', 'sanear-nombres-serie-issn', 'purgar-multipart', 'reclasificar-libros',
    'reclasificar-revistas-a-libros', 'reclasificar-revistas-por-senal', 'enriquecer-autores',
    'separar-autores-fusionados', 'unificar-autores-grafia', 'marcar-autores-basura', 'limpiar-titulos',
    'recuperar-titulo-original', 'reparar-pdf-como-papel', 'reparar-portadas', 'diagnosticar-irreparables',
    'corregir-polaridad-cbz', 'utilidades', 'reindexar-busqueda', 'setup-mongo', 'retirar-bne-cdus',
];
const IA_POR_SCRIPT = {
    ...Object.fromEntries(SIN_IA_COMPROBADO.map((id) => [id, 'no'])),
    'verificar-gemini': 'minima',
    'inspeccionar-estructura': 'puede',
    'reparar-cdu-contaminada': 'puede',
    'auditar-equivalencias-cdu': 'puede',
    'cotejar-por-isbn': 'puede',
    'roles-autores': 'puede',
    'recuperar-contribuciones': 'puede',
    're-enriquecer-degradados': 'puede',
    'describir-clasificaciones': 'puede',
    'describir-cdus': 'puede',
    'reclasificar-editoriales': 'opcional',
    'reidentificar-sin-isbn': 'opcional',
};
const IA_DETALLE = {
    no: 'No usa IA (comprobado).',
    minima: 'Una llamada mínima de prueba por cada clave configurada (también la de pago, si la hay).',
    puede: 'Puede usar IA como último recurso. La rotación usa primero los proveedores gratuitos; Gemini de pago solo si está activado y los gratuitos se han agotado.',
    opcional: 'Solo usa IA si marcas su opción de IA. Entonces, como la rotación: gratuitos primero, Gemini de pago al final.',
};

/**
 * Construye el ARGV para spawn a partir de un script de la lista blanca y los valores del formulario.
 * Devuelve { ok, argv, motivo? }. NO se ejecuta nada aquí: solo se arma el array de argumentos.
 * `aplicar` = true añade el flag de aplicación del script (p. ej. --ejecutar / --reparar).
 */
export function construirArgv(script, valores = {}, aplicar = false) {
    if (!script) return { ok: false, motivo: 'script no permitido' };
    const v = valores || {};
    const argv = [];

    for (const p of script.params || []) {
        const bruto = v[p.nombre];
        if (p.tipo === 'switch') {
            if (bruto === true || bruto === 'true' || bruto === 1 || bruto === '1') argv.push(p.flag);
            continue;
        }
        // texto / numero
        const vacio = bruto === undefined || bruto === null || String(bruto).trim() === '';
        if (vacio) {
            if (p.requerido) return { ok: false, motivo: `falta el parámetro «${p.etiqueta || p.nombre}»` };
            continue;
        }
        const partes = p.multi ? String(bruto).split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : [String(bruto).trim()];
        for (const parte of partes) {
            let limpio = valorLimpio(parte, { multi: false });
            if (limpio === null) return { ok: false, motivo: `valor no válido en «${p.etiqueta || p.nombre}» (no puede empezar por «-» ni llevar caracteres de control)` };
            if (p.soloNombreEnLogs) {
                // Solo un NOMBRE de fichero (sin carpetas), y siempre dentro de logs/informes/.
                const nombre = limpio.split(/[\\/]/).pop();
                if (!/^[\w .()-]{1,80}\.txt$/i.test(nombre) || nombre.startsWith('.')) {
                    return { ok: false, motivo: `«${p.etiqueta || p.nombre}»: pon solo un nombre acabado en .txt (se guarda en logs/informes/)` };
                }
                limpio = `logs/informes/${nombre}`;
            }
            if (p.tipo === 'numero' && !/^-?\d+$/.test(limpio)) return { ok: false, motivo: `«${p.etiqueta || p.nombre}» debe ser un número` };
            if (p.flag) argv.push(p.flag);
            argv.push(limpio);
        }
    }

    if (aplicar && script.aplica) argv.push(script.aplica);
    return { ok: true, argv };
}

/** Metadatos para el panel (sin nada sensible; es lo que se sirve al cliente). */
export function catalogoParaPanel() {
    return CATALOGO_SCRIPTS.map((s) => ({
        id: s.id, cat: s.cat, resumen: s.resumen, proposito: s.proposito,
        escribe: !!s.escribe, peligroso: !!s.peligroso, aplica: s.aplica || null,
        // Campos nuevos (encargo 21): si pide la contraseña siempre, y si gasta IA.
        pide_clave: !!s.pideClave,
        // Sin clasificar = null (no «no»): quien lo lea debe suponer que PUEDE gastar (encargo 29, AD-2).
        ia: IA_POR_SCRIPT[s.id] ?? null,
        ia_detalle: IA_POR_SCRIPT[s.id] ? IA_DETALLE[IA_POR_SCRIPT[s.id]] : 'Sin clasificar',
        params: (s.params || []).map((p) => ({
            nombre: p.nombre, tipo: p.tipo, etiqueta: p.etiqueta, ayuda: p.ayuda || '',
            ejemplo: p.ejemplo || '', requerido: !!p.requerido, multi: !!p.multi,
        })),
    }));
}
