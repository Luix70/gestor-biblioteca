/**
 * Autocompletar datos de un autor (foto · biografía · seudónimos/heterónimos · fechas) desde APIs PÚBLICAS
 * y GRATUITAS, SIN clave y SIN IA (cumple la regla de minimizar IA):
 *   1) OpenLibrary Authors — biografía, `alternate_names` (incluye heterónimos, p. ej. Pessoa→«Alberto
 *      Caeiro»), foto por OLID.
 *   2) Wikidata — `aliases` (seudónimos), foto P18 (Wikimedia Commons), fechas P569/P570. Exige P31=Q5
 *      (humano) para no casar con una banda/empresa.
 *   3) Wikipedia REST summary — biografía en prosa + miniatura (fallback de foto), SOLO la página del mismo
 *      elemento de Wikidata.
 * El nombre tiene que casar de verdad (apellidos + nombre de pila o su inicial: `coincideNombre`) y los años no
 * pueden contradecir los que ya se tienen (encargo 16 de BiblioLud, Q-5).
 * Todo degradado: si una fuente falla o no casa el nombre, se ignora. La aplicación es CONSERVADORA por
 * defecto (solo rellena huecos; no pisa lo que ya haya) salvo que se pida `sobrescribir`.
 */
import { ObjectId } from 'mongodb';
import { guardarFotoAutor } from './gestion-autores.js';

const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
const UA = 'gestor-biblioteca/1.0 (biblioteca personal; enriquecimiento de autores)';
const MAX_FOTO_BYTES = 12 * 1024 * 1024;

// GET JSON con timeout y User-Agent (Wikimedia lo exige). Devuelve null ante cualquier fallo.
async function jget(url) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 12000);
    try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA } });
        if (!r.ok) return null;
        return await r.json();
    } catch {
        return null;
    } finally {
        clearTimeout(to);
    }
}

// Año (número) a partir de una fecha suelta ("1888", "13 June 1888", ISO Wikidata "+1888-06-13T…").
const anio = (s) => {
    const m = String(s || '').match(/([12]?\d{3})/);
    return m ? Number(m[1]) : null;
};

// Normaliza un nombre para comparar (minúsculas, sin acentos ni puntuación). El rango de marcas
// diacríticas combinantes se construye con new RegExp desde una cadena ASCII (evita literales frágiles).
const RE_DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');
const norm = (s) =>
    String(s || '').toLowerCase().normalize('NFD').replace(RE_DIACRITICOS, '')
        .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// Partes de un nombre para compararlo: apellido(s) y nombre(s) de pila. «Apellido, Nombre» se parte por la coma;
// «Nombre Apellido», por la última palabra (las partículas «de», «van»… quedan en el nombre de pila, que solo se
// compara por su primera palabra o inicial).
function partesNombre(nombre) {
    const crudo = String(nombre || '').trim();
    const coma = crudo.indexOf(',');
    if (coma > 0) {
        return { apellidos: norm(crudo.slice(0, coma)).split(' ').filter(Boolean), pila: norm(crudo.slice(coma + 1)).split(' ').filter(Boolean) };
    }
    const t = norm(crudo).split(' ').filter(Boolean);
    return t.length > 1 ? { apellidos: [t[t.length - 1]], pila: t.slice(0, -1) } : { apellidos: t, pila: [] };
}

/**
 * ¿El nombre encontrado es el del autor buscado? Antes bastaba con compartir UNA palabra de ≥3 letras («Juan Ruiz»
 * casaba con «Juan Rulfo»; encargo 16 de BiblioLud, Q-5). Ahora:
 *   · todos los apellidos del buscado tienen que estar en el encontrado;
 *   · si el buscado trae nombre de pila, la primera palabra de pila del encontrado tiene que ser la misma o su
 *     inicial («G. García Márquez» = «Gabriel García Márquez», nunca «Juan García Márquez»);
 *   · un nombre de una sola palabra («Homero», «Voltaire») solo casa si el encontrado es exactamente esa palabra.
 * Descarta basura («AA. VV.», «Creator: PScript5.dll» → sin apellidos).
 */
export function coincideNombre(buscado, encontrado) {
    const a = partesNombre(buscado), b = partesNombre(encontrado);
    if (!a.apellidos.length || !b.apellidos.length) return false;
    const todasB = new Set([...b.pila, ...b.apellidos]);
    if (!a.pila.length) {
        return a.apellidos.length === 1 ? norm(encontrado) === a.apellidos[0] : a.apellidos.every((w) => todasB.has(w));
    }
    if (!a.apellidos.every((w) => w.length < 2 || todasB.has(w))) return false;
    const pilaA = a.pila[0], pilaB = b.pila[0];
    if (!pilaB) return false;
    if (pilaA === pilaB) return true;
    // Inicial frente a nombre completo (en cualquier sentido).
    return (pilaA.length === 1 && pilaB.startsWith(pilaA)) || (pilaB.length === 1 && pilaA.startsWith(pilaB));
}

// ── Fuente 1 · OpenLibrary Authors ─────────────────────────────────────────────────────────────────
// Entre los primeros resultados, el primero cuyo nombre CASA (no el primero sin más).
async function deOpenLibrary(nombre) {
    const s = await jget('https://openlibrary.org/search/authors.json?q=' + encodeURIComponent(nombre) + '&limit=5');
    const d = ((s && s.docs) || []).find((x) => x && x.key && coincideNombre(nombre, x.name || ''));
    if (!d) return null;
    const a = await jget('https://openlibrary.org/authors/' + d.key + '.json');
    if (!a) return null;
    const bio = a.bio ? (typeof a.bio === 'string' ? a.bio : a.bio.value) : null;
    const tieneFoto = Array.isArray(a.photos) && a.photos.some((p) => p > 0);
    return {
        fuente: 'OpenLibrary',
        nombre: d.name || '',
        biografia: bio || null,
        nombres_alternativos: Array.isArray(a.alternate_names) ? a.alternate_names : [],
        nacimiento: anio(a.birth_date),
        fallecimiento: anio(a.death_date),
        foto_url: tieneFoto ? `https://covers.openlibrary.org/a/olid/${d.key}-L.jpg` : null,
    };
}

// ── Fuente 2 · Wikidata ────────────────────────────────────────────────────────────────────────────
// Entre los primeros resultados, el primero que casa por nombre y es una PERSONA (P31 = Q5, obligatorio: antes un
// elemento sin P31 pasaba). Devuelve también los títulos de sus artículos de Wikipedia (sitelinks).
async function deWikidata(nombre) {
    const w = await jget('https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' +
        encodeURIComponent(nombre) + '&language=es&format=json&type=item&limit=5');
    for (const hit of (w && w.search) || []) {
        if (!hit?.id || !coincideNombre(nombre, hit.label || '')) continue;
        const e = await jget('https://www.wikidata.org/wiki/Special:EntityData/' + hit.id + '.json');
        const ent = e && e.entities ? e.entities[hit.id] : null;
        if (!ent) continue;
        const p31 = (ent.claims?.P31 || []).map((c) => c?.mainsnak?.datavalue?.value?.id);
        if (!p31.includes('Q5')) continue;
        const aliases = [...(ent.aliases?.es || []), ...(ent.aliases?.en || [])].map((x) => x.value);
        const archivoP18 = ent.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
        const foto = archivoP18
            ? 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(archivoP18) + '?width=600'
            : null;
        return {
            fuente: 'Wikidata',
            id: hit.id,
            nombre: hit.label || '',
            biografia: null,
            nombres_alternativos: aliases,
            nacimiento: anio(ent.claims?.P569?.[0]?.mainsnak?.datavalue?.value?.time),
            fallecimiento: anio(ent.claims?.P570?.[0]?.mainsnak?.datavalue?.value?.time),
            foto_url: foto,
            wikipedia: { es: ent.sitelinks?.eswiki?.title || null, en: ent.sitelinks?.enwiki?.title || null },
        };
    }
    return null;
}

// ── Fuente 3 · Wikipedia REST summary (biografía en prosa + miniatura) ───────────────────────────────
// Solo la página del MISMO elemento de Wikidata (su sitelink): antes se pedía la página que se llamara como el autor,
// fuera de una persona o no, y su texto era el preferido como biografía (Q-5). Sin Wikidata, no hay Wikipedia.
async function deWikipedia(titulos) {
    for (const lang of ['es', 'en']) {
        const t = titulos?.[lang];
        if (!t) continue;
        const r = await jget(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/` + encodeURIComponent(t.replace(/ /g, '_')));
        // 'standard' = artículo real (no desambiguación); y que sea de ese elemento de Wikidata.
        if (r && r.type === 'standard' && r.extract && (!r.wikibase_item || r.wikibase_item === titulos.id)) {
            return { fuente: 'Wikipedia', biografia: r.extract, foto_url: r.thumbnail?.source || null };
        }
    }
    return null;
}

// Un año de la fuente que CONTRADICE uno que el autor ya tiene (±1, por calendarios y fechas dudosas) delata a otra
// persona: esa fuente se descarta entera.
const contradiceAnio = (propio, ajeno) => !!(propio && ajeno && Math.abs(Number(propio) - Number(ajeno)) > 1);

/**
 * Reúne los datos de las 3 fuentes para un nombre. Devuelve la PROPUESTA (no escribe nada):
 *   { biografia, nombres_alternativos[], nacimiento, fallecimiento, foto_url, fuentes[], coincidencias{} } o null.
 * Preferencias: biografía Wikipedia (prosa concisa, del mismo elemento de Wikidata) → OpenLibrary; foto Wikidata →
 * OpenLibrary → Wikipedia.
 * @param conocido  lo que ya se sabe del autor ({nacimiento, fallecimiento}): una fuente cuyos años lo contradicen es
 *   de otra persona y se descarta.
 */
export async function buscarDatosAutorWeb(nombre, conocido = {}) {
    const n = String(nombre || '').trim();
    if (n.length < 3) return null;
    // Los nombres se guardan a menudo INVERTIDos ("Apellido, Nombre"): las APIs buscan mejor con la forma
    // natural "Nombre Apellido". Si hay una coma, se consulta con la forma des-invertida.
    const coma = n.indexOf(',');
    const consulta = coma > 0 ? (n.slice(coma + 1).trim() + ' ' + n.slice(0, coma).trim()).trim() : n;
    let [ol, wd] = await Promise.all([deOpenLibrary(consulta), deWikidata(consulta)]);
    const otraPersona = (src) => src && (contradiceAnio(conocido.nacimiento, src.nacimiento) || contradiceAnio(conocido.fallecimiento, src.fallecimiento));
    if (otraPersona(ol)) ol = null;
    if (otraPersona(wd)) wd = null;
    // Las dos fuentes hablan de personas distintas (años que no casan): no se sabe cuál es; nos quedamos con la que
    // trae elemento de Wikidata (persona verificada) y se descarta la otra.
    if (ol && wd && (contradiceAnio(ol.nacimiento, wd.nacimiento) || contradiceAnio(ol.fallecimiento, wd.fallecimiento))) ol = null;
    const wp = wd ? await deWikipedia({ ...wd.wikipedia, id: wd.id }) : null;
    const fuentes = [ol, wd, wp].filter(Boolean).map((x) => x.fuente);
    if (!fuentes.length) return null;

    const alt = new Set();
    for (const src of [ol, wd]) if (src) (src.nombres_alternativos || []).forEach((x) => alt.add(String(x).trim()));
    alt.delete('');
    alt.delete(n);

    const bio = (wp && wp.biografia) || (ol && ol.biografia) || null;
    return {
        biografia: bio ? bio.slice(0, 1500) : null,
        nombres_alternativos: [...alt].slice(0, 15),
        nacimiento: (ol && ol.nacimiento) || (wd && wd.nacimiento) || null,
        fallecimiento: (ol && ol.fallecimiento) || (wd && wd.fallecimiento) || null,
        foto_url: (wd && wd.foto_url) || (ol && ol.foto_url) || (wp && wp.foto_url) || null,
        fuentes,
        // Con quién se casó cada fuente: lo que el cliente enseña antes de aplicar.
        coincidencias: {
            ...(ol ? { openlibrary: ol.nombre } : {}),
            ...(wd ? { wikidata: `${wd.nombre} (${wd.id})` } : {}),
            ...(wp ? { wikipedia: (wd.wikipedia.es || wd.wikipedia.en) } : {}),
        },
        // Dos fuentes independientes de acuerdo (o una con los años que ya teníamos): hace falta para AÑADIR nombres
        // alternativos, que son la puerta por la que llegarían a este autor los libros de otra persona.
        corroborado: !!((ol && wd) || ((ol || wd) && (conocido.nacimiento || conocido.fallecimiento))),
    };
}

// Descarga una imagen remota y la guarda como foto del autor (reutiliza guardarFotoAutor). null si falla.
async function guardarFotoDesdeURL(db, id, url) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 15000);
    let resp;
    try {
        resp = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': UA } });
    } catch {
        return null;
    } finally {
        clearTimeout(to);
    }
    if (!resp || !resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : (ct.includes('jpeg') || ct.includes('jpg')) ? 'jpeg' : null;
    if (!ext) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > MAX_FOTO_BYTES) return null;
    return guardarFotoAutor(db, String(id), `data:image/${ext};base64,` + buf.toString('base64'));
}

/**
 * Enriquece UN autor desde la web y APLICA los datos (conservador: solo rellena huecos, salvo `sobrescribir`).
 * Con `soloPropuesta` no escribe nada: devuelve lo que aplicaría (`propuesta`, `coincidencias`) para enseñarlo antes
 * (Q-5). Los nombres alternativos solo se añaden si la identificación está CORROBORADA y el autor no tenía ya los
 * suyos (si los tenía, se proponen pero no se aplican: un homónimo traería aquí los libros de otra persona).
 * @returns {Promise<{ok, cambios:string[], fuentes:string[], foto?:string, motivo?, propuesta?, coincidencias?}>}
 */
export async function enriquecerAutor(db, id, { sobrescribir = false, soloPropuesta = false } = {}) {
    const _id = oid(id);
    if (!_id) return { ok: false, motivo: 'id inválido' };
    const autor = await db.collection('autores').findOne({ _id });
    if (!autor) return { ok: false, motivo: 'autor no encontrado' };

    const datos = await buscarDatosAutorWeb(autor.nombre, { nacimiento: autor.nacimiento, fallecimiento: autor.fallecimiento });
    if (!datos) return { ok: true, cambios: [], fuentes: [], motivo: 'sin datos en la web para este nombre' };

    const set = {};
    const cambios = [];
    const avisos = [];
    if (datos.biografia && (sobrescribir || !autor.biografia)) { set.biografia = datos.biografia; cambios.push('biografía'); }
    if (datos.nacimiento && (sobrescribir || !autor.nacimiento)) { set.nacimiento = datos.nacimiento; cambios.push('nacimiento'); }
    if (datos.fallecimiento && (sobrescribir || !autor.fallecimiento)) { set.fallecimiento = datos.fallecimiento; cambios.push('fallecimiento'); }
    const nuevosAlt = datos.nombres_alternativos.filter((x) => x && x !== autor.nombre && !(autor.nombres_alternativos || []).includes(x));
    if (nuevosAlt.length) {
        if (!datos.corroborado) avisos.push('Nombres alternativos no añadidos: la identificación no está corroborada por dos fuentes.');
        else if ((autor.nombres_alternativos || []).length && !sobrescribir) avisos.push('Nombres alternativos no añadidos: el autor ya tenía los suyos (pídelo con «sobrescribir»).');
        else { set.nombres_alternativos = [...new Set([...(autor.nombres_alternativos || []), ...nuevosAlt])]; cambios.push('alternativos'); }
    }
    const ponerFoto = !!(datos.foto_url && (sobrescribir || !autor.foto));
    const propuesta = {
        ...set,
        ...(ponerFoto ? { foto_url: datos.foto_url } : {}),
        ...(nuevosAlt.length && !set.nombres_alternativos ? { nombres_alternativos_no_aplicados: nuevosAlt } : {}),
    };
    if (soloPropuesta) {
        return {
            ok: true, cambios: [...cambios, ...(ponerFoto ? ['foto'] : [])], fuentes: datos.fuentes, propuesta,
            coincidencias: datos.coincidencias, solo_propuesta: true, ...(avisos.length ? { avisos } : {}),
        };
    }
    if (Object.keys(set).length) {
        set.fecha_actualizacion = new Date();
        await db.collection('autores').updateOne({ _id }, { $set: set });
    }

    let foto = null;
    if (ponerFoto) {
        const g = await guardarFotoDesdeURL(db, _id, datos.foto_url).catch(() => null);
        if (g && g.ok) { foto = g.foto; cambios.push('foto'); }
    }

    return { ok: true, cambios, fuentes: datos.fuentes, foto, coincidencias: datos.coincidencias, ...(avisos.length ? { avisos } : {}) };
}

/**
 * Autores CANDIDATOS a enriquecer: los que TIENEN libros y les falta biografía o foto (lo caro de rellenar
 * a mano). Devuelve documentos { _id, nombre } (proyección mínima).
 */
export async function autoresEnriquecibles(db) {
    const usados = await db.collection('biblioteca')
        .aggregate([{ $unwind: '$autores' }, { $group: { _id: '$autores' } }]).toArray();
    const ids = usados.map((u) => u._id).filter(Boolean);
    if (!ids.length) return [];
    const faltaTexto = { $or: [{ biografia: { $exists: false } }, { biografia: null }, { biografia: '' }] };
    const faltaFoto = { $or: [{ foto: { $exists: false } }, { foto: null }, { foto: '' }] };
    return db.collection('autores')
        .find({ _id: { $in: ids }, $or: [faltaTexto, faltaFoto] }, { projection: { nombre: 1 } })
        .toArray();
}
