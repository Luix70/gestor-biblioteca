/**
 * ADJUNTAR EL AUDIO A SU DOCUMENTO — reparación de lo ya catalogado (14-dic; gemelo en la ingesta: vigilante.js,
 * unidad «audio de un documento», con el mismo motor src/utils/audio-de-documento.js).
 *
 * Fichas de AUDIOLIBRO que en realidad son el audio de un número de revista (o de un libro): su carpeta se llama como
 * el fichero del documento más una marca de audio («Learn Hot English 2013 03 (audio)» ↔ «Learn Hot English 2013
 * 03.pdf»). Para cada una:
 *   · la carpeta de audio pasa DENTRO de la carpeta del documento, como «Audio/» (movimiento anotado para la copia
 *     de seguridad), y el documento gana `audios[]` (reproductor de la ficha), el formato «audio» y el adjunto;
 *   · una segunda ficha con el MISMO audio (byte a byte) se retira y su carpeta va a la Papelera; una distinta se
 *     guarda como «Audio (2)»;
 *   · la ficha de audiolibro se borra con REDIRECCIÓN al documento (los enlaces viejos llevan a él), sus selecciones
 *     y fichas de lectura pasan al documento, y su colección de audiolibros se borra si queda vacía;
 *   · el nº del número se rellena con el que dicen las pistas («HE 133 - trk 01»), solo si la ficha no lo tiene.
 * No se adjunta si las pistas CONTRADICEN al documento (otro nº, otra fecha que la de su nombre): se informa.
 * La fecha de la FICHA que contradice a la del audio y su nombre (nº 120 «febrero 2012», que es enero) no se cambia
 * aquí: va a una selección para revisarla.
 *
 * Uso:
 *   node scripts/adjuntar-audio-documentos.js                      → ensayo (no escribe nada)
 *   node scripts/adjuntar-audio-documentos.js --ejecutar           → aplica (EN EL NAS: mueve ficheros del árbol CDU)
 *   node scripts/adjuntar-audio-documentos.js --par <audio>:<doc>  → empareja a mano (repetible), p. ej. un libro y
 *                                                                    su audio con nombres distintos
 *   --ids a,b,c        solo esas fichas de audio        --sin-seleccion   no crea la selección de revisión
 * Antes de --ejecutar: copia de la base (node scripts/copia-base.js).
 */
import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import '../src/config.js';
import path from 'node:path';
import fs from 'node:fs/promises';
import { ObjectId } from 'mongodb';
import { conectarDB } from '../src/database.js';
import { progreso } from '../src/utils/progreso-cli.js';
import { carpetaDeDoc } from '../src/mantenimiento/util-mantenimiento.js';
import { crearSeleccion } from '../src/utils/selecciones.js';
import { otroDocEnCarpeta } from '../src/utils/carpeta-en-uso.js';
import {
  emparejarAudiosCatalogados, adjuntarAudio, retirarFichaAudio, buscarAudioEnPapelera, identidadDeAudio, identidadDeNumero, contradiccion, mismoAudio,
} from '../src/utils/audio-de-documento.js';

const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const SIN_SELECCION = args.includes('--sin-seleccion');
const valor = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const IDS = (valor('--ids') || '').split(',').map((s) => s.trim()).filter((s) => ObjectId.isValid(s));
const PARES = args.map((a, i) => (a === '--par' ? args[i + 1] : null)).filter(Boolean)
  .map((p) => p.split(':')).filter(([a, d]) => ObjectId.isValid(a) && ObjectId.isValid(d));

const db = await conectarDB();
const bib = db.collection('biblioteca');
const existe = (p) => fs.access(p).then(() => true, () => false);

console.log(`\n🎧 Audio catalogado aparte de su documento — ${EJECUTAR ? 'EJECUCIÓN' : 'ENSAYO (no se escribe nada)'}\n`);

// 1) Grupos: por nombre (automático) + los pares a mano.
const { grupos, sinPareja } = await emparejarAudiosCatalogados(db, { ids: IDS.length ? IDS : null });
for (const [idAudio, idDoc] of PARES) {
  const audio = await bib.findOne({ _id: new ObjectId(idAudio), naturaleza: 'audiolibro' });
  const doc = await bib.findOne({ _id: new ObjectId(idDoc) });
  if (!audio || !doc) { console.warn(`   ⚠️  par ${idAudio}:${idDoc}: ${!audio ? 'la ficha de audio no existe o no es audiolibro' : 'el documento no existe'}`); continue; }
  const identidad = identidadDeAudio({ titulo: audio.titulo, pistas: (audio.audios || []).map((p) => path.basename(String(p.ruta || ''))) });
  let g = grupos.find((x) => String(x.doc._id) === idDoc);
  if (!g) { g = { doc, audios: [] }; grupos.push(g); }
  if (!g.audios.some((x) => String(x.audio._id) === idAudio)) g.audios.push({ audio, identidad, contradice: contradiccion(identidad, identidadDeNumero(doc)), fechaFicha: null, aMano: true });
}
const totalAudios = grupos.reduce((n, g) => n + g.audios.length, 0);
console.log(`   Documentos con audio aparte: ${grupos.length} · fichas de audio: ${totalAudios} · audiolibros sin pareja: ${sinPareja}\n`);

// 2) Plan / ejecución, documento a documento.
const resumen = { adjuntados: 0, duplicados: 0, segundas: 0, retiradas: 0, numeros: 0, conflictos: 0, errores: 0, recuperados: 0 };
const revisar = new Set();   // documentos cuya fecha de ficha contradice a su audio, o con conflicto
const p = progreso(grupos.length, EJECUTAR ? 'Adjuntando' : 'Comprobando');
grupos.sort((a, b) => String(a.doc.nombre_archivo || a.doc.titulo).localeCompare(String(b.doc.nombre_archivo || b.doc.titulo), 'es', { numeric: true }));

for (const g of grupos) {
  p.paso(g.doc.titulo);
  let doc = g.doc;
  const etiqueta = `«${doc.titulo}» (${doc.nombre_archivo || doc._id})`;
  const conflictos = g.audios.filter((x) => x.contradice);
  if (conflictos.length) {
    resumen.conflictos++;
    revisar.add(String(doc._id));
    p.nota(`   ✗ ${etiqueta}: el audio lo contradice (${conflictos.map((x) => `${x.audio._id}: ${x.contradice}`).join('; ')}) — no se toca`);
    continue;
  }
  for (const x of g.audios.filter((y) => y.fechaFicha)) {
    revisar.add(String(doc._id));
    p.nota(`   ⚠️  ${etiqueta}: la fecha de la ficha no casa con su audio/nombre (${x.fechaFicha}) — a revisar`);
  }

  let carpetaAudioPrincipal = null;   // para comparar las copias siguientes en el ensayo
  for (const x of g.audios) {
    const a = x.audio;
    // Una carpeta de audio que comparte otro documento (transmedia) no se mueve: se llevaría sus ficheros.
    const otro = await otroDocEnCarpeta(db, a.ruta_base, [a._id]);
    if (otro) { resumen.errores++; p.nota(`   ✗ ${etiqueta} ← ${a._id}: su carpeta la comparte «${otro.titulo}» — no se mueve`); continue; }
    let origen = carpetaDeDoc(a);
    if (!(await existe(origen))) {
      // Falta en el árbol: se busca en la Papelera (mismo nombre, mismas pistas).
      const reciclada = await buscarAudioEnPapelera(path.basename(origen), (a.audios || []).map((t) => String(t.ruta || '')));
      if (!reciclada) { resumen.errores++; p.nota(`   ✗ ${etiqueta}: no está la carpeta del audio ${a._id} (${origen}) ni en la Papelera`); continue; }
      p.nota(`   ♻️  ${etiqueta}: el audio ${a._id} no estaba en el árbol; se recupera de la Papelera (${reciclada})`);
      resumen.recuperados++;
      origen = reciclada;
    }
    // La playlist que ya tenía la ficha de audiolibro (títulos ID3, discos, duraciones), con rutas relativas.
    const pistas = (a.audios || []).map((t) => ({ ...t, rel: String(t.ruta || '').slice(String(a.ruta_base).length + 1) }))
      .filter((t) => t.rel);
    try {
      let r;
      if (EJECUTAR) {
        r = await adjuntarAudio(db, doc, origen, { pistas, mover: true, ejecutar: true });
      } else if (carpetaAudioPrincipal) {
        // Ensayo de una segunda copia: el documento aún no tiene audio en disco; se compara con la primera.
        r = (await mismoAudio(origen, carpetaAudioPrincipal))
          ? { ok: true, accion: 'duplicado' } : { ok: true, accion: 'segunda-copia', destino: 'Audio (2)', pistas: pistas.length };
      } else {
        r = await adjuntarAudio(db, doc, origen, { pistas, ejecutar: false });
        carpetaAudioPrincipal = origen;
      }
      if (!r.ok) { resumen.errores++; p.nota(`   ✗ ${etiqueta} ← ${a._id}: ${r.motivo}`); continue; }
      if (r.accion === 'duplicado') resumen.duplicados++;
      else if (r.accion === 'segunda-copia') resumen.segundas++;
      else resumen.adjuntados++;
      const que = r.accion === 'duplicado' ? 'copia idéntica → Papelera'
        : `${r.pistas} pistas → «${path.basename(r.destino || 'Audio')}»${r.accion === 'segunda-copia' ? ' (otra copia, distinta)' : ''}`;
      p.nota(`   ✔ ${etiqueta} ← ${a._id} «${a.titulo}»: ${que}${x.aMano ? ' [a mano]' : ''}`);
      if (EJECUTAR) {
        await retirarFichaAudio(db, a, doc);
        resumen.retiradas++;
        doc = await bib.findOne({ _id: doc._id });   // ya con su audio, para la copia siguiente
      }
    } catch (err) {
      resumen.errores++;
      p.nota(`   ✗ ${etiqueta} ← ${a._id}: ${err.message}`);
    }
  }

  // Nº del número desde sus pistas, solo si la ficha no lo tiene (y nada lo contradice: ya filtrado arriba).
  const numero = g.audios.map((x) => x.identidad.numero).find(Boolean);
  if (numero && doc.tipo_recurso === 'revista' && !identidadDeNumero(doc).numero) {
    resumen.numeros++;
    p.nota(`   #  ${etiqueta}: nº ${numero} (de sus pistas)`);
    if (EJECUTAR) {
      await bib.updateOne({ _id: doc._id }, {
        $set: { numero_issue: String(numero), fecha_actualizacion: new Date() },
        $push: { alertas_agente: `Nº ${numero}, el que dicen las pistas de su audio.` },
      });
    }
  }
}
console.log(`\n   (${p.fin()})`);
console.log(`   Audio adjuntado: ${resumen.adjuntados} · copias idénticas a la Papelera: ${resumen.duplicados} · otras copias guardadas: ${resumen.segundas}`);
const aRetirar = resumen.adjuntados + resumen.duplicados + resumen.segundas;
console.log(`   Fichas de audiolibro retiradas (con redirección): ${EJECUTAR ? resumen.retiradas : `${aRetirar} (al ejecutar)`}`);
console.log(`   Recuperados de la Papelera: ${resumen.recuperados} · Nº rellenado por las pistas: ${resumen.numeros} · con conflicto (no tocados): ${resumen.conflictos} · errores: ${resumen.errores}`);

if (revisar.size && !SIN_SELECCION) {
  const nombre = `Número con audio: fecha o nº a revisar (${revisar.size})`;
  if (EJECUTAR || args.includes('--seleccion')) {
    await crearSeleccion(db, {
      nombre, docs: [...revisar],
      descripcion: 'La fecha de la ficha (o su nº) no casa con lo que dicen su audio y el nombre del fichero. Creada por scripts/adjuntar-audio-documentos.js.',
    });
    console.log(`\n   📌 Selección creada: «${nombre}»`);
  } else {
    console.log(`\n   📌 Al ejecutar se creará la selección «${nombre}» (o ahora con --seleccion).`);
  }
}
if (!EJECUTAR) console.log('\n   Ensayo: no se ha escrito nada. Para aplicar (en el NAS, con copia de la base hecha): --ejecutar\n');
process.exit(0);
