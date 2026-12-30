/**
 * TRABAJOS POR LOTES del panel (encargo 15 de BiblioLud, P-15 y P-16): eliminar en lote, re-extraer imágenes,
 * portada sospechosa, regenerar hash, extraer ISBN, completar sinopsis, fusionar versiones y unir capítulos.
 *
 *  · UN TURNO COMÚN (P-15). Cada trabajo solo miraba si había otro COMO ÉL, así que dos distintos podían ir a la
 *    vez sobre las mismas fichas (eliminar mientras se re-extraen sus imágenes). Ahora solo corre uno: el segundo
 *    contesta `ok:false` con cuál está en marcha. Es un turno aparte del de trabajo pesado (`turno-pesado.js`):
 *    estos trabajos ya toman ese por dentro cuando hace falta; mezclarlos bloquearía la ingesta horas.
 *
 *  · EL ÚLTIMO ESTADO EN DISCO (P-16). Los trabajos viven en memoria y un reinicio los perdía sin rastro. Mientras
 *    corren se guarda su estado cada pocos segundos en `logs/trabajos/<clave>.json`, y al acabar el final. Si al
 *    arrancar el último guardado decía «en curso», el servidor se reinició a medias: su `estado` lo devuelve con
 *    `en_curso:false, interrumpido:true` y hasta dónde llegó (`hechos`, `titulo`…), hasta que se lance otro.
 *
 * Best-effort: si no se puede escribir en disco, el trabajo sigue igual (solo se pierde el rastro).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.join(RAIZ, 'logs', 'trabajos');
const CADA_MS = 5000;

let enTurno = null;               // { clave, etiqueta, desde }
const iniciadosAqui = new Set();  // claves lanzadas en ESTE proceso (su estado en memoria es el bueno)
const guardados = new Map();      // clave → último estado leído del disco (caché)

const fichero = (clave) => path.join(DIR, `${clave.replace(/[^\w-]/g, '_')}.json`);

function escribir(clave, estado) {
    try {
        fs.mkdirSync(DIR, { recursive: true });
        // Sin los campos internos (`cancelar`) y sin listas largas: lo justo para saber hasta dónde llegó.
        const { cancelar: _c, plan: _p, ...resto } = estado || {};
        const tmp = fichero(clave) + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({ ...resto, guardado: new Date().toISOString() }));
        fs.renameSync(tmp, fichero(clave));
    } catch { /* sin disco: sin rastro, el trabajo sigue */ }
}

/**
 * Toma el turno común y empieza a guardar el estado. `leer()` devuelve el objeto de estado vivo del trabajo.
 * Devuelve `{ fin() }` o `null` si ya hay otro trabajo por lotes en marcha (`motivoOcupado()` dice cuál).
 * `fin()` guarda el estado final y suelta el turno; se puede llamar más de una vez.
 */
export function iniciarTrabajoLote(clave, etiqueta, leer) {
    if (enTurno) return null;
    enTurno = { clave, etiqueta, desde: Date.now() };
    iniciadosAqui.add(clave);
    guardados.delete(clave);
    escribir(clave, leer());
    const reloj = setInterval(() => escribir(clave, leer()), CADA_MS);
    reloj.unref?.();
    let hecho = false;
    return {
        fin() {
            if (hecho) return;
            hecho = true;
            clearInterval(reloj);
            escribir(clave, { ...leer(), en_curso: false });
            if (enTurno?.clave === clave) enTurno = null;
        },
    };
}

/** Texto para la respuesta cuando el turno está tomado. */
export function motivoOcupado() {
    return enTurno ? `hay otro trabajo por lotes en curso («${enTurno.etiqueta}»): espera a que acabe o detenlo` : 'otro trabajo por lotes está en curso';
}

/** El trabajo por lotes que tiene el turno ({ clave, etiqueta, desde }) o null. */
export function trabajoLoteEnCurso() {
    return enTurno ? { ...enTurno } : null;
}

/**
 * El estado que debe ver el cliente: el de memoria si el trabajo se lanzó en este proceso; si no, el último
 * guardado en disco (marcado `interrumpido` si se quedó a medias). Sin nada guardado, el de memoria tal cual.
 */
export function estadoConHistorial(clave, actual) {
    if (iniciadosAqui.has(clave)) return actual;
    if (!guardados.has(clave)) {
        let e = null;
        try { e = JSON.parse(fs.readFileSync(fichero(clave), 'utf8')); } catch { /* nunca se guardó */ }
        guardados.set(clave, e);
    }
    const g = guardados.get(clave);
    if (!g) return actual;
    return { ...actual, ...g, en_curso: false, ...(g.en_curso ? { interrumpido: true } : {}), anterior_al_reinicio: true };
}
