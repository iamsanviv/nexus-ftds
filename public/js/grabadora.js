// Grabación de notas de voz, compartida por todos los editores de mensajes
// (burbujas.js y el masivo).
//
// El navegador graba lo que sabe: Chrome/Android webm/opus, Safari viejo
// mp4/aac. Cualquiera sirve: la conversión a nota de voz (ogg/opus mono, con
// los tiempos regenerados) la hace el worker. Ver brain KI-002.
//
// Micrófono que se corta (10/12/2026): notas completas quedaban de 0,4–0,7 s
// porque el micrófono dejaba de entregar audio, el MediaRecorder se detenía
// solo y el segundero seguía. Ahora eso se detecta y se avisa en vez de
// guardar el trozo, y al terminar se compara la duración REAL decodificada.
//
// NO grabar a través de un AudioContext (12/12/2026): se probó para poder
// reconectar el micrófono, y en el celular de Sanviv la nota quedaba en
// silencio absoluto (ceros) desde el segundo 2 hasta el final. Se graba el
// micrófono directo, como funcionó siempre en celular y computador.

const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

export const puedeGrabar = () => !!(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);

export const fmtSeg = s => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");

// El bridge y el worker deciden el tipo por la extensión de la URL; acá se usa
// el mismo criterio para saber si un adjunto es una nota de voz.
export const esAudioUrl = u => /\.(webm|m4a|ogg|oga|opus|mp3|aac|wav)(\?|$)/i.test(u || "");

async function pedirMicrofono() {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    throw new Error(e.name === "NotAllowedError"
      ? "Permiso de micrófono denegado: actívalo en el navegador"
      : "No pude acceder al micrófono: " + e.message);
  }
}

// Lo que de verdad trae el archivo: segundos y fracción de segundos en
// silencio absoluto (ceros: un micrófono vivo nunca da cero exacto, uno
// silenciado por el sistema sí). null si el navegador no lo puede decodificar
// (no se bloquea la grabación por eso).
async function medir(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const x = buf.getChannelData(0), sr = buf.sampleRate;
    let mudos = 0, total = 0;
    for (let i = 0; i + sr <= x.length; i += sr) {
      total++;
      let max = 0;
      for (let j = i; j < i + sr; j++) { const v = Math.abs(x[j]); if (v > max) max = v; }
      if (max < 1e-5) mudos++;
    }
    return { dur: buf.duration, mudo: total ? mudos / total : 0 };
  } catch { return null; }
  finally { ctx.close?.().catch(() => {}); }
}

// Empieza a grabar. `alTic(segundos, pausada)` se llama cada segundo y al
// pausar/reanudar. `alCorte(mensaje)` avisa que la grabación se cayó sola
// (micrófono perdido y sin poder recuperarlo): ya no hay nada que terminar.
// Devuelve los controles; `terminar()` y `descartar()` resuelven con
// `{ blob, ext, seg }` o `null` si no quedó nada que enviar. `terminar()`
// rechaza con un Error si lo grabado no cuadra con el tiempo transcurrido.
export async function iniciarGrabacion(alTic, alCorte) {
  if (!puedeGrabar()) throw new Error("Este navegador no soporta grabar audio");
  const mic = await pedirMicrofono();
  const mime = MIMES.find(m => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(mic, mime ? { mimeType: mime } : undefined);
  const trozos = [];
  let seg = 0, timer = null, descartada = false, pedida = false, cortada = null, fin;
  const hecho = new Promise(r => { fin = r; });
  const tic = () => alTic?.(seg, rec.state === "paused");
  const arrancar = () => { clearInterval(timer); timer = setInterval(() => { seg++; tic(); }, 1000); };
  const frenar = () => { clearInterval(timer); timer = null; };
  const soltarMic = () => mic.getTracks().forEach(t => { t.onended = t.onmute = t.onunmute = null; t.stop(); });

  const cortar = motivo => {
    if (cortada || pedida) return;
    cortada = motivo;
    frenar();
    if (rec.state !== "inactive") rec.stop();
    alCorte?.(motivo);
  };
  mic.getAudioTracks().forEach(t => {
    t.onended = () => cortar("El micrófono se desconectó mientras grababas. Revisa el micrófono (o los audífonos) y vuelve a grabar.");
  });

  // El celular le quita el micrófono a la página sin cerrarlo (track «muted»):
  // al apagar la pantalla, cambiar de app, entrar una llamada u otra app que
  // usa el micrófono. El MediaRecorder deja de recibir audio y el segundero
  // seguía corriendo: Sanviv grababa 40 s y solo quedaban ~2 (12/12/2026).
  // Se corta en vivo para no hacerle perder la grabación entera. La espera
  // tolera los cortes de milisegundos (p. ej. audífonos que cambian de modo).
  let salio = false, mudoT = null;
  const aviso = () => salio
    ? "La grabación se cortó porque saliste de la página (pantalla apagada u otra app). Graba sin salir de esta pantalla."
    : "El celular dejó de pasarle el micrófono a la página (otra app, una llamada o los audífonos). Cierra apps que usen el micrófono y vuelve a grabar.";
  const alOcultar = () => { if (document.hidden && rec.state === "recording") salio = true; };
  document.addEventListener("visibilitychange", alOcultar);
  mic.getAudioTracks().forEach(t => {
    // En pausa no se graba nada: puede salir a copiar el guion y volver.
    t.onmute = () => { clearTimeout(mudoT); if (rec.state === "recording") mudoT = setTimeout(() => cortar(aviso()), 1500); };
    t.onunmute = () => { clearTimeout(mudoT); mudoT = null; };
  });

  rec.ondataavailable = e => { if (e.data.size) trozos.push(e.data); };
  rec.onerror = () => cortar("La grabación falló en el navegador. Vuelve a intentarlo.");
  rec.onstop = () => {
    clearTimeout(mudoT);
    document.removeEventListener("visibilitychange", alOcultar);
    soltarMic();
    frenar();
    // Se detuvo sin que nadie lo pidiera (pasa cuando el micrófono se corta): lo que haya es un trozo, no la nota.
    if (!pedida && !cortada) cortar("La grabación se detuvo sola. Revisa el micrófono y vuelve a grabar.");
    if (descartada || cortada || !trozos.length) return fin(null);
    const tipo = rec.mimeType || mime || "audio/webm";
    fin({
      blob: new Blob(trozos, { type: tipo.split(";")[0] }),
      // La extensión importa: el worker detecta el audio por ella.
      ext: tipo.includes("mp4") ? "m4a" : tipo.includes("ogg") ? "ogg" : "webm",
      seg,
    });
  };
  rec.start();
  arrancar();
  tic();

  return {
    // false = no pudo reanudar porque el micrófono sigue tomado.
    alternarPausa() {
      if (cortada) return;
      if (rec.state === "recording") { rec.pause(); frenar(); }
      else if (rec.state === "paused") {
        // Volvió de copiar el guion con el micrófono todavía tomado por el
        // sistema: no reanudar a ciegas (grabaría silencio) ni perder lo ya
        // grabado. Sigue en pausa y quien llama avisa.
        if (mic.getAudioTracks().some(t => t.muted)) return false;
        rec.resume(); arrancar();
      }
      tic();
    },
    async terminar() {
      pedida = true;
      if (rec.state !== "inactive") rec.stop();
      const r = await hecho;
      if (!r) return r;
      // El segundero cuenta en el navegador, no en el micrófono: se compara con
      // lo que de verdad quedó. Holgura para el arranque y el último segundo.
      const m = await medir(r.blob);
      if (m && r.seg >= 3 && m.dur < r.seg * 0.6)
        throw new Error(`Grabaste ${fmtSeg(r.seg)} pero el micrófono solo entregó ${m.dur.toFixed(1)} s. ` + (salio
          ? "Saliste de la página mientras grababas (pantalla apagada u otra app): graba sin salir de esta pantalla."
          : "Revisa el micrófono (o los audífonos) y vuelve a grabar."));
      if (m && r.seg >= 3 && m.mudo >= 0.5)
        throw new Error("La grabación quedó en silencio: el micrófono dejó de captar. Revisa el micrófono (o los audífonos) y vuelve a grabar.");
      return r;
    },
    descartar() { pedida = true; descartada = true; if (rec.state !== "inactive") rec.stop(); return hecho; },
  };
}
