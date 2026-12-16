-- 2026-12-16 · Limpieza automática mensual de multimedia (Storage)
--
-- Por qué: desde el 16/12/2026 el proyecto vive en el plan Free de Supabase
-- (1 GB de Storage). Con los usuarios que quedan se suben ~125 MB al mes y nada
-- se borraba solo. Sanviv eligió borrar cada mes la multimedia de envíos de hace
-- más de 30 días, sin tocar nunca plantillas, invitaciones ni configuración.
--
-- Cómo: la base decide QUÉ sobra (esta función) y la Edge Function
-- `limpiar-multimedia` lo borra por la Storage API. No se borra con SQL porque
-- Supabase lo impide (trigger storage.protect_delete) y dejaría el archivo
-- huérfano en el almacenamiento real.
--
-- Un archivo se conserva si cumple CUALQUIERA de estas:
--   · se subió hace menos de `dias` (cubre subidas recién hechas aún sin guardar);
--   · aparece en plantillas_lead, plantillas_seguimiento, invitaciones_agente,
--     config (imágenes del catálogo), seguimiento_versiones, segmentos o avisos,
--     sin importar su fecha;
--   · aparece en una actividad que empieza dentro de la ventana o en el futuro;
--   · aparece en una campaña creada/programada dentro de la ventana;
--   · aparece en un mensaje que aún no termina (ni enviado, ni cancelado, ni
--     error) o que se envió/programó dentro de la ventana.
-- Se busca la URL en la fila completa (to_jsonb) para no depender de qué
-- columna la guarda: las series y plantillas la llevan dentro de jsonb.

create or replace function public.multimedia_para_limpiar(dias int default 30)
returns table (bucket text, nombre text, bytes bigint, subido timestamptz)
language sql stable security definer set search_path = '' as $$
  with corte as (select now() - make_interval(days => dias) c),
  txt as (
    select to_jsonb(t)::text x from public.plantillas_lead t
    union all select to_jsonb(t)::text from public.plantillas_seguimiento t
    union all select to_jsonb(t)::text from public.invitaciones_agente t
    union all select to_jsonb(t)::text from public.config t
    union all select to_jsonb(t)::text from public.seguimiento_versiones t
    union all select to_jsonb(t)::text from public.segmentos t
    union all select to_jsonb(t)::text from public.avisos t
    union all select to_jsonb(t)::text from public.actividades t, corte where t.inicio >= corte.c
    union all select to_jsonb(t)::text from public.campanas t, corte
      where greatest(t.created_at, t.enviar_en) >= corte.c
    union all select concat_ws(' ', t.imagen_url, t.media_url, t.texto)
      from public.mensajes_programados t, corte
      where t.estado not in ('enviado', 'cancelado', 'error')
         or coalesce(t.enviado_en, t.enviar_en) >= corte.c
  ),
  uso as (
    select distinct m[1] b, m[2] n
    from txt, regexp_matches(x, 'object/public/([a-z_]+)/([^" ,\\\]]+)', 'g') m
  )
  select o.bucket_id, o.name, (o.metadata->>'size')::bigint, o.created_at
  from storage.objects o, corte
  where o.bucket_id in ('mensajes', 'servicios')
    and o.created_at < corte.c
    and not exists (select 1 from uso u where u.b = o.bucket_id and u.n = o.name)
$$;
revoke all on function public.multimedia_para_limpiar(int) from public, anon, authenticated;
grant execute on function public.multimedia_para_limpiar(int) to service_role;

-- Clave compartida entre el cron y la función, generada dentro de la base y
-- guardada en Vault: así nadie que tenga la clave anon (está en el panel
-- público) puede disparar la limpieza fuera de calendario.
select vault.create_secret(gen_random_uuid()::text, 'limpieza_multimedia',
  'Clave del cron limpiar_multimedia para la Edge Function limpiar-multimedia');

create or replace function public.limpieza_clave_ok(clave text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets
                 where name = 'limpieza_multimedia' and decrypted_secret = clave)
$$;
revoke all on function public.limpieza_clave_ok(text) from public, anon, authenticated;
grant execute on function public.limpieza_clave_ok(text) to service_role;

-- Día 1 de cada mes, 3:00 a. m. Bogotá (08:00 UTC). Primera corrida: 1/1/2027
-- (Sanviv eligió no limpiar el 16/12). La clave anon solo pasa verify_jwt; la
-- función exige además la clave de Vault y usa su propia service role.
select cron.schedule('limpiar_multimedia', '0 8 1 * *', $q$
  select net.http_post(
    url     := 'https://cizjalpqscqftxtbdlmw.supabase.co/functions/v1/limpiar-multimedia',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNpemphbHBxc2NxZnR4dGJkbG13Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEyOTY0NzgsImV4cCI6MjA5Njg3MjQ3OH0.XINBRXlgO5Mxtx-1bX8Y8pzTGWWDLL1mMjLSHyk1wAI',
      'x-clave', (select decrypted_secret from vault.decrypted_secrets where name = 'limpieza_multimedia')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000)
$q$);

-- Apagar: select cron.unschedule('limpiar_multimedia');
-- Ver qué borraría hoy (como postgres): select count(*), sum(bytes) from public.multimedia_para_limpiar();
