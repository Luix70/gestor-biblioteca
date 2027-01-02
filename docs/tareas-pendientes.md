# Tareas pendientes en el NAS y resumen de trabajos

> Lista viva: se actualiza con cada cambio que deje un script por ejecutar. Marca `[x]` lo que vayas haciendo.
> Última actualización: **2026-10-08**, comprobada contra la base (diarios `deshacer[]`, selecciones y recuentos).
> El detalle de lo ya hecho antes del 8-oct está en el historial de git de este fichero.

## Antes de cada paso

- **Copia de la base**: en el PC, `D:\Bibliobak\CopiaBase.ps1` (mongodump + mongoexport en
  `D:\Bibliobak\Biblioteca_aaaa_MM_dd@HH-mm\`). Restaurar algo concreto desde sus JSON:
  `scripts/restaurar-base.js --fichero <export.json> --coleccion <c> --ids …`.
- **Copia del disco** (si el paso mueve carpetas): `sudo /volume1/docker/GestorBiblioteca/scripts/sincronizar-copia.sh --forzar`.
- **Desplegar** la última versión (`actualizar-GestorBiblioteca.sh`) si el script es nuevo.
- Todos los scripts van **en seco por defecto** (sin `--ejecutar`) y son **reanudables**.

---

## 0. Seguridad: tras la intrusión en el NAS (1-2 ene 2027)

Lo que pasó y lo hecho: `docs/contexto-proyecto.md` §«Intrusión de diciembre de 2026». Pruebas en `/volume1/incidente/`.
Quedan, sin urgencia:

- [ ] **Acceso desde fuera = Tailscale en el mini PC** (decisión del 2-ene). Hasta entonces, la web del 8443, el panel
      y DSM solo desde casa. **No volver a abrir puertos del router al NAS** (DSM 6.2.4 no sube a DSM 7 en el DS1511+).
- [ ] **TV Box**: cambiar ES File Explorer (retirado de Play Store, CVE-2019-6447) por CX File Explorer (SMB2/3) +
      MX Player Pro; después subir el **mínimo SMB del NAS a SMB2** y quitar SMB1 de Windows.
- [ ] Cambiar las claves sin saldo (TMDB, Groq, OpenRouter, DeepSeek, DashScope, z.ai) cuando venga bien.
- [x] Archivado de registros: paquete **Log Center** instalado (2-ene), archiva en `docker/registros-dsm` lo de más de
      1 mes, también en texto; registro de transferencias SMB activado. (El de conexiones del 5-dic se perdió por no
      archivarse.) Recepción/envío de registros: desactivados.
- [x] Correo de notificaciones: el proveedor «Gmail» con inicio de sesión daba **401** a diario (la renovación del
      permiso falla en DSM 6.2); ahora SMTP `smtp.gmail.com:587` + contraseña de aplicación «NAS J56» (2-ene).
      Comprobar que no vuelven los «Failed to send email».
- [x] Revisados: rsync (ficheros intactos desde 2021, servicio apagado), UPnP del router (apagado) y reglas de router
      en DSM (ninguna). El hueco del 30-dic 04:19 («admin», solo un correo fallido) no se puede reconstruir.
- [ ] Integridad: los programas (`software`) y los libros HTML salen como «docs sin fichero original» aunque su carpeta
      esté completa (36 de 44 el 1-ene) — falso aviso a corregir en `src/integridad.js`.
- [ ] `/api/proxy-imagen` lleva el testigo de sesión en la dirección (`?token=` en un `<img>` del panel antiguo). Ya
      no se deja engañar (encargo 24, Y-4: misma descarga segura que el alta), pero falta que use la cookie: propuesta
      en la respuesta al encargo 24 (servirlo también bajo /recursos). Decisión del propietario / BiblioLud.
- [ ] Panel antiguo: el etiquetado NFC en lote (`public/app.js` ~L17541/L17595) graba sin mirar lo que ya lleva la
      etiqueta. El servidor ya quita el número al libro/estantería anterior y lo dice; el aviso previo falta en el panel.
- [ ] A medio plazo: mover los servicios (biblioteca, acuarelas, web) a un **mini PC** y dejar el NAS solo de almacén.

---

## 1. Scripts por ejecutar

### 0.484 El ISBN de la página de créditos manda (25-dic) — en el NAS (cambia ISBN, no mueve ficheros)
Un EPUB/PDF toma el ISBN electrónico que sus CRÉDITOS dan para su formato (si no, el electrónico genérico; si no hay
ninguno, el del papel). Ingesta arreglada (lector-pdf, EPUB del orquestador, Extraer ISBN). Muestra de 40 desde el PC:
35 cambian. Hacerlo ANTES de ejecutar la 0.485 (más fichas acaban compartiendo ISBN y se unen).
Seco del NAS 25-dic (reglas v1): 4.501 cambian / 1.222 ya bien / 1.783 sin créditos, en 3 h 19 min. Revisado: tres
fallos corregidos (Harvard pasaba al ISBN del papel, la lista de otros títulos de Oxbow, etiqueta detrás en Routledge)
→ reglas v2; el guion v1 ya no se aplica. Seco v2 (25-dic, 1379): 4.318 cambian / 1.220 ya bien / 177 se quedan /
1.804 sin créditos; 187 a revisar. Revisado: correcto; solo faltaba guardar de 13 cifras los 304 que los créditos
imprimen de 10 (arreglado en 1381, también al aplicar el guion ya guardado — no hace falta repetir el seco).
- [x] Desplegar (1379)
- [x] `sudo docker exec -t gestor-biblioteca node scripts/isbn-de-creditos.js` (seco v2) → revisado
- [x] Desplegar 1381
- [x] Copia de la base
- [x] `--ejecutar` (26-dic, 45 min): 4.318 fichas al ISBN de sus créditos, 187 a revisar; verificado (0 de 10 cifras, todas con alternativos)
- [x] Con OK `sudo docker exec -t gestor-biblioteca node scripts/isbn-de-creditos.js --ejecutar`
- [ ] Panel: «ISBN de los créditos por revisar» (el ISBN anterior no estaba en los créditos: ¿puesto a mano?)
- [ ] Después, repetir el seco de la 0.485

### 0.485 Misma edición con otro ISBN (24-dic) — en el NAS (mueve ficheros, retira fichas)
El ebook y el impreso (o el EPUB y el MOBI) de UNA edición, con ISBN distintos, en dos fichas («The Family Medici»).
Solo la misma edición: nunca otra editorial, año, traductor ni los clásicos con muchas ediciones. Ingesta arreglada
(paso 5d). En seco desde el PC (sin ver los ficheros): ~925 grupos seguros, ~940 fichas sobrantes. Seco del NAS
24-dic: 928 seguros / 298 por revisar. Ampliado el 25-dic (subtítulo, «[Retail]», ISBN que queda = el del ebook / el
del nombre / el que no contradice a la editorial): **repetir el seco** antes de ejecutar.
- [x] Desplegar (1384)
- [x] Copia de la base
- [x] `sudo docker exec -t gestor-biblioteca node scripts/fusionar-versiones.js --misma-edicion` → revisar ejemplos → con OK `--misma-edicion --ejecutar`
  — **ejecutado 26-dic** (19:15-21:00): 1.163 grupos unidos, 1.190 fichas retiradas (archivadas, con redirección),
  173 fichas con el ISBN de otra versión (`isbn_fichero` = el de su fichero; ninguna en 10 cifras). Verificado: 0
  `doc_origen` vivos; las 132 versiones sin ISBN son ficheros que no lo tenían. Marca `ajustes.versiones.misma_edicion`
  fijada: la campaña aplica la regla desde ahora.
- [ ] Panel: «Ediciones por revisar» (991 fichas, 458 grupos)
- [ ] Reindexar la búsqueda (3 fichas quedaron sin actualizar en el índice: «database is locked» durante la unión)

### 0.486 Créditos de MOBI/AZW3 y año de edición según los créditos (27-dic) — en el NAS
Dos casos del usuario seguían separados tras la 0.485: «1453» (Crowley, EPUB + AZW3: el AZW3 no leía sus créditos,
que están al final y dan el ISBN del EPUB; además quedó en «es») y «Battles of the Dark Ages» (Marren: PDF de la tapa
dura 2006 + AZW3/EPUB de la rústica 2009, misma página de créditos; y el título del PDF con su subtítulo pegado con
« - »). Ingesta arreglada (rama MOBI del orquestador, Extraer ISBN, regla de misma edición). Muestra de 250 MOBI desde
el PC: 75 cambian de ISBN (33 con el anterior ausente de los créditos → a revisar).
- [x] Desplegar
- [x] Copia de la base
- [x] Desplegar (1390) · `isbn-de-creditos.js --mobi` (seco 27-dic, 8 min): 1.314 candidatos, 300 cambian (188 con el
  anterior ausente de los créditos → a revisar), 434 ya bien, 209 se quedan, 371 sin créditos. Revisado contra el
  Fichero: los nuevos ISBN casan con su libro; las 3 fichas cuyo TÍTULO era de otro libro («What Just Happened» = «The
  Information», «Las mil y una noches» = «Arabian Nights» de B&N, «PLACEHOLDER» = «Evergreen Ash») van a revisar.
- [x] `--mobi --ejecutar` (27-dic, 3 min): 300 fichas al ISBN de sus créditos, 188 a revisar; verificado (300/300, ninguna de 10 cifras)
- [x] Desplegar el turno Conformador/campañas (1392, 27-dic): las campañas vuelven a correr entre pasadas del Conformador;
  «1453» ya está unida (22:20). «Versiones del mismo libro» va por su atraso (~23.000 fichas tras la marca).
- [ ] Panel: las 2 fichas titulo «PLACEHOLDER» → «🔎 Extraer ISBN» con forzar (ya es título artefacto: toma el de la autoridad)
  (la campaña «Versiones del mismo libro» une luego las que pasan a compartir ISBN, como «1453»)
- [x] `fusionar-versiones.js --misma-edicion` (seco 27-dic, 31 min): 90 seguros (73 por los créditos), 465 grupos a
  «Ediciones por revisar» (1.011 fichas); ejemplos revisados (mismo nombre de fichero y editorial). `--ejecutar` (27-dic):
  90 grupos unidos, 93 fichas retiradas, 2 con el ISBN de otra versión. «Battles of the Dark Ages» entre los seguros.
- [x] Desplegar (1394, 28-dic): la campaña «Título e idioma original» abría .azw3/.chm/.djvu con pdftotext (cientos de avisos en el
  log desde que una ficha une formatos): ahora lee el mejor fichero de la ficha (EPUB > PDF > MOBI, también de sus
  versiones) y MOBI/AZW3 por sus créditos; la ingesta MOBI lee también el título original.
- [x] **URGENTE (antes de que se vacíe la Papelera)** — la fusión dejaba fuera las versiones que la ficha retirada ya
  tenía (su carpeta, con ellas dentro, iba a la Papelera): 95 ficheros en 86 fichas («Battles of the Dark Ages» perdió
  su EPUB). Arreglado en la fusión; seco desde el PC: las 95 están en la Papelera. Desplegar → copia →
  `sudo docker exec -t gestor-biblioteca node scripts/reparar-versiones-perdidas.js` (seco) → con OK `--ejecutar`
  — desplegado 1394; seco del NAS 28-dic: 87 fichas retiradas con versiones propias, **97** versiones en la Papelera,
  0 no encontradas. **Ejecutado 28-dic**: 97 devueltas a su ficha; seco repetido: 97 ya en su ficha, 0 faltan
  («Battles of the Dark Ages»: PDF + AZW3 + EPUB, los tres en su carpeta).
- [x] Entidades HTML en los textos («Broca&#x2019;s Brain», «Science &amp; Conservation», «&lt;em&gt;»…): ingesta
  arreglada (utils/entidades-html.js). Seco desde el PC 28-dic: 1.026 fichas + 47 entidades. Desplegar → copia →
  `sudo docker exec -t gestor-biblioteca node scripts/decodificar-entidades.js` (seco) → con OK `--ejecutar` →
  repetir el seco (0). A mano: fusionar «G.P. Putnam&apos;s Sons» con «G.P. Putnam's Sons» (Editoriales) y renombrar
  la colección «<Strong> Ideas Series» → «Strong Ideas Series» (MIT Press; 2 libros con ese coleccion_nombre)
  — **Ejecutado 28-dic** (1.026 + 47; seco repetido desde el PC: 0, salvo Putnam). Añadidas después las marcas de no
  alfabetización «<<Le>>» (2 fichas + 2 colecciones): **ejecutado en 1403** (2 fichas + 3 entidades); seco repetido
  desde el PC: 0 fichas. Putnam ya fusionada. Quedan: el nombre alternativo «G.P. Putnam&apos;s Sons» que la fusión
  copió tal cual a la editorial buena (otro `--ejecutar` lo limpia, 5 s) y renombrar a mano la colección
  «<Strong> Ideas Series» (6adc7ff1898c0a1a4dabf3f1) → «Strong Ideas Series» — **hechos los dos 28-dic**. El
  renombrado no llegaba a la copia `coleccion_nombre` de sus 2 fichas: arreglado en el código (1405) y guardada de
  nuevo la colección: verificado, las 2 fichas dicen «Strong Ideas Series» y no queda ningún «<strong>»
- [ ] «Battles of the Dark Ages»: tras unirse, su CDU 94(100)"1914/1918" (Primera Guerra Mundial) es errónea → corregir a mano

### 0.4865 Revisión externa de la API (28-dic) — cotejo, /recursos, sesiones
- [x] Desplegar (1403): investigar un cotejo ya no escribe en la caché de CDU; «aplicar a los que comparten» solo por ISBN,
  tope 4 y con la lista exacta; `CSP: sandbox` en todo /recursos salvo PDF (+ nosniff)
- [ ] Decidir: `/recursos` se sirve SIN sesión (comprobado: portada y PDF con 206 sin credenciales, y también
  `registro.json`, copia de la ficha) — cookie de sesión HttpOnly o direcciones firmadas
- [ ] Decidir: lista persistente de tokens revocados (hoy el logout se olvida al reiniciar)
- [ ] Título = autor que se escapa a la regla (63 fichas, p. ej. «Leonard Cottrell», «David Willis McCullough»:
  «Nombre Apellido - Título sin señal fuerte»): corroborado con el Fichero (obra del autor) en la ingesta y en el
  script (28-dic). Seco desde el PC: 117 se arreglan (109 por la obra del autor; 18 con ISBN de otro libro →
  `isbn_sospechoso`), 40 a revisión. Desplegar → copia → `reparar-titulo-autor.js` (seco; crea la selección
  «Título = autor por revisar») → con OK `--ejecutar` → repetir el seco
- [ ] ISBN 9788467455625 en 132 fichas: es de otro libro
- [ ] Rendimiento: registrar las peticiones lentas (>2 s) y el retraso del bucle de eventos para ver dónde se van
  los ~14 s de `/catalogo?cdu=94` que no son de Mongo (medido: ~1,2 s); DjVu: cola de prioridad para la página visible
- [x] Desplegar (1403; abd007c + recuentos): filtro NSFW en Ubicaciones (+ aviso al recortar 3.000); lecturas de admin
  (logs, Inbox, Cuarentena, Papelera, saneamiento, campañas…) cerradas a invitados — Cuarentena y Papelera salen del
  menú del invitado; marcas «<<Le>>» limpiadas en la ingesta
- [x] Desplegar (1403; 6ef7d9b): una sola regla NSFW (`utils/filtro-nsfw.js`) también en las fichas de autor, editorial,
  obra (tomo oculto = hueco) y colección, «Ver colección completa» y las versiones. Sin script. Tras desplegar,
  comprobar con un invitado una colección completa con algún libro oculto (en el PC el Fichero no carga)
- [x] Recuento de libros guardado en autores/editoriales (punto 8) — **ejecutado 28-dic en 1403** (99.274 personas, 7.174
  editoriales, 192 s; índices creados): tras desplegar, primera pasada —
  `sudo docker exec -t gestor-biblioteca node scripts/recontar-libros-entidades.js` (seco, ~45 s; desde el PC 28-dic:
  99.273 personas y 7.173 editoriales con libros) → `--ejecutar` (solo recuentos derivados + 3 índices, ~8 MB en
  Atlas; no toca libros). Si no, la campaña «recuentos» la hace sola en ≤ 30 min. Comprobar: Autores tarda < 1 s y
  `total` es el real (no 5.000)
- [ ] `decodificar-entidades.js --ejecutar` otra vez tras desplegar: limpia las marcas «<<Le>>» (2 fichas + 2 colecciones)

### 0.4866 Informe de BiblioLud «DEFECTOS-SERVIDOR-ANTIGUO» + fichas de lectura y selecciones por usuario (29-dic)
Arreglos C (Cancelar un alta + adiciones C1-C6 de Cuarentena/Papelera), B (subidas: tildes, nombres de cifras,
ok:false del duplicado, categoría de dañado/DRM, tiempo de espera, turno pesado), A (privacidad de invitados),
D (rendimiento), F (fichas de lectura de cada cuenta), G (selecciones de cada cuenta) y H (el duplicado exacto se
vuelve a BORRAR, deshecho el cambio a la Papelera). Detalle y lo que cambia para un cliente: instructions.txt
«INFORME DE BIBLIOLUD».
- [x] Desplegar 3e6886a (1409) y asignar las fichas de lectura (`asignar-fichas-lectura.js --ejecutar`, 29-dic 23:13)
- [x] Desplegar 4c70b4c (1410: G, H, C1-C6, mojibake); copia 20261230-091433; `asignar-creada-por --ejecutar` (125
  selecciones → «Luis») y `reparar-mojibake --ejecutar` (222 libros, 2 editoriales, 30 autores, 154 ficheros) el 30-dic.
  Verificado desde el PC: 0 restos en libros/editoriales/selecciones; los 145 ficheros renombrados están en disco.
  Quedan 2 autores con el mojibake como nombre ALTERNATIVO (la fusión lo copió; ya se limpia tras fusionar) → se van
  al volver a pasar `reparar-mojibake.js` (abajo)
- [ ] Comprobar con un invitado: crear/editar/borrar una ficha de lectura y una selección suyas; no ve las del admin;
  `?seleccion=` de una ajena → catálogo vacío; compartir y acciones de lote no aparecen; «Cancelar» de un alta ya
  fusionada → 409. Como admin: vaciar la Papelera pide la contraseña
- [ ] Avisar a BiblioLud de los cambios de respuesta (lista en instructions.txt)
- [ ] Decidir (sigue abierto): `/recursos` sin sesión — afecta también a las imágenes de las fichas de lectura (nombre
  aleatorio como mitigación)

### 0.4867 Encargos I/J/K del revisor externo + autores con «(Author)» (30-dic) — en el NAS
Cuarentena sin borrados a ciegas (I), subidas en segundo plano / descargas firmadas / invitados en árbol y salud (J),
papel y deduplicación por contenido (K) y el rol pegado al nombre del autor. Detalle y cambios para un cliente:
instructions.txt «ENCARGOS I/J/K» y «AUTORES CON EL ROL PEGADO».
- [ ] Desplegar
- [ ] Copia de la base (`node scripts/copia-base.js` o la del PC)
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/reparar-autores-con-rol.js` (seco; PC 30-dic: 771 candidatos,
  312 renombrados, 250 fusionados, 32 repartidos, 85 solo alternativos, 5 a mano, 613 libros) → `--ejecutar`
- [ ] Los 5 «a mano» (American Heritage Dictionary, Michael Hutchins + Gale Group, Springer … Kursad Turksen, The
  Reality of Cold Fusion, «an Sun»): corregir en el panel
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/reparar-mojibake.js` (seco: deben salir solo los 2 autores
  con el alternativo sucio) → `--ejecutar`
- [ ] Avisar a BiblioLud de los cambios de respuesta (lista en instructions.txt «ENCARGOS I/J/K»)

### 0.4872 Encargo 31 de BiblioLud (2-ene) — AF-3 en cinco pasos
- [x] Paso 1: herencia de la marca al ENTRAR en un conjunto marcado (utils/nsfw-herencia.js) — falta desplegar.
- [ ] Paso 2 en el NAS tras desplegar: `sudo docker exec -t gestor-biblioteca node scripts/nsfw-miembros-de-conjuntos.js`
  (no escribe en la base). En el PC, 2-ene: 0 miembros sin marcar en las 7 colecciones marcadas.
- [ ] Paso 3 solo si el ensayo da alguno: copia de la base, lista de excepciones del propietario y --ejecutar.
- [ ] Paso 4: repetir el ensayo con el mismo --excepto.
- [ ] Paso 5 (cambiar el filtro): DECISIÓN PENDIENTE del propietario — ¿un conjunto marcado con algún miembro visible
  aparece para un invitado (solo con sus miembros visibles, sin descripción ni notas) o sigue sin aparecer?

### 0.4871 Encargo 30 de BiblioLud (2-ene) — desplegar y una pasada de recuentos
- Tras desplegar: `node scripts/setup-mongo.js` (índice `idx_coleccion_fecha` y los campos nuevos de colecciones en
  el validador) y la primera pasada de recuentos de COLECCIONES —la hace sola la campaña «recuentos» (activa por
  defecto; ahora también es debida si falta la de colecciones), o ya con
  `sudo docker exec -t gestor-biblioteca node scripts/recontar-libros-entidades.js --ejecutar` (seco sin la opción;
  solo escribe recuentos derivados, ~5 s medido desde el PC). Hasta entonces «Colecciones» sigue con el cálculo lento.
- Compartir exige `ttlMs` (el panel ya lo manda); las escrituras de administrador quedan en registro_actividad (AUX).
- Decisión pendiente tuya: ninguna nueva.

### 0.48709 Encargos 24, 28 y 29 de BiblioLud (2-ene) — desplegar
- Sin datos que tocar. Tras desplegar: repetir el ENSAYO de `referencias-colgantes` (guion versión 2, encargo 28)
  antes de cualquier `--ejecutar`; «Reparar» de Integridad sigue sin pulsarse hasta que BiblioLud lo verifique.
- Encargo 29: los seis scripts de lote (agrupar-en-obra, reunir-numeros-revista, sanear-numeros-revista,
  unificar-serie-revista, relocalizar-documentos, reparar-portadas) ya NO aplican sin un ensayo previo con los mismos
  parámetros (24 h), y los de obras/revistas piden `--esperados` y, por encima de 200, `--forzar-alcance`. Sus
  diarios quedan en `logs/diarios/` (`--deshacer <diario>`). Un script nuevo del catálogo sale «Sin clasificar» de
  IA hasta que se añada a `IA_POR_SCRIPT` (catalogo-scripts.js).

### 0.48708 Encargo 27 de BiblioLud: Integridad, lecturas de admin y descargas anidadas (31-dic) — desplegar
La reparación de Integridad se llevaba la carpeta entera de la ficha repetida (AB-1) y decidía con una foto vieja
(AB-2); un invitado leía rutas de admin con mayúsculas o barra final (AB-3, ABIERTO EN PRODUCCIÓN hasta desplegar);
las descargas y /recursos-firmado entraban en carpetas de fichas anidadas (AB-4, AB-5). Corregido, con AB-6/7/8 y menores.
- [ ] Desplegar (urgente por AB-3)
- [ ] Tarea de DSM de Integridad: SIN `--reparar` (el CLI ya lo rechaza sin `--app-parada`)
- [ ] Tras desplegar, un diagnóstico de Integridad desde el panel y revisar «Duplicados por hash no retirados» antes de Reparar

### 0.48707 Encargo 25 de BiblioLud: referencias colgantes (31-dic) — desplegar y ensayar
Lo que apunta a obras, colecciones, autores, editoriales o documentos que ya no existen (restos de antes del encargo 16).
Ensayo del PC: 599 casos (447 obras con la serie rota, 129 fichas archivadas con el principal fundido después, 9 en
selecciones, 6 casillas de inventario, 3 capítulos archivados, 5 para revisar a mano).
- [ ] Desplegar
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/referencias-colgantes.js --selecciones` y revisar el informe
- [ ] DECIDIR: ¿las 108 obras que tomarían la serie de su ÚNICO tomo? (si no: `--solo-destino-registrado` en ensayo y aplicar)
- [ ] `node scripts/copia-base.js` → `node scripts/referencias-colgantes.js --ejecutar` → repetir el ensayo: solo deben
  quedar los «revisar a mano»
- [ ] A mano: 3 colaboradores sin nombre conocido («Alas tenebrosas», «Villanos victorianos», «El bosque animado»)

### 0.48706 Encargo 23 de BiblioLud: preparar la entrada y PreProceso (31-dic) — desplegar
Agrupar podía sacar ficheros del Inbox con «..» (X-1) y las utilidades aceptaban el Inbox entero (X-2: «eliminar» lo
borraba todo sin Papelera); comprimir montaba el zip en memoria (X-3), aplanar subía las guías y @eaDir (X-4) y expandir
mandaba el original a la Papelera sin verificar ni tratar los volúmenes como uno (X-5). Corregido, con los medios
(X-6…X-13) y dos lecturas nuevas de PreProceso (/preproceso/estado y /preproceso/lotes, solo admin).
- [ ] Desplegar
- [ ] Probar en el NAS «expandir» de un .partN.rar (unar no sabe RAR5: si falla, no toca nada y lo dice)

### 0.48705 Encargo 22 de BiblioLud: compartir, imágenes, reprocesar (31-dic) — desplegar
Los enlaces de compartir se apuntan (colección `enlaces`) y se pueden listar y retirar; el panel elige la caducidad
antes de crear el enlace y avisa de lo marcado para adultos; «a fondo» con lista cerrada, IA gratis y deshacer; las
protegidas no se rehacen ni se borran en lote; imágenes sin pisarse.
- [ ] Desplegar
- [ ] DECIDIR: ¿siguen valiendo los enlaces de compartir de antes del 31-dic (no se pueden retirar uno a uno)?
  COMPARTIR_ANTIGUOS_VALEN=0 los anula todos (hoy 1 = valen)

### 0.48704 Encargo 26 de BiblioLud: segunda revisión de la cookie (31-dic) — desplegar
Un «#» saltaba el filtro de /recursos-firmado (AA-1); las descargas daban la carpeta compartida entera, con lo de la
otra ficha y sus «solo admin» (AA-2), y las pistas de una carpeta «solo admin» (AA-3). Corregido, con los menores.
- [ ] Desplegar (lleva `parseurl` como dependencia directa: el `npm install` del Dockerfile lo pone; ya venía con express)
- [ ] DECIDIR (AA-4): fijar PANEL_TOKEN_SECRET a un valor aleatorio largo en el .env del NAS (hoy NO está: la clave
  sale de las contraseñas). Anula TODOS los QR/enlaces repartidos y cierra las sesiones
- [ ] Opcional: TRUST_PROXY con las IP concretas del proxy de DSM y del PC de BiblioLud (hoy «uniquelocal»)

### 0.48703 Encargo 21 de BiblioLud: Integridad, scripts, cuentas (31-dic) — desplegar
La reparación de Integridad podía mandar a la Papelera el único ejemplar de un libro (V-2, V-22, V-6), decidir la
Cuarentena por tamaño (V-3) y borrar sin Papelera carpetas con ficheros «#…»/«@…» (V-23). Corregido, con lo demás.
- [ ] Desplegar
- [ ] Hasta desplegarlo: NO usar «Reparar» de Integridad; si hay una tarea de DSM con `--reparar`, quitárselo
- [ ] Después, la tarea de DSM: solo diagnóstico (el CLI no comparte el turno con la ingesta de la app)
- [ ] DECIDIR: ¿enseñar en el panel la fecha y el tamaño de la última copia de la base? (solo lectura; hoy las copias
  están en el PC, no en el NAS)

### 0.48702 Encargo 20 de BiblioLud: Conformador, campañas, IA (31-dic) — desplegar
«Completar» para si no avanza; campañas desconocidas 404; política de IA del Conformador; ajustes validados; candado
respetado por las campañas; consumo y tráfico solo admin.
- [ ] Desplegar
- [ ] DECIDIR la IA de serie del Conformador (todas / gratis / ninguna; hoy «todas»): CONFORMADOR_IA en config.js o el
  selector del panel

### 0.48701 Encargo 19 de BiblioLud: revisión de la cookie (31-dic) — DESPLEGAR YA
El testigo de una descarga firmada valía como sesión de la API (de administrador si la ficha la abrió uno): ya
desplegado con el 17, así que es urgente. Corregido T-1..T-7 y los menores (revocaciones en disco, trust proxy a la
red local, caché invalidada al escribir, portadas derivadas NSFW). `/api/descargar` exige ahora sesión o un enlace.
- [ ] Desplegar
- [ ] Probar en el NAS: «🌐 Leer libro» de un libro HTML, una vista compartida por QR (portadas y descarga) y que
  tras «Salir» las imágenes den 401
- [ ] Si algo de la red no llega con su IP real (registro de actividad), poner TRUST_PROXY en .env con la IP del
  proxy (o «true» como antes)

### 0.48700 Encargo 18 de BiblioLud: decisiones del propietario (30-dic) — desplegar
Fichas de lectura de un documento eliminado se conservan y lo dicen (S-1); diagnósticos solo de administrador (S-2);
solo las guías con estructura parten la carpeta madre (S-3). Detalle: instructions.txt «RESPUESTA AL ENCARGO 18».
Sin scripts que ejecutar.
- [ ] Desplegar

### 0.48699 Encargo 17 de BiblioLud: /recursos con sesión por cookie (30-dic) — desplegar cuando BiblioLud lo sepa
Cookie `recursos_sesion` (login / yo / logout), 401 sin sesión, 403 a invitados en sidecars, material «solo admin», fichas
ocultas y notas ajenas; vista compartida con `?s=`; libros HTML por `/recursos-firmado/` (`html_url`). Detalle:
instructions.txt «RESPUESTA AL ENCARGO 17». Sin scripts que ejecutar.
- [ ] Desplegar (con `RECURSOS_CON_SESION=0` en .env si BiblioLud aún no está listo: pone las cookies pero no las exige)
- [ ] Probar en el NAS un libro HTML real («🌐 Leer libro») y una vista compartida por QR, con y sin sesión
- [ ] Comprobar que el proxy de BiblioLud reenvía `Cookie` y `X-Forwarded-Proto: https` (si no, la cookie sale sin Secure)

### 0.48698 Encargo 16 de BiblioLud: autores, editoriales, obras, colecciones y ubicaciones (30-dic) — desplegar
Toda entidad retirada o fundida se archiva antes de borrarse; fusionar rellena huecos del destino; quitar/rol en lote exigen
lista o `todos`; renombrar reindexa; enriquecer autor comprueba el nombre; ubicaciones sin choques; purga con contraseña.
Detalle: instructions.txt «RESPUESTA AL ENCARGO 16» (y M-16 del 13). Sin scripts que ejecutar.
- [ ] Desplegar y ejecutar `node scripts/setup-mongo.js` (validador + índices `nombres_alt`/`issns_alt`)
- [ ] Decidir: ¿repaso de las fichas de lectura huérfanas ya existentes? (Q-1, solo si se quiere)

### 0.48697 Encargo 15 de BiblioLud: selecciones, fichas de lectura y lotes (30-dic) — desplegar
Re-extraer imágenes ya no quita las fotos de papel (P-1), enriquecer una revista no busca entre libros (P-2), la obra o
colección vacía se retira con copia (P-3), turno común y estado guardado de los trabajos por lotes (P-15/P-16), topes,
avisos y lecturas de admin. Detalle: instructions.txt «RESPUESTA AL ENCARGO 15». Sin scripts que ejecutar.
- [ ] Desplegar
- [ ] Decidir: ¿qué pasa con las fichas de lectura de un documento eliminado? (P-6, hoy se quedan)
- [ ] Decidir: ¿cerrar /integridad/estado a invitados? (P-13, no tocado)

### 0.48695 Encargo 14 de BiblioLud: restos del 30-12 (30-dic) — desplegar
Duplicado sin ruta_base, «sin cambios» que no lo era (Papelera a medias), catalogado_como en Cuarentena, errores de
subidas en segundo plano, quién baja por enlace firmado, segundo ejemplar de un tomo. Detalle: instructions.txt
«RESPUESTA AL ENCARGO 14». Sin scripts que ejecutar.
- [ ] Desplegar

### 0.4869 Encargo 13 de BiblioLud: lo que se quedaba por el camino (30-dic) — desplegar
Reprocesar, sustituir fichero, separar/eliminar versiones y unir capítulos ya no dejan nada solo en la Papelera
(M-1, M-2, M-3, M-11, M-12, M-14, M-15). Detalle: instructions.txt «RESPUESTA AL ENCARGO 13». Sin scripts que ejecutar.
- [ ] Desplegar
- [ ] Pendiente (M-9): el estado de «Unir capítulos» vive en memoria (se pierde al reiniciar) y no hay forma de deshacer
  una unión
- [ ] Pendiente (M-1): el audio y los textos que viajan al reprocesar vuelven como material, no al reproductor/selector

### 0.4868 Encargo 12 de BiblioLud: guiar la ingesta (30-dic) — desplegar
El «📋 Informe del plan» movía ficheros (L-1/L-2) y «empaquetar» reciclaba documentos que no eran láminas (L-15/L-16).
Detalle: instructions.txt «RESPUESTA AL ENCARGO 12». Sin scripts que ejecutar.
- [ ] Desplegar. Hasta entonces NO pulsar «📋 Informe del plan» en el panel (comprobar un plan ya guardado sí es seguro)
- [ ] Decidir L-13: ¿una subcarpeta con solo pistas (idioma, materia…) debe partir el bloque de la madre? Propuesta: no;
  solo las guías con estructura (acción, grupos, adjuntos, colección, sin colección, cabecera/ISSN)

### 0.487 La misma persona con el nombre en otro orden (26-dic) — en el NAS
«Orwell, George» / «George Orwell»: 6.069 parejas, ~25.000 usos en libros. Se queda «Apellido, Nombre» (usuario).
Ingesta arreglada (`resolver-persona` busca por `clave_natural`). Seco en el PC: 6.069 grupos, 6.103 autores se
funden, 765 cambian de grafía.
- [x] Desplegar
- [x] Copia de la base
- [x] `sudo docker exec -t gestor-biblioteca node scripts/depurar-autores.js --fases 4` → revisar → con OK `--fases 4 --ejecutar`
  — **ejecutado 26-dic** (21:56-02:12, 4 h 16 min): 6.071 grupos, 6.105 autores fundidos, 24.969 usos, 765 cambian de
  grafía. Verificado 28-dic: una nueva pasada encuentra 0 grupos.
- [ ] Después: reindexar la búsqueda (los nombres de autor cambian en ~25.000 libros) y dejar que la campaña «sidecars» rehaga los registro.json
- [ ] A mano en Autores: «de Cesarea, Procopio» → «Procopio de Cesarea»

### 0.49 Autores que no son el autor + revisión de títulos (23-dic) — en el NAS
Cuentas («Administrator», «Unknown», «cmolinab»…) y autores que el nombre del fichero desmiente sin duda («Bruno» en
Rayuela). Ingesta arreglada (lector-pdf, lector-epub, autoresConAncla con `protegidos`). En seco desde el PC: **1.527
fichas**, 26 a «Autores por revisar». La pasada de títulos del 22-dic dejó 5 mal («Thorne», «Sierra_ Javier», 3 con
el título de otro libro).
- [x] Desplegar
- [x] `sudo docker exec -t gestor-biblioteca node scripts/reparar-titulo-autor.js --revisar-reparadas` → con OK `--ejecutar`
- [x] `sudo docker exec -t gestor-biblioteca node scripts/reparar-autores-basura.js` → con OK `--ejecutar`
- [x] DESPUÉS: `fusionar-versiones.js` en seco y `--ejecutar` (114 grupos seguros el 23-dic; suma autores, por eso va detrás)
- [x] Hecho 23-dic: 5 títulos revisados, 1.527 autores corregidos (verificado en Atlas), 115 grupos unidos; Vigilante reactivado
- [ ] Panel: «Autores por revisar» (26) y «Título = autor por revisar» (131 revistas)

### 0.47 Título = autor (22-dic) — en el NAS
La ingesta leía «Autor - Título» al revés («Henry Chadwick» como título). Ingesta arreglada (parsear-nombre +
motor-enriquecimiento). En seco desde el PC: **917 fichas** se arreglan y 131 revistas van a revisión.
- [x] Desplegar
- [x] Copia de la base
- [x] `sudo docker exec -t gestor-biblioteca node scripts/reparar-titulo-autor.js` — en seco; crea «Título = autor por revisar»
- [x] Con OK: `… --ejecutar` (23-dic: 910 arregladas); repetir en seco: solo deberían quedar las de revisión
- [x] Después, `fusionar-versiones.js --ejecutar` (23-dic) une las que ahora tienen el mismo título
- [ ] Panel: «Título = autor por revisar» (revistas con la cabecera inventada)

### 0.48 Una ficha por libro: formatos y escaneos como versiones (22-dic) — en el NAS (mueve ficheros, retira fichas)
El PDF, el EPUB y el MOBI del mismo libro (mismo ISBN y título) eran fichas separadas. Ingesta arreglada (paso 5d:
la versión nueva se adjunta a la ficha existente). En seco desde el PC el 22-dic: **5.708 grupos seguros** (2.503 de formatos
distintos), 6.593 fichas sobrantes, ~21 MB; 624 grupos por revisar y 732 de «ISBN compartido».
- [x] Desplegar (la ingesta deja de crear fichas repetidas)
- [x] Copia de la base (`D:\Bibliobak\CopiaBase.ps1`) y del disco
- [x] `sudo docker exec -t gestor-biblioteca node scripts/fusionar-versiones.js` — en seco: grupos, ahorro y selecciones
- [x] Con OK: `… --ejecutar --limite 20`, revisar unas fichas en el panel (selector «📄 Texto», «🗂️ Archivos»)
- [x] `… --ejecutar` (el resto; 22-23-dic, marca de la campaña fijada); repetir en seco: SEGUROS debería quedar en 0. Al acabar esta pasada COMPLETA se
      enciende sola la campaña «Versiones del mismo libro» (ISBN puestos después de la ingesta); comprobar en el panel
      que aparece con sus pendientes
- [ ] Panel: «Versiones por revisar» → «🔗 Fusionar versiones» en los que sean el mismo libro

### 0.49 Títulos de metadatos desmentidos por el ISBN y el nombre del fichero (10-dic) — en el PC o el NAS + panel
«Pagetit», «f01 1..1», «Kluwer»… quedaban como título aunque el Fichero, por el ISBN del libro, y el nombre del fichero
dijeran el bueno (ingesta arreglada: `titulo-libro·tituloDesmentidoPorNombre` en `motor-enriquecimiento` y `reidentificar-doc`).
- [ ] Desplegar (la ingesta en curso deja de producirlos)
- [ ] `node scripts/detectar-titulos-desmentidos.js` — medido desde el PC el 10-dic: **57** → crea la selección
- [ ] Panel: Selecciones → «Título desmentido por ISBN y nombre» → ⚙️ Acciones → «🔎 Extraer ISBN» con «forzar»
- [ ] Repetir el detector: debería quedar en 0

### 0.495 Audiolibro partido por discos: «The Politically Incorrect Guide to the Bible» (14-dic) — NAS + panel
Solo se catalogó el disco 07 (ficha 6b1e6892655bb04393fbf7c5, CDU 82 y sin autor); los discos 01-06 se quedaron en
el Inbox. Ingesta arreglada (`audiolibro·analizarAudiolibro` une los discos del mismo título; guía «audiolibro» = carpeta
entera). El disco 07 ya está copiado otra vez en la carpeta del Inbox.
- [ ] Desplegar
- [ ] Panel: borrar la ficha 6b1e6892655bb04393fbf7c5 (su carpeta `8/82/82/audiolibros/PIG to the Bible - 07` va a la Papelera)
- [ ] `sudo docker restart gestor-biblioteca` (olvida el «ya catalogado» que el Vigilante guarda en memoria)
- [ ] Comprobar: una ficha, 171 pistas en 7 discos, autor Robert J. Hutchinson, CDU 27

### 0.496 Audio de Hot English (y 4 libros) dentro de su ficha (14-dic) — NAS
49 audios de Hot English 2012-2014 catalogados como audiolibros sueltos (15 repetidos) + 4 libros con su audio aparte
(Le Grec Ancien, Treasure Island, Pronunciation of Ancient Greek, Phonétique en dialogues). Ensayo en el PC: 38
documentos reciben su audio, 15 copias idénticas a la Papelera, 53 fichas de audiolibro retiradas, el audio de 2013 05
se recupera de la Papelera (se había perdido del árbol por el fallo de `copiarVerificado`), 0 errores.
- [x] Copia de la base (hecha por el usuario, 14-dic)
- [x] Desplegar
- [x] `sudo docker exec -t gestor-biblioteca node scripts/adjuntar-audio-documentos.js` (ensayo en el NAS: mismo resultado)
- [x] `sudo docker exec -t gestor-biblioteca node scripts/adjuntar-audio-documentos.js --ejecutar` (14-dic; verificado:
      0 fichas de audio de Hot English, pistas en su sitio, nº 133/136/138 rellenados, colecciones de audio borradas)
- [x] Comprobar en el panel: «Hot English nº 132 (2013)» con reproductor (19 pistas) y adjunto «Audio»; la ficha vieja
      6b1f10f4655bb04393fbf90a redirige a ella; las colecciones «Learn Hot English 2013/2014» ya no existen
- [ ] Revisar la selección «Número con audio: fecha o nº a revisar (1)» (nº 120: «febrero 2012» → enero)
- [ ] Opcional: «Hero with a Thousand Faces» (Campbell) y «The Facility Management Handbook» tienen audio aparte con
      otro nombre; si es su material: `--par <audio>:<documento>` (ids en el informe de Claude del 14-dic)

### 0.50 SCOUT, el «comprador» (5-dic) — en el PC, sobre M: (clasifica DENTRO de la unidad, no saca nada)
- [ ] Censo de M: (`node scripts/scout-censo.js "M:\\"`) → revisar las eventualidades con Claude y decidir su trato.
- [ ] Probar decisiones con ejemplos reales de M: (el usuario los va proponiendo). Hechos 5-dic: Pluralsight, Cinema 4D
      R13 (ISO → software) y R15 (envoltorio → _TRAINING), 20th Century Art (obra, ya catalogada entera), Circuit Cellar
      2011 (cabecera + ISSN 1528-0608 del catálogo), Classics of American Literature (_APRENDIZAJE/_AUDIO, incompleto),
      Claude Chabrol (documental 2007), Classic Experiments (capítulos → PreProceso), Collection osez (colección ya existente).
      Después: Death Note vol01-12 (manga en láminas → _COMICS/PreProceso + cbz), Differential Equations Books (materia 517.9).
      d1fe0siga4h.zip (Scientific American 2014 expandida limpia; probado sobre una copia: ejecutar + deshacer).
      Después: Th.Wo.Im.Th.mp3 en la raíz (_INDEFINIDOS), fdr_01/fdr_02.part1 (documental «1of2/2of2» juntado en una
      carpeta), _INCOMPLETOS y _INTERES DUDOSO (probado sobre un árbol sintético: ejecutar + deshacer).
- [ ] DVD1_A_Angus77.part1: `node scripts/scout.js "M:\\DVD1_A_Angus77.part1" --expandir` (seco) → `--ejecutar`
      (borra los .partNN.rar tras expandir y comprobar) → clasificar: debería ir a _INTERES DUDOSO.
- [x] Hechos también (5-dic): Cyrano de Bergerac (audiolibro en 3 discos), Eleni Karaindrou (discografía), Einstein
      (Great Courses en 12 CD), faith_01-06 (serie junta), La Mitad Invisible (programa de TV), i-Fresh (duplicado +
      nota de publicidad), Th.Wo.Im.Th.mp3 por ID3, d1fe0siga4h borra el zip (probado en copia).
- [ ] Probar `--expandir` con un 7z partido real («We Are Legion (1080p HD).m4v.7z.001…») sobre una copia.
- [ ] La anualidad en comprimido (d1fe0siga4h) aún guarda el original en SCOUT/_COMPRIMIDOS_EXPANDIDOS: con la regla
      nueva («se elimina el zip») pasaría por `--expandir` + la anualidad por carpeta. Decidir si se retira esa vía.
- [x] Película o documental contrastado con IMDb local (`scripts/etl-imdb.js` → `imdb.db`, `utils/buscador-imdb.js`,
      `scout·contrastarConImdb`). Probado con un volcado de juguete: FDR → documental 92 %, The Godfather → película.
- [x] `imdb.db` construido en el PC (5-dic, 770 MB, 2,89 M títulos, 6,8 min): `Fichero\imdb.db`. Solo hace falta
      copiarlo al Fichero del NAS si SCOUT llega a correr allí. Rehacerlo con volcados nuevos: `--desde-cero`.
- [ ] Comprimidos de M: con MÍNIMA ACCIÓN (6-dic, `preparar-unidad` lista y decide por peso; ficha `.scout.json`; pendientes
      PC↔NAS con `--lista`): DESPUÉS de ejecutar la clasificación de SCOUT sin descomprimir. Seco primero (dice los GB), luego
      en el NAS, y lo que quede en `pendientes-nas-*.txt`, desde el PC.
- [x] Idioma original (Wikidata P364 → `imdb.db`, `scripts/imdb-idiomas.js`) e idiomas de la copia (pistas mkv/mp4 +
      .srt con idioma, `utils/pistas-video.js`) en la guía de SCOUT (6-dic). Copiar imdb.db al NAS solo si SCOUT corre allí.
- [ ] El censo de M: en marcha se lanzó con el código v1: repetirlo con el actual para la sección de decisiones.
- [ ] Que el vigilante MUESTRE el `scout.aviso` de la guía al ingerir (hoy solo queda escrito en `_guia.json`).
- [ ] Seco: `node scripts/scout.js "M:\\" --fichero "U:\Fichero\fichero.db"` → revisar `logs/scout/informe-*.txt`.
- [ ] `--ejecutar` (todo queda en `M:\SCOUT\<categoría>`; deshacer con `--deshacer <diario>`).
- [ ] Más adelante: llevar `SCOUT/_EBOOKS|_REVISTAS|_COMICS|_AUDIOLIBROS/Inbox` al Inbox y `…/PreProceso` a PreProceso.
- Fase 2: IMDb hecho (ver arriba); pendientes TMDB (sinopsis/carteles) y MusicBrainz.

### 0.53 «null» escrito como texto en las fichas (1-dic) — en el NAS (borra entidades basura, no libros)
Algunos modelos de IA responden "null"/"None"/"N/A" como texto: rechazo por esquema con `año_edicion`, y una editorial
«null» (84 libros el 1-dic, y subiendo hasta desplegar), autores «NONE»/«n/a», sinopsis y palabras clave «N/A»/«-», un
título «NONE». Arreglado en la ingesta (`motor-catalogo·sanearValoresDeTexto`, `resolver-editorial`).
- [x] Desplegar (fc5e41f o posterior)
- [x] Copia de la base
- [x] `sudo docker exec -t gestor-biblioteca node scripts/sanear-textos-nulos.js` — en seco desde el PC: 4 editoriales
      (84 libros sin editorial), 2 autores (5 libros), 1 colección vacía, 25 libros con campos a limpiar
- [x] `… --ejecutar` y repetir en seco: todo a 0 (hecho 2-dic). Después, para devolver la editorial real a esos 84:
      `scripts/editoriales-por-prefijo.js` (seco y revisar) o la campaña «Huecos de metadatos» ← PENDIENTE

### 0.52 Portadas sin libro catalogadas como artículo o mandadas a ilegibles (26-nov) — en el NAS (borra fichas, mueve ficheros)
Exportación de Calibre en `Inbox/Science & Technology Studies/Computer`: cada carpeta traía `«ISBN - Autor - Título».jpg`
+ `.opf` y casi nunca el libro; la ingesta tomaba la portada por un escaneo. Arreglado en la ingesta
(`utils/portada-sin-libro.js`: se aparta a `PreProceso/_Portadas sin libro/<ruta del Inbox>/`, decisión del usuario;
densidad JPG absurda — «1 ppp» → «página descomunal» — ignorada en `escaneo-a-pdf·dpiJpeg`).
- [ ] Desplegar
- [ ] Copia de la base (`node scripts/copia-base.js` o `D:\Bibliobak\CopiaBase.bat`)
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/apartar-portadas-sin-libro.js` — en seco medido desde el PC:
      365 depósitos de Cuarentena/ilegibles (todos a apartar) + 26 fichas falsas a retirar; 2 + 2 sin pruebas no se tocan
- [ ] `… --ejecutar` y comprobar: esos depósitos fuera de Cuarentena/ilegibles, las 26 fichas borradas (quedan solo
      «Active Directory…» y «Table of Laplace Transforms», que no son de este caso) y `PreProceso/_Portadas sin libro/`
      con las portadas + .opf

### 0.515 PDF escaneados con un ISBN que no es el de su nombre de fichero (26-nov) — en el NAS + panel
La visión pisaba el ISBN escrito en el nombre (ingesta arreglada: `utils/isbn-nombre.js` + `orquestador·imponerIsbnDelNombre`).
- [ ] Desplegar
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/detectar-isbn-nombre-escaneados.js` — medido desde el PC:
      7.480 escaneados, 606 con ISBN en el nombre, **142** con otro ISBN en la ficha → crea la selección
- [ ] Panel: Selecciones → «ISBN del nombre ≠ ficha (escaneados)» → ⚙️ Acciones → «🔎 Extraer ISBN» con «forzar»
- [ ] Repetir el detector: debería quedar en 0 (o solo los que la autoridad rechaza; míralos uno a uno)

### 0.53 Adelgazar la base: Atlas cerca del límite de 512 MB (26-nov) — **HECHO 26-nov** (verificado: 270 MB datos + 38 MB índices = 308 MB)
- [x] Desplegar (la ingesta deja de guardar las alertas de traza; el Conformador usa la firma corta)
- [x] Copia de la base (`node scripts/copia-base.js` o `D:\Bibliobak\CopiaBase.ps1`, que ya copia también la auxiliar)
- [x] `sudo docker exec -t gestor-biblioteca node scripts/adelgazar-bd.js` — en seco medido desde el PC: 77.345 fichas,
      76.008 firmas larga → corta, 140.502 alertas de traza/repetidas, **33,5 MB** menos (442 → ~408 MB)
- [x] `… --ejecutar` y comprobar el tamaño en el Atlas (Database → Biblioteca → Data size + índices)
- [x] **Base auxiliar** (segundo Atlas gratuito, Google Cloud europe-west1 como el principal; ~100 MB fuera → 308 MB)
  - [x] Proyecto + M0 + usuario + Network Access; `MONGO_URI_AUX` en el `.env` del NAS y del PC
  - [x] `mover-a-bd-auxiliar.js` en seco → `--ejecutar` → reinicio → `--ejecutar` → `--borrar-origen --ejecutar`
  - Restaurar: `D:\Bibliobak\RestaurarBase.bat` manda cada colección a su base por su nombre (`-Listar` para ver el plan)

### 0.54 PDF cortos catalogados como libro o revista (23-nov) — en el NAS (mueve carpetas)
- [ ] Desplegar (la ingesta deja de producirlos)
- [ ] Copia de la base
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/cortos-como-articulo.js` — en seco medido desde el PC:
      92 pasan a artículo/capítulo (calendarios y portafolios de Luis Royo, papers de Aspden, críticas de Bordwell…),
      35 se quedan (ganaron un ISBN después, o su cabecera tiene ISSN / otros números)
- [ ] `… --ejecutar --limite 5`, mirar uno en la ficha, y luego `… --ejecutar`
- [ ] Revisar a mano los que se quedaron con ISBN de 1-4 páginas (calendarios Heavy Metal, «Visions», «Dreams»…):
      el ISBN es el del producto completo, el PDF es solo su portada

### 0.55 Obras multivolumen partidas (10-nov) — en el NAS (mueve carpetas de tomos)
- [ ] Desplegar y `sudo docker exec -t gestor-biblioteca node scripts/setup-mongo.js` (campo `titulos_alt` + índice)
- [ ] Copia de la base (y del disco: mueve carpetas)
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/fusionar-obras-partidas.js` — revisar la lista de SEGUROS
      (medido en lectura: 37 grupos, 129 tomos; entre ellos Science and Its Times 1-3 + 4-7)
- [ ] `… --ejecutar` y comprobar en Obras un par de ellas (carpeta única, CDU de la obra)
- [ ] Revisar a mano la selección «Obras partidas por revisar» (270 pares: tomos repetidos, sin editorial que lo
      confirme, totales distintos…) y fusionar en Obras con «⛙ Fusionar» las que lo sean

### 0.56 Preprints de arXiv catalogados como revista (10-nov) — en el NAS (mueve carpetas)
- [ ] Desplegar y `sudo docker exec -t gestor-biblioteca node scripts/setup-mongo.js` (índice `arxiv.id`)
- [ ] Copia de la base
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/completar-arxiv.js` — revisar la lista (medido en lectura:
      49 documentos, todos en arXiv; 42 dejan de ser revista y salen de su cabecera falsa, 32 CDU nuevas)
- [ ] `… --ejecutar --limite 3`, mirar esos tres en el panel (título, autores, carpeta en articulos/ o libros/), y
      `… --ejecutar` para el resto. Revisar la selección «Completados con arXiv»
- [ ] Opcional: `… --buscar-en-ficheros` (seco: lee la 1.ª página de ~2.100 PDF sin ISBN; guarda guion) y
      `… --buscar-en-ficheros --ejecutar` para los que lleven la marca con un título que no la delataba
- [ ] Decidir si la CDU de las categorías de arXiv debe ganar a una CDU deducida por la IA de otra rama (hoy no: 13 se
      quedan con la suya; 4 de hep-th/gr-qc en 537 «electricidad» en vez de 539.12/530.12)

### 0.57 Lo que quedaba en el Inbox (10-nov) — revisado el 14-nov
- [x] `Inbox/Science` ya no está en el Inbox. Los dosieres web salieron como fichas de material (ruido: se retiran en
      0.58); los .txt/.lit no llegaron a tener ficha
- [ ] Corregir a mano la CDU de «Cutnell, Johnson - Physics 7e HTML» (salió 82; es física, 53)

### 0.58 Fichas de material sin libro (14-nov) — en el NAS (borra fichas y mueve carpetas)
- [ ] Desplegar (la ingesta deja de crearlas; PreProceso inspecciona con IA antes de pasar al Inbox)
- [ ] Copia de la base
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/retirar-material-suelto.js` — revisar la lista (medido en
      lectura: 67 fichas — 41 .txt, 7 .rtf, 18 carpetas, 1 .bin —, ninguna con un libro que conserve sus ficheros: las
      67 carpetas vuelven a `PreProceso/_Material sin libro/`)
- [ ] `… --ejecutar`; comprobar que «Fichas de material que quedan» es 0
- [ ] Repasar `PreProceso/_Material sin libro/`: lo que sea de un libro (los ejemplos de Irvine, el CD de Floyd, el
      curso de latín) se deja junto a su libro; el resto se retira a mano

### 0.596 Comprimidos grandes, anidados y de solo imágenes (15-nov) — en el NAS
- [ ] Desplegar (extracción SIN tope de tiempo mientras avance — solo se para si se atasca `EXTRAER_SIN_AVANCE_MIN`;
      comprobación de espacio; verificación de lo extraído antes de reciclar el original; anidados en la misma pasada;
      zip/rar/7z de solo imágenes → .cbz/.cbr/.cb7 sin abrir (zip de láminas > `CBZ_MAX_BYTES` → se abre y se guía
      «empaquetar»); lo que no se puede abrir se queda en PreProceso con `.NO_SE_PUDO_DESCOMPRIMIR - <nombre>.txt`,
      nunca a Cuarentena; desde el Inbox se aparta a PreProceso)
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/recuperar-comprimidos.js` — revisar (medido desde el PC el
      15-nov: 98 ficheros, 138 GB — 5 de Cuarentena/ilegibles con SCIENCE/DIY/ANTHOLOGIES/NEWS.zip, 2 de «otros»,
      62 artbooks que vuelven como zip y su carpeta abierta va a la Papelera, 2 artbooks grandes que se guían
      «empaquetar», 27 que vuelven a reprocesarse; desde el PC los .7z salían «NO casa» porque el tar de Windows no
      lee LZMA: en el NAS sí)
- [ ] `… --ejecutar` (mueve ~138 GB entre montajes: copia + verificación, tarda) y comprobar que PreProceso abre los
      cuatro zip grandes (log: «abriendo… no se interrumpe mientras avance») y convierte los artbooks en cómics
- [ ] Revisar los «papelera (láminas; ¿ficha duplicada?)»: pueden dar un cbz junto al PDF que se hizo de sus imágenes
- [ ] (16-nov) Desplegar el latido de PreProceso y el arreglo de la verificación de los ISO; comprobar en el log las
      líneas «🧰 PreProceso:»/«⏳ … sigue» y el fichero `PreProceso/_ESTADO PREPROCESO.txt`. Los ISO que dieron
      «extracción incompleta: salieron N de N+1» (Irvine Assembly 4e, Floyd Digital Fundamentals 9e, Floyd Principles
      of Electric Circuits 8e) se reintentan solos a las 6 h o tras reiniciar
- [ ] (16-nov) Desplegar la regla del AUTORUN.INF (CD de programa → software intacto) y el paso a .cbz de los escaneos
      que no se pueden pasar a PDF; comprobar que «Floyd - Electronic Devices CC 7e (2)» se cataloga como 1 registro de
      software (guía puesta a mano; la copia suelta de SOLUTION.ZIP está en la Papelera, 004328), que los otros dos
      ISO de Floyd se guardan como software, y que «calender 2005» y «Tokyo Babylon Post Cards» salen como .cbz
- [ ] (18-nov) IAs de visión nuevas: crear las claves (z.ai, Mistral, DeepSeek, Alibaba Model Studio región internacional)
      y ponerlas en el .env del NAS; `node scripts/comparar-vision.js --listar` y luego `--muestra 30 --informe
      logs/comparar-vision.txt`; activar en el panel solo los que acierten ISBN/título como Gemini. Comprobar el id del
      modelo de DeepSeek con imagen (`DEEPSEEK_MODELO`) y el tope real de imágenes de GLM/Qwen
- [ ] (18-nov) Tras desplegar, activar el Vigilante UNA vez en el panel (crea `logs/estado-vigilante.json`); desde ahí un
      reinicio lo deja como estaba (el log dice «Vigilante ACTIVO al arrancar (como estaba antes del reinicio)»)
- [ ] (17-nov) Desplegar el turno de trabajo pesado (utils/turno-pesado.js) y vigilar que no vuelva el «Killed» (OOM del
      contenedor) con el Inbox lleno: `sudo docker inspect gestor-biblioteca --format '{{.RestartCount}}'` no debe subir;
      el log debe alternar «📥 Procesando» de la ingesta con los pasos de PreProceso
- [ ] (17-nov) Desplegar «la unidad es un libro o un comprimido» (PreProceso parte las carpetas): comprobar que «500+
      Electrical Engineering Books», «600 …» y «Sciences and Mathematics» pasan al Inbox libro a libro y que solo se
      quedan en PreProceso, en su sitio: Oppenheim (booktext07.pdf dañado), Algorithms for Communication Systems (2
      .djvu, no se cosen), los .rar dañados con su aviso; que Adaptive Image Processing y Living Issues in Ethics salen
      cosidos (o se quedan si no pasan la comprobación) y que `PreProceso/_No se pudo descomprimir/` se vacía a su sitio
- [ ] Revisar a mano lo que se quede en PreProceso con su aviso: «Fundamentals Of Electric Circuits.rar» (2 PDF con
      error de CRC: dañado de verdad), «802.11 Wireless Network Site Surveying….rar» (no es un rar reconocible),
      «SOLUTION.ZIP» de Floyd (con contraseña), Oppenheim y los dos .djvu de Algorithms
- [ ] Decidir si se recuperan también los lotes viejos ya abiertos: `--desde 2026-11-09` (1.090 comprimidos del 9-nov)
      y `--desde 2026-10-31` (110); su contenido ya pasó por la ingesta, lo idéntico se detectaría por hash

### 0.595 Libros HTML mal detectados y portadas que no se podían cambiar (15-nov) — en el NAS
- [ ] Desplegar (detector de libros HTML corregido; el editor de imágenes ya ve la portada de las fichas sin `imagenes[]`)
- [ ] Copia de la base
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/revisar-libros-html.js` — revisar (medido: de 6 libros HTML,
      1 no lo es: `6af8d65b…d92c` «Antibiotic Use in the Austere Environment, Part 2», el cajón de *Combat Medical*;
      2 con título basura: «Index of /reference/academic/0849320690/» y «contents.htm»)
- [ ] `… --ejecutar`: la carpeta de *Combat Medical* vuelve a PreProceso; comprobar que *Scuba Diving Explained* llega
      al Inbox y se cataloga como libro HTML, y que lo demás (instaladores .exe, .txt) se queda con su aviso
- [ ] Corregir a mano los dos títulos basura (✏️ Editar)

### 0.59 Fichas que no casan con su fichero (14-nov) — en el NAS
- [ ] Desplegar (la ingesta ya no acepta un resultado por título que solo CONTIENE el título; acciones nuevas en la
      ficha: «🧹 Reidentificar desde el contenido», «🔁 Sustituir fichero», «📂 Abrir carpeta», «📋 Copiar ruta»)
- [ ] En el PC: doble clic en `herramientas\windows\instalar-abrir-carpeta.cmd` y probar «📂 Abrir carpeta» en una ficha
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/detectar-contenido-discrepante.js` — revisar la lista (medido en
      lectura con una aproximación: 706 de 59.861 fichas con ISBN tienen un título sin ninguna palabra en común con su
      fichero; 259 con datos de OpenLibrary/Google Books sin ISBN leído del fichero)
- [ ] `… --ejecutar` → selección «Ficha y contenido no casan (N)»; repasarla con las dos acciones de la ficha
- [ ] Probar con las tres del ISBN 1139002090: `6a58ee72…8f97` (Hobbes on rhetoric, Victoria Silver, capítulo del
      *Cambridge Companion to Hobbes*), `6a58ed5e…8f7c` (Bacon & Rhetoric) y `6a58f6e7…f74e` (Medieval Philosophy,
      McGrade — parece el mismo fichero que `6a58efff…8fbc`: comprobar y fusionar)
- [ ] Pendiente de diseñar: cuando entra el libro entero, reconocer el capítulo suelto que ya está en la biblioteca y
      colgarlo de él (hoy se queda como ficha aparte)

### 0.6 PreProceso, fase 1 (3-nov)
- [x] Crear en File Station la carpeta `BIBLIOTECA DIGITAL/PreProceso` (antes de desplegar: si la crea Docker, es de root)
- [x] Desplegar (cambia docker-compose.yml: el script ya hace down -v / up --build). No interrumpir la construcción
- [x] Comprobar en el log: «🧰 PreProceso: preparando lo que se deje en …»
- [x] Primera prueba: `College Books` pasó entero al Inbox con sus guías (revisado 3-nov)
- [ ] Tres libros cosidos con el front matter en medio (Literature, Strunk, Coaching for Character: no se quitaba el
      prefijo común «KENN»/«STRU»/«Clifford»; arreglado en `ordenarPartesLibro`). Apartados, sin cosido y con
      `STRUbkrm.com` renombrado a `.doc`, en `World Tracker Library/_Apartado College Books/Recoser/College Books`.
      Tras desplegar el arreglo: mover esa carpeta `College Books` a PreProceso (vuelve a coserlos y los pasa al Inbox)
- [ ] `_Apartado College Books/No catalogar`: Office 2003 (5 capítulos sueltos de un libro incompleto), Prof. Gordon
      (.xls de clase), MTH 245 (.mw). Decidir si se borran. `Cosido anterior (descartable)`: los tres PDF mal cosidos

### 0.65 Capítulos colados de Strunk y Coaching for Character (3-nov)
- [ ] Desplegar (filtro de salida de PreProceso + detector de capítulos corregido)
- [ ] Copia de la base: `D:\Bibliobak\CopiaBase.ps1`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/retirar-capitulos-colados.js` (seco: 17 STRU… + 13 Clifford…)
      y luego `--ejecutar`: los ficheros vuelven a `PreProceso/College Books/<libro>`, los documentos se retiran
- [ ] Comprobar en el log que PreProceso los cose y los pasa al Inbox como un libro cada uno
- Los 13 .rtf de Coaching están en la Papelera (`Recycling/001567_…_subcarpeta-vacia`): son los mismos capítulos que
  los PDF; no hacen falta para coser

### 0.67 Libros colados capítulo a capítulo (9-nov) — BD y ficheros
- [ ] Desplegar (unir capítulos + detección en la ingesta + guía «obra» de capítulos → desglose)
- [ ] `sudo docker exec -t gestor-biblioteca node scripts/detectar-capitulos.js` (seco: lista y crea las selecciones
      «Capítulos por unir: …»). Medido desde el PC el 9-nov: 5 grupos seguros — Marks' Basic Medical Biochemistry
      (50), Theory of Machines (27), The Moment It Clicks (9), Elements of Photonics I (3: caps. 1, 2, 8) y II (3:
      caps. 9, 10, 16; ambos INCOMPLETOS)
- [ ] Copia de la base: `D:\Bibliobak\CopiaBase.ps1`
- [ ] Unir: desde cada selección con «📑 Unir capítulos» (ves el plan), o todos los seguros con `--ejecutar`

### 0.66 Libros CHM sin ISBN (5-nov) — solo BD y portadas
- [ ] Desplegar (lector de CHM corregido + portadas al cotejar)
- [ ] Copia de la base: `D:\Bibliobak\CopiaBase.ps1`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/reidentificar-sin-isbn.js --patron "\.chm$" --reintentar`
      (seco: los 61 CHM sin ISBN, todos ya marcados como revisados por la campaña) y luego lo mismo con `--ejecutar`.
      P. ej. 6aeab2c77a2c2ec62a06f1cc: título «A» → «Nanotechnology: Science, Innovation, and Opportunity», ISBN
      978-0-13-192756-8, autor Lynn E. Foster en lugar de «Nanotechnology» / «Science, Innovation and Opportunity»,
      y la portada (una figura apaisada) sustituida por la de su ISBN
- Los CHM sin título ni ISBN legibles (AccessMedicine, algunos Ovid) se quedan con el título de su nombre de fichero
- [x] Ejecutado el 6-nov: 12 ISBN recuperados (Foster bien: ISBN, portada y 4 candidatas), 49 sin ISBN
      (33 son «The Early Church Fathers», sin ISBN de verdad)
- [ ] Tras desplegar el arreglo de títulos rotos sin ISBN (6-nov), repetir con `--reintentar` (seco y `--ejecutar`):
      ~14 CHM con título de página («Ovid: …», «AccessMedicine - Print», «Figure 1-1», «Chapter 10 …») recuperan
      título y autores del fichero o de su nombre, y con ellos se busca la edición por autoridad

### 0.7 Probar LibreOffice en el NAS (3-nov) — no toca la app
- [x] `probar-libreoffice-nas.sh` (3-nov: 5 de 5, 8-15 s por fichero, texto correcto; LibreOffice 7.0.4, 203 MB)
- [ ] Desplegar: la imagen lleva ya LibreOffice (el primer build tarda unos 5 min más)
- [ ] Comprobar tras el despliegue: `sudo docker exec gestor-biblioteca soffice --version`

Diseño de PreProceso en docs/preproceso.md.

### 0.75 Sanear los ISBN de relleno (1-nov) — solo BD y portadas; antes de reactivar el Vigilante
- [ ] Copia de la base en el PC: `D:\Bibliobak\CopiaBase.ps1`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/sanear-isbn-relleno.js`
- [x] `sudo docker exec -it gestor-biblioteca node scripts/sanear-isbn-relleno.js --ejecutar` (2-nov: 198 saneados, 132 con su ISBN real, 0 fallos)

Unos 198 documentos con un ISBN falso (9876543210, 0102030402, 1213141513…) que les trajo título, autores, CDU o portada de otro libro. Después, los de CDU 000 los recoge el Conformador.

### 0.8 Recomponer los libros por capítulos (1-nov) — mueve ficheros y retira ~1.085 documentos
En este orden, **con el Vigilante en pausa**:
- [ ] Desplegar (la ingesta corregida debe estar en marcha antes de reactivar el Vigilante)
- [ ] Copia de la base en el PC: `D:BibliobakCopiaBase.ps1`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/recomponer-desgloses.js`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/recomponer-desgloses.js --ejecutar`
- [ ] En el PC: `powershell -ExecutionPolicy Bypass -File scripts\convertir-partes-word.ps1` y luego con `-Ejecutar -Soffice <ruta de soffice.com>`
- [ ] Antes de reactivar el Vigilante: mirar `Inbox/.../Computers` (49.074 ficheros, sobre todo .htm y .gif)
- [ ] Reactivar el Vigilante; comprobar con `auditar` que no quedan colecciones de capítulos

- [x] `recomponer-desgloses.js --ejecutar` (1-nov: 1.084 retirados, 16 cosidos devueltos, 0 fallos, 0 partes ausentes)
- [x] Student Solutions Manual con `--coleccion` (1-nov: 15 retirados)

Cada libro vuelve a su carpeta del Inbox y lo cataloga la ingesta corregida. Lo retirado pasa por la Papelera.
Seco del PC (1-nov): 29 libros, 1.084 documentos de capítulo, 28 ficheros de Cuarentena, 16 cosidos a rehacer, 3 títulos.
15 libros tienen el entero, 3 se cosen de PDF y 11 necesitan convertir .doc.
Word bloquea de fábrica el formato antiguo de 5 de esos 11 (Islam, West's Business Law, Sustaining the Earth, Sociology
Understanding, Writer's Presence); LibreOffice sin instalar los convierte (5 muestras de 5 el 1-nov).

### 1.1 Libros sin editorial (5.535) — usa APIs, horas
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/reclasificar-editoriales.js --sin-editorial`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/reclasificar-editoriales.js --sin-editorial --ejecutar`

Cascada gratuita (nombre de fichero → Fichero → colección → OpenLibrary → Google). `--ia` añade IA de texto (barata).

### 0.9 Cerrar la comilla perdida de las CDU (29-oct) — solo BD
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/reparar-comilla-cdu.js`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/reparar-comilla-cdu.js --ejecutar`

693 libros + 311 de colecciones/obras/caché («1(73)"20» → «1(73)"20"»). 4 con un paréntesis cortado, a mano: «Rome and Persia in late antiquity» (94(5), «French Revolution in Global Perspective» (9(7), «The politics of voter suppression» (324.7(), «Something like an autobiography» (929(460). Y «Rififi»: CDU a mano 791.43(44) (es cine).

### 1.0 Deshacer los cambios de rama del Conformador (25-oct) — en el NAS (mueve carpetas; copia antes)
- [ ] Copia de la base en el PC: `D:\Bibliobak\CopiaBase.ps1`
- [ ] Desplegar (las reglas nuevas de prioridad/caché/Conformador deben estar en marcha antes)
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/revertir-reclasificacion-conformador.js`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/revertir-reclasificacion-conformador.js --ejecutar`
- [ ] Después: `auditar-cdu.js`

Seco del PC: 1.126 a deshacer (1.113 de rama, 2 engrosadas, 11 de equivalencias ya inservibles); se respetan 203
que la afinaron, 859 que venían de una CDU débil y 257 de la BNE/autoridad.

### 1.1 bis Disolver TXtras (15-oct) — en el NAS (mueve ficheros; copia del disco antes)
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/disolver-txtras.js`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/disolver-txtras.js --ejecutar`

Los 45 «material» → colección «Curso de Latín» (811.124, ficha limpia y sin portada); los 297 libros → su carpeta
CDU normal (o la de su obra), sin `ruta_fija`. Lo que quede en TXtras se lista, no se borra. Después: Refinar CDU
sobre la selección «TXtras · todos» (166 siguen con «82» y varios con CDU mal formada: 1.9.1, 93.04.2…).

- [x] `disolver-txtras.js --ejecutar` (15-oct: 342 fuera, 0 fallos, verificado en disco)
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/limpiar-restos-txtras.js`
- [ ] `sudo docker exec -it gestor-biblioteca node scripts/limpiar-restos-txtras.js --ejecutar` → activar el Vigilante

Restos: 28 copias idénticas (SHA-256) → Papelera; 4 PDF sin catalogar + escaneos Latina Christiana (alumno y
profesor) y Latin Road → Inbox; tablas, Aquino, notas .rtf y .torrent → «Curso de Latín»; HTML/mapas de Gibbon y la
nota de la Cambridge Ancient History → `Material/` de su obra; lo demás (restos de la ingesta) → TXtras entera a la
Papelera.

### 1.2 Carpetas-contenedor (opcional)
- [x] (8-oct: 9 contenedores separados; los «118 anidados» restantes eran miembros de árboles preservados —77 de TXtras, 1 de Oxford Bookworms—, anidados a propósito: ya no se cuentan) `sudo docker exec -it gestor-biblioteca node scripts/reparar-carpetas-anidadas.js --separar` (en seco) y `--separar --ejecutar`

Quedan 118 documentos viviendo dentro de la carpeta de otro y 12 «carpetas-contenedor». Ya no es peligroso (borrar,
reprocesar o fundir versiones respetan lo que hay dentro desde el 7-oct), pero separarlas deja 1 documento ↔ 1 carpeta.
**Mueve carpetas: copia del disco antes.**

### 1.2 bis Prefijo de subida en nombres, títulos e ISBN (8-oct) — en el NAS (renombra ficheros)
- [x] Desplegar (la subida ya no antepone la hora; el lector de ISBN ya no toma cifras dentro de un número más largo).
- [x] Copia; `sudo docker exec -it gestor-biblioteca node scripts/quitar-prefijo-subida.js` (en seco 8-oct: 319 documentos — ficheros
      con «1791441939492-…» delante, algunos títulos y 10 ISBN falsos sacados del prefijo, p. ej. «1791441939» compartido
      por 5 libros) y `--ejecutar`. Los que se quedan sin ISBN los recoge la campaña «Recuperar ISBN que faltan».

### 1.2 ter Descripciones de CDU inventadas (8-oct) — solo BD, IA de texto barata
- [x] Desplegar (la IA describe cada código con la tabla de su clase/división, sus lugares, la descripción del padre y
      la Dewey/LCC de la que salió; no se guarda una que contradiga su división).
- [x] **HECHO 8-oct** (2.466 códigos; 1.076 descripciones nuevas, 771 de IA sustituidas). Importar el **UDC Summary** oficial (es + en, ~2.430 códigos): `sudo docker exec -it gestor-biblioteca node
      scripts/importar-udc-summary.js` (descarga ~40 min la primera vez, a la caché `logs/udcs/`; en seco no escribe) y
      luego `--ejecutar` (usa la caché). Sus códigos pasan a descripción oficial verificada (`fuente:'udcs'`; la de IA
      se copia a `cdu_descripciones_retiradas`) y la IA recibe sus antepasados oficiales como referencia obligatoria.
- [x] `sudo docker exec -it gestor-biblioteca node scripts/regenerar-descripciones-cdu.js` (en seco 8-oct: ~300 incoherentes, p. ej.
      «94(430).085» = «Geología de la Antártida») y `--ejecutar --regenerar` (o sin `--regenerar`: las rehace Mantenimiento
      poco a poco). `--lugar` añade las que nombran otro lugar (más ruidosa: mirar la lista).
- [x] Resultado (8-oct): las 306 se retiraron por la mañana y Mantenimiento rehízo 281 (175 códigos con libros, 441 libros);
      la mayoría mejoraron («94(437)» Chequia ya no es «Geografía de Cataluña»), unas pocas empeoraron («93:327» →
      «Historiografía… España»). El detector era demasiado estricto con la clase 94 (retiraba «Genocidio», «Administración
      Johnson» por no decir «historia»); arreglado: vale cualquier palabra de acontecimiento, época o poder. Las de IA que
      queden mal se tratan en la §4, fase 4 (rehacer por tandas con las referencias oficiales del UDC Summary).
- [x] **Revisar todas las descripciones de IA contra el UDC Summary** (solo descripciones: no cambia ninguna CDU ni mueve
      nada): `sudo docker exec -it gestor-biblioteca node scripts/revisar-descripciones-cdu.js` (en seco: cuenta las
      cortadas —476— y la IA juzga las ~1.400 sospechosas en ~56 llamadas baratas; guarda los veredictos) y luego
      `--ejecutar` (rehace las cortadas y las incoherentes, ~900 llamadas; la vieja a cdu_descripciones_retiradas).
      **Ampliada 8-oct tarde** (caso «930.85(460:73)"1920/30"» = «Historia del mundo antiguo», que es el Dewey 930): ahora
      juzga también las que no nombran lo que DISTINGUE a su código de su padre (1.779) y las escritas «a ciegas» (2.981:
      la IA recibía la clave limpia, sin las comillas de las fechas ni los «:», y confundía años con lugares). Total
      ~6.160 sospechosas → ~250 tandas del juez + ~2.000 a rehacer: varios días de cupo GRATIS (usa la IA que esté activada en el panel; `--solo-gratis` para no gastar nunca, más lento;
      relanzar cada día sigue donde iba). **Causas cortadas**: la IA recibe la notación real; Mantenimiento ya no
      describe la CDU por lotes sin referencias (backfill-descripciones → describirCDU uno a uno).
      Prueba 8-oct con 50: 33 falsas alarmas, 12 a rehacer, 5 «Dewey». Los «Dewey» (`logs/udcs/cdu-con-numero-dewey.txt`)
      son libros cuya CDU es en realidad un número Dewey («363.325 Terrorismo»): pasan a la auditoría de la §4.
- [ ] Estudiar aparte: ~400 libros cuya CDU lleva un auxiliar de lugar que no casa con su materia («321.2(44)» = Francia
      para un libro sobre China); muchos son CDU de la BNE: no se tocan sin revisar. → ver **§4, estrategia de la CDU**.

### 1.3 Al final
- [x] `sudo docker exec -t gestor-biblioteca node scripts/integridad.js --reparar --informe /app/logs/integridad.txt`
      — además resuelve los **11 duplicados exactos** que dejó la verificación de hashes (el otro va a la Papelera, entero).
- [ ] Panel → **Búsqueda → Reindexar** (recoge todos los cambios de títulos, autores y editoriales de estos días).

---

## 2. Revisión a mano en el panel (selecciones)

En Búsqueda: filtrar por la selección; las acciones están en ⚙️ Acciones de la barra de selección.

| Selección | Docs | Qué hacer |
|---|---|---|
| **ISBN de otro libro de la serie (cotejo)** | 1.190 | Su ISBN es probablemente el de otro libro de la serie: 🔎 Extraer ISBN con «forzar», o corregirlo a mano |
| **Colección contradicha por la autoridad** | 370 | Decidir si la colección es la buena |
| **Editorial sin confirmar (sin ISBN, en lugar del maquetador)** | 300 | Ordenar por «Editorial» → por grupos de portadas → ✅ Confirmar editorial o ✏️ Asignar datos |
| **Editorial a revisar — su colección coincide con el prefijo** | 59 | Ídem (los más sospechosos: empezar por estos) |
| **Editorial a revisar (prefijo ISBN)** | 565 | Ídem |
| **Versiones por revisar** | 5.754 (2.705 grupos) | Ordenar por ISBN; si son el mismo libro, 🔗 Fusionar versiones (conserva todos los ficheros) |
| **ISBN compartido** | 1.122 (397 grupos) | Títulos distintos con el mismo ISBN: corregir el ISBN de los que no sean |
| **Autor artefacto sin sustituto** | 15 | Ponerles el autor a mano |
| «CDU de la BNE de otra lengua» / «ISBN de otra lengua» | 17 / 16 | Corregir a mano (de la pasada del 30-sep) |

Y sueltos:
- [ ] Editoriales que sigan separadas siendo la misma → página Editoriales → modo selección → 🔗 Combinar.
- [ ] «El Oro del Los Tigres» → «El oro de los tigres»; «ALMA CAPRICHOS EL MAL POETA» → «Alma. Caprichos. El mal poema».
- [ ] «Hervé This, Pierre Gagnaire»: son dos autores (el lector de menciones no puede distinguirlo de «Apellido, Nombre»).
- [ ] ~48 cabeceras de revista con nombre de fichero (muchas son libros o artículos tipados como revista).

---

## 4. CDU: revisar las equivocadas y sus descripciones — ESTRATEGIA (8-oct)

- [ ] **Revisar posibles CDU equivocadas y descripciones equivocadas** siguiendo esta estrategia.

**Por qué es delicado.** La CDU decide la **carpeta** de cada libro en el disco (`CDU/<cdu>/libros/…`) y el **árbol de
navegación** del panel y de la **copia sin conexión** (USB). Cambiar una CDU **mueve carpetas**: un error se multiplica
(una equivalencia mala mueve cientos de libros a la vez, como la de las clases LCC en septiembre). Por eso: **primero
diagnosticar sin tocar nada, corregir el ORIGEN antes que los libros, aplicar por tandas pequeñas, y verificar**.

**Lo que se sabe (8-oct).** 66.019 libros: 57.661 **sin `cdu_fuente`** (anteriores a que se anotara; origen desconocido),
4.172 del clasificador, 3.850 de la **BNE**, 319 manuales (+ 3.607 con `cdu_manual`), 3.411 en **000**. La caché
`equivalencias_cdu` tiene **10.193 equivalencias aprendidas de la IA sin verificar** (+ 5.347 verificadas): es la vía
por la que un error llega a muchos libros. Descripciones: 306 incoherentes con su división (§1.2 ter).

**Reglas de seguridad (para todas las fases).**
1. Antes de cada fase que escriba: **copia de la base** (`CopiaBase.ps1` en el PC) **y del disco** (`sincronizar-copia.sh --forzar`).
2. Todo en **seco por defecto**; el seco escribe un **informe** (`--informe`) que se revisa antes de `--ejecutar`.
3. **Nunca** se toca una CDU **manual** (rango 4) ni se baja de rango (`utils/prioridad-cdu.js`: manual > impresa >
   BNE > deducida). Una CDU de la BNE solo la cambia una evidencia de rango igual o mayor, o una persona.
4. Las carpetas se mueven **solo** con `reubicarPorCdu` (copia verificada, diario de movimientos, lleva consigo a los
   anidados) y en **tandas** (`--limite 200`), comprobando entre tanda y tanda.
5. Cada cambio deja **`deshacer[]`** (CDU y carpeta de antes) y la selección del lote, para poder revertirlo.
6. Al terminar cada fase: `integridad.js` (diagnóstico), `recolocar-por-cdu.js` en seco (debe dar 0), campaña de
   sidecars al día, **Reindexar**, y **sincronizar la copia USB** (navegación sin conexión al día).

**Fase 1 — Diagnóstico (no escribe nada).** HECHO el script (8-oct): `sudo docker exec -it gestor-biblioteca node
scripts/auditar-cdu.js` → informe en `logs/auditoria-cdu/` (+ detalle .jsonl para la Fase 3); `--selecciones` crea
«CDU sospechosa A/B/C». Lanzarlo DESPUÉS de revisar-descripciones-cdu (usa sus veredictos «Dewey»). Ajustes medidos en
una muestra de 3.000: la LCC pesa menos que la Dewey (va por clase), la informática 004-006 frente a 5/6 no es
contradicción, los auxiliares especiales «.0» son válidos, «hermanos» solo dentro de una OBRA (una serie editorial
mezcla temas), el lugar no se mira en literatura (allí es la nacionalidad del autor). Un script `auditar-cdu.js` que puntúa cada libro con las pruebas que hay
y lo clasifica por **confianza** (alta / media / baja) en un informe y en selecciones (sin mover nada):
   - **contra su propia evidencia**: la Dewey/LCC del libro (tabla determinista), la CDU de la BNE por su ISBN, la
     CDU impresa (CIP), sus materias/palabras clave y su título → ¿coinciden en la **clase** y la **división**?
   - **lugar**: el auxiliar de lugar del código frente a los lugares del título y las materias (`lugarContradice`);
   - **hermanos**: la CDU frente a la mayoritaria de su colección, serie u obra (un tomo de historia entre 20 de
     física es sospechoso);
   - **literatura**: `821.x` (la lengua) frente a la lengua original / nacionalidad del autor;
   - **procedencia**: si la CDU es exactamente la de una equivalencia aprendida **sin verificar** (marca el origen);
   - **descripción incoherente** del código (`descripcionContradice`), como señal más.

**Fase 2 — HECHA en código (9-oct), falta ejecutarla en el NAS.** La auditoría completa (62.211 libros: 5.214 sospecha
alta, 4.057 media) señaló el origen: equivalencias de la IA que la caché servía a todos los libros de un código.
   - **Motor** (`clasificador-cdu·equivalenciaUsable`, usada al leer Y al aprender): no se usa ni se aprende una CDU mal
     formada («193 → 19.035»), una LCC de clase entera aprendida de la IA que no sea la de la tabla («b → 141.4», 467
     libros), el «afinado» de un Dewey que es una DIVISIÓN entera («520 → 522.2», «530 → 530.145», «004 → 004.451…») ni un
     Dewey amplio que cambie de clase («973 → 39(73)», «092 → 821.133.1»). Un Dewey concreto sí puede («652.80151 →
     003.26», «547 → 547»).
   - **Reparación**: `reparar-cdu-contaminada.js` (tercera tanda, con la MISMA regla). Tras el primer lote (9-oct, 200
     libros, técnicamente perfecto: carpetas, portadas e imágenes al día) se corrigió: el Dewey va antes que el LCC en el
     motor (un LCC dudoso, «M27», mandaba «After Nietzsche» a 78), la tabla cubre la filosofía por países (193 → 1(430)), y
     una alternativa sacada de OTRA equivalencia aprendida que no casa con la clase de su código no se aplica (790 libros a
     la selección «CDU por revisar a mano…»; el Conformador pondría lo mismo). Seco final: **3.138 a reparar**, 974 al
     Conformador con IA, 790 a mano, 332 manuales intactos. En el NAS (tras desplegar):
       - [x] copia (CopiaBase.ps1, 9-oct 10:33) y copia de disco de esa noche;
       - [x] primer lote de 200 (9-oct);
       - [x] revisar ese lote con las reglas nuevas: `… reparar-cdu-contaminada.js --revisar-reparados 2026-10-09` (seco: 132
             cambian, sobre todo «1» → «1(430)») y luego con `--ejecutar`;
       - [x] el resto por tandas: `… --copia 20261005-160502 --ejecutar --limite 500`, revisando entre tandas;
       - [x] lotes de 200, 500, 1000, 1000 y 638 (9-oct): 3.344 reparados, todos con carpeta, portada e imágenes al día;
       - [x] revisión del primer lote (132 → 1(430)…);
       - [x] **12-oct: recuperar el detalle de 287** que la reparación recortó por un error de `cduBienFormada` (los
             auxiliares especiales «.0» —82.09, 72.01, 159.9.01— no son CDU mal formadas): tras desplegar,
             `… reparar-cdu-contaminada.js --revisar-reparados 2026-10-09` (seco: 287) y `--ejecutar`;
       - [x] `recolocar-por-cdu.js`: tras desplegar, repetir el seco (debe quedar en ~5: los 68 de TXtras ya no cuentan,
             son de un árbol preservado aunque reorganizar-colecciones les quitara la colección) y entonces `--ejecutar`;
       - [x] **12-oct (tarde)**: tras desplegar, `afinar-cdu.js` (seco y luego `--ejecutar --limite 1000`): afina sin IA
             con los tramos de LCC y el Dewey 19x; y `reparar-cdu-contaminada.js --copia 20261005-160502` en seco: ahora
             también recoge las equivalencias de la IA que COPIARON el número Dewey como CDU donde no coinciden
             («181.5 → 181.5», al-Ghazali entre la estética); y `modernizar-cdu.js` (lenguas antiguas 80x: 807.5 → 811.14).
       - [x] **13-oct**: `corregir-cdu-religion.js` (seco: 21 equivalencias + ~65 libros): la tabla tenía la clase 2 ANTIGUA
             (Dewey 220 Biblia → «22», que hoy es religiones del Lejano Oriente; 230 → «23», hoy hinduismo) → 27. Antes
             de afinar-cdu.js, que ahora solo usa la tabla determinista (nunca la caché: «641.5 → 641.5(540)»).
       - [ ] **13-oct (tarde)**: tablas deterministas mucho más finas (Dewey alineado a 3 cifras en medicina, ingeniería,
             agricultura, hogar, gestión, física, química, deportes…; Dewey fino 515 → 517, 294.3 → 24, 973 → 94(73)…; LCC
             por géneros literarios, BD, G, C, J/K por país, LB, Z; clase 4 antigua → 811.x). afinar-cdu.js consulta ya
             las TABLAS directamente (no el motor). Seco del PC: **4.123** a afinar. Tras desplegar: modernizar-cdu.js
             (clase 4) y afinar-cdu.js, en seco y luego --ejecutar --limite 1000.
       - [x] **13-oct**: referencias oficiales de Dewey y LCC importadas (clasificacion_oficial: 907 secciones DDC + 9.673
             rangos del LC Outline). El LCC se describe ya sin IA con el Outline; el Dewey con IA y referencias. ↻ en las
             tres filas de la ficha. Mantenimiento ya no describe Dewey/LCC por lotes sin referencias.
       - [x] títulos del LCC en español: `… importar-referencias-clasificacion.js --traducir` (IA, ~160 llamadas);
       - [ ] **ORDEN tras c37cccf (revisado 13-oct 13:15 contra logs/scripts del NAS)**: el modernizar-cdu de las 09:54 y el
             afinar-cdu de las 11:47 corrieron ANTES de 5c5199c (quedan 171 libros en la clase 4 antigua) → copia (PC) ·
             [x] modernizar-cdu (15:27) · [x] modernizar-cdu-religion (15:38) · [ ] **modernizar-cdu-religion --rehacer** (seco,
             --ejecutar: la 1.ª pasada dejó 291/299 en «2» a secas; 59 libros → 2-65, 2-1, 221… + 31 de la caché) · modernizar-cdu (seco, --ejecutar) · **modernizar-cdu-religion** (seco, --ejecutar: clase 2 antigua → actual; seco
             del 13-oct: 643 libros + 407 de la caché, 40 dudosas a una selección) · afinar-cdu (seco, --ejecutar hasta 0) ·
             recolocar-por-cdu (seco, --ejecutar)
             · integridad --informe (y --reparar) · reindexar-busqueda · auditar-cdu · revisar-descripciones-cdu (seco).
       - [x] a mano: 6a3b20a71c900068144ebe66 «Ten Physical Applications Of Spectral Zeta Functions» es un LIBRO de Lecture
             Notes in Physics (ISSN de serie 0075-8450) catalogado como revista en la CDU 82, sin carpeta en disco; y dos
             números de «Marketing» (6a3e3957…, 6a3e39a6…, CDU 339.13) con ruta_base 658.8 que no existe en disco.
       - [x] **14-oct**: integridad --reparar (576 ramas vacías); 5 docs erróneos borrados de la base (copia en
             logs/borrados/ del PC) y reingresados por el usuario, salvo «Ten Physical Applications…» y «Numerical
             Analysis», sin fichero. Las 2 carpetas huérfanas (Fotogramas 2014-01, L'Histoire 419) ya reingresadas: la
             próxima integridad --reparar las retira si quedan vacías.
       - [x] `… corregir-tablas-cdu.js` (seco) y `--ejecutar`: la caché tenía 27 «Dewey 070… → 07» (como Manual verificado:
             se servían antes que la tabla corregida) y 66 libros (42 en «07», 24 del cutter LCC en «E» leído como exponente).
       - [x] **15-oct HECHO** (699: 326 ISBN descartados, 54 CDU a reclasificar, 529 con materias retiradas) `… retirar-datos-isbn-ajeno.js` (seco 14-oct: 457 libros con datos de OTRO libro por un ISBN anterior —444
             Osprey con las materias de «Appleby and the Ospreys», novela policiaca, por el ISBN compartido 0140110925—;
             1 CDU heredada: «La conjura de los necios») y `--ejecutar`. El detector (utils/isbn-ajeno.js) también
             actúa en «Extraer ISBN».
       - [ ] `… corregir-siglos-descripciones.js` (seco 14-oct: 354 descripciones de IA con el siglo desplazado —«"19"» =
             «siglo XIX», cuando es el XX—) y `--ejecutar` (IA solo gratis; o `--sin-ia`). La IA ya no puede volver a
             escribirlo: descripcion-cdu.js·sigloIncoherente rechaza la respuesta.
       - [ ] **1.191 libros con la CDU contaminada** (`mantenimiento_firma: pendiente-cdu-contaminada`, de reparar-cdu-contaminada
             del 9-oct) seguían sin reclasificar el 14-oct: el Conformador está APAGADO y su re-clasificar-cdu usaría su
             Dewey/LCC (a veces de otro libro). Ahora la campaña «Refinar CDU» los hace PRIMERO, desde cero (o
             `… refinar-cdu.js --contaminados`). NO encender el Conformador hasta que queden 0 (`--contaminados` en seco lo cuenta).
       - [ ] **Refinar CDU (mínimo 3 cifras)**: 20.768 libros con 000 o 1-2 cifras. Encender la campaña «Refinar CDU»
             (IA solo gratis, escalonada) — o de golpe: `… refinar-cdu.js --sin-ia` (seco) y `--ejecutar` (los
             pasos sin IA: ~17 % de los libros), y después la campaña para el resto con IA. Revisar la selección «CDU
             sin refinar» que deje.
       - [ ] revisión de las descripciones del Dewey (11.644; prueba con 50: 8 incoherentes —«830 = Literatura española»—):
             encender la campaña «🤖🆓 Revisar descripciones Dewey» (solo IA gratis, escalonada), o de golpe
             `… revisar-descripciones-dewey.js --ejecutar` (reutiliza los veredictos del seco).
       - [ ] revisar a mano la selección «CDU por revisar a mano (reparación sin fuente fiable)» (lista en
             `logs/reparar-cdu-desviados.tsv`). Muchas vienen de equivalencias LCC clase+número aprendidas de UN libro
             («f1435 → 09:93»): ese es el siguiente origen a auditar.
   - **Incidente 9-oct (resuelto)**: el seco de esta reparación desde el PC ESCRIBIÓ en la caché (resolverCDU aprende lo
     que resuelve por la tabla): 87 equivalencias pisadas con la de la tabla como «Manual». 62 eran malas (da igual) y 23
     buenas («547 → 547» → «54»): devueltas desde la copia del 5-oct con restaurar-base. Arreglado: `resolverCDU({aprender:
     false})` en los secos y diagnósticos. Por eso hace falta `--copia`: la caché viva ya no tiene las 62 malas.

**Fase 2 (plan original) — Corregir el ORIGEN: la caché de equivalencias.** Antes que los libros. `auditar-equivalencias-cdu.js`
ordenado por **nº de libros que dependen** de cada equivalencia IA sin verificar; revisar las de más uso (a mano o con
la tabla determinista), corregirlas y marcarlas `verificado`. Arreglar una equivalencia arregla todos sus libros en
la fase 3 de una vez y con criterio.

**Fase 3 — Aplicar por niveles de confianza** (siempre con las reglas de seguridad):
   - **A, automático**: hay una evidencia de **mayor rango** que contradice una CDU deducida (BNE o CIP impresa frente a
     IA/caché/crosswalk) → `aplicarCduConPrioridad` (ya existe: Conformador `aplicar-cdu-bne`), por tandas.
   - **B, propuesto**: la Dewey/LCC del propio libro o la equivalencia corregida dan otra CDU de mismo rango → se
     **propone** (selección «CDU propuesta») y se aprueba por grupos en el panel antes de aplicar.
   - **C, a mano**: lugar que no casa, BNE que contradice su materia, hermanos discordantes sin otra prueba →
     selección para revisar; **nunca** automático.
   - Los **000** (3.411) van aparte: no hay CDU que perder; se clasifican con la cascada normal (sin IA primero).

**Fase 4 — Descripciones** (no mueven nada; se pueden hacer ya).
   - **Causa encontrada (8-oct)**: al clasificar un LIBRO con IA, su respuesta (la materia de ese libro) se guardaba
     como descripción del CÓDIGO, y nunca se revisaba: «12 Epistemología y lógica: Willard Van Orman Quine», «908
     Portugal», «572.4 Botánica – Fisiología vegetal» (572 es Antropología física; sus dos libros, de la BNE, están
     bien). **Cortado**: ya no se siembra; la descripción se genera desde el código, con referencias. Por eso las
     ~15.000 descripciones `fuente:'ia'` sin verificar son todas sospechosas, no solo las 306 incoherentes.
   - **Autoridad** (HECHO en código 8-oct, falta ejecutarlo: §1.2 ter): `scripts/importar-udc-summary.js` importa el
     **UDC Summary** oficial (~2.430 códigos; licencia CC BY-SA 3.0, citado en el ⓘ del panel). udcdata.info está
     fuera de línea mientras el Consorcio lo revisa para la MRF12; se usan dos réplicas: español de
     vocabularyserver.com/udc/es (TemaTres, 2019) e inglés + jerarquía de vocabs.rossio.fcsh.unl.pt (Skosmos). Tabla
     completa en `udc_summary`; descripciones `fuente:'udcs'` verificadas; la IA solo para los códigos que no estén,
     con las piezas oficiales (número, antepasados, lugar, lengua) como referencia obligatoria. Cuando el Consorcio
     publique el servicio nuevo (MRF12), repetir la importación desde allí.
   - **CDU que son números Dewey**: `revisar-descripciones-cdu.js` las detecta (la descripción encaja con el Dewey del
     número, no con la CDU: «363.325 Terrorismo», «332.64 Mercado de capitales», «523.12 Cosmología») y las lista en
     `logs/udcs/cdu-con-numero-dewey.txt`. Entran en la Fase 1 (diagnóstico) con prioridad: deciden la carpeta.
   - **Religión (clase 2) en notación anterior a 2000**: 1.978 libros; la clase 2 se reorganizó entera (hoy 23 Hinduismo,
     26 Judaísmo, 27 Cristianismo, 28 Islam, 29 Movimientos espirituales modernos) y no hay traducción mecánica simple.
   - Pendiente: usar `udc_summary` en el diagnóstico de la Fase 1 (una CDU cuyo número principal no esté en el
     resumen ni sea subdivisión de uno suyo es sospechosa).
   - Mientras tanto: `regenerar-descripciones-cdu.js --ejecutar --regenerar` (las 306 incoherentes); después, rehacer
     por tandas las `ia` sin verificar empezando por los códigos con más libros.

**Fase 5 — Verificación final.** Integridad, recolocar-por-cdu en seco = 0, sidecars, Reindexar, copia USB; y una
muestra a mano del árbol de navegación (que las ramas grandes —94, 821, 5x— contienen lo que dicen).

**Que no vuelva a pasar (ingesta).** Al clasificar, contrastar la CDU propuesta con la evidencia del propio libro
(clase de su Dewey/LCC, lugar del título) antes de aceptarla; una equivalencia IA solo pasa a la caché si casa con esa
evidencia; y la descripción del código se genera con referencias (hecho el 8-oct).

---

## 3. Más adelante

- [ ] **Library Genesis** (volcado de su base de datos) → `U:\_DUMPEDCATALOGS\` y su ETL como el de Crossref: el **MD5
      de cada fichero** + ISBN, serie, editorial, idioma → identificar ripeos sin ISBN y sin IA; enlaces a copias para
      Cuarentena y los huecos de colecciones/obras.
- [ ] British National Bibliography (CC0), DNB alemana, Library of Congress (LCC/Dewey → CDU sin IA), Wikidata
      (nacionalidad de autores → CDU de literatura).
- [ ] **ISBN de los DjVu desde su capa de texto** (`djvutxt`): ~96 DjVu sin ISBN.
- [ ] **Imagen Docker en Debian 11**: cuando haya que rehacer la capa de apt, apuntar apt a `archive.debian.org`.
      NO migrar a Debian 12: DSM 6.2.4 → Docker 20.10.3 bloquea `clone3` y Node no arrancaría.
- [ ] **Espacio en Atlas — decidir estrategia en FEBRERO 2027** (medido 14-dic, aplazado por el usuario: la ingesta
      debería bajar de ritmo). Estado: BD principal **339 MB lógicos de 512** (66 %; `biblioteca` 303 MB / 87.862
      fichas, `autores` 28 MB / 93.976), auxiliar 108 MB. Ritmo 30 días: ~650 fichas/día ≈ 2,5 MB/día → a ese ritmo
      se llena a finales de febrero. `adelgazar-bd.js` ya no rasca nada. Reparto medio por ficha (3,4 KB, muestra de
      3.000): `sinopsis` 17 %, `imagenes` 16 % (ruta completa repetida), `alertas_agente` 15 %, `mantenimiento` 12 %,
      `deshacer` 3 %. Palancas, de menos a más esfuerzo (medir primero en seco; copia `copia-base.js` + OK antes de
      aplicar): (1) **autores huérfanos** (más autores que fichas; mirar TODAS las referencias: biblioteca,
      contribuciones, obras, colecciones); (2) **podar `alertas_agente` y `deshacer` antiguos** (~30-50 MB; respetar las
      alertas que lee el código, ver `alertas-informativas.js`); (3) **compactar `mantenimiento`** a solo versiones
      (~20-30 MB); (4) **rutas de imagen relativas** a `ruta_base` (~30 MB, mucho código); (5) plan de pago de Atlas o
      clúster propio para `biblioteca`. Primero volver a medir (`dbStats` + ritmo de los últimos 30 días).

---

## Lo que ya hace el sistema solo (no hay que lanzar nada)

- **Campañas de fondo** (Mantenimiento → Campañas): Sidecars, Recuperar ISBN que faltan, Resolver ediciones pendientes,
  **Cotejar título por ISBN (v2)**, y las tareas del Conformador (aplicar-cdu-bne, re-clasificar-cdu, ubicar-segun-cdu).
- **Integridad** repara sola las imágenes que apuntan fuera de su carpeta y las portadas que no existen.
- **La ingesta** aplica a cada libro nuevo todo lo aprendido: identificación por ISBN y edición, editorial real (una
  sola puerta que reconoce grafías y sellos), autores depurados y menciones explotadas con su rol, títulos limpios
  (sin mención pegada, sin mayúsculas, sin el nombre del fichero; formato Z-Library), idioma por el texto, revistas
  por el nombre, CDU por prioridad y carpeta según la ficha.

---

## Hecho (registro)

### 30-sep → 8-oct
- **Reidentificación y reparaciones** (30-sep/1-oct): 2.587 ISBN recuperados; `reparar-tras-reidentificacion` (fases
  1-15), CDU modernizadas (3.168), carpetas anidadas reparadas, Crossref sin conexión (`crossref.db`) e índice de series.
- **Colecciones** (2-oct): `reorganizar-colecciones` — 20.726 cambios; 673 colecciones retiradas; carpetas → selecciones.
- **Revistas y libros** (5-oct): libros-como-revista (50), revistas-como-libro (124), títulos de los números unificados
  (1.724), cabeceras colapsadas en el catálogo.
- **Editoriales** (5/6-oct): grafías fundidas (1.706 + 524 en la 2.ª pasada, sellos por prefijo ISBN; Montena 569),
  números de revista alineados con su cabecera (595), referencias colgantes reparadas (830), prefijo ISBN (96), triaje (97).
- **Imágenes** (5-oct): 693 documentos (690 de Don Miki) con el carrusel apuntando a la carpeta vieja, reparados.
- **Hashes y versiones** (6/7-oct): 457 hashes nuevos; versiones: 0 fusiones seguras, 3.082 selecciones → 2.
- **Títulos** (7-oct): cotejo que puso títulos de otro libro deshecho (1.122); falsos «títulos originales» (`--revisar-
  existentes`); mención pegada y mayúsculas (1.335); títulos que eran el nombre del fichero (412).
- **Autores** (7-oct): menciones explotadas en personas con su rol (1.391 libros, 1.307 registros), grafías fundidas y
  artefactos fuera (`depurar-autores`, 761 retirados), «Eliminar» con autoría desde el panel (265). Quedan 0 «[?]_».
- **Otros**: separar-autores-fusionados y marcar-autores-basura (0 pendientes), recuperar-titulo-original (7 h, una vez),
  portadas sospechosas revisadas.

### 15 → 29 de septiembre
- **Revistas**: inspección con IA de árboles, sin catálogos de libros, fecha y número por carpeta, portada leída al
  inspeccionar; saneado de los números contaminados.
- **ISBN del fichero** (EPUB/PDF/MOBI: OPF, créditos, CIP, CDU impresa) e **identificación de la edición sin ISBN**
  (Fichero, BNE en línea, OpenLibrary; traductor, colección, indicios; definitiva/provisional/dudosa).
- **CDU por prioridad** (manual > impresa > BNE > deducida) y la carpeta siempre según la ficha; carpetas compartidas
  separadas.
- **Portadas artefacto** detectadas y saltadas en la ingesta; acción «🚩 Portada sospechosa…».
- Campañas nuevas, panel de Campañas sin 504, Dashboard con ediciones por elegir / ISBN provisional / dudoso.
