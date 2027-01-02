import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rutaCatalogo, SEGMENTO_DE_TIPO, SEGMENTOS_TIPO, sanitizarSegmento } from '../utils/rutas.js';
import { conectarDB } from '../database.js';
import { nsfwAlEntrar } from '../utils/nsfw-herencia.js';
import { arbolCDU } from '../utils/cdu-arbol.js';
import { aMARCXML } from '../marc21.js';
import { timeoutPoppler } from '../utils/timeout-poppler.js';
import { normalizarPermisos } from '../utils/permisos.js'; // el árbol debe quedar legible para el backup
import { anotarMovimiento } from '../utils/diario-movimientos.js'; // que la copia replique el mv, no recopie

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..', '..');
export const DIR_CDU = (() => {
    const v = process.env.PATH_CDU || 'CDU';
    return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
})();

// Extensiones del archivo "original" del recurso (no las imágenes/sidecars que generamos).
// Formatos que cuentan como «el fichero original» de un documento. OJO con recortarla: de aquí come
// `archivoOriginal`, y si un formato falta, el documento se declara SIN FICHERO con el fichero delante —
// reparar-portadas daba 24 libros .chm por «irreparables» teniendo su .chm en la carpeta. Faltaban además
// .cbz/.azw3/.cb7/.docx (la misma lista estrecha que ha dado guerra por todo el proyecto).
export const EXT_DOC = ['.epub', '.pdf', '.mobi', '.azw', '.azw3', '.fb2', '.cbr', '.cbz', '.cb7', '.djvu', '.djv', '.chm', '.docx', '.doc', '.zip', '.rar'];
// Marcador de ÁRBOL PRESERVADO (transmedia/audiolibro): un fichero .ruta_fija en la raíz de un árbol lo
// protege ENTERO de Integridad/Conformador (no se poda, recicla ni reubica). Los documentos llevan además
// `ruta_fija:true`. Se escribe al copiar el árbol en la ingesta transmedia.
export const MARCA_RUTA_FIJA = '.ruta_fija';

// Zonas "aparcadas" donde puede sobrevivir un original que desapareció de su carpeta CDU.
// NO incluye el Inbox (zona viva: la vigila el watcher) ni el árbol CDU.
const resolverZona = (envVar, def) => {
    const v = process.env[envVar] || def;
    return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
};
const ZONAS_RESPALDO = [
    resolverZona('PATH_REINTENTOS', 'Reintentos'),
    resolverZona('PATH_CUARENTENA', 'Cuarentena'),
];

// Índice cacheado nombreBase → rutaAbsoluta de las zonas de respaldo. Se reconstruye cada
// INDICE_TTL_MS (la restauración COPIA, no mueve, así que el índice no se invalida en la pasada).
const INDICE_TTL_MS = 5 * 60 * 1000;
let _indiceRespaldo = null;
let _indiceTS = 0;

async function indexarDir(raiz, indice) {
    let entradas;
    try { entradas = await fs.readdir(raiz, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
        const ruta = path.join(raiz, e.name);
        if (e.isDirectory()) { await indexarDir(ruta, indice); continue; }
        if (!EXT_DOC.includes(path.extname(e.name).toLowerCase())) continue;
        if (!indice.has(e.name)) indice.set(e.name, ruta); // gana la primera zona (prioridad por orden)
    }
}

async function indiceRespaldo() {
    if (_indiceRespaldo && Date.now() - _indiceTS < INDICE_TTL_MS) return _indiceRespaldo;
    const idx = new Map();
    for (const dir of ZONAS_RESPALDO) await indexarDir(dir, idx);
    _indiceRespaldo = idx;
    _indiceTS = Date.now();
    return idx;
}

/**
 * Si a la carpeta le falta el fichero original, lo localiza por nombre en las zonas de respaldo
 * y lo copia de vuelta (NO destructivo: temporal → verifica tamaño → rename; deja el respaldo
 * intacto). Devuelve { origen, bytes } si restauró algo, o null.
 *
 * @param carpeta  carpeta CDU del documento
 * @param nombres  nombres candidatos del original (doc.nombre_archivo + archivos_originales)
 */
export async function restaurarOriginalSiFalta(carpeta, nombres) {
    const cands = (nombres || []).filter(Boolean);
    if (!cands.length) return null;
    const idx = await indiceRespaldo();
    const origen = cands.map(n => idx.get(n)).find(Boolean);
    if (!origen) return null;

    const st = await fs.stat(origen).catch(() => null);
    if (!st || st.size <= 0) return null;

    const destino = path.join(carpeta, path.basename(origen));
    const tmp = path.join(carpeta, `.tmp-restore-${Date.now()}-${path.basename(origen)}`);
    try {
        await fs.copyFile(origen, tmp);
        const stTmp = await fs.stat(tmp);
        if (stTmp.size !== st.size) { await fs.rm(tmp, { force: true }).catch(() => {}); return null; }
        await fs.rename(tmp, destino);
        return { origen, bytes: st.size };
    } catch {
        await fs.rm(tmp, { force: true }).catch(() => {});
        return null;
    }
}

/** Carpeta del recurso en el árbol CDU. Usa ruta_base si existe; si no, la re-deriva. */
export function carpetaDeDoc(doc) {
    if (doc.ruta_base && doc.ruta_base.startsWith('/recursos/')) {
        const rel = doc.ruta_base.slice('/recursos/'.length).split('/');
        return path.join(DIR_CDU, ...rel);
    }
    const rc = rutaCatalogo({ cdu: doc.cdu, tipo_recurso: doc.tipo_recurso, isbn: doc.isbn, issn: doc.issn, id: doc._id, año_edicion: doc.año_edicion, mes_publicacion: doc.mes_publicacion, titulo: doc.titulo, obra: doc.obra ? (doc.isbn_obra || doc.obra_titulo || String(doc.obra)) : null, volumen_numero: doc.volumen_numero });
    return path.join(DIR_CDU, rc.relativa);
}

/** Base web (/recursos/...) de la carpeta del recurso, para construir rutas de imagen. */
export function webDeDoc(doc) {
    if (doc.ruta_base) return doc.ruta_base;
    return rutaCatalogo({ cdu: doc.cdu, tipo_recurso: doc.tipo_recurso, isbn: doc.isbn, issn: doc.issn, id: doc._id, año_edicion: doc.año_edicion, mes_publicacion: doc.mes_publicacion, titulo: doc.titulo, obra: doc.obra ? (doc.isbn_obra || doc.obra_titulo || String(doc.obra)) : null, volumen_numero: doc.volumen_numero }).web;
}

/** ¿Existe la carpeta del recurso en ESTA máquina? (Los ficheros viven donde corre la app —
 *  el NAS. Si no existe, no debemos sellar el documento: lo hará la máquina que sí los tiene.) */
export async function carpetaExiste(carpeta) {
    return fs.access(carpeta).then(() => true).catch(() => false);
}

/** Ruta absoluta del archivo original (epub/pdf/...) dentro de la carpeta, o null. */
/**
 * El nombre REAL en el disco de `nombre` dentro de `entradas`: el exacto o, si no, el que coincide tras normalizar
 * Unicode (NFC). Un mismo nombre puede estar escrito de dos formas —«й» compuesta (1 carácter) o «и» + acento (2)—
 * según por dónde llegó el fichero (Mac, Synology…): se ven iguales pero NO son iguales al compararlas, y el
 * fichero no aparecía (medido: «10 Древнегреческий язык…Часть 2.djvu», 52 caracteres en la BD y 54 en el disco).
 */
export function nombreEnDisco(entradas, nombre) {
    if (!nombre) return null;
    if (entradas.includes(nombre)) return nombre;
    const n = String(nombre).normalize('NFC');
    return entradas.find((e) => e.normalize('NFC') === n) || null;
}

export async function archivoOriginal(carpeta, nombrePreferido = null) {
    let entradas;
    try { entradas = await fs.readdir(carpeta); } catch { return null; }
    const docs = entradas.filter(n => EXT_DOC.includes(path.extname(n).toLowerCase()));
    // Si se conoce el nombre del fichero del documento, se PREFIERE (también con otra forma Unicode). Imprescindible
    // cuando VARIOS documentos comparten carpeta (una colección donde 20 libros cuelgan de la misma): sin esto se
    // cogería el 1.º de la carpeta y se sacaría la portada —o las páginas— del libro EQUIVOCADO.
    if (nombrePreferido) {
        const real = nombreEnDisco(entradas, path.basename(String(nombrePreferido)));
        if (real && EXT_DOC.includes(path.extname(real).toLowerCase())) return path.join(carpeta, real);
        // No está: si hay OTROS documentos en la carpeta, no se coge uno al azar (sería de otro libro: el DjVu ruso
        // abría «01 Teach Yourself Ancient Greek.pdf»). Solo si hay UNO, que ha de ser el suyo con otro nombre.
        if (docs.length !== 1) return null;
    }
    return docs.length ? path.join(carpeta, docs[0]) : null;
}

/** Número de páginas de un PDF vía pdfinfo (poppler), o null si no está disponible. */
export async function numeroPaginasPdf(ruta) {
    try {
        const { stdout } = await execFileP('pdfinfo', [ruta], { timeout: await timeoutPoppler(ruta) });
        const m = stdout.match(/Pages:\s*(\d+)/i);
        return m ? Number(m[1]) : null;
    } catch {
        return null;
    }
}

/** Escribe un buffer de imagen en la carpeta con un nombre libre y devuelve { archivo, web }. */
export async function escribirImagen(carpeta, web, buffer, nombreBase) {
    // La extensión, por los BYTES reales, no fija: la portada de un cómic reducida sale en PNG (gris), no en
    // JPEG. Servir PNG con nombre .jpg hace que el estático lo etiquete como image/jpeg — los navegadores lo
    // pintan igual (olfatean), pero medir la imagen o el MARC podían tropezar. PNG → png; si no, jpg.
    const ext = buffer && buffer.length > 3 && buffer[0] === 0x89 && buffer[1] === 0x50 ? 'png' : 'jpg';
    let nombre = `${nombreBase}.${ext}`;
    let i = 1;
    // Evita pisar un sidecar existente.
    // eslint-disable-next-line no-await-in-loop
    while (await fs.access(path.join(carpeta, nombre)).then(() => true).catch(() => false)) {
        nombre = `${nombreBase}-${++i}.${ext}`;
    }
    await fs.writeFile(path.join(carpeta, nombre), buffer);
    return { archivo: path.join(carpeta, nombre), web: `${web}/${nombre}` };
}

/**
 * Mueve una carpeta CDU de forma transaccional.
 *
 * Estrategia:
 *   1. Intenta fs.rename (atómico en el mismo sistema de ficheros, sin estado intermedio).
 *   2. Si el SO devuelve EXDEV (volúmenes distintos), usa el camino seguro:
 *      a. Copia cada archivo al destino.
 *      b. Verifica que el tamaño del destino coincide exactamente con el origen.
 *      c. Verifica que los archivos referenciados por la BD (portada + imágenes) están presentes.
 *      d. Solo si TODO es correcto, elimina la carpeta origen.
 *
 * @param {string}   origen          - Ruta absoluta de la carpeta actual.
 * @param {string}   destino         - Ruta absoluta de la carpeta destino (no debe existir).
 * @param {string[]} archivosEnBD    - Lista de basenames referenciados en MongoDB (portada, imágenes).
 *                                    Se usan para la verificación de integridad en el paso (c).
 */
export async function moverCarpetaConVerificacion(origen, destino, archivosEnBD = []) {
    // Asegurar que el padre del destino existe.
    await fs.mkdir(path.dirname(destino), { recursive: true });

    // ── Intento 1: rename atómico (no hay estado intermedio que verificar) ─────────────────
    try {
        await fs.rename(origen, destino);
        // Un `rename` conserva EL MODO del directorio original. Si venía de fuera con permisos restrictivos,
        // los arrastra por todo el árbol CDU y una copia de seguridad con otro usuario lo salta en silencio.
        await normalizarPermisos(destino);
        // Se anota para que la COPIA DE SEGURIDAD lo replique con un `mv` (gratis) en vez de retransferir el
        // documento entero: rsync no distingue un movimiento de un borrado + un alta. Ver diario-movimientos.js.
        await anotarMovimiento(DIR_CDU, origen, destino);
        return; // atómico: si no lanzó, el movimiento está completo y correcto
    } catch (e) {
        if (e.code !== 'EXDEV') throw e; // solo EXDEV nos empuja al camino largo
    }

    // ── Intento 2: copia + verificación + borrado (cross-device) ─────────────────────────
    await fs.mkdir(destino, { recursive: true });
    const archivos = await fs.readdir(origen);

    // a) Copiar RECURSIVO (fs.cp): un `copyFile` por entrada fallaba con SUBCARPETAS (material adjunto: código,
    //    datasets…), que quedaban SIN copiar → se perdían al borrar el origen. fs.cp se lleva el árbol entero.
    await fs.cp(origen, destino, { recursive: true, force: true });

    // b) Verificar tamaños (solo FICHEROS de primer nivel: el tamaño de la ENTRADA de un directorio no es
    //    comparable y daría un falso fallo; el contenido de los subárboles lo garantiza fs.cp).
    for (const archivo of archivos) {
        const stOrig = await fs.stat(path.join(origen, archivo));
        if (stOrig.isDirectory()) continue;
        const stDest = await fs.stat(path.join(destino, archivo));
        if (stOrig.size !== stDest.size) {
            await fs.rm(destino, { recursive: true, force: true });
            throw new Error(
                `Verificación fallida al mover "${archivo}": ` +
                `tamaño origen ${stOrig.size} B ≠ destino ${stDest.size} B. ` +
                `Carpeta origen conservada en "${origen}".`
            );
        }
    }

    // c) Verificar que todos los archivos enlazados en la BD están en el destino
    const nombresDestino = new Set(archivos);
    const faltantes = archivosEnBD.filter(n => n && !nombresDestino.has(n));
    if (faltantes.length) {
        await fs.rm(destino, { recursive: true, force: true });
        throw new Error(
            `Verificación fallida: archivos referenciados en BD no encontrados en destino: ` +
            `${faltantes.join(', ')}. Carpeta origen conservada en "${origen}".`
        );
    }

    // d) Permisos: `fs.cp` preserva el modo del origen (ver el `rename` de arriba, mismo motivo).
    await normalizarPermisos(destino);

    // e) Todo correcto: borrar origen
    await fs.rm(origen, { recursive: true, force: true });

    // f) Anotar el movimiento para la copia de seguridad (ver la rama del `rename`, mismo motivo).
    await anotarMovimiento(DIR_CDU, origen, destino);
}

const union = (a, b, clave) => {
    const out = [...(a || [])];
    for (const x of (b || [])) if (!out.some(y => (clave ? y[clave] === x[clave] : y === x))) out.push(x);
    return out;
};

/**
 * Reubica FÍSICAMENTE la carpeta de un documento al árbol de una CDU DADA (no la recalcula) y devuelve los
 * campos a actualizar en Mongo. Es la misma cirugía de ruta que la tarea `re-clasificar-cdu`, extraída para
 * poder reutilizarla cuando el usuario cambia la CDU A MANO en la ficha (su valor manda).
 *   · nuevaCdu vacía o igual a la actual → null (nada que hacer).
 *   · tomo de obra (doc.obra) → solo BD (su ruta va por <cdu>/obras/… y esta cirugía no la contempla).
 *   · sin carpeta en disco, o el destino ya existe (colisión) → actualiza solo la BD, sin mover, con aviso.
 * Devuelve { set:{ cdu, ruta_base, portada?, imagenes? }, alertas:[...] } o null.
 */
/**
 * ¿Está la carpeta del documento DONDE DICE SU FICHA? (árbol de su CDU y segmento de su tipo). Los documentos de
 * árbol preservado (miembros de una colección transmedia/audiolibros/software) y los tomos de obra viven, a
 * propósito, en la carpeta de su colección u obra: para ellos siempre es «sí».
 */
export function carpetaReflejaFicha(doc) {
    if (!doc?.ruta_base || !doc.cdu) return true;
    if (doc.ruta_fija && (doc.coleccion || doc.naturaleza === 'audiolibro' || doc.naturaleza === 'software')) return true;
    // Un miembro de un ÁRBOL PRESERVADO (audiolibros / transmedia / software) sigue siéndolo aunque haya perdido su
    // colección: reorganizar-colecciones (2-oct) desligó 294 miembros de TXtras de colecciones-cajón, y sin esta
    // regla recolocar-por-cdu los habría sacado del árbol, uno por CDU. (Un libro suelto con material también lleva
    // ruta_fija, pero vive en «…/libros/…»: ese sí se recoloca.)
    if (doc.ruta_fija && /\/(?:audiolibros|transmedia|software)\//.test(String(doc.ruta_base))) return true;
    if (doc.obra) return true;
    const ruta = String(doc.ruta_base);
    if (!ruta.startsWith('/recursos/' + arbolCDU(doc.cdu).segmentos.join('/') + '/')) return false;
    const tipoSeg = doc.tipo_recurso === 'revista' ? 'revistas' : doc.tipo_recurso === 'libro' ? 'libros' : null;
    const otro = tipoSeg === 'libros' ? '/revistas/' : tipoSeg === 'revistas' ? '/libros/' : null;
    return !(otro && ruta.includes(otro));
}

/** Mueve la carpeta al árbol que dice su ficha si no está allí (con sufijo si el destino es de otro). null si ya está. */
export async function recolocarSegunCdu(doc) {
    if (carpetaReflejaFicha(doc)) return null;
    return reubicarPorCdu(doc, doc.cdu, { recolocar: true });
}

// Caracteres que rompen la URL de /recursos (# = fragmento, % = escape, control). Ver `sanearNombres`.
const RE_SEGMENTO_ROTO = new RegExp('[#%\\u0000-\\u001f]');

/**
 * @param {object} [opciones]
 * @param {boolean} [opciones.recolocar]  la CDU no cambia: solo llevar la carpeta a donde dice la ficha
 * @param {boolean} [opciones.sanearNombres]  además, los tramos de la ruta con «#», «%» o caracteres de control se
 *   sanean (`sanitizarSegmento`). Lo usa sanear-catalogo (encargo 21, V-4): antes movía la carpeta por su cuenta y
 *   solo corregía UNA ficha, dejando a las que la compartían, a las anidadas y a las pistas apuntando a nada.
 */
export async function reubicarPorCdu(doc, nuevaCdu, { recolocar = false, sanearNombres = false } = {}) {
    const destinoCdu = String(nuevaCdu || '').trim();
    // recolocar: la CDU no cambia, pero la carpeta NO está en su árbol (lo dejaron así las colisiones antiguas de
    // re-clasificar-cdu, que cambiaban la CDU en BD sin mover los ficheros) → se mueve a donde dice la ficha.
    if (!destinoCdu || (destinoCdu === doc.cdu && !recolocar)) return null;
    // ÁRBOL PRESERVADO DE UNA COLECCIÓN (transmedia / audiolibro / software): su rama la define la COLECCIÓN,
    // compartida por todos los miembros → se actualiza la CDU en la BD pero NO se mueve la carpeta.
    // PERO un LIBRO SUELTO con material adjunto también lleva `ruta_fija` (para que Integridad no pode el
    // material), y ESE sí debe reubicarse al cambiar su CDU: el `rename` de más abajo se lleva la carpeta
    // ENTERA —el libro Y su material— a la rama nueva. Si lo saltáramos, cambiar la CDU dejaría la carpeta (con
    // sus adjuntos) huérfana en la rama vieja. Se distingue por pertenecer a una colección o ser de esas
    // naturalezas; un libro-con-material no tiene colección.
    // (12-oct) También el miembro de un árbol preservado que ya no tiene colección (TXtras tras reorganizar-colecciones):
    // se reconoce por su ruta, «…/audiolibros|transmedia|software/…»; un libro con material vive en «…/libros/…».
    const enArbolPreservado = doc.ruta_fija && /\/(?:audiolibros|transmedia|software)\//.test(String(doc.ruta_base || ''));
    if (doc.ruta_fija && (doc.coleccion || doc.naturaleza === 'audiolibro' || doc.naturaleza === 'software' || enArbolPreservado)) {
        return { set: { cdu: destinoCdu }, alertas: ['CDU actualizada en BD; documento de árbol preservado (colección): no se reubica la carpeta.'] };
    }
    if (doc.obra) {
        return { set: { cdu: destinoCdu }, alertas: ['CDU actualizada en BD; es tomo de obra: no se reubica la carpeta.'] };
    }

    const carpetaVieja = carpetaDeDoc(doc);
    const existeVieja = await carpetaExiste(carpetaVieja);

    // CARPETA COMPARTIDA: mover una carpeta la mueve ENTERA. Si otros documentos apuntan a la misma (el mismo libro
    // en varios ficheros —epub r1.0 y r1.1, djvu y pdf—, que comparten ISBN), moverla por uno arrastraría los
    // ficheros de los demás y los dejaría apuntando a una carpeta que ya no existe. Así que:
    //   · si TODOS los que la comparten van a esta misma CDU → se mueve entera y se actualizan TODOS;
    //   · si no → no se mueve (CDU solo en BD, con aviso); cuando los demás tengan la misma CDU, la tarea
    //     ubicar-segun-cdu del Conformador la moverá entera.
    const db = existeVieja ? await conectarDB() : null;
    const companeros = db
        ? await db.collection('biblioteca').find({ ruta_base: doc.ruta_base, _id: { $ne: doc._id } },
            { projection: { cdu: 1, portada: 1, imagenes: 1, audios: 1, textos: 1 } }).toArray()
        : [];
    if (companeros.length && !companeros.every((c) => String(c.cdu || '').trim() === destinoCdu)) {
        if (recolocar) return null;
        return { set: { cdu: destinoCdu }, carpetaNueva: null,
            alertas: [`CDU → "${destinoCdu}" (solo BD): la carpeta la comparten ${companeros.length} documento(s) más con otra CDU; se moverá entera cuando coincidan.`] };
    }

    // La ruta nueva sustituye SOLO la parte CDU (lo anterior a libros/revistas) por el árbol nuevo
    // <clase>/<division>/<cdu>, conservando tipo + resto (isbn/discriminador, o issn/año-mes en revistas).
    const rutaBaseVieja = webDeDoc(doc);
    const segsViejos = rutaBaseVieja.replace(/^\/recursos\//, '').split('/');
    const iTipo = segsViejos.findIndex(s => SEGMENTOS_TIPO.includes(s));
    let resto = iTipo >= 0 ? segsViejos.slice(iTipo) : segsViejos.slice(-2);
    // El segmento de TIPO también debe reflejar la ficha: un documento que era revista y se corrigió a libro seguía
    // en «…/revistas/…» (y al revés). La hoja (isbn/issn/id) se conserva…
    const tipoSeg = SEGMENTO_DE_TIPO[doc.tipo_recurso] || 'libros';
    if (SEGMENTOS_TIPO.includes(resto[0]) && resto[0] !== tipoSeg) {
        // …salvo al cruzar la frontera de las REVISTAS, cuya carpeta tiene otra forma (cabecera/año-mes): un preprint
        // de arXiv catalogado como revista vivía en «revistas/arXiv_math.QA_0202059 v1 7 Feb 2002»; como artículo va
        // a «articulos/<id>», la hoja que le daría la ingesta (10-nov).
        const cruza = resto[0] === 'revistas' || tipoSeg === 'revistas';
        resto = cruza
            ? rutaCatalogo({ cdu: destinoCdu, tipo_recurso: doc.tipo_recurso, isbn: doc.isbn, issn: doc.issn, id: doc._id, año_edicion: doc.año_edicion, mes_publicacion: doc.mes_publicacion, titulo: doc.titulo, clave_numero: doc.clave_numero })
                .segmentos.slice(arbolCDU(destinoCdu).segmentos.length)
            : [tipoSeg, ...resto.slice(1)];
    }
    // Solo los tramos ROTOS: sanear todos cambiaría también nombres válidos («O'Brien» → «O_Brien») y movería de más.
    if (sanearNombres) resto = resto.map((s) => (RE_SEGMENTO_ROTO.test(s) ? sanitizarSegmento(s) : s));
    let segsNuevos = [...arbolCDU(destinoCdu).segmentos, ...resto];
    let carpetaNueva = path.join(DIR_CDU, ...segsNuevos);

    // COLISIÓN: la carpeta destino ya existe porque OTRO documento vive ahí (el mismo libro en otro formato
    // —djvu y pdf comparten ISBN—, u otra edición con el mismo ISBN). Antes aquí se devolvía la ruta_base NUEVA
    // sin mover nada: el documento quedaba apuntando a la carpeta (y la portada) DEL OTRO. Ahora se aplica la
    // regla «1 documento ↔ 1 carpeta» de siempre (rutas.js · discriminador): carpeta propia con el sufijo del _id.
    // Si incluso esa existe, se cambia la CDU en BD pero la ruta NO se toca (sigue apuntando a sus ficheros).
    if (existeVieja && carpetaNueva !== carpetaVieja && await carpetaExiste(carpetaNueva)) {
        const hoja = segsNuevos[segsNuevos.length - 1];
        const conSufijo = [...segsNuevos.slice(0, -1), `${hoja}-${String(doc._id).slice(-6)}`];
        const alternativa = path.join(DIR_CDU, ...conSufijo);
        if (alternativa === carpetaVieja || !(await carpetaExiste(alternativa))) {
            segsNuevos = conSufijo;
            carpetaNueva = alternativa;
        } else {
            return { set: { cdu: destinoCdu }, carpetaNueva: null,
                alertas: [`CDU → "${destinoCdu}" (solo BD): la carpeta destino y su alternativa ya existen; los ficheros siguen en su sitio.`] };
        }
    }
    const rutaBaseNueva = '/recursos/' + segsNuevos.join('/');

    // Recalcular las rutas internas (portada/imágenes) que llevaban el prefijo viejo.
    const remap = (p) => (p && p.startsWith(rutaBaseVieja) ? rutaBaseNueva + p.slice(rutaBaseVieja.length) : p);
    // Pistas (`audios[]`) y lecturas/versiones (`textos[]`) también llevan la ruta de la carpeta: van con ella. Antes
    // solo se reescribían portada e imágenes, y un documento con audio que cambiaba de CDU se quedaba con las pistas
    // apuntando a la carpeta vieja (14-dic, al adjuntar el audio de Hot English a cada número de la revista). Muchos
    // llamadores no proyectan esos campos: si no vienen en `doc`, se leen aquí.
    const remapLista = (lista) => (Array.isArray(lista) && lista.length ? lista.map((x) => (x?.ruta ? { ...x, ruta: remap(x.ruta) } : x)) : null);
    let audiosDoc = doc.audios, textosDoc = doc.textos;
    if ((audiosDoc === undefined || textosDoc === undefined) && doc._id) {
        const dbLectura = await conectarDB();
        const full = await dbLectura.collection('biblioteca').findOne({ _id: doc._id }, { projection: { audios: 1, textos: 1 } }).catch(() => null);
        if (audiosDoc === undefined) audiosDoc = full?.audios;
        if (textosDoc === undefined) textosDoc = full?.textos;
    }
    const set = { cdu: destinoCdu, ruta_base: rutaBaseNueva };
    if (doc.portada) set.portada = remap(doc.portada);
    if (doc.imagenes?.length) set.imagenes = doc.imagenes.map(im => ({ ...im, ruta: remap(im.ruta) }));
    const audiosNuevos = remapLista(audiosDoc), textosNuevos = remapLista(textosDoc);
    if (audiosNuevos) set.audios = audiosNuevos;
    if (textosNuevos) set.textos = textosNuevos;

    // Sin carpeta en disco (p.ej. API fuera del NAS) o mismo destino → solo BD.
    // Recolocar sin carpeta en disco (p. ej. ejecutado fuera del NAS): no se toca NADA — cambiar solo la ruta en
    // BD dejaría la ficha apuntando a una carpeta vacía.
    if (recolocar && (!existeVieja || carpetaNueva === carpetaVieja)) return null;
    if (!existeVieja || carpetaNueva === carpetaVieja) {
        return { set, carpetaNueva: null, alertas: [`CDU → "${destinoCdu}" (solo BD${existeVieja ? '' : '; sin carpeta en disco'}).`] };
    }

    const archivosEnBD = [
        doc.portada ? path.basename(doc.portada) : null,
        ...(doc.imagenes || []).map(im => path.basename(im.ruta)),
    ].filter(Boolean);
    for (const c of companeros) {
        if (c.portada) archivosEnBD.push(path.basename(c.portada));
        for (const im of (c.imagenes || [])) archivosEnBD.push(path.basename(im.ruta));
    }
    // Los que viven DENTRO de esta carpeta (una subcarpeta suya: «…/revistas/1699-7913/2015-02» dentro de
    // «…/revistas/1699-7913»). El rename se los lleva también, así que sus rutas tienen que cambiar con ella. Antes
    // solo se actualizaban los que tenían la MISMA carpeta y los anidados quedaban apuntando a la ruta vieja
    // (incidente del 1-oct, «Historia de Iberia Vieja» feb. 2015; reparación: scripts/reparar-carpetas-anidadas.js).
    const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const anidados = await db.collection('biblioteca').find(
        { ruta_base: { $regex: `^${escaparRegex(rutaBaseVieja)}/` } },
        { projection: { ruta_base: 1, portada: 1, imagenes: 1, audios: 1, textos: 1 } }).toArray();

    await moverCarpetaConVerificacion(carpetaVieja, carpetaNueva, archivosEnBD);
    // Los que compartían la carpeta van con ella: su ruta, su portada y sus imágenes, al sitio nuevo.
    for (const c of companeros) {
        const cs = { ruta_base: rutaBaseNueva, fecha_actualizacion: new Date() };
        if (c.portada) cs.portada = remap(c.portada);
        if (c.imagenes?.length) cs.imagenes = c.imagenes.map((im) => ({ ...im, ruta: remap(im.ruta) }));
        if (remapLista(c.audios)) cs.audios = remapLista(c.audios);
        if (remapLista(c.textos)) cs.textos = remapLista(c.textos);
        await db.collection('biblioteca').updateOne({ _id: c._id }, { $set: cs });
    }
    for (const a of anidados) {
        const as = { ruta_base: remap(a.ruta_base), fecha_actualizacion: new Date() };
        if (a.portada) as.portada = remap(a.portada);
        if (a.imagenes?.length) as.imagenes = a.imagenes.map((im) => ({ ...im, ruta: remap(im.ruta) }));
        if (remapLista(a.audios)) as.audios = remapLista(a.audios);
        if (remapLista(a.textos)) as.textos = remapLista(a.textos);
        await db.collection('biblioteca').updateOne({ _id: a._id }, {
            $set: as,
            $push: { alertas_agente: `Carpeta movida junto con la de otro documento, en la que vivía: «${a.ruta_base}» → «${as.ruta_base}».` },
        });
    }
    const extra = companeros.length ? ` (con los ${companeros.length} documento(s) que la comparten)` : '';
    return { set, carpetaNueva, alertas: [`CDU → "${destinoCdu}"; ficheros movidos a "${segsNuevos.join('/')}"${extra}.`] };
}

/**
 * Aplica un 'cambio' producido por una tarea: actualiza MongoDB y mantiene el registro.json/
 * .marc.xml de la carpeta en sincronía (reutilizando sus nombres ya resueltos, sin tocar Mongo
 * para los ObjectId). cambio = { set?, imagenesNuevas?, alertas? }.
 */
export async function aplicarCambio(coleccion, doc, carpeta, cambio) {
    const set = { ...(cambio.set || {}) };

    if (cambio.imagenesNuevas && cambio.imagenesNuevas.length) {
        set.imagenes = union(doc.imagenes, cambio.imagenesNuevas, 'ruta');
    }
    if (cambio.alertas && cambio.alertas.length) {
        set.alertas_agente = union(doc.alertas_agente, cambio.alertas);
    }
    if (Object.keys(set).length === 0) return;

    set.fecha_actualizacion = new Date();
    // Una tarea que le encuentra la obra o la colección y ésta está marcada para adultos: el doc entra marcado
    // (encargo 31, AF-3; utils/nsfw-herencia.js — solo si no estaba ya en ella).
    if (coleccion.collectionName === 'biblioteca') await nsfwAlEntrar(await conectarDB(), doc._id, set);
    await coleccion.updateOne({ _id: doc._id }, { $set: set });

    // Sincroniza el registro en disco (si existe), partiendo de su versión con nombres legibles.
    try {
        const p = path.join(carpeta, 'registro.json');
        const actual = JSON.parse(await fs.readFile(p, 'utf8'));
        const fusionado = { ...actual, ...set };
        delete fusionado.fecha_actualizacion;
        await fs.writeFile(p, JSON.stringify(fusionado, null, 2), 'utf8');
        await fs.writeFile(path.join(carpeta, 'registro.marc.xml'), aMARCXML(fusionado), 'utf8');
    } catch { /* sin registro.json en disco: el de Mongo ya quedó actualizado */ }
}
