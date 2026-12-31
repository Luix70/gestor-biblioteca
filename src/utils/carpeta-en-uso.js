/**
 * ¿OTRO DOCUMENTO VIVE EN ESTA CARPETA O DENTRO DE ELLA? Antes de mandar a la Papelera la carpeta de un documento
 * (borrarlo, reprocesarlo, fundirlo con otra versión, quitarlo por duplicado) hay que saberlo: si otro apunta a la
 * misma carpeta, o a una SUBCARPETA suya (carpetas anidadas: 118 el 7-oct, «Historia de Iberia Vieja»…), reciclarla
 * se llevaría los ficheros del otro. Antes solo se miraba la misma carpeta, no las de dentro.
 *
 * Consumidores: utils/reproceso.js, utils/fusionar-versiones.js, integridad.js (duplicados por hash).
 */
const escaparRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** El primer documento (distinto de `exceptoIds`) cuya carpeta es `rutaBase` o cuelga de ella, o null. */
export async function otroDocEnCarpeta(db, rutaBase, exceptoIds = []) {
  // Sin barras finales (encargo 27): «/recursos/x/» y «/recursos/x» son la MISMA carpeta. Sin esto, la ficha que se
  // retiraba con la barra no veía a la que se quedaba sin ella, y su carpeta —la del único ejemplar— se reciclaba.
  const base = String(rutaBase || '').replace(/\/+$/, '');
  if (!base) return null;
  const fuera = (Array.isArray(exceptoIds) ? exceptoIds : [exceptoIds]).filter(Boolean);
  return db.collection('biblioteca').findOne({
    _id: { $nin: fuera },
    // `^base/` cubre también «base/» (la misma con barra) y todas las de dentro.
    $or: [{ ruta_base: base }, { ruta_base: { $regex: `^${escaparRegex(base)}/` } }],
  }, { projection: { _id: 1, titulo: 1, ruta_base: 1 } });
}
