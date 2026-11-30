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
      "Mi día: tu guía diaria, con tus leads de HighLevel que llegan solos",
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
  // Directo a los planes: el agente que intentaba enviar ya sabe para qué es.
  abrirAporte(true, "planes");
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
  // Prueba gratis de Pro (sql 85): una sola vez por cuenta.
  state.prueba = { usada: !!data?.prueba_usada, hasta: data?.prueba_hasta || null };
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
  if (esSinAporte(err)) { abrirAporte(true, "planes"); return true; }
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

function pantallaPlanes({ porEnvio, ult, vencido }) {
  const actual = ult && !vencido ? ult.plan : null;
  return `${porEnvio ? `<p class="apaviso">Para enviar mensajes y seguimientos automáticos elige un plan${vencido ? ` (el tuyo venció el ${esc(fechaDia(ult.hasta))})` : ""}. Entrar al panel sigue siendo gratis.</p>` : ""}
    ${pasos("planes")}
    <div class="applanes">${Object.entries(PLANES).map(([k, p]) => `
      <div class="applan${k === "pro" ? " apdest" : ""}">
        ${k === actual ? `<span class="apsello apsactual">Tu plan actual</span>` : k === "pro" ? `<span class="apsello">Más completo</span>` : ""}
        <div class="apnom">${p.nombre}</div>
        <div class="apprecio">${pesos(p.monto)}<small> / mes</small></div>
        <ul class="apinc">${p.incluye.map(i => `<li>${ICONO_OK}<span>${esc(i)}</span></li>`).join("")}</ul>
        <button class="${k === "pro" ? "btn-oro" : "btn-oro apsec"} apelegir" data-plan="${k}">Elegir ${p.nombre}</button>
        ${k === "pro" ? `<button class="aplink apbenlink" id="apBeneficios">Conocer beneficios ›</button>${botonPrueba()}` : ""}
      </div>`).join("")}</div>
    <p class="msgshelp apcentro">Mismo valor por transferencia o tarjeta. Sin permanencia: aportas mes a mes.</p>
    <p class="apletra">No se garantiza que tu WhatsApp nunca sea bloqueado ni restringido: eso lo decide WhatsApp
      y depende del buen uso de la herramienta (a quién le escribes, cuántos mensajes y con qué contenido).</p>`;
}

// «Probar 7 días gratis» va solo en la tarjeta Pro (pedido de Sanviv, 29/11/2026).
// Quien ya la usó no lo ve; con la prueba en curso se muestra hasta cuándo.
function botonPrueba() {
  if (state.me?.role === "admin") return "";
  const pr = state.prueba || {};
  if (pr.hasta) return `<p class="apprueba-act">Prueba gratis activa hasta el <b>${esc(fechaLarga(pr.hasta))}</b></p>`;
  if (pr.usada || state.plan === "pro") return "";
  return `<button class="btn-oro apsec apprueba" id="apProbar">Probar 7 días gratis</button>`;
}
const fechaLarga = ts => new Date(ts).toLocaleDateString("es-CO", { day: "numeric", month: "long", timeZone: "America/Bogota" });

// Única condición: Esencial APROBADO y vigente. Si no lo tiene, se le lleva a
// pagar Esencial con el aviso arriba. La base decide (iniciar_prueba_pro).
let avisoPrueba = false;
async function probarPro() {
  const btn = $("apProbar");
  btn.disabled = true; btn.textContent = "Revisando…";
  const { data, error } = await SB.rpc("iniciar_prueba_pro");
  if (error) { btn.disabled = false; btn.textContent = "Probar 7 días gratis"; toast("⚠ " + error.message); return; }
  if (data?.estado === "necesita_esencial") { avisoPrueba = true; planElegido = "esencial"; irA("medio"); return; }
  if (data?.estado === "ya_usada") toast("Ya usaste tu prueba gratis de Pro");
  if (data?.estado === "ya_pro") toast("Ya tienes el plan Pro activo");
  cache = { t: 0, vigente: null };
  await cargarPlan();
  if (data?.estado === "activa") irA("prueba_ok"); else pintarVentana();
  // Mi día y las funciones Pro aparecen sin recargar. Import dinámico: ui.js
  // importa este módulo y hacerlo estático crearía un ciclo.
  import("./ui.js").then(m => m.render()).catch(() => {});
}

function pantallaPruebaOk() {
  return `<div class="apespera-box">
      <div class="apreloj">🎉</div>
      <div class="apnom">¡Tu prueba Pro está activa!</div>
      <p>Tienes Pro gratis hasta el <b>${esc(fechaLarga(state.prueba?.hasta))}</b>: Mi día, tus leads de HighLevel,
        el resumen con IA de cada cliente y los envíos sin tope diario.</p>
      <p class="msgshelp">El resumen con IA de tus clientes se prepara en la noche. Al terminar la prueba vuelves a Esencial solo, sin cobros.</p>
    </div>`;
}

function avisoPruebaHTML() {
  return avisoPrueba ? `<p class="apaviso">Para activar la prueba gratis de Pro primero debes tener el plan <b>Esencial</b> (ya aprobado).
    Haz tu aporte Esencial y, cuando se apruebe, vuelve a tocar «Probar 7 días gratis».</p>` : "";
}

function resumenPlan() {
  const p = PLANES[planElegido];
  return `<div class="apresumen"><span>Plan <b>${p.nombre}</b> · ${pesos(p.monto)} / mes</span>
    <button class="aplink" id="apCambiarPlan">Cambiar</button></div>`;
}

function pantallaMedio() {
  const tarjeta = !!PAGO.linkTarjeta;
  return `${avisoPruebaHTML()}${pasos("medio")}${resumenPlan()}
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
  return `${avisoPruebaHTML()}${pasos("transfer")}${resumenPlan()}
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
  // El botón «Elegir plan» y las funciones del plan se actualizan sin recargar.
  import("./ui.js").then(m => m.render()).catch(() => {});
}

/* ---------- «Conocer beneficios» de Pro (pedido de Sanviv, 29/11/2026) ----------
   Nadie sube a Pro si no ve lo que gana: se muestra con un ejemplo animado qué
   hace la IA y DÓNDE lo verá en el panel (réplicas pequeñas de las pantallas
   reales). Los clientes son de ejemplo y lo dice. Maqueta aprobada:
   https://claude.ai/artifact/UEFtZkB1o4mJ3rtMwqagV3 */
const MINI_TABS = on => `<div class="bnmtabs">${["Mi día", "Comunidad", "Leads", "Seguimiento", "Ventas"]
  .map(t => `<span${t === on ? ` class="on"` : ""}>${t}</span>`).join("")}</div>`;
const NIVEL = (n, txt) => `<span class="bnprop bn${n}"><i></i>${txt}</span>`;
const PROPENSOS = [
  ["Andrea Gómez", "Dijo que paga el viernes", "alta", "Alta", 94],
  ["Carlos Restrepo", "Pidió el link de pago dos veces", "alta", "Alta", 88],
  ["Paola Martínez", "Va a todas las operativas y pregunta por Oro", "media", "Media", 66],
  ["Luis Fernando Torres", "Interesado, pero espera su prima de diciembre", "media", "Media", 58],
  ["Diana Ríos", "Respondió con interés al último masivo", "media", "Media", 47],
];

function pantallaBeneficios() {
  const p = PLANES.pro;
  return `<div class="apben" id="apBen">
    <div class="bntop"><button class="aplink" id="apBenVolver">‹ Volver a los planes</button>
      <button class="bnrep" id="apBenRep">↻ Ver de nuevo</button></div>
    <header><h3 class="bnh1">Con <em>Pro</em>, la IA te dice a quién escribir y qué decirle</h3>
      <p class="bnsub">Cada noche lee tus chats de WhatsApp, también los audios, y te deja listo el día siguiente en <b>Mi día</b>, tu guía diaria, que solo tiene Pro. <span class="bnej">Los clientes de este ejemplo son ficticios.</span></p></header>

    <section class="bnsec">
      <div class="bneti">Resumen de cada cliente</div>
      <h4>De una conversación larga a qué necesita y qué hacer</h4>
      <div class="bnflujo">
        <div class="bnchat">
          <small>Chat con Andrea · ayer</small>
          <div class="bnbur" style="animation-delay:.1s">Hola Andrea, ¿cómo te fue en la clase de anoche?</div>
          <div class="bnbur yo" style="animation-delay:.5s">Me encantó 🙌 pero no sé si me dé el tiempo, trabajo todo el día</div>
          <div class="bnbur yo bnaudio" style="animation-delay:.9s"><span>▶</span><span class="bnonda" aria-hidden="true">${[6, 12, 9, 14, 7, 11, 5].map(h => `<i style="height:${h}px"></i>`).join("")}</span><span>0:42</span></div>
          <div class="bnbur yo bntrans" style="animation-delay:1.1s">«…¿cuánto vale la membresía? el viernes me pagan y quisiera arrancar…»</div>
        </div>
        <div class="bnflecha">↓ <b>La IA lo resume</b></div>
        <div class="bnia">
          <div class="bncli"><b>Andrea Gómez</b><span class="bnchip">VIP · 34 días en Nexus</span></div>
          <div class="bncampo"><span>Necesita</span><p data-escribe>Ingresos extra sin dejar su trabajo. Le preocupa no tener tiempo para operar.</p></div>
          <div class="bncampo"><span>Qué hacer</span><p data-escribe>Llámala el jueves después de las 6 p. m., muéstrale la operativa corta y cierra con el pago del viernes.</p></div>
          <div class="bncampo"><span>Propensión a comprar</span><p>${NIVEL("alta", "Alta")} · <span data-escribe>preguntó el valor y dijo que paga el viernes.</span></p></div>
        </div>
      </div>
      <div class="bndonde">
        <div class="bnruta"><span class="bnpin">📍 Dónde lo ves:</span><b>Comunidad</b><span>›</span><b>Tabla</b><span>· y en el perfil de cada cliente</span></div>
        <div class="bnmini">${MINI_TABS("Comunidad")}
          <div class="bnmbody bnmwrap"><table class="bnmtbl"><thead><tr><th>Cliente</th><th class="hl">Propensión</th><th>Días</th><th class="hl">Necesidad</th><th class="hl">Recomendación de venta</th></tr></thead>
            <tbody><tr><td><b>Andrea Gómez</b></td><td class="hl">${NIVEL("alta", "Alta")}</td><td>34</td><td class="hl">Ingresos extra sin dejar su trabajo…</td><td class="hl">Llámala el jueves después de las 6 p. m.…</td></tr>
            <tr><td><b>Paola Martínez</b></td><td class="hl">${NIVEL("media", "Media")}</td><td>81</td><td class="hl">Quiere subir a Oro…</td><td class="hl">Invítala a la presentación de Oro…</td></tr></tbody></table></div>
        </div>
        <p class="bnnota">Puedes corregir lo que dice la IA en la misma celda.</p>
      </div>
    </section>

    <section class="bnsec">
      <div class="bneti">Lista de propensos</div>
      <h4>Tus clientes más propensos a comprar, en orden</h4>
      <p class="bnnota">Empiezas el día sabiendo a quién cerrar primero.</p>
      <ol class="bnlista">${PROPENSOS.map(([n, por, k, t, w], i) => `
        <li style="animation-delay:${(.1 + i * .15).toFixed(2)}s"><span class="bnpos">${i + 1}</span><div><div class="bnnom">${n}</div><div class="bnpor">${por}</div></div>${NIVEL(k, t)}
          <div class="bnbarra"><i style="--w:${w}%;animation-delay:${(.3 + i * .15).toFixed(2)}s"></i></div></li>`).join("")}</ol>
      <div class="bndonde">
        <div class="bnruta"><span class="bnpin">📍 Dónde lo ves:</span><b>Mi día</b><span>›</span><b>Cerrar</b><span>· las 5 primeras, y la lista completa en la Tabla de Comunidad</span></div>
        <div class="bnmini">${MINI_TABS("Mi día")}
          <div class="bnmbody"><div class="bnpills"><span>En la mira 3/5</span><span>HighLevel 2/4</span><span>Ventas 1/2</span><span class="on">Cerrar 0/5</span><span>Clase</span></div>
            <div class="bnhero"><span class="bnav">AG</span><div><b>Andrea Gómez</b> ${NIVEL("alta", "Alta")}<br><span class="bnmut">Qué hacer: llámala el jueves después de las 6 p. m.</span></div>
              <div class="bnacc"><span class="pri">Abrir chat</span><span>Llamar</span><span>Nivel ▾</span></div></div></div>
        </div>
      </div>
    </section>

    <section class="bnsec">
      <div class="bneti">Tu CRM conectado</div>
      <h4>Tus leads de HighLevel llegan solos</h4>
      <p class="bnnota">Conectas tu CRM una vez. Cada lead que te asignen aparece de inmediato en Mi día para que lo llames primero, y queda guardado en Leads.</p>
      <div class="bncrmflujo">
        <div class="bncrm"><small>HighLevel · contacto asignado a ti</small><b>Jhon Pérez</b><span>+57 318 550 6790</span></div>
        <div class="bnviaje" aria-hidden="true">➜</div>
        <div class="bncrm bndest"><small>Mi día · Ahora</small><div class="bnllega" style="animation-delay:.6s"><b>Jhon Pérez</b><span class="bnnuevo">Nuevo</span><br><span class="bnmut">Llegó hace 1 min · llámalo</span></div></div>
      </div>
      <div class="bndonde">
        <div class="bnruta"><span class="bnpin">📍 Dónde lo conectas:</span><b>Mi día</b><span>›</span><b>HighLevel</b><span>›</span><b>Conectar HighLevel</b></div>
        <div class="bnmini">${MINI_TABS("Mi día")}
          <div class="bnmbody"><div class="bnpills"><span>En la mira</span><span class="on">HighLevel</span><span>Ventas</span><span>Cerrar</span><span>Clase</span></div>
            <span class="bnbtnc">Conectar HighLevel</span>
            <span class="bnmut">Te damos tu enlace privado y los pasos para pegarlo en un workflow de HighLevel.</span></div>
        </div>
      </div>
    </section>

    <section class="bnsec">
      <div class="bneti">Sin tope diario</div>
      <h4>Escribe a todos los que necesites</h4>
      <div class="bntopes">
        <div class="bntp"><small>Esencial</small><b>500</b><span>al día</span></div>
        <div class="bntp pro"><small>Pro</small><b data-cuenta="45000">45.000</b><span>al mes, sin tope diario</span></div>
      </div>
    </section>

    <button class="btn-oro apgrande" id="apBenElegir">Elegir Pro · ${pesos(p.monto)} / mes</button>
    <p class="apletra">Los resúmenes se actualizan cada noche con tus chats de WhatsApp. No se garantiza que tu WhatsApp nunca sea bloqueado ni restringido: depende del buen uso de la herramienta.</p>
  </div>`;
}

// Animación de escritura y conteo. Los timers se guardan para cortarlos al
// cambiar de paso o cerrar: si no, seguirían escribiendo sobre nodos viejos.
let benTimers = [];
const pararBeneficios = () => { benTimers.forEach(clearTimeout); benTimers = []; };
function animarBeneficios(reiniciar = false) {
  pararBeneficios();
  const raiz = $("apBen");
  if (!raiz || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (reiniciar) raiz.querySelectorAll(".bnbur,.bnlista li,.bnbarra i,.bnia,.bnllega").forEach(el => {
    el.style.animationName = "none"; void el.offsetWidth; el.style.animationName = "";
  });
  let t = 1500;
  raiz.querySelectorAll("[data-escribe]").forEach(el => {
    const txt = el.dataset.txt ??= el.textContent;
    el.textContent = "";
    benTimers.push(setTimeout(() => el.classList.add("bncursor"), t));
    [...txt].forEach((ch, i) => benTimers.push(setTimeout(() => { el.textContent += ch; }, t + i * 22)));
    t += txt.length * 22 + 250;
    benTimers.push(setTimeout(() => el.classList.remove("bncursor"), t));
  });
  const cuenta = raiz.querySelector("[data-cuenta]"), fin = +cuenta.dataset.cuenta, ini = performance.now();
  const paso = now => {
    if (!cuenta.isConnected) return;
    const x = Math.min(1, (now - ini) / 1800);
    cuenta.textContent = Math.round(fin * (1 - Math.pow(1 - x, 3))).toLocaleString("es-CO");
    if (x < 1) requestAnimationFrame(paso);
  };
  requestAnimationFrame(paso);
}

/* ---------- «Conocer beneficios» de Pro (pedido de Sanviv, 29/11/2026) ----------
   Nadie sube a Pro si no ve lo que gana: se muestra con un ejemplo animado qué
   hace la IA y DÓNDE lo verá en el panel (réplicas pequeñas de las pantallas
   reales). Los clientes son de ejemplo y lo dice. Maqueta aprobada:
   https://claude.ai/artifact/UEFtZkB1o4mJ3rtMwqagV3 */
const MINI_TABS = on => `<div class="bnmtabs">${["Mi día", "Comunidad", "Leads", "Seguimiento", "Ventas"]
  .map(t => `<span${t === on ? ` class="on"` : ""}>${t}</span>`).join("")}</div>`;
const NIVEL = (n, txt) => `<span class="bnprop bn${n}"><i></i>${txt}</span>`;
const PROPENSOS = [
  ["Andrea Gómez", "Dijo que paga el viernes", "alta", "Alta", 94],
  ["Carlos Restrepo", "Pidió el link de pago dos veces", "alta", "Alta", 88],
  ["Paola Martínez", "Va a todas las operativas y pregunta por Oro", "media", "Media", 66],
  ["Luis Fernando Torres", "Interesado, pero espera su prima de diciembre", "media", "Media", 58],
  ["Diana Ríos", "Respondió con interés al último masivo", "media", "Media", 47],
];

function pantallaBeneficios() {
  const p = PLANES.pro;
  return `<div class="apben" id="apBen">
    <div class="bntop"><button class="aplink" id="apBenVolver">‹ Volver a los planes</button>
      <button class="bnrep" id="apBenRep">↻ Ver de nuevo</button></div>
    <header><h3 class="bnh1">Con <em>Pro</em>, la IA te dice a quién escribir y qué decirle</h3>
      <p class="bnsub">Cada noche lee tus chats de WhatsApp, también los audios, y te deja listo el día siguiente en <b>Mi día</b>, tu guía diaria, que solo tiene Pro. <span class="bnej">Los clientes de este ejemplo son ficticios.</span></p></header>

    <section class="bnsec">
      <div class="bneti">Resumen de cada cliente</div>
      <h4>De una conversación larga a qué necesita y qué hacer</h4>
      <div class="bnflujo">
        <div class="bnchat">
          <small>Chat con Andrea · ayer</small>
          <div class="bnbur" style="animation-delay:.1s">Hola Andrea, ¿cómo te fue en la clase de anoche?</div>
          <div class="bnbur yo" style="animation-delay:.5s">Me encantó 🙌 pero no sé si me dé el tiempo, trabajo todo el día</div>
          <div class="bnbur yo bnaudio" style="animation-delay:.9s"><span>▶</span><span class="bnonda" aria-hidden="true">${[6, 12, 9, 14, 7, 11, 5].map(h => `<i style="height:${h}px"></i>`).join("")}</span><span>0:42</span></div>
          <div class="bnbur yo bntrans" style="animation-delay:1.1s">«…¿cuánto vale la membresía? el viernes me pagan y quisiera arrancar…»</div>
        </div>
        <div class="bnflecha">↓ <b>La IA lo resume</b></div>
        <div class="bnia">
          <div class="bncli"><b>Andrea Gómez</b><span class="bnchip">VIP · 34 días en Nexus</span></div>
          <div class="bncampo"><span>Necesita</span><p data-escribe>Ingresos extra sin dejar su trabajo. Le preocupa no tener tiempo para operar.</p></div>
          <div class="bncampo"><span>Qué hacer</span><p data-escribe>Llámala el jueves después de las 6 p. m., muéstrale la operativa corta y cierra con el pago del viernes.</p></div>
          <div class="bncampo"><span>Propensión a comprar</span><p>${NIVEL("alta", "Alta")} · <span data-escribe>preguntó el valor y dijo que paga el viernes.</span></p></div>
        </div>
      </div>
      <div class="bndonde">
        <div class="bnruta"><span class="bnpin">📍 Dónde lo ves:</span><b>Comunidad</b><span>›</span><b>Tabla</b><span>· y en el perfil de cada cliente</span></div>
        <div class="bnmini">${MINI_TABS("Comunidad")}
          <div class="bnmbody bnmwrap"><table class="bnmtbl"><thead><tr><th>Cliente</th><th class="hl">Propensión</th><th>Días</th><th class="hl">Necesidad</th><th class="hl">Recomendación de venta</th></tr></thead>
            <tbody><tr><td><b>Andrea Gómez</b></td><td class="hl">${NIVEL("alta", "Alta")}</td><td>34</td><td class="hl">Ingresos extra sin dejar su trabajo…</td><td class="hl">Llámala el jueves después de las 6 p. m.…</td></tr>
            <tr><td><b>Paola Martínez</b></td><td class="hl">${NIVEL("media", "Media")}</td><td>81</td><td class="hl">Quiere subir a Oro…</td><td class="hl">Invítala a la presentación de Oro…</td></tr></tbody></table></div>
        </div>
        <p class="bnnota">Puedes corregir lo que dice la IA en la misma celda.</p>
      </div>
    </section>

    <section class="bnsec">
      <div class="bneti">Lista de propensos</div>
      <h4>Tus clientes más propensos a comprar, en orden</h4>
      <p class="bnnota">Empiezas el día sabiendo a quién cerrar primero.</p>
      <ol class="bnlista">${PROPENSOS.map(([n, por, k, t, w], i) => `
        <li style="animation-delay:${(.1 + i * .15).toFixed(2)}s"><span class="bnpos">${i + 1}</span><div><div class="bnnom">${n}</div><div class="bnpor">${por}</div></div>${NIVEL(k, t)}
          <div class="bnbarra"><i style="--w:${w}%;animation-delay:${(.3 + i * .15).toFixed(2)}s"></i></div></li>`).join("")}</ol>
      <div class="bndonde">
        <div class="bnruta"><span class="bnpin">📍 Dónde lo ves:</span><b>Mi día</b><span>›</span><b>Cerrar</b><span>· las 5 primeras, y la lista completa en la Tabla de Comunidad</span></div>
        <div class="bnmini">${MINI_TABS("Mi día")}
          <div class="bnmbody"><div class="bnpills"><span>En la mira 3/5</span><span>HighLevel 2/4</span><span>Ventas 1/2</span><span class="on">Cerrar 0/5</span><span>Clase</span></div>
            <div class="bnhero"><span class="bnav">AG</span><div><b>Andrea Gómez</b> ${NIVEL("alta", "Alta")}<br><span class="bnmut">Qué hacer: llámala el jueves después de las 6 p. m.</span></div>
              <div class="bnacc"><span class="pri">Abrir chat</span><span>Llamar</span><span>Nivel ▾</span></div></div></div>
        </div>
      </div>
    </section>

    <section class="bnsec">
      <div class="bneti">Tu CRM conectado</div>
      <h4>Tus leads de HighLevel llegan solos</h4>
      <p class="bnnota">Conectas tu CRM una vez. Cada lead que te asignen aparece de inmediato en Mi día para que lo llames primero, y queda guardado en Leads.</p>
      <div class="bncrmflujo">
        <div class="bncrm"><small>HighLevel · contacto asignado a ti</small><b>Jhon Pérez</b><span>+57 318 550 6790</span></div>
        <div class="bnviaje" aria-hidden="true">➜</div>
        <div class="bncrm bndest"><small>Mi día · Ahora</small><div class="bnllega" style="animation-delay:.6s"><b>Jhon Pérez</b><span class="bnnuevo">Nuevo</span><br><span class="bnmut">Llegó hace 1 min · llámalo</span></div></div>
      </div>
      <div class="bndonde">
        <div class="bnruta"><span class="bnpin">📍 Dónde lo conectas:</span><b>Mi día</b><span>›</span><b>HighLevel</b><span>›</span><b>Conectar HighLevel</b></div>
        <div class="bnmini">${MINI_TABS("Mi día")}
          <div class="bnmbody"><div class="bnpills"><span>En la mira</span><span class="on">HighLevel</span><span>Ventas</span><span>Cerrar</span><span>Clase</span></div>
            <span class="bnbtnc">Conectar HighLevel</span>
            <span class="bnmut">Te damos tu enlace privado y los pasos para pegarlo en un workflow de HighLevel.</span></div>
        </div>
      </div>
    </section>

    <section class="bnsec">
      <div class="bneti">Sin tope diario</div>
      <h4>Escribe a todos los que necesites</h4>
      <div class="bntopes">
        <div class="bntp"><small>Esencial</small><b>500</b><span>al día</span></div>
        <div class="bntp pro"><small>Pro</small><b data-cuenta="45000">45.000</b><span>al mes, sin tope diario</span></div>
      </div>
    </section>

    <button class="btn-oro apgrande" id="apBenElegir">Elegir Pro · ${pesos(p.monto)} / mes</button>
    <p class="apletra">Los resúmenes se actualizan cada noche con tus chats de WhatsApp. No se garantiza que tu WhatsApp nunca sea bloqueado ni restringido: depende del buen uso de la herramienta.</p>
  </div>`;
}

// Animación de escritura y conteo. Los timers se guardan para cortarlos al
// cambiar de paso o cerrar: si no, seguirían escribiendo sobre nodos viejos.
let benTimers = [];
const pararBeneficios = () => { benTimers.forEach(clearTimeout); benTimers = []; };
function animarBeneficios(reiniciar = false) {
  pararBeneficios();
  const raiz = $("apBen");
  if (!raiz || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (reiniciar) raiz.querySelectorAll(".bnbur,.bnlista li,.bnbarra i,.bnia,.bnllega").forEach(el => {
    el.style.animationName = "none"; void el.offsetWidth; el.style.animationName = "";
  });
  let t = 1500;
  raiz.querySelectorAll("[data-escribe]").forEach(el => {
    const txt = el.dataset.txt ??= el.textContent;
    el.textContent = "";
    benTimers.push(setTimeout(() => el.classList.add("bncursor"), t));
    [...txt].forEach((ch, i) => benTimers.push(setTimeout(() => { el.textContent += ch; }, t + i * 22)));
    t += txt.length * 22 + 250;
    benTimers.push(setTimeout(() => el.classList.remove("bncursor"), t));
  });
  const cuenta = raiz.querySelector("[data-cuenta]"), fin = +cuenta.dataset.cuenta, ini = performance.now();
  const paso = now => {
    if (!cuenta.isConnected) return;
    const x = Math.min(1, (now - ini) / 1800);
    cuenta.textContent = Math.round(fin * (1 - Math.pow(1 - x, 3))).toLocaleString("es-CO");
    if (x < 1) requestAnimationFrame(paso);
  };
  requestAnimationFrame(paso);
}

let ultimaApertura = false;  // porEnvio de la ventana abierta, para repintarla igual

// `desde`: «planes» para saltar la explicación (p. ej. desde el tope de masivo).
export async function abrirAporte(porEnvio = false, desde = "inicio") {
  ultimaApertura = porEnvio;
  paso = desde; avisoPrueba = false;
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
    : paso === "beneficios" ? pantallaBeneficios()
    : paso === "prueba_ok" ? pantallaPruebaOk()
    : paso === "medio" ? pantallaMedio()
    : paso === "transfer" ? pantallaTransfer()
    : pantallaInicio(ctx);
  // En los pasos el botón principal es el del paso; «Cerrar» queda discreto.
  const enPasos = !espera;
  $("aporteOk").textContent = espera ? "Entendido" : paso === "inicio" ? "Ahora no" : "Cerrar";
  $("aporteOk").classList.toggle("apcerrar", enPasos);
  const on = (id, f) => { const b = $(id); if (b && !b.disabled) b.onclick = f; };
  on("apIrPlanes", () => irA("planes"));
  document.querySelectorAll(".apelegir").forEach(b => b.onclick = () => { avisoPrueba = false; planElegido = b.dataset.plan; irA("medio"); });
  on("apCambiarPlan", () => irA("planes"));
  on("apBeneficios", () => irA("beneficios"));
  on("apProbar", probarPro);
  on("apBenVolver", () => irA("planes"));
  on("apBenRep", () => animarBeneficios(true));
  on("apBenElegir", () => { planElegido = "pro"; irA("medio"); });
  if (!espera && paso === "beneficios") animarBeneficios(); else pararBeneficios();
  on("apTransfer", () => irA("transfer"));
  on("apTarjeta", () => window.open(PAGO.linkTarjeta, "_blank", "noopener"));
  on("apAvisar", avisarAporte);
  on("apCopiar", async () => {
    try { await navigator.clipboard.writeText(PAGO.llave); toast("✓ Llave copiada"); }
    catch { toast("Mantén presionada la llave para copiarla"); }
  });
}

$("aporteOk").onclick = () => { pararBeneficios(); $("aporteOverlay").classList.remove("open"); };
$("btnAporte").onclick = () => abrirAporte(false);
$("planInd").onclick = () => abrirAporte(false, "planes");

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
  import("./ui.js").then(m => m.render()).catch(() => {});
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
