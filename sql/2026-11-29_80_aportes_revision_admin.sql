-- «Ya hice mi aporte» pasa a ser una solicitud que el admin aprueba o rechaza
-- (pedido de Sanviv, 29/11/2026). Reemplaza la espera creciente entre avisos
-- del 79: ahora un aviso queda «pendiente» y, mientras lo esté, la cuenta no
-- puede volver a avisar (el panel muestra «En espera de revisión»).
--
-- Aprobar crea el aporte en `aportes` (la única fuente de verdad de quién puede
-- enviar, igual que antes). Al agente le llega el resultado como notificación
-- de la app (push tipo `aporte`) y, con el panel abierto, al instante por
-- Realtime; si no lo vio, al volver a entrar (`visto_en`).
--
-- Sin `drop ... if exists`: el MCP de Supabase se cuelga con esas sentencias.

alter table public.aporte_avisos
  add column if not exists estado text not null default 'pendiente'
    check (estado in ('pendiente', 'aprobado', 'rechazado')),
  add column if not exists revisado_en timestamptz,
  add column if not exists revisado_por uuid references public.profiles(id),
  add column if not exists aporte_id bigint references public.aportes(id),
  -- Cuándo vio el agente el resultado; null = mostrárselo al entrar.
  add column if not exists visto_en timestamptz;

-- Un solo aviso pendiente por cuenta: sostiene el botón gris aunque haya dos
-- pestañas o un doble clic.
create unique index if not exists aporte_avisos_un_pendiente
  on public.aporte_avisos (owner_id) where estado = 'pendiente';

-- Tipo de notificación nuevo. No va en notif_apagadas: como `aviso`, no se
-- puede apagar (es la respuesta a algo que la cuenta pidió).
alter table public.notificaciones drop constraint notificaciones_tipo_check,
  add constraint notificaciones_tipo_check check (tipo in ('respondio','escribio_hoy','temperatura','zoom','canal','sin_respuesta','lead_hl','aviso','prueba','envio','deposito','sin_enlace','aporte'));

create or replace function public.avisar_aporte(p_plan text)
returns text
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_admin uuid;
  v_nombre text;
  v_monto text;
  v_id bigint;
begin
  if auth.uid() is null or not public.aprobado() then
    raise exception 'Cuenta no aprobada' using errcode = '42501';
  end if;
  if p_plan not in ('esencial', 'pro') then
    raise exception 'Plan desconocido' using errcode = '22023';
  end if;
  if exists (select 1 from public.aporte_avisos where owner_id = auth.uid() and estado = 'pendiente') then
    return 'en_revision';
  end if;

  begin
    insert into public.aporte_avisos (owner_id, plan) values (auth.uid(), p_plan) returning id into v_id;
  exception when unique_violation then
    return 'en_revision';
  end;

  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  select coalesce(nullif(trim(full_name), ''), email) into v_nombre from public.profiles where id = auth.uid();
  v_monto := case p_plan when 'pro' then 'Pro ($62.000)' else 'Esencial ($39.000)' end;

  -- WhatsApp desde el canal del admin (exento del aporte) al número que recibe
  -- las transferencias, y además push al admin.
  insert into public.mensajes_programados (owner_id, tipo, telefono, texto, enviar_en, estado)
  values (v_admin, 'masivo', '+573122203384',
          '🤝 Aporte enviado: ' || v_nombre || ' dice que ya hizo su aporte ' || v_monto
          || '. Revisa tu Nequi/Bre-B y apruébalo en Administración › Aportes.',
          now(), 'pendiente');
  perform public.notificar(v_admin, 'aporte', 'aporte_aviso:' || v_id,
          '🤝 Aporte por revisar', v_nombre || ' dice que ya hizo su aporte ' || v_monto || '.', '/');
  return 'avisado';
end;
$$;

revoke all on function public.avisar_aporte(text) from public, anon;
grant execute on function public.avisar_aporte(text) to authenticated;

-- Aprobar crea el aporte: empieza hoy o, si la cuenta tiene uno vigente, el
-- día siguiente a que venza (pagar antes no hace perder días). Medio
-- «transferencia»: es el único medio publicado mientras no haya link de tarjeta.
create or replace function public.revisar_aporte(p_aviso bigint, p_aprobar boolean, p_meses int default 1)
returns text
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v public.aporte_avisos;
  v_hoy date := (now() at time zone 'America/Bogota')::date;
  v_desde date;
  v_fin date;
  v_hasta date;
  v_aporte bigint;
  v_nombre text;
begin
  if not public.es_admin() then
    raise exception 'Solo el administrador revisa aportes' using errcode = '42501';
  end if;
  if p_meses not in (1, 3, 6) then
    raise exception 'Meses inválidos' using errcode = '22023';
  end if;
  select * into v from public.aporte_avisos where id = p_aviso for update;
  if not found then
    raise exception 'Aviso no encontrado' using errcode = 'P0002';
  end if;
  if v.estado <> 'pendiente' then
    return 'ya_revisado';
  end if;
  v_nombre := case v.plan when 'pro' then 'Pro' else 'Esencial' end;

  if p_aprobar then
    select greatest(v_hoy, max(hasta) + 1) into v_desde from public.aportes
     where owner_id = v.owner_id and anulado_en is null;
    v_desde := coalesce(v_desde, v_hoy);
    -- Igual que hastaDe() del panel: 1 mes desde el 29/11 = hasta el 28/12;
    -- desde el 31/01 = hasta el último día de febrero.
    v_fin := (v_desde + make_interval(months => p_meses))::date;
    v_hasta := case when extract(day from v_fin) <> extract(day from v_desde) then v_fin else v_fin - 1 end;
    insert into public.aportes (owner_id, plan, medio, monto, desde, hasta, nota)
    values (v.owner_id, v.plan, 'transferencia',
            (case v.plan when 'pro' then 62000 else 39000 end) * p_meses,
            v_desde, v_hasta, 'Aprobado desde el aviso #' || p_aviso)
    returning id into v_aporte;
  end if;

  update public.aporte_avisos
     set estado = case when p_aprobar then 'aprobado' else 'rechazado' end,
         revisado_en = now(), revisado_por = auth.uid(), aporte_id = v_aporte
   where id = p_aviso;

  perform public.notificar(v.owner_id, 'aporte', 'aporte_revisado:' || p_aviso,
    case when p_aprobar then '✅ Aporte aprobado' else 'Tu aporte no se pudo confirmar' end,
    case when p_aprobar
      then 'Gracias por tu aporte ' || v_nombre || '. Ya puedes programar envíos hasta el ' || to_char(v_hasta, 'DD/MM/YYYY') || '.'
      else 'No encontramos tu aporte ' || v_nombre || '. Revisa la transferencia y vuelve a avisar.' end,
    '/');
  return case when p_aprobar then 'aprobado' else 'rechazado' end;
end;
$$;

revoke all on function public.revisar_aporte(bigint, boolean, int) from public, anon;
grant execute on function public.revisar_aporte(bigint, boolean, int) to authenticated;

-- El agente marca que ya vio el resultado (no se le vuelve a mostrar al entrar).
create or replace function public.aporte_aviso_visto(p_aviso bigint)
returns void
language sql security definer
set search_path to 'public'
as $$
  update public.aporte_avisos set visto_en = now()
   where id = p_aviso and owner_id = auth.uid() and estado <> 'pendiente' and visto_en is null;
$$;

revoke all on function public.aporte_aviso_visto(bigint) from public, anon;
grant execute on function public.aporte_aviso_visto(bigint) to authenticated;

-- Realtime: el agente ve el resultado y se le habilitan los envíos sin
-- recargar; el admin ve llegar los avisos. Respeta las políticas de select de
-- cada tabla (cada quien recibe solo sus filas; el admin, todas).
alter publication supabase_realtime add table public.aporte_avisos, public.aportes;
