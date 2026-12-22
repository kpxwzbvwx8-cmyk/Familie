// Minuten-Takt (aufgerufen von pg_cron über pg_net): verschickt Erinnerungen zum Beginn eines Ereignisses,
// Rückmelde-Fristen und die Hinweise der Kalendertermine.
import { admin, cors, json } from '../_shared/common.ts';
import { sendPush } from '../_shared/webpush.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const { data: cfg } = await admin.from('app_secrets').select('value').eq('key', 'tick').maybeSingle();
  if (!cfg || req.headers.get('x-familie-secret') !== cfg.value?.secret) return json({ error: 'Nicht erlaubt' }, 403);

  // Fällige Erinnerungen atomar „abholen“ (nur nicht älter als 2 Stunden, damit nach Ausfällen nichts nachtrudelt)
  const since = new Date(Date.now() - 2 * 3600e3).toISOString();
  const { data: due } = await admin.from('messages')
    .update({ reminder_sent: true })
    .eq('remind_at_start', true).eq('reminder_sent', false)
    .lte('event_at', new Date().toISOString()).gte('event_at', since)
    .select('*');

  let sent = 0;
  for (const msg of due ?? []) {
    const r = await sendPush(msg.family_id, {
      title: `⏰ Jetzt: ${msg.title}`,
      body: msg.description ? msg.description.slice(0, 140) : 'Das Ereignis beginnt.',
      tag: `start-${msg.id}`,
      url: `?tab=start&msg=${msg.id}`,
      urgency: 'dringend',
    }, { high: true });
    sent += r.sent;
  }
  // zu alte, nie verschickte Erinnerungen abhaken
  await admin.from('messages').update({ reminder_sent: true })
    .eq('remind_at_start', true).eq('reminder_sent', false).lt('event_at', since);
  // Rückmelde-Fristen: 1 Stunde vor Ablauf alle erinnern, die noch nicht geantwortet haben (außer dem Urheber)
  const { data: deadlines } = await admin.from('messages')
    .update({ respond_reminder_sent: true })
    .eq('needs_ack', true).eq('respond_reminder_sent', false)
    .not('respond_by', 'is', null)
    .lte('respond_by', new Date(Date.now() + 3600e3).toISOString())
    .select('*');
  let fristen = 0;
  for (const msg of deadlines ?? []) {
    if (Date.parse(msg.respond_by) < Date.now()) continue; // Frist schon vorbei – nicht mehr erinnern
    const { data: answered } = await admin.from('message_responses').select('user_id').eq('message_id', msg.id);
    const done = new Set([msg.author_id, ...(answered ?? []).map((r) => r.user_id)]);
    const { data: members } = await admin.from('profiles').select('id').eq('family_id', msg.family_id);
    const toUsers = (members ?? []).map((m) => m.id).filter((id) => !done.has(id));
    if (!toUsers.length) continue;
    const time = new Date(msg.respond_by).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
    const r = await sendPush(msg.family_id, {
      title: `⏳ Rückmeldung bis ${time}: ${msg.title}`,
      body: 'Noch eine Stunde – bitte antworte in der Aufgabe.',
      tag: `frist-${msg.id}`,
      url: `?tab=start&msg=${msg.id}`,
      urgency: 'wichtig',
    }, { toUsers, high: true });
    sent += r.sent; fristen++;
  }
  // Läuft aus: 12 Stunden vor Deadline / Rückmelde-Frist die Zuständigen warnen (Handlungsbedarf)
  const in12h = new Date(Date.now() + 12 * 3600e3).toISOString();
  const responsibleOf = async (msg: { family_id: number; assignees: string[] | null; author_id: string }) => {
    if (msg.assignees?.length) return msg.assignees;
    const { data } = await admin.from('profiles').select('id').eq('family_id', msg.family_id).neq('id', msg.author_id);
    return (data ?? []).map((p) => p.id as string);
  };
  const fmt = (iso: string) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const left = (iso: string) => {
    const mins = Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 60000));
    return mins < 60 ? `${mins} Minuten` : `${Math.round(mins / 60)} Stunde${Math.round(mins / 60) === 1 ? '' : 'n'}`;
  };
  // gerade erst angelegt → die Aufgabe selbst kam eben schon als Benachrichtigung
  const fresh = (msg: { created_at: string }) => Date.parse(msg.created_at) > Date.now() - 15 * 60e3;
  let auslaufend = 0;
  const { data: dl } = await admin.from('messages')
    .update({ deadline_warned: true })
    .eq('deadline_warned', false).not('deadline_at', 'is', null).is('closed_at', null)
    .lte('deadline_at', in12h)
    .select('*');
  for (const msg of dl ?? []) {
    if (Date.parse(msg.deadline_at) < Date.now() || msg.done_by || fresh(msg)) continue;
    const toUsers = await responsibleOf(msg);
    if (!toUsers.length) continue;
    const r = await sendPush(msg.family_id, {
      title: `⌛ Läuft aus: ${msg.title}`,
      body: `Noch ${left(msg.deadline_at)} bis zur Deadline (${fmt(msg.deadline_at)}) – hier ist Handlungsbedarf!${msg.threat_strike ? ' 😈 Sonst gibt es einen Strich.' : ''}`,
      tag: `expiry-${msg.id}`,
      url: `?tab=start&msg=${msg.id}`,
      urgency: 'dringend',
    }, { toUsers, high: true });
    sent += r.sent; auslaufend++;
  }
  const { data: rb } = await admin.from('messages')
    .update({ respond_warned: true })
    .eq('respond_warned', false).eq('needs_ack', true).not('respond_by', 'is', null)
    .lte('respond_by', in12h)
    .select('*');
  for (const msg of rb ?? []) {
    if (Date.parse(msg.respond_by) < Date.now() || msg.closed_at || fresh(msg)) continue;
    const { data: answered } = await admin.from('message_responses').select('user_id').eq('message_id', msg.id);
    const done = new Set((answered ?? []).map((r) => r.user_id));
    const toUsers = (await responsibleOf(msg)).filter((id) => !done.has(id));
    if (!toUsers.length) continue;
    const r = await sendPush(msg.family_id, {
      title: `⌛ Läuft aus: ${msg.title}`,
      body: `Noch ${left(msg.respond_by)} für deine Rückmeldung (bis ${fmt(msg.respond_by)}) – bitte antworte!`,
      tag: `expiry-${msg.id}`,
      url: `?tab=start&msg=${msg.id}`,
      urgency: 'dringend',
    }, { toUsers, high: true });
    sent += r.sent; auslaufend++;
  }
  // Kalender-Hinweise: an den Ersteller und alle, die zugesagt haben
  const { data: evDue } = await admin.from('event_reminders')
    .update({ sent_at: new Date().toISOString() })
    .is('sent_at', null)
    .lte('remind_at', new Date().toISOString()).gte('remind_at', since)
    .select('*');
  let termine = 0;
  for (const rem of evDue ?? []) {
    const { data: ev } = await admin.from('events').select('*').eq('id', rem.event_id).maybeSingle();
    if (!ev) continue;
    const { data: acc } = await admin.from('event_invites').select('user_id').eq('event_id', ev.id).eq('status', 'accepted');
    // Erinnerungen gehen an die Zuständigen, Termine an Ersteller + Zugesagte
    const toUsers = ev.kind === 'todo'
      ? (ev.assignees?.length ? ev.assignees : [ev.owner_id])
      : [ev.owner_id, ...(acc ?? []).map((a) => a.user_id)];
    const occStart = rem.occ ?? ev.start_at;
    const mins = Math.round((Date.parse(occStart) - Date.now()) / 60000);
    const when = ev.all_day
      ? (mins <= 0 ? 'heute' : mins < 1440 * 1.5 ? 'morgen' : `in ${Math.round(mins / 1440)} Tagen`)
      : mins <= 0 ? 'jetzt' : mins < 60 ? `in ${mins} Minuten` : mins < 1440 ? `in ${Math.round(mins / 60)} Stunden` : `in ${Math.round(mins / 1440)} Tagen`;
    const time = ev.all_day ? 'ganztägig' : new Date(occStart).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const alarm = ev.reminders?.some((r: { tone?: string }) => r.tone);
    const r = await sendPush(ev.family_id, {
      title: `${alarm ? '⏰ Pokégear-Wecker: ' : ev.kind === 'todo' ? '🔔 Erinnerung: ' : '📅 '}${ev.title} – ${when}`,
      body: [time, ev.location ? `📍 ${ev.location}` : ''].filter(Boolean).join(' · '),
      tag: `event-${ev.id}`,
      url: `?tab=${ev.kind === 'todo' ? 'start' : 'kalender'}&event=${ev.id}&occ=${encodeURIComponent(occStart)}`,
      urgency: 'wichtig',
    }, { toUsers, high: true });
    sent += r.sent; termine++;
  }
  await admin.from('event_reminders').update({ sent_at: new Date().toISOString() }).is('sent_at', null).lt('remind_at', since);
  const blutdruck = await bpReminders().catch((e) => { console.warn('Blutdruck-Erinnerungen', e); return 0; });
  sent += blutdruck;
  return json({ reminders: due?.length ?? 0, fristen, termine, auslaufend, blutdruck, sent });
});

/** Uhrzeit „HH:MM“ heute in Berlin → Zeitpunkt (ms) */
function berlinSlot(hhmm: string, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  const wallNow = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  const offset = wallNow - Math.floor(now.getTime() / 60000) * 60000;
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(+p.year, +p.month - 1, +p.day, h, m) - offset;
}

/**
 * Blutdruck-Protokoll: Erinnerung vor jeder geplanten Messung und Nachfrage, wenn eine Messung fehlt.
 * Jede Person wird einzeln vermerkt – schlägt die Zustellung fehl, wird es in der nächsten Minute erneut versucht.
 */
async function bpReminders() {
  const { data: rows } = await admin.from('bp_settings').select('*').eq('active', true);
  let sent = 0;
  const now = Date.now();
  for (const s of rows ?? []) {
    let people: string[] = s.notify?.length ? s.notify : [];
    if (!people.length) {
      const { data: fam } = await admin.from('consenting_profiles').select('id').eq('family_id', s.family_id);
      people = (fam ?? []).map((p) => p.id);
    }
    for (const t of s.times ?? []) {
      if (!/^\d{2}:\d{2}$/.test(t)) continue;
      const slot = berlinSlot(t);
      const slotIso = new Date(slot).toISOString();
      const lead = (s.lead_min ?? 10) * 60e3;
      const claim = async (kind: string) => {
        const { data } = await admin.from('bp_notices')
          .upsert({ family_id: s.family_id, slot_at: slotIso, kind }, { onConflict: 'family_id,slot_at,kind', ignoreDuplicates: true })
          .select();
        return Boolean(data?.length);
      };
      const unclaim = (kind: string) => admin.from('bp_notices').delete().eq('family_id', s.family_id).eq('slot_at', slotIso).eq('kind', kind);
      const notifyEach = async (kind: string, payload: Parameters<typeof sendPush>[1]) => {
        for (const uid of people) {
          const k = `${kind}:${uid}`;
          if (!(await claim(k))) continue;
          const r = await sendPush(s.family_id, payload, { toUsers: [uid], high: true, ttl: 45 * 60 });
          sent += r.sent;
          if (!r.sent && r.failed) await unclaim(k); // Dienst nicht erreichbar → nächste Minute nochmal
        }
      };
      if (now >= slot - lead && now < slot - lead + 15 * 60e3) {
        const mins = Math.max(0, Math.round((slot - now) / 60e3));
        await notifyEach('vorher', {
          title: `🩺 Blutdruck messen um ${t} Uhr`,
          body: mins ? `In ${mins} Minuten ist die Messung dran – jetzt schon ruhig hinsetzen (5 Minuten Ruhe).` : 'Jetzt ist die Messung dran – nach 5 Minuten Ruhe messen.',
          tag: `bp-${t}`,
          url: '?tab=blutdruck&messen=1',
          urgency: 'dringend',
        });
      }
      if (now >= slot + 30 * 60e3 && now < slot + 45 * 60e3) {
        const { count } = await admin.from('bp_readings').select('id', { count: 'exact', head: true })
          .eq('family_id', s.family_id).gte('measured_at', new Date(slot - 90 * 60e3).toISOString());
        if (!count) {
          await notifyEach('fehlt', {
            title: `⏰ Messung von ${t} Uhr fehlt noch`,
            body: 'Bitte nachholen und im Blutdruck-Protokoll eintragen.',
            tag: `bp-${t}`,
            url: '?tab=blutdruck&messen=1',
            urgency: 'wichtig',
          });
        }
      }
    }
  }
  // Alte Vermerke aufräumen
  await admin.from('bp_notices').delete().lt('slot_at', new Date(now - 3 * 86400e3).toISOString());
  return sent;
}
