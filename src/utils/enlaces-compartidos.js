/**
 * REGISTRO DE ENLACES COMPARTIDOS (encargo 22 de BiblioLud, W-1).
 *
 * Un enlace de compartir (QR) es un testigo FIRMADO: hasta ahora no se guardaba en ningún sitio, así que no se podía
 * saber cuáles había ni retirar uno (solo cambiando la clave de firmar, que cierra también todas las sesiones). Ahora
 * cada enlace nuevo se apunta en la colección `enlaces` con un identificador corto que va FIRMADO dentro del testigo
 * (`e`): qué cubre, quién lo creó, cuándo, hasta cuándo y si se ha retirado. `auth·validarCompartir` lo consulta en
 * cada uso, así que retirarlo cierra a la vez la vista pública, sus ficheros por /recursos y sus descargas
 * (/api/descargar y el ZIP del grupo), que pasan todos por esa función.
 *
 * La comprobación es SÍNCRONA (validarCompartir lo es): se mira una lista de retirados en memoria que se refresca de
 * la BD cada `REFRESCO_MS` y al instante cuando se retira uno en este proceso. Si la lista no se ha podido leer
 * nunca, un enlace con identificador NO vale (falla cerrado; sin BD tampoco se podría enseñar lo compartido).
 *
 * Los enlaces de ANTES (sin identificador) no se pueden listar ni retirar uno a uno: que sigan valiendo o no lo decide
 * el propietario con COMPARTIR_ANTIGUOS_VALEN (config.js; 1 = valen, como hasta ahora).
 */
import crypto from 'node:crypto';
import { conectarDB } from '../database.js';

const COLECCION = 'enlaces';
const REFRESCO_MS = 15000;

let retirados = new Set();
// Los que constan en la colección (vigentes o no). Un testigo con un `e` que NO consta es como si se hubiera retirado
// (encargo 27): si se pierde su registro, ya no habría forma de retirarlo.
let conocidos = new Set();
let cargado = false;
let ultimaCarga = 0;
let cargando = null;
const recienApuntados = new Set();

// ── LA CLAVE DE FIRMA (encargo 30 de BiblioLud, AE-3) ───────────────────────────────────────────────────────────
// Al cambiar la clave, los enlaces dados dejan de abrir (su firma ya no vale) pero /compartidos los seguía dando por
// «vigentes». Cada enlace apunta la HUELLA de la clave con que se firmó (`clave`, la fija auth.js al cargar); uno con
// otra huella es «anulado». Los apuntados antes de esto no la llevan: no se puede saber. En `ajustes._id:
// 'clave_firma'` se recuerda la huella con la que se empezó y si ha cambiado desde entonces (→ antiguos_valen: null).
let huellaActual = null;
let claveCambiada = false;
export function fijarHuellaClave(h) { huellaActual = h ? String(h) : null; }
export function huellaClave() { return huellaActual; }

async function comprobarClaveFirma(db) {
  if (!huellaActual) return;
  const col = db.collection('ajustes');
  const a = await col.findOne({ _id: 'clave_firma' });
  if (!a) {
    await col.updateOne({ _id: 'clave_firma' }, { $setOnInsert: { huella: huellaActual, desde: new Date(), cambios: [] } }, { upsert: true });
    claveCambiada = false;
    return;
  }
  if (a.huella !== huellaActual) {
    // Una sola anotación por cambio (todas las instancias que arranquen con la clave nueva la verán igual).
    await col.updateOne({ _id: 'clave_firma', huella: a.huella }, {
      $set: { huella: huellaActual }, $push: { cambios: { fecha: new Date(), de: a.huella, a: huellaActual } },
    });
  }
  claveCambiada = a.huella !== huellaActual || (Array.isArray(a.cambios) && a.cambios.length > 0);
}

/** Identificador corto y aleatorio (72 bits, base64url): no se puede adivinar ni enumerar. */
export function nuevoIdEnlace() {
  return crypto.randomBytes(9).toString('base64url');
}

/** Relee de la BD la lista de enlaces retirados. Nunca lanza. */
export async function refrescarRetirados() {
  if (cargando) return cargando;
  cargando = (async () => {
    try {
      const db = await conectarDB();
      const filas = await db.collection(COLECCION).find({}, { projection: { _id: 1, revocado: 1 } }).toArray();
      if (!cargado) await comprobarClaveFirma(db).catch((e) => console.warn('⚠️ clave de firma:', e.message));
      retirados = new Set(filas.filter((f) => f.revocado === true).map((f) => String(f._id)));
      // Los apuntados en este proceso mientras se leía siguen valiendo (la relectura no los pierde).
      conocidos = new Set([...filas.map((f) => String(f._id)), ...recienApuntados]);
      recienApuntados.clear();
      cargado = true;
      ultimaCarga = Date.now();
    } catch (e) {
      console.warn('⚠️ No se pudo leer la lista de enlaces retirados:', e.message);
    } finally {
      cargando = null;
    }
  })();
  return cargando;
}

/**
 * ¿Está retirado (o no se puede saber) el enlace `id`? Síncrono, de la lista en memoria; si está vieja pide una
 * relectura en segundo plano.
 */
export function enlaceRetirado(id) {
  if (Date.now() - ultimaCarga > REFRESCO_MS) refrescarRetirados();
  if (!cargado) return true;
  const k = String(id);
  return retirados.has(k) || !conocidos.has(k);
}

/** Plazo más largo que admite un enlace (ms), de COMPARTIR_TTL_MAX_DIAS (config.js). */
export function ttlMaximoCompartir() {
  const d = Number(process.env.COMPARTIR_TTL_MAX_DIAS);
  return (Number.isFinite(d) && d > 0 ? d : 366) * 24 * 3600 * 1000;
}

/**
 * La caducidad pedida al compartir (encargo 30, AE-12 b). `ttlMs` es OBLIGATORIO: un número entero de ms, y `0`
 * escrito a propósito = sin caducidad (antes, ausente = para siempre: un descuido daba un enlace eterno). Devuelve
 * { ok:true, exp } (exp = instante en ms, 0 = no caduca) o { ok:false, codigo:400, motivo }.
 */
export function caducidadPedida(body) {
  const bruto = body?.ttlMs;
  if (bruto === undefined || bruto === null || bruto === '') {
    return { ok: false, codigo: 400, motivo: 'falta ttlMs (ms de vigencia; 0 = sin caducidad, a propósito)' };
  }
  const t = Number(bruto);
  if (!Number.isInteger(t) || t < 0) return { ok: false, codigo: 400, motivo: 'ttlMs debe ser un número entero de milisegundos, 0 o más' };
  const max = ttlMaximoCompartir();
  if (t > max) return { ok: false, codigo: 400, motivo: `ttlMs pasa del plazo más largo admitido (${Math.round(max / 86400000)} días)`, ttl_max_ms: max };
  return { ok: true, exp: t > 0 ? Date.now() + t : 0 };
}

/** ¿Siguen valiendo los enlaces de antes del registro (sin identificador)? Decisión del propietario. */
export function antiguosValen() {
  return String(process.env.COMPARTIR_ANTIGUOS_VALEN ?? '1') !== '0';
}

/**
 * Lo que /compartidos dice de los antiguos (AE-3): `null` si la clave de firma ha cambiado desde que se empezó a
 * apuntar (los firmados con la de antes ya no abren, y de un antiguo no se sabe con cuál se firmó); si no, la
 * decisión del propietario.
 */
export function antiguosValenInforme() {
  return claveCambiada ? null : antiguosValen();
}

/**
 * Apunta un enlace nuevo. `datos`: { tipo, objetivo, titulo, descarga, adjuntos, sinAdultos, paraAdultos, exp,
 * creadoPor }. Devuelve el identificador.
 */
export async function registrarEnlace(db, datos) {
  const _id = nuevoIdEnlace();
  const fila = {
    _id,
    tipo: datos.tipo || 'doc',
    objetivo: String(datos.objetivo),
    creado: new Date(),
    revocado: false,
  };
  if (datos.titulo) fila.titulo = String(datos.titulo).slice(0, 200);
  if (datos.descarga) fila.descarga = true;
  if (datos.adjuntos) fila.adjuntos = true;
  if (datos.sinAdultos) fila.sin_adultos = true;
  if (Number.isFinite(datos.paraAdultos)) fila.para_adultos = datos.paraAdultos;
  if (Number.isFinite(datos.exp) && datos.exp > 0) fila.caduca = new Date(datos.exp);
  if (datos.creadoPor) fila.creado_por = String(datos.creadoPor);
  if (huellaActual) fila.clave = huellaActual;
  await db.collection(COLECCION).insertOne(fila);
  conocidos.add(_id);
  recienApuntados.add(_id);
  return _id;
}

/**
 * Estado de una fila: 'retirado' | 'caducado' | 'anulado' (firmado con otra clave: ya no abre, AE-3) | 'vigente'.
 * Una fila sin huella (de antes de apuntarla) cuenta como vigente; `clave` en la lista dice si se pudo comprobar.
 */
export function estadoEnlace(fila, ahora = Date.now()) {
  if (fila.revocado) return 'retirado';
  if (fila.caduca && new Date(fila.caduca).getTime() <= ahora) return 'caducado';
  if (fila.clave && huellaActual && fila.clave !== huellaActual) return 'anulado';
  return 'vigente';
}

/** ¿Con qué clave se firmó? 'actual' | 'otra' | 'desconocida' (apuntado antes de guardar la huella). */
function claveDeFila(fila) {
  if (!fila.clave || !huellaActual) return 'desconocida';
  return fila.clave === huellaActual ? 'actual' : 'otra';
}

/**
 * Los enlaces apuntados, los más recientes primero. Filtros: `estado` (vigente/caducado/retirado/anulado), `tipo`,
 * `objetivo` (id de lo compartido). Paginada (encargo 30, AE-12: solo daba los 1000 más recientes y no decía cuántos
 * había, así que uno sin caducidad dado hace tiempo no salía): `limite` (1-1000, 200 por defecto) y `desde` (cuántos
 * saltar). Devuelve { enlaces, total, desde, limite, siguiente (el `desde` de la página siguiente o null),
 * vigentes_sin_caducidad (cuántos hay en total, salgan o no en esta página) }.
 */
export async function listarEnlaces(db, { estado = null, tipo = null, objetivo = null, limite = 200, desde = 0 } = {}) {
  const q = {};
  if (tipo) q.tipo = String(tipo);
  if (objetivo) q.objetivo = String(objetivo);
  const ahora = new Date();
  const noCaducado = { $or: [{ caduca: { $exists: false } }, { caduca: null }, { caduca: { $gt: ahora } }] };
  // Firmado con la clave de ahora, o sin huella (de antes de apuntarla: no se puede saber).
  const conClaveActual = huellaActual ? { $or: [{ clave: { $exists: false } }, { clave: huellaActual }] } : {};
  const conOtraClave = huellaActual ? { clave: { $exists: true, $ne: huellaActual } } : { _id: { $exists: false } };
  if (estado === 'retirado') q.revocado = true;
  else if (estado === 'vigente') q.$and = [{ revocado: { $ne: true } }, noCaducado, conClaveActual];
  else if (estado === 'caducado') q.$and = [{ revocado: { $ne: true } }, { caduca: { $lte: ahora } }];
  else if (estado === 'anulado') q.$and = [{ revocado: { $ne: true } }, noCaducado, conOtraClave];
  const n = Math.min(Math.max(Number(limite) || 200, 1), 1000);
  const salto = Math.max(Number.parseInt(desde, 10) || 0, 0);
  const col = db.collection(COLECCION);
  const [filas, total, sinCaducidad] = await Promise.all([
    col.find(q).sort({ creado: -1, _id: 1 }).skip(salto).limit(n).toArray(),
    col.countDocuments(q),
    col.countDocuments({ revocado: { $ne: true }, $or: [{ caduca: { $exists: false } }, { caduca: null }], ...conClaveActual }),
  ]);
  const enlaces = filas.map((f) => ({
    id: f._id, tipo: f.tipo, objetivo: f.objetivo, titulo: f.titulo || null,
    descarga: !!f.descarga, adjuntos: !!f.adjuntos, sin_adultos: !!f.sin_adultos,
    para_adultos: f.para_adultos ?? null,
    creado: f.creado || null, creado_por: f.creado_por || null,
    caduca: f.caduca || null,
    estado: estadoEnlace(f),
    clave: claveDeFila(f),
    revocado_por: f.revocado_por || null, revocado_fecha: f.revocado_fecha || null,
  }));
  return {
    enlaces, total, desde: salto, limite: n,
    siguiente: salto + filas.length < total ? salto + filas.length : null,
    vigentes_sin_caducidad: sinCaducidad,
  };
}

/** Retira el enlace `id`. Devuelve { ok, motivo?, ya? }. Tiene efecto al instante en este proceso. */
export async function revocarEnlace(db, id, quien = null) {
  const _id = String(id || '');
  if (!/^[A-Za-z0-9_-]{8,24}$/.test(_id)) return { ok: false, codigo: 400, motivo: 'identificador no válido' };
  const fila = await db.collection(COLECCION).findOne({ _id });
  if (!fila) return { ok: false, codigo: 404, motivo: 'enlace no encontrado' };
  retirados.add(_id);
  if (fila.revocado) return { ok: true, ya: true };
  await db.collection(COLECCION).updateOne({ _id }, {
    $set: { revocado: true, revocado_fecha: new Date(), ...(quien ? { revocado_por: String(quien) } : {}) },
  });
  return { ok: true };
}

/** Retira de una vez todos los enlaces vigentes de un objetivo (p. ej. al borrar la selección que los sostiene). */
export async function revocarEnlacesDe(db, objetivo, quien = null) {
  const filas = await db.collection(COLECCION).find({ objetivo: String(objetivo), revocado: { $ne: true } }, { projection: { _id: 1 } }).toArray();
  for (const f of filas) await revocarEnlace(db, f._id, quien);
  return filas.length;
}

/** Para las pruebas: deja la lista en memoria como recién arrancada. */
export function _reiniciarParaPruebas() {
  retirados = new Set(); conocidos = new Set(); recienApuntados.clear(); cargado = false; ultimaCarga = 0;
}
