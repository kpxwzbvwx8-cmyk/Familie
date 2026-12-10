-- Durchhalte-Zähler zählt ab Mitte Juni 2024 (statt Juli 2025)
alter table public.family_reunion alter column since set default '2024-06-15';
update public.family_reunion set since = '2024-06-15' where since = '2025-07-01';
