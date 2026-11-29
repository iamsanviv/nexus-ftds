// Aporte mensual para mantener el sistema (sql/2026-11-29_79_aportes_bloqueo_envios.sql).
//
// Entrar y consultar sigue siendo gratis; lo que pide aporte es programar
// envíos. La regla real la sostiene la base (triggers `*_exige_aporte`): aquí
// solo se avisa ANTES de que el agente arme una tanda que la base va a rechazar,
// y se muestra la ventana con los aportes y cómo pagar.
//
// Tono pedido por Sanviv: no es una venta, es un aporte simbólico para que el
// sistema siga encendido. Por eso la ventana no habla de «comprar» ni de
// «suscripción».
import { SB } from "./supabase.js";
import { state, $, esc, toast } from "./state.js";

// Precios en pesos, iguales por tarjeta o por transferencia (Sanviv asume la
// comisión de la tarjeta, 29/11/2026).
export const PLANES = {
  esencial: { nombre: "Esencial", monto: 39000,
    incluye: ["Seguimientos automáticos de actividades", "Pregunta antes del link con IA, incluida la transcripción de audios",
      "Masivo y seguimiento a leads: hasta 500 mensajes al mes", "Escribirle a alguien desde el repaso"] },
  pro: { nombre: "Pro", monto: 62000,
    incluye: ["Todo lo de Esencial", "Masivo sin tope mensual", "Resumen con IA de cada cliente: qué necesita y qué hacer",
      "Los clientes más propensos a comprar"] },
};

// Datos para pagar. Vacíos = la ventana dice que se compartirán pronto.
export const PAGO = {
  llave: "3122203384", // llave Bre-B / número Nequi (son la misma) que recibe transferencias
  linkTarjeta: "",    // enlace de suscripción de Mercado Pago
};

const pesos = n => "$" + Number(n).toLocaleString("es-CO");
const CLAVE_VISTO = "aporteVisto";
const hoyBogota = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

let cache = { t: 0, vigente: null };

// ¿Puede programar envíos hoy? Pregunta a la misma función que usa la base.
export async function aporteVigente(forzar = false) {
  if (!state.me) return false;
  if (state.me.role === "admin") return true;
  if (!forzar && cache.vigente !== null && Date.now() - cache.t < 60000) return cache.vigente;
  const { data, error } = await SB.rpc("aporte_vigente", { p_owner: state.me.id });
  // Si la consulta falla no se bloquea desde aquí: la base decide igual al insertar.
  if (error) { console.warn("aporte:", error); return true; }
  cache = { t: Date.now(), vigente: !!data };
  return cache.vigente;
}

// Para los flujos de envío: false = no seguir (ya se abrió la ventana).
export async function exigirAporte() {
  if (await aporteVigente(true)) return true;
  abrirAporte(true);
  return false;
}

// El error que devuelve la base cuando falta el aporte (pestaña vieja, carrera).
export const esSinAporte = e => /SIN_APORTE/.test(e?.message || "");
const esTopeMasivo = e => /TOPE_MASIVO/.test(e?.message || "");

/* ---------- Plan y tope de masivo (sql/2026-11-29_81_planes_esencial_pro.sql) ---------- */

// Plan de hoy: 'admin', 'pro', 'esencial' o null. Se carga al entrar y cuando
// cambia un aporte propio (Realtime).
export async function cargarPlan() {
  if (!state.me) return;
  const { data, error } = await SB.rpc("mi_plan");
  if (error) { console.warn("plan:", error); return; }
  state.plan = data?.plan ?? null;
}
// Funciones de Pro (resumen IA, propensos). El admin siempre.
export const esPro = () => state.me?.role === "admin" || state.plan === "pro" || state.plan === "admin";

const diaBog = d => new Date(d.getTime() - 5 * 3600e3).toISOString().slice(0, 10);
const mesSiguiente = dia => {
  const [y, m] = dia.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1, 12)).toLocaleDateString("es-CO", { day: "numeric", month: "long", timeZone: "UTC" });
};

// Antes de encolar `n` mensajes de masivo que salen en `cuando`. Solo Esencial
// tiene tope. { ok: false } = no seguir (ya se abrió la ventana). La base lo
// vuelve a revisar al insertar (trigger `mensajes_tope_masivo`).
export async function cupoMasivo(n, cuando = new Date()) {
  const dia = diaBog(cuando);
  const { data, error } = await SB.rpc("mi_plan", { p_fecha: dia });
  if (error || !data || data.plan !== "esencial") return { ok: true };
  const quedan = Math.max(0, data.tope - data.usados);
  if (n > quedan) { ventanaTope({ ...data, dia, n, quedan }); return { ok: false }; }
  return { ok: true, antes: data.usados, despues: data.usados + n, info: { ...data, dia } };
}

// Después de encolar: aviso al cruzar los 400 del mes.
export function avisarCupo(r) {
  if (!r?.info || r.antes >= r.info.aviso || r.despues < r.info.aviso) return;
  ventanaTope({ ...r.info, usados: r.despues, esAviso: true });
}

function ventanaTope({ usados, tope, dia, n, quedan, esAviso }) {
  const vuelve = mesSiguiente(dia);
  $("aporteBody").innerHTML = esAviso
    ? `<p class="apaviso">Llevas ${usados} de ${tope} mensajes de masivo este mes.</p>
       <p>Tu plan <b>Esencial</b> incluye ${tope} al mes. Al llegar a ${tope}, el masivo y el seguimiento a leads se detienen
         hasta el <b>${esc(vuelve)}</b>, o hasta que pases a <b>Pro</b> (masivo sin tope).</p>`
    : `<p class="apaviso aprech">${quedan
        ? `Te quedan ${quedan} de ${tope} mensajes de masivo este mes y esta tanda tiene ${n}.`
        : `Llegaste a los ${tope} mensajes de masivo de este mes.`}</p>
       <p>${quedan ? `Reduce la selección a ${quedan} o menos, o pasa` : "Podrás volver a enviar masivo el <b>" + esc(vuelve) + "</b>, o pasar"}
         a <b>Pro</b> para enviar sin tope. Los seguimientos de actividades no tienen tope.</p>`;
  $("aporteBody").insertAdjacentHTML("beforeend",
    `<div class="apavisar"><button class="btn-oro" id="apVerPlanes">Ver los planes</button></div>`);
  $("apVerPlanes").onclick = () => abrirAporte(false);
  $("aporteOverlay").classList.add("open");
}

// Para los catch de masivo y seguimiento a leads: true = ya se mostró.
export function manejarErrorEnvio(err) {
  if (esSinAporte(err)) { abrirAporte(true); return true; }
  if (esTopeMasivo(err)) {
    ventanaTope({ usados: 500, tope: 500, dia: diaBog(new Date()), quedan: 0 });
    return true;
  }
  return false;
}

async function miUltimoAporte() {
  const { data } = await SB.from("aportes").select("plan, hasta")
    .eq("owner_id", state.me.id).is("anulado_en", null)
    .order("hasta", { ascending: false }).limit(1);
  return data?.[0] || null;
}

// Último «Ya hice mi aporte» de la cuenta: pendiente = botón gris hasta que el
// admin lo revise (sql/2026-11-29_80_aportes_revision_admin.sql).
async function miUltimoAviso() {
  const { data } = await SB.from("aporte_avisos").select("id, plan, estado, creado_en, revisado_en, aporte_id, visto_en")
    .eq("owner_id", state.me.id).order("creado_en", { ascending: false }).limit(1);
  return data?.[0] || null;
}

const fechaHora = iso => new Date(iso).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const fechaDia = d => new Date(d + "T12:00:00").toLocaleDateString("es-CO", { day: "numeric", month: "long" });

function comoPagar(aviso) {
  const filas = [];
  if (PAGO.llave) filas.push(`<li><b>Transferencia</b> (Bre-B o Nequi) a la llave <b class="apcopiar">${esc(PAGO.llave)}</b></li>`);
  if (PAGO.linkTarjeta) filas.push(`<li><b>Tarjeta</b>: <a href="${esc(PAGO.linkTarjeta)}" target="_blank" rel="noopener">pagar con Mercado Pago</a></li>`);
  if (!filas.length) return `<p class="msgshelp">Muy pronto compartiremos aquí cómo hacer tu aporte.</p>`;
  const lista = `<ul class="apmedios">${filas.join("")}</ul>`;
  if (state.me?.role === "admin") return lista;
  // Sin comprobante (Sanviv, 29/11/2026): el agente avisa, a Sanviv le llega
  // WhatsApp y notificación, revisa su cuenta y aprueba o rechaza.
  const enRevision = aviso?.estado === "pendiente";
  const rechazado = aviso?.estado === "rechazado";
  const elegido = enRevision ? aviso.plan : "esencial";
  return `${lista}
    <div class="apavisar">
      ${enRevision
        ? `<p class="msgshelp">Avisaste tu aporte <b>${esc(PLANES[aviso.plan].nombre)}</b> (${esc(fechaHora(aviso.creado_en))}).
             Te avisaremos aquí en cuanto se revise.</p>`
        : `${rechazado ? `<p class="apaviso aprech">Tu último aviso (${esc(fechaHora(aviso.creado_en))}) no se pudo confirmar. Revisa que la transferencia haya salido y vuelve a avisar.</p>` : ""}
           <p class="msgshelp">Cuando hayas transferido, elige tu aporte y toca <b>Ya hice mi aporte</b>. Lo revisamos y activamos tus envíos.</p>`}
      <div class="admtipo">${Object.entries(PLANES).map(([k, p]) =>
        `<label><input type="radio" name="apAvisoPlan" value="${k}"${k === elegido ? " checked" : ""}${enRevision ? " disabled" : ""}> ${p.nombre}</label>`).join("")}</div>
      ${enRevision
        ? `<button class="btn-oro apespera" id="apAvisar" disabled>⏳ En espera de revisión</button>`
        : `<button class="btn-oro" id="apAvisar">Ya hice mi aporte</button>`}
    </div>`;
}

async function avisarAporte() {
  const btn = $("apAvisar");
  const plan = document.querySelector('input[name="apAvisoPlan"]:checked')?.value || "esencial";
  const p = PLANES[plan];
  // Que no sea un clic al pasar: el aviso no se puede deshacer.
  if (!confirm(`¿Confirmas que ya hiciste tu aporte ${p.nombre} de ${pesos(p.monto)}?\n\n`
    + "Se enviará una notificación al administrador para que lo revise. No podrás deshacer este aviso.")) return;
  btn.disabled = true; btn.textContent = "Avisando…";
  const { data, error } = await SB.rpc("avisar_aporte", { p_plan: plan });
  if (error) { btn.disabled = false; btn.textContent = "Ya hice mi aporte"; toast("⚠ " + error.message); return; }
  toast(data === "en_revision" ? "Ya tienes un aviso en revisión" : "✓ Aviso enviado. Te avisaremos cuando se revise");
  pintarVentana();
}

let ultimaApertura = false;  // porEnvio de la ventana abierta, para repintarla igual

export async function abrirAporte(porEnvio = false) {
  ultimaApertura = porEnvio;
  await pintarVentana();
  $("aporteOverlay").classList.add("open");
}

async function pintarVentana() {
  const porEnvio = ultimaApertura;
  const agente = state.me && state.me.role !== "admin";
  const [ult, aviso] = agente ? await Promise.all([miUltimoAporte(), miUltimoAviso()]) : [null, null];
  const vencido = ult && ult.hasta < hoyBogota();
  const intro = porEnvio
    ? `<p class="apaviso">Para programar envíos automáticos necesitas un aporte vigente${vencido ? ` (el tuyo venció el ${esc(ult.hasta)})` : ""}.</p>`
    : "";
  $("aporteBody").innerHTML = `${intro}
    <p>Entrar y consultar el panel <b>sigue siendo gratis</b>. Mantener los servidores, el WhatsApp
      y la IA tiene un costo cada mes, y para no apagar el sistema los envíos automáticos ahora
      funcionan con un <b>aporte simbólico</b>. Si quieres seguir usándolos, elige el que te sirva:</p>
    <div class="applanes">${Object.values(PLANES).map(p => `
      <div class="applan">
        <div class="applantop"><b>${p.nombre}</b><span class="apmonto">${pesos(p.monto)}<small> / mes</small></span></div>
        <ul>${p.incluye.map(i => `<li>${esc(i)}</li>`).join("")}</ul>
      </div>`).join("")}</div>
    <div class="pstitle">Cómo aportar</div>
    ${comoPagar(aviso)}
    <p class="msgshelp">Gracias por ayudar a que el sistema siga funcionando.</p>`;
  if ($("apAvisar") && !$("apAvisar").disabled) $("apAvisar").onclick = avisarAporte;
}

$("aporteOk").onclick = () => $("aporteOverlay").classList.remove("open");
$("btnAporte").onclick = () => abrirAporte(false);

// Al entrar: una vez al día por navegador, y solo si no hay otra ventana
// abierta (mismo criterio que novedades.js: dos ventanas apiladas no se leen).
export async function revisarAporte() {
  if (!state.me) return;
  escucharAporte();
  if (state.me.role === "admin") return avisarPendientesAdmin();
  if (document.querySelector(".overlay.open")) return;
  // Un resultado sin ver va antes que el recordatorio diario.
  const aviso = await miUltimoAviso();
  if (aviso && aviso.estado !== "pendiente" && !aviso.visto_en) return mostrarResultado(aviso);
  let visto = null;
  try { visto = localStorage.getItem(CLAVE_VISTO); } catch { /* sin almacenamiento */ }
  if (visto === hoyBogota()) return;
  if (await aporteVigente()) return;
  if (document.querySelector(".overlay.open")) return;
  try { localStorage.setItem(CLAVE_VISTO, hoyBogota()); } catch { /* sin almacenamiento */ }
  abrirAporte(false);
}

/* ---------- Resultado de la revisión y Realtime ---------- */

// Ventana con el resultado, solo para esa cuenta. Se marca visto para no
// repetirla al volver a entrar.
async function mostrarResultado(aviso) {
  cache = { t: 0, vigente: null };
  const p = PLANES[aviso.plan];
  let hasta = null;
  if (aviso.estado === "aprobado" && aviso.aporte_id) {
    const { data } = await SB.from("aportes").select("hasta").eq("id", aviso.aporte_id).maybeSingle();
    hasta = data?.hasta || null;
  }
  $("aporteBody").innerHTML = aviso.estado === "aprobado"
    ? `<p class="apaviso apok">✅ Tu aporte ${esc(p.nombre)} fue aprobado.</p>
       <p>Ya puedes programar seguimientos y mensajes${hasta ? ` hasta el <b>${esc(fechaDia(hasta))}</b>` : ""}. ¡Gracias por ayudar a que el sistema siga funcionando!</p>`
    : `<p class="apaviso aprech">Tu aporte ${esc(p.nombre)} no se pudo confirmar.</p>
       <p>No encontramos la transferencia. Revisa que haya salido a la llave <b class="apcopiar">${esc(PAGO.llave)}</b>
         y vuelve a avisar desde <b>Más › 🤝 Mantener el sistema</b>.</p>`;
  $("aporteOverlay").classList.add("open");
  SB.rpc("aporte_aviso_visto", { p_aviso: aviso.id }).then(({ error }) => error && console.warn("aporte:", error));
}

// Al admin, al entrar: cuántos avisos esperan su revisión.
async function avisarPendientesAdmin() {
  const { count } = await SB.from("aporte_avisos").select("id", { count: "exact", head: true }).eq("estado", "pendiente");
  if (count) toast(`🤝 ${count === 1 ? "Tienes 1 aporte" : `Tienes ${count} aportes`} por revisar en Administración › Aportes`);
}

let canal = null;
// Cambios en vivo, sin recargar. RLS filtra lo que llega: el agente recibe solo
// sus filas, el admin todas.
function escucharAporte() {
  if (canal || !state.me) return;
  const yo = state.me.id;
  const admin = state.me.role === "admin";
  canal = SB.channel("aporte-" + yo);
  if (admin) {
    canal.on("postgres_changes", { event: "INSERT", schema: "public", table: "aporte_avisos" }, async ({ new: a }) => {
      const { data } = await SB.from("profiles").select("full_name, email").eq("id", a.owner_id).maybeSingle();
      const quien = data?.full_name?.trim() || data?.email || "Una cuenta";
      toast(`🤝 ${quien} avisó su aporte ${PLANES[a.plan]?.nombre || ""}. Revísalo en Administración › Aportes`);
      document.dispatchEvent(new CustomEvent("aportes:cambio"));
    });
  } else {
    canal.on("postgres_changes", { event: "UPDATE", schema: "public", table: "aporte_avisos", filter: `owner_id=eq.${yo}` }, ({ new: a }) => {
      if (a.estado === "pendiente" || a.visto_en) return;
      // Si la ventana de aportes está abierta, el resultado la reemplaza.
      mostrarResultado(a);
    });
    // Un aporte registrado o anulado a mano también cambia lo que puede enviar.
    canal.on("postgres_changes", { event: "*", schema: "public", table: "aportes", filter: `owner_id=eq.${yo}` }, () => {
      cache = { t: 0, vigente: null };
      cargarPlan();
    });
  }
  canal.subscribe();
}
