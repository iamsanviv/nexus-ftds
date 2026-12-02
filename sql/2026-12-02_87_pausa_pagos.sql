-- Pausa de los pagos (pedido de Sanviv, 02/12/2026): «pausemos todo lo que
-- tenga que ver con pagos… dejemos que todo el mundo siga enviando gratis.
-- No lo elimines por completo».
--
-- Un interruptor en la base, no código borrado: con `pagos_activos = false`
--   · `aporte_vigente` da true a todos → los triggers `exigir_aporte`
--     (mensajes, seguimientos, campañas) ya no frenan a nadie;
--   · `mi_plan` lo informa y el panel oculta planes, aviso diario y aporte, y
--     abre Mi día y el CRM (HighLevel) a todos;
--   · la Edge Function `highlevel-lead` vuelve a guardar leads sin plan;
--   · `altas_canal_pendientes` no devuelve a nadie (las altas automáticas de
--     WhatsApp eran parte del pago; el bridge se crea a mano como antes).
-- `plan_vigente` NO cambia: sigue siendo el plan real. Por eso el tope diario
-- de 500 del worker (`tope_diario`, el de siempre, desde octubre) y el resumen
-- IA solo para Pro (cuota gratis de Workers AI) quedan como estaban.
--
-- Reactivar: update public.ajustes_sistema set pagos_activos = true;

create table if not exists public.ajustes_sistema (
  id boolean primary key default true check (id),
  pagos_activos boolean not null default false
);
alter table public.ajustes_sistema enable row level security;
-- Sin políticas: solo se lee por pagos_activos() y se cambia con service_role.
insert into public.ajustes_sistema (id, pagos_activos) values (true, false)
  on conflict (id) do update set pagos_activos = false;

create or replace function public.pagos_activos()
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select coalesce((select pagos_activos from public.ajustes_sistema where id), false);
$$;
revoke all on function public.pagos_activos() from public, anon;
grant execute on function public.pagos_activos() to authenticated, service_role;

create or replace function public.aporte_vigente(p_owner uuid)
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select not public.pagos_activos() or public.plan_vigente(p_owner) is not null;
$$;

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
    'prueba_hasta', (select hasta from t where hasta > now()),
    'pagos_activos', public.pagos_activos())
  from p;
$$;
revoke all on function public.mi_plan(date) from public, anon;
grant execute on function public.mi_plan(date) to authenticated;

create or replace function public.altas_canal_pendientes()
returns table (owner_id uuid, nombre text)
language sql stable security definer
set search_path to 'public'
as $$
  select p.id, coalesce(nullif(trim(p.full_name), ''), split_part(p.email, '@', 1))
    from public.profiles p
    left join public.canales_wa c on c.owner_id = p.id
   where public.pagos_activos()
     and p.aprobado and p.role <> 'admin'
     and public.plan_vigente(p.id) in ('esencial', 'pro')
     and (c.owner_id is null or (c.puerto is null and c.baja_en is null))
   order by p.created_at;
$$;
revoke all on function public.altas_canal_pendientes() from public, anon, authenticated;
grant execute on function public.altas_canal_pendientes() to service_role;
