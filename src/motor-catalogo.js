import { ObjectId } from 'mongodb';
import { conectarDB } from './database.js';
import { ErrorInfraestructura, esErrorDeMongo } from './errores.js';
import { resolverColeccion, resolverCabecera, registrarNumeroEnColeccion, separarNumeroColeccion } from './utils/colecciones.js';
import { resolverObra, registrarVolumenEnObra } from './utils/obras.js';
import { claveNumero, tituloCabecera, tituloUnificadoDeNumero, RE_DATOS_DE_CATALOGO_DE_LIBROS } from './utils/revistas.js';
import { resolverObraPorIsbn } from './utils/obra-autoridad.js';
import { variantesISBN } from './utils/identificadores.js';
import { resolverPersona } from './utils/resolver-persona.js';
import { separarAutores, depurarAutores } from './utils/autor-normalizar.js';
import { esAutorArtefacto } from './utils/parsear-nombre.js';
import { ROLES_VALIDOS, esComicPorDatos, promoverIlustradorSiComic } from './utils/contribuciones.js';
import { limpiarNombreEditorial } from './utils/editoriales-falsas.js';
import { modernizarCDU } from './utils/cdu-moderna.js';
import { cduReligionModerna } from './utils/cdu-religion.js';
import { resolverEditorial as resolverEditorialComun } from './utils/resolver-editorial.js';
import { alertasDepuradas } from './utils/alertas-informativas.js';
import { limpiarEntidadesDoc } from './utils/entidades-html.js';
import { nsfwAlEntrar } from './utils/nsfw-herencia.js';

const vacio = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const union = (a, b) => Array.from(new Set([...(a || []), ...(b || [])]));

// Textos que en realidad significan «no hay dato». Los modelos de IA (sobre todo los gratuitos de la rotación)
// responden a veces `"año_edicion": "null"` — la palabra entre comillas — en vez de null; ese texto pasaba todos
// los filtros de vacío y el $jsonSchema lo rechazaba (año_edicion debe ser number → error 121, 1-dic).
const RE_TEXTO_VACIO = /^(null|undefined|none|nan|n\/a|n\.a\.|-)$/i;

/**
 * Puerta única antes de buscar duplicados, fusionar o insertar (vale para todos los caminos de alta):
 *   · un campo de primer nivel cuyo valor es un texto «vacío» (`"null"`, `"undefined"`, `"N/A"`…) se quita;
 *   · `año_edicion` debe ser un número: un texto con un año dentro («2004», «c2004», «2004-05-01») se
 *     convierte; si no hay un año plausible, se quita (mejor sin año que un año inventado o un rechazo);
 *   · `mes_publicacion` escrito con cifras pasa a número (1-12; fuera de rango, se quita);
 *   · los textos (título, subtítulo, sinopsis, materias, nombres) sin entidades ni etiquetas HTML.
 * Modifica `doc` en el sitio.
 */
export function sanearValoresDeTexto(doc) {
    // Entidades y etiquetas HTML de los textos («Broca&#x2019;s Brain», «&lt;em&gt;», «&break;»): vienen de las
    // descripciones de Google Books/OpenLibrary y de los EPUB; ver utils/entidades-html.js.
    limpiarEntidadesDoc(doc);
    for (const [campo, valor] of Object.entries(doc)) {
        if (typeof valor === 'string' && RE_TEXTO_VACIO.test(valor.trim())) delete doc[campo];
        // Listas de nombres (autores, palabras clave…): fuera los elementos «vacíos» escritos como texto. Así
        // nacieron la editorial «null» (74 libros) y los autores «NONE»/«n/a» que hay en la base.
        else if (Array.isArray(valor)) {
            const limpia = valor.filter((x) => !(typeof x === 'string' && RE_TEXTO_VACIO.test(x.trim())));
            if (limpia.length !== valor.length) doc[campo] = limpia;
        }
    }

    if (doc.año_edicion !== undefined && doc.año_edicion !== null) {
        const año = typeof doc.año_edicion === 'number'
            ? doc.año_edicion
            : parseInt(String(doc.año_edicion).match(/\d{4}/)?.[0] ?? '', 10);
        const plausible = Number.isInteger(año) && año >= 1000 && año <= new Date().getFullYear() + 1;
        if (plausible) doc.año_edicion = año;
        else delete doc.año_edicion;
    }

    // Solo se convierte el mes escrito con cifras («05» → 5); un nombre («enero») se deja como viene.
    if (typeof doc.mes_publicacion === 'string' && /^\d{1,2}$/.test(doc.mes_publicacion.trim())) {
        const mes = parseInt(doc.mes_publicacion, 10);
        if (mes >= 1 && mes <= 12) doc.mes_publicacion = mes;
        else delete doc.mes_publicacion;
    }
    return doc;
}

// El $or con `versiones.hash_contenido` necesita SU índice: sin él, cada fichero que entra recorre la colección
// entera en Atlas. Se asegura una vez por proceso (createIndex es idempotente); también lo crea setup-mongo.js.
let indiceVersionesListo = null;
function asegurarIndiceVersiones(db) {
    if (!indiceVersionesListo) {
        indiceVersionesListo = db.collection('biblioteca')
            .createIndex({ 'versiones.hash_contenido': 1 }, { sparse: true, name: 'idx_versiones_hash' })
            .catch((e) => { console.warn(`[Catálogo] índice de hashes de versiones: ${e.message}`); });
    }
    return indiceVersionesListo;
}

/** Busca un documento ya catalogado por su hash de contenido (SHA-256). Para el atajo de ingesta:
 *  si el fichero entrante ya está archivado (hash idéntico) no hace falta extraer/enriquecer. */
export async function buscarDocPorHash(hash) {
    if (!hash) return null;
    const db = await conectarDB();
    await asegurarIndiceVersiones(db);
    return db.collection('biblioteca').findOne({ $or: [{ hash_contenido: hash }, { 'versiones.hash_contenido': hash }] });
}

/** Documento cuyo fichero TUVO este hash antes de modificarse (hashes_anteriores: ver utils/hash-doc.js). */
export async function buscarDocPorHashAnterior(hash) {
    if (!hash) return null;
    const db = await conectarDB();
    return db.collection('biblioteca').findOne({ 'hashes_anteriores.hash': hash }, { projection: { titulo: 1, ruta_base: 1, estado_verificacion: 1 } });
}

/**
 * Calcula los cambios al re-procesar un libro ya catalogado (búsqueda futura con mejor info).
 * Reglas: (1) rellenar huecos siempre; (2) si el registro estaba 'pendiente' y la nueva
 * pasada lo identifica ('completado'), refrescar identificadores/clasificación con los nuevos;
 * (3) unir formatos, palabras_clave, imágenes y alertas. Nunca se degrada un dato bueno.
 */
function calcularActualizacion(existente, nuevo) {
    const set = {};
    const CAMPOS = ['titulo', 'subtitulo', 'isbn', 'issn', 'idioma', 'cdu', 'dewey', 'lcc', 'lccn', 'sinopsis', 'editorial', 'año_edicion', 'portada', 'ubicacion', 'tipo_recurso', 'volumen_numero', 'numero_edicion', 'nombre_archivo', 'hash_contenido', 'mes_publicacion', 'numero_issue', 'clave_numero', 'coleccion', 'coleccion_nombre', 'coleccion_numero', 'coleccion_numero_auto', 'coleccion_fuente', 'obra', 'obra_titulo', 'volumen_titulo', 'isbn_obra', 'paginas', 'naturaleza', 'orden_estanteria', 'doi', 'revista', 'articulo', 'arxiv'];

    // (1) Rellenar huecos (añadir información donde FALTA nunca borra).
    for (const c of CAMPOS) if (vacio(existente[c]) && !vacio(nuevo[c])) set[c] = nuevo[c];

    // (2) Upgrade pendiente -> completado: la nueva pasada REEMPLAZA los escalares… SALVO si el doc está
    // BLOQUEADO (locked = curado a mano ≈ no_override): entonces solo se RELLENAN huecos y se UNEN listas,
    // pero NUNCA se reemplaza lo que el usuario fijó. «Más información: bien. Borrar información: mal.»
    const mejora = existente.estado_verificacion === 'pendiente' && nuevo.estado_verificacion === 'completado';
    if (mejora) {
        if (!existente.locked) for (const c of CAMPOS) if (!vacio(nuevo[c])) set[c] = nuevo[c];
        set.estado_verificacion = 'completado';
    }

    // (3) Uniones.
    const formatos = union(existente.formatos, nuevo.formatos);
    if (formatos.length !== (existente.formatos || []).length) set.formatos = formatos;

    const palabras = union(existente.palabras_clave, nuevo.palabras_clave);
    if (palabras.length !== (existente.palabras_clave || []).length) set.palabras_clave = palabras;

    // Identificadores vistos (todos los ISBN/ISSN): ADITIVO (unir, nunca perder los ya guardados).
    const isbnC = union(existente.isbn_candidatos, nuevo.isbn_candidatos);
    if (isbnC.length !== (existente.isbn_candidatos || []).length) set.isbn_candidatos = isbnC;
    const issnC = union(existente.issn_candidatos, nuevo.issn_candidatos);
    if (issnC.length !== (existente.issn_candidatos || []).length) set.issn_candidatos = issnC;

    const imgs = [...(existente.imagenes || [])];
    for (const im of (nuevo.imagenes || [])) if (!imgs.some(x => x.ruta === im.ruta)) imgs.push(im);
    if (imgs.length !== (existente.imagenes || []).length) set.imagenes = imgs;

    const alertas = union(existente.alertas_agente, nuevo.alertas_agente);
    // Sin notas de traza ni repeticiones (utils/alertas-informativas: el Atlas gratuito tiene 512 MB).
    set.alertas_agente = alertasDepuradas([...alertas, 'Registro actualizado con nueva información.']);

    // ISBNs alternativos (otras ediciones): unir por isbn sin perder los ya registrados.
    const altsEx = Array.isArray(existente.isbns_alternativos) ? existente.isbns_alternativos : [];
    const altsNu = Array.isArray(nuevo.isbns_alternativos) ? nuevo.isbns_alternativos : [];
    if (altsNu.length) {
        const mapa = new Map(altsEx.map(a => [a.isbn, a]));
        for (const a of altsNu) if (a && a.isbn && !mapa.has(a.isbn)) mapa.set(a.isbn, a);
        if (mapa.size !== altsEx.length) set.isbns_alternativos = [...mapa.values()];
    }

    set.fecha_actualizacion = new Date();
    return set;
}

/**
 * Nivel 3: resuelve relaciones (autores/editorial → ObjectId) y persiste en 'biblioteca'.
 * Inserta si es nuevo; si ya existe (por ISBN, ISSN o título), fusiona la información.
 * Los fallos de conexión/operación de MongoDB se elevan como ErrorInfraestructura (→ Reintentos).
 */
export async function procesarCatalogo(documentoEnriquecido, opciones = {}) {
    let db;
    try {
        db = await conectarDB();
    } catch (e) {
        throw new ErrorInfraestructura('MongoDB inalcanzable', e);
    }

    const coleccionBiblioteca = db.collection('biblioteca');
    const coleccionEditoriales = db.collection('editoriales');

    let docFinal = { ...documentoEnriquecido };
    // El alta rápida por ISBN (sin enriquecer) no trae este array; sin él, cualquier `.push` de aviso
    // (nuevo autor/colección/…) revienta con "Cannot read properties of undefined (reading 'push')".
    if (!Array.isArray(docFinal.alertas_agente)) docFinal.alertas_agente = [];
    // Un tomo "?" (sin número determinable) lleva volumen_numero AUSENTE, nunca null (el $jsonSchema
    // lo tipa number|string). Si llegara null, se elimina para que el campo no exista.
    if (docFinal.volumen_numero == null) delete docFinal.volumen_numero;
    // Valores «vacíos escritos como texto» y años/meses que no son números (ver sanearValoresDeTexto).
    sanearValoresDeTexto(docFinal);

    // Registra el tomo en el inventario de su obra (qué tomos hay y cuáles faltan). Declarada ANTES
    // del try para ser accesible también desde el manejador de E11000 (catch). Lee docFinal en el
    // momento de la llamada (ya tendrá .obra/.volumen_numero fijados por el paso 2c).
    const registrarTomo = async (idFinal) => {
        if (!idFinal) return;
        if (docFinal.tipo_recurso === 'revista') {
            // Número de revista → inventario cronológico de la CABECERA (colección tipo:'revista'),
            // no el array 1..N de las obras multivolumen.
            if (!docFinal.coleccion) return;
            await registrarNumeroEnColeccion(db, docFinal.coleccion, {
                clave: docFinal.clave_numero || null, 'año': docFinal.año_edicion ?? null,
                mes: docFinal.mes_publicacion ?? null, numero_issue: docFinal.numero_issue ?? null,
            }, idFinal);
        } else if (docFinal.obra) {
            // volumen_numero puede ser null ("tomo ?"): se registra igual (nunca se descarta un tomo).
            await registrarVolumenEnObra(db, docFinal.obra, docFinal.volumen_numero ?? null, idFinal, docFinal.obra_total);
        }
    };

    try {
        // 1. Autores (string → ObjectId; crea si no existe). La resolución (normaliza el marcador BNE «/**​/»,
        //    extrae fechas de vida, latiniza alfabetos no latinos + grafías alternativas, empareja/crea) vive
        //    en utils/resolver-persona.js, compartida con las contribuciones y los scripts de backfill.
        // CÓMIC: el dibujante es COAUTOR (al mismo nivel que el guionista). Antes de resolver, se pasan los
        // 'ilustrador' de la mención a AUTOR (el guionista ya viene como autor del parser). Anti-pérdida: solo
        // añade, no quita nada.
        if (Array.isArray(docFinal.contribuciones_nombres) && esComicPorDatos(docFinal)) {
            const { autoresExtra, contribuciones } = promoverIlustradorSiComic(docFinal.contribuciones_nombres, true);
            if (autoresExtra.length) {
                docFinal.autores = [...(docFinal.autores || []), ...autoresExtra];
                docFinal.contribuciones_nombres = contribuciones;
            }
        }

        if (docFinal.autores && docFinal.autores.length > 0) {
            // Última red (venga de donde venga la lista): artefactos y grafías repetidas fuera (autor-normalizar).
            const dep = depurarAutores(docFinal.autores, { esArtefacto: esAutorArtefacto });
            if (dep.descartados.length) docFinal.alertas_agente.push(`Autor(es) descartado(s) (artefacto o repetido): «${dep.descartados.join('»; «').slice(0, 160)}».`);
            docFinal.autores = dep.autores;
            // Editores, ilustradores… sacados de una mención explotada («edited by A, B», «X • Illustrated by Y»).
            if (dep.contribuciones.length) docFinal.contribuciones_nombres = [...(docFinal.contribuciones_nombres || []), ...dep.contribuciones];
        }
        if (docFinal.autores && docFinal.autores.length > 0) {
            const ids = [];
            const vistos = new Set();
            for (const autor of docFinal.autores) {
                if (typeof autor === 'string') {
                    // Una cadena puede traer VARIAS personas unidas por « & »/« ; »/« / » (p. ej. un epub con
                    // «Carroll, Lewis & Gardner, Martin») → se separan en personas distintas (normalización).
                    for (const nombre of separarAutores(autor)) {
                        const r = await resolverPersona(db, nombre);
                        if (!r || vistos.has(String(r._id))) continue;
                        vistos.add(String(r._id));
                        ids.push(r._id);
                        if (r.creada) docFinal.alertas_agente.push(`Nuevo autor registrado: ${r.nombre}`);
                    }
                } else if (!vistos.has(String(autor))) { vistos.add(String(autor)); ids.push(autor); }
            }
            docFinal.autores = ids;
        }

        // 1b. CONTRIBUCIONES con ROL (traductor/ilustrador/prologuista/anotador/editor/compilador), extraídas
        //     de la mención de responsabilidad. Llegan como `contribuciones_nombres:[{nombre,rol}]` (el autor
        //     principal ya se excluyó al parsear) → se resuelven a `contribuciones:[{persona,rol}]`, dedup por
        //     (persona,rol). Rol no reconocido → se ignora. El campo de trabajo crudo no se persiste.
        if (Array.isArray(docFinal.contribuciones_nombres) && docFinal.contribuciones_nombres.length) {
            const contribs = [];
            const vistos = new Set();
            for (const c of docFinal.contribuciones_nombres) {
                if (!c || !c.nombre || !ROLES_VALIDOS.includes(c.rol) || c.rol === 'autor') continue;
                // Una MISMA contribución puede traer VARIAS personas unidas por « & »/« ; »/« / » (p. ej. la IA
                // devolvió 5 ilustradores en un solo `nombre`: «Rochegrosse, Georges & Rackham, Arthur & …») →
                // se separan en personas distintas, cada una con el MISMO rol (igual que los autores en 1a).
                for (const nombre of separarAutores(c.nombre)) {
                    const r = await resolverPersona(db, nombre);
                    if (!r) continue;
                    const clave = `${String(r._id)}|${c.rol}`;
                    if (vistos.has(clave)) continue;
                    vistos.add(clave);
                    contribs.push({ persona: r._id, rol: c.rol });
                    if (r.creada) docFinal.alertas_agente.push(`Nuevo contribuyente (${c.rol}): ${r.nombre}`);
                }
            }
            if (contribs.length) docFinal.contribuciones = contribs;
        }
        delete docFinal.contribuciones_nombres;

        // CDU en notación MODERNA (820 → 821.111), venga de donde venga: última red antes de guardar (cdu-moderna.js).
        if (docFinal.cdu) docFinal.cdu = modernizarCDU(docFinal.cdu);
        // Y la clase 2 (religión), que se rehízo entera en 2000: «282» antiguo (Iglesia católica) → «272». Necesita el
        // contexto del libro (Dewey, LCC, título) porque el mismo número vale en los dos esquemas (cdu-religion.js).
        if (docFinal.cdu) {
            const rel = cduReligionModerna(docFinal.cdu, docFinal);
            if (rel.cambio) {
                docFinal.alertas_agente.push(`CDU de religión en notación actual: ${docFinal.cdu} → ${rel.cdu}. ${rel.motivos.join('; ')}`);
                docFinal.cdu = rel.cdu;
            }
        }
        // DE DÓNDE SALIÓ LA CDU, siempre: la regla de prioridad (prioridad-cdu.js) decide con ese dato si otra tarea
        // puede cambiarla. Algunos caminos (colecciones, transmedia) no lo anotaban — 53 de 491 ingestas de octubre —
        // y contaban como deducidas solo por defecto. Una CDU de verdad sin fuente conocida ES deducida.
        if (docFinal.cdu && !/^0*$/.test(String(docFinal.cdu).trim()) && !docFinal.cdu_fuente) docFinal.cdu_fuente = 'clasificador';

        // 2. Editorial (string → ObjectId; crea si no existe).
        if (docFinal.editorial && typeof docFinal.editorial === 'string') {
            // Por nombre O GRAFÍA («Catedra Ediciones» → «Cátedra»): utils/resolver-editorial.js, la puerta única.
            const id = await resolverEditorialComun(db, docFinal.editorial, {
                isbn: docFinal.isbn || null,
                alCrear: (n) => docFinal.alertas_agente.push(`Nueva editorial registrada: ${n}`),
            });
            if (id) docFinal.editorial = id; else delete docFinal.editorial;
        }

        // SERIE POR ISSN vs CARPETA: un libro con ISSN de serie cuya «colección» solo es el nombre de su CARPETA
        // (coleccion_fuente 'carpeta') va a la serie que dice el ISSN, si ya existe — no se crea la colección de la
        // carpeta (2b) ni se le pone su nombre (2e). Lo aprendido al reorganizar las colecciones (2-oct): una carpeta
        // «English Literature» con un ISSN de Benjamins acabó renombrando la serie de Benjamins.
        const serieDelIssn = (docFinal.tipo_recurso === 'libro' && docFinal.issn && docFinal.coleccion_fuente === 'carpeta')
            ? await db.collection('colecciones').findOne({ issn: docFinal.issn }, { projection: { nombre: 1 } })
            : null;
        if (serieDelIssn) {
            docFinal.alertas_agente.push(`Colección: la carpeta «${docFinal.coleccion_nombre}» no es su serie; por el ISSN ${docFinal.issn} es de «${serieDelIssn.nombre}».`);
            docFinal.coleccion_nombre = serieDelIssn.nombre;
            docFinal.coleccion_fuente = 'autoridad';
            delete docFinal.coleccion_numero_auto;
        }

        // 2b. Colección/serie (nombre → ObjectId en 'colecciones'; crea si no existe, enlazando
        // la editorial ya resuelta). Se conserva coleccion_nombre denormalizado para MARC/registro.
        if (docFinal.coleccion_nombre && typeof docFinal.coleccion_nombre === 'string') {
            // Separar el número de volumen embebido en el nombre («Alianza Cien 15» → «Alianza Cien» + nº 15)
            // y unificar la grafía (alias), para NO crear una colección por cada tomo. El número, si aún no
            // estaba, pasa a coleccion_numero. Así todos los volúmenes enlazan a la MISMA colección.
            const { nombre: nomColeccion, numero: numColeccion } = separarNumeroColeccion(docFinal.coleccion_nombre);
            if (nomColeccion) docFinal.coleccion_nombre = nomColeccion;
            if (numColeccion && !docFinal.coleccion_numero) docFinal.coleccion_numero = String(numColeccion);
            const edId = (docFinal.editorial && typeof docFinal.editorial !== 'string') ? docFinal.editorial : null;
            const { _id, creada } = await resolverColeccion(db, docFinal.coleccion_nombre, edId);
            if (creada) docFinal.alertas_agente.push(`Nueva colección registrada: ${docFinal.coleccion_nombre}`);

            // NUMERACIÓN dentro de la colección (regla: el número EDITORIAL —leído del nombre/ISBN/datos—
            // PREVALECE; el asignado automáticamente cede). `coleccion_numero_auto:true` marca el AUTO, para
            // poder distinguirlo (y renumerarlo) después.
            // (No en una serie EDITORIAL puesta por la autoridad: ahí el número es el del editor o ninguno.)
            if (opciones.serieAuto && !docFinal.coleccion_numero && docFinal.coleccion_fuente !== 'autoridad') {
                // Serie automática (drop por carpeta): sin número propio → el siguiente por encima del máximo.
                const miembros = await coleccionBiblioteca
                    .find({ coleccion: _id }, { projection: { coleccion_numero: 1 } }).toArray();
                const maxN = miembros.reduce((m, d) => {
                    const n = parseInt(d.coleccion_numero, 10);
                    return Number.isFinite(n) && n > m ? n : m;
                }, 0);
                docFinal.coleccion_numero = String(maxN + 1);
                docFinal.coleccion_numero_auto = true;
            } else if (docFinal.coleccion_numero != null && docFinal.coleccion_numero_auto !== true) {
                // Número EDITORIAL: si un miembro AUTO ya ocupa ese número, se le renumera a un hueco libre y
                // el entrante conserva el suyo → nunca hay conflicto de numeración.
                const nEnt = parseInt(docFinal.coleccion_numero, 10);
                if (Number.isFinite(nEnt)) {
                    const choca = await coleccionBiblioteca.findOne({ coleccion: _id, coleccion_numero: String(nEnt), coleccion_numero_auto: true });
                    if (choca) {
                        const miembros = await coleccionBiblioteca.find({ coleccion: _id }, { projection: { coleccion_numero: 1 } }).toArray();
                        const usados = new Set(miembros.map(d => parseInt(d.coleccion_numero, 10)).filter(Number.isFinite));
                        let libre = nEnt + 1; while (usados.has(libre)) libre++;
                        await coleccionBiblioteca.updateOne({ _id: choca._id }, { $set: { coleccion_numero: String(libre), coleccion_numero_auto: true } });
                        docFinal.alertas_agente.push(`Nº ${nEnt} de la colección liberado (editorial); el miembro auto pasa a ${libre}.`);
                    }
                }
            }
            docFinal.coleccion = _id;
        }

        // 2c. Obra multivolumen de LIBROS (tras editorial/colección, que se enlazan a la obra). Todos
        // los tomos comparten la CDU de la obra (un solo classmark → se archivan juntos). Las revistas
        // NO entran aquí: tienen su propio camino (2d), aunque traigan obra_titulo.
        if (docFinal.obra_titulo && typeof docFinal.obra_titulo === 'string' && docFinal.tipo_recurso !== 'revista') {
            const edId = (docFinal.editorial && typeof docFinal.editorial !== 'string') ? docFinal.editorial : null;
            const colId = (docFinal.coleccion && typeof docFinal.coleccion !== 'string') ? docFinal.coleccion : null;
            const { _id, cdu: cduObra, titulo: tituloObra, isbn_obra: isbnObra, creada } = await resolverObra(db, {
                titulo: docFinal.obra_titulo, isbn_obra: docFinal.isbn_obra,
                editorialId: edId, coleccionId: colId, cdu: docFinal.cdu, total: docFinal.obra_total,
                volumen: docFinal.volumen_numero ?? null,
            });
            if (creada) docFinal.alertas_agente.push(`Nueva obra multivolumen registrada: ${docFinal.obra_titulo}`);
            if (_id) docFinal.obra = _id;
            if (cduObra) docFinal.cdu = cduObra; // todos los tomos comparten la CDU de la obra
            // …y el ISBN de la obra + el TÍTULO CANÓNICOS: todos los tomos usan los MISMOS → misma carpeta
            // /CDU/<cdu>/obras/<isbn_obra | titulo>/. Evita que un tomo con/sin isbn_obra, o con una variante
            // del título, caiga en otra carpeta. (La carpeta prefiere el isbn_obra; si la obra no lo tiene, el título.)
            if (tituloObra) docFinal.obra_titulo = tituloObra;
            if (isbnObra) docFinal.isbn_obra = isbnObra;

            // Al CREAR la obra: resolver su título/sinopsis reales por el isbn_obra (autoridad), ya —
            // no esperar al Conformador. Fire-and-forget para NO añadir latencia a la ingesta del tomo
            // (la obra se renombra 1-2 s después); si la API falla, queda el nombre de carpeta y el
            // Conformador (completar-obra-por-isbn) lo reintenta.
            if (creada && _id && docFinal.isbn_obra) {
                resolverObraPorIsbn(db, _id)
                    .then(r => { if (r?.ok) console.log(`   📖 Obra resuelta por ISBN: "${r.titulo}".`); })
                    .catch(() => {});
            }
        }

        // 2d. CABECERA DE REVISTA (se modela como obra: tipo:'revista' + issn_obra). El ISSN es el
        // pivote: cada número se cuelga de su cabecera y su identidad es (cabecera, clave-de-número),
        // NO el ISSN suelto (eso fusionaba TODOS los números en un solo documento). Sin fecha/nº →
        // miembro "sin fecha" de la cabecera (nunca se fusiona, nunca se pierde).
        // `cabecera_nombre` = la cabecera CANÓNICA que da la guía de la carpeta (servicio-ingesta, paso 1ter): manda
        // sobre la deducida del título del número, que con un nombre de fichero críptico sale mal. Es un dato de
        // tránsito: se retira aquí para que no se guarde en el documento.
        const cabeceraGuia = docFinal.cabecera_nombre || null;
        // Más datos de tránsito de la guía (servicio-ingesta, 1ter): la CDU de la PUBLICACIÓN, su descripción y si el
        // nombre de la cabecera se LEYÓ en la portada (visión al inspeccionar) en vez de sacarse del nombre de carpeta.
        const cduGuia = docFinal.cabecera_cdu || null;
        const descripcionGuia = docFinal.cabecera_descripcion || null;
        const nombreVerificado = !!docFinal.cabecera_verificada;
        delete docFinal.cabecera_nombre;
        delete docFinal.cabecera_cdu;
        delete docFinal.cabecera_descripcion;
        delete docFinal.cabecera_verificada;
        if (docFinal.tipo_recurso === 'revista') {
            const cn = claveNumero(docFinal);
            if (cn) docFinal.clave_numero = cn; else delete docFinal.clave_numero;
            const cabTitulo = cabeceraGuia || tituloCabecera(docFinal.obra_titulo || docFinal.titulo);
            if (docFinal.issn || cabTitulo) {
                const edId = (docFinal.editorial && typeof docFinal.editorial !== 'string') ? docFinal.editorial : null;
                const { _id, cdu: cduCab, editorial: editorialCab, creada, renombrada } = await resolverCabecera(db, {
                    nombre: cabTitulo, issn: docFinal.issn, tipo: 'revista', editorialId: edId, cdu: docFinal.cdu,
                    descripcion: descripcionGuia, nombreVerificado: nombreVerificado && !!cabeceraGuia,
                    naturaleza: docFinal.naturaleza || null,   // cómics: la cabecera hereda naturaleza:'comic'
                });
                if (creada) docFinal.alertas_agente.push(`Nueva cabecera de revista registrada: ${cabTitulo || docFinal.issn}`);
                // Número sin editorial → la de su cabecera (98 números de «Don Miki» habían entrado sin ella).
                if (!docFinal.editorial && editorialCab) docFinal.editorial = editorialCab;
                if (renombrada) docFinal.alertas_agente.push(`Cabecera «${renombrada}» renombrada a «${cabTitulo}» (nombre leído en la portada).`);
                if (_id) {
                    // El nombre REAL de la cabecera (encontrada por ISSN puede llamarse de otra forma que el título del
                    // número: antes se copiaba el del número y quedaba desfasado), y con él el TÍTULO UNIFICADO del
                    // número («Easy Cook nº 219 (septiembre 2020)» en vez de «downmagaz.com»; el título de verdad que
                    // trajera, a subtítulo).
                    const cabReal = await db.collection('colecciones').findOne({ _id }, { projection: { nombre: 1 } });
                    const nombreCab = cabReal?.nombre || cabTitulo;
                    docFinal.coleccion = _id;
                    if (nombreCab) docFinal.coleccion_nombre = nombreCab;
                    const contaminado = (docFinal.alertas_agente || []).some((a) => RE_DATOS_DE_CATALOGO_DE_LIBROS.test(String(a)));
                    const u = tituloUnificadoDeNumero(docFinal, nombreCab, { contaminado });
                    if (u) {
                        if (u.subtitulo) docFinal.subtitulo = u.subtitulo;
                        docFinal.titulo = u.titulo;
                        docFinal.alertas_agente.push(`Título «${u.anterior}» → «${u.titulo}» (el de los números de su cabecera)${u.subtitulo ? '; el anterior, a subtítulo' : ''}.`);
                    }
                }
                // Los números comparten la CDU de la cabecera… salvo que la de la cabecera sea GENÉRICA (0/000: nació
                // del primer número sin CDU) y este número traiga una buena: entonces se CORRIGE la cabecera, en vez de
                // imponer su 000 a todos los números que vengan. resolverCabecera solo rellena una CDU vacía, y un
                // «000» no está vacío.
                // Con la CDU de la GUÍA manda la guía, también sobre la cabecera: es la CDU de la publicación vista entera
                // (la inspección de la carpeta), y la de la cabecera pudo nacer de un primer número mal clasificado
                // (medido: «l'historie» nació con 74 por un Dewey 741.5 de un libro homónimo, y se lo imponía a todos).
                const generica = (c) => ['', '0', '000'].includes(String(c || '').trim());
                if (cduGuia) {
                    docFinal.cdu = cduGuia;
                    if (_id && cduCab !== cduGuia) {
                        await db.collection('colecciones').updateOne({ _id }, { $set: { cdu: cduGuia, fecha_actualizacion: new Date() } });
                        docFinal.alertas_agente.push(`CDU de la cabecera «${cabTitulo || docFinal.issn}» ${cduCab ? `corregida: ${cduCab} →` : 'fijada:'} ${cduGuia} (guía de la carpeta).`);
                    }
                } else if (cduCab && !generica(cduCab)) docFinal.cdu = cduCab;
                else if (_id && !generica(docFinal.cdu)) {
                    await db.collection('colecciones').updateOne({ _id }, { $set: { cdu: docFinal.cdu, fecha_actualizacion: new Date() } });
                    docFinal.alertas_agente.push(`CDU de la cabecera «${cabTitulo || docFinal.issn}» corregida: ${cduCab || '(vacía)'} → ${docFinal.cdu}.`);
                }
            }
        }

        // 2e. SERIE de LIBROS con ISSN de serie (p. ej. «Graduate Texts in Physics», ISSN 1868-4513): el
        // libro conserva su PROPIO ISBN; el ISSN es la AUTORIDAD de la SERIE, no del libro. Se modela como
        // colección tipo:'libro' (pivote ISSN) y el libro se cuelga de ella. El ISSN se RETIRA del
        // documento (su identidad es el ISBN; el ISSN vive en la colección) — así un ISSN de serie no
        // convierte el libro en revista ni fusiona libros distintos. Si 2b ya creó la colección por su
        // nombre, resolverCabecera la reencuentra por nombre y le añade el ISSN (no duplica).
        if (docFinal.tipo_recurso === 'libro' && docFinal.issn) {
            const edId = (docFinal.editorial && typeof docFinal.editorial !== 'string') ? docFinal.editorial : null;
            const nombreSerie = docFinal.coleccion_nombre || docFinal.obra_titulo || null;
            const { _id, creada } = await resolverCabecera(db, {
                nombre: nombreSerie, issn: docFinal.issn, tipo: 'libro', editorialId: edId, cdu: docFinal.cdu,
            });
            if (creada) docFinal.alertas_agente.push(`Nueva serie de libros registrada (ISSN ${docFinal.issn}): ${nombreSerie || docFinal.issn}`);
            if (_id) { docFinal.coleccion = _id; if (nombreSerie) docFinal.coleccion_nombre = nombreSerie; }
            delete docFinal.issn; // la autoridad ISSN vive en la colección, no en el libro
        }

        // 2f. ARTÍCULO → CABECERA de su REVISTA de origen. El artículo se cuelga de la revista (colección
        // tipo:'revista', pivote ISSN) como MIEMBRO, igual que un número de esa revista — así el artículo y los
        // números de la misma revista comparten cabecera. `revista` (nombre) e `issn` los da Crossref por el DOI.
        // El ISSN es la AUTORIDAD de la REVISTA (cabecera), no del artículo → se retira del doc (como en 2e). El
        // artículo conserva su identidad PROPIA: el DOI.
        if (docFinal.tipo_recurso === 'articulo' && (docFinal.issn || docFinal.revista)) {
            const edId = (docFinal.editorial && typeof docFinal.editorial !== 'string') ? docFinal.editorial : null;
            const { _id, cdu: cduCab, creada } = await resolverCabecera(db, {
                nombre: docFinal.revista || null, issn: docFinal.issn || null, tipo: 'revista', editorialId: edId, cdu: docFinal.cdu,
            });
            if (creada) docFinal.alertas_agente.push(`Nueva revista registrada para el artículo: ${docFinal.revista || docFinal.issn}`);
            if (_id) {
                docFinal.coleccion = _id;
                if (docFinal.revista) docFinal.coleccion_nombre = docFinal.revista;
                if (cduCab && !docFinal.cdu) docFinal.cdu = cduCab; // sin CDU propia → hereda la de la revista
            }
            delete docFinal.issn;    // la autoridad ISSN vive en la cabecera, no en el artículo
            delete docFinal.revista; // ya es la colección (coleccion_nombre); no duplicar en el doc
        }

        // NSFW HEREDADO: un nuevo miembro de una obra/colección marcada NSFW nace NSFW (así la marca
        // PROPAGA a los miembros FUTUROS; los actuales se propagan al marcar el padre desde el panel).
        if (!docFinal.nsfw && (docFinal.coleccion || docFinal.obra)) {
            const padres = await Promise.all([
                docFinal.coleccion ? db.collection('colecciones').findOne({ _id: docFinal.coleccion }, { projection: { nsfw: 1 } }) : null,
                docFinal.obra ? db.collection('obras').findOne({ _id: docFinal.obra }, { projection: { nsfw: 1 } }) : null,
            ]);
            if (padres.some(p => p?.nsfw)) docFinal.nsfw = true;
        }

        // SEGURIDAD MULTIVOLUMEN — un TOMO JAMÁS debe fusionarse con otro documento por su ISBN
        // (eso fusionaba/perdía tomos). Su identidad es (obra, volumen_numero), NO el ISBN. Por eso,
        // si el `isbn` del tomo (a) es el de la OBRA completa (set), o (b) ya pertenece a OTRO
        // documento (otro tomo, una variante de formato print/epub/tapa, o un código espurio), se
        // DESCARTA del tomo —que se guarda SIN isbn, identificado por obra+nº— y se marca anomalía.
        // Vale más un tomo sin ISBN que un tomo perdido.
        if (docFinal.obra && docFinal.isbn) {
            const variantesObra = docFinal.isbn_obra ? new Set(variantesISBN(docFinal.isbn_obra)) : new Set();
            const esDelSet = variantesISBN(docFinal.isbn).some(v => variantesObra.has(v));
            const choca = esDelSet ? null : await coleccionBiblioteca.findOne({ isbn: docFinal.isbn });
            const mismoTomo = choca && String(choca.obra) === String(docFinal.obra)
                && choca.volumen_numero != null && choca.volumen_numero === docFinal.volumen_numero;
            if (esDelSet) {
                delete docFinal.isbn; // el ISBN del set no es el del tomo
            } else if (choca && !mismoTomo) {
                docFinal.alertas_agente.push(`⚠ ISBN ${docFinal.isbn} ya pertenece a otro documento (${choca._id}); el tomo se guarda SIN isbn para NO fusionarlo.`);
                delete docFinal.isbn;
                docFinal.revision_requerida = true;
            }
        }

        // 3. Deduplicación en tres niveles:
        //
        // NIVEL A — Hash de contenido (SHA-256): detecta copias exactas del mismo archivo.
        //   • Mismo hash + mismo nombre_archivo → re-proceso del mismo fichero → ACTUALIZAR.
        //   • Mismo hash + nombre distinto → copia exacta con otro nombre → DUPLICADO_EXACTO.
        //
        // NIVEL B — Revistas: dedup por número de issue (ISSN + año + mes).
        //
        // NIVEL C — Libros con ISBN: solo actualiza si el nombre_archivo coincide (o el doc
        //   existente aún no tiene nombre_archivo — compatibilidad con docs pre-hash).
        //   Versiones distintas del mismo ISBN (ej. ePubLibre r2.7 vs r2.9) son docs distintos.

        // "CONSERVAR AMBOS" (opciones.forzarNuevo, override forzar_nuevo): se OMITE TODA la
        // deduplicación y se inserta como documento DISTINTO aunque comparta ISBN/título con otro
        // (biblioteca no tiene índice único de ISBN; servicio-ingesta desambigua la carpeta con un
        // sufijo del _id). Lo usa el panel para reingestar un duplicado que es otra edición/ejemplar.
        let filtro = null;
        if (!opciones.forzarNuevo) {
            // — Nivel A: hash
            if (docFinal.hash_contenido) {
                await asegurarIndiceVersiones(db);
                const hashDoc = await coleccionBiblioteca.findOne({
                    $or: [{ hash_contenido: docFinal.hash_contenido }, { 'versiones.hash_contenido': docFinal.hash_contenido }],
                });
                if (hashDoc) {
                    // Coincide con una VERSIÓN de la ficha (otro formato/escaneo unido a ella), no con su fichero
                    // principal: es una copia exacta de esa versión. Nunca se «actualiza» la ficha con ella (pisaría
                    // el nombre y el hash del principal).
                    if (hashDoc.hash_contenido !== docFinal.hash_contenido) return { ...hashDoc, operacion: 'duplicado_exacto' };
                    if (hashDoc.nombre_archivo === docFinal.nombre_archivo) {
                        // Mismo fichero reprocesado (vuelta del Inbox, re-ingesta manual, etc.)
                        const cambios = calcularActualizacion(hashDoc, docFinal);
                        await nsfwAlEntrar(db, hashDoc._id, cambios);   // entra en un conjunto marcado → marcado (AF-3)
                        await coleccionBiblioteca.updateOne({ _id: hashDoc._id }, { $set: cambios });
                        const actualizado = await coleccionBiblioteca.findOne({ _id: hashDoc._id });
                        await registrarTomo(hashDoc._id);
                        return { ...actualizado, operacion: 'actualizacion' };
                    }
                    // Mismo contenido, nombre distinto → el llamante envía a Cuarentena
                    return { ...hashDoc, operacion: 'duplicado_exacto' };
                }
            }

            // — PAPEL: un ejemplar en papel es un OBJETO FÍSICO con su ficha (estantería, NFC) y nunca se une con
            //   otra, aunque comparta ISBN, cabecera+número o tomo (decisión del usuario, 22-dic). Solo el hash
            //   idéntico (Nivel A: la misma foto reenviada) lo reconoce; si no, siempre es una ficha NUEVA. Antes
            //   el segundo ejemplar con el mismo nombre de foto, o un ejemplar dado de alta por ISBN sin fichero,
            //   ACTUALIZABA la ficha del primero (informe de BiblioLud K-1/K-3, 30-dic).
            if ((docFinal.formatos || []).includes('papel')) {
                filtro = null;
            // — Nivel B0: tomo de obra multivolumen → (obra, volumen_numero) lo identifica.
            } else if (docFinal.obra && docFinal.volumen_numero != null) {
                filtro = { obra: docFinal.obra, volumen_numero: docFinal.volumen_numero };
            } else if (docFinal.tipo_recurso === 'revista') {
                // Identidad ROBUSTA de un número = (cabecera, clave-de-número). La cabecera es una
                // COLECCIÓN (tipo:'revista'). El ISSN suelto YA NO se usa como clave (fusionaba todos los
                // números). Con cabecera pero SIN clave (sin fecha/nº) → insertar (miembro "sin fecha").
                // Sin cabecera (sin ISSN) → caer a (título + año [+ mes]).
                if (docFinal.coleccion) {
                    if (docFinal.clave_numero) filtro = { coleccion: docFinal.coleccion, clave_numero: docFinal.clave_numero };
                } else if (docFinal.titulo && docFinal.año_edicion && docFinal.mes_publicacion) {
                    filtro = { titulo: docFinal.titulo, año_edicion: docFinal.año_edicion, mes_publicacion: docFinal.mes_publicacion };
                } else if (docFinal.titulo && docFinal.año_edicion) {
                    filtro = { titulo: docFinal.titulo, año_edicion: docFinal.año_edicion };
                }
            } else if (docFinal.arxiv?.id && !docFinal.isbn) {
                // — Preprint de arXiv: su identidad es el identificador arXiv (lo comparten todas sus versiones; un
                //   fichero distinto, p. ej. otra versión, se inserta aparte por la guarda de nombre_archivo de abajo).
                filtro = { 'arxiv.id': docFinal.arxiv.id };
            } else if (docFinal.tipo_recurso === 'articulo' && docFinal.doi) {
                // — Artículo: su identidad es el DOI (como el ISBN del libro). Mismo DOI = mismo artículo.
                filtro = { doi: docFinal.doi };
            } else if (docFinal.isbn && !docFinal.obra) {
                // — Nivel C: libros con ISBN (NUNCA tomos de obra: jamás se fusionan por ISBN).
                //   Aquí solo se reconoce el RE-PROCESO del mismo fichero. Un fichero distinto del mismo ISBN
                //   (otro formato, otro escaneo) se inserta, y la ingesta lo une después como VERSIÓN de la ficha
                //   existente si es seguro (servicio-ingesta 5d → utils/fusionar-versiones.js; decisión del
                //   usuario 22-dic: una ficha por libro). Se deduplica contra el doc del MISMO formato:
                //     · mismo ISBN + mismo formato + mismo fichero  → ACTUALIZAR
                //     · mismo ISBN + mismo formato + OTRO fichero   → posible_duplicado (revisión)
                //     · mismo ISBN + formato NUEVO                  → documento DISTINTO (insertar)
                const candidatos = await coleccionBiblioteca.find({ isbn: docFinal.isbn }).toArray();
                if (candidatos.length) {
                    const miFormato = (docFinal.formatos || [])[0] || null;
                    const mismoFormato = miFormato
                        ? candidatos.find(c => (c.formatos || []).includes(miFormato))
                        : candidatos[0]; // sin formato conocido: compat con el comportamiento anterior
                    if (mismoFormato) {
                        const mismoArchivo = !mismoFormato.nombre_archivo
                            || mismoFormato.nombre_archivo === docFinal.nombre_archivo;
                        // POLÍTICA "nunca perder un documento": mismo ISBN+formato pero OTRO fichero (el
                        // hash idéntico ya se resolvió en el Nivel A) = OTRO documento → se INSERTA aparte
                        // (dedup posterior si procede). Antes iba a 'posible_duplicado' (riesgo de borrado).
                        if (mismoArchivo) filtro = { _id: mismoFormato._id };
                    }
                    // Ningún doc con este ISBN tiene este formato → otro formato del mismo libro: insertar.
                }
            }
            // (Se RETIRA el antiguo fallback `else if (issn) → {issn}`: fusionaba TODOS los números de
            //  una revista en un solo documento. Las revistas se deduplican ahora por (cabecera, clave).)
            // Sin filtro → siempre insertar
        }

        let existente = filtro ? await coleccionBiblioteca.findOne(filtro) : null;

        // POLÍTICA "nunca reemplazar un documento por otro": si el existente YA tiene un fichero con OTRO
        // nombre (y no es el mismo contenido — el hash idéntico ya se resolvió en el Nivel A), NO se
        // fusiona: el entrante es un documento DISTINTO y se inserta aparte (se deduplica luego si
        // procede). Solo se actualiza un existente SIN fichero (placeholder) o re-procesado con el MISMO
        // nombre. Así dos números/ediciones distintos jamás colapsan en uno (caso revista mismo año).
        if (existente && existente.nombre_archivo && docFinal.nombre_archivo
            && existente.nombre_archivo !== docFinal.nombre_archivo) {
            existente = null;
        }
        // …ni con el MISMO nombre y otro contenido (informe de BiblioLud K-1, 30-dic: «foto.jpg» o «libro.pdf» de
        // otro ejemplar/edición con el mismo ISBN actualizaba la ficha y su copia pisaba el fichero del primero).
        // Si ambos tienen hash y no coinciden, no es el mismo fichero: se inserta aparte.
        if (existente && existente.hash_contenido && docFinal.hash_contenido
            && existente.hash_contenido !== docFinal.hash_contenido) {
            existente = null;
        }

        // 4. Actualización inteligente o inserción.
        if (existente) {
            const cambios = calcularActualizacion(existente, docFinal);
            await nsfwAlEntrar(db, existente._id, cambios);   // entra en un conjunto marcado → marcado (AF-3)
            await coleccionBiblioteca.updateOne({ _id: existente._id }, { $set: cambios });
            const actualizado = await coleccionBiblioteca.findOne({ _id: existente._id });
            await registrarTomo(existente._id);
            return { ...actualizado, operacion: 'actualizacion' };
        }

        // Nunca persistir campos VACÍOS (null/''/[]): el $jsonSchema rechaza en null muchos opcionales (error
        // 121). El enriquecimiento ya los limpia; el alta rápida por ISBN no, así que se limpia aquí para TODOS
        // los caminos. Los campos requeridos nunca son vacíos, así que no se tocan.
        for (const k of Object.keys(docFinal)) if (vacio(docFinal[k])) delete docFinal[k];

        // _id PRESERVADO (reprocesado): reusar el _id original para NO cambiar la identidad del documento
        // (la etiqueta NFC lleva grabado ?doc=<_id>, la obra referencia el tomo por _id, hay deep-links…).
        // El doc viejo ya se borró en el reprocesado, así que no hay colisión.
        const idPreservado = docFinal._id_preservado;
        delete docFinal._id_preservado;
        if (idPreservado && ObjectId.isValid(idPreservado)) docFinal._id = new ObjectId(idPreservado);

        docFinal.fecha_ingreso = new Date();
        // Las notas de traza («Nuevo autor registrado…») se usan durante el catálogo pero no se guardan.
        if (Array.isArray(docFinal.alertas_agente)) {
            docFinal.alertas_agente = alertasDepuradas(docFinal.alertas_agente);
            if (!docFinal.alertas_agente.length) delete docFinal.alertas_agente;   // nunca persistir vacíos
        }
        const resultado = await coleccionBiblioteca.insertOne(docFinal);
        await registrarTomo(resultado.insertedId);
        return { ...docFinal, _id: resultado.insertedId, operacion: 'insercion' };

    } catch (error) {
        if (esErrorDeMongo(error)) throw new ErrorInfraestructura('Operación MongoDB fallida', error);
        if (error.code === 121) {
            console.error("\n❌ [MOTOR CATÁLOGO] RECHAZO POR ESQUEMA EN MONGODB:");
            console.error(JSON.stringify(error.errInfo?.details, null, 2));
            throw new Error("El documento no cumple con el $jsonSchema de 'biblioteca'.");
        }
        // Clave duplicada (E11000): un índice ÚNICO (p. ej. isbn_1 heredado) y ya hay un documento con
        // esa clave. POLÍTICA anti-pérdida (igual que en el dedup de arriba):
        //   · si el conflicto es con el MISMO fichero (re-proceso) → fusionar (actualizar).
        //   · si es con OTRO fichero (otro contenido — p. ej. un ISBN/ISSN COMPARTIDO por todos los
        //     números de una publicación seriada) → NO fusionar: se QUITA la(s) clave(s) en conflicto y
        //     se inserta como documento DISTINTO. Vale más un doc sin ese identificador que un número
        //     perdido. (Lo ideal es no tener ese índice único; ver scripts/setup-mongo.js.)
        if (error.code === 11000) {
            const clave = error.keyValue || {};
            const existente = Object.keys(clave).length ? await coleccionBiblioteca.findOne(clave) : null;
            const mismoFichero = existente && (!existente.nombre_archivo || !docFinal.nombre_archivo
                || existente.nombre_archivo === docFinal.nombre_archivo);
            if (existente && mismoFichero) {
                const cambios = calcularActualizacion(existente, docFinal);
                await nsfwAlEntrar(db, existente._id, cambios);   // AF-3
                await coleccionBiblioteca.updateOne({ _id: existente._id }, { $set: cambios });
                const actualizado = await coleccionBiblioteca.findOne({ _id: existente._id });
                await registrarTomo(existente._id);
                console.warn(`   ↔ Identificador ya catalogado (${JSON.stringify(clave)}): re-proceso del mismo fichero → fusionado con ${existente._id}.`);
                return { ...actualizado, operacion: 'actualizacion' };
            }
            if (existente) {
                for (const k of Object.keys(clave)) {
                    docFinal.alertas_agente.push(`${k}=${clave[k]} ya pertenece a otro documento (${existente._id}); este se cataloga SIN ${k} para no fusionarlo.`);
                    delete docFinal[k];
                }
                docFinal.revision_requerida = true;
                if (!docFinal.fecha_ingreso) docFinal.fecha_ingreso = new Date();
                try {
                    docFinal.alertas_agente = alertasDepuradas(docFinal.alertas_agente);
                    const reins = await coleccionBiblioteca.insertOne(docFinal);
                    await registrarTomo(reins.insertedId);
                    console.warn(`   ↔ ${JSON.stringify(clave)} en conflicto con OTRO fichero → insertado como documento DISTINTO sin ese identificador (${reins.insertedId}).`);
                    return { ...docFinal, _id: reins.insertedId, operacion: 'insercion' };
                } catch (e2) {
                    throw new Error(`Error en base de datos (reinserción sin clave en conflicto): ${e2.message}`);
                }
            }
        }
        throw new Error(`Error en base de datos: ${error.message}`);
    }
}

/**
 * Actualiza campos de un documento ya insertado (p. ej. ruta_base / imagenes / portada
 * tras copiar los archivos a la estructura CDU). Best-effort: los fallos de Mongo se elevan
 * como ErrorInfraestructura para que el llamante decida.
 */
export async function actualizarDocumento(_id, campos) {
    let db;
    try {
        db = await conectarDB();
        await db.collection('biblioteca').updateOne({ _id }, { $set: campos });
    } catch (e) {
        if (esErrorDeMongo(e)) throw new ErrorInfraestructura('Operación MongoDB fallida', e);
        throw e;
    }
}
