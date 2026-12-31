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
 * Módulo PURO (sin BD): api-panel le pasa las fichas ya leídas y lo que cada una deja ver.
 */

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
  const base = String(d?.ruta_base || '').replace(/\/+$/, '');
  const s = new Set();
  const poner = (n) => { if (n && !/[\\/]/.test(n)) s.add(clave(n)); };
  poner(d?.nombre_archivo);
  for (const v of d?.versiones || []) poner(v?.nombre_archivo);
  for (const a of d?.adjuntos || []) poner(a?.nombre);
  if (base) {
    for (const lista of [d?.audios, d?.textos]) for (const x of lista || []) poner(primerSegmentoBajo(base, x?.ruta));
    for (const img of [d?.portada, ...(d?.imagenes || [])]) poner(primerSegmentoBajo(base, typeof img === 'string' ? img : img?.ruta || img?.url));
  }
  return s;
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
