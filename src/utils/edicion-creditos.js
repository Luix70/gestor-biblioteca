/**
 * LA EDICIÓN SEGÚN LA PÁGINA DE CRÉDITOS: en qué año se publicó por primera vez el texto de ESTE fichero, y si los
 * créditos dicen que es una edición posterior (segunda, revisada, «this edition published…»).
 *
 * Para qué (27-dic): el año guardado en la ficha es el del ISBN que se consultó, y el impreso, la rústica y el ebook
 * de UNA edición llevan cada uno el suyo. «Battles of the Dark Ages» (Marren, Pen & Sword): el PDF con el ISBN de la
 * tapa dura (2006) y el AZW3 con el de la rústica (2009) tenían la misma página de créditos —«First published in
 * Great Britain in 2006 by Pen & Sword Military… Copyright © Peter Marren 2006»—, pero la regla de misma edición los
 * separaba por «año de edición distinto». Con los créditos de los dos diciendo el mismo año y ninguna edición
 * posterior, es la misma edición (misma-edicion·clasificarMismaEdicion, opción `creditosEdicion`).
 *
 * Conservador (regla del usuario: distinto año de edición ⇒ separadas): cualquier señal de edición posterior en los
 * créditos de una de las fichas (o dos años de copyright distintos) deja la decisión al año guardado.
 */
import { textoCreditosDeArchivo } from './isbn-archivo.js';
import { carpetaDeDoc, archivoOriginal } from '../mantenimiento/util-mantenimiento.js';

const AÑO = String.raw`(1[5-9]\d\d|20[0-4]\d)`;

// Señales de la página de créditos: solo se mira el texto a su alrededor (en un PDF, las 15 primeras páginas
// incluyen el prólogo, que puede contar cuándo se publicó otra cosa).
const RE_ANCLA = /©|\(c\)\s*(?:1[5-9]|20)\d\d|copyright|all rights reserved|derechos reservados|reservados todos|tous droits|alle rechte|\bISBN\b/gi;
const VENTANA = 700;

// Primera publicación: «First published in Great Britain in 2006 by…», «Originally published 1998», «Primera edición:
// marzo de 2006», «1.ª edición: 2006», «Première édition 2006», «Erstmals erschienen 2006».
const RE_PRIMERA = new RegExp(String.raw`(?:(?:first|originally)\s+published|primera\s+edici[oó]n|1\.?\s*[ªa]\s*edici[oó]n|premi[eè]re\s+[ée]dition|publi[ée]\s+pour\s+la\s+premi[eè]re\s+fois|erstmals\s+(?:erschienen|ver[öo]ffentlicht)|erstausgabe)\b[^;\n]{0,150}?\b${AÑO}\b`, 'gi');
// Copyright con su año: «Copyright © Peter Marren 2006», «© 2006, 2009 by…», «(c) 1998».
const RE_COPYRIGHT = new RegExp(String.raw`(?:©|\(c\)|copyright)(?:\s*©)?([^\n;]{0,80})`, 'gi');
const RE_AÑO = new RegExp(String.raw`\b${AÑO}\b`, 'g');
const RE_PERMISO = /permission|permiso|reprinted|reproduced|courtesy|cortes[ií]a|excerpt|extract|quoted|used with|material from/i;
const RE_FIN_COPYRIGHT = /\.\s|\b(?:acts?|law|laws|ley|designs|convention|union|notice|page)\b/i;
// Edición POSTERIOR o distinta de la primera.
const RE_NUEVA = new RegExp([
    String.raw`\b(?:second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d{1,2}\s*(?:nd|rd|th))\s+(?:revised\s+|updated\s+|expanded\s+|new\s+)?edition\b`,
    String.raw`\b(?:revised|updated|expanded|enlarged|new)\s+(?:and\s+(?:updated|expanded|revised)\s+)?edition\b`,
    // «this edition» sí; «this electronic/ebook edition» es el formato, no otra edición.
    String.raw`\bthis\s+(?!(?:electronic|e-?book|digital|kindle|e-?pub|online)\b)(?:\w+\s+){0,2}edition\b`,
    String.raw`\b(?:segunda|tercera|cuarta|quinta|sexta|nueva)\s+edici[oó]n\b`,
    String.raw`\b(?:[2-9]|\d{2})\.?\s*[ªa]\s*edici[oó]n\b`,
    String.raw`\bedici[oó]n\s+(?:revisada|ampliada|corregida|actualizada)\b`,
    String.raw`\besta\s+edici[oó]n\b`,
    String.raw`\b(?:deuxi[eè]me|troisi[eè]me|nouvelle)\s+[ée]dition\b|\bcette\s+[ée]dition\b`,
    String.raw`\b(?:zweite|dritte|neue|überarbeitete)\s+auflage\b|\b\d+\.\s*auflage\b`,
].join('|'), 'i');

/** Trozos del texto alrededor de las señales de créditos (unidos; sin solapar). */
function ventanas(texto) {
    const t = String(texto || '');
    const tramos = [];
    for (const m of t.matchAll(RE_ANCLA)) {
        const a = Math.max(0, m.index - VENTANA), z = Math.min(t.length, m.index + VENTANA);
        const ult = tramos[tramos.length - 1];
        if (ult && a <= ult[1]) ult[1] = Math.max(ult[1], z); else tramos.push([a, z]);
    }
    return tramos.map(([a, z]) => t.slice(a, z));
}

/**
 * Lo que dicen los créditos de la edición de este texto. Pura.
 * @returns {{ año: number|null, nueva: boolean, señal: string|null }}
 *   · año: el de la primera publicación; si no lo dice, el del copyright (el menor);
 *   · nueva: los créditos hablan de una edición posterior/revisada, o el copyright lleva dos años distintos.
 */
export function edicionDeCreditos(texto) {
    const trozos = ventanas(texto);
    if (!trozos.length) return { año: null, nueva: false, señal: null };
    const zona = trozos.join('\n');
    const nueva = zona.match(RE_NUEVA);
    const primeras = [...zona.matchAll(RE_PRIMERA)].map((m) => Number(m[1]));
    const copys = new Set();
    for (const m of zona.matchAll(RE_COPYRIGHT)) {
        // El © de un texto AJENO citado con permiso («material from Babinger… © 1978 Princeton University Press,
        // reprinted by permission») no es el de este libro.
        if (RE_PERMISO.test(zona.slice(Math.max(0, m.index - 150), m.index + 150))) continue;
        // Lo que sigue a «copyright» hasta el fin de la frase, sin las leyes («U.S. Copyright Act of 1976», «the
        // Copyright, Designs and Patents Act 1988»: Pen & Sword lo imprime en todos sus créditos).
        const cola = m[1].split(RE_FIN_COPYRIGHT)[0];
        for (const a of cola.matchAll(RE_AÑO)) copys.add(Number(a[1]));
    }
    const actual = new Date().getFullYear() + 1;
    const validos = (l) => l.filter((a) => a <= actual);
    const p = validos(primeras), c = validos([...copys]);
    const año = p.length ? Math.min(...p) : c.length ? Math.min(...c) : null;
    if (nueva) return { año, nueva: true, señal: nueva[0] };
    if (new Set(c).size > 1) return { año, nueva: true, señal: `copyright de varios años (${[...new Set(c)].sort().join(', ')})` };
    // Primera publicación y copyright que no casan (© 2009 sobre un «first published 2006»): otra edición.
    if (p.length && c.length && Math.min(...c) !== Math.min(...p)) return { año, nueva: true, señal: 'copyright de otro año que la primera publicación' };
    return { año, nueva: false, señal: p.length ? 'primera publicación' : c.length ? 'copyright' : null };
}

/**
 * Los créditos del fichero de cada ficha: Map id → { año, nueva, señal } (sin fichero o sin créditos: no está).
 * Lee del disco (PDF: 15 páginas; EPUB/MOBI: lo justo), así que se pide solo para los grupos que lo necesitan.
 */
export async function edicionesDeCreditosDe(docs) {
    const m = new Map();
    for (const d of docs) {
        const abs = d?.nombre_archivo ? await archivoOriginal(carpetaDeDoc(d), d.nombre_archivo).catch(() => null) : null;
        if (!abs) continue;
        const e = edicionDeCreditos(await textoCreditosDeArchivo(abs));
        if (e.año || e.nueva) m.set(String(d._id), e);
    }
    return m;
}

/**
 * ¿Dicen los créditos de TODAS las fichas la misma edición? El mismo año de primera publicación, ninguna edición
 * posterior, y ese año no es posterior a ningún año guardado (una reimpresión no puede ser anterior a la primera
 * publicación: si lo es, el año guardado o los créditos son de otra cosa).
 * @param añosFicha  los años de edición guardados (los que se compararon)
 */
export function mismaEdicionPorCreditos(docs, creditosEdicion, añosFicha) {
    if (!creditosEdicion || docs.length < 2) return null;
    const es = docs.map((d) => creditosEdicion.get(String(d._id)));
    if (es.some((e) => !e || !e.año || e.nueva)) return null;
    const años = new Set(es.map((e) => e.año));
    if (años.size !== 1) return null;
    const [año] = años;
    if ([...(añosFicha || [])].some((a) => a < año)) return null;
    return año;
}
