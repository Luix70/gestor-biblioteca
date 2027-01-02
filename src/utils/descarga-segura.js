/**
 * DESCARGA SEGURA DE UNA IMAGEN REMOTA (encargo 24 de BiblioLud, Y-1 / Y-4).
 *
 * El alta por ISBN y el proxy de imágenes del panel bajaban «la dirección que se les diera» desde DENTRO de la casa:
 * con `http://192.168.1.1/` o `http://router.asus.com/` el servidor hacía de puente hacia la red local (SSRF), y lo
 * descargado se guardaba como portada, legible después. Un filtro por el TEXTO del nombre no basta: un nombre público
 * puede resolver a una IP privada, y una dirección pública puede REDIRIGIR a una privada.
 *
 * Por eso aquí, en CADA salto (la dirección pedida y cada redirección):
 *   1. solo `https:` y `http:`; sin usuario/contraseña en la dirección;
 *   2. se RESUELVE el nombre y se rechaza si ALGUNA de sus direcciones es privada, local, de enlace, CGNAT,
 *      multidifusión, reservada o «sin especificar» (también las IPv4 metidas en IPv6);
 *   3. la conexión se hace a la dirección YA COMPROBADA (`lookup` fijado), no a una que el DNS pueda cambiar entre
 *      la comprobación y la conexión;
 * y al recibir:
 *   4. tope de bytes MIENTRAS se descarga (se corta al pasarlo, no después de tenerlo todo en memoria);
 *   5. es una imagen por sus PRIMEROS BYTES (jpg/png/webp/gif), no por la cabecera que diga el servidor.
 *
 * Lanza un Error con `codigo` (ESQUEMA, DESTINO_PRIVADO, DNS, HTTP, DEMASIADO_GRANDE, NO_ES_IMAGEN,
 * DEMASIADAS_REDIRECCIONES, TIEMPO) para que quien llama pueda explicarlo.
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { firmaImagen } from './imagen-base64.js';

const MAX_BYTES_DEFECTO = 12 * 1024 * 1024;
const TIEMPO_DEFECTO_MS = 15000;
const MAX_REDIRECCIONES = 5;

function error(codigo, mensaje) {
    const e = new Error(mensaje);
    e.codigo = codigo;
    return e;
}

/** GIF además de lo que acepta `firmaImagen` (las portadas remotas a veces lo son). */
function tipoImagen(buf) {
    const t = firmaImagen(buf);
    if (t) return t;
    if (buf.length >= 6) {
        const cab = buf.subarray(0, 6).toString('ascii');
        if (cab === 'GIF87a' || cab === 'GIF89a') return 'gif';
    }
    return null;
}

/** IPv4 en número de 32 bits, o null. */
function ipv4ANumero(ip) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function enRed4(num, base, bits) {
    const b = ipv4ANumero(base);
    const mascara = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((num & mascara) >>> 0) === ((b & mascara) >>> 0);
}

// Rangos IPv4 que NO son internet pública.
const REDES_4_PROHIBIDAS = [
    ['0.0.0.0', 8],       // «esta red» / sin especificar
    ['10.0.0.0', 8],      // privada
    ['100.64.0.0', 10],   // CGNAT
    ['127.0.0.0', 8],     // bucle local
    ['169.254.0.0', 16],  // enlace local
    ['172.16.0.0', 12],   // privada (la red de casa del NAS: 172.16.0.x)
    ['192.0.0.0', 24],    // asignaciones IETF
    ['192.0.2.0', 24],    // documentación
    ['192.88.99.0', 24],  // 6to4 relay
    ['192.168.0.0', 16],  // privada
    ['198.18.0.0', 15],   // pruebas de rendimiento
    ['198.51.100.0', 24], // documentación
    ['203.0.113.0', 24],  // documentación
    ['224.0.0.0', 4],     // multidifusión
    ['240.0.0.0', 4],     // reservada + difusión 255.255.255.255
];

/** ¿Es una dirección IP que no debe alcanzarse desde el servidor? (IPv4 o IPv6, incluidas las IPv4 en IPv6). */
export function esDireccionProhibida(ip) {
    const familia = net.isIP(ip);
    if (familia === 4) {
        const num = ipv4ANumero(ip);
        return num === null || REDES_4_PROHIBIDAS.some(([base, bits]) => enRed4(num, base, bits));
    }
    if (familia === 6) {
        const x = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
        // IPv4 metida en IPv6 (::ffff:10.0.0.1, ::10.0.0.1, 64:ff9b::10.0.0.1): se juzga la IPv4.
        const v4 = x.match(/(\d+\.\d+\.\d+\.\d+)$/);
        if (v4) return esDireccionProhibida(v4[1]);
        // Forma hexadecimal de la IPv4 mapeada (::ffff:a00:1).
        const mapeada = x.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
        if (mapeada) {
            const a = parseInt(mapeada[1], 16), b = parseInt(mapeada[2], 16);
            return esDireccionProhibida(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
        }
        if (x === '::' || x === '::1') return true;                 // sin especificar / bucle local
        const primero = parseInt(x.split(':')[0] || '0', 16);
        if ((primero & 0xfe00) === 0xfc00) return true;              // fc00::/7 locales únicas (ULA)
        if ((primero & 0xffc0) === 0xfe80) return true;              // fe80::/10 enlace local
        if ((primero & 0xffc0) === 0xfec0) return true;              // fec0::/10 site-local (obsoleta)
        if ((primero & 0xff00) === 0xff00) return true;              // ff00::/8 multidifusión
        if (x.startsWith('2001:db8:') || x.startsWith('2001:0db8:')) return true; // documentación
        if (x.startsWith('100::')) return true;                      // descarte
        if (x.startsWith('2002:')) {                                 // 6to4: lleva una IPv4 dentro
            const g = x.split(':');
            const a = parseInt(g[1] || '0', 16), b = parseInt(g[2] || '0', 16);
            return esDireccionProhibida(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
        }
        return false;
    }
    return true; // no es una IP: no se acepta como dirección resuelta
}

/** Resuelve el nombre y devuelve UNA dirección pública comprobada (todas deben serlo). */
async function resolverPublica(hostname) {
    const nombre = hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(nombre)) {
        if (esDireccionProhibida(nombre)) throw error('DESTINO_PRIVADO', `destino no permitido (${nombre})`);
        return { address: nombre, family: net.isIP(nombre) };
    }
    let lista;
    try {
        lista = await dns.promises.lookup(nombre, { all: true, verbatim: true });
    } catch (e) {
        throw error('DNS', `no se pudo resolver ${nombre}: ${e.code || e.message}`);
    }
    if (!lista.length) throw error('DNS', `no se pudo resolver ${nombre}`);
    // Si UNA sola de las direcciones es interna se rechaza el nombre entero: un DNS con una pública y una privada
    // podría servir la privada en la conexión.
    const mala = lista.find((d) => esDireccionProhibida(d.address));
    if (mala) throw error('DESTINO_PRIVADO', `destino no permitido (${nombre} → ${mala.address})`);
    return lista[0];
}

/** Una petición GET a una dirección ya comprobada. Resuelve con { estado, cabeceras, cuerpo|null }. */
function pedir(url, destino, { maxBytes, timeoutMs }) {
    return new Promise((resolve, reject) => {
        const mod = url.protocol === 'https:' ? https : http;
        const opciones = {
            method: 'GET',
            hostname: url.hostname.replace(/^\[|\]$/g, ''),
            port: url.port || undefined,
            path: url.pathname + url.search,
            headers: { 'User-Agent': 'GestorBiblioteca/1.0 (portadas)', Accept: 'image/*' },
            // Conectar SOLO a la dirección comprobada: el DNS no puede cambiarla entre la comprobación y la conexión.
            // (Node moderno lo pide con `all: true` y espera una lista; el antiguo, una dirección suelta.)
            lookup: (_h, o, cb) => (o && o.all)
                ? cb(null, [{ address: destino.address, family: destino.family }])
                : cb(null, destino.address, destino.family),
            timeout: timeoutMs,
        };
        if (url.protocol === 'https:') opciones.servername = net.isIP(opciones.hostname) ? undefined : opciones.hostname;
        const req = mod.request(opciones, (res) => {
            const estado = res.statusCode || 0;
            if (estado >= 300 && estado < 400) {
                res.resume();
                return resolve({ estado, cabeceras: res.headers, cuerpo: null });
            }
            if (estado < 200 || estado >= 300) {
                res.resume();
                return reject(error('HTTP', `el servidor respondió ${estado}`));
            }
            const declarado = Number(res.headers['content-length'] || 0);
            if (declarado > maxBytes) {
                res.destroy();
                return reject(error('DEMASIADO_GRANDE', `imagen demasiado grande (${declarado} bytes)`));
            }
            const trozos = [];
            let total = 0;
            res.on('data', (t) => {
                total += t.length;
                if (total > maxBytes) {
                    res.destroy();
                    reject(error('DEMASIADO_GRANDE', `imagen demasiado grande (más de ${maxBytes} bytes)`));
                    return;
                }
                trozos.push(t);
            });
            res.on('end', () => resolve({ estado, cabeceras: res.headers, cuerpo: Buffer.concat(trozos) }));
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(error('TIEMPO', 'tiempo agotado')));
        req.on('error', (e) => reject(e.codigo ? e : error('HTTP', e.message)));
        req.end();
    });
}

/**
 * Descarga una imagen remota con todas las comprobaciones de arriba.
 * @returns {Promise<{buffer: Buffer, tipo: 'jpg'|'png'|'webp'|'gif', url: string}>}
 */
export async function descargarImagenSegura(direccion, { maxBytes = MAX_BYTES_DEFECTO, timeoutMs = TIEMPO_DEFECTO_MS } = {}) {
    let url;
    try { url = new URL(String(direccion || '')); } catch { throw error('ESQUEMA', 'dirección no válida'); }
    for (let salto = 0; salto <= MAX_REDIRECCIONES; salto++) {
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw error('ESQUEMA', `esquema no permitido (${url.protocol})`);
        if (url.username || url.password) throw error('ESQUEMA', 'la dirección no puede llevar usuario ni contraseña');
        const destino = await resolverPublica(url.hostname);
        const r = await pedir(url, destino, { maxBytes, timeoutMs });
        if (r.cuerpo) {
            const tipo = tipoImagen(r.cuerpo);
            if (!tipo) throw error('NO_ES_IMAGEN', 'lo descargado no es una imagen (jpg, png, webp o gif)');
            return { buffer: r.cuerpo, tipo, url: url.href };
        }
        const siguiente = r.cabeceras.location;
        if (!siguiente) throw error('HTTP', `redirección ${r.estado} sin destino`);
        url = new URL(siguiente, url); // cada salto se vuelve a comprobar en la siguiente vuelta
    }
    throw error('DEMASIADAS_REDIRECCIONES', `más de ${MAX_REDIRECCIONES} redirecciones`);
}
