/**
 * SCOUT — el «comprador» de la biblioteca (5-dic, v2). Recorre una carpeta cualquiera con contenido diverso (un disco,
 * descargas, «_SIN CLASIFICAR») y CLASIFICA lo que encuentra SIN SACARLO DE SU UNIDAD (decisión del usuario, 5-dic):
 * todo se ordena dentro de una carpeta `SCOUT/` en la raíz explorada, una subcarpeta por categoría.
 *
 *   SCOUT/_EBOOKS, _REVISTAS, _COMICS, _AUDIOLIBROS   material de biblioteca, en dos bandejas:
 *        …/Inbox/        lo CLARO (un libro, una obra en tomos numerados, un audiolibro): listo para la ingesta;
 *        …/PreProceso/   lo que merece más investigación (colecciones, mezclas, comprimidos…), con su ruta relativa;
 *   SCOUT/_CINE, _DOCUMENTALES, _SERIES, _TRAINING (tutoriales y cursos), _MUSICA Y PODCASTS (música, podcasts y
 *        conciertos), _SOFTWARE, _PERSONALES      lo que no es biblioteca, para que futuros scouts hagan su trabajo;
 *   SCOUT/_INDEFINIDOS   lo que no se puede decidir («¿documental o película?», «¿música o podcast?»).
 *
 * Cada unidad clasificada lleva una `_guia.json` con el bloque `scout`: categoría, conclusión, confianza, candidatos con
 * su probabilidad, indicios y datos (título, año, 3D…). Lo de biblioteca lleva `accion:'normal'` (la ingesta la trata
 * como sin guía: guia-ingesta·guiaEsSignificativa) y lo demás `accion:'omitir'` (nunca se catalogaría como libro).
 *
 * Principios: no se borra nada; dentro de la misma unidad mover es un simple renombrado; el seco no toca nada y deja
 * un guion que el `--ejecutar` aplica comprobando que cada cosa sigue como estaba; cada movimiento queda en un diario
 * (logs/scout/) para poder deshacerlo. Mientras se mueve, la unidad espera en `SCOUT/.scout-<n>` con una nota de su
 * destino: si un corte la deja ahí, la siguiente ejecución la termina de colocar (`recuperarRestos`).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatoDocumento, esVideo, esImagenArchivo } from './criba-material.js';
import { esAudio, leerMetadatosAudio } from './lector-audio.js';
import { evaluarComplejidad } from './inspeccion-auto.js';
import { sonTomosDeObra, pareceLibroPorCapitulos, detectarLibroDesglosado, detectarDesglosePuro } from './libro-desglosado.js';
import { esCarpetaCdDePrograma } from './cd-de-programa.js';
import { esLibroHtml } from './libro-html.js';
import { listarComprimido } from './extraer-archivo.js';
import { moverArbol, destinoLibre, huella } from './mover-arbol.js';
import { NOMBRE_GUIA, leerGuia } from './guia-ingesta.js';
import { clasificarCarpetaVideo, parsearNombreAudiovisual, pistasDeClase, esMuestra, agruparVideosSueltos, marcaFormacion, materiaTecnica, variantesDeTitulo } from './nombre-audiovisual.js';
import { identificarAudiovisual, identificarPorId, claveTitulo, tipoScoutDe } from './buscador-imdb.js';
import { disponibleTmdb, buscarEnTmdb, fichaTmdb, tituloCasaTmdb, guardarCacheTmdb } from './buscador-tmdb.js';
import { idiomasDeVideos, idiomaDePista, duracionDeVideo } from './pistas-video.js';
import { musicaOAudiolibro, esLibretoDeDisco } from './musica-o-audiolibro.js';
import { clasificarPorNombre, datosDelNombre } from './revista-por-nombre.js';
import { primeraParte, partesDe, multiparteIncompleto, RE_DESCARGA_INCOMPLETA, leerFichaImagen } from './scout-expandir.js';
import { leerNota, RE_NOTA } from './nota-ripeo.js';
import { tituloPorIniciales, leerCaratula } from './audio-identidad.js';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { tituloComunDeTomos, cotejarObraEnBiblioteca, identificarTirada, perfilDeTirada, coleccionDeCarpeta, coleccionesEntreSueltos, esLoteDeDescarga, cotejarColeccionEnBiblioteca, materiaDeCarpeta, numerosAAMM, cabeceraEnTexto } from './scout-identidad.js';

const execFileP = promisify(execFile);

/** Carpeta de la raíz explorada donde SCOUT ordena todo. */
// «_SCOUT» (usuario, 7-dic: «para que aparezca al principio»). La antigua «SCOUT» también se excluye del recorrido.
export const CARPETA_SCOUT = '_SCOUT';
/** Categoría → su carpeta dentro de SCOUT/. */
export const CATEGORIAS = {
  ebook: '_EBOOKS',
  revista: '_REVISTAS',
  comic: '_COMICS',
  audiolibro: '_AUDIOLIBROS',
  pelicula: '_CINE',
  documental: '_DOCUMENTALES',
  serie: '_SERIES',
  tutorial: '_TRAINING',
  // Clases universitarias grabadas, no técnicas (The Great Courses, «Lecture 12 - …»): usuario, 5-dic.
  'curso-audio': '_APRENDIZAJE/_AUDIO',
  'curso-video': '_APRENDIZAJE/_VIDEO',
  musica: '_MUSICA Y PODCASTS',
  podcast: '_MUSICA Y PODCASTS',
  concierto: '_MUSICA Y PODCASTS',
  software: '_SOFTWARE',
  personal: '_PERSONALES',
  // Documentos de poco provecho para la biblioteca (una colección de libros en .doc/.rtf/.txt): legibles, pero ni al
  // Inbox ni al PreProceso (usuario, 5-dic: «DVD1_A_Angus77»).
  dudoso: '_INTERES DUDOSO',
  // Descargas a medias y comprimidos por volúmenes a los que les faltan partes, cada uno en su subcarpeta.
  incompleto: '_INCOMPLETOS',
  // Una carpeta IDÉNTICA a otra (mismos ficheros, byte a byte): no se mueve, se BORRA tras comprobarlo (usuario, 5-dic).
  duplicado: '_DUPLICADOS (se borran)',
  descartable: '_DESCARTABLES (se borran)',
  indefinido: '_INDEFINIDOS',
};
/** Categorías de biblioteca: tienen bandejas Inbox/PreProceso y su guía no bloquea la ingesta. */
export const DE_BIBLIOTECA = new Set(['ebook', 'revista', 'comic', 'audiolibro']);
/** Bandejas de las categorías de biblioteca. */
export const BANDEJAS = { inbox: 'Inbox', preproceso: 'PreProceso' };
/** Probabilidad mínima del candidato ganador para clasificar; por debajo → _INDEFINIDOS. */
const UMBRAL = Number(process.env.SCOUT_UMBRAL) || 0.7;

// Carpetas de la raíz que SCOUT no recorre: las de la propia aplicación y la suya.
const EXCLUIR_RAIZ = new Set(['cdu', 'inbox', 'preproceso', 'cuarentena', 'recycling', 'reintentos', 'fichero',
  '_dumpedcatalogs', 'papelera', 'scout', CARPETA_SCOUT.toLowerCase()]);

const esAccesorio = (n) => n.startsWith('.') || n.startsWith('@') || n.startsWith('#') || n.startsWith('$')
  || /^(thumbs\.db|desktop\.ini|system volume information|recycler)$/i.test(n);
const SUB_PORTADAS = /^(covers?|portadas?|cubiertas?|artwork|scans?)$/i;

// Clases de fichero que importan para decidir.
const EXT_COMPRIMIDO = /\.(zip|rar|7z|tar|tgz|gz|bz2|xz|cbz|cbr|cb7)$/i;
const EXT_SOFTWARE = /\.(exe|msi|dmg|apk|ipa|app|iso|nrg|mdf|mds|bin|cue|img|ccd|cdi|jar|deb|rpm|pkg)$/i;
const EXT_DOC_EXTRA = /\.(fb2|lit|pdb|prc|rtf|odt)$/i;   // ebooks/textos que el lector no abre, pero son libros
const EXT_AUDIOLIBRO = /\.(m4b|aa|aax)$/i;
// Segunda y siguientes partes de un comprimido por volúmenes: se mira solo la primera.
// (Con «0*(\d{2,})», «part01» también casaba: el 0* cedía el cero y «01» pasaba por un número de 2 cifras. El número
// tras los ceros tiene que ser ≥ 2 de verdad.)
const RE_PARTE_NO_PRIMERA = /\.(part0*([2-9]|[1-9]\d+)\.rar|r\d{2}|z\d{2}|(7z|zip|rar|tar)\.0*([2-9]|[1-9]\d+))$/i;
// Primera parte de un comprimido PARTIDO en .001/.002…: «We Are Legion (1080p HD).m4v.7z.001» es UN comprimido.
const RE_PRIMERA_PARTIDA = /\.(7z|zip|rar|tar)\.0*1$/i;

// Documentos PERSONALES o administrativos: nunca a la biblioteca (se dejan y se informa).
// Dos fuerzas (seco de M:, 6-dic): una sola palabra como «curriculum» o «declaración» mandaba a _PERSONALES
// «The Primary Curriculum» (Routledge), la «Declaración Universal de los Derechos Humanos» o la «Declaración de
// Helsinki». Las palabras FUERTES casi solo aparecen en papeles propios; las DÉBILES también en títulos de libros
// («El contrato social», «Seguro de vida» como novela), así que solo cuentan en un nombre corto, sin ISBN.
const RE_PERSONAL_FUERTE = /\b(factura|facturas|n[oó]mina|n[oó]minas|dni|pasaporte|irpf|renta\s*20\d\d|declaraci[oó]n\s+(de\s+la\s+)?(renta|irpf|hacienda|impuestos?|patrimonio)|p[oó]liza|albar[aá]n|invoice|receipt|payslip|bank\s*statement|tax\s*return|hipoteca|vida\s+laboral|justificante|multa|curr[ií]cul(um|o)\s+vitae|\bcv\b)\b/i;
const RE_PERSONAL_DEBIL = /\b(extracto|recibo|nie|contrato|presupuesto|curr[ií]cul(um|o)|hacienda|seguro|ticket|escritura|certificado\s+de)\b/i;
const RE_ISBN_EN_NOMBRE = /(97[89][\d-]{10,14}|\b\d{9}[\dXx]\b)/;

/** ¿El nombre (de fichero o carpeta) es el de un papel personal/administrativo? */
export function esNombrePersonal(nombre) {
  const limpio = nombre.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]/g, ' ').trim();
  if (RE_ISBN_EN_NOMBRE.test(limpio)) return false;            // un ISBN en el nombre = un libro
  if (RE_PERSONAL_FUERTE.test(limpio)) return true;
  const palabras = limpio.split(/[\s\-–—,;()\[\]]+/).filter((w) => /\p{L}{2,}/u.test(w));
  return palabras.length <= 4 && RE_PERSONAL_DEBIL.test(limpio);
}

// Límites de una unidad que se manda ENTERA a PreProceso. Por encima se baja un nivel: PreProceso está pensado
// para dejes manejables (una colección, una serie), no para «_SIN CLASIFICAR» de 1 TB de golpe.
const MAX_DOCS_UNIDAD = Number(process.env.SCOUT_MAX_DOCS_UNIDAD) || 300;
const MAX_BYTES_UNIDAD = (Number(process.env.SCOUT_MAX_GB_UNIDAD) || 30) * 1024 ** 3;

// ═══ 1. RECORRIDO ═══════════════════════════════════════════════════════════════════════════════════════════

/** Clase de un fichero por su nombre: doc | comprimido | video | audio | audiolibro | imagen | software | otro. */
export function claseDe(nombre) {
  if (EXT_AUDIOLIBRO.test(nombre)) return 'audiolibro';
  if (formatoDocumento(nombre) || EXT_DOC_EXTRA.test(nombre)) return 'doc';
  if (/\.(cbz|cbr|cb7)$/i.test(nombre)) return 'doc';
  // Una ISO o un .IMG se LISTAN (bsdtar lee ISO 9660/UDF): «The Shock Doctrine.img» es un DVD de vídeo, y por la
  // extensión se tomaba por software sin mirarlo (seco de M:, 8-dic). Si no se deja listar, `nodo` lo deja en software.
  if (EXT_COMPRIMIDO.test(nombre) || /\.(iso|img)$/i.test(nombre) || RE_PRIMERA_PARTIDA.test(nombre)) return 'comprimido';
  if (esVideo(nombre)) return 'video';
  if (esAudio(nombre)) return 'audio';
  if (esImagenArchivo(nombre)) return 'imagen';
  if (EXT_SOFTWARE.test(nombre)) return 'software';
  return 'otro';
}

/**
 * Qué hay dentro de un comprimido, sin abrirlo: doc | video | audio | software | imagenes | dudoso.
 * En Windows no hay bsdtar con ese nombre, pero `tar` (el de Windows 10) ES bsdtar.
 */
async function mirarComprimido(ruta) {
  return (await detalleComprimido(ruta)).clase;
}

/**
 * Lo mismo con el DETALLE que usa el censo (utils/scout-censo.js): cuántas entradas, de qué clase, si trae
 * otros comprimidos dentro y, si no se pudo listar, el error (dañado, cifrado, formato raro).
 * @returns {Promise<{clase:string, entradas:number, cuenta:object, anidados:number, ejemplos:string[], error?:string}>}
 */
const RE_DVD = new RegExp('(^|[\\\\/])(video_ts|bdmv)[\\\\/]', 'i');
export async function detalleComprimido(ruta, { sinFicha = false, todosLosDocs = false } = {}) {
  // Imagen de disco ya leída por la avanzadilla (preparar-unidad, en el NAS): su ficha, sin volver a listarla.
  if (!sinFicha) {
    const ficha = await leerFichaImagen(ruta);
    if (ficha?.detalle) return { ...ficha.detalle, de_ficha: true };
  }
  let entradas = null;
  let error = null;
  try { entradas = await listarComprimido(ruta); } catch (e1) {
    try {
      // Ruta RELATIVA desde su carpeta: con «M:\…» el tar de Windows toma «M:» por un servidor remoto.
      // Y en Windows, el tar del SISTEMA (bsdtar, lee ISO/zip/rar): el del PATH puede ser el GNU de Git, que no.
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      const { stdout } = await execFileP(tar, ['-tf', path.basename(ruta)], { cwd: path.dirname(ruta), maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
      entradas = stdout.split(/\r?\n/).filter(Boolean);
    } catch (e2) { error = String(e2.stderr || e2.message || e1.message || 'ilegible').split('\n')[0].slice(0, 160); }
  }
  if (!entradas) return { ...detalleDeListado([]), error };
  return { ...detalleDeListado(entradas, { todosLosDocs }), error };
}

/**
 * Lo que dice un LISTADO (rutas internas; las que acaban en «/» son carpetas) sin abrir el comprimido. Lo comparten
 * `detalleComprimido` y la preparación de unidades (utils/preparar-unidad.js·decidirApertura), para que SCOUT y la
 * avanzadilla lean igual un mismo comprimido. `dvd` e `instalador` se devuelven aparte porque mandan sobre lo demás.
 */
export function detalleDeListado(entradas, { todosLosDocs = false } = {}) {
  const cuenta = { doc: 0, video: 0, audio: 0, software: 0, imagen: 0, comprimido: 0, otro: 0 };
  const ficheros = entradas.filter((x) => !x.endsWith('/'));
  // Un CD de MÚSICA ripeado en una sola pista («X.ape» + «X.cue», o «X.flac» + «X.cue»): el .cue/.bin/.img con el
  // nombre de un audio es su hoja de pistas, no un programa. Contaba como software y «Mozart Clarinet Concerto….rar»
  // (un .ape, su .cue y las carátulas) iba a _SOFTWARE (seco de M:, 8-dic).
  const raizSinExt = (x) => x.replace(/\.[a-z0-9]{2,4}$/i, '').toLowerCase();
  const raicesAudio = new Set(ficheros.filter((x) => claseDe(x) === 'audio').map(raizSinExt));
  for (const f of ficheros) {
    let c = claseDe(f);
    if (/\.(cue|bin|img)$/i.test(f) && raicesAudio.has(raizSinExt(f))) c = 'audio';
    if (c === 'doc' || c === 'audiolibro') cuenta.doc++;
    else if (c in cuenta) cuenta[c]++;
    else cuenta.otro++;
  }
  // Un DVD (VIDEO_TS/BDMV) es vídeo aunque traiga un PDF de libreto o un ejecutable de menú.
  const esDvd = ficheros.some((x) => RE_DVD.test(x));
  // Un DISCO DE INSTALACIÓN (autorun.inf o setup/install.exe en la raíz) es software aunque traiga sus manuales
  // en PDF y sus readme en HTML («Cinema 4D R13/R13 Installation.iso»: 5 PDF + 20 html + Setup.exe). Solo cede
  // si los documentos son la gran mayoría (un CD-ROM de libros con su visor).
  const enRaiz = ficheros.filter((x) => !/[\\/]/.test(x.replace(/^\.?[\\/]/, '').replace(/[\\/]$/, '')));
  const instalador = enRaiz.some((x) => /(^|[\\/])(autorun\.inf|setup\.exe|install(er)?\.exe|setup\.msi)$/i.test(x));
  const deInstalacion = instalador && cuenta.doc < Math.max(20, ficheros.length * 0.5);
  // Los documentos MANDAN solo si pesan en el listado (seco de M:, 6-dic): con «cuenta.doc ? 'doc'» un solo PDF
  // de licencia hacía «libro» a «mysql-connector-java-5.0.8.zip» (cientos de .class/.jar) o a una plantilla web, y
  // SCOUT los mandaba a _EBOOKS/Inbox. Sin tamaños (aquí solo hay nombres) se mide por NÚMERO: ≥ 40 % de los
  // ficheros, o al menos 5 que sean ≥ 15 % (un curso con sus PDF entre ejercicios). La avanzadilla
  // (preparar-unidad·decidirApertura) decide después por BYTES qué abrir.
  const docsMandan = cuenta.doc >= Math.max(1, ficheros.length * 0.4)
    || (cuenta.doc >= 5 && cuenta.doc >= ficheros.length * 0.15);
  // DVD DE CURSO (video2brain, Anaya Multimedia…): decenas de vídeos con su REPRODUCTOR (start.exe/start.app, un
  // Flash Player, ficheros .v2b): el ejecutable es solo el visor, no un programa. Antes, «cuenta.software» mandaba y
  // 16 ISO de cursos de M: iban a _SOFTWARE (7-dic).
  const conReproductor = ficheros.some((x) => /(^|[\\/])(start|autorun|play|launch|menu)\.(exe|app)([\\/]|$)|\.v2b$|flash ?player|\.swf$/i.test(x));
  const curso = !esDvd && cuenta.video >= 5 && cuenta.video >= cuenta.software * 2 && cuenta.doc < cuenta.video
    && (conReproductor || cuenta.software === 0);
  const clase = !ficheros.length ? 'dudoso'
    : esDvd ? 'video'
    : curso ? 'video'
    : deInstalacion ? 'software'
    : docsMandan ? 'doc'
      : cuenta.software ? 'software'
        : cuenta.video ? 'video'
          : cuenta.audio ? 'audio'
            : cuenta.imagen >= ficheros.length * 0.8 ? 'imagenes'   // láminas: un cómic o un escaneo
              : cuenta.comprimido ? 'dudoso'                         // solo otros comprimidos: hay que abrirlo
                : 'otro';
  // `docs` = las entradas que son documentos (hasta 500): con ellas se reconoce lo que hay dentro sin abrirlo
  // («1401.pdf … 1412.pdf» = una anualidad de revista).
  const docs = ficheros.filter((x) => /^(doc|audiolibro)$/.test(claseDe(x))).slice(0, todosLosDocs ? Infinity : 500);
  return { clase, entradas: ficheros.length, cuenta, anidados: cuenta.comprimido, ejemplos: ficheros.slice(0, 5), docs,
    dvd: esDvd, instalador: deInstalacion && !curso, curso };
}

/**
 * El tar que LEE zip/rar/7z/ISO: bsdtar. En Windows es el del sistema (System32\tar.exe; el del PATH puede ser el GNU
 * de Git, que no los lee), y se le pasa el comprimido por su nombre desde su carpeta (con «M:\…» toma «M:» por un host).
 */
const TAR_LECTOR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';

/**
 * Texto de las primeras páginas de UNA entrada (un PDF) de un comprimido, sin descomprimir el resto: se saca a un
 * temporal, se lee con pdftotext y se borra. Para reconocer qué es («la portada dice Scientific American»).
 */
async function textoDeEntrada(archivo, entrada, { paginas = 3 } = {}) {
  if (!entrada || !/\.pdf$/i.test(entrada)) return '';
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'scout-'));
  try {
    await execFileP(TAR_LECTOR, ['-xf', path.basename(archivo), '-C', tmp, entrada], { cwd: path.dirname(archivo), timeout: 300000, maxBuffer: 1 << 20 });
    const pdf = path.join(tmp, ...entrada.replace(/\\/g, '/').split('/'));
    const { stdout } = await execFileP('pdftotext', ['-f', '1', '-l', String(paginas), pdf, '-'], { timeout: 60000, maxBuffer: 16 << 20 });
    return stdout || '';
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Recorre el árbol y devuelve un nodo por carpeta con sus ficheros clasificados y los totales de su subárbol.
 * Solo lee directorios y tamaños (y la lista de los comprimidos), nunca el contenido de un documento.
 */
/** Las carpetas de la raíz que SCOUT recorre, en orden alfabético (la numeración de los LOTES). */
export async function carpetasDeRaiz(raiz) {
  const ents = await fs.readdir(raiz, { withFileTypes: true });
  return ents.filter((e) => e.isDirectory() && !esAccesorio(e.name) && !EXCLUIR_RAIZ.has(e.name.toLowerCase()))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
}

// `filtroRaiz(nombre)`: solo las carpetas de la raíz que devuelvan true (trabajo por LOTES, usuario 7-dic: «ir por
// lotes y verificando»); con filtro, los ficheros sueltos de la raíz solo entran si `sueltosRaiz`.
export async function escanear(raiz, { profundidadMax = 14, alPasar = () => {}, filtroRaiz = null, sueltosRaiz = true } = {}) {
  async function nodo(abs, rel, nivel) {
    alPasar(rel || path.basename(abs));
    const n = { abs, rel, nombre: path.basename(abs), ficheros: [], hijos: [], tieneGuia: false,
      tot: { doc: 0, audiolibro: 0, compDoc: 0, video: 0, vbytes: 0, audio: 0, abytes: 0, software: 0, imagen: 0, bytes: 0, ficheros: 0 } };
    let ents = [];
    try { ents = await fs.readdir(abs, { withFileTypes: true }); } catch { n.ilegible = true; return n; }
    for (const e of ents) {
      if (esAccesorio(e.name)) continue;
      const hijoAbs = path.join(abs, e.name);
      if (e.isDirectory()) {
        if (nivel === 0 && EXCLUIR_RAIZ.has(e.name.toLowerCase())) continue;
        if (nivel === 0 && filtroRaiz && !filtroRaiz(e.name)) continue;
        if (nivel >= profundidadMax) continue;
        n.hijos.push(await nodo(hijoAbs, rel ? `${rel}/${e.name}` : e.name, nivel + 1));
      } else if (e.isFile()) {
        if (nivel === 0 && filtroRaiz && !sueltosRaiz) continue;
        if (e.name === NOMBRE_GUIA) { n.tieneGuia = true; continue; }
        let b = 0;
        try { b = (await fs.stat(hijoAbs)).size; } catch { /* sin tamaño */ }
        let clase = claseDe(e.name);
        let comp = null;
        if (clase === 'comprimido') {
          const dentro = RE_PRIMERA_PARTIDA.test(e.name) ? claseDe(e.name.replace(/\.(7z|zip|rar|tar)\.0*1$/i, '')) : null;
          if (RE_PARTE_NO_PRIMERA.test(e.name)) clase = 'parte';
          else if (dentro && !['otro', 'comprimido'].includes(dentro)) {
            // Un 7z/zip PARTIDO no se lista con su primera parte, pero su nombre dice qué lleva dentro
            // («We Are Legion (1080p HD).m4v.7z.001» = un vídeo).
            clase = `comprimido:${dentro === 'doc' || dentro === 'audiolibro' ? 'doc' : dentro === 'imagen' ? 'imagenes' : dentro}`;
          } else {
            comp = await detalleComprimido(hijoAbs);
            // Una IMAGEN DE DISCO que no se deja listar (UDF raro, dañada) es software, no un «comprimido dudoso» que
            // contaría como documento y arrastraría a _EBOOKS la carpeta de un instalador.
            clase = comp.clase === 'dudoso' && /\.(iso|img)$/i.test(e.name) ? 'comprimido:software' : `comprimido:${comp.clase}`;
          }
        }
        n.ficheros.push(comp ? { n: e.name, b, clase, comp } : { n: e.name, b, clase });
      }
    }
    // CD de AUDIO en imagen: un .cue con pistas «TRACK nn AUDIO» convierte su imagen (.bin/.img/.ape/.flac/.wav del
    // mismo nombre o la que cite «FILE "…"») en audio. Un .cue de datos (MODE1/MODE2) deja la imagen como software.
    for (const cue of n.ficheros.filter((f) => /\.cue$/i.test(f.n))) {
      let txt = '';
      try { txt = (await fs.readFile(path.join(abs, cue.n))).subarray(0, 16384).toString('latin1'); } catch { continue; }
      if (!/TRACK\s+\d+\s+AUDIO/i.test(txt)) continue;
      const citados = [...txt.matchAll(/FILE\s+"([^"]+)"/gi)].map((m) => path.basename(m[1]).toLowerCase());
      const base = path.parse(cue.n).name.toLowerCase();
      for (const f of n.ficheros) {
        if (f === cue) continue;
        if (citados.includes(f.n.toLowerCase()) || (path.parse(f.n).name.toLowerCase() === base && /\.(bin|img|ape|flac|wav|wv)$/i.test(f.n))) f.clase = 'audio';
      }
      cue.clase = 'audio';
    }
    // Totales del subárbol (los del propio nivel + los de los hijos).
    const t = n.tot;
    for (const f of n.ficheros) {
      t.bytes += f.b; t.ficheros++;
      if (f.clase === 'doc') t.doc++;
      else if (f.clase === 'audiolibro') t.audiolibro++;
      else if (f.clase === 'comprimido:doc' || f.clase === 'comprimido:imagenes' || f.clase === 'comprimido:dudoso') t.compDoc++;
      else if (f.clase === 'video' || f.clase === 'comprimido:video') { t.video++; t.vbytes += f.b; }
      else if (f.clase === 'audio' || f.clase === 'comprimido:audio') { t.audio++; t.abytes += f.b; }
      else if (f.clase === 'software' || f.clase === 'comprimido:software') t.software++;
      else if (f.clase === 'imagen') t.imagen++;
    }
    for (const h of n.hijos) for (const k of Object.keys(t)) t[k] += h.tot[k];
    return n;
  }
  return nodo(path.resolve(raiz), '', 0);
}

// ═══ 2. DECISIÓN ════════════════════════════════════════════════════════════════════════════════════════════

const libDe = (t) => t.doc + t.audiolibro + t.compDoc;
const subUtiles = (n) => n.hijos.filter((h) => !SUB_PORTADAS.test(h.nombre) && h.tot.ficheros > 0);
// Documentos propios de la carpeta que merecen ir a la biblioteca. Fuera, uno a uno (el censo lo destapó, 5-dic):
// los de 0 bytes (nada que catalogar) y los de nombre PERSONAL (una «factura 2023.pdf» suelta entre libros
// viajaba con ellos; la comprobación de «personal» solo miraba la carpeta entera).
// Un comprimido de contenido incierto junto a VÍDEOS es de los vídeos (los «X-Sub.rar» de subtítulos .idx/.sub de
// «The private life of a masterpiece»: 21 de ellos hacían una «colección de 21 libros», re-pasada de M:, 8-dic).
const docsPropios = (n) => n.ficheros.filter((f) => ['doc', 'audiolibro', 'comprimido:doc', 'comprimido:imagenes', 'comprimido:dudoso', 'parte'].includes(f.clase)
  && !(f.clase === 'comprimido:dudoso' && n.tot?.video > 0)
  && f.b > 0 && !esNombrePersonal(f.n));
const muestraNombres = (n, max = 12) => {
  const out = [];
  const visitar = (x) => { for (const f of x.ficheros) if (out.length < max && /^(doc|audiolibro|comprimido)/.test(f.clase)) out.push(x.rel ? `${x.rel}/${f.n}` : f.n); for (const h of x.hijos) visitar(h); };
  visitar(n);
  return out;
};

// COPIA DE SEGURIDAD PERSONAL: por su nombre, o por la marca del cliente de sincronización que la creó
// («.copy.cache» de Copy.com, «.dropbox», «.dropbox.cache», «.sync»).
const RE_COPIA_PERSONAL = /\b(backup|back-up|copia\s+de\s+seguridad|respaldo|mis\s+documentos|my\s+documents|documentos\s+personales)\b/i;
const RE_MARCA_SINCRONIZACION = /^\.(copy\.cache|dropbox(\.cache)?|sync|tmp\.drivedownload|tmp\.driveupload)$/i;
const RE_CARPETA_DE_LIBROS = /^(libros|books|e-?books|ebooks|biblioteca|library|lecturas|revistas|magazines|c[oó]mics?)$/i;
const RE_FICHERO_DE_SISTEMA = /^(desktop\.ini|thumbs\.db|\.ds_store|icon\r?)$/i;
// El nombre solo delata una copia si, quitada la palabra «backup»/«copia de seguridad», fechas y números, quedan como
// mucho DOS palabras («_COPY BACKUP», «Backup portátil 2015», «Mis documentos»). Un TÍTULO que la menciona no es una
// copia (tercer seco de M:, 6-dic: el curso de Lynda «SQL Server 2014 Backup and Recovery» iba vídeo a vídeo a
// _PERSONALES).
function nombreDeCopiaPersonal(nombre) {
  const limpio = nombre.replace(/[._]+/g, ' ');
  if (!RE_COPIA_PERSONAL.test(limpio)) return false;
  const resto = limpio.replace(new RegExp(RE_COPIA_PERSONAL.source, 'gi'), ' ')
    .split(/[\s\-–—,;()[\]]+/)
    .filter((w) => /\p{L}{2,}/u.test(w));
  return resto.length <= 2;
}
const esCopiaPersonal = (n) => nombreDeCopiaPersonal(n.nombre)
  || n.hijos.some((h) => RE_MARCA_SINCRONIZACION.test(h.nombre));

// Carpetas que delatan la instalación de un programa (sus recursos), no una colección de medios.
const RE_CARPETA_DE_PROGRAMA = /^(res|resources|bin|lib|libs|plugins|voices|sounds|skins|lang|languages|locale|dll|runtime)$/i;
/** ¿Lleva dentro (hasta 3 niveles) una carpeta típica de programa? */
function tieneEstructuraDePrograma(n, nivel = 0) {
  if (nivel > 3) return false;
  return n.hijos.some((h) => RE_CARPETA_DE_PROGRAMA.test(h.nombre) || tieneEstructuraDePrograma(h, nivel + 1));
}

/**
 * PROGRAMA YA DESCOMPRIMIDO con su documentación (seco de M:, 8-dic: «eclipse-java-helios…/eclipse», «nopCommerce_3.20
 * _Source», «Windows Server 2012», «Quicken», «AUTODESK_VRED…-XFORCE», «wordpress-3.8.1»: ~25 programas iban a
 * _EBOOKS/PreProceso por traer un readme en PDF o su ayuda en HTML). La regla de software solo miraba carpetas SIN
 * documentos. Es un programa si, frente a pocos documentos:
 *   · trae binarios (exe/dll/jar/msi…): 3 o más, o 2 con un nombre de «release» de software (versión, x64, keygen…);
 *   · o es CÓDIGO FUENTE: ≥ 50 ficheros de código y al menos 10 por cada documento, sin un documento grande (un libro
 *     de programación con su código trae el libro: un PDF de varios MB).
 * Devuelve el porqué, o null.
 */
// (Con los módulos y paquetes de actualización de Cinema 4D: .cdl/.cdl64/.xdl64 y .c4dupdate.)
const RE_BINARIO = /\.(exe|dll|msi|cab|sys|ocx|jar|so|dylib|pyd|apk|bpl|com|cdl|cdl64|xdl|xdl64|c4dupdate)$/i;
const RE_CODIGO_FUENTE = /\.(cs|cshtml|aspx|ascx|vb|java|php|js|ts|py|c|cc|cpp|h|hpp|rb|go|rs|pl|lua|sql|xsd|resx|csproj|sln|ini|config|properties|tpl|twig)$/i;
const RE_RELEASE_SOFTWARE = new RegExp('(^|[^a-z0-9])(keygen|crack(ed)?|cr4cked|patch(ed)?|serial|activat(or|ion)|x[-_ ]?force|skidrow|magnitude|core|retail|rtm|x64|x86|win32|win64|winall|aio|portable|setup|install(er)?|sr\d|sp\d|v?\d+\.\d+(\.\d+){1,3})([^a-z0-9]|$)', 'i');
// Nombre de DESCARGA DE SOFTWARE pirateado: el grupo de «release» al final («-XFORCE», «-MAGNiTUDE», «Keygen-CORE»)
// o la palabra del crack. Ningún libro se llama así; su contenido suele estar en zips partidos que no se abren.
// («Serial Killers…», «Cracked Magazine» no: «serial» no cuenta y «cracked» solo al final, tras una versión o un punto.)
const RE_WAREZ = new RegExp('(^|[^a-z0-9])(keygen|cr4cked|activator|incl[ ._-]+(keygen|crack|patch))([^a-z0-9]|$)|[._-]cracked$'
  + '|[-_.](xforce|x-force|magnitude|skidrow|ssq|tbe|laxity|zwt|dvt|chingliu|lz0)$', 'i');
// Arquitectura + versión en el nombre («Elysium CADdoctor EX 6.1 (64bit)», «… RTM Volume English (64Bit)»).
const RE_ARQUITECTURA = /(^|[^a-z0-9])(x64|x86|win32|win64|64[ ._-]?bit|32[ ._-]?bit)([^a-z0-9]|$)/i;
const RE_VERSION_O_RTM = /(^|[^a-z0-9])(v?\d+\.\d+|v20\d\d|rtm|sr\d|sp\d)([^a-z0-9]|$)/i;
// Un SISTEMA OPERATIVO o una suite ofimática por su nombre («MICROSOFT.WINDOWS.SERVER.2012.DATACENTER»: un zip con
// la imagen del DVD y un README; «windows 8 enterprise x64 Final Retail»: un rar con la ISO y el activador). Solo
// cuenta SIN ningún documento: un «Windows 8 For Dummies» comprimido trae su PDF.
const RE_SISTEMA_OPERATIVO = new RegExp('(^|[^a-z0-9])(windows[ ._-]*(xp|vista|7|8(\\.1)?|10|11|server|me|98|2000)|microsoft[ ._-]*office|office[ ._-]*20\\d\\d|mac[ ._-]*os[ ._-]*x?[ ._-]*\\d+|ubuntu|debian|fedora)([^a-z0-9]|$)', 'i');
// Formatos de AYUDA de un programa: «mozillacacheview» = el .exe, su .chm y un readme.txt.
const RE_AYUDA = /\.(chm|hlp|txt|nfo|diz|html?|rtf)$/i;
// RECURSOS de diseño (escenas, bibliotecas, texturas HDR, pinceles, proyectos): un kit de Cinema 4D («CityPack»:
// 21 .c4d, texturas y 2 .rtf; «Cinema 4d R13 All modules + GSG Kits») va con los programas, no con los libros.
const RE_RECURSO_DISENO = /\.(c4d|lib4d|l4d|max|blend|fbx|obj|3ds|ma|mb|hdr|exr|psd|abr|atn|aep|prproj|skp|dwg|zpr|ztl)$/i;
const MB = 1024 * 1024;
function programaConDocumentacion(n) {
  // Un CURSO EN VÍDEO con sus ficheros de ejercicios no es un programa: «Learn CSS Basics (2011)», 2,4 GB con
  // miles de .css/.html de ejemplo, iba a _SOFTWARE por «código fuente» (seco de M:, 8-dic). Si el vídeo pesa la
  // mitad o más, decide la rama audiovisual.
  if (n.tot?.vbytes && n.tot.vbytes >= n.tot.bytes * 0.5) return null;
  // Ni la carpeta de cursos de una plataforma de formación con vídeos («WindowsPhone7/PLURALSIGHT.NET.CORE.WINDOWS.
  // PHONE.7.DEVELOPMENT-JGTiSO», sus vídeos repartidos en .rar partidos): el nombre de la marca lo dice.
  if (n.tot?.video && [n.nombre, ...n.hijos.map((h) => h.nombre)].some((x) => marcaFormacion(x, { conVideo: true }))) return null;
  let binarios = 0, codigo = 0, docs = 0, docGrande = false, docsAyuda = 0, comprimidos = 0, recursos = 0, bytesBinarios = 0;
  const contar = (x, nivel) => {
    for (const f of x.ficheros) {
      // (Instaladores e imágenes de disco cuentan como binarios: «Windows Server 2012 …» = su ISO y un PDF.)
      if (RE_BINARIO.test(f.n) || /^(software|comprimido:software)$/.test(f.clase)) { binarios++; bytesBinarios += f.b || 0; }
      else if (/^(comprimido|parte)/.test(f.clase)) comprimidos++;
      else if (RE_CODIGO_FUENTE.test(f.n)) codigo++;
      else if (RE_RECURSO_DISENO.test(f.n)) recursos++;
      else if (/^(doc|comprimido:doc)$/.test(f.clase)) {
        docs++;
        // Un comprimido «de documentos» grande (el .rar de «Windows Server 2012») no es el libro de un libro con CD.
        if (f.clase === 'doc' && f.b >= 3 * MB) docGrande = true;
        if (f.clase !== 'doc') comprimidos++;
        if (RE_AYUDA.test(f.n) && f.b < 3 * MB) docsAyuda++;
      }
    }
    if (nivel < 8) for (const h of x.hijos) contar(h, nivel + 1);
  };
  contar(n, 0);
  const nombre = n.nombre.replace(/\.part0*\d+$/i, '');
  if (docs <= 10 && RE_WAREZ.test(nombre)) return `nombre de descarga de software («${nombre.match(RE_WAREZ)[0].replace(/^[^a-z0-9]+/i, '')}»)`;
  // (Con un binario o un comprimido dentro: «Python 3.6 for x86 Assembly» es un libro.)
  if (docs <= 10 && (binarios || comprimidos) && !docGrande && RE_ARQUITECTURA.test(nombre) && RE_VERSION_O_RTM.test(nombre)) return 'nombre de programa (arquitectura y versión)';
  if (docs === 0 && (binarios || comprimidos) && RE_SISTEMA_OPERATIVO.test(nombre)) return `sistema operativo o suite por el nombre («${nombre.match(RE_SISTEMA_OPERATIVO)[0].replace(/^[^a-z0-9]+/i, '')}»)`;
  // Cientos de ejecutables y bibliotecas: una instalación, traiga los .txt que traiga (ALPHACAM: 155 exe, 409 dll).
  if (binarios >= 100 || (binarios >= 30 && binarios >= docs)) return `${binarios} binario(s) (exe/dll/jar…) y ${docs} documento(s)`;
  if (binarios >= 1 && docs <= 2 && docs === docsAyuda) return `un programa con su ayuda (${binarios} binario(s), ${docs} fichero(s) de ayuda)`;
  // Un libro con su CD (el PDF del libro, de varios MB, y un par de utilidades) sigue siendo un libro.
  const pocosDocs = docs <= 3 && (!docGrande || binarios >= 20);
  if (pocosDocs && binarios >= 3) return `${binarios} binario(s) (exe/dll/jar…) y ${docs} documento(s)`;
  // Más binarios que documentos, sin un libro entre ellos: un plugin con su manual en HTML («m4d_1.4.0_R15_DEMO»:
  // .dylib/.cdl64, 562 páginas de ayuda y 6 PDF pequeños).
  if (binarios >= 5 && binarios >= docs && !docGrande) return `${binarios} binario(s) y ${docs} documento(s) pequeño(s)`;
  // Con muchos más (≥ 15 y el doble que documentos) da igual que algún PDF de tutorial sea grande: «m4d_1.4.0_R15
  // _DEMO» trae 18 bibliotecas de shaders y 6 PDF de tutoriales, uno de 6 MB.
  if (binarios >= 15 && binarios >= docs * 2) return `${binarios} binario(s) y ${docs} documento(s)`;
  // Los binarios son casi todo el peso: paquetes de actualización con su guía rápida («Cinema 4D R14.034 Updates»:
  // 5 GB de .c4dupdate y un PDF de 27 MB, que hacía de «libro»).
  if (binarios >= 2 && docs <= 5 && n.tot?.bytes && bytesBinarios >= n.tot.bytes * 0.7) {
    return `${binarios} binario(s) con el ${Math.round((100 * bytesBinarios) / n.tot.bytes)} % del peso y ${docs} documento(s)`;
  }
  if (pocosDocs && binarios >= 2 && RE_RELEASE_SOFTWARE.test(n.nombre)) return `${binarios} binario(s) y nombre de versión de programa`;
  if (recursos >= 10 && docs <= 5 && !docGrande) return `recursos de diseño: ${recursos} escena(s)/biblioteca(s)/textura(s) y ${docs} documento(s)`;
  if (codigo >= 50 && codigo >= docs * 10 && !docGrande) return `código fuente: ${codigo} fichero(s) de código y ${docs} documento(s)`;
  return null;
}

/** ¿Parece un lote de documentos PERSONALES? (la mitad o más de sus nombres, o el nombre de la carpeta) */
function pareceePersonal(n) {
  if (esNombrePersonal(n.nombre)) return true;
  const nombres = muestraNombres(n, 40);
  return nombres.length >= 2 && nombres.filter((x) => esNombrePersonal(path.basename(x))).length >= nombres.length / 2;
}

/**
 * ¿Es audiovisual aunque traiga algún documento? Un curso en vídeo con su cuaderno en PDF, una película con el
 * libreto: el vídeo domina (≥ 80 % de los bytes) y los documentos son pocos.
 */
// Con una MARCA DE FORMACIÓN en su nombre o en el de sus subcarpetas basta la mitad de los bytes: «Learn CSS Basics
// (2011)» (cursos de Lynda.com, 74 % en .mov y miles de imágenes de ejercicios) iba a _COMICS como láminas (8-dic).
const conMarcaDeCurso = (n) => [n.nombre, ...n.hijos.flatMap((h) => [h.nombre, ...h.hijos.map((g) => g.nombre)])]
  .some((x) => marcaFormacion(x, { conVideo: true }));
const dominaVideo = (n) => !esRaiz(n) && n.tot.video > 0 && libDe(n.tot) <= Math.max(2, Math.floor(n.tot.video / 5))
  && (n.tot.vbytes >= n.tot.bytes * 0.8 || (n.tot.vbytes >= n.tot.bytes * 0.5 && conMarcaDeCurso(n)));
// Audio con MUCHOS papeles al lado (seco de M:, 6-dic: «Vivaldi … COLLECTION.FLAC.APE», 55 GB de música con 132
// libretos/notas .doc, iba a _INTERES DUDOSO y, quitado eso, a «libro por capítulos»). Con ≥ 90 % de los bytes en
// audio y ≥ 10 documentos, los documentos acompañan: decide la rama audiovisual (música/audiolibro/curso). Un libro
// con su CD (1-3 documentos) no entra: sigue siendo un libro.
const dominaAudio = (n) => !esRaiz(n) && n.tot.audio > 0 && n.tot.abytes >= n.tot.bytes * 0.9 && libDe(n.tot) >= 10;

// Un DISCO de música con su libreto (segundo seco de M:, 6-dic: «Guillaume de Machaut - Songs from Le Voir Dit [FLAC]»,
// «Erik Satie - 3 Gymnopedies… [mp3]» y 109 discos de la colección de Vivaldi, cada uno con su booklet.pdf, iban a
// _EBOOKS/PreProceso como «1 documento»). Con ≥ 70 % de los bytes en audio, sin vídeo y 1-3 documentos, el documento
// acompaña si el audio es MÚSICA: pistas sin pérdida o una hoja .cue de ripeo lo dicen solas; si no, se pregunta al
// detector música/audiolibro. Un libro con su CD de ejercicios (audio hablado) sigue siendo un libro.
const RE_RIPEO_MUSICAL = /\.(flac|ape|wv|cue)$/i;
function tieneRipeoMusical(n, nivel = 0) {
  if (n.ficheros.some((f) => RE_RIPEO_MUSICAL.test(f.n))) return true;
  return nivel < 3 && n.hijos.some((h) => tieneRipeoMusical(h, nivel + 1));
}
async function esDiscoConLibreto(n) {
  const t = n.tot;
  // Umbral del 70 %: el libreto escaneado y las fotos de la carátula pesan («Erik Satie - 3 Gymnopedies…»: 172 MB de
  // FLAC, 13 MB de booklet.pdf y 9 MB de escaneos = 88 %). Un disco ripeado a UNA imagen + .cue tiene una sola pista.
  if (esRaiz(n) || t.video || !t.audio || libDe(t) === 0 || libDe(t) > 3 || t.abytes < t.bytes * 0.7) return false;
  if (tieneRipeoMusical(n)) return true;
  if (t.audio < 3) return false;
  // Sin huella de ripeo, el documento tiene que PARECER un libreto (nombre, carpeta de escaneos o nº de catálogo):
  // «Street_Talk/Street Talk -1.pdf» con sus «Lesson N.mp3» es un libro con su audio, no un disco.
  const docsDe = (x, rel = '') => [
    ...x.ficheros.filter((f) => f.clase === 'doc').map((f) => (rel ? `${rel}/${f.n}` : f.n)),
    ...x.hijos.flatMap((h) => docsDe(h, rel ? `${rel}/${h.nombre}` : h.nombre)),
  ];
  if (!docsDe(n).every(esLibretoDeDisco)) return false;
  const ma = await musicaOAudiolibro(n.abs, { rutaRel: n.rel }).catch(() => null);
  return (ma?.probabilidades?.musica || 0) >= 0.6;
}

// SEMINARIO o congreso GRABADO con sus materiales («Paid_For_Life_System_Seminar_2009»: 38 vídeos de las sesiones y
// 18 PDF de transcripciones y manuales; segundo seco de M: lo repartía en 36 unidades entre _CINE, _SERIES,
// _DOCUMENTALES y _EBOOKS). Si el nombre lo dice y el vídeo pesa ≥ 70 %, es UNA unidad: entera a clases grabadas.
// Sin «workshop/taller/masterclass/bootcamp»: son nombres de CURSOS técnicos («The Gnomon Workshop…», «Git and GitHub
// LiveLessons-Workshop», «video2brain – Premiere Pro CS6 FX Workshop»; tercer seco de M:, 7-dic) que deben seguir en _TRAINING.
const RE_SEMINARIO = /\b(seminar|seminario|seminaire|webinar|conference|congreso|jornadas|summit|cumbre)\b/i;
const esSeminarioGrabado = (n) => !esRaiz(n) && RE_SEMINARIO.test(n.nombre.replace(/[._]/g, ' '))
  && n.tot.video >= 3 && n.tot.vbytes >= n.tot.bytes * 0.7;

// OBRA DE CONSULTA EN ARTÍCULOS («The Cambridge Encyclopedia of Life Sciences/…/pdf/A0002320-001-000.pdf» ×2.801,
// con su índice a.htm…z.htm): miles de PDF con nombre de CÓDIGO, sin título. Por encima del límite de una unidad se
// repartían uno a uno al Inbox como libros sueltos sin nombre. Con ≥ 50 documentos y ≥ 90 % de nombres-código (sin
// tres letras seguidas), es una sola obra: entera a PreProceso, sin mirar el tamaño.
const MIN_ARTICULOS = 50;
function obraEnArticulos(n) {
  let total = 0;
  let codigos = 0;
  const recorrer = (x) => {
    for (const f of x.ficheros) {
      if (f.clase !== 'doc') continue;
      total++;
      const nombre = path.parse(f.n).name;
      // Una FECHA o un NÚMERO a secas («14-01-03.pdf», «246.pdf») es un número de revista, no el código de un
      // artículo («A0002320-001-000»): «Science magazine 2014» (51 números) se tomó por obra en artículos.
      if (/^\d{1,4}([-_. ]\d{1,2}){0,2}$/.test(nombre)) continue;
      if (!/\p{L}{3}/u.test(nombre)) codigos++;
    }
    for (const h of x.hijos) recorrer(h);
  };
  recorrer(n);
  return !esRaiz(n) && total >= MIN_ARTICULOS && codigos >= total * 0.9 ? { total, codigos } : null;
}

// Subcarpetas que son PARTES de una misma cosa: temporadas, discos, módulos o lecciones numeradas. Una carpeta cuyas
// subcarpetas son todas así es UNA unidad (la serie, el álbum, el curso), no varias.
const RE_PARTE = /^(season|temporada|serie|s|cd|dis[ck]o?|disc|dvd|vol(umen|ume)?|m[oó]dulo|module|secci[oó]n|section|unit|unidad|parte?|chapter|ch|cap[ií]tulo|lesson|lecci[oó]n|semana|week|day|d[ií]a)[\s._-]*\d+|^\d{1,3}([\s._-]|$)/i;
/** El principio común (en letras y números) de varios nombres: «Asterix 01», «Asterix 02» → «asterix». */
const RE_DIACRITICOS = new RegExp('[\u0300-\u036f]', 'g');
function prefijoComun(nombres) {
  if (nombres.length < 2) return '';
  const norm = nombres.map((x) => x.toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '').replace(/[^a-z0-9]+/g, ' ').trim());
  let p = norm[0];
  for (const x of norm.slice(1)) { while (p && !x.startsWith(p)) p = p.slice(0, -1); }
  return p.replace(/\s*\d*$/, '').trim();
}
/** Subcarpetas que son PARTES de lo mismo: discos, temporadas, años de una revista, el código de un libro, VIDEO_TS… */
const RE_SUB_ACOMPANANTE = new RegExp('^(extras?|subs?|subt[ií]tulos|subtitles|bonus|featurettes?|materiales?|material|resources|recursos'
  + '|ejercicios|exercises|ejemplos|examples|samples|muestras|code|c[oó]digo|codigo\\s*fuente|source(\\s*code)?|src|sources|scripts'
  + '|downloads?|descargas|files|ficheros|archivos|data|datos|datasets?|solutions?|soluciones|labs?|demos?|projects?|proyectos'
  + '|cd|cd-?rom|dvd|anexos?|appendix|ap[eé]ndices?|im[aá]genes|images|figures|figuras|audio|video|v[ií]deos?'
  + '|video_ts|audio_ts|bdmv|certificate'
  // El principio y el final de un curso o un libro: «Introduction», «Conclusion», «Exercise Files» (Lynda, Udemy).
  + '|intro(ducci[oó]n|duction)?|conclusi[oó]n|conclusions?|outro|wrap[\\s_-]*up|next\\s*steps|welcome|bienvenida'
  + '|exercise\\s*files|working\\s*files|project\\s*files|course\\s*files|assets|ressources)$', 'i');
// Años como nombre de carpeta («2014», «Año 2015», «1998-1999»): los números de una revista se guardan así.
const RE_ANIO_CARPETA = /^(a[ñn]o\s*)?(19|20)\d{2}([\s._-]+(19|20)?\d{2})?$/i;
// La marca de parte AL FINAL del nombre («Zero History cd1…cd11», «Cyrano Disc 2», «X vol 3»).
const RE_PARTE_FINAL = /[\s._-](cd|dis[ck]o?|disc|dvd|vol(umen|ume)?|parte?)[\s._-]*\d+$/i;
const hijosSonPartes = (n) => {
  const subs = subUtiles(n);
  if (subs.length > 0 && subs.every((h) => RE_PARTE.test(h.nombre) || SUB_PORTADAS.test(h.nombre)
    || RE_SUB_ACOMPANANTE.test(h.nombre.trim()) || RE_ANIO_CARPETA.test(h.nombre.trim()))) return true;
  // Los discos de UNA obra con su título delante: todas con la marca al final y el mismo nombre sin ella
  // («William Gibson - Zero History/Zero History cd1…cd11», lote 972-1051 de M:, 7-dic).
  if (subs.length < 2 || !subs.every((h) => RE_PARTE_FINAL.test(h.nombre.trim()))) return false;
  const sinMarca = new Set(subs.map((h) => h.nombre.trim().replace(RE_PARTE_FINAL, '').trim().toLowerCase()));
  return sinMarca.size === 1 && [...sinMarca][0].length >= 3;
};

// Subcarpetas NUMERADAS en su mayoría («Flow English Advanced/1 cloning_pets, 2 lady_gaga…, 20 …» + «commentaries»):
// lecciones o discos de una misma cosa, no 23 unidades (tercer seco de M:, 6-dic).
const hijosNumerados = (n) => {
  const subs = subUtiles(n);
  // También «Week 1 - …», «Module 2 - …» (RE_PARTE) junto a un «Overview - …» que no lo es: «Developing.Android
  // .Applications.with.Java.Part2» se repartía lección a lección en _CINE (ejecución en M:, 7-dic).
  return subs.length >= 3 && subs.filter((h) => /^\(?\d{1,3}\)?[\s._-]/.test(h.nombre) || RE_PARTE.test(h.nombre)).length >= subs.length * 0.7;
};

// CONJUNTO DE VÍDEOS que no son obras: un curso con una subcarpeta por capítulo («HTML5, CSS3… Dreamweaver/03_Practical
// _HTML5, 05_CSS3_Effects…» junto a «Exercise Files»), un programa de TV, las clases de una asignatura. Si de TODOS los
// vídeos del subárbol (≥ 3) menos del 60 % parecen una obra (año, etiqueta de ripeo, ≥ 600 MB) y menos de la mitad
// son episodios SxxEyy, la carpeta es UNA cosa: cada subcarpeta suelta no se identifica por nada (usuario, ejecución
// en M:, 7-dic: «si dentro de una carpeta que es un curso hay subcarpetas para cada capítulo, las clasifica por
// separado»). Un cajón genérico («Videos», «Descargas») no: ahí sí hay cosas sin relación.
function conjuntoDeVideos(n) {
  if (!n.hijos.length || RE_CAJON.test(n.nombre.trim())) return false;
  const lista = [];
  const recoger = (x) => {
    for (const f of x.ficheros) if (f.clase === 'video' || f.clase === 'comprimido:video') lista.push(f);
    for (const h of x.hijos) recoger(h);
  };
  recoger(n);
  if (lista.length < 3) return false;
  const p = lista.map((f) => ({ f, p: parsearNombreAudiovisual(f.n) }));
  const obras = p.filter(({ f, p: q }) => q.anio || q.calidad || (f.b || 0) >= 600 * 1024 * 1024).length;
  const episodios = p.filter(({ p: q }) => q.episodio != null);
  // Episodios de UNA sola serie, cada uno en su subcarpeta («New.Detectives.Season.1/New.Detectives.Season.1.01.AH
  // .part1/…»): también es una cosa. Varias series distintas (un cajón de series) no.
  if (episodios.length >= lista.length * 0.5) {
    const series = new Set(episodios.map(({ p: q }) => claveLetras(q.titulo || '')).filter(Boolean));
    return series.size === 1;
  }
  return obras < lista.length * 0.6;
}

// Nombres de CAJÓN genérico: carpetas que agrupan cosas sin relación (y que sí conviene repartir).
const RE_CAJON = new RegExp('^(libros?|books?|e-?books?|ebooks?\\s*\\w*|pdfs?|epubs?|documentos?|documents?|descargas?|downloads?|varios'
  + '|misc(elanea|ellaneous)?|otros?|others?|nueva\\s+carpeta(\\s*\\(\\d+\\))?|new\\s+folder(\\s*\\(\\d+\\))?|temp|tmp|backup|copia'
  + '|biblioteca|library|lecturas?|para\\s+leer|to\\s+read|sin\\s+clasificar|unsorted|todo|stuff|cosas|mis\\s+documentos|desktop|escritorio)$', 'i');
// CAJÓN DE SASTRE que se recorre COMO LA RAÍZ (usuario, 5-dic: «M:\SIN CLASIFICAR es una carpeta compleja a la que se
// debe entrar como a la raíz, recursivamente, y no clasificarla como una unidad en sí misma; contenido diverso,
// incompleto, no identificado»). Nunca es una unidad: cada fichero suelto se decide por su cuenta (como los de la
// raíz) y cada subcarpeta se visita. Más estrecho que RE_CAJON: «Libros»/«Biblioteca» sí pueden ser una unidad de
// libros que se reparte; «Sin clasificar», «Varios», «Descargas»… no son nada en sí mismos.
const RE_COMO_RAIZ = new RegExp('^(sin\\s+clasificar|por\\s+clasificar|no\\s+clasificad[oa]s?|sin\\s+identificar|pendientes?'
  + '|unsorted|unclassified|uncategori[sz]ed|to\\s+sort|varios|misc(elanea|ellaneous)?|otros?|others?|mezcla|cosas|stuff'
  + '|descargas?|downloads?|nueva\\s+carpeta(\\s*\\(\\d+\\))?|new\\s+folder(\\s*\\(\\d+\\))?|temp|tmp|desktop|escritorio)$', 'i');
// «_SIN CLASIFICAR», «# Varios», «00 Descargas»: el adorno delante no cuenta.
const nombreDeCajon = (nombre) => String(nombre || '').trim().replace(/^[_#\s.\-\d]+/, '').trim();
/** ¿Se trata como la raíz? La raíz misma o un cajón de sastre (a cualquier profundidad). */
const esRaiz = (n) => !n.rel || RE_COMO_RAIZ.test(nombreDeCajon(n.nombre));
// ¿El subárbol mezcla documentos con cine/música en ramas distintas? (una rama sin documentos pero con vídeo/audio)
const mezclaMedios = (n) => subUtiles(n).some((h) => libDe(h.tot) === 0 && (h.tot.video > 0 || h.tot.audio > 0));
// ¿Libro con material? Documentos propios (pocos) y subcarpetas sin documentos (código, ejemplos, datos…).
const conMaterial = (n) => docsPropios(n).length > 0 && docsPropios(n).length <= 3 && subUtiles(n).some((h) => libDe(h.tot) === 0);

// ── Láminas escaneadas (cómics, libros escaneados) ───────────────────────────────────────────────────────────────
// Mínimo de imágenes para que una carpeta sin documentos sea un escaneo (las de menos: portadas, fotos sueltas).
const MIN_LAMINAS = Number(process.env.ESCANEO_PDF_MIN_PAGINAS) || 12;
// Pistas de cómic en la ruta o en los nombres de las páginas: manga/cómic, capítulos «c44»/«ch44»/«chapter 3».
const RE_LAMINA_COMIC = /\b(manga|manhwa|manhua|c[oó]mics?|tebeos?|bd|graphic\s*novel|scans?|scanlation)\b|(^|[\s_\-[(])(c|ch|chap|chapter|cap)[\s_.-]?\d{1,4}([\s_\-\])]|$)/i;
// Subcarpeta que es un TOMO («vol01», «Volume 2», «Tomo 3», «v04»).
const RE_TOMO_CARPETA = /(^|[\s_\-.])(vol(ume|umen)?|tomo|t|v)[\s_.-]?\d{1,3}/i;

// ── Envoltorios redundantes (usuario, 5-dic) ─────────────────────────────────────────────────────────────────────
// «CINEMA 4D R15 New Features.part1/CINEMA 4D R15 New Features/…»: la carpeta de fuera solo contiene UNA carpeta
// y repite su descripción → la unidad es la de DENTRO (con todo su contenido unido) y la de fuera, vacía, se retira.
// Pero si la de dentro tiene un nombre GENÉRICO («contents», «files», «disc 1», «VIDEO_TS»…), sacarla sería perder
// qué es: entonces la unidad es la de FUERA, entera.
const RE_INTERIOR_GENERICO = /^(contents?|contenidos?|files|ficheros|archivos|data|datos|main|root|new\s+folder|nueva\s+carpeta|dis[ck]o?\s*\d*|cd\s*\d*|dvd\s*\d*|video_ts|bdmv|src|source|\d+)$/i;
/** Un nombre reducido a sus palabras: sin «.part1», años, calidades, corchetes ni acentos. */
function palabrasDeNombre(nombre) {
  return String(nombre || '')
    .replace(/\.part0*\d+$/i, '')
    .toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(19|20)\d{2}\b|\b(720p|1080p|2160p|4k|x264|x265|hevc|dvdrip|bdrip|webrip|hdtv)\b/g, ' ')
    .split(/[^a-z0-9]+/).filter((w) => w.length > 1);
}
/** ¿Dos nombres dicen lo mismo? Uno contiene al otro, o comparten ≥ 60 % de las palabras del más corto. */
function nombresRepiten(a, b) {
  const pa = palabrasDeNombre(a), pb = palabrasDeNombre(b);
  if (!pa.length || !pb.length) return false;
  const [corto, largo] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  const comunes = corto.filter((w) => largo.includes(w)).length;
  return comunes >= Math.max(1, Math.ceil(corto.length * 0.6));
}
/** La carpeta de DENTRO de los envoltorios de `h` («dr1.part01/Doctor X_The Return of Doctor X» → la de dentro). */
function sinEnvoltorios(h) {
  let u = h;
  while (envoltorio(u) === 'colapsar') u = u.hijos[0];
  return u;
}

/**
 * ¿Es `n` un envoltorio de una sola carpeta? 'colapsar' (la unidad es la de dentro), 'unidad' (la de dentro es
 * genérica o no repite el nombre: la unidad es esta) o null (no es un envoltorio). Sin ficheros propios: si los
 * tuviera, quedarían huérfanos al mover solo la de dentro.
 */
function envoltorio(n) {
  if (esRaiz(n) || n.ficheros.length || n.hijos.length !== 1 || RE_CAJON.test(n.nombre.trim())) return null;
  const dentro = n.hijos[0];
  if (RE_INTERIOR_GENERICO.test(dentro.nombre.trim())) return 'unidad';
  if (nombresRepiten(n.nombre, dentro.nombre) || nombreSinInformacion(n.nombre) || mismasLetras(n.nombre, dentro.nombre)
    || sonIniciales(n.nombre, dentro.nombre)) return 'colapsar';
  return 'unidad';
}

// De DENTRO hacia FUERA (usuario, 8-dic: «6r4iy.S.w.R.A.L.part1/6r4iy.Statistics.with.R..Advanced.Level/
// StatisticswithRAdvancedLevel/Statistics with R - Advanced Level/…»: bastaría el último). Un envoltorio de una sola
// carpeta se descarta también cuando su nombre no aporta nada que la de dentro no diga:
/** Nombre sin información: tras quitar «.partN», solo códigos crípticos («6r4iy», «dr1») y letras sueltas. */
function nombreSinInformacion(nombre) {
  const fichas = String(nombre || '').replace(/\.part0*\d+$/i, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!fichas.length) return true;
  // Un AÑO o un número sí dicen algo («Revista/2011/Enero», «Tomo/3/…»): esos no se descartan.
  if (fichas.some((f) => /^\d+$/.test(f))) return false;
  // Una palabra de verdad tiene 3+ letras y ninguna cifra; «6r4iy» o «dr1» mezclan, «S», «w», «R» son iniciales.
  return !fichas.some((f) => /^\p{L}{3,}$/u.test(f));
}
/** El mismo nombre con otros separadores: «StatisticswithRAdvancedLevel» = «Statistics with R - Advanced Level». */
function mismasLetras(a, b) {
  const compacto = (s) => String(s || '').replace(/\.part0*\d+$/i, '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '').replace(/[^a-z0-9]/g, '');
  const ca = compacto(a), cb = compacto(b);
  if (ca.length < 8 || cb.length < 8) return false;
  return ca.includes(cb) || cb.includes(ca);
}
/** Iniciales de la de dentro: «S.w.R.A.L» = «Statistics with R Advanced Level» (con un código delante o no). */
function sonIniciales(fuera, dentro) {
  const letras = String(fuera || '').replace(/\.part0*\d+$/i, '').split(/[^\p{L}\p{N}]+/u).filter((f) => /^\p{L}$/u.test(f)).join('').toLowerCase();
  if (letras.length < 3) return false;
  const iniciales = String(dentro || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((p) => p[0].toLowerCase()).join('');
  return iniciales.includes(letras);
}

/**
 * ¿Clases grabadas en AUDIO? «Lecture 42 - Henry James….mp3» (The Great Courses), «Clase 3», «Conferencia 12»,
 * o una ruta que lo dice (Teaching Company, universidad…). Devuelve los números de lección o null.
 */
const RE_PISTA_LECCION = /^(lecture|lect|conferencia|lecci[oó]n|clase|lesson|class|leccion)[\s._-]*0*(\d{1,3})\b/i;
function clasesGrabadas(n) {
  const audios = [];
  const carpetas = [];
  const recoger = (x) => {
    for (const f of x.ficheros) if (f.clase === 'audio') audios.push(f.n);
    for (const h of x.hijos) { carpetas.push(h.nombre); recoger(h); }
  };
  recoger(n);
  if (audios.length < 2) return null;
  const numeros = audios.map((a) => a.match(RE_PISTA_LECCION)).filter(Boolean).map((m) => Number(m[2]));
  // La pista puede estar en la ruta, en las subcarpetas o en las pistas mismas: «Einstein/Prof. Richard Wolfson/
  // Einsteins Relativity… 03/Prof. Richard Wolfson-…-Lecture 5-1.mp3» (The Great Courses en 12 CD). En los nombres de
  // pista cuenta si lo dice la MAYORÍA (un disco con una canción «Lecture» no es un curso).
  const conPista = audios.filter((a) => pistasDeClase(a).includes('aprendizaje')).length;
  const ruta = pistasDeClase(`${n.rel} ${n.nombre} ${carpetas.slice(0, 50).join(' ')}`).includes('aprendizaje') || conPista >= audios.length * 0.6;
  if (numeros.length < audios.length * 0.6 && !ruta) return null;
  // Título del curso: el de sus discos sin el número («Einsteins Relativity & the Quantum Revolution 01…12»), si todos
  // lo comparten; el profesor, de una carpeta «Prof. X» / «Professor X».
  const sinNumero = (x) => x.replace(/[\s._-]*(cd|dis[ck]|disco)?[\s._-]*\d{1,3}$/i, '').trim();
  const discos = carpetas.filter((c) => /\d{1,3}$/.test(c));
  const tituloDiscos = discos.length >= 2 && new Set(discos.map((c) => sinNumero(c).toLowerCase())).size === 1 ? sinNumero(discos[0]) : null;
  const profesor = carpetas.find((c) => /^prof(essor|esor)?\.?\s+\S/i.test(c)) || null;
  return { pistas: audios.length, numeros: [...new Set(numeros)].sort((a, b) => a - b), ruta, titulo: tituloDiscos, profesor, discos: discos.length || undefined };
}

// ── Probabilidades ──────────────────────────────────────────────────────────────────────────────────────────────

/** Normaliza {tipo: peso} a probabilidades ordenadas [{tipo, prob}] (2 decimales). */
function candidatosDe(pesos) {
  const lista = Object.entries(pesos).filter(([, v]) => v > 0);
  const suma = lista.reduce((s, [, v]) => s + v, 0) || 1;
  return lista.map(([tipo, v]) => ({ tipo, prob: Math.round((v / suma) * 100) / 100 })).sort((a, b) => b.prob - a.prob);
}

/**
 * La CLASIFICACIÓN de una unidad: el candidato ganador si llega al umbral; si no, «indefinido» (conservando los
 * candidatos, que son justo lo que hay que mirar). `via` = bandeja (inbox|preproceso) para lo de biblioteca.
 */
/**
 * Lo INCOMPLETO de una carpeta (solo sus ficheros, no los de las subcarpetas): [{ base, ficheros, motivo }].
 *   · descargas a medias («X.mkv.part», «X.crdownload», «X.!qB»…);
 *   · comprimidos por volúmenes con huecos en la numeración o una parte intermedia más pequeña (scout-expandir);
 *   · partes sueltas sin su primera parte («X.part02.rar» sin «X.part01.rar»).
 * Cada grupo lleva TODAS sus partes: van juntas a su propia subcarpeta de _INCOMPLETOS.
 */
async function incompletosDe(n) {
  const nombres = n.ficheros.map((f) => f.n);
  const grupos = [];
  const usados = new Set();
  for (const f of n.ficheros) {
    if (usados.has(f.n)) continue;
    if (RE_DESCARGA_INCOMPLETA.test(f.n)) {
      usados.add(f.n);
      grupos.push({ base: f.n.replace(RE_DESCARGA_INCOMPLETA, ''), ficheros: [f.n], motivo: `descarga a medias (${path.extname(f.n)})` });
      continue;
    }
    const p = primeraParte(f.n, nombres);
    if (!p?.multiparte) continue;
    const partes = partesDe(f.n, nombres);
    partes.forEach((x) => usados.add(x));
    const motivo = await multiparteIncompleto(n.abs, partes);
    if (motivo) grupos.push({ base: p.base, ficheros: partes, motivo });
  }
  // Partes huérfanas: ni ellas ni ningún hermano son la primera parte de su serie.
  const huerfanas = new Map();
  for (const f of n.ficheros.filter((x) => x.clase === 'parte' && !usados.has(x.n))) {
    const base = f.n.replace(/\.(part\d+\.rar|r\d{2}|z\d{2}|(7z|zip|rar|tar)\.\d{1,3})$/i, '');
    const tienePrimera = nombres.some((h) => h.toLowerCase().startsWith(`${base.toLowerCase()}.`) && !RE_PARTE_NO_PRIMERA.test(h));
    if (tienePrimera) continue;
    if (!huerfanas.has(base)) huerfanas.set(base, []);
    huerfanas.get(base).push(f.n);
  }
  for (const [base, ficheros] of huerfanas) grupos.push({ base, ficheros, motivo: 'falta la primera parte' });
  return grupos;
}

const RE_DISCOGRAFIA = /\b(discograf[ií]a|discography|complete\s+works|obra\s+completa|anthology|antolog[ií]a)\b/i;
// Etiquetas de formato de audio en el nombre de una carpeta de música («FLAC.APE», «[320]», «MP3 256 kbps»).
const RE_FORMATO_AUDIO_NOMBRE = /\b(flac|ape|wv|mp3|ogg|aac|m4a|lossless|cue|\d{3}\s*kbps|320|256|192)\b/i;
const RE_FORMATO_AUDIO_NOMBRE_G = new RegExp(RE_FORMATO_AUDIO_NOMBRE.source, 'gi');
const claveLetras = (s) => String(s || '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '').replace(/[^a-z0-9]+/g, '');

/**
 * ¿Es la DISCOGRAFÍA de un artista? Una carpeta con 2+ subcarpetas y audio, cuyo nombre es el del artista (sin
 * «Discografía/Discography») y lo repiten ≥ 60 % de sus subcarpetas (en su nombre, el de sus carpetas de dentro o el de
 * sus primeras pistas) — o cuyo nombre dice «discografía». Se confirma que una de ellas es MÚSICA (log de ripeo, género,
 * forma de disco…). Devuelve { artista, casan, por, señales } o null.
 */
async function esDiscografia(n, { obraConocida = null } = {}) {
  if (esRaiz(n) || n.hijos.length < 2 || n.tot.audio < 10) return null;
  // «Autor - Título» de un LIBRO conocido (Fichero / biblioteca) no es la discografía de un músico: «William Gibson -
  // Zero History/Zero History cd1…cd11» es la novela en 11 discos (lote 972-1051 de M:, 7-dic: salía como caja de
  // discos con pistas cortas, de duración de canción). Lo decide después la ruta de audiolibros.
  if (obraConocida && /\S\s+-\s+\S/.test(n.nombre) && !RE_DISCOGRAFIA.test(n.nombre)) {
    const obra = await obraConocida(n.nombre.replace(/[._]+/g, ' ')).catch(() => null);
    if (obra) return null;
  }
  // «Vivaldi, Antonio (1678-1741).COLLECTION.FLAC.APE» (segundo seco de M:, 6-dic): «COLLECTION» junto a un formato
  // de audio dice discografía, y el artista se queda sin fechas, etiquetas de formato ni separadores del ripeo.
  // «MahlerCompleteWorks»: el nombre pegado en CamelCase se separa antes de buscar «complete works».
  const nombreSeparado = n.nombre.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  const porNombre = RE_DISCOGRAFIA.test(nombreSeparado)
    || (/\b(collection|colecci[oó]n|box\s*set)\b/i.test(n.nombre.replace(/[._]/g, ' ')) && RE_FORMATO_AUDIO_NOMBRE.test(n.nombre.replace(/[._]/g, ' ')));
  const artista = n.nombre.replace(RE_DISCOGRAFIA, '')
    .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(RE_FORMATO_AUDIO_NOMBRE_G, ' ')
    .replace(/\b(collection|colecci[oó]n|box\s*set)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s,-]+$|^[\s,-]+/g, '')
    .trim();
  // «Apellido, Nombre»: las subcarpetas suelen nombrar solo el apellido («Haydn • Vivaldi - Cello concertos»).
  const clave = claveLetras(/^[^,]{5,},/.test(artista) ? artista.split(',')[0] : artista);
  // CAJA de discos («Harmonia Mundi Music of The Century/HM-Cent-01…20»): subcarpetas con un prefijo común, todas con
  // audio. El nombre no es de un artista, pero es UNA obra: viaja entera.
  // También los discos NUMERADOS: «CD01…CD16», «(001) Paillard - …», «CD01 Bruch - Violin Concertos - Accardo».
  const numerados = n.hijos.filter((h) => RE_PARTE.test(h.nombre) || /^\(?\d{1,3}\)?[\s._-]/.test(h.nombre)).length;
  const conAudio = n.hijos.filter((h) => h.tot.audio > 0);
  const caja = conAudio.length >= 2 && conAudio.length >= n.hijos.length - 1
    // Prefijo de 5+ letras; de 4 («Saaz Flute Volume 2», «Saaz Sitar…», «SAAZCovers») con 3+ discos.
    && (prefijoComun(n.hijos.map((h) => h.nombre)).length >= (n.hijos.length >= 3 ? 4 : 5) || numerados >= n.hijos.length * 0.8);
  if (!porNombre && !caja && clave.length < 5) return null;
  const textoDe = (h) => {
    const nombres = [h.nombre, ...h.ficheros.slice(0, 3).map((f) => f.n)];
    for (const g of h.hijos) nombres.push(g.nombre, ...g.ficheros.slice(0, 2).map((f) => f.n));
    return claveLetras(nombres.join(' '));
  };
  const casan = clave.length >= 5 ? n.hijos.filter((h) => textoDe(h).includes(clave)).length : 0;
  if (!porNombre && !caja && casan < n.hijos.length * 0.6) return null;
  // La muestra: la primera carpeta con 3+ pistas PROPIAS (en «CD01/CD01/<intérpretes>/pistas» están 3 niveles abajo y
  // el detector solo mira dos).
  const conPistas = (x, nivel = 0) => (x.ficheros.filter((f) => f.clase === 'audio').length >= 3 ? x
    : nivel < 4 ? x.hijos.map((h) => conPistas(h, nivel + 1)).find(Boolean) || null : null);
  const muestra = n.hijos.map((h) => conPistas(h)).find(Boolean);
  if (!muestra) return null;
  const ma = await musicaOAudiolibro(muestra.abs, { rutaRel: muestra.rel });
  if ((ma.probabilidades?.musica || 0) < 0.5) return null;
  // Una CAJA sin más (ni el nombre dice discografía ni las subcarpetas nombran al artista) se confirma también sobre la
  // carpeta ENTERA: «The New Meditation Handbook» (4 discos de un libro conocido, ID3) y «Joseph Campbell - World
  // Mythology…» (Volume I/II, género «Lecture», pistas de 91 min) son audiolibros/conferencias en discos, y un disco
  // suelto de muestra no lo ve (tercer seco de M:, 7-dic).
  if (!porNombre && casan < n.hijos.length * 0.6) {
    const todo = await musicaOAudiolibro(n.abs, { rutaRel: n.rel });
    const p = todo.probabilidades || {};
    if ((p.musica || 0) < Math.max(p.audiolibro || 0, p.podcast || 0)) return null;
  }
  return { artista: artista || n.nombre, casan, por: porNombre ? 'el nombre dice discografía' : caja && casan < n.hijos.length * 0.6 ? `caja de ${n.hijos.length} discos con nombre común` : `carpeta con el nombre del artista «${artista}»`, señales: ma.señales.slice(0, 3) };
}

/** Formatos de documento de poco provecho para la biblioteca (texto de procesador, sin maquetación de libro). */
const RE_DOC_POBRE = /\.(doc|docx|rtf|txt|wri|wpd|odt|sxw|wps)$/i;
const MIN_DUDOSO = 10;
const PROPORCION_DUDOSO = 0.6;

/**
 * ¿Es una carpeta de documentos de INTERÉS DUDOSO? Al menos 10 documentos (los sueltos del subárbol y los que hay
 * dentro de sus comprimidos) y ≥ 60 % de ellos en .doc/.rtf/.txt… Devuelve { total, pobres, formatos, sinExpandir } o null.
 */
function deInteresDudoso(n) {
  let total = 0;
  let pobres = 0;
  let sinExpandir = 0;
  let bytesDocs = 0;
  const formatos = new Map();
  const contar = (nombre) => {
    total++;
    if (!RE_DOC_POBRE.test(nombre)) return;
    pobres++;
    const ext = path.extname(nombre).toLowerCase();
    formatos.set(ext, (formatos.get(ext) || 0) + 1);
  };
  const visitar = (x) => {
    for (const f of x.ficheros) {
      if (f.clase === 'doc') { contar(f.n); bytesDocs += f.b; }
      else if (f.comp?.docs?.length) { sinExpandir++; bytesDocs += f.b; f.comp.docs.forEach(contar); }
    }
    for (const h of x.hijos) visitar(h);
  };
  visitar(n);
  if (total < MIN_DUDOSO || pobres < total * PROPORCION_DUDOSO) return null;
  // Los documentos tienen que ser LO QUE ES la carpeta (seco de M:, 6-dic): «Vivaldi … COLLECTION.FLAC.APE»
  // (55 GB de música con 132 libretos/notas en .doc) iba entera a _INTERES DUDOSO por sus papeles. Si el vídeo o
  // el audio pesan más que los documentos, la carpeta es otra cosa y la deciden sus reglas audiovisuales.
  if ((n.tot.audio || n.tot.video) && bytesDocs < n.tot.bytes * 0.5) return null;
  return { total, pobres, formatos: [...formatos.entries()].sort((a, b) => b[1] - a[1]).map(([e]) => e), sinExpandir: sinExpandir || undefined };
}

function clasificacion(pesos, { indicios = [], datos = {}, conclusion = '', via = null } = {}) {
  const candidatos = candidatosDe(pesos);
  const top = candidatos[0] || { tipo: 'indefinido', prob: 0 };
  const decidido = top.prob >= UMBRAL;
  const tipo = decidido ? top.tipo : 'indefinido';
  return {
    tipo,
    via: decidido && DE_BIBLIOTECA.has(tipo) ? (via || 'preproceso') : null,
    confianza: top.prob,
    candidatos,
    indicios,
    datos,
    conclusion: decidido ? conclusion : `¿${candidatos.slice(0, 3).map((c) => `${c.tipo} (${Math.round(c.prob * 100)} %)`).join(' o ')}?${conclusion ? ` — ${conclusion}` : ''}`,
  };
}

/**
 * ¿Libros, revistas o cómics? Cuenta los documentos del subárbol: cómic = .cbz/.cbr/.cb7 o comprimido de imágenes;
 * revista = nombre de número de revista (revista-por-nombre: fecha o «Issue N»); el resto, libro. El nombre de la
 * carpeta («Revistas», «Comics», «Magazines») suma como un tercio del total.
 */
function pesosDocumentales(n) {
  const p = { ebook: 0, revista: 0, comic: 0 };
  const indicios = [];
  const visitar = (x) => {
    for (const f of x.ficheros) {
      if (!['doc', 'audiolibro', 'comprimido:doc', 'comprimido:imagenes', 'comprimido:dudoso', 'parte'].includes(f.clase)) continue;
      if (/\.(cbz|cbr|cb7)$/i.test(f.n) || f.clase === 'comprimido:imagenes') p.comic++;
      else if (clasificarPorNombre({ nombre_archivo: f.n, titulo: '' }, null).clase === 'revista') p.revista++;
      else p.ebook++;
    }
    for (const h of x.hijos) visitar(h);
  };
  visitar(n);
  const total = p.ebook + p.revista + p.comic;
  const ruta = `${n.rel} ${n.nombre}`.replace(/[._]/g, ' ');
  if (/\b(revistas?|magazines?|zeitschriften?|riviste|peri[oó]dicos?|newspapers?)\b/i.test(ruta)) { p.revista += Math.max(1, total / 3); indicios.push('la carpeta dice revistas'); }
  if (/\b(c[oó]mics?|tebeos?|manga|bd|bandes?\s+dessin[ée]es?|graphic\s+novels?)\b/i.test(ruta)) { p.comic += Math.max(1, total / 3); indicios.push('la carpeta dice cómics'); }
  if (p.revista) indicios.push(`${Math.round(p.revista)} nombre(s) de número de revista`);
  if (p.comic) indicios.push(`${Math.round(p.comic)} cómic(s) (.cbz/.cbr o láminas)`);
  if (p.ebook) indicios.push(`${p.ebook} libro(s)/documento(s)`);
  // Suavizado mínimo: un único libro sigue siendo un libro con confianza alta.
  return { pesos: { ebook: p.ebook + 0.1, revista: p.revista + 0.05, comic: p.comic + 0.05 }, indicios };
}

/** Probabilidades de una carpeta de VÍDEO a partir de lo que dijo clasificarCarpetaVideo. */
function pesosVideo(c) {
  const alta = c.confianza === 'alta';
  switch (c.tipo) {
    // Un conjunto de vídeos sin títulos de obra ni pistas (clasificarCarpetaVideo paso 5b): probablemente un programa
    // de TV o un curso; por debajo del umbral → _INDEFINIDOS, pero ENTERO y con el nombre de su carpeta.
    case 'serie': return c.confianza === 'baja' ? { serie: 0.55, tutorial: 0.25, documental: 0.2 } : { serie: 0.9, documental: 0.1 };
    case 'tutorial': return alta ? { tutorial: 0.9, documental: 0.1 } : { tutorial: 0.72, documental: 0.18, pelicula: 0.1 };
    case 'concierto': return { concierto: 0.7, documental: 0.15, pelicula: 0.15 };
    case 'documental': return { documental: 0.85, pelicula: 0.15 };
    // Sin ninguna pista: lo más frecuente es una película; IMDb lo confirmará (fase 2). Un nombre de «release»
    // (calidad DVDRip/1080p…) la hace algo más probable.
    default: return c.calidad ? { pelicula: 0.78, documental: 0.22 } : { pelicula: 0.72, documental: 0.28 };
  }
}

/**
 * CONTRASTE CON IMDb (fase 2, índice local imdb.db de scripts/etl-imdb.js). El nombre solo sugiere película /
 * documental / serie; IMDb lo SABE (tipo + género Documentary). Usuario, 5-dic, sobre «FDR.A.Presidency.Revealed
 * .2005.1of2» (película 72 %): «cualquiera se da cuenta de que es un documental».
 *   - Identificación SEGURA (un candidato, o año exacto, o todos los candidatos dicen lo mismo) → el tipo de IMDb
 *     manda, y los datos (título oficial, año, géneros, duración, nota, directores, enlace) van a la guía.
 *   - Dudosa (homónimos de tipos distintos) → solo un empujón hacia el primero y los candidatos como indicio.
 *   - Una SERIE por numeración de episodios no se vuelve película porque un homónimo lo sea: solo se enriquece.
 * Sin imdb.db (aún no construido, o en el NAS sin copiar) no hace nada.
 * Devuelve { pesos, datos, indicios } (los mismos si no hay nada que añadir).
 */
const TIPOS_CON_IMDB = new Set(['pelicula', 'documental', 'serie']);

/**
 * ¿Está el APELLIDO de un director en el resto de un nombre? Palabra entera, o una grafía cercana cuando el apellido
 * es largo: la transliteración cambia de un idioma a otro («SOLARIS.TARKOWSKI.D1» frente a «Andrei Tarkovsky»,
 * «Eisenstein»/«Eizenshtein»). Cercana = mismas 4 primeras letras y como mucho 2 cambios; con 6 letras o más.
 */
function apellidoEnNombre(apellido, resto) {
  const palabras = String(resto || '').split(' ').filter(Boolean);
  if (palabras.includes(apellido)) return true;
  if (apellido.length < 6) return false;
  return palabras.some((w) => w.length >= 6 && w.slice(0, 4) === apellido.slice(0, 4) && distanciaEdicion(w, apellido) <= 2);
}
/** Distancia de edición (Levenshtein) entre dos palabras cortas. */
function distanciaEdicion(a, b) {
  let previa = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const fila = [i];
    for (let j = 1; j <= b.length; j++) {
      fila[j] = Math.min(previa[j] + 1, fila[j - 1] + 1, previa[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previa = fila;
  }
  return previa[b.length];
}

/**
 * IMDb por los TROZOS de un nombre (`nombre-audiovisual·variantesDeTitulo`). Un trozo suelto («Vampyr», «Heroes»)
 * casa fácil con un homónimo, así que el acierto se acepta solo CORROBORADO por lo que NO es el trozo:
 *   - un director de la ficha está en el resto del nombre («Vampyr» + «Dreyer»; «The Silent World» + «Cousteau»), o
 *   - solo para el nombre ENTERO sin rótulos técnicos, con identificación segura: el año es el de la ficha (±1:
 *     estreno y copia) o, sin año, el título tiene dos palabras o más.
 * Entre homónimos dudosos, gana el único cuyo director está en el nombre. Medido 9-dic: «Heroes. Pau Freixas. 2011»
 * casaba «The Heroes» (2008, serie) — ni año ni director → rechazado.
 * @returns {{r:object, titulo:string, por:string}|null}
 */
function imdbPorVariantes(nombre, anioDatos) {
  const apellidos = (ficha) => (ficha?.directores || []).map((d) => claveTitulo(d).split(' ').pop()).filter((x) => x && x.length >= 3);
  for (const v of variantesDeTitulo(nombre)) {
    const anio = v.anio || anioDatos;
    let r = null;
    try { r = identificarAudiovisual(v.titulo, { anio }); } catch { r = null; }
    if (!r) continue;
    const conDirector = (ficha) => apellidos(ficha).some((a) => apellidoEnNombre(a, v.resto));
    const anioCasa = (ficha) => anio && ficha?.anio && Math.abs(ficha.anio - anio) <= 1;
    // Entre homónimos, el que tiene a su director en el nombre (y, si hay año, ese año).
    const porDirector = r.candidatos.filter((c) => conDirector(c) && (!anio || !c.anio || anioCasa(c)));
    if (porDirector.length === 1) {
      const ficha = porDirector[0];
      return { r: { ...r, ficha, tipo: tipoScoutDe(ficha), documental: ficha.generos.includes('Documentary'), seguro: true },
        titulo: v.titulo, por: `su director, ${ficha.directores.join(', ')}, está en el nombre` };
    }
    // Sin director, solo el nombre ENTERO (sin rótulos técnicos): un trozo corroborado solo por el año casaba mal
    // — «Ten Days That Made the Queen (2006)» → «The Queen» (2006); «wild eye of the leopard (2010)» → el corto
    // «The Leopard» (2010) — porque los títulos cortos tienen homónimos todos los años.
    if (!r.seguro || !v.completo) continue;
    if (anioCasa(r.ficha)) return { r, titulo: v.titulo, por: `año ${r.ficha.anio}` };
    if (!anio && claveTitulo(v.titulo).split(' ').length >= 2) return { r, titulo: v.titulo, por: 'el nombre entero sin rótulos' };
  }
  return null;
}
// `rDado`: una identificación ya hecha (por el tt-id de la nota .nfo adjunta, `identificarPorId`).
function contrastarConImdb(tipoNombre, pesos, datos, indicios = [], rDado = null) {
  if (!TIPOS_CON_IMDB.has(tipoNombre) || (!datos?.titulo && !rDado)) return { pesos, datos, indicios };
  let r = rDado;
  if (!r) try { r = identificarAudiovisual(datos.titulo, { anio: datos.anio || null }); } catch { r = null; }
  // EPISODIO con título tras el año («BBC.Arena.2012.Dickens.on.Film»): el título de delante («BBC Arena») no está en
  // IMDb; lo de detrás sí, como episodio de «Arena». Se da por SEGURO solo si la serie de IMDb está en el nombre de
  // delante del año — dos piezas independientes que casan.
  const { tras_anio: trasAnio, partes_titulo: partesTitulo, nombre_crudo: nombreCrudo, ...datosSinCola } = datos || {};
  datos = datosSinCola;
  // PROGRAMA DOBLE de un DVD («Doctor X_The Return of Doctor X»): el nombre entero no está en IMDb; cada título por
  // separado, sí. Basta con que uno sea seguro; la carpeta conserva los dos títulos (8-dic, «dr1.part01»).
  let programaDoble = null;
  if ((!r || !r.seguro) && partesTitulo?.length > 1) {
    for (const t of partesTitulo) {
      let rp = null;
      try { rp = identificarAudiovisual(t, { anio: datos.anio || null }); } catch { rp = null; }
      if (!rp?.seguro) continue;
      r = rp;
      programaDoble = partesTitulo;
      indicios = [...indicios, `programa doble (${partesTitulo.join(' + ')}): «${t}» identificado en IMDb`];
      break;
    }
  }
  if ((!r || !r.seguro) && trasAnio) {
    let re = null;
    try { re = identificarAudiovisual(trasAnio, { anio: datos.anio || null }); } catch { re = null; }
    const serie = re?.ficha?.serie ? claveTitulo(re.ficha.serie) : '';
    // Palabras enteras: «arena» casa en «bbc arena», no en «arenas».
    if (re && serie && ` ${claveTitulo(datos.titulo || '')} `.includes(` ${serie} `)) {
      r = { ...re, seguro: true };
      indicios = [...indicios, `episodio «${re.ficha.titulo}» de la serie «${re.ficha.serie}» (IMDb; la serie está en el nombre)`];
    }
  }
  // VARIANTES DEL NOMBRE (9-dic): un nombre hecho a mano mezcla título, director, año y rótulos («Vampyr. Dreyer.
  // Criterion», «Xavier Dolan - 2014 Mommy»). Cada trozo se busca aparte y el acierto se CORROBORA con lo que queda.
  if (!r?.seguro && (nombreCrudo || datos.titulo)) {
    const v = imdbPorVariantes(nombreCrudo || datos.titulo, datos.anio || null);
    if (v) {
      r = v.r;
      indicios = [...indicios, `IMDb por un trozo del nombre: «${v.titulo}» (${v.por})`];
    }
  }
  if (!r) return { pesos, datos, indicios };
  const f = r.ficha;
  // corto/especial de IMDb se archivan como película (no hay categoría propia); el género Documentary ya los hizo documental.
  const tipo = r.tipo === 'corto' || r.tipo === 'especial' ? 'pelicula' : r.tipo;
  // Una ficha que solo tiene TMDB (la obra no está en la IMDb local) se rotula como tal y lleva su id de TMDB.
  const fuente = f.imdb ? 'IMDb' : 'TMDB';
  const resumen = `${fuente}: «${f.titulo}»${f.anio ? ` (${f.anio})` : ''} ${f.tipo_imdb}${f.generos.length ? ` · ${f.generos.join(', ')}` : ''}${f.idioma_original ? ` · idioma original ${f.idioma_original.join(', ')}` : ''} · ${f.imdb || `tmdb ${f.tmdb}`}`;
  if (tipoNombre === 'serie' && tipo !== 'serie') {
    // Capítulos numerados que IMDb tiene como UNA obra («Stanley_Kubricks_Boxes1…5» = «Stanley Kubrick's Boxes»,
    // tvMovie documental de 2008): sigue siendo una serie de capítulos (así la ve el usuario), pero con los datos
    // de IMDb en la guía si la identificación es segura; si no, solo como indicio.
    if (!r.seguro) return { pesos, datos, indicios: [...indicios, `${resumen} — dudoso, no cambia la serie`] };
    return { pesos, datos: { ...datos, imdb: f.imdb, tmdb: f.tmdb, imdb_tipo: f.tipo_imdb, titulo_imdb: f.titulo, anio: f.anio || datos.anio,
      generos: f.generos.length ? f.generos : undefined, minutos: f.minutos, nota_imdb: f.nota, directores: f.directores,
      idioma_original: f.idioma_original, documental: r.documental || undefined }, indicios: [...indicios, `${resumen} — en IMDb es una obra; aquí, en capítulos`] };
  }
  if (!r.seguro) {
    const otros = r.candidatos.slice(1, 4).map((c) => `${c.titulo}${c.anio ? ` (${c.anio})` : ''} ${c.tipo_imdb}`).join('; ');
    const empujado = { ...pesos, [tipo]: (pesos[tipo] || 0) + 0.15 };
    // Los candidatos viajan en los datos: la DURACIÓN de la copia, leída después de su cabecera, puede desempatar
    // (`desempatarPorDuracion`) — «Life Itself» (2014) dura 120 min; su homónimo «5 Flights Up», 92.
    const imdbCandidatos = r.candidatos.slice(0, 5).map((c) => ({ imdb: c.imdb, titulo: c.titulo, anio: c.anio, tipo_imdb: c.tipo_imdb, minutos: c.minutos,
      documental: tipoScoutDe(c) === 'documental' || undefined }));
    return { pesos: empujado, datos: { ...datos, imdb_candidatos: imdbCandidatos }, indicios: [...indicios, `${resumen} — DUDOSO, otros: ${otros}`] };
  }
  const nuevos = tipo === 'documental' ? { documental: 0.92, pelicula: 0.08 }
    : tipo === 'serie' ? { serie: 0.92, documental: 0.08 }
      : { pelicula: 0.9, documental: 0.1 };
  const datosImdb = {
    ...datos,
    titulo: f.titulo,
    titulo_original: f.titulo_original,
    // Idioma original (Wikidata): para buscar por idioma; el de la COPIA va aparte (idiomas_audio/idiomas_subtitulos).
    idioma_original: f.idioma_original,
    anio: f.anio || datos.anio,
    imdb: f.imdb,
    tmdb: f.tmdb,
    imdb_tipo: f.tipo_imdb,
    generos: f.generos.length ? f.generos : undefined,
    minutos: f.minutos,
    nota_imdb: f.nota,
    votos_imdb: f.votos || undefined,
    directores: f.directores,
    serie_documental: tipo === 'serie' && r.documental ? true : undefined,
    // Episodio documental de una serie de la tele («The Lost Legions of Varus» = «Secret History» 9x4).
    episodio_de: f.serie ? { serie: f.serie, imdb: f.serie_imdb, temporada: f.temporada, episodio: f.episodio } : undefined,
    temporadas: f.temporadas,
    episodios_imdb: f.episodios,
  };
  // Programa doble: la ficha de IMDb es de UNA de las dos películas; el título de la unidad, los dos.
  if (programaDoble) Object.assign(datosImdb, { titulo: programaDoble.join(' + '), titulo_imdb: f.titulo, anio: undefined, programa_doble: programaDoble });
  return { pesos: nuevos, datos: datosImdb, indicios: [...indicios, resumen] };
}

/**
 * _SERIES es para series de FICCIÓN (usuario, 7-dic: «casi todo lo que hay bajo _SERIES son en realidad series de
 * documentales, o programas de tv. Yo interpreto más bien _SERIES como series de ficción»). Una serie es de ficción
 * solo si IMDb le da géneros y ninguno es de no ficción; sin géneros (nombre sin casar en IMDb) se toma por
 * documental o programa de TV, que es lo que abunda en estas descargas. La guía conserva que es una serie
 * (datos.es_serie) para que su ingesta la trate como tal.
 */
const GENEROS_NO_FICCION = new Set(['Documentary', 'Reality-TV', 'Talk-Show', 'News', 'Game-Show']);
export function esSerieDeFiccion(datos = {}) {
  if (datos.serie_documental || datos.documental) return false;
  const generos = datos.generos || [];
  return generos.length > 0 && !generos.some((g) => GENEROS_NO_FICCION.has(g));
}
function serieDeNoFiccionADocumental(a) {
  if (a.tipo !== 'clasificar' || a.cat?.tipo !== 'serie' || esSerieDeFiccion(a.cat.datos)) return a;
  const porque = a.cat.datos?.generos?.length ? `géneros IMDb ${a.cat.datos.generos.join(', ')}` : 'sin géneros de ficción en IMDb';
  return { ...a, cat: { ...a.cat, tipo: 'documental', datos: { ...a.cat.datos, es_serie: true },
    indicios: [...(a.cat.indicios || []), `serie de no ficción (${porque}) → _DOCUMENTALES; _SERIES es solo ficción`] } };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// POLÍTICA DE CERTEZA (usuario, 7-dic, tras la ejecución en M: que repartió cursos, DVD y colecciones en miles de
// «películas» y hubo que deshacerla): SCOUT solo MUEVE lo que sabe con certeza, y nunca rompe una unidad.
//   1. La UNIDAD es la carpeta que cuelga de la raíz o de un cajón sin significado («Descargas», «Sin clasificar»…).
//      Viaja ENTERA. Una carpeta dentro de una carpeta («X.part1/X») es el rastro de una descompresión: la misma.
//   2. Una unidad que contiene SOFTWARE nunca se rompe: entera a _SOFTWARE si el software manda; si no, se queda.
//   3. Si lo de dentro es de UNA clase (un curso por capítulos, una colección de libros, un audiolibro en volúmenes,
//      una serie por episodios) → la unidad entera a esa clase. Si son clases DISTINTAS bien identificadas (cine y
//      documentales mezclados, o muchas películas distintas) → CONTENEDOR: no se toca y se anota para pasarle SCOUT
//      aparte, como a una raíz.
//   4. UMBRALES: cine/documental/serie solo con IMDb seguro (por título y año, o por el tt-id de la nota .nfo
//      adjunta) o con la serie probada por sus episodios; el resto, con confianza ≥ UMBRAL_MOVER. Lo que no llega
//      SE QUEDA donde está (el informe lo lista como «sin certeza» con sus candidatos).
//   5. El NOMBRE de la carpeta contenedora cuenta (usuario: «lo que haya bajo _TRAINING probablemente sean cursos;
//      bajo _EBOOKS libros, revistas, audiolibros… también software, libros con código o diccionarios
//      instalables»): lo que casa con ella se da por cierto; lo que la contradice, solo con prueba propia.
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

/** Confianza mínima para mover lo que no es audiovisual (lo audiovisual pide IMDb). */
const UMBRAL_MOVER = Number(process.env.SCOUT_UMBRAL_MOVER) || 0.8;

// Lo que es «basura» o estructura (copias, descartables, descargas a medias, papeles personales, interés dudoso):
// su decisión no depende de identificar una obra.
const TIPOS_ESTRUCTURALES = new Set(['duplicado', 'descartable', 'incompleto', 'personal', 'dudoso']);
const TIPOS_AV_IMDB = new Set(['pelicula', 'documental', 'serie']);
const TIPOS_BIBLIOTECA = new Set(['ebook', 'revista', 'comic', 'audiolibro']);

// Lo que el NOMBRE de una carpeta contenedora dice de lo que hay debajo (la más cercana manda).
const PISTAS_DE_CONTENEDOR = [
  [/\b(training|trainings|cursos?|courses?|tutorials?|tutoriales|formaci[oó]n|lessons|clases|aprendizaje|learning)\b/i,
    ['tutorial', 'curso-video', 'curso-audio']],
  [/\b(audiolibros?|audiobooks?|audio\s*libros?)\b/i, ['audiolibro']],
  [/\b(revistas?|magazines?)\b/i, ['revista']],
  [/\b(comics?|c[oó]mics|manga|bd)\b/i, ['comic']],
  // Bajo una carpeta de libros también hay software (diccionarios instalables, el código de un libro): no se saca.
  [/\b(e-?books?|libros?|books?|biblioteca|library|lecturas?)\b/i, ['ebook', 'revista', 'comic', 'audiolibro', 'software']],
  [/\b(documentales?|documentar(y|ies)|docus?)\b/i, ['documental', 'serie']],
  [/\b(series|tv\s*shows?|televisi[oó]n)\b/i, ['serie', 'documental']],
  [/\b(cine|pel[ií]culas?|movies?|films?|filmoteca)\b/i, ['pelicula', 'documental', 'concierto']],
  [/\b(m[uú]sica|music|discograf[ií]as?|conciertos?)\b/i, ['musica', 'concierto']],
  [/\b(software|programas|apps|aplicaciones|utilidades|utilities|juegos|games)\b/i, ['software']],
];

/** Las clases que sugieren las carpetas que CONTIENEN a `rel` (la más cercana con pista), o null. */
function pistaDeContenedor(rel) {
  const dirs = String(rel || '').split('/').filter(Boolean).slice(0, -1).reverse();
  for (const d of dirs) {
    const nombre = nombreDeCajon(d).replace(/[._-]+/g, ' ');
    for (const [re, tipos] of PISTAS_DE_CONTENEDOR) if (re.test(nombre)) return { carpeta: d, tipos };
  }
  return null;
}

/** El nombre de una acción para buscarle pistas: su ruta relativa y, si es de sueltos, los nombres de sus ficheros. */
function nombreDeAccion(a) {
  return [a.rel, ...(a.ficheros || [])].filter(Boolean).join('/');
}

/** ¿Hay un tt-id de IMDb en las notas (.nfo/.txt) adjuntas? → la identificación por id, o null. */
function imdbDeNotas(a) {
  for (const nota of a.notas || []) {
    const m = String(nota.texto || '').match(/imdb\.[a-z.]+\/title\/(tt\d{6,9})|\b(tt\d{7,9})\b/i);
    if (!m) continue;
    const r = identificarPorId(m[1] || m[2]);
    if (r) return r;
  }
  return null;
}

/**
 * ¿Es CIERTA la clasificación de esta acción? Devuelve { ok, por } (por = el porqué, para el informe).
 * Puede completar la acción con IMDb por la nota adjunta (si la trae y el nombre no bastó).
 */
function certeza(a) {
  const c = a.cat;
  const tipo = c.tipo;
  const pista = pistaDeContenedor(a.rel);
  if (TIPOS_ESTRUCTURALES.has(tipo)) return { ok: true, por: 'decisión estructural' };
  if (tipo === 'indefinido') {
    // Sin ganador claro: la carpeta contenedora decide si su clase es una de las candidatas con peso.
    const elegida = pista && c.candidatos.find((x) => pista.tipos.includes(x.tipo) && x.prob >= 0.2);
    if (elegida) return { ok: true, por: `«${pista.carpeta}» dice ${elegida.tipo}`, adoptar: elegida.tipo };
    // Un conjunto de vídeos sin títulos de obra cuyo nombre es una materia técnica («Developing Android Applications
    // with Java», 34 vídeos; «Lightroom vs bridge», 101) es un curso, no una serie.
    const materia = c.candidatos.some((x) => x.tipo === 'tutorial' && x.prob >= 0.2) && materiaTecnica(nombreDeAccion(a));
    if (materia) return { ok: true, por: `curso de «${materia}»`, adoptar: 'tutorial' };
    // Un conjunto de vídeos con una pista de documental en el nombre (cadena o programa: «Horizon-Einsteins.Universe»)
    // es una serie documental — y las series de no ficción van a _DOCUMENTALES (usuario, 7-dic).
    const conjuntoDocumental = (c.indicios || []).some((x) => /pista.{0,4}documental/.test(x))
      && c.candidatos.some((x) => x.tipo === 'documental' && x.prob >= 0.2)
      && c.candidatos.every((x) => ['serie', 'documental', 'tutorial', 'pelicula'].includes(x.tipo));
    if (conjuntoDocumental) return { ok: true, por: 'pista de documental en el nombre', adoptar: 'documental' };
    // UNA sola obra entre película y documental (homónimos dudosos en IMDb): lo deciden sus pistas y su duración,
    // pero solo con una razón de verdad (no el «sin pistas»).
    const [x1, x2] = c.candidatos;
    if (c.datos?.obra_unica && ['pelicula', 'documental'].includes(x1?.tipo) && (!x2 || ['pelicula', 'documental', 'serie'].includes(x2.tipo))) {
      const d = peliculaODocumental(a, pista);
      if (d.seguro) return { ok: true, por: `una sola obra, IMDb dudoso: ${d.por}`, adoptar: d.tipo };
    }
    return { ok: false, por: 'sin ganador claro' };
  }
  if (pista && pista.tipos.includes(tipo)) return { ok: true, por: `bajo «${pista.carpeta}»` };
  // Una marca de formación en su ruta (vídeo suelto «Lynda.com - …mp4») certifica el curso.
  // (Los sueltos de un cajón traen el nombre en sus ficheros, no en la ruta: «SIN CLASIFICAR/Gnomon (Syd Mead) 1….avi».)
  const marca = ['tutorial', 'curso-video', 'curso-audio'].includes(tipo) && marcaFormacion(nombreDeAccion(a), { conVideo: tipo !== 'curso-audio' });
  if (marca) return { ok: true, por: `marca de formación «${marca}»` };
  // Un curso (ya lo es por su estructura: lecciones numeradas, material de ejercicios, «tutorial»…) sobre una materia
  // técnica: «The Indispensable Cinema 4D», «SQL Server 2014 Backup and Recovery».
  const materia = tipo === 'tutorial' && materiaTecnica(nombreDeAccion(a));
  if (materia) return { ok: true, por: `curso de «${materia}»` };
  // Bajo una carpeta de libros, el software (diccionario instalable, el código de un libro) no se saca a _SOFTWARE.
  if (pista && tipo === 'software' && pista.tipos.includes('ebook')) return { ok: false, por: `software bajo «${pista.carpeta}» (¿diccionario, código de un libro?)` };
  const contradice = pista ? ` (y «${pista.carpeta}» sugiere ${pista.tipos[0]})` : '';
  if (TIPOS_AV_IMDB.has(tipo)) {
    if (!c.datos?.imdb) {
      const r = imdbDeNotas(a);
      if (r) {
        const im = contrastarConImdb(tipo, { [tipo]: 1 }, c.datos || {}, c.indicios || [], r);
        const nueva = clasificacion(im.pesos, { indicios: [...im.indicios, 'IMDb por el enlace de la nota adjunta'], datos: im.datos, conclusion: tituloConAnio(im.datos), via: c.via });
        a.cat = { ...nueva, guia: c.guia };
      }
    }
    if (a.cat.datos?.imdb) return { ok: true, por: `IMDb ${a.cat.datos.imdb}` };
    if (a.cat.datos?.tmdb) return { ok: true, por: `TMDB ${a.cat.datos.tmdb}` };
    // Una serie probada por su estructura (SxxEyy, capítulos numerados con el mismo nombre). «El nombre de la carpeta
    // se repite en los vídeos» NO basta: «2001.A.Space.Odyssey.Bonus» son los extras de una película (lote 1, 7-dic).
    if (tipo === 'serie' && (c.indicios || []).some((x) => /SxxEyy|capítulos numerados/.test(x))) return { ok: true, por: 'episodios numerados' };
    // UNA sola obra (un vídeo y sus satélites, sus partes o un DVD) que IMDb no conoce: lo deciden las pistas y la
    // duración (usuario, 8-dic) — pero solo hacia DOCUMENTAL. IMDb tiene casi todos los largometrajes, así que no estar
    // en IMDb apunta a documental de televisión, curso o nombre críptico, no a película: el 9-dic, 176 de 203 unidades
    // de _CINE habían entrado así y gran parte eran documentales y algún tutorial (usuario).
    if ((tipo === 'pelicula' || tipo === 'documental') && c.datos?.obra_unica) {
      // Antes que nada, un curso: marca de formación («standard deviants», «TutsPlus», «NetTuts»…) → _TRAINING; una
      // materia técnica sola («Acelerando After Effects.iso») no basta para decir curso, pero sí para no decir película.
      const nombre = nombreDeAccion(a);
      const marcaCurso = marcaFormacion(nombre, { conVideo: true });
      if (marcaCurso) return { ok: true, por: `una sola obra, sin IMDb, con marca de formación «${marcaCurso}»`, adoptar: 'tutorial' };
      const materia = materiaTecnica(nombre);
      if (materia) return { ok: false, por: `sin identificar en IMDb y nombra «${materia}» (¿un curso?)` };
      const d = peliculaODocumental(a, pista);
      if (!d.tipo) return { ok: false, por: `sin identificar en IMDb: ${d.por}` };
      return { ok: true, por: `una sola obra, sin casar en IMDb: ${d.por}`, ...(d.tipo !== tipo ? { adoptar: d.tipo } : {}) };
    }
    return { ok: false, por: `sin identificar en IMDb${contradice}` };
  }
  // AUDIOLIBRO con prueba propia: sus etiquetas ID3 casan con un libro del Fichero, el género ID3 lo dice, o la ruta
  // lo dice y las pistas son largas («2312 (Audiobook) By Kim Stanley Robinson», «50 Popular Beliefs…»: 74-78 %,
  // se quedaban por debajo del 80 %; lote 1, 7-dic). Un libro conocido solo por el NOMBRE no basta (casa mal).
  if (tipo === 'audiolibro') {
    const prueba = (c.indicios || []).find((x) => /\(etiquetas ID3\) es un libro conocido|género ID3 «(Audio ?book|Speech|Spoken|Hörbuch)/i.test(x)
      || (/la ruta dice audiolibro/.test(x) && (c.indicios || []).some((y) => /pistas largas/.test(y))));
    if (prueba && c.confianza >= 0.7) return { ok: true, por: `audiolibro: ${prueba.replace(/^📖\s*/, '').slice(0, 80)}` };
    // «(Unabridged)», «Audiobook», «read by…» en el nombre: así solo se llaman los audiolibros («Gerald J. Davis -
    // Gilgamesh The New Translation (Unabridged)», 72 %; 8-dic).
    const marcaLibro = nombreDeAccion(a).match(/(^|[^a-z])(unabridged|abridged|audio ?books?|audiolibros?|h[oö]rbuch|livre audio|read by|narrated by|le[ií]do por)([^a-z]|$)/i);
    if (marcaLibro && c.confianza >= 0.6) return { ok: true, por: `audiolibro: «${marcaLibro[2]}» en el nombre` };
  }
  // MÚSICA con prueba de disco: género ID3 de música, log de ripeo o .cue, junto a otra señal de disco (forma de las
  // pistas, libreto, forma musical). «Erik Satie - 3 Gymnopedies… [mp3]» (17 pistas de ~4 min, género Classical,
  // libreto escaneado) se quedaba en 70 % porque el «libro conocido» del Fichero aún restaba (usuario, 8-dic).
  if (tipo === 'musica' && c.confianza >= 0.6) {
    const fuertes = (c.indicios || []).filter((x) => /^🎵 (género ID3|log de ripeo|hoja \.cue)/.test(x));
    const otras = (c.indicios || []).filter((x) => /^🎵 /.test(x) && !fuertes.includes(x));
    if (fuertes.length && otras.length) return { ok: true, por: `disco: ${fuertes[0].replace(/^🎵\s*/, '')} + ${otras.length} señal(es) más` };
  }
  if (c.confianza >= UMBRAL_MOVER && !pista) return { ok: true, por: `confianza ${Math.round(c.confianza * 100)} %` };
  // Contra la carpeta contenedora hace falta más: confianza alta de verdad.
  if (c.confianza >= 0.9) return { ok: true, por: `confianza ${Math.round(c.confianza * 100)} %, aunque${contradice}` };
  return { ok: false, por: `confianza ${Math.round(c.confianza * 100)} %${contradice}` };
}

// Ripeos de una emisión de televisión: lo que se graba de la tele es, en estas descargas, casi siempre documental.
const RE_RIPEO_TV = /(^|[^a-z0-9])(pdtv|hdtv|dsr|tvrip|satrip|dvbrip|tntrip|hdtvrip)([^a-z0-9]|$)/i;
// Un largometraje dura 75 min o más; un documental de televisión, 45-60 (los de 2 h se emiten en 2 partes).
const MIN_LARGOMETRAJE = 75;
const MIN_OBRA = 20;
/**
 * ¿Película o documental? Para una obra única que IMDb no identificó: la carpeta contenedora, las pistas del nombre
 * (cadena, «documentary», «1of2»), el ripeo de TV y la duración leída de la cabecera del vídeo.
 */
function peliculaODocumental(a, pista) {
  const c = a.cat;
  const d = c.datos || {};
  const texto = `${a.rel || ''} ${(a.ficheros || []).join(' ')}`;
  // `seguro`: la razón es una pista de verdad (no el «sin pistas», que solo vale si la clase ya era película/documental).
  const es = (tipo, por) => ({ tipo, por, seguro: true });
  if (pista?.tipos.includes('documental') && !pista.tipos.includes('pelicula')) return es('documental', `bajo «${pista.carpeta}»`);
  if (pista?.tipos.includes('pelicula') && !pista.tipos.includes('documental')) return es('pelicula', `bajo «${pista.carpeta}»`);
  if ((c.indicios || []).some((x) => /pista.{0,4}documental/.test(x))) return es('documental', 'pista de documental en el nombre');
  if (d.cadena) return es('documental', `emitido por ${d.cadena}`);
  if (d.partes >= 2) return es('documental', `emisión en ${d.partes} partes`);
  const min = d.minutos_copia;
  // Un vídeo de pocos minutos («stargaze», 8 min) es un clip: ni película ni documental de televisión.
  if (min && min < MIN_OBRA) return { tipo: null, por: `dura ${min} min: un clip, no una obra` };
  if (min && min < MIN_LARGOMETRAJE) return es('documental', `dura ${min} min (formato de televisión)`);
  // Un largometraje puede ser un documental de cine («Samsara», 102 min): si IMDb tiene un documental con ese
  // título, la duración no basta para decir película.
  if (min && (d.imdb_candidatos || []).some((x) => x.documental)) return { tipo: 'documental', por: `dura ${min} min, pero IMDb tiene un documental con ese título`, seguro: false };
  if (RE_RIPEO_TV.test(texto)) return es('documental', 'grabado de la televisión');
  // Sin pistas, lo que IMDb no conoce es DOCUMENTAL por descarte: IMDb tiene casi todos los largometrajes de ficción,
  // y lo que no casa es tele, cine documental o divulgación. Medido el 9-dic: de las 142 obras únicas sin IMDb que se
  // apartaron a _CINE/_DUDOSOS para mirarlas a mano, «casi todo eran documentales» (usuario); de las 24 que se
  // quedaron en _CINE, todas las había confirmado IMDb. (`seguro:false`: vale para la obra sin IMDb, no para
  // desempatar homónimos de IMDb, donde la ficha puede ser de verdad una película.)
  if (min) return { tipo: 'documental', por: `dura ${min} min y IMDb no la conoce: documental por descarte`, seguro: false };
  return { tipo: 'documental', por: 'IMDb no la conoce y no hay pistas: documental por descarte', seguro: false };
}

/**
 * ENVOLTORIOS de lo que SE QUEDA (usuario, 9-dic: «M:\Female.Orgasm.Blueprint.part01\Female.Orgasm.Blueprint» →
 * «M:\Female.Orgasm.Blueprint»). Lo que se clasifica ya deja atrás sus envoltorios al moverse; lo que se queda (sin
 * certeza, contenedor) los conservaba. Se marca `desenvolver: { envoltorio, destino }` en esas acciones: la carpeta
 * de dentro sube al sitio del envoltorio de fuera con su propio nombre, y los envoltorios vacíos se retiran
 * (`desenvolverUnidad`, al ejecutar). Solo envoltorios sin ficheros propios (`envoltorio` → 'colapsar').
 */
function marcarDesenvolver(acciones, raizNodo) {
  const envueltaEn = new Map();
  const recorrer = (n) => {
    for (const h of n.hijos) {
      if (esRaiz(h)) { recorrer(h); continue; }
      const u = sinEnvoltorios(h);
      if (u !== h) envueltaEn.set(u.abs, h.abs);
    }
  };
  recorrer(raizNodo);
  for (const a of acciones) {
    if (a.tipo !== 'dejar' || a.ficheros || !envueltaEn.has(a.abs)) continue;
    const env = envueltaEn.get(a.abs);
    a.desenvolver = { envoltorio: env, destino: path.join(path.dirname(env), path.basename(a.abs)) };
  }
}

/**
 * Sube una unidad que se queda al sitio de su envoltorio y retira los envoltorios vacíos. Si el nombre ya está
 * ocupado por otra cosa, uno libre. Devuelve { destino, envoltorios_retirados } o null si no se pudo (cambió algo).
 */
export async function desenvolverUnidad(a, { raiz }) {
  const { envoltorio: env, destino } = a.desenvolver || {};
  if (!env || !(await existe(a.abs))) return null;
  // Lo de dentro sube primero a un nombre provisional junto al envoltorio: el destino puede llamarse COMO el
  // envoltorio («X/X» → «X»), y hasta que este no se retire no queda libre.
  const provisional = await destinoLibre(path.join(path.dirname(env), `.scout-desenvolver-${path.basename(a.abs)}`));
  await moverArbol(a.abs, provisional);
  const retirados = await retirarVaciosHaciaArriba(path.dirname(a.abs), path.dirname(env));
  // Si el envoltorio no se pudo retirar (alguien dejó algo dentro), el nombre del destino puede seguir ocupado.
  const final = await destinoLibre(destino);
  await fs.rename(provisional, final);
  return { destino: final, envoltorios_retirados: retirados };
}

/** Una acción que se queda donde está, con el porqué y (si la había) la clasificación propuesta. */
function quedarse(base, estado, motivo, cat = null) {
  return { tipo: 'dejar', estado, abs: base.abs, rel: base.rel, ...(base.ficheros ? { ficheros: base.ficheros } : {}), motivo, bytes: base.bytes, ...(cat ? { cat } : {}) };
}

/**
 * Aplica la política de certeza a las acciones de `decidir`: agrupa por UNIDAD, une lo que el análisis partió,
 * aparta los contenedores y deja en su sitio lo incierto. Devuelve la nueva lista.
 */
function aplicarCerteza(acciones, raizNodo) {
  // Las unidades: los hijos de la raíz y de los cajones (que son raíces a su vez).
  const unidades = new Map();
  const cajones = new Set();
  // La unidad de un hijo de la raíz es la carpeta de DENTRO de sus envoltorios («dr1.part01/Doctor X_The Return of
  // Doctor X»): `visitar` ya decidió sobre esa, y aquí la unidad volvía a ser la de fuera, con su nombre críptico.
  const recorrer = (n) => {
    cajones.add(n.abs);
    for (const h of n.hijos) {
      if (esRaiz(h)) { recorrer(h); continue; }
      const u = sinEnvoltorios(h);
      unidades.set(u.abs, u);
    }
  };
  recorrer(raizNodo);
  const unidadDe = (abs) => {
    for (let d = abs; ; d = path.dirname(d)) {
      if (unidades.has(d)) return d;
      if (cajones.has(d) || path.dirname(d) === d) return null;
    }
  };

  const fuera = [];
  const porUnidad = new Map();
  for (const a of acciones) {
    const u = unidadDe(a.abs);
    // Sueltos de la raíz o de un cajón: cada uno es su propia unidad.
    if (!u) { fuera.push(a); continue; }
    if (!porUnidad.has(u)) porUnidad.set(u, []);
    porUnidad.get(u).push(a);
  }

  const resultado = [];
  const decidirSuelta = (a) => {
    if (a.tipo !== 'clasificar') { resultado.push(a); return; }
    const v = certeza(a);
    if (!v.ok) { resultado.push(quedarse(a, 'sin-certeza', v.por, a.cat)); return; }
    if (v.adoptar) {
      const via = TIPOS_BIBLIOTECA.has(v.adoptar) ? (a.ficheros ? 'inbox' : 'preproceso') : null;
      a.cat = { ...a.cat, tipo: v.adoptar, via, conclusion: `${a.cat.conclusion} → ${v.adoptar} (${v.por})` };
    }
    a.cat = { ...a.cat, indicios: [...(a.cat.indicios || []), `✔ certeza: ${v.por}`] };
    resultado.push(a);
  };
  fuera.forEach(decidirSuelta);

  for (const [u, grupo] of porUnidad) {
    const n = unidades.get(u);
    const nombre = n.nombre.replace(/\.part0*\d+$/i, '');
    const base = { abs: n.abs, rel: n.rel, bytes: n.tot.bytes };
    // Algo dentro que no se toca (una guía del usuario, una carpeta ilegible): la unidad entera se queda.
    const intocable = grupo.find((a) => a.tipo === 'dejar');
    if (intocable) { resultado.push(quedarse(base, 'sin-certeza', `dentro: ${intocable.motivo} (${intocable.rel})`)); continue; }
    // Una MARCA de formación en el nombre de la unidad o de su carpeta contenedora (DigitalTutors, Lynda,
    // Pluralsight…) es un curso con certeza, entero, aunque traiga autorun/instaladores (usuario, 7-dic).
    const marca = marcaFormacion(n.rel, { conVideo: n.tot.video > 0 });
    if (marca) {
      const claseCurso = !n.tot.video && n.tot.audio > 0 ? 'curso-audio' : 'tutorial';
      resultado.push({ tipo: 'clasificar', ...base, motivo: 'curso (marca de formación)', n: grupo.length, nombreDestino: nombreSeguro(nombre),
        cat: { ...clasificacion({ [claseCurso]: 1 }, { conclusion: nombre, datos: { titulo: nombre } }),
          indicios: [`marca de formación «${marca}» en el nombre`, `✔ certeza: «${marca}» solo publica cursos`] } });
      continue;
    }
    // La unidad ya es UNA acción entera: solo falta la certeza.
    if (grupo.length === 1 && grupo[0].abs === n.abs && !grupo[0].ficheros) {
      const a = grupo[0];
      // Documentos con su AUDIO, y el audio es lo que pesa («Robert Irwin - The Orgasm Maestro Method/Volume 1…7»,
      // cada volumen con su PDF y su MP3): una colección de AUDIOLIBROS, no de ebooks (usuario, 7-dic).
      const subsConAudio = n.hijos.filter((h) => h.tot.audio > 0).length;
      if (a.tipo === 'clasificar' && a.cat.tipo === 'ebook' && !n.tot.video && n.tot.audio >= 3 && n.tot.abytes >= n.tot.bytes * 0.6) {
        a.cat = { ...a.cat, tipo: 'audiolibro', via: 'inbox',
          guia: subsConAudio >= 2 ? { accion: 'coleccion-audiolibros' } : { accion: 'audiolibro' },
          conclusion: `${nombre}: ${subsConAudio >= 2 ? `colección de audiolibros (${subsConAudio} carpetas)` : 'audiolibro'} con sus documentos`,
          indicios: [...(a.cat.indicios || []), `el audio pesa el ${Math.round((n.tot.abytes / n.tot.bytes) * 100)} % (${n.tot.audio} pistas) junto a los documentos`] };
      }
      decidirSuelta(a);
      continue;
    }

    // Varias acciones dentro: ¿de qué clase es la unidad?
    const bytesDe = (a) => a.bytes || 0;
    const porTipo = new Map();
    for (const a of grupo) porTipo.set(a.cat.tipo, (porTipo.get(a.cat.tipo) || 0) + bytesDe(a));
    // Contra el TAMAÑO REAL de la unidad, no solo lo que recibió decisión: en «The private life of a masterpiece»
    // solo un PDF despistado tenía acción y sus 50 vídeos ninguna → «ebook 100 %» y la serie entera iba a _EBOOKS
    // (re-pasada de M:, 8-dic). Lo que nadie decidió cuenta como indefinido.
    const decididos = [...porTipo.values()].reduce((s, b) => s + b, 0);
    const total = Math.max(decididos, n.tot?.bytes || 0) || 1;
    if (total > decididos * 1.25) porTipo.set('indefinido', (porTipo.get('indefinido') || 0) + (total - decididos));
    const [dominante, bytesDom] = [...porTipo.entries()].sort((x, y) => y[1] - x[1])[0];
    const reparto = [...porTipo.entries()].sort((x, y) => y[1] - x[1]).map(([t, b]) => `${t} ${Math.round((b / total) * 100)} %`).join(', ');
    const miembros = grupo.filter((a) => a.cat.tipo === dominante);
    const pista = pistaDeContenedor(n.rel + '/x');   // la propia unidad cuenta como contenedora de sus partes

    // SOFTWARE dentro: nunca se rompe.
    if (porTipo.has('software') && !(pista && pista.tipos.includes('ebook'))) {
      if ((porTipo.get('software') || 0) >= total * 0.5) {
        const m = grupo.find((a) => a.cat.tipo === 'software');
        resultado.push({ tipo: 'clasificar', ...base, motivo: 'software (unidad entera)', n: grupo.length, nombreDestino: nombreSeguro(nombre),
          cat: { ...m.cat, conclusion: nombre, datos: { titulo: nombre }, indicios: [`unidad entera: ${reparto}`, '✔ certeza: el software manda y no se rompe'] } });
      } else resultado.push(quedarse(base, 'sin-certeza', `contiene software y otras cosas (${reparto}): no se rompe; decides tú`));
      continue;
    }

    const unaClase = bytesDom >= total * 0.8 && dominante !== 'indefinido';
    if (!unaClase) {
      // ¿Clases distintas, cada una bien identificada? → contenedor para un SCOUT aparte. Si no, sin certeza.
      const ciertas = new Set(grupo.filter((a) => a.cat.tipo !== 'indefinido' && certeza({ ...a, cat: { ...a.cat } }).ok).map((a) => a.cat.tipo));
      if (ciertas.size >= 2) resultado.push(quedarse(base, 'contenedor', `contenedor variopinto (${reparto}): pásale SCOUT aparte → node scripts/scout.js "${n.abs}"`));
      else resultado.push(quedarse(base, 'sin-certeza', `mezcla sin clase clara (${reparto})`));
      continue;
    }

    // Una sola clase. Obras audiovisuales DISTINTAS (muchas películas) → contenedor; partes de UNA → la unidad.
    if (TIPOS_OBRA_AV.has(dominante)) {
      // ¿Obras distintas? Por el id de IMDb si dos o más lo traen; si no, por el título, admitiendo que uno sea el
      // principio del otro («New Detectives Season» y «The New Detectives: Case Studies…»: la misma serie).
      const ids = new Set(miembros.map((a) => a.cat.datos?.imdb).filter(Boolean));
      const claves = [...new Set(miembros.map((a) => claveLetras((a.cat.datos?.titulo || '').replace(/^(the|el|la|les?|los|las)\s+/i, ''))).filter(Boolean))];
      const mismaRaiz = claves.length > 1 && claves.every((k) => claves.some((o) => o !== k && (o.startsWith(k.slice(0, 10)) || k.startsWith(o.slice(0, 10)))));
      const titulos = { size: ids.size >= 2 ? ids.size : mismaRaiz ? 1 : claves.length };
      if (titulos.size > 1) {
        resultado.push(quedarse(base, 'contenedor', `${miembros.length} obras ${dominante} distintas (${titulos.size} títulos): pásale SCOUT aparte → node scripts/scout.js "${n.abs}"`));
        continue;
      }
    }
    // La unidad ENTERA como su clase, con la mejor clasificación de sus partes como base.
    const mejor = miembros.slice().sort((x, y) => (y.cat.confianza || 0) - (x.cat.confianza || 0))[0];
    const variosDocs = TIPOS_BIBLIOTECA.has(dominante) && miembros.length > 1;
    // La guía de UNA parte no se extiende a toda la unidad: «Encyclopedias» (93 partes) heredaba la colección que se
    // había deducido para uno de sus grupos de ficheros. Con varias partes, solo si TODAS traen la misma guía.
    const mismaGuia = miembros.every((a) => JSON.stringify(a.cat.guia || null) === JSON.stringify(mejor.cat.guia || null));
    const guia = dominante === 'audiolibro' && miembros.length > 1 ? { accion: 'coleccion-audiolibros' }
      : (!variosDocs || mismaGuia ? mejor.cat.guia : undefined);
    const via = TIPOS_BIBLIOTECA.has(dominante) ? (variosDocs ? 'preproceso' : mejor.cat.via) : null;
    const unida = {
      tipo: 'clasificar', ...base, motivo: `${dominante} (unidad entera: ${miembros.length} partes)`, n: grupo.length,
      nombreDestino: nombreSeguro(nombre), muestra: miembros.slice(0, 4).map((a) => a.rel),
      cat: { ...mejor.cat, via, guia, conclusion: variosDocs ? `${nombre} (${miembros.length} partes, colección de carpeta)` : nombre,
        datos: { ...(TIPOS_AV_IMDB.has(dominante) ? mejor.cat.datos : {}), titulo: TIPOS_AV_IMDB.has(dominante) ? mejor.cat.datos?.titulo || nombre : nombre },
        indicios: [`unidad entera, no se rompe: ${reparto}`, ...(mejor.cat.indicios || []).slice(0, 4)] },
    };
    // La certeza de la unidad: la de su mejor parte (o la de la serie / IMDb que traiga).
    const v = certeza(unida);
    if (!v.ok) { resultado.push(quedarse(base, 'sin-certeza', `${dominante}: ${v.por}`, unida.cat)); continue; }
    // La certeza puede cambiar la clase (película → documental «formato de televisión», → curso por su marca): se
    // aplica como en las sueltas. Faltaba aquí: 3 documentales de 30-59 min fueron a _CINE (9-dic).
    if (v.adoptar) {
      unida.cat.tipo = v.adoptar;
      unida.cat.via = TIPOS_BIBLIOTECA.has(v.adoptar) ? 'preproceso' : null;
      unida.cat.conclusion = `${unida.cat.conclusion} → ${v.adoptar} (${v.por})`;
      unida.motivo = `${v.adoptar} (unidad entera: ${miembros.length} partes)`;
    }
    unida.cat.indicios.push(`✔ certeza: ${v.por}`);
    resultado.push(unida);
  }
  return resultado;
}

/**
 * Decide qué hacer con cada parte del árbol. Devuelve la lista de ACCIONES:
 *   { tipo:'clasificar'|'dejar', abs, rel, ficheros?:string[], motivo, n, bytes, muestra?, señales?, cat? }
 * `cat` = la clasificación (tipo de categoría, bandeja, confianza, candidatos, indicios, datos, conclusión).
 * `ficheros` (opcional) = solo esos ficheros de la carpeta (los sueltos de una carpeta contenedora).
 */
export async function decidir(raizNodo, { docs = true, av = true, obraConocida = null, db = null, resolverIssn = null, vision = false, progreso = null } = {}) {
  const acciones = [];
  const clasificar = (a, cat) => acciones.push({ tipo: 'clasificar', ...a, cat });
  const dejar = (a) => acciones.push({ tipo: 'dejar', ...a });

  async function guiaAjena(n) {
    if (!n.tieneGuia || !n.rel) return false;
    const g = await leerGuia(n.abs);
    return !!g && g.perfil?.origen !== 'scout';
  }

  async function visitar(n) {
    if (n.ilegible) { dejar({ abs: n.abs, rel: n.rel, motivo: 'carpeta ilegible' }); return; }
    if (await guiaAjena(n)) { dejar({ abs: n.abs, rel: n.rel, motivo: 'ya tiene _guia.json propia', bytes: n.tot.bytes }); return; }
    // Copia de seguridad PERSONAL (Copy.com/Dropbox/OneDrive, «_COPY BACKUP»…): sus libros a la biblioteca, el
    // resto (papeles, fotos, viajes, programas, trabajo) entero a _PERSONALES. Antes que el envoltorio: «_COPY
    // BACKUP/Copy» se colapsaría a «Copy» y se perdería el nombre que la delata.
    if (!esRaiz(n) && esCopiaPersonal(n)) { await decidirCopiaPersonal(n); return; }
    // Envoltorio redundante («X.part1/X/…»): se decide sobre la de dentro, que es la unidad.
    const env = envoltorio(n);
    if (env === 'colapsar') { await visitar(n.hijos[0]); return; }
    if (env === 'unidad') n.esUnidad = true;

    // ── Incompletos: descargas a medias y comprimidos por volúmenes con partes de menos (usuario, 5-dic) ───────
    // Una carpeta hoja cuyo contenido principal es solo eso ES una descarga incompleta: entera a _INCOMPLETOS. Si no,
    // cada incompleto (con todas sus partes) va a su propia subcarpeta de _INCOMPLETOS y el resto se decide aparte.
    const incompletos = await incompletosDe(n);
    if (incompletos.length) {
      const enIncompletos = new Set(incompletos.flatMap((g) => g.ficheros));
      const principales = n.ficheros.filter((f) => /^(doc|audiolibro|video|audio|parte|comprimido(:.*)?)$/.test(f.clase) || enIncompletos.has(f.n));
      if (!esRaiz(n) && !n.hijos.length && principales.every((f) => enIncompletos.has(f.n))) {
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'descarga incompleta', n: enIncompletos.size, bytes: n.tot.bytes, muestra: [...enIncompletos].slice(0, 4) },
          clasificacion({ incompleto: 1 }, { indicios: incompletos.map((g) => `«${g.base}»: ${g.motivo}`), conclusion: `incompleto: ${incompletos[0].motivo}` }));
        return;
      }
      for (const g of incompletos) {
        const bytes = n.ficheros.filter((f) => g.ficheros.includes(f.n)).reduce((s, f) => s + f.b, 0);
        clasificar({ abs: n.abs, rel: n.rel, ficheros: g.ficheros, motivo: 'descarga incompleta', n: g.ficheros.length, bytes, muestra: g.ficheros.slice(0, 4) },
          clasificacion({ incompleto: 1 }, { indicios: [g.motivo], datos: { titulo: g.base }, conclusion: `incompleto: ${g.motivo}` }));
      }
      n.ficheros = n.ficheros.filter((f) => !enIncompletos.has(f.n));
    }
    const t = n.tot;
    const lib = libDe(t);

    // ── Sin documentos: audiovisual, software, o nada que hacer ────────────────────────────────────────────
    // Seminario grabado con sus materiales: entero, antes de que la mezcla documentos+vídeo lo reparta.
    if (av && esSeminarioGrabado(n)) {
      const titulo = n.nombre.replace(/\.part0*\d+$/i, '').replace(/[._]+/g, ' ').trim();
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'seminario grabado', n: t.video, bytes: t.bytes, muestra: muestraNombres(n, 6) },
        clasificacion({ 'curso-video': 0.85, tutorial: 0.1, documental: 0.05 }, {
          indicios: [`el nombre dice seminario/congreso`, `${t.video} vídeo(s) que pesan el ${Math.round((t.vbytes / t.bytes) * 100)} %`, `${lib} documento(s) de acompañamiento`],
          datos: { titulo }, conclusion: `${titulo} (seminario grabado, ${t.video} vídeos y ${lib} documentos)` }));
      return;
    }
    const discoConLibreto = av && lib > 0 && await esDiscoConLibreto(n);
    if (lib === 0 || (av && (dominaVideo(n) || dominaAudio(n) || discoConLibreto))) {
      // Un PROGRAMA con sus recursos (seco de M:, 6-dic: «Sygic 13.2.2», un navegador GPS con Res/voices/<idioma>
      // en .ogg) iba por la rama audiovisual porque traía audio, y se repartía voz a voz por _INDEFINIDOS: un
      // programa troceado no sirve. Con ejecutables, sin vídeo y una carpeta típica de programa dentro, va ENTERO.
      if (!esRaiz(n) && t.software && !t.video && tieneEstructuraDePrograma(n)) { await decidirSoftware(n); return; }
      if (av && (t.video || t.audio)) await decidirAudiovisual(n);
      else if (t.software) await decidirSoftware(n);
      else if (docs && t.imagen >= MIN_LAMINAS) await decidirLaminas(n);
      return;
    }
    if (!docs) { for (const h of n.hijos) await visitar(h); return; }

    // ── Con documentos ──────────────────────────────────────────────────────────────────────────────────────
    if (!esRaiz(n) && await esCarpetaCdDePrograma(n.abs)) {
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'CD de programa', n: t.ficheros, bytes: t.bytes },
        clasificacion({ software: 1 }, { indicios: ['AUTORUN.INF y pocos documentos'], conclusion: 'CD de programa' }));
      return;
    }
    const programa = !esRaiz(n) && programaConDocumentacion(n);
    if (programa) {
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'programa con su documentación', n: t.ficheros, bytes: t.bytes, muestra: muestraNombres(n, 6) },
        clasificacion({ software: 1 }, { indicios: [programa], conclusion: 'programa (sus documentos son su ayuda)' }));
      return;
    }
    if (!esRaiz(n) && pareceePersonal(n)) {
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'documentos personales', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 6) },
        clasificacion({ personal: 1 }, { indicios: ['nombres de documentos personales/administrativos'], conclusion: 'documentos personales' }));
      return;
    }
    // DE INTERÉS DUDOSO: una colección de libros en formatos de poco provecho (.doc/.rtf/.txt…). Entera, sin mirar
    // el tamaño, a _INTERES DUDOSO: ni al Inbox ni al PreProceso (usuario, 5-dic: «DVD1_A_Angus77»). Un libro POR
    // CAPÍTULOS en Word no lo es (el preproceso lo convierte y cose).
    const dudoso = !esRaiz(n) ? deInteresDudoso(n) : null;
    if (dudoso && await pareceLibroPorCapitulos(n.abs, '', 0).catch(() => null) !== '.') {
      const indicios = [`${dudoso.pobres} de ${dudoso.total} documentos en formatos de poco provecho (${dudoso.formatos.join(', ')})`];
      if (dudoso.sinExpandir) indicios.push(`quedan ${dudoso.sinExpandir} comprimido(s) sin expandir: pasa antes «scout --expandir»`);
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'documentos de interés dudoso', n: dudoso.total, bytes: t.bytes, muestra: muestraNombres(n, 6) },
        clasificacion({ dudoso: 0.9, ebook: 0.1 }, { indicios, datos: dudoso, conclusion: `${dudoso.total} documentos, casi todos ${dudoso.formatos[0]}` }));
      return;
    }
    const subs = subUtiles(n);
    const docum = pesosDocumentales(n);
    if (!esRaiz(n) && await esLibroHtml(n.abs)) {
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'libro en HTML', n: lib, bytes: t.bytes, muestra: muestraNombres(n) },
        clasificacion({ ebook: 1 }, { indicios: ['página de entrada + ≥10 páginas'], conclusion: 'libro en HTML', via: 'preproceso' }));
      return;
    }
    const articulos = obraEnArticulos(n);
    if (articulos) {
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'obra de consulta en artículos', n: articulos.total, bytes: t.bytes, muestra: muestraNombres(n, 6) },
        clasificacion({ ebook: 0.9, revista: 0.1 }, {
          indicios: [`${articulos.codigos} de ${articulos.total} documentos con nombre de código (artículos de una misma obra)`],
          conclusion: `una obra en ${articulos.total} artículos: entera, no libro a libro`, via: 'preproceso' }));
      return;
    }
    if (!esRaiz(n) && !subs.length) {
      // Carpeta sin subcarpetas: ¿un libro, una obra en tomos, o algo más complejo?
      const soloComprimidos = n.ficheros.every((f) => !/^(doc|audiolibro)$/.test(f.clase));
      const { compleja } = await evaluarComplejidad(n.abs);
      if (!compleja && !soloComprimidos) {
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'un documento', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 4) },
          clasificacion(docum.pesos, { indicios: ['un solo documento (en uno o varios formatos)', ...docum.indicios], conclusion: 'un documento', via: 'inbox' }));
        return;
      }
      const nombresDocs = docsPropios(n).map((f) => f.n);
      // UN LIBRO EN VARIOS FORMATOS («Think Smart… - Richard Restak.azw3/.epub/.lrf/.mobi» + cover.jpg): mismo nombre,
      // distinta extensión. Era «colección «Richard Restak», 3 libro(s)» por la coletilla común (lote 780-1070 de
      // M:, 7-dic: cinco carpetas «(A&C5)», «(RC5)», «(PS5)», «(SH5)»…). Es UN documento.
      // TODOS los documentos (sin comprimidos entre ellos: «X-Sub.rar» de una serie de vídeos no es un formato del
      // libro) con el mismo nombre, al menos dos, y sin vídeo en la unidad («The private life of a masterpiece»: 50
      // vídeos, sus .rar de subtítulos y un PDF despistado salía «un documento», re-pasada de M:, 8-dic).
      const raices = new Set(nombresDocs.map((x) => x.replace(/\.[^.]+$/, '').trim().toLowerCase()));
      if (nombresDocs.length >= 2 && raices.size === 1 && !soloComprimidos && !t.video
        && nombresDocs.every((x) => !/\.(zip|rar|7z|r\d\d|\d{3})$/i.test(x))) {
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'un documento', n: 1, bytes: t.bytes, muestra: muestraNombres(n, 4) },
          clasificacion(docum.pesos, { indicios: [`un solo libro en ${nombresDocs.length} formatos`, ...docum.indicios], conclusion: 'un documento', via: 'inbox' }));
        return;
      }
      // ANUALIDAD DE REVISTA DENTRO DE UN COMPRIMIDO (usuario, 5-dic: «d1fe0siga4h/d1fe0siga4h.zip» → carpetas de nombre
      // críptico → «1401.pdf … 1412.pdf», Scientific American 2014). Nada en los nombres dice qué revista es: se lee la
      // PORTADA de un número (sacado a un temporal, sin descomprimir el resto) y se busca la cabecera ya catalogada.
      // Al ejecutar se EXPANDE limpio en _REVISTAS/Inbox/<Cabecera AAAA>/ («Cabecera 2014-01.pdf»…) con su guía, y el
      // comprimido original (con lo que lo acompañaba) se guarda en SCOUT/_COMPRIMIDOS_EXPANDIDOS: nada se pierde.
      const comprimidos = docsPropios(n).filter((f) => f.comp?.docs?.length);
      if (comprimidos.length === 1 && nombresDocs.length === 1) {
        const tirada = await revistaEnComprimido(n, comprimidos[0]);
        if (tirada) {
          clasificar({ abs: n.abs, rel: n.rel, motivo: 'anualidad de revista en un comprimido', n: tirada.numeros.length, bytes: t.bytes,
            muestra: tirada.numeros.slice(0, 4).map((x) => x.entrada), nombreDestino: tirada.carpeta,
            expandir: { archivo: comprimidos[0].n, renombrar: Object.fromEntries(tirada.numeros.map((x) => [x.entrada, x.nuevo])) } },
          { ...clasificacion({ revista: 0.93, ebook: 0.07 }, { indicios: tirada.indicios,
            datos: { cabecera: tirada.cabecera, issn: tirada.issn, periodo: tirada.periodo, numeros: tirada.numeros.length },
            conclusion: `${tirada.carpeta}: ${tirada.numeros.length} número(s) dentro de «${comprimidos[0].n}» (se expande limpio)`, via: 'inbox' }),
            guia: { perfil: { tipo_probable: 'revista', cabecera: tirada.cabecera, ...(tirada.issn ? { issn: tirada.issn } : {}), periodo: tirada.periodo, numeracion: 'fecha', sin_coleccion: true } } });
          return;
        }
      }
      // ANUALIDAD DE UNA REVISTA («Circuit Cellar. 2011. Magazine/246.pdf…»): la cabecera y su ISSN se reconocen UNA
      // vez y van a la guía; cada número entra después sin identificarse por separado (usuario, 5-dic).
      const tirada = await identificarTirada(n.nombre, nombresDocs, { resolverIssn });
      if (tirada) {
        const indicios = [`cabecera «${tirada.cabecera}» en el nombre de la carpeta`];
        if (tirada.periodo) indicios.push(`año(s) ${tirada.periodo.desde}${tirada.periodo.hasta !== tirada.periodo.desde ? `–${tirada.periodo.hasta}` : ''}`);
        if (tirada.numeros) indicios.push(`ficheros = ${tirada.numeracion === 'mes' ? 'meses' : 'números de la revista'}`);
        indicios.push(tirada.issn ? `ISSN ${tirada.issn} (${tirada.fuente_issn})` : 'ISSN sin resolver (lo buscará la inspección)');
        const conclusion = `${tirada.cabecera}${tirada.periodo ? ` ${tirada.periodo.desde}` : ''}: ${nombresDocs.length} número(s)`;
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'anualidad de revista', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 6) },
          { ...clasificacion({ revista: 0.92, ebook: 0.08 }, { indicios, datos: { cabecera: tirada.cabecera, issn: tirada.issn, periodo: tirada.periodo, numeracion: tirada.numeracion }, conclusion, via: 'inbox' }),
            guia: { perfil: perfilDeTirada(tirada) } });
        return;
      }
      // LIBRO POR CAPÍTULOS («Classic Experiments/CE05_1.pdf, CE11_1.pdf…» + a veces el libro entero): trabajo típico
      // del PreProceso de la biblioteca (coser, o quedarse el entero y guardar los capítulos), entero a esa bandeja.
      // Además de los nombres de capítulo que ve libro-desglosado, los CÓDIGOS de capítulo de un editor: «CE05_1»,
      // «ch3», «V1CH07» (letras + número, la mayoría de los ficheros).
      const codigos = nombresDocs.filter((f) => /^[a-z]{1,5}[\s_-]?\d{1,3}([\s_.-]\d{1,2})?$/i.test(f.replace(/\.[^.]+$/, '')));
      const porCodigos = codigos.length >= 3 && codigos.length >= nombresDocs.length * 0.7;
      if (porCodigos || await pareceLibroPorCapitulos(n.abs, '', 0) === '.') {
        // ¿Está el libro ENTERO? Nunca por el nombre (usuario, 5-dic: «Classic Experiments.pdf» se llama como la
        // carpeta y son 2 páginas de índice): lo dicen los mismos detectores que usa la ingesta — por tamaño frente a
        // las partes (detectarLibroDesglosado) o, si no lo hay, las partes a coser con su índice reconocido por el texto.
        const desglosado = await detectarLibroDesglosado(n.abs).catch(() => null);
        const puro = desglosado ? null : await detectarDesglosePuro(n.abs).catch(() => null);
        const detalle = desglosado ? `con el libro entero «${desglosado.principal}»`
          : puro ? `a coser${puro.indices?.length ? `, con su índice «${puro.indices[0]}»` : ''}`
            : 'sin el libro entero; el preproceso decide si se pueden coser';
        const conclusion = `libro por capítulos (${nombresDocs.length} ficheros, ${detalle})`;
        const indicios = ['nombres de capítulo / partes de un libro'];
        if (desglosado) indicios.push(`«${desglosado.principal}» pesa ${desglosado.dominio}× la mayor de las partes`);
        if (puro?.indices?.length) indicios.push(`«${puro.indices[0]}» es el ÍNDICE (lo dice su primera página), no el libro entero`);
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'libro por capítulos', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 6) },
          clasificacion({ ebook: 0.95, revista: 0.05 }, { indicios, conclusion, via: 'preproceso' }));
        return;
      }
      // OBRA EN TOMOS: numerados («Vol. 1», «Tomo 2»…) o con un título común y cada uno lo suyo («20th Century Art,
      // 1900-10 New Ways of Seeing», «…, 1910-20 The Birth of Abstract Art»). Se coteja con la biblioteca: si la obra
      // ya está, el informe dice qué tomos COMPLETA esta carpeta (usuario, 5-dic).
      const numerada = await sonTomosDeObra(n.abs);
      const comun = tituloComunDeTomos(nombresDocs);
      if (numerada || comun) {
        const titulo = comun?.titulo || n.nombre;
        const partes = comun?.partes || nombresDocs.map((f) => ({ fichero: f.replace(/\.[^.]+$/, ''), resto: f.replace(/\.[^.]+$/, '') }));
        const cotejo = await cotejarObraEnBiblioteca(db, titulo, partes);
        const indicios = [numerada ? `${t.doc} volúmenes numerados` : `${partes.length} documentos con el título común «${titulo}»`, ...docum.indicios];
        if (cotejo) indicios.push(`la obra ya está en la biblioteca («${cotejo.titulo}», ${cotejo.tomos_catalogados} tomo(s)): esta carpeta trae ${cotejo.completan.length} que la COMPLETAN y ${cotejo.ya_estan.length} que ya están`);
        const conclusion = `obra «${titulo}» en ${partes.length} volúmenes${!cotejo ? ''
          : cotejo.completan.length ? ` (COMPLETA la ya catalogada: ${cotejo.completan.length} tomo(s) que faltaban)`
            : ' (ya catalogada entera: probable duplicado)'}`;
        clasificar({ abs: n.abs, rel: n.rel, motivo: `obra en ${partes.length} volúmenes`, n: lib, bytes: t.bytes, muestra: muestraNombres(n, 6) },
          { ...clasificacion({ ...docum.pesos, ebook: docum.pesos.ebook + 2 }, { indicios, datos: { obra: titulo, en_biblioteca: cotejo || undefined }, conclusion, via: 'inbox' }),
            guia: { accion: 'obra', perfil: { obra: cotejo?.titulo || titulo } } });
        return;
      }
      // COLECCIÓN DE LIBROS («Collection osez/Osez - Le Bondage.pdf…»): al Inbox marcada como colección. Si ya existe
      // en la biblioteca, con su nombre canónico y diciendo qué libros son NUEVOS para ella; si no, la ingesta la crea
      // (usuario, 5-dic).
      // El nombre de la carpeta o un prefijo común; si no, la serie como coletilla común de casi todos los ficheros
      // («Back to basics.Woodworking/… Straight Talk for Today's Woodworker.PDF» ×6).
      let col = coleccionDeCarpeta(n.nombre, nombresDocs);
      if (!col) {
        const [g] = coleccionesEntreSueltos(nombresDocs);
        if (g && g.miembros.length >= nombresDocs.length * 0.8) col = { nombre: g.nombre, por: `serie al ${g.por} del nombre de ${g.miembros.length} fichero(s)` };
      }
      if (col) {
        const cotejo = await cotejarColeccionEnBiblioteca(db, col.nombre, nombresDocs);
        const nombreCol = cotejo?.nombre || col.nombre;
        const indicios = [`colección «${nombreCol}» (${col.por})`, ...docum.indicios];
        if (cotejo) indicios.push(`ya está en la biblioteca con ${cotejo.miembros} libro(s): esta carpeta trae ${cotejo.nuevos.length} NUEVO(S) y ${cotejo.ya_estan.length} que ya están`);
        else indicios.push('colección nueva: la creará la ingesta');
        const conclusion = `colección «${nombreCol}», ${nombresDocs.length} libro(s)${!cotejo ? ' (nueva)'
          : cotejo.nuevos.length ? ` (completa la ya catalogada con ${cotejo.nuevos.length})` : ' (ya catalogados todos: probables duplicados)'}`;
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'colección de libros', n: lib, bytes: t.bytes, muestra: muestraNombres(n, 6) },
          { ...clasificacion({ ...docum.pesos, ebook: docum.pesos.ebook + 2 }, { indicios, datos: { coleccion: nombreCol, en_biblioteca: cotejo ? { ...cotejo, ya_estan: cotejo.ya_estan.slice(0, 50), nuevos: cotejo.nuevos.slice(0, 50) } : undefined }, conclusion, via: 'inbox' }),
            guia: { perfil: { coleccion: nombreCol } } });
        return;
      }
      // Solo audio + algún documento de acompañamiento: ¿un audiolibro?
      if (t.audio && t.doc <= 1 && !t.video) {
        const ma = await musicaOAudiolibro(n.abs, { rutaRel: n.rel, obraConocida });
        if (ma.tipo === 'audiolibro') {
          const cat = clasificacion(ma.probabilidades, { indicios: ma.señales, datos: datosDeAudio(ma), conclusion: 'audiolibro', via: 'inbox' });
          clasificar({ abs: n.abs, rel: n.rel, motivo: 'audiolibro', n: ma.pistas, bytes: t.bytes },
            cat.tipo === 'audiolibro' ? { ...cat, guia: { accion: 'audiolibro' } } : cat);
          return;
        }
      }
    }
    // Carpeta compleja pero manejable: entera a la bandeja PreProceso (con su estructura). Un CONTENEDOR puro (sin
    // documentos propios, solo subcarpetas) no se manda entero salvo que sus subcarpetas sean partes de una misma
    // cosa (tomos, números, una serie con prefijo común): «Libros/» con tres libros sin relación se reparte libro a
    // libro, para que cada uno vaya a la bandeja Inbox si es simple; «Astérix/» con sus álbumes va junta.
    // NO FRAGMENTAR (usuario, 5-dic): una carpeta suele ser una unidad — los años de una revista, una colección, un libro
    // de programación con su código — y viaja ENTERA a la bandeja PreProceso, con su estructura, donde la inspección
    // decide. Solo se reparte: la raíz, un CAJÓN genérico («Libros», «Descargas», «Varios»…), una carpeta que mezcla
    // documentos con cine/música en ramas distintas, o una que supera el tamaño de una unidad.
    // CARPETA DE MATERIA («Differential Equations Books», «Biología»): «ahí te mando una caja de libros de X,
    // revísalos bien» (usuario, 5-dic). No es una colección: cada libro se cataloga por separado, con la materia como
    // pista ORIENTATIVA (perfil.materia_cdu: rellena una CDU vacía o la precisa en su rama; la biografía de Newton que
    // venga entre ellos conserva la suya) y el aviso de afinar cada uno dentro de la materia.
    if (!esRaiz(n) && lib <= MAX_DOCS_UNIDAD && t.bytes <= MAX_BYTES_UNIDAD && docum.pesos.ebook >= docum.pesos.revista + docum.pesos.comic) {
      const materia = await materiaDeCarpeta(db, n.nombre);
      if (materia) {
        const conclusion = `caja de ${lib} libro(s) de «${materia.titulo.split(/\.\s/)[0]}» (CDU ${materia.cdu}, orientativa)`;
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'libros de una materia', n: lib, bytes: t.bytes, muestra: muestraNombres(n) },
          { ...clasificacion(docum.pesos, { indicios: [`el nombre de la carpeta es la materia CDU ${materia.cdu} (UDC Summary)`, ...docum.indicios],
            datos: { materia: materia.titulo, materia_cdu: materia.cdu }, conclusion, via: 'inbox' }),
            guia: { perfil: { materia_cdu: materia.cdu, sin_coleccion: true } } });
        return;
      }
    }
    const unaSerie = hijosSonPartes(n) || hijosNumerados(n) || prefijoComun(subs.map((h) => h.nombre)).length >= 5;
    const repartir = esRaiz(n) || RE_CAJON.test(n.nombre.trim()) || (mezclaMedios(n) && !conMaterial(n));
    if (!esRaiz(n) && lib <= MAX_DOCS_UNIDAD && t.bytes <= MAX_BYTES_UNIDAD && (unaSerie || !repartir)) {
      const motivo = conMaterial(n) ? `libro con material (${subs.length} subcarpeta(s): código, ejemplos…)`
        : subs.length ? `${lib} documento(s) en ${subs.length + 1} carpeta(s)` : `${lib} documento(s)`;

      // Un LOTE de descarga («… Collection Part 1») no es una colección: la guía lo dice, para que la ingesta no
      // convierta la carpeta en colección por tener muchos libros.
      const lote = esLoteDeDescarga(n.nombre);
      const cat = clasificacion(docum.pesos, {
        indicios: lote ? ['lote de descarga (no es una colección editorial)', ...docum.indicios] : docum.indicios,
        conclusion: motivo, via: 'preproceso' });
      clasificar({ abs: n.abs, rel: n.rel, motivo, n: lib, bytes: t.bytes, muestra: muestraNombres(n) },
        lote ? { ...cat, guia: { perfil: { sin_coleccion: true } } } : cat);
      return;
    }
    // Demasiado grande (o la raíz): cada documento suelto, con sus acompañantes del mismo nombre (la portada «X.jpg»
    // de «X.pdf», su «X.opf»…), es una unidad; y se baja a cada subcarpeta.
    // Antes, las COLECCIONES entre los sueltos (la serie como coletilla común: «… Straight Talk for Today's
    // Woodworker.PDF» ×6): una unidad por colección, con la guía perfil.coleccion y el cotejo con la biblioteca.
    let sueltos = docsPropios(n);
    for (const col of coleccionesEntreSueltos(sueltos.map((f) => f.n))) {
      const miembros = new Set(col.miembros);
      const grupos = gruposDeSueltos(n, sueltos.filter((f) => miembros.has(f.n)));
      const ficheros = grupos.flat();
      sueltos = sueltos.filter((f) => !miembros.has(f.n));
      const nodoCol = { ...n, ficheros: n.ficheros.filter((f) => ficheros.includes(f.n)), hijos: [] };
      const dc = pesosDocumentales(nodoCol);
      const cotejo = await cotejarColeccionEnBiblioteca(db, col.nombre, col.miembros);
      const nombreCol = cotejo?.nombre || col.nombre;
      const indicios = [`${col.miembros.length} documentos sueltos con la serie «${nombreCol}» al ${col.por} del nombre`, ...dc.indicios];
      indicios.push(cotejo ? `ya está en la biblioteca con ${cotejo.miembros} libro(s): trae ${cotejo.nuevos.length} NUEVO(S) y ${cotejo.ya_estan.length} que ya están`
        : 'colección nueva: la creará la ingesta');
      clasificar({ abs: n.abs, rel: n.rel, ficheros, motivo: 'colección de libros (sueltos)', n: col.miembros.length,
        bytes: nodoCol.ficheros.reduce((s, f) => s + f.b, 0), muestra: col.miembros.slice(0, 6), nombreDestino: nombreCol },
      { ...clasificacion({ ...dc.pesos, ebook: dc.pesos.ebook + 2 }, { indicios,
        datos: { coleccion: nombreCol, en_biblioteca: cotejo ? { ...cotejo, ya_estan: cotejo.ya_estan.slice(0, 50), nuevos: cotejo.nuevos.slice(0, 50) } : undefined },
        conclusion: `colección «${nombreCol}», ${col.miembros.length} libro(s)${cotejo ? '' : ' (nueva)'}`, via: 'inbox' }),
      guia: { perfil: { coleccion: nombreCol } } });
    }
    for (const grupo of gruposDeSueltos(n, sueltos)) {
      const nodoGrupo = { ...n, rel: n.rel, ficheros: n.ficheros.filter((f) => grupo.includes(f.n)), hijos: [] };
      const dg = pesosDocumentales(nodoGrupo);
      const bytes = nodoGrupo.ficheros.reduce((s, f) => s + f.b, 0);
      clasificar({ abs: n.abs, rel: n.rel, ficheros: grupo, motivo: 'documento suelto', n: 1, bytes, muestra: grupo },
        clasificacion(dg.pesos, { indicios: ['documento suelto', ...dg.indicios], conclusion: 'documento suelto', via: 'inbox' }));
    }
    // Documentos PERSONALES sueltos (una «factura 2023.pdf» entre libros): a _PERSONALES, uno a uno.
    for (const f of n.ficheros.filter((f) => f.b > 0 && esNombrePersonal(f.n) && /^(doc|comprimido:doc)$/.test(f.clase))) {
      clasificar({ abs: n.abs, rel: n.rel, ficheros: [f.n], motivo: 'documento personal suelto', n: 1, bytes: f.b },
        clasificacion({ personal: 1 }, { indicios: ['nombre de documento personal'], conclusion: 'documento personal' }));
    }
    if (n.ficheros.some((f) => /^(software|comprimido:software)$/.test(f.clase))) await decidirSoftware(n, { soloFicheros: true });
    if (esRaiz(n)) await videosSueltos(n, n.ficheros.filter((f) => f.clase === 'video' || f.clase === 'comprimido:video'));
    await audiosSueltosDeLaRaiz(n);
    for (const h of n.hijos) await visitar(h);
  }

  /**
   * VÍDEOS SUELTOS de una carpeta contenedora o de la raíz: cada obra es una unidad, salvo los capítulos de una serie
   * o las partes de una obra, que viajan juntos. Compartido por la rama de vídeo y por la de documentos (una raíz
   * con documentos Y vídeos sueltos no miraba los vídeos: 38 de M:\ desaparecían del seco, 7-dic).
   */
  async function videosSueltos(n, videos) {
    const esVideoF = (f) => f.clase === 'video' || f.clase === 'comprimido:video';
    const { grupos, solos } = agruparVideosSueltos(videos.filter((v) => !esMuestra(v.n)));
    for (const g of grupos) {
      const nombres = g.miembros.map((v) => v.n);
      // Acompañantes (subtítulos .srt, .nfo…) que empiezan como alguno de los vídeos del grupo.
      const bases = g.miembros.map((v) => path.parse(v.n).name.toLowerCase());
      const acomp = n.ficheros.filter((f) => !nombres.includes(f.n) && !esVideoF(f)
        && bases.some((b) => path.parse(f.n).name.toLowerCase().startsWith(b))).map((f) => f.n);
      const p = parsearNombreAudiovisual(g.miembros[0].n.replace(RE_PRIMERA_PARTIDA, ''));
      // «Capitalism A Love Story DOCU»: la etiqueta de género del ripeo no es parte del título.
      const titulo = (parsearNombreAudiovisual(g.titulo).titulo || p.titulo || g.titulo).replace(/\s+(docu|documental|documentary|doc)$/i, '').trim();
      const pistas = pistasDeClase(`${n.rel} ${nombres.join(' ')}`);
      const tipo = g.partes ? (pistas.includes('documental') ? 'documental' : 'pelicula') : 'serie';
      const pesos = g.partes ? pesosVideo({ tipo, calidad: p.calidad }) : { serie: 0.9, documental: 0.1 };
      const rango = `${g.numeros[0]}–${g.numeros[g.numeros.length - 1]}`;
      const indicios = [g.partes ? `${nombres.length} partes de una misma obra (${rango})` : `${nombres.length} capítulos numerados (${rango}) con el mismo nombre`,
        ...pistas.map((x) => `pista «${x}» en el nombre`)];
      const datosNombre = { titulo, anio: p.anio, calidad: p.calidad, idiomas: p.idiomas, [g.partes ? 'partes' : 'capitulos']: g.numeros,
        nombre_crudo: g.titulo };
      const im = contrastarConImdb(tipo, pesos, datosNombre, indicios);
      clasificar({ abs: n.abs, rel: n.rel, ficheros: [...nombres, ...acomp], motivo: g.partes ? 'obra en partes (sueltas)' : 'capítulos sueltos de una serie',
        n: nombres.length, bytes: g.miembros.reduce((s, v) => s + (v.b || 0), 0), muestra: nombres.slice(0, 4),
        nombreDestino: g.partes ? undefined : nombreSeguro(im.datos.titulo) },
      clasificacion(im.pesos, { indicios: im.indicios, datos: im.datos, conclusion: g.partes ? tituloConAnio(im.datos) : `${im.datos.titulo} (${nombres.length} capítulos)` }));
    }
    for (const v of solos) {
      const nombreVideo = v.n.replace(RE_PRIMERA_PARTIDA, '');
      const p = parsearNombreAudiovisual(nombreVideo);
      const pistas = pistasDeClase(`${n.rel} ${nombreVideo}`);
      const tipo = pistas.includes('serie') && p.episodio != null ? 'serie'
        : pistas.includes('documental') ? 'documental' : pistas.includes('tutorial') ? 'tutorial' : 'pelicula';
      const base = path.parse(v.n).name.toLowerCase();
      const acomp = n.ficheros.filter((f) => f.n !== v.n && path.parse(f.n).name.toLowerCase().startsWith(base)).map((f) => f.n);
      const datosNombre = { titulo: p.titulo || v.n, anio: p.anio, tres_d: p.tres_d || undefined, calidad: p.calidad, idiomas: p.idiomas,
        tras_anio: p.tras_anio || undefined, obra_unica: tipo === 'pelicula' || tipo === 'documental' || undefined,
        parte: p.parte, partes: p.partes, cadena: p.cadena, partes_titulo: p.partes_titulo, nombre_crudo: nombreVideo };
      const im = contrastarConImdb(tipo, pesosVideo({ tipo, calidad: p.calidad, confianza: pistas.length ? 'media' : 'baja' }), datosNombre,
        pistas.length ? pistas.map((x) => `pista «${x}» en el nombre`) : ['sin pistas en el nombre']);
      clasificar({ abs: n.abs, rel: n.rel, ficheros: [v.n, ...acomp], motivo: 'vídeo suelto', n: 1, bytes: v.b },
        clasificacion(im.pesos, { indicios: im.indicios, datos: im.datos, conclusion: tituloConAnio(im.datos) }));
    }
  }

  /**
   * LÁMINAS: una carpeta sin documentos pero con páginas escaneadas (usuario, 5-dic: «Death_Note_vol06[wtf]/
   * Death_Note_c44[W,tF]/Death_Note_ch44_01.png…»). Es UN tomo aunque venga partido en capítulos: entera a la
   * bandeja PreProceso. Si es un CÓMIC (manga, capítulos «c44»/«ch44», grupo de scan entre corchetes, la ruta lo
   * dice) lleva la guía `empaquetar` → el preproceso lo convierte en un .cbz (con origen 'scout' no intenta antes el
   * PDF, que es para escaneos de libros). Un escaneo de libro va sin guía: el preproceso hace su PDF.
   * Una carpeta cuyas subcarpetas son TOMOS (vol01, vol02…) con láminas cada uno: un cbz por tomo (alcance 'subcarpetas').
   */
  async function decidirLaminas(n) {
    if (esRaiz(n)) { for (const h of n.hijos) await visitar(h); return; }
    const muestra = [];
    const recoger = (x) => { for (const f of x.ficheros) if (f.clase === 'imagen' && muestra.length < 40) muestra.push(f.n); for (const h of x.hijos) recoger(h); };
    recoger(n);
    const texto = `${n.rel} ${muestra.join(' ')}`.replace(/_5B/gi, '[').replace(/_5D/gi, ']');
    const indicios = [`${n.tot.imagen} imagen(es) sin documentos`];
    let comic = 0;
    if (RE_LAMINA_COMIC.test(texto)) { comic += 2; indicios.push('manga/cómic o capítulos «c44»/«ch44» en los nombres'); }
    if (/\[[^\]]{2,30}\]/.test(texto)) { comic += 1; indicios.push('grupo de scan entre corchetes'); }
    if (pesosDocumentales(n).indicios.includes('la carpeta dice cómics')) comic += 2;
    const subsConLaminas = subUtiles(n).filter((h) => h.tot.imagen >= MIN_LAMINAS);
    // Un tomo partido en CAPÍTULOS numerados por subcarpeta («Death_Note_-_001hq», «…_002lq»…): así se reparte un
    // manga escaneado; un libro escaneado viene en una sola carpeta de páginas.
    const capitulosEnSubs = subUtiles(n).filter((h) => /\d{1,4}\D{0,6}$/.test(h.nombre.replace(/\[[^\]]*\]/g, '').trim()));
    if (capitulosEnSubs.length >= 3 && capitulosEnSubs.length >= subUtiles(n).length * 0.8) {
      comic += 1;
      indicios.push(`${capitulosEnSubs.length} capítulos en subcarpetas numeradas`);
    }
    const porTomos = subsConLaminas.length >= 2 && subsConLaminas.every((h) => RE_TOMO_CARPETA.test(h.nombre));
    const pesos = comic >= 2 ? { comic: 0.88, ebook: 0.12 } : comic ? { comic: 0.6, ebook: 0.4 } : { ebook: 0.7, comic: 0.3 };
    const cat = clasificacion(pesos, {
      indicios,
      datos: { paginas: n.tot.imagen, tomos: porTomos ? subsConLaminas.length : undefined },
      conclusion: `${pesos.comic > pesos.ebook ? 'cómic' : 'libro'} escaneado (${n.tot.imagen} páginas${porTomos ? `, ${subsConLaminas.length} tomos` : ''}) → ${pesos.comic > pesos.ebook ? 'cbz' : 'PDF'} en el preproceso`,
      via: 'preproceso',
    });
    if (cat.tipo === 'comic') cat.guia = { accion: 'empaquetar', alcance: porTomos ? 'subcarpetas' : 'todo', perfil: { tipo_probable: 'comic', naturaleza: 'comic' } };
    clasificar({ abs: n.abs, rel: n.rel, motivo: 'láminas escaneadas', n: n.tot.imagen, bytes: n.tot.bytes, muestra: muestra.slice(0, 4) }, cat);
  }

  /**
   * ¿El comprimido `f` de la carpeta `n` es una anualidad de revista? Sus documentos se llaman AAMM («1401.pdf»):
   * se lee la portada del primero y se reconoce la cabecera catalogada. Devuelve el plan de expansión o null.
   */
  async function revistaEnComprimido(n, f) {
    const fechas = numerosAAMM(f.comp.docs.map((e) => path.posix.basename(e.replace(/\\/g, '/'))));
    if (!fechas || !db) return null;
    const entradas = new Map(f.comp.docs.map((e) => [path.posix.basename(e.replace(/\\/g, '/')), e]));
    const texto = await textoDeEntrada(path.join(n.abs, f.n), entradas.get(fechas[0].nombre)).catch(() => '');
    const cab = await cabeceraEnTexto(db, texto);
    if (!cab) return null;
    const anios = [...new Set(fechas.map((x) => x.anio))];
    const periodo = { desde: Math.min(...anios), hasta: Math.max(...anios) };
    const nombreLimpio = cab.cabecera.replace(/\s+(magazine|revista)$/i, '').trim();
    const carpeta = `${nombreLimpio} ${periodo.desde}${periodo.hasta !== periodo.desde ? `-${periodo.hasta}` : ''}`;
    const numeros = fechas.map((x) => ({
      entrada: entradas.get(x.nombre),
      nuevo: `${nombreLimpio} ${x.anio}-${String(x.mes).padStart(2, '0')}${path.extname(x.nombre).toLowerCase()}`,
    }));
    const indicios = [`${fechas.length} documento(s) AAMM dentro del comprimido (${fechas[0].nombre} = ${fechas[0].mes}/${fechas[0].anio})`,
      `cabecera «${cab.cabecera}» por el ${cab.por} de «${fechas[0].nombre}»`];
    if (cab.issn) indicios.push(`ISSN ${cab.issn} (cabecera catalogada)`);
    return { cabecera: cab.cabecera, issn: cab.issn, periodo, carpeta, numeros, indicios };
  }

  /** Software: una carpeta de instaladores/imágenes de disco (entera), o los instaladores sueltos de una carpeta. */
  /**
   * COPIA DE SEGURIDAD PERSONAL (usuario, 6-dic, «M:\_COPY BACKUP\Copy»: facturas, el DNI escaneado, manuales
   * de la cámara, fotos de viajes, el trabajo de INDESAN, programas… y una carpeta «Libros»): «separa los libros
   * reales y lo demás a _PERSONALES».
   *   · Subcarpeta de LIBROS (Libros/Books/eBooks/Biblioteca/Revistas/Comics…) → se decide como siempre.
   *   · Otra copia anidada (o el único hijo de un envoltorio) → misma regla, un nivel más abajo.
   *   · Cualquier otra subcarpeta → ENTERA a _PERSONALES (sin trocear: es la carpeta de alguien).
   *   · Ficheros sueltos: a la biblioteca solo si son una PUBLICACIÓN reconocida — ISBN en el nombre, número de
   *     revista por su nombre («Machinery - December 2015.pdf», «Entrepreneur Spain 2016-02.pdf») u obra del
   *     Fichero por autor y título —; los demás, a _PERSONALES uno a uno.
   */
  async function decidirCopiaPersonal(n) {
    const hijosUtiles = n.hijos.filter((h) => h.tot.ficheros > 0 && !RE_MARCA_SINCRONIZACION.test(h.nombre));
    const propios = n.ficheros.filter((f) => f.b > 0 && !RE_FICHERO_DE_SISTEMA.test(f.n));
    for (const h of hijosUtiles) {
      if (RE_CARPETA_DE_LIBROS.test(h.nombre)) { await visitar(h); continue; }
      if (esCopiaPersonal(h) || (!propios.length && hijosUtiles.length === 1)) { await decidirCopiaPersonal(h); continue; }
      clasificar({ abs: h.abs, rel: h.rel, motivo: 'copia personal', n: h.tot.ficheros, bytes: h.tot.bytes, muestra: muestraNombres(h, 6) },
        clasificacion({ personal: 1 }, { indicios: [`dentro de la copia de seguridad personal «${n.rel}»`], conclusion: 'documentos personales' }));
    }
    for (const f of propios) {
      const publicacion = /^(doc|comprimido:doc)$/.test(f.clase) ? await publicacionReconocida(f.n) : null;
      if (publicacion) {
        const nodoF = { ...n, ficheros: [f], hijos: [] };
        const dg = pesosDocumentales(nodoF);
        clasificar({ abs: n.abs, rel: n.rel, ficheros: [f.n], motivo: 'documento suelto', n: 1, bytes: f.b, muestra: [f.n] },
          clasificacion(dg.pesos, { indicios: ['documento suelto', `en una copia personal, pero es una publicación (${publicacion})`, ...dg.indicios], conclusion: 'documento suelto', via: 'inbox' }));
      } else {
        clasificar({ abs: n.abs, rel: n.rel, ficheros: [f.n], motivo: 'copia personal', n: 1, bytes: f.b },
          clasificacion({ personal: 1 }, { indicios: [`suelto en la copia de seguridad personal «${n.rel}»`], conclusion: 'documento personal' }));
      }
    }
  }

  /** ¿Es este nombre de fichero una publicación? Devuelve el porqué, o null. */
  async function publicacionReconocida(nombre) {
    if (RE_ISBN_EN_NOMBRE.test(nombre)) return 'ISBN en el nombre';
    const d = datosDelNombre(nombre);
    if (d.señal || (d.apoyo === 'mes y año')) return 'número de revista por el nombre';
    if (obraConocida) {
      const obra = await obraConocida(nombre.replace(/\.[a-z0-9]{2,4}$/i, '')).catch(() => null);
      if (obra) return `obra conocida: ${obra.autor} - ${obra.titulo}`;
    }
    return null;
  }

  async function decidirSoftware(n, { soloFicheros = false } = {}) {
    if (!esRaiz(n) && !soloFicheros) {
      clasificar({ abs: n.abs, rel: n.rel, motivo: 'software', n: n.tot.software, bytes: n.tot.bytes, muestra: muestraNombres(n, 6) },
        clasificacion({ software: 1 }, { indicios: [`${n.tot.software} instalador(es)/imagen(es) de disco`], conclusion: 'software' }));
      return;
    }
    const sueltos = n.ficheros.filter((f) => /^(software|comprimido:software)$/.test(f.clase));
    for (const grupo of gruposDeSueltos(n, sueltos)) {
      const bytes = n.ficheros.filter((f) => grupo.includes(f.n)).reduce((s, f) => s + f.b, 0);
      clasificar({ abs: n.abs, rel: n.rel, ficheros: grupo, motivo: 'software suelto', n: 1, bytes },
        clasificacion({ software: 1 }, { indicios: ['instalador/imagen de disco'], conclusion: 'software' }));
    }
    if (!soloFicheros) for (const h of n.hijos) await visitar(h);
  }

  /**
   * Audio SUELTO en la RAÍZ («Th.Wo.Im.Th.mp3»): sin carpeta que dé contexto no se sabe si es música, un audiolibro o
   * un podcast → cada uno (con sus acompañantes del mismo nombre) a _INDEFINIDOS (usuario, 5-dic).
   */
  async function audiosSueltosDeLaRaiz(n) {
    if (!esRaiz(n)) return;
    // El audio que acompaña a un documento del mismo nombre («X.pdf» + «X.mp3») ya viaja con él.
    const basesDocs = new Set(docsPropios(n).map((f) => path.parse(f.n).name.toLowerCase()));
    const audios = n.ficheros.filter((f) => f.clase === 'audio' && !basesDocs.has(path.parse(f.n).name.toLowerCase()));
    for (const grupo of gruposDeSueltos(n, audios)) {
      const bytes = grupo.reduce((s, x) => s + (n.ficheros.find((f) => f.n === x)?.b || 0), 0);
      const { pesos, indicios, datos } = await pesosAudioSuelto(path.join(n.abs, grupo[0]));
      // Identificado («Michael Gates - The Word I'm Thinking Of»): la carpeta lleva ese nombre, no el críptico.
      const nombreDestino = datos.autor ? `${datos.autor} - ${datos.titulo}` : undefined;
      clasificar({ abs: n.abs, rel: n.rel, ficheros: grupo, motivo: 'audio suelto en la raíz', n: 1, bytes, muestra: grupo, nombreDestino },
        (() => {
          // Con autor y título ya sabidos, un audiolibro va a la bandeja Inbox con su guía; sin ellos, a PreProceso.
          const cat = clasificacion(pesos, { indicios: ['audio suelto en la raíz: sin carpeta que diga de qué es', ...indicios], datos,
            conclusion: datos.autor ? `${datos.autor} - ${datos.titulo}` : datos.artista ? `${datos.artista}${datos.album ? ` - ${datos.album}` : ''}` : 'audio sin contexto',
            via: datos.autor ? 'inbox' : null });
          return cat.tipo === 'audiolibro' && datos.autor ? { ...cat, guia: { accion: 'audiolibro' } } : cat;
        })());
    }
  }

  /**
   * Lo que dicen las ETIQUETAS ID3 de un audio suelto cuando el nombre no dice nada («Th.Wo.Im.Th.mp3»): un libro
   * conocido por «artista - álbum/título» (Fichero/biblioteca), el género, el narrador y la DURACIÓN (un solo fichero
   * de horas es un audiolibro o una conferencia, no una canción; de 20-90 min puede ser un episodio de podcast).
   */
  async function pesosAudioSuelto(ruta) {
    const p = { musica: 1, audiolibro: 1, podcast: 1 };
    const indicios = [];
    const m = await leerMetadatosAudio(ruta).catch(() => null);
    const datos = { titulo: path.parse(ruta).name };
    if (!m) return { pesos: p, indicios, datos };
    if (m.artista || m.albumArtist) datos.artista = m.albumArtist || m.artista;
    if (m.album) datos.album = m.album;
    if (m.tituloPista) datos.pista = m.tituloPista;
    const titulo = m.album || m.tituloPista;
    if (obraConocida && datos.artista && titulo) {
      const obra = await obraConocida(`${datos.artista} - ${titulo}`).catch(() => null);
      if (obra) {
        p.audiolibro += 6;
        Object.assign(datos, { autor: obra.autor || datos.artista, titulo: obra.titulo, isbn_libro: obra.isbn });
        indicios.push(`ID3: «${obra.titulo}» de ${obra.autor || datos.artista} es un libro conocido`);
      }
    }
    // Sin título en las etiquetas: las INICIALES del nombre contra las obras del artista en el Fichero (sin IA:
    // «Th.Wo.Im.Th» + «Michael Gates» = «The Word I'm Thinking Of»); y si no, la CARÁTULA incrustada con visión.
    if (!datos.autor && !titulo) {
      const porIniciales = await tituloPorIniciales(path.parse(ruta).name, datos.artista).catch(() => null);
      const leida = porIniciales || (vision && m.portada ? await leerCaratula(m.portada) : null);
      if (leida) {
        const obra = obraConocida && leida.autor ? await obraConocida(`${leida.autor} - ${leida.titulo}`).catch(() => null) : null;
        Object.assign(datos, { titulo: obra?.titulo || leida.titulo, subtitulo: leida.subtitulo, autor: obra?.autor || leida.autor,
          narrador: leida.narrador, editorial: leida.editorial, isbn_libro: obra?.isbn || leida.isbn, identificado_por: leida.fuente });
        indicios.push(`${leida.fuente}: «${leida.titulo}»${leida.autor ? ` de ${leida.autor}` : ''}${leida.tipo && leida.tipo !== 'desconocido' ? ` (${leida.tipo})` : ''}`);
        if (obra || porIniciales) { p.audiolibro += 6; indicios.push('es un libro conocido (Fichero)'); }
        else if (leida.tipo === 'audiolibro') p.audiolibro += 4;
        else if (leida.tipo === 'musica') p.musica += 4;
        else if (leida.tipo === 'podcast') p.podcast += 4;
      }
    }
    if (m.genero) {
      if (/audio\s*book|audiolibro|spoken|speech|h[oö]rbuch|literatura/i.test(m.genero)) { p.audiolibro += 4; indicios.push(`género ID3 «${m.genero}»`); }
      else if (/podcast/i.test(m.genero)) { p.podcast += 4; indicios.push(`género ID3 «${m.genero}»`); }
      else { p.musica += 3; indicios.push(`género ID3 «${m.genero}»`); }
    }
    if (m.narrador) { p.audiolibro += 2; indicios.push(`narrador ${m.narrador}`); }
    const min = m.duracion ? Math.round(m.duracion / 60) : 0;
    if (min >= 120) { p.audiolibro += 4; indicios.push(`un solo fichero de ${Math.floor(min / 60)} h ${min % 60} min`); }
    else if (min >= 20) { p.podcast += 1; p.audiolibro += 1; indicios.push(`${min} min`); }
    else if (min > 0 && min < 12) { p.musica += 2; indicios.push(`${min} min (duración de canción)`); }
    if (datos.artista) indicios.push(`ID3: artista «${datos.artista}»${datos.album ? `, álbum «${datos.album}»` : ''}`);
    datos.duracion_min = min || undefined;
    return { pesos: p, indicios, datos };
  }

  /** Lo audiovisual de una carpeta sin documentos (o donde domina el vídeo). */
  async function decidirAudiovisual(n) {
    // DISCOGRAFÍA de un músico («Eleni Karaindrou/ElnKrndr_1991_MscFlms_320.part1/[ECM 1429] ELENI KARAINDROU - 1991 -
    // MUSIC FOR FILMS [320]», …): entera, con sus álbumes en MP3 y FLAC y hasta su DVD (usuario, 5-dic).
    if (!n.ficheros.some((f) => /^(video|audio|comprimido:video)$/.test(f.clase))) {
      const disco = await esDiscografia(n, { obraConocida });
      if (disco) {
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'discografía', n: n.tot.audio, bytes: n.tot.bytes, muestra: n.hijos.slice(0, 6).map((h) => h.nombre) },
          clasificacion({ musica: 0.9, podcast: 0.05, audiolibro: 0.05 }, {
            indicios: [disco.por, `${disco.casan} de ${n.hijos.length} subcarpetas con el nombre del artista`, ...disco.señales],
            datos: { artista: disco.artista, titulo: 'Discografía', albumes: n.hijos.length },
            conclusion: `discografía de ${disco.artista} (${n.hijos.length} carpetas)` }));
        return;
      }
    }
    // Un vídeo dentro de un comprimido partido («X.m4v.7z.001») cuenta como vídeo; sus otras partes, como acompañantes.
    const esVideoF = (f) => f.clase === 'video' || f.clase === 'comprimido:video';
    const videos = n.ficheros.filter(esVideoF);
    const audios = n.ficheros.filter((f) => f.clase === 'audio');
    // UNA cosa: sus subcarpetas son partes (temporadas, módulos, CD1/CD2, «Exercise Files»…) o es un envoltorio cuya
    // carpeta de dentro tiene un nombre genérico («X/contents/…»).
    const unaSolaCosa = !esRaiz(n) && (hijosSonPartes(n) || hijosNumerados(n) || !!n.esUnidad || conjuntoDeVideos(n));
    // El nombre sin el «.part1» de una descarga partida.
    const nombre = n.nombre.replace(/\.part0*\d+$/i, '');
    if (videos.length || (unaSolaCosa && n.tot.video)) {
      // Los vídeos de las subcarpetas cuentan si la carpeta es UNA cosa (temporadas, módulos de un curso, CD1/CD2);
      // y el resto de ficheros del subárbol (los de ejercicios de un curso: .c4d, .psd, .zip…) son sus «otros».
      const todosVideos = [];
      const otros = [];
      const recoger = (x) => {
        for (const f of x.ficheros) (esVideoF(f) ? todosVideos.push({ n: f.n.replace(RE_PRIMERA_PARTIDA, ''), b: f.b }) : otros.push(f.n));
        for (const h of x.hijos) recoger(h);
      };
      if (unaSolaCosa) recoger(n);
      else { recoger({ ficheros: n.ficheros, hijos: [] }); }
      // DVD(s) DE CURSO: todos sus «vídeos» son imágenes de disco cuyo listado es un curso (decenas de vídeos con su
      // reproductor: detalleDeListado·curso). Es un curso entero, nunca una película por su nombre («Likeability.iso»
      // casaba en IMDb con una de 2021).
      const discosCurso = videos.filter((f) => f.comp?.curso);
      // Una OBRA DE CONSULTA en DVD (enciclopedia, atlas, diccionario multimedia) también trae cientos de vídeos con su
      // visor, pero es un programa: «Encyclopedia.Britannica.2011.Ultimate.Reference.DVD_(Win-Mac Hybrid)» (589 vídeos)
      // iba a _TRAINING como curso (seco de M:, 8-dic).
      const RE_OBRA_DE_CONSULTA = /(^|[^a-z])(encyclop(a?e|æ)dia|enciclopedia|encarta|britannica|reference[ ._-]*(dvd|cd|suite)|win[ ._-]*mac|hybrid)([^a-z]|$)/i;
      if (!esRaiz(n) && discosCurso.length && discosCurso.length === videos.length && RE_OBRA_DE_CONSULTA.test(n.rel)) {
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'obra de consulta en DVD', n: discosCurso.length, bytes: n.tot.bytes, muestra: muestraNombres(n, 6) },
          clasificacion({ software: 1 }, { indicios: ['imagen de disco de una obra de consulta multimedia (enciclopedia/referencia)'], conclusion: 'software' }));
        return;
      }
      if (!esRaiz(n) && discosCurso.length && discosCurso.length === videos.length) {
        const nVideos = discosCurso.reduce((s, f) => s + (f.comp.cuenta?.video || 0), 0);
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'DVD de curso', n: discosCurso.length, bytes: n.tot.bytes, nombreDestino: nombreSeguro(nombre) },
          clasificacion({ tutorial: 0.9, 'curso-video': 0.1 }, {
            indicios: [`${discosCurso.length} imagen(es) de disco con ${nVideos} vídeos y su reproductor: un curso en DVD`],
            datos: { titulo: nombre }, conclusion: nombre }));
        return;
      }
      // Subcarpetas numeradas como MÓDULOS («01 Introduction», «02 Mean Difference Tests»…): estructura de curso.
      const numeradas = unaSolaCosa ? n.hijos.filter((h) => /^\d{1,3}[\s._-]+\p{L}/u.test(h.nombre)).length : 0;
      const modulosNumerados = numeradas >= 2 && numeradas >= n.hijos.length * 0.6 ? numeradas : 0;
      const c = clasificarCarpetaVideo({ nombre, rutaRel: n.rel, videos: todosVideos, otros, modulosNumerados });
      if (c.tipo === 'coleccion-videos' || (esRaiz(n) && videos.length)) {
        // Varias obras sueltas en la misma carpeta (o vídeos en la raíz): cada una es una unidad… salvo los CAPÍTULOS
        // de una serie («Stanley_Kubricks_Boxes1…5.avi») o las PARTES de una obra («God.Made.the.English.1of3/2of3»,
        // «…cd1/cd2»), que viajan juntos en una unidad propia (usuario, 5-dic: «el primero por un lado y los 5 de
        // Stanley_Kubricks_BoxesX por otro»).
        await videosSueltos(n, videos);
        await audiosSueltosDeLaRaiz(n);
        for (const h of n.hijos) await visitar(h);
        return;
      }
      const { tipo: _t, señales, confianza: _c, por_confirmar: _p, ...datos } = c;
      // ¿Clases universitarias en vídeo (The Great Courses, «Lecture 12», universidad…)? → _APRENDIZAJE/_VIDEO, no
      // _TRAINING (que es para cursos técnicos: software, programación, diseño).
      const academico = pistasDeClase(`${n.rel} ${todosVideos.map((v) => v.n).join(' ')}`).includes('aprendizaje');
      // …salvo que IMDb conozca la obra con seguridad: «Monsters University (2013)» es una película de Pixar, no
      // clases de una universidad (8-dic).
      const im = contrastarConImdb(c.tipo, pesosVideo(c), { ...datos, nombre_crudo: path.basename(n.rel || n.abs) }, señales || []);
      if (academico && c.tipo !== 'serie' && !im.datos?.imdb) {
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'clases grabadas (vídeo)', n: todosVideos.length, bytes: n.tot.bytes },
          clasificacion({ 'curso-video': 0.8, tutorial: 0.1, documental: 0.1 },
            { indicios: [...(señales || []), 'clases universitarias/conferencias (nombre o ruta)'], datos, conclusion: tituloConAnio(datos) }));
        return;
      }
      clasificar({ abs: n.abs, rel: n.rel, motivo: c.tipo, n: todosVideos.length, bytes: n.tot.bytes },
        clasificacion(im.pesos, { indicios: im.indicios, datos: im.datos, conclusion: tituloConAnio(im.datos) }));
      return;
    }
    // El audio suelto de la RAÍZ: a _INDEFINIDOS, uno a uno.
    await audiosSueltosDeLaRaiz(n);
    if (!esRaiz(n) && (audios.length || (unaSolaCosa && n.tot.audio))) {
      // ¿Clases grabadas en audio («Lecture 42 - …» de The Great Courses)? → _APRENDIZAJE/_AUDIO. La numeración
      // dice si el curso está incompleto (usuario, 5-dic: «Classics of American Literature», lecciones 42-47).
      const clases = clasesGrabadas(n);
      if (clases) {
        const { numeros } = clases;
        const titulo = clases.titulo || nombre;
        const rango = numeros.length ? `lecciones ${numeros[0]}–${numeros[numeros.length - 1]}` : `${clases.pistas} pistas`;
        const huecos = numeros.length ? numeros[numeros.length - 1] - numeros[0] + 1 - numeros.length : 0;
        const incompleto = numeros.length && (numeros[0] > 1 || huecos > 0);
        const indicios = [numeros.length ? `${numeros.length} pista(s) «Lecture/Clase N»` : 'la ruta dice curso universitario/conferencias'];
        if (incompleto) indicios.push(`curso INCOMPLETO: ${rango}${numeros[0] > 1 ? `, faltan 1–${numeros[0] - 1}` : ''}${huecos ? `, ${huecos} hueco(s)` : ''}`);
        clasificar({ abs: n.abs, rel: n.rel, motivo: 'clases grabadas (audio)', n: clases.pistas, bytes: n.tot.bytes, nombreDestino: clases.titulo || undefined },
          clasificacion({ 'curso-audio': 0.82, audiolibro: 0.1, podcast: 0.08 },
            { indicios, datos: { titulo, profesor: clases.profesor || undefined, discos: clases.discos, lecciones: numeros.length ? numeros : undefined, incompleto: incompleto || undefined },
              conclusion: `${clases.profesor ? `${clases.profesor} - ` : ''}${titulo} (${clases.discos ? `${clases.discos} discos, ` : ''}${rango}${incompleto ? ', incompleto' : ''})` }));
        return;
      }
      const ma = await musicaOAudiolibro(n.abs, { rutaRel: n.rel, obraConocida });
      const datos = datosDeAudio(ma);
      const conclusion = ma.obra ? `${ma.obra.autor ? `${ma.obra.autor} - ` : ''}${ma.obra.titulo}` : ma.artista ? `${ma.artista} - ${ma.titulo}` : ma.titulo;
      const cat = clasificacion(ma.probabilidades, { indicios: ma.señales, datos, conclusion, via: 'inbox' });
      // UN audiolibro aunque venga en discos («Cyrano de Bergerac/Disc 01…03», partido por la capacidad del CD): la
      // guía `audiolibro` impide que la ingesta lo tome por una colección de tres (usuario, 5-dic).
      clasificar({ abs: n.abs, rel: n.rel, motivo: ma.tipo, n: ma.pistas, bytes: n.tot.bytes },
        cat.tipo === 'audiolibro' ? { ...cat, guia: { accion: 'audiolibro' } } : cat);
      return;
    }
    // Sin vídeo ni audio propios: lo audiovisual está más abajo.
    for (const h of n.hijos) await visitar(h);
  }

  await visitar(raizNodo);
  descartablesSueltos(raizNodo, acciones);
  juntarPartesDeUnaObra(acciones);
  await notasDeRipeo(acciones);
  await tmdbParaLasObras(acciones, { progreso });
  await idiomasDeLasCopias(acciones, { progreso });
  await duracionDeLasObras(acciones, { progreso });
  const conCerteza = aplicarCerteza(acciones, raizNodo).map(serieDeNoFiccionADocumental);
  marcarDesenvolver(conCerteza, raizNodo);
  acciones.length = 0;
  acciones.push(...conCerteza);
  const conDuplicados = await marcarDuplicados(acciones);
  return conDuplicados;
}

/**
 * NOTAS DE RIPEO («i-Fresh Team.txt», «retrieve from vivid23 (avaxhome).txt», «X.nfo») de las unidades
 * audiovisuales/de audio: solo publicidad del ripeador o enlaces → se DESCARTAN al ejecutar; con información técnica o
 * sinopsis → su texto pasa a la guía (scout.notas) y el fichero sobra (usuario, 5-dic). Se analizan ya en el seco
 * para que el informe lo diga. Las de un libro no se tocan (un .txt puede ser el libro).
 */
const TIPOS_CON_NOTAS = new Set(['pelicula', 'documental', 'serie', 'concierto', 'tutorial', 'curso-video', 'curso-audio', 'musica', 'podcast', 'audiolibro']);
async function notasDeRipeo(acciones) {
  for (const a of acciones) {
    if (a.tipo !== 'clasificar' || !TIPOS_CON_NOTAS.has(a.cat?.tipo)) continue;
    let nombres = a.ficheros;
    if (!nombres) {
      try { nombres = (await fs.readdir(a.abs, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name); } catch { continue; }
    }
    const notas = [];
    for (const f of nombres.filter((x) => RE_NOTA.test(x))) {
      const nota = await leerNota(path.join(a.abs, f)).catch(() => null);
      if (nota) notas.push({ fichero: f, ...nota });
    }
    if (!notas.length) continue;
    a.notas = notas;
    a.cat = { ...a.cat, indicios: [...a.cat.indicios, ...notas.map((x) => `«${x.fichero}»: ${x.tipo === 'informativa' ? `información (${x.señales.join('; ')}) → a la guía` : `${x.señales.join('; ')} → se descarta`}`)] };
  }
}

/**
 * IDIOMAS DE LA COPIA (usuario, 6-dic: aprende inglés, francés y alemán y quiere buscar por idioma): de cada unidad
 * audiovisual se leen las pistas de hasta 2 de sus vídeos (solo cabeceras: `pistas-video`, ~0,1-0,5 s por fichero en
 * red) y los subtítulos sueltos que dicen su idioma en el nombre («X.en.srt», «X.French.srt»). Queda en la guía como
 * `datos.idiomas_audio` / `datos.idiomas_subtitulos` (ISO 639-1). Las pistas sin idioma («und») no dicen nada, y el
 * AVI no guarda idioma de pista: entonces no se pone nada, que no es lo mismo que «no tiene».
 */
const TIPOS_CON_IDIOMAS = new Set(['pelicula', 'documental', 'serie', 'concierto', 'tutorial', 'curso-video']);
const RE_SUBTITULO = /\.(srt|sub|idx|ass|ssa|vtt)$/i;
const NOMBRES_IDIOMA = {
  english: 'en', ingles: 'en', inglés: 'en', french: 'fr', francais: 'fr', français: 'fr', frances: 'fr', francés: 'fr',
  german: 'de', deutsch: 'de', aleman: 'de', alemán: 'de', spanish: 'es', espanol: 'es', español: 'es', castellano: 'es',
  italian: 'it', italiano: 'it', portuguese: 'pt', dutch: 'nl', russian: 'ru', japanese: 'ja', catalan: 'ca', català: 'ca',
};

/** Idioma de un subtítulo suelto por su nombre: el último segmento antes de la extensión («.en», «.fre», «.French»). */
function idiomaDeSubtitulo(nombre) {
  const partes = path.parse(nombre).name.split(/[._\s-]+/);
  const ultimo = (partes[partes.length - 1] || '').toLowerCase();
  if (NOMBRES_IDIOMA[ultimo]) return NOMBRES_IDIOMA[ultimo];
  // Solo códigos de 2-3 letras que de verdad sean idioma (idiomaDePista devuelve el código tal cual si no lo conoce).
  if (/^[a-z]{2,3}$/.test(ultimo)) {
    const c = idiomaDePista(ultimo);
    if (c && c.length === 2 && (ultimo.length === 3 || Object.values(NOMBRES_IDIOMA).includes(c))) return c;
  }
  return null;
}

/** Ficheros (ruta relativa a la unidad) de una carpeta, bajando unos niveles (temporadas, CD1/CD2). */
async function ficherosDeUnidad(dir, rel = '', nivel = 0, acc = []) {
  let entradas;
  try { entradas = await fs.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return acc; }
  entradas.sort((x, y) => x.name.localeCompare(y.name, 'es', { numeric: true }));
  for (const e of entradas) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isFile()) acc.push(r);
    else if (e.isDirectory() && nivel < 3 && !e.name.startsWith('.')) await ficherosDeUnidad(dir, r, nivel + 1, acc);
    if (acc.length > 2000) break;
  }
  return acc;
}

async function idiomasDeLasCopias(acciones, { progreso = null } = {}) {
  const candidatas = acciones.filter((a) => a.tipo === 'clasificar' && TIPOS_CON_IDIOMAS.has(a.cat?.tipo));
  const p = progreso?.(candidatas.length, 'Idiomas de las copias');
  for (const a of candidatas) {
    p?.paso(path.basename(a.abs));
    const nombres = a.ficheros || await ficherosDeUnidad(a.abs);
    const videos = nombres.filter((f) => esVideo(f) && !esMuestra(path.basename(f))).map((f) => path.join(a.abs, f));
    const idiomas = (await idiomasDeVideos(videos, { max: 2 }).catch(() => null)) || { audio: [], subtitulos: [] };
    for (const f of nombres.filter((x) => RE_SUBTITULO.test(x))) {
      const i = idiomaDeSubtitulo(path.basename(f));
      if (i && !idiomas.subtitulos.includes(i)) idiomas.subtitulos.push(i);
    }
    if (!idiomas.audio.length && !idiomas.subtitulos.length) continue;
    const datos = { ...a.cat.datos };
    if (idiomas.audio.length) datos.idiomas_audio = idiomas.audio;
    if (idiomas.subtitulos.length) datos.idiomas_subtitulos = idiomas.subtitulos;
    const texto = [idiomas.audio.length && `audio ${idiomas.audio.join(', ')}`, idiomas.subtitulos.length && `subtítulos ${idiomas.subtitulos.join(', ')}`].filter(Boolean).join(' · ');
    a.cat = { ...a.cat, datos, indicios: [...a.cat.indicios, `idiomas de la copia: ${texto}`] };
  }
  p?.fin();
}

/**
 * TMDB para lo que la IMDb local no identificó con seguridad (`buscador-tmdb.js`; sin `TMDB_API_TOKEN` no hace nada).
 * Su buscador es difuso y conoce los títulos en otros idiomas, así que traduce nombres torcidos a una obra:
 * «Alucarda, la hija de las tinieblas Innocents from Hell - (1977)», «SOLARIS.TARKOWSKI.D1». Si TMDB da el id de IMDb y
 * está en la IMDb local, la ficha es la de IMDb (como siempre); si no, la de TMDB.
 *
 * Mismo rigor que `imdbPorVariantes`, porque TMDB devuelve SIEMPRE algo parecido: el título del candidato (principal,
 * original o alternativo) tiene que ser IGUAL a una variante del nombre, y además
 *   - un director suyo está en el resto del nombre, o
 *   - para el nombre ENTERO: con año, es el único igual de ese año (±1); sin año, el único igual y de 2+ palabras.
 * Con IMDb DUDOSO (homónimos), TMDB solo puede elegir a UNO de esos candidatos (su id de IMDb tiene que estar entre ellos)
 * y por algo más que «el único con ese título» (director, otro título suyo, año). Y un vídeo solo nunca es una serie.
 */
async function tmdbParaLasObras(acciones, { progreso = null } = {}) {
  if (!disponibleTmdb()) return;
  const TIPOS = new Set(['pelicula', 'documental', 'serie']);
  const candidatas = acciones.filter((a) => a.tipo === 'clasificar' && a.cat && !a.cat.datos?.imdb && !a.cat.datos?.tmdb
    && (TIPOS.has(a.cat.tipo) || (a.cat.tipo === 'indefinido' && a.cat.datos?.obra_unica)));
  if (!candidatas.length) return;
  const p = progreso?.(candidatas.length, 'TMDB para las obras sin IMDb seguro');
  for (const a of candidatas) {
    p?.paso(path.basename(a.abs));
    // El nombre de la unidad: la carpeta, o el vídeo si la unidad son ficheros sueltos.
    const nombreUnidad = a.ficheros?.length ? (a.ficheros.find((f) => esVideo(f)) || a.ficheros[0]) : path.basename(a.abs);
    const nombres = [...new Set([nombreUnidad, a.cat.datos?.titulo].filter(Boolean))];
    // Con homónimos en IMDb, TMDB solo desempata entre ELLOS, y no vale «es el único con ese título»: que TMDB tenga
    // uno solo dice solo que TMDB no tiene los otros (Lost.Tomb, 9-dic: IMDb dudaba entre la serie china de 2015 y el
    // telefilme de 2002; TMDB solo conocía la serie y la dio por buena).
    const dudosos = a.cat.datos?.imdb_candidatos;
    const homonimosImdb = (dudosos?.length || 0) > 1;
    let hallado = null;
    try { hallado = await identificarEnTmdb(nombres, a.cat.datos?.anio || null, { homonimosImdb }); } catch { hallado = null; }
    if (!hallado) continue;
    let { ficha } = hallado;
    if (dudosos?.length && !dudosos.some((c) => c.imdb === ficha.imdb)) continue;
    // Traductor: con el id de IMDb, la ficha de la IMDb local (con el idioma original de TMDB si Wikidata no lo tiene).
    let r = null;
    if (ficha.imdb) {
      try { r = identificarPorId(ficha.imdb); } catch { r = null; }
      if (r) {
        r = { ...r, ficha: { ...r.ficha, tmdb: ficha.tmdb, idioma_original: r.ficha.idioma_original || ficha.idioma_original } };
      }
    }
    if (!r) r = { tipo: tipoScoutDe(ficha), documental: ficha.generos.includes('Documentary'), ficha, candidatos: [ficha], seguro: true };
    // UN SOLO VÍDEO no es una serie: una serie son episodios. Lost.Tomb era un único «Lost_Tomb.avi» de 700 MB y
    // TMDB lo hacía la serie de 12 episodios. (Al revés sí: una película de IMDb troceada en capítulos sigue siendo
    // esa obra.) Una miniserie en varias partes (The Character of Physical Law, 6 vídeos) no es un vídeo solo.
    if (r.tipo === 'serie' && (await contarVideos(a)) <= 1) continue;
    const tipoBase = a.cat.tipo === 'serie' ? 'serie' : TIPOS.has(a.cat.tipo) ? a.cat.tipo : 'pelicula';
    const { imdb_candidatos: _fuera, ...datos } = a.cat.datos || {};
    const im = contrastarConImdb(tipoBase, { [tipoBase]: 1 }, datos,
      [...(a.cat.indicios || []), `TMDB: «${hallado.titulo}» es «${ficha.titulo}»${ficha.anio ? ` (${ficha.anio})` : ''} (${hallado.por})`], r);
    const nueva = clasificacion(im.pesos, { indicios: im.indicios, datos: im.datos, conclusion: tituloConAnio(im.datos), via: a.cat.via });
    a.cat = { ...nueva, guia: a.cat.guia };
  }
  guardarCacheTmdb();
  p?.fin();
}

/**
 * Cuántos vídeos tiene una unidad: los ficheros sueltos que la forman, o los de su carpeta (a cualquier profundidad).
 * Solo se cuenta para las que TMDB quiere hacer serie, así que el recorrido por la red es raro y corto.
 */
async function contarVideos(a) {
  if (a.ficheros?.length) return a.ficheros.filter((f) => esVideo(f)).length;
  try {
    const entradas = await fs.readdir(a.abs, { recursive: true });
    return entradas.filter((f) => esVideo(f)).length;
  } catch {
    return 0;
  }
}

/**
 * Busca en TMDB las variantes de unos nombres (`variantesDeTitulo`) y devuelve la primera identificación
 * corroborada: { ficha, titulo, por } o null. Pide como mucho 6 variantes por nombre y 4 fichas por variante.
 * Con `homonimosImdb` (IMDb dudaba entre varios con ese título) no se acepta «el único con ese título» de TMDB.
 */
async function identificarEnTmdb(nombres, anioDatos, { homonimosImdb = false } = {}) {
  const vistas = new Set();
  for (const nombre of nombres) {
    const variantes = variantesDeTitulo(nombre).filter((v) => {
      const k = claveTitulo(v.titulo);
      if (!k || vistas.has(k)) return false;
      vistas.add(k);
      return true;
    }).slice(0, 6);
    for (const v of variantes) {
      const anio = v.anio || anioDatos;
      const encontrados = await buscarEnTmdb(v.titulo, { anio });
      if (!encontrados.length) continue;
      // Los de título igual ya en la lista; si no hay, los 3 primeros pueden serlo por un título alternativo (otro
      // idioma), que solo viene en la ficha.
      const iguales = encontrados.filter((c) => tituloCasaTmdb(c, v.titulo));
      const aMirar = (iguales.length ? iguales : encontrados.slice(0, 3)).slice(0, 4);
      const fichas = [];
      for (const c of aMirar) {
        const f = await fichaTmdb(c.medio, c.tmdb);
        if (f && tituloCasaTmdb(f, v.titulo)) fichas.push(f);
      }
      if (!fichas.length) continue;
      const anioCasa = (f) => anio && f.anio && Math.abs(f.anio - anio) <= 1;
      const conDirector = (f) => (f.directores || []).some((d) => {
        const ap = claveTitulo(d).split(' ').pop();
        return ap && ap.length >= 3 && apellidoEnNombre(ap, v.resto);
      });
      const porDirector = fichas.filter((f) => conDirector(f) && (!anio || !f.anio || anioCasa(f)));
      if (porDirector.length === 1) {
        return { ficha: porDirector[0], titulo: v.titulo, por: `su director, ${porDirector[0].directores.join(', ')}, está en el nombre` };
      }
      // OTRO TÍTULO de la misma obra en el resto del nombre: dos trozos que casan, cada uno por su lado, con la misma
      // ficha («Alucarda, la hija de las tinieblas Innocents from Hell - (1977)»: «Alucarda» + «Innocents from Hell»,
      // su título en inglés). Solo títulos de 2+ palabras (uno de una palabra aparece en cualquier nombre).
      const resto = ` ${v.resto} `;
      const otroTitulo = (f) => [f.titulo, f.titulo_original, ...(f.titulos_alternativos || [])]
        .map((t) => claveTitulo(t))
        .find((k) => k && k !== claveTitulo(v.titulo) && k.split(' ').length >= 2 && resto.includes(` ${k} `));
      const porOtroTitulo = fichas.filter((f) => otroTitulo(f) && (!anio || !f.anio || anioCasa(f)));
      if (porOtroTitulo.length === 1) {
        return { ficha: porOtroTitulo[0], titulo: v.titulo, por: `otro título suyo, «${otroTitulo(porOtroTitulo[0])}», está en el nombre` };
      }
      // Sin director, solo el nombre ENTERO (como en IMDb: un trozo corto tiene homónimos todos los años).
      if (!v.completo) continue;
      if (anio) {
        const delAnio = fichas.filter(anioCasa);
        if (delAnio.length === 1) return { ficha: delAnio[0], titulo: v.titulo, por: `título igual y año ${delAnio[0].anio}` };
      } else if (!homonimosImdb && fichas.length === 1 && iguales.length <= 1 && claveTitulo(v.titulo).split(' ').length >= 2) {
        return { ficha: fichas[0], titulo: v.titulo, por: 'el único con ese título' };
      }
    }
  }
  return null;
}

/**
 * DURACIÓN de las obras únicas que IMDb no identificó: decide entre película y documental (`peliculaODocumental`).
 * Se lee solo la cabecera del vídeo más grande (MKV, MP4, AVI): unos KB por unidad, también a través de la red.
 */
async function duracionDeLasObras(acciones, { progreso = null } = {}) {
  const sinImdb = (a) => ['pelicula', 'documental', 'indefinido'].includes(a.cat?.tipo) && a.cat.datos?.obra_unica
    // Si el nombre ya lo decide (pista de documental, cadena, partes), no hace falta abrir el vídeo.
    && !(a.cat.indicios || []).some((x) => /pista.{0,4}documental/.test(x)) && !a.cat.datos?.cadena;
  // Con IMDb DUDOSO (homónimos) la duración puede desempatar; una obra en partes no (cada fichero es un trozo).
  // Solo para UNA obra (un vídeo y sus satélites): en un conjunto, el vídeo más grande es un capítulo.
  const dudosa = (a) => a.cat?.datos?.imdb_candidatos?.length > 1 && a.cat.datos.obra_unica;
  const candidatas = acciones.filter((a) => a.tipo === 'clasificar' && !a.cat?.datos?.imdb && !a.cat?.datos?.tmdb && !(a.cat?.datos?.partes >= 2)
    && (sinImdb(a) || dudosa(a)));
  const p = progreso?.(candidatas.length, 'Duración de las obras sin IMDb seguro');
  for (const a of candidatas) {
    p?.paso(path.basename(a.abs));
    const nombres = (a.ficheros || await ficherosDeUnidad(a.abs)).filter((f) => esVideo(f) && !esMuestra(path.basename(f)));
    let mayor = null;
    for (const f of nombres.slice(0, 20)) {
      const b = (await fs.stat(path.join(a.abs, f)).catch(() => null))?.size || 0;
      if (!mayor || b > mayor.b) mayor = { f, b };
    }
    if (!mayor) continue;
    const seg = await duracionDeVideo(path.join(a.abs, mayor.f)).catch(() => null);
    if (!seg) continue;
    const minutos = Math.round(seg / 60);
    a.cat = { ...a.cat, datos: { ...a.cat.datos, minutos_copia: minutos }, indicios: [...a.cat.indicios, `duración de la copia: ${minutos} min`] };
    if (dudosa(a)) desempatarPorDuracion(a, minutos);
  }
  p?.fin();
}

// Tolerancia entre la duración de la copia y la de IMDb: los cortes de emisión, los créditos y el PAL (4 % más
// rápido) mueven unos minutos; nunca la diferencia entre una película y un homónimo de otra longitud.
const toleranciaMinutos = (min) => Math.max(6, Math.round(min * 0.1));

/**
 * IMDb DUDOSO + duración de la copia: si de los homónimos solo UNO dura lo que la copia, es ese (8-dic: «Life Itself»
 * 2014, 120 min, frente a «5 Flights Up», 92; «Lucky» 2010 película frente al corto del mismo año). Un candidato
 * sin duración en IMDb no descarta nada: solo se acepta si su tipo es el mismo del elegido (la categoría no cambia).
 * Acierto → la identificación pasa a SEGURA y la clase la pone IMDb, como en `contrastarConImdb`.
 */
function desempatarPorDuracion(a, minutos) {
  const candidatos = a.cat.datos.imdb_candidatos;
  const tol = toleranciaMinutos(minutos);
  // La duración de una SERIE en IMDb es la de UN episodio: una copia que es una sola obra no se casa con ella por
  // durar lo mismo («Flesh And Blood.avi», 64 min, salía como la serie «The Family» (2016), 60 min por episodio).
  const casan = candidatos.filter((c) => c.minutos && Math.abs(c.minutos - minutos) <= tol
    && tipoScoutDe({ ...c, generos: [] }) !== 'serie');
  if (casan.length !== 1) return;
  const elegido = casan[0];
  const sinDuracion = candidatos.filter((c) => !c.minutos);
  let ficha;
  try { ficha = identificarPorId(elegido.imdb)?.ficha; } catch { ficha = null; }
  if (!ficha) return;
  const tipo = tipoScoutDe(ficha);
  // Episodios, cortos y especiales con duración que no es la de la copia ya quedaron fuera; los que no la tienen
  // solo estorban si cambiarían la clase.
  if (sinDuracion.some((c) => tipoScoutDe({ ...c, generos: [] }) !== tipoScoutDe({ ...ficha, generos: [] }))) return;
  const { imdb_candidatos: _fuera, ...datos } = a.cat.datos;
  // Una obra suelta: aunque el nombre sugiriese serie, IMDb dice qué obra es (la clase base es película).
  const tipoBase = tipo === 'serie' ? 'serie' : 'pelicula';
  const r = { tipo: tipo === 'corto' || tipo === 'especial' || tipo === 'episodio' ? 'pelicula' : tipo,
    documental: (ficha.generos || []).includes('Documentary'), ficha, candidatos: [ficha], seguro: true };
  const im = contrastarConImdb(tipoBase, { [tipoBase]: 1 }, datos, [...(a.cat.indicios || []),
    `IMDb desempatado por la duración: la copia dura ${minutos} min, «${elegido.titulo}»${elegido.anio ? ` (${elegido.anio})` : ''} ${elegido.minutos} min; los demás candidatos, no`], r);
  const nueva = clasificacion(im.pesos, { indicios: im.indicios, datos: im.datos, conclusion: tituloConAnio(im.datos), via: a.cat.via });
  a.cat = { ...nueva, guia: a.cat.guia };
}

/**
 * CARPETAS DUPLICADAS («i-Fresh TeamAccording.to…part1» e «i-Fresh-TeamAccording.to…part1»: el mismo .avi y el mismo
 * .txt). En el seco basta con que tengan los mismos ficheros (ruta relativa + tamaño); al ejecutar se comprueba byte a
 * byte (SHA-256) antes de BORRAR la copia. Se queda la primera; las copias van al principio de la lista para borrarse
 * mientras la buena sigue en su sitio, contra la que se comparan.
 */
async function marcarDuplicados(acciones) {
  const porTamano = new Map();
  for (const a of acciones) {
    if (a.tipo !== 'clasificar' || a.ficheros || !a.bytes || a.expandir) continue;
    if (!porTamano.has(a.bytes)) porTamano.set(a.bytes, []);
    porTamano.get(a.bytes).push(a);
  }
  const copias = [];
  for (const grupo of porTamano.values()) {
    if (grupo.length < 2) continue;
    const firmas = new Map();
    for (const a of grupo) {
      const lista = await listarConTamanos(a.abs).catch(() => null);
      if (!lista?.length) continue;
      const firma = lista.map(([r, b]) => `${r}|${b}`).join('\n');
      const original = firmas.get(firma);
      if (!original) { firmas.set(firma, a); continue; }
      a.duplicadoDe = original.abs;
      a.cat = clasificacion({ duplicado: 1 }, { indicios: [`mismos ${lista.length} fichero(s) y tamaños que «${original.rel}»`],
        conclusion: `copia idéntica de «${original.rel}»: se borra tras comprobarla byte a byte` });
      copias.push(a);
    }
  }
  if (!copias.length) return acciones;
  return [...copias, ...acciones.filter((a) => !copias.includes(a))];
}

/** [[ruta relativa, bytes]] de todos los ficheros bajo `dir`, ordenada. */
async function listarConTamanos(dir, rel = '') {
  const out = [];
  for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await listarConTamanos(dir, r));
    else if (e.isFile() && e.name !== NOMBRE_GUIA) out.push([r, (await fs.stat(path.join(dir, r))).size]);
  }
  return out.sort((x, y) => x[0].localeCompare(y[0]));
}

const sha256 = (ruta) => new Promise((ok, mal) => {
  const h = createHash('sha256');
  createReadStream(ruta).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', mal);
});

/** Borra la carpeta `copia` SOLO si todos sus ficheros son idénticos (SHA-256) a los de `original`. */
async function borrarSiIdentica(copia, original) {
  const a = await listarConTamanos(copia);
  const b = await listarConTamanos(original);   // la guía que SCOUT escribe no cuenta (listarConTamanos la ignora)
  if (a.map((x) => x.join('|')).join('\n') !== b.map((x) => x.join('|')).join('\n')) throw new Error('ya no tienen los mismos ficheros: no se borra');
  for (const [r] of a) {
    if (await sha256(path.join(copia, r)) !== await sha256(path.join(original, r))) throw new Error(`«${r}» difiere en el contenido: no se borra`);
  }
  await fs.rm(copia, { recursive: true, force: true });
  return a.length;
}

/**
 * FICHEROS SUELTOS DESCARTABLES (usuario, 5-dic: «torrents y srt huérfanos son descartables, así como otros tipos de
 * archivo independientes (html, etc.) siempre que no formen parte de una carpeta de software o de otra unidad mayor»).
 * Solo se miran los ficheros sueltos de la RAÍZ y de los cajones de sastre (esRaiz) que ninguna acción se ha llevado:
 * lo que está dentro de una unidad (un programa, un libro con su web, una película con su .srt) viaja con ella. Un
 * subtítulo que quedó aquí es huérfano (el vídeo de su nombre ya se habría llevado consigo los suyos).
 * Cada uno es una acción `descartar` → _DESCARTABLES (se borran): en seco solo se lista; al ejecutar se borra.
 */
const RE_DESCARTABLE = /\.(torrent|srt|sub|idx|ass|ssa|vtt|smi|html?|mht(ml)?|url|lnk|webloc|desktop|nfo|diz|sfv|md5|sha1|sha256|par2|db|ini|ds_store|tmp|log)$/i;
const RE_DESCARTABLE_NOMBRE = /^(thumbs\.db|desktop\.ini|\.ds_store|ehthumbs\.db)$/i;
const MOTIVO_DESCARTE = (n) => (/\.torrent$/i.test(n) ? 'torrent'
  : /\.(srt|sub|idx|ass|ssa|vtt|smi)$/i.test(n) ? 'subtítulo sin su vídeo'
    : /\.(html?|mht(ml)?|url|lnk|webloc|desktop)$/i.test(n) ? 'página web / enlace suelto'
      : /\.(nfo|diz)$/i.test(n) ? 'nota de ripeo suelta'
        : /\.(sfv|md5|sha1|sha256|par2)$/i.test(n) ? 'suma de comprobación / reparación suelta'
          : 'fichero de sistema / temporal');

function descartablesSueltos(raizNodo, acciones) {
  // Lo que ya se lleva alguna acción: carpetas enteras (y todo lo de dentro) y ficheros sueltos concretos.
  const enteras = new Set(acciones.filter((a) => !a.ficheros).map((a) => a.abs));
  const llevados = new Set(acciones.filter((a) => a.ficheros).flatMap((a) => a.ficheros.map((f) => path.join(a.abs, f))));
  const recorrer = (n) => {
    if (enteras.has(n.abs) || !esRaiz(n)) {
      // Una unidad (o una carpeta que no es cajón): lo de dentro es suyo. Solo se baja si no es una unidad, por si
      // hay cajones más abajo («Libros/Varios/…»).
      if (!enteras.has(n.abs)) for (const h of n.hijos) recorrer(h);
      return;
    }
    for (const f of n.ficheros) {
      if (llevados.has(path.join(n.abs, f.n))) continue;
      if (!RE_DESCARTABLE.test(f.n) && !RE_DESCARTABLE_NOMBRE.test(f.n)) continue;
      acciones.push({ tipo: 'clasificar', abs: n.abs, rel: n.rel, ficheros: [f.n], motivo: 'fichero suelto descartable', n: 1, bytes: f.b,
        descartar: true, cat: clasificacion({ descartable: 1 }, { indicios: [MOTIVO_DESCARTE(f.n)], conclusion: `${MOTIVO_DESCARTE(f.n)}: se borra` }) });
    }
    for (const h of n.hijos) recorrer(h);
  };
  recorrer(raizNodo);
}

/**
 * PARTES DE UNA MISMA OBRA en carpetas vecinas (usuario, 5-dic: «fdr_01.part1/FDR.A.Presidency.Revealed.2005.1of2.mkv»
 * y «fdr_02.part1/…2of2.mkv»): las unidades audiovisuales de ORÍGENES distintos con el mismo título y año van a UNA
 * sola carpeta. Comparten la clasificación de la más segura (si no, una acabaría en _CINE y la otra en _DOCUMENTALES)
 * y se marcan `juntar`: al ejecutar, la segunda se añade a la carpeta de la primera en vez de crear «Título (2)».
 */
// También los episodios de una SERIE repartidos en carpetas hermanas («faith_01.part1/…E01…», «faith_02.part1/…E02…»):
// una serie de documentales que debe quedar junta para que un SCOUT de documentales la vea como tal (usuario, 5-dic).
const TIPOS_OBRA_AV = new Set(['pelicula', 'documental', 'concierto', 'serie']);
function juntarPartesDeUnaObra(acciones) {
  const grupos = new Map();
  for (const a of acciones) {
    if (a.tipo !== 'clasificar' || !a.cat?.datos?.titulo) continue;
    // Solo lo que pudo acabar como obra audiovisual (o dudar entre ellas: en _INDEFINIDOS se quedan separadas).
    if (!TIPOS_OBRA_AV.has(a.cat.tipo)) continue;
    const clave = tituloConAnio({ ...a.cat.datos, artista: undefined, tres_d: false }).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!clave) continue;
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(a);
  }
  const juntarGrupo = (grupo, por) => {
    const mejor = grupo.reduce((x, y) => (y.cat.confianza > x.cat.confianza ? y : x));
    // ¿Incompleta? Las partes dicen de cuántas es la obra («2l5» … «5l5»: falta la 1).
    const total = Math.max(0, ...grupo.map((a) => a.cat.datos?.partes || 0));
    const tiene = [...new Set(grupo.map((a) => a.cat.datos?.parte).filter((x) => x != null))].sort((x, y) => x - y);
    const faltan = total ? Array.from({ length: total }, (_, i) => i + 1).filter((i) => !tiene.includes(i)) : [];
    const aviso = faltan.length ? ` · INCOMPLETA: tiene ${tiene.join(', ')} de ${total}, faltan ${faltan.join(', ')}` : '';
    for (const a of grupo) {
      a.cat = { ...mejor.cat, indicios: [...a.cat.indicios, `${por}: ${grupo.length} carpetas se juntan en una${aviso}`],
        ...(faltan.length ? { datos: { ...mejor.cat.datos, partes_que_faltan: faltan } } : {}) };
      a.juntar = true;
      // Todas al mismo nombre de carpeta: el de la obra (una serie no lo toma de los datos, sino del nombre de la unidad).
      a.nombreDestino = tituloConAnio({ ...mejor.cat.datos, artista: undefined, tres_d: false });
    }
  };
  for (const grupo of grupos.values()) {
    const origenes = new Set(grupo.map((a) => `${a.abs}|${a.ficheros?.join('|') || ''}`));
    if (grupo.length < 2 || origenes.size < 2) continue;
    juntarGrupo(grupo, 'parte de una obra repartida en varias carpetas');
  }
  // CARPETAS HERMANAS SERIADAS (usuario, 8-dic: «EmpireSystemeSolaire2, 3, 4 y 5»): el mismo nombre con un número
  // detrás, en la misma carpeta madre, son partes de una misma serie aunque sus títulos no casen entre sí. No se
  // juntan dos películas DISTINTAS que IMDb identifica (Rambo1/Rambo2 son dos obras, cada una en su carpeta).
  const porRaiz = new Map();
  for (const a of acciones) {
    if (a.tipo !== 'clasificar' || a.juntar || a.ficheros || !TIPOS_OBRA_AV.has(a.cat?.tipo)) continue;
    const raiz = raizSeriada(path.basename(a.abs));
    if (!raiz) continue;
    const clave = `${path.dirname(a.abs)}|${raiz}`;
    if (!porRaiz.has(clave)) porRaiz.set(clave, []);
    porRaiz.get(clave).push(a);
  }
  for (const grupo of porRaiz.values()) {
    if (grupo.length < 2) continue;
    const peliculasImdb = new Set(grupo.filter((a) => a.cat.datos?.imdb && a.cat.tipo === 'pelicula').map((a) => a.cat.datos.imdb));
    if (peliculasImdb.size >= 2) continue;
    juntarGrupo(grupo, 'carpetas hermanas numeradas (misma serie)');
  }
}

/** «EmpireSystemeSolaire3» → «empiresystemesolaire»; «Faith_02.part1» → «faith»; null si no acaba en número o es corto. */
function raizSeriada(nombre) {
  const sin = String(nombre || '').replace(/\.part0*\d+$/i, '');
  const m = sin.match(/^(.*?\p{L})[\s._-]*(?:(?:part|parte|ep|episode|vol)[\s._-]*)?0*(\d{1,2})$/iu);
  if (!m) return null;
  const raiz = m[1].toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '').replace(/[^a-z0-9]/g, '');
  // «Season 1», «Disc 2», «Saison 3»: genéricos, no dicen de qué obra son.
  if (/^(season|temporada|saison|staffel|disc|disco|dvd|cd|part|parte|volume|volumen|episode|episodio|chapter|capitulo|video|movie|film)$/.test(raiz)) return null;
  return (raiz.match(/[a-z]/g) || []).length >= 6 ? raiz : null;
}

/** Datos de una carpeta de audio: los de la obra conocida (autor, título, ISBN del libro) si la hay; si no, los del disco. */
function datosDeAudio(ma) {
  if (ma.obra) return { autor: ma.obra.autor, titulo: ma.obra.titulo, isbn_libro: ma.obra.isbn, idioma: ma.obra.idioma, en_biblioteca: ma.obra.enBiblioteca || undefined, pistas: ma.pistas };
  return { artista: ma.artista, titulo: ma.titulo, anio: ma.anio, pistas: ma.pistas };
}

const tituloConAnio = (d) => `${d.artista ? `${d.artista} - ` : ''}${d.titulo || ''}${d.anio ? ` (${d.anio})` : ''}${d.tres_d ? ' [3D]' : ''}`.trim();

/** Agrupa ficheros sueltos con sus acompañantes del mismo nombre base: [[«X.pdf», «X.jpg»], [«Y.epub»]]. */
function gruposDeSueltos(n, principales) {
  const grupos = [];
  const usados = new Set();
  for (const f of principales) {
    if (usados.has(f.n)) continue;
    const base = path.parse(f.n).name.toLowerCase();
    const grupo = n.ficheros.filter((g) => !usados.has(g.n) && (g === f || path.parse(g.n).name.toLowerCase() === base)).map((g) => g.n);
    grupo.forEach((x) => usados.add(x));
    grupos.push(grupo);
  }
  return grupos;
}

// ═══ 3. EJECUCIÓN ═══════════════════════════════════════════════════════════════════════════════════════════

const OCULTA = '.scout-';
const existe = (p) => fs.access(p).then(() => true, () => false);

/** Nombre de carpeta seguro en Windows y Linux. */
// «Título: subtítulo» → «Título - subtítulo» (los dos puntos no valen en Windows y «FDR_ A…» se lee mal).
const nombreSeguro = (s) => String(s || 'sin nombre').replace(/\s*:\s+/g, ' - ').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 150) || 'sin nombre';

/**
 * Dónde va una unidad dentro de SCOUT/:
 *   · biblioteca + bandeja Inbox   → SCOUT/<CAT>/Inbox/<nombre>                 (plano: como el Inbox de verdad)
 *   · biblioteca + PreProceso      → SCOUT/<CAT>/PreProceso/<ruta relativa>     (la estructura es contexto)
 *   · película/documental/concierto/sueltos AV → SCOUT/<CAT>/<Título (año)>
 *   · serie, curso, disco, indefinido → SCOUT/<CAT>/<nombre de su carpeta>
 *   · software, personales         → SCOUT/<CAT>/<ruta relativa>
 * Una unidad de FICHEROS sueltos tiene su propia carpeta (con el nombre del primero), para que su guía sea solo suya.
 */
export function destinoDe(a, raiz) {
  const cat = a.cat;
  const base = path.join(raiz, CARPETA_SCOUT, CATEGORIAS[cat.tipo] || CATEGORIAS.indefinido);
  const nombreUnidad = a.nombreDestino || (a.ficheros ? path.parse(a.ficheros[0]).name : path.basename(a.abs));
  const relDirs = (a.rel || '').split('/').filter(Boolean);
  if (DE_BIBLIOTECA.has(cat.tipo)) {
    const bandeja = path.join(base, BANDEJAS[cat.via] || BANDEJAS.preproceso);
    if (cat.via === 'inbox') return path.join(bandeja, nombreSeguro(nombreUnidad));
    return a.ficheros ? path.join(bandeja, ...relDirs, nombreSeguro(nombreUnidad)) : path.join(bandeja, ...relDirs);
  }
  if (['software', 'personal'].includes(cat.tipo)) {
    return a.ficheros ? path.join(base, ...relDirs, nombreSeguro(nombreUnidad)) : path.join(base, ...relDirs);
  }
  const obraSuelta = a.ficheros || ['pelicula', 'documental', 'concierto'].includes(cat.tipo);
  const titulo = cat.datos?.titulo ? tituloConAnio({ ...cat.datos, tres_d: false }) : '';
  return path.join(base, nombreSeguro(obraSuelta && titulo ? titulo : nombreUnidad));
}

/**
 * Restos de una ejecución cortada: unidades que se quedaron en `SCOUT/.scout-<n>` (con su nota `.json` de destino).
 * Se terminan de colocar. Devuelve la lista de destinos.
 */
export async function recuperarRestos(raiz) {
  const dir = path.join(raiz, CARPETA_SCOUT);
  const hechas = [];
  let ents = [];
  try { ents = await fs.readdir(dir); } catch { return hechas; }
  for (const e of ents) {
    if (!e.startsWith(OCULTA) || e.endsWith('.json')) continue;
    const nota = path.join(dir, `${e}.json`);
    let destino = null;
    try { destino = JSON.parse(await fs.readFile(nota, 'utf8')).destino; } catch { /* sin nota */ }
    const final = await destinoLibre(destino || path.join(dir, CATEGORIAS.indefinido, `recuperado ${e.slice(OCULTA.length)}`));
    await fs.mkdir(path.dirname(final), { recursive: true });
    await fs.rename(path.join(dir, e), final);
    await fs.rm(nota, { force: true });
    hechas.push(final);
  }
  return hechas;
}

let contadorOculta = 0;
/** Mueve una carpeta entera o solo algunos de sus ficheros a `final`, pasando por `SCOUT/.scout-<n>`. */
async function moverUnidad(a, final, raiz) {
  const dirScout = path.join(raiz, CARPETA_SCOUT);
  await fs.mkdir(dirScout, { recursive: true });
  const oculta = path.join(dirScout, `${OCULTA}${process.pid}-${Date.now()}-${++contadorOculta}`);
  const nota = `${oculta}.json`;
  await fs.writeFile(nota, JSON.stringify({ origen: a.abs, ficheros: a.ficheros || null, destino: final }), 'utf8');
  if (!a.ficheros) {
    await moverArbol(a.abs, oculta);
  } else {
    await fs.mkdir(oculta, { recursive: true });
    const hechos = [];
    try {
      for (const f of a.ficheros) {
        await moverArbol(path.join(a.abs, f), path.join(oculta, f));
        hechos.push(f);
      }
    } catch (e) {
      // Se devuelve lo ya movido a su sitio: o todo, o nada.
      for (const f of hechos) await moverArbol(path.join(oculta, f), path.join(a.abs, f)).catch(() => {});
      await fs.rm(oculta, { recursive: true, force: true }).catch(() => {});
      await fs.rm(nota, { force: true });
      throw e;
    }
  }
  await fs.mkdir(path.dirname(final), { recursive: true });
  await fs.rename(oculta, final);
  await fs.rm(nota, { force: true });
}

/**
 * Mueve la unidad `a` DENTRO de una carpeta que ya existe (otra parte de la misma obra): primero a una carpeta oculta
 * de SCOUT (como moverUnidad: con nota de recuperación) y de ahí, entrada a entrada, a `final` con nombre libre.
 * Devuelve [{ de, en }]: el nombre en el origen y el que tomó en `final`. La _guia.json del origen no se trae (la
 * escribe SCOUT para la obra entera).
 */
async function juntarEnCarpeta(a, final, raiz) {
  const dirScout = path.join(raiz, CARPETA_SCOUT);
  const oculta = path.join(dirScout, `${OCULTA}${process.pid}-${Date.now()}-${++contadorOculta}`);
  await moverUnidad(a, oculta, raiz);
  const juntados = [];
  for (const e of await fs.readdir(oculta)) {
    const destino = await destinoLibre(path.join(final, e));
    await moverArbol(path.join(oculta, e), destino);
    juntados.push({ de: e, en: path.basename(destino) });
  }
  await fs.rmdir(oculta);
  return juntados;
}

/** ¿Sigue el origen como lo vio el seco? (existe y con los mismos ficheros y bytes) */
export async function sigueComoEnSeco(a) {
  if (!a.ficheros) {
    if (!(await existe(a.abs))) return false;
    if (a.huella == null) return true;
    const h = await huella(a.abs).catch(() => null);
    return !!h && h.n === a.huella.n && h.bytes === a.huella.bytes;
  }
  for (const f of a.ficheros) if (!(await existe(path.join(a.abs, f)))) return false;
  return true;
}

/**
 * Dónde está ahora una carpeta que quizá se movió en esta misma tanda (`movidas`: origen → destino): ella misma o
 * una de sus antecesoras. Si no se movió, la ruta de siempre.
 */
function dondeEstaAhora(ruta, movidas) {
  if (!movidas) return ruta;
  for (let d = ruta; ; d = path.dirname(d)) {
    if (movidas.has(d)) return path.join(movidas.get(d), path.relative(d, ruta));
    if (path.dirname(d) === d) return ruta;
  }
}

/** Aplica UNA acción de clasificar: mueve la unidad a su sitio en SCOUT/ y escribe su guía. Devuelve { destino }. */
export async function aplicarAccion(a, { raiz, movidas = null }) {
  if (a.tipo !== 'clasificar') return { destino: null };
  // Copia idéntica de otra carpeta: se comprueba byte a byte y se borra (nunca se borra sin esa comprobación).
  if (a.duplicadoDe) {
    const original = dondeEstaAhora(a.duplicadoDe, movidas);
    const ficheros = await borrarSiIdentica(a.abs, original);
    return { destino: null, borrado: { duplicado_de: original, ficheros } };
  }
  // Fichero suelto descartable (torrent, .srt huérfano, .html suelto…): se borra si sigue siendo el mismo (tamaño).
  if (a.descartar) {
    const borrados = [];
    for (const f of a.ficheros) {
      const ruta = path.join(a.abs, f);
      const st = await fs.stat(ruta).catch(() => null);
      if (!st || (a.bytes != null && st.size !== a.bytes)) continue;   // cambió o ya no está: no se toca
      await fs.rm(ruta, { force: true });
      borrados.push(f);
    }
    return { destino: null, borrado: { descartable: a.cat.indicios[0], ficheros: borrados } };
  }
  // Notas de ripeo que son solo publicidad: se descartan antes de mover (se vuelve a leer cada una: si cambió, se queda).
  const descartadas = [];
  for (const nota of (a.notas || []).filter((x) => x.tipo !== 'informativa')) {
    const ahora = await leerNota(path.join(a.abs, nota.fichero)).catch(() => null);
    if (!ahora || ahora.tipo === 'informativa') continue;
    await fs.rm(path.join(a.abs, nota.fichero), { force: true });
    descartadas.push(nota.fichero);
  }
  if (descartadas.length && a.ficheros) a = { ...a, ficheros: a.ficheros.filter((f) => !descartadas.includes(f)) };
  const r = await aplicarAccionInterna(a, { raiz });
  // Notas con información: su texto ya está en la guía; el fichero sobra si cupo entero.
  if (r.destino && !r.juntados) {
    for (const nota of (a.notas || []).filter((x) => x.tipo === 'informativa' && x.texto.length < 8000)) {
      await fs.rm(path.join(r.destino, nota.fichero), { force: true }).catch(() => {});
    }
  }
  // Los ENVOLTORIOS que se quedan vacíos al llevarse la carpeta de dentro («dr1.part01/», «6r4iy…/…/…»): se retiran
  // hacia arriba mientras estén LITERALMENTE vacíos, sin pasar de la raíz (usuario: «no dudes en borrar carpetas vacías»).
  const retirados = r.destino && !a.ficheros ? await retirarVaciosHaciaArriba(path.dirname(a.abs), raiz) : [];
  return { ...r, notas_descartadas: descartadas.length ? descartadas : undefined, envoltorios_retirados: retirados.length ? retirados : undefined };
}

/** Borra `dir` y sus padres mientras estén vacíos (ni un fichero ni una carpeta), sin llegar a `raiz`. */
async function retirarVaciosHaciaArriba(dir, raiz) {
  const retirados = [];
  const tope = path.resolve(raiz);
  for (let d = path.resolve(dir); d !== tope && d.startsWith(tope) && path.dirname(d) !== d; d = path.dirname(d)) {
    const dentro = await fs.readdir(d).catch(() => null);
    if (!dentro || dentro.length) break;
    if (await fs.rmdir(d).then(() => true, () => false)) retirados.push(d);
    else break;
  }
  return retirados;
}

async function aplicarAccionInterna(a, { raiz }) {
  // Una carpeta de PreProceso conserva la ruta relativa: si ya existe (otra unidad de la misma ruta), se le da otro
  // nombre libre — nunca se mezclan dos unidades en una carpeta.
  // Una PARTE de una obra repartida en varias carpetas (ver juntarPartesDeUnaObra) se AÑADE a la carpeta de la obra
  // si otra parte ya la creó: sus ficheros entran con nombre libre (dos «léeme.txt» no se pisan). El diario guarda
  // qué entró y con qué nombre (`juntados`) para que deshacer devuelva solo eso.
  if (a.juntar && await existe(destinoDe(a, raiz))) {
    const juntados = await juntarEnCarpeta(a, destinoDe(a, raiz), raiz);
    await escribirGuiaScout(destinoDe(a, raiz), a);
    return { destino: destinoDe(a, raiz), juntados };
  }
  const final = await destinoLibre(destinoDe(a, raiz));
  if (a.expandir) {
    const { guardado, borrado } = await expandirUnidad(a, final, raiz);
    await escribirGuiaScout(final, a);
    return { destino: final, original_en: guardado, comprimido_borrado: borrado };
  }
  await moverUnidad(a, final, raiz);
  await escribirGuiaScout(final, a);
  return { destino: final };
}

/** Donde se guardan los comprimidos que SCOUT expandió (con lo que los acompañaba en su carpeta). */
export const CARPETA_EXPANDIDOS = '_COMPRIMIDOS_EXPANDIDOS';

/**
 * EXPANDE una unidad que está dentro de un comprimido (una anualidad de revista): saca solo los documentos previstos,
 * con su nombre limpio («Scientific American 2014-01.pdf»), sin las carpetas de nombre críptico ni los ficheros
 * basura, a `final`. Comprueba que están todos y no vacíos ANTES de tocar el original; luego la carpeta original
 * entera (el comprimido y lo que lo acompañaba) va a SCOUT/_COMPRIMIDOS_EXPANDIDOS/<ruta>: nada se pierde, y
 * borrarla es decisión del usuario. Devuelve dónde quedó el original.
 */
async function expandirUnidad(a, final, raiz) {
  const dirScout = path.join(raiz, CARPETA_SCOUT);
  await fs.mkdir(dirScout, { recursive: true });
  const oculta = path.join(dirScout, `${OCULTA}${process.pid}-${Date.now()}-${++contadorOculta}`);
  const extraido = `${oculta}.x`;
  await fs.mkdir(oculta, { recursive: true });
  await fs.mkdir(extraido, { recursive: true });
  try {
    const archivo = path.join(a.abs, a.expandir.archivo);
    const entradas = Object.keys(a.expandir.renombrar);
    await execFileP(TAR_LECTOR, ['-xf', path.basename(archivo), '-C', extraido, ...entradas],
      { cwd: path.dirname(archivo), timeout: 6 * 3600 * 1000, maxBuffer: 16 << 20 });
    for (const [entrada, nuevo] of Object.entries(a.expandir.renombrar)) {
      const desde = path.join(extraido, ...entrada.replace(/\\/g, '/').split('/'));
      const st = await fs.stat(desde).catch(() => null);
      if (!st?.size) throw new Error(`falta o está vacío tras expandir: ${entrada}`);
      await fs.rename(desde, path.join(oculta, nombreSeguro(nuevo)));
    }
    await fs.mkdir(path.dirname(final), { recursive: true });
    await fs.rename(oculta, final);
  } catch (e) {
    await fs.rm(oculta, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally {
    await fs.rm(extraido, { recursive: true, force: true }).catch(() => {});
  }
  // El COMPRIMIDO sobra (usuario, 5-dic: «eliminamos el zip… no queremos duplicidades comprimido/descomprimido»)
  // si lo que se dejó dentro es solo relleno (las carpetas de nombre críptico, .txt/.url/.nfo de la web de descarga):
  // se BORRA, y la carpeta con él si se queda vacía. Si dentro quedaba algún otro documento, vídeo o audio que no
  // era parte de la anualidad, no se pierde: el original entero va a SCOUT/_COMPRIMIDOS_EXPANDIDOS como antes.
  const archivo = path.join(a.abs, a.expandir.archivo);
  const barras = (x) => x.replace(/\\/g, '/');
  const extraidas = new Set(Object.keys(a.expandir.renombrar).map(barras));
  let listado = null;
  try {
    const { stdout } = await execFileP(TAR_LECTOR, ['-tf', path.basename(archivo)], { cwd: path.dirname(archivo), maxBuffer: 64 << 20 });
    listado = stdout.split(/\r?\n/).map((x) => barras(x.trim())).filter((x) => x && !x.endsWith('/'));
  } catch { listado = null; }
  const valiosas = (listado || []).filter((x) => !extraidas.has(x) && /^(doc|audiolibro|video|audio|comprimido)$/.test(claseDe(path.basename(x))));
  const restoEnCarpeta = (await fs.readdir(a.abs).catch(() => [])).filter((x) => x !== a.expandir.archivo);
  if (listado && !valiosas.length) {
    await fs.rm(archivo, { force: true });
    if (!restoEnCarpeta.length) await fs.rmdir(a.abs).catch(() => {});
    return { borrado: a.expandir.archivo };
  }
  const guardado = await destinoLibre(path.join(dirScout, CARPETA_EXPANDIDOS, ...(a.rel || path.basename(a.abs)).split('/')));
  await fs.mkdir(path.dirname(guardado), { recursive: true });
  await moverArbol(a.abs, guardado);
  return { guardado };
}

/**
 * La `_guia.json` de una unidad clasificada: el bloque `scout` (qué es y por qué) para los scouts y la ingesta del
 * futuro. Lo de biblioteca va con `accion:'normal'` (la ingesta lo trata como sin guía); lo demás con 'omitir'.
 * Una guía previa que no sea de SCOUT (del usuario o del agente) no se toca.
 */
/**
 * Aviso para la ingesta (usuario, 5-dic): «esta colección/obra ya existe; comprobar con el Fichero si alguno de los
 * libros que le faltan está aquí». Los repetidos no hay que tocarlos: el duplicado por hash se elimina solo al ingerir.
 */
function avisoParaLaIngesta(c) {
  if (c.datos?.materia_cdu) {
    return `Caja de libros de «${c.datos.materia}» (CDU ${c.datos.materia_cdu}): pista ORIENTATIVA. Revisar cada libro y afinar`
      + ' su CDU dentro de la materia (p. ej. ecuaciones ordinarias / en derivadas parciales); lo que no sea de la materia'
      + ' (una biografía, un libro de otra cosa) conserva la suya. No es una colección.';
  }
  const eb = c.datos?.en_biblioteca;
  if (!eb) return undefined;
  const que = c.datos.coleccion ? `La colección «${eb.nombre}»` : `La obra «${eb.titulo}»`;
  const cuantos = c.datos.coleccion ? `${eb.miembros} libro(s)` : `${eb.tomos_catalogados} tomo(s)`;
  const nuevos = (eb.nuevos || eb.completan || []).length;
  return `${que} YA EXISTE en la biblioteca (${cuantos}). Comprobar con el Fichero qué le falta y si está aquí`
    + ` (SCOUT ve ${nuevos} fichero(s) que no casan con lo catalogado). Los duplicados por hash se eliminan solos al ingerir.`;
}

export async function escribirGuiaScout(dir, a) {
  const ruta = path.join(dir, NOMBRE_GUIA);
  let previa = null;
  try { previa = JSON.parse(await fs.readFile(ruta, 'utf8')); } catch { /* no había */ }
  if (previa && previa.perfil?.origen && previa.perfil.origen !== 'scout') return false;
  const c = a.cat;
  const deBiblioteca = DE_BIBLIOTECA.has(c.tipo) || (c.tipo === 'indefinido' && DE_BIBLIOTECA.has(c.candidatos[0]?.tipo));
  const limpio = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)));
  // `c.guia` = lo que SCOUT ya sabe de la unidad y la ingesta debe aprovechar: una obra en tomos (accion 'obra' +
  // perfil.obra), la cabecera de una revista con su ISSN y su periodo. Sin él, la guía solo informa.
  const guia = {
    accion: deBiblioteca ? (c.guia?.accion || 'normal') : 'omitir',
    ...(deBiblioteca && c.guia?.alcance ? { alcance: c.guia.alcance } : {}),
    perfil: { ...(deBiblioteca ? c.guia?.perfil : null), origen: 'scout' },
    scout: limpio({
      version: 2,
      fecha: new Date().toISOString().slice(0, 10),
      categoria: c.tipo,
      carpeta: CATEGORIAS[c.tipo],
      bandeja: c.via ? BANDEJAS[c.via] : undefined,
      conclusion: c.conclusion,
      aviso: avisoParaLaIngesta(c),
      confianza: c.confianza,
      candidatos: c.candidatos,
      indicios: c.indicios,
      datos: limpio(c.datos),
      origen: limpio({ ruta: a.rel || '(raíz)', ficheros: a.ficheros }),
      // Lo que traían las notas del ripeo con información (técnica, sinopsis): el fichero se retira, el texto queda aquí.
      notas: (a.notas || []).filter((x) => x.tipo === 'informativa').map((x) => ({ fichero: x.fichero, texto: x.texto })),
    }),
  };
  await fs.writeFile(ruta, JSON.stringify(guia, null, 2), 'utf8');
  return true;
}
