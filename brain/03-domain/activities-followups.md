# Actividades y seguimientos

## Tipos de actividad

`servicio_id` puede ser nulo. En ese caso la actividad es puntual: lanzamiento, clase única u otro evento que no pertenece al catálogo y no debe contar para el progreso del servicio.

Una actividad `compartida` pertenece al director y puede ser utilizada por sus agentes para programar a sus propios clientes. El agente no adquiere permiso para editar o borrar la actividad del director.

Una actividad `para_todos` (20/10/2026) es lo mismo un nivel más arriba: la crea el admin y la ven todos los usuarios aprobados de todos los equipos (RLS `actividades_sel`: `para_todos and aprobado()`). Solo un admin puede marcarla (`actividades_ins`/`actividades_upd` exigen `not para_todos or es_admin()`). Nadie más la edita, la borra ni puede ocultarla. El interruptor nace **apagado** (al revés que el del director): el admin también arma clases para sus propios clientes. Etiqueta «🌐 Global» para todos (pedido de Sanviv), y tiene prioridad sobre «De tu director»: el admin puede tener director. SQL: `sql/2026-10-20_43_actividades_para_todos.sql`.

## «Nivel 0 a Avanzado» automática (15/12/2026)

Pedido de Sanviv: la Global «Nivel 0 a Avanzado» de cada día ya no se crea a mano.
El cron `nivel0_diaria` (`0 5 * * 1-5` UTC = 12:00 a. m. Bogotá, lun–vie) llama a
`crear_nivel0_diaria()`, que la crea a las 7:00 p. m. con el enlace de comunidad y la
misma forma que las manuales (dueño = cuenta admin de Sanviv, `servicio_id = 'nivel0'`,
`para_todos`). No crea otra si ese día ya existe una `nivel0` Global de Sanviv (a mano o
de otra corrida). Enlace y hora son constantes de la función; apagar con
`cron.unschedule('nivel0_diaria')`. SQL: `sql/2026-12-15_89_nivel0_automatica.sql`.

## Nombre para las personas (26/10/2026)

`actividades.nombre` es el nombre del panel, pensado para los agentes (puede llevar notas
internas). `actividades.nombre_publico` (opcional, pedido de Sanviv) es el que llena
`{actividad}` en invitación, recordatorios y serie; nulo = `nombre`. Todo lo que se le manda a
una persona pasa por `nombreParaPersonas(a)` (`seguimiento.js`); lo interno (tarjetas, registro,
`puntuales[].n`, segmentos, avisos push) sigue con `nombre`. CHECK: vacío no vale, se guarda nulo.
SQL: `sql/2026-10-26_46_actividades_nombre_publico.sql`.

Si cambia al editar, `renombrarPendientes` reemplaza el nombre viejo por el nuevo en los
mensajes **pendientes** visibles (reemplazo, no regeneración: no re-sortea el texto ni pisa
invitaciones propias). Los que el editor no ve (otros equipos de una `para_todos`) los corrige el
trigger `actividades_ajenos_nombre` (AFTER UPDATE OF nombre, nombre_publico) con el mismo
reemplazo. SQL: `sql/2026-10-28_47_nombre_publico_ajenos.sql`.

## Lista visible

La operación normal muestra:

- actividades propias;
- actividades compartidas por el director;
- actividades del admin para todos los equipos.

No mezclar aquí las actividades de los agentes del director; esa información corresponde a supervisión.

## Ciclo de vida

### Eliminar

Antes de borrar una actividad se cancelan sus seguimientos activos y los mensajes pendientes asociados. El orden inverso puede dejar huérfanos difíciles de identificar (el FK es `ON DELETE SET NULL`).

El panel solo alcanza los seguimientos que el RLS le deja ver (`puede_ver_de`): el admin no ve los de otros equipos. Por eso el trigger `actividades_ajenos_del` (BEFORE DELETE) cancela en la base todos los activos, y el aviso cuenta con la RPC `seguimientos_de_mi_actividad` (solo responde al dueño).

### Cambiar la hora

Reprogramar los recordatorios pendientes respecto de la nueva hora. Regenerar el texto dependiente de la hora. Si un recordatorio queda en el pasado, cancelarlo.

Los seguimientos que el editor no ve (`not puede_ver_de`, p. ej. otros equipos en una `para_todos`) los mueve el trigger `actividades_ajenos_upd` con la misma regla que el panel aplica a los de un agente: corrige la hora, no reescribe el texto, respeta los congelados y cancela lo que caería antes de la invitación pendiente o en el pasado. También propaga el enlace nuevo a los que no tienen token. Panel y trigger cubren conjuntos disjuntos.

La invitación no cambia su instante original de envío solo porque cambió la hora de la actividad, pero sí puede necesitar texto actualizado.

### Actividad compartida

El agente que no es dueño no la borra. Debe existir una operación separada para desmontar únicamente sus propios seguimientos.

## Seguimiento único activo

Un cliente no puede tener más de un seguimiento `activo` para la misma actividad. La base contiene una restricción/índice parcial para convertir esta regla en invariante y no en mera advertencia de UI.

Cancelar o completar libera la posibilidad de programar un nuevo seguimiento legítimo.

## Programación segura

- La selección nace vacía.
- Buscar oculta filas, pero nunca debe dejar una selección invisible sin que el usuario la conozca.
- Antes de programar se confirma la cantidad real de seleccionados.
- Los duplicados activos se omiten, no se dejan a decisión del usuario.

## Qué mensajes de la secuencia se programan

La secuencia son cinco: `invitacion` (cuelga de cuándo se invita) y cuatro
hitos que cuelgan del **inicio** de la actividad — `rec_60`, `rec_15`,
`enlace`, `confirmacion`.

Dos mecanismos distintos deciden cuáles salen, y no se deben mezclar:

1. **La regla (inapelable).** Nada sale antes que la invitación: un hito cuya
   hora cae en o antes del primer contacto no se programa aunque esté marcado.
   Existe porque pasó en producción — actividad de las 19:00, invitación
   diferida a las 18:01, y 61 personas leyeron «en 1 hora empieza X» sin haber
   sido invitadas.
2. **La preferencia del agente (16/09/2026).** Un selector por tanda permite
   desmarcar cualquiera de los cuatro hitos. Resuelve el caso que la regla no
   ve: invitar a las 17:48 para una actividad de las 19:00 deja el recordatorio
   de una hora a las 18:00 — técnicamente válido, pero doce minutos después de
   la invitación y por tanto redundante.

**La invitación es una fila más del selector** (17/09/2026). Antes tenía su
propia casilla, «No enviar invitación», en otro punto de la pantalla: dos
controles para la misma decisión, separados, que tarde o temprano se
contradicen. Ahora se apaga donde se ve su efecto sobre el resto de la
secuencia. El estado sigue siendo `segSinInvitacion` —todo lo de abajo lo lee
así— y `alternarInvitacion()` concentra los efectos de arrastre: esconder «Más
tarde» (diferir algo que no se envía no significa nada) y el editor de la
invitación propia.

Arranca **todo marcado**: el estado anterior del sistema era ese, y apagar algo
por iniciativa propia sería la misma falta que mandarlo de más, solo que en
silencio. Se reinicia al cambiar de actividad, para no heredar el apagado de
una tanda a otra.

El selector muestra **la hora de cada mensaje**, que es lo que hace la decisión
obvia sin explicarla. El aviso de «N min después» solo aplica a `rec_60` y
`rec_15`: el enlace y la confirmación se cuelgan del inicio a propósito, así
que salir poco después de la invitación no es un defecto sino lo que pasa al
invitar sobre la hora.

Invariantes al tocar esto:

- lo omitido por regla y lo desmarcado a mano se dicen **por separado** en el
  confirm; llamarle a uno lo del otro le miente al agente sobre su propia
  decisión;
- si no queda ningún mensaje, no se programa nada: un seguimiento sin mensajes
  es una fila «activa» que nadie va a recibir y que además bloquea volver a
  programar a esa persona para esa actividad;
- desmarcar `enlace` deja a la gente sin poder entrar y sin rastreo de
  asistencia. Se permite —hay quien reparte el enlace por otra vía— pero se
  advierte aparte del resto.

## Orden del bloque de programación

El bloque se agrupa por **qué se manda** y luego **a quién**, y ese orden es
deliberado:

1. *Qué mensajes se programan* — si va invitación, si el enlace se rastrea, qué
   hitos salen, la invitación propia del agente.
2. *Elige a quién incluir* — incluir asistidos/inactivas, **buscador, filtros,
   segmentos guardados**, barra de selección y la lista.

Los segmentos guardados («Invitados recientes») van **pegados a los filtros**:
son otra forma de lo mismo —acotar a quién— y arriba del bloque quedaban lejos
de la lista sobre la que actúan.

El buscador y los filtros van **pegados a la lista que filtran**. Habían quedado
a cinco bloques de distancia —y el selector de hitos (16/09) lo empeoró—, así
que escribir un nombre y ver el efecto exigía desplazarse. Entre el buscador y
la lista solo puede quedar lo que actúe sobre el mismo conjunto: los filtros y
«Marcar visibles», que operan justamente sobre lo que el buscador deja ver.

## Buscar dentro de lo ya programado

«Seguimientos activos» tiene su propio buscador (16/09/2026), que aparece a
partir de **5 seguimientos en curso**: por debajo, la lista entra de un vistazo
y el control solo estorba.

Busca por nombre **o por teléfono**. El teléfono se compara solo por dígitos en
las dos puntas: en la base está como `+573229859521` y quien busca suele pegar
`322 985 9521` desde WhatsApp. Sin normalizar ambos lados, la búsqueda que más
falta hace —la del número que acabas de recibir— no encontraría nada.

El nombre usa `normBusqueda`, igual que el selector: ignora tildes, mayúsculas y
**puntuación** (`ma jose` encuentra a «Ma. José»), pero no casa prefijos de
palabra (`ma jose` no encuentra a «María José»). La misma regla en los dos
buscadores, a propósito.

Mientras hay texto se muestra «N de M en curso». No es decorativo: cancelar
actúa sobre lo que se ve, y hay que saber que detrás quedan otros escondidos por
el filtro.

El filtrado es **en memoria** (`pintarActivos`), sobre lo que `renderActivos`
dejó en caché. Volver a consultar por cada tecla serían decenas de consultas por
búsqueda para un filtro que no necesita la base.

## Editar los mensajes de un seguimiento ya programado (13/10/2026)

Cada tarjeta de «Seguimientos activos» tiene **«✎ Mensajes»** (`abrirEditarMensajes`,
reusa el modal `repOverlay`). Lista los mensajes de ESA tanda (`invitacion`, `rec_60`,
`rec_15`, `enlace`, `confirmacion`) con su hora y estado, y permite **silenciar o
reactivar cada hito por separado** sin cancelar el seguimiento entero: pendiente →
`cancelado` («No enviar») y cancelado → `pendiente` («Volver a enviar»). Resuelve el
caso «ya programé pero no quiero que le llegue el recordatorio de 1 h ni el de 15».

Reglas de lo que se puede tocar:
- `enviado` / `error`: no se tocan (lo enviado no se recoge).
- `pendiente`: se puede silenciar.
- `cancelado` cuya hora ya pasó: NO se ofrece reactivar (el worker no lo mandaría);
  se muestra «silenciado · ya pasó su hora».

Generaliza lo que antes era solo «silenciar la confirmación» (`confBoton`, un botón
por tarjeta): ese control se retiró y su función vive ahora dentro del editor, para
no tener dos mecanismos para lo mismo. El update va por `seguimiento_id` + `tipo` +
`estado` previo, así un doble clic no pisa un estado que ya cambió.

## Congelar el enlace cuando la actividad se demora (14/10/2026)

El enlace sale a la hora de inicio; si la actividad arranca tarde, la gente recibe
el link (y entra a una sala vacía) antes de tiempo. En la tarjeta de la actividad
hay **«❄ Congelar enlace»** / **«▶ Enviar enlace»** (`congelarEnlace` /
`descongelarEnlace`, `seguimiento.js`), que operan sobre **todos MIS seguimientos**
de esa actividad (`owner_id = me`; un director no congela los de su equipo).

- **Congelar** retiene el **enlace Y la confirmación** pendientes: empuja su
  `enviar_en` al centinela `2999-01-01` (el worker solo manda lo vencido). NO cambia
  el `estado` (siguen `pendiente`): no es cancelar. **Sin tocar el worker.**
- **Liberar** («▶ Enviar enlace»): el enlace pasa a `now` y la confirmación a `now + CONF_OFFSET_MIN` (10 min, el mismo desfase de
  `HITOS`). Solo toca los congelados (`enviar_en >= 2900`), no un pendiente normal.
- **Eliminar por completo** sigue siendo el cancelar de siempre (congelar ≠ cancelar).

Detección: `esCongelado(ts)` compara el **año por string** (`Number(ts.slice(0,4)) >=
2900`), no con `Date`, porque el offset del timestamp (`+00`, `Z`, con espacio) hacía
que `new Date()` devolviera Invalid Date y la detección fallara. `estadoEnlace(actIds)`
clasifica cada actividad en `congelable` / `congelado` (2 consultas, como
`contarEntradas`). La tarjeta muestra el chip «❄ Enlace congelado» cuando aplica, y el
editor por persona («✎ Mensajes») muestra «❄ congelado» en vez de la fecha centinela.

**Invariante:** `reprogramarPorHora` (cambio de hora de la actividad) **salta** los
mensajes congelados (`esCongelado`), para no liberar sin querer un enlace retenido a
propósito. Solo se libera desde «▶ Enviar enlace».

**Invariante (15/10/2026):** `renderActivos` cierra como `completado` todo seguimiento
pasado `inicio + 10 min`, y `descongelarEnlace` solo libera seguimientos `activo`. Sin
excepción, congelar y liberar más de 10 min después del inicio no liberaba nada (el
botón desaparecía). Por eso `renderActivos` **no cierra** un seguimiento con enlace o
confirmación congelados, ni uno liberado tarde cuyo enlace/confirmación sigan por salir.
Un congelado que nadie libera caduca a las `CONGELADO_VIDA_H` (6 h) del inicio: se cierra
y lo congelado se cancela con motivo, para no bloquear el índice de seguimiento único.

**Liberar no es instantáneo.** El worker vuelve a leer la cola solo cuando termina el
lote en curso de TODOS los agentes (hasta `LOTE_MAX` 40 por agente, 4–8 s entre
mensajes) y cada agente arranca con un desfase al azar de hasta 45 s. El 14/10 a las
19:02 se liberaron 20 enlaces mientras se drenaban ~60 recordatorios de 1 h de otra
actividad: el primero salió a las 19:07:53. No es un fallo del congelado.

## «Respondió» en «Quiénes entraron» (14/10/2026)

El panel de entradas de una actividad marca «💬 respondió <fecha>» a quien te escribió por
WhatsApp DESPUÉS del primer mensaje enviado de su seguimiento (`mensajes_programados.enviado_en`
mínimo con `estado='enviado'`), y el subtítulo cuenta cuántos. Solo seguimientos propios: los
chats visibles son los de tu WhatsApp. Usa `entrantes.js`, el mismo cruce que Leads.

## Filtro por asistencia en «Seguimientos activos» (23/11/2026)

El botón «🔕 Sin respuesta» de la tarjeta de la actividad (`abrirSinRespuesta`, 14/10/2026) se
**quitó** a pedido de Sanviv: con la pregunta del link y la lectura de respuestas ya no era útil.
Su regla sigue en SQL (`sin_respuesta_de`) para las preguntas del link. El aviso push de 15 min
antes del rec_60 que la usaba se quitó el 27/11/2026 (ver [[../04-features/notifications]]).

En su lugar, «Seguimientos activos» muestra píldoras con totales que también filtran
(`pintarFiltrosAsis`, `seguimiento.js`): **Todos · ✓ Van · ✕ No van · No escribieron · ? Con duda**.
Agrupan la etiqueta de `respuestas_de` (`GRUPO_RESP`): `si` → Van; `no` → No van;
`sin_respuesta` y `en_cola` → No escribieron; `duda`, `leyendo`, `sin_texto` → Con duda.

- Los totales son de toda la lista en curso, no de lo que deja el buscador; buscador y filtro se
  combinan y «N de M en curso» aparece con cualquiera de los dos.
- Solo cuentan seguimientos propios (`respuestas_de` solo responde al dueño): los de un agente que
  ve un director solo están en «Todos».
- Sin ninguna respuesta cargada las píldoras no se muestran y el filtro vuelve a «Todos».

**Enfoque de función nueva** (`enfoque.js`, 23/11/2026): reemplaza al aviso verde de novedad (quitado:
se ignora). Textos de una o dos frases, Sanviv los quiere cortos. `enfocarUnaVez(el, …)` desenfoca todo menos el elemento cuando queda a la vista y quieto,
con explicación y «Entendido»; **una vez por cuenta** y función: se marca al MOSTRARSE (no al cerrar) en
`novedades_vistas` (clave `enfoque-<id>`) y en localStorage de respaldo. Antes, solo localStorage y al cerrar:
reaparecía en cada dispositivo o recarga (Sanviv, 23/11). La campana lo repite solo en esa sesión (`repetirEnfoque`).
Se usa en la casilla «Si no respondió, preguntar» (solo si está habilitada) y en
estas píldoras. El velo son cuatro paneles alrededor (no z-index: un ancestro con contexto de
apilamiento lo dejaría debajo), se re-mide cada cuadro y no bloquea el scroll con `overflow:hidden`
(correría el contenido).

## Pregunta antes del link (28/10/2026)

**Abierta a todos desde el 22/11/2026** (`PREGUNTA_SOLO_ADMIN = false` en `seguimiento.js`; con
`true` vuelve a verla solo el admin y `PREGUNTA_PRUEBA`). La base no distingue: actúa sobre cualquier
fila `pregunta_link`, y solo el panel las crea.

Pedido de Sanviv. Casilla «Si no respondió, preguntar» bajo el recordatorio de 1 h en el selector
de hitos (`segPreguntar`, **encendida** por defecto y por tanda; requiere rec_60 y enlace). Al
programar se encola una fila `pregunta_link` en estado **`retenido`** (el worker solo toma
`pendiente`) con una de cuatro variaciones al azar por persona (`PREGUNTA_LINK`, no editable). Desde el
23/11/2026 el panel «✎ Mensajes automáticos» muestra la secuencia como chat y la pregunta aparece
ahí, entre el recordatorio de 1 h y el de 15 min, marcada «🔒 Fija»: se ve para entender la
secuencia, pero no se edita porque la base clasifica la respuesta esperando esa pregunta.

La decide la base, cron `preguntas_link` cada minuto (`procesar_preguntas_link`,
`sql/2026-10-28_48_pregunta_link.sql`):

- **Qué recordatorio reemplaza** (29/10/2026): el rec_60 si el seguimiento lo tiene (en cualquier
  estado); si la tanda no lo lleva (apagado o no cabe), el rec_15. El panel pone la casilla bajo ese
  recordatorio y la fila de la pregunta a su hora. SQL: `sql/2026-10-29_49_pregunta_link_rec15.sql`.
- **2 min antes de ese recordatorio**: si te escribió después del primer mensaje enviado (misma regla que
  `sin_respuesta_de`), sale el recordatorio normal y la pregunta se cancela. Si no: la pregunta
  pasa a `pendiente` a la hora del rec_60, el rec_60 y el rec_15 se cancelan, y el enlace y la
  confirmación pasan a `retenido`.
- **Después**: lee lo que escribió desde el **primer mensaje enviado** del seguimiento, no desde
  la pregunta (`chats_recientes.entrantes_txt`, clasificado por `respuesta_link`): cualquier «no»
  gana → se cancela el enlace; «sí» → el enlace sale a la hora de inicio (o ya, si pasó) y la
  confirmación 10 min después; dudoso (audio, pregunta) → sigue esperando. Desde la invitación y
  no desde la pregunta porque `chats_sync` publica cada ~5 min: quien contesta justo antes de la
  decisión recibe la pregunta sin que se viera su sí (Alvaro, 28/10). «va» cuenta solo como
  mensaje entero; «vale», «hágale» y pedir el link/enlace cuentan como sí
  (`sql/2026-10-29_50_pregunta_link_respuestas.sql`). Cuenta la hora en que el sistema **lo ve**, no en que lo escribió (Sanviv): pasado
  `inicio + 10 min` lo retenido se cancela.
- **IA para lo dudoso** (29/10/2026, `sql/2026-10-29_51_pregunta_link_ia.sql`): si la lista de
  palabras no da un sí limpio (dice «no» o nada), `respuesta_ia` le pregunta a Cloudflare Workers
  AI (`llama-3.3-70b-instruct-fp8-fast`, ~11 neuronas; cuota gratis 10.000/día) vía pg_net y el
  cron lee la respuesta en las vueltas siguientes; mientras, se espera. Su veredicto gana (vale lo
  último que dijo). Sin token en Vault (`cloudflare_ai_token`, `cloudflare_account_id`), con
  error, duda o 3 min sin respuesta, decide la lista de palabras. Registro en `respuestas_ia`.
- **Plazo desde que sale la pregunta** (10/11/2026, `sql/2026-11-10_64_pregunta_link_plazo_desde_envio.sql`):
  el sí cuenta hasta el mayor entre `inicio + 15 min` (antes 10; SQL 65) y `salida de la pregunta + 15 min`; una
  pregunta que aún no sale al empezar la actividad se manda igual y el link sigue retenido
  (antes se cancelaba). Motivo: el 3/11 la cola de Evelin iba ~25 min atrasada y los 61 links se
  cancelaron antes de que la gente pudiera responder.
- **La IA lee la conversación completa** (03/11/2026, `sql/2026-11-03_59_pregunta_link_conversacion.sql`):
  `respuesta_ia` arma líneas «Asesor:»/«Persona:» con lo que escribió la persona (`entrantes_txt`),
  lo que el sistema le envió en ese seguimiento (`mensajes_programados.texto`) y lo que el asesor
  escribió a mano (`chats_recientes.salientes_txt`, publicada por chats_sync; los duplicados del
  sistema se quitan por texto). Decide por lo que dijo la persona; si la persona no escribió nada,
  no se llama a la IA. Motivo: Asael («Ok mándame el link» y luego «No aun no») quedó sin link
  porque la IA no veía a qué respondía el «no».
- **La IA solo se vuelve a llamar si la persona escribió algo nuevo** (24/11/2026,
  `sql/2026-11-24_77_pregunta_link_ia_solo_si_escribe.sql`, aplicado): si todas las líneas
  «Persona:» ya iban en `respuestas_ia.entrada`, se reusa el veredicto (o la llamada en curso, o el
  error) aunque haya mensajes nuevos del asesor o del sistema. Se compara contra `entrada` y no
  contra la hora de la llamada porque chats_sync sube mensajes con retraso. Motivo: el 22/11 había
  ~3,2 llamadas por seguimiento (~5.700 neuronas, 57 % de la cuota gratis compartida con audios y
  resumen IA). `ingreso_ia` (confirmación «ya entré») sigue con la regla anterior.
- **Quien respondió y dijo que no** (30/10/2026, caso Luis Gudiño, `sql/2026-10-30_53_…`): paso
  d), antes del a). En tandas con la casilla, a quien escribió desde la invitación y no espera la
  pregunta se le lee lo que dijo; con un «no» de la IA (o de las palabras si la IA no está) se le
  cancela todo lo que falta, en cualquier momento hasta `inicio + 10 min`. IA en duda o «sí» → sigue
  el flujo normal (aquí lo normal es enviar).
- **Programado «sin invitación»** (30/10/2026, casos Yolanda y Ángel, `sql/2026-10-30_54_…`): si el
  agente invitó a mano no hay primer mensaje del sistema, y antes la base descartaba la pregunta
  («aún no se le había enviado nada») y el link salía sin confirmar. Regla de Sanviv: sin mensaje
  enviado, todo cuenta desde `seguimientos.created_at` (pasos a, b y d). Si respondió antes de
  programarlo, igual recibe la pregunta.
- **En duda = nada más hasta que aclare** (30/10/2026, `sql/2026-10-30_56_…`, pedido de Sanviv):
  si quien respondió queda en duda para la IA, el paso d) cancela recordatorios y pregunta
  (`omitido: en duda, se espera que aclare`, también escrito en la fila de la pregunta como marca)
  y retiene enlace y confirmación; el paso b) los suelta con un sí y los cancela con un no o a
  `inicio + 10 min`. En b), con la IA en duda ya no decide la lista de palabras: se espera.
- **Con un sí vuelve el recordatorio de 15 min** (2/11/2026, `sql/2026-11-02_58_…`, caso Heidy):
  al soltar el link en el paso b) también vuelve el rec_15 cancelado por la pregunta o por la duda,
  si su hora no pasó.
- **Qué respondió cada uno, y corregirlo** (30/10/2026, `sql/2026-10-30_55_…`): la lista de
  seguimientos en curso lleva una etiqueta por persona (Sí va, No va, Con duda, IA leyendo,
  Escribió sin texto, Sin respuesta; «· IA» o «· tú» dice quién decidió) y «✎ Mensajes» muestra lo
  que escribió con «✓ Sí va» / «✕ No va». Datos de `respuestas_de(ids)` (misma clasificación que
  el cron, solo seguimientos propios: los chats son privados), refresco cada minuto. La corrección
  va por `fijar_respuesta` (solo el dueño) y queda en `seguimientos.respuesta_manual`: gana sobre
  palabras e IA y el cron ya no toca ese seguimiento. «Sí va» devuelve lo que el sistema canceló
  por la respuesta (no lo silenciado a mano); «No va» cancela todo lo que falta.
- **Audios de quien responde antes de la pregunta** (10/11/2026, caso Ana Arciniegas,
  `sql/2026-11-10_63_…`): `transcripcion_pendiente()` ya no lista solo a quien tiene la pregunta
  enviada y el link retenido, sino a todo seguimiento en curso con pregunta en la tanda, sin decisión
  manual, hasta `inicio + 10 min`, con algo pendiente o retenido y que escribió desde `desde`. Antes un
  «no puedo» por audio tras la invitación quedaba sin texto («Escribió sin texto») y el paso d) no lo
  veía. Cuota medida: 145–495 neuronas/día de 10.000 (Whisper: 46,63 por minuto de audio).
- Si la VM del agente aún no publica `entrantes_txt` (NULL), no se pregunta: recordatorio normal.
  Si el cron no corre, sale el rec_60 y el enlace como antes. La falla nunca deja sin link.
- Todo lo que cancela lleva `error` `omitido: …` (no dispara el push de envío fallido) y en
  «✎ Mensajes» se muestra el motivo sin botón de reactivar. Lo `retenido` no se toca a mano.
- No usa el centinela de «❄ Congelar enlace»: «▶ Enviar enlace» lo liberaría para todos.

- La pregunta reemplaza al rec_60 solo si la invitación salió ≥15 min antes de él; si no, al rec_15
  (16/11, SQL 71). El 15/11 se decidió preguntar a 59 de 128 antes de que les llegara la invitación.
- Respondió mientras la pregunta esperaba en la cola (16/11, SQL 70, cron `preguntas_respondidas`):
  la pregunta `pendiente` se cancela y vuelven rec_15 (si su hora no pasó), enlace y confirmación.
  Caso Luis Galán 15/11: decidida antes de las 19:00, salió 19:15 con la cola atrasada. Límite:
  chats_sync de VM1 publica cada ~5 min.

## Sin confirmación para quien ya entró (12/11/2026, SQL 69; aplicado el 13/11)

Pedido de Sanviv: si después del link la persona dice que ya entró o manda una captura del Zoom,
la confirmación («¿pudiste entrar?») no sale. Vale para **todo** seguimiento, tenga o no pregunta.

- Cron `ya_ingreso` cada minuto → `procesar_ya_ingreso()`: confirmación `pendiente`, enlace
  `enviado`, seguimiento `activo` y algo entrante después de `enlace.enviado_en`.
- Decide `ingreso_ia()` (Workers AI, caché propia en `ingresos_ia`, no comparte `respuestas_ia`):
  SI solo con pasado claro («ya entré», «ya estoy dentro») o una foto sin problema; «ya entro»,
  «ya ingreso», «ya voy a entrar», «no me deja», «gracias» → NO. Lo que no es SI claro deja la
  confirmación: preguntar de más es mejor que dejar sin ayuda a quien no pudo entrar.
- Frases de pasado («ya entre», «ya estoy dentro») cancelan aunque la IA diga NO (leyó «Okey ya entre»
  como presente); sin IA, también una foto. Nunca si hay texto de problema («no me deja», «error», «ayuda»).
  Prompt probado con 17 frases reales: «ya estoy» lo lee como SI.
- Las fotos llegan como `img: 1` en `entrantes_txt` (chats_sync del 12/11). Sin ese chats_sync
  instalado solo cuentan texto y audios. `transcripcion_pendiente` también lista a estas personas.
- Motivos: `omitido: ya ingresó (leído por IA)`, `omitido: dijo que ya ingresó`,
  `omitido: mandó una captura después del link`.

## Los leads no aparecen de primeras (21/10/2026)

Pedido de Sanviv: al programar una actividad la lista arranca **sin leads**; la casilla
«Incluir leads · N» los suma para esa tanda (se apaga al elegir otra actividad). Solo en este
selector: Leads, Comunidad, Masivo y el resto los muestran igual. El filtro vive en `mios()`
(cuello del envío), como las inactivas, para que un segmento guardado no los marque sin
verse; al apagar la casilla, los leads marcados salen de la selección con aviso (DP-001).

## Temperatura y orden de la lista de invitados (21/10/2026)

Cada fila dice, bajo el nombre, **Caliente / Tibio / Frío** y el motivo («te escribió hace
2 d · asistió ayer»), diseño B elegido por Sanviv. Se deriva al pintar (`temperaturaInvitado`,
`temperatura.js`, compartida con Masivo), no se guarda: la última señal entre el último mensaje entrante a tu WhatsApp
(`entranteDe`, solo personas propias) y la última asistencia (`acc` por servicio y `pun[].acc`,
fechas). Cortes (Sanviv): hasta `TEMP_CALIENTE_D` (5) días caliente, hasta `TEMP_TIBIO_D` (21) tibio,
después o sin señal frío.

Orden (selector «Ordenar» + botón de dirección, que dice en palabras qué queda arriba):
Recientes, Temperatura, A–Z, Membresía. Por defecto **Recientes descendente**, y se reinicia al
elegir otra actividad. «Recientes» = entró a la comunidad (`comunidadDesde`, primer FTD),
elegido por Sanviv; quien no la tiene (leads) va al final en las dos direcciones. Al cambiar de
criterio, la dirección vuelve a la natural de ese criterio (A–Z ascendente, el resto descendente).
Ordenar no toca la selección: solo cambia el orden de lo visible.

Límites conocidos: el mensaje entrante solo cuenta en personas propias (los chats son los de
TU WhatsApp) y depende de que el worker publique `chats_recientes` (~5 min de demora; un canal
sin `chats_sync` deja la temperatura solo con asistencia). `acc` guarda una fecha por servicio
(la última marcada), así que la «última asistencia» es la más reciente entre servicios y
actividades puntuales. Ver [[../05-integrations/whatsapp-worker]].

## «Sin imagen» en la tarjeta y ayuda de la imagen (28/10/2026)

La tarjeta de «Actividades del día» lleva la etiqueta roja **«Sin imagen»** cuando la invitación saldría
solo con texto (ni imagen ni video): sin adjunto propio del agente (en ajenas), sin `actividades.imagen`
y sin imagen del servicio en el catálogo. Misma precedencia que `programar()` (`adjuntoInvitacion`).

En el formulario, el texto de ayuda de la imagen dice si el servicio elegido **tiene o no** imagen en
el catálogo (`pintarAyudaImg`), para saber antes de guardar si la invitación saldrá con imagen.

## El mensaje 1 de la invitación puede ir sin plantilla o sin imagen heredada (11/11/2026)

La invitación se edita como conversación reordenable (`burbujas.js`, ver [[../04-features/media-attachments]]). El mensaje 1 era siempre «plantilla o texto propio + imagen propia, de la actividad o del catálogo». Al poder mover los mensajes aparecen dos casos que ese modelo no sabía decir:

- el primero es una **nota de voz** (o solo imagen/video): va **sin** la plantilla;
- la imagen heredada **se movió con su mensaje** a otro lugar: el primero va **sin** imagen.

Se guarda en la misma serie, sin columnas nuevas: `serie.m1 = { sin_texto, sin_media }`, tanto en `actividades.serie_invitacion` como en `invitaciones_agente.serie`. Solo se escribe cuando marca algo; una invitación de siempre se guarda igual que antes. Lo arma `crearEditorSerie().leer()` y lo lee `m1De()` en `seguimiento.js`.

Dónde pesa:

- `programar()`: con `sin_media` la fila `invitacion` no lleva `servicio_id` ni la imagen de la actividad ajena; con `sin_texto` va con `texto = ''` — **solo si lleva un adjunto propio**; sin él saldría un mensaje vacío y entonces manda la plantilla.
- `reprogramarPorHora()`: no regenera el texto de una `invitacion` cuyo texto está vacío. Si lo hiciera, al cambiar la hora le pegaría la plantilla detrás de la nota de voz.
- `adjuntoInvitacion()` respeta `sin_media` para la etiqueta «Sin imagen».

**Base:** `serie_invitacion_ok` exigía 1..3 partes. Una invitación que es UNA sola nota de voz no tiene partes pero sí `m1`; `sql/2026-11-11_66_invitacion_mensaje1_sin_plantilla.sql` admite 0 partes cuando `m1` marca algo. Sin esa migración aplicada, guardar ese caso en una actividad propia falla con `actividades_serie_ok` (en `invitaciones_agente` ya se admitía `partes: []`).

Lo que NO cambió: la `invitacion` sigue siendo el primer contacto y la que frena el tope diario, sea texto o voz; las partes 2..4 siguen como `invitacion_parte`; recordatorios, enlace y pregunta del link, igual.

## Saludo del nuevo día (16/11/2026)

Pedido de Sanviv: si la invitación salió un día y el **primer** hito de esa persona sale otro día
(en su hora de pared), ese primer mensaje abre con un saludo según la hora a la que sale: antes de
12 m «Buenos días», de 12 m a 5:59 pm «Buenas tardes», desde 6 pm «Buenas noches». Solo el primero
(rec_60, o rec_15 si no hay de 1 h, o el enlace si no hay recordatorios); la `pregunta_link` lleva el
mismo saludo que el recordatorio al que reemplaza. Sin invitación del sistema se cuenta desde que se
programó (como la pregunta del link). Con serie, desde la última parte.

- Va junto al nombre si el texto empieza por él («Buenas tardes Ana, bendiciones!…», «¡Buenas tardes
  Ana, en 15…»); si no, delante («Buenas noches! Ya empezamos, Ana!…»). Funciona igual con plantillas
  editadas. `conSaludo` / `quitarSaludo` / `esOtroDia` en `state.js`; la hora se calcula con Colombia
  fija (UTC−5) + `tz_offset_min`, no con la zona del navegador.
- Se decide al escribir el texto: `programar()` y `reprogramarPorHora()` (recalcula con la hora nueva,
  y retoca solo el saludo de la pregunta retenida para no re-sortear su variación). Lo que el panel no
  reescribe (seguimientos ajenos, trigger `actividades_ajenos_upd`) conserva el saludo viejo, igual que
  su `{hora}`.
- Si el rec_15 vuelve tras un «sí» a la pregunta, va sin saludo: la pregunta ya saludó.
- No mira mensajes de OTRAS actividades del mismo día: si esa mañana ya recibió otro recordatorio,
  el saludo se repite.

## Rastreo

Cada seguimiento rastreado tiene su propio `clic_token`. El token identifica a esa persona dentro de esa actividad y debe sobrevivir a reprogramaciones de mensajes.

Ver [[../04-features/tracked-links]] para reglas completas.

## Código relacionado

- `public/js/seguimiento.js`
- `public/js/repaso.js`
- `public/js/data.js`
- `public/js/state.js`
- migraciones históricas de actividades/seguimientos en `sql/`

## Relacionado

- [[messaging-rules]]
- [[../04-features/tracked-links]]
- [[../08-memory/dangerous-patterns]]
## Versiones del seguimiento: para todos / propia y por nivel (09/12/2026)

Pedido de Sanviv, mockups aprobados (`/mnt/project-files/mockup-seguimiento-por-nivel/`).
Tabla `seguimiento_versiones` (`sql/2026-12-09_88_seguimiento_versiones.sql`), módulo
`public/js/versiones.js`.

- Una versión = (actividad, dueño, `alcance` 'todos'|'propia', `niveles`; vacío = General).
  `data` guarda solo lo escrito: `invitacion` ({texto, media, serie}, entera) y
  `rec_60`, `rec_15`, `enlace`, `confirmacion` (texto).
- Herencia por mensaje: propia del grupo → propia General → todos del grupo → todos
  General → lo de siempre (invitación de la actividad / plantilla de quien envía).
  La invitación General «para todos» sigue en `actividades`; la propia General de
  quien no es dueño sigue en `invitaciones_agente`.
- «Para todos / Solo para mí» solo en el formulario de una actividad compartida
  (dueño). El agente edita su versión propia en el panel de programar (se guarda
  sola); si el dueño cambia después un mensaje que el agente ya tiene suyo, gana el
  del agente y ve el aviso «El administrador / Tu director cambió…».
- Al programar, cada persona recibe la versión de su `membresia`; las series de
  invitación distintas se reparten en olas separadas. Cambiar la hora regenera los
  textos propios con la versión de cada nivel. Editar una versión NO toca lo ya
  programado (igual que la invitación de siempre).
- Un nivel está en un solo grupo por (actividad, dueño, alcance): trigger en base.
