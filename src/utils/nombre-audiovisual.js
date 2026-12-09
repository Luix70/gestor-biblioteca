/**
 * NOMBRES AUDIOVISUALES — qué dice el nombre de un vídeo (o de su carpeta) sobre lo que es, SIN abrirlo y SIN IA.
 *
 * Los ficheros de vídeo que circulan llevan el nombre de su «release», con una gramática bastante fija:
 *   Titulo.Del.Titulo.AÑO.[3D.SBS].CALIDAD.ORIGEN.AUDIO.VIDEO-GRUPO.ext
 *   Cormans.World.2011.DVDRiP.AC3-5.1.XviD-SiC.avi
 *   Beowulf.3D.SBS.BDrip.1080.Spanish.Ac3.English.DTS.Baalberith.mkv
 * El TÍTULO es lo que va antes del primer elemento técnico (año, calidad, origen, códec, idioma…); el AÑO es el
 * primero tras el título; «S01E02» o «1x02» es un episodio de serie; «3D SBS» un 3D estereoscópico (una señal que
 * más adelante desambigua: de Beowulf solo la de 2007 se estrenó en 3D).
 *
 * Además se buscan PISTAS de clase (documental, tutorial/curso, concierto) en el nombre y en la ruta. Son eso,
 * pistas: el tipo definitivo de una película/documental lo dará el cotejo con IMDb (fase 2 de SCOUT); aquí, sin
 * pista, un vídeo suelto queda como «película» con `por_confirmar`.
 *
 * Lo usa utils/scout.js para clasificar las carpetas audiovisuales y dejarles su `_guia.json`.
 */
import path from 'node:path';

// Elementos técnicos de un nombre de release (en minúsculas, sin puntos). El título acaba en el primero de ellos.
const TECNICOS = new Set([
  // origen
  'dvdrip', 'bdrip', 'brrip', 'bluray', 'blu-ray', 'bd', 'bdremux', 'remux', 'hdrip', 'webrip', 'web-dl', 'webdl', 'web',
  'hdtv', 'pdtv', 'dsr', 'dvd', 'dvd5', 'dvd9', 'dvdscr', 'screener', 'cam', 'ts', 'tc', 'vhsrip', 'tvrip', 'satrip',
  'microhd', 'hdtvrip', 'uhd', 'hdr', 'hdr10', 'dv',
  // calidad
  '480p', '576p', '720p', '1080p', '1080i', '2160p', '4k', '1080', '720', '2160', 'hd', 'fullhd', 'sd',
  // códecs
  'xvid', 'divx', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'mpeg2', 'vc1', '10bit',
  'ac3', 'dts', 'dts-hd', 'aac', 'mp3', 'flac', 'truehd', 'atmos', 'dd5', 'dd51', 'eac3', '51ch', '71ch', '20ch',
  // 3D
  '3d', 'sbs', 'hsbs', 'half-sbs', 'ou', 'hou', 'h-ou', 'tab',
  // idiomas y subtítulos
  'spanish', 'castellano', 'espanol', 'español', 'esp', 'spa', 'latino', 'lat', 'english', 'eng', 'ingles', 'inglés',
  'vose', 'vos', 'vo', 'dual', 'multi', 'multisub', 'subs', 'subbed', 'french', 'german', 'italian', 'catalan', 'català',
  // marcas de edición
  'proper', 'repack', 'internal', 'extended', 'unrated', 'uncut', 'remastered', 'limited', 'dc', 'directors', 'cut',
  'imax', 'complete', 'rip',
]);
const IDIOMAS = {
  spanish: 'es', castellano: 'es', espanol: 'es', 'español': 'es', esp: 'es', spa: 'es', latino: 'es-419', lat: 'es-419',
  english: 'en', eng: 'en', ingles: 'en', 'inglés': 'en', french: 'fr', german: 'de', italian: 'it', catalan: 'ca', 'català': 'ca',
};
const TRES_D = new Set(['3d', 'sbs', 'hsbs', 'half-sbs', 'ou', 'hou', 'h-ou', 'tab']);

// Pistas de CLASE (en el nombre del fichero, de la carpeta o de cualquier carpeta de la ruta).
const RE_DOCUMENTAL = /\b(documentar(y|ies)|documental(es)?|docu|national\s*geographic|nat\s*geo|bbc\s*(earth|four|two|horizon)?|horizon|discovery(\s*channel)?|history\s*channel|pbs|nova|frontline|arte\s*tv|redes|cosmos|planet\s*earth|blue\s*planet|france\s*[2-5]|fr[2-5]|france\s*culture|arte|la\s*2|tve|rtve|canal\s*historia|odisea|tntrip|tvrip|dvbrip|satrip|emission|[ée]mission|reportaje|reportage|\d{1,2}\s?of\s?\d{1,2}|\d{1,2}l\d{1,2}|hisch|amer\s*exper|american\s*experience|american\s*masters|storyville|true\s*stories|thalass?a|sky\s*at\s*night|timewatch|time\s*team|dispatches|panorama|independent\s*lens|secrets\s*of\s*the\s*dead|wide\s*angle|secret\s*history|bbc\s*arena|history\s*channel|the\s*history\s*of|science\s*channel|military\s*channel)\b|(?:^|[^a-z])pbs(?=[a-z])/i;   // «1of2»: partes de un documental de TV (FDR.A.Presidency.Revealed.2005.1of2)
// (9-dic: programas y cadenas de documentales que fueron a _CINE: «HisCh» = History Channel, «Amer. Exper.» = American
// Experience, Storyville, True Stories, Thalassa, The Sky at Night; «pbsanseladams» = PBS pegado al título.)
// (Un ripeo de la TELEVISIÓN — «TNTrip», «TVRip», «Fr5» = France 5, Arte, La 2 — es casi siempre un documental o un
// reportaje: «Empreintes - Claude Chabrol (TNTrip.Fr5.25-11-2007).avi». Las películas se ripean de DVD/BD/web.)
/**
 * MARCAS de formación: plataformas/editoras que solo publican cursos. Su nombre es un marcador INEQUÍVOCO de
 * curso (usuario, 7-dic: «DigitalTutors es un marcador inequívoco de training, como Lynda, Pluralsight…»), aunque
 * el curso traiga un autorun, un start_here.exe o el instalador de QuickTime (DigitalTutors fue a _SOFTWARE).
 * Sin \b al final para casar pegadas al título («DigitalTutors-Stereoscopic…», «Lynda.com», «lynda_com_»).
 */
export const RE_MARCA_FORMACION = /(?:^|[^a-z])(digital[\s._-]*tutors|lynda(?:[\s._-]*com)?|pluralsight|udemy|coursera|skillshare|domestika|video2brain|infinite[\s._-]*skills|cbt[\s._-]*nuggets|linkedin[\s._-]*learning|livelessons|total[\s._-]*training|train[\s._-]*simple|gnomon(?:[\s._-]*workshop)?|cgworkshops?|fxphd|the[\s._-]*great[\s._-]*courses|teaching[\s._-]*company|vtc(?:[\s._-]*com)?|kelbyone|kelby[\s._-]*training|creativelive|masterclass|3dmotive|cmivfx|eat3d|digital[\s._-]*classroom|learnable|treehouse|egghead|frontend[\s._-]*masters|packt[\s._-]*video|oreilly[\s._-]*video|tuts[\s._-]*\+|tutsplus|helloluxx|greyscalegorilla|educator[\s._-]*com|math[\s._-]*tutor[\s._-]*dvd|elearning|standard[\s._-]*deviants|net[\s._-]*tuts|joes[\s._-]*2[\s._-]*pros?)/i;
// (9-dic: «standard deviants writing», «NetTuts-combing_css3_and_html5_techniques.7z», «JOES2PROSQL_Vol_4» fueron a
// _CINE como «una sola obra»; Standard Deviants, NetTuts y Joes 2 Pros solo publican cursos — usuario.)

/**
 * Nombre ABREVIADO de Lynda: «Lc» + mayúscula pegada («LcHTML5GiD», «LcCodeClinicCSharp201411»,
 * «LcCompTIANwP2PhysclNetwork.part1»). Distingue mayúsculas a propósito («Lcd…», «lcars» no lo son) y solo
 * cuenta como un segmento ENTERO de la ruta; quien lo use debe exigir además vídeo (el código no basta).
 */
const RE_LYNDA_ABREVIADO = /^Lc[A-Z][A-Za-z0-9]{3,}(?:\.part0*\d+)?$/;
// Lo mismo con Pluralsight: «Pt» + mayúscula («PtWinSrv12ConfActiveDir», «PtAdvTechJavaScriptjQuery.part1»).
const RE_PLURALSIGHT_ABREVIADO = /^Pt[A-Z][A-Za-z0-9]{3,}(?:\.part0*\d+)?$/;

/**
 * La marca de formación de una ruta relativa, o null: la explícita (RE_MARCA_FORMACION) o, si `conVideo`,
 * el nombre abreviado de Lynda en alguno de sus segmentos.
 */
export function marcaFormacion(rel, { conVideo = false } = {}) {
  const explicita = (String(rel || '').match(RE_MARCA_FORMACION) || [])[1];
  if (explicita) return explicita;
  if (!conVideo) return null;
  const segmentos = String(rel || '').split(/[\\/]/);
  if (segmentos.some((s) => RE_LYNDA_ABREVIADO.test(s))) return 'Lynda (nombre abreviado «Lc…»)';
  if (segmentos.some((s) => RE_PLURALSIGHT_ABREVIADO.test(s))) return 'Pluralsight (nombre abreviado «Pt…»)';
  return null;
}

/**
 * MATERIA TÉCNICA de un nombre: un programa, un lenguaje, una plataforma o una asignatura de academia. Con estructura
 * de curso (lecciones numeradas, material de ejercicios, «tutorial»…) certifica un curso de _TRAINING (8-dic: 75
 * cursos se quedaban al 72 % — «The Indispensable Cinema 4D», 235 lecciones; «SQL Server 2014 Backup and Recovery»).
 * Los documentales no se llaman así; la materia sola, sin estructura de curso, no decide nada.
 */
const RE_MATERIA_TECNICA = new RegExp('(?:^|[^a-z0-9])(' + [
  'cinema ?4d', 'c4d', 'after ?effects', 'v-?ray', 'dreamweaver', 'photoshop', 'illustrator', 'indesign', 'lightroom',
  'premiere pro', 'final cut', 'davinci resolve', 'maya', '3ds ?max', 'blender', 'zbrush', 'houdini', 'nuke', 'realflow',
  'mograph', 'motion graphics', 'compositing', 'rigging', 'green ?screen', 'autocad', 'solidworks', 'revit', 'sketchup',
  'labview', 'matlab', 'arduino', 'raspberry pi', 'sql ?server', 'mysql', 'postgresql', 'mongodb', 'jquery', 'javascript',
  'java', 'python', 'php', 'html5?', 'css3?', 'c#', 'c[+][+]','asp ?net', 'android', 'xcode', 'linux', 'windows server',
  'active directory', 'sharepoint', 'cisco', 'ccna', 'comptia', 'vmware', 'azure', 'cloud computing', 'excel', 'powerpoint',
  'wordpress', 'joomla', 'drupal', 'unity 3d', 'unreal engine', 'seo', 'google analytics', 'e-?commerce', 'marketing',
  'sales reps?', 'social media', 'statistics with r', 'math tutor', 'calculus', 'differential equations', 'algebra',
  'trigonometry', 'a level physics', 'a level maths?', 'servlets?', 'jsps?', 'responsive web ?sites?', 'web design',
].join('|') + ')(?:$|[^a-z0-9])', 'i');

/** La materia técnica que nombra `texto` («Cinema 4D», «SQL Server»…), o null. */
export function materiaTecnica(texto) {
  // Tal cual («LabVIEW») y con el camelCase separado («LayoutsWithCSSInDreamweaver» → «… In Dreamweaver»).
  const s = String(texto || '').replace(/[._]+/g, ' ');
  const m = s.match(RE_MATERIA_TECNICA) || s.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').match(RE_MATERIA_TECNICA);
  return m ? m[1] : null;
}

const RE_TUTORIAL =/\b(udemy|lynda|pluralsight|coursera|edx|masterclass|skillshare|domestika|linkedin\s*learning|video2brain|packt|infiniteskills|cbt\s*nuggets|o'?reilly|tuts\s*\+|tutorial(es|s)?|course|curso|lesson|lecci[oó]n|clase|training|workshop|taller|webinar|bootcamp|m[oó]dulo|module|modulo|learning|learn|fundamentals|beginners?|getting\s+started|infinite\s*skills|vtc|educator|formation|livelessons|digital\s*tutors|gnomon|essentials|mastering|for\s+dummies|week\s*\d+|semana\s*\d+|data\s*\/\s*movies)\b/i;
// Clases UNIVERSITARIAS grabadas (no técnicas): The Great Courses / The Teaching Company, «Lecture 12 - …», conferencias,
// cursos de universidad. Van a _APRENDIZAJE (usuario, 5-dic), no a _TRAINING (cursos técnicos de software).
export const RE_APRENDIZAJE = /\b(great\s*courses|teaching\s*company|modern\s*scholar|recorded\s*books\s*university|lectures?|conferencias?|lecci[oó]n\s+magistral|universit(y|ad|at)|professor|profesor|prof|catedr[aá]tico|open\s*course\s*ware|ocw|yale|harvard|stanford|berkeley|oxford|cambridge|princeton|sorbonne|uned|seminario|seminar)\b/i;
const RE_CONCIERTO = /\b(live\s+(at|in|from)|en\s+directo|concierto|concert|unplugged|tour)\b/i;
// «S01E02», «1x02» y, sin temporada, «E01»/«Ep01» (miniseries documentales: «Finding.Jesus…E01.The.Shroud.of.Turin»).
const RE_EPISODIO = /^(?:s(\d{1,2})e(\d{1,3})|(\d{1,2})x(\d{2,3})|ep?(\d{2,3}))$/i;
const RE_TEMPORADA = /\b(season|temporada|series|serie|miniseries|mini-serie)\b/i;
const RE_MUESTRA = /(^|[\s._-])(sample|muestra|trailer|preview)([\s._-]|$)/i;

// «2of5», «2l5» (la barra de «2/5» cambiada por una ele), «2sur5», «2de5»: PARTE N de una obra o serie de M partes
// («L'empire du système solaire (BBC.2010) - 2l5 - Du chaos à l'ordre_Fr5…avi», 8-dic). N ≤ M y M ≥ 2.
const RE_PARTE_DE = /^(\d{1,2})(?:of|l|sur|de)(\d{1,2})$/i;
function parteDe(token) {
  const m = String(token || '').match(RE_PARTE_DE);
  if (!m) return null;
  const parte = Number(m[1]), partes = Number(m[2]);
  return parte >= 1 && partes >= 2 && parte <= partes ? { parte, partes } : null;
}
// Cadenas de televisión que un ripeo pone junto al año entre paréntesis: «(BBC.2010)», «(Arte 2009)», «[France 5 2011]».
const CADENAS_TV = new Set(['bbc', 'bbc1', 'bbc2', 'bbc4', 'one', 'two', 'four', 'pbs', 'arte', 'fr2', 'fr3', 'fr4', 'fr5',
  'france', '2', '3', '4', '5', 'tf1', 'm6', 'canal', 'plus', 'nhk', 'itv', 'ch4', 'c4', 'channel', 'zdf', 'ard', 'rtve',
  'tve', 'la2', 'tv3', 'tv2', 'natgeo', 'nat', 'geo', 'national', 'geographic', 'discovery', 'history', 'rai', 'cbc', 'abc',
  'nbc', 'cbs', 'hbo', 'sky', 'rtbf', 'rts', 'tsr', 'nova', 'horizon', 'smithsonian']);

/** Texto comparable: minúsculas, sin tildes, solo letras y números separados por un espacio. */
const claveTexto = (s) => String(s || '').toLowerCase().normalize('NFD').replace(new RegExp('[̀-ͯ]', 'g'), '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

const AÑO_MAX = new Date().getFullYear() + 1;
const esAño = (t) => /^(18|19|20)\d{2}$/.test(t) && Number(t) >= 1895 && Number(t) <= AÑO_MAX;

/**
 * Descompone el nombre de un vídeo (o de una carpeta de release).
 * @returns {{titulo:string, anio:number|null, temporada:number|null, episodio:number|null, tres_d:boolean,
 *            calidad:string|null, idiomas:string[], grupo:string|null}}
 */
export function parsearNombreAudiovisual(nombre) {
  let base = path.basename(String(nombre || ''));
  base = base.replace(/\.(avi|mp4|mkv|mov|webm|wmv|flv|m4v|mpe?g|ogv|m2ts|ts|vob|divx|3gp|iso)$/i, '');
  // «5.1» y «7.1» (canales de audio) antes de quitar los puntos, o se quedan en «5 1».
  base = base.replace(/\b([257])\.([01])\b/g, '$1$2ch');
  // Grupo de release: «-SiC» al final.
  let grupo = null;
  // Un paréntesis de RIPEO («(TNTrip.Fr5.25-11-2007)», «[HDTV x264]») no es parte del título; si trae la fecha de
  // emisión, su año es el del programa: «Empreintes - Claude Chabrol (TNTrip.Fr5.25-11-2007)» → (2007).
  let anioEmision = null;
  base = base.replace(/\s*[([]([^)\]]*\b(\w*rip|hdtv|pdtv|tv|fr[2-5]|x26[45]|xvid|divx)\b[^)\]]*)[)\]]\s*/i, (m, dentro) => {
    const a = String(dentro).match(/(?<!\d)(19\d{2}|20\d{2})(?!\d)/);
    if (a) anioEmision = Number(a[1]);
    return ' ';
  }).trim();
  // «(BBC.2010)»: cadena de TV + año → el año queda como token (así acaba el título) y la cadena se guarda aparte;
  // antes «BBC» se quedaba pegado al título y IMDb no lo encontraba.
  let cadena = null;
  base = base.replace(/\s*[([]\s*([A-Za-z][A-Za-z0-9]*(?:[\s._,-]+[A-Za-z0-9]+){0,2})[\s._,-]+((?:19|20)\d{2})\s*[)\]]/, (m, quien, a) => {
    const palabras = quien.toLowerCase().split(/[\s._,-]+/).filter(Boolean);
    if (!palabras.length || !palabras.every((w) => CADENAS_TV.has(w))) return m;
    cadena = quien.replace(/[._]+/g, ' ').trim();
    return ` ${a} `;
  }).trim();
  // Programa DOBLE de un DVD («Doctor X_The Return of Doctor X»): un solo «_» entre dos títulos con espacios. Cada
  // título se intenta luego por separado en IMDb (scout·contrastarConImdb).
  let partes_titulo = null;
  const doble = base.match(/^([^_]*\s[^_]*)_([^_]*\s[^_]*)$/);
  if (doble && /\p{L}{2}/u.test(doble[1]) && /\p{L}{2}/u.test(doble[2])) partes_titulo = [doble[1].trim(), doble[2].trim()];
  const mg = base.match(/-([A-Za-z0-9]{2,20})$/);
  if (mg) { grupo = mg[1]; base = base.slice(0, -mg[0].length); }

  const tokens = base.replace(/[._]/g, ' ').split(/[\s\[\]\(\){}]+|\s-\s/).map((t) => t.trim()).filter(Boolean);
  let fin = tokens.length;
  let anio = null, temporada = null, episodio = null, parte = null, partes = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].toLowerCase();
    const pd = i > 0 && parteDe(t);
    if (pd) { ({ parte, partes } = pd); fin = Math.min(fin, i); break; }
    const ep = t.match(RE_EPISODIO);
    if (ep) {
      temporada = ep[1] || ep[3] ? Number(ep[1] || ep[3]) : null;
      episodio = Number(ep[2] || ep[4] || ep[5]);
      fin = Math.min(fin, i);
      break;
    }
    // Un año en la primera posición es parte del título («2001 A Space Odyssey 1968»).
    if (i > 0 && esAño(t)) { anio = Number(t); fin = Math.min(fin, i); break; }
    if (i > 0 && TECNICOS.has(t.replace(/\./g, ''))) { fin = Math.min(fin, i); break; }
  }
  // El año puede venir DESPUÉS del primer técnico («Beowulf 3D 2007 …»): se busca en lo que queda.
  if (!anio) anio = Number(tokens.slice(fin).find((t) => esAño(t))) || anioEmision || null;
  // «Parte N de M» detrás del año («FDR.A.Presidency.Revealed.2005.1of2»).
  if (parte == null) {
    const pd = tokens.slice(fin).map(parteDe).find(Boolean);
    if (pd) ({ parte, partes } = pd);
  }

  const resto = tokens.slice(fin).map((t) => t.toLowerCase());
  const tres_d = resto.some((t) => TRES_D.has(t));
  const calidad = resto.find((t) => /^(480|576|720|1080|2160)[pi]?$|^4k$/.test(t)) || null;
  const idiomas = [...new Set(resto.map((t) => IDIOMAS[t]).filter(Boolean))];
  const titulo = tokens.slice(0, fin).join(' ').replace(/\s+/g, ' ').trim();
  // Lo que viene DETRÁS del año y antes de lo técnico: en «BBC.Arena.2012.Dickens.on.Film.PDTV.x264» es el título del
  // EPISODIO («Dickens on Film») de la serie «Arena». Solo es un candidato: scout lo da por bueno si IMDb confirma que
  // es un episodio de una serie cuyo nombre está delante del año (`scout·contrastarConImdb`).
  let tras_anio = null;
  const iAnio = anio ? tokens.findIndex((t, i) => i > 0 && Number(t) === anio) : -1;
  if (iAnio >= 0 && iAnio === fin) {
    const cola = [];
    for (const t of tokens.slice(iAnio + 1)) {
      const tl = t.toLowerCase();
      if (TECNICOS.has(tl.replace(/\./g, '')) || RE_EPISODIO.test(tl) || parteDe(tl) || /^(480|576|720|1080|2160)[pi]?$/.test(tl)) break;
      cola.push(t);
    }
    if (cola.filter((t) => /\p{L}{2}/u.test(t)).length >= 2) tras_anio = cola.join(' ');
  }
  return { titulo, anio, temporada, episodio, tres_d, calidad, idiomas, grupo, tras_anio,
    ...(parte != null ? { parte, partes } : {}), ...(cadena ? { cadena } : {}), ...(partes_titulo ? { partes_titulo } : {}) };
}

/**
 * VARIANTES DE TÍTULO de un nombre que el análisis de release no deja casar en IMDb (9-dic: 176 de 203 unidades de
 * _CINE se decidieron sin IMDb, y entre ellas películas tan conocidas como «Vampyr. Dreyer. Criterion», «Xavier Dolan
 * - 2014 Mommy», «Trans-Europ-Express» o «Leni Riefenstahl's TRIUMPH OF THE WILL [1935]»). Los nombres hechos a mano
 * mezclan el título con el director, el año, la editora o un rótulo, separados por « - », «. », paréntesis o comas:
 * cada trozo se prueba por separado, y lo que no es el trozo («resto») sirve para CORROBORAR el acierto (el director
 * de la ficha de IMDb tiene que estar en el resto, o el año tiene que coincidir; lo comprueba quien busca).
 *
 * También: el posesivo de autor delante («Leni Riefenstahl's X» → «X»), los guiones internos del título
 * («Trans-Europ-Express», que el análisis de release corta como grupo «-Express») y, en un nombre de puntos sin
 * espacios, el final desde un artículo («Jacques.Cousteau.The.Silent.World» → «The Silent World»).
 * @returns {{titulo:string, anio:number|null, resto:string, completo:boolean}[]} sin repetidos, el nombre entero primero
 */
// Los nombres de IDIOMA no son ruido dentro de un título («The French Connection», «The Italian Job», «The English
// Patient»): como palabras técnicas se quitaban y quedaba «The Connection». Se quitan solo como etiqueta del ripeo,
// delante o detrás del título (`RE_IDIOMA_DELANTE`/`RE_IDIOMA_DETRAS`), y como variante, no en el nombre entero.
const PALABRAS_IDIOMA = new Set(['spanish', 'castellano', 'espanol', 'español', 'english', 'ingles', 'inglés', 'french',
  'german', 'italian', 'catalan', 'català', 'latino']);
const RUIDO_VARIANTE = new Set([...[...TECNICOS].filter((w) => !PALABRAS_IDIOMA.has(w)), 'criterion', 'collection',
  'edition', 'edicion', 'version', 'rip', 'drip', 'ws', 'fs', 'disc', 'disk', 'cd', 'dvd', 'part', 'parte', 'avaxhome',
  'ru', 'ah', 'se', 'www', 'com']);
const ARTICULOS = new Set(['the', 'la', 'le', 'les', 'el', 'los', 'las', 'der', 'die', 'das', 'il', 'lo']);
// Etiqueta de idioma delante o detrás del título de un ripeo («KOREAN Fighter In The Wind», «Amelie FRENCH»).
const IDIOMAS_ETIQUETA = 'korean|japanese|chinese|mandarin|cantonese|french|german|italian|spanish|castellano|espanol|'
  + 'english|latino|catalan|russian|swedish|danish|norwegian|finnish|dutch|polish|czech|hungarian|turkish|greek|hindi|'
  + 'thai|portuguese|vose|vos|vo|vostfr|subbed|dubbed|multi|dual';
const RE_IDIOMA_DELANTE = new RegExp(`^(?:${IDIOMAS_ETIQUETA})\\s+(?=\\S)`, 'i');
const RE_IDIOMA_DETRAS = new RegExp(`(?:\\s+(?:${IDIOMAS_ETIQUETA}))+$`, 'i');

export function variantesDeTitulo(nombre) {
  let s = String(nombre || '')
    .replace(/\.(avi|mkv|mp4|m4v|mpe?g|mov|wmv|flv|iso|img|rar|zip|7z|vob|ts|m2ts)$/i, '')
    .replace(/[._ ]part0*\d+$/i, '');
  // El año: el primero que aparezca en cualquier sitio del nombre («Heroes. Pau Freixas. 2011», «2014 Mommy»).
  const anioM = s.match(/(?:^|[^0-9])((?:18|19|20)\d{2})(?:[^0-9]|$)/);
  const anio = anioM && esAño(anioM[1]) ? Number(anioM[1]) : null;
  const conEspacios = /\s/.test(s);
  // Un nombre de puntos sin espacios («Jacques.Cousteau.The.Silent.World.720p») usa los puntos como espacios;
  // uno con espacios los usa como separadores («Vampyr. Dreyer. Criterion», «Moonwalk One.The Directors Cut»).
  if (!conEspacios) s = s.replace(/[._]+/g, ' ');
  // Limpia un trozo: fuera el ruido técnico, los años y lo que no son letras.
  const esRuido = (w) => {
    const k = w.toLowerCase().replace(/[^a-z0-9]/g, '');
    // «D1», «CD2», «DVD1», «Disc3»: el número de disco de un ripeo («SOLARIS.TARKOWSKI.D1»).
    return !k || RUIDO_VARIANTE.has(k) || esAño(k) || /^(d|cd|dvd|dis[ck])\d{1,2}$/.test(k);
  };
  const limpiar = (t) => String(t || '').replace(/_+/g, ' ').split(/\s+/).filter((w) => !esRuido(w))
    .join(' ').replace(/^[\s,;:.'’-]+|[\s,;:.'’-]+$/g, '').trim();
  // «The Directors Cut» se va entero (el «The» suelto quedaría pegado al título: «Moonwalk One The»).
  const sinRuido = (t) => limpiar(String(t || '').replace(/\b(?:the\s+)?director'?s?'?\s*cut\b/ig, ' '));
  const todo = sinRuido(s.replace(/[()[\]{}]/g, ' ').replace(/\s+-\s+/g, ' ').replace(/\./g, ' '));
  const vistos = new Set();
  const salida = [];
  const anadir = (titulo, { completo = false } = {}) => {
    const t = sinRuido(titulo);
    const clave = claveTexto(t);
    // Un título de una sola letra o solo números no se busca (casaría con cualquier cosa).
    if (!clave || !/[a-z]{2}/.test(clave) || vistos.has(clave)) return;
    vistos.add(clave);
    const palabras = new Set(clave.split(' '));
    const resto = claveTexto(todo).split(' ').filter((w) => !palabras.has(w)).join(' ');
    salida.push({ titulo: t, anio, resto, completo });
  };
  anadir(todo, { completo: true });
  // Con guiones internos como espacios: «Trans-Europ-Express» → «Trans Europ Express».
  if (/\p{L}-\p{L}/u.test(todo)) anadir(todo.replace(/(\p{L})-(?=\p{L})/gu, '$1 '), { completo: true });
  // Palabras pegadas en CamelCase: «RedRidingHood (2011)» → «Red Riding Hood», «TheWhitePlanet» → «The White Planet»
  // (9-dic: iban a _CINE/_DUDOSOS sin casar con IMDb; una minúscula seguida de mayúscula es una frontera de palabra).
  if (/\p{Ll}\p{Lu}/u.test(todo)) anadir(todo.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 '), { completo: true });
  // Un idioma delante del título es una etiqueta del ripeo, no parte del título: «KOREAN Fighter In The Wind (2004)».
  // Solo DELANTE (y como variante): «The French Connection» lleva el idioma dentro del título.
  const idioma = todo.match(RE_IDIOMA_DELANTE);
  if (idioma) anadir(todo.slice(idioma[0].length), { completo: true });
  const sinIdiomaDetras = todo.replace(RE_IDIOMA_DETRAS, '');
  if (sinIdiomaDetras !== todo) anadir(sinIdiomaDetras, { completo: true });
  const separador = conEspacios ? /\s+-\s+|\.\s*|[()[\]{},;]|_-_/ : /[()[\]{},;]|\s+-\s+/;
  const trozos = s.split(separador).map((t) => t && t.trim()).filter(Boolean);
  for (const trozo of trozos) {
    anadir(trozo);
    // Posesivo de autor: «Leni Riefenstahl's TRIUMPH OF THE WILL» → «TRIUMPH OF THE WILL».
    const pos = trozo.match(/^(.+?)['’]s\s+(.+)$/);
    if (pos) anadir(pos[2]);
  }
  // Final desde un artículo, en un nombre de varias palabras («Jacques Cousteau The Silent World»).
  const palabrasTodo = todo.split(/\s+/);
  for (let i = 2; i < palabrasTodo.length - 1; i++) {
    if (ARTICULOS.has(palabrasTodo[i].toLowerCase())) anadir(palabrasTodo.slice(i).join(' '));
  }
  // Principios y finales por PALABRAS, para los nombres sin separadores («SOLARIS.TARKOWSKI.D1» → «SOLARIS» +
  // resto «tarkowski»): son trozos, así que solo valen corroborados por el director en el resto. Primero los más
  // largos (más específicos); hasta 8 palabras, para no multiplicar las búsquedas.
  if (palabrasTodo.length >= 2 && palabrasTodo.length <= 8) {
    for (let k = palabrasTodo.length - 1; k >= 1; k--) {
      anadir(palabrasTodo.slice(0, k).join(' '));
      anadir(palabrasTodo.slice(palabrasTodo.length - k).join(' '));
    }
  }
  return salida;
}

/** ¿Es un vídeo de muestra/tráiler que acompaña al de verdad? */
export const esMuestra = (nombre) => RE_MUESTRA.test(path.basename(String(nombre || ''), path.extname(String(nombre || ''))));

// Nombres de vídeo que no son títulos: los de un DVD, un Blu-ray o un ripeo automático.
const RE_NOMBRE_TECNICO = new RegExp('^(vts_\\d+_\\d+|video_ts|\\d{5}|title_?t?\\d+|track\\s*\\d+|video\\s*\\d*|movie\\s*\\d*|pelicula|film|dvd\\s*\\d*|disc\\s*\\d*|main|feature)$', 'i');

/** Las pistas de clase que da un texto (nombre o ruta). */
export function pistasDeClase(texto) {
  const s = String(texto || '').replace(/[._]/g, ' ');
  const p = [];
  if (RE_DOCUMENTAL.test(s)) p.push('documental');
  if (RE_TUTORIAL.test(s)) p.push('tutorial');
  if (RE_CONCIERTO.test(s)) p.push('concierto');
  if (RE_TEMPORADA.test(s)) p.push('serie');
  if (RE_APRENDIZAJE.test(s)) p.push('aprendizaje');
  return p;
}

// Vídeo numerado como una lección: «01 - Introducción.mp4», «1.2 Variables.mp4», «Lesson 03.mp4».
// También el estilo Lynda/LinkedIn Learning «146013_01_02_3D15_aoembree.mp4» (id del curso _ capítulo _ lección) y
// las clases grabadas «Lecture 42 - …».
const RE_NUMERADO = /^(\d{1,3}([.\-_ ]\d{1,3})?|\d{4,7}_\d{2}_\d{2}|(lesson|lecci[oó]n|lecture|conferencia|clase|tema|unit|unidad|part|parte|cap[ií]tulo|chapter)\s*\d{1,3})[\s._-]/i;

/**
 * Clasifica una CARPETA con vídeos (sin documentos) por sus nombres.
 * @param {{nombre:string, rutaRel:string, videos:{n:string,b:number}[], otros:string[]}} carpeta
 * @returns {{tipo:'pelicula'|'documental'|'serie'|'tutorial'|'concierto'|'coleccion-videos', titulo:string|null,
 *            anio:number|null, tres_d?:boolean, temporada?:number, confianza:'alta'|'media'|'baja', por_confirmar:boolean,
 *            señales:string[], ficheros?:object}}
 */
export function clasificarCarpetaVideo({ nombre, rutaRel = '', videos = [], otros = [], modulosNumerados = 0 }) {
  const señales = [];
  const reales = videos.filter((v) => !esMuestra(v.n));
  const lista = reales.length ? reales : videos;
  const pistasRuta = pistasDeClase(`${rutaRel} ${nombre}`);
  const pistasFicheros = pistasDeClase(lista.map((v) => v.n).join(' '));
  const parseados = lista.map((v) => ({ ...v, p: parsearNombreAudiovisual(v.n) }));

  // 1) SERIE: episodios SxxEyy / 1x02.
  const episodios = parseados.filter((v) => v.p.episodio != null);
  if (episodios.length && episodios.length >= Math.ceil(lista.length / 2)) {
    const p = episodios[0].p;
    señales.push(`${episodios.length} episodio(s) «SxxEyy»/«E01»`);
    const temporadas = [...new Set(episodios.map((v) => v.p.temporada).filter((t) => t != null))].sort((a, b) => a - b);
    return { tipo: 'serie', titulo: p.titulo || parsearNombreAudiovisual(nombre).titulo || nombre, anio: p.anio,
      temporadas, confianza: 'alta', por_confirmar: false, señales };
  }

  // 1b) PROGRAMA DE TV: el nombre de la carpeta se REPITE en los vídeos («La Mitad Invisible/Velazquez. Las meninas. La
  //     mitad invisible.avi», «Goya. Pinturas negras. La mitad Invisible.mp4»…): es el título del programa y lo que
  //     varía, el tema de cada episodio (usuario, 5-dic). Sin numeración SxxEyy, pero una serie igualmente. El mismo
  //     episodio en dos formatos (.avi y .flv) cuenta una vez.
  const claveProg = claveTexto(nombre);
  if (lista.length >= 3 && claveProg.split(' ').length >= 2 && claveProg.length >= 6) {
    const delPrograma = lista.filter((v) => claveTexto(path.parse(v.n).name).includes(claveProg));
    if (delPrograma.length >= lista.length * 0.6) {
      const episodiosUnicos = new Set(delPrograma.map((v) => claveTexto(path.parse(v.n).name))).size;
      señales.push(`el nombre de la carpeta se repite en ${delPrograma.length} de ${lista.length} vídeos: es el PROGRAMA (${episodiosUnicos} episodio(s))`);
      if (pistasRuta.includes('documental')) señales.push('pista de documental en la ruta');
      return { tipo: 'serie', titulo: nombre, anio: null, episodios: episodiosUnicos, programa: true,
        confianza: 'alta', por_confirmar: true, señales };
    }
  }

  // 2) TUTORIAL / CURSO: pistas en la ruta (Udemy, «Curso»…) o 3+ vídeos numerados como lecciones sin año de estreno.
  const numerados = lista.filter((v) => RE_NUMERADO.test(v.n));
  const conAño = parseados.filter((v) => v.p.anio).length;
  const pareceCurso = numerados.length >= 3 && numerados.length >= lista.length * 0.6 && conAño < lista.length / 2;
  const materialDeCurso = otros.some((o) => /\.(zip|rar|7z|pdf|pptx?|ipynb|py|js|java|c|cpp|psd|ai|blend|sketch|fig|xlsx?|c4d|max|mb|ma|aep|prproj|dwg|skp)$/i.test(o));
  // Lecciones con el ID de la plataforma al final («Automating backups-479792.mp4», «Welcome-479768.mp4»: Lynda): los
  // títulos no se parecen entre sí, pero los ids son correlativos. Tercer seco de M:, 6-dic: «SQL Server 2014 Backup
  // and Recovery» se repartía en 25 «películas».
  const ids = lista.map((v) => path.parse(v.n).name.match(/[-_ ](\d{5,7})$/)).filter(Boolean).map((m) => Number(m[1]));
  const idsDeCurso = ids.length >= 3 && ids.length >= lista.length * 0.8 && Math.max(...ids) - Math.min(...ids) < 1000;
  if (pistasRuta.includes('tutorial') || pistasFicheros.includes('tutorial') || pareceCurso || idsDeCurso) {
    if (pistasRuta.includes('tutorial') || pistasFicheros.includes('tutorial')) señales.push('nombre de curso/plataforma');
    if (pareceCurso) señales.push(`${numerados.length} vídeo(s) numerados como lecciones`);
    // «01 Introduction/001 Introduction.mp4», «02 Mean Difference Tests/…»: módulos numerados con sus lecciones.
    if (pareceCurso && modulosNumerados) señales.push(`${modulosNumerados} módulos en subcarpetas numeradas`);
    if (idsDeCurso) señales.push(`${ids.length} vídeo(s) con ids de lección correlativos (${Math.min(...ids)}–${Math.max(...ids)})`);
    if (materialDeCurso) señales.push('material de ejercicios al lado');
    return { tipo: 'tutorial', titulo: nombre, anio: null, lecciones: lista.length,
      confianza: señales.length >= 2 ? 'alta' : 'media', por_confirmar: señales.length < 2, señales };
  }

  // 3) CONCIERTO: lo dice la ruta, o la MAYORÍA de los vídeos (un episodio «Concierto de Aranjuez» entre treinta no
  //    convierte la carpeta en un concierto).
  const deConcierto = lista.filter((v) => pistasDeClase(v.n).includes('concierto')).length;
  if (pistasRuta.includes('concierto') || (pistasFicheros.includes('concierto') && deConcierto >= lista.length / 2)) {
    const p = parsearNombreAudiovisual(lista.length === 1 ? lista[0].n : nombre);
    señales.push('pista de concierto en el nombre');
    return { tipo: 'concierto', titulo: p.titulo || nombre, anio: p.anio, confianza: 'media', por_confirmar: true, señales };
  }

  // 4) UNA obra (un vídeo, o varias partes «CD1/CD2» del mismo título): película o documental.
  // Un nombre TÉCNICO (VTS_01_1.VOB, 00001.m2ts…) no es un título: un DVD entero tiene un solo título, el de la
  // carpeta (ejecución en M:, 7-dic: «samsara», «SOLARIS_D2/VIDEO_TS», «JEAN_VIGO_DISC01» se repartieron VOB a VOB).
  const titulos = [...new Set(parseados.map((v) => (RE_NOMBRE_TECNICO.test(path.parse(v.n).name) ? ''
    : v.p.titulo.toLowerCase().replace(/\b(cd|disc|disco|part|parte)\s*\d+\b/g, '').trim())))];
  const esDoc = pistasRuta.includes('documental') || pistasFicheros.includes('documental');
  if (titulos.length <= 1) {
    // El nombre del vídeo suele ser el release; si no dice nada (vacío o «VIDEO_TS»), el de la carpeta.
    const pv = parseados[0]?.p || {};
    const pc = parsearNombreAudiovisual(nombre);
    // El de la carpeta manda si dice más: trae el año y el del fichero no, o el del fichero es una sola palabra
    // («oceanos.mkv» dentro de «National Geographic - Oceanos (2010)»).
    // Un nombre TÉCNICO de fichero (un DVD: «VTS_01_1.VOB»; un Blu-ray: «00001.m2ts»; MakeMKV: «title_t00») no dice
    // nada: el título es el de la carpeta.
    const tecnico = RE_NOMBRE_TECNICO.test(path.parse(lista[0]?.n || '').name);
    const carpetaDiceMas = pc.titulo && (tecnico || (pc.anio && !pv.anio) || (!/\s/.test(pv.titulo || '') && pc.titulo.length > (pv.titulo || '').length));
    const p = pv.titulo && pv.titulo.length >= 2 && !carpetaDiceMas ? pv : pc;
    if (esDoc) señales.push('pista de documental en el nombre');
    if (p.tres_d || pc.tres_d) señales.push('3D estereoscópico');
    if (p.anio || pc.anio) señales.push(`año ${p.anio || pc.anio}`);
    const parteDeM = p.parte != null ? p : pv.parte != null ? pv : null;
    if (parteDeM) señales.push(`parte ${parteDeM.parte} de ${parteDeM.partes}`);
    return { tipo: esDoc ? 'documental' : 'pelicula', titulo: p.titulo || nombre, anio: p.anio || pc.anio || null,
      tras_anio: p.tras_anio || undefined,
      // UNA sola obra (un vídeo, sus partes CD1/CD2 o un DVD): película o documental aunque IMDb no la conozca
      // (scout·certeza decide cuál por las pistas y la duración).
      obra_unica: true,
      ...(parteDeM ? { parte: parteDeM.parte, partes: parteDeM.partes } : {}),
      cadena: p.cadena || pv.cadena || pc.cadena || undefined,
      partes_titulo: p.partes_titulo || pc.partes_titulo || undefined,
      tres_d: !!(p.tres_d || pc.tres_d), calidad: p.calidad || pc.calidad || null,
      idiomas: [...new Set([...(p.idiomas || []), ...(pc.idiomas || [])])],
      // Sin pista explícita, película/documental lo decide el cotejo con IMDb (fase 2).
      confianza: esDoc ? 'media' : 'baja', por_confirmar: true, señales };
  }

  // 5) ¿VARIAS obras distintas, o UNA cosa con vídeos de nombre propio? Solo se reparte uno a uno si la mayoría
  //    PARECEN obras (año de estreno, etiqueta de ripeo 1080p/DVDRip…, o tamaño de largometraje ≥ 600 MB). Si no, son
  //    lecciones de un curso («becoming-an-oauth-consumer.mp4»), episodios de un programa («Dias de Cine/
  //    1318552076328.mp4») o las piezas de un DVD: la carpeta viaja ENTERA y conserva su nombre, que es lo único que
  //    los identifica (usuario, ejecución en M:, 7-dic: 3.213 vídeos de 249 carpetas repartidos como «películas»).
  const pareceObra = (v) => v.p.anio || v.p.calidad || (v.b || 0) >= 600 * 1024 * 1024;
  const obras = parseados.filter(pareceObra).length;
  if (obras < parseados.length * 0.6) {
    if (materialDeCurso || numerados.length >= 3) {
      señales.push(`${lista.length} vídeos sin título de obra${materialDeCurso ? ' + material de ejercicios' : ''}: lecciones de un curso`);
      return { tipo: 'tutorial', titulo: nombre, anio: null, lecciones: lista.length, confianza: 'media', por_confirmar: true, señales };
    }
    señales.push(`${lista.length} vídeos sin título de obra (${obras} con año/ripeo/tamaño de película): un conjunto, no ${lista.length} películas`);
    if (esDoc) señales.push('pista de documental en el nombre');
    return { tipo: 'serie', titulo: nombre, anio: null, programa: true, confianza: 'baja', por_confirmar: true, señales };
  }
  const ficheros = {};
  for (const v of parseados) {
    const pf = pistasDeClase(v.n);
    ficheros[v.n] = { tipo: pf.includes('documental') || esDoc ? 'documental' : 'pelicula', titulo: v.p.titulo || v.n,
      anio: v.p.anio, tres_d: v.p.tres_d || undefined, por_confirmar: true };
  }
  señales.push(`${titulos.length} títulos distintos`);
  return { tipo: 'coleccion-videos', titulo: nombre, anio: null, confianza: 'media', por_confirmar: true, señales, ficheros };
}

/** Clasifica una carpeta de AUDIO sin documentos (música): «Artista - Álbum (Año)». */
export function clasificarCarpetaAudio({ nombre, audios = [] }) {
  const m = String(nombre || '').match(/^(.+?)\s+-\s+(.+?)(?:\s*[\[(](\d{4})[\])])?$/);
  const anio = m?.[3] ? Number(m[3]) : (String(nombre).match(/\b(19|20)\d{2}\b/)?.[0] ? Number(String(nombre).match(/\b(19|20)\d{2}\b/)[0]) : null);
  return {
    tipo: 'musica',
    artista: m ? m[1].trim() : null,
    titulo: m ? m[2].trim() : nombre,
    anio,
    pistas: audios.length,
    confianza: m ? 'media' : 'baja',
    por_confirmar: true,
    señales: m ? ['nombre «Artista - Álbum»'] : [],
  };
}

// ── Vídeos sueltos del mismo nivel: ¿capítulos de una serie, partes de una obra, u obras distintas? ─────────────
// Usuario, 5-dic: en «SIN CLASIFICAR» conviven «Standing.In.The.Shadows.Of.Motown.2002.DVDRip…avi» (un documental) y
// «Stanley_Kubricks_Boxes1.avi … Boxes5.avi» (una serie documental): «no deben clasificarse juntas: el primero por
// un lado y los 5 de Stanley_Kubricks_BoxesX por otro».
//
// La CLAVE de un vídeo es su nombre hasta el número de capítulo/parte: «Boxes1» → «stanley kubricks boxes»,
// «God.Made.the.English.1of3» → «god made the english», «…S01E02…» → lo de antes. El AÑO no cuenta como número
// (Alien.1979 y Alien.1986 son dos películas). Dos o más vídeos con la misma clave y números distintos = un grupo:
//   · marcas de PARTE (1of3, cd1/cd2, part1, disc 2) → UNA obra partida (documental o película);
//   · el resto (Boxes1…5, E01, 1x02, S01E03, «04.Fire») → una SERIE de capítulos.
// Lo que no se agrupa se queda solo (una obra por fichero, como siempre).

const RE_MARCA_PARTE = /^(?:cd|dis[ck]o?|part[e]?|pt)$/i;

/** Clave y número de un nombre de vídeo, o null si no lleva número de capítulo/parte. */
export function capituloDeNombre(nombreFichero) {
  const base = path.parse(String(nombreFichero || '')).name.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const patrones = [
    // S01E02 / 1x02
    { re: /(?:^|[\s-])s(\d{1,2})\s?e(\d{1,3})(?=$|[\s-])/i, num: (m) => Number(m[1]) * 1000 + Number(m[2]), parte: false },
    { re: /(?:^|[\s-])(\d{1,2})x(\d{2,3})(?=$|[\s-])/i, num: (m) => Number(m[1]) * 1000 + Number(m[2]), parte: false },
    // 1of3 / 1 of 3 (partes de una obra)
    { re: /(?:^|[\s-])(?:part\s?)?(\d{1,2})(?:\s?of\s?|l|\s?sur\s?)\d{1,2}(?=$|[\s-])/i, num: (m) => Number(m[1]), parte: true },
    // cd1 / CD 2 / part1 / Parte 2 / disc 1 / pt2
    { re: /(?:^|[\s-])(cd|dis[ck]o?|part[e]?|pt)\s?(\d{1,2})(?=$|[\s-(])/i, num: (m) => Number(m[2]), parte: true },
    // Episode 04 / Ep 4 / E04 / Capitulo 3 / Chapter 2 / Vol 3
    { re: /(?:^|[\s-])(?:episode|episodio|ep|e|cap(?:itulo|ítulo)?|chapter|vol(?:ume)?)\s?(\d{1,3})(?=$|[\s-])/i, num: (m) => Number(m[1]), parte: false },
    // «How Earth Made Us 04 Fire»: un número suelto de 1-3 cifras tras el título (no un año)
    { re: /(?:^|[\s-])(\d{1,3})(?=$|[\s-])/, num: (m) => Number(m[1]), parte: false },
    // «Stanley Kubricks Boxes1»: cifras pegadas al final de la última palabra
    { re: /(?<=[a-z])(\d{1,3})$/i, num: (m) => Number(m[1]), parte: false },
  ];
  for (const { re, num, parte } of patrones) {
    const m = base.match(re);
    if (!m) continue;
    const titulo = base.slice(0, m.index).replace(/[\s-]+$/, '').trim();
    const clave = claveTexto(titulo).replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();
    if ((clave.match(/[a-z]/g) || []).length < 4) continue;   // «04.avi», «E01.mkv»: sin título no hay grupo
    return { clave, titulo, numero: num(m), parte: parte && RE_MARCA_PARTE.test(m[1] || '') || /(of\s?|\dl|sur\s?)\d/i.test(m[0]) };
  }
  return null;
}

/**
 * Agrupa vídeos sueltos del mismo nivel. `videos` = [{ n, b }]. Devuelve
 *   { grupos: [{ titulo, miembros:[{n,b}], numeros:number[], partes:boolean }], solos: [{n,b}] }
 */
export function agruparVideosSueltos(videos) {
  const porClave = new Map();
  for (const v of videos) {
    const c = capituloDeNombre(v.n);
    if (!c) continue;
    if (!porClave.has(c.clave)) porClave.set(c.clave, []);
    porClave.get(c.clave).push({ v, c });
  }
  const enGrupo = new Set();
  const grupos = [];
  for (const lista of porClave.values()) {
    const numeros = [...new Set(lista.map((x) => x.c.numero))];
    if (lista.length < 2 || numeros.length < 2) continue;   // un solo número: copias o una obra, no un grupo
    lista.forEach((x) => enGrupo.add(x.v.n));
    grupos.push({
      titulo: lista[0].c.titulo,
      miembros: lista.map((x) => x.v).sort((a, b) => a.n.localeCompare(b.n, 'es', { numeric: true })),
      numeros: numeros.sort((a, b) => a - b),
      partes: lista.some((x) => x.c.parte),
    });
  }
  return { grupos, solos: videos.filter((v) => !enGrupo.has(v.n)) };
}
