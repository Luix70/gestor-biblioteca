/**
 * ASIGNAR DUEÑO a las FICHAS DE LECTURA y SELECCIONES que no lo tienen (29-dic, de un solo uso).
 *
 * Desde el 29-dic las fichas de lectura y las selecciones guardan en `creada_por` la cuenta que las creó (tomada de
 * la sesión): el administrador ve todas y un invitado solo las suyas (informe de BiblioLud §F y §G). Las creadas
 * antes no tienen ese campo; hasta ahora solo el administrador podía crearlas, y las selecciones que crean los
 * scripts de mantenimiento («… por revisar», «Portada sospechosa…», «Capítulos por unir…») también son suyas.
 * Este script les pone `creada_por` = la cuenta del administrador (por defecto la de arranque, PANEL_ADMIN_USER o
 * «Luis»; otra con `--cuenta <nombre>`).
 *
 * (Una selección sin dueño ya se trata como del administrador —un invitado no la ve—, así que esto no cambia lo que
 * ve nadie: deja el dato escrito, que es lo que lee un cliente en `creada_por`.)
 *
 * Qué escribe (solo con --ejecutar): `creada_por` en las de `fichas_lectura` y `selecciones` que no lo tienen. Nada
 * más (ni la fecha de actualización: no han cambiado). En seco no escribe NADA.
 *
 *   sudo docker exec -t gestor-biblioteca node scripts/asignar-creada-por.js                  (seco: lista)
 *   sudo docker exec -t gestor-biblioteca node scripts/asignar-creada-por.js --ejecutar
 *   sudo docker exec -t gestor-biblioteca node scripts/asignar-creada-por.js --cuenta Luix70 --ejecutar
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import { conectarDB } from '../src/database.js';
import { progreso } from '../src/utils/progreso-cli.js';
import { cuentaAdministrador } from '../src/utils/selecciones.js';

const EJECUTAR = process.argv.includes('--ejecutar');
const SIN_DUENO = { $or: [{ creada_por: { $exists: false } }, { creada_por: null }, { creada_por: '' }] };

// --cuenta <nombre>: la cuenta a la que se asignan (por defecto, la del administrador de arranque, como auth.js).
function argCuenta() {
    const i = process.argv.indexOf('--cuenta');
    if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
    return cuentaAdministrador();
}

// Qué se mira de cada colección y cómo se describe cada elemento en el listado del seco.
const COLECCIONES = [
    {
        nombre: 'fichas_lectura', etiqueta: 'fichas de lectura',
        proyeccion: { ambito: 1, ref: 1, titulo_ficha: 1, lector: 1 },
        describir: (f) => `${f.ambito} ${f.ref} · «${f.titulo_ficha || 'sin título'}»${f.lector ? ` · lector ${f.lector}` : ''}`,
    },
    {
        nombre: 'selecciones', etiqueta: 'selecciones',
        proyeccion: { nombre: 1, efimera: 1, docs: 1 },
        describir: (s) => `«${s.nombre}» · ${(s.docs || []).length} doc.${s.efimera ? ' · efímera (enlace compartido)' : ''}`,
    },
];

async function asignar(db, def, cuenta) {
    const col = db.collection(def.nombre);
    const total = await col.countDocuments({});
    const sinDueno = await col.find(SIN_DUENO, { projection: def.proyeccion }).toArray();
    console.log(`\n${def.etiqueta}: ${total} · sin dueño: ${sinDueno.length}`);

    const barra = progreso(sinDueno.length, EJECUTAR ? `Asignando ${def.etiqueta}` : `Revisando ${def.etiqueta}`);
    let asignadas = 0;
    let listadas = 0;
    for (const x of sinDueno) {
        const desc = def.describir(x);
        if (EJECUTAR) {
            // El filtro se repite en la escritura: si entretanto alguien le dio dueño, no se pisa.
            const r = await col.updateOne({ _id: x._id, ...SIN_DUENO }, { $set: { creada_por: cuenta } });
            if (r.modifiedCount) asignadas++;
        } else if (listadas < 40) {
            barra.nota(`   ${x._id} · ${desc}`);
            listadas++;
        }
        barra.paso(desc);
    }
    barra.fin();
    if (!EJECUTAR && sinDueno.length > listadas) console.log(`   … y ${sinDueno.length - listadas} más`);
    return { total: sinDueno.length, asignadas };
}

async function main() {
    const cuenta = argCuenta();
    const db = await conectarDB();
    console.log(EJECUTAR ? `\n✍️  EJECUTAR · dar dueño «${cuenta}» a las fichas de lectura y selecciones que no lo tienen`
        : `\n🔍 SECO · fichas de lectura y selecciones sin dueño que pasarían a «${cuenta}» (no se escribe nada)`);

    const resumen = [];
    for (const def of COLECCIONES) resumen.push([def.etiqueta, await asignar(db, def, cuenta)]);

    console.log('\n=== RESUMEN ===');
    for (const [etq, r] of resumen) {
        console.log(EJECUTAR ? `${etq}: asignadas a «${cuenta}» ${r.asignadas} de ${r.total}` : `${etq}: se asignarían a «${cuenta}» ${r.total}`);
    }
    if (!EJECUTAR) console.log('No se ha escrito nada; con --ejecutar se aplica.');
    process.exit(0);
}

main().catch((e) => { console.error('❌', e); process.exit(1); });
