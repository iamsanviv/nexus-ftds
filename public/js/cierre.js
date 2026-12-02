// Aviso de cierre del sistema (texto de Sanviv, 02/12/2026). Pequeño, solo
// dentro del panel, sin push ni WhatsApp.
//
// Máximo una vez al día por cuenta, en cualquier dispositivo: el «visto» va en
// `novedades_vistas` con una clave por día (`cierre-AAAA-MM-DD`, día de
// Bogotá). Se marca AL MOSTRARLO, no al cerrarlo: recargar la página o abrir
// otro dispositivo el mismo día no lo repite. Si la base no responde, no se
// muestra (preferible a repetirlo).
//
// Para quitarlo: borrar la llamada a `revisarCierre()` en auth.js.
import { SB } from "./supabase.js";
import { state, $ } from "./state.js";

const TEXTO = "Lamentablemente estamos en los últimos días del sistema. Mantenerlo tiene costos que ya no es posible sostenerlo por sí solo. Mientras tanto, sigue activo y completamente gratis. Aprovéchalo lo más que puedas mientras puedas, es mi consejo. Gracias por ser parte de este proyecto.";
const BOTON = "Gracias por todo";

const hoyBogota = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

export async function revisarCierre() {
  // Es para los agentes; el admin es quien lo escribió.
  if (!state.me || state.me.role === "admin") return;
  const clave = "cierre-" + hoyBogota();
  // Insertar es la marca y la pregunta a la vez: si ya existía hoy (otro
  // dispositivo, otra pestaña, recarga), la llave primaria lo rechaza y no se
  // muestra. Dos pestañas a la vez: solo una gana.
  const { error } = await SB.from("novedades_vistas").insert({ clave });
  if (error) return;
  mostrar();
}

function mostrar() {
  const el = $("avisoCierre");
  el.querySelector("p").textContent = TEXTO;
  const b = el.querySelector("button");
  b.textContent = BOTON;
  b.onclick = () => el.classList.remove("open");
  el.classList.add("open");
}
