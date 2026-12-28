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

// ── TÍTULO = AUTOR QUE LA REGLA NO VE: corroborar con la OBRA DEL AUTOR en el Fichero (28-dic) ───────────────────────
//
// «Leonard Cottrell - Realms of Gold A Journey in Search of The Mycenaeans.djvu» quedó con el título «Leonard Cottrell»
// y el autor «Leonard Cottrell»: el nombre no trae ninguna señal fuerte de título (ni [Retail], ni «Título. Subtítulo»,
// ni firma), así que `ladoDeAutores` no se atreve a decir que va el autor delante — con razón: «Mobile Communications
// Engineering - Theory and Applications» tiene la misma forma. Y sin ISBN (o con uno de otro libro) no hay autoridad
// que lo desmienta. Medido el 28-dic: 63 fichas con el título igual a lo de delante del guion Y a uno de sus autores.
//
// La prueba que faltaba es el Fichero: si tiene una obra de ESE autor cuyo título es lo de detrás del guion, el nombre
// era «Autor - Título». La ficha ya dice que lo de delante es su autor (el título repite a un autor suyo), así que el
// Fichero solo tiene que decir DÓNDE acaba el título y empieza el subtítulo. Sin esa confirmación no se toca nada: unas
// 12 de las 63 tienen bien el título y lo que está mal es el AUTOR («Numerical Recipes in C - The Art Of Scientific
// Computing (2002) WW»: autor «Numerical Recipes in C»), y eso no es esto.
//
// Gemelos: la ingesta (servicio-ingesta, antes de identificar la edición: con el título bueno la encuentra) y
// `scripts/reparar-titulo-autor.js` (lo ya catalogado).

const sinAcentosMin = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const tieneAcentos = (s) => /[\u00C0-\u024F]/.test(String(s || ''));
const PARTICULAS = new Set(['de', 'del', 'la', 'le', 'van', 'von', 'der', 'den', 'da', 'di', 'du', 'y', 'e', 'and', 'et', 'al']);

/**
 * Palabras de un nombre de persona, sin repetir y sin acentos, cifras, partículas ni lo que va entre paréntesis:
 * «Gardner, Martin, (1914-2010)» → [gardner, martin]; «Burnett, Charles (Charles S.F.)» → [burnett, charles].
 */
function palabrasPersona(nombre) {
    const limpio = sinAcentosMin(nombre).replace(/\([^()]*\)|\[[^\]]*\]/g, ' ');
    return [...new Set((limpio.match(/[a-z]+/g) || []).filter((w) => !PARTICULAS.has(w)))];
}

/**
 * ¿Es la misma persona? Comparten un apellido (palabra de 3+ letras) y las demás palabras del nombre más corto están
 * en el otro o son su inicial: «David W. Mccullough» = «David Willis McCullough», «Rafe Crespigny» = «Rafe de
 * Crespigny», «Zukav, Gary» = «Gary Zukav». Más estricta que `autor-basura·mismaPersonaLaxa` (una palabra común):
 * aquí un falso «es la misma» cambiaría un título. El más largo no puede llevar más de 2 palabras de más (un
 * coautor, una marca «S0»): si no, «Josephus, Flavius» «estaba» en «The Complete Works of Flavius Josephus».
 */
export function mismaPersonaFichero(a, b) {
    const A = palabrasPersona(a), B = palabrasPersona(b);
    if (!A.length || !B.length) return false;
    if (Math.abs(A.length - B.length) > 2) return false;
    if (!A.some((w) => w.length >= 3 && B.includes(w))) return false;
    const [corta, larga] = A.length <= B.length ? [A, B] : [B, A];
    const iniciales = new Set(larga.map((w) => w[0]));
    return corta.every((w) => larga.includes(w) || (w.length === 1 && iniciales.has(w))
        || larga.some((l) => l.length === 1 && l === w[0]));
}

/** Lo de delante y lo de detrás del primer « - » del nombre (sin extensión). */
function trozosDelNombre(nombreFichero) {
    const base = String(nombreFichero || '').replace(/\.[a-z0-9]{1,5}$/i, '');
    const i = base.indexOf(' - ');
    return i > 0 ? { a: base.slice(0, i).trim(), b: base.slice(i + 3).trim() } : null;
}

/**
 * El texto del TÍTULO dentro de lo de detrás del guion: hasta otro « - »/« -- » (detrás suele ir el autor o la web del
 * ripeo: «… -- Barbara Bradley -- ( WeLib.org )»), sin los grupos finales («(Cambridge, 2003)», «[Retail]») ni la marca
 * «WW» de ciertos ripeos. « ~ » separa el subtítulo («Moving Places ~ A Life at the Movies»).
 */
function textoDelTitulo(b) {
    let t = String(b || '').split(new RegExp('\\s+-{1,2}\\s+'))[0];
    const RE_GRUPO_FINAL = new RegExp('\\s*[\\[(][^\\])]*[\\])]\\s*$');
    for (let k = 0; k < 4 && RE_GRUPO_FINAL.test(t); k++) t = t.replace(RE_GRUPO_FINAL, '');
    return t.replace(/\s+WW$/, '').replace(/_\s/g, ': ').replace(/[\s._]+$/, '').trim();
}

const comparable = (t) => tituloComparable(t).replace(/^(the|a|an|el|la|los|las|lo|le|les|der|die|das|il|un|una|une)\s+/, '');
const conCuerpo = (t) => t.split(' ').length >= 2 || t.length >= 6;
const limpiarBorde = (t) => String(t || '').replace(/\s+/g, ' ').replace(/[\s:;,/.]+$/, '').trim();

/**
 * ¿La ficha tiene como título a su propio autor, que además va delante del guion del nombre? (La condición de las 63.)
 * `nombresAutores` = nombres de sus autores (strings). Un título con palabras que no lleva un nombre de persona
 * («The Complete Works of Flavius Josephus»: ahí el «autor» guardado era el propio título) no es el caso.
 */
const RE_NO_ES_PERSONA = /(?:^|\s)(?:the|of|for|on|in|to|with|from|by|an|el|los|las|les|des|der|die|das|und|works|complete|obras|libro|book)(?=\s|$)/i;
export function tituloEsAutorDeLaFicha(doc, nombresAutores = []) {
    const trozos = trozosDelNombre(doc?.nombre_archivo);
    if (!trozos || !doc?.titulo || !/\p{L}{2,}/u.test(textoDelTitulo(trozos.b))) return false;
    if (RE_NO_ES_PERSONA.test(sinAcentosMin(doc.titulo).replace(/[^a-z0-9]+/g, ' '))) return false;
    // Un autor, o la LISTA entera («S0 Phillip Burrows and Mark Foster» = «Phillip Burrows» + «Mark Foster»).
    const clave = (s) => palabrasPersona(s).sort().join(' ');
    const t = clave(doc.titulo);
    if (!t.includes(' ') || t !== clave(trozos.a)) return false;
    return nombresAutores.some((n) => mismaPersonaFichero(n, doc.titulo))
        || (nombresAutores.length > 1 && mismaPersonaFichero(nombresAutores.join(' '), doc.titulo));
}

/**
 * Puro: entre las filas del Fichero (obras del autor que se parecen al título del nombre), la que confirma «A es el
 * autor de B», y el título y subtítulo que hay que poner. null si ninguna lo confirma.
 *   · el autor de la fila es A (`mismaPersonaFichero`);
 *   · su título es lo de detrás del guion, o su comienzo (lo que sigue es el subtítulo), o el nombre lo trae recortado
 *     («La danza de los maestros» → «La danza de los maestros de Wu Li», solo con 3+ palabras);
 *   · gana la fila que separa título y subtítulo (si no, «Realms Of Gold A Journey In Search Of The Mycenaeans» entero
 *     sería el título) y, a igualdad, la de título más largo.
 * El texto sale del NOMBRE del fichero cuando dice lo mismo y no pierde tildes («Realms of Gold»); si no, del Fichero
 * («Miscelánea matemática», que el nombre trae sin tildes). El SUBTÍTULO, solo el que trae el nombre: el del Fichero es
 * de ESA edición («Romeo and Juliet» : «Romeo I Julia», «The Dead of Jericho» : «AUDIO BOOK», «The Big Sleep» : «A
 * Film Adaptation Directed by Howard Hawks» salieron así en el seco del 28-dic). Y un título de UNA palabra que el
 * nombre une con un punto a lo siguiente es «Sophocles: Philoctetes», no «Sophocles» (Companions to Greek and Roman
 * Tragedy).
 */
export function decidirTituloPorObraDelAutor(doc, filas = []) {
    const trozos = trozosDelNombre(doc?.nombre_archivo);
    if (!trozos) return null;
    const autor = trozos.a;
    const textoB = textoDelTitulo(trozos.b);
    const Bc = comparable(textoB);
    if (!Bc) return null;
    const palabrasB = textoB.split(/\s+/);

    let mejor = null;
    for (const f of filas || []) {
        const autoresFila = f.autores || [];
        if (!autoresFila.some((x) => mismaPersonaFichero(x, autor))
            && !(autoresFila.length > 1 && mismaPersonaFichero(autoresFila.join(' '), autor))) continue;
        const [principalCrudo, ...restoTitulo] = String(f.titulo || '').split(/\s*:\s+|\s+\/\s+/);
        const principal = limpiarBorde(principalCrudo);
        const T = comparable(principal);
        if (!T || T === comparable(autor)) continue;
        const subFila = limpiarBorde(f.subtitulo || restoTitulo.join(': '));
        let dentro = Bc === T || (conCuerpo(T) && Bc.startsWith(T + ' '));         // el título acaba dentro del nombre
        // …pero no a media frase: si en el nombre lo que sigue empieza en minúscula y sin separador («Cecil B. DeMille
        // ad American Culture ~ The Silent Era»), el título del nombre sigue y esa fila no es su título.
        if (dentro && Bc !== T) {
            const n = T.split(' ').length;
            const crudo = palabrasB.slice(0, n).join(' ');
            const siguiente = palabrasB[n] || '';
            if (!/[.:;,~]$/.test(crudo) && !/^[~:\-–—(]/.test(siguiente) && /^\p{Ll}/u.test(siguiente)) dentro = false;
        }
        const recortado = !dentro && Bc.split(' ').length >= 3 && Bc.length >= 15 && T.startsWith(Bc + ' ');
        const conSub = !!subFila && (Bc === comparable(`${principal} ${subFila}`) || Bc.startsWith(comparable(`${principal} ${subFila}`)));
        if (!dentro && !recortado && !conSub) continue;
        const puntos = (subFila ? 2 : 0) + (dentro ? 1 : 0);
        if (!mejor || puntos > mejor.puntos || (puntos === mejor.puntos && T.length > mejor.T.length)) {
            mejor = { f, principal, subFila, T, puntos, dentro };
        }
    }
    if (!mejor) return null;

    // Título: el trozo del nombre que dice lo mismo (sus mayúsculas), salvo que el Fichero tenga tildes que el nombre no.
    let titulo = mejor.principal, resto = '', conPunto = false;
    if (mejor.dentro) {
        for (let n = 1; n <= palabrasB.length; n++) {
            const crudo = palabrasB.slice(0, n).join(' ');
            const trozo = limpiarBorde(crudo);
            if (comparable(trozo) === mejor.T) {
                if (tieneAcentos(trozo) || !tieneAcentos(mejor.principal)) titulo = trozo;
                conPunto = /\.$/.test(crudo);
                resto = palabrasB.slice(n).join(' ').replace(new RegExp('^[\\s:~.,;–—-]+'), '').trim();
                break;
            }
        }
    }
    titulo = limpiarBorde(titulo);
    if (titulo.length < 2) return null;
    // Subtítulo: SOLO lo que sigue en el nombre del fichero (es la copia que tienes; el del Fichero es de su edición).
    let subtitulo = resto ? limpiarBorde(resto.replace(/\s+~\s+/g, ': ')) : '';
    // «Sophocles. Philoctetes»: una palabra + punto + lo siguiente = un solo título.
    if (subtitulo && conPunto && mejor.T.split(' ').length === 1) { titulo = `${titulo}: ${subtitulo}`; subtitulo = ''; }
    if (subtitulo && subtitulo.split(/\s+/).length < 2) subtitulo = '';
    subtitulo = subtitulo || null;
    return {
        titulo,
        ...(subtitulo ? { subtitulo } : {}),
        fila: { titulo: mejor.f.titulo, autores: mejor.f.autores, isbn: mejor.f.isbn || null },
        motivo: `título «${doc.titulo}» = su autor → «${titulo}» (obra de ${autor} en el Fichero: «${limpiarBorde(mejor.f.titulo)}»)`,
    };
}

/** El apellido con el que preguntar al Fichero: antes de la coma, o la última palabra (o la primera si es una inicial). */
function apellidoParaBuscar(autor) {
    const s = String(autor || '').trim();
    if (s.includes(',')) return s.split(',')[0].trim();
    const w = s.split(/\s+/).filter((x) => /\p{L}{3,}/u.test(x));
    if (!w.length) return '';
    const ultima = s.split(/\s+/).pop();
    return /\p{L}{3,}/u.test(ultima) ? ultima : w[0];   // «Flaherty Joseph E» → «Flaherty»
}

/**
 * Asíncrona: pregunta al Fichero por las obras del autor que empiezan como el título del nombre (con 6, 3 y 2 palabras:
 * el Fichero puede tener el título solo, o con el subtítulo pegado) y decide con `decidirTituloPorObraDelAutor`.
 * @returns {Promise<null|{titulo, subtitulo?, fila, motivo}>} null = no es el caso, o el Fichero no lo confirma
 *          (o no está disponible).
 */
export async function tituloPorObraDelAutor(doc, nombresAutores = [], { buscar = null } = {}) {
    if (!tituloEsAutorDeLaFicha(doc, nombresAutores)) return null;
    const trozos = trozosDelNombre(doc.nombre_archivo);
    const apellido = apellidoParaBuscar(trozos.a);
    if (!apellido) return null;
    const buscarEdiciones = buscar || (await import('./buscador-local.js')).buscarEdicionesEnFichero;
    const principal = textoDelTitulo(trozos.b).split(new RegExp('\\s*(?::|\\s~\\s|\\.\\s|\\s\\()'))[0];
    const palabras = principal.split(/\s+/).filter(Boolean);
    const filas = [], vistas = new Set();
    for (const n of [6, 3, 2]) {
        if (n < palabras.length || n === 6) {
            const r = await buscarEdiciones(palabras.slice(0, n).join(' '), apellido, { limite: 60 });
            if (r === null) return null;                     // Fichero no disponible
            for (const f of r) {
                const k = `${f.isbn}|${f.titulo}`;
                if (!vistas.has(k)) { vistas.add(k); filas.push(f); }
            }
        }
    }
    return decidirTituloPorObraDelAutor(doc, filas);
}
