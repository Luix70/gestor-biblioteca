/**
 * INSPECCIÓN CON IA A DEMANDA desde el panel: Entrada → «🧭 Guiar la ingesta» → botón «🤖 IA» de una carpeta.
 *
 * Lo mismo que `scripts/inspeccionar-estructura.js`, en dos pasos como el «🧩 Patrón»:
 *   1) PROPONER (en segundo plano: un árbol grande son varias llamadas y minutos) → esqueleto, interpretación, plan
 *      de guías y afinado (ISSN comprobado, orden de los desgloses). No escribe nada.
 *   2) APLICAR las guías que elijas en el panel (las dudosas vienen desmarcadas), y la marca de «inspeccionada»
 *      si la carpeta es de primer nivel del Inbox, para que el vigilante no la vuelva a inspeccionar.
 *
 * Mientras tanto la carpeta de primer nivel queda RESERVADA (inspeccion-auto · reservarCarpeta): el vigilante no la
 * ingiere ni la inspecciona por su cuenta hasta que apliques o descartes (o caduque la reserva).
 * Un trabajo a la vez: la IA es de pago y el vigilante también la usa.
 */
import { esqueletoArbol, interpretarEstructura } from './agente-estructura.js';
import { planGuias, escribirGuias, resumenGuia, UMBRAL_CONFIANZA } from './guias-estructura.js';
import { afinarPlan } from './afinar-guias.js';
import { registrarInspeccion, reservarCarpeta, liberarCarpeta, reservaHasta } from './inspeccion-auto.js';
import fs from 'node:fs/promises';
import path from 'node:path';

let trabajo = null;   // { sub, abs, reserva, fase, inicio, fin, error, resultado:{esq,r,plan,notas}, descartar }

/**
 * Lanza la inspección de `abs` (ruta absoluta; `sub` = relativa al Inbox, para el panel). `reserva` = su carpeta de
 * primer nivel del Inbox. Si ya hay una propuesta de ESA carpeta y no se pide `repetir`, se reutiliza (no se gasta
 * otra llamada por reabrir el panel).
 */
export function lanzarInspeccionManual({ abs, sub, reserva, repetir = false, descartarAnterior = false }) {
    if (trabajo && !trabajo.fin) {
        return trabajo.sub === sub ? { ok: true, enCurso: true } : { ok: false, motivo: `Ya hay una inspección en curso («${trabajo.sub}»). Espera a que termine.` };
    }
    if (trabajo && trabajo.sub === sub && trabajo.resultado && !repetir) return { ok: true, existente: true };
    // L-9 (encargo 12 de BiblioLud, 30-dic): lanzar la de OTRA carpeta tiraba sin decirlo la propuesta que aún no se
    // había revisado (y la IA ya se había pagado). Ahora se contesta 409 con la carpeta pendiente, salvo que se pida
    // `descartarAnterior`. Campo nuevo `propuesta_pendiente`.
    if (trabajo && trabajo.sub !== sub && trabajo.resultado && !descartarAnterior) {
        return {
            ok: false, propuesta_pendiente: trabajo.sub,
            motivo: `Hay una propuesta sin revisar de «${trabajo.sub}». Aplícala o descártala antes, o lanza esta descartándola.`,
        };
    }
    if (trabajo) liberarCarpeta(trabajo.reserva);   // la propuesta anterior (de otra carpeta) queda descartada

    const t = { sub, abs, reserva, fase: 'esqueleto', inicio: Date.now(), fin: null, error: null, resultado: null, descartar: false };
    trabajo = t;
    reservarCarpeta(reserva);
    (async () => {
        try {
            const esq = await esqueletoArbol(abs);
            t.carpetas = esq.carpetas.length;
            t.fase = 'ia';
            const r = await interpretarEstructura(esq);   // paciencia de CLI: estás esperando el resultado
            if (!r.carpetas.length) throw new Error(r.aviso || 'la IA no interpretó ninguna carpeta');
            t.fase = 'afinado';
            reservarCarpeta(reserva);   // la reserva dura 30 min: se renueva en cada paso de un trabajo largo
            // Todas las guías posibles, dudosas incluidas, y AFINADAS: así ves el ISSN o el orden de un desglose
            // también de las que decidas marcar a mano. Cuáles se escriben lo eliges tú (aplicarInspeccionManual).
            const plan = await planGuias(abs, esq, r, { incluirDudosas: true, origenesReescribibles: ['agente', 'panel'] });
            // PROGRESO del afinado (medido: 51 min en «Comprobando ISSN…» sin más señal que el reloj, con un _REVISTAS de
            // 121 carpetas): qué portada se está leyendo y cuántas faltan. Y cada paso RENUEVA la reserva: caducaba a
            // los 30 min, en mitad del trabajo, y el vigilante podía ponerse con la carpeta que se estaba inspeccionando.
            const notas = await afinarPlan(plan, esq, {
                onProgreso: (texto) => { t.detalle = texto; reservarCarpeta(reserva); },
                cancelado: () => t.descartar,   // «Cancelar» en el panel: no seguir pagando portadas que se van a tirar
                // Desde el panel el tope es mayor que en la automática: aquí se ve el progreso y se puede cancelar, y
                // un _REVISTAS con un centenar de tiradas no debería necesitar dos pasadas.
                maxPortadas: Number(process.env.INSPECCION_IA_VISION_MAX_PANEL || 200),
            });
            t.resultado = { esq, r, plan, notas };
        } catch (e) {
            t.error = e.message;
            liberarCarpeta(reserva);
        } finally {
            t.fin = Date.now();
            if (t.descartar) { liberarCarpeta(reserva); if (trabajo === t) trabajo = null; }
        }
    })();
    return { ok: true, lanzado: true };
}

const FASES = { esqueleto: 'Leyendo el árbol…', ia: 'La IA está interpretando el árbol…', afinado: 'Afinando: portadas de revistas, ISSN y capítulos…' };

/** Estado para el sondeo del panel. Con la propuesta ya lista, la devuelve fila a fila. */
export function estadoInspeccionManual() {
    if (!trabajo) return { activo: false };
    const t = trabajo;
    const base = {
        activo: true, sub: t.sub, enCurso: !t.fin, fase: t.fase, faseTexto: FASES[t.fase] || t.fase, detalle: t.fin ? null : (t.detalle || null),
        segundos: Math.round(((t.fin || Date.now()) - t.inicio) / 1000), carpetas: t.carpetas || null, error: t.error,
        // L-10: cuándo acabó y hasta cuándo dura la reserva (a los 30 min caduca y el vigilante puede tocar la carpeta).
        // null si no hay reserva en pie. Campos nuevos.
        acabo: t.fin ? new Date(t.fin).toISOString() : null,
        reservada_hasta: reservaHasta(t.reserva)?.toISOString() || null,
    };
    if (!t.resultado) return base;
    const { esq, r, plan, notas } = t.resultado;
    const porRuta = new Map(r.carpetas.map((c) => [c.ruta, c]));
    return {
        ...base,
        resultado: {
            raiz: esq.raiz, carpetas: esq.carpetas.length, recortado: !!esq.recortado, sinVer: esq.sin_ver || 0,
            llamadas: r.llamadas, aviso: r.aviso || null, notas,
            filas: plan.map((p) => ({
                ruta: p.ruta,
                nivel: p.ruta === '.' ? 0 : p.ruta.split('/').length,
                tipo: p.tipo, contenido: p.contenido,
                confianza: p.confianza,
                dudosa: p.confianza != null && p.confianza < UMBRAL_CONFIANZA,
                razon: porRuta.get(p.ruta)?.razon || null,
                estado: p.estado,          // nueva | actualizar | retirar | respetada | omitida
                motivo: p.motivo,
                escribible: p.estado === 'nueva' || p.estado === 'actualizar' || p.estado === 'retirar',
                resumen: resumenGuia(p.guia),
            })),
        },
    };
}

/** Escribe las guías de las carpetas elegidas (rutas relativas al árbol inspeccionado) y deja la marca. */
export async function aplicarInspeccionManual({ sub, rutas = [] }) {
    const t = trabajo;
    if (!t || t.sub !== sub || !t.resultado) return { ok: false, motivo: 'No hay una propuesta de esa carpeta (vuelve a inspeccionarla).' };
    const { esq, r, plan, notas } = t.resultado;
    const elegidas = new Set(rutas);
    const aEscribir = plan.filter((p) => ['nueva', 'actualizar', 'retirar'].includes(p.estado) && elegidas.has(p.ruta));
    // L-10: si entretanto el vigilante movió alguna carpeta (la reserva caduca a los 30 min), escribir las guías fallaba
    // a mitad (ENOENT) con parte escritas y un 500. Se comprueba ANTES y no se escribe nada si falta alguna.
    const faltan = [];
    for (const p of aEscribir) {
        const abs = p.abs || (p.ruta === '.' ? t.abs : path.join(t.abs, ...p.ruta.split('/')));
        const st = await fs.stat(abs).catch(() => null);
        if (!st?.isDirectory()) faltan.push(p.ruta);
    }
    if (faltan.length) {
        return {
            ok: false, faltan,
            motivo: `${faltan.length} carpeta(s) de la propuesta ya no están (el Vigilante pudo moverlas): ${faltan.slice(0, 5).join(', ')}`
                + `${faltan.length > 5 ? '…' : ''}. No se ha escrito ninguna guía: vuelve a inspeccionar.`,
        };
    }
    // Origen 'panel': las APROBASTE tú. La inspección automática las respeta como tuyas (si una subcarpeta se revisó
    // aquí, la de arriba se inspeccionará entera cuando le toque, pero no le reescribirá esto); una nueva
    // inspección desde el panel sí puede actualizarlas, porque repetirla es decisión tuya.
    for (const p of aEscribir) if (p.guia) p.guia = { ...p.guia, perfil: { ...(p.guia.perfil || {}), origen: 'panel' } };
    const escritas = await escribirGuias(aEscribir);
    const retiradas = aEscribir.filter((p) => p.estado === 'retirar').length;

    // La marca, solo en una carpeta de PRIMER nivel del Inbox: es la unidad con la que trabaja el vigilante.
    let marcada = false;
    if (t.abs === t.reserva) {
        const dudosas = plan.filter((p) => p.guia && !elegidas.has(p.ruta) && p.confianza != null && p.confianza < UMBRAL_CONFIANZA)
            .map((p) => ({ ruta: p.ruta, tipo: p.tipo, contenido: p.contenido, motivo: 'dudosa: no marcada en el panel' }));
        await registrarInspeccion(t.abs, { esq, r, escritas: aEscribir.filter((p) => p.guia), notas, dudosas, segundos: Math.round((t.fin - t.inicio) / 1000), origen: 'panel' });
        marcada = true;
    }
    liberarCarpeta(t.reserva);
    trabajo = null;
    return { ok: true, escritas, retiradas, marcada };
}

/** Descarta la propuesta (o la inspección en curso) y libera la carpeta para el vigilante. */
export function descartarInspeccionManual({ sub }) {
    const t = trabajo;
    if (!t || t.sub !== sub) return { ok: true };
    if (!t.fin) { t.descartar = true; return { ok: true, pendiente: true }; }   // termina y se descarta sola
    liberarCarpeta(t.reserva);
    trabajo = null;
    return { ok: true };
}
