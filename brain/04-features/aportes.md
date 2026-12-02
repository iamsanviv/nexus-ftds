# Aporte para mantener el sistema

Pedido por Sanviv el 29/11/2026. Se plantea como un **aporte simbólico** para cubrir servidores, WhatsApp e IA y no apagar el sistema, no como una venta. La interfaz evita «comprar» y «suscripción».

## ⏸ EN PAUSA desde el 02/12/2026

Sanviv: «pausemos todo lo que tenga que ver con pagos… dejemos que todo el mundo siga enviando gratis. No lo elimines por completo». Interruptor único: `ajustes_sistema.pagos_activos` (`sql/2026-12-02_87_pausa_pagos.sql`), leído con `pagos_activos()` y devuelto en `mi_plan` (`state.pagosActivos`, `pagosEnPausa()` en `aporte.js`). En pausa:

- `aporte_vigente` = true para todos → los triggers `exigir_aporte` no frenan envíos (ni el panel ni el worker, que antes cancelaba con «omitido: sin aporte vigente»).
- El panel no muestra «Elegir plan», «Mantener el sistema» ni el aviso diario; `exigirAporte()` deja pasar; `esPro()` = true → Mi día y conectar HighLevel para todos.
- `highlevel-lead` (v6) guarda los leads de todos.
- `altas_canal_pendientes()` no devuelve a nadie: el bridge se crea a mano como antes; el canal sin fila dice «pídele al administrador».
- NO cambian (leen `plan_vigente`, el plan real): tope diario de 500 del worker (`tope_diario`, el mismo desde octubre), resumen IA nocturno solo Pro/admin (cuota gratis de Workers AI) y tope mensual de 45.000 de Pro. La VM no necesitó cambios.

**Aviso de cierre** (02/12/2026, texto de Sanviv): `public/js/cierre.js`, tarjeta pequeña abajo, solo para agentes (no admin), sin push ni WhatsApp. Máximo una vez al día por cuenta en todos los dispositivos: el visto es una fila de `novedades_vistas` con clave `cierre-AAAA-MM-DD` (día de Bogotá), insertada al mostrarlo; si el insert falla (ya existe o sin red) no se muestra. Quitarlo: borrar `revisarCierre()` en `auth.js`.

Reactivar: `update public.ajustes_sistema set pagos_activos = true;` (service_role / SQL). Todo lo de abajo vuelve a aplicar tal cual.

## Regla

- Entrar y consultar el panel: gratis para todas las cuentas aprobadas.
- Programar envíos (seguimientos de actividades, masivo, seguimiento a leads, «Escribirle» del repaso) exige un aporte vigente.
- El admin queda exento.
- Diferencias de plan (Sanviv, 29/11/2026; `sql/2026-11-29_81_planes_esencial_pro.sql`). `plan_vigente(owner)` = `admin` / `pro` / `esencial` / null (con dos vigentes manda Pro); el panel lo lee con `mi_plan(fecha)` (`state.plan`, `esPro()` en `aporte.js`).
  - **Esencial** (corregido 29/11/2026, `sql/2026-11-29_84_topes_por_plan.sql`): seguimientos, pregunta antes del link y masivo con el **tope diario de 500 del worker** (≈15.000 al mes). El tope mensual de 500 del sql 81 fue un malentendido (Sanviv hablaba del diario) y se quitó.
  - **Topes por plan**: Pro no tiene tope diario y tiene **máximo 45.000 al mes** (trigger `mensajes_tope_masivo` → `TOPE_MES`, cuenta `masivo` + `invitacion` no cancelados del mes, `envios_mes`). `tope_diario(owner)` (solo service_role) devuelve 500 o null (Pro) para que el worker lo lea; el worker (VM1, `cupo_del_agente` → `tope_de`, aplicado 29/11/2026 12:52 UTC, respaldo `worker.py.bak-20261129-topeplan`) la consulta en cada lote; si la RPC falla aplica 500. El panel (`cargarCola` en `data.js`) usa `Infinity` para Pro.
  - **Pro**: masivo sin tope, resumen nocturno con IA (necesidad, qué hacer, propensión) y los 5 más propensos en Mi día. `resumen_ia_pendiente()` ya no usa `resumen_ia_agentes`: entrega los clientes de quien tenga plan `pro` o `admin`. El script de la VM no cambió, pero solo lee bridges de VM1: un Pro con bridge en VM2 no recibe resumen hasta llevar el script allá.
  - **Mi día y conectar HighLevel son solo Pro** (29/11/2026): ver `brain/04-features/mi-dia.md`. La Edge Function `highlevel-lead` pausa (no guarda) los leads de quien no sea Pro.
  - **«Conocer beneficios»** (29/11/2026): enlace en la tarjeta Pro → paso `beneficios` (`pantallaBeneficios` en `aporte.js`): ejemplo animado (chat → resumen IA, top 5 propensos, lead de HighLevel que llega, tope) con réplicas pequeñas de «dónde lo ves» (Comunidad › Tabla, Mi día › Cerrar, Mi día › HighLevel). Clientes ficticios. Su botón elige Pro y va al medio de pago. Si cambian columnas o pasos reales, actualizar esas réplicas.
  - **Prueba Pro gratis 7 días** (29/11/2026, `sql/2026-11-29_85_prueba_pro.sql`): solo desde el botón «Probar 7 días gratis» de la tarjeta Pro. Única condición: Esencial APROBADO y vigente (fila en `aportes`, no aviso pendiente); si no, `iniciar_prueba_pro()` devuelve `necesita_esencial` y el panel lleva a pagar Esencial con el aviso arriba. **Una sola vez por cuenta** (decisión de Sanviv; PK de `pruebas_pro`). Mientras dura, `plan_vigente` = `pro` (topes, Mi día, CRM, resumen IA). `mi_plan` trae `prueba_usada`/`prueba_hasta`. Al vencer vuelve a Esencial solo.
  - **Envío bloqueado sin plan** (30/11/2026, reporte real de un agente que solo vio «SIN_APORTE…» 2 s): `toast()` (state.js) intercepta cualquier mensaje con `SIN_APORTE` y abre los planes; `exigirAporte`/`manejarErrorEnvio` abren directo en «planes» con aviso arriba; `#aporteOverlay` va con z-index 38 para quedar SOBRE el modal de envío (antes lo tapaban masivo/leads, que van después en el HTML). Sin plan, el encabezado muestra el botón fijo «Elegir plan» (`#planInd`).
  - Aprobar un aporte de otro plan (Esencial → Pro) empieza hoy; del mismo plan, encadena tras el vigente.

Planes (en pesos, mismo precio por tarjeta o transferencia; Sanviv asume la comisión de Mercado Pago): Esencial $39.000/mes, Pro $59.000/mes (bajó de $62.000 el 29/11/2026, sql 82). Fuente: `PLANES` en `public/js/aporte.js`.

## Dónde vive

- `sql/2026-11-29_79_aportes_bloqueo_envios.sql`: tabla `aportes` (solo el admin inserta; el dueño ve los suyos; se anula con `anulado_en`, no se borra), `aporte_vigente(owner)` (día en hora de Bogotá) y el trigger `exigir_aporte()` BEFORE INSERT en `mensajes_programados`, `seguimientos` y `campanas`.
- Con sesión (panel) el trigger lanza `SIN_APORTE` (P0001). Sin sesión (worker con service_role) **no** lanza error: guarda el mensaje como `cancelado` con `error = 'omitido: sin aporte vigente'`, para no hacer reintentar al worker ni disparar avisos de envío fallido.
- `public/js/aporte.js`: ventana «Ayúdanos a mantener el sistema», `exigirAporte()` al inicio de cada flujo de envío y `esSinAporte()` para el error de la base. Al entrar se muestra una vez al día por navegador, después del repaso y del aviso del equipo.
- Administración › Aportes (`admin.js`): registrar aporte (cuenta, plan, medio, 1/3/6 meses, desde) y anular.
- `PAGO` en `aporte.js`: llave Bre-B/Nequi (3122203384) y enlace de Mercado Pago (vacío = no se muestra).
- **Sin comprobante, con revisión del admin** (Sanviv, 29/11/2026; `sql/2026-11-29_80_aportes_revision_admin.sql`, reemplaza la espera creciente del 79):
  1. El agente elige plan, toca «Ya hice mi aporte» y confirma un `confirm()` (no se puede deshacer).
  2. `avisar_aporte(plan)` crea la fila en `aporte_avisos` con `estado = 'pendiente'`, encola el WhatsApp desde el canal del admin al +573122203384 y un push tipo `aporte` al admin. Un solo pendiente por cuenta (índice único parcial); otro intento responde `en_revision` y el panel muestra el botón gris «⏳ En espera de revisión».
  3. Administración › Aportes lista «Por revisar» con Aprobar (1/3/6 meses) y Rechazar → `revisar_aporte(aviso, aprobar, meses)` (solo admin). Aprobar inserta en `aportes` (medio transferencia; desde hoy o el día siguiente al vencimiento del vigente).
  4. Al agente le llega push `aporte` con el resultado y, con el panel abierto, la ventana del resultado al instante por **Realtime** (`aporte_avisos` y `aportes` están en la publicación `supabase_realtime`; RLS filtra). Si no la vio, sale al entrar (`visto_en`, marcado por `aporte_aviso_visto`). El caché de `aporteVigente()` se limpia con cualquier cambio en sus `aportes`, así se habilitan los envíos sin recargar.
  5. El admin ve un toast al llegar un aviso (Realtime) y, al entrar, cuántos hay por revisar.
- **Plan activo al avisar** (Sanviv, 29/11/2026; `sql/2026-11-29_83_plan_activo_al_avisar.sql`): un aviso `pendiente` cuenta en `plan_vigente` (y por eso en `aporte_vigente`, triggers, tope y resumen IA) mientras el admin revisa. Aprobar lo vuelve aporte (el mes cuenta desde el día del aviso); rechazar lo apaga. **Freno:** una cuenta con algún aviso `rechazado` ya no recibe el plan al avisar, espera la aprobación (`avisar_aporte` devuelve `avisado` en vez de `activo`). Antes de confirmar, la interfaz no menciona revisión.
- **Ventana por pasos** (PR #127): porqué → planes → medio (tarjeta en gris sin `PAGO.linkTarjeta`) → transferencia con QR por plan (`public/img/qr-aporte-{esencial,pro}.jpg`, el monto va dentro del QR: si cambia un precio hay que pedir QR nuevo) y «Ya hice mi aporte».
- El tipo `aporte` de notificación no se puede apagar (no está en `notif_apagadas`). Push solo llega a quien lo activó en ese dispositivo; por eso también la ventana en la app.

## Por qué en la base

La pantalla se salta con una pestaña vieja o una llamada directa a la API. El trigger cubre también `seguimientos` y `campanas` porque el panel inserta esas filas antes que los mensajes: sin eso quedarían seguimientos «activos» o campañas vacías.

## Relacionado

- [[../03-domain/messaging-rules]]
- [[administracion]]
- [[notifications]]
