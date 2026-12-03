// Estado compartido + utilidades + lógica de negocio.
// Todos los módulos leen y mutan este mismo objeto `state`.
import { NIVEL, REQ_DESDE } from "./config.js";

/* ---------- el día de hoy, SIEMPRE en hora Colombia ----------
   Antes esto era `new Date().toISOString()`, que da la fecha en UTC. Colombia
   es UTC-5, así que entre las 7 p. m. y la medianoche el sistema ya estaba en
   el día siguiente: el 31 de agosto a las 8 p. m. el panel decía septiembre y
   el mes se cerraba cinco horas antes de tiempo.

   Se fija la zona en vez de usar la del equipo a propósito: el cierre de mes
   es el mismo para todo el equipo, y no puede depender de cómo tenga
   configurado el reloj quien abra el panel (o de que viaje). Colombia no tiene
   horario de verano, pero se declara la zona y no un -5 fijo para que sea el
   navegador —no nosotros— quien mantenga esa regla. */
const FECHA_CO = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit",
});
// formatToParts y no format(): así el resultado no depende de con qué
// separador ni en qué orden decida escribir la fecha la configuración regional.
export function fechaCO(d = new Date()) {
  const p = {};
  for (const { type, value } of FECHA_CO.formatToParts(d)) p[type] = value;
  return `${p.year}-${p.month}-${p.day}`;
}

export const state = {
  clientes: [],
  catalogo: [],
  perfiles: {},
  // Miembros aprobados del equipo de un director (él incluido), para el
  // selector de «a nombre de quién» al crear un cliente. Vacío para los demás.
  equipo: [],
  me: null,
  modulo: "comunidad",   // "comunidad" | "leads"
  leadsVista: "hoy",     // "hoy" | "lista" | "plant" — Leads abre en el panel «Hoy»
  filtro: "todos",
  // Filtro por membresía (Beca/VIP/Platino/Oro) que se COMBINA con `filtro`
  // (todos/incompletos/completos). Lo ponen las tarjetas de conteo, que son
  // botones en los dos anchos. null = sin filtro.
  filtroMem: null,
  // Filtro por broker del FTD. Es un TERCER eje, independiente de los dos
  // anteriores: se combina con ellos en vez de reemplazarlos. null = sin filtro.
  filtroBrk: null,
  filtroLleg: null,  // { modo, desde, hasta } — rango de fecha de llegada (solo leads)
  filtroDep: null,   // { modo, desde, hasta } — rango de fecha de depósito
  // Paginación de Comunidad. El tamaño se recuerda en este navegador; la página
  // vuelve a 1 cada vez que cambia lo que se está mirando (filtros, orden, búsqueda).
  pagina: 1,
  porPagina: (() => { try { const n = +localStorage.getItem("nx.porPagina"); return [20, 50, 100].includes(n) ? n : 20; } catch { return 20; } })(),
  paginaFirma: "",
  filtrosMas: false, // ¿desplegados los filtros secundarios (broker, depósito, servicio)?
  filtroSrv: null,   // { id, modo: "si" | "no" } — asistencia a un servicio del catálogo
  filtroTemp: null,  // caliente | tibio | frio — filtro de la lista «Todos los leads»
  // Comunidad (12/11/2026): etapa de venta más alta (b | a | p | u | none) y
  // resultado después del 1 a 1 (agp | aga | abo | sin | venc). Ver embudo.js.
  filtroEtapa: null,
  filtroRes: null,
  orden: "cerca",
  // Comunidad: «flechas» (etapas encadenadas) o «tabla» (filas tipo Excel, ver
  // comtabla.js). La vista y el orden de la tabla se recuerdan en este navegador.
  vistaCom: (() => { try { return localStorage.getItem("nx.vistaCom") === "tabla" ? "tabla" : "flechas"; } catch { return "flechas"; } })(),
  // Por defecto, más días en Nexus arriba (pedido de Sanviv, 23/11/2026).
  ordTabla: (() => { try { const o = JSON.parse(localStorage.getItem("nx.ordTabla")); if (o && o.k && (o.dir === 1 || o.dir === -1)) return o; } catch {} return { k: "dias", dir: -1 }; })(),
  vista: "cliente",
  abiertos: new Set(),
  cliEdit: null,
  srvEdit: null,
  signupMode: false,

  /* ---- módulo de ventas ---- */
  ventas: [],
  productos: [],
  parametros: {},        // config global (hoy vacío; el upgrade ya no usa parámetro)
  metasFtd: [],          // [{ ftd, pago }] ordenadas — las metas, sin los mínimos
  minimosFtd: [],        // [{ ftd, pago }] escalones mínimos elegibles (25, 35)
  ftdBase: {},           // { "<owner>|<YYYY-MM>": { base, declarado, cerrado } }
  metasAgente: {},       // { "<owner>|<YYYY-MM>": { meta_ftd, meta_ventas } }
  notas: {},             // { <cliente_id>: [nota, …] } más recientes primero
  contactos: {},         // { <cliente_id>: [contacto, …] } de leads, más recientes primero
  // Teléfono (solo dígitos) → { en: último mensaje ENTRANTE, dia: primero de
  // hoy }. null = aún no se pidió. Lo carga y refresca entrantes.js.
  entrantes: null,
  // false mientras la migración de ventas no esté aplicada; la vista lo avisa
  // en vez de dejar la pantalla en blanco.
  ventasOk: false,
  ventasError: "",
  ventasPeriodo: fechaCO().slice(0, 7),   // "YYYY-MM", en hora Colombia
  ventaEdit: null,
  ventasAbiertas: new Set(),
};

/* ---------- utilidades DOM ---------- */
export const $ = id => document.getElementById(id);
export const hoyISO = () => fechaCO();

// ¿Esta persona asistió a ESTA actividad, en su fecha? No es lo mismo que
// «asistió alguna vez»: en las del catálogo `acc[servicio]` es un solo valor
// por servicio, así que una marca de una clase anterior seguiría ahí.
// Cuenta el clic a tiempo (`clic_en`) o una marca cuya fecha cae entre el día en
// que se programó este seguimiento y el día de la actividad: el repaso marca con
// la fecha de la invitación y el panel con la del inicio, y las dos caen ahí.
// Medido el 2/11/2026: de 533 marcas en seguimientos de 10 días, 178 eran de
// antes de la invitación (otra clase) y quedan fuera.
// `s` = { clic_en, created_at }; `a` = { id, servicio_id, inicio }.
export function asistioEseDia(s, c, a) {
  if (!c) return false;
  if (s.clic_en) return true;
  if (!a.servicio_id) return !!((c.pun || {})[a.id] || {}).acc;
  const f = String((c.acc || {})[a.servicio_id] || "").slice(0, 10);
  if (!f) return false;
  return f >= fechaCO(new Date(s.created_at)) && f <= fechaCO(new Date(a.inicio));
}
export const fmtF = iso => { const p = (iso || "").split("-"); return p.length === 3 ? `${p[2]}/${p[1]}` : (iso || ""); };
export const esc = s => (s || "").replace(/[&<>"]/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[m]));

// Llamada directa solo a números de Colombia (57 + 10 dígitos): el plan de los
// agentes es local y llamar a otro país desde el celular cuesta larga distancia.
// Devuelve el número listo para `tel:+…`, o "" si no aplica.
export const telColombia = tel => {
  const d = (tel || "").replace(/\D/g, "");
  return /^57\d{10}$/.test(d) ? d : "";
};
// Cambiar de etapa o de paso no debe mover la pantalla (pedido del usuario,
// 20/10/2026). Si la lista nueva es más corta, el navegador sube la página para
// no pasarse del final: se deja como alto mínimo el que había antes del cambio.
export function sinSalto(cont, render) {
  const r = raizScroll(), y = r.scrollTop;
  cont.style.minHeight = "";
  cont.style.minHeight = cont.offsetHeight + "px";
  render();
  r.scrollTop = y;
}
// Lo que se desplaza: en móvil es el body (ver «tab bar inferior» en
// styles.css); en escritorio, el documento.
export const raizScroll = () =>
  getComputedStyle(document.body).overflowY === "auto" ? document.body : document.scrollingElement;
export const ICO_TEL = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>';
// Enviar seguimiento (avión de papel): Mi día, Leads «Hoy», tarjeta y Perfil.
export const ICO_ENV = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>`;
// Recorta por caracteres y no por unidades UTF-16: `.slice()` puede partir un
// emoji por la mitad, y esa mitad suelta hace que la API rechace TODO el
// cuerpo con «Empty or invalid json» (pasó con el nombre de una campaña).
export const recortar = (s, n) => Array.from(s || "").slice(0, n).join("");
// Para búsquedas: minúsculas y sin acentos ("César" → "cesar").
export const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

// Normalización para BUSCAR un nombre, que es más agresiva que `norm`.
//
// `norm` quita tildes y mayúsculas, pero conserva la puntuación y los espacios
// de más. Eso hacía imposible encontrar a alguien sin escribir su nombre con
// los mismos signos: «Ma. José» no aparecía buscando «ma jose», y un nombre
// guardado con dos espacios seguidos —cosa que no se ve en pantalla— no
// aparecía nunca. Acá todo se reduce a letras y números con un espacio simple.
export const normBusqueda = s => norm(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Snippets: reemplaza cada {a|b|c} por una opción al azar. Se resuelve POR
// PERSONA, así dos contactos nunca reciben el texto idéntico (menos riesgo de
// que WhatsApp lo marque como spam). Solo toca grupos que tengan "|", por eso
// las etiquetas normales ({nombre}, {hora}, {enlace}…) quedan intactas.
//
// El grupo NO puede contener llaves, así que las etiquetas se sustituyen ANTES
// (ver `aplicar`): así `{Hoy tenemos|{dia} tenemos}` funciona, porque para
// cuando el sorteo mira el texto ya dice `{Hoy tenemos|mañana tenemos}`.
// Sustituir primero es seguro: el valor que entra no lleva llaves alrededor,
// así que no puede inventar un grupo nuevo.
export const resolverSnippets = t => (t || "").replace(/\{([^{}]*\|[^{}]*)\}/g,
  (m, g) => { const o = g.split("|"); return o[Math.floor(Math.random() * o.length)].trim(); });

/* ---------- bandera del país ----------
   En la lista se muestra SOLO el emoji de la bandera. El «📍 Colombia» anterior
   repetía en cada fila la misma palabra (209 de 293 personas son de Colombia) y
   le comía sitio al dato que sí cambia.
   `pais` es texto libre —lo escribe el agente o llega del CSV—, así que el
   nombre se normaliza antes de buscarlo; si no se reconoce, se deduce del
   prefijo del teléfono antes de darse por vencido. Devolver "" es una respuesta
   válida: quien la llama muestra entonces el texto tal cual, sin inventar. */
const PAIS_ISO = {
  colombia: "CO", mexico: "MX", ecuador: "EC", venezuela: "VE", peru: "PE",
  chile: "CL", argentina: "AR", bolivia: "BO", paraguay: "PY", uruguay: "UY",
  brasil: "BR", brazil: "BR", panama: "PA", "costa rica": "CR", cuba: "CU",
  "el salvador": "SV", salvador: "SV", guatemala: "GT", honduras: "HN",
  nicaragua: "NI", "republica dominicana": "DO", "rep dominicana": "DO",
  dominicana: "DO", "puerto rico": "PR", haiti: "HT", belice: "BZ",
  espana: "ES", portugal: "PT", italia: "IT", francia: "FR", alemania: "DE",
  "reino unido": "GB", inglaterra: "GB", canada: "CA",
  "estados unidos": "US", eeuu: "US", "ee uu": "US", eua: "US", usa: "US",
  "united states": "US",
};
// De más largo a más corto: "1809" (Rep. Dominicana) tiene que ganarle a "1".
const PREFIJO_ISO = [
  ["1809", "DO"], ["1829", "DO"], ["1849", "DO"], ["1787", "PR"], ["1939", "PR"],
  ["501", "BZ"], ["502", "GT"], ["503", "SV"], ["504", "HN"], ["505", "NI"],
  ["506", "CR"], ["507", "PA"], ["509", "HT"], ["591", "BO"], ["593", "EC"],
  ["595", "PY"], ["598", "UY"], ["351", "PT"],
  ["33", "FR"], ["34", "ES"], ["39", "IT"], ["44", "GB"], ["49", "DE"],
  ["51", "PE"], ["52", "MX"], ["53", "CU"], ["54", "AR"], ["55", "BR"],
  ["56", "CL"], ["57", "CO"], ["58", "VE"], ["1", "US"],
];
// ISO-3166 → emoji: cada letra a su indicador regional (A = U+1F1E6).
const emojiISO = iso => [...iso].map(c => String.fromCodePoint(c.codePointAt(0) + 127397)).join("");

export function bandera(pais, tel) {
  const n = norm(pais).replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
  if (PAIS_ISO[n]) return emojiISO(PAIS_ISO[n]);
  const d = (tel || "").replace(/\D/g, "");
  if (d) { for (const [p, iso] of PREFIJO_ISO) if (d.startsWith(p)) return emojiISO(iso); }
  return "";
}

/* ---------- desfase horario del cliente ----------
   `tzOff` es la diferencia con Colombia en MINUTOS. Positivo = la persona va
   adelantada (allá es más tarde). null = sin definir, y entonces el mensaje
   anuncia hora Colombia, igual que antes de existir esta columna.

   Lo pone el agente a mano, salvo Colombia (+57 → 0, ver `paisDesdeTel` en
   ui.js: un solo huso). NO se deduce del país: dentro de un mismo
   país puede haber varios husos —México tiene tres— así que adivinar acierta a
   veces y falla en silencio el resto, que es la peor de las dos.

   Se guardan minutos y no horas porque hay husos a la media hora. Es un desfase
   FIJO, no un huso: los países con horario de verano hay que corregirlos dos
   veces al año. */

// De -3 h a +12 h en saltos de media hora: cubre todo lo que aparece desde
// Colombia, incluidos los husos a la media hora.
export const OPCIONES_TZ =
  Array.from({ length: 31 }, (_, i) => (i - 6) * 30);

// "+1 h 30 min" antes que "+1,5 h": se lee sin traducir.
export function etiquetaOffset(min) {
  if (min === 0) return "Igual que Colombia";
  const a = Math.abs(min), h = Math.floor(a / 60), m = a % 60, partes = [];
  if (h) partes.push(h + " h");
  if (m) partes.push(m + " min");
  return (min > 0 ? "+" : "−") + partes.join(" ");
}

// La app asume que el agente trabaja en hora Colombia (ver `inicio` al crear la
// actividad). Por eso basta con CORRER el instante el desfase y formatear como
// siempre: lo que sale es la hora de pared del cliente.
export const horaDeCliente = (iso, tzOff) =>
  new Date(new Date(iso).getTime() + (tzOff || 0) * 60000)
    .toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", hour12: true });

// Qué se pone junto a la hora, y CUÁNDO no se pone nada.
//
// Si la persona tiene la misma hora que Colombia —o no se sabe, que es el caso
// de casi todos— la hora del mensaje ya es la suya: aclarar «hora Colombia» es
// ruido en todos los mensajes para que lo aproveche casi nadie.
//
// Solo hay algo que decir cuando la hora viene convertida: ahí «(hora de tu país)»
// evita que la persona la convierta otra vez y llegue tarde.
export const etiquetaZona = tzOff =>
  (tzOff === null || tzOff === undefined || tzOff === 0) ? "" : "(hora de tu país)";

// Qué día es la actividad DESDE EL PUNTO DE VISTA de quien recibe el mensaje.
//
// Se compara contra la hora en que SALE el mensaje, no contra ahora: la
// invitación se puede diferir, y «hoy» tiene que ser el hoy de ese momento.
//
// Y el día se mira en la hora de pared del cliente, igual que `{hora}`: una
// actividad de las 19:00 en Colombia le cae a las 2:00 del día siguiente a
// quien está en España, así que para él es «mañana». Si el día no se convirtiera
// junto con la hora saldría «hoy a las 2:00 a. m.».
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
               "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function etiquetaDia(isoEvento, isoEnvio, tzOff) {
  const corrido = iso => new Date(new Date(iso).getTime() + (tzOff || 0) * 60000);
  const ev = corrido(isoEvento), en = corrido(isoEnvio);
  if (isNaN(ev) || isNaN(en)) return "";
  const soloDia = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const dif = Math.round((soloDia(ev) - soloDia(en)) / 86400000);
  if (dif === 0) return "hoy";
  if (dif === 1) return "mañana";
  // Dentro de la semana el nombre del día se lee mejor que una fecha.
  if (dif > 1 && dif < 7) return "el " + DIAS[ev.getDay()];
  // Más lejos —o hacia atrás, que no debería pasar— la fecha no deja dudas.
  return `el ${ev.getDate()} de ${MESES[ev.getMonth()]}`;
}

/* ---------- saludo del nuevo día (16/11/2026, pedido de Sanviv) ----------
   Si la invitación salió un día y el primer recordatorio sale al día siguiente
   (en la hora de la persona), ese primer mensaje abre con un saludo según la
   hora: antes de 12 m «Buenos días», de 12 m a 5:59 pm «Buenas tardes», desde
   6 pm «Buenas noches». Va junto al nombre («Buenas tardes Ana, …») y, si el
   texto no empieza por el nombre, delante («Buenas noches! …»).

   La hora se calcula con Colombia fija (UTC−5, sin horario de verano) más el
   desfase de la persona, y no con la zona del navegador: el saludo y el día
   tienen que salir iguales aunque el agente programe desde otro país. */
const CO_MIN = -300;
const paredDe = (iso, tzOff) => new Date(new Date(iso).getTime() + (CO_MIN + (tzOff || 0)) * 60000);
// Día de pared (número de días desde 1970) para comparar «mismo día» sin horas.
const diaPared = (iso, tzOff) => Math.floor(paredDe(iso, tzOff).getTime() / 86400000);

export const esOtroDia = (antesISO, despuesISO, tzOff) =>
  diaPared(despuesISO, tzOff) > diaPared(antesISO, tzOff);

export function saludoPorHora(iso, tzOff) {
  const h = paredDe(iso, tzOff).getUTCHours();
  return h < 12 ? "Buenos días" : h < 18 ? "Buenas tardes" : "Buenas noches";
}

const SALUDO_RE = /^(¡?)(Buenos días|Buenas tardes|Buenas noches)(! | )/;

// Quita un saludo puesto por `conSaludo` (para recalcularlo al cambiar la hora
// sin re-sortear el resto del texto). Devuelve el texto como si nunca lo hubiera
// tenido: «Buenas tardes Ana, …» → «Ana, …»; «Buenas noches! Ya…» → «Ya…».
export function quitarSaludo(texto) {
  return String(texto || "").replace(SALUDO_RE, "$1");
}

export function conSaludo(texto, nombreCorto, iso, tzOff) {
  const limpio = quitarSaludo(texto);
  if (!limpio.trim()) return limpio;   // nota de voz u otro adjunto sin texto: no se toca
  const saludo = saludoPorHora(iso, tzOff);
  const n = (nombreCorto || "").trim();
  if (n) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // El nombre tiene que ser palabra entera: «Ana» no casa con «Anabel».
    const m = limpio.match(new RegExp(`^(¡?)(${esc})(?=$|[\\s,!.?;:])`, "i"));
    if (m) return m[1] + saludo + " " + limpio.slice(m[1].length);
  }
  return saludo + "! " + limpio;
}

/* ---------- etiquetas de los mensajes ----------
   Compartido por las plantillas de actividad y por el masivo: los dos escriben
   `{hora} {zona}` y los dos tienen que resolverlo igual.

   `{zona}` se va VACÍA la mayor parte del tiempo (ver etiquetaZona), y las
   plantillas la escriben pegada a un espacio: «a las {hora} {zona}.». Si solo se
   sustituyera el token quedaría «7:00 p. m. .» en casi todos los mensajes. Por
   eso se consume también el espacio vecino, y al final se colapsan los pares de
   puntos —la hora en español ya termina en punto— sin tocar los suspensivos. */
// Compone el mensaje final: etiquetas, luego variantes, y al final los retoques
// que solo se pueden decidir con el texto ya armado.
//
// El único retoque es la mayúscula del día. Si la variante elegida abre la
// frase con él —«Ana! hoy tenemos»— hay que subirla, porque quien escribió
// «Hoy tenemos» la tenía. Solo se toca la palabra exacta que puso la etiqueta,
// justo detrás de un signo de cierre: no es un capitalizador general del texto.
export function componerMensaje(tpl, valores) {
  const txt = resolverSnippets(rellenarEtiquetas(tpl, valores));
  const dia = valores.dia || "";
  if (!dia) return txt;
  const escapado = dia.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return txt.replace(new RegExp(`(^|[!?.]\\s+)${escapado}`, "g"),
    (m, pre) => pre + dia.charAt(0).toUpperCase() + dia.slice(1));
}

export function rellenarEtiquetas(txt, valores) {
  const z = valores.zona || "";
  const dia = valores.dia || "";
  let out = txt;
  for (const [k, v] of Object.entries(valores)) {
    if (k === "zona" || k === "dia") continue;
    out = out.replaceAll(`{${k}}`, v ?? "");
  }

  // `{dia}` necesita dos ajustes de castellano que dependen de DÓNDE esté
  // escrito. No cambian el texto del agente: hacen que la palabra que produce
  // la etiqueta encaje donde él ya la puso.
  //
  //   «El día de {dia}»  ->  «El día del martes», no «de el martes».
  //     Solo con minúscula: «de El Salvador» no se contrae.
  //
  // La MAYÚSCULA al abrir la frase no se puede decidir aquí: cuando `{dia}`
  // vive dentro de un grupo de variantes, todavía no se sabe cuál se elegirá ni
  // qué habrá delante. Eso lo hace `componerMensaje`, ya con el texto sorteado.
  out = out.replaceAll("de {dia}", dia.startsWith("el ") ? "del " + dia.slice(3) : "de " + dia);
  out = out.replaceAll("{dia}", dia);

  out = out
    .replaceAll(" {zona}", z ? " " + z : "")
    .replaceAll("{zona} ", z ? z + " " : "")
    .replaceAll("{zona}", z);
  return z ? out : out.replace(/(?<!\.)\.\.(?!\.)/g, ".");
}


/* ---------- adjuntos de mensajes ----------
   Vive acá y no en cada módulo porque hay DOS formularios que suben adjuntos
   —el masivo y la invitación de una actividad— y dos atributos `accept` en el
   HTML. Con la lista repetida, un formulario acaba ofreciendo algo que el otro
   rechaza, y el agente se entera por un error del Storage en inglés.

   La lista no puede decir más de lo que el bridge sabe entregar. El bridge
   decide por EXTENSIÓN:
     mp4 → video      ogg → nota de voz
     jpg · png · gif · webp → imagen        cualquier otra → archivo adjunto

   `webm` queda fuera a propósito: el bucket lo acepta pero el bridge no tiene
   esa rama, así que llegaría como archivo adjunto en vez de video.
   `avi` también: el bridge lo mapea, pero el bucket no acepta ese MIME.
   `mov` queda fuera DESDE 08/10/2026: el bridge lo mapea a video, pero WhatsApp
   NO lo entrega aunque el worker diga «enviado» — un contenedor QuickTime (aun
   con H.264/AAC adentro) se descarta en silencio en el teléfono del destinatario.
   Solo MP4. Ver KI-013 y `04-features/media-attachments.md`. */
export const MAX_ADJUNTO_MB = 16;   // = file_size_limit del bucket `mensajes`
export const TIPOS_ADJUNTO = [
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "video/mp4",
];
// El mismo texto que va en los dos `accept` del HTML.
export const ACCEPT_ADJUNTO = TIPOS_ADJUNTO.join(",");

// Devuelve { ok, esVideo, error }. El Storage repite estas comprobaciones —es
// él quien manda— pero su error no le dice nada a nadie: el agente veía «mime
// type video/quicktime is not supported» sin forma de saber que eso significaba
// «conviértelo a MP4».
export function validarAdjunto(file) {
  const esVideo = (file.type || "").startsWith("video/");
  if (!TIPOS_ADJUNTO.includes(file.type)) {
    return { ok: false, esVideo, error: esVideo
      ? `Ese formato de video no se puede enviar (${file.type || "desconocido"}) — conviértelo a MP4`
      : `Ese tipo de archivo no se puede enviar (${file.type || "desconocido"})` };
  }
  // El bridge decide el tipo por la EXTENSIÓN y WhatsApp solo entrega video en
  // contenedor MP4. Un .mov (aunque el navegador lo reporte como video/mp4) se
  // marca «enviado» pero no llega, así que exigimos la extensión .mp4, no solo
  // el MIME. Ver KI-013.
  if (esVideo) {
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (ext !== "mp4") return { ok: false, esVideo,
      error: `El video debe ser .mp4 (este es .${ext || "desconocido"}) — conviértelo a MP4` };
  }
  if (file.size > MAX_ADJUNTO_MB * 1024 * 1024) {
    return { ok: false, esVideo, error:
      `Pesa ${(file.size / 1024 / 1024).toFixed(1)} MB y el tope es ${MAX_ADJUNTO_MB} MB — comprímelo o recórtalo` };
  }
  return { ok: true, esVideo, error: null };
}

// Traduce al español los errores que sí vienen del Storage, por si las listas
// se llegaran a separar de lo que el bucket acepta.
export function mensajeErrorAdjunto(err) {
  const m = (err && err.message || "").toLowerCase();
  if (m.includes("mime type")) return "Ese formato no se puede enviar. Usa MP4 o una imagen.";
  if (m.includes("maximum allowed size") || m.includes("payload too large"))
    return `El archivo supera el tope de ${MAX_ADJUNTO_MB} MB`;
  return err && err.message || "No se pudo subir";
}

/* ---------- persona inactiva ----------
   Dejó de responder, pidió no seguir o su número ya no sirve. No se borra:
   conserva asistencia, ventas e historial. Solo deja de recibir mensajes.

   `inactivoDesde` nulo = activa. Membresía y estado son ejes independientes:
   alguien puede ser Oro e inactivo, por eso esto NO es un nivel más.

   El motivo es solo un dato. Los cuatro excluyen igual y reactivar es un clic
   en todos los casos; se guarda para poder distinguir después «se enfrió» de
   «pidió que no le escriba» si esa diferencia llega a pesar. */
// Dos textos por motivo: el largo explica en el perfil, donde hay sitio; el
// corto va en la insignia de una fila. Con el largo, «Número equivocado o dado
// de baja» junto a un nombre largo se cortaba a la mitad en un celular, y un
// motivo cortado no sirve para decidir a quién escribirle.
export const MOTIVOS_INACTIVO = [
  ["no_responde", "No responde",                      "No responde"],
  ["no_quiere",   "No quiere continuar",              "No quiere continuar"],
  ["numero_malo", "Número equivocado o dado de baja", "Número inválido"],
  ["otro",        "Otra razón",                       "Otra razón"],
];
export const esInactivo = c => !!(c && c.inactivoDesde);
export const nombreMotivo = m => (MOTIVOS_INACTIVO.find(([v]) => v === m) || [, "Inactiva"])[1];
export const motivoCorto  = m => (MOTIVOS_INACTIVO.find(([v]) => v === m) || [, , "Inactiva"])[2];

/* ---------- embudo de venta: los zooms ----------
   Viven en el CLIENTE, no en la venta: la presentación pasa ANTES de que haya
   una venta que apuntarla, y una persona con upgrade tenía dos filas de venta
   repitiendo el mismo embudo. La venta los lee de aquí.

   Única lista de etapas: el selector de la actividad puntual, el perfil y
   Ventas salen de aquí. La clave es la que se guarda (`actividades.zoom_tipo`
   y `clientes.zooms`), por eso «pres» conserva su clave aunque cambie el
   nombre. Agregar una etapa exige ampliar también `actividades_zoom_tipo_check`.
   [clave, nombre corto (embudo), nombre en el selector] */
export const ZOOMS = [
  ["pres",     "Presentación Membresías", "Zoom Presentación Membresías"],
  ["ftds",     "Presentación FTDs",       "Zoom Presentación FTDs"],
  ["bot",      "Presentación Bot",        "Zoom Presentación Bot"],
  ["avanzada", "Clase Avanzada",          "Clase Avanzada"],
  ["uno",      "1 a 1",                   "Zoom 1 a 1"],
  ["cierre",   "Cierre",                  "Zoom de cierre"],
];
export const nombreZoom = k => (ZOOMS.find(([v]) => v === k) || [, ""])[1];

/* Refleja en el embudo lo que pasó con una actividad puntual marcada como zoom.
   La actividad y el zoom son el MISMO hecho, así que se marca solo: asistió →
   la etapa queda «hecha»; no asistió → queda «no asistió», que sirve para saber
   a quién hay que reagendar.

   La fecha la pone quien llama, y es la de la ACTIVIDAD, no la de hoy:
   corregir el lunes un zoom del viernes tiene que anotar el viernes.

   Nunca BORRA una etapa: quitar la asistencia deja el embudo como estaba. La
   etapa pudo haberse puesto a mano desde Ventas antes de que la actividad
   existiera, y ahí sí manda lo que escribió el agente. Para vaciarla está el
   propio embudo, en el perfil.

   Devuelve si cambió algo, para que quien llama sepa si tiene que guardar. */
export function syncZoom(c, actId, estado, fecha) {
  const p = ((c || {}).pun || {})[actId];
  if (!p || !p.z || !fecha) return false;
  const prev = (c.zooms || {})[p.z];
  if (prev && prev.f === fecha && prev.e === estado) return false;
  c.zooms = { ...(c.zooms || {}), [p.z]: { f: fecha, e: estado } };
  return true;
}

export function toast(msg) {
  // Un envío bloqueado por falta de aporte llega como error crudo de la base
  // («SIN_APORTE: …») desde cualquier pantalla que programe mensajes. Mostrarlo
  // 2 segundos no le dice al agente qué hacer (reporte real, 30/11/2026): se
  // abre la ventana de planes. Import dinámico: aporte.js importa este módulo.
  if (/SIN_APORTE/.test(msg || "")) {
    import("./aporte.js").then(m => m.abrirAporte(true, "planes")).catch(() => {});
    return;
  }
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2400);
}

export function copyNum(num) {
  const txt = (num || "").trim();
  const ok = () => toast("📋 Número copiado: " + txt);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(ok).catch(() => fallbackCopy(txt, ok));
  } else {
    fallbackCopy(txt, ok);
  }
}
function fallbackCopy(txt, ok) {
  try {
    const ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed"; ta.style.top = "-1000px"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.focus(); ta.select();
    document.execCommand("copy"); document.body.removeChild(ta); ok();
  } catch (e) {
    toast("Copia manual: " + txt);
  }
}

/* ---------- lógica de negocio ---------- */
export const todos = () => state.catalogo.flatMap(g => g.items);

// Nivel mínimo de membresía para el que un servicio es "requerido".
export const reqDesde = s => (s.tier ? REQ_DESDE[s.tier] : 1);

// ¿Es requerido para esta persona? (a su nivel o por debajo)
export const esRequerido = (mem, s) => NIVEL[mem] >= reqDesde(s);

// ¿Es adicional/invitación? (por encima de su nivel; igual se puede marcar)
export const esAdicional = (mem, s) => !esRequerido(mem, s);

export const esLead = c => c.mem === "Lead";

// Progreso: el % y "faltan" se miden solo contra los servicios REQUERIDOS.
// `extra` = cuántos servicios adicionales (de invitación) ya tomó.
export function progreso(c) {
  const req = todos().filter(s => esRequerido(c.mem, s));
  const done = req.filter(s => c.acc[s.id]).length;
  const extra = todos().filter(s => esAdicional(c.mem, s) && c.acc[s.id]).length;
  return { done, total: req.length, pct: req.length ? Math.round(done / req.length * 100) : 0, extra };
}

// Siguiente sugerido: primero un requerido pendiente; si no hay, una invitación.
export const siguiente = c => {
  const req = todos().find(s => esRequerido(c.mem, s) && !c.acc[s.id]);
  return req || todos().find(s => !c.acc[s.id]);
};

/* ---------- ventas, abonos y comisiones ---------- */
// Todo en dólares. Sin decimales cuando son redondos, que es el caso normal.
export const usd = n => "$" + (Number(n) || 0).toLocaleString("en-US",
  { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 });

export const periodoDe = iso => (iso || "").slice(0, 7);
export const mesLegible = p => {
  const M = ["enero","febrero","marzo","abril","mayo","junio",
             "julio","agosto","septiembre","octubre","noviembre","diciembre"];
  const [a, m] = (p || "").split("-");
  return m ? `${M[+m - 1]} ${a}` : p;
};
// El periodo anterior a "2026-01" es "2025-12": no se puede restar sobre el texto.
export const periodoAntes = p => {
  const [a, m] = (p || "").split("-").map(Number);
  const d = new Date(a, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export const pagado = v => (v.abonos || []).reduce((s, a) => s + a.monto, 0);
export const saldo  = v => Math.max(0, v.valor - pagado(v));
// "Saldada" no es un estado que alguien marque: se deduce de los abonos. Así no
// puede haber dos verdades que se contradigan.
export const estaSaldada = v => v.estado !== "perdida" && v.valor > 0 && pagado(v) >= v.valor;

// Nivel de producto -> nombre de membresía. Se deriva de NIVEL para que no haya
// dos tablas que puedan discrepar. Lead(0) y Beca(1) quedan fuera: no son
// productos que se vendan, así que ninguna venta puede aplicarlos.
export const MEMBRESIA_DE_NIVEL = Object.fromEntries(
  Object.entries(NIVEL).filter(([, n]) => n >= 2).map(([m, n]) => [n, m]));

// Fecha en que la venta quedó saldada = la del abono que completó el valor.
// Es la que decide en qué mes se causa la comisión.
export function fechaSaldo(v) {
  let acc = 0;
  for (const a of v.abonos || []) { acc += a.monto; if (acc >= v.valor) return a.fecha; }
  return null;
}

// comision = 0 significa SIN DEFINIR, no "no comisiona". Esas ventas se marcan
// en la interfaz y NO suman: más vale un hueco visible que una cifra inventada.
export const comisionSinDefinir = v => !(v.comision > 0);

// EXCEPCIÓN DE FACTURACIÓN (regla del dueño, agosto 2026 — para todos los meses).
//
// Regla base: facturar es cobrar, así que `facturado` de un mes son los abonos
// que ENTRARON ese mes. La empresa cambió esto: cuando una venta se termina de
// pagar (se SALDA) en un mes, ese mes cuenta el VALOR COMPLETO de la venta, no
// solo el abono que la completó. Los abonos de meses anteriores SIGUEN contados
// en sus meses —no se les quita nada—, así que la parte ya abonada se cuenta dos
// veces a propósito: en el mes que entró y otra vez en el mes que se saldó.
//
// Ejemplo (César, VIP 300): abonó 200 en julio y los 100 finales en agosto.
//   julio  = 200 (el abono que entró, como siempre)
//   agosto = 300 (el valor completo, porque se saldó en agosto)
//
// Se deja detrás de este flag para poder revertirla a la regla base sin buscar
// la lógica: `FACTURA_VALOR_AL_SALDAR = false` y vuelve a ser "abonos del mes".
// Solo afecta a `facturado` (la plata); la comisión no se toca, se causa igual.
const FACTURA_VALOR_AL_SALDAR = true;

// Resumen de un periodo para un agente.
export function resumenVentas(periodo, ownerId) {
  const mias = state.ventas.filter(v => v.owner_id === ownerId);
  const vivas = mias.filter(v => v.estado !== "perdida" && !estaSaldada(v));

  const abonosDelMes = v => (v.abonos || [])
    .filter(a => periodoDe(a.fecha) === periodo)
    .reduce((t, a) => t + a.monto, 0);

  const facturado = mias.reduce((s, v) => {
    // Si se saldó en ESTE periodo, cuenta el valor completo en vez de los abonos
    // del mes (que sería solo el que la completó). Los de meses previos ya se
    // contaron en su momento y no se tocan.
    if (FACTURA_VALOR_AL_SALDAR && estaSaldada(v) && periodoDe(fechaSaldo(v)) === periodo)
      return s + v.valor;
    return s + abonosDelMes(v);
  }, 0);

  const causada = mias.filter(v => estaSaldada(v) && periodoDe(fechaSaldo(v)) === periodo)
                      .reduce((s, v) => s + v.comision, 0);

  // Pendientes: no son del periodo, son lo que hay vivo ahora mismo.
  const porFacturar = vivas.reduce((s, v) => s + saldo(v), 0);
  const porCausar   = vivas.reduce((s, v) => s + v.comision, 0);
  const sinDefinir  = vivas.filter(comisionSinDefinir).length;

  return { facturado, causada, porFacturar, porCausar, sinDefinir };
}

/* ---------- alertas por fecha de pago ---------- */
// Días entre dos fechas ISO. Se hace en UTC a propósito: `new Date("2026-08-01")`
// se interpreta como medianoche UTC y en Colombia (UTC−5) restar con fechas
// locales daba un día de diferencia según la hora a la que se mirara.
const dias = (desde, hasta) => {
  const d = new Date(desde + "T00:00:00Z"), h = new Date(hasta + "T00:00:00Z");
  return Math.round((h - d) / 86400000);
};

// Umbrales del sistema de alertas. Están aquí y no repartidos por el render
// para poder moverlos en un solo sitio.
export const ALERTA_PRONTO = 3;   // días para considerar que "vence pronto"

// Una venta viva con fecha de pago genera alerta. `orden` es la prioridad de
// cobro: lo vencido primero, lo que no tiene fecha al final.
export function alertaPago(v, hoy = hoyISO()) {
  if (v.estado === "perdida" || estaSaldada(v)) return null;
  if (!v.fecha_pago) return { nivel: "sinfecha", texto: "Sin fecha de pago", orden: 4 };

  const d = dias(hoy, v.fecha_pago);
  if (d < 0)  return { nivel: "vencida", orden: 0,
    texto: `Vencida hace ${-d} ${-d === 1 ? "día" : "días"}` };
  if (d === 0) return { nivel: "hoy", orden: 1, texto: "Vence hoy" };
  if (d <= ALERTA_PRONTO) return { nivel: "pronto", orden: 2,
    texto: `Vence en ${d} ${d === 1 ? "día" : "días"}` };
  return { nivel: "ok", orden: 3, texto: `Vence el ${fmtF(v.fecha_pago)}` };
}

// Resumen para el aviso de arriba: cuántas y cuánto hay que perseguir.
export function alertasDelMes(ownerId) {
  const vivas = state.ventas.filter(v =>
    v.owner_id === ownerId && v.estado === "abierta" && !estaSaldada(v));
  const con = n => vivas.filter(v => alertaPago(v)?.nivel === n);
  const vencidas = con("vencida"), hoyv = con("hoy"), pronto = con("pronto");
  const monto = [...vencidas, ...hoyv].reduce((s, v) => s + saldo(v), 0);
  return { vencidas: vencidas.length, hoy: hoyv.length, pronto: pronto.length, monto };
}

// Brokers donde se hace el FTD. El primero es el vigente: es el que se ofrece
// por defecto al agregar. El orden manda en el desglose y en los filtros.
export const BROKERS = [
  { id: "iqoption", n: "IQ Option", corto: "IQ" },
  { id: "exoption", n: "ExOption", corto: "EX" },
];
export const nombreBroker = id => (BROKERS.find(b => b.id === id) || {}).n || id;

// Insignia(s) de broker para las listas. Vive aquí y no en cada vista porque son
// tres las que la pintan —personas, masivo e invitaciones— y una copia suelta es
// justo lo que termina divergiendo.
export const insigniasBroker = c => BROKERS
  .filter(b => c.ftds?.[b.id])
  .map(b => `<span class="badge b-brk ${b.id}" title="FTD en ${esc(b.n)}">${b.corto}</span>`)
  .join("");

const MES3 = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

// Día y mes de una fecha, cortos («17/oct»), para las listas donde se elige a
// quién programar: con el mes solo no se distingue quién entró esta semana.
//
// El año solo aparece cuando NO es el actual: en estas listas casi todos son de
// este año y repetirlo en cada fila es ruido, pero «17/sep» a secas sería ambiguo
// para alguien que entró el año pasado.
export const diaMesCorto = iso => {
  const p = (iso || "").split("-");
  const m = p.length >= 3 ? MES3[Number(p[1]) - 1] : null;
  const d = parseInt(p[2], 10);
  if (!m || !d) return "";
  const dm = `${d}/${m}`;
  return Number(p[0]) === new Date().getFullYear() ? dm : `${dm} ${p[0]}`;
};

// FTD del mes. Cuenta DEPÓSITOS, no personas: alguien que depositó en ExOption
// en junio y en IQ Option en septiembre suma uno en junio y otro en septiembre.
//
// NO se cuentan por `membresia = 'Beca'`: ese es el nivel de HOY, y al subir
// alguien a VIP desaparecería de los meses ya cerrados y pagados. Se cuentan por
// las fechas de `ftds`, que no se mueven nunca — todo el que hoy es Oro depositó
// en su momento.
export const ftdDelMes = (periodo, ownerId) =>
  state.clientes.reduce((n, c) => c.owner_id !== ownerId ? n
    : n + Object.values(c.ftds || {}).filter(f => periodoDe(f) === periodo).length, 0);

// Desglose del mes por broker, y cuántos de esos depósitos son de gente que YA
// estaba en la comunidad (había depositado antes en otro broker).
//
// «Trasladados» es DERIVADO, no una tercera categoría: sale de que la persona
// tenga una fecha anterior en otro broker. Por eso se suma aparte y no se resta
// de ningún broker — esos depósitos ya están contados en el suyo.
export function ftdMixDelMes(periodo, ownerId) {
  const por = {};
  let trasladados = 0;
  for (const c of state.clientes) {
    if (c.owner_id !== ownerId) continue;
    const suyos = Object.entries(c.ftds || {});
    for (const [brk, f] of suyos) {
      if (periodoDe(f) !== periodo) continue;
      por[brk] = (por[brk] || 0) + 1;
      // Comparar cadenas YYYY-MM-DD equivale a comparar fechas.
      if (suyos.some(([otro, f2]) => otro !== brk && f2 < f)) trasladados++;
    }
  }
  return { por, trasladados };
}

// Los FTD no se pagan uno por uno sino por meta mensual alcanzada. Lo que sobra
// de la meta se acumula como "base" y ayuda el mes siguiente.
//
// Hay TRES números distintos y confundirlos fue el defecto original:
//   cargados  → los que están en la plataforma (clientes con comunidad_desde)
//   reales    → los que el agente dice que lleva de verdad (`declarado`)
//   sin subir → la diferencia, o sea su tarea pendiente
//
// El que manda para las metas es `reales`. Se toma el mayor entre lo declarado
// y lo cargado: si sube más de los que declaró, el número lo sigue en vez de
// quedarse corto.
// Mínimo que le pagan al agente: cada uno dice si a él le pagan desde 35 o
// desde 25 (pedido del usuario el 2026-11-02). No es una meta —no sale en el
// cuadro donde se pone la meta—, solo entra en las cuentas de la comisión.
//
// Se guarda por mes en `ftd_base.minimo` porque la comisión de un mes cerrado
// no debe moverse si luego cambia de mínimo. Un mes sin respuesta hereda la del
// último mes que la tuvo, para no preguntarlo cada mes. null = nunca respondió:
// se paga desde la primera meta.
export function minimoDe(periodo, ownerId) {
  let mejor = null;
  for (const [k, v] of Object.entries(state.ftdBase)) {
    const [o, p] = k.split("|");
    if (o !== ownerId || v.minimo == null || p > periodo) continue;
    if (!mejor || p > mejor.p) mejor = { p, ftd: v.minimo };
  }
  return mejor ? state.minimosFtd.find(m => m.ftd === mejor.ftd) || null : null;
}

// La escalera con la que se paga: el mínimo elegido seguido de las metas.
export function escalaConMinimo(ftdMin) {
  const min = state.minimosFtd.find(m => m.ftd === ftdMin);
  return min ? [min, ...state.metasFtd.filter(m => m.ftd > min.ftd)] : state.metasFtd;
}
export const escalaFtd = (periodo, ownerId) => escalaConMinimo(minimoDe(periodo, ownerId)?.ftd);

export function comisionFtd(periodo, ownerId) {
  const cargados = ftdDelMes(periodo, ownerId);
  const fila = state.ftdBase[`${ownerId}|${periodo}`] || {};
  const base = fila.base || 0;
  const reales = fila.declarado != null ? Math.max(fila.declarado, cargados) : cargados;
  const efectivos = reales + base;

  const metas = escalaFtd(periodo, ownerId);
  const alcanzada = [...metas].reverse().find(m => efectivos >= m.ftd) || null;
  const siguiente = metas.find(m => m.ftd > efectivos) || null;

  return {
    cargados, reales, base, efectivos,
    sinSubir: Math.max(0, reales - cargados),
    declaro: fila.declarado != null,
    cerrado: !!fila.cerrado,
    meta: alcanzada ? alcanzada.ftd : 0,
    pago: alcanzada ? Number(alcanzada.pago) : 0,
    siguiente: siguiente ? siguiente.ftd : null,
    faltan: siguiente ? siguiente.ftd - efectivos : 0,
    // Lo que sobra pasa al mes siguiente como base. Se calcula siempre, pero
    // escribirlo es un acto explícito del cierre: lo que se pagó, se pagó.
    sobra: efectivos - (alcanzada ? alcanzada.ftd : 0),
  };
}

// Progreso hacia la META QUE EL AGENTE SE PUSO. Se mide SOLO con los FTD de
// este mes: la base NO cuenta.
//
// Es deliberado y no es lo mismo que la comisión. La base sí sirve para cobrar
// —para eso se acumula—, pero si además contara para la meta personal, alguien
// que llegó con 31 de base vería «meta cumplida» sin haber hecho nada este mes,
// y eso lo desactiva justo de lo que la meta pretende activarlo.
export function progresoMeta(periodo, ownerId) {
  const f = comisionFtd(periodo, ownerId);
  const m = metasDe(periodo, ownerId);
  // Sin meta propia se usa la siguiente de comisión, solo como referencia.
  const meta = m?.metaFtd || f.siguiente || 0;
  return {
    meta,
    hechos: f.reales,                                  // sin base, a propósito
    faltan: Math.max(0, meta - f.reales),
    cumplida: meta > 0 && f.reales >= meta,
    pct: meta ? Math.min(100, Math.round(f.reales / meta * 100)) : 0,
    pctCargados: meta ? Math.min(100, Math.round(f.cargados / meta * 100)) : 0,
    propia: !!m?.metaFtd,
  };
}

// Ritmo de la meta: cuánto toca HOY y cómo va el corte semanal.
//
// Cortes de 7 días desde el 1 (1–7, 8–14, 15–21) y el último 22–fin. Cada
// corte pide el ACUMULADO proporcional del mes hasta su último día, así que lo
// que falte en una semana pasa solo a la siguiente sin guardar nada.
//
// La meta de hoy reparte lo que falta para el corte entre los días que le
// quedan al bloque, en enteros y con peso por día (entre semana 1, sábado 0,6,
// domingo 0,4): un fin de semana rinde menos y pedirle lo mismo mentiría. Se
// mide con lo que había HASTA AYER para que no baje mientras se trabaja hoy.
// Los depósitos prometidos para hoy (leads pendientes) suben la meta de hoy si
// son más: son los FTD más probables del día. Se suman los FTD ya hechos hoy
// porque un pendiente que deposita deja de ser lead, y sin eso la meta bajaría
// justo al cumplirse una promesa.
//
// Los FTD reportados y aún sin cargar (`sinSubir`) también descuentan: el
// agente ya los hizo y la meta debe reflejarlo. Como no tienen fecha se tratan
// como hechos antes de hoy — así bajan la meta de hoy y suben lo que llevas en
// la semana, sin inflar los «hechos hoy». Si luego se cargan con fecha de un
// día anterior, solo cambian de casilla y nada se mueve.
const PESO_DIA = [0.4, 1, 1, 1, 1, 1, 0.6];   // domingo … sábado
export function ritmoMeta(periodo, ownerId) {
  const hoy = hoyISO();
  if (periodo !== hoy.slice(0, 7)) return null;
  const { meta } = progresoMeta(periodo, ownerId);
  if (!meta) return null;
  const { sinSubir } = comisionFtd(periodo, ownerId);

  const [y, m, d] = hoy.split("-").map(Number);
  const D = new Date(Date.UTC(y, m, 0)).getUTCDate();
  // Cuatro cortes: 1–7, 8–14, 15–21 y 22–fin. Los días sueltos del final (29,
  // 30, 31) se suman a la cuarta semana: un corte de 3 días no es un cierre.
  const ini = Math.min(Math.floor((d - 1) / 7), 3) * 7 + 1;
  const fin = ini === 22 ? D : ini + 6;
  const corteMeta = fin === D ? meta : Math.ceil(meta * fin / D);

  let hastaAyer = sinSubir, hoyHechos = 0, pendHoy = 0;
  for (const c of state.clientes) {
    if (c.owner_id !== ownerId) continue;
    // Cuenta las promesas de HOY: la de un lead (1er depósito) y la de un becado
    // pendiente de un 2º depósito en otro broker (promesa_broker). Ambas son un
    // FTD esperado hoy, así que las dos alimentan el ritmo de la meta.
    if (c.promesaEn && !(c.caidoEn && c.mem === "Lead") && (c.mem === "Lead" || c.promesaBroker) && fechaCO(new Date(c.promesaEn)) === hoy) pendHoy++;
    for (const f of Object.values(c.ftds || {})) {
      if (periodoDe(f) !== periodo) continue;
      const dia = Number(f.slice(8, 10));
      if (dia < d) hastaAyer++; else if (dia === d) hoyHechos++;
    }
  }

  // Reparto entero por mayor resto: la suma da exacto lo que falta.
  const falta = Math.max(0, corteMeta - hastaAyer);
  const pesos = [];
  for (let k = d; k <= fin; k++) pesos.push(PESO_DIA[new Date(Date.UTC(y, m - 1, k)).getUTCDay()]);
  const tot = pesos.reduce((a, b) => a + b, 0);
  const exactos = pesos.map(p => falta * p / tot);
  const reparto = exactos.map(Math.floor);
  let sobra = falta - reparto.reduce((a, b) => a + b, 0);
  exactos.map((x, i) => [x - reparto[i], i]).sort((a, b) => b[0] - a[0])
    .forEach(([, i]) => { if (sobra > 0) { reparto[i]++; sobra--; } });
  const metaHoy = Math.max(reparto[0] || 0, Math.min(pendHoy + hoyHechos, falta));

  const llevas = hastaAyer + hoyHechos;
  return {
    fija: meta / D,
    hoy: { hechos: hoyHechos, meta: metaHoy },
    corte: { dia: fin, meta: corteMeta, llevas, faltan: Math.max(0, corteMeta - llevas), dias: fin - d + 1 },
  };
}

// Metas que el agente se puso para el mes. El total NO se guarda: es el pago de
// la meta de FTD más la meta de comisión por ventas, y derivarlo evita que las
// tres cifras se contradigan.
export function metasDe(periodo, ownerId) {
  const m = state.metasAgente[`${ownerId}|${periodo}`];
  if (!m) return null;
  const pagoFtd = Number((state.metasFtd.find(x => x.ftd === m.meta_ftd) || {}).pago || 0);
  const metaVentas = Number(m.meta_ventas) || 0;
  return { metaFtd: m.meta_ftd, metaVentas, pagoFtd, total: pagoFtd + metaVentas };
}

// El mes anterior quedó sin cerrar? Es lo que dispara el ritual del día 1.
export function periodoSinCerrar(ownerId) {
  const hoy = hoyISO().slice(0, 7);
  const ant = periodoAntes(hoy);
  const fila = state.ftdBase[`${ownerId}|${ant}`];
  // Solo tiene sentido cerrar un mes en el que hubo actividad.
  const hubo = ftdDelMes(ant, ownerId) > 0 || (fila && fila.declarado != null);
  return hubo && !(fila && fila.cerrado) ? ant : null;
}

/* ---------- series de mensajes (invitación en serie y seguimiento de leads) ---------- */
// Cuánto tarda el worker, en promedio, en mandar un mensaje de un agente: la
// pausa al azar de 4–8 s más el envío. Solo sirve para ESTIMAR cuándo termina
// una ola; el orden real lo da `enviar_en`, que el worker respeta.
export const PASO_ENVIO = 7000;

// Cuándo sale la parte k (0 = el primer mensaje) de la persona i de una tanda
// de n. La usan la invitación en serie (seguimiento.js) y el seguimiento de
// leads (envioleads.js): `serie` = { modo, espera_min, partes: [...] }.
// El worker envía cada agente en orden de `enviar_en`, así que el orden de la
// serie se decide aquí:
//   · por usuario, pausa natural: A1 A2 A3 B1 B2 B3… (milisegundos de
//     diferencia solo para fijar el orden; el ritmo lo pone el worker);
//   · por mensaje, pausa natural: A1 B1 C1… A2 B2 C2…;
//   · por usuario con N minutos: cada persona recibe la parte siguiente N
//     minutos después de SU parte anterior (las personas arrancan escalonadas
//     al ritmo del worker, ~7 s);
//   · por usuario con N minutos y `escalona`: además cada persona ARRANCA N
//     minutos después de la anterior, así ni los saludos se juntan (el costo
//     es que la tanda entera tarda más);
//   · por mensaje con N minutos: la ola k arranca N minutos después de que se
//     estima que terminó la ola k-1 entera.
export function cuandoParte(serie, base, i, k, n) {
  if (!serie) return base;
  const espera = (serie.espera_min || 0) * 60000;
  const P = 1 + serie.partes.length;
  if (serie.modo === "mensaje") return espera ? base + k * (n * PASO_ENVIO + espera) + i : base + k * n + i;
  // Escalonar entre leads: el arranque de cada lead avanza `espera` igual que
  // sus partes. El `+ i` solo desempata el instante (lead i parte k y lead i+1
  // parte k-1 caen en el mismo minuto); el worker los manda igual con segundos
  // de diferencia, y la serie de cada lead sigue separada por `espera`.
  if (espera && serie.escalona) return base + (i + k) * espera + i;
  return espera ? base + i * PASO_ENVIO + k * espera + k : base + i * P + k;
}
