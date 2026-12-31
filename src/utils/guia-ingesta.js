/**
 * GUÍA DE INGESTA — sidecar autoritativo POR CARPETA (`_guia.json`) que el usuario define (explorador del
 * panel o a mano) y el VIGILANTE OBEDECE. Unifica las dos caras de la «ingesta guiada»:
 *
 *   1) PERFIL (pistas): sesgan tipo/APIs/prompts de IA, pero son señales DÉBILES (T4). La realidad se impone:
 *      un ISBN/CIP/ISSN propio o el Fichero SIEMPRE ganan a la pista (ver discriminador · clasificarTipo).
 *   2) ACCIÓN de la carpeta: qué hacer con ESTA carpeta antes/al catalogar.
 *
 * Formato de `_guia.json` (todos los campos opcionales):
 * {
 *   "perfil": {
 *     "tipo_probable": "comic"|"revista"|"libro"|"articulo"|"apuntes"|"capitulo",
 *     "naturaleza": "comic"|"novela-grafica"|"academico"|…,
 *     "coleccion": "…", "obra": "…", "enciclopedia": "…",
 *     "idioma_probable": "es", "editorial_probable": "…", "materia_cdu": "82"
 *   },
 *   "accion": "normal"|"omitir"|"aplanar"|"explotar"|"intacta",
 *   "adjuntar_a": { "coleccion": "…" } | { "doc": "<nombre_archivo|isbn>" },   // solo para accion:"intacta"
 *   "archivos": { "<nombre>": { "omitir": true } }                             // overrides por fichero
 * }
 *
 * Cada carpeta lleva su PROPIO `_guia.json`, y el PERFIL SE HEREDA: para cada fichero se sube hasta la raíz del
 * Inbox y cada pista la da la guía más cercana (perfilHeredado). Antes cada documento leía solo la guía de su
 * carpeta, y con el agente de estructura el significado se reparte por niveles: la SERIE dos carpetas arriba,
 * la MATERIA justo encima. La ACCIÓN, en cambio, es de cada carpeta y no se hereda. El sidecar es un
 * ACCESORIO (empieza por «_») → el recolector del vigilante ya lo ignora y no se cataloga.
 *
 * Campos que añadió el agente de estructura (utils/guias-estructura.js):
 *   perfil.sin_coleccion: true → esta carpeta NO forma colección con su nombre (editorial, materia, cajón).
 *                                Transparente para la herencia: no corta la colección de una serie de arriba.
 *   perfil.origen: 'agente'    → guía GENERADA. Solo esas se reescriben; las del usuario no se tocan jamás.
 *   perfil.materia_cdu         → ya existía, pero solo llegaba a los prompts de visión; ahora la usa también la
 *                                ingesta SIN IA para rellenar o precisar la CDU (clasificador-cdu·contrastarCduCarpeta).
 *   perfil.cabecera / .issn    → REVISTAS: nombre canónico de la publicación y su ISSN comprobado. Solo afectan a
 *                                los documentos que resulten ser revista (servicio-ingesta); se heredan, así que las
 *                                subcarpetas por año de una tirada cuelgan de la misma cabecera.
 *   perfil.periodicidad        → REVISTAS: mensual, trimestral… (comprueba los nº de issue contra la muestra).
 *   perfil.periodo             → REVISTAS: { desde, hasta } — años de la tirada (del nombre de la carpeta o de la IA).
 *                                Al ingerir, un año fuera del periodo se corrige o se retira (revistas·afinarFechaNumero).
 *   perfil.numeracion          → REVISTAS: qué son los números de los nombres de fichero: 'mes' («1.pdf» = enero,
 *                                «7-8.pdf» = julio-agosto), 'numero' (nº de la revista) o 'fecha'.
 *   perfil.muestra             → REVISTAS: { fichero, numero, anio, mes } leídos por la VISIÓN en la portada del primer
 *                                número al inspeccionar la carpeta: calibra los nº de issue de los demás.
 *   perfil.descripcion         → REVISTAS: descripción de la publicación (la visión) → la de la cabecera.
 *   perfil.cabecera_verificada → REVISTAS: el nombre de la cabecera se LEYÓ en la portada, no del nombre de carpeta
 *                                (que puede venir con erratas u ofuscado): puede corregir el de la cabecera ya catalogada.
 *   desglose                   → accion:'desglose': principal / orden de lectura / títulos de capítulo.
 */
import { esContenedor, esContenedorOpaco, defectoContenedor } from './contenedores.js';
import fs from 'fs/promises';
import path from 'path';
import { validarISSN } from './identificadores.js';

export const NOMBRE_GUIA = '_guia.json';

// Acciones de carpeta que entiende el vigilante:
//   · normal   → clasificación habitual (colección / obra / doc suelto / libro escaneado).
//   · omitir   → NO catalogar nada de esta carpeta (se deja intacta en el Inbox).
//   · aplanar  → si contiene UNA sola subcarpeta, sube su contenido un nivel (deshace anidamientos inútiles).
//   · explotar → libera SUS ficheros en la carpeta que la contiene y la elimina (los trata como sueltos allí).
//   · intacta  → la carpeta es UNA COSA: se conserva ÍNTEGRA en el árbol CDU y deja UN registro que apunta a
//                ella (naturaleza:'material', con explorador de ficheros). Su contenido NO se procesa ni se
//                decide qué es. NO es transmedia: eso es una colección de ficheros de VARIOS tipos que se
//                catalogan POR SEPARADO (un doc por PDF, por audiolibro…). Enrutar `intacta` por transmedia era
//                el fallo del test 67: su análisis no cuenta las imágenes → una carpeta de 142 páginas
//                escaneadas salía con CERO documentos y quedaba invisible.
//   · obra     → TODOS los documentos de la carpeta son TOMOS de UNA obra multivolumen (título = la carpeta).
//   · software → paquete de software: se conserva VERBATIM en BLOQUE y se cataloga como UN registro
//                (naturaleza:'software'); su previsualización es un explorador de ficheros de solo lectura.
//   · libro-material → UN libro (el documento principal de la carpeta) + material auxiliar (código de ejemplo,
//                datasets, multimedia…). El LIBRO se cataloga por el PIPELINE NORMAL (ISBN/CDU/metadatos
//                completos → `tipo_recurso:'libro'` de pleno derecho, NO transmedia/colección/audiolibro), y el
//                material se conserva VERBATIM junto a él (ruta_fija) y se ve en el explorador «🗂️ Archivos».
// Acciones que FUERZAN una ruta que el vigilante ya tenía pero a la que solo llegaba por detectores fijos en
// cascada (transmedia fuerte → colección de audiolibros → transmedia débil → audiolibro). Los detectores
// fallan en los casos límite —un audiolibro con dos PDF de acompañamiento acababa como «transmedia débil»— y
// sin estas acciones no había forma de corregirlo. Las escribe el agente de estructura; también valen a mano.
//   · audiolibro            → UN audiolibro (pistas + portada + material): un documento con playlist.
//   · coleccion-audiolibros → VARIOS audiolibros: una colección con un documento por libro.
//   · transmedia            → UNA obra en varios medios: se conserva y cataloga junta.
//   · desglose              → UN libro partido en capítulos: si está el libro entero, se cataloga y los
//                capítulos van de material; si no, se COSEN en un PDF en el orden de `desglose.orden`
//                (ver vigilante · materializarDesglose / materializarDesglosePuro).
export const ACCIONES_CARPETA = ['normal', 'omitir', 'aplanar', 'explotar', 'intacta', 'obra', 'software', 'libro-material', 'empaquetar',
    'audiolibro', 'coleccion-audiolibros', 'transmedia', 'desglose'];
/**
 * Alcance de `empaquetar` (láminas sueltas → cbz). Sin él, una carpeta de miles de imágenes (o de miles de
 * .rar con una lámina cada uno) genera MILES DE FICHAS BASURA, una por lámina.
 *   · 'subcarpetas' → un tomo por subcarpeta → obra multivolumen (Grabados de la Encyclopedie).
 *   · 'todo'        → todas las láminas en un solo documento (un diccionario escaneado).
 * Se parte por TAMAÑO (config.CBZ_MAX_BYTES) y solo si hace falta: el visor abre el cbz en memoria.
 */
export const ALCANCES_EMPAQUETAR = ['subcarpetas', 'todo'];

// Acciones por FICHERO (`archivos: { "X.iso": { accion: "software" } }`). Pensadas para los CONTENEDORES
// complejos (.iso .nrg .zip .rar .7z .ipa .dmg…), donde la máquina NO puede acertar sola: el MISMO .iso puede
// ser un archivo de documentos (→ abrir y catalogar su contenido) o una enciclopedia/instalador de software
// (→ conservarlo INTACTO como un registro; abrirlo metería cientos de vídeos/recursos como fichas sueltas).
// Solo el humano lo sabe, así que se elige en el Inspector ANTES de que el vigilante lo toque.
//   · expandir → se abre y su contenido se cataloga individualmente (comportamiento por defecto)
//   · software → NO se abre: se conserva verbatim y se cataloga como UN registro (naturaleza:'software')
//   · omitir   → no se cataloga (se deja en el Inbox)
export const ACCIONES_FICHERO = ['expandir', 'software', 'omitir'];

const TIPOS_PROBABLES = ['comic', 'revista', 'libro', 'articulo', 'apuntes', 'capitulo'];

/** Normaliza (y valida laxamente) el objeto perfil. Descarta campos vacíos/desconocidos. Devuelve {} si nada. */
export function normalizarPerfil(p) {
    if (!p || typeof p !== 'object') return {};
    const out = {};
    const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    if (TIPOS_PROBABLES.includes(p.tipo_probable)) out.tipo_probable = p.tipo_probable;
    for (const k of ['naturaleza', 'coleccion', 'obra', 'enciclopedia', 'idioma_probable', 'editorial_probable', 'materia_cdu', 'origen',
        'cabecera', 'periodicidad', 'descripcion', 'no_catalogable']) {
        const v = str(p[k]);
        if (v) out[k] = v;
    }
    // REVISTAS: `cabecera` es el nombre canónico de la publicación y `issn` su ISSN COMPROBADO (código de barras o
    // ISSN impreso leídos en el propio número, nombres de fichero, cabecera ya catalogada o Wikidata; nunca de memoria
    // de la IA). Solo se aplican a los documentos que resulten ser revista (servicio-ingesta). Un ISSN sin dígito de
    // control válido se descarta aquí.
    const issn = p.issn ? validarISSN(p.issn) : null;
    if (issn) out.issn = issn;
    if (p.cabecera_verificada === true) out.cabecera_verificada = true;
    if (['mes', 'numero', 'fecha'].includes(p.numeracion)) out.numeracion = p.numeracion;
    if (out.numeracion && p.numeracion_verificada === true) out.numeracion_verificada = true;   // calibrada con la portada
    // Años y muestra: solo valores verosímiles (un año de 4 cifras, un mes 1-12). Lo demás se descarta.
    const anio = (v) => (Number.isInteger(Number(v)) && Number(v) >= 1800 && Number(v) <= 2100 ? Number(v) : null);
    if (p.periodo && anio(p.periodo.desde)) {
        const desde = anio(p.periodo.desde), hasta = anio(p.periodo.hasta) || desde;
        out.periodo = { desde: Math.min(desde, hasta), hasta: Math.max(desde, hasta) };
    }
    if (p.muestra && typeof p.muestra === 'object') {
        const m = {};
        if (typeof p.muestra.fichero === 'string' && p.muestra.fichero) m.fichero = p.muestra.fichero;
        if (Number.isInteger(Number(p.muestra.numero)) && Number(p.muestra.numero) > 0) m.numero = Number(p.muestra.numero);
        if (anio(p.muestra.anio)) m.anio = anio(p.muestra.anio);
        const mes = Number(p.muestra.mes);
        if (Number.isInteger(mes) && mes >= 1 && mes <= 12) m.mes = mes;
        if (Object.keys(m).length > (m.fichero ? 1 : 0)) out.muestra = m;
    }
    // «sin_coleccion»: esta carpeta NO forma una colección con su nombre. Es lo que distingue una carpeta de
    // EDITORIAL, de MATERIA o un CAJÓN de una colección de verdad: sin esto, la regla «carpeta con 2+ documentos
    // = colección» convertía «Cambridge.University.Press» (1.194 libros) o «Algebra» en colecciones, cuando la
    // editorial ya es un dato del libro y la materia es su CDU. Es TRANSPARENTE para la herencia: un libro en
    // una carpeta de materia sigue heredando la colección de la serie que la contiene (ver perfilHeredado).
    if (p.sin_coleccion === true) out.sin_coleccion = true;
    return out;
}

/**
 * PERFIL HEREDADO: sube desde la carpeta del fichero hasta la raíz del Inbox leyendo cada `_guia.json`, y se
 * queda con el valor de la guía MÁS CERCANA para cada pista.
 *
 * Por qué hace falta: el agente de estructura guía cada carpeta según lo que ES, y el significado se reparte
 * por niveles. En «University Press Collection / Cambridge.History.Collection / American History / …» la
 * SERIE está dos niveles arriba y la MATERIA justo encima: un libro necesita las dos. Con la lectura antigua
 * —solo la guía de su carpeta— perdía la de la serie.
 *
 * `sin_coleccion` NO corta la herencia de la colección (una carpeta de materia es transparente): solo impide
 * que ESA carpeta cree una colección con su nombre, y eso se decide al clasificarla, no aquí.
 *
 * @param dirFichero  carpeta donde está el fichero
 * @param raizInbox   raíz del Inbox (no se sube por encima)
 * @returns {Promise<object>} perfil normalizado (vacío si no hay ninguna guía en el camino)
 */
// Datos PROPIOS de una cabecera de revista: solo tienen sentido con ELLA. Si una guía más cercana ya dio OTRA cabecera,
// los de una guía de más arriba no se heredan. Medido el 15-sep: una guía de «_REVISTAS» (la raíz) salió por error
// como «All About History» con ISSN, muestra y editorial; «GQ British», con su propia cabecera pero sin ISSN, habría
// heredado el ISSN de All About History (y con él, la cabecera en el catálogo), su editorial y su muestra.
const DE_LA_CABECERA = new Set(['issn', 'cabecera_verificada', 'muestra', 'descripcion', 'editorial_probable', 'periodicidad',
    'numeracion', 'numeracion_verificada', 'periodo', 'materia_cdu', 'idioma_probable']);
const mismaCabecera = (a, b) => String(a || '').normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '').toLowerCase().replace(/[^a-z0-9]+/g, '')
    === String(b || '').normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '').toLowerCase().replace(/[^a-z0-9]+/g, '');

export async function perfilHeredado(dirFichero, raizInbox) {
    const raiz = path.resolve(raizInbox);
    let dir = path.resolve(dirFichero);
    const heredado = {};
    // De dentro hacia fuera: la primera guía que aporta una pista es la más cercana, y esa gana.
    for (let i = 0; i < 20; i++) {                 // tope por seguridad ante enlaces o rutas raras
        if (!dir.startsWith(raiz)) break;
        const g = await leerGuia(dir);
        if (g?.perfil) {
            for (const [k, v] of Object.entries(g.perfil)) {
                if (k === 'sin_coleccion') continue;   // se decide al clasificar la carpeta, no se hereda
                // Dentro de una tirada de REVISTA (una guía más cercana ya dio la cabecera), la agrupación de los
                // números ES la cabecera: una colección de más arriba («Revistas», «Muy Historia») no se hereda.
                // Si se heredara, al catalogar se crearía una colección de LIBROS con ese nombre antes que la
                // cabecera, y la usurparía.
                if (k === 'coleccion' && heredado.cabecera) continue;
                // Una guía de más arriba con OTRA cabecera: sus datos de cabecera no son de esta revista.
                if (DE_LA_CABECERA.has(k) && heredado.cabecera && g.perfil.cabecera && !mismaCabecera(heredado.cabecera, g.perfil.cabecera)) continue;
                if (!(k in heredado)) heredado[k] = v;
            }
        }
        if (dir === raiz) break;
        const padre = path.dirname(dir);
        if (padre === dir) break;
        dir = padre;
    }
    return heredado;
}

/** Normaliza una guía cruda (de disco o del explorador). Devuelve un objeto guía siempre válido. */
export function normalizarGuia(g) {
    const guia = { perfil: {}, accion: 'normal', adjuntar_a: null, archivos: {}, grupos: [], adjuntos: {}, libro_material: null };
    if (!g || typeof g !== 'object') return guia;
    // GRUPOS de ficheros sueltos que forman UN documento (agrupado B del Inspector): audiolibro / obra.
    // `archivos` = nombres RELATIVOS a esta carpeta. El vigilante los mueve a una subcarpeta y los agrupa.
    if (Array.isArray(g.grupos)) {
        guia.grupos = g.grupos
            .filter((gr) => gr && ['audiolibro', 'obra'].includes(gr.tipo) && Array.isArray(gr.archivos) && gr.archivos.length)
            .map((gr) => ({
                tipo: gr.tipo,
                nombre: typeof gr.nombre === 'string' && gr.nombre.trim() ? gr.nombre.trim() : (gr.tipo === 'obra' ? 'Obra' : 'Audiolibro'),
                archivos: gr.archivos.filter((a) => typeof a === 'string' && a).map((a) => a.replace(/^[/\\]+/, '')),
            }));
    }
    guia.perfil = normalizarPerfil(g.perfil);
    if (ACCIONES_CARPETA.includes(g.accion)) guia.accion = g.accion;
    // ADJUNTOS: «esta CARPETA viaja con ESTE documento». Mapa carpeta → fichero, ambos hijos de la carpeta
    // guiada. Resuelve lo que `libro-material` NO puede expresar: esa acción coge el documento bibliográfico
    // MÁS GRANDE de la raíz y le cuelga TODO lo demás, así que con varios documentos y varias carpetas
    // (N pdfs + Carpeta1 + Carpeta2) no hay forma de decir cuál va con cuál.
    if (g.adjuntos && typeof g.adjuntos === 'object') {
        for (const [carpeta, doc] of Object.entries(g.adjuntos)) {
            const c = String(carpeta || '').trim(), d = String(doc || '').trim();
            // Son NOMBRES de hijos, no rutas: nada de separadores ni «..».
            const SEP = String.fromCharCode(92);   // «\» sin literal: el entorno lo corrompe
            const malo = (x) => !x || x.includes('/') || x.includes(SEP) || x === '.' || x === '..';
            if (malo(c) || malo(d)) continue;
            guia.adjuntos[c] = d;
        }
    }

    // LIBRO-MATERIAL con pistas (lo usa el REPROCESO de un libro que lleva material adjunto): fija el documento
    // PRINCIPAL explícitamente (no por TAMAÑO — una crítica en PDF podría pesar más que el libro y usurpar su
    // sitio) y conserva los metadatos de cada adjunto (`soloAdmin`) para RE-APLICARLOS tras recatalogar. Ambos
    // son NOMBRES de hijos de la carpeta (sin separadores). Solo tiene sentido con accion:'libro-material'.
    if (g.libro_material && typeof g.libro_material === 'object') {
        const SEP = String.fromCharCode(92);   // «\» sin literal: el entorno lo corrompe
        const malo = (x) => !x || x.includes('/') || x.includes(SEP) || x === '.' || x === '..';
        const lm = {};
        const pr = String(g.libro_material.principal || '').trim();
        if (pr && !malo(pr)) lm.principal = pr;
        if (Array.isArray(g.libro_material.adjuntos)) {
            lm.adjuntos = g.libro_material.adjuntos
                .filter((a) => a && typeof a === 'object' && !malo(String(a.nombre || '').trim()))
                .map((a) => ({ nombre: String(a.nombre).trim(), soloAdmin: !!a.soloAdmin }));
        }
        // ÍNDICE DE CAPÍTULOS de un libro COSIDO (desglose): título y página de inicio de cada parte. Lo escribe el
        // cosido (vigilante · materializarDesglosePuro) y lo pasa al documento ingestarLibroConMaterial.
        if (Array.isArray(g.libro_material.capitulos)) {
            const caps = g.libro_material.capitulos
                .filter((c) => c && typeof c.titulo === 'string' && c.titulo.trim() && Number.isInteger(c.pagina) && c.pagina >= 1)
                .map((c) => ({ titulo: c.titulo.trim().slice(0, 300), pagina: c.pagina }))
                .sort((a, b) => a.pagina - b.pagina);
            if (caps.length) lm.capitulos = caps;
        }
        if (lm.principal || (lm.adjuntos && lm.adjuntos.length)) guia.libro_material = lm;
    }

    // DESGLOSE (accion:'desglose'): cómo recomponer un libro partido en capítulos. `principal` = el libro entero si
    // está en la carpeta (entonces los capítulos son solo material); `orden` = las partes en ORDEN DE LECTURA para
    // coserlas cuando no está; `titulos` = el título de cada parte para el índice de capítulos. Son ficheros de la
    // carpeta o de UNA subcarpeta suya de partes («Chapters/ch01.pdf»): ruta relativa de 1 o 2 tramos, sin «..» ni
    // «\» (nunca fuera de la carpeta). Lo que no exista al aplicarlo se ignora allí.
    if (guia.accion === 'desglose' && g.desglose && typeof g.desglose === 'object') {
        const SEP = String.fromCharCode(92);   // «\» sin literal: el entorno lo corrompe
        const nombreOk = (x) => {
            if (typeof x !== 'string' || !x.trim() || x.includes(SEP) || x.startsWith('/')) return false;
            const tramos = x.split('/');
            return tramos.length <= 2 && tramos.every((t) => t && t !== '.' && t !== '..');
        };
        const d = {};
        if (nombreOk(g.desglose.principal)) d.principal = g.desglose.principal.trim();
        if (Array.isArray(g.desglose.orden)) d.orden = [...new Set(g.desglose.orden.filter(nombreOk).map((x) => x.trim()))];
        if (g.desglose.titulos && typeof g.desglose.titulos === 'object') {
            const t = {};
            for (const [k, v] of Object.entries(g.desglose.titulos)) {
                if (nombreOk(k) && typeof v === 'string' && v.trim() && v.length <= 300) t[k.trim()] = v.trim();
            }
            if (Object.keys(t).length) d.titulos = t;
        }
        // `solo_orden`: se cose exactamente `orden`; lo demás son copias y viaja a «Desglose/» sin coserse.
        if (g.desglose.solo_orden === true) d.solo_orden = true;
        if (Object.keys(d).length) guia.desglose = d;
    }

    // Alcance de «empaquetar»: por subcarpeta (obra multivolumen) o todo junto (un documento). Por defecto,
    // 'subcarpetas': respeta la estructura que el usuario ya tiene, que es la lectura menos destructiva.
    if (guia.accion === 'empaquetar') guia.alcance = ALCANCES_EMPAQUETAR.includes(g.alcance) ? g.alcance : 'subcarpetas';
    if (guia.accion === 'intacta' && g.adjuntar_a && typeof g.adjuntar_a === 'object') {
        const col = typeof g.adjuntar_a.coleccion === 'string' ? g.adjuntar_a.coleccion.trim() : '';
        const doc = typeof g.adjuntar_a.doc === 'string' ? g.adjuntar_a.doc.trim() : '';
        if (col) guia.adjuntar_a = { coleccion: col };
        else if (doc) guia.adjuntar_a = { doc };
    }
    // Overrides por FICHERO: `{ omitir:true }` (histórico) y/o `{ accion:'expandir'|'software'|'omitir' }`.
    if (g.archivos && typeof g.archivos === 'object') {
        for (const [nombre, spec] of Object.entries(g.archivos)) {
            if (!spec || typeof spec !== 'object') continue;
            const o = {};
            if (spec.omitir) o.omitir = true;
            // «expandir» también se GUARDA (L-7, encargo 12 de BiblioLud, 30-dic): antes se descartaba por ser el
            // defecto, así que no adelantaba la ventana de espera de 5 min, y con CONTENEDOR_ESPERA_MS=-1 no había
            // forma de mandar abrir. En un contenedor OPACO (.nrg, .ipa, .dmg…) no se guarda: no se puede abrir, y su
            // defecto es guardarlo intacto.
            if (ACCIONES_FICHERO.includes(spec.accion) && !(spec.accion === 'expandir' && esContenedorOpaco(nombre))) o.accion = spec.accion;
            if (Object.keys(o).length) guia.archivos[nombre] = o;
        }
    }
    // PATRÓN de nombres (mapeo posición/marcador → campo): plantilla que el vigilante aplica fichero a fichero,
    // validando cada campo (ver utils/detector-patron.js). Se sanea aquí para que sobreviva a leer/escribir.
    const pat = normalizarPatron(g.patron);
    if (pat) guia.patron = pat;
    return guia;
}

// Vocabulario del patrón (destino de cada parte). Debe coincidir con detector-patron.js·CAMPOS_PATRON.
const CAMPOS_PATRON_OK = new Set(['ignorar', 'isbn', 'anio', 'mes', 'editorial', 'coleccion', 'coleccion_numero', 'titulo', 'autor']);
const SEPS_PATRON_OK = new Set(['.', ' - ', ' — ', ' · ', '·', '_', '-', ' ']);
// Alias «código → valor real» saneados (claves/valores no vacíos, acotados). p. ej. { 'LO':'Loeb Classical Library' }.
function saneaAlias(a) {
    const out = {};
    if (a && typeof a === 'object') for (const [k, v] of Object.entries(a)) {
        const kk = String(k || '').trim(), vv = String(v || '').trim();
        if (kk && vv && kk.length <= 60 && vv.length <= 160) out[kk] = vv;
    }
    return out;
}
export function normalizarPatron(p) {
    if (!p || typeof p !== 'object') return null;
    const out = {
        sep: p.sep === null || SEPS_PATRON_OK.has(p.sep) ? (p.sep ?? null) : ' ',
        guionBajoEspacio: p.guionBajoEspacio !== false,
        isbn: !!p.isbn, anio: !!p.anio, mes: !!p.mes,
        corchetes: CAMPOS_PATRON_OK.has(p.corchetes) ? p.corchetes : null,
        codigo: null,
        posiciones: {},
    };
    if (p.codigo && typeof p.codigo === 'object' && ['coleccion', 'editorial'].includes(p.codigo.campo)) {
        out.codigo = { campo: p.codigo.campo, numero: p.codigo.numero !== false, alias: saneaAlias(p.codigo.alias) };
    }
    if (p.posiciones && typeof p.posiciones === 'object') {
        for (const [idx, regla] of Object.entries(p.posiciones)) {
            if (!/^\d{1,2}$/.test(idx) || !regla || !CAMPOS_PATRON_OK.has(regla.campo) || regla.campo === 'ignorar') continue;
            out.posiciones[idx] = { campo: regla.campo, alias: saneaAlias(regla.alias) };
        }
    }
    // Un patrón sin marcadores ni posiciones no aporta nada → null (no se persiste).
    const util = out.isbn || out.anio || out.mes || out.corchetes || out.codigo || Object.keys(out.posiciones).length;
    return util ? out : null;
}

/**
 * ¿La guía expresa INTENCIÓN GRANULAR sobre la carpeta? (una acción distinta de «normal», grupos declarados,
 * o un perfil con pistas). El vigilante lo usa para decidir que una carpeta contenedora NO debe ser tragada
 * entera por la autodetección agresiva (colección de audiolibros / transmedia) cuando el usuario ha guiado su
 * interior: en ese caso se recurre en ella tratándola como un mini-Inbox. Una guía vacía/«normal» no cuenta.
 */
export function guiaEsSignificativa(g) {
    if (!g) return false;
    if (g.accion && g.accion !== 'normal') return true;
    if (Array.isArray(g.grupos) && g.grupos.length) return true;
    // La guía «normal» que deja SCOUT en lo que clasifica como biblioteca (perfil solo con origen:'scout') NO es intención
    // sobre la ingesta: es su nota de clasificación. Cuenta como sin guía (la inspección con IA sigue actuando).
    const soloScout = g.perfil?.origen === 'scout' && Object.keys(g.perfil).length === 1;
    if (g.perfil && Object.keys(g.perfil).length && !soloScout) return true;
    if (g.archivos && Object.keys(g.archivos).length) return true;   // acciones por fichero (contenedores) = intención
    if (g.patron) return true;                                       // patrón de nombres = intención del usuario
    return false;
}

/**
 * ¿La guía da ESTRUCTURA a su carpeta? (encargo 18 de BiblioLud, S-3 — decisión del propietario sobre L-12/L-13.)
 * Es lo que hace que la carpeta MADRE deje de ir en bloque (vigilante·tieneDescendientesGuiados): una acción distinta
 * de «normal», grupos, acciones por fichero o patrón, adjuntos o libro + material, o un perfil que decide la
 * pertenencia (colección, «sin colección», cabecera/ISSN de revista, obra) o que no se catalogue. Las guías que solo
 * dan PISTAS (idioma, materia, editorial probable, descripción, periodicidad…) no la parten: ya llegan a cada libro
 * por herencia (perfilHeredado) aunque la madre vaya entera. Antes contaba cualquier guía significativa, y guiar el
 * idioma de una subcarpeta dejaba los libros sueltos de la madre sin su colección.
 */
export function guiaConEstructura(g) {
    if (!g) return false;
    if (g.accion && g.accion !== 'normal') return true;
    if (Array.isArray(g.grupos) && g.grupos.length) return true;
    if (g.archivos && Object.keys(g.archivos).length) return true;
    if (g.patron) return true;
    if (g.adjuntos && Object.keys(g.adjuntos).length) return true;
    if (g.adjuntar_a || g.libro_material) return true;
    const p = g.perfil || {};
    return !!(p.coleccion || p.sin_coleccion === true || p.cabecera || p.issn || p.obra || p.no_catalogable);
}

/** Lee el `_guia.json` de `carpeta`. Devuelve la guía normalizada, o null si no existe / no se puede leer. */
export async function leerGuia(carpeta) {
    if (!carpeta) return null;
    try {
        const txt = await fs.readFile(path.join(carpeta, NOMBRE_GUIA), 'utf8');
        return normalizarGuia(JSON.parse(txt));
    } catch {
        return null; // sin guía → comportamiento normal
    }
}

/**
 * Lee la guía DISTINGUIENDO «no hay» de «hay y no se entiende» (encargo 23 de BiblioLud, X-13, 31-dic). `leerGuia`
 * devuelve null en los dos casos —para la ingesta es lo mismo: sin guía legible, comportamiento normal—, pero quien
 * va a ESCRIBIR encima no puede tratarlos igual: guardar un patrón o un grupo sobre una guía que no se pudo leer la
 * sustituía entera por una casi vacía, y se perdía lo que tuviera.
 * @returns {Promise<{existe:boolean, guia:object|null, error:string|null}>}
 */
export async function leerGuiaDetallada(carpeta) {
    if (!carpeta) return { existe: false, guia: null, error: null };
    let txt;
    try { txt = await fs.readFile(path.join(carpeta, NOMBRE_GUIA), 'utf8'); }
    catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { existe: false, guia: null, error: null };
        return { existe: true, guia: null, error: `no se puede leer (${e.code || e.message})` };
    }
    try { return { existe: true, guia: normalizarGuia(JSON.parse(txt)), error: null }; }
    catch (e) { return { existe: true, guia: null, error: `no es JSON válido (${e.message})` }; }
}

/** Nombre con el que se aparta una guía que no se puede leer, si se pide sustituirla (oculto: nada lo procesa). */
export const prefijoGuiaIlegible = '.guia-ilegible-';

/**
 * Escribe (o reemplaza) el `_guia.json` de `carpeta` con la guía normalizada.
 * Si ya hay una guía que NO se puede leer, NO se escribe encima (X-13): lanza un error con `codigo:'GUIA_ILEGIBLE'`.
 * Con `apartarIlegible:true` (el usuario, desde el panel, dice que la sustituya) la ilegible se renombra al lado como
 * «.guia-ilegible-<fecha>.json» —se conserva— y después se escribe la nueva.
 */
export async function escribirGuia(carpeta, guia, { apartarIlegible = false } = {}) {
    const actual = await leerGuiaDetallada(carpeta);
    if (actual.existe && !actual.guia) {
        if (!apartarIlegible) {
            throw Object.assign(new Error(`la guía de «${path.basename(carpeta)}» ${actual.error}: no se escribe encima (se perdería lo que tenga)`), { codigo: 'GUIA_ILEGIBLE' });
        }
        const sello = new Date().toISOString().replace(/[:.]/g, '-');
        await fs.rename(path.join(carpeta, NOMBRE_GUIA), path.join(carpeta, `${prefijoGuiaIlegible}${sello}.json`));
    }
    const g = normalizarGuia(guia);
    await fs.writeFile(path.join(carpeta, NOMBRE_GUIA), JSON.stringify(g, null, 2), 'utf8');
    return g;
}

/**
 * Vuelca las pistas del PERFIL en el `contexto` de ingesta (lo que ya viaja por el pipeline). Solo RELLENA
 * huecos: no pisa un contexto ya fijado (p. ej. la colección real de un drop-por-carpeta manda sobre la pista).
 * Deja las pistas «probables» en `contexto.perfil` para que el discriminador/enriquecedor/prompts las usen.
 */
export function aplicarPerfilAContexto(contexto, perfil) {
    const p = normalizarPerfil(perfil);
    if (!Object.keys(p).length) return contexto;
    const ctx = { ...contexto };
    if (p.coleccion && !ctx.coleccion) { ctx.coleccion = p.coleccion; ctx.serieAuto = true; }
    if (p.obra && !ctx.obra) ctx.obra = { titulo: p.obra };
    if (p.idioma_probable && !ctx.idioma) ctx.idioma_probable = p.idioma_probable;
    // Las pistas «probables» (tipo/naturaleza/materia/editorial/enciclopedia) NO fijan nada por sí solas:
    // viajan en contexto.perfil para SESGAR (T4) el discriminador, las búsquedas y los prompts de IA.
    ctx.perfil = { ...(ctx.perfil || {}), ...p };
    return ctx;
}

// ──────────────────────────────────────────────────────────────────────────────────────────────────
// EXPLORADOR del Inbox (para el panel): árbol de carpetas/ficheros + la guía actual de cada carpeta.
// ──────────────────────────────────────────────────────────────────────────────────────────────────
const EXT_DOC = new Set(['.epub', '.pdf', '.mobi', '.azw', '.azw3', '.cbr', '.cbz', '.cb7', '.djvu', '.djv', '.chm', '.docx', '.doc']);
const EXT_IMG = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.gif', '.bmp']);
// Mismo rango AMPLIADO que lector-audio.js (fuente única): Audible (.aax/.aa), Apple Lossless, .wma, etc.
const EXT_AUDIO = new Set(['.mp3', '.m4a', '.m4b', '.m4p', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wav', '.wma', '.aax', '.aa', '.ape', '.alac', '.aiff', '.aif', '.mka', '.wv']);
const EXT_VIDEO = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm']);
// CONTENEDORES complejos: pueden traer documentos (→ abrir) o ser un paquete de software (→ intacto). El
// Inspector ofrece la acción por fichero (ACCIONES_FICHERO) justo para estos.
// La lista es la del vigilante (utils/contenedores.js, L-8): antes el panel ofrecía decidir sobre .gz/.bz2/.xz/.cab,
// que el vigilante no reconoce, y no ofrecía .tbz/.txz/.mds/.bin/.cue, que sí trata.
const _ignorar = (n) => n.startsWith('@') || n.startsWith('.') || n.startsWith('#');

/** Clase de un fichero por su extensión (para colorear el explorador y marcar los NO CLASIFICABLES). Con el
 *  `nombre` se reconocen también los contenedores de extensión compuesta («x.tar.gz»). */
export function claseFichero(ext, nombre = null) {
    ext = String(ext || '').toLowerCase();
    if (esContenedor(nombre || `x${ext}`)) return 'comprimido';
    if (EXT_DOC.has(ext)) return 'doc';
    if (EXT_IMG.has(ext)) return 'imagen';
    if (EXT_AUDIO.has(ext)) return 'audio';
    if (EXT_VIDEO.has(ext)) return 'video';
    return 'noclasificable';   // .txt/.lit/.docx/.nrg… → el usuario decide (omitir / catalogar por nombre)
}

/**
 * La guía de una carpeta tal como la ve el explorador del panel. Lleva lo que el panel tiene que conservar al
 * reescribirla (L-3, encargo 12 de BiblioLud, 30-dic): sin `alcance`, una carpeta «un solo cbz con todo» salía como
 * «uno por subcarpeta» y al cambiar cualquier otra cosa se guardaba así; sin `patron`, la marca «🧩 Patrón ✓» no salía
 * nunca. Solo se añaden campos: los de siempre (perfil, accion, adjuntar_a) no cambian.
 */
export function resumenGuiaNodo(guia) {
    const nodo = { perfil: guia.perfil, accion: guia.accion, adjuntar_a: guia.adjuntar_a };
    if (guia.alcance) nodo.alcance = guia.alcance;
    if (guia.patron) nodo.patron = guia.patron;
    if (guia.grupos?.length) nodo.grupos = guia.grupos;
    if (guia.adjuntos && Object.keys(guia.adjuntos).length) nodo.adjuntos = guia.adjuntos;
    return nodo;
}

/**
 * Árbol de `raizInbox` (recursivo). Cada CARPETA incluye su guía actual (perfil + acción). Ignora
 * ocultos/sistema y el propio _guia.json.
 *
 * EL TOPE ES POR CARPETA, NO GLOBAL. Antes había un contador ÚNICO para todo el recorrido (`maxNodos = 3000`)
 * y un `break` al agotarlo: una carpeta con miles de láminas («Grabados de l'Encyclopédie») se comía el cupo
 * ella sola y sus HERMANAS no llegaban a listarse — «si le doy al inspector solo me recupera la primera, y no
 * entera». Ahora cada carpeta tiene su propio cupo, así que todas salen.
 *
 * Y NUNCA SE RECORTA EN SILENCIO: lo que no se lista se RESUME (`total_hijos`, `truncado`, `resumen` por
 * clase) para que el Inspector lo diga. Enseñar un árbol incompleto sin avisar es peor que no enseñarlo: el
 * usuario decide qué hacer con una carpeta creyendo que la ve entera.
 *
 * Para el Inspector esto no pierde nada útil: la acción se le asigna a la CARPETA, no a cada una de sus 5.000
 * láminas. Solo los ficheros que admiten acción propia (contenedores) necesitan salir uno a uno.
 *
 * @param {object} [opts]
 * @param {number} [opts.maxHijos=200] - cuántas entradas se listan por carpeta antes de resumir el resto.
 * @param {number} [opts.maxNodos=20000] - tope global de seguridad (que la respuesta no se vaya a megas).
 * @param {string} [opts.desde] - carpeta por la que EMPEZAR (una rama, para la carga diferida). Las `ruta` de
 *        los nodos se siguen midiendo desde `raizInbox`: son la CLAVE con la que se guarda cada guía, así que
 *        tienen que ser las mismas se pida el árbol entero o una rama suelta.
 * @returns {Promise<{hijos: object[], truncado: boolean, nodos: number}>}
 */
export async function arbolInbox(raizInbox, { profundidad = 6, maxHijos = 200, maxNodos = 20000, desde = null } = {}) {
    let n = 0;
    let recortado = false;   // ¿se ha dejado algo fuera en ALGUNA parte del árbol?

    async function rec(dir, prof) {
        let entradas;
        // «Vacía» y «no se ha podido leer» no pueden verse igual: se devuelve el error (campo nuevo, solo si lo hay).
        try { entradas = await fs.readdir(dir, { withFileTypes: true }); } catch (err) { return { hijos: [], total: 0, truncado: false, error: err.code || err.message }; }
        const gCarp = await leerGuia(dir);   // UNA vez por carpeta: las acciones por FICHERO viven en su guía
        const utiles = entradas
            .filter((e) => !_ignorar(e.name) && e.name !== NOMBRE_GUIA)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

        const hijos = [];
        let i = 0;
        for (; i < utiles.length; i++) {
            if (hijos.length >= maxHijos || n >= maxNodos) break;   // el resto se resume, no se oculta
            const e = utiles[i];
            n++;
            const abs = path.join(dir, e.name);
            const rel = path.relative(raizInbox, abs).split(path.sep).join('/');
            if (e.isDirectory()) {
                const guia = await leerGuia(abs);
                // Si se agotó la profundidad NO se desciende, pero se marca `pendiente` para que el Inspector
                // la pida al desplegarla (carga diferida). Sin esta marca, una carpeta sin explorar y una
                // carpeta VACÍA se veían igual (`hijos: []`) — y eso es mentirle al usuario.
                const sub = prof > 0 ? await rec(abs, prof - 1) : null;
                hijos.push({
                    nombre: e.name, ruta: rel, tipo: 'dir',
                    guia: guia ? resumenGuiaNodo(guia) : null,
                    hijos: sub ? sub.hijos : [],
                    pendiente: sub ? undefined : true,
                    total_hijos: sub ? sub.total : undefined,
                    truncado: (sub && sub.truncado) || undefined,
                    resumen: sub ? sub.resumen : undefined,
                    error: sub?.error || undefined,
                });
            } else {
                let tam = 0;
                try { tam = (await fs.stat(abs)).size; } catch { /* sin stat */ }
                const ext = path.extname(e.name).toLowerCase();
                // La acción por fichero (contenedores: expandir/software/omitir) vive en la guía de SU CARPETA
                // → se adjunta al nodo para que el Inspector la pinte ya elegida.
                const spec = gCarp?.archivos?.[e.name] || null;
                const clase = claseFichero(ext, e.name);
                const nodo = {
                    nombre: e.name, ruta: rel, tipo: 'file', ext, tam, clase,
                    accion: spec?.accion || (spec?.omitir ? 'omitir' : null),
                };
                // Lo que se hará si nadie decide (L-7): un .nrg/.ipa/.dmg se guarda CERRADO, no se abre.
                if (clase === 'comprimido') nodo.accion_defecto = defectoContenedor(e.name);
                hijos.push(nodo);
            }
        }

        // Lo que se queda fuera se CUENTA y se clasifica (sin stat: solo por extensión, para que sea barato).
        let resumen;
        if (i < utiles.length) {
            recortado = true;
            resumen = {};
            for (const e of utiles.slice(i)) {
                const k = e.isDirectory() ? 'carpetas' : claseFichero(path.extname(e.name).toLowerCase(), e.name);
                resumen[k] = (resumen[k] || 0) + 1;
            }
        }
        return { hijos, total: utiles.length, truncado: i < utiles.length, resumen };
    }

    const raiz = await rec(desde || raizInbox, profundidad);
    const salida = { hijos: raiz.hijos, truncado: recortado, nodos: n };
    if (raiz.error) salida.error = raiz.error;
    return salida;
}

/** Resuelve `sub` DENTRO de `raizInbox` (anti path-traversal). Devuelve el absoluto, o null si escapa. */
export function rutaInboxSegura(raizInbox, sub) {
    const abs = path.resolve(raizInbox, String(sub || '').replace(/^[/\\]+/, ''));
    const raiz = path.resolve(raizInbox);
    return (abs === raiz || abs.startsWith(raiz + path.sep)) ? abs : null;
}
