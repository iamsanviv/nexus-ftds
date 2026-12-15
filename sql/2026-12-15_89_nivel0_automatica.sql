-- =====================================================================
--  «Nivel 0 a Avanzado» se crea sola de lunes a viernes.
--  Pedido de Sanviv (15/12/2026).
-- =====================================================================
--
--  QUÉ HACE
--
--  A las 12:00 a. m. (hora Bogotá) de lunes a viernes crea la actividad
--  «Nivel 0 a Avanzado» de ese día a las 7:00 p. m., con el enlace de
--  comunidad, para que aparezca al inicio del día sin crearla a mano.
--
--  Copia la forma exacta de las que Sanviv venía creando a mano (nov–dic):
--  dueño = su cuenta admin, `servicio_id = 'nivel0'`, `para_todos = true`
--  (🌐 Global), sin imagen, sin invitación propia ni serie. Así cuenta en el
--  embudo como «Básica» (embudo.js lee `nivel0`) igual que las manuales.
--
--  DUPLICADOS
--
--  Si ese día ya existe una «nivel0» Global de Sanviv (cualquier hora o
--  estado, p. ej. porque la creó a mano antes o el cron corrió dos veces),
--  no crea otra. El candado asesor evita la carrera de dos corridas a la vez.
--
--  HORA
--
--  Colombia no tiene horario de verano: 00:00 Bogotá = 05:00 UTC siempre.
--  pg_cron corre en UTC, por eso '0 5 * * 1-5' (lun–vie). La fecha y la hora
--  de la clase se calculan en America/Bogota dentro de la función, no en UTC.
--
--  CÓMO CAMBIARLO
--
--  Enlace u hora: editar las constantes de la función y volver a aplicarla.
--  Apagarlo: select cron.unschedule('nivel0_diaria');
-- =====================================================================

create or replace function public.crear_nivel0_diaria()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Cuenta admin de Sanviv: dueño de todas las «Nivel 0 a Avanzado» Globales.
  c_owner  constant uuid := 'a70d2670-74b2-4eb7-be6e-ed3c92068c14';
  c_enlace constant text := 'https://comunidadnexus.com.co/en-vivo?clase=aef7804a';
  c_hora   constant time := '19:00';
  hoy   date := (now() at time zone 'America/Bogota')::date;
  nueva uuid;
begin
  -- Solo de lunes (1) a viernes (5). El cron ya filtra, pero una corrida
  -- manual en fin de semana no debe crear nada.
  if extract(isodow from hoy) > 5 then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtext('crear_nivel0_diaria'));

  if exists (
    select 1 from actividades
     where owner_id = c_owner
       and servicio_id = 'nivel0'
       and para_todos
       and (inicio at time zone 'America/Bogota')::date = hoy
  ) then
    return null;
  end if;

  insert into actividades (owner_id, servicio_id, nombre, inicio, enlace, para_todos)
  values (c_owner, 'nivel0', 'Nivel 0 a Avanzado',
          (hoy + c_hora) at time zone 'America/Bogota', c_enlace, true)
  returning id into nueva;

  return nueva;
end $$;

-- Solo la invoca el cron (postgres); nadie desde el panel.
revoke all on function public.crear_nivel0_diaria() from public, anon, authenticated;

select cron.schedule('nivel0_diaria', '0 5 * * 1-5', 'select public.crear_nivel0_diaria()');
