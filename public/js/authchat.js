// Conversación de ejemplo del login (rediseño 16/12/2026). Texto inventado, no
// datos reales: muestra en tres segundos lo que hace el sistema (invitar,
// esperar el «sí» y mandar el acceso). Se detiene sola cuando el login se
// oculta, para no dejar temporizadores corriendo dentro del panel.
const GUION = [
  { yo: true,  t: "Hola Laura 👋 Hoy a las 8 PM es la clase en vivo. ¿Te envío el link?", h: "7:00 p. m." },
  { yo: false, t: "Sí, por favor 🙌", h: "7:02 p. m.", escribe: true },
  { yo: true,  t: "¡Listo! Aquí tienes tu acceso a la clase ✨", h: "7:02 p. m." },
  { yo: false, t: "Gracias, allá nos vemos", h: "7:03 p. m.", escribe: true },
];

let corriendo = false;

export function iniciarChatLogin() {
  const chat = document.getElementById("authChat");
  const pantalla = document.getElementById("authScreen");
  if (!chat || corriendo) return;
  corriendo = true;
  const quieto = matchMedia("(prefers-reduced-motion:reduce)").matches;
  const visible = () => !pantalla.classList.contains("hidden");
  const espera = ms => new Promise(r => setTimeout(r, ms));
  const nodo = (cls, html) => { const d = document.createElement("div"); d.className = cls; d.innerHTML = html; chat.appendChild(d); return d; };

  (async function ciclo() {
    await espera(quieto ? 0 : 900);
    while (visible()) {
      chat.replaceChildren();
      chat.style.opacity = 1;
      for (const m of GUION) {
        if (!visible()) break;
        if (m.escribe && !quieto) { const e = nodo("authescribe", "<i></i><i></i><i></i>"); await espera(1100); e.remove(); }
        const b = nodo("authburb" + (m.yo ? " yo" : ""), `${m.t}<small>${m.h}${m.yo ? " <b>✓✓</b>" : ""}</small>`);
        requestAnimationFrame(() => requestAnimationFrame(() => b.classList.add("on")));
        await espera(quieto ? 0 : 1300);
      }
      if (quieto) return void (corriendo = false);
      await espera(2600);
      chat.style.transition = "opacity .5s"; chat.style.opacity = 0;
      await espera(550);
    }
    corriendo = false;
  })();
}
