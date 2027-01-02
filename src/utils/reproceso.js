/**
 * Acciones de un documento desde la ficha del panel que retiran su carpeta del árbol CDU:
 *   · reprocesarDocumento — lo DEVUELVE al Inbox para re-catalogarlo de cero.
 *   · eliminarDocumento   — lo BORRA del catálogo (sin re-ingestar).
 *
 * Ambas: borran el documento de Mongo, lo desvinculan del inventario de su cabecera/colección y de su
 * obra, y RECICLAN su carpeta CDU entera (sidecars, imágenes, registro.json/.marc.xml y el original) a la
 * Papelera — "nunca borrar": es recuperable. reprocesar copia ANTES el original al Inbox (y el Vigilante,
 * si está ACTIVO, lo vuelve a catalogar; si no, espera ahí).
 */
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import AdmZip from 'adm-zip';
import { carpetaDeDoc, EXT_DOC, MARCA_RUTA_FIJA } from '../mantenimiento/util-mantenimiento.js';
import { reciclar, reciclarCarpeta } from './papelera.js';
import { desindexarDoc } from './indice-busqueda.js';
import { otroDocEnCarpeta } from './carpeta-en-uso.js';
import { recontarRefsDeDocs } from './recuentos-entidades.js';
import { esImagenDeUsuario } from './origen-imagen.js';
import { escribirGuia } from './guia-ingesta.js'; // folder-drop «libro-material» (el material viaja al reprocesar)
import { marcarFichasDeDocumentoEliminado } from './fichas-lectura.js'; // S-1: las fichas de lectura se conservan

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..', '..');
const resolver = (p, def) => { const v = p || def; return path.isAbsolute(v) ? v : path.resolve(RAIZ, v); };
const DIR_INBOX = resolver(process.env.PATH_INBOX, 'Inbox');

const existe = (p) => fs.access(p).then(() => true).catch(() => false);

/**
 * Recicla la carpeta CDU del doc y DESPUÉS lo borra de la base, lo saca del inventario de su colección y de su
 * obra. En ese orden (encargo 13 de BiblioLud, M-1 bis): antes se borraba la ficha primero y, si la Papelera no
 * admitía la carpeta, quedaba una carpeta sin ficha que nada nombraba. Ahora, si la carpeta no sale, la ficha se
 * queda como estaba y se contesta `ok:false`.
 * @returns {Promise<{ok:boolean, reciclada?:boolean, motivo?:string}>}
 */
async function desvincularYReciclar(db, doc, etiqueta, { vuelveConSuId = false } = {}) {
    const carpeta = carpetaDeDoc(doc);

    // NO reciclar la carpeta si OTRO documento sigue apuntando a ella: es una carpeta COMPARTIDA por colisión
    // de ruta_base (varios docs, misma carpeta). Reciclarla se llevaría los ficheros de los demás a la Papelera
    // — y al reprocesar el siguiente su fichero ya no estaría. Se recicla solo cuando la deja el ÚLTIMO doc
    // (para entonces los ficheros de todos ya se copiaron al Inbox, así que no se pierde nada). Esto además
    // hace SEGURO el botón «Reprocesar» del panel sobre una carpeta compartida, que antes no lo era.
    // También si otro vive DENTRO (carpeta anidada): reciclarla se llevaría la suya (utils/carpeta-en-uso.js).
    let reciclada = false;
    let ficherosReciclados = 0;
    const otro = await otroDocEnCarpeta(db, doc.ruta_base, [doc._id]);
    if (!doc.ruta_base) {
        // Sin `ruta_base` la carpeta se CALCULA por su CDU y puede ser la de otra ficha: no se recicla nada.
        console.log('  ↔ la ficha no tiene carpeta registrada (ruta_base): NO se recicla ninguna carpeta.');
    } else if (otro) {
        console.log(`  ↔ otros documentos viven en esta carpeta o dentro de ella («${otro.titulo}»): NO se recicla.`);
        // Pero SUS ficheros (el principal y sus versiones) no deben quedarse en ella sin ficha que los nombre (P-18):
        // van a la Papelera los que ninguna otra ficha de la carpeta nombra. Si la Papelera no los admite, se
        // contesta ok:false y la ficha se queda.
        const propios = await ficherosPropiosEnCompartida(db, doc, carpeta);
        if (propios.length) {
            await reciclar(propios, `${etiqueta}-${String(doc._id).slice(-6)}`).catch(() => null);
            const siguen = [];
            for (const f of propios) if (await existe(f)) siguen.push(path.basename(f));
            if (siguen.length) return { ok: false, motivo: `la Papelera no admitió ${siguen.join(', ')} (carpeta compartida): no se ha borrado la ficha` };
            ficherosReciclados = propios.length;
        }
    } else if (carpeta && (await existe(carpeta))) {
        reciclada = !!(await reciclarCarpeta(carpeta, etiqueta, path.basename(path.dirname(carpeta))));
        if (!reciclada && (await existe(carpeta))) {
            return { ok: false, motivo: 'la Papelera no admitió la carpeta del documento: no se ha borrado la ficha ni se ha tocado nada' };
        }
    }

    // El título que tenía, para sus fichas de lectura (S-1): quien llama no siempre lo proyecta.
    const titulo = vuelveConSuId ? null
        : (doc.titulo ?? (await db.collection('biblioteca').findOne({ _id: doc._id }, { projection: { titulo: 1 } }).catch(() => null))?.titulo);
    // Su colección, para recontar sus miembros (AE-11): quien llama no siempre la proyecta.
    const coleccionDelDoc = doc.coleccion !== undefined ? doc.coleccion
        : (await db.collection('biblioteca').findOne({ _id: doc._id }, { projection: { coleccion: 1 } }).catch(() => null))?.coleccion;
    await db.collection('biblioteca').deleteOne({ _id: doc._id });
    await desindexarDoc(doc._id);   // quitar del índice de búsqueda (re-ingesta lo re-añade)
    await recontarRefsDeDocs(db, { ...doc, coleccion: coleccionDelDoc }); // (+ su colección, AE-11) sus autores/editorial tienen un libro menos (utils/recuentos-entidades.js)
    // Fuera de las SELECCIONES (P-6): la seguían contando. No si vuelve con su mismo _id (reproceso conservador: al
    // re-catalogarse sigue en ellas). Las fichas de lectura del documento SE CONSERVAN (decisión del propietario,
    // encargo 18 S-1) y dicen que su documento se eliminó, con el título que tenía; al reprocesar no cambia nada.
    if (!vuelveConSuId) {
        await db.collection('selecciones').updateMany({ docs: doc._id }, { $pull: { docs: doc._id } }).catch(() => {});
        await marcarFichasDeDocumentoEliminado(db, { _id: doc._id, titulo });
    }

    // Quitar de la cabecera/colección (números) y recalcular su recuento.
    if (doc.coleccion) {
        const col = db.collection('colecciones');
        await col.updateOne({ _id: doc.coleccion }, { $pull: { numeros: { _id: doc._id }, numeros_sin_fecha: doc._id } });
        const cab = await col.findOne({ _id: doc.coleccion });
        if (cab) await col.updateOne({ _id: doc.coleccion }, { $set: {
            numeros_presentes: (cab.numeros || []).length,
            revision_requerida: (cab.numeros_sin_fecha || []).length > 0,
        } });
    }

    // Quitar de la obra multivolumen: el hueco del tomo queda como "falta" (_id:null); recalcular.
    if (doc.obra) {
        const col = db.collection('obras');
        const obra = await col.findOne({ _id: doc.obra });
        if (obra) {
            const volumenes = (obra.volumenes || []).map(v => (v && String(v._id) === String(doc._id)) ? { ...v, _id: null } : v);
            const sin = (obra.volumenes_sin_numero || []).filter(id => String(id) !== String(doc._id));
            const presentes = volumenes.filter(v => v && v._id).length;
            const maxNum = obra.total_volumenes || volumenes.length;
            await col.updateOne({ _id: doc.obra }, { $set: {
                volumenes, volumenes_sin_numero: sin, volumenes_presentes: presentes,
                completa: presentes === maxNum && sin.length === 0, fecha_actualizacion: new Date(),
            } });
        }
    }
    return { ok: true, reciclada, ...(otro && doc.ruta_base ? { compartida: true, ficheros_reciclados: ficherosReciclados } : {}) };
}

/**
 * Ficheros de `doc` (principal + versiones) en una carpeta COMPARTIDA que ninguna otra ficha de esa carpeta nombra
 * (como principal o versión). Son los que se quedarían sin dueño al borrar la ficha.
 */
async function ficherosPropiosEnCompartida(db, doc, carpeta) {
    if (!carpeta) return [];
    const mios = [doc.nombre_archivo, ...(doc.versiones || []).map((v) => v?.nombre_archivo)].filter(Boolean);
    if (!mios.length) return [];
    const otros = await db.collection('biblioteca').find(
        { _id: { $ne: doc._id }, ruta_base: doc.ruta_base },
        { projection: { nombre_archivo: 1, 'versiones.nombre_archivo': 1 } }).toArray();
    const ajenos = new Set(otros.flatMap((o) => [o.nombre_archivo, ...(o.versiones || []).map((v) => v?.nombre_archivo)])
        .filter(Boolean).map((n) => String(n).normalize('NFC')));
    const out = [];
    for (const n of new Set(mios)) {
        if (ajenos.has(String(n).normalize('NFC'))) continue;
        const abs = path.join(carpeta, n);
        if (await existe(abs)) out.push(abs);
    }
    return out;
}

// ── Qué hay en la carpeta y qué se quedaría atrás al reprocesar (M-1/M-11) ──────────────────────────────────────
// Lo que el sistema vuelve a generar al catalogar: los sidecars y los marcadores. Las IMÁGENES sueltas en la raíz
// de un documento con fichero son extracciones (portada y 5+1) que se re-extraen; las de un escaneo viajan.
const REGENERABLES = new Set(['registro.json', 'registro.marc.xml']);
const RE_IMAGEN = /\.(jpe?g|png|gif|webp|bmp|tiff?|avif)$/i;
const esRegenerable = (rel) => {
    if (rel.includes('/')) return false;                       // lo que cuelga de una subcarpeta nunca se re-genera
    const n = rel.toLowerCase();
    return REGENERABLES.has(n) || n === MARCA_RUTA_FIJA || n.endsWith('.meta.json');
};

/** Rutas RELATIVAS (con «/») de todos los ficheros bajo `dir`, a cualquier profundidad. */
async function ficherosBajo(dir, rel = '') {
    let entradas;
    try { entradas = await fs.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of entradas) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) out.push(...(await ficherosBajo(dir, r)));
        else out.push(r);
    }
    return out;
}

/**
 * Lo que se quedaría en la carpeta (y por tanto solo en la Papelera) si se reprocesa enviando `viajan`.
 * `viajan` = nombres de PRIMER NIVEL (fichero o carpeta: una carpeta viaja entera). `imagenesRegenerables`: las
 * imágenes sueltas de la raíz se re-extraen (documento con fichero) o no (escaneo: las que valen ya viajan).
 */
async function loQueSeQuedaria(carpeta, viajan, { imagenesRegenerables = true } = {}) {
    const quedan = [];
    for (const rel of await ficherosBajo(carpeta)) {
        const primero = rel.split('/')[0];
        if (viajan.has(primero.normalize('NFC'))) continue;
        if (esRegenerable(rel)) continue;
        if (imagenesRegenerables && !rel.includes('/') && RE_IMAGEN.test(rel)) continue;
        quedan.push(rel);
    }
    return quedan;
}

/** Respuesta `ok:false` de un reproceso que dejaría ficheros atrás (antes de tocar nada). */
function rehusarPorRestos(quedan, cuando) {
    return {
        ok: false,
        motivo: `${cuando}: ${quedan.length} fichero(s) de su carpeta no viajarían al Inbox y quedarían solo en la Papelera `
            + `(${quedan.slice(0, 3).join(', ')}${quedan.length > 3 ? '…' : ''}). No se ha tocado nada.`,
        quedarian: quedan.slice(0, 50),
        n_quedarian: quedan.length,
    };
}

// ¿El `origen` de una imagen es una EXTRACCIÓN DEL SISTEMA (no un dato del usuario)? Las páginas de un PDF
// rasterizado, portadas embebidas de EPUB o descargadas de la web son derivadas → se re-generan al re-
// ingerir (con las mejoras de extracción/número actuales). Los ESCANEOS del usuario ('escaneo', 'covers',
// 'subida'…) son el DATO ORIGINAL → hay que conservarlos.
// (Criterio único en utils/origen-imagen.js, compartido con reextraer-imagenes.)
const esImagenUsuario = (origen) => esImagenDeUsuario(origen);
// Nombre de fichero seguro a partir del título (para el zip/imagen que se suelta en el Inbox).
const nombreSeguro = (s) => (String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'escaneo');

/**
 * Devuelve el documento al Inbox para re-catalogarlo:
 *   · Si tiene un FICHERO original (pdf/epub/mobi/…) → se envía ese fichero; sus imágenes son extracciones
 *     del sistema y se descartan (se re-extraen al re-ingerir).
 *   · Si es un ESCANEO (imágenes suministradas por el usuario, sin fichero-documento) → se envían TODAS sus
 *     imágenes de contenido: una sola tal cual, o VARIAS empaquetadas en un ZIP (el Vigilante lo expande a
 *     una carpeta-drop y las re-cataloga como un único libro escaneado). Así no se pierde ninguna.
 */
// Sidecar de PRESERVACIÓN (.meta.json) para un reprocesado: los datos CURADOS por el usuario que deben
// SOBREVIVIR a la reingesta (no se re-derivan). El resto —título, autores, CDU, subtítulo, identificadores…—
// lo vuelve a calcular el pipeline. Así reprocesar para arreglar la ficha NO pierde ubicación/colección/nº.
//
// Modo `'identidad'` («Reidentificar desde el contenido», 14-nov): para una ficha cuyo CONTENIDO no es el de su
// fichero (el capítulo sobre Hobbes catalogado como un libro sobre el violín). Se conserva lo TUYO —_id, ubicación,
// valoración, NSFW, NFC, la colección de su carpeta y la obra— y se suelta todo lo bibliográfico, ISBN incluido (era
// el de otro libro: un reproceso conservador lo volvería a imponer). `datos` = lo que la persona confirmó en el
// panel a partir de lo que dice el propio fichero (título, autores, tipo, libro al que pertenece): entra como dato
// del fichero, así que ninguna autoridad lo pisa.
function sidecarPreservar(doc, { modo = 'conservar', datos = null } = {}) {
    const s = {};
    const identidad = modo === 'identidad';
    // El _id se PRESERVA: reprocesar es «los mismos datos de identidad, solo enriquecer». Así la etiqueta
    // NFC (que lleva grabado ?doc=<_id>), la obra (volumenes[]) y cualquier deep-link siguen apuntando bien.
    if (doc._id) s._id = String(doc._id);
    if (doc.coleccion_nombre) s.coleccion_nombre = doc.coleccion_nombre;
    // El nº en la colección deducido solo (coleccion_numero_auto) puede venir del dato equivocado: en modo identidad
    // se vuelve a deducir.
    if (doc.coleccion_numero != null && !(identidad && doc.coleccion_numero_auto)) s.coleccion_numero = doc.coleccion_numero;
    if (doc.obra_titulo) s.obra_titulo = doc.obra_titulo;
    if (doc.volumen_numero != null) s.volumen_numero = doc.volumen_numero;
    if (doc.isbn_obra && !identidad) s.isbn_obra = doc.isbn_obra;
    if (doc.isbn && !identidad) s.isbn = doc.isbn;
    if (doc.ubicacion && (doc.ubicacion.ambito || doc.ubicacion.estanteria)) s.ubicacion = doc.ubicacion;
    if (doc.orden_estanteria != null) s.orden_estanteria = doc.orden_estanteria; // posición física en la balda
    if (doc.valoracion) s.valoracion = doc.valoracion;
    if (doc.nsfw) s.nsfw = true;
    // Marcas personales del administrador (👍/👎 y progreso de lectura): son tuyas, no del fichero (M-1).
    if (doc.like === 'up' || doc.like === 'down') s.like = doc.like;
    if (Number.isFinite(doc.leido) && doc.leido > 0) s.leido = doc.leido;
    if (doc.nfc && (doc.nfc.uid || doc.nfc.fecha_vinculacion)) s.nfc = doc.nfc;
    if (identidad && datos) {
        const texto = (v, max = 300) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
        if (texto(datos.titulo)) s.titulo = texto(datos.titulo);
        const autores = (Array.isArray(datos.autores) ? datos.autores : String(datos.autores || '').split(/\s*;\s*/))
            .map((a) => texto(a, 120)).filter(Boolean);
        if (autores.length) s.autores = autores;
        if (texto(datos.libro_contenedor)) s.libro_contenedor = texto(datos.libro_contenedor);
        if (TIPOS_IDENTIDAD.has(datos.tipo_recurso)) s.tipo_recurso = datos.tipo_recurso;
    }
    return s;
}
// Tipos que se pueden fijar al reidentificar (los de «🔀 Cambiar tipo» que tienen sentido para un fichero suelto).
const TIPOS_IDENTIDAD = new Set(['libro', 'capitulo', 'articulo', 'apuntes', 'revista']);
async function escribirSidecar(rutaFichero, doc, opciones) {
    const s = sidecarPreservar(doc, opciones);
    if (Object.keys(s).length) { try { await fs.writeFile(rutaFichero + '.meta.json', JSON.stringify(s, null, 2)); } catch { /* best-effort */ } }
}

/** Copia `src` (fichero o carpeta) a `dst`; devuelve true si quedó. */
async function copiarEntrada(src, dst) {
    const st = await fs.stat(src);
    if (st.isDirectory()) await fs.cp(src, dst, { recursive: true, force: false, errorOnExist: true });
    else await fs.copyFile(src, dst, fs.constants?.COPYFILE_EXCL ?? 1);
}

/** Nombre libre en el Inbox para un fichero suelto (nunca se pisa nada). */
async function destinoLibreInbox(nombre, sufijo) {
    let destino = path.join(DIR_INBOX, nombre);
    if (!(await existe(destino))) return destino;
    const ext = path.extname(nombre);
    destino = path.join(DIR_INBOX, `${path.basename(nombre, ext)} (${sufijo})${ext}`);
    for (let i = 2; await existe(destino); i++) destino = path.join(DIR_INBOX, `${path.basename(nombre, ext)} (${sufijo}-${i})${ext}`);
    return destino;
}

/**
 * Las VERSIONES fusionadas (utils/fusionar-versiones.js) viven en esta carpeta, que va a la Papelera → viajan
 * TAMBIÉN al Inbox, como ficheros sueltos: entran como documentos aparte y la fusión de versiones de la ingesta
 * los vuelve a reunir con el libro. Vale para los dos caminos (con y sin material: M-1).
 * @returns {Promise<string[]>} rutas absolutas creadas en el Inbox
 */
async function enviarVersiones(doc, carpeta, id6, creados) {
    const enviadas = [];
    for (const v of (doc.versiones || [])) {
        if (!v.nombre_archivo) continue;
        const vOrigen = path.join(carpeta, v.nombre_archivo);
        if (!(await existe(vOrigen))) continue;
        const vDestino = await destinoLibreInbox(v.nombre_archivo, `reproc ${id6} v${enviadas.length + 2}`);
        await fs.copyFile(vOrigen, vDestino);
        creados.push(vDestino);
        enviadas.push(path.basename(vDestino));
    }
    return enviadas;
}

/** Deshace lo que un reproceso ya había dejado en el Inbox (cuando al final la carpeta no puede salir). */
async function deshacerInbox(creados) {
    for (const p of creados.reverse()) await fs.rm(p, { recursive: true, force: true }).catch(() => {});
}

/**
 * Reprocesa un LIBRO que lleva MATERIAL: lo devuelve al Inbox como una CARPETA-DROP «libro-material» con el libro +
 * su sidecar de identidad + TODO lo demás de su carpeta (cada entrada de primer nivel: `adjuntos[]`, el material
 * antiguo sin `adjuntos[]`, el audio y los textos añadidos después, «Capítulos/»…) + una guía que FIJA el principal
 * (para que una crítica/anexo grande no lo usurpe) y PRESERVA el flag «solo admin» de cada adjunto. El vigilante
 * recataloga el libro por el pipeline normal y re-adjunta el material intacto (ingestarLibroConMaterial). Las
 * versiones van sueltas al Inbox (enviarVersiones). Así nada se queda solo en la Papelera (M-1, M-11).
 */
async function reprocesarLibroConMaterial(db, doc, { conservar, carpeta, nombre, id6, sidecar, material }) {
    const origenPrincipal = path.join(carpeta, nombre);
    // Carpeta-drop propia en el Inbox: «<título> (reproc <id6>)» (nombre seguro + único).
    const base = `${nombreSeguro(doc.titulo)} (reproc ${id6})`;
    let dropDir = path.join(DIR_INBOX, base);
    for (let i = 2; await existe(dropDir); i++) dropDir = path.join(DIR_INBOX, `${base}-${i}`);
    const creados = [];
    try {
        // Se arma con un nombre que el vigilante ignora («.») y se le da el suyo al final: así no ve una carpeta a
        // medio copiar.
        const armando = path.join(DIR_INBOX, `.${path.basename(dropDir)}`);
        await fs.mkdir(armando, { recursive: true });
        creados.push(armando);

        // 1) El LIBRO + su sidecar de preservación (identidad: _id, ubicación, colección, valoración, nsfw, nfc…).
        await fs.copyFile(origenPrincipal, path.join(armando, nombre));
        if (conservar) await escribirSidecar(path.join(armando, nombre), doc, sidecar);

        // 2) El MATERIAL: cada entrada de primer nivel viaja tal cual (carpeta → copia recursiva). Si una no se puede
        //    copiar, no se sigue: la carpeta iría a la Papelera con ella dentro.
        const soloAdminDe = new Map((doc.adjuntos || []).map((a) => [String(a.nombre).normalize('NFC'), !!a.soloAdmin]));
        const adjuntosMeta = [];
        for (const n of material) {
            await copiarEntrada(path.join(carpeta, n), path.join(armando, n));
            adjuntosMeta.push({ nombre: n, soloAdmin: soloAdminDe.get(n.normalize('NFC')) || false });
        }

        // 3) La GUÍA «libro-material»: PRINCIPAL fijado explícitamente + metadatos de adjuntos (soloAdmin).
        await escribirGuia(armando, { accion: 'libro-material', libro_material: { principal: nombre, adjuntos: adjuntosMeta } });
        await fs.rename(armando, dropDir);
        creados[0] = dropDir;

        // 4) Las versiones, sueltas.
        const versiones = await enviarVersiones(doc, carpeta, id6, creados);

        // 5) TODO copiado al Inbox → ahora sí se recicla la carpeta CDU original (lo suyo ya está duplicado).
        const fin = await desvincularYReciclar(db, doc, 'reprocesado', { vuelveConSuId: !!conservar });
        if (!fin.ok) { await deshacerInbox(creados); return fin; }
        return {
            ok: true, inbox: path.basename(dropDir), material: adjuntosMeta.length, materialAusente: 0,
            versiones, libroMaterial: true, reciclada: fin.reciclada, conservar,
        };
    } catch (e) {
        await deshacerInbox(creados);
        return { ok: false, motivo: `no se pudo copiar todo al Inbox (${e.message}): no se ha tocado la ficha` };
    }
}

/**
 * @param {object} [opciones]
 * @param {boolean} [opciones.conservar=true]  true = CONSERVADOR (escribe el sidecar .meta.json → preserva
 *   _id, ubicación, colección, obra, ISBN, valoración, NSFW, NFC; solo re-deriva los metadatos bibliográficos).
 *   false = PROCESO COMPLETAMENTE NUEVO (sin sidecar): re-identifica TODO desde cero (nuevo _id; se re-lee el
 *   CIP y se recalcula ISBN/título/autor/colección…). Útil cuando el dato guardado es ERRÓNEO (p. ej. un ISBN
 *   equivocado que un reproceso conservador volvería a imponer).
 *
 * Nunca deja nada solo en la Papelera (encargo 13 de BiblioLud, M-1/M-11): antes de tocar nada mira qué hay en la
 * carpeta; lo que no puede viajar al Inbox (las pistas de un audiolibro, el contenido de un libro HTML, el material
 * de un escaneo…) hace contestar `ok:false` con `quedarian` (los ficheros) en vez de reciclarlo. Una carpeta que
 * comparte con otro documento no se recicla (desvincularYReciclar), así que ahí no hay nada que comprobar.
 */
export async function reprocesarDocumento(db, doc, { conservar = true, datos = null, aunqueEsteProtegida = false } = {}) {
    // Una ficha PROTEGIDA (`locked`) no se rehace sin decirlo (encargo 22, W-7): reprocesar la borra y la vuelve a crear.
    if (doc.locked && !aunqueEsteProtegida)
        return { ok: false, protegida: true, motivo: 'la ficha está protegida (locked): reprocesarla la rehace entera; pide aunqueEsteProtegida si es lo que quieres' };
    // conservar: true = conservador · false = nuevo desde cero · 'identidad' = desde el contenido (ver sidecarPreservar).
    const sidecar = { modo: conservar === 'identidad' ? 'identidad' : 'conservar', datos };
    const carpeta = carpetaDeDoc(doc);
    const nombre = doc.nombre_archivo || '';
    const tieneDocOriginal = nombre && EXT_DOC.includes(path.extname(nombre).toLowerCase());
    const id6 = String(doc._id).slice(-6);
    await fs.mkdir(DIR_INBOX, { recursive: true });
    // Sin ruta_base la carpeta no se recicla (desvincularYReciclar): como una compartida, no se mira entera.
    const compartida = !doc.ruta_base || !!(await otroDocEnCarpeta(db, doc.ruta_base, [doc._id]));
    const nombresVersiones = new Set((doc.versiones || []).map((v) => String(v.nombre_archivo || '').normalize('NFC')).filter(Boolean));

    // ── Documento con fichero original (pdf/epub/…) ──
    if (tieneDocOriginal) {
        const origen = path.join(carpeta, nombre);
        let tam = -1;
        try { tam = (await fs.stat(origen)).size; } catch { /* no existe */ }
        if (tam <= 0) return { ok: false, motivo: 'no se encuentra el fichero original en su carpeta CDU: no se puede reprocesar' };

        // Lo que hay en su carpeta además del libro y sus versiones (lo regenerable aparte). Si la carpeta es
        // compartida no se recicla: solo viajan sus `adjuntos[]` declarados (lo demás puede ser de otro doc).
        let material;
        if (compartida) {
            material = [];
            for (const a of (doc.adjuntos || [])) if (a?.nombre && (await existe(path.join(carpeta, a.nombre)))) material.push(a.nombre);
        } else {
            const viajan = new Set([nombre.normalize('NFC'), ...nombresVersiones]);
            const quedan = await loQueSeQuedaria(carpeta, viajan);
            material = [...new Set(quedan.map((r) => r.split('/')[0]))];
            // Un adjunto declarado viaja siempre, aunque sea una imagen suelta de la raíz (que si no se daría por
            // extracción regenerable).
            for (const a of (doc.adjuntos || [])) {
                if (a?.nombre && !material.includes(a.nombre) && (await existe(path.join(carpeta, a.nombre)))) material.push(a.nombre);
            }
        }
        if (material.length) {
            return reprocesarLibroConMaterial(db, doc, { conservar, carpeta, nombre, id6, sidecar, material });
        }

        // Sin material: el fichero suelto + su sidecar; las versiones, sueltas también.
        const creados = [];
        try {
            const destino = await destinoLibreInbox(nombre, `reproc ${id6}`);
            if (conservar) await escribirSidecar(destino, doc, sidecar); // el sidecar ANTES: el vigilante lo lee al ver el fichero
            if (conservar) creados.push(destino + '.meta.json');
            await fs.copyFile(origen, destino);
            creados.push(destino);
            const versionesEnviadas = await enviarVersiones(doc, carpeta, id6, creados);
            const fin = await desvincularYReciclar(db, doc, 'reprocesado', { vuelveConSuId: !!conservar });
            if (!fin.ok) { await deshacerInbox(creados); return fin; }
            return { ok: true, inbox: path.basename(destino), versiones: versionesEnviadas, reciclada: fin.reciclada, conservar };
        } catch (e) {
            await deshacerInbox(creados);
            return { ok: false, motivo: `no se pudo copiar al Inbox (${e.message}): no se ha tocado la ficha` };
        }
    }

    // ── Escaneo (imágenes = dato del usuario): reunir TODAS las imágenes de contenido y enviarlas. ──
    const imgs = [];
    for (const im of (doc.imagenes || [])) {
        if (!esImagenUsuario(im.origen)) continue;   // saltar extracciones del sistema
        const p = path.join(carpeta, path.basename(im.ruta || ''));
        if (await existe(p) && !imgs.includes(p)) imgs.push(p);
    }
    // Fallback: si el filtro dejó 0 pero nombre_archivo es una imagen que existe, usarla.
    if (!imgs.length && nombre && RE_IMAGEN.test(nombre)) { const p = path.join(carpeta, nombre); if (await existe(p)) imgs.push(p); }
    if (!imgs.length) {
        // Ni fichero-documento ni escaneo: un audiolibro de pistas, un libro HTML, software… Su carpeta ES el
        // documento: reprocesarlo así enviaría como mucho una imagen y el resto iría a la Papelera (M-11).
        if (!compartida) {
            const quedan = await loQueSeQuedaria(carpeta, new Set(), { imagenesRegenerables: true });
            if (quedan.length) return rehusarPorRestos(quedan, 'este documento no es un solo fichero (audiolibro, libro HTML, software…)');
        }
        return { ok: false, motivo: 'no se encontraron las imágenes del escaneo en su carpeta CDU: no se puede reprocesar' };
    }
    // Lo que no son esas imágenes (material de un escaneo, versiones, audio…) no tiene cómo viajar con un escaneo.
    if (!compartida) {
        const viajan = new Set([...imgs.map((p) => path.basename(p).normalize('NFC')), ...nombresVersiones]);
        const quedan = await loQueSeQuedaria(carpeta, viajan, { imagenesRegenerables: false });
        // Las imágenes del sistema (páginas rasterizadas, portadas descargadas) sí se re-generan.
        const sistema = new Set((doc.imagenes || []).filter((im) => !esImagenUsuario(im.origen))
            .map((im) => path.basename(String(im.ruta || '')).normalize('NFC')));
        const deVerdad = quedan.filter((r) => !sistema.has(r.normalize('NFC')));
        if (deVerdad.length) return rehusarPorRestos(deVerdad, 'el escaneo tiene más ficheros que sus imágenes');
    }

    // Orden CURADO: la PORTADA primero, luego el resto en el orden guardado (doc.imagenes). Al reingerir, la
    // 1ª imagen se toma como portada — sin esto, la reingesta reordena y elige una portada equivocada.
    const portadaBase = doc.portada && path.basename(doc.portada);
    if (portadaBase) { const i = imgs.findIndex((p) => path.basename(p) === portadaBase); if (i > 0) imgs.unshift(imgs.splice(i, 1)[0]); }

    const base = nombreSeguro(doc.titulo);
    const creados = [];
    let inbox;
    try {
        if (imgs.length === 1) {
            // Una sola imagen → enviarla tal cual + su sidecar de preservación.
            let destino = path.join(DIR_INBOX, path.basename(imgs[0]));
            if (await existe(destino)) destino = await destinoLibreInbox(`${base}${path.extname(imgs[0]) || '.jpg'}`, `reproc ${id6}`);
            if (conservar) { await escribirSidecar(destino, doc, sidecar); creados.push(destino + '.meta.json'); }
            await fs.copyFile(imgs[0], destino);
            creados.push(destino);
            inbox = path.basename(destino);
        } else {
            // Varias imágenes → ZIP (el Vigilante lo expande y re-cataloga como un único libro escaneado). Se
            // PREFIJAN 001_,002_… para que la expansión conserve el orden y la 1ª (portada) siga siendo la portada.
            const zip = new AdmZip();
            const nombres = imgs.map((p, i) => `${String(i + 1).padStart(3, '0')}_${path.basename(p)}`);
            imgs.forEach((p, i) => zip.addLocalFile(p, '', nombres[i]));
            // Sidecar de preservación DENTRO del zip, emparejado con la 1ª imagen (para que leerOverride lo halle).
            const s = conservar ? sidecarPreservar(doc, sidecar) : {};
            if (Object.keys(s).length && nombres[0]) zip.addFile(`${nombres[0]}.meta.json`, Buffer.from(JSON.stringify(s, null, 2)));
            const destino = await destinoLibreInbox(`${base} (reproc ${id6}).zip`, String(Date.now()).slice(-4));
            // Se escribe con un nombre que el vigilante ignora y se renombra al final (no ve un zip a medias).
            const temporal = path.join(DIR_INBOX, `.${path.basename(destino)}`);
            creados.push(temporal);
            zip.writeZip(temporal);
            await fs.rename(temporal, destino);
            creados[creados.length - 1] = destino;
            inbox = path.basename(destino);
        }
        const versiones = await enviarVersiones(doc, carpeta, id6, creados);
        const fin = await desvincularYReciclar(db, doc, 'reprocesado', { vuelveConSuId: !!conservar });
        if (!fin.ok) { await deshacerInbox(creados); return fin; }
        return { ok: true, inbox, imagenes: imgs.length, ...(versiones.length ? { versiones } : {}), reciclada: fin.reciclada, conservar };
    } catch (e) {
        await deshacerInbox(creados);
        return { ok: false, motivo: `no se pudo copiar al Inbox (${e.message}): no se ha tocado la ficha` };
    }
}

/** Elimina el documento del catálogo: borra el registro y recicla su carpeta CDU (recuperable en Papelera). */
export async function eliminarDocumento(db, doc) {
    // { ok:true, reciclada } — o { ok:false, motivo } si la Papelera no admitió la carpeta (la ficha sigue).
    return desvincularYReciclar(db, doc, 'eliminado');
}
