-- Pro baja de $62.000 a $59.000 al mes (Sanviv, 29/11/2026). Esencial sigue en
-- $39.000. Solo cambian los montos dentro de las dos funciones; los aportes ya
-- registrados conservan el monto con el que se aprobaron.
--
-- Fuente de los precios en la interfaz: PLANES en public/js/aporte.js.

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
  v_monto := case p_plan when 'pro' then 'Pro ($59.000)' else 'Esencial ($39.000)' end;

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
            (case v.plan when 'pro' then 59000 else 39000 end) * p_meses,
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
