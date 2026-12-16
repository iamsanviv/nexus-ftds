# Asuntos conocidos

Este archivo separa defectos abiertos o históricamente abiertos de invariantes ya resueltas. **Verificar estado real antes de afirmar que siguen abiertos.**

## Sistema cerrado · ABIERTO desde 16/12/2026

Supabase quedó pausado por falta de pago (estado INACTIVE). El panel (`public/index.html`) ya no muestra el login: `public/js/cerrado.js` (script clásico, corre antes de `main.js`) muestra `#cerradoScreen` y `main.js` no llama `boot()` mientras `window.NEXUS_CERRADO` sea true. No se borró código. **Para reactivar:** restaurar Supabase (exige pagar lo pendiente) y poner `CERRADO = false` en `cerrado.js`. Respaldo completo del 11/12/2026 en la carpeta de proyecto `respaldo-supabase/`.

---

## KI-001 — Tope diario del worker y zona horaria · CERRADO 06/10/2026

El worker contaba el día en UTC. En Colombia eso cambia de fecha a las 19:00, así que lo enviado de 7pm a medianoche se cobraba al día siguiente y bloqueaba a quien trabaja de noche (fue justo lo que cortó un seguimiento de leads: 232 mensajes de la noche anterior «contaban» contra el día).

**Arreglo aplicado en producción (VM, worker reiniciado):** el arranque del día en `enviados_hoy` usa UTC-5 fijo. Parche idempotente y copia de referencia en `vm/worker/tope_colombia.py` (reemplaza `datetime.now(timezone.utc).replace(hour=0…)` por `datetime.now(timezone(timedelta(hours=-5))).replace(hour=0…)`). Se verificó que el cupo volvió a 220/220. UTC-5 fijo a propósito: Colombia no tiene horario de verano.

**Aviso en la plataforma (`main`):** `data.cuotaDiaria()` (TOPE_DIARIO=220) muestra en el footer del masivo y del seguimiento lo que llevas hoy y, si la tanda no cabe, cuántos no saldrán; el confirm lo repite. Es solo aviso: el enforcement real es del worker.

### La lección, que sobrevive al defecto

El «día» de cualquier tope/corte es el de Colombia, no UTC. Cualquier cálculo de ventana diaria en el worker (que corre en UTC) debe fijar la zona a UTC-5 explícitamente, no asumir la del servidor.

---

## KI-002 — Audio/nota de voz · CERRADO 11/11/2026

La UI ha ocultado o restringido audio porque existieron fallos de reproducción/entrega aunque el worker tuviera conversión PTT.

**Causa principal: marcas de tiempo inválidas en el `.ogg`.** La grabación de Chrome (`MediaRecorder`, webm/opus) trae tiempos irregulares y arranque negativo. ffmpeg los hereda al convertir, y el `.ogg` resultante declara en cada página **menos** audio del que trae (granule position menor que las muestras decodificadas: −312, luego −336, variable). Ogg/Opus no lo permite. ffmpeg lo decodifica sin quejarse; el iPhone lo descarta al recibirlo con **«No se pudo descargar el audio»**.

**Causa secundaria: estéreo.** Una nota de voz estéreo llega y se ve, pero el iPhone responde «Este audio ya no está disponible».

**Lo que NO era:** el perfil de Opus. Con la misma grabación fallaron por igual SILK, híbrido SWB/FB, CELT, 16 kHz, paquetes de 20 y de 120 ms (imitando a WhatsApp). Tampoco el bridge ni la subida: lo que queda en el CDN es idéntico byte a byte a lo enviado.

**Arreglo en producción (VM1, `worker.py`, worker reiniciado):** `convertir_a_ogg` usa `-af asetpts=N/SR/TB -ac 1 -ar 48000 -c:a libopus -b:a 32k -application voip`. Respaldos: `worker.py.bak-20261111-voz-mono` (original), `.bak-20261111-voz-tiempos` y `.bak-20261111-voz-silencio`. El bridge no se tocó.

**NO usar `aresample=async` (incidente del mismo 11/11).** La primera versión del arreglo llevaba `aresample=async=1:first_pts=0` delante de `asetpts`. Ese filtro «respeta» los tiempos de entrada y rellena los huecos con silencio. Una grabación de Leonardo Angarita (49 s de voz) traía un salto de 332 s entre el primer fragmento y el segundo; salió como un audio de 6:21 con 5,5 min de silencio al inicio, a 23 personas de un masivo (WhatsApp mostraba 5:00 porque el bridge recorta la duración a 300 s). `asetpts=N/SR/TB` solo numera las muestras de corrido e ignora los tiempos de la grabación: mismo audio, 49,3 s. Comprobación obligatoria al tocar la conversión: la duración de salida debe coincidir con la del audio decodificado (p. ej. pasándolo a WAV), no con la que declara el contenedor.

**Probado en iPhone real (Sanviv), enviando directo al bridge `santiago_viveros`:** sus dos grabaciones reales de Chrome, reconvertidas con la receta nueva, suenan; con la anterior, no.

**Probado de extremo a extremo desde el panel (11/11/2026, preview de la rama, Sanviv):** grabando en navegador de escritorio, iPhone y Android; recibiendo en iPhone y Android; con los canales de Santiago Viveros y Andrés Calle (VM1) y de Sebastián Ceballos y Leonardo Angarita (VM2); una nota de 4 minutos y tres envíos a la vez. Todo sonó. En la cola: 13 notas, todas `enviado`, sin errores.

**Lo único sin ejercitar:** la rama `.m4a`. Las 13 notas llegaron como `.webm`, también las grabadas en iPhone (su Safari ya graba webm/opus, que `mimeGrabacion` prefiere). Un iPhone con iOS antiguo grabaría `audio/mp4`; ese camino solo se probó con un archivo sintético.

### Trampas de diagnóstico (costaron una salida a producción fallida)

- **«Decodifica con ffmpeg» no prueba nada.** ffmpeg tolera los tiempos inválidos. Lo que hay que medir es, página por página, granule position contra muestras decodificadas: no puede ser negativo ni variar.
- **Un tono sintético no representa una nota de voz.** Generado con `lavfi` trae tiempos perfectos y pasa; por eso una primera prueba con tonos «confirmó» que bastaba el mono, se publicó, y la voz real falló. Probar siempre con una grabación real del navegador.
- **No fusionar a `main` para probar.** Usar la URL de preview de la rama.

**Cosméticos del bridge (sin arreglar):** `analyzeOggOpus` lee `OpusHead` con desplazamientos equivocados y cae al valor por defecto (correcto por casualidad); la duración se redondea hacia arriba; el waveform es sintético.

### Regla

No habilitar audio solo porque exista código parcial. Probar subida, envío, recepción y reproducción real, con voz grabada de verdad. No quitar el filtro de tiempos ni `-ac 1` de la conversión.

---

## KI-003 — Video llega como nota de voz · CERRADO 20/08/2026

**Causa:** en `worker.py` de la VM, `.mp4` estaba dentro de `AUDIO_EXTS`. Todo mp4 se clasificaba como audio y pasaba por `convertir_a_ogg`, que lleva `-vn` y le arranca la pista de video. `.mov` no estaba en la lista, por eso MOV sí salía como video.

**Arreglo aplicado en producción:** `es_audio()` recibe ahora la ruta ya descargada y, para las extensiones ambiguas (`.mp4`, `.webm`), decide con `ffprobe` según el archivo traiga o no una pista de video. Se ignora `attached_pic` para que la carátula de un mp3 no lo convierta en video. Si `ffprobe` falla se conserva el comportamiento anterior (audio): degradar un video es peor que romper las notas de voz que ya funcionaban.

Respaldo: `worker.py.bak-video-2026-08-20-1826`.

**Verificado antes de reiniciar** sobre archivos reales del bucket: los tres videos → no audio; una nota de voz `.webm` real → sigue siendo audio. Y después, con un envío real: llegó como video reproducible.

### Lo que dejó de paso

El texto que acompaña a un adjunto viaja como **pie** en el mismo mensaje; solo el audio lo manda aparte, porque una nota de voz no admite pie. Mientras el video se clasificaba como audio, su texto salía como mensaje suelto — eso también quedó arreglado.

### La lección, que sobrevive al defecto

Bridge y worker deciden el tipo de mensaje por la **extensión**, y `.mp4`/`.webm` son contenedores que valen para audio y para video. Cualquier regla basada solo en la extensión se equivoca con ellos.

Y verificar un componente no dice nada del otro: el 20/08 se leyó el bridge, se dio el caso por cerrado, y el `-vn` estaba un paso antes.

## KI-004 — Estado de bridges/canales

Los nombres, hosts, puertos y estados de bridges cambian con frecuencia. Cualquier tabla estática de agentes/canales se vuelve obsoleta.

### Regla

Para diagnóstico operativo, consultar `canales_wa`, `salud_canales` y/o Oracle. No tomar una lista histórica del brain como inventario vivo.

---

## KI-005 — README desactualizado respecto al sistema actual

El README conserva una descripción más pequeña del producto que el conjunto actual de módulos de FTD, ventas, masivos, seguimiento, tema y canales.

### Acción

Actualizar README en una tarea documental separada una vez validado el brain.

---

## KI-006 — Recuperación de contraseña

Históricamente el cambio de contraseña con sesión abierta funciona, pero la ruta de "olvidé mi contraseña" necesita flujo `recovery` y SMTP apropiado para producción.

### Verificar

- configuración actual de Supabase Auth;
- SMTP actual;
- manejo de enlaces `type=recovery`;
- pantalla de establecimiento de nueva contraseña.

Ver [[../04-features/authentication-approval]].

---

## KI-007 — Números de México

El worker ya incorporó un reintento alternando el `1` después del código 52 cuando aparece `no LID found`, pero históricamente siguió existiendo una tasa relevante de fallos.

No implementar "el reintento" otra vez sin revisar el worker: ya existía. Diagnosticar por qué no cubre todos los casos.

**Causa confirmada (23/11/2026).** WhatsApp registra los móviles de México como `521` + 10 dígitos: en el `whatsapp.db` del bridge de Santiago había 311 `pn` con `521` y solo 24 sin el 1, y los clientes que fallaban solo existían con el 1. Con `52` + 10 whatsmeow no tiene caché, consulta usync por cada envío y en masivos WhatsApp responde `429 rate-overlimit` (60 fallos históricos en `+52`, 0 en `+521`). El reintento solo saltaba con `no LID found`.

Arreglo aplicado en `worker.py` (VM1) el 24/11/2026: `enviar_whatsapp` convierte `52`+10 → `521`+10 antes de enviar, y `_enviar_con_reintento` también reintenta con `rate-overlimit`. La ficha sigue guardando `+52`; no hace falta corregir datos. Verificar en los próximos envíos a México que no reaparezcan los 429 y cerrar este punto.

---

## KI-008 — CSV y asistencias puntuales

La documentación histórica indica que el CSV no incluye `clientes.puntuales`.

Verificar comportamiento vigente de `public/js/csv.js` antes de extenderlo. El importador históricamente inserta y no actualiza registros existentes.

---

## KI-009 — Cierre/base FTD

Históricamente la app calcula la base que debe pasar al siguiente mes, pero parte del cierre/base todavía requería intervención manual.

Verificar la UI y la base vigentes antes de implementar automatización. Un mes ya cerrado no debe reescribirse retroactivamente por un agente normal.

---

## KI-010 — Meta mensual de facturación

La meta comercial de facturación es distinta de las metas de FTD. Fue pedida y aplazada mientras se estabilizaban ventas/FTD.

No confundir esta funcionalidad pendiente con el sistema actual de metas FTD.

---

## KI-011 — Cobro por uso / planes de mensajería

La infraestructura ya permite medir mensajes por `owner_id` y el worker tiene topes de protección. Eso no equivale a un sistema de suscripción o billing.

Para convertirlo en producto por uso faltaría, como mínimo, una fuente de plan/cuota por agente y enforcement en el worker/backend, no solo en navegador.

---

## KI-012 — Riesgo operativo de WhatsApp personal

El sistema envía desde números reales de los agentes. La variación de texto y el goteo reducen patrones, pero no eliminan riesgo de restricciones de WhatsApp.

Tratar cualquier cambio que aumente volumen, simultaneidad o destinatarios desconocidos como cambio de riesgo, no solo de UX.

---

## KI-013 — Video `.mov` no llega aunque el worker diga «enviado» (06/10/2026)

Un video subido como `.mov` (contenedor QuickTime, aunque adentro sea H.264/AAC) se sube al CDN de
WhatsApp y el bridge reporta `Media uploaded OK` + `Message sent true`, pero **el destinatario no
recibe nada** — ni un recuadro de error. El cliente de WhatsApp descarta en silencio el video que no
viene en contenedor MP4 válido. La fila queda `enviado`: no es un bug de estado. Los mensajes de
texto del mismo flujo (serie de seguimiento) sí llegan, por eso se nota como «el mensaje del video
desapareció».

Apareció con el módulo de seguimiento a leads, pero NO es del módulo: el adjunto viaja idéntico al
masivo (misma `subirImagenMensaje`, misma URL `.mov`, mismo `media_url`). Fue la primera vez que se
mandó un `.mov` real a un teléfono y se verificó la recepción. La nota «solo MP4 y MOV» de
`media-attachments.md` solo decía que el filtro los admite, no que ambos lleguen.

**Mitigado en la subida (08/10/2026):** ya no se puede subir un video que no sea MP4. Tres capas,
todas en producción: `TIPOS_ADJUNTO` (state.js) sin `video/quicktime`; `validarAdjunto` exige además
extensión `.mp4` para video (por si el navegador reporta un `.mov` como `video/mp4`); y el bucket
`mensajes` solo acepta `video/mp4` (se le quitaron `video/quicktime` y `video/webm`). El agente que
intente subir un `.mov` ve «El video debe ser .mp4 — conviértelo a MP4» en vez de un envío fantasma.

**Arreglo de fondo, opcional (no aplicado):** que `worker.py` remuxee a MP4 limpio
(`ffmpeg -c copy -movflags +faststart`) para poder volver a aceptar `.mov` sin que el agente convierta
a mano, y fijar `Width/Height/Seconds` + miniatura en el `VideoMessage` para la vista previa. Ya no es
urgente: con el bloqueo de subida el defecto no puede llegar a un destinatario. Se deja como mejora de
UX, no como defecto abierto.

---

## Cómo cerrar un issue

Cuando se confirme que un asunto fue corregido:

1. registrar qué cambió y dónde;
2. mover la lección permanente a `dangerous-patterns.md`, `database-security-traps.md` o una decisión si todavía protege arquitectura;
3. retirar el asunto de esta lista para no hacer que Claude diagnostique defectos fantasmas.

---

## KI-007 — Plantillas guardadas que dicen «hoy» a mano

Las plantillas por defecto ya usan `{dia}`, pero **cada agente puede tener la suya guardada**, y esa manda. Al 21/08/2026:

- Santiago: dice «El día de hoy» — hay que restaurar para adoptar `{dia}`;
- Daniel: dice «Esta noche tenemos» — mismo problema, y encima falla también si la actividad es de mañana por la tarde.

Mientras no las actualicen, la red que los protege es el aviso del diálogo de programación, que detecta «hoy», «esta noche», «esta tarde» y «esta mañana».

Se cierra cuando las dos plantillas guardadas usen `{dia}`.


---

## KI-008 — `bajas.py`: instalado, falta ver una baja real de punta a punta

Desplegado el 2026-10-03 como timer `nexus-bajas` (cada 2 min) en **ambas VMs** (`vm/bajas/`, `WorkingDirectory=/home/ubuntu/nexus-bajas` con su propio `.env`). Dry-run (`--simulacro`) limpio y las 20 pruebas unitarias en verde en las dos máquinas; credenciales y conexión verificadas.

**Lo único sin observar** es una baja real ejecutada por el timer (stop + disable + archivar `.baja-…` + liberar puerto): las 5 bajas del 2026-10-03 se hicieron a mano antes de instalarlo, así que no quedaban pendientes para que las tomara. Se cierra cuando la próxima baja real corra sola y limpia.
