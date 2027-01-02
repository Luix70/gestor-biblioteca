import { ObjectId } from 'mongodb';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { procesarRecurso, leerOverride } from './orquestador.js';
import { procesarCatalogo, actualizarDocumento, buscarDocPorHash, buscarDocPorHashAnterior } from './motor-catalogo.js';
import { reciclar } from './utils/papelera.js';
import { rutaCatalogo } from './utils/rutas.js';
import { aMARCXML } from './marc21.js';
import { calcularHashArchivo } from './utils/hash-archivo.js';
import { normalizarPermisos } from './utils/permisos.js';
import { enviarACuarentena } from './gestor-fallos.js';
import { esFalloDeConexionMongo } from './database.js';
import { carpetaDeDoc, archivoOriginal } from './mantenimiento/util-mantenimiento.js';
import { conectarDB } from './database.js';
import { indexarDoc } from './utils/indice-busqueda.js';
import { recontarDocPorId } from './utils/recuentos-entidades.js';
import { asignarColeccion, asignarObra } from './utils/agrupar-docs.js';
import { parsearVolumen } from './utils/multivolumen.js';
import { resolverCDU, contrastarCduCarpeta } from './clasificador-cdu.js';
import { tituloDeNumero, tituloEsDelFichero, afinarFechaNumero } from './utils/revistas.js';
import { enriquecerMetadatos } from './motor-enriquecimiento.js';
import { identificarEdicion, candidatasParaGuardar, lenguaDeBNE, mismaEditorial, traductoresDelTitulo } from './utils/identificar-edicion.js';
import { buscarMetadatosExternos } from './utils/proveedor-metadatos.js';
import { buscarAutoridadPorISBN } from './utils/autoridad-isbn.js';
import { cduDeAutoridadFiable } from './utils/autoridad-isbn.js';
import { huecosEscalares } from './utils/huecos-autoridad.js';
import { mejorCdu, rangoFuente, RANGO_CDU } from './utils/prioridad-cdu.js';
import { variantesISBN } from './utils/identificadores.js';
import { esEditorialFalsa } from './utils/editoriales-falsas.js';
import { editorialesDeColeccion, anotarEditorialDeColeccion } from './utils/indicios-coleccion.js';
import { editorialCoherenteConISBN } from './utils/editorial-por-prefijo.js';
import { mismoTituloLibro } from './utils/titulo-libro.js';
import { datosDeObraDeCandidatas } from './utils/datos-de-obra.js';
import { decidirLote, esCduGruesa } from './utils/refinar-cdu.js';
import { conOrigenIA } from './utils/uso-ia.js';
import { imagenesAPdf } from './utils/escaneo-a-pdf.js';
import { tituloPorObraDelAutor } from './utils/titulo-autor.js';
import { repararMojibake } from './utils/mojibake.js';
import { decodificarImagen } from './utils/imagen-base64.js';
import { descargarImagenSegura } from './utils/descarga-segura.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const resolver = (p, def) => {
    const v = p || def;
    return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
};
const DIR_CDU = resolver(process.env.PATH_CDU, 'CDU');

/**
 * ¿La carpeta destino ya pertenece a OTRO documento? (mismo ISBN, edición/versión distinta).
 * Lee el registro.json de la carpeta y compara su _id con el nuestro. Si difiere, hay colisión
 * y el llamante debe disambiguar la hoja para no pisar los ficheros del documento existente.
 */
/**
 * ¿La ruta destino ya la ocupa OTRO documento? Se pregunta a las DOS fuentes, y basta que UNA lo confirme:
 *   1) la BASE DE DATOS (autoritativa y SIEMPRE presente): ¿hay otro doc con esta `ruta_base`?
 *   2) el `registro.json` del disco (respaldo): por si el otro doc aún no tuviera ruta_base persistida.
 *
 * Antes solo miraba el disco, y por eso la red FALLÓ (caso real «Endangered Species»): si el registro.json del
 * primer tomo no estaba en la carpeta al llegar el segundo —carpeta reciclada, a medio escribir, o un
 * mantenimiento que la tocó— la red no veía nada y el segundo se instalaba ENCIMA, pisando fichero y sidecars.
 * La BD no tiene ese punto ciego: el doc anterior está ahí aunque su carpeta no. Mongo manda.
 * @param {string} webRuta  la ruta /recursos/... candidata (clave de `ruta_base`)
 */
async function carpetaOcupadaPorOtroDoc(carpeta, webRuta, miId) {
    try {
        const db = await conectarDB();
        const otro = await db.collection('biblioteca').findOne(
            { ruta_base: webRuta, _id: { $ne: miId } }, { projection: { _id: 1 } });
        if (otro) return true;
    } catch { /* si la BD no responde, queda el respaldo del disco */ }
    try {
        const reg = JSON.parse(await fs.readFile(path.join(carpeta, 'registro.json'), 'utf8'));
        return !!reg._id && String(reg._id) !== String(miId);
    } catch {
        return false; // no existe la carpeta o no hay registro.json legible
    }
}

/** Copia los archivos del recurso y materializa las imágenes en la carpeta CDU destino. */
// Nombre con el que un fichero entra en el árbol CDU: el suyo, con el MOJIBAKE deshecho («SeÃ±or.epub» →
// «Señor.epub», utils/mojibake.js; 29-dic). La copia, `nombre_archivo` y la huella del hash usan TODOS este mismo
// nombre, o la ficha apuntaría a un fichero que no está.
const nombreEnCatalogo = (ruta) => repararMojibake(path.basename(ruta));

// Lo que hay en la carpeta con el nombre que se va a escribir NO se pisa: si es el MISMO contenido (re-proceso del
// mismo fichero) se deja como está; si es otro, va a la Papelera antes (informe de BiblioLud K-2, 30-dic: el
// segundo ejemplar en papel sobrescribía sin Papelera la foto y la portada del primero). Devuelve true si el
// destino ya tenía exactamente este contenido.
async function apartarSiOcupado(destino, origen) {
    const actual = await fs.stat(destino).catch(() => null);
    if (!actual || !actual.isFile()) return false;
    const nuevo = await fs.stat(origen).catch(() => null);
    if (nuevo && nuevo.size === actual.size) {
        const [a, b] = await Promise.all([calcularHashArchivo(destino).catch(() => null), calcularHashArchivo(origen).catch(() => null)]);
        if (a && a === b) return true;
    }
    await reciclar([destino], 'sustituido-al-catalogar');
    return false;
}

async function copiarArchivos(carpetaFs, rutaWeb, rutasOriginales, activos) {
    await fs.mkdir(carpetaFs, { recursive: true });

    // 1. Copiar los archivos originales (epub/pdf/jpgs) y VERIFICAR la integridad: el destino
    //    debe tener el mismo tamaño (>0) que el origen. Solo los verificados se devuelven en
    //    'originalesOk'; el llamante NO borrará del Inbox los que falten (evita perder datos).
    //    COPIA NO DESTRUCTIVA: se escribe a un temporal oculto y solo se sustituye el destino
    //    (rename atómico) si la copia es íntegra. Así una re-ingesta con copia defectuosa NUNCA
    //    destruye un fichero bueno que ya estuviera en la carpeta (bug histórico: copyFile directo
    //    sobre el destino + rm en fallo borraba el original ya catalogado).
    const originalesOk = [];
    for (const r of rutasOriginales) {
        const destino = path.join(carpetaFs, nombreEnCatalogo(r));
        const tmp = path.join(carpetaFs, `.tmp-${process.pid}-${Date.now()}-${nombreEnCatalogo(r)}`);
        try {
            await fs.copyFile(r, tmp);
            const [src, dst] = await Promise.all([fs.stat(r), fs.stat(tmp)]);
            if (src.size > 0 && src.size === dst.size) {
                // Sustituye el destino solo tras verificar la copia, y lo que hubiera con ese nombre va antes a la
                // Papelera (o se conserva tal cual si es el mismo contenido).
                if (await apartarSiOcupado(destino, tmp)) await fs.rm(tmp, { force: true }).catch(() => {});
                else await fs.rename(tmp, destino);
                originalesOk.push(r);
            } else {
                console.warn(`   ⚠️  Copia NO íntegra de ${path.basename(r)} (origen ${src.size}B / temp ${dst.size}B): se descarta el temporal; se conserva el original y cualquier copia previa.`);
                await fs.rm(tmp, { force: true }).catch(() => {});
            }
        } catch (e) {
            await fs.rm(tmp, { force: true }).catch(() => {});
            console.warn(`   ⚠️  No se pudo copiar ${path.basename(r)}: ${e.message}`);
        }
    }

    // 2. Materializar imágenes (portada/contraportada/…) y construir imagenes[].
    //    Lo que llega por base64 o por dirección se COMPRUEBA antes de escribirse (encargo 24, Y-1/Y-3): una
    //    dirección se baja con `descargarImagenSegura` (solo internet pública, en cada redirección; tope de bytes;
    //    imagen por sus primeros bytes) y un base64 pasa por `decodificarImagen` (jpg/png/webp, con tope), igual
    //    que `/documentos/:id/imagenes/anadir`. Lo que no pasa no se guarda y se cuenta en `avisos`.
    const imagenes = [];
    const avisos = [];
    let portada = null;
    let i = 0;
    for (const a of activos) {
        i++;
        try {
            let datos = null, ext = 'jpg';
            if (a.base64) {
                const d = decodificarImagen(String(a.base64));
                if (!d) throw new Error('la imagen subida no es jpg, png ni webp, o es demasiado grande');
                datos = d.buf; ext = d.ext;
            } else if (a.url) {
                const d = await descargarImagenSegura(a.url);
                datos = d.buffer; ext = d.tipo;
            } else if (!a.rutaOrigen) continue;
            const nombre = `${a.tipo}-${i}.${ext}`;
            const destino = path.join(carpetaFs, nombre);
            // Una imagen anterior con este nombre (otra ficha que compartía la carpeta, o la de antes de un
            // re-proceso) va a la Papelera en vez de pisarse.
            if (await fs.stat(destino).then((st) => st.isFile(), () => false)) await reciclar([destino], 'imagen-sustituida-al-catalogar');
            if (datos) await fs.writeFile(destino, datos);
            else await fs.copyFile(a.rutaOrigen, destino);
            const rutaImg = `${rutaWeb}/${nombre}`;
            imagenes.push({ ruta: rutaImg, tipo: a.tipo, origen: a.origen });
            if (a.tipo === 'portada' && !portada) portada = rutaImg;
        } catch (e) {
            console.warn(`   ⚠️  Imagen (${a.origen}) no materializada: ${e.message}`);
            avisos.push({
                tipo: a.tipo, origen: a.origen || null,
                ...(a.url ? { url: String(a.url).slice(0, 500) } : {}),
                motivo: e.message, ...(e.codigo ? { codigo: e.codigo } : {}),
            });
        }
    }

    // 3. Normalizar permisos de TODA la carpeta recién poblada. `fs.copyFile` preserva el modo del origen, y
    //    el material que entra (descargas, discos ajenos) trae a menudo ficheros de solo lectura y carpetas
    //    sin bit de travesía. Si se quedan así, una copia de seguridad ejecutada con otro usuario las SALTA
    //    en silencio. Ver `utils/permisos.js`. Best-effort: no rompe la catalogación si falla.
    await normalizarPermisos(carpetaFs);

    return { imagenes, portada, originalesOk, avisos };
}

/**
 * ATAJO POR HASH (primera línea de defensa, ANTES de extraer/enriquecer/llamar a APIs): si el fichero
 * ya está archivado (hash de contenido idéntico) no se malgasta OCR/visión/APIs.
 *   · doc con ese hash y su fichero PRESENTE en el archivo → duplicado exacto → se BORRA el entrante.
 *   · doc con ese hash pero su fichero AUSENTE → se RESTAURA con el entrante (mismo contenido) en su sitio.
 *   · sin coincidencia de hash → null (se procesa normal).
 * Solo para recursos de UN fichero (un grupo de imágenes no tiene un hash único). Respeta el override
 * manual `forzar_nuevo` (conservar ambos): en ese caso NO cortocircuita.
 */
/**
 * GAP-FILL del re-drop: aplica el CONTEXTO del nuevo drop (carpeta-colección, obra, o "Vol N" en el nombre) al
 * doc existente. Obra y volumen son CONSERVADORES (solo rellenan si faltaban). La COLECCIÓN, en cambio, se
 * REASIGNA: si el re-drop (byte-idéntico) llega dentro de OTRA carpeta-colección, el doc se MUEVE a ella
 * (asignarColeccion registra la anterior, renumera y borra la vieja si queda vacía) — decisión del usuario:
 * un mismo fichero recatalogado en otra colección debe MOVERSE, no ignorarse. Best-effort (un fallo no rompe
 * el atajo). Devuelve la lista de campos aplicados (para el log).
 */
async function rellenarHuecosPorContexto(doc, ruta, contexto = {}) {
    const rellenos = [];
    let db;
    try { db = await conectarDB(); } catch { return rellenos; }
    try {
        // Colección por carpeta (re-drop dentro de una carpeta-colección): asignar si no la tenía, o REASIGNAR
        // (mover) si estaba en OTRA distinta. No se toca si ya está en esa misma colección (por nombre).
        if (contexto.coleccion) {
            const nueva = String(contexto.coleccion).trim();
            const actual = String(doc.coleccion_nombre || '').trim();
            const yaEnEsa = doc.coleccion && actual && actual.localeCompare(nueva, 'es', { sensitivity: 'base' }) === 0;
            if (nueva && !yaEnEsa) {
                const r = await asignarColeccion(db, [doc._id], { nombre: nueva, tipo: doc.tipo_recurso === 'revista' ? 'revista' : 'libro', fuente: 'carpeta' });
                if (r?.ok && r.n) rellenos.push(doc.coleccion ? `colección → «${nueva}» (movida)` : `colección «${nueva}»`);
            }
        }
        // Obra por carpeta (re-drop como tomo de una obra) → enlazar si no la tenía.
        const obraTit = contexto.obra?.titulo || contexto.obra?.titulo_obra || null;
        if (obraTit && !doc.obra) {
            const r = await asignarObra(db, [doc._id], { titulo: String(obraTit) });
            if (r?.ok && r.n) rellenos.push(`obra «${obraTit}»`);
        }
        // Volumen por NOMBRE del re-drop ("… Vol. 3") → rellenar si faltaba.
        const vol = parsearVolumen(path.basename(ruta));
        if (vol && vol.numero != null && doc.volumen_numero == null) {
            const set = { volumen_numero: vol.numero, fecha_actualizacion: new Date() };
            if (vol.prefijo && !doc.obra_titulo) set.obra_titulo = vol.prefijo;
            await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: set });
            rellenos.push(`volumen ${vol.numero}`);
        }
        if (rellenos.length) { try { await indexarDoc(db, doc._id); } catch { /* índice best-effort */ } }
    } catch (e) { console.warn(`  ⚠️  [Atajo hash] gap-fill parcial en ${doc._id}: ${e.message}`); }
    return rellenos;
}

async function atajoPorHash(rutas, contexto = {}) {
    if (!rutas || rutas.length !== 1) return null;
    try { const ov = await leerOverride(rutas[0]); if (ov?.forzar_nuevo) return null; } catch { /* sin override */ }
    let hash;
    try { hash = await calcularHashArchivo(rutas[0]); } catch { return null; }
    if (!hash) return null;
    const doc = await buscarDocPorHash(hash);
    if (!doc) {
        // ¿Es la VERSIÓN ANTERIOR de un documento cuyo fichero modificaste después (le quitaste una página,
        // lo anotaste…)? No es una copia exacta del archivado —no se borra— ni debe catalogarse como libro nuevo:
        // va a la Papelera (recuperable) y se dice de quién es.
        const previo = await buscarDocPorHashAnterior(hash);
        if (!previo) return null;                            // hash nuevo → procesar normal
        await reciclar(rutas, `version-anterior-${previo._id}`).catch(() => null);
        console.log(`  ♻️  [Atajo hash] «${path.basename(rutas[0])}» es la versión ANTERIOR (sin modificar) de ${previo._id} «${previo.titulo}» → a la Papelera.`);
        return {
            _id: String(previo._id), duplicado: true, estado: previo.estado_verificacion || null, rutaWeb: previo.ruta_base || null,
            carpeta: null, copiaIntegra: false, documento: { ...previo, _id: String(previo._id) },
            operacion: 'version_anterior', accion: 'reciclado',
        };
    }

    // GAP-FILL: el re-drop de un fichero YA archivado puede traer MÁS contexto que la 1.ª vez. Rellena
    // los huecos del doc existente (conservador) antes de descartarlo/restaurarlo.
    const rellenos = await rellenarHuecosPorContexto(doc, rutas[0], contexto);
    const sufijo = rellenos.length ? ` (huecos: ${rellenos.join(', ')})` : '';

    const comun = {
        _id: String(doc._id), duplicado: true, estado: doc.estado_verificacion || null,
        isbn: doc.isbn || null, issn: doc.issn || null, rutaWeb: doc.ruta_base || null,
        carpeta: null, copiaIntegra: false, documento: { ...doc, _id: String(doc._id) },
    };
    const carpeta = carpetaDeDoc(doc);
    const original = carpeta ? await archivoOriginal(carpeta) : null;
    if (original) {
        // Duplicado EXACTO ya archivado y referenciado → borrar el entrante SIN reprocesar (ahorra API/IA). Se BORRA,
        // no va a la Papelera (decisión del usuario, 29-dic, informe de BiblioLud §H): es idéntico byte a byte a uno
        // catalogado, no se pierde nada. (El original de `hashes_anteriores`, arriba, sí se recicla.)
        for (const r of rutas) { await fs.chmod(r, 0o666).catch(() => {}); await fs.rm(r, { force: true }).catch(() => {}); }
        console.log(`  🗑️  [Atajo hash] «${path.basename(rutas[0])}» ya archivado como ${doc._id} → borrado sin reprocesar${sufijo}.`);
        return { ...comun, operacion: 'duplicado_exacto', accion: 'borrado' };
    }
    // El doc existe pero su FICHERO falta → restaurar con el entrante (mismo contenido) en su carpeta.
    if (carpeta && doc.nombre_archivo) {
        try {
            await fs.mkdir(carpeta, { recursive: true });
            await fs.copyFile(rutas[0], path.join(carpeta, doc.nombre_archivo));
            for (const r of rutas) { await fs.chmod(r, 0o666).catch(() => {}); await fs.rm(r, { force: true }).catch(() => {}); }
            console.log(`  ♻️  [Atajo hash] Fichero ausente de ${doc._id} RESTAURADO con el entrante (mismo hash) en ${carpeta}${sufijo}.`);
            return { ...comun, operacion: 'restaurado', accion: 'restaurado' };
        } catch (e) {
            console.warn(`  ⚠️  [Atajo hash] No se pudo restaurar el fichero de ${doc._id}: ${e.message} → se procesa normal.`);
            return null;                                     // fallback: procesar normal
        }
    }
    return null; // doc sin carpeta/nombre fiable → procesar normal (el pipeline lo coloca)
}

/**
 * Paso 0b de la ingesta: TÍTULO = SU AUTOR que la lectura del nombre no supo evitar («Leonard Cottrell - Realms of Gold
 * A Journey in Search of The Mycenaeans.djvu» → título y autor «Leonard Cottrell»: el nombre no trae señal fuerte de
 * título y no hay ISBN que lo desmienta). Si el Fichero tiene una obra de ese autor con el título de detrás del guion,
 * se pone esa (utils/titulo-autor.js · tituloPorObraDelAutor, gemelo de scripts/reparar-titulo-autor.js). Sin
 * confirmación no se toca nada. Best-effort: nunca rompe la ingesta. Modifica `documento` en sitio.
 */
export async function corregirTituloAutorEnIngesta(documento, nombreArchivo) {
    try {
        if (!documento?.titulo || documento.tipo_recurso === 'revista' || documento.naturaleza === 'comic') return;
        const nombres = (documento.autores || []).filter((a) => typeof a === 'string');
        const doc = { titulo: documento.titulo, nombre_archivo: documento.nombre_archivo || nombreArchivo };
        const r = await tituloPorObraDelAutor(doc, nombres);
        if (!r) return;
        documento.titulo = r.titulo;
        const sub = String(documento.subtitulo || '').trim();
        if (r.subtitulo && (sub.length < 3 || !doc.nombre_archivo.toLowerCase().includes(sub.toLowerCase()))) documento.subtitulo = r.subtitulo;
        documento.alertas_agente = [...(documento.alertas_agente || []), `Título corregido: ${r.motivo}.`];
        console.log(`  📝 ${r.motivo}`);
    } catch (e) {
        console.warn(`  ⚠️  Comprobación título = autor omitida: ${e.message}`);
    }
}

/**
 * Paso 1a de la ingesta (ver arriba). Modifica `documento` EN SITIO, solo si es un LIBRO sin ISBN con título y
 * autor (sin eso no hay con qué reconocer la edición) y que no sea cómic ni audiolibro (tienen su propia vía).
 * Conservador: el ISBN elegido no es «propio» del fichero sino de AUTORIDAD, y de su registro solo se rellenan
 * HUECOS (huecosEscalares); la CDU de la autoridad solo entra si la del documento está vacía o es la genérica
 * (aquí aún no hay carpeta que mover). Si el título y la CDU quedan buenos, pasa a «completado».
 */
export async function identificarEdicionEnIngesta(documento) {
    try {
        // Con ISBN del PROPIO fichero la edición es segura: su editorial se aprende como indicio de su colección.
        if (documento.isbn && documento.coleccion_nombre && typeof documento.editorial === 'string'
            && documento.editorial && !esEditorialFalsa(documento.editorial)) {
            await anotarEditorialDeColeccion(await conectarDB(), { coleccion_nombre: documento.coleccion_nombre }, documento.editorial);
        }
        if (documento.tipo_recurso !== 'libro' || documento.isbn || !documento.titulo) return;
        if (!Array.isArray(documento.autores) || !documento.autores.length) return;
        if (documento.naturaleza === 'comic' || documento.naturaleza === 'audiolibro' || documento.titulo_artefacto) return;

        const datos = {
            titulo: documento.titulo,
            autores: documento.autores.filter((a) => typeof a === 'string'),
            editorial: typeof documento.editorial === 'string' ? documento.editorial : null,
            coleccion_nombre: documento.coleccion_nombre || null, coleccion_numero: documento.coleccion_numero || null,
            anio: documento.año_edicion || null, idioma: documento.idioma || null,
            // Traductores del fichero (distinguen una traducción de otra) y editoriales que sugiere su colección.
            traductores: (() => {
                const delFichero = (documento.contribuciones_nombres || []).filter((c) => c && c.rol === 'traductor').map((c) => c.nombre);
                return delFichero.length ? delFichero : traductoresDelTitulo(documento.titulo);   // «(trad. Ángeles Caso)»
            })(),
            editoriales_coleccion: documento.coleccion_nombre
                ? await editorialesDeColeccion(await conectarDB(), { coleccion_nombre: documento.coleccion_nombre }).catch(() => [])
                : [],
        };
        if (!datos.autores.length) return;
        // En línea solo la BNE y solo en lenguas de España: OpenLibrary ya lo intentó la cascada por título/autor.
        const r = await identificarEdicion(datos, { online: lenguaDeBNE(datos.idioma) ? 'bne' : false });

        if (r?.estado === 'ambiguo' && r.candidatos?.length) {
            documento.ediciones_candidatas = candidatasParaGuardar(r.candidatos);
            documento.ediciones_candidatas_fecha = new Date();
            // La MÁS PROBABLE, aparte: visible y buscable, pero no es el ISBN del documento hasta que se confirme.
            if (r.probable?.isbn) documento.isbn_probable = r.probable.isbn;
            // Los datos de la OBRA (iguales en todas las ediciones) se completan con las candidatas: sinopsis, lengua
            // original, materias y la CDU si coinciden. Nada de la edición (editorial, año, páginas, colaboradores).
            const obra = await datosDeObraDeCandidatas(documento, r.candidatos, { enLinea: lenguaDeBNE(datos.idioma) })
                .catch(() => ({ set: {}, cambios: [], cdu: null }));
            Object.assign(documento, obra.set);
            if (obra.cdu) {
                const elegida = mejorCdu([
                    documento.cdu ? { cdu: documento.cdu, fuente: documento.cdu_fuente || 'clasificador' } : null,
                    { cdu: obra.cdu, fuente: 'bne' },
                ]);
                if (elegida && elegida.cdu !== documento.cdu) { documento.cdu = elegida.cdu; documento.cdu_fuente = elegida.fuente; }
            }
            const completados = [...obra.cambios.map((c) => c.campo), ...(obra.cdu ? ['CDU'] : [])];
            documento.alertas_agente = [...(documento.alertas_agente || []), `Sin ISBN en el fichero: ${r.candidatos.length} edición(es) posible(s) por autoridad — elige la tuya en la ficha («¿Cuál es tu edición?»).`
                + (completados.length ? ` Datos de la obra completados con ellas: ${completados.join(', ')}.` : '')];
            console.log(`   📚 Edición ambigua (${r.candidatos.length} candidata/s): se pregunta en la ficha${r.probable?.isbn ? ` (probable ${r.probable.isbn})` : ''}.`);
            return;
        }
        if (!['unico', 'provisional', 'dudoso'].includes(r?.estado) || !r.isbn) return;

        // ¿Ese ISBN ya lo tiene OTRO libro con OTRO título? (tomos de una obra que comparten el ISBN de uno, o un
        // homónimo). Igual que en «Extraer ISBN»: no se asigna, se pregunta en la ficha. Mismo título (con o sin
        // «(Ilustrado)», subtítulo, una errata) = otra versión del mismo libro: eso sí vale.
        const db = await conectarDB();
        const otro = await db.collection('biblioteca').findOne(
            { isbn: { $in: variantesISBN(r.isbn) } }, { projection: { titulo: 1 } }).catch(() => null);
        if (otro && !mismoTituloLibro(otro.titulo, documento.titulo)) {
            documento.ediciones_candidatas = candidatasParaGuardar(r.candidatos || [r.elegido].filter(Boolean));
            documento.ediciones_candidatas_fecha = new Date();
            documento.alertas_agente = [...(documento.alertas_agente || []), `La edición identificada (ISBN ${r.isbn}) ya es de «${otro.titulo}», otro título: no se asigna — elige en la ficha.`];
            return;
        }

        documento.isbn = r.isbn;
        // PROVISIONAL (varias ediciones de la misma editorial): se completa con ella y se dejan las candidatas.
        if (r.estado === 'dudoso') documento.isbn_dudoso = true;   // única edición posible, sin confirmar
        if (r.estado === 'provisional') {
            documento.isbn_provisional = true;
            documento.ediciones_candidatas = candidatasParaGuardar(r.candidatos);
            documento.ediciones_candidatas_fecha = new Date();
        }
        // Aprender la editorial de esta colección (indicio para los siguientes libros de la misma colección).
        // (Solo con edición CONFIRMADA: una dudosa o una provisional sin pruebas ensuciarían los indicios.)
        const segura = r.estado === 'unico' || (r.estado === 'provisional' && r.confirmada !== false);
        if (segura && documento.coleccion_nombre && r.elegido?.editorial && !esEditorialFalsa(r.elegido.editorial)) {
            await anotarEditorialDeColeccion(await conectarDB(), { coleccion_nombre: documento.coleccion_nombre }, r.elegido.editorial);
        }
        // El registro de esa edición (Fichero y, si falta, BNE en línea) completa lo que falte — nunca pisa.
        const reg = await buscarAutoridadPorISBN(variantesISBN(r.isbn)).catch(() => null);
        if (reg) {
            const { set } = huecosEscalares(documento, { ...reg, paginas_bne: reg.paginas, dimensiones_bne: reg.dimensiones });
            delete set.cdu_autoridad;   // aquí la CDU se decide abajo, directamente
            Object.assign(documento, set);
            // CDU de la BNE (el Fichero solo trae CDU del volcado de la BNE): por PRIORIDAD, no solo sobre una vacía.
            // Gana a la del clasificador o la IA; no a una impresa en el libro ni a una manual (prioridad-cdu.js).
            if (reg.cdu && cduDeAutoridadFiable(documento, reg)) {
                const elegida = mejorCdu([
                    documento.cdu ? { cdu: documento.cdu, fuente: documento.cdu_fuente || 'clasificador' } : null,
                    { cdu: reg.cdu, fuente: 'bne' },
                ]);
                if (elegida && elegida.cdu !== documento.cdu) { documento.cdu = elegida.cdu; documento.cdu_fuente = elegida.fuente; }
            }
            if (reg.editorial && !esEditorialFalsa(reg.editorial) && (!documento.editorial || esEditorialFalsa(documento.editorial))) documento.editorial = reg.editorial;
            // Los COLABORADORES (traductor, ilustrador…) son de la EDICIÓN: solo con la edición CONFIRMADA (regla del
            // usuario, 30-sep), no con una provisional o dudosa.
            if (r.estado === 'unico' && Array.isArray(reg.contribuciones_nombres) && reg.contribuciones_nombres.length && !(documento.contribuciones_nombres?.length)) {
                documento.contribuciones_nombres = reg.contribuciones_nombres;
            }
        }
        // EDITORIAL DE LA EDICIÓN CONFIRMADA (única, o provisional con pruebas): manda sobre la que traía el registro
        // (pudo llegar de una API por título y ser de otra edición). En una dudosa o una provisional «a ciegas», no.
        const confirmada = r.estado === 'unico' || (r.estado === 'provisional' && r.confirmada !== false);
        let edEdicion = r.elegido?.editorial;
        // Contrastada con el PREFIJO del ISBN (lo que la biblioteca ya sabe: 84-7702 = Valdemar): si la contradice,
        // manda la del prefijo; si la editorial falta, se rellena con ella (editorial-por-prefijo.js).
        const porPrefijo = await editorialCoherenteConISBN(db, r.isbn, edEdicion && !esEditorialFalsa(edEdicion) ? edEdicion : null, mismaEditorial);
        if (porPrefijo.prefijo) {
            edEdicion = porPrefijo.nombre;
            if (!documento.editorial || esEditorialFalsa(documento.editorial)) documento.editorial = porPrefijo.nombre;
        }
        if (confirmada && edEdicion && !esEditorialFalsa(edEdicion) && typeof documento.editorial === 'string'
            && documento.editorial && !mismaEditorial(documento.editorial, edEdicion)) {
            documento.alertas_agente = [...(documento.alertas_agente || []), `Editorial «${documento.editorial}» sustituida por «${edEdicion}», la de la edición identificada.`];
            documento.editorial = edEdicion;
        }
        // TODO lo que la cascada GRATUITA sabe de ESE ISBN (OpenLibrary, Google Books, DNB/BnF): sinopsis, páginas,
        // materias, Dewey/LCC… — así el libro entra COMPLETO y no espera a un cotejo posterior. Solo rellena huecos.
        const porIsbn = await buscarMetadatosExternos(documento.titulo, '', null, {
            incluirSinopsis: true, incluirCdu: false, isbnsArchivo: variantesISBN(r.isbn), idioma: documento.idioma || null, sinIA: true,
        }).catch(() => null);
        if (porIsbn) {
            const huecos = huecosEscalares(documento, porIsbn).set;
            delete huecos.cdu_autoridad;   // la CDU no entra como «hueco»: se decide por PRIORIDAD, abajo
            Object.assign(documento, huecos);
            if (porIsbn.cdu && porIsbn.cdu_fuente === 'bne' && cduDeAutoridadFiable(documento, porIsbn)) {
                const elegida = mejorCdu([
                    documento.cdu ? { cdu: documento.cdu, fuente: documento.cdu_fuente || 'clasificador' } : null,
                    { cdu: porIsbn.cdu, fuente: 'bne' },
                ]);
                if (elegida && elegida.cdu !== documento.cdu) { documento.cdu = elegida.cdu; documento.cdu_fuente = elegida.fuente; }
            }
            if (Array.isArray(porIsbn.contribuciones_nombres) && porIsbn.contribuciones_nombres.length && !(documento.contribuciones_nombres?.length)) {
                documento.contribuciones_nombres = porIsbn.contribuciones_nombres;
            }
        }

        const alerta = r.estado === 'dudoso'
            ? `ISBN DUDOSO ${r.isbn} (${r.via}: ${r.motivo}); el fichero no traía ISBN — corrígelo en la ficha si no es tu edición.`
            : r.estado === 'provisional'
            ? `ISBN PROVISIONAL ${r.isbn} (${r.via}: ${r.motivo}); el fichero no traía ISBN — confírmalo o cámbialo en la ficha si quieres.`
            : `ISBN ${r.isbn} identificado por autoridad (${r.via}: ${r.motivo}); el fichero no traía ISBN.`;
        documento.alertas_agente = [...(documento.alertas_agente || []), alerta];
        console.log(`   📚 ${alerta}`);

        // Con título fiable, CDU real e ISBN, el libro está identificado (el enriquecimiento lo dejó «pendiente»
        // porque entonces no había ISBN).
        const cduReal = !['', '0', '00', '000'].includes(String(documento.cdu || '').trim());
        if (documento.estado_verificacion === 'pendiente' && cduReal && !documento.titulo_artefacto) {
            documento.estado_verificacion = 'completado';
            documento.alertas_agente = documento.alertas_agente.filter((a) => !/^Identificación incompleta/.test(a));
        }
    } catch (e) {
        console.warn(`   ⚠️  Identificación de la edición por autoridad falló (${e.message}): se sigue sin ISBN.`);
    }
}

/**
 * Ingesta completa de UN recurso (1 archivo o grupo de imágenes del mismo libro/revista):
 *   extracción → enriquecimiento → persistencia → copia a estructura CDU → enlace de rutas.
 *
 * Lanza ErrorIdentificacion (→ Cuarentena) o ErrorInfraestructura (→ Reintentos); el documento
 * parcial se adjunta a los errores de infraestructura para poder reanudar.
 *
 * @param entrada { rutas: string[], contexto?: { ubicacion } }
 */
/**
 * SOPORTE: lo decide la VÍA DE ENTRADA, no el contenido (regla del usuario, 3-nov). Solo es «papel» lo que llega
 * por una captura del panel (cámara, fotos del ejemplar: contexto.soporte = 'papel'). Unas imágenes dejadas en el
 * Inbox, subidas como fichero o reingresadas son un documento DIGITAL escaneado (casi siempre un artículo): se unen
 * en un PDF sin recomprimir (escaneo-a-pdf) y siguen el camino de cualquier PDF. Antes, menos de 12 imágenes se
 * tomaban por fotos de un libro en papel. Devuelve { pdf, dir } o null si no aplica o no se pudo (entonces sigue
 * por el camino de las imágenes, como antes).
 */
const RE_IMAGEN_ESCANEO = /\.(jpe?g|png|tiff?)$/i;
async function imagenesComoPdfDigital(rutas, contexto) {
    if (contexto.soporte === 'papel' || !rutas?.length || !rutas.every((r) => RE_IMAGEN_ESCANEO.test(r))) return null;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'imagenes-pdf-'));
    const orden = [...rutas].sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'es', { numeric: true }));
    const carpeta = path.basename(path.dirname(rutas[0]));
    const nombre = (rutas.length > 1 && carpeta && !/^(inbox|uploads?|tmp|temp)$/i.test(carpeta) ? carpeta : path.parse(orden[0]).name)
        .replace(/[<>:"/\\|?*]+/g, ' ').trim() || 'escaneo';
    const pdf = path.join(dir, `${nombre}.pdf`);
    const r = await imagenesAPdf(orden, pdf);
    if (!r.ok) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        console.warn(`  ⚠️  ${rutas.length} imagen(es) no se pudieron unir en un PDF (${r.motivo}): siguen como imágenes.`);
        return null;
    }
    console.log(`  📄 ${rutas.length} imagen(es) → «${path.basename(pdf)}» (${r.paginas} págs.): documento digital escaneado, no papel.`);
    return { pdf, dir };
}

async function ingestarRecursoInterno({ rutas, contexto = {} }) {
    const digital = await imagenesComoPdfDigital(rutas, contexto);
    if (digital) {
        // Los originales los retira quien llamó (el vigilante los recicla con su unidad); el PDF temporal, aquí.
        try { return await ingestarRecursoInterno({ rutas: [digital.pdf], contexto }); }
        finally { await fs.rm(digital.dir, { recursive: true, force: true }).catch(() => {}); }
    }
    // 0. ATAJO POR HASH: si el fichero ya está archivado (hash idéntico) no malgastar OCR/visión/APIs;
    //    si el doc existe pero su fichero falta, restaurarlo con el entrante. (Ver atajoPorHash.)
    const atajo = await atajoPorHash(rutas, contexto);
    if (atajo) return atajo;

    // 1. Extracción + enriquecimiento.
    const { documento, activos, forzarNuevo } = await procesarRecurso({ rutas, contexto });

    // 1a. IDENTIFICAR LA EDICIÓN de un libro que llega SIN ISBN por ninguna vía (el ripeo se lo quitó: típico de
    // ePubLibre). Con lo que sí sabemos —título, autor, editorial, colección y su nº— se busca ESA edición por
    // autoridad (identificar-edicion: Fichero local; en español, también la BNE en línea) con reglas estrictas.
    // Una sola edición confirmada → su ISBN y los huecos que traiga; varias → quedan como candidatas en el
    // documento y la ficha pregunta «¿Cuál es tu edición?». Best-effort: nunca rompe la ingesta.
    // Antes, el título que es su propio autor (0b): con el título bueno la edición también se encuentra.
    if (rutas.length === 1) await corregirTituloAutorEnIngesta(documento, path.basename(rutas[0]));
    await identificarEdicionEnIngesta(documento);

    // 1bis. CONTRASTE CON LA CDU DE LA CARPETA (agente de estructura, fase 3). Aquí y no antes: la CDU ya es la
    // definitiva del pipeline (identificadores → Fichero → tablas), y aún no se ha guardado ni se ha calculado
    // la carpeta física, que sale de ella — así el libro cae YA en su sitio. En un tomo de obra, la obra nace
    // con esta CDU y la heredan todos sus tomos. La carpeta solo RELLENA o PRECISA; si contradice, AVISA
    // (ver contrastarCduCarpeta: los identificadores del fichero mandan sobre las pistas).
    // Las revistas no: su CDU va por la cabecera, no por la carpeta donde se soltó el número.
    const cduCarpeta = contexto.perfil?.materia_cdu;
    // La CDU de la carpeta es una PISTA: no toca una CDU con autoridad (impresa en el libro, de la BNE o manual).
    if (cduCarpeta && documento.tipo_recurso !== 'revista' && rangoFuente(documento.cdu_fuente) < RANGO_CDU.bne) {
        const nombreCarpeta = rutas[0] ? path.basename(path.dirname(rutas[0])) : null;
        const r = contrastarCduCarpeta(documento.cdu, cduCarpeta, nombreCarpeta);
        if (r.accion === 'rellenar' || r.accion === 'precisar') documento.cdu = r.cdu;
        if (r.alerta) {
            documento.alertas_agente = [...(documento.alertas_agente || []), r.alerta];
            console.log(`   🏷️  ${r.alerta}`);
        }
    }

    // 1quater. REFINAR UNA CDU GRUESA («51», «8», 000) antes de guardar, para que el libro entre ya en su rama fina
    // (utils/refinar-cdu.js, el mismo motor de la campaña «Refinar CDU»): solo los pasos SIN IA y sin red —la CDU
    // de la BNE del Fichero por ISBN, las tablas Dewey/LCC y el árbol oficial (UDC Summary) por el título—. Solo
    // refina dentro de la misma rama; lo que no resuelva lo hará la campaña. Best-effort: nunca rompe la ingesta.
    if (documento.tipo_recurso !== 'revista' && !documento.cdu_manual && esCduGruesa(documento.cdu)) {
        try {
            const { decisiones } = await decidirLote(await conectarDB(), [documento], { conIA: false, enLinea: false, hermanos: false });
            const d = decisiones[0];
            if (d) {
                const aviso = `CDU refinada al ingerir: «${documento.cdu || '000'}» → «${d.cdu}» (${d.via}).`;
                documento.alertas_agente = [...(documento.alertas_agente || []), aviso];
                console.log(`   🔬 ${aviso}`);
                documento.cdu = d.cdu;
                if (d.fuente === 'bne' && rangoFuente(documento.cdu_fuente) < RANGO_CDU.bne) documento.cdu_fuente = 'bne';
            }
        } catch (e) {
            console.warn(`   ⚠️ Refinar la CDU al ingerir falló (sigue con la que tenía): ${e.message}`);
        }
    }

    // 1ter. CABECERA DE REVISTA de la carpeta (agente de estructura). Si el documento ES una revista y la guía da la
    // cabecera canónica (y su ISSN, ya comprobado contra fuentes fiables), el número se cuelga de ella aunque su
    // nombre de fichero sea críptico («HIV_163_0719.pdf») o no se le haya podido leer el ISSN. Solo RELLENA: si
    // el fichero trae OTRO ISSN, es de otra publicación y manda el suyo (se avisa y no se toca la cabecera).
    const perfilRevista = contexto.perfil || {};
    if (documento.tipo_recurso === 'revista' && (perfilRevista.cabecera || perfilRevista.issn)) {
        const choca = perfilRevista.issn && documento.issn && documento.issn !== perfilRevista.issn;
        if (choca) {
            const aviso = `El ISSN del fichero (${documento.issn}) no es el de la carpeta (${perfilRevista.issn}, «${perfilRevista.cabecera || '?'}»): se conserva el del fichero.`;
            documento.alertas_agente = [...(documento.alertas_agente || []), aviso];
            console.log(`   📰 ${aviso}`);
        } else {
            if (perfilRevista.cabecera) documento.cabecera_nombre = perfilRevista.cabecera;   // lo consume motor-catalogo (2d)
            // La colección «de carpeta» no aplica a un número con cabecera: su agrupación ES la cabecera. Si se dejara,
            // motor-catalogo crearía antes (paso 2b) una colección de LIBROS con ese nombre, que la cabecera heredaría.
            if (perfilRevista.cabecera && contexto.coleccion && documento.coleccion_nombre === contexto.coleccion) delete documento.coleccion_nombre;
            if (perfilRevista.issn && !documento.issn) {
                documento.issn = perfilRevista.issn;
                documento.alertas_agente = [...(documento.alertas_agente || []),
                    `ISSN ${perfilRevista.issn} de la guía de la carpeta (cabecera «${perfilRevista.cabecera || perfilRevista.issn}»).`];
            }
            // CDU de la PUBLICACIÓN (la da el agente al inspeccionar la carpeta, o la visión con la portada y el sumario
            // delante). MANDA sobre la del número: un número no trae CDU propia, y la que llevara salía de adivinar por
            // su título (medido: L'Histoire 2016 recibió un Dewey 741.5 de «Heartstopper» por llamarse «1.pdf»). Viaja
            // también a motor-catalogo (2d) como `cabecera_cdu`, para que CORRIJA la de la cabecera si no coincide:
            // sin eso, una cabecera nacida con una CDU equivocada se la imponía a todos sus números.
            if (perfilRevista.materia_cdu) {
                const previa = String(documento.cdu || '').trim();
                if (previa !== perfilRevista.materia_cdu) {
                    documento.alertas_agente = [...(documento.alertas_agente || []),
                        `CDU ${perfilRevista.materia_cdu} de la publicación (guía de la carpeta)${['', '0', '000'].includes(previa) ? '' : `; la deducida para el número (${previa}) se descarta`}.`];
                }
                documento.cdu = perfilRevista.materia_cdu;
                documento.cabecera_cdu = perfilRevista.materia_cdu;
            }
            // Datos de la PUBLICACIÓN leídos en su portada al inspeccionar la carpeta (afinar-guias · visión): la
            // editorial rellena la del número; la descripción y la señal de «nombre leído en la portada» viajan a la
            // cabecera (2d).
            if (perfilRevista.editorial_probable && !documento.editorial) documento.editorial = perfilRevista.editorial_probable;
            if (perfilRevista.descripcion) documento.cabecera_descripcion = perfilRevista.descripcion;
            if (perfilRevista.cabecera_verificada) documento.cabecera_verificada = true;
            // FECHA Y NÚMERO con lo que sabe la carpeta: su periodo (los años de su nombre), qué significan los números
            // de los ficheros («1.pdf» … «12.pdf» = meses) y un número de muestra leído en la portada del primero.
            for (const a of afinarFechaNumero(documento, { perfil: perfilRevista, nombreFichero: path.basename(rutas[0] || ''), rutaCarpetas: perfilRevista.materia_ruta })) {
                documento.alertas_agente = [...(documento.alertas_agente || []), a];
                console.log(`   📅 ${a}`);
            }
            // TÍTULO: si es solo un resto del nombre del fichero («2DAIssue.073.»), se compone con la cabecera:
            // «2DArtist nº 73 (enero 2012)». Un título de verdad (el tema de portada) se conserva.
            if (perfilRevista.cabecera && tituloEsDelFichero(documento.titulo, path.basename(rutas[0] || ''))) {
                const nuevo = tituloDeNumero(perfilRevista.cabecera, documento);
                documento.alertas_agente = [...(documento.alertas_agente || []), `Título «${documento.titulo}» (del nombre del fichero) → «${nuevo}».`];
                documento.titulo = nuevo;
            }
            // ESTADO: el enriquecimiento lo calculó ANTES de que la guía aportara el ISSN y la CDU (y lo dejó
            // «pendiente… requiere revisión humana»). Con título, CDU real e ISSN, el número está identificado.
            const cduReal = !['', '0', '000'].includes(String(documento.cdu || '').trim());
            if (documento.estado_verificacion === 'pendiente' && documento.issn && cduReal && documento.titulo && !documento.titulo_artefacto) {
                documento.estado_verificacion = 'completado';
                documento.alertas_agente = (documento.alertas_agente || []).filter((a) => !/^Identificación incompleta/.test(a));
            }
        }
    }

    // Añadir nombre_archivo y hash antes de catalogar.
    // El nombre_archivo permite detectar re-procesamientos del mismo fichero (vs nuevas versiones);
    // el hash_contenido detecta copias exactas aunque el nombre difiera (ej. "X (1).epub").
    // Solo para recursos de un solo archivo (el hash de un grupo de imágenes no tiene sentido).
    // Con VARIAS fotos el nombre también va ANTES de deduplicar (el de la primera, el mismo que guarda luego
    // `campos`): sin él, la guarda «otro fichero = otro documento» de motor-catalogo no podía actuar y un número de
    // revista en fotos actualizaba la ficha de un PDF (informe de BiblioLud K-4, 30-dic).
    if (rutas.length > 1 && !documento.nombre_archivo) documento.nombre_archivo = nombreEnCatalogo(rutas[0]);
    if (rutas.length === 1) {
        documento.nombre_archivo = nombreEnCatalogo(rutas[0]);
        try {
            documento.hash_contenido = await calcularHashArchivo(rutas[0]);
        } catch (e) {
            console.warn(`[Servicio] Hash no calculado para ${path.basename(rutas[0])}: ${e.message}`);
        }
    }

    // 2. Persistencia (insertar/actualizar). Adjuntamos el doc a fallos de infra para reanudar.
    //    serieAuto (drop por carpeta): si el doc no trae número de serie, motor-catalogo le asigna
    //    el siguiente incremental dentro de su colección.
    let resultado;
    try {
        resultado = await procesarCatalogo(documento, { serieAuto: !!contexto.serieAuto, forzarNuevo: !!forzarNuevo });
    } catch (e) {
        // Un fallo de CONEXIÓN con Mongo ES infraestructura, aunque el driver no lo etiquete. Se marca AQUÍ,
        // en origen, para que todo el enrutado aguas abajo (vigilante y API) lo mande a Reintentos —copia y
        // reproceso— en vez de a Cuarentena como «sin identificar», que es un juicio sobre el contenido de un
        // fichero que ni siquiera se pudo consultar.
        if (!e.tipo && esFalloDeConexionMongo(e)) e.tipo = 'infraestructura';
        if (e.tipo === 'infraestructura') e.documentoParcial = documento;
        throw e;
    }

    // DUPLICADO sospechado (hash idéntico, o mismo ISBN con fichero de otro nombre): se CONFIRMA por
    // HASH DE CONTENIDO antes de decidir. "Hashear ambos si no lo están ya": el recién llegado ya trae
    // hash (paso 1); del existente se usa el suyo o se calcula de su fichero en el árbol CDU (y se
    // guarda, para no repetirlo). Idéntico → se BORRA el recién llegado (es el mismo fichero); distinto
    // → Cuarentena/duplicados para revisión humana (nada se pierde). NOTA: con la dedup por ISBN+formato
    // de motor-catalogo, los formatos distintos del mismo libro ya NO llegan aquí (se insertan aparte).
    if (resultado.operacion === 'duplicado_exacto' || resultado.operacion === 'posible_duplicado') {
        const idExist = String(resultado._id);
        const hashNuevo = documento.hash_contenido
            || (rutas.length === 1 ? await calcularHashArchivo(rutas[0]).catch(() => null) : null);
        let hashExistente = resultado.hash_contenido || null;
        if (!hashExistente) {
            try {
                const original = await archivoOriginal(carpetaDeDoc(resultado), resultado.nombre_archivo);
                if (original) {
                    hashExistente = await calcularHashArchivo(original);
                    if (hashExistente) await actualizarDocumento(resultado._id, { hash_contenido: hashExistente }).catch(() => {});
                }
            } catch { /* sin fichero del existente: no comparable → se trata como distinto (a duplicados) */ }
        }
        const identico = !!(hashNuevo && hashExistente && hashNuevo === hashExistente);
        const comun = {
            _id: resultado._id, duplicado: true,
            estado: resultado.estado_verificacion,
            isbn: resultado.isbn || null, issn: resultado.issn || null,
            carpeta: null, rutaWeb: resultado.ruta_base || null, copiaIntegra: false,
            ya_existia: true, fecha_ingreso: resultado.fecha_ingreso || null, ubicacion: resultado.ubicacion || null,
            documento: { ...resultado },
        };
        if (identico) {
            // REGLA DE SEGURIDAD (usuario): el ÚNICO fs.rm de un fichero permitido es un duplicado por hash con
            // su copia ARCHIVADA PRESENTE FÍSICAMENTE en la ruta. `hashExistente` pudo salir de la BD aunque el
            // fichero falte, así que se comprueba el disco AQUÍ, antes de borrar el único ejemplar.
            const original = await archivoOriginal(carpetaDeDoc(resultado), resultado.nombre_archivo).catch(() => null);
            if (original) {
                for (const r of rutas) { await fs.chmod(r, 0o666).catch(() => {}); await fs.rm(r, { force: true }).catch(() => {}); }
                console.log(`  🗑️  Duplicado EXACTO (hash) de ${idExist}, copia archivada PRESENTE: «${path.basename(rutas[0])}» → borrado.`);
                return { ...comun, operacion: 'duplicado_exacto', accion: 'borrado' };
            }
            // La copia archivada FALTA → el entrante (mismo contenido) la RESTAURA en la carpeta del doc; NUNCA
            // se borra a ciegas dejando cero ejemplares.
            try {
                const carpeta = carpetaDeDoc(resultado);
                await fs.mkdir(carpeta, { recursive: true });
                const destino = path.join(carpeta, resultado.nombre_archivo || path.basename(rutas[0]));
                await fs.copyFile(rutas[0], destino);
                const [o, d] = await Promise.all([fs.stat(rutas[0]), fs.stat(destino)]);
                if (o.size === d.size) {
                    for (const r of rutas) { await fs.chmod(r, 0o666).catch(() => {}); await fs.rm(r, { force: true }).catch(() => {}); }
                    console.log(`  ♻️  Duplicado EXACTO de ${idExist} pero su fichero FALTABA → RESTAURADO con el entrante en ${carpeta}.`);
                    return { ...comun, operacion: 'restaurado', accion: 'restaurado' };
                }
            } catch (e) { console.warn(`  ⚠️  No se pudo restaurar el fichero de ${idExist}: ${e.message} → a Cuarentena/duplicados.`); }
            // No se pudo restaurar → NO borrar el entrante: cae al flujo de duplicado (Cuarentena/duplicados) de abajo.
        }
        // Hash DISTINTO (contenido distinto) → POLÍTICA "solo se borra un fichero si ya existe OTRO
        // IDÉNTICO por hash en el archivo": aquí NO se borra ni se reemplaza NADA. Se conservan AMBOS;
        // el entrante se deja en Cuarentena/duplicados para deduplicación manual posterior (nada se pierde).
        console.log(`  ↔ Duplicado de ${idExist} (mismo identificador, contenido distinto): conservado en Cuarentena/duplicados (no se borra ni reemplaza).`);
        await enviarACuarentena(rutas, {
            titulo: documento.titulo,
            identificador: documento.isbn || documento.issn || documento.titulo,
            error: { tipo: 'duplicado', mensaje: 'Mismo identificador, contenido distinto: conservado para dedup manual.' },
            documento_existente_id: idExist,
            fase: 'catalogo',
        });
        return { ...comun, operacion: 'duplicado', accion: 'cuarentena' };
    }

    // 3. Gestión de archivos: copiar a <CDU>/<libros|revistas>/.../.
    const argsRuta = {
        cdu: resultado.cdu || documento.cdu,
        tipo_recurso: documento.tipo_recurso,
        isbn: resultado.isbn,
        issn: resultado.issn,
        id: resultado._id,
        año_edicion: resultado.año_edicion || documento.año_edicion,
        mes_publicacion: resultado.mes_publicacion || documento.mes_publicacion,
        titulo: resultado.titulo || documento.titulo,
        // Tomo de obra multivolumen: TODOS los tomos viven JUNTOS en /CDU/<cdu>/obras/<isbn_obra | título>/.
        // motor-catalogo IGUALA isbn_obra, obra_titulo y CDU de todos los tomos al valor CANÓNICO de la obra,
        // así que un tomo añadido después cae SIEMPRE en la misma carpeta (carpeta por isbn_obra si la obra lo
        // tiene, si no por título).
        obra: (resultado.obra || documento.obra)
            ? (resultado.isbn_obra || documento.isbn_obra || resultado.obra_titulo || documento.obra_titulo || String(resultado.obra || documento.obra))
            : null,
        volumen_numero: resultado.volumen_numero != null ? resultado.volumen_numero : documento.volumen_numero,
    };
    let rc = rutaCatalogo(argsRuta);
    let carpetaFs = path.join(DIR_CDU, rc.relativa);

    // Colisión de carpeta: si esto es un documento NUEVO y la carpeta destino ya la ocupa OTRO
    // documento (otra edición del mismo ISBN, u OTRO número de revista del mismo año/cabecera cuando
    // falta el mes), disambiguamos la hoja con un sufijo del _id. Así cada documento tiene SU carpeta
    // (1 doc ↔ 1 carpeta) y nunca se pisan ficheros ni sidecars (registro.json/portada). Aplica también
    // a revistas (antes excluidas, lo que mezclaba números del mismo año en una sola carpeta).
    if (resultado.operacion === 'insercion'
        && await carpetaOcupadaPorOtroDoc(carpetaFs, rc.web, resultado._id)) {
        rc = rutaCatalogo({ ...argsRuta, discriminador: String(resultado._id).slice(-6) });
        carpetaFs = path.join(DIR_CDU, rc.relativa);
    }
    let imagenes = [], portada = null, originalesOk = [];
    try {
        ({ imagenes, portada, originalesOk } = await copiarArchivos(carpetaFs, rc.web, rutas, activos));
    } catch (e) {
        console.warn(`[Servicio] Gestión de archivos incompleta: ${e.message}`);
    }
    // La copia es íntegra solo si TODOS los originales se copiaron y verificaron (tamaño).
    // El vigilante solo borra del Inbox cuando esto es true (no perder originales).
    const copiaIntegra = originalesOk.length === rutas.length;

    // 4. Enlazar rutas en el documento (best-effort; el doc ya está catalogado). Se guarda el
    //    nombre real del archivo original (para recuperarlo/descargarlo; el título normalizado
    //    no basta). Para grupos de imágenes, la lista completa de nombres.
    const campos = { ruta_base: rc.web, nombre_archivo: nombreEnCatalogo(rutas[0]) };
    if (rutas.length > 1) campos.archivos_originales = rutas.map(r => nombreEnCatalogo(r));
    if (imagenes.length) campos.imagenes = imagenes;
    if (portada) campos.portada = portada;
    // HUELLA DEL HASH: tamaño y fecha de modificación del fichero YA COPIADO al árbol CDU. Si alguien lo modifica
    // después (quitar una página, anotarlo…), dejarán de coincidir y se detectará que el hash quedó viejo
    // (utils/hash-doc.js). Solo con un único fichero y el hash de ESTE contenido.
    if (copiaIntegra && rutas.length === 1 && documento.hash_contenido) {
        const st = await fs.stat(path.join(carpetaFs, nombreEnCatalogo(rutas[0]))).catch(() => null);
        if (st) Object.assign(campos, { hash_fecha: new Date(), hash_mtime: st.mtimeMs, hash_tamano: st.size });
    }
    try {
        await actualizarDocumento(resultado._id, campos);
    } catch (e) {
        console.warn(`[Servicio] No se pudieron enlazar las rutas: ${e.message}`);
    }

    // Snapshot legible: 'documento' conserva autores/editorial por NOMBRE (procesarCatalogo
    // trabaja sobre una copia, no muta este objeto), ideal para inspección/JSON.
    const documentoLegible = {
        ...documento, ...campos,
        isbn: resultado.isbn, issn: resultado.issn, cdu: resultado.cdu,
        _id: String(resultado._id), operacion: resultado.operacion,
    };
    delete documentoLegible._portadas_remotas;
    // Contribuciones por NOMBRE para el sidecar/MARC (aquí ya vienen como [{nombre,rol}]; el ObjectId lo
    // resolvió procesarCatalogo sobre su copia). Fuera el campo de trabajo.
    if (Array.isArray(documento.contribuciones_nombres) && documento.contribuciones_nombres.length)
        documentoLegible.contribuciones = documento.contribuciones_nombres;
    delete documentoLegible.contribuciones_nombres;

    // 5. Guardar, junto a los archivos, el registro en JSON y en MARC 21 (MARCXML).
    try {
        const base = JSON.parse(JSON.stringify(documentoLegible));
        delete base.operacion;
        await fs.writeFile(path.join(carpetaFs, 'registro.json'), JSON.stringify(base, null, 2), 'utf8');
        await fs.writeFile(path.join(carpetaFs, 'registro.marc.xml'), aMARCXML(base), 'utf8');
    } catch (e) {
        console.warn(`[Servicio] No se pudieron escribir los registros JSON/MARC: ${e.message}`);
    }

    // 5b. Índice de búsqueda (FTS local): refleja el doc recién catalogado/actualizado para que la
    //     búsqueda lo encuentre al instante. Best-effort: un fallo del índice no afecta a la ingesta
    //     (la búsqueda cae a Mongo si el índice no está disponible).
    try { await indexarDoc(await conectarDB(), resultado._id); }
    catch (e) { console.warn(`[Servicio] No se pudo indexar para búsqueda: ${e.message}`); }
    // Recuento de libros de sus autores/editorial (utils/recuentos-entidades.js; nunca lanza).
    await recontarDocPorId(await conectarDB(), resultado._id);

    // 5c. ¿CAPÍTULO colado? Un PDF pequeño con co-capítulos SEGUROS ya catalogados (mismo ISBN, obra o título,
    //     ingeridos a la vez) se apunta en la selección «Capítulos por unir» para unirlos desde el panel. No une
    //     solo: los capítulos de «Elements of Photonics» venían mezclados con 80 libros enteros en una carpeta de
    //     materia, donde la detección por carpeta no los ve (4-nov). Best-effort.
    if (resultado.operacion === 'insercion') {
        try {
            const { anotarCoCapitulosEnIngesta } = await import('./utils/unir-capitulos.js');
            const n = await anotarCoCapitulosEnIngesta(await conectarDB(), resultado._id);
            if (n) console.log(`   📑 «${documento.titulo}» parece capítulo de un libro (${n} co-capítulo/s ya catalogados): a la selección «Capítulos por unir».`);
        } catch (e) { console.warn(`[Servicio] co-capítulos: ${e.message}`); }
    }

    // 5d. ¿OTRA VERSIÓN de un libro que ya está (mismo ISBN y título: el EPUB de un libro que ya tenías en PDF,
    //     otro escaneo)? UNA FICHA POR LIBRO (decisión del usuario, 22-dic): si es seguro, el fichero pasa a la carpeta
    //     de la ficha existente como versión (selector de textos) y sus datos rellenan los huecos; la ficha nueva se
    //     archiva y su id redirige. Si no es seguro, ambos van a «Versiones por revisar». Best-effort.
    let version = null;
    if (resultado.operacion === 'insercion' && copiaIntegra) {
        try {
            const { anexarComoVersionEnIngesta } = await import('./utils/fusionar-versiones.js');
            version = await anexarComoVersionEnIngesta(await conectarDB(), resultado._id);
            // Sin otra ficha con su ISBN: ¿la MISMA EDICIÓN con otro ISBN (el del ebook frente al impreso, el EPUB y
            // el MOBI) o sin él? Misma editorial, año y autores; nunca otra edición, otra traducción ni un clásico con
            // muchas ediciones (utils/misma-edicion.js, regla del usuario 24-dic).
            if (!version) {
                const { anexarMismaEdicionEnIngesta } = await import('./utils/misma-edicion.js');
                version = await anexarMismaEdicionEnIngesta(await conectarDB(), resultado._id);
            }
            const queUne = version?.porEdicion ? 'la misma edición (con otro ISBN)' : 'otra versión';
            if (version?.fusionado) console.log(`   🔗 «${documento.titulo}»: ${queUne} de un libro ya catalogado → adjuntada a su ficha ${version.principal}.`);
            else if (version?.revisar) console.log(`   🔗 «${documento.titulo}»: ${version.porEdicion ? 'parece la misma edición que otro (otro ISBN)' : 'mismo ISBN y título que otro'}, pero no se une solo (${version.motivo}) → «${version.porEdicion ? 'Ediciones' : 'Versiones'} por revisar».`);
        } catch (e) { console.warn(`[Servicio] versiones: ${e.message}`); }
    }
    if (version?.fusionado) {
        const db = await conectarDB();
        const p = await db.collection('biblioteca').findOne({ _id: new ObjectId(version.principal) }, { projection: { ruta_base: 1, estado_verificacion: 1, isbn: 1, issn: 1, fecha_ingreso: 1, ubicacion: 1 } });
        if (p) {
            return {
                _id: p._id,
                operacion: 'version_anadida',
                estado: p.estado_verificacion || documento.estado_verificacion,
                isbn: p.isbn || resultado.isbn || null,
                issn: p.issn || null,
                carpeta: carpetaDeDoc(p),
                rutaWeb: p.ruta_base,
                copiaIntegra,
                documento: { ...documentoLegible, _id: String(p._id), operacion: 'version_anadida' },
                ya_existia: true,
                fecha_ingreso: p.fecha_ingreso || null,
                ubicacion: p.ubicacion || null,
            };
        }
    }

    // 6. CONFORMAR AL INGERIR (opcional): corre el Conformador sobre el doc recién catalogado para
    //    "acertar desde el principio" en ingestas sueltas/manuales. FIRE-AND-FORGET: no bloquea la cola
    //    del Inbox (como resolverObraPorIsbn). Por defecto OFF; se activa con el toggle global
    //    CONFORMAR_AL_INGERIR=1 o por petición (contexto.conformar). Import dinámico: solo se carga si toca.
    if (process.env.CONFORMAR_AL_INGERIR === '1' || contexto.conformar) {
        import('./mantenimiento/conformador.js')
            .then(({ conformarAlIngerir }) => conformarAlIngerir(resultado._id))
            .then(r => { if (r?.ok && r.cambios) console.log(`   🧹 Conformado al ingerir (${r.cambios} cambio/s): ${documento.titulo || resultado._id}.`); })
            .catch(() => {});
    }

    return {
        _id: resultado._id,
        operacion: resultado.operacion,
        estado: documento.estado_verificacion,
        isbn: resultado.isbn || null,
        issn: resultado.issn || null,
        carpeta: carpetaFs,
        rutaWeb: rc.web,
        copiaIntegra,          // el vigilante solo borra del Inbox si esto es true
        documento: documentoLegible,
        // Aviso «ya ingresado»: si actualizó un doc que ya existía, su fecha de ingreso y ubicación reales.
        ya_existia: resultado.operacion === 'actualizacion',
        fecha_ingreso: resultado.fecha_ingreso || null,
        ubicacion: resultado.ubicacion || null,
    };
}

/**
 * ALTA POR ISBN (sin fichero): crea un documento a partir de los metadatos del Fichero local (+ ediciones
 * del usuario) y de la(s) portada(s) elegidas (por URL o subida). Reutiliza el motor de catálogo y la copia
 * de archivos del pipeline, pero SIN extracción ni visión: el ISBN es el pivote y los datos ya vienen dados,
 * así que NO se gasta IA en identificar. Pensado para catalogar libros FÍSICOS a mano con su código de barras.
 *   base      = { titulo, subtitulo, autores[], editorial, isbn, idioma, paginas, año_edicion, dewey, lcc,
 *                 cdu, sinopsis, categorias[], coleccion_nombre }  (metadatos del Fichero + ediciones)
 *   activos   = [{ tipo:'portada'|'imagen', url?|base64?, origen }]  (la portada primero)
 *   contexto  = { ambito, estanteria, coleccion, obra }
 *   completar = true → enriquecer (APIs, conservador) + resolver CDU de forma SÍNCRONA antes de insertar;
 *               false → alta rápida (queda pendiente; el Conformador la perfeccionará luego).
 */
export async function altaPorISBN({ base = {}, activos = [], contexto = {}, completar = false }) {
    let documento;
    if (completar) {
        documento = await enriquecerMetadatos({ ...base, formatos: ['papel'], tipo_recurso: 'libro' },
            { ...contexto, tipo_recurso: 'libro', formatos: ['papel'] });
    } else {
        documento = { ...base, formatos: ['papel'], tipo_recurso: 'libro', estado_verificacion: 'pendiente' };
    }
    documento.tipo_recurso = documento.tipo_recurso || 'libro';
    documento.formatos = (documento.formatos && documento.formatos.length) ? documento.formatos : ['papel'];
    if (!documento.idioma) documento.idioma = base.idioma || 'es';

    // Sin título no se puede catalogar (lo exige el $jsonSchema). Con `completar` se acaba de intentar
    // recuperarlo de las APIs/IA (enriquecerMetadatos); si aun así no hay título, el ISBN no está en ninguna
    // fuente → error claro para el panel, en lugar de un fallo de validación de esquema (121) más adelante.
    if (!documento.titulo || !String(documento.titulo).trim()) {
        throw new Error('No se pudo determinar el título (ni en el Fichero ni en las APIs online). Escribe al menos el título y pulsa «Crear».');
    }

    // CDU obligatoria ($jsonSchema). Fichero.cdu → mapear dewey/lcc (cache/API/IA) → placeholder '0'.
    if (!documento.cdu) {
        try {
            const rcdu = await resolverCDU({ dewey: documento.dewey, lcc: documento.lcc, categorias: documento.categorias || [], titulo: documento.titulo, autor: (documento.autores || [])[0], sinopsis: documento.sinopsis });
            if (rcdu && rcdu.cdu) documento.cdu = rcdu.cdu;
        } catch (e) { console.warn(`[AltaISBN] CDU no resuelta: ${e.message}`); }
    }
    if (!documento.cdu) { documento.cdu = '0'; documento.estado_verificacion = documento.estado_verificacion || 'pendiente'; }

    // Ubicación ($jsonSchema exige {ambito, estanteria}); colección/obra como señales del pipeline.
    documento.ubicacion = {
        ambito: contexto.ambito || (documento.ubicacion && documento.ubicacion.ambito) || 'Sin asignar',
        estanteria: contexto.estanteria || (documento.ubicacion && documento.ubicacion.estanteria) || 'Sin asignar',
    };
    if (contexto.coleccion) documento.coleccion_nombre = contexto.coleccion;
    if (contexto.obra) documento.obra_titulo = contexto.obra;
    // Dimensiones medidas con el tapete en el cliente (ancho_cm/alto_cm) → viajan tal cual, sin re-medir.
    if (contexto.dimensiones && contexto.dimensiones.ancho_cm && contexto.dimensiones.alto_cm) {
        documento.ancho_cm = contexto.dimensiones.ancho_cm;
        documento.alto_cm = contexto.dimensiones.alto_cm;
    }
    documento.origen_ingesta = 'isbn';

    // Persistencia (dedup + refs autores/editorial + upsert).
    const resultado = await procesarCatalogo(documento, {});

    // Carpeta CDU + copia de imágenes (por URL/base64, sin fichero original) + enlazar rutas + sidecars.
    const argsRuta = {
        cdu: resultado.cdu || documento.cdu, tipo_recurso: documento.tipo_recurso,
        isbn: resultado.isbn, issn: resultado.issn, id: resultado._id,
        año_edicion: resultado.año_edicion || documento.año_edicion,
        titulo: resultado.titulo || documento.titulo,
        obra: (resultado.obra || documento.obra)
            ? (resultado.isbn_obra || documento.isbn_obra || resultado.obra_titulo || documento.obra_titulo || String(resultado.obra || documento.obra))
            : null,
        volumen_numero: resultado.volumen_numero != null ? resultado.volumen_numero : documento.volumen_numero,
    };
    let rc = rutaCatalogo(argsRuta);
    let carpetaFs = path.join(DIR_CDU, rc.relativa);
    if (resultado.operacion === 'insercion' && await carpetaOcupadaPorOtroDoc(carpetaFs, rc.web, resultado._id)) {
        rc = rutaCatalogo({ ...argsRuta, discriminador: String(resultado._id).slice(-6) });
        carpetaFs = path.join(DIR_CDU, rc.relativa);
    }
    let imagenes = [], portada = null, avisos = [];
    try { ({ imagenes, portada, avisos } = await copiarArchivos(carpetaFs, rc.web, [], activos)); }
    catch (e) {
        console.warn(`[AltaISBN] Imágenes no copiadas: ${e.message}`);
        if (activos.length) avisos = [{ motivo: `imágenes no copiadas: ${e.message}` }];
    }

    const campos = { ruta_base: rc.web };
    if (imagenes.length) campos.imagenes = imagenes;
    if (portada) campos.portada = portada;
    try { await actualizarDocumento(resultado._id, campos); } catch (e) { console.warn(`[AltaISBN] Rutas no enlazadas: ${e.message}`); }

    try {
        const snap = { ...documento, ...campos, isbn: resultado.isbn, cdu: resultado.cdu, _id: String(resultado._id) };
        delete snap._portadas_remotas;
        if (Array.isArray(documento.contribuciones_nombres) && documento.contribuciones_nombres.length)
            snap.contribuciones = documento.contribuciones_nombres;
        delete snap.contribuciones_nombres;
        await fs.writeFile(path.join(carpetaFs, 'registro.json'), JSON.stringify(snap, null, 2), 'utf8');
        await fs.writeFile(path.join(carpetaFs, 'registro.marc.xml'), aMARCXML(snap), 'utf8');
    } catch (e) { console.warn(`[AltaISBN] Sidecars no escritos: ${e.message}`); }

    try { await indexarDoc(await conectarDB(), resultado._id); } catch { /* índice best-effort */ }
    await recontarDocPorId(await conectarDB(), resultado._id);   // recuento de autores/editorial (nunca lanza)

    return {
        _id: String(resultado._id), operacion: resultado.operacion,
        titulo: resultado.titulo || documento.titulo, isbn: resultado.isbn || documento.isbn || null,
        cdu: resultado.cdu || documento.cdu, ruta_base: rc.web, portada: portada || null,
        ya_existia: resultado.operacion === 'actualizacion',
        fecha_ingreso: resultado.fecha_ingreso || null, ubicacion: resultado.ubicacion || null,
        // Lo que se pidió guardar y no se pudo (encargo 24, Y-2): antes solo quedaba en la consola y la respuesta
        // decía ok con portada null. Vacío cuando todo se guardó.
        avisos,
    };
}

/** ingestarRecurso con su IA anotada a nombre de «ingesta» en el contador de uso (utils/uso-ia.js). */
export function ingestarRecurso(...args) {
    return conOrigenIA('ingesta', () => ingestarRecursoInterno(...args));
}
