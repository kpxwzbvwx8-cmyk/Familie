-- Zuverlässigere Benachrichtigungen
--  * push_gone: Anmeldungen, die der Push-Dienst als abgelaufen gemeldet hat (404/410).
--    Meldet ein Gerät so eine Anmeldung erneut an, antwortet save_push_subscription mit „true“
--    und das Gerät holt sich eine frische Anmeldung.
--  * bp_push_status: für das Blutdruck-Protokoll – wer hat wie viele Geräte angemeldet?
create table if not exists public.push_gone (
  endpoint text primary key,
  gone_at timestamptz not null default now()
);
alter table public.push_gone enable row level security;
revoke all on public.push_gone from public, anon, authenticated;

drop function if exists public.save_push_subscription(jsonb);
create function public.save_push_subscription(p_subscription jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  ep text := p_subscription ->> 'endpoint';
begin
  if not public.is_member() then
    raise exception 'Kein Mitglied';
  end if;
  if ep is null then
    raise exception 'Ungültiges Abonnement';
  end if;
  if exists (select 1 from public.push_gone where endpoint = ep) then
    return true; -- abgelaufen: Gerät soll sich neu anmelden
  end if;
  insert into public.push_subscriptions (endpoint, user_id, subscription)
  values (ep, auth.uid(), p_subscription)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, subscription = excluded.subscription, created_at = now();
  delete from public.push_gone where gone_at < now() - interval '90 days';
  return false;
end;
$$;
revoke all on function public.save_push_subscription(jsonb) from public, anon;
grant execute on function public.save_push_subscription(jsonb) to authenticated;

create or replace function public.bp_push_status()
returns table (user_id uuid, devices integer, consent boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.family_feature('sih') then
    raise exception 'Nicht freigeschaltet';
  end if;
  return query
    select p.id,
      (select count(*)::integer from public.push_subscriptions s where s.user_id = p.id),
      exists (select 1 from public.privacy_consents c
               where c.user_id = p.id and c.notice_version = public.privacy_notice_version() and c.withdrawn_at is null)
    from public.profiles p
    where p.family_id = public.current_family_id();
end;
$$;
revoke all on function public.bp_push_status() from public, anon;
grant execute on function public.bp_push_status() to authenticated;
