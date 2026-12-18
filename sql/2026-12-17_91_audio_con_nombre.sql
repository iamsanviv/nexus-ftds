-- Notas de voz con el nombre del cliente (pedido de Sanviv, 17/12/2026).
--
-- El agente graba cada nombre UNA vez («Hola Jorge») y lo reutiliza con todos
-- sus clientes que se saludan igual. Al enviar, el worker de VM1 une ese
-- trozo con la nota de voz general (ya convierte cada audio con ffmpeg).
-- Quien no tiene nombre grabado recibe el saludo genérico (clave '*').
--
-- El navegador mide el recorte (inicio/fin sin silencio) y la ganancia, y los
-- guarda junto al audio: así el worker aplica EXACTAMENTE el mismo recorte que
-- la vista previa, en vez de volver a detectarlo con otro criterio.

-- 1) Biblioteca de nombres por dueño. Visibilidad ≠ envío: es la voz de cada
--    quien, nadie más la ve ni la usa (RLS por owner_id).
create table if not exists public.audios_nombre (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  clave text not null,                 -- nombre normalizado (minúsculas, sin tildes) o '*'
  etiqueta text not null,              -- como se muestra: «Juan Esteban»
  url text not null,
  ini real not null default 0,         -- segundos: dónde empieza la voz
  fin real not null,                   -- segundos: dónde termina la voz
  gan real not null default 0,         -- dB para igualar el volumen
  created_at timestamptz not null default now(),
  unique (owner_id, clave),
  check (fin > ini and ini >= 0),
  check (gan between -20 and 20)
);

comment on table public.audios_nombre is
  'Nombres grabados por cada agente para personalizar notas de voz del Masivo. clave ''*'' = saludo sin nombre.';

alter table public.audios_nombre enable row level security;

create policy audios_nombre_propios on public.audios_nombre
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- 2) Cómo saluda el agente a ese cliente («Juan Esteban», un apodo). null =
--    el primer nombre de la ficha. No se deriva de otra columna: es una
--    decisión del agente.
alter table public.clientes add column if not exists saludo text;

comment on column public.clientes.saludo is
  'Nombre con el que el agente saluda a este cliente en notas de voz con nombre. null = primer nombre.';

-- 3) Qué unir en cada mensaje. Forma:
--    { "url", "ini", "fin", "gan",          -- trozo del nombre (o saludo '*')
--      "g_ini", "g_fin", "g_gan",           -- recorte de la nota general (media_url)
--      "pausa" }                             -- segundos entre las dos partes
--    Si el worker no logra unir, marca error y NO envía (decisión de Sanviv).
alter table public.mensajes_programados add column if not exists audio_nombre jsonb;

comment on column public.mensajes_programados.audio_nombre is
  'Nota de voz con nombre: el worker une este trozo antes de media_url. Si falla la unión, error y no se envía.';

-- 4) El trozo debe ser de la biblioteca del MISMO dueño del mensaje y venir
--    con una nota de voz. El panel ya lo arma así; esto cubre llamadas directas.
create or replace function public.mensaje_audio_nombre_valido()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.audio_nombre is null then return new; end if;
  if new.media_url is null or new.media_url !~* '\.(webm|m4a|ogg|oga|opus|mp3|aac|wav)(\?|$)' then
    raise exception 'El nombre solo se puede unir a una nota de voz.' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from audios_nombre a
                  where a.owner_id = new.owner_id and a.url = new.audio_nombre->>'url') then
    raise exception 'Ese nombre grabado no es tuyo o ya no existe. Recarga la página y vuelve a enviar.'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger mensajes_audio_nombre
  before insert or update of audio_nombre, media_url, owner_id on public.mensajes_programados
  for each row execute function public.mensaje_audio_nombre_valido();

-- 5) La limpieza mensual (sql 90) borra lo que ningún registro cita: los
--    nombres grabados son vigentes por definición (se reutilizan meses
--    después), y un nombre regrabado sigue citado por mensajes pendientes.
create or replace function public.multimedia_para_limpiar(dias integer default 30)
 returns table(bucket text, nombre text, bytes bigint, subido timestamp with time zone)
 language sql stable security definer set search_path to ''
as $function$
  with corte as (select now() - make_interval(days => dias) c),
  txt as (
    select to_jsonb(t)::text x from public.plantillas_lead t
    union all select to_jsonb(t)::text from public.plantillas_seguimiento t
    union all select to_jsonb(t)::text from public.invitaciones_agente t
    union all select to_jsonb(t)::text from public.config t
    union all select to_jsonb(t)::text from public.seguimiento_versiones t
    union all select to_jsonb(t)::text from public.segmentos t
    union all select to_jsonb(t)::text from public.avisos t
    union all select to_jsonb(t)::text from public.audios_nombre t
    union all select to_jsonb(t)::text from public.actividades t, corte where t.inicio >= corte.c
    union all select to_jsonb(t)::text from public.campanas t, corte
      where greatest(t.created_at, t.enviar_en) >= corte.c
    union all select concat_ws(' ', t.imagen_url, t.media_url, t.texto, t.audio_nombre::text)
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
$function$;
