/**
 * ZIP «STORE» (sin comprimir) ESCRITO EN STREAMING — las piezas del formato y un escritor que no carga nada entero.
 *
 * Por qué existe (encargo 23 de BiblioLud, X-3, 31-dic): «comprimir» de las utilidades del Inbox usaba adm-zip, que
 * lee TODOS los ficheros, monta el zip en memoria y lo relee entero para verificarlo. El contenedor tiene 700 MB de
 * RAM; con una carpeta de unos 300 MB ya se acercaba al OOM killer, y si la app muere corta lo que estuviera haciendo
 * (la ingesta incluida). El cbz ya se escribía lámina a lámina (empaquetar-imagenes·escribirCbz), pero leía cada
 * lámina entera, y un fichero de una carpeta cualquiera puede pesar gigas. Aquí cada fichero se copia por trozos.
 *
 * Formato: APPNOTE de PKWARE (cabecera local + datos por entrada, directorio central, registro final). Sin ZIP64: por
 * debajo de 4 GB y de 65.535 entradas (se comprueba ANTES de escribir nada). STORE porque lo que se empaqueta suele
 * estar ya comprimido (PDF, JPG, EPUB), y porque así cualquier lector lo abre sin descomprimir.
 *
 * El CRC-32 de una entrada no se sabe hasta haber leído el fichero: se escribe la cabecera local con un hueco y se
 * rellena al acabar ese fichero (se escribe en el mismo descriptor, en su desplazamiento). La verificación relee cada
 * entrada del disco, también por trozos, y compara su SHA-256 con el calculado al leer el original.
 */
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const TABLA_CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

/**
 * CRC-32 (el de ZIP). Node 18 —el del NAS— no trae `zlib.crc32`. `previo` permite calcularlo POR TROZOS:
 * crc32(b, crc32(a)) === crc32(a+b).
 */
export function crc32(buf, previo = 0) {
    let c = (previo ^ 0xffffffff) >>> 0;
    for (let i = 0; i < buf.length; i++) c = TABLA_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/** Fecha y hora en formato DOS (lo que guarda un ZIP). */
export function fechaDos(d = new Date()) {
    const hora = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const fecha = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { hora, fecha };
}

const FLAG_UTF8 = 0x0800;   // los nombres van en UTF-8 (acentos, japonés…)
const ATRIBUTO_CARPETA = 0x10;   // MS-DOS «directorio», en los atributos externos

export function cabeceraLocal(nombreBuf, crc, tam, dos) {
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);   // firma
    h.writeUInt16LE(10, 4);           // versión necesaria (1.0: STORE)
    h.writeUInt16LE(FLAG_UTF8, 6);
    h.writeUInt16LE(0, 8);            // método 0 = STORE
    h.writeUInt16LE(dos.hora, 10);
    h.writeUInt16LE(dos.fecha, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(tam, 18);         // tamaño comprimido = tamaño real (STORE)
    h.writeUInt32LE(tam, 22);
    h.writeUInt16LE(nombreBuf.length, 26);
    h.writeUInt16LE(0, 28);           // sin campo extra
    return Buffer.concat([h, nombreBuf]);
}

export function cabeceraCentral(e, dos) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);           // versión que lo creó
    h.writeUInt16LE(10, 6);           // versión necesaria
    h.writeUInt16LE(FLAG_UTF8, 8);
    h.writeUInt16LE(0, 10);           // STORE
    h.writeUInt16LE(dos.hora, 12);
    h.writeUInt16LE(dos.fecha, 14);
    h.writeUInt32LE(e.crc, 16);
    h.writeUInt32LE(e.tam, 20);
    h.writeUInt32LE(e.tam, 24);
    h.writeUInt16LE(e.nombreBuf.length, 28);
    // 30 extra, 32 comentario, 34 disco, 36 atributos internos: 0. 38 externos: «carpeta» en las entradas de carpeta.
    if (e.carpeta) h.writeUInt32LE(ATRIBUTO_CARPETA, 38);
    h.writeUInt32LE(e.offset, 42);
    return Buffer.concat([h, e.nombreBuf]);
}

export function registroFinal(n, tamCentral, offsetCentral) {
    const h = Buffer.alloc(22);
    h.writeUInt32LE(0x06054b50, 0);
    h.writeUInt16LE(n, 8);            // entradas en este disco
    h.writeUInt16LE(n, 10);           // entradas en total
    h.writeUInt32LE(tamCentral, 12);
    h.writeUInt32LE(offsetCentral, 16);
    return h;
}

/** Límites del formato sin ZIP64. */
export const MAX_ENTRADAS_ZIP = 0xfffe;
export const MAX_BYTES_ZIP = 0xfffffffe;

/** Bytes que ocupará el zip de estas entradas: para comprobar el tope y el disco ANTES de escribir. */
export function tamanoZipStore(entradas) {
    let total = 22;   // registro final
    for (const e of entradas) {
        const largo = Buffer.byteLength(e.nombre, 'utf8');
        total += 30 + largo + (e.carpeta ? 0 : e.bytes) + 46 + largo;
    }
    return total;
}

const TROZO = 1024 * 1024;   // 1 MB: la memoria que se usa, sea cual sea el fichero

/**
 * Escribe un ZIP STORE en `destino` con `entradas` = [{ nombre, abs?, bytes?, carpeta? }] (nombre = ruta interna con
 * «/»; una carpeta acaba en «/» y no lleva datos) y lo VERIFICA releyéndolo del disco. Si algo falla, borra lo que
 * escribió. Nunca sobrescribe: `destino` no debe existir (se abre con «wx»).
 * @returns {Promise<{ok:true, ruta, entradas, bytes} | {ok:false, motivo}>}
 */
export async function escribirZipStore(entradas, destino, { alProgresar } = {}) {
    if (entradas.length > MAX_ENTRADAS_ZIP) return { ok: false, motivo: `demasiadas entradas para un zip sin ZIP64 (${entradas.length})` };
    if (tamanoZipStore(entradas) > MAX_BYTES_ZIP) return { ok: false, motivo: 'el zip pasaría de 4 GB (sin ZIP64)' };
    await fs.mkdir(path.dirname(destino), { recursive: true });
    const dos = fechaDos();
    const escritas = [];
    let offset = 0;
    let fh;
    try { fh = await fs.open(destino, 'wx'); }
    catch (e) { return { ok: false, motivo: `no se pudo crear «${path.basename(destino)}»: ${e.message}` }; }
    let motivo = null;
    try {
        for (const ent of entradas) {
            const e = { nombre: ent.nombre, nombreBuf: Buffer.from(ent.nombre, 'utf8'), carpeta: !!ent.carpeta, tam: 0, crc: 0, sha: null, offset };
            if (e.carpeta) {
                const cab = cabeceraLocal(e.nombreBuf, 0, 0, dos);
                await fh.write(cab, 0, cab.length, offset);
                offset += cab.length;
                escritas.push(e);
                continue;
            }
            // Cabecera con el CRC a 0; se rellena al acabar de copiar el fichero. El tamaño es el del stat de antes:
            // si el fichero cambia mientras se copia, se nota al contar y se aborta (el zip no sería esa carpeta).
            e.tam = ent.bytes;
            const cab = cabeceraLocal(e.nombreBuf, 0, e.tam, dos);
            await fh.write(cab, 0, cab.length, offset);
            let pos = offset + cab.length, leidos = 0, crc = 0;
            const hash = crypto.createHash('sha256');
            for await (const trozo of createReadStream(ent.abs, { highWaterMark: TROZO })) {
                crc = crc32(trozo, crc);
                hash.update(trozo);
                await fh.write(trozo, 0, trozo.length, pos);
                pos += trozo.length;
                leidos += trozo.length;
                if (leidos > e.tam) break;
            }
            if (leidos !== e.tam) { motivo = `«${ent.nombre}» cambió mientras se comprimía (${leidos} bytes, se esperaban ${e.tam})`; break; }
            e.crc = crc;
            e.sha = hash.digest('hex');
            const crcBuf = Buffer.alloc(4);
            crcBuf.writeUInt32LE(crc, 0);
            await fh.write(crcBuf, 0, 4, offset + 14);
            offset = pos;
            escritas.push(e);
            if (alProgresar) alProgresar(escritas.length, entradas.length);
        }
        if (!motivo) {
            const offsetCentral = offset;
            let tamCentral = 0;
            for (const e of escritas) {
                const c = cabeceraCentral(e, dos);
                await fh.write(c, 0, c.length, offset);
                offset += c.length;
                tamCentral += c.length;
            }
            const fin = registroFinal(escritas.length, tamCentral, offsetCentral);
            await fh.write(fin, 0, fin.length, offset);
            offset += fin.length;
        }
    } catch (e) {
        motivo = motivo || `no se pudo escribir: ${e.message}`;
    } finally {
        await fh.close().catch(() => {});
    }
    if (!motivo) {
        try { motivo = await verificarZipStore(destino, escritas); } catch (e) { motivo = `el zip no se pudo releer: ${e.message}`; }
    }
    if (motivo) {
        await fs.rm(destino, { force: true }).catch(() => {});
        return { ok: false, motivo };
    }
    return { ok: true, ruta: destino, entradas: escritas.length, bytes: offset };
}

/**
 * Relee del disco cada entrada escrita (cabecera local en su desplazamiento: firma, nombre, tamaño; y sus datos por
 * trozos) y compara su SHA-256 y su CRC con los calculados al leer el original. Devuelve el motivo del fallo o null.
 */
export async function verificarZipStore(destino, escritas) {
    const fh = await fs.open(destino, 'r');
    try {
        for (const e of escritas) {
            const cab = Buffer.alloc(30);
            await fh.read(cab, 0, 30, e.offset);
            if (cab.readUInt32LE(0) !== 0x04034b50) return `la cabecera de «${e.nombre}» no es válida`;
            const largoNombre = cab.readUInt16LE(26), largoExtra = cab.readUInt16LE(28);
            const nombre = Buffer.alloc(largoNombre);
            await fh.read(nombre, 0, largoNombre, e.offset + 30);
            if (!nombre.equals(e.nombreBuf)) return `el nombre de «${e.nombre}» no coincide`;
            if (cab.readUInt32LE(22) !== e.tam || cab.readUInt32LE(14) !== e.crc) return `la cabecera de «${e.nombre}» no coincide`;
            if (e.carpeta) continue;
            const hash = crypto.createHash('sha256');
            let crc = 0, pos = e.offset + 30 + largoNombre + largoExtra, quedan = e.tam;
            const buf = Buffer.alloc(Math.min(TROZO, Math.max(1, e.tam)));
            while (quedan > 0) {
                const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, quedan), pos);
                if (!bytesRead) return `«${e.nombre}» está cortado en el zip`;
                const trozo = buf.subarray(0, bytesRead);
                crc = crc32(trozo, crc);
                hash.update(trozo);
                pos += bytesRead;
                quedan -= bytesRead;
            }
            if (crc !== e.crc || hash.digest('hex') !== e.sha) return `«${e.nombre}» no coincide byte a byte`;
        }
    } finally {
        await fh.close();
    }
    return null;
}
