-- =====================================================================
--  Versiones del seguimiento de una actividad: «para todos» / «solo mía»,
--  y por grupos de nivel (Beca, Lead, VIP, Platino, Oro).
--  Pedido de Sanviv (09/12/2026), mockups aprobados ese día.
-- =====================================================================
--
--  QUÉ FALTABA
--
--  El seguimiento de una actividad (invitación + recordatorio 1 h, 15 min,
--  enlace y confirmación) era uno solo:
--    · la invitación salía de la actividad (`msg_invitacion`, `imagen`,
--      `serie_invitacion`) o de `invitaciones_agente` (la del agente);
--    · los recordatorios, de `plantillas_seguimiento` de quien programa,
--      iguales en TODAS sus actividades.
--  Quien publica una actividad compartida no podía tener una versión solo
--  suya sin cambiársela a todos, ni hablarle distinto a un Beca que a un VIP.
--
--  QUÉ GUARDA
--
--  Una fila = una versión: de quién (`owner_id`), para quién (`alcance`:
--  'todos' = la que reciben los que programan la actividad; 'propia' = solo
--  los envíos de su dueño) y qué niveles (`niveles`; vacío = General).
--  `data` trae solo lo que se escribió para esa versión; lo que falta se
--  hereda, mensaje por mensaje (decisión de Sanviv):
--
--    propia del grupo → propia General → todos del grupo → todos General
--      → (invitación) la de la actividad / (resto) la plantilla del que envía
--
--  La invitación General «para todos» sigue en las columnas de `actividades`
--  y la propia General de quien NO es dueño sigue en `invitaciones_agente`:
--  no se mueve nada que ya funciona.
--
--  `cambios` guarda cuándo se escribió cada mensaje: si el dueño cambia uno
--  «para todos» que un agente ya tiene suyo, gana el del agente y el panel le
--  avisa (Sanviv eligió «gana la del agente»).
--
--  REGLAS QUE SOSTIENE LA BASE
--    · un nivel está en UN solo grupo por (actividad, dueño, alcance), y hay
--      una sola General: trigger `seg_versiones_check`;
--    · solo el dueño de la actividad escribe la versión 'todos';
--    · cada quien escribe solo lo suyo; las 'todos' las lee quien ve la
--      actividad; las 'propia' solo su dueño (como invitaciones_agente).
--
--  Políticas POR COMANDO, no FOR ALL (ver sql/2026-08-12_16).
-- =====================================================================

create table if not exists public.seguimiento_versiones (
  id           uuid primary key default gen_random_uuid(),
  actividad_id uuid not null references public.actividades(id) on delete cascade,
  owner_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  alcance      text not null check (alcance in ('todos', 'propia')),
  niveles      text[] not null default '{}'
               check (niveles <@ array['Beca','Lead','VIP','Platino','Oro']::text[]),
  data         jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  cambios      jsonb not null default '{}'::jsonb check (jsonb_typeof(cambios) = 'object'),
  actualizado  timestamptz not null default now()
);

create index if not exists seg_versiones_act on public.seguimiento_versiones (actividad_id);

comment on table public.seguimiento_versiones is
  'Versiones del seguimiento de una actividad: para todos o propia, General (niveles vacio) o por grupo de niveles. data trae solo lo escrito; lo demas se hereda mensaje por mensaje.';

-- Niveles ordenados y sin repetir (así dos grupos iguales se reconocen), y un
-- nivel en un solo grupo por (actividad, dueño, alcance).
create or replace function public.seg_versiones_check() returns trigger
language plpgsql as $$
begin
  new.niveles := coalesce((select array_agg(distinct x order by x) from unnest(new.niveles) x), '{}');
  new.actualizado := now();
  if exists (
    select 1 from public.seguimiento_versiones v
    where v.actividad_id = new.actividad_id and v.owner_id = new.owner_id
      and v.alcance = new.alcance and v.id <> new.id
      and ((cardinality(v.niveles) = 0 and cardinality(new.niveles) = 0)
           or v.niveles && new.niveles)
  ) then
    raise exception 'NIVEL_EN_OTRO_GRUPO' using errcode = '23505';
  end if;
  return new;
end $$;

drop trigger if exists seg_versiones_check on public.seguimiento_versiones;
create trigger seg_versiones_check before insert or update on public.seguimiento_versiones
  for each row execute function public.seg_versiones_check();

alter table public.seguimiento_versiones enable row level security;

create policy seg_versiones_sel on public.seguimiento_versiones for select using (
  owner_id = auth.uid()
  or (alcance = 'todos' and exists (select 1 from public.actividades a where a.id = actividad_id))
);

create policy seg_versiones_ins on public.seguimiento_versiones for insert with check (
  owner_id = auth.uid()
  and exists (select 1 from public.actividades a where a.id = actividad_id
              and (alcance = 'propia' or a.owner_id = auth.uid()))
);

create policy seg_versiones_upd on public.seguimiento_versiones for update
  using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (select 1 from public.actividades a where a.id = actividad_id
                and (alcance = 'propia' or a.owner_id = auth.uid()))
  );

create policy seg_versiones_del on public.seguimiento_versiones for delete
  using (owner_id = auth.uid());
