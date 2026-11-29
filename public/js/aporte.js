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
    incluye: ["Seguimientos automáticos de actividades, también con notas de voz",
      "La IA confirma si la persona va a asistir antes de enviarle el link (entiende también sus audios)",
      "Mensajes masivos y seguimiento a leads: hasta 500 al día (hasta 15.000 al mes)",
      "Seguimiento a asistentes de actividades recientes"] },
  pro: { nombre: "Pro", monto: 59000,
    incluye: ["Todo lo de Esencial", "Envío de mensajes automáticos sin tope diario: hasta 45.000 al mes",
      "Resumen con IA de cada cliente: qué necesita y qué hacer",
      "Lista de los clientes más propensos a comprar, con IA"] },
};

// Datos para pagar. Vacíos = la ventana dice que se compartirán pronto.
export const PAGO = {
  llave: "3122203384", // llave Bre-B / número Nequi (son la misma) que recibe transferencias
  linkTarjeta: "",    // enlace de suscripción de Mercado Pago; vacío = «Tarjeta» en gris
  // QR de Bre-B/Nequi con el monto ya puesto, uno por plan; vacío = solo la llave.
  qr: { esencial: "/img/qr-aporte-esencial.jpg", pro: "/img/qr-aporte-pro.jpg" },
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
const esTopeMasivo = e => /TOPE_MES|TOPE_MASIVO/.test(e?.message || "");

/* ---------- Plan y tope mensual (sql/2026-11-29_84_topes_por_plan.sql) ----------
   Esencial: el tope diario de 500 del worker, sin tope mensual. Pro: sin tope
   diario, hasta 45.000 al mes. Solo el de Pro se revisa aquí. */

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

// Antes de encolar `n` mensajes que salen en `cuando`. Solo Pro tiene tope
// mensual (`data.tope`). { ok: false } = no seguir (ya se abrió la ventana). La base lo
// vuelve a revisar al insertar (trigger `mensajes_tope_masivo`).
export async function cupoMasivo(n, cuando = new Date()) {
  const dia = diaBog(cuando);
  const { data, error } = await SB.rpc("mi_plan", { p_fecha: dia });
  if (error || !data || !data.tope) return { ok: true };
  const quedan = Math.max(0, data.tope - data.usados);
  if (n > quedan) { ventanaTope({ ...data, dia, n, quedan }); return { ok: false }; }
  return { ok: true, antes: data.usados, despues: data.usados + n, info: { ...data, dia } };
}

// Después de encolar: aviso al cruzar `aviso` (40.000) en el mes.
export function avisarCupo(r) {
  if (!r?.info || r.antes >= r.info.aviso || r.despues < r.info.aviso) return;
  ventanaTope({ ...r.info, usados: r.despues, esAviso: true });
}

function botonEntendido() {
  $("aporteOk").textContent = "Entendido";
  $("aporteOk").classList.remove("apcerrar");
}

const miles = n => Number(n).toLocaleString("es-CO");

function ventanaTope({ usados, tope, dia, n, quedan, esAviso }) {
  const vuelve = mesSiguiente(dia);
  botonEntendido();
  $("aporteBody").innerHTML = esAviso
    ? `<p class="apaviso">Llevas ${miles(usados)} de ${miles(tope)} mensajes este mes.</p>
       <p>Tu plan <b>Pro</b> incluye hasta ${miles(tope)} al mes. Al llegar, los envíos se detienen hasta el <b>${esc(vuelve)}</b>.</p>`
    : `<p class="apaviso aprech">${quedan
        ? `Te quedan ${miles(quedan)} de ${miles(tope)} mensajes este mes y esta tanda tiene ${miles(n)}.`
        : `Llegaste a los ${miles(tope)} mensajes de este mes.`}</p>
       <p>${quedan ? `Reduce la selección a ${miles(quedan)} o menos.` : `Podrás volver a enviar el <b>${esc(vuelve)}</b>.`}</p>`;
  $("aporteOverlay").classList.add("open");
}

// Para los catch de masivo y seguimiento a leads: true = ya se mostró.
export function manejarErrorEnvio(err) {
  if (esSinAporte(err)) { abrirAporte(true); return true; }
  if (esTopeMasivo(err)) {
    ventanaTope({ usados: 45000, tope: 45000, dia: diaBog(new Date()), quedan: 0 });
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

/* ---------- Ventana por pasos (pedido de Sanviv, 29/11/2026) ----------
   inicio → planes → medio de pago → transferencia (con «Ya hice mi aporte»).
   Con un aviso pendiente se salta todo y se muestra «en proceso de aprobación»:
   no tiene sentido volver a elegir plan mientras el admin revisa. */

let paso = "inicio";
let planElegido = "esencial";

const ICONO_OK = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8.1 14.3 3.8 10l1.4-1.4 2.9 2.9 6.7-6.7 1.4 1.4z"/></svg>`;

function pasos(actual) {
  const P = [["planes", "Plan"], ["medio", "Medio de pago"], ["transfer", "Aportar"]];
  const i = P.findIndex(([k]) => k === actual);
  return `<ol class="appasos">${P.map(([k, l], j) =>
    `<li class="${j < i ? "hecho" : j === i ? "actual" : ""}"><span>${j + 1}</span>${l}</li>`).join("")}</ol>`;
}

function pantallaInicio({ porEnvio, ult, vencido, aviso }) {
  const vigente = ult && !vencido;
  return `
    ${aviso?.estado === "rechazado" ? `<p class="apaviso aprech">Tu último aviso (${esc(fechaHora(aviso.creado_en))}) no se pudo confirmar. Revisa que la transferencia haya salido y vuelve a avisar.</p>` : ""}
    ${porEnvio ? `<p class="apaviso">Para programar envíos automáticos necesitas un aporte vigente${vencido ? ` (el tuyo venció el ${esc(fechaDia(ult.hasta))})` : ""}.</p>` : ""}
    ${vigente ? `<p class="apaviso apok">Tu aporte actual: <b>${esc(PLANES[ult.plan].nombre)}</b>, vigente hasta el <b>${esc(fechaDia(ult.hasta))}</b>.</p>` : ""}
    <div class="apintro">
      <p>Entrar y consultar el panel <b>sigue siendo gratis</b>.</p>
      <p>Mantener los servidores, el WhatsApp y la IA tiene un costo cada mes. Para no apagar el sistema,
        los <b>seguimientos automáticos y los envíos de mensajes</b> ahora funcionan con un <b>aporte simbólico mensual</b>.</p>
    </div>
    <div class="apsig"><button class="btn-oro apgrande" id="apIrPlanes">Ver los planes</button></div>`;
}

function pantallaPlanes({ ult, vencido }) {
  const actual = ult && !vencido ? ult.plan : null;
  return `${pasos("planes")}
    <div class="applanes">${Object.entries(PLANES).map(([k, p]) => `
      <div class="applan${k === "pro" ? " apdest" : ""}">
        ${k === actual ? `<span class="apsello apsactual">Tu plan actual</span>` : k === "pro" ? `<span class="apsello">Más completo</span>` : ""}
        <div class="apnom">${p.nombre}</div>
        <div class="apprecio">${pesos(p.monto)}<small> / mes</small></div>
        <ul class="apinc">${p.incluye.map(i => `<li>${ICONO_OK}<span>${esc(i)}</span></li>`).join("")}</ul>
        <button class="${k === "pro" ? "btn-oro" : "btn-oro apsec"} apelegir" data-plan="${k}">Elegir ${p.nombre}</button>
      </div>`).join("")}</div>
    <p class="msgshelp apcentro">Mismo valor por transferencia o tarjeta. Sin permanencia: aportas mes a mes.</p>
    <p class="apletra">No se garantiza que tu WhatsApp nunca sea bloqueado ni restringido: eso lo decide WhatsApp
      y depende del buen uso de la herramienta (a quién le escribes, cuántos mensajes y con qué contenido).</p>`;
}

function resumenPlan() {
  const p = PLANES[planElegido];
  return `<div class="apresumen"><span>Plan <b>${p.nombre}</b> · ${pesos(p.monto)} / mes</span>
    <button class="aplink" id="apCambiarPlan">Cambiar</button></div>`;
}

function pantallaMedio() {
  const tarjeta = !!PAGO.linkTarjeta;
  return `${pasos("medio")}${resumenPlan()}
    <div class="apmedio">
      <button class="apopc" id="apTransfer">
        <span class="apico">🏦</span>
        <span class="aptxt"><b>Transferencia</b><small>Bre-B o Nequi, desde cualquier banco</small></span>
        <span class="apflecha">›</span>
      </button>
      <button class="apopc" id="apTarjeta"${tarjeta ? "" : " disabled"}>
        <span class="apico">💳</span>
        <span class="aptxt"><b>Tarjeta débito o crédito</b><small>${tarjeta ? "Pago seguro con Mercado Pago" : "Próximamente"}</small></span>
        ${tarjeta ? `<span class="apflecha">›</span>` : `<span class="apchip">Pronto</span>`}
      </button>
    </div>`;
}

function pantallaTransfer() {
  const p = PLANES[planElegido];
  const admin = state.me?.role === "admin";
  const qr = PAGO.qr?.[planElegido];
  return `${pasos("transfer")}${resumenPlan()}
    <div class="aptransfer">
      <div class="apmontogr"><small>Transfiere</small>${pesos(p.monto)}</div>
      ${qr ? `<img class="apqr" src="${esc(qr)}" alt="Código QR para transferir ${pesos(p.monto)}">
        <p class="msgshelp apcentro">Escanéalo desde Nequi o la app de tu banco, o usa la llave:</p>` : ""}
      <div class="apllave"><div><small>Llave Bre-B / Nequi</small><b class="apcopiar">${esc(PAGO.llave)}</b></div>
        <button class="aplink" id="apCopiar">Copiar</button></div>
      <ol class="apinstr">
        <li>Abre Nequi o la app de tu banco y elige pagar con llave${qr ? " o con QR" : ""}.</li>
        <li>Envía exactamente <b>${pesos(p.monto)}</b>.</li>
        <li>Vuelve aquí y toca <b>Ya hice mi aporte</b>.</li>
      </ol>
      ${admin ? "" : `<button class="btn-oro apgrande" id="apAvisar">Ya hice mi aporte</button>`}
    </div>`;
}

// Aviso pendiente. Normalmente el plan ya está activo (sql 83: confianza
// primero); si la cuenta tuvo un aviso rechazado, espera la aprobación.
function pantallaEspera(aviso, porEnvio, activo) {
  const p = PLANES[aviso.plan];
  if (activo) return `
    <div class="apespera-box">
      <div class="apreloj">✅</div>
      <div class="apnom">¡Listo! Tu plan ${esc(p.nombre)} está activo</div>
      <p>Tu pago de <b>${pesos(p.monto)}</b> (${esc(fechaHora(aviso.creado_en))}) está en revisión.
        Mientras tanto puedes usar el plan con normalidad.</p>
      <p class="msgshelp">Te avisaremos con una notificación cuando se apruebe.</p>
    </div>`;
  return `
    ${porEnvio ? `<p class="apaviso">Aún no puedes programar envíos: tu pago está en revisión.</p>` : ""}
    <div class="apespera-box">
      <div class="apreloj">⏳</div>
      <div class="apnom">Pago en revisión</div>
      <p>Avisaste tu pago <b>${esc(p.nombre)}</b> de <b>${pesos(p.monto)}</b> (${esc(fechaHora(aviso.creado_en))}).</p>
      <p class="msgshelp">Apenas se apruebe, tus envíos se activan solos, sin recargar, y te llega una notificación.</p>
      <button class="btn-oro apespera apgrande" disabled>En revisión</button>
    </div>`;
}

async function avisarAporte() {
  const btn = $("apAvisar");
  const p = PLANES[planElegido];
  // Que no sea un clic al pasar: el aviso no se puede deshacer.
  if (!confirm(`¿Confirmas que ya transferiste ${pesos(p.monto)} del plan ${p.nombre}?`)) return;
  btn.disabled = true; btn.textContent = "Avisando…";
  const { data, error } = await SB.rpc("avisar_aporte", { p_plan: planElegido });
  if (error) { btn.disabled = false; btn.textContent = "Ya hice mi aporte"; toast("⚠ " + error.message); return; }
  if (data === "en_revision") toast("Ya tienes un pago en revisión");
  // «activo»: el plan ya cuenta para la base; se recarga para que el panel
  // (tope, funciones Pro) lo vea sin recargar la página.
  cache = { t: 0, vigente: null };
  await cargarPlan();
  pintarVentana();
}

let ultimaApertura = false;  // porEnvio de la ventana abierta, para repintarla igual

// `desde`: «planes» para saltar la explicación (p. ej. desde el tope de masivo).
export async function abrirAporte(porEnvio = false, desde = "inicio") {
  ultimaApertura = porEnvio;
  paso = desde;
  await pintarVentana();
  $("aporteOverlay").classList.add("open");
}

const irA = p => { paso = p; pintarVentana(); $("aporteOverlay").querySelector(".modal").scrollTop = 0; };

async function pintarVentana() {
  const porEnvio = ultimaApertura;
  const agente = state.me && state.me.role !== "admin";
  const [ult, aviso] = agente ? await Promise.all([miUltimoAporte(), miUltimoAviso()]) : [null, null];
  const vencido = ult && ult.hasta < hoyBogota();
  const ctx = { porEnvio, ult, vencido, aviso };
  const espera = aviso?.estado === "pendiente";
  const activo = espera && (state.plan === aviso.plan || state.plan === "pro");
  $("aporteBody").innerHTML = espera ? pantallaEspera(aviso, porEnvio, activo)
    : paso === "planes" ? pantallaPlanes(ctx)
    : paso === "medio" ? pantallaMedio()
    : paso === "transfer" ? pantallaTransfer()
    : pantallaInicio(ctx);
  // En los pasos el botón principal es el del paso; «Cerrar» queda discreto.
  const enPasos = !espera;
  $("aporteOk").textContent = espera ? "Entendido" : paso === "inicio" ? "Ahora no" : "Cerrar";
  $("aporteOk").classList.toggle("apcerrar", enPasos);
  const on = (id, f) => { const b = $(id); if (b && !b.disabled) b.onclick = f; };
  on("apIrPlanes", () => irA("planes"));
  document.querySelectorAll(".apelegir").forEach(b => b.onclick = () => { planElegido = b.dataset.plan; irA("medio"); });
  on("apCambiarPlan", () => irA("planes"));
  on("apTransfer", () => irA("transfer"));
  on("apTarjeta", () => window.open(PAGO.linkTarjeta, "_blank", "noopener"));
  on("apAvisar", avisarAporte);
  on("apCopiar", async () => {
    try { await navigator.clipboard.writeText(PAGO.llave); toast("✓ Llave copiada"); }
    catch { toast("Mantén presionada la llave para copiarla"); }
  });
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
  // Aprobar o rechazar cambia el plan (rechazar apaga el que estaba activo).
  await cargarPlan();
  botonEntendido();
  $("aporteBody").innerHTML = aviso.estado === "aprobado"
    ? `<p class="apaviso apok">✅ Tu pago ${esc(p.nombre)} fue aprobado.</p>
       <p>Tu plan sigue activo${hasta ? ` hasta el <b>${esc(fechaDia(hasta))}</b>` : ""}. ¡Gracias por ayudar a que el sistema siga funcionando!</p>`
    : `<p class="apaviso aprech">Tu pago ${esc(p.nombre)} no se pudo confirmar.</p>
       <p>No encontramos la transferencia. Revisa que haya salido a la llave <b class="apcopiar">${esc(PAGO.llave)}</b>
         y vuelve a avisar desde <b>Más › 🤝 Mantener el sistema</b>.</p>
       ${state.plan ? "" : `<p class="msgshelp">Mientras tanto, los seguimientos automáticos y los envíos quedan pausados.</p>`}`;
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
