/**
 * CENSO de SCOUT — inventario de «eventualidades» de una carpeta cualquiera (5-dic).
 *
 * SCOUT es el «comprador» de la biblioteca: recibe una carpeta con contenido diverso, se queda con los libros y deja
 * clasificado lo demás (cine, series, música…) para los scouts que vendrán. Antes de mover nada conviene saber QUÉ
 * SITUACIONES hay en esa carpeta y cómo las trataría: este módulo recorre el árbol que ya escaneó SCOUT
 * (`scout·escanear`, con el detalle de cada comprimido) y, sin mover nada, etiqueta cada fichero y cada carpeta con
 * sus eventualidades. Lee solo la CABECERA de los ficheros (y la cola de los PDF), nunca un documento entero.
 *
 * Cada eventualidad tiene: id, descripción, cómo la trata SCOUT hoy, y cuenta/bytes/ejemplos en el censo. El informe
 * sirve para decidir con el usuario qué tratamiento cambiar; el inventario JSONL (un fichero por línea) permite
 * consultas posteriores sin volver a recorrer el disco.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { CATEGORIAS, BANDEJAS } from './scout.js';

// ═══ CATÁLOGO DE EVENTUALIDADES ══════════════════════════════════════════════════════════════════════════════
// trato = lo que hace SCOUT HOY con eso (para revisarlo con el usuario).
export const EVENTUALIDADES = {
  // ── Ficheros: integridad ──
  'descarga-incompleta': { grupo: 'Integridad', desc: 'Descarga a medias (.part, .crdownload, .!ut, .partial…)', trato: 'No es un documento (clase «otro»): se queda donde está. A revisar: ¿apartarlas, o borrarlas si hay copia completa?' },
  'vacio': { grupo: 'Integridad', desc: 'Fichero de 0 bytes', trato: 'Viaja con su carpeta; la ingesta lo manda a Cuarentena/ilegibles.' },
  'relleno-ceros': { grupo: 'Integridad', desc: 'Cabecera llena de ceros (descarga preasignada que nunca se completó)', trato: 'Viaja como documento y la ingesta lo rechaza como ilegible. A revisar.' },
  'extension-enganosa': { grupo: 'Integridad', desc: 'El contenido no es lo que dice la extensión (un .pdf que es HTML, un .zip que es RAR…)', trato: 'Se decide por la extensión. A revisar caso por caso.' },
  'pdf-truncado': { grupo: 'Integridad', desc: 'PDF sin «%%EOF» al final (copia cortada)', trato: 'Va a la biblioteca; si no se abre, la ingesta lo manda a Cuarentena/ilegibles.' },
  'pdf-cifrado': { grupo: 'Integridad', desc: 'PDF con cifrado (/Encrypt): puede no dejar extraer texto o pedir contraseña', trato: 'Va a la biblioteca; sin texto, se identifica por visión/nombre.' },
  'comprimido-ilegible': { grupo: 'Integridad', desc: 'Comprimido que no se puede listar (dañado, cifrado o formato raro)', trato: 'Se trata como «dudoso» (posible documento): va con su carpeta a PreProceso, que lo deja con .NO_SE_PUDO_DESCOMPRIMIR.' },
  'multiparte-incompleto': { grupo: 'Integridad', desc: 'Comprimido por volúmenes con partes que faltan', trato: 'Se mira solo la parte 1. A revisar: sin todas las partes no se puede abrir.' },
  'multiparte-dudoso': { grupo: 'Integridad', desc: 'Comprimido por volúmenes con todas las partes del mismo tamaño (la última suele ser menor: ¿falta alguna?)', trato: 'Como cualquier comprimido. A revisar.' },
  // ── Ficheros: contenido de comprimidos ──
  'comprimido-documentos': { grupo: 'Comprimidos', desc: 'Comprimido con documentos dentro', trato: 'Es material de biblioteca: viaja con su unidad (PreProceso lo expande).' },
  'comprimido-imagenes': { grupo: 'Comprimidos', desc: 'Comprimido solo de imágenes (cómic o escaneo)', trato: 'Material de biblioteca (se renombra a .cbz/.cbr).' },
  'comprimido-video': { grupo: 'Comprimidos', desc: 'Comprimido con vídeo', trato: 'Audiovisual.' },
  'comprimido-audio': { grupo: 'Comprimidos', desc: 'Comprimido con audio', trato: 'Audio: música o audiolibro, según la carpeta.' },
  'comprimido-software': { grupo: 'Comprimidos', desc: 'Comprimido con programas/instaladores', trato: 'Se deja.' },
  'comprimido-otro': { grupo: 'Comprimidos', desc: 'Comprimido con otras cosas (código, datos…)', trato: 'Se deja.' },
  'comprimido-anidado': { grupo: 'Comprimidos', desc: 'Comprimido que contiene otros comprimidos', trato: 'PreProceso los abre en la misma pasada.' },
  // ── Ficheros: nombres ──
  'nombre-isbn': { grupo: 'Nombres', desc: 'El nombre es (o empieza por) un ISBN', trato: 'Bueno: la ingesta pivota por el ISBN del nombre.' },
  'nombre-codificacion-rota': { grupo: 'Nombres', desc: 'Nombre con caracteres de codificación rota («ßrabes», «Ã©»)', trato: 'Se conserva tal cual; el título sale del contenido. A revisar si conviene corregir.' },
  'nombre-personal': { grupo: 'Nombres', desc: 'Nombre de documento personal/administrativo (factura, nómina, DNI…)', trato: 'Se deja (nunca a la biblioteca).' },
  'duplicado-probable': { grupo: 'Nombres', desc: 'Mismo nombre y mismo tamaño en otra carpeta del árbol', trato: 'Los dos viajan; la ingesta borra solo la copia de hash idéntico.' },
  // ── Ficheros sueltos por clase (en la carpeta raíz explorada) ──
  'suelto-documento': { grupo: 'Sueltos en la raíz', desc: 'Documento suelto en la raíz explorada', trato: 'Con sus compañeros del mismo nombre → PreProceso (o Inbox si es uno solo).' },
  'suelto-video': { grupo: 'Sueltos en la raíz', desc: 'Vídeo suelto en la raíz', trato: 'Película/documental/serie por su nombre → su carpeta _CINE/_DOCUMENTALES/…' },
  'suelto-audio': { grupo: 'Sueltos en la raíz', desc: 'Audio suelto en la raíz', trato: 'Nunca se mueve el audio de la raíz (no se sabe de qué es). Se deja.' },
  'suelto-software': { grupo: 'Sueltos en la raíz', desc: 'Instalador/imagen de disco suelto en la raíz', trato: 'Se deja.' },
  'suelto-otro': { grupo: 'Sueltos en la raíz', desc: 'Otro fichero suelto en la raíz (hojas de cálculo, textos, desconocidos)', trato: 'Se deja.' },
  // ── Carpetas ──
  'carpeta-vacia': { grupo: 'Carpetas', desc: 'Carpeta sin ningún fichero (a ninguna profundidad)', trato: 'Se ignora. (Las que SCOUT vacía al mover sí se retiran.)' },
  'carpeta-guiada': { grupo: 'Carpetas', desc: 'Carpeta con _guia.json (de un usuario o de otro scout)', trato: 'Se respeta: una guía ajena manda.' },
  'carpeta-indice-alfabetico': { grupo: 'Carpetas', desc: 'Índice alfabético (subcarpetas A, B, C… o 0-9), típico de recopilatorios «por autor»', trato: 'Se baja nivel a nivel hasta las unidades. A revisar: ¿una colección por letra/autor?' },
  'carpeta-profunda': { grupo: 'Carpetas', desc: 'Rama con más de 6 niveles de carpetas', trato: 'Se recorre hasta 14 niveles; más abajo no se ve.' },
  'carpeta-ilegible': { grupo: 'Carpetas', desc: 'Carpeta que no se pudo leer (permisos, nombre imposible)', trato: 'Se deja.' },
  'carpeta-mixta-docs-video': { grupo: 'Carpetas', desc: 'Documentos y vídeos juntos en la misma carpeta', trato: 'Si el vídeo domina (≥80 % de bytes) es audiovisual; si no, va a PreProceso con todo.' },
};

// ═══ FIRMAS (magic bytes) ════════════════════════════════════════════════════════════════════════════════════
function firmaDe(buf) {
  if (!buf || !buf.length) return 'vacio';
  if (buf.subarray(0, Math.min(buf.length, 64)).every((b) => b === 0)) return 'ceros';
  const a = buf.subarray(0, 8).toString('latin1');
  if (a.startsWith('%PDF')) return 'pdf';
  if (a.startsWith('PK\x03\x04') || a.startsWith('PK\x05\x06')) return 'zip';
  if (a.startsWith('Rar!')) return 'rar';
  if (buf[0] === 0x37 && buf[1] === 0x7a && buf[2] === 0xbc && buf[3] === 0xaf) return '7z';
  if (a.startsWith('AT&TFORM')) return 'djvu';
  if (a.startsWith('ITSF')) return 'chm';
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return 'ole';
  if (buf.length >= 68 && buf.subarray(60, 68).toString('latin1') === 'BOOKMOBI') return 'mobi';
  if (buf.length >= 68 && buf.subarray(60, 68).toString('latin1') === 'TEXtREAd') return 'mobi';
  if (a.startsWith('{\\rtf')) return 'rtf';
  if (buf[0] === 0x1f && buf[1] === 0x8b) return 'gz';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (a.startsWith('\x89PNG')) return 'png';
  if (a.startsWith('MZ')) return 'exe';
  const ini = buf.subarray(0, 512).toString('latin1').replace(/^﻿|^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
  if (ini.startsWith('<!doctype html') || ini.startsWith('<html') || ini.startsWith('<head')) return 'html';
  return null;   // desconocida: no se compara
}
// Firma ESPERADA por extensión (solo las que importan para documentos y comprimidos).
const ESPERADA = {
  pdf: ['pdf'], epub: ['zip'], cbz: ['zip'], zip: ['zip'], docx: ['zip'], xlsx: ['zip'], pptx: ['zip'], odt: ['zip'],
  rar: ['rar'], cbr: ['rar'], '7z': ['7z'], cb7: ['7z'], djvu: ['djvu'], djv: ['djvu'], chm: ['chm'],
  mobi: ['mobi'], azw: ['mobi'], azw3: ['mobi'], prc: ['mobi'], doc: ['ole', 'rtf'], xls: ['ole'], ppt: ['ole'], rtf: ['rtf'],
};

async function leerTrozos(abs, tamano, { cola = false } = {}) {
  let fh = null;
  try {
    fh = await fs.open(abs, 'r');
    const cab = Buffer.alloc(Math.min(4096, tamano));
    await fh.read(cab, 0, cab.length, 0);
    let fin = null;
    if (cola && tamano > 4096) {
      fin = Buffer.alloc(Math.min(4096, tamano));
      await fh.read(fin, 0, fin.length, tamano - fin.length);
    }
    return { cab, fin: fin || cab };
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}

// ═══ REGLAS DE NOMBRE ═══════════════════════════════════════════════════════════════════════════════════════
const RE_INCOMPLETA = /\.(part|crdownload|partial|download|!ut|!qb|bc!|aria2|opdownload|tmp)$/i;
const RE_PARTE_RAR = /^(.*)\.part0*(\d+)\.rar$/i;
const RE_RAR_VIEJO = /^(.*)\.(rar|r(\d{2}))$/i;
const RE_7Z_VOL = /^(.*\.7z)\.0*(\d+)$/i;
const RE_ISBN_NOMBRE = /^\s*(97[89][\d-]{10,14}|\d{9}[\dXx])(?=[\s._\-()[\]]|$)/;
const RE_CODIFICACION_ROTA = /Ã[\x80-\xBF¡-ÿ]|Â[\x80-\xBF ]|�|[ß](?=[a-záéíóúñ])/;
const RE_PERSONAL = /\b(factura|facturas|n[oó]mina|n[oó]minas|extracto|recibo|dni|pasaporte|contrato|presupuesto|curr[ií]cul(um|o)|declaraci[oó]n|hacienda|irpf|p[oó]liza|albar[aá]n|invoice|receipt|payslip|escritura|hipoteca|vida\s+laboral|justificante)\b/i;
const RE_LETRA = /^([a-zñ]|0-9|#|\d|[a-z]\s*-\s*[a-z])$/i;

// ═══ CENSO ══════════════════════════════════════════════════════════════════════════════════════════════════
/**
 * @param {object} arbol  el nodo raíz de `scout·escanear`
 * @param {object} opts
 *   - acciones: las de `scout·decidir` (para cruzar cada carpeta con lo que haría SCOUT)
 *   - alPasar(rel): progreso por fichero
 *   - inventario(linea): recibe un objeto por fichero (para el JSONL)
 * @returns {{ev: Map<string,{n:number,bytes:number,ejemplos:string[]}>, extensiones: Map<string,{n,bytes}>, totales}}
 */
export async function censar(arbol, { acciones = [], alPasar = () => {}, inventario = null } = {}) {
  const ev = new Map();
  const anotar = (id, rel, bytes = 0, extra = '') => {
    if (!ev.has(id)) ev.set(id, { n: 0, bytes: 0, ejemplos: [] });
    const e = ev.get(id);
    e.n++; e.bytes += bytes;
    if (e.ejemplos.length < 15) e.ejemplos.push(extra ? `${rel}  — ${extra}` : rel);
  };
  const extensiones = new Map();
  const porNombreTamano = new Map();   // «nombre|tamaño» → [rel]
  const totales = { ficheros: 0, carpetas: 0, bytes: 0, leidos: 0 };

  async function visitar(n, nivel) {
    totales.carpetas++;
    if (n.ilegible) { anotar('carpeta-ilegible', n.rel || '(raíz)'); return; }
    if (n.tieneGuia && n.rel) anotar('carpeta-guiada', n.rel);
    if (n.rel && n.tot.ficheros === 0) anotar('carpeta-vacia', n.rel);
    if (nivel === 6 && n.hijos.length) anotar('carpeta-profunda', n.rel);
    const hijosNombres = n.hijos.map((h) => h.nombre.trim());
    if (hijosNombres.length >= 5 && hijosNombres.filter((x) => RE_LETRA.test(x)).length >= hijosNombres.length * 0.7) {
      anotar('carpeta-indice-alfabetico', n.rel || '(raíz)', n.tot.bytes, `${hijosNombres.length} subcarpetas`);
    }
    const propios = { doc: 0, video: 0 };
    for (const f of n.ficheros) if (f.clase === 'doc') propios.doc++; else if (f.clase === 'video' || f.clase === 'comprimido:video') propios.video++;
    if (propios.doc && propios.video) anotar('carpeta-mixta-docs-video', n.rel || '(raíz)', n.tot.bytes, `${propios.doc} doc · ${propios.video} vídeo`);

    // Volúmenes de comprimidos de esta carpeta: base → números de parte y tamaños.
    const volumenes = new Map();

    for (const f of n.ficheros) {
      const rel = n.rel ? `${n.rel}/${f.n}` : f.n;
      const abs = path.join(n.abs, f.n);
      alPasar(rel);
      totales.ficheros++; totales.bytes += f.b;
      const ext = (path.extname(f.n).slice(1) || '(sin)').toLowerCase().slice(0, 12);
      const ex = extensiones.get(ext) || { n: 0, bytes: 0 };
      ex.n++; ex.bytes += f.b; extensiones.set(ext, ex);
      const flags = [];
      const marca = (id, extra) => { anotar(id, rel, f.b, extra); flags.push(id); };

      // Nombre
      if (RE_INCOMPLETA.test(f.n)) marca('descarga-incompleta');
      if (RE_ISBN_NOMBRE.test(f.n)) marca('nombre-isbn');
      if (RE_CODIFICACION_ROTA.test(f.n)) marca('nombre-codificacion-rota');
      if (RE_PERSONAL.test(f.n.replace(/[._]/g, ' '))) marca('nombre-personal');
      if (f.b === 0) marca('vacio');
      if (f.b > 100 * 1024) {
        const clave = `${f.n.toLowerCase()}|${f.b}`;
        const lista = porNombreTamano.get(clave) || [];
        lista.push(rel); porNombreTamano.set(clave, lista);
      }
      // Volúmenes
      let mv = f.n.match(RE_PARTE_RAR);
      if (mv) agregarVolumen(volumenes, `${mv[1]}.rar`, Number(mv[2]), f.b, rel);
      else if ((mv = f.n.match(RE_7Z_VOL))) agregarVolumen(volumenes, mv[1], Number(mv[2]), f.b, rel);
      else if ((mv = f.n.match(RE_RAR_VIEJO)) && n.ficheros.some((g) => /\.r\d{2}$/i.test(g.n) && g.n.slice(0, -4).toLowerCase() === mv[1].toLowerCase())) {
        agregarVolumen(volumenes, `${mv[1]}.rar`, mv[3] !== undefined ? Number(mv[3]) + 2 : 1, f.b, rel);
      }

      // Contenido: cabecera (y cola de los PDF)
      let firma = null;
      const extEsperada = ESPERADA[ext];
      if (f.b > 0 && (extEsperada || f.clase === 'doc' || RE_INCOMPLETA.test(f.n))) {
        const trozos = await leerTrozos(abs, f.b, { cola: ext === 'pdf' });
        totales.leidos++;
        if (trozos) {
          firma = firmaDe(trozos.cab);
          if (firma === 'ceros') marca('relleno-ceros');
          else if (extEsperada && firma && !extEsperada.includes(firma)) marca('extension-enganosa', `.${ext} es ${firma}`);
          if (ext === 'pdf' && firma === 'pdf') {
            const finTxt = trozos.fin.toString('latin1');
            if (!/%%EOF/.test(finTxt)) marca('pdf-truncado');
            if (/\/Encrypt\b/.test(finTxt) || /\/Encrypt\b/.test(trozos.cab.toString('latin1'))) marca('pdf-cifrado');
          }
        }
      }

      // Comprimidos (detalle de scout·escanear)
      if (f.comp) {
        if (f.comp.error) marca('comprimido-ilegible', f.comp.error);
        else {
          const k = { doc: 'comprimido-documentos', imagenes: 'comprimido-imagenes', video: 'comprimido-video', audio: 'comprimido-audio', software: 'comprimido-software' }[f.comp.clase] || 'comprimido-otro';
          marca(k, `${f.comp.entradas} entradas`);
          if (f.comp.anidados) marca('comprimido-anidado', `${f.comp.anidados} comprimido(s) dentro`);
        }
      }

      // Sueltos en la raíz explorada
      if (!n.rel) {
        const c = f.clase.startsWith('comprimido:doc') || f.clase === 'doc' || f.clase === 'audiolibro' ? 'suelto-documento'
          : f.clase === 'video' || f.clase === 'comprimido:video' ? 'suelto-video'
            : f.clase === 'audio' || f.clase === 'comprimido:audio' ? 'suelto-audio'
              : f.clase === 'software' || f.clase === 'comprimido:software' ? 'suelto-software' : 'suelto-otro';
        marca(c);
      }

      if (inventario) inventario({ rel, b: f.b, clase: f.clase, ext, firma, ev: flags, comp: f.comp ? { clase: f.comp.clase, entradas: f.comp.entradas, error: f.comp.error || undefined } : undefined });
    }

    // Volúmenes: ¿faltan partes?
    for (const [base, v] of volumenes) {
      const nums = [...v.partes.keys()].sort((a, b) => a - b);
      const max = nums[nums.length - 1];
      const faltan = [];
      for (let i = 1; i <= max; i++) if (!v.partes.has(i)) faltan.push(i);
      const rel = n.rel ? `${n.rel}/${base}` : base;
      if (faltan.length) anotar('multiparte-incompleto', rel, v.bytes, `${nums.length} parte(s); faltan ${faltan.slice(0, 8).join(', ')}${faltan.length > 8 ? '…' : ''}`);
      else if (nums.length >= 2 && new Set([...v.partes.values()]).size === 1) anotar('multiparte-dudoso', rel, v.bytes, `${nums.length} partes de ${Math.round(v.partes.get(1) / 1048576)} MB`);
    }

    for (const h of n.hijos) await visitar(h, nivel + 1);
  }

  await visitar(arbol, 0);

  for (const [, lista] of porNombreTamano) {
    if (lista.length < 2) continue;
    anotar('duplicado-probable', lista[0], 0, `${lista.length} copias: ${lista.slice(1, 3).join(' | ')}${lista.length > 3 ? '…' : ''}`);
  }

  // Lo que haría SCOUT con cada carpeta/unidad (decidir): también es una eventualidad, por motivo.
  const decisiones = new Map();
  for (const a of acciones) {
    const motivo = String(a.motivo || '').replace(/\d+/g, 'N').replace(/«[^»]*»/g, '«…»').slice(0, 90);
    const c = a.cat;
    const donde = a.tipo === 'dejar' ? 'se deja' : `${CATEGORIAS[c.tipo]}${c.via ? `/${BANDEJAS[c.via]}` : ''}`;
    const k = `${donde} · ${motivo}`;
    if (!decisiones.has(k)) decisiones.set(k, { n: 0, bytes: 0, ejemplos: [] });
    const d = decisiones.get(k);
    d.n++; d.bytes += a.bytes || 0;
    if (d.ejemplos.length < 12) {
      const que = c ? ` → ${c.conclusion} (${c.candidatos.slice(0, 2).map((x) => `${x.tipo} ${Math.round(x.prob * 100)} %`).join(', ')})` : '';
      d.ejemplos.push(`${a.rel || '(raíz)'}${a.ficheros ? ` [${a.ficheros.length} fichero(s)]` : ''}${que}`);
    }
  }
  return { ev, extensiones, decisiones, totales };
}

function agregarVolumen(mapa, base, num, bytes, rel) {
  const k = base.toLowerCase();
  if (!mapa.has(k)) mapa.set(k, { partes: new Map(), bytes: 0, rel });
  const v = mapa.get(k);
  v.partes.set(num, bytes);
  v.bytes += bytes;
}

// ═══ INFORME ════════════════════════════════════════════════════════════════════════════════════════════════
const GB = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(0)} MB` : `${Math.round(b / 1024)} KB`);

export function informeCenso({ ev, extensiones, decisiones, totales }, { raiz, duracion } = {}) {
  const L = [];
  L.push(`CENSO SCOUT · ${raiz} · ${new Date().toLocaleString('es-ES')}${duracion ? ` · ${duracion}` : ''}`);
  L.push(`${totales.carpetas} carpetas · ${totales.ficheros} ficheros · ${GB(totales.bytes)} · ${totales.leidos} cabeceras leídas`, '');

  L.push('══ 1. QUÉ HARÍA SCOUT (por unidad) ' + '═'.repeat(50));
  const orden = [...decisiones.entries()].sort((a, b) => b[1].bytes - a[1].bytes);
  for (const [k, d] of orden) L.push(`   ${String(d.n).padStart(6)}  ${GB(d.bytes).padStart(9)}   ${k}`);
  L.push('');

  L.push('══ 2. EVENTUALIDADES ' + '═'.repeat(64));
  const grupos = new Map();
  for (const [id, def] of Object.entries(EVENTUALIDADES)) {
    if (!ev.has(id)) continue;
    if (!grupos.has(def.grupo)) grupos.set(def.grupo, []);
    grupos.get(def.grupo).push(id);
  }
  for (const [grupo, ids] of grupos) {
    L.push('', `── ${grupo} ` + '─'.repeat(70 - grupo.length));
    for (const id of ids) {
      const e = ev.get(id);
      const def = EVENTUALIDADES[id];
      L.push(`   [${id}] ${e.n} · ${GB(e.bytes)} — ${def.desc}`);
      L.push(`      Hoy: ${def.trato}`);
    }
  }
  L.push('');

  L.push('══ 3. EXTENSIONES (por volumen) ' + '═'.repeat(53));
  const exts = [...extensiones.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 60);
  for (let i = 0; i < exts.length; i += 3) {
    L.push('   ' + exts.slice(i, i + 3).map(([x, v]) => `${x.padEnd(8)} ${String(v.n).padStart(7)} ${GB(v.bytes).padStart(9)}`).join('    '));
  }
  L.push('');

  L.push('══ 4. EJEMPLOS ' + '═'.repeat(70));
  for (const [k, d] of orden) {
    L.push('', `── SCOUT: ${k} (${d.n})`);
    for (const x of d.ejemplos) L.push(`   ${x}`);
  }
  for (const [id, e] of ev) {
    L.push('', `── [${id}] (${e.n})`);
    for (const x of e.ejemplos) L.push(`   ${x}`);
  }
  return L.join('\n') + '\n';
}
