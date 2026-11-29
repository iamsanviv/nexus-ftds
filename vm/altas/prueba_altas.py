"""Pruebas de altas.py: nombres, puertos, cupo y que nunca se pise nada."""
import os, sys, tempfile, importlib.util
from pathlib import Path

RAIZ = Path(tempfile.mkdtemp()) / "nexus-bridges"
RAIZ.mkdir(parents=True)
def bridge(nombre, puerto, owner):
    d = RAIZ / nombre; d.mkdir()
    (d / "env").write_text(f"WA_PORT={puerto}\nWA_OWNER={owner}\n")
bridge("maria_jose", 8081, "11111111-1111-1111-1111-111111111111")
bridge("daniel_laverde", 8083, "22222222-2222-2222-2222-222222222222")
bridge(".baja-ana_perez-20261129", 8084, "33333333-3333-3333-3333-333333333333")

os.environ.update(SUPABASE_URL="https://ejemplo.supabase.co", SUPABASE_SERVICE_KEY="x", NEXUS_BRIDGES=str(RAIZ))
spec = importlib.util.spec_from_file_location("altas", Path(__file__).parent / "altas.py")
altas = importlib.util.module_from_spec(spec); spec.loader.exec_module(altas)

fallos = 0
def chk(n, ok, extra=""):
    global fallos
    print(("✓ " if ok else "✗ ") + n, "" if ok else extra)
    fallos += 0 if ok else 1

chk("slug sin tildes, dos palabras", altas.slug_de("María José Lamilla Rodríguez") == "maria_jose", altas.slug_de("María José Lamilla Rodríguez"))
chk("slug con eñe", altas.slug_de("Iñaki Muñoz") == "inaki_munoz", altas.slug_de("Iñaki Muñoz"))
chk("slug con símbolos hostiles", altas.RE_SLUG.match(altas.slug_de("$(rm -rf ~); `id`")) is not None, altas.slug_de("$(rm -rf ~); `id`"))
chk("slug vacío da 'agente'", altas.slug_de("  🙂 ") == "agente")
chk("slug largo cabe en el regex", altas.RE_SLUG.match(altas.slug_libre(altas.slug_de("A" * 80 + " " + "B" * 80))) is not None)
chk("slug ocupado recibe sufijo", altas.slug_libre("maria_jose") == "maria_jose_2")
chk("slug de una baja archivada NO choca con el nombre vivo", altas.slug_libre("ana_perez") == "ana_perez")
chk("puerto: salta los de la tabla y los locales (también archivados)",
    altas.puerto_libre([8082, 8085]) == 8086, altas.puerto_libre([8082, 8085]))
chk("puerto: la tabla de OTRA VM también cuenta (unicidad global)", altas.puerto_libre([8082]) == 8085)
chk("ya tiene bridge vivo", altas.tiene_bridge("11111111-1111-1111-1111-111111111111"))
chk("una baja archivada no cuenta como bridge", not altas.tiene_bridge("33333333-3333-3333-3333-333333333333"))
chk("bridges vivos excluye archivados", len(altas.bridges_vivos()) == 2)

# Sin cupo: no provisiona y avisa (se intercepta la red).
llamadas = []
altas.rest = lambda m, r, c=None, prefer=None: llamadas.append((m, r, c)) or []
altas.MAX_BRIDGES = 2
r = altas.alta({"owner_id": "44444444-4444-4444-4444-444444444444", "nombre": "Nueva Persona"}, False)
chk("sin cupo: no provisiona y avisa al admin", r == "sin_cupo" and llamadas and llamadas[0][1] == "rpc/alta_canal_sin_cupo", (r, llamadas))
altas.MAX_BRIDGES = 20
chk("owner con forma rara se salta", altas.alta({"owner_id": "'; drop table x; --", "nombre": "x"}, False) == "saltada")
chk("owner que ya tiene bridge se salta", altas.alta({"owner_id": "11111111-1111-1111-1111-111111111111", "nombre": "x"}, False) == "saltada")

# Simulacro con memoria suficiente: elige nombre y puerto sin tocar nada.
altas.mem_disponible_mb = lambda: 400
altas.rest = lambda m, r, c=None, prefer=None: [{"puerto": 8082}] if r.startswith("canales_wa?puerto") else []
chk("simulacro no toca nada", altas.alta({"owner_id": "55555555-5555-5555-5555-555555555555", "nombre": "Laura Gómez"}, True) == "simulacro")
chk("simulacro no creó carpeta", not (RAIZ / "laura_gomez").exists())

print("\nFALLOS:", fallos); sys.exit(1 if fallos else 0)
