-- Eingebettete Notizen merken sich ihre Original-Notiz („source“), damit man aus einer Erinnerung
-- direkt zur Notiz springen und sie dort bearbeiten kann. (Aufgaben speichern die Quelle im Client.)
create or replace function public.save_event_with_notes(
  p_id uuid, p_title text, p_location text, p_description text, p_all_day boolean,
  p_start timestamptz, p_end timestamptz, p_reminders jsonb, p_invitees uuid[],
  p_kind text, p_assignees uuid[], p_recurrence jsonb, p_photos text[],
  p_notes jsonb, p_notes_revision integer,
  p_split_id uuid default null, p_split_occ timestamptz default null, p_single boolean default false
) returns public.events language plpgsql security definer set search_path = '' as $$
declare
  previous public.events;
  saved public.events;
  source public.notes;
  choice jsonb;
  attachment jsonb;
  attachments jsonb := '[]';
  next_slot integer;
begin
  if not public.is_member() then raise exception 'Kein Mitglied'; end if;
  if jsonb_typeof(p_notes) is distinct from 'array' or jsonb_array_length(p_notes) > 30 then
    raise exception 'Bitte bis zu 30 Notizen auswählen.';
  end if;
  if coalesce(p_split_id,p_id) is not null then
    select * into previous from public.events where id=coalesce(p_split_id,p_id)
      and family_id=public.current_family_id() and owner_id=auth.uid() for update;
    if previous.id is null then raise exception 'Nur der Ersteller kann den Eintrag bearbeiten'; end if;
    if previous.notes_revision is distinct from p_notes_revision then
      raise exception 'Die eingebetteten Notizen wurden geändert. Bitte den Eintrag erneut öffnen.';
    end if;
  end if;
  saved := public.save_event_with_photos(p_id,p_title,p_location,p_description,p_all_day,
    p_start,p_end,p_reminders,p_invitees,p_kind,p_assignees,p_recurrence,p_photos,p_split_id,p_split_occ,p_single);
  select coalesce(max((n->>'slot')::int),0) into next_slot from jsonb_array_elements(coalesce(previous.attached_notes,'[]')) n;
  for choice in select value from jsonb_array_elements(p_notes) loop
    if choice ? 'keep' then
      select n into attachment from jsonb_array_elements(previous.attached_notes) n where n->>'id'=choice->>'keep';
      if attachment is null then raise exception 'Eine eingebettete Notiz ist nicht mehr vorhanden.'; end if;
      if saved.id <> previous.id and attachment->>'photoSource' is not null then
        insert into public.card_photos(event_id,slot,photos)
          select saved.id,p.slot,p.photos from public.card_photos p
          where p.event_id=previous.id and p.slot=(attachment->>'slot')::int;
      end if;
    else
      select * into source from public.notes n where n.id=(choice->>'note_id')::uuid
        and n.family_id=public.current_family_id() and public.note_visible(n.owner_id,n.shared_with) for share;
      if source.id is null then raise exception 'Die Notiz ist nicht mehr verfügbar.'; end if;
      if source.updated_at is distinct from (choice->>'updated_at')::timestamptz then
        raise exception 'Die Notiz wurde geändert. Bitte die Auswahl erneut öffnen.';
      end if;
      if coalesce((choice->>'check_count')::int,-1) not between 0 and 10000 then raise exception 'Ungültige Checkliste'; end if;
      next_slot := next_slot + 1;
      attachment := jsonb_build_object('id',gen_random_uuid(),'slot',next_slot,'title',source.title,
        'content',source.content,'paper',source.paper,'drawing',source.drawing,'checkCount',(choice->>'check_count')::int,
        'source',source.id);
      if source.has_photos then
        attachment := attachment || jsonb_build_object('photoSource',source.id);
        insert into public.card_photos(event_id,slot,photos)
          select saved.id,next_slot,p.photos from public.card_photos p where p.note_id=source.id;
      end if;
    end if;
    if attachments @> jsonb_build_array(jsonb_build_object('id',attachment->>'id')) then raise exception 'Notiz doppelt ausgewählt'; end if;
    attachments := attachments || jsonb_build_array(attachment);
  end loop;
  update public.events set attached_notes=attachments, notes_revision=notes_revision+1 where id=saved.id returning * into saved;
  delete from public.card_photos p where p.event_id=saved.id and p.slot>0
    and not exists(select from jsonb_array_elements(attachments) n where (n->>'slot')::int=p.slot);
  if saved.id is distinct from previous.id and previous.id is not null then
    insert into public.event_note_checks
      select saved.id,c.occ,c.note_id,c.item_index,c.checked from public.event_note_checks c
      where c.event_id=previous.id and c.occ>=p_split_occ and (not p_single or c.occ=p_split_occ)
        and exists(select from jsonb_array_elements(attachments) n where (n->>'id')::uuid=c.note_id);
  end if;
  return saved;
end;
$$;
