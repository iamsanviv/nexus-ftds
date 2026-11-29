-- Alta automática del WhatsApp al activar un plan (pedido de Sanviv, 29/11/2026).
-- Decisión: se habilita al CONFIRMAR «Ya hice mi aporte» (igual que el plan,
-- sql 83), no al aprobarlo. Lo ejecuta `vm/altas/altas.py` en VM1, que sondea
-- esta función cada 2 minutos con service_role, como `bajas.py`.
--
-- Pendiente = tiene plan Esencial o Pro (incluye la prueba Pro, sql 85) y NO
-- tiene canal. Quien fue dado de baja por el admin (`baja_en`) NO entra: esa
-- baja fue una decisión del admin y se reactiva a mano. El admin tampoco.

create or replace function public.altas_canal_pendientes()
returns table (owner_id uuid, nombre text)
language sql stable security definer
set search_path to 'public'
as $$
  select p.id, coalesce(nullif(trim(p.full_name), ''), split_part(p.email, '@', 1))
    from public.profiles p
    left join public.canales_wa c on c.owner_id = p.id
   where p.aprobado and p.role <> 'admin'
     and public.plan_vigente(p.id) in ('esencial', 'pro')
     and (c.owner_id is null or (c.puerto is null and c.baja_en is null))
   order by p.created_at;
$$;
revoke all on function public.altas_canal_pendientes() from public, anon, authenticated;
grant execute on function public.altas_canal_pendientes() to service_role;

-- La VM no tiene memoria para otro bridge: se avisa al admin una vez por día y
-- persona (la clave de `notificar` deduplica).
create or replace function public.alta_canal_sin_cupo(p_owner uuid)
returns void
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_admin uuid;
  v_nombre text;
begin
  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  select coalesce(nullif(trim(full_name), ''), email) into v_nombre from public.profiles where id = p_owner;
  perform public.notificar(v_admin, 'aporte',
    'alta_sin_cupo:' || p_owner || ':' || (now() at time zone 'America/Bogota')::date,
    '⚠ Sin espacio para un WhatsApp',
    coalesce(v_nombre, 'Un agente') || ' activó un plan, pero la VM no tiene memoria para su WhatsApp. Hay que liberar espacio o ampliar.',
    '/');
end;
$$;
revoke all on function public.alta_canal_sin_cupo(uuid) from public, anon, authenticated;
grant execute on function public.alta_canal_sin_cupo(uuid) to service_role;
