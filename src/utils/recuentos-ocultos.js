/**
 * LO QUE UN INVITADO NO DEBE CONTAR (29-dic, informe de BiblioLud).
 *
 * Los recuentos guardados (`autores.n_libros`, `editoriales.n_libros`, `colecciones.numeros_presentes`) cuentan
 * TODOS los libros, también el material para adultos que el filtro NSFW (utils/filtro-nsfw.js) oculta a un
 * invitado sin permiso. Así, la lista de Autores le enseñaba a un invitado personas cuyos únicos libros no puede ver,
 * con su número de libros.
 *
 * Los documentos ocultos son pocos (269 el 29-dic, de 223 personas y 51 editoriales), así que en vez de guardar un
 * segundo recuento en cada entidad se cuentan aquí —una consulta sobre los ocultos, en caché— y quien enseña la lista
 * los DESCUENTA: el número que se ve es el de libros visibles, y desaparece quien se queda en cero.
 *
 *   ocultosPorEntidad(db, condiciones) → { personas: Map(id → { n_libros, n_como_autor }),
 *                                          editoriales: Map(id → n), colecciones: Map(id → n) }
 * (`condiciones` = las de `condicionesNsfw`; null → mapas vacíos: el admin no descuenta nada.)
 */

const CACHE_MS = (Number(process.env.OCULTOS_CACHE_MIN) || 10) * 60000;
let cache = null;   // { t, promesa }

const VACIO = { personas: new Map(), editoriales: new Map(), colecciones: new Map() };

export async function ocultosPorEntidad(db, condiciones) {
  if (!Array.isArray(condiciones) || !condiciones.length) return VACIO;
  if (cache && Date.now() - cache.t < CACHE_MS) return cache.promesa;
  const promesa = calcular(db, condiciones);
  cache = { t: Date.now(), promesa };
  promesa.catch(() => { cache = null; });   // un fallo no se queda guardado
  return promesa;
}

async function calcular(db, condiciones) {
  // Ocultos = los que NO cumplen las condiciones de visibles.
  const docs = await db.collection('biblioteca')
    .find({ $nor: [{ $and: condiciones }] }, { projection: { autores: 1, contribuciones: 1, editorial: 1, coleccion: 1 } })
    .toArray();
  const personas = new Map(), editoriales = new Map(), colecciones = new Map();
  const sumar = (mapa, id, campo) => {
    const k = String(id);
    if (campo) {
      const v = mapa.get(k) || { n_libros: 0, n_como_autor: 0 };
      v[campo]++;
      mapa.set(k, v);
    } else mapa.set(k, (mapa.get(k) || 0) + 1);
  };
  for (const d of docs) {
    // Cada libro cuenta UNA vez por persona en `n_libros` (autor o colaborador), como recuentos-entidades.js.
    const autores = new Set((d.autores || []).filter(Boolean).map(String));
    const intervienen = new Set([...autores, ...(d.contribuciones || []).map((c) => c?.persona).filter(Boolean).map(String)]);
    for (const p of intervienen) sumar(personas, p, 'n_libros');
    for (const p of autores) sumar(personas, p, 'n_como_autor');
    if (d.editorial) sumar(editoriales, d.editorial);
    if (d.coleccion) sumar(colecciones, d.coleccion);
  }
  return { personas, editoriales, colecciones };
}

/**
 * Ids de las entidades que, descontando lo oculto, se quedan SIN libros: `guardado` = [{ _id, [campo] }] (su
 * recuento guardado), `ocultos` = Map de `ocultosPorEntidad`. Para excluirlas de la lista (`_id: { $nin }`).
 */
export function sinLibrosVisibles(guardado, ocultos, campo = null) {
  return guardado
    .filter((e) => {
      const o = ocultos.get(String(e._id));
      const n = campo ? o?.[campo] || 0 : o || 0;
      return n > 0 && (Number(campo ? e[campo] : e.n_libros) || 0) <= n;
    })
    .map((e) => e._id);
}
