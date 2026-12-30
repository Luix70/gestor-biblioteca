/**
 * 'colecciones' = colección PADRE abstracta (sin fichero propio) que agrupa documentos de 'biblioteca':
 *   · tipo:'revista' → CABECERA de un periódico (pivote ISSN). Sus miembros son los NÚMEROS, en un
 *     inventario CRONOLÓGICO `numeros[]`; cada número se identifica por (coleccion, clave_numero).
 *   · tipo:'libro' (o ausente = legado) → SERIE/colección editorial de libros (p. ej. «Graduate Texts
 *     in Physics», con ISSN de serie); cada libro conserva su PROPIO ISBN.
 * El ISSN es la AUTORIDAD del grupo (análogo a obras.isbn_obra para una obra multivolumen).
 */
import { esTituloArtefacto } from './parsear-nombre.js';
import { validarISSN } from './identificadores.js';
import { primeraSerie } from './series-texto.js';
import { limpiarTextoHtml } from './entidades-html.js';

// ¿El nombre de una colección es un PLACEHOLDER/ARTEFACTO (no un nombre real)? Su propio ISSN, un ISSN
// suelto, un DOI o una cadena URL-codificada (restos de una 1ª ingesta fallida). Sirve para RENOMBRARLA
// cuando luego aparece el nombre real (p. ej. resuelto por ISSN vía Wikidata).
export const nombreEsPlaceholder = (nombre, issn) => {
    const s = String(nombre || '').trim();
    if (!s) return true;
    if (issn && s === String(issn)) return true;
    if (validarISSN(s)) return true;
    return esTituloArtefacto(s);
};

/**
 * ¿`a` es una VARIANTE cercana de `b` (errata u ofuscación), no otro nombre? Para renombrar una cabecera nacida del
 * nombre de una carpeta cuando la portada dice cómo se llama de verdad: «l'historie» o «l´hist0r1e» → «L'Histoire».
 * Se comparan solo las letras (sin acentos ni signos, con los dígitos-letra de las ofuscaciones deshechos: 0→o,
 * 1→i, 3→e, 4→a, 5→s, 7→t) y se admite una distancia de edición pequeña: 2, o el 20 % en nombres largos. Así
 * «National Geographic» NO es variante de «National Geographic Historia» (es otra publicación).
 */
export function esVarianteDeNombre(a, b) {
    const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };
    const norm = (s) => String(s || '').normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '').toLowerCase()
        .replace(/[013457]/g, (d) => LEET[d]).replace(/[^a-z]/g, '');
    // Solo cambian mayúsculas, espacios o signos («Historia de Iberia Vieja» / «HISTORIA DE IBERIA VIEJA», «New Scientist»
    // / «NewScientist»): eso no es corregir una errata, y el nombre del catálogo se queda. (Sin deshacer los dígitos: «All
    // Ab0ut Hist0ry» SÍ es una ofuscación que corregir.)
    const tal = (s) => String(s || '').normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (tal(a) === tal(b)) return false;
    const x = norm(a), y = norm(b);
    if (x.length < 4 || y.length < 4) return false;
    if (x === y) return true;
    const tope = Math.max(2, Math.floor(Math.max(x.length, y.length) * 0.2));
    if (Math.abs(x.length - y.length) > tope) return false;
    // Levenshtein clásico (nombres cortos: coste despreciable).
    let fila = Array.from({ length: y.length + 1 }, (_, j) => j);
    for (let i = 1; i <= x.length; i++) {
        const nueva = [i];
        for (let j = 1; j <= y.length; j++) {
            nueva[j] = Math.min(fila[j] + 1, nueva[j - 1] + 1, fila[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
        }
        fila = nueva;
    }
    return fila[y.length] <= tope;
}

// Normaliza un texto para comparar títulos (minúsculas, sin acentos ni puntuación, espacios colapsados).
const _normTit = (s) => String(s || '').toLowerCase().normalize('NFD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), '')
    .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * ¿El nombre de la colección es en realidad el TÍTULO de uno de sus miembros? Entonces NO es un nombre de
 * serie, sino un título de LIBRO usado por error como nombre de la colección (p. ej. la primera monografía
 * de una serie Springer se llevó su propio título a la cabecera). Señal de que hay que corregirlo desde la
 * autoridad (el ISSN de serie). Compara normalizado, con «contiene» (el nombre suele traer subtítulo/edición).
 */
export async function nombreEsTituloDeMiembro(db, coleccionId, nombre) {
    const nn = _normTit(nombre);
    if (nn.length < 6) return false;
    const miembros = await db.collection('biblioteca').find({ coleccion: coleccionId }).project({ titulo: 1 }).limit(60).toArray();
    return miembros.some((m) => {
        const t = _normTit(m.titulo);
        return t.length >= 6 && (nn === t || nn.includes(t) || t.includes(nn));
    });
}

/**
 * Resuelve una cabecera/serie a un documento de 'colecciones' (check-then-create), keyed por ISSN
 * (autoridad) y, en su defecto, por nombre. Completa huecos (issn, tipo, editorial, cdu, descripcion)
 * de una ya existente. Devuelve { _id, cdu, creada }. Análogo a resolverObra() para obras multivolumen.
 *
 * `nombreVerificado`: el nombre se LEYÓ en la portada (visión al inspeccionar la carpeta). Si la cabecera ya
 * existente (hallada por ISSN) se llama casi igual —una errata o una ofuscación del nombre de carpeta del que
 * nació: «l'historie», «l´hist0r1e» → «L'Histoire»—, se RENOMBRA. Solo una variante cercana: un nombre distinto de
 * verdad puede ser una decisión del usuario, y ese no se toca. Devuelve entonces `renombrada` con el nombre viejo.
 *
 * @param {import('mongodb').Db} db
 * @param {{nombre?:string|null, issn?:string|null, tipo?:'revista'|'libro'|null,
 *          editorialId?:import('mongodb').ObjectId|null, cdu?:string|null, descripcion?:string|null,
 *          naturaleza?:string|null, nombreVerificado?:boolean}} datos
 */
// Índices de `nombres_alt` / `issns_alt` (los consulta resolverCabecera en cada ingesta que no casa por nombre/ISSN):
// se aseguran una vez por proceso, para no depender de que se haya vuelto a correr scripts/setup-mongo.js.
let indicesAltListos = null;
function asegurarIndicesAlt(col) {
    if (!indicesAltListos) {
        indicesAltListos = Promise.resolve().then(() => Promise.all([
            col.createIndex({ nombres_alt: 1 }, { sparse: true, name: 'idx_nombres_alt', collation: { locale: 'es', strength: 1 } }),
            col.createIndex({ issns_alt: 1 }, { sparse: true, name: 'idx_issns_alt' }),
        ])).catch(() => { /* sin índice la consulta funciona igual, solo más lenta */ });
    }
    return indicesAltListos;
}

export async function resolverCabecera(db, { nombre, issn = null, tipo = null, editorialId = null, cdu = null, descripcion = null, naturaleza = null,
    nombreVerificado = false }) {
    const col = db.collection('colecciones');
    // nombre es obligatorio y único; si solo tenemos ISSN, usamos el ISSN como nombre provisional
    // (el Conformador/autoridad lo renombra luego con el título real de la cabecera/serie). Se limpian las
    // colas de basura (« ; v», «, ISSN …») para no crear/guardar nombres feos; si el nombre ERA un ISSN
    // suelto, limpiarNombreColeccion lo deja intacto (no lleva esas colas).
    const bruto = (nombre && String(nombre).trim()) || issn || null;
    const n = bruto ? limpiarNombreColeccion(bruto) : null;

    const claveCan = claveCanonica(n);

    await asegurarIndicesAlt(col);
    let existente = issn ? await col.findOne({ issn }) : null;
    // El ISSN o el nombre de una colección que se FUSIONÓ en otra (gestion-grupos·fusionarColecciones los deja en
    // `issns_alt` / `nombres_alt` del destino): el número que llega con ellos va al destino, no recrea la absorbida.
    if (!existente && issn) existente = await col.findOne({ issns_alt: issn });
    // Nombre case- Y acento-insensitive (collation strength:1): reutiliza la colección existente y
    // evita crear duplicados por mayúsculas/minúsculas o acentos («Filosofia»/«Filosofía»,
    // «direction Italie»/«Direction Italie»). El índice único de nombre es sensible (no basta solo).
    if (!existente && n) existente = await col.findOne({ nombre: n }, { collation: { locale: 'es', strength: 1 } });
    if (!existente && n) existente = await col.findOne({ nombres_alt: n }, { collation: { locale: 'es', strength: 1 } });
    // VARIANTE DE GRAFÍA (mismo grupo, distinto orden/puntuación/conectores): solo como último recurso,
    // solo si el entrante NO trae ISSN (un ISSN es autoridad: no se funde por parecido de nombre) y solo
    // contra colecciones que YA tengan la clave canónica guardada (el script de consolidación la rellena
    // en las existentes). Así una serie nueva se asigna a la que ya existe ligeramente distinta.
    if (!existente && !issn && claveCan) existente = await col.findOne({ clave_canonica: claveCan });

    if (existente) {
        const set = {};
        if (issn && !existente.issn) set.issn = issn;
        if (tipo && !existente.tipo) set.tipo = tipo;
        if (editorialId && !existente.editorial) set.editorial = editorialId;
        if (cdu && !existente.cdu) set.cdu = cdu;
        if (descripcion && !existente.descripcion) set.descripcion = descripcion;
        if (naturaleza && !existente.naturaleza) set.naturaleza = naturaleza;
        // Rellena la clave canónica si la existente aún no la tenía (para futuros emparejamientos).
        if (claveCan && !existente.clave_canonica) set.clave_canonica = claveCan;
        // SANEO: la existente se reencontró por ISSN pero tiene un nombre-PLACEHOLDER/ARTEFACTO (un DOI, su
        // ISSN…, resto de una ingesta fallida) y ahora traemos un nombre REAL → RENÓMBRALA (si no choca con
        // otra). Y si era una 'revista' de relleno SIN números y ahora es una serie de libros, corrige el tipo.
        let renombrada = null;
        if (n && existente.nombre !== n
            && (nombreEsPlaceholder(existente.nombre, existente.issn) || await nombreEsTituloDeMiembro(db, existente._id, existente.nombre)
                || (nombreVerificado && esVarianteDeNombre(existente.nombre, n)))) {
            const choca = await col.findOne({ nombre: n, _id: { $ne: existente._id } }, { collation: { locale: 'es', strength: 1 } });
            if (!choca) {
                set.nombre = n;
                renombrada = existente.nombre;
                if (claveCan) set.clave_canonica = claveCan;
                if (tipo === 'libro' && existente.tipo === 'revista' && !(existente.numeros && existente.numeros.length)) set.tipo = 'libro';
            }
        }
        if (Object.keys(set).length) {
            set.fecha_actualizacion = new Date();
            await col.updateOne({ _id: existente._id }, { $set: set });
        }
        // Renombrada: el nombre va DENORMALIZADO en cada miembro (catálogo, búsqueda, MARC 490): se refresca y se
        // reindexa, como hace la campaña que resuelve nombres de serie por ISSN. Best-effort: el catálogo ya está bien.
        if (renombrada) {
            try {
                const bib = db.collection('biblioteca');
                const miembros = await bib.find({ coleccion: existente._id, coleccion_nombre: { $ne: n } }, { projection: { _id: 1 } }).toArray();
                if (miembros.length) {
                    await bib.updateMany({ _id: { $in: miembros.map((m) => m._id) } }, { $set: { coleccion_nombre: n, fecha_actualizacion: new Date() } });
                    const { indexarDoc } = await import('./indice-busqueda.js');
                    for (const m of miembros) await indexarDoc(db, m._id).catch(() => {});
                }
            } catch (e) { console.warn(`[Colecciones] renombrada «${renombrada}» → «${n}», pero sin refrescar sus miembros: ${e.message}`); }
        }
        return { _id: existente._id, cdu: existente.cdu || cdu || null, editorial: existente.editorial || editorialId || null, creada: false, ...(renombrada ? { renombrada } : {}) };
    }

    const nueva = { nombre: n, fecha_creacion: new Date() };
    if (issn)        nueva.issn = issn;
    if (tipo)        nueva.tipo = tipo;
    if (editorialId) nueva.editorial = editorialId;
    if (cdu)         nueva.cdu = cdu;
    if (descripcion) nueva.descripcion = descripcion;
    if (naturaleza)  nueva.naturaleza = naturaleza;
    if (claveCan)    nueva.clave_canonica = claveCan;
    try {
        const r = await col.insertOne(nueva);
        return { _id: r.insertedId, cdu: cdu || null, editorial: editorialId || null, creada: true };
    } catch {
        // Carrera con el índice único (issn o nombre): devolver el existente.
        const ya = issn ? await col.findOne({ issn })
            : (n ? await col.findOne({ nombre: n }, { collation: { locale: 'es', strength: 1 } }) : null);
        return ya ? { _id: ya._id, cdu: ya.cdu || cdu || null, creada: false } : { _id: null, cdu: null, creada: false };
    }
}

// Alias de colecciones: unifica variantes de grafía del MISMO nombre de serie que las fuentes (BNE/OL)
// escriben de formas distintas. Clave = nombre YA LIMPIO en minúsculas; valor = nombre canónico. Amplía la
// tabla cuando detectes otra serie que se duplica por cómo la escribe la fuente (p. ej. cifra ↔ palabra).
const ALIAS_COLECCION = new Map([
    ['alianza cien', 'Alianza Cien'],
    ['alianza 100', 'Alianza Cien'],
    // «Post•45» (Stanford UP): OpenLibrary la escribe «Post 45», y el 45 se tomaba por el número del libro (2-oct).
    ['post 45', 'Post45'],
    ['post*45', 'Post45'],
    ['post•45', 'Post45'],
    ['post45', 'Post45'],
]);

/** El nombre canónico de una colección si tiene alias («Post 45» → «Post45»); si no, el mismo. */
export function aliasColeccion(nombre) {
    const limpio = String(nombre || '').trim();
    return ALIAS_COLECCION.get(limpio.toLowerCase()) || limpio;
}

// Marcas diacríticas combinantes (para quitar acentos), vía new RegExp desde ASCII (regla del proyecto).
const RE_DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');
// Conectores que NO distinguen una serie de otra: se ignoran al comparar («Cátedra, Letras Universales» ≡
// «Letras Universales de Cátedra»). ES + EN habituales.
const CONECTORES = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'y', 'e', 'o', 'u', 'en', 'a', 'al', 'the', 'of', 'and', 'or']);

// Colas de BASURA que las fuentes dejan en el nombre de serie al incrustar el volumen/ISSN («… ; v. 46»,
// «…, ISSN 0261-9814», «… ;»). Se construyen con new RegExp (regla del proyecto para clases de caracteres).
// Cola «ISSN …» con dígitos O YA sin ellos (separarNumeroColeccion puede haber quitado el número antes,
// dejando un «, ISSN» colgante): se limpia igualmente.
const RE_COLA_ISSN = new RegExp('[\\s,;:.·\\-–—]*issn\\b[\\s0-9xX-]*$', 'i');
const RE_COLA_VOL = new RegExp('[\\s,;:.·\\-–—]+(?:v|vol|volumen|tomo)\\.?\\s*$', 'i'); // marca de volumen SUELTA (sin número)
const RE_COLA_SEP = new RegExp('[\\s,;:.·\\-–—]+$');                                   // separador(es) colgante(s)

/**
 * Limpia las COLAS de basura del final del nombre de una colección (separadores sueltos, marca de volumen
 * sin número «; v», colas de «ISSN ####-####»). No toca el contenido real (solo el final) y NUNCA devuelve
 * vacío. Ej.: «Series on knots and everything ; v» → «Series on knots and everything»; «Arthurian studies,
 * ISSN 0261-9814» → «Arthurian studies».
 */
export function limpiarNombreColeccion(nombre) {
    // Varias series juntas con « /**/ » (volcado de la BNE: «Punto de lectura /**/  Biblioteca de bolsillo»): la
    // colección es la PRIMERA; el separador nunca forma parte de un nombre (25 colecciones así, 30-sep).
    const original = limpiarTextoHtml(primeraSerie(nombre) || String(nombre || '').trim());   // «Science &amp; Technology»
    let s = original, prev;
    do {
        prev = s;
        s = s.replace(RE_COLA_ISSN, '').replace(RE_COLA_VOL, '').replace(RE_COLA_SEP, '').trim();
    } while (s !== prev && s);
    return s || original;
}

/**
 * CLAVE CANÓNICA de un nombre de colección para detectar VARIANTES de grafía del mismo grupo
 * («Cátedra, Letras Universales» · «Cátedra Letras Universales» · «Cátedra-Letras Universales» ·
 * «Letras Universales Cátedra» → todas «catedra letras universales»): minúsculas, sin acentos ni
 * puntuación, sin conectores, y con los tokens significativos ORDENADOS (independiente del orden).
 * Devuelve null con menos de 2 tokens significativos (1 palabra colisiona demasiado → solo match exacto).
 */
export function claveCanonica(nombre) {
    const base = String(nombre || '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '')
        .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const tokens = base.split(' ').filter((t) => t.length >= 2 && !CONECTORES.has(t));
    if (tokens.length < 2) return null;
    return [...new Set(tokens)].sort().join(' ');
}

// Número de volumen al final del nombre de una serie, con separadores y/o una ETIQUETA reconocida delante
// (nº, n., no., núm., num., vol., volumen, tomo). La etiqueta NO puede ser una «n» suelta (si no, se comería
// la «n» final de palabras como «Cien»). Construida con new RegExp (regla del proyecto para char-classes).
const RE_NUM_COLECCION = new RegExp(
    "^(.*?)[\\s,;:.·\\-–—]*(?:(?:nº|n\\.|no\\.|núm\\.?|num\\.?|vol\\.?|volumen|tomo)\\s*)?\\(?\\s*(\\d{1,4})\\)?\\s*$",
    'i',
);

/**
 * Separa el NÚMERO de volumen final del nombre de una colección de LIBROS y aplica el alias canónico:
 *   «Alianza Cien 15» · «Alianza Cien, 15» · «Alianza Cien nº 15» · «Alianza Cien (15)» → { nombre:'Alianza Cien', numero:'15' }
 *   «Alianza 100 10» → { nombre:'Alianza Cien', numero:'10' }   (alias unifica la grafía tras separar el nº)
 *   «Alianza 100» → { nombre:'Alianza Cien', numero:null }       (alias sobre el nombre completo: «100» no es volumen)
 * Sin número final: { nombre:<limpio>, numero:null }. Nunca deja el nombre vacío. Idempotente.
 */
export function separarNumeroColeccion(raw) {
    const base = String(raw || '').trim();
    if (!base) return { nombre: '', numero: null };
    // 1) Alias sobre el nombre COMPLETO: capta variantes SIN número (p. ej. «Alianza 100», donde «100» es
    //    parte del nombre, no un volumen). Si casa, no se separa nada.
    const aliasCompleto = ALIAS_COLECCION.get(base.toLowerCase());
    if (aliasCompleto) return { nombre: aliasCompleto, numero: null };
    // 2) Separar el número final (solo si delante queda un nombre con letras) y aplicar alias al resultado.
    let nombre = base, numero = null;
    const m = base.match(RE_NUM_COLECCION);
    if (m && /[a-zà-ÿ]/i.test(m[1])) {
        nombre = m[1].replace(/[\s,;:.·\-–—]+$/, '').trim();
        numero = m[2];
    }
    const alias = ALIAS_COLECCION.get(nombre.toLowerCase());
    if (alias) nombre = alias;
    return { nombre, numero };
}

/**
 * Resuelve el nombre de una colección/serie editorial de LIBROS (patrón check-then-create, como
 * autores/editoriales). Atajo sobre resolverCabecera con tipo:'libro'. LIMPIA el nombre (separa el número
 * de volumen final y aplica el alias canónico) para no crear una colección por cada tomo. Enlaza la
 * editorial si se conoce. Devuelve { _id, creada } (compatibilidad con los llamantes previos).
 *
 * @param {import('mongodb').Db} db
 * @param {string} nombre
 * @param {import('mongodb').ObjectId|null} editorialId
 */
export async function resolverColeccion(db, nombre, editorialId = null) {
    const { nombre: limpio } = separarNumeroColeccion(nombre);
    const { _id, creada } = await resolverCabecera(db, { nombre: limpio || nombre, tipo: 'libro', editorialId });
    return { _id, creada };
}

/**
 * Registra (o actualiza) en la CABECERA (colección tipo:'revista') el número `docId`, manteniendo
 * `numeros` como una lista CRONOLÓGICA [{clave, año, mes, numero_issue, _id}] — adecuada para una
 * publicación periódica (no el array contiguo 1..N de las obras multivolumen). Un número sin clave
 * (sin fecha/nº) va a `numeros_sin_fecha` y marca la cabecera para revisión. Idempotente y
 * best-effort (nunca rompe la ingesta del número).
 */
export async function registrarNumeroEnColeccion(db, coleccionId, num, docId) {
    if (!coleccionId || !docId) return;
    try {
        const col = db.collection('colecciones');
        const cab = await col.findOne({ _id: coleccionId });
        if (!cab) return;

        const clave = num?.clave || null;
        // Quita cualquier entrada previa de ESTE doc (por _id) y, si trae clave, la de su misma clave.
        const numeros = (cab.numeros || [])
            .filter(x => x && String(x._id) !== String(docId) && (!clave || x.clave !== clave));
        let sinFecha = (cab.numeros_sin_fecha || []).filter(id => String(id) !== String(docId));

        if (clave) {
            numeros.push({ clave, 'año': num.año ?? null, mes: num.mes ?? null, numero_issue: num.numero_issue ?? null, _id: docId });
            numeros.sort((a, b) => String(a.clave).localeCompare(String(b.clave), undefined, { numeric: true }));
        } else {
            sinFecha = [...sinFecha, docId];
        }

        await col.updateOne({ _id: coleccionId }, { $set: {
            numeros,
            numeros_presentes: numeros.length,
            numeros_sin_fecha: sinFecha,
            revision_requerida: sinFecha.length > 0,
            fecha_actualizacion: new Date(),
        } });
    } catch { /* el inventario de la cabecera no debe romper la ingesta del número */ }
}
