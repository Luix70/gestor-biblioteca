/**
 * PROXY DE IMAGEN (admin): baja una imagen remota y la sirve desde NUESTRO origen, para poder conformarla en el
 * navegador (canvas) sin CORS. Una sola función para las dos rutas que lo sirven:
 *   · GET /api/proxy-imagen?url=…            — la de siempre (sesión de /api: cabecera Authorization o ?token=);
 *   · GET /recursos/_proxy-imagen?url=…      — la nueva (2-ene, encargo 32 de BiblioLud, AG-1): con la COOKIE de
 *     /recursos, para que un `<img>` no tenga que llevar el testigo de sesión en la dirección (historial, registros,
 *     Referer). Va DENTRO de /recursos porque la cookie es `Path=/recursos`: en «/recursos-proxy» no viajaría.
 *
 * La descarga la hace `descargarImagenSegura` (encargo 24, Y-1/Y-4): solo http/https, el nombre resuelto y cada
 * dirección comprobada en cada salto, conexión a la comprobada, tope de bytes durante la descarga, tipo por los
 * bytes. Códigos: 400 (url, esquema o destino no permitido), 413 (demasiado grande), 415 (no es una imagen), 502 (no
 * disponible). Respuesta con `nosniff` y `no-store`.
 */
import { descargarImagenSegura } from './descarga-segura.js';

const TIPOS = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const POR_CODIGO = {
    ESQUEMA: [400, 'url o esquema no permitido'],
    DESTINO_PRIVADO: [400, 'destino no permitido'],
    DEMASIADO_GRANDE: [413, 'imagen demasiado grande'],
    NO_ES_IMAGEN: [415, 'no es una imagen'],
};

/** Sirve en `res` la imagen de `req.query.url` (quien llama ya ha comprobado que es un administrador). */
export async function servirImagenRemota(req, res) {
    try {
        const url = String(req.query.url || '');
        let d;
        try {
            d = await descargarImagenSegura(url, { timeoutMs: 12000 });
        } catch (e) {
            const [estado, texto] = POR_CODIGO[e.codigo] || [502, 'no disponible'];
            res.setHeader('Cache-Control', 'no-store');
            return res.status(estado).send(texto);
        }
        res.setHeader('Content-Type', TIPOS[d.tipo]);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(d.buffer);
    } catch {
        res.status(500).send('error');
    }
}
