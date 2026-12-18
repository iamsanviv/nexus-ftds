# Worker de WhatsApp

## Alcance

El worker de envíos no vive en este repositorio. Corre como proyecto/proceso separado en Oracle Cloud. Este documento conserva únicamente el contrato y las invariantes que Nexus FTDs necesita conocer para programar y diagnosticar envíos.

Si esta documentación contradice el estado verificado de Supabase o de la VM, manda el estado real.

## Flujo

```text
Nexus FTDs
  -> mensajes_programados (Supabase)
  -> worker Python
  -> agrupación por owner_id
  -> canal_wa del owner
  -> host + puerto
  -> bridge WhatsApp
  -> destinatario
```

## Ejecución

Históricamente el worker opera como servicio systemd `nexus-worker` en Oracle Cloud y revisa periódicamente mensajes `pendiente` cuyo `enviar_en` ya venció.

No asumir datos de infraestructura estáticos —IP, bridges activos, nombres y hosts cambian— sin verificarlos cuando la tarea sea operativa.

## Un solo consumidor

La cola no fue diseñada originalmente con mecanismo de lease/reclamo por mensaje. Ejecutar dos workers sobre la misma cola puede duplicar envíos. No levantar una segunda instancia del consumidor como arreglo improvisado.

## Paralelismo

El worker procesa por agente. La independencia entre agentes existe para que un volumen grande de un usuario no bloquee a los demás.

El ritmo y los límites deben aplicarse por agente cuando esa sea la intención de negocio; no convertir accidentalmente un límite local en cuello de botella global.

## Enrutamiento

**La identidad del bridge se resuelve por `owner_id`.**

Nunca usar únicamente el puerto como identificador global. Un puerto solo identifica un endpoint dentro de un host; dejó de ser único cuando aparecieron varias máquinas.

El worker debe resolver:

```text
owner_id -> host + puerto
```

Si no puede resolver el host/canal correcto, debe fallar cerrado y no caer silenciosamente a otro bridge.

## Defensa adicional de puertos

Existe/ha existido una restricción de unicidad de puerto como cinturón adicional frente a regresiones de enrutamiento. Aunque `owner_id` sea la identidad correcta, no retirar esa protección sin auditar el worker real y valorar el riesgo.

## Canales

`canales_wa` contiene el vínculo entre dueño y bridge, incluido estado y ubicación. Para diagnósticos, leer el estado actual de la tabla; una tabla copiada en documentación puede quedar obsoleta.

Un mensaje nunca debe salir por el canal de otro owner cuando el canal esperado esté caído.

## Multimedia

El worker resuelve recursos al enviar según su implementación vigente. Históricamente:

- el `worker.py` es **agnóstico al tipo**: baja el archivo a un temporal conservando la extensión de la URL y le pasa la ruta al bridge. Quien decide si algo va como imagen, video, nota de voz o documento es el **bridge**, y lo decide por la **extensión**;
- imágenes están soportadas;
- video (`mp4`, `mov`) funciona de extremo a extremo desde el 20/08/2026, comprobado en teléfono. El worker distingue audio de video con `ffprobe` cuando la extensión es ambigua;
- `webm` no tiene rama en el bridge, pero el worker convierte todo audio a `.ogg` antes de entregarlo, así que no era la causa del defecto de las notas de voz;
- notas de voz: el iPhone las descartaba porque el `.ogg` heredaba tiempos inválidos de la grabación del navegador (y, aparte, no admite estéreo). Desde el 11/11/2026 `convertir_a_ogg` regenera los tiempos y fuerza mono. Ver [[../08-memory/known-issues]] KI-002.

No habilitar una capacidad de frontend porque el formulario la acepte si el worker no sabe entregarla correctamente.

### Caché de multimedia (04/09/2026)

El worker bajaba el archivo **una vez por destinatario**. Un video de 9 MB a 60
personas eran 540 MB de egress para mandar 9 MB. En agosto de 2026 eso consumió
~4 GB de los 5 GB/mes del plan free de Supabase y disparó el aviso de cuota: el
81 % del egress lo generaron 337 envíos de video, el 11 % de los envíos.

Se preparó `media_cache.py` (caché en disco, junto al worker, sin dependencias
nuevas). Los mismos envíos de agosto habrían costado 118 MB: 84 archivos
distintos en vez de 3.571 descargas.

Dos invariantes al integrarla:

- **quien envía NO borra la ruta.** El worker borraba el temporal al terminar;
  con caché eso hay que quitarlo, o no sirve de nada y además puede destruir el
  archivo mientras otro envío lo lee;
- **la clave conserva la extensión**, incluido el fallback `.jpg` que tenía
  `descargar_media`. El bridge decide imagen/video/nota de voz por la
  extensión: una caché que guarde sin ella manda todo como documento;
- **el audio NO se convierte desde el archivo cacheado.** `convertir_a_ogg`
  arma su salida como `ruta + ".conv.ogg"` y ffmpeg corre con `-y`. Con la
  caché, la entrada pasa a ser una ruta COMPARTIDA, así que dos envíos
  simultáneos de la misma nota de voz escribirían y borrarían el mismo `.ogg`
  y uno de los dos saldría corrupto. Se convierte desde una copia local de
  nombre único (`mkstemp`), que no cuesta egress. Antes no podía ocurrir
  porque cada descarga era un `mkstemp` distinto: la caché es la que
  introduce el recurso compartido;
- **la copia a un bridge en OTRA máquina también comparte la ruta, y esta sí
  se rompió en producción.** `_copiar_media()` copia el archivo al mismo
  camino absoluto en el host remoto (`scp ruta ubuntu@host:ruta`). Mientras
  `descargar_media` bajaba a `/tmp`, ese camino existía en las dos máquinas.
  Desde la caché (07/09), el origen es
  `/home/ubuntu/nexus-worker/cache-media/...`, que **no existe en la otra
  VM**, y el `scp` fallaba con «No such file or directory». Se rompió en
  silencio: la última multimedia hacia esa máquina antes del defecto fue el
  05/09 y la siguiente fue el 15/09 — diez días dormido — y esa vez costó 17
  invitaciones de un Zoom que no salieron. Arreglado el 15/09: la copia
  remota vuelve a ir a `/tmp` con nombre único por envío (mismo motivo que el
  `.ogg`: la clave es un hash del contenido, no del destinatario).

La caché es en disco y no en memoria porque el servicio puede reiniciarse entre
lotes, justo entre las dos campañas que más se benefician.


## `audio_nombre`: nota de voz con nombre (17/12/2026)

Si `mensajes_programados.audio_nombre` no es nulo, el worker baja también el trozo (`audio_nombre.url`) y arma la nota con `unir_nombre.unir()` (`vm/worker/unir_nombre.py`, se copia junto a `worker.py`) en lugar de `convertir_a_ogg`, con salida en un temporal de nombre único (misma razón que el `.ogg` de la caché). Ante `ErrorUnion` el mensaje queda en `error` y **no se envía**. Un worker que no conozca la columna mandaría la nota general sin saludo: actualizarlo antes de abrir la función en la web. Detalle en [[../04-features/media-attachments]].

## Sondeo adaptativo (12/09/2026)

`main()` sondeaba la cola cada `CICLO_SEG` (20 s) SIEMPRE, 24/7. Como `ciclo()`
corta con `return` apenas la cola viene vacía, en reposo cada vuelta solo
gastaba dos llamadas —`caducar_comandos()` (PATCH) y `pendientes()` (GET)—,
pero eran ~4.320 vueltas al día. Ese es el gasto PLANO que se vio en la gráfica
de egress: un domingo de 5 mensajes costaba lo mismo que un jueves de 984,
porque no dependía de los mensajes sino del reloj.

El arreglo NO toca esas dos funciones: cuando no hay cola, `main()` duerme
hasta el próximo `enviar_en` (`proximo_pendiente()`), con piso `SLEEP_MIN` (5 s)
y techo por franja de Colombia —`TOPE_DIA` 60 s entre 8 y 22 h, `TOPE_NOCHE`
300 s de madrugada—. Con cola, drena a `CICLO_SEG`. Así las dos llamadas de
reposo bajan de frecuencia solas.

Lo que NO se hizo, a propósito:

- **`cargar_canales()` no se cachea.** Solo se pide cuando SÍ hay mensajes, y
  su frescura sostiene la regla de enrutar por `owner_id`: una lista de canales
  vieja podría mandar por el bridge de un agente que acaba de desvincularse.
- **`chats_sync` pasó a cadencia por RELOJ** (`SYNC_SEG`, 300 s) en vez de por
  número de vueltas. Con el sondeo durmiendo distinto cada vez, atarlo a las
  vueltas lo volvía impredecible; por reloj mantiene su comportamiento de hoy
  (~cada 5 min). Sigue siendo un origen de egress de fondo: si tras esto el
  gasto no baja lo suficiente, es el siguiente a medir.

La franja usa hora de Colombia fijando UTC-5 (sin horario de verano), la misma
regla que `hoyISO()`.

## Dónde vive de verdad (verificado 20/08/2026)

- VM1: `ubuntu@141.148.40.31` = `nexus-cloud` (IP interna `10.0.0.74`), llave `~/.ssh/nexus_oracle` desde fuera; ahí está `provisionar.sh`. VM2 (`10.0.0.23`) se alcanza desde VM1 con `~/.ssh/vm2.key`;
- worker: servicio `nexus-worker` en `/home/ubuntu/nexus-worker`;
- bridges: un servicio por agente con plantilla `nexus-bridge@<slug>`, directorio por agente en `/home/ubuntu/nexus-bridges/<slug>` y `provisionar.sh` para dar de alta uno nuevo (tiene guardia anti-duplicados por owner y por puerto);
- **los nueve bridges comparten un único ejecutable**: `/home/ubuntu/whatsapp-mcp/whatsapp-bridge/whatsapp-bridge-mt`. Cambiarlo los afecta a todos y exige recompilar y reiniciar los nueve servicios;
- la copia de `whatsapp-mcp` que hay en WSL es de desarrollo y **no** es la que corre en producción; no confundirlas al leer código.

## Identidades ocultas (LID) y nombres de usuario

WhatsApp está retirando el teléfono como identificador visible. Con LID —y con los nombres de usuario, en despliegue por países desde julio de 2026— quien escribe llega identificado por una identidad oculta y la app **no muestra su número**.

Medido el 26/08/2026 en los doce bridges: 9.157 chats `@lid` frente a 967 con número. El 99% de esos LID se resuelve a un teléfono real porque whatsmeow mantiene la tabla `whatsmeow_lid_map` (`lid` → `pn`) en el `whatsapp.db` de cada bridge.

**No existe forma de escribirle a alguien conociendo solo su nombre de usuario.** Verificado en whatsmeow: no hay servidor de JID para usernames, `IsOnWhatsApp()` solo acepta teléfonos y no hay función que resuelva un handle a una identidad enviable. Lo único disponible es leer el username de alguien cuyo JID ya se conoce. Lo que sí se puede es registrar a quien **ya escribió**, resolviendo su LID.

Re-verificado el 17/11/2026 contra la última whatsmeow (`v0.0.0-20261116172437-19d61352436f`): sigue igual. Baileys tampoco lo tiene, y en la API oficial de Meta solo se puede enviar a un BSUID que llega por webhook cuando la persona escribe primero; tampoco a un `@username`. Los `whatsapp.db` de los bridges no guardan usernames (`whatsmeow_contacts` solo tiene `push_name`/`full_name`).

## Sincronización de chats recientes

El worker corre además `chats_sync.py`, que cada `SYNC_CHATS` ciclos (15, ~5 min) lee los SQLite de los bridges en **solo lectura** y publica en `chats_recientes` los chats 1:1 de los últimos 30 días con su teléfono ya resuelto.

Decisiones que conviene no deshacer:

- **Lee los SQLite; no le pregunta al bridge.** Los doce bridges comparten un ejecutable: añadirle un endpoint obliga a recompilar y reiniciar los doce, y cada sesión caída se revincula por QR. El worker ya es vecino de los bridges y corre como el mismo usuario.
- **Sube un agente por petición.** Un lote único se cae entero por una sola fila mala. Pasó de verdad: el bridge `juan_narvaez` apunta a un `owner_id` que ya no existe en `auth.users` y viola la FK; aislado, solo falla ese.
- **Filtra números degenerados.** Un LID resolvía a `0`; sin filtro esa fila rompía el CHECK y perdía la sincronización de todo su agente.
- **La poda calcula el corte explícitamente**, no a partir de lo sincronizado: un bridge caído no aporta filas y deducirlo de los datos daría un corte equivocado. El `DELETE` **siempre** lleva filtro.
- **Abre las bases con `nolock=1`, no solo con `mode=ro`.** Los SQLite de los bridges están en `journal_mode=delete`, donde un lector toma candado compartido y **bloquea al escritor**. Con solo `mode=ro` se vio al bridge de Santiago Viveros fallar al guardar una clave de remitente con «database is locked», y ese mensaje se quedó sin descifrar (26/08/2026). Enviar y recibir es lo que no puede fallar; esta sincronización es accesoria. El precio de `nolock=1` es leer a mitad de una escritura: por eso cada bridge va en su propio `try/except` y una lectura corrupta solo salta a ese agente hasta el ciclo siguiente.

`WA_OWNER` del archivo `env` de cada bridge es lo que mapea directorio → agente.

Desde el 17/11/2026 los chats `@lid` sin teléfono conocido no se descartan: van a `chats_sin_numero` en una petición aparte por agente (ver [[../04-features/people-followup]]). Si esa tabla no existe, solo falla esa subida y `chats_recientes` entra igual.

La versión de `chats_sync.py` que corría en las VM el 17/11/2026 (sha256 `c94cd215…`, con la marca de fotos `img`) venía de la rama `claude/project-thread-8sv046`, sin fusionar en `main`. La de la rama `chats-sin-numero` parte de esa.

### `entrante_en`: último mensaje entrante (Leads F4, 2026-10-05)

`chats_recientes.entrante_en` guarda el último mensaje que la persona NOS escribió
(`is_from_me=0`), para «bajaron hoy a tu WhatsApp», la temperatura en Leads y, desde el
21/10/2026, la temperatura de los invitados al programar una actividad (`seguimiento.js`).
Si un bridge no publica `chats_recientes`, esa temperatura queda solo con la asistencia. `ultimo_en`
(= `chats.last_message_time`) no sirve para eso: es el último mensaje del chat en cualquier
dirección, así que se mueve también cuando el agente escribe.

Se calcula en la MISMA consulta de `_chats_de` con una subconsulta
`(SELECT MAX(m2.timestamp) FROM messages m2 WHERE m2.chat_jid=c.jid AND m2.is_from_me=0)`.
Como el `EXISTS (is_from_me=0)` ya exige al menos un entrante, nunca sale NULL. **No agrega
ninguna petición**: es una columna más en el upsert que ya se hacía, a la misma cadencia.
Parche idempotente y copia de referencia en `vm/chats-sync/` del repo.

### `primer_entrante_dia`: primer mensaje de hoy (14/10/2026)

`MIN(datetime(timestamp))` de los entrantes desde la medianoche de Colombia (UTC-5 fijo), en la
misma consulta. `datetime()` normaliza a UTC el texto del bridge para que el filtro, el MIN y la
mezcla LID/número no dependan del desfase con que se guardó (comparar el texto crudo con
desfases distintos da el orden equivocado; probado). Es del día de la ÚLTIMA sincronización: el
panel compara la fecha con hoy. SQL: `sql/2026-10-14_33_primer_entrante_dia.sql` (aplicado).

Instalación: `vm/chats-sync/instalar_chats_sync.py <ruta>` reemplaza el archivo SOLO si el de la
VM es una versión anterior conocida (hash), con respaldo y validación de sintaxis; en VM1 luego
`sudo systemctl restart nexus-worker`. Instalado en VM1 y VM2 el 28/10/2026 (versión con
consulta de una pasada, sha256 `da2c6979…`).

### `entrantes_txt`: texto de lo que te escribieron (28/10/2026)

Para la pregunta antes del link (ver [[../03-domain/activities-followups]]): `[{en, t}]` con los
mensajes recibidos en las últimas 12 h (máx. 15 por chat, 200 caracteres), de la columna `content`
de `messages`. `NULL` = el bridge no tiene esa columna o la VM corre una versión vieja; la base
entonces no pregunta. **Orden de instalación:** primero la migración
`sql/2026-10-28_48_pregunta_link.sql`; un `chats_sync` nuevo contra una tabla sin la columna haría
fallar el upsert de cada agente de esa VM.

**Audios transcritos** (29/10/2026): `messages` del bridge `-mt` guarda de cada adjunto `url`
(CDN `mmg.whatsapp.net`), `media_key` (32 bytes) y `file_enc_sha256`. El `POST /api/download` del
bridge **devuelve 403** («download failed with status code 403»), pero un GET a la `url` guardada
responde 200 (probado en VM1). Por eso `chats_sync` no usa el bridge: baja el `.enc`, verifica el
hash y el MAC y lo descifra él mismo (HKDF «WhatsApp Audio Keys» + AES-256-CBC; `cryptography` si
está, si no `openssl`). Pide a la base `transcripcion_pendiente()` (solo `service_role`; devuelve
el token de Workers AI desde Vault y, desde el 10/11/2026, las personas con seguimiento en curso
con pregunta del link que te escribieron desde la invitación) y transcribe SOLO sus audios posteriores a la invitación: WAV 16 kHz con ffmpeg (la doc
de Whisper no lista formatos) → `whisper-large-v3-turbo` (`language: es`). Quedan en
`entrantes_txt` como «🎤 texto». Tope 8 por vuelta (en VM1 bloquea al worker), 3 intentos por
audio, caché en `~/.nexus-transcripciones.json`; de un audio largo se guardan 500 caracteres
(comienzo y final: lo que decide suele estar al final). Verificado en VM1 y VM2 el 29/10: Whisper
acepta el OGG/Opus tal cual (VM2 no tiene ffmpeg y transcribió bien); la `url` de audios de hace
semanas da 403 (WhatsApp los caduca), irrelevante porque solo se transcribe lo del día. Prueba sin instalar:
`vm/chats-sync/probar_transcripcion.py <slug>`. SQL: `sql/2026-10-29_52_transcripcion_audios.sql`.

**VM2 lo corre aparte** (`vm/chats-sync/correr.py` + `nexus-chats-sync.timer`, cada 5 min):
`chats_sync` solo ve los bridges del disco local y el worker vive en VM1. No leer VM2 por red
desde VM1 (`nolock=1` solo es seguro en disco local) ni levantar un worker en VM2 (duplica
envíos). En VM1 no se instala el timer: ya lo hace el worker.

**Costo de la lectura (28/10/2026).** La consulta original usaba tres subconsultas correlacionadas
por chat sobre `messages`, que no tiene índice por `chat_jid` (PK `id, chat_jid`) y no se le
puede crear uno (solo lectura): en VM2 tomaba ~3 min de CPU por vuelta. Se reescribió como UNA
pasada agrupada (`GROUP BY chat_jid` + `JOIN`): mismo resultado, ~1000× más rápida en una base
sintética de 150.000 mensajes. El timer usa `OnUnitInactiveSec` para contar los 5 min desde que
termina la vuelta. En VM1 la consulta corre DENTRO del worker: medida el 28/10/2026, la versión vieja tardaba
1 min 43 s cada 5 min, y en ese lapso el worker no envía. Instalada la versión rápida ese día.
Medido después (15–28/10 contra 28/10 14:40 UTC–29/10, mensajes ya en cola): las pausas de
100–300 s entre envíos de un mismo agente pasaron de 132 (11,8 por mil) a **0**; el ritmo normal
sigue en 6,9 s/msg y las tandas de 50+ mensajes bajaron de 9,6 a 7,7 s/msg efectivos. Quedan
pausas de 60–100 s (7 por mil), de otra causa aún no identificada.

**Punto de enganche para eventos** (p. ej. notificaciones): una fila de `chats_recientes` cuyo
`entrante_en` cambia ES «esta persona te escribió» (`owner_id` + `telefono`). «Primer mensaje del
día» = `primer_entrante_dia` pasa a una fecha de hoy. «Respondió» = ese `entrante_en` es posterior
al último `enviado_en` de esa persona. El cruce teléfono↔cliente debe usar la misma
normalización que `claveTel` (`public/js/entrantes.js`).

## `comando`: la orden de desvincular se queda encolada

`canales_wa.comando` es cómo el panel le habla al bridge («desvincular»). El bridge la consume y la borra.

**Un bridge que no lee esa columna deja la orden viva indefinidamente.** Pasó el 26/08/2026: Santiago Viveros corría el bridge original de un solo agente, que ni escribe estado/QR ni consume `comando`. Su «Desvincular» quedó guardado; al migrarlo al bridge multi-agente, este arrancó, se emparejó correctamente a las 00:39:34 y **cuatro segundos después consumió la orden vieja y cerró la sesión**. El panel mostró «vinculado» durante esos segundos y luego se congeló.

Antes de vincular a alguien que venía de un bridge que no consumía comandos, comprobar que `comando is null`.

**Arreglado el 27/08/2026** en tres capas, porque una sola no bastaba:

1. `canales_wa.comando_en` guarda cuándo se pidió la orden. La sella un **trigger** (`sellar_comando_canal`), no el panel: `authenticated` solo tiene UPDATE sobre `comando`, y dejarle escribir la fecha permitiría antedatar una orden para que pareciera fresca. El trigger solo la toca cuando el comando CAMBIA, así que un latido del bridge no rejuvenece una orden vieja.
2. El panel (`canal.js`) no acepta la orden si el bridge no da señales de vida, y si a los 20 s nadie la recogió **la retira** y lo dice. Antes volvía a «Vinculado» sin explicar nada: ese era el bug que veía el agente.
3. El worker caduca cada ciclo las órdenes de más de `COMANDO_TTL` (180 s) sin recoger. Cubre el caso de que el agente cierre el panel y no quede nadie del lado del navegador para limpiarla.

`canales_wa.actualizado` es el **latido**: los bridges `-mt` lo reescriben cada ~30 s aunque no pase nada. El panel lo usa para no afirmar «vinculado» sobre una fila congelada — el 26/08/2026 la de Santiago Viveros llevaba un mes sin tocarse y el panel la mostraba como verdad mientras todos los envíos fallaban.

## No todos los canales viven en la misma máquina

`canales_wa` tenía 18 filas el 26/08/2026 y esta VM solo alberga 12 bridges; el resto corre en `10.0.0.23`. El constraint de unicidad de `puerto` es **global**, así que «el siguiente puerto libre en esta VM» no basta: al provisionar hay que elegir uno libre en la TABLA. Un intento de usar el 8093 chocó con el de María José, que corre en la otra máquina.

## Altas automáticas: `altas.py` (29/11/2026)

Al confirmar el aporte (plan activo) la VM1 crea sola el bridge del agente: `vm/altas/` + `sql/2026-11-29_86`.
Una alta por pasada cada 2 min, cupo 20 bridges / 200 MB libres (si no, avisa al admin), puerto libre en la
tabla y en los env locales, verifica la fila y fija `host='localhost'`. Excluye a quien tiene `baja_en`.
Detalle en `vm/altas/README.md`. El runbook manual de abajo sigue sirviendo para VM2 o casos raros.

## Bajas de canal: `bajas.py` (15/09/2026)

Cuando alguien deja la empresa hay que apagar su bridge y devolver su puerto al conjunto disponible. El panel no alcanza la VM, así que lo hace un ejecutor local que sondea la base.

- Unidad: `nexus-bajas.service` + `nexus-bajas.timer`, oneshot cada 2 min, `User=ubuntu`.
- Archivo: `/home/ubuntu/nexus-worker/bajas.py`, solo biblioteca estándar (urllib, no `requests`).
- Consulta: `canales_wa?baja_en=not.is.null&puerto=not.is.null`. Que `puerto` siga puesto ES lo pendiente; ponerlo en `null` es lo que cierra la baja.

**Va aparte de `worker.py` a propósito.** Enviar mensajes es lo único que no puede fallar; una baja ocurre unas pocas veces al año y aguanta dos minutos. Además así se instala en cualquier máquina con bridges, corra o no el worker en ella.

**Hay que instalarlo en LAS DOS máquinas.** Cada ejecutor resuelve el bridge recorriendo `/home/ubuntu/nexus-bridges/*/env` en busca de `WA_OWNER=<uuid>`; una fila cuyo bridge vive en la otra VM no encuentra nada y se deja pendiente. Si solo se instala en una, las bajas de la otra quedan sin ejecutar (el panel lo avisa a los 15 minutos, pero nadie las hace).

**Liberar el puerto = renombrar con punto delante.** `provisionar.sh` rechaza un puerto que aparezca en algún `*/env`, y su glob es `*/`: bash SÍ incluye `fabian.bak/` y NO `.baja-fabian-20260915/`. El `mv $d $d.bak` que sugiere el propio script **no libera nada**. El directorio se archiva, no se borra: dentro va `store/`, la sesión de WhatsApp, por si hay que revertir.

**Seguridad del `sudo`.** `ubuntu` tiene `NOPASSWD: ALL`, así que el ejecutor puede hacer cualquier cosa. Lo que lo contiene: de la base solo se acepta un UUID (validado por regex, usado únicamente como texto a comparar); lo que llega a la línea de comandos es un nombre de directorio de este disco, validado contra `^[a-z0-9][a-z0-9_-]{0,31}$`, con `subprocess.run([...], shell=False)`. Un directorio con nombre raro se salta **antes** de reclamar la fila, para no dejarla en `bajando` sin salida.

### La baja NO quita el dispositivo del teléfono (hecho 05/10/2026)

Apagar y archivar el bridge deja la sesión **viva en el WhatsApp personal del ex-agente**: sigue
como «dispositivo vinculado» hasta que WhatsApp lo caduca solo (~14 días sin conexión). `canales_wa.estado`
queda congelado en `vinculado`, pero es un valor viejo, no una verdad viva (mirar `actualizado`/`ultimo_visto`).

Para cerrarlo del lado del servidor sin depender del ex-agente, se **revive el bridge archivado un momento**
(tiene la sesión en `store/`, reconecta sin QR) y se le manda `desvincular`; whatsmeow hace `Logout()` y el
dispositivo desaparece de su teléfono. Procedimiento, con el directorio archivado `.`<slug> y su puerto (libre):

1. `mv .<slug> <slug>` y `systemctl start nexus-bridge@<slug>`; esperar a que reconecte (en el log entran mensajes).
2. `update canales_wa set comando='desvincular' where owner_id=<uuid>` — DESPUÉS de que reconecte, para que
   el bridge lo consuma antes de que el worker lo caduque (`COMANDO_TTL` 180 s; el bridge sondea cada 60 s).
3. Confirmar: en la base `comando` vuelve a `null` (lo consumió) y `actualizado` se congela (cerró y enmudeció).
4. `systemctl disable --now nexus-bridge@<slug>` y `mv <slug> .<slug>` para restaurar la baja. El puerto sigue libre.

Verificar antes de revivir que no haya `mensajes_programados` en `pendiente` para ese `owner_id`: al reconectar,
el worker podría enviar a su nombre. El único testigo real de que el dispositivo ya no está es la lista de
dispositivos de su teléfono; el log/`Logout()` es la prueba del lado del servidor. Si hubo un bridge duplicado
(`.dup-*`), su sesión suele estar muerta, pero puede quedar como otro dispositivo: cerrarlo igual si aparece.

## Tipo `invitacion_parte` (invitación en serie)

Partes 2..4 de una invitación. El worker no tiene rama propia para este tipo: lo envía como texto con
`media_url` opcional. NO está en `NUEVOS`, así que el tope diario no lo corta (cuenta para el conteo
del día porque `enviados_hoy` cuenta todo lo enviado). La atomicidad de la serie la sostiene el trigger
`mensajes_cancela_partes` en la base, apoyado en el `sigue_pendiente()` que el worker hace antes de
cada envío. Ver `04-features/invitations-attendance.md`.

## Tipo `masivo_parte` (seguimiento de leads en serie)

Mensajes 2..4 de un seguimiento a leads. Igual que `invitacion_parte`: el worker lo envía como texto
con `media_url` opcional y el tope no lo corta (no está en `NUEVOS`). La atomicidad por lead la
sostiene el trigger `mensajes_cancela_serie_lead` (por `campana_id` + `cliente_id` + `enviar_en`; sin
`cliente_id`, por `telefono`). Desde el 15/10/2026 también lo usa el masivo normal con varios mensajes.

## Tope diario y zona horaria

Existe antecedente de un defecto donde el tope diario se calculaba con el día UTC. En Colombia la medianoche UTC ocurre a las 19:00, por lo que consumos nocturnos podían contarse contra el día siguiente y bloquear invitaciones legítimas.

Antes de tocar límites diarios, verificar cómo calcula actualmente la fecha el `worker.py` real. No asumir que el defecto sigue abierto ni que ya fue corregido sin comprobar la VM.

## MCP Oracle

El repositorio define un servidor MCP local en `.mcp.json`:

```text
python3 mcp/oracle/servidor.py
```

El brain describe el sistema. El MCP sirve para verificar/operar la infraestructura. No confundir memoria con estado en vivo.

## Fuente histórica

`contexto-worker.md` conserva contexto detallado anterior. Debe tratarse como documentación histórica hasta verificar los puntos operativos variables.

## Bridge: `comando` y latido a 60 s (2026-10-02)

El bridge (`vigilarComandos` en `main.go`, **REST puro**, sin driver de Postgres)
sondeaba `comando` cada **2 s** (~40.000 req/día por bridge) y latía cada 30 s.
Ese sondeo en vacío era el ~77% del egress y agotó el cupo gratis de Supabase
(5 GB): la API REST empezó a devolver **402** en todo (bridges, worker, panel).
El `execute_sql` del MCP seguía entrando por otra vía, por eso la base se
consultaba pero los bridges no podían leer/escribir.

**Decisión: NO push (LISTEN/NOTIFY), sí subir el sondeo a 60 s.** El bridge es
REST puro; meterle pgx + conexión permanente + credenciales en ~18 VMs no
compensa, porque a escala el que domina es el **latido** (que ambos caminos
mantienen), no el comando. A 50 agentes el push ahorra solo ~1.200 req/día por
agente y además mete 50 conexiones permanentes (de 200 del pooler). El 2 s→60 s
se lleva el ~90% del gasto del bucle con una línea.

Cambio (en el bucle de `vigilarComandos`): latido a `ticks%30==0` (60 s) y
comando con `if ticks%30 != 0 || leerComando()...` (60 s, por corto-circuito de
`||`). Panel (`canal.js`): `LATIDO_VIVO_SEG` 90→180 y `ESPERA_DESV_SEG` 20→90,
o el panel mostraría "sin señal" en falso y "Desvincular" roto. Para el agente
solo cambia que desvincular tarda hasta ~60 s (antes ~2 s).

El trigger `avisar_comando_canal` (NOTIFY en `canal_comando`, migración
`sql/2026-10-02_26_aviso_comando.sql`) quedó creado y probado pero **DORMIDO**:
el bridge no escucha. Es base lista por si se retoma el push; inofensivo (solo
dispara en un cambio real de `comando`) y se puede eliminar sin efecto.
LISTEN/NOTIFY **sí** funciona por el pooler en modo **Session** (5432), no por
Transaction (6543). Verificado 2026-10-02.

**Supabase pasó a Pro (2026-10-02)** para destapar el 402 al instante (el ciclo
gratis no reiniciaba hasta ~el 11). Pro = 250 GB egress (~26× el uso real), así
que el límite deja de ser preocupación; el arreglo de 60 s es holgura/limpieza.

### Trampas del despliegue (si se repite)

- `create`/`drop trigger` sobre `canales_wa` necesita SHARE ROW EXCLUSIVE, que
  choca con cada escritura. Con los bridges vivos el DDL se starva y expira;
  hacerlo con producción detenida o con `lock_timeout` + reintentos.
- Topología: **VM1** = `ubuntu@141.148.40.31` (`nexus-cloud`), 10 bridges, con
  Go+gcc. **VM2** = `10.0.0.23` (`nexus-cloud-2`), 8 bridges, **sin** Go/gcc; se
  alcanza desde VM1 con `~/.ssh/vm2.key`. VM2 recibe el binario por `scp`.
- En VM2 el dir `/home/ubuntu/whatsapp-mcp/whatsapp-bridge` es de **root** →
  escribir ahí con `sudo` (`scp` a `/tmp` + `sudo mv`).
- Binario compartido por todos los bridges de una VM. Se promueve con `mv`
  atómico (seguro con el binario en uso) y se reinicia cada servicio. Un
  reinicio **no** borra sesión (vive en el `store/` de cada agente): reconecta
  sin QR. Los que piden QR ya estaban sin sesión desde antes.
- Build: `export PATH=$PATH:/usr/local/go/bin; CGO_ENABLED=1 go build -o
  whatsapp-bridge-mt.new .` (CGO por `go-sqlite3`). Respaldos:
  `whatsapp-bridge-mt.bak-<fecha>` y `.prev`. Probar siempre en 1 bridge con un
  override de systemd apuntando al `.new` antes de promover.

## Runbook: dar de alta el WhatsApp de un agente nuevo (verificado 13/10/2026)

Hecho así con Laura Sofía Charry (`laura_charry`, puerto 8083): quedó `vinculado` en
menos de un minuto.

**0. Requisitos en la base** (consultar antes de tocar la VM):
`select p.id, p.aprobado, c.puerto, c.estado, c.comando from profiles p left join canales_wa c on c.owner_id = p.id where p.full_name ilike '%<apellido>%';`
- `aprobado = true` (si no, el panel no lo deja entrar y el bridge no le sirve);
- sin fila en `canales_wa`, o con `puerto` nulo; si ya tiene puerto, es una
  **reactivación** (ver «Revertir» más abajo), no una alta;
- `comando is null` (un `desvincular` viejo cerraría la sesión segundos después de
  emparejar — ver «`comando`: la orden de desvincular se queda encolada»).

**1. Elegir puerto:** libre en la **tabla** (la unicidad es global entre las dos VMs):
`select string_agg(puerto::text, ', ' order by puerto) from canales_wa where puerto is not null;`
y además libre en los `env` de la VM donde se provisiona (hay bridges cuyo puerto no
está en la tabla). `provisionar.sh` revisa el segundo; el primero no.

**2. Conectarse a la VM1** (`nexus-cloud`, `141.148.40.31`, IP interna `10.0.0.74`).
Ahí viven `provisionar.sh` y los bridges; no hace falta saltar a VM2.

**3. Comprobar slug y puerto en la VM:**
`ls -d ~/nexus-bridges/<slug> 2>/dev/null; grep -l "WA_PORT=<puerto>" ~/nexus-bridges/*/env`
(ambos deben salir vacíos). Slug: `nombre_apellido`, minúsculas, sin tildes,
`^[a-z0-9][a-z0-9_-]{0,31}$`.

**4. Provisionar — argumentos en este orden y SIN `sudo`:**
`cd ~/nexus-bridges && ./provisionar.sh <slug> <puerto> <owner_id>`
- El orden es **slug, puerto, owner**. (Al primer intento se escribió owner antes que
  puerto: el script lo habría rechazado, pero hay que leer su cabecera, no adivinar.)
- Sin `sudo`: el script se eleva solo para `systemctl`. Con `sudo` la carpeta y el
  `env` quedarían de root y el bridge (corre como `ubuntu`) no podría escribir su sesión.
- El script: crea `~/nexus-bridges/<slug>/{env,store}`, inserta/actualiza la fila de
  `canales_wa` (`estado='sin_vincular'`) y hace `systemctl enable --now
  nexus-bridge@<slug>`. Termina con `OK: <slug> en puerto …`.

**5. Verificar:** `systemctl status nexus-bridge@<slug> --no-pager` → `active (running)`.

**6. El agente escanea el QR:** panel → **Más → Mi WhatsApp**, desde su teléfono
(WhatsApp → Dispositivos vinculados). En la base pasa a `vinculado`.

**7. Confirmar estable:** `journalctl -u nexus-bridge@<slug> --no-pager | tail -30` sin
`logged out` / `device removed`, y en la base `estado='vinculado'`, `comando` nulo.

**Si el bridge va en VM2 (`10.0.0.23`)** — dos diferencias que no se ven a simple vista:
- `canales_wa.host` es lo que le dice al worker (que corre en VM1) a qué máquina
  llamar. Por defecto es `localhost`, y `provisionar.sh` no lo toca: después de
  provisionar en VM2 hay que poner `update canales_wa set host = '10.0.0.23' where
  owner_id = '<uuid>';`. Si no, el emparejamiento por QR funciona (el bridge escribe
  directo en la base) pero **todos sus envíos fallan**, porque el worker los manda a VM1.
  Comprobar desde VM1 que el puerto responde: `curl -s -o /dev/null -w "%{http_code}"
  --max-time 5 http://10.0.0.23:<puerto>/` (cualquier código HTTP sirve). **Solo vale
  DESPUÉS de escanear el QR:** el bridge no abre su servidor HTTP hasta estar vinculado,
  así que antes da `000` aunque todo esté bien (verificado 20/10/2026: Jhon y María José
  sin vincular → `000`; Leonardo y Seleny vinculados → `404`). Compararlo siempre contra
  un bridge vinculado de la misma VM, y correrlo desde VM1, no desde VM2 (el firewall
  solo acepta esos puertos desde `10.0.0.74`).
- **VM2 no tiene `provisionar.sh` ni `~/nexus-worker/.env`** (verificado 20/10/2026): la alta
  se hace a mano repitiendo lo que hace el script, en este orden:
  1. crear la fila desde la base **antes** de arrancar el bridge (el bridge escribe ahí su
     QR y su estado): `insert into canales_wa (owner_id, puerto, estado, host) values
     ('<uuid>', <puerto>, 'sin_vincular', '10.0.0.23') on conflict (owner_id) do update set
     puerto = excluded.puerto, host = excluded.host, estado = 'sin_vincular', comando = null;`
  2. en VM2, comprobar que ningún `env` tiene ya ese `WA_OWNER` ni ese `WA_PORT`;
  3. `mkdir -p ~/nexus-bridges/<slug>/store` y armar `env` con `WA_PORT`, `WA_OWNER` y las
     líneas `SUPABASE_URL` / `SUPABASE_SERVICE_KEY` copiadas con `grep` del `env` de otro
     bridge (sin imprimirlas); `chmod 600`. Todo sin `sudo`;
  4. `sudo systemctl enable --now nexus-bridge@<slug>`.
- Firewall de VM2: acepta desde VM1 (`10.0.0.74`) solo `8092:8094`, `8095:8100` y, desde el
  22/10/2026, `8102:8110` (abierto para Sebastián Ceballos, 8102). Un puerto fuera de esos
  rangos necesita **dos** reglas, o el worker no llega:
  1. `iptables` en VM2, antes del REJECT, y persistirla con `sudo netfilter-persistent save`;
  2. una **Ingress Rule en Oracle** (Security List/NSG de la subred): origen `10.0.0.74/32`,
     TCP, destino el rango. Con solo la de `iptables` el paquete se pierde en la red de
     Oracle (curl `000` por timeout).
  Para probar el camino antes de emparejar, levantar en VM2 un `python3 -m http.server
  <puerto> --bind 0.0.0.0` temporal y hacer curl desde VM1. Si la respuesta es
  `Connection refused` en 0 ms, el paquete ya llegó a la VM. No uses `pkill -f
  "http.server <puerto>"` dentro de un `ssh '…'` que también lance el server: el patrón
  coincide con la propia orden remota y la mata (ssh sale con 255).
- VM2 corre `chats_sync` con el timer `nexus-chats-sync` (`vm/chats-sync/README.md`, desde el
  28/10/2026). Sin él, el agente no tiene «Te escribió», «respondió»
  automático ni subida de temperatura, ni los avisos push que dependen de eso.

Si algo sale mal ANTES de vincular: `sudo systemctl disable --now nexus-bridge@<slug>` y
`mv ~/nexus-bridges/<slug> ~/nexus-bridges/.<slug>-descartado` (el punto delante libera
el puerto para `provisionar.sh`), y `update canales_wa set puerto = null where owner_id = '<uuid>';`.

## Runbook: dar de baja / desactivar un agente

`bajas.py` está instalado como timer de systemd (cada 2 min) en **ambas VMs**
desde el 2026-10-03 (código en `vm/bajas/`), así que la **baja de canal es
automática**: basta marcar `baja_en` y el ejecutor de ESA VM apaga/deshabilita
el bridge, archiva la carpeta (`.baja-<slug>-<fecha>`, lo único que libera el
puerto) y pone `puerto=null`, todo en ≤2 min. La desactivación del **perfil**
sigue siendo un paso aparte en la base.

**Identificar siempre por `owner_id`, NO por el nombre de la carpeta.** Los slugs
mienten: en VM1 `daniela_duarte` sirve a *Sofía Muñoz*, `tatiana` a *Evelin
Gomez*, y hay carpetas sobrantes (`juan_narvaez`, `leonardo_angarita`) sin
servicio. Mapa real:
`for d in /home/ubuntu/nexus-bridges/*/; do grep '^WA_OWNER=' "$d/env"; done`
cruzado con `canales_wa`/`profiles` por `owner_id`.

### A) El agente SE VA — quitar acceso + apagar infraestructura
1. **(Solo si está vinculado)** desvincular su WhatsApp ANTES de la baja:
   `update canales_wa set comando='desvincular' where owner_id='<uuid>';`, esperar
   ~60 s a que el bridge haga logout. Si no, el dispositivo queda
   emparejado-pero-muerto en su teléfono (se quita a mano desde «Dispositivos
   vinculados»).
2. **Baja del canal** — marcar la fila y dejar que el timer la ejecute. **NO
   pongas `puerto=null` a mano:** el timer necesita ver `puerto` todavía puesto
   para tomar la baja.
   `update canales_wa set baja_en=now(), baja_por='<admin uuid>' where owner_id='<uuid>';`
   En ≤2 min `bajas.py` de esa VM apaga/deshabilita/archiva y libera el puerto.
3. **Desactivar el perfil:**
   `update profiles set aprobado=false, rechazado_en=now() where id='<uuid>';`
   El trigger `impedir_cambio_de_rol` se salta cuando `auth.uid() is null`
   (service role). **Baja ≠ borrar:** clientes, ventas, seguimientos e historial
   se conservan.

**Fallback (timer caído):** hacer a mano lo que hace el ejecutor —
`sudo systemctl stop/disable nexus-bridge@<slug>`, `sudo mv
/home/ubuntu/nexus-bridges/<slug> /home/ubuntu/nexus-bridges/.<slug>`
(con punto delante; un `.bak` NO libera el puerto), y luego
`update canales_wa set puerto=null, estado='baja' where owner_id='<uuid>';`.

### B) El agente SE QUEDA pero no usará WhatsApp por ahora — solo dejar de sondear
- Únicamente `sudo systemctl stop nexus-bridge@<slug>` + `disable`. **No**
  archivar la carpeta, **no** tocar `canales_wa` ni `profiles`. Para reactivar:
  `enable` + `start`, y el agente re-escanea el QR desde el panel.

### Revertir — reactivar a alguien dado de baja
1. Perfil: `update profiles set aprobado=true, rechazado_en=null where id='<uuid>';`
2. Canal: `update canales_wa set baja_en=null, baja_por=null, puerto=<n_libre> where owner_id='<uuid>';`
   (elegir un puerto libre **en la tabla**, el constraint de unicidad es global
   entre las dos VMs).
3. Bridge: des-archivar la carpeta (`sudo mv /home/ubuntu/nexus-bridges/.<slug>
   /home/ubuntu/nexus-bridges/<slug>`), `sudo systemctl enable` + `start`, y el
   agente re-escanea el QR desde el panel.

Reactivar a un agente del caso B (solo apagado) es aún más simple: `enable` +
`start` su servicio y re-escanear; no se tocó ni perfil ni canal.

Lo ideal es **instalar `bajas.py`** (timer cada 2 min por VM): automatiza el caso
A desde el panel vía RPC `dar_de_baja_canal`, sin SSH. Ver
`sql/2026-09-15_23_baja_de_canal.sql`. Mientras no esté, este runbook es el
camino.

## Relacionado

- [[../03-domain/messaging-rules]]
- [[../08-memory/dangerous-patterns]]
- [[../08-memory/known-issues]]

## Versión de whatsmeow y error «Client outdated (405)»

El 23/11/2026 a las 18:04 (Colombia) WhatsApp empezó a rechazar la whatsmeow de julio (`Client outdated (405)`) en todos los bridges de VM1 y VM2. El proceso seguía `active (running)` y `canales_wa.estado` seguía en `vinculado`, así que nada lo delataba salvo los `Not connected to WhatsApp` en `mensajes_programados.error`. **«vinculado» no prueba que el canal esté conectado.**

Arreglo: `go get go.mau.fi/whatsmeow@latest && go mod tidy`, compilar `whatsapp-bridge-mt` y reiniciar `nexus-bridge@*`. Compiló sin tocar `main.go` (quedó en `v0.0.0-20261116172437-19d61352436f`).

- Go está en `/usr/local/go/bin`, que no está en el `PATH` de `ubuntu`.
- El código del bridge solo está en VM1 (`~/whatsapp-mcp/whatsapp-bridge`). VM2 tiene solo el binario: se copia el de VM1 (ambas x86_64) con la llave `~/.ssh/vm1_a_vm2`, autorizada en VM2 para eso.
- Respaldos del binario viejo: `whatsapp-bridge-mt.bak-20261124` en las dos VMs. Volver a él deja todo desconectado otra vez.
- Algunos bridges pidieron QR tras el reinicio; no se arreglan reiniciando.

Al cerrar el día, reenviar solo lo que sigue teniendo sentido. Cuando falla una invitación, el worker cancela sus recordatorios, links y confirmaciones con `omitido: la invitación no salió`: si se reenvía la invitación, hay que reactivar también esas filas futuras.

**Tope por plan (29/11/2026):** `TOPE_DIARIO = 500` sigue en worker.py (VM1, `/home/ubuntu/nexus-worker/`), pero `cupo_del_agente` ahora pregunta `rpc/tope_diario` por cuenta (`tope_de`): null = Pro sin tope diario; error de la RPC = se aplica 500. El día ya se calcula con hora de Colombia. Pro tiene en cambio un máximo de 45.000 al mes que sostiene la base (`TOPE_MES`). Ver [[../04-features/aportes]].

**Sin límite (16/12/2026, sql 89):** `tope_diario` devuelve null para todos y salió el trigger del tope mensual. El worker no cambió: ya trata null como «sin tope». Si la RPC falla, el worker vuelve a aplicar 500.
