#!/usr/bin/env python3
# Nota de voz con el nombre del cliente (SQL 91, 17/12/2026).
#
# Módulo que el worker de VM1 importa para armar, por destinatario, la nota de
# voz «Hola Jorge» + nota general. El worker vive fuera del repo; aquí queda la
# pieza que se copia junto a worker.py (/home/ubuntu/nexus-worker/).
#
# Contrato (mensajes_programados.audio_nombre, jsonb):
#   url, ini, fin, gan        → trozo del nombre (o saludo genérico)
#   g_ini, g_fin, g_gan       → recorte de la nota general (media_url)
#   pausa                     → segundos de silencio entre las dos partes
# Los cortes los midió el navegador sobre las MUESTRAS decodificadas. Por eso
# los tiempos se regeneran desde el conteo de muestras (asetpts=N/SR/TB) antes
# de recortar: el webm del navegador trae marcas de tiempo poco fiables, y así
# el recorte cae exactamente donde lo oyó el agente en la vista previa.
#
# Si algo falla se lanza ErrorUnion: el worker marca el mensaje en error y NO
# envía (decisión de Sanviv: nunca sale algo distinto de lo confirmado, ni la
# nota sin saludo).
#
# Uso de prueba: python3 unir_nombre.py nombre.webm general.webm salida.ogg '{"ini":..}'
import json, math, subprocess, sys


class ErrorUnion(Exception):
    pass


def _num(d, k, lo, hi, defecto=None):
    v = d.get(k, defecto)
    try:
        v = float(v)
    except (TypeError, ValueError):
        raise ErrorUnion(f"audio_nombre.{k} inválido: {d.get(k)!r}")
    if not math.isfinite(v) or v < lo or v > hi:
        raise ErrorUnion(f"audio_nombre.{k} fuera de rango: {v}")
    return v


def filtro(d):
    ini, fin = _num(d, "ini", 0, 600), _num(d, "fin", 0, 600)
    g_ini, g_fin = _num(d, "g_ini", 0, 3600), _num(d, "g_fin", 0, 3600)
    gan, g_gan = _num(d, "gan", -20, 20, 0), _num(d, "g_gan", -20, 20, 0)
    pausa = _num(d, "pausa", 0, 2, 0.07)
    if fin <= ini or g_fin <= g_ini:
        raise ErrorUnion("audio_nombre: recorte vacío")
    comun = "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=mono"
    return (
        f"[0:a]{comun},asetpts=N/SR/TB,atrim=start={ini:.3f}:end={fin:.3f},asetpts=PTS-STARTPTS,"
        f"volume={gan:.2f}dB,apad=pad_dur={pausa:.3f}[n];"
        f"[1:a]{comun},asetpts=N/SR/TB,atrim=start={g_ini:.3f}:end={g_fin:.3f},asetpts=PTS-STARTPTS,"
        f"volume={g_gan:.2f}dB[g];"
        f"[n][g]concat=n=2:v=0:a=1,alimiter=limit=0.95[o]"
    )


def unir(ruta_nombre, ruta_general, salida, datos, timeout=120):
    """Escribe en `salida` un .ogg Opus mono listo para nota de voz."""
    cmd = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-i", ruta_nombre, "-i", ruta_general,
        "-filter_complex", filtro(datos), "-map", "[o]",
        "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-ac", "1", "-ar", "48000",
        salida,
    ]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ErrorUnion("ffmpeg tardó demasiado uniendo el nombre")
    if r.returncode != 0:
        raise ErrorUnion("ffmpeg no pudo unir el nombre: " + (r.stderr or "").strip()[-300:])
    return salida


if __name__ == "__main__":
    n, g, out, d = sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4])
    print(unir(n, g, out, d))
