// src/app.js — API REST de ingesta + vigilante del Inbox.
import './utils/consola-timestamp.js'; // marca de tiempo en todos los logs (debe ir lo primero)
import 'dotenv/config';
import './config.js';                  // ajustes por defecto (env > config); debe ir tras dotenv
import axios from 'axios';
// Timeout global para TODA llamada HTTP (APIs bibliográficas). Sin él, una petición que no
// responde bloquea el pipeline indefinidamente y el Inbox parece colgado (CPU al ralentí).
// Un timeout se clasifica como error de red → degradación elegante / Reintentos.
axios.defaults.timeout = Number(process.env.HTTP_TIMEOUT_MS || 20000);
import express from 'express';
import multer from 'multer';
import { empezarSubida, catalogando, unidadHecha, terminarSubida, pasaASegundoPlano, terminaSegundoPlano } from './utils/subidas-en-curso.js';
import { CAPACIDADES } from './utils/capacidades.js';
import { ttlMaximoCompartir } from './utils/enlaces-compartidos.js';
import fs from 'fs/promises';
import { readFileSync } from 'node:fs';
import fsSync from 'node:fs';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { ingestarRecurso } from './servicio-ingesta.js';
import { agrupar } from './utils/agrupador.js';
import { enviarACuarentena, enviarAReintentos, enviarAIlegibles, enviarADrm, categoriaCuarentena } from './gestor-fallos.js';
import { tomarTurno } from './utils/turno-pesado.js';
import { validarISBN, validarISSN } from './utils/identificadores.js';
import { cduBienFormada } from './clasificador-cdu.js';
import { esFalloDeConexionMongo } from './database.js';
import { reciclar } from './utils/papelera.js';
import { iniciarPreproceso } from './preproceso.js';
import { iniciarVigilante, mantenimientoManual, detenerMantenimientoManual, configurarConformador, estadoConformador, estadoVigilante } from './vigilante.js';
import { trabajosEnCurso } from './utils/actividad.js'; // trabajos del panel, para el semáforo de la copia
import { obtenerEstadisticas } from './estadisticas.js';
import { rutasPanel, rutasPublicas, usuarioPuedeNsfw, nsfwPorDefecto } from './api-panel.js';
import { prepararReemplazo } from './utils/saneamiento.js';
import { completarDoc, adjuntarMaterial, reemplazarAdjunto } from './utils/completar-doc.js';   // adjuntar audio/texto o material a un doc ya catalogado
import { reemplazarFicheroDoc } from './utils/reemplazar-fichero.js';   // «🔁 Sustituir fichero» conservando la ficha
import { conectarDB } from './database.js';
import { cargarAjustesIngesta } from './utils/ajustes-ingesta.js';
import { login, logout, validar, autenticar, tokenDe, listarUsuarios, loginBasic, verificarPasswordAdmin } from './auth.js';
import { cabecerasRecursos } from './utils/cabeceras-recursos.js';
import { crearPuertaRecursos, crearPuertaRecursosFirmado, ponerCookieRecursos, quitarCookieRecursos, recursosConSesion, olvidarPermisosRecursos, sesionDeRecursos } from './utils/sesion-recursos.js';
import { servirImagenRemota } from './utils/proxy-imagen.js';
import { registrar, ipDe } from './utils/registro-actividad.js';
import { ObjectId } from 'mongodb';

// stdout/stderr a un PIPE (contenedor Docker) es ASÍNCRONO: los logs muy tempranos del arranque pueden
// perderse (por eso no salían 📦/🚀 pero sí los posteriores, ya con el event loop drenando). Forzar
// escritura BLOQUEANTE garantiza que TODO log de arranque aparezca en `docker logs`.
try {
    process.stdout?._handle?.setBlocking?.(true);
    process.stderr?._handle?.setBlocking?.(true);
} catch { /* no-op si el handle no soporta setBlocking */ }

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(__dirname, '..');
const resolver = (p, def) => {
    const v = p || def;
    return path.isAbsolute(v) ? v : path.resolve(RAIZ, v);
};

const DIR_CDU = resolver(process.env.PATH_CDU, 'CDU');
const DIR_TMP = path.join(RAIZ, 'temp');
const DIR_PUBLIC = path.join(RAIZ, 'public');
const PUERTO = Number(process.env.PORT || 3000);
const PUERTO_PANEL = Number(process.env.PANEL_PORT || 4000);


await fs.mkdir(DIR_TMP, { recursive: true });

// Guardamos las subidas conservando el nombre original (la extensión guía la detección de tipo).
// Defensa: colapsamos una extensión duplicada redundante (".jpg.jpg" → ".jpg") que algunos clientes o
// reductores de imagen generan, y acotamos el nombre para no estresar el sistema de ficheros — sin
// mutilar por lo demás el nombre (que además de la extensión aporta señales de identificación).
const colapsarExtDup = (n) => String(n || '').replace(/(\.[a-z0-9]{2,5})\1$/i, '$1');
const nombreSubida = (original) => {
    const base = colapsarExtDup(String(original || 'archivo').replace(/^.*[\\/]/, '')); // sin ruta
    const ext = (base.match(/\.[a-z0-9]{2,6}$/i) || [''])[0];
    const cuerpo = base.slice(0, base.length - ext.length);
    // Basura numérica larga (nombres de cámara, marcas de tiempo) o nombre desmesurado → recorte breve; si no, se
    // respeta. Pero un nombre de solo cifras que ES un ISBN válido («9788437604947.pdf») se conserva: es el mejor
    // identificador que trae el fichero, y antes se cambiaba por «archivo.pdf» (informe de BiblioLud, 29-dic).
    const soloCifras = /^\d{9,}$/.test(cuerpo) && !validarISBN(cuerpo);
    const limpio = (soloCifras ? '' : cuerpo).slice(0, 80) || 'archivo';
    return `${limpio}${ext}`;
};
// Cada subida va a SU PROPIA subcarpeta temporal y el fichero conserva SU NOMBRE. Antes se le anteponía la hora en
// milisegundos («1791441939492-Schlayer, Felix - Matanzas….epub») para que no chocaran, y ese prefijo llegaba al
// catálogo: al nombre del fichero, a algún título y, peor, al ISBN — sus 10 primeras cifras («1791441939») pasaban el
// dígito de control de un ISBN-10 y dos libros subidos en el mismo segundo recibían el mismo «ISBN» (8-oct).
const upload = multer({
    // El navegador manda el nombre del fichero en UTF-8 y multer lo lee como Latin-1 si no se le dice: «Galdós»
    // llegaba como «GaldÃ³s» al nombre del fichero, al título deducido de él y a la carpeta (29-dic).
    defParamCharset: 'utf8',
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            if (!req._dirSubida) {
                req._dirSubida = path.join(DIR_TMP, `subida-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
                fsSync.mkdirSync(req._dirSubida, { recursive: true });
            }
            cb(null, req._dirSubida);
        },
        filename: (req, file, cb) => {
            // Dos ficheros con el mismo nombre en la MISMA subida: el segundo, «nombre (2).ext».
            const nombre = nombreSubida(file.originalname);
            req._nombresSubida = req._nombresSubida || new Set();
            let final = nombre;
            for (let i = 2; req._nombresSubida.has(final.toLowerCase()); i++) final = nombre.replace(/(\.[a-z0-9]{2,6})?$/i, ` (${i})$1`);
            req._nombresSubida.add(final.toLowerCase());
            cb(null, final);
        },
    }),
});

const app = express();
// Detrás del proxy inverso de DSM: confiar en X-Forwarded-For para que req.ip sea la IP REAL del cliente (y no
// la del proxy). Necesario para registrar la IP de accesos/búsquedas/descargas en el registro de actividad.
// Solo de los reenvíos de la red local (encargo 19 de BiblioLud, menor): con `true` cualquiera que llegara directo
// podía falsear X-Forwarded-For (la IP del registro) y X-Forwarded-Proto. TRUST_PROXY (config.js / .env) admite lo
// que admite Express: «loopback, linklocal, uniquelocal» (por defecto: el proxy de DSM y el PC de BiblioLud están en
// la red de casa), una lista de IP/redes, o «true» para fiarse de todos como antes.
// Mejor las IP concretas del proxy de DSM y del PC de BiblioLud que «uniquelocal» (que se fía de cualquier equipo de
// casa). «false»/«0» = no fiarse de ninguno; un número = saltos. Un valor que Express no entiende ya no tumba el
// arranque (encargo 26, menor): se avisa y se usa el de por defecto.
const CONFIANZA_PROXY_DEFECTO = 'loopback, linklocal, uniquelocal';
const confianzaProxy = String(process.env.TRUST_PROXY || CONFIANZA_PROXY_DEFECTO).trim();
function valorConfianzaProxy(txt) {
    if (txt === 'true') return true;
    if (txt === 'false' || txt === '0') return false;
    if (/^\d+$/.test(txt)) return Number(txt);
    return txt.split(',').map((x) => x.trim()).filter(Boolean);
}
try {
    app.set('trust proxy', valorConfianzaProxy(confianzaProxy));
} catch (e) {
    console.warn(`⚠️ TRUST_PROXY no válido («${confianzaProxy}»: ${e.message}); se usa «${CONFIANZA_PROXY_DEFECTO}».`);
    app.set('trust proxy', valorConfianzaProxy(CONFIANZA_PROXY_DEFECTO));
}
app.use(express.json({ limit: '25mb' })); // 25mb: admite imágenes editadas (rotar/recortar/perspectiva) en base64

// AUTO-LOGIN POR URL (https://user:pwd@host): el navegador manda esas credenciales como cabecera
// `Authorization: Basic` en la carga de la página. Las validamos y, si son correctas, sembramos una
// cookie `panel_token` (legible por JS, breve) que el panel recoge al cargar. Se omite si ya hay
// cookie (la cabecera Basic llega en cada petición; no re-mintear). El token real va luego por Bearer.
app.use(async (req, res, next) => {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Basic ') && !(req.headers.cookie || '').includes('panel_token=')) {
        const r = await loginBasic(auth).catch(() => null);
        if (r) {
            res.cookie('panel_token', r.token, { maxAge: 600000, path: '/', sameSite: 'lax' });
            console.log(`🔑 Auto-login por URL: ${r.usuario} (${r.rol}).`);
            registrar({ tipo: 'acceso', usuario: r.usuario, rol: r.rol, ip: ipDe(req), detalle: { via: 'url' } });
        } else console.warn('🔑 Auto-login por URL: cabecera Basic recibida pero credenciales inválidas.');
    }
    next();
});

// Servir el catálogo (portadas, imágenes y ficheros) como estático para el front-end.
// Forzamos Content-Disposition: inline en los formatos que el navegador sabe mostrar (PDF, imágenes)
// para que los PREVISUALICE en lugar de descargarlos (algunos navegadores de escritorio, sin esta
// cabecera, descargan el PDF embebido). Los demás formatos se sirven tal cual (el front ofrece descarga).
// CON SESIÓN (encargo 17 de BiblioLud): la puerta exige la cookie `recursos_sesion` (o el testigo `s` de un enlace
// compartido) y, a un invitado, le niega sidecars, material «solo admin», fichas ocultas y notas ajenas. Ver
// utils/sesion-recursos.js. `RECURSOS_CON_SESION=0` la abre como antes.
const estaticoRecursos = express.static(DIR_CDU, {
    // `dotfiles:'allow'` sirve rutas con carpetas/archivos que empiezan por punto — necesario para las
    // portadas derivadas de las colecciones transmedia, que viven en «<colección>/.portadas/» (oculta a
    // propósito para que la verificación de copia la ignore). Por defecto express.static las 404. Aquí no
    // hay secretos bajo el árbol CDU (solo marcadores .ruta_fija/.transmedia y estas portadas).
    dotfiles: 'allow',
    // Inline para PDF/imágenes y, salvo en el PDF, `CSP: sandbox` en TODO (origen opaco: un HTML/XHTML/SVG/XML del
    // árbol no puede leer el token del panel). Ver utils/cabeceras-recursos.js.
    setHeaders: cabecerasRecursos,
});
// PROXY DE IMAGEN bajo /recursos (encargo 32 de BiblioLud, AG-1): con la cookie de /recursos (Path=/recursos; en
// «/recursos-proxy» no viajaría) y SOLO administradores — también con RECURSOS_CON_SESION=0 —, para que un <img> no
// lleve el testigo de sesión en la dirección. Antes de la puerta y del estático: ningún árbol CDU empieza por «_».
app.get('/recursos/_proxy-imagen', (req, res) => {
    const sess = sesionDeRecursos(req);
    if (!sess) return res.status(401).json({ ok: false, motivo: 'no autenticado' });
    if (sess.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
    return servirImagenRemota(req, res);
});
app.use('/recursos', crearPuertaRecursos({ conectarDB, puedeNsfw: usuarioPuedeNsfw, raiz: DIR_CDU }), estaticoRecursos);
// Libros HTML: el testigo va en la ruta (origen opaco → la cookie Lax no viaja en sus imágenes y estilos).
app.use('/recursos-firmado', crearPuertaRecursosFirmado({ estatico: estaticoRecursos, conectarDB, puedeNsfw: usuarioPuedeNsfw, raiz: DIR_CDU }));

// Panel de control (estático). La página y el login son públicos; los datos van por /api (protegido).
app.use(express.static(DIR_PUBLIC, {
    setHeaders: (res, ruta) => {
        // NO cachear lo que cambia en cada despliegue (así se ve YA, sin Ctrl+F5): el HTML, el service worker
        // y los ficheros del panel (app.js/styles.css). Los vendored (/vendor, qrcode.js) SÍ se cachean.
        if (/\.html$/i.test(ruta) || ruta.endsWith('sw.js') || ruta.endsWith('app.js') || ruta.endsWith('styles.css'))
            res.setHeader('Cache-Control', 'no-cache');
    },
}));

// AUTENTICACIÓN: login público + estado de sesión + logout, y la PUERTA del resto de /api.
// Regla: GET = lectura (admin y guest); cualquier mutación = solo admin.
app.post('/api/login', async (req, res) => {
    const { usuario, password } = req.body || {};
    const r = await login(usuario, password).catch(() => null);
    const ip = ipDe(req);
    if (!r) {
        registrar({ tipo: 'acceso_fallido', usuario: String(usuario || '').slice(0, 60) || null, ip, detalle: { via: 'form' } });
        return res.status(401).json({ ok: false, motivo: 'usuario o contraseña incorrectos' });
    }
    registrar({ tipo: 'acceso', usuario: r.usuario, rol: r.rol, ip, detalle: { via: 'form' } });
    ponerCookieRecursos(req, res, r.token);   // R-1: las imágenes de /recursos van con esta cookie
    res.json({ ok: true, ...r });
});
// Sesión actual + permiso NSFW efectivo (admin siempre; invitado según su credencial) para que el cliente
// muestre —o no— el filtro 🔞; y `nsfw_defecto` (ajuste global) = estado inicial de la casilla para quien
// tiene permiso.
app.get('/api/yo', async (req, res) => {
    const token = tokenDe(req);
    const sess = validar(token);
    const recursos_con_sesion = recursosConSesion();   // R-6
    if (!sess) {
        // Testigo presentado pero caducado o cerrado: su cookie de /recursos tampoco vale ya.
        if (token) quitarCookieRecursos(req, res);
        return res.json({ rol: null, recursos_con_sesion });
    }
    // R-2: con la sesión ya abierta (de antes del despliegue, o al cambiar de persona) pone o renueva la cookie.
    ponerCookieRecursos(req, res, token);
    const nsfw = sess.rol === 'admin' ? true : await usuarioPuedeNsfw(sess.usuario).catch(() => false);
    const nsfw_defecto = nsfw ? await nsfwPorDefecto().catch(() => false) : false;
    res.json({ ...sess, nsfw, nsfw_defecto, recursos_con_sesion });
});
app.post('/api/logout', (req, res) => {
    logout(tokenDe(req));
    quitarCookieRecursos(req, res);   // R-1
    res.json({ ok: true });
});
// Lista de usuarios (SIN contraseñas) para el desplegable del login. Público (antes de la puerta).
app.get('/api/usuarios', (req, res) => res.json({ usuarios: listarUsuarios() }));
// Versión desplegada («v1.<serie>»): PÚBLICA (antes de la puerta) para poder mostrarla en el pie del menú
// incluso antes del login. Sin datos sensibles (solo etiqueta/commit/rama).
// `capacidades` (encargo 29, AD-1): qué arreglos lleva ESTE código, en textos fijos (utils/capacidades.js).
app.get('/api/version', (req, res) => res.json({ ok: true, ...versionApp(), recursos_con_sesion: recursosConSesion(), capacidades: CAPACIDADES,
    compartir_ttl_max_ms: ttlMaximoCompartir() }));
// ¿ESTÁ OCUPADO? Semáforo para la COPIA DE SEGURIDAD (`scripts/sincronizar-copia.sh`, lanzado por el
// Programador de tareas de DSM FUERA del contenedor). El script pregunta antes de arrancar el rsync y se
// vuelve a dormir si la casa está trabajando — no por corrección (la ingesta escribe a `.tmp-…` y solo hace
// `rename` tras verificar, así que un fichero en su sitio SIEMPRE está completo y no puede copiarse a
// medias), sino para no machacar el Atom con la ingesta y la copia a la vez.
// PÚBLICA a propósito (antes de la puerta): la lanza un script del sistema sin sesión, y no expone ningún
// dato — solo dos booleanos sobre si hay trabajo en curso.
app.get('/api/ocupado', (req, res) => {
    const vig = estadoVigilante();
    const conf = estadoConformador();
    // OJO al nombre: `procesando` es el cerrojo COMPARTIDO del vigilante — lo toman la ingesta, las campañas de
    // fondo (sidecars…) y el mantenimiento, no solo la ingesta. Se conserva el campo `ingiriendo` por
    // compatibilidad, pero significa «el trabajador del vigilante está ocupado»; `actividad` dice con qué.
    const ingiriendo = !!vig.procesando;
    const conformando = !conf.dormido && conf.modo !== 'apagado';
    // Trabajos lanzados desde el PANEL (scripts y acciones en 2.º plano): no usan ese cerrojo, y la copia no los
    // veía. Ver utils/actividad.js.
    const trabajos = trabajosEnCurso();
    res.json({
        ok: true,
        ocupado: ingiriendo || conformando || !!conf.mantenimientoManual || trabajos.length > 0,
        ingiriendo,
        conformando,
        actividad: vig.actividad || null,
        trabajos,
    });
});
// EX-LIBRIS (cartela «Este libro pertenece a…» del panel y de las etiquetas NFC): nombre del bibliotecario +
// contacto para «devolver si se pierde», desde el .env. PÚBLICA a propósito (antes de la puerta): la idea es
// que quien ENCUENTRE un libro fuera de la biblioteca pueda ver de quién es y cómo devolverlo (datos que el
// dueño expone voluntariamente). NOMBRE_BIBLIOTECA opcional (por defecto «BIBLIOTHECA LUDOVICIANA»).
app.get('/api/exlibris', (req, res) => res.json({
    biblioteca: process.env.NOMBRE_BIBLIOTECA || 'BIBLIOTHECA LUDOVICIANA',
    nombre: process.env.NOMBRE_BIBLIOTECARIO || '',
    email: process.env.EMAIL || '',
    telefono: process.env.TELEFONO || '',
}));
// Vista COMPARTIDA por QR: pública (antes de la puerta), pero solo devuelve la ficha del documento cuyo
// token firmado se presenta — no autentica ni abre nada más de la app.
app.use('/api', rutasPublicas());
app.use('/api', autenticar); // todo lo que sigue bajo /api exige sesión
// Tras una ESCRITURA que sale bien, la puerta de /recursos olvida lo que tenía guardado (encargo 19 de BiblioLud,
// menor): marcar NSFW o «solo admin», cambiar el permiso NSFW de una cuenta o mover una carpeta se aplica en la
// siguiente petición y no a los 2 minutos. Las escrituras son pocas; la caché solo ahorra consultas de invitados.
app.use('/api', (req, res, next) => {
    if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 400) olvidarPermisosRecursos(); });
    // Cada escritura de un ADMINISTRADOR queda en el registro de actividad (encargo 30, AE-8): quién, desde dónde,
    // qué ruta (sin la consulta: puede llevar datos) y cómo acabó. Best-effort: nunca frena la petición.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && req.usuario?.rol === 'admin') {
        const ruta = String(req.originalUrl || '').split('?')[0].slice(0, 200);
        res.on('finish', () => registrar({
            tipo: 'accion_admin', usuario: req.usuario.usuario || null, rol: 'admin', ip: ipDe(req),
            detalle: { metodo: req.method, ruta, estado: res.statusCode },
        }));
    }
    next();
});

// Rutas de operación del panel (protegidas por la puerta anterior).
app.use('/api', rutasPanel());

/** Extrae la ubicación física del cuerpo de la petición (para libros/revistas en papel). */
function ubicacionDe(body) {
    if (!body) return undefined;
    if (body.ubicacion) {
        try { return typeof body.ubicacion === 'string' ? JSON.parse(body.ubicacion) : body.ubicacion; }
        catch { /* ignore */ }
    }
    if (body.ambito && body.estanteria) return { ambito: body.ambito, estanteria: body.estanteria };
    return undefined;
}

// Cota de tiempo de ESPERA por recurso ingerido (env > config). Pasado ese tiempo la petición deja de esperar a esa
// unidad y responde que sigue en curso, pero la catalogación NO se corta ni se da por fallida: antes se mandaba el
// fichero a Cuarentena mientras la ingesta seguía en segundo plano, y podía acabar catalogado Y en Cuarentena
// (informe de BiblioLud, 29-dic). Ahora acaba en un solo sitio: el catálogo, o —si falla— Cuarentena/Reintentos,
// decidido cuando termina de verdad. (Una ingesta que no termina nunca retiene el turno, igual que en el Vigilante;
// el pipeline tiene sus propios límites: poppler, qpdf, HTTP.)
const INGESTA_TIMEOUT_MS = Number(process.env.INGESTA_TIMEOUT_MS) || 1200000;
const SIGUE_EN_CURSO = Symbol('sigue en curso');
function esperarConLimite(promesa) {
    let t;
    const limite = new Promise((resolve) => { t = setTimeout(() => resolve(SIGUE_EN_CURSO), INGESTA_TIMEOUT_MS); });
    return Promise.race([promesa, limite]).finally(() => clearTimeout(t));
}

/**
 * Aparta una unidad cuya ingesta FALLÓ, igual que el Vigilante (vigilante.js · procesarUnidad): infraestructura →
 * Reintentos (reversible), DRM → Cuarentena/drm, dañado → Cuarentena/ilegibles, lo demás → Cuarentena. Devuelve el
 * elemento de `resultados` para esa unidad (`categoria` es un campo añadido; `destino` sigue siendo el de siempre).
 */
async function apartarUnidadFallida(rutas, e) {
    const titulo = path.basename(rutas[0] || '');
    if (e.tipo === 'infraestructura' || esFalloDeConexionMongo(e)) {
        // Un error crudo del driver de Mongo no trae `.tipo` y acababa en Cuarentena como «sin identificar».
        await enviarAReintentos(rutas, { error: { tipo: e.tipo, mensaje: e.message }, documento: e.documentoParcial || null });
        return { ok: false, destino: 'reintentos', error: e.message };
    }
    if (e.tipo === 'drm') {
        await enviarADrm(rutas, { titulo, mensaje: e.message });
        return { ok: false, destino: 'cuarentena', categoria: 'drm', error: e.message };
    }
    if (e.tipo === 'ilegible') {
        await enviarAIlegibles(rutas, { titulo, mensaje: e.message });
        return { ok: false, destino: 'cuarentena', categoria: 'ilegibles', error: e.message };
    }
    const estado = { error: { tipo: e.tipo || 'desconocido', mensaje: e.message } };
    await enviarACuarentena(rutas, estado);
    return { ok: false, destino: 'cuarentena', categoria: categoriaCuarentena({ motivo: 'identificacion', ...estado }), error: e.message };
}

app.post('/api/ingestar', upload.array('files'), async (req, res) => {
    const archivos = (req.files || []).map(f => f.path);
    if (archivos.length === 0) {
        return res.status(400).json({ status: 'error', message: 'No se recibieron archivos.' });
    }

    // Metadatos del FORMULARIO del Inbox que VIAJAN con la subida (igual que el contexto de un drop de
    // carpeta): ubicación física, colección, obra e ISBN conocido → el pipeline hace menos trabajo.
    const ubicacion = ubicacionDe(req.body);
    const coleccion = String(req.body?.coleccion || '').trim() || null;
    const obraTit   = String(req.body?.obra || '').trim() || null;
    const isbnForm  = String(req.body?.isbn || '').replace(/[^0-9Xx]/g, '').toUpperCase() || null;
    const isbnOrigen = String(req.body?.isbn_origen || '').trim() || null;   // 'movil' = leído del código de barras en el cliente
    // Autoridades adicionales del formulario que VIAJAN: editorial, ISSN, CDU y tipo (libro/revista). Las aplica
    // el orquestador (editorial/issn/cdu como override; tipo fuerza tipo_recurso). Útiles para catalogar una
    // serie larga de una misma editorial sin re-teclear (los datos de alta persisten en el cliente).
    const editorialForm = String(req.body?.editorial || '').trim() || null;
    // La materia y el ISSN escritos al subir se COMPRUEBAN (encargo 30, AE-4): una CDU mal formada quedaba como
    // «puesta a mano» —la que nada corrige— y un ISSN que no cuadraba se desechaba sin decirlo. Lo que no vale no
    // llega a la ficha: va a `nota` (y a `avisos_formulario`) de cada elemento de la respuesta.
    const avisosFormulario = [];
    let issnForm  = String(req.body?.issn || '').replace(/[^0-9Xx-]/g, '').toUpperCase() || null;
    if (issnForm && !validarISSN(issnForm)) {
        avisosFormulario.push(`ISSN «${issnForm}» del formulario no válido (no cuadra su dígito de control): no se ha usado`);
        issnForm = null;
    }
    let cduForm   = String(req.body?.cdu || '').trim() || null;
    if (cduForm && !cduBienFormada(cduForm)) {
        avisosFormulario.push(`CDU «${cduForm}» del formulario mal formada: no se ha usado (la ficha se clasifica como siempre)`);
        cduForm = null;
    }
    const tipoForm  = String(req.body?.tipo || '').trim().toLowerCase() || null;
    const conformar = req.body?.conformar === '1' || req.body?.conformar === true || req.query?.conformar === '1';
    // Soporte: solo una CAPTURA del panel (cámara, fotos del ejemplar) es papel; «subir ficheros» es digital.
    const soportePapel = req.body?.soporte === 'papel';
    const baseCtx = {};
    if (soportePapel) baseCtx.soporte = 'papel';
    if (ubicacion) baseCtx.ubicacion = ubicacion;
    if (coleccion) { baseCtx.coleccion = coleccion; baseCtx.serieAuto = true; } // serie de libros → autonumera
    if (obraTit)   baseCtx.obra = { titulo: obraTit };
    if (editorialForm) baseCtx.editorial = editorialForm;
    if (issnForm) baseCtx.issn = issnForm;
    if (cduForm)  baseCtx.cdu = cduForm;
    if (tipoForm && ['libro', 'revista'].includes(tipoForm)) baseCtx.tipo_recurso = tipoForm;
    if (conformar) baseCtx.conformar = true;

    const unidades = agrupar(archivos);
    const resultados = [];
    // Temporales de las unidades que siguen catalogándose al responder: los recicla su propia ingesta al acabar.
    const enCurso = new Set();
    // El panel ve el avance (GET /api/estado → subidas): antes una subida grande se catalogaba sin ninguna señal.
    const subidaId = empezarSubida(unidades.length);

    try {
    for (const unidad of unidades) {
        const etiqueta = path.basename(unidad.rutas[0]) + (unidad.rutas.length > 1 ? ` (+${unidad.rutas.length - 1})` : '');
        catalogando(subidaId, etiqueta);
        const ctx = { ...baseCtx };
        // El ISBN del formulario solo aplica a UN libro (un grupo de imágenes, o una única unidad subida).
        if (isbnForm && (unidad.esImagenes || unidades.length === 1)) { ctx.isbn = isbnForm; if (isbnOrigen) ctx.isbn_origen = isbnOrigen; }

        // El TURNO de trabajo pesado (utils/turno-pesado.js), como cada unidad del Vigilante: una subida y el
        // Vigilante catalogaban a la vez y el contenedor tiene 700 MB. Se suelta cuando la ingesta TERMINA, no
        // cuando la petición deja de esperarla.
        const soltarTurno = await tomarTurno('Subida del panel');
        const ingesta = ingestarRecurso({ rutas: unidad.rutas, contexto: ctx });
        ingesta.then(soltarTurno, soltarTurno);

        let r;
        try {
            r = await esperarConLimite(ingesta);
        } catch (e) {
            unidadHecha(subidaId, { ok: false });
            resultados.push(await apartarUnidadFallida(unidad.rutas, e));
            continue;
        }

        if (r === SIGUE_EN_CURSO) {
            // Sigue catalogando: NO se aparta a Cuarentena (acabaría en dos sitios). Lo decide su final.
            for (const a of unidad.rutas) enCurso.add(a);
            // Cuenta como hecha, NO como error: si falla, lo suma terminaSegundoPlano al acabar (N-2).
            unidadHecha(subidaId, { ok: true });
            let acaboBien = false;
            // Sigue visible en GET /api/estado → subidas hasta que acabe (informe de BiblioLud J: antes desaparecía).
            pasaASegundoPlano(subidaId, etiqueta);
            const minutos = Math.round(INGESTA_TIMEOUT_MS / 60000);
            console.warn(`  ⏳ Subida: «${etiqueta}» lleva más de ${minutos} min catalogándose; se responde y sigue en segundo plano.`);
            ingesta.then(
                (fin) => { acaboBien = true; console.log(`  ✅ Subida (en segundo plano): «${etiqueta}» → ${fin.operacion} · ${fin.rutaWeb || ''}`); },
                async (e) => {
                    const ap = await apartarUnidadFallida(unidad.rutas, e).catch(() => null);
                    console.error(`  🚫 Subida (en segundo plano): «${etiqueta}» → ${ap?.destino || 'sin apartar'} (${e.message})`);
                },
            ).finally(() => {
                terminaSegundoPlano(subidaId, etiqueta, { ok: acaboBien });
                return reciclar(unidad.rutas, 'subida-api').catch(() => {});
            });
            resultados.push({
                ok: false, destino: 'en_curso',
                error: `Lleva más de ${minutos} min catalogándose y sigue en segundo plano: acabará en el catálogo o, si falla, en la Cuarentena (nunca en los dos).`,
            });
            continue;
        }

        const elemento = {
            ok: true, operacion: r.operacion, estado: r.estado,
            id: String(r._id), isbn: r.isbn, issn: r.issn,
            // Aviso «ya ingresado» (doc preexistente): fecha de alta y ubicación reales del existente.
            ya_existia: !!r.ya_existia || r.operacion === 'duplicado' || r.operacion === 'duplicado_exacto' || r.operacion === 'posible_duplicado' || r.operacion === 'version_anterior',
            fecha_ingreso: r.fecha_ingreso || null,
            ubicacion_existente: r.ubicacion || null,
            titulo: r.documento.titulo, ruta: r.rutaWeb,
            // Pistas del proceso para el Inbox (qué se hizo y dónde): tipo, soporte, nº de páginas/
            // imágenes extraídas y la última nota del agente (p. ej. "sin visión IA" / "libro físico").
            tipo_recurso: r.documento.tipo_recurso || null,
            formatos: r.documento.formatos || [],
            nImagenes: (r.documento.imagenes || []).length,
            nota: (r.documento.alertas_agente || []).slice(-1)[0] || null,
        };
        // Lo del formulario que no se usó (AE-4): delante de la nota del agente, y aparte en su propio campo.
        if (avisosFormulario.length) {
            elemento.avisos_formulario = avisosFormulario;
            elemento.nota = [...avisosFormulario, elemento.nota].filter(Boolean).join(' · ');
        }
        // Qué se hizo con el fichero subido cuando no se catalogó como alta nueva ('borrado' = copia idéntica de
        // una ficha; 'reciclado' = el original de una ficha modificada). Campo añadido (informe de BiblioLud J).
        if (r.accion) elemento.accion = r.accion;
        if (r.operacion === 'duplicado') {
            // Mismo identificador que una ficha existente y OTRO contenido: el fichero NO se catalogó, quedó en
            // Cuarentena/duplicados para revisarlo a mano. Antes llegaba con `ok: true` y parecía un alta. Se
            // conservan todos los campos (id = la ficha existente) y se añaden los de un fallo.
            elemento.ok = false;
            elemento.destino = 'cuarentena';
            elemento.categoria = 'duplicados';
            elemento.error = 'Mismo identificador que una ficha existente y contenido distinto: no se catalogó; está en Cuarentena/duplicados para revisarlo.';
        }
        unidadHecha(subidaId, { ok: elemento.ok });
        resultados.push(elemento);
    }

    } finally {
        terminarSubida(subidaId);
    }

    // Política "nunca borrar": los temporales de subida (ya copiados al catálogo) se MUEVEN a la
    // Papelera de Reciclaje en vez de eliminarse, por si hiciera falta recuperarlos. Los de una unidad que sigue
    // catalogándose los recicla ella al terminar.
    await reciclar(archivos.filter((a) => !enCurso.has(a)), 'subida-api');

    const huboError = resultados.some(r => !r.ok);
    res.status(huboError ? 207 : 200).json({ status: huboError ? 'partial' : 'success', resultados });
});

// SANEAMIENTO: PREPARAR una copia sana para un depósito de Cuarentena (ilegible/no-identificado/otro).
// Valida (tamaño + firma) y la deja LISTA dentro del depósito; NO cataloga aún (eso lo hace el proceso
// por lotes). Mutación → la puerta `autenticar` ya exige rol admin. Body: { id } (idDeposito) + file.
// nombreOriginal = el nombre REAL subido (multer lo guarda con prefijo de fecha); el catálogo lo
// conservará. Puede diferir del original roto (los descargados traen un hash): se identifica por contenido.
app.post('/api/saneamiento/reemplazar', upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ ok: false, motivo: 'no se recibió ningún fichero' });
    try {
        const r = await prepararReemplazo(req.body?.id, req.file.path, { nombreOriginal: req.file.originalname });
        res.status(r.ok ? 200 : 400).json(r);
    } catch (e) {
        await reciclar([req.file.path], 'saneamiento-error').catch(() => {});
        res.status(500).json({ ok: false, motivo: e.message });
    }
});

// COMPLETAR un documento ya catalogado: adjuntarle los ficheros que le faltaban (el PDF de un audiolibro, los
// audios de un libro…). El audio entra en `audios[]` (playlist) y el texto en `textos[]` (selector del visor);
// lo demás se queda como material en su carpeta. Mutación → la puerta `autenticar` ya exige rol admin.
// Body: files[] (multipart) + `naturaleza` opcional ('audiolibro' | 'libro') = destino elegido en el diálogo.
app.post('/api/documentos/:id/completar', upload.array('files'), async (req, res) => {
    const subidos = req.files || [];
    if (!subidos.length) return res.status(400).json({ ok: false, motivo: 'no se recibió ningún fichero' });
    try {
        const r = await completarDoc(await conectarDB(), req.params.id, {
            ficheros: subidos.map((f) => ({ ruta: f.path, nombre: f.originalname })),
            naturaleza: ['audiolibro', 'libro'].includes(req.body?.naturaleza) ? req.body.naturaleza : null,
        });
        // Los temporales de multer ya se copiaron a la carpeta del doc: se retiran a la Papelera (nunca borrar).
        await reciclar(subidos.map((f) => f.path), r.ok ? 'completar-ingerido' : 'completar-error').catch(() => {});
        res.status(r.ok ? 200 : 400).json(r);
    } catch (e) {
        await reciclar(subidos.map((f) => f.path), 'completar-error').catch(() => {});
        res.status(500).json({ ok: false, motivo: e.message });
    }
});

// ADJUNTAR MATERIAL VERBATIM a un documento ya catalogado: una CARPETA entera (software, datasets) o ficheros
// sueltos (un PDF con la crítica del libro). Se copian a la carpeta del doc CONSERVANDO subcarpetas y quedan en
// «🗂️ Archivos» + «📎 Material». El cliente manda los ficheros en `files` y, en paralelo, `rutas` = JSON con la
// ruta relativa de cada uno (webkitRelativePath, para preservar la estructura al subir una carpeta).
app.post('/api/documentos/:id/adjuntar', upload.array('files'), async (req, res) => {
    const subidos = req.files || [];
    if (!subidos.length) return res.status(400).json({ ok: false, motivo: 'no se recibió ningún fichero' });
    let rutas = [];
    try { rutas = JSON.parse(req.body?.rutas || '[]'); } catch { rutas = []; }
    try {
        const items = subidos.map((f, i) => ({
            ruta: f.path,
            // La ruta relativa (con subcarpetas) viaja en `rutas[i]`; si falta, se agrupa bajo «adjuntos/».
            rel: (Array.isArray(rutas) && rutas[i]) ? String(rutas[i]) : ('adjuntos/' + (f.originalname || 'archivo')),
        }));
        const soloAdmin = req.body?.soloAdmin === '1' || req.body?.soloAdmin === 'true';
        const r = await adjuntarMaterial(await conectarDB(), req.params.id, { items, soloAdmin });
        await reciclar(subidos.map((f) => f.path), r.ok ? 'adjuntar-ingerido' : 'adjuntar-error').catch(() => {});
        res.status(r.ok ? 200 : 400).json(r);
    } catch (e) {
        await reciclar(subidos.map((f) => f.path), 'adjuntar-error').catch(() => {});
        res.status(500).json({ ok: false, motivo: e.message });
    }
});

// REEMPLAZAR un adjunto (fichero) por una versión editada: «descárgalo, edítalo, súbelo de nuevo». Mantiene el
// nombre del adjunto y su marca «solo admin»; la versión vieja va a la Papelera (recuperable). Solo admin (la
// puerta global ya lo exige). Body: `file` (multipart) + `nombre` (el adjunto a reemplazar).
app.post('/api/documentos/:id/adjuntos/reemplazar', upload.single('file'), async (req, res) => {
    const sub = req.file;
    if (!sub) return res.status(400).json({ ok: false, motivo: 'no se recibió ningún fichero' });
    try {
        const r = await reemplazarAdjunto(await conectarDB(), req.params.id, { nombre: String(req.body?.nombre || ''), rutaTmp: sub.path });
        await reciclar([sub.path], r.ok ? 'reemplazar-ingerido' : 'reemplazar-error').catch(() => {});
        res.status(r.ok ? 200 : 400).json(r);
    } catch (e) {
        await reciclar([sub.path], 'reemplazar-error').catch(() => {});
        res.status(500).json({ ok: false, motivo: e.message });
    }
});

// SUSTITUIR EL FICHERO de un documento conservando la ficha (utils/reemplazar-fichero.js). Body: `file` (multipart),
// `actual` = qué hacer con el que tenía ('papelera' | 'reingestar' | 'revision') y `password` (cambia el fichero
// de un documento catalogado: se confirma como Reprocesar).
app.post('/api/documentos/:id/fichero/reemplazar', upload.single('file'), async (req, res) => {
    const sub = req.file;
    if (!sub) return res.status(400).json({ ok: false, motivo: 'no se recibió ningún fichero' });
    try {
        if (!(await verificarPasswordAdmin(req.body?.password))) {
            await reciclar([sub.path], 'sustituir-fichero-denegado').catch(() => {});
            return res.status(403).json({ ok: false, motivo: 'contraseña de administrador incorrecta' });
        }
        const r = await reemplazarFicheroDoc(await conectarDB(), req.params.id, {
            rutaTmp: sub.path,
            nombreOriginal: sub.originalname,
            actual: String(req.body?.actual || 'papelera'),
        });
        await reciclar([sub.path], r.ok ? 'sustituir-fichero-subida' : 'sustituir-fichero-error').catch(() => {});
        res.status(r.ok ? 200 : 400).json(r);
    } catch (e) {
        await reciclar([sub.path], 'sustituir-fichero-error').catch(() => {});
        res.status(500).json({ ok: false, motivo: e.message });
    }
});

// SUBIR una imagen para el texto rico de una FICHA DE LECTURA. Se guarda bajo el árbol servido
// (DIR_CDU/_fichas-lectura/<id>/) y NUNCA en base64 (evitamos inflar Mongo). Devuelve su URL /recursos/…,
// que es la única forma de `src` que el saneador de notas (utils/sanear-html.js) admite. El administrador sube a
// cualquier ficha; un invitado (la puerta `autenticar` le deja pasar SOLO esta ruta y las de su CRUD) solo a una
// ficha SUYA, con topes propios de tamaño y de nº de imágenes por ficha. El nombre lleva una parte ALEATORIA
// (no se adivina la URL de la imagen de otra ficha) y, con /recursos con sesión, solo su dueño la abre (sesion-recursos).
const FIRMAS_IMG = [
    { ext: '.jpg', bytes: [0xff, 0xd8, 0xff] },
    { ext: '.png', bytes: [0x89, 0x50, 0x4e, 0x47] },
    { ext: '.gif', bytes: [0x47, 0x49, 0x46, 0x38] },
    { ext: '.webp', off: 8, bytes: [0x57, 0x45, 0x42, 0x50] }, // "WEBP" en offset 8 (tras «RIFF»+tamaño)
];
const extImagen = (buf) => (FIRMAS_IMG.find((f) => f.bytes.every((b, i) => buf[(f.off || 0) + i] === b)) || {}).ext || null;
// Tope de una imagen de ficha, en bytes: 8 MB el administrador, FICHAS_LECTURA_IMAGEN_MB_INVITADO un invitado.
const topeImagenFicha = (req) => (req.usuario?.rol === 'admin' ? 8 : Number(process.env.FICHAS_LECTURA_IMAGEN_MB_INVITADO) || 2) * 1024 * 1024;
// Antes de que multer escriba nada en disco: un cuerpo declarado mayor que el tope (más margen del multipart) se
// rechaza ya, para que un invitado no pueda llenar el temporal con una subida enorme.
const cuerpoImagenFichaCabe = (req, res, next) => {
    const declarado = Number(req.headers['content-length']) || 0;
    if (declarado > topeImagenFicha(req) + 64 * 1024)
        return res.status(413).json({ ok: false, motivo: `imagen demasiado grande (máx ${Math.round(topeImagenFicha(req) / 1048576)} MB)` });
    next();
};
app.post('/api/fichas-lectura/:id/imagen', cuerpoImagenFichaCabe, upload.single('imagen'), async (req, res) => {
    const sub = req.file;
    if (!sub) return res.status(400).json({ ok: false, motivo: 'no se recibió imagen' });
    try {
        if (!ObjectId.isValid(req.params.id)) throw new Error('id inválido');
        const tope = topeImagenFicha(req);
        if (sub.size > tope) { await reciclar([sub.path], 'ficha-imagen-grande').catch(() => {}); return res.status(400).json({ ok: false, motivo: `imagen demasiado grande (máx ${Math.round(tope / 1048576)} MB)` }); }
        const db = await conectarDB();
        const ficha = await db.collection('fichas_lectura').findOne({ _id: new ObjectId(req.params.id) }, { projection: { _id: 1, creada_por: 1 } });
        if (!ficha) { await reciclar([sub.path], 'ficha-imagen-sin-ficha').catch(() => {}); return res.status(404).json({ ok: false, motivo: 'ficha no encontrada' }); }
        const esAdmin = req.usuario?.rol === 'admin';
        if (!esAdmin && ficha.creada_por !== req.usuario?.usuario) {
            await reciclar([sub.path], 'ficha-imagen-ajena').catch(() => {});
            return res.status(403).json({ ok: false, motivo: 'esa ficha de lectura no es tuya' });
        }
        // Validar que ES una imagen por sus BYTES (no por la extensión/mimetype, falsificables).
        const cab = (await fs.readFile(sub.path)).subarray(0, 16);
        const ext = extImagen(cab);
        if (!ext) { await reciclar([sub.path], 'ficha-imagen-no-imagen').catch(() => {}); return res.status(400).json({ ok: false, motivo: 'el fichero no es una imagen válida (JPG/PNG/GIF/WebP)' }); }
        // Carpeta OCULTA (con punto) bajo el árbol servido: express.static la sirve (dotfiles:'allow') y en
        // cambio Integridad la ignora por completo (utils…/integridad `ignorar()` salta lo que empieza por «.»),
        // igual que «.portadas»/«.transmedia». Así no se confunde con una carpeta de catálogo.
        const carpeta = path.join(DIR_CDU, '.fichas-lectura', String(req.params.id));
        if (!esAdmin) {
            const maxImgs = Number(process.env.FICHAS_LECTURA_IMAGENES_INVITADO) || 20;
            const yaHay = (await fs.readdir(carpeta).catch(() => [])).filter((n) => n.startsWith('img-')).length;
            if (yaHay >= maxImgs) {
                await reciclar([sub.path], 'ficha-imagen-tope').catch(() => {});
                return res.status(409).json({ ok: false, motivo: `esta ficha ya tiene el máximo de imágenes (${maxImgs})` });
            }
        }
        await fs.mkdir(carpeta, { recursive: true });
        const nombre = `img-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
        const destino = path.join(carpeta, nombre);
        await fs.rename(sub.path, destino).catch(async () => { // EXDEV (tmp en otro volumen) → copiar+reciclar
            await fs.copyFile(sub.path, destino);
            await reciclar([sub.path], 'ficha-imagen-copiada').catch(() => {});
        });
        res.json({ ok: true, url: `/recursos/.fichas-lectura/${req.params.id}/${nombre}` });
    } catch (e) {
        await reciclar([sub.path], 'ficha-imagen-error').catch(() => {});
        res.status(500).json({ ok: false, motivo: e.message });
    }
});

// Dispara el Conformador MANUALMENTE (no corre solo). Vacía el backlog en rondas de
// MANTENIMIENTO_LOTE (25) en segundo plano, cediendo a la ingesta y reintentando hasta vaciarlo.
// Parámetros (query o body):
//   activar (M): CUÁNDO arrancar — 0 = ya · N>0 = en N s · -1 = cuando el Inbox quede inactivo.
//   intervalo (N): pausa en segundos entre rondas — 0 = continuo.
//   POST /api/mantenimiento?activar=-1&intervalo=30   ó   body { "activar": -1, "intervalo": 30 }
// Detén un mantenimiento en curso con POST /api/mantenimiento/detener.
// 409 si ya hay un mantenimiento manual en curso.
app.post('/api/mantenimiento', (req, res) => {
    // Sin el campo vale 0 (como antes: ya, y continuo); lo que no sea un número dentro de su tope → 400 (encargo 20, U-10).
    const intervaloSegundos = Number(req.query.intervalo ?? req.body?.intervalo ?? 0);
    const activarSegundos = Number(req.query.activar ?? req.query.activate ?? req.body?.activar ?? req.body?.activate ?? 0);
    const r = mantenimientoManual({ intervaloSegundos, activarSegundos });
    res.status(r.ok ? 202 : (r.codigo || 409)).json(r);
});

// Detiene el mantenimiento MANUAL en curso (o cancela uno programado) SIN tocar el modo automático/manual.
// La ronda de 25 que esté a medias termina. 409 si no hay ninguno en curso.
app.post('/api/mantenimiento/detener', (req, res) => {
    const r = detenerMantenimientoManual();
    res.status(r.ok ? 200 : 409).json(r);
});

// Estado actual del Conformador: modo, si está dormido, cuándo expira un apagado, última revisión.
app.get('/api/mantenimiento/estado', (req, res) => {
    // Estado del mantenimiento: solo administradores (encargo 18, S-2).
    if (req.usuario?.rol !== 'admin') return res.status(403).json({ ok: false, motivo: 'solo administradores' });
    res.json(estadoConformador());
});

// Cambia el modo del Conformador en caliente (el interruptor Automático/Manual del panel) y lo PERSISTE.
// Body: { "modo": "diferido"|"apagado"|"apagado-hasta", "hasta": "proxima-hora"|"proximo-dia"|"proxima-semana" }
// "hasta" solo es necesario cuando modo="apagado-hasta". No para una pasada manual en curso (eso es /detener).
// `ia` (encargo 20): «todas» | «gratis» | «ninguna», sola o con el modo. La respuesta dice `guardado` (si llegó a la BD).
app.post('/api/mantenimiento/modo', async (req, res) => {
    const { modo, hasta, ia } = req.body || {};
    const r = await configurarConformador({ modo, hasta, ia });
    res.status(r.ok ? 200 : 400).json(r);
});

// Estadísticas del catálogo: totales libros/revistas, cabeceras de revista con nº de números,
// CDU con descripción y recuento, y defectos (sin ISBN/hash/portada…). ?detalle=0 → solo resumen.
app.get('/api/estadisticas', async (req, res) => {
    try {
        const detalle = req.query.detalle !== '0' && req.query.detalle !== 'false';
        // Un invitado: sin lo marcado para adultos (salvo permiso) y sin los defectos, que son de mantenimiento.
        const admin = req.usuario?.rol === 'admin';
        const ocultarNsfw = !admin && !(await usuarioPuedeNsfw(req.usuario?.usuario).catch(() => false));
        res.json(await obtenerEstadisticas({ detalle, ocultarNsfw, conDefectos: admin }));
    } catch (e) {
        res.status(500).json({ status: 'error', message: e.message });
    }
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// Commit que está corriendo el contenedor (observabilidad: verificar que un despliegue trae lo último).
// Se detecta, en orden: variable de entorno GIT_COMMIT (si el script de despliegue la define, lo más fiable),
// lectura directa de .git/HEAD (sin binario git), binario `git`, o «desconocido».
function versionEnEjecucion() {
    if (process.env.GIT_COMMIT) {
        return { commit: String(process.env.GIT_COMMIT).slice(0, 10), rama: process.env.GIT_BRANCH || null, origen: 'env' };
    }
    // Fichero VERSION en la raíz (lo escribe el script de despliegue). Funciona con TARBALL, que no trae
    // carpeta .git — es la vía fiable en el NAS. Formato: «<sha> <rama> <serie>» (rama y serie opcionales).
    // La SERIE es el nº de commit (build incremental) → se muestra como «v1.<serie>» para no adivinar.
    try {
        const txt = readFileSync(path.join(RAIZ, 'VERSION'), 'utf8').trim();
        if (txt) {
            const [sha, rama, serie] = txt.split(/\s+/);
            return { commit: sha.slice(0, 10), rama: rama || null, serie: serie || null, origen: 'VERSION' };
        }
    } catch { /* sin fichero VERSION */ }
    try {
        const gitDir = path.join(RAIZ, '.git');
        const head = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        const ref = head.match(/^ref:\s*(.+)$/);
        if (ref) {
            const rama = ref[1].replace('refs/heads/', '');
            let commit = null;
            try {
                commit = readFileSync(path.join(gitDir, ref[1]), 'utf8').trim();
            } catch {
                const packed = readFileSync(path.join(gitDir, 'packed-refs'), 'utf8');
                const linea = packed.split('\n').find((l) => l.endsWith(' ' + ref[1]));
                if (linea) commit = linea.split(' ')[0];
            }
            if (commit) return { commit: commit.slice(0, 10), rama, origen: '.git' };
        } else if (/^[0-9a-f]{7,40}$/i.test(head)) {
            return { commit: head.slice(0, 10), rama: '(detached)', origen: '.git' };
        }
    } catch { /* sin carpeta .git en el contenedor */ }
    try {
        const commit = execSync('git rev-parse --short HEAD', { cwd: RAIZ, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        const rama = execSync('git rev-parse --abbrev-ref HEAD', { cwd: RAIZ, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        if (commit) return { commit, rama, origen: 'git' };
    } catch { /* sin binario git */ }
    return { commit: 'desconocido', rama: null, serie: null, origen: null };
}

// Versión mayor (el «1» de «v1.<serie>»), tomada de package.json. Se lee una vez; si falla, «1».
const VERSION_MAYOR = (() => {
    try { return String(JSON.parse(readFileSync(path.join(RAIZ, 'package.json'), 'utf8')).version || '1').split('.')[0] || '1'; }
    catch { return '1'; }
})();

// Versión legible para mostrar en la app: «v1.<serie>» (nº de commit incremental) cuando el despliegue
// resolvió la serie; si no, se cae al commit corto. Devuelve todo (etiqueta + commit + rama + serie) para
// el endpoint /api/version y el log de arranque.
function versionApp() {
    const v = versionEnEjecucion();
    const etiqueta = v.serie ? `v${VERSION_MAYOR}.${v.serie}` : (v.commit && v.commit !== 'desconocido' ? `commit ${v.commit}` : 'desconocida');
    return { etiqueta, ...v };
}

// Node corta la RECEPCIÓN de una petición a los 5 min por defecto (requestTimeout) → una subida grande
// (100+ MB) por un enlace lento se abortaría a mitad. Lo subimos a REQUEST_TIMEOUT_MS en cada servidor.
// El socket no tiene timeout de INACTIVIDAD por defecto (server.timeout=0), así que el PROCESADO largo
// posterior NO se corta (su cota es INGESTA_TIMEOUT_MS a nivel de app). OJO: un proxy inverso delante
// (DSM) puede tener su propio timeout de lectura (p. ej. 60 s) — súbelo allí si las subidas grandes fallan.
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS) || 1200000;
function ajustarTimeoutsServidor(servidor) {
    servidor.requestTimeout = REQUEST_TIMEOUT_MS;
    if (servidor.headersTimeout && servidor.headersTimeout > REQUEST_TIMEOUT_MS) servidor.headersTimeout = REQUEST_TIMEOUT_MS;
}

ajustarTimeoutsServidor(app.listen(PUERTO, () => {
    console.log(`🚀 API REST de ingesta activa en el puerto ${PUERTO}`);
    // Carga el ajuste persistido «CDU sin IA» (panel) para que sobreviva a los reinicios (si no, cae al .env).
    cargarAjustesIngesta().catch(() => {});
    if (process.env.DESACTIVAR_VIGILANTE !== '1') {
        iniciarVigilante().catch(e => console.error('No se pudo iniciar el vigilante:', e.message));
        // PreProceso prepara sin catalogar, así que trabaja aunque el Vigilante esté en pausa (docs/preproceso.md).
        if (process.env.DESACTIVAR_PREPROCESO !== '1') iniciarPreproceso();
    }
}));

// El mismo servidor (API + estáticos + panel) escucha también en el puerto del PANEL, para
// acceder al cuadro de mando sin CORS (la página y su /api comparten origen).
if (PUERTO_PANEL && PUERTO_PANEL !== PUERTO) {
    ajustarTimeoutsServidor(app.listen(PUERTO_PANEL, () => {
        // El puerto es el INTERNO del contenedor; el acceso real suele ser por proxy inverso + HTTPS
        // (p. ej. https://j56.diskstation.me:4443). Se muestra PANEL_PUBLIC_URL si está definida en .env.
        const urlPublica = process.env.PANEL_PUBLIC_URL || '';
        console.log(`🎛️  Panel de control: puerto ${PUERTO_PANEL} (interno del contenedor)${urlPublica ? ` · acceso: ${urlPublica}` : ' · accede por tu proxy/HTTPS configurado'}`);
        // Versión en ejecución JUNTO al log del panel (que sí se imprime siempre; los logs de arranque más
        // tempranos se pierden en el pipe del contenedor). Así tienes el commit a la vista de forma fiable.
        const v = versionApp();
        console.log(`📦  Versión en ejecución: ${v.etiqueta}${v.commit && v.commit !== 'desconocido' ? ` · commit ${v.commit}` : ''}${v.rama ? ` (${v.rama})` : ''}${v.origen ? ` · vía ${v.origen}` : ''}`);
        if (!process.env.ADMIN_PWD && !process.env.PANEL_ADMIN_PASSWORD)
            console.warn('⚠️  ADMIN_PWD no definido: el admin "Luis" no podrá entrar (solo "guest"/lectura). Defínelo en .env.');
    }));
}
