// Versiones del seguimiento de una actividad (pedido de Sanviv, 09/12/2026):
// «👥 Para todos / 🔒 Solo para mí» y grupos por nivel (Beca, Lead, VIP,
// Platino, Oro). Tabla `seguimiento_versiones` (sql/2026-12-09_88).
//
// Una versión guarda SOLO lo que se escribió para ella. Lo demás se hereda,
// mensaje por mensaje, en este orden (decisión de Sanviv: si el agente tiene
// el suyo, gana el suyo):
//   propia del grupo → propia General → todos del grupo → todos General
// y, si nadie escribió nada, lo de siempre: la invitación de la actividad y
// las plantillas de «✎ Mensajes» de quien envía.
//
// La invitación General «para todos» sigue en `actividades` y la propia
// General de quien no es dueño en `invitaciones_agente`: este módulo no las
// guarda, solo las recibe como respaldo (`base`).
import { SB } from "./supabase.js";
import { $, esc, toast } from "./state.js";
import { formatoWa } from "./formatowa.js";
import { crearBurbujas } from "./burbujas.js";

export const NIVELES = ["Beca", "Lead", "VIP", "Platino", "Oro"];
// Mensajes que se pueden separar. La invitación va entera (mensaje 1, su
// imagen y los mensajes 2..4): son una sola cosa para quien la recibe.
export const RECS = ["rec_60", "rec_15", "enlace", "confirmacion"];
export const CLAVES = ["invitacion", ...RECS];
export const NOMBRE_CLAVE = { invitacion: "Invitación", rec_60: "Recordatorio 1 hora",
  rec_15: "Recordatorio 15 minutos", enlace: "Enlace", confirmacion: "Confirmación" };
const SEP = { rec_60: "1 hora antes", rec_15: "15 minutos antes", enlace: "A la hora de inicio",
  confirmacion: "10 minutos después" };

export const claveNiv = nv => [...(nv || [])].sort().join("·");
export const nombreGrupo = nv => !nv?.length ? "General" : NIVELES.filter(n => nv.includes(n)).join(" · ");
const DOT = { Beca: "beca", Lead: "lead", VIP: "vip", Platino: "plat", Oro: "oro" };
const puntos = nv => `<span class="vdots">${NIVELES.filter(n => nv.includes(n))
  .map(n => `<i class="vdt v-${DOT[n]}"></i>`).join("")}</span>`;

// ---------- almacén (una actividad) ----------
export function crearAlmacen() {
  const al = { actividadId: null, yo: null, filas: [], borrar: [], sucio: false };

  al.cargar = async (actividadId, yo) => {
    al.actividadId = actividadId; al.yo = yo; al.filas = []; al.borrar = []; al.sucio = false;
    if (!actividadId) return;
    const { data, error } = await SB.from("seguimiento_versiones")
      .select("id, owner_id, alcance, niveles, data, cambios").eq("actividad_id", actividadId);
    // Sin la tabla (aún no aplicada) o sin red: se sigue con lo de siempre.
    if (error) { console.warn("versiones:", error.message); return; }
    al.filas = (data || []).map(f => ({ ...f, niveles: [...(f.niveles || [])].sort() }));
  };
  al.vaciar = yo => { al.actividadId = null; al.yo = yo; al.filas = []; al.borrar = []; al.sucio = false; };

  // 'todos' = la del dueño de la actividad (la única que existe con ese
  // alcance); 'propia' = la mía.
  al.fila = (alcance, nv) => al.filas.find(f => f.alcance === alcance
    && (alcance === "todos" || f.owner_id === al.yo) && claveNiv(f.niveles) === claveNiv(nv));
  al.grupoDe = (alcance, nivel) => al.filas.find(f => f.alcance === alcance
    && (alcance === "todos" || f.owner_id === al.yo) && f.niveles.includes(nivel));

  // Grupos que se muestran: los de todos y los propios, sin repetir.
  al.grupos = () => {
    const vistos = new Map();
    for (const f of al.filas) {
      if (!f.niveles.length) continue;
      if (f.alcance === "propia" && f.owner_id !== al.yo) continue;
      vistos.set(claveNiv(f.niveles), f.niveles);
    }
    return [...vistos.values()].sort((a, b) => NIVELES.indexOf(a[0]) - NIVELES.indexOf(b[0]));
  };

  const asegurar = (alcance, nv) => {
    let f = al.fila(alcance, nv);
    if (!f) { f = { id: null, owner_id: al.yo, alcance, niveles: [...nv].sort(), data: {}, cambios: {} }; al.filas.push(f); }
    return f;
  };
  al.valor = (alcance, nv, k) => al.fila(alcance, nv)?.data?.[k];
  al.poner = (alcance, nv, k, v) => {
    const f = asegurar(alcance, nv);
    if (v === undefined || v === null) { delete f.data[k]; delete f.cambios[k]; }
    else { f.data[k] = v; f.cambios[k] = new Date().toISOString(); }
    f.sucio = true; al.sucio = true;
  };
  // «Dejar el mío»: el aviso de cambio se apaga sin tocar el texto.
  al.confirmar = (alcance, nv, k) => {
    const f = al.fila(alcance, nv); if (!f) return;
    f.cambios[k] = new Date().toISOString(); f.sucio = true; al.sucio = true;
  };
  al.crearGrupo = (alcance, nv) => { asegurar(alcance, nv).sucio = true; al.sucio = true; };
  al.quitarGrupo = (alcance, nv) => {
    const f = al.fila(alcance, nv); if (!f) return;
    if (f.id) al.borrar.push(f.id);
    al.filas = al.filas.filter(x => x !== f); al.sucio = true;
  };
  al.cambiarNiveles = (alcance, viejo, nuevo) => {
    const f = al.fila(alcance, viejo); if (!f) return;
    f.niveles = [...nuevo].sort(); f.sucio = true; al.sucio = true;
  };

  // Guarda lo que cambió. `actividadId` hace falta al crear una actividad
  // (las versiones se arman antes de que exista).
  al.guardar = async (actividadId = al.actividadId) => {
    if (!al.sucio || !actividadId) return true;
    al.actividadId = actividadId;
    if (al.borrar.length) {
      const { error } = await SB.from("seguimiento_versiones").delete().in("id", al.borrar);
      if (error) { toast("⚠ No se pudo quitar el grupo: " + error.message); return false; }
      al.borrar = [];
    }
    for (const f of al.filas.filter(x => x.sucio && x.owner_id === al.yo)) {
      const vacia = !Object.keys(f.data).length && !f.niveles.length;
      if (vacia) {
        if (f.id) await SB.from("seguimiento_versiones").delete().eq("id", f.id);
        al.filas = al.filas.filter(x => x !== f);
        continue;
      }
      const row = { actividad_id: actividadId, owner_id: f.owner_id, alcance: f.alcance,
        niveles: f.niveles, data: f.data, cambios: f.cambios };
      const q = f.id
        ? SB.from("seguimiento_versiones").update(row).eq("id", f.id).select("id").single()
        : SB.from("seguimiento_versiones").insert(row).select("id").single();
      const { data, error } = await q;
      if (error) {
        toast(error.message.includes("NIVEL_EN_OTRO_GRUPO")
          ? "⚠ Un nivel quedó en dos grupos; revisa los grupos"
          : "⚠ No se pudo guardar el seguimiento: " + error.message);
        return false;
      }
      f.id = data.id; f.sucio = false;
    }
    al.sucio = false;
    return true;
  };

  // Cadena de herencia para un nivel. `alcances` dice qué capas mira quien
  // pregunta: el que envía mira propia y todos; el editor de «Para todos»
  // solo todos. Devuelve { v, de } con de ∈ propiaGrupo|propiaGeneral|
  // todosGrupo|todosGeneral, o null si nadie escribió nada.
  al.resolver = (nivel, k, { alcances = ["propia", "todos"], invPropiaGeneral = null } = {}) => {
    for (const a of ["propia", "todos"]) {
      if (!alcances.includes(a)) continue;
      const g = nivel ? al.grupoDe(a, nivel) : null;
      if (g && g.data[k] != null) return { v: g.data[k], de: a + "Grupo", niveles: g.niveles };
      // La propia General de la invitación de quien no es dueño vive en
      // invitaciones_agente: quien llama dice si existe.
      if (a === "propia" && k === "invitacion" && invPropiaGeneral) return { v: invPropiaGeneral, de: "propiaGeneral", niveles: [] };
      const gen = al.fila(a, []);
      if (gen && gen.data[k] != null) return { v: gen.data[k], de: a + "General", niveles: [] };
    }
    return null;
  };

  // Mensajes propios que el dueño cambió después «para todos» (mismo grupo).
  al.avisos = () => {
    const out = [];
    for (const f of al.filas) {
      if (f.alcance !== "propia" || f.owner_id !== al.yo) continue;
      const t = al.fila("todos", f.niveles);
      if (!t) continue;
      for (const k of Object.keys(f.data)) {
        if (t.data[k] == null || !t.cambios[k]) continue;
        if (!f.cambios[k] || t.cambios[k] > f.cambios[k]) out.push({ niveles: f.niveles, k, suyo: t.data[k] });
      }
    }
    return out;
  };
  return al;
}

// ---------- editor ----------
// Pinta los chips y, para el grupo elegido, la invitación (si no es la
// General de siempre, que tiene su propio editor) y los recordatorios.
// cfg:
//   al                     almacén
//   chips, cuerpo          ids de los contenedores
//   alcance()              'todos' | 'propia'
//   dueno()                ¿quien edita es el dueño de la actividad?
//   etiquetas()            { mio, propiaGrupo, propiaGeneral, todosGrupo, todosGeneral, base,
//                            quienCambio, delDueno } → textos de los chips y del aviso
//   baseRec(k)             plantilla que sale si nadie escribió (la de quien envía)
//   baseInv()              { texto, textoFb, etiquetaFb, media, mediaFb, etiquetaMediaFb, serie }
//                          lo que sale en General (respaldo de los grupos)
//   invPropiaGeneral()     solo para quien no es dueño: su invitación propia General o null
//   previa(txt)            texto con datos de ejemplo
//   alCambiarGrupo(esGeneral)  para mostrar/ocultar el editor de siempre
//   cambio()               algo se tocó (autoguardado, botones)
//   privada, bloqueado     se pasan a las burbujas (notas de voz «Solo yo»)
export function crearEditorVersiones(cfg) {
  const ed = { nv: [], editando: null, panelGrupo: null, burb: null, verSuyo: null };
  const al = cfg.al;

  const opts = () => ({ alcances: cfg.alcance() === "todos" ? ["todos"] : ["propia", "todos"],
    invPropiaGeneral: cfg.alcance() === "propia" ? cfg.invPropiaGeneral?.() : null });
  // Para mostrar: el nivel representativo del grupo elegido.
  const nivelSel = () => ed.nv[0] || null;
  const res = k => al.resolver(nivelSel(), k, opts());
  const etq = de => cfg.etiquetas()[de] || "";
  // Lo escrito en ESTA vista (alcance + grupo elegidos).
  const propio = k => al.valor(cfg.alcance(), ed.nv, k);
  const esGeneralDeSiempre = () => !ed.nv.length
    && (cfg.alcance() === "todos" ? cfg.dueno() : !cfg.dueno());

  function chips() {
    const cont = $(cfg.chips); if (!cont) return;
    const grupos = al.grupos();
    const usados = new Set(grupos.flat());
    const libres = NIVELES.filter(n => !usados.has(n));
    cont.innerHTML = `<span class="vlbl">Versión por nivel</span>
      <div class="vgrupos">
        <button type="button" class="vch${!ed.nv.length ? " on" : ""}" data-g="">General</button>
        ${grupos.map(g => `<button type="button" class="vch${claveNiv(g) === claveNiv(ed.nv) ? " on" : ""}" data-g="${esc(claveNiv(g))}">${puntos(g)}${esc(nombreGrupo(g))}</button>`).join("")}
        ${libres.length ? `<button type="button" class="vch add" data-addg>＋ Grupo</button>` : ""}
      </div>
      <div class="vres">${libres.length ? `Usan <b>General</b>: ${esc(libres.join(", "))}` : "Todos los niveles tienen grupo"}
        ${ed.nv.length && al.fila(cfg.alcance(), ed.nv) && !(cfg.alcance() === "propia" && al.fila("todos", ed.nv)) ? ` · <button type="button" class="vlink" data-editg>Editar grupo</button>` : ""}</div>
      ${ed.panelGrupo ? panelGrupoHTML(grupos) : ""}`;
    cont.querySelectorAll("[data-g]").forEach(b => b.onclick = () => {
      const k = b.dataset.g;
      ed.nv = k ? grupos.find(g => claveNiv(g) === k) : [];
      ed.editando = null; ed.panelGrupo = null; ed.burb?.reset?.(); ed.burb = null;
      pintar();
    });
    const add = cont.querySelector("[data-addg]");
    if (add) add.onclick = () => { ed.panelGrupo = { modo: "nuevo", sel: new Set() }; chips(); };
    const edg = cont.querySelector("[data-editg]");
    if (edg) edg.onclick = () => { ed.panelGrupo = { modo: "editar", sel: new Set(ed.nv) }; chips(); };
    const pg = cont.querySelector(".vpanel");
    if (pg) {
      pg.querySelectorAll("input[data-niv]").forEach(i => i.onchange = () => {
        if (i.checked) ed.panelGrupo.sel.add(i.dataset.niv); else ed.panelGrupo.sel.delete(i.dataset.niv);
        chips();
      });
      pg.querySelector("[data-cancelg]").onclick = () => { ed.panelGrupo = null; chips(); };
      pg.querySelector("[data-okg]").onclick = () => {
        const sel = NIVELES.filter(n => ed.panelGrupo.sel.has(n));
        if (!sel.length) { toast("Marca al menos un nivel"); return; }
        if (ed.panelGrupo.modo === "nuevo") al.crearGrupo(cfg.alcance(), sel);
        else al.cambiarNiveles(cfg.alcance(), ed.nv, sel);
        ed.nv = sel; ed.panelGrupo = null; ed.burb = null;
        cfg.cambio?.(); pintar();
      };
      const q = pg.querySelector("[data-quitarg]");
      if (q) q.onclick = () => {
        if (!confirm(`¿Quitar el grupo «${nombreGrupo(ed.nv)}»? Esos niveles vuelven a recibir el General.`)) return;
        al.quitarGrupo(cfg.alcance(), ed.nv);
        ed.nv = []; ed.panelGrupo = null; ed.burb = null;
        cfg.cambio?.(); pintar();
      };
    }
  }

  function panelGrupoHTML(grupos) {
    const p = ed.panelGrupo;
    const otros = grupos.filter(g => !(p.modo === "editar" && claveNiv(g) === claveNiv(ed.nv)));
    const dueno = n => otros.find(g => g.includes(n));
    return `<div class="vpanel">
      <span class="vlbl">${p.modo === "nuevo" ? "Niveles del grupo nuevo" : "Niveles de este grupo"}</span>
      <div class="vnivs">${NIVELES.map(n => {
        const d = dueno(n);
        return `<label class="vniv${d ? " dis" : ""}"><input type="checkbox" data-niv="${n}"${p.sel.has(n) ? " checked" : ""}${d ? " disabled" : ""}>
          <i class="vdt v-${DOT[n]}"></i><span class="n">${n}</span><span class="x">${d ? "ya en " + esc(nombreGrupo(d)) : p.sel.has(n) ? "" : "hoy recibe General"}</span></label>`;
      }).join("")}</div>
      <div class="msgshelp">Un nivel solo puede estar en un grupo. El grupo nace igual al General: cambias solo lo que quieras distinto.</div>
      <div class="vacc">
        ${p.modo === "editar" ? `<button type="button" class="tbtn" data-quitarg style="color:var(--bad)">Quitar grupo</button>` : ""}
        <button type="button" class="tbtn" data-cancelg>Cancelar</button>
        <button type="button" class="tbtn vok" data-okg>${p.modo === "nuevo" ? "Crear grupo" : "Guardar grupo"}</button>
      </div>
    </div>`;
  }

  // ---- invitación de un grupo (o la propia General del dueño) ----
  function invHeredada() {
    // Lo que saldría si esta vista no tuviera invitación propia.
    // Se consulta sin la invitación de la fila actual y se le devuelve.
    const nv = ed.nv; const a = cfg.alcance();
    const fila = al.fila(a, nv);
    const guard = fila?.data?.invitacion;
    if (fila) delete fila.data.invitacion;
    const r = nv.length ? al.resolver(nv[0], "invitacion", opts()) : al.resolver(null, "invitacion", opts());
    if (fila && guard !== undefined) fila.data.invitacion = guard;
    return r;
  }

  function cuerpoInvitacion() {
    if (esGeneralDeSiempre()) return "";
    const mia = propio("invitacion");
    const her = invHeredada();
    const base = cfg.baseInv();
    if (!mia) {
      const v = her?.v;
      const texto = (v?.texto || "").trim() || base.textoEf || "";
      const media = v ? (v.media || null) : base.mediaEf;
      const n = 1 + ((v ? v.serie?.partes : base.serie?.partes) || []).length;
      return `<span class="msgsep">Al programar</span>
        <div class="cbub vher"><div class="ccuerpo">
          ${media ? `<div class="ctxt vadj">📎 ${/\.(webm|ogg|mp3|m4a|opus)/i.test(media) ? "Nota de voz" : "Imagen o video"}</div>` : ""}
          <div class="ctxt">${formatoWa(cfg.previa(texto))}</div>
          ${n > 1 ? `<div class="ctxt vadj">+ ${n - 1} mensaje${n > 2 ? "s" : ""} más</div>` : ""}
          <div class="cmeta"><span class="vizq">Invitación<span class="vorg">${esc(her ? etq(her.de) : (etq("baseInv") || etq("base")))}</span></span>
            <button type="button" class="ced" data-copiarinv>✎ Editar</button></div>
        </div></div>`;
    }
    return `<span class="msgsep">Al programar</span><div id="${cfg.cuerpo}Inv" class="chatinv vinv"></div>
      <div class="vfila"><span class="vorg prop">${esc(etq("mio"))}</span>
        <button type="button" class="vlink" data-soltarinv>↺ Usar la de arriba</button></div>`;
  }

  function montarBurbujasInv() {
    const cont = $(cfg.cuerpo + "Inv");
    if (!cont) { ed.burb = null; return; }
    const a = cfg.alcance(), nv = [...ed.nv];
    const inv = () => al.valor(a, nv, "invitacion");
    const her = invHeredada();
    const base = cfg.baseInv();
    const fbTexto = (her?.v?.texto || "").trim() || base.textoEf || "";
    const fbMedia = her ? (her.v?.media || null) : base.mediaEf;
    const upd = cambios => { al.poner(a, nv, "invitacion", { ...inv(), ...cambios }); cfg.cambio?.(); };
    ed.burb = crearBurbujas(cont.id, {
      leer: () => {
        const v = inv() || {};
        return { texto: v.texto || null, textoFb: fbTexto, etiquetaFb: "la de arriba",
          media: v.media || null, mediaFb: fbMedia, etiquetaMediaFb: "imagen de arriba",
          sinTexto: !!v.serie?.m1?.sin_texto, sinMedia: !!v.serie?.m1?.sin_media,
          partes: v.serie?.partes || [] };
      },
      previa: cfg.previa,
      setTexto: t => upd({ texto: t || null }),
      setMedia: m => upd({ media: m || null }),
      setPartes: arr => { const v = inv() || {}; upd({ serie: { modo: v.serie?.modo || "usuario", espera_min: v.serie?.espera_min || 0, ...(v.serie?.m1 ? { m1: v.serie.m1 } : {}), partes: arr } }); },
      setFlags: f => { const v = inv() || {}; upd({ serie: { modo: "usuario", espera_min: 0, partes: [], ...(v.serie || {}), m1: { sin_texto: !!f.sinTexto, sin_media: !!f.sinMedia } } }); },
      cambio: () => cfg.cambio?.(),
      privada: cfg.privada,
      bloqueado: cfg.bloqueado,
      alGrabar: cfg.alGrabar,
    });
    ed.burb.pintar();
  }

  // ---- recordatorios ----
  function burbujaRec(k) {
    const mio = propio(k);
    if (ed.editando === k) {
      return `<div class="cbub edit" data-k="${k}"><div class="cedhd"><b>${esc(NOMBRE_CLAVE[k])}</b></div>
        <textarea rows="4" data-recta maxlength="4000">${esc(mio ?? valorEf(k))}</textarea>
        <div class="tplprev" data-recprev></div>
        <div class="clisto">${mio != null ? `<button type="button" class="tbtn" data-soltar="${k}">↺ Usar el de arriba</button>` : ""}
          <button type="button" class="tbtn" data-reclisto>Listo</button></div></div>`;
    }
    const r = res(k);
    const de = mio != null ? "mio" : (r ? r.de : "base");
    return `<div class="cbub${mio != null ? "" : " vher"}" data-k="${k}"><div class="ccuerpo">
      <div class="ctxt">${formatoWa(cfg.previa(valorEf(k)))}</div>
      <div class="cmeta"><span class="vizq">${esc(NOMBRE_CLAVE[k])}<span class="vorg${mio != null ? " prop" : ""}">${esc(etq(de))}</span></span>
        <button type="button" class="ced" data-recedit="${k}">✎ Editar</button></div></div></div>`;
  }
  const valorEf = k => propio(k) ?? res(k)?.v ?? cfg.baseRec(k);

  function avisosHTML() {
    if (cfg.alcance() !== "propia" || cfg.dueno()) return "";
    return al.avisos().map((a, i) => `<div class="vaviso">✎ <b>${esc(cfg.etiquetas().quienCambio)} cambió el «${esc(NOMBRE_CLAVE[a.k])}»</b>${a.niveles.length ? " de " + esc(nombreGrupo(a.niveles)) : ""}. Tú tienes el tuyo, así que sigue saliendo el tuyo.
      ${ed.verSuyo === i ? `<div class="vsuyo">${formatoWa(cfg.previa(typeof a.suyo === "string" ? a.suyo : (a.suyo?.texto || "")))}</div>` : ""}
      <div class="vacc"><button type="button" class="tbtn" data-versuyo="${i}">${ed.verSuyo === i ? "Ocultar" : "Ver el " + esc(cfg.etiquetas().delDueno)}</button>
        <button type="button" class="tbtn vok2" data-usarsuyo="${i}">Usar el ${esc(cfg.etiquetas().delDueno)}</button>
        <button type="button" class="tbtn" data-dejar="${i}">Dejar el mío</button></div></div>`).join("");
  }

  function pintar() {
    chips();
    const cont = $(cfg.cuerpo); if (!cont) return;
    cfg.alCambiarGrupo?.(esGeneralDeSiempre());
    const avisos = al.avisos();
    // «Volver a la de todos»: solo en la versión propia, si tiene algo escrito.
    const propiaConAlgo = cfg.alcance() === "propia" && Object.keys(al.fila("propia", ed.nv)?.data || {}).length;
    cont.innerHTML = avisosHTML()
      + `<div class="cchat msgschat vchat">${cuerpoInvitacion()}
        ${RECS.map(k => `<span class="msgsep">${SEP[k]}</span>${burbujaRec(k)}`).join("")}</div>`
      + (propiaConAlgo ? `<div class="vacc"><button type="button" class="tbtn" data-volvertodos style="color:var(--bad)">${esc(cfg.etiquetas().volver || "Volver a la de todos")}</button></div>` : "");
    if (propio("invitacion")) montarBurbujasInv(); else ed.burb = null;
    cont.querySelector("[data-copiarinv]")?.addEventListener("click", () => {
      // Arranca igual a lo que saldría: retocar es más fácil que escribir.
      const her = invHeredada(); const base = cfg.baseInv();
      // El texto se copia resuelto (con la plantilla, si era esa): así el grupo
      // sale con lo que se vio al tocar «Editar», venga de quien venga.
      const v = her?.v || { texto: base.textoEf || null, media: base.media || null, serie: base.serie || null };
      al.poner(cfg.alcance(), ed.nv, "invitacion", JSON.parse(JSON.stringify({ texto: (v.texto || "").trim() || base.textoEf || null, media: v.media || null, serie: v.serie || null })));
      cfg.cambio?.(); pintar();
    });
    cont.querySelector("[data-soltarinv]")?.addEventListener("click", () => {
      al.poner(cfg.alcance(), ed.nv, "invitacion", undefined); cfg.cambio?.(); pintar();
    });
    cont.querySelector("[data-volvertodos]")?.addEventListener("click", () => {
      if (!confirm("¿Borrar lo que cambiaste en esta versión y volver a la de todos?")) return;
      for (const k of Object.keys(al.fila("propia", ed.nv)?.data || {})) al.poner("propia", ed.nv, k, undefined);
      cfg.cambio?.(); pintar();
    });
    cont.querySelectorAll("[data-recedit]").forEach(b => b.onclick = () => { ed.editando = b.dataset.recedit; pintar();
      const ta = cont.querySelector("[data-recta]"); ta?.focus(); });
    const ta = cont.querySelector("[data-recta]");
    if (ta) {
      const prev = cont.querySelector("[data-recprev]");
      const pp = () => { prev.innerHTML = formatoWa(cfg.previa(ta.value.trim() || valorEf(ed.editando))); };
      ta.oninput = pp; pp();
      cont.querySelector("[data-reclisto]").onclick = () => {
        const k = ed.editando, t = ta.value.trim();
        // Igual a lo heredado = no hay nada propio (y sigue recibiendo cambios).
        const her = res(k)?.v ?? cfg.baseRec(k);
        const actual = propio(k);
        if (!t || (t === her && actual == null)) { if (actual != null && !t) al.poner(cfg.alcance(), ed.nv, k, undefined); }
        else if (t !== actual) al.poner(cfg.alcance(), ed.nv, k, t);
        ed.editando = null; cfg.cambio?.(); pintar();
      };
    }
    cont.querySelectorAll("[data-soltar]").forEach(b => b.onclick = () => {
      al.poner(cfg.alcance(), ed.nv, b.dataset.soltar, undefined); ed.editando = null; cfg.cambio?.(); pintar();
    });
    cont.querySelectorAll("[data-versuyo]").forEach(b => b.onclick = () => { ed.verSuyo = ed.verSuyo === +b.dataset.versuyo ? null : +b.dataset.versuyo; pintar(); });
    cont.querySelectorAll("[data-usarsuyo]").forEach(b => b.onclick = () => {
      const a = avisos[+b.dataset.usarsuyo]; al.poner("propia", a.niveles, a.k, undefined); ed.verSuyo = null; cfg.cambio?.(); pintar();
    });
    cont.querySelectorAll("[data-dejar]").forEach(b => b.onclick = () => {
      const a = avisos[+b.dataset.dejar]; al.confirmar("propia", a.niveles, a.k); ed.verSuyo = null; cfg.cambio?.(); pintar();
    });
  }

  ed.pintar = pintar;
  ed.reset = () => { ed.nv = []; ed.editando = null; ed.panelGrupo = null; ed.verSuyo = null; ed.burb = null; };
  return ed;
}
