// ── ¿Qué tiene la carpeta de una ficha repetida que no esté en la de la que se queda? ─────────────────────────
// Lo usa la reparación de Integridad antes de retirar un duplicado por huella (src/integridad.js): la carpeta de la
// repetida solo va a la Papelera si TODO lo que tiene está, byte a byte, en la de la que se queda (encargo 27, AB-1).
// Aparte del motor para poder probarlo con carpetas de verdad y sin base de datos (encargo 28 de BiblioLud).
//
// Lo que se aprendió en la segunda verificación (encargo 28):
//   · AC-1: si la carpeta de la repetida cuelga de la de la que se queda, al recorrer la de la que se queda se
//     recorre también la otra y cada fichero «se encuentra a sí mismo»: se retiraba con todo lo suyo. Ahora, si una
//     carpeta contiene a la otra (con rutas REALES), no se compara: se dice la relación y decide quien llama.
//   · AC-2: la portada puesta a mano estaba exenta (como toda imagen declarada) y se reciclaba su único ejemplar.
//     Solo se eximen las imágenes que sacó o bajó el SISTEMA (utils/origen-imagen.js); las del usuario cuentan.
//   · AC-4: un fichero de la que se queda que es un enlace a uno de la repetida no es otra copia; un «mis.meta.json»
//     del usuario no es un sidecar (solo el .meta.json del propio fichero de la ficha); «100%.jpg» no rompe nada.
import fs from 'node:fs/promises';
import path from 'node:path';
import { calcularHashArchivo } from './hash-archivo.js';
import { esImagenDeSistema } from './origen-imagen.js';

/** ¿`hijo` está DENTRO de `padre` o es la misma? (rutas ya reales) */
export function dentroDe(hijo, padre) {
    if (!hijo || !padre) return false;
    return hijo === padre || hijo.startsWith(padre.endsWith(path.sep) ? padre : padre + path.sep);
}

const real = (abs) => fs.realpath(abs).catch(() => null);

/**
 * Todos los ficheros de un árbol: [{rel, abs, size}] (rel con «/»), o null si no se puede leer.
 * @param {{ignorar?: (nombre:string) => boolean}} opciones  basura del sistema que no cuenta (@eaDir, Thumbs.db…)
 */
export async function ficherosDeArbol(raiz, { ignorar = () => false } = {}) {
    const out = [];
    const andar = async (dirAbs, rel) => {
        const ents = await fs.readdir(dirAbs, { withFileTypes: true });
        for (const e of ents) {
            if (ignorar(e.name)) continue;
            const abs = path.join(dirAbs, e.name), r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) await andar(abs, r);
            else out.push({ rel: r, abs, size: (await fs.stat(abs)).size });
        }
    };
    try { await andar(raiz, ''); return out; } catch { return null; }
}

/**
 * Nombre relativo de una imagen de la ficha dentro de su carpeta («/recursos/x/portada-1.jpg» → «portada-1.jpg»), o
 * null si no está en ella. Un «%» suelto («100%.jpg») hacía lanzar a decodeURIComponent y abortaba TODA la reparación.
 */
export function relDeImagen(doc, web) {
    const w = String(web || '').split('?')[0];
    if (!doc?.ruta_base || !w.startsWith(`${doc.ruta_base}/`)) return null;
    const resto = w.slice(doc.ruta_base.length + 1);
    try { return decodeURIComponent(resto); } catch { return resto; }
}

/**
 * Las imágenes que la ficha declara y que el SISTEMA generó (se pueden volver a sacar): Set de rutas relativas.
 * La portada es un texto; su origen es el de la entrada del carrusel con esa misma ruta (sin ella, del usuario).
 * Si la misma imagen figura también como del usuario, manda eso: no se exime.
 */
export function imagenesDelSistema(doc) {
    const imagenes = [];
    for (const img of doc?.imagenes || []) {
        if (img && typeof img === 'object') imagenes.push({ ruta: img.ruta || img.url, origen: img.origen });
        else imagenes.push({ ruta: img, origen: null });
    }
    if (doc?.portada) {
        const sin = (r) => String(r || '').split('?')[0];
        const igual = imagenes.find((i) => sin(i.ruta) === sin(doc.portada));
        imagenes.push({ ruta: doc.portada, origen: igual ? igual.origen : null });
    }
    const delSistema = new Set();
    for (const i of imagenes) {
        const rel = relDeImagen(doc, i.ruta);
        if (rel && esImagenDeSistema(i.origen)) delSistema.add(rel);
    }
    for (const i of imagenes) {
        const rel = relDeImagen(doc, i.ruta);
        if (rel && !esImagenDeSistema(i.origen)) delSistema.delete(rel);
    }
    return delSistema;
}

/**
 * Lo que la carpeta de la ficha `p` (en `dirP`) tiene y la de la que se queda (en `dirQ`) NO, comparado por contenido
 * a cualquier profundidad. No cuentan los sidecars de su raíz (`esSidecar`: registro.json…, y el .meta.json de SU
 * fichero) ni las imágenes que el sistema generó para `p`.
 * @returns {Promise<null | {relacion:'misma'|'dentro'|'contiene'} | {faltan:string[], revisados:Map<string,number>}>}
 *   null = no se pudo leer alguna; `relacion` = una carpeta contiene a la otra (no se compara: «dentro» = la de `p`
 *   cuelga de la que se queda; «contiene» = al revés; «misma» = la misma carpeta escrita de otra forma);
 *   `faltan` = rutas relativas que solo tiene `p`; `revisados` = todo lo que había en la de `p` (rel → bytes), para
 *   comprobar después que la Papelera se llevó exactamente eso.
 */
export async function loQueSoloTiene(p, dirP, dirQ, { ignorar = () => false, esSidecar = () => false } = {}) {
    if (!dirP || !dirQ) return null;
    const [realP, realQ] = await Promise.all([real(dirP), real(dirQ)]);
    if (!realP || !realQ) return null;
    if (realP === realQ) return { relacion: 'misma' };
    if (dentroDe(realP, realQ)) return { relacion: 'dentro' };
    if (dentroDe(realQ, realP)) return { relacion: 'contiene' };
    const [deP, deQ0] = await Promise.all([ficherosDeArbol(dirP, { ignorar }), ficherosDeArbol(dirQ, { ignorar })]);
    if (!deP || !deQ0) return null;
    // Un fichero de la que se queda que en realidad vive en la carpeta de la repetida (enlace) no es otra copia:
    // se iría con ella.
    const deQ = [];
    for (const q of deQ0) {
        const r = await real(q.abs);
        if (r && !dentroDe(r, realP)) deQ.push(q);
    }
    const delSistema = imagenesDelSistema(p);
    const metaPropio = p?.nombre_archivo ? `${p.nombre_archivo}.meta.json`.toLowerCase() : null;
    const exento = (f) => delSistema.has(f.rel)
        || (!f.rel.includes('/') && (esSidecar(f.rel) || (metaPropio && f.rel.toLowerCase() === metaPropio)));
    const huellas = new Map();   // abs → sha256 (cada fichero se lee una vez)
    const huella = async (abs) => {
        if (!huellas.has(abs)) huellas.set(abs, await calcularHashArchivo(abs).catch(() => null));
        return huellas.get(abs);
    };
    const faltan = [];
    const revisados = new Map(deP.map((f) => [f.rel, f.size]));
    for (const f of deP) {
        if (exento(f)) continue;
        const h = await huella(f.abs);
        let esta = false;
        for (const q of deQ) if (q.size === f.size && h && (await huella(q.abs)) === h) { esta = true; break; }
        if (!esta) faltan.push(f.rel);
    }
    return { faltan, revisados };
}
