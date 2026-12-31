import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Captura de LOGS para el panel: un buffer en memoria (últimas N líneas, para la vista en vivo) y un
 * fichero persistente `logs/app.log` (para tamaño/purga). Lo alimenta `consola-timestamp.js`.
 * El fichero vive en /app/logs (bind mount del NAS) → persiste entre despliegues SI el rsync excluye
 * /logs (ver actualizar-GestorBiblioteca.sh). Los logs de stdout (docker) sí se pierden en cada deploy.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..', '..');
const DIR_LOGS = (() => {
    const v = process.env.PATH_LOGS || 'logs';
    return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
})();
const ARCHIVO = path.join(DIR_LOGS, 'app.log');
const MAX_BUFFER = Number(process.env.LOG_BUFFER_LINEAS || 1500);   // líneas en memoria (vista en vivo)
const CAP_BYTES = Number(process.env.LOG_MAX_BYTES || 25 * 1024 * 1024); // tope de seguridad del fichero

const buffer = [];
let stream = null;
let desdeUltimoChequeo = 0;

try { fs.mkdirSync(DIR_LOGS, { recursive: true }); stream = fs.createWriteStream(ARCHIVO, { flags: 'a' }); }
catch { /* sin fichero: el buffer en memoria sigue funcionando */ }

const RE_FECHA = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\]/;

function reescribir(lineas) {
    try { if (stream) { stream.end(); stream = null; } } catch { /* ignora */ }
    try { fs.writeFileSync(ARCHIVO, lineas.join('\n') + (lineas.length ? '\n' : '')); } catch { /* ignora */ }
    try { stream = fs.createWriteStream(ARCHIVO, { flags: 'a' }); } catch { /* ignora */ }
}

// Copias rotadas que se guardan (app.log.1 = la más reciente … app.log.N). Con 25 MB cada una, 5 copias ≈ 125 MB de
// historia (unas semanas): el NAS tiene sitio de sobra y el log es la única constancia de muchas cosas.
const ROTADOS = Number(process.env.LOG_ROTADOS ?? 5);

/**
 * Tope de seguridad: si el fichero pasa de CAP_BYTES, se ROTA (app.log → app.log.1, .1 → .2 … hasta LOG_ROTADOS) y se
 * empieza uno nuevo. Antes se quedaba con las últimas 5.000 líneas y TIRABA el resto: 25 MB → 0,4 MB de golpe (26-nov,
 * 06:51), y con ellos la única constancia de las llamadas de pago de los días anteriores. Con LOG_ROTADOS=0, el
 * comportamiento de antes.
 */
function quizasRecortar() {
    if (!stream || ++desdeUltimoChequeo < 2000) return;
    desdeUltimoChequeo = 0;
    let bytes = 0; try { bytes = fs.statSync(ARCHIVO).size; } catch { return; }
    if (bytes <= CAP_BYTES) return;
    if (ROTADOS > 0) {
        try {
            if (stream) { stream.end(); stream = null; }
            // Corre las copias una posición (la más antigua se pierde) y la actual pasa a ser la .1.
            try { fs.rmSync(`${ARCHIVO}.${ROTADOS}`, { force: true }); } catch { /* no estaba */ }
            for (let i = ROTADOS - 1; i >= 1; i--) {
                if (fs.existsSync(`${ARCHIVO}.${i}`)) fs.renameSync(`${ARCHIVO}.${i}`, `${ARCHIVO}.${i + 1}`);
            }
            fs.renameSync(ARCHIVO, `${ARCHIVO}.1`);
        } catch { /* si no se pudo rotar, al menos no crece sin fin: abajo se recorta */ }
        try { stream = fs.createWriteStream(ARCHIVO, { flags: 'a' }); } catch { /* ignora */ }
        try { if (fs.statSync(ARCHIVO).size <= CAP_BYTES) return; } catch { return; }
    }
    let lineas = [];
    try { lineas = fs.readFileSync(ARCHIVO, 'utf8').split('\n'); } catch { return; }
    reescribir(lineas.slice(-5000));
}

/** Las copias rotadas que hay (app.log.1 … app.log.N), de la más reciente a la más antigua. */
export function logsRotados() {
    const out = [];
    for (let i = 1; i <= Math.max(ROTADOS, 1); i++) if (fs.existsSync(`${ARCHIVO}.${i}`)) out.push(`${ARCHIVO}.${i}`);
    return out;
}

export function anotar(linea) {
    buffer.push(linea);
    if (buffer.length > MAX_BUFFER) buffer.shift();
    if (stream) { try { stream.write(linea + '\n'); } catch { /* ignora */ } }
    quizasRecortar();
}

export function ultimasLineas(n = 300) {
    return buffer.slice(-Math.max(1, Math.min(n, MAX_BUFFER)));
}

export function infoLog() {
    let bytes = 0; try { bytes = fs.statSync(ARCHIVO).size; } catch { /* aún no */ }
    return { archivo: ARCHIVO, bytes, lineas_buffer: buffer.length, max_bytes: CAP_BYTES };
}

/** Las copias rotadas que hay en disco (app.log.1, .2…), con su tamaño. */
function copiasRotadas() {
    const lista = [];
    for (let i = 1; i <= Math.max(ROTADOS, 20); i++) {
        try { lista.push({ nombre: path.basename(`${ARCHIVO}.${i}`), bytes: fs.statSync(`${ARCHIVO}.${i}`).size }); } catch { /* no está */ }
    }
    return lista;
}

/**
 * Purga el fichero: `todo:true` lo vacía; `dias:N` conserva las líneas de los últimos N días. Las copias ROTADAS
 * (app.log.1 y siguientes) no se tocan salvo `conRotadas:true`; la respuesta dice cuáles quedan (encargo 21, V-18:
 * antes se callaba que seguían ahí). Que vaciarlo pida la contraseña lo decide la ruta.
 */
export function purgarLog({ dias = null, todo = false, conRotadas = false } = {}) {
    if (todo) {
        reescribir([]); buffer.length = 0;
        const borradas = [];
        if (conRotadas) for (const c of copiasRotadas()) { try { fs.rmSync(path.join(path.dirname(ARCHIVO), c.nombre), { force: true }); borradas.push(c.nombre); } catch { /* sigue */ } }
        return { ok: true, conservado: 'nada', copias_rotadas: copiasRotadas(), ...(conRotadas ? { copias_borradas: borradas } : {}) };
    }
    const d = Number(dias);
    if (!d || d <= 0) return { ok: false, motivo: 'indica { dias: N } o { todo: true }' };
    const cutoff = Date.now() - d * 86400000;
    let lineas = [];
    try { lineas = fs.readFileSync(ARCHIVO, 'utf8').split('\n'); } catch { return { ok: false, motivo: 'no hay fichero de log' }; }
    const conservar = lineas.filter(l => {
        const m = l.match(RE_FECHA);
        if (!m) return true; // línea sin marca (continuación) → conservar
        return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() >= cutoff;
    });
    reescribir(conservar.filter(Boolean));
    return { ok: true, conservado: `${d} día(s)`, lineas: conservar.length, copias_rotadas: copiasRotadas() };
}
