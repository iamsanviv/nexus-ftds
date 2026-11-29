-- Prueba gratis de Pro por 7 días (pedido de Sanviv, 29/11/2026).
-- Única condición: tener el plan Esencial APROBADO y vigente (una fila de
-- `aportes`, no un aviso pendiente). Una sola vez por cuenta (la llave
-- primaria lo sostiene aunque se llame dos veces a la vez).
-- Mientras dura, `plan_vigente` devuelve 'pro': así el panel, los topes del
-- worker (tope_diario) y el resumen IA la ven sin cambiar nada más.

create table if not exists public.pruebas_pro (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  desde timestamptz not null default now(),
  hasta timestamptz not null
);
alter table public.pruebas_pro enable row level security;
create policy pruebas_pro_select_propia on public.pruebas_pro
  for select to authenticated using (owner_id = auth.uid() or public.es_admin());
-- Sin insert/update/delete para authenticated: solo por iniciar_prueba_pro().

create or replace function public.plan_vigente(p_owner uuid)
returns text
language sql stable security definer
set search_path to 'public'
as $$
  select case
    when exists (select 1 from public.profiles where id = p_owner and role = 'admin') then 'admin'
    else (select case when bool_or(x.plan = 'pro') then 'pro' when count(*) > 0 then 'esencial' end
            from (select a.plan from public.aportes a
                   where a.owner_id = p_owner and a.anulado_en is null
                     and a.desde <= (now() at time zone 'America/Bogota')::date
                     and a.hasta >= (now() at time zone 'America/Bogota')::date
                  union all
                  select v.plan from public.aporte_avisos v
                   where v.owner_id = p_owner and v.estado = 'pendiente'
                     and not exists (select 1 from public.aporte_avisos r
                                      where r.owner_id = p_owner and r.estado = 'rechazado')
                  union all
                  select 'pro' from public.pruebas_pro t
                   where t.owner_id = p_owner and now() >= t.desde and now() < t.hasta) x)
  end;
$$;

create or replace function public.iniciar_prueba_pro()
returns jsonb
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_hoy date := (now() at time zone 'America/Bogota')::date;
  v_hasta timestamptz;
begin
  if auth.uid() is null or not public.aprobado() then
    raise exception 'Cuenta no aprobada' using errcode = '42501';
  end if;
  if exists (select 1 from public.pruebas_pro where owner_id = auth.uid()) then
    return jsonb_build_object('estado', 'ya_usada');
  end if;
  if public.plan_vigente(auth.uid()) in ('pro', 'admin') then
    return jsonb_build_object('estado', 'ya_pro');
  end if;
  if not exists (select 1 from public.aportes a
                  where a.owner_id = auth.uid() and a.anulado_en is null and a.plan = 'esencial'
                    and a.desde <= v_hoy and a.hasta >= v_hoy) then
    return jsonb_build_object('estado', 'necesita_esencial');
  end if;
  begin
    insert into public.pruebas_pro (owner_id, hasta) values (auth.uid(), now() + interval '7 days')
    returning hasta into v_hasta;
  exception when unique_violation then
    return jsonb_build_object('estado', 'ya_usada');
  end;
  return jsonb_build_object('estado', 'activa', 'hasta', v_hasta);
end;
$$;
revoke all on function public.iniciar_prueba_pro() from public, anon;
grant execute on function public.iniciar_prueba_pro() to authenticated;

-- mi_plan suma el estado de la prueba para que el panel pinte el botón.
create or replace function public.mi_plan(p_fecha date default null)
returns jsonb
language sql stable security definer
set search_path to 'public'
as $$
  with p as (select public.plan_vigente(auth.uid()) as plan),
       t as (select hasta from public.pruebas_pro where owner_id = auth.uid())
  select jsonb_build_object(
    'plan', p.plan,
    'usados', case when p.plan = 'pro'
                then public.envios_mes(auth.uid(), coalesce(p_fecha, (now() at time zone 'America/Bogota')::date)) end,
    'tope', case when p.plan = 'pro' then 45000 end,
    'aviso', case when p.plan = 'pro' then 40000 end,
    'prueba_usada', exists (select 1 from t),
    'prueba_hasta', (select hasta from t where hasta > now()))
  from p;
$$;
revoke all on function public.mi_plan(date) from public, anon;
grant execute on function public.mi_plan(date) to authenticated;
grant select on public.pruebas_pro to authenticated;
