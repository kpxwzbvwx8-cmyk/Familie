-- Neue Funktion „Karte“: Standort teilen (freiwillig), Wiedersehens-Timer, Durchhalte-Zähler.

-- 1) Bei der Familie mit den Team-Maskottchen ist die Karte von Haus aus aktiv.
--    (Der Familien-Code steht so nicht im öffentlichen App-Code.)
update public.app_secrets
set value = value || jsonb_build_object('features', coalesce(value->'features', '{}'::jsonb) || '{"karte": true}'::jsonb)
where key = 'team_mascots';

-- 2) Einstellungen für das Wiedersehen – eine Zeile je Familie, alle Mitglieder dürfen sie ändern.
create table public.family_reunion (
  family_id integer primary key default public.current_family_id() references public.family on delete cascade,
  traveler uuid references public.profiles (id) on delete set null,
  leave_day smallint not null default 1 check (leave_day between 1 and 7),
  leave_time time not null default '05:00',
  arrive_day smallint not null default 5 check (arrive_day between 1 and 7),
  arrive_time time not null default '16:00',
  since date not null default '2025-07-01' check (since <= current_date),
  home_lat double precision check (home_lat between -90 and 90),
  home_lng double precision check (home_lng between -180 and 180),
  updated_at timestamptz not null default now()
);
alter table public.family_reunion enable row level security;
revoke all on public.family_reunion from public, anon, authenticated;
grant select, insert, update on public.family_reunion to authenticated;
create policy reunion_read on public.family_reunion for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy reunion_create on public.family_reunion for insert to authenticated
  with check (family_id = (select public.current_family_id()) and public.is_member());
create policy reunion_edit on public.family_reunion for update to authenticated
  using (family_id = (select public.current_family_id()))
  with check (family_id = (select public.current_family_id()));

-- 3) Zuletzt geteilter Standort – nur EIN Punkt pro Person, freiwillig, jederzeit löschbar.
create table public.user_locations (
  user_id uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  family_id integer not null default public.current_family_id() references public.family on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy real check (accuracy >= 0),
  updated_at timestamptz not null default now()
);
alter table public.user_locations enable row level security;
revoke all on public.user_locations from public, anon, authenticated;
grant select, insert, update, delete on public.user_locations to authenticated;
create policy loc_read on public.user_locations for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy loc_create on public.user_locations for insert to authenticated
  with check (user_id = auth.uid() and family_id = (select public.current_family_id()) and public.is_member());
create policy loc_edit on public.user_locations for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and family_id = (select public.current_family_id()));
create policy loc_delete on public.user_locations for delete to authenticated
  using (user_id = auth.uid());

alter publication supabase_realtime add table public.user_locations, public.family_reunion;

-- 4) Wer die Einwilligung widerruft, dessen Standort verschwindet sofort.
create or replace function public.set_privacy_consent(p_version text, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or p_version is distinct from public.privacy_notice_version() or p_accept is null then
    raise exception 'Bitte lade den aktuellen Datenschutzhinweis.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 1));
  if p_accept then
    insert into public.privacy_consents(user_id, notice_version) values (auth.uid(), p_version)
      on conflict (user_id, notice_version) where withdrawn_at is null do nothing;
  else
    update public.privacy_consents set withdrawn_at = now() where user_id = auth.uid()
      and notice_version = p_version and withdrawn_at is null;
    delete from public.push_subscriptions where user_id = auth.uid();
    delete from public.calendar_feeds where user_id = auth.uid();
    delete from public.device_pairings where user_id = auth.uid();
    delete from public.user_locations where user_id = auth.uid();
  end if;
end;
$$;
