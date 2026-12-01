-- Hinweise bei Wiederholung an Wochentagen: ein Hinweis kann nur für bestimmte Wochentage gelten ("days": [1,3,5]).
create or replace function public.refresh_event_reminders(p_event uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  e public.events;
  o timestamptz;
  r jsonb;
  t timestamptz;
  lead interval;
  lag interval;
begin
  select * into e from public.events where id=p_event for update;
  if e.id is null then return; end if;
  delete from public.event_reminders where event_id=p_event and sent_at is null;
  select coalesce(greatest(max(e.start_at-public.event_reminder_time(spec,e.start_at)),interval '0'),interval '0') + interval '1 day',
         coalesce(greatest(max(public.event_reminder_time(spec,e.start_at)-e.start_at),interval '0'),interval '0') + interval '1 day'
    into lead,lag from jsonb_array_elements(e.reminders) x(spec);
  for o in select * from public.event_occurrences(e,now()-lag-interval '5 minutes',now()+interval '35 days'+lead) loop
    continue when e.kind='todo' and exists(select from public.event_done d where d.event_id=e.id and d.occ=o);
    for r in select * from jsonb_array_elements(e.reminders) loop
      -- Hinweis nur an bestimmten Wochentagen (ISO: 1 = Montag … 7 = Sonntag)
      continue when jsonb_typeof(r->'days') = 'array'
        and not (r->'days' @> to_jsonb(extract(isodow from (o at time zone 'Europe/Berlin'))::int));
      t := public.event_reminder_time(r,o);
      if t>now()-interval '5 minutes' and t<=now()+interval '35 days' then
        insert into public.event_reminders(event_id,remind_at,label,occ) values(e.id,t,r::text,o)
          on conflict(event_id,remind_at) do nothing;
      end if;
    end loop;
  end loop;
end;
$$;
select public.refresh_event_reminders(id) from public.events where recurrence is not null;
