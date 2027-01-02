/**
 * Configuración idempotente de MongoDB para el gestor:
 *   • Índices de consulta en 'biblioteca' (hash_contenido, coleccion).
 *   • Colección 'colecciones' con validador $jsonSchema + índices (nombre único, editorial).
 *
 * Es seguro ejecutarlo varias veces (createIndex/collMod no duplican).
 *   node scripts/setup-mongo.js
 *
 * En Windows, si Atlas rechaza el TLS, ejecutar con:
 *   NODE_TLS_REJECT_UNAUTHORIZED=0 node scripts/setup-mongo.js
 */

import 'dotenv/config';
import '../src/utils/log-script.js';   // marca de tiempo en pantalla + registro en logs/scripts (estándar)
import { conectarDB } from '../src/database.js';

async function asegurarIndice(col, spec, opciones) {
    try {
        const nombre = await col.createIndex(spec, opciones);
        console.log(`  ✅ índice ${col.collectionName}.${JSON.stringify(spec)} → ${nombre}`);
    } catch (e) {
        console.warn(`  ⚠️  índice ${col.collectionName}.${JSON.stringify(spec)}: ${e.codeName || e.message}`);
    }
}

const VALIDADOR_COLECCIONES = {
    $jsonSchema: {
        bsonType: 'object',
        required: ['nombre'],
        properties: {
            nombre:         { bsonType: 'string', description: 'Nombre de la colección/serie/cabecera (obligatorio).' },
            // Discriminador: 'revista' = cabecera de periódico (pivote ISSN, inventario numeros[]);
            // 'libro' (o ausente) = serie/colección editorial de libros (cada libro con su propio ISBN).
            tipo:           { bsonType: ['string', 'null'], description: "Naturaleza: 'revista' (cabecera) | 'libro' (serie editorial) | null (legado ⇒ libro)." },
            naturaleza:     { bsonType: ['string', 'null'], description: "Clase del contenido: 'comic' | 'novela-grafica' | 'fanzine' | 'academico' | null." },
            // ISSN de la cabecera/serie: AUTORIDAD del grupo (análogo a isbn_obra para obras). Una serie
            // de monografías (p. ej. «Graduate Texts in Physics») tiene ISSN de serie aunque sea de libros.
            issn:           { bsonType: ['string', 'null'], description: 'ISSN de la cabecera/serie (autoridad del grupo).' },
            editorial:      { bsonType: ['objectId', 'null'], description: 'Referencia a editoriales (opcional).' },
            cdu:            { bsonType: ['string', 'null'], description: 'CDU común a los miembros (mismo classmark → se archivan juntos).' },
            cdu_manual:     { bsonType: ['bool', 'null'], description: 'CDU fijada a mano: el Conformador no la recalcula.' },
            descripcion:    { bsonType: ['string', 'null'], description: 'Descripción/presentación general de la cabecera/serie.' },
            fecha_inicio:   { bsonType: ['int', 'null'], description: 'Año de inicio de publicación (p. ej. 1920).' },
            fecha_fin:      { bsonType: ['int', 'null'], description: 'Año de fin (vacío/null = hasta la actualidad).' },
            fecha_creacion: { bsonType: 'date' },
            fecha_actualizacion: { bsonType: ['date', 'null'] },
            // ── Revistas (tipo:'revista'): inventario CRONOLÓGICO de números (no el array 1..N de obras) ──
            numeros: {
                bsonType: ['array', 'null'],
                description: 'Inventario cronológico de los números de la revista.',
                items: {
                    bsonType: 'object',
                    properties: {
                        clave:        { bsonType: 'string', description: 'Clave estable del número (AAAA-MM / n<nº> / AAAA).' },
                        'año':        { bsonType: ['int', 'null'] },
                        mes:          { bsonType: ['int', 'null'] },
                        numero_issue: { bsonType: ['string', 'int', 'null'] },
                        _id:          { bsonType: ['objectId', 'null'] },
                    },
                },
            },
            numeros_sin_fecha:  { bsonType: ['array', 'null'], items: { bsonType: 'objectId' }, description: 'Números con ISSN pero sin fecha/nº detectables.' },
            numeros_presentes:  { bsonType: ['int', 'null'], description: 'Nº de números ya catalogados en la cabecera.' },
            revision_requerida: { bsonType: ['bool', 'null'], description: 'Algo se guardó desordenado (número sin fecha): revisar.' },
            nsfw:           { bsonType: ['bool', 'null'], description: 'No apto para invitados: oculto a guest (solo admin).' },
            locked:         { bsonType: ['bool', 'null'], description: 'Fijado por intervención humana: el Conformador no lo altera.' },
            // Lo que heredó al FUNDIRSE con otras (gestion-grupos·fusionarColecciones): el siguiente número que llegue
            // con ese nombre o ese ISSN se cuelga de esta en vez de recrear la absorbida (colecciones·resolverCabecera).
            nombres_alt:    { bsonType: ['array', 'null'], items: { bsonType: 'string' }, description: 'Nombres de colecciones fundidas en esta.' },
            issns_alt:      { bsonType: ['array', 'null'], items: { bsonType: 'string' }, description: 'ISSN de colecciones fundidas en esta.' },
            // Recuento guardado (utils/recuentos-colecciones.js, AE-11): la lista de Colecciones lo lee en vez de agrupar.
            n_miembros:             { bsonType: ['int', 'long', 'double', 'null'], description: 'Nº de documentos de la colección.' },
            portadas_muestra:       { bsonType: ['array', 'null'], items: { bsonType: 'string' }, description: 'Hasta 3 portadas de miembros (cubierta apilada).' },
            fecha_ultima_insercion: { bsonType: ['date', 'null'], description: 'fecha_ingreso del miembro más reciente.' },
        },
    },
};

const VALIDADOR_OBRAS = {
    $jsonSchema: {
        bsonType: 'object',
        required: ['titulo'],
        properties: {
            titulo:          { bsonType: 'string', description: 'Título de la obra multivolumen.' },
            isbn_obra:       { bsonType: ['string', 'null'], description: 'ISBN de la obra completa.' },
            editorial:       { bsonType: ['objectId', 'null'] },
            coleccion:       { bsonType: ['objectId', 'null'], description: 'Serie a la que pertenece la obra (opcional).' },
            cdu:             { bsonType: ['string', 'null'], description: 'CDU común a todos los tomos.' },
            cdu_manual:      { bsonType: ['bool', 'null'], description: 'CDU fijada a mano: el Conformador no la recalcula.' },
            descripcion:     { bsonType: ['string', 'null'], description: 'Descripción/sinopsis general de la obra.' },
            fecha_inicio:    { bsonType: ['int', 'null'], description: 'Año de inicio de publicación.' },
            fecha_fin:       { bsonType: ['int', 'null'], description: 'Año de fin (vacío/null = hasta la actualidad).' },
            resuelta_isbn:   { bsonType: ['bool', 'null'], description: 'true si ya se resolvió título/descripción por el ISBN de obra.' },
            titulos_alt:     { bsonType: ['array', 'null'], items: { bsonType: 'string' }, description: 'Títulos anteriores (renombrada por ISBN, a mano o por fusión): un tomo que llegue con ellos se cuelga de esta obra.' },
            total_volumenes: { bsonType: ['int', 'null'], description: 'Nº total de tomos, si se conoce.' },
            volumenes_presentes: { bsonType: ['int', 'null'], description: 'Nº de tomos ya catalogados.' },
            completa:        { bsonType: ['bool', 'null'], description: 'true si están todos los tomos.' },
            // Inventario 1..total: el _id del tomo presente o null si falta.
            volumenes: {
                bsonType: ['array', 'null'],
                items: {
                    bsonType: 'object',
                    properties: { numero: { bsonType: 'int' }, _id: { bsonType: ['objectId', 'null'] } },
                },
            },
            // Tomos sin número determinable ("?"): se guardan igual (nunca se descartan) y marcan revisión.
            volumenes_sin_numero: { bsonType: ['array', 'null'], items: { bsonType: 'objectId' } },
            // ── Revistas: una obra con tipo:'revista' es una CABECERA (p. ej. ISSN 1699-7913); sus
            //    "tomos" son los NÚMEROS, en un inventario cronológico propio (no el array 1..N) ──
            tipo:        { bsonType: ['string', 'null'], description: "Naturaleza de la obra: 'libro' (ausente) o 'revista' (cabecera)." },
            issn_obra:   { bsonType: ['string', 'null'], description: 'ISSN de la cabecera de revista (autoridad, análogo a isbn_obra).' },
            numeros: {
                bsonType: ['array', 'null'],
                description: 'Inventario cronológico de los números de la revista.',
                items: {
                    bsonType: 'object',
                    properties: {
                        clave:        { bsonType: 'string', description: 'Clave estable del número (AAAA-MM / n<nº> / AAAA).' },
                        'año':        { bsonType: ['int', 'null'] },
                        mes:          { bsonType: ['int', 'null'] },
                        numero_issue: { bsonType: ['string', 'int', 'null'] },
                        _id:          { bsonType: ['objectId', 'null'] },
                    },
                },
            },
            numeros_sin_fecha: { bsonType: ['array', 'null'], items: { bsonType: 'objectId' }, description: 'Números con ISSN pero sin fecha/nº detectables.' },
            numeros_presentes: { bsonType: ['int', 'null'], description: 'Nº de números ya catalogados en la cabecera.' },
            revision_requerida:   { bsonType: ['bool', 'null'], description: 'Algo se guardó desordenado (tomo sin nº / número sin fecha / ISBN en conflicto): revisar.' },
            fecha_creacion:     { bsonType: 'date' },
            fecha_actualizacion:{ bsonType: ['date', 'null'] },
            nsfw:               { bsonType: ['bool', 'null'], description: 'No apto para invitados: oculta la obra Y sus tomos a guest (solo admin).' },
            locked:             { bsonType: ['bool', 'null'], description: 'Fijado por intervención humana: el Conformador no lo altera.' },
        },
    },
};

const VALIDADOR_CDU_DESC = {
    $jsonSchema: {
        bsonType: 'object',
        required: ['codigo'],
        properties: {
            codigo:         { bsonType: 'string', description: 'Código CDU limpio (clave única).' },
            clase:          { bsonType: 'string' },
            division:       { bsonType: 'string' },
            titulo_es:      { bsonType: ['string', 'null'] },
            descripcion_es: { bsonType: ['string', 'null'] },
            titulo_en:      { bsonType: ['string', 'null'] },
            descripcion_en: { bsonType: ['string', 'null'] },
            fuente:         { bsonType: 'string' },
            verificado:     { bsonType: 'bool' },
            fecha:          { bsonType: 'date' },
        },
    },
};

async function main() {
    const db = await conectarDB();
    console.log(`\nConfigurando MongoDB (db: ${db.databaseName})\n`);

    // ── biblioteca: índices de consulta ──────────────────────────────────────
    const biblioteca = db.collection('biblioteca');
    console.log('biblioteca:');
    // sparse: solo indexa los docs que ya tienen el campo (los antiguos se irán sumando al
    // rellenarse vía Conformador). NO unique todavía: pueden existir duplicados exactos previos.
    await asegurarIndice(biblioteca, { hash_contenido: 1 }, { sparse: true, name: 'idx_hash_contenido' });
    // Hashes de las VERSIONES unidas a una ficha (otro formato/escaneo): la ingesta los busca en cada fichero nuevo
    // (motor-catalogo · buscarDocPorHash); sin índice sería un recorrido de toda la colección por fichero.
    await asegurarIndice(biblioteca, { 'versiones.hash_contenido': 1 }, { sparse: true, name: 'idx_versiones_hash' });
    // Carpeta de cada ficha: «¿otra ficha vive en esta carpeta o dentro?» (carpeta-en-uso · otroDocEnCarpeta, antes de
    // reciclar una carpeta al fusionar versiones, unir capítulos, reprocesar, Integridad…). La regex anclada `^ruta/`
    // usa el índice como prefijo; sin él examinaba las ~96.000 fichas en cada consulta (medido 22-dic: 0,4 s → 1 doc).
    await asegurarIndice(biblioteca, { ruta_base: 1 }, { name: 'idx_ruta_base' });
    await asegurarIndice(biblioteca, { coleccion: 1 },      { sparse: true, name: 'idx_coleccion' });
    // Recuento de miembros de cada colección y su última inserción (utils/recuentos-colecciones.js, AE-11).
    await asegurarIndice(biblioteca, { coleccion: 1, fecha_ingreso: -1 }, { sparse: true, name: 'idx_coleccion_fecha' });

    // Quitar índices ÚNICOS heredados de UN solo campo en isbn/issn: contradicen el modelo y FUSIONAN
    // documentos distintos (E11000). Un mismo ISBN puede tener varios docs (uno por formato; y hay
    // seriados que reimprimen el mismo ISBN en cada número); un ISSN lo COMPARTEN todos los números de
    // una revista → un único en biblioteca.issn fusionaría toda la cabecera. Se sustituyen por NO únicos.
    try {
        for (const ix of await biblioteca.indexes()) {
            const ks = ix.key ? Object.keys(ix.key) : [];
            if (ix.unique && ks.length === 1 && (ks[0] === 'isbn' || ks[0] === 'issn')) {
                await biblioteca.dropIndex(ix.name);
                console.log(`  🗑️  índice ÚNICO heredado ${ix.name} (${ks[0]}) eliminado (fusionaba documentos distintos).`);
            }
        }
    } catch (e) { console.warn(`  ⚠️  revisión de índices únicos isbn/issn: ${e.codeName || e.message}`); }
    await asegurarIndice(biblioteca, { isbn: 1 }, { sparse: true, name: 'idx_isbn' });
    await asegurarIndice(biblioteca, { issn: 1 }, { sparse: true, name: 'idx_issn' });

    // ÍNDICES DE ORDENACIÓN del Catálogo. Sin ellos, cada navegación ordena en MEMORIA (tope 32 MB; en Atlas
    // M0 `allowDiskUse` NO está permitido) y las páginas hondas reventaban («Sort exceeded memory limit»).
    // `fecha_ingreso` es el orden POR DEFECTO (relevancia/recientes). `titulo` lleva la MISMA collation
    // española que usa la consulta: un índice solo puede servir a un $sort si comparten collation.
    await asegurarIndice(biblioteca, { fecha_ingreso: -1 }, { name: 'idx_fecha_ingreso' });
    await asegurarIndice(biblioteca, { titulo: 1 }, { name: 'idx_titulo_es', collation: { locale: 'es', strength: 1 } });
    // DOI: identidad del ARTÍCULO (dedup en motor-catalogo) y búsqueda por DOI en el Catálogo.
    await asegurarIndice(biblioteca, { doi: 1 }, { sparse: true, name: 'idx_doi' });
    // Preprints de arXiv: dedup en la ingesta y búsqueda por su identificador (utils/arxiv-id.js).
    await asegurarIndice(biblioteca, { 'arxiv.id': 1 }, { sparse: true, name: 'idx_arxiv' });

    // Ampliar (sin quitar) el enum de `formatos` del validador de biblioteca para admitir cómics/ebooks
    // (cbz/cbr/cb7/djvu/mobi). El validador de biblioteca vive en Atlas, así que se LEE y se re-aplica
    // añadiendo solo lo que falte (defensivo: si la estructura no encaja, no se toca).
    try {
        const info = (await db.listCollections({ name: 'biblioteca' }).toArray())[0];
        const js = info?.options?.validator?.$jsonSchema;
        const fmt = js?.properties?.formatos;
        const ref = fmt?.items?.enum ? fmt.items : (Array.isArray(fmt?.enum) ? fmt : null);
        if (ref) {
            // 'material' = material NOTABLE que ningún visor abre (.docx/.lit/.nrg/.iso…): se cataloga con
            // ficha (buscable + descargable) para que NUNCA quede solo en disco. Ver utils/criba-material.js.
            const faltan = ['cbr', 'cbz', 'cb7', 'djvu', 'chm', 'mobi', 'audio', 'video', 'software', 'material', 'docx', 'doc', 'html'].filter(v => !ref.enum.includes(v));
            if (faltan.length) {
                ref.enum = [...ref.enum, ...faltan];
                await db.command({
                    collMod: 'biblioteca', validator: { $jsonSchema: js },
                    validationLevel: info.options.validationLevel || 'moderate',
                    validationAction: info.options.validationAction || 'error',
                });
                console.log(`  ✅ formatos: enum ampliado (+${faltan.join(', ')}).`);
            } else {
                console.log('  ✓ formatos: el enum ya admite cómics/ebooks.');
            }
        } else {
            console.log('  ⓘ biblioteca sin enum de formatos (o estructura distinta): no se modifica.');
        }
    } catch (e) {
        console.warn(`  ⚠️  no se pudo ampliar el enum de formatos: ${e.codeName || e.message}`);
    }

    // Ampliar (sin quitar) el enum de `tipo_recurso` para admitir NUEVOS tipos de documento (articulo,
    // apuntes, capitulo) además de libro/revista. Mismo patrón defensivo que formatos: leer el validador y
    // re-aplicarlo. ('capitulo' = fragmento de un libro / PDF legible corto sin ISBN propio, ver
    // clasificarPorPaginas.)
    try {
        const info = (await db.listCollections({ name: 'biblioteca' }).toArray())[0];
        const js = info?.options?.validator?.$jsonSchema;
        const tr = js?.properties?.tipo_recurso;
        if (tr && Array.isArray(tr.enum)) {
            const faltan = ['articulo', 'apuntes', 'capitulo', 'software'].filter(v => !tr.enum.includes(v));
            if (faltan.length) {
                tr.enum = [...tr.enum, ...faltan];
                await db.command({
                    collMod: 'biblioteca', validator: { $jsonSchema: js },
                    validationLevel: info.options.validationLevel || 'moderate',
                    validationAction: info.options.validationAction || 'error',
                });
                console.log(`  ✅ tipo_recurso: enum ampliado (+${faltan.join(', ')}).`);
            } else {
                console.log('  ✓ tipo_recurso: el enum ya admite los nuevos tipos.');
            }
        } else {
            console.log('  ⓘ biblioteca sin enum de tipo_recurso (o estructura distinta): no se modifica.');
        }
    } catch (e) {
        console.warn(`  ⚠️  no se pudo ampliar el enum de tipo_recurso: ${e.codeName || e.message}`);
    }

    // ── colecciones: crear con validador (o aplicarlo si ya existe) ───────────
    console.log('\ncolecciones:');
    const existentes = await db.listCollections({ name: 'colecciones' }).toArray();
    if (existentes.length === 0) {
        await db.createCollection('colecciones', { validator: VALIDADOR_COLECCIONES, validationLevel: 'moderate' });
        console.log('  ✅ colección creada con validador.');
    } else {
        await db.command({ collMod: 'colecciones', validator: VALIDADOR_COLECCIONES, validationLevel: 'moderate' });
        console.log('  ✅ validador aplicado (collMod).');
    }
    const colecciones = db.collection('colecciones');
    await asegurarIndice(colecciones, { nombre: 1 },    { unique: true, name: 'idx_nombre_unico' });
    await asegurarIndice(colecciones, { editorial: 1 }, { sparse: true, name: 'idx_editorial' });
    // ISSN de la cabecera/serie: AUTORIDAD del grupo (análogo a obras.issn_obra). Sparse: solo las que lo tienen.
    await asegurarIndice(colecciones, { issn: 1 },      { unique: true, sparse: true, name: 'idx_issn_unico' });
    // Clave canónica (tokens significativos ordenados): empareja VARIANTES de grafía del mismo grupo en la
    // ingesta. NO única (dos grupos distintos podrían compartirla en casos raros; la fusión es revisable).
    await asegurarIndice(colecciones, { clave_canonica: 1 }, { sparse: true, name: 'idx_clave_canonica' });
    await asegurarIndice(colecciones, { nombres_alt: 1 }, { sparse: true, name: 'idx_nombres_alt', collation: { locale: 'es', strength: 1 } });
    await asegurarIndice(colecciones, { issns_alt: 1 },   { sparse: true, name: 'idx_issns_alt' });

    // ── cdu_descripciones: descripciones bilingües ES/EN de cada código CDU ────
    console.log('\ncdu_descripciones:');
    const existeDesc = await db.listCollections({ name: 'cdu_descripciones' }).toArray();
    if (existeDesc.length === 0) {
        await db.createCollection('cdu_descripciones', { validator: VALIDADOR_CDU_DESC, validationLevel: 'moderate' });
        console.log('  ✅ colección creada con validador.');
    } else {
        await db.command({ collMod: 'cdu_descripciones', validator: VALIDADOR_CDU_DESC, validationLevel: 'moderate' });
        console.log('  ✅ validador aplicado (collMod).');
    }
    const cduDesc = db.collection('cdu_descripciones');
    await asegurarIndice(cduDesc, { codigo: 1 }, { unique: true, name: 'idx_codigo_unico' });
    await asegurarIndice(cduDesc, { clase: 1 },  { sparse: true, name: 'idx_clase' });

    // ── obras: obras multivolumen (padre abstracto; los tomos son docs de biblioteca) ──
    console.log('\nobras:');
    const existeObras = await db.listCollections({ name: 'obras' }).toArray();
    if (existeObras.length === 0) {
        await db.createCollection('obras', { validator: VALIDADOR_OBRAS, validationLevel: 'moderate' });
        console.log('  ✅ colección creada con validador.');
    } else {
        await db.command({ collMod: 'obras', validator: VALIDADOR_OBRAS, validationLevel: 'moderate' });
        console.log('  ✅ validador aplicado (collMod).');
    }
    const obras = db.collection('obras');
    await asegurarIndice(obras, { isbn_obra: 1 }, { unique: true, sparse: true, name: 'idx_isbn_obra_unico' });
    await asegurarIndice(obras, { issn_obra: 1 }, { unique: true, sparse: true, name: 'idx_issn_obra_unico' });
    await asegurarIndice(obras, { titulo: 1 },    { name: 'idx_titulo' });
    await asegurarIndice(obras, { titulos_alt: 1 }, { sparse: true, name: 'idx_titulos_alt' });
    await asegurarIndice(obras, { coleccion: 1 }, { sparse: true, name: 'idx_coleccion' });

    // biblioteca: índice para localizar tomos por obra (y detectar obras incompletas).
    await asegurarIndice(biblioteca, { obra: 1, volumen_numero: 1 }, { sparse: true, name: 'idx_obra_volumen' });
    // biblioteca: número de revista por (cabecera, clave). La cabecera ahora es una COLECCIÓN
    // (tipo:'revista'), así que la identidad de un número es (coleccion, clave_numero). El índice
    // antiguo obra+clave_numero se conserva por compatibilidad con datos sin migrar.
    await asegurarIndice(biblioteca, { coleccion: 1, clave_numero: 1 }, { sparse: true, name: 'idx_coleccion_clave_numero' });
    await asegurarIndice(biblioteca, { obra: 1, clave_numero: 1 }, { sparse: true, name: 'idx_obra_clave_numero' });

    // autores: la ingesta busca por `nombre` (check-then-create) y la página «Autores» busca por nombre y
    // por grafías alternativas. Índices no únicos (puede haber homónimos reales; la fusión es manual).
    console.log('\nautores:');
    const autores = db.collection('autores');
    await asegurarIndice(autores, { nombre: 1 }, { name: 'idx_nombre' });
    await asegurarIndice(autores, { nombres_alternativos: 1 }, { sparse: true, name: 'idx_nombres_alternativos' });
    // Recuento de libros GUARDADO (utils/recuentos-entidades.js, 28-dic): la lista «Autores»/«Editoriales» ordena y
    // pagina por él. Parcial (solo quien tiene libros) y con la colación de las listas, que ordenan el nombre en
    // español. El de `biblioteca.editorial` sirve al recuento por editorial y a su ficha (antes, COLLSCAN).
    const parcialRecuento = { partialFilterExpression: { n_libros: { $gt: 0 } }, collation: { locale: 'es', strength: 1 } };
    await asegurarIndice(autores, { n_libros: -1, nombre: 1 }, { ...parcialRecuento, name: 'idx_n_libros' });
    await asegurarIndice(db.collection('editoriales'), { n_libros: -1, nombre: 1 }, { ...parcialRecuento, name: 'idx_n_libros' });
    await asegurarIndice(biblioteca, { editorial: 1 }, { sparse: true, name: 'idx_editorial' });

    // biblioteca.contribuciones [{persona,rol}]: filtrar por rol y por persona-en-un-rol (página Autores).
    // (contribuciones e idioma_original son campos OPCIONALES; additionalProperties del validador está
    // abierto, así que no hace falta declararlos en el $jsonSchema.)
    await asegurarIndice(biblioteca, { 'contribuciones.persona': 1 }, { sparse: true, name: 'idx_contrib_persona' });
    await asegurarIndice(biblioteca, { 'contribuciones.rol': 1 }, { sparse: true, name: 'idx_contrib_rol' });

    // ── fichas_lectura: registros de lectura (privados del admin) enlazados a un documento/obra/colección ──
    // Un mismo entidad puede tener VARIAS (relecturas, varios lectores). La consulta clave es «dame las fichas
    // de esta entidad» → índice por (ambito, ref). Campos abiertos (sin validador $jsonSchema): son datos del
    // propietario, no del pipeline. Se crea la colección para que exista aunque aún no haya ninguna ficha.
    console.log('\nfichas_lectura:');
    if ((await db.listCollections({ name: 'fichas_lectura' }).toArray()).length === 0) {
        await db.createCollection('fichas_lectura');
        console.log('  ✅ colección creada.');
    } else {
        console.log('  ✓ ya existía.');
    }
    await asegurarIndice(db.collection('fichas_lectura'), { ambito: 1, ref: 1 }, { name: 'idx_ambito_ref' });

    // ── selecciones: agrupaciones PERSONALES y arbitrarias («Libros para leer este verano»). Un documento
    // puede estar en VARIAS, y la pertenencia vive AQUÍ (`docs[]`), no en el libro — al revés que `colecciones`,
    // que es una construcción de IDENTIDAD (dedup + ruta en disco) y por eso no se toca. El índice sobre `docs`
    // resuelve la consulta inversa «¿en qué selecciones está este libro?».
    console.log('\nselecciones:');
    if ((await db.listCollections({ name: 'selecciones' }).toArray()).length === 0) {
        await db.createCollection('selecciones');
        console.log('  ✅ colección creada.');
    } else {
        console.log('  ✓ ya existía.');
    }
    await asegurarIndice(db.collection('selecciones'), { docs: 1 }, { name: 'idx_docs' });
    await asegurarIndice(db.collection('selecciones'), { nombre: 1 }, { name: 'idx_nombre' });
    // TTL: las selecciones EFÍMERAS (respaldo de un enlace compartido de una búsqueda/selección ad-hoc con
    // caducidad) llevan `exp` (Date); Mongo las borra sola al vencer. Las curadas NO tienen `exp` → nunca se tocan.
    await asegurarIndice(db.collection('selecciones'), { exp: 1 }, { name: 'idx_exp_ttl', expireAfterSeconds: 0 });

    // ── usuarios: credenciales gestionadas desde el panel (además del admin de arranque del .env). Nombre
    // ÚNICO e insensible a mayúsculas/acentos (no duplicar «Maria»/«maría»). Contraseñas con hash scrypt. ──
    console.log('\nusuarios:');
    if ((await db.listCollections({ name: 'usuarios' }).toArray()).length === 0) {
        await db.createCollection('usuarios');
        console.log('  ✅ colección creada.');
    } else {
        console.log('  ✓ ya existía.');
    }
    await asegurarIndice(db.collection('usuarios'), { user: 1 }, { unique: true, name: 'idx_user_unico', collation: { locale: 'es', strength: 1 } });

    // ── registro_actividad: traza de accesos/búsquedas/aperturas/descargas con IP. Índice TTL: cada evento
    // CADUCA SOLO tras REGISTRO_TTL_DIAS (por defecto 365) para no llenar Atlas M0. Índices de consulta para
    // el visor (por usuario y por tipo, ambos ordenados por fecha desc). ──
    console.log('\nregistro_actividad:');
    if ((await db.listCollections({ name: 'registro_actividad' }).toArray()).length === 0) {
        await db.createCollection('registro_actividad');
        console.log('  ✅ colección creada.');
    } else {
        console.log('  ✓ ya existía.');
    }
    const registro = db.collection('registro_actividad');
    const ttlDias = Math.max(1, Number(process.env.REGISTRO_TTL_DIAS) || 365);
    const ttlSeg = ttlDias * 86400;
    try {
        await registro.createIndex({ ts: 1 }, { expireAfterSeconds: ttlSeg, name: 'idx_ttl_ts' });
        console.log(`  ✅ TTL en ts = ${ttlDias} días.`);
    } catch (e) {
        // Ya existe con otro expireAfterSeconds → actualizar con collMod (no se puede recrear un TTL con distinto valor).
        try {
            await db.command({ collMod: 'registro_actividad', index: { name: 'idx_ttl_ts', expireAfterSeconds: ttlSeg } });
            console.log(`  ✅ TTL en ts actualizado a ${ttlDias} días.`);
        } catch (e2) { console.warn(`  ⚠️  TTL en ts: ${e2.codeName || e2.message}`); }
    }
    await asegurarIndice(registro, { usuario: 1, ts: -1 }, { name: 'idx_usuario_ts' });
    await asegurarIndice(registro, { tipo: 1, ts: -1 },    { name: 'idx_tipo_ts' });

    console.log('\nListo.\n');
    process.exit(0);
}

main().catch(e => { console.error('ERROR FATAL:', e); process.exit(1); });
