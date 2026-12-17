// Notas de voz con el nombre del cliente (Masivo, 17/12/2026).
//
// El agente graba cada nombre una vez («Hola Jorge») y queda en su
// biblioteca (`audios_nombre`, RLS por dueño). Al enviar, cada mensaje lleva en
// `audio_nombre` qué trozo unir y con qué recorte; el worker de VM1 hace la
// unión con ffmpeg. Quien no tiene nombre grabado recibe el saludo genérico
// (clave '*').
//
// El recorte y la ganancia se miden AQUÍ y viajan como números: así la vista
// previa y lo que arma el worker usan exactamente los mismos cortes, en vez
// de que cada uno detecte el silencio con su propio criterio.
//
// Solo se DECODIFICA con AudioContext (para medir y para la vista previa).
// Grabar vía AudioContext dejaba notas en silencio en el celular (PR #141):
// la grabación sigue siendo la de grabadora.js.
import { SB } from "./supabase.js";

export const CLAVE_SALUDO = "*";
export const PAUSA_SEG = 0.15;   // respiro entre «Hola Jorge» y el resto

// «Andrés» y «andres» se pronuncian igual: misma grabación.
export const claveDe = t => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-zñ ]/g, " ").replace(/\s+/g, " ").trim();

const capital = w => w.charAt(0).toLocaleUpperCase("es") + w.slice(1).toLocaleLowerCase("es");

// Cómo se saluda a esa persona: lo que el agente eligió, o el primer nombre de
// la ficha («JUAN ESTEBAN PÉREZ» → «Juan»). "" si la ficha no trae un nombre
// usable (emojis, números): esa persona va con el saludo genérico.
export function saludoDe(c) {
  if (c.saludo && c.saludo.trim()) return c.saludo.trim();
  const w = (c.nombre || "").trim().split(/\s+/)[0] || "";
  return claveDe(w) ? capital(w.replace(/[^\p{L}'-]/gu, "")) : "";
}

let biblioteca = null;   // Map clave → fila
export async function cargarBiblioteca(forzar = false) {
  if (biblioteca && !forzar) return biblioteca;
  const { data, error } = await SB.from("audios_nombre").select("*");
  if (error) throw error;
  biblioteca = new Map((data || []).map(r => [r.clave, r]));
  return biblioteca;
}
export const deBiblioteca = clave => biblioteca?.get(clave) || null;

// Trozo que le toca a una persona: su nombre si está grabado; si no, el saludo
// genérico; null si tampoco hay saludo (el envío no debe salir así).
export function trozoPara(c) {
  const k = claveDe(saludoDe(c));
  return (k && deBiblioteca(k)) || deBiblioteca(CLAVE_SALUDO);
}

/* ---------- medir ---------- */
const nuevoCtx = () => new (window.AudioContext || window.webkitAudioContext)();

async function decodificar(blob) {
  const ctx = nuevoCtx();
  try { return await ctx.decodeAudioData(await blob.arrayBuffer()); }
  finally { ctx.close?.(); }
}

// Dónde empieza y termina la voz, y cuánto subir/bajar para que el nombre y la
// nota suenen al mismo volumen. Ventanas de 10 ms; umbral relativo al pico
// (30 dB por debajo) con piso de -50 dBFS para no tomar el ruido de fondo como
// voz. null si no hay voz suficiente (micrófono mudo o nada dicho).
export async function medir(blob, { minVoz = 0.25 } = {}) {
  const buf = await decodificar(blob);
  const sr = buf.sampleRate, n = buf.length, paso = Math.max(1, Math.round(sr * 0.01));
  const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  const db = [];
  for (let i = 0; i < n; i += paso) {
    let s = 0, k = 0;
    for (let j = i; j < Math.min(n, i + paso); j++) {
      let v = 0; for (const c of chs) v += c[j]; v /= chs.length;
      s += v * v; k++;
    }
    db.push(10 * Math.log10(s / k + 1e-12));
  }
  const pico = Math.max(...db);
  const umbral = Math.max(-50, pico - 30);
  const primero = db.findIndex(x => x > umbral);
  let ultimo = -1; for (let i = db.length - 1; i >= 0; i--) if (db[i] > umbral) { ultimo = i; break; }
  const voz = db.filter(x => x > umbral);
  if (primero < 0 || voz.length * 0.01 < minVoz) return null;
  const dur = n / sr;
  // Un margen corto evita comerse la primera consonante o el final de la sílaba.
  const ini = Math.max(0, primero * 0.01 - 0.04);
  const fin = Math.min(dur, (ultimo + 1) * 0.01 + 0.06);
  const nivel = 10 * Math.log10(voz.reduce((a, x) => a + 10 ** (x / 10), 0) / voz.length);
  const gan = Math.max(-12, Math.min(12, -20 - nivel));
  const r = x => Math.round(x * 1000) / 1000;
  return { ini: r(ini), fin: r(fin), gan: r(gan) };
}

const medidas = new Map();   // url → medida de la nota general
export async function medirUrl(url) {
  if (!medidas.has(url)) {
    const p = fetch(url).then(r => { if (!r.ok) throw new Error("No se pudo leer la nota de voz"); return r.blob(); })
      .then(b => medir(b, { minVoz: 0.5 }));
    medidas.set(url, p);
    p.catch(() => medidas.delete(url));
  }
  return medidas.get(url);
}

// Lo que se guarda en cada mensaje. Su forma es el contrato con el worker
// (ver sql/2026-12-17_91_audio_con_nombre.sql).
export const datosUnion = (trozo, general) => ({
  url: trozo.url, ini: trozo.ini, fin: trozo.fin, gan: trozo.gan,
  g_ini: general.ini, g_fin: general.fin, g_gan: general.gan, pausa: PAUSA_SEG,
});

/* ---------- guardar un nombre ---------- */
export async function guardarNombre(clave, etiqueta, blob, ext, subir) {
  const m = await medir(blob);
  if (!m) throw new Error("No se escuchó el nombre. Grábalo de nuevo, cerca del micrófono.");
  if (m.fin - m.ini > 6) throw new Error("Quedó muy largo: graba solo el saludo, por ejemplo «Hola Jorge».");
  const url = await subir(blob, ext);
  const { data, error } = await SB.from("audios_nombre")
    .upsert({ clave, etiqueta, url, ...m }, { onConflict: "owner_id,clave" }).select().single();
  if (error) throw error;
  biblioteca?.set(clave, data);
  return data;
}

/* ---------- vista previa ---------- */
// Suena igual que lo que arma el worker: trozo recortado con su ganancia,
// pausa, y la nota general recortada con la suya.
let sonando = null;
export function detenerPrevia() { try { sonando?.close(); } catch { /* ya cerrado */ } sonando = null; }

const bufs = new Map();   // url → Promise<AudioBuffer>
const bufDe = url => {
  if (!bufs.has(url)) {
    const p = fetch(url).then(r => r.blob()).then(decodificar);
    bufs.set(url, p); p.catch(() => bufs.delete(url));
  }
  return bufs.get(url);
};

export async function reproducir(partes, alTerminar) {
  detenerPrevia();
  // El contexto se crea en el toque del usuario: Safari no deja sonar uno
  // creado fuera de un gesto.
  const ctx = sonando = nuevoCtx();
  const listos = await Promise.all(partes.map(p => bufDe(p.url)));
  if (sonando !== ctx) return;
  let t = ctx.currentTime + 0.05;
  partes.forEach((p, i) => {
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = listos[i];
    g.gain.value = 10 ** ((p.gan || 0) / 20);
    src.connect(g).connect(ctx.destination);
    const dur = Math.max(0.05, (p.fin ?? listos[i].duration) - (p.ini || 0));
    src.start(t, p.ini || 0, dur);
    if (i === partes.length - 1) src.onended = () => { if (sonando === ctx) { detenerPrevia(); alTerminar?.(); } };
    t += dur + (p.pausa || 0);
  });
}
