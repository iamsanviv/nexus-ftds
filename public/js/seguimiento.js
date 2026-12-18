// Seguimiento automatizado (vista propia): se crean "actividades del día"
// (servicio + hora + enlace), se pueden editar/eliminar, y desde cada una
// se programan los mensajes de WhatsApp para quienes les falta.
// Las plantillas de mensajes son editables por agente (tabla plantillas_seguimiento).
// Tablas: actividades, seguimientos, mensajes_programados, plantillas_seguimiento.
import { SB } from "./supabase.js";
import { formatoWa } from "./formatowa.js";
import { state, $, esc, toast, todos, hoyISO, resolverSnippets, syncZoom, ZOOMS,
  horaDeCliente, etiquetaZona, etiquetaDia, componerMensaje,
  esInactivo, esLead, nombreMotivo, motivoCorto,
  ACCEPT_ADJUNTO, validarAdjunto, mensajeErrorAdjunto, rellenarEtiquetas,
  normBusqueda, BROKERS, insigniasBroker, cuandoParte, fechaCO, asistioEseDia,
  esOtroDia, conSaludo, quitarSaludo } from "./state.js";
import { render } from "./ui.js";
import { canalVinculado } from "./canal.js";
import { exigirAporte, esSinAporte, abrirAporte } from "./aporte.js";
import { porBajar } from "./crm.js";
import { fechaFila, fechaFilaHTML, filtroLlegada, enRangoLleg } from "./leads.js";
import { asegurarEntrantes, entranteDe, escribioTras } from "./entrantes.js";
import { temperaturaInvitado, TEMP_NOM, TEMP_ORD } from "./temperatura.js";
import { avisarSiCanalCaido } from "./salud.js";
import { cargarAvisoEnvios, avisoEnviosHTML } from "./envios.js";
import { subirImagenMensaje, guardarHistorialSegmento, cargarCola, simularCupo, avisoCupo } from "./data.js";
import { BASE_URL, NIVEL } from "./config.js";
import { crearBurbujas } from "./burbujas.js";
import { esAudioUrl } from "./grabadora.js";
import { enfocarUnaVez } from "./enfoque.js";
import { crearAlmacen, crearEditorVersiones, claveNiv, nombreGrupo, RECS } from "./versiones.js";

/* ---------- plantillas ---------- */
// Tipos de mensaje programado (5 por persona). NO incluye invitacion_extra:
// esa es una variante de texto de la invitación, no un tipo aparte.
const TIPOS = ["invitacion", "rec_60", "rec_15", "enlace", "confirmacion"];
// Claves de plantilla editables (incluye la invitación extra).
const CLAVES_TPL = ["invitacion", "invitacion_extra", "rec_60", "rec_15", "enlace", "confirmacion"];

// Los cuatro mensajes que se cuelgan del INICIO de la actividad. La invitación
// no está aquí a propósito: su hora no depende del inicio sino de cuándo se
// invita, y confundir las dos cosas es lo que hacía salir un recordatorio antes
// que la propia invitación.
const HITOS = inicio => [
  ["rec_60",       new Date(inicio.getTime() - 60 * 60000)],
  ["rec_15",       new Date(inicio.getTime() - 15 * 60000)],
  ["enlace",       new Date(inicio.getTime())],
  ["confirmacion", new Date(inicio.getTime() + 10 * 60000)],
];
// Para nombrarlos en un aviso al agente, no en el mensaje al cliente.
const NOMBRE_HITO = {
  rec_60: "el recordatorio de 1 hora",
  rec_15: "el recordatorio de 15 minutos",
  enlace: "el enlace",
  confirmacion: "la confirmación",
};

// Etiqueta corta para el selector de esta tanda.
const HITO_CORTO = {
  rec_60: "Recordatorio 1 h",
  rec_15: "Recordatorio 15 min",
  enlace: "Enlace de la sala",
  confirmacion: "Confirmación",
};
// Lo que se pierde al apagar cada uno. Solo se dice cuando está apagado: un
// control que explica su consecuencia únicamente cuando la vas a sufrir molesta
// menos que uno que la repite siempre.
const CONSECUENCIA_HITO = {
  rec_60: "nadie recibe aviso una hora antes",
  rec_15: "nadie recibe aviso 15 minutos antes",
  enlace: "NADIE recibe el enlace de la sala",
  confirmacion: "no se pregunta si lograron entrar",
};

// Congelar el enlace (cuando la actividad se demora): se empuja el `enviar_en`
// del enlace y de la confirmación a un centinela lejano para que el worker no
// los mande —solo envía lo vencido—, sin cambiar el `estado` (siguen pendientes)
// ni tocar el worker. Liberar = enlace en `now` y confirmación 10 min después
// (su desfase, el mismo de HITOS).
const CONGELADO_TS    = "2999-01-01T00:00:00Z";     // enviar_en de un mensaje congelado
const CONGELADO_CORTE = "2900-01-01T00:00:00Z";     // umbral para detectarlo en la base
// El año es siempre los 4 primeros caracteres del timestamp; se compara como
// número para no depender de cómo parsee `Date` el offset («+00», «Z», con
// espacio…), que es justo lo que rompía la detección.
const esCongelado = ts => !!ts && Number(String(ts).slice(0, 4)) >= 2900;
const CONF_OFFSET_MIN = 10;   // minutos entre el enlace y la confirmación (= HITOS)
const CONGELADO_VIDA_H = 6;   // horas tras el inicio en que un congelado sin liberar caduca
// Un recordatorio que sale pegado a la invitación es el problema que este
// selector existe para resolver. Por debajo de esto se avisa en la fila misma.
const MIN_PEGADO = 45;
// …pero solo para los RECORDATORIOS. El enlace y la confirmación se cuelgan del
// inicio de la actividad: que salgan poco después de la invitación no es un
// defecto, es lo que pasa cuando se invita sobre la hora. Avisar de los cuatro
// pintaba el bloque entero de dorado y enterraba la única fila que importaba.
const AVISAN_PEGADO = new Set(["rec_60", "rec_15"]);

// Plantillas por defecto. Etiquetas: {nombre} {actividad} {hora} {zona} {enlace}
// {hora} sale en la hora de pared de cada persona si su perfil tiene desfase.
// {zona} solo escribe algo cuando esa hora vino convertida —«(hora de tu país)»— y se
// va vacía, con su espacio, cuando la persona tiene la misma hora que Colombia.
// Van juntas: una hora convertida sin avisar hace que la persona la convierta
// otra vez y llegue tarde.
// Además admiten snippets {a|b|c}: se elige una opción al azar POR PERSONA,
// así no salen 50 mensajes con el texto idéntico. No anidar llaves dentro de
// un snippet, y no meter datos clave (hora, enlace) dentro de las variantes.
const PLANTILLAS_DEF = {
  invitacion:       `{Hola|Buenas|Hey|Buen día|Cómo vas} {nombre}! {El día de {dia} tenemos|{dia} tenemos|Te recuerdo que {dia} tenemos|Nos vemos {dia} en} *{actividad}* a las *{hora}* {zona} 🙌🏼 ¿{Puedes asistir|Te conectas|Te envío el link|Te agendo para que entres|Puedes entrar}?`,
  // Se usa cuando la persona YA recibió una invitación hoy (otra actividad): sin saludo.
  invitacion_extra: `{nombre}, {y {dia} también tienes|y también hay|y {dia} además tenemos} *{actividad}* a las {hora} {zona}. {Ahí te espero!|Te veo ahí!|Te enviaré el link} {🙌🏼|💪🏼|🤝🏼}`,
  rec_60:           `{nombre}, bendiciones! {Paso a recordarte que|Recuerda que|Te recuerdo que} en 1 hora {tenemos|empieza|arrancamos con} {actividad}. {Que no se te olvide!|No lo olvides!|No te la pierdas!}`,
  rec_15:           `¡{nombre}, en 15 minutos {arrancamos|empezamos|comenzamos} con *{actividad}*! {🔥|💪🏼}`,
  enlace:           `{Ya empezamos|Ya arrancamos|Estamos en vivo}, {nombre}! {Este es el enlace para entrar|Entra por aquí|Aquí tienes el enlace} 👉: {enlace}`,
  confirmacion:     `{nombre}, ¿{pudiste entrar a la sala|ya estás dentro|lograste entrar}? {Si necesitas ayuda me dices|Si no pudiste entrar, escríbeme|Cualquier cosa me avisas y te ayudo}.`,
};

let plantillasUsuario = { ...PLANTILLAS_DEF };  // se sobreescribe al cargar

// Pregunta antes del link (28/10/2026, pedido de Sanviv): reemplaza al
// recordatorio de 1 h para quien no respondió desde la invitación. Las cuatro
// variaciones las eligió Sanviv; salen al azar por persona. No es plantilla
// editable: de su respuesta depende que reciba el link, y la base lee esa
// respuesta esperando que haya preguntado justo esto.
// Nace `retenido` (el worker no lo ve); la base decide 2 min antes del
// recordatorio cuál de los dos sale. Ver sql/2026-10-28_48_pregunta_link.sql.
const PREGUNTA_LINK = `{nombre}, {¿deseas que te envíe el link?|¿deseas asistir?|confírmame para enviarte el link.|¿me confirmas para poderte enviar el link?}`;
// Hasta cuándo cuenta una respuesta, desde el inicio (igual en la base, que
// además da 15 min desde la pregunta si salió tarde).
const PREGUNTA_PLAZO_MIN = 15;
// Abierta a todos desde el 22/11/2026 (pedido de Sanviv, tras la prueba con
// él, Evelin y Leonardo). Con `true` vuelve a verla solo el admin y quien esté
// en PREGUNTA_PRUEBA.
const PREGUNTA_SOLO_ADMIN = false;
const PREGUNTA_PRUEBA = [
  "85bf65bc-1cf2-4216-ab37-6e9da96cbce3",   // Evelin Gómez (03/11/2026)
  "a46e1b7b-f688-462d-a4b1-79fc97c087fb",   // Leonardo Angarita (10/11/2026)
];
const preguntaHabilitada = () => !PREGUNTA_SOLO_ADMIN || state.me?.role === "admin"
  || PREGUNTA_PRUEBA.includes(state.me?.id);

const horaCO = iso => new Date(iso).toLocaleTimeString("es-CO",
  { hour: "numeric", minute: "2-digit", hour12: true });

const fechaHoraCO = iso => new Date(iso).toLocaleString("es-CO",
  { day: "2-digit", month: "2-digit", hour: "numeric", minute: "2-digit", hour12: true });

// Reemplaza las etiquetas de una plantilla con los datos reales.
// Primero resuelve los snippets {a|b|c} (al azar, por persona: como `aplicar`
// se llama una vez por contacto, cada quien recibe una redacción distinta) y
// luego sustituye las etiquetas. El token {enlace} no tiene "|", así que los
// snippets no lo tocan y el worker lo resuelve al enviar.
//
// La sustitución vive en state.js porque el masivo escribe las mismas etiquetas
// y tiene que resolverlas igual, sobre todo el espacio de `{zona}`.
function aplicar(tpl, { nombre, actividad, dia, hora, zona, enlace }) {
  // ETIQUETAS PRIMERO y variantes después, al revés de como estaba. Así una
  // etiqueta puede vivir DENTRO de un grupo —«{Hoy tenemos|{dia} tenemos}»—,
  // que es lo que hacía falta para poder decir el día correcto sin reescribir
  // la redacción de cada variante.
  return componerMensaje(tpl, { nombre, actividad, dia, hora, zona, enlace });
}

// yaInvitado: si la persona ya recibió una invitación hoy, la invitación de
// esta actividad usa la variante "extra" (sin saludo) para no repetir el hola.
// El mensaje de "enlace" conserva el token {enlace} sin resolver: el worker pone
// el enlace vigente al enviar (así se puede agregar/cambiar después de programar).
//
// msgInv: texto propio de la actividad. Si viene, MANDA sobre la plantilla del
// agente y también sobre la variante "extra" — quien escribió una invitación a
// mano para un lanzamiento quiere que salga esa, no otra.
// `cuandoInvISO` = cuándo sale la INVITACIÓN. Importa solo para `{dia}`: es el
// único mensaje que puede salir en un día distinto al de la actividad, porque
// se puede diferir. Los otros cuatro se cuelgan del inicio, así que para ellos
// el día es siempre el de la actividad.
// `recs`: recordatorios de la versión que le toca a esta persona (versiones.js);
// lo que no traiga sale de la plantilla de quien envía, como siempre.
function plantillas(nombre, actividad, inicioISO, enlace, yaInvitado, msgInv, tzOff, cuandoInvISO, recs = {}) {
  // La hora se calcula POR PERSONA: es el único dato del mensaje que depende de
  // dónde vive quien lo recibe. `tzOff` nulo = se anuncia hora Colombia, que es
  // lo que hacía el sistema antes de existir esta columna.
  const base = {
    nombre: nombre.trim().split(/\s+/)[0], actividad,
    hora: horaDeCliente(inicioISO, tzOff),
    zona: etiquetaZona(tzOff),
  };
  const out = {};
  for (const t of TIPOS) {
    const clave = (t === "invitacion" && yaInvitado) ? "invitacion_extra" : t;
    const linkVal = t === "enlace" ? "{enlace}" : (enlace || "");   // enlace: token; resto: resuelto
    const tpl = (t === "invitacion" && msgInv && msgInv.trim())
      ? msgInv
      : (recs[clave] || plantillasUsuario[clave] || PLANTILLAS_DEF[clave]);
    const sale = (t === "invitacion" && cuandoInvISO) ? cuandoInvISO : inicioISO;
    out[t] = aplicar(tpl, {
      ...base, enlace: linkVal, dia: etiquetaDia(inicioISO, sale, tzOff),
    });
  }
  return out;
}

/* ---------- invitación en serie (mensajes 2..4) ---------- */
// Texto de una parte de la serie: las mismas etiquetas que la invitación, con
// `{dia}` medido contra cuándo sale ESA parte (en modo «por mensaje» con
// minutos de espera puede salir bastante después que la primera).
function textoParte(tpl, nombre, actividad, inicioISO, enlace, tzOff, saleISO) {
  return aplicar(tpl || "", {
    nombre: nombre.trim().split(/\s+/)[0], actividad, enlace: enlace || "",
    hora: horaDeCliente(inicioISO, tzOff), zona: etiquetaZona(tzOff),
    dia: etiquetaDia(inicioISO, saleISO, tzOff),
  });
}

// Número del primer mensaje de la serie (2..4) que lleva adjunto, o 0 si
// ninguno. Hay quien pone el flyer en un mensaje adicional y no en el
// principal: para la persona la invitación sí llega con imagen, así que
// ninguna etiqueta puede decir lo contrario mirando solo el principal.
const mensajeConAdjunto = sr => {
  const i = (sr?.partes || []).findIndex(x => x.media);
  return i < 0 ? 0 : i + 2;
};

const resumenSerie = sr => `${1 + sr.partes.length} mensajes, ${sr.modo === "mensaje" ? "por mensaje" : "por usuario"}, `
  + (sr.espera_min ? `${sr.espera_min} min entre cada uno` : "con pausa natural");

/* ---------- estado local de la vista ---------- */
let actividades = [];         // actividades activas cargadas
let actSel = null;            // actividad elegida para programar
let actEdit = null;           // actividad en edición en el formulario
let segSel = new Set();       // ids de clientes seleccionados para programar
let segFiltroMem = "todos";   // filtro de membresía en el selector
let segBuscarTxt = "";        // texto de búsqueda por nombre en el selector
let segIncAsis = false;       // incluir a quienes ya asistieron (para reinvitar)
// Incluir a las personas inactivas. Apagado al elegir cada actividad: meterlas
// es una decisión de ESTA tanda. Un seguimiento son cinco mensajes durante
// horas, así que aquí pesa más que en un masivo suelto.
let segIncInact = false;
// Incluir a los leads. Apagado por defecto (pedido de Sanviv, 21/10/2026): a una
// clase se invita sobre todo a la comunidad, y los leads llenaban la lista de
// primeras. Solo aquí: en el resto del sistema los leads se ven igual.
let segIncLeads = false;
let segInvitarTarde = null;   // Date para diferir la invitación, o null = ahora
// Programar el seguimiento SIN mandar la invitación: para gente que ya se
// invitó por llamada o por otro mensaje. Los recordatorios, el enlace y la
// confirmación salen igual.
let segSinInvitacion = false;
// Qué hitos de la secuencia se programan en ESTA tanda. Arranca todo en sí:
// es el comportamiento de siempre, y apagar algo por nuestra cuenta sería la
// misma falta que mandarlo de más, solo que en silencio.
let segHitos = { rec_60: true, rec_15: true, enlace: true, confirmacion: true };
// Mientras sube la imagen del link (actividades.imagen_enlace).
let segImgEnlaceSubiendo = false;
// Preguntar por el link a quien no respondió (en lugar del recordatorio de 1 h).
// Encendido por defecto, por tanda (Sanviv).
let segPreguntar = true;
// Invitación propia del agente para la actividad elegida (tabla
// `invitaciones_agente`). Solo aplica a actividades que NO son suyas: las que
// le comparte su director y por tanto no puede editar. Se guarda por actividad
// para que sobreviva entre tandas — el agente programa de a poquitos y volver a
// escribir el texto en cada tanda acabaría con versiones distintas del mismo
// mensaje. `miInvOrig` recuerda lo que había al abrir, para saber si cambió.
let miInvitacion = "";
let miInvOrig = "";
// Lo mismo para el adjunto (imagen o video) y los mensajes 2..4: el agente
// los cambia para SUS envíos de una actividad ajena. `miMedia` null = el de la
// actividad. `miGuardado` es la firma de lo que hay en la base, para no
// escribir si nada cambió.
let miMedia = null;
let miGuardado = "";
// Quiénes YA tienen seguimiento para la actividad elegida. Sin esto, al volver
// a programar la misma actividad aparecían igual que el resto y era fácil
// duplicarles los mensajes sin darse cuenta.
let segYaProg = new Set();
let logFiltro = "todos";      // filtro del registro de envíos

const MEMS = ["Beca", "VIP", "Platino", "Oro", "Lead"];
let segFiltroBrk = "todos";   // broker del FTD: eje aparte de la membresía
let segFiltroTemp = "todos";  // temperatura: todos | caliente | tibio | frio (como en Masivo)
let segLleg = null;           // rango del filtro «Llegó» (leads.js)
// Orden de la lista de invitados (pedido de Sanviv, 21/10/2026). Por defecto,
// los que entraron a la comunidad más recientemente arriba.
let segOrden = "recientes";
let segOrdenDesc = true;
const esLeadMem = m => m === "Lead";

/* ================= PLANTILLAS (editor) ================= */
// El panel muestra la secuencia como la conversación que recibe la persona
// (23/11/2026, opción «como chat» que eligió Sanviv). Lo que se edita vive en
// `borrador` hasta «Guardar mensajes»: así el chat se puede repintar (otro
// ejemplo, abrir otro mensaje) sin perder lo escrito.
let borrador = { ...PLANTILLAS_DEF };
let editandoTpl = null;   // clave de CLAVES_TPL abierta para editar, o null

// Orden y momento de cada mensaje. `sep` es el separador que va antes; la
// invitación extra no lleva momento propio porque REEMPLAZA a la invitación.
const SECUENCIA_TPL = [
  { sep: "Al programar", k: "invitacion", nom: "Invitación" },
  { sep: "O, si ya la invitaste hoy a otra actividad", k: "invitacion_extra", nom: "Invitación extra · sin saludo" },
  { sep: "1 hora antes", k: "rec_60", nom: "Recordatorio 1 hora" },
  { k: "pregunta", nom: "Pregunta del link · solo si no respondió" },
  { sep: "15 minutos antes", k: "rec_15", nom: "Recordatorio 15 minutos" },
  { sep: "A la hora de inicio", k: "enlace", nom: "Enlace" },
  { sep: "10 minutos después", k: "confirmacion", nom: "Confirmación" },
];

async function cargarPlantillas() {
  const { data, error } = await SB.from("plantillas_seguimiento")
    .select("data").eq("owner_id", state.me.id).maybeSingle();
  plantillasUsuario = { ...PLANTILLAS_DEF };
  if (!error && data && data.data) {
    for (const t of CLAVES_TPL) if (typeof data.data[t] === "string" && data.data[t].trim()) plantillasUsuario[t] = data.data[t];
  }
  volcarPlantillasAlForm();
  burbujasForm?.pintar(); burbujasMia?.pintar();
}

function volcarPlantillasAlForm() {
  borrador = { ...plantillasUsuario };
  editandoTpl = null;
  renderPrevPlantillas();
}

// Ejemplo con una persona SIN desfase: es el caso mayoritario y así se ve el
// mismo texto que verá casi todo el mundo. Las variantes {a|b|c} se sortean en
// cada repintado, como al enviar.
const EJ_TPL = () => ({ nombre: "Ana", actividad: "Operativa", hora: "7:00 p. m.",
  dia: "hoy", zona: etiquetaZona(null), enlace: "https://comunidadnexus.com.co/en-vivo?clase=…" });

// Texto que de verdad saldría: vacío = la plantilla por defecto (así guarda
// guardarPlantillas), para que el chat nunca muestre un mensaje que no va a salir.
const textoTpl = k => (borrador[k] || "").trim() || PLANTILLAS_DEF[k];

const hayCambiosTpl = () => CLAVES_TPL.some(k => textoTpl(k) !== plantillasUsuario[k]);

function renderPrevPlantillas() {
  const chat = $("segMsgsChat");
  if (!chat) return;
  const ej = EJ_TPL();
  chat.innerHTML = SECUENCIA_TPL.map(({ sep, k, nom }) => {
    const s = sep ? `<span class="msgsep${k === "invitacion_extra" ? " alt" : ""}">${esc(sep)}</span>` : "";
    if (k === "pregunta") {
      // Fija: la base lee la respuesta esperando justo esta pregunta (ver
      // PREGUNTA_LINK). Se muestra para que se entienda la secuencia completa.
      if (!preguntaHabilitada()) return "";
      return s + `<div class="cbub msgfija"><div class="ccuerpo">
        <div class="ctxt">${formatoWa(aplicar(PREGUNTA_LINK, ej))}</div>
        <div class="cmeta"><span>${esc(nom)}</span><span title="No se edita: de su respuesta depende que se envíe el link">🔒 Fija</span></div>
        <div class="msgfijanota">Sale en lugar del recordatorio a quien no respondió la invitación. El link solo se envía si dice que sí.</div>
      </div></div>`;
    }
    if (k === editandoTpl) {
      return s + `<div class="cbub edit" data-tpl="${k}">
        <div class="cedhd"><b>${esc(nom)}</b></div>
        <textarea id="tplEd" rows="4" aria-label="${esc(nom)}">${esc(borrador[k] || "")}</textarea>
        <div class="tplprev" id="tplEdPrev"></div>
        <div class="clisto"><button type="button" class="tbtn" data-tpl-listo>Listo</button></div>
      </div>`;
    }
    const cambiado = textoTpl(k) !== plantillasUsuario[k];
    return s + `<div class="cbub" data-tpl="${k}"><div class="ccuerpo">
      <div class="ctxt">${formatoWa(aplicar(textoTpl(k), ej))}</div>
      <div class="cmeta"><span>${esc(nom)}${cambiado ? " · <b>sin guardar</b>" : ""}</span><button type="button" class="ced" data-tpl-ed="${k}">✎ Editar</button></div>
    </div></div>`;
  }).join("");
  const ta = $("tplEd");
  if (ta) {
    const pintar = () => {
      const t = ta.value.trim();
      $("tplEdPrev").innerHTML = formatoWa(aplicar(t || PLANTILLAS_DEF[editandoTpl], ej));
    };
    ta.oninput = () => { borrador[editandoTpl] = ta.value; pintar(); pintarPendientesTpl(); };
    pintar();
  }
  pintarPendientesTpl();
}

function pintarPendientesTpl() {
  $("segMsgsPend").classList.toggle("hidden", !hayCambiosTpl());
}

function abrirTpl(k) {
  editandoTpl = k;
  renderPrevPlantillas();
  const ta = $("tplEd");
  if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}

async function guardarPlantillas() {
  const nuevas = {};
  for (const t of CLAVES_TPL) nuevas[t] = textoTpl(t);
  const btn = $("segMsgsGuardar");
  btn.disabled = true; btn.textContent = "Guardando…";
  try {
    const { error } = await SB.from("plantillas_seguimiento")
      .upsert({ owner_id: state.me.id, data: nuevas, updated_at: new Date().toISOString() }, { onConflict: "owner_id" });
    if (error) throw error;
    plantillasUsuario = { ...PLANTILLAS_DEF, ...nuevas };
    volcarPlantillasAlForm();
    toast("✓ Mensajes guardados");
  } catch (err) {
    toast("⚠ " + err.message);
  } finally {
    btn.disabled = false; btn.textContent = "Guardar mensajes";
  }
}

function resetPlantillas() {
  borrador = { ...PLANTILLAS_DEF };
  editandoTpl = null;
  renderPrevPlantillas();
  toast("Restaurado. Toca «Guardar mensajes» para aplicar.");
}

/* ================= AVISO DE NOVEDAD ================= */
// Sin novedad que anunciar: las funciones nuevas se explican con el enfoque
// sobre el control (enfoque.js), que sí se lee (Sanviv, 23/11/2026). Para
// volver a usar el aviso, recuperar de Git la versión con clave por novedad.
function renderNovedad() {
  const cont = $("segNovedad");
  cont.classList.add("hidden"); cont.innerHTML = "";
}

/* ================= FORMULARIO crear / editar actividad ================= */
// Las etapas del embudo salen de ZOOMS: así el selector, el perfil y Ventas no
// se desalinean cuando se agrega una.
$("segZoom").insertAdjacentHTML("beforeend",
  ZOOMS.map(([k, , largo]) => `<option value="${k}">${esc(largo)}</option>`).join(""));
const pad = n => String(n).padStart(2, "0");

// Una actividad puntual (lanzamiento, clase única) NO es un servicio: no se le
// marca asistencia ni cuenta para el progreso de nadie.
const esLibre = a => !a || !a.servicio_id;

// Cómo se llama la actividad EN LOS MENSAJES ({actividad}). `nombre` es el del
// panel, pensado para los agentes; `nombre_publico` nulo = el mismo.
const nombreParaPersonas = a => (a?.nombre_publico || "").trim() || a?.nombre || "";

// Notas de voz de `a` que YO no puedo enviar: las que quien la creó marcó
// «Solo yo». Al dueño no se le bloquea nada.
const audiosBloqueados = a =>
  new Set(a && state.me && a.owner_id !== state.me.id ? (a.audios_privados || []) : []);

// Lo que de verdad sale en una actividad ajena: la serie sin las notas de voz
// bloqueadas. `serie` es la que se ve en el editor y `mediaM1` el adjunto
// efectivo del mensaje 1. Si el bloqueado ERA el mensaje 1 (nota de voz sola),
// el siguiente mensaje pasa a ser el primero; sin siguiente, sale la plantilla
// sin adjunto. Devuelve { serie, m1Fuera, promovido }.
function sinBloqueados(a, serie, mediaM1) {
  const bloq = audiosBloqueados(a);
  if (!bloq.size || serie === false) return { serie, m1Fuera: false, promovido: null };
  const partes = (serie?.partes || []).filter(x => !bloq.has(x.media));
  const m1 = m1De(serie);
  const m1Fuera = !!mediaM1 && bloq.has(mediaM1);
  let promovido = null, sinTexto = m1.sinTexto;
  if (m1Fuera && m1.sinTexto) {
    if (partes.length) promovido = partes.shift();
    else sinTexto = false;   // sin nada más: la plantilla, que es lo seguro
  }
  const marca = sinTexto || m1.sinMedia || m1Fuera;
  if (!partes.length && !marca) return { serie: null, m1Fuera, promovido };
  return { serie: { ...(serie || { modo: "usuario", espera_min: 0 }), partes,
    m1: { sin_texto: !!sinTexto, sin_media: !!(m1.sinMedia || m1Fuera) } }, m1Fuera, promovido };
}

let segTipoAct = "cat";   // "cat" (del catálogo) | "libre" (puntual)
let segImg = null;
// Notas de voz de esta actividad que solo envía quien la creó (pedido de
// Sanviv, 12/11/2026). Por URL y no por posición: la marca viaja con el audio
// al reordenar, y la base la puede comprobar al encolar (ver
// `sql/2026-11-12_68_audios_privados.sql`).
let segAudiosPriv = new Set();
// URL del adjunto subido para esta actividad (imagen o video)
let segImgTipo = null;    // "imagen" | "video" — solo decide qué previsualización se ve
// Editores de burbujas (burbujas.js). Se crean más abajo, junto a los de la
// serie; `let` para que las funciones que corren antes no tropiecen con ellos.
let burbujasForm = null, burbujasMia = null;

/* ---------- enlace rastreado ("trigger link") ---------- */
// Cada seguimiento lleva un token propio. El mensaje del enlace no manda la URL
// de Zoom sino `/i.html?t=<token>`: al abrirla se registra el clic, se marca la
// asistencia y se redirige a la sala. Así se sabe quién entró sin preguntárselo
// a cincuenta personas una por una.
//
// El token va en el SEGUIMIENTO y no en el mensaje porque identifica a la
// persona en esta actividad: sobrevive a que los mensajes se reprogramen si
// cambia la hora.
//
// EL LARGO IMPORTA: este enlace se ve entero en el mensaje de WhatsApp, y uno
// largo y raro parece spam. El total queda en 53 caracteres:
//
//   https://nexus-ftds.nexus-pro.workers.dev / i ? 4k7mqx2rvb
//   └──── 40, fijo, es el dominio ─────────┘ └─ 13 nuestros ─┘
//
// De ahí salen las tres decisiones de abajo. Lo único que queda por recortar es
// el dominio, y eso ya no es código: sería comprar uno corto.
//
// Alfabeto sin los caracteres que se confunden al dictar un enlace por teléfono
// (l, o, 0, 1).
const ALF_TOKEN = "abcdefghijkmnpqrstuvwxyz23456789";

// 10 caracteres de 32 posibles = 50 bits. Adivinar uno es ~1 en mil billones,
// de sobra para lo poco que se gana (una asistencia falsa y un enlace de Zoom
// que de todos modos va en el mensaje).
//
// El piso no lo pone la seguridad sino las COLISIONES: `clic_token` es único, y
// dos iguales tumbarían el lote entero de `programar()` con un error que no
// dice nada. Con 8 caracteres, a ~100 mil enlaces al año, eso pasaría como una
// vez cada dos años. Con 10 no pasa nunca. Los 2 caracteres extra son ruido al
// lado del dominio; el error misterioso no lo sería.
const LARGO_TOKEN = 10;
const nuevoToken = () => {
  const b = new Uint8Array(LARGO_TOKEN);
  crypto.getRandomValues(b);
  // 256 es múltiplo exacto de 32, así que el módulo no introduce sesgo.
  return [...b].map(x => ALF_TOKEN[x % ALF_TOKEN.length]).join("");
};

// Dos recortes más, de 3 caracteres cada uno:
//   · `/i` en vez de `/i.html` — Cloudflare resuelve la extensión sola
//     (`html_handling` en wrangler.toml lo deja explícito, no implícito).
//   · `?token` en vez de `?t=token` — el token es lo único que viaja, así que
//     no necesita nombre.
const urlRastreada = tok => `${BASE_URL}/i?${tok}`;

// El rastreo es una decisión DE ESTA TANDA, no de la actividad: a una lista de
// confianza se le rastrea y a un público frío se le manda el zoom.us tal cual,
// y la misma actividad puede querer las dos cosas en momentos distintos.
// Quién lleva enlace rastreado y quién no queda escrito, persona por persona,
// en si su seguimiento tiene `clic_token`.
let segRastrear = true;

function renderForm() {
  $("segSrv").innerHTML = state.catalogo.map(g => `<optgroup label="${esc(g.g)}">` +
    g.items.map(s => `<option value="${s.id}">${esc(s.n)}</option>`).join("") +
    `</optgroup>`).join("");
  $("segFecha").value = hoyISO();
  $("segHora").value = "";
  $("segLink").value = "";
  $("segLibre").value = "";
  setNombrePublico(null);
  setImgActividad(null);
  setMsgInvitacion(null);
  serieForm.set(null);
  segAudiosPriv = new Set();
  burbujasForm?.reset();
  $("segImgEstado").textContent = "";
  // Compartir solo aplica si hay a quién: es cosa de directores.
  $("segCompartirRow").classList.toggle("hidden", state.me.role !== "director");
  $("segCompartir").checked = true;
  // Para todos nace APAGADO, al revés que la del director: el admin también
  // arma clases para sus propios clientes, y encenderla por defecto las
  // publicaría en la lista de todo el sistema sin que lo decida.
  $("segParaTodosRow").classList.toggle("hidden", state.me.role !== "admin");
  $("segParaTodos").checked = false;
  $("segZoom").value = "";
  setTipoActividad("cat");
  versForm.vaciar(state.me.id);
  versAlc = "todos";
  edVersForm.reset();
  pintarVersForm();
}

// Se separan dos preguntas que antes se confundían en una:
//   · esMia      → ¿puedo editarla o borrarla?
//   · deMiDirector → ¿la puso mi director para el equipo? (solo para etiquetar)
// Usar «no es mía» como sinónimo de «es de mi director» era el error: para un
// director, «no es mía» incluía las de sus propios agentes.
const esMia = a => !a.owner_id || a.owner_id === state.me.id;
const deMiDirector = a => !!state.me.directorId && a.owner_id === state.me.directorId;

// Alterna entre «del catálogo» y «puntual»: cambia qué campo se pide y el
// texto de ayuda de la imagen, porque una puntual no tiene servicio del que
// heredarla.
function setTipoActividad(tipo) {
  segTipoAct = tipo;
  $("segTipoAct").querySelectorAll("[data-tipo]").forEach(b =>
    b.classList.toggle("on", b.dataset.tipo === tipo));
  $("segSrvRow").classList.toggle("hidden", tipo !== "cat");
  $("segLibreRow").classList.toggle("hidden", tipo !== "libre");
  // El embudo de venta le pasa a la persona una sola vez; una actividad del
  // catálogo es recurrente, así que marcarla como zoom no tendría sentido.
  $("segZoomRow").classList.toggle("hidden", tipo !== "libre");
  pintarAyudaImg();
  burbujasForm?.pintar();   // la puntual no hereda imagen del catálogo
}

// Texto de ayuda de la imagen. En catálogo dice si el servicio elegido TIENE
// imagen, para saber antes de guardar si la invitación va a salir con ella o
// sin nada; antes solo decía «se usa la del catálogo», existiera o no.
function pintarAyudaImg() {
  const el = $("segImgAyuda");
  if (!el) return;
  let txt;
  const nSerie = mensajeConAdjunto(serieForm.leerSilencioso());
  if (segImg) txt = `Se envía ${segImgTipo === "video" ? "el video" : "la imagen"} que subiste.`;
  else if (nSerie) txt = `El mensaje principal va sin adjunto; la imagen o el video sale en el mensaje ${nSerie}.`;
  else if (segTipoAct === "libre") txt = "Una actividad puntual no tiene servicio del cual heredar imagen: si no subes nada, la invitación va sin adjunto.";
  else {
    const srv = todos().find(x => x.id === $("segSrv").value);
    txt = !srv ? "Si no subes nada, se usa la imagen del servicio del catálogo."
      : srv.img ? `✓ Hay una imagen del catálogo para «${srv.n}»: si no subes nada, se envía esa.`
      : `⚠ «${srv.n}» no tiene imagen en el catálogo: si no subes nada, la invitación sale sin imagen.`;
  }
  el.textContent = txt + " Video en MP4, hasta 16 MB.";
  el.classList.toggle("sinimg", !segImg && !nSerie && segTipoAct !== "libre" && !!$("segSrv").value
    && !todos().find(x => x.id === $("segSrv").value)?.img);
}

// En catálogo el nombre viene del servicio elegido; en puntual, del campo libre.
const nombreInternoForm = () => (segTipoAct === "libre"
  ? $("segLibre").value.trim()
  : (todos().find(x => x.id === $("segSrv").value) || {}).n) || "";
const nombrePublicoForm = () => $("segNomPub").value.trim() || nombreInternoForm();

// Nombre para las personas. Plegado salvo que tenga algo: el botón dice cuál
// está vigente, así no hace falta abrirlo para saber cómo les llega.
function setNombrePublico(texto) {
  $("segNomPub").value = texto || "";
  $("segNomPubBox").classList.toggle("hidden", !(texto && texto.trim()));
  pintarNombrePublico();
}
function pintarNombrePublico() {
  const pub = $("segNomPub").value.trim();
  const interno = nombreInternoForm();
  $("segNomPubBtn").textContent = pub
    ? `✎ Las personas lo ven como «${pub}»`
    : "✎ Otro nombre para las personas";
  $("segNomPubBtn").classList.toggle("on", !!pub);
  $("segNomPubAyuda").textContent = "Es el que sale en la invitación, los recordatorios y la serie. "
    + (interno ? `Vacío = «${interno}».` : "Vacío = el nombre de la actividad.");
}

// Invitación propia de la actividad. `null` = usar la plantilla del agente.
// El editor arranca plegado y solo se despliega al tocarlo: la mayoría de las
// veces no se toca, y desplegado se come el formulario.
function setMsgInvitacion(texto) {
  const hay = !!(texto && texto.trim());
  $("segMsgInv").value = texto || "";
  $("segMsgInvBox").classList.toggle("hidden", !hay);
  $("segMsgInvBtn").textContent = hay ? "✎ Editando la invitación" : "✎ Personalizar la invitación";
  $("segMsgInvBtn").classList.toggle("on", hay);
  renderPrevInvitacion();
  burbujasForm?.pintar();
}

// Vista previa con datos de ejemplo, igual que el editor de plantillas: los
// snippets se sortean y las etiquetas se llenan, así el agente ve el mensaje
// como le va a llegar a alguien antes de guardar.
function renderPrevInvitacion() {
  const prev = $("segMsgInvPrev");
  if (!prev) return;
  const txt = ($("segMsgInv").value || "").trim();
  const nombreAct = nombrePublicoForm() || "la actividad";
  const hora = $("segHora").value
    ? horaCO(new Date(`2026-01-01T${$("segHora").value}:00`).toISOString())
    : "7:00 p. m.";
  prev.innerHTML = txt
    ? formatoWa(aplicar(txt, { nombre: "Ana", actividad: nombreAct, hora, dia: diaDelForm(),
        zona: etiquetaZona(null), enlace: "" }))
    : "";
}

// Un solo adjunto por actividad: viaja en el mismo `media_url`, así que mostrar
// imagen y video a la vez no tendría cómo enviarse.
//
// Al reabrir una actividad guardada solo se conoce la URL, no el tipo: se
// deduce de la extensión, que es exactamente el criterio con el que el worker y
// el bridge deciden después. Si alguna vez dejan de coincidir, se ve aquí.
// Para la vista previa del formulario: qué diría `{dia}` con la fecha que hay
// escrita ahora mismo. Si todavía no hay fecha, se asume hoy.
function diaDelForm() {
  const f = $("segFecha").value, h = $("segHora").value || "12:00";
  if (!f) return "hoy";
  return etiquetaDia(new Date(`${f}T${h}:00`).toISOString(), new Date().toISOString(), null);
}

function setImgActividad(url, tipo) {
  segImg = url || null;
  segImgTipo = url ? (tipo || (/\.(mp4|mov)(\?|$)/i.test(url) ? "video" : "imagen")) : null;
  const img = $("segImgPrev"), vid = $("segVidPrev"), del = $("segImgDel");
  img.classList.add("hidden"); vid.classList.add("hidden"); vid.pause?.();
  img.src = ""; vid.src = "";
  if (url && segImgTipo === "video") { vid.src = url; vid.classList.remove("hidden"); del.classList.remove("hidden"); }
  // Una nota de voz como mensaje 1 viaja en el mismo campo, pero no es una
  // imagen: esta vista previa (la vieja, hoy oculta) no la pinta.
  else if (url && esAudioUrl(url)) { del.classList.remove("hidden"); }
  else if (url) { img.src = url; img.classList.remove("hidden"); del.classList.remove("hidden"); }
  else { del.classList.add("hidden"); }
  pintarAyudaImg();
  burbujasForm?.pintar();
}

// --- invitación en serie: editor del formulario ---
const MAX_PARTES = 3;   // + la invitación = 4 mensajes
const esVideoUrl = u => /\.(mp4|mov)(\?|$)/i.test(u || "");

// El editor de la serie existe dos veces: en el formulario de la actividad
// (la serie de la actividad) y en el panel de programación (la serie propia
// del agente para una actividad ajena). Mismo comportamiento, distinto estado y
// distintos ids: `p` es el prefijo de los ids del HTML.
// `alPintar` corre tras cada repintado: es cuando cambia un adjunto (subir o
// quitar), y las etiquetas de imagen dependen de eso.
function crearEditorSerie(p, preview, alPintar) {
  const M1_DEF = () => ({ sin_texto: false, sin_media: false });
  const ed = { st: { modo: "usuario", espera_min: 0, partes: [], m1: M1_DEF() } };

  ed.set = sr => {
    ed.st = sr && Array.isArray(sr.partes)
      ? { modo: sr.modo === "mensaje" ? "mensaje" : "usuario", espera_min: sr.espera_min || 0,
          partes: sr.partes.map(x => ({ texto: x.texto || "", media: x.media || null })),
          m1: { sin_texto: !!sr.m1?.sin_texto, sin_media: !!sr.m1?.sin_media } }
      : { modo: "usuario", espera_min: 0, partes: [], m1: M1_DEF() };
    ed.render();
  };

  // Lo que se guarda. null = sin serie. false = hay algo incompleto (ya se avisó).
  // Una parte del todo vacía (ni texto ni adjunto) se descarta en silencio: es la
  // que se agregó y no se llenó, no un mensaje en blanco que enviar.
  const partesLlenas = () => ed.st.partes
    .map(x => ({ texto: (x.texto || "").trim(), media: x.media || null }))
    .filter(x => x.texto || x.media);
  // `m1` viaja en la serie porque es jsonb y no pide columna nueva: dice que el
  // mensaje 1 va SIN la plantilla (p. ej. es una nota de voz) o SIN la imagen
  // heredada (se movió con otro mensaje). Solo se escribe si marca algo, así
  // una invitación de siempre sigue guardándose igual que antes.
  const armar = (partes, espera) => {
    const m1 = ed.st.m1 || M1_DEF();
    const marca = m1.sin_texto || m1.sin_media;
    if (!partes.length && !marca) return null;
    const s = { modo: ed.st.modo, espera_min: espera, partes };
    if (marca) s.m1 = { sin_texto: !!m1.sin_texto, sin_media: !!m1.sin_media };
    return s;
  };
  // Para pintar estados (¿cambió?), sin validar ni avisar.
  ed.leerSilencioso = () => armar(partesLlenas(), ed.st.espera_min || 0);
  ed.leer = () => {
    const partes = partesLlenas();
    if (partes.some(x => x.texto.length > 4000)) { toast("Un mensaje de la invitación es demasiado largo"); return false; }
    const espera = ed.st.espera_min || 0;
    if (partes.length && espera && (espera < 1 || espera > 120)) { toast("La espera entre mensajes va de 1 a 120 minutos"); return false; }
    return armar(partes, partes.length ? espera : 0);
  };

  // Reemplaza los mensajes 2..4 conservando modo y espera: las burbujas
  // reordenan, agregan y quitan por aquí.
  ed.setPartes = arr => { ed.st.partes = arr; ed.render(); };
  ed.setM1 = f => { ed.st.m1 = { sin_texto: !!f?.sinTexto, sin_media: !!f?.sinMedia }; };

  ed.render = () => {
    const cont = $(p + "Lista");
    if (!cont) return;
    const st = ed.st;
    cont.innerHTML = st.partes.map((x, i) => {
      const vid = esVideoUrl(x.media);
      return `<div class="seriep" data-i="${i}">
        <div class="seriehd"><b>Mensaje ${i + 2}</b>
          <button type="button" class="tbtn" data-quitar style="color:var(--bad)">Quitar</button></div>
        <textarea rows="3" data-txt maxlength="4000" placeholder="Texto del mensaje ${i + 2}…">${esc(x.texto)}</textarea>
        <div class="imgfield">
          ${x.media ? (vid ? `<video class="imgprev" src="${esc(x.media)}" muted controls></video>`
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
      </div>`;
    }).join("");

    const hay = st.partes.length > 0;
    // La lista y su botón quedaron ocultos: se agrega desde las burbujas.
    $(p + "Opts").classList.toggle("hidden", !hay);
    $(p + "Modo").querySelectorAll("[data-modo]").forEach(b => b.classList.toggle("on", b.dataset.modo === st.modo));
    const conMin = (st.espera_min || 0) > 0;
    $(p + "Esp").querySelectorAll("[data-esp]").forEach(b => b.classList.toggle("on", (b.dataset.esp === "min") === conMin));
    $(p + "MinWrap").classList.toggle("hidden", !conMin);
    if (conMin) $(p + "Min").value = st.espera_min;
    alPintar?.();

    cont.querySelectorAll(".seriep").forEach(el => {
      const i = +el.dataset.i, x = st.partes[i];
      const txt = el.querySelector("[data-txt]"), prev = el.querySelector("[data-prev]");
      const pintarPrev = () => { prev.innerHTML = x.texto.trim() ? formatoWa(preview(x.texto)) : ""; };
      pintarPrev();
      // Escribir no re-pinta la lista: perdería el foco y el cursor.
      txt.oninput = () => { x.texto = txt.value; pintarPrev(); };
      el.querySelector("[data-quitar]").onclick = () => { st.partes.splice(i, 1); ed.render(); };
      const file = el.querySelector("[data-file]"), est = el.querySelector("[data-est]");
      el.querySelector("[data-pick]").onclick = () => file.click();
      const del = el.querySelector("[data-delmedia]");
      if (del) del.onclick = () => { x.media = null; ed.render(); };
      file.onchange = async () => {
        const f = file.files[0]; if (!f) return;
        const v = validarAdjunto(f);
        if (!v.ok) { est.textContent = "⚠ " + v.error; file.value = ""; return; }
        est.textContent = v.esVideo ? "Subiendo video…" : "Subiendo…";
        try { x.media = await subirImagenMensaje(f); ed.render(); }
        catch (err) { est.textContent = "⚠ " + mensajeErrorAdjunto(err); file.value = ""; }
      };
    });
  };

  $(p + "Add").onclick = () => {
    if (ed.st.partes.length >= MAX_PARTES) return;
    ed.st.partes.push({ texto: "", media: null });
    ed.render();
    $(p + "Lista").querySelector(".seriep:last-child [data-txt]")?.focus();
  };
  $(p + "Modo").querySelectorAll("[data-modo]").forEach(b => b.onclick = () => { ed.st.modo = b.dataset.modo; ed.render(); });
  $(p + "Esp").querySelectorAll("[data-esp]").forEach(b => b.onclick = () => {
    ed.st.espera_min = b.dataset.esp === "min" ? (ed.st.espera_min || 5) : 0;
    ed.render();
  });
  $(p + "Min").onchange = ed.render;
  $(p + "Min").oninput = () => {
    const v = parseInt($(p + "Min").value, 10);
    if (v >= 1 && v <= 120) ed.st.espera_min = v;
  };
  return ed;
}

// Mensajes 2..4: los de la actividad en el formulario, y los propios del agente
// en el panel de programación de una actividad ajena.
const serieForm = crearEditorSerie("segSerie", txt => previewTexto(txt),
  () => { pintarAyudaImg(); burbujasForm?.pintar(); });
const serieMia = crearEditorSerie("segMiSerie", txt => previewMiTexto(txt),
  () => { pintarMiImagen(); burbujasMia?.pintar(); });

const plantillaInv = () => plantillasUsuario.invitacion || PLANTILLAS_DEF.invitacion;

// Formulario de la actividad: el mensaje 1 es `msg_invitacion` (vacío = la
// plantilla de cada agente) con `imagen` (vacía = la del servicio del catálogo).
burbujasForm = crearBurbujas("segChat", {
  leer: () => ({
    texto: $("segMsgInv").value.trim() ? $("segMsgInv").value : null,
    textoFb: plantillaInv(), etiquetaFb: "tu plantilla",
    media: segImg,
    mediaFb: segTipoAct === "libre" ? null : (todos().find(x => x.id === $("segSrv").value)?.img || null),
    etiquetaMediaFb: "imagen del catálogo",
    sinTexto: serieForm.st.m1.sin_texto, sinMedia: serieForm.st.m1.sin_media,
    partes: serieForm.st.partes,
  }),
  previa: txt => previewTexto(txt),
  setTexto: v => { $("segMsgInv").value = v || ""; },
  setMedia: url => setImgActividad(url),
  setPartes: arr => serieForm.setPartes(arr),
  setFlags: f => serieForm.setM1(f),
  // «Solo yo / Todos» se ofrece donde hay alguien más que programe: actividad
  // del director para su equipo o del admin para todos.
  privada: {
    mostrar: () => (state.me?.role === "director" && $("segCompartir").checked)
      || (state.me?.role === "admin" && $("segParaTodos").checked),
    es: url => segAudiosPriv.has(url),
    poner: (url, priv) => { if (priv) segAudiosPriv.add(url); else segAudiosPriv.delete(url); },
  },
  // Una nota de voz nace «Solo yo» (decisión de Sanviv: es su voz, olvidarse
  // de marcarla no debe ponerla en el WhatsApp de otros). Regrabarla conserva
  // lo que tenía la anterior.
  alGrabar: (url, vieja) => {
    if (!vieja || segAudiosPriv.has(vieja)) segAudiosPriv.add(url);
  },
});
$("segCompartir").addEventListener("change", () => burbujasForm.pintar());
$("segParaTodos").addEventListener("change", () => burbujasForm.pintar());

// Panel de programación, actividad ajena: el mensaje 1 es la invitación propia
// del agente; sin ella, la de la actividad o su plantilla. La imagen, la suya o
// la de la actividad/catálogo.
burbujasMia = crearBurbujas("segMiChat", {
  leer: () => ({
    texto: miInvitacion.trim() ? miInvitacion : null,
    textoFb: (actSel?.msg_invitacion || "").trim() || plantillaInv(),
    etiquetaFb: (actSel?.msg_invitacion || "").trim() ? "texto de la actividad" : "tu plantilla",
    media: miMedia,
    mediaFb: actSel?.imagen || imgServicio(actSel),
    etiquetaMediaFb: esAudioUrl(actSel?.imagen) ? "nota de voz de la actividad"
      : actSel?.imagen ? "imagen de la actividad" : "imagen del catálogo",
    sinTexto: serieMia.st.m1.sin_texto, sinMedia: serieMia.st.m1.sin_media,
    partes: serieMia.st.partes,
  }),
  previa: txt => previewMiTexto(txt),
  setTexto: v => { miInvitacion = v || ""; $("segMiInv").value = miInvitacion; },
  setMedia: url => { miMedia = url; pintarMiImagen(); },
  setPartes: arr => serieMia.setPartes(arr),
  setFlags: f => serieMia.setM1(f),
  cambio: () => { pintarBtnMiInv(); renderHitos(); },
  bloqueado: url => audiosBloqueados(actSel).has(url),
  // Su voz en lugar de la del dueño: se guarda YA, no al programar. Si cierra
  // el panel sin programar, la próxima tanda de esta actividad la encuentra.
  alGrabar: () => { if (actSel) guardarMiInvitacion(actSel.id, serieMia.leerSilencioso()); },
});

/* ================= VERSIONES del seguimiento (09/12/2026) ================= */
// «👥 Para todos / 🔒 Solo para mí» y grupos por nivel (versiones.js). Dos
// almacenes: el de la actividad que edita su dueño en el formulario y el de la
// actividad elegida para programar (con él se arma lo que sale).
const versForm = crearAlmacen();
const versProg = crearAlmacen();
let versAlc = "todos";
const compartidaForm = () => (state.me?.role === "director" && $("segCompartir").checked)
  || (state.me?.role === "admin" && $("segParaTodos").checked);
const DEF_TPL = k => plantillasUsuario[k] || PLANTILLAS_DEF[k];

const edVersForm = crearEditorVersiones({
  al: versForm, chips: "segVersChips", cuerpo: "segVersCuerpo",
  alcance: () => compartidaForm() ? versAlc : "todos",
  dueno: () => true,
  etiquetas: () => (compartidaForm() && versAlc === "propia")
    ? { mio: "🔒 solo tuyo", propiaGrupo: "igual que tu General 🔒", propiaGeneral: "igual que tu General 🔒",
        todosGrupo: "igual que Para todos", todosGeneral: "igual que Para todos", base: "igual que Para todos" }
    : { mio: "propio de esta versión", todosGrupo: "igual que su grupo", todosGeneral: "igual que General",
        base: compartidaForm() ? "plantilla de quien programa" : "tu plantilla", baseInv: "igual que General" },
  baseRec: DEF_TPL,
  baseInv: () => {
    const propio = $("segMsgInv").value.trim();
    const cat = segTipoAct === "libre" ? null : (todos().find(x => x.id === $("segSrv").value)?.img || null);
    return { texto: propio || null, textoEf: propio || plantillaInv(), media: segImg || null,
      mediaEf: segImg || (serieForm.st.m1.sin_media ? null : cat), serie: serieForm.leerSilencioso() };
  },
  previa: txt => previewTexto(txt),
  // La invitación General «para todos» se edita con las burbujas de siempre.
  alCambiarGrupo: esGen => {
    $("segChatRow").classList.toggle("hidden", !esGen);
    $("segVersCuerpoLbl").textContent = esGen ? "Después de la invitación" : "Así le llega el seguimiento";
  },
  privada: {
    mostrar: () => compartidaForm() && versAlc === "todos",
    es: url => segAudiosPriv.has(url),
    poner: (url, priv) => { if (priv) segAudiosPriv.add(url); else segAudiosPriv.delete(url); },
  },
  alGrabar: (url, vieja) => { if (!vieja || segAudiosPriv.has(vieja)) segAudiosPriv.add(url); },
});

function pintarVersForm() {
  const comp = compartidaForm();
  $("segVersAlcWrap").classList.toggle("hidden", !comp);
  const alc = comp ? versAlc : "todos";
  $("segVersAlc").querySelectorAll("[data-alc]").forEach(b => b.classList.toggle("on", b.dataset.alc === alc));
  $("segVersAyuda").textContent = !comp ? ""
    : alc === "todos" ? "Lo reciben todos los que programan esta actividad, salvo lo que cada uno cambie para sí."
    : "Tu versión solo sale en tus envíos. Lo que no cambies sigue a «Para todos».";
  edVersForm.pintar();
}
$("segVersAlc").querySelectorAll("[data-alc]").forEach(b => b.onclick = () => {
  versAlc = b.dataset.alc; edVersForm.reset(); pintarVersForm();
});
for (const id of ["segCompartir", "segParaTodos"])
  $(id).addEventListener("change", () => { if (!compartidaForm()) versAlc = "todos"; edVersForm.reset(); pintarVersForm(); });

// Panel de programación de una actividad ajena: la versión propia del agente.
// Se guarda sola al tocarla (como la nota de voz «Usar mi voz»): los grupos y
// los recordatorios propios valen para las próximas tandas aunque no programe.
const delDueno = () => actSel?.para_todos ? "del administrador" : "de tu director";
let versGuardarT = null;
const hayMiInv = () => !!miInvitacion.trim() || !!miMedia
  || (!!actSel && serieDistinta(serieMia.leerSilencioso(), actSel));
const edVersProg = crearEditorVersiones({
  al: versProg, chips: "segMiVersChips", cuerpo: "segMiVersCuerpo",
  alcance: () => "propia",
  dueno: () => false,
  etiquetas: () => ({ mio: "tuyo", propiaGrupo: "tu General", propiaGeneral: "tu General",
    todosGrupo: delDueno(), todosGeneral: delDueno(), base: "tu plantilla", baseInv: delDueno(),
    quienCambio: actSel?.para_todos ? "El administrador" : "Tu director", delDueno: delDueno(),
    volver: `Volver a la ${delDueno()}` }),
  baseRec: DEF_TPL,
  baseInv: () => ({ texto: actSel?.msg_invitacion || null,
    textoEf: (actSel?.msg_invitacion || "").trim() || plantillaInv(),
    media: actSel?.imagen || null, mediaEf: actSel?.imagen || imgServicio(actSel),
    serie: actSel?.serie_invitacion || null }),
  invPropiaGeneral: () => hayMiInv()
    ? { texto: miInvitacion.trim() || null, media: miMedia, serie: serieMia.leerSilencioso() } : null,
  previa: txt => previewMiTexto(txt),
  alCambiarGrupo: esGen => {
    $("segMiInvBox").classList.toggle("hidden", !esGen);
    $("segMiInvQuitar").classList.toggle("vfuera", !esGen);
  },
  bloqueado: url => audiosBloqueados(actSel).has(url),
  cambio: () => {
    clearTimeout(versGuardarT);
    versGuardarT = setTimeout(() => { if (actSel) versProg.guardar(actSel.id); }, 700);
  },
});

// Vista previa con datos de ejemplo, igual que la de la invitación.
function previewTexto(txt) {
  const nombreAct = nombrePublicoForm() || "la actividad";
  const hora = $("segHora").value
    ? horaCO(new Date(`2026-01-01T${$("segHora").value}:00`).toISOString()) : "7:00 p. m.";
  return aplicar(txt, { nombre: "Ana", actividad: nombreAct, hora, dia: diaDelForm(),
    zona: etiquetaZona(null), enlace: $("segLink").value.trim() });
}

// El formulario vive plegado: crear una actividad se hace 1–2 veces al día,
// mientras que la lista y el registro se consultan todo el tiempo.
const abrirForm = () => $("segFormPanel").classList.remove("hidden");
const cerrarForm = () => $("segFormPanel").classList.add("hidden");

function entrarEdicion(a) {
  actEdit = a;
  const d = new Date(a.inicio);
  if (esLibre(a)) {
    setTipoActividad("libre");
    $("segLibre").value = a.nombre;
    $("segZoom").value = a.zoom_tipo || "";
  } else {
    setTipoActividad("cat");
    $("segZoom").value = "";
    if ([...$("segSrv").options].some(o => o.value === a.servicio_id)) $("segSrv").value = a.servicio_id;
  }
  setNombrePublico(a.nombre_publico);
  pintarAyudaImg();
  setImgActividad(a.imagen);
  setMsgInvitacion(a.msg_invitacion);
  serieForm.set(a.serie_invitacion);
  segAudiosPriv = new Set(a.audios_privados || []);
  burbujasForm?.reset();
  $("segImgEstado").textContent = "";
  $("segCompartirRow").classList.toggle("hidden", state.me.role !== "director");
  $("segCompartir").checked = !!a.compartida;
  $("segParaTodosRow").classList.toggle("hidden", state.me.role !== "admin");
  $("segParaTodos").checked = !!a.para_todos;
  // El chip «Solo yo / Todos» depende de si está compartida: se repinta ya
  // marcada la casilla (el reset de arriba pinta antes).
  burbujasForm?.pintar();
  versAlc = "todos";
  edVersForm.reset();
  versForm.vaciar(state.me.id);
  pintarVersForm();
  versForm.cargar(a.id, state.me.id).then(() => { if (actEdit?.id === a.id) pintarVersForm(); });
  $("segFecha").value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  $("segHora").value = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $("segLink").value = a.enlace;
  $("segFormTitulo").textContent = `Editando «${a.nombre}»`;
  $("segCrearAct").textContent = "Guardar cambios";
  $("segCancelEdit").classList.remove("hidden");
  abrirForm();
  $("segFormPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// Sale del modo edición y deja el formulario limpio y plegado.
function salirEdicion() {
  actEdit = null;
  $("segFormTitulo").textContent = "Nueva actividad del día";
  $("segCrearAct").textContent = "Guardar actividad";
  $("segCancelEdit").classList.add("hidden");
  cerrarForm();
  renderForm();
}

// Tira de estado: pinta una cifra y su color según lo que significa.
// tono: "acc" (hay algo que atender), "good" (todo salió), "alert" (falló algo).
function setTile(tileId, numId, valor, tono) {
  const tile = $(tileId), num = $(numId);
  if (!tile || !num) return;
  num.textContent = valor;
  tile.classList.remove("acc", "good", "alert");
  if (valor > 0 && tono) tile.classList.add(tono);
}

async function guardarActividad() {
  const sel = $("segSrv").value;
  const libre = segTipoAct === "libre";
  const srv = libre ? null : todos().find(s => s.id === sel);
  const nombreLibre = $("segLibre").value.trim();
  const fecha = $("segFecha").value, hora = $("segHora").value;
  const enlace = $("segLink").value.trim();
  if (libre && !nombreLibre) { toast("Escribe el nombre de la actividad"); return; }
  if (!libre && !srv) { toast("Elige una actividad"); return; }
  if (!fecha || !hora) { toast("Falta la fecha o la hora"); return; }
  const serie = serieForm.leer();
  if (serie === false) return;   // leer() ya dijo qué falta
  // El enlace es OPCIONAL: se puede agregar/editar después, antes de que salga
  // el mensaje del enlace.

  const inicio = new Date(`${fecha}T${hora}:00`);   // hora local = Colombia
  if (isNaN(inicio)) { toast("Fecha/hora inválida"); return; }
  if (inicio <= new Date()) { toast("La actividad debe ser en el futuro"); return; }

  const btn = $("segCrearAct");
  btn.disabled = true; btn.textContent = "Guardando…";
  try {
    const nombreAct = libre ? nombreLibre : srv.n;
    const datos = {
      servicio_id: libre ? null : sel,
      nombre: nombreAct,
      nombre_publico: $("segNomPub").value.trim() || null,
      inicio: inicio.toISOString(), enlace,
      imagen: segImg,
      // Invitación propia de ESTA actividad (catálogo o puntual). Vacío = usar
      // la plantilla del agente. El editor está siempre visible, así que el
      // texto en pantalla es la fuente en los dos tipos.
      msg_invitacion: ($("segMsgInv").value || "").trim() || null,
      // La serie sí vale en las dos: es «qué más se le manda», no un texto que
      // reemplace la plantilla del agente.
      serie_invitacion: serie,
      // Solo las que siguen en la invitación: una nota borrada o regrabada no
      // tiene por qué seguir en la lista.
      audios_privados: [segImg, ...(serie?.partes || []).map(x => x.media)]
        .filter(u => u && segAudiosPriv.has(u)),
      // Igual que la invitación propia: solo en las puntuales, y se limpia al
      // cambiar de tipo para no dejar una del catálogo marcada como zoom.
      zoom_tipo: libre ? ($("segZoom").value || null) : null,
      compartida: state.me.role === "director" && $("segCompartir").checked,
      para_todos: state.me.role === "admin" && $("segParaTodos").checked,
    };
    if (actEdit) {
      // Dejar de compartirla no cancela nada, pero los agentes que ya
      // programaron dejan de ver la tarjeta desde la que se cancela o congela
      // lo suyo. Se cuenta con la RPC porque el admin no ve esos seguimientos.
      if (actEdit.para_todos && !datos.para_todos) {
        const { data } = await SB.rpc("seguimientos_de_mi_actividad", { act: actEdit.id });
        const ajenos = data?.[0]?.ajenos || 0;
        if (ajenos && !confirm(`${ajenos} seguimiento(s) de otros agentes siguen activos en esta actividad.\n\n`
            + `Si dejas de compartirla, sus mensajes salen igual, pero ellos ya no la verán en su lista.`)) {
          return;
        }
      }
      const cambioHora = new Date(actEdit.inicio).getTime() !== inicio.getTime();
      const pubAntes = nombreParaPersonas(actEdit);
      const pubAhora = nombreParaPersonas(datos);
      const { error } = await SB.from("actividades").update(datos).eq("id", actEdit.id);
      if (error) throw error;
      // Las versiones van aparte: si fallan, la actividad ya quedó y se avisa.
      await versForm.guardar(actEdit.id);
      // Va antes que reprogramar: el cambio de hora regenera solo los textos
      // propios, y este reemplazo cubre también los de los agentes.
      const renombrados = pubAntes !== pubAhora
        ? await renombrarPendientes(actEdit.id, pubAntes, pubAhora) : 0;
      let reprog = null;
      if (cambioHora) {
        reprog = await reprogramarPorHora(actEdit.id, inicio.toISOString(), pubAhora, enlace, datos.msg_invitacion, datos.serie_invitacion);
      }
      // Propaga el enlace nuevo a los mensajes de "enlace" aún pendientes de los
      // seguimientos activos de esta actividad (por eso el link no se congela).
      //
      // OJO: a los seguimientos CON token no se les toca el `enlace_url`. Su URL
      // puente resuelve el enlace VIGENTE al abrirse —o sea el que se acaba de
      // guardar—, así que ya apunta bien; pisarla con el enlace crudo apagaría
      // el rastreo de esa persona en silencio.
      //
      // Desde que el rastreo se decide al programar y no en la actividad, tener
      // token ES la respuesta: no hay que consultar ninguna otra bandera.
      const { data: segs } = await SB.from("seguimientos")
        .select("id, clic_token").eq("actividad_id", actEdit.id).eq("estado", "activo");
      const conTok = (segs || []).filter(s => s.clic_token);
      const sinTok = (segs || []).filter(s => !s.clic_token);
      if (sinTok.length) {
        await SB.from("mensajes_programados")
          .update({ enlace_url: enlace || null })
          .in("seguimiento_id", sinTok.map(s => s.id))
          .eq("tipo", "enlace").eq("estado", "pendiente");
      }

      const notas = [];
      if (enlace && sinTok.length) notas.push("enlace aplicado a los pendientes");
      if (enlace && conTok.length)
        notas.push(`${conTok.length} enlace(s) rastreado(s) ya apuntan al nuevo`);
      if (renombrados) notas.push(`${renombrados} mensaje(s) pendiente(s) con el nombre nuevo`);
      if (reprog && reprog.movidos) notas.push(`${reprog.movidos} mensaje(s) reprogramado(s)`);
      if (reprog && reprog.cancelados) notas.push(`${reprog.cancelados} ya no alcanzaban y se cancelaron`);
      toast("✓ Actividad actualizada" + (notas.length ? " · " + notas.join(" · ") : ""));
      if (actSel && actSel.id === actEdit.id) ocultarProg();
      salirEdicion();
    } else {
      const { data: nueva, error } = await SB.from("actividades").insert(datos).select("id").single();
      if (error) throw error;
      await versForm.guardar(nueva.id);
      toast(`✓ Actividad «${nombreAct}» creada`);
      salirEdicion();   // deja el formulario limpio y plegado
    }
    await cargarActividades();
  } catch (err) {
    toast("⚠ " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = actEdit ? "Guardar cambios" : "Guardar actividad";
  }
}

/* ================= LISTA de actividades ================= */
// Cuántos de los que se programaron abrieron su enlace. Es la razón de ser del
// rastreo, así que va en la tarjeta y no escondido en el registro.
//
// Solo cuentan los seguimientos CON token: los de antes del rastreo (o de una
// tanda con el rastreo apagado) no tienen nada que informar, y meterlos en el
// denominador diría «0 de 30 entraron» de algo que nunca se midió.
// `prog` cuenta a TODOS los programados y `n` solo a los que llevan token. Son
// dos cifras distintas desde que el rastreo se decide por tanda: una misma
// actividad puede tener gente rastreada y gente sin rastrear.
async function contarEntradas(ids) {
  const entradas = new Map();   // actividad_id → { prog, n, entraron, tarde }
  if (!ids.length) return entradas;
  const { data: segs } = await SB.from("seguimientos")
    .select("actividad_id, clic_token, clic_en, clics")
    .in("actividad_id", ids)
    .neq("estado", "cancelado");
  for (const s of segs || []) {
    const e = entradas.get(s.actividad_id) || { prog: 0, n: 0, entraron: 0, tarde: 0 };
    e.prog++;
    if (s.clic_token) {
      e.n++;
      // «Tarde» se cuenta aparte y NO suma a los que entraron: abrir el mensaje
      // al otro día no es haber asistido, pero sí dice que el mensaje llegó.
      if (s.clic_en) e.entraron++;
      else if (s.clics) e.tarde++;
    }
    entradas.set(s.actividad_id, e);
  }
  return entradas;
}

/* ---------- actividades ya pasadas ---------- */
// Al cambiar el día, una actividad se marca `cerrada` y sale de la lista. El
// dato de quién entró NO se pierde —vive en `seguimientos`— pero se quedaba sin
// ninguna puerta por donde consultarlo, y el repaso de asistencias se hace justo
// al día siguiente. Esta sección es esa puerta.
//
// Van 7 días y no solo el anterior: cuesta lo mismo, y quien se ausenta un fin
// de semana vuelve el lunes queriendo cuadrar el viernes.
const DIAS_PASADAS = 7;

async function renderPasadas() {
  const cont = $("segPasadas");
  if (!cont) return;
  const desde = new Date(Date.now() - DIAS_PASADAS * 86400000).toISOString();

  const { data, error } = await SB.from("actividades")
    .select("id, servicio_id, nombre, inicio, enlace, owner_id")
    .eq("estado", "cerrada")
    .gte("inicio", desde)
    .order("inicio", { ascending: false })
    .limit(15);
  if (error) { cont.innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }

  const pasadas = data || [];
  const entradas = await contarEntradas(pasadas.map(a => a.id));
  // Entra si tiene rastreo (hay algo que informar) o si es PUNTUAL con gente
  // programada: la asistencia a una puntual solo se puede revisar acá, mientras
  // que la de una del catálogo además vive en la vista por servicio.
  //
  // En los dos casos hace falta al menos una persona programada: una actividad
  // a la que nunca se le programó nada no tiene nada que mostrar.
  const conDatos = pasadas.filter(a => {
    const e = entradas.get(a.id);
    return !!e && e.prog > 0 && (e.n > 0 || esLibre(a));
  });

  $("segPasadasCnt").textContent = conDatos.length;
  if (!conDatos.length) {
    cont.innerHTML = `<div class="segempty">
      <div class="eh">Nada de los últimos ${DIAS_PASADAS} días</div>
      <p>Cuando una actividad con enlace rastreado termine, aquí sigues viendo quién entró.</p>
    </div>`;
    return;
  }

  cont.innerHTML = conDatos.map(a => {
    const ent = entradas.get(a.id);
    return `
    <article class="actcard">
      <div class="am campclic" data-pasada="${a.id}" title="Ver quiénes entraron">
        <h4>${esc(a.nombre)} <span class="campver">›</span></h4>
        <div class="ameta">
          <span class="atime">${fechaHoraCO(a.inicio)}</span>
          ${esLibre(a) ? `<span class="achip suelta">✦ Puntual</span>` : ""}
          ${ent.n
            ? `<span class="achip ok ${ent.entraron ? "" : "vacio"}">👆 ${ent.entraron}/${ent.n} entraron</span>`
            : `<span class="achip">${ent.prog} invitado${ent.prog === 1 ? "" : "s"} · sin rastreo</span>`}
          ${ent.tarde ? `<span class="achip">${ent.tarde} tarde</span>` : ""}
          ${ent.n && ent.n < ent.prog
            ? `<span class="achip">${ent.prog - ent.n} sin rastreo</span>` : ""}
        </div>
      </div>
    </article>`;
  }).join("");

  cont.querySelectorAll("[data-pasada]").forEach(el => el.onclick = () => {
    const a = pasadas.find(x => x.id === el.dataset.pasada);
    if (a) abrirEntradas(a);
  });
}

const COLS_ACTIVIDAD = "id, servicio_id, nombre, nombre_publico, inicio, enlace, estado, imagen, compartida, para_todos, msg_invitacion, serie_invitacion, zoom_tipo, imagen_enlace, audios_privados, owner_id";

async function cargarActividades() {
  const { data, error } = await SB.from("actividades")
    .select(COLS_ACTIVIDAD)
    .eq("estado", "activa")
    .order("inicio", { ascending: true });
  if (error) {
    $("segActividades").innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`;
    return;
  }
  // Las actividades de días pasados se cierran y desaparecen de la vista.
  const inicioHoy = new Date(); inicioHoy.setHours(0, 0, 0, 0);
  // Solo se cierran las propias: sobre las del director no hay permiso de
  // escritura, y pedirlo sería un update que no hace nada.
  const pasadas = (data || []).filter(a =>
    new Date(a.inicio) < inicioHoy && esMia(a));
  if (pasadas.length) {
    await SB.from("actividades").update({ estado: "cerrada" }).in("id", pasadas.map(a => a.id));
  }
  actividades = (data || []).filter(a => new Date(a.inicio) >= inicioHoy);
  $("segActsCnt").textContent = actividades.length;
  setTile("segTileActs", "segTActs", actividades.length, "acc");
  if (!actividades.length) {
    $("segActividades").innerHTML = `<div class="segempty">
      <div class="eh">Todavía no hay actividades</div>
      <p>Crea una con «＋ Nueva actividad» y desde ahí programas los mensajes.</p>
    </div>`;
    return;
  }
  // Cuántos de los que se programaron ya abrieron su enlace. Es la razón de ser
  // del rastreo, así que va en la tarjeta y no escondido en el registro.
  // Solo cuentan los seguimientos CON token: los de antes del rastreo (o de una
  // actividad con el rastreo apagado) no tienen nada que informar, y meterlos en
  // el denominador diría «0 de 30 entraron» de algo que nunca se midió.
  const entradas = await contarEntradas(actividades.map(a => a.id));
  const { enlace: estadoEnl } = await estadoEnlace(actividades.map(a => a.id));
  // Imagen propia que puse en actividades ajenas: con ella, para mí, la
  // invitación ya no sale sin imagen. Si la consulta falla, la etiqueta se
  // calcula solo con la actividad y el catálogo.
  // La serie propia también cuenta: si el agente puso el flyer en su mensaje 2,
  // la invitación no sale sin imagen.
  const { data: misInv } = await SB.from("invitaciones_agente")
    .select("actividad_id, media, serie").eq("owner_id", state.me.id);
  const miInvDe = new Map((misInv || []).map(r => [r.actividad_id, r]));
  // La serie que sale es la propia si existe; si no, la de la actividad (igual
  // que al programar, ver cargarMiInvitacion).
  const conAdjunto = (a, mia) => {
    const r = mia ? null : miInvDe.get(a.id);
    return !!adjuntoInvitacion(a, r?.media, m1De(r?.serie || a.serie_invitacion).sinMedia).url
      || !!mensajeConAdjunto(r?.serie || a.serie_invitacion);
  };

  $("segActividades").innerHTML = actividades.map(a => {
    const mia = esMia(a);
    const ent = entradas.get(a.id);
    const enl = estadoEnl.get(a.id);   // "congelado" | "congelable" | undefined
    return `
    <article class="actcard">
      <div class="am">
        <h4>${esc(a.nombre)}</h4>
        <div class="ameta">
          <span class="atime">${fechaHoraCO(a.inicio)}</span>
          ${esLibre(a) ? `<span class="achip suelta" title="No está en el catálogo">✦ Puntual</span>` : ""}
          ${a.para_todos ? `<span class="achip equipo" title="${esMia(a)
              ? "La ven y la pueden usar todos los equipos"
              : "La compartió el administrador con todos los equipos: puedes programar, no editar"}">🌐 Global</span>`
            : deMiDirector(a) ? `<span class="achip equipo" title="La creó tu director: puedes programar, no editar">👥 De tu director</span>` : ""}
          ${conAdjunto(a, mia) ? ""
            : `<span class="achip miss" title="La invitación sale solo con texto: ni sus mensajes, ni la actividad, ni su servicio del catálogo tienen imagen o video">Sin imagen</span>`}
          ${enl === "congelado" ? `<span class="achip" title="El enlace y la confirmación están retenidos: no salen hasta que des «Enviar enlace»">❄ Enlace congelado</span>` : ""}
          ${a.enlace
            ? `<span class="achip ok">Enlace listo</span>`
            : `<span class="achip miss">Falta el enlace</span>`}
          ${ent && ent.n ? `<button class="achip ok clicable ${ent.entraron ? "" : "vacio"}"
            data-entradas="${a.id}"
            title="Ver quiénes entraron y quiénes no"
            >👆 ${ent.entraron}/${ent.n} entraron ›</button>`
           : ent && ent.prog ? `<button class="achip clicable vacio" data-entradas="${a.id}"
            title="Esta tanda salió sin rastreo: marca la asistencia a mano"
            >${ent.prog} invitado${ent.prog === 1 ? "" : "s"} · marcar a mano ›</button>` : ""}
          ${ent && ent.tarde ? `<span class="achip"
            title="Abrieron el enlace más de una hora después: no cuenta como asistencia"
            >${ent.tarde} tarde</span>` : ""}
        </div>
      </div>
      <div class="ab">
        ${enl === "congelado"
          ? `<button class="pmark" data-descong="${a.id}" title="Enviar el enlace ya y la confirmación 10 min después">▶ Enviar enlace</button>`
          : enl === "congelable"
            ? `<button class="pmark off" data-cong="${a.id}" title="Retener el enlace y la confirmación hasta que los liberes (útil si la actividad se demora)">❄ Congelar enlace</button>`
            : ""}
        <button class="pmark" data-prog="${a.id}">📨 Programar</button>
        ${mia ? `
        <button class="pmark" data-edit="${a.id}" title="Editar actividad">✎</button>
        <button class="pmark off" data-delact="${a.id}" title="Eliminar actividad">✕</button>`
        : `<button class="pmark off" data-cancelact="${a.id}" title="Cancelar los seguimientos que tú programaste">✕ Mis seguimientos</button>`}
      </div>
    </article>`; }).join("");

  $("segActividades").querySelectorAll("[data-entradas]").forEach(b => b.onclick = () => {
    const a = actividades.find(x => x.id === b.dataset.entradas);
    if (a) abrirEntradas(a);
  });
  $("segActividades").querySelectorAll("[data-prog]").forEach(b => b.onclick = () => {
    const a = actividades.find(x => x.id === b.dataset.prog);
    if (a) seleccionarActividad(a);
  });
  $("segActividades").querySelectorAll("[data-edit]").forEach(b => b.onclick = () => {
    const a = actividades.find(x => x.id === b.dataset.edit);
    if (a) entrarEdicion(a);
  });
  // En una actividad compartida no se puede borrar la actividad (es del
  // director), pero sí desmontar lo que uno mismo programó sobre ella.
  $("segActividades").querySelectorAll("[data-cancelact]").forEach(b => b.onclick = async () => {
    const id = b.dataset.cancelact;
    const n = await contarSeguimientosDe(id);
    if (!n) { toast("No tienes seguimientos activos en esta actividad"); return; }
    if (!confirm(`¿Cancelar tus ${n} seguimiento(s) de esta actividad?\n\n`
               + `No se enviarán los mensajes pendientes. La actividad sigue ahí.`)) return;
    b.disabled = true;
    const cancelados = await cancelarSeguimientosDe(id);
    toast(`${cancelados} seguimiento(s) cancelado(s)`);
    renderActivos(); renderLogs();
    b.disabled = false;
  });

  $("segActividades").querySelectorAll("[data-cong]").forEach(b => b.onclick = async () => {
    const id = b.dataset.cong;
    if (!confirm("¿Congelar el enlace y la confirmación de esta actividad?\n\n"
               + "No saldrán hasta que des «▶ Enviar enlace». Útil si la actividad se está demorando. "
               + "Solo afecta a los tuyos que todavía no han salido.")) return;
    b.disabled = true;
    try {
      const n = await congelarEnlace(id);
      toast(n ? `Enlace congelado · ${n} mensaje(s) retenido(s)` : "No hay enlaces pendientes que congelar");
    } catch (e) { toast("⚠ " + e.message); }
    await cargarActividades(); renderActivos();
  });

  $("segActividades").querySelectorAll("[data-descong]").forEach(b => b.onclick = async () => {
    const id = b.dataset.descong;
    if (!confirm("¿Enviar el enlace ahora?\n\nSale de inmediato y la confirmación "
               + `${CONF_OFFSET_MIN} min después.`)) return;
    b.disabled = true;
    try {
      const n = await descongelarEnlace(id);
      toast(n ? `Enlace enviándose a ${n} persona(s) · confirmación en ${CONF_OFFSET_MIN} min`
              : "No había enlaces congelados");
    } catch (e) { toast("⚠ " + e.message); }
    await cargarActividades(); renderActivos();
  });

  $("segActividades").querySelectorAll("[data-delact]").forEach(b => b.onclick = async () => {
    const id = b.dataset.delact;
    // Se cancela ANTES de borrar: si se borra primero, los seguimientos
    // quedan huérfanos y ya no hay por dónde alcanzarlos. Los que el RLS no
    // deja ver (otros equipos en una actividad para todos) los cancela el
    // trigger `actividades_ajenos_del`; la RPC los incluye en la cuenta.
    const { data: cuenta } = await SB.rpc("seguimientos_de_mi_actividad", { act: id });
    const n = cuenta?.[0]?.total ?? await contarSeguimientosDe(id);
    const aviso = n
      ? `¿Eliminar esta actividad?\n\nSe cancelarán también ${n} seguimiento(s) activo(s) y sus mensajes pendientes.`
      : "¿Eliminar esta actividad?";
    if (!confirm(aviso)) return;
    b.disabled = true;
    const cancelados = await cancelarSeguimientosDe(id);
    const { error } = await SB.from("actividades").delete().eq("id", id);
    if (error) { toast("⚠ " + error.message); b.disabled = false; return; }
    if (cancelados) toast(`Actividad eliminada · ${cancelados} seguimiento(s) cancelado(s)`);
    if (actSel && actSel.id === b.dataset.delact) ocultarProg();
    if (actEdit && actEdit.id === b.dataset.delact) salirEdicion();
    await cargarActividades();
  });
}

/* ================= SELECCIÓN + PROGRAMACIÓN ================= */
// Solo se le escribe a los clientes PROPIOS. Un director ve los de sus agentes
// para supervisar, pero los mensajes saldrían desde SU WhatsApp a gente que no
// lo agregó: eso no se hace. Cada quien escribe a los suyos.
// CUELLO 1 de 2 por donde sale todo mensaje de actividad. Las personas
// inactivas se van AQUÍ, no en cada pantalla: `elegibles()`, la aplicación de
// segmentos guardados y la programación pasan todas por esta función, así que
// filtrar en un solo punto cubre las tres. Un segmento guardado hace meses
// puede traer gente que se marcó inactiva después: por eso el filtro tiene que
// estar en el envío y no solo en la lista.
// Tampoco salen invitaciones a un lead de HighLevel que no ha bajado a WhatsApp.
// Los leads, igual que las inactivas, salen aquí y no solo de la lista: un
// segmento guardado puede traerlos y quedarían marcados sin verse.
const mios = () => state.clientes.filter(c =>
  c.tel && c.owner_id === state.me.id && (segIncInact || !esInactivo(c))
  && (segIncLeads || !esLead(c)) && !porBajar(c));

// Universo elegible para programar: los que faltan, y —si el toggle está
// activo— también quienes ya asistieron (para reinvitarlos).
function elegibles(sid) {
  if (!sid) return mios();
  return mios().filter(c => !c.acc[sid] || segIncAsis);
}

// Un seguimiento cancelado NO cuenta: se deshizo a propósito, así que volver a
// programarlo es legítimo.
async function cargarYaProgramados(actividadId) {
  segYaProg = new Set();
  const { data } = await SB.from("seguimientos")
    .select("cliente_id").eq("actividad_id", actividadId).neq("estado", "cancelado");
  (data || []).forEach(s => segYaProg.add(s.cliente_id));
}

/* ---------- invitación propia del agente para una actividad ajena ---------- */

// Solo tiene sentido en una actividad que el agente NO puede editar: si es
// suya, ya tiene el editor dentro del formulario de la actividad y ofrecer dos
// sitios para lo mismo solo confunde.
const puedoPersonalizarInvitacion = a => !!a && !!state.me && a.owner_id !== state.me.id;

async function cargarMiInvitacion(a) {
  miInvitacion = "";
  miInvOrig = "";
  miMedia = null;
  const row = $("segMiInvRow");
  if (!row) return;
  row.classList.toggle("hidden", !puedoPersonalizarInvitacion(a));
  $("segMiImgEstado").textContent = "";
  if (!puedoPersonalizarInvitacion(a)) { serieMia.set(null); pintarMiImagen(); return; }

  const { data } = await SB.from("invitaciones_agente")
    .select("texto, media, serie").eq("actividad_id", a.id).eq("owner_id", state.me.id).maybeSingle();
  miInvitacion = (data?.texto || "").trim();
  miInvOrig = miInvitacion;
  miMedia = data?.media || null;
  // El editor arranca con la serie que HOY saldría: la propia si la hay, si no
  // la de la actividad. Así lo que se ve es lo que se manda, y agregar un
  // mensaje parte de los que puso el dueño en vez de borrarlos sin avisar.
  serieMia.set(data?.serie || a.serie_invitacion);
  miGuardado = firmaMiInv(miInvitacion, miMedia, data?.serie || null);
  pintarMiInvitacion();
  pintarMiImagen();
  burbujasMia?.reset();
}

// Firma comparable de una serie: el jsonb vuelve de la base con las claves en
// otro orden, así que no sirve comparar el JSON tal cual.
const firmaSerie = sr => !sr ? "null"
  : JSON.stringify([sr.modo || "usuario", sr.espera_min || 0,
      (sr.partes || []).map(x => [(x.texto || "").trim(), x.media || null]),
      !!sr.m1?.sin_texto, !!sr.m1?.sin_media]);
const firmaMiInv = (txt, media, serie) => JSON.stringify([txt.trim(), media || null, firmaSerie(serie)]);

// Una serie «dice algo» si trae mensajes 2..4 o marca cómo va el mensaje 1.
const serieUtil = s => (s && (s.partes?.length || s.m1?.sin_texto || s.m1?.sin_media)) ? s : null;
// Marcas del mensaje 1 de una serie (ver `crearEditorSerie`).
const m1De = s => ({ sinTexto: !!s?.m1?.sin_texto, sinMedia: !!s?.m1?.sin_media });

// ¿El agente cambió la serie respecto de la de la actividad? `leida` es lo que
// devuelve el editor (null = ningún mensaje extra).
const serieDistinta = (leida, a) =>
  firmaSerie(serieUtil(leida)) !== firmaSerie(serieUtil(a?.serie_invitacion));

function pintarMiInvitacion() {
  $("segMiInv").value = miInvitacion;
  pintarBtnMiInv();
  renderPrevMiInvitacion();
  burbujasMia?.pintar();
}

// «Editando» si el texto o la serie ya no son los de la actividad.
function pintarBtnMiInv() {
  const hay = !!miInvitacion.trim() || (!!actSel && serieDistinta(serieMia.leerSilencioso(), actSel));
  $("segMiInvBtn").textContent = hay ? "✎ Editando mi invitación" : "✎ Personalizar mi invitación";
  $("segMiInvBtn").classList.toggle("on", hay);
  // «Deshacer» solo cuando hay algo propio que deshacer.
  $("segMiInvQuitar").classList.toggle("hidden", !hay && !miMedia);
}

// Imagen del servicio del catálogo, la que el worker resuelve al enviar cuando
// la actividad no trae una propia.
const imgServicio = a => (a?.servicio_id && todos().find(s => s.id === a.servicio_id)?.img) || null;

// Con qué adjunto sale la invitación de `a`, por la misma precedencia que usa
// `programar()`: el mío (solo en ajenas) → el de la actividad → el del servicio.
function adjuntoInvitacion(a, propio, sinMedia = m1De(a?.serie_invitacion).sinMedia) {
  if (propio) return { url: propio, de: "tuyo" };
  if (a?.imagen) return { url: a.imagen, de: "actividad" };
  // El mensaje 1 va sin la imagen del catálogo (se movió con otro mensaje).
  if (sinMedia) return { url: null, de: null };
  const srv = imgServicio(a);
  return srv ? { url: srv, de: "catalogo" } : { url: null, de: null };
}

// La imagen se ve SIEMPRE al programar (sea o no tuya la actividad): es lo que
// le llega a la gente y antes no había forma de saberlo sin abrir la actividad.
// Cambiarla solo se ofrece en las ajenas; las tuyas se cambian en ✎.
function pintarMiImagen() {
  const row = $("segMiImgRow");
  if (!row) return;
  // En una ajena la imagen ya se ve (y se cambia) en las burbujas.
  const ajena = puedoPersonalizarInvitacion(actSel);
  const mostrar = !!actSel && !segSinInvitacion && !ajena;
  row.classList.toggle("hidden", !mostrar);
  if (!mostrar) return;
  const { url, de } = adjuntoInvitacion(actSel, ajena ? miMedia : null);
  const vid = esVideoUrl(url), voz = esAudioUrl(url);
  const img = $("segMiImgPrev"), video = $("segMiVidPrev");
  img.classList.toggle("hidden", !url || vid || voz);
  video.classList.toggle("hidden", !url || !vid);
  img.src = url && !vid && !voz ? url : "";
  video.src = url && vid ? url : "";
  $("segMiImgSin").classList.toggle("hidden", !!url);
  const que = voz ? "Nota de voz" : vid ? "Video" : "Imagen";
  const nSerie = url ? 0
    : mensajeConAdjunto(ajena ? serieMia.leerSilencioso() : actSel.serie_invitacion);
  $("segMiImgFuente").textContent = {
    tuyo: `${que} tuya · solo en tus envíos`,
    actividad: `${que} de la actividad`,
    catalogo: `${que} del catálogo`,
  }[de] || (nSerie ? `El mensaje principal va sin adjunto · la imagen sale en el mensaje ${nSerie}`
    : "Sin imagen: la invitación sale solo con texto");
  $("segMiImgFuente").classList.toggle("sinimg", !url && !nSerie);
  $("segMiImgPick").classList.toggle("hidden", !ajena);
  $("segMiImgPick").textContent = url ? "Cambiar" : "Agregar";
  $("segMiImgDel").classList.toggle("hidden", !(ajena && miMedia));
}

// Vista previa con datos de ejemplo, con el nombre y la hora REALES de la
// actividad elegida (no los del formulario, que acá no existe).
function previewMiTexto(txt) {
  if (!actSel) return "";
  return aplicar(txt, { nombre: "Ana", actividad: nombreParaPersonas(actSel), hora: horaCO(actSel.inicio),
    dia: etiquetaDia(actSel.inicio, new Date().toISOString(), null),
    zona: etiquetaZona(null), enlace: "" });
}

function renderPrevMiInvitacion() {
  const prev = $("segMiInvPrev");
  if (!prev || !actSel) return;
  const txt = ($("segMiInv").value || "").trim();
  prev.innerHTML = txt ? formatoWa(previewMiTexto(txt)) : "";
}

// Se guarda al PROGRAMAR, no al escribir: así lo que queda guardado es
// exactamente con lo que salieron los mensajes. Sin nada propio —texto vacío,
// adjunto y serie iguales a los de la actividad— se borra la fila en vez de
// dejar una que no significa nada.
// La serie solo se guarda si difiere de la de la actividad: copiarla igual la
// congelaría, y un cambio posterior del dueño ya no le llegaría a este agente.
// Quitarle todos los mensajes a una actividad que los trae se guarda como
// `partes: []` («ninguno»), que es distinto de null («los de la actividad»).
async function guardarMiInvitacion(actividadId, serieLeida) {
  const txt = miInvitacion.trim();
  const serie = !serieDistinta(serieLeida, actSel) ? null
    : (serieUtil(serieLeida) || { modo: "usuario", espera_min: 0, partes: [] });
  const firma = firmaMiInv(txt, miMedia, serie);
  if (firma === miGuardado) return;          // no cambió: no se toca la base
  let error;
  if (!txt && !miMedia && !serie) {
    ({ error } = await SB.from("invitaciones_agente").delete()
      .eq("actividad_id", actividadId).eq("owner_id", state.me.id));
  } else {
    ({ error } = await SB.from("invitaciones_agente")
      .upsert({ actividad_id: actividadId, owner_id: state.me.id, texto: txt || null,
                media: miMedia, serie, actualizado: new Date().toISOString() },
              { onConflict: "actividad_id,owner_id" }));
  }
  // Los mensajes ya salieron con lo correcto; lo único que se pierde es
  // recordarlo para la próxima tanda, y eso hay que decirlo.
  if (error) { toast("⚠ No se pudo guardar tu invitación para la próxima vez: " + error.message); return; }
  miInvOrig = txt;
  miGuardado = firma;
}

// La casilla de inactivas lleva el número al lado: si dice 0 no hay nada que
// incluir, y se apaga en vez de dejar un control muerto (igual que «incluir a
// quienes ya asistieron» se esconde en las actividades sin servicio).
function pintarIncInact() {
  const el = $("segIncInact");
  if (!el) return;
  const n = state.clientes.filter(c =>
    c.tel && c.owner_id === state.me.id && esInactivo(c)).length;
  el.checked = segIncInact;
  el.disabled = n === 0;
  const txt = el.parentElement.querySelector(".segtoggle-n");
  if (txt) txt.textContent = n ? ` · ${n}` : "";
}

// Al APAGARLA hay que sacar de la selección a las que dejan de verse. Si no,
// quedarían marcadas y contadas sin aparecer en pantalla: la selección
// invisible que ya costó una vez (DP-001). Nunca en silencio.
function alternarIncInact(marcada) {
  segIncInact = marcada;
  if (!segIncInact && actSel) {
    const visibles = new Set(elegibles(actSel.servicio_id).map(c => c.id));
    const fuera = [...segSel].filter(id => !visibles.has(id));
    fuera.forEach(id => segSel.delete(id));
    if (fuera.length) toast(`${fuera.length} inactiva(s) salieron de la selección`);
  }
  pintarIncInact();
  pintarIncLeads();
  if (actSel) renderFaltan();
}

// Mismo trato que las inactivas: el número al lado y, al apagarla, los leads
// marcados salen de la selección avisando.
function pintarIncLeads() {
  const el = $("segIncLeads");
  if (!el) return;
  const n = state.clientes.filter(c =>
    c.tel && c.owner_id === state.me.id && esLead(c) && !porBajar(c)
    && (segIncInact || !esInactivo(c))).length;
  el.checked = segIncLeads;
  el.disabled = n === 0 && !segIncLeads;
  const txt = el.parentElement.querySelector(".segtoggle-n");
  if (txt) txt.textContent = n ? ` · ${n}` : "";
}

function alternarIncLeads(marcada) {
  segIncLeads = marcada;
  if (!segIncLeads && actSel) {
    const visibles = new Set(elegibles(actSel.servicio_id).map(c => c.id));
    const fuera = [...segSel].filter(id => !visibles.has(id));
    fuera.forEach(id => segSel.delete(id));
    if (fuera.length) toast(`${fuera.length} lead(s) salieron de la selección`);
  }
  pintarIncLeads();
  if (actSel) renderFaltan();
}

async function seleccionarActividad(a) {
  actSel = a;
  segFiltroMem = "todos";
  // Igual que los hitos: heredar el filtro de broker de la tanda anterior
  // escondería gente en ESTA sin que nadie lo haya pedido.
  segFiltroBrk = "todos";
  segFiltroTemp = "todos";
  segLleg = null;
  segOrden = "recientes";
  segOrdenDesc = true;
  segBuscarTxt = "";
  segIncAsis = false;
  segIncInact = false;
  segIncLeads = false;
  segInvitarTarde = null;
  segSinInvitacion = false;
  // Todos en sí otra vez: heredar el apagado de la tanda anterior haría
  // desaparecer un recordatorio sin que nadie lo pidiera en ESTA.
  segHitos = { rec_60: true, rec_15: true, enlace: true, confirmacion: true };
  segPreguntar = true;
  const bs = $("segBuscar"); if (bs) bs.value = "";
  const bx = $("segBuscarX"); if (bx) bx.classList.add("hidden");
  const ia = $("segIncAsis"); if (ia) ia.checked = false;
  const ii = $("segIncInact"); if (ii) ii.checked = false;
  const il = $("segIncLeads"); if (il) il.checked = false;
  pintarIncInact();
  pintarIncLeads();
  // Sin servicio no hay asistencia, así que «incluir a quienes ya asistieron»
  // no significa nada: se esconde en vez de dejar un control muerto.
  const iaRow = $("segIncAsis").closest("label");
  if (iaRow) iaRow.classList.toggle("hidden", esLibre(a));
  // Vuelve a encendido en cada actividad: es lo que se quiere casi siempre, y
  // dejarlo apagado de la tanda anterior significaría perder el rastreo sin
  // que nadie lo pidiera.
  segRastrear = true;
  const ra = $("segRastrear"); if (ra) ra.checked = true;
  const tr = $("segTardeRow"); if (tr) tr.classList.add("hidden");
  const tt = $("segTardeToggle"); if (tt) { tt.classList.remove("on"); tt.classList.remove("hidden"); }
  await cargarMiInvitacion(a);
  // Versiones (propia y para todos) de esta actividad: con ellas se arma lo
  // que sale. El editor solo se ve en las ajenas; las propias se editan en ✎.
  clearTimeout(versGuardarT);
  edVersProg.reset();
  await versProg.cargar(a.id, state.me.id);
  if (puedoPersonalizarInvitacion(a)) edVersProg.pintar();
  $("segProgTitulo").innerHTML = `Programar para <b>${esc(a.nombre)}</b> · ${fechaHoraCO(a.inicio)}`;
  renderHitos();
  refrescarBotonProgramar();
  $("segProgBloque").classList.remove("hidden");
  $("segFaltan").innerHTML = `<div class="naplica">Cargando…</div>`;
  renderSegmentos();

  // Los mensajes entrantes alimentan la temperatura: se esperan junto con lo
  // ya programado para no pintar la lista dos veces.
  await Promise.all([cargarYaProgramados(a.id), asegurarEntrantes()]);
  // NADIE marcado por defecto. Antes se pre-marcaban todos los que faltaban, y
  // eso —combinado con que el buscador oculta pero no desmarca— hacía que
  // buscar un nombre y darle «Programar» encolara a TODA la selección oculta,
  // no a quien se veía. Dos veces se programó a 40+ personas de un clic sin
  // querer. Para invitar a todos está «Marcar visibles»; el masivo silencioso
  // ya no es el camino por defecto.
  segSel = new Set();
  renderFaltan();
  $("segProgBloque").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function ocultarProg() {
  actSel = null;
  segSel = new Set();
  segYaProg = new Set();
  $("segProgBloque").classList.add("hidden");
  $("segFaltan").innerHTML = "";
  $("segFiltros").innerHTML = "";
  $("segLlegFila").innerHTML = "";
  segLleg = null;
  segFiltroBrk = "todos";
  segFiltroTemp = "todos";
  const bf = $("segBrkFila"); if (bf) bf.classList.add("hidden");
  $("segSelCount").textContent = "";
  const seg = $("segSegmentos"); if (seg) seg.innerHTML = "";
  const bs = $("segBuscar"); if (bs) bs.value = "";
  segBuscarTxt = "";
}

// Broker: eje APARTE de la membresía, y por eso desplegable y no una píldora más
// en la misma fila —ahí se leería como otra opción excluyente del mismo grupo—.
function pintarBrokersSeg(lista) {
  const fila = $("segBrkFila");
  if (!fila) return;
  const presentes = BROKERS.filter(b => lista.some(c => c.ftds?.[b.id]));
  fila.classList.toggle("hidden", !presentes.length);
  if (!presentes.length) {
    // Un filtro activo y escondido recortaría la lista sin que nada lo explique.
    segFiltroBrk = "todos";
    return;
  }
  const sel = $("segBrk");
  sel.innerHTML = `<option value="todos">Todos los brokers</option>`
    + presentes.map(b => `<option value="${b.id}">${esc(b.n)} (${lista.filter(c => c.ftds?.[b.id]).length})</option>`).join("");
  if (!presentes.some(b => b.id === segFiltroBrk)) segFiltroBrk = "todos";
  sel.value = segFiltroBrk;
  sel.onchange = () => { segFiltroBrk = sel.value; renderFaltan(); };
}

/* ---------- temperatura del invitado ---------- */
// Regla y cortes en temperatura.js (compartida con Masivo).

// Filtro por temperatura: el mismo desplegable que Masivo (pedido de Sanviv,
// 17/12/2026). Ordenar por temperatura no basta cuando se quiere invitar SOLO a
// los calientes: había que marcar a mano hasta donde empezaban los tibios.
const TEMPS = [["caliente", "Calientes"], ["tibio", "Tibios"], ["frio", "Fríos"]];
function pintarTempSeg(lista, tpTodos) {
  const sel = $("segTemp");
  if (!sel) return;
  const n = t => lista.filter(c => tpTodos.get(c.id).t === t).length;
  sel.innerHTML = `<option value="todos">Todas</option>`
    + TEMPS.map(([v, l]) => `<option value="${v}">${l} (${n(v)})</option>`).join("");
  sel.value = segFiltroTemp;
  sel.onchange = () => { segFiltroTemp = sel.value; renderFaltan(); };
}

// Qué dice cada dirección en cada orden: «ascendente» a secas no le dice al
// agente si arriba queda el caliente o el frío.
const ORDENES = {
  recientes: { n: "Recientes", desc: "Más nuevos en la comunidad primero", asc: "Más antiguos en la comunidad primero" },
  temp: { n: "Temperatura", desc: "Caliente primero", asc: "Frío primero" },
  az: { n: "A–Z", desc: "Z a A", asc: "A a Z" },
  mem: { n: "Membresía", desc: "Oro primero", asc: "Beca primero" },
};
// La dirección con la que arranca cada orden al elegirlo.
const ORDEN_DESC_DEF = { recientes: true, temp: true, az: false, mem: true };

function ordenarInvitados(lista) {
  const tp = new Map(lista.map(c => [c.id, temperaturaInvitado(c)]));
  const nom = (a, b) => a.nombre.localeCompare(b.nombre, "es");
  const sg = segOrdenDesc ? -1 : 1;
  // «Recientes» = cuándo entró a la comunidad (`comunidadDesde`, su primer FTD),
  // elegido por Sanviv. Quien no tiene esa fecha (un lead) va al final en las
  // dos direcciones: no es «el más antiguo», es que no hay dato.
  const porLlegada = (a, b) => {
    const x = a.comunidadDesde || "", y = b.comunidadDesde || "";
    if (!x || !y) return !x - !y;
    return sg * x.localeCompare(y);
  };
  const cmp = {
    recientes: (a, b) => porLlegada(a, b) || nom(a, b),
    temp: (a, b) => sg * (TEMP_ORD[tp.get(a.id).t] - TEMP_ORD[tp.get(b.id).t])
      || ((tp.get(a.id).d ?? 1e9) - (tp.get(b.id).d ?? 1e9)) || nom(a, b),
    az: (a, b) => sg * nom(a, b),
    mem: (a, b) => sg * ((NIVEL[a.mem] ?? 0) - (NIVEL[b.mem] ?? 0)) || nom(a, b),
  }[segOrden];
  return { lista: lista.slice().sort(cmp), tp };
}

function pintarOrden() {
  const sel = $("segOrd"), dir = $("segOrdDir");
  if (!sel || !dir) return;
  sel.value = segOrden;
  const o = segOrden === "mem" && segIncLeads ? { ...ORDENES.mem, asc: "Lead primero" } : ORDENES[segOrden];
  dir.textContent = segOrdenDesc ? "↓ Descendente" : "↑ Ascendente";
  dir.title = segOrdenDesc ? o.desc : o.asc;
  $("segOrdHint").textContent = segOrdenDesc ? o.desc : o.asc;
}

function renderFaltan() {
  if (!actSel) return;
  const sid = actSel.servicio_id;          // null si es una actividad puntual
  const lista = elegibles(sid);
  // Este aviso acompaña a `lista`, así que cuenta sobre el mismo universo: sin
  // el `!esInactivo` diría «faltan 3 sin teléfono» de gente que ya no aparece.
  const sinTel = state.clientes.filter(c =>
    c.owner_id === state.me.id && (segIncInact || !esInactivo(c))
    && (segIncLeads || !esLead(c))
    && (!sid || !c.acc[sid] || segIncAsis) && !c.tel).length;

  // Chips de filtro: "Todos" + solo las membresías presentes en la lista.
  const presentes = MEMS.filter(m => lista.some(c => c.mem === m));
  const chips = [["todos", `Todos (${lista.length})`]].concat(
    presentes.map(m => [m, `${m} (${lista.filter(c => c.mem === m).length})`]));
  $("segFiltros").innerHTML = chips.map(([v, l]) =>
    `<button class="pill ${segFiltroMem === v ? 'on' : ''}" data-fmem="${v}">${l}</button>`).join("");
  $("segFiltros").querySelectorAll("[data-fmem]").forEach(b => b.onclick = () => {
    segFiltroMem = b.dataset.fmem; renderFaltan();
  });
  const tpTodos = new Map(lista.map(c => [c.id, temperaturaInvitado(c)]));
  pintarTempSeg(lista, tpTodos);
  pintarBrokersSeg(lista);
  filtroLlegada($("segLlegFila"), segLleg, r => { segLleg = r; renderFaltan(); });

  // Filtro combinado: membresía + búsqueda por nombre.
  // `normBusqueda` y no `toLowerCase`: buscar «jose» tiene que encontrar a
  // «José», que es como está escrito en la lista.
  const q = normBusqueda(segBuscarTxt);
  const { lista: visibles, tp } = ordenarInvitados(lista.filter(c =>
    (segFiltroMem === "todos" || c.mem === segFiltroMem) &&
    (segFiltroBrk === "todos" || !!c.ftds?.[segFiltroBrk]) &&
    (segFiltroTemp === "todos" || tpTodos.get(c.id).t === segFiltroTemp) &&
    enRangoLleg(fechaFila(c), segLleg) &&
    (!q || normBusqueda(c.nombre).includes(q))));
  pintarOrden();

  $("segFaltan").innerHTML = visibles.length
    ? visibles.map(c => {
        const prog = segYaProg.has(c.id);
        return `
        <label class="seg-row${prog ? " yaprogfila" : ""}${esInactivo(c) ? " inact" : ""}">
          <input type="checkbox" data-cid="${c.id}" ${segSel.has(c.id) ? "checked" : ""}>
          <span class="badge b-${c.mem}">${c.mem}</span>${insigniasBroker(c)}
          <span class="nmtemp"><span class="nm">${esc(c.nombre)}</span><span class="segtemp ${tp.get(c.id).t}" title="${esc(tp.get(c.id).motivo)}"><b>${TEMP_NOM[tp.get(c.id).t]}</b> · ${esc(tp.get(c.id).motivo)}</span></span>
          ${fechaFilaHTML(c)}
          ${esInactivo(c) ? `<span class="badge b-inact" title="${esc(nombreMotivo(c.inactivoMotivo))}">😴 ${esc(motivoCorto(c.inactivoMotivo))}</span>` : ""}
          ${prog ? `<span class="yaprog" title="Ya tiene los mensajes programados para esta actividad">✓ ya programado</span>` : ""}
          ${sid && c.acc[sid] ? `<span class="yaasis">ya asistió</span>` : ""}
        </label>`; }).join("")
    : `<div class="naplica">${q ? "Nadie coincide con la búsqueda." : "Nadie en este filtro."}</div>`;
  // Solo sin filtros: con uno puesto, este número sería del universo entero y no
  // de lo que se está viendo.
  if (sinTel && segFiltroMem === "todos" && segFiltroBrk === "todos" && segFiltroTemp === "todos" && !q) $("segFaltan").insertAdjacentHTML("beforeend",
    `<div class="naplica">${sinTel} persona(s) sin teléfono no aparecen aquí.</div>`);

  $("segFaltan").querySelectorAll("input[data-cid]").forEach(inp => inp.onchange = () => {
    inp.checked ? segSel.add(inp.dataset.cid) : segSel.delete(inp.dataset.cid);
    actualizarConteo();
  });

  // botones marcar/desmarcar actúan sobre lo VISIBLE. «Marcar» salta a los que
  // ya tienen seguimiento: marcar de golpe es justo donde se cuelan los
  // duplicados. Si quieres uno de esos, lo marcas a mano.
  $("segMarcarVis").onclick = () => {
    const nuevos = visibles.filter(c => !segYaProg.has(c.id));
    nuevos.forEach(c => segSel.add(c.id));
    const omitidos = visibles.length - nuevos.length;
    renderFaltan();
    if (omitidos) toast(`${omitidos} ya tenían seguimiento · no se marcaron`);
  };
  $("segDesmarcarVis").onclick = () => { visibles.forEach(c => segSel.delete(c.id)); renderFaltan(); };
  actualizarConteo();
}

// ¿Hay WhatsApp vinculado? Sin él se puede usar todo el módulo —crear
// actividades, organizar, ver el registro— salvo poner mensajes en cola, que
// solo produciría envíos fallidos.
let canalListo = true;

async function revisarCanal() {
  canalListo = await canalVinculado();
  const cont = $("segSinCanal");
  if (canalListo) { cont.classList.add("hidden"); cont.innerHTML = ""; }
  else {
    cont.innerHTML = `
      <div class="alerta ojo">
        <div class="at">Tu WhatsApp no está vinculado</div>
        <div class="ax">Puedes crear actividades, organizar tu lista y revisar el registro,
          pero no programar envíos: saldrían todos con error. Vincúlalo en
          «Más → Mi WhatsApp» y vuelve.</div>
      </div>`;
    cont.classList.remove("hidden");
  }
  refrescarBotonProgramar();
}

/* ---------- selector de hitos ---------- */
// Apagar o encender la invitación. Se llama desde la casilla «Invitación» del
// selector, que sustituyó a la antigua «No enviar invitación»: la decisión es
// la misma y ahora vive donde se ve su efecto sobre el resto de la secuencia.
function alternarInvitacion(sinInvitacion) {
  segSinInvitacion = sinInvitacion;
  // Diferir la invitación no significa nada si no se envía: se esconde el
  // botón y se descarta la hora elegida.
  $("segTardeToggle").classList.toggle("hidden", segSinInvitacion);
  if (segSinInvitacion) {
    segInvitarTarde = null;
    $("segTardeRow").classList.add("hidden");
    $("segTardeToggle").classList.remove("on");
  }
  // Sin invitación no hay invitación que personalizar: se esconde el editor (y
  // su caja abierta) en vez de dejar un control que no haría nada.
  const mostrarMiInv = !segSinInvitacion && puedoPersonalizarInvitacion(actSel);
  $("segMiInvRow").classList.toggle("hidden", !mostrarMiInv);
  pintarMiImagen();
  // Sin invitación la frontera pasa a ser «ahora», así que cambian las horas
  // y puede volver a caber algo que antes no.
  renderHitos();
  refrescarBotonProgramar();
}

// Cuándo sale el primer mensaje de la tanda. Se calcula igual acá y en
// `programar()`: es la frontera de la que cuelga todo lo demás.
function primerContactoAhora() {
  const ahora = new Date();
  const cuandoInv = (segInvitarTarde && segInvitarTarde > ahora) ? segInvitarTarde : ahora;
  return { ahora, cuandoInv, primerContacto: segSinInvitacion ? ahora : cuandoInv };
}

// Pinta cada mensaje de la secuencia CON SU HORA. La hora es el punto: el
// agente no necesita que le expliquemos que un recordatorio de una hora antes
// queda encima de una invitación de las 5:48 — necesita ver «6:00 p. m.» al
// lado y decidir. Las que la regla ya impide van desactivadas y dicen por qué.
function renderHitos() {
  const cont = $("segHitos");
  if (!cont || !actSel) return;
  const inicio = new Date(actSel.inicio);
  const { ahora, cuandoInv, primerContacto } = primerContactoAhora();
  // En una ajena, la serie que va a salir es la del editor propio.
  // Sin las notas de voz bloqueadas: el resumen cuenta lo que sí sale.
  const serieVista = puedoPersonalizarInvitacion(actSel)
    ? sinBloqueados(actSel, serieMia.leerSilencioso(), miMedia
        || (actSel.imagen && !m1De(serieMia.leerSilencioso()).sinMedia ? actSel.imagen : null)).serie
    : actSel.serie_invitacion;

  // La invitación es una casilla más, no una fila fija: tenía su propio
  // «No enviar invitación» en otro sitio de la pantalla, y dos controles para
  // la misma decisión acaban contradiciéndose. Acá se apaga donde se ve su
  // efecto sobre el resto de la secuencia.
  const filaInv = `
      <label class="hito${segSinInvitacion ? " off" : ""}">
        <input type="checkbox" data-inv ${segSinInvitacion ? "" : "checked"}>
        <span class="hitolbl">Invitación</span>
        <span class="hitoq"><span class="hitohora">${segSinInvitacion
          ? "no se envía"
          : (segInvitarTarde && segInvitarTarde > ahora
             ? esc(fechaHoraCO(cuandoInv.toISOString())) : "ahora")}</span></span>
      </label>
      ${segSinInvitacion
        ? `<div class="hitonota">No se programa: das por hecho que ya los invitaste
             por llamada o por otro mensaje.</div>`
        : (serieVista?.partes?.length
          ? `<div class="hitonota serie">Invitación en serie: ${esc(resumenSerie(serieVista))}.</div>` : "")}`;

  // La pregunta reemplaza al primer recordatorio que sale: el de 1 h y, si ese
  // está apagado o no cabe, el de 15 min (Sanviv, 29/10/2026).
  const destino = destinoPregunta(inicio, primerContacto);
  const filaPregEn = destino || "rec_60";
  cont.innerHTML = filaInv + HITOS(inicio).map(([tipo, cuando]) => {
    // La regla manda sobre la preferencia: lo que saldría antes que la
    // invitación no se programa ni marcándolo, así que la casilla se apaga.
    const fuera = cuando <= primerContacto;
    const mins = Math.round((cuando - primerContacto) / 60000);
    const pegado = !fuera && mins <= MIN_PEGADO && AVISAN_PEGADO.has(tipo);
    const marcado = segHitos[tipo] && !fuera;
    return `
      <label class="hito${fuera ? " nula" : ""}${marcado ? "" : " off"}">
        <input type="checkbox" data-hito="${tipo}" ${marcado ? "checked" : ""} ${fuera ? "disabled" : ""}>
        <span class="hitolbl">${HITO_CORTO[tipo]}</span>
        ${tipo === "enlace" && marcado ? chipImgEnlace() : ""}
        <span class="hitoq">${fuera
          ? `<span class="hitohora">saldría antes que la invitación</span>`
          : `<span class="hitohora">${esc(fechaHoraCO(cuando.toISOString()))}</span>`
            + (pegado ? `<b class="hitocerca">${mins} min después</b>` : "")}</span>
      </label>
      ${!marcado && !fuera ? `<div class="hitonota">No se programa: ${CONSECUENCIA_HITO[tipo]}.</div>` : ""}
      ${tipo === filaPregEn && preguntaHabilitada() ? filaPregunta(destino, inicio) : ""}`;
  }).join("");

  cont.querySelectorAll("[data-hito]").forEach(ch => ch.onchange = e => {
    segHitos[e.target.dataset.hito] = e.target.checked;
    renderHitos();
  });
  const preg = cont.querySelector("[data-preg]");
  if (preg) preg.onchange = e => { segPreguntar = e.target.checked; renderHitos(); };
  // Solo si la casilla se puede usar: enfocar una apagada («sin enlace no
  // aplica») explicaría algo que en esa tanda no pasa.
  if (preg && !preg.disabled) enfocarUnaVez(preg.closest("label"), {
    id: "pregunta-link",
    selector: "#segHitos label:has([data-preg]:not(:disabled))",
    titulo: "Pregunta antes del link",
    texto: `Si no te escribió, le preguntamos si quiere el link. <b>Solo le llega si dice que sí.</b>`,
  });
  const inv = cont.querySelector("[data-inv]");
  if (inv) inv.onchange = e => alternarInvitacion(!e.target.checked);
  // Los botones viven dentro del <label> de la fila: sin preventDefault el
  // clic también alternaría la casilla del link.
  const add = cont.querySelector("[data-enlimg]");
  if (add) add.onclick = e => { e.preventDefault(); $("segEnlImgFile").click(); };
  const ver = cont.querySelector("[data-enlimgver]");
  if (ver) ver.onclick = e => { e.preventDefault(); window.open(actSel.imagen_enlace, "_blank", "noopener"); };
  const quitar = cont.querySelector("[data-enlimgx]");
  if (quitar) quitar.onclick = e => { e.preventDefault(); guardarImgEnlace(null); };
}

// La imagen del link es de la ACTIVIDAD: la reciben todos los que van a ella,
// programados antes o después y por quien sea. La base la copia a cada mensaje
// `enlace` al insertarlo y la propaga a los que aún no salen cuando cambia
// (sql/2026-11-05_61). Solo el dueño la cambia: es su actividad.
async function guardarImgEnlace(url) {
  const a = actSel;
  const { error } = await SB.from("actividades").update({ imagen_enlace: url }).eq("id", a.id);
  if (error) { toast("⚠ No se pudo guardar la imagen: " + error.message); return; }
  a.imagen_enlace = url;
  toast(url ? "Imagen del link guardada para toda la actividad" : "El link vuelve a salir sin imagen");
  if (actSel === a) renderHitos();
}

// Botón discreto dentro de la fila del link. Va pegado a la casilla y no en
// una sección aparte porque la decisión es la misma —qué lleva el mensaje del
// link— y la mayoría de las tandas no lo usan: una sección propia sería ruido
// fijo para algo opcional.
function chipImgEnlace() {
  const img = actSel.imagen_enlace;
  const mia = actSel.owner_id === state.me?.id;
  if (segImgEnlaceSubiendo) return `<span class="hitoimg sub">Subiendo…</span>`;
  // En una ajena no hay nada que ofrecer si su dueño no puso imagen.
  if (!img) return mia ? `<button type="button" class="hitoimg" data-enlimg
      title="Adjuntar una imagen al link de todos los que van a esta actividad">＋ Imagen</button>` : "";
  return `<span class="hitoimg con">
      <button type="button" class="hitoimgver" data-enlimgver
        title="${mia ? "Ver la imagen" : "El link sale con esta imagen (la puso quien creó la actividad)"}">
        <img src="${esc(img)}" alt=""><span>Con imagen</span></button>
      ${mia ? `<button type="button" class="hitoimgx" data-enlimgx title="Quitar la imagen del link de todos"
        aria-label="Quitar la imagen">✕</button>` : ""}</span>`;
}

// La pregunta reemplaza a un recordatorio y existe para decidir si sale el
// enlace: sin alguno de los dos no hay nada que preguntar. La base aplica la
// misma regla: reemplaza al rec_60 si la tanda lo tiene, si no al rec_15.
const destinoPregunta = (inicio, primerContacto) => {
  const t = Object.fromEntries(HITOS(inicio));
  return ["rec_60", "rec_15"].find(k => segHitos[k] && t[k] > primerContacto) || null;
};
const preguntaPosible = destino => !!destino && segHitos.enlace;
function filaPregunta(destino, inicio) {
  const posible = preguntaPosible(destino);
  const on = posible && segPreguntar;
  const plazo = horaCO(new Date(inicio.getTime() + PREGUNTA_PLAZO_MIN * 60000).toISOString());
  return `
      <label class="hito sub${posible ? "" : " nula"}${on ? "" : " off"}">
        <input type="checkbox" data-preg ${on ? "checked" : ""} ${posible ? "" : "disabled"}>
        <span class="hitolbl">Si no respondió, preguntar</span>
        <span class="hitoq"><span class="hitohora">${posible
          ? (destino === "rec_60" ? "en lugar del de 1&nbsp;h" : "en lugar del de 15&nbsp;min")
          : (destino ? "sin enlace no aplica" : "sin recordatorios")}</span></span>
      </label>
      ${on ? `<div class="hitonota sub">A quien no te escribió desde la invitación le llega
        «Nombre, ¿deseas que te envíe el link?» (o una variación) en vez del recordatorio.${destino === "rec_60"
        ? " No recibe el de 15 min," : ""} Recibe el link solo si contesta que sí hasta las ${esc(plazo)} (15 min después de empezar, o 15 min desde que le llega la pregunta si sale tarde)</div>` : ""}`;
}

// El botón dice lo que va a pasar: es el último punto donde el agente puede
// darse cuenta de que olvidó (o dejó puesto) el modo «sin invitación».
const etiquetaProgramar = () =>
  !canalListo ? "Vincula tu WhatsApp para programar"
  : segSinInvitacion ? "Programar sin invitación"
  : !segRastrear ? "Programar sin rastrear el enlace" : "Programar mensajes";
const refrescarBotonProgramar = () => {
  const b = $("segProgramar");
  b.textContent = etiquetaProgramar();
  b.disabled = !canalListo;
};

function actualizarConteo() {
  if (!actSel) return;
  const uni = elegibles(actSel.servicio_id);
  const total = uni.length;
  const sel = uni.filter(c => segSel.has(c.id)).length;
  const yaProg = uni.filter(c => segYaProg.has(c.id)).length;
  $("segSelCount").textContent = `${sel} de ${total} seleccionados`
    + (yaProg ? ` · ${yaProg} ya programado${yaProg === 1 ? "" : "s"}` : "");
}

async function programar() {
  if (!actSel) { toast("Elige una actividad primero"); return; }
  if (!(await exigirAporte())) return;
  // Se vuelve a comprobar aquí (no solo al entrar): el canal pudo caerse
  // mientras el agente armaba la selección, y encolar sin canal solo genera
  // errores.
  if (!(await canalVinculado())) {
    await revisarCanal();
    toast("Vincula tu WhatsApp en «Más → Mi WhatsApp» para poder programar");
    return;
  }
  // Lo que se encola sale de la actividad como está HOY en la base, no de la
  // copia que se tomó al abrir el panel. El 07/12/2026 se guardó una nota de voz
  // y se tocó «Programar» mientras la lista aún se recargaba: el panel quedó con
  // la copia vieja y 50 invitaciones salieron sin el audio.
  const { data: fresca, error: eAct } = await SB.from("actividades")
    .select(COLS_ACTIVIDAD).eq("id", actSel.id).maybeSingle();
  if (!eAct && !fresca) { toast("Esa actividad ya no existe; recarga la página"); return; }
  if (fresca) Object.assign(actSel, fresca);
  const inicio = new Date(actSel.inicio);
  const ahora = new Date();
  if (inicio <= ahora) { toast("Esta actividad ya empezó; crea una nueva"); return; }

  const marcados = elegibles(actSel.servicio_id).filter(c => segSel.has(c.id));
  if (!marcados.length) { toast("No hay nadie seleccionado"); return; }

  // A quien ya tiene seguimiento vivo para esta actividad se le OMITE, no se le
  // avisa y se sigue. Antes esto era una advertencia dentro del confirm y se
  // podía pasar por encima: el 11/08 un agente programó tres tandas seguidas y
  // 48 clientes acabaron con tres seguimientos cada uno — 12 mensajes por
  // persona esa noche, en cuatro ráfagas de tres idénticos. Nadie quiere eso
  // nunca, así que dejó de ser una decisión del que programa.
  //
  // La regla de verdad vive en el índice `seguimientos_uno_activo_por_actividad`
  // (Postgres). Esto de aquí es para que el agente vea lo que va a pasar antes
  // de darle, no el límite: el límite tiene que estar donde no se pueda saltar.
  const repetidos = marcados.filter(c => segYaProg.has(c.id));
  const seleccion = marcados.filter(c => !segYaProg.has(c.id));
  const omitidos = repetidos.length
    ? `\n\n(${repetidos.length} ya ten${repetidos.length === 1 ? "ía" : "ían"} seguimiento `
      + `para esta actividad y se om${repetidos.length === 1 ? "ite" : "iten"}.)`
    : "";

  if (!seleccion.length) {
    toast(repetidos.length === 1
      ? "Esa persona ya tiene seguimiento para esta actividad"
      : "Todas ya tienen seguimiento para esta actividad");
    return;
  }

  // Confirmación SIEMPRE, con el número y algunos nombres. Es la red que faltó:
  // el buscador oculta a los seleccionados que no coinciden, así que la única
  // forma de saber a cuántos se les va a escribir de verdad es contar la
  // selección entera aquí y decírselo antes de encolar nada.
  // Si se difirió la invitación, debe caer entre ahora y el inicio de la
  // actividad. (No aplica si no se va a enviar invitación.) Se valida ANTES del
  // confirm para poder decir en ese mismo aviso qué recordatorios se omiten.
  if (!segSinInvitacion && segInvitarTarde) {
    if (segInvitarTarde <= ahora) { toast("La hora de envío ya pasó; elige una futura"); return; }
    if (segInvitarTarde >= inicio) { toast("La invitación debe salir antes de que empiece la actividad"); return; }
  }

  // NADA sale antes que la invitación: es el primer contacto. Los recordatorios
  // se cuelgan del inicio de la actividad, así que al diferir la invitación uno
  // puede caer ANTES. Pasó en producción: actividad de las 19:00 con la
  // invitación diferida a las 18:01, y el recordatorio de una hora salió a las
  // 18:00 — 61 personas leyeron «en 1 hora empieza X» sin haber sido invitadas.
  // Diferir la invitación es justamente para saltarse ese recordatorio, no para
  // adelantarlo. Sin invitación (el agente ya invitó por fuera) el primer
  // contacto vuelve a ser «ahora», que es la regla que había antes.
  const cuandoInv = (segInvitarTarde && segInvitarTarde > ahora) ? segInvitarTarde : ahora;
  const primerContacto = segSinInvitacion ? ahora : cuandoInv;

  // Invitación en serie: sin invitación no hay serie que mandar.
  // En una ajena manda lo que el agente ve en su editor (arranca con la de la
  // actividad, así que sin tocarlo es la misma).
  const ajenaP = puedoPersonalizarInvitacion(actSel);
  let serieMiaLeida = null;
  if (ajenaP) {
    serieMiaLeida = serieMia.leer();
    if (serieMiaLeida === false) return;   // leer() ya dijo qué falta
  }
  // Versiones (09/12/2026): cada persona recibe la de su nivel. La propia
  // General de un agente sigue siendo su invitación de siempre.
  const optsVers = { invPropiaGeneral: ajenaP && hayMiInv()
    ? { texto: miInvitacion.trim() || null, media: miMedia, serie: serieMiaLeida } : null };
  // Una «fuente» por invitación distinta: cada una con su serie, sus marcas
  // del mensaje 1 y su propia ola de envío (los tiempos de la serie se
  // reparten entre quienes la reciben, igual que antes con una sola).
  const fuentes = new Map();
  const fuenteDe = c => {
    const r = versProg.resolver(c.mem, "invitacion", optsVers);
    const mia = !r || (r.de === "propiaGeneral" && r.v === optsVers.invPropiaGeneral);
    const clave = mia ? "base" : `${r.de}:${claveNiv(r.niveles)}`;
    if (fuentes.has(clave)) return fuentes.get(clave);
    // Sin versión: lo de siempre (la del agente en una ajena, si la tiene).
    const serieSel = mia ? (ajenaP ? serieMiaLeida : actSel.serie_invitacion) : (r.v.serie || null);
    const texto = mia ? ((ajenaP && miInvitacion.trim()) || actSel.msg_invitacion) : (r.v.texto || null);
    const media = mia ? (ajenaP ? miMedia : null) : (r.v.media || null);
    // Las notas de voz «Solo yo» de quien creó la actividad se ven en el
    // editor pero no salen: desde aquí todo trabaja con la serie que se manda.
    const sb = ajenaP
      ? sinBloqueados(actSel, serieSel, media || (actSel.imagen && !m1De(serieSel).sinMedia ? actSel.imagen : null))
      : { serie: serieSel, m1Fuera: false, promovido: null };
    const serie = (!segSinInvitacion && sb.serie?.partes?.length) ? sb.serie : null;
    const f = { clave, de: mia ? null : r.de, texto, media, serieLeida: sb.serie,
      // ¿La imagen de la actividad le llega como heredada? Así fue siempre en
      // las ajenas, y en una versión es «la de arriba».
      hereda: ajenaP || !mia,
      m1: m1De(sb.serie), m1Fuera: sb.m1Fuera, promovido: sb.promovido,
      serie, nPartes: 1 + (serie ? serie.partes.length : 0), miembros: [] };
    fuentes.set(clave, f);
    return f;
  };
  const posF = new Map();
  for (const c of seleccion) { const f = fuenteDe(c); posF.set(c.id, [f, f.miembros.length]); f.miembros.push(c); }
  const fuenteC = c => posF.get(c.id)[0];
  const tParte = (c, k) => { const [f, i] = posF.get(c.id); return cuandoParte(f.serie, cuandoInv.getTime(), i, k, f.miembros.length); };
  // El «nada antes que la invitación» se extiende a la serie entera: el
  // recordatorio de una persona no puede caer entre sus mensajes 2 y 3. El piso
  // es por PERSONA, porque en una ola cada una termina a una hora distinta.
  const pisoDe = c => segSinInvitacion ? ahora.getTime() : tParte(c, fuenteC(c).nPartes - 1);
  const recsDe = c => Object.fromEntries(RECS
    .map(k => [k, versProg.resolver(c.mem, k, optsVers)?.v]).filter(([, v]) => typeof v === "string" && v.trim()));

  // Lo que se omite se DICE. Saltarse un recordatorio en silencio es tan malo
  // como mandarlo fuera de orden, solo que se descubre más tarde.
  // Dos motivos distintos para que algo no salga, y no se pueden mezclar: uno
  // lo impone la regla y el otro lo eligió el agente. Decir «saldría antes que
  // la invitación» de algo que él desmarcó sería mentirle sobre su propia
  // decisión, y al revés lo dejaría creyendo que puede recuperarlo marcándolo.
  const seOmiten = HITOS(inicio)
    .filter(([tipo, cuando]) => segHitos[tipo] && cuando <= primerContacto)
    .map(([tipo]) => NOMBRE_HITO[tipo]);
  const apagados = HITOS(inicio)
    .filter(([tipo, cuando]) => !segHitos[tipo] && cuando > primerContacto)
    .map(([tipo]) => NOMBRE_HITO[tipo]);
  const porQue = segSinInvitacion
    ? "esa hora ya pasó"
    : `saldría${seOmiten.length === 1 ? "" : "n"} antes que la invitación`;
  // Si la invitación sale un día distinto al de la actividad y el texto dice
  // «hoy» a mano en vez de usar {dia}, ese mensaje va a mentir. Pasó de verdad:
  // 64 invitaciones salieron diciendo «hoy» para actividades de 1 y 2 días
  // después. Las plantillas por defecto ya usan {dia}, pero cada agente puede
  // tener la suya guardada, así que el aviso protege también a quien no la haya
  // actualizado.
  const invTexto = [...fuentes.values()].map(f => f.m1.sinTexto ? ""
    : (f.texto || plantillasUsuario.invitacion || PLANTILLAS_DEF.invitacion)).join("\n");
  const diaQueDira = etiquetaDia(actSel.inicio, cuandoInv.toISOString(), null);
  // No basta con buscar «hoy»: hay plantillas que dicen «esta noche tenemos»,
  // que miente igual y además también se rompe si la actividad es de mañana.
  const DICE_HOY = /\bhoy\b|\besta (noche|tarde|mañana)\b/i;
  const loQueDice = (invTexto.match(DICE_HOY) || [""])[0].toLowerCase();
  const avisoDia = (!segSinInvitacion && diaQueDira !== "hoy"
                    && loQueDice && !invTexto.includes("{dia}"))
    ? `\n\n⚠ La invitación dice «${loQueDice}», pero la actividad es ${diaQueDira}.`
      + `\nCámbialo por {dia} en «✎ Mensajes» y saldrá solo.`
    : "";

  // Se pregunta solo si el recordatorio de 1 h llega a programarse (con la
  // invitación muy encima no sale, y entonces tampoco hay a qué reemplazar).
  const preguntar = preguntaHabilitada() && segPreguntar && preguntaPosible(destinoPregunta(inicio, primerContacto));
  const avisoOmitidos = (seOmiten.length
    ? `\n\nNo se programa${seOmiten.length === 1 ? "" : "n"} ${seOmiten.join(" ni ")}: ${porQue}.`
    : "")
    + (apagados.length
    ? `\n\nNo se programa${apagados.length === 1 ? "" : "n"} ${apagados.join(" ni ")}: lo desmarcaste.`
    : "")
    // Quedarse sin enlace es la única omisión que deja a la persona sin poder
    // entrar. Se dice aparte y en mayúsculas porque es fácil desmarcarlo
    // pensando que es un recordatorio más.
    + (!segHitos.enlace ? `\n\n⚠ NADIE va a recibir el enlace de la sala.` : "")
    + (segHitos.enlace && actSel.imagen_enlace ? `\n\nEl mensaje del link va con la imagen de la actividad.` : "")
    + (preguntar ? `\n\nA quien no te haya escrito desde la invitación se le pregunta si quiere el link `
      + `en vez del ${destinoPregunta(inicio, primerContacto) === "rec_60" ? "recordatorio de 1 h" : "recordatorio de 15 min"}, `
      + `y solo lo recibe si contesta que sí.` : "");

  // Las inactivas se dicen en el confirm con nombre propio: es la última
  // pantalla antes de encolar cinco mensajes por persona.
  const inact = seleccion.filter(esInactivo);
  const avisoInact = inact.length
    ? `

😴 ${inact.length} de ellas están inactivas: `
      + inact.slice(0, 4).map(c => `${c.nombre.split(" ")[0]} (${motivoCorto(c.inactivoMotivo).toLowerCase()})`).join(", ")
      + (inact.length > 4 ? ` y ${inact.length - 4} más` : "") + "."
    : "";

  // Si no queda NI UN mensaje por enviar, programar solo crearía seguimientos
  // huérfanos: filas «activas» que nadie va a recibir y que después bloquean
  // volver a programar a esa persona para esta actividad.
  const quedanMensajes = (segSinInvitacion ? 0 : 1)
    + HITOS(inicio).filter(([tipo, cuando]) => segHitos[tipo] && cuando > primerContacto).length;
  if (!quedanMensajes) {
    toast("Así no se enviaría ningún mensaje. Marca al menos uno.");
    return;
  }

  // Con una serie larga (muchas personas, por mensaje y con minutos) el último
  // mensaje puede caer después de que empiece la actividad. Lo que quede por
  // debajo del piso no sale, y si eso es el ENLACE alguien se queda sin poder
  // entrar: eso no se programa.
  let avisoSerie = "";
  const conSerie = [...fuentes.values()].filter(f => f.serie);
  if (conSerie.length) {
    const afectados = HITOS(inicio)
      .filter(([tipo, cuando]) => segHitos[tipo] && cuando > primerContacto)
      .map(([tipo, cuando]) => [tipo, seleccion.filter(c => pisoDe(c) >= cuando.getTime()).length])
      .filter(([, k]) => k);
    const sinEnlace = afectados.find(([tipo]) => tipo === "enlace");
    if (sinEnlace) {
      toast(`Con esa serie, ${sinEnlace[1]} persona${sinEnlace[1] === 1 ? "" : "s"} terminaría${sinEnlace[1] === 1 ? "" : "n"} de recibir la invitación después de que empiece la actividad y se quedaría${sinEnlace[1] === 1 ? "" : "n"} sin el enlace. Usa pausa natural, menos minutos o invita más temprano.`);
      return;
    }
    avisoSerie = conSerie.map(f => `\n\nLa invitación${fuentes.size > 1 ? ` de ${f.miembros.length} persona${f.miembros.length === 1 ? "" : "s"}` : ""} son ${resumenSerie(f.serie)}.`).join("")
      + afectados.map(([tipo, k]) => `\nA ${k} persona${k === 1 ? "" : "s"} no le${k === 1 ? "" : "s"} llega ${NOMBRE_HITO[tipo]}: saldría antes que el último mensaje de su invitación.`).join("");
  }

  const n = seleccion.length;
  const primeros = seleccion.slice(0, 8).map(c => c.nombre.split(" ")[0]).join(", ");
  const mas = n > 8 ? ` y ${n - 8} más` : "";
  // El tope diario también corta invitaciones, y sin invitación la base
  // cancela el resto del seguimiento. Se simula con los mismos tiempos que
  // se encolan abajo, sobre la cola real del agente.
  const nuevas = [];
  seleccion.forEach((c, i) => {
    const s = `n:${i}`;
    if (!segSinInvitacion) for (let k = 0; k < fuenteC(c).nPartes; k++)
      nuevas.push({ t: tParte(c, k), tipo: k ? "invitacion_parte" : "invitacion", serie: s });
    for (const [tipo, cuando] of HITOS(inicio))
      if (segHitos[tipo] && cuando.getTime() > pisoDe(c)) nuevas.push({ t: cuando.getTime(), tipo, serie: s });
  });
  // Cuántos reciben cada versión (si la actividad tiene grupos por nivel).
  let avisoVers = "";
  if (versProg.grupos().length) {
    const cuenta = new Map();
    for (const c of seleccion) {
      const g = versProg.grupoDe("propia", c.mem) || versProg.grupoDe("todos", c.mem);
      const n = g ? nombreGrupo(g.niveles) : "General";
      cuenta.set(n, (cuenta.get(n) || 0) + 1);
    }
    avisoVers = "\n\nVersión por nivel: " + [...cuenta].map(([n, k]) => `${n} ${k}`).join(" · ") + ".";
  }
  let avisoTope = "";
  try { avisoTope = avisoCupo(simularCupo(await cargarCola(), nuevas), n); }
  catch { avisoTope = "\n\n(No se pudo revisar el límite diario de envíos.)"; }

  const aviso = `Vas a programar los mensajes de «${actSel.nombre}» para ${n} persona${n === 1 ? "" : "s"}:\n${primeros}${mas}.${omitidos}${avisoVers}${avisoInact}${avisoOmitidos}${avisoSerie}${avisoDia}${avisoTope}`;
  if (!confirm(aviso + `\n\n¿Programar?`)) return;

  const btn = $("segProgramar");
  btn.disabled = true; btn.textContent = "Programando…";
  try {
    // 1) un seguimiento por persona (copia los datos de la actividad).
    // Si la actividad rastrea, cada uno nace con su token: es lo que después
    // permite decir QUIÉN entró, y no solo cuántos.
    const rastrear = segRastrear;
    const segRows = seleccion.map(c => ({
      cliente_id: c.id, actividad_id: actSel.id, actividad: actSel.nombre,
      inicio: actSel.inicio, enlace: actSel.enlace,
      clic_token: rastrear ? nuevoToken() : null,
    }));
    const { data: segs, error: e1 } = await SB.from("seguimientos")
      .insert(segRows).select("id, cliente_id, clic_token");
    if (e1) throw e1;

    // ¿Quiénes ya recibieron una invitación HOY (otra actividad)? Para no
    // repetir el saludo, esos usan la invitación "extra" (sin hola).
    // Si no se va a invitar, esta consulta no hace falta.
    const inicioDia = new Date(); inicioDia.setHours(0, 0, 0, 0);
    const finDia = new Date(); finDia.setHours(23, 59, 59, 999);
    const tels = [...new Set(seleccion.map(c => c.tel))];
    let yaInvitados = new Set();
    if (tels.length && !segSinInvitacion) {
      const { data: previas } = await SB.from("mensajes_programados")
        .select("telefono")
        .eq("tipo", "invitacion")
        .neq("estado", "cancelado")
        .in("telefono", tels)
        .gte("enviar_en", inicioDia.toISOString())
        .lte("enviar_en", finDia.toISOString());
      yaInvitados = new Set((previas || []).map(r => r.telefono));
    }

    // 2) los mensajes por persona. `cuandoInv` y `primerContacto` se calcularon
    // arriba, antes del confirm, para poder avisar allí qué se omite.
    const msgs = [];
    const tiempos = () => {
      // Acá es donde el selector deja de ser interfaz: lo desmarcado no llega
      // a existir como fila. La regla del primer contacto sigue aparte, abajo,
      // porque esa no la puede desactivar nadie.
      const t = HITOS(inicio).filter(([tipo]) => segHitos[tipo]);
      if (!segSinInvitacion) t.unshift(["invitacion", cuandoInv]);
      return t;
    };
    // Qué invitación sale, de más específica a más general: la que el agente
    // escribió para ESTA actividad → la que puso el dueño de la actividad → su
    // plantilla de siempre. Gana la más específica porque es la que alguien se
    // tomó el trabajo de escribir para este caso.

    for (const seg of segs) {
      const c = seleccion.find(x => x.id === seg.cliente_id);
      const f = fuenteC(c);
      const { m1, m1Fuera, promovido, serie } = f;
      const tInv = new Date(tParte(c, 0));
      const tpl = plantillas(c.nombre, nombreParaPersonas(actSel), actSel.inicio, actSel.enlace,
        yaInvitados.has(c.tel), f.texto, c.tzOff, tInv.toISOString(), recsDe(c));
      const piso = pisoDe(c);
      let preguntaPuesta = false;
      // Saludo del nuevo día: lo lleva solo el PRIMER hito que sale (y la
      // pregunta del link, que va en su lugar), si cae en otro día que el último
      // mensaje de la invitación —o que el momento de programar, sin invitación—.
      let primerHito = null, saludar = false;
      const nombreCorto = c.nombre.trim().split(/\s+/)[0];
      for (const [tipo, cuandoBase] of tiempos()) {
        // La invitación de cada persona sale en SU turno de la serie (con una
        // sola parte, es exactamente `cuandoInv`, como siempre).
        const cuando = tipo === "invitacion" ? tInv : cuandoBase;
        if (tipo !== "invitacion" && cuando.getTime() <= piso) continue;
        const fila = {
          seguimiento_id: seg.id, tipo, enviar_en: cuando.toISOString(),
          telefono: c.tel, texto: tpl[tipo],
        };
        if (tipo !== "invitacion" && !primerHito) {
          primerHito = tipo;
          saludar = esOtroDia(new Date(piso).toISOString(), fila.enviar_en, c.tzOff);
          if (saludar) fila.texto = conSaludo(fila.texto, nombreCorto, fila.enviar_en, c.tzOff);
        }
        // Imagen de la invitación, por orden de precedencia:
        //   0. la que el agente puso para SUS envíos de una actividad ajena.
        //   1. la subida para ESTA actividad → media_url (vía ya probada: hay
        //      invitaciones enviadas con media_url y sin servicio_id).
        //   2. si no hay, y la actividad es de un servicio, se manda el
        //      servicio_id y el worker resuelve la imagen vigente al enviar,
        //      así no se congela si se cambia después.
        // Se manda UNA sola, para que no haya ambigüedad.
        // `m1.sinMedia` corta la herencia: el agente movió la imagen heredada a
        // otro mensaje (o la quitó), así que el primero NO debe volver a
        // traerla del catálogo ni de la actividad ajena.
        if (tipo === "invitacion") {
          if (m1Fuera) {
            // El 1 era una nota de voz que no se puede enviar: va el siguiente
            // en su lugar, o la plantilla sola (sin adjunto de nadie).
            if (promovido) {
              fila.texto = textoParte(promovido.texto, c.nombre, nombreParaPersonas(actSel), actSel.inicio, actSel.enlace, c.tzOff, tInv.toISOString());
              if (promovido.media) fila.media_url = promovido.media;
            }
          } else if (f.media) fila.media_url = f.media;
          else if (actSel.imagen && !(f.hereda && m1.sinMedia)) fila.media_url = actSel.imagen;
          else if (actSel.servicio_id && !m1.sinMedia) fila.servicio_id = actSel.servicio_id;
          // Mensaje 1 sin plantilla (nota de voz, o solo imagen/video). Solo si
          // de verdad lleva un adjunto propio: sin él saldría un mensaje vacío,
          // y entonces manda la plantilla, que es lo seguro.
          if (!m1Fuera && m1.sinTexto && fila.media_url) fila.texto = "";
        }
        // El enlace se resuelve al enviar (el texto conserva el token {enlace}).
        // Con rastreo, cada persona recibe SU url puente en vez de la de Zoom:
        // el clic queda a su nombre y el destino se resuelve vigente al abrirlo,
        // así que da igual que la sala todavía no esté puesta.
        if (tipo === "enlace") {
          fila.enlace_url = seg.clic_token
            ? urlRastreada(seg.clic_token)
            : (actSel.enlace || null);
        }
        msgs.push(fila);
        // La pregunta va como fila aparte, a la hora del PRIMER recordatorio de
        // esa persona y `retenido`: la base la activa (y cancela el
        // recordatorio) solo si no respondió. Por persona, porque con una
        // serie larga a alguien se le puede caer el de 1 h y quedarle el de 15.
        if ((tipo === "rec_60" || tipo === "rec_15") && preguntar && !preguntaPuesta) {
          preguntaPuesta = true;
          const texto = aplicar(PREGUNTA_LINK, { nombre: nombreCorto });
          msgs.push({
            seguimiento_id: seg.id, tipo: "pregunta_link", estado: "retenido",
            enviar_en: cuando.toISOString(), telefono: c.tel,
            texto: (saludar && primerHito === tipo)
              ? conSaludo(texto, nombreCorto, cuando.toISOString(), c.tzOff) : texto,
          });
        }
        // Las partes 2..4 van justo detrás de la invitación. Tipo propio
        // (`invitacion_parte`): el tope diario decide en el mensaje 1 y, si ese
        // salió, la serie llega entera; si no sale, la base cancela las demás.
        if (tipo === "invitacion" && serie) {
          serie.partes.forEach((pt, j) => {
            const t = new Date(tParte(c, j + 1));
            const parte = {
              seguimiento_id: seg.id, tipo: "invitacion_parte", parte: j + 2,
              enviar_en: t.toISOString(), telefono: c.tel,
              texto: textoParte(pt.texto, c.nombre, nombreParaPersonas(actSel), actSel.inicio, actSel.enlace, c.tzOff, t.toISOString()),
            };
            if (pt.media) parte.media_url = pt.media;
            msgs.push(parte);
          });
        }
      }
    }
    // El insert en lote manda la UNIÓN de columnas de todas las filas, y a la
    // fila que no trae una le llega NULL, no el default de la base. La pregunta
    // trae `estado` ('retenido'); sin esto las demás iban con estado NULL, la
    // base las rechazaba y la tanda quedaba sin mensajes (28/10/2026).
    for (const m of msgs) m.estado ??= "pendiente";
    const { error: e2 } = await SB.from("mensajes_programados").insert(msgs);
    if (e2) {
      // Sin mensajes, esos seguimientos serían filas «activas» que nadie recibe
      // y que bloquean volver a programar a esas personas para esta actividad.
      await SB.from("seguimientos").update({ estado: "cancelado" }).in("id", segs.map(x => x.id));
      throw e2;
    }

    // Marca a los seleccionados como "invitados" al servicio, así pasan de
    // «por invitar» a «invitados» en la vista por servicio.
    //
    // REGLA DE ORO: a quien YA ASISTIÓ no se le toca nada. Ni `acc` ni `conf`.
    // Reinvitar a alguien no puede moverle el estado hacia atrás por ningún
    // motivo — se queda en «asistió» y el repaso no vuelve a preguntar por él.
    //
    // Y a quien todavía no ha asistido se le REFRESCA la fecha de invitación.
    // Antes solo se escribía si estaba vacía, y esa fecha vieja era el problema:
    // el repaso preguntaba por la invitación de hace tres semanas y, al
    // responder «no asistió», borraba la invitación que se acababa de hacer hoy.
    const hoy = hoyISO();
    if (actSel.servicio_id) {
      // Actividad del catálogo: `acc` y `conf` van indexados por servicio.
      const sid = actSel.servicio_id;
      for (const c of seleccion) {
        if ((c.acc || {})[sid]) continue;            // ya asistió: intocable
        if ((c.conf || {})[sid] === hoy) continue;   // ya está al día
        c.conf = { ...(c.conf || {}), [sid]: hoy };
        await SB.from("clientes").update({ conf: c.conf }).eq("id", c.id);
      }
    } else {
      // Actividad puntual: se guarda en su propio mapa, con el nombre y la
      // hora copiados, para que el perfil y el repaso no dependan de que la
      // actividad siga existiendo.
      // `z` (tipo de zoom) se copia acá para que el registro siga siendo
      // auto-contenido: los cuatro sitios que tocan la asistencia no tienen que
      // ir a buscar la actividad, que además puede estar cerrada o borrada.
      for (const c of seleccion) {
        const prev = (c.pun || {})[actSel.id];
        if (!prev || (actSel.zoom_tipo || null) !== (prev.z || null)) {
          c.pun = { ...(c.pun || {}),
            [actSel.id]: { n: actSel.nombre, i: actSel.inicio, conf: prev?.conf || hoy,
                           ...(prev || {}),
                           ...(actSel.zoom_tipo ? { z: actSel.zoom_tipo } : {}) } };
          await SB.from("clientes").update({ puntuales: c.pun }).eq("id", c.id);
        }
      }
    }

    // Guarda la selección en el historial de segmentos (automático).
    await guardarSegmentoHistorial(seleccion.map(c => c.id), actSel.id, actSel.nombre);

    // El texto se guarda DESPUÉS de encolar, y solo si se encoló: lo que queda
    // guardado es exactamente el que salió. Si falla, no se pierde nada —
    // los mensajes ya llevan el texto resuelto adentro.
    if (ajenaP) await guardarMiInvitacion(actSel.id, fuentes.get("base")?.serieLeida ?? sinBloqueados(actSel, serieMiaLeida,
      miMedia || (actSel.imagen && !m1De(serieMiaLeida).sinMedia ? actSel.imagen : null)).serie);
    if (ajenaP) await versProg.guardar(actSel.id);

    const nota = segSinInvitacion
      ? " · sin invitación (empieza en los recordatorios)"
      : (segInvitarTarde && segInvitarTarde > ahora)
        ? ` · invitación sale ${fechaHoraCO(cuandoInv.toISOString())}` : "";
    toast(`✓ ${segs.length} seguimiento(s) · ${msgs.length} mensaje(s) programado(s)${nota}`
        + (rastrear ? " · enlace rastreado" : ""));
    ocultarProg();
    renderActivos();
    renderLogs();
  } catch (err) {
    // 23505 = índice único. El único que puede saltar aquí es el de «un
    // seguimiento activo por persona y actividad», y salta cuando la pantalla
    // tenía datos viejos: dos pestañas abiertas, o alguien programando lo mismo
    // desde otro sitio. El mensaje crudo de Postgres no le dice nada a nadie.
    if (esSinAporte(err)) {
      abrirAporte(true, "planes");
    } else if (err.code === "23505" && (err.message || "").includes("uno_activo_por_actividad")) {
      toast("⚠ Alguien de esa lista ya tenía seguimiento para esta actividad. "
          + "No se duplicó nada; vuelve a abrir la actividad para ver el estado real.");
      await cargarYaProgramados(actSel.id);
      renderFaltan();
      actualizarConteo();
    } else {
      toast("⚠ " + err.message);
    }
  } finally {
    // No se re-habilita a ciegas: si el canal se cayó mientras tanto, el botón
    // debe quedar deshabilitado.
    refrescarBotonProgramar();
  }
}

/* ================= SEGMENTOS (historial + guardados) ================= */
// Se guardan en la tabla `segmentos` (owner_id, nombre, definicion jsonb).
// definicion = { tipo:"historial"|"guardado", cliente_ids:[...], actividad:"..." }
// El historial es automático y rota (se conservan los N más recientes);
// los "guardados" son permanentes y no rotan.
let segmentos = [];   // cache de los segmentos del agente

async function cargarSegmentos() {
  const { data, error } = await SB.from("segmentos")
    .select("id, nombre, definicion, created_at")
    .eq("owner_id", state.me.id)
    .order("created_at", { ascending: false });
  segmentos = error ? [] : (data || []);
}

// La entrada del historial se unifica POR ACTIVIDAD (`clave`), no por tanda: el
// agente programa de a poquitos según le van confirmando, y una entrada por
// tanda llenaba el historial de versiones incompletas de la misma lista.
async function guardarSegmentoHistorial(clienteIds, actividadId, actividadNombre) {
  await guardarHistorialSegmento({
    clienteIds,
    nombre: actividadNombre,
    clave: `act:${actividadId}`,
  });
  await cargarSegmentos();
}

// Guarda la selección ACTUAL como segmento permanente, con nombre.
async function guardarSegmentoManual() {
  if (!actSel) return;
  const ids = elegibles(actSel.servicio_id).filter(c => segSel.has(c.id)).map(c => c.id);
  if (!ids.length) { toast("No hay nadie seleccionado para guardar"); return; }
  const nombre = (prompt("Nombre para este segmento:", "") || "").trim();
  if (!nombre) return;
  try {
    await SB.from("segmentos").insert({
      owner_id: state.me.id, nombre,
      definicion: { tipo: "guardado", cliente_ids: ids, actividad: actSel.nombre },
    });
    await cargarSegmentos();
    renderSegmentos();
    toast(`✓ Segmento «${nombre}» guardado`);
  } catch (err) { toast("⚠ " + err.message); }
}

// Aplica un segmento a la selección actual: marca solo a las personas que
// siguen siendo elegibles (les falta el servicio o el toggle lo permite, y
// tienen teléfono). Avisa cuántas se omitieron.
function aplicarSegmento(seg) {
  if (!actSel) return;
  const guardados = new Set(seg.definicion?.cliente_ids || []);
  const uni = elegibles(actSel.servicio_id);
  const validos = uni.filter(c => guardados.has(c.id));
  segSel = new Set(validos.map(c => c.id));
  const omitidos = guardados.size - validos.length;
  renderFaltan();
  toast(omitidos > 0
    ? `Segmento aplicado · ${validos.length} marcados, ${omitidos} ya no aplican`
    : `Segmento aplicado · ${validos.length} marcados`);
}

async function eliminarSegmento(id) {
  try {
    await SB.from("segmentos").delete().eq("id", id);
    await cargarSegmentos();
    renderSegmentos();
  } catch (err) { toast("⚠ " + err.message); }
}

function renderSegmentos() {
  const cont = $("segSegmentos");
  if (!cont) return;
  if (!segmentos.length) { cont.innerHTML = ""; return; }
  const guardados = segmentos.filter(s => s.definicion?.tipo === "guardado");
  const historial = segmentos.filter(s => s.definicion?.tipo === "historial");

  const chip = (s, esHist) => {
    const n = (s.definicion?.cliente_ids || []).length;
    const et = esHist ? "hist" : "";
    const star = esHist ? "" : `<span class="star">★</span>`;
    return `<span class="segchip ${et}">
      ${star}<span data-seg="${s.id}">${esc(s.nombre)} · ${n}</span>
      <span class="x" data-segdel="${s.id}" title="Eliminar">✕</span>
    </span>`;
  };

  // Los recientes van plegados: son ocho chips con nombre largo que empujaban
  // la lista de personas —lo que el agente vino a hacer— fuera de la pantalla.
  cont.innerHTML =
    (guardados.length ? `<div class="pstitle" style="margin:0 0 4px">⭐ Segmentos guardados</div>` : "") +
    guardados.map(s => chip(s, false)).join("") +
    (historial.length ? `<details class="segacc">
      <summary>Invitados recientes<span class="pcn">${historial.length}</span></summary>
      <div class="segaccbody">${historial.map(s => chip(s, true)).join("")}</div>
    </details>` : "");

  cont.querySelectorAll("[data-seg]").forEach(el => el.onclick = () => {
    const s = segmentos.find(x => x.id === el.dataset.seg);
    if (s) aplicarSegmento(s);
  });
  cont.querySelectorAll("[data-segdel]").forEach(el => el.onclick = () => {
    if (confirm("¿Eliminar este segmento?")) eliminarSegmento(el.dataset.segdel);
  });
}

/* ================= CANCELAR EN BLOQUE ================= */
// Cancela los seguimientos activos de una actividad y sus mensajes pendientes.
// El RLS decide el alcance solo: un agente cancela los suyos; un director,
// además, los de sus agentes. No hace falta filtrar aquí por dueño.
// Devuelve cuántos seguimientos se cancelaron.
async function cancelarSeguimientosDe(actividadId) {
  const { data: segs } = await SB.from("seguimientos")
    .select("id").eq("actividad_id", actividadId).eq("estado", "activo");
  const ids = (segs || []).map(s => s.id);
  if (!ids.length) return 0;
  await SB.from("mensajes_programados")
    .update({ estado: "cancelado" }).in("seguimiento_id", ids).eq("estado", "pendiente");
  await SB.from("seguimientos").update({ estado: "cancelado" }).in("id", ids);
  return ids.length;
}

// Cuántos seguimientos activos tiene una actividad, dentro de lo que quien
// pregunta puede ver. Sirve para decir en el aviso qué se va a cancelar.
async function contarSeguimientosDe(actividadId) {
  const { count } = await SB.from("seguimientos")
    .select("id", { count: "exact", head: true })
    .eq("actividad_id", actividadId).eq("estado", "activo");
  return count || 0;
}

// Ids de MIS seguimientos activos de una actividad (regla de oro: solo congelo
// lo mío, aunque un director vea los de su equipo).
async function misSegsDe(actividadId) {
  const { data } = await SB.from("seguimientos")
    .select("id").eq("actividad_id", actividadId)
    .eq("estado", "activo").eq("owner_id", state.me.id);
  return (data || []).map(s => s.id);
}

// Congelar: retener el enlace y la confirmación pendientes. Se empuja su
// `enviar_en` al centinela; el estado sigue `pendiente` (no es cancelar).
async function congelarEnlace(actividadId) {
  const ids = await misSegsDe(actividadId);
  if (!ids.length) return 0;
  const { error, count } = await SB.from("mensajes_programados")
    .update({ enviar_en: CONGELADO_TS }, { count: "exact" })
    .in("seguimiento_id", ids).in("tipo", ["enlace", "confirmacion"])
    .eq("estado", "pendiente").lt("enviar_en", CONGELADO_CORTE);
  if (error) throw error;
  return count || 0;
}

// Liberar: el enlace sale YA y la confirmación CONF_OFFSET_MIN después. Solo
// toca los congelados (enviar_en >= centinela), no un pendiente normal.
async function descongelarEnlace(actividadId) {
  const ids = await misSegsDe(actividadId);
  if (!ids.length) return 0;
  const ahora = new Date();
  const conf = new Date(ahora.getTime() + CONF_OFFSET_MIN * 60000);
  const r1 = await SB.from("mensajes_programados")
    .update({ enviar_en: ahora.toISOString() }, { count: "exact" })
    .in("seguimiento_id", ids).eq("tipo", "enlace")
    .eq("estado", "pendiente").gte("enviar_en", CONGELADO_CORTE);
  const r2 = await SB.from("mensajes_programados")
    .update({ enviar_en: conf.toISOString() })
    .in("seguimiento_id", ids).eq("tipo", "confirmacion")
    .eq("estado", "pendiente").gte("enviar_en", CONGELADO_CORTE);
  if (r1.error || r2.error) throw (r1.error || r2.error);
  return r1.count || 0;
}

// Estado del enlace por actividad, para el botón de la tarjeta: "congelado" si
// hay un enlace mío pendiente en el centinela, "congelable" si hay uno pendiente
// a su hora normal. Sin entrada = no hay enlace mío que congelar (ya salió o no
// programé). Dos consultas, como `contarEntradas`.
async function estadoEnlace(actIds) {
  const res = new Map();
  if (!actIds.length) return { enlace: res };
  const { data: segs } = await SB.from("seguimientos")
    .select("id, actividad_id").in("actividad_id", actIds)
    .eq("estado", "activo").eq("owner_id", state.me.id);
  const porSeg = new Map((segs || []).map(s => [s.id, s.actividad_id]));
  if (!porSeg.size) return { enlace: res };
  const { data: msgs } = await SB.from("mensajes_programados")
    .select("seguimiento_id, enviar_en")
    .in("seguimiento_id", [...porSeg.keys()]).eq("tipo", "enlace").eq("estado", "pendiente");
  for (const m of msgs || []) {
    const act = porSeg.get(m.seguimiento_id);
    if (esCongelado(m.enviar_en)) res.set(act, "congelado");
    else if (res.get(act) !== "congelado") res.set(act, "congelable");
  }
  return { enlace: res };
}

/* ================= CAMBIO DE HORA ================= */
// Si se mueve la hora de una actividad, los mensajes pendientes quedan mal en
// dos sentidos: saldrían a la hora vieja Y el texto anunciaría una hora que ya
// no es («en 1 hora empieza X (7:00 p. m.)»). Se corrigen ambos.
//
// La invitación no se re-temporiza —su hora es cuándo invitas, no cuándo
// empieza— pero su texto sí menciona la hora, así que se regenera igual.
//
// El texto solo se regenera en los seguimientos PROPIOS: los de un agente se
// escribieron con SUS plantillas, y sobreescribirlos con las del director le
// cambiaría la redacción a alguien más. A esos solo se les corrige la hora.
// Cambió el nombre que ven las personas: los mensajes que aún no salen se
// corrigen reemplazando el nombre viejo por el nuevo. Reemplazo y no
// regeneración: así no se vuelve a sortear el texto ni se pisa la invitación
// que cada agente escribió. Alcanza lo que el RLS deja ver (como el cambio
// de hora); otros equipos de una `para_todos` quedan con el nombre anterior.
async function renombrarPendientes(actividadId, antes, ahora) {
  if (!antes || !ahora) return 0;
  const { data: segs } = await SB.from("seguimientos")
    .select("id").eq("actividad_id", actividadId).eq("estado", "activo");
  if (!segs || !segs.length) return 0;
  const { data: msgs } = await SB.from("mensajes_programados")
    .select("id, texto").in("seguimiento_id", segs.map(s => s.id)).eq("estado", "pendiente");
  const cambiar = (msgs || []).filter(m => m.texto && m.texto.includes(antes));
  let n = 0;
  await Promise.all(cambiar.map(async m => {
    // `estado = pendiente` en el filtro: si el worker lo mandó entretanto, no se toca.
    const { data } = await SB.from("mensajes_programados")
      .update({ texto: m.texto.split(antes).join(ahora) })
      .eq("id", m.id).eq("estado", "pendiente").select("id");
    if (data && data.length) n++;
  }));
  return n;
}

async function reprogramarPorHora(actividadId, nuevoInicioISO, nombreAct, enlace, msgInv, serie) {
  const { data: segs } = await SB.from("seguimientos")
    .select("id, owner_id, created_at, clientes(nombre, tz_offset_min, membresia)")
    .eq("actividad_id", actividadId).eq("estado", "activo");
  if (!segs || !segs.length) return { movidos: 0, cancelados: 0 };

  // Cada persona con la versión de su nivel (versiones.js): la invitación y
  // los recordatorios que le tocaron al programar, con la hora nueva.
  const versDe = mem => {
    const r = versForm.actividadId === actividadId ? versForm.resolver(mem, "invitacion") : null;
    const recs = versForm.actividadId !== actividadId ? {} : Object.fromEntries(RECS
      .map(k => [k, versForm.resolver(mem, k)?.v]).filter(([, v]) => typeof v === "string" && v.trim()));
    return r ? { msgInv: r.v.texto || null, serie: r.v.serie || null, recs } : { msgInv, serie, recs };
  };
  const info = new Map(segs.map(s =>
    [s.id, { mio: s.owner_id === state.me.id, nombre: s.clientes?.nombre || "",
             tzOff: s.clientes?.tz_offset_min ?? null, creado: s.created_at,
             vers: versDe(s.clientes?.membresia) }]));

  const { data: msgs } = await SB.from("mensajes_programados")
    .select("id, tipo, parte, seguimiento_id, enviar_en, texto")
    .in("seguimiento_id", [...info.keys()]).eq("estado", "pendiente");
  if (!msgs || !msgs.length) return { movidos: 0, cancelados: 0 };

  const t = new Date(nuevoInicioISO).getTime();
  const nuevaHora = Object.fromEntries(HITOS(new Date(t)));
  const ahora = Date.now();

  // La misma regla que al programar, por la otra puerta: nada puede salir antes
  // que la invitación. Si esa persona todavía tiene la invitación PENDIENTE
  // —diferida y sin salir— y la hora nueva mete un recordatorio antes, ese
  // recordatorio se cancela en vez de adelantarse a la invitación.
  const invPendiente = new Map();
  // Con una invitación en serie, el piso es su ÚLTIMA parte pendiente: un
  // recordatorio tampoco puede caer entre el mensaje 2 y el 3.
  const invInicio = new Map();
  for (const m of msgs) {
    if (m.tipo !== "invitacion" && m.tipo !== "invitacion_parte") continue;
    const t = new Date(m.enviar_en).getTime();
    invPendiente.set(m.seguimiento_id, Math.max(invPendiente.get(m.seguimiento_id) ?? 0, t));
    if (m.tipo === "invitacion") invInicio.set(m.seguimiento_id, t);
  }

  // Un texto por seguimiento (no por mensaje): así el sorteo de snippets sale
  // una sola vez por persona, igual que al programar.
  const textos = new Map();
  for (const [id, d] of info) {
    // La invitación de este seguimiento puede seguir pendiente para otro día:
    // se usa su `enviar_en` real para que `{dia}` no diga «hoy» de más.
    if (d.mio && d.nombre) textos.set(id, plantillas(d.nombre, nombreAct, nuevoInicioISO,
      enlace, false, d.vers.msgInv, d.tzOff,
      invInicio.has(id) ? new Date(invInicio.get(id)).toISOString() : nuevoInicioISO, d.vers.recs));
  }

  // Saludo del nuevo día con la hora nueva (ver `conSaludo`). Lo lleva el
  // primer hito que todavía va a salir, si ninguno salió ya y cae en otro día
  // que el último mensaje de la invitación (o que cuando se programó, sin
  // invitación del sistema). Hace falta ver también lo ya enviado: una
  // invitación que salió ayer es justo el caso.
  const saludoDe = new Map();   // seguimiento_id → { tipo, iso } del hito que saluda
  const pregunta = new Map();   // seguimiento_id → fila de la pregunta del link retenida
  {
    const { data: otros } = await SB.from("mensajes_programados")
      .select("id, tipo, seguimiento_id, estado, enviar_en, enviado_en, texto")
      .in("seguimiento_id", [...info.keys()]).in("estado", ["enviado", "retenido"]);
    const ref = new Map(), yaSalio = new Set();
    for (const m of [...(otros || []), ...msgs]) {
      const esInv = m.tipo === "invitacion" || m.tipo === "invitacion_parte";
      if (esInv) {
        const t = new Date(m.enviado_en || m.enviar_en).getTime();
        ref.set(m.seguimiento_id, Math.max(ref.get(m.seguimiento_id) ?? 0, t));
      } else if (m.estado === "enviado") yaSalio.add(m.seguimiento_id);
      if (m.tipo === "pregunta_link" && m.estado === "retenido") pregunta.set(m.seguimiento_id, m);
    }
    for (const m of msgs) {
      const cuando = nuevaHora[m.tipo];
      if (!cuando || esCongelado(m.enviar_en) || yaSalio.has(m.seguimiento_id)) continue;
      if (cuando.getTime() <= Math.max(ahora, invPendiente.get(m.seguimiento_id) ?? 0)) continue;
      const prev = saludoDe.get(m.seguimiento_id);
      if (!prev || cuando.getTime() < new Date(prev.iso).getTime())
        saludoDe.set(m.seguimiento_id, { tipo: m.tipo, iso: cuando.toISOString() });
    }
    for (const [id, h] of saludoDe) {
      const d = info.get(id);
      const desde = ref.has(id) ? new Date(ref.get(id)).toISOString() : d.creado;
      if (!desde || !esOtroDia(desde, h.iso, d.tzOff)) saludoDe.delete(id);
    }
  }

  const aCancelar = [];
  const tareas = [];
  for (const m of msgs) {
    // Un mensaje CONGELADO se deja intacto: cambiar la hora de la actividad no
    // debe liberar un enlace que el agente retuvo a propósito. Se libera solo
    // desde «▶ Enviar enlace».
    if (esCongelado(m.enviar_en)) continue;
    const tpl = textos.get(m.seguimiento_id);
    const cuando = nuevaHora[m.tipo];
    const campos = {};
    // Una invitación SIN texto es una nota de voz (o solo imagen/video) puesta
    // así a propósito: regenerarla le pegaría la plantilla detrás del audio.
    const sinTexto = m.tipo === "invitacion" && !(m.texto || "").trim();
    if (tpl && tpl[m.tipo] && !sinTexto) {
      campos.texto = tpl[m.tipo];
      const sal = saludoDe.get(m.seguimiento_id);
      const d0 = info.get(m.seguimiento_id);
      if (sal && sal.tipo === m.tipo)
        campos.texto = conSaludo(campos.texto, d0.nombre.trim().split(/\s+/)[0], sal.iso, d0.tzOff);
    }
    // Las partes de la serie no se mueven (cuelgan de la invitación, no del
    // inicio), pero su `{hora}` sí cambió: se regenera cada una con su texto.
    const d = info.get(m.seguimiento_id);
    const pt = m.tipo === "invitacion_parte" && d?.vers.serie?.partes?.[m.parte - 2];
    if (pt && d?.mio && d.nombre) campos.texto = textoParte(pt.texto, d.nombre, nombreAct, nuevoInicioISO, enlace, d.tzOff, m.enviar_en);
    if (cuando) {
      // Si con la hora nueva ese recordatorio quedó en el pasado —o antes de una
      // invitación que todavía no ha salido— no se programa hacia atrás: se
      // cancela.
      const piso = Math.max(ahora, invPendiente.get(m.seguimiento_id) ?? 0);
      if (cuando.getTime() <= piso) { aCancelar.push(m.id); continue; }
      campos.enviar_en = cuando.toISOString();
    }
    if (Object.keys(campos).length)
      tareas.push(SB.from("mensajes_programados").update(campos).eq("id", m.id));
  }

  // La pregunta del link sale en lugar del primer recordatorio: lleva el mismo
  // saludo que él, o ninguno. Solo se retoca el saludo, no la variación sorteada.
  for (const [id, p] of pregunta) {
    const d = info.get(id);
    if (!d?.mio || !d.nombre) continue;
    const sal = saludoDe.get(id);
    const nuevo = (sal && (sal.tipo === "rec_60" || sal.tipo === "rec_15"))
      ? conSaludo(p.texto, d.nombre.trim().split(/\s+/)[0], sal.iso, d.tzOff)
      : quitarSaludo(p.texto);
    if (nuevo !== p.texto)
      tareas.push(SB.from("mensajes_programados").update({ texto: nuevo }).eq("id", p.id));
  }

  // En tandas para no abrir cien peticiones a la vez.
  for (let i = 0; i < tareas.length; i += 20) await Promise.all(tareas.slice(i, i + 20));
  if (aCancelar.length) {
    await SB.from("mensajes_programados").update({ estado: "cancelado" }).in("id", aCancelar);
  }
  return { movidos: tareas.length, cancelados: aCancelar.length };
}

// ¿Está marcada la asistencia de esta persona a ESTA actividad? La asistencia
// vive en dos sitios según el tipo —`acc[servicio]` las del catálogo,
// `puntuales[actividad].acc` las puntuales— y la regla va en un solo lugar
// porque la usan el panel de entradas y el diálogo de cancelar.
const asistioA = (c, actividadId, servicioId) => !c ? false
  : servicioId ? !!(c.acc || {})[servicioId]
               : !!((c.pun || {})[actividadId] || {}).acc;

/* ================= QUIÉNES ENTRARON ================= */
// Panel de la actividad: quién abrió su enlace y quién no, con la asistencia
// editable a mano. El clic es una señal muy buena pero no infalible —quien ya
// tenía el enlace de antes entra sin generar clic, y quien abre desde otro
// teléfono aparece como que no entró—, así que el agente tiene que poder
// corregir en los dos sentidos sin salir de aquí.
//
// La asistencia se escribe donde le corresponde a cada tipo de actividad: en
// `acc[servicio]` las del catálogo, en `puntuales[actividad].acc` las puntuales.
async function abrirEntradas(a) {
  const sid = a.servicio_id;
  $("repTit").textContent = "Quiénes entraron";
  $("repSub").textContent = "Cargando…";
  $("repBody").innerHTML = `<div class="naplica">Un momento…</div>`;
  $("repOverlay").classList.add("open");

  const { data, error } = await SB.from("seguimientos")
    .select("id, owner_id, cliente_id, clic_token, clic_en, clics, created_at, clientes(nombre)")
    .eq("actividad_id", a.id).neq("estado", "cancelado");
  if (error) { $("repBody").innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }

  // «Respondió» = te escribió por WhatsApp DESPUÉS del primer mensaje que le
  // salió de este seguimiento. Solo para los tuyos: los chats que se ven son
  // los de tu WhatsApp. Si algo falla, el panel sale igual, sin esa marca.
  const mios = (data || []).filter(s => s.owner_id === state.me?.id).map(s => s.id);
  const [primerEnvio] = await Promise.all([primerosEnvios(mios), mios.length && asegurarEntrantes()]);
  const respondio = (s, c) => {
    const p = primerEnvio.get(s.id);
    return p && escribioTras(c, p) ? entranteDe(c) : null;
  };

  // NO se filtra por token. Desde que el rastreo se decide por tanda, una misma
  // actividad puede tener gente rastreada y gente sin rastrear, y a los segundos
  // igual hay que poder marcarles la asistencia a mano — en una puntual este
  // panel es el único sitio donde se puede.
  const filas = data || [];
  const cerrar = () => $("repOverlay").classList.remove("open");
  $("repCerrar").onclick = cerrar;
  $("repOverlay").onclick = e => { if (e.target.id === "repOverlay") cerrar(); };

  const asistio = c => asistioA(c, a.id, sid);

  const pintar = () => {
    const conCli = filas.map(s => ({ s, c: state.clientes.find(x => x.id === s.cliente_id) }));
    const rastreados = conCli.filter(({ s }) => s.clic_token);
    const entraron = rastreados.filter(({ s }) => s.clic_en);
    const tarde    = rastreados.filter(({ s }) => !s.clic_en && s.clics);
    const nada     = rastreados.filter(({ s }) => !s.clic_en && !s.clics);
    // Sin token no hay nada que informar sobre ellos: se listan aparte, con su
    // botón de marcar, y sin fingir que «no entraron».
    const sinTok   = conCli.filter(({ s }) => !s.clic_token);

    const fila = ({ s, c }) => {
      const nombre = s.clientes?.nombre || "(cliente)";
      const marcada = asistio(c);
      const resp = respondio(s, c);
      return `<div class="prow">
        <div class="pl"><span class="pn">${esc(nombre)}</span>
          ${s.clic_en ? `<span class="sfecha">abrió ${esc(fechaHoraCO(s.clic_en))}</span>`
           : s.clics ? `<span class="pdate">abrió tarde · no cuenta</span>` : ""}
          ${resp ? `<span class="sfecha" title="Te escribió por WhatsApp después de tu mensaje">💬 respondió ${esc(fechaHoraCO(resp))}</span>` : ""}
        </div>
        <div class="pr">
          ${marcada
            ? `<span class="pdate">✓ asistió</span>
               <button class="pmark off" data-quitar="${s.cliente_id}" title="Quitar asistencia">✕</button>`
            : `<button class="pmark" data-marcar="${s.cliente_id}">✓ Marcar asistencia</button>`}
        </div></div>`;
    };

    const grupo = (titulo, lista, vacio) =>
      `<div class="pstitle">${titulo} (${lista.length})</div>` +
      (lista.length ? lista.map(fila).join("") : `<div class="naplica">${vacio}</div>`);

    // Escribir a quienes asistieron ESE día (clic a tiempo o marca de esta
    // fecha, `asistioEseDia`), no a quienes alguna vez fueron a ese servicio.
    // Solo los míos: visibilidad no es propiedad de envío. Va a Masivo para no
    // tener otra vía de envío con sus propias protecciones.
    const yaEmpezo = new Date(a.inicio) <= new Date();
    const asis = yaEmpezo ? conCli
      .filter(({ s, c }) => s.owner_id === state.me?.id && asistioEseDia(s, c, a))
      .map(({ s }) => s.cliente_id) : [];
    const btnAsis = asis.length
      ? `<button class="pmark" id="repEscAsis" style="margin-bottom:10px">💬 Escribir a quienes asistieron (${asis.length})</button>`
      : "";

    const nResp = conCli.filter(({ s, c }) => respondio(s, c)).length;
    $("repSub").textContent = nResp ? `${a.nombre} · 💬 ${nResp} te respondi${nResp === 1 ? "ó" : "eron"}` : a.nombre;
    $("repBody").innerHTML = btnAsis + (!filas.length
        ? `<div class="naplica">A esta actividad no le programaste a nadie.</div>`
        : (rastreados.length
            ? grupo("👆 Entraron", entraron, "Nadie ha abierto su enlace todavía.")
              + (tarde.length ? grupo("Abrieron tarde · no cuenta como asistencia", tarde, "") : "")
              + grupo("Sin abrir", nada, "Todos abrieron su enlace 🎉")
            : "")
          + (sinTok.length
              ? grupo(rastreados.length ? "Sin enlace rastreado · márcalos a mano" : "Invitados",
                      sinTok, "")
              : ""))
      + (rastreados.length
          ? `<div class="msgshelp" style="margin-top:12px">Un clic dice que abrió el enlace,
              no que se quedó. Quien ya tenía el enlace de antes puede haber entrado sin
              aparecer aquí: por eso puedes marcar y quitar la asistencia a mano.</div>`
          : filas.length
            ? `<div class="msgshelp" style="margin-top:12px">Esta tanda salió sin enlace
                rastreado, así que no hay forma de saber quién entró: la asistencia se
                marca a mano.</div>`
            : "");

    const be = $("repEscAsis");
    if (be) be.onclick = async () => {
      cerrar();
      // A demanda, como masivo.js hace con este archivo: evita el ciclo de imports.
      const m = await import("./masivo.js");
      m.abrirConAsistentes(a, asis);
    };
    $("repBody").querySelectorAll("[data-marcar]").forEach(b => b.onclick = () => cambiar(b.dataset.marcar, true, b));
    $("repBody").querySelectorAll("[data-quitar]").forEach(b => b.onclick = () => cambiar(b.dataset.quitar, false, b));
  };

  // Escribe la asistencia. La fecha es la del INICIO de la actividad, no la de
  // hoy: si el agente corrige el lunes una clase del viernes, la asistencia es
  // del viernes.
  const fechaAct = () => {
    const d = new Date(a.inicio);
    const p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  const cambiar = async (clienteId, marcar, btn) => {
    const c = state.clientes.find(x => x.id === clienteId);
    if (!c) { toast("Ese cliente ya no está en tu lista"); return; }
    btn.disabled = true;
    const campos = {};
    if (sid) {
      c.acc = { ...(c.acc || {}) };
      if (marcar) c.acc[sid] = fechaAct(); else delete c.acc[sid];
      campos.acc = c.acc;
    } else {
      c.pun = { ...(c.pun || {}) };
      const prev = c.pun[a.id] || { n: a.nombre, i: a.inicio, ...(a.zoom_tipo ? { z: a.zoom_tipo } : {}) };
      if (marcar) c.pun[a.id] = { ...prev, acc: fechaAct() };
      else { const { acc, ...resto } = prev; c.pun[a.id] = resto; }
      campos.puntuales = c.pun;
      // Si la actividad ES un zoom de venta, marcar la asistencia marca la
      // etapa. Solo al marcar: quitar la asistencia no deshace el embudo.
      if (marcar && syncZoom(c, a.id, "hecha", fechaAct())) campos.zooms = c.zooms;
    }
    const { error } = await SB.from("clientes").update(campos).eq("id", c.id);
    if (error) { toast("⚠ " + error.message); btn.disabled = false; return; }
    toast(marcar ? `✓ ${c.nombre.split(" ")[0]} asistió` : `Asistencia quitada a ${c.nombre.split(" ")[0]}`);
    pintar();
  };

  pintar();
}

/* ================= ENVÍOS MASIVOS ================= */
// Se exporta para que masivo.js lo refresque justo después de encolar: el
// agente acaba de mandar y espera ver el envío ahí, no al recargar la página.
// `campanas` se escribía y nunca se leía: un masivo salía y desaparecía de la
// vista. El agente no tenía cómo saber cómo iba ni cómo pararlo, y son decenas
// de mensajes saliendo desde su WhatsApp personal — justo donde más falta hace
// poder frenar.
//
// El progreso NO se guarda en `campanas`: se cuenta desde `mensajes_programados`
// al pintar. `campanas.total` es lo que se encoló, y el estado real de cada
// mensaje lo mueve el worker. Guardar un contador aparte sería una segunda
// verdad que se desincroniza en cuanto un envío falle.
const CAMP_BADGE = {
  enviado:   ["ok",   "✓"],
  error:     ["err",  "⚠"],
  pendiente: ["pend", "⏳"],
  cancelado: ["can",  "✕"],
};

export async function renderCampanas(abrir) {
  const cont = $("segCampanas");
  if (!cont) return;
  // Se despliega solo cuando se acaba de enviar algo. El resto del tiempo queda
  // plegado: son diez tarjetas con barra y nombre largo, y empujaban fuera de
  // pantalla el registro, que es lo que se consulta a diario.
  if (abrir) $("segCampSec").open = true;

  // Solo las propias: un director ve las campañas de sus agentes por RLS, pero
  // cancelar el envío de otro desde acá sería meterse en su trabajo.
  const { data: camps, error } = await SB.from("campanas")
    .select("id, nombre, enviar_en, total, created_at")
    .eq("owner_id", state.me.id)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) { cont.innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }
  if (!camps || !camps.length) {
    $("segCampCnt").textContent = 0;
    cont.innerHTML = `<div class="segempty">
      <div class="eh">Todavía no has enviado masivos</div>
      <p>Cuando envíes uno con «✉ Masivo», aquí ves cómo va y puedes cancelarlo.</p>
    </div>`;
    return;
  }

  // Un solo viaje para todas: traer los estados y contarlos acá sale más barato
  // que una consulta de conteo por campaña.
  const { data: msgs } = await SB.from("mensajes_programados")
    .select("campana_id, estado")
    .in("campana_id", camps.map(c => c.id));
  const cuenta = new Map();
  for (const m of msgs || []) {
    const e = cuenta.get(m.campana_id) || {};
    e[m.estado] = (e[m.estado] || 0) + 1;
    cuenta.set(m.campana_id, e);
  }

  const vivas = camps.filter(c => (cuenta.get(c.id) || {}).pendiente > 0);
  $("segCampCnt").textContent = vivas.length;

  cont.innerHTML = camps.map(c => {
    const n = cuenta.get(c.id) || {};
    const pend = n.pendiente || 0;
    const hechos = (n.enviado || 0) + (n.error || 0) + (n.cancelado || 0);
    const total = hechos + pend || c.total || 0;
    const pct = total ? Math.round(((n.enviado || 0) / total) * 100) : 0;
    // Se reusa `.logbadge`, que ya tiene los cuatro estados con sus colores:
    // el registro y esto hablan de lo mismo y deben verse igual.
    const chips = ["enviado", "error", "pendiente", "cancelado"]
      .filter(e => n[e])
      .map(e => `<span class="logbadge ${CAMP_BADGE[e][0]}">${CAMP_BADGE[e][1]} ${n[e]}</span>`)
      .join("");
    return `
    <article class="actcard">
      <div class="am campclic" data-campver="${c.id}" title="Ver a quién le llegó">
        <h4>${esc(c.nombre || "(sin texto)")} <span class="campver">›</span></h4>
        <div class="ameta">
          <span class="atime">${fechaHoraCO(c.enviar_en)}</span>
          ${chips}
        </div>
        <div class="campbarra"><i style="width:${pct}%"></i></div>
        <div class="camppie">${n.enviado || 0} de ${total} enviados${
          pend ? ` · <b>${pend} en cola</b>` : " · terminado"}</div>
      </div>
      <div class="ab">
        ${pend ? `<button class="pmark off" data-campx="${c.id}">✕ Cancelar los ${pend}</button>` : ""}
      </div>
    </article>`;
  }).join("");

  cont.querySelectorAll("[data-campver]").forEach(el => el.onclick = () => {
    const c = camps.find(x => x.id === el.dataset.campver);
    if (c) abrirCampana(c);
  });

  cont.querySelectorAll("[data-campx]").forEach(b => b.onclick = async () => {
    const c = camps.find(x => x.id === b.dataset.campx);
    const pend = (cuenta.get(b.dataset.campx) || {}).pendiente || 0;
    // Se dice que lo YA enviado no se puede recoger: es lo que la gente asume
    // mal de un botón de cancelar, y aquí son mensajes que ya llegaron.
    if (!confirm(`¿Cancelar los ${pend} mensaje(s) que faltan por salir de «${c?.nombre || "este envío"}»?\n\n`
               + `Los que ya se enviaron no se pueden recoger.`)) return;
    b.disabled = true;
    const { error } = await SB.from("mensajes_programados")
      .update({ estado: "cancelado" })
      .eq("campana_id", b.dataset.campx).eq("estado", "pendiente");
    if (error) { toast("⚠ " + error.message); b.disabled = false; return; }
    toast(`${pend} mensaje(s) cancelado(s)`);
    renderCampanas(); renderLogs();
  });
}

// Detalle de una campaña: el texto que salió y persona por persona en qué
// quedó. Sin esto, «19 de 23 enviados» no dice a QUIÉN le llegó ni por qué
// fallaron los otros cuatro — que es lo único accionable de un envío fallido.
async function abrirCampana(c) {
  $("repTit").textContent = "Envío masivo";
  $("repSub").textContent = "Cargando…";
  $("repBody").innerHTML = `<div class="naplica">Un momento…</div>`;
  $("repOverlay").classList.add("open");
  const cerrar = () => $("repOverlay").classList.remove("open");
  $("repCerrar").onclick = cerrar;
  $("repOverlay").onclick = e => { if (e.target.id === "repOverlay") cerrar(); };

  // El texto se trae de la campaña, no de los mensajes: cada mensaje lleva su
  // versión ya resuelta (nombre y snippets), y mostrar una al azar haría creer
  // que a todos les llegó exactamente esa.
  const [{ data: camp }, { data: msgs, error }] = await Promise.all([
    SB.from("campanas").select("texto, media_url, total, enviar_en").eq("id", c.id).maybeSingle(),
    SB.from("mensajes_programados")
      .select("id, telefono, estado, texto, error, enviado_en, enviar_en")
      .eq("campana_id", c.id).order("estado"),
  ]);
  if (error) { $("repBody").innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }

  const porTel = new Map();
  for (const cl of state.clientes) if (cl.tel) porTel.set(cl.tel, cl.nombre);

  const pintar = (filas) => {
    // Primero lo que pide acción y último lo que ya es historia: los que
    // fallaron hay que recuperarlos a mano, y los que están en cola todavía se
    // pueden parar. Con «les llegó» arriba, los cuatro fallidos quedaban
    // enterrados debajo de diecinueve exitosos.
    const grupos = [
      ["error",     "⚠ Fallaron — hay que escribirles a mano"],
      ["pendiente", "En cola"],
      ["enviado",   "✓ Les llegó"],
      ["cancelado", "Cancelados"],
    ];
    const fila = m => {
      const nombre = porTel.get(m.telefono) || m.telefono;
      const cuando = m.enviado_en || m.enviar_en;
      return `<div class="prow">
        <div class="pl"><span class="pn">${esc(nombre)}</span>
          <span class="sfecha">${esc(fechaHoraCO(cuando))}</span></div>
        ${m.estado === "error" && m.error
          ? `<div class="logerr" title="${esc(m.error)}">${esc(m.error.slice(0, 90))}</div>` : ""}
        ${m.estado === "pendiente"
          ? `<button class="pmark off mini" data-cancelmsg="${m.id}" title="Cancelar solo a esta persona">✕</button>` : ""}
      </div>`;
    };
    const cuerpo = grupos.map(([e, titulo]) => {
      const lista = filas.filter(m => m.estado === e);
      if (!lista.length) return "";
      return `<div class="pstitle">${titulo} (${lista.length})</div>` + lista.map(fila).join("");
    }).join("");

    const pend = filas.filter(m => m.estado === "pendiente").length;
    $("repSub").textContent = c.nombre || "Envío masivo";
    $("repBody").innerHTML = `
      ${camp?.texto ? `<div class="pstitle">Mensaje que salió</div>
        <div class="campmsg">${esc(camp.texto)}</div>
        <div class="msgshelp">A cada persona le llegó con su nombre y con las
          variantes <code>{a|b|c}</code> resueltas, así que el texto exacto
          cambia de una a otra.</div>` : ""}
      ${camp?.media_url ? `<div class="pstitle">Adjunto</div>
        <img class="imgprev" src="${esc(camp.media_url)}" alt="">` : ""}
      ${pend ? `<button class="pmark off campcancel" data-cancelar="1">✕ Cancelar los ${pend} que faltan</button>` : ""}
      ${cuerpo || `<div class="naplica">Este envío no tiene mensajes.</div>`}`;

    const btn = $("repBody").querySelector("[data-cancelar]");
    if (btn) btn.onclick = async () => {
      if (!confirm(`¿Cancelar los ${pend} mensaje(s) que faltan por salir?\n\n`
                 + `Los que ya se enviaron no se pueden recoger.`)) return;
      btn.disabled = true;
      const { error: e2 } = await SB.from("mensajes_programados")
        .update({ estado: "cancelado" }).eq("campana_id", c.id).eq("estado", "pendiente");
      if (e2) { toast("⚠ " + e2.message); btn.disabled = false; return; }
      toast(`${pend} mensaje(s) cancelado(s)`);
      pintar(filas.map(m => m.estado === "pendiente" ? { ...m, estado: "cancelado" } : m));
      renderCampanas(); renderLogs();
    };

    // Cancelar a UNA sola persona, sin tocar al resto de la campaña. Si su
    // mensaje es parte de una serie (seguimiento de leads), la base cancela
    // también el resto de SU secuencia (trigger), por eso se recarga de la base
    // en vez de voltear la fila a mano: así se ven esas otras cancelaciones.
    $("repBody").querySelectorAll("[data-cancelmsg]").forEach(b => b.onclick = async () => {
      const m0 = filas.find(x => x.id === b.dataset.cancelmsg);
      const quien = m0 ? (porTel.get(m0.telefono) || m0.telefono) : "esta persona";
      if (!confirm(`¿Cancelar el envío a ${quien}?\n\n`
                 + `Si forma parte de una serie, se cancela también el resto de su secuencia. `
                 + `Lo que ya se envió no se puede recoger.`)) return;
      b.disabled = true;
      const { error: e3 } = await SB.from("mensajes_programados")
        .update({ estado: "cancelado" }).eq("id", b.dataset.cancelmsg).eq("estado", "pendiente");
      if (e3) { toast("⚠ " + e3.message); b.disabled = false; return; }
      toast(`Envío a ${quien} cancelado`);
      await recargar();
      renderCampanas(); renderLogs();
    });
  };

  async function recargar() {
    const { data: m2 } = await SB.from("mensajes_programados")
      .select("id, telefono, estado, texto, error, enviado_en, enviar_en")
      .eq("campana_id", c.id).order("estado");
    pintar(m2 || []);
  }

  pintar(msgs || []);
}

/* ================= SEGUIMIENTOS ACTIVOS ================= */
// La ventana de asistencia (una hora desde el inicio) la decide la base, no
// esta función: `clic_en` es el primer clic QUE CONTÓ, así que tener `clics`
// con `clic_en` en nulo significa exactamente «abrió, pero ya tardísimo». Aquí
// solo se traduce a palabras, sin repetir el cálculo.
//
// «Aún no entra» solo se dice DESPUÉS de la hora de inicio: antes de empezar no
// es una noticia, es lo normal, y el aviso solo pondría nervioso al agente.
function entradaChip(s) {
  if (s.clic_en) return `<span class="achip ok" title="Abrió su enlace el ${
    esc(fechaHoraCO(s.clic_en))}">👆 Entró</span>`;
  if (s.clics) return `<span class="achip" title="Abrió su enlace más de una hora
    después de que empezó: no cuenta como asistencia">👆 Abrió tarde</span>`;
  if (!s.clic_token || new Date(s.inicio) > new Date()) return "";
  return `<span class="achip miss" title="No ha abierto su enlace">Aún no entra</span>`;
}

/* ---------- buscar dentro de lo ya programado ---------- */
// Lo cargado se guarda para que teclear en el buscador no vuelva a consultar
// la base en cada letra: con 60 seguimientos en curso eso serían decenas de
// consultas por búsqueda, y el filtro es puramente local.
let activosCache = [];
let segActBuscarTxt = "";
// Por debajo de esto la lista entra de un vistazo y un buscador solo estorba.
const MIN_PARA_BUSCAR = 5;

/* ---------- filtro por asistencia ---------- */
// Agrupa la etiqueta de `respuestas_de` en lo que el agente decide al mirar la
// lista: quién va, quién no y a quién todavía hay que escribirle. «En cola»
// (su invitación aún no sale) cuenta como «no escribió»: es verdad, y separarlo
// sería un filtro más para un estado que dura minutos. Sin fila de
// `respuestas_de` no hay grupo: son seguimientos de un agente (los chats son
// privados de cada dueño), y solo aparecen en «Todos».
const GRUPO_RESP = { si: "van", no: "novan", sin_respuesta: "sinesc", en_cola: "sinesc",
  duda: "duda", leyendo: "duda", sin_texto: "duda" };
const FILTROS_ASIS = [["van", "✓ Van"], ["novan", "✕ No van"], ["sinesc", "No escribieron"], ["duda", "? Con duda"]];
let segActAsis = "todos";
const grupoAsis = s => GRUPO_RESP[respuestas.get(s.id)?.respuesta] || null;

function pintarFiltrosAsis(activos) {
  const caja = $("segActFiltros");
  const n = { todos: activos.length };
  for (const s of activos) { const g = grupoAsis(s); if (g) n[g] = (n[g] || 0) + 1; }
  const hay = FILTROS_ASIS.some(([g]) => n[g]);
  // Sin respuestas cargadas (todavía, o son todos de agentes) los filtros no
  // dirían nada; y uno puesto que se quedó sin nadie no debe esconder la lista.
  if (!hay) segActAsis = "todos";
  caja.classList.toggle("hidden", !hay);
  if (!hay) return;
  caja.innerHTML = [["todos", "Todos"], ...FILTROS_ASIS].map(([g, l]) =>
    `<button class="pill ${segActAsis === g ? "on" : ""}" data-asis="${g}">${l} <b>${n[g] || 0}</b></button>`).join("");
  caja.querySelectorAll("[data-asis]").forEach(b => b.onclick = () => {
    segActAsis = segActAsis === b.dataset.asis ? "todos" : b.dataset.asis;
    pintarActivos();
  });
  enfocarUnaVez(caja, {
    id: "filtros-asistencia",
    titulo: "Quién va y quién no",
    texto: `Toca un filtro para ver solo a esas personas.`,
  });
}

/* ---------- qué respondió cada invitado ---------- */
// seguimiento_id → fila de `respuestas_de`. La base solo devuelve los propios:
// los chats son privados de cada agente, y solo el dueño puede corregir.
let respuestas = new Map();
let relojResp = null;
async function cargarRespuestas() {
  if (!activosCache.length) { respuestas = new Map(); return; }
  const { data, error } = await SB.rpc("respuestas_de", { p_ids: activosCache.map(s => s.id) });
  if (error) return;   // sin respuestas la lista sigue igual, solo sin etiquetas
  respuestas = new Map((data || []).map(r => [r.seguimiento_id, r]));
}

const RESP = {
  si: ["ok", "✓ Sí va"], no: ["miss", "✕ No va"], duda: ["duda", "? Con duda"],
  leyendo: ["duda", "IA leyendo…"], sin_texto: ["neutro", "Escribió sin texto"], sin_respuesta: ["neutro", "Sin respuesta"],
};
const fuenteTxt = r => r.fuente === "manual" ? "lo marcaste tú"
  : r.fuente === "ia" ? "lo leyó la IA" : r.fuente === "palabras" ? "lo leyó la lista de palabras" : "";
function respChip(s) {
  const r = respuestas.get(s.id), d = r && RESP[r.respuesta];
  if (!d) return "";
  const suf = r.fuente === "manual" ? " · tú" : r.fuente === "ia" && r.respuesta !== "leyendo" ? " · IA" : "";
  const quien = fuenteTxt(r);
  return `<span class="achip ${d[0]}"${quien ? ` title="${esc(quien[0].toUpperCase() + quien.slice(1))}"` : ""}>${d[1]}${suf}</span>`;
}

async function renderActivos() {
  const { data, error } = await SB.from("seguimientos")
    .select("id, cliente_id, actividad_id, actividad, inicio, estado, clic_token, clic_en, clics, clientes(nombre, telefono)")
    .eq("estado", "activo")
    .order("inicio", { ascending: true });
  if (error) { $("segActivos").innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }

  // Un seguimiento deja de estar "activo" pasada su hora de confirmación
  // (inicio + 10 min). Si el mensaje de confirmación falló, el worker no lo
  // completó; aquí lo cerramos igual para que no quede colgado.
  const ahora = Date.now();
  const finConf = s => new Date(s.inicio).getTime() + 10 * 60000;
  let vencidos = (data || []).filter(s => finConf(s) <= ahora);
  // Con el enlace congelado esa hora ya no dice nada: si se cerrara aquí,
  // «▶ Enviar enlace» (que solo mira seguimientos activos) ya no encontraría
  // nada que liberar. Sigue activo mientras esté congelado y, liberado tarde,
  // mientras su enlace o confirmación sigan por salir. Un congelado que nadie
  // libera caduca a las CONGELADO_VIDA_H del inicio: se cierra y se cancela,
  // para no bloquear para siempre volver a programar a esa persona.
  if (vencidos.length) {
    const { data: vivos } = await SB.from("mensajes_programados")
      .select("seguimiento_id, enviar_en")
      .in("seguimiento_id", vencidos.map(s => s.id))
      .in("tipo", ["enlace", "confirmacion"]).eq("estado", "pendiente")
      .gt("enviar_en", new Date(ahora).toISOString());
    const congelados = new Set(), porSalir = new Set();
    for (const m of vivos || []) (esCongelado(m.enviar_en) ? congelados : porSalir).add(m.seguimiento_id);
    const caduco = s => new Date(s.inicio).getTime() + CONGELADO_VIDA_H * 3600000 <= ahora;
    const caducos = vencidos.filter(s => congelados.has(s.id) && caduco(s)).map(s => s.id);
    if (caducos.length) {
      await SB.from("mensajes_programados")
        .update({ estado: "cancelado", error: "Enlace congelado que nunca se envió" })
        .in("seguimiento_id", caducos).eq("estado", "pendiente").gte("enviar_en", CONGELADO_CORTE);
    }
    vencidos = vencidos.filter(s => caduco(s) || (!congelados.has(s.id) && !porSalir.has(s.id)));
  }
  if (vencidos.length) {
    await SB.from("seguimientos").update({ estado: "completado" }).in("id", vencidos.map(s => s.id));
  }
  const cerrados = new Set(vencidos.map(s => s.id));
  const activos = (data || []).filter(s => !cerrados.has(s.id));
  setTile("segTileActivos", "segTActivos", activos.length, "acc");

  // Los mensajes de cada seguimiento (para silenciar/reactivar hitos puntuales)
  // se cargan a demanda al abrir «✎ Mensajes», no aquí: así la lista no arrastra
  // una consulta por cada tanda en curso.
  activosCache = activos;
  // Cada minuto mientras se ve Seguimiento: chats_sync publica los mensajes
  // cada ~5 min, así que más seguido no trae nada nuevo.
  if (!relojResp) relojResp = setInterval(() => {
    if (state.vista === "seguimiento" && !document.hidden && activosCache.length)
      cargarRespuestas().then(pintarActivos);
  }, 60 * 1000);
  if (!activos.length) {
    $("segActBuscarWrap").classList.add("hidden");
    $("segActConteo").classList.add("hidden");
    $("segActFiltros").classList.add("hidden");
    $("segActivos").innerHTML = `<div class="segempty">
      <div class="eh">Nada en curso ahora mismo</div>
      <p>Cuando programes mensajes para una actividad, aquí ves a quién le están saliendo y puedes cancelar.</p>
    </div>`;
    return;
  }
  pintarActivos();
  cargarRespuestas().then(pintarActivos);
}

// Filtra por nombre O por teléfono. El teléfono se compara SOLO por dígitos:
// en la base está como «+573229859521» y quien busca suele pegar «322 985 9521»
// o «3229859521» desde WhatsApp. Sin normalizar las dos puntas, la búsqueda que
// más falta hace —la del número que acabas de recibir— nunca encontraría nada.
function pintarActivos() {
  const activos = activosCache;
  const hayBuscador = activos.length >= MIN_PARA_BUSCAR;
  $("segActBuscarWrap").classList.toggle("hidden", !hayBuscador);
  if (!hayBuscador && segActBuscarTxt) {     // la lista encogió: no dejar un filtro invisible puesto
    segActBuscarTxt = "";
    $("segActBuscar").value = "";
    $("segActBuscarX").classList.add("hidden");
  }

  const q = normBusqueda(segActBuscarTxt);
  const digitos = segActBuscarTxt.replace(/\D/g, "");
  const coincide = s => {
    if (!q && !digitos) return true;
    const nom = normBusqueda(s.clientes?.nombre || "");
    const tel = (s.clientes?.telefono || "").replace(/\D/g, "");
    return (!!q && nom.includes(q)) || (!!digitos && tel.includes(digitos));
  };
  // Los totales son de toda la lista, no de lo que deja el buscador: son
  // el resumen de la tanda, y cambiarían con cada letra.
  pintarFiltrosAsis(activos);
  const visibles = activos.filter(s => coincide(s) && (segActAsis === "todos" || grupoAsis(s) === segActAsis));

  // El conteo importa: filtrando, «cancelar» actúa sobre lo que se ve, y hay
  // que saber que detrás quedan otros que el filtro esconde.
  const filtrando = !!segActBuscarTxt || segActAsis !== "todos";
  const cont = $("segActConteo");
  cont.classList.toggle("hidden", !filtrando);
  if (filtrando) cont.textContent = `${visibles.length} de ${activos.length} en curso`;

  if (!visibles.length) {
    $("segActivos").innerHTML = segActBuscarTxt
      ? `<div class="naplica">Nadie en curso coincide con «${esc(segActBuscarTxt)}»${segActAsis !== "todos" ? " en este filtro" : ""}.</div>`
      : `<div class="naplica">Nadie en este filtro.</div>`;
    return;
  }

  $("segActivos").innerHTML = visibles.map(s => `
    <article class="actcard">
      <div class="am">
        <h4>${esc(s.clientes?.nombre || "(cliente)")}</h4>
        <div class="ameta">
          <span class="atime">${esc(s.actividad)} · <b>${fechaHoraCO(s.inicio)}</b></span>
          ${respChip(s)}${entradaChip(s)}
        </div>
      </div>
      <div class="ab">
        <button class="pmark off" data-msgs="${s.id}">✎ Mensajes</button>
        <button class="pmark off" data-cancel="${s.id}">✕ Cancelar</button>
      </div>
    </article>`).join("");

  $("segActivos").querySelectorAll("[data-cancel]").forEach(b => b.onclick = () => {
    const s = activosCache.find(x => x.id === b.dataset.cancel);
    if (s) abrirCancelar(s);
  });

  // Editar los mensajes YA programados de ese seguimiento: silenciar o volver a
  // activar cada hito por separado (p. ej. quitar los recordatorios y dejar el
  // enlace). Carga los mensajes a demanda.
  $("segActivos").querySelectorAll("[data-msgs]").forEach(b => b.onclick = () => {
    const s = activosCache.find(x => x.id === b.dataset.msgs);
    if (s) abrirEditarMensajes(s);
  });
}

// Editor de los mensajes de un seguimiento en curso. Generaliza lo que antes
// era solo «silenciar la confirmación»: cada hito pendiente se puede apagar
// (estado → cancelado) y cada uno cancelado se puede volver a activar, sin
// cancelar el seguimiento entero. Lo ya enviado no se puede recoger; un
// cancelado cuya hora ya pasó no se puede reactivar (el worker no lo mandaría).
const LBL_HITO = { invitacion: "Invitación", ...HITO_CORTO, pregunta_link: "Pregunta del link" };
const ORDEN_HITO = ["invitacion", "rec_60", "pregunta_link", "rec_15", "enlace", "confirmacion"];
async function abrirEditarMensajes(s) {
  const nombre = s.clientes?.nombre || "esta persona";
  $("repTit").textContent = "Mensajes del seguimiento";
  $("repSub").textContent = "";
  $("repBody").innerHTML = `<div class="naplica">Cargando…</div>`;
  $("repOverlay").classList.add("open");
  const cerrar = () => $("repOverlay").classList.remove("open");
  $("repCerrar").onclick = cerrar;
  $("repOverlay").onclick = e => { if (e.target.id === "repOverlay") cerrar(); };

  const { data: msgs, error } = await SB.from("mensajes_programados")
    .select("tipo, estado, enviar_en, error").eq("seguimiento_id", s.id);
  if (error) { $("repBody").innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }
  const porTipo = new Map();
  for (const m of msgs || []) porTipo.set(m.tipo, m);   // un mensaje por tipo

  const pintar = () => {
    const ahora = Date.now();
    const filas = ORDEN_HITO.filter(t => porTipo.has(t)).map(t => {
      const m = porTipo.get(t);
      const paso = new Date(m.enviar_en).getTime() <= ahora;
      let acc;
      if (m.estado === "enviado")        acc = `<span class="sfecha" style="color:var(--ok)">✓ enviado</span>`;
      else if (m.estado === "error")     acc = `<span class="sfecha" style="color:var(--bad)">falló</span>`;
      // Lo retenido lo maneja la base según la respuesta: tocarlo a mano
      // rompería esa decisión (p. ej. mandar el link a quien dijo que no).
      else if (m.estado === "retenido")  acc = `<span class="sfecha">${t === "pregunta_link"
        ? "solo si no responde" : "si confirma"}</span>`;
      else if (m.estado === "pendiente") acc = `<button class="pmark off" data-ht="${t}" data-acc="silenciar" title="${esc(CONSECUENCIA_HITO[t] || "")}">🔕 No enviar</button>`;
      // Lo cancelado por la pregunta del link dice por qué y no se reactiva: el
      // recordatorio volvería a salir junto a la pregunta, o el link a quien
      // dijo que no.
      else if (m.estado === "cancelado" && (m.error || "").startsWith("omitido:"))
        acc = `<span class="sfecha">${esc(m.error.slice(8).trim())}</span>`;
      else if (m.estado === "cancelado" && !paso) acc = `<button class="pmark" data-ht="${t}" data-acc="activar">🔔 Volver a enviar</button>`;
      else /* cancelado y ya pasó */     acc = `<span class="sfecha">silenciado · ya pasó su hora</span>`;
      const cuando = esCongelado(m.enviar_en) ? "❄ congelado (se libera desde la actividad)"
        : (m.estado === "retenido" && t !== "pregunta_link") ? "esperando que confirme"
        : esc(fechaHoraCO(m.enviar_en));
      return `<div class="prow">
        <div class="pl"><span class="pn">${esc(LBL_HITO[t] || t)}</span>
          <span class="sfecha">${cuando}${m.estado === "cancelado" ? " · silenciado" : ""}</span></div>
        ${acc}</div>`;
    }).join("");
    $("repBody").innerHTML = `
      ${bloqueRespuesta(s)}
      <div style="font-size:.9rem;margin-bottom:10px">Seguimiento de <b>${esc(nombre)}</b> para
        <b>${esc(s.actividad)}</b>. Apaga los que no quieras que salgan; lo ya enviado no se puede recoger.</div>
      ${filas || `<div class="naplica">Este seguimiento no tiene mensajes.</div>`}`;
    $("repBody").querySelectorAll("[data-resp]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      const { error: e3 } = await SB.rpc("fijar_respuesta", { p_sid: s.id, p_valor: b.dataset.resp });
      if (e3) { toast("⚠ " + e3.message); b.disabled = false; return; }
      toast(b.dataset.resp === "si" ? "Marcado «Sí va»: le sale el link" : "Marcado «No va»: no le sale nada más");
      await cargarRespuestas();
      pintarActivos();
      abrirEditarMensajes(s);
    });
    $("repBody").querySelectorAll("[data-ht]").forEach(b => b.onclick = async () => {
      const t = b.dataset.ht, acc = b.dataset.acc;
      const nuevo = acc === "silenciar" ? "cancelado" : "pendiente";
      const prev  = acc === "silenciar" ? "pendiente" : "cancelado";
      b.disabled = true;
      const { error: e2 } = await SB.from("mensajes_programados")
        .update({ estado: nuevo }).eq("seguimiento_id", s.id).eq("tipo", t).eq("estado", prev);
      if (e2) { toast("⚠ " + e2.message); b.disabled = false; return; }
      porTipo.get(t).estado = nuevo;
      const nom = t === "invitacion" ? "la invitación" : (NOMBRE_HITO[t] || t);
      toast(acc === "silenciar" ? `No se enviará ${nom}` : `${nom[0].toUpperCase()}${nom.slice(1)} vuelve a salir`);
      pintar();
      renderActivos();
    });
  };
  pintar();
}

// Lo que respondió y quién lo decidió, con los botones para corregirlo. Lo que
// marque el agente gana y la base ya no lo vuelve a decidir.
function bloqueRespuesta(s) {
  const r = respuestas.get(s.id);
  if (!r || !RESP[r.respuesta]) return "";
  const textos = (r.mensajes || []).filter(m => m.t).slice(-4).map(m => `<div class="rquote">«${esc(m.t)}»
    <small>${esc(new Date(m.en).toLocaleTimeString("es-CO", { timeZone: "America/Bogota", hour: "numeric", minute: "2-digit" }))}</small></div>`).join("");
  const quien = fuenteTxt(r);
  const nota = !r.pregunta && r.fuente !== "manual"
    ? `<div class="sfecha">Esta tanda no lleva la pregunta del link: el sistema no cambia sus mensajes por lo que responda.</div>` : "";
  const si = r.respuesta !== "si" ? `<button class="pmark" data-resp="si" title="Le sale el link a la hora de inicio y la confirmación 10 min después">✓ Sí va</button>` : "";
  const no = r.respuesta !== "no" ? `<button class="pmark off" data-resp="no" title="Se cancelan los recordatorios, la pregunta, el link y la confirmación">✕ No va</button>` : "";
  return `<div class="rbloque">
    <div class="rcab">${respChip(s)}${quien ? `<span class="sfecha">${esc(quien)}</span>` : ""}</div>
    ${textos}${nota}
    <div class="racc">${si}${no}</div>
  </div>`;
}

// seguimiento_id → primer `enviado_en`: desde cuándo cuenta «respondió». En
// tandas de 100: los ids viajan en la URL y una actividad grande la pasaría del
// límite.
async function primerosEnvios(segIds) {
  const primer = new Map();
  const tandas = [];
  for (let i = 0; i < segIds.length; i += 100) tandas.push(segIds.slice(i, i + 100));
  const envs = await Promise.all(tandas.map(ids => SB.from("mensajes_programados")
    .select("seguimiento_id, enviado_en")
    .in("seguimiento_id", ids).eq("estado", "enviado").not("enviado_en", "is", null)));
  for (const m of envs.flatMap(r => r.data || [])) {
    const p = primer.get(m.seguimiento_id);
    if (!p || m.enviado_en < p) primer.set(m.seguimiento_id, m.enviado_en);
  }
  return primer;
}

// Diálogo de cancelación: además de cancelar los mensajes pendientes, deja
// elegir si la persona queda "invitada" (conserva conf) o vuelve a "por
// invitar" (se borra conf de ese servicio).
//
// A QUIEN YA ASISTIÓ NO SE LE PREGUNTA. Reinvitar a alguien que ya asistió es
// normal (una clase que se repite, un lanzamiento al que vuelve), y al cancelar
// ese seguimiento nuevo las dos opciones mienten: «dejarla como invitada» la
// nombra por un estado que ya superó, y «volver a por invitar» insinúa que se
// le puede deshacer la asistencia. Es la misma invariante de `programar()`
// —nada automático mueve `acc` hacia atrás—, aplicada al diálogo.
async function abrirCancelar(s) {
  const nombre = s.clientes?.nombre || "esta persona";
  const c = state.clientes.find(x => x.id === s.cliente_id);

  // `servicio_id` decide dos cosas —si «volver a por invitar» aplica (en una
  // puntual no hay `conf` que quitar) y dónde está anotada la asistencia—, así
  // que se resuelve UNA vez: de la lista si está cargada, y si no, de la base.
  // Antes solo se miraba la lista, y un seguimiento de una actividad ya cerrada
  // caía siempre en el caso "no sé".
  let act = actividades.find(x => x.id === s.actividad_id) || null;
  if (!act && s.actividad_id) {
    const { data } = await SB.from("actividades")
      .select("servicio_id").eq("id", s.actividad_id).maybeSingle();
    act = data || null;
  }
  const sid = act?.servicio_id || null;
  const sinServicio = !!act && esLibre(act);
  const yaAsistio = asistioA(c, s.actividad_id, sid);

  $("repTit").textContent = "Cancelar seguimiento";
  $("repSub").textContent = "";
  $("repBody").innerHTML = `
    <div class="prow" style="flex-direction:column;align-items:stretch;gap:12px">
      <div style="font-size:.95rem">Vas a cancelar el seguimiento de <b>${esc(nombre)}</b>
        para <b>${esc(s.actividad)}</b>. No se enviarán los mensajes pendientes.
        <span class="sfecha">${yaAsistio
          ? "Su asistencia no se toca: ya quedó registrada."
          : "¿En qué estado dejas a la persona?"}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${yaAsistio
          ? `<button class="pmark off" data-cx="solo">Sí, cancelar el seguimiento</button>`
          : `<button class="pmark" data-cx="invitado">Dejarla como «invitada»</button>
             ${sinServicio ? "" : `<button class="pmark off" data-cx="porinvitar">Volver a «por invitar»</button>`}`}
        <button class="tbtn" data-cx="nada">No cancelar</button>
      </div>
    </div>`;
  const cerrar = () => { $("repOverlay").classList.remove("open"); };
  $("repCerrar").onclick = cerrar;
  $("repOverlay").onclick = e => { if (e.target.id === "repOverlay") cerrar(); };
  $("repBody").querySelectorAll("[data-cx]").forEach(btn => btn.onclick = async () => {
    const modo = btn.dataset.cx;
    if (modo === "nada") { cerrar(); return; }
    btn.disabled = true;
    try {
      // 1) cancelar mensajes pendientes y el seguimiento
      const r1 = await SB.from("mensajes_programados")
        .update({ estado: "cancelado" }).eq("seguimiento_id", s.id).eq("estado", "pendiente");
      const r2 = await SB.from("seguimientos")
        .update({ estado: "cancelado" }).eq("id", s.id);
      if (r1.error || r2.error) throw (r1.error || r2.error);

      // 2) si se elige "por invitar", quitar conf de ese servicio a la persona.
      // `sid` y `c` ya vienen resueltos de arriba: antes se volvía a consultar
      // la actividad aquí, con las mismas dos líneas.
      if (modo === "porinvitar" && sid && c && (c.conf || {})[sid]) {
        delete c.conf[sid];
        await SB.from("clientes").update({ conf: c.conf }).eq("id", c.id);
      }
      cerrar();
      toast(modo === "porinvitar" ? "Seguimiento cancelado · persona vuelve a «por invitar» ✓"
          : modo === "solo"       ? "Seguimiento cancelado ✓"
          : "Seguimiento cancelado · persona queda «invitada» ✓");
      renderActivos();
    } catch (err) {
      toast("⚠ " + err.message);
      btn.disabled = false;
    }
  });
  $("repOverlay").classList.add("open");
}

/* ================= REGISTRO DE ENVÍOS (logs) ================= */
const LOG_TIPO = {
  // Las etiquetas deben coincidir con los tiempos reales de `tiempos()`:
  // rec_15 sale 15 min ANTES; confirmacion, 10 min DESPUÉS del inicio.
  invitacion: "Invitación", invitacion_parte: "Invitación (cont.)", masivo: "Masivo", masivo_parte: "Seguimiento (cont.)", rec_60: "Recordatorio 1 h", rec_15: "Recordatorio 15 min",
  enlace: "Enlace", confirmacion: "Confirmación", pregunta_link: "Pregunta del link",
};
const LOG_BADGE = {
  enviado:   ["ok",   "✓ Enviado"],
  error:     ["err",  "⚠ Error"],
  pendiente: ["pend", "⏳ Pendiente"],
  cancelado: ["can",  "✕ Cancelado"],
  retenido:  ["pend", "⏸ Según responda"],
};

async function renderLogs() {
  const { data, error } = await SB.from("mensajes_programados")
    .select("tipo, telefono, estado, enviar_en, enviado_en, error, seguimientos(clientes(nombre))")
    .order("enviar_en", { ascending: false })
    .limit(60);
  if (error) { $("segLogs").innerHTML = `<div class="naplica">⚠ ${esc(error.message)}</div>`; return; }
  const todas = data || [];

  // Chips de filtro con conteos. Las cifras de la tira de estado salen de esta
  // misma ventana de 60 mensajes, así chip y tira siempre concuerdan.
  const n = e => todas.filter(m => m.estado === e).length;
  $("segLogsCnt").textContent = todas.length;
  setTile("segTileEnv", "segTEnv", n("enviado"), "good");
  setTile("segTileErr", "segTErr", n("error"), "alert");
  const chips = [
    ["todos", `Todos (${todas.length})`],
    ["enviado", `✓ ${n("enviado")}`],
    ["error", `⚠ ${n("error")}`],
    ["pendiente", `⏳ ${n("pendiente")}`],
    ["cancelado", `✕ ${n("cancelado")}`],
  ];
  $("segLogsFiltros").innerHTML = chips.map(([v, l]) =>
    `<button class="pill ${logFiltro === v ? "on" : ""}" data-flog="${v}">${l}</button>`).join("");
  $("segLogsFiltros").querySelectorAll("[data-flog]").forEach(b => b.onclick = () => {
    logFiltro = b.dataset.flog; renderLogs();
  });

  const filas = logFiltro === "todos" ? todas : todas.filter(m => m.estado === logFiltro);
  if (!filas.length) { $("segLogs").innerHTML = `<div class="naplica">Sin mensajes en este filtro.</div>`; return; }

  // Mapa teléfono → nombre, para resolver el nombre en mensajes masivos
  // (que no tienen seguimiento_id → clientes asociados).
  const porTel = new Map();
  for (const c of state.clientes) if (c.tel) porTel.set(c.tel, c.nombre);

  $("segLogs").innerHTML = filas.map(m => {
    const nombre = m.seguimientos?.clientes?.nombre || porTel.get(m.telefono) || m.telefono;
    const cuando = m.enviado_en || m.enviar_en;
    const [cls, txt] = LOG_BADGE[m.estado] || ["pend", m.estado];
    // El motivo se muestra también para los CANCELADOS: el tope diario deja los
    // mensajes en «cancelado», no en «error», y sin el motivo el agente no sabía
    // por qué no salieron.
    const err = ((m.estado === "error" || m.estado === "cancelado") && m.error)
      ? `<div class="logerr" title="${esc(m.error)}">${esc(m.error.slice(0, 110))}</div>` : "";
    return `<div class="logrow">
      <div class="logtop">
        <span class="logbadge ${cls}">${txt}</span>
        <span class="logname">${esc(nombre)}</span>
        <span class="logtipo">${LOG_TIPO[m.tipo] || m.tipo}</span>
        <span class="logtime">${fechaHoraCO(cuando)}</span>
      </div>${err}
    </div>`;
  }).join("");
}

/* ================= WIRING ================= */
// Seguimiento disponible para todos los agentes, con la condición de tener el
// WhatsApp vinculado (si no, los mensajes no podrían salir desde su número).
// Seguimiento está abierto a todos. Tener el WhatsApp vinculado solo hace falta
// para poner mensajes en cola; el resto del módulo funciona igual.
$("btnSeg").onclick = async () => {
  state.vista = "seguimiento";
  render();
  $("segMsgsPanel").classList.add("hidden");
  // El registro es consulta, no acción: en celular arranca plegado para no
  // llenar la pantalla; en escritorio va desplegado en su propio riel.
  $("segLogSec").open = window.matchMedia("(min-width:900px)").matches;
  renderNovedad();
  salirEdicion(); ocultarProg(); cargarPlantillas();
  // `renderPasadas` va DESPUÉS a propósito: es `cargarActividades` quien marca
  // `cerrada` a las de ayer. Lanzadas a la vez, la actividad de anoche todavía
  // figuraría como activa y no aparecería en ninguna de las dos listas — el
  // primer día que se abre el panel, justo cuando más se necesita.
  cargarActividades().then(renderPasadas);
  cargarSegmentos(); renderActivos(); renderCampanas(); renderLogs();
  // Si el canal está caído o los mensajes vienen fallando, avisarlo arriba
  // en vez de dejar que el agente lo descubra días después.
  avisarSiCanalCaido();
  pintarAvisoEnvios(); cargarAvisoEnvios(pintarAvisoEnvios);
  revisarCanal();
};

// Lo que no salió hoy o no va a salir (envios.js), arriba de todo.
function pintarAvisoEnvios() {
  const html = avisoEnviosHTML();
  $("segEnvios").innerHTML = html;
  $("segEnvios").classList.toggle("hidden", !html);
}

// Búsqueda por nombre (Req 2): filtra en vivo la lista de selección.
$("segBuscar").oninput = e => {
  segBuscarTxt = e.target.value;
  $("segBuscarX").classList.toggle("hidden", !e.target.value);
  if (actSel) renderFaltan();
};
$("segBuscarX").onclick = () => {
  $("segBuscar").value = ""; segBuscarTxt = "";
  $("segBuscarX").classList.add("hidden");
  if (actSel) renderFaltan();
  $("segBuscar").focus();
};

// Buscar dentro de lo YA programado. Filtra en memoria (`pintarActivos`) y no
// vuelve a consultar: cancelar a alguien sí recarga, y ahí el texto del
// buscador se conserva a propósito, porque normalmente se saca a más de uno
// de la misma tanda.
$("segActBuscar").oninput = e => {
  segActBuscarTxt = e.target.value;
  $("segActBuscarX").classList.toggle("hidden", !e.target.value);
  pintarActivos();
};
$("segActBuscarX").onclick = () => {
  $("segActBuscar").value = ""; segActBuscarTxt = "";
  $("segActBuscarX").classList.add("hidden");
  pintarActivos();
  $("segActBuscar").focus();
};

// Toggle "enviar la invitación más tarde": despliega el campo de hora.
$("segTardeToggle").onclick = () => {
  const activo = $("segTardeRow").classList.toggle("hidden") === false;
  $("segTardeToggle").classList.toggle("on", activo);
  if (activo) {
    // valor por defecto: dentro de 1 hora, redondeado
    const d = new Date(Date.now() + 60 * 60000);
    const p = n => String(n).padStart(2, "0");
    $("segTardeCuando").value = `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    segInvitarTarde = new Date($("segTardeCuando").value);
  } else {
    segInvitarTarde = null;   // vuelve a "ahora"
  }
  // Mover la invitación mueve la frontera: lo que antes cabía puede dejar de
  // caber, y al revés. Las horas del selector tienen que reflejarlo al instante.
  renderHitos();
};
$("segTardeCuando").onchange = e => {
  segInvitarTarde = e.target.value ? new Date(e.target.value) : null;
  renderHitos();
};

// Toggle "incluir a quienes ya asistieron" (Req 2).
$("segIncAsis").onchange = e => { segIncAsis = e.target.checked; if (actSel) renderFaltan(); };
$("segIncInact").onchange = e => alternarIncInact(e.target.checked);
$("segIncLeads").onchange = e => alternarIncLeads(e.target.checked);
$("segOrd").onchange = e => { segOrden = e.target.value; segOrdenDesc = ORDEN_DESC_DEF[segOrden]; renderFaltan(); };
$("segOrdDir").onclick = () => { segOrdenDesc = !segOrdenDesc; renderFaltan(); };

// Toggle "sin invitación": si no se manda invitación, diferirla no significa
// nada, así que se esconde ese botón y se descarta la hora elegida.


$("segRastrear").onchange = e => { segRastrear = e.target.checked; refrescarBotonProgramar(); };

// Guardar la selección actual como segmento permanente (Req 3).
$("segGuardarSeg").onclick = guardarSegmentoManual;

$("segVolver").onclick = () => { state.vista = "cliente"; render(); };
$("segCancelEdit").onclick = salirEdicion;
$("segCrearAct").onclick = guardarActividad;
$("segTipoAct").querySelectorAll("[data-tipo]").forEach(b =>
  b.onclick = () => setTipoActividad(b.dataset.tipo));

/* ---------- imagen de la actividad ---------- */
// Se sube al bucket `mensajes` con nombre único: es de esta actividad, no del
// catálogo, así que no debe pisar la imagen de ningún servicio.
// Misma constante que el masivo: los dos formularios aceptan exactamente lo
// mismo, y lo aceptan porque lo lee del mismo sitio, no porque coincidan.
$("segImgFile").accept = ACCEPT_ADJUNTO;
$("segImgPick").onclick = () => $("segImgFile").click();
$("segImgFile").onchange = async () => {
  const file = $("segImgFile").files[0];
  if (!file) return;
  const limpiar = () => { $("segImgFile").value = ""; };
  // Antes este campo no validaba nada: subía y mostraba crudo el error del
  // Storage. Ahora usa el mismo validador que el masivo, así los dos
  // formularios aceptan exactamente lo mismo.
  const v = validarAdjunto(file);
  if (!v.ok) { $("segImgEstado").textContent = "⚠ " + v.error; limpiar(); return; }
  $("segImgEstado").textContent = v.esVideo ? "Subiendo video…" : "Subiendo…";
  try {
    setImgActividad(await subirImagenMensaje(file), v.esVideo ? "video" : "imagen");
    $("segImgEstado").textContent = v.esVideo ? "✓ Video listo" : "✓ Imagen lista";
  } catch (err) {
    $("segImgEstado").textContent = "⚠ " + mensajeErrorAdjunto(err);
  } finally { limpiar(); }
};
$("segImgDel").onclick = () => { setImgActividad(null); $("segImgEstado").textContent = ""; };

/* ---------- invitación propia de la actividad ---------- */
// Al abrirlo vacío se siembra con la plantilla del agente: es más fácil retocar
// un texto que ya existe que escribir uno desde cero mirando una caja en blanco.
$("segMsgInvBtn").onclick = () => {
  const box = $("segMsgInvBox");
  const abrir = box.classList.contains("hidden");
  box.classList.toggle("hidden", !abrir);
  if (abrir && !$("segMsgInv").value.trim()) {
    $("segMsgInv").value = plantillasUsuario.invitacion || PLANTILLAS_DEF.invitacion;
    renderPrevInvitacion();
  }
  if (abrir) $("segMsgInv").focus();
};
$("segMsgInv").oninput = renderPrevInvitacion;

// --- invitación propia del agente (panel de programación) ---
$("segMiInvBtn").onclick = () => {
  const box = $("segMiInvBox");
  const abrir = box.classList.contains("hidden");
  box.classList.toggle("hidden", !abrir);
  // Al abrirlo vacío se siembra con lo que HOY saldría: la invitación de la
  // actividad si el director escribió una, o la plantilla propia. Retocar un
  // texto existente es mucho más fácil que escribir mirando una caja en blanco.
  if (abrir && !$("segMiInv").value.trim()) {
    $("segMiInv").value = (actSel?.msg_invitacion || "").trim()
      || plantillasUsuario.invitacion || PLANTILLAS_DEF.invitacion;
    miInvitacion = $("segMiInv").value;
    renderPrevMiInvitacion();
  }
  if (abrir) $("segMiInv").focus();
};
$("segMiInv").oninput = () => {
  miInvitacion = $("segMiInv").value;
  renderPrevMiInvitacion();
};
$("segMiInvQuitar").onclick = () => {
  miInvitacion = "";
  miMedia = null;
  serieMia.set(actSel?.serie_invitacion);
  pintarMiInvitacion();
  pintarMiImagen();
  burbujasMia.reset();
  renderHitos();
};
// El estado del botón («Editando…») también depende de la serie: se repinta al
// tocar cualquier cosa del editor, que vive dentro de la caja.
// El setTimeout deja que el editor aplique el clic (quitar, modo…) antes de mirar.
// La nota «Invitación en serie» de los hitos también la refleja.
const alCambiarMiSerie = () => { pintarBtnMiInv(); renderHitos(); };
$("segMiSerieRow").addEventListener("click", () => setTimeout(alCambiarMiSerie));
$("segMiSerieRow").addEventListener("change", alCambiarMiSerie);
$("segMiSerieRow").addEventListener("input", pintarBtnMiInv);

// --- imagen propia del agente para una actividad ajena ---
// Mismo validador, tipos y bucket que la imagen de la actividad: es el mismo
// adjunto, solo que de quien programa.
$("segMiImgFile").accept = ACCEPT_ADJUNTO;
$("segMiImgPick").onclick = () => $("segMiImgFile").click();
$("segMiImgFile").onchange = async () => {
  const file = $("segMiImgFile").files[0];
  if (!file) return;
  const est = $("segMiImgEstado");
  const v = validarAdjunto(file);
  if (!v.ok) { est.textContent = "⚠ " + v.error; $("segMiImgFile").value = ""; return; }
  est.textContent = v.esVideo ? "Subiendo video…" : "Subiendo…";
  try {
    miMedia = await subirImagenMensaje(file);
    est.textContent = "";
    pintarMiImagen();
  } catch (err) {
    est.textContent = "⚠ " + mensajeErrorAdjunto(err);
  } finally { $("segMiImgFile").value = ""; }
};
// --- imagen del mensaje del link (de la actividad) ---
// Solo imagen: el video en el mensaje del link no se pidió ni se probó.
$("segEnlImgFile").onchange = async () => {
  const file = $("segEnlImgFile").files[0];
  $("segEnlImgFile").value = "";
  if (!file) return;
  const v = validarAdjunto(file);
  if (!v.ok || v.esVideo) return toast("⚠ " + (v.esVideo ? "Al link solo se le puede adjuntar una imagen" : v.error));
  segImgEnlaceSubiendo = true; renderHitos();
  try {
    const url = await subirImagenMensaje(file);
    segImgEnlaceSubiendo = false;
    await guardarImgEnlace(url);
  } catch (err) {
    toast("⚠ " + mensajeErrorAdjunto(err));
  } finally { segImgEnlaceSubiendo = false; renderHitos(); }
};
$("segMiImgDel").onclick = () => { miMedia = null; $("segMiImgEstado").textContent = ""; pintarMiImagen(); };
// Ver la imagen en grande sin salir: la miniatura alcanza para reconocerla,
// no para leer lo que dice el flyer.
$("segMiImgPrev").onclick = () => $("segMiImgPrev").classList.toggle("grande");
$("segHora").addEventListener("change", renderPrevInvitacion);
// Las burbujas muestran el texto con la hora, el nombre y la imagen del
// catálogo: cambian con estos campos.
for (const [id, ev] of [["segHora", "change"], ["segFecha", "change"], ["segLibre", "input"], ["segSrv", "change"], ["segNomPub", "input"], ["segLink", "input"]])
  $(id).addEventListener(ev, () => { burbujasForm.pintar(); edVersForm.pintar(); });
$("segLibre").addEventListener("input", renderPrevInvitacion);
$("segSrv").addEventListener("change", renderPrevInvitacion);
$("segLibre").addEventListener("input", pintarNombrePublico);
$("segSrv").addEventListener("change", pintarNombrePublico);
$("segNomPubBtn").onclick = () => {
  const box = $("segNomPubBox");
  const abrir = box.classList.contains("hidden");
  box.classList.toggle("hidden", !abrir);
  if (abrir) $("segNomPub").focus();
};
$("segNomPub").addEventListener("input", () => { pintarNombrePublico(); renderPrevInvitacion(); });
$("segSrv").addEventListener("change", pintarAyudaImg);
$("segMsgInvQuitar").onclick = () => setMsgInvitacion(null);
// ＋ Nueva actividad: abre el formulario plegado (o lo cierra si ya estaba).
$("segNuevaAct").onclick = () => {
  if (!$("segFormPanel").classList.contains("hidden")) { salirEdicion(); return; }
  salirEdicion();      // limpia cualquier edición previa
  abrirForm();
  $("segFormPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
};
$("segFormCerrar").onclick = salirEdicion;
$("segProgramar").onclick = programar;
$("segBtnMsgs").onclick = () => $("segMsgsPanel").classList.toggle("hidden");
$("segMsgsGuardar").onclick = guardarPlantillas;
$("segMsgsReset").onclick = resetPlantillas;
// La vista previa se recalcula al escribir y al pedir "otro ejemplo" (vuelve a
// sortear los snippets, para comprobar que todas las variantes suenan bien).
$("segMsgsDado").onclick = renderPrevPlantillas;
$("segMsgsAyudaBtn").onclick = () => {
  const abierta = $("segMsgsAyuda").classList.toggle("hidden") === false;
  $("segMsgsAyudaBtn").setAttribute("aria-expanded", String(abierta));
};
$("segMsgsChat").onclick = e => {
  if (e.target.closest("[data-tpl-listo]")) { editandoTpl = null; renderPrevPlantillas(); return; }
  if (e.target.closest(".cbub.edit")) return;
  const b = e.target.closest("[data-tpl]");
  if (b) abrirTpl(b.dataset.tpl);
};
