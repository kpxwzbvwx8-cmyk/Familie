-- Fest eingebettete Notizen folgen dem Original: Wer die Original-Notiz sehen kann (Besitzer/Eingeladene),
-- bringt beim Hochladen alle festen Einbettungen auf den neuen Stand. Empfänger können dort weiterhin nur abhaken.

create or replace function public.refresh_message_note(
  p_message uuid, p_revision integer, p_index integer, p_note jsonb, p_checks boolean[]
) returns public.messages
language plpgsql security definer set search_path = ''
as $$
declare
  m public.messages;
  cur jsonb;
  src public.notes;
begin
  select * into m from public.messages
   where id = p_message and family_id = public.current_family_id() for update;
  if m.id is null then raise exception 'Aufgabe nicht gefunden'; end if;
  if m.edit_revision is distinct from p_revision then raise exception 'Die Aufgabe wurde inzwischen geändert. Bitte öffne sie erneut.'; end if;
  if jsonb_typeof(p_note) is distinct from 'object' or p_checks is null then raise exception 'Ungültige Notiz'; end if;
  cur := case when p_index = 0 then m.attached_note else m.additional_notes -> (p_index - 1) end;
  if cur is null then raise exception 'Notiz nicht gefunden'; end if;
  if m.author_id is distinct from auth.uid() then
    -- sonst nur, wer die Original-Notiz sehen darf
    select * into src from public.notes n where n.id = (cur->>'source')::uuid and public.note_visible(n.owner_id, n.shared_with);
    if src.id is null or (p_note->>'source') is distinct from (cur->>'source') then
      raise exception 'Nur wer die Original-Notiz bearbeiten darf, kann sie aktualisieren';
    end if;
  end if;
  if p_index = 0 then
    update public.messages set attached_note = p_note, note_checks = p_checks, edit_revision = m.edit_revision + 1
     where id = m.id returning * into m;
  else
    update public.messages set additional_notes = jsonb_set(m.additional_notes, array[(p_index - 1)::text], p_note),
           note_checks = p_checks, edit_revision = m.edit_revision + 1
     where id = m.id returning * into m;
  end if;
  return m;
end;
$$;

create or replace function public.refresh_event_note(
  p_event uuid, p_attachment uuid, p_title text, p_content text, p_check_count integer
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e public.events;
  att jsonb;
  src public.notes;
  pos int;
begin
  select * into e from public.events where id = p_event and family_id = public.current_family_id() for update;
  if e.id is null then raise exception 'Eintrag nicht gefunden'; end if;
  select value, ordinality - 1 into att, pos from jsonb_array_elements(e.attached_notes) with ordinality where value->>'id' = p_attachment::text;
  if att is null then raise exception 'Notiz nicht gefunden'; end if;
  if e.owner_id is distinct from auth.uid() then
    select * into src from public.notes n where n.id = (att->>'source')::uuid and public.note_visible(n.owner_id, n.shared_with);
    if src.id is null then raise exception 'Nur wer die Original-Notiz bearbeiten darf, kann sie aktualisieren'; end if;
  end if;
  if p_check_count is null or p_check_count not between 0 and 10000 then raise exception 'Ungültige Checkliste'; end if;
  update public.events
     set attached_notes = jsonb_set(attached_notes, array[pos::text],
           att || jsonb_build_object('title', p_title, 'content', p_content, 'checkCount', p_check_count)),
         notes_revision = notes_revision + 1
   where id = e.id;
  delete from public.event_note_checks where event_id = e.id and note_id = p_attachment and item_index >= p_check_count;
end;
$$;
revoke all on function public.refresh_event_note(uuid, uuid, text, text, integer) from public, anon;
grant execute on function public.refresh_event_note(uuid, uuid, text, text, integer) to authenticated;

-- Termine: auch wer zugesagt hat, darf eingebettete Listen abhaken
create or replace function public.check_event_note_item(p_event uuid,p_occ timestamptz,p_note uuid,p_index integer,p_checked boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare e public.events; n jsonb;
begin
  select * into e from public.events where id=p_event and family_id=public.current_family_id() for update;
  if e.id is null then raise exception 'Eintrag nicht gefunden'; end if;
  if not (auth.uid()=any(e.assignees) or (cardinality(e.assignees)=0 and e.owner_id=auth.uid())
          or (e.kind='event' and exists(select from public.event_invites i where i.event_id=e.id and i.user_id=auth.uid() and i.status='accepted'))) then
    raise exception 'Nur die zuständige Person kann abhaken';
  end if;
  select value into n from jsonb_array_elements(e.attached_notes) where value->>'id'=p_note::text;
  if n is null or p_index is null or p_index<0 or p_index >= (n->>'checkCount')::int or p_checked is null then raise exception 'Listenpunkt nicht gefunden'; end if;
  if not exists(select from public.event_occurrences(e,p_occ,p_occ) o where o=p_occ) then raise exception 'Ungültiges Vorkommen'; end if;
  if exists(select from public.event_done where event_id=p_event and occ=p_occ) then raise exception 'Bitte die Erinnerung zuerst wieder öffnen'; end if;
  insert into public.event_note_checks values (p_event,p_occ,p_note,p_index,p_checked)
    on conflict(event_id,occ,note_id,item_index) do update set checked=excluded.checked;
end;
$$;
