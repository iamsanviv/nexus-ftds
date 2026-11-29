# Personas y seguimiento

## Responsabilidad

La vista de Personas concentra clientes, membresía/progreso, filtros, búsqueda y acceso a las operaciones de seguimiento.

## Búsqueda

La búsqueda vigente contempla nombre y teléfono. Para teléfono se comparan dígitos normalizados; no romper la búsqueda por nombre al ampliar criterios.

Para el nombre se usa `normBusqueda()` de `state.js`, **en los tres buscadores**: Personas, selección de una actividad y masivo. Reduce el texto a letras y números en minúscula con un espacio simple, así que da igual la tilde, la ñ, la mayúscula, el punto de «Ma. José» o un espacio doble invisible en el nombre guardado.

Es más agresiva que `norm()` a propósito. `norm()` se sigue usando donde el texto se compara consigo mismo (país, detección de nombres duplicados); un buscador necesita perdonar más que una comparación.

Si aparece otro buscador, tiene que usar la misma función: tener uno que distinga tildes y otro que no es peor que que ninguno lo haga, porque nadie sabe cuál es cuál.

## Registrar desde un chat reciente

WhatsApp ya no muestra el número de quien escribe, así que el agente no puede copiarlo. En el alta de persona hay «Traer de un chat reciente», que lista los chats de **su propio** WhatsApp de los últimos 30 días que todavía no están en su cartera, y rellena nombre y teléfono.

- La tabla es `chats_recientes`, la llena el worker (ver `brain/05-integrations/whatsapp-worker.md`) y su RLS es **`owner_id = auth.uid()`, no `puede_ver_de`**. El contenido no es una cartera sino quién escribió a un WhatsApp personal, incluida gente que no es cliente. Un director supervisa clientes, no la agenda de su equipo.
- Los agentes **no pueden escribir** en esa tabla: sin política de escritura, solo el service role. Si pudieran, se fabricarían un chat inexistente.
- El botón solo aparece al CREAR. Editando ya hay número.
- Los duplicados se descartan comparando **solo dígitos**: la tabla guarda `+57300…` y hay clientes viejos guardados con espacios.
- El nombre de WhatsApp no pisa un nombre ya escrito: es punto de partida, no verdad.

### Chats sin número visible (SQL 69, 17/11/2026)

`chats_sync` descartaba los chats `@lid` cuyo teléfono whatsmeow no conoce: ~8% de los chats recientes (326 en las dos VM el 17/11/2026), gente que escribió y no se podía registrar. Ahora van a `chats_sin_numero` (misma RLS que `chats_recientes`: solo los propios, sin escritura para `authenticated`) y el selector los mezcla por fecha con «Sin número visible» y la hora, que es lo único para reconocer un chat sin nombre.

- Tabla aparte y no `telefono` NULL en `chats_recientes`: todo lo que lee esa tabla (te escribió, temperatura, push, pregunta del link, audios) cruza por teléfono.
- Al registrar uno, `clientes.wa_lid` guarda su identidad oculta. Sirve para no volver a ofrecerlo (también si después su LID se resuelve a número) y un índice único `(owner_id, wa_lid)` impide registrarlo dos veces.
- **Sin número no recibe mensajes**: `mios()` y `pool()` ya exigen teléfono. El formulario lo dice al elegir el chat. Enviarle por su LID (el bridge acepta `…@lid` como destinatario; el worker hoy solo manda dígitos) sería el siguiente paso, y toca los dos cuellos de envío.
- `mapAEditar` solo manda `wa_lid` cuando tiene valor: editar una ficha no lo borra.

## Filtros

En Comunidad los filtros visibles son: **Membresía** (las tarjetas de conteo, que son botones), **Etapa** (`state.filtroEtapa`: 1 a 1 / Presentación / Avanzada / Básica / Sin etapas, por la etapa más alta del ciclo) y **Resultado** (`state.filtroRes`: Agendó pago / Agendó abono / Abonó / Sin acuerdo / Vencidos, solo quien ya hizo 1 a 1). Funcionan igual en escritorio y en móvil, son combinables y una tira de estado explica el conjunto visible con un «Quitar filtros». Activas / Inactivas pasó a «Más filtros» (`#filtrosIna`). Desde 26/11/2026 Etapa y Resultado no son píldoras sino **selectores desplegables** (`.fsel` + `abrirMenuFiltro` en `ui.js`): el botón dice lo elegido y la lista con conteos abre como menú en PC y como hoja inferior en celular; con «Más filtros» forman una sola fila (en celular, tercios iguales). Las 13 píldoras se partían en 4 filas en PC y se salían de la pantalla en celular. Los filtros de progreso (`En progreso` / `Completos`) se quitaron con la vista de etapas (12/11/2026).

En móvil el buscador vive entre los filtros y la lista (`#buscarFila` en `index.html`); en escritorio se reubica por JS a la fila de filtros, junto a «+ Cliente»; en las demás vistas vuelve al encabezado. Es **un solo nodo** que se mueve, no copias: duplicarlo partiría el texto escrito.

Los ejes secundarios (broker, depósito, servicio) viven plegados tras el botón «Más filtros» (`state.filtrosMas`, cerrado al entrar), porque juntos eran demasiados mandos a la vista. En Leads el botón va primero en la fila de píldoras —en celular la fila se desplaza de lado y al final quedaba oculto—; en Comunidad va tercero junto a los selectores, que no se desplazan. Siempre muestra cuántos de esos ejes están activos: plegar nunca puede esconder un filtro que recorta la lista sin decirlo. La tira de estado también los nombra y «Quitar filtros» los limpia.

Distinguir siempre:

- filtro visual;
- selección para una acción;
- propiedad operativa del cliente.

Un filtro nunca debe seleccionar silenciosamente destinatarios.

## Filtro por servicio (sustituye a la pestaña «Servicios»)

La pestaña «Servicios» (vista por servicio con «invitado / asistió» a mano) se quitó el 14/10/2026: invitar ya lo hace Seguimiento y la asistencia la marca él mismo en `acc[servicio]`. Su único uso vivo —ver quién fue o no a un servicio— quedó como un eje de filtro más:

- Personas: `state.filtroSrv = { id, modo: "si" | "no" }`, combinable con membresía, broker, depósito y progreso; sale en la tira de estado y lo limpia «Quitar filtros».
- Masivo: `masSrv` + `masSrvModo`, para escribirle directo a quien le falta un servicio. Como los demás filtros del masivo, es visual: no marca a nadie; «Marcar visibles» sigue siendo la acción explícita.

El catálogo **no** se quitó: lo usan las actividades de catálogo (imagen, asistencia) y el % de progreso. Se sigue editando desde «Más».

## Paginación (solo Comunidad)

20 por página por defecto, con 20/50/100 a elegir (el tamaño se recuerda en el navegador, `nx.porPagina`). La página vuelve a 1 cuando cambia cualquier filtro, el orden o la búsqueda. El número de rango de «Cerca del cierre» se cuenta sobre la lista entera: la página 2 empieza en 21. Leads no se pagina (su lista de trabajo es «Hoy»).

## Vista de etapas de venta (desde 12/11/2026)

Sustituye al ranking «X/29 servicios»: Nexus crea clases nuevas a cada rato y ese progreso no se revisaba. Cada fila muestra qué tan cerca está la persona de la venta. Decisiones de Sanviv; lógica en `public/js/embudo.js`, pintado en `etapasHTML` / `resultadoHTML` de `ui.js`.

- **Etapas (5)**, todas derivadas, sin columna propia: Básica = `acc.nivel0` (servicio «Nivel 0 a Avanzado»); **Operativa en Vivo** (desde 13/11/2026) = asistencia a cualquiera de las tres operativas con Juan Facundo (`acc.opJuan`, `acc.opJuanVip`, `acc.smtc006mh2nl1`; vale la fecha más reciente); Avanzada = `zooms.avanzada`; Presentación Membresías = `zooms.pres`; 1 a 1 = `zooms.uno`. Presentación FTDs y Cierre siguen solo en el perfil. `zooms.*` con `e: "no_asistio"` se pinta en rojo («No asistió»).
- **Resultado tras el 1 a 1**, leído de la venta de membresía abierta más reciente (`ventas` + `abonos`): sin abonos con `fecha_pago` = Agendó pago; abonos parciales con fecha = Agendó abono; parciales sin fecha = Abonó; sin venta (o sin abono ni fecha) = Sin acuerdo. Vencido = `fecha_pago` < hoy. Mientras las ventas cargan no se inventa «Sin acuerdo» (conteos en «…»).
- **Upgrade**: cada venta de membresía saldada cierra un ciclo; las etapas solo cuentan con fecha posterior al último pago (si no hay venta registrada, `upgrade_fecha`). El ciclo de upgrade no pide Básica ni Operativa. Etiqueta «Upgrade · desde <fecha>».
- **Oro** es el nivel máximo: sin flechas, al final («Oro · nivel máximo»).
- **Orden «Cerca del cierre»** (por defecto): 1 a 1 con fecha de pago/abono (la más próxima arriba, con los vencidos de hasta 7 días, `DIAS_VENCIDO_ARRIBA`), luego Abonó sin fecha, luego los vencidos de más de 7 días (el menos viejo primero, para que no se acumulen arriba), luego Sin acuerdo; después Presentación, Avanzada, Operativa, Básica y sin etapas, lo más reciente arriba.
- El progreso X/29 y la lista de servicios con check ya no están ni en la fila ni en la ficha expandida (que queda con nota y botones). El **perfil** tampoco lista servicios ni actividades puntuales (los datos siguen en `acc` / `puntuales`): solo tiene el «Embudo de venta» para corregir etapas, con la Básica (`acc.nivel0`) y la Operativa como primeras filas.
- Diseño: flechas encadenadas con ícono, color por etapa (`--etp1..5` en `tema.css`, claro y oscuro; la Operativa es `--etp5`, verde azulado) y fecha «10/oct». En celular las flechas ocupan todo el ancho de la tarjeta (también bajo el número del ranking) y usan el nombre corto («Membresías»); en fila con ícono al lado solo si la fila de flechas mide ≥560px (container query), y el nombre largo desde 720px.
- **La tarjeta ya no se despliega (13/11/2026).** Desplegarla solo mostraba WhatsApp, copiar número, Perfil y Eliminar, y Sanviv lo veía como un paso de más. Ahora el nombre abre el perfil, y ahí están WhatsApp, llamar, copiar (bajo el teléfono) y «Eliminar persona» (al pie). La nota se ve como insignia «Nota» con el texto al pasar el cursor. Solo en Comunidad: la tarjeta de un **lead** sí se despliega, porque ahí vive su seguimiento.
- **Cada flecha es un botón que edita su etapa** (`public/js/etapaeditor.js`). Básica y Operativa: «Asistió» o «Pendiente» (asistencia a un servicio, `acc`); Avanzada, Presentación y 1 a 1: «Asistió», «No asistió» o «Pendiente» (`zooms`; Pendiente borra el zoom, igual que en el perfil). Fecha con atajos Hoy/Ayer. Marcar la Operativa escribe en la operativa de la que venía la fecha, o en «en Vivo» si no había; Pendiente quita la asistencia a las tres. En un ciclo de upgrade avisa si la fecha es anterior al último pago (no contaría).

## Vista Tabla de Comunidad (desde 23/11/2026)

Pedido de Sanviv: alternar Comunidad entre «Flechas» (la vista de etapas) y «Tabla» (filas tipo Excel). El selector va en la tira de estado (`#cliEstado`), que es lo único visible en escritorio y en celular; la elección y el orden se recuerdan en el navegador (`nx.vistaCom`, `nx.ordTabla`). Código: `public/js/comtabla.js`; ui.js le pasa la misma población, filtros, búsqueda (nombre o teléfono) y paginación.

- Columnas: Cliente (fija al deslizar de lado), **Días en Nexus desde el primer FTD** (`comunidad_desde`; por defecto ordena de más días a menos), Etapas (las mismas de `embudo.js`, tocables para editar) con el resultado de pago, **Serv.** (servicios distintos de `acc` sin operativas: `acc` guarda la última fecha por servicio, no cada asistencia), **Oper.** (de las 3 operativas), **Punt.** (puntuales con `acc`), Última nota (`notas_cliente` más reciente), Necesidad y Recomendación de venta. Los zooms de venta no se cuentan aparte: ya son etapas (decisión de Sanviv).
- `clientes.necesidad` y `clientes.recomendacion` (SQL 75) se editan en la celda (Enter guarda, Shift+Enter salto) o en el perfil, **campo por campo** con `dbPatch`; no viajan en `mapAEditar` para que guardar el perfil no pise lo que escriba la IA. `recomendacion` NULL = se muestra la derivada de la etapa y del pago (`recomendacionAuto`), marcada «Según etapa».
- Las celdas son `<textarea>`: el repintado al llegar las ventas ya respeta un TEXTAREA con foco; un `contenteditable` perdería lo tecleado.
- **Resumen nocturno con IA** (`vm/resumen-ia/resumir.py`, SQL 76): solo para cuentas con plan Pro y el admin (desde 29/11/2026, `plan_vigente`, SQL 81; antes `resumen_ia_agentes`). Ver [[aportes]]. Cada noche a las 23:00 de Colombia lee del `messages.db` del bridge la conversación completa de los clientes que escribieron desde la vuelta anterior, transcribe sus audios nuevos (Whisper; los viejos ya no se pueden bajar, la caché guarda los transcritos) y **reemplaza** necesidad y recomendación (decisión de Sanviv: la IA pisa aunque se haya editado a mano). Supabase solo tiene 12 h de entrantes; por eso corre en la VM. Historial útil de Sanviv: desde abril 2026.
- **Modelo: Gemma 4** (`@cf/google/gemma-4-26b-a4b-it`) desde el 26/11/2026, antes Llama 3.3 70B. Es ~3 veces más barato; probado con 10 clientes del piloto (mejor en 6, igual en 3, peor en 1). **Obligatorio** `chat_template_kwargs.enable_thinking=false`: sin eso gasta la salida «pensando» y responde vacío. Tokeniza ~2,1 caracteres por token (no 3,3): el presupuesto se estima con eso. Tope por noche 6.000 neuronas (la cuota gratis de 10.000 es compartida con la pregunta del link).
- **Propensión a comprar** (SQL 77, 26/11/2026, pedido de Sanviv): en la misma llamada la IA da `propension` (alta/media/baja) y `propension_motivo` (una frase), usando el chat y los datos del panel que manda `resumen_ia_pendiente` (Básica/Operativa de `acc`, zooms, venta de membresía abierta con lo abonado y la fecha). «Qué hacer» es la `recomendacion` de siempre, no un campo nuevo. El agente corrige el nivel en la Tabla (columna «Propensión», select en la pastilla) o en Mi día; la corrección guarda `propension_manual_en` y **gana hasta que el cliente vuelva a escribir**: `resumir.py` solo la pisa si hay un mensaje del cliente posterior en el bridge, y entonces la deja en NULL. Quien no tiene propensión entra como «deuda» (primera carga repartida en varias noches). Mi día muestra las 5 más propensas en el paso «Cerrar» (ver `mi-dia.md`).

## Móvil

No asumir que la composición de escritorio aplica a móvil. Varias mejoras recientes se diseñaron explícitamente para dejar móvil intacto.

## Personas inactivas

`clientes.inactivo_desde` (con `inactivo_motivo`) marca a quien dejó de responder, pidió no seguir o tiene el número dado de baja. `NULL` = activa.

No es una membresía: estado y nivel son ejes independientes, alguien puede ser Oro e inactivo. Meterlo en `membresia` habría contaminado FTD y comisiones.

Reglas:

- **no se borra**: conserva asistencia, ventas e historial;
- queda fuera de la lista de Personas y de los conteos por membresía;
- se ve con su propio filtro, y la tira de estado dice cuántas quedaron sin mostrar;
- el motivo es **solo un dato** para excluir, pero **sí se muestra**: cada motivo tiene una forma larga (perfil) y una corta (insignia de fila);
- reactivar es un clic, sin distinción por motivo;
- se pueden incluir a propósito, tanto en Masivo como al programar una actividad, con un interruptor que nace apagado en cada tanda;
- la fecha se sella al marcar y **no se reinicia** al cambiar el motivo: interesa desde cuándo dejó de recibir mensajes.

La base sostiene la coherencia: fecha y motivo existen o faltan juntos, y el motivo está restringido a los cuatro valores. La UI nunca puede producir un par inválido, pero la restricción cubre la llamada directa.

Ver [[../03-domain/messaging-rules]] para dónde se aplica la exclusión.

## Desfase horario

El perfil guarda la diferencia de hora del cliente con Colombia (`tz_offset_min`, en minutos; `NULL` = sin definir). Existe para que la hora del mensaje llegue ya convertida.

Lo pone el agente a mano y **no se deduce del país**: un mismo país puede tener varios husos —México tiene tres— así que adivinar acierta a veces y falla en silencio el resto. Única excepción: al escribir un número `+57` completo el formulario pone país Colombia y diferencia 0 (un solo huso, sin horario de verano). Un `+52` completo pone país México y deja la hora sin tocar (`paisDesdeTel` en `public/js/ui.js`). El CSV no hace esta deducción. El selector va en saltos de media hora y agrupado por dirección (atrasada / adelantada), con un ejemplo vivo debajo: es lo único que delata un signo invertido antes de que el error salga por WhatsApp.

Ver [[../03-domain/messaging-rules]] para cómo se usa en el texto.

## Seguimiento

La programación desde Personas debe respetar:

- selección inicial vacía;
- propiedad `owner_id` para envíos;
- un solo seguimiento activo por cliente/actividad;
- confirmación antes de encolar;
- preservación de asistencia histórica.

## Código relacionado

- `public/js/seguimiento.js`
- `public/js/state.js`
- `public/js/data.js`
- `public/index.html`
- estilos de Personas en `public/css/`

## Relacionado

- [[../03-domain/activities-followups]]
- [[../03-domain/messaging-rules]]
- [[ui-theme-responsive]]
- [[../08-memory/dangerous-patterns]]