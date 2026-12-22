-- Strafkatalog: frei wählbares Bild je Grund (Bilderset in der App, 'none' = bewusst kein Bild)
alter table public.strike_rules add column if not exists icon text;
alter table public.strike_rules drop constraint if exists strike_rules_icon_check;
alter table public.strike_rules add constraint strike_rules_icon_check check (icon is null or icon ~ '^[a-z0-9-]{1,30}$');

create or replace function public.set_rule_icon(p_rule uuid, p_icon text)
returns public.strike_rules
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.strike_rules;
begin
  if not public.is_member() then raise exception 'Kein Mitglied'; end if;
  p_icon := nullif(trim(coalesce(p_icon, '')), '');
  if p_icon is not null and p_icon !~ '^[a-z0-9-]{1,30}$' then raise exception 'Ungültiges Bild'; end if;
  update public.strike_rules set icon = p_icon
   where id = p_rule and family_id = public.current_family_id()
  returning * into r;
  if r.id is null then raise exception 'Grund nicht gefunden'; end if;
  return r;
end;
$$;
revoke all on function public.set_rule_icon(uuid, text) from public, anon;
grant execute on function public.set_rule_icon(uuid, text) to authenticated;
