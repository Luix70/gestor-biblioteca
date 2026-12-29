/**
 * ASIGNAR LAS FICHAS DE LECTURA SIN DUEÑO a la cuenta del administrador (29-dic, de un solo uso).
 *
 * Desde el 29-dic cada ficha de lectura guarda en `creada_por` la cuenta que la creó (tomada de la sesión): el
 * administrador ve todas y un invitado solo las suyas. Las fichas creadas antes no tienen ese campo; hasta ahora
 * solo el administrador podía crearlas, así que todas son suyas. Este script les pone `creada_por` = la cuenta del
 * administrador (por defecto la de arranque, PANEL_ADMIN_USER o «Luis»; otra con `--cuenta <nombre>`).
 *
 * Qué escribe (solo con --ejecutar): `creada_por` en las fichas de `fichas_lectura` que no lo tienen. Nada más (ni
 * la fecha de actualización: la ficha no ha cambiado). En seco no escribe NADA.
 *
 *   sudo docker exec -t gestor-biblioteca node scripts/asignar-fichas-lectura.js                  (seco: lista)
 *   sudo docker exec -t gestor-biblioteca node scripts/asignar-fichas-lectura.js --ejecutar
 *   sudo docker exec -t gestor-biblioteca node scripts/asignar-fichas-lectura.js --cuenta Luix70 --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { progreso } from '../src/utils/progreso-cli.js';

const EJECUTAR = process.argv.includes('--ejecutar');

// --cuenta <nombre>: la cuenta a la que se asignan (por defecto, la del administrador de arranque, como auth.js).
function argCuenta() {
    const i = process.argv.indexOf('--cuenta');
    if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
    return process.env.PANEL_ADMIN_USER || 'Luis';
}

async function main() {
    const cuenta = argCuenta();
    const db = await conectarDB();
    const col = db.collection('fichas_lectura');
    console.log(EJECUTAR ? `\n✍️  EJECUTAR · asignar fichas de lectura sin dueño a «${cuenta}»`
        : `\n🔍 SECO · fichas de lectura sin dueño que se asignarían a «${cuenta}» (no se escribe nada)`);

    const filtro = { $or: [{ creada_por: { $exists: false } }, { creada_por: null }, { creada_por: '' }] };
    const total = await col.countDocuments({});
    const sinDueno = await col.find(filtro, { projection: { ambito: 1, ref: 1, titulo_ficha: 1, lector: 1 } }).toArray();
    console.log(`Fichas de lectura: ${total} · sin dueño: ${sinDueno.length}`);

    const barra = progreso(sinDueno.length, EJECUTAR ? 'Asignando' : 'Revisando');
    let asignadas = 0;
    for (const f of sinDueno) {
        const desc = `${f.ambito} ${f.ref} · «${f.titulo_ficha || 'sin título'}»${f.lector ? ` · lector ${f.lector}` : ''}`;
        if (EJECUTAR) {
            // El filtro se repite en la escritura: si entretanto alguien le dio dueño, no se pisa.
            const r = await col.updateOne({ _id: f._id, ...filtro }, { $set: { creada_por: cuenta } });
            if (r.modifiedCount) asignadas++;
        }
        barra.paso(desc);
        if (!EJECUTAR) barra.nota(`   ${f._id} · ${desc}`);
    }
    barra.fin();

    console.log('\n=== RESUMEN ===');
    if (EJECUTAR) console.log(`Asignadas a «${cuenta}»: ${asignadas} de ${sinDueno.length}.`);
    else console.log(`Se asignarían a «${cuenta}»: ${sinDueno.length}. No se ha escrito nada; con --ejecutar se aplica.`);
    process.exit(0);
}

main().catch((e) => { console.error('❌', e); process.exit(1); });
