/**
 * Lo que queda de un DEPÓSITO de Cuarentena (`Cuarentena/<categoría>/<depósito>/`) cuando sus documentos
 * ya han salido: reingestar, resolver un duplicado, catalogar una copia sana…
 *
 * Antes cada uno de esos caminos terminaba con un `fs.rm` recursivo del depósito (o de la categoría
 * entera) y se llevaba sin Papelera lo que no había salido: subcarpetas, la copia preparada
 * (`.reemplazo/`), ficheros de 0 bytes, lo que hubiera llegado mientras tanto… (informe de BiblioLud,
 * secciones C e I). Aquí está la regla común, en un solo sitio:
 *   · un depósito al que solo le queda su `estado.json` (la bitácora, que ya no describe nada) se borra;
 *   · si le queda cualquier otra cosa, la carpeta ENTERA va a la Papelera bajo su categoría;
 *   · si la Papelera no la acepta, se queda donde está (nunca se borra a ciegas);
 *   · una carpeta de CATEGORÍA solo se quita si está vacía de verdad.
 */
import fs from 'fs/promises';
import { reciclarCarpeta } from './papelera.js';

/** Retira el resto de un depósito ya vaciado de documentos. Devuelve 'borrado' | 'reciclado' |
 *  'conservado' | 'inexistente'. */
export async function retirarRestoDeDeposito(depDir, categoria, etiqueta = 'cuarentena-resto') {
    let resto;
    try { resto = await fs.readdir(depDir, { withFileTypes: true }); } catch { return 'inexistente'; }
    const soloBitacora = resto.every((e) => e.isFile() && e.name === 'estado.json');
    if (soloBitacora) {
        await fs.rm(depDir, { recursive: true, force: true }).catch(() => {});
        return 'borrado';
    }
    const destino = await reciclarCarpeta(depDir, etiqueta, categoria);
    if (destino) return 'reciclado';
    console.warn(`⚠️ El resto del depósito ${depDir} no entró en la Papelera: se deja en la Cuarentena.`);
    return 'conservado';
}

/** Quita una carpeta SOLO si está vacía (`rmdir` falla si tiene algo: entonces se queda). */
export async function quitarCarpetaSiVacia(dir) {
    try { await fs.rmdir(dir); return true; } catch { return false; }
}

/** Nombres de las SUBCARPETAS de un depósito (sin la copia preparada `.reemplazo/`, que se informa aparte). */
export async function carpetasDeDeposito(depDir) {
    const ents = await fs.readdir(depDir, { withFileTypes: true }).catch(() => []);
    return ents.filter((e) => e.isDirectory() && e.name !== '.reemplazo').map((e) => e.name);
}
