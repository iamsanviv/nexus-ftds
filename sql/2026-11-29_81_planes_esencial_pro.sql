-- Diferencias entre planes (Sanviv, 29/11/2026).
--
-- Esencial ($39.000): seguimientos automáticos, pregunta antes del link con
--   transcripción de audios, y masivo con TOPE de 500 mensajes al mes (aviso
--   en el panel al llegar a 400; al llegar a 500 se bloquea el masivo hasta el
--   mes siguiente o hasta pasar a Pro).
-- Pro ($62.000): todo lo de Esencial, masivo sin tope, resumen nocturno con IA
--   de cada cliente y lista de los más propensos a comprar.
--
-- «Mensaje de masivo» = fila `tipo = 'masivo'` con `campana_id` (masivo y
-- seguimiento a leads; las partes `masivo_parte` de una serie no cuentan, son
-- el mismo envío a la misma persona). Cuentan las que salieron o van a salir:
-- no las canceladas ni las que fallaron. El mes es el de `enviar_en` en hora
-- de Bogotá.
--
-- Sin `drop ... if exists`: el MCP de Supabase se cuelga con esas sentencias.

-- Plan de hoy de una cuenta: 'admin' (exento), 'pro', 'esencial' o null (sin
-- aporte vigente). Con dos aportes vigentes manda Pro.
create or replace function public.plan_vigente(p_owner uuid)
returns text
language sql stable security definer
set search_path to 'public'
as $$
  select case
    when exists (select 1 from public.profiles where id = p_owner and role = 'admin') then 'admin'
    else (select case when bool_or(a.plan = 'pro') then 'pro' when count(*) > 0 then 'esencial' end
            from public.aportes a
           where a.owner_id = p_owner and a.anulado_en is null
             and a.desde <= (now() at time zone 'America/Bogota')::date
             and a.hasta >= (now() at time zone 'America/Bogota')::date)
  end;
$$;

revoke all on function public.plan_vigente(uuid) from public, anon, authenticated;

create index if not exists mensajes_masivo_owner_mes on public.mensajes_programados (owner_id, enviar_en)
  where campana_id is not null and tipo = 'masivo';

-- Mensajes de masivo de una cuenta en el mes (Bogotá) que contiene p_fecha.
create or replace function public.masivo_usados(p_owner uuid, p_fecha date)
returns int
language sql stable security definer
set search_path to 'public'
as $$
  select count(*)::int from public.mensajes_programados m
   where m.owner_id = p_owner and m.campana_id is not null and m.tipo = 'masivo'
     and m.estado not in ('cancelado', 'error')
     and m.enviar_en >= (date_trunc('month', p_fecha)::timestamp at time zone 'America/Bogota')
     and m.enviar_en < ((date_trunc('month', p_fecha) + interval '1 month')::timestamp at time zone 'America/Bogota');
$$;

revoke all on function public.masivo_usados(uuid, date) from public, anon, authenticated;

-- Para el panel: plan de la cuenta y cupo de masivo del mes de p_fecha (el día
-- en que sale la tanda; null = hoy).
create or replace function public.mi_plan(p_fecha date default null)
returns jsonb
language sql stable security definer
set search_path to 'public'
as $$
  select jsonb_build_object(
    'plan', public.plan_vigente(auth.uid()),
    'usados', public.masivo_usados(auth.uid(), coalesce(p_fecha, (now() at time zone 'America/Bogota')::date)),
    'tope', 500, 'aviso', 400);
$$;

revoke all on function public.mi_plan(date) from public, anon;
grant execute on function public.mi_plan(date) to authenticated;

-- El tope lo sostiene la base: el panel avisa antes, pero una pestaña vieja o
-- una llamada directa no pasan. En una tanda, cada fila ve las anteriores de
-- la misma sentencia, así que la fila 501 corta la tanda entera.
-- Sin sesión (worker) no aplica: el worker no crea masivos.
create or replace function public.exigir_tope_masivo()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
begin
  if new.campana_id is null or new.tipo <> 'masivo' or auth.uid() is null then
    return new;
  end if;
  if public.plan_vigente(new.owner_id) is distinct from 'esencial' then
    return new;
  end if;
  if public.masivo_usados(new.owner_id, (new.enviar_en at time zone 'America/Bogota')::date) >= 500 then
    raise exception 'TOPE_MASIVO: el plan Esencial incluye 500 mensajes de masivo al mes'
      using errcode = 'P0001',
            hint = 'Pasa a Pro para enviar sin tope, o espera al mes siguiente.';
  end if;
  return new;
end;
$$;

-- Corre después de `mensajes_exige_aporte` (orden alfabético): sin aporte ni
-- siquiera llega aquí.
create trigger mensajes_tope_masivo before insert on public.mensajes_programados
  for each row execute function public.exigir_tope_masivo();

-- Resumen nocturno con IA (SQL 76/77) solo para Pro y el admin. Reemplaza la
-- lista a mano `resumen_ia_agentes`. El script de la VM (resumir.py) no
-- cambia: resume a los dueños de los clientes que esta función le entrega.
create or replace function public.resumen_ia_pendiente()
returns jsonb language sql stable security definer set search_path = '' as $$
  with ag as (
    select p.id from public.profiles p where public.plan_vigente(p.id) in ('admin', 'pro')
  )
  select jsonb_build_object(
    'cuenta', (select decrypted_secret from vault.decrypted_secrets where name = 'cloudflare_account_id'),
    'token',  (select decrypted_secret from vault.decrypted_secrets where name = 'cloudflare_ai_token'),
    'clientes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'owner_id', c.owner_id, 'nombre', c.nombre,
               'telefono', public.clave_tel(c.telefono), 'membresia', c.membresia,
               'comunidad_desde', c.comunidad_desde, 'zooms', c.zooms,
               'acc', jsonb_build_object(
                 'basica', c.acc->>'nivel0',
                 'operativa', greatest(c.acc->>'opJuan', c.acc->>'opJuanVip', c.acc->>'smtc006mh2nl1')),
               'propension_manual_en', c.propension_manual_en,
               'venta', (
                 select jsonb_build_object('producto', v.producto_nombre, 'valor', v.valor,
                          'abonado', coalesce((select sum(a.monto) from public.abonos a where a.venta_id = v.id), 0),
                          'fecha_pago', v.fecha_pago)
                   from public.ventas v
                   join public.productos p on p.id = v.producto_id and p.categoria = 'membresia'
                  where v.cliente_id = c.id and v.estado = 'abierta'
                    and coalesce((select sum(a.monto) from public.abonos a where a.venta_id = v.id), 0) < v.valor
                  order by v.creado_en desc limit 1)))
        from public.clientes c
        join ag on ag.id = c.owner_id
       where c.membresia <> 'Lead' and c.inactivo_desde is null
         and coalesce(c.telefono, '') <> ''), '[]'::jsonb));
$$;
revoke all on function public.resumen_ia_pendiente() from public, anon, authenticated;
grant execute on function public.resumen_ia_pendiente() to service_role;

-- Aprobar un aporte de otro plan (Esencial → Pro) empieza hoy.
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
    -- Encadena solo con un aporte vigente del MISMO plan: pasar de Esencial
    -- a Pro empieza hoy, si no el agente seguiría con el tope hasta que venza.
    select greatest(v_hoy, max(hasta) + 1) into v_desde from public.aportes
     where owner_id = v.owner_id and anulado_en is null and plan = v.plan;
    v_desde := coalesce(v_desde, v_hoy);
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
