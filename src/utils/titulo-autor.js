/**
 * TÍTULO = AUTOR: fichas cuyo título es el nombre del autor (22-dic).
 *
 * La ingesta leía «Autor - Título» como «Título - Autor» cuando el nombre no traía firma ePubLibre ni pie de imprenta
 * («Henry Chadwick - East and West. The Making of a Rift in the Church (…).pdf» → título «Henry Chadwick»): medido
 * 2.336 fichas en un mes (1.922 PDF). Además, dos libros distintos del mismo autor con un ISBN mal puesto parecían el
 * mismo libro al fusionar versiones («Carl Sagan» ×5).
 *
 * Gemelos en la ingesta: `parsear-nombre·ladoDeAutores` (el nombre se lee bien) y `titulo-libro·tituloEsElAutor`
 * dentro de `tituloDesmentidoPorNombre` (motor-enriquecimiento: si aun así llega el autor como título y la autoridad
 * por el ISBN del propio fichero trae un título que está en el nombre, manda la autoridad). Este módulo arregla lo ya
 * catalogado: lo usa `scripts/reparar-titulo-autor.js`.
 */
import { parsearNombre, esTituloArtefacto } from './parsear-nombre.js';
import { tituloEsElAutor, tituloEnNombreFichero, tituloComparable, mismoTituloLibro } from './titulo-libro.js';

/** Lo que va detrás del primer « - » del nombre (sin extensión): donde está el título en «Autor - Título». */
function ladoTitulo(nombreFichero) {
    const base = String(nombreFichero || '').replace(/\.[a-z0-9]{1,5}$/i, '');
    const i = base.indexOf(' - ');
    return i > 0 ? base.slice(i + 3) : '';
}

/**
 * ¿Es un autor guardado en realidad un trozo del TÍTULO? (la lectura al revés lo metió como autor: «The Shadow of
 * Sparta [Retail]», «Christian, and Islamic traditions»). Lo es si, comparable, está dentro del lado del título.
 */
export function autorEsTrozoDelTitulo(nombreAutor, nombreFichero) {
    const a = tituloComparable(String(nombreAutor || '').replace(/[[(][^\])]*[\])]/g, ' '));
    const t = ` ${tituloComparable(ladoTitulo(nombreFichero))} `;
    return !!a && a.includes(' ') && t.includes(` ${a} `);
}

/**
 * ¿El título coincide con lo de antes del primer « - » del nombre? No prueba nada por sí solo (en «Título - Autor» es
 * lo normal), pero si además la autoridad por ISBN dice que eso es un AUTOR, sí: se usa para elegir a qué fichas
 * merece la pena consultarle al Fichero.
 */
export function tituloIgualAlPrimerTramo(doc) {
    const base = String(doc?.nombre_archivo || '').replace(/\.[a-z0-9]{1,5}$/i, '');
    const i = base.indexOf(' - ');
    if (i <= 0 || !doc?.titulo) return false;
    const clave = (s) => tituloComparable(String(s).replace(/[,.]/g, ' ')).split(' ').filter(Boolean).sort().join(' ');
    return clave(doc.titulo) === clave(base.slice(0, i));
}

/** ¿La ficha tiene el autor como título? `autoresFiables` = autores de una autoridad (no los de la propia ficha). */
export function tieneTituloAutor(doc, autoresFiables = []) {
    if (!doc?.titulo || !doc?.nombre_archivo) return false;
    return tituloEsElAutor(doc.titulo, { nombreFichero: doc.nombre_archivo, autores: autoresFiables });
}

/**
 * Qué cambiar en una ficha con el autor como título. Puro (la autoridad se la pasa quien llama).
 * @param doc            { titulo, subtitulo, nombre_archivo, isbn }
 * @param nombresAutores nombres de sus autores actuales
 * @param autoridad      registro del Fichero por su ISBN ({ titulo, subtitulo, autores }) o null
 * @returns null (no aplica o no se sabe qué poner) | { titulo, subtitulo?, autores?, fuente, motivo }
 */
export function decidirArregloTituloAutor(doc, nombresAutores = [], autoridad = null) {
    // Delatan el título-autor el nombre del fichero y los autores de la AUTORIDAD («Chadwick, Henry» en el Fichero).
    // Los autores guardados en la ficha NO: a veces son el propio título («My numbers, my friends», «The Brontës»),
    // y entonces «título = un autor» no prueba nada. Solo sirven para saber cuáles quitar.
    // Un registro de autoridad con su propio TÍTULO como autor (el Fichero tiene «En busca de la edad de oro» de «En
    // busca de la edad de oro») no prueba nada: ese «autor» no cuenta (23-dic, «Sierra_ Javier» quedó de título).
    const tituloAutoridad = tituloComparable(String(autoridad?.titulo || ''));
    const autoresAutoridad = (autoridad?.autores || []).map(String)
        .filter((a) => !tituloAutoridad || tituloComparable(a) !== tituloAutoridad);
    if (!tieneTituloAutor(doc, autoresAutoridad)) return null;
    const nombre = doc.nombre_archivo;
    let p = parsearNombre(nombre);
    // Confirmado por la autoridad pero el nombre es dudoso para la regla («Henry Chadwick - East and West»): el título
    // es lo de detrás del primer guion y el autor lo de delante.
    if (p.titulo && tituloEsElAutor(p.titulo, { autores: autoresAutoridad })) {
        const base = nombre.replace(/\.[a-z0-9]{1,5}$/i, '');
        const i = base.indexOf(' - ');
        if (i > 0) p = { ...p, titulo: base.slice(i + 3).replace(/\s*[[(][^\])]*[\])]\s*$/g, '').trim(), autores: [base.slice(0, i).trim()] };
    }

    // 1) El título de la AUTORIDAD por su ISBN, si está en el nombre del fichero (dos fuentes que coinciden).
    // 2) Si no, el del NOMBRE leído con la regla nueva (autor delante).
    let titulo = null, subtitulo = null, fuente = null;
    // El título de la autoridad tiene que estar en el LADO DEL TÍTULO del nombre (lo de detrás del primer « - »), no en
    // el nombre entero: «Arthur C. Clarke: The Collected Stories» (el ISBN era de otro libro) «estaba» en «Arthur C.
    // Clarke - La ciudad y las estrellas.pdf» solo por el autor (23-dic, 5 fichas mal arregladas así).
    const ladoDelTitulo = ladoTitulo(nombre) || nombre;
    if (autoridad?.titulo && tituloEnNombreFichero(autoridad.titulo, ladoDelTitulo)
        && !tituloEsElAutor(autoridad.titulo, { nombreFichero: nombre, autores: autoresAutoridad })) {
        titulo = String(autoridad.titulo).trim();
        subtitulo = autoridad.subtitulo ? String(autoridad.subtitulo).trim() : null;
        fuente = 'autoridad';
    } else if (p.titulo && !esTituloArtefacto(p.titulo)
        && !tituloEsElAutor(p.titulo, { nombreFichero: nombre, autores: autoresAutoridad })) {
        // «East and West: The Making of a Rift…» → título y subtítulo.
        const [t, ...resto] = String(p.titulo).split(/:\s+/);
        titulo = t.trim();
        subtitulo = resto.join(': ').trim() || null;
        fuente = 'nombre';
    }
    if (!titulo || titulo.length < 2) return null;

    const out = { titulo, fuente, motivo: `título «${doc.titulo}» = autor → «${titulo}» (${fuente === 'autoridad' ? 'Fichero por ISBN, en el nombre del fichero' : 'nombre del fichero'})` };
    // El subtítulo solo si la ficha no tiene uno que valga («/» es un resto del CIP).
    const subActual = String(doc.subtitulo || '').trim();
    if (subtitulo && (!subActual || subActual.length < 3)) out.subtitulo = subtitulo;

    // AUTORES: los que son un trozo del título salen; si no queda ninguno, los del nombre del fichero (lado del autor).
    const buenos = nombresAutores.filter((a) => !autorEsTrozoDelTitulo(a, nombre));
    const delNombre = (p.autores || []).filter((a) => !autorEsTrozoDelTitulo(a, nombre));
    if (buenos.length !== nombresAutores.length || !nombresAutores.length) {
        const nuevos = buenos.length ? buenos : delNombre;
        if (nuevos.length) out.autores = nuevos;
    }
    return out;
}

/** Título que tenía la ficha ANTES de la reparación del 22-dic (lo guarda su alerta), o null. */
export function tituloAntesDeReparar(doc) {
    const alerta = (doc?.alertas_agente || []).find((x) => /era el autor .*Reparación 22-dic/.test(String(x)));
    const m = alerta && String(alerta).match(/título «(.*?)» = autor → «/);
    return m ? m[1] : null;
}

/**
 * ¿Salió MAL la reparación del 22-dic de esta ficha? (23-dic.) Se repite la decisión partiendo del título que tenía
 * antes, con el lector y el motor ya corregidos:
 *   · si ya no ve «título = autor» («Black Holes and Time Warps, Einstein's Outrageous Legacy - Thorne.djvu» se leía
 *     al revés y quedó con el título «Thorne»), se vuelve al título de antes;
 *   · si decide otro título (el del Fichero no estaba en el lado del título del nombre: «Arthur C. Clarke: The
 *     Collected Stories» en «Arthur C. Clarke - La ciudad y las estrellas.pdf»), se pone ese; y si el Fichero da por
 *     su ISBN un libro con otro título, el ISBN es de otro libro (`isbnSospechoso`).
 * @returns null (estaba bien) | { titulo, subtitulo?, motivo, isbnSospechoso }
 */
export function revisarReparacionTituloAutor(doc, nombresAutores = [], autoridad = null) {
    const antes = tituloAntesDeReparar(doc);
    if (!antes || !doc?.titulo) return null;
    const otra = decidirArregloTituloAutor({ ...doc, titulo: antes }, nombresAutores, autoridad);
    const isbnSospechoso = !!(doc.isbn && autoridad?.titulo && !mismoTituloLibro(autoridad.titulo, otra?.titulo || antes)
        && !tituloEnNombreFichero(autoridad.titulo, ladoTitulo(doc.nombre_archivo) || doc.nombre_archivo));
    if (!otra) {
        // Solo si lo de antes NO tiene forma de persona ni de lista de autores: lleva una palabra gramatical («Black
        // Holes and Time Warps…», «En busca de la edad de oro») o 6+ palabras, y ni «&» ni «;». «Yoshitaka Amano» y
        // «Benson, Sonia & Carnagie, Julie…» eran de verdad el autor (medido 23-dic sobre las 910).
        const pareceTitulo = /\s(?:and|of|the|in|on|for|to|a|de|del|la|las|el|los|en|y|et|le|les|du|des|und|der|die)\s/i.test(` ${antes} `)
            || antes.trim().split(/\s+/).length >= 6;
        if (!pareceTitulo || /[&;]/.test(antes)) return null;
        return { titulo: antes, isbnSospechoso, motivo: `la reparación del 22-dic no procedía (el título «${antes}» no era el autor)` };
    }
    if (mismoTituloLibro(otra.titulo, doc.titulo)) return null;
    // Si el título de ahora ESTÁ entero en el nombre del fichero, salió de ahí y el «arreglo» lo empeoraría
    // («Endangered Species», «Proteome Research»): se deja.
    if (` ${tituloComparable(String(doc.nombre_archivo).replace(/[_]/g, ' '))} `.includes(` ${tituloComparable(doc.titulo)} `)) return null;
    return { titulo: otra.titulo, ...(otra.subtitulo ? { subtitulo: otra.subtitulo } : {}), isbnSospechoso,
        motivo: `la reparación del 22-dic puso «${doc.titulo}»; corregido a «${otra.titulo}» (${otra.fuente === 'autoridad' ? 'Fichero por ISBN' : 'nombre del fichero'})` };
}
