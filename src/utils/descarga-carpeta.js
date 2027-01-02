/**
 * Qué se puede meter en el ZIP de la carpeta de un documento (encargo 26 de BiblioLud, AA-2/AA-3 y W-4).
 *
 * Una carpeta puede ser de VARIAS fichas (`ruta_base` compartida: una colección mal clasificada, dos formatos de un
 * mismo ISBN que acabaron juntos). /recursos ya no da el fichero de la ficha que el enlace no cubre (T-7), pero las
 * descargas metían la carpeta ENTERA: un invitado con «descargar todo» de U se llevaba también el libro y el material
 * «solo admin» de V, oculta por NSFW. Aquí se decide, entrada a entrada del PRIMER nivel, de quién es cada cosa:
 *   · lo de la propia ficha (su fichero, sus versiones, sus adjuntos, sus pistas, textos e imágenes) entra;
 *   · lo de otra ficha que quien descarga no puede ver (oculta, o no cubierta por el enlace) no entra;
 *   · lo «solo admin» de cualquiera de las fichas de la carpeta no entra si quien descarga no es administrador.
 * Lo que no es de nadie (una carpeta «Material» antigua sin inventario, `.portadas`…) sigue entrando como antes.
 *
 * Módulo sin BD: api-panel le pasa las fichas ya leídas y lo que cada una deja ver. `entradasDescargables` lee el
 * disco (los nombres de las carpetas), el resto es puro.
 *
 * FICHAS ANIDADAS (encargo 27, AB-4): hay carpetas de ficha DENTRO de la carpeta de otra (118 contadas: un tomo
 * dentro de la carpeta de su obra, un libro dentro de la de una colección mal clasificada). Bajar «todo» de la de
 * fuera metía la subcarpeta entera — con el libro de la de dentro aunque estuviera oculta, su «solo admin» y su
 * registro.json. Ahora la subcarpeta de una ficha anidada se recorre como la de primer nivel: fuera si quien
 * descarga no la ve; si la ve, con el mismo veto (lo «solo admin» y lo de otra ficha oculta que la comparta).
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';

const EN_WINDOWS = process.platform === 'win32';

// Clave de comparación de un nombre: en Windows el disco no distingue mayúsculas (como sesion-recursos·mismoNombre).
const clave = (n) => (EN_WINDOWS ? String(n).toLowerCase() : String(n));

/** El primer segmento de una dirección web «/recursos/…» bajo la carpeta `base` (sin barra final), o null. */
function primerSegmentoBajo(base, url) {
  const u = String(url || '').split('?')[0];
  if (!u.startsWith(base + '/')) return null;
  const resto = u.slice(base.length + 1).split('/')[0];
  if (!resto) return null;
  try { return decodeURIComponent(resto); } catch { return resto; }
}

/**
 * Los nombres de PRIMER nivel de la carpeta que son de esta ficha: su fichero, sus versiones, sus adjuntos y la
 * primera carpeta (o fichero) de sus pistas, textos e imágenes.
 */
export function nombresDeFicha(d) {
  return new Set(nombresCrudosDeFicha(d).map(clave));
}

/**
 * Los mismos nombres de primer nivel, tal como están escritos (sin pasar a minúsculas en Windows): para construir
 * rutas con ellos (api-panel·rutasOcultasBajo). Sin repetidos.
 */
export function nombresCrudosDeFicha(d) {
  const base = String(d?.ruta_base || '').replace(/\/+$/, '');
  const s = new Set();
  const poner = (n) => { if (n && !/[\\/]/.test(n)) s.add(n); };
  poner(d?.nombre_archivo);
  for (const v of d?.versiones || []) poner(v?.nombre_archivo);
  for (const a of d?.adjuntos || []) poner(a?.nombre);
  if (base) {
    for (const lista of [d?.audios, d?.textos]) for (const x of lista || []) poner(primerSegmentoBajo(base, x?.ruta));
    for (const img of [d?.portada, ...(d?.imagenes || [])]) poner(primerSegmentoBajo(base, typeof img === 'string' ? img : img?.ruta || img?.url));
  }
  return [...s];
}

/** ¿Es `nombre` (primer nivel de su carpeta) de esta ficha? La misma regla que las descargas (encargo 28, AC-8). */
export function esNombreDeFicha(d, nombre) {
  return !!nombre && nombresDeFicha(d).has(clave(nombre));
}

/** Los adjuntos «solo admin» de la ficha (claves de nombre). */
export function soloAdminDeFicha(d) {
  return new Set((d?.adjuntos || []).filter((a) => a?.soloAdmin && a?.nombre).map((a) => clave(a.nombre)));
}

/**
 * El veto de la carpeta: `fichas` = las de la carpeta, cada una `{ doc, propia, visible }` — `propia` = es (o es del
 * grupo) que se descarga; `visible` = quien descarga puede verla. `esAdmin` = no se veta nada.
 * Devuelve `(nombre) => true` si ese nombre de primer nivel NO debe entrar.
 */
export function vetoDeCarpeta(fichas, { esAdmin = false } = {}) {
  if (esAdmin) return () => false;
  const propios = new Set();
  const ajenos = new Set();
  const soloAdmin = new Set();
  for (const f of fichas || []) {
    const nombres = nombresDeFicha(f.doc);
    for (const n of soloAdminDeFicha(f.doc)) soloAdmin.add(n);
    if (f.propia) for (const n of nombres) propios.add(n);
    else if (!f.visible) for (const n of nombres) ajenos.add(n);
  }
  return (nombre) => {
    const k = clave(nombre);
    if (soloAdmin.has(k)) return true;
    return ajenos.has(k) && !propios.has(k);
  };
}

/** ¿Es `nombre` un adjunto inventariado de la ficha? (para `?adjunto=` de quien no es administrador). */
export function esAdjuntoDeFicha(d, nombre) {
  const k = clave(nombre);
  return (d?.adjuntos || []).some((a) => a?.nombre && clave(a.nombre) === k);
}

/**
 * Un nombre como argumento de bsdtar en modo creación: «@x» lo leería como un ARCHIVO cuyo contenido añadir y «-x»
 * como una opción. Con «./» delante es solo una ruta.
 */
export function argBsdtar(nombre) {
  const n = String(nombre);
  return /^[-@]/.test(n) ? './' + n : n;
}

/** Los sidecars, que son una copia del registro (progreso de lectura, ubicación, inventario de lo «solo admin»). */
export const ES_SIDECAR_DESCARGA = (n) => n === 'registro.json' || n === 'registro.marc.xml';

/** Argumentos de bsdtar que dejan fuera los sidecars A CUALQUIER NIVEL (comprobado: «--exclude registro.json»
 *  casa también «a/b/registro.json»; los nombres son literales, sin caracteres de patrón). */
export const EXCLUIR_SIDECARS_BSDTAR = ['--exclude', 'registro.json', '--exclude', 'registro.marc.xml'];

async function leerCarpetaPorDefecto(abs) {
  const ents = await readdir(abs, { withFileTypes: true }).catch(() => []);
  return ents.map((e) => ({ nombre: e.name, dir: e.isDirectory() }));
}

/**
 * Las entradas (rutas RELATIVAS a `baseDir`, con «/») que pueden entrar en el ZIP de la carpeta de una ficha
 * (encargo 27, AB-4).
 *  · `fichas`: las de la propia carpeta, como para `vetoDeCarpeta` (`{doc, propia, visible}`).
 *  · `anidadas`: las fichas cuya carpeta está POR DEBAJO: `{doc, rel, propia, visible}` con `rel` su ruta relativa
 *    a `baseDir`.
 *  · `sinSidecars`: fuera registro.json/.marc.xml de cualquier nivel recorrido (para las carpetas que entran
 *    enteras, el llamante añade `EXCLUIR_SIDECARS_BSDTAR`).
 *  · `omitirAnidadasPropias`: la subcarpeta de una ficha `propia` no se mete aquí (el ZIP de grupo la mete en la
 *    vuelta de esa ficha; así no sale dos veces).
 * Una carpeta sin fichas anidadas debajo entra ENTERA (un solo argumento para bsdtar, como antes); solo se baja a
 * las que llevan alguna dentro.
 */
export async function entradasDescargables({
  baseDir, fichas, anidadas = [], esAdmin = false, sinSidecars = !esAdmin, omitirAnidadasPropias = false,
  leerCarpeta = leerCarpetaPorDefecto,
}) {
  const porRuta = new Map();
  for (const a of anidadas) {
    const rel = String(a?.rel || '').replace(/^\/+|\/+$/g, '');
    if (!rel) continue;
    const k = clave(rel);
    if (!porRuta.has(k)) porRuta.set(k, []);
    porRuta.get(k).push(a);
  }
  const contieneAnidada = (rel) => {
    const k = clave(rel) + '/';
    for (const r of porRuta.keys()) if (r.startsWith(k)) return true;
    return false;
  };
  const salida = [];

  async function recorrer(rel, veto) {
    const abs = rel ? path.join(baseDir, ...rel.split('/')) : baseDir;
    for (const e of await leerCarpeta(abs)) {
      const n = e.nombre;
      const r = rel ? `${rel}/${n}` : n;
      if (sinSidecars && !e.dir && ES_SIDECAR_DESCARGA(n)) continue;
      if (veto(n)) continue;
      if (e.dir) {
        const aqui = porRuta.get(clave(r));
        if (aqui) {
          if (omitirAnidadasPropias && aqui.some((a) => a.propia)) continue;
          // Nadie de los de esa carpeta se ve: fuera entera (no se baja a mirar).
          if (!esAdmin && !aqui.some((a) => a.propia || a.visible)) continue;
          await recorrer(r, vetoDeCarpeta(aqui.map((a) => ({ doc: a.doc, propia: !!a.propia, visible: !!a.visible })), { esAdmin }));
          continue;
        }
        // Lleva una ficha anidada más abajo: se recorre (lo que no es de nadie no tiene veto propio).
        if (contieneAnidada(r)) { await recorrer(r, () => false); continue; }
      }
      salida.push(r);
    }
  }

  await recorrer('', vetoDeCarpeta(fichas, { esAdmin }));
  return salida;
}
