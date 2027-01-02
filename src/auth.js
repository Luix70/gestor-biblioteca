import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { autenticarEnBD, verificarPasswordAdminBD, registrarNombresArranque, sesionDeCuentaVigente, refrescarCuentas, cuentasCargadas } from './utils/usuarios-db.js';
import { enlaceRetirado, antiguosValen, fijarHuellaClave } from './utils/enlaces-compartidos.js';

/**
 * Autenticación del panel. Dos roles: 'admin' (puede TODO) y 'guest' (invitado, SOLO LECTURA — GET; cualquier
 * mutación → 403). Las credenciales viven ahora en la BD (colección `usuarios`, gestionadas desde el panel);
 * el .env se conserva solo como BOOTSTRAP anti-bloqueo (el admin «Luis» y PANEL_USERS). El acceso genérico
 * compartido «guest» del .env queda DESACTIVADO: cada invitado tiene su propia credencial con nombre (para
 * poder atribuirle el registro de actividad).
 *
 * El login devuelve un token FIRMADO (HMAC) y SIN ESTADO: lleva {usuario, rol, expiración} y se valida
 * recomputando la firma → SOBREVIVE a los reinicios del contenedor (ya no hay que re-loguear tras cada
 * deploy) y dura TTL_MS (por defecto 2 días). El panel lo guarda en localStorage y lo manda en
 * `Authorization: Bearer <token>`. logout anota la huella del testigo en logs/sesiones-revocadas.json (sobrevive a
 * los reinicios) hasta que caduca.
 */
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'Luis';
const ADMIN_PASS = process.env.ADMIN_PWD || process.env.PANEL_ADMIN_PASSWORD || '';
// GUEST_PASS ya NO crea un login «guest» (desactivado): se conserva SOLO para derivar el SECRET igual que
// antes, de modo que los tokens de sesión y sobre todo los ENLACES DE COMPARTIR (QR) firmados con el secreto
// anterior SIGAN válidos tras el despliegue. Cambiar el secreto invalidaría todos los QR ya repartidos.
const GUEST_PASS = process.env.GUEST_PWD || process.env.PANEL_GUEST_PASSWORD || 'guest';
const TTL_MS = Number(process.env.PANEL_SESION_MS || 2 * 24 * 3600 * 1000); // 2 días
// Secreto para firmar los tokens. ESTABLE entre reinicios (de PANEL_TOKEN_SECRET, o derivado de las
// contraseñas) → los tokens siguen válidos tras un deploy. Cambiar una contraseña invalida los tokens.
const SECRET = process.env.PANEL_TOKEN_SECRET
    || crypto.createHash('sha256').update('gestor-panel|' + ADMIN_USER + '|' + ADMIN_PASS + '|' + GUEST_PASS).digest('hex');
// Sin PANEL_TOKEN_SECRET la clave sale de las contraseñas, sin sal (encargo 26, AA-4): quien tenga un QR o un enlace
// puede probar contraseñas contra su firma fuera de línea y, si acierta, fabricar una sesión de administrador. Se
// avisa al arrancar; fijarla a un valor aleatorio largo es decisión del propietario (anula QR, enlaces y sesiones).
if (!process.env.PANEL_TOKEN_SECRET)
    console.warn('⚠️ PANEL_TOKEN_SECRET no está definida: la clave de firma se deriva de las contraseñas (ver .env.example).');
// HUELLA CORTA de la clave (encargo 30, AE-3): 8 caracteres de un sha256 derivado (no de la clave tal cual). Cada enlace
// compartido la apunta al crearse; si la clave cambia, los enlaces dados dejan de abrir y /compartidos lo dice
// («anulado») en vez de darlos por vigentes.
fijarHuellaClave(crypto.createHash('sha256').update(SECRET + '|huella-enlaces').digest('hex').slice(0, 8));

/*
 * SESIONES CERRADAS (encargo 19 de BiblioLud, menor): el logout anota la HUELLA del testigo (no el testigo) con su
 * caducidad, y se GUARDA en disco (logs/sesiones-revocadas.json, por máquina, como estado-vigilante.json): antes vivía
 * en memoria y, tras un reinicio, una sesión cerrada y su cookie de /recursos volvían a valer hasta caducar. La misma
 * huella anula la cookie de /recursos y los testigos de libros HTML que salieron de esa sesión.
 */
const RUTA_REVOCADOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'logs', 'sesiones-revocadas.json');
const huellaSesion = (token) => crypto.createHash('sha256').update(String(token)).digest('base64url').slice(0, 16);
const revocadas = new Map();   // huella → caducidad (ms)
// CORTE: si la lista no se pudo leer, las sesiones emitidas antes de ese momento dejan de valer (encargo 26, menor).
// Antes un fichero truncado se ignoraba sin avisar y las sesiones cerradas volvían a valer: ahora falla CERRADO
// (todos vuelven a entrar una vez), se avisa y el fichero dañado se conserva al lado. Se guarda en la propia lista
// (clave «_corte») para que un reinicio no lo olvide, y se olvida solo cuando ya han caducado todas las de antes.
const CLAVE_CORTE = '_corte';
let corteSesiones = 0;
function guardarRevocadas() {
    const ahora = Date.now();
    for (const [h, exp] of revocadas) if (exp <= ahora) revocadas.delete(h);   // las caducadas ya no hace falta recordarlas
    if (corteSesiones && corteSesiones + TTL_MS < ahora) corteSesiones = 0;     // ya caducaron todas las de antes
    const datos = Object.fromEntries(revocadas);
    if (corteSesiones) datos[CLAVE_CORTE] = corteSesiones;
    try {
        fs.mkdirSync(path.dirname(RUTA_REVOCADOS), { recursive: true });
        // Escritura ATÓMICA: un temporal y rename (un corte de luz a medias no deja la lista truncada).
        const tmp = RUTA_REVOCADOS + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(datos));
        fs.renameSync(tmp, RUTA_REVOCADOS);
    } catch (e) { console.warn('⚠️ No se pudo guardar la lista de sesiones cerradas:', e.message); }
}
(function cargarRevocadas() {
    let texto;
    try { texto = fs.readFileSync(RUTA_REVOCADOS, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') return;   // primera vez: nada que recordar
        console.warn('⚠️ No se pudo leer la lista de sesiones cerradas:', e.message, '— se cierran las sesiones abiertas.');
        corteSesiones = Date.now();
        return;
    }
    try {
        const guardadas = JSON.parse(texto);
        if (!guardadas || typeof guardadas !== 'object' || Array.isArray(guardadas)) throw new Error('no es una lista');
        for (const [h, exp] of Object.entries(guardadas)) {
            if (h === CLAVE_CORTE) { if (Number(exp) + TTL_MS > Date.now()) corteSesiones = Number(exp); continue; }
            if (Number(exp) > Date.now()) revocadas.set(h, Number(exp));
        }
    } catch (e) {
        const danado = RUTA_REVOCADOS + '.danado-' + new Date().toISOString().replace(/[:.]/g, '-');
        try { fs.renameSync(RUTA_REVOCADOS, danado); } catch { /* se queda donde está */ }
        console.warn(`⚠️ La lista de sesiones cerradas está dañada (${e.message}); se conserva en ${path.basename(danado)}`
            + ' y se cierran todas las sesiones abiertas (hay que volver a entrar).');
        corteSesiones = Date.now();
        guardarRevocadas();
    }
})();
const huellaRevocada = (h) => !!h && revocadas.has(h);
// ¿Emitido antes del corte? (`emitida` en ms; sin dato, no se puede saber: se trata como anterior)
const anteriorAlCorte = (emitida) => !!corteSesiones && !(Number(emitida) >= corteSesiones);

// Los ÚNICOS roles de una sesión. Un testigo sin uno de ellos no es una sesión (T-1).
const ROLES = new Set(['admin', 'guest']);

function firmarSesion(user, role) {
    // `s: 1` marca el testigo como de SESIÓN (los anteriores no lo llevan y siguen valiendo hasta caducar).
    // `i`: cuándo se emitió, para saber si es anterior a un cambio de la cuenta (V-8). Los de antes no lo llevan: se
    // calcula de su caducidad.
    const ahora = Date.now();
    const payload = Buffer.from(JSON.stringify({ s: 1, u: user, r: role, i: ahora, exp: ahora + TTL_MS })).toString('base64url');
    const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
    return payload + '.' + sig;
}

// Usuarios de ARRANQUE (bootstrap): el admin del .env + PANEL_USERS (JSON [{user,rol,pwd}]). Son el salvavidas
// anti-bloqueo (funcionan aunque la BD falle o esté vacía); el grueso de las credenciales vive en la BD y se
// gestiona desde el panel. El «guest» genérico ya NO se crea (desactivado).
function cargarUsuarios() {
    const lista = [];
    if (ADMIN_PASS) lista.push({ user: ADMIN_USER, rol: 'admin', pwd: ADMIN_PASS });
    try {
        const extra = JSON.parse(process.env.PANEL_USERS || '');
        if (Array.isArray(extra)) for (const u of extra) {
            if (!u || !u.user || !u.pwd) continue;
            const rol = u.rol === 'admin' ? 'admin' : 'guest';
            const i = lista.findIndex(x => x.user === u.user);
            if (i >= 0) lista[i] = { user: u.user, rol, pwd: String(u.pwd) };
            else lista.push({ user: u.user, rol, pwd: String(u.pwd) });
        }
    } catch { /* PANEL_USERS mal formado → se ignora */ }
    return lista;
}
const USUARIOS = cargarUsuarios();
registrarNombresArranque(USUARIOS.map((u) => u.user));
refrescarCuentas().catch(() => {});   // la lista de cuentas vigentes, desde el arranque (V-8)

/**
 * ¿La sesión de `usuario`/`rol` emitida en `emitida` sigue valiendo para su CUENTA? (encargo 21, V-8)
 * Una de arranque (.env) vale mientras el .env la tenga con ese rol; una de la base, mientras exista, esté activa,
 * tenga ese rol y el testigo sea posterior a su último cambio de contraseña/rol/nombre/activación.
 */
function cuentaVigente(usuario, rol, emitida) {
    const deArranque = USUARIOS.some((x) => x.user === usuario && x.rol === rol && x.pwd);
    const bd = sesionDeCuentaVigente(usuario, rol, emitida);
    if (bd === true) return true;
    if (bd === false) return deArranque;   // la de la base se cortó; la del .env con ese nombre sigue
    if (deArranque) return true;
    // Ni de arranque ni de la base: con la lista de cuentas cargada, es que se BORRÓ; sin lista (la base aún no ha
    // respondido nunca), no se corta a nadie.
    return !cuentasCargadas();
}

/** ¿Hay al menos un admin de ARRANQUE (.env)? Sirve para no dejar el sistema sin ningún admin al editar la BD. */
export function hayAdminBootstrap() {
    return USUARIOS.some((u) => u.rol === 'admin' && u.pwd);
}

/** Comparación en tiempo constante (evita fugas por temporización en la contraseña). */
function igual(a, b) {
    const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export async function login(usuario, password) {
    // 1) Credenciales de la BD (lo normal: invitados y admins creados desde el panel).
    const bd = await autenticarEnBD(usuario, password).catch(() => null);
    if (bd) return { token: firmarSesion(bd.user, bd.rol), usuario: bd.user, rol: bd.rol };
    // 2) Bootstrap del .env (salvavidas: funciona aunque la BD falle o esté vacía).
    const u = USUARIOS.find((x) => x.user === usuario);
    if (u && u.pwd && igual(password, u.pwd)) return { token: firmarSesion(u.user, u.rol), usuario: u.user, rol: u.rol };
    return null;
}

/**
 * Lista de usuarios para el desplegable PÚBLICO del login (SIN contraseñas). Solo los de ARRANQUE (.env): los
 * de la BD NO se exponen aquí a propósito —enumerar todos los nombres de usuario en un endpoint público es un
 * regalo para un atacante— así que los invitados con credencial en BD TECLEAN su nombre.
 */
export function listarUsuarios() {
    return USUARIOS.map((u) => ({ user: u.user, rol: u.rol }));
}

/** Auto-login por credenciales en la URL (https://user:pwd@host): valida la cabecera Basic → sesión. */
export async function loginBasic(authHeader) {
    if (!authHeader || !authHeader.startsWith('Basic ')) return null;
    let dec; try { dec = Buffer.from(authHeader.slice(6), 'base64').toString('utf8'); } catch { return null; }
    const i = dec.indexOf(':');
    return i < 0 ? null : login(dec.slice(0, i), dec.slice(i + 1));
}

// Datos de un testigo de SESIÓN válido, con su caducidad (la usa la cookie de /recursos para durar lo mismo).
//
// SOLO UN TESTIGO DE SESIÓN VALE COMO SESIÓN (encargo 19 de BiblioLud, T-1): los enlaces de compartir se firman con
// la misma clave (no se puede cambiar sin invalidar los QR ya repartidos) y, desde N-3, el testigo de una descarga
// firmada llevaba `u` y `r` — pasaba por sesión, de administrador si la ficha la abrió uno. Ahora se rechaza todo lo
// que lleve marcas de otro tipo (compartir `c`/`d`/`dl`/`adm`, cookie `rs`, prefijo `rp`) y se exige un rol válido.
// (Las descargas firmadas usan además su propia clave: ver firmarDescarga.)
function datosSesion(token) {
    if (!token || typeof token !== 'string' || huellaRevocada(huellaSesion(token))) return null;
    const i = token.lastIndexOf('.');
    if (i < 0) return null;
    const payload = token.slice(0, i), sig = token.slice(i + 1);
    const esperado = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(esperado);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;   // firma inválida
    let data; try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    if (!data || !data.u || !data.exp || Date.now() > data.exp) return null;   // expirado / corrupto
    if (['c', 'd', 'dl', 'adj', 'adm', 't', 'rs', 'rp', 'p'].some((k) => data[k] !== undefined)) return null;   // otro tipo de testigo
    if (data.s !== undefined && data.s !== 1) return null;
    if (!ROLES.has(data.r)) return null;
    const emitida = Number.isFinite(data.i) ? data.i : data.exp - TTL_MS;
    if (anteriorAlCorte(emitida)) return null;   // la lista de sesiones cerradas se perdió: se vuelve a entrar
    if (!cuentaVigente(data.u, data.r, emitida)) return null;   // cuenta borrada/desactivada/cambiada (V-8)
    return { usuario: data.u, rol: data.r, exp: data.exp };
}

export function validar(token) {
    const d = datosSesion(token);
    return d ? { usuario: d.usuario, rol: d.rol } : null;
}

export function logout(token) {
    const d = datosSesion(token);
    if (!d) return;   // ya no vale (o nunca valió): nada que recordar
    // Una sola huella anula la sesión, su cookie de /recursos y los testigos de libros HTML que salieron de ella.
    revocadas.set(huellaSesion(token), d.exp);
    guardarRevocadas();
}

/*
 * ─── COOKIE DE /recursos (encargo 17 de BiblioLud, 30-dic) ───────────────────────────────────────────────────────
 * Un <img>, un <audio> o el lector de PDF no pueden mandar `Authorization`, así que /recursos se abre con una cookie.
 * La cookie NO lleva el testigo de sesión: lleva uno DERIVADO, firmado con OTRA clave (SECRET + «|recursos»), con la
 * cuenta, el rol, la misma caducidad y la huella de la sesión de la que sale. Así:
 *   · no vale para la API (validar() la rechaza: otra firma) — una página ajena no puede escribir con ella;
 *   · el logout la anula aunque el navegador la conserve (por la huella de la sesión; guardada en disco, ver arriba).
 */
const SECRET_RECURSOS = crypto.createHash('sha256').update(SECRET + '|recursos').digest('hex');
// Clave PROPIA de los testigos de descarga de la ficha (T-1): duran 30 minutos, así que cambiarla no rompe nada, y un
// testigo de descarga ya no puede pasar por sesión ni por enlace de compartir (otra firma).
const SECRET_DESCARGA = crypto.createHash('sha256').update(SECRET + '|descarga').digest('hex');

function firmarCon(clave, datos) {
    const payload = Buffer.from(JSON.stringify(datos)).toString('base64url');
    return payload + '.' + crypto.createHmac('sha256', clave).update(payload).digest('base64url');
}
function leerFirmado(clave, token) {
    if (!token || typeof token !== 'string') return null;
    const i = token.lastIndexOf('.');
    if (i < 0) return null;
    const payload = token.slice(0, i), sig = token.slice(i + 1);
    const a = Buffer.from(sig), b = Buffer.from(crypto.createHmac('sha256', clave).update(payload).digest('base64url'));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
}

/** Valor de la cookie de /recursos para un testigo de sesión válido → { valor, exp } (o null si no es válido). */
export function testigoRecursos(tokenSesion) {
    const s = datosSesion(tokenSesion);
    if (!s) return null;
    return { valor: firmarCon(SECRET_RECURSOS, { rs: 1, u: s.usuario, r: s.rol, exp: s.exp, h: huellaSesion(tokenSesion) }), exp: s.exp };
}

/** Cookie de /recursos → { usuario, rol } o null (firma mala, caducada, o de una sesión cerrada). */
export function validarTestigoRecursos(valor) {
    const d = leerFirmado(SECRET_RECURSOS, valor);
    if (!d || d.rs !== 1 || !d.u || !Number.isFinite(d.exp) || Date.now() > d.exp) return null;
    if (huellaRevocada(d.h)) return null;
    if (anteriorAlCorte(d.exp - TTL_MS)) return null;
    const rol = d.r === 'admin' ? 'admin' : 'guest';
    if (!cuentaVigente(d.u, rol, d.exp - TTL_MS)) return null;   // la cookie muere con la cuenta (V-8)
    return { usuario: d.u, rol };
}

/**
 * Testigo de PREFIJO para /recursos-firmado/<testigo>/… (libros HTML): el libro se abre con origen opaco (CSP
 * sandbox) y sus imágenes, estilos y marcos se piden «desde otro sitio», donde una cookie SameSite=Lax no viaja. El
 * testigo va en la propia ruta, así que las direcciones RELATIVAS del libro lo heredan solas. Vale solo bajo
 * `prefijo` (la carpeta del documento, «/recursos/…») y caduca a las `horas` dadas. Lleva la huella de la SESIÓN que
 * lo pidió (`sesion`): cerrarla lo anula (encargo 19, T-5); el libro se vuelve a abrir desde la ficha.
 */
export function firmarPrefijoRecursos(prefijo, { usuario = null, rol = null, horas = 2, sesion = null } = {}) {
    const exp = Date.now() + Math.max(0.25, Number(horas) || 2) * 3600000;
    const datos = { rp: 1, p: String(prefijo), u: usuario, r: rol === 'admin' ? 'admin' : 'guest', i: Date.now(), exp };
    if (sesion) datos.h = huellaSesion(sesion);
    return { token: firmarCon(SECRET_RECURSOS, datos), exp };
}

/** Testigo de prefijo → { prefijo, usuario, rol } o null. */
export function validarPrefijoRecursos(token) {
    const d = leerFirmado(SECRET_RECURSOS, token);
    if (!d || d.rp !== 1 || !d.p || !Number.isFinite(d.exp) || Date.now() > d.exp) return null;
    if (huellaRevocada(d.h)) return null;   // la sesión que lo pidió se cerró
    if (anteriorAlCorte(d.i)) return null;
    const rol = d.r === 'admin' ? 'admin' : 'guest';
    // Y muere con la cuenta (V-8): cualquier cambio de la cuenta posterior a su emisión (`i`) lo anula.
    if (d.u && !cuentaVigente(d.u, rol, Number.isFinite(d.i) ? d.i : 0)) return null;
    return { prefijo: d.p, usuario: d.u || null, rol };
}

/**
 * ENLACE DE COMPARTIR (QR): token FIRMADO acotado a UN documento, SIN caducidad (permanente hasta que
 * cambie el secreto/contraseñas). No es una sesión: no autentica ni da acceso al resto de la app; solo
 * autoriza a ver ESA ficha (y, si `descarga`, a descargar el fichero, para medios digitales). El marcador
 * `c:1` lo distingue de un token de sesión (que lleva `u`), así que uno no vale como el otro.
 */
// Firma un token de compartir. `opciones.tipo` = 'doc' (por defecto) | 'coleccion' | 'obra' — así el MISMO
// token/vista pública sirve para compartir un documento suelto o un GRUPO (colección/obra) con sus miembros.
// `opciones.adjuntos` (por defecto NO) = el enlace permite además bajar el MATERIAL ADJUNTO del documento. Por
// defecto un enlace compartido solo da el LIBRO: el material puede ser privado y, sobre todo, el ZIP de la
// carpeta entera arrastraría el sidecar `registro.json`, que es una copia del documento (con progreso de
// lectura, ubicación física y hasta el inventario de los adjuntos «solo admin»). Va FIRMADO en el token para
// que la decisión no dependa de la URL que le llegue al destinatario.
export function firmarCompartir(id, opciones = {}) {
    const datos = { c: 1, d: String(id), dl: !!opciones.descarga, t: opciones.tipo || 'doc', adj: !!opciones.adjuntos };
    // Caducidad OPCIONAL: `exp` = timestamp (ms) a partir del cual el enlace deja de valer. Sin `exp` = permanente
    // (comportamiento anterior). Va FIRMADO en el token → el destinatario no puede alargarlo manipulando la URL.
    if (Number.isFinite(opciones.exp) && opciones.exp > 0) datos.exp = opciones.exp;
    // `e`: su identificador en el registro de enlaces (encargo 22, W-1): con él se lista y se retira.
    if (opciones.enlace) datos.e = String(opciones.enlace);
    // `na`: «sin lo marcado para adultos» (W-3): la vista y las descargas dejan fuera lo que un invitado no vería.
    if (opciones.sinAdultos) datos.na = 1;
    // Un enlace de compartir NUNCA lleva cuenta ni rol de administrador: eso es solo del testigo de descarga de la
    // ficha (firmarDescarga), que va con otra clave (encargo 19, T-1).
    return firmarCon(SECRET, datos);
}

// Lo común de un testigo de compartir o de descarga ya verificado.
function datosDeCompartir(data, { esDescarga }) {
    if (!data || data.c !== 1 || !data.d) return null;   // no es un token de compartir
    if (Number.isFinite(data.exp) && Date.now() > data.exp) return null;   // enlace CADUCADO
    if (esDescarga && !Number.isFinite(data.exp)) return null;   // una descarga firmada siempre caduca
    if (!esDescarga) {
        // Registro de enlaces (encargo 22, W-1): uno retirado deja de valer al momento (vista, ficheros y descargas,
        // que pasan todos por aquí). Uno de antes, sin identificador, vale si el propietario no ha dicho lo contrario.
        if (data.e !== undefined) { if (enlaceRetirado(data.e)) return null; }
        else if (!antiguosValen()) return null;
    }
    if (esDescarga) {
        // Muere con la sesión que la pidió (encargo 26, menor: antes sobrevivía 30 min al cierre de sesión) y con su
        // cuenta, como el testigo de un libro HTML.
        if (huellaRevocada(data.h)) return null;
        if (corteSesiones && anteriorAlCorte(data.i)) return null;
        if (data.u && !cuentaVigente(data.u, data.r === 'admin' ? 'admin' : 'guest', Number.isFinite(data.i) ? data.i : 0)) return null;
    }
    return {
        docId: data.d, descarga: !!data.dl, adjuntos: !!data.adj,
        tipo: ['coleccion', 'obra', 'seleccion'].includes(data.t) ? data.t : 'doc',
        exp: data.exp || null,
        // `admin` y la cuenta solo cuentan en un testigo de DESCARGA (su clave propia): un enlace de compartir
        // firmado con la clave general que los trajera (los de antes de este arreglo) no los hace valer.
        admin: esDescarga && !!data.adm,
        // Quién pidió el testigo (solo para anotar la descarga).
        usuario: esDescarga && data.u ? data.u : null,
        rol: esDescarga && data.u ? (data.r || null) : null,
        es_descarga: esDescarga,
        enlace_id: !esDescarga && data.e ? String(data.e) : null,
        sin_adultos: data.na === 1,
    };
}

/**
 * Valida un token de compartir → { docId, descarga, tipo, … } o null. (tipo='doc' si el token es antiguo.)
 * `{ descarga: true }` acepta además el testigo de DESCARGA de la ficha (firmarDescarga): solo lo pide /descargar.
 */
export function validarCompartir(token, { descarga = false } = {}) {
    const general = leerFirmado(SECRET, token);
    if (general) return datosDeCompartir(general, { esDescarga: false });
    if (!descarga) return null;
    return datosDeCompartir(leerFirmado(SECRET_DESCARGA, token), { esDescarga: true });
}

/**
 * Testigo de DESCARGA de vida corta para la ficha de un documento (informe de BiblioLud J, 30-dic): con él, la
 * URL de /api/descargar sirve ese documento sin poner el testigo de SESIÓN (2 días) en la dirección. Es un
 * enlace de compartir de un solo documento, con descarga, adjuntos y caducidad; `admin` si quien lo pide es
 * administrador. DESCARGA_FIRMADA_MIN (config.js) fija cuánto vale; solo se comprueba al EMPEZAR la descarga.
 */
export function firmarDescarga(id, { admin = false, usuario = null, rol = null, sesion = null } = {}) {
    const minutos = Number(process.env.DESCARGA_FIRMADA_MIN) || 30;
    const exp = Date.now() + minutos * 60000;
    const datos = { c: 1, d: String(id), dl: true, t: 'doc', adj: true, exp, i: Date.now() };
    // `h`: la huella de la sesión que lo pidió; cerrarla lo anula (encargo 26).
    if (sesion) datos.h = huellaSesion(sesion);
    // `adm`: la descarga se sirve como al administrador (adjuntos «solo admin» y sidecars) y solo de ESE documento.
    if (admin) datos.adm = 1;
    // `u`/`r`: la cuenta que pidió el testigo, SOLO para el registro de descargas (N-3). No da ningún permiso.
    if (usuario) { datos.u = String(usuario).slice(0, 80); datos.r = rol || null; }
    // Con su PROPIA clave (T-1): no vale como sesión ni como enlace de compartir.
    return { token: firmarCon(SECRET_DESCARGA, datos), exp };
}

/** Verifica una contraseña contra la de CUALQUIER admin (arranque .env o BD): re-confirma acciones destructivas. */
export async function verificarPasswordAdmin(password) {
    if (USUARIOS.some((u) => u.rol === 'admin' && u.pwd && igual(password, u.pwd))) return true;
    return verificarPasswordAdminBD(password).catch(() => false);
}

function tokenDe(req) {
    const a = req.headers.authorization || '';
    if (a.startsWith('Bearer ')) return a.slice(7);
    // `?token=` en la dirección (un <a download>, un <img> del proxy de imágenes): solo para LEER (encargo 26, menor).
    // Una escritura siempre lleva la cabecera: la dirección queda en el historial y en los registros del proxy.
    if (req.method !== 'GET' && req.method !== 'HEAD') return '';
    return typeof req.query?.token === 'string' ? req.query.token : '';
}

// POST de SOLO LECTURA (no mutan nada): se permiten a invitados pese a la puerta de mutaciones. `/catalogo` es
// POST (no GET) porque una selección grande manda miles de `ids` en el body (la URL del GET daría un 414).
const POST_LECTURA = new Set(['/catalogo']);

// ESCRITURAS PERMITIDAS A UN INVITADO (29-dic): solo sus FICHAS DE LECTURA — crear, editar, borrar y subir una
// imagen al texto — y sus SELECCIONES — crear, renombrar, borrar, añadir/quitar/reemplazar documentos y la consulta
// POST «de-documentos» (no escribe). Excepción ACOTADA a la puerta de mutaciones: estos patrones exactos y nada
// más (ni fusionar, ni borrar en lote, ni compartir, ni otra ruta). Que la ficha o la selección sea SUYA, y que
// pueda ver lo que enlaza o añade, lo comprueba cada ruta (api-panel «FICHAS DE LECTURA» y «SELECCIONES», app.js
// «/fichas-lectura/:id/imagen»): aquí solo se deja pasar.
const ESCRITURAS_INVITADO = [
    /^\/fichas-lectura$/,
    /^\/fichas-lectura\/[0-9a-f]{24}$/,
    /^\/fichas-lectura\/[0-9a-f]{24}\/(borrar|imagen)$/,
    /^\/selecciones$/,
    /^\/selecciones\/de-documentos$/,
    /^\/selecciones\/[0-9a-f]{24}\/(editar|borrar|anadir|quitar|reemplazar)$/,
];
const escrituraDeInvitado = (req) => req.method === 'POST' && ESCRITURAS_INVITADO.some((re) => re.test(req.path));

/** Middleware: exige sesión válida; las mutaciones (método != GET) exigen rol admin, salvo POST de solo lectura. */
export function autenticar(req, res, next) {
    if (req.path === '/login') return next(); // público
    const sess = validar(tokenDe(req));
    if (!sess) return res.status(401).json({ ok: false, motivo: 'no autenticado' });
    if (req.method !== 'GET' && sess.rol !== 'admin' && !(req.method === 'POST' && POST_LECTURA.has(req.path)) && !escrituraDeInvitado(req))
        return res.status(403).json({ ok: false, motivo: 'permiso denegado: solo el administrador puede hacer cambios' });
    req.usuario = sess;
    next();
}

export { tokenDe };
