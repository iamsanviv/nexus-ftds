// Renderizado de vistas (Comunidad/Leads · por cliente/por servicio), perfil y catálogo.
import Sortable from "https://esm.sh/sortablejs@1.15.3";
import { NIVEL } from "./config.js";
import {
  state, $, esc, fmtF, hoyISO, uid, toast, copyNum, norm, normBusqueda, bandera, ZOOMS,
  todos, esLead, progreso,
  OPCIONES_TZ, etiquetaOffset, horaDeCliente,
  MOTIVOS_INACTIVO, esInactivo, nombreMotivo, motivoCorto, BROKERS, nombreBroker,
  insigniasBroker, telColombia, ICO_TEL,
  raizScroll, fechaCO,
} from "./state.js";
import { dbInsert, dbPatch, dbDelete, guardarCatalogo, mapAEditar, subirImagenServicio, borrarImagenServicio, cargarChatsRecientes, asegurarCrm } from "./data.js";
import { asegurarEntrantes } from "./entrantes.js";
// repaso.js importa a ui.js: para no crear un ciclo, aquí solo se usa el
// contador (función pura sobre `state`) y el modo manual se carga a demanda.
import { repasoPendientes } from "./repaso.js";
import { recibeSegLead } from "./masivo.js";
import { refrescarCanal } from "./canal.js";
import { chipTemp, razonLlegada, seguimientoHTML, wireSeguimiento, btnEnviarSeg, abrirSegDe, temperatura, llegada, filtroLlegada, enRangoLleg } from "./leads.js";
import { renderHoy } from "./hoy.js";
import { porBajar, crmDe, marcarBajo, ICO_BAJAR } from "./crm.js";
import { renderMiDia, tieneMiDia } from "./midia.js";
import { ETAPAS, RESULTADOS, SERVICIO_BASICA, SERVICIOS_OPERATIVA, fechaServicio, embudo, compararEmbudo, cumpleResultado } from "./embudo.js";
import { abrirEditorEtapa } from "./etapaeditor.js";
import { tablaHTML, wireTabla, ordenarTabla, recomendacionAuto, guardarCampo } from "./comtabla.js";

const NIVELES = ["Lead", "Beca", "VIP", "Platino", "Oro"];
// Orden de urgencia de la temperatura para ordenar la lista de leads.
const TEMP_ORD = { caliente: 0, tibio: 1, frio: 2 };

/* El logo de WhatsApp va como SVG en línea, no como <img>: no hay build ni CDN
   propio, y una imagen externa serían 200+ peticiones (una por tarjeta) además
   de una dependencia de un dominio ajeno. Va al tamaño de un emoji.
   El número ya no se imprime: era la línea más ruidosa de la tarjeta y casi
   nunca se lee, solo se copia. El botón sigue copiándolo y lo lleva en el
   `title` para quien necesite verlo. */
const ICO_WA = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347M12.05 21.785h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413"/></svg>`;

/* Bandera con el nombre del país en el `title` (no se pierde el dato, deja de
   ocupar renglón). Si el país está escrito de una forma que no se reconoce se
   muestra el texto tal cual: mejor raro que desaparecido. */
const banderaTag = c => {
  if (!c.pais) return "";
  const b = bandera(c.pais, c.tel);
  return b
    ? ` <span class="bandera" title="${esc(c.pais)}">${b}</span>`
    : ` <span class="pais">${esc(c.pais)}</span>`;
};

const llamarBtn = co => co
  ? `<a class="wabtn telbtn" href="tel:+${co}" title="Llamar al +${co}" aria-label="Llamar al +${co}">${ICO_TEL}</a>` : "";

// Los accesos al teléfono (llamar solo si es de Colombia), iguales en la tarjeta y en la vista por servicio.
const contacto = c => c.tel
  ? `<a class="wabtn" target="_blank" rel="noopener" href="https://wa.me/${c.tel.replace(/\D/g, '')}" title="Escribir por WhatsApp" aria-label="Escribir por WhatsApp">${ICO_WA}</a>`
    + llamarBtn(telColombia(c.tel))
    + `<button class="copynum" data-num="${esc(c.tel)}" title="Copiar ${esc(c.tel)}" aria-label="Copiar el número"></button>`
  : '';

/* ----- Selector desplegable de filtro (Comunidad: Etapa y Resultado) -----
   El menú vive en <body> y no dentro del botón: render() reconstruye la fila
   en cada cambio y la fila de filtros recorta lo que se le sale. En PC es un
   menú bajo el botón; en celular, una hoja desde abajo (dedo y pantalla chica). */
const fdot = col => col === false ? `<i class="fdot fdot0"></i>` : col ? `<i class="fdot" style="background:var(${col})"></i>` : "";
function cerrarMenuFiltro() {
  document.querySelectorAll(".fmenu,.fscrim").forEach(n => n.remove());
  document.removeEventListener("keydown", escMenuFiltro);
}
function escMenuFiltro(e) { if (e.key === "Escape") cerrarMenuFiltro(); }
function abrirMenuFiltro(btn, titulo, items, actual, elegir) {
  cerrarMenuFiltro();
  const desk = window.matchMedia("(min-width:1040px)").matches;
  const scrim = document.createElement("div");
  scrim.className = "fscrim" + (desk ? " claro" : "");
  scrim.onclick = cerrarMenuFiltro;
  const m = document.createElement("div");
  m.className = "fmenu " + (desk ? "pop" : "hoja");
  m.setAttribute("role", "menu");
  m.innerHTML = (desk ? "" : `<div class="fgrab"></div>`) + `<div class="ftit">${titulo}</div>`
    + items.map(it => `<button class="fop ${it.k === actual ? "on" : ""}" role="menuitemradio" aria-checked="${it.k === actual}" data-k="${it.k}">`
      + `<span class="fchk">${it.k === actual ? "✓" : ""}</span>${it.col !== undefined ? fdot(it.col) : ""}`
      + `<span class="fl">${esc(it.l)}</span>${it.n !== undefined ? `<em>${it.n}</em>` : ""}</button>`).join("");
  m.querySelectorAll(".fop").forEach(b => b.onclick = () => { cerrarMenuFiltro(); elegir(b.dataset.k); });
  document.body.append(scrim, m);
  if (desk) {
    const r = btn.getBoundingClientRect();
    m.style.top = `${Math.round(r.bottom + 6)}px`;
    m.style.left = `${Math.round(Math.min(r.left, window.innerWidth - m.offsetWidth - 12))}px`;
  }
  document.addEventListener("keydown", escMenuFiltro);
  (m.querySelector(".fop.on") || m.querySelector(".fop"))?.focus({ preventScroll: true });
}

/* ================= RENDER PRINCIPAL ================= */
export function render() {
  // Si el plan Pro se apaga (aporte rechazado) con Mi día abierto, vuelve a Comunidad.
  if (state.vista === "midia" && !tieneMiDia()) { state.vista = "cliente"; state.modulo = "comunidad"; }
  $("abrirModal").textContent = state.modulo === "leads" ? "+ Lead" : "+ Cliente";
  renderShell();
  const isLead = state.modulo === "leads";
  const desk = window.matchMedia("(min-width:1040px)").matches;
  // El buscador vive en el header (su sitio de móvil y de la vista Servicios).
  // Solo en Personas de ESCRITORIO se reubica a la fila de filtros, junto a
  // «+ Cliente», como en el mockup. Se mueve el nodo real —no un duplicado— para
  // no partir el estado de búsqueda, y nunca queda dentro de una vista oculta.
  // El buscador tiene TRES sitios según dónde estemos, y se mueve el nodo real
  // —no un duplicado— para no partir el texto que haya escrito:
  //   escritorio + Personas -> en la fila de filtros, junto a «+ Cliente»
  //   móvil + Personas      -> debajo de los filtros, justo encima de la lista
  //   cualquier otra vista   -> en el encabezado, que es su sitio de siempre
  const busc = $("buscar"), enPersonas = state.vista === "cliente";
  const destino = (enPersonas && desk) ? document.querySelector(".clifiltros-r")
                : enPersonas            ? $("buscarFila")
                :                         document.querySelector(".headctl");
  if (destino && busc.parentElement !== destino) {
    (enPersonas && desk) ? destino.insertBefore(busc, $("abrirModal")) : destino.appendChild(busc);
  }
  // Seguimiento usa dos columnas en escritorio, así que necesita más ancho que
  // el resto de la app (las demás vistas son listas y se leen mejor angostas).
  document.body.classList.toggle("segwide", state.vista === "seguimiento");

  // Ventas vive en ventas.js y se dibuja solo. El import es dinámico por lo
  // mismo que el de repaso.js: ventas.js importa render() de aquí, y hacerlo
  // estático en los dos sentidos crearía un ciclo.
  // «Mi día» (guía del agente) tiene su propia vista y no usa buscador ni «+ Cliente».
  $("vistaAdmin").classList.toggle("hidden", state.vista !== "admin");
  $("vistaMiDia").classList.toggle("hidden", state.vista !== "midia");
  if (state.vista === "midia") {
    ["vistaCliente", "vistaSeguimiento", "vistaMas", "vistaVentas", "abrirModal", "buscar", "abrirVenta"]
      .forEach(id => $(id).classList.add("hidden"));
    renderMiDia($("vistaMiDia"), render);
    return;
  }

  if (state.vista === "admin") {
    ["vistaCliente", "vistaSeguimiento", "vistaMas", "vistaVentas", "abrirModal", "buscar", "abrirVenta"]
      .forEach(id => $(id).classList.add("hidden"));
    import("./admin.js").then(m => m.renderAdmin());
    return;
  }

  $("vistaVentas").classList.toggle("hidden", state.vista !== "ventas");
  if (state.vista === "ventas") {
    $("vistaCliente").classList.add("hidden");
    $("vistaSeguimiento").classList.add("hidden");
    $("vistaMas").classList.add("hidden");
    $("abrirModal").classList.add("hidden");
    $("buscar").classList.add("hidden");
    import("./ventas.js").then(m => m.renderVentas());
    return;
  }
  $("abrirVenta").classList.add("hidden");

  if (state.vista === "mas") {
    $("vistaCliente").classList.add("hidden");
    $("vistaSeguimiento").classList.add("hidden");
    $("vistaMas").classList.remove("hidden");
    $("abrirModal").classList.add("hidden");
    refrescarCanal();
    return;
  }
  $("vistaMas").classList.add("hidden");

  if (state.vista === "seguimiento") {
    $("vistaCliente").classList.add("hidden");
    $("vistaSeguimiento").classList.remove("hidden");
    $("abrirModal").classList.add("hidden");
    $("buscar").classList.add("hidden");
    return;
  }
  $("vistaSeguimiento").classList.add("hidden");
  $("buscar").classList.remove("hidden");

  $("vistaCliente").classList.remove("hidden");
  $("abrirModal").classList.remove("hidden");
  $("buscar").placeholder = isLead ? "Buscar lead…" : "Buscar por nombre o teléfono…";

  // «Te escribió hoy», «respondió» y la temperatura necesitan saber quién te
  // escribió. Se pide al entrar a Leads y se refresca si pasaron 5 min (lo que
  // tarda el worker en publicar); una sesión que solo mira Comunidad nunca lo
  // pide. Al llegar datos nuevos se re-pinta, salvo que estés escribiendo en un
  // campo: re-pintar te borraría lo tecleado, y el dato entra en el siguiente.
  if (isLead) {
    const repintar = nuevo => {
      const ae = document.activeElement;
      if (nuevo && !(ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))) render();
    };
    asegurarEntrantes().then(repintar);
    // Un lead de HighLevel puede llegar con la pantalla abierta (ver data.js).
    asegurarCrm().then(repintar);
  }

  // Leads abre en «Hoy». La lista sigue a un toque en el mismo selector.
  const enHoy = isLead && state.leadsVista === "hoy";
  const enPlant = isLead && state.leadsVista === "plant";
  $("hoySeg").classList.toggle("hidden", !isLead);
  if (isLead) {
    $("hoySeg").innerHTML = `<div class="hoysegsel">${[["hoy", "Hoy"], ["lista", 'Todos<span class="lg"> los leads</span>'], ["plant", "Plantillas"]].map(([v, l]) =>
      `<button class="vbtn ${state.leadsVista === v ? "on" : ""}" data-lv="${v}">${l}</button>`).join("")}</div>
      <button type="button" class="hsegenv" id="btnLeadSeg" aria-label="Enviar seguimiento a leads">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>
        <span>Enviar</span><span class="lg">seguimiento</span></button>`;
    $("hoySeg").querySelectorAll("[data-lv]").forEach(b => b.onclick = () => { state.leadsVista = b.dataset.lv; render(); });
    // Import a demanda: el compositor solo se carga si alguien lo abre.
    $("btnLeadSeg").onclick = () => import("./envioleads.js").then(m => m.abrirEnvioLeads(render));
  }
  // «Plantillas» aparta la lista igual que «Hoy»: no es una vista de leads.
  $("vistaCliente").classList.toggle("modohoy", enHoy || enPlant);
  $("vistaHoy").classList.toggle("hidden", !enHoy);
  $("vistaPlant").classList.toggle("hidden", !enPlant);
  if (enPlant) {
    $("paginador").classList.add("hidden");
    $("buscar").classList.add("hidden");
    $("ftdPanel").innerHTML = "";
    import("./plantillas.js").then(m => m.renderPlantillas($("vistaPlant"), render));
    return;
  }
  if (enHoy) {
    $("paginador").classList.add("hidden");
    $("buscar").classList.add("hidden");
    $("ftdPanel").innerHTML = "";
    renderHoy($("vistaHoy"), render);
    return;
  }

  // Bloque de FTD del mes. Import dinámico por lo mismo que ventas.js y
  // repaso.js: ftd.js necesita render() de aquí y no puede haber ciclo.
  // Comunidad también usa las ventas (resultado del 1 a 1): al llegar se repinta
  // toda la vista, salvo que estés escribiendo, igual que en Leads.
  import("./ftd.js").then(m => m.renderBloqueFtd(isLead ? undefined : () => {
    const ae = document.activeElement;
    if (!(ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))) render();
  }));

  // Las inactivas viven FUERA de la lista normal: no cuentan para membresías ni
  // progreso, y solo se ven con su propio filtro. Es lo mismo que hacen los dos
  // cuellos de envío, para que lo que ves sea a quién le puedes escribir.
  const universo = state.clientes.filter(c => isLead ? esLead(c) : !esLead(c));
  const inactivas = universo.filter(esInactivo);
  const activas = universo.filter(c => !esInactivo(c));
  const base = state.filtro === "inactivas" ? inactivas : activas;
  const pr = c => progreso(c);
  // Etapas de venta, una vez por persona y por pintada (ver embudo.js).
  const emb = new Map();
  const E = c => { let e = emb.get(c.id); if (!e) { e = embudo(c); emb.set(c.id, e); } return e; };

  /* ----- stats ----- */
  if (isLead) {
    // Resumen por temperatura (reemplaza «con/sin actividad»): cada tarjeta es
    // un filtro, igual que la membresía en Comunidad.
    const T = [["caliente", "Calientes"], ["tibio", "Tibios"], ["frio", "Fríos"]];
    $("stats").innerHTML = T.map(([k, l]) => {
      const n = activas.filter(c => temperatura(c) === k).length;
      return `<button class="stat filtrable ${k} ${state.filtroTemp === k ? 'on' : ''}" data-temp="${k}"><b>${n}</b><span>${l}</span></button>`;
    }).join("");
    $("stats").querySelectorAll("[data-temp]").forEach(b => b.onclick = () => {
      state.filtroTemp = state.filtroTemp === b.dataset.temp ? null : b.dataset.temp;
      render();
    });
  } else {
    // Cada tarjeta es un botón de filtro; la activa se marca con un filo de su
    // propio color.
    $("stats").innerHTML = ["Beca", "VIP", "Platino", "Oro"].map(m => {
      const cls = m.toLowerCase().slice(0, 4);
      const n = activas.filter(c => c.mem === m).length;
      return `<button class="stat ${cls} filtrable ${state.filtroMem === m ? 'on' : ''}" data-mem="${m}"><b>${n}</b><span>${m}</span></button>`;
    }).join("");
    $("stats").querySelectorAll("[data-mem]").forEach(b => b.onclick = () => {
      state.filtroMem = state.filtroMem === b.dataset.mem ? null : b.dataset.mem;
      render();
    });
  }

  /* ----- filtros ----- */
  // En escritorio, la membresía la dan las tarjetas de conteo, así que aquí
  // quedan solo tres (Todos / En progreso / Completos). En móvil, el set de
  // siempre con las píldoras de membresía.
  // «Inactivas» va siempre, aunque el conteo sea 0: si se escondiera cuando no
  // hay ninguna, nadie descubriría que la opción existe. Lleva el número porque
  // esas personas ya no salen en ningún otro filtro.
  const pillInact = ["inactivas", `😴 Inactivas · ${inactivas.length}`];
  // Comunidad (12/11/2026): el progreso de servicios (X/29) salió de la lista;
  // los filtros a la vista son membresía (tarjetas), etapa y resultado. Las
  // inactivas pasan a «Más filtros».
  if (!isLead && !["todos", "inactivas"].includes(state.filtro)) state.filtro = "todos";
  if (isLead) {
    const defs = [["todos", "Todos"], pillInact];
    $("filtros").innerHTML = defs.map(([v, l]) => `<button class="pill ${state.filtro === v ? 'on' : ''}" data-f="${v}">${l}</button>`).join("");
    $("filtros").querySelectorAll(".pill").forEach(b => b.onclick = () => { state.filtro = b.dataset.f; render(); });
  } else {
    // Etapa y Resultado eran 13 píldoras que se partían en cuatro filas en PC y
    // se salían de la pantalla en celular (26/11/2026). Ahora cada eje es UN
    // botón que dice lo elegido y abre su lista; los conteos viven en la lista
    // y respetan la membresía elegida: dicen cuántos verías al tocar.
    const pob = base.filter(c => !state.filtroMem || c.mem === state.filtroMem);
    const nEt = k => pob.filter(c => !E(c).oro && E(c).actual === k).length;
    const nRes = k => pob.filter(c => cumpleResultado(E(c), k)).length;
    const ETS = [...ETAPAS].reverse().map(e => [e.k, e.l, e.c]).concat([["none", "Sin etapas", null]]);
    const et = ETS.find(x => x[0] === state.filtroEtapa);
    const rs = RESULTADOS.find(r => r[0] === state.filtroRes);
    $("filtros").innerHTML =
        `<button class="fsel ${et ? "act" : ""}" data-menu="et" aria-haspopup="true"><span class="fk">Etapa</span>`
      + `${et ? fdot(et[2]) : ""}<span class="fv">${et ? et[1] : "Todas"}</span></button>`
      + `<button class="fsel ${rs ? "act" : ""}" data-menu="res" aria-haspopup="true"><span class="fk">Resultado</span>`
      + `<span class="fv">${rs ? rs[1] : "Todos"}</span></button>`;
    $("filtros").querySelector('[data-menu="et"]').onclick = e => abrirMenuFiltro(e.currentTarget, "Etapa",
      [{ k: "", l: "Todas", n: pob.length }, ...ETS.map(([k, l, col]) => ({ k, l, n: nEt(k), col: col ?? false }))],
      state.filtroEtapa || "", k => { state.filtroEtapa = k || null; render(); });
    $("filtros").querySelector('[data-menu="res"]').onclick = e => abrirMenuFiltro(e.currentTarget, "Resultado",
      [{ k: "", l: "Todos" }, ...RESULTADOS.map(([k, l]) => ({ k, l, n: state.ventasOk ? nRes(k) : "…" }))],
      state.filtroRes || "", k => { state.filtroRes = k || null; render(); });
    $("filtrosRes").classList.add("hidden"); $("filtrosRes").innerHTML = "";
  }
  $("filtros").classList.toggle("fselfila", !isLead);
  if (isLead) { $("filtrosRes").classList.add("hidden"); $("filtrosRes").innerHTML = ""; }

  // Inactivas, en «Más filtros» (solo Comunidad).
  const inaFila = $("filtrosIna");
  if (inaFila) {
    inaFila.classList.toggle("hidden", isLead);
    inaFila.innerHTML = isLead ? "" : `<span class="ejelbl">Estado</span>`
      + `<button class="pill ${state.filtro !== "inactivas" ? "on" : ""}" data-ina="todos">Activas</button>`
      + `<button class="pill ${state.filtro === "inactivas" ? "on" : ""}" data-ina="inactivas">😴 Inactivas · ${inactivas.length}</button>`;
    inaFila.querySelectorAll("[data-ina]").forEach(b => b.onclick = () => { state.filtro = b.dataset.ina; render(); });
  }

  // Broker: EJE APARTE de la membresía y del progreso, no una píldora más de la
  // misma fila. Se combina con los otros dos, igual que ya pasa con el estado.
  // Solo se muestra si hay más de uno que distinguir: mientras todo el mundo
  // esté en el mismo broker, la fila sería una decoración.
  const brkFila = $("filtrosBrk");
  if (brkFila) {
    const presentes = BROKERS.filter(b => activas.some(c => c.ftds?.[b.id]));
    const mostrar = !isLead && presentes.length > 1;
    brkFila.classList.toggle("hidden", !mostrar);
    if (!mostrar) {
      // Si la fila desaparece, su filtro no puede quedarse activo y escondido
      // recortando la lista sin que nada lo explique.
      state.filtroBrk = null;
      brkFila.innerHTML = "";
    } else {
      brkFila.innerHTML = `<span class="ejelbl">Broker</span>`
        + `<button class="pill ${state.filtroBrk ? "" : "on"}" data-brk="">Todos</button>`
        + presentes.map(b => `<button class="pill ${state.filtroBrk === b.id ? "on" : ""}" data-brk="${b.id}">`
          + `${esc(b.n)} (${activas.filter(c => c.ftds?.[b.id]).length})</button>`).join("");
      brkFila.querySelectorAll("[data-brk]").forEach(b => b.onclick = () => {
        state.filtroBrk = b.dataset.brk || null;
        render();
      });
    }
  }

  // Fecha de depósito: un rango [desde, hasta]. Alguien entra si TIENE un
  // depósito dentro del rango (en el broker elegido, si hay uno). El
  // desplegable trae atajos; «Entre fechas…» abre los dos campos.
  const fechasDep = c => state.filtroBrk ? [c.ftds?.[state.filtroBrk]].filter(Boolean) : Object.values(c.ftds || {});
  const enRango = c => { const r = state.filtroDep;
    return fechasDep(c).some(f => (!r.desde || f >= r.desde) && (!r.hasta || f <= r.hasta)); };
  const depFila = $("filtrosDep");
  if (depFila) {
    const mostrar = !isLead && activas.some(c => fechasDep(c).length);
    depFila.classList.toggle("hidden", !mostrar);
    if (!mostrar) { state.filtroDep = null; depFila.innerHTML = ""; }
    else {
      const hoy = hoyISO(), mes = hoy.slice(0, 7);
      const [y, m] = mes.split("-").map(Number);
      const finMes = (yy, mm) => `${yy}-${String(mm).padStart(2, "0")}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, "0")}`;
      const pa = m === 1 ? [y - 1, 12] : [y, m - 1];
      const ATAJOS = {
        mes:   { desde: mes + "-01", hasta: hoy },
        ant:   { desde: `${pa[0]}-${String(pa[1]).padStart(2, "0")}-01`, hasta: finMes(...pa) },
        antes: { desde: null, hasta: finMes(...pa) },
      };
      const r = state.filtroDep, modo = r?.modo || "";
      depFila.innerHTML = `<span class="ejelbl">Depósito</span>
        <select class="brksel" id="depSel" aria-label="Filtrar por fecha de depósito">
          <option value="">Cualquier fecha</option>
          <option value="mes" ${modo === "mes" ? "selected" : ""}>Este mes</option>
          <option value="ant" ${modo === "ant" ? "selected" : ""}>Mes anterior</option>
          <option value="antes" ${modo === "antes" ? "selected" : ""}>Antes de este mes</option>
          <option value="rango" ${modo === "rango" ? "selected" : ""}>Entre fechas…</option>
        </select>
        ${modo === "rango" ? `<input type="date" class="depfecha" id="depDesde" value="${r.desde || ""}" aria-label="Desde">
          <span class="ejelbl">a</span>
          <input type="date" class="depfecha" id="depHasta" value="${r.hasta || ""}" aria-label="Hasta">` : ""}`;
      $("depSel").onchange = e => {
        const v = e.target.value;
        state.filtroDep = !v ? null : v === "rango"
          // Abre en el mes en curso; no hereda el rango de un atajo (p. ej. «hasta
          // el 30» de «Antes») porque quedaría vacío.
          ? { modo: "rango", desde: mes + "-01", hasta: hoy }
          : { modo: v, ...ATAJOS[v] };
        render();
      };
      const cambio = () => {
        let d = $("depDesde").value || null, h = $("depHasta").value || null;
        if (d && h && d > h) [d, h] = [h, d];   // al revés no filtra nada: se voltea
        state.filtroDep = { modo: "rango", desde: d, hasta: h }; render();
      };
      if ($("depDesde")) { $("depDesde").onchange = cambio; $("depHasta").onchange = cambio; }
    }
  }

  // Llegada (solo leads): cuándo entró el lead (`llegada`, la misma fecha que
  // usan las etapas «Llegaron hoy/ayer»). Mismo patrón que la fila de depósito.
  const llegFila = $("filtrosLleg");
  if (llegFila) {
    llegFila.classList.toggle("hidden", !isLead);
    if (!isLead) { state.filtroLleg = null; llegFila.innerHTML = ""; }
    else filtroLlegada(llegFila, state.filtroLleg, r => { state.filtroLleg = r; render(); });
  }

  // Servicio: quién asistió o no a un servicio del catálogo. Heredó el único uso
  // vivo de la vieja pestaña «Servicios»; la asistencia la marca Seguimiento.
  const srvFila = $("filtrosSrv");
  if (srvFila) {
    const grupos = state.catalogo.filter(g => g.items.length);
    if (state.filtroSrv && !todos().some(s => s.id === state.filtroSrv.id)) state.filtroSrv = null;
    srvFila.classList.toggle("hidden", !grupos.length);
    if (!grupos.length) srvFila.innerHTML = "";
    else {
      const f = state.filtroSrv;
      srvFila.innerHTML = `<span class="ejelbl">Servicio</span>
        <select class="brksel" id="srvSel" aria-label="Filtrar por servicio">
          <option value="">Todos los servicios</option>
          ${grupos.map(g => `<optgroup label="${esc(g.g)}">` + g.items.map(s =>
            `<option value="${s.id}" ${f?.id === s.id ? "selected" : ""}>${esc(s.n)}</option>`).join("") + `</optgroup>`).join("")}
        </select>
        ${f ? `<select class="brksel srvmodo" id="srvModo" aria-label="Asistencia al servicio">
          <option value="no" ${f.modo === "no" ? "selected" : ""}>No ha asistido</option>
          <option value="si" ${f.modo === "si" ? "selected" : ""}>Ya asistió</option>
        </select>` : ""}`;
      $("srvSel").onchange = e => {
        const id = e.target.value;
        state.filtroSrv = id ? { id, modo: state.filtroSrv?.modo || "no" } : null;
        render();
      };
      if ($("srvModo")) $("srvModo").onchange = e => { state.filtroSrv.modo = e.target.value; render(); };
    }
  }

  // «Más filtros»: los ejes secundarios viven plegados. El botón dice cuántos
  // están activos para que un filtro escondido nunca recorte la lista en
  // silencio (la tira de estado también lo nombra). Va PRIMERO en la fila: en
  // celular las píldoras se desplazan de lado y al final quedaría fuera de vista.
  const nMas = [state.filtroLleg, state.filtroBrk, state.filtroDep, state.filtroSrv,
    !isLead && state.filtro === "inactivas"].filter(Boolean).length;
  const hayMas = ["filtrosLleg", "filtrosBrk", "filtrosDep", "filtrosSrv", "filtrosIna"].some(id => $(id) && !$(id).classList.contains("hidden"));
  $("filtrosMas").classList.toggle("hidden", !hayMas || !state.filtrosMas);
  if (hayMas) {
    // En Comunidad va al final de la fila de selectores y con su mismo aspecto
    // (ahí la fila ya no se desplaza de lado, así que no se pierde de vista).
    $("filtros").insertAdjacentHTML(isLead ? "afterbegin" : "beforeend", isLead
      ? `<button class="pill masfiltros ${state.filtrosMas ? "abierto" : ""} ${nMas ? "on" : ""}" id="btnFiltrosMas" aria-expanded="${state.filtrosMas}">`
        + `${state.filtrosMas ? "▴" : "▾"} Más filtros${nMas ? ` · ${nMas}` : ""}</button>`
      : `<button class="fsel ${nMas ? "act" : ""} ${state.filtrosMas ? "abierto" : ""}" id="btnFiltrosMas" aria-expanded="${state.filtrosMas}">`
        + `<span class="fv">Más filtros</span>${nMas ? `<b class="fbadge">${nMas}</b>` : ""}</button>`);
    $("btnFiltrosMas").onclick = () => { state.filtrosMas = !state.filtrosMas; render(); };
  }

  /* ----- orden ----- */
  const ords = isLead
    ? [["cerca", "🔥 Por temperatura"], ["recientes", "Recientes"], ["az", "A–Z"]]
    : [["cerca", "🏁 Cerca del cierre"], ["membresia", "Membresía"], ["recientes", "Recientes"], ["az", "A–Z"]];
  $("orden").innerHTML = ords.map(([v, l]) => `<button class="oseg ${state.orden === v ? 'on' : ''}" data-o="${v}">${l}</button>`).join("");
  $("orden").querySelectorAll(".oseg").forEach(b => b.onclick = () => { state.orden = b.dataset.o; render(); });

  /* ----- filtrar ----- */
  const crudo = $("buscar").value.trim();
  const q = normBusqueda(crudo);
  // Búsqueda por teléfono: se buscan los DÍGITOS de la consulta dentro de los
  // dígitos del teléfono. Es aditiva —el nombre sigue funcionando igual—, así
  // que "3390" o "55 3390" encuentran al cliente sin romper nada. Mínimo 2
  // dígitos para no filtrar de más al escribir un solo número suelto.
  const qDig = crudo.replace(/\D/g, "");
  let vis = base.filter(c => {
    if (q) {
      const porNombre = normBusqueda(c.nombre).includes(q);
      const porTel = qDig.length >= 2 && (c.tel || "").replace(/\D/g, "").includes(qDig);
      if (!porNombre && !porTel) return false;
    }
    // Filtro por membresía (escritorio): se combina con el de progreso de abajo.
    if (state.filtroMem && c.mem !== state.filtroMem) return false;
    if (state.filtroBrk && !c.ftds?.[state.filtroBrk]) return false;
    if (state.filtroDep && !enRango(c)) return false;
    if (!enRangoLleg(llegada(c), state.filtroLleg)) return false;
    if (state.filtroSrv && !!c.acc[state.filtroSrv.id] !== (state.filtroSrv.modo === "si")) return false;
    if (isLead && state.filtroTemp && temperatura(c) !== state.filtroTemp) return false;
    if (!isLead && state.filtroEtapa && (E(c).oro || E(c).actual !== state.filtroEtapa)) return false;
    if (!isLead && state.filtroRes && !cumpleResultado(E(c), state.filtroRes)) return false;
    if (state.filtro === "todos" || state.filtro === "inactivas") return true;
    if (state.filtro === "activos") return pr(c).extra > 0;
    if (state.filtro === "inactivos") return pr(c).extra === 0;
    if (state.filtro === "incompletos") return pr(c).pct < 100;
    if (state.filtro === "completos") return pr(c).pct === 100;
    return c.mem === state.filtro;
  });

  /* ----- ordenar ----- */
  if (state.orden === "membresia") vis.sort((a, b) => NIVEL[b.mem] - NIVEL[a.mem] || compararEmbudo(E(a), E(b)) || a.nombre.localeCompare(b.nombre));
  else if (state.orden === "recientes") vis.sort((a, b) => (b.creado || "").localeCompare(a.creado || "") || a.nombre.localeCompare(b.nombre));
  else if (state.orden === "az") vis.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  else if (isLead) vis.sort((a, b) => TEMP_ORD[temperatura(a)] - TEMP_ORD[temperatura(b)] || a.nombre.localeCompare(b.nombre, "es"));
  else vis.sort((a, b) => compararEmbudo(E(a), E(b)) || a.nombre.localeCompare(b.nombre, "es"));
  // La tabla se ordena por sus encabezados, no por los botones de «Orden».
  const enTabla = !isLead && state.vistaCom === "tabla";
  if (enTabla) vis = ordenarTabla(vis, E);
  $("vistaCliente").classList.toggle("comtabla", enTabla);

  // El puesto se cuenta sobre la lista entera; los Oro no tienen embudo y no llevan número.
  const rankMap = {};
  if (state.orden === "cerca" && !enTabla) { let n = 0; vis.forEach(c => { if (isLead || !E(c).oro) rankMap[c.id] = ++n; }); }

  // Tira de estado (solo escritorio): resume qué se está viendo y ofrece
  // «Quitar filtros» cuando hay alguno activo (membresía, progreso o búsqueda).
  const estadoEl = $("cliEstado");
  if (estadoEl) {
    if (!isLead) {
      const partes = [`${vis.length} persona${vis.length === 1 ? "" : "s"}`];
      if (state.filtroMem) partes.push(`nivel ${state.filtroMem}`);
      if (state.filtroBrk) partes.push(nombreBroker(state.filtroBrk));
      if (state.filtroDep) { const r = state.filtroDep;
        partes.push(r.desde && r.hasta ? `depósito ${fmtF(r.desde)}–${fmtF(r.hasta)}` : r.hasta ? `depósito hasta ${fmtF(r.hasta)}` : `depósito desde ${fmtF(r.desde)}`); }
      if (state.filtroSrv) { const s = todos().find(x => x.id === state.filtroSrv.id);
        if (s) partes.push(`${state.filtroSrv.modo === "si" ? "asistió a" : "no ha ido a"} «${esc(s.n)}»`); }
      if (state.filtroEtapa) partes.push(state.filtroEtapa === "none" ? "sin etapas"
        : `va en ${ETAPAS.find(e => e.k === state.filtroEtapa).l}`);
      if (state.filtroRes) partes.push(RESULTADOS.find(r => r[0] === state.filtroRes)[1].toLowerCase());
      if (state.filtro === "inactivas") partes.push("inactivas · no reciben mensajes");
      if (crudo) partes.push(`"${esc(crudo)}"`);
      // Las inactivas no aparecen en ningún otro filtro. Decir cuántas quedaron
      // fuera evita que alguien las dé por perdidas o las vuelva a agregar.
      if (state.filtro !== "inactivas" && inactivas.length)
        partes.push(`${inactivas.length} inactiva${inactivas.length === 1 ? "" : "s"} sin mostrar`);
      const hayFiltro = !!state.filtroMem || !!state.filtroBrk || !!state.filtroDep || !!state.filtroSrv || !!crudo
        || !!state.filtroEtapa || !!state.filtroRes || state.filtro === "inactivas";
      estadoEl.innerHTML = `<span>${partes.join(" · ")}</span>`
        + (hayFiltro ? ` <button class="quitarf" id="quitarFiltros">Quitar filtros</button>` : "")
        // Selector de vista: va en la tira de estado porque es lo único que
        // está a la vista en escritorio Y en celular (el «Orden» no sale en móvil).
        + `<span class="vistacom" role="group" aria-label="Vista">${[["flechas", "Flechas"], ["tabla", "Tabla"]].map(([v, l]) =>
          `<button type="button" class="oseg ${state.vistaCom === v ? "on" : ""}" data-vcom="${v}" aria-pressed="${state.vistaCom === v}">${l}</button>`).join("")}</span>`;
      estadoEl.querySelectorAll("[data-vcom]").forEach(b => b.onclick = () => {
        state.vistaCom = b.dataset.vcom;
        try { localStorage.setItem("nx.vistaCom", state.vistaCom); } catch {}
        render();
      });
      const qf = $("quitarFiltros");
      if (qf) qf.onclick = () => {
        state.filtroMem = null; state.filtroBrk = null; state.filtroDep = null; state.filtroSrv = null; state.filtro = "todos";
        state.filtroEtapa = null; state.filtroRes = null;
        $("buscar").value = ""; render();
      };
    } else estadoEl.innerHTML = "";
  }

  const pagEl = $("paginador");
  if (pagEl) { pagEl.classList.add("hidden"); pagEl.innerHTML = ""; }

  if (!vis.length) {
    const vacioMsg = isLead
      ? (base.length ? "Prueba otro filtro." : "Toca «+ Lead» para registrar a alguien que aún no es de la Comunidad.")
      : (base.length ? "Prueba otro filtro." : "Toca «+ Cliente» o importa tu CSV.");
    $("lista").innerHTML = `<div class="vacio"><b>${base.length ? "Nada en este filtro" : (isLead ? "Aún no hay leads" : "Aún no hay clientes")}</b>${vacioMsg}</div>`;
    return;
  }

  const dir = state.me.role === "director";
  if (enTabla) {
    $("lista").innerHTML = tablaHTML(paginar(vis, isLead), E, dir);
    wireTabla($("lista"), {
      abrirPerfil,
      editarEtapa: (c, k) => abrirEditorEtapa(c, k, embudo(c).desde, render),
      repintar: render,
    });
    return;
  }
  $("lista").innerHTML = paginar(vis, isLead).map(c => cardHTML(c, pr(c), rankMap[c.id], isLead, dir, isLead ? null : E(c))).join("");
  wireCards();
}

/* ---------- paginación (solo Comunidad) ----------
   Leads no se pagina: su lista de trabajo es «Hoy» y la completa es corta.
   El número de rango (`rankMap`) se calcula sobre la lista entera, así que la
   página 2 sigue en el 21: la posición es la del orden, no la de la página. */
function paginar(vis, isLead) {
  const el = $("paginador");
  if (isLead || !el) return vis;
  // Cualquier cambio en lo que se mira devuelve a la página 1: quedarse en la 4
  // de un filtro nuevo que solo tiene 2 mostraría una lista vacía.
  const firma = JSON.stringify([state.filtro, state.filtroMem, state.filtroBrk, state.filtroDep,
    state.filtroSrv, state.filtroEtapa, state.filtroRes, state.orden, state.vistaCom, state.ordTabla, normBusqueda($("buscar").value)]);
  if (firma !== state.paginaFirma) { state.paginaFirma = firma; state.pagina = 1; }
  const tam = state.porPagina, paginas = Math.max(1, Math.ceil(vis.length / tam));
  state.pagina = Math.min(Math.max(1, state.pagina), paginas);
  const desde = (state.pagina - 1) * tam, hasta = Math.min(desde + tam, vis.length);

  el.classList.remove("hidden");
  // Números visibles: primera, última y las vecinas de la actual; el resto se
  // resume en «…» para que la barra no crezca con la lista.
  const nums = [...new Set([1, state.pagina - 1, state.pagina, state.pagina + 1, paginas])]
    .filter(n => n >= 1 && n <= paginas).sort((x, y) => x - y);
  let botones = "", prev = 0;
  for (const n of nums) {
    if (n - prev > 1) botones += `<span class="pgdots">…</span>`;
    botones += `<button class="pgnum ${n === state.pagina ? "on" : ""}" data-pg="${n}" ${n === state.pagina ? 'aria-current="page"' : ""}>${n}</button>`;
    prev = n;
  }
  el.innerHTML = `
    <div class="pginfo"><span class="pglargo">Mostrando </span><b>${desde + 1}–${hasta}</b> de <b>${vis.length}</b><span class="pglargo"> personas</span></div>
    <nav class="pgnav" aria-label="Paginación">
      <button class="pgflecha" data-pg="${state.pagina - 1}" ${state.pagina === 1 ? "disabled" : ""} aria-label="Página anterior">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></button>
      ${botones}
      <button class="pgflecha" data-pg="${state.pagina + 1}" ${state.pagina === paginas ? "disabled" : ""} aria-label="Página siguiente">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></button>
    </nav>
    <div class="pgtam"><span class="lbl">Por página</span><div class="ordseg">
      ${[20, 50, 100].map(n => `<button class="oseg ${n === tam ? "on" : ""}" data-tam="${n}">${n}</button>`).join("")}
    </div></div>`;
  const ir = n => { state.pagina = n; render(); $("vistaCliente").scrollIntoView({ block: "start" }); };
  el.querySelectorAll("[data-pg]").forEach(btn => btn.onclick = () => ir(+btn.dataset.pg));
  el.querySelectorAll("[data-tam]").forEach(btn => btn.onclick = () => {
    state.porPagina = +btn.dataset.tam;
    try { localStorage.setItem("nx.porPagina", String(state.porPagina)); } catch {}
    ir(1);
  });
  return vis.slice(desde, hasta);
}

function stat(cls, n, label) {
  return `<div class="stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
}

/* ---------- etapas de venta (Comunidad) ----------
   Flechas encadenadas: una por etapa, con su color al hacerse y la fecha
   adentro. A la derecha, el resultado del 1 a 1 o el siguiente paso. */
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const fechaEtp = d => { const [, m, dd] = d.slice(0, 10).split("-"); return `${+dd}/${MESES[+m - 1]}`; };
const ICO_ETP = {
  b: '<path d="M4 19.5V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2"/><path d="M8 7h7"/>',
  o: '<path d="M3 17l5-5 4 4 8-8"/><path d="M15 8h5v5"/>',
  a: '<path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/>',
  p: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
  u: '<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M3 20c0-3 2-5 5-5s5 2 5 5M11 20c0-3 2-5 5-5s5 2 5 5"/>',
  no: '<path d="M6 6l12 12M18 6 6 18"/>',
  oro: '<path d="m5 12 5 5 9-10"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  abo: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor"/>',
  sin: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  venc: '<path d="M12 3 2 21h20L12 3Z"/><path d="M12 10v5M12 18h.01"/>',
};
const icoEtp = k => `<svg class="etpico" viewBox="0 0 24 24" aria-hidden="true">${ICO_ETP[k]}</svg>`;

function etapasHTML(e) {
  if (!e) return "";
  if (e.oro) return `<div class="etp"><div class="est ok solo" style="--c:var(--oro)">${icoEtp("oro")}<span class="etx"><b>Oro · nivel máximo</b><small>Sin embudo de venta</small></span></div></div>`;
  // La etapa «actual» se marca con un filo abajo: un «No asistió» manda, porque
  // es lo que toca resolver; si no, la más alta hecha.
  const cur = e.etapas.find(x => e.est[x.k].no)?.k || e.actual;
  // Cada flecha es un botón: abre el editor de esa etapa (etapaeditor.js).
  return `<div class="etp">${e.etapas.map(x => {
    const st = e.est[x.k], cls = st.f ? "ok" : st.no ? "no" : "";
    const sub = st.f ? fechaEtp(st.f) : st.no ? "No asistió" : "Pendiente";
    return `<button type="button" class="est ${cls} ${cur === x.k ? "cur" : ""}" data-etp="${x.k}" style="--c:var(${x.c})" title="${esc(x.largo || x.l)} · ${sub} · tocar para editar" aria-label="${esc(x.largo || x.l)}: ${sub}. Editar">`
      + `${icoEtp(st.no && !st.f ? "no" : x.k)}<span class="etx"><b><span class="elargo">${x.largo || x.l}</span><span class="ecorto">${x.corto}</span></b><small>${sub}</small></span></button>`;
  }).join("")}</div>`;
}

function resultadoHTML(e) {
  if (!e) return "";
  if (e.oro) return `<div class="eres"><b>Nivel máximo</b></div>`;
  const r = e.res;
  if (r) {
    const usd = n => "$" + Math.round(n).toLocaleString("en-US");
    const R = {
      agp: { t: r.venc ? `Pago vencido ${fechaEtp(r.f || "")}` : `Paga ${fechaEtp(r.f || "")}`, c: r.venc ? "--bad" : "--gold", i: r.venc ? "venc" : "cal" },
      aga: { t: r.venc ? `Abono vencido ${fechaEtp(r.f || "")}` : `Abona ${fechaEtp(r.f || "")}`, c: r.venc ? "--bad" : "--etp2", i: r.venc ? "venc" : "cal" },
      abo: { t: `Abonó ${usd(r.ab || 0)}`, c: "--etp1", i: "abo" },
      sin: { t: "Sin acuerdo", c: "--bad", i: "sin" },
    }[r.r];
    const pct = r.valor ? Math.min(100, Math.round((r.ab || 0) / r.valor * 100)) : 0;
    return `<div class="eres" style="--rc:var(${R.c})"><span class="rpill">${icoEtp(R.i)}${R.t}</span>`
      + (r.valor ? `<span class="rbar"><i style="width:${pct}%"></i></span><small>${usd(r.ab || 0)} de ${usd(r.valor)}</small>` : `<small>sin venta</small>`)
      + `</div>`;
  }
  const no = e.etapas.find(x => e.est[x.k].no);
  const sig = no ? `Reagendar ${no.l}` : `Siguiente: ${(e.etapas.find(x => !e.est[x.k].f) || { l: "cierre" }).l}`;
  const d = e.ultima ? Math.round((new Date(hoyISO()) - new Date(e.ultima.slice(0, 10))) / 864e5) : null;
  const hace = d == null ? "Sin etapas" : d <= 0 ? "Hoy" : d === 1 ? "Ayer" : `Hace ${d} días`;
  return `<div class="eres"><b>${hace}</b><span class="esig">${sig}</span></div>`;
}

function cardHTML(c, p, rank, isLead, dir, emb) {
  const open = state.abiertos.has(c.id);

  let rankChip = "";
  if (state.orden === "cerca") {
    if (isLead) rankChip = rank ? `<div class="rank ${rank <= 3 ? 'r' + rank : ''}"><span class="rn">${rank}</span></div>` : "";
    else rankChip = emb?.oro ? `<div class="rank done">✓</div>` : `<div class="rank ${rank <= 3 ? 'r' + rank : ''}"><span class="rn">${rank}</span></div>`;
  }

  const ownerBadge = (dir && c.owner_id !== state.me.id) ? `<span class="owner">👤 ${esc(state.perfiles[c.owner_id] || "agente")}</span>` : "";
  // La fila de una inactiva tiene que leerse distinta de un vistazo: si no, al
  // verla en el filtro se confunde con alguien a quien sí se le escribe.
  const inactTag = esInactivo(c)
    ? ` <span class="badge b-inact" title="${esc(nombreMotivo(c.inactivoMotivo))} · inactiva desde el ${esc(new Date(c.inactivoDesde).toLocaleDateString("es-CO"))}">😴 ${esc(motivoCorto(c.inactivoMotivo))}</span>`
    : "";
  // La bandera sube a la línea del nombre: es un dato de la persona, no de su
  // progreso, y ahí no le roba renglón a las cifras.
  const paisTag = banderaTag(c);
  // Broker(es) donde depositó. Insignia corta: la línea del nombre ya carga
  // membresía, bandera, estado y dueño, y «IQ Option» completo le cuesta un
  // renglón en móvil sin decir más de lo que dice «IQ».
  const brkTags = insigniasBroker(c);
  // Origen del lead (pedido del usuario, 21/10/2026): sigue en HighLevel o ya
  // bajó a WhatsApp. Sin tercera etiqueta «directo a WhatsApp»: casi todos
  // pasaron por HighLevel; los antiguos solo son anteriores a la integración.
  const origenTag = !isLead ? "" : porBajar(c)
    ? ` <span class="badge b-hl" title="Lead de HighLevel: todavía no te escribe por WhatsApp">HighLevel</span>`
    : ` <span class="badge b-wa" title="Ya bajó a WhatsApp">Bajado a WA</span>`;
  // Ciclo de upgrade: dice desde cuándo cuentan sus etapas (su último pago).
  const cicloTag = emb?.upgrade
    ? ` <span class="badge b-ciclo" title="Solo cuenta lo que hizo después de su último pago de membresía">Upgrade${emb.desde ? ` · desde ${fechaEtp(emb.desde)}` : ""}</span>`
    : "";

  const nota = c.nota ? `<div class="notaimp"><span class="nlbl">Nota</span>${esc(c.nota)}</div>` : "";

  // Comunidad (13/11/2026): la tarjeta ya no se despliega. Lo que había abajo
  // —WhatsApp, copiar, Perfil, Eliminar— está en el perfil, que se abre
  // tocando el nombre, y las flechas de etapa se editan tocándolas. Los leads
  // sí se despliegan: ahí vive su seguimiento.
  if (!isLead) {
    return `<div class="card fija ${esInactivo(c) ? 'inact' : ''}" data-id="${c.id}">
      <div class="chead">
        ${rankChip || `<div class="cav">${esc(iniciales(c.nombre))}</div>`}
        <div class="cinfo etpinfo">
          <div class="nombre"><button type="button" class="nmlink" data-perfil="${c.id}" title="Abrir el perfil">${esc(c.nombre)}</button> <span class="badge b-${c.mem}">${c.mem}</span>${cicloTag}${brkTags}${paisTag}${inactTag} ${ownerBadge}${c.nota ? ` <span class="badge b-nota" title="${esc(c.nota)}">Nota</span>` : ""}</div>
          ${etapasHTML(emb) + resultadoHTML(emb)}
        </div>
      </div>
    </div>`;
  }

  return `<div class="card ${open ? 'open' : ''} ${esInactivo(c) ? 'inact' : ''}" data-id="${c.id}">
      <div class="chead">
        ${rankChip || `<div class="cav">${esc(iniciales(c.nombre))}</div>`}
        <div class="cinfo">
          <div class="nombre"><span class="nmlink" data-perfil="${c.id}">${esc(c.nombre)}</span> <span class="badge b-${c.mem}">${c.mem}</span>${cicloTag}${origenTag}${brkTags}${paisTag}${inactTag} ${ownerBadge}</div>
          <div class="lhead">${chipTemp(c)}<span class="lwhy">${razonLlegada(c, porBajar(c))}</span></div>
        </div>
        <div class="chev">▸</div>
      </div>
      <div class="cbody">
        ${(open ? seguimientoHTML(c, { enviar: recibeSegLead(c) }) : "") + nota}
        ${porBajar(c) ? `<div class="lbajar"><button class="lbtn hbajar" data-acc="bajado">${ICO_BAJAR}Bajado a WA</button><span>Lead de HighLevel: márcalo cuando ya te escriba por WhatsApp.</span></div>` : ""}
        <div class="cfoot">
          ${contacto(c)}
          <button data-acc="perfil">Perfil</button>
          <button class="del" data-acc="borrar">Eliminar</button>
        </div>
      </div>
    </div>`;
}

// Re-renderiza manteniendo fija en pantalla la tarjeta indicada. Sin esto, al
// marcar un servicio la lista se reconstruye y reordena, y el scroll salta.
function renderKeepingCard(cardId) {
  const sel = `.card[data-id="${cardId}"]`;
  const antes = document.querySelector(sel)?.getBoundingClientRect().top;
  render();
  if (antes == null) return;
  const el = document.querySelector(sel);
  if (el) raizScroll().scrollTop += el.getBoundingClientRect().top - antes;
}

// Borrar a una persona: desde la tarjeta de un lead o desde el perfil.
async function borrarCliente(c) {
  if (!confirm(`¿Eliminar a ${c.nombre}?`)) return false;
  if (!(await dbDelete(c.id))) return false;
  state.clientes = state.clientes.filter(x => x.id !== c.id);
  state.abiertos.delete(c.id);
  // Descuenta el FTD si este cliente lo había sumado este mes (simétrico
  // a trasCrearCliente). Va después de sacarlo de state.clientes.
  await (await import("./ftd.js")).trasBorrarCliente(c);
  render();
  return true;
}

function wireCards() {
  $("lista").querySelectorAll(".card").forEach(card => {
    const c = state.clientes.find(x => x.id === card.dataset.id);
    const nml = card.querySelector(".nmlink"); if (nml) nml.onclick = e => { e.stopPropagation(); abrirPerfil(c); };
    // Comunidad: cada flecha abre el editor de su etapa. La tarjeta no se
    // despliega, así que no hay más que cablear.
    if (card.classList.contains("fija")) {
      card.querySelectorAll("[data-etp]").forEach(b => b.onclick = e => {
        e.stopPropagation();
        abrirEditorEtapa(c, b.dataset.etp, embudo(c).desde, () => renderKeepingCard(c.id));
      });
      return;
    }
    card.querySelector(".chead").onclick = () => { state.abiertos.has(c.id) ? state.abiertos.delete(c.id) : state.abiertos.add(c.id); renderKeepingCard(c.id); };
    wireSeguimiento(card, c, renderKeepingCard);
    card.querySelector('[data-acc="perfil"]').onclick = () => abrirPerfil(c);
    const bj = card.querySelector('[data-acc="bajado"]');
    if (bj) bj.onclick = e => { e.stopPropagation(); marcarBajo(crmDe(c), () => renderKeepingCard(c.id)); };
    const cn = card.querySelector('.copynum'); if (cn) cn.onclick = e => { e.stopPropagation(); copyNum(cn.dataset.num); };
    card.querySelector('[data-acc="borrar"]').onclick = () => borrarCliente(c);
  });
}

/* ================= SHELL DE APP (header + tab bar) ================= */
export const iniciales = n => (n || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase();

function renderShell() {
  const V = state.vista;
  const isLead = state.modulo === "leads";
  const titulos = { cliente: isLead ? "Leads" : "Comunidad", seguimiento: "Seguimiento", ventas: "Ventas", mas: "Más", midia: "Mi día", admin: "Administración" };
  $("viewTitle").textContent = titulos[V] || "Seguimiento";
  let sub = "";
  if (V === "cliente") {
    const n = state.clientes.filter(c => isLead ? esLead(c) : !esLead(c)).length;
    sub = isLead ? `${n} lead${n === 1 ? "" : "s"}` : `${n} en la comunidad`;
  } else if (V === "seguimiento") sub = "Actividades y mensajes automáticos";
  else if (V === "ventas") sub = "Facturación y comisiones";
  else if (V === "admin") sub = "Productos, comisiones, equipo y avisos";
  else if (V === "midia") sub = new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
  else sub = "Cuenta y herramientas";
  $("viewSub").textContent = sub;

  $("tabMiDia").classList.toggle("hidden", !tieneMiDia());
  // Sin plan (y sin ser admin): botón fijo «Elegir plan» en el encabezado.
  $("planInd").classList.toggle("hidden", !state.me || state.me.role === "admin" || !!state.plan || state.pagosActivos === false);
  $("btnAporte").classList.toggle("hidden", state.pagosActivos === false);
  // Comunidad y Leads comparten vista («cliente»); los distingue el módulo.
  document.querySelectorAll(".tabbar .tab").forEach(t => t.classList.toggle("on",
    t.dataset.v === V && (!t.dataset.m || t.dataset.m === state.modulo)));

  const enListas = V === "cliente";
  $("buscar").classList.toggle("hidden", !enListas);

  const av = $("meAv");
  if (av && state.me?.name) av.textContent = iniciales(state.me.name);
  const sav = $("sideAv");
  if (sav && state.me?.name) sav.textContent = iniciales(state.me.name);

  renderRepInd();
}

// Indicador de repaso: solo aparece si hay invitaciones sin responder.
function renderRepInd() {
  const btn = $("repInd");
  if (!btn) return;
  const n = repasoPendientes();
  btn.classList.toggle("hidden", n === 0);
  if (n) $("repIndCount").textContent = n;
}

// El repaso se carga a demanda (import dinámico) para no crear un ciclo
// de dependencias entre ui.js y repaso.js.
$("repInd").onclick = async () => {
  const { repasoManual } = await import("./repaso.js");
  repasoManual();
};

// Volver a la pestaña ya activa no resetea nada; cambiar de módulo sí limpia los
// filtros propios del otro y Leads abre en «Hoy», como hacía el selector.
const irModulo = m => () => {
  if (state.vista === "cliente" && state.modulo === m) return;
  if (state.modulo !== m) {
    state.modulo = m; state.filtro = "todos"; state.filtroTemp = null;
    if (m === "leads") state.leadsVista = "hoy";
  }
  state.vista = "cliente"; render();
};
$("tabComunidad").onclick = irModulo("comunidad");
$("tabLeads").onclick = irModulo("leads");
$("tabMas").onclick = () => { state.vista = "mas"; render(); };
$("tabMiDia").onclick = () => { state.vista = "midia"; render(); };
$("tabAdmin").onclick = $("btnAdmin").onclick = () => { state.vista = "admin"; render(); };

/* ================= PERFIL (crear / editar persona) ================= */
// Clase de color por nivel; la misma familia que usan las tarjetas de conteo.
const CLASE_NIVEL = { Lead: "lead", Beca: "beca", VIP: "vip", Platino: "plat", Oro: "oro" };

/* Un date vacío se ve en blanco desde que le quitamos el «appearance» de iOS,
   así que su placeholder (`data-ph`) se pinta por CSS solo mientras lleve la
   clase `.fecha-vacia`. Esto la mantiene al día pase lo que pase con el valor:
   al abrir, al escribir y al vaciarse. Se autoinstala una vez sobre los date
   del formulario. */
function refrescarPh(inp) { inp.classList.toggle("fecha-vacia", !inp.value); }
["fCreado"].forEach(id => {
  const inp = $(id);
  refrescarPh(inp);
  inp.addEventListener("input", () => refrescarPh(inp));
});

/* ---------- FTD por broker en la ficha ----------

   Una persona puede depositar en más de un broker y cada fecha cuenta en SU
   mes, así que el FTD no es un campo con una fecha: es una lista de depósitos.

   Se edita en una copia (`fichaFtds`) y no sobre el cliente, porque el
   formulario se puede cerrar sin guardar; solo se vuelca en `guardarCliente`. */
let fichaFtds = {};

// La casilla de «FTD ya contado» depende de lo que haya en esta lista y del
// nivel elegido, así que se repinta junto con ellos. `import()` dinámico por el
// ciclo ui.js <-> ftd.js; el módulo ya está en caché, no cuesta red.
const refrescarCasillaFtd = () => import("./ftd.js").then(m => m.pintarCasillaFtd());

// Orden cronológico, y lo que todavía no tiene fecha al final: la lista se lee
// como la historia de la persona, no como el orden del catálogo de brokers.
const ftdsOrdenados = () => BROKERS
  .filter(b => fichaFtds[b.id] !== undefined)
  .sort((a, b) => (fichaFtds[a.id] || "9999").localeCompare(fichaFtds[b.id] || "9999"));

function pintarFtds() {
  const cont = $("fFtds");
  if (!cont) return;
  const puestos = ftdsOrdenados();
  cont.innerHTML = puestos.map(b => `
    <div class="ftditem${fichaFtds[b.id] ? "" : " vacio"}">
      <span class="bdot ${b.id}"></span>
      <span class="bname">${esc(b.n)}</span>
      <input type="date" data-ftd="${b.id}" value="${esc(fichaFtds[b.id] || "")}" data-ph="Fecha del FTD">
      <button type="button" class="bx" data-quitarftd="${b.id}"
        title="Quitar el FTD en ${esc(b.n)}" aria-label="Quitar el FTD en ${esc(b.n)}">✕</button>
    </div>`).join("");
  cont.querySelectorAll("input[data-ftd]").forEach(refrescarPh);

  $("fFtdAdd").innerHTML = BROKERS
    .filter(b => fichaFtds[b.id] === undefined)
    .map(b => `<button type="button" class="ftdadd" data-addftd="${b.id}">+ Agregar FTD en ${esc(b.n)}</button>`)
    .join("");

  const fechas = puestos.map(b => fichaFtds[b.id]).filter(Boolean).sort();
  // Con año, y no `fmtF` (que da DD/MM): aquí el año es justo lo que distingue a
  // alguien que entró este junio de alguien que entró el junio pasado.
  // El «T00:00:00» evita que una fecha sin hora se lea como UTC y retroceda un
  // día en Colombia.
  const conAno = f => new Date(f + "T00:00:00").toLocaleDateString("es-CO");
  $("fFtdNota").innerHTML = fechas.length
    ? `Ingresó a la comunidad el <b>${conAno(fechas[0])}</b>, su primer FTD.`
      + (fechas.length > 1 ? " Cada fecha cuenta en su propio mes." : "")
    // Sin ninguna fecha todavía: la nota tiene que explicar qué se espera, no
    // hablar de «la fecha» como si hubiera una sola casilla que llenar.
    : "Cada FTD cuenta en el mes de su propia fecha.";

  refrescarCasillaFtd();
}

// Delegación: la lista se repinta entera en cada cambio, así que enganchar los
// controles uno por uno los dejaría muertos al siguiente repintado.
$("fFtds").addEventListener("input", e => {
  const inp = e.target.closest("input[data-ftd]");
  if (!inp) return;
  fichaFtds[inp.dataset.ftd] = inp.value;
  refrescarPh(inp);
  // Repintar aquí movería el foco a media escritura. La nota se actualiza al
  // cambiar, que es cuando la fecha ya está completa.
});
$("fFtds").addEventListener("change", e => {
  if (e.target.closest("input[data-ftd]")) pintarFtds();
});
$("fFtds").addEventListener("click", e => {
  const b = e.target.closest("[data-quitarftd]");
  if (!b) return;
  delete fichaFtds[b.dataset.quitarftd];
  pintarFtds();
});
$("fFtdAdd").addEventListener("click", e => {
  const b = e.target.closest("[data-addftd]");
  if (!b) return;
  fichaFtds[b.dataset.addftd] = "";
  pintarFtds();
});

/* El nivel decide QUÉ MÁS se pregunta, así que va primero y como fichas: un
   <select> escondía esa consecuencia detrás de un desplegable cerrado.
   `fMem` sigue existiendo como campo oculto, así que todo lo que lee el nivel
   (guardado, conversión) lo lee igual que antes. */
function ponerNivel(sel) {
  $("fMem").value = sel;
  $("fNiveles").innerHTML = NIVELES.map(m =>
    `<button type="button" class="nivchip ${CLASE_NIVEL[m]}${m === sel ? " on" : ""}" data-niv="${m}">${m}</button>`
  ).join("");
  // Un lead LLEGA; de Beca en adelante, INGRESA A LA COMUNIDAD. Son dos fechas
  // distintas y nunca coexisten: pedir las dos hacía que se llenara la que no
  // tocaba. (La misma columna `creado` guarda las dos; solo cambia la etiqueta.)
  const lead = sel === "Lead";
  $("rowCreado").classList.toggle("hidden", !lead);
  $("rowComunidad").classList.toggle("hidden", lead);
  // Pasar a Lead VACÍA los FTD, no solo esconde el bloque. Esconder no es
  // borrar: al salir de Lead el formulario rellena la fecha de hoy, y si se
  // volvía a Lead esa fecha seguía viva, invisible, y se guardaba — el Lead
  // terminaba contando como FTD del mes. Nada se pierde en el ida y vuelta,
  // porque volver a salir de Lead la repone.
  if (lead && Object.keys(fichaFtds).length) { fichaFtds = {}; pintarFtds(); }
  // Un Lead no tiene FTD, así que la casilla de «ya contado» tampoco aplica.
  refrescarCasillaFtd();
}

/* ---------- registrar desde un chat reciente ----------

   WhatsApp dejó de mostrar el número de quien escribe: con identidad oculta
   —y con los nombres de usuario, desplegados por países desde julio de 2026—
   el agente ve un nombre pero no puede copiar un número que no aparece.

   El bridge sí lo sabe (whatsmeow guarda el mapa identidad→teléfono), y el
   worker lo publica en `chats_recientes`. Esto solo lo lee y rellena el
   formulario; el alta sigue siendo la de siempre.

   Lo que se ofrece son los chats del WHATSAPP DEL AGENTE que consulta: el RLS
   de la tabla es `owner_id = auth.uid()`, sin `puede_ver_de`. Un director no
   ve los chats de su equipo — supervisa clientes, no su agenda personal. */
let chatsCache = [];

// El teléfono se compara SIEMPRE por dígitos: la tabla guarda '+57300…' y un
// cliente viejo pudo quedar con espacios o guiones. Comparar el texto crudo
// daría por «no registrado» a alguien que sí está.
const soloDigitos = t => (t || "").replace(/\D/g, "");

function pintarChats() {
  const q = normBusqueda($("chatBuscar").value);
  // Ya registrados: se comparan contra TODA la cartera visible, no solo contra
  // el módulo abierto. Ofrecer a alguien que ya existe como lead terminaría en
  // un duplicado con otro nivel.
  const registrados = new Set(state.clientes.map(c => soloDigitos(c.tel)).filter(Boolean));
  // Los sin número se reconocen por su identidad oculta. La de un chat con
  // número también cuenta: alguien registrado sin número cuyo teléfono se
  // resolvió después no debe ofrecerse como si fuera nuevo.
  const lids = new Set(state.clientes.map(c => c.waLid).filter(Boolean));
  const libres = chatsCache.filter(c => !(c.lid && lids.has(c.lid))
    && (c.telefono ? !registrados.has(soloDigitos(c.telefono)) : true));
  const vis = q
    ? libres.filter(c => normBusqueda(c.nombre_wa || "").includes(q) || soloDigitos(c.telefono).includes(soloDigitos(q) || "\u0000")
      // Muchos sin número tampoco tienen nombre: buscar «sin número» los junta.
      || (!c.telefono && "sin numero visible".includes(q)))
    : libres;

  if (!vis.length) {
    const motivo = !chatsCache.length
      ? "No hay chats recientes. Aparecen aquí unos minutos después de que alguien te escriba."
      : libres.length
        ? "Ningún chat coincide con esa búsqueda."
        : "Ya tienes registrados a todos los que te escribieron.";
    $("chatLista").innerHTML = `<div class="vacio">${motivo}</div>`;
    return;
  }
  // Sin tope de 120: los sin número suelen ser chats más viejos y quedaban
  // por debajo del corte. Son a lo sumo 300 + 300 filas, que se pintan sin problema.
  $("chatLista").innerHTML = vis.map(c => `
    <button type="button" class="chatfila" data-tel="${esc(c.telefono || "")}" data-lid="${esc(c.telefono ? "" : c.lid)}" data-nom="${esc(c.nombre_wa || "")}">
      <span class="chatnom">${esc(c.nombre_wa || "Sin nombre en WhatsApp")}</span>
      <span class="chatmeta">${c.telefono
        ? `${esc(c.telefono)} · ${fechaCorta(c.ultimo_en)}`
        // Sin número, la hora es lo único que queda para reconocer el chat
        // (sobre todo si tampoco hay nombre): «te escribió hoy a las 3:40».
        : `<span class="chatsintel">Sin número visible</span> · ${fechaCorta(c.ultimo_en)} ${horaCorta(c.ultimo_en)}`}</span>
    </button>`).join("");
}

function horaCorta(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" });
}

// Identidad oculta del chat sin número elegido en el selector. Viaja al alta
// como `wa_lid`; se limpia al abrir y cerrar el formulario.
let chatLid = null;
function ponerChatLid(lid) {
  chatLid = lid || null;
  $("fLidAyuda").classList.toggle("hidden", !chatLid);
}

// «hoy» / «ayer» / «12 ago» — la fecha exacta no aporta para reconocer un chat.
function fechaCorta(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const dias = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  if (dias < 7) return `hace ${dias} días`;
  return d.toLocaleDateString("es-CO", { day: "numeric", month: "short" });
}

async function abrirChats() {
  $("chatBuscar").value = "";
  $("chatLista").innerHTML = `<div class="vacio">Buscando tus chats…</div>`;
  $("chatOverlay").classList.add("open");
  try {
    chatsCache = await cargarChatsRecientes();
  } catch (e) {
    chatsCache = [];
    $("chatLista").innerHTML = `<div class="vacio">No pude leer tus chats recientes.</div>`;
    return;
  }
  pintarChats();
}

function cerrarChats() { $("chatOverlay").classList.remove("open"); }

$("btnDesdeChat").onclick = abrirChats;
$("chatCerrar").onclick = cerrarChats;
$("chatOverlay").onclick = e => { if (e.target.id === "chatOverlay") cerrarChats(); };
$("chatBuscar").oninput = pintarChats;

$("chatLista").onclick = e => {
  const fila = e.target.closest(".chatfila");
  if (!fila) return;
  // Elegir otro chat reemplaza al anterior: el número y el vínculo sin número
  // nunca pueden quedar de dos personas distintas.
  $("fTel").value = fila.dataset.tel;
  ponerChatLid(fila.dataset.lid);
  paisDesdeTel();
  // El nombre de WhatsApp es un punto de partida, no la verdad: el agente lo
  // corrige si hace falta. Por eso no se pisa un nombre ya escrito.
  if (!$("fNombre").value.trim() && fila.dataset.nom) $("fNombre").value = fila.dataset.nom;
  cerrarChats();
  $("fNombre").focus();
};

/* ---------- estado activa/inactiva en el perfil ---------- */

// Un solo selector con los motivos aplanados, en vez de una casilla más un
// selector que aparece: el motivo no cambia el comportamiento —los cuatro
// excluyen igual— así que no merece un control aparte.
function pintarSelectorEstado(c) {
  $("fEstado").innerHTML =
    `<option value="">Activa · recibe mensajes</option>`
    + MOTIVOS_INACTIVO.map(([v, l]) =>
      `<option value="${v}">Inactiva · ${esc(l)}</option>`).join("");
  $("fEstado").value = esInactivo(c) ? (c.inactivoMotivo || "otro") : "";
  pintarAyudaEstado(c && c.inactivoDesde);
}

// La fecha de cuándo se marcó es la que ya está guardada: cambiar el motivo no
// la reinicia, porque lo que importa es desde cuándo dejó de recibir mensajes.
function pintarAyudaEstado(desde) {
  const el = $("fEstadoAyuda"), inactiva = $("fEstado").value !== "";
  if (!inactiva) { el.textContent = "Aparece en la lista y puede recibir mensajes."; return; }
  const d = desde ? new Date(desde) : null;
  el.textContent = "No aparece para programar ni en masivos. Conserva su historial y sus ventas."
    + (d ? ` Inactiva desde el ${d.toLocaleDateString("es-CO")}.` : "");
}

/* ---------- desfase horario en el perfil ---------- */

// "" es un valor distinto de "0": sin definir se sigue anunciando hora Colombia.
// Las opciones van agrupadas por DIRECCIÓN porque el signo por sí solo no dice
// nada: «−1 h» no se lee como «allá es más temprano» hasta que alguien lo pone
// en palabras.
function pintarSelectorTz(valor) {
  const grupo = (etiqueta, mins) =>
    `<optgroup label="${etiqueta}">` + mins.map(m =>
      `<option value="${m}">${esc(etiquetaOffset(m))}</option>`).join("") + `</optgroup>`;
  const atras = OPCIONES_TZ.filter(m => m < 0).sort((a, b) => b - a);   // −30 min primero
  const adelante = OPCIONES_TZ.filter(m => m > 0);

  $("fTz").innerHTML =
    `<option value="">Sin definir · se anuncia hora Colombia</option>`
    + `<option value="0">Igual que Colombia</option>`
    + grupo("Va atrasada (allá es más temprano)", atras)
    + grupo("Va adelantada (allá es más tarde)", adelante);
  $("fTz").value = (valor === null || valor === undefined) ? "" : String(valor);
  pintarEjemploTz();
}

// Ejemplo vivo con la hora de AHORA. Es lo único que delata un signo invertido
// («+6» cuando era «−6») antes de que el error salga por WhatsApp.
function pintarEjemploTz() {
  const v = $("fTz").value, prev = $("fTzPrev");
  if (v === "") {
    prev.textContent = "Los mensajes dirán la hora de Colombia y la persona la convierte.";
    return;
  }
  const off = Number(v), ahora = new Date().toISOString();
  prev.textContent = off === 0
    ? "Tiene la misma hora que tú."
    : `Si aquí son las ${horaDeCliente(ahora, 0)}, para esta persona son las ${horaDeCliente(ahora, off)}`;
}

function abrirPerfil(c) {
  state.cliEdit = c.id;
  $("cliTitulo").textContent = "Perfil de " + c.nombre;
  $("btnDesdeChat").classList.add("hidden");
  ponerChatLid(null);
  $("fNombre").value = c.nombre; $("fPais").value = c.pais || ""; $("fTel").value = c.tel || "";
  pintarSelectorTz(c.tzOff);
  pintarSelectorEstado(c);
  ponerNivel(c.mem);
  $("fCreado").value = c.creado || ""; $("fUpgrade").value = c.upgradeFecha || "";
  refrescarPh($("fCreado"));
  fichaFtds = { ...(c.ftds || {}) };
  pintarFtds();
  $("fNota").value = c.nota || "";
  // Al editar se precarga el dueño actual: el director también puede
  // reasignar un cliente a otro agente de su equipo.
  renderDueno(c.owner_id);
  construirActividades(c);
  pintarBajarPerfil(c);
  pintarSegPerfil(c);
  pintarContactoPerfil(c);
  pintarVentaPerfil(c);
  $("overlay").classList.add("open");
}

// Necesidad y recomendación (las celdas de la vista Tabla). Solo al editar:
// se guardan campo por campo y una ficha nueva todavía no tiene fila.
function pintarVentaPerfil(c) {
  const ver = !!c && !esLead(c);
  $("fVentaRow").classList.toggle("hidden", !ver);
  const nec = $("fNecesidad"), rec = $("fRecomendacion");
  nec.value = ver ? c.necesidad || "" : "";
  rec.value = ver ? c.recomendacion || "" : "";
  rec.placeholder = ver ? recomendacionAuto(embudo(c)) || "Escribe la recomendación" : "";
  nec.onchange = ver ? () => guardarCampo(c, "necesidad", nec.value, render) : null;
  rec.onchange = ver ? () => guardarCampo(c, "recomendacion", rec.value, render) : null;
}

// WhatsApp, llamar, copiar y Eliminar en el perfil. Salieron de la tarjeta de
// Comunidad, que ya no se despliega (13/11/2026).
function pintarContactoPerfil(c) {
  const box = $("fContacto");
  box.innerHTML = c?.tel ? `<span class="fclbl">${esc(c.tel)}</span>${contacto(c)}` : "";
  box.classList.toggle("hidden", !c?.tel);
  const cn = box.querySelector(".copynum"); if (cn) cn.onclick = () => copyNum(cn.dataset.num);
  $("fBorrar").classList.toggle("hidden", !c);
  $("fBorrar").onclick = c ? async () => { if (await borrarCliente(c)) cerrarM(); } : null;
}

// «Enviar seguimiento» en el Perfil: el modal de envío se abre ENCIMA (va
// después en el DOM), así el perfil y lo que se esté editando siguen ahí.
function pintarSegPerfil(c) {
  const row = $("fSegRow");
  const ver = !!c && recibeSegLead(c);
  row.classList.toggle("hidden", !ver);
  if (!ver) { row.innerHTML = ""; return; }
  row.innerHTML = btnEnviarSeg("lbtn hsegenv");
  row.querySelector("button").onclick = () => abrirSegDe(c, render);
}

function pintarBajarPerfil(c) {
  const row = $("fBajarRow");
  const ver = !!c && porBajar(c);
  row.classList.toggle("hidden", !ver);
  if (!ver) { row.innerHTML = ""; return; }
  row.innerHTML = `<button type="button" class="lbtn hbajar">${ICO_BAJAR}Bajado a WA</button><span>Lead de HighLevel: márcalo cuando ya te escriba por WhatsApp.</span>`;
  row.querySelector("button").onclick = () =>
    marcarBajo(crmDe(c), () => { pintarBajarPerfil(c); render(); });
}

function construirActividades(c) {
  // Desde 12/11/2026 el perfil ya no lista servicios ni actividades puntuales
  // (decisión de Sanviv): la lista de Comunidad resume lo que importa en las
  // etapas de venta. Queda solo el embudo para CORREGIR una etapa, con la
  // Básica (`acc.nivel0`) delante porque sin la lista de servicios no habría
  // otro sitio donde arreglarla.
  const z = c.zooms || {};
  const bas = c.acc?.[SERVICIO_BASICA] || "";
  // Operativa (13/11/2026): cualquiera de las tres operativas con Juan Facundo.
  const ope = fechaServicio(c, "o") || "";
  const hechos = ZOOMS.filter(([k]) => (z[k] || {}).e === "hecha").length + (bas ? 1 : 0) + (ope ? 1 : 0);
  $("fActividades").innerHTML = `<details class="punacc zoomacc">
      <summary><span class="pat">◎ Embudo de venta</span><span class="pcn">${hechos}/${ZOOMS.length + 2}</span></summary>
      <div class="punbody">
        <div class="msgshelp">Se marcan solos al ponerle asistencia a la actividad. Aquí se corrigen, o tocando la etapa en la lista de Comunidad.</div>
        <div class="actrow zrow">
          <span class="an">Básica (Nivel 0 a Avanzado)</span>
          <span class="zbas">${bas ? "✓ Asistió" : "Pendiente"}</span>
          <input type="date" data-zbas value="${esc(bas)}">
        </div>
        <div class="actrow zrow">
          <span class="an">Operativa en Vivo (en Vivo, VIP u Oro)</span>
          <span class="zbas">${ope ? "✓ Asistió" : "Pendiente"}</span>
          <input type="date" data-zope value="${esc(ope)}">
        </div>
        ${ZOOMS.map(([k, lbl]) => {
          const zz = z[k] || {};
          return `<div class="actrow zrow">
            <span class="an">${lbl}</span>
            <select data-zest="${k}" title="Estado">
              <option value="" ${!zz.e || zz.e === "pendiente" ? "selected" : ""}>Pendiente</option>
              <option value="hecha" ${zz.e === "hecha" ? "selected" : ""}>✓ Hecho</option>
              <option value="no_asistio" ${zz.e === "no_asistio" ? "selected" : ""}>✕ No asistió</option>
            </select>
            <input type="date" data-zf="${k}" value="${esc(zz.f || "")}">
          </div>`;
        }).join("")}
      </div>
    </details>`;

  // Guardar el embudo. Vaciar la fecha y dejar «Pendiente» borra la etapa: es
  // la única forma de deshacer un zoom marcado por error.
  const guardarZoom = async () => {
    const nuevo = {};
    for (const [k] of ZOOMS) {
      const e = $("fActividades").querySelector(`[data-zest="${k}"]`).value;
      const f = $("fActividades").querySelector(`[data-zf="${k}"]`).value;
      if (e || f) nuevo[k] = { ...(f ? { f } : {}), ...(e ? { e } : { e: "pendiente" }) };
    }
    c.zooms = nuevo;
    if (await dbPatch(c, { zooms: nuevo })) { toast("Embudo actualizado"); render(); }
  };
  $("fActividades").querySelectorAll("[data-zest],[data-zf]")
    .forEach(el => el.onchange = guardarZoom);

  // La Básica es asistencia a un servicio del catálogo: vaciar la fecha la borra.
  $("fActividades").querySelector("[data-zbas]").onchange = async e => {
    const v = e.target.value;
    c.acc = { ...(c.acc || {}) };
    if (v) c.acc[SERVICIO_BASICA] = v; else delete c.acc[SERVICIO_BASICA];
    if (await dbPatch(c, { acc: c.acc })) { toast("Embudo actualizado"); construirActividades(c); render(); }
  };
  // Operativa: corrige la operativa de la que viene la fecha (o la «en Vivo»
  // si no había); vaciarla quita la asistencia a las tres.
  $("fActividades").querySelector("[data-zope]").onchange = async e => {
    const v = e.target.value;
    const de = SERVICIOS_OPERATIVA.find(s => c.acc?.[s] && c.acc[s] === ope) || SERVICIOS_OPERATIVA[0];
    c.acc = { ...(c.acc || {}) };
    if (v) c.acc[de] = v; else SERVICIOS_OPERATIVA.forEach(s => delete c.acc[s]);
    if (await dbPatch(c, { acc: c.acc })) { toast("Embudo actualizado"); construirActividades(c); render(); }
  };
}

function cerrarM() {
  $("overlay").classList.remove("open"); state.cliEdit = null;
  ponerChatLid(null);
  ["fNombre", "fPais", "fTel", "fNota", "fCreado", "fUpgrade"].forEach(i => $(i).value = "");
  refrescarPh($("fCreado"));
  fichaFtds = {};
  pintarFtds();
  pintarSelectorTz(null);
  pintarSelectorEstado(null);
  ponerNivel(state.modulo === "leads" ? "Lead" : "Beca");
  $("fActividades").innerHTML = "";
  pintarBajarPerfil(null);
  pintarSegPerfil(null);
  pintarContactoPerfil(null);
  pintarVentaPerfil(null);
}

// Selector de dueño: solo tiene sentido para un director, que es el único que
// puede crear clientes a nombre de otra persona (los de SU equipo). Para los
// demás la fila queda oculta y el dueño lo pone la base (auth.uid()).
function renderDueno(seleccionado) {
  const row = $("fDuenoRow"), sel = $("fDueno");
  const puede = state.me.role === "director" && state.equipo.length > 1;
  row.classList.toggle("hidden", !puede);
  if (!puede) { sel.innerHTML = ""; return; }
  sel.innerHTML = state.equipo.map(m =>
    `<option value="${m.id}">${esc(m.nombre)}${m.yo ? " (yo)" : ""}</option>`).join("");
  sel.value = seleccionado || state.me.id;
}

$("abrirModal").onclick = () => {
  state.cliEdit = null;
  $("cliTitulo").textContent = state.modulo === "leads" ? "Nuevo lead" : "Nuevo cliente";
  $("btnDesdeChat").classList.remove("hidden");
  ponerChatLid(null);
  ["fNombre", "fPais", "fTel", "fNota", "fCreado", "fUpgrade"].forEach(i => $(i).value = "");
  refrescarPh($("fCreado"));
  // Un cliente nuevo de comunidad viene de un FTD, así que la fila del broker
  // vigente se abre sola —vacía, sin fecha inventada— para que el campo esté a
  // la vista en vez de escondido detrás de un botón de «agregar».
  fichaFtds = state.modulo === "leads" ? {} : { [BROKERS[0].id]: "" };
  pintarFtds();
  pintarSelectorTz(null);
  pintarSelectorEstado(null);
  ponerNivel(state.modulo === "leads" ? "Lead" : "Beca");
  $("fActividades").innerHTML = "";
  pintarBajarPerfil(null);
  pintarSegPerfil(null);
  renderDueno(state.me.id);
  import("./ftd.js").then(m => m.pintarCasillaFtd());
  $("overlay").classList.add("open");
};
$("fTz").onchange = pintarEjemploTz;

/* País (y hora) a partir del prefijo del número, solo para Colombia y México,
   que son casi todas las personas. Corre al escribir el número, así que en un
   perfil existente solo actúa si el agente cambia el teléfono.
   Colombia tiene un único huso, así que su diferencia es siempre 0. México NO
   toca la hora: tiene varios husos y adivinar fallaría en silencio (ver
   OPCIONES_TZ en state.js).
   Se exige el largo de un número internacional completo (57/52 + 10 dígitos,
   o 521 + 10 en México) para no confundir un número local que empiece igual. */
function paisDesdeTel() {
  const d = $("fTel").value.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("57")) {
    $("fPais").value = "Colombia";
    $("fTz").value = "0";
    pintarEjemploTz();
  } else if ((d.length === 12 || d.length === 13) && d.startsWith("52")) {
    $("fPais").value = "México";
  }
}
$("fTel").oninput = paisDesdeTel;
$("fEstado").onchange = () => {
  const c = state.cliEdit ? state.clientes.find(x => x.id === state.cliEdit) : null;
  pintarAyudaEstado(c && c.inactivoDesde);
};
$("cerrarModal").onclick = cerrarM;
$("cerrarModalX").onclick = cerrarM;
$("overlay").onclick = e => { if (e.target.id === "overlay") cerrarM(); };

$("fNiveles").onclick = e => {
  const ficha = e.target.closest(".nivchip");
  if (!ficha) return;
  const antes = $("fMem").value, ahora = ficha.dataset.niv;
  if (antes === ahora) return;
  ponerNivel(ahora);
  // Salir de Lead ES la conversión, y una conversión sin FTD no existe: se abre
  // el depósito en el broker vigente con la fecha de hoy. Si ya traía alguno no
  // se toca — puede ser alguien que vuelve a Lead y regresa.
  if (antes === "Lead" && !Object.values(fichaFtds).some(Boolean)) {
    fichaFtds[BROKERS[0].id] = hoyISO();
    pintarFtds();
    if (state.cliEdit) toast(`Se convertirá a ${ahora} al guardar ✓`);
  }
};

$("guardarBtn").onclick = async () => {
  // El botón se bloquea ANTES de cualquier `await`. Sin esto, un doble clic
  // ejecutaba el guardado dos veces: las dos lecturas de `state.clientes`
  // ocurrían antes de que ninguna inserción llegara, así que la comprobación de
  // teléfono repetido pasaba en ambas y se creaban dos personas. Pasó de
  // verdad: tres pares en la base, creados con 8, 64 y 163 ms de diferencia.
  //
  // Un botón deshabilitado no despacha clics, y el bloqueo es síncrono, así que
  // el segundo clic no encuentra nada que disparar.
  const btn = $("guardarBtn");
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = "Guardando…";
  // `finally` y no al final del cuerpo: si algo falla a mitad, el botón tiene
  // que volver a servir o el formulario queda muerto con los datos escritos.
  try {
    await guardarCliente();
  } finally {
    btn.disabled = false;
    // Literal, no lo que hubiera antes en el DOM: si por lo que sea el botón
    // quedara en «Guardando…», restaurar «lo anterior» dejaría ese texto pegado.
    btn.textContent = "Guardar";
  }
};

async function guardarCliente() {
  const nombre = $("fNombre").value.trim();
  if (!nombre) { toast("Falta el nombre"); return; }
  const telN = $("fTel").value.replace(/\D/g, "");

  // ¿A nombre de quién queda? Solo un director elige; el resto son sus propios.
  const eligeDueno = !$("fDuenoRow").classList.contains("hidden") && $("fDueno").value;
  const dueno = eligeDueno || state.me.id;
  const ajeno = dueno !== state.me.id;
  const deQuien = ajeno ? (state.perfiles[dueno] || "ese agente") : null;

  // Duplicados: se comparan contra los contactos DEL DUEÑO elegido, no contra
  // los de quien está escribiendo. Mismo teléfono bloquea, mismo nombre advierte.
  const suyos = state.clientes.filter(x => x.owner_id === dueno && x.id !== state.cliEdit);
  if (telN) {
    const dupTel = suyos.find(x => (x.tel || "").replace(/\D/g, "") === telN);
    if (dupTel) {
      toast(ajeno
        ? `⚠ ${deQuien} ya tiene ese número (${dupTel.nombre})`
        : `⚠ Ese número ya es de ${dupTel.nombre}`);
      return;
    }
  }
  // Mismo chat sin número: bloquea igual que un número repetido (la base lo
  // sostiene con un índice único). Solo al crear: editar no toca el vínculo.
  const lid = state.cliEdit ? null : chatLid;
  if (lid) {
    const dupLid = suyos.find(x => x.waLid === lid);
    if (dupLid) { toast(`⚠ Ese chat ya está registrado como ${dupLid.nombre}`); return; }
  }
  const dupNom = suyos.find(x => norm(x.nombre) === norm(nombre));
  if (dupNom && !confirm(ajeno
    ? `${deQuien} ya tiene un contacto llamado «${dupNom.nombre}». ¿Guardar de todas formas?`
    : `Ya tienes un contacto llamado «${dupNom.nombre}». ¿Guardar de todas formas?`)) return;

  const datos = {
    nombre, pais: $("fPais").value.trim(), tel: telN ? "+" + telN : "",
    tzOff: $("fTz").value === "" ? null : Number($("fTz").value),
    // Al marcar inactiva se sella la fecha; al reactivar se limpian los dos.
    // Cambiar solo el motivo conserva la fecha original: lo que interesa es
    // desde cuándo dejó de recibir mensajes, no cuándo se reclasificó.
    ...(() => {
      const motivo = $("fEstado").value;
      const previa = state.cliEdit
        ? (state.clientes.find(x => x.id === state.cliEdit) || {}).inactivoDesde
        : null;
      return motivo
        ? { inactivoDesde: previa || new Date().toISOString(), inactivoMotivo: motivo }
        : { inactivoDesde: null, inactivoMotivo: null };
    })(),
    mem: $("fMem").value, creado: $("fCreado").value || "",
    // Una fila sin fecha es una que se agregó y no se llenó: no es un depósito y
    // no puede viajar a la base, donde el CHECK la rechazaría.
    ...(() => {
      const limpios = Object.fromEntries(Object.entries(fichaFtds).filter(([, f]) => f));
      // Segundo cinturón sobre lo mismo: ser Lead SIGNIFICA no haber hecho FTD.
      // La base lo sostiene con un CHECK; esto evita que el guardado falle con
      // un error crudo de Postgres en vez de hacer lo correcto.
      const ftds = $("fMem").value === "Lead" ? {} : limpios;
      // `comunidadDesde` lo calcula el trigger, pero la copia en memoria no se
      // entera hasta recargar. Se refleja el mismo cálculo aquí para que la
      // ficha y la lista no muestren la fecha vieja hasta el próximo F5.
      return { ftds, comunidadDesde: Object.values(ftds).sort()[0] || "" };
    })(),
    upgradeFecha: $("fUpgrade").value || "",
    nota: $("fNota").value.trim(),
    ...(eligeDueno ? { owner_id: eligeDueno } : {}),
  };
  if (state.cliEdit) {
    const c = state.clientes.find(x => x.id === state.cliEdit);
    Object.assign(c, datos);
    if (await dbPatch(c, mapAEditar(c))) toast("Perfil actualizado ✓");
  } else {
    const nuevo = await dbInsert({ ...datos, acc: {}, ...(lid ? { waLid: lid } : {}) });
    if (nuevo) {
      state.clientes.push(nuevo);
      // Si el cliente NO estaba en los FTD ya declarados, sube el declarado.
      await (await import("./ftd.js")).trasCrearCliente(nuevo);
      const qué = datos.mem === "Lead" ? "Lead" : "Cliente";
      toast(ajeno ? `${qué} agregado a nombre de ${deQuien} ✓` : `${qué} agregado ✓`);
    }
  }
  cerrarM(); render();
}

/* ================= CATÁLOGO (solo director) ================= */
$("btnCat").onclick = () => { renderCat(); $("catOverlay").classList.add("open"); };
$("catCerrar").onclick = () => $("catOverlay").classList.remove("open");
$("catOverlay").onclick = e => { if (e.target.id === "catOverlay") $("catOverlay").classList.remove("open"); };

function renderCat() {
  $("catLista").innerHTML = state.catalogo.map((g, gi) => `
    <div class="catgrupo">
      <h3>${esc(g.g)}
        <button data-gren="${gi}">✎</button>
        ${g.items.length === 0 ? `<button data-gdel="${gi}" style="color:var(--bad)">✕</button>` : ''}
      </h3>
      <div class="catitems" data-gi="${gi}">
      ${g.items.map((s, si) => `
        <div class="catrow" data-si="${si}">
          <span class="drag" title="Arrastra para reordenar">☰</span>
          <span class="cn">${esc(s.n)}</span>
          ${s.img ? `<span class="stag img" title="Tiene imagen">🖼</span>` : ''}
          ${s.tier ? `<span class="stag ${s.tier}">${s.tier === 'oro' ? 'ORO' : 'VIP'}</span>` : ''}
          <button data-e="${gi}:${si}">✎</button>
          <button class="cdel" data-d="${gi}:${si}">✕</button>
        </div>`).join("") || `<div style="font-size:.78rem;color:var(--muted);padding:4px">Grupo vacío — elimínalo con ✕</div>`}
      </div>
    </div>`).join("");
  $("cGroup").innerHTML = state.catalogo.map((g, i) => `<option value="${i}">${esc(g.g)}</option>`).join("");

  const save = () => { guardarCatalogo(); renderCat(); render(); };
  $("catLista").querySelectorAll("[data-gren]").forEach(b => b.onclick = () => { const gi = +b.dataset.gren; const n = prompt("Nuevo nombre del grupo:", state.catalogo[gi].g); if (n && n.trim()) { state.catalogo[gi].g = n.trim(); save(); } });
  $("catLista").querySelectorAll("[data-gdel]").forEach(b => b.onclick = () => { const gi = +b.dataset.gdel; if (confirm(`¿Eliminar el grupo «${state.catalogo[gi].g}»?`)) { state.catalogo.splice(gi, 1); save(); } });
  $("catLista").querySelectorAll("[data-e]").forEach(b => b.onclick = () => {
    const [gi, si] = b.dataset.e.split(":").map(Number); state.srvEdit = { gi, si };
    const s = state.catalogo[gi].items[si];
    $("eName").value = s.n;
    $("eGroup").innerHTML = state.catalogo.map((g, i) => `<option value="${i}" ${i === gi ? 'selected' : ''}>${esc(g.g)}</option>`).join("");
    $("eTier").value = s.tier || "";
    setImgPreview(s.img);
    $("srvOverlay").classList.add("open");
  });
  $("catLista").querySelectorAll("[data-d]").forEach(b => b.onclick = () => {
    const [gi, si] = b.dataset.d.split(":").map(Number); const s = state.catalogo[gi].items[si];
    if (!confirm(`¿Eliminar «${s.n}» del catálogo?`)) return;
    state.catalogo[gi].items.splice(si, 1); save();
  });
  $("catLista").querySelectorAll(".catitems").forEach(cont => {
    const gi = +cont.dataset.gi;
    if (!state.catalogo[gi].items.length) return;
    Sortable.create(cont, {
      handle: ".drag", animation: 150, ghostClass: "sortable-ghost", chosenClass: "sortable-chosen",
      onEnd: (evt) => {
        if (evt.oldIndex === evt.newIndex) return;
        const it = state.catalogo[gi].items;
        const [moved] = it.splice(evt.oldIndex, 1);
        it.splice(evt.newIndex, 0, moved);
        guardarCatalogo(); renderCat(); render();
      },
    });
  });
}

// ---- imagen del servicio ----
function setImgPreview(url) {
  const img = $("eImgPreview"), del = $("eImgDel");
  if (url) {
    img.src = url + (url.includes("?") ? "" : "?v=" + Date.now());  // cache-bust solo en la vista
    img.classList.remove("hidden"); del.classList.remove("hidden");
  } else {
    img.src = ""; img.classList.add("hidden"); del.classList.add("hidden");
  }
  $("eImgEstado").textContent = "";
}

$("eImgPick").onclick = () => $("eImgFile").click();
$("eImgFile").onchange = async () => {
  const file = $("eImgFile").files[0];
  if (!file || !state.srvEdit) return;
  const { gi, si } = state.srvEdit, s = state.catalogo[gi].items[si];
  $("eImgEstado").textContent = "Subiendo…";
  try {
    const url = await subirImagenServicio(file, s.id), anterior = s.img;
    s.img = url;
    const guardado = await guardarCatalogo();
    // Solo después de que el catálogo apunte a la nueva: si se borrara antes,
    // un envío en curso resolvería una URL que ya no existe.
    if (guardado && anterior && anterior !== url) borrarImagenServicio(anterior).catch(() => {});
    setImgPreview(url);
    $("eImgEstado").textContent = "✓ Imagen guardada";
    renderCat();
  } catch (err) {
    $("eImgEstado").textContent = "⚠ " + err.message;
  } finally {
    $("eImgFile").value = "";
  }
};
$("eImgDel").onclick = async () => {
  if (!state.srvEdit) return;
  const { gi, si } = state.srvEdit, s = state.catalogo[gi].items[si];
  if (!s.img || !confirm("¿Quitar la imagen de este servicio?")) return;
  try { await borrarImagenServicio(s.img); } catch (e) { /* si ya no está, seguimos */ }
  delete s.img;
  await guardarCatalogo();
  setImgPreview(null);
  renderCat();
};

$("srvCerrar").onclick = () => { $("srvOverlay").classList.remove("open"); state.srvEdit = null; };
$("srvOverlay").onclick = e => { if (e.target.id === "srvOverlay") { $("srvOverlay").classList.remove("open"); state.srvEdit = null; } };
$("srvGuardar").onclick = () => {
  if (!state.srvEdit) return;
  const { gi, si } = state.srvEdit, s = state.catalogo[gi].items[si], n = $("eName").value.trim();
  if (!n) { toast("Falta el nombre"); return; }
  s.n = n; const t = $("eTier").value; t ? s.tier = t : delete s.tier;
  const ngi = +$("eGroup").value;
  if (ngi !== gi) { state.catalogo[gi].items.splice(si, 1); state.catalogo[ngi].items.push(s); }
  guardarCatalogo(); renderCat(); render();
  $("srvOverlay").classList.remove("open"); state.srvEdit = null; toast("Servicio actualizado ✓");
};
$("cAddBtn").onclick = () => {
  const n = $("cName").value.trim(); if (!n) { toast("Falta el nombre del servicio"); return; }
  const ng = $("cNewGroup").value.trim(); let g;
  if (ng) { g = { g: ng, items: [] }; state.catalogo.push(g); } else g = state.catalogo[+$("cGroup").value];
  const s = { id: uid("s"), n }; const t = $("cTier").value; if (t) s.tier = t;
  g.items.push(s); $("cName").value = ""; $("cNewGroup").value = "";
  guardarCatalogo(); renderCat(); render(); toast(`Servicio «${n}» agregado ✓`);
};


/* ---------- icono de información ---------- */
/* En escritorio basta el `:hover` del CSS, pero en un teléfono no hay hover:
   el toque alterna una clase. Va DELEGADO en el documento y no atado a cada
   icono porque hay bloques que se repintan enteros —el selector de hitos se
   redibuja en cada cambio— y un manejador puesto al iniciar se perdería.
   Sirve para cualquier `.infoi` que se agregue después, sin cablear nada. */
document.addEventListener("click", e => {
  const icono = e.target.closest(".infoi");
  // Casi siempre cuelga de un <label>: sin frenar la acción por defecto, tocar
  // la «i» alternaría la misma casilla que la explicación describe.
  if (icono) e.preventDefault();
  document.querySelectorAll(".infoi.abierto").forEach(i => {
    if (i !== icono) i.classList.remove("abierto");
  });
  if (icono) icono.classList.toggle("abierto");
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") document.querySelectorAll(".infoi.abierto").forEach(i => i.classList.remove("abierto"));
});
