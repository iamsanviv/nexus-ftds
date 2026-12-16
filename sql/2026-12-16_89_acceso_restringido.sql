-- Reapertura con acceso restringido (pedido de Sanviv, 16/12/2026).
--
-- Solo entran el administrador y las cuentas de `acceso_permitido`. El sistema
-- no explica por qué: a los demás el panel les dice «Acceso no permitido».
-- La lista va por cuenta y no se deriva de `aportes`: esa tabla quedó vacía con
-- la pausa de pagos (02/12) y Sanviv eligió a mano quién entra.
--
-- Dónde se sostiene (el panel no es frontera de seguridad):
--   · una política RESTRICTIVA en cada tabla de `public`: se suma con AND a las
--     políticas que ya existen, así que sin tocar ninguna, quien no tenga
--     acceso no lee ni escribe nada aunque llame a la API directo;
--   · `aprobado()` también exige acceso, para las RPC SECURITY DEFINER que ya
--     preguntaban por él (esas saltan el RLS);
--   · `exigir_acceso` antes de insertar mensajes, seguimientos y campañas:
--     cubre también lo que crea el servidor con service_role (crons, IA,
--     generadores), que salta el RLS. Desde el servidor no lanza error: deja
--     el mensaje cancelado con «omitido:» para no tumbar un lote que incluya
--     cuentas con acceso ni disparar avisos de fallo.
--
-- También quita el límite de envío (pedido del mismo día):
--   · `tope_diario` devuelve null para todos; el worker de VM1 ya lee esa RPC
--     (null = sin tope diario), así que no hay que tocar el servidor;
--   · sale el trigger del tope mensual de 45.000 (`mensajes_tope_masivo`).
--
-- Agregar a alguien:  insert into public.acceso_permitido (owner_id, nota) values ('<uuid>', 'Nombre');
-- Quitar a alguien:   delete from public.acceso_permitido where owner_id = '<uuid>';
-- Abrir a todos de nuevo: drop policy acceso_restringido en cada tabla (ver bloque «Deshacer» al final).

create table if not exists public.acceso_permitido (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  nota text,
  agregado_en timestamptz not null default now()
);
alter table public.acceso_permitido enable row level security;
-- Sin políticas propias: solo se cambia con service_role (SQL de Sanviv).

create or replace function public.tiene_acceso(p_owner uuid)
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.profiles where id = p_owner and role = 'admin')
      or exists (select 1 from public.acceso_permitido where owner_id = p_owner);
$$;
-- authenticated necesita ejecutarla: la evalúan las políticas con sus permisos.
revoke all on function public.tiene_acceso(uuid) from public, anon;
grant execute on function public.tiene_acceso(uuid) to authenticated, service_role;

-- Para el panel: decide la pantalla «Acceso no permitido» antes de leer nada
-- (sin acceso, ni el propio perfil se puede leer).
create or replace function public.tengo_acceso()
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select public.tiene_acceso(auth.uid());
$$;
revoke all on function public.tengo_acceso() from public, anon;
grant execute on function public.tengo_acceso() to authenticated;

create or replace function public.aprobado()
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select coalesce((select aprobado from public.profiles where id = auth.uid()), false)
     and public.tiene_acceso(auth.uid());
$$;

-- Política restrictiva en todas las tablas de `public` (todas tienen RLS).
-- `(select …)` hace que se evalúe una vez por consulta y no por fila.
do $$
declare t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
  loop
    execute format('drop policy if exists acceso_restringido on public.%I', t.relname);
    execute format(
      'create policy acceso_restringido on public.%I as restrictive for all to authenticated
         using ((select public.tiene_acceso(auth.uid())))
         with check ((select public.tiene_acceso(auth.uid())))', t.relname);
  end loop;
end $$;

create or replace function public.exigir_acceso()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
begin
  if public.tiene_acceso(new.owner_id) then
    return new;
  end if;
  if auth.uid() is not null then
    raise exception 'SIN_ACCESO: acceso no permitido' using errcode = 'P0001';
  end if;
  if tg_table_name = 'mensajes_programados' then
    new.estado := 'cancelado';
    new.error := 'omitido: acceso no permitido';
  end if;
  return new;
end;
$$;
revoke all on function public.exigir_acceso() from public, anon, authenticated;

drop trigger if exists mensajes_exige_acceso on public.mensajes_programados;
create trigger mensajes_exige_acceso before insert on public.mensajes_programados
  for each row execute function public.exigir_acceso();
drop trigger if exists seguimientos_exige_acceso on public.seguimientos;
create trigger seguimientos_exige_acceso before insert on public.seguimientos
  for each row execute function public.exigir_acceso();
drop trigger if exists campanas_exige_acceso on public.campanas;
create trigger campanas_exige_acceso before insert on public.campanas
  for each row execute function public.exigir_acceso();

-- Sin límite de envío.
create or replace function public.tope_diario(p_owner uuid)
returns int
language sql stable security definer
set search_path to 'public'
as $$
  select null::int;
$$;
drop trigger if exists mensajes_tope_masivo on public.mensajes_programados;

-- Quiénes entran (elegidos por Sanviv el 16/12/2026). El admin entra siempre.
insert into public.acceso_permitido (owner_id, nota) values
  ('a46e1b7b-f688-462d-a4b1-79fc97c087fb', 'Leonardo Angarita'),
  ('6126f6cb-affc-4538-9935-750bf3412dfd', 'María José Guzmán (Majo Guzman)'),
  ('2de29e3d-b897-4ee7-ac29-d7287743c287', 'Mateo Tabares'),
  ('200f9868-b579-495b-932d-4ec1d34382f9', 'Santiago Lemus'),
  ('f002dd18-4ae1-4a47-ba32-53fd449f7095', 'Sebastián Ceballos')
on conflict (owner_id) do nothing;

-- Deshacer (abrir a todos otra vez), por si hace falta:
-- do $$ declare t record; begin
--   for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
--             where n.nspname = 'public' and c.relkind = 'r'
--   loop execute format('drop policy if exists acceso_restringido on public.%I', t.relname); end loop;
-- end $$;
-- drop trigger mensajes_exige_acceso on public.mensajes_programados;
-- drop trigger seguimientos_exige_acceso on public.seguimientos;
-- drop trigger campanas_exige_acceso on public.campanas;
-- create or replace function public.aprobado() returns boolean language sql stable security definer
--   set search_path to 'public' as $f$ select coalesce((select aprobado from public.profiles where id = auth.uid()), false) $f$;
