-- Fest eingebettete Notiz in einer Aufgabe auf den neuesten Stand bringen (nur der Urheber der Aufgabe).
-- Die Empfänger können danach weiterhin nur abhaken.
create or replace function public.refresh_message_note(
  p_message uuid, p_revision integer, p_index integer, p_note jsonb, p_checks boolean[]
) returns public.messages
language plpgsql security definer set search_path = ''
as $$
declare
  m public.messages;
begin
  select * into m from public.messages
   where id = p_message and family_id = public.current_family_id() for update;
  if m.id is null then raise exception 'Aufgabe nicht gefunden'; end if;
  if m.author_id is distinct from auth.uid() then raise exception 'Nur wer die Aufgabe erstellt hat, kann die Notiz aktualisieren'; end if;
  if m.edit_revision is distinct from p_revision then raise exception 'Die Aufgabe wurde inzwischen geändert. Bitte öffne sie erneut.'; end if;
  if jsonb_typeof(p_note) is distinct from 'object' or p_checks is null then raise exception 'Ungültige Notiz'; end if;
  if p_index = 0 then
    if m.attached_note is null then raise exception 'Notiz nicht gefunden'; end if;
    update public.messages set attached_note = p_note, note_checks = p_checks, edit_revision = m.edit_revision + 1
     where id = m.id returning * into m;
  elsif p_index between 1 and jsonb_array_length(m.additional_notes) then
    update public.messages set additional_notes = jsonb_set(m.additional_notes, array[(p_index - 1)::text], p_note),
           note_checks = p_checks, edit_revision = m.edit_revision + 1
     where id = m.id returning * into m;
  else
    raise exception 'Notiz nicht gefunden';
  end if;
  return m;
end;
$$;
revoke all on function public.refresh_message_note(uuid, integer, integer, jsonb, boolean[]) from public, anon;
grant execute on function public.refresh_message_note(uuid, integer, integer, jsonb, boolean[]) to authenticated;
