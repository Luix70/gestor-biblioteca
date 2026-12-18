/**
 * Cliente Gemini con FALLBACK de clave: usa primero la clave GRATIS (free tier) y, si se agota su
 * cuota (429 / RESOURCE_EXHAUSTED) o falla, reintenta con la de PAGO (Tier 1). Centraliza la
 * construcción del cliente para los 5 puntos que llamaban a `new GoogleGenerativeAI(GEMINI_API_KEY)`.
 *
 *   GEMINI_API_FREE_KEY  → preferente (free tier)
 *   GEMINI_API_KEY       → respaldo  (Tier 1 · postpago).  Si falta la free, se usa esta directamente.
 *
 * Cuando la free devuelve cuota agotada, se marca en COOLDOWN (no se reintenta durante unos minutos)
 * para no malgastar una llamada fallida en cada petición mientras la cuota está agotada.
 */
import { GoogleGenerativeAI } from '@google/generative-ai';
import { tierPermitido, errorSinIA, anotarSinIA, esFalloDeServicio } from './politica-ia.js';
import { anotarUsoIA, anotarLlamadaPago, tareaDePrompt } from './uso-ia.js';   // contador de uso de IA (llamadas, tokens, coste)
import { geminiPermitida, reintentarSiSaturada } from './vision.js';   // interruptores del panel (vision.js no importa este módulo: sin ciclo)

// Cooldown de una clave GRATIS tras un 429, PROPORCIONAL a la cuota: CORTO si es límite por-minuto (RPM/TPM,
// se recupera en ~1 min), LARGO solo si es la cuota DIARIA (RPD, agotada hasta mañana). Antes era fijo 5 min
// y GLOBAL → un 429 por-minuto desterraba TODAS las gratis 5 min y todo caía a la de PAGO. Ahora es POR CLAVE.
const COOLDOWN_MIN_MS = Number(process.env.GEMINI_COOLDOWN_MIN_MS) || 70 * 1000;      // límite por minuto
const COOLDOWN_DIA_MS = Number(process.env.GEMINI_COOLDOWN_DIA_MS) || 30 * 60 * 1000; // cuota diaria
const cooldownKey = {}; // key → timestamp hasta el que se omite ESA clave free
const cooldownPorCuota = (e) => /per\s*day|\bdaily\b/i.test(String(e?.message || '')) ? COOLDOWN_DIA_MS : COOLDOWN_MIN_MS;

const limpia = (k) => (k && String(k).trim()) || null;
const esCuota = (e) => {
    const s = e?.status;
    const m = String(e?.message || '');
    return s === 429 || /\b429\b|quota|rate.?limit|resource.?exhausted|exhausted/i.test(m);
};

// Descubre TODAS las claves de un prefijo en .env: admite la forma escueta y la NUMERADA
// (GEMINI_API_FREE_KEY, GEMINI_API_FREE_KEY_1, _2…). Sin duplicados, en orden natural.
function descubrirEnv(prefijos) {
    const out = [];
    for (const p of prefijos) {
        const re = new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(_\\d+)?$');
        for (const [k, v] of Object.entries(process.env)) {
            const val = limpia(v);
            if (val && re.test(k)) out.push(val);
        }
    }
    return [...new Set(out)];
}

/** Orden de claves Gemini a intentar: TODAS las free primero (si no en cooldown), luego las de pago. */
function clavesOrdenadas() {
    const free = descubrirEnv(['GEMINI_API_FREE_KEY']);                       // *_FREE_KEY[_N]
    const paid = descubrirEnv(['GEMINI_API_KEY_PAID', 'GEMINI_API_KEY']).filter(k => !free.includes(k)); // _PAID + legado
    const now = Date.now();
    const orden = [];
    // La política de IA del trabajo en curso (campañas): con «gratis», nunca la de pago; con «ninguna», nada.
    if (tierPermitido('free')) for (const k of free) if ((cooldownKey[k] || 0) <= now) orden.push(['free', k]); // free NO enfriando (por clave)
    if (tierPermitido('paid')) for (const k of paid) orden.push(['paid', k]);
    if (!orden.length && tierPermitido('free')) for (const k of free) orden.push(['free', k]); // todas enfriando y sin pago → intentar free igual
    return orden;
}

/**
 * Ejecuta una llamada Gemini con fallback de clave. `fn` recibe un modelo ya construido con
 * `opcionesModelo` (las mismas que getGenerativeModel: { model, generationConfig, systemInstruction… }).
 *
 * @template T
 * @param {object} opcionesModelo  p. ej. { model: 'gemini-2.5-flash', generationConfig: {...} }
 * @param {(model: import('@google/generative-ai').GenerativeModel) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function conGemini(opcionesModelo, fn) {
    // Los interruptores del panel (Ajustes de visión) mandan también aquí: con «Gemini (pago)» apagado, su clave no
    // se usa (26-nov: se seguía pagando por esta vía, que no los miraba).
    const orden = [];
    for (const par of clavesOrdenadas()) if (await geminiPermitida(par[1], par[0])) orden.push(par);
    if (!orden.length && !tierPermitido('paid')) throw errorSinIA('Gemini');
    if (!orden.length) {
        anotarSinIA({ servicio: true });
        throw new Error('No hay claves Gemini configuradas (GEMINI_API_FREE_KEY / GEMINI_API_KEY).');
    }

    let ultimo;
    for (let i = 0; i < orden.length; i++) {
        const [etiqueta, key] = orden[i];
        try {
            const model = new GoogleGenerativeAI(key).getGenerativeModel(opcionesModelo);
            // Cada respuesta anota sus tokens reales en el contador de uso (utils/uso-ia.js), como las de vision.js.
            const generar = model.generateContent.bind(model);
            model.generateContent = async (...args) => {
                let r;
                try {
                    // Modelo saturado (503 «high demand»): reintento de la MISMA clave antes de pasar a la siguiente.
                    r = await reintentarSiSaturada(() => generar(...args), `Gemini ${etiqueta}`);
                } catch (e) {
                    // Una de PAGO que falla, al detalle con su causa (402 sin saldo, 429…).
                    if (etiqueta !== 'free') anotarLlamadaPago({ proveedor: 'gemini-paid', modelo: opcionesModelo?.model || null,
                        tarea: tareaDePrompt(args[0]), ok: false, error: `${e?.status || ''} ${String(e?.message || '').replace(/\s+/g, ' ')}`.trim() });
                    throw e;
                }
                const u = r?.response?.usageMetadata || {};
                let texto = null;
                try { texto = r?.response?.text(); } catch (e) { texto = `[sin texto: ${e.message}]`; }
                anotarUsoIA({ proveedor: etiqueta === 'free' ? 'gemini-free' : 'gemini-paid', tier: etiqueta === 'free' ? 'free' : 'paid',
                    modelo: opcionesModelo?.model || null, tarea: tareaDePrompt(args[0]), respuesta: texto,
                    uso: { entrada: u.promptTokenCount, salida: u.candidatesTokenCount, razon: u.thoughtsTokenCount } });
                return r;
            };
            return await fn(model);
        } catch (e) {
            ultimo = e;
            if (etiqueta === 'free' && esCuota(e)) cooldownKey[key] = Date.now() + cooldownPorCuota(e);
            if (i < orden.length - 1) {
                // En un 429 se vuelca el mensaje COMPLETO: nombra la cuota agotada (…PerDay = RPD diaria,
                // …PerMinute = RPM, …InputTokensPerMinute = TPM por tokens). Así sabemos si reducir el
                // payload (TPM) ayudaría o si es simple agotamiento de peticiones (RPD/RPM).
                const motivo = esCuota(e)
                    ? `429 cuota — ${(e?.message || '').replace(/\s+/g, ' ').slice(0, 220)}`
                    : (e?.status || (e?.message || '').slice(0, 80));
                console.warn(`   ↻ Gemini[${etiqueta}] falló (${motivo}); probando la siguiente clave.`);
                continue;
            }
            // «gratis»: las claves gratis, agotadas; «todas»: también la de pago, sin servicio (cuota, saldo, red).
            if (esCuota(e) || esFalloDeServicio(e)) anotarSinIA({ servicio: esFalloDeServicio(e) });
            throw e;
        }
    }
    throw ultimo;
}
