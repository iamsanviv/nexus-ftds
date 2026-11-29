-- Aporte mensual para mantener el sistema (pedido de Sanviv, 29/11/2026).
--
-- Entrar y consultar el panel sigue siendo gratis. Lo que exige un aporte
-- vigente es PROGRAMAR envíos: seguimientos de actividades, campañas masivas,
-- seguimiento a leads y el «Escribirle» del repaso. El admin queda exento.
--
-- El admin registra cada aporte a mano (transferencia Bre-B/Nequi o tarjeta
-- por Mercado Pago) en Administración › Aportes. No hay integración con la
-- pasarela todavía: `aportes` es la única fuente de verdad de quién pagó.
--
-- Por qué en la base y no solo en el panel: la pantalla se puede saltar con una
-- llamada directa a la API o con una pestaña vieja abierta antes del despliegue.
--
-- Sin `drop ... if exists`: el MCP de Supabase se cuelga con esas sentencias
-- (todo es nuevo, no hay nada que reemplazar).

create table if not exists public.aportes (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  plan text not null check (plan in ('esencial', 'pro')),
  medio text not null check (medio in ('transferencia', 'tarjeta')),
  monto integer not null check (monto > 0),
  desde date not null default ((now() at time zone 'America/Bogota')::date),
  hasta date not null,
  nota text check (nota is null or length(nota) <= 200),
  registrado_por uuid not null default auth.uid() references public.profiles(id),
  creado_en timestamptz not null default now(),
  -- Un aporte mal registrado se anula, no se borra: queda la historia.
  anulado_en timestamptz,
  check (hasta >= desde)
);

create index if not exists aportes_owner_hasta on public.aportes (owner_id, hasta desc);

alter table public.aportes enable row level security;

create policy aportes_sel on public.aportes for select
  using (owner_id = auth.uid() or public.es_admin());

create policy aportes_ins on public.aportes for insert
  with check (public.es_admin());

-- Solo para anular. Las columnas que se pueden tocar se limitan con el grant.
create policy aportes_upd on public.aportes for update
  using (public.es_admin()) with check (public.es_admin());

revoke all on public.aportes from anon, authenticated;
grant select, insert on public.aportes to authenticated;
grant update (anulado_en) on public.aportes to authenticated;

-- ¿Esta cuenta puede programar envíos hoy? Día en hora de Bogotá: un aporte
-- «hasta el 31» vale todo el 31 aunque en UTC ya sea 1.
create or replace function public.aporte_vigente(p_owner uuid)
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select coalesce((select role = 'admin' from public.profiles where id = p_owner), false)
      or exists (
        select 1 from public.aportes a
        where a.owner_id = p_owner and a.anulado_en is null
          and a.desde <= (now() at time zone 'America/Bogota')::date
          and a.hasta >= (now() at time zone 'America/Bogota')::date);
$$;

revoke all on function public.aporte_vigente(uuid) from public, anon;
grant execute on function public.aporte_vigente(uuid) to authenticated;

-- Desde el panel (hay sesión) se rechaza con un código que el panel reconoce
-- para abrir la ventana de aportes. Sin sesión (worker con service_role) no se
-- lanza error: un worker que recibe una excepción puede reintentar en bucle;
-- se guarda cancelado con prefijo «omitido:» para que no dispare los avisos de
-- envío fallido ni la cancelación en cascada.
create or replace function public.exigir_aporte()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
begin
  if public.aporte_vigente(new.owner_id) then
    return new;
  end if;
  if auth.uid() is not null then
    raise exception 'SIN_APORTE: los envíos automáticos requieren un aporte vigente'
      using errcode = 'P0001',
            hint = 'Elige un aporte en la ventana «Mantener el sistema».';
  end if;
  if tg_table_name = 'mensajes_programados' then
    new.estado := 'cancelado';
    new.error := 'omitido: sin aporte vigente';
  end if;
  return new;
end;
$$;

create trigger mensajes_exige_aporte before insert on public.mensajes_programados
  for each row execute function public.exigir_aporte();

-- También al crear el seguimiento o la campaña: el panel inserta esas filas
-- ANTES que los mensajes, y sin esto quedarían seguimientos «activos» o
-- campañas vacías cuando el insert de mensajes falla.
create trigger seguimientos_exige_aporte before insert on public.seguimientos
  for each row execute function public.exigir_aporte();

create trigger campanas_exige_aporte before insert on public.campanas
  for each row execute function public.exigir_aporte();

-- «Ya hice mi aporte»: el agente avisa y a Sanviv le llega un WhatsApp desde
-- el canal del admin a su número personal (pedido de Sanviv, 29/11/2026: sin
-- comprobante, él revisa la cuenta y registra el aporte a mano).
--
-- El aviso queda en `aporte_avisos` para que Administración › Aportes muestre
-- quién dice haber pagado. Espera creciente entre avisos de una misma cuenta
-- (Sanviv, 29/11/2026): el primero sale ya; después 1 min, 5 min, 30 min y
-- 2 h, contando los avisos de las últimas 24 h. Así un agente puede insistir
-- pronto si se equivocó, pero no llenarle el WhatsApp a quien revisa.
create table if not exists public.aporte_avisos (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  plan text not null check (plan in ('esencial', 'pro')),
  creado_en timestamptz not null default now()
);

create index if not exists aporte_avisos_owner on public.aporte_avisos (owner_id, creado_en desc);

alter table public.aporte_avisos enable row level security;

create policy aporte_avisos_sel on public.aporte_avisos for select
  using (owner_id = auth.uid() or public.es_admin());

-- Sin políticas de escritura: solo entra por avisar_aporte().
revoke all on public.aporte_avisos from anon, authenticated;
grant select on public.aporte_avisos to authenticated;

create or replace function public.avisar_aporte(p_plan text)
returns text
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_admin uuid;
  v_nombre text;
  v_monto text;
  v_n int;
  v_ultimo timestamptz;
  v_espera interval;
begin
  if auth.uid() is null or not public.aprobado() then
    raise exception 'Cuenta no aprobada' using errcode = '42501';
  end if;
  if p_plan not in ('esencial', 'pro') then
    raise exception 'Plan desconocido' using errcode = '22023';
  end if;
  select count(*), max(creado_en) into v_n, v_ultimo from public.aporte_avisos
   where owner_id = auth.uid() and creado_en > now() - interval '24 hours';
  v_espera := case least(v_n, 4) when 0 then interval '0' when 1 then interval '1 minute'
              when 2 then interval '5 minutes' when 3 then interval '30 minutes' else interval '2 hours' end;
  -- 'espera:<segundos>' le dice al panel cuánto falta para poder volver a avisar.
  if v_ultimo is not null and v_ultimo + v_espera > now() then
    return 'espera:' || ceil(extract(epoch from (v_ultimo + v_espera - now())))::int;
  end if;

  insert into public.aporte_avisos (owner_id, plan) values (auth.uid(), p_plan);

  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  select coalesce(nullif(trim(full_name), ''), email) into v_nombre from public.profiles where id = auth.uid();
  v_monto := case p_plan when 'pro' then 'Pro ($62.000)' else 'Esencial ($39.000)' end;

  -- Sale por el canal del admin (exento del aporte) hacia el número que
  -- recibe las transferencias.
  insert into public.mensajes_programados (owner_id, tipo, telefono, texto, enviar_en, estado)
  values (v_admin, 'masivo', '+573122203384',
          '🤝 Aporte enviado: ' || v_nombre || ' dice que ya hizo su aporte ' || v_monto
          || '. Revisa tu Nequi/Bre-B y regístralo en Administración › Aportes.',
          now(), 'pendiente');
  return 'avisado';
end;
$$;

revoke all on function public.avisar_aporte(text) from public, anon;
grant execute on function public.avisar_aporte(text) to authenticated;
