-- Topes por plan, corregidos (Sanviv, 29/11/2026). El tope mensual de 500 de
-- masivo para Esencial (sql 81) fue un malentendido: Sanviv hablaba del tope
-- DIARIO de 500 que el worker aplica desde octubre. Queda así:
--   Esencial: el tope diario de 500 del worker (≈ 15.000 al mes). Sin tope mensual.
--   Pro: sin tope diario, con un máximo de 45.000 mensajes al mes.
--
-- Qué cuenta, igual que el tope diario del worker: el primer mensaje a cada
-- persona (`masivo` e `invitacion`), sin cancelados ni con error. Las partes
-- siguientes de una serie no cuentan.
--
-- El tope diario vive en el worker (fuera del repo). `tope_diario(owner)` le
-- dice cuánto aplicar a cada cuenta; mientras el worker no lo lea, sigue
-- aplicando 500 a todos.
-- Sin `drop ... if exists`: el MCP de Supabase se cuelga con esas sentencias.

create index if not exists mensajes_nuevos_owner_mes on public.mensajes_programados (owner_id, enviar_en)
  where tipo in ('masivo', 'invitacion');

-- Mensajes que gastan cupo de una cuenta en el mes (Bogotá) de p_fecha.
create or replace function public.envios_mes(p_owner uuid, p_fecha date)
returns int
language sql stable security definer
set search_path to 'public'
as $$
  select count(*)::int from public.mensajes_programados m
   where m.owner_id = p_owner and m.tipo in ('masivo', 'invitacion')
     and m.estado not in ('cancelado', 'error')
     and m.enviar_en >= (date_trunc('month', p_fecha)::timestamp at time zone 'America/Bogota')
     and m.enviar_en < ((date_trunc('month', p_fecha) + interval '1 month')::timestamp at time zone 'America/Bogota');
$$;

revoke all on function public.envios_mes(uuid, date) from public, anon, authenticated;

-- Tope diario que debe aplicar el worker: null = sin tope diario (Pro).
create or replace function public.tope_diario(p_owner uuid)
returns int
language sql stable security definer
set search_path to 'public'
as $$
  select case when public.plan_vigente(p_owner) = 'pro' then null else 500 end;
$$;

revoke all on function public.tope_diario(uuid) from public, anon, authenticated;
grant execute on function public.tope_diario(uuid) to service_role;

-- Para el panel. Solo Pro tiene tope mensual; a los demás no se les cuenta
-- (ahorra la consulta en cada tanda).
create or replace function public.mi_plan(p_fecha date default null)
returns jsonb
language sql stable security definer
set search_path to 'public'
as $$
  with p as (select public.plan_vigente(auth.uid()) as plan)
  select jsonb_build_object(
    'plan', p.plan,
    'usados', case when p.plan = 'pro'
                then public.envios_mes(auth.uid(), coalesce(p_fecha, (now() at time zone 'America/Bogota')::date)) end,
    'tope', case when p.plan = 'pro' then 45000 end,
    'aviso', case when p.plan = 'pro' then 40000 end)
  from p;
$$;

revoke all on function public.mi_plan(date) from public, anon;
grant execute on function public.mi_plan(date) to authenticated;

-- Mismo trigger `mensajes_tope_masivo` del 81, ahora para el tope mensual de
-- Pro. Esencial ya no pasa por aquí: su freno es el diario del worker.
create or replace function public.exigir_tope_masivo()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
begin
  if new.tipo not in ('masivo', 'invitacion') or auth.uid() is null then
    return new;
  end if;
  if public.plan_vigente(new.owner_id) is distinct from 'pro' then
    return new;
  end if;
  if public.envios_mes(new.owner_id, (new.enviar_en at time zone 'America/Bogota')::date) >= 45000 then
    raise exception 'TOPE_MES: el plan Pro incluye hasta 45.000 mensajes al mes'
      using errcode = 'P0001',
            hint = 'Podrás volver a enviar el mes siguiente.';
  end if;
  return new;
end;
$$;
