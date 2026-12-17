# Medios adjuntos en mensajería

## Regla general

La aceptación de archivos debe ser coherente entre interfaz, JavaScript, Storage y worker. Si una capa admite un tipo que otra rechaza, el usuario ve fallos tardíos y poco claros.

## Fuentes que deben coincidir

Históricamente existen al menos tres lugares que describen tipos aceptados:

1. `accept` del `<input>` correspondiente;
2. `TIPOS_OK` en `public/js/masivo.js`;
3. `allowed_mime_types` del bucket de Supabase Storage.

El límite de tamaño del frontend y `file_size_limit` del bucket también deben expresar el mismo contrato.

No habilitar un MIME en una sola capa.

## Columnas de medios en mensajes programados

La documentación histórica distingue:

- `imagen_url`: columna sin uso efectivo en el flujo documentado;
- `media_url`: medio propio de un mensaje/actividad;
- `servicio_id`: permite que el worker resuelva la imagen vigente del catálogo al momento de enviar.

No enviar dos fuentes de imagen simultáneamente para el mismo mensaje salvo que el worker tenga un contrato explícito y probado para decidir precedencia.

## Imagen en el mensaje del link (05/11/2026)

Es de la ACTIVIDAD: `actividades.imagen_enlace`. Al programar, la fila «Enlace de la sala» tiene un chip «＋ Imagen»; solo el dueño de la actividad la pone o la quita (en ajenas se ve la miniatura, sin ✕). Solo imagen, no video. Recordatorios de 1 h y 15 min no la llevan (Sanviv pidió solo el link por ahora).

La base la aplica, no el panel (`sql/2026-11-05_61_imagen_enlace_actividad.sql`): un trigger BEFORE INSERT copia la imagen a cada mensaje `enlace` sin `media_url`, y otro, al cambiar `imagen_enlace`, la propaga a los `enlace` pendientes o retenidos de todos los seguimientos activos (de cualquier agente; security definer porque el dueño no ve filas ajenas por RLS). Una primera versión la ponía por tanda; Sanviv la quiso general para todos los que van a la actividad.

Probado 05/11: el worker entrega `media_url` en mensajes `enlace` (Sanviv lo recibió en su teléfono).

## Imagen de catálogo: resolución tardía

Las imágenes del servicio se resuelven al enviar para que un cambio de catálogo previo al envío use la versión vigente.

Esto contrasta deliberadamente con valores financieros como la comisión de una venta, que sí se congelan históricamente.

**Cada imagen nueva necesita URL nueva (20/10/2026).** La subida pisaba `servicios/<id>.<ext>` con `upsert`, así que la URL nunca cambiaba. La resolución tardía sí entregaba la URL vigente, pero la caché en disco del worker (clave por URL, ver [[../05-integrations/whatsapp-worker]]) y el CDN de Storage (`max-age=3600`) seguían sirviendo el archivo viejo: el panel mostraba la imagen nueva y WhatsApp recibía la anterior (caso «Nivel 0 a Avanzado», resubida el 20/10 16:45 UTC y aún enviada vieja 5 h después). Ahora `subirImagenServicio` sube a `<id>_<timestamp>.<ext>` sin `upsert` y `ui.js` borra la anterior solo después de que el catálogo guardó la nueva. El sufijo va en el nombre, no como `?v=`, porque el bridge decide el tipo por la extensión de la URL. Las imágenes subidas antes del arreglo conservan la URL fija: para que cambien hay que volver a subirlas una vez.

## Audio

La nota de voz ha estado oculta porque existieron casos en los que el archivo subía y el worker lo enviaba, pero WhatsApp no lo reproducía correctamente.

No reactivar audio por presencia de código. Hace falta prueba real de extremo a extremo: subida, envío, recepción y reproducción.

**11/11/2026:** la causa estaba en la conversión del worker (tiempos inválidos heredados de la grabación de Chrome, y estéreo). Arreglada y probada de extremo a extremo desde el panel (iPhone, Android, VM1 y VM2). Detalle y trampas de diagnóstico en [[../08-memory/known-issues]] KI-002.

## Editor de conversación: mensajes reordenables y nota de voz (11/11/2026, rama `mensajes-reordenables-voz`)

Los tres envíos en serie —**masivo**, **invitación de actividad** y **seguimiento a leads**— se editan con el mismo componente, `public/js/burbujas.js`: los mensajes (hasta 4) se ven como burbujas en el orden en que llegan y se reordenan arrastrando ⠿. La grabación vive en `public/js/grabadora.js`.

**Grabación de notas de voz (10–12/12/2026).** Sanviv grabó notas completas que quedaron de 0,4–0,7 s (verificado decodificando los `.webm` del bucket `mensajes`): el micrófono dejaba de entregar audio, el `MediaRecorder` se detenía solo y el segundero seguía. `grabadora.js` (también la usa el masivo) ahora avisa y no guarda si la grabación se detiene sola o el micrófono termina (`ended`), y al terminar decodifica: descarta si la duración real es < 60 % del segundero o si ≥ 50 % de los segundos son ceros exactos (micrófono silenciado por el sistema).
**NO grabar a través de un `AudioContext`.** El PR #140 lo hizo para reconectar el micrófono y en el celular de Sanviv las notas quedaron en ceros desde el segundo 2 hasta el final (3 notas verificadas); en el computador iba bien. Revertido el 12/12: se graba el micrófono directo.
**Micrófono «muted» en el celular (12/12/2026).** Con grabación directa, notas de ~40 s quedaban de ~2 s (una de 4 s sí salía). El celular le quita el micrófono a la página sin cerrarlo (evento `mute` del track: pantalla apagada, cambio de app, llamada, otra app con el micrófono) y el segundero seguía. `grabadora.js` corta en vivo si el track sigue `muted` 1,5 s y dice si la página se ocultó (`visibilitychange`). Causa confirmada por Sanviv: pasaba a WhatsApp (manteniendo el dedo) a leer el guion. Por eso la grabación trae un **guion** (`burbujas.js`, guardado en `localStorage` `nexus_guion_voz`), y en pausa el `mute` no corta: puede salir a copiar y volver; si al reanudar el micrófono sigue `muted`, queda en pausa y avisa sin perder lo grabado.

Tres reglas que pidió Sanviv:

1. **El orden de la lista es el orden de llegada**, sea texto, imagen, video o nota de voz.
2. **Cada mensaje se mueve entero**: su imagen o video viaja con él. Antes la imagen del catálogo quedaba anclada al primer mensaje.
3. **La nota de voz es un mensaje propio, sin texto.** WhatsApp no le pone pie a una nota de voz, y el worker manda el audio y luego el texto por su cuenta; al ser mensajes separados, el orden lo decide el agente. Un mensaje de texto no admite audio adjunto.

`burbujas.js` **no guarda nada propio**: es una vista sobre el estado que ya existía (mensaje 1 + arreglo de los mensajes 2..4), así que la cola y el worker no cambiaron. Una nota de voz es un mensaje con el audio en `media` (`a_<ts>.webm|m4a|ogg` en el bucket `mensajes`, subida al terminar de grabar) y `texto` vacío. El worker decide que es audio por la extensión.

**Formato de WhatsApp en las vistas previas (23/11/2026).** Toda vista previa de un mensaje (burbujas, «✎ Mensajes» de Seguimiento, invitación, plantillas de leads, partes de la serie) pasa por `formatoWa()` de `public/js/formatowa.js`: muestra *negrita*, _cursiva_, ~tachado~, ```monoespaciado```, `código`, citas `> ` y viñetas `* `/`- ` como se ven en el teléfono. Solo afecta la previa: el texto encolado lleva los símbolos y WhatsApp los interpreta. `formatoWa` escapa antes de insertar etiquetas; una previa nueva debe usarla con `innerHTML` en vez de `textContent`/`esc()`, nunca meter el texto crudo en `innerHTML`.

- **Masivo**: el `textarea`, la imagen y la lista de partes siguen en el DOM dentro de un `hidden`; son el estado que lee `enviarSinCandado()`.
- **Leads**: escribe en `bor.mensajes`. La nota de voz queda **dentro de la plantilla** (`plantillas_lead.mensajes[].media`): quien use una plantilla ajena envía la voz de quien la grabó.
- **Invitación**: el mensaje 1 tiene respaldos (plantilla del agente, imagen del catálogo o de la actividad). Ver «El mensaje 1 de la invitación» en [[../03-domain/activities-followups]].

**La vista previa del audio se reproduce desde memoria, no desde la URL (11/11/2026).** Con `<audio src="<url del Storage>">` el reproductor del iPhone se quedaba cargando en 0:00, aunque el archivo estaba bien y se enviaba bien: el webm que graba el navegador no trae duración (`duration = Infinity`) y Safari no lo reproduce por red. `burbujas.js` guarda una copia local (`copiasAudio`: la grabación recién hecha, o un `fetch` → `objectURL` para las ya guardadas) y esa es la que suena. No volver a poner la URL remota directa en el `src`.

Cualquier mensaje sin adjunto propio ofrece «🎤 Nota de voz» en su edición, también el primero: lo convierte en nota de voz sin tener que agregar otro mensaje y borrar ese. Si tenía texto escrito a mano, pregunta antes de reemplazarlo.

Limitación conocida: al mover el mensaje que mostraba la imagen **del catálogo**, esa URL queda copiada en la serie. Si después se cambia la imagen del servicio, el catálogo borra el archivo anterior y esa copia deja de existir (el worker manda entonces solo el texto). Las actividades son del día, así que casi no se nota; en una plantilla de leads no aplica (no hereda del catálogo).

Probado en navegador sin sesión (carga de módulos, reordenar, grabar con micrófono simulado, paneles de masivo y leads, arrastre real en el formulario de actividad). **No probado: ningún envío real con el editor nuevo.**

## Notas de voz «Solo yo» en actividades compartidas (12/11/2026)

Pedido de Sanviv: quien crea una actividad **Global** o **de equipo** elige, **audio por audio**, si su nota de voz la envía cualquiera que programe la actividad («👥 Todos») o solo él («🔒 Solo yo»). Una nota nueva nace **«Solo yo»** (decisión de Sanviv: es su voz; olvidarse de marcarla no debe ponerla en el WhatsApp de otros). Regrabar conserva la marca de la anterior.

- Fuente: `actividades.audios_privados text[]` (URLs). Por URL y no por posición: la marca viaja con el audio al reordenar y vale igual en el mensaje 1 (`imagen`) que en los 2..4 (`serie_invitacion`). Al guardar la actividad se poda a las URLs que siguen en la invitación.
- Dueño (`burbujas.js`, `cfg.privada`): chip discreto en la burbuja y selector «¿Quién la puede enviar?» al editarla. Solo se ofrece con «Compartir con mi equipo» (director) o «Compartir con todos los equipos» (admin) marcado.
- Agente (`cfg.bloqueado`): la nota se ve apagada, con borde punteado, sin número (el número es el orden real de llegada), «🔒 No se envía» y «🎤 Usar mi voz». Su grabación ocupa ese lugar en SU serie (`invitaciones_agente.serie`) y **se guarda al terminar de grabar**, no al programar: queda para las siguientes tandas de esa actividad.
- Envío (`sinBloqueados()` en `seguimiento.js`): se manda el resto del flujo sin la nota. Si la bloqueada era el mensaje 1 (nota de voz sola), el siguiente mensaje pasa a ser el 1; sin siguiente, sale la plantilla sin adjunto.
- Base (`sql/2026-11-12_68_audios_privados.sql`): el trigger `mensajes_audio_privado` rechaza encolar (insert o cambio de `media_url`) una nota privada desde otro `owner_id`. El trigger `actividades_audios_privados` saca la nota de los mensajes **ya programados** por otros si el dueño la pasa a «Solo yo» después: corre los contenidos hacia arriba sobre las mismas filas y omite la última (`omitido:`), porque cancelar una parte intermedia dispararía `mensajes_cancela_partes` y se llevaría las siguientes. Probado con `begin … rollback` el 12/11/2026.
- Pasar de «Solo yo» a «Todos» no agrega la nota a lo ya programado.

## Video

Habilitado en Masivo desde el 20/08/2026. Desde el **08/10/2026: SOLO MP4** (antes también MOV).

El bridge decide el tipo de mensaje por la **extensión del archivo**, no por el MIME que declara el navegador ni por el que guarda el Storage:

| extensión | qué manda el bridge |
|---|---|
| `mp4`, `mov`, `avi` | VideoMessage |
| `ogg` | AudioMessage con PTT |
| `jpg`, `png`, `gif`, `webp` | ImageMessage |
| **cualquier otra** | DocumentMessage |

De ahí las exclusiones deliberadas de la UI:

- **`mov` fuera (08/10/2026)**: el bridge SÍ lo mapea a video, pero WhatsApp no lo entrega aunque el worker diga «enviado» (contenedor QuickTime descartado en silencio) — ver [[../08-memory/known-issues]] KI-013. Se bloquea en tres capas: `TIPOS_ADJUNTO` ya no incluye `video/quicktime`, `validarAdjunto` exige además extensión `.mp4` para video (por si el navegador reporta un `.mov` como `video/mp4`), y el bucket `mensajes` ya no acepta `video/quicktime` ni `video/webm` (solo `video/mp4`);
- **`webm` fuera**: el bridge no tiene esa rama, así que llegaría como archivo adjunto. Es el mismo agujero que afecta a la nota de voz — ver [[../08-memory/known-issues]] KI-002;
- **`avi` fuera**: el bridge sí lo mapea, pero el bucket no acepta ese MIME.

**Ojo: el bridge no es el único que decide.** El `worker.py` clasifica el archivo ANTES; si lo cree audio lo convierte a ogg con `-vn` —que le quita la imagen— antes de que el bridge lo vea. Ahí estuvo el defecto que se cerró el 20/08: ver [[../08-memory/known-issues]] KI-003.

**Dónde se sube video:** el masivo y la invitación de una actividad. Los dos leen la misma lista de tipos, el mismo tope y el mismo validador desde `state.js`, y los dos ponen su `accept` desde esa constante en vez de escribirlo en el HTML — antes se desfasaban y un formulario ofrecía lo que el otro rechazaba.

**El texto viaja como pie del adjunto**, en el mismo mensaje. La única excepción es la nota de voz, que no admite pie y manda el texto aparte.

El `VideoMessage` no manda `Seconds`, `Width/Height` ni miniatura. Faltando eso la vista previa sale sosa, pero el video SÍ se reproduce si el contenedor es MP4 válido.

**`.mov` NO llega aunque el worker diga «enviado» (06/10/2026).** Un `.mov` (contenedor QuickTime,
aunque adentro sea H.264/AAC) se sube al CDN de WhatsApp y el bridge reporta `Media uploaded OK` +
`Message sent true`, pero el cliente del destinatario lo **descarta en silencio**: no muestra nada,
ni un recuadro de error. El mensaje de texto del mismo flujo sí llega, así que se nota cuando un
mensaje con video «desaparece». La fila queda `enviado` en la base: no es un bug de estado, es que
WhatsApp acepta pero no entrega el `.mov`. La mención de «solo MP4 y MOV» más arriba solo quiere
decir que el filtro los ADMITE, no que ambos lleguen; el end-to-end con `.mov` nunca se había
probado a un teléfono real. **Workaround vigente:** subir el video como `.mp4` (confirmado que
llega). **Arreglo pendiente (no aplicado):** que `worker.py` remuxee todo video a MP4 limpio
(`ffmpeg -c copy -movflags +faststart`, sin recomprimir cuando ya es H.264/AAC) antes de
entregarlo al bridge. Ver `08-memory/known-issues.md`.

## Regla operativa

Antes de activar un nuevo tipo de medio:

1. verificar MIME y tamaño en UI;
2. verificar Storage;
3. verificar qué columna/URL llega a `mensajes_programados`;
4. verificar worker real;
5. realizar envío real desde un canal de prueba;
6. comprobar recepción en WhatsApp.

## Código relacionado

- `public/js/masivo.js`
- `public/index.html`
- lógica de mensajes en `public/js/`
- worker externo documentado en `../05-integrations/whatsapp-worker.md`

## Relacionado

- [[mass-messaging]]
- [[../05-integrations/whatsapp-worker]]
- [[../08-memory/known-issues]]
## Nota de voz con nombre (Masivo, 17/12/2026)

Pedido de Sanviv: que cada persona reciba la nota de voz con su nombre al inicio («Hola Jorge» + nota general). Decisiones suyas: la unión la hace el **worker de VM1** (no el navegador: un archivo por persona llenaría el Storage gratis); cada nombre se graba **una vez** y sirve para todos los que se saludan igual (biblioteca por nombre, con «¿Cómo lo saludas?» editable por cliente); quien no tiene nombre grabado recibe el **saludo genérico** (clave `*`); se graba **dentro del Masivo**; primera etapa **solo el admin** y **solo el Masivo**; si el worker no logra unir, **marca error y no envía**.

- Base (`sql/2026-12-17_91_audio_con_nombre.sql`): `audios_nombre` (RLS por dueño, `unique(owner_id, clave)`), `clientes.saludo`, `mensajes_programados.audio_nombre` (jsonb: `url, ini, fin, gan, g_ini, g_fin, g_gan, pausa`). El trigger `mensajes_audio_nombre` exige que el trozo sea del mismo `owner_id` del mensaje y que `media_url` sea audio. `multimedia_para_limpiar` cuenta `audios_nombre` y `audio_nombre` como vigentes (si no, la limpieza mensual borraría los nombres).
- Web: `audionombre.js` mide en el navegador dónde empieza/termina la voz y la ganancia (ventanas de 10 ms; voz = supera pico − 15 dB durante ≥ 100 ms, luego se extiende hasta 50 ms antes y 250 ms después mientras supere pico − 30 dB). El primer criterio (pico − 30 dB) falló en la prueba real: el celular graba 0,4–1 s de soplido a −31 dB antes de hablar y pasaba por voz y guarda los números; la vista previa y el worker usan **esos mismos cortes**. Solo se decodifica con AudioContext; grabar sigue siendo `grabadora.js` (ver «Grabación de notas de voz»).
- Worker: `vm/worker/unir_nombre.py` (ffmpeg; regenera tiempos desde las muestras con `asetpts=N/SR/TB` antes de `atrim`). **Orden de despliegue:** primero el worker en VM1, después la web; un worker viejo ignora `audio_nombre` y mandaría la nota sin saludo.
