/**
 * USUARIOS EN BASE DE DATOS — credenciales gestionadas desde el panel (además del admin de arranque del .env,
 * que se conserva como SALVAVIDAS anti-bloqueo). Solo dos roles: 'admin' (puede todo) y 'guest' (invitado,
 * solo lectura). El acceso genérico compartido «guest» del .env queda DESACTIVADO: cada invitado tiene su
 * propia credencial con nombre, para poder atribuir el registro de actividad a una persona.
 *
 * Contraseñas: NUNCA en claro. Hash con scrypt (Node nativo, sin dependencias) + salt por usuario, y
 * comparación en tiempo constante. La colección `usuarios` tiene índice único (insensible a mayúsculas/acentos)
 * sobre `user` para no duplicar «Maria»/«maría».
 */
import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../database.js';

const COL = 'usuarios';
const COLLATION = { locale: 'es', strength: 1 }; // insensible a mayúsculas/acentos

/** Hash scrypt de una contraseña (con salt nuevo si no se pasa). Devuelve {salt, hash} en hex. */
export function hashPassword(pwd, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(String(pwd), salt, 64).toString('hex');
    return { salt, hash };
}

/** Verifica una contraseña contra su {salt, hash} en tiempo constante. */
export function verifyPassword(pwd, salt, hash) {
    if (!salt || !hash) return false;
    let h;
    try { h = crypto.scryptSync(String(pwd), salt, 64).toString('hex'); } catch { return false; }
    const a = Buffer.from(h, 'hex'), b = Buffer.from(hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const norm = (rol) => (rol === 'admin' ? 'admin' : 'guest');

// Longitud mínima de una contraseña NUEVA (encargo 21, V-19: valían 4 letras y el servidor se ve desde fuera de casa).
// Las que ya existen siguen valiendo hasta que se cambien.
const PASSWORD_MIN = () => Math.max(4, Number(process.env.PASSWORD_MIN) || 8);
const motivoPassword = (pwd) => (!pwd || String(pwd).length < PASSWORD_MIN() ? `la contraseña debe tener al menos ${PASSWORD_MIN()} caracteres` : null);

// Clave de comparación de nombres igual que la colación del índice (es, strength 1): sin mayúsculas ni acentos.
export const claveNombreUsuario = (n) => String(n || '').trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// NOMBRES DE ARRANQUE (.env). Los registra auth.js al cargar: una cuenta de la base con uno de ellos daría dos
// contraseñas y dos roles para el mismo nombre (encargo 21, V-10), así que no se deja crear ni renombrar a ellos.
const nombresArranque = new Set();
export function registrarNombresArranque(nombres = []) {
    nombresArranque.clear();
    for (const n of nombres) nombresArranque.add(claveNombreUsuario(n));
}
const esNombreArranque = (n) => nombresArranque.has(claveNombreUsuario(n));

/*
 * CUENTAS VIGENTES, en memoria (encargo 21, V-8). El testigo de sesión lleva el rol dentro y solo se comprobaba su
 * firma: borrar una cuenta, desactivarla, quitarle el rol de administrador o cambiarle la contraseña no cortaba la
 * sesión abierta, que seguía valiendo dos días (y con el rol de antes). Ahora `auth.validar` mira aquí si la cuenta
 * sigue existiendo, activa, con ese rol, y si el testigo es posterior a `sesiones_desde` (lo pone cada uno de esos
 * cambios). La lista se relee cada 15 s y al momento tras crear/editar/borrar; `validar` es síncrono, así que se
 * consulta la copia en memoria. Si la base no responde, se queda la última lista buena (y, sin ninguna, no se corta
 * a nadie: un fallo de Atlas no debe dejar fuera a todo el mundo).
 */
let cuentas = null;            // Map clave → { user, rol, activo, desde }
let cuentasTs = 0, releyendo = null;
const CUENTAS_CADA_MS = 15000;
export async function refrescarCuentas() {
    if (releyendo) return releyendo;
    releyendo = (async () => {
        try {
            const db = await conectarDB();
            const lista = await db.collection(COL).find({}, { projection: { user: 1, rol: 1, activo: 1, sesiones_desde: 1 } }).toArray();
            const m = new Map();
            for (const u of lista) {
                m.set(claveNombreUsuario(u.user), {
                    user: u.user, rol: norm(u.rol), activo: u.activo !== false,
                    desde: u.sesiones_desde ? new Date(u.sesiones_desde).getTime() : 0,
                });
            }
            cuentas = m;
            cuentasTs = Date.now();
        } catch { /* se queda la lista anterior */ }
        finally { releyendo = null; }
    })();
    return releyendo;
}
/**
 * ¿Sigue valiendo una sesión de la cuenta `usuario` con rol `rol` emitida en `emitida` (ms)?
 * @returns {boolean|null} true/false, o null si la cuenta no es de la base (las de arranque las decide auth.js)
 */
export function sesionDeCuentaVigente(usuario, rol, emitida) {
    if (!cuentas || Date.now() - cuentasTs > CUENTAS_CADA_MS) refrescarCuentas();   // en segundo plano
    if (!cuentas) return null;   // aún sin lista (arranque, o la base no respondió nunca): no se decide
    const c = cuentas.get(claveNombreUsuario(usuario));
    if (!c) return null;
    if (!c.activo || c.rol !== rol) return false;
    if (c.desde && Number.isFinite(emitida) && emitida < c.desde) return false;
    return true;
}
/** ¿Hay lista de cuentas cargada? (Para distinguir «no existe» de «aún no lo sé».) */
export const cuentasCargadas = () => !!cuentas;

/** Busca un usuario por nombre (insensible a mayúsculas/acentos). */
export async function buscarUsuario(user) {
    const db = await conectarDB();
    return db.collection(COL).findOne({ user: String(user || '').trim() }, { collation: COLLATION });
}

/** Comprueba credenciales contra la BD. Devuelve {user, rol} o null (rechaza los desactivados). */
export async function autenticarEnBD(user, password) {
    const u = await buscarUsuario(user);
    if (!u || u.activo === false) return null;
    if (!verifyPassword(password, u.pwd_salt, u.pwd_hash)) return null;
    return { user: u.user, rol: norm(u.rol) };
}

/** ¿La contraseña coincide con la de ALGÚN admin ACTIVO de la BD? (re-confirmación de acciones destructivas). */
export async function verificarPasswordAdminBD(password) {
    if (!password) return false;
    const db = await conectarDB();
    const admins = await db.collection(COL)
        .find({ rol: 'admin', activo: { $ne: false } }, { projection: { pwd_salt: 1, pwd_hash: 1 } }).toArray();
    return admins.some((a) => verifyPassword(password, a.pwd_salt, a.pwd_hash));
}

/** Lista de usuarios de la BD SIN los campos de contraseña (para el panel de administración). */
export async function listarUsuariosBD() {
    const db = await conectarDB();
    return db.collection(COL)
        .find({}, { projection: { pwd_salt: 0, pwd_hash: 0 } })
        .collation(COLLATION).sort({ user: 1 }).toArray();
}

/** Nº de administradores ACTIVOS en la BD (para no dejar el sistema sin admin al editar/borrar). */
export async function contarAdminsActivosBD() {
    const db = await conectarDB();
    return db.collection(COL).countDocuments({ rol: 'admin', activo: { $ne: false } });
}

/** Crea una credencial. Valida nombre único (insensible a may/acentos) y longitud mínima de contraseña. */
export async function crearUsuario({ user, password, rol, nota, nsfw } = {}) {
    const nombre = String(user || '').trim();
    if (!nombre) return { ok: false, motivo: 'indica un nombre de usuario' };
    const malPwd = motivoPassword(password);
    if (malPwd) return { ok: false, motivo: malPwd };
    if (esNombreArranque(nombre)) return { ok: false, motivo: 'ese nombre es el de una cuenta de arranque (.env): elige otro' };
    if (await buscarUsuario(nombre)) return { ok: false, motivo: 'ya existe un usuario con ese nombre' };
    const db = await conectarDB();
    const { salt, hash } = hashPassword(password);
    const r = await db.collection(COL).insertOne({
        user: nombre, rol: norm(rol), pwd_salt: salt, pwd_hash: hash,
        activo: true, nsfw: !!nsfw, nota: String(nota || '').trim(), creado: new Date(), actualizado: new Date(),
        // Una cuenta nueva no hereda las sesiones que hubiera de una borrada con su mismo nombre.
        sesiones_desde: new Date(),
    });
    await refrescarCuentas();
    return { ok: true, id: String(r.insertedId) };
}

/**
 * Edita una credencial. Cambios admitidos: user (renombra, comprueba duplicado), password (re-hashea),
 * rol, activo, nota. Devuelve {ok} o {ok:false, motivo}. La protección de «último admin» la aplica el
 * endpoint (que conoce también los admin de arranque del .env).
 */
export async function editarUsuario(id, cambios = {}) {
    if (!ObjectId.isValid(id)) return { ok: false, motivo: 'id inválido' };
    const db = await conectarDB();
    const _id = new ObjectId(id);
    const actual = await db.collection(COL).findOne({ _id });
    if (!actual) return { ok: false, motivo: 'usuario no encontrado' };
    const set = { actualizado: new Date() };
    // Cambios que CORTAN las sesiones abiertas de la cuenta (V-8): renombrar, cambiar la contraseña o el rol,
    // desactivarla.
    let cortaSesiones = false;
    if (cambios.user != null) {
        const nuevo = String(cambios.user).trim();
        if (!nuevo) return { ok: false, motivo: 'el nombre no puede quedar vacío' };
        if (esNombreArranque(nuevo)) return { ok: false, motivo: 'ese nombre es el de una cuenta de arranque (.env): elige otro' };
        const otro = await buscarUsuario(nuevo);
        if (otro && String(otro._id) !== id) return { ok: false, motivo: 'ya existe otro usuario con ese nombre' };
        if (nuevo !== actual.user) { set.user = nuevo; cortaSesiones = true; }
    }
    if (cambios.password != null && cambios.password !== '') {
        const malPwd = motivoPassword(cambios.password);
        if (malPwd) return { ok: false, motivo: malPwd };
        const { salt, hash } = hashPassword(cambios.password);
        set.pwd_salt = salt; set.pwd_hash = hash;
        cortaSesiones = true;
    }
    if (cambios.rol != null) { set.rol = norm(cambios.rol); if (set.rol !== norm(actual.rol)) cortaSesiones = true; }
    if (typeof cambios.activo === 'boolean') { set.activo = cambios.activo; if (!cambios.activo) cortaSesiones = true; }
    if (typeof cambios.nsfw === 'boolean') set.nsfw = cambios.nsfw;
    if (cambios.nota != null) set.nota = String(cambios.nota).trim();
    if (cortaSesiones) set.sesiones_desde = new Date();
    await db.collection(COL).updateOne({ _id }, { $set: set });
    // RENOMBRAR SE LLEVA LO SUYO (encargo 21, V-9): las selecciones y las fichas de lectura van por el NOMBRE de la
    // cuenta (`creada_por`); sin esto se quedaban sin dueño, o las heredaba quien se creara luego con el nombre viejo.
    let movidas = null;
    if (set.user) movidas = await moverPertenencias(db, actual.user, set.user);
    await refrescarCuentas();
    return { ok: true, ...(cortaSesiones ? { sesiones_cortadas: true } : {}), ...(movidas ? { pertenencias_movidas: movidas } : {}) };
}

/** Borra una credencial por id. (La protección de «último admin» la aplica el endpoint.) */
export async function borrarUsuario(id) {
    if (!ObjectId.isValid(id)) return { ok: false, motivo: 'id inválido' };
    const db = await conectarDB();
    const actual = await db.collection(COL).findOne({ _id: new ObjectId(id) }, { projection: { user: 1 } });
    const r = await db.collection(COL).deleteOne({ _id: new ObjectId(id) });
    if (!r.deletedCount) return { ok: false, motivo: 'usuario no encontrado' };
    // Lo suyo (selecciones, fichas de lectura) NO se borra: pasa a un nombre que nadie puede volver a tener
    // («Ana (cuenta borrada 1a2b3c)»), así no lo hereda una cuenta nueva con su nombre (V-9) y el administrador lo
    // sigue viendo todo.
    const movidas = actual?.user ? await moverPertenencias(db, actual.user, `${actual.user} (cuenta borrada ${String(id).slice(-6)})`) : null;
    await refrescarCuentas();
    return { ok: true, ...(movidas ? { pertenencias_movidas: movidas } : {}) };
}

/** Pasa las selecciones y fichas de lectura de la cuenta `de` a `a` (por `creada_por`, el nombre exacto). */
async function moverPertenencias(db, de, a) {
    const [sel, fichas] = await Promise.all([
        db.collection('selecciones').updateMany({ creada_por: de }, { $set: { creada_por: a } }).catch(() => ({ modifiedCount: 0 })),
        db.collection('fichas_lectura').updateMany({ creada_por: de }, { $set: { creada_por: a } }).catch(() => ({ modifiedCount: 0 })),
    ]);
    return { selecciones: sel.modifiedCount || 0, fichas_lectura: fichas.modifiedCount || 0 };
}
