/**
 * Lector MOBI / AZW / AZW3 (Kindle/Mobipocket) SIN dependencias — PalmDB + cabecera MOBI/EXTH en JS puro
 * (apto para el Atom: nada nativo/SIMD). Extrae metadatos (título, autor(es), editorial, ISBN) y, best-effort,
 * la PORTADA embebida (registro de imagen apuntado por EXTH 201). DETECTA DRM (cifrado Mobipocket): un fichero
 * cifrado no se puede leer y el orquestador lo OMITE (→ testigo .noborrar en el Inbox, sin borrarlo).
 *
 * AZW = MOBI con envoltorio Amazon (mismo formato interno; sin DRM se lee igual). AZW3/KF8 lleva el texto en
 * HTML tipo EPUB, pero título/EXTH/portada se leen con esta misma cabecera. Con DRM de Kindle NO se puede
 * (requiere la clave del dispositivo) → se detecta y se omite.
 *
 * Formato de retorno: { drm:boolean, titulo, autores:string[], editorial, isbn, idioma, portada:{buf,ext}|null, error? }
 * Referencia del formato: https://wiki.mobileread.com/wiki/MOBI
 */
import fs from 'node:fs/promises';

// Firmas de imagen para localizar/validar el registro de portada (evita devolver basura si el offset falla).
const IMG_MAGIC = [
    { sig: [0xFF, 0xD8, 0xFF], ext: 'jpg' },
    { sig: [0x89, 0x50, 0x4E, 0x47], ext: 'png' },
    { sig: [0x47, 0x49, 0x46, 0x38], ext: 'gif' },
];
const magiaImagen = (buf) => {
    for (const m of IMG_MAGIC) if (buf.length >= m.sig.length && m.sig.every((b, i) => buf[i] === b)) return m.ext;
    return null;
};

// Texto EXTH/fullName: utf-8 (encoding 65001) o cp1252/latin1; se recortan NUL de relleno y se decodifican las
// entidades HTML que algunos conversores dejan («Beowulf&#x2019;s Ecstatic…», «Tutankhamun&#8217;s Trumpet»).
const decodificar = (buf, encoding) => {
    let t;
    try { t = buf.toString(encoding === 65001 ? 'utf8' : 'latin1'); }
    catch { t = buf.toString('latin1'); }
    return decodificarEntidades(t.replace(/\0+$/, '')).trim();
};

// Entidades HTML → caracteres («&#x0026;» → «&», «&nbsp;» → espacio).
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', ndash: '–', mdash: '—',
    rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
function decodificarEntidades(t) {
    return String(t)
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ' '; } })
        .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ' '; } })
        .replace(/&([a-z]+);/gi, (m, n) => ENTIDADES[n.toLowerCase()] ?? m);
}

/**
 * Lee un fichero MOBI/AZW/AZW3. Nunca lanza por contenido corrupto (devuelve { error }); solo relanza un
 * error de E/S al leer el fichero. `drm:true` ⇒ cifrado (no legible) — el llamante debe OMITIRLO.
 */
export async function leerMobi(ruta) {
    const data = await fs.readFile(ruta);
    if (data.length < 78) return { drm: false, error: 'fichero demasiado corto' };

    // --- Lista de registros PalmDB (cabecera de 78 bytes + N entradas de 8) ---
    const numRegistros = data.readUInt16BE(76);
    if (!numRegistros || 78 + numRegistros * 8 > data.length) return { drm: false, error: 'cabecera PalmDB inválida' };
    const offsets = [];
    for (let i = 0; i < numRegistros; i++) offsets.push(data.readUInt32BE(78 + i * 8));
    offsets.push(data.length); // centinela para delimitar el último registro
    const registro = (i) => data.subarray(offsets[i], offsets[i + 1]);

    const r0 = registro(0);
    if (r0.length < 16) return { drm: false, error: 'registro 0 corto' };

    // --- PalmDOC header: tipo de CIFRADO en los bytes 12..13 (0=ninguno, 1/2=DRM Mobipocket/Kindle) ---
    if (r0.readUInt16BE(12) !== 0) return { drm: true };

    let titulo = '', autores = [], editorial = '', isbn = '', idioma = '', portada = null, encoding = 1252;

    // --- Cabecera MOBI (magic "MOBI" en el offset 16 del registro 0) ---
    if (r0.length >= 20 && r0.toString('ascii', 16, 20) === 'MOBI') {
        encoding = r0.readUInt32BE(28);
        const mobiLen = r0.readUInt32BE(20);
        // Título completo: (offset, longitud) desde el inicio del registro 0.
        const fnOff = r0.readUInt32BE(84);
        const fnLen = r0.readUInt32BE(88);
        if (fnOff && fnLen && fnOff + fnLen <= r0.length) titulo = decodificar(r0.subarray(fnOff, fnOff + fnLen), encoding);

        // --- EXTH (presente si el bit 6 de las flags en 0x80 está activo) ---
        const exthFlags = r0.length >= 132 ? r0.readUInt32BE(128) : 0;
        let coverOffset = -1;
        if (exthFlags & 0x40) {
            const exthStart = 16 + mobiLen;
            if (r0.length >= exthStart + 12 && r0.toString('ascii', exthStart, exthStart + 4) === 'EXTH') {
                const nRec = r0.readUInt32BE(exthStart + 8);
                let p = exthStart + 12;
                for (let i = 0; i < nRec && p + 8 <= r0.length; i++) {
                    const tipo = r0.readUInt32BE(p);
                    const len = r0.readUInt32BE(p + 4);
                    if (len < 8 || p + len > r0.length) break;
                    const val = r0.subarray(p + 8, p + len);
                    if (tipo === 100) { const a = decodificar(val, encoding); if (a) autores.push(a); }        // author
                    else if (tipo === 101 && !editorial) editorial = decodificar(val, encoding);              // publisher
                    else if (tipo === 104 && !isbn) isbn = decodificar(val, encoding).replace(/[^0-9Xx]/g, ''); // isbn
                    else if (tipo === 503 && !titulo) titulo = decodificar(val, encoding);                    // updated title
                    else if (tipo === 524 && !idioma) idioma = decodificar(val, encoding).toLowerCase().split(/[-_]/)[0]; // language
                    else if (tipo === 201 && val.length === 4) coverOffset = val.readUInt32BE(0);             // cover offset
                    p += len;
                }
            }
        }

        // --- Portada (best-effort): registro (primera-imagen + coverOffset), validado por firma ---
        if (coverOffset >= 0 && coverOffset < 0xFFFFFFFF) {
            let primeraImagen = -1;
            for (let i = 1; i < numRegistros; i++) {
                if (magiaImagen(registro(i))) { primeraImagen = i; break; }
            }
            if (primeraImagen >= 0) {
                const idx = primeraImagen + coverOffset;
                if (idx > 0 && idx < numRegistros) {
                    const rr = registro(idx);
                    const ext = magiaImagen(rr);
                    if (ext) portada = { buf: Buffer.from(rr), ext };
                }
            }
        }
    } else {
        // Sin cabecera MOBI reconocible: el nombre PalmDB (32 bytes) sirve de título tentativo.
        titulo = decodificar(data.subarray(0, 32), 1252);
    }

    autores = [...new Set(autores.map((a) => a.trim()).filter(Boolean))];
    // Idioma: el código de dos letras del EXTH 524 («en», «en-US»); otro valor («und», «eng»…) no se adivina aquí.
    if (!/^[a-z]{2}$/.test(idioma) || idioma === 'un') idioma = '';
    return { drm: false, titulo: titulo || '', autores, editorial: editorial || '', isbn: isbn || '', idioma, portada };
}

/**
 * Enumera TODAS las imágenes EMBEBIDAS de un MOBI/AZW/AZW3 (portada + figuras): recorre los registros PalmDB
 * y devuelve los que empiezan por una firma de imagen (JPEG/PNG/GIF). Para el «Extraer del documento» del
 * panel (mobi es texto reflowable: no hay «páginas», pero sí imágenes embebidas). No lanza por contenido
 * corrupto. `drm:true` ⇒ cifrado (no legible).
 * @returns {{ drm:boolean, total:number, imagenes:{buf:Buffer, ext:string}[] }}
 */
export async function leerImagenesMobi(ruta, { max = 60, minBytes = 256 } = {}) {
    const data = await fs.readFile(ruta);
    const vacio = { drm: false, total: 0, imagenes: [] };
    if (data.length < 78) return vacio;
    const numRegistros = data.readUInt16BE(76);
    if (!numRegistros || 78 + numRegistros * 8 > data.length) return vacio;
    const offsets = [];
    for (let i = 0; i < numRegistros; i++) offsets.push(data.readUInt32BE(78 + i * 8));
    offsets.push(data.length);
    const registro = (i) => data.subarray(offsets[i], offsets[i + 1]);
    const r0 = registro(0);
    if (r0.length >= 16 && r0.readUInt16BE(12) !== 0) return { drm: true, total: 0, imagenes: [] }; // cifrado

    const imagenes = [];
    for (let i = 1; i < numRegistros && imagenes.length < max; i++) {
        const rr = registro(i);
        if (rr.length < minBytes) continue;             // descarta restos minúsculos (íconos 1×1, basura)
        const ext = magiaImagen(rr);
        if (ext) imagenes.push({ buf: Buffer.from(rr), ext });
    }
    return { drm: false, total: imagenes.length, imagenes };
}

// Descompresión PalmDOC (LZ77) de un registro de texto MOBI. Con guardas para no salirse de rango si el
// registro está corrupto (nunca lanza).
function descomprimirPalmDoc(buf) {
    const out = [];
    let i = 0;
    while (i < buf.length) {
        const c = buf[i++];
        if (c === 0) out.push(0);
        else if (c <= 8) { for (let j = 0; j < c && i < buf.length; j++) out.push(buf[i++]); } // literales
        else if (c <= 0x7f) out.push(c);                                                        // ASCII directo
        else if (c <= 0xbf) {                                                                   // back-reference
            if (i >= buf.length) break;
            const c2 = buf[i++];
            const dist = (((c << 8) | c2) >> 3) & 0x7ff;
            const len = (c2 & 7) + 3;
            const start = out.length - dist;
            if (start < 0 || dist === 0) break;
            for (let j = 0; j < len; j++) out.push(out[start + j] ?? 32);
        } else { out.push(32); out.push(c ^ 0x80); }                                            // espacio + carácter
    }
    return Buffer.from(out);
}

/**
 * COLAS de un registro de texto («trailing entries»): bytes que el MOBI añade al FINAL de cada registro (índices de
 * navegación, el resto de un carácter multibyte) y que NO son texto comprimido. `flags` = el campo «extra data
 * flags» de la cabecera MOBI (registro 0, offset 0xF2): cada bit desde el 1 es una cola de tamaño codificado hacia
 * atrás; el bit 0, la cola multibyte. Sin quitarlas, la descompresión HUFF lee basura al final (y PalmDOC añade
 * algún carácter suelto). Referencia: Calibre, mobi/reader · getSizeOfTrailingDataEntries.
 */
function tamanoColas(rec, flags) {
    const colaHaciaAtras = (fin) => {
        let res = 0, bits = 0;
        while (fin > 0) {
            const v = rec[fin - 1];
            res |= (v & 0x7f) << bits;
            bits += 7;
            fin--;
            if ((v & 0x80) || bits >= 28) break;
        }
        return res;
    };
    let n = 0;
    for (let f = flags >> 1; f; f >>= 1) if (f & 1) n += colaHaciaAtras(rec.length - n);
    if ((flags & 1) && rec.length - n - 1 >= 0) n += (rec[rec.length - n - 1] & 0x3) + 1;
    return Math.min(n, rec.length);
}

/**
 * Descompresor HUFF/CDIC (la compresión de los MOBI/AZW3 que genera Amazon: código de Huffman sobre un diccionario
 * de frases, que a su vez pueden estar comprimidas). `registros` = el registro HUFF y los CDIC que le siguen (la
 * cabecera MOBI dice dónde empiezan y cuántos son: offsets 0x70/0x74 del registro 0). Devuelve una función que
 * descomprime un registro de texto, o null si las tablas no son válidas. Nunca lanza con datos corruptos: corta.
 * Referencia: Calibre, ebooks/mobi/huffcdic.py (HuffReader), mismo algoritmo.
 */
function lectorHuffCdic(registros) {
    const huff = registros[0];
    if (!huff || huff.length < 24 || huff.toString('latin1', 0, 4) !== 'HUFF') return null;
    const off1 = huff.readUInt32BE(8), off2 = huff.readUInt32BE(12);
    if (off1 + 256 * 4 > huff.length || off2 + 64 * 4 > huff.length) return null;
    const pot = (k) => 2 ** k;   // potencias sin desbordar los 32 bits de los operadores de bits de JS
    // Tabla 1: por los 8 bits altos del código → longitud, si es terminal y el código máximo.
    const dict1 = [];
    for (let i = 0; i < 256; i++) {
        const v = huff.readUInt32BE(off1 + i * 4);
        const largo = v & 0x1f;
        dict1.push({ largo, terminal: !!(v & 0x80), maximo: (Math.floor(v / 256) + 1) * pot(32 - largo) - 1 });
    }
    // Tabla 2: código mínimo y máximo por longitud (1..32).
    const minimo = [0], maximo = [pot(32) - 1];
    for (let l = 1; l <= 32; l++) {
        minimo.push(huff.readUInt32BE(off2 + (l - 1) * 8) * pot(32 - l));
        maximo.push((huff.readUInt32BE(off2 + (l - 1) * 8 + 4) + 1) * pot(32 - l) - 1);
    }
    // Diccionario de frases: cada CDIC trae hasta 2^bits frases; la marca 0x8000 = la frase ya está descomprimida.
    const frases = [];
    for (const cdic of registros.slice(1)) {
        if (!cdic || cdic.length < 16 || cdic.toString('latin1', 0, 4) !== 'CDIC') break;
        const total = cdic.readUInt32BE(8), bits = cdic.readUInt32BE(12);
        const n = Math.min(pot(bits), total - frases.length);
        for (let i = 0; i < n && 16 + i * 2 + 2 <= cdic.length; i++) {
            const off = cdic.readUInt16BE(16 + i * 2);
            if (18 + off > cdic.length) { frases.push({ buf: Buffer.alloc(0), lista: true }); continue; }
            const lon = cdic.readUInt16BE(16 + off);
            frases.push({ buf: cdic.subarray(18 + off, 18 + off + (lon & 0x7fff)), lista: !!(lon & 0x8000) });
        }
    }
    if (!frases.length) return null;

    const descomprimir = (datos, prof = 0) => {
        if (prof > 32) return Buffer.alloc(0);   // frases que se citan a sí mismas: fichero corrupto
        const relleno = Buffer.concat([datos, Buffer.alloc(8)]);
        let bitsQuedan = datos.length * 8;
        let pos = 0;
        let x = relleno.readBigUInt64BE(0);
        let n = 32;
        const trozos = [];
        for (;;) {
            if (n <= 0) {
                pos += 4;
                if (pos + 8 > relleno.length) break;
                x = relleno.readBigUInt64BE(pos);
                n += 32;
            }
            const codigo = Number((x >> BigInt(n)) & 0xffffffffn);
            let { largo, terminal, maximo: max } = dict1[codigo >>> 24];
            if (!largo) break;
            if (!terminal) {
                while (largo < 32 && codigo < minimo[largo]) largo++;
                max = maximo[largo];
            }
            n -= largo;
            bitsQuedan -= largo;
            if (bitsQuedan < 0) break;
            const r = Math.floor((max - codigo) / pot(32 - largo));
            const frase = frases[r];
            if (!frase) break;
            if (!frase.lista) {
                // Frase comprimida: se descomprime una vez y se guarda ya lista.
                frase.lista = true;
                frase.buf = descomprimir(frase.buf, prof + 1);
            }
            trozos.push(frase.buf);
        }
        return Buffer.concat(trozos);
    };
    return descomprimir;
}

/**
 * Los registros de TEXTO de un MOBI/AZW/AZW3, listos para descomprimir uno a uno (cada registro se descomprime por
 * separado: se puede leer el principio y el final sin pasar por el medio). Compresión: ninguna, PalmDOC o HUFF/CDIC.
 * @returns {{ drm?:true, noSoportado?:true, numTexto:number, encoding:number, leer:(i:number)=>Buffer }}
 */
function abrirTextoMobi(data) {
    const nada = { numTexto: 0, encoding: 1252, leer: () => Buffer.alloc(0) };
    if (data.length < 78) return nada;
    const numRegistros = data.readUInt16BE(76);
    if (!numRegistros || 78 + numRegistros * 8 > data.length) return nada;
    const offsets = [];
    for (let i = 0; i < numRegistros; i++) offsets.push(data.readUInt32BE(78 + i * 8));
    offsets.push(data.length);
    const registro = (i) => data.subarray(offsets[i], offsets[i + 1]);
    const r0 = registro(0);
    if (r0.length < 16) return nada;
    if (r0.readUInt16BE(12) !== 0) return { ...nada, drm: true };      // cifrado
    const compresion = r0.readUInt16BE(0);                              // 1=ninguna, 2=PalmDOC, 17480=HUFF/CDIC
    const numRegTexto = r0.readUInt16BE(8);
    const esMobi = r0.length >= 32 && r0.toString('ascii', 16, 20) === 'MOBI';
    const encoding = esMobi ? r0.readUInt32BE(28) : 1252;
    // Colas de cada registro de texto (ver tamanoColas): el campo existe con una cabecera MOBI de 0xE4+ bytes.
    const flagsColas = esMobi && r0.readUInt32BE(20) >= 0xE4 && r0.length >= 0xF4 ? r0.readUInt16BE(0xF2) : 0;
    let descomprimir;
    if (compresion === 1) descomprimir = (b) => Buffer.from(b);
    else if (compresion === 2) descomprimir = descomprimirPalmDoc;
    else if (compresion === 17480 && esMobi && r0.length >= 0x78) {
        // HUFF/CDIC (26-dic: la de los AZW3 de Amazon; antes «Compresión no soportada» en casi todos).
        const primero = r0.readUInt32BE(0x70), cuantos = r0.readUInt32BE(0x74);
        const regs = [];
        for (let i = 0; i < cuantos && primero + i < numRegistros; i++) regs.push(registro(primero + i));
        descomprimir = lectorHuffCdic(regs);
    }
    if (!descomprimir) return { ...nada, noSoportado: true };
    return {
        numTexto: Math.min(numRegTexto, numRegistros - 1),
        encoding,
        leer: (i) => {
            const rec = registro(i);
            return descomprimir(rec.subarray(0, rec.length - (flagsColas ? tamanoColas(rec, flagsColas) : 0)));
        },
    };
}

// HTML → texto plano: sin etiquetas, con las entidades decodificadas.
function textoPlano(html) {
    return decodificarEntidades(String(html)
        .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<\/?(?:p|div|br|h\d|li|tr|blockquote)\b[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' '))
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n');
}

/**
 * TEXTO donde puede estar la página de CRÉDITOS de un MOBI/AZW/AZW3: el PRINCIPIO y el FINAL del libro (Hachette,
 * Hyperion y otras la ponen al final: «… About the Author · Copyright»). Texto plano, las dos partes separadas por
 * una línea en blanco larga (para que una señal de copyright de una no valga a un ISBN de la otra). Nunca lanza:
 * '' con DRM, compresión no soportada o error de lectura. Medido 27-dic: el EXTH del AZW3 de «1453» (Crowley) no trae
 * ISBN y sus créditos, al final, el «eBook Edition ISBN» del EPUB — sin leerlos, la ficha tomó el de otra edición.
 */
export async function textoCreditosMobi(ruta, { cabeza = 60000, cola = 40000 } = {}) {
    try {
        const t = abrirTextoMobi(await fs.readFile(ruta));
        if (!t.numTexto) return '';
        const dec = (bufs) => Buffer.concat(bufs).toString(t.encoding === 65001 ? 'utf8' : 'latin1');
        const delante = [];
        let n = 0, ultimoDelante = 0;
        for (let i = 1; i <= t.numTexto && n < cabeza * 2; i++) { const b = t.leer(i); delante.push(b); n += b.length; ultimoDelante = i; }
        const detras = [];
        n = 0;
        for (let i = t.numTexto; i > ultimoDelante && n < cola * 2; i--) { const b = t.leer(i); detras.unshift(b); n += b.length; }
        const a = textoPlano(dec(delante)).slice(0, cabeza);
        const z = detras.length ? textoPlano(dec(detras)).slice(-cola) : '';
        return z ? `${a}\n${' '.repeat(2000)}\n${z}` : a;
    } catch {
        return '';
    }
}

/**
 * HTML (best-effort) del comienzo de un MOBI/AZW/AZW3, para RASTERIZAR una «página» conservando la
 * ESTRUCTURA (encabezados, negrita/cursiva, párrafos) — el navegador lo pinta con foreignObject. Descomprime
 * los registros de texto (PalmDOC / sin comprimir), retira lo no renderizable (script/style/head/img externas)
 * y conserva las etiquetas de estructura. Compresión: ninguna, PalmDOC o HUFF/CDIC; `noSoportado:true` si es otra
 * o sus tablas HUFF/CDIC no son válidas.
 * `drm:true` ⇒ cifrado.
 * @returns {{ drm:boolean, html:string, noSoportado?:boolean }}
 */
export async function leerTextoMobi(ruta, { maxChars = 4000 } = {}) {
    const t = abrirTextoMobi(await fs.readFile(ruta));
    if (t.drm) return { drm: true, html: '' };
    if (t.noSoportado) return { drm: false, html: '', noSoportado: true };
    if (!t.numTexto) return { drm: false, html: '' };
    const { encoding } = t;
    const bufs = [];
    let bytes = 0;
    for (let i = 1; i <= t.numTexto && bytes < maxChars * 4; i++) {
        const rr = t.leer(i);
        bufs.push(rr); bytes += rr.length;
    }
    const raw = Buffer.concat(bufs).toString(encoding === 65001 ? 'utf8' : 'latin1');
    // Conserva la estructura (h1-6/p/b/i/…); quita lo no renderizable y las imágenes (referencian recindex://).
    let html = raw
        .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<\/?(html|body|meta|link|base|title)[^>]*>/gi, ' ')
        .replace(/<img[^>]*>/gi, '')
        .replace(/<\/?mbp:[^>]*>/gi, ' ')
        .replace(/<a\b[^>]*>/gi, '<span>').replace(/<\/a>/gi, '</span>') // enlaces → texto (no navegan en una imagen)
        .trim();
    // Recorta a ~maxChars sin cortar en medio de una etiqueta (el DOMParser del cliente cerrará lo que quede).
    if (html.length > maxChars) {
        const g = html.indexOf('>', maxChars);
        html = html.slice(0, g > 0 && g - maxChars < 300 ? g + 1 : maxChars);
    }
    return { drm: false, html };
}
