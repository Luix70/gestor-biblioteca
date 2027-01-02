// ── LECTOR DE LOMOS (numeración de una colección a partir de fotos de los cantos) ───────────────────
// Los números de colección se pierden a menudo en la ingesta. Esta utilidad recibe una o varias FOTOS de
// los LOMOS de los libros de una serie, alineados, y con VISIÓN identifica cada lomo (título + número de
// volumen impreso) y su rectángulo (bbox). Luego EMPAREJA cada lomo con un miembro de la colección por
// parecido de título, para proponer una renumeración (y, de paso, recortar el lomo como imagen del doc).
// La visión va por la rotación multi-proveedor de conVision (gratis→pago); es una acción manual del admin.
import { conVision, extraerJSON } from './vision.js';

const PROMPT_LOMOS = `Analiza esta foto de los LOMOS (cantos) de varios libros de una MISMA colección/serie, colocados en fila.
Identifica CADA lomo por separado, en ORDEN de lectura (de izquierda a derecha si están de pie uno junto a otro; de arriba abajo si están apilados en horizontal).
Para cada lomo devuelve un objeto con:
- "orden": posición 1..N en la fila.
- "titulo": el título del libro tal como se lee en el lomo (une los saltos de línea en un solo texto).
- "autor": autor si aparece en el lomo (o "").
- "numero": SOLO el número de volumen/tomo/colección impreso en el lomo (dígitos). Si el lomo NO muestra número, deja "".
- "texto": todo el texto legible del lomo (por si el título no basta para identificarlo).
- "bbox": el rectángulo que ocupa ese lomo en la imagen, en FRACCIONES 0..1: {"x":borde_izq,"y":borde_sup,"w":ancho,"h":alto}.
Responde EXCLUSIVAMENTE con JSON: {"lomos":[{...}]}. No inventes números: si no ves un número impreso, "numero":"".`;

// Normaliza un bbox devuelto por la IA a fracciones 0..1 {x,y,w,h}. Tolera escalas 0..1, 0..100 y 0..1000
// (Gemini suele dar 0..1000) y recorta a los límites de la imagen. Devuelve null si no es utilizable.
function normBbox(b) {
    if (!b || typeof b !== 'object') return null;
    const arr = [b.x, b.y, b.w, b.h].map(Number);
    if (arr.some((v) => !Number.isFinite(v))) return null;
    let [x, y, w, h] = arr;
    const mx = Math.max(x, y, w, h);
    const escala = mx > 1.5 ? (mx > 101 ? 1000 : 100) : 1;
    x /= escala; y /= escala; w /= escala; h /= escala;
    x = Math.min(Math.max(x, 0), 1);
    y = Math.min(Math.max(y, 0), 1);
    w = Math.min(Math.max(w, 0), 1 - x);
    h = Math.min(Math.max(h, 0), 1 - y);
    if (w <= 0.005 || h <= 0.005) return null;
    return { x, y, w, h };
}

/**
 * Lee los lomos de UNA imagen con visión.
 * @param {{base64:string, mimeType?:string}} imagen
 * @returns {Promise<Array<{orden:number,titulo:string,autor:string,numero:string,texto:string,bbox:object|null}>>}
 */
export async function leerLomosImagen(imagen) {
    const txt = await conVision({ prompt: PROMPT_LOMOS, imagenes: [imagen] });
    const j = extraerJSON(txt);
    // Una respuesta que no es JSON es un FALLO de la lectura, no «no hay lomos» (encargo 24, Y-8): se lanza, y la
    // ruta lo cuenta en `fallidos` con su motivo.
    if (!j) throw new Error('la visión no devolvió una respuesta legible (no es JSON)');
    const lomos = Array.isArray(j.lomos) ? j.lomos : [];
    return lomos
        .map((l, i) => ({
            orden: Number.isFinite(+l.orden) ? +l.orden : i + 1,
            titulo: String(l.titulo || '').replace(/\s+/g, ' ').trim(),
            autor: String(l.autor || '').trim(),
            numero: String(l.numero || '').replace(/[^0-9]/g, ''),
            texto: String(l.texto || '').replace(/\s+/g, ' ').trim(),
            bbox: normBbox(l.bbox),
        }))
        .filter((l) => l.titulo || l.numero || l.texto);
}

const PROMPT_RECORTADOS = `Te paso VARIAS imágenes; cada una es el LOMO (canto) de UN libro de una misma colección, ya recortado y en orden.
Para CADA imagen, en el MISMO orden, devuelve un objeto con:
- "titulo": el título del libro tal como se lee en el lomo (une saltos de línea).
- "autor": autor si aparece (o "").
- "numero": SOLO el número de volumen/colección impreso en el lomo (dígitos; "" si no hay).
- "texto": todo el texto legible del lomo.
Responde EXCLUSIVAMENTE con JSON {"lomos":[{...}]} con EXACTAMENTE una entrada por imagen, en orden. No inventes números.`;

/**
 * Lee lomos ya RECORTADOS por el navegador (una imagen = un lomo aislado y enderezado). UNA sola llamada de
 * visión con todas las imágenes en orden → una lectura por imagen (sin bbox: la imagen ya ES el recorte).
 * @param {Array<{base64:string, mimeType?:string}>} imagenes  en orden
 * @returns {Promise<Array<{titulo,autor,numero,texto,fallo?}>>}  misma longitud/orden que `imagenes` (rellena
 *   huecos). `fallo` (texto) marca el lomo que NO se leyó: su lote falló, o la respuesta no traía su entrada
 *   (encargo 24, Y-8: antes salía vacío, igual que un lomo sin texto, y no se sabía cuál).
 */
const LOTE_RECORTADOS = 10; // imágenes por llamada: más allá, algunos modelos truncan el array de salida
export async function leerLomosRecortados(imagenes) {
    // soloGemini: leer TÍTULOS y NÚMEROS con exactitud es como leer un código de barras — Groq/OpenRouter
    // (free) confunden el texto (y peor si va rotado) y devuelven arrays incompletos. Gemini (free→paid)
    // sigue mejor «una entrada por imagen» y es más preciso en OCR. Se trocea en lotes para que ni el modelo
    // ni el límite de imágenes por petición trunquen la respuesta en colecciones grandes.
    const norm = (l = {}) => ({
        titulo: String(l.titulo || '').replace(/\s+/g, ' ').trim(),
        autor: String(l.autor || '').trim(),
        numero: String(l.numero || '').replace(/[^0-9]/g, ''),
        texto: String(l.texto || '').replace(/\s+/g, ' ').trim(),
    });
    const salida = [];
    for (let off = 0; off < imagenes.length; off += LOTE_RECORTADOS) {
        const lote = imagenes.slice(off, off + LOTE_RECORTADOS);
        let arr = [];
        let falloLote = null;
        try {
            const txt = await conVision({ prompt: PROMPT_RECORTADOS, imagenes: lote, soloGemini: true });
            const j = extraerJSON(txt);
            if (!j) falloLote = 'la visión no devolvió una respuesta legible (no es JSON)';
            else arr = Array.isArray(j.lomos) ? j.lomos : [];
        } catch (e) {
            falloLote = String(e?.message || e).slice(0, 300);
            console.warn(`   ↻ lomos (recortados): lote ${off / LOTE_RECORTADOS + 1} falló (${falloLote}).`);
        }
        for (let i = 0; i < lote.length; i++) {
            if (falloLote) salida.push({ ...norm(), fallo: falloLote });
            // La respuesta llegó pero sin entrada para esta imagen (el modelo acortó la lista): tampoco se leyó.
            else if (!arr[i] || typeof arr[i] !== 'object') salida.push({ ...norm(), fallo: 'la visión no devolvió lectura para este lomo' });
            else salida.push(norm(arr[i]));
        }
    }
    return salida;
}

// ── Emparejado lomo ↔ miembro de la colección por parecido de título (solape de tokens) ──────────────
const RE_DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g'); // marcas combinantes tras normalizar a NFD
function normT(s) {
    return String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(RE_DIACRITICOS, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
const PALABRAS_VACIAS = new Set(['de', 'la', 'el', 'los', 'las', 'un', 'una', 'y', 'o', 'en', 'del', 'al', 'the', 'of', 'and', 'a', 'to', 'vol', 'tomo', 'volumen', 'parte']);
function tokens(s) {
    return new Set(normT(s).split(' ').filter((w) => w.length > 2 && !PALABRAS_VACIAS.has(w)));
}
// Parecido F1 (media armónica de precisión y cobertura de tokens): penaliza el DESAJUSTE de tamaño, así un
// título largo del lomo NO casa al 100% con un miembro corto que sea subconjunto (p. ej. «La cruz azul y
// otros cuentos» vs el miembro «Cuentos»), pero sí tolera que el lomo lleve algo menos de texto que el
// título completo. F1(A,B) = 2·|A∩B| / (|A|+|B|).
function parecido(a, b) {
    return parecidoConjuntos(tokens(a), tokens(b));
}
function parecidoConjuntos(A, B) {
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const t of A) if (B.has(t)) inter++;
    return (2 * inter) / (A.size + B.size);
}

// ── El NÚMERO de tomo (encargo 24, Y-11) ──────────────────────────────────────────────────────────────
// `tokens` quita las palabras de 1-2 letras y «tomo», «vol»…: justo lo que distingue «Historia de España,
// tomo 1» de «…, tomo 3». Así los tres tomos parecían el MISMO libro (F1 = 1) y el emparejado los repartía
// al azar con confianza 100. Ahora el número cuenta aparte: el del lomo contra el del libro.
const ROMANOS = { i: 1, v: 5, x: 10, l: 50, c: 100 };
// Solo un romano BIEN FORMADO (hasta CCCXCIX): «civil», «vil» o «lic» no son números.
const RE_ROMANO_VALIDO = /^(?=[ivxlc])c{0,3}(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/;
function romanoANumero(s) {
    const t = String(s || '').toLowerCase();
    if (!RE_ROMANO_VALIDO.test(t)) return null;
    let total = 0;
    for (let i = 0; i < t.length; i++) {
        const v = ROMANOS[t[i]], sig = ROMANOS[t[i + 1]] || 0;
        total += v < sig ? -v : v;
    }
    return total > 0 && total < 400 ? total : null;
}
// Número de tomo escrito en un título: «tomo 3», «Vol. III», «volumen 2», «libro 4», «parte 1», «nº 12», «#5»,
// o un número suelto al FINAL («Historia de España 3»). Un año (4 cifras) no es un tomo.
const RE_TOMO_EN_TITULO = new RegExp(
    '(?:\\b(?:tomo|t|vol|volumen|volume|libro|book|parte|part|n|no|num|numero|número)\\.?\\s*º?\\s*|#\\s*)' +
    '(\\d{1,3}|[ivxlc]{1,7})\\b', 'i');
// Al final, los romanos solo en mayúsculas y sin L/C («Vitamina C» no es el tomo 100).
const RE_NUMERO_FINAL = /(?:^|[\s,.:;(–-])(\d{1,3}|[IVX]{1,6})\s*\)?\s*$/;
export function numeroEnTitulo(titulo) {
    const t = String(titulo || '').trim();
    if (!t) return null;
    const m = RE_TOMO_EN_TITULO.exec(t) || RE_NUMERO_FINAL.exec(t);
    if (!m) return null;
    const bruto = m[1];
    const n = /^\d+$/.test(bruto) ? parseInt(bruto, 10) : romanoANumero(bruto);
    return Number.isFinite(n) && n > 0 ? n : null;
}
// Número del LOMO: el impreso que leyó la visión, o el que va en su título.
function numeroDeLomo(l) {
    const n = parseInt(l?.numero, 10);
    if (Number.isFinite(n) && n > 0) return n;
    return numeroEnTitulo(l?.titulo);
}
// Número del LIBRO: su tomo (`volumen_numero`), el de su título y — solo si se pide — el de la colección.
// La numeración POR lomos de una colección viene a CORREGIR `coleccion_numero`: ahí no sirve de prueba.
function numeroDeMiembro(m, usarNumeroColeccion) {
    const v = parseInt(m?.volumen_numero, 10);
    if (Number.isFinite(v) && v > 0) return v;
    const t = numeroEnTitulo(m?.titulo);
    if (t) return t;
    if (usarNumeroColeccion) {
        const c = parseInt(m?.coleccion_numero, 10);
        if (Number.isFinite(c) && c > 0) return c;
    }
    return null;
}

// Ajuste por número sobre el parecido de título: el mismo número sube un poco (desempata tomos de título
// igual), uno distinto lo hunde a la mitad (un título idéntico con otro número es OTRO tomo). Sin número en
// uno de los dos lados, no cambia nada. Y SOLO entre libros que tienen un GEMELO (otro con las mismas palabras
// de título): es ahí donde el número decide; en una colección de títulos distintos el nº del lomo es el de la
// colección y compararlo con un número que el título lleve por otra razón («Catch-22») solo estorbaría.
const BONO_MISMO_NUMERO = 0.15;
const FACTOR_OTRO_NUMERO = 0.5;
// Si el segundo mejor libro para un lomo queda a menos de esto del elegido, la elección es una moneda al aire.
const MARGEN_AMBIGUO = 0.05;
// Confianza máxima de un emparejamiento ambiguo: por debajo de 60, para que el cliente lo trate como dudoso.
export const CONFIANZA_MAX_AMBIGUO = 59;

/**
 * Empareja greedy: calcula el parecido de cada (lomo, miembro), ordena de mayor a menor y asigna cada par
 * si ambos siguen libres y superan el umbral. Cada miembro y cada lomo se usan UNA vez. Se compara el
 * TÍTULO leído del lomo (limpio) con el del miembro; solo si el título viene vacío se recurre al `texto`
 * suelto (que arrastra ruido del lomo: BORGES · BIBLIOTECA PERSONAL · autor…, y hundiría el F1).
 * El NÚMERO (del lomo y del libro) ajusta el parecido (Y-11), y cada asignación lleva `ambiguo` cuando otro
 * libro le quedaba igual de cerca: tomos de título idéntico sin número que los separe.
 * @param {Array} lomos  salida de leerLomos* (con un campo `img` añadido por el llamador)
 * @param {Array<{_id, titulo, volumen_numero?, coleccion_numero?}>} miembros
 * @param {number} umbral  parecido mínimo para aceptar el emparejamiento (0..1)
 * @param {{usarNumeroColeccion?: boolean}} opciones  true en la estantería (ordenar), false en la colección
 *   (numerar: el número de colección es lo que se está corrigiendo)
 * @returns {{asignacion: Map<number,{mi:number, s:number, ambiguo:boolean, numero:'igual'|'distinto'|null}>,
 *   lomoUsado: Set<number>, miembroUsado: Set<number>}}
 */
export function emparejarLomos(lomos, miembros, umbral = 0.3, { usarNumeroColeccion = false } = {}) {
    const numMiembro = miembros.map((m) => numeroDeMiembro(m, usarNumeroColeccion));
    const tokMiembro = miembros.map((m) => tokens(m.titulo));
    // Gemelos: misma CLAVE de palabras (ordenadas). Barato incluso con los 3.000 libros de una estantería.
    const claves = tokMiembro.map((t) => [...t].sort().join(' '));
    const porClave = new Map();
    for (const k of claves) if (k) porClave.set(k, (porClave.get(k) || 0) + 1);
    const tieneGemelo = claves.map((k) => !!k && porClave.get(k) > 1);
    const pares = [];
    const porLomo = new Map(); // li -> [{mi, s}] todos los candidatos, para medir la ambigüedad después
    lomos.forEach((l, li) => {
        const tl = tokens(l.titulo || l.texto || '');
        const nl = numeroDeLomo(l);
        const lista = [];
        miembros.forEach((m, mi) => {
            let s = parecidoConjuntos(tl, tokMiembro[mi]);
            let numero = null;
            const nm = numMiembro[mi];
            if (s > 0 && nl && nm && tieneGemelo[mi]) {
                numero = nl === nm ? 'igual' : 'distinto';
                s = numero === 'igual' ? Math.min(1, s + BONO_MISMO_NUMERO) : s * FACTOR_OTRO_NUMERO;
            }
            lista.push({ mi, s });
            if (s >= umbral) pares.push({ li, mi, s, numero });
        });
        porLomo.set(li, lista);
    });
    pares.sort((a, b) => b.s - a.s);
    const lomoUsado = new Set(), miembroUsado = new Set();
    const asignacion = new Map();
    for (const p of pares) {
        if (lomoUsado.has(p.li) || miembroUsado.has(p.mi)) continue;
        lomoUsado.add(p.li); miembroUsado.add(p.mi);
        // Ambiguo: otro libro (asignado o no) empataba casi con el elegido para este lomo. Se mira contra
        // TODOS, no solo los libres: con tres tomos iguales el tercer lomo «gana» el último libro libre por
        // eliminación, y esa elección es tan dudosa como las otras dos.
        const rival = (porLomo.get(p.li) || []).some((c) => c.mi !== p.mi && c.s >= p.s - MARGEN_AMBIGUO);
        asignacion.set(p.li, { mi: p.mi, s: p.s, ambiguo: rival, numero: p.numero });
    }
    return { asignacion, lomoUsado, miembroUsado };
}

/** Confianza 0..100 de una asignación de `emparejarLomos` (una ambigua nunca llega a 60). */
export function confianzaDe(a) {
    if (!a) return 0;
    const c = Math.round(a.s * 100);
    return a.ambiguo ? Math.min(c, CONFIANZA_MAX_AMBIGUO) : c;
}
