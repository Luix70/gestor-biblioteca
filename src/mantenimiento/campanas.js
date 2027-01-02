/**
 * CAMPAÑAS DE FONDO (backfill autorreparable al reposo).
 *
 * A diferencia del Conformador (`tareas.js`), que corre TODAS sus tareas por-documento con una sola
 * cadencia y se auto-sella por versión, cada CAMPAÑA rellena UN tipo de información incompleta del catálogo
 * con su PROPIO ajuste (activa/lote/cada-N-min) y su PROPIO coste (sin IA / APIs con límite / IA de pago),
 * pensadas para lanzarse cuando el sistema está inactivo y minimizar coste (ver [[minimize-ai-ingestion]]).
 *
 * Modelo de una campaña «por-documento» (la mayoría):
 *   { id, etiqueta, coste, descripcion, version, coleccion, proyeccion,
 *     candidatos(db) -> filtro Mongo de lo que AÚN necesita trabajo (sin el sello),
 *     procesarDoc(db, doc) -> escribe los datos que encuentre y devuelve true si cambió algo }
 * El motor genérico añade el SELLO (`campanas.<id> = version`) al filtro y sella cada documento tras
 * procesarlo (haya encontrado datos o no) → resumible y TERMINABLE (no reintenta eternamente los que no
 * tienen datos). Subir `version` re-sella y vuelve a pasar la campaña por todo.
 *
 * Una campaña «especial» (p. ej. descripciones) no itera documentos: define su propio `pendientes()` y
 * `ejecutarLote({limite})`.
 *
 * SOLO corre donde el mantenimiento puede (contenedor del NAS o MANTENIMIENTO_FORZAR=1): aunque las
 * campañas solo tocan Mongo + APIs (no el árbol de ficheros), dos instancias contra el mismo Atlas
 * duplicarían trabajo. La cadencia y el disparo los gobierna el vigilante (comparte su lock con la ingesta).
 */
import fs from 'node:fs';
import { conectarDB } from '../database.js';
import { ObjectId } from 'mongodb';
import { buscarMetadatosExternos } from '../utils/proveedor-metadatos.js';
import { resolverPersona } from '../utils/resolver-persona.js';
import { esAutorArtefacto, esTituloArtefacto } from '../utils/parsear-nombre.js';
import { variantesISBN } from '../utils/identificadores.js';
import { buscarEnFicheroLocal, corroborarISBNporTitulo } from '../utils/buscador-local.js';
import { buscarEnBNE } from '../utils/buscador-bne-sru.js';
import { huecosDesdeAutoridad } from '../utils/huecos-autoridad.js';
import { reidentificarDoc, VERSION_RECUPERAR_ISBN, anotarRevisionIsbn, CAMPO_ULTIMO_INTENTO_RECUPERAR_ISBN } from '../utils/reidentificar-doc.js';
import { aplicarCduConPrioridad } from '../utils/prioridad-cdu.js';
import { buscarNombrePorISSN } from '../utils/buscador-issn-titulo.js';
import { nombreEsPlaceholder, limpiarNombreColeccion, claveCanonica } from '../utils/colecciones.js';
import { ROLES_VALIDOS } from '../utils/contribuciones.js';
import { enriquecerAutor, autoresEnriquecibles } from '../utils/enriquecer-autor.js';
import { rellenarDescripcionesFaltantes, contarFaltantes } from './backfill-descripciones.js';
import { revisarTandaDewey, contarDeweyPendientes } from '../utils/revision-dewey.js';
import { conPoliticaIA, politicaIA, MODOS_IA } from '../utils/politica-ia.js';
import { decidirLote, aplicarRefinamiento, filtroRefinarCdu, filtroContaminados, VERSION_REFINAR } from '../utils/refinar-cdu.js';
import { enriquecerAFondo } from './enriquecer-a-fondo.js';
import { PLACEHOLDERS_AUTOR } from '../utils/creditos-portada.js';
import path from 'node:path';
import { carpetaDeDoc } from './util-mantenimiento.js';
import { recuperarOriginalesDeFichero, ficheroParaCreditos } from '../utils/titulo-original.js';
import { palabrasAnadidas } from '../utils/titulo-libro.js';
import { indexarDoc } from '../utils/indice-busqueda.js';
import { regenerarSidecarsDoc, FILTRO_SIDECARS_DESACTUALIZADOS } from '../utils/registro.js';
import { fusionarVersionesDeDoc, marcaVersiones, fijarMarcaVersiones, filtroTrasMarca } from '../utils/fusionar-versiones.js';
import { unirMismaEdicionDeDoc, mismaEdicionAlDia } from '../utils/misma-edicion.js';
import { precalentarEquivalencias, contarEquivalenciasPendientes, resolverCDU } from '../clasificador-cdu.js';
import { editarDocumento } from '../utils/editar-doc.js';
import { resolverEditorial as resolverEditorialComun } from '../utils/resolver-editorial.js';
import { reinicioCuotaPacifico } from '../utils/cuota-diaria.js';
import { conOrigenIA } from '../utils/uso-ia.js';
import { recontarTodo, ultimoRecuentoCompleto } from '../utils/recuentos-entidades.js';
import { recontarColeccionesTodo, ultimoRecuentoColecciones } from '../utils/recuentos-colecciones.js';

const EN_CONTENEDOR = fs.existsSync('/.dockerenv');
export const PUEDE_CAMPANAS = EN_CONTENEDOR || process.env.MANTENIMIENTO_FORZAR === '1';

const PAUSA_MS = Number(process.env.CAMPANAS_PAUSA_MS || 700); // ritmo entre elementos (respeta a las APIs)
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// Condición «campo vacío» reutilizable (ausente / null / '' / array vacío).
const VACIO = (f) => ({ $or: [{ [f]: { $exists: false } }, { [f]: null }, { [f]: '' }] });
// «Recuperar ISBN»: espera antes de reintentar un libro que se miró con alguna fuente caída.
const ESPERA_REINTENTO_ISBN_MS = Number(process.env.RECUPERAR_ISBN_ESPERA_H || 6) * 3600 * 1000;
const CON_ISBN = { isbn: { $exists: true, $nin: [null, ''] } };

// ¿El nombre de un autor es ARTEFACTO (basura del texto/producción: frases, «Creator:…», URLs…) o está
// marcado como sospechoso con el prefijo «[?]_»? → debe descartarse y sustituirse por el de la autoridad.
const esAutorMalo = (nombre) => String(nombre || '').startsWith('[?]_') || esAutorArtefacto(nombre);
// _ids de los autores cuyo NOMBRE es artefacto/[?]_ (para localizar los docs que los referencian).
async function idsAutoresArtefacto(db) {
    const autores = await db.collection('autores').find({}, { projection: { nombre: 1 } }).toArray();
    return autores.filter((a) => esAutorMalo(a.nombre)).map((a) => a._id);
}
// Nombres de los autores actuales de un doc (para decidir si son artefacto y hay que reemplazarlos).
async function nombresAutoresDoc(db, ids) {
    if (!ids?.length) return [];
    const docs = await db.collection('autores').find({ _id: { $in: ids } }, { projection: { nombre: 1 } }).toArray();
    return docs.map((a) => a.nombre);
}

// Resuelve un nombre de editorial a su ObjectId (check-then-create), como en la ingesta.
async function resolverEditorialRef(db, nombre) {
    return resolverEditorialComun(db, nombre);   // por nombre o grafía (utils/resolver-editorial.js)
}

// Convierte [{nombre,rol}] (de la mención) en [{persona,rol}] resueltos y deduplicados (sin el rol 'autor').
async function resolverContribuciones(db, nombres) {
    const out = [];
    const vistos = new Set();
    for (const c of nombres || []) {
        if (!c || !c.nombre || !ROLES_VALIDOS.includes(c.rol) || c.rol === 'autor') continue;
        const persona = await resolverPersona(db, c.nombre);
        if (!persona) continue;
        const clave = `${String(persona._id)}|${c.rol}`;
        if (vistos.has(clave)) continue;
        vistos.add(clave);
        out.push({ persona: persona._id, rol: c.rol });
    }
    return out;
}

// Título normalizado para comparar IGUALDAD (minúsculas, sin acentos ni puntuación, espacios colapsados).
const _RE_DIACR = new RegExp('[\\u0300-\\u036f]', 'g');
const normTitulo = (s) => String(s || '').toLowerCase().normalize('NFD').replace(_RE_DIACR, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const sinExtension = (n) => String(n || '').replace(/\.[^.]+$/, '');

/**
 * COTEJO SEGURO por ISBN (SIN IA, solo Fichero local). Regla del usuario: el ISBN-autoridad PRIMA sobre el
 * título de los metadatos del fichero (no todo el mundo escanea con cuidado; casos reales: el título quedó con
 * el nombre de la SERIE, o un artefacto). PERO con salvaguarda contra el ISBN EQUIVOCADO (p. ej. una guía de
 * Venecia cuyo CIP mal-leído da un ISBN de «Philosophy of Plato»): solo se sustituye si el ISBN se CORROBORA
 * por el NOMBRE DE ARCHIVO (el indicio humano fiable) contra el título del Fichero. Si difiere pero NO
 * corrobora → a revisión (no se toca el título). Devuelve:
 *   { accion:'aplicar', titulo, subtitulo } · { accion:'revisar', tituloFichero } · null (nada que hacer).
 */
export async function cotejarPorISBN(doc) {
    const isbns = variantesISBN(doc.isbn);
    if (!isbns.length) return null;
    const fich = await buscarEnFicheroLocal({ isbns }).catch(() => null);
    const tAut = fich && fich.titulo ? String(fich.titulo).trim() : '';
    if (!tAut) return null;                                        // el ISBN no está en el Fichero → nada que hacer
    const nDoc = normTitulo(doc.titulo), nAut = normTitulo(tAut);
    if (nDoc === nAut) return null;                                // el título ya coincide con la autoridad
    // NO DEGRADAR: si el título actual ya CONTIENE (como frase completa) el del Fichero, es MÁS específico y no
    // se sustituye — el del Fichero perdería información (visto: «Cinema 1: The Movement-Image» → «Cinema»). El
    // cotejo solo arregla títulos POBRES (nombre de serie/editorial, truncados, artefacto), no rebaja uno bueno.
    // …salvo que el título actual SEA el nombre del fichero (8-oct: «(Series … 1) Bernard Helffer-Semiclassical
    // analysis…-World Scientific (2002)»): lo que tiene «de más» es serie, autor, editorial y año, no título.
    const esElNombreDelFichero = nDoc === normTitulo(sinExtension(doc.nombre_archivo));
    if (!esElNombreDelFichero && nAut && nDoc.length > nAut.length && (' ' + nDoc + ' ').includes(' ' + nAut + ' ')) {
        return { accion: 'revisar', tituloFichero: tAut, motivo: 'no-degradar (el actual es más completo)' };
    }
    // ¿El ISBN es REALMENTE de este libro? Se corrobora SOLO por el nombre de archivo (el título actual puede
    // ser el genérico de la serie o un artefacto → mal referente). Sin nombre de archivo → no se puede confirmar.
    const ref = sinExtension(doc.nombre_archivo);
    const corrobora = ref ? await corroborarISBNporTitulo({ candidatos: isbns, titulo: ref }).catch(() => null) : null;
    // CORROBORAR UN ISBN NO ES CORROBORAR UN TÍTULO NUEVO. La corroboración tolera palabras de menos (60 % del título
    // más corto); para CAMBIAR el título, la autoridad no puede traer palabras que no digan ni el título actual ni el
    // nombre del fichero. Si las trae, es otro libro de la misma serie y el ISBN probablemente es el suyo (6-oct:
    // 1.490 de 13.890 cambios así: «El cine contado con sencillez» → «El cine ESPAÑOL…», «…: Primavera» →
    // «…: Invierno», «Margaret Thatcher» → «Assassination of Margaret Thatcher»). Se deja para revisar.
    if (corrobora && palabrasAnadidas(tAut, doc.titulo, ref).length) {
        return { accion: 'revisar', tituloFichero: tAut, motivo: 'la autoridad añade palabras (¿otro libro de la serie?)' };
    }
    if (corrobora) return { accion: 'aplicar', titulo: tAut, subtitulo: fich.subtitulo ? String(fich.subtitulo).trim() : null };
    return { accion: 'revisar', tituloFichero: tAut };            // difiere y el ISBN no se corrobora → posible ISBN erróneo
}

/**
 * CDU que aporta el Fichero para un registro: su CDU directa (BNE, específica) o, si no, la del Dewey/LC por el
 * CROSSWALK DETERMINISTA (resolverCDU sin IA). Devuelve { cdu, via } o null. Sin IA ni APIs.
 */
export async function cduDelFichero(f) {
    if (!f) return null;
    if (f.cdu) return { cdu: String(f.cdu).trim(), via: 'cdu-BNE' };
    if (f.dewey || f.lcc) {
        try {
            const r = await resolverCDU({ dewey: f.dewey, lcc: f.lcc, permitirIA: false });
            const c = typeof r === 'string' ? r : (r && r.cdu);
            if (c && c !== '000') return { cdu: String(c).trim(), via: 'crosswalk' };
        } catch { /* el crosswalk defiere a IA en los casos divergentes → aquí, sin dato */ }
    }
    return null;
}

/**
 * NOMBRE DE SERIE/CABECERA por ISSN. Una colección cuyo nombre es un PLACEHOLDER (su propio ISSN, un ISSN
 * suelto, vacío o un artefacto) recibe su nombre AUTORITATIVO resuelto por el ISSN (Wikidata → ISSN Portal),
 * SIN IA. Además de renombrar la colección, refresca el `coleccion_nombre` DENORMALIZADO de sus miembros (lo
 * usan catálogo/búsqueda/MARC 490) y los reindexa. NO FUNDE: si el nombre destino ya existe en otra colección,
 * lo deja para el saneo manual (script sanear-nombres-serie-issn, que sí funde). Devuelve true si renombró.
 */
export async function resolverNombreSeriePorISSN(db, coleccion) {
    const issn = coleccion && coleccion.issn;
    if (!issn || !nombreEsPlaceholder(coleccion.nombre, issn)) return false; // ya tiene un nombre real
    const r = await buscarNombrePorISSN(issn).catch(() => null);
    if (!r || !r.nombre) return false;                                       // no hay nombre autoritativo
    const nuevo = limpiarNombreColeccion(r.nombre);
    if (!nuevo || nombreEsPlaceholder(nuevo, issn)) return false;            // el resuelto no vale (no mejora)
    const col = db.collection('colecciones');
    // No se funde aquí: si otra colección ya tiene ese nombre, se deja para el saneo manual (evita el índice
    // único de nombre y decisiones de fusión, que son cosa del script).
    const choca = await col.findOne({ nombre: nuevo, _id: { $ne: coleccion._id } }, { collation: { locale: 'es', strength: 1 } });
    if (choca) return false;
    const set = { nombre: nuevo, fecha_actualizacion: new Date() };
    const cc = claveCanonica(nuevo);
    if (cc) set.clave_canonica = cc;
    await col.updateOne({ _id: coleccion._id }, { $set: set });
    // Refresca el nombre denormalizado en los miembros (catálogo/búsqueda/MARC) y reindexa cada uno.
    const bib = db.collection('biblioteca');
    const miembros = await bib.find({ coleccion: coleccion._id, coleccion_nombre: { $ne: nuevo } }, { projection: { _id: 1 } }).toArray();
    for (const m of miembros) {
        await bib.updateOne({ _id: m._id }, { $set: { coleccion_nombre: nuevo, fecha_actualizacion: new Date() } });
        await indexarDoc(db, m._id).catch(() => {});
    }
    return true;
}

// ── REGISTRO DE CAMPAÑAS ────────────────────────────────────────────────────────────────────
// coste: 'gratis' = sin IA (local/Fichero) · 'apis' = APIs gratuitas con LÍMITE de llamadas ·
//        'ia' = consume IA de pago (Gemini) · 'ia-gratis' = IA, pero SOLO de los proveedores gratuitos.
// Las que usan IA ('ia' / 'ia-gratis') llevan además un ajuste «IA» editable en el panel (politica-ia.js):
//   'todas' (gratis y, si se agotan, la de pago) · 'gratis' (solo las gratuitas) · 'ninguna' (lo que se pueda sin IA).
// Su defecto es `iaDefecto` (o 'todas' para las 'ia', 'gratis' para las 'ia-gratis'). El coste que enseña el
// panel sale del ajuste en vigor.

export const CAMPANAS = [
    {
        id: 'roles',
        etiqueta: 'Roles e idioma original',
        coste: 'gratis',
        descripcion: 'Traductor/ilustrador/prologuista… e idioma original de los libros con ISBN, desde la mención de la BNE (Fichero) y OpenLibrary. SIN IA.',
        version: 1,
        loteDefecto: 100,
        cadenciaDefecto: 10,
        activaDefecto: false,
        coleccion: 'biblioteca',
        proyeccion: { isbn: 1, idioma_original: 1, contribuciones: 1 },
        // Con ISBN y sin contribuciones O sin idioma_original (una misma consulta rellena ambos).
        candidatos: () => ({ ...CON_ISBN, $or: [{ contribuciones: { $exists: false } }, { idioma_original: { $exists: false } }] }),
        async procesarDoc(db, doc) {
            const ext = await buscarMetadatosExternos(null, null, null, {
                isbnsArchivo: variantesISBN(doc.isbn), incluirCdu: false, incluirSinopsis: false,
            }).catch(() => null);
            if (!ext) return false;
            const set = {};
            if (!doc.contribuciones) {
                const contribs = await resolverContribuciones(db, ext.contribuciones_nombres);
                if (contribs.length) set.contribuciones = contribs;
            }
            // idioma_original solo si es DISTINTO del idioma del documento (no aporta si coinciden).
            if (!doc.idioma_original && ext.idioma_original && ext.idioma_original !== doc.idioma) set.idioma_original = ext.idioma_original;
            if (!Object.keys(set).length) return false;
            set.fecha_actualizacion = new Date();
            await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: set });
            return true;
        },
    },

    {
        id: 'original',
        etiqueta: 'Título e idioma original (del fichero)',
        coste: 'gratis',
        descripcion: 'Lee la PÁGINA DE CRÉDITOS/copyright del EPUB/PDF y recupera el «Título original» (y, en antologías, todos) más un indicio de idioma original. SIN IA. Solo se guardan si DIFIEREN del título/idioma del propio documento. Complementa a «Roles e idioma original» (que va por APIs): aquí la fuente es el propio fichero.',
        version: 1,
        loteDefecto: 60,
        cadenciaDefecto: 12,
        activaDefecto: false,
        coleccion: 'biblioteca',
        proyeccion: { titulo: 1, idioma: 1, idioma_original: 1, nombre_archivo: 1, ruta_base: 1, cdu: 1, formatos: 1, isbn: 1, issn: 1, 'año_edicion': 1, mes_publicacion: 1, obra: 1, isbn_obra: 1, obra_titulo: 1, volumen_numero: 1, versiones: 1 },
        // Libros digitales (epub/pdf/mobi) que aún no tienen título original. El sello evita reprocesar los que no lo traen.
        candidatos: () => ({ tipo_recurso: 'libro', formatos: { $in: ['epub', 'pdf', 'mobi'] }, titulo_original: { $exists: false } }),
        async procesarDoc(db, doc) {
            // Una ficha puede tener varios ficheros (versiones): se lee el mejor para créditos (EPUB > PDF > MOBI),
            // no siempre el principal — si el principal es un .djvu/.chm, su versión EPUB sí tiene los créditos.
            const carpeta = carpetaDeDoc(doc);
            const nombre = ficheroParaCreditos(doc, (n) => fs.existsSync(path.join(carpeta, n)));
            if (!nombre) return false;                                    // ninguno legible o fuera del NAS → se sella igual
            const ruta = path.join(carpeta, nombre);
            const res = await recuperarOriginalesDeFichero(ruta, doc.titulo).catch(() => null);
            if (!res || !res.titulo_original) return false;
            const set = { titulo_original: res.titulo_original };          // el parser ya lo garantiza ≠ título
            if (res.titulos_originales.length) set.titulos_originales = res.titulos_originales;
            if (res.idioma_original && res.idioma_original !== doc.idioma && !doc.idioma_original) set.idioma_original = res.idioma_original;
            set.fecha_actualizacion = new Date();
            await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: set });
            return true;
        },
    },

    {
        id: 'enriquecer',
        etiqueta: 'Huecos de metadatos',
        coste: 'apis',
        descripcion: 'Rellena por ISBN los huecos de sinopsis, año, editorial, autores, palabras clave e Dewey/LCC desde OpenLibrary / Google Books / DNB. APIs gratuitas. Conservador: nunca pisa lo bueno, PERO descarta y sustituye los autores-ARTEFACTO (basura del texto / marcados [?]_) por el de la autoridad.',
        version: 2, // v2: además reemplaza autores-artefacto (re-evalúa los docs ya sellados)
        loteDefecto: 50,
        cadenciaDefecto: 15,
        activaDefecto: false,
        coleccion: 'biblioteca',
        // ⚠ Todos los campos que rellena huecosDesdeAutoridad deben venir en la proyección: uno que falte aquí se
        // vería vacío y se SOBRESCRIBIRÍA.
        proyeccion: { isbn: 1, sinopsis: 1, año_edicion: 1, editorial: 1, autores: 1, palabras_clave: 1, dewey: 1, lcc: 1, idioma: 1, titulo: 1,
            subtitulo: 1, paginas: 1, dimensiones: 1, idioma_original: 1, contribuciones: 1, cdu: 1, cdu_autoridad: 1, cdu_manual: 1 },
        // Con ISBN y con AL MENOS un hueco de los que esta campaña rellena, O con un autor ARTEFACTO/[?]_.
        async candidatos(db) {
            const artefactoIds = await idsAutoresArtefacto(db);
            return {
                ...CON_ISBN,
                $or: [
                    VACIO('sinopsis'), VACIO('año_edicion'), VACIO('editorial'), VACIO('idioma'),
                    { autores: { $exists: false } }, { autores: null }, { autores: [] },
                    { palabras_clave: { $exists: false } }, { palabras_clave: null }, { palabras_clave: [] },
                    { $and: [VACIO('dewey'), VACIO('lcc')] },
                    ...(artefactoIds.length ? [{ autores: { $in: artefactoIds } }] : []), // autor artefacto/[?]_ → sustituir
                ],
            };
        },
        async procesarDoc(db, doc) {
            const ext = await buscarMetadatosExternos(doc.titulo || '', '', null, {
                isbnsArchivo: variantesISBN(doc.isbn), incluirCdu: false, incluirSinopsis: true, idioma: doc.idioma || null,
            }).catch(() => null);
            if (!ext) return false;
            // Huecos: TODO lo que traiga la autoridad y falte — sinopsis, año, idioma, páginas, medidas, Dewey,
            // LCC, materias, traductor, lengua original, CDU de autoridad… (función común; nunca sobrescribe).
            const set = (await huecosDesdeAutoridad(db, doc, ext)).set;
            // Editorial: solo si falta por completo.
            if (ext.editorial && !doc.editorial) set.editorial = await resolverEditorialRef(db, ext.editorial);
            // Autores: rellenar si FALTAN, o REEMPLAZAR si el actual es un ARTEFACTO ([?]_ / basura del texto).
            const nombresActuales = await nombresAutoresDoc(db, doc.autores);
            const autorArtefacto = nombresActuales.length > 0 && nombresActuales.every(esAutorMalo);
            if (ext.autores?.length && (!(doc.autores?.length) || autorArtefacto)) {
                const refs = [];
                for (const nombre of ext.autores) {
                    const p = await resolverPersona(db, nombre);
                    if (p) refs.push(p._id);
                }
                if (refs.length) set.autores = refs;
            }
            if (!Object.keys(set).length) return false;
            set.fecha_actualizacion = new Date();
            await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: set });
            return true;
        },
    },

    {
        id: 'recuperar-isbn',
        etiqueta: 'Recuperar ISBN que faltan',
        coste: 'apis',
        descripcion: 'Libros SIN ISBN: lo busca en el propio fichero (OPF, página de créditos y bloque CIP, nombre) y, si el ripeo se lo quitó, identifica la EDICIÓN por título + autor + editorial + colección (Fichero → BNE / OpenLibrary según la lengua), con reglas estrictas. Con el ISBN hace el COTEJO en el mismo paso: rellena todo lo que falte (editorial, año, páginas, medidas, Dewey/LCC, traductor, materias…), aplica la CDU de la BNE si tiene prioridad (moviendo la carpeta) y corrige un título pobre; nunca pisa lo que ya hay. Si hay varias ediciones posibles no elige: las deja en la ficha («¿Cuál es tu edición?»). SIN IA. Es lo mismo que «🔎 Extraer ISBN» y scripts/reidentificar-sin-isbn.js, poco a poco y a reposo.',
        version: VERSION_RECUPERAR_ISBN,   // compartida con scripts/reidentificar-sin-isbn.js (misma marca)
        loteDefecto: 20,
        cadenciaDefecto: 15,
        activaDefecto: true,    // gratis (sin IA) y lo pidió el usuario: que los ISBN se recuperen solos
        coleccion: 'biblioteca',
        proyeccion: { _id: 1 },
        // Libros sin ISBN, salvo los que ya tienen ediciones candidatas esperando tu elección o las descartaste, y
        // los cómics/audiolibros/software (tienen su propia vía de identificación).
        candidatos: () => ({
            tipo_recurso: 'libro',
            ...VACIO('isbn'),
            naturaleza: { $nin: ['comic', 'audiolibro', 'software'] },
            // Ni audio, ni vídeo, ni material didáctico: su «edición» por autoridad sería la del libro impreso, con
            // un ISBN que no es el suyo.
            formatos: { $nin: ['audio', 'video', 'material'] },
            edicion_descartada: { $ne: true },
            'ediciones_candidatas.0': { $exists: false },
            // Los que se intentaron hace poco con alguna fuente caída esperan unas horas (si no, la tanda cogería
            // siempre los mismos mientras la fuente siga caída). En $and: el «sin ISBN» de arriba ya es un $or.
            $and: [{
                $or: [
                    { [CAMPO_ULTIMO_INTENTO_RECUPERAR_ISBN]: { $exists: false } },
                    { [CAMPO_ULTIMO_INTENTO_RECUPERAR_ISBN]: { $lt: new Date(Date.now() - ESPERA_REINTENTO_ISBN_MS) } },
                ],
            }],
        }),
        // Esta campaña marca ella misma (anotarRevisionIsbn): SOLO cuando no queda esperanza de hallar el ISBN.
        async procesarDoc(db, doc) {
            // Documento COMPLETO: el cotejo compara con todo lo que ya tiene (una proyección haría que algún campo
            // pareciera vacío y se rellenara encima).
            const completo = await db.collection('biblioteca').findOne({ _id: doc._id });
            if (!completo || completo.isbn) return { cambio: false };   // (sin ISBN deja de ser candidato solo)
            let r = null;
            try { r = await reidentificarDoc(db, completo, { aplicar: true, usarApis: true, conIA: false }); }
            catch (e) { console.warn(`   ⚠️ recuperar-isbn ${doc._id}: ${e.message} (se reintentará)`); }
            await anotarRevisionIsbn(db, doc._id, r);
            return { cambio: r?.estado === 'aplicado' || r?.estado === 'ambiguo', sellar: false };
        },
    },

    {
        id: 'resolver-ediciones',
        etiqueta: 'Resolver ediciones pendientes',
        coste: 'apis',
        descripcion: 'Libros que esperan que elijas su edición («Edición por elegir»): los re-investiga con todas las pruebas (traductor, editorial y colección, indicios aprendidos de su colección, lengua), REDUCE la lista de candidatas (fuera otras lenguas, otras traducciones y reimpresores bajo demanda) y ASIGNA la más probable: si queda una, como definitiva marcada DUDOSA; si quedan varias, la más probable como PROVISIONAL (las demás siguen en la ficha para cambiarla). Con el ISBN hace el COTEJO completo: rellena todo lo que falte, pone la editorial de la edición confirmada, aplica la CDU de la BNE (moviendo la carpeta) y corrige un título pobre. SIN IA. Lo mismo que «reidentificar-sin-isbn --edicion-por-elegir», poco a poco y a reposo.',
        version: 1,
        loteDefecto: 20,
        cadenciaDefecto: 15,
        activaDefecto: true,    // sin IA; lo pidió el usuario: que las ediciones se decidan solas
        coleccion: 'biblioteca',
        proyeccion: { _id: 1 },
        candidatos: () => ({
            tipo_recurso: 'libro',
            ...VACIO('isbn'),
            'ediciones_candidatas.0': { $exists: true },
            isbn_provisional: { $ne: true },
            edicion_descartada: { $ne: true },
            // Si alguna fuente no respondió en el intento anterior, espera unas horas antes de repetir.
            $and: [{
                $or: [
                    { edicion_ultimo_intento: { $exists: false } },
                    { edicion_ultimo_intento: { $lt: new Date(Date.now() - ESPERA_REINTENTO_ISBN_MS) } },
                ],
            }],
        }),
        async procesarDoc(db, doc) {
            const completo = await db.collection('biblioteca').findOne({ _id: doc._id });
            if (!completo || completo.isbn) return { cambio: false };
            const r = await reidentificarDoc(db, completo, { aplicar: true, usarApis: true, conIA: false });
            // Con alguna fuente caída no se sella: se reintenta pasadas unas horas (el resultado podría cambiar).
            if (r?.reintentable) {
                await db.collection('biblioteca').updateOne({ _id: doc._id }, { $set: { edicion_ultimo_intento: new Date() } });
                return { cambio: false, sellar: false };
            }
            return { cambio: r?.estado === 'aplicado' };
        },
    },

    {
        id: 'cotejo',
        etiqueta: 'Cotejar título por ISBN',
        coste: 'gratis',
        descripcion: 'El ISBN-autoridad PRIMA sobre el título de los metadatos del fichero (escaneos descuidados). Para libros con ISBN, si el título del Fichero local (OL+BNE) DIFIERE del actual y el ISBN se CORROBORA por el nombre de archivo, sustituye el título (y el subtítulo si falta) — AUTO, SIN IA, offline. Casos reales: el título quedó con el nombre de la SERIE/editorial, truncado o un artefacto. SOLO aplica el caso corroborado (100% seguro); si difiere pero el ISBN NO se corrobora (posible ISBN equivocado o compartido) NO toca nada — esos sospechosos se ven con «node scripts/cotejar-por-isbn.js» (que de paso es un cazador de ISBN erróneos).',
        version: 2,   // v2 (8-oct): títulos que son el nombre del fichero; autoridad que añade palabras → revisar
        loteDefecto: 120,
        cadenciaDefecto: 10,
        activaDefecto: true,   // gratis (solo Fichero, offline) → conviene que corra solo
        coleccion: 'biblioteca',
        proyeccion: { titulo: 1, subtitulo: 1, isbn: 1, nombre_archivo: 1 },
        candidatos: () => ({ ...CON_ISBN }),   // todos los libros con ISBN (la resolución al Fichero es local y barata)
        async procesarDoc(db, doc) {
            const r = await cotejarPorISBN(doc);
            if (!r || r.accion !== 'aplicar') return false;   // solo el caso corroborado; el resto se sella sin tocar ni marcar
            const set = { titulo: r.titulo, fecha_actualizacion: new Date() };
            if (r.subtitulo && !doc.subtitulo) set.subtitulo = r.subtitulo;
            await db.collection('biblioteca').updateOne({ _id: doc._id }, {
                $set: set,
                $push: { alertas_agente: `Título "${String(doc.titulo).slice(0, 45)}" sustituido por el del Fichero por ISBN (corroborado por el nombre): "${r.titulo.slice(0, 45)}" (campaña cotejo, sin IA).` },
            });
            return true;
        },
    },

    {
        id: 'cotejo-cdu',
        etiqueta: 'Clasificación por ISBN (rellena CDU 000)',
        coste: 'gratis',
        descripcion: 'RELLENA la CDU de los libros SIN clasificar (cdu ausente o «000») con la del Fichero local por ISBN: su CDU directa (BNE) o la del Dewey/LC por el crosswalk determinista (SIN IA, offline). Mueve la carpeta al árbol nuevo (editarDocumento). SALVAGUARDA: solo si el ISBN se CORROBORA por el nombre de archivo (no clasificar por un ISBN equivocado). NO toca los libros que YA tienen CDU aunque el Fichero difiera (el crosswalk es grueso y la CDU catalogada suele ser mejor); esas divergencias se ven con «node scripts/cotejar-por-isbn.js --clasificacion». INACTIVA por defecto: actívala con su switch cuando quieras (mueve carpetas).',
        version: 1,
        loteDefecto: 40,        // mueve carpetas → lotes pequeños
        cadenciaDefecto: 20,
        activaDefecto: false,   // a voluntad (switch en el panel)
        coleccion: 'biblioteca',
        proyeccion: { isbn: 1, nombre_archivo: 1 },
        // Libros con ISBN y SIN CDU (ausente/null/''/'000'). El sello evita reprocesar los que el Fichero no clasifica.
        candidatos: () => ({ ...CON_ISBN, $or: [{ cdu: { $exists: false } }, { cdu: null }, { cdu: '' }, { cdu: '000' }] }),
        async procesarDoc(db, doc) {
            const isbns = variantesISBN(doc.isbn);
            const f = await buscarEnFicheroLocal({ isbns }).catch(() => null);
            let cf = await cduDelFichero(f);
            // El volcado BNE del Fichero tiene huecos (2016-2018 sobre todo): si no clasifica, el catálogo en línea.
            if (!cf) {
                const bne = await buscarEnBNE({ isbns }).catch(() => null);
                if (bne?.cdu) cf = { cdu: String(bne.cdu).trim(), via: 'cdu-BNE-en-línea' };
            }
            if (!cf) return false;                                 // ninguna autoridad aporta clasificación → nada
            const ref = sinExtension(doc.nombre_archivo);
            const ok = ref ? await corroborarISBNporTitulo({ candidatos: isbns, titulo: ref }).catch(() => null) : null;
            if (!ok) return false;                                 // ISBN no corroborado → no clasificar (posible ISBN erróneo)
            // Mueve la carpeta SIN marcarla manual (antes pasaba por editarDocumento, que la congelaba como «manual»
            // y ya ninguna fuente mejor —la impresa en el libro— podía corregirla). La CDU directa del Fichero es la
            // de la BNE; la del crosswalk, deducida.
            const completo = await db.collection('biblioteca').findOne({ _id: doc._id });
            const fuente = String(cf.via || '').includes('BNE') ? 'bne' : 'clasificador';
            const r = completo ? await aplicarCduConPrioridad(db, completo, cf.cdu, fuente).catch(() => null) : null;
            return !!(r && r.aplicada);
        },
    },

    {
        id: 'nombres-serie',
        etiqueta: 'Nombre de serie por ISSN',
        coste: 'apis',
        descripcion: 'Colecciones cuyo NOMBRE es un placeholder —su propio ISSN, un ISSN suelto o vacío— reciben su nombre AUTORITATIVO resuelto por el ISSN (Wikidata → ISSN Portal, sin IA): p. ej. una serie con ISSN 2192-4333 pasa a llamarse «Springer Texts in Business and Economics». Renombra la colección y refresca el coleccion_nombre de sus miembros (catálogo/búsqueda/MARC). NO funde: si el nombre ya lo tiene otra colección, lo deja para el saneo manual. APIs web con límite: lote pequeño y cadencia holgada.',
        version: 1,
        loteDefecto: 20,
        cadenciaDefecto: 30,
        activaDefecto: true,     // APIs libres (Wikidata/ISSN Portal), sin IA, y arregla un defecto visible → activa
        coleccion: 'colecciones',
        proyeccion: { nombre: 1, issn: 1 },
        // Colecciones CON ISSN cuyo nombre es el propio ISSN / un ISSN suelto / vacío (el placeholder fino lo
        // vuelve a comprobar procesarDoc con nombreEsPlaceholder, que además pilla DOIs/URLs artefacto).
        candidatos: () => ({
            issn: { $type: 'string', $ne: '' },
            $or: [
                { nombre: { $in: [null, ''] } },
                { nombre: { $exists: false } },
                { nombre: { $regex: '^\\s*\\d{4}-\\d{3}[\\dxX]\\s*$' } }, // el nombre ES un ISSN
                { $expr: { $eq: ['$nombre', '$issn'] } },                // el nombre ES su propio ISSN
            ],
        }),
        async procesarDoc(db, doc) {
            return await resolverNombreSeriePorISSN(db, doc);
        },
    },

    {
        id: 'autor_web',
        etiqueta: 'Fotos y biografías de autor',
        coste: 'apis',
        descripcion: 'Foto, biografía, seudónimos y fechas de los autores con libros, desde OpenLibrary + Wikidata + Wikipedia. APIs web (con límite): lote pequeño y cadencia holgada.',
        version: 1,
        loteDefecto: 25,
        cadenciaDefecto: 30,
        activaDefecto: false,
        coleccion: 'autores',
        proyeccion: { nombre: 1 },
        // Autores CON libros a los que falta biografía o foto (el conjunto lo calcula autoresEnriquecibles,
        // aquí lo traducimos a un filtro por _id para que el motor genérico le pueda añadir el sello).
        async candidatos(db) {
            const ids = (await autoresEnriquecibles(db)).map((a) => a._id);
            return { _id: { $in: ids.length ? ids : [null] } };
        },
        async procesarDoc(db, doc) {
            const r = await enriquecerAutor(db, doc._id, { sobrescribir: false }).catch(() => null);
            return !!(r && r.ok && r.cambios && r.cambios.length);
        },
    },

    {
        id: 'completar_a_fondo',
        etiqueta: 'Completar a fondo (leer el libro)',
        coste: 'ia',
        descripcion: 'Lee las PÁGINAS del propio fichero (portadilla/contraportada/créditos) con la visión y una plantilla rica, y completa autores/roles reales, sinopsis e identificadores que las APIs no tienen. Se centra en libros con el AUTOR puesto a la editorial (DK, VV.AA.) o sin autor. Solo aplica si la extracción MERECE LA PENA. CONSUME IA (visión) de pago como último recurso. Si ningún proveedor responde (cuota, saldo, red), el libro NO se da por hecho: la campaña espera y lo reintenta.',
        // v2 (8-dic): entre el 7 y el 8-dic se sellaron ~1.600 libros con todos los proveedores en 429, sin leer sus
        // páginas; el sello no distingue cuáles, así que vuelven a la cola todos los que siguen sin autor real.
        version: 2,
        loteDefecto: 5,          // la visión es lenta/costosa → lotes pequeños
        cadenciaDefecto: 30,
        activaDefecto: false,
        coleccion: 'biblioteca',
        // Candidatos: documentos CON imágenes que leer y cuyo autor es placeholder (editorial colada) o falta.
        async candidatos(db) {
            const re = new RegExp('^(' + PLACEHOLDERS_AUTOR.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$', 'i');
            const ph = await db.collection('autores').find({ nombre: re }, { projection: { _id: 1 } }).toArray();
            const ids = ph.map((a) => a._id);
            return {
                'imagenes.0': { $exists: true },
                $or: [
                    { autores: { $in: ids.length ? ids : [null] } },
                    { autores: { $size: 0 } },
                    { autores: { $exists: false } },
                ],
            };
        },
        async procesarDoc(db, doc) {
            const r = await enriquecerAFondo(db, doc, { aplicar: true });
            return !!r.aplicado;
        },
    },

    {
        id: 'descripciones',
        etiqueta: 'Descripciones CDU/Dewey/LCC',
        coste: 'ia',
        descripcion: 'Genera la descripción de cada código de clasificación (CDU/Dewey/LCC) que usan los libros y aún no la tiene, con las referencias oficiales (UDC Summary, DDC 23, LC Outline). Con IA: 1 llamada por código. Sin IA: solo los que se pueden componer con las fuentes oficiales. Se cachea (una vez descrito, no se vuelve a pedir).',
        version: 1,
        loteDefecto: 25,
        cadenciaDefecto: 10,
        activaDefecto: false,
        especial: true, // no itera documentos: cuenta/gasta por códigos faltantes
        async pendientes(db) {
            return (await contarFaltantes(db)).total;
        },
        async ejecutarLote(db, { limite, onProgreso }) {
            const r = await rellenarDescripcionesFaltantes({ limite, db, onProgreso });
            return { procesados: r.generadas + r.fallos, cambios: r.generadas, pendientes: r.pendientes };
        },
    },

    {
        id: 'refinar-cdu',
        etiqueta: 'Refinar CDU (mínimo 3 cifras)',
        coste: 'ia',
        iaDefecto: 'gratis',
        descripcion: 'Que ningún libro se quede con una CDU de 1 o 2 cifras («5», «51», «82») ni en 000 — y, ANTES, reclasifica desde cero los que la reparación del 9-oct dejó con la CDU contaminada (1.192: su CDU no vale y su Dewey/LCC a veces es de otro libro; solo se aplica una CDU de 3+ cifras). Cascada, de lo gratuito a la IA: (1) la CDU de la BNE por ISBN y el Dewey/LCC del libro y de su autoridad por las tablas; (2) otro ejemplar del mismo título y autor, o la CDU dominante de su colección; (3) el árbol oficial (UDC Summary): la subdivisión de su rama que casa con el título y las materias; (4) la IA eligiendo de la LISTA OFICIAL de subdivisiones de su rama (no puede inventar), por tandas de 8. Solo acepta una CDU que REFINE la actual (51 → 512, nunca 51 → 004); conserva sus auxiliares; mueve la carpeta. No toca las CDU manuales ni los tomos de una obra. Sin IA: solo los pasos 1-3.',
        version: VERSION_REFINAR,
        loteDefecto: 40,
        cadenciaDefecto: 15,
        activaDefecto: false,
        especial: true,   // decide por lotes (la IA agrupa libros de la misma rama); su sello es el campo refinar_cdu
        async pendientes(db) {
            const conIA = politicaIA()?.modo !== 'ninguna';
            const col = db.collection('biblioteca');
            return (await col.countDocuments(filtroRefinarCdu({ conIA }))) + (await col.countDocuments(filtroContaminados({ conIA })));
        },
        async ejecutarLote(db, { limite, onProgreso }) {
            const conIA = politicaIA()?.modo !== 'ninguna';
            const col = db.collection('biblioteca');
            const filtro = filtroRefinarCdu({ conIA });
            // PRIMERO los de CDU contaminada (reparar-cdu-contaminada los dejó esperando): se reclasifican DESDE CERO.
            // Después, los gruesos. En cada grupo, primero los nunca intentados; luego los que se quedaron sin IA.
            const contaminados = await col.find(filtroContaminados({ conIA })).sort({ 'refinar_cdu.fecha': 1 }).limit(limite).toArray();
            const gruesos = contaminados.length < limite
                ? await col.find(filtro).sort({ 'refinar_cdu.fecha': 1 }).limit(limite - contaminados.length).toArray() : [];
            const docs = [...contaminados, ...gruesos];
            // PROGRESO en dos mitades: la 1.ª, decidir (cascada libro a libro; la IA va al final de cada lote); la 2.ª,
            // aplicar las decisiones (mueve carpetas). Antes la 2.ª no avanzaba el contador y los cambios solo se
            // conocían al terminar: el panel se quedaba en «20/40 · 0 con datos» casi toda la tanda.
            const total = docs.length;
            let decididos = 0;
            const alDecidir = () => onProgreso?.(Math.floor(++decididos / 2), total, 0);
            const r1 = contaminados.length ? await decidirLote(db, contaminados, { conIA, enLinea: true, desdeCero: true, onPaso: alDecidir }) : { decisiones: [] };
            const r2 = gruesos.length && !r1.iaNoDisponible
                ? await decidirLote(db, gruesos, { conIA, enLinea: true, onPaso: alDecidir })
                : { decisiones: [], iaNoDisponible: r1.iaNoDisponible };
            const decisiones = [...r1.decisiones, ...r2.decisiones];
            const iaNoDisponible = !!(r1.iaNoDisponible || r2.iaNoDisponible);
            let cambios = 0;
            for (const [k, d] of decisiones.entries()) {
                try {
                    const r = await aplicarRefinamiento(db, d.doc, d);
                    if (r.aplicado) {
                        cambios++;
                        await indexarDoc(db, d.doc._id).catch(() => {});
                    }
                } catch (e) {
                    console.warn(`   ⚠️ refinar-cdu ${d.doc._id}: ${e.message}`);
                }
                onProgreso?.(Math.floor(total / 2 + ((k + 1) * total) / (2 * decisiones.length)), total, cambios);
            }
            // Sello: intentado en esta versión, y si la IA llegó a participar (los que no, se reintentan con IA).
            const conIAHecha = conIA && !iaNoDisponible;
            await col.updateMany({ _id: { $in: docs.map((d) => d._id) } },
                { $set: { refinar_cdu: { v: VERSION_REFINAR, ia: conIAHecha, fecha: new Date() } } });
            if (iaNoDisponible) console.log('🎯 [Campaña refinar-cdu] IA no disponible ahora: lo que la necesita se reintenta más tarde.');
            onProgreso?.(docs.length, docs.length);
            return {
                procesados: docs.length, cambios,
                pendientes: (await col.countDocuments(filtro)) + (await col.countDocuments(filtroContaminados({ conIA }))),
                sinIA: conIA && iaNoDisponible,   // el planificador espera antes de la próxima tanda (ver esperaSinIA)
            };
        },
    },

    {
        id: 'revisar-dewey',
        etiqueta: 'Revisar descripciones Dewey',
        coste: 'ia-gratis',
        descripcion: 'Revisa las descripciones del Dewey que escribió la IA SIN referencias (antes del 13-oct): la IA juzga cada título contra el significado oficial del número (DDC 23 Summaries + su CDU) por tandas de 25, y las incoherentes («830 = Literatura española») se rehacen con esas referencias (la vieja se guarda en clasificacion_descripciones_retiradas). Empieza por los códigos con más libros. Si la IA permitida está saturada, la tanda para y sigue en la próxima. Solo cambia el texto de la descripción: ni la CDU ni las carpetas. Sin IA no hace nada.',
        version: 1,
        loteDefecto: 50,        // descripciones por tanda (2 llamadas de juez + las que haya que rehacer)
        cadenciaDefecto: 15,
        activaDefecto: false,   // opt-in: se enciende desde el panel
        especial: true,         // no itera documentos de la biblioteca: el estado va en clasificacion_descripciones.juicio
        async pendientes(db) {
            return (await contarDeweyPendientes(db)).total;
        },
        async ejecutarLote(db, { limite, onProgreso }) {
            if (politicaIA()?.modo === 'ninguna') return { procesados: 0, cambios: 0, pendientes: (await contarDeweyPendientes(db)).total, sinIA: true };
            const r = await revisarTandaDewey(db, { limite, soloGratis: politicaIA()?.modo !== 'todas', onProgreso });
            if (r.sinIA) console.log('🎯 [Campaña revisar-dewey] IA no disponible ahora: sigue más tarde.');
            return { procesados: r.procesados, cambios: r.cambios, pendientes: r.pendientes, sinIA: !!r.sinIA };
        },
    },

    {
        id: 'sidecars',
        etiqueta: 'Sidecars registro.json/.marc.xml',
        coste: 'gratis',
        descripcion: 'Regenera los sidecars registro.json y registro.marc.xml de los documentos MODIFICADOS después de su último sidecar (cambios de CDU, autores, editorial, edición manual, re-enriquecimiento…), para que la COPIA EN DISCO —desde la que se puede reconstruir la base de datos ante una catástrofe— refleje el estado real de Mongo. Sin IA ni APIs (solo disco + BD). Un documento se regenera CADA vez que se vuelve a modificar.',
        version: 1,
        loteDefecto: 200,
        cadenciaDefecto: 10,
        activaDefecto: true, // barato (local) → conviene que corra solo para no dejar sidecars viejos
        especial: true,      // no se sella por versión: la candidatura es «fecha_actualizacion > sidecars_fecha»
        async pendientes(db) {
            return db.collection('biblioteca').countDocuments(FILTRO_SIDECARS_DESACTUALIZADOS);
        },
        async ejecutarLote(db, { limite, onProgreso }) {
            // Los que fallan (una carpeta sin permiso de escritura…) se apartan unas horas en memoria y se DICE: antes el
            // fallo se tragaba y el mismo documento encabezaba cada tanda para siempre (encargo 20, U-1).
            const apartados = idsSidecarsApartados();
            const filtro = apartados.length ? { $and: [FILTRO_SIDECARS_DESACTUALIZADOS, { _id: { $nin: apartados } }] } : FILTRO_SIDECARS_DESACTUALIZADOS;
            const docs = await db.collection('biblioteca').find(filtro).limit(limite).toArray();
            let procesados = 0, cambios = 0, fallidos = 0;
            for (const doc of docs) {
                try {
                    const r = await regenerarSidecarsDoc(db, doc, carpetaDeDoc(doc));
                    if (r.ok) cambios++;   // (sinCarpeta también se sella, para que la cola drene)
                } catch (e) {
                    fallidos++;
                    sidecarsFallidos.set(String(doc._id), Date.now() + SIDECARS_APARTADO_MS);
                    console.warn(`   ⚠️ sidecars de «${doc.titulo || doc._id}» (${doc._id}): ${e.message} — apartado ${SIDECARS_APARTADO_MS / 3600000} h`);
                }
                procesados++;
                if (onProgreso) onProgreso(procesados, docs.length);
            }
            const pendientes = await db.collection('biblioteca').countDocuments(FILTRO_SIDECARS_DESACTUALIZADOS);
            return { procesados, cambios, pendientes, ...(fallidos ? { fallidos } : {}), apartados: idsSidecarsApartados().length };
        },
    },

    {
        id: 'versiones',
        etiqueta: 'Versiones del mismo libro',
        coste: 'gratis',
        descripcion: 'UNA FICHA POR LIBRO también cuando el ISBN llega DESPUÉS de la ingesta (Recuperar ISBN, Resolver ediciones, el Conformador, «🔎 Extraer ISBN», «¿Cuál es tu edición?», una edición a mano): si el libro que acaba de recibir o cambiar su ISBN tiene otra ficha con el mismo ISBN y título (otro formato u otro escaneo), las une como hace la ingesta —todos los ficheros se conservan como versiones, los datos se suman, la ficha retirada se archiva y su id redirige—. Si no es seguro (tomos, ISBN dudoso, páginas muy distintas…), las apunta en «Versiones por revisar». También la MISMA EDICIÓN con otro ISBN (el del ebook y el del impreso: mismo título, autores, editorial y año; nunca otra edición, traducción ni un clásico con muchas ediciones), una vez unido su atraso con «--misma-edicion --ejecutar». Sin IA ni APIs. No empieza hasta que el atraso se ha unido con «scripts/fusionar-versiones.js --ejecutar» (o «--marcar-al-dia»).',
        version: 1,
        loteDefecto: 200,
        cadenciaDefecto: 15,
        activaDefecto: true, // gratis, y es la misma regla que ya aplica la ingesta
        especial: true,      // no se sella por ficha: avanza una MARCA (fecha_actualizacion + _id) guardada en `ajustes`
        async pendientes(db) {
            const marca = await marcaVersiones(db);
            if (!marca) return 0;   // el atraso aún no se ha unido: no es trabajo de la campaña
            return db.collection('biblioteca').countDocuments(filtroTrasMarca(marca));
        },
        async ejecutarLote(db, { limite, onProgreso }) {
            const marca = await marcaVersiones(db);
            if (!marca) return { procesados: 0, cambios: 0, pendientes: 0 };
            const col = db.collection('biblioteca');
            const mismaEdicion = await mismaEdicionAlDia(db);
            const docs = await col.find(filtroTrasMarca(marca), { projection: { _id: 1, fecha_actualizacion: 1 } })
                .sort({ fecha_actualizacion: 1, _id: 1 }).limit(limite).toArray();
            let procesados = 0, cambios = 0;
            for (const d of docs) {
                // Una ficha que ya se ha retirado en esta misma tanda (era versión de otra) simplemente no aparece.
                let r = await fusionarVersionesDeDoc(db, d._id);
                // Sin otra ficha con su ISBN: ¿la misma edición con otro ISBN? Solo cuando el atraso de esa regla ya
                // se ha unido (scripts/fusionar-versiones.js --misma-edicion --ejecutar o --marcar-al-dia).
                if (!r && mismaEdicion) r = await unirMismaEdicionDeDoc(db, d._id);
                if (r?.fusionado) {
                    cambios++;
                    console.log(`   🔗 [versiones] ${d._id}: unida con ${r.porEdicion ? 'la misma edición (otro ISBN)' : 'otra versión del mismo libro'} → ficha ${r.principal}.`);
                }
                procesados++;
                // La marca avanza con cada ficha mirada: una tanda cortada no repite lo ya visto. La ficha principal de
                // una fusión sube su fecha_actualizacion y se vuelve a mirar en la próxima tanda (ya sin compañeras).
                await fijarMarcaVersiones(db, d.fecha_actualizacion, d._id);
                if (onProgreso) onProgreso(procesados, docs.length, cambios);
            }
            const pendientes = await col.countDocuments(filtroTrasMarca((await marcaVersiones(db)) || marca));
            return { procesados, cambios, pendientes };
        },
    },

    {
        id: 'recuentos',
        etiqueta: 'Recuento de libros de autores, editoriales y colecciones',
        coste: 'gratis',
        descripcion: 'Mantiene el nº de libros GUARDADO en cada autor y editorial, con el que las páginas «Autores» y «Editoriales» ordenan y paginan al instante (antes se calculaba en cada petición: ~25 s por página, y solo sobre los 5.000 primeros). La edición de una ficha, el borrado, la ingesta y las acciones de Autores/Editoriales ya lo actualizan al momento; esta campaña rehace el recuento COMPLETO cada RECUENTOS_CADA_H horas (6 por defecto) para conciliar lo que cambian el Conformador, otras campañas y los scripts, y solo escribe lo que cambió. La primera pasada rellena todos (hasta entonces las listas siguen con el cálculo de antes). También el nº de miembros, las portadas de muestra y la última fecha de cada COLECCIÓN (encargo 30, AE-11: «Colecciones» tardaba más de un minuto). Sin IA ni APIs.',
        version: 1,
        loteDefecto: 1,         // no itera fichas: cada tanda es UN recuento completo
        cadenciaDefecto: 30,
        activaDefecto: true,    // gratis (dos agregaciones en Atlas + escribir las diferencias)
        especial: true,         // no se sella por ficha: «pendiente» = toca un recuento completo
        async pendientes(db) {
            const cadaH = Number(process.env.RECUENTOS_CADA_H) || 6;
            const debido = (fecha) => !fecha || Date.now() - new Date(fecha).getTime() >= cadaH * 3600e3;
            // Debido si lo está el de autores/editoriales o el de colecciones (este llegó después: tiene su fecha).
            return debido(await ultimoRecuentoCompleto(db)) || debido(await ultimoRecuentoColecciones(db)) ? 1 : 0;
        },
        async ejecutarLote(db, { onProgreso }) {
            const r = await recontarTodo(db, { onProgreso: (fase, hechos, total) => onProgreso?.(hechos, total || 1) });
            const c = await recontarColeccionesTodo(db, { onProgreso: (fase, hechos, total) => onProgreso?.(hechos, total || 1) });
            console.log(`🔢 [recuentos] ${r.personasConLibros} personas y ${r.editorialesConLibros} editoriales con libros; ` +
                `${r.personasCambiadas + r.editorialesCambiadas} recuentos corregidos (${r.duracion_s} s). ` +
                `${c.conMiembros} colecciones con miembros, ${c.cambiadas} corregidas (${c.duracion_s} s).`);
            return { procesados: 1, cambios: r.personasCambiadas + r.editorialesCambiadas + c.cambiadas, pendientes: 0 };
        },
    },

    {
        id: 'equivalencias-cdu',
        etiqueta: 'Equivalencias CDU (por lote)',
        coste: 'ia',
        descripcion: 'Deduce con IA la CDU de los códigos Dewey/LCC NUEVOS que usan los libros con CDU pobre (000) y que aún no están en caché ni en el crosswalk determinista — MUCHOS códigos por LLAMADA (batch → menos coste/llamadas). Los aprende en equivalencias_cdu; luego «re-clasificar-cdu» resuelve cada libro GRATIS desde caché y mueve su carpeta. Pensada para después de un lote grande ingerido con INGESTA_CDU_SIN_IA=1 (la CDU quedó en 000).',
        version: 1,
        loteDefecto: 60,        // códigos por tanda (no documentos)
        cadenciaDefecto: 10,
        activaDefecto: false,   // consume IA → opt-in
        especial: true,         // no itera documentos: cuenta/gasta por CÓDIGOS distintos
        async pendientes(db) {
            return contarEquivalenciasPendientes(db);
        },
        async ejecutarLote(db, { limite, onProgreso }) {
            // Sin IA no hay nada que deducir (los códigos que la tabla sabe traducir ya no están pendientes).
            if (politicaIA()?.modo === 'ninguna') return { procesados: 0, cambios: 0, pendientes: await contarEquivalenciasPendientes(db), sinIA: true };
            const r = await precalentarEquivalencias(db, { limite, onProgreso });
            return { procesados: r.procesados, cambios: r.cambios, pendientes: r.pendientes };
        },
    },
];

const PORID = new Map(CAMPANAS.map((c) => [c.id, c]));

// ── AJUSTES (persistidos en Mongo, editables desde el panel) ────────────────────────────────
// Documento único `ajustes/_id:'campanas'` con overrides por campaña. Lo que no esté, cae al defecto.

const AJUSTES_ID = 'campanas';

/** ¿La campaña usa IA? (las que tienen el ajuste «IA»: todas / solo gratis / ninguna). */
const usaIA = (c) => c.coste === 'ia' || c.coste === 'ia-gratis';
const iaDefecto = (c) => c.iaDefecto || (c.coste === 'ia-gratis' ? 'gratis' : 'todas');
/** El coste que enseña el panel, según el ajuste de IA en vigor. */
const costeEfectivo = (c, ajuste) => !usaIA(c) ? c.coste : ajuste?.ia === 'ninguna' ? 'gratis' : ajuste?.ia === 'gratis' ? 'ia-gratis' : 'ia';

/** Lee la config efectiva por campaña = defecto del registro fusionado con el override guardado. */
export async function leerAjustesCampanas(db) {
    const guardado = await db.collection('ajustes').findOne({ _id: AJUSTES_ID }).catch(() => null);
    const overrides = (guardado && guardado.campanas) || {};
    const out = {};
    for (const c of CAMPANAS) {
        const o = overrides[c.id] || {};
        out[c.id] = {
            activa: typeof o.activa === 'boolean' ? o.activa : c.activaDefecto,
            lote: Number.isFinite(o.lote) && o.lote > 0 ? Math.min(2000, o.lote) : c.loteDefecto,
            cadenciaMin: Number.isFinite(o.cadenciaMin) && o.cadenciaMin > 0 ? o.cadenciaMin : c.cadenciaDefecto,
            ...(usaIA(c) ? { ia: MODOS_IA.includes(o.ia) ? o.ia : iaDefecto(c) } : {}),
        };
    }
    return out;
}

/**
 * INTERRUPTOR GENERAL de las campañas. Apagado = NINGUNA corre sola, pero cada una conserva su ajuste (activa, lote,
 * cadencia): al volver a encenderlo, todo sigue como lo dejaste. Por defecto, encendido.
 */
export async function campanasEncendidas(db) {
    const g = await db.collection('ajustes').findOne({ _id: AJUSTES_ID }, { projection: { encendidas: 1 } }).catch(() => null);
    return g?.encendidas !== false;
}
export async function fijarCampanasEncendidas(db, encendidas) {
    await db.collection('ajustes').updateOne({ _id: AJUSTES_ID }, { $set: { encendidas: !!encendidas } }, { upsert: true });
    return { ok: true, encendidas: !!encendidas };
}

/** Guarda el ajuste de UNA campaña (activa/lote/cadenciaMin). Solo campos válidos. */
// Topes de lo que se puede guardar (encargo 20, U-5): fuera de ellos → 400, nunca un recorte callado.
export const LOTE_CAMPANA_MAX = 2000;
export const CADENCIA_CAMPANA_MAX_MIN = 7 * 24 * 60;   // una semana

/**
 * Guarda el ajuste de UNA campaña (activa/lote/cadenciaMin/ia). Lo que no vale se RECHAZA con su motivo (antes se
 * recortaba o ignoraba contestando ok) y la respuesta trae `ajuste`, cómo ha quedado.
 */
export async function guardarAjusteCampana(db, id, cambios = {}) {
    if (!PORID.has(id)) return { ok: false, codigo: 404, motivo: 'campaña desconocida' };
    const camp = PORID.get(id);
    const set = {};
    const errores = [];
    const entero = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isInteger(Number(v));
    if ('activa' in cambios) {
        if (typeof cambios.activa === 'boolean') set[`campanas.${id}.activa`] = cambios.activa;
        else errores.push('activa: true o false');
    }
    if ('lote' in cambios) {
        if (entero(cambios.lote) && Number(cambios.lote) >= 1 && Number(cambios.lote) <= LOTE_CAMPANA_MAX) set[`campanas.${id}.lote`] = Number(cambios.lote);
        else errores.push(`lote: un entero de 1 a ${LOTE_CAMPANA_MAX}`);
    }
    if ('cadenciaMin' in cambios) {
        if (entero(cambios.cadenciaMin) && Number(cambios.cadenciaMin) >= 1 && Number(cambios.cadenciaMin) <= CADENCIA_CAMPANA_MAX_MIN) set[`campanas.${id}.cadenciaMin`] = Number(cambios.cadenciaMin);
        else errores.push(`cadenciaMin: un entero de 1 a ${CADENCIA_CAMPANA_MAX_MIN} minutos`);
    }
    if ('ia' in cambios) {
        if (!usaIA(camp)) errores.push('ia: esta campaña no usa IA');
        else if (MODOS_IA.includes(cambios.ia)) set[`campanas.${id}.ia`] = cambios.ia;
        else errores.push(`ia: ${MODOS_IA.join(', ')}`);
    }
    if (errores.length) return { ok: false, motivo: errores.join('; '), errores };
    if (!Object.keys(set).length) return { ok: false, motivo: 'nada que guardar' };
    await db.collection('ajustes').updateOne({ _id: AJUSTES_ID }, { $set: set }, { upsert: true });
    return { ok: true, ajuste: (await leerAjustesCampanas(db))[id] };
}

/** ¿Existe una campaña con ese id? (ejecutar/completar contestan 404 si no: encargo 20, U-2). */
export function existeCampana(id) {
    return PORID.has(id);
}

// ── CONTEO DE PENDIENTES ────────────────────────────────────────────────────────────────────

/** Filtro completo (candidatos + NO sellados a la versión actual) de una campaña por-documento. */
function filtroConSello(camp, base) {
    const partes = [base, { $or: [{ [`campanas.${camp.id}`]: { $exists: false } }, { [`campanas.${camp.id}`]: { $ne: camp.version } }] }];
    // Con el CANDADO (`locked`, fijado por una persona) ninguna campaña de fichas lo toca, como el Conformador (U-8).
    if (camp.coleccion === 'biblioteca') partes.push({ locked: { $ne: true } });
    return { $and: partes };
}

/** Nº de elementos que le quedan por procesar a una campaña (para el contador del panel). */
export async function pendientesCampana(db, camp) {
    if (camp.especial) return camp.pendientes(db);
    const base = await camp.candidatos(db);
    return db.collection(camp.coleccion).countDocuments(filtroConSello(camp, base));
}

/** Nombre legible de una campaña (para logs, «ocupado» y el panel). */
export function etiquetaCampana(id) {
    const c = PORID.get(id);
    return c ? c.etiqueta : id;
}

/** ¿Hay alguna campaña ejecutándose una tanda ahora mismo? */
export function campanaEnCurso() {
    for (const p of progreso.values()) if (p.enCurso) return true;
    return false;
}

// ── CONTADORES «Pendientes» EN CACHÉ ────────────────────────────────────────────────────────────
// Contar lo pendiente de cada campaña es un recorrido de la colección entera en Atlas (12 campañas, filtros con
// $exists/$expr que no usan índice). Hacerlo EN CADA carga del panel —y el panel sondea— sumaba más de lo que
// aguanta el proxy: «504» en la tarjeta de Campañas, sobre todo con Atlas ocupado por un script. Ahora el panel
// recibe al momento los últimos valores conocidos y el recuento se refresca en segundo plano, en paralelo y como
// mucho cada CONTEO_TTL_MS; cada tanda ejecutada actualiza además el suyo.
const CONTEO_TTL_MS = 2 * 60 * 1000;
const ESPERA_CONTEO_MS = 5000;           // lo que el panel espera por un recuento fresco antes de responder
const conteos = new Map();               // id → nº pendiente (último conocido)
let conteoEnCurso = null, conteoFecha = 0;

function refrescarConteos(db) {
    if (conteoEnCurso) return conteoEnCurso;
    conteoEnCurso = Promise.all(CAMPANAS.map(async (c) => {
        try { conteos.set(c.id, await pendientesCampana(db, c)); } catch { /* conserva el último valor */ }
    })).finally(() => { conteoFecha = Date.now(); conteoEnCurso = null; });
    return conteoEnCurso;
}

/** Estado + config + pendientes + PROGRESO de TODAS las campañas (para GET /api/campanas). */
export async function listarCampanas(db) {
    const cfg = await leerAjustesCampanas(db);
    if (Date.now() - conteoFecha > CONTEO_TTL_MS) {
        // Espera un poco por el recuento (la 1.ª vez suele bastar); si tarda, responde con lo que haya.
        await Promise.race([refrescarConteos(db), new Promise((r) => setTimeout(r, ESPERA_CONTEO_MS))]);
    }
    const out = [];
    for (const c of CAMPANAS) {
        const pendientes = conteos.has(c.id) ? conteos.get(c.id) : null;
        out.push({
            id: c.id, etiqueta: c.etiqueta, coste: costeEfectivo(c, cfg[c.id]), usaIA: usaIA(c), descripcion: c.descripcion,
            version: c.version, ...cfg[c.id], pendientes,
            // Cuándo se contaron (AE-7): todas a la vez, en caché CONTEO_TTL_MS; null = aún no se han contado.
            pendientes_fecha: conteos.has(c.id) && conteoFecha ? new Date(conteoFecha).toISOString() : null,
            ultimaEjecucion: ultimaEjecucion.get(c.id) || null,
            progreso: progreso.get(c.id) || null,   // { enCurso, procesados, objetivo, cambios } de la tanda en curso/última
            esperaIAHasta: (esperaIA.get(c.id)?.hasta > Date.now()) ? esperaIA.get(c.id).hasta : null,   // sin IA: en pausa hasta…
        });
    }
    return out;
}

// ── EJECUCIÓN ───────────────────────────────────────────────────────────────────────────────

const ultimaEjecucion = new Map(); // id → ms epoch de la última tanda (para la cadencia y el panel)

// ESPERA SIN IA. Una campaña con IA cuya tanda acaba sin ninguna IA disponible (todas las gratuitas en 429/503) no
// debe repetir cada N minutos: medido del 20 al 22-oct, «Refinar CDU» avanzaba una o dos tandas hacia las 9:00
// (cuando Google renueva la cuota gratis) y el resto del día repetía cada 16 min «40 procesados · 0 cambios»,
// leyendo Atlas y ensuciando el log para nada. Ahora espera y, al acabar, PRUEBA CON UN LIBRO (la tanda se corta en
// el primero que se queda sin IA): 30 min, el doble a cada fallo seguido, tope 2 h (config CAMPANAS_ESPERA_IA_*), y
// nunca más allá de la próxima renovación de la cuota diaria de Google. Antes el tope era 8 h, pero cada proveedor
// renueva a su hora (OpenRouter, z.ai, Mistral…) y la prueba cuesta un libro y unos 429 gratis (usuario, 8-dic:
// «vamos haciendo pequeñas pruebas y en el momento en que alguno resetee su cuota, continuamos»).
// Una tanda con IA borra la espera. En memoria: un reinicio del contenedor vuelve a intentarlo enseguida.
const esperaIA = new Map();   // id → { hasta, fallos }
const ESPERA_IA_BASE_MS = (Number(process.env.CAMPANAS_ESPERA_IA_MIN) || 30) * 60000;
const ESPERA_IA_MAX_MS = (Number(process.env.CAMPANAS_ESPERA_IA_MAX_MIN) || 120) * 60000;
function esperaSinIA(id) {
    const fallos = (esperaIA.get(id)?.fallos || 0) + 1;
    const backoff = Math.min(ESPERA_IA_BASE_MS * 2 ** (fallos - 1), ESPERA_IA_MAX_MS);
    const hasta = Math.min(Date.now() + backoff, reinicioCuotaPacifico());
    esperaIA.set(id, { hasta, fallos });
    return hasta;
}
const progreso = new Map();        // id → { enCurso, procesados, objetivo, cambios, inicio, fin } de la tanda

/** Anota la espera sin IA de una campaña (la usa también «Completar»: encargo 20, U-1) y devuelve hasta cuándo. */
export function registrarEsperaSinIA(id) {
    return esperaSinIA(id);
}

// Sidecars que fallan: id → hasta cuándo se apartan (en memoria; un reinicio los vuelve a intentar).
const sidecarsFallidos = new Map();
const SIDECARS_APARTADO_MS = 6 * 3600000;
function idsSidecarsApartados() {
    const ahora = Date.now();
    const ids = [];
    for (const [id, hasta] of sidecarsFallidos) {
        if (hasta <= ahora) sidecarsFallidos.delete(id);
        else ids.push(new ObjectId(id));
    }
    return ids;
}

/**
 * Ejecuta UNA tanda (hasta `limite`) de una campaña. Cede el turno si `debeAbortar()` (llegó ingesta).
 * Publica su avance en `progreso` (lo lee el panel para pintar una barra).
 * @returns {Promise<{procesados, cambios, pendientes, abortado}>}
 */
export async function ejecutarCampana(db, id, opciones = {}) {
    const camp = PORID.get(id);
    if (!camp) return { procesados: 0, cambios: 0, pendientes: 0, abortado: false };
    // La política de IA de la campaña (todas / solo gratis / ninguna) rige toda la IA que se llame en la tanda, y su
    // uso se anota a su nombre en el contador de IA (utils/uso-ia.js).
    return conOrigenIA(`campaña:${id}`, async () => {
        if (!usaIA(camp)) return ejecutarTanda(db, camp, opciones);
        const modo = (await leerAjustesCampanas(db))[id]?.ia || iaDefecto(camp);
        return conPoliticaIA(modo, () => ejecutarTanda(db, camp, opciones));
    });
}

async function ejecutarTanda(db, camp, { limite, debeAbortar = async () => false } = {}) {
    const id = camp.id;
    ultimaEjecucion.set(id, Date.now());
    const prog = { enCurso: true, procesados: 0, objetivo: limite, cambios: 0, inicio: Date.now(), fin: null };
    progreso.set(id, prog);

    try {
        if (camp.especial) {
            // Campaña sin iteración de documentos (descripciones): avanza por su propio callback.
            const bloqueosAntes = politicaIA()?.bloqueos || 0;
            const r = await camp.ejecutarLote(db, {
                limite,
                // `cambios` (opcional): las campañas que saben en vivo cuántos llevan lo pasan, y el panel lo enseña.
                onProgreso: (hechos, total, cambios) => {
                    prog.procesados = hechos;
                    if (total) prog.objetivo = total;
                    if (Number.isFinite(cambios)) prog.cambios = cambios;
                },
            });
            prog.cambios = r.cambios || 0;
            prog.procesados = r.procesados ?? prog.procesados;
            if (Number.isFinite(r.pendientes)) conteos.set(id, r.pendientes);
            // Sin IA, aunque la campaña no lo diga (encargo 20, U-1: equivalencias-cdu y descripciones nunca devolvían
            // `sinIA`): la política le negó la IA en la tanda y no cambió nada → el planificador espera, no repite.
            const negada = (politicaIA()?.bloqueos || 0) > bloqueosAntes;
            const sinIA = !!r.sinIA || (negada && !r.cambios);
            // «ninguna» y la tanda no hizo NADA (refinar-cdu sin IA sí avanza: sella lo que decide sin ella).
            const porPolitica = usaIA(camp) && politicaIA()?.modo === 'ninguna' && !r.procesados && !r.cambios && r.pendientes > 0;
            return { ...r, abortado: false, ...(sinIA || porPolitica ? { sinIA: true } : {}), ...(porPolitica ? { sinIAPorPolitica: true } : {}) };
        }

        const base = await camp.candidatos(db);
        const col = db.collection(camp.coleccion);
        const docs = await col.find(filtroConSello(camp, base), { projection: camp.proyeccion || {} }).limit(limite).toArray();
        prog.objetivo = docs.length;

        let procesados = 0, cambios = 0;
        for (const doc of docs) {
            if (await debeAbortar()) {
                const pendientes = await col.countDocuments(filtroConSello(camp, base));
                conteos.set(id, pendientes);
                return { procesados, cambios, pendientes, abortado: true };
            }
            // procesarDoc devuelve true/false (¿hubo cambio?) o { cambio, sellar:false } si la campaña se sella
            // ella misma (recuperar-isbn: solo cuando no queda esperanza).
            let sellar = true;
            const bloqueosAntes = politicaIA()?.bloqueos || 0;
            try {
                const res = await camp.procesarDoc(db, doc);
                const cambio = res && typeof res === 'object' ? res.cambio : res;
                if (res && typeof res === 'object' && res.sellar === false) sellar = false;
                if (cambio) {
                    cambios++;
                    // Refresca el índice de búsqueda de ESE doc (una campaña puede cambiar título/título
                    // original/autores/editorial, que son buscables). Best-effort: nunca rompe la campaña.
                    if (camp.coleccion === 'biblioteca') await indexarDoc(db, doc._id).catch(() => {});
                }
            } catch (e) {
                console.warn(`   ⚠️ campaña ${id} falló en ${doc._id}: ${e.message}`);
            }
            // Si la POLÍTICA DE IA dejó a este documento sin IA (solo gratis y saturadas, o ninguna), no se sella:
            // no se ha hecho de verdad, y sellarlo daría la campaña por terminada sin haber trabajado. Y se para la
            // tanda: los siguientes se quedarían igual (se reintenta en la próxima).
            if ((politicaIA()?.bloqueos || 0) > bloqueosAntes) {
                const pendientes = await col.countDocuments(filtroConSello(camp, base));
                conteos.set(id, pendientes);
                console.log(`🎯 [Campaña ${id}] IA no disponible con la política «${politicaIA().modo}»: la tanda para aquí y sigue en la próxima.`);
                return { procesados, cambios, pendientes, abortado: false, sinIA: true };
            }
            // Sella el documento (procesado, con o sin datos) para no reintentarlo mientras no suba la versión.
            if (sellar) await col.updateOne({ _id: doc._id }, { $set: { [`campanas.${camp.id}`]: camp.version } });
            procesados++;
            prog.procesados = procesados;
            prog.cambios = cambios;
            await espera(PAUSA_MS);
        }
        const pendientes = await col.countDocuments(filtroConSello(camp, base));
        conteos.set(id, pendientes);   // el contador del panel, al día sin otro recuento
        return { procesados, cambios, pendientes, abortado: false };
    } finally {
        prog.enCurso = false;
        prog.fin = Date.now();
    }
}

/**
 * Pasada del PLANIFICADOR: ejecuta una tanda de cada campaña ACTIVA cuya cadencia ya venció. La llama el
 * vigilante al reposo (bajo su lock, cediendo a la ingesta). No corre fuera del contenedor.
 * `alEmpezar(id)` se invoca antes de cada campaña (el vigilante lo usa para la etiqueta de actividad).
 * @returns {Promise<{lanzadas:number, cambios:number}>}
 */
export async function ejecutarCampanasDebidas({ debeAbortar = async () => false, alEmpezar = () => {} } = {}) {
    if (!PUEDE_CAMPANAS) return { lanzadas: 0, cambios: 0 };
    let db;
    try { db = await conectarDB(); } catch { return { lanzadas: 0, cambios: 0 }; }
    let lanzadas = 0, cambios = 0;
    for (const camp of CAMPANAS) {
        // El interruptor general y los ajustes se vuelven a leer ANTES DE CADA campaña (encargo 20, U-15): quien apaga
        // una, o todas, porque está gastando no debe ver empezar la siguiente de la pasada en curso.
        if (!(await campanasEncendidas(db))) break;   // interruptor general apagado
        const c = (await leerAjustesCampanas(db))[camp.id];
        if (!c.activa) continue;
        const ultima = ultimaEjecucion.get(camp.id) || 0;
        if (Date.now() - ultima < c.cadenciaMin * 60000) continue; // aún no toca
        if (Date.now() < (esperaIA.get(camp.id)?.hasta || 0)) continue; // sin IA: espera (ver esperaSinIA)
        if (await debeAbortar()) break;                             // cede a la ingesta
        alEmpezar(camp.id);
        const r = await ejecutarCampana(db, camp.id, { limite: c.lote, debeAbortar });
        lanzadas++;
        cambios += r.cambios;
        if (r.procesados || r.cambios)
            console.log(`🎯 [Campaña ${camp.id}] ${r.procesados} procesados · ${r.cambios} cambios · ${r.pendientes} pendientes.`);
        if (r.sinIA) {
            const hasta = esperaSinIA(camp.id);
            const hora = new Date(hasta).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
            console.log(`🎯 [Campaña ${camp.id}] sin IA disponible: en pausa hasta las ${hora} (intento ${esperaIA.get(camp.id).fallos} sin IA seguido).`);
        } else if (r.procesados || r.cambios) {
            esperaIA.delete(camp.id);   // volvió a haber IA (o la tanda no la necesitaba): cadencia normal
        }
        if (r.abortado) break;
    }
    return { lanzadas, cambios };
}
