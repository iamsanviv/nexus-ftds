// Seguimiento a leads: una serie de hasta 4 mensajes (saludo, video, pregunta…)
// a los leads elegidos, con TIPO de seguimiento y plantillas reutilizables.
//
// Es un masivo a leads, no una vía nueva de envío: los destinatarios salen de
// `destinatariosMasivo()` (el cuello del masivo) y la campaña va a la misma
// cola. Lo propio de esto:
//   · `campanas.lead_tipo` marca la campaña como seguimiento;
//   · cada fila lleva `cliente_id`, y la base anota el contacto en la ficha del
//     lead cuando el mensaje 1 SALE (trigger), no al programar;
//   · el mensaje 1 va como `masivo` (el tope diario lo frena) y del 2 al 4 como
//     `masivo_parte` (el tope no los corta). Si uno no sale, la base cancela
//     los siguientes de ese lead: o llega la serie entera o nada.
import { SB } from "./supabase.js";
import { formatoWa } from "./formatowa.js";
import { state, $, esc, toast, normBusqueda, esLead, componerMensaje,
  ACCEPT_ADJUNTO, validarAdjunto, mensajeErrorAdjunto, cuandoParte,
  horaDeCliente, etiquetaZona, recortar } from "./state.js";
import { subirImagenMensaje, guardarHistorialSegmento, cargarCola, simularCupo, avisoCupo, cargarPlantillasEnviadas } from "./data.js";
import { canalVinculado } from "./canal.js";
import { exigirAporte, manejarErrorEnvio, cupoMasivo, avisarCupo } from "./aporte.js";
import { destinatariosMasivo } from "./masivo.js";
import { crearBurbujas } from "./burbujas.js";
import { esAudioUrl } from "./grabadora.js";
import { TIPOS, TEMP, CATEGORIAS, categoria, temperatura, plantillaPara, llegada, fechaFilaHTML, filtroLlegada, enRangoLleg } from "./leads.js";

const MAX_MSGS = 4;
const nuevoBorrador = () => ({ id: null, nombre: "", tipo: null, modo: "usuario", espera_min: 0,
  escalona: false, publica: false, ajena: false, mensajes: [{ texto: "", media: null }] });

let plantillas = [];
let autores = {};   // id → nombre de quien publicó alguna plantilla
let bor = nuevoBorrador();      // lo que se está editando
let sel = new Set();            // leads elegidos: SIEMPRE arranca vacía
let fEtapa = "todas", fTemp = "todas", fLleg = null;
let cuando = "ahora";
let alTerminar = null;
let cola = null;    // cola del agente para prever el cupo; null mientras carga
let enviando = false;   // un envío en curso: ver enviar()

const primerNombre = n => (n || "").trim().split(/\s+/)[0];
const esVideo = u => /\.(mp4|mov)(\?|$)/i.test(u || "");
const nombreTipo = t => (TIPOS.find(x => x[0] === t) || [, t])[1];
// Etiqueta corta de cada etapa en la lista (la del riel de «Hoy»).
const ETQ = { pend: "Pendiente", posible: "Posible", venc: "Vencido", caido: "Caído", reg: "Registrado", hoy: "Llegó hoy", bajo: "Te escribió", ayer: "Llegó ayer", resto: "En espera" };

// Los leads a los que se les puede escribir: el cuello del masivo (propios, con
// teléfono, activos) y además que sigan siendo leads.
const universo = () => destinatariosMasivo(false).filter(esLead);
const visibles = () => {
  const q = normBusqueda($("ldBuscar").value);
  return universo().filter(c =>
    (fEtapa === "todas" || categoria(c) === fEtapa) &&
    (fTemp === "todas" || temperatura(c) === fTemp) &&
    enRangoLleg(llegada(c), fLleg) &&
    (!q || normBusqueda(c.nombre).includes(q)));
};

/* ---------- plantillas ---------- */
// El RLS devuelve las propias y las públicas de los demás. Las ajenas se usan
// tal cual (o se guardan como copia propia); editarlas o borrarlas solo puede
// su autor, y la base lo sostiene aunque el panel lo esconda.
async function cargarPlantillas() {
  const { data, error } = await SB.from("plantillas_lead")
    .select("id, owner_id, publica, nombre, tipo, mensajes, modo, espera_min, escalona").order("actualizado_en", { ascending: false });
  plantillas = error ? [] : (data || []);
  // Un agente no lee el perfil de otro: el nombre del autor llega por RPC.
  if (plantillas.some(esAjena)) {
    const { data: au } = await SB.rpc("autores_plantillas_publicas");
    autores = Object.fromEntries((au || []).map(a => [a.id, a.nombre]));
  }
  pintarPlantillas();
}
const esAjena = p => p.owner_id !== state.me.id;
function pintarPlantillas() {
  const opt = p => `<option value="${p.id}" ${p.id === bor.id ? "selected" : ""}>${esc(p.nombre)} · ${esc(nombreTipo(p.tipo))}${
    esAjena(p) ? ` · de ${esc(autores[p.owner_id] || "otro usuario")}` : p.publica ? " · pública" : ""}</option>`;
  const mias = plantillas.filter(p => !esAjena(p)), otras = plantillas.filter(esAjena);
  $("ldPlant").innerHTML = `<option value="">＋ Nueva (sin guardar)</option>`
    + (otras.length
      ? `<optgroup label="Mis plantillas">${mias.map(opt).join("")}</optgroup><optgroup label="Públicas de otros">${otras.map(opt).join("")}</optgroup>`
      : mias.map(opt).join(""));
  $("ldPlantBorrar").classList.toggle("hidden", !bor.id || bor.ajena);
  $("ldPlantGuardar").textContent = bor.ajena ? "Guardar como copia mía"
    : bor.id ? "Guardar cambios en la plantilla" : "Guardar como plantilla";
  // El select recorta nombres largos en móvil: el autor se repite debajo.
  const p = bor.ajena && plantillas.find(x => x.id === bor.id);
  $("ldPlantAutor").textContent = p ? `Plantilla pública de ${autores[p.owner_id] || "otro usuario"}: la usas con tus leads, pero solo su autor la edita.` : "";
  $("ldPlantAutor").classList.toggle("hidden", !p);
  // Publicar es del autor: en una ajena no hay nada que marcar.
  $("ldPublicaRow").classList.toggle("hidden", bor.ajena);
  $("ldPublica").checked = !!bor.publica;
}
function usarPlantilla(id) {
  const p = plantillas.find(x => x.id === id);
  bor = p ? { id: p.id, nombre: p.nombre, tipo: p.tipo, modo: p.modo, espera_min: p.espera_min || 0,
              escalona: !!p.escalona, publica: !!p.publica, ajena: esAjena(p),
              mensajes: p.mensajes.map(m => ({ texto: m.texto || "", media: m.media || null })) }
          : nuevoBorrador();
  $("ldNombre").value = bor.nombre;
  pintarPlantillas(); pintarTipos(); pintarMsgs(); pintarLista();
  burbujasLd.reset();
}

// Lo que se guarda o se envía. null = algo incompleto (ya se avisó).
function leerBorrador({ paraEnviar } = {}) {
  bor.nombre = $("ldNombre").value.trim();
  const mensajes = bor.mensajes.map(m => ({ texto: (m.texto || "").trim(), media: m.media || null }))
    .filter(m => m.texto || m.media);
  if (!mensajes.length) { toast("Escribe al menos un mensaje o adjunta un video"); return null; }
  if (!bor.tipo) { toast("Elige el tipo de seguimiento"); return null; }
  if (!paraEnviar && !bor.nombre) { toast("Ponle un nombre a la plantilla"); $("ldNombre").focus(); return null; }
  if (mensajes.some(m => /\{dia\}/.test(m.texto))) {
    // {hora}/{zona} SÍ funcionan (con una hora de referencia); {dia} no: un
    // seguimiento no cuelga de una actividad, así que no hay día de evento.
    toast("Un seguimiento no tiene día de evento: quita {dia}. Para la hora usa {hora}."); return null;
  }
  return { nombre: bor.nombre, tipo: bor.tipo, modo: bor.modo, espera_min: bor.espera_min || 0,
    escalona: !!bor.escalona, mensajes };
}

async function guardarPlantilla() {
  const d = leerBorrador(); if (!d) return;
  // La copia de una ajena nace privada: publicarla es decisión de su nuevo dueño.
  const campos = { ...d, publica: bor.ajena ? false : !!bor.publica, actualizado_en: new Date().toISOString() };
  const q = bor.id && !bor.ajena
    ? SB.from("plantillas_lead").update(campos).eq("id", bor.id).select("id").single()
    : SB.from("plantillas_lead").insert(campos).select("id").single();
  const { data, error } = await q;
  if (error) { toast("⚠ " + error.message); return; }
  const copia = bor.ajena;
  bor.id = data?.id || bor.id; bor.ajena = false; bor.publica = campos.publica;
  toast(copia ? `✓ Copia «${d.nombre}» guardada en tus plantillas` : `✓ Plantilla «${d.nombre}» guardada`);
  await cargarPlantillas();
}
// En una plantilla ya guardada, publicar o retirarla se aplica al momento: no
// obliga a «Guardar cambios» (que además guardaría ediciones a medio hacer).
// En un borrador sin guardar se aplica al guardarlo.
async function cambiarPublica() {
  const v = $("ldPublica").checked;
  if (!bor.id) { bor.publica = v; return; }
  const { error } = await SB.from("plantillas_lead").update({ publica: v }).eq("id", bor.id);
  if (error) { $("ldPublica").checked = !v; toast("⚠ " + error.message); return; }
  bor.publica = v;
  toast(v ? `✓ «${bor.nombre}» ahora es pública` : `✓ «${bor.nombre}» vuelve a ser solo tuya`);
  await cargarPlantillas();
}
async function borrarPlantilla() {
  if (!bor.id || bor.ajena || !confirm(`¿Borrar la plantilla «${bor.nombre}»? Los envíos ya programados no cambian.`)) return;
  const { error } = await SB.from("plantillas_lead").delete().eq("id", bor.id);
  if (error) { toast("⚠ " + error.message); return; }
  usarPlantilla(""); await cargarPlantillas();
}

/* ---------- editor ---------- */
function pintarTipos() {
  $("ldTipos").innerHTML = TIPOS.map(([k, n]) =>
    `<button type="button" class="lchip ${bor.tipo === k ? "on" : ""}" data-tipo="${k}">${n}</button>`).join("");
  $("ldTipos").querySelectorAll("[data-tipo]").forEach(b => b.onclick = () => { bor.tipo = b.dataset.tipo; pintarTipos(); });
}

// {hora}/{zona} funcionan igual que en el masivo: el agente elige UNA hora de
// referencia (p. ej. una sesión en vivo) y a cada persona le llega convertida a
// su huso. No hay {dia} porque un seguimiento no cuelga de una actividad.
const usaHora = t => /\{hora\}|\{zona\}/.test(t || "");
const serieUsaHora = () => bor.mensajes.some(m => usaHora(m.texto));
function instanteReferencia() {
  const hhmm = $("ldHoraRef").value;
  if (!hhmm) return null;
  // La fecha es la del envío (hoy, o la programada): «a las 7» de qué día, solo
  // importa para convertir husos; del instante solo se imprime la hora.
  const fecha = (cuando === "prog" && $("ldFecha").value)
    ? $("ldFecha").value
    : new Date().toISOString().slice(0, 10);
  const d = new Date(`${fecha}T${hhmm}:00`);   // hora local = Colombia
  return isNaN(d) ? null : d.toISOString();
}
// `crudo` deja los tokens a la vista en la previa mientras no haya hora elegida.
const resolverLead = (tpl, nombre, iso, tzOff, crudo = false) =>
  componerMensaje(tpl, {
    nombre: primerNombre(nombre),
    hora: iso ? horaDeCliente(iso, tzOff) : (crudo ? "{hora}" : ""),
    zona: iso ? etiquetaZona(tzOff) : (crudo ? "{zona}" : ""),
  });
const prev = t => resolverLead(t, "Ana", instanteReferencia(), null, true);

function pintarMsgs() {
  const cont = $("ldMsgs");
  cont.innerHTML = bor.mensajes.map((m, i) => `
    <div class="seriep" data-i="${i}">
      <div class="seriehd"><b>Mensaje ${i + 1}</b>
        ${bor.mensajes.length > 1 ? `<button type="button" class="tbtn" data-quitar style="color:var(--bad)">Quitar</button>` : ""}</div>
      <textarea rows="3" data-txt maxlength="4000" placeholder="${i === 0 ? "¡Hola {nombre}! …" : `Texto del mensaje ${i + 1}… (opcional si adjuntas un video)`}">${esc(m.texto)}</textarea>
      <div class="imgfield">
        ${m.media ? (esVideo(m.media) ? `<video class="imgprev" src="${esc(m.media)}" muted controls></video>`
                    : esAudioUrl(m.media) ? `<audio src="${esc(m.media)}" controls preload="none"></audio>`
                                      : `<img class="imgprev" src="${esc(m.media)}" alt="">`) : ""}
        <div class="imgbtns">
          <input type="file" data-file accept="${ACCEPT_ADJUNTO}" class="hidden">
          <button type="button" class="tbtn" data-pick>${m.media ? "Cambiar adjunto" : "Adjuntar imagen o video"}</button>
          ${m.media ? `<button type="button" class="tbtn" data-delmedia style="color:var(--bad)">Quitar adjunto</button>` : ""}
          <span class="imgestado" data-est></span>
        </div>
      </div>
      <div class="prevmsg" data-prev></div>
    </div>`).join("");

  $("ldMsgAdd").classList.toggle("hidden", bor.mensajes.length >= MAX_MSGS);
  const varios = bor.mensajes.length > 1;
  $("ldOpts").classList.toggle("hidden", !varios);
  $("ldModo").querySelectorAll("[data-modo]").forEach(b => b.classList.toggle("on", b.dataset.modo === bor.modo));
  const conMin = (bor.espera_min || 0) > 0;
  $("ldEsp").querySelectorAll("[data-esp]").forEach(b => b.classList.toggle("on", (b.dataset.esp === "min") === conMin));
  $("ldMinWrap").classList.toggle("hidden", !conMin);
  if (conMin) $("ldMin").value = bor.espera_min;
  // Escalonar entre leads solo tiene sentido en «por usuario» con minutos.
  const escVisible = bor.modo === "usuario" && conMin;
  $("ldEscWrap").classList.toggle("hidden", !escVisible);
  $("ldEsc").querySelectorAll("[data-esc]").forEach(b => b.classList.toggle("on", (b.dataset.esc === "1") === !!bor.escalona));
  // La hora de referencia solo se pide si algún mensaje menciona {hora}/{zona}.
  $("ldHoraRow").classList.toggle("hidden", !serieUsaHora());

  cont.querySelectorAll(".seriep").forEach(el => {
    const i = +el.dataset.i, m = bor.mensajes[i];
    const txt = el.querySelector("[data-txt]"), pv = el.querySelector("[data-prev]");
    const pintarPrev = () => { pv.innerHTML = m.texto.trim() ? formatoWa(prev(m.texto)) : ""; };
    pintarPrev();
    txt.oninput = () => { m.texto = txt.value; pintarPrev(); $("ldHoraRow").classList.toggle("hidden", !serieUsaHora()); };
    const q = el.querySelector("[data-quitar]");
    if (q) q.onclick = () => { bor.mensajes.splice(i, 1); pintarMsgs(); };
    const file = el.querySelector("[data-file]"), est = el.querySelector("[data-est]");
    el.querySelector("[data-pick]").onclick = () => file.click();
    const del = el.querySelector("[data-delmedia]");
    if (del) del.onclick = () => { m.media = null; pintarMsgs(); };
    file.onchange = async () => {
      const f = file.files[0]; if (!f) return;
      const v = validarAdjunto(f);
      if (!v.ok) { est.textContent = "⚠ " + v.error; file.value = ""; return; }
      est.textContent = v.esVideo ? "Subiendo video…" : "Subiendo…";
      try { m.media = await subirImagenMensaje(f); pintarMsgs(); }
      catch (err) { est.textContent = "⚠ " + mensajeErrorAdjunto(err); file.value = ""; }
    };
  });
}

// El editor que se ve. Escribe en `bor.mensajes`, la misma lista que se guarda
// en la plantilla y se envía: el mensaje 1 es `mensajes[0]` y el resto, las
// «partes». Una nota de voz es un mensaje con el audio en `media` y sin texto,
// así que viaja dentro de la plantilla como cualquier otro adjunto.
const burbujasLd = crearBurbujas("ldChat", {
  leer: () => ({ texto: bor.mensajes[0].texto, media: bor.mensajes[0].media, partes: bor.mensajes.slice(1) }),
  previa: txt => prev(txt),
  setTexto: v => { bor.mensajes[0].texto = v || ""; },
  setMedia: url => { bor.mensajes[0].media = url || null; },
  setPartes: arr => { bor.mensajes = [bor.mensajes[0], ...arr]; },
  // Las opciones de orden y pausa, la fila de la hora y el cupo dependen de
  // cuántos mensajes hay y de qué dicen.
  cambio: () => { pintarMsgs(); pintarConteo(); },
  ayuda: `Etiquetas: <code>{nombre}</code> <code>{hora}</code> <code>{zona}</code>. Variantes al azar con <code>{Hola|Buenas|Qué tal}</code>.`,
});
const cerrarLeads = () => { burbujasLd.reset(); $("ldOverlay").classList.remove("open"); };

/* ---------- destinatarios ---------- */
function pintarFiltros() {
  const u = universo();
  const chip = (attr, v, l, on, n) => `<button class="pill ${on ? "on" : ""}" ${attr}="${v}">${l}${n != null ? ` · ${n}` : ""}</button>`;
  $("ldEtapas").innerHTML = chip("data-et", "todas", "Todas las etapas", fEtapa === "todas")
    + CATEGORIAS.map(([k]) => chip("data-et", k, ETQ[k], fEtapa === k, u.filter(c => categoria(c) === k).length)).join("");
  $("ldTemps").innerHTML = chip("data-te", "todas", "Toda temperatura", fTemp === "todas")
    + Object.entries(TEMP).map(([k, l]) => chip("data-te", k, l, fTemp === k, u.filter(c => temperatura(c) === k).length)).join("");
  $("ldEtapas").querySelectorAll("[data-et]").forEach(b => b.onclick = () => { fEtapa = b.dataset.et; pintarFiltros(); pintarLista(); });
  $("ldTemps").querySelectorAll("[data-te]").forEach(b => b.onclick = () => { fTemp = b.dataset.te; pintarFiltros(); pintarLista(); });
  filtroLlegada($("ldLleg"), fLleg, r => { fLleg = r; pintarFiltros(); pintarLista(); });
}

function pintarLista() {
  const vis = visibles();
  $("ldLista").innerHTML = vis.length
    ? vis.map(c => { const t = temperatura(c), ya = plantillaPara(c, bor.id); return `
        <label class="seg-row ${ya ? "ldyafila" : ""}">
          <input type="checkbox" data-cid="${c.id}" ${sel.has(c.id) ? "checked" : ""}>
          <span class="nm">${esc(c.nombre)}</span>
          ${ya ? `<span class="ldya ${ya.recibida ? "" : "prog"}">${ya.recibida ? "Ya la recibió" : "Programada"}</span>` : ""}
          <span class="ldetq">${ETQ[categoria(c)]}</span>
          <span class="ltemp ${t}"><i></i>${TEMP[t]}</span>
          ${fechaFilaHTML(c)}
        </label>`; }).join("")
    : `<div class="naplica">${universo().length ? "Ningún lead en este filtro." : "No tienes leads con teléfono para escribirles."}</div>`;
  $("ldLista").querySelectorAll("input[data-cid]").forEach(inp => inp.onchange = () => {
    inp.checked ? sel.add(inp.dataset.cid) : sel.delete(inp.dataset.cid);
    pintarConteo();
  });
  pintarConteo();
}

// La selección cuenta solo a quien sigue en el universo: un lead que pasó a
// Beca o se marcó inactivo mientras el modal estaba abierto no se envía.
const elegidos = () => universo().filter(c => sel.has(c.id));
function pintarConteo() {
  const n = elegidos().length;
  $("ldCount").textContent = n ? `${n} de ${universo().length}` : "";
  $("ldFootN").textContent = n;
  $("ldEnviar").disabled = enviando || n === 0;
  pintarCuota();
}

// Aviso de cupo diario en la barra: si esta tanda no cabe, cuántos leads se
// quedarían sin el seguimiento (el tope cancela el mensaje 1 y con él la
// serie). Se simula sobre la cola real, contando lo que ya está por delante.
function pintarCuota() {
  const el = $("ldFootCuota"); if (!el) return;
  const sim = simCupo();
  if (!sim) { el.classList.add("hidden"); return; }
  const nf = sim.fueraNuevas.size, np = sim.fueraPrevias.length;
  el.textContent = nf ? `${nf} no saldrían: límite diario de ${sim.tope}` + (np ? ` · y ${np} ya programados tampoco` : "")
    : np ? `${np} ya programados dejarían de salir por el límite diario`
    : `hoy: ${sim.enviados} enviados + ${sim.enColaHoy} en cola` + (Number.isFinite(sim.tope) ? `, de ${sim.tope}` : "");
  el.classList.toggle("alerta", nf > 0 || np > 0);
  el.classList.remove("hidden");
}

// Momento de salida elegido; null si la fecha/hora programada aún no es válida.
function baseEnvio() {
  if (cuando !== "prog") return Date.now();
  const f = $("ldFecha").value, h = $("ldHora").value;
  const t = f && h ? new Date(`${f}T${h}:00`).getTime() : NaN;
  return isNaN(t) ? null : t;
}

// La tanda con los mismos tiempos con que se encolaría. Los mensajes vacíos
// del borrador no cuentan: `leerBorrador` los descarta al enviar.
function simCupo(lista = elegidos(), base = baseEnvio()) {
  if (!cola || base == null) return null;
  const msgs = bor.mensajes.filter(m => (m.texto || "").trim() || m.media);
  const P = Math.max(1, msgs.length), n = lista.length;
  const serie = P > 1 ? { modo: bor.modo, espera_min: bor.espera_min || 0, escalona: !!bor.escalona, partes: msgs.slice(1) } : null;
  const nuevas = [];
  lista.forEach((c, i) => { for (let k = 0; k < P; k++) nuevas.push({
    t: cuandoParte(serie, base, i, k, n), tipo: k === 0 ? "masivo" : "masivo_parte", serie: `n:${i}`,
  }); });
  return simularCupo(cola, nuevas);
}
function pintarCuando() {
  $("ldProgRow").classList.toggle("hidden", cuando !== "prog");
  $("ldCuando").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.cuando === cuando));
  const f = $("ldFecha").value, h = $("ldHora").value;
  $("ldFootCuando").textContent = cuando === "prog"
    ? (f && h ? `Programado para el ${f.slice(8, 10)}/${f.slice(5, 7)} a las ${h}` : "Elige fecha y hora")
    : "Se envía ahora mismo";
  $("ldEnviar").textContent = cuando === "prog" ? "Programar seguimiento" : "Enviar seguimiento";
  pintarCuota();
}

/* ---------- enviar ---------- */
// Candado tomado ANTES del primer `await` (DP-010): el botón se deshabilitaba
// después de `canalVinculado()` y del `confirm`, y un doble clic alcanzaba a
// entrar dos veces. Es lo que duplicó un masivo el 15/10/2026 (masivo.js).
async function enviar() {
  if (enviando) return;
  enviando = true;
  $("ldEnviar").disabled = true;
  try { await enviarSinCandado(); }
  catch (err) { if (!manejarErrorEnvio(err)) toast("⚠ " + err.message); }
  finally { enviando = false; pintarCuando(); pintarConteo(); }
}

async function enviarSinCandado() {
  if (!(await exigirAporte())) return;
  if (!(await canalVinculado())) { toast("Vincula tu WhatsApp en «Más → Mi WhatsApp» para poder enviar"); return; }
  if (burbujasLd.grabando()) { toast("Termina la grabación primero (✔ Listo)"); return; }
  const d = leerBorrador({ paraEnviar: true }); if (!d) return;
  const lista = elegidos();
  if (!lista.length) { toast("No hay leads seleccionados"); return; }

  // Si algún mensaje menciona {hora}, tiene que haber una hora de referencia.
  if (d.mensajes.some(m => usaHora(m.texto)) && !$("ldHoraRef").value) {
    toast("Escribiste {hora} en un mensaje: elige a qué hora te refieres");
    $("ldHoraRef").focus(); return;
  }

  let base = new Date();
  if (cuando === "prog") {
    const f = $("ldFecha").value, h = $("ldHora").value;
    if (!f || !h) { toast("Falta la fecha o la hora"); return; }
    base = new Date(`${f}T${h}:00`);   // hora local = Colombia
    if (isNaN(base) || base <= new Date()) { toast("Programa una fecha futura"); return; }
  }

  const serie = { modo: d.modo, espera_min: d.espera_min, escalona: d.escalona, partes: d.mensajes.slice(1) };
  const n = lista.length;
  const nombres = lista.slice(0, 8).map(c => primerNombre(c.nombre)).join(", ") + (n > 8 ? ` y ${n - 8} más` : "");
  const escalonado = d.modo === "usuario" && d.espera_min && d.escalona;
  const como = d.mensajes.length > 1
    ? `\n${d.mensajes.length} mensajes por lead, ${d.modo === "mensaje" ? "por mensaje" : "por usuario"}, ${d.espera_min ? `${d.espera_min} min entre cada uno` : "con pausa natural"}${escalonado ? `, escalonados ${d.espera_min} min entre leads` : ""}.`
    : "";
  // Aviso del tope diario: si esta tanda no cabe, hay leads que no recibirán
  // nada. Se relee la cola: la cargada al abrir puede tener minutos.
  // Tope mensual del plan Pro (45.000 al mes; sql 84).
  const cupo = await cupoMasivo(n, base);
  if (!cupo.ok) return;
  try { cola = await cargarCola(); } catch { /* se usa la de la apertura */ }
  const avisoCuota = cola ? avisoCupo(simCupo(lista, base.getTime()), n, "leads") : "";
  // Plantilla repetida: se avisa con nombres, no se quita sola de la selección
  // (a veces repetir es a propósito, y la selección es del agente).
  const repetidos = lista.filter(c => plantillaPara(c, bor.id));
  const avisoRep = repetidos.length
    ? `\n\n⚠ ${repetidos.length === 1 ? "1 ya recibió o tiene programada" : `${repetidos.length} ya recibieron o tienen programada`} esta plantilla: ${repetidos.slice(0, 8).map(c => primerNombre(c.nombre)).join(", ")}${repetidos.length > 8 ? ` y ${repetidos.length - 8} más` : ""}.`
    : "";
  if (!confirm(`Vas a ${cuando === "prog" ? "programar" : "enviar"} «${d.nombre || nombreTipo(d.tipo)}» (${nombreTipo(d.tipo)}) a ${n} lead${n === 1 ? "" : "s"}:\n${nombres}.${como}${avisoRep}${avisoCuota}\n\nCuando salga el primer mensaje se anota el contacto en la ficha de cada lead.\n\n¿Continuar?`)) return;

  $("ldEnviar").textContent = "Enviando…";
  const nombreCamp = recortar(d.nombre || `Seguimiento · ${nombreTipo(d.tipo)}`, 60);
  const { data: camp, error: e1 } = await SB.from("campanas").insert({
    nombre: nombreCamp, texto: d.mensajes[0].texto || null, media_url: d.mensajes[0].media,
    enviar_en: base.toISOString(), total: n, lead_tipo: d.tipo,
    // Vínculo del historial por lead: sobrevive a renombrar la plantilla.
    plantilla_id: bor.id || null,
  }).select("id").single();
  if (e1) throw e1;

  // Un solo instante de referencia para toda la tanda: lo que cambia por
  // persona es su huso, no la hora que se anuncia.
  const isoRef = instanteReferencia();
  const rows = [];
  lista.forEach((c, i) => d.mensajes.forEach((m, k) => {
    rows.push({
      campana_id: camp.id, cliente_id: c.id, telefono: c.tel,
      tipo: k === 0 ? "masivo" : "masivo_parte",
      enviar_en: new Date(cuandoParte(serie, base.getTime(), i, k, n)).toISOString(),
      // Cada lead recibe su propia redacción: {nombre}, {hora}/{zona} en su
      // huso y las variantes {a|b} sorteadas por persona.
      texto: m.texto ? resolverLead(m.texto, c.nombre, isoRef, c.tzOff) : null,
      media_url: m.media,
    });
  }));
  const { error: e2 } = await SB.from("mensajes_programados").insert(rows);
  if (e2) throw e2;

  await guardarHistorialSegmento({ clienteIds: lista.map(c => c.id), nombre: `✉ ${nombreCamp}`, clave: `cam:${camp.id}` });
  toast(`✓ Seguimiento ${cuando === "prog" ? "programado" : "en cola"} para ${n} lead${n === 1 ? "" : "s"}`);
  avisarCupo(cupo);
  $("ldOverlay").classList.remove("open");
  await cargarPlantillasEnviadas();
  alTerminar?.();
}

/* ---------- abrir ---------- */
// `soloId`: se abre desde la tarjeta de UNA persona («Hacer seguimiento» en Mi
// día). Esa persona va marcada porque el agente la eligió con el clic, no por un
// filtro; si no está en el universo (sin teléfono, no es suya) no se marca nada.
// `plantillaId`: «Usar» desde la pestaña Plantillas abre con esa plantilla cargada.
export async function abrirEnvioLeads(render, { soloId, plantillaId } = {}) {
  alTerminar = render;
  const solo = soloId && universo().find(c => c.id === soloId);
  sel = new Set(solo ? [solo.id] : []); fEtapa = "todas"; fTemp = "todas"; fLleg = null; cuando = "ahora";
  bor = nuevoBorrador();
  $("ldNombre").value = ""; $("ldBuscar").value = solo ? solo.nombre : "";
  $("ldFecha").value = ""; $("ldHora").value = ""; $("ldHoraRef").value = "";
  pintarTipos(); pintarMsgs(); pintarFiltros(); pintarLista(); pintarCuando(); pintarPlantillas();
  burbujasLd.reset();
  $("ldOverlay").classList.add("open");
  cola = null;
  cargarCola().then(c => { cola = c; pintarConteo(); }).catch(() => {});
  // Lo programado pudo salir desde que se cargó el panel: la marca «Programada»
  // pasa a «Ya la recibió» sin recargar la página.
  cargarPlantillasEnviadas().then(pintarLista).catch(() => {});
  await cargarPlantillas();
  if (plantillaId && plantillas.some(p => p.id === plantillaId)) usarPlantilla(plantillaId);
}

// Cerrar también corta una grabación en curso (micrófono abierto).
$("ldCerrar").onclick = cerrarLeads;
$("ldOverlay").onclick = e => { if (e.target.id === "ldOverlay") cerrarLeads(); };
$("ldPlant").onchange = e => usarPlantilla(e.target.value);
$("ldPlantGuardar").onclick = guardarPlantilla;
$("ldPlantBorrar").onclick = borrarPlantilla;
$("ldPublica").onchange = cambiarPublica;
$("ldMsgAdd").onclick = () => {
  if (bor.mensajes.length >= MAX_MSGS) return;
  bor.mensajes.push({ texto: "", media: null }); pintarMsgs();
  $("ldMsgs").querySelector(".seriep:last-child [data-txt]")?.focus();
};
$("ldModo").querySelectorAll("[data-modo]").forEach(b => b.onclick = () => { bor.modo = b.dataset.modo; pintarMsgs(); });
$("ldEsp").querySelectorAll("[data-esp]").forEach(b => b.onclick = () => {
  bor.espera_min = b.dataset.esp === "min" ? (bor.espera_min || 5) : 0; pintarMsgs();
});
$("ldEsc").querySelectorAll("[data-esc]").forEach(b => b.onclick = () => { bor.escalona = b.dataset.esc === "1"; pintarMsgs(); });
$("ldHoraRef").oninput = () => { pintarMsgs(); burbujasLd.pintar(); };   // la previa depende de la hora de referencia
$("ldMin").oninput = () => { const v = parseInt($("ldMin").value, 10); if (v >= 1 && v <= 120) bor.espera_min = v; };
$("ldMin").onchange = pintarMsgs;
$("ldBuscar").oninput = pintarLista;
// «Marcar» solo toca lo que se ve: un filtro nunca se convierte en selección
// silenciosa, y desmarcar quita solo lo visible.
$("ldMarcar").onclick = () => { visibles().forEach(c => sel.add(c.id)); pintarLista(); };
$("ldDesmarcar").onclick = () => { visibles().forEach(c => sel.delete(c.id)); pintarLista(); };
// Formato del segmento guardado en Seguimiento (`tipo: "guardado"` +
// `cliente_ids`): es el único que leen las DOS pantallas que cargan segmentos.
// Masivo acepta también `{ ids }`, pero Seguimiento no lo muestra.
// Se guarda lo elegido que sigue en el universo, no la selección cruda: un lead
// que dejó de serlo con el panel abierto no entra.
$("ldGuardarSeg").onclick = async () => {
  const ids = elegidos().map(c => c.id);
  if (!ids.length) { toast("Selecciona leads primero"); return; }
  const nombre = prompt("Nombre del segmento (ej: Leads tibios de octubre):");
  if (!nombre || !nombre.trim()) return;
  const btn = $("ldGuardarSeg");
  btn.disabled = true;
  try {
    const { error } = await SB.from("segmentos")
      .insert({ nombre: nombre.trim(), definicion: { tipo: "guardado", cliente_ids: ids } });
    if (error) { toast("⚠ " + error.message); return; }
    toast(`Segmento «${nombre.trim()}» guardado · ${ids.length} lead${ids.length === 1 ? "" : "s"}`);
  } finally { btn.disabled = false; }
};
$("ldCuando").querySelectorAll("button").forEach(b => b.onclick = () => { cuando = b.dataset.cuando; pintarCuando(); });
$("ldFecha").onchange = pintarCuando; $("ldHora").onchange = pintarCuando;
$("ldEnviar").onclick = enviar;
