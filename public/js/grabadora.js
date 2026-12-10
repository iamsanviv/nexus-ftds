// Grabación de notas de voz, compartida por todos los editores de mensajes
// (burbujas.js y el masivo).
//
// El navegador graba lo que sabe: Chrome/Android webm/opus, Safari viejo
// mp4/aac. Cualquiera sirve: la conversión a nota de voz (ogg/opus mono, con
// los tiempos regenerados) la hace el worker. Ver brain KI-002.
//
// Micrófono que se corta (10/12/2026): Sanviv grabó varias notas completas y
// quedaron de 0,4–0,7 s. El micrófono dejaba de entregar audio al empezar
// (típico de audífonos Bluetooth que cambian de perfil al abrir el micrófono,
// o de otro programa que toma el dispositivo); el MediaRecorder se detenía
// solo y el segundero seguía contando, así que se guardaba el trocito.
// Por eso se graba a través de un AudioContext: el MediaRecorder graba una
// salida propia que no se corta, y si el micrófono muere se pide otro y se
// conecta a la misma salida, sin partir el archivo. Y al terminar se mide la
// duración REAL decodificada: si no cuadra con el segundero, no se guarda.

const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
const MAX_RECONEXIONES = 3;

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

// Segundos de audio que de verdad trae el archivo. null si el navegador no
// lo puede decodificar (no se bloquea la grabación por eso).
async function duracionReal(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    return buf.duration;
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
  let mic = await pedirMicrofono();

  // Salida estable: el AudioContext. Si no se puede (navegador viejo o el
  // contexto no arranca), se graba el micrófono directo como antes.
  const Ctx = window.AudioContext || window.webkitAudioContext;
  let ctx = null, salida = null, fuente = null;
  if (Ctx) {
    try {
      ctx = new Ctx();
      salida = ctx.createMediaStreamDestination();
      salida.channelCount = 1;
      fuente = ctx.createMediaStreamSource(mic);
      fuente.connect(salida);
      if (ctx.state !== "running") await ctx.resume();
      if (ctx.state !== "running") throw new Error("AudioContext suspendido");
    } catch {
      ctx?.close?.().catch(() => {});
      ctx = salida = fuente = null;
    }
  }

  const mime = MIMES.find(m => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(salida ? salida.stream : mic, mime ? { mimeType: mime } : undefined);
  const trozos = [];
  let seg = 0, timer = null, descartada = false, pedida = false, cortada = null, fin, reconexiones = 0;
  const hecho = new Promise(r => { fin = r; });
  const tic = () => alTic?.(seg, rec.state === "paused");
  const arrancar = () => { clearInterval(timer); timer = setInterval(() => { seg++; tic(); }, 1000); };
  const frenar = () => { clearInterval(timer); timer = null; };
  const soltarMic = () => mic?.getTracks().forEach(t => { t.onended = null; t.stop(); });

  const cortar = motivo => {
    if (cortada || pedida) return;
    cortada = motivo;
    frenar();
    if (rec.state !== "inactive") rec.stop();
    alCorte?.(motivo);
  };

  // Si el micrófono muere a mitad de grabación, se pide otro y se engancha a
  // la misma salida. Sin salida estable no hay cómo seguir: se corta y se avisa.
  const vigilar = () => mic.getAudioTracks().forEach(t => {
    t.onended = async () => {
      if (pedida || cortada) return;
      if (!salida || reconexiones >= MAX_RECONEXIONES)
        return cortar("El micrófono se desconectó mientras grababas. Revisa el micrófono (o los audífonos) y vuelve a grabar.");
      reconexiones++;
      try {
        const nuevo = await pedirMicrofono();
        if (pedida || cortada) { nuevo.getTracks().forEach(x => x.stop()); return; }
        fuente?.disconnect();
        soltarMic();
        mic = nuevo;
        fuente = ctx.createMediaStreamSource(mic);
        fuente.connect(salida);
        vigilar();
      } catch {
        cortar("El micrófono se desconectó y no pude volver a abrirlo. Revisa el micrófono y vuelve a grabar.");
      }
    };
  });
  vigilar();

  rec.ondataavailable = e => { if (e.data.size) trozos.push(e.data); };
  rec.onerror = () => cortar("La grabación falló en el navegador. Vuelve a intentarlo.");
  rec.onstop = () => {
    soltarMic();
    fuente?.disconnect();
    ctx?.close?.().catch(() => {});
    frenar();
    // Se detuvo sin que nadie lo pidiera (pasa al grabar el micrófono directo
    // cuando se corta): lo que haya es un trozo, no la nota.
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
    alternarPausa() {
      if (cortada) return;
      if (rec.state === "recording") { rec.pause(); frenar(); }
      else if (rec.state === "paused") { rec.resume(); arrancar(); }
      tic();
    },
    async terminar() {
      pedida = true;
      if (rec.state !== "inactive") rec.stop();
      const r = await hecho;
      if (!r) return r;
      // El segundero cuenta en el navegador, no en el micrófono: se compara con
      // lo que de verdad quedó. Holgura para el arranque y el último segundo.
      const real = await duracionReal(r.blob);
      if (real != null && r.seg >= 3 && real < r.seg * 0.6)
        throw new Error(`Grabaste ${fmtSeg(r.seg)} pero el micrófono solo entregó ${real.toFixed(1)} s. Revisa el micrófono (o los audífonos) y vuelve a grabar.`);
      return r;
    },
    descartar() { pedida = true; descartada = true; if (rec.state !== "inactive") rec.stop(); return hecho; },
  };
}
