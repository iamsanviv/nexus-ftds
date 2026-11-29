#!/usr/bin/env python3
"""Ejecutor de altas de canal: crea solo el WhatsApp (bridge) de quien activa un plan.

Pedido de Sanviv (29/11/2026): que nadie tenga que entrar a la VM a abrir un
puerto cada vez que alguien paga. Al confirmar «Ya hice mi aporte» el plan queda
activo (sql 83) y la base lo lista en `altas_canal_pendientes()` (sql 86). Este
script, con un timer cada 2 minutos, toma UNA alta por pasada y corre el mismo
`provisionar.sh` de siempre. El bridge escribe el QR en `canales_wa` y el agente
lo escanea desde el panel.

Solo en VM1: ahí están `provisionar.sh`, el worker y el `.env` que el script
reutiliza. VM2 no tiene nada de eso; cuando VM1 se llena, se avisa al admin
(`alta_canal_sin_cupo`) en vez de crear el bridge en una máquina sin memoria.

Mismo patrón y mismas fronteras que `vm/bajas/bajas.py`: solo biblioteca
estándar, UUID validado, slug validado y `subprocess` con shell=False.
"""

import json
import os
import re
import subprocess
import sys
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BRIDGES = Path(os.environ.get("NEXUS_BRIDGES", "/home/ubuntu/nexus-bridges"))
PROVISIONAR = BRIDGES / "provisionar.sh"
SERVICIO = "nexus-bridge@{slug}"
# Medido 29/11/2026: VM1 con 16 bridges tenía 452 MB disponibles (+2 GB swap);
# cada bridge usa ~30 MB y al vincular descarga historial. Se deja margen.
MAX_BRIDGES = int(os.environ.get("ALTAS_MAX_BRIDGES", "20"))
MIN_MEM_MB = int(os.environ.get("ALTAS_MIN_MEM_MB", "200"))
PUERTOS = range(8081, 8200)

RE_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
RE_SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")


def log(msg):
    print(f"[altas] {msg}", flush=True)


def credenciales():
    """Igual que bajas.py: del entorno o del `.env` del worker. Nunca se imprime la clave."""
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_KEY") or os.environ.get("SUPABASE_KEY")
    if url and key:
        return url.rstrip("/"), key
    for ruta in (Path("/home/ubuntu/nexus-worker/.env"), Path(__file__).resolve().parent / ".env"):
        if not ruta.exists():
            continue
        for linea in ruta.read_text(encoding="utf-8", errors="replace").splitlines():
            linea = linea.strip()
            if not linea or linea.startswith("#") or "=" not in linea:
                continue
            k, _, v = linea.partition("=")
            k, v = k.strip(), v.strip().strip("'\"")
            if k == "SUPABASE_URL" and not url:
                url = v
            elif k in ("SUPABASE_SERVICE_KEY", "SUPABASE_KEY") and not key:
                key = v
        if url and key:
            return url.rstrip("/"), key
    log("ERROR: faltan SUPABASE_URL y/o SUPABASE_SERVICE_KEY")
    sys.exit(1)


URL, KEY = credenciales()


def rest(metodo, ruta, cuerpo=None, prefer=None):
    cab = {"apikey": KEY, "Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}
    if prefer:
        cab["Prefer"] = prefer
    datos = json.dumps(cuerpo).encode() if cuerpo is not None else None
    req = urllib.request.Request(f"{URL}/rest/v1/{ruta}", data=datos, headers=cab, method=metodo)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        log(f"ERROR HTTP {e.code} en {metodo} {ruta}: {e.read().decode()[:300]}")
        raise


# ------------------------------------------------------------------ este disco

def bridges_vivos():
    """Carpetas de bridge activas (con env). Las archivadas empiezan por punto."""
    if not BRIDGES.is_dir():
        return []
    return [e.parent for e in sorted(BRIDGES.glob("*/env")) if not e.parent.name.startswith(".")]


def leer_env(d):
    out = {}
    try:
        for linea in (d / "env").read_text(encoding="utf-8", errors="replace").splitlines():
            if "=" in linea:
                k, _, v = linea.partition("=")
                out[k.strip()] = v.strip().strip("'\"")
    except OSError:
        pass
    return out


def tiene_bridge(owner):
    return any(leer_env(d).get("WA_OWNER") == owner for d in bridges_vivos())


def puertos_locales():
    """Puertos en los env de ESTA máquina, archivados incluidos: `provisionar.sh`
    solo mira los vivos, pero un archivado se puede restaurar y no debe chocar."""
    usados = set()
    for env in BRIDGES.glob("*/env") if BRIDGES.is_dir() else []:
        p = leer_env(env.parent).get("WA_PORT", "")
        if p.isdigit():
            usados.add(int(p))
    for env in BRIDGES.glob(".*/env") if BRIDGES.is_dir() else []:
        p = leer_env(env.parent).get("WA_PORT", "")
        if p.isdigit():
            usados.add(int(p))
    return usados


def mem_disponible_mb():
    try:
        for linea in Path("/proc/meminfo").read_text().splitlines():
            if linea.startswith("MemAvailable:"):
                return int(linea.split()[1]) // 1024
    except OSError:
        pass
    return 0


# ---------------------------------------------------------------- nombre/puerto

def slug_de(nombre):
    """«María José Lamilla» -> «maria_jose». Dos primeras palabras, sin tildes."""
    t = unicodedata.normalize("NFKD", nombre or "").encode("ascii", "ignore").decode().lower()
    palabras = re.findall(r"[a-z0-9]+", t)[:2]
    base = "_".join(palabras)[:24] or "agente"
    if not base[0].isalnum():
        base = "a" + base
    return base


def slug_libre(base):
    """No pisa una carpeta existente, viva o archivada con su mismo nombre."""
    existentes = {p.name for p in BRIDGES.iterdir()} if BRIDGES.is_dir() else set()
    if base not in existentes:
        return base
    for i in range(2, 100):
        s = f"{base}_{i}"
        if s not in existentes:
            return s
    return None


def puerto_libre(en_tabla):
    """Libre en la TABLA (la unicidad de `canales_wa.puerto` es global entre VMs)
    y en los env de esta máquina (hay bridges cuyo puerto no está en la tabla)."""
    usados = set(en_tabla) | puertos_locales()
    return next((p for p in PUERTOS if p not in usados), None)


def correr(cmd, timeout=180):
    r = subprocess.run(cmd, shell=False, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        log(f"  aviso: {' '.join(cmd)} -> {r.returncode} {(r.stdout + r.stderr).strip()[:300]}")
    return r.returncode == 0


# ------------------------------------------------------------------------ alta

def deshacer(slug):
    """Si la base no quedó con el puerto, el bridge no debe quedar corriendo
    huérfano: se apaga y se archiva con punto (libera el puerto)."""
    correr(["sudo", "systemctl", "disable", "--now", SERVICIO.format(slug=slug)])
    d = BRIDGES / slug
    if d.exists():
        sello = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        d.rename(BRIDGES / f".alta-fallida-{slug}-{sello}")


def alta(fila, seco):
    owner = str(fila.get("owner_id") or "")
    if not RE_UUID.match(owner):
        log(f"owner_id con forma inesperada, se salta: {owner!r}")
        return "saltada"
    if tiene_bridge(owner):
        # provisionar.sh lo rechazaría igual. Pasa si la fila de la base se
        # perdió pero el bridge existe: lo arregla una persona, no este script.
        log(f"{owner}: ya tiene carpeta de bridge en esta VM; se deja para revisión manual")
        return "saltada"

    vivos = len(bridges_vivos())
    mem = mem_disponible_mb()
    if vivos >= MAX_BRIDGES or mem < MIN_MEM_MB:
        log(f"{owner}: sin cupo ({vivos} bridges, {mem} MB libres); se avisa al admin")
        if not seco:
            rest("POST", "rpc/alta_canal_sin_cupo", {"p_owner": owner})
        return "sin_cupo"

    slug = slug_libre(slug_de(fila.get("nombre")))
    if not slug or not RE_SLUG.match(slug):
        log(f"{owner}: no se pudo armar un nombre de carpeta válido ({slug!r})")
        return "saltada"

    en_tabla = [f["puerto"] for f in (rest("GET", "canales_wa?puerto=not.is.null&select=puerto") or [])]
    puerto = puerto_libre(en_tabla)
    if puerto is None:
        log("sin puertos libres en el rango")
        return "saltada"

    log(f"{owner}: alta como {slug} en el puerto {puerto} ({vivos} bridges, {mem} MB libres)")
    if seco:
        log("  (simulacro) no se toca nada")
        return "simulacro"

    if not correr([str(PROVISIONAR), slug, str(puerto), owner]):
        deshacer(slug)
        return "error"

    # provisionar.sh hace el upsert con curl -s y NO revisa la respuesta: si el
    # puerto chocara con la unicidad global, el bridge quedaría corriendo sin
    # fila. Se verifica, y el host se fija a esta VM (una fila vieja podría
    # decir otro host y el worker enviaría por la máquina equivocada).
    fila_db = rest("GET", f"canales_wa?owner_id=eq.{owner}&select=puerto,host") or []
    if not fila_db or fila_db[0].get("puerto") != puerto:
        log(f"  ERROR: la base no quedó con el puerto {puerto}; se deshace el alta")
        deshacer(slug)
        return "error"
    rest("PATCH", f"canales_wa?owner_id=eq.{owner}", {"host": "localhost"})
    log("  listo: el agente ya puede escanear su QR desde el panel")
    return "hecha"


def main():
    seco = "--simulacro" in sys.argv or "--dry-run" in sys.argv
    filas = rest("POST", "rpc/altas_canal_pendientes", {}) or []
    if not filas:
        log("sin altas pendientes")
        return
    log(f"{len(filas)} alta(s) pendiente(s)" + (" — SIMULACRO" if seco else ""))
    # Una por pasada: con el timer cada 2 minutos basta, y si algo sale mal no
    # se repite en cadena sobre varios agentes a la vez.
    for f in filas:
        r = alta(f, seco)
        if r != "saltada":
            break


if __name__ == "__main__":
    main()
