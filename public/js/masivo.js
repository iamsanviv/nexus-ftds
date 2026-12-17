// Compositor de mensajes masivos (libres, no atados a una actividad).
// Cada persona recibe un texto ya resuelto: {nombre} + snippets {a|b|c} para
// que no llegue idéntico (más seguro). Crea una "campaña" y N mensajes en cola.
import { SB } from "./supabase.js";
import { formatoWa } from "./formatowa.js";
import { state, $, esc, toast, norm, normBusqueda, resolverSnippets,
  esInactivo, esLead, nombreMotivo, motivoCorto, BROKERS, insigniasBroker,
  MAX_ADJUNTO_MB, ACCEPT_ADJUNTO, validarAdjunto, mensajeErrorAdjunto,
  componerMensaje, horaDeCliente, etiquetaZona, todos, cuandoParte,
  asistioEseDia, fechaCO, fmtF, recortar } from "./state.js";
import { subirImagenMensaje, subirAudioMensaje, guardarHistorialSegmento, cargarCola, simularCupo, avisoCupo } from "./data.js";
import { canalVinculado } from "./canal.js";
import { exigirAporte, manejarErrorEnvio, cupoMasivo, avisarCupo } from "./aporte.js";
import { crearBurbujas } from "./burbujas.js";
import { esAudioUrl, iniciarGrabacion, fmtSeg } from "./grabadora.js";
import { porBajar } from "./crm.js";
import { fechaFila, fechaFilaHTML, filtroLlegada, enRangoLleg } from "./leads.js";
import { temperaturaInvitado, TEMP_NOM } from "./temperatura.js";
import { asegurarEntrantes } from "./entrantes.js";
import { CLAVE_SALUDO, PAUSA_SEG, claveDe, saludoDe, cargarBiblioteca, deBiblioteca, trozoPara,
  medirUrl, datosUnion, guardarNombre, reproducir, detenerPrevia } from "./audionombre.js";

const MEMS = ["Beca", "VIP", "Platino", "Oro", "Lead"];
let masSel = new Set();     // ids seleccionados
let masFiltro = "todos";    // filtro de membresía
let masBroker = "todos";    // filtro por broker del FTD (eje aparte del anterior)
let masSrv = "";            // servicio del catálogo por el que se filtra ("" = ninguno)
let masSrvModo = "no";      // "no" = aún no asistió · "si" = ya asistió
let masLleg = null;         // rango del filtro «Llegó» (leads.js)
let masTemp = "todos";      // filtro de temperatura: todos | caliente | tibio | frio
let masMas = false;         // ¿desplegados los filtros secundarios (broker, servicio, llegó)?
let masImg = null;          // URL del adjunto subido (imagen o video), o null
let masImgTipo = null;      // "imagen" | "video" — para la vista previa y el nombre de la campaña

let masCuando = "ahora";    // ahora | prog
// ¿Se muestran las personas inactivas? Apagado SIEMPRE al abrir: incluirlas es
// una decisión deliberada de esta tanda (una reactivación), no una preferencia
// que se queda pegada de la vez pasada.
let masIncInact = false;
let segmentos = [];         // segmentos guardados
let asistidas = [];         // [{ nombre, ids }] asistentes de mis actividades recientes (ver cargarAsistidas)
let masCola = null;         // cola del agente para prever el cupo; null mientras carga
let enviando = false;       // un envío en curso: ver enviar()
// Nota de voz que sale con el nombre de cada persona al inicio (una sola por
// envío). Por URL, como «Solo yo»: viaja con la burbuja al reordenar.
let masNombreUrl = null;
let grabNom = null;         // { clave, etiqueta, g, seg } mientras se graba un nombre
let previaNom = "";         // id del cliente elegido en «Escuchar cómo le llega a»
// Primera etapa (decisión de Sanviv, 17/12/2026): solo el administrador.
const puedeNombre = () => state.me?.role === "admin";

// Mensajes 2..4. Mismo contrato de serie que el seguimiento a leads
// (envioleads.js) y la invitación en serie: `cuandoParte()` decide el orden y
// el worker pone la pausa natural. `partes` vacío = masivo de un solo mensaje,
// que sale exactamente como antes.
const MAX_PARTES = 3;
let masSerie = { modo: "usuario", espera_min: 0, escalona: false, partes: [] };
const esVideo = u => /\.(mp4|mov)(\?|$)/i.test(u || "");

const primerNombre = n => (n || "").trim().split(/\s+/)[0];
// resolverSnippets vive en state.js (lo comparten masivo y las actividades).
// Un masivo no cuelga de ninguna actividad, así que la hora la pone el agente:
// escribe {hora} en el texto y elige a qué hora se refiere. A partir de ahí cada
// persona con desfase en su perfil la recibe convertida a la suya, igual que en
// las invitaciones.
//
// `tzOff` nulo (casi todo el mundo) = la hora sale tal cual y {zona} se va
// vacía, así que el mensaje se lee igual que antes de existir esta función.
const usaHora = t => /\{hora\}|\{zona\}/.test(t || "");
// La hora de referencia es una sola para toda la serie: se pide si CUALQUIER
// mensaje la menciona, no solo el primero.
const serieUsaHora = () =>
  usaHora($("masTexto").value) || masSerie.partes.some(p => usaHora(p.texto));

// La fecha es la del ENVÍO, no la de hoy: si la campaña está programada para
// mañana, «a las 7» es la de mañana. Solo importa para convertir husos, porque
// del instante solo se imprime la hora.
function instanteReferencia() {
  const hhmm = $("masHoraRef").value;
  if (!hhmm) return null;
  const fecha = (masCuando === "prog" && $("masFecha").value)
    ? $("masFecha").value
    : new Date().toISOString().slice(0, 10);
  const d = new Date(`${fecha}T${hhmm}:00`);   // hora local = Colombia
  return isNaN(d) ? null : d.toISOString();
}

// `crudo` es solo para la vista previa: mientras no haya hora elegida se deja
// el token a la vista. Vaciarlo dejaba «a las **», que se puede confundir con
// el resultado final; unas llaves se leen como «esto todavía no está puesto».
// Mismo orden que en las plantillas de actividad: etiquetas y luego variantes.
const resolverMensaje = (tpl, nombre, iso, tzOff, crudo = false) =>
  componerMensaje(tpl, {
    nombre: primerNombre(nombre),
    hora: iso ? horaDeCliente(iso, tzOff) : (crudo ? "{hora}" : ""),
    zona: iso ? etiquetaZona(tzOff) : (crudo ? "{zona}" : ""),
  });

// Solo los clientes PROPIOS. Un director ve los de sus agentes para
// supervisar, pero un masivo saldría desde SU WhatsApp a gente que agregó otro:
// cada quien le escribe a los suyos.
// CUELLO 2 de 2. Igual que `mios()` en seguimiento.js: los cinco usos de
// `pool()` —lista, segmentos, filtros, conteo y el envío final— pasan por aquí,
// así que las personas inactivas se tratan en un solo punto.
//
// Acá, y a diferencia de las actividades, las inactivas SE PUEDEN incluir a
// propósito: un masivo de reactivación es justo el mensaje que tiene sentido
// mandarle a quien se enfrió. Pero solo si se pide en esta tanda.
// Un lead de HighLevel que no ha bajado a WhatsApp no recibe envíos automáticos:
// no te ha escrito por WhatsApp y su seguimiento es desde el CRM (crm.js).
const esDestinatario = (c, incInact = false) =>
  c.tel && c.owner_id === state.me.id && (incInact || !esInactivo(c)) && !porBajar(c);
export const destinatariosMasivo = (incInact = false) => state.clientes.filter(c => esDestinatario(c, incInact));
// El botón «Enviar seguimiento» de UN lead (tarjeta, «Hoy», Perfil) solo se
// muestra si ese lead entraría en el modal: el modal marca al lead únicamente
// si está en este universo, y un botón que abre el modal sin marcar a nadie engaña.
export const recibeSegLead = c => esLead(c) && esDestinatario(c);
// El seguimiento de leads (envioleads.js) usa este MISMO filtro: es un masivo a
// leads, no una tercera vía de envío.
const pool = () => destinatariosMasivo(masIncInact);

/* ---------- render ---------- */
// Vista previa del mensaje ya resuelto: con etiquetas y variantes {a|b|c}, lo
// que se escribe no es lo que llega, así que se muestra el resultado real.
function renderPrev() {
  const t = $("masTexto").value.trim();
  // El campo de hora solo se muestra si el texto la menciona.
  $("masHoraRow").classList.toggle("hidden", !serieUsaHora());
  $("masPrevBox").classList.toggle("hidden", !t);
  // La previa usa una persona SIN desfase, que es el caso de casi todos: así
  // muestra el texto que verá la mayoría. Por eso {zona} sale vacía acá.
  $("masPrev").innerHTML = t
    ? formatoWa(resolverMensaje(t, "Ana Bermúdez", instanteReferencia(), null, true))
    : "";
}

/* ---------- temperatura ---------- */
// La misma regla que la lista de invitados (te escribió / asistió) para TODOS,
// leads incluidos: elección de Sanviv (3/11/2026). Un lead puede decir aquí
// otra temperatura que en Leads, que usa su embudo y contactos.
// `motivo` sale ya escapado para usarlo tal cual en HTML y en `title`.
function tempDe(c) {
  const r = temperaturaInvitado(c);
  return { t: r.t, motivo: esc(r.motivo) };
}
const TEMPS = [["caliente", "Calientes"], ["tibio", "Tibios"], ["frio", "Fríos"]];

function pintarTemp(lista) {
  const fila = $("masTempFila"), sel = $("masTemp");
  fila.classList.remove("hidden");
  const n = t => lista.filter(c => tempDe(c).t === t).length;
  sel.innerHTML = `<option value="todos">Todas</option>`
    + TEMPS.map(([v, l]) => `<option value="${v}">${l} (${n(v)})</option>`).join("");
  sel.value = masTemp;
  sel.onchange = () => { masTemp = sel.value; renderFiltros(); renderLista(); };
}

// ¿La persona ya fue invitada a alguna actividad? (tiene al menos un conf)
const yaInvitada = c => c.conf && Object.keys(c.conf).length > 0;

function renderFiltros() {
  const lista = pool();
  const presentes = MEMS.filter(m => lista.some(c => c.mem === m));
  const nInv = lista.filter(yaInvitada).length;
  const chips = [["todos", `Todos (${lista.length})`]]
    .concat(nInv ? [["invitadas", `Ya invitadas (${nInv})`]] : [])
    .concat(presentes.map(m => [m, `${m} (${lista.filter(c => c.mem === m).length})`]));
  $("masFiltros").innerHTML = chips.map(([v, l]) =>
    `<button class="pill ${masFiltro === v ? "on" : ""}" data-fmem="${v}">${l}</button>`).join("");
  $("masFiltros").querySelectorAll("[data-fmem]").forEach(b => b.onclick = () => { masFiltro = b.dataset.fmem; renderFiltros(); renderLista(); });
  pintarTemp(lista);
  pintarBrokers(lista);
  pintarServicios();
  filtroLlegada($("masLlegFila"), masLleg, r => { masLleg = r; renderFiltros(); renderLista(); });
  // «Más filtros» va PRIMERO en la fila, como en Comunidad (en celular las
  // píldoras se desplazan de lado). Dice cuántos ejes plegados están activos:
  // un filtro escondido nunca debe recortar la lista sin que se note.
  const nMas = [masBroker !== "todos", !!masSrv, !!masLleg].filter(Boolean).length;
  $("masFiltrosMas").classList.toggle("hidden", !masMas);
  $("masFiltros").insertAdjacentHTML("afterbegin",
    `<button class="pill masfiltros ${masMas ? "abierto" : ""} ${nMas ? "on" : ""}" id="masBtnMas" aria-expanded="${masMas}">`
    + `${masMas ? "▴" : "▾"} Más filtros${nMas ? ` · ${nMas}` : ""}</button>`);
  $("masBtnMas").onclick = () => { masMas = !masMas; renderFiltros(); };
}

// Servicio: reemplaza a la antigua pestaña «Servicios», cuyo único uso vivo era
// ver quién asistió o no a un servicio. Va aquí porque ese «quién no ha ido» es
// justo a quien se le escribe. La asistencia la marca Seguimiento en `acc`.
function pintarServicios() {
  const fila = $("masSrvFila");
  if (!fila) return;
  const grupos = state.catalogo.filter(g => g.items.length);
  fila.classList.toggle("hidden", !grupos.length);
  // Un servicio borrado del catálogo no puede quedar filtrando escondido.
  if (!todos().some(s => s.id === masSrv)) masSrv = "";
  const sel = $("masSrv"), modo = $("masSrvModo");
  sel.innerHTML = `<option value="">Todos los servicios</option>` + grupos.map(g =>
    `<optgroup label="${esc(g.g)}">` + g.items.map(s =>
      `<option value="${s.id}">${esc(s.n)}</option>`).join("")
    + `</optgroup>`).join("");
  sel.value = masSrv;
  modo.value = masSrvModo;
  modo.classList.toggle("hidden", !masSrv);
  sel.onchange = () => { masSrv = sel.value; pintarServicios(); renderLista(); };
  modo.onchange = () => { masSrvModo = modo.value; renderLista(); };
}

// Broker: eje APARTE de la membresía, y por eso desplegable y no una píldora más
// en la misma fila —ahí se leería como otra opción excluyente del mismo grupo—.
// Solo lista los brokers presentes, igual que los chips.
function pintarBrokers(lista) {
  const fila = $("masBrkFila");
  if (!fila) return;
  const presentes = BROKERS.filter(b => lista.some(c => c.ftds?.[b.id]));
  fila.classList.toggle("hidden", !presentes.length);
  if (!presentes.length) {
    // Sin brokers que distinguir, un filtro activo y escondido recortaría la
    // lista sin que nada lo explique.
    masBroker = "todos";
    return;
  }
  const sel = $("masBrk");
  sel.innerHTML = `<option value="todos">Todos los brokers</option>`
    + presentes.map(b => `<option value="${b.id}">${esc(b.n)} (${lista.filter(c => c.ftds?.[b.id]).length})</option>`).join("");
  // Si el broker elegido ya no está en la lista, el <select> no lo encontraría y
  // quedaría mostrando otra cosa distinta de lo que filtra.
  if (!presentes.some(b => b.id === masBroker)) masBroker = "todos";
  sel.value = masBroker;
  sel.onchange = () => { masBroker = sel.value; renderLista(); };
}

// Lee los ids de un segmento sin importar el formato: masivo guarda
// { ids:[...] }; el flujo de seguimiento por actividad guarda
// { tipo, cliente_ids:[...] }. Se aceptan ambos.
const idsDeSegmento = s => (s?.definicion?.ids) || (s?.definicion?.cliente_ids) || [];

function renderSegs() {
  if (!segmentos.length && !asistidas.length) {
    $("masSegs").innerHTML = `<span class="segselcount">Sin segmentos guardados</span>`;
    return;
  }
  const guardados = segmentos.filter(s => s.definicion?.tipo !== "historial");
  const historial = segmentos.filter(s => s.definicion?.tipo === "historial");
  const chip = (s, hist) =>
    `<button class="pill segchip ${hist ? "hist" : ""}" data-seg="${s.id}">${hist ? "" : "◆ "}${esc(s.nombre)} · ${idsDeSegmento(s).length}</button>`;
  // Plegados, por lo mismo que en Seguimiento: ocupaban más que la lista de
  // destinatarios, que es lo que de verdad se viene a mirar acá.
  $("masSegs").innerHTML =
    guardados.map(s => chip(s, false)).join("") +
    (asistidas.length ? `<details class="segacc">
      <summary>Asistieron · últimos ${DIAS_ASISTIDAS} días<span class="pcn">${asistidas.length}</span></summary>
      <div class="segaccbody">${asistidas.map((g, i) =>
        `<button class="pill segchip hist" data-asis="${i}">${esc(g.nombre)} · ${g.ids.length}</button>`).join("")}</div>
    </details>` : "") +
    (historial.length ? `<details class="segacc">
      <summary>Invitados recientes<span class="pcn">${historial.length}</span></summary>
      <div class="segaccbody">${historial.map(s => chip(s, true)).join("")}</div>
    </details>` : "");
  $("masSegs").querySelectorAll("[data-seg]").forEach(b => b.onclick = () => {
    const s = segmentos.find(x => x.id === b.dataset.seg);
    aplicarSeleccion(idsDeSegmento(s), s.nombre);
  });
  $("masSegs").querySelectorAll("[data-asis]").forEach(b => b.onclick = () => {
    const g = asistidas[+b.dataset.asis];
    aplicarSeleccion(g.ids, g.nombre);
  });
}

// Reemplaza la selección por esas personas, siempre a la vista: se limpian los
// filtros para que nadie quede marcado y escondido (DP-001), y se dice cuántas
// quedaron y cuántas no aplican (sin teléfono, inactivas, de otro agente…).
function aplicarSeleccion(ids, nombre) {
  const enPool = new Set(pool().map(c => c.id));
  masSel = new Set(ids.filter(id => enPool.has(id)));
  masFiltro = "todos"; masBroker = "todos"; masSrv = ""; masSrvModo = "no"; masLleg = null; masTemp = "todos";
  $("masBuscar").value = ""; $("masBuscarX").classList.add("hidden");
  renderFiltros(); renderLista();
  const omit = ids.length - masSel.size;
  toast(omit > 0
    ? `«${nombre}»: ${masSel.size} seleccionados · ${omit} ya no aplican`
    : `«${nombre}»: ${masSel.size} seleccionados`);
}

// Asistentes de MIS actividades recientes que ya empezaron, una entrada por
// actividad y fecha. Se calcula al abrir y no se guarda en `segmentos`: la
// asistencia se sigue marcando a mano después de la clase, y una copia guardada
// se quedaría sin quienes se marcaron tarde. Solo seguimientos propios: a quien
// invitó otro agente no se le escribe desde mi WhatsApp.
const DIAS_ASISTIDAS = 7;
async function cargarAsistidas() {
  const ahora = Date.now();
  const desde = new Date(ahora - (DIAS_ASISTIDAS + 1) * 86400000).toISOString();
  const { data, error } = await SB.from("seguimientos")
    .select("cliente_id, created_at, clic_en, actividad_id, actividades(id, nombre, inicio, servicio_id)")
    .eq("owner_id", state.me.id).neq("estado", "cancelado")
    .not("actividad_id", "is", null).gte("inicio", desde)
    .limit(5000);
  if (error) { asistidas = []; return; }
  const porAct = new Map();
  for (const s of data || []) {
    const a = s.actividades;
    if (!a) continue;
    const t = new Date(a.inicio).getTime();
    // `inicio` de la actividad, no el copiado en el seguimiento: si se
    // reprogramó, manda el vigente.
    if (t > ahora || t < ahora - DIAS_ASISTIDAS * 86400000) continue;
    const c = state.clientes.find(x => x.id === s.cliente_id);
    if (!asistioEseDia(s, c, a)) continue;
    const g = porAct.get(a.id) || { a, ids: new Set() };
    g.ids.add(s.cliente_id);
    porAct.set(a.id, g);
  }
  asistidas = [...porAct.values()]
    .sort((x, y) => new Date(y.a.inicio) - new Date(x.a.inicio))
    .map(g => ({ nombre: nombreAsistidos(g.a), ids: [...g.ids] }));
}
const nombreAsistidos = a => `${a.nombre} ${fmtF(fechaCO(new Date(a.inicio)))}`;

// Entrada desde «Quiénes entraron»: abre el masivo con los asistentes de esa
// actividad ya marcados (elección de Sanviv, 2/11/2026). Los ids los calcula el
// panel con la misma regla (`asistioEseDia`).
export async function abrirConAsistentes(a, ids) {
  await abrir();
  aplicarSeleccion(ids, `Asistieron · ${nombreAsistidos(a)}`);
}

function visibles() {
  const q = normBusqueda($("masBuscar").value);
  return pool().filter(c => {
    const okMem = masFiltro === "todos" || (masFiltro === "invitadas" ? yaInvitada(c) : c.mem === masFiltro);
    const okBrk = masBroker === "todos" || !!c.ftds?.[masBroker];
    const okSrv = !masSrv || (!!c.acc?.[masSrv] === (masSrvModo === "si"));
    const okTemp = masTemp === "todos" || tempDe(c).t === masTemp;
    return okMem && okBrk && okSrv && okTemp && enRangoLleg(fechaFila(c), masLleg) && (!q || normBusqueda(c.nombre).includes(q));
  });
}

function renderLista() {
  const vis = visibles();
  $("masLista").innerHTML = vis.length
    ? vis.map(c => { const tp = tempDe(c); return `
        <label class="seg-row${esInactivo(c) ? " inact" : ""}">
          <input type="checkbox" data-cid="${c.id}" ${masSel.has(c.id) ? "checked" : ""}>
          <span class="badge b-${c.mem}">${c.mem}</span>${insigniasBroker(c)}
          <span class="nmtemp"><span class="nm">${esc(c.nombre)}</span><span class="segtemp ${tp.t}" title="${tp.motivo}"><b>${TEMP_NOM[tp.t]}</b> · ${tp.motivo}</span></span>
          ${fechaFilaHTML(c)}
          ${audioConNombre() ? saludoFila(c) : ""}
          ${esInactivo(c) ? `<span class="badge b-inact" title="${esc(nombreMotivo(c.inactivoMotivo))}">😴 ${esc(motivoCorto(c.inactivoMotivo))}</span>` : ""}
        </label>`; }).join("")
    : `<div class="naplica">Nadie en este filtro.</div>`;
  $("masLista").querySelectorAll("input[data-cid]").forEach(inp => inp.onchange = () => {
    inp.checked ? masSel.add(inp.dataset.cid) : masSel.delete(inp.dataset.cid);
    renderCount(); renderNombres();
  });
  // El lápiz vive dentro del <label>: sin preventDefault, tocarlo también
  // marcaría o desmarcaría a la persona.
  $("masLista").querySelectorAll("[data-saludo]").forEach(b => b.onclick = e => {
    e.preventDefault(); e.stopPropagation(); editarSaludo(b.dataset.saludo);
  });
  renderCount();
  // Marcar/desmarcar visibles también cambia qué nombres hacen falta.
  renderNombres();
}

// El interruptor de inactivas. Al APAGARLO hay que sacar de la selección a las
// que dejan de verse: si no, quedarían marcadas y contadas sin aparecer en
// pantalla, que es exactamente la selección invisible que ya costó una vez
// (DP-001). Se dice cuántas salieron; nunca se descarta gente en silencio.
function pintarIncInact() {
  const n = state.clientes.filter(c =>
    c.tel && c.owner_id === state.me.id && esInactivo(c)).length;
  const b = $("masIncInact");
  b.textContent = `😴 Incluir inactivas · ${n}`;
  b.classList.toggle("on", masIncInact);
  b.disabled = n === 0;
}

function alternarIncInact() {
  masIncInact = !masIncInact;
  if (!masIncInact) {
    const visibles = new Set(pool().map(c => c.id));
    const fuera = [...masSel].filter(id => !visibles.has(id));
    fuera.forEach(id => masSel.delete(id));
    if (fuera.length) toast(`${fuera.length} inactiva(s) salieron de la selección`);
  }
  pintarIncInact();
  renderFiltros(); renderLista();
}

function renderCount() {
  const total = pool().length;
  $("masCount").textContent = masSel.size ? `${masSel.size} de ${total}` : "";
  // La barra de acción de abajo repite la cifra: es lo último que se mira
  // antes de enviar, y ahí ya no se ve la lista. Si hay inactivas dentro, ahí
  // se dice: este masivo no tiene diálogo de confirmación, así que esta cifra
  // es la última oportunidad de notarlo.
  const inact = pool().filter(c => masSel.has(c.id) && esInactivo(c)).length;
  $("masFootN").textContent = masSel.size;
  const P = 1 + partesUtiles().length, fs = $("masFootSerie");
  fs.textContent = P > 1 ? `${P} mensajes a cada una` : "";
  fs.classList.toggle("hidden", P === 1);
  const fn = $("masFootNombre");
  if (fn) {
    const r = audioConNombre() ? resumenNombres() : null;
    fn.textContent = r ? `${r.con} con su nombre · ${r.sin} con el saludo sin nombre` : "";
    fn.classList.toggle("hidden", !r);
  }
  const av = $("masFootInact");
  if (av) {
    av.textContent = inact ? `incluye ${inact} inactiva${inact === 1 ? "" : "s"}` : "";
    av.classList.toggle("hidden", !inact);
  }
  $("masEnviar").disabled = enviando || masSel.size === 0;
  const cu = $("masFootCuota");
  if (cu) {
    const sim = simCupo();
    const nf = sim ? sim.fueraNuevas.size : 0, np = sim ? sim.fueraPrevias.length : 0;
    cu.textContent = !sim ? ""
      : nf ? `${nf} no saldrían: límite diario de ${sim.tope}` + (np ? ` · y ${np} ya programados tampoco` : "")
      : np ? `${np} ya programados dejarían de salir por el límite diario`
      : `hoy: ${sim.enviados} enviados + ${sim.enColaHoy} en cola` + (Number.isFinite(sim.tope) ? `, de ${sim.tope}` : "");
    cu.classList.toggle("alerta", nf > 0 || np > 0);
    cu.classList.toggle("hidden", !sim);
  }
}

// Momento de salida elegido; null si la fecha/hora programada aún no es válida.
function baseEnvio() {
  if (masCuando !== "prog") return Date.now();
  const f = $("masFecha").value, h = $("masHora").value;
  const t = f && h ? new Date(`${f}T${h}:00`).getTime() : NaN;
  return isNaN(t) ? null : t;
}

// Simula la tanda tal como se encolaría (mismos tiempos que `enviarSinCandado`)
// sobre la cola real del agente. Así el aviso vale también al programar para
// más tarde y cuenta lo que ya está en cola por delante.
function simCupo(sel = pool().filter(c => masSel.has(c.id))) {
  const base = baseEnvio();
  if (!masCola || base == null) return null;
  const partes = partesUtiles();
  const serie = partes.length ? { ...masSerie, partes } : null;
  const n = sel.length, nuevas = [];
  sel.forEach((c, i) => { for (let k = 0; k <= partes.length; k++) nuevas.push({
    t: cuandoParte(serie, base, i, k, n), tipo: k === 0 ? "masivo" : "masivo_parte", serie: `n:${i}`,
  }); });
  return simularCupo(masCola, nuevas);
}

// Resumen de "cuándo" en la barra de acción, para no tener que subir a mirar.
function renderCuando() {
  const f = $("masFecha").value, h = $("masHora").value;
  $("masFootCuando").textContent = masCuando === "prog"
    ? (f && h ? `Programado para el ${f.slice(8, 10)}/${f.slice(5, 7)} a las ${h}` : "Elige fecha y hora")
    : "Se envía ahora mismo";
  renderCount();
}

/* ---------- nota de voz ---------- */
// Graba con MediaRecorder (pausar/reanudar como WhatsApp). El blob se sube al
// enviar; el worker lo convierte a ogg/opus para que llegue como nota de voz.
let masAudio = null;        // { blob, ext } grabado y listo (o null)
let grab = null;            // controles de la grabación en curso (grabadora.js)

function audVista(v) {  // idle | live | done
  $("masAudIdle").classList.toggle("hidden", v !== "idle");
  $("masAudLive").classList.toggle("hidden", v !== "live");
  $("masAudDone").classList.toggle("hidden", v !== "done");
}

function limpiarAudio() {
  if ($("masAudPlayer").src) { URL.revokeObjectURL($("masAudPlayer").src); $("masAudPlayer").src = ""; }
  masAudio = null;
  audVista("idle");
}

// La grabación es la de grabadora.js: así el masivo también se recupera si el
// micrófono se corta y no guarda un trozo de 1 s como si fuera la nota.
async function audGrabar() {
  if (grab) return;
  $("masAudTimer").textContent = "0:00";
  $("masAudPause").textContent = "⏸ Pausar";
  try {
    const g = grab = await iniciarGrabacion((seg, pausada) => {
      $("masAudTimer").textContent = fmtSeg(seg);
      $("masAudPause").textContent = pausada ? "▶ Reanudar" : "⏸ Pausar";
    }, motivo => {
      if (grab !== g) return;
      grab = null; limpiarAudio();
      toast("⚠ " + motivo);
    });
  } catch (err) { grab = null; toast("⚠ " + err.message); return; }
  audVista("live");
}

async function audTerminar(guardarla) {
  const g = grab;
  if (!g) return;
  grab = null;
  let r = null;
  try { r = guardarla ? await g.terminar() : await g.descartar(); }
  catch (err) { toast("⚠ " + err.message); }
  if (!r) { limpiarAudio(); return; }
  masAudio = { blob: r.blob, ext: r.ext };
  $("masAudPlayer").src = URL.createObjectURL(r.blob);
  audVista("done");
}

/* ---------- imagen / video ---------- */
// Un solo adjunto a la vez: mismo campo `media_url` para los dos, y mostrar
// imagen Y video juntos no tendría cómo enviarse. `tipo` solo decide cuál de
// los dos elementos de previsualización se muestra.
function setImg(url, tipo) {
  masImg = url || null;
  masImgTipo = url ? tipo : null;
  const img = $("masImgPrev"), vid = $("masVidPrev"), del = $("masImgDel");
  img.classList.add("hidden"); vid.classList.add("hidden"); vid.pause?.();
  img.src = ""; vid.src = "";
  if (url && tipo === "video") { vid.src = url; vid.classList.remove("hidden"); del.classList.remove("hidden"); }
  // Una nota de voz viaja en el mismo `media_url`, pero esta vista previa (la
  // vieja, hoy oculta) no tiene cómo pintarla.
  else if (url && esAudioUrl(url)) { del.classList.remove("hidden"); }
  else if (url) { img.src = url; img.classList.remove("hidden"); del.classList.remove("hidden"); }
  else { del.classList.add("hidden"); }
}

/* ---------- mensajes 2..4 ---------- */
// Copia del editor de envioleads.js en lo que ve el agente (mismas tarjetas,
// mismas opciones), para que la serie se arme igual en los dos sitios.
function renderPartes() {
  const cont = $("masPartes");
  cont.innerHTML = masSerie.partes.map((x, i) => `
    <div class="seriep" data-i="${i}">
      <div class="seriehd"><b>Mensaje ${i + 2}</b>
        <button type="button" class="tbtn" data-quitar style="color:var(--bad)">Quitar</button></div>
      <textarea rows="3" data-txt maxlength="4000" placeholder="Texto del mensaje ${i + 2}… (opcional si adjuntas imagen o video)">${esc(x.texto)}</textarea>
      <div class="imgfield">
        ${x.media ? (esVideo(x.media) ? `<video class="imgprev" src="${esc(x.media)}" muted controls></video>`
                    : esAudioUrl(x.media) ? `<audio src="${esc(x.media)}" controls preload="none"></audio>`
                                      : `<img class="imgprev" src="${esc(x.media)}" alt="">`) : ""}
        <div class="imgbtns">
          <input type="file" data-file accept="${ACCEPT_ADJUNTO}" class="hidden">
          <button type="button" class="tbtn" data-pick>${x.media ? "Cambiar adjunto" : "Adjuntar imagen o video"}</button>
          ${x.media ? `<button type="button" class="tbtn" data-delmedia style="color:var(--bad)">Quitar adjunto</button>` : ""}
          <span class="imgestado" data-est></span>
        </div>
      </div>
      <div class="prevmsg" data-prev></div>
    </div>`).join("");

  const hay = masSerie.partes.length > 0;
  $("masParteAdd").classList.toggle("hidden", masSerie.partes.length >= MAX_PARTES);
  $("masM1Lbl").classList.toggle("hidden", !hay);
  $("masImgLbl").textContent = hay ? "Imagen o video del mensaje 1" : "Imagen o video";
  $("masOpts").classList.toggle("hidden", !hay);
  $("masModo").querySelectorAll("[data-modo]").forEach(b => b.classList.toggle("on", b.dataset.modo === masSerie.modo));
  const conMin = masSerie.espera_min > 0;
  $("masEsp").querySelectorAll("[data-esp]").forEach(b => b.classList.toggle("on", (b.dataset.esp === "min") === conMin));
  $("masMinWrap").classList.toggle("hidden", !conMin);
  if (conMin) $("masMin").value = masSerie.espera_min;
  // Escalonar entre personas solo tiene sentido en «por usuario» con minutos.
  $("masEscWrap").classList.toggle("hidden", !(masSerie.modo === "usuario" && conMin));
  $("masEsc").querySelectorAll("[data-esc]").forEach(b => b.classList.toggle("on", (b.dataset.esc === "1") === masSerie.escalona));

  cont.querySelectorAll(".seriep").forEach(el => {
    const i = +el.dataset.i, x = masSerie.partes[i];
    const txt = el.querySelector("[data-txt]"), pv = el.querySelector("[data-prev]");
    const pintarPrev = () => {
      pv.innerHTML = x.texto.trim()
        ? formatoWa(resolverMensaje(x.texto, "Ana Bermúdez", instanteReferencia(), null, true)) : "";
    };
    pintarPrev();
    txt.oninput = () => { x.texto = txt.value; pintarPrev(); renderPrev(); renderCount(); };
    el.querySelector("[data-quitar]").onclick = () => { masSerie.partes.splice(i, 1); renderPartes(); renderPrev(); renderCount(); };
    const file = el.querySelector("[data-file]"), est = el.querySelector("[data-est]");
    el.querySelector("[data-pick]").onclick = () => file.click();
    const del = el.querySelector("[data-delmedia]");
    if (del) del.onclick = () => { x.media = null; renderPartes(); };
    file.onchange = async () => {
      const f = file.files[0]; if (!f) return;
      const v = validarAdjunto(f);
      if (!v.ok) { est.textContent = "⚠ " + v.error; file.value = ""; return; }
      est.textContent = v.esVideo ? "Subiendo video…" : "Subiendo…";
      try { x.media = await subirImagenMensaje(f); renderPartes(); }
      catch (err) { est.textContent = "⚠ " + mensajeErrorAdjunto(err); file.value = ""; }
    };
  });
}

// Las partes que de verdad se envían: una tarjeta sin texto ni adjunto se
// descarta, igual que en el seguimiento a leads.
const partesUtiles = () => masSerie.partes
  .map(x => ({ texto: x.texto.trim(), media: x.media || null }))
  .filter(x => x.texto || x.media);

// El editor que se ve. No guarda nada: escribe en el mismo estado de siempre
// (`masTexto`, `masImg`, `masSerie.partes`), que es el que lee el envío. Una
// nota de voz es un mensaje con el audio en `media` y sin texto.
const burbujasMas = crearBurbujas("masChat", {
  leer: () => ({ texto: $("masTexto").value, media: masImg, partes: masSerie.partes }),
  previa: txt => resolverMensaje(txt, "Ana Bermúdez", instanteReferencia(), null, true),
  setTexto: v => { $("masTexto").value = v || ""; },
  setMedia: url => setImg(url, esVideo(url) ? "video" : "imagen"),
  setPartes: arr => { masSerie.partes = arr; renderPartes(); },
  cambio: () => { renderPrev(); renderCount(); renderLista(); },
  conNombre: {
    mostrar: puedeNombre,
    es: url => url === masNombreUrl,
    poner: (url, si) => { masNombreUrl = si ? url : (masNombreUrl === url ? null : masNombreUrl); },
  },
  // Regrabar la nota conserva «Con nombre».
  alGrabar: (url, vieja) => { if (vieja && vieja === masNombreUrl) masNombreUrl = url; },
  ayuda: `Etiquetas: <code>{nombre}</code> <code>{hora}</code> <code>{zona}</code>. Variantes al azar con <code>{Hola|Buenas|Qué tal}</code>.`,
});
const cerrarMasivo = () => {
  burbujasMas.reset(); cortarGrabNom(); detenerPrevia();
  $("masOverlay").classList.remove("open");
};

/* ---------- nota de voz con nombre ---------- */
// La nota marcada, solo si sigue en el envío (pudo quitarse o regrabarse).
function audioConNombre() {
  if (!puedeNombre() || !masNombreUrl) return null;
  return [masImg, ...masSerie.partes.map(p => p.media)].includes(masNombreUrl) ? masNombreUrl : null;
}

const seleccion = () => pool().filter(c => masSel.has(c.id));

function resumenNombres() {
  let con = 0, sin = 0;
  seleccion().forEach(c => { const k = claveDe(saludoDe(c)); (k && deBiblioteca(k)) ? con++ : sin++; });
  return { con, sin };
}

function saludoFila(c) {
  const s = saludoDe(c), k = claveDe(s), hay = k && deBiblioteca(k);
  return `<span class="salnom${hay ? "" : " f"}">${hay ? "Hola " + esc(s) + " ✓" : "saludo sin nombre"}
    <button type="button" class="salnomed" data-saludo="${c.id}" title="¿Cómo lo saludas?" aria-label="Cambiar cómo saludas a ${esc(c.nombre)}">✎</button></span>`;
}

async function editarSaludo(id) {
  const c = state.clientes.find(x => x.id === id);
  if (!c) return;
  const v = prompt(`¿Cómo saludas a ${c.nombre}?\n(el nombre que dirás en el audio; vacío = su primer nombre)`, saludoDe(c));
  if (v === null) return;
  const nuevo = v.trim() || null;
  const { error } = await SB.from("clientes").update({ saludo: nuevo }).eq("id", c.id);
  if (error) { toast("⚠ " + error.message); return; }
  c.saludo = nuevo;
  renderLista(); renderNombres();
}

function cortarGrabNom() {
  if (grabNom) { const g = grabNom.g; grabNom = null; g?.descartar(); }
}

async function grabarNom(clave, etiqueta) {
  if (grabNom) return;
  detenerPrevia();
  grabNom = { clave, etiqueta, g: null, seg: 0 };
  renderNombres();
  try {
    const yo = grabNom;
    yo.g = await iniciarGrabacion(seg => {
      if (grabNom !== yo) return;
      yo.seg = seg;
      const t = $("masNombres").querySelector("[data-nomtimer]");
      if (t) t.textContent = fmtSeg(seg);
    }, motivo => { if (grabNom === yo) { grabNom = null; renderNombres(); toast("⚠ " + motivo); } });
  } catch (err) { grabNom = null; renderNombres(); toast("⚠ " + err.message); }
}

async function terminarNom(guardar) {
  const yo = grabNom;
  if (!yo?.g) return;
  grabNom = null;
  if (!guardar) { yo.g.descartar(); renderNombres(); return; }
  let r = null;
  try { r = await yo.g.terminar(); } catch (err) { toast("⚠ " + err.message); }
  if (!r) { renderNombres(); return; }
  const est = $("masNombres").querySelector("[data-nomest]");
  if (est) est.textContent = "Guardando…";
  try {
    await guardarNombre(yo.clave, yo.etiqueta, r.blob, r.ext, subirAudioMensaje);
    toast(yo.clave === CLAVE_SALUDO ? "✓ Saludo guardado" : `✓ «${yo.etiqueta}» guardado`);
  } catch (err) { toast("⚠ " + err.message); }
  renderNombres(); renderLista();
}

async function escucharTrozo(clave, btn) {
  const t = deBiblioteca(clave);
  if (!t) return;
  btn.disabled = true;
  try { await reproducir([t], () => { btn.disabled = false; }); }
  catch (err) { btn.disabled = false; toast("⚠ No se pudo reproducir: " + err.message); }
}

async function escucharComoLlega(btn) {
  const url = audioConNombre();
  const c = seleccion().find(x => x.id === previaNom) || seleccion()[0];
  if (!url || !c) return;
  const t = trozoPara(c);
  if (!t) { toast("Primero graba el saludo sin nombre"); return; }
  btn.disabled = true;
  try {
    const g = await medirUrl(url);
    if (!g) throw new Error("la nota de voz no tiene voz suficiente");
    await reproducir([{ ...t, pausa: PAUSA_SEG }, { url, ini: g.ini, fin: g.fin, gan: g.gan }],
      () => { btn.disabled = false; });
  } catch (err) { btn.disabled = false; toast("⚠ No se pudo reproducir: " + err.message); }
}

function filaNom(clave, etiqueta, detalle) {
  const hay = deBiblioteca(clave), aqui = grabNom && grabNom.clave === clave;
  const acciones = aqui
    ? `<span class="recdot"></span><span class="audtimer" data-nomtimer>${fmtSeg(grabNom.seg)}</span>
       <button type="button" class="tbtn" data-nomno style="color:var(--bad)">✕</button>
       <button type="button" class="tbtn" data-nomok>✔ Listo</button>`
    : hay
      ? `<span class="nomok">✓</span><button type="button" class="tbtn" data-nomplay="${esc(clave)}" aria-label="Escuchar">▶</button>
         <button type="button" class="tbtn" data-nomrec="${esc(clave)}" data-et="${esc(etiqueta)}" ${grabNom ? "disabled" : ""}>Regrabar</button>`
      : `<button type="button" class="tbtn nomrec" data-nomrec="${esc(clave)}" data-et="${esc(etiqueta)}" ${grabNom ? "disabled" : ""}>● Grabar</button>`;
  return `<div class="nomfila"><span class="nomn">${esc(etiqueta)}</span>${detalle ? `<span class="nomc">${detalle}</span>` : ""}<span class="nomsp"></span>${acciones}</div>`;
}

function renderNombres() {
  const el = $("masNombres");
  if (!el) return;
  const url = audioConNombre();
  el.classList.toggle("hidden", !url);
  if (!url) { el.innerHTML = ""; cortarGrabNom(); return; }
  const sel = seleccion();
  const grupos = new Map();   // clave → { etiqueta, n }
  sel.forEach(c => {
    const s = saludoDe(c), k = claveDe(s);
    if (!k) return;
    const g = grupos.get(k) || { etiqueta: s, n: 0 };
    g.n++; grupos.set(k, g);
  });
  const lista = [...grupos.entries()]
    .sort((a, b) => (!!deBiblioteca(a[0]) - !!deBiblioteca(b[0])) || a[1].etiqueta.localeCompare(b[1].etiqueta, "es"));
  const faltan = lista.filter(([k]) => !deBiblioteca(k)).length;
  if (!sel.some(c => c.id === previaNom)) previaNom = sel[0]?.id || "";
  el.innerHTML = `
    <h4>🎙 El nombre va al inicio del audio</h4>
    <div class="nomtip">Graba solo el saludo, por ejemplo «Hola Jorge». Tu nota de voz debe empezar justo después del saludo. Cada nombre se graba una vez y queda guardado; el sistema le corta el silencio del inicio y del final.</div>
    <div class="nomsub">Saludo para quien no tiene nombre grabado</div>
    ${filaNom(CLAVE_SALUDO, deBiblioteca(CLAVE_SALUDO)?.etiqueta || "«Hola, ¿cómo estás?»", "")}
    <div class="nomsub">${!sel.length ? "Selecciona destinatarios para ver sus nombres"
      : faltan ? `Faltan ${faltan} de ${lista.length} nombre${lista.length === 1 ? "" : "s"} de este envío`
      : `Los ${lista.length} nombre${lista.length === 1 ? "" : "s"} de este envío están grabados`}</div>
    <div class="nomlista">${lista.map(([k, g]) => filaNom(k, g.etiqueta, `${g.n} persona${g.n === 1 ? "" : "s"}`)).join("")}</div>
    <span class="imgestado" data-nomest></span>
    ${sel.length ? `<div class="nomprev">🎧 Escuchar cómo le llega a
      <select data-nomsel>${sel.map(c => `<option value="${c.id}"${c.id === previaNom ? " selected" : ""}>${esc(c.nombre)}</option>`).join("")}</select>
      <button type="button" class="nomplay" data-nomprev aria-label="Escuchar">▶</button></div>` : ""}`;
  el.querySelectorAll("[data-nomrec]").forEach(b => b.onclick = () => grabarNom(b.dataset.nomrec,
    b.dataset.nomrec === CLAVE_SALUDO ? "«Hola, ¿cómo estás?»" : b.dataset.et));
  el.querySelectorAll("[data-nomplay]").forEach(b => b.onclick = () => escucharTrozo(b.dataset.nomplay, b));
  el.querySelector("[data-nomok]")?.addEventListener("click", () => terminarNom(true));
  el.querySelector("[data-nomno]")?.addEventListener("click", () => terminarNom(false));
  const s = el.querySelector("[data-nomsel]");
  if (s) s.onchange = () => { previaNom = s.value; };
  el.querySelector("[data-nomprev]")?.addEventListener("click", e => escucharComoLlega(e.currentTarget));
  renderCount();
}

/* ---------- abrir / enviar ---------- */
async function abrir() {
  masSel = new Set(); masFiltro = "todos"; masBroker = "todos"; masSrv = ""; masSrvModo = "no"; masLleg = null; masTemp = "todos";
  masCuando = "ahora"; masIncInact = false; masMas = false;
  masSerie = { modo: "usuario", espera_min: 0, escalona: false, partes: [] };
  $("masTexto").value = ""; $("masBuscar").value = ""; $("masBuscarX").classList.add("hidden");
  $("masHoraRef").value = ""; $("masHoraRow").classList.add("hidden");
  setImg(null, null); $("masImgEstado").textContent = ""; renderPrev();
  if (grab) { const g = grab; grab = null; g.descartar(); }
  masNombreUrl = null; previaNom = ""; cortarGrabNom(); detenerPrevia();
  if (puedeNombre()) cargarBiblioteca().then(() => { renderNombres(); renderLista(); })
    .catch(err => console.warn("audios_nombre:", err.message));
  limpiarAudio(); $("masAudEstado").textContent = "";
  renderPartes();
  burbujasMas.reset();
  $("masProgRow").classList.add("hidden");
  $("masCuandoSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.cuando === "ahora"));
  masCola = null;
  pintarIncInact(); renderFiltros(); renderLista(); renderCuando();
  $("masOverlay").classList.add("open");
  cargarCola().then(c => { masCola = c; renderCount(); }).catch(() => {});
  // La temperatura usa lo que te escribieron por WhatsApp: si llega después de
  // abrir, se repinta (la selección no cambia, solo lo que dice cada fila).
  asegurarEntrantes().then(nuevo => {
    if (nuevo && $("masOverlay").classList.contains("open")) { renderFiltros(); renderLista(); }
  });
  await cargarSegs();
}

// Estaba escrito dos veces, en línea, y ahora hace falta una tercera al enviar.
async function cargarSegs() {
  const [{ data }] = await Promise.all([
    SB.from("segmentos").select("id, nombre, definicion").order("created_at", { ascending: false }),
    cargarAsistidas().catch(() => { asistidas = []; }),
  ]);
  segmentos = data || [];
  renderSegs();
}

// El candado se toma ANTES del primer `await` (DP-010). El botón se
// deshabilitaba recién después de `canalVinculado()`, una consulta a la base:
// en ese rato un doble clic entraba dos veces. El 15/10/2026 eso encoló el
// mismo masivo dos veces, 161 ms aparte, y 25 personas lo recibieron doble.
async function enviar() {
  if (enviando) return;
  enviando = true;
  const btn = $("masEnviar");
  btn.disabled = true;
  try { await enviarSinCandado(btn); }
  catch (err) { if (!manejarErrorEnvio(err)) toast("⚠ " + err.message); }
  finally {
    enviando = false;
    // Literal y no lo que hubiera en el DOM: leerlo puede dejar «Enviando…»
    // pegado (DP-010).
    btn.textContent = "Enviar mensaje";
    renderCount();   // decide si el botón vuelve a estar habilitado
  }
}

async function enviarSinCandado(btn) {
  // Un masivo sale por el mismo WhatsApp del agente: sin canal vinculado no
  // se encola nada, porque serían decenas de mensajes fallidos.
  if (!(await exigirAporte())) return;
  if (!(await canalVinculado())) {
    toast("Vincula tu WhatsApp en «Más → Mi WhatsApp» para poder enviar");
    return;
  }
  const tpl = $("masTexto").value.trim();
  const partes = partesUtiles();
  if (burbujasMas.grabando() || !!grab) { toast("Termina la grabación primero (✔ Listo)"); return; }
  if (!tpl && !masImg && !masAudio) {
    toast(partes.length
      ? "El mensaje 1 está vacío: escríbelo o adjúntale algo"
      : "Escribe un mensaje, agrega una imagen o video, o graba una nota de voz");
    return;
  }
  if (masImg && masAudio) { toast("Adjunto y nota de voz a la vez no: quita uno de los dos"); return; }
  if (partes.some(x => /\{dia\}/.test(x.texto))) {
    toast("Los mensajes 2 a 4 no admiten {dia}: un masivo no cuelga de una actividad. Para la hora usa {hora}.");
    return;
  }
  const sel = pool().filter(c => masSel.has(c.id));
  if (!sel.length) { toast("No hay destinatarios seleccionados"); return; }

  // Nota con nombre: todo se resuelve ANTES de encolar. Nadie sale sin su
  // trozo (nombre o saludo genérico) ni con el de otra persona.
  const urlNombre = audioConNombre();
  let generalNom = null;
  if (urlNombre) {
    if (grabNom) { toast("Termina de grabar el nombre primero (✔ Listo)"); return; }
    try { await cargarBiblioteca(true); } catch (err) { toast("⚠ " + err.message); return; }
    if (sel.some(c => !trozoPara(c))) { toast("Graba el saludo sin nombre: hay personas sin nombre grabado"); return; }
    try { generalNom = await medirUrl(urlNombre); } catch { generalNom = null; }
    if (!generalNom) { toast("No se pudo medir la nota de voz con nombre. Vuelve a grabarla."); return; }
  }

  // Si el texto menciona la hora, tiene que haber una hora. Sin esto el mensaje
  // saldría con un hueco donde debía ir, y a nadie se le ocurriría revisarlo.
  if (serieUsaHora() && !$("masHoraRef").value) {
    toast("Escribiste {hora} en un mensaje: elige a qué hora te refieres");
    $("masHoraRef").focus();
    return;
  }

  let enviarEn = new Date();
  if (masCuando === "prog") {
    const f = $("masFecha").value, h = $("masHora").value;
    if (!f || !h) { toast("Falta la fecha o la hora"); return; }
    enviarEn = new Date(`${f}T${h}:00`);
    if (isNaN(enviarEn) || enviarEn <= new Date()) { toast("Programa una fecha futura"); return; }
  }

  // El masivo no pide confirmación de rutina, pero el tope diario sí la merece:
  // sin aviso, los que no caben se cancelan en silencio. Se relee la cola: lo
  // cargado al abrir puede tener minutos y otra pestaña pudo encolar algo.
  try { masCola = await cargarCola(); } catch { /* sin cola fresca, se usa la de la apertura */ }
  const avisoTope = masCola ? avisoCupo(simCupo(sel), sel.length) : "";
  if (avisoTope && !confirm(avisoTope.trim() + "\n\n¿Enviar de todos modos?")) return;
  // Tope mensual del plan Pro (45.000 al mes; sql 84).
  const cupo = await cupoMasivo(sel.length, enviarEn);
  if (!cupo.ok) return;

  // Un solo instante para toda la tanda: lo que cambia por persona es su
  // desfase, no la hora del evento.
  const isoRef = instanteReferencia();

  btn.textContent = "Enviando…";
  // La nota de voz se sube recién aquí (no al grabar): si el agente la
  // descarta y regraba tres veces, solo la definitiva llega al Storage.
  let media = masImg || null;
  if (masAudio) {
    $("masAudEstado").textContent = "Subiendo nota de voz…";
    media = await subirAudioMensaje(masAudio.blob, masAudio.ext);
    $("masAudEstado").textContent = "✓ Nota de voz lista";
  }

  const etiquetaAdjunto = (masAudio || esAudioUrl(media)) ? "Nota de voz" : masImgTipo === "video" ? "Video" : "Imagen";
  const { data: camp, error: e1 } = await SB.from("campanas").insert({
    nombre: recortar(tpl || etiquetaAdjunto, 60), texto: tpl || null, media_url: media,
    enviar_en: enviarEn.toISOString(), total: sel.length,
  }).select("id").single();
  if (e1) throw e1;

  // El mensaje 1 va como `masivo` (el tope diario lo frena) y del 2 al 4
  // como `masivo_parte` (el tope no los corta), igual que en el seguimiento
  // a leads. Si el 1 no sale, el trigger `mensajes_cancela_serie_lead`
  // cancela lo que sigue de esa persona: o le llega la serie o nada.
  const mensajes = [{ texto: tpl, media }, ...partes];
  const serie = partes.length
    ? { modo: masSerie.modo, espera_min: masSerie.espera_min, escalona: masSerie.escalona, partes } : null;
  const base = enviarEn.getTime(), n = sel.length;
  const rows = [];
  sel.forEach((c, i) => mensajes.forEach((m, k) => rows.push({
    campana_id: camp.id, tipo: k === 0 ? "masivo" : "masivo_parte",
    enviar_en: new Date(cuandoParte(serie, base, i, k, n)).toISOString(),
    telefono: c.tel,
    texto: m.texto ? resolverMensaje(m.texto, c.nombre, isoRef, c.tzOff) : null,
    media_url: m.media,
    ...(urlNombre && m.media === urlNombre ? { audio_nombre: datosUnion(trozoPara(c), generalNom) } : {}),
  })));
  // Las filas de una campaña se insertan juntas: si falla, no queda nadie
  // con la serie a medias.
  const { error: e2 } = await SB.from("mensajes_programados").insert(rows);
  if (e2) throw e2;

  // El historial también se alimenta desde acá. Antes solo lo escribía
  // Seguimiento, así que una selección armada en Masivo no se podía
  // reutilizar al programar una actividad — solo funcionaba al revés.
  // Se unifica por campaña: reenviar la misma campaña engorda esa entrada en
  // vez de crear otra.
  await guardarHistorialSegmento({
    clienteIds: sel.map(c => c.id),
    nombre: `✉ ${camp.nombre}`,
    clave: `cam:${camp.id}`,
  });
  await cargarSegs();

  toast(mensajes.length > 1
    ? `✓ ${mensajes.length} mensajes a ${n} persona(s) ${masCuando === "prog" ? "programados" : "en cola"} · salen en goteo`
    : `✓ ${n} mensaje(s) ${masCuando === "prog" ? "programado(s)" : "en cola"} · salen en goteo`);
  $("masOverlay").classList.remove("open");
  avisarCupo(cupo);
  // Que el envío aparezca de una vez en «Envíos masivos», donde se ve el
  // progreso y se puede cancelar. Se importa a demanda para no crear un ciclo
  // con seguimiento.js, que ya importa cosas de acá.
  import("./seguimiento.js").then(m => m.renderCampanas(true)).catch(() => {});
}

/* ---------- wiring ---------- */
$("segBtnMasivo").onclick = abrir;
// Cerrar también corta una grabación en curso: si no, el micrófono quedaría
// abierto detrás del panel cerrado.
$("masCerrar").onclick = cerrarMasivo;
$("masOverlay").onclick = e => { if (e.target.id === "masOverlay") cerrarMasivo(); };
$("masTexto").oninput = renderPrev;
$("masBuscar").oninput = () => {
  $("masBuscarX").classList.toggle("hidden", !$("masBuscar").value);
  renderLista();
};
$("masBuscarX").onclick = () => {
  $("masBuscar").value = "";
  $("masBuscarX").classList.add("hidden");
  renderLista();
  $("masBuscar").focus();
};
$("masIncInact").onclick = alternarIncInact;
$("masMarcar").onclick = () => { visibles().forEach(c => masSel.add(c.id)); renderLista(); };
$("masDesmarcar").onclick = () => { visibles().forEach(c => masSel.delete(c.id)); renderLista(); };

$("masCuandoSeg").querySelectorAll("button").forEach(b => b.onclick = () => {
  masCuando = b.dataset.cuando;
  $("masCuandoSeg").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
  $("masProgRow").classList.toggle("hidden", masCuando !== "prog");
  renderCuando();
});
$("masFecha").onchange = renderCuando;
$("masHora").onchange = renderCuando;

// El `accept` se toma de la MISMA constante que valida: escrito a mano en el
// HTML se desfasaba del validador y el formulario ofrecía algo que luego
// rechazaba.
$("masImgFile").accept = ACCEPT_ADJUNTO;
// La previa depende de la hora elegida y de la fecha de envío.
$("masHoraRef").oninput = () => { renderPrev(); renderPartes(); burbujasMas.pintar(); };
$("masFecha").addEventListener("change", () => { renderPrev(); renderPartes(); burbujasMas.pintar(); });
$("masImgPick").onclick = () => $("masImgFile").click();
$("masImgFile").onchange = async () => {
  const file = $("masImgFile").files[0];
  if (!file) return;
  const limpiar = () => { $("masImgFile").value = ""; };
  const v = validarAdjunto(file);
  if (!v.ok) { $("masImgEstado").textContent = "⚠ " + v.error; limpiar(); return; }
  const esVideo = v.esVideo;

  $("masImgEstado").textContent = esVideo ? "Subiendo video…" : "Subiendo…";
  try {
    const url = await subirImagenMensaje(file);
    setImg(url, esVideo ? "video" : "imagen");
    $("masImgEstado").textContent = esVideo ? "✓ Video listo" : "✓ Imagen lista";
  } catch (err) {
    $("masImgEstado").textContent = "⚠ " + mensajeErrorAdjunto(err);
  } finally { limpiar(); }
};
$("masImgDel").onclick = () => { setImg(null); $("masImgEstado").textContent = ""; };

$("masAudRec").onclick = audGrabar;
$("masAudPause").onclick = () => grab?.alternarPausa();
$("masAudStop").onclick = () => audTerminar(true);
$("masAudCancel").onclick = () => audTerminar(false);
$("masAudDel").onclick = () => { limpiarAudio(); $("masAudEstado").textContent = ""; };

$("masGuardarSeg").onclick = async () => {
  if (!masSel.size) { toast("Selecciona personas primero"); return; }
  const nombre = prompt("Nombre del segmento (ej: VIP de México):");
  if (!nombre || !nombre.trim()) return;
  const { error } = await SB.from("segmentos").insert({ nombre: nombre.trim(), definicion: { ids: [...masSel] } });
  if (error) { toast("⚠ " + error.message); return; }
  toast(`Segmento «${nombre.trim()}» guardado`);
  await cargarSegs();
};

$("masParteAdd").onclick = () => {
  if (masSerie.partes.length >= MAX_PARTES) return;
  masSerie.partes.push({ texto: "", media: null });
  renderPartes();
  $("masPartes").querySelector(".seriep:last-child [data-txt]")?.focus();
};
$("masModo").querySelectorAll("[data-modo]").forEach(b => b.onclick = () => { masSerie.modo = b.dataset.modo; renderPartes(); });
$("masEsp").querySelectorAll("[data-esp]").forEach(b => b.onclick = () => {
  masSerie.espera_min = b.dataset.esp === "min" ? (masSerie.espera_min || 5) : 0; renderPartes();
});
$("masEsc").querySelectorAll("[data-esc]").forEach(b => b.onclick = () => { masSerie.escalona = b.dataset.esc === "1"; renderPartes(); });
$("masMin").oninput = () => { const v = parseInt($("masMin").value, 10); if (v >= 1 && v <= 120) masSerie.espera_min = v; };
$("masMin").onchange = renderPartes;

$("masEnviar").onclick = enviar;
