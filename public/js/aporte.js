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
    incluye: ["Seguimientos automáticos de actividades", "Mensajes masivos y seguimiento a leads", "Escribirle a alguien desde el repaso"] },
  pro: { nombre: "Pro", monto: 62000,
    incluye: ["Todo lo de Esencial", "Funciones con IA: pregunta antes del link y resumen nocturno", "Masivo sin tope mensual"] },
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

async function miUltimoAporte() {
  const { data } = await SB.from("aportes").select("plan, hasta")
    .eq("owner_id", state.me.id).is("anulado_en", null)
    .order("hasta", { ascending: false }).limit(1);
  return data?.[0] || null;
}

function comoPagar() {
  const filas = [];
  if (PAGO.llave) filas.push(`<li><b>Transferencia</b> (Bre-B o Nequi) a la llave <b class="apcopiar">${esc(PAGO.llave)}</b></li>`);
  if (PAGO.linkTarjeta) filas.push(`<li><b>Tarjeta</b>: <a href="${esc(PAGO.linkTarjeta)}" target="_blank" rel="noopener">pagar con Mercado Pago</a></li>`);
  if (!filas.length) return `<p class="msgshelp">Muy pronto compartiremos aquí cómo hacer tu aporte.</p>`;
  // Sin comprobante (Sanviv, 29/11/2026): el agente avisa con el botón, a
  // Sanviv le llega un WhatsApp, revisa su cuenta y registra el aporte.
  const admin = state.me?.role === "admin";
  return `<ul class="apmedios">${filas.join("")}</ul>
    ${admin ? "" : `<div class="apavisar">
      <p class="msgshelp">Cuando hayas transferido, elige tu aporte y toca <b>Ya hice mi aporte</b>. Lo revisamos y activamos tus envíos.</p>
      <div class="admtipo">${Object.entries(PLANES).map(([k, p], i) =>
        `<label><input type="radio" name="apAvisoPlan" value="${k}"${i ? "" : " checked"}> ${p.nombre}</label>`).join("")}</div>
      <button class="btn-oro" id="apAvisar">Ya hice mi aporte</button>
    </div>`}`;
}

async function avisarAporte() {
  const btn = $("apAvisar");
  const plan = document.querySelector('input[name="apAvisoPlan"]:checked')?.value || "esencial";
  btn.disabled = true; btn.textContent = "Avisando…";
  const { data, error } = await SB.rpc("avisar_aporte", { p_plan: plan });
  if (error) { btn.disabled = false; btn.textContent = "Ya hice mi aporte"; toast("⚠ " + error.message); return; }
  // La base espacia los avisos (1 min, 5 min, 30 min, 2 h) y responde
  // 'espera:<segundos>' si todavía no toca.
  const espera = /^espera:(\d+)$/.exec(data || "");
  if (espera) {
    const seg = Number(espera[1]);
    const txt = seg < 90 ? `${seg} s` : seg < 5400 ? `${Math.ceil(seg / 60)} min` : `${Math.round(seg / 3600)} h`;
    btn.disabled = false; btn.textContent = "Ya hice mi aporte";
    toast(`Ya recibimos tu aviso. Podrás volver a avisar en ${txt}`);
    return;
  }
  btn.textContent = "✓ Aviso enviado";
  toast("✓ Gracias. En cuanto se revise tu aporte se activan tus envíos");
}

export async function abrirAporte(porEnvio = false) {
  const ult = state.me && state.me.role !== "admin" ? await miUltimoAporte() : null;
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
    ${comoPagar()}
    <p class="msgshelp">Gracias por ayudar a que el sistema siga funcionando.</p>`;
  if ($("apAvisar")) $("apAvisar").onclick = avisarAporte;
  $("aporteOverlay").classList.add("open");
}

$("aporteOk").onclick = () => $("aporteOverlay").classList.remove("open");
$("btnAporte").onclick = () => abrirAporte(false);

// Al entrar: una vez al día por navegador, y solo si no hay otra ventana
// abierta (mismo criterio que novedades.js: dos ventanas apiladas no se leen).
export async function revisarAporte() {
  if (!state.me || state.me.role === "admin") return;
  if (document.querySelector(".overlay.open")) return;
  let visto = null;
  try { visto = localStorage.getItem(CLAVE_VISTO); } catch { /* sin almacenamiento */ }
  if (visto === hoyBogota()) return;
  if (await aporteVigente()) return;
  if (document.querySelector(".overlay.open")) return;
  try { localStorage.setItem(CLAVE_VISTO, hoyBogota()); } catch { /* sin almacenamiento */ }
  abrirAporte(false);
}
