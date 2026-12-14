# Notificaciones push al agente

Avisos en la PC y el teléfono del agente aunque el panel esté cerrado. Web Push estándar, sin app nativa (14/10/2026).

## Piezas

- `public/sw.js` — service worker: solo `push` y `notificationclick`. **Sin manejador `fetch` a propósito**: un SW que cachea serviría paneles viejos tras cada despliegue.
- `public/js/notificaciones.js` — fila «🔔 Notificaciones» en Más, modal para activar por dispositivo, elegir tipos y «Enviar una prueba». Al entrar renueva la suscripción si ya hay permiso; al cerrar sesión la quita (`olvidarDispositivo`).
- `supabase/functions/enviar-push/index.ts` — Edge Function (verify_jwt) que reclama la cola y envía con `web-push`. Se despliega con el MCP de Supabase; no hay CLI en el repo.
- SQL: `sql/2026-10-14_34_notificaciones_push.sql` (aplicado).

## Flujo

```text
evento → notificar() → notificaciones (cola + dedupe por owner_id+clave)
       → trigger de sentencia → pg_net → enviar-push → push_suscripciones del dueño
cron «notificaciones» (pg_cron, cada minuto) → generar_notificaciones() + reintentos
```

`notificar()` no encola si el dueño no tiene dispositivos o apagó el tipo (`notif_apagadas`). `reclamar_notificaciones()` evita doble envío entre trigger y cron. Un aviso con más de 2 h sin entregarse se abandona.

## Eventos

| tipo | origen | clave (dedupe) |
|---|---|---|
| `zoom` | cron: actividad `activa` que empieza en ≤60 min; al dueño y a quien tenga seguimientos no cancelados en ella | actividad + inicio (reprogramar vuelve a avisar) |
| `sin_enlace` | cron: actividad `activa` del creador (`owner_id`) que empieza en ≤10 min con `enlace` vacío (columna NOT NULL: vacío o solo espacios = sin enlace). Siempre, aunque no tenga invitados (Sanviv, 23/11/2026). Cualquier texto cuenta como enlace (Zoom o comunidad). `sql/2026-11-23_74_aviso_sin_enlace.sql` | actividad + inicio |
| ~~`sin_respuesta`~~ | **Quitado** el 27/11/2026 (`sql/2026-11-27_78_…`): pedía cancelar a mano en un botón que ya no existe y el freno es automático (pregunta del link). El tipo sigue en los CHECK por filas históricas | — |
| `canal` | trigger `canales_wa`: `vinculado` → otro estado, sin `comando`/baja | por hora |
| `canal` | cron: `vinculado` pero sin latido >10 min (y <1 día) | último `actualizado` |
| `canal` | cron: ≥3 errores en 30 min y ≥ enviados | por día (Bogotá) |
| `deposito` | cron: promesa de depósito propia (`promesa_en`) que llega a su hora; sin hora (00:00:01) → 9:00 Bogotá de ese día (`deposito_aviso_en`). Leads activos y becados con promesa de 2º depósito; sin Caídos. Ventana de 15 min hacia atrás. SQL: `sql/2026-11-23_73_aviso_hora_deposito.sql` | cliente + `promesa_en` (reagendar vuelve a avisar) |
| `lead_hl` | trigger `crm_leads` AFTER INSERT (lead nuevo de HighLevel; reasignar es UPDATE y no avisa). SQL: `sql/2026-10-19_41_notificar_lead_hl.sql` | id del lead |
| `respondio` / `temperatura` / `escribio_hoy` | trigger `chats_recientes` al cambiar `entrante_en` | cliente + `entrante_en` |
| `envio` | trigger `mensajes_programados`: el worker cancela o falla un mensaje (`error` no nulo, sin `omitido:`). Ver [[../03-domain/messaging-rules]] «Tope diario» | causa + campaña/actividad + día |
| `aviso` | admin: Administración › Avisos. `enviar_avisos()` lo llama el trigger de inserción en `avisos` («Ahora») y el cron (programados). A todas las cuentas aprobadas; no se puede apagar | id del aviso |
| `aporte` | `avisar_aporte()` (al admin: aporte por revisar) y `revisar_aporte()` (al agente: aprobado o rechazado). No se puede apagar. Ver [[aportes]] | id del aviso de aporte |

WhatsApp entrante: título con el **nombre completo** del cliente (antes solo el primero; con muchos José no se sabía quién era. Sin nombre, el teléfono. 27/11/2026). **Un aviso por mensaje**, combinando los hechos nuevos (respondió a tu último envío de ≤3 días, subió de temperatura, primer mensaje del día). El tipo es el más importante encendido: respondió > temperatura > escribió hoy. Solo clientes propios (`owner_id` del chat). Escribió hoy y temperatura solo para leads y pendientes de depósito (lo que lista «Hoy»). Hereda la demora de ~5 min y los huecos de `chats_sync` (ver [[../05-integrations/whatsapp-worker]]: un bridge que no sincroniza no genera avisos).

## Avisos del administrador

`sql/2026-10-20_44_avisos_administrador.sql`. El admin escribe título y mensaje, los envía ya o a una fecha/hora, y guarda plantillas (`aviso_plantillas`, solo admin). Cada aviso sale por dos caminos porque el push solo llega a quien lo activó (3 de 20 cuentas el 20/10/2026):

- push tipo `aviso` (no está en `notif_apagadas`, así que no se apaga);
- ventana «Aviso del equipo» al abrir el panel o volver a la pestaña (`public/js/avisos.js`), hasta que la cuenta la cierra (`aviso_vistos`, por cuenta). Solo avisos de los últimos 7 días; quien lo escribió no lo ve.

`enviado_en` lo marca solo la base (grants por columna); un aviso enviado no se edita ni se cancela (política `avisos_upd`). Nadie borra avisos: cancelar deja la historia.

## Novedades y su tutorial (11/11/2026, rama `novedades-campana`)

Para anunciar una funcionalidad nueva con un tutorial. Distinto de los avisos: no lo escribe el admin desde el panel, vive en el código.

- `public/js/novedades.js` tiene la lista `NOVEDADES` (`clave`, título, texto, `url` del tutorial). Para anunciar otra se agrega arriba con una **clave nueva**: la marca de visto va por clave, así que reutilizarla haría que nadie la viera.
- Cada tutorial es una página propia en `public/novedades/` que se abre en un `iframe` del mismo sitio dentro de la ventana de novedades. El de notas de voz es copia del artefacto publicado en claude.ai: si se cambia uno, cambiar el otro.
- **Una sola vez por cuenta:** al entrar, si hay una novedad sin ver, su tutorial se abre solo y queda marcado en `novedades_vistas` (por cuenta, `sql/2026-11-11_67_novedades_vistas.sql`). Sin la tabla, recuerda el visto solo en ese navegador (`localStorage`).
- Se abre **después** del repaso diario y del aviso del equipo, y solo si ninguno de los dos quedó abierto: dos ventanas apiladas al entrar no las lee nadie. Si esa vez no le tocó, sale en la próxima entrada.
- **Novedad sin tutorial** (23/11/2026, «Pregunta antes del link»): entrada sin `url`. No se abre sola
  al entrar (solo enciende el punto); al tocarla marca visto y ejecuta `ir()`, que lleva a su lugar
  y repite en esa sesión los enfoques de `enfoque.js` (ver [[../03-domain/activities-followups]]).
- **Seguimiento por nivel** (14/12/2026, PR #139): tutorial propio `public/novedades/seguimiento-por-nivel.html`, mismo reproductor que el de notas de voz con otras escenas (no hay artefacto publicado que mantener en paralelo). Muestra la vista del agente; nunca nombra a Sanviv («del administrador», «Tu WhatsApp»).
- La **campana** (`#novInd`) va en el header junto al indicador de asistencias pendientes. Punto dorado = hay una novedad sin ver. Al tocarla vuelve a abrir el tutorial (con varias novedades, primero la lista).

## Regla de temperatura duplicada

`temp_base()` / `temp_con_entrante()` son una **copia en SQL** de `base()` / `calcTemp()` de `public/js/leads.js`. Si cambian las reglas de temperatura en el panel, hay que cambiar también estas funciones, o el aviso dirá «subió» cuando el panel no lo muestra.

## Seguridad

- Todo es solo del propio (`owner_id = auth.uid()`), como `chats_recientes`: un director no recibe los avisos de su equipo.
- Suscripciones solo por RPC (`registrar_push` reasigna el endpoint al usuario que inicia sesión en ese navegador).
- `notificar`, `reclamar_notificaciones`, `vapid_claves`, `guardar_vapid`, `disparar_push` sin grant a clientes.
- Llaves VAPID: las generó la Edge Function y viven en Vault (`vapid_publica`, `vapid_privada`). La privada nunca salió de Supabase. Rotarlas invalida todas las suscripciones (cada dispositivo debe reactivar).

## Plataformas

- PC (Chrome/Edge/Firefox) y Android: directo desde el navegador.
- iPhone/iPad: solo con el panel agregado a la pantalla de inicio (iOS 16.4+). El modal lo explica.

## Pendientes conocidos

- `notificaciones` no se purga sola (el MCP exige confirmación para DELETE masivos). Volumen bajo; purgar a mano si crece.
- La prueba de punta a punta del 14/10/2026 usó un endpoint falso (respuesta 201): la entrega real en cada navegador se confirma con «Enviar una prueba».

## Relacionado

- [[leads-followup]] · [[channel-health]] · [[../03-domain/activities-followups]]
