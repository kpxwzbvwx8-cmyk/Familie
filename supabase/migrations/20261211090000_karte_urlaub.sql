-- Urlaub/Pausen für den Durchhalte-Zähler: Liste von {from, to, note} (Datum als YYYY-MM-DD)
alter table public.family_reunion add column if not exists pauses jsonb not null default '[]'::jsonb;
