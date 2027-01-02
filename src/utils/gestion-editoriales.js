/**
 * Gestión de la colección `editoriales` para la página «Editoriales» del panel (buscar · ficha · editar ·
 * logo · fusionar · borrar). GEMELA de `gestion-autores.js`, pero la editorial es un ObjectId ÚNICO por
 * documento (`biblioteca.editorial`), no un array. Sin pérdida: FUSIONAR mueve las referencias
 * `biblioteca.editorial` a la editorial destino, conserva los nombres absorbidos en `nombres_alternativos`
 * y borra las editoriales ya vacías. BORRAR solo elimina una editorial SIN libros.
 *
 * La colección `editoriales` NO tiene validador $jsonSchema (por eso estos campos son aditivos y no hace
 * falta tocar setup-mongo). Campos usados aquí →
 *   { nombre, nombres_alternativos?: string[],
 *     logo?: string (ruta /recursos/…), logos?: string[],      ← subido o elegido de un libro suyo
 *     descripcion?: string,                                     ← historia / notas
 *     fecha_fundacion?: number, fecha_disolucion?: number,      ← años (vacío = sin dato / sigue activa)
 *     ciudad?: string, pais?: string }                          ← sede
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { ObjectId } from 'mongodb';
import { DIR_CDU } from '../mantenimiento/util-mantenimiento.js';
import { decodificarImagen } from './imagen-base64.js';
import { recuentosListos, recontarSinFallar, asegurarIndicesRecuentos, COLACION_LISTAS } from './recuentos-entidades.js';
import { actualizarClaves } from './resolver-editorial.js';
import { conCondiciones } from './filtro-nsfw.js';
import { sinLibrosVisibles } from './recuentos-ocultos.js';
import { reindexarDocs } from './indice-busqueda.js';
import { archivarEntidad } from './retirar-grupo.js';

const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);

// Escapa una cadena para incrustarla literal en una RegExp (búsqueda por nombre, tolerante a mayúsculas).
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Ficha: todos los datos. Listado: solo lo que pinta la tarjeta (la `descripcion` puede ser larga).
const PROY_EDITORIAL = {
    nombre: 1, nombres_alternativos: 1, logo: 1, logos: 1,
    descripcion: 1, fecha_fundacion: 1, fecha_disolucion: 1, ciudad: 1, pais: 1,
};
const PROY_EDITORIAL_LISTA = {
    nombre: 1, nombres_alternativos: 1, logo: 1,
    fecha_fundacion: 1, fecha_disolucion: 1, ciudad: 1, pais: 1,
};

// Año (fundación / disolución): entero 1000-2100, o null (vacío = «sin dato» / «sigue activa»). Mismo criterio
// que `fecha_inicio`/`fecha_fin` de colecciones y obras (utils/editar-grupos.js · anioValido).
function anioValido(v) {
    if (v === '' || v == null) return null;
    const n = parseInt(v, 10);
    return (n >= 1000 && n <= 2100) ? n : NaN;
}

// Recuento id→nº de libros por editorial (campo único `biblioteca.editorial`).
async function recuentoPorEditorial(db) {
    const pipeline = [{ $match: { editorial: { $ne: null } } }, { $group: { _id: '$editorial', n: { $sum: 1 } } }];
    const conteo = new Map();
    for (const f of await db.collection('biblioteca').aggregate(pipeline).toArray()) conteo.set(String(f._id), f.n);
    return conteo;
}

/**
 * Lista/busca editoriales con el nº de libros de cada una, PAGINADO (paridad con `listarAutores`). Params:
 *   · q      — texto (nombre o grafía alternativa, tolerante a mayúsculas).
 *   · orden  — 'libros' (por nº, desc; por defecto) | 'nombre' (alfabético).
 *   · limite — editoriales por página (por defecto 60, como Autores).
 *   · pagina — página 1..N.
 * SIN búsqueda muestra las editoriales QUE TIENEN LIBROS (las del volcado sin libros son ruido; aparecen al
 * buscarlas por nombre). Devuelve { editoriales, total, pagina, porPagina, capado } (misma forma que Autores):
 * se escanea hasta MAX_ESCANEO, se puntúa/ordena TODO el conjunto y se pagina en memoria devolviendo el total.
 */
// `ocultos` (utils/recuentos-ocultos.js · editoriales): para un invitado, los libros de cada editorial que no puede ver;
// se descuentan y no sale la que se queda sin ninguno (29-dic). null/vacío = el admin.
export async function listarEditoriales(db, { q = '', limite = 60, orden = 'libros', pagina = 1, ocultos = null } = {}) {
    const porPagina = Math.min(200, Math.max(1, Number(limite) || 60));
    const pag = Math.max(1, Number(pagina) || 1);
    const MAX_ESCANEO = 5000; // tope de editoriales a puntuar (para el recuento y la paginación)
    const consulta = String(q || '').trim();
    const rx = consulta ? new RegExp(escapeRegex(consulta), 'i') : null;
    const vacio = { editoriales: [], total: 0, pagina: pag, porPagina, capado: false };

    // CAMINO RÁPIDO (28-dic): recuento GUARDADO en cada editorial (utils/recuentos-entidades.js) → find indexado +
    // paginación sobre TODAS (antes se puntuaban como mucho 5.000). Misma forma de respuesta.
    if (await recuentosListos(db)) {
        await asegurarIndicesRecuentos(db);
        const filtro = {};
        if (!consulta) filtro.n_libros = { $gt: 0 };           // sin búsqueda: solo las que tienen libros
        if (rx) filtro.$or = [{ nombre: rx }, { nombres_alternativos: rx }];
        const col = db.collection('editoriales');
        if (ocultos?.size) {
            const conOcultos = await col.find({ _id: { $in: [...ocultos.keys()].filter(ObjectId.isValid).map((id) => new ObjectId(id)) } }, { projection: { n_libros: 1 } }).toArray();
            const fuera = sinLibrosVisibles(conOcultos, ocultos);
            if (fuera.length) filtro._id = { $nin: fuera };
        }
        const total = await col.countDocuments(filtro, { collation: COLACION_LISTAS });
        const docs = await col.find(filtro, { projection: { ...PROY_EDITORIAL_LISTA, n_libros: 1 }, collation: COLACION_LISTAS })
            .sort(orden === 'nombre' ? { nombre: 1 } : { n_libros: -1, nombre: 1 })
            .skip((pag - 1) * porPagina).limit(porPagina).toArray();
        return {
            editoriales: docs.map((e) => ({ ...e, _id: String(e._id), n_libros: Math.max(0, (e.n_libros || 0) - (ocultos?.get(String(e._id)) || 0)) })),
            total, pagina: pag, porPagina, capado: false,
        };
    }

    const conteo = await recuentoPorEditorial(db);

    // Sin q → solo las que tienen libros. Con q → búsqueda por nombre en TODA la colección (aunque tengan 0).
    const filtro = {};
    if (!consulta) {
        const ids = [...conteo.keys()].map(oid).filter(Boolean);
        if (!ids.length) return vacio;
        filtro._id = { $in: ids };
    }
    if (rx) filtro.$or = [{ nombre: rx }, { nombres_alternativos: rx }];

    const docs = await db.collection('editoriales').find(filtro, { projection: PROY_EDITORIAL_LISTA }).limit(MAX_ESCANEO).toArray();

    const editoriales = docs.map((e) => ({ ...e, _id: String(e._id), n_libros: conteo.get(String(e._id)) || 0 }));
    if (orden === 'nombre') {
        editoriales.sort((x, y) => String(x.nombre || '').localeCompare(String(y.nombre || '')));
    } else {
        editoriales.sort((x, y) => y.n_libros - x.n_libros || String(x.nombre || '').localeCompare(String(y.nombre || '')));
    }
    const total = editoriales.length;
    const inicio = (pag - 1) * porPagina;
    return {
        editoriales: editoriales.slice(inicio, inicio + porPagina),
        total, pagina: pag, porPagina,
        capado: docs.length >= MAX_ESCANEO, // el recuento puede quedarse corto (se escaneó el tope)
    };
}

/**
 * Ficha de una editorial: sus datos + los libros que publica (docs cuyo `editorial` == su `_id`).
 * Devuelve null si no existe. `condiciones`: las NSFW de la sesión (utils/filtro-nsfw.js; null = todos).
 */
export async function fichaEditorial(db, id, { condiciones = null } = {}) {
    const _id = oid(id);
    if (!_id) return null;
    const editorial = await db.collection('editoriales').findOne({ _id }, { projection: PROY_EDITORIAL });
    if (!editorial) return null;

    const PROY = { titulo: 1, portada: 1, 'año_edicion': 1, cdu: 1, tipo_recurso: 1, naturaleza: 1, nsfw: 1, formatos: 1, 'nfc.fecha_vinculacion': 1, valoracion: 1 };
    const docs = await db.collection('biblioteca')
        .find(conCondiciones({ editorial: _id }, condiciones), { projection: PROY }).sort({ 'año_edicion': 1, titulo: 1 }).toArray();

    const libros = docs.map((l) => ({
        _id: String(l._id), titulo: l.titulo, portada: l.portada, 'año_edicion': l['año_edicion'],
        cdu: l.cdu, tipo_recurso: l.tipo_recurso, nsfw: l.nsfw,
        valoracion: l.valoracion || 0,   // las estrellas (encargo 30, AE-10)
        formatos: l.formatos || [], papel: (l.formatos || []).includes('papel'),
        comic: ['comic', 'novela-grafica', 'tebeo', 'historieta', 'manga'].includes(String(l.naturaleza || '').toLowerCase()),
        nfc: !!(l.nfc && l.nfc.fecha_vinculacion),
    }));

    // Las colecciones y obras que la nombran (Q-14): al fundirla o eliminarla también cambian, y no había forma de
    // verlas. A un invitado no se le enseñan las marcadas NSFW (con `condiciones` = sesión filtrada).
    const sinNsfw = condiciones ? { nsfw: { $ne: true } } : {};
    const colecciones = (await db.collection('colecciones')
        .find({ editorial: _id, ...sinNsfw }, { projection: { nombre: 1, tipo: 1 } }).sort({ nombre: 1 }).limit(500).toArray())
        .map((c) => ({ _id: String(c._id), nombre: c.nombre, tipo: c.tipo === 'revista' ? 'revista' : 'libro' }));
    const obras = (await db.collection('obras')
        .find({ editorial: _id, ...sinNsfw }, { projection: { titulo: 1 } }).sort({ titulo: 1 }).limit(500).toArray())
        .map((o) => ({ _id: String(o._id), titulo: o.titulo }));

    return { editorial: { ...editorial, _id: String(editorial._id) }, libros, colecciones, obras };
}

/**
 * Edita una editorial: nombre (no se borra si viene vacío) + `nombres_alternativos` (array ya troceado en el
 * cliente; se limpia, deduplica y nunca incluye el propio nombre principal).
 */
export async function editarEditorial(db, id, cambios = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const editorial = await db.collection('editoriales').findOne({ _id });
    if (!editorial) return { ok: false, motivo: 'editorial no encontrada' };

    const set = { fecha_actualizacion: new Date() };
    const unset = {};

    const avisos = [];
    if ('nombre' in cambios) {
        const n = String(cambios.nombre || '').trim();
        // El nombre principal no se borra — y se DICE (Q-18: contestaba que sí sin más).
        if (!n) avisos.push('El nombre no puede quedar vacío: se conserva el que tenía.');
        else {
            set.nombre = n;
            if (n !== editorial.nombre) {
                const otra = await db.collection('editoriales').findOne({ nombre: n, _id: { $ne: _id } }, { projection: { _id: 1 }, collation: { locale: 'es', strength: 1 } });
                if (otra) avisos.push(`Ya hay otra editorial llamada «${n}» (${otra._id}): quedan dos con el mismo nombre. Si son la misma, fusiónalas.`);
            }
        }
    }
    if ('nombres_alternativos' in cambios) {
        const nombrePrincipal = (set.nombre || editorial.nombre || '').trim();
        const alt = [...new Set(
            (Array.isArray(cambios.nombres_alternativos) ? cambios.nombres_alternativos : [])
                .map((s) => String(s || '').trim())
                .filter((s) => s && s !== nombrePrincipal),
        )];
        if (alt.length) set.nombres_alternativos = alt; else unset.nombres_alternativos = '';
    }

    // Campos de TEXTO libres (vacío = se borra el campo).
    for (const k of ['descripcion', 'ciudad', 'pais']) {
        if (!(k in cambios)) continue;
        const v = String(cambios[k] ?? '').trim();
        if (v) set[k] = v; else unset[k] = '';
    }
    // AÑOS de fundación / disolución. Vacío = sin dato (disolución vacía ⇒ sigue activa).
    for (const k of ['fecha_fundacion', 'fecha_disolucion']) {
        if (!(k in cambios)) continue;
        const a = anioValido(cambios[k]);
        if (a === null) unset[k] = '';
        else if (Number.isNaN(a)) avisos.push(`${k === 'fecha_fundacion' ? 'Año de fundación' : 'Año de disolución'} inválido (ignorado)`);
        else set[k] = a;
    }
    // Coherencia: una editorial no se disuelve antes de fundarse (se avisa, no se corrige).
    const fu = set.fecha_fundacion ?? editorial.fecha_fundacion;
    const di = set.fecha_disolucion ?? editorial.fecha_disolucion;
    if (fu && di && di < fu) avisos.push(`La disolución (${di}) es anterior a la fundación (${fu}).`);

    const upd = { $set: set };
    if (Object.keys(unset).length) upd.$unset = unset;
    await db.collection('editoriales').updateOne({ _id }, upd);
    if ('nombre' in cambios || 'nombres_alternativos' in cambios) await actualizarClaves(db, _id);
    // Nombre cambiado: el índice de búsqueda guarda el NOMBRE en cada libro (Q-10).
    if (set.nombre && set.nombre !== editorial.nombre) {
        const suyos = await db.collection('biblioteca').find({ editorial: _id }, { projection: { _id: 1 } }).toArray();
        await reindexarDocs(db, suyos.map((d) => d._id));
    }
    return { ok: true, avisos };
}

/**
 * Guarda el LOGO (base64) de una editorial bajo `CDU/_editoriales/<id>/` (servido por /recursos), lo marca
 * como logo principal y lo acumula en `logos[]` (así se puede volver a uno anterior). Gemelo de
 * `guardarFotoAutor`. Nunca borra el anterior: solo cambia cuál es el principal.
 */
export async function guardarLogoEditorial(db, id, base64) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const editorial = await db.collection('editoriales').findOne({ _id });
    if (!editorial) return { ok: false, motivo: 'editorial no encontrada' };
    const d = decodificarImagen(base64);
    if (!d) return { ok: false, motivo: 'imagen inválida (jpg/png/webp, máx. 12 MB)' };

    const carpeta = path.join(DIR_CDU, '_editoriales', String(_id));
    await fs.mkdir(carpeta, { recursive: true });
    const nombre = `logo-${Date.now()}.${d.ext}`;
    await fs.writeFile(path.join(carpeta, nombre), d.buf);
    const web = `/recursos/_editoriales/${_id}/${nombre}`;

    const logos = [...new Set([...(editorial.logos || []), web])];
    await db.collection('editoriales').updateOne({ _id }, { $set: { logo: web, logos, fecha_actualizacion: new Date() } });
    return { ok: true, logo: web, logos };
}

/**
 * Imágenes disponibles en los LIBROS de esta editorial (portada + carrusel), para elegir una como logo y
 * recortarla luego en el editor de imágenes. Gemelo de `imagenesDeObras` (autores).
 */
//  · `condiciones`: las NSFW de la sesión (utils/filtro-nsfw.js; null = se ve todo).
export async function imagenesDeLibros(db, id, { condiciones = null } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const docs = await db.collection('biblioteca')
        .find(conCondiciones({ editorial: _id }, condiciones), { projection: { titulo: 1, portada: 1, imagenes: 1 } })
        .limit(200)
        .toArray();
    const obras = [];
    for (const d of docs) {
        const imgs = [];
        if (d.portada) imgs.push(d.portada);
        for (const im of (d.imagenes || [])) if (im?.ruta && !imgs.includes(im.ruta)) imgs.push(im.ruta);
        if (imgs.length) obras.push({ doc_id: String(d._id), titulo: d.titulo || '', imagenes: imgs });
    }
    return { ok: true, obras };
}

// OTRAS COLECCIONES QUE APUNTAN A UNA EDITORIAL, además de los libros: las colecciones/cabeceras y las obras
// multivolumen llevan su `editorial`. Antes solo se miraban los libros: fundir, explotar o borrar dejaba esas
// referencias colgando (5-oct: 639 colecciones y 191 obras apuntaban a una editorial que ya no existía, entre ellas
// la cabecera de «Don Miki»). Toda operación que borra una editorial pasa por aquí.
const REFERENCIAS_EDITORIAL = ['colecciones', 'obras'];

/** ¿Hay colecciones u obras que apuntan a esta editorial? (los libros se miran aparte). */
async function referenciasFueraDeLibros(db, editorialId) {
    let n = 0;
    for (const c of REFERENCIAS_EDITORIAL) n += await db.collection(c).countDocuments({ editorial: editorialId });
    return n;
}

/** Pasa las colecciones y obras de unas editoriales a otra (o les quita la editorial si `nuevo` es null). */
async function moverReferencias(db, viejos, nuevo) {
    let n = 0;
    for (const c of REFERENCIAS_EDITORIAL) {
        const upd = nuevo
            ? { $set: { editorial: nuevo, fecha_actualizacion: new Date() } }
            : { $unset: { editorial: '' }, $set: { fecha_actualizacion: new Date() } };
        n += (await db.collection(c).updateMany({ editorial: { $in: viejos } }, upd)).modifiedCount;
    }
    return n;
}

// ¿Hemos invertido algo en esta editorial que no queramos perder aunque se quede sin libros? Logo, historia, sede o
// años (gemelo de gestion-autores·autorTieneInversion). Grafías alternativas no cuentan.
export function editorialTieneInversion(e) {
    return !!(
        (e?.logo && String(e.logo).trim()) || (Array.isArray(e?.logos) && e.logos.length) ||
        (e?.descripcion && String(e.descripcion).trim()) || e?.ciudad || e?.pais ||
        e?.fecha_fundacion || e?.fecha_disolucion
    );
}

/**
 * Una editorial se ha quedado sin libros por una acción sobre ellos (quitar, pasar a otra). Se conserva si la nombran
 * colecciones u obras o si tiene datos propios (Q-4); si no, se retira con copia en `editoriales_retiradas` (Q-16).
 * Devuelve `{ editorialBorrada, editorialConservada? }`.
 */
async function retirarEditorialSinLibros(db, _id, { origen, motivo, libros = [] } = {}) {
    if (await db.collection('biblioteca').countDocuments({ editorial: _id }, { limit: 1 })) return { editorialBorrada: false };
    if (await referenciasFueraDeLibros(db, _id)) return { editorialBorrada: false };   // es la de sus colecciones/obras
    const e = await db.collection('editoriales').findOne({ _id });
    if (!e) return { editorialBorrada: false };
    if (editorialTieneInversion(e)) return { editorialBorrada: false, editorialConservada: true };
    if (!(await archivarEntidad(db, 'editorial', e, { origen, motivo, extra: libros.length ? { libros } : {} }))) return { editorialBorrada: false };
    await db.collection('editoriales').deleteOne({ _id });
    return { editorialBorrada: true };
}

// Los libros que se quedan SIN editorial guardan cuál tenían (`deshacer[]`, como al eliminar un autor con sus libros).
async function quitarEditorialAnotando(db, filtro, editorialId, origen) {
    const bib = db.collection('biblioteca');
    const docs = await bib.find(filtro, { projection: { _id: 1 } }).toArray();
    if (!docs.length) return { modificados: 0, ids: [] };
    const r = await bib.updateMany({ _id: { $in: docs.map((d) => d._id) } }, {
        $unset: { editorial: '' },
        $set: { fecha_actualizacion: new Date() },
        $push: { deshacer: { fecha: new Date(), origen, antes: { editorial: editorialId } } },
    });
    return { modificados: r.modifiedCount, ids: docs.map((d) => d._id) };
}

/**
 * FUSIONA varias editoriales en una destino (B): dirección A→B. Conserva el nombre de B; los nombres de las
 * A (y sus grafías alternativas) pasan a `nombres_alternativos` de B; TODOS los documentos de las A pasan a
 * referenciar a B (`biblioteca.editorial` es un campo único → simple $set); y se borran las A. Sin pérdida.
 */
export async function fusionarEditoriales(db, destinoId, ids = []) {
    const colEd = db.collection('editoriales');
    const colBiblio = db.collection('biblioteca');

    const destino = oid(destinoId) && await colEd.findOne({ _id: oid(destinoId) });
    if (!destino) return { ok: false, motivo: 'editorial destino no encontrada' };

    const absorbidosIds = [...new Set(ids.map(String))]
        .map(oid)
        .filter((x) => x && String(x) !== String(destino._id));
    if (!absorbidosIds.length) return { ok: false, motivo: 'no hay otras editoriales que fusionar' };

    const absorbidas = await colEd.find({ _id: { $in: absorbidosIds } }).toArray();
    if (!absorbidas.length) return { ok: false, motivo: 'las editoriales a fusionar no existen' };

    // Reunir grafías alternativas (nombre de cada A + sus alternativos + los que ya tuviera B), sin el nombre de B.
    const alt = new Set(destino.nombres_alternativos || []);
    for (const e of absorbidas) {
        if (e.nombre) alt.add(e.nombre);
        (e.nombres_alternativos || []).forEach((x) => alt.add(x));
    }
    alt.delete(destino.nombre);
    alt.delete('');

    const set = { fecha_actualizacion: new Date() };
    if (alt.size) set.nombres_alternativos = [...alt].sort();
    // Huecos del destino rellenos con lo de las absorbidas, como hacen los autores (Q-6): logotipo (y la lista de
    // logos, unida), historia, sede y años. Nunca se pisa lo que el destino ya tiene.
    const rellenados = [];
    for (const k of ['logo', 'descripcion', 'ciudad', 'pais', 'fecha_fundacion', 'fecha_disolucion']) {
        if (destino[k]) continue;
        const de = absorbidas.find((e) => e[k]);
        if (de) { set[k] = de[k]; rellenados.push(k); }
    }
    const logos = [...new Set([...(destino.logos || []), ...absorbidas.flatMap((e) => e.logos || [])])];
    if (logos.length > (destino.logos || []).length) set.logos = logos;
    await colEd.updateOne({ _id: destino._id }, { $set: set });
    await actualizarClaves(db, destino._id);   // la ingesta reconocerá después las grafías absorbidas

    // Reasignar en biblioteca: editorial (campo único) A → B. Los ids, para reindexar y para la copia archivada.
    const suyos = await colBiblio.find({ editorial: { $in: absorbidosIds } }, { projection: { _id: 1, editorial: 1 } }).toArray();
    const r = await colBiblio.updateMany(
        { editorial: { $in: absorbidosIds } },
        { $set: { editorial: destino._id, fecha_actualizacion: new Date() } },
    );

    // …y sus colecciones y obras (sin esto quedaban apuntando a una editorial borrada).
    await moverReferencias(db, absorbidosIds, destino._id);
    // …y las fichas ARCHIVADAS al unir versiones: «Separar» restauraría una ficha con la editorial borrada (Q-7; los
    // autores ya lo hacían).
    await db.collection('biblioteca_fusionados').updateMany({ 'ficha.editorial': { $in: absorbidosIds } },
        { $set: { 'ficha.editorial': destino._id } }).catch((e) => console.warn(`⚠️  fichas archivadas sin re-apuntar a «${destino.nombre}»: ${e.message}`));

    // Retirar las A (ya sin referencias): copia en editoriales_retiradas con `fundida_en` y sus libros (Q-16); la que
    // no se pudo copiar se queda.
    const retiradas = [];
    for (const e of absorbidas) {
        const libros = suyos.filter((d) => String(d.editorial) === String(e._id)).map((d) => d._id);
        if (await archivarEntidad(db, 'editorial', e, { origen: 'fusionar-editoriales', motivo: `fundida en «${destino.nombre}»`, extra: { fundida_en: destino._id, libros } })) retiradas.push(e._id);
    }
    if (retiradas.length) await colEd.deleteMany({ _id: { $in: retiradas } });
    // El índice guarda el NOMBRE de la editorial en cada libro (Q-10).
    await reindexarDocs(db, suyos.map((d) => d._id));
    // Recuento de libros guardado (utils/recuentos-entidades.js): al momento, para que la lista lo refleje ya.
    await recontarSinFallar(db, { editoriales: [destino._id] });

    return {
        ok: true,
        destino: { _id: String(destino._id), nombre: destino.nombre },
        fusionadas: absorbidas.length,
        reasignados: r.modifiedCount,
        alternativos: set.nombres_alternativos || destino.nombres_alternativos || [],
        ...(rellenados.length ? { rellenados } : {}),
    };
}

/**
 * QUITA la editorial de unos documentos `ids` (o de TODOS los suyos con `todos:true`; sin ninguno de los dos se niega,
 * Q-4): el campo único `biblioteca.editorial` se ELIMINA ($unset) y cada libro anota en `deshacer[]` cuál tenía. Si la
 * editorial deja de estar en ningún documento se retira con copia — salvo que la nombren colecciones/obras o tenga
 * datos propios (`editorialConservada`). Devuelve { quitados, restantes, editorialBorrada }.
 */
export async function quitarEditorialDeDocs(db, editorialId, ids = null, { todos = false } = {}) {
    const _id = oid(editorialId);
    if (!_id) return { ok: false, motivo: 'id de editorial inválido' };
    const lista = (Array.isArray(ids) ? ids : []).map(oid).filter(Boolean);
    if (!lista.length && todos !== true) return { ok: false, motivo: 'faltan los libros: indica `ids` o, para todos los suyos, `todos: true`' };
    const bib = db.collection('biblioteca');
    const match = lista.length ? { editorial: _id, _id: { $in: lista } } : { editorial: _id };
    const q = await quitarEditorialAnotando(db, match, _id, 'quitar-editorial');
    const restantes = await bib.countDocuments({ editorial: _id });
    const ret = restantes === 0
        ? await retirarEditorialSinLibros(db, _id, { origen: 'quitar-editorial', motivo: 'quitada de sus libros', libros: q.ids })
        : { editorialBorrada: false };
    await reindexarDocs(db, q.ids);   // el índice guarda el nombre de la editorial (Q-10)
    // Recuento de libros guardado (utils/recuentos-entidades.js): al momento, para que la lista lo refleje ya.
    await recontarSinFallar(db, { editoriales: [editorialId] });
    return { ok: true, quitados: q.modificados, restantes, ...ret };
}

/**
 * REASIGNA unos DOCUMENTOS de ESTA editorial a OTRA (para «enviar los seleccionados a otra editorial»): en
 * cada doc de `docIds` con esta editorial, `biblioteca.editorial` (campo único) pasa a la nueva. La vieja se
 * CONSERVA si le quedan libros; si se queda sin ninguno, se BORRA. Devuelve { reasignados, restantes, editorialBorrada }.
 */
export async function reasignarDocsAEditorial(db, docIds, viejoId, nuevoId) {
    const viejo = oid(viejoId), nuevo = oid(nuevoId);
    if (!viejo || !nuevo) return { ok: false, motivo: 'ids inválidos' };
    if (String(viejo) === String(nuevo)) return { ok: false, motivo: 'la editorial de destino es la misma' };
    const nuevaEd = await db.collection('editoriales').findOne({ _id: nuevo }, { projection: { _id: 1 } });
    if (!nuevaEd) return { ok: false, motivo: 'editorial de destino no encontrada' };
    const bib = db.collection('biblioteca');
    const ids = (Array.isArray(docIds) ? docIds : []).map(oid).filter(Boolean);
    if (!ids.length) return { ok: false, motivo: 'no se indicaron documentos' };
    const movidos = await bib.find({ editorial: viejo, _id: { $in: ids } }, { projection: { _id: 1 } }).toArray();
    const r = await bib.updateMany(
        { editorial: viejo, _id: { $in: ids } },
        { $set: { editorial: nuevo, fecha_actualizacion: new Date() } },
    );
    const restantes = await bib.countDocuments({ editorial: viejo });
    // Sin libros: se retira con copia, salvo que la nombren colecciones/obras o tenga datos propios (Q-4/Q-16).
    const ret = restantes === 0
        ? await retirarEditorialSinLibros(db, viejo, { origen: 'pasar-libros-a-otra-editorial', motivo: `sus libros pasaron a ${nuevo}`, libros: movidos.map((d) => d._id) })
        : { editorialBorrada: false };
    await reindexarDocs(db, movidos.map((d) => d._id));   // el índice guarda el nombre de la editorial (Q-10)
    // Recuento de libros guardado (utils/recuentos-entidades.js): al momento, para que la lista lo refleje ya.
    await recontarSinFallar(db, { editoriales: [viejoId, nuevoId] });
    return { ok: true, reasignados: r.modifiedCount, restantes, ...ret };
}

/**
 * EXPLOTA una editorial: LIBERA todos sus libros (quedan SIN editorial, $unset) y BORRA la editorial. Es
 * DISTINTO de fusionar (que reasigna sus libros a otra) y de borrar (que solo permite las ya vacías): aquí la
 * editorial desaparece aunque tenga libros, y esos libros quedan sin ninguna. Sin pérdida de LIBROS (solo se
 * les quita la referencia, editable/reclasificable después). Devuelve { liberados, nombre }.
 */
export async function explotarEditorial(db, id) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const editorial = await db.collection('editoriales').findOne({ _id });
    if (!editorial) return { ok: false, motivo: 'editorial no encontrada' };
    // Copia ANTES de tocar nada (Q-16): sus datos y la lista de libros, colecciones y obras que tenía.
    const [libros, cols, obs] = await Promise.all(['biblioteca', 'colecciones', 'obras'].map((c) =>
        db.collection(c).find({ editorial: _id }, { projection: { _id: 1 } }).toArray().then((l) => l.map((d) => d._id))));
    if (!(await archivarEntidad(db, 'editorial', editorial, { origen: 'explotar-editorial', motivo: 'deshecha a mano', extra: { libros, colecciones: cols, obras: obs } }))) {
        return { ok: false, motivo: 'no se pudo guardar la copia de la editorial: no se ha tocado nada' };
    }
    const q = await quitarEditorialAnotando(db, { editorial: _id }, _id, 'explotar-editorial');
    await moverReferencias(db, [_id], null);   // sus colecciones y obras, también sin editorial
    await db.collection('editoriales').deleteOne({ _id });
    await reindexarDocs(db, q.ids);
    // Recuento de libros guardado (utils/recuentos-entidades.js): al momento, para que la lista lo refleje ya.
    await recontarSinFallar(db, { editoriales: [_id] });
    return { ok: true, liberados: q.modificados, nombre: editorial.nombre || '' };
}

/**
 * BORRA una editorial SOLO si no tiene libros (nunca se borra una editorial con obras). Para depurar
 * editoriales-fantasma (ePubLibre/Lectulandia u otras que quedaron sin uso tras una fusión/corrección).
 * Devuelve { ok, borrada, libros } — si tiene libros, ok:false con el conteo.
 */
export async function borrarEditorial(db, id) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const libros = await db.collection('biblioteca').countDocuments({ editorial: _id });
    if (libros > 0) return { ok: false, motivo: `tiene ${libros} libro(s); reasígnalos o fusiónala antes`, libros };
    const otras = await referenciasFueraDeLibros(db, _id);
    if (otras > 0) return { ok: false, motivo: `la nombran ${otras} colección(es)/obra(s); fusiónala con otra antes`, libros: 0 };
    const e = await db.collection('editoriales').findOne({ _id });
    if (!e) return { ok: true, borrada: false, libros: 0 };
    // Copia en editoriales_retiradas antes de borrar (Q-16).
    if (!(await archivarEntidad(db, 'editorial', e, { origen: 'borrar-editorial', motivo: 'borrada a mano (sin libros)' }))) {
        return { ok: false, motivo: 'no se pudo guardar la copia de la editorial: se conserva', libros: 0 };
    }
    const r = await db.collection('editoriales').deleteOne({ _id });
    return { ok: true, borrada: r.deletedCount === 1, libros: 0 };
}
