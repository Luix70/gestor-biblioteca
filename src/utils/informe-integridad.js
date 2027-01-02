/**
 * INFORME DE INTEGRIDAD — el informe descargable del panel, en DOS formatos que salen del MISMO sitio.
 *
 * El panel enseña una tabla con los recuentos y una muestra de 12 elementos por fila. Eso vale para echar un
 * vistazo, pero no para TRABAJAR: si hay 174 casos, ni los ves todos ni te los puedes llevar.
 *
 *  · `informeHtml` — para TRABAJAR el informe: ramas desplegables (las 160 ramas muertas no te tapan el resto)
 *    y cada documento ENLAZA a su ficha, que es lo que el texto plano no puede hacer.
 *  · `informeTexto` — para ARCHIVARLO: se lee en cualquier parte, se busca con grep y se compara con el del mes
 *    que viene para ver si algo empeora. Un diff de HTML no lo lee nadie.
 *
 * Los dos comen de la MISMA tabla `CATEGORIAS`: qué es cada cosa y qué hacer con ella se escribe UNA vez. Todo
 * el trabajo de estos días ha salido de listas paralelas que se desincronizan; esto no va a ser otra.
 *
 * La decisión de diseño: NO es un volcado del JSON. Un informe que solo dice «rutaBaseDesajustada: 6» obliga a
 * leerse el código para saber si eso es grave. Quien lo abra debe poder actuar sin preguntarle a nadie.
 */

const RAYA = '─'.repeat(78);
const DOBLE = '═'.repeat(78);
const num = (n) => new Intl.NumberFormat('es-ES').format(n || 0);
/** Escape HTML. Los títulos y las rutas vienen de la BD y del disco: pueden traer <, >, & y comillas. */
const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * TODA ruta de carpeta del informe se enlaza a su explorador. Petición del usuario, y es de sentido común: una
 * ruta que no se puede abrir no sirve de nada — quiere entrar en las 160 «ramas vacías» y comprobar con sus
 * ojos que están vacías ANTES de reparar.
 * Apunta al PANEL (`?carpeta=…`), no a /recursos: express.static no lista directorios, y activar el listado
 * ahí dejaría la biblioteca entera navegable por cualquiera (es público). El panel lo lista bajo sesión.
 */
const carpetaHtml = (ruta, base, texto = ruta) => {
    if (!ruta) return '';
    const t = `<span class="mono">${escH(texto)}</span>`;
    if (!base) return t;
    return `<a href="${escH(`${base}/?carpeta=${encodeURIComponent(ruta)}`)}" target="_blank" rel="noopener" title="Abrir esta carpeta en el panel">${t}</a>`;
};

/**
 * Catálogo de categorías: etiqueta, si la arregla el botón «Reparar» o pide mano, qué significa y qué hacer.
 * El orden es el de la tabla del panel (primero lo que puede implicar pérdida, luego la limpieza rutinaria).
 * `muestra` dice de qué lista de `detalles` sale cada una (las dos filas de hash comparten lista).
 */
const CATEGORIAS = [
    {
        clave: 'docsSinCarpeta', lista: 'docsSinCarpeta', auto: false,
        etiqueta: 'Docs sin carpeta',
        que: 'El documento está en la base de datos, pero la carpeta a la que apunta su `ruta_base` NO existe en el disco.',
        hacer: 'Mirar en la Papelera (la carpeta suele estar ahí, reciclada por una reparación anterior) y restaurarla. Si no aparece, el fichero se perdió: borra el registro o vuelve a ingerir el original.',
    },
    {
        clave: 'docsSinFicheroOriginal', lista: 'docsSinFicheroOriginal', auto: false,
        etiqueta: 'Docs sin fichero original',
        que: 'La carpeta existe, pero dentro NO está el fichero que el documento dice tener (`nombre_archivo`). Suele quedar la portada y los sidecars, que engañan: parece que hay algo.',
        hacer: 'Buscar el fichero en la Papelera y restaurarlo. Si no está, es un candidato a Cuarentena/ilegibles: consigue una copia sana y usa el flujo de saneamiento.',
    },
    {
        clave: 'docsConAudiosRotos', lista: 'docsConAudiosRotos', auto: false,
        etiqueta: 'Audiolibros con pistas que faltan',
        que: 'Un audiolibro cuyo `audios[]` apunta a mp3 que no están en el disco. Era un PUNTO CIEGO histórico: la comprobación de arriba EXCLUYE a los audiolibros (su original no es un pdf/epub), así que un audiolibro sin sus pistas era invisible — el documento se lista en el catálogo y solo al pulsar «reproducir» descubres que no hay nada.',
        hacer: 'Restaurar las pistas desde la Papelera, o volver a ingerir la colección de origen.',
    },
    {
        clave: 'imagenesFueraDeCarpeta', lista: 'imagenesFueraDeCarpeta', auto: true,
        etiqueta: 'Imágenes fuera de su carpeta',
        que: 'La portada o las imágenes del carrusel apuntan a una carpeta que ya no es la del documento, y allí no están (un movimiento cambió la carpeta y no ellas). La miniatura del catálogo puede verse bien y la ficha enseñar las imágenes rotas.',
        hacer: '«Diagnosticar y reparar» las apunta a la carpeta actual cuando el fichero de ese nombre está en ella. Las que no aparecen se dejan como están (nunca se borra una referencia): mira la Papelera o usa «Re-extraer imágenes».',
    },
    {
        clave: 'nombreUnicodeDistinto', lista: 'nombreUnicodeDistinto', auto: true,
        etiqueta: 'Nombre de fichero con otra forma Unicode',
        que: 'El fichero SÍ está, pero su nombre en la base está escrito con otra forma Unicode que en el disco («й» compuesta en un carácter frente a «и» + acento en dos; pasa con ficheros que llegaron por un Mac o por Synology). Se ven iguales, pero no lo son al compararlos: el visor y la descarga no lo encuentran, y antes la extracción de imágenes podía coger OTRO fichero de la carpeta.',
        hacer: '«Diagnosticar y reparar» guarda en la base el nombre real del disco (y lo corrige en el selector de textos).',
    },
    {
        clave: 'hashDesactualizado', lista: 'hashDesactualizado', auto: true,
        etiqueta: 'Hash desactualizado',
        que: 'El fichero original se MODIFICÓ después de calcular su hash (se le quitó una página, se anotó…): su tamaño o su fecha de modificación ya no son los que se anotaron con el hash. En los documentos anteriores a la huella, el fichero está fechado bastante después de su ingesta. Mover o restaurar carpetas también cambia la fecha: por eso es SOSPECHOSO hasta recalcularlo.',
        hacer: '«Diagnosticar y reparar» lo recalcula: si sale igual, solo se anota la huella; si cambió, se guarda el nuevo y el anterior pasa al historial (así el original, si vuelve a entrar por el Inbox, se reconoce). También a mano: «#️⃣ Regenerar hash» en la ficha o sobre una selección, o `node scripts/verificar-hashes.js --ejecutar`.',
    },
    {
        clave: 'docsSinPortada', lista: 'docsSinPortada', auto: false,
        etiqueta: 'Documentos sin portada',
        que: 'Documentos que no tienen imagen de portada. NO es una pérdida —el fichero está y se lee—, es cosmético: la ficha sale en blanco en el catálogo.',
        hacer: 'Primero `node scripts/reparar-portadas.js --sin-portada` (ensayo: fija a cuáles alcanza) y después lo mismo con `--ejecutar`, que la saca del propio fichero (1.ª página del PDF/DjVu/cómic, cubierta del EPUB, carátula ID3 del audiolibro o una imagen suelta de su carpeta). Lo que quede es que esa imagen NO existe en ninguna parte (típico: .chm, y audiolibros cuyos mp3 no traen carátula) → ponla a mano desde la ficha. En el panel, «↗ ver en Catálogo» los abre todos juntos.',
    },
    {
        clave: 'rutaBaseCompartida', lista: 'rutaBaseCompartida', auto: false,
        etiqueta: 'Varios docs en la misma carpeta',
        que: 'Dos o más documentos comparten `ruta_base`, rompiendo la regla 1 documento ↔ 1 carpeta. Se pisan los sidecars (registro.json, portadas) entre ellos.',
        hacer: 'Abrir la ficha de uno y usar «Reprocesar» para que se re-aloje en su propia carpeta. No se automatiza: separar dos ficheros distintos sin riesgo no es trivial. (Los árboles transmedia con `ruta_fija` NO cuentan: ahí comparten carpeta a propósito.)',
    },
    {
        clave: 'ramasMuertas', lista: 'ramasMuertas', auto: true,
        etiqueta: 'Ramas vacías / muertas',
        que: 'Carpetas del árbol CDU LITERALMENTE vacías: ni un fichero, a ninguna profundidad, y sin hojas vivas por debajo. Restos normales de mover/borrar documentos.',
        hacer: 'Las borra el botón «Diagnosticar y reparar». Si alguna tuviera un solo fichero dentro, NO se toca: se conserva y se señala para que la mires tú.',
    },
    {
        clave: 'registroSinDocumento', lista: 'registroSinDocumento', auto: false,
        etiqueta: 'Registro sin documento',
        que: 'La carpeta tiene su registro.json pero ni fichero ni imágenes: el manifiesto sobrevivió y el contenido no.',
        hacer: 'El registro.json dice qué había (título, ISBN): úsalo para buscar el fichero en la Papelera o para reingerirlo.',
    },
    {
        clave: 'carpetasHuerfanas', lista: 'carpetasHuerfanas', auto: false,
        etiqueta: 'Carpetas huérfanas',
        que: 'Carpetas con registro.json cuyo documento ya NO está en Mongo (borrado sin limpiar el disco). Ahí dentro puede estar el fichero de alguien, y el registro.json dice qué era.',
        hacer: 'Míralas TÚ. La reparación NO las toca si tienen ficheros (solo se lleva las vacías): decide si reingerir el fichero o retirar la carpeta a mano.',
    },
    {
        clave: 'rutaBaseDesajustada', lista: 'rutaBaseDesajustada', auto: true,
        etiqueta: 'ruta_base desajustada',
        que: 'El documento en Mongo apunta a una carpeta y el fichero está en otra (típico tras renombrar o reclasificar).',
        hacer: 'El botón «Reparar» cuadra la BD con donde de verdad está el fichero. La carpeta sobrante solo se retira si está VACÍA; si tiene ficheros se conserva y se señala, para que decidas tú.',
    },
    {
        clave: 'hashDuplicadosGrupos', lista: 'hashDuplicados', auto: true,
        etiqueta: 'Duplicados por hash (grupos)',
        que: 'Grupos de documentos cuyo fichero es BYTE A BYTE idéntico. Es el ÚNICO caso en que la política permite borrar: una copia exacta no aporta nada.',
        hacer: 'El botón «Reparar» conserva el mejor de cada grupo cuyo fichero ESTÁ en el disco con esa huella (se recalcula), y retira solo las copias que también son idénticas en el disco y no tienen versiones, material ni audio propios; si ninguna copia está, el grupo no se toca. Los tomos de obra y los árboles `ruta_fija` se respetan.',
    },
    {
        clave: 'cuarentenaDuplicados', lista: 'cuarentenaDuplicados', auto: true,
        etiqueta: 'Cuarentena/duplicados',
        que: 'Depósitos a la espera: llegó un fichero con el mismo identificador que uno ya catalogado, pero con contenido DISTINTO. No se decide solo — se guarda.',
        hacer: 'Resolver a mano desde la Cuarentena. El botón «Reparar» solo retira (a la Papelera) los depósitos idénticos byte a byte a lo catalogado; los de contenido distinto no se deciden solos.',
    },
];

/** Una línea «etiqueta ......... valor» alineada a 78 columnas. */
function linea(etiqueta, valor, sello = '') {
    const der = `${valor}${sello ? '  ' + sello : ''}`;
    const puntos = Math.max(3, 60 - etiqueta.length - String(valor).length);
    return `  ${etiqueta} ${'.'.repeat(puntos)} ${der}`;
}

/**
 * Renderiza un elemento de un listado. Los hay de tres formas: ruta suelta, ficha de doc, o grupo.
 * Aquí NO se parten las líneas largas (rutas, nombres de fichero, títulos) aunque se salgan de las 78
 * columnas: una ruta cortada en dos no se puede copiar ni buscar, que es justo para lo que sirve el informe.
 * Solo se envuelve la prosa (el «qué es / qué hacer»), que sí se lee de corrido.
 */
function elemento(x, i) {
    const n = String(i + 1).padStart(4, ' ');
    // 1) Ruta suelta (ramas muertas, depósitos de cuarentena).
    if (typeof x === 'string') return `${n}. ${x}`;
    // 2) CARPETA con su contenido (huérfanas, registro sin doc): las tienes que mirar TÚ, así que se enseña
    //    qué hay dentro. Sin esto habría que entrar al NAS a mirarlas una a una.
    if (x.ruta && Array.isArray(x.contenido) && !x.id) {
        const l = [`${n}. ${x.ruta}`];
        if (!x.contenido.length) l.push('        (vacía)');
        else for (const c of x.contenido) l.push(`        · ${c}`);
        return l.join('\n');
    }
    // 2) Grupo (varios docs en la misma carpeta / duplicados por hash).
    if (Array.isArray(x.docs)) {
        const cab = x.ruta ? `${n}. carpeta: ${x.ruta}` : `${n}. hash: ${x.hash || '(?)'}`;
        return [cab, ...x.docs.map((d) => '        · ' + resumenDoc(d))].join('\n');
    }
    // 3) Ficha de documento.
    const l = [`${n}. ${x.titulo || '(sin título)'}`];
    const campo = (k, v) => { if (v) l.push(`      ${k.padEnd(9)}${v}`); };
    campo('id', x.id);
    campo('archivo', x.archivo);
    campo('ruta', x.ruta);
    campo('isbn', x.isbn);
    campo('issn', x.issn);
    campo('cdu', x.cdu);
    campo('formatos', (x.formatos || []).join(', '));
    campo('faltan', x.faltan);
    if (x.enDisco) { campo('en disco', x.enDisco); campo('en BD', x.enBD); }
    // Las pistas que faltan, una por línea: sin esto, «faltan 3/12» no sirve para ir a buscarlas.
    if (Array.isArray(x.pistas) && x.pistas.length) {
        l.push('      pistas que faltan:');
        for (const p of x.pistas) l.push(`        · ${p}`);
    }
    // Y lo que SÍ hay en la carpeta: si están la portada y los sidecars pero no el pdf, el fichero se perdió;
    // si no hay nada, la carpeta es un cascarón. Eso decide qué hacer, y aquí se ve sin ir al NAS.
    if (Array.isArray(x.contenido)) {
        if (!x.contenido.length) l.push('      hay dentro: nada, la carpeta está vacía');
        else {
            l.push('      hay dentro:');
            for (const c of x.contenido) l.push(`        · ${c}`);
        }
    }
    return l.join('\n');
}

const resumenDoc = (d) =>
    `${d.titulo || '(sin título)'}  [${d.id}]${d.archivo ? `  ${d.archivo}` : ''}${d.isbn ? `  ISBN ${d.isbn}` : ''}`;

/**
 * Rinde el informe a texto plano.
 * @param {object} informe - lo devuelto por `verificarIntegridad` (CON `detalles`).
 * @param {object} [opts]
 * @param {boolean} [opts.detalle=true] - `false` = solo cabecera + resumen (+ reparado): es lo que se escupe
 *        por consola en el CLI, donde volcar 120.000 líneas al log de una tarea programada no ayuda a nadie.
 *        El panel y el .txt lo piden entero. Un solo renderizador para los dos → no pueden desincronizarse.
 * @returns {string}
 */
export function informeTexto(informe, { detalle = true } = {}) {
    if (!informe) return 'No hay ningún diagnóstico ejecutado todavía.\n';
    const D = informe.diagnostico || {}, T = informe.detalles || {}, R = informe.reparado;
    const fecha = new Date(informe.ts).toLocaleString('es-ES');
    const out = [];

    out.push(DOBLE);
    out.push('  INFORME DE INTEGRIDAD · Gestor Biblioteca');
    out.push(DOBLE);
    out.push(`  Generado    : ${fecha}`);
    out.push(`  Documentos  : ${num(informe.totalDocs)} en el catálogo`);
    out.push(`  Modo        : ${informe.reparar ? 'diagnóstico + REPARACIÓN (lo retirado está en la Papelera)' : 'solo diagnóstico (no se ha tocado nada)'}`);
    out.push('');

    // ── Resumen ──
    out.push(RAYA);
    out.push('  RESUMEN');
    out.push(RAYA);
    let problemas = 0;
    for (const c of CATEGORIAS) {
        const v = D[c.clave] ?? 0;
        problemas += v;
        out.push(linea(c.etiqueta, num(v), v > 0 ? (c.auto ? '[auto]' : '[manual]') : ''));
        // «Sobrantes» no es una categoría propia: es un recuento derivado de los grupos de hash (cuántas copias
        // se reciclarían). Va colgando de SU fila, que suelta al final no se entiende de qué habla.
        if (c.clave === 'hashDuplicadosGrupos' && D.hashDuplicadosDocs)
            out.push(linea('  └ copias sobrantes que se reciclarían', num(D.hashDuplicadosDocs)));
    }
    out.push('');
    out.push(envolver('[auto]  ', 'lo arregla el botón «Diagnosticar y reparar». Todo lo retirado va a la Papelera; nunca se borra.'));
    out.push(envolver('[manual]', 'requiere decidir: abre la ficha del documento y usa Reprocesar / Eliminar.'));
    out.push('');
    if (!problemas) {
        out.push('  ✔ Sin incidencias. El catálogo y el disco están cuadrados.');
        out.push('');
    }

    // ── Reparaciones hechas ──
    if (R) {
        out.push(RAYA);
        out.push('  REPARADO EN ESTA PASADA');
        out.push(RAYA);
        for (const k of Object.keys(ET_REPARADO)) out.push(linea(ET_REPARADO[k], num(R[k] ?? 0)));
        out.push('');
        // Las conservadas se LISTAN: son las que hay que mirar a mano, y sin la lista el recuento no sirve.
        const cons = T.carpetasConservadas || [];
        if (cons.length) {
            out.push(envolver('Ojo:', `${num(cons.length)} carpeta(s) NO se han tocado porque tienen ficheros dentro. La reparación las ha dejado a propósito: míralas y decide. Siguen saliendo arriba, en su categoría.`));
            out.push('');
            cons.forEach((c, i) => out.push(`${String(i + 1).padStart(4, ' ')}. ${c.carpeta}   (${c.motivo})`));
            out.push('');
        }
    }

    // ── Detalle por categoría ──
    let n = 0;
    if (!detalle) {
        if (problemas) out.push(envolver('', 'Para el detalle de cada caso (qué documento, qué ruta, qué pista falta): descarga el informe desde el panel, o vuelve a lanzar esto con «--informe <ruta.txt>».'));
        out.push('');
        return out.join('\n') + '\n';
    }
    for (const c of CATEGORIAS) {
        const v = D[c.clave] ?? 0;
        if (!v) continue;
        const lista = T[c.lista] || [];
        out.push('');
        out.push(RAYA);
        out.push(`  ${++n}) ${c.etiqueta.toUpperCase()} — ${num(v)} ${v === 1 ? 'caso' : 'casos'}   ${c.auto ? '[auto]' : '[manual]'}`);
        out.push(RAYA);
        out.push(envolver('Qué es   :', c.que));
        out.push(envolver('Qué hacer:', c.hacer));
        out.push('');
        lista.forEach((x, i) => out.push(elemento(x, i)));
        // Si la lista no cuadra con el recuento, se dice. Un informe que disimula un descuadre es justo lo que
        // nos ha costado el día de hoy.
        if (lista.length !== v) out.push(`      (listados ${lista.length} de ${num(v)})`);
    }

    out.push('');
    out.push(DOBLE);
    out.push('  Fin del informe · Gestor de Biblioteca · Integridad');
    out.push(DOBLE);
    return out.join('\n') + '\n';
}

// ════════════════════════════════ INFORME EN HTML ════════════════════════════════
// Autocontenido (estilos embebidos, sin red: se abre desde el disco años después y se ve igual) y sin JS: las
// ramas desplegables son <details>/<summary> del propio navegador.

export const CSS_INFORME = `
:root{--bg:#fff;--fg:#1c2027;--mut:#5d6672;--line:#e2e6ec;--card:#f7f9fc;--card2:#eef2f7;--warn:#b3541e;--ok:#1f7a4c;--link:#1a5fb4}
@media (prefers-color-scheme:dark){:root{--bg:#161b22;--fg:#e6e9ef;--mut:#98a2b3;--line:#2b3240;--card:#1c222c;--card2:#232b37;--warn:#e8a33d;--ok:#4ec98a;--link:#7cb0f0}}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1080px;padding:28px 18px 60px;background:var(--bg);color:var(--fg);
     font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1{font-size:21px;margin:0 0 4px}
.sub{color:var(--mut);font-size:13px;margin-bottom:22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:18px}
table{width:100%;border-collapse:collapse;font-size:14px}
td{padding:7px 4px;border-bottom:1px solid var(--line)}
tr:last-child td{border-bottom:none}
td.n{text-align:right;font-variant-numeric:tabular-nums;font-weight:600;width:80px}
td.s{text-align:center;width:78px}
a{color:var(--link)}
.tag{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid currentColor;white-space:nowrap}
.tag.auto{color:var(--ok)}.tag.man{color:var(--warn)}
.hay{color:var(--warn)}
details{border:1px solid var(--line);border-radius:10px;margin-bottom:12px;background:var(--card);overflow:hidden}
summary{cursor:pointer;padding:12px 16px;font-weight:600;list-style:none;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
summary::-webkit-details-marker{display:none}
summary::before{content:"▸";color:var(--mut);font-weight:400}
details[open]>summary::before{content:"▾"}
details[open]>summary{border-bottom:1px solid var(--line)}
.body{padding:14px 16px}
.expl{background:var(--card2);border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:13.5px}
.expl b{color:var(--mut);font-weight:600}
ol.items{margin:0;padding-left:26px}
ol.items>li{margin-bottom:12px}
.campos{color:var(--mut);font-size:12.5px;margin-top:2px}
.campos div{white-space:nowrap;overflow-x:auto}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px}
.k{display:inline-block;min-width:74px;opacity:.75}
ul.grp{margin:6px 0 0;padding-left:18px;font-size:13.5px}
.pistas{margin:4px 0 0;padding-left:18px}
.pistas li{color:var(--warn)}
.foot{color:var(--mut);font-size:12px;text-align:center;margin-top:30px}
.ok{color:var(--ok);font-weight:600}
`;

/** Un documento: enlace a su ficha (si sabemos la URL del panel) + los campos que lo identifican. */
function docHtml(x, base) {
    const t = escH(x.titulo || '(sin título)');
    const cab = base && x.id ? `<a href="${escH(base)}/?doc=${escH(x.id)}" target="_blank" rel="noopener">${t}</a>` : `<b>${t}</b>`;
    const campo = (k, v) => (v ? `<div><span class="k">${k}</span><span class="mono">${escH(v)}</span></div>` : '');
    // Las rutas de CARPETA se enlazan a su explorador: toda ruta del informe tiene que poder abrirse.
    const campoRuta = (k, v) => (v ? `<div><span class="k">${k}</span>${carpetaHtml(v, base)}</div>` : '');
    // El ARCHIVO del propio doc, enlazado al fichero real (/recursos/<ruta>/<archivo>): abrir el pdf/epub sin
    // salir del informe. Si su carpeta falta, cae a texto plano (no hay a dónde apuntar).
    const campoArchivo = (v) => {
        if (!v) return '';
        const url = base && x.ruta ? encodeURI(`${base}${x.ruta}/${v}`) : null;
        return `<div><span class="k">archivo</span>${url ? `<a class="mono" href="${escH(url)}" target="_blank" rel="noopener">${escH(v)}</a>` : `<span class="mono">${escH(v)}</span>`}</div>`;
    };
    const pistas = Array.isArray(x.pistas) && x.pistas.length
        ? `<ul class="pistas mono">${x.pistas.map((p) => `<li>${escH(p)}</li>`).join('')}</ul>` : '';
    // LO QUE SÍ HAY en la carpeta, con cada fichero ENLAZADO. Se enlazan los FICHEROS, no la carpeta: el árbol
    // CDU se sirve estático en /recursos, pero express.static NO lista directorios (eso es serve-index, que no
    // está montado) — y encima /recursos es PÚBLICO, así que activar el listado expondría la biblioteca entera
    // a cualquiera. Un fichero sí se abre en el navegador (pdf/imágenes salen inline).
    let contenido = '';
    if (Array.isArray(x.contenido)) {
        contenido = x.contenido.length
            ? `<div><span class="k">hay dentro</span></div><ul class="grp">${x.contenido.map((c) => {
                const url = base && x.ruta ? encodeURI(`${base}${x.ruta}/${c}`) : null;
                return `<li class="mono">${url ? `<a href="${escH(url)}" target="_blank" rel="noopener">${escH(c)}</a>` : escH(c)}</li>`;
            }).join('')}</ul>`
            : `<div><span class="k">hay dentro</span><span class="mono">nada: la carpeta está vacía</span></div>`;
    }
    return cab + `<div class="campos">`
        + campo('id', x.id) + campoArchivo(x.archivo) + campoRuta('ruta', x.ruta)
        + campo('isbn', x.isbn) + campo('issn', x.issn) + campo('cdu', x.cdu)
        + campo('formatos', (x.formatos || []).join(', ')) + campo('faltan', x.faltan)
        + (x.enDisco ? campoRuta('en disco', x.enDisco) + campoRuta('en BD', x.enBD) : '')
        + pistas + contenido + `</div>`;
}

/** Un elemento del listado, en cualquiera de sus tres formas (ruta suelta · grupo · ficha de documento). */
function elementoHtml(x, base) {
    // Ruta suelta (ramas muertas, depósitos): ENLAZADA — es justo la que hay que poder abrir para verificar.
    if (typeof x === 'string') return `<li>${x.startsWith('/recursos/') ? carpetaHtml(x, base) : `<span class="mono">${escH(x)}</span>`}</li>`;
    // CARPETA con su contenido: la carpeta abre el explorador; cada fichero abre el fichero (/recursos sí
    // sirve ficheros — lo que no hace es listar directorios).
    if (x.ruta && Array.isArray(x.contenido) && !x.id) {
        const items = x.contenido.length
            ? x.contenido.map((c) => {
                const url = base ? encodeURI(`${base}${x.ruta}/${c}`) : null;
                return `<li class="mono">${url ? `<a href="${escH(url)}" target="_blank" rel="noopener">${escH(c)}</a>` : escH(c)}</li>`;
            }).join('')
            : '<li class="mono" style="opacity:.6">(vacía)</li>';
        return `<li>${carpetaHtml(x.ruta, base)}<ul class="grp">${items}</ul></li>`;
    }
    if (Array.isArray(x.docs)) {
        const cab = x.ruta ? carpetaHtml(x.ruta, base) : `<span class="mono">hash ${escH(x.hash || '?')}</span>`;
        return `<li>${cab}<ul class="grp">${x.docs.map((d) => `<li>${docHtml(d, base)}</li>`).join('')}</ul></li>`;
    }
    return `<li>${docHtml(x, base)}</li>`;
}

/**
 * Rinde el informe a una página HTML autocontenida.
 * @param {object} informe - lo devuelto por `verificarIntegridad` (CON `detalles`).
 * @param {object} [opts]
 * @param {string} [opts.base] - URL del panel (p.ej. «http://nas:3000») para enlazar cada documento a su ficha.
 *        Tiene que ser ABSOLUTA: el fichero se descarga y se abre desde el disco, donde un enlace relativo
 *        apuntaría a file:/// y no llevaría a ninguna parte.
 * @returns {string}
 */
export function informeHtml(informe, { base = '' } = {}) {
    if (!informe) return '<!doctype html><meta charset="utf-8"><p>No hay ningún diagnóstico ejecutado todavía.';
    const D = informe.diagnostico || {}, T = informe.detalles || {}, R = informe.reparado;
    const fecha = new Date(informe.ts).toLocaleString('es-ES');
    const h = [];

    h.push('<!doctype html><html lang="es"><head><meta charset="utf-8">');
    h.push('<meta name="viewport" content="width=device-width,initial-scale=1">');
    h.push(`<title>Integridad · ${escH(fecha)}</title><style>${CSS_INFORME}</style></head><body>`);
    h.push(`<h1>🩺 Informe de integridad</h1>`);
    h.push(`<div class="sub">${escH(fecha)} · ${num(informe.totalDocs)} documentos en el catálogo · `
        + `${informe.reparar ? 'diagnóstico + <b>REPARACIÓN</b> (lo retirado está en la Papelera)' : 'solo diagnóstico (no se ha tocado nada)'}</div>`);

    // ── Resumen: cada fila con casos salta a su sección ──
    let problemas = 0;
    const filas = [];
    for (const c of CATEGORIAS) {
        const v = D[c.clave] ?? 0;
        problemas += v;
        const et = v > 0 ? `<a href="#c-${c.clave}">${escH(c.etiqueta)}</a>` : escH(c.etiqueta);
        const sello = v > 0 ? `<span class="tag ${c.auto ? 'auto' : 'man'}">${c.auto ? 'auto' : 'manual'}</span>` : '';
        filas.push(`<tr><td>${et}</td><td class="s">${sello}</td><td class="n ${v > 0 ? 'hay' : ''}">${num(v)}</td></tr>`);
        if (c.clave === 'hashDuplicadosGrupos' && D.hashDuplicadosDocs)
            filas.push(`<tr><td style="padding-left:18px;color:var(--mut)">└ copias sobrantes que se reciclarían</td><td></td><td class="n">${num(D.hashDuplicadosDocs)}</td></tr>`);
    }
    h.push(`<div class="card"><table>${filas.join('')}</table>`);
    h.push('<div class="sub" style="margin:12px 0 0;font-size:12px">'
        + '<span class="tag auto">auto</span> lo arregla el botón «Diagnosticar y reparar»; todo lo retirado va a la Papelera, nunca se borra. '
        + '<span class="tag man">manual</span> requiere decidir: abre la ficha del documento y usa Reprocesar / Eliminar.</div>');
    if (!problemas) h.push('<p class="ok">✔ Sin incidencias. El catálogo y el disco están cuadrados.</p>');
    h.push('</div>');

    // ── Reparaciones hechas ──
    if (R) {
        h.push('<div class="card"><b>🛠 Reparado en esta pasada</b><table style="margin-top:8px">');
        for (const k of Object.keys(ET_REPARADO)) h.push(`<tr><td>${escH(ET_REPARADO[k])}</td><td class="n ${k === 'carpetasConservadas' && R[k] ? 'hay' : ''}">${num(R[k] ?? 0)}</td></tr>`);
        h.push('</table>');
        // Las conservadas se LISTAN: son justo las que hay que mirar a mano.
        const cons = T.carpetasConservadas || [];
        if (cons.length) {
            h.push(`<div class="expl" style="margin-top:12px"><b>Ojo:</b> ${num(cons.length)} carpeta(s) NO se han tocado porque tienen ficheros dentro. La reparación las ha dejado a propósito: míralas y decide.</div>`);
            h.push(`<ol class="items">${cons.map((c) => `<li>${carpetaHtml(c.carpeta, base)} <span class="tag man">${escH(c.motivo)}</span></li>`).join('')}</ol>`);
        }
        h.push('</div>');
    }

    // ── Detalle por categoría, cada una en su rama desplegable ──
    let n = 0;
    for (const c of CATEGORIAS) {
        const v = D[c.clave] ?? 0;
        if (!v) continue;
        const lista = T[c.lista] || [];
        // Las listas cortas se abren solas; las largas (160 ramas muertas) van plegadas para que la página no
        // sea un muro y se pueda ojear el conjunto de un vistazo.
        const abierta = lista.length <= LIMITE_ABIERTA ? ' open' : '';
        h.push(`<details id="c-${c.clave}"${abierta}><summary>${++n}) ${escH(c.etiqueta)} — ${num(v)} ${v === 1 ? 'caso' : 'casos'}`
            + ` <span class="tag ${c.auto ? 'auto' : 'man'}">${c.auto ? 'auto' : 'manual'}</span></summary><div class="body">`);
        h.push(`<div class="expl"><b>Qué es:</b> ${escH(c.que)}<br><b>Qué hacer:</b> ${escH(c.hacer)}</div>`);
        h.push(`<ol class="items">${lista.map((x) => elementoHtml(x, base)).join('')}</ol>`);
        if (lista.length !== v) h.push(`<div class="sub">(listados ${lista.length} de ${num(v)})</div>`);
        h.push('</div></details>');
    }

    h.push('<div class="foot">Gestor de Biblioteca · Integridad</div></body></html>');
    return h.join('\n');
}

/** A partir de cuántos elementos una rama nace PLEGADA (por debajo se abre sola). */
const LIMITE_ABIERTA = 30;

/** Qué hizo la reparación. Compartido por los dos renderizadores (una sola vez, como todo lo de aquí). */
const ET_REPARADO = {
    ramasPodadas: 'Ramas vacías borradas',
    rutasReparadas: 'ruta_base reparadas',
    carpetasHuerfanasRecicladas: 'Carpetas huérfanas retiradas (vacías)',
    hashDuplicadosEliminados: 'Copias exactas eliminadas (a la Papelera)',
    hashesRegenerados: 'Hashes regenerados (el fichero había cambiado)',
    nombresUnicodeCorregidos: 'Nombres de fichero corregidos (forma Unicode del disco)',
    hashesConfirmados: 'Hashes confirmados (solo se anotó la huella)',
    cuarentenaResueltos: 'Depósitos de Cuarentena resueltos (idénticos a lo catalogado)',
    imagenesReubicadas: 'Imágenes devueltas a la carpeta de su documento',
    carpetasConservadas: 'Carpetas NO tocadas (tienen ficheros → míralas tú)',
    hashDuplicadosNoRetirados: 'Duplicados por hash NO retirados (material propio o fichero cambiado → míralos)',
    hashGruposSinCopiaVerificada: 'Grupos por hash sin ninguna copia verificada en disco (no se tocan)',
    cuarentenaParaRevisar: 'Depósitos de Cuarentena para revisar (contenido distinto u otro motivo)',
};

/**
 * Párrafo «Etiqueta: texto» partido a 78 columnas, con la continuación alineada BAJO EL TEXTO (no bajo la
 * etiqueta), que es como se lee de un golpe.
 * La etiqueta se pasa APARTE a propósito: al partir por palabras (`split(/\s+/)`) se colapsa cualquier
 * espacio, así que una etiqueta alineada a mano dentro del texto perdía su alineación por el camino.
 */
function envolver(etiqueta, texto, ancho = 78) {
    const izq = '  ' + etiqueta + ' ';
    const sangria = ' '.repeat(izq.length);
    const libre = ancho - izq.length;
    const lineas = [];
    let act = '';   // línea en curso, todavía SIN prefijo
    for (const p of texto.split(/\s+/).filter(Boolean)) {
        if (act && act.length + 1 + p.length > libre) { lineas.push(act); act = p; }
        else act = act ? `${act} ${p}` : p;
    }
    if (act) lineas.push(act);
    return lineas.map((l, i) => (i === 0 ? izq : sangria) + l).join('\n');
}
