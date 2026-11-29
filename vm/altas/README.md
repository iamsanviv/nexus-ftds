# `altas.py` — alta automática del WhatsApp al activar un plan

Código **del lado de la VM** (solo VM1), versionado aquí; despliegue manual.

## Qué hace
Cada 2 min (timer) pide a la base `altas_canal_pendientes()` (sql 86): agentes con
plan Esencial o Pro (incluye prueba Pro y aviso pendiente, decisión de Sanviv
29/11/2026: «al confirmar») y sin canal. Toma UNA por pasada y corre
`~/nexus-bridges/provisionar.sh <slug> <puerto> <owner>`:

- slug = dos primeras palabras del nombre, sin tildes, con sufijo si ya existe;
- puerto = el primero libre en la TABLA (unicidad global) y en los `env` locales
  (también archivados) del rango 8081–8199;
- verifica que la base quedó con ese puerto (provisionar.sh no revisa su curl) y
  fija `host='localhost'`; si no, apaga y archiva el bridge (`.alta-fallida-…`).
- Cupo: si hay ≥ `ALTAS_MAX_BRIDGES` (20) bridges vivos o < `ALTAS_MIN_MEM_MB`
  (200) MB disponibles, NO crea nada y avisa al admin (`alta_canal_sin_cupo`,
  una vez por día y persona).

Quien fue dado de baja por el admin (`baja_en`) no entra: se reactiva a mano.
Un plan que vence NO apaga el bridge (los envíos ya los bloquea la base).

Pruebas: `python3 prueba_altas.py` (nombres hostiles, puertos, cupo, simulacro).

## Despliegue en VM1
1. `mkdir -p ~/nexus-altas` y copiar `altas.py` (verificar `sha256sum`).
2. Credenciales: usa `/home/ubuntu/nexus-worker/.env` (no hace falta otro `.env`).
3. `python3 ~/nexus-altas/altas.py --simulacro`.
4. Copiar `nexus-altas.service` y `.timer` a `/etc/systemd/system/`,
   `sudo systemctl daemon-reload && sudo systemctl enable --now nexus-altas.timer`.
