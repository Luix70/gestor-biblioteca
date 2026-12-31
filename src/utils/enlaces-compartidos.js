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

/** ¿Siguen valiendo los enlaces de antes del registro (sin identificador)? Decisión del propietario. */
export function antiguosValen() {
  return String(process.env.COMPARTIR_ANTIGUOS_VALEN ?? '1') !== '0';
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
  await db.collection(COLECCION).insertOne(fila);
  conocidos.add(_id);
  recienApuntados.add(_id);
  return _id;
}

/** Estado de una fila: 'retirado' | 'caducado' | 'vigente'. */
export function estadoEnlace(fila, ahora = Date.now()) {
  if (fila.revocado) return 'retirado';
  if (fila.caduca && new Date(fila.caduca).getTime() <= ahora) return 'caducado';
  return 'vigente';
}

/**
 * Los enlaces apuntados, los más recientes primero. Filtros: `estado` (vigente/caducado/retirado), `tipo`,
 * `objetivo` (id de lo compartido). `limite` ≤ 1000.
 */
export async function listarEnlaces(db, { estado = null, tipo = null, objetivo = null, limite = 200 } = {}) {
  const q = {};
  if (tipo) q.tipo = String(tipo);
  if (objetivo) q.objetivo = String(objetivo);
  const ahora = new Date();
  if (estado === 'retirado') q.revocado = true;
  else if (estado === 'vigente') q.$and = [{ revocado: { $ne: true } }, { $or: [{ caduca: { $exists: false } }, { caduca: { $gt: ahora } }] }];
  else if (estado === 'caducado') q.$and = [{ revocado: { $ne: true } }, { caduca: { $lt: ahora } }];
  const n = Math.min(Math.max(Number(limite) || 200, 1), 1000);
  const filas = await db.collection(COLECCION).find(q).sort({ creado: -1 }).limit(n).toArray();
  return filas.map((f) => ({
    id: f._id, tipo: f.tipo, objetivo: f.objetivo, titulo: f.titulo || null,
    descarga: !!f.descarga, adjuntos: !!f.adjuntos, sin_adultos: !!f.sin_adultos,
    para_adultos: f.para_adultos ?? null,
    creado: f.creado || null, creado_por: f.creado_por || null,
    caduca: f.caduca || null,
    estado: estadoEnlace(f),
    revocado_por: f.revocado_por || null, revocado_fecha: f.revocado_fecha || null,
  }));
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
