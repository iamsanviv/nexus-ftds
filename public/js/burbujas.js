// Editor de mensajes como conversación de WhatsApp. Nació para la invitación
// de una actividad (pedido de Sanviv, 10/11/2026) y desde el 11/11/2026 es el
// editor de TODOS los envíos en serie: masivo, invitación y seguimiento a
// leads. Los mensajes se ven en el orden en que le llegan a la persona y se
// reordenan arrastrando.
//
// Tres reglas que pidió Sanviv y que este archivo sostiene:
//   1. El orden de la lista es el orden de llegada, sea texto, imagen, video o
//      nota de voz.
//   2. Cada mensaje se mueve ENTERO: su imagen o su video viaja con él. La
//      imagen del catálogo deja de estar anclada al primer lugar: al mover ese
//      mensaje queda fijada a él.
//   3. La nota de voz es un mensaje propio, sin texto (WhatsApp no le pone pie
//      a una nota de voz). Texto antes o después = otro mensaje.
//
// No guarda nada propio: es una vista sobre el estado que ya existía (mensaje 1
// + arreglo de los mensajes 2..4). Así el guardado, la programación y la base
// no cambian; `cfg` dice de dónde leer y dónde escribir.
import Sortable from "https://esm.sh/sortablejs@1.15.3";
import { $, esc, toast, ACCEPT_ADJUNTO, validarAdjunto, mensajeErrorAdjunto } from "./state.js";
import { subirImagenMensaje, subirAudioMensaje } from "./data.js";
import { formatoWa } from "./formatowa.js";
import { iniciarGrabacion, puedeGrabar, fmtSeg, esAudioUrl } from "./grabadora.js";

const MAX_MENSAJES = 4;
const esVideo = u => /\.(mp4|mov)(\?|$)/i.test(u || "");
// Vista previa de las notas de voz: se reproducen desde una copia en memoria
// (objectURL), no desde la URL del Storage. El reproductor del iPhone se queda
// cargando con el webm que graba el navegador cuando llega por red (no trae
// duración), aunque el archivo esté bien y se envíe bien. Desde memoria suena,
// que es como lo hacía el grabador viejo del masivo. Clave: URL remota.
const copiasAudio = new Map();   // url → objectURL | null (bajando)
function hidratarAudios(raiz) {
  raiz.querySelectorAll("audio[data-url]").forEach(a => {
    const url = a.dataset.url;
    if (copiasAudio.has(url)) return;
    copiasAudio.set(url, null);
    const poner = src => document.querySelectorAll("audio[data-url]")
      .forEach(x => { if (x.dataset.url === url) x.src = src; });
    fetch(url).then(r => r.ok ? r.blob() : Promise.reject(new Error(r.status)))
      .then(bl => { const o = URL.createObjectURL(bl); copiasAudio.set(url, o); poner(o); })
      // Sin copia (sin red, archivo borrado): al menos se intenta la remota.
      .catch(() => { copiasAudio.delete(url); raiz.querySelectorAll("audio[data-url]").forEach(x => { if (x.dataset.url === url && !x.src) x.src = url; }); });
  });
}

// Guion de la nota de voz: queda guardado en este navegador para la próxima.
// Existe porque en el celular salir a otra app (p. ej. WhatsApp, a leer el
// guion) le quita el micrófono a la página y la nota queda en silencio.
const GUION_KEY = "nexus_guion_voz";
const guion = () => { try { return localStorage.getItem(GUION_KEY) || ""; } catch { return ""; } };
const ponerGuion = t => { try { t ? localStorage.setItem(GUION_KEY, t) : localStorage.removeItem(GUION_KEY); } catch {} };

const AYUDA_DEF = `Etiquetas: <code>{nombre}</code> <code>{actividad}</code> <code>{hora}</code> <code>{zona}</code>.
  Variantes al azar con <code>{hola|buenas|qué más}</code>.`;

// cfg:
//   leer() → { texto, media, partes, textoFb, etiquetaFb, mediaFb,
//              etiquetaMediaFb, sinTexto, sinMedia }
//     texto/media: lo propio del mensaje 1. Con respaldo (*Fb), vacío = se usa
//       el respaldo, salvo que `sinTexto` / `sinMedia` digan que va sin él.
//     partes: el arreglo VIVO de los mensajes 2..4 ([{ texto, media }]).
//   previa(txt)          → texto con datos de ejemplo
//   setTexto(txt|null)   → texto propio del mensaje 1 (null = sin texto propio)
//   setMedia(url|null)   → adjunto propio del mensaje 1
//   setPartes(arr)       → reemplaza los mensajes 2..4
//   setFlags({ sinTexto, sinMedia })  → SOLO donde el mensaje 1 tiene respaldo
//     (invitación): que el primero vaya sin la plantilla o sin la imagen
//     heredada. Su presencia es lo que le dice al editor que hay respaldos.
//   cambio()             → avisar a quien dependa (botones, conteos, hitos)
//   ayuda                → HTML de ayuda bajo el texto (etiquetas válidas ahí)
//   privada              → SOLO en el formulario de la actividad: quién puede
//     enviar cada nota de voz. { mostrar() → ¿se ofrece? (actividad Global o
//     de equipo), es(url) → ¿solo el dueño?, poner(url, bool) }.
//   conNombre            → SOLO en el Masivo: la nota de voz que sale con el
//     nombre de cada persona al inicio. { mostrar(), es(url), poner(url, bool) }.
//   bloqueado(url)       → SOLO al programar una ajena: esa nota de voz es
//     «solo» de quien creó la actividad. Se ve y se escucha, pero no sale.
//   alGrabar(url, vieja) → tras guardar una nota de voz nueva (`vieja` = la
//     que reemplazó, si había).
export function crearBurbujas(contId, cfg) {
  const b = { editando: -1, eligiendo: false, grab: null, sortable: null };
  const cont = () => $(contId);
  const conRespaldo = () => typeof cfg.setFlags === "function";

  // Lista uniforme. `textoEf` / `mediaEf` es lo que de verdad sale; `hereda*`
  // marca que viene del respaldo y no de algo escrito para este mensaje.
  const items = () => {
    const d = cfg.leer();
    const propio = (d.texto || "").trim() ? d.texto : "";
    const heredaTexto = !propio && !d.sinTexto && !!d.textoFb;
    const heredaMedia = !d.media && !d.sinMedia && !!d.mediaFb;
    return [
      { principal: true, heredaTexto, heredaMedia,
        textoEf: propio || (heredaTexto ? d.textoFb : ""),
        mediaEf: d.media || (heredaMedia ? d.mediaFb : null),
        etiquetaFb: d.etiquetaFb, etiquetaMediaFb: d.etiquetaMediaFb,
        hayMediaFb: !!d.mediaFb, sinMedia: !!d.sinMedia, sinTexto: !!d.sinTexto },
      ...d.partes.map((x, i) => ({ parte: i, textoEf: x.texto || "", mediaEf: x.media || null })),
    ];
  };

  // Escribe la lista entera de vuelta. El primero pasa a ser «el mensaje 1»;
  // los demás quedan con lo que mostraban, texto e imagen incluidos: así es
  // como la imagen heredada viaja con su mensaje en vez de quedarse arriba.
  function guardar(its) {
    const p = its[0];
    if (conRespaldo()) {
      const hT = !!p.principal && p.heredaTexto, hM = !!p.principal && p.heredaMedia;
      const txt = hT ? null : ((p.textoEf || "").trim() ? p.textoEf : null);
      const med = hM ? null : (p.mediaEf || null);
      const d = cfg.leer();
      cfg.setTexto(txt);
      cfg.setMedia(med);
      // La marca solo significa algo si hay un respaldo que evitar.
      cfg.setFlags({ sinTexto: !hT && !txt && !!d.textoFb, sinMedia: !hM && !med && !!d.mediaFb });
    } else {
      cfg.setTexto(p.textoEf || "");
      cfg.setMedia(p.mediaEf || null);
    }
    cfg.setPartes(its.slice(1).map(x => ({ texto: x.textoEf || "", media: x.mediaEf || null })));
  }
  const vacio = it => !(it.textoEf || "").trim() && !it.mediaEf;

  const mediaHTML = (url, cls) => !url ? ""
    : esAudioUrl(url) ? `<audio class="caudio" data-url="${esc(url)}"${copiasAudio.get(url) ? ` src="${esc(copiasAudio.get(url))}"` : ""} controls preload="metadata"></audio>`
    : esVideo(url) ? `<video class="${cls}" src="${esc(url)}" muted playsinline></video>`
    : `<img class="${cls}" src="${esc(url)}" alt="">`;
  const tipoDe = it => esAudioUrl(it.mediaEf) ? "Nota de voz"
    : esVideo(it.mediaEf) ? ((it.textoEf || "").trim() ? "Texto + video" : "Video")
    : it.mediaEf ? ((it.textoEf || "").trim() ? "Texto + imagen" : "Imagen") : "Texto";

  // Nota de voz de quien creó la actividad que este agente no puede enviar.
  const bloq = it => !!it.mediaEf && esAudioUrl(it.mediaEf) && !!cfg.bloqueado?.(it.mediaEf);
  // El número es el orden en que llega: lo bloqueado no llega, no cuenta.
  const numeros = its => { let k = 0; return its.map(it => bloq(it) ? 0 : ++k); };
  const chipPrivada = it => !esAudioUrl(it.mediaEf) || !cfg.privada?.mostrar() ? ""
    : cfg.privada.es(it.mediaEf) ? `<span class="cpriv solo" title="Solo tú la envías">🔒 Solo yo</span>`
    : `<span class="cpriv" title="La envía todo el que programe esta actividad">👥 Todos</span>`;
  const chipNombre = it => esAudioUrl(it.mediaEf) && cfg.conNombre?.mostrar() && cfg.conNombre.es(it.mediaEf)
    ? `<span class="cpriv solo" title="Cada persona la recibe con su nombre al inicio">🔤 Con nombre</span>` : "";

  function burbujaBloqueada(it, i, quieta) {
    return `<div class="cbub bloq" data-i="${i}">
      <button type="button" class="cmover" aria-label="Arrastrar para cambiar el orden" title="Mantén presionado y arrastra">⠿</button>
      <div class="ccuerpo">
        ${mediaHTML(it.mediaEf, "cmedia")}
        <div class="cbloq"><span title="Quien creó la actividad no compartió esta nota de voz: tu invitación sale sin ella">🔒 No se envía</span>
          ${quieta ? "" : `<button type="button" class="cmine" data-mivoz="${i}">🎤 Usar mi voz</button>`}</div>
      </div>
    </div>`;
  }

  function burbujaVista(it, i, quieta, num) {
    if (bloq(it)) return burbujaBloqueada(it, i, quieta);
    const origen = !it.principal ? ""
      : [it.heredaTexto ? it.etiquetaFb : "", it.heredaMedia ? it.etiquetaMediaFb : ""].filter(Boolean).join(" · ");
    const txt = (it.textoEf || "").trim();
    return `<div class="cbub" data-i="${i}">
      <button type="button" class="cmover" aria-label="Arrastrar para cambiar el orden" title="Mantén presionado y arrastra">⠿</button>
      <div class="ccuerpo">
        ${mediaHTML(it.mediaEf, "cmedia")}
        ${txt ? `<div class="ctxt">${formatoWa(cfg.previa(it.textoEf))}</div>` : ""}
        ${vacio(it) ? `<div class="ctxt vacio">Mensaje vacío</div>` : ""}
        <div class="cmeta"><span><b>${num}</b> · ${tipoDe(it)}${origen ? " · " + esc(origen) : ""}${chipPrivada(it)}${chipNombre(it)}</span>
          ${quieta ? "" : `<button type="button" class="ced" data-ed="${i}">✎ Editar</button>`}</div>
      </div>
    </div>`;
  }

  function edicionTexto(it, i, n) {
    const propia = it.mediaEf && !it.heredaMedia;
    return `<div class="cbub edit" data-i="${i}">
      <div class="cedhd"><span class="cnum">${i + 1}</span><b>Editando mensaje ${i + 1}</b>
        ${n > 1 ? `<button type="button" class="tbtn cquitar" data-quitar style="color:var(--bad)">Quitar mensaje</button>` : ""}</div>
      <textarea rows="4" data-txt maxlength="4000" placeholder="Escribe el mensaje…">${esc(it.textoEf || "")}</textarea>
      <div class="msgshelp">${cfg.ayuda || AYUDA_DEF}</div>
      ${it.principal && !it.heredaTexto && it.etiquetaFb && (it.textoEf || "").trim()
        ? `<button type="button" class="tbtn" data-fb>↺ Volver a ${esc(it.etiquetaFb)}</button>` : ""}
      <div class="cadj">
        ${mediaHTML(it.mediaEf, "cthumb")}
        <div class="cadjtxt">${propia ? (esVideo(it.mediaEf) ? "Video de este mensaje" : "Imagen de este mensaje")
          : it.heredaMedia ? esc(it.etiquetaMediaFb) + " · se mueve con este mensaje"
          : "Sin imagen ni video"}<span class="imgestado" data-est></span></div>
        <input type="file" data-file accept="${ACCEPT_ADJUNTO}" class="hidden">
        <button type="button" class="tbtn" data-pick>${it.mediaEf ? "Cambiar" : "＋ Imagen o video"}</button>
        ${!propia ? `<button type="button" class="tbtn" data-avoz>🎤 Nota de voz</button>` : ""}
        ${it.mediaEf ? `<button type="button" class="tbtn" data-delmedia style="color:var(--bad)">Quitar</button>` : ""}
        ${it.principal && it.sinMedia && it.hayMediaFb && !it.mediaEf
          ? `<button type="button" class="tbtn" data-fbmedia>↺ Usar ${esc(it.etiquetaMediaFb)}</button>` : ""}
      </div>
      <div class="clisto"><button type="button" class="tbtn" data-listo>Listo</button></div>
    </div>`;
  }

  function edicionVoz(it, i, n) {
    return `<div class="cbub edit" data-i="${i}">
      <div class="cedhd"><span class="cnum">${i + 1}</span><b>Nota de voz · mensaje ${i + 1}</b>
        ${n > 1 ? `<button type="button" class="tbtn cquitar" data-quitar style="color:var(--bad)">Quitar mensaje</button>` : ""}</div>
      ${mediaHTML(it.mediaEf, "")}
      ${cfg.privada?.mostrar() ? `<div class="cquien">
        <span class="serielbl">¿Quién la puede enviar?</span>
        <div class="tipoact" role="group" aria-label="Quién puede enviar esta nota de voz">
          <button type="button" data-priv="0" class="${cfg.privada.es(it.mediaEf) ? "" : "on"}">👥 Todos</button>
          <button type="button" data-priv="1" class="${cfg.privada.es(it.mediaEf) ? "on" : ""}">🔒 Solo yo</button>
        </div>
      </div>` : ""}
      ${cfg.conNombre?.mostrar() ? `<div class="cquien">
        <span class="serielbl">¿Con el nombre de cada persona al inicio?</span>
        <div class="tipoact" role="group" aria-label="Nota de voz con nombre">
          <button type="button" data-connom="0" class="${cfg.conNombre.es(it.mediaEf) ? "" : "on"}">Igual para todos</button>
          <button type="button" data-connom="1" class="${cfg.conNombre.es(it.mediaEf) ? "on" : ""}">🔤 Con nombre</button>
        </div>
      </div>` : ""}
      <div class="msgshelp">Una nota de voz no lleva texto. Si quieres escribir algo antes o después, agrégalo como otro mensaje y arrástralo.</div>
      <div class="clisto">
        <button type="button" class="tbtn" data-regrabar>🎤 Volver a grabar</button>
        <button type="button" class="tbtn" data-listo>Listo</button>
      </div>
    </div>`;
  }

  function burbujaGrabando(i) {
    const g = b.grab;
    return `<div class="cbub edit" data-grab>
      <div class="cedhd"><span class="cnum">${i + 1}</span><b>Nota de voz · mensaje ${i + 1}</b></div>
      ${g.subiendo ? `<div class="cgrab"><span class="imgestado">Subiendo nota de voz…</span></div>`
        : `<div class="cgrab">
            <span class="recdot${g.pausada ? " quieta" : ""}"></span>
            <span class="audtimer" data-timer>${fmtSeg(g.seg)}</span>
            <span class="cgrabest" data-recest>${g.pausada ? "En pausa" : "Grabando…"}</span>
          </div>
          <details class="cguion"${guion() ? " open" : ""}>
            <summary>📝 Guion para leer mientras grabas</summary>
            <textarea data-guion rows="8" placeholder="Pega aquí lo que vas a decir. Si tienes que salir a copiarlo, primero toca ⏸ Pausar: salir de la pantalla mientras grabas corta el micrófono.">${esc(guion())}</textarea>
          </details>
          <div class="clisto">
            <button type="button" class="tbtn" data-recpausa>${g.pausada ? "▶ Reanudar" : "⏸ Pausar"}</button>
            <button type="button" class="tbtn" data-recno style="color:var(--bad)">✕ Descartar</button>
            <button type="button" class="tbtn" data-recok>✔ Listo</button>
          </div>`}
    </div>`;
  }

  function pintar() {
    const el = cont();
    if (!el) return;
    const its = items();
    if (b.editando >= its.length) b.editando = -1;
    const g = b.grab;
    // Un envío nuevo arranca con un único mensaje en blanco: se abre ya en
    // edición, en vez de mostrar una burbuja «vacía» que hay que tocar primero.
    if (!g && b.editando < 0 && !b.eligiendo && its.length === 1 && vacio(its[0])) b.editando = 0;
    // Lo bloqueado no se edita (no hay nada propio que cambiarle): solo se
    // reemplaza con «Usar mi voz».
    if (b.editando >= 0 && bloq(its[b.editando])) b.editando = -1;
    const nums = numeros(its);
    const cuerpo = its.map((it, i) =>
      g && g.i === i ? burbujaGrabando(i)
      : (!g && i === b.editando) ? (esAudioUrl(it.mediaEf) ? edicionVoz(it, i, its.length) : edicionTexto(it, i, its.length))
      : burbujaVista(it, i, !!g, nums[i])).join("")
      + (g && g.i === its.length ? burbujaGrabando(its.length) : "");
    const cabe = its.length < MAX_MENSAJES && !g;
    el.innerHTML = `<div class="cchat">${cuerpo}</div>
      ${cabe && b.eligiendo ? `<div class="celige">
          <button type="button" data-nuevo="texto"><b>Texto</b><span>con imagen o video opcional</span></button>
          <button type="button" data-nuevo="voz"><b>🎤 Nota de voz</b><span>la grabas aquí mismo</span></button>
        </div>` : ""}
      ${cabe && !b.eligiendo ? `<button type="button" class="caddmsg">＋ Agregar mensaje</button>` : ""}
      ${its.length > 1 ? `<div class="msgshelp cayuda">Mantén presionado <b>⠿</b> y arrastra para cambiar el orden: lo de arriba llega primero.</div>` : ""}`;
    cablear(el, its);
    hidratarAudios(el);
  }

  function mover(de, a) {
    const its = items();
    const [m] = its.splice(de, 1);
    its.splice(a, 0, m);
    guardar(its);
    pintar();
    cfg.cambio?.();
  }

  function quitar(i) {
    const its = items();
    if (its.length < 2) return;
    its.splice(i, 1);
    guardar(its);
    b.editando = -1;
    pintar();
    cfg.cambio?.();
  }

  // Empieza a grabar el mensaje `i` (uno nuevo si i === cantidad actual).
  async function grabar(i) {
    if (b.grab) return;
    if (!puedeGrabar()) { toast("⚠ Este navegador no soporta grabar audio"); return; }
    b.eligiendo = false; b.editando = -1;
    const g = b.grab = { i, seg: 0, pausada: false, subiendo: false, ctl: null };
    pintar();
    try {
      g.ctl = await iniciarGrabacion((seg, pausada) => {
        g.seg = seg;
        const cambio = g.pausada !== pausada;
        g.pausada = pausada;
        // El segundero no repinta todo: perdería el foco de los botones.
        if (cambio) return pintar();
        const t = cont()?.querySelector("[data-timer]");
        if (t) t.textContent = fmtSeg(seg);
      }, motivo => {
        // El micrófono se cayó solo: nada que guardar, y no dejar el segundero
        // «grabando» encima de una grabación muerta.
        if (b.grab !== g) return;
        b.grab = null; pintar();
        toast("⚠ " + motivo);
      });
      // Si la cerraron (reset) mientras el navegador pedía el micrófono.
      if (b.grab !== g) g.ctl.descartar();
    } catch (err) {
      if (b.grab === g) { b.grab = null; pintar(); }
      toast("⚠ " + err.message);
    }
  }

  async function terminarGrabacion(guardarla) {
    const g = b.grab;
    if (!g || !g.ctl || g.subiendo || g.cerrando) return;
    if (!guardarla) { await g.ctl.descartar(); b.grab = null; return pintar(); }
    let r;
    // Terminar ahora mide el audio (decodifica): un segundo toque a «Listo»
    // en ese rato no debe subirlo dos veces.
    g.cerrando = true;
    try { r = await g.ctl.terminar(); }
    catch (err) {
      if (b.grab === g) { b.grab = null; pintar(); }
      return toast("⚠ " + err.message);
    }
    if (b.grab !== g) return;
    if (!r) { b.grab = null; toast("No quedó nada grabado"); return pintar(); }
    g.subiendo = true; pintar();
    try {
      const url = await subirAudioMensaje(r.blob, r.ext);
      // La vista previa usa lo recién grabado, sin volver a bajarlo.
      copiasAudio.set(url, URL.createObjectURL(r.blob));
      if (b.grab !== g) return;
      const its = items();
      const voz = { textoEf: "", mediaEf: url };
      const vieja = g.i < its.length ? its[g.i].mediaEf : null;
      if (g.i < its.length) its[g.i] = voz; else its.push(voz);
      guardar(its);
      cfg.alGrabar?.(url, esAudioUrl(vieja) ? vieja : null);
    } catch (err) {
      toast("⚠ No se pudo subir la nota de voz: " + mensajeErrorAdjunto(err));
    }
    if (b.grab === g) b.grab = null;
    pintar();
    cfg.cambio?.();
  }

  function cablear(el, its) {
    const lista = el.querySelector(".cchat");
    b.sortable?.destroy();
    b.sortable = Sortable.create(lista, {
      handle: ".cmover", animation: 150, ghostClass: "sortable-ghost", chosenClass: "sortable-chosen",
      // Con un mensaje abierto o grabando no se arrastra: el orden cambiaría
      // debajo de lo que se está haciendo.
      disabled: b.editando >= 0 || !!b.grab || its.length < 2,
      delay: 120, delayOnTouchOnly: true,
      onEnd: ev => { if (ev.oldIndex !== ev.newIndex) mover(ev.oldIndex, ev.newIndex); },
    });
    el.querySelectorAll("[data-mivoz]").forEach(x => x.onclick = () => grabar(+x.dataset.mivoz));
    el.querySelectorAll("[data-ed]").forEach(x => x.onclick = () => {
      b.editando = +x.dataset.ed; b.eligiendo = false; pintar(); enfocar();
    });
    el.querySelector(".caddmsg")?.addEventListener("click", () => { b.eligiendo = true; b.editando = -1; pintar(); });
    el.querySelectorAll("[data-nuevo]").forEach(x => x.onclick = () => {
      if (x.dataset.nuevo === "voz") return grabar(its.length);
      const d = cfg.leer();
      cfg.setPartes([...d.partes.map(p => ({ ...p })), { texto: "", media: null }]);
      b.eligiendo = false; b.editando = its.length;
      pintar(); enfocar();
      cfg.cambio?.();
    });

    if (b.grab) {
      const uno = (sel, fn) => { const e = el.querySelector(sel); if (e) e.onclick = fn; };
      uno("[data-recpausa]", () => {
        if (b.grab?.ctl?.alternarPausa() === false) toast("El micrófono todavía no vuelve. Espera un segundo y toca Reanudar.");
      });
      uno("[data-recok]", () => terminarGrabacion(true));
      uno("[data-recno]", () => terminarGrabacion(false));
      const gt = el.querySelector("[data-guion]");
      if (gt) gt.oninput = () => ponerGuion(gt.value);
      return;
    }

    const ed = el.querySelector(".cbub.edit");
    if (!ed) return;
    const i = +ed.dataset.i, it = its[i];
    const txt = ed.querySelector("[data-txt]");
    // Escribir no repinta: perdería el foco. Vaciar el mensaje 1 lo devuelve a
    // su respaldo (la plantilla), salvo que ya viniera marcado «sin texto».
    if (txt) txt.oninput = () => {
      if (it.principal) {
        const hay = !!txt.value.trim();
        cfg.setTexto(hay ? txt.value : (conRespaldo() ? null : ""));
        if (conRespaldo()) cfg.setFlags({ sinTexto: hay ? false : it.sinTexto, sinMedia: cfg.leer().sinMedia });
      } else { const d = cfg.leer(); d.partes[it.parte].texto = txt.value; }
      cfg.cambio?.();
    };
    ed.querySelector("[data-listo]").onclick = () => {
      // Un mensaje sin texto ni adjunto no es un mensaje: el que no es el
      // primero se quita; el primero, donde hay respaldo, vuelve a él.
      const ahora = items();
      if (vacio(ahora[i])) {
        if (i > 0) return quitar(i);
        if (conRespaldo()) cfg.setFlags({ sinTexto: false, sinMedia: cfg.leer().sinMedia });
      }
      b.editando = -1; pintar(); cfg.cambio?.();
    };
    ed.querySelector("[data-fb]")?.addEventListener("click", () => {
      cfg.setTexto(null);
      cfg.setFlags?.({ sinTexto: false, sinMedia: cfg.leer().sinMedia });
      pintar(); cfg.cambio?.();
    });
    ed.querySelector("[data-fbmedia]")?.addEventListener("click", () => {
      cfg.setFlags({ sinTexto: cfg.leer().sinTexto, sinMedia: false });
      pintar(); cfg.cambio?.();
    });
    ed.querySelector("[data-quitar]")?.addEventListener("click", () => quitar(i));
    ed.querySelector("[data-regrabar]")?.addEventListener("click", () => grabar(i));
    ed.querySelectorAll("[data-connom]").forEach(x => x.onclick = () => {
      cfg.conNombre.poner(it.mediaEf, x.dataset.connom === "1");
      pintar(); cfg.cambio?.();
    });
    ed.querySelectorAll("[data-priv]").forEach(x => x.onclick = () => {
      cfg.privada.poner(it.mediaEf, x.dataset.priv === "1");
      pintar(); cfg.cambio?.();
    });
    // Convertir ESTE mensaje en nota de voz, sin tener que agregar otro y
    // borrar este (pedido de Sanviv: sobre todo para el primero). Una nota de
    // voz no lleva texto: si ya había uno escrito a mano, se avisa antes.
    ed.querySelector("[data-avoz]")?.addEventListener("click", () => {
      const a = items()[i];
      const escrito = (a.textoEf || "").trim() && !a.heredaTexto;
      if (escrito && !confirm("La nota de voz reemplaza el texto de este mensaje. Si quieres conservarlo, agrégala como otro mensaje.\n\n¿Reemplazar?")) return;
      grabar(i);
    });
    const file = ed.querySelector("[data-file]"), est = ed.querySelector("[data-est]");
    if (!file) return;
    ed.querySelector("[data-pick]").onclick = () => file.click();
    ed.querySelector("[data-delmedia]")?.addEventListener("click", () => ponerMedia(it, null));
    file.onchange = async () => {
      const f = file.files[0]; if (!f) return;
      const v = validarAdjunto(f);
      if (!v.ok) { est.textContent = " ⚠ " + v.error; file.value = ""; return; }
      est.textContent = v.esVideo ? " · Subiendo video…" : " · Subiendo…";
      try { ponerMedia(it, await subirImagenMensaje(f)); }
      catch (err) { est.textContent = " ⚠ " + mensajeErrorAdjunto(err); file.value = ""; }
    };
  }

  // Poner o quitar el adjunto de un mensaje. Quitárselo al primero, cuando lo
  // que se ve es la imagen heredada, es decir «este va sin imagen».
  function ponerMedia(it, url) {
    if (it.principal) {
      const d = cfg.leer();
      cfg.setMedia(url);
      if (conRespaldo()) cfg.setFlags({ sinTexto: d.sinTexto, sinMedia: !url && !!d.mediaFb });
    } else {
      const d = cfg.leer();
      cfg.setPartes(d.partes.map((x, k) => k === it.parte ? { ...x, media: url } : { ...x }));
    }
    pintar(); cfg.cambio?.();
  }

  function enfocar() {
    const t = cont()?.querySelector(".cbub.edit [data-txt]");
    if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
  }

  b.pintar = pintar;
  b.grabando = () => !!b.grab;
  // Al cambiar de actividad, abrir otro formulario o cerrar el panel, nada
  // queda abierto ni grabando.
  b.reset = () => {
    const g = b.grab;
    b.grab = null; b.editando = -1; b.eligiendo = false;
    g?.ctl?.descartar();
    pintar();
  };
  return b;
}
