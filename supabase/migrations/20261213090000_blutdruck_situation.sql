-- Blutdruck-Protokoll: Situation bei jeder Messung (Schnellauswahl), damit sich Werte vergleichen lassen.
-- Die freie Beschreibung steht weiterhin in "note".
alter table public.bp_readings add column if not exists situation text[] not null default '{}';
alter table public.bp_readings drop constraint if exists bp_situation_len;
alter table public.bp_readings add constraint bp_situation_len check (cardinality(situation) <= 12);
