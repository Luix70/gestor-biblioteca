// Parser de nombres de archivo. Distingue:
//   - libros: "Título - Autor1- Autor2"  → autores
//   - revistas fechadas: "Título - <Mes>-<Mes> <Año>" → año_edicion + idioma (NO son autores)
//   - el nombre ES un ISBN (p. ej. "0071769234.pdf") → identificador, NO título

import { validarISBN } from './identificadores.js';
import { arxivDeTitulo } from './arxiv-id.js';

// Extensiones de ficheros de maquetación/composición/fuente que delatan un título-artefacto: el
// productor del PDF grabó como "Title" el nombre del fichero fuente (TeX/DVI, InDesign, Quark,
// Word…) en vez del título real. Caso real: "C:\TARANTOLABOOK.DVI" (Creator: DVIPSONE).
const EXT_ARTEFACTO = /\.(dvi|tex|aux|log|toc|idx|indd|idml|qx[dpb]|pmd|fm|cdr|ai|psd|docx?|rtf|odt|sxw|wpd|pages|pub|p65|ppt x?|key|sla)$/i;

/**
 * ¿El "título" es en realidad un ARTEFACTO del productor (ruta/nombre de fichero fuente, "Microsoft
 * Word - …", "untitled"…) y NO un título real? Conservador: solo señales inequívocas, para no
 * descartar títulos legítimos. Quien lo detecta debe caer al nombre de archivo o a la autoridad.
 */
export function esTituloArtefacto(s) {
    const t = String(s || '').trim();
    if (!t) return false;
    if (EXT_ARTEFACTO.test(t)) return true;                         // termina en extensión de fichero fuente
    if (/\.(pdf|epub|mobi|azw3|fb2|djvu|cbr|cbz|cb7)$/i.test(t)) return true; // el "título" es un nombre de fichero (p. ej. "jan09-1.pdf")
    // Libros en HTML (15-nov): el <title> de la página de entrada era el nombre de la página («contents.htm») o el de
    // un listado de directorio de un servidor web («Index of /reference/academic/0849320690/»), de una copia con wget.
    if (/^[\w.-]+\.(html?|xhtml|php|aspx?)$/i.test(t)) return true;
    if (/^index of\s+\//i.test(t)) return true;
    if (/[\\]/.test(t)) return true;                                // contiene barra invertida → es una ruta
    if (/^[a-z]:[\\/]?/i.test(t) && /\.[a-z0-9]{2,4}$/i.test(t)) return true; // "C:…algo.ext" (ruta Windows)
    // "Microsoft Word - documento1": la marca del programa seguida de un GUION y el nombre del fichero. Sin el guion
    // es un libro sobre el programa («Microsoft Word 2013 For Dummies» se marcaba como artefacto: medido el 30-sep).
    if (/^microsoft\s+(word|powerpoint|excel|publisher|frontpage)\s*[-–—:]/i.test(t)) return true;
    if (/^(untitled|sin\s*t[íi]tulo|documento?\s*\d*|document\s*\d+|presentaci[óo]n\s*\d*)$/i.test(t)) return true;
    // Relleno de plantilla del conversor (27-dic: el AZW3 de «Evergreen Ash», Abram, llegó con título «PLACEHOLDER»).
    if (/^(?:placeholder|title\s+placeholder|placeholder\s+title|lorem\s+ipsum.*|tbd|tba)$/i.test(t)) return true;
    // Marcadores de plantilla o de sección grabados como título (log del 30-sep: «Unknown», «Title», «test»,
    // «Frontmatter»): nadie titula así un libro, y si lo hiciera la autoridad devolvería ese mismo título.
    if (/^(unknown|title|titulo|título|test|front\s?matter|no\s+title|sin\s+nombre|subject)$/i.test(t)) return true;
    // «No hay dato» escrito como texto («none», «null», «N/A»…). Una colección de 46 clásicos en EPUB (5-dic,
    // «Bb_T-B_N») traía `<dc:title>none</dc:title>`: el título del nombre del fichero no llegaba a usarse,
    // `motor-catalogo·sanearValoresDeTexto` quitaba luego «none» como vacío y Mongo rechazaba la ficha sin título.
    if (/^(null|undefined|none|nan|n\/a|n\.a\.|-)$/i.test(t)) return true;
    // Marca de agua de una web de DESCARGAS de revistas grabada como título del PDF: un dominio suelto
    // («downmagaz.com») o sus lemas («Storemags - Free Magazines for all», «Fantamag.com & Storemags.com - Magazines
    // for all»). 5-oct: muchos números de «easy cook» y de «Popular Photography» se titulaban así.
    if (/^[\w-]+(\.[\w-]+)*\.(com|net|org|info|ru|to|se|cc|me|io|xyz|club|top|biz)$/i.test(t)) return true;
    if (/\b(downmagaz|storemags?|fantamag|magzus|avxhome|avaxhome|magazinelib|freemagazines?|pdfmagazines?)\b/i.test(t)) return true;
    if (/\bmagazines?\s+for\s+(all|ipad)\b|\bdownload\s+back\s+issues\b|\bfree\s+(pdf\s+)?magazines?\b/i.test(t)) return true;
    // Otro campo del info-dict del PDF en el sitio del título: «CreationDate: Sun Jan 22 06:58:33 2006», «Keywords: …».
    if (/^\s*(creationdate|moddate|keywords|author|title)\s*:/i.test(t)) return true;
    // Identificador de Amazon (ASIN) con la coletilla de sus ebooks: «B000OVLIPQ EBOK».
    if (/^B0[0-9A-Z]{8}(\s+EBOK)?$/i.test(t) || /\sEBOK$/.test(t)) return true;
    // Genéricos de CONVERSORES/ESCÁNERES grabados como título: "DjVu Document" (export de DjVuLibre),
    // "Untitled Document" (LibreOffice/OpenOffice), "Scanned Document"/"Scan", "PDF Document", "Adobe Acrobat
    // Document"… No es un título real: solo la palabra genérica (document/scan), con 0-2 palabras de
    // formato/herramienta delante → hay que caer a la autoridad por ISBN. Caso real: 6a9a71ff… ("DjVu Document"
    // con ISBN del CIP → el Fichero da "Introducing Aesthetics"). Los títulos reales con esas palabras no casan:
    // requieren coincidir la cadena ENTERA y las palabras previas han de estar en la lista blanca ("Government
    // Document Sourcebook", "The Great Document" → false).
    if (/^(?:(?:dj?vu|pdf|e?pub|mobi|azw3?|word|scanned?|adobe|acrobat|foxit|nitro|calibre|ghostscript|kindle|nuance|abbyy|finereader|new|untitled)\s+){0,2}(?:document|documento|scan|escaneo)\s*\d*$/i.test(t)) return true;
    // "New Page N" / "Untitled Page" / "Page N" / "Página N": página por defecto de editores HTML
    // (FrontPage/Mobipocket…) grabada como título. Caso real de una ingesta masiva: «New Page 12».
    if (/^(new\s+page|untitled\s+page|page|p[áa]gina)\s*\d*$/i.test(t)) return true;
    // Cabecera de correo/mensaje colada como título ("Subject: Ebooks from TeAM YYePG", "From: …"). Un título
    // real no empieza por un campo de email.
    if (/^\s*(subject|from|sender|to|date|sent|reply-to)\s*:/i.test(t)) return true;
    // Marca de grupos de "scene"/pirateo de ebooks incrustada en los metadatos (no es un título): TeAM YYePG,
    // DDU, "ebooks from …". Casos reales de una ingesta masiva.
    if (/\byyepg\b|team\s+(?:yyepg|ddu)|ebooks?\s+from\b/i.test(t)) return true;
    // "<algo> FM/DVI/TEX/INDD…": el productor grabó el nombre del fichero FUENTE (FrameMaker .fm, TeX .dvi/.tex,
    // InDesign .indd) con la extensión separada por un espacio. Caso real: «Hawking FM». Cae a la autoridad/nombre.
    if (/^[\w.'-]+\s+(fm|dvi|tex|indd|idml|qx[dpb]|p65|sla|pmd)$/i.test(t)) return true;
    // Variante con la extensión de maquetación PEGADA POR UN PUNTO y, a veces, un nº de página/instancia detrás:
    // «TT-Ven_001-TitlePage.qxd 1» (QuarkXPress), «cap03.indd 2». Es el nombre del fichero FUENTE, no un título.
    // Caso real: la guía «DK Eyewitness Top 10 Venice», mal catalogada por ese título + un ISBN equivocado.
    if (/\.(dvi|tex|indd|idml|qx[dpb]|p65|sla|pmd|fm)(?:\s+\d{1,4})?\s*$/i.test(t)) return true;
    if (/https?:\/\//i.test(t)) return true;                        // un título no lleva una URL → artefacto
    // DOI como "título": los ficheros de Springer/editoriales se descargan con su DOI por nombre
    // («10.1007@978-3-319-38992-9», «10.1007/978-…», o URL-codificado «10.1007%40978-…»). Un DOI NO es un
    // título — hay que caer al Fichero/APIs por su ISBN (que va DENTRO del DOI). Caso real de este proyecto.
    if (/^10\.\d{3,}\s*[/@%]/.test(t)) return true;                 // DOI (10.<registrante>/… o @/%40)
    // La MARCA LATERAL de arXiv («arXiv:hep-th/9912205 v3   23 Aug 2005») o un identificador arXiv suelto
    // («math.CO/9902004»): 49 preprints se titularon así y la fecha de la marca los hizo pasar por revistas (10-nov).
    // El título lo da arXiv por ese identificador (buscador-arxiv).
    if (arxivDeTitulo(t)) return true;
    // El "título" es en realidad un ISBN con poco más (caso real de metadatos MOBI/AZW: alguien grabó el
    // ISBN del nombre como título, p. ej. «0393333590 (N)»). Un título real no es un ISBN → al ISBN/APIs.
    {
        const digitos = (t.match(/\d/g) || []).length;
        const letras = (t.match(/[a-záéíóúñü]/gi) || []).length;
        if (digitos >= 9 && letras <= 2 && /\d{9,13}/.test(t.replace(/[\s\-–—]/g, ''))) return true;
    }
    // El "título" EMPIEZA por un ISBN/id numérico largo (10-13 cifras) pegado por _/-/./espacio a un
    // fragmento del nombre de fichero («1568814739_Interactiverj», «9780470040010-title»): salió del NOMBRE,
    // no del contenido → hay que caer a la autoridad por ISBN. (Caso real de una lectura a fondo.)
    if (/^\d{9,13}[\s_.\-]/.test(t)) return true;
    // El "título" es un NOMBRE DE FICHERO: palabras.unidas.por.puntos SIN espacios (≥3 segmentos), típico de
    // un release («Oxford.Descartes.And.The.Puzzle.Of.Sensory.Representation»). No es un título → a la autoridad.
    if (!/\s/.test(t) && /^\S+(?:\.\S+){2,}$/.test(t)) return true;
    // Prefijo de campo del info-dict del PDF grabado como título: "Creator: …", "Producer: …".
    // Un título real NO empieza así. Caso real: "Creator:        Adobe InDesign CC 2014 (Windows)".
    if (/^\s*(?:creator|producer|created\s+by)\s*[:_]/i.test(t)) return true;
    // Marca del PRODUCTOR del PDF grabada como "título" (no es un título): herramientas de creación/
    // reparación/conversión. Casos reales: "Creator_ Advanced PDF Repair at http://www.datanumen.com/apdfr/",
    // "Creator_ PScript5.dll Version 5.2.2", "Adobe InDesign CC 2014", "Adobe Acrobat Pro 10.1.8".
    if (/\b(advanced\s+pdf\s+repair|datanumen|pscript\d?\.dll|acrobat\s+distiller|ghostscript|quartz\s*pdf|pdfcreator|primopdf|nitro\s*pro|dvipsone|dvips|pdftex|xetex|miktex|tex\s+output|aspose|itext|prince\s*xml|apache\s+fop|quark\s*xpress|calibre|wkhtmltopdf)\b/i.test(t)) return true;
    // Los programas de Adobe y Word son también TEMA de libros («Adobe InDesign CC Classroom in a Book», «Adobe
    // Photoshop: A Complete Course…», que el 30-sep se trataban como artefacto y cedían su título). Solo es la marca
    // del productor cuando el texto ENTERO es programa + versión: «Adobe InDesign CC 2014 (Windows)», «Adobe Acrobat
    // Pro 10.1.8», «Microsoft® Office Word 2007».
    if (/^adobe\s+(indesign|acrobat|photoshop|illustrator|pagemaker|framemaker|distiller)(\s+(cc|cs\d*|pro|dc|standard|reader|elements))*(\s+[\d.]+)?(\s*\((windows|macintosh|mac)\))?$/i.test(t)) return true;
    // …o cuando lleva lo que un título de libro no lleva: versión con decimales, «plug-in», el sistema entre paréntesis.
    if (/^adobe\s+(indesign|acrobat|photoshop|illustrator|pagemaker|framemaker|distiller)\b/i.test(t)
        && /\d+\.\d+|plug-?in|\((windows|macintosh|mac)\)/i.test(t)) return true;
    if (/^microsoft®?\s+office\s+word(\s+\d{4})?$/i.test(t)) return true;
    return false;
}

/**
 * TÍTULO DE ÚLTIMO RECURSO a partir del NOMBRE DE FICHERO, quitándole los puntos.
 *
 * `esTituloArtefacto` marca como artefacto un nombre de *release* con puntos («McGraw.Hill,.Calculus.
 * Demystified.(2003)»), y hace bien: as-is no es un título, hay que resolverlo por ISBN. Pero cuando la
 * autoridad NO resuelve (un escaneo sin ISBN, o un ISBN que se descartó), ese nombre era lo único que
 * había y el libro —perfectamente legible— acababa en Cuarentena. La clave: un nombre de puntos, quitados
 * los puntos, SÍ es un título válido («McGraw Hill, Calculus Demystified (2003)»). Esta función lo
 * des-puntúa y lo devuelve SOLO si el resultado ya no es un artefacto (un watermark de productor o un DOI
 * lo siguen siendo tras des-puntuar → devuelve null y el fichero va a Cuarentena, como debe).
 *
 * @returns {string|null} un título usable (provisional, `pendiente`), o null si el nombre no da para uno.
 */
export function tituloDesdeNombre(nombreArchivo) {
    const base = String(nombreArchivo || '').replace(/\.[^.]+$/, '');
    if (!base.trim()) return null;
    if (validarISBN(base.replace(/[^0-9Xx]/g, ''))) return null;         // el nombre ES un ISBN, no un título
    const limpio = base.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!limpio || esTituloArtefacto(limpio)) return null;              // sigue siendo artefacto tras des-puntuar
    if ((limpio.match(/[a-záéíóúñü]/gi) || []).length < 3) return null; // sin apenas letras → no es un título
    return limpio;
}

/**
 * TÍTULO de un nombre de fichero con el patrón de los lotes de editoriales universitarias:
 *   «<ISBN>.<Editorial>.<Título_con_guiones_bajos>.<Autor>.<Mes>.<Año>.pdf»
 *   9780226063812.UChicagoPress.Patient_Zero_and_the_Making_of_the_AIDS_Epidemic.Richard_A._McKay.Nov.2017.pdf
 * Medido el 30-sep: 60 documentos conservaban ese nombre entero como título porque ninguna autoridad tenía su ISBN
 * (libros de 2017 en adelante). El tercer tramo ES el título: mejor eso que el nombre del fichero.
 * En estos nombres «_ » sustituye a «: » («Jane Austen's Names_ Riddles, Persons…»).
 * @returns {string|null} el título, o null si el nombre no sigue el patrón
 */
export function tituloDeNombreDeLote(nombreArchivo) {
    const base = String(nombreArchivo || '').replace(/\.(pdf|epub|mobi|azw3?|djvu)$/i, '');
    const m = base.match(/^(?:97[89]\d{10}|\d{9}[\dXx])\.([^.]+)\.(.+)$/);
    if (!m) return null;
    // El título acaba en el primer punto (tras él van el autor y la fecha). Un «..» es un autor vacío.
    const tramo = m[2].split('.')[0];
    const titulo = tramo.replace(/_ /g, ': ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    if (titulo.length < 4 || (titulo.match(/\p{L}/gu) || []).length < 3) return null;
    return esTituloArtefacto(titulo) ? null : titulo;
}

// Cuentas de usuario y plantillas que los programas escriben como «Author» (ver esAutorArtefacto). Sin acentos.
const RE_AUTOR_CUENTA = new RegExp('^(?:'
    + 'administrator|administrador(?:a)?|administrateur|amministratore|admin|sysadmin'
    + '|user|usuario|utilisateur|benutzer|owner|propietario|guest|invitado|customer|cliente|valued customer'
    + '|registered user|authorised user|authorized user|microsoft office user|usuario de microsoft office|usuario de windows'
    + '|windows user|test|testing|prueba|default|predeterminado|someauthor|some author|author|autor|auteur|writer|writing'
    + '|your name|tu nombre|name|nombre|apellidos?,? nombres?|nombre apellidos?|nombre del autor|author name'
    + '|pc|hp|dell|lenovo|toshiba|asus|acer|compaq|microsoft|windows|office|scanner|escaner|scan|ocr'
    + ')(?:\\s*\\d+)?$', 'i');

/**
 * ¿Es la CUENTA del ordenador o una plantilla («Administrator», «Usuario de Windows», «Owner», «test», «Unknown»,
 * «Apellidos, Nombres», «user@HOST») o texto mal descodificado (cirílico leído como latín: «4<8=8AB@0B>@» =
 * «Администратор»)? Lo escribe el programa en el campo Author. Medido 23-dic: ~1.000 libros (Unknown ×116,
 * Administrator ×90, Default ×28, test ×25…). Más estrecha que `esAutorArtefacto`: es la que usa la reparación.
 */
export function esAutorCuenta(s) {
    const t = String(s || '').trim();
    if (!t) return false;
    if (/^(null|undefined|none|nan|n\/a|n\.a\.|unknown|desconocido)$/i.test(t)) return true;
    if (RE_AUTOR_CUENTA.test(t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) return true;
    if (/^[^\s@]+@[^\s@]+$/.test(t)) return true;                  // usuario@EQUIPO («Administrator@LG», «toni@TONI»)
    // Ningún nombre lleva estos signos. (No «`», «*», «~», «=», «$», «\»: salen en nombres reales mal escritos —
    // «Martin O`Brien», «Pivka, Otto von /**/ Roffe, Michael», «Mason $h Matthew T.»—, que no se deben perder.)
    if (/[<>{}|^]/.test(t)) return true;
    return false;
}

/**
 * ¿El campo "autor" del info-dict del PDF es en realidad un metadato de PRODUCCIÓN (crédito de
 * composición tipográfica con fecha/hora, nombre de herramienta) y NO un autor real? Caso real:
 * "Pat Hufnagle (Sherman Typography) 893 1998 May 29 10:37:50". Conservador: solo señales claras.
 */
export function esAutorArtefacto(s) {
    const t = String(s || '').trim();
    if (!t) return false;
    if (/\d{1,2}:\d{2}/.test(t)) return true; // lleva una hora (HH:MM[:SS]) → sello de build
    // Prefijo de campo del info-dict del PDF grabado como "autor": "Creator: …", "Producer: …", "Created by:".
    // Un autor real NO empieza así. Caso real: el campo /Creator del PDF acabó como autor «Creator:».
    if (/^\s*(?:creator|producer|created\s+by|application)\s*[:_]/i.test(t)) return true;
    // «No hay dato» escrito como texto (`opf:file-as="none"` de un EPUB sin autor, 5-dic): no es una persona.
    if (/^(null|undefined|none|nan|n\/a|n\.a\.|unknown|desconocido)$/i.test(t)) return true;
    // La CUENTA del ordenador donde se hizo el PDF/EPUB («Administrator», «Usuario de Windows», «Owner», «test»…) o la
    // plantilla sin rellenar («Apellidos, Nombres», «someAuthor»): el campo Author lo rellena el programa con eso.
    // Medido 23-dic: ~970 libros con un autor así (Administrator ×29, test ×17, Administrador ×12, Default ×10…).
    if (esAutorCuenta(t)) return true;
    if (/\b(typesett|typograph|composici[óo]n|compositor|dvips|distiller|quark|indesign|pdftex|latex|acrobat|ghostscript|framemaker|pscript\d?\.dll|datanumen|advanced\s+pdf\s+repair|pdfcreator|wkhtmltopdf|calibre|aspose|itext)\b/i.test(t)) return true;
    // Trozos del NOMBRE DE ARCHIVO que NO son un autor (nombres tipo "ISBN - {avaxhome.ws} - 2013-11-09"):
    // OJO: con \p{…}, no \W (que en JS es «todo lo que no es a-z0-9_»: tomaba por artefacto a 枢やな, 天野喜孝…).
    if (/^[\d\p{P}\p{S}\s]+$/u.test(t)) return true;             // solo dígitos/puntuación: "2013", "11", "09", "-"
    if (/^(?:19|20)\d{2}$/.test(t)) return true;                 // un año suelto
    if (/^\{.*\}$/.test(t)) return true;                         // marca de agua entre llaves: "{avaxhome.ws}"
    if (/(?:^|\b)(?:www\.|https?:\/\/)/i.test(t)) return true;   // URL / web
    if (/\.(?:ws|com|net|org|se|ru|io|co|info|to|cc|me|onion)\b/i.test(t)) return true; // dominio: "avaxhome.ws"
    // Una FRASE del texto capturada como "autor" (no un nombre): lleva palabras funcionales de PROSA que un
    // nombre nunca contiene, o es larguísima. Un nombre real es corto ("Apellido, Nombre [Medio]"). Caso real:
    // "There are even a few exercises for you, but they are so subtly presented that" (para ISBN 9780470040010).
    // OJO: una LISTA de varios autores unida por «&» o «;» ("Anderson, Poul & Asimov, Isaac & Gardner, Martin")
    // NO es prosa aunque sea larga → NO se marca (es multi-autor sin dividir, no basura).
    const esListaAutores = /[&;]/.test(t) || / y \b/i.test(t);
    if (!esListaAutores) {
        const palabras = t.split(/\s+/).filter(Boolean);
        if (palabras.length > 7) return true;                    // ningún NOMBRE (individual) tiene >7 palabras
        // Palabras inequívocas de PROSA (verbos/pronombres/conjunciones que no aparecen en un nombre, ni personal
        // ni corporativo). Se EXCLUYEN a propósito the/and/for/of/to (salen en autores corporativos: "University
        // of X", "Institute of Physics") y so (apellido coreano/chino).
        // En MINÚSCULAS (sin /i): en prosa van en minúscula; con mayúscula son nombres («Moore, Will H.», «Hervé This»,
        // «Wilfried van der Will» se marcaban como artefacto, 7-oct).
        if (palabras.length >= 3 && /\b(you|your|they|we|are|were|was|is|been|have|has|had|will|would|but|because|when|while|which|that|this|there|here|not|with|from)\b/.test(t)) return true;
    }
    return false;
}

const MESES = {
    fr: ['janvier', 'février', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'aout', 'septembre', 'octobre', 'novembre', 'décembre', 'decembre', 'janv', 'févr', 'fevr', 'avr', 'juil', 'sept', 'oct', 'nov', 'déc'],
    es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre', 'ene', 'feb', 'abr', 'ago', 'dic'],
    en: ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'jan', 'apr', 'jun', 'jul', 'aug', 'sept', 'dec'],
};

// Nombre (o abreviatura, es/en/fr) de mes → número 1..12. Cubre TODAS las entradas de MESES más las
// formas plenas, para recuperar el MES de una revista fechada por nombre ("octubre 2015" → 10) — antes
// se perdía y dejaba el número de revista sin fecha completa. Exportado para los helpers de revistas.
export const MES_NUM = {
    enero: 1, ene: 1, january: 1, jan: 1, janvier: 1, janv: 1,
    febrero: 2, feb: 2, february: 2, 'février': 2, fevrier: 2, 'févr': 2, fevr: 2,
    marzo: 3, march: 3, mars: 3,
    abril: 4, abr: 4, april: 4, apr: 4, avril: 4, avr: 4,
    mayo: 5, may: 5, mai: 5,
    junio: 6, jun: 6, june: 6, juin: 6,
    julio: 7, jul: 7, july: 7, juillet: 7, juil: 7,
    agosto: 8, ago: 8, august: 8, aug: 8, 'août': 8, aout: 8,
    septiembre: 9, sep: 9, sept: 9, september: 9, septembre: 9,
    octubre: 10, oct: 10, october: 10, octobre: 10,
    noviembre: 11, nov: 11, november: 11, novembre: 11,
    diciembre: 12, dic: 12, december: 12, dec: 12, 'décembre': 12, decembre: 12, 'déc': 12,
};
/** Nombre/abreviatura de mes → número 1..12, o null si no se reconoce. */
export const mesANumero = (s) => (s ? (MES_NUM[String(s).toLowerCase()] ?? null) : null);

/**
 * Extrae editorial/colección de los corchetes iniciales al estilo ePubLibre/Lectulandia y
 * detecta la firma del formato:
 *   "[Catedra] [Letras Universales 10] Autor - Título [8092] (r1.0)"
 *   "[Ancora _ Delfin 467] Autor - Título [71431] (r1.0)"
 *   "Autor - Título [612] (r2.7)"
 * El corchete que ACABA en un número (árabe o romano en mayúsculas) es la colección + su
 * volumen; un corchete previo SIN número es la editorial. El " _ " se interpreta como " & ".
 *
 * @returns { coleccion_nombre, coleccion_numero, editorial, resto, esEpl } — resto = base sin
 *          los corchetes de cabecera ni la coletilla final "[id] (rX.X)"; esEpl = true si se
 *          reconoce el formato ePubLibre (orden Autor - Título).
 */
function extraerColeccion(base) {
    const out = { coleccion_nombre: null, coleccion_numero: null, editorial: null, resto: base, esEpl: false };

    // Firma ePubLibre/Lectulandia: marca de revisión final "(rX.X)" (con o sin "[idEPL]" delante).
    // La revisión puede llevar el nick de quien la hizo («(r1.0 diegoan)», «(r1.2 EPL)») y detrás la lengua («[EN]»):
    // sin reconocerlo, «Zizek, Slavoj - Contragolpe absoluto [66904] (r1.0 diegoan)» caía en la regla genérica
    // (título - autor) y el libro se llamaba «Zizek, Slavoj» (medido 22-dic: miles de fichas así).
    const revMarker = new RegExp(String.raw`\s*(?:\[\d+\]\s*)?\(r\d+(?:\.\d+)*(?:\s+[^()]{1,30})?\)(?:\s*\[[A-Za-z]{2,3}\])?\s*$`, 'i');
    let resto = base;
    let firmaRev = false;
    if (revMarker.test(resto)) { firmaRev = true; resto = resto.replace(revMarker, '').trim(); }

    // Corchetes de cabecera.
    const cabecera = resto.match(/^(\s*\[[^\]]+\]\s*)+/);
    if (cabecera) {
        const corchetes = cabecera[0].match(/\[[^\]]+\]/g).map(b => b.slice(1, -1).trim());
        resto = resto.slice(cabecera[0].length).trim();
        for (const c of corchetes) {
            const limpio = c.replace(/\s+_\s+/g, ' & ').trim();
            // Número final: dígitos (1-4) o numeral romano en MAYÚSCULAS (evita falsos positivos).
            const m = limpio.match(/^(.*\S)\s+(\d{1,4}|[IVXLCDM]{1,7})$/);
            if (m) { out.coleccion_nombre = m[1].trim(); out.coleccion_numero = m[2]; }
            else if (!out.editorial) out.editorial = limpio; // corchete sin número → editorial
        }
    }

    // Es ePubLibre si hay marca de revisión o un corchete de colección con volumen (señal
    // fuerte). Un simple "[2023]" no basta (no produce coleccion_nombre) → no se confunde.
    out.esEpl = firmaRev || out.coleccion_nombre != null;

    // Si es ePubLibre, retira también un "[idEPL]" final que hubiera quedado sin (rX.X).
    if (out.esEpl) resto = resto.replace(/\s*\[\d+\]\s*$/, '').trim();

    out.resto = resto;
    return out;
}

// Pie de imprenta al final: «(Springer, 2008)», «(Wiley 2008)», con una marca de grupo detrás («… (Wiley, 2008) WW»).
const RE_PIE_IMPRENTA = new RegExp(String.raw`^(.*?)\s*\(([^()]{2,80}?),?\s+((?:1[5-9]|20)\d{2})\)\s*(?:[A-Z]{1,4})?\s*$`);
// Una INICIAL («I. Klotz», «Joe R. Smith»): firma de persona.
const RE_INICIAL = new RegExp(String.raw`(^|\s)\p{Lu}\.(\s|$)`, 'u');
// Un apellido suelto («Rosen», «García-Márquez»).
const RE_APELLIDO = new RegExp(String.raw`^\p{Lu}[\p{L}'’-]+$`, 'u');
// Palabras que delatan un TÍTULO, no un nombre de persona.
const RE_PALABRA_DE_TITULO = /\b(the|of|and|for|to|in|on|an?|el|la|los|las|de|del|y|en|una?|introduction|guide|handbook|theory|principles|methods|edition|ed)\b/i;

/** ¿El segmento parece una lista de personas? («I. Klotz, R. Rosenberg», «Rosen», «Smith & Jones»). */
function parecenAutores(segmento) {
    const s = String(segmento || '').trim();
    if (!s || s.length > 120 || RE_PALABRA_DE_TITULO.test(s)) return false;
    if (RE_INICIAL.test(s) || RE_APELLIDO.test(s)) return true;
    // Varias personas separadas por coma, «&» o «and»/«y», cada una de 2-3 palabras con mayúscula.
    const personas = s.split(/\s*(?:,|&|\band\b|\by\b)\s*/).filter(Boolean);
    return personas.length >= 2 && personas.every((p) => /^(\p{Lu}[\p{L}'’.-]*\s?){1,3}$/u.test(p.trim()));
}

// ── ¿De qué lado del « - » van los autores? ────────────────────────────────────────────────────────────────
// Partículas de apellido que van en minúscula dentro de un nombre («Lloyd de Beer», «Ludwig van Beethoven»).
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'van', 'von', 'der', 'den', 'da', 'das', 'do', 'dos', 'di', 'du', 'le', 'y', 'e', 'bin', 'ibn', 'al', 'el', 'ten', 'ter', 'st', 'jr', 'sr']);
// Una palabra de nombre propio: mayúscula inicial (con apóstrofo/guion: «O'Brien», «Saint-Exupéry», «al-Bāʿūniyyah»),
// una inicial («E.», «J», «Ch.») o una partícula.
const esPalabraDeNombre = (w) => PARTICULAS.has(w.toLowerCase().replace(/\.$/, ''))
    || /^(?:al-|el-|ibn-)?[\p{Lu}ʿʾ][\p{L}\p{M}'’ʿʾ.-]*$/u.test(w);
// El «_» de algunos paquetes sustituye a la coma o al punto que el sistema de ficheros no admitía: «Clancy_ Tom» =
// «Clancy, Tom»; «Lovecraft_ H. P_» = «Lovecraft, H. P.».
const sinGuionBajo = (t) => String(t || '').replace(/_\s/g, ', ').replace(/_$/, '.');
// Palabras que no forman parte de un nombre de persona (delatan un título): «Odyssey, The», «…, Sixth Edition».
const RE_NO_ES_NOMBRE = /^(?:the|of|and|for|to|in|on|an?|introduction|guide|handbook|theory|principles|methods|history|edition|volume|vol|part|book|series|tomo|libro|pages)$/i;
// Un nombre no empieza por artículo («Los Dientes Del Tigre I», «La casa…»).
const RE_ARTICULO_INICIAL = /^(?:el|la|los|las|le|les|il|lo|the|a|an|der|die|das)$/i;
// Una persona: 2-5 palabras de nombre, al menos dos con mayúscula, ninguna palabra delatora de título.
function esPersona(texto) {
    const t = String(texto || '').trim().replace(/\s+/g, ' ');
    if (!t || /\d/.test(t)) return false;
    const w = t.split(' ');
    if (w.length < 2 || w.length > 5 || !w.every(esPalabraDeNombre) || RE_ARTICULO_INICIAL.test(w[0])) return false;
    if (w.filter((x) => /^\p{Lu}/u.test(x)).length < 2) return false;
    return !w.some((x) => RE_NO_ES_NOMBRE.test(x));
}
// «Apellido, Nombre» («Gardner, Martin», «Castillo de la Cuesta, Rafael del», «Tiptree Jr., James»).
function esApellidoNombre(texto) {
    const m = String(texto || '').trim().match(/^([^,]{2,40}),\s*([^,]{1,40})$/);
    if (!m) return false;
    const ape = m[1].trim().split(/\s+/), nom = m[2].trim().split(/\s+/);
    const todas = [...ape, ...nom];
    // El apellido: 1-2 palabras sin contar partículas («Castillo de la Cuesta», «Tiptree Jr.»); con 3 era un título
    // («Beginning Web Development, Silverlight», «Calculus Without Limits, Almost»).
    const sinParticulas = ape.filter((w) => !PARTICULAS.has(w.toLowerCase().replace(/\.$/, '')));
    if (sinParticulas.length > 2) return false;
    // El nombre de pila: como mucho 2 palabras plenas (las iniciales no cuentan: «Mark P. O.»), y nunca un genitivo.
    // Con 3 era un título: «Master Math, Solving Word Problems - Immergut», «Black Holes and Time Warps, Einstein's
    // Outrageous Legacy - Thorne» (23-dic: se leían al revés, con el título como autor).
    if (nom.filter((w) => !/\./.test(w) && !/^\p{Lu}$/u.test(w)).length > 2) return false;
    if (todas.some((w) => /['’]s$/i.test(w))) return false;
    return ape.length <= 4 && nom.length <= 4 && todas.every(esPalabraDeNombre) && !todas.some((x) => RE_NO_ES_NOMBRE.test(x))
        && !RE_ARTICULO_INICIAL.test(ape[0]) && /^\p{Lu}/u.test(ape[0]) && /^\p{Lu}/u.test(nom[0]);
}
/**
 * Fuerza con la que un segmento parece AUTOR(ES): 3 = inequívoco (una inicial, «Apellido, Nombre», «Et Al»),
 * 2 = lista de personas sin iniciales («Stephen Hodkinson, Anton Powell»: también podría ser «Data Science and Big
 * Data»), 1 = una persona de 2-5 palabras («Henry Chadwick»: lo mismo podría ser «Machine Learning»), 0 = no.
 */
function fuerzaDeAutores(segmento) {
    // Sin paréntesis ni corchetes («(2003)», «[Retail]»): no dicen de qué lado va la persona. «Clancy_ Tom»: el «_» es
    // la coma que el sistema de ficheros no admitía en algunos paquetes («Apellido_ Nombre»).
    const s = sinGuionBajo(String(segmento || '').replace(/\s*[[(][^\])]*[\])]/g, ' ')).trim().replace(/\s+/g, ' ');
    if (!s || s.length > 160 || /\d/.test(s)) return 0;
    if (/\bet\.?\s*al\.?$/i.test(s)) return 3;
    // Varias personas: «A & B», «A; B», «A and B», «A, B, C» (cada una persona o «Apellido, Nombre»).
    // «and»/«y» solo separan personas si además hay comas o «&» («A, B and C»): sin ellas, «Solar PV and Wind Energy
    // Conversion Systems» o «Nervous System and Sensory Organs» pasaban por dos personas.
    const conListaClara = /[,&;]/.test(s);
    const porY = s.split(conListaClara ? /\s*(?:&|;|\band\b|\by\b)\s*/ : /\s*(?:&|;)\s*/).filter(Boolean);
    const unidades = porY.flatMap((p) => (esApellidoNombre(p) ? [p] : p.split(/\s*,\s*/)));
    const todasPersonas = unidades.every((u) => esPersona(u) || esApellidoNombre(u));
    if (!todasPersonas) return 0;
    if (unidades.some(esApellidoNombre)) return 3;
    if (RE_INICIAL.test(s) || /\s\p{Lu}$/u.test(s) || /^\p{Lu}\s/u.test(s)) return 3;   // «Alan E. Bernstein», «Dales G»
    return unidades.length >= 2 ? 2 : 1;
}
/** ¿El segmento tiene forma de TÍTULO? («East and West. The Making…», «The Jesuits [Retail]», 4+ palabras.) */
function formaDeTitulo(segmento) {
    const s = String(segmento || '').trim();
    if (/[[(](?:retail|ebook|scan|ocr)[\])]/i.test(s)) return true;
    if (/\p{Ll}[.?!]\s+\p{Lu}/u.test(s) || /:\s*\p{Lu}/u.test(s)) return true;   // título. Subtítulo / título: subtítulo
    if (/^(?:the|a|an|el|la|los|las|le|les|il|der|die|das)\s/i.test(s)) return true;
    return s.replace(/[[(][^\])]*[\])]/g, ' ').trim().split(/\s+/).length >= 4;
}
/**
 * Con «A - B», ¿los autores van en A (`'primero'`) o no se sabe (null → la regla genérica, título - autor)? Solo se
 * invierte con una señal clara, y cuanto más dudoso es A como persona, más clara tiene que ser B como título:
 *   · A inequívoco (inicial, «Apellido, Nombre», «Et Al») y B sin forma de persona;
 *   · A lista de personas y B con forma de título (no «Data Science and Big Data Analy - Nieizv_»);
 *   · A una sola persona solo con «A - B» (un único guion) y B con señal FUERTE de título de este formato: la marca
 *     [Retail]/(Retail) o «Título. Subtítulo» («Henry Chadwick - East and West. The Making…»). Así
 *     «Mobile Communications Engineering - Theory and Applications» o «Introductory Computational Physics -
 *     A. Klein…» siguen siendo título - lo demás.
 * Medido el 22-dic contra los autores guardados de 40.899 nombres «A - B» (ver CLAUDE.md).
 */
export function ladoDeAutores(a, b) {
    const fa = fuerzaDeAutores(a), fb = fuerzaDeAutores(b);
    if (fb > 0) return null;
    const s = sinGuionBajo(String(b || '').trim());
    // B sin un título dentro («932 pages, 2010»): nada que poner de título.
    const palabrasB = s.replace(/[[(][^\])]*[\])]/g, ' ').match(/\p{L}{2,}/gu) || [];
    if (!palabrasB.filter((w) => !/^(?:pages|pp|p[aá]gs?|ed|edition|vol)$/i.test(w)).length) return null;
    // B ya trae una persona con iniciales («… - Thomas E. Skidmore, Peter H. Smith (2005)», «… Brusatte S.L.»): los
    // autores están en B aunque vengan con año o editorial.
    if (/(?:^|[\s,.])\p{Lu}\.\s?(?:\p{Lu}\.\s?)*\p{Lu}\p{Ll}/u.test(s) || /\p{Lu}\p{Ll}+\s+\p{Lu}\.(?:\p{Lu}\.)*(?:\s|$|[,(])/u.test(s)) return null;
    if (fa === 3) return 'primero';
    if (fa === 2 && formaDeTitulo(s)) return 'primero';
    if (fa === 1 && !s.includes(' - ')) {
        const conMarca = /[[(](?:retail|ebook)[\])]/i.test(s);
        // «Título. Subtítulo»: punto tras una palabra de 3+ letras en minúscula (no una abreviatura: «Elem. Math.»).
        const conSubtitulo = /\p{Ll}{3}[.?!]\s+\p{Lu}\p{Ll}/u.test(s);
        if (conMarca || conSubtitulo) return 'primero';
    }
    return null;
}
/**
 * Título de un nombre «Autor - Título. Subtítulo (Serie) (2003) [Retail]»: fuera lo que va entre paréntesis o
 * corchetes AL FINAL (marca del ripeo, año, serie, editorial: no son el título) y el subtítulo tras el punto se une
 * con «: », como hace `parsearConPieDeImprenta` («East and West: The Making of a Rift in the Church»).
 */
function limpiarTituloAutorPrimero(texto) {
    let t = String(texto || '').trim();
    const RE_GRUPO_FINAL = /\s*[[(][^\])]*[\])]\s*$/;
    while (RE_GRUPO_FINAL.test(t) && t.replace(RE_GRUPO_FINAL, '').trim().length >= 3) t = t.replace(RE_GRUPO_FINAL, '').trim();
    t = t.replace(/_\s/g, ': ').replace(/[._\s]+$/, '');
    // Solo el PRIMER «palabra. Mayúscula» (no una abreviatura: «St. Patrick», «B.C.»).
    return t.replace(/(\p{Ll}{3})\.\s+(?=\p{Lu}\p{Ll})/u, '$1: ').trim();
}
/** Autores de un segmento «A & B», «Apellido, Nombre & Apellido2, Nombre2», «A, B, C». */
function separarAutores(segmento) {
    return String(segmento || '').split(/\s*(?:&|;|\band\b)\s*/).filter(Boolean)
        .flatMap((p) => (esApellidoNombre(p) ? [p.trim()] : p.split(/\s*,\s*/).map((x) => x.trim())))
        .filter(Boolean);
}

/**
 * «Autor - Título - Subtítulo (Editorial, año)» o «Título - Subtítulo - Autores (Editorial, año)». Devuelve
 * { titulo, autores, editorial, año_edicion } o null si el nombre no tiene esa forma o no se sabe de qué lado van
 * los autores (entonces se aplica la regla general).
 */
function parsearConPieDeImprenta(trabajo) {
    const m = String(trabajo).match(RE_PIE_IMPRENTA);
    if (!m) return null;
    const partes = m[1].split(' - ').map((s) => s.trim()).filter(Boolean);
    if (partes.length < 2) return null;
    const editorial = m[2].trim();
    const año = parseInt(m[3], 10);
    let autores;
    let tituloPartes;
    if (parecenAutores(partes[partes.length - 1]) && !parecenAutores(partes[0])) {
        autores = partes[partes.length - 1];
        tituloPartes = partes.slice(0, -1);
    } else if (parecenAutores(partes[0])) {
        autores = partes[0];
        tituloPartes = partes.slice(1);
    } else {
        return null;
    }
    // «7th ed» al final del título es la edición, no parte del título.
    const titulo = tituloPartes.join(': ').replace(/\s+\d+(st|nd|rd|th)\s+ed\.?$|\s+\d{1,2}e$/i, '').trim();
    const lista = autores.split(/\s*(?:,|&|\band\b)\s*/).map((s) => s.trim()).filter(Boolean)
        .filter((a) => !esAutorArtefacto(a));
    return { titulo, autores: lista, ...(editorial && !/^\d+$/.test(editorial) ? { editorial } : {}), año_edicion: año };
}

/**
 * Nombre al estilo de Z-Library / Library Genesis: «[(Serie N) ]Autor[, Autor2]-Título-Editorial (Año)», con guiones
 * SIN espacios como separadores: «(Series on partial differential equations and applications 1) Bernard Helffer-
 * Semiclassical analysis, Witten Laplacians, and statistical mechanics-World Scientific (2002)». 8-oct: 3.609 libros
 * tenían por título el nombre del fichero entero, muchos así. El ancla es el final «-Editorial (Año)»; el autor es el
 * primer tramo con forma de nombre (2+ palabras: «Jean-Pierre Serre-A Course…» no se corta en «Jean»).
 * @returns {{titulo, autores, editorial, año_edicion, coleccion_nombre?, coleccion_numero?}|null}
 */
export function parsearNombreZlib(nombre) {
    let s = String(nombre).trim();
    let serie = null;
    const ms = s.match(/^\(([^()]+?)\s+(\d{1,4})\)\s*/);   // «(Serie 12) …»
    if (ms) { serie = { nombre: ms[1].trim(), numero: ms[2] }; s = s.slice(ms[0].length); }
    const mf = s.match(/-([^-()]{2,80}?)\s*\(((?:1[5-9]|20)\d{2})\)$/);   // «…-Editorial (2002)»
    if (!mf) return null;
    const editorial = mf[1].trim();
    const resto = s.slice(0, mf.index);
    // El autor: el primer «-» tras el que lo de delante parece un nombre (2-8 palabras con mayúscula, o una lista).
    for (let i = resto.indexOf('-'); i > 0; i = resto.indexOf('-', i + 1)) {
        const autor = resto.slice(0, i).trim();
        const titulo = resto.slice(i + 1).trim();
        const palabras = autor.split(/\s+/);
        if (!titulo || palabras.length < 2 || palabras.length > 8 || !/^\p{Lu}/u.test(autor)) continue;
        if (/[:;!?]/.test(autor) || esAutorArtefacto(autor)) continue;
        const autores = autor.split(/\s*,\s*|\s*&\s*|\s+and\s+/).map((a) => a.trim()).filter(Boolean);
        if (autores.some((a) => a.split(/\s+/).length < 2)) continue;   // «Helffer, Bernard» no es este formato
        return {
            titulo, autores, editorial, año_edicion: Number(mf[2]),
            ...(serie ? { coleccion_nombre: serie.nombre, coleccion_numero: serie.numero } : {}),
        };
    }
    return null;
}

/**
 * @returns { titulo, autores, año_edicion?, idioma?, esFechada, coleccion_nombre?, coleccion_numero?, editorial? }
 */
export function parsearNombre(nombreArchivo) {
    const base = String(nombreArchivo).replace(/\.[^.]+$/, '');

    // ¿El nombre del archivo ES en sí un ISBN válido? Entonces NO es un título: es un
    // identificador para consultar las APIs (el título real lo aportarán ellas).
    const isbnNombre = validarISBN(base);
    if (isbnNombre) {
        return { titulo: null, autores: [], isbn: isbnNombre, esFechada: false };
    }

    // Corchetes de cabecera (editorial/colección al estilo ePubLibre). Devuelve también el
    // 'resto' del nombre ya sin esos corchetes ni la coletilla "[id] (rX.X)".
    const col = extraerColeccion(base);
    const colExtra = {};
    if (col.coleccion_nombre) colExtra.coleccion_nombre = col.coleccion_nombre;
    if (col.coleccion_numero) colExtra.coleccion_numero = col.coleccion_numero;
    if (col.editorial)        colExtra.editorial = col.editorial;
    const trabajo = col.resto || base;

    // ePubLibre: el orden es "Autor[ & Autor2] - Título" (al revés que el formato genérico).
    // Los autores van en cabecera separados por " & "; el título es todo lo posterior al
    // primer " - " (tolera guiones dentro del título).
    if (col.esEpl) {
        const idx = trabajo.indexOf(' - ');
        if (idx >= 0) {
            const autores = trabajo.slice(0, idx).split(/\s*&\s*/).map(s => s.trim()).filter(Boolean).filter(a => !esAutorArtefacto(a));
            const titulo = trabajo.slice(idx + 3).trim();
            return { titulo, autores, esFechada: false, ...colExtra };
        }
        return { titulo: trabajo.trim(), autores: [], esFechada: false, ...colExtra };
    }

    // Prefijo de fecha ISO: "2017-10-01 Direction Espagne" o "2017-10 Title"
    // Señal inequívoca de publicación periódica (el SO añade esta fecha para ordenar).
    // Un nombre de LOTE que empieza por un ISBN («9780262537827.MIT_Press.Recycling.Jorgensen.Nov.2019.epub») es un
    // libro: el «Nov.2019» del final es la fecha de la edición, no la de un número de revista (5-oct: 17.199 libros
    // así salían como «fechados» y confundían a los detectores de revistas).
    const empiezaPorIsbn = !!validarISBN(trabajo.split(/[ ._-]/)[0]);
    if (empiezaPorIsbn) {
        // El ISBN del principio es el identificador (la autoridad dará el resto) y, si es un lote con puntos, su título.
        const isbnLote = validarISBN(trabajo.split(/[ ._-]/)[0]);
        const tituloLote = trabajo.includes('.') ? tituloDeNombreDeLote(trabajo) : null;
        return { titulo: tituloLote || null, autores: [], isbn: isbnLote, esFechada: false, ...colExtra };
    }

    // Z-Library / Libgen: «(Serie N) Autor-Título-Editorial (Año)» (ver parsearNombreZlib).
    const zl = !col.coleccion_nombre && parsearNombreZlib(trabajo);
    if (zl) return { ...zl, esFechada: false, ...colExtra };

    const isoPrefix = !empiezaPorIsbn && trabajo.match(/^((?:19|20)\d{2})[-_](\d{2})(?:[-_]\d{2})?\s+(.+)/);
    if (isoPrefix) {
        return {
            titulo: isoPrefix[3].trim(),
            autores: [],
            año_edicion: parseInt(isoPrefix[1]),
            mes_publicacion: parseInt(isoPrefix[2]),
            idioma: null,
            esFechada: true,
            ...colExtra,
        };
    }

    // Sufijo de fecha ISO al FINAL del nombre: "Fotogramas 2014-01", "Paranormal 2010-12",
    // "NationalGeographic201503". Patrón MUY común al nombrar números de revista; el nombre que da el
    // curador es autoridad para la fecha del número. Exige AÑO-MES (mes 01-12): un año SUELTO no basta
    // (un libro suele acabar en año y NO es periódico) — así no se clasifican libros como revista.
    // El año NO puede ir pegado a otras cifras (`(?<![0-9])`): «0961193810» (un ISBN mal escrito) se leía como
    // «0961» + octubre de 1938 y el libro entraba como revista (8-dic).
    const isoSuffix = !empiezaPorIsbn && trabajo.match(/^(.*?)[\s._-]*(?<![0-9])((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])(?:[-_.]\d{2})?$/);
    if (isoSuffix && isoSuffix[1].replace(/[-–_\s.]+$/, '').trim().length >= 2) {
        return {
            titulo: isoSuffix[1].replace(/[-–_\s.]+$/, '').trim(),
            autores: [],
            año_edicion: parseInt(isoSuffix[2]),
            mes_publicacion: parseInt(isoSuffix[3]),
            idioma: null,
            esFechada: true,
            ...colExtra,
        };
    }

    // ¿Bloque de fecha "Mes[-Mes] Año" (señal fuerte de publicación periódica)?
    for (const [lang, meses] of Object.entries(empiezaPorIsbn ? {} : MESES)) {
        const grupo = meses.join('|');
        // Capturamos el PRIMER mes (m[1]) además del año (m[2]) para no perder el mes ("octubre 2015").
        const re = new RegExp(`(${grupo})[a-zà-ÿ]*(?:[-/\\s]+(?:${grupo})[a-zà-ÿ]*)?[\\s,.–-]*((?:19|20)\\d{2})`, 'i');
        const m = trabajo.match(re);
        if (m) {
            let titulo = trabajo.slice(0, m.index).replace(/[-–_\s]+$/, '').trim();
            if (!titulo) titulo = trabajo.replace(re, '').replace(/[-–_\s]+$/, '').trim();
            return { titulo, autores: [], año_edicion: parseInt(m[2]), idioma: lang, esFechada: true, mes_publicacion: mesANumero(m[1]), ...colExtra };
        }
    }

    // Formato de biblioteca de descargas: «Autor - Título - Subtítulo (Editorial, año)» o, en otros paquetes,
    // «Título - Subtítulo - Autores (Editorial, año) WW». El paréntesis final con editorial y año es la señal; el lado
    // de los autores se decide por su forma (iniciales, «Apellido, Nombre», un apellido suelto). Caso del 2-oct:
    // «Rosen - Symmetry Rules - How Science and Nature Are Founded on Symmetry (Springer, 2008).pdf» se leía como
    // título «Rosen» y autor «Symmetry Rules», y el libro acabó de revista «Rosen» dando nombre a una colección.
    const conPieDeImprenta = parsearConPieDeImprenta(trabajo);
    if (conPieDeImprenta) return { ...conPieDeImprenta, esFechada: false, ...colExtra };

    // Libro: separar título y autores por " - ".
    const partes = trabajo.split(' - ');
    const tituloCand = partes[0].trim();
    // Si el "título" del nombre es en realidad un IDENTIFICADOR (un ISBN suelto) o un ARTEFACTO (DOI,
    // ruta…), el nombre es «<id> - ruido - fecha» y NO contiene ni título ni autores fiables: se deja
    // vacío para que los aporte el ISBN/autoridad (principio «identificar primero, el nombre es el ÚLTIMO
    // recurso»). Se extrae el ISBN incrustado si lo hay. Caso real: «1461474213 - {avaxhome.ws} - 2013-11-09».
    const isbnTitulo = validarISBN(tituloCand.replace(/[^0-9Xx]/g, ''));
    if (isbnTitulo || esTituloArtefacto(tituloCand)) {
        return { titulo: null, autores: [], ...(isbnTitulo ? { isbn: isbnTitulo } : {}), esFechada: false, ...colExtra };
    }
    // «Apellido - Título 7e» (paquetes de libros de medicina: «Baker - Principles of Ambulatory Medicine 7e.chm»,
    // «Chandrasoma - Concise Pathology 3e.chm»): con dos tramos, si el segundo acaba en la EDICIÓN y el primero es
    // un apellido, el orden es autor-título. Sin la marca de edición no se invierte: «Dune - Herbert» también es
    // un apellido suelto delante… del autor.
    const RE_EDICION_FINAL = /\s+\d{1,2}(?:e|ed|st ed|nd ed|rd ed|th ed)\.?$/i;
    if (partes.length === 2 && RE_EDICION_FINAL.test(partes[1].trim()) && parecenAutores(tituloCand)
        && !esAutorArtefacto(tituloCand)) {
        return { titulo: partes[1].trim().replace(RE_EDICION_FINAL, ''), autores: [tituloCand], esFechada: false, ...colExtra };
    }
    // «Autor - Título» sin firma ePubLibre ni pie de imprenta («Henry Chadwick - East and West. The Making of a Rift
    // in the Church (…).pdf», «Markus Friedrich - The Jesuits [Retail].pdf»): el lado de la persona se decide por su
    // FORMA (ver `ladoDeAutores`). Caso 22-dic: la regla genérica daba «Henry Chadwick» como título a 2.336 fichas en
    // un mes, que además no se unían con su otra versión (otro título).
    if (partes.length >= 2 && ladoDeAutores(tituloCand, partes.slice(1).join(' - ')) === 'primero') {
        const titulo = limpiarTituloAutorPrimero(partes.slice(1).join(' - '));
        const autores = separarAutores(tituloCand).filter((a) => !esAutorArtefacto(a));
        return { titulo, autores, esFechada: false, ...colExtra };
    }
    // Autores tras el 1er " - ", descartando los que sean ARTEFACTO (números, fechas, marcas de agua…).
    const autores = (partes.length > 1
        ? partes.slice(1).join(' - ').split(/\s*-\s*/).map(s => s.trim()).filter(Boolean)
        : []).filter(a => !esAutorArtefacto(a));
    return { titulo: tituloCand, autores, esFechada: false, ...colExtra };
}

// Autor colectivo o desconocido («AA. VV.», «VV., AA.», «Varios autores», «Anónimo»): es una forma de decir «no hay
// UNA persona», así que no desmiente a los autores concretos que tenga la ficha. Se compara solo con letras.
const AUTORES_COLECTIVOS = new Set(['aavv', 'vvaa', 'vv', 'aa', 'varios', 'variosautores', 'autoresvarios', 'anonimo',
    'anonymous', 'anon', 'various', 'variousauthors', 'collectif', 'autorivari', 'diversos', 'diversosautores']);

/**
 * AUTORES DEL NOMBRE DEL FICHERO SOLO CUANDO SON INEQUÍVOCOS (23-dic): la firma de ePubLibre («Apellido, Nombre -
 * Título [id] (r1.0)») o un «A - B» cuyo lado A es sin duda una persona (`fuerzaDeAutores` 3: «Apellido, Nombre», una
 * inicial, «Et Al») y `ladoDeAutores` lo pone delante. Con ellos se desmiente un autor de los METADATOS del fichero
 * (el «Author» del PDF es a menudo quien lo escaneó: «Bruno» en «Cortazar, Julio - Rayuela.pdf») o de una autoridad
 * por un ISBN que es de otro libro (Steve Cavanagh en «Chesterton, G. K. - El acusado»). Lista vacía = el nombre no
 * dice con seguridad quién es el autor (entonces no se usa para desmentir nada).
 */
// Palabras de MATERIA o de tipo de obra que no son parte de un nombre de persona.
const RE_MATERIA_NO_PERSONA = /\b(?:mathematics|math|physics|chemistry|biology|trigonometry|algebra|calculus|geometry|history|introduction|handbook|manual|guide|tutorial|course|lectures?|notes|volume|vol|edition|encyclopedia|dictionary|matem[aá]ticas|f[ií]sica|qu[ií]mica|historia|introducci[oó]n|curso|gu[ií]a|tomo)\b/i;

export function autoresSegurosDelNombre(nombreArchivo) {
    const base = String(nombreArchivo || '').replace(/\.[a-z0-9]{1,5}$/i, '');
    if (!base) return [];
    const col = extraerColeccion(base);
    const trabajo = (col.resto || base).trim();
    const i = trabajo.indexOf(' - ');
    if (i <= 0) return [];
    const lado = trabajo.slice(0, i).trim();
    // Lo de detrás no es un título sino un número de tomo («Codex Becker I - II.cbr»): la «I» no era una inicial.
    const resto = trabajo.slice(i + 3).replace(/\s*[[(][^\])]*[\])]/g, ' ').trim();
    if (!/\p{L}{3,}/u.test(resto) || /^(?:[IVXLC]+|vol\.?\s*\d+|\d+)$/i.test(resto)) return [];
    // Un EDITOR («Flugge S (Ed)», «Mark D. White (ed.)») no es el autor del tomo: no desmiente a nadie.
    if (/\((?:eds?|editors?|coords?|comps?)\.?\)/i.test(lado)) return [];
    // Una letra suelta sin punto en un nombre de dos palabras («X Infinity - X illustration collection») no es una
    // inicial segura; y una materia no es una persona («Mathematics, Trigonometry - NAVEDTRA 14140»).
    if (/^(?:\p{Lu}\s+\S+|\S+\s+\p{Lu})$/u.test(lado)) return [];
    if (RE_MATERIA_NO_PERSONA.test(lado)) return [];
    let autores = null;
    if (col.esEpl) autores = lado.split(/\s*&\s*/);
    else if (fuerzaDeAutores(lado) === 3 && ladoDeAutores(lado, trabajo.slice(i + 3)) === 'primero') autores = separarAutores(lado);
    if (!autores) return [];
    const soloLetras = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
    // «G.Gardarin, P.Valduriez»: dos personas con su inicial, no «Apellido, Nombre» de una.
    const RE_INICIAL_APELLIDO = /\p{Lu}\.\s?\p{Lu}\p{Ll}+/u;
    autores = autores.flatMap((a) => {
        const partes = String(a).split(/\s*,\s*/);
        return partes.length >= 2 && partes.every((p) => RE_INICIAL_APELLIDO.test(p)) ? partes : [a];
    });
    return autores.map((a) => sinGuionBajo(String(a)).replace(/\s*\((?:eds?|editors?|coords?|comps?)\.?\)\s*$/i, '').trim())
        .filter((a) => a && /\p{L}{2,}/u.test(a) && !esAutorArtefacto(a) && !AUTORES_COLECTIVOS.has(soloLetras(a)));
}
