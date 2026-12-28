// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// FILTRO NSFW DE DOCUMENTOS — la ÚNICA regla de «qué ficha queda oculta» para quien no puede ver material para
// adultos (un invitado sin permiso NSFW). Antes la aplicaba solo `/catalogo` (api-panel·condicionNsfwDocs) y
// otras lecturas que enseñan títulos y portadas no: las fichas de autor, editorial, obra y colección, la serie
// completa, las estanterías… (revisión externa, punto 9, 28-dic). Ahora todas pasan por aquí.
//
// LA REGLA: un documento está oculto si está marcado `nsfw`, o si pertenece a una OBRA o a una COLECCIÓN marcada
// `nsfw` (la marca del padre se hereda hacia abajo aunque el doc no la lleve: `/obras/:id/nsfw` la propaga, pero
// un tomo que llega después a una obra marcada no siempre la recibe).
//
// QUIÉN la sufre lo decide api-panel (`ocultarNsfw(sesión)`: nunca el admin; un invitado salvo permiso). Aquí
// solo está la parte de base de datos, para que los módulos de utils (gestion-autores, serie-completa…) reciban
// las condiciones ya calculadas y no tengan que saber nada de sesiones:
//   · `condiciones` = array de condiciones Mongo a AND-ear, o null = no ocultar nada (así lo pasa la ruta).
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Condiciones Mongo que dejan fuera los documentos ocultos (marca propia, o de su obra/colección).
 * Devuelve un ARRAY (nunca vacío: al menos la marca propia), para AND-earlo con `conCondiciones`.
 */
export async function condicionesNsfw(db) {
  const [obras, colecciones] = await Promise.all([
    db.collection('obras').find({ nsfw: true }, { projection: { _id: 1 } }).toArray(),
    db.collection('colecciones').find({ nsfw: true }, { projection: { _id: 1 } }).toArray(),
  ]);
  const cond = [{ nsfw: { $ne: true } }];
  if (obras.length) cond.push({ obra: { $nin: obras.map((o) => o._id) } });
  if (colecciones.length) cond.push({ coleccion: { $nin: colecciones.map((c) => c._id) } });
  return cond;
}

/**
 * El filtro dado con las condiciones NSFW añadidas (AND). Sin condiciones (null/[]) devuelve el MISMO filtro:
 * así el admin hace exactamente la consulta de siempre.
 */
export function conCondiciones(filtro, condiciones) {
  if (!Array.isArray(condiciones) || !condiciones.length) return filtro;
  return { $and: [filtro, ...condiciones] };
}

/**
 * ¿Cuántos documentos de este filtro quedan ocultos por las condiciones? (0 sin condiciones.) Para que un
 * contador guardado (tomos presentes de una obra, números de una colección) no delate lo que no se enseña.
 */
export async function cuantosOcultos(db, filtro, condiciones) {
  if (!Array.isArray(condiciones) || !condiciones.length) return 0;
  const [todos, visibles] = await Promise.all([
    db.collection('biblioteca').countDocuments(filtro),
    db.collection('biblioteca').countDocuments(conCondiciones(filtro, condiciones)),
  ]);
  return Math.max(0, todos - visibles);
}

/**
 * ¿Está oculto ESTE documento? (marca propia, o de su obra/colección.) Para las rutas de UNA ficha, que ya
 * tienen el doc leído: `doc` necesita `nsfw`, `obra` y `coleccion`.
 */
export async function docOcultoPorNsfw(db, doc) {
  if (!doc) return false;
  if (doc.nsfw) return true;
  if (doc.obra && (await db.collection('obras').findOne({ _id: doc.obra }, { projection: { nsfw: 1 } }))?.nsfw) return true;
  if (doc.coleccion && (await db.collection('colecciones').findOne({ _id: doc.coleccion }, { projection: { nsfw: 1 } }))?.nsfw) return true;
  return false;
}
