/**
 * UTILIDADES DEL INBOX — operaciones MANUALES de preparación, antes de ingerir.
 *
 * El vigilante ya sabe expandir, aplanar y limpiar… pero lo hace AUTOMÁTICAMENTE y según sus heurísticas. Con
 * una descarga compleja (enciclopedias de grabados, colecciones de miles de ficheros) a veces quieres dejar el
 * árbol normalizado TÚ, a mano, y que el vigilante se encuentre algo simple. Eso es lo que hay aquí.
 *
 * LA REGLA QUE LO SOSTIENE: estas utilidades llaman a las MISMAS funciones que usa el vigilante
 * (`listarComprimido`, `extraerArchivoComic`, `entradasQueFaltan`, `reciclar`) y SCOUT (`primeraParte`/`partesDe`,
 * `expandirComprimido` para los comprimidos por volúmenes). No hay una segunda implementación «manual» que pueda
 * divergir de la automática — que es el fallo que ha causado casi todos los problemas de este proyecto.
 *
 * TODAS admiten PREVISUALIZAR antes de aplicar (`ejecutar:false`), porque con «propagar a subcarpetas» un solo
 * clic puede tocar cientos de elementos, y nadie debería descubrir eso después. El ensayo dice QUÉ tocaría
 * (`elementos`), no solo cuántos, y al aplanar con «propagar» lo calcula sobre un modelo del árbol que cambia nivel a
 * nivel igual que el real (encargo 23 de BiblioLud, X-9).
 * Y todas son NO DESTRUCTIVAS salvo «eliminar»: lo que se retira va a la Papelera. Lo que la Papelera no acepta se
 * queda donde estaba, y se dice (X-6): cada acción cuenta solo lo que de verdad hizo.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { extraerArchivoComic as extraerComprimido, listarComprimido, ficherosDelListado, entradasQueFaltan } from './extraer-archivo.js';
import { primeraParte, partesDe, expandirComprimido as expandirPorVolumenes, multiparteIncompleto } from './scout-expandir.js';
import { reciclar, reciclarCarpeta } from './papelera.js';
import { escribirZipStore, tamanoZipStore } from './zip-store.js';
import { NOMBRE_GUIA, leerGuiaDetallada, escribirGuia } from './guia-ingesta.js';

export const OPERACIONES = ['expandir', 'expandir-aqui', 'aplanar', 'limpiar', 'comprimir', 'renombrar', 'papelera', 'eliminar'];
/** Las que DESTRUYEN (o retiran) por decisión explícita del usuario: el llamante exige contraseña de admin. */
export const OPERACIONES_PELIGROSAS = ['papelera', 'eliminar'];

// Basura conocida que «limpiar» retira: metadatos del sistema y restos de descarga que nunca son contenido. Por
// NOMBRE EXACTO para lo del sistema (como Integridad, encargo 21: «@algo.pdf» no es basura de DSM).
const RE_DSM = /^@(eaDir|SynoEAStream|SynoResource|tmp)$|@Syno(EAStream|Resource)$/;
const ES_BASURA = (n) =>
    RE_DSM.test(n) || n === '#recycle' || n === '.DS_Store' || n === 'Thumbs.db' || n === 'desktop.ini'
    || /\.(url|nfo|sfv|md5|torrent)$/i.test(n)
    || /^(torrent downloaded from|tracked_by_|downloaded from)/i.test(n);
// Lo que «aplanar» NO sube ni cuenta (X-4): cualquier carpeta de sistema «@…» (miniaturas de DSM), la papelera de
// red, y las cachés de Windows/Mac. Si subieran, las miniaturas acabarían sueltas entre los libros.
const ES_SISTEMA = (n) => n.startsWith('@') || n === '#recycle' || n === '.DS_Store' || n === 'Thumbs.db' || n === 'desktop.ini';
const ES_CONTENEDOR = (n) => /\.(zip|rar|7z|iso|tar|tgz|tbz2?|txz)$|\.tar\.(gz|bz2|xz)$/i.test(n);
// Partes de un comprimido por volúmenes que no acaban como un comprimido («X.r00», «X.7z.002», «X.z01»).
const ES_PARTE = (n) => /\.r\d{2}$|\.(7z|zip|rar|tar)\.\d{1,3}$|\.z\d{2}$/i.test(n);
const ignorar = (n) => n.startsWith('.') && n !== '.DS_Store';   // marcadores propios (.ruta_fija…)

const existe = (p) => fs.access(p).then(() => true).catch(() => false);
const MAX_ELEMENTOS = 500;   // lista de `elementos` por acción; más allá, solo el número (`elementos_mas`)

/** Nombre libre en `dir` (evita pisar: añade « (2)», « (3)»…). NUNCA sobrescribe. */
async function nombreLibre(dir, nombre) {
    const ext = path.extname(nombre), base = path.basename(nombre, ext);
    let destino = path.join(dir, nombre);
    for (let i = 2; await existe(destino); i++) destino = path.join(dir, `${base} (${i})${ext}`);
    return destino;
}

/** Recorre un árbol y devuelve {dirs, files} (rutas absolutas). `propagar:false` = solo el primer nivel. */
async function recorrer(raiz, propagar, nivel = 8) {
    const dirs = [], files = [];
    async function rec(d, n) {
        if (n < 0) return;
        let ents;
        try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            if (ignorar(e.name)) continue;
            const p = path.join(d, e.name);
            if (e.isDirectory()) { dirs.push(p); if (propagar) await rec(p, n - 1); }
            else files.push(p);
        }
    }
    await rec(raiz, propagar ? nivel : 0);
    return { dirs, files };
}

/** Recorta una lista de rutas a MAX_ELEMENTOS y dice cuántas quedaron fuera. */
function listaDeElementos(rutas) {
    const out = { elementos: rutas.slice(0, MAX_ELEMENTOS) };
    if (rutas.length > MAX_ELEMENTOS) out.elementos_mas = rutas.length - MAX_ELEMENTOS;
    return out;
}

/**
 * Ejecuta (o PREVISUALIZA) una utilidad sobre las carpetas/ficheros indicados.
 * @param {object} o
 * @param {string} o.operacion   una de OPERACIONES
 * @param {string[]} o.absolutas rutas ABSOLUTAS ya validadas por el llamante (dentro del Inbox, ninguna el Inbox mismo
 *                               ni una dentro de otra)
 * @param {boolean} o.propagar   aplicar también dentro de las subcarpetas
 * @param {boolean} o.ejecutar   false = solo informa de lo que haría
 * @returns {Promise<{ok, operacion, ejecutar, acciones: [{ruta, hecho, detalle, error?, elementos?, …}], resumen}>}
 */
export async function utilidadInbox({ operacion, absolutas = [], propagar = false, ejecutar = false, extra = {} }) {
    if (!OPERACIONES.includes(operacion)) return { ok: false, motivo: `operación desconocida: ${operacion}` };
    const acciones = [];
    // `mas` = campos añadidos a la acción (elementos, no_movidos…): la forma de siempre {ruta, hecho, detalle, error?}
    // no cambia.
    const anota = (ruta, hecho, detalle, error, mas) => acciones.push({ ruta, hecho, detalle, ...(error ? { error } : {}), ...(mas || {}) });

    for (const abs of absolutas) {
        const st = await fs.lstat(abs).catch(() => null);
        if (!st) { anota(abs, false, 'no existe'); continue; }
        try {
            if (operacion === 'expandir') await opExpandir(abs, st, propagar, ejecutar, anota, false);
            else if (operacion === 'expandir-aqui') await opExpandir(abs, st, propagar, ejecutar, anota, true);
            else if (operacion === 'renombrar') await opRenombrar(abs, st, ejecutar, anota, extra);
            else if (operacion === 'aplanar') await opAplanar(abs, st, propagar, ejecutar, anota, extra);
            else if (operacion === 'limpiar') await opLimpiar(abs, st, propagar, ejecutar, anota);
            else if (operacion === 'comprimir') await opComprimir(abs, st, ejecutar, anota);
            else if (operacion === 'papelera') await opRetirar(abs, st, ejecutar, anota, false);
            else if (operacion === 'eliminar') await opRetirar(abs, st, ejecutar, anota, true);
        } catch (e) { anota(abs, false, 'falló', e.message); }
    }
    const hechas = acciones.filter((a) => a.hecho).length;
    return { ok: true, operacion, ejecutar, acciones, resumen: { total: acciones.length, hechas, fallidas: acciones.length - hechas } };
}

/**
 * Lleva a la Papelera y COMPRUEBA que se fue (X-6): `reciclar`/`reciclarCarpeta` devuelven null cuando conservan el
 * original (Papelera inaccesible, copia incompleta), y antes nadie lo miraba. Devuelve true si ya no está.
 */
async function aLaPapelera(ruta, etiqueta) {
    const st = await fs.lstat(ruta).catch(() => null);
    if (!st) return true;
    if (st.isDirectory()) await reciclarCarpeta(ruta, etiqueta);
    else await reciclar([ruta], etiqueta);
    return !(await existe(ruta));
}

// ── expandir: cada contenedor se abre en su sitio; el original va a la Papelera SOLO tras verificar ──────────
/**
 * Encargo 23 de BiblioLud (X-5, 31-dic): antes se extraía con bsdtar y, si acababa con 0, el original iba a la
 * Papelera sin mirar lo extraído; y cada «.partN.rar» se abría por su lado (el que no fallaba, a la Papelera), y con
 * «x.rar» + «x.r00…» solo el primero, dejando los demás sueltos. Ahora, como el vigilante (`expandirUno`):
 *   · se LISTA antes (si ni el índice se lee, está dañado o incompleto y no se toca);
 *   · se extrae a un temporal oculto y se comprueba que CADA entrada listada salió (`entradasQueFaltan`);
 *   · un comprimido por volúmenes se trata como UNO (todas sus partes juntas, por la primera; las demás no se abren
 *     por su lado), si le faltan partes no se abre, y tras verificar van TODAS a la Papelera;
 *   · un zip partido al estilo «.z01» no se puede abrir aquí: se dice y no se toca.
 */
async function opExpandir(abs, st, propagar, ejecutar, anota, aqui) {
    const candidatos = [];
    if (st.isFile()) candidatos.push(abs);
    else if (st.isDirectory()) {
        const { files } = await recorrer(abs, propagar);
        candidatos.push(...files);
    }
    const objetivos = candidatos.filter((f) => ES_CONTENEDOR(path.basename(f)) || ES_PARTE(path.basename(f)));
    if (!objetivos.length) { anota(abs, false, 'no hay comprimidos que expandir'); return; }

    // Agrupar por comprimido: cada parte se reduce a su PRIMERA parte, una sola vez.
    const hechos = new Set();
    for (const f of objetivos) {
        const dir = path.dirname(f), nombre = path.basename(f);
        const hermanos = await fs.readdir(dir).catch(() => [nombre]);
        const unidad = unidadDeComprimido(nombre, hermanos);
        if (!unidad) continue;
        const clave = path.join(dir, unidad.primera || nombre);
        if (hechos.has(clave)) continue;
        hechos.add(clave);
        if (unidad.motivo) { anota(clave, false, unidad.motivo); continue; }
        if (unidad.partes.length > 1) await expandirVolumenes(dir, unidad, ejecutar, anota, aqui, hermanos);
        else await expandirSimple(path.join(dir, unidad.primera), ejecutar, anota, aqui);
    }
}

/**
 * Qué comprimido es `nombre` entre sus `hermanos`: { primera, partes } o { primera, motivo } si no se puede abrir
 * aquí, o null si no es un comprimido. Las imágenes de disco (.iso) y los .tar.* no tienen volúmenes.
 */
function unidadDeComprimido(nombre, hermanos) {
    const bajo = nombre.toLowerCase();
    // Zip partido al estilo «x.zip + x.z01, x.z02…» (spanned): ni bsdtar ni unar lo leen.
    const baseZip = bajo.endsWith('.zip') ? bajo.slice(0, -4) : (/\.z\d{2}$/i.test(bajo) ? bajo.slice(0, -4) : null);
    if (baseZip !== null && hermanos.some((h) => h.toLowerCase().startsWith(baseZip + '.z') && /\.z\d{2}$/i.test(h))) {
        const primera = hermanos.find((h) => h.toLowerCase() === baseZip + '.zip') || nombre;
        return { primera, motivo: 'zip partido en volúmenes (.z01, .z02…): no se puede abrir aquí; únelo en el PC (o ábrelo allí) y deja el resultado' };
    }
    if (/\.(iso)$/i.test(bajo) || /\.(tar|tgz|tbz2?|txz)$|\.tar\.(gz|bz2|xz)$/i.test(bajo)) return { primera: nombre, partes: [nombre] };
    const p = primeraParte(nombre, hermanos);
    if (p) {
        const partes = p.multiparte ? partesDe(nombre, hermanos) : [nombre];
        return { primera: nombre, partes: partes.length ? partes : [nombre], tipo: p.tipo, partido: !!p.partido };
    }
    // ¿Es una parte que no es la primera? Se busca entre los hermanos la primera a la que pertenece.
    for (const h of hermanos) {
        const ph = primeraParte(h, hermanos);
        if (!ph?.multiparte) continue;
        const partes = partesDe(h, hermanos);
        if (partes.includes(nombre)) return { primera: h, partes, tipo: ph.tipo, partido: !!ph.partido };
    }
    // Una parte sin su primera.
    if (ES_PARTE(nombre) || /part0*\d+\.rar$/i.test(nombre)) return { primera: nombre, motivo: 'es una parte de un comprimido por volúmenes y falta la primera: no se abre' };
    return null;
}

/** ¿Se está copiando aún? (modificado hace menos de un minuto): no se abre a medias. */
async function aMedioCopiar(rutas) {
    for (const r of rutas) {
        const s = await fs.stat(r).catch(() => null);
        if (!s || Date.now() - s.mtimeMs < 60 * 1000) return true;
    }
    return false;
}

/** Si la Papelera no acepta el original, se aparta con un nombre oculto: si no, el vigilante lo volvería a abrir. */
async function apartarYaExpandido(ruta) {
    if (!(await existe(ruta))) return null;
    const oculto = path.join(path.dirname(ruta), `.ya-expandido - ${path.basename(ruta)}`);
    await fs.rename(ruta, oculto).catch(() => {});
    return path.basename(oculto);
}

/** Coloca lo extraído (`raiz`, carpeta) suelto en `dir` (AQUÍ) o como carpeta `base`. Devuelve {detalle, fallidos}. */
async function colocarExtraido(raiz, dir, base, aqui) {
    if (!aqui) {
        const destino = await nombreLibre(dir, base);
        await fs.rename(raiz, destino);
        return { detalle: `expandido en «${path.basename(destino)}»`, fallidos: [] };
    }
    // AQUÍ: el contenido va suelto a la carpeta que contiene el comprimido, resolviendo colisiones con « (2)» — nunca
    // se pisa un fichero que ya estuviera.
    let n = 0;
    const fallidos = [];
    for (const nombre of await fs.readdir(raiz)) {
        try { await fs.rename(path.join(raiz, nombre), await nombreLibre(dir, nombre)); n++; }
        catch (e) { fallidos.push({ ruta: path.join(raiz, nombre), motivo: e.message }); }
    }
    return { detalle: `${n} elemento(s) expandidos aquí`, fallidos };
}

async function expandirSimple(zip, ejecutar, anota, aqui) {
    const dir = path.dirname(zip), nombre = path.basename(zip);
    const base = nombre.replace(/\.tar\.(gz|bz2|xz)$|\.[^.]+$/i, '') || 'archivo';
    let entradas;
    try { entradas = await listarComprimido(zip); }
    catch (e) { anota(zip, false, 'no se puede leer ni su índice (¿dañado o incompleto?): no se toca', e.message); return; }
    const nFicheros = ficherosDelListado(entradas).length;
    if (!ejecutar) {
        anota(zip, true, aqui ? 'se expandiría AQUÍ (contenido suelto)' : `se expandiría en «${base}»`, null, { ficheros: nFicheros });
        return;
    }
    if (await aMedioCopiar([zip])) { anota(zip, false, 'aún se está copiando: espera un minuto'); return; }
    const tmp = path.join(dir, `.expand-${Date.now()}`);
    try {
        await fs.mkdir(tmp, { recursive: true });
        await extraerComprimido(zip, tmp);
        // Verificación: CADA entrada que lista el comprimido está en lo extraído (con lsar los nombres no son fiables:
        // basta con que haya salido algo, como en el vigilante).
        if (entradas.por === 'bsdtar') {
            const faltan = await entradasQueFaltan(tmp, entradas);
            if (faltan.length) throw new Error(`extracción incompleta: faltan ${faltan.length} de ${nFicheros} (p. ej. «${faltan[0]}»)`);
        }
        const top = (await fs.readdir(tmp, { withFileTypes: true })).filter((d) => !ignorar(d.name));
        if (!top.length) throw new Error('no salió ningún fichero');
        // Un único directorio dentro → se promociona su contenido (evita «X/X/…»).
        const raiz = (top.length === 1 && top[0].isDirectory()) ? path.join(tmp, top[0].name) : tmp;
        const { detalle, fallidos } = await colocarExtraido(raiz, dir, base, aqui);
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        if (fallidos.length) {
            // Algo no se pudo colocar: el original se queda (no se retira lo que no está entero fuera).
            anota(zip, false, `${detalle}; ${fallidos.length} no se pudieron colocar — el comprimido se conserva`, null, { no_movidos: fallidos });
            return;
        }
        const fuera = await aLaPapelera(zip, 'utilidad-expandir');
        const oculto = fuera ? null : await apartarYaExpandido(zip);
        anota(zip, true, detalle, null, fuera ? { original: 'papelera' }
            : { original: 'conservado', aviso: `la Papelera no aceptó el original: queda al lado como «${oculto}» (oculto, para que no se vuelva a abrir)` });
    } catch (e) {
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        anota(zip, false, 'no se pudo expandir', e.message);
    }
}

async function expandirVolumenes(dir, unidad, ejecutar, anota, aqui, hermanos) {
    const primera = path.join(dir, unidad.primera);
    const rutasPartes = unidad.partes.map((n) => path.join(dir, n));
    const base = (primeraParte(unidad.primera, hermanos)?.base) || unidad.primera.replace(/\.[^.]+$/, '');
    const incompleto = await multiparteIncompleto(dir, unidad.partes);
    if (incompleto) { anota(primera, false, `comprimido por volúmenes incompleto: ${incompleto} — no se abre`, null, { partes: rutasPartes }); return; }
    if (!ejecutar) {
        anota(primera, true, aqui ? `se expandiría AQUÍ (contenido suelto; ${unidad.partes.length} partes)` : `se expandiría en «${base}» (${unidad.partes.length} partes)`, null, { partes: rutasPartes });
        return;
    }
    if (await aMedioCopiar(rutasPartes)) { anota(primera, false, 'alguna parte aún se está copiando: espera un minuto'); return; }
    // El motor de SCOUT: junta un partido (.7z.001…), abre los RAR con UnRAR/unar, verifica lo listado y coloca.
    const r = await expandirPorVolumenes(dir, unidad.primera, hermanos, { conservarPartes: true });
    if (!r.ok) { anota(primera, false, 'no se pudo expandir', r.motivo, { partes: rutasPartes }); return; }
    let detalle = `expandido en «${path.basename(r.resultado)}» (${unidad.partes.length} partes, ${r.ficheros} fichero(s))`;
    if (aqui) {
        const st = await fs.stat(r.resultado).catch(() => null);
        if (st?.isDirectory()) {
            const c = await colocarExtraido(r.resultado, dir, base, true);
            await fs.rmdir(r.resultado).catch(() => {});
            detalle = `${c.detalle} (${unidad.partes.length} partes)`;
            if (c.fallidos.length) {
                anota(primera, false, `${detalle}; ${c.fallidos.length} no se pudieron colocar — las partes se conservan`, null, { no_movidos: c.fallidos });
                return;
            }
        } else detalle = `${r.ficheros} elemento(s) expandidos aquí (${unidad.partes.length} partes)`;
    }
    const conservadas = [];
    for (const parte of rutasPartes) {
        if (!(await aLaPapelera(parte, 'utilidad-expandir'))) conservadas.push(await apartarYaExpandido(parte));
    }
    anota(primera, true, detalle, null, {
        partes: rutasPartes,
        original: conservadas.length ? 'conservado' : 'papelera',
        ...(conservadas.length ? { aviso: `la Papelera no aceptó ${conservadas.length} parte(s): quedan al lado con nombre oculto («.ya-expandido - …»)` } : {}),
    });
}

// ── aplanar: el contenido sube un nivel, resolviendo colisiones (jamás se pisa nada) ────────────────────────
/**
 * Encargo 23 de BiblioLud (X-4, X-6, X-9, 31-dic):
 *   · NO se sube el `_guia.json` de una subcarpeta: arriba pasaría a mandar sobre todo (un «omitir» dejaría sin
 *     catalogar lo demás) o quedaría «_guia (2).json». Una subcarpeta CON guía no se aplana, y se dice (`con_guia`):
 *     sus ficheros dejarían de obedecerla. Quita la guía o decide tú.
 *   · Las carpetas de sistema («@eaDir» de DSM, «#recycle») no se suben ni cuentan. Con «solo carpetas de un único
 *     fichero», tampoco cuentan la guía ni esas carpetas al decidir si es «única».
 *   · Un `rename` que falla ya no se cuenta como movido: va a `no_movidos` con su motivo.
 *   · El ENSAYO dice qué subiría (`elementos`) y, con «propagar», lo calcula sobre un MODELO en memoria del árbol que
 *     cambia nivel a nivel igual que el real: antes contaba sobre el árbol de antes, y al hacerlo cada nivel ya había
 *     cambiado. El mismo algoritmo recorre el modelo (ensayo) o el disco (ejecución).
 * El texto del detalle no cambia: «subiría N elemento(s)» / «N elemento(s) subidos un nivel».
 */
async function opAplanar(abs, st, propagar, ejecutar, anota, extra = {}) {
    if (!st.isDirectory()) { anota(abs, false, 'aplanar solo aplica a carpetas'); return; }
    const ad = ejecutar ? adaptadorDisco() : await adaptadorModelo(abs);
    if (!ad) { anota(abs, false, 'la carpeta es demasiado grande para ensayar el aplanado (más de 200.000 elementos)'); return; }

    // Las subcarpetas se aplanan de DENTRO hacia FUERA (las más hondas primero): si no, al mover una carpeta padre
    // se arrastran las hijas sin procesar y el resultado depende del orden.
    const objetivos = [abs];
    if (propagar) {
        const dirs = await subcarpetasDe(ad, abs, 8);
        objetivos.unshift(...dirs.sort((a, b) => b.split(path.sep).length - a.split(path.sep).length));
    }
    for (const dir of objetivos) {
        if (!(await ad.esCarpeta(dir))) continue;
        const hijos = (await ad.hijos(dir)).filter((e) => !ignorar(e.name));
        const subdirs = hijos.filter((e) => e.isDir && !ES_SISTEMA(e.name));
        const candidatas = [], conGuia = [];
        for (const sd of subdirs) {
            const origen = path.join(dir, sd.name);
            const dentro = await ad.hijos(origen);
            const contenido = dentro.filter((e) => !ignorar(e.name) && !ES_SISTEMA(e.name) && e.name !== NOMBRE_GUIA);
            // «solo carpetas de un único fichero»: disuelve los envoltorios de un solo elemento —el patrón que deja
            // extraer cientos de comprimidos: «I02236/I02236.pdf»— y NO toca las carpetas con varios ficheros.
            if (extra.soloUnicas && contenido.length !== 1) continue;
            if (dentro.some((e) => e.name === NOMBRE_GUIA)) { conGuia.push(origen); continue; }
            candidatas.push({ origen, contenido });
        }
        if (!candidatas.length) {
            if (dir === abs || conGuia.length) {
                const motivo = conGuia.length
                    ? 'sus subcarpetas tienen guía: no se aplanan (sus ficheros dejarían de obedecerla; quítales la guía si quieres aplanarlas)'
                    : (extra.soloUnicas ? 'ninguna subcarpeta tiene un único fichero' : 'no tiene subcarpetas que aplanar');
                anota(dir, false, motivo, null, conGuia.length ? { con_guia: conGuia } : null);
            }
            continue;
        }
        let movidos = 0;
        const elementos = [], noMovidos = [];
        for (const { origen, contenido } of candidatas) {
            for (const e of contenido) {
                const desde = path.join(origen, e.name);
                elementos.push(desde);
                try { await ad.mover(desde, dir); movidos++; }   // colisión → « (2)», nunca sobrescribe
                catch (err) { noMovidos.push({ ruta: desde, motivo: err.message }); }
            }
            // La subcarpeta: si quedó vacía, se quita; si solo quedan cosas del sistema o marcas propias (miniaturas
            // de DSM, «.ruta_fija»…), a la Papelera; si queda algo más (lo que no se pudo mover), se conserva.
            await ad.retirarSiSobra(origen);
        }
        const mas = { ...listaDeElementos(elementos), ...(noMovidos.length ? { no_movidos: noMovidos } : {}), ...(conGuia.length ? { con_guia: conGuia } : {}) };
        anota(dir, movidos > 0,
            ejecutar ? `${movidos} elemento(s) subidos un nivel` : `subiría ${movidos} elemento(s)`,
            noMovidos.length ? `${noMovidos.length} no se pudieron mover` : null, mas);
    }
}

/** Subcarpetas de `raiz` hasta `nivel` niveles, sin entrar en las de sistema ni en las ocultas. */
async function subcarpetasDe(ad, raiz, nivel) {
    const out = [];
    async function rec(d, n) {
        if (n < 0) return;
        for (const e of await ad.hijos(d)) {
            if (!e.isDir || ignorar(e.name) || ES_SISTEMA(e.name)) continue;
            const p = path.join(d, e.name);
            out.push(p);
            await rec(p, n - 1);
        }
    }
    await rec(raiz, nivel);
    return out;
}

/** El disco de verdad. */
function adaptadorDisco() {
    return {
        async esCarpeta(d) { return (await fs.stat(d).catch(() => null))?.isDirectory() || false; },
        async hijos(d) {
            const ents = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
            return ents.map((e) => ({ name: e.name, isDir: e.isDirectory() }));
        },
        async mover(desde, dirDestino) {
            const destino = await nombreLibre(dirDestino, path.basename(desde));
            await fs.rename(desde, destino);
            return destino;
        },
        async retirarSiSobra(d) {
            const resto = await fs.readdir(d).catch(() => null);
            if (!resto) return;
            if (!resto.length) { await fs.rmdir(d).catch(() => {}); return; }
            if (resto.every((n) => ES_SISTEMA(n) || ignorar(n))) await reciclarCarpeta(d, 'utilidad-aplanar');
        },
    };
}

/**
 * Un MODELO en memoria del árbol de `raiz` (nombres y si es carpeta), con las mismas operaciones que el disco: el
 * ensayo aplica sobre él el mismo algoritmo y ve cómo cambia cada nivel. null si el árbol es enorme.
 */
async function adaptadorModelo(raiz, maxNodos = 200000) {
    let nodos = 0;
    const nuevo = (isDir) => ({ isDir, hijos: isDir ? new Map() : null });
    const cargar = async (d, nodo) => {
        const ents = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
        for (const e of ents) {
            if (++nodos > maxNodos) return false;
            const h = nuevo(e.isDirectory());
            nodo.hijos.set(e.name, h);
            if (h.isDir && !(await cargar(path.join(d, e.name), h))) return false;
        }
        return true;
    };
    const arbol = nuevo(true);
    if (!(await cargar(raiz, arbol))) return null;
    const raizAbs = path.resolve(raiz);
    const buscar = (p) => {
        const rel = path.relative(raizAbs, path.resolve(p));
        if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
        let n = arbol;
        for (const seg of rel ? rel.split(path.sep) : []) {
            n = n?.hijos?.get(seg);
            if (!n) return null;
        }
        return n;
    };
    const libre = (padre, nombre) => {
        const ext = path.extname(nombre), base = path.basename(nombre, ext);
        let n = nombre;
        for (let i = 2; padre.hijos.has(n); i++) n = `${base} (${i})${ext}`;
        return n;
    };
    return {
        async esCarpeta(d) { return Boolean(buscar(d)?.isDir); },
        async hijos(d) {
            const n = buscar(d);
            return n?.isDir ? [...n.hijos].map(([name, h]) => ({ name, isDir: h.isDir })) : [];
        },
        async mover(desde, dirDestino) {
            const padreOrigen = buscar(path.dirname(desde)), destino = buscar(dirDestino);
            const nodo = padreOrigen?.hijos.get(path.basename(desde));
            if (!nodo || !destino?.isDir) throw new Error('no existe');
            const nombre = libre(destino, path.basename(desde));
            padreOrigen.hijos.delete(path.basename(desde));
            destino.hijos.set(nombre, nodo);
            return path.join(dirDestino, nombre);
        },
        async retirarSiSobra(d) {
            const n = buscar(d), padre = buscar(path.dirname(d));
            if (!n || !padre) return;
            if ([...n.hijos.keys()].every((k) => ES_SISTEMA(k) || ignorar(k))) padre.hijos.delete(path.basename(d));
        },
    };
}

// ── limpiar: basura conocida → PAPELERA (recuperable). No se borra nada aquí ────────────────────────────────
/**
 * Encargo 23 de BiblioLud (X-6, X-9): cuenta solo lo que la Papelera aceptó (`no_retirados` con el resto), dice qué
 * retiraría (`elementos`), no entra en una carpeta que ya es basura (contaba la carpeta y sus ficheros) y deja en paz
 * un fichero de 0 bytes modificado hace menos de LIMPIAR_VACIOS_MIN minutos: puede ser uno que se está empezando a
 * copiar. El texto del detalle no cambia: «se retirarían N elemento(s) a la Papelera» / «N elemento(s) a la Papelera».
 */
async function opLimpiar(abs, st, propagar, ejecutar, anota) {
    const recienteMs = Number(process.env.LIMPIAR_VACIOS_MIN || 10) * 60 * 1000;
    const esVacioViejo = (s) => s && s.isFile() && s.size === 0 && Date.now() - s.mtimeMs >= recienteMs;
    const basura = [];
    let vaciosRecientes = 0;
    if (st.isFile()) {
        if (ES_BASURA(path.basename(abs)) || esVacioViejo(st)) basura.push(abs);
    } else {
        const rec = async (d, n) => {
            if (n < 0) return;
            let ents;
            try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
                if (ignorar(e.name)) continue;
                const p = path.join(d, e.name);
                if (ES_BASURA(e.name)) { basura.push(p); continue; }   // una carpeta basura entera, sin entrar
                if (e.isDirectory()) { if (propagar) await rec(p, n - 1); continue; }
                // Ficheros de 0 bytes: restos de descargas fallidas, nunca contenido… salvo uno que se está copiando.
                const s = await fs.stat(p).catch(() => null);
                if (esVacioViejo(s)) basura.push(p);
                else if (s?.isFile() && s.size === 0) vaciosRecientes++;
            }
        };
        await rec(abs, propagar ? 8 : 0);
    }
    const notaRecientes = vaciosRecientes ? { vacios_recientes: vaciosRecientes } : {};
    if (!basura.length) { anota(abs, false, 'no se ha encontrado basura', null, notaRecientes); return; }
    if (!ejecutar) { anota(abs, true, `se retirarían ${basura.length} elemento(s) a la Papelera`, null, { ...listaDeElementos(basura), ...notaRecientes }); return; }

    let n = 0;
    const hechos = [], noRetirados = [];
    for (const b of basura) {
        if (await aLaPapelera(b, 'utilidad-limpiar')) { n++; hechos.push(b); }
        else noRetirados.push({ ruta: b, motivo: 'la Papelera no lo aceptó: sigue en su sitio' });
    }
    anota(abs, n > 0, `${n} elemento(s) a la Papelera`, noRetirados.length ? `${noRetirados.length} no se pudieron retirar` : null,
        { ...listaDeElementos(hechos), ...(noRetirados.length ? { no_retirados: noRetirados } : {}), ...notaRecientes });
}

// ── comprimir: una carpeta pasa a ser UN .zip a su lado (para que viaje como bloque) ────────────────────────
/**
 * Encargo 23 de BiblioLud (X-3, X-6, 31-dic):
 *   · Se escribe EN STREAMING (utils/zip-store.js, STORE, 1 MB de memoria): adm-zip montaba el zip entero en memoria
 *     y lo releía entero, y el contenedor tiene 700 MB.
 *   · Entra TODO lo de la carpeta, a cualquier profundidad, también lo que empieza por punto (antes ni los ocultos ni
 *     lo que pasara de 8 niveles iban al zip… y sí a la Papelera con la carpeta). Un enlace simbólico → se niega.
 *   · Tope COMPRIMIR_MAX_BYTES y espacio en disco comprobados ANTES de escribir.
 *   · Se escribe con nombre oculto y se renombra al acabar (el vigilante no ve un zip a medias).
 *   · Si la Papelera no acepta la carpeta, se deshace el zip (no quedan las dos cosas) y se dice.
 *   · El zip se MARCA en la guía de su carpeta como «software» (se guarda intacto, un registro): si no, el vigilante lo
 *     volvería a abrir. No se marca si esa guía no se puede leer, o si la carpeta ya es una unidad (libro + material,
 *     intacta…), donde el zip viaja dentro de ella; se dice en `marca`.
 */
async function opComprimir(abs, st, ejecutar, anota) {
    if (!st.isDirectory()) { anota(abs, false, 'comprimir solo aplica a carpetas'); return; }
    const padre = path.dirname(abs), nombre = path.basename(abs);
    let contenido;
    try { contenido = await todoBajo(abs); }
    catch (e) { anota(abs, false, 'no se puede comprimir', e.message); return; }
    const ficheros = contenido.filter((e) => !e.carpeta);
    if (!ficheros.length) { anota(abs, false, 'la carpeta está vacía'); return; }
    const bytes = tamanoZipStore(contenido);
    const tope = Number(process.env.COMPRIMIR_MAX_BYTES || 3 * 1024 ** 3);
    const gb = (b) => `${(b / 1024 ** 3).toFixed(2)} GB`;
    if (bytes > tope) { anota(abs, false, `demasiado grande para comprimir aquí (${gb(bytes)}; el tope es ${gb(tope)})`, null, { bytes }); return; }
    const libre = await espacioLibre(padre);
    const necesita = Math.ceil(bytes * 1.05) + 256 * 1024 ** 2;
    if (libre != null && libre < necesita) { anota(abs, false, `no hay espacio en disco (necesita ~${gb(necesita)}, quedan ${gb(libre)})`, null, { bytes }); return; }
    if (!ejecutar) { anota(abs, true, `se comprimiría en «${nombre}.zip» (${ficheros.length} ficheros)`, null, { bytes }); return; }

    const destino = await nombreLibre(padre, nombre + '.zip');
    const temporal = path.join(padre, `.comprimiendo-${Date.now()}-${path.basename(destino)}`);
    const r = await escribirZipStore(contenido, temporal);
    if (!r.ok) { anota(abs, false, 'no se pudo comprimir', r.motivo); return; }
    try { await fs.rename(temporal, destino); }
    catch (e) { await fs.rm(temporal, { force: true }).catch(() => {}); anota(abs, false, 'no se pudo comprimir', e.message); return; }
    if (!(await aLaPapelera(abs, 'utilidad-comprimir'))) {
        // Las dos cosas a la vez no: el zip se deshace y la carpeta sigue como estaba.
        await fs.rm(destino, { force: true }).catch(() => {});
        anota(abs, false, 'la Papelera no aceptó la carpeta: se deshace el zip y la carpeta sigue como estaba');
        return;
    }
    const marca = await marcarZipIntacto(padre, path.basename(destino));
    anota(abs, true, `comprimida en «${path.basename(destino)}» (${ficheros.length} ficheros)`, null, { zip: destino, bytes: r.bytes, marca });
}

/** Todo lo que hay bajo `raiz` (ficheros y carpetas vacías), sin filtrar y a cualquier profundidad. */
async function todoBajo(raiz) {
    const out = [];
    async function rec(d, rel, nivel) {
        if (nivel > 64) throw new Error('demasiados niveles de carpetas (más de 64)');
        const ents = await fs.readdir(d, { withFileTypes: true });
        if (!ents.length && rel) out.push({ nombre: rel + '/', carpeta: true });
        for (const e of ents) {
            const p = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isSymbolicLink()) throw new Error(`contiene un enlace simbólico («${r}»): no se comprime`);
            if (e.isDirectory()) await rec(p, r, nivel + 1);
            else if (e.isFile()) out.push({ nombre: r, abs: p, bytes: (await fs.stat(p)).size });
            else throw new Error(`contiene algo que no es un fichero ni una carpeta («${r}»)`);
        }
    }
    await rec(raiz, '', 0);
    return out;
}

/** Bytes libres en el disco de `dir`, o null si no se puede saber. */
async function espacioLibre(dir) {
    if (typeof fs.statfs !== 'function') return null;
    try { const s = await fs.statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

// Guías cuya carpeta ya es UNA cosa: un zip dentro viaja con ella, no se marca aparte.
const ACCIONES_UNIDAD = ['libro-material', 'intacta', 'software', 'omitir', 'audiolibro', 'coleccion-audiolibros', 'transmedia', 'empaquetar', 'desglose', 'obra'];

/** Marca `zip` en la guía de `dir` como «software» (intacto). Devuelve qué pasó, para la respuesta. */
async function marcarZipIntacto(dir, zip) {
    const actual = await leerGuiaDetallada(dir);
    if (actual.existe && !actual.guia) return `sin marcar: la guía de la carpeta ${actual.error}; el vigilante lo abriría (márcalo en el Inspector)`;
    const guia = actual.guia || {};
    if (ACCIONES_UNIDAD.includes(guia.accion)) return `sin marcar: su carpeta es una unidad («${guia.accion}») y el zip viaja dentro de ella`;
    try {
        await escribirGuia(dir, { ...guia, archivos: { ...(guia.archivos || {}), [zip]: { accion: 'software' } } });
        return 'software';
    } catch (e) {
        return `sin marcar: ${e.message}`;
    }
}

// ── renombrar: uno a uno, o BUSCAR-Y-REEMPLAZAR sobre varios ────────────────────────────────────────────────
/**
 * Dos modos, según lo que mande el cliente en `extra`:
 *   · {nuevo:'…'}      → renombra ESE elemento (solo tiene sentido con uno seleccionado).
 *   · {de:'…', a:'…'}  → sustituye un texto en el nombre de TODOS los seleccionados. Es lo que sirve para
 *                        limpiar la basura de los release groups («[Team Nanban][TPB]», «(gnv64)»…) de golpe.
 * La sustitución es LITERAL (split/join), no una expresión regular: el usuario escribe «[TPB]» y eso es lo que
 * se busca, sin que los corchetes signifiquen otra cosa ni se pueda colar un patrón que reviente.
 * NUNCA sobrescribe: si el nombre resultante ya existe, se añade « (2)».
 */
async function opRenombrar(abs, st, ejecutar, anota, extra = {}) {
    const dir = path.dirname(abs), actual = path.basename(abs);
    let destinoNombre = null;

    if (typeof extra.nuevo === 'string' && extra.nuevo.trim()) destinoNombre = extra.nuevo.trim();
    else if (typeof extra.de === 'string' && extra.de) {
        if (!actual.includes(extra.de)) { anota(abs, false, `no contiene «${extra.de}»`); return; }
        destinoNombre = actual.split(extra.de).join(String(extra.a ?? '')).trim();
    } else { anota(abs, false, 'falta el nombre nuevo (o el texto a sustituir)'); return; }

    // Un nombre no puede llevar separadores ni «..»: renombrar NO es mover a otra carpeta.
    const SEP = String.fromCharCode(92);   // «\» sin escribirlo literal (este entorno lo corrompe)
    if (!destinoNombre || destinoNombre.includes('/') || destinoNombre.includes(SEP) || destinoNombre === '.' || destinoNombre === '..') {
        anota(abs, false, 'nombre no válido'); return;
    }
    if (destinoNombre === actual) { anota(abs, false, 'el nombre no cambia'); return; }
    if (!ejecutar) { anota(abs, true, `«${actual}» → «${destinoNombre}»`); return; }
    try {
        const destino = await nombreLibre(dir, destinoNombre);
        await fs.rename(abs, destino);
        anota(abs, true, `«${actual}» → «${path.basename(destino)}»`);
    } catch (e) { anota(abs, false, 'no se pudo renombrar', e.message); }
}

// ── papelera / eliminar: retirar lo seleccionado ────────────────────────────────────────────────────────────
/**
 * Dos operaciones con la MISMA mecánica y consecuencias muy distintas:
 *   · papelera → va a la Papelera. Recuperable. Es la que debería usarse casi siempre.
 *   · eliminar → BORRADO DIRECTO, sin Papelera. NO tiene vuelta atrás.
 *
 * `eliminar` existe porque el usuario lo pidió explícitamente, pero es el único punto de todo el sistema donde
 * un error no se puede deshacer — y con selección múltiple un clic se lleva mucho. Por eso el llamante exige
 * CONTRASEÑA de administrador, no acepta la carpeta de entrada entera ni una ruta dentro de otra (encargo 23, X-2), y
 * la previsualización dice cuántos ficheros hay dentro de cada cosa: borrar una carpeta «vacía» y borrar una con 4.000
 * láminas se parecen demasiado en un listado.
 * Solo se cuenta lo hecho (X-6): si la Papelera no lo acepta, o el borrado deja algo, se dice.
 */
async function opRetirar(abs, st, ejecutar, anota, definitivo) {
    // Cuántos ficheros hay ahí dentro: el dato que evita un borrado a ciegas.
    let n = 1;
    if (st.isDirectory()) {
        const { files } = await recorrer(abs, true);
        n = files.length;
    }
    const que = st.isDirectory() ? `carpeta con ${n} fichero(s)` : 'fichero';
    if (!ejecutar) {
        anota(abs, true, definitivo ? `se ELIMINARÍA (${que}) — SIN Papelera, irreversible` : `iría a la Papelera (${que})`);
        return;
    }
    try {
        if (definitivo) {
            await fs.rm(abs, { recursive: true, force: true });
            if (await existe(abs)) { anota(abs, false, 'no se pudo eliminar entero: queda parte en su sitio'); return; }
            anota(abs, true, `ELIMINADO (${que})`);
        } else if (await aLaPapelera(abs, 'utilidad-papelera')) {
            anota(abs, true, st.isDirectory() ? `a la Papelera (${que})` : 'a la Papelera');
        } else {
            anota(abs, false, 'la Papelera no lo aceptó: sigue en su sitio');
        }
    } catch (e) { anota(abs, false, 'no se pudo retirar', e.message); }
}
