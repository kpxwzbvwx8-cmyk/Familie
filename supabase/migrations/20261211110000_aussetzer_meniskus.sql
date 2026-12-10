-- Karate-Kid-Familie: Krankschreibung (Meniskusriss) 14.08.–30.10.2026 als Aussetzer eintragen
insert into public.family_reunion(family_id)
select f.id from public.family f
join public.app_secrets t on t.key = 'team_mascot_code' and f.code = upper(btrim(t.value #>> '{}'))
on conflict (family_id) do nothing;

update public.family_reunion r
set pauses = r.pauses || '[{"from":"2026-08-14","to":"2026-10-30","kind":"krank","note":"Meniskusriss"}]'::jsonb
from public.family f
join public.app_secrets t on t.key = 'team_mascot_code' and f.code = upper(btrim(t.value #>> '{}'))
where r.family_id = f.id
  and not r.pauses @> '[{"from":"2026-08-14","to":"2026-10-30"}]'::jsonb;
