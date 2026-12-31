/**
 * VISIÓN multi-proveedor con ROTACIÓN (imagen + instrucción → texto/JSON). Reemplaza la dependencia de un
 * solo Gemini: prueba varios proveedores GRATIS primero y de PAGO como último recurso, con preferencia
 * "pegajosa" al último que funcionó (si era gratis) y enfriamiento por clave al recibir 429.
 *
 * SECRETOS: las claves viven SOLO en .env, con la convención NUMERADA `<PREFIJO>[_N]` (p. ej.
 * GROQ_API_KEY_1, _2). Se auto-descubren. El panel gestiona enable/disable/estado/probar (en Mongo,
 * `ajustes_vision`) SIN exponer ni almacenar los secretos. Para añadir/cambiar una clave: editar .env.
 *
 * Algoritmo: orden base = [free… (orden de config), paid…]. Si el último OK fue una clave FREE y no está
 * en cooldown → va primero (pegajoso). Si el último OK fue de PAGO → NO se fija (se vuelve a free-first).
 * Las que están en cooldown van al final (se intentan solo si todo lo demás falla).
 */
import axios from 'axios';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { conectarDB } from '../database.js';
import { tierPermitido, errorSinIA, anotarSinIA, esFalloDeServicio } from './politica-ia.js';
import { anotarUsoIA, anotarLlamadaPago, tareaDePrompt } from './uso-ia.js';   // contador de uso de IA (llamadas, tokens, coste)

// Cooldown por-clave tras un 429, PROPORCIONAL a la cuota: corto para límite por-minuto (RPM/TPM, se recupera
// en ~1 min), largo solo para la cuota diaria (RPD). Antes era fijo 5 min → tras un pico las 3 gratis quedaban
// enfriando 5 min a la vez y la visión caía a la de PAGO. Con 70s vuelven enseguida y el pago casi no se toca.
const COOLDOWN_MIN_MS = Number(process.env.VISION_COOLDOWN_MIN_MS) || 70 * 1000;
const COOLDOWN_DIA_MS = Number(process.env.VISION_COOLDOWN_DIA_MS) || 30 * 60 * 1000;
// ¿Es la cuota DIARIA? Gemini no lo dice en el mensaje, sino en `errorDetails` (quotaId
// «GenerateRequestsPerDayPerProjectPerModel-FreeTier»), y OpenRouter lo escribe con guiones («free-models-per-day»).
// Mirando solo el mensaje con /per\s*day/, una clave agotada para todo el día se enfriaba 70 s y CADA llamada volvía a
// probarla antes de pasar a la siguiente (medido el 15-sep: 1 min 45 s en contestar un 429, en cada llamada de una
// inspección de 60 portadas).
const textoDelError = (e) => [e?.message, e?.response?.data?.error?.message, e?.response?.data?.error?.metadata?.raw,
    e?.errorDetails ? JSON.stringify(e.errorDetails) : ''].map((x) => String(x || '')).join(' ');
const cooldownPorCuota = (e) => /per[\s_-]*day|\bdaily\b/i.test(textoDelError(e)) ? COOLDOWN_DIA_MS : COOLDOWN_MIN_MS;
const TIMEOUT_MS = Number(process.env.VISION_TIMEOUT_MS) || Number(process.env.HTTP_TIMEOUT_MS) || 30000;
const limpia = (k) => (k && String(k).trim()) || null;

// Catálogo de proveedores. `claves()` descubre en .env; `modelo`/`baseURL` admiten override por env.
// `maxImg` = nº MÁXIMO de imágenes por petición que admite el modelo (Groq llama-4 = 5; Gemini, muchas).
// Si se superan, conVision recorta a las primeras (max-1) + la última (evita "too many images"). Override
// por env: GEMINI_MAX_IMG / GROQ_MAX_IMG / OPENROUTER_MAX_IMG.
//
// PROVEEDORES NUEVOS (18-nov, para las 5+1 páginas de catalogación): `desactivadoDeSerie` → no entran en la rotación
// hasta que se activan en el panel (Ajustes de visión), después de medirlos con scripts/comparar-vision.js. El ORDEN
// de esta lista es el de la rotación: gratis primero, de pago al final y Gemini de pago el último. `precio` = tarifa
// pública en $/millón de tokens (entrada, salida) para el contador de coste (uso-ia.js); verifícala en su web.
// `sufijo`: el proveedor reutiliza la clave de otro (Flash-Lite con la clave gratis de Gemini: la cuota gratuita es
// POR MODELO, así que es otra bolsa) y necesita su propio id para activarlo o apagarlo por separado.
const PROVEEDORES = [
    { id: 'gemini-free', etiqueta: 'Gemini (free)', tipo: 'gemini', tier: 'free', maxImg: Number(process.env.GEMINI_MAX_IMG) || 16,
        modelo: () => process.env.GEMINI_MODELO || 'gemini-2.5-flash',
        prefijos: ['GEMINI_API_FREE_KEY'] },
    // Flash-Lite: ~4 veces más barato que Flash y con mucha más cuota gratuita (~500 peticiones/día frente a ~20).
    { id: 'gemini-lite-free', etiqueta: 'Gemini Flash-Lite (free)', tipo: 'gemini', tier: 'free', sufijo: 'lite', desactivadoDeSerie: true,
        maxImg: Number(process.env.GEMINI_MAX_IMG) || 16,
        // (18-nov) gemini-2.5-flash-lite da 404 a cuentas nuevas («no longer available to new users»); 3.1 y 3.5 responden.
        modelo: () => process.env.GEMINI_LITE_MODELO || 'gemini-3.5-flash-lite',
        prefijos: ['GEMINI_API_FREE_KEY'] },
    // GLM-4.6V-Flash de Zhipu (Z.ai): visión GRATIS según su tabla oficial de precios (~1 petición/s). LENTO: medido
    // 20-nov, 10 s con 1 imagen y 22 s con 6 → con el tope general de 20 s nunca llegaba a contestar; tope propio.
    // Y RAZONA antes de contestar: con el razonamiento puesto se gastaba los 1.500 tokens de salida pensando y devolvía
    // el contenido VACÍO (2 de 3 libros, 20-nov). Sin él: ~25 s, JSON completo y correcto (0 tokens de razonamiento).
    { id: 'zai', etiqueta: 'GLM-4.6V-Flash (Z.ai, free)', tipo: 'openai', tier: 'free', desactivadoDeSerie: true,
        timeoutMs: Number(process.env.ZAI_TIMEOUT_MS) || 90000,
        extraCuerpo: { thinking: { type: 'disabled' } },
        maxImg: Number(process.env.ZAI_MAX_IMG) || 6,
        baseURL: () => process.env.ZAI_BASE_URL || 'https://api.z.ai/api/paas/v4',
        modelo: () => process.env.ZAI_MODELO || 'glm-4.6v-flash',
        prefijos: ['ZAI_API_KEY'] },
    // Groq YA NO sirve modelos de VISIÓN (retiró los Llama Vision → 404), pero SÍ tiene texto gratis excelente
    // (gpt-oss-120b). Por eso se marca `soloTexto`: aporta a la rotación de TEXTO (conTexto: CDU/descripciones,
    // descargando a Gemini) y NO se prueba en la visión (evita el 404). Si Groq vuelve a tener un modelo de
    // visión, pon GROQ_MODELO=<id> en .env y quita `soloTexto`.
    { id: 'groq', etiqueta: 'Groq (texto)', tipo: 'openai', tier: 'free', soloTexto: true, maxImg: Number(process.env.GROQ_MAX_IMG) || 5,
        baseURL: () => process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
        modelo: () => process.env.GROQ_MODELO || 'openai/gpt-oss-120b',
        prefijos: ['GROQ_API_KEY'] },
    { id: 'openrouter', etiqueta: 'OpenRouter (free)', tipo: 'openai', tier: 'free', maxImg: Number(process.env.OPENROUTER_MAX_IMG) || 5,
        baseURL: () => process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
        // Modelo gratuito con imagen+texto. (27-oct) Gemma 4 (google/gemma-4-31b-it:free) llevaba días en 429 «rate-limited
        // upstream»: la bolsa gratuita de Google AI Studio que comparten todos los usuarios de OpenRouter, saturada — no
        // nuestras claves. Nemotron 3.5 Super VL de NVIDIA respondía en <1 s con JSON válido. OPENROUTER_MODELO lo cambia.
        modelo: () => process.env.OPENROUTER_MODELO || 'nvidia/nemotron-3.5-super-vl:free',
        prefijos: ['OPENROUTER_API_KEY'] },
    // Mistral Small (visión). Pixtral ya no existe (20-nov: «Invalid model: pixtral-large-latest»); la visión la dan
    // mistral-small / mistral-medium. OJO: las cuentas NUEVAS del plan gratuito tienen la clave sin activar (límite de
    // 0 peticiones/min → 429 «Rate limit exceeded») hasta pasar a un plan de pago; y en el gratuito Mistral PUEDE USAR
    // lo que se le envía para entrenar. Mistral quiere la imagen como cadena.
    { id: 'mistral', etiqueta: 'Mistral Small (Mistral)', tipo: 'openai', tier: 'free', desactivadoDeSerie: true, imagenComoCadena: true,
        maxImg: Number(process.env.MISTRAL_MAX_IMG) || 8,
        baseURL: () => process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai/v1',
        modelo: () => process.env.MISTRAL_MODELO || 'mistral-small-latest',
        prefijos: ['MISTRAL_API_KEY'] },
    // ── DE PAGO ──
    // DeepSeek Flash (V4.1), con imagen desde sep-2026. ~$0,15/$0,60 fuera de horas punta (el doble de 01-04 y 06-10
    // UTC entre semana). Limita los tokens por imagen (las reduce): medir si lee la letra pequeña del CIP.
    { id: 'deepseek', etiqueta: 'DeepSeek Flash (pago)', tipo: 'openai', tier: 'paid', desactivadoDeSerie: true,
        maxImg: Number(process.env.DEEPSEEK_MAX_IMG) || 6, precio: [0.15, 0.60],
        baseURL: () => process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
        modelo: () => process.env.DEEPSEEK_MODELO || 'deepseek-flash',
        prefijos: ['DEEPSEEK_API_KEY'] },
    // Qwen-VL-OCR + IA de TEXTO GRATIS, en dos pasos: Qwen-VL-OCR (~$0,07/$0,16) solo TRANSCRIBE las páginas, y un
    // proveedor de texto gratuito de esta misma rotación (Groq gpt-oss…) saca de esa transcripción los datos que pide
    // la instrucción. La combinación más barata que lee bien la letra pequeña, si las mediciones lo confirman.
    { id: 'qwen-ocr', etiqueta: 'Qwen-VL-OCR + texto gratis (pago)', tipo: 'ocr-texto', tier: 'paid', desactivadoDeSerie: true, sufijo: 'ocr',
        maxImg: Number(process.env.QWEN_MAX_IMG) || 6, precio: [0.07, 0.16],
        baseURL: () => process.env.QWEN_BASE_URL || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        modelo: () => process.env.QWEN_OCR_MODELO || 'qwen-vl-ocr',
        prefijos: ['DASHSCOPE_API_KEY'] },
    // Qwen3-VL-Plus (Alibaba, región internacional): ~$0,20/$1,60; 1 M de tokens gratis los primeros 90 días.
    { id: 'qwen-vl', etiqueta: 'Qwen3-VL-Plus (pago)', tipo: 'openai', tier: 'paid', desactivadoDeSerie: true,
        maxImg: Number(process.env.QWEN_MAX_IMG) || 6, precio: [0.20, 1.60],
        baseURL: () => process.env.QWEN_BASE_URL || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        modelo: () => process.env.QWEN_MODELO || 'qwen3-vl-plus',
        prefijos: ['DASHSCOPE_API_KEY'] },
    { id: 'gemini-paid', etiqueta: 'Gemini (pago)', tipo: 'gemini', tier: 'paid', maxImg: Number(process.env.GEMINI_MAX_IMG) || 16,
        modelo: () => process.env.GEMINI_MODELO || 'gemini-2.5-flash',
        prefijos: ['GEMINI_API_KEY_PAID'] },
];

// Instrucción del primer paso de `ocr-texto`: transcribir, no interpretar (eso lo hace el modelo de texto).
const PROMPT_OCR = 'Transcribe literalmente TODO el texto de cada imagen, en orden, sin resumir ni corregir. '
    + 'Separa cada imagen con una línea «=== Página N ===». Conserva los números exactamente (ISBN, depósito legal, CDU, fechas).';

// Recorta a `max` imágenes conservando las primeras (max-1) + la ÚLTIMA (suele llevar ISBN/créditos).
function recortarImagenes(imgs, max) {
    if (!max || !imgs || imgs.length <= max) return imgs || [];
    return [...imgs.slice(0, max - 1), imgs[imgs.length - 1]];
}

function descubrir(prefijos) {
    const out = [];
    for (const p of prefijos) {
        const re = new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(_\\d+)?$');
        for (const [k, v] of Object.entries(process.env)) { const val = limpia(v); if (val && re.test(k)) out.push({ env: k, valor: val }); }
    }
    const vistos = new Set(), u = [];
    for (const c of out.sort((a, b) => a.env.localeCompare(b.env, undefined, { numeric: true }))) if (!vistos.has(c.valor)) { vistos.add(c.valor); u.push(c); }
    return u;
}
// Nada de la clave sale al navegador (encargo 20, U-13: antes iban sus 4 primeros y 4 últimos caracteres): la
// identifica el nombre de su variable (`id`). El campo `masked` se conserva por forma de la respuesta.
const mask = () => '••••';

/** Lista de CANDIDATOS (una entrada por clave) en orden base de config (free→paid). id = nombre de la env. */
function candidatos() {
    const out = [];
    for (const prov of PROVEEDORES) {
        for (const cl of descubrir(prov.prefijos)) {
            // id = la variable de la clave (lo que guardan los ajustes del panel); con `sufijo`, la misma clave en
            // otro modelo («GEMINI_API_FREE_KEY@lite»).
            const id = prov.sufijo ? `${cl.env}@${prov.sufijo}` : cl.env;
            out.push({ id, env: cl.env, key: cl.valor, prov, tier: prov.tier, etiqueta: prov.etiqueta,
                modelo: prov.modelo(), baseURL: prov.baseURL ? prov.baseURL() : null, masked: mask(cl.valor) });
        }
    }
    return out;
}

// ── Estado en memoria ──
const cooldownHasta = {};     // id → ts
const errores = {};           // id → { n, ultimo, ts }
let ultimoOk = null;          // id de la última clave que funcionó

// ── Ajustes persistidos (enable/disable), SIN secretos ──
let ajustesCache = null, ajustesTs = 0;
async function ajustes() {
    if (ajustesCache && Date.now() - ajustesTs < 15000) return ajustesCache;
    try {
        const db = await conectarDB();
        const docs = await db.collection('ajustes_vision').find({}).toArray();
        ajustesCache = new Map(docs.map(d => [d._id, d]));
    } catch {
        // Si la base no responde, se siguen usando los ÚLTIMOS ajustes leídos: un Map vacío significa «todo activo»,
        // y un corte de Atlas reactivaba en silencio el proveedor de PAGO que el usuario había apagado en el panel.
        if (!ajustesCache) ajustesCache = new Map();
    }
    ajustesTs = Date.now();
    return ajustesCache;
}
/** ¿Activo? Por defecto sí; los `desactivadoDeSerie`, solo si se activaron en el panel. */
const activoSegun = (aj, c) => {
    const v = aj.get(c.id)?.enabled;
    return c.prov.desactivadoDeSerie ? v === true : v !== false;
};

// "Demasiadas imágenes" NO es cuota: es un error de PETICIÓN (el modelo limita el nº de imágenes). No debe
// enfriar la clave ni contarse como 429 (con el recorte por maxImg ya no debería ocurrir; esto es la red).
const esTantasImagenes = (e) => {
    const m = String(e?.message || '') + ' ' + String(e?.response?.data?.error?.message || '');
    return /too.?many.?images|supports up to \d+ image|number of images|image.?(count|limit)/i.test(m);
};
const esCuota = (e) => {
    if (esTantasImagenes(e)) return false;
    const s = e?.status || e?.response?.status;
    const m = String(e?.message || '') + ' ' + String(e?.response?.data?.error?.message || '');
    return s === 429 || /\b429\b|quota|rate.?limit|resource.?exhausted|exhausted|too.?many.?request/i.test(m);
};
// SIN SALDO (402): la clave de PAGO con los créditos de prepago agotados («Your prepayment credits are depleted»,
// 23-oct). No es una cuota que vuelva sola: hasta que se recargue en AI Studio, cada llamada fallaría igual. Se aparta
// la clave un buen rato (como una cuota) y el log dice el porqué, no solo «402».
const esSinSaldo = (e) => (e?.status || e?.response?.status) === 402
    || /prepayment|credits are depleted|payment required/i.test(String(e?.message || '') + ' ' + String(e?.response?.data?.error?.message || ''));
const COOLDOWN_SIN_SALDO_MS = 60 * 60000;

// SATURADO (500/502/503/504, «high demand», «overloaded»): el modelo está desbordado AHORA, pero no es cuota
// tuya ni culpa de lo pedido. Gemini gratis lo devuelve a rachas («This model is currently experiencing high
// demand. Spikes in demand are usually temporary»): 1.074 veces del 3 al 18-dic, y cada vez se saltaba al
// siguiente proveedor — que con OpenRouter y z.ai también agotados era la de PAGO o ninguno. Un reintento al
// cabo de unos segundos suele bastar, así que se reintenta el mismo proveedor antes de rotar (sin enfriarlo).
const esSaturado = (e) => {
    if (esCuota(e) || esSinSaldo(e)) return false;
    const s = Number(e?.status || e?.response?.status || 0);
    const m = String(e?.message || '') + ' ' + String(e?.response?.data?.error?.message || '');
    return [500, 502, 503, 504].includes(s) || /high demand|overloaded|service unavailable|try again later/i.test(m);
};
const REINTENTOS_SATURADO = Number(process.env.VISION_REINTENTOS_SATURADO ?? 2);
const ESPERA_SATURADO_MS = Number(process.env.VISION_ESPERA_SATURADO_MS) || 3000;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// El mensaje del proveedor, de una línea y corto (sin la URL que antepone el SDK de Google).
const mensajeDe = (e) => String(e?.response?.data?.error?.message || e?.message || '')
    .replace(/^\[GoogleGenerativeAI Error\]:.*?\[\d{3}[^\]]*\]\s*/, '')
    .replace(/\s+/g, ' ')
    .slice(0, 160);

const motivo = (e) => esSinSaldo(e) ? '402 SIN SALDO: créditos de prepago agotados — recarga en https://ai.studio/projects'
    : esCuota(e) ? `429 cuota — ${mensajeDe(e)}`
    : esSaturado(e) ? `${e?.status || e?.response?.status || ''} saturado — ${mensajeDe(e)}`.trim()
    : (e?.response?.status || e?.status || (e?.message || '').slice(0, 120));

/**
 * Ejecuta `fn` (una llamada a la IA) y, si el modelo responde SATURADO, la repite tras una espera creciente
 * (3 s, 6 s…) hasta VISION_REINTENTOS_SATURADO veces. Cuota, saldo o un error de lo pedido salen a la primera
 * (los trata la rotación). Compartido con gemini.js·conGemini.
 */
export async function reintentarSiSaturada(fn, etiqueta = 'IA') {
    for (let intento = 1; ; intento++) {
        try {
            return await fn();
        } catch (e) {
            if (!esSaturado(e) || intento > REINTENTOS_SATURADO) throw e;
            const espera = ESPERA_SATURADO_MS * intento;
            console.warn(`   ⏳ IA[${etiqueta}] saturada (${motivo(e)}); reintento ${intento}/${REINTENTOS_SATURADO} en ${espera / 1000} s.`);
            await dormir(espera);
        }
    }
}

/**
 * Una llamada a un proveedor. Envoltorio de llamarProveedor que deja en el detalle de la IA de PAGO
 * (uso-ia·anotarLlamadaPago) cada una que FALLA, con su causa: rotación, «Probar» del panel y comparar-vision pasan por
 * aquí. Las que responden las anota llamarProveedor con sus tokens y su respuesta.
 */
async function llamar(c, opciones) {
    try {
        return await reintentarSiSaturada(() => llamarProveedor(c, opciones), c.id);
    } catch (e) {
        if (c.tier === 'paid' && c.prov.tipo !== 'ocr-texto') {
            const detalle = String(e?.response?.data?.error?.message || e?.message || '').replace(/\s+/g, ' ');
            anotarLlamadaPago({ proveedor: c.id, modelo: c.modelo, tarea: tareaDePrompt(opciones?.prompt), ok: false,
                error: `${motivo(e)} · ${detalle}` });
        }
        throw e;
    }
}

async function llamarProveedor(c, { prompt, imagenes, json, maxTokens, sinRazonar = false }) {
    const imgs = recortarImagenes(imagenes, c.prov.maxImg);   // respeta el límite de imágenes del modelo
    if (c.prov.tipo === 'gemini') {
        const generationConfig = json ? { responseMimeType: 'application/json' } : {};
        if (maxTokens) generationConfig.maxOutputTokens = maxTokens;
        // SIN RAZONAMIENTO: los modelos 2.5 «piensan» por defecto, y esos tokens se COBRAN como salida (lo más caro:
        // ~3/4 del coste de una llamada de clasificación) y además CUENTAN dentro de maxOutputTokens, así que podían
        // cortar el JSON. Para elegir de un menú cerrado no hace falta. Solo los Flash admiten presupuesto 0.
        if (sinRazonar && /flash/i.test(c.modelo)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
        const model = new GoogleGenerativeAI(c.key).getGenerativeModel({ model: c.modelo, generationConfig });
        const parts = [prompt, ...imgs.map(im => ({ inlineData: { data: im.base64, mimeType: im.mimeType || 'image/jpeg' } }))];
        const res = await model.generateContent(parts);
        // Tokens REALES de la llamada, para el contador de uso (utils/uso-ia.js): el de razonamiento va aparte.
        const u = res.response.usageMetadata || {};
        // El texto, antes de anotar: va al detalle de las de pago (text() lanza si la respuesta vino bloqueada).
        let texto;
        try { texto = res.response.text(); } catch (e) { texto = `[sin texto: ${e.message}]`; }
        anotarUsoIA({ proveedor: c.id, tier: c.tier, precio: c.prov.precio, modelo: c.modelo, tarea: tareaDePrompt(prompt),
            respuesta: texto, uso: { entrada: u.promptTokenCount, salida: u.candidatesTokenCount, razon: u.thoughtsTokenCount } });
        return res.response.text();
    }
    // DOS PASOS (Qwen-VL-OCR + texto gratis): 1) el modelo OCR transcribe las páginas; 2) la instrucción original se
    // resuelve sobre esa transcripción con la rotación de TEXTO, solo gratis (si las gratis fallan, falla este proveedor
    // y la visión pasa al siguiente: nunca se paga dos veces).
    if (c.prov.tipo === 'ocr-texto') {
        if (!imgs.length) throw new Error('el par OCR + texto necesita imágenes');
        const ocr = { ...c, prov: { ...c.prov, tipo: 'openai' } };
        const transcripcion = await llamar(ocr, { prompt: PROMPT_OCR, imagenes: imgs, json: false, maxTokens: 6000 });
        if (!String(transcripcion || '').trim()) throw new Error('el OCR no devolvió texto');
        return conTexto({
            prompt: `${prompt}\n\nNo tienes las imágenes: tienes su TRANSCRIPCIÓN literal (OCR), página a página:\n\n${transcripcion}`,
            json, maxTokens, soloGratis: true, sinRazonar,
        });
    }
    // OpenAI-compatible (Groq, OpenRouter, …): no forzamos response_format (algunos modelos lo rechazan);
    // el prompt ya pide JSON y extraerJSON() lo limpia.
    const dataUrl = (im) => `data:${im.mimeType || 'image/jpeg'};base64,${im.base64}`;
    const content = [{ type: 'text', text: prompt }, ...imgs.map(im => ({ type: 'image_url',
        image_url: c.prov.imagenComoCadena ? dataUrl(im) : { url: dataUrl(im) } }))];
    const headers = { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' };
    if (c.prov.id === 'openrouter') { headers['HTTP-Referer'] = 'https://gestor-biblioteca.local'; headers['X-Title'] = 'Gestor Biblioteca'; }
    const cuerpo = { model: c.modelo, messages: [{ role: 'user', content }], temperature: 0, max_tokens: maxTokens || 1500 };
    // Los gpt-oss de Groq también razonan, y el tope diario de Groq es en TOKENS: con el esfuerzo al mínimo la misma
    // cuota gratuita da para más llamadas. (Solo en Groq y en esos modelos: otros proveedores rechazan el campo.)
    if (sinRazonar && c.prov.id === 'groq' && /gpt-oss/i.test(c.modelo)) cuerpo.reasoning_effort = 'low';
    // Campos propios del proveedor (p. ej. z.ai: razonamiento apagado, o devuelve el contenido vacío).
    if (c.prov.extraCuerpo) Object.assign(cuerpo, c.prov.extraCuerpo);
    // Tope de espera: el propio del proveedor si lo declara (modelos lentos), si no el general de visión.
    const res = await axios.post(`${c.baseURL}/chat/completions`, cuerpo,
        { headers, timeout: c.prov.timeoutMs || TIMEOUT_MS, maxBodyLength: Infinity });
    // Tokens para el contador de uso (en estos proveedores, los de razonamiento ya van dentro de completion_tokens).
    const u = res.data?.usage || {};
    const texto = res.data?.choices?.[0]?.message?.content || '';
    anotarUsoIA({ proveedor: c.id, tier: c.tier, precio: c.prov.precio, modelo: c.modelo, tarea: tareaDePrompt(prompt),
        respuesta: texto, uso: { entrada: u.prompt_tokens, salida: u.completion_tokens } });
    return texto;
}

/** Orden de intento: enabled, free→paid (config), pegajoso al último-OK FREE; cooldown al final. */
async function ordenIntento(filtro = null) {
    const aj = await ajustes();
    let base = candidatos().filter(c => activoSegun(aj, c));
    if (filtro) base = base.filter(filtro);
    // La política de IA del trabajo en curso (campañas: todas / solo gratis / ninguna) — politica-ia.js.
    base = base.filter(c => tierPermitido(c.tier));
    const ahora = Date.now();
    if (ultimoOk) {
        const lc = base.find(c => c.id === ultimoOk);
        if (lc && lc.tier === 'free' && (cooldownHasta[lc.id] || 0) <= ahora) base = [lc, ...base.filter(c => c.id !== ultimoOk)];
    }
    const activos = base.filter(c => (cooldownHasta[c.id] || 0) <= ahora);
    const enfriando = base.filter(c => (cooldownHasta[c.id] || 0) > ahora);
    return [...activos, ...enfriando];
}

/**
 * Llama a la visión con rotación. Devuelve el TEXTO de la respuesta (usa extraerJSON para parsear).
 * `sinRazonar`: en los modelos que «razonan» (Gemini Flash), sin ese borrador interno previo a la respuesta, que se
 * cobra como salida (~80 % del coste de una lectura de páginas) — para transcribir lo que se ve no hace falta.
 * @param {{prompt:string, imagenes?:Array<{base64:string,mimeType?:string}>, json?:boolean, sinRazonar?:boolean}} opts
 */
export async function conVision({ prompt, imagenes = [], json = true, soloGemini = false, sinRazonar = false } = {}) {
    // soloGemini: para tareas que exigen leer DÍGITOS con exactitud (códigos de barras) → solo Gemini
    // (free→paid), que es el preciso. Así un 429 cae a Gemini de PAGO en vez de pararse en una lectura
    // ERRÓNEA de Groq/OpenRouter (que "responden" con dígitos mal y cortan la rotación).
    // Para VISIÓN se excluyen los proveedores `soloTexto` (p. ej. Groq, que ya no tiene modelo de imagen → 404).
    const orden = await ordenIntento(soloGemini ? (c => c.prov.tipo === 'gemini') : (c => !c.prov.soloTexto));
    if (!orden.length && !tierPermitido('paid')) throw errorSinIA('visión');
    // Ninguno disponible (sin claves, apagados o todos en enfriamiento tras un 429): el servicio no atiende ahora.
    if (!orden.length) anotarSinIA({ servicio: true });
    if (!orden.length) throw new Error(soloGemini
        ? 'No hay proveedor Gemini disponible/activo para leer el código de barras con precisión.'
        : 'No hay proveedores de visión configurados/activos (revisa las claves en .env y los Ajustes).');
    let ultimo;
    let todosDeServicio = true;   // ¿todos fallaron por cuota/saldo/red? (entonces no es culpa de lo pedido)
    for (const c of orden) {
        const t0 = Date.now();
        try {
            const txt = await llamar(c, { prompt, imagenes, json, sinRazonar });
            ultimoOk = c.id;
            // Éxito (verbose): QUIÉN resolvió la visión — clave/proveedor, tier (free/paid), modelo y ms.
            console.log(`   ✓ Visión[${c.id}] (${c.tier} · ${c.modelo}) respondió en ${Date.now() - t0} ms.`);
            return txt;
        } catch (e) {
            ultimo = e;
            if (esSinSaldo(e)) cooldownHasta[c.id] = Date.now() + COOLDOWN_SIN_SALDO_MS;
            else if (esCuota(e)) cooldownHasta[c.id] = Date.now() + cooldownPorCuota(e);
            errores[c.id] = { n: (errores[c.id]?.n || 0) + 1, ultimo: String(motivo(e)), ts: Date.now() };
            if (!esFalloDeServicio(e)) todosDeServicio = false;
            console.warn(`   ↻ Visión[${c.id}] falló (${motivo(e)}); siguiente proveedor.`);
        }
    }
    anotarSinIA({ servicio: todosDeServicio });   // «gratis»: las gratis, saturadas; «todas»: todas, sin servicio
    throw ultimo || new Error('Todos los proveedores de visión fallaron.');
}

/**
 * IA de TEXTO con la MISMA rotación multi-proveedor (Gemini free → Groq/OpenRouter free → Gemini pago):
 * sin imágenes. Para tareas de texto puro (clasificación CDU, descripciones…), así el texto también
 * aprovecha los tiers gratis de otros proveedores antes de gastar la de pago. Devuelve el TEXTO (usa
 * extraerJSON para parsear). `maxTokens` sube el límite de salida (p. ej. descripciones por lote).
 * `soloGratis`: no usa nunca un proveedor de pago (para trabajos de mantenimiento por lotes sin prisa: si los
 * gratis están saturados, lanza y el llamante espera y reintenta).
 * @param {{prompt:string, json?:boolean, maxTokens?:number, soloGratis?:boolean}} opts
 */
export async function conTexto({ prompt, json = true, maxTokens, soloGratis = false, sinRazonar = false } = {}) {
    // El par OCR + texto es solo para imágenes (sin ellas no tiene nada que transcribir).
    const orden = await ordenIntento(c => c.prov.tipo !== 'ocr-texto' && (!soloGratis || c.tier === 'free'));
    if (!orden.length && !tierPermitido('paid')) throw errorSinIA('texto');
    if (!orden.length) anotarSinIA({ servicio: true });
    if (!orden.length) throw new Error(soloGratis
        ? 'No hay proveedores de IA GRATIS configurados/activos.'
        : 'No hay proveedores de IA configurados/activos (revisa las claves en .env y los Ajustes).');
    let ultimo;
    let todosDeServicio = true;
    for (const c of orden) {
        const t0 = Date.now();
        try {
            const txt = await llamar(c, { prompt, imagenes: [], json, maxTokens, sinRazonar });
            ultimoOk = c.id;
            console.log(`   ✓ IA-texto[${c.id}] (${c.tier} · ${c.modelo}) respondió en ${Date.now() - t0} ms.`);
            return txt;
        } catch (e) {
            ultimo = e;
            if (esSinSaldo(e)) cooldownHasta[c.id] = Date.now() + COOLDOWN_SIN_SALDO_MS;
            else if (esCuota(e)) cooldownHasta[c.id] = Date.now() + cooldownPorCuota(e);
            errores[c.id] = { n: (errores[c.id]?.n || 0) + 1, ultimo: String(motivo(e)), ts: Date.now() };
            if (!esFalloDeServicio(e)) todosDeServicio = false;
            console.warn(`   ↻ IA-texto[${c.id}] falló (${motivo(e)}); siguiente proveedor.`);
        }
    }
    anotarSinIA({ servicio: todosDeServicio });
    throw ultimo || new Error('Todos los proveedores de IA de texto fallaron.');
}

/** Limpia y parsea JSON de una respuesta de modelo (tolera fences ```json y texto alrededor). */
// Extrae un objeto JSON de la respuesta de un modelo, tolerante a lo que sueltan los modelos pequeños
// (Groq/OpenRouter llama): fences markdown ``` en cualquier posición, texto antes/después, comas colgantes,
// y JSON TRUNCADO por el límite de tokens (se balancean las llaves/strings pendientes). Devuelve null si no hay.
export function extraerJSON(txt) {
    if (!txt) return null;
    const intentar = (str) => { try { return JSON.parse(str); } catch { return undefined; } };
    const sinComasColgantes = (str) => str.replace(/,\s*([}\]])/g, '$1'); // ,} y ,]
    let s = String(txt).replace(/```(?:json)?/gi, '').trim();            // quita fences en cualquier sitio
    let r = intentar(s); if (r !== undefined) return r;

    const a = s.indexOf('{');
    if (a < 0) return null;

    // 1) Del primer '{' al último '}' (caso normal con preámbulo/epílogo de texto).
    const b = s.lastIndexOf('}');
    if (b > a) {
        const cand = s.slice(a, b + 1);
        r = intentar(cand) ?? intentar(sinComasColgantes(cand));
        if (r !== undefined) return r;
    }

    // 2) Primer objeto BALANCEADO con una PILA de llaves/corchetes (ignora los que van dentro de strings). Si
    //    quedó TRUNCADO (el modelo se cortó), se cierran el string y los {/[ pendientes en orden antes de parsear.
    const pila = []; let enStr = false, esc = false, fin = -1;
    for (let i = a; i < s.length; i++) {
        const ch = s[i];
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') { enStr = !enStr; continue; }
        if (enStr) continue;
        if (ch === '{') pila.push('}');
        else if (ch === '[') pila.push(']');
        else if (ch === '}' || ch === ']') { pila.pop(); if (pila.length === 0) { fin = i; break; } }
    }
    let cand = fin >= 0 ? s.slice(a, fin + 1) : s.slice(a);
    if (fin < 0) { // truncado: cerrar lo pendiente (string, coma final, y {/[ en orden inverso)
        if (enStr) cand += '"';
        cand = sinComasColgantes(cand.replace(/,\s*$/, ''));
        while (pila.length) cand += pila.pop();
    }
    r = intentar(cand) ?? intentar(sinComasColgantes(cand));
    return r !== undefined ? r : null;
}

/**
 * ¿Puede usarse esta clave de Gemini según los interruptores del panel? Para gemini.js·conGemini, que llama a Gemini
 * por su cuenta (fuera de la rotación) y NO miraba los Ajustes: con «Gemini (pago)» apagado seguía gastando (26-nov).
 *   · Una clave que el panel lista → lo que diga su interruptor (si está en varias filas, basta una activa).
 *   · Una de pago que el panel NO lista (la de legado GEMINI_API_KEY) → solo si hay alguna fila Gemini de pago
 *     activa: si apagaste la de pago en el panel, no se cuela por otra variable.
 *   · Una gratis que no lista → sí (es gratis).
 */
export async function geminiPermitida(key, tier) {
    const aj = await ajustes();
    const gemini = candidatos().filter((c) => c.prov.tipo === 'gemini');
    const suyas = gemini.filter((c) => c.key === key);
    if (suyas.length) return suyas.some((c) => activoSegun(aj, c));
    if (tier === 'paid') return gemini.some((c) => c.tier === 'paid' && activoSegun(aj, c));
    return true;
}

// ── Para el panel (sin secretos) ──
export async function estadoVision() {
    const aj = await ajustes();
    const ahora = Date.now();
    return candidatos().map(c => ({
        id: c.id, etiqueta: c.etiqueta, tier: c.tier, modelo: c.modelo, masked: c.masked,
        // Para qué sirve (encargo 20, U-16): `soloTexto` = no ve imágenes (Groq: solo la rotación de texto, CDU y
        // descripciones); `soloTranscribe` = su modelo de visión solo transcribe y otro de texto interpreta (Qwen-OCR).
        // Con solo uno de estos activo NO queda un gratuito para la visión. Campos añadidos.
        soloTexto: !!c.prov.soloTexto,
        soloTranscribe: c.prov.tipo === 'ocr-texto',
        enabled: activoSegun(aj, c),
        nuevo: !!c.prov.desactivadoDeSerie,   // apagado hasta que lo actives (mídelo antes: scripts/comparar-vision.js)
        cooldown: (cooldownHasta[c.id] || 0) > ahora ? new Date(cooldownHasta[c.id]).toISOString() : null,
        errores: errores[c.id]?.n || 0, ultimoError: errores[c.id]?.ultimo || null,
        ultimoOk: ultimoOk === c.id,
    }));
}
export async function configurarProveedor(id, { enabled } = {}) {
    if (!candidatos().some(c => c.id === id)) return { ok: false, motivo: 'proveedor desconocido' };
    const db = await conectarDB();
    await db.collection('ajustes_vision').updateOne({ _id: id }, { $set: { enabled: !!enabled } }, { upsert: true });
    ajustesCache = null;
    return { ok: true, id, enabled: !!enabled };
}
/**
 * Las claves de visión que hay (para scripts/comparar-vision.js): id, etiqueta, tier, modelo, activo. Sin secretos.
 */
export async function proveedoresDeVision() {
    const aj = await ajustes();
    return candidatos().filter((c) => !c.prov.soloTexto)
        .map((c) => ({ id: c.id, etiqueta: c.etiqueta, tier: c.tier, modelo: c.modelo, activo: activoSegun(aj, c), precio: c.prov.precio || null }));
}

/**
 * Llama a UNA clave concreta, sin rotación ni ajustes del panel (scripts/comparar-vision.js: mide un proveedor aunque
 * esté apagado). Devuelve { texto, ms } o lanza.
 */
export async function visionCon(id, { prompt, imagenes = [], json = true, sinRazonar = false } = {}) {
    const c = candidatos().find((x) => x.id === id);
    if (!c) throw new Error(`proveedor desconocido: ${id}`);
    const t0 = Date.now();
    const texto = await llamar(c, { prompt, imagenes, json, sinRazonar });
    return { texto, ms: Date.now() - t0 };
}

/** Proba UNA clave (sonda de texto): valida clave+modelo+conexión sin gastar visión. */
export async function probarProveedor(id) {
    const c = candidatos().find(x => x.id === id);
    if (!c) return { ok: false, motivo: 'proveedor desconocido' };
    const t0 = Date.now();
    try {
        // El par OCR + texto no tiene sonda de texto propia: se prueba la clave del OCR.
        const sonda = c.prov.tipo === 'ocr-texto' ? { ...c, prov: { ...c.prov, tipo: 'openai' } } : c;
        const txt = await llamar(sonda, { prompt: 'Responde solo con la palabra: OK', imagenes: [], json: false });
        delete cooldownHasta[c.id];
        return { ok: true, ms: Date.now() - t0, respuesta: String(txt || '').trim().slice(0, 40) };
    } catch (e) {
        if (esSinSaldo(e)) cooldownHasta[c.id] = Date.now() + COOLDOWN_SIN_SALDO_MS;
        else if (esCuota(e)) cooldownHasta[c.id] = Date.now() + cooldownPorCuota(e);
        return { ok: false, ms: Date.now() - t0, motivo: String(motivo(e)) };
    }
}
