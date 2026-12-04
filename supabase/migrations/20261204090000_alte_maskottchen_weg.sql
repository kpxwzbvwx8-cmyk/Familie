-- Die früher automatisch importierten Tierpässe (Speedy, Idefix) sind doppelt:
-- die Familie hat beide inzwischen selbst als Haustiere angelegt.
-- Import abschalten (sonst legt jede Veröffentlichung sie neu an) und die
-- Import-Kopien entfernen – aber nur, wenn ein selbst angelegtes Tier gleichen Namens existiert.
create or replace function public.import_team_pets() returns void
language plpgsql security definer set search_path = '' as $$ begin end $$;
revoke all on function public.import_team_pets() from public, anon, authenticated;

delete from public.pets old
where old.legacy_profile->>'id' in ('pokemon-speedy', 'pokemon-idefix')
  and exists (select 1 from public.pets own
              where own.family_id = old.family_id and own.legacy_profile is null
                and lower(btrim(own.name)) = lower(btrim(old.name)));
