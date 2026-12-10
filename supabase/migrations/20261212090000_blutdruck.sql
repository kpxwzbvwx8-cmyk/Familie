-- Vorübergehende Funktion „Blutdruck-Protokoll“ (Schwangerschaftshochdruck) – nur für die Familie mit den Team-Maskottchen.
-- Gesundheitsdaten: nur die eigene Familie sieht sie, und nur wenn die Funktion für die Familie freigeschaltet ist.

-- 1) Funktion für die Familie freischalten (Familien-Code steht nicht im öffentlichen App-Code)
update public.app_secrets
set value = value || jsonb_build_object('features', coalesce(value->'features', '{}'::jsonb) || '{"sih": true}'::jsonb)
where key = 'team_mascots';

create or replace function public.family_feature(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((public.get_family_team()->'features'->>p_name)::boolean, false)
$$;
revoke all on function public.family_feature(text) from public, anon;
grant execute on function public.family_feature(text) to authenticated;

-- 2) Einstellungen (eine Zeile je Familie)
create table public.bp_settings (
  family_id integer primary key default public.current_family_id() references public.family on delete cascade,
  active boolean not null default true,
  times text[] not null default '{09:00,13:00,17:00,21:00}' check (cardinality(times) between 1 and 8),
  lead_min smallint not null default 10 check (lead_min between 0 and 60),
  person uuid references public.profiles (id) on delete set null,
  notify uuid[],
  due_date date not null default '2027-03-14',
  clinic_phone text check (char_length(clinic_phone) <= 40),
  meds text check (char_length(meds) <= 500),
  doctor_notes text check (char_length(doctor_notes) <= 3000),
  updated_at timestamptz not null default now()
);
alter table public.bp_settings enable row level security;
revoke all on public.bp_settings from public, anon, authenticated;
grant select, insert, update on public.bp_settings to authenticated;
create policy bp_settings_read on public.bp_settings for select to authenticated
  using (family_id = (select public.current_family_id()) and public.family_feature('sih'));
create policy bp_settings_create on public.bp_settings for insert to authenticated
  with check (family_id = (select public.current_family_id()) and public.is_member() and public.family_feature('sih'));
create policy bp_settings_edit on public.bp_settings for update to authenticated
  using (family_id = (select public.current_family_id()) and public.family_feature('sih'))
  with check (family_id = (select public.current_family_id()));

-- 3) Messungen
create table public.bp_readings (
  id bigint generated always as identity primary key,
  family_id integer not null default public.current_family_id() references public.family on delete cascade,
  measured_at timestamptz not null default now(),
  slot_at timestamptz,                         -- geplanter Termin (leer = außerplanmäßig)
  sys1 smallint not null check (sys1 between 50 and 300),
  dia1 smallint not null check (dia1 between 20 and 200),
  pulse1 smallint check (pulse1 between 20 and 250),
  sys2 smallint check (sys2 between 50 and 300),
  dia2 smallint check (dia2 between 20 and 200),
  pulse2 smallint check (pulse2 between 20 and 250),
  weight numeric(5,1) check (weight between 30 and 250),
  symptoms text[] not null default '{}',
  edema text check (edema in ('keine', 'leicht', 'stark')),
  movements text check (movements in ('normal', 'weniger', 'keine', 'unklar')),
  meds text check (char_length(meds) <= 300),
  note text check (char_length(note) <= 1000),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  check ((sys2 is null) = (dia2 is null))
);
create index bp_readings_family_time on public.bp_readings (family_id, measured_at desc);
alter table public.bp_readings enable row level security;
revoke all on public.bp_readings from public, anon, authenticated;
grant select, insert, update, delete on public.bp_readings to authenticated;
create policy bp_read on public.bp_readings for select to authenticated
  using (family_id = (select public.current_family_id()) and public.family_feature('sih'));
create policy bp_create on public.bp_readings for insert to authenticated
  with check (family_id = (select public.current_family_id()) and public.is_member() and public.family_feature('sih'));
create policy bp_edit on public.bp_readings for update to authenticated
  using (family_id = (select public.current_family_id()) and public.family_feature('sih'))
  with check (family_id = (select public.current_family_id()));
create policy bp_delete on public.bp_readings for delete to authenticated
  using (family_id = (select public.current_family_id()) and public.family_feature('sih'));

-- 4) Bereits verschickte Erinnerungen (damit der Minuten-Takt nichts doppelt schickt)
create table public.bp_notices (
  family_id integer not null references public.family on delete cascade,
  slot_at timestamptz not null,
  kind text not null,
  primary key (family_id, slot_at, kind)
);
alter table public.bp_notices enable row level security;
revoke all on public.bp_notices from public, anon, authenticated;

alter publication supabase_realtime add table public.bp_settings, public.bp_readings;

-- 5) Startwerte für die freigeschaltete Familie: messende Person = Janina (falls vorhanden)
insert into public.bp_settings (family_id, person)
select f.id, (select p.id from public.profiles p where p.family_id = f.id and p.first_name ilike 'janina%' order by p.created_at limit 1)
from public.family f
join public.app_secrets target on target.key = 'team_mascot_code' and f.code = upper(btrim(target.value #>> '{}'))
on conflict (family_id) do nothing;
