# Patrones peligrosos

Errores que ya produjeron daño real o estuvieron cerca de hacerlo. No tratarlos como anécdotas: son invariantes de diseño.

## DP-001 — Selección invisible de destinatarios

### Incidente

El panel de programación preseleccionaba a todos los faltantes. El buscador ocultaba filas, pero no las retiraba de `segSel`. Un agente podía ver un solo nombre y, al programar, encolar decenas.

Se observaron 43 registros programados en el mismo milisegundo después de unas pocas selecciones manuales.

### Causa

Confundir tres conjuntos diferentes:

- visibles;
- seleccionados;
- destinatarios finalmente encolados.

### Protección

- `segSel` nace vacío.
- "Marcar visibles" respeta el filtro.
- Confirmación siempre antes de encolar.
- Mostrar cantidad real y nombres representativos.
- No introducir nuevamente selección masiva implícita.

---

## DP-002 — Duplicar seguimientos activos

### Incidente

Una advertencia de UI permitía aceptar duplicados. Se llegaron a crear múltiples seguimientos activos por cliente y actividad, con ráfagas repetidas de mensajes.

### Protección

- invariante en base: máximo un seguimiento `activo` por `(cliente_id, actividad_id)`;
- la UI omite duplicados activos en vez de preguntarle al operador si quiere correr el riesgo;
- traducir conflicto 23505 a mensaje entendible;
- `cancelado` y `completado` no bloquean una nueva programación válida.

---

## DP-003 — Enrutar bridges por puerto

### Incidente

Al distribuir bridges entre más de una VM, se usó el puerto como clave global. El mismo número de puerto podía existir en hosts distintos y una entrada pisó a otra. Mensajes de un agente terminaron saliendo por el WhatsApp de otra persona; un número fue bloqueado.

### Protección

La identidad es `owner_id`.

```text
owner_id -> host + puerto
```

Si no se resuelve el canal correcto, fallar cerrado. Nunca caer por defecto a `localhost` o a un bridge distinto.

---

## DP-004 — Suponer que visibilidad RLS autoriza envío

### Riesgo

Un director ve clientes de sus agentes para supervisar. Usar "todo lo visible" como población de envío hace que su WhatsApp contacte clientes que no le pertenecen.

### Protección

Para envío:

```text
cliente.owner_id == auth.uid()
```

La visibilidad jerárquica y la propiedad de envío son conceptos separados.

---

## DP-005 — Borrar padre antes de cancelar dependencias

Eliminar una actividad antes de cancelar seguimientos/mensajes deja dependencias sin un identificador fiable para limpieza.

### Protección

Cancelar primero, borrar después.

---

## DP-006 — Falsos positivos en pruebas RLS

Se escogió como usuario supuestamente ajeno alguien que sí pertenecía a la jerarquía del director. La política parecía demasiado permisiva cuando la prueba estaba mal construida.

### Protección

Antes de una prueba negativa, verificar explícitamente relaciones `director_id` y owner.

---

## DP-007 — Banco visual incompleto

Probar solo el bloque modificado sin el encabezado/entorno real ocultó problemas de escritorio que aparecieron al desplegar.

### Protección

Si el componente vive en `#app`, el banco debe montar el contexto real necesario: encabezado, selector, buscador y contenedor. Validar render a escritorio y móvil.

---

## DP-008 — Columna/estado redundante sin lector

El proyecto ya ha sufrido campos escritos que nadie consumía o flags que duplicaban una verdad derivable. Esto produce estados muertos que confunden futuras modificaciones.

### Protección

Antes de agregar una columna o bandera, responder:

1. ¿quién la lee?
2. ¿existe ya otra fuente de verdad?
3. ¿puede derivarse de datos actuales?

Ejemplos: el rastreo se determina por presencia de `clic_token`; el progreso de campañas se calcula desde mensajes reales, no desde un contador paralelo.
---

## DP-009 — Mensaje que sale antes que la invitación

### Incidente

19/08/2026. Una agente programó una actividad de las 19:00 y difirió la invitación a las 18:01, precisamente para saltarse el recordatorio de una hora. El recordatorio salió igual, a las 18:00: **61 personas leyeron «en 1 hora empieza X» un minuto antes de ser invitadas.**

La causa es que los cuatro recordatorios se cuelgan del **inicio de la actividad**, mientras que la invitación se cuelga de **cuándo se invita**. Son dos relojes distintos y el código solo comparaba contra `ahora`, así que un mensaje futuro pero anterior a la invitación pasaba el filtro.

Con la invitación inmediata el defecto no se ve: todo lo pasado ya se descartaba. Solo aparece al diferirla, que es cuando los dos relojes se separan.

### Protección

- la invitación es el **primer contacto**: nada del mismo seguimiento puede salir antes o en el mismo instante;
- la referencia es la hora de la invitación, no `ahora`. Sin invitación (el agente ya invitó por fuera) vuelve a ser `ahora`;
- lo que se omite **se dice** en el aviso de confirmación, con nombre propio: saltarse un recordatorio en silencio se descubre tarde;
- la misma regla aplica al **cambio de hora** de la actividad, que recalcula los recordatorios y puede meterlos antes de una invitación todavía pendiente. Ahí el piso es `max(ahora, invitación pendiente)`.

### Señal para el futuro

Cuando dos mensajes de un mismo flujo se calculan desde orígenes distintos, comparar contra `ahora` no ordena nada. Hay que comparar contra el hito que los ordena de verdad.

---

## DP-010 — Botón de guardar sin bloquear

### Incidente

20/08/2026. Se reportó que los clientes se creaban por duplicado. En la base había tres pares idénticos, creados con **8, 64 y 163 ms de diferencia**: un doble clic, no dos capturas.

`guardarBtn` no se deshabilitaba. Las dos ejecuciones del manejador leían `state.clientes` antes de que ninguna inserción llegara, así que la comprobación de «ese número ya es de alguien» pasaba en las dos.

Dos de esos duplicados ya tenían seguimientos colgando, o sea que esas personas recibieron los mensajes dos veces.

### Protección

- bloquear el botón **antes del primer `await`**, y liberarlo en `finally` para que un fallo a mitad no deje el formulario muerto;
- restaurar la etiqueta con un literal, no con lo que hubiera en el DOM: leerla puede dejar «Guardando…» pegado para siempre;
- un botón deshabilitado no despacha clics, así que el bloqueo síncrono basta contra el doble clic. **No basta contra dos pestañas**: eso solo lo cierra una restricción en base.

### Señal para el futuro

Cualquier manejador `async` que inserte una fila tiene esta carrera. Al escribir uno, la pregunta es «¿qué pasa si lo tocan dos veces seguidas?», y la respuesta no puede depender de la comprobación previa contra el estado en memoria: ese estado es viejo desde el primer `await`.

`seguimiento.js`, `ventas.js` y `masivo.js` ya bloqueaban los suyos; `ui.js` era el único que no.

**Reincidencia 15/10/2026.** `masivo.js` sí bloqueaba, pero **después** de `await canalVinculado()`. Un doble clic encoló el mismo masivo dos veces (dos campañas, 161 ms aparte) y 25 personas lo recibieron doble. `envioleads.js` y `repaso.js` tenían el mismo orden y se corrigieron a la vez. Bloquear «antes de insertar» no basta: tiene que ser antes de **cualquier** `await`, incluidas las comprobaciones previas.


---

## DP-011 — Leer el SQLite de un proceso vivo lo bloquea

Detectado el 26/08/2026, en producción, con un mensaje real perdido.

`chats_sync.py` lee las bases de los bridges para publicar los chats recientes. Se abrieron con `mode=ro`, dando por hecho que «solo lectura» no molesta a nadie.

No es así. Las bases de los bridges están en **`journal_mode = delete`**, no WAL. En ese modo **un lector toma candado COMPARTIDO y con eso bloquea al escritor**. El bridge de Santiago Viveros falló al guardar una clave de remitente:

```
Error decrypting message ...: failed to store sender key ...: database is locked
```

Ese mensaje entrante se quedó sin descifrar. No hubo error visible en el panel ni en el worker: el daño ocurrió del lado del bridge.

### Protección

- para leer la base de otro proceso, `mode=ro` **no basta**: hay que añadir **`nolock=1`**, que no toma ningún candado;
- el precio es leer a mitad de una escritura, así que cada lectura va en su propio `try/except` y una lectura corrupta (`database disk image is malformed`) solo salta a ese agente hasta el ciclo siguiente;
- comprobar el modo antes de asumir nada: `PRAGMA journal_mode`. En WAL un lector no estorba; en `delete`, sí.

### Señal para el futuro

Cuando una función accesoria toca los datos de un proceso crítico, la pregunta no es «¿puedo leerlo?» sino «¿qué le cuesta a él que yo lea?». Enviar y recibir es lo que no puede fallar; publicar una lista de chats puede esperar un ciclo. Cuando las dos cosas compiten, la accesoria cede siempre.

## `toISOString()` para fechas de calendario: el mes se cierra en UTC

`hoyISO()` era `new Date().toISOString().slice(0, 10)`. `toISOString()` devuelve
**UTC**, y Colombia es UTC-5: entre las 7 p. m. y la medianoche el sistema ya
estaba en el día siguiente. El 31 de agosto a las 8 p. m. el panel decía
septiembre, con lo que el mes de FTD y ventas se cerraba **cinco horas antes de
tiempo** y lo vendido esa noche caía en el periodo equivocado.

Es traicionero porque no falla nunca en horario de oficina: solo aparece en la
franja de la noche, y justo la última noche del mes es cuando hace daño.

### Protección

- para una fecha de CALENDARIO (día, mes, periodo) hay que fijar la zona:
  `Intl.DateTimeFormat` con `timeZone: "America/Bogota"`, no `toISOString()`;
- se fija la zona en vez de usar la del equipo porque el cierre de mes es el
  mismo para todo el equipo: no puede depender de cómo tenga el reloj quien
  abra el panel;
- se declara la zona y no un `-5` fijo, para que sea el navegador quien
  mantenga esa regla;
- `formatToParts` y no `format`, para no depender del separador ni del orden
  que decida la configuración regional.

### Dónde NO aplica

Una DURACIÓN (por ejemplo «días desde la última asistencia» en `stats.js`) resta
dos instantes y no cruza ningún borde de calendario: ahí `new Date()` está bien.
La distinción es día-calendario contra instante.

## Descargar un recurso una vez por destinatario

El worker de WhatsApp bajaba el archivo de Storage por cada mensaje, no por cada
archivo. Enviar un video de 9 MB a 60 personas costaba 540 MB de egress. En
agosto de 2026 eso se comió ~4 GB de los 5 GB/mes del plan free de Supabase.

Es traicionero por dos razones. Primero, **no se ve**: el envío funciona
perfecto, nadie reporta nada y el costo solo aparece semanas después en un aviso
de cuota. Segundo, **escala con el éxito**: cuanto mejor funciona una campaña,
más caro sale, y el salto fue de 180 MB en julio a 4 GB en agosto sin que nadie
cambiara código.

### Protección

- separar SIEMPRE «cuántos envíos» de «cuántos recursos distintos». Si un bucle
  por destinatario contiene una descarga, una subida o una llamada externa que
  depende solo del contenido, está multiplicando por N algo que es 1;
- cachear en disco y no en memoria cuando el proceso puede reiniciarse entre
  lotes;
- al meter una caché, revisar quién BORRA el archivo: el borrado que era
  correcto con un temporal por mensaje destruye la caché compartida.

### Señal para el futuro

Cuando un costo crece de golpe sin que nadie haya tocado el código, el candidato
no es el volumen de datos sino un factor de multiplicación escondido en un bucle.
Medir recursos distintos contra operaciones totales lo delata en una consulta.

## Usar como señal una columna que escribe otro proceso

Para la baja de agentes (15/09/2026) el primer diseño ponía `canales_wa.estado
= 'baja'` desde el panel y el ejecutor de la VM buscaba ese valor.

Habría durado **medio minuto**. Los bridges reescriben `estado` en cada latido
(~30 s) con su realidad (`vinculado`/`vinculando`). La señal desaparecía sola y
la baja nunca se ejecutaba — o peor, se ejecutaba a veces, según quién escribiera
último.

### Protección

Antes de usar una columna como señal entre dos procesos, preguntarse **quién
más la escribe y cada cuánto**. Si el dueño de esa columna es otro proceso, la
señal necesita columna propia; no es una bandera redundante, es lo único que
sobrevive al dueño.

`canales_wa.baja_en` es esa columna. El resto del estado sí se deriva de lo que
ya existía (`puerto` no nulo = pendiente), así que la columna nueva es una, no
tres.

### Y el reverso

`estado` deja de ser volátil en cuanto el bridge muere: por eso el ejecutor lo
fija a `'baja'` **al final**, ya con el proceso apagado, y ahí sí se queda. La
misma columna es poco fiable o perfectamente fiable según quién siga vivo.

## Renombrar a `.bak` no saca nada de un glob de bash

`provisionar.sh` se niega a repetir un puerto que aparezca en algún
`/home/ubuntu/nexus-bridges/*/env`. Para liberar el puerto de un agente retirado
hay que sacar su directorio de ese glob.

El propio script sugiere `mv $d $d.bak`. **No sirve**: bash sí expande
`fabian.bak/` en `*/`. Lo único que lo saca es un punto delante
(`.baja-fabian-20260915/`), porque `*` no hace match con nombres ocultos salvo
con `dotglob`.

### Y la trampa al probarlo

`pathlib.Path(x).glob("*/")` en Python **sí devuelve los nombres con punto**, al
revés que bash. Una prueba escrita en Python daba por bueno un archivado que en
realidad no liberaba nada; el caso pasó a verde por el motivo equivocado.

Cuando lo que se prueba es el comportamiento de OTRA herramienta, hay que
preguntárselo a esa herramienta. La prueba de `bajas.py` lanza `bash -c 'for d
in .../*/'` justamente por esto.

## Una ruta absoluta como contrato entre dos máquinas

El 15/09/2026, un video enviado por José Leonardo Angarita (bridge en
`10.0.0.23`, no en la máquina del worker) empezó a fallar con `no pude copiar
la imagen: [Errno 2] No such file or directory`. 17 invitaciones a un Zoom no
salieron.

`_copiar_media()` hace `scp ruta ubuntu@host:ruta` — copia al **mismo camino
absoluto** en la otra máquina. Eso era correcto mientras `descargar_media()`
bajaba a `/tmp`, que existe igual en las dos VM. El 07/09 se integró una caché
de multimedia (ver arriba) que cambió el origen a
`/home/ubuntu/nexus-worker/cache-media/...`, un directorio que solo se crea
donde corre el worker. Nadie tocó `_copiar_media()`: dejó de ser cierto sin que
cambiara una sola línea suya.

Se rompió en silencio **diez días**: la última multimedia hacia esa máquina
antes del cambio fue el 05/09, la siguiente el 15/09, y para entonces nadie
recordaba que la caché tocaba esa ruta.

### Protección

Una ruta de archivo que cruza a otra máquina por `scp`/`rsync`/similar es un
**contrato de infraestructura**, no un detalle interno de quien la genera. Antes
de cambiar DÓNDE vive un archivo (mover un temporal a una caché, cambiar de
`/tmp` a un directorio propio, etc.), buscar todo lo que asume ese camino en
la OTRA punta — típicamente `grep` por el nombre de la función que lo genera,
no solo por la ruta literal, porque quien la consume puede reconstruirla en
vez de recibirla.

La revisión de la caché de multimedia (04/09) sí cazó dos usos compartidos
(el borrado al terminar, la conversión de audio) pero no este tercero, porque
vive en una función distinta (`_copiar_media`, en la sección de envío, no en
la de descarga) que nunca menciona `descargar_media` por nombre. Buscar por
quién LEE la ruta que devuelve una función es más seguro que enumerar de
memoria quién la usa.

### Señal para el futuro

Un error que dice literalmente el nombre del host remoto y "No such file or
directory" casi siempre significa que el lado local y el remoto dejaron de
compartir un supuesto sobre rutas. Confirmar en minutos con un SSH manual
(`ls` del directorio esperado en la otra punta) antes de teorizar.

## Esconder un campo no es vaciarlo (27/09/2026)

La ficha esconde el bloque de FTD cuando el nivel es `Lead`. Pero al SALIR de
Lead rellena el broker vigente con la fecha de hoy, y al VOLVER a Lead se
escondía el bloque **conservando esa fecha**. El Lead se guardaba con FTD y
`ftdDelMes`, que cuenta fechas sin mirar la membresía, lo contaba como FTD del
mes. O sea: plata.

Camino exacto: «Nuevo cliente» → Lead → Beca → Lead → guardar.

### La forma general

Un formulario con campos que aparecen y desaparecen según otro campo tiene
**dos estados**: lo que se ve y lo que se va a guardar. Esconder solo toca el
primero. Cada vez que un control se oculte hay que decidir explícitamente qué
pasa con su valor, y lo normal es que haya que vaciarlo.

Ya había mordido antes en la selección de destinatarios (DP-001: filtrar
escondía gente que seguía seleccionada y contada). Es el mismo defecto: estado
invisible que sigue vivo.

### Protección

1. Vaciar el estado al esconder el bloque, no solo al guardar.
2. Cinturón en el guardado (`mem === "Lead" ? {} : limpios`).
3. **CHECK en la base** (`clientes_lead_sin_ftd`), porque una regla que nunca
   debe violarse no se sostiene con una advertencia de interfaz: no protege
   contra dos pestañas, contra la API directa ni contra la próxima regresión del
   mismo formulario.

Y al ocultar un bloque, dejarlo VACÍO en el DOM cuando no aplica: un input
escondido pero vivo lo sigue leyendo quien lo consulte por id.

## El MCP de Supabase se cuelga con cualquier `DROP` (05/10/2026)

`execute_sql` (y `apply_migration`) **expira a los 60 s sin hacer nada** si la consulta contiene un `DROP` —`drop trigger if exists`, `drop policy if exists`, `drop constraint if exists`—, aunque el objeto no exista y aunque no haya ningún bloqueo en la base. Todo se deshace (la llamada es una sola transacción). Verificado bisecando: el mismo bloque sin los `DROP` aplica en segundos; un `drop trigger if exists` solo, con avisos silenciados y `lock_timeout`, se cuelga igual. Probablemente el MCP trata el `DROP` como destructivo y espera una confirmación que nunca llega.

Esto explica también el «cuelgue» del trigger de `canales_wa` del 02/10, que se atribuyó a contención de bloqueos: aquella consulta llevaba `drop trigger if exists`, y la que entró fue un `create trigger` sin `drop`.

Cómo trabajar:
- Para objetos NUEVOS, aplicar solo `create …` (sin el `drop … if exists` de idempotencia). El archivo en `sql/` puede conservar los `drop` para quien lo reaplique por otra vía.
- Si de verdad hay que borrar algo, hacerlo por el editor SQL del panel de Supabase, no por el MCP.
- Antes de aplicar en producción, probar en `begin; … ; do $$ begin raise exception '…'; end $$;`: el error final deshace todo y devuelve los resultados en el mensaje.

## Importar una dependencia de CDN con un rango de versión (15/10/2026)

`public/js/supabase.js` importaba `https://esm.sh/@supabase/supabase-js@2`. Con el rango, esm.sh sirve **la última 2.x en cuanto se publica** y la compila bajo demanda en su primer pedido. El 15/10/2026 a las 07:57 (Bogotá) salió la 2.118.0 y minutos después el panel quedaba en blanco —solo el fondo del tema— **sin que hubiera cambiado una línea del repo** (el último despliegue era de la noche anterior).

Por qué se ve así: `supabase.js` es la raíz del grafo de módulos (casi todo lo importa). Si su import de CDN falla, ningún módulo llega a evaluarse: no corre `boot()`, no se muestra ni el login ni la app. `tema.js` sí corre porque es un `<script>` clásico aparte, por eso el fondo sí respeta el tema.

Cómo trabajar:
- Toda dependencia de CDN va con **versión exacta** (`@2.117.3`, `@1.15.3`, `@1.5.4`), nunca `@2` ni `@latest`. Subir de versión es un cambio deliberado: se prueba y se despliega como cualquier otro.
- Desde el entorno de Claude no se llega a `esm.sh` ni a `workers.dev`: para reproducir, construir el bundle de la versión con `npm` + `esbuild` (npm sí es accesible) y servirlo en lugar de esm.sh con `page.route`.
- Diagnóstico rápido de «pantalla vacía»: si ni siquiera aparece el login, el fallo es de **carga/enlace de módulos** (un import que no resuelve, un error de sintaxis, un `$("id")` nulo al nivel superior), no de datos: un fallo al pintar con datos deja visible el menú lateral y un toast.
- Opción a futuro (decisión pendiente): servir el bundle desde `public/` para no depender de esm.sh en tiempo de ejecución.

## Sobrescribir un archivo en la misma URL detrás de una caché por URL

Hasta el 20/10/2026 la imagen de un servicio se reemplazaba con `upsert` en la misma ruta. Con la caché de multimedia del worker (clave por URL) y el CDN de Storage, el panel mostraba la imagen nueva y WhatsApp seguía recibiendo la vieja. Regla: cualquier archivo que el worker vaya a enviar debe cambiar de URL cuando cambia su contenido. Ver `04-features/media-attachments.md`.

## Insert en lote con columnas distintas por fila (28/10/2026)

`SB.from(t).insert([...])` manda la **unión** de columnas de todas las filas, y a la fila que no
trae una columna le llega **NULL**, no el default de la base. Al agregar `estado: 'retenido'` solo a
la fila `pregunta_link`, el resto de la tanda iba con estado NULL, la base la rechazó entera y
quedaron 37 seguimientos `activo` sin ningún mensaje (no salió ni la invitación). Regla: si una
fila del lote lleva una columna con default en la base, ponla explícita en todas. Y si el insert de
mensajes falla, `programar()` cancela los seguimientos recién creados.

## Contar la invitación a una puntual como asistencia (12/11/2026)

`clientes.puntuales[actividad]` se crea al **invitar** (`conf`); solo `acc` dice que asistió. Al rellenar `zooms.avanzada` de clases pasadas (12/11/2026) se contó la existencia de la clave y se marcó como asistentes a invitados que no fueron; hubo que recalcular desde `puntuales[id].acc`. Regla: cualquier conteo o relleno de asistencia a puntuales filtra por `acc`, nunca por la presencia de la clave.


## Dos hilos reescribiendo `generar_notificaciones()` a la vez (23/11/2026)

La función del cron de avisos se reemplaza **entera** (`create or replace`) y los CHECK de tipos se
redefinen completos. Dos hilos la reescribieron con 4 s de diferencia partiendo de la misma versión
vieja: la segunda migración borró el aviso `sin_enlace` y su tipo en los CHECK, aunque ambas dijeron
«success». Regla: justo antes de aplicar, leer `pg_get_functiondef` y los CHECK de producción (y
`supabase_migrations.schema_migrations` reciente), y verificar después que el bloque propio sigue ahí.

## Recortar texto con `.slice()` antes de mandarlo a la API (03/12/2026)

`texto.slice(0, 60)` corta por unidades UTF-16: si el carácter 60 es un emoji, queda la mitad
suelta (`\ud83d`). PostgREST rechaza **todo** el cuerpo con `PGRST102 «Empty or invalid json»`;
así falló el envío masivo cuando el mensaje tenía un emoji justo en el corte del nombre de la
campaña. Regla: para recortar texto que va a la base usa `recortar(s, n)` de `state.js` (corta por
caracteres). Mostrar en pantalla con `.slice()` no rompe nada.

## Seguimientos creados y mensajes sin guardar (03/12/2026)

`programar()` inserta primero los seguimientos y después arma e inserta los mensajes. Solo el
error del insert de mensajes cancelaba los seguimientos: una excepción al ARMAR los mensajes
(entre los dos inserts) dejó 42 seguimientos `activo` sin ningún mensaje, que además bloqueaban
reprogramar (409 por `uno_activo_por_actividad`). Regla: todo lo que pase entre crear los
seguimientos y guardar sus mensajes va bajo el mismo catch que los cancela (`segsSinMensajes`).

## Programar con la copia en memoria de la actividad (07/12/2026)

El panel de programar guardaba la actividad que tenía `actividades` al tocar «📨 Programar». Se
guardó una nota de voz (serie de la invitación) y se tocó «Programar» mientras la lista aún se
recargaba: el panel tomó la copia vieja y 50 invitaciones salieron sin el audio. Regla: lo que
se encola (serie, invitación, imagen, notas «Solo yo», hora) se lee de la base en `programar()`
justo antes de armar los mensajes (`COLS_ACTIVIDAD`), no de lo cargado al abrir el panel.
