# Aporte para mantener el sistema

Pedido por Sanviv el 29/11/2026. Se plantea como un **aporte simbólico** para cubrir servidores, WhatsApp e IA y no apagar el sistema, no como una venta. La interfaz evita «comprar» y «suscripción».

## Regla

- Entrar y consultar el panel: gratis para todas las cuentas aprobadas.
- Programar envíos (seguimientos de actividades, masivo, seguimiento a leads, «Escribirle» del repaso) exige un aporte vigente.
- El admin queda exento.
- Por ahora cualquiera de los dos planes desbloquea todo. Las diferencias de plan (tope de masivo en Esencial, IA solo en Pro) todavía no se aplican.

Planes (en pesos, mismo precio por tarjeta o transferencia; Sanviv asume la comisión de Mercado Pago): Esencial $39.000/mes, Pro $62.000/mes. Fuente: `PLANES` en `public/js/aporte.js`.

## Dónde vive

- `sql/2026-11-29_79_aportes_bloqueo_envios.sql`: tabla `aportes` (solo el admin inserta; el dueño ve los suyos; se anula con `anulado_en`, no se borra), `aporte_vigente(owner)` (día en hora de Bogotá) y el trigger `exigir_aporte()` BEFORE INSERT en `mensajes_programados`, `seguimientos` y `campanas`.
- Con sesión (panel) el trigger lanza `SIN_APORTE` (P0001). Sin sesión (worker con service_role) **no** lanza error: guarda el mensaje como `cancelado` con `error = 'omitido: sin aporte vigente'`, para no hacer reintentar al worker ni disparar avisos de envío fallido.
- `public/js/aporte.js`: ventana «Ayúdanos a mantener el sistema», `exigirAporte()` al inicio de cada flujo de envío y `esSinAporte()` para el error de la base. Al entrar se muestra una vez al día por navegador, después del repaso y del aviso del equipo.
- Administración › Aportes (`admin.js`): registrar aporte (cuenta, plan, medio, 1/3/6 meses, desde) y anular.
- `PAGO` en `aporte.js`: llave Bre-B/Nequi (3122203384) y enlace de Mercado Pago (vacío = no se muestra).
- **Sin comprobante** (decisión de Sanviv): el agente toca «Ya hice mi aporte» → RPC `avisar_aporte(plan)` guarda la fila en `aporte_avisos` y encola un WhatsApp desde el canal del admin al +573122203384. Espera creciente entre avisos de una cuenta (1 min, 5 min, 30 min, 2 h, contando las últimas 24 h); la RPC responde `espera:<segundos>`. Administración › Aportes muestra «Avisó» cuando el aviso es posterior al último aporte registrado. Sanviv revisa su Nequi y registra el aporte a mano.

## Por qué en la base

La pantalla se salta con una pestaña vieja o una llamada directa a la API. El trigger cubre también `seguimientos` y `campanas` porque el panel inserta esas filas antes que los mensajes: sin eso quedarían seguimientos «activos» o campañas vacías.

## Relacionado

- [[../03-domain/messaging-rules]]
- [[administracion]]
- [[notifications]]
