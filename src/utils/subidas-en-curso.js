/**
 * SUBIDAS EN CURSO (14-oct): qué está catalogando el servidor de lo que se subió desde el panel.
 *
 * La ingesta del Inbox se ve en el panel (el vigilante publica su actividad), pero una subida por POST /api/ingestar
 * se catalogaba sin avisar a nadie: con 184 ficheros en una sola subida, el servidor estuvo más de dos horas
 * catalogando y el panel no daba ninguna señal (el proxy había cortado la espera). Aquí cada subida se registra con su
 * avance; GET /api/estado lo devuelve y el panel lo pinta junto al vigilante.
 * En memoria: si el contenedor se reinicia, la subida se corta igualmente (sus temporales quedan en temp/).
 */
const subidas = new Map();   // id → { id, total, hechas, actual, inicio, errores, en_segundo_plano }
// Una unidad que supera el tiempo de espera sigue catalogándose después de responder (app.js · SIGUE_EN_CURSO).
// La subida se queda en la lista mientras le quede alguna así (`en_segundo_plano`: sus nombres; `terminada`: la
// petición ya respondió), para que se vea que sigue (informe de BiblioLud J, 30-dic).
let secuencia = 0;

/** Registra una subida que empieza a catalogarse. Devuelve su id. */
export function empezarSubida(total) {
  const id = ++secuencia;
  subidas.set(id, { id, total, hechas: 0, errores: 0, actual: null, inicio: Date.now(), en_segundo_plano: [] });
  return id;
}

/** Va a catalogar `nombre` (el fichero o la unidad en curso). */
export function catalogando(id, nombre) {
  const s = subidas.get(id);
  if (s) s.actual = nombre;
}

/** Terminó una unidad (bien o mal). */
export function unidadHecha(id, { ok = true } = {}) {
  const s = subidas.get(id);
  if (!s) return;
  s.hechas++;
  if (!ok) s.errores++;
}

/** `nombre` sigue catalogándose después de responder. */
export function pasaASegundoPlano(id, nombre) {
  const s = subidas.get(id);
  if (s) s.en_segundo_plano.push(nombre);
}

/**
 * Acabó (bien o mal) una unidad que seguía en segundo plano. Solo aquí cuenta como error si falló: al pasar a segundo
 * plano se contó como hecha, no como error (encargo 14 de BiblioLud, N-2).
 */
export function terminaSegundoPlano(id, nombre, { ok = true } = {}) {
  const s = subidas.get(id);
  if (!s) return;
  if (!ok) s.errores++;
  const i = s.en_segundo_plano.indexOf(nombre);
  if (i >= 0) s.en_segundo_plano.splice(i, 1);
  if (s.terminada && !s.en_segundo_plano.length) subidas.delete(id);
}

/** La petición de la subida terminó. Si le quedan unidades en segundo plano, sigue en la lista hasta que acaben. */
export function terminarSubida(id) {
  const s = subidas.get(id);
  if (!s) return;
  if (s.en_segundo_plano.length) {
    s.terminada = true;
    s.actual = s.en_segundo_plano[0];
    return;
  }
  subidas.delete(id);
}

/** Para GET /api/estado: las subidas en curso, con su avance y el tiempo que les queda (estimado). */
export function estadoSubidas() {
  return [...subidas.values()].map((s) => {
    const transcurrido = Date.now() - s.inicio;
    const restante = s.hechas ? Math.round((transcurrido / s.hechas) * (s.total - s.hechas) / 1000) : null;
    return { ...s, transcurrido_s: Math.round(transcurrido / 1000), restante_s: restante };
  });
}
