// Cierre del sistema (16/12/2026): Supabase quedó pausado por falta de pago.
//
// Script clásico y no módulo a propósito: corre antes que main.js y no depende
// de que cargue Supabase. Si el módulo principal fallara al importar, la
// pantalla de carga quedaría girando; así el aviso sale igual.
//
// Para reactivar el sistema (si algún día se restaura Supabase): CERRADO = false.
// main.js lee window.NEXUS_CERRADO y no arranca la sesión mientras sea true.
(function () {
  var CERRADO = true;
  window.NEXUS_CERRADO = CERRADO;
  if (!CERRADO) return;
  var c = document.getElementById("carga");
  if (c) c.remove();
  document.getElementById("cerradoScreen").classList.remove("hidden");
})();
