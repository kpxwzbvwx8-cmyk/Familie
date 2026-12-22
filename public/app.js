'use strict';

/* =========================================================================
 * Familie – Client (statische Web-App, Daten & Benachrichtigungen über Supabase)
 * ======================================================================= */

const CFG = window.FAMILIE_CONFIG || {};
// Versionsanhang, damit das Handy nach einer Veröffentlichung neue Bilder lädt
const V = CFG.version && CFG.version !== 'dev' ? `?v=${CFG.version}` : '';
const asset = (path) => path + V;
const configured = Boolean(CFG.supabaseUrl && CFG.supabaseKey && window.supabase);
const sb = configured
  ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'familie.auth' },
    })
  : null;

const state = {
  session: null,
  me: null,
  users: [],
  messages: [],
  familyCode: null,
  teamPokemon: [],
  teamEgg: null,
  familyFeatures: {},   // Zusatzfunktionen der Familie (z. B. Karte)
  reunion: null,
  locations: [],
  mapLoaded: false,
  tab: 'start',
  highlight: null,
  expanded: new Set(),
  reads: new Map(),     // Infos: messageId -> { readAt, hidden } (nur eigene)
  msgDetail: null,      // offenes Details-Popup einer Aufgabe
  responses: new Map(), // messageId -> [{ userId, option, createdAt }]
  comments: new Map(),  // messageId -> [{ id, authorId, body, createdAt }]
  notes: [],            // Notizen (eigene + gemeinsame)
  events: [],           // Kalendertermine
  invites: [],          // Einladungen zu Terminen
  eventComments: [],
  eventNoteChecks: [],    // Kommentare zu Terminen
  strikes: [],          // Board der Schande: alle Striche (neueste zuerst)
  rules: [],            // Strafkatalog inkl. Vorschläge
  fines: [],            // Strafen (10 € je 10 Striche)
};

const TABS = {
  start: 'Dashboard',
  team: 'Team',
  notizen: 'Notizen',
  kalender: 'Kalender',
  einstellungen: 'Einstellungen',
  schande: 'Board der Schande',
  karte: 'Karte',
  blutdruck: 'Blutdruck',
};
const TAB_ALIASES = { austausch: 'start' }; // alte Links (z. B. aus Benachrichtigungen)

const URGENCIES = [
  { key: 'info', label: 'Info', ball: 'master', ballName: 'Meisterball' },
  { key: 'normal', label: 'Normal', ball: 'poke', ballName: 'Pokéball' },
  { key: 'wichtig', label: 'Wichtig', ball: 'super', ballName: 'Superball' },
  { key: 'dringend', label: 'Dringend', ball: 'hyper', ballName: 'Hyperball' },
];

// Trainer-Memo: Auswahlmöglichkeiten wie im Spiel
const NATURES = [
  'Robust', 'Kühn', 'Mäßig', 'Still', 'Scheu',
  'Solo', 'Sanft', 'Mild', 'Zart', 'Hastig',
  'Hart', 'Pfiffig', 'Zaghaft', 'Sacht', 'Froh',
  'Frech', 'Lasch', 'Hitzig', 'Kauzig', 'Naiv',
  'Mutig', 'Locker', 'Ruhig', 'Forsch', 'Ernst',
].sort((a, b) => a.localeCompare(b, 'de'));
const STATUS_MAX = 120; // kurz halten, damit das Memo nicht zerfällt
const FLAVORS = { scharf: 'scharfes', trocken: 'trockenes', 'süß': 'süßes', bitter: 'bitteres', sauer: 'saures' };

/** Ball als kleines SVG (eigene Zeichnung) */
function ballSvg(kind, size = 22) {
  const top = { poke: '#e3350d', super: '#3b6fd8', hyper: '#2b2b2b', master: '#7a3fa0' }[kind] || '#e3350d';
  const deco = {
    super: '<path d="M5 11.5 9.8 6.3l2.6 2-4.6 5z M27 11.5 22.2 6.3l-2.6 2 4.6 5z" fill="#e3350d"/>',
    hyper: '<path d="M8.6 5.4 12.4 3.5V16H8.6z M23.4 5.4 19.6 3.5V16h3.8z" fill="#f2c12e"/>',
    master: '<circle cx="8.6" cy="10.4" r="2.7" fill="#e85d9c"/><circle cx="23.4" cy="10.4" r="2.7" fill="#e85d9c"/>'
      + '<path d="M12.6 12.2V6.6l3.4 3.2 3.4-3.2v5.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/>',
  }[kind] || '';
  return `<svg class="ball-svg" viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true">
    <circle cx="16" cy="16" r="14" fill="#fff"/>
    <path d="M2 16a14 14 0 0 1 28 0z" fill="${top}"/>${deco}
    <circle cx="16" cy="16" r="14" fill="none" stroke="#222" stroke-width="2"/>
    <path d="M2 16h28" stroke="#222" stroke-width="2.4"/>
    <circle cx="16" cy="16" r="4.4" fill="#fff" stroke="#222" stroke-width="2"/>
  </svg>`;
}

function urgencyInfo(key) {
  return URGENCIES.find((u) => u.key === key) || URGENCIES[1];
}

const COLOR_PRESETS = [
  '#d63b3b', '#e8772e', '#f2c12e', '#4caf50', '#1fa39a',
  '#2f80ed', '#6a4fd6', '#c04fc9', '#e85d9c', '#8d6e63', '#546e7a',
];

const $ = (sel, root = document) => root.querySelector(sel);

const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/* -------------------------------------------------------------------------
 * Hilfsfunktionen
 * ---------------------------------------------------------------------- */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Supabase-Antwort auswerten: Fehler werfen, sonst Daten zurückgeben. */
function must({ data, error }) {
  if (error) throw new Error(friendlyError(error));
  return data;
}

function friendlyError(error) {
  const msg = error && (error.message || String(error));
  if (!msg) return 'Unbekannter Fehler';
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'Keine Verbindung zum Server. Bist du online?';
  if (/anonymous/i.test(msg) && /disabled/i.test(msg)) return 'Anonyme Anmeldung ist in Supabase noch nicht aktiviert (siehe Anleitung).';
  if (/row-level security/i.test(msg)) return 'Keine Berechtigung.';
  return msg;
}

function mapProfile(r) {
  return {
    id: r.id,
    familyId: r.family_id,
    trainerId: r.trainer_id,
    firstName: r.first_name,
    lastName: r.last_name,
    gender: r.gender,
    avatar: r.avatar || 'trainer',
    color: r.color,
    birthday: r.birthday,
    strikes: Number(r.strikes) || 0,
    nature: r.nature || '',
    loves: r.loves || '',
    flavor: r.flavor || '',
    region: r.region || '',
    statusText: r.status_text || '',
  };
}

function mapMessage(r) {
  return {
    id: r.id,
    editRevision: r.edit_revision || 0,
    inHandbook: Boolean(r.in_handbook),
    linkedInfoIds: [r.linked_info_id, ...(r.additional_info_ids || [])].filter(Boolean),
    attachedNotes: [r.attached_note, ...(r.additional_notes || [])].filter(Boolean),
    hasPhotos: Boolean(r.has_photos),
    checks: r.note_checks || [],
    authorId: r.author_id,
    urgency: r.urgency,
    title: r.title,
    description: r.in_handbook ? (r.description || '').trim() : r.description || '',
    eventAt: r.event_at,
    endAt: r.end_at || null,
    deleteAt: r.delete_at,
    createdAt: r.created_at,
    remindAtStart: Boolean(r.remind_at_start),
    needsAck: Boolean(r.needs_ack),
    deleteOnDone: Boolean(r.delete_on_done),
    doneBy: r.done_by || null,
    doneAt: r.done_at || null,
    ackOptions: Array.isArray(r.ack_options) && r.ack_options.length ? r.ack_options : null,
    deadlineAt: r.deadline_at || null,
    assignees: r.assignees || [],
    threatStrike: Boolean(r.threat_strike),
    closedAt: r.closed_at || null,
    reviewStatus: r.review_status || null,
    strikeNote: r.strike_note || null,
    respondBy: r.respond_by || null,
    openEnded: Boolean(r.open_ended),
  };
}

let usersReloading = null;
function userById(id) {
  const u = state.users.find((x) => x.id === id);
  // Unbekanntes Konto (z. B. gerade beigetreten) → Profile einmal nachladen und neu zeichnen
  if (!u && id && sb && state.me && !usersReloading) {
    usersReloading = loadUsers()
      .then(() => { if (state.users.some((x) => x.id === id)) render(); })
      .catch(() => {})
      .finally(() => { setTimeout(() => { usersReloading = null; }, 5000); });
  }
  return u;
}

function parseBirthday(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function daysBetween(a, b) {
  return Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
}

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function birthdayInYear(birth, year) {
  let day = birth.getDate();
  if (birth.getMonth() === 1 && day === 29 && !isLeap(year)) day = 28;
  return new Date(year, birth.getMonth(), day);
}

/** Alter in Jahren / Monaten / Wochen / Tagen */
function ageParts(birth, now = new Date()) {
  let years = now.getFullYear() - birth.getFullYear();
  let months = now.getMonth() - birth.getMonth();
  let days = now.getDate() - birth.getDate();
  if (days < 0) {
    months -= 1;
    days += new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  return { years, months, weeks: Math.floor(days / 7), days: days % 7 };
}

/** XP: Tage seit dem letzten Geburtstag von 365/366 bis zum nächsten */
function xpInfo(birth, now = new Date()) {
  const today = startOfDay(now);
  let last = birthdayInYear(birth, today.getFullYear());
  if (last > today) last = birthdayInYear(birth, today.getFullYear() - 1);
  const next = birthdayInYear(birth, last.getFullYear() + 1);
  const total = daysBetween(last, next);
  const xp = daysBetween(last, today);
  return { xp, total, remaining: total - xp, level: ageParts(birth, now).years, next };
}

function formatDate(d) {
  return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(iso) {
  return new Date(iso).toLocaleString('de-DE', {
    weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const rtf = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });
function relative(iso) {
  const diff = (Date.parse(iso) - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 14) return rtf.format(Math.round(diff / 86400), 'day');
  return rtf.format(Math.round(diff / (86400 * 7)), 'week');
}

function toLocalInput(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(hex, target, amount) {
  const [r, g, b] = hexToRgb(hex);
  const [tr, tg, tb] = hexToRgb(target);
  const f = (a, t) => Math.round(a + (t - a) * amount);
  return `rgb(${f(r, tr)}, ${f(g, tg)}, ${f(b, tb)})`;
}
function isLightColor(hex) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 175;
}

function colorVars(hex) {
  const light = isLightColor(hex);
  return `--c:${hex};--c-dark:${mix(hex, '#000000', light ? 0.3 : 0.45)};--c-light:${mix(hex, '#ffffff', 0.55)};`
    + (light ? '--c-text:#33333d;--c-shadow:rgba(255,255,255,.8);' : '');
}

function initials(u) {
  return ((u.firstName || '?')[0] + ((u.lastName || '')[0] || '')).toUpperCase();
}

/* -------------------------------------------------------------------------
 * Pokémon im Familien-Team
 * ---------------------------------------------------------------------- */

function pokemonById(id) {
  return state.teamPokemon.find((p) => p.id === id);
}

/** Geschlechtssymbol wie im Spiel: blaues ♂ bzw. rotes ♀ */
function genderSvg(g) {
  if (g !== 'm' && g !== 'w') return '';
  if (g === 'm') {
    return '<svg class="gender-svg" viewBox="0 0 16 16" width="14" height="14" aria-label="männlich"><circle cx="6.5" cy="9.5" r="4" fill="none" stroke="#3b7dd8" stroke-width="2.2"/><path d="M9.5 6.5 14 2M9.6 2H14v4.4" fill="none" stroke="#3b7dd8" stroke-width="2.2" stroke-linecap="square"/></svg>';
  }
  return '<svg class="gender-svg" viewBox="0 0 16 16" width="14" height="14" aria-label="weiblich"><circle cx="8" cy="6" r="4" fill="none" stroke="#e0457b" stroke-width="2.2"/><path d="M8 10v5M5 12.7h6" fill="none" stroke="#e0457b" stroke-width="2.2"/></svg>';
}

function fullName(u) {
  return `${u.firstName} ${u.lastName}`.trim();
}

/* -------------------------------------------------------------------------
 * Trainerpass
 * ---------------------------------------------------------------------- */

const TRAINER_SVG = `
<svg viewBox="0 0 60 74" aria-hidden="true">
  <circle cx="30" cy="18" r="11" fill="#f2d1b3" stroke="#222" stroke-width="2"/>
  <path d="M18 15c0-8 6-12 12-12s12 4 12 12c-4-3-8-4-12-4s-8 1-12 4z" fill="var(--c-dark)" stroke="#222" stroke-width="2"/>
  <path d="M15 14h30" stroke="#222" stroke-width="2"/>
  <path d="M10 70c0-15 9-26 20-26s20 11 20 26z" fill="var(--c)" stroke="#222" stroke-width="2"/>
  <path d="M30 44v26" stroke="#222" stroke-width="2"/>
  <circle cx="26" cy="19" r="1.6" fill="#222"/><circle cx="34" cy="19" r="1.6" fill="#222"/>
</svg>`;

const AVATARS = [
  ['trainer', 'Trainerfigur'],
  ['pikachu-anime', 'Pikachu · Anime'],
  ['pikachu-ds', 'Pikachu · DS'],
];

function figureSrc(user, context = 'profile') {
  if (!user) return '';
  const pikachu = user.avatar === 'pikachu-anime' || user.avatar === 'pikachu-ds';
  if (pikachu && context === 'head') return asset('img/pikachu/icon.png');
  if (context === 'profile' && user.avatar === 'pikachu-anime') return asset('img/pikachu/anime.webp');
  const gender = user.gender || (pikachu ? 'm' : '');
  if (gender !== 'm' && gender !== 'w') return '';
  const prefix = pikachu
    ? { profile: 'pikachu/platin', task: 'pikachu/hgss', event: 'pikachu/sw' }[context]
    : { profile: 'trainer', task: 'portrait', event: 'cal', head: 'cal' }[context];
  return asset(`img/${prefix}-${gender}${context === 'head' ? '-head' : ''}.png`);
}

function figureImg(user, context, cls = '') {
  const src = figureSrc(user, context);
  return src ? `<img class="${cls}" src="${src}" alt="">` : '';
}

function avatarHtml(u) {
  if (u.sprite) return `<img class="sprite" src="${esc(u.sprite)}" alt="">`;
  return figureImg(u, 'profile', 'sprite') || TRAINER_SVG;
}

function fmtNum(n) {
  return String(Number(n) || 0).replace('.', ',');
}

function strikesLabel(n) {
  n = Number(n) || 0;
  if (!n) return '0';
  if (n > 15) return fmtNum(n);
  const whole = Math.floor(n);
  const tally = ('||||/ '.repeat(Math.floor(whole / 5)) + '|'.repeat(whole % 5) + (n % 1 ? '½' : '')).trim();
  return `${tally} (${fmtNum(n)})`;
}

function trainerCardHtml(u) {
  const birth = u.birthday ? parseBirthday(u.birthday) : null;
  const age = birth ? ageParts(birth) : null;
  const xp = birth ? xpInfo(birth) : null;
  const pct = xp ? Math.min(100, (xp.xp / xp.total) * 100) : 0;
  const spielzeit = age ? `${age.years} J ${age.months} M ${age.weeks} W ${age.days} T` : '–';
  const name = fullName(u) || '–';
  const isPokemon = u.kind === 'pokemon';

  return `
  <article class="tcard" style="${colorVars(u.color || '#d63b3b')}" aria-label="Trainerpass von ${esc(name)}">
    <div class="tcard-head"><span class="ball"></span>${isPokemon ? 'POKÉMON-PASS' : 'TRAINERPASS'}<span class="ball"></span></div>
    <div class="tcard-top">
      <div class="tcard-rows">
        <div class="trow"><span class="k">ID Nr.</span><span class="v">${esc(u.trainerId || '?????')}</span></div>
        <div class="trow"><span class="k">${isPokemon ? 'Name' : 'Trainer'}</span><span class="v">${esc(name)}${isPokemon ? ' ' + genderSvg(u.gender) : ''}</span></div>
        <div class="trow strikes"><span class="k">Striche</span><span class="v">${esc(strikesLabel(u.strikes || 0))}</span></div>
      </div>
      <div class="tcard-avatar">
        ${avatarHtml(u)}
        ${isPokemon ? '' : `<span class="initials">${esc(initials(u))}</span>`}
      </div>
    </div>
    <div class="tcard-bottom">
      <div class="trow"><span class="k">Spielzeit</span><span class="v">${esc(spielzeit)}</span></div>
      <div class="trow"><span class="k">Abenteuer gestartet</span><span class="v">${birth ? esc(formatDate(birth)) : '–'}</span></div>
    </div>
    <div class="xp">
      <div class="xp-line"><span>Lv. ${xp ? xp.level : '–'}</span><span>${xp ? `${xp.xp} / ${xp.total} XP` : '– XP'}</span></div>
      <div class="xp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${xp ? xp.total : 0}" aria-valuenow="${xp ? xp.xp : 0}">
        <div class="xp-fill" style="width:${pct.toFixed(1)}%"></div>
      </div>
      <div class="xp-sub">${xp ? (xp.remaining === 0 ? 'Heute Level-Up! 🎉' : `Noch ${xp.remaining} XP bis Lv. ${xp.level + 1}`) : ''}</div>
    </div>
  </article>`;
}

/* -------------------------------------------------------------------------
 * Modal & Toast
 * ---------------------------------------------------------------------- */

function openModal(html, { dismissible = true, onMount, full = false, cls = '' } = {}) {
  const root = $('#modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = `modal-backdrop${cls ? ' bd-' + cls.split(' ')[0] : ''}`;
  backdrop.innerHTML = `<div class="modal${full ? ' full' : ''}${cls ? ' ' + cls : ''}" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(backdrop);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    // Danach ggf. das nächste offene Urteil zeigen
    setTimeout(() => checkVerdicts(), 50);
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissible && root.lastElementChild === backdrop) close();
  };
  document.addEventListener('keydown', onKey);
  if (dismissible) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-close]')) close();
    });
  }
  const modal = backdrop.firstElementChild;
  if (onMount) onMount(modal, close);
  return close;
}

/* -------------------------------------------------------------------------
 * Spiel-Textbox (wie die Dialoge in den Pokémon-Spielen)
 *  – Text erscheint Buchstabe für Buchstabe; Tippen zeigt alles / blättert weiter
 *  – dsSay: Erklärungen & Hinweise (mehrseitig)
 *  – dsAsk: Ja/Nein-Auswahl statt der Browser-Rückfrage
 * ---------------------------------------------------------------------- */

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Schreibt Text Buchstabe für Buchstabe; liefert finish() und ein Versprechen */
function typeText(el, text, speed = 22) {
  let i = 0, timer = null, resolve;
  const done = new Promise((r) => { resolve = r; });
  const chars = [...text];
  const step = () => {
    i = Math.min(chars.length, i + 1);
    el.textContent = chars.slice(0, i).join('');
    if (i >= chars.length) { resolve(); return; }
    const c = chars[i - 1];
    timer = setTimeout(step, /[.!?…:]/.test(c) ? speed * 6 : /[,;–]/.test(c) ? speed * 3 : speed);
  };
  if (reduceMotion || !text) { el.textContent = text; resolve(); } else step();
  return {
    done,
    get finished() { return i >= chars.length || reduceMotion; },
    finish() { clearTimeout(timer); i = chars.length; el.textContent = text; resolve(); },
  };
}

/** Längere Texte in Seiten teilen (wie im Spiel: höchstens ~2–3 Zeilen pro Box) */
function pagesOf(text, max = 130) {
  const sentences = String(text).match(/[^.!?]+[.!?]*\s*/g) || [String(text)];
  const pages = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > max && cur) { pages.push(cur.trim()); cur = ''; }
    cur += s;
  }
  if (cur.trim()) pages.push(cur.trim());
  return pages;
}

function sayRoot() {
  let r = document.getElementById('say-root');
  if (!r) { r = document.createElement('div'); r.id = 'say-root'; document.body.appendChild(r); }
  return r;
}

function dsBoxHtml(speaker) {
  return `<div class="ds-say" role="dialog" aria-live="polite">
    ${speaker ? `<span class="ds-say-name">${esc(speaker)}</span>` : ''}
    <p class="ds-say-text"></p>
    <span class="ds-say-arrow" aria-hidden="true">▼</span>
  </div>`;
}

/** Erklärung/Hinweis als Spiel-Textbox; Tippen blättert weiter und schließt am Ende */
function dsSay(text, { speaker = '', pages = null } = {}) {
  return new Promise((resolve) => {
    const list = pages || pagesOf(text);
    const wrap = document.createElement('div');
    wrap.className = 'say-backdrop';
    wrap.innerHTML = dsBoxHtml(speaker);
    sayRoot().appendChild(wrap);
    const p = wrap.querySelector('.ds-say-text');
    const box = wrap.querySelector('.ds-say');
    let idx = 0, typing = null;
    const show = () => {
      box.classList.remove('ready');
      box.classList.toggle('last', idx === list.length - 1);
      typing = typeText(p, list[idx]);
      typing.done.then(() => box.classList.add('ready'));
    };
    const next = () => {
      if (!typing.finished) { typing.finish(); return; }
      if (idx < list.length - 1) { idx++; show(); return; }
      wrap.classList.add('out');
      setTimeout(() => { wrap.remove(); resolve(); }, 140);
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => { if (['Enter', ' ', 'Escape'].includes(e.key)) { e.preventDefault(); next(); } };
    wrap.addEventListener('click', next);
    document.addEventListener('keydown', onKey);
    show();
  });
}

/** Auswahl wie im Spiel; options: [{ label, value, danger }] – liefert value (null = abgebrochen) */
function dsChoose(text, options, { speaker = '' } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'say-backdrop ask';
    wrap.innerHTML = `<div class="ds-choice" role="menu" hidden>
        ${options.map((o, i) => `<button type="button" class="ds-choice-btn${o.danger ? ' danger' : ''}" data-i="${i}" role="menuitem">${esc(o.label)}</button>`).join('')}
      </div>${dsBoxHtml(speaker)}`;
    sayRoot().appendChild(wrap);
    const choice = wrap.querySelector('.ds-choice');
    const typing = typeText(wrap.querySelector('.ds-say-text'), text);
    typing.done.then(() => {
      choice.hidden = false;
      wrap.querySelector('.ds-say').classList.add('asking');
      choice.querySelector('[data-i]').focus({ preventScroll: true });
    });
    const end = (v) => {
      document.removeEventListener('keydown', onKey);
      wrap.classList.add('out');
      setTimeout(() => { wrap.remove(); resolve(v); }, 120);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') end(null);
      if (e.key === 'Enter' && !typing.finished) { e.preventDefault(); typing.finish(); }
    };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) { end(options[Number(b.dataset.i)].value); return; }
      if (!typing.finished) { typing.finish(); return; }
      if (!e.target.closest('.ds-choice, .ds-say')) end(null); // daneben tippen = abbrechen
    });
  });
}

/** Ja/Nein-Frage wie im Spiel; liefert true/false */
async function dsAsk(text, { yes = 'Ja', no = 'Nein', danger = false, speaker = '' } = {}) {
  const v = await dsChoose(text, [{ label: yes, value: true, danger }, { label: no, value: false }], { speaker });
  return v === true;
}

/** Zweiter Schritt bei Rückmeldungen auf Start (gegen Fehlklicks) */
const confirmStep = (text, yes = 'Ja, senden') => dsAsk(text, { yes, no: 'Abbrechen' });

/* -------------------------------------------------------------------------
 * In-App-Banner: Benachrichtigungen oben am Bildschirm, während die App offen ist
 *  – kommen über den Service Worker (gleiche Nachricht wie die Push-Mitteilung)
 *  – Aussehen passt zum Bereich: Aufgabe, Termin, Notiz, Board der Schande …
 * ---------------------------------------------------------------------- */

const bannerSeen = new Map(); // tag → Zeitpunkt (doppelte innerhalb kurzer Zeit unterdrücken)

function bannerKind(d) {
  const tag = String(d.tag || '');
  const title = String(d.title || '');
  if (tag.startsWith('note-')) return 'note';
  if (tag.startsWith('event-')) return 'event';
  if (tag.startsWith('comment-')) return 'comment';
  if (tag.startsWith('start-')) return 'reminder';
  if (tag.startsWith('expiry-')) return 'expiry';
  if (/^(strike|board|review)-/.test(tag)) {
    if (/VERURTEILT|rechtskräftig|😈/.test(title)) return 'hell';
    if (tag.startsWith('review-')) return 'msg';
    return 'judge';
  }
  return 'msg';
}

function bannerIcon(kind, d) {
  const ball = urgencyInfo(d.urgency || 'normal').ball;
  switch (kind) {
    case 'event': return `<img src="${asset('img/menu/cal.png')}" alt="" class="nb-pix">`;
    case 'note': return '<span class="nb-emoji">📝</span>';
    case 'comment': return '<span class="nb-emoji">💬</span>';
    case 'reminder': return `<span class="nb-stack">${ballSvg(ball, 30)}<i>⏰</i></span>`;
    case 'hell': return '<span class="nb-emoji">😈</span>';
    case 'expiry': return '<span class="nb-emoji nb-glass">⌛</span>';
    case 'judge': return judgeEmblem(36);
    default: return ballSvg(ball, 32);
  }
}

/** Kommen Push-Nachrichten auf diesem Gerät an? (dann zeigt der Push das Banner) */
function pushActive() {
  return pushSupported && Notification.permission === 'granted' && Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
}

function openFromPush(d) {
  let u;
  try { u = new URL(d.url || '', location.href); } catch { return; }
  const p = u.searchParams;
  if (p.get('event')) { openEventById(p.get('event'), p.get('occ')); return; }
  if (p.get('note')) { setTab('notizen'); openNoteById(p.get('note')); return; }
  if (p.get('msg')) { state.highlight = p.get('msg'); setTab('start'); return; }
  if (p.get('tab')) setTab(p.get('tab'));
  if (p.get('messen') && bpOn()) bpOpenDue();
}

/** Banner oben einblenden */
function showBanner(d) {
  if (!d || !d.title) return;
  const key = d.tag || d.title;
  const last = bannerSeen.get(key);
  if (last && Date.now() - last < 20000) return;
  bannerSeen.set(key, Date.now());
  try { playNotifyTone(); } catch { /* Ton ist nur Beiwerk */ }

  let root = document.getElementById('banner-root');
  if (!root) { root = document.createElement('div'); root.id = 'banner-root'; document.body.appendChild(root); }
  const kind = bannerKind(d);
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `nb nb-${kind} u-${esc(d.urgency || 'normal')}`;
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="nb-icon">${bannerIcon(kind, d)}</span>
    <span class="nb-text"><b>${esc(kind === 'expiry' ? String(d.title).replace(/^⌛\s*/, '') : d.title)}</b>${d.body ? `<small>${esc(d.body)}</small>` : ''}</span>
    <span class="nb-time">jetzt</span>`;
  root.prepend(el);
  while (root.children.length > 3) root.lastElementChild.remove();

  const hide = () => {
    if (!el.isConnected || el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };
  const timer = setTimeout(hide, d.urgency === 'dringend' ? 10000 : 6500);
  el.addEventListener('click', () => { clearTimeout(timer); hide(); openFromPush(d); });
  // nach oben wischen = wegwischen
  let sy = null;
  el.addEventListener('touchstart', (e) => { sy = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (sy == null) return;
    const dy = Math.min(0, e.touches[0].clientY - sy);
    el.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (sy == null) return;
    const dy = e.changedTouches[0].clientY - sy;
    sy = null;
    el.style.transform = '';
    if (dy < -30) { clearTimeout(timer); hide(); }
  });
}

/** Pokéball-Ladeanzeige */
function loaderHtml(text = 'Lädt …') {
  return `<div class="ball-loader"><span class="ball-loader-ball">${ballSvg('poke', 46)}</span><span class="ds-mini">${esc(text)}</span></div>`;
}

/** Leerer Bereich: eigener Trainer + Spiel-Textbox */
function emptyStateHtml(text, { icon = '' } = {}) {
  const me = state.me;
  const sprite = figureImg(me, 'profile', 'empty-trainer') || (icon ? `<div class="big">${icon}</div>` : '');
  return `<div class="empty-ds">${sprite}<div class="ds-say static"><p class="ds-say-text">${esc(text)}</p></div></div>`;
}

/** Kurze „Gefangen!“-Animation als Bestätigung (Ball wackelt dreimal, dann klickt er zu) */
function catchAnimation(text = 'Gespeichert!') {
  if (reduceMotion) { toast(`✨ ${text}`); return; }
  const el = document.createElement('div');
  el.className = 'catch-fx';
  el.innerHTML = `<div class="catch-ball">${ballSvg('poke', 64)}</div><div class="catch-stars" aria-hidden="true"><i></i><i></i><i></i></div><div class="catch-text">${esc(text)}</div>`;
  sayRoot().appendChild(el);
  setTimeout(() => el.remove(), 1700);
}

function toast(text, onClick, { instant = false, ms = 5000 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = '<span class="toast-text"></span><span class="ds-say-arrow" aria-hidden="true">▼</span>';
  if (instant) el.firstChild.textContent = text; else typeText(el.firstChild, text, 12);
  el.addEventListener('click', () => {
    el.remove();
    onClick && onClick();
  });
  $('#toast-root').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/* -------------------------------------------------------------------------
 * Profil (Einrichten & Bearbeiten)
 * ---------------------------------------------------------------------- */
/* -------------------------------------------------------------------------
 * Profil (Einrichten & Bearbeiten)
 * ---------------------------------------------------------------------- */

function profileFormHtml(u, { code = '' } = {}) {
  const color = u.color || COLOR_PRESETS[0];
  const isNew = !u.id;
  return `
  <form class="form" id="profile-form" novalidate>
    <div class="preview-wrap" id="card-preview">${trainerCardHtml({ ...u, color })}</div>
    ${isNew ? `
    <label class="field"><span>Familien-Code</span>
      <input name="code" required minlength="4" maxlength="40" autocapitalize="characters" autocomplete="off" value="${esc(code)}"
        placeholder="Code eingeben">
      <p class="hint">Mit dem Code deiner Familie trittst du ihrem Team bei. Wähle einen neuen Code, um ein eigenes Familien-Team zu gründen. Unter „Team“ kannst du den Code mit deiner Familie teilen.</p>
    </label>` : ''}
    <div class="row2">
      <label class="field"><span>Vorname</span>
        <input name="firstName" autocomplete="given-name" required maxlength="40" value="${esc(u.firstName || '')}"></label>
      <label class="field"><span>Nachname</span>
        <input name="lastName" autocomplete="family-name" required maxlength="40" value="${esc(u.lastName || '')}"></label>
    </div>
    <label class="field"><span>Geburtsdatum</span>
      <input name="birthday" type="date" required value="${esc(u.birthday || '')}" max="${toLocalInput(new Date()).slice(0, 10)}"></label>
    <fieldset class="field">
      <legend>Geschlecht</legend>
      <div class="segmented two">
        <label style="--u:var(--accent)"><input type="radio" name="gender" value="m"${u.gender === 'm' ? ' checked' : ''}><span>Männlich</span></label>
        <label style="--u:var(--accent)"><input type="radio" name="gender" value="w"${u.gender === 'w' ? ' checked' : ''}><span>Weiblich</span></label>
      </div>
    </fieldset>
    <fieldset class="field">
      <legend>Profilbild</legend>
      <div class="segmented avatar-choices">
        ${AVATARS.map(([value, label]) => `<label style="--u:var(--accent)">
          <input type="radio" name="avatar" value="${value}"${(u.avatar || 'trainer') === value ? ' checked' : ''}>
          <span><img data-avatar-preview="${value}" src="${figureSrc({ gender: u.gender || 'm', avatar: value })}" alt="">${label}</span>
        </label>`).join('')}
      </div>
    </fieldset>
    <fieldset class="field">
      <legend>Lieblingsfarbe</legend>
      <div class="swatches">
        ${COLOR_PRESETS.map((c) => `<button type="button" class="swatch${c === color ? ' active' : ''}" data-color="${c}" style="background:${c}" aria-label="Farbe ${c}"></button>`).join('')}
        <label class="swatch-custom" title="Eigene Farbe"><input type="color" name="customColor" value="${esc(color)}" aria-label="Eigene Farbe"></label>
      </div>
      <input type="hidden" name="color" value="${esc(color)}">
    </fieldset>
    ${isNew ? '' : memoFieldsHtml(u)}
    <p class="error" id="profile-error"></p>
    <div class="modal-actions">
      ${isNew ? '' : '<button type="button" class="btn" data-close>Abbrechen</button>'}
      <button type="submit" class="btn primary">${isNew ? 'Konto einrichten' : 'Speichern'}</button>
    </div>
  </form>`;
}

function memoTitle(u) {
  return u.kind === 'pokemon' ? 'Haustier-Memo' : 'Trainer-Memo';
}

function memoFieldsHtml(u) {
  const opts = (list, cur, label = (x) => x) =>
    `<option value="">– keine Angabe –</option>` +
    list.map((x) => `<option value="${esc(x)}"${x === cur ? ' selected' : ''}>${esc(label(x))}</option>`).join('');
  return `
    <fieldset class="field memo-fields">
      <legend>${memoTitle(u)}</legend>
      <label class="field"><span>Wesen</span><select name="nature">${opts(NATURES, u.nature)}</select></label>
      <label class="field"><span>Geburtsort</span><input name="region" maxlength="40" placeholder="z. B. Hamburg" value="${esc(u.region || '')}">
        <p class="hint">Frei eintragbar – steht im Memo an der Stelle der Region (wie „Kanto“ im Spiel).</p></label>
      <label class="field"><span>Liebt …</span><input name="loves" maxlength="60" placeholder="z. B. Kämpfe" value="${esc(u.loves || '')}"></label>
      <label class="field"><span>Mag … Essen</span><select name="flavor">${opts(Object.keys(FLAVORS), u.flavor, (k) => FLAVORS[k][0].toUpperCase() + FLAVORS[k].slice(1) + ' Essen')}</select></label>
      <label class="field"><span>Status</span><input name="statusText" maxlength="${STATUS_MAX}" placeholder="z. B. Im Urlaub 🌴" value="${esc(u.statusText || '')}"></label>
    </fieldset>`;
}

function validateProfile(d, isNew) {
  if (isNew && (d.code || '').trim().length < 4) return 'Der Familien-Code muss mindestens 4 Zeichen haben.';
  if (!d.firstName || !d.lastName) return 'Bitte Vor- und Nachnamen angeben.';
  if (!d.birthday) return 'Bitte das Geburtsdatum angeben.';
  if (parseBirthday(d.birthday) > new Date()) return 'Das Geburtsdatum liegt in der Zukunft.';
  if (!d.gender) return 'Bitte ein Geschlecht wählen.';
  return null;
}

function mountProfileForm(modal, close, base) {
  const form = $('#profile-form', modal);
  const preview = $('#card-preview', modal);
  const isNew = !base.id;
  const read = () => {
    const f = new FormData(form);
    return {
      ...base,
      code: (f.get('code') || '').trim().toUpperCase(),
      firstName: f.get('firstName').trim(),
      lastName: f.get('lastName').trim(),
      birthday: f.get('birthday'),
      gender: f.get('gender'),
      avatar: f.get('avatar'),
      color: f.get('color'),
      nature: f.get('nature') || '',
      region: (f.get('region') || '').trim(),
      loves: (f.get('loves') || '').trim(),
      flavor: f.get('flavor') || '',
      statusText: (f.get('statusText') || '').trim(),
    };
  };
  const refresh = () => (preview.innerHTML = trainerCardHtml(read()));
  const setColor = (c) => {
    form.elements.color.value = c;
    form.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === c));
    refresh();
  };
  form.addEventListener('input', (e) => {
    if (e.target.name === 'gender') {
      form.querySelectorAll('[data-avatar-preview]').forEach((img) => {
        img.src = figureSrc({ gender: e.target.value, avatar: img.dataset.avatarPreview });
      });
    }
    if (e.target.name === 'customColor') setColor(e.target.value);
    else if (e.target.name !== 'code') refresh();
  });
  form.addEventListener('click', (e) => {
    const sw = e.target.closest('.swatch');
    if (sw) setColor(sw.dataset.color);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = read();
    const err = $('#profile-error', modal);
    const btn = form.querySelector('[type=submit]');
    err.textContent = validateProfile(d, isNew) || '';
    if (err.textContent) return;
    btn.disabled = true;
    try {
      if (isNew) {
        if (!state.session) {
          const { session } = must(await sb.auth.signInAnonymously());
          state.session = session;
        }
        must(await sb.rpc('set_privacy_consent', { p_version: PRIVACY_VERSION, p_accept: true }));
        const row = must(await sb.rpc('join_family', {
          p_code: d.code,
          p_first_name: d.firstName,
          p_last_name: d.lastName,
          p_gender: d.gender,
          p_avatar: d.avatar,
          p_color: d.color,
          p_birthday: d.birthday,
        }));
        state.me = mapProfile(row);
        close();
        await startApp();
      } else {
        const row = must(await sb.from('profiles')
          .update({
            first_name: d.firstName, last_name: d.lastName, gender: d.gender, avatar: d.avatar, color: d.color, birthday: d.birthday,
            nature: d.nature || null, region: d.region || null, loves: d.loves || null,
            flavor: d.flavor || null, status_text: d.statusText || null,
          })
          .eq('id', base.id).select().single());
        state.me = mapProfile(row);
        close();
        await loadUsers();
        renderProfileButton();
        render();
      }
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}

function openSetup() {
  const code = new URLSearchParams(location.search).get('code') || '';
  openModal(
    `<div class="modal-head"><h2>Willkommen! 👋</h2></div>
     <button type="button" class="pair-entry" id="pair-login">
        <span class="pair-entry-ico">📲</span><span><b>Ich habe schon ein Konto</b><small>Mit dem Code von deinem Handy anmelden</small></span><span aria-hidden="true">›</span>
      </button>
     <p class="setup-intro">Richte dein Konto ein. Daraus entsteht dein persönlicher Trainerpass – die Lieblingsfarbe wird zur Farbe deines Passes.</p>
     ${profileFormHtml({}, { code })}`,
    { dismissible: false, onMount: (m, c) => {
      mountProfileForm(m, c, {});
      const pl = $('#pair-login', m);
      if (pl) pl.addEventListener('click', () => openPairRedeem());
    } }
  );
}

/* ---- Am PC anmelden: Einmal-Code vom Handy ------------------------------- */

/** Handy: Code erzeugen und groß anzeigen (10 Minuten gültig) */
async function openPairCreate() {
  let res;
  try { res = await invokeFn('pair', { action: 'create' }); } catch (e) { toast(e.message); return; }
  const code = `${res.code.slice(0, 4)}-${res.code.slice(4)}`;
  const url = location.origin + location.pathname;
  openModal(
    `<div class="modal-head"><h2>Am PC anmelden</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     <div class="pair">
       <ol class="steps">
         <li>Öffne am PC <b class="pair-url">${esc(url)}</b></li>
         <li>Tippe auf <b>„Ich habe schon ein Konto“</b>.</li>
         <li>Gib diesen Code ein:</li>
       </ol>
       <div class="pair-code" aria-label="Code ${esc(res.code.split('').join(' '))}">${esc(code)}</div>
       <p class="hint pair-left">Gültig noch <span id="pair-left">10:00</span> Minuten · nur einmal nutzbar</p>
       <div class="ds-say static"><p class="ds-say-text">Gib den Code nur auf deinen eigenen Geräten ein – wer ihn hat, ist als du angemeldet.</p></div>
       <div class="modal-actions"><button type="button" class="btn" id="pair-copy">Link kopieren</button><button type="button" class="btn primary" data-close>Fertig</button></div>
     </div>`,
    {
      onMount: (modal, close) => {
        const end = Date.parse(res.expiresAt);
        const tick = () => {
          const left = Math.max(0, end - Date.now());
          const el = $('#pair-left', modal);
          if (!el || !modal.isConnected) { clearInterval(t); return; }
          el.textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
          if (!left) { clearInterval(t); $('.pair-code', modal).classList.add('expired'); }
        };
        const t = setInterval(tick, 1000); tick();
        $('#pair-copy', modal).addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(url); toast('Link kopiert ✓'); } catch { toast(url); }
        });
      },
    }
  );
}

/** PC: Code eingeben → mit dem Konto vom Handy anmelden */
function openPairRedeem() {
  openModal(
    `<div class="modal-head"><h2>Mit Handy-Code anmelden</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     <form class="form pair" id="pair-form" novalidate>
       <p class="hint">Am Handy: <b>Menü → Einstellungen → Am PC anmelden</b>. Dort steht ein Code mit 8 Zeichen.</p>
       <input class="pair-input" name="code" maxlength="9" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" aria-label="Code vom Handy">
       <p class="error" id="pair-error"></p>
       <div class="modal-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="submit" class="btn primary">Anmelden</button></div>
     </form>`,
    {
      onMount: (modal) => {
        const form = $('#pair-form', modal);
        const input = form.elements.code;
        input.focus();
        input.addEventListener('input', () => {
          const raw = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
          input.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const err = $('#pair-error', modal);
          err.textContent = '';
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            const r = await invokeFn('pair', { action: 'redeem', code: input.value });
            must(await sb.auth.verifyOtp({ token_hash: r.tokenHash, type: 'magiclink' }));
            catchAnimation('Angemeldet!');
            setTimeout(() => location.reload(), 900);
          } catch (ex) {
            err.textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

/** Edge Function aufrufen und Fehlertext der Funktion durchreichen */
async function invokeFn(name, body) {
  const r = await sb.functions.invoke(name, { body });
  if (r.error) {
    let msg = 'Das hat nicht geklappt.';
    try { msg = (await r.error.context.json()).error || msg; } catch { /* egal */ }
    throw new Error(msg);
  }
  return r.data;
}

function openInstallGuide() {
  openModal(
    `<div class="modal-head"><h2>Familie aufs iPhone holen</h2></div>
     <ol class="steps">
       <li>Unten in Safari auf <b>Teilen</b> <span aria-hidden="true">⬆︎</span> tippen.</li>
       <li><b>„Zum Home-Bildschirm“</b> wählen und <b>Hinzufügen</b> tippen.</li>
       <li>Die App über das neue Symbol auf dem Home-Bildschirm öffnen und dort das Konto einrichten.</li>
     </ol>
     <p class="hint">Nur die installierte App kann Benachrichtigungen empfangen (ab iOS 16.4). Ein Konto, das hier im Browser eingerichtet wird, ist in der installierten App nicht vorhanden.</p>
     <div class="modal-actions"><button class="btn" id="pair-browser">📲 Mit Handy-Code anmelden</button><button class="btn" id="continue-browser">Trotzdem im Browser nutzen</button></div>`,
    {
      dismissible: false,
      onMount: (modal, close) => {
        $('#continue-browser', modal).addEventListener('click', () => { close(); openSetup(); });
        $('#pair-browser', modal).addEventListener('click', () => openPairRedeem());
      },
    }
  );
}

function openEditProfile() {
  openModal(
    `<div class="modal-head"><h2>Profil bearbeiten</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     ${profileFormHtml(state.me)}`,
    { onMount: (m, c) => mountProfileForm(m, c, state.me) }
  );
}

function trainerMemoHtml(u) {
  const red = (t) => `<span class="memo-red">${esc(t)}</span>`;
  return `
  <article class="memo memo-trainer" aria-label="${memoTitle(u)} von ${esc(fullName(u))}">
    <div class="memo-head">${memoTitle(u).toUpperCase()}</div>
    <div class="memo-body">
      <div class="memo-right">
        <p>Wesen: ${u.nature ? red(u.nature) : '???'}</p>
        <p>${u.region ? red(u.region) : '???'}</p>
        <p>${u.loves ? `Liebt ${esc(u.loves)}.` : 'Liebt …'}</p>
        <p>${u.flavor ? `Mag ${red(FLAVORS[u.flavor])} Essen.` : 'Mag … Essen.'}</p>
        <p>&nbsp;</p>
        <p>Status:</p>
        <p class="memo-status-text">${esc(u.statusText || '–')}</p>
      </div>
    </div>
  </article>`;
}

function openTrainerCard(user) {
  const isMe = state.me && user.id === state.me.id;
  const title = user.kind === 'pokemon' ? 'Pokémon' : isMe ? 'Mein Trainerpass' : 'Trainerpass';
  openModal(
    `<div class="modal-head"><h2>${title}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     <div class="card-stack">
       ${trainerCardHtml(user)}
       ${trainerMemoHtml(user)}
     </div>
     ${isMe || user.kind === 'pokemon' ? `<div class="modal-actions"><button class="btn" id="edit-profile">${isMe ? 'Profil bearbeiten' : 'Haustier bearbeiten'}</button></div>` : ''}`,
    {
      full: true,
      onMount: (modal, close) => {
        const btn = $('#edit-profile', modal);
        if (btn) btn.addEventListener('click', () => { close(); if (isMe) openEditProfile(); else openPetForm(user); });
      },
    }
  );
}

function renderProfileButton() {
  const label = $('#menu-me');
  if (label) label.textContent = state.me ? state.me.firstName : 'Profil';
}

/* -------------------------------------------------------------------------
 * Benachrichtigungen
 * ---------------------------------------------------------------------- */

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enablePush() {
  if (!pushSupported) {
    toast(isIos
      ? 'Auf dem iPhone gehen Benachrichtigungen nur, wenn die App über „Zum Home-Bildschirm“ installiert wurde (ab iOS 16.4).'
      : 'Dieses Gerät/dieser Browser unterstützt keine Push-Benachrichtigungen.');
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    toast('Benachrichtigungen wurden nicht erlaubt.');
    render();
    return;
  }
  const ok = await syncPushSubscription();
  toast(ok ? 'Benachrichtigungen sind aktiv 🔔' : 'Benachrichtigungen konnten nicht eingerichtet werden.');
  render();
}

let pushSyncedAt = 0;
async function syncPushSubscription() {
  if (!pushSupported || Notification.permission !== 'granted' || !state.me) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const fresh = async () => {
      const { publicKey } = must(await sb.functions.invoke('push', { body: { action: 'key' } }));
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    };
    if (!sub) sub = await fresh();
    // true = der Push-Dienst hat diese Anmeldung als abgelaufen gemeldet → neue holen
    if (must(await sb.rpc('save_push_subscription', { p_subscription: sub.toJSON() })) === true) {
      await sub.unsubscribe().catch(() => {});
      sub = await fresh();
      if (must(await sb.rpc('save_push_subscription', { p_subscription: sub.toJSON() })) === true) throw Error('Anmeldung abgelaufen');
    }
    pushSyncedAt = Date.now();
    state.pushBroken = false;
    return true;
  } catch (e) {
    console.warn('Push-Anmeldung fehlgeschlagen', e);
    state.pushBroken = true;
    return false;
  }
}
// iPhone-Apps bleiben oft tagelang offen: beim Zurückkehren die Anmeldung gelegentlich auffrischen
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.me && Date.now() - pushSyncedAt > 6 * 3600e3) syncPushSubscription();
});

/* -------------------------------------------------------------------------
 * Austausch
 * ---------------------------------------------------------------------- */

function urgencyLabel(key) {
  return urgencyInfo(key).label;
}

function icsUrl(m) {
  const token = state.session ? state.session.access_token : '';
  return `${CFG.supabaseUrl}/functions/v1/ics?id=${encodeURIComponent(m.id)}&t=${encodeURIComponent(token)}`;
}

const HELP = {
  openEnded: 'Die Aufgabe gilt ab sofort – ohne Uhrzeit, ohne Deadline. Sie steht unter „Fortlaufend“, bis sie erledigt ist. Mit „Rückmeldung“ bleibt sie, bis alle geantwortet haben; sonst hakt die zuständige Person sie mit „Erledigt“ ab.',
  strike: 'Wird die Aufgabe bis zur Deadline nicht erfüllt, gibt es einen Strich auf dem Board der Schande. Reagiert jemand vorher, friert der Timer ein und du nimmst das Ergebnis ab. Eine Aufgabe mit Androhung ist automatisch dringend.',
  autoDelete: 'Die Aufgabe verschwindet zum eingestellten Zeitpunkt automatisch für alle – praktisch für Dinge, die sich danach erledigt haben.',
  event: 'Für Termine mit Dauer: Zusätzlich zum Start gibst du das Ende des Zeitraums an (von Minuten bis Jahren). Der Zeitraum wird auch so in den Kalender übernommen.',
  deadline: 'Bis wann etwas erledigt sein muss. Die Aufgabe wird damit zu einem Ereignis vom Zeitpunkt bis zur Deadline – genau so landet sie auch im Kalender.',
  respondBy: 'Bis wann geantwortet werden soll. Wer bis eine Stunde vor Ablauf noch nicht geantwortet hat, bekommt eine Erinnerung.',
  notify: 'Wenn die Glocke an ist, bekommen alle anderen beim Absenden sofort eine Benachrichtigung. '
    + 'Ist sie aus, wird beim Absenden niemand benachrichtigt – spätere Benachrichtigungen (Erinnerung zum Beginn, Rückmeldungen) kommen trotzdem.',
  remind: 'Wenn die Glocke an ist, bekommen alle zum Beginn des Ereignisses eine Benachrichtigung – das Handy vibriert bzw. klingelt (je nach Einstellungen des Handys). '
    + 'Das funktioniert auch, wenn die App geschlossen ist.',
  ack: 'Die anderen sehen in der aufgeklappten Aufgabe Antwort-Knöpfe – standardmäßig „Erledigt“, oder was du vorgibst (z. B. „Ja“ und „Nein“). '
    + 'Antwortet jemand, bekommst du eine Benachrichtigung. Die Aufgabe bleibt stehen – löschen kannst sie nur du.',
  doneDelete: 'Die anderen können die Aufgabe in der aufgeklappten Ansicht als erledigt markieren. '
    + 'Sie wird dann für alle gelöscht und du bekommst eine Benachrichtigung, dass sie geschlossen wurde.',
};

function helpBtn(key) {
  return `<button type="button" class="help-btn" data-help="${key}" aria-label="Erklärung">?</button>`;
}

function bellToggle(name, checked, label) {
  return `<label class="bell-toggle" title="${esc(label)}">
    <input type="checkbox" name="${name}"${checked ? ' checked' : ''} aria-label="${esc(label)}">
    <span class="bell-on" aria-hidden="true">🔔</span><span class="bell-off" aria-hidden="true">🔕</span>
  </label>`;
}

function switchToggle(name, checked = false) {
  return `<label class="switch"><input type="checkbox" role="switch" name="${name}"${checked ? ' checked' : ''}><span aria-hidden="true"></span></label>`;
}

function ackOptionRow(value) {
  return `<div class="ack-opt">
    <input name="ackOpt" maxlength="40" value="${esc(value)}" placeholder="Antwort, z. B. Ja" aria-label="Antwortmöglichkeit">
    <button type="button" class="ack-del" aria-label="Antwortmöglichkeit entfernen">✕</button>
  </div>`;
}

function showHelp(key) {
  dsSay(HELP[key] || '', { speaker: 'Tipp' });
}
// Alle ?-Knöpfe öffnen die Erklärung als Spiel-Textbox
document.addEventListener('click', (e) => {
  const help = e.target.closest('[data-help]');
  if (!help) return;
  e.preventDefault();
  e.stopPropagation();
  showHelp(help.dataset.help);
}, true);

function formatTimeOnly(iso) {
  return new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

function formatRange(start, end) {
  if (!start) return '';
  if (!end) return formatDateTime(start);
  const a = new Date(start); const b = new Date(end);
  const sameDay = a.toDateString() === b.toDateString();
  return sameDay ? `${formatDateTime(start)} – ${formatTimeOnly(end)}` : `${formatDateTime(start)} – ${formatDateTime(end)}`;
}

const isTodayIso = (iso) => Boolean(iso) && startOfDay(new Date(iso)).getTime() === startOfDay(new Date()).getTime();
/** Ruhiges Schild „Rückmeldung“, wenn von mir eine Rückmeldung gebraucht wird (Antwort verlangt oder Strich angedroht) */
function feedbackTag(m, needsMyAnswer) {
  if (m.closedAt || !isResponsible(m)) return '';
  const strike = m.threatStrike && !m.doneBy && !isFrozen(m);
  if (strike) return '<span class="fb-tag strike" title="Rückmeldung nötig – sonst droht ein Strich">😈 Rückmeldung</span>';
  if (needsMyAnswer) return '<span class="fb-tag" title="Rückmeldung von dir nötig">✉️ Rückmeldung</span>';
  return '';
}
/** Zeitpunkt/Zeitraum einer Aufgabe: ganze Tage (0:00–23:59) als „ganztags“, sonst Uhrzeiten */
function msgWhenText(m, fmt) {
  const s = new Date(m.eventAt), e = m.endAt ? new Date(m.endAt) : null;
  const dayFmt = (d) => (isTodayIso(d.toISOString()) ? 'heute' : d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' }));
  const wholeDay = s.getHours() === 0 && s.getMinutes() === 0 && e && e.getHours() === 23 && e.getMinutes() >= 59;
  if (wholeDay) return sameDay(startOfDay(s), startOfDay(e)) ? `${dayFmt(s)} · ganztags` : `${dayFmt(s)} – ${dayFmt(e)}`;
  if (!e) return fmt(m.eventAt);
  return sameDay(startOfDay(s), startOfDay(e)) ? `${fmt(m.eventAt)}–${formatTimeOnly(m.endAt)}` : `${fmt(m.eventAt)} – ${fmt(m.endAt)}`;
}
/** Kurze Zeitangabe für schmale Karten: heute/morgen nur Uhrzeit, sonst Wochentag bzw. Datum */
function slimWhen(iso) {
  const d = new Date(iso);
  const today = startOfDay(new Date());
  const diff = Math.round((startOfDay(d) - today) / 86400e3);
  const t = formatTimeOnly(iso);
  if (diff === 0) return t;
  if (diff === 1) return `morgen ${t}`;
  if (diff > 1 && diff < 7) return `${d.toLocaleDateString('de-DE', { weekday: 'short' })} ${t}`;
  return `${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })} ${t}`;
}
const headImg = (u) => figureImg(u, 'head', 'fw-head');

/** Schmale Karte auf Start – nur das Wichtigste; Antippen öffnet das Details-Popup */
function messageHtml(m) {
  return startLayout() === 'cards' ? messageCardHtml(m) : messageSlimHtml(m);
}
/* ---- Start-Ansicht „Sammelkarten“: große, einheitliche Karten (Antippen → Popup) ---- */

/** Zeit für große Karten: heute nur Uhrzeit, sonst Wochentag/Datum + Uhrzeit */
function cardWhen(iso) {
  return isTodayIso(iso) ? formatTimeOnly(iso) : `${new Date(iso).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })}, ${formatTimeOnly(iso)}`;
}

function messageCardHtml(m) {
  const mine = state.me && m.authorId === state.me.id;
  const unread = unreadComments(m);
  const responsible = isResponsible(m);
  const forWhom = m.assignees.map(userById).filter(Boolean);
  const awaitingReview = m.threatStrike && !m.closedAt && isFrozen(m);
  const author = userById(m.authorId);
  const exp = expiryOf(m);
  const resps = state.responses.get(m.id) || [];
  const myResp = state.me ? resps.find((r) => r.userId === state.me.id) : null;
  const comments = (state.comments.get(m.id) || []).length;
  const needsMyAnswer = m.needsAck && responsible && !myResp && !m.closedAt;
  const fb = feedbackTag(m, needsMyAnswer);
  const timed = m.eventAt && (m.endAt || Date.parse(m.eventAt) > Date.parse(m.createdAt) + 5 * 60e3);
  const done = m.doneBy && !awaitingReview;
  let time = '';
  if (exp) time = `<span class="bc-time exp">⌛ ${exp.kind === 'respond' ? 'Antwort' : 'Deadline'} · <span data-left="${esc(exp.at)}">${esc(timeLeft(exp.at))}</span></span>`;
  else if (m.deadlineAt && !m.closedAt && !done) time = `<span class="bc-time dl${Date.parse(m.deadlineAt) < Date.now() ? ' over' : ''}">⏳ bis ${esc(cardWhen(m.deadlineAt))}</span>`;
  else if (timed) time = `<span class="bc-time">🕒 ${esc(msgWhenText(m, cardWhen))}</span>`;
  else if (m.openEnded && !done && !m.closedAt) time = '<span class="bc-time open">⚡ Offen bis erledigt</span>';
  const status = m.closedAt
    ? (m.reviewStatus === 'accepted' ? '👍 Abgenommen' : m.reviewStatus === 'rejected' || m.reviewStatus === 'missed' ? '😈 Strich vergeben' : '🔒 Geschlossen')
    : awaitingReview ? (mine ? '⏸️ Bitte abnehmen' : '⏸️ Wartet auf Abnahme') : done ? `✓ Erledigt von ${esc(nameOf(m.doneBy, '?'))}` : '';
  return `
  <article class="bcard bc-task u-${esc(m.urgency)}${m.closedAt ? ' is-closed' : ''}${done ? ' is-done' : ''}${exp ? ' expiring' : ''}${state.highlight === m.id ? ' flash' : ''}"
    id="msg-${esc(m.id)}" data-msg="${esc(m.id)}" tabindex="0" role="button" aria-label="${esc(m.title)} – Details öffnen">
    <div class="bc-side">${ballSvg(urgencyInfo(m.urgency).ball, 38)}<span class="bc-badge">${esc(urgencyLabel(m.urgency))}</span></div>
    <div class="bc-body">
      ${time || fb ? `<div class="bc-top">${time}${fb}</div>` : ''}
      <h3 class="bc-title">${esc(m.title)}</h3>
      <div class="bc-meta">
        <span class="sl-who">${headImg(author)}${esc(mine ? 'Du' : author ? author.firstName : '?')}${forWhom.length ? `<span class="sl-arrow">➜</span>${forWhom.map(headImg).join('')}${esc(forWhom.map((u) => (u.id === state.me.id ? 'dich' : u.firstName)).join(' & '))}` : ''}</span>
        ${status ? `<span class="bc-status">${status}</span>` : ''}
        ${m.threatStrike && !m.closedAt && !fb ? '<span>😈 Strich droht</span>' : ''}
        ${m.needsAck && !needsMyAnswer ? `<span>✉️ ${resps.length} Antwort${resps.length === 1 ? '' : 'en'}</span>` : ''}
        ${unread ? `<span class="bc-new">💬 ${unread} neu</span>` : ''}
      </div>
    </div>
  </article>`;
}

function eventBigCardHtml(ev, overdue = false) {
  const todo = isTodo(ev);
  const inv = myInvite(ev);
  const comments = state.eventComments.filter((c) => c.eventId === ev.id).length;
  const pendingOthers = invitesOf(ev).filter((i) => i.status === 'pending').length;
  const people = eventPeople(ev);
  const sd = evStartDay(ev), ed = evEndDay(ev);
  let time;
  if (ev.allDay) time = sameDay(sd, ed) ? (isTodayIso(ev.startAt) ? 'Heute · ganztägig' : `${sd.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })} · ganztägig`)
    : `${sd.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })} – ${ed.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })}`;
  else time = `${cardWhen(ev.startAt)}${ev.endAt !== ev.startAt ? `–${sameDay(sd, ed) ? formatTimeOnly(ev.endAt) : cardWhen(ev.endAt)}` : ''}`;
  return `<article class="bcard bc-ev${todo ? ' bc-todo' : ''}${overdue ? ' overdue' : ''}" data-event-card="${esc(ev.id)}" data-occ="${esc(ev.occ || '')}" tabindex="0" role="button" style="--c:${eventColor(ev)}">
    <div class="bc-side">${todo ? '<span class="bc-bell">🔔</span>' : `<span class="bc-heads">${eventHeads(ev, 'bc-head')}</span>`}<span class="bc-badge">${todo ? 'ERINN.' : 'TERMIN'}</span></div>
    <div class="bc-body">
      <div class="bc-top"><span class="bc-time${overdue ? ' over' : ''}">${todo ? '🔔' : '🕒'} ${esc(time)}</span></div>
      <h3 class="bc-title">${esc(ev.title)}</h3>
      <div class="bc-meta">
        <span class="sl-who">${people.map((u) => `${headImg(u)}${esc(u.id === state.me.id ? 'Du' : u.firstName)}`).join(' & ')}</span>
        ${ev.location ? `<span>📍 ${esc(ev.location)}</span>` : ''}
        ${ev.recurrence ? `<span>🔁 ${esc(recurrenceLabel(ev.recurrence))}</span>` : ''}
        ${inv && inv.status === 'accepted' ? '<span>✅ zugesagt</span>' : ''}
        ${pendingOthers && ev.ownerId === state.me.id ? `<span>⏳ ${pendingOthers} Antwort${pendingOthers === 1 ? '' : 'en'} offen</span>` : ''}
        ${evUnread(ev) ? `<span class="bc-new">💬 ${evUnread(ev)} neu</span>` : ''}
      </div>
    </div>
  </article>`;
}


function messageSlimHtml(m) {
  const mine = state.me && m.authorId === state.me.id;
  const unread = unreadComments(m);
  const responsible = isResponsible(m);
  const forWhom = m.assignees.map(userById).filter(Boolean);
  const awaitingReview = m.threatStrike && !m.closedAt && isFrozen(m);
  const author = userById(m.authorId);
  const exp = expiryOf(m);
  const resps = state.responses.get(m.id) || [];
  const myResp = state.me ? resps.find((r) => r.userId === state.me.id) : null;
  const comments = (state.comments.get(m.id) || []).length;
  const needsMyAnswer = m.needsAck && responsible && !myResp && !m.closedAt;
  const fb = feedbackTag(m, needsMyAnswer);
  const timed = m.eventAt && (m.endAt || Date.parse(m.eventAt) > Date.parse(m.createdAt) + 5 * 60e3);
  const done = m.doneBy && !awaitingReview;
  // Zeit-Feld: Countdown > Deadline > Zeitpunkt
  let pill = '';
  if (exp) pill = `<span class="sl-time exp">⌛ <span data-left-short="${esc(exp.at)}">${esc(timeLeftShort(exp.at))}</span></span>`;
  else if (m.deadlineAt && !m.closedAt && !done) pill = `<span class="sl-time dl${Date.parse(m.deadlineAt) < Date.now() ? ' over' : ''}">⏳ ${esc(slimWhen(m.deadlineAt))}</span>`;
  else if (timed) pill = `<span class="sl-time">${esc(msgWhenText(m, slimWhen))}</span>`;
  else if (m.openEnded && !done && !m.closedAt) pill = '<span class="sl-time open">⚡ offen</span>';
  const who = `${headImg(author)}${forWhom.length ? `<span class="sl-arrow">➜</span>${forWhom.map(headImg).join('')}<span>${esc(forWhom.map((u) => (u.id === state.me.id ? 'dich' : u.firstName)).join(' & '))}</span>` : `<span>${esc(mine ? 'Du' : author ? author.firstName : '?')}</span>`}`;
  const status = m.closedAt
    ? (m.reviewStatus === 'accepted' ? '👍 abgenommen' : m.reviewStatus === 'rejected' || m.reviewStatus === 'missed' ? '😈 Strich' : '🔒 zu')
    : awaitingReview ? (mine ? '⏸️ abnehmen!' : '⏸️ wartet') : done ? `✓ ${esc(nameOf(m.doneBy, '?'))}` : '';
  return `
  <article class="slim msg-slim u-${esc(m.urgency)}${m.closedAt ? ' is-closed' : ''}${done ? ' is-done' : ''}${exp ? ' expiring' : ''}${state.highlight === m.id ? ' flash' : ''}"
    id="msg-${esc(m.id)}" data-msg="${esc(m.id)}" tabindex="0" role="button" aria-label="${esc(m.title)} – Details öffnen">
    <span class="sl-ico">${ballSvg(urgencyInfo(m.urgency).ball, 26)}</span>
    <div class="sl-main">
      <div class="sl-top">${pill}<b class="sl-title">${esc(m.title)}</b></div>
      <div class="sl-meta">
        <span class="sl-who">${who}</span>
        ${status ? `<span class="sl-status">${status}</span>` : ''}
        ${m.threatStrike && !m.closedAt && !fb ? '<span title="Strich bei Nichterfüllung">😈</span>' : ''}
        ${m.needsAck && !needsMyAnswer ? `<span>✉️ ${resps.length}</span>` : ''}
      </div>
    </div>
    <span class="sl-flags">
      ${fb}
      ${unread ? `<span class="sl-flag new" title="Neue Kommentare">💬<b>${unread}</b></span>` : ''}
    </span>
  </article>`;
}

/** Details-Popup: alles, was die Karte bietet */
function openMessageDetail(id) {
  const m = state.messages.find((x) => x.id === id);
  if (!m) { toast('Diese Nachricht gibt es nicht mehr.'); return; }
  if (state.msgDetail) state.msgDetail.close();
  openModal(`<div class="msg-detail-body">${messageFullHtml(m)}</div>`, {
    cls: 'ev-modal msg-detail-modal',
    onMount: (modal, close) => {
      const done = () => { if (state.msgDetail && state.msgDetail.id === id) state.msgDetail = null; close(); };
      state.msgDetail = { id, close: done, modal };
      modal.closest('.modal-backdrop').addEventListener('click', (e) => {
        if (e.target.classList.contains('modal-backdrop') || e.target.closest('[data-close]')) { if (state.msgDetail && state.msgDetail.id === id) state.msgDetail = null; }
      });
      bindMessage($('[data-msg-full]', modal), { toggle: false });
    },
  });
}

/** Offenes Details-Popup auf den neuesten Stand bringen (Entwurf im Kommentarfeld bleibt) */
function refreshMessageDetail(id) {
  const d = state.msgDetail;
  if (!d || (id && d.id !== id)) return;
  if (!d.modal.isConnected) { state.msgDetail = null; return; }
  const m = state.messages.find((x) => x.id === d.id);
  if (!m) { d.close(); return; }
  const el = $('[data-msg-full]', d.modal);
  const input = el && el.querySelector('.comment-form input');
  const draft = input ? input.value : '';
  const opened = new Set([...d.modal.querySelectorAll('[data-attachment][open]')].map((entry) => entry.dataset.attachment));
  const tpl = document.createElement('template');
  tpl.innerHTML = messageFullHtml(m).trim();
  const fresh = tpl.content.firstElementChild;
  const slides = new Map([...d.modal.querySelectorAll('card-photos[data-slideshow]')].map((gallery) => [gallery.dataset.id, gallery.dataset.slide || '0']));
  fresh.querySelectorAll('card-photos[data-slideshow]').forEach((gallery) => { gallery.dataset.slide = slides.get(gallery.dataset.id) || '0'; });
  if (el) el.replaceWith(fresh); else $('.msg-detail-body', d.modal).appendChild(fresh);
  fresh.querySelectorAll('[data-attachment]').forEach((entry) => { entry.open = opened.has(entry.dataset.attachment); });
  bindMessage(fresh, { toggle: false });
  const ni = fresh.querySelector('.comment-form input');
  if (ni) ni.value = draft;
}

/** Details-Popup einer Aufgabe/Info – gleicher Aufbau wie beim Termin, Farbe nach Dringlichkeit */
function messageFullHtml(m) {
  const mine = state.me && m.authorId === state.me.id;
  const author = userById(m.authorId);
  markCommentsSeen(m.id);
  const pin = prefs.pins[m.id] && Date.parse(prefs.pins[m.id]) > Date.now() ? prefs.pins[m.id] : null;
  const responsible = isResponsible(m);
  const canMarkDone = responsible && !m.doneBy && !m.closedAt && (m.checks.length || (!m.needsAck && (m.deleteOnDone || m.deadlineAt || m.openEnded)));
  const forWhom = m.assignees.map(userById).filter(Boolean);
  const awaitingReview = m.threatStrike && !m.closedAt && isFrozen(m);
  const options = m.needsAck ? (m.ackOptions || ['Erledigt']) : [];
  const resps = state.responses.get(m.id) || [];
  const myResp = state.me ? resps.find((r) => r.userId === state.me.id) : null;
  const comments = state.comments.get(m.id) || [];
  const exp = expiryOf(m);
  const timed = m.eventAt && (m.endAt || Date.parse(m.eventAt) > Date.parse(m.createdAt) + 5 * 60e3);
  const info = isInfo(m);
  const statusLine = m.closedAt
    ? (m.reviewStatus === 'accepted' ? '👍 Abgenommen – geschlossen'
      : m.reviewStatus === 'rejected' ? `😈 Strich vergeben: ${m.strikeNote || ''}`
      : m.reviewStatus === 'missed' ? '😈 Deadline verpasst – Strich vergeben'
      : '🔒 Geschlossen – Deadline abgelaufen')
    : awaitingReview ? `⏸️ Timer eingefroren – ${mine ? 'bitte abnehmen' : 'wartet auf Abnahme'}` : '';
  const portrait = figureImg(author, 'task', 'ev-sprite msg-sprite');
  return `<div class="ev-detail msg-detail u-${esc(m.urgency)}" id="msgd-${esc(m.id)}" data-msg="${esc(m.id)}" data-msg-full="${esc(m.id)}">
    <div class="ev-banner">
      <div class="ev-banner-sprites">${portrait}</div>
      <div class="ev-banner-text">
        <span class="ev-tag">${m.inHandbook ? 'TRAINER-HANDBUCH' : `${info ? 'ℹ️ INFO' : '📋 AUFGABE'} · ${esc(urgencyLabel(m.urgency))}`}</span>
        <h2>${m.doneBy || m.closedAt ? '✓ ' : ''}${esc(m.title)}</h2>
      </div>
      <span class="msg-banner-ball">${ballSvg(urgencyInfo(m.urgency).ball, 34)}</span>
      <button class="icon-btn" data-close aria-label="Schließen">✕</button>
    </div>
    <div class="ev-rows">
      ${m.inHandbook ? guidePhotosHtml(m) : ''}
      ${exp ? `<div class="ev-row exp-row"><span>⌛</span><b>${exp.kind === 'respond' ? 'Deine Rückmeldung fehlt' : 'Läuft aus'} – <span data-left="${esc(exp.at)}">${esc(timeLeft(exp.at))}</span> (bis ${esc(formatTimeOnly(exp.at))})</b></div>` : ''}
      ${m.openEnded ? `<div class="ev-row"><span>⚡</span><b>Sofort &amp; offen – bleibt, bis ${m.needsAck ? 'alle geantwortet haben' : 'sie erledigt ist'}</b></div>` : ''}
      ${timed ? `<div class="ev-row"><span>🕒</span><b>${esc(formatRange(m.eventAt, m.endAt))}${m.remindAtStart ? ' 🔔' : ''}</b></div>` : ''}
      ${m.deadlineAt ? `<div class="ev-row"><span>⏳</span><b class="${Date.parse(m.deadlineAt) < Date.now() && !m.closedAt ? 'over' : ''}">Deadline: ${esc(formatDateTime(m.deadlineAt))}</b></div>` : ''}
      ${m.needsAck && m.respondBy ? `<div class="ev-row"><span>✉️</span><b>Antworten bis ${esc(formatDateTime(m.respondBy))}</b></div>` : ''}
      ${m.description ? `<div class="ev-row"><span>📝</span><p>${esc(m.description)}</p></div>` : ''}
      <div class="ev-row"><span>👤</span><div class="ev-people">
        <div>Von ${esc(author ? fullName(author) : 'Unbekannt')} <small>· ${esc(relative(m.createdAt))}</small></div>
        ${forWhom.length ? `<div>👉 Für ${forWhom.map((u) => `${headImg(u)}${esc(u.id === state.me.id ? 'dich' : u.firstName)}`).join(' & ')}</div>` : ''}
      </div></div>
      ${statusLine ? `<div class="ev-row"><span>📌</span><b class="${m.reviewStatus === 'rejected' || m.reviewStatus === 'missed' ? 'over' : ''}">${esc(statusLine)}</b></div>` : ''}
      ${m.threatStrike && !m.closedAt ? '<div class="ev-row"><span>😈</span><b>Strich auf dem Board der Schande bei Nichterfüllung</b></div>' : ''}
      ${m.doneBy ? `<div class="ev-row"><span>✅</span><b>Erledigt von ${esc(nameOf(m.doneBy, 'jemandem'))}${m.doneAt ? ` · ${esc(formatDateTime(m.doneAt))} Uhr` : ''}</b></div>` : ''}
      ${!m.doneBy && m.deleteOnDone ? '<div class="ev-row"><span>🧹</span><small class="hint">Wird gelöscht, wenn erledigt</small></div>' : ''}
      ${m.deleteAt ? `<div class="ev-row"><span>🗑️</span><small class="hint">Löscht sich ${esc(relative(m.deleteAt))} (${esc(formatDateTime(m.deleteAt))})</small></div>` : ''}
      ${pin ? `<div class="ev-row"><span>📌</span><small class="hint">In „Fortlaufend“ bis ${esc(formatDateTime(pin))}</small></div>` : ''}
    </div>
    ${m.inHandbook ? '' : cardPhotosHtml('message', m)}
    ${m.linkedInfoIds.map(linkedInfoHtml).join('')}
    ${m.attachedNotes.map((note, i) => attachedNoteHtml(m, note, i)).join('')}
    ${m.needsAck ? `<div class="ev-answer">
      <span>${responsible && !m.closedAt ? (myResp ? `Deine Antwort: <b>${esc(myResp.option)}</b> – ändern?` : 'Deine Rückmeldung:') : 'Antworten:'}</span>
      ${responsible && !m.closedAt ? `<div class="reply-btns">${options.map((o) => `<button class="btn${myResp && myResp.option === o ? ' primary' : ''}" data-reply="${esc(m.id)}" data-option="${esc(o)}">${esc(o)}</button>`).join('')}</div>` : ''}
      ${resps.length ? `<ul class="reply-list">${resps.map((r) => `<li><b>${esc(nameOf(r.userId, '?'))}:</b> ${esc(r.option)}</li>`).join('')}</ul>` : `<small class="hint">${mine ? 'Noch keine Antwort.' : ''}</small>`}
    </div>` : ''}
    ${canMarkDone ? `<div class="ev-answer"><span>${m.checks.includes(false) ? 'Erst alle Listenpunkte abhaken.' : 'Noch offen.'}</span><div class="ev-answer-btns"><button type="button" class="btn primary" data-done="${esc(m.id)}" ${m.checks.includes(false) ? 'disabled' : ''}>✓ Erledigt</button></div></div>` : ''}
    ${mine && awaitingReview ? `<div class="ev-answer"><span>Rückmeldung ist da – nimm das Ergebnis ab:</span><div class="ev-answer-btns">
      <button type="button" class="btn primary" data-review="${esc(m.id)}" data-verdict="accept">👍 Abnehmen</button>
      <button type="button" class="btn danger" data-review="${esc(m.id)}" data-verdict="strike">😈 Strich vergeben</button></div></div>` : ''}
    ${info && !m.inHandbook ? `<div class="ev-answer"><span>📌 In „Fortlaufend“ behalten (nur für dich):</span><div class="chips">
      ${[['1 Tag', 1], ['3 Tage', 3], ['1 Woche', 7], ['1 Monat', 30]].map(([l, d]) => `<button type="button" class="chip" data-pin="${esc(m.id)}" data-days="${d}">${l}</button>`).join('')}
      ${pin ? `<button type="button" class="chip" data-pin="${esc(m.id)}" data-days="0">Nicht mehr</button>` : ''}</div></div>` : ''}
    <div class="ev-comments">
      <h3>Kommentare</h3>
      ${comments.length ? comments.map((c) => { const own = state.me && c.authorId === state.me.id; return `<div class="comment${own ? ' own' : ''}">
        <span class="c-head"><b>${esc(nameOf(c.authorId, '?'))}</b> · <span data-rel="${esc(c.createdAt)}">${esc(relative(c.createdAt))}</span>${own ? ` <button class="c-del" data-del-comment="${esc(c.id)}" aria-label="Kommentar löschen">✕</button>` : ''}</span>
        <p>${esc(c.body)}</p></div>`; }).join('') : '<p class="hint">Noch keine Kommentare.</p>'}
      <form class="comment-form" data-comment-form="${esc(m.id)}">
        <input name="body" maxlength="1000" placeholder="Kommentar schreiben …" autocomplete="off" aria-label="Kommentar">
        <button class="btn small primary" type="submit">Senden</button>
      </form>
    </div>
    <div class="modal-actions">${editCardButton(m)}
      ${mine ? `<button type="button" class="btn danger" data-delete="${esc(m.id)}">Löschen</button>` : ''}
    </div>
  </div>`;
}

function bindMessage(el, { toggle = true } = {}) {
  let checkOffset = 0;
  const message = state.messages.find((m) => m.id === el.dataset.msg);
  el.querySelectorAll('.task-note').forEach((attachment, i) => {
    bindAttachedNote(attachment, message, message.attachedNotes[i], checkOffset);
    checkOffset += snapCheckCount(message.attachedNotes[i]);
  });
  el.querySelectorAll('[data-note-refresh]').forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault();
    if (message) refreshMessageNote(message, Number(b.dataset.noteRefresh));
  }));
  if (toggle) {
    // Start: schmale Karte – Antippen öffnet die Details
    el.addEventListener('click', (e) => {
      if (e.target.closest('a, button, input, textarea, form')) return;
      openMessageDetail(el.dataset.msg);
    });
    el.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); openMessageDetail(el.dataset.msg); }
    });
  }
  el.querySelectorAll('[data-edit-card]').forEach((b) => b.addEventListener('click', () => editCard(b.dataset.editCard)));
  el.querySelectorAll('[data-details]').forEach((b) => b.addEventListener('click', () => openMessageDetail(b.dataset.details)));
  el.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', () => markDone(b.dataset.done, b)));
  el.querySelectorAll('[data-review]').forEach((b) => b.addEventListener('click', () => reviewMessage(b.dataset.review, b.dataset.verdict, b)));
  el.querySelectorAll('[data-pin]').forEach((b) => b.addEventListener('click', () => {
    const days = Number(b.dataset.days);
    setPin(b.dataset.pin, days ? new Date(Date.now() + days * 86400e3).toISOString() : null);
    toast(days ? `📌 Bleibt ${b.textContent} in „Laufend“` : 'Nicht mehr in „Laufend“');
  }));
  el.querySelectorAll('[data-reply]').forEach((b) => b.addEventListener('click', () => sendReply(b.dataset.reply, b.dataset.option, b)));
  el.querySelectorAll('[data-del-comment]').forEach((b) => b.addEventListener('click', () => deleteComment(b.dataset.delComment, el.dataset.msg)));
  el.querySelectorAll('[data-comment-form]').forEach((f) => f.addEventListener('submit', (e) => { e.preventDefault(); sendComment(f); }));
  el.querySelectorAll('[data-delete]').forEach((b) =>
    b.addEventListener('click', async () => {
      const question = message?.inHandbook ? 'Anleitung löschen? Auch der Link in Aufgaben wird entfernt.' : 'Diese Nachricht wirklich löschen?';
      if (!(await dsAsk(question, { yes: 'Löschen', danger: true }))) return;
      try {
        must(await sb.from('messages').delete().eq('id', b.dataset.delete));
        if (state.msgDetail && state.msgDetail.id === b.dataset.delete) state.msgDetail.close();
        removeMessage(b.dataset.delete);
      } catch (e) {
        toast(e.message);
      }
    })
  );
}

/** Nur eine Karte neu zeichnen – ein angefangener Kommentar bleibt erhalten. */
function rerenderMessage(id) {
  refreshMessageDetail(id);
  rerenderStartCard(id);
}
function rerenderStartCard(id) {
  if (state.tab !== 'start') return;
  const el = document.getElementById(`msg-${id}`);
  const m = state.messages.find((x) => x.id === id);
  if (!el || !m) { render(); return; }
  if (el.closest('[data-section]') && el.closest('[data-section]').dataset.section !== sectionOf(m)) { render(); return; }
  const input = el.querySelector('.comment-form input');
  const draft = input ? input.value : '';
  const focused = input && document.activeElement === input;
  if (m.urgency === 'info') { render(); return; }
  const tpl = document.createElement('template');
  tpl.innerHTML = messageHtml(m).trim();
  const fresh = tpl.content.firstElementChild;
  fresh.classList.remove('flash');
  el.replaceWith(fresh);
  bindMessage(fresh);
  const ni = fresh.querySelector('.comment-form input');
  if (ni) { ni.value = draft; if (focused) ni.focus({ preventScroll: true }); }
}

async function invokeOrThrow(body) {
  const r = await sb.functions.invoke('push', { body });
  if (r.error) {
    let msg = 'Das hat nicht geklappt.';
    try { msg = (await r.error.context.json()).error || msg; } catch { /* egal */ }
    throw new Error(msg);
  }
  return r.data;
}

async function sendReply(id, option, btn) {
  const m = state.messages.find((x) => x.id === id);
  if (!(await confirmStep(`Antwort „${option}“${m ? ` auf „${m.title}“` : ''} senden?`))) return;
  btn.disabled = true;
  try {
    await invokeOrThrow({ action: 'respond', messageId: id, option });
    const list = (state.responses.get(id) || []).filter((r) => r.userId !== state.me.id);
    list.push({ userId: state.me.id, option, createdAt: new Date().toISOString() });
    state.responses.set(id, list);
    rerenderMessage(id);
    toast(`Antwort gesendet: ${option}`);
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
  }
}

async function sendComment(form) {
  const id = form.dataset.commentForm;
  const input = form.elements.body;
  const body = input.value.trim();
  if (!body) return;
  const btn = form.querySelector('button');
  btn.disabled = true;
  try {
    const row = must(await sb.from('message_comments').insert({ message_id: id, body }).select().single());
    addComment(mapComment(row));
    input.value = '';
    rerenderMessage(id);
    sb.functions.invoke('push', { body: { action: 'comment', commentId: row.id } })
      .then((r) => r.error && console.warn('Benachrichtigung fehlgeschlagen', r.error));
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
  }
}

async function deleteComment(commentId, messageId) {
  if (!(await dsAsk('Kommentar löschen?', { yes: 'Löschen', danger: true }))) return;
  try {
    must(await sb.from('message_comments').delete().eq('id', commentId));
    removeComment(commentId, messageId);
  } catch (e) {
    toast(e.message);
  }
}

function mapComment(r) {
  return { id: r.id, messageId: r.message_id, authorId: r.author_id, body: r.body, createdAt: r.created_at };
}

function addComment(c) {
  const list = state.comments.get(c.messageId) || [];
  if (!list.some((x) => x.id === c.id)) list.push(c);
  list.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  state.comments.set(c.messageId, list);
}

function removeComment(id, messageId) {
  for (const [mid, list] of state.comments) {
    if (messageId && mid !== messageId) continue;
    const next = list.filter((c) => c.id !== id);
    if (next.length !== list.length) { state.comments.set(mid, next); rerenderMessage(mid); }
  }
}

function setResponse(r) {
  const list = (state.responses.get(r.message_id) || []).filter((x) => x.userId !== r.user_id);
  list.push({ userId: r.user_id, option: r.option, createdAt: r.created_at });
  state.responses.set(r.message_id, list);
}

/* ---- Pro Gerät gemerkt: gelesene Kommentare, zugeklappte Infos, „Laufend“-Pins, offene Bereiche ---- */
function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* privat */ }
}
const prefs = {
  seen: lsGet('familie.seenComments', {}),
  seenEv: lsGet('familie.seenEvComments', {}),          // messageId -> Zeitpunkt des zuletzt gesehenen Kommentars
  infoClosed: new Set(lsGet('familie.infoClosed', [])), // Infos, die man zugeklappt hat
  pins: lsGet('familie.pins', {}),                   // messageId -> „in Laufend behalten bis“
  sections: lsGet('familie.sections', {}),           // Bereich -> offen?
  folds: lsGet('familie.folds', {}),                 // Gruppen in Bereichen / Filter-Menü -> offen?
};

function isExpanded(m) {
  return state.expanded.has(m.id);
}

function unreadComments(m) {
  const seen = prefs.seen[m.id] ? Date.parse(prefs.seen[m.id]) : 0;
  return (state.comments.get(m.id) || []).filter((c) => (!state.me || c.authorId !== state.me.id) && Date.parse(c.createdAt) > seen).length;
}

function markCommentsSeen(id) {
  const list = state.comments.get(id) || [];
  const last = list.length ? list[list.length - 1].createdAt : new Date().toISOString();
  if (prefs.seen[id] !== last) {
    const hadUnread = unreadComments(state.messages.find((m) => m.id === id) || { id }) > 0;
    prefs.seen[id] = last; lsSet('familie.seenComments', prefs.seen);
    // Hinweis „neuer Kommentar“ auf Start sofort entfernen
    if (hadUnread) setTimeout(() => { if (state.tab === 'start') rerenderStartCard(id); }, 0);
  }
}
/* Termin-Kommentare: gelesen merken (pro Gerät) – Hinweis nur für Kommentare anderer */
const evSeenKey = 'familie.seenEvComments';
function evUnread(ev) {
  const seen = (prefs.seenEv || {})[ev.id];
  const t = seen ? Date.parse(seen) : 0;
  return state.eventComments.filter((c) => c.eventId === ev.id && c.authorId !== state.me.id && Date.parse(c.createdAt) > t).length;
}
function markEvCommentsSeen(id) {
  prefs.seenEv = prefs.seenEv || lsGet(evSeenKey, {});
  const list = state.eventComments.filter((c) => c.eventId === id);
  const last = list.length ? list[list.length - 1].createdAt : new Date().toISOString();
  if (prefs.seenEv[id] !== last) { prefs.seenEv[id] = last; lsSet(evSeenKey, prefs.seenEv); return true; }
  return false;
}

function toggleMessage(el) {
  const id = el.dataset.msg;
  const m = state.messages.find((x) => x.id === id);
  if (!m) return;
  const open = !isExpanded(m);
  if (open) state.expanded.add(id); else state.expanded.delete(id);
  if (open) markCommentsSeen(id);
  // Karte neu aufbauen → beim Zuklappen exakt wieder in der Ausgangsform
  rerenderMessage(id);
  if (!open) {
    const fresh = document.getElementById(`msg-${id}`);
    if (fresh && fresh.getBoundingClientRect().top < 70) fresh.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setPin(id, until) {
  if (until) prefs.pins[id] = until; else delete prefs.pins[id];
  lsSet('familie.pins', prefs.pins);
  render();
}

async function reviewMessage(id, verdict, btn) {
  const send = async (reason) => {
    btn.disabled = true;
    try {
      await invokeOrThrow({ action: 'review', messageId: id, verdict, reason });
      const m = state.messages.find((x) => x.id === id);
      if (m) {
        m.closedAt = new Date().toISOString();
        m.reviewStatus = verdict === 'accept' ? 'accepted' : 'rejected';
        m.strikeNote = verdict === 'accept' ? null : reason;
        render();
      }
      toast(verdict === 'accept' ? '👍 Abgenommen – die Aufgabe ist geschlossen.' : '⚖️ Strich vergeben – wartet auf Anerkennung.');
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
    }
  };
  if (verdict === 'accept') {
    if (await confirmStep('Ergebnis abnehmen und die Aufgabe ohne Strich schließen?', 'Ja, abnehmen')) send();
    return;
  }
  openModal(
    `${judgeHeadHtml('Strich vergeben', 'Urteil nach Abnahme')}
     <form class="form" id="strike-form">
       <label class="field"><span>Grund (wird protokolliert)</span>
         <textarea name="reason" maxlength="200" required placeholder="z. B. Zimmer nur halb aufgeräumt"></textarea></label>
       <p class="error" id="strike-error"></p>
       <div class="modal-actions">
         <button type="button" class="btn" data-close>Abbrechen</button>
         <button type="submit" class="btn judge-btn">⚖️ Strich vergeben</button>
       </div>
     </form>`,
    {
      cls: 'judge',
      onMount: (modal, close) => {
        const form = $('#strike-form', modal);
        form.elements.reason.focus();
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const reason = form.elements.reason.value.trim();
          if (!reason) { $('#strike-error', modal).textContent = 'Bitte einen Grund angeben.'; return; }
          close();
          send(reason);
        });
      },
    }
  );
}

async function markDone(id, btn) {
  const m = state.messages.find((x) => x.id === id);
  if (!(await confirmStep(`„${m ? m.title : 'Aufgabe'}“ als erledigt melden?`, 'Ja, erledigt'))) return;
  btn.disabled = true;
  try {
    const r = await sb.functions.invoke('push', { body: { action: 'done', messageId: id } });
    if (r.error) {
      let msg = 'Das hat nicht geklappt.';
      try { msg = (await r.error.context.json()).error || msg; } catch { /* egal */ }
      throw new Error(msg);
    }
    if (r.data && r.data.review) {
      const m = state.messages.find((x) => x.id === id);
      if (m) { m.doneBy = state.me.id; m.doneAt = new Date().toISOString(); rerenderMessage(id); }
      toast('⏸️ Gemeldet – der Timer ist eingefroren, der Urheber nimmt ab.');
      return;
    }
    if (r.data && r.data.deleted) { removeMessage(id); toast('Erledigt – die Aufgabe wurde geschlossen ✓'); }
    else {
      const m = state.messages.find((x) => x.id === id);
      if (m) { m.doneBy = state.me.id; m.doneAt = new Date().toISOString(); render(); }
      toast('Als erledigt markiert ✓');
    }
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
  }
}

/* ---- Bereiche der Startseite ---- */
const SECTIONS = [
  { key: 'auslaufend', label: 'Läuft aus', open: true },
  { key: 'heute', label: 'Heute', open: true },
  { key: 'morgen', label: 'Morgen', open: true },
  { key: 'woche', label: 'Nächste 7 Tage', open: true },
  { key: 'laufend', label: 'Fortlaufend', open: true },
  { key: 'spaeter', label: 'Später', open: false },
  { key: 'vergangen', label: 'Vergangen', open: false },
];
const URGENCY_RANK = { dringend: 0, wichtig: 1, normal: 2, info: 3 };

/** Strich angedroht und jemand hat reagiert → Timer eingefroren, der Urheber nimmt ab */
function isFrozen(m) {
  return Boolean(m.doneBy) || (state.responses.get(m.id) || []).length > 0;
}

const foldOpen = (k) => prefs.folds[k] !== false;
function sectionOpen(sec) {
  return sec.key in prefs.sections ? Boolean(prefs.sections[sec.key]) : sec.open;
}

function compareMessages(a, b) {
  const u = (URGENCY_RANK[a.urgency] ?? 2) - (URGENCY_RANK[b.urgency] ?? 2);
  if (u) return u;
  return Date.parse(a.eventAt || a.createdAt) - Date.parse(b.eventAt || b.createdAt);
}

/* ---- Läuft aus: Deadline / Rückmelde-Frist in den letzten 12 Stunden ---- */
const EXPIRY_WINDOW = 12 * 3600e3;
const isResponsible = (m) => Boolean(state.me) && (m.assignees.length ? m.assignees.includes(state.me.id) : m.authorId !== state.me.id);
/** Was läuft für mich bald aus? → { at, kind: 'deadline' | 'respond' } oder null */
function expiryOf(m, now = Date.now()) {
  if (!state.me || m.closedAt || isInfo(m) || !isResponsible(m)) return null;
  const soon = (iso) => iso && Date.parse(iso) > now && Date.parse(iso) - now <= EXPIRY_WINDOW;
  const opts = [];
  if (soon(m.deadlineAt) && !m.doneBy) opts.push({ at: m.deadlineAt, kind: 'deadline' });
  if (m.needsAck && soon(m.respondBy) && !(state.responses.get(m.id) || []).some((r) => r.userId === state.me.id)) opts.push({ at: m.respondBy, kind: 'respond' });
  return opts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0] || null;
}
/** Erinnerung (mit Erledigt-Knopf) mit Uhrzeit, deren Ende in den nächsten 12 Stunden liegt */
function todoExpiry(inst, now = Date.now()) {
  if (!isTodo(inst) || !inst.needsDone || inst.allDay || doneInfo(inst) || !todoResponsible(inst)) return null;
  const end = Date.parse(inst.endAt);
  return end > now && end - now <= EXPIRY_WINDOW ? { at: inst.endAt, kind: 'todo' } : null;
}
/** „noch 3 Std. 20 Min.“ */
/** Kurz für schmale Karten: „3h 19m“ */
function timeLeftShort(iso) {
  const mins = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000));
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}
function timeLeft(iso) {
  const mins = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000));
  if (mins < 1) return 'gleich';
  if (mins < 60) return `noch ${mins} Min.`;
  const h = Math.floor(mins / 60), mm = mins % 60;
  return `noch ${h} Std.${mm ? ` ${mm} Min.` : ''}`;
}
/** Offene Aufgabe (sofort, ohne Termin): erledigt, wenn abgehakt bzw. alle Zuständigen geantwortet haben */
function openEndedDone(m) {
  if (m.doneBy || m.closedAt) return true;
  if (!m.needsAck) return false;
  const answered = new Set((state.responses.get(m.id) || []).map((r) => r.userId));
  const ids = m.assignees.length ? m.assignees : state.users.filter((u) => u.id !== m.authorId).map((u) => u.id);
  return ids.length > 0 && ids.every((id) => answered.has(id));
}

/** Zuordnung nach Startzeitpunkt; laufende Zeiträume/Deadlines und gepinnte Infos → „Laufend“. */
function sectionOf(m, now = new Date()) {
  const t = now.getTime();
  const today = startOfDay(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const dayAfter = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
  const weekEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 8); // nächste 7 Tage (bis einschließlich heute + 7)
  const start = Date.parse(m.eventAt || m.createdAt);
  const end = m.endAt ? Date.parse(m.endAt) : null;
  const deadline = m.deadlineAt ? Date.parse(m.deadlineAt) : null;
  const pin = prefs.pins[m.id] ? Date.parse(prefs.pins[m.id]) : null;

  if (m.closedAt) return 'vergangen';
  if (expiryOf(m, t)) return 'auslaufend';
  if (m.openEnded) return openEndedDone(m) ? 'vergangen' : 'laufend';
  if (pin && pin > t) return 'laufend';
  if (m.threatStrike && deadline && deadline <= t && isFrozen(m)) return 'laufend';   // wartet auf Abnahme
  if (start <= t && end && end > t && end >= tomorrow.getTime()) return 'laufend';   // läuft über mehrere Tage
  if (start < today.getTime() && ((end && end > t) || (deadline && deadline > t))) return 'laufend'; // seit gestern o. früher, noch aktiv
  if (start >= today.getTime() && start < tomorrow.getTime()) return 'heute';
  if (start >= tomorrow.getTime() && start < dayAfter.getTime()) return 'morgen';
  if (start >= dayAfter.getTime() && start < weekEnd.getTime()) return 'woche';
  if (start >= weekEnd.getTime()) return 'spaeter';
  return 'vergangen';
}

/* ---- Start: Filter & Sortierung (pro Gerät gemerkt) ------------------ */

const START_FILTER_KEY = 'familie.startFilter';
function startFilter() {
  const f = lsGet(START_FILTER_KEY, null) || {};
  return { hide: Array.isArray(f.hide) ? f.hide : [], sort: f.sort === 'person' ? 'person' : 'time', layout: f.layout === 'cards' ? 'cards' : 'list' };
}
/** Ansicht von Start: 'list' = Pokédex-Liste (schmal) · 'cards' = Sammelkarten (groß) */
const START_LAYOUTS = {
  list: { icon: '📋', name: 'Pokédex-Liste', sub: 'Schmal & kompakt – Zeit und Titel auf einen Blick' },
  cards: { icon: '🃏', name: 'Sammelkarten', sub: 'Große Karten mit allen Eckdaten auf einen Blick' },
};
const startLayout = () => startFilter().layout;
function setStartFilter(f) { lsSet(START_FILTER_KEY, f); }
const filterShows = (key, f = startFilter()) => !f.hide.includes(key);
/** Sichtbar, wenn mindestens eine beteiligte Person angehakt ist (Gemeinsames erscheint also bei jedem) */
const peopleVisible = (ids, f = startFilter()) => !ids.length || ids.some((id) => filterShows(id, f));

/** Für wen ist eine Aufgabe/Info? (Zuständige – ältere ohne Auswahl: alle außer dem Urheber; wartet sie auf Abnahme, auch der Urheber) */
function messagePeople(m) {
  let ids = m.assignees.length ? [...m.assignees] : state.users.filter((u) => u.id !== m.authorId).map((u) => u.id);
  if (!ids.length) ids = [m.authorId];
  if (m.threatStrike && !m.closedAt && isFrozen(m) && !ids.includes(m.authorId)) ids.push(m.authorId);
  return [...new Set(ids)];
}
const eventPeopleIds = (ev) => eventPeople(ev).map((u) => u.id);

function filterButtonHtml() {
  return `<div class="start-tools">
    <button type="button" class="filter-btn handbook-btn" id="open-handbook" aria-label="Trainer-Handbuch"><img src="img/menu/dex.png" alt="">Handbuch</button>
    <button type="button" class="filter-btn archive-btn" id="open-archive" aria-label="Archiv"><span class="pc-ico" aria-hidden="true"></span>Archiv</button>
    <button type="button" class="filter-btn" id="start-filter" aria-label="Ansicht und Filter">
      <span class="fb-ball">${ballSvg('poke', 20)}</span><span class="fb-label">Filter</span>
    </button>
  </div>`;
}

/** Filter wie das Sortier-Menü im Pokédex: ankreuzen, was auf Start erscheint */
function openStartFilter() {
  const users = [...state.users].sort((a, b) => (b.id === state.me.id) - (a.id === state.me.id));
  const rows = [
    ...users.map((u) => ({ key: u.id, icon: figureImg(u, 'head', 'sf-head') || '👤',
      label: u.id === state.me.id ? `${u.firstName} (ich)` : u.firstName, sub: u.id === state.me.id ? 'Alles, was für dich ist' : `Alles, was für ${u.firstName} ist`, c: GENDER_COLORS[u.gender] || GENDER_COLORS.both })),
  ];
  const kinds = [
    { key: 'k:task', icon: ballSvg('poke', 30), label: 'Aufgaben', sub: 'Was erledigt oder beantwortet werden muss', c: '#e3350d' },
    { key: 'k:info', icon: ballSvg('master', 30), label: 'Infos', sub: 'Zum Wissen', c: '#7a3fa0' },
    { key: 'k:event', icon: `<img class="sf-pix" src="${asset('img/menu/cal.png')}" alt="">`, label: 'Termine', sub: 'Aus dem Kalender', c: '#3b78d8' },
    { key: 'k:todo', icon: '🔔', label: 'Erinnerungen', sub: 'Aus dem Kalender – zum Abhaken', c: '#e8772e' },
    { key: 'hsv', icon: '<i class="hsv-diamond"></i>', label: 'HSV', sub: hsvEnabled() ? 'Spiele des HSV' : 'In den Einstellungen ausgeschaltet', c: '#0a3d91' },
    { key: 'hol', icon: '🎉', label: 'Feiertage', sub: 'Feiertage & besondere Tage', c: '#d98a1c' },
  ];
  const sfGroup = (key, title, summary, inner) => {
    const open = foldOpen(`sf|${key}`);
    return `<div class="sf-group${open ? ' open' : ''}"><button type="button" class="sf-group-head" data-sfold="${key}" aria-expanded="${open}"><span>${title}</span><small>${esc(summary)}</small><span class="kh-chev" aria-hidden="true">▾</span></button>${open ? `<div class="sf-group-body">${inner}</div>` : ''}</div>`;
  };
  const rowHtml = (r, f) => `<button type="button" class="sf-row${filterShows(r.key, f) ? ' on' : ''}" data-sf="${esc(r.key)}" style="--c:${r.c}" aria-pressed="${filterShows(r.key, f)}">
        <span class="sf-icon">${r.icon}</span><span class="sf-text"><b>${esc(r.label)}</b><small>${esc(r.sub)}</small></span>
        <span class="sf-check">${ballSvg('poke', 26)}</span></button>`;
  const html = () => {
    const f = startFilter();
    return `<div class="sf">
      <div class="cm-box sf-box"><p>Wie möchtest du dein DASHBOARD sehen?</p><span class="cm-arrow" aria-hidden="true">▼</span></div>
      ${sfGroup('view', 'Ansicht', `${START_LAYOUTS[f.layout].icon} ${START_LAYOUTS[f.layout].name}`, `<div class="sf-layouts">${Object.entries(START_LAYOUTS).map(([k, l]) => `<button type="button" class="sf-layout${f.layout === k ? ' on' : ''}" data-layout="${k}">
        <span class="sf-prev sf-prev-${k}" aria-hidden="true"><i></i><i></i><i></i></span>
        <b>${l.icon} ${esc(l.name)}</b><small>${esc(l.sub)}</small></button>`).join('')}</div>`)}
      ${sfGroup('who', 'Wer?', `${rows.filter((r) => filterShows(r.key, f)).length}/${rows.length}`, `<div class="sf-list">${rows.map((r) => rowHtml(r, f)).join('')}</div>
      <p class="hint sf-hint">Gemeinsames erscheint, sobald eine der beteiligten Personen angehakt ist.</p>`)}
      ${sfGroup('what', 'Was?', `${kinds.filter((r) => filterShows(r.key, f)).length}/${kinds.length}`, `<div class="sf-list sf-grid">${kinds.map((r) => rowHtml(r, f)).join('')}</div>`)}
      ${sfGroup('order', 'Reihenfolge', f.sort === 'person' ? '👥 Person' : '⚡ Dringlichkeit', `<div class="sf-sort">
        <button type="button" class="sf-opt${f.sort === 'time' ? ' on' : ''}" data-sort="time"><b>⚡ Dringlichkeit</b><small>Aufgaben: dringend zuerst · Kalender: nach Uhrzeit</small></button>
        <button type="button" class="sf-opt${f.sort === 'person' ? ' on' : ''}" data-sort="person"><b>👥 Person</b><small>Erst nach Person, darin genauso</small></button>
      </div>`)}
      <p class="hint sf-hint">„Läuft aus“ wird nie weggefiltert – da musst du handeln.</p>
      <button type="button" class="cm-cancel" data-close><span class="ds-key ds-key-a">A</span> Fertig</button>
    </div>`;
  };
  openModal(html(), {
    cls: 'create-menu sf-modal',
    onMount: (modal) => {
      typeText($('.sf-box p', modal), 'Wie möchtest du dein DASHBOARD sehen?');
      modal.addEventListener('click', (e) => {
        const f = startFilter();
        const fold = e.target.closest('[data-sfold]');
        if (fold) {
          const k = `sf|${fold.dataset.sfold}`;
          prefs.folds[k] = !foldOpen(k);
          lsSet('familie.folds', prefs.folds);
          modal.innerHTML = html();
          return;
        }
        const row = e.target.closest('[data-sf]');
        const opt = e.target.closest('[data-sort]');
        const lay = e.target.closest('[data-layout]');
        if (!row && !opt && !lay) return;
        if (lay) f.layout = lay.dataset.layout;
        if (row) {
          const k = row.dataset.sf;
          f.hide = filterShows(k, f) ? [...f.hide, k] : f.hide.filter((x) => x !== k);
          if (!users.some((u) => filterShows(u.id, f))) { toast('Mindestens eine Person muss angehakt bleiben.'); return; }
          if (!['k:task', 'k:info', 'k:event', 'k:todo'].some((x) => filterShows(x, f))) { toast('Mindestens eine Art muss angehakt bleiben.'); return; }
        }
        if (opt) f.sort = opt.dataset.sort;
        setStartFilter(f);
        modal.innerHTML = html();
        if (state.tab === 'start') render();
      });
    },
  });
}

/* ---- Infos: Popup beim Start, gelesen / ausblenden, daraus Termin oder Erinnerung ---- */

const isInfo = (m) => m.urgency === 'info';
const readOf = (m) => (state.reads ? state.reads.get(m.id) : null);
const infoHidden = (m) => Boolean(readOf(m) && readOf(m).hidden);
/** Ungelesen: von jemand anderem, noch nicht bestätigt, höchstens eine Woche alt */
const infoUnread = (m) => isInfo(m) && !m.inHandbook && state.me && m.authorId !== state.me.id && !readOf(m)
  && Date.parse(m.createdAt) > Date.now() - 7 * 86400e3 && (!m.deleteAt || Date.parse(m.deleteAt) > Date.now());

async function markInfo(m, { hidden = false } = {}) {
  const row = { message_id: m.id, user_id: state.me.id, read_at: new Date().toISOString(), hidden };
  state.reads.set(m.id, { readAt: row.read_at, hidden });
  try { must(await sb.from('message_reads').upsert(row, { onConflict: 'message_id,user_id' })); } catch (e) { toast(e.message); }
}

function canEditCard(m) {
  return Boolean(state.me && (m.inHandbook || (!isInfo(m) && m.authorId === state.me.id)));
}

function editCardButton(m) {
  return canEditCard(m) ? `<button type="button" class="btn small" data-edit-card="${esc(m.id)}">${m.inHandbook ? 'Anleitung' : 'Aufgabe'} bearbeiten</button>` : '';
}

function editCard(id) {
  const m = state.messages.find((m) => m.id === id);
  if (m && canEditCard(m)) openNewMessage(m.urgency, m.inHandbook, m);
}

function attachmentChoice(name, id, title, checked = false) {
  return `<label class="attachment-choice"><input type="checkbox" name="${name}" value="${esc(id)}"${checked ? ' checked' : ''}><span>${esc(title)}</span></label>`;
}

function infoOptionsHtml(selected = []) {
  const infos = state.messages.filter((m) => isInfo(m) && (!infoHidden(m) || selected.includes(m.id)) && (!m.deleteAt || Date.parse(m.deleteAt) > Date.now()))
    .sort((a, b) => a.title.localeCompare(b.title, 'de'));
  return [[true, 'Trainer-Handbuch'], [false, 'Infos im Verlauf']].map(([handbook, label]) => {
    const options = infos.filter((m) => m.inHandbook === handbook)
      .map((m) => attachmentChoice('linkedInfo', m.id, m.title, selected.includes(m.id))).join('');
    return options ? `<fieldset><legend>${label}</legend>${options}</fieldset>` : '';
  }).join('') || '<p class="hint">Noch keine Info-Karten vorhanden.</p>';
}

function linkedInfoHtml(id) {
  const info = state.messages.find((m) => m.id === id && isInfo(m));
  if (!info) return '';
  return `<details class="linked-info guide-entry task-attachment" data-attachment="info-${esc(id)}"><summary>${ballSvg('master', 16)}<span>${esc(info.title)}</span></summary>
    ${info.description || !info.inHandbook ? `<p>${esc(info.description || 'Keine weiteren Details.')}</p>` : ''}
    ${guidePhotosHtml(info)}${editCardButton(info)}</details>`;
}

function filterHandbook(book) {
  const query = book.querySelector('input[type=search]').value.trim().toLocaleLowerCase('de');
  const matches = new Set(state.messages.filter((m) => m.inHandbook &&
    (m.title + ' ' + m.description).toLocaleLowerCase('de').includes(query)).map((m) => m.id));
  const rows = book.querySelectorAll('.guide-row');
  rows.forEach((row) => { row.hidden = !matches.has(row.dataset.guide); });
  const empty = book.querySelector('.guide-empty');
  empty.hidden = matches.size > 0;
  empty.textContent = rows.length ? 'Keine passende Anleitung gefunden.' : 'Dein Handbuch ist noch leer.';
}

function refreshHandbook() {
  const book = document.querySelector('.handbook-modal');
  if (!book) return;
  const guides = state.messages.filter((m) => m.inHandbook).sort((a, b) => a.title.localeCompare(b.title, 'de'));
  book.querySelector('.guide-list').innerHTML = guides.map((m) => `<div class="guide-row" role="listitem" data-guide="${esc(m.id)}">
    <button type="button" class="guide-title" data-open-guide="${esc(m.id)}" aria-haspopup="dialog">
      ${ballSvg('master', 18)}<span class="mini-what">${esc(m.title)}</span>
    </button>${cardPhotosHtml('message', m)}
  </div>`).join('');
  filterHandbook(book);
}

function openHandbook() {
  openModal(`<div class="modal-head"><h2>Trainer-Handbuch</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <label class="guide-search"><span aria-hidden="true">🔍</span><input type="search" aria-label="Anleitungen durchsuchen" placeholder="Anleitungen durchsuchen"></label>
    <div class="guide-list" role="list" aria-label="Anleitungen"></div>
    <p class="hint guide-empty" hidden></p>
    <button type="button" class="btn primary" data-write-guide>＋ Anleitung schreiben</button>`, {
    cls: 'handbook-modal',
    onMount: (modal) => {
      refreshHandbook();
      modal.querySelector('input').addEventListener('input', () => filterHandbook(modal));
      modal.querySelector('[data-write-guide]').addEventListener('click', () => openNewMessage('info', true));
      modal.querySelector('.guide-list').addEventListener('click', (event) => {
        const title = event.target.closest('[data-open-guide]');
        if (title) openMessageDetail(title.dataset.openGuide);
      });
    },
  });
}

function infoMiniHtml(m) {
  const unread = infoUnread(m);
  const d = new Date(m.eventAt || m.createdAt);
  const today = startOfDay(new Date()).getTime() === startOfDay(d).getTime();
  const when = today ? formatTimeOnly(d.toISOString()) : d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
  const n = (state.comments.get(m.id) || []).length;
  return `<button type="button" class="mini-row mini-info${unread ? ' unread' : ''}" data-info="${esc(m.id)}"><span class="mini-ico">${ballSvg('master', 20)}</span><span class="mini-when">${esc(when)}</span><span class="mini-what">${esc(m.title)}</span>${n ? `<span class="mini-extra">💬${n}</span>` : ''}${unread ? '<span class="mini-new">NEU</span>' : ''}</button>`;
}

/** Info als Popup (eine oder mehrere hintereinander) */
function openInfoPopup(ids, start = 0) {
  let list = ids.filter((id) => state.messages.some((m) => m.id === id));
  if (!list.length) return;
  let idx = Math.min(start, list.length - 1);
  const html = () => {
    const m = state.messages.find((x) => x.id === list[idx]);
    if (!m) return '';
    const mine = m.authorId === state.me.id;
    const author = userById(m.authorId);
    const forWhom = m.assignees.map(userById).filter(Boolean);
    const n = (state.comments.get(m.id) || []).length;
    const timed = m.eventAt && (m.endAt || Date.parse(m.eventAt) > Date.parse(m.createdAt) + 5 * 60e3);
    const read = !infoUnread(m);
    return `<div class="info-pop">
      <div class="ip-head">
        <span class="ip-ball">${ballSvg('master', 40)}</span>
        <span class="ip-from"><b>INFO</b><small>von ${esc(mine ? 'dir' : author ? author.firstName : '?')} · ${esc(relative(m.createdAt))}</small></span>
        ${list.length > 1 ? `<span class="ip-pager">${idx + 1}/${list.length}</span>` : ''}
        <button class="icon-btn" data-close aria-label="Schließen">✕</button>
      </div>
      <h2 class="ip-title">${esc(m.title)}</h2>
      ${m.description || !m.inHandbook ? `<div class="ds-say static ip-text"><p class="ds-say-text">${esc(m.description || 'Keine weiteren Details.')}</p></div>` : ''}
      ${guidePhotosHtml(m)}
      <div class="ip-meta">
        ${timed ? `<span>🕒 ${esc(formatRange(m.eventAt, m.endAt))}</span>` : ''}
        ${forWhom.length ? `<span>👉 Für ${esc(forWhom.map((u) => (u.id === state.me.id ? 'dich' : u.firstName)).join(' & '))}</span>` : ''}
        ${n ? `<span>💬 ${n} Kommentar${n === 1 ? '' : 'e'}</span>` : ''}
      </div>
      <div class="ip-make">
        <span>Daraus machen:</span>
        <button type="button" class="btn small ip-mk-ev" data-make="event">📅 Termin</button>
        <button type="button" class="btn small ip-mk-todo" data-make="todo">🔔 Erinnerung</button>
      </div>
      <div class="ip-actions">
        ${mine ? '<button type="button" class="btn small danger" data-ip="delete">🗑️ Löschen</button>' : '<button type="button" class="btn small" data-ip="hide">🙈 Ausblenden</button>'}
        <button type="button" class="btn small" data-ip="details">📋 Details</button>
        ${read ? (list.length > 1 && idx < list.length - 1 ? '<button type="button" class="btn small primary" data-ip="next">Weiter ▶</button>' : '<button type="button" class="btn small primary" data-close>Schließen</button>')
          : `<button type="button" class="btn small primary" data-ip="read">✓ Gelesen${list.length > 1 && idx < list.length - 1 ? ' ▶' : ''}</button>`}
      </div>
    </div>`;
  };
  openModal(html(), {
    cls: 'info-modal',
    onMount: (modal, close) => {
      const advance = () => {
        list = list.filter((id) => state.messages.some((m) => m.id === id));
        if (idx < list.length - 1) { idx++; modal.innerHTML = html(); } else close();
      };
      modal.addEventListener('click', async (e) => {
        const m = state.messages.find((x) => x.id === list[idx]);
        if (!m) { close(); return; }
        const mk = e.target.closest('[data-make]');
        if (mk) {
          close();
          openEventForm({ kind: mk.dataset.make === 'todo' ? 'todo' : null, fromInfo: m });
          return;
        }
        const b = e.target.closest('[data-ip]');
        if (!b) return;
        const act = b.dataset.ip;
        if (act === 'read') { await markInfo(m); render(); advance(); }
        else if (act === 'next') advance();
        else if (act === 'details') { close(); openMessageDetail(m.id); }
        else if (act === 'hide') {
          if (!(await dsAsk('Diese Info für dich ausblenden? Für die anderen bleibt sie sichtbar.', { yes: 'Ausblenden' }))) return;
          await markInfo(m, { hidden: true });
          list.splice(idx, 1); idx--;
          render(); advance();
          toast('🙈 Ausgeblendet.');
        } else if (act === 'delete') {
          if (!(await dsAsk('Diese Info für alle löschen?', { yes: 'Löschen', danger: true }))) return;
          try {
            must(await sb.from('messages').delete().eq('id', m.id));
            list.splice(idx, 1); idx--;
            removeMessage(m.id);
            advance();
          } catch (ex) { toast(ex.message); }
        }
      });
    },
  });
}

/** Beim App-Start: ungelesene Infos nacheinander zeigen */
function showUnreadInfos() {
  const ids = state.messages.filter((m) => infoUnread(m) && !infoHidden(m))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).map((m) => m.id);
  if (!ids.length) return false;
  openInfoPopup(ids);
  return true;
}

/* ---- Start zeichnen ---------------------------------------------------- */

function eventMiniHtml(ev) {
  const todo = isTodo(ev);
  const today = startOfDay(new Date());
  const sd = evStartDay(ev), ed = evEndDay(ev);
  let when;
  if (ev.allDay) when = sameDay(sd, ed) ? (sameDay(sd, today) ? 'ganztags' : sd.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' }))
    : `bis ${ed.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })}`;
  else when = sameDay(sd, today) ? formatTimeOnly(ev.startAt) : `${sd.toLocaleDateString('de-DE', { weekday: 'short' })} ${formatTimeOnly(ev.startAt)}`;
  const icon = todo ? '<span class="mini-bell">🔔</span>' : eventHeads(ev, '');
  const inv = myInvite(ev);
  return `<button type="button" class="mini-row mini-ev${todo ? ' is-todo' : ''}" data-event-card="${esc(ev.id)}" data-occ="${esc(ev.occ || '')}" style="--c:${eventColor(ev)}"><span class="mini-ico">${icon}</span><span class="mini-when">${esc(when)}</span><span class="mini-what">${esc(ev.title)}</span>${ev.recurrence ? '<span class="mini-extra">🔁</span>' : ''}${inv && inv.status === 'accepted' ? '<span class="mini-extra">✅</span>' : ''}</button>`;
}

/* -------------------------------------------------------------------------
 * Archiv – wie die PC-Boxen aus den Spielen: pro Monat eine Box
 *  – erledigte, geschlossene und vergangene Aufgaben & Infos
 *  – vergangene Termine und Erinnerungen (letzte 12 Monate)
 *  – Antippen öffnet wie gewohnt das Popup
 * ---------------------------------------------------------------------- */

const ARCHIVE_WALLPAPERS = ['#7fb3e8', '#8ccf7e', '#f2b35b', '#d98ad6', '#7fd1c9', '#f08a8a'];

function archiveItems() {
  const now = Date.now();
  const items = [];
  for (const m of state.messages) {
    if (m.inHandbook) continue;
    if (m.deleteAt && Date.parse(m.deleteAt) <= now) continue;
    if (sectionOf(m) !== 'vergangen') continue;
    const t = Date.parse(m.closedAt || m.doneAt || m.deadlineAt || m.endAt || m.eventAt || m.createdAt);
    items.push({ kind: isInfo(m) ? 'info' : 'task', t, m, title: m.title });
  }
  const from = addDays(startOfDay(new Date()), -365).getTime();
  for (const ev of state.events) {
    for (const o of occurrenceStarts(ev, from, now)) {
      const inst = instanceOf(ev, o);
      const past = inst.allDay ? evEndDay(inst) < startOfDay(new Date()) : Date.parse(inst.endAt) < now;
      if (!past) continue;
      items.push({ kind: isTodo(ev) ? 'todo' : 'event', t: Date.parse(inst.startAt), ev: inst, title: ev.title });
    }
  }
  return items.sort((a, b) => b.t - a.t);
}

function archiveRowHtml(x) {
  const d = new Date(x.t);
  const date = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
  if (x.m) {
    const m = x.m;
    const status = m.closedAt
      ? (m.reviewStatus === 'accepted' ? '👍 abgenommen' : m.reviewStatus === 'rejected' || m.reviewStatus === 'missed' ? '😈 Strich' : '🔒 geschlossen')
      : m.doneBy ? `✓ ${esc(nameOf(m.doneBy, '?'))}` : isInfo(m) ? 'Info' : 'vorbei';
    return `<button type="button" class="arch-row u-${esc(m.urgency)}" data-arch-msg="${esc(m.id)}" data-info="${isInfo(m) ? '1' : ''}">
      <span class="arch-ico">${ballSvg(urgencyInfo(m.urgency).ball, 26)}</span>
      <span class="arch-main"><b>${esc(m.title)}</b><small>${esc(date)} · ${status}</small></span>
    </button>`;
  }
  const ev = x.ev;
  const time = ev.allDay ? 'ganztags' : formatTimeOnly(ev.startAt);
  return `<button type="button" class="arch-row ev" data-arch-ev="${esc(ev.id)}" data-occ="${esc(ev.occ || '')}" style="--c:${eventColor(ev)}">
    <span class="arch-ico">${isTodo(ev) ? '<span class="arch-bell">🔔</span>' : eventHeads(ev, 'arch-head')}</span>
    <span class="arch-main"><b>${esc(ev.title)}</b><small>${esc(date)} · ${esc(time)}${ev.location ? ` · 📍 ${esc(ev.location)}` : ''}</small></span>
  </button>`;
}

function openArchive() {
  const all = archiveItems();
  const monthKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const boxes = [...new Set(all.map((x) => monthKey(x.t)))];
  let idx = 0;
  let query = '';
  const boxName = (k) => {
    const [y, mo] = k.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  };
  const listHtml = () => {
    if (!all.length) return emptyStateHtml('Das Archiv ist noch leer. Erledigtes und Vergangenes landet automatisch hier.');
    if (query) {
      const q = query.toLowerCase();
      const hits = all.filter((x) => x.title.toLowerCase().includes(q) || (x.m && x.m.description.toLowerCase().includes(q)));
      return hits.length
        ? `<p class="hint arch-count">${hits.length} Treffer in allen Boxen</p>${hits.map(archiveRowHtml).join('')}`
        : '<p class="hint arch-count">Nichts gefunden.</p>';
    }
    const items = all.filter((x) => monthKey(x.t) === boxes[idx]);
    const tasks = items.filter((x) => x.m), cal = items.filter((x) => x.ev);
    return (cal.length ? `<div class="arch-group"><span class="arch-group-title">📅 Kalender · ${cal.length}</span>${cal.map(archiveRowHtml).join('')}</div>` : '')
      + (tasks.length ? `<div class="arch-group"><span class="arch-group-title">📋 Aufgaben &amp; Infos · ${tasks.length}</span>${tasks.map(archiveRowHtml).join('')}</div>` : '');
  };
  const headHtml = () => (boxes.length && !query ? `<div class="arch-box-head" style="--wall:${ARCHIVE_WALLPAPERS[idx % ARCHIVE_WALLPAPERS.length]}">
      <button type="button" class="arch-nav" data-arch-step="1" aria-label="Ältere Box"${idx >= boxes.length - 1 ? ' disabled' : ''}>◀</button>
      <span class="arch-box-name"><small>BOX ${boxes.length - idx}</small>${esc(boxName(boxes[idx]))}</span>
      <button type="button" class="arch-nav" data-arch-step="-1" aria-label="Neuere Box"${idx <= 0 ? ' disabled' : ''}>▶</button>
    </div>` : '');
  openModal(
    `<div class="modal-head"><h2>Archiv</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     <div class="arch">
       <div class="cm-box arch-intro"><p>Bills PC wurde hochgefahren. Hier liegt alles Erledigte und Vergangene – eine Box pro Monat.</p></div>
       <input class="arch-search" type="search" placeholder="🔍 Im Archiv suchen …" aria-label="Im Archiv suchen">
       <div id="arch-head">${headHtml()}</div>
       <div class="arch-list" id="arch-list">${listHtml()}</div>
     </div>`,
    {
      cls: 'archive-modal',
      onMount: (modal) => {
        const refresh = () => { $('#arch-head', modal).innerHTML = headHtml(); $('#arch-list', modal).innerHTML = listHtml(); };
        $('.arch-search', modal).addEventListener('input', (e) => { query = e.target.value.trim(); refresh(); });
        modal.addEventListener('click', (e) => {
          const step = e.target.closest('[data-arch-step]');
          if (step) { idx = Math.max(0, Math.min(boxes.length - 1, idx + Number(step.dataset.archStep))); refresh(); return; }
          const msg = e.target.closest('[data-arch-msg]');
          if (msg) { if (msg.dataset.info) openInfoPopup([msg.dataset.archMsg]); else openMessageDetail(msg.dataset.archMsg); return; }
          const ev = e.target.closest('[data-arch-ev]');
          if (ev) openEventDetail(ev.dataset.archEv, ev.dataset.occ || null);
        });
        // Wischen blättert durch die Boxen
        const list = $('#arch-list', modal);
        let sx = null;
        list.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
        list.addEventListener('touchend', (e) => {
          if (sx == null || query) return;
          const dx = e.changedTouches[0].clientX - sx; sx = null;
          if (Math.abs(dx) > 70) { idx = Math.max(0, Math.min(boxes.length - 1, idx + (dx < 0 ? -1 : 1))); refresh(); }
        });
      },
    }
  );
}

function renderAustausch(view) {
  if (!state.me) { view.innerHTML = ''; return; }
  const showBanner = pushSupported && state.me ? Notification.permission === 'default' : false;
  const installHint = isIos && !isStandalone
    ? `<div class="notify-banner install"><p>📲 <b>Auf dem iPhone installieren:</b> Unten in Safari auf <b>Teilen</b> <span class="share-icon" aria-hidden="true">⬆︎</span> tippen → <b>„Zum Home-Bildschirm“</b>. Danach die App über das neue Symbol öffnen – nur so funktionieren Benachrichtigungen.</p></div>`
    : '';
  const banner = installHint + (showBanner
    ? `<div class="notify-banner"><p>🔔 Benachrichtigungen aktivieren, damit du neue Nachrichten sofort mitbekommst.</p><button class="btn primary small" id="enable-push">Aktivieren</button></div>`
    : '');
  const f = startFilter();
  const now = Date.now();
  const visible = state.messages.filter((m) => !m.inHandbook && (!m.deleteAt || Date.parse(m.deleteAt) > now) && !(isInfo(m) && infoHidden(m)));

  // Alle Einträge sammeln: kind 'mini' (Balken) oder 'card'
  const entries = [];
  for (const m of visible) {
    const people = messagePeople(m);
    if (isInfo(m)) {
      const sec = infoUnread(m) ? 'heute' : sectionOf(m);
      entries.push({ sec, kind: 'mini', type: 'k:info', people, t: Date.parse(m.createdAt), html: infoMiniHtml(m), m });
    } else {
      const exp = expiryOf(m);
      entries.push({ sec: sectionOf(m), kind: 'card', type: 'k:task', people, t: Date.parse(exp ? exp.at : m.deadlineAt || m.eventAt || m.createdAt), m });
    }
  }
  for (const x of startEventItems()) {
    const mini = x.ev.allDay && !isTodo(x.ev) || (isTodo(x.ev) && !x.ev.needsDone);
    entries.push({ sec: todoExpiry(x.ev) ? 'auslaufend' : x.sec, kind: mini ? 'mini' : 'card', type: isTodo(x.ev) ? 'k:todo' : 'k:event', people: eventPeopleIds(x.ev), t: Date.parse(x.ev.startAt), ev: x.ev, overdue: x.overdue,
      html: mini ? eventMiniHtml(x.ev) : null });
  }
  for (const c of compactStartItems()) entries.push({ ...c, kind: 'mini', general: true, people: [] });

  // „Läuft aus“ betrifft immer dich selbst – wird nie weggefiltert
  // Vergangenes gehört ins Archiv, nicht aufs Dashboard
  const shown = entries.filter((x) => x.sec !== 'vergangen').filter((x) => x.sec === 'auslaufend' || (x.general ? filterShows(x.genKey, f) : peopleVisible(x.people, f) && filterShows(x.type, f)));
  const hiddenCount = entries.filter((x) => x.sec !== 'vergangen').length - shown.length;
  const cardHtml = (x) => (x.ev ? eventCardHtml(x.ev, { overdue: x.overdue }) : messageHtml(x.m));
  const byTime = (a, b) => (b.ev && b.ev.allDay ? 1 : 0) - (a.ev && a.ev.allDay ? 1 : 0) || a.t - b.t;
  // Aufgaben: dringend zuerst, dann nach Zeit · Kalender: nach Uhrzeit (ganztägig oben)
  const byUrgency = (a, b) => (URGENCY_RANK[a.m.urgency] ?? 2) - (URGENCY_RANK[b.m.urgency] ?? 2) || a.t - b.t;
  const minisHtml = (list) => (list.length ? `<div class="mini-rows">${list.map((x) => x.html).join('')}</div>` : '');
  // Auf-/zuklappbare Gruppen innerhalb eines Bereichs (pro Gerät gemerkt)
  const subHead = (key, icon, label, n, cls, open) => `<button type="button" class="kind-head ${cls}" data-fold="${esc(key)}" aria-expanded="${open}"><span class="kh-ico">${icon}</span><span>${label}</span><span class="kh-n">${n}</span><span class="kh-chev" aria-hidden="true">▾</span></button>`;
  const block = (items, key) => {
    const tasks = items.filter((x) => x.m);
    const cal = items.filter((x) => x.ev);
    const parts = [];
    // Kalender zuerst, dann Aufgaben & Infos
    if (cal.length) {
      const k = `${key}|cal`, open = foldOpen(k);
      parts.push(`<div class="kind-group${open ? '' : ' folded'}">${subHead(k, `<img src="${asset('img/menu/cal.png')}" alt="">`, 'Kalender', cal.length, 'kh-cal', open)}${open
        ? cal.filter((x) => x.kind === 'card').sort(byTime).map(cardHtml).join('') + minisHtml(cal.filter((x) => x.kind === 'mini').sort(byTime)) : ''}</div>`);
    }
    if (tasks.length) {
      const k = `${key}|task`, open = foldOpen(k);
      parts.push(`<div class="kind-group${open ? '' : ' folded'}">${subHead(k, ballSvg('poke', 18), 'Aufgaben &amp; Infos', tasks.length, 'kh-task', open)}${open
        ? tasks.filter((x) => x.kind === 'card').sort(byUrgency).map(cardHtml).join('') + minisHtml(tasks.filter((x) => x.kind === 'mini').sort(byTime)) : ''}</div>`);
    }
    return parts.join('');
  };
  const groupKey = (x) => (x.people.length > 1 ? 'both' : x.people[0] || 'both');
  const order = [state.me.id, ...state.users.filter((u) => u.id !== state.me.id).map((u) => u.id), 'both'];
  const groupHead = (k, fold, open, n) => {
    const tail = `<span class="kh-n">${n}</span><span class="kh-chev" aria-hidden="true">▾</span>`;
    if (k === 'both') return `<button type="button" class="person-head" data-fold="${esc(fold)}" aria-expanded="${open}" style="--c:${GENDER_COLORS.both}">${state.users.map((u) => figureImg(u, 'head')).join('')}<span>Gemeinsam</span>${tail}</button>`;
    const u = userById(k);
    return `<button type="button" class="person-head" data-fold="${esc(fold)}" aria-expanded="${open}" style="--c:${GENDER_COLORS[u && u.gender] || GENDER_COLORS.both}">${figureImg(u, 'head')}<span>${esc(k === state.me.id ? 'Ich' : u ? u.firstName : '?')}</span>${tail}</button>`;
  };

  let list;
  if (!shown.length) {
    list = hiddenCount
      ? emptyStateHtml(`Durch deinen Filter ist gerade alles ausgeblendet (${hiddenCount}). Tippe oben auf „Filter“, um mehr zu sehen.`)
      : emptyStateHtml('Hier ist gerade nichts los! Tippe unten rechts auf ＋ für eine Info, eine Aufgabe, einen Termin oder eine Erinnerung.');
  } else {
    if (state.highlight) { const hm = visible.find((m) => m.id === state.highlight); if (hm && !isInfo(hm)) prefs.sections[sectionOf(hm)] = true; }
    list = SECTIONS.map((sec) => {
      const items = shown.filter((x) => x.sec === sec.key);
      if (!items.length) return '';
      const open = sectionOpen(sec);
      const count = items.filter((x) => !x.general).length;
      const unread = items.reduce((n, x) => n + (x.m && x.kind === 'card' ? unreadComments(x.m) : 0), 0);
      const newInfo = items.some((x) => x.m && isInfo(x.m) && infoUnread(x.m));
      let body = '';
      if (open) {
        const general = items.filter((x) => x.general);
        const rest = items.filter((x) => !x.general);
        body = '';
        if (f.sort === 'person' && sec.key !== 'auslaufend') {
          const groups = order.map((k) => [k, rest.filter((x) => groupKey(x) === k)]).filter(([, g]) => g.length);
          body += groups.map(([k, g]) => {
            const fk = `${sec.key}|p:${k}`, po = foldOpen(fk);
            return `<div class="person-group${po ? '' : ' folded'}">${groupHead(k, fk, po, g.length)}${po ? block(g, fk) : ''}</div>`;
          }).join('');
        } else body += block(rest, sec.key);
        // Feiertage & HSV als kleine Liste unter dem Wichtigen
        if (general.length) body += `<div class="mini-rows general-rows">${general.sort(byTime).map((x) => x.html).join('')}</div>`;
      }
      const urgent = sec.key === 'auslaufend';
      return `<section class="msg-section${open ? ' open' : ''}${urgent ? ' sec-expiry' : ''}" data-section="${sec.key}">
        <button type="button" class="section-head" aria-expanded="${open}">
          ${urgent ? '<span class="sec-glass" aria-hidden="true">⌛</span>' : ''}<span class="section-title">${sec.label}</span>${sec.key === 'heute' || sec.key === 'morgen' ? `<span class="section-date">${esc(addDays(startOfDay(new Date()), sec.key === 'morgen' ? 1 : 0).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' }))}</span>` : ''}
          ${count ? `<span class="section-count">${count}</span>` : ''}${unread || newInfo ? '<span class="section-dot" title="Neues"></span>' : ''}
          <span class="section-chevron" aria-hidden="true">▾</span>
        </button>
        <div class="msg-list">${body}</div>
      </section>`;
    }).join('');
  }
  view.innerHTML = banner + bpCardHtml() + filterButtonHtml() + reunionGadgetHtml() + invitationCardsHtml() + list;
  bindReunionGadget(view);
  bindBpCard(view);
  $('#open-handbook', view).addEventListener('click', openHandbook);
  $('#open-archive', view).addEventListener('click', openArchive);
  $('#start-filter', view).addEventListener('click', openStartFilter);
  bindEventCards(view);
  view.querySelectorAll('.mini-info[data-info]').forEach((b) => b.addEventListener('click', () => openInfoPopup([b.dataset.info])));
  view.querySelectorAll('.mini-hsv[data-hsv]').forEach((b) => b.addEventListener('click', () => openHsvMatch(b.dataset.hsv)));
  view.querySelectorAll('.mini-hol[data-hol]').forEach((b) => b.addEventListener('click', () => {
    const name = b.dataset.hol;
    dsSay(HOLIDAY_INFO[name] || name, { speaker: name });
  }));
  view.querySelectorAll('[data-fold]').forEach((h) => h.addEventListener('click', () => {
    const k = h.dataset.fold;
    prefs.folds[k] = !foldOpen(k);
    lsSet('familie.folds', prefs.folds);
    render();
  }));
  view.querySelectorAll('.section-head').forEach((h) => h.addEventListener('click', () => {
    const key = h.closest('[data-section]').dataset.section;
    const sec = SECTIONS.find((x) => x.key === key);
    prefs.sections[key] = !sectionOpen(sec);
    lsSet('familie.sections', prefs.sections);
    render();
  }));

  const pushBtn = $('#enable-push', view);
  if (pushBtn) pushBtn.addEventListener('click', enablePush);

  view.querySelectorAll('.msg-slim[data-msg], .bcard[data-msg]').forEach((el) => bindMessage(el));
  refreshMessageDetail();

  if (state.highlight) {
    const id = state.highlight;
    state.highlight = null;
    const hm = state.messages.find((m) => m.id === id);
    if (hm && isInfo(hm)) { openInfoPopup([id]); return; }
    const el = document.getElementById(`msg-${id}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (hm) openMessageDetail(id);
  }
}

/** „Für wen?“-Auswahl mit Köpfen; vorausgewählt: preset (sonst man selbst) */
function assigneePickerHtml(label, preset) {
  const chosen = preset && preset.length ? preset : [state.me.id];
  const users = [...state.users].sort((a, b) => (a.id === state.me.id) - (b.id === state.me.id));
  return `<div class="field"><span>${esc(label)}</span>
    <div class="ev-invite assignee-pick">${users.map((u) => `<label class="ev-inv" style="--c:${GENDER_COLORS[u.gender] || GENDER_COLORS.both}">
      <input type="checkbox" name="assignee" value="${esc(u.id)}"${chosen.includes(u.id) ? ' checked' : ''}>
      <span>${figureImg(u, 'head')}${esc(u.id === state.me.id ? 'Ich' : u.firstName)}</span></label>`).join('')}</div>
  </div>`;
}

/** ＋ auf Start: Auswahl im Stil des Kampfmenüs – Info, Aufgabe oder Termin */
function openCreateMenu() {
  const calIcon = `<img src="${asset('img/menu/cal.png')}" alt="" class="cm-cal">`;
  const items = [
    { key: 'info', label: 'Info', sub: 'Zum Wissen – ohne Handlungsbedarf', icon: ballSvg('master', 44), cls: 'cm-info' },
    { key: 'meldung', label: 'Aufgabe', sub: 'Etwas, das passieren muss', icon: ballSvg('poke', 44), cls: 'cm-msg' },
    { key: 'termin', label: 'Termin', sub: 'Eintrag in den Kalender', icon: calIcon, cls: 'cm-event' },
    { key: 'erinnerung', label: 'Erinnerung', sub: 'Ganztägig mit Hinweis zur Wunschzeit – auch wiederkehrend', icon: '<span class="cm-bell">🔔</span>', cls: 'cm-todo' },
  ];
  openModal(
    `<div class="cm">
       <div class="cm-box"><p>Was möchtest du anlegen?</p><span class="cm-arrow" aria-hidden="true">▼</span></div>
       <div class="cm-grid">${items.map((it, i) => `<button type="button" class="cm-btn ${it.cls}" data-create="${it.key}" style="--i:${i}">
         <span class="cm-icon">${it.icon}</span>
         <span class="cm-text"><b>${it.label}</b><small>${it.sub}</small></span>
       </button>`).join('')}</div>
       <button type="button" class="cm-cancel" data-close><span class="ds-key ds-key-a">B</span> Zurück</button>
     </div>`,
    {
      cls: 'create-menu',
      onMount: (modal, close) => {
        typeText($('.cm-box p', modal), 'Was möchtest du anlegen?');
        modal.addEventListener('click', (e) => {
          const b = e.target.closest('[data-create]');
          if (!b) return;
          close();
          if (b.dataset.create === 'termin') openEventForm({ day: startOfDay(new Date()) });
          else if (b.dataset.create === 'erinnerung') openEventForm({ day: startOfDay(new Date()), kind: 'todo' });
          else openNewMessage(b.dataset.create === 'info' ? 'info' : 'normal');
        });
      },
    }
  );
}

function earliestEditedDeadline() {
  return toLocalInput(new Date(Math.ceil((Date.now() + 2 * 3600e3) / 60000) * 60000));
}

function openNewMessage(preset = 'normal', saveInHandbook = false, edit = null) {
  const now = new Date();
  // Schnellwahl für Deadline & Löschdatum: Morgen · in: +1d +1h +10min +1min · Nächste Woche
  const quickChips = (target) => `<div class="chips time-chips" data-target="${target}">
    <button type="button" class="chip" data-q="tomorrow">Morgen</button>
    <span class="mini">in:</span>
    <button type="button" class="chip" data-q="1440">+1d</button>
    <button type="button" class="chip" data-q="60">+1h</button>
    <button type="button" class="chip" data-q="10">+10min</button>
    <button type="button" class="chip" data-q="1">+1min</button>
    <button type="button" class="chip" data-q="week">Nächste Woche</button>
  </div>`;
  const quickValue = (field, q) => {
    const cur = field.value ? new Date(field.value) : null;
    if (q === 'tomorrow' || q === 'week') {
      // gleiche Uhrzeit wie bisher gewählt (sonst jetzt), morgen bzw. in 7 Tagen
      const t = cur || new Date();
      const d = new Date();
      d.setHours(t.getHours(), t.getMinutes(), 0, 0);
      d.setDate(d.getDate() + (q === 'tomorrow' ? 1 : 7));
      return toLocalInput(d);
    }
    // „in:“ zählt ab jetzt; mehrfach tippen addiert (z. B. +1d +1h)
    const base = cur && cur.getTime() >= Date.now() - 60e3 ? cur : new Date();
    return toLocalInput(new Date(base.getTime() + Number(q) * 60e3));
  };

  openModal(
    `<div class="modal-head"><h2>${preset === 'info' ? 'Neue Info' : 'Neue Aufgabe'}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     <form class="form" id="msg-form" novalidate>
       ${assigneePickerHtml('Für wen?', edit ? edit.assignees : state.users.filter((u) => u.id !== state.me.id).map((u) => u.id))}
       <fieldset class="field">
         <div class="field-head"><legend>Dringlichkeit</legend>${bellToggle('notify', true, 'Beim Absenden benachrichtigen')}${helpBtn('notify')}</div>
         <div class="segmented">
           ${URGENCIES.filter((u) => !edit || u.key !== 'info' || edit.inHandbook).map((u) => `<label class="u-${u.key}" style="--u:var(--u-${u.key})" title="${u.ballName}"><input type="radio" name="urgency" value="${u.key}"${u.key === preset ? ' checked' : ''}><span>${ballSvg(u.ball, 28)}<em>${u.label}</em></span></label>`).join('')}
         </div>
       </fieldset>
       <label class="field" id="info-destination"${preset === 'info' ? '' : ' hidden'}><span>Wo soll die Info erscheinen?</span>
         <select name="destination"><option value="feed">Im Verlauf</option><option value="handbook"${saveInHandbook ? ' selected' : ''}>Im Trainer-Handbuch</option></select>
       </label>
       <label class="field"><span>Titel</span><input name="title" required maxlength="120" placeholder="Worum geht's?"></label>
       <label class="field"><span>Beschreibung</span><textarea name="description" maxlength="4000" placeholder="Details …"></textarea></label>
       ${photoPickerHtml()}
       <label class="field"><span>Urheber</span><input value="${esc(edit ? nameOf(edit.authorId) : fullName(state.me))}" readonly></label>
       <p class="hint info-only" id="info-hint"${preset === 'info' ? '' : ' hidden'}>ℹ️ Eine Info gilt sofort – ohne Zeitpunkt, Deadline oder Rückmeldung. Sie erscheint beim Öffnen der App als Popup.</p>
       <div id="open-box"${preset === 'info' ? ' hidden' : ''}>
       <div class="toggle-row open-row"><span>⚡ Sofort &amp; offen – bis erledigt</span>${helpBtn('openEnded')}${switchToggle('openEnded')}</div>
       <p class="hint tight" id="open-hint" hidden>Ohne Termin und ohne Deadline. Bleibt unter „Fortlaufend“, bis sie erledigt ist – mit oder ohne Rückmeldung.</p>
       </div>
       <div id="timing-box"${preset === 'info' ? ' hidden' : ''}>
       <div class="field">
         <div class="field-head"><span>Zeitpunkt</span>${bellToggle('remind', true, 'Beim Beginn des Ereignisses vibrieren')}${helpBtn('remind')}</div>
         <input name="eventAt" type="datetime-local" value="${toLocalInput(now)}" aria-label="Startzeitpunkt" class="dt">
         <div class="chips time-chips">
           <button type="button" class="chip" data-time="now">Jetzt</button>
           <span class="mini">in:</span>
           <button type="button" class="chip" data-add="60">+1h</button>
           <button type="button" class="chip" data-add="10">+10min</button>
           <button type="button" class="chip" data-add="1">+1min</button>
           <button type="button" class="chip" data-time="allday">Ganzer Tag</button>
         </div>
       </div>
       <div class="toggle-row"><span>Ereignis?</span>${helpBtn('event')}${switchToggle('hasEnd')}</div>
       <label class="field" id="end-box" hidden><span>Ende des Zeitraums</span><input name="endAt" type="datetime-local" class="dt"></label>
       <div class="toggle-row"><span>Deadline?</span>${helpBtn('deadline')}${switchToggle('hasDeadline')}</div>
       <div class="field" id="deadline-box" hidden>
         <label class="field"><span>Deadline</span><input name="deadlineAt" type="datetime-local" class="dt"></label>
         ${edit ? '<small class="hint">Beim Ändern muss die Deadline noch mindestens zwei Stunden entfernt sein.</small><button type="button" class="chip" data-earliest>Früheste Deadline setzen</button>' : quickChips('deadlineAt')}
         <div class="toggle-row strike-row"><span>😈 Strich androhen?</span>${helpBtn('strike')}${switchToggle('threatStrike')}</div>
       </div>
       <div class="toggle-row"><span>Automatisch löschen?</span>${helpBtn('autoDelete')}${switchToggle('autoDelete')}</div>
       <div class="field" id="auto-delete-box" hidden>
         <input name="deleteAt" type="datetime-local" min="${toLocalInput(now)}" aria-label="Automatisch löschen am">
         <p class="hint" id="delete-follows" hidden>⏳ Gleich wie die Deadline – ändert sich mit, bis du selbst eine andere Zeit wählst.</p>
         ${quickChips('deleteAt')}
         <p class="hint">Die Nachricht verschwindet zu diesem Zeitpunkt für alle.</p>
       </div>
       </div>
       <details class="attachment-picker" id="link-info-box"${preset === 'info' ? ' hidden' : ''}>
         <summary>Info-Karten und Anleitungen verlinken <output></output></summary>${infoOptionsHtml(edit?.linkedInfoIds)}
       </details>
       <details class="attachment-picker" id="attach-note-box"${preset === 'info' ? ' hidden' : ''}>
         <summary>Notizen einbetten <output></output></summary>
         <div class="toggle-row live-toggle"><span>✏️ Zur Bearbeitung freigeben</span>${switchToggle('notesLive', Boolean(edit?.attachedNotes.some((n) => n.live)))}</div>
         <small class="hint">An: alle Beteiligten sehen immer den aktuellen Stand und können die Notiz bearbeiten (sie wird mit ihnen geteilt). Aus: die Notiz wird so eingebettet, wie sie jetzt ist – nur abhaken.${edit ? ' Gilt für neu hinzugefügte Notizen.' : ''}</small>
         ${edit ? edit.attachedNotes.map((n, i) => attachmentChoice('keepNote', i + 1, n.title || 'Ohne Überschrift', true)).join('') : ''}
         ${edit?.attachedNotes.length && state.notes.length ? '<small class="hint">Weitere Notizen hinzufügen</small>' : ''}
         ${state.notes.map((n) => attachmentChoice('attachedNote', n.id, n.title || 'Ohne Überschrift')).join('') || (edit?.attachedNotes.length ? '' : '<p class="hint">Noch keine Notizen vorhanden.</p>')}
       </details>
       <div id="task-box"${preset === 'info' ? ' hidden' : ''}>
       <div class="toggle-row"><span>Rückmeldung?</span>${helpBtn('ack')}${switchToggle('needsAck')}</div>
       <div class="field" id="ack-box" hidden>
         <div class="ack-list" id="ack-list">${ackOptionRow('Erledigt')}</div>
         <button type="button" class="btn small ack-add" id="ack-add" aria-label="Weitere Antwortmöglichkeit">＋</button>
         <div class="toggle-row" id="respond-by-row"><span>Rückmeldung bis?</span>${helpBtn('respondBy')}${switchToggle('hasRespondBy')}</div>
         <input name="respondBy" type="datetime-local" class="dt" id="respond-by-box" hidden aria-label="Rückmeldung bis">
       </div>
       <div class="toggle-row"><span>Löschen, wenn erledigt?</span>${helpBtn('doneDelete')}${switchToggle('deleteOnDone')}</div>
       </div>
       <p class="error" id="msg-error"></p>
       <div class="modal-actions">
         <button type="button" class="btn" data-close>Abbrechen</button>
         <button type="submit" class="btn primary">Senden</button>
       </div>
     </form>`,
    {
      onMount: (modal, close) => {
        const form = $('#msg-form', modal);
        let photosChanged = false;
        const photos = mountPhotoPicker(form, edit?.hasPhotos ? readCardPhotos('message', edit.id) : [], () => { photosChanged = true; });
        const fields = form.elements;
        if (edit) {
          fields.title.value = edit.title;
          fields.description.value = edit.description;
          fields.notify.checked = false;
          fields.remind.checked = edit.remindAtStart;
          fields.threatStrike.checked = edit.threatStrike;
          fields.openEnded.checked = edit.openEnded;
          fields.needsAck.checked = edit.needsAck;
          fields.deleteOnDone.checked = edit.deleteOnDone;
          fields.hasEnd.checked = Boolean(edit.endAt);
          fields.hasDeadline.checked = Boolean(edit.deadlineAt);
          fields.hasRespondBy.checked = Boolean(edit.respondBy);
          fields.autoDelete.checked = Boolean(edit.deleteAt);
          for (const key of ['eventAt', 'endAt', 'deadlineAt', 'respondBy', 'deleteAt']) {
            fields[key].value = edit[key] ? toLocalInput(new Date(edit[key])) : '';
          }
          if (!edit.assignees.length) form.querySelectorAll('[name=assignee]').forEach((i) => { i.checked = false; });
          $('#end-box', modal).hidden = !edit.endAt;
          $('#deadline-box', modal).hidden = !edit.deadlineAt;
          $('#respond-by-box', modal).hidden = !edit.respondBy;
          $('#ack-list', modal).innerHTML = (edit.ackOptions || ['Erledigt']).map(ackOptionRow).join('');
          const setMin = () => { fields.deadlineAt.min = earliestEditedDeadline(); };
          setMin();
          fields.deadlineAt.addEventListener('focus', setMin);
          form.querySelector('[data-earliest]').onclick = () => { setMin(); fields.deadlineAt.value = fields.deadlineAt.min; };
          if (edit.inHandbook) form.querySelector('.segmented').closest('fieldset').hidden = true;
        }
        form.querySelectorAll('.attachment-picker').forEach((picker) => {
          const updateCount = () => {
            const count = picker.querySelectorAll(':checked').length;
            picker.querySelector('output').value = count ? `(${count})` : '';
          };
          picker.addEventListener('change', updateCount);
          updateCount();
        });
        form.addEventListener('click', (e) => {
          const qbtn = e.target.closest('[data-q]');
          if (qbtn) {
            e.preventDefault();
            const field = form.elements[qbtn.closest('.time-chips').dataset.target];
            field.value = quickValue(field, qbtn.dataset.q);
            field.dispatchEvent(new Event('input', { bubbles: true }));
            return;
          }
          const tbtn = e.target.closest('[data-time], [data-add]');
          if (tbtn) {
            e.preventDefault();
            const field = form.elements.eventAt;
            const cur = field.value ? new Date(field.value) : new Date();
            if (tbtn.dataset.time === 'now') field.value = toLocalInput(new Date());
            else if (tbtn.dataset.add) {
              // „in:“ zählt ab jetzt; mehrfach tippen addiert (z. B. +1h +10min)
              const base = cur.getTime() < Date.now() - 60e3 ? new Date() : cur;
              field.value = toLocalInput(new Date(base.getTime() + Number(tbtn.dataset.add) * 60e3));
            } else if (tbtn.dataset.time === 'allday') {
              const d = startOfDay(cur);
              field.value = toLocalInput(d);
              form.elements.hasEnd.checked = true;
              $('#end-box', modal).hidden = false;
              form.elements.endAt.value = toLocalInput(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59));
              form.elements.remind.checked = false;
            }
            return;
          }
        });
        // Nur einer der drei Regler darf an sein
        // Zeilen klappen erst auf, wenn ihr Regler an ist
        [['hasEnd', '#end-box', 'endAt'], ['hasDeadline', '#deadline-box', 'deadlineAt'], ['hasRespondBy', '#respond-by-box', 'respondBy']]
          .forEach(([name, box, field]) => form.elements[name].addEventListener('change', () => {
            const on = form.elements[name].checked;
            $(box, modal).hidden = !on;
            if (on && !form.elements[field].value) {
              const base = form.elements.eventAt.value ? new Date(form.elements.eventAt.value) : new Date();
              form.elements[field].value = edit && name === 'hasDeadline' ? earliestEditedDeadline() : toLocalInput(new Date(base.getTime() + 3600e3));
            }
          }));
        // Strich androhen macht die Aufgabe automatisch dringend
        const forceUrgent = () => {
          if (form.elements.hasDeadline.checked && form.elements.threatStrike.checked) {
            const r = form.querySelector('input[name=urgency][value=dringend]');
            if (!r.checked) { r.checked = true; toast('😈 Mit Strich-Androhung ist die Aufgabe automatisch dringend.'); }
          }
        };
        form.elements.threatStrike.addEventListener('change', forceUrgent);
        form.elements.hasDeadline.addEventListener('change', forceUrgent);
        form.querySelectorAll('input[name=urgency]').forEach((r) => r.addEventListener('change', () => setTimeout(forceUrgent, 0)));
        const exclusive = ['autoDelete', 'needsAck', 'deleteOnDone'];
        const syncBoxes = () => {
          $('#auto-delete-box', modal).hidden = !form.elements.autoDelete.checked;
          $('#ack-box', modal).hidden = !form.elements.needsAck.checked;
        };
        exclusive.forEach((name) => form.elements[name].addEventListener('change', () => {
          if (form.elements[name].checked) exclusive.filter((n) => n !== name).forEach((n) => { form.elements[n].checked = false; });
          if (name === 'autoDelete' && form.elements.autoDelete.checked) {
            // Mit Deadline: standardmäßig zur Deadline löschen – ohne Deadline wie bisher morgen
            if (form.elements.hasDeadline.checked && form.elements.deadlineAt.value) { form.elements.deleteAt.value = form.elements.deadlineAt.value; deleteFollows = true; }
            else if (!form.elements.deleteAt.value) form.elements.deleteAt.value = quickValue(form.elements.deleteAt, 'tomorrow');
          }
          syncBoxes();
          syncDeleteHint();
        }));
        // Löschzeitpunkt folgt der Deadline, bis man ihn selbst ändert
        let deleteFollows = Boolean(edit && edit.deleteAt && edit.deadlineAt && edit.deleteAt === edit.deadlineAt);
        const syncDeleteHint = () => {
          const hint = $('#delete-follows', modal);
          if (hint) hint.hidden = !(deleteFollows && form.elements.autoDelete.checked && form.elements.hasDeadline.checked);
        };
        const followDeadline = () => {
          if (!form.elements.autoDelete.checked || !form.elements.hasDeadline.checked || !form.elements.deadlineAt.value) return;
          if (deleteFollows || !form.elements.deleteAt.value) { form.elements.deleteAt.value = form.elements.deadlineAt.value; deleteFollows = true; }
          syncDeleteHint();
        };
        form.elements.deadlineAt.addEventListener('input', followDeadline);
        form.elements.deadlineAt.addEventListener('change', followDeadline);
        form.elements.hasDeadline.addEventListener('change', () => setTimeout(followDeadline, 0));
        form.elements.deleteAt.addEventListener('input', () => { deleteFollows = form.elements.deleteAt.value === form.elements.deadlineAt.value; syncDeleteHint(); });
        // ⚡ Sofort & offen: keine Zeiten, keine Fristen
        const syncOpen = () => {
          const on = Boolean(form.elements.openEnded && form.elements.openEnded.checked);
          $('#timing-box', modal).hidden = on;
          $('#respond-by-row', modal).hidden = on;
          if ($('#open-hint', modal)) $('#open-hint', modal).hidden = !on;
          if (on) {
            ['hasEnd', 'hasDeadline', 'autoDelete', 'hasRespondBy', 'threatStrike'].forEach((n) => { form.elements[n].checked = false; });
            ['#end-box', '#deadline-box', '#auto-delete-box', '#respond-by-box'].forEach((b) => { $(b, modal).hidden = true; });
          }
        };
        if (form.elements.openEnded) form.elements.openEnded.addEventListener('change', syncOpen);
        // Info: sofort – keine Zeiten, Fristen oder Rückmeldungen
        const isInfoSel = () => (form.querySelector('input[name=urgency]:checked') || {}).value === 'info';
        const syncDestination = () => {
          const guide = isInfoSel() && form.elements.destination.value === 'handbook';
          form.querySelector('.assignee-pick').closest('.field').hidden = guide;
          form.elements.notify.closest('.bell-toggle').hidden = Boolean(edit || guide);
          form.querySelector('[data-help="notify"]').hidden = Boolean(edit || guide);
          modal.querySelector('.modal-head h2').textContent = edit ? (guide ? 'Anleitung bearbeiten' : 'Aufgabe bearbeiten') : guide ? 'Neue Anleitung' : isInfoSel() ? 'Neue Info' : 'Neue Aufgabe';
          form.elements.title.placeholder = guide ? 'z. B. Waschmaschine starten' : "Worum geht's?";
          form.elements.description.placeholder = guide ? 'Optional bei einer Anleitung mit Bildern' : 'Details …';
          form.querySelector('[type=submit]').textContent = edit ? 'Änderungen speichern' : guide ? 'Anleitung speichern' : 'Senden';
          $('#info-hint', modal).textContent = guide
            ? 'Diese Anleitung bleibt für die Familie im Handbuch. Ihr könnt sie in Aufgaben verlinken.'
            : 'ℹ️ Eine Info gilt sofort und erscheint beim Öffnen der App als Popup.';
        };
        form.elements.destination.addEventListener('change', syncDestination);
        syncDestination();
        const syncInfo = () => {
          syncDestination();
          $('#info-destination', modal).hidden = Boolean(edit) || !isInfoSel();
          $('#link-info-box', modal).hidden = isInfoSel();
          $('#attach-note-box', modal).hidden = form.elements.urgency.value === 'info';
          const info = isInfoSel();
          $('#info-hint', modal).hidden = !info;
          $('#open-box', modal).hidden = info;
          $('#task-box', modal).hidden = info;
          if (info) {
            $('#timing-box', modal).hidden = true;
            ['openEnded', 'hasEnd', 'hasDeadline', 'autoDelete', 'hasRespondBy', 'threatStrike', 'needsAck', 'deleteOnDone'].forEach((n) => { if (form.elements[n]) form.elements[n].checked = false; });
            ['#end-box', '#deadline-box', '#auto-delete-box', '#respond-by-box', '#ack-box', '#open-hint'].forEach((b) => { if ($(b, modal)) $(b, modal).hidden = true; });
          } else syncOpen();
        };
        form.querySelectorAll('input[name=urgency]').forEach((r) => r.addEventListener('change', syncInfo));
        const ackList = $('#ack-list', modal);
        const syncAck = () => {
          const rows = ackList.querySelectorAll('.ack-opt');
          rows.forEach((r) => { r.querySelector('.ack-del').hidden = rows.length <= 1; });
          $('#ack-add', modal).hidden = rows.length >= 6;
        };
        $('#ack-add', modal).addEventListener('click', () => {
          ackList.insertAdjacentHTML('beforeend', ackOptionRow(''));
          ackList.lastElementChild.querySelector('input').focus();
          syncAck();
        });
        ackList.addEventListener('click', (e) => {
          const del = e.target.closest('.ack-del');
          if (!del) return;
          del.closest('.ack-opt').remove();
          syncAck();
        });
        syncAck();
        if (edit) { syncInfo(); syncBoxes(); }
        if (!isIos) form.elements.title.focus();
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const f = new FormData(form);
          const err = $('#msg-error', modal);
          // datetime-local zeigt Minuten an. Beim Speichern unveränderter Felder die ursprünglichen Sekunden behalten.
          const toIso = (name) => {
            const value = f.get(name);
            if (edit?.[name] && value === toLocalInput(new Date(edit[name]))) return edit[name];
            return value ? new Date(value).toISOString() : null;
          };
          const title = f.get('title').trim();
          const isInfoMsg = f.get('urgency') === 'info';
          const guide = isInfoMsg && f.get('destination') === 'handbook';
          const openEnded = !isInfoMsg && Boolean(form.elements.openEnded && form.elements.openEnded.checked);
          const eventAt = openEnded || isInfoMsg ? null : toIso('eventAt');
          const endAt = form.elements.hasEnd.checked ? toIso('endAt') : null;
          const deadlineAt = form.elements.hasDeadline.checked ? toIso('deadlineAt') : null;
          const respondBy = form.elements.needsAck.checked && form.elements.hasRespondBy.checked ? toIso('respondBy') : null;
          const deleteAt = form.elements.autoDelete.checked ? toIso('deleteAt') : null;
          // Erinnerung nur, wenn der Start noch mindestens 2 Minuten entfernt ist (sonst käme sie sofort)
          const keepReminder = edit?.remindAtStart && eventAt === edit.eventAt;
          const remind = Boolean(!openEnded && form.elements.remind.checked && eventAt && (keepReminder || Date.parse(eventAt) > Date.now() + 2 * 60e3));
          err.textContent = '';
          if (!title) { err.textContent = 'Bitte einen Titel angeben.'; return; }
          if (!eventAt && !openEnded && !isInfoMsg && !(edit && !edit.openEnded && !edit.eventAt)) { err.textContent = 'Bitte einen Startzeitpunkt angeben.'; return; }
          if (form.elements.hasEnd.checked && !endAt) { err.textContent = 'Bitte das Ende des Zeitraums angeben.'; return; }
          if (form.elements.hasDeadline.checked && !deadlineAt) { err.textContent = 'Bitte eine Deadline angeben.'; return; }
          if (edit && deadlineAt && deadlineAt !== edit.deadlineAt && Date.parse(deadlineAt) < Date.now() + 2 * 3600e3) {
            err.textContent = 'Eine geänderte Deadline muss mindestens zwei Stunden in der Zukunft liegen.';
            fields.deadlineAt.min = earliestEditedDeadline();
            return;
          }
          if (form.elements.needsAck.checked && form.elements.hasRespondBy.checked && !respondBy) { err.textContent = 'Bitte angeben, bis wann geantwortet werden soll.'; return; }
          if (endAt && eventAt && Date.parse(endAt) < Date.parse(eventAt)) { err.textContent = 'Das Ende liegt vor dem Beginn.'; return; }
          if (form.elements.autoDelete.checked && !deleteAt) { err.textContent = 'Bitte ein Löschdatum wählen.'; return; }
          const ackOptions = form.elements.needsAck.checked
            ? [...new Set([...modal.querySelectorAll('#ack-list input')].map((i) => i.value.trim()).filter(Boolean))]
            : null;
          if (ackOptions && !ackOptions.length) { err.textContent = 'Bitte mindestens eine Antwortmöglichkeit angeben.'; return; }
          if (deleteAt && Date.parse(deleteAt) <= Date.now()) { err.textContent = 'Das Löschdatum muss in der Zukunft liegen.'; return; }
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            const assignees = guide ? [] : [...form.querySelectorAll('[name=assignee]:checked')].map((i) => i.value);
            if (!guide && !assignees.length && !(edit && !edit.assignees.length)) { err.textContent = 'Bitte auswählen, für wen die Aufgabe ist.'; btn.disabled = false; return; }
            const infos = isInfoMsg ? [] : f.getAll('linkedInfo');
            const notes = isInfoMsg ? [] : f.getAll('attachedNote').map((id) => {
              const note = state.notes.find((n) => n.id === id);
              if (!note) throw Error('Eine gewählte Notiz ist nicht mehr verfügbar.');
              const snap = snapshotNote(note);
              return form.elements.notesLive?.checked ? { ...snap, attached_note: { ...snap.attached_note, live: true } } : snap;
            });
            const selectedPhotos = await photos.read();
            if (guide && !f.get('description').trim() && !selectedPhotos.length) {
              throw new Error('Füge mindestens ein Bild oder eine Beschreibung hinzu.');
            }
            const card = {
              ...(guide ? { in_handbook: true } : {}),
              linked_info_id: infos[0] || null,
              additional_info_ids: infos.slice(1),
              photos_input: !edit || photosChanged ? selectedPhotos : null,
              assignees,
              urgency: form.elements.hasDeadline.checked && form.elements.threatStrike.checked ? 'dringend' : f.get('urgency'),
              title,
              description: f.get('description').trim(),
              event_at: eventAt,
              end_at: endAt,
              deadline_at: deadlineAt,
              respond_by: respondBy,
              delete_at: deleteAt,
              remind_at_start: remind,
              needs_ack: form.elements.needsAck.checked,
              ack_options: ackOptions,
              delete_on_done: form.elements.deleteOnDone.checked,
              threat_strike: form.elements.hasDeadline.checked && form.elements.threatStrike.checked,
              open_ended: openEnded,
            };
            const row = must(edit ? await sb.rpc('edit_message_card', {
              p_id: edit.id, p_revision: edit.editRevision, p_card: card,
              p_keep_slots: f.getAll('keepNote').map(Number),
              p_check_counts: edit.attachedNotes.map((n) => snapshotNote(n).note_checks.length),
              p_add_notes: notes,
            }) : await sb.from('messages').insert({
              ...card,
              attached_note: notes[0]?.attached_note || null,
              additional_notes: notes.slice(1).map((n) => n.attached_note),
              note_checks: notes.flatMap((n) => n.note_checks),
            }).select().single());
            upsertMessage(mapMessage(row));
            if (form.elements.notesLive?.checked && f.getAll('attachedNote').length) await shareLiveNotes(f.getAll('attachedNote'), [row.author_id, ...(row.assignees || [])]);
            close();
            if (edit) { toast(guide ? 'Anleitung gespeichert.' : 'Aufgabe gespeichert.'); return; }
            catchAnimation(guide ? 'Im Trainer-Handbuch gespeichert!' : isInfoMsg ? 'Info verschickt!' : 'Aufgabe verteilt!');
            if (!guide && form.elements.notify.checked) {
              sb.functions.invoke('push', { body: { action: 'notify', messageId: row.id } })
                .then((r) => r.error && console.warn('Benachrichtigung fehlgeschlagen', r.error));
            }
            if (!guide && pushSupported && Notification.permission === 'default') enablePush();
          } catch (ex) {
            err.textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

function upsertMessage(m) {
  const i = state.messages.findIndex((x) => x.id === m.id);
  if (i >= 0) state.messages[i] = m;
  else state.messages.unshift(m);
  state.messages.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  if (m.inHandbook) {
    refreshHandbook();
    const task = state.msgDetail && state.messages.find((item) => item.id === state.msgDetail.id);
    if (task?.linkedInfoIds.includes(m.id)) refreshMessageDetail(task.id);
  }
  if (state.tab !== 'start') { refreshMessageDetail(m.id); return; }
  if (i >= 0 && document.getElementById(`msg-${m.id}`)) rerenderMessage(m.id);
  else render();
}

function removeMessage(id) {
  state.messages = state.messages.filter((m) => m.id !== id);
  refreshHandbook();
  if (state.msgDetail && state.msgDetail.id === id) state.msgDetail.close();
  if (state.tab === 'start') render();
}

/* -------------------------------------------------------------------------
 * Team
 * ---------------------------------------------------------------------- */

function inviteLink() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('code', state.familyCode || '');
  return url.toString();
}

function removePetBackground(ctx, x, y) {
  const { width, height } = ctx.canvas;
  const frame = ctx.getImageData(0, 0, width, height);
  const pixels = frame.data;
  const seed = (y * width + x) * 4;
  const color = pixels.slice(seed, seed + 3);
  const queue = new Int32Array(width * height);
  let read = 0, write = 0;
  function visit(index) {
    const offset = index * 4;
    if (!pixels[offset + 3]) return;
    if (color.some((v, i) => Math.abs(v - pixels[offset + i]) > 44)) return;
    pixels[offset + 3] = 0;
    queue[write++] = index;
  }
  visit(y * width + x);
  while (read < write) {
    const i = queue[read++];
    if (i % width) visit(i - 1);
    if (i % width < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i < width * (height - 1)) visit(i + width);
  }
  ctx.putImageData(frame, 0, 0);
}

function openPetForm(pet = null) {
  openModal(`<div class="modal-head"><h2>${pet ? 'Haustier bearbeiten' : 'Haustier ins Team holen'}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <form class="form"><label class="field"><span>Name</span><input name="petName" value="${esc(pet?.firstName || '')}" required maxlength="40"></label>
    <label class="field"><span>Geburtstag (optional)</span><input name="birthday" type="date" value="${esc(pet?.birthday || '')}" max="${new Date().toLocaleDateString('sv-SE')}"></label>
    ${pet ? `<img class="pet-edit-preview" src="${esc(pet.sprite)}" alt="Aktuelles Tierbild" width="80">` : ''}
    <label class="field"><span>Tierfoto (optional)</span><input name="photo" type="file" accept="image/*"></label>
    <div data-photo-tools hidden><canvas aria-label="Foto-Vorschau"></canvas>
    <p class="hint">Bei einfarbigem Hintergrund genügt oft der Knopf. Tippe für weitere Flächen direkt auf den Hintergrund. Bereits transparente Bilder kannst du sofort speichern.</p>
    <button type="button" class="btn small" data-cut>Hintergrund entfernen</button>
    <button type="button" class="btn small" data-restore>Original wiederherstellen</button></div>
    ${memoFieldsHtml(pet || { kind: 'pokemon' })}
    <p role="status" class="error"></p><button class="btn primary" type="submit">Haustier speichern</button></form>`, {
    onMount(modal, close) {
      const form = modal.querySelector('form');
      const canvas = form.querySelector('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const tools = form.querySelector('[data-photo-tools]');
      const save = form.querySelector('[type=submit]');
      const status = form.querySelector('[role=status]');
      let original = null;
      form.elements.photo.onchange = async () => {
        const file = form.elements.photo.files[0];
        original = null;
        tools.hidden = true;
        status.textContent = '';
        save.disabled = !!file;
        if (!file) return;
        const url = URL.createObjectURL(file);
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          if (file !== form.elements.photo.files[0]) return;
          const scale = Math.min(1, 384 / Math.max(img.width, img.height));
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          original = ctx.getImageData(0, 0, canvas.width, canvas.height);
          tools.hidden = false;
        } catch {
          if (file === form.elements.photo.files[0]) {
            form.elements.photo.value = '';
            status.textContent = 'Dieses Foto lässt sich nicht öffnen. Bitte wähle ein PNG-, JPEG- oder WebP-Bild.';
          }
        } finally {
          URL.revokeObjectURL(url);
          if (!form.elements.photo.files[0] || file === form.elements.photo.files[0]) save.disabled = false;
        }
      };
      form.querySelector('[data-cut]').onclick = () => {
        for (const x of [0, canvas.width - 1]) for (const y of [0, canvas.height - 1]) removePetBackground(ctx, x, y);
      };
      canvas.onclick = (e) => {
        const r = canvas.getBoundingClientRect();
        removePetBackground(ctx, Math.min(canvas.width - 1, Math.floor((e.clientX-r.left)*canvas.width/r.width)),
          Math.min(canvas.height - 1, Math.floor((e.clientY-r.top)*canvas.height/r.height)));
      };
      form.querySelector('[data-restore]').onclick = () => ctx.putImageData(original, 0, 0);
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        try {
          const fields = form.elements;
          const values = { name: fields.petName.value.trim(), birthday: fields.birthday.value || null,
            nature: fields.nature.value, region: fields.region.value.trim(), loves: fields.loves.value.trim(),
            flavor: fields.flavor.value, status_text: fields.statusText.value.trim() };
          if (original) values.photo = canvas.toDataURL('image/webp', .86);
          const query = pet ? sb.from('pets').update(values).eq('id', pet.id) : sb.from('pets').insert(values);
          const updated = mapPet(must(await query.select().single()));
          state.teamPokemon = [...state.teamPokemon.filter((p) => p.id !== updated.id), updated];
          close(); render();
        } catch (err) { status.textContent = err.message; save.disabled = false; }
      };
    },
  });
}

function mapPet(row) {
  const legacy = row.legacy_profile || {};
  return { ...legacy, id: row.id, trainerId: legacy.trainerId || row.id.slice(0, 5).toUpperCase(), kind: 'pokemon',
    nature: row.nature ?? legacy.nature, region: row.region ?? legacy.region, loves: row.loves ?? legacy.loves,
    flavor: row.flavor ?? legacy.flavor, statusText: row.status_text ?? legacy.statusText,
    firstName: row.name, lastName: '', birthday: row.birthday, color: legacy.color || '#598050',
    sprite: row.photo || asset(legacy.sprite || 'img/pokeball.png') };
}

function pokemonTileHtml(p) {
  const age = p.birthday ? ageParts(parseBirthday(p.birthday)) : null;
  return `<button class="team-tile pokemon-tile" data-pokemon="${esc(p.id)}" style="${colorVars(p.color)}">
    <span class="avatar"><img class="sprite" src="${esc(p.sprite)}" alt=""></span>
    <span class="name">${esc(p.firstName)} ${genderSvg(p.gender)}</span>
    <span class="meta">${age ? 'Pokémon · Lv. ' + age.years : 'Pokémon'}</span>
  </button>`;
}

/* ---- Team-Ansichten: „Übersicht“ (Kacheln) und „Party“ (wie der Pokémon-Bildschirm im Spiel) ---- */
function getTeamView() {
  try { return localStorage.getItem('familie.teamView') === 'party' ? 'party' : 'uebersicht'; } catch { return 'uebersicht'; }
}

function partySlotHtml(entry, i) {
  const { kind, id, name, gender, sprite, birthday, selected } = entry;
  const xp = birthday ? xpInfo(parseBirthday(birthday)) : null;
  const pct = xp ? Math.min(100, (xp.xp / xp.total) * 100) : 0;
  return `<button type="button" class="party-slot${selected ? ' selected' : ''}${i % 2 ? ' right' : ''}" data-party-kind="${kind}" data-party-id="${esc(id)}">
    <span class="party-ball" aria-hidden="true"></span>
    <span class="party-icon">${sprite ? `<img class="sprite" src="${esc(sprite)}" alt="">` : ''}</span>
    <span class="party-name">${esc(name)}</span>
    ${gender ? `<span class="party-gender">${genderSvg(gender)}</span>` : ''}
    ${xp ? `<span class="party-bar"><span class="party-bar-tag">XP</span><span class="party-bar-track"><span class="party-bar-fill" style="width:${pct.toFixed(1)}%"></span></span></span>
    <span class="party-lv">Lv.${xp.level}</span>
    <span class="party-xp">${xp.xp} /${xp.total}</span>` : kind !== 'egg' ? '' : `<span class="party-egg-hint">SSW ${esc(eggInfo().ssw)} · ${eggInfo().remaining > 0 ? `${eggInfo().remaining} T` : 'bald!'}</span>`}
  </button>`;
}

function renderParty() {
  const users = state.users.slice().sort((a, b) => fullName(a).localeCompare(fullName(b), 'de'));
  const entries = [
    ...users.map((u) => ({ kind: 'user', id: u.id, name: u.firstName.toUpperCase(), gender: u.gender, sprite: figureSrc(u), birthday: u.birthday, selected: state.me && u.id === state.me.id })),
    ...state.teamPokemon.map((p) => ({ kind: 'pokemon', id: p.id, name: p.firstName.toUpperCase(), gender: p.gender, sprite: p.sprite, birthday: p.birthday })),
    ...(state.teamEgg ? [{ kind: 'egg', id: 'egg', name: 'EI', gender: 'w', sprite: asset('img/egg.png') }] : []),
  ];
  return `<div class="party">
    <div class="party-grid">${entries.map(partySlotHtml).join('')}</div>
    <div class="party-foot">
      <button type="button" class="party-menu-btn" id="party-menu">MENÜ</button>
    </div>
  </div>`;
}

function renderTeam(view) {
  const users = state.users.slice().sort((a, b) => fullName(a).localeCompare(fullName(b), 'de'));
  const mode = getTeamView();
  const switcher = `<div class="card-tabs team-switch" role="tablist" aria-label="Team-Ansicht">
    <button type="button" role="tab" data-team-view="uebersicht" class="${mode === 'uebersicht' ? 'active' : ''}" aria-selected="${mode === 'uebersicht'}">Übersicht</button>
    <button type="button" role="tab" data-team-view="party" class="${mode === 'party' ? 'active' : ''}" aria-selected="${mode === 'party'}">Party</button>
  </div>`;
  const grid = mode === 'party' ? renderParty() : `<div class="team-grid">${users
    .map((u) => {
      const age = ageParts(parseBirthday(u.birthday));
      return `<button class="team-tile" data-user="${esc(u.id)}" style="${colorVars(u.color)}">
        <span class="avatar">${figureImg(u, 'profile', 'sprite') || esc(initials(u))}</span>
        <span class="name">${esc(fullName(u))}${state.me && u.id === state.me.id ? '<span class="me-badge">Du</span>' : ''}</span>
        <span class="meta">ID ${esc(u.trainerId)} · Lv. ${age.years}</span>
      </button>`;
    })
    .join('')}${state.teamPokemon.map(pokemonTileHtml).join('')}${state.teamEgg ? eggTileHtml() : ''}</div>`;
  const invite = state.familyCode
    ? `<div class="invite">
        <div><span class="hint">Familien-Code zum Einladen</span><div class="code">${esc(state.familyCode)}</div></div>
        <button class="btn small" id="share-invite">Einladen</button>
      </div>`
    : '';
  const version = `<p class="app-version">App-Version: ${esc(CFG.version || 'dev')}</p>`;
  view.innerHTML = switcher + grid + '<button class="btn" id="add-pet">＋ Haustier hinzufügen</button>' + invite + version;
  $('#add-pet', view).onclick = () => openPetForm();
  view.querySelectorAll('[data-team-view]').forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem('familie.teamView', b.dataset.teamView); } catch { /* privat */ }
    render();
  }));
  view.querySelectorAll('[data-party-kind]').forEach((b) => b.addEventListener('click', () => {
    const { partyKind: kind, partyId: id } = b.dataset;
    if (kind === 'user') openTrainerCard(userById(id));
    else if (kind === 'pokemon') openTrainerCard(pokemonById(id));
    else openEggMemo();
  }));
  const pm = $('#party-menu', view);
  if (pm) pm.addEventListener('click', openMenu);
  view.querySelectorAll('[data-user]').forEach((b) =>
    b.addEventListener('click', () => openTrainerCard(userById(b.dataset.user)))
  );
  view.querySelectorAll('[data-pokemon]').forEach((b) =>
    b.addEventListener('click', () => openTrainerCard(pokemonById(b.dataset.pokemon)))
  );
  const egg = view.querySelector('[data-egg]');
  if (egg) egg.addEventListener('click', openEggMemo);
  const share = $('#share-invite', view);
  if (share) share.addEventListener('click', async () => {
    const text = `Komm in unsere Familien-App! Familien-Code: ${state.familyCode}`;
    const url = inviteLink();
    try {
      if (navigator.share) await navigator.share({ title: 'Familie', text, url });
      else { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Einladung kopiert 📋'); }
    } catch { /* abgebrochen */ }
  });
}

/* -------------------------------------------------------------------------
 * Das Ei im Familien-Team
 * ---------------------------------------------------------------------- */

// Die vier Stufen der „Ei-Uhr“ aus dem Spiel (Gen. III/IV), auf die Schwangerschaft gelegt.
// Bewusst früh angesetzt, weil Kinder auch vor dem ET kommen können – die letzte Stufe
// soll schon stehen, bevor es ernst wird:
//  bis 23+6 SSW  → „wird noch lange dauern“
//  ab 24+0 SSW   → „scheint noch nicht so weit“      (ab Lebensfähigkeit)
//  ab 32+0 SSW   → „bewegt sich ab und zu“           (ab „spätem Frühchen“)
//  ab 36+0 SSW   → „Geräusche … schlüpft bald!“      (kurz vor termingerecht)
const EGG_STAGES = [
  { week: 0, text: 'Es sieht so aus, als würde es noch sehr lange dauern, bis dieses Ei schlüpft.' },
  { week: 24, text: 'Was wohl daraus schlüpfen wird? Es scheint noch nicht kurz vorm Schlüpfen zu sein.' },
  { week: 32, text: 'Es bewegt sich ab und zu. Vielleicht schlüpft es bald.' },
  { week: 36, text: 'Aus dem Inneren sind Geräusche zu hören! Es schlüpft bald!' },
];

function eggInfo(now = new Date()) {
  const due = parseBirthday(state.teamEgg.due);
  const start = new Date(due.getFullYear(), due.getMonth(), due.getDate() - 280); // 40 Wochen vor ET
  const days = Math.max(0, daysBetween(start, now));
  const week = Math.floor(days / 7);
  const stage = EGG_STAGES.filter((s) => week >= s.week).pop();
  return {
    due,
    days,
    ssw: `${week}+${days % 7}`,
    remaining: daysBetween(now, due),
    pct: Math.min(100, (days / 280) * 100),
    text: stage.text,
  };
}

function eggTileHtml() {
  const e = eggInfo();
  return `<button class="team-tile egg-tile" data-egg>
    <span class="avatar"><img class="sprite" src="${asset('img/egg.png')}" alt=""></span>
    <span class="name">${esc(state.teamEgg.name)} ${genderSvg('w')}</span>
    <span class="meta">SSW ${esc(e.ssw)} · ${e.remaining > 0 ? `${e.remaining} T` : 'bald!'}</span>
  </button>`;
}

function openEggMemo() {
  const e = eggInfo();
  openModal(
    `<div class="modal-head"><h2>Trainer-Memo</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     <article class="memo" aria-label="Trainer-Memo des Eies">
       <div class="memo-head">TRAINER-MEMO</div>
       <div class="memo-body">
         <div class="memo-left">
           <div class="memo-name"><span class="ball"></span>Ei ${genderSvg('w')}</div>
           <div class="memo-egg"><img class="sprite" src="${asset('img/egg.png')}" alt="Ei"></div>
           <div class="memo-item"><span>Name</span><b>${esc(state.teamEgg.name)}</b></div>
         </div>
         <div class="memo-right">
           <p>ET ${esc(formatDate(e.due))}</p>
           <p>Ein geheimnisvolles Ei, erhalten von <span class="memo-red">${esc(state.teamEgg.from)}</span>.</p>
           <p>&nbsp;</p>
           <p>„Die Ei-Uhr“</p>
           <p class="memo-watch">${esc(e.text)}</p>
         </div>
       </div>
       <div class="xp memo-xp">
         <div class="xp-line"><span>SSW ${esc(e.ssw)}</span><span>${Math.min(e.days, 280)} / 280 Tage</span></div>
         <div class="xp-bar"><div class="xp-fill egg-fill" style="width:${e.pct.toFixed(1)}%"></div></div>
         <div class="xp-sub">${e.remaining > 0 ? `Noch ${e.remaining} Tage bis zum Schlupftermin` : 'Der Schlupftermin ist erreicht! 🐣'}</div>
       </div>
     </article>`
  );
}

/* -------------------------------------------------------------------------
 * Hell / Dunkel
 * ---------------------------------------------------------------------- */

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function isDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : darkQuery.matches;
}

function syncThemeToggle() {
  const dark = isDark();
  const btn = $('#theme-toggle');
  if (btn) {
    btn.setAttribute('aria-checked', String(dark));
    btn.title = dark ? 'Dunkel – tippen für hell' : 'Hell – tippen für dunkel';
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#212128' : '#ffffff';
}

function toggleTheme() {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('familie.theme', next); } catch { /* privat */ }
  syncThemeToggle();
}

/* -------------------------------------------------------------------------
 * Menü (X-Knopf)
 * ---------------------------------------------------------------------- */

function openMenu() {
  const menu = $('#menu');
  if (!menu.hidden && !menu.classList.contains('closing')) return;
  renderProfileButton();
  menu.classList.remove('closing');
  $('#menu-backdrop').hidden = false;
  menu.hidden = false;
  // Startpunkt der Animation: der X-Knopf
  const b = $('#menu-btn').getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  menu.style.setProperty('--ox', `${b.left + b.width / 2 - m.left}px`);
  menu.style.setProperty('--oy', `${b.top + b.height / 2 - m.top}px`);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    menu.classList.add('open');
    $('#menu-backdrop').classList.add('open');
  }));
  $('#menu-btn').setAttribute('aria-expanded', 'true');
  document.body.classList.add('menu-open');
}

function closeMenu(after) {
  const menu = $('#menu');
  if (menu.hidden) { if (after) after(); return; }
  menu.classList.remove('open');
  menu.classList.add('closing');
  $('#menu-backdrop').classList.remove('open');
  $('#menu-btn').setAttribute('aria-expanded', 'false');
  document.body.classList.remove('menu-open');
  setTimeout(() => {
    if (menu.classList.contains('closing')) {
      menu.hidden = true;
      menu.classList.remove('closing');
      $('#menu-backdrop').hidden = true;
    }
  }, 280);
  if (after) setTimeout(after, 140);
}

/* Navigation: X-Menü oder Reiter unten (pro Gerät gespeichert) */
function getNavMode() {
  try { return localStorage.getItem('familie.nav') === 'tabs' ? 'tabs' : 'x'; } catch { return 'x'; }
}

function applyNavMode() {
  const tabs = getNavMode() === 'tabs';
  document.body.classList.toggle('nav-tabs', tabs);
}

function setNavMode(mode) {
  try { localStorage.setItem('familie.nav', mode); } catch { /* privat */ }
  applyNavMode();
  render();
}

function setupMenu() {
  applyNavMode();
  $('#menu-switch').addEventListener('click', () => {
    const next = getNavMode() === 'tabs' ? 'x' : 'tabs';
    closeMenu(() => {
      setNavMode(next);
      toast(next === 'tabs' ? 'Reiter-Ansicht aktiv – zurück zum X-Menü geht es unter Einstellungen.' : 'X-Menü aktiv');
    });
  });
  document.querySelectorAll('.tabbar [data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#menu-btn').addEventListener('click', () => ($('#menu').hidden || $('#menu').classList.contains('closing') ? openMenu() : closeMenu()));
  $('#menu-back').addEventListener('click', () => closeMenu());
  $('#menu-backdrop').addEventListener('click', () => closeMenu());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#menu').hidden) closeMenu();
  });
  $('#menu').querySelectorAll('[data-go]').forEach((b) =>
    b.addEventListener('click', () => {
      const go = b.dataset.go;
      closeMenu(() => {
        if (go === 'profil') { if (state.me) openTrainerCard(state.me); }
        else setTab(go);
      });
    })
  );
}

/* -------------------------------------------------------------------------
 * Karte (Pokégear-Stil)
 *  – nur sichtbar, wenn in den Einstellungen aktiviert (bei manchen Familien von Haus aus an)
 *  – Wiedersehens-Timer bis Freitag mit Spruch des Tages
 *  – Durchhalte-Zähler mit Orden
 *  – Karte mit eigenem Standort; Standort teilen ist freiwillig
 * ---------------------------------------------------------------------- */

const PAUSE_KINDS = { urlaub: ['🏖️', 'Urlaub'], krank: ['🤒', 'Krank'], sonst: ['⏸️', 'Pause'] };
const pauseKind = (p) => PAUSE_KINDS[p?.kind] || PAUSE_KINDS.urlaub;
const REUNION_DEFAULT = { traveler: null, leaveDay: 1, leaveTime: '05:00', arriveDay: 5, arriveTime: '16:00', since: '2024-06-15', homeLat: null, homeLng: null };
const WEEKDAY_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
// Pauschalen für den Durchhalte-Zähler (Arbeitstage pro Jahr)
const ENDURE_VACATION = 42.5;
const ENDURE_SICK = 10; // 2 Wochen
const ENDURE_BADGES = [
  { days: 10, name: 'Felsorden', c: '#9a8f86' },
  { days: 25, name: 'Quellorden', c: '#4aa8e0' },
  { days: 50, name: 'Donnerorden', c: '#f0c020' },
  { days: 75, name: 'Farborden', c: '#5cc04e' },
  { days: 100, name: 'Seelenorden', c: '#d85ab0' },
  { days: 150, name: 'Sumpforden', c: '#e8a020' },
  { days: 200, name: 'Vulkanorden', c: '#e04a2a' },
  { days: 250, name: 'Erdorden', c: '#3a9a5a' },
  { days: 300, name: 'Herzorden', c: '#e0457b' },
  { days: 365, name: 'Ein-Jahr-Orden', c: '#8a5bd6' },
  { days: 500, name: 'Meisterorden', c: '#6a4ad8' },
];

// Sprüche: nach verbleibenden Tagen bis zum Wiedersehen. {name} = wer unterwegs ist.
const REUNION_QUOTES = {
  far: [
    'Neue Woche, neue Route. Am Ende wartet das schönste Pokémon-Center der Welt: zu Hause.',
    'Ein wilder Montag erscheint! Du setzt „Durchhalten“ ein. Es ist sehr effektiv!',
    'Die Woche ist lang, aber Freitag kommt so sicher wie Pikachus Donnerblitz.',
    '{name} ist auf Mission. Du hältst hier die Stellung – zusammen seid ihr das stärkste Team.',
    'Vermissen heißt: Da ist jemand, auf den man sich freuen kann. Und Freitag ist schon gebucht.',
    'Jeder Tag dieser Woche ist ein Schritt auf der Route nach Hause.',
  ],
  3: [
    'Noch 3 Tage. Die Woche hat schon ordentlich KP verloren – du nicht.',
    'Drei Tage? Das ist kürzer als eine Runde durch die Safari-Zone.',
    'Noch dreimal schlafen, dann ist {name} wieder da.',
    'Die Hälfte der Route ist fast geschafft. Weiterlaufen lohnt sich!',
  ],
  2: [
    'Bergfest! Ab hier geht es nur noch bergab – Richtung Wiedersehen.',
    'Noch zweimal schlafen. Dann ist die Party wieder vollständig.',
    'Halbzeit geschafft! Zeit für einen Trank. Oder Schokolade. Wirkt bei Trainern ähnlich.',
    'Noch 2 Tage. Pikachu würde sagen: Pika-pi! (Heißt so viel wie: Du schaffst das.)',
  ],
  1: [
    'Morgen ist es wieder soweit! 🎉',
    'Nur noch einmal schlafen, dann ist {name} wieder zu Hause.',
    'Morgen um diese Zeit zählt der Timer nicht mehr Tage, sondern nur noch Minuten.',
    'Der Pokégear klingelt schon fast. Morgen ist {name} wieder da!',
    'Letzte Nacht allein – morgen ist das Team wieder komplett.',
  ],
  0: [
    'HEUTE ist es soweit! {name} kommt nach Hause!',
    'Heute! Ein wilder {name} nähert sich deinem Standort!',
    'Nur noch ein paar Stunden. Arme schon mal aufwärmen – fürs Umarmen.',
    'Heute ist Wiedersehenstag. Alle Statuswerte steigen stark!',
  ],
  together: [
    'Party vollständig! Genießt jede Runde zusammen.',
    'Wieder vereint – das ist sehr effektiv! ❤️',
    'Kein Timer nötig – {name} ist da. Handy weg, Zeit genießen!',
    'Pause im Pokémon-Center: Herz und KP werden aufgefüllt.',
  ],
  krank: [
    'Gute Besserung! Der Zähler wartet, bis wieder alle fit sind. 🍵',
    'Heute heißt die Attacke „Erholung“. Sehr effektiv!',
    'Ab ins Pokémon-Center – Tee, Decke, Sofa. Der Rest kann warten.',
  ],
  pause: [
    'Urlaub! Der Timer macht Pause – ihr hoffentlich auch. 🏖️',
    'Freie Tage zusammen: Das ist der beste Orden von allen.',
    'Urlaubsmodus an. Keine Abfahrt, kein Countdown – nur Familie.',
  ],
};

const mapState = { view: 'land', watch: null, lastSent: 0, lastPos: null, myPos: null, tick: null };

function mapEnabled() {
  const own = lsGet('familie.mapOn', null);
  return own === null ? Boolean(state.familyFeatures?.karte) : Boolean(own);
}
function locShareOn() { return Boolean(lsGet('familie.locShare', false)); }

function syncMapNav() {
  const on = mapEnabled();
  const tab = document.querySelector('.tabbar [data-tab=karte]');
  if (tab) tab.hidden = !on;
  const tile = $('#menu-karte'), free = $('#menu-karte-free');
  if (tile) tile.hidden = !on;
  if (free) free.hidden = on;
}

async function loadMapData() {
  const [reunion, locs] = await Promise.all([
    sb.from('family_reunion').select('*').maybeSingle(),
    sb.from('user_locations').select('*'),
  ]);
  const r = reunion.error ? null : reunion.data;
  state.reunion = r ? {
    traveler: r.traveler, leaveDay: r.leave_day, leaveTime: r.leave_time.slice(0, 5), arriveDay: r.arrive_day,
    arriveTime: r.arrive_time.slice(0, 5), since: r.since, homeLat: r.home_lat, homeLng: r.home_lng, pauses: Array.isArray(r.pauses) ? r.pauses : [], saved: true,
  } : { ...REUNION_DEFAULT, pauses: [] };
  state.locations = locs.error ? [] : locs.data;
  state.mapLoaded = true;
}

async function saveReunion(patch) {
  const r = { ...state.reunion, ...patch };
  const row = { traveler: r.traveler, leave_day: r.leaveDay, leave_time: r.leaveTime, arrive_day: r.arriveDay,
    arrive_time: r.arriveTime, since: r.since, home_lat: r.homeLat, home_lng: r.homeLng, pauses: r.pauses || [], updated_at: new Date().toISOString() };
  must(await sb.from('family_reunion').upsert(row, { onConflict: 'family_id' }));
  state.reunion = { ...r, saved: true };
}

function reunionTraveler() {
  const r = state.reunion || REUNION_DEFAULT;
  return userById(r.traveler) || state.users.find((u) => u.gender === 'm') || state.users[0] || null;
}

/** Letzter Zeitpunkt „Wochentag + Uhrzeit“ vor oder genau bei `now`. isoDay: 1 = Montag … 7 = Sonntag */
function lastWeekly(now, isoDay, time) {
  const [h, m] = time.split(':').map(Number);
  const iso = (now.getDay() + 6) % 7 + 1;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((iso - isoDay + 7) % 7), h, m);
  if (d > now) d.setDate(d.getDate() - 7);
  return d;
}

/** Urlaub/Pause, die `day` (Datum) enthält */
function pauseOn(day) {
  const k = startOfDay(day).toLocaleDateString('sv-SE');
  return ((state.reunion || REUNION_DEFAULT).pauses || []).find((p) => p.from <= k && k <= p.to) || null;
}

function reunionStatus(now = new Date()) {
  const r = state.reunion || REUNION_DEFAULT;
  const pause = pauseOn(now);
  if (pause) {
    // Urlaub: zusammen bis zur ersten Abfahrt nach dem letzten Urlaubstag
    const end = addDays(parseBirthday(pause.to), 1);
    const from = parseBirthday(pause.from);
    const t = lastWeekly(addDays(end, 7), r.leaveDay, r.leaveTime); // liegt immer in (end, end + 7 Tage]
    const pct = Math.min(100, Math.max(0, ((now - from) / (t - from)) * 100));
    return { apart: false, pause, from, target: t, ms: Math.max(0, t - now), pct, daysLeft: daysBetween(now, t) };
  }
  const left = lastWeekly(now, r.leaveDay, r.leaveTime);
  const back = lastWeekly(now, r.arriveDay, r.arriveTime);
  const apart = left > back;
  const from = apart ? left : back;
  // getrennt → nächstes Wiedersehen, zusammen → nächste Abfahrt
  const t = new Date(apart ? back : left); t.setDate(t.getDate() + 7);
  const pct = Math.min(100, Math.max(0, ((now - from) / (t - from)) * 100));
  return { apart, from, target: t, ms: Math.max(0, t - now), pct, daysLeft: daysBetween(now, t) };
}

function reunionQuote(st, now = new Date()) {
  const name = reunionTraveler()?.firstName || 'Er';
  const pool = st.pause ? REUNION_QUOTES[st.pause.kind === 'krank' ? 'krank' : 'pause'] : !st.apart ? REUNION_QUOTES.together : REUNION_QUOTES[Math.min(st.daysLeft, 4) >= 4 ? 'far' : st.daysLeft];
  const seed = Math.floor(startOfDay(now).getTime() / 86400000);
  return pool[seed % pool.length].replaceAll('{name}', name);
}

function countdownParts(ms) {
  const s = Math.floor(ms / 1000);
  return { d: Math.floor(s / 86400), h: Math.floor(s / 3600) % 24, m: Math.floor(s / 60) % 60, s: s % 60 };
}
const pad2 = (n) => String(n).padStart(2, '0');

// Bis zu diesem Tag gibt es keine eingetragenen Urlaube – dafür wird pauschal Urlaub und Krankheit abgezogen
const ENDURE_FLAT_UNTIL = '2026-12-10';

/** Tage, an denen der Reisende weg ist: Mo–Fr ohne gesetzliche Feiertage und ohne eingetragenen Urlaub */
function endureInfo(now = new Date()) {
  const since = parseBirthday((state.reunion || REUNION_DEFAULT).since);
  const flatEnd = parseBirthday(ENDURE_FLAT_UNTIL);
  const today = startOfDay(now);
  let flatWork = 0, work = 0;
  for (let d = new Date(since); d <= today; d = addDays(d, 1)) {
    const wd = d.getDay();
    if (wd === 0 || wd === 6) continue;
    if (holidaysOn(d).some((h) => h.legal)) continue;
    if (pauseOn(d)) continue; // eingetragene Aussetzer zählen immer – zusätzlich zur Pauschale
    if (d <= flatEnd) flatWork++; else work++;
  }
  // Zeit vor den eingetragenen Urlauben: anteilig pauschal (Urlaub + 2 Wochen krank pro Jahr)
  const flatYears = Math.max(0, daysBetween(since, flatEnd < today ? flatEnd : today) + 1) / 365.25;
  const flat = Math.max(0, flatWork - Math.round((ENDURE_VACATION + ENDURE_SICK) * flatYears));
  const days = flat + work;
  const earned = ENDURE_BADGES.filter((b) => days >= b.days);
  const next = ENDURE_BADGES.find((b) => days < b.days) || null;
  return { days, earned, next, paused: pauseOn(today) };
}

function badgeSvg(color, on) {
  return `<svg viewBox="0 0 24 24" class="e-badge${on ? ' on' : ''}" aria-hidden="true">
    <path d="M12 2l3 6.5 7 .8-5.2 4.8 1.4 7L12 17.6 5.8 21.1l1.4-7L2 9.3l7-.8z" fill="${on ? color : '#c9c9c9'}" stroke="${on ? '#3a2a10' : '#9a9a9a'}" stroke-width="1.3" stroke-linejoin="round"/>
    ${on ? '<path d="M8.5 8.8l2.2-1" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>' : ''}</svg>`;
}

function renderMap(view) {
  if (!state.mapLoaded) {
    view.innerHTML = '<p class="hint" style="padding:20px">Pokégear startet …</p>';
    loadMapData().then(() => { if (state.tab === 'karte') render(); }).catch((e) => toast(e.message));
    return;
  }
  const r = state.reunion;
  const st = reunionStatus();
  const trav = reunionTraveler();
  const name = trav?.firstName || 'Er';
  const en = endureInfo();
  const cd = countdownParts(st.ms);
  const sprite = trav ? figureSrc(trav, 'head') || figureSrc(trav) : '';
  const others = state.locations.filter((l) => l.user_id !== state.me?.id);
  // Timer, Sprüche und Durchhalte-Zähler sind persönlich – nur für Familien, bei denen sie freigeschaltet sind
  const personal = Boolean(state.familyFeatures?.karte);
  view.innerHTML = `<div class="karte">
    ${personal ? `<section class="gear-card reunion ${st.apart ? 'apart' : 'together'}">
      <div class="gear-head"><span class="gear-dot"></span>WIEDERSEHEN${st.pause ? ` · ${pauseKind(st.pause)[1].toUpperCase()}` : st.apart ? '' : ' · ZUSAMMEN'}<button type="button" class="gear-set" id="reunion-set" aria-label="Wiedersehen einstellen">⚙️</button></div>
      <div class="gear-screen">
        <p class="gear-label">${st.pause ? `${pauseKind(st.pause)[1]} ${pauseKind(st.pause)[0]} Zusammen noch` : st.apart ? `${esc(name)} ist wieder da in` : `${esc(name)} ist da! Nächste Abfahrt in`}</p>
        <div class="countdown" data-countdown>
          <span><b data-cd="d">${cd.d}</b><small>Tage</small></span><i>:</i>
          <span><b data-cd="h">${pad2(cd.h)}</b><small>Std</small></span><i>:</i>
          <span><b data-cd="m">${pad2(cd.m)}</b><small>Min</small></span><i>:</i>
          <span><b data-cd="s">${pad2(cd.s)}</b><small>Sek</small></span>
        </div>
        <p class="gear-when">${st.pause ? `Abfahrt ${esc(formatDate(st.target))}, ${esc(r.leaveTime)} Uhr` : st.apart ? `${WEEKDAY_LONG[r.arriveDay - 1]}, ${esc(r.arriveTime)} Uhr` : `${WEEKDAY_LONG[r.leaveDay - 1]}, ${esc(r.leaveTime)} Uhr`}</p>
        <div class="route-bar" aria-label="Fortschritt der Woche">
          <span class="route-start">${st.apart ? '👋' : '🏠'}</span>
          <span class="route-track"><span class="route-fill" data-route style="width:${st.pct.toFixed(1)}%"></span>
            ${sprite ? `<img class="route-sprite" data-route-sprite src="${esc(sprite)}" alt="" style="left:${st.pct.toFixed(1)}%">` : ''}</span>
          <span class="route-end">${st.apart ? '🏠' : '👋'}</span>
        </div>
      </div>
      <div class="ds-textbox"><p>${esc(reunionQuote(st))}</p><span class="tb-arrow" aria-hidden="true">▼</span></div>
      <button type="button" class="endure-line" id="endure-info">💪 Schon <b>${en.days}</b> Tage durchgehalten${en.paused ? ` · ⏸️ ${esc(pauseKind(en.paused)[1])}` : ''}</button>
    </section>` : ''}

    <section class="gear-card map-card">
      <div class="gear-head"><span class="gear-dot"></span>KARTE<button type="button" class="gear-set" id="map-set" aria-label="Karte einstellen">⚙️</button></div>
      <div class="map-frame"><div id="pkmap" class="pkmap" role="img" aria-label="Regionskarte mit den Trainern"></div></div>
      <div class="dist-box" id="dist-box" hidden><span data-dist-text></span><button type="button" class="galileo-btn" id="galileo" aria-label="Galileo-Umrechnung" title="Galileo-Umrechnung">⚽</button></div>
      <p class="hint map-tap" id="map-hint-tap"></p>
      <div class="map-actions">
        <button type="button" class="btn small" id="map-view">🏙️ In die Stadt</button>
      </div>
      ${locShareOn() ? '' : '<p class="hint map-hint">Standort teilen, Zuhause und mehr stellst du über ⚙️ ein.</p>'}
    </section>
  </div>`;
  if (personal) {
    $('#reunion-set', view).onclick = () => openReunionSettings();
    $('#endure-info', view).onclick = openEndureInfo;
    startReunionTick();
  }
  $('#map-view', view).onclick = () => { if (mapState.city) leaveCity(); else enterCityAuto(); };
  $('#map-set', view).onclick = openMapSettings;
  $('#galileo', view).onclick = openGalileo;
  drawRegionMap();
}

/* ---- Kleines Wiedersehens-Gadget fürs Dashboard (nur mit freigeschalteter Karte) ---- */
function gadgetTime(ms) {
  const c = countdownParts(ms);
  return c.d ? `${c.d} T ${c.h} Std` : c.h ? `${c.h} Std ${c.m} Min` : `${c.m} Min`;
}
function reunionGadgetText() {
  const st = reunionStatus();
  const r = state.reunion;
  const name = esc(reunionTraveler()?.firstName || 'Er');
  const wd = (d) => WEEKDAY_LONG[d - 1].slice(0, 2);
  if (st.pause) return { ico: pauseKind(st.pause)[0], html: `${esc(pauseKind(st.pause)[1])} · zusammen noch <b data-gadget-cd>${gadgetTime(st.ms)}</b>`, st };
  if (st.apart) return { ico: '📟', html: `${name} ist wieder da in <b data-gadget-cd>${gadgetTime(st.ms)}</b> <small>· ${wd(r.arriveDay)} ${esc(r.arriveTime)}</small>`, st };
  return { ico: '❤️', html: `${name} ist da · Abfahrt in <b data-gadget-cd>${gadgetTime(st.ms)}</b>`, st };
}
function reunionGadgetHtml() {
  if (!state.familyFeatures?.karte || !mapEnabled()) return '';
  if (!state.mapLoaded) {
    loadMapData().then(() => { if (state.tab === 'start') render(); }).catch(() => {});
    return '';
  }
  const g = reunionGadgetText();
  return `<button type="button" class="reunion-gadget${g.st.apart ? '' : ' together'}" id="reunion-gadget" aria-label="Wiedersehen – zur Karte">
    <span class="rg-ico" aria-hidden="true">${g.ico}</span><span class="rg-text">${g.html}</span>
    <span class="rg-bar" aria-hidden="true"><span style="width:${g.st.pct.toFixed(1)}%"></span></span></button>`;
}
function bindReunionGadget(view) {
  const g = $('#reunion-gadget', view);
  if (!g) return;
  g.onclick = () => setTab('karte');
  clearInterval(mapState.gadgetTick);
  mapState.gadgetTick = setInterval(() => {
    const el = document.getElementById('reunion-gadget');
    if (!el) { clearInterval(mapState.gadgetTick); return; }
    const t = reunionGadgetText();
    const old = el.querySelector('[data-gadget-cd]');
    const fresh = document.createElement('span'); fresh.innerHTML = t.html;
    const nb = fresh.querySelector('[data-gadget-cd]');
    if (old && nb && old.textContent !== nb.textContent) el.querySelector('.rg-text').innerHTML = t.html;
    el.querySelector('.rg-bar span').style.width = t.st.pct.toFixed(1) + '%';
  }, 20000);
}

function startReunionTick() {
  clearInterval(mapState.tick);
  mapState.tick = setInterval(() => {
    if (state.tab !== 'karte' || !document.querySelector('[data-countdown]')) { clearInterval(mapState.tick); return; }
    const st = reunionStatus();
    if (st.ms <= 0) { render(); return; }
    const cd = countdownParts(st.ms);
    const set = (k, v) => { const el = document.querySelector(`[data-cd="${k}"]`); if (el && el.textContent !== v) el.textContent = v; };
    set('d', String(cd.d)); set('h', pad2(cd.h)); set('m', pad2(cd.m)); set('s', pad2(cd.s));
    const f = document.querySelector('[data-route]'); if (f) f.style.width = st.pct.toFixed(1) + '%';
    const sp = document.querySelector('[data-route-sprite]'); if (sp) sp.style.left = st.pct.toFixed(1) + '%';
  }, 1000);
}

function openEndureInfo() {
  openModal(`<div class="modal-head"><h2>So wird gezählt</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="endure-calc">
      <p>Gezählt wird jeder Tag, an dem ${esc(reunionTraveler()?.firstName || 'er')} unter der Woche weg ist: Montag bis Freitag, ohne Feiertage.</p>
      <p>Bei Urlaub, Krankheit oder wenn ${esc(reunionTraveler()?.firstName || 'er')} aus einem anderen Grund zu Hause ist, setzt der Zähler aus. Trag das einfach über „⏸️ Aussetzer eintragen“ ein – auch nachträglich. Das findest du auch unter ⚙️ → Aussetzer.</p>
      <div class="modal-actions" style="justify-content:flex-start"><button type="button" class="btn small" id="ei-pauses">⏸️ Aussetzer eintragen</button></div>
    </div>
    <div class="modal-actions"><button type="button" class="btn primary" data-close>Weiter so!</button></div>`, {
    onMount(modal, close) { modal.querySelector('#ei-pauses').onclick = () => { close(); openPauses(); }; },
  });
}

function openPauses() {
  const today = new Date().toLocaleDateString('sv-SE');
  const list = () => [...(state.reunion.pauses || [])].sort((x, y) => y.from.localeCompare(x.from));
  const fmt = (p) => p.from === p.to ? formatDate(parseBirthday(p.from)) : `${formatDate(parseBirthday(p.from))} – ${formatDate(parseBirthday(p.to))}`;
  const rows = () => list().length ? list().map((p) => `<li class="pause-row${p.from <= today && today <= p.to ? ' now' : ''}">
      <span class="pr-ico" aria-hidden="true">${pauseKind(p)[0]}</span>
      <span class="pr-text"><b>${esc(fmt(p))}</b><small>${esc(pauseKind(p)[1])}${p.note ? ` · ${esc(p.note)}` : ''}</small></span>
      <button type="button" class="icon-btn" data-del="${esc(p.from)}|${esc(p.to)}" aria-label="Löschen">🗑️</button></li>`).join('')
    : '<li class="hint">Noch nichts eingetragen.</li>';
  openModal(`<div class="modal-head"><h2>⏸️ Aussetzer</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <p class="hint">An diesen Tagen setzt der Durchhalte-Zähler aus und der Pokégear zeigt „Zusammen“. Geht auch nachträglich.</p>
    <form class="form" id="pause-form">
      <div class="pause-kinds" role="radiogroup" aria-label="Art">${Object.entries(PAUSE_KINDS).map(([k, [ico, label]], i) => `<label class="pk"><input type="radio" name="kind" value="${k}"${i === 0 ? ' checked' : ''}><span>${ico} ${label}</span></label>`).join('')}</div>
      <div class="field-row"><label class="field"><span>Von</span><input type="date" name="from" value="${today}" required></label>
        <label class="field"><span>Bis</span><input type="date" name="to" value="${today}" required></label></div>
      <label class="field"><span>Notiz (optional)</span><input name="note" maxlength="40" placeholder="z. B. Sommerurlaub"></label>
      <p role="status" class="error"></p>
      <div class="modal-actions"><button type="submit" class="btn primary">Eintragen</button></div>
    </form>
    <ul class="pause-list" id="pause-list">${rows()}</ul>`, {
    onMount(modal) {
      const form = modal.querySelector('form');
      const err = form.querySelector('[role=status]');
      const ul = modal.querySelector('#pause-list');
      const save = async (pauses) => {
        await saveReunion({ pauses });
        ul.innerHTML = rows();
        if (state.tab === 'karte' || state.tab === 'start' || state.tab === 'einstellungen') render();
      };
      form.elements.from.onchange = () => { if (form.elements.to.value < form.elements.from.value) form.elements.to.value = form.elements.from.value; };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const f = form.elements;
        // vertauschte Daten einfach drehen statt zu meckern
        const [from, to] = [f.from.value, f.to.value].sort();
        err.textContent = '';
        try {
          await save([...(state.reunion.pauses || []), { from, to, kind: f.kind.value, note: f.note.value.trim() }]);
          f.note.value = '';
          toast(`${pauseKind({ kind: f.kind.value })[0]} Eingetragen`);
        } catch (x) { err.textContent = x.message; }
      };
      ul.onclick = async (e) => {
        const btn = e.target.closest('[data-del]'); if (!btn) return;
        const [from, to] = btn.dataset.del.split('|');
        try { await save((state.reunion.pauses || []).filter((p) => !(p.from === from && p.to === to))); } catch (x) { toast(x.message); }
      };
    },
  });
}

/* ---- Karten-Einstellungen: in den Einstellungen und über ⚙️ auf der Karte ---- */
function mapSettingsRowsHtml() {
  const personal = Boolean(state.familyFeatures?.karte);
  const r = state.reunion;
  const home = r && r.homeLat != null ? (placeNear([r.homeLat, r.homeLng])?.name || 'festgelegt') : null;
  const trav = reunionTraveler();
  const pauses = (r?.pauses || []).length;
  return `
    <div class="setting-row">
      <div><b>📡 Standort teilen</b><p class="hint">${locShareOn() ? 'an – bleibt an und wird gesendet, solange die App offen ist' : 'aus – nur du siehst deinen Standort'}</p></div>
      <button class="btn small${locShareOn() ? '' : ' primary'}" data-ms="share">${locShareOn() ? 'Ausschalten' : 'Einschalten'}</button>
    </div>
    <div class="setting-row">
      <div><b>📍 Wo bin ich?</b><p class="hint">${mapState.myPos ? `gefunden: ${esc(placeNear(mapState.myPos)?.name || 'ok')}` : 'Einmal erlauben, dann zeigt die Karte dich'}</p></div>
      <button class="btn small" data-ms="locate">Orten</button>
    </div>
    <div class="setting-row">
      <div><b>🏠 Zuhause</b><p class="hint">${home ? `bei ${esc(home)}` : 'noch nicht festgelegt'}</p></div>
      <button class="btn small" data-ms="home">Hier festlegen</button>
    </div>
    ${personal && r ? `<div class="setting-row">
      <div><b>📟 Wiedersehen</b><p class="hint">${esc(trav?.firstName || '?')} · ab ${WEEKDAY_LONG[r.leaveDay - 1].slice(0, 2)} ${esc(r.leaveTime)} · zurück ${WEEKDAY_LONG[r.arriveDay - 1].slice(0, 2)} ${esc(r.arriveTime)}</p></div>
      <button class="btn small" data-ms="reunion">Ändern</button>
    </div>
    <div class="setting-row">
      <div><b>⏸️ Aussetzer</b><p class="hint">Urlaub, krank … ${pauses ? `– ${pauses} eingetragen` : '– Zähler pausiert'}</p></div>
      <button class="btn small" data-ms="pauses">Eintragen</button>
    </div>` : ''}`;
}

function bindMapSettings(root, after = () => {}) {
  if (mapEnabled() && !state.mapLoaded) loadMapData().then(after).catch(() => {});
  if (!regionData) loadRegion().then(after).catch(() => {});
  root.querySelectorAll('[data-ms]').forEach((b) => b.addEventListener('click', async () => {
    const k = b.dataset.ms;
    if (k === 'share') await toggleLocShare();
    if (k === 'locate') await locateMe();
    if (k === 'home') await setHomeHere();
    if (k === 'reunion') { openReunionSettings(after); return; }
    if (k === 'pauses') { openPauses(); return; }
    after();
  }));
}

function openMapSettings() {
  openModal(`<div class="modal-head"><h2>⚙️ Karte</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="settings" id="ms-rows"></div>
    <p class="hint">Alles hierzu findest du auch unter Einstellungen → Karte.</p>`, {
    onMount(modal) {
      const box = modal.querySelector('#ms-rows');
      const fill = () => { if (!document.body.contains(box)) return; box.innerHTML = mapSettingsRowsHtml(); bindMapSettings(box, fill); };
      box.innerHTML = mapSettingsRowsHtml();
      bindMapSettings(box, fill);
    },
  });
}

function openReunionSettings(after) {
  const r = state.reunion;
  const dayOpts = (sel) => WEEKDAY_LONG.map((d, i) => `<option value="${i + 1}"${sel === i + 1 ? ' selected' : ''}>${d}</option>`).join('');
  const trav = reunionTraveler();
  openModal(`<div class="modal-head"><h2>Wiedersehen einstellen</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <form class="form" id="reunion-form">
      <label class="field"><span>Wer ist unter der Woche unterwegs?</span><select name="traveler">${state.users.map((u) => `<option value="${esc(u.id)}"${trav && trav.id === u.id ? ' selected' : ''}>${esc(fullName(u))}</option>`).join('')}</select></label>
      <div class="field-row"><label class="field"><span>Abfahrt</span><select name="leaveDay">${dayOpts(r.leaveDay)}</select></label>
        <label class="field"><span>ungefähr um</span><input type="time" name="leaveTime" value="${esc(r.leaveTime)}" required></label></div>
      <div class="field-row"><label class="field"><span>Wiedersehen</span><select name="arriveDay">${dayOpts(r.arriveDay)}</select></label>
        <label class="field"><span>ungefähr um</span><input type="time" name="arriveTime" value="${esc(r.arriveTime)}" required></label></div>
      <p class="hint">Gilt für die ganze Familie – alle sehen denselben Timer.</p>
      <p role="status" class="error"></p>
      <div class="modal-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="submit" class="btn primary">Speichern</button></div>
    </form>`, {
    onMount(modal, close) {
      const form = modal.querySelector('form');
      form.onsubmit = async (e) => {
        e.preventDefault();
        const f = form.elements;
        try {
          await saveReunion({ traveler: f.traveler.value, leaveDay: Number(f.leaveDay.value), leaveTime: f.leaveTime.value,
            arriveDay: Number(f.arriveDay.value), arriveTime: f.arriveTime.value });
          close(); render(); if (after) after(); toast('Wiedersehen gespeichert 📟');
        } catch (err) { form.querySelector('[role=status]').textContent = err.message; }
      };
    },
  });
}

/* ---- Regionskarte im Spiel-Stil: selbst gemalt, keine fremden Kartendienste ----
 * Länder: Natural Earth (gemeinfrei) · Orte: GeoNames (CC BY 4.0), aufbereitet in karte/region.json */
const RM_PAL = {
  sea: [56, 184, 216], wave: [143, 224, 240], shallow: [155, 231, 242],
  land: [143, 209, 106], foreign: [184, 222, 146], border: [61, 138, 58], fborder: [140, 180, 110],
  tree: [46, 128, 64], trunk: [92, 70, 40], mount: [168, 116, 66], mountD: [110, 72, 40], snow: [250, 250, 250],
  route: [240, 160, 64], city: [232, 72, 72], cityD: [106, 26, 26], town: [74, 110, 220], white: [255, 255, 255],
};
const RM_COLORS = Object.values(RM_PAL);
// Gebirge und Wälder (Mittelpunkt, Radius in Grad, Art)
const RM_TERRAIN = [
  [47.5, 10.6, 0.45, 'alps'], [47.55, 12.4, 0.4, 'alps'], [47.6, 8.9, 0.25, 'alps'],
  [51.75, 10.6, 0.2, 'hill'], [48.3, 8.2, 0.45, 'hill'], [50.55, 13.0, 0.3, 'hill'], [49.0, 13.25, 0.35, 'hill'],
  [50.65, 10.8, 0.25, 'hill'], [51.2, 8.2, 0.3, 'hill'], [50.3, 6.8, 0.3, 'hill'], [50.45, 9.95, 0.2, 'hill'],
  [50.05, 11.9, 0.2, 'hill'], [49.35, 7.8, 0.3, 'forest'], [53.1, 10.0, 0.35, 'forest'], [51.9, 14.0, 0.3, 'forest'],
  [49.9, 9.4, 0.3, 'forest'], [52.9, 13.4, 0.3, 'forest'], [53.4, 12.7, 0.3, 'forest'], [48.9, 9.5, 0.3, 'forest'],
];
const RM_LAND_BOX = [5.6, 47.2, 15.3, 55.1];
// Die großen Autobahnen als Ketten von Städten – gezeichnet als eckige Spiel-Routen, nicht maßstabsgetreu
const RM_AUTOBAHN = [
  ['A1', 'Lübeck', 'Hamburg', 'Bremen', 'Osnabrück', 'Münster', 'Dortmund', 'Köln', 'Trier', 'Saarbrücken'],
  ['A2', 'Dortmund', 'Bielefeld', 'Hannover', 'Braunschweig', 'Magdeburg', 'Berlin'],
  ['A3', 'Duisburg', 'Köln', 'Frankfurt am Main', 'Würzburg', 'Nürnberg', 'Regensburg', 'Passau'],
  ['A4', 'Aachen', 'Köln', 'Siegen', 'Erfurt', 'Jena', 'Chemnitz', 'Dresden', 'Görlitz'],
  ['A5', 'Kassel', 'Gießen', 'Frankfurt am Main', 'Heidelberg', 'Karlsruhe', 'Freiburg', 'Basel'],
  ['A6', 'Saarbrücken', 'Kaiserslautern', 'Mannheim', 'Heilbronn', 'Nürnberg'],
  ['A7', 'Flensburg', 'Neumünster', 'Hamburg', 'Hannover', 'Göttingen', 'Kassel', 'Fulda', 'Würzburg', 'Ulm', 'Kempten (Allgäu)', 'Füssen'],
  ['A8', 'Karlsruhe', 'Stuttgart', 'Ulm', 'Augsburg', 'München', 'Rosenheim', 'Salzburg'],
  ['A9', 'Berlin', 'Leipzig', 'Hof', 'Bayreuth', 'Nürnberg', 'Ingolstadt', 'München'],
  ['A215', 'Kiel', 'Neumünster'], ['A23', 'Hamburg', 'Heide'], ['A27', 'Bremen', 'Bremerhaven', 'Cuxhaven'],
  ['A28', 'Emden', 'Oldenburg', 'Bremen'], ['A20', 'Lübeck', 'Wismar', 'Rostock', 'Stralsund'], ['A24', 'Hamburg', 'Schwerin', 'Berlin'],
  ['A19', 'Rostock', 'Berlin'], ['A13', 'Berlin', 'Cottbus', 'Dresden'], ['A14', 'Magdeburg', 'Halle (Saale)', 'Leipzig', 'Dresden'],
  ['A38', 'Göttingen', 'Halle (Saale)', 'Leipzig'], ['A44', 'Dortmund', 'Paderborn', 'Kassel'], ['A45', 'Dortmund', 'Siegen', 'Gießen'],
  ['A61', 'Mönchengladbach', 'Koblenz', 'Mainz', 'Mannheim'], ['A81', 'Würzburg', 'Heilbronn', 'Stuttgart', 'Singen', 'Konstanz'],
  ['A96', 'Lindau', 'München'], ['A95', 'München', 'Garmisch-Partenkirchen'], ['A11', 'Berlin', 'Stettin'], ['A12', 'Berlin', 'Frankfurt (Oder)'],
  ['A71', 'Erfurt', 'Suhl', 'Schweinfurt'], ['A39', 'Lüneburg', 'Uelzen', 'Wolfsburg', 'Braunschweig'], ['A40', 'Duisburg', 'Essen', 'Dortmund'],
  ['A66', 'Wiesbaden', 'Frankfurt am Main', 'Fulda'], ['A93', 'Regensburg', 'Rosenheim'],
];

let regionData = null;
async function loadRegion() {
  if (!regionData) regionData = await fetch(asset('karte/region.json')).then((r) => { if (!r.ok) throw new Error('Karte fehlt'); return r.json(); });
  return regionData;
}

function haversineKm(a, b) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtKm = (km) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km`);

/** Nächster Ort aus der Ortsliste → „in Kiel“ / „bei Kiel“ */
function placeNear(pos) {
  if (!regionData) return null;
  let best = null, bestScore = Infinity;
  for (const [name, lat, lng, pop] of regionData.places) {
    const km = haversineKm(pos, [lat, lng]);
    const score = km - Math.min(8, Math.log10(pop) * 1.2); // große Städte gewinnen bei Gleichstand
    if (score < bestScore) { bestScore = score; best = { name, km, pop }; }
  }
  if (!best) return null;
  return { ...best, label: best.km < 4 ? `in ${best.name}` : best.km < 30 ? `bei ${best.name}` : `${fmtKm(best.km)} von ${best.name}` };
}

function mapPeople() {
  const me = state.me, out = [];
  for (const l of state.locations) {
    if (me && l.user_id === me.id && mapState.myPos) continue;
    const u = userById(l.user_id);
    if (u) out.push({ u, pos: [l.lat, l.lng], at: l.updated_at });
  }
  if (mapState.myPos && me) out.push({ u: me, pos: mapState.myPos, at: new Date().toISOString(), live: true });
  return out;
}

/** Kartenausschnitt: ganz Deutschland oder nah an den Trainern */
function regionBox(aspect) {
  if (mapState.fixedBox) return mapState.fixedBox; // selbst verschoben/gezoomt → bleibt so
  const r = state.reunion || REUNION_DEFAULT;
  const pts = mapPeople().map((p) => p.pos);
  if (r.homeLat != null) pts.push([r.homeLat, r.homeLng]);
  const outside = pts.some(([la, lo]) => lo < RM_LAND_BOX[0] || lo > RM_LAND_BOX[2] || la < RM_LAND_BOX[1] || la > RM_LAND_BOX[3]);
  if (mapState.view !== 'nah' && !outside) return RM_LAND_BOX;
  const src = pts.length ? pts : [[54.32, 10.13]];
  let la0 = Math.min(...src.map((p) => p[0])), la1 = Math.max(...src.map((p) => p[0]));
  let lo0 = Math.min(...src.map((p) => p[1])), lo1 = Math.max(...src.map((p) => p[1]));
  const kx = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  let h = Math.max(1.4, (la1 - la0) * 1.5), w = Math.max(h * aspect / kx, (lo1 - lo0) * 1.4);
  h = Math.max(h, w * kx / aspect);
  const cla = (la0 + la1) / 2, clo = (lo0 + lo1) / 2;
  return [clo - w / 2, cla - h / 2, clo + w / 2, cla + h / 2];
}

/* ---- Karten-Steuerung: Ziehen (mit Schwung), Zwei-Finger-Zoom, Mausrad, ＋/− ----
 * Während der Geste wird nur verschoben/skaliert (flüssig, kein Neuzeichnen).
 * Erst danach wird – falls nötig – neu gemalt. */
function bindMapGestures(wrap, inner, rm) {
  const apply = () => { inner.style.transform = `translate3d(${rm.X}px, ${rm.Y}px, 0) scale(${rm.S})`; };
  const viewW = rm.Wv * rm.cpx, viewH = rm.Hv * rm.cpx;
  // aktuellen Ausschnitt aus Verschiebung/Zoom berechnen und merken; neu malen, wenn nötig
  const commit = (force = false) => {
    mapState.gesturing = false;
    const u0 = -rm.X / rm.S, v0 = -rm.Y / rm.S; // linke obere Ecke im Karten-Inneren (CSS-px, unskaliert)
    let lo0 = rm.lo0 + (u0 / rm.cpx) * rm.dlo, la1 = rm.la1 - (v0 / rm.cpx) * rm.dla;
    let w = (rm.Wv * rm.dlo) / rm.S, h = (rm.Hv * rm.dla) / rm.S;
    const hc = Math.min(14, Math.max(0.35, h));
    if (hc !== h) { const cx = lo0 + w / 2, cy = la1 - h / 2; w *= hc / h; h = hc; lo0 = cx - w / 2; la1 = cy + h / 2; force = true; }
    mapState.fixedBox = [lo0, la1 - h, lo0 + w, la1];
    const margin = 0.2;
    const inside = u0 > viewW * margin && v0 > viewH * margin
      && u0 + viewW / rm.S < rm.W * rm.cpx - viewW * margin && v0 + viewH / rm.S < rm.H * rm.cpx - viewH * margin;
    if (force || Math.abs(rm.S - 1) > 0.01 || !inside || mapState.pendingDraw) { mapState.pendingDraw = false; drawRegionMap(); }
  };
  const zoomAt = (f, cx, cy, animate) => {
    const S2 = Math.min(rm.S * f, (rm.Hv * rm.dla) / 0.35), u = (cx - rm.X) / rm.S, v = (cy - rm.Y) / rm.S;
    const S = Math.max(S2, (rm.Hv * rm.dla) / 14);
    rm.X = cx - S * u; rm.Y = cy - S * v; rm.S = S;
    if (animate) {
      mapState.gesturing = true;
      inner.style.transition = 'transform .2s ease-out'; apply();
      setTimeout(() => { inner.style.transition = ''; commit(true); }, 210);
    } else apply();
  };
  wrap.querySelectorAll('[data-z]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const z = btn.dataset.z;
    if (z === 'me') { mapState.fixedBox = null; mapState.view = 'nah'; if (mapState.myPos) drawRegionMap(); else locateMe(true); return; }
    if (z === 'all') { mapState.fixedBox = null; mapState.view = 'land'; drawRegionMap(); return; }
    zoomAt(z === 'in' ? 1.6 : 1 / 1.6, viewW / 2, viewH / 2, true);
  }));
  // Mausrad / Trackpad
  let wheelT = null;
  wrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rc = wrap.getBoundingClientRect();
    mapState.gesturing = true;
    zoomAt(Math.exp(-e.deltaY * 0.0018), e.clientX - rc.left, e.clientY - rc.top, false);
    clearTimeout(wheelT); wheelT = setTimeout(() => commit(true), 220);
  }, { passive: false });
  // Finger: eins = ziehen, zwei = zoomen
  const pts = new Map();
  let g = null, glide = 0;
  const start = () => {
    const list = [...pts.values()];
    const rc = wrap.getBoundingClientRect();
    if (list.length === 1) g = { mode: 'pan', x: list[0].x, y: list[0].y, X: rm.X, Y: rm.Y, moved: g?.moved || false, hist: [] };
    else {
      const [a, b] = list;
      const mx = (a.x + b.x) / 2 - rc.left, my = (a.y + b.y) / 2 - rc.top;
      g = { mode: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, S: rm.S, u: (mx - rm.X) / rm.S, v: (my - rm.Y) / rm.S, moved: true };
      for (const id of pts.keys()) { try { inner.setPointerCapture(id); } catch { /* egal */ } }
    }
  };
  inner.addEventListener('pointerdown', (e) => {
    cancelAnimationFrame(glide);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size > 2) return;
    if (pts.size === 1) mapState.dragged = false;
    start();
  });
  inner.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.mode === 'pan') {
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.moved && Math.hypot(dx, dy) < 6) return;
      if (!g.moved) for (const id of pts.keys()) { try { inner.setPointerCapture(id); } catch { /* egal */ } } // erst beim Ziehen festhalten – Tippen bleibt Tippen
      g.moved = true; mapState.gesturing = true;
      rm.X = g.X + dx; rm.Y = g.Y + dy;
      g.hist.push([performance.now(), e.clientX, e.clientY]); if (g.hist.length > 5) g.hist.shift();
    } else {
      const [a, b] = [...pts.values()];
      const rc = wrap.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - rc.left, my = (a.y + b.y) / 2 - rc.top;
      mapState.gesturing = true;
      rm.S = Math.max(0.2, Math.min(6, g.S * (Math.hypot(a.x - b.x, a.y - b.y) / g.d)));
      rm.X = mx - rm.S * g.u; rm.Y = my - rm.S * g.v;
    }
    apply();
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    const was = g;
    if (pts.size) { start(); if (g) g.moved = true; return; } // von zwei auf einen Finger: nahtlos weiter
    g = null;
    if (!was || !was.moved) { mapState.gesturing = false; if (mapState.pendingDraw) { mapState.pendingDraw = false; drawRegionMap(); } return; }
    mapState.dragged = true;
    setTimeout(() => { mapState.dragged = false; }, 80);
    if (was.mode !== 'pan') { commit(); return; }
    // Schwung: aus den letzten Bewegungen weitergleiten
    const h = was.hist, now = performance.now();
    const first = h.find((q) => now - q[0] < 120) || h[h.length - 1];
    const last = h[h.length - 1];
    let vx = 0, vy = 0;
    if (first && last && last[0] > first[0]) { vx = (last[1] - first[1]) / (last[0] - first[0]); vy = (last[2] - first[2]) / (last[0] - first[0]); }
    if (Math.hypot(vx, vy) < 0.25) { commit(); return; }
    let t = performance.now();
    const step = (tn) => {
      const dt = Math.min(40, tn - t); t = tn;
      rm.X += vx * dt; rm.Y += vy * dt; apply();
      const k = Math.pow(0.94, dt / 16); vx *= k; vy *= k;
      if (Math.hypot(vx, vy) > 0.03) glide = requestAnimationFrame(step); else commit();
    };
    glide = requestAnimationFrame(step);
  };
  inner.addEventListener('pointerup', end);
  inner.addEventListener('pointercancel', end);
}

function hash2(x, y) { let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

async function drawRegionMap() {
  const wrap = $('#pkmap');
  if (!wrap) return;
  try { await loadRegion(); } catch { wrap.innerHTML = '<p class="hint map-off">Die Karte konnte nicht geladen werden – bist du online?</p>'; return; }
  if (!document.body.contains(wrap)) return;
  if (mapState.gesturing) { mapState.pendingDraw = true; return; } // nicht mitten im Wischen neu malen
  syncMapButtons();
  if (mapState.city) { wrap.style.height = ''; return drawCityMap(wrap); }
  // Sichtbarer Ausschnitt (view) + Rand rundherum: gemalt wird 3× so groß, damit Verschieben ohne Neuzeichnen klappt
  const cssW = Math.max(240, wrap.clientWidth || 320);
  const Wv = Math.floor(cssW / 2), Hv = Math.round(Wv * 1.25);
  const cpx = cssW / Wv; // CSS-Pixel pro Kartenpixel
  const view = regionBox(Wv / Hv);
  const dlo = (view[2] - view[0]) / Wv, dla = (view[3] - view[1]) / Hv;
  const SN = 6; // Raster für Bäume & Wellen – am Weltraster ausgerichtet, damit nichts springt
  const lo0 = Math.floor((view[0] - Wv * dlo) / (dlo * SN)) * dlo * SN;
  const la1 = Math.ceil((view[3] + Hv * dla) / (dla * SN)) * dla * SN;
  const W = Math.ceil((view[2] + Wv * dlo - lo0) / dlo), H = Math.ceil((la1 - (view[1] - Hv * dla)) / dla);
  const lo1 = lo0 + W * dlo, la0 = la1 - H * dla;
  const gxo = Math.round(lo0 / dlo), gyo = Math.round(-la1 / dla);
  const kx = Math.cos(((view[1] + view[3]) / 2) * Math.PI / 180);
  const sx = 1 / (dlo * kx), sy = 1 / dla;
  const P = (la, lo) => [(lo - lo0) / dlo, (la1 - la) / dla];
  const zoomDeg = view[3] - view[1]; // klein = nah
  const near = zoomDeg < 4;

  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  ctx.fillStyle = rgb(RM_PAL.sea); ctx.fillRect(0, 0, W, H);
  const path = (ring) => { ctx.beginPath(); ring.forEach(([lo, la], i) => { const [x, y] = P(la, lo); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); };
  // flaches Wasser an der Küste
  ctx.strokeStyle = rgb(RM_PAL.shallow); ctx.lineWidth = 4; ctx.lineJoin = 'round';
  for (const c of regionData.countries) for (const ring of c.r) { path(ring); ctx.stroke(); }
  for (const c of regionData.countries) {
    ctx.fillStyle = rgb(c.de ? RM_PAL.land : RM_PAL.foreign);
    for (const ring of c.r) { path(ring); ctx.fill(); }
  }
  // Grenzen
  ctx.lineWidth = 1;
  for (const c of regionData.countries) {
    ctx.strokeStyle = rgb(c.de ? RM_PAL.border : RM_PAL.fborder);
    for (const ring of c.r) { path(ring); ctx.stroke(); }
  }
  const base = ctx.getImageData(0, 0, W, H).data;
  const isLand = (x, y) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const i = (y * W + x) * 4;
    return base[i + 1] > base[i + 2] + 20; // grün statt blau
  };
  const px = (x, y, c) => { ctx.fillStyle = rgb(c); ctx.fillRect(Math.round(x), Math.round(y), 1, 1); };
  // Wellen im Meer
  for (let y = 0; y < H; y++) {
    const Y = y + gyo; if (((Y % 7) + 7) % 7 !== 2) continue;
    const off = (((Y * 3) % 11) - gxo) % 13;
    for (let x = ((off % 13) + 13) % 13; x < W; x += 13) {
      if (!isLand(x, y) && !isLand(x + 3, y) && !isLand(x, y + 3) && hash2(x + gxo, Y) < .55) { ctx.fillStyle = rgb(RM_PAL.wave); ctx.fillRect(x, y, 3, 1); }
    }
  }
  // Orte im Ausschnitt
  const cityMin = zoomDeg >= 6 ? 150000 : zoomDeg >= 3 ? 60000 : 25000;
  const townMin = zoomDeg >= 6 ? 30000 : zoomDeg >= 3 ? 10000 : zoomDeg >= 1.5 ? 5000 : 3000;
  const vis = regionData.places.filter(([, la, lo, pop]) => pop >= townMin && la > la0 && la < la1 && lo > lo0 && lo < lo1)
    .map(([name, la, lo, pop]) => { const [x, y] = P(la, lo); return { name, la, lo, pop, x, y, big: pop >= cityMin }; });
  const nearCity = (x, y, d) => vis.some((c) => c.big && Math.abs(c.x - x) < d && Math.abs(c.y - y) < d);
  // Wälder & Berge (Sprites wie auf der Spielkarte)
  const terr = (la, lo) => {
    for (const [tla, tlo, rad, kind] of RM_TERRAIN) {
      const d = Math.hypot((la - tla), (lo - tlo) * kx);
      if (d < rad) return kind;
    }
    return la < 47.75 && lo > 9.5 && lo < 13.1 ? 'alps' : null;
  };
  const tree = (x, y) => { px(x, y, RM_PAL.tree); px(x - 1, y + 1, RM_PAL.tree); px(x, y + 1, RM_PAL.tree); px(x + 1, y + 1, RM_PAL.tree); px(x - 1, y + 2, RM_PAL.tree); px(x, y + 2, RM_PAL.tree); px(x + 1, y + 2, RM_PAL.tree); px(x, y + 3, RM_PAL.trunk); };
  const mountain = (x, y, snow) => {
    for (let r = 0; r < 5; r++) for (let c = -r; c <= r; c++) px(x + c, y + r, c === -r || c === r || r === 4 ? RM_PAL.mountD : c < 0 ? RM_PAL.mount : RM_PAL.mountD);
    if (snow) { px(x, y, RM_PAL.snow); px(x - 1, y + 1, RM_PAL.snow); px(x, y + 1, RM_PAL.snow); }
    for (let r = 1; r < 4; r++) px(x - r + 1, y + r, RM_PAL.mount);
  };
  const step = 6;
  for (let gy = 0; gy < H; gy += step) for (let gx = 0; gx < W; gx += step) {
    const jx = gx + Math.floor(hash2((gx + gxo) * 7 + 1, gy + gyo) * 4), jy = gy + Math.floor(hash2(gx + gxo, (gy + gyo) * 5 + 3) * 4);
    if (!isLand(jx, jy) || !isLand(jx, jy + 4) || !isLand(jx - 3, jy) || !isLand(jx + 3, jy + 4) || nearCity(jx, jy, 5)) continue;
    const la = la1 - jy / sy, lo = lo0 + jx / sx / kx;
    const kind = terr(la, lo);
    const r = hash2(Math.round(lo * 40), Math.round(la * 40));
    if (kind === 'alps' && r < .8) mountain(jx, jy, true);
    else if (kind === 'hill' && r < .55) mountain(jx, jy, false);
    else if ((kind === 'forest' || kind === 'hill') && r < .8) tree(jx, jy);
    else if (!kind && r < .09) tree(jx, jy);
  }
  // Autobahnen als eckige Routen wie auf der Spielkarte
  const byName = new Map();
  for (const pl of regionData.places) if (!byName.has(pl[0])) byName.set(pl[0], pl);
  const rw = zoomDeg >= 6 ? 1 : 2;
  const MAIN_AB = /^A(1|2|3|4|5|6|7|8|9|215|24|20|14|13|11)$/;
  // Eckigen Weg wählen, der möglichst über Land führt (nicht quer übers Wasser)
  const wet = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : isLand(x, y) ? 0 : 1);
  const wetLen = (pts) => {
    let n = 0;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      for (let k = 0; k <= steps; k++) n += wet(ax + ((bx - ax) * k) / (steps || 1), ay + ((by - ay) * k) / (steps || 1));
    }
    return n;
  };
  const landPath = (a, b, flip) => {
    const [ax, ay] = a, [bx, by] = b;
    const cands = [flip ? [a, [ax, by], b] : [a, [bx, ay], b], flip ? [a, [bx, ay], b] : [a, [ax, by], b]];
    for (const t of [0.25, 0.5, 0.75]) {
      const mx = Math.round(ax + (bx - ax) * t), my = Math.round(ay + (by - ay) * t);
      cands.push([a, [mx, ay], [mx, by], b], [a, [ax, my], [bx, my], b]);
    }
    // nichts passt? Dann auch Umwege leicht außerhalb des Rechtecks probieren
    let best = cands[0], bw = wetLen(best);
    for (const c of cands.slice(1)) { if (!bw) break; const w = wetLen(c); if (w < bw) { best = c; bw = w; } }
    if (bw) {
      const span = Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 0.4 + 4;
      for (const d of [span / 2, span]) {
        for (const vx of [Math.max(ax, bx) + d, Math.min(ax, bx) - d].map(Math.round)) {
          const c = [a, [vx, ay], [vx, by], b]; const w = wetLen(c); if (w < bw) { best = c; bw = w; }
        }
        for (const hy of [Math.max(ay, by) + d, Math.min(ay, by) - d].map(Math.round)) {
          const c = [a, [ax, hy], [bx, hy], b]; const w = wetLen(c); if (w < bw) { best = c; bw = w; }
        }
      }
    }
    return best;
  };
  const routes = [];
  for (const [num, ...chain] of RM_AUTOBAHN) {
    if (zoomDeg >= 6 && !MAIN_AB.test(num)) continue;
    const pts = chain.map((n) => byName.get(n)).filter(Boolean).map((pl) => P(pl[1], pl[2]).map(Math.round));
    for (let i = 1; i < pts.length; i++) routes.push(landPath(pts[i - 1], pts[i], i % 2 === 0));
  }
  for (const pass of [[RM_PAL.cityD, rw + 2], [RM_PAL.route, rw]]) {
    ctx.strokeStyle = rgb(pass[0]); ctx.lineWidth = pass[1]; ctx.lineCap = 'square'; ctx.lineJoin = 'miter';
    const o = ctx.lineWidth % 2 ? 0.5 : 0; // ungerade Breiten auf Pixelmitte → scharfe Linien
    for (const r of routes) {
      ctx.beginPath(); ctx.moveTo(r[0][0] + o, r[0][1] + o);
      for (const q of r.slice(1)) ctx.lineTo(q[0] + o, q[1] + o);
      ctx.stroke();
    }
  }
  // Städte (rote Kästen) und Orte (blaue Punkte)
  for (const c of vis) {
    const x = Math.round(c.x), y = Math.round(c.y);
    if (c.big) {
      const s = c.pop >= 500000 ? 3 : c.pop >= 100000 ? 2 : 1;
      ctx.fillStyle = rgb(RM_PAL.cityD); ctx.fillRect(x - s - 1, y - s - 1, s * 2 + 3, s * 2 + 3);
      ctx.fillStyle = rgb(RM_PAL.city); ctx.fillRect(x - s, y - s, s * 2 + 1, s * 2 + 1);
      px(x - s, y - s, RM_PAL.white);
    } else if (isLand(x, y)) {
      ctx.fillStyle = rgb(RM_PAL.town); ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }
  // Auf die Spielpalette einrasten → klare Pixel ohne Kantenglättung
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  const snap = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    let best = snap.get(k);
    if (!best) {
      let bd = Infinity;
      for (const c of RM_COLORS) { const e = (d[i] - c[0]) ** 2 + (d[i + 1] - c[1]) ** 2 + (d[i + 2] - c[2]) ** 2; if (e < bd) { bd = e; best = c; } }
      snap.set(k, best);
    }
    d[i] = best[0]; d[i + 1] = best[1]; d[i + 2] = best[2]; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  // Overlay: Namen, Zuhause, Trainer, Route zwischen euch
  const pct = (la, lo) => { const [x, y] = P(la, lo); return [(x / W) * 100, (y / H) * 100]; };
  const people = mapPeople();
  const r = state.reunion || REUNION_DEFAULT;
  const labelMin = zoomDeg >= 6 ? 250000 : zoomDeg >= 3 ? 50000 : 10000;
  const placed = [];
  const labels = vis.filter((c) => c.pop >= labelMin).filter((c) => {
    const w = c.name.length * 3.4 + 4, box = [c.x - w / 2, c.y - 12, c.x + w / 2, c.y - 4];
    if (placed.some((q) => !(box[2] < q[0] || box[0] > q[2] || box[3] < q[1] || box[1] > q[3]))) return false;
    placed.push(box); return true;
  }).slice(0, 90);
  let lineSvg = '', dist = '';
  const trav = reunionTraveler();
  const travP = people.find((p) => trav && p.u.id === trav.id) || people[0];
  const other = people.find((p) => p !== travP);
  const a = travP?.pos, b = other?.pos || (r.homeLat != null ? [r.homeLat, r.homeLng] : null);
  if (a && b) {
    const [ax, ay] = P(a[0], a[1]), [bx, by] = P(b[0], b[1]);
    lineSvg = `<svg class="rm-line" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" /></svg>`;
    dist = `${fmtKm(haversineKm(a, b))} ${other ? 'zwischen euch' : 'bis nach Hause'}`;
  }
  wrap.innerHTML = '<div class="rm-inner"></div><div class="rm-ctrl"><button type="button" data-z="in" aria-label="Näher">＋</button><button type="button" data-z="out" aria-label="Weiter weg">−</button><button type="button" data-z="me" aria-label="Auf uns zentrieren">⌖</button><button type="button" data-z="all" aria-label="Ganz Deutschland">🗺️</button></div>';
  const inner = wrap.firstChild;
  wrap.style.height = `${Hv * cpx}px`;
  inner.style.width = `${W * cpx}px`; inner.style.height = `${H * cpx}px`;
  const rm = mapState.rm = { lo0, la1, dlo, dla, cpx, Wv, Hv, W, H, S: 1,
    X: -((view[0] - lo0) / dlo) * cpx, Y: -((la1 - view[3]) / dla) * cpx };
  inner.style.transform = `translate3d(${rm.X}px, ${rm.Y}px, 0) scale(1)`;
  cv.className = 'rm-canvas';
  inner.append(cv);
  inner.insertAdjacentHTML('beforeend', `${lineSvg}
    ${labels.map((c) => { const [x, y] = pct(c.la, c.lo); return `<span class="rm-label" style="left:${x}%;top:${y}%">${esc(c.name)}</span>`; }).join('')}
    ${r.homeLat != null ? (() => { const [x, y] = pct(r.homeLat, r.homeLng); return `<span class="rm-home" style="left:${x}%;top:${y}%" title="Zuhause">🏠</span>`; })() : ''}
    ${people.map((p) => {
      const [x, y] = pct(p.pos[0], p.pos[1]);
      const src = figureSrc(p.u, 'head') || figureSrc(p.u);
      const where = placeNear(p.pos);
      return `<span class="rm-trainer tap${p.live ? ' live' : ''}" style="left:${x}%;top:${y}%" data-enter="${p.pos[0]},${p.pos[1]}" role="button" tabindex="0" aria-label="${esc(p.u.firstName)}: in die Stadt gehen">
        ${src ? `<img src="${esc(src)}" alt="">` : '<i class="pk-dot"></i>'}
        <b>${esc(p.u.firstName)}${where ? ` · ${esc(where.label)}` : ''}</b><small>${p.live ? 'jetzt' : esc(relative(p.at))}</small></span>`;
    }).join('')}`);
  wrap.insertAdjacentHTML('beforeend', '<span class="rm-credit">Natural Earth · GeoNames</span>');
  cv.onclick = (e) => {
    if (mapState.dragged) return;
    const rc = cv.getBoundingClientRect();
    const la = la1 - ((e.clientY - rc.top) / rc.height) * (la1 - la0);
    const lo = lo0 + ((e.clientX - rc.left) / rc.width) * (lo1 - lo0);
    const pl = placeNear([la, lo]);
    if (!pl) return;
    // in den Ort hineingehen – Mittelpunkt ist der Ort selbst
    const hit = regionData.places.find((x) => x[0] === pl.name);
    enterCity(hit ? [hit[1], hit[2]] : [la, lo], pl.name);
  };
  wrap.querySelectorAll('[data-enter]').forEach((el) => {
    const go = () => { const pos = el.dataset.enter.split(',').map(Number); enterCity(pos, placeNear(pos)?.name || 'Stadt'); };
    el.addEventListener('click', () => { if (!mapState.dragged) go(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
  bindMapGestures(wrap, inner, rm);
  updateDistBox();
}
function syncMapButtons() {
  const vb = $('#map-view');
  if (vb) vb.textContent = mapState.city ? '🗺️ Zurück zur Karte' : '🏙️ In die Stadt';
  const h = $('#map-hint-tap'); if (h) h.textContent = mapState.city ? 'Straßen: © OpenStreetMap-Mitwirkende' : 'Tipp: Tippe auf eine Stadt oder einen Trainer, um hineinzugehen.';
}
function enterCityAuto() {
  const people = mapPeople();
  const me = people.find((p) => p.live) || people.find((p) => p.u.id === state.me?.id);
  const others = people.filter((p) => p !== me);
  const near = me && others.find((o) => haversineKm(me.pos, o.pos) < 25);
  const target = near ? [(me.pos[0] + near.pos[0]) / 2, (me.pos[1] + near.pos[1]) / 2] : (me || people[0])?.pos;
  if (!target) { toast('Tippe erst auf ⌖ oder teile deinen Standort (⚙️).'); return; }
  enterCity(target, placeNear(target)?.name || 'Stadt');
}
const drawMapMarkers = () => drawRegionMap();

/* ---- Stadtansicht: in eine Stadt „hineingehen“ ------------------------
 * Straßen, Wasser, Parks & Co. kommen live von OpenStreetMap (Overpass-API)
 * und werden im Stil einer Pokémon-Stadtkarte selbst gemalt. */
const CITY_PAL = {
  sea: [56, 184, 216], wave: [143, 224, 240], grass: [152, 216, 112], park: [112, 192, 80],
  res: [232, 220, 184], shop: [240, 204, 168], ind: [200, 196, 212], sand: [240, 224, 160],
  road1: [248, 184, 88], edge: [150, 124, 84], road2: [252, 250, 242], road3: [210, 196, 160],
  rail: [96, 96, 110], tree: [46, 128, 64], trunk: [92, 70, 40], roofR: [216, 72, 64], roofB: [72, 112, 216],
  wall: [250, 250, 250], dark: [60, 60, 70],
};
const CITY_COLORS = Object.values(CITY_PAL);
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

function cityBox(aspect) {
  const c = mapState.city;
  const ppl = mapPeople().map((p) => p.pos).filter((p) => haversineKm(p, c.center) < 20);
  const pts = ppl.length ? [...ppl, c.center] : [c.center];
  let la0 = Math.min(...pts.map((p) => p[0])), la1 = Math.max(...pts.map((p) => p[0]));
  let lo0 = Math.min(...pts.map((p) => p[1])), lo1 = Math.max(...pts.map((p) => p[1]));
  const kx = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  let h = Math.min(0.14, Math.max(0.028, (la1 - la0) * 1.5)), w = Math.max(h * aspect / kx, (lo1 - lo0) * 1.4);
  h = Math.max(h, w * kx / aspect);
  const cla = (la0 + la1) / 2, clo = (lo0 + lo1) / 2;
  return [clo - w / 2, cla - h / 2, clo + w / 2, cla + h / 2];
}

/** Teilstücke (z. B. Außenränder eines Sees) zu geschlossenen Ringen zusammensetzen */
function joinRings(parts) {
  const same = (a, b) => a.lat === b.lat && a.lon === b.lon;
  const left = parts.map((p) => p.slice());
  const rings = [];
  while (left.length) {
    let ring = left.shift();
    let grown = true;
    while (grown && !same(ring[0], ring[ring.length - 1])) {
      grown = false;
      for (let i = 0; i < left.length; i++) {
        const p = left[i], end = ring[ring.length - 1];
        if (same(end, p[0])) ring = ring.concat(p.slice(1));
        else if (same(end, p[p.length - 1])) ring = ring.concat(p.slice(0, -1).reverse());
        else if (same(ring[0], p[p.length - 1])) ring = p.concat(ring.slice(1));
        else if (same(ring[0], p[0])) ring = p.slice().reverse().concat(ring.slice(1));
        else continue;
        left.splice(i, 1); grown = true; break;
      }
    }
    rings.push(ring);
  }
  return rings;
}

async function fetchCityData(box) {
  const [w, s, e, n] = box.map((v) => Math.round(v * 1000) / 1000);
  const key = `familie.city2:${s},${w},${n},${e}`;
  try { const hit = JSON.parse(localStorage.getItem(key) || 'null'); if (hit && Date.now() - hit.t < 7 * 864e5) return hit.d; } catch { /* egal */ }
  const big = n - s > 0.06; // großer Ausschnitt → nur wichtige Straßen
  // Fuß- und Radwege lassen wir weg: macht die Karte unruhig und die Daten riesig
  const hw = big ? 'motorway|trunk|primary|secondary|tertiary' : 'motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|pedestrian';
  const bb = `(${s},${w},${n},${e})`;
  const q = `[out:json][timeout:25][maxsize:33554432];(
    way["highway"~"^(${hw})$"]${bb};
    way["natural"~"^(water|wood|coastline|beach)$"]${bb}; relation["natural"~"^(water|wood)$"]${bb}; relation["landuse"="forest"]${bb};
    way["waterway"~"^(river|canal|stream|riverbank)$"]${bb};
    way["leisure"~"^(park|garden|pitch|playground)$"]${bb};
    way["landuse"~"^(forest|grass|meadow|cemetery|recreation_ground|village_green|residential|commercial|retail|industrial|reservoir)$"]${bb};
    way["railway"="rail"]${bb};
  );out geom qt;`;
  let json = null;
  for (let attempt = 0; attempt < 3 && !json; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2500 * attempt)); // Server überlastet → kurz warten
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 35000);
    try {
      const res = await fetch(OVERPASS_URL, { method: 'POST', body: new URLSearchParams({ data: q }), signal: ctl.signal });
      if (res.ok) json = await res.json();
      else if (![429, 502, 503, 504].includes(res.status)) break;
    } catch { /* Zeitüberschreitung oder offline → nochmal */ } finally { clearTimeout(timer); }
  }
  if (!json) throw new Error('Die Stadtdaten sind gerade nicht erreichbar');
  // kompakt speichern: [Art, [[lat, lon], …]]
  const MAJOR = /^(motorway|trunk|primary|secondary)$/, MID = /^(tertiary|residential|unclassified|living_street)$/;
  const items = [];
  const add = (kind, geom) => { if (geom && geom.length > 1) items.push([kind, geom.map((g) => [Math.round(g.lat * 1e5) / 1e5, Math.round(g.lon * 1e5) / 1e5])]); };
  for (const el of json.elements || []) {
    const t = el.tags || {};
    let kind = null;
    if (t.highway) kind = MAJOR.test(t.highway) ? 'road1' : MID.test(t.highway) ? 'road2' : 'road3';
    else if (t.railway) kind = 'rail';
    else if (t.natural === 'coastline') kind = 'coast';
    else if (t.natural === 'water' || t.landuse === 'reservoir' || t.waterway === 'riverbank') kind = 'water';
    else if (t.waterway) kind = t.waterway === 'stream' ? 'stream' : 'river';
    else if (t.natural === 'beach') kind = 'sand';
    else if (t.natural === 'wood' || t.landuse === 'forest') kind = 'forest';
    else if (t.leisure || /grass|meadow|cemetery|recreation_ground|village_green/.test(t.landuse || '')) kind = 'park';
    else if (t.landuse === 'residential') kind = 'res';
    else if (t.landuse === 'commercial' || t.landuse === 'retail') kind = 'shop';
    else if (t.landuse === 'industrial') kind = 'ind';
    if (!kind) continue;
    if (el.type === 'relation') joinRings((el.members || []).filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry)).forEach((g) => add(kind, g));
    else add(kind, el.geometry);
  }
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('familie.city')) localStorage.removeItem(k); // nur die letzte Stadt merken
    localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: items }));
  } catch { /* zu groß oder privat */ }
  return items;
}

async function drawCityMap(wrap) {
  const cssW = Math.max(240, wrap.clientWidth || 320);
  const W = Math.floor(cssW / 2), H = Math.round(W * 1.25);
  const box = cityBox(W / H);
  const [lo0, la0, lo1, la1] = box;
  const token = (mapState.cityToken = (mapState.cityToken || 0) + 1);
  if (!wrap.querySelector('.rm-canvas')) wrap.innerHTML = '<p class="hint map-off">Du betrittst die Stadt …</p>';
  let items;
  try { items = await fetchCityData(box); } catch (e) {
    if (token !== mapState.cityToken) return;
    wrap.innerHTML = `<p class="hint map-off">${esc(e.message)} – versuch es gleich nochmal.</p><button type="button" class="btn small city-back-inline" id="city-back2">🗺️ Zurück zur Karte</button>`;
    $('#city-back2', wrap).onclick = leaveCity;
    return;
  }
  if (token !== mapState.cityToken || !document.body.contains(wrap)) return;
  const kx = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  const sx = W / ((lo1 - lo0) * kx), sy = H / (la1 - la0);
  const P = (la, lo) => [(lo - lo0) * kx * sx, (la1 - la) * sy];
  const mPerPx = ((la1 - la0) * 111320) / H;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  // Grund: Wiese. Das Meer kommt aus der Küstenlinie von OpenStreetMap (genauer als die Übersichtskarte)
  ctx.fillStyle = rgb(CITY_PAL.grass); ctx.fillRect(0, 0, W, H);
  const sea = citySeaMask(items, P, W, H);
  const poly = (g) => { ctx.beginPath(); g.forEach(([la, lo], i) => { const [x, y] = P(la, lo); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); };
  const fill = (kinds, color) => { ctx.fillStyle = rgb(color); for (const [k, g] of items) if (kinds.includes(k)) { poly(g); ctx.closePath(); ctx.fill(); } };
  const line = (kind, color, width) => { ctx.strokeStyle = rgb(color); ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; for (const [k, g] of items) if (k === kind) { poly(g); ctx.stroke(); } };
  fill(['res'], CITY_PAL.res); fill(['shop'], CITY_PAL.shop); fill(['ind'], CITY_PAL.ind);
  fill(['park', 'forest'], CITY_PAL.park); fill(['sand'], CITY_PAL.sand);
  if (sea) {
    const img0 = ctx.getImageData(0, 0, W, H);
    for (let i = 0; i < sea.length; i++) if (sea[i]) { img0.data[i * 4] = CITY_PAL.sea[0]; img0.data[i * 4 + 1] = CITY_PAL.sea[1]; img0.data[i * 4 + 2] = CITY_PAL.sea[2]; }
    ctx.putImageData(img0, 0, 0);
  }
  fill(['water'], CITY_PAL.sea);
  const px1 = Math.max(1, Math.round(12 / mPerPx));
  line('coast', CITY_PAL.sand, 2);
  line('river', CITY_PAL.sea, Math.max(2, px1 * 2)); line('stream', CITY_PAL.sea, 1);
  // Bahn: dunkle Linie
  line('rail', CITY_PAL.rail, 1);
  // Straßen: kleine zuerst, dann große mit Rand
  line('road3', CITY_PAL.road3, 1);
  line('road2', CITY_PAL.edge, Math.max(3, px1 + 2)); line('road2', CITY_PAL.road2, Math.max(1, px1));
  line('road1', CITY_PAL.edge, Math.max(4, px1 * 2 + 2)); line('road1', CITY_PAL.road1, Math.max(2, px1 * 2));
  const base = ctx.getImageData(0, 0, W, H).data;
  const at = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return null; const i = (y * W + x) * 4; return [base[i], base[i + 1], base[i + 2]]; };
  const same = (a, c) => a && Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) + Math.abs(a[2] - c[2]) < 30;
  const areaIs = (x, y, w, h, c) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (!same(at(xx, yy), c)) return false; return true; };
  const px = (x, y, c) => { ctx.fillStyle = rgb(c); ctx.fillRect(x, y, 1, 1); };
  // Häuser (rote Dächer) in Wohngebieten, blaue Dächer bei Geschäften; Bäume in Parks; Wellen im Wasser
  const house = (x, y, roof) => {
    for (let c = 0; c < 6; c++) { px(x + c, y + 1, roof); px(x + c, y + 2, roof); }
    for (let c = 1; c < 5; c++) px(x + c, y, roof);
    for (let c = 0; c < 6; c++) { px(x + c, y + 3, CITY_PAL.wall); px(x + c, y + 4, CITY_PAL.wall); }
    px(x + 2, y + 4, CITY_PAL.dark); px(x + 4, y + 3, CITY_PAL.roofB);
  };
  const tree = (x, y) => { [[0, 0], [-1, 1], [0, 1], [1, 1], [-1, 2], [0, 2], [1, 2]].forEach(([dx, dy]) => px(x + dx, y + dy, CITY_PAL.tree)); px(x, y + 3, CITY_PAL.trunk); };
  const seed = (x, y) => hash2(x + Math.round(lo0 * 3000), y + Math.round(la0 * 3000));
  for (let y = 1; y < H - 6; y += 8) for (let x = 1; x < W - 7; x += 8) {
    const r = seed(x, y);
    if (areaIs(x, y, 7, 6, CITY_PAL.res) && r < .75) house(x, y, CITY_PAL.roofR);
    else if (areaIs(x, y, 7, 6, CITY_PAL.shop) && r < .7) house(x, y, CITY_PAL.roofB);
    else if (areaIs(x - 1, y, 3, 4, CITY_PAL.park) && r < .6) tree(x, y);
    else if (areaIs(x, y, 4, 1, CITY_PAL.sea) && r < .4) { ctx.fillStyle = rgb(CITY_PAL.wave); ctx.fillRect(x, y, 3, 1); }
  }
  // Palette einrasten
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let best = CITY_COLORS[0], bd = Infinity;
    for (const c of CITY_COLORS) { const e = (d[i] - c[0]) ** 2 + (d[i + 1] - c[1]) ** 2 + (d[i + 2] - c[2]) ** 2; if (e < bd) { bd = e; best = c; } }
    d[i] = best[0]; d[i + 1] = best[1]; d[i + 2] = best[2]; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  // Overlay
  const pct = (la, lo) => { const [x, y] = P(la, lo); return [(x / W) * 100, (y / H) * 100]; };
  const people = mapPeople().filter((p) => p.pos[0] > la0 && p.pos[0] < la1 && p.pos[1] > lo0 && p.pos[1] < lo1);
  const r = state.reunion || REUNION_DEFAULT;
  let lineSvg = '';
  if (people.length > 1) {
    const [ax, ay] = P(...people[0].pos), [bx, by] = P(...people[1].pos);
    lineSvg = `<svg class="rm-line" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" /></svg>`;
  }
  const barM = [100, 200, 500, 1000, 2000, 5000].find((m) => m / mPerPx > W * .18) || 5000;
  wrap.innerHTML = '';
  cv.className = 'rm-canvas';
  wrap.append(cv);
  const home = r.homeLat != null && r.homeLat > la0 && r.homeLat < la1 && r.homeLng > lo0 && r.homeLng < lo1;
  wrap.insertAdjacentHTML('beforeend', `${lineSvg}
    <span class="city-sign">🏙️ ${esc(mapState.city.name)}</span>
    ${home ? (() => { const [x, y] = pct(r.homeLat, r.homeLng); return `<span class="rm-home" style="left:${x}%;top:${y}%" title="Zuhause">🏠</span>`; })() : ''}
    ${people.map((p) => { const [x, y] = pct(p.pos[0], p.pos[1]); const src = figureSrc(p.u, 'head') || figureSrc(p.u);
      return `<span class="rm-trainer${p.live ? ' live' : ''}" style="left:${x}%;top:${y}%">${src ? `<img src="${esc(src)}" alt="">` : '<i class="pk-dot"></i>'}<b>${esc(p.u.firstName)}</b><small>${p.live ? 'jetzt' : esc(relative(p.at))}</small></span>`; }).join('')}
    <span class="city-scale"><i style="width:${(barM / mPerPx / W) * 100}%"></i>${barM >= 1000 ? barM / 1000 + ' km' : barM + ' m'}</span>
    <span class="rm-credit">© OpenStreetMap-Mitwirkende</span>`);
  updateDistBox();
}

/** Meer-Pixel: Küstenlinien als Mauer zeichnen, dann jede Fläche einfärben, die rechts der Küste liegt
 *  (in OSM liegt das Wasser immer rechts der Küstenlinie). Ohne Küste im Ausschnitt → kein Meer. */
function citySeaMask(items, P, W, H) {
  const coasts = items.filter(([k]) => k === 'coast').map(([, g]) => g.map(([la, lo]) => P(la, lo)));
  if (!coasts.length) return null;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
  c.strokeStyle = '#000'; c.lineWidth = 2; c.lineJoin = 'round'; c.lineCap = 'round';
  for (const g of coasts) { c.beginPath(); g.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); }
  const d = c.getImageData(0, 0, W, H).data;
  const wall = new Uint8Array(W * H);
  for (let i = 0; i < wall.length; i++) wall[i] = d[i * 4] < 128 ? 1 : 0;
  // Flächen zwischen den Küstenlinien nummerieren
  const comp = new Int32Array(W * H).fill(-1);
  let n = 0;
  const stack = [];
  for (let i = 0; i < wall.length; i++) {
    if (wall[i] || comp[i] >= 0) continue;
    comp[i] = n; stack.push(i);
    while (stack.length) {
      const j = stack.pop(), x = j % W, y = (j - x) / W;
      for (const k of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, y > 0 ? j - W : -1, y < H - 1 ? j + W : -1]) {
        if (k >= 0 && !wall[k] && comp[k] < 0) { comp[k] = n; stack.push(k); }
      }
    }
    n++;
  }
  // Abstimmen: Punkte rechts der Küste zählen für Wasser, links für Land
  const vote = new Float64Array(n);
  for (const g of coasts) for (let i = 1; i < g.length; i++) {
    const [ax, ay] = g[i - 1], [bx, by] = g[i];
    const len = Math.hypot(bx - ax, by - ay); if (len < 0.5) continue;
    const nx = -(by - ay) / len, ny = (bx - ax) / len; // rechts der Fahrtrichtung (Bildschirm: y nach unten) = Wasserseite
    for (let t = 0.5; t < len; t += 2) {
      const mx = ax + ((bx - ax) * t) / len, my = ay + ((by - ay) * t) / len;
      for (const [side, w] of [[1, 1], [-1, -1]]) { // +1 → rechts = Wasser, −1 → links = Land
        const x = Math.round(mx + nx * side * 3), y = Math.round(my + ny * side * 3);
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const k = comp[y * W + x]; if (k >= 0) vote[k] += w;
      }
    }
  }
  const sea = new Uint8Array(W * H);
  for (let i = 0; i < sea.length; i++) {
    if (comp[i] >= 0) sea[i] = vote[comp[i]] > 0 ? 1 : 0;
    else { // Mauer-Pixel: wie der Nachbar
      const x = i % W; sea[i] = (x > 0 && comp[i - 1] >= 0 && vote[comp[i - 1]] > 0) ? 1 : 0;
    }
  }
  return sea;
}

function enterCity(center, name) {
  mapState.city = { center, name };
  drawRegionMap();
  $('#pkmap')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function leaveCity() { mapState.city = null; drawRegionMap(); }

/* ---- Entfernung & Galileo-Umrechnung ---- */
function distancePair() {
  const people = mapPeople();
  const trav = reunionTraveler();
  const a = people.find((p) => trav && p.u.id === trav.id) || people[0];
  const b = people.find((p) => p !== a);
  if (a && b) return { a: a.u.firstName, b: b.u.firstName, km: haversineKm(a.pos, b.pos) };
  const r = state.reunion || REUNION_DEFAULT;
  if (a && r.homeLat != null) return { a: a.u.firstName, b: 'Zuhause', km: haversineKm(a.pos, [r.homeLat, r.homeLng]) };
  return null;
}
function updateDistBox() {
  const el = $('#dist-box');
  if (!el) return;
  const d = distancePair();
  el.hidden = !d;
  if (!d) return;
  el.querySelector('[data-dist-text]').innerHTML = `📏 <b>${esc(d.a)}</b> ↔ <b>${esc(d.b)}</b>: <span class="dist-km">${fmtKm(d.km)}</span>${d.km < 0.05 ? ' – ihr seid zusammen! 💞' : ''}`;
}

const GALILEO_UNITS = [
  ['⚽', 'Fußballfelder', 105], ['⚡', 'Pikachus hintereinander', 0.4], ['🐋', 'Wailord-Längen', 14.5], ['🪨', 'Onix-Längen', 8.8],
  ['🐉', 'Garados-Längen', 6.5], ['😴', 'liegende Relaxos', 2.1], ['🚌', 'Linienbusse', 12], ['🍌', 'Bananen', 0.18],
  ['👣', 'Schritte', 0.75], ['🗼', 'Eiffeltürme', 330], ['⛰️', 'Zugspitzen übereinander', 2962], ['🏃', 'Marathons', 42195],
];
function galileoNum(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',') + ' Mio.';
  if (n >= 100) return Math.round(n).toLocaleString('de-DE');
  if (n >= 1) return n.toFixed(1).replace('.', ',').replace(',0', '');
  return n.toFixed(2).replace('.', ',');
}
function openGalileo() {
  const d = distancePair();
  if (!d) return;
  const m = d.km * 1000;
  const hrs = (kmh) => { const h = d.km / kmh; return h < 1 ? `${Math.max(1, Math.round(h * 60))} Min` : `${galileoNum(h)} Std`; };
  openModal(`<div class="modal-head galileo-head">
      <div class="gal-title"><span class="gal-ico" aria-hidden="true">🧮</span><div><h2>Galileo</h2><small>Der Entfernungs-Rechner</small></div></div>
      <button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="gal-hero"><span class="gal-name">${esc(d.a)}</span><span class="gal-km">${fmtKm(d.km)}</span><span class="gal-name">${esc(d.b)}</span></div>
    <p class="galileo-lead">Das sind ungefähr …</p>
    <div class="galileo-list">${GALILEO_UNITS.map(([ic, name, len]) => `<div class="gl-row"><span>${ic}</span><b>${galileoNum(m / len)}</b><small>${esc(name)}</small></div>`).join('')}
      <div class="gl-row"><span>🚶</span><b>${hrs(5)}</b><small>zu Fuß</small></div>
      <div class="gl-row"><span>🚲</span><b>${hrs(18)}</b><small>mit dem Rad</small></div>
      <div class="gl-row"><span>🔥</span><b>${hrs(250)}</b><small>auf Glurak fliegend</small></div>
    </div>
    <p class="hint">Luftlinie. Alle Angaben ohne Gewähr – aber mit Liebe gerechnet.</p>
    <div class="modal-actions"><button type="button" class="btn primary" data-close>Wahnsinn!</button></div>`);
}


function geoError(err) {
  const msg = err && err.code === 1
    ? 'Kein Zugriff auf den Standort. iPhone: Einstellungen → Datenschutz → Ortungsdienste → Safari-Websites bzw. die App erlauben.'
    : 'Standort gerade nicht verfügbar.';
  toast(msg);
}

function locateMe(center = false) {
  if (!navigator.geolocation) { toast('Dieses Gerät kann keinen Standort liefern.'); return Promise.resolve(null); }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition((pos) => {
      onPosition(pos);
      if (center) { mapState.view = 'nah'; drawRegionMap(); }
      resolve(mapState.myPos);
    }, (e) => { geoError(e); resolve(null); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  });
}

function onPosition(pos) {
  mapState.myPos = [pos.coords.latitude, pos.coords.longitude];
  drawMapMarkers();
  if (locShareOn()) sendLocation(pos);
}

async function sendLocation(pos) {
  const now = Date.now();
  const p = [pos.coords.latitude, pos.coords.longitude];
  const moved = mapState.lastPos ? haversineKm(mapState.lastPos, p) * 1000 : Infinity;
  if (now - mapState.lastSent < 60000 && moved < 150) return; // höchstens einmal pro Minute, außer bei größerer Bewegung
  mapState.lastSent = now; mapState.lastPos = p;
  // auf ca. 100 m gerundet – genug für die Stadtansicht, keine Hausnummer
  const { error } = await sb.from('user_locations').upsert({ user_id: state.me.id, lat: Math.round(p[0] * 1000) / 1000, lng: Math.round(p[1] * 1000) / 1000,
    accuracy: Math.max(100, Math.round(pos.coords.accuracy || 0)), updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) toast(error.message);
}

function startLocWatch() {
  if (mapState.watch != null || !navigator.geolocation) return;
  mapState.watch = navigator.geolocation.watchPosition(onPosition, (e) => {
    if (e && e.code === 1) stopLocWatch(); // kein Zugriff: nicht dauernd nachfragen
    if (state.tab === 'karte') geoError(e);
  }, { enableHighAccuracy: true, maximumAge: 60000, timeout: 60000 });
}
/** Ist Teilen an, wird der Standort gesendet, solange die App offen ist – egal in welchem Bereich. */
function syncLocWatch() {
  if (state.me && mapEnabled() && locShareOn() && document.visibilityState !== 'hidden') startLocWatch();
  else stopLocWatch();
}
function stopLocWatch() {
  if (mapState.watch != null) { navigator.geolocation.clearWatch(mapState.watch); mapState.watch = null; }
}

async function toggleLocShare() {
  if (locShareOn()) {
    lsSet('familie.locShare', false);
    stopLocWatch();
    await sb.from('user_locations').delete().eq('user_id', state.me.id);
    state.locations = state.locations.filter((l) => l.user_id !== state.me.id);
    toast('Standort wird nicht mehr geteilt – gespeicherter Punkt gelöscht.');
    render();
    return;
  }
  const ok = await dsAsk('Deinen Standort mit der Familie teilen? Das bleibt eingeschaltet, bis du es ausmachst. Gesendet wird, solange die App offen ist (nicht im Hintergrund). Gespeichert wird nur dein letzter Punkt. Du kannst es jederzeit wieder ausschalten.', { yes: '📡 Ja, teilen', no: 'Abbrechen' });
  if (!ok) return;
  lsSet('familie.locShare', true);
  mapState.lastSent = 0;
  const pos = await locateMe(true);
  if (!pos) { lsSet('familie.locShare', false); return; }
  render();
  if (/iPhone|iPad/.test(navigator.userAgent)) toast('Tipp: Damit das iPhone nicht jedes Mal fragt – Einstellungen → Apps → Safari → Standort → „Erlauben“.');
}

async function setHomeHere() {
  const pos = mapState.myPos || await locateMe();
  if (!pos) return;
  const ok = await dsAsk('Deinen aktuellen Standort als Zuhause der Familie festlegen?', { yes: '🏠 Ja, hier ist Zuhause', no: 'Abbrechen' });
  if (!ok) return;
  try {
    // auf ca. 100 m runden – genauer muss „Zuhause“ nicht sein
    await saveReunion({ homeLat: Math.round(pos[0] * 1000) / 1000, homeLng: Math.round(pos[1] * 1000) / 1000 });
    drawRegionMap();
    toast('Zuhause gespeichert 🏠');
  } catch (e) { toast(e.message); }
}

/* -------------------------------------------------------------------------
 * Einstellungen
 * ---------------------------------------------------------------------- */

/** Schriftarten wie in den Pokémon-Spielen der jeweiligen Konsole – Überschriften bleiben immer gleich */
const APP_FONTS = [
  ['gameboy', 'Game Boy', 'Rot, Blau, Gold & Silber', 'Familie GB'],
  ['ds', 'Nintendo DS', 'Diamant, Perl & Platin', 'Pokemon DS'],
  ['3ds', 'Nintendo 3DS', 'X & Y, Sonne & Mond', 'M PLUS Rounded 1c'],
  ['switch', 'Nintendo Switch', 'Schwert & Schild, Karmesin & Purpur', 'M PLUS 1p'],
  ['icognito', 'Icognito', 'Die geheimnisvolle Zeichenschrift', 'Familie Icognito'],
];

const PRIVACY_VERSION = '2026-11-22';

function privacyNoticeHtml() {
  const privacy = CFG.privacy || {};
  return `<div class="privacy-copy">
    <p>Mit deinem Trainerpass kannst du Aufgaben, Termine und Erinnerungen mit deiner Familie organisieren. Hier siehst du, welche Daten dabei entstehen und wer sie sehen kann.</p>
    <h3>Wer verantwortlich ist</h3>
    <address>Jan-Erik Struß<br>Danziger Straße 19<br>24148 Kiel<br>
      <a href="mailto:j.struss16@gmail.com">j.struss16@gmail.com</a></address>
    <h3>Was dein Team sieht</h3>
    <p>Alle Konten, die mit eurem Familien-Code beitreten, sehen die Trainerpässe mit Namen, Geburtstag, Figur und freiwilligen Profilangaben. Auch Haustierprofile mit ihren Fotos, Aufgaben, Termine, Zuständigkeiten, Antworten, Kommentare, Fotos, Anleitungen und Einträge im Board der Schande sind innerhalb des Teams sichtbar. Gib den Code nur an die vorgesehenen Personen weiter. Bei Aufgaben mit Strich-Androhung kann eine verpasste Frist automatisch einen Eintrag im Board auslösen.</p>
    <p>Private Notizen sind in der App nur für dich sichtbar. Teilst du eine Notiz, erhalten die ausgewählten Mitglieder Zugriff. Bettest du sie in eine Aufgabe ein, entsteht eine Kopie mit Text und Bildern, die das ganze Team sehen kann. Familien mit einem anderen Code haben über die App keinen Zugriff auf euren Bereich.</p>
    <h3>Wer die Daten technisch verarbeitet</h3>
    <ul><li><b>GitHub Pages</b> liefert die App-Dateien aus. Schon beim Öffnen erhält GitHub technische Verbindungsdaten wie IP-Adresse und Zeitpunkt. Mit der App ausgelieferte Bilder sind über ihre Webadresse öffentlich abrufbar.</li>
    <li><b>Supabase</b> übernimmt Anmeldung, Datenbank, Synchronisierung und Serverfunktionen. Beim Öffnen prüfen wir für bestehende Konten die Anmeldung und den Einwilligungsstatus. Supabase verarbeitet dazu auch technische Verbindungsdaten. Im Familienbereich kommen Familienzuordnung und gespeicherte Inhalte hinzu. Berechtigte Projektadministratoren können technisch auch private Inhalte einsehen. Dienstleister und deren Unterauftragnehmer können im Rahmen von Betrieb und Support Zugriff erhalten.</li>
    <li><b>Dein Gerät</b> speichert die Anmeldung, Einstellungen, lokale Notizentwürfe und App-Dateien. Wer dein entsperrtes Gerät benutzt, kann dein Konto öffnen.</li>
    <li><b>Optionale Benachrichtigungen</b> verwenden den Push-Dienst deines Browsers oder Betriebssystems, etwa von Apple, Google oder Mozilla. Der Dienst erhält die Geräte-Zieladresse und verschlüsselte Nachrichten. Titel und Text können auf deinem Sperrbildschirm erscheinen.</li>
    <li><b>Kalenderexporte</b> geben ausgewählte Inhalte an die von dir gewählte Kalender-App und gegebenenfalls deren Cloudanbieter weiter. Wer deinen persönlichen Abo-Link erhält, kann damit Familientermine abrufen.</li></ul>
    <p>Wenn du Fotos oder Angaben über andere teilst, kläre das vorher mit ihnen. Über die HSV-Funktion fragt der App-Server öffentliche Spielpläne bei OpenLigaDB ab. Beim Anzeigen von Vereinswappen lädt dein Browser Bilder beim jeweiligen Bildanbieter. Dabei erhält dieser deine IP-Adresse. Die HSV-Anzeige kannst du in den Einstellungen ausschalten.</p>
    <p><b>Karte (falls eingeschaltet):</b> Die Deutschlandkarte wird in der App selbst gemalt. Gehst du in eine Stadt hinein, lädt dein Browser die Straßendaten für diesen Ausschnitt bei der Overpass-API (OpenStreetMap, betrieben vom FOSSGIS e.V. in Deutschland); dabei werden der Kartenausschnitt und deine IP-Adresse übertragen. Deinen Standort fragt die App nur ab, wenn du es antippst. Teilen ist freiwillig: Dann wird dein letzter Standort, auf etwa 100 m gerundet, für deine Familie gespeichert, solange die App geöffnet ist (nicht im Hintergrund). Ausschalten löscht ihn sofort, ebenso ein Widerruf der Einwilligung.</p>
    <h3>Einwilligung und Speicherung</h3>
    <p>Für die beschriebenen Familienfunktionen bitten wir um deine Einwilligung nach Art. 6 Abs. 1 Buchst. a DSGVO. Wir speichern dazu deine Konto-ID, die Fassung des Hinweises sowie den Zeitpunkt deiner Zustimmung und eines Widerrufs. Ohne Zustimmung bleibt der Familienbereich geschlossen.</p>
    <p>Konto und Inhalte bleiben grundsätzlich bis zur Löschung gespeichert. Für Karten mit Löschdatum gilt die eingestellte Frist. Kopien in Aufgaben oder externen Kalendern können nach der Löschung des Originals fortbestehen. ${esc(privacy.retention || '')}</p>
    ${privacy.transfers ? `<p>${esc(privacy.transfers)}</p>` : ''}
    <h3>Deine Rechte</h3>
    <p>Unter Menü → Einstellungen → Datenschutz kannst du deine Einwilligung jederzeit mit Wirkung für die Zukunft widerrufen. Der Zugriff deines Kontos auf die App endet, Push-Abos und Kalender-Abolinks dieses Kontos werden aufgehoben. Bereits geteilte Inhalte werden dadurch nicht automatisch gelöscht.</p>
    <p>Für Auskunft, Berichtigung, Löschung, Einschränkung oder Datenübertragbarkeit wende dich an den oben genannten Kontakt. Du kannst dich auch bei einer Datenschutzaufsichtsbehörde beschweren.</p>
    <p class="hint">Fassung vom 22. November 2026</p>
  </div>`;
}

function privacyScreen(html) {
  document.documentElement.dataset.privacyPending = '';
  const screen = $('#privacy-screen');
  screen.innerHTML = html;
  screen.focus();
  window.scrollTo(0, 0);
  return screen;
}

function privacyGate() {
  return new Promise((resolve) => {
    function showNotice() {
      const screen = privacyScreen(`<h1>Datenschutz im Familien-Team</h1>${privacyNoticeHtml()}
        <p class="error" role="status"></p>
        <div class="privacy-actions"><button class="btn" data-decline>Ohne Zustimmung beenden</button>
          <button class="btn" data-accept>Ich willige ein und möchte die App nutzen</button></div>`);
      const accept = screen.querySelector('[data-accept]');
      const decline = screen.querySelector('[data-decline]');
      accept.onclick = async () => {
        accept.disabled = decline.disabled = true;
        try {
          if (state.session) must(await sb.rpc('set_privacy_consent', { p_version: PRIVACY_VERSION, p_accept: true }));
          resolve();
        } catch (e) {
          screen.querySelector('[role=status]').textContent = e.message;
          accept.disabled = decline.disabled = false;
        }
      };
      decline.onclick = () => {
        const closed = privacyScreen('<h1>Familienbereich geschlossen</h1><p>Du kannst die App jetzt schließen oder deine Entscheidung später ändern.</p><button class="btn" data-return>Datenschutzhinweis ansehen</button>');
        closed.querySelector('[data-return]').onclick = showNotice;
      };
    }
    showNotice();
  });
}

function openPrivacySettings() {
  openModal(`<div class="modal-head"><h2>Datenschutz</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    ${privacyNoticeHtml()}<p class="error" role="status"></p><button class="btn" data-withdraw>Einwilligung widerrufen</button>`,
    { onMount(modal) {
      const withdraw = modal.querySelector('[data-withdraw]');
      withdraw.onclick = async () => {
        withdraw.disabled = true;
        try {
          must(await sb.rpc('set_privacy_consent', { p_version: PRIVACY_VERSION, p_accept: false }));
          location.reload();
        } catch (e) {
          modal.querySelector('[role=status]').textContent = e.message;
          withdraw.disabled = false;
        }
      };
    } });
}

function renderSettings(view) {
  const dark = isDark();
  const currentFont = document.documentElement.dataset.font || 'ds';
  const pushState = !pushSupported ? 'nicht verfügbar' : Notification.permission === 'granted' ? 'aktiv' : Notification.permission === 'denied' ? 'blockiert' : 'aus';
  view.innerHTML = `
    <div class="settings">
    <section class="set-cat" data-cat="look">
      <h3 class="set-cat-head"><span aria-hidden="true">🎨</span>Darstellung</h3>
      <div class="setting-row">
        <div><b>Anzeigemodus</b><p class="hint">${dark ? 'Dunkel' : 'Hell'}</p></div>
        <button id="theme-toggle" class="theme-toggle" type="button" role="switch" aria-checked="${dark}" aria-label="Dunkelmodus">
          <svg class="tt-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="currentColor"/><g stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 1.5v2.5M12 20v2.5M1.5 12h2.5M20 12h2.5M4.6 4.6l1.8 1.8M17.6 17.6l1.8 1.8M4.6 19.4l1.8-1.8M17.6 6.4l1.8-1.8"/></g></svg>
          <svg class="tt-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" fill="currentColor"/></svg>
          <span class="tt-knob"></span>
        </button>
      </div>
      <div class="setting-row font-setting">
        <div><b>Schriftart</b><p class="hint">Wie in den Pokémon-Spielen – Überschriften bleiben gleich</p></div>
        <div class="font-picks" role="radiogroup" aria-label="Schriftart">
          ${APP_FONTS.map(([id, name, games, family]) => `<button type="button" class="font-pick${id === currentFont ? ' on' : ''}" data-font="${id}" role="radio" aria-checked="${id === currentFont}">
            <span class="fp-name">${esc(name)}</span><small>${esc(games)}</small>
            <span class="fp-sample" style="font-family:'${family}', 'Pokemon DS', sans-serif">Pikachu ist bereit! 123</span>
          </button>`).join('')}
        </div>
      </div>
      <div class="setting-row">
        <div><b>Navigation</b><p class="hint">${getNavMode() === 'tabs' ? 'Reiter unten' : 'X-Menü'}</p></div>
        <button class="btn small" id="set-nav">${getNavMode() === 'tabs' ? 'X-Menü nutzen' : 'Reiter nutzen'}</button>
      </div>
    </section>
    <section class="set-cat" data-cat="notify">
      <h3 class="set-cat-head"><span aria-hidden="true">🔔</span>Benachrichtigungen</h3>
      <div class="setting-row">
        <div><b>Benachrichtigungen</b><p class="hint">${pushState}</p></div>
        ${pushSupported && Notification.permission === 'default' ? '<button class="btn small primary" id="set-push">Aktivieren</button>' : ''}
      </div>
      <div class="setting-row">
        <div><b>Benachrichtigungston</b><p class="hint">${notifyToneId() === 'off' ? 'Kein Ton' : esc(NOTIFY_TONES[notifyToneId()].name)} · nur bei offener App, nicht bei lautlos</p></div>
        <button class="btn small" id="set-tone">🎵 Ändern</button>
      </div>
      <div class="setting-row">
        <div><b>Zähler am App-Symbol</b><p class="hint">${!badgeSupported ? 'Auf diesem Gerät nicht verfügbar (iPhone ab iOS 16.4, App vom Home-Bildschirm)' : badgeEnabled() ? 'an – rote Zahl für Neuigkeiten seit deinem letzten Besuch' : 'aus'}</p></div>
        ${badgeSupported ? `<button class="btn small" id="set-badge">${badgeEnabled() ? 'Ausschalten' : 'Einschalten'}</button>` : ''}
      </div>
    </section>
    <section class="set-cat" data-cat="account">
      <h3 class="set-cat-head"><span aria-hidden="true">👤</span>Konto</h3>
      ${state.me ? `<div class="setting-row">
        <div><b>Am PC anmelden</b><p class="hint">Mit deinem Konto auch am Computer oder einem anderen Gerät</p></div>
        <button class="btn small" id="set-pair">📲 Code erzeugen</button>
      </div>` : ''}
      ${state.me ? `<div class="setting-row">
        <div><b>Profil</b><p class="hint">${esc(fullName(state.me))}</p></div>
        <span class="row-btns"><button class="btn small" id="set-card">Ansehen</button><button class="btn small" id="set-profile">Bearbeiten</button></span>
      </div>` : ''}
    </section>
    <section class="set-cat" data-cat="cal">
      <h3 class="set-cat-head"><span aria-hidden="true">📅</span>Kalender</h3>
      <div class="setting-row">
        <div><b>HSV-Spiele im Kalender</b><p class="hint">${hsvEnabled() ? 'an' : 'aus'}</p></div>
        <button class="btn small" id="set-hsv">${hsvEnabled() ? 'Ausblenden' : 'Einblenden'}</button>
      </div>
    </section>
    <section class="set-cat" data-cat="map">
      <h3 class="set-cat-head"><span aria-hidden="true">🗺️</span>Karte</h3>
      <div class="setting-row">
        <div><b>Karte im Menü</b><p class="hint">${mapEnabled() ? (state.familyFeatures?.karte ? 'an – Karte, Wiedersehens-Timer und Durchhalte-Zähler' : 'an') : 'aus'}</p></div>
        <button class="btn small" id="set-map">${mapEnabled() ? 'Ausblenden' : 'Einblenden'}</button>
      </div>
      ${mapEnabled() && state.me ? `<div id="set-map-rows">${mapSettingsRowsHtml()}</div>` : ''}
    </section>
    <section class="set-cat" data-cat="app">
      <h3 class="set-cat-head"><span aria-hidden="true">ℹ️</span>App &amp; Datenschutz</h3>
      <div class="setting-row">
        <div><b>Datenschutz</b><p class="hint">Hinweis lesen und Einwilligung verwalten</p></div>
        <button class="btn small" id="set-privacy">Öffnen</button>
      </div>
      <div class="setting-row">
        <div><b>App-Version</b><p class="hint">v${APP_VERSION} · Stand ${esc(CFG.version || 'dev')}</p></div>
        <button class="btn small" id="set-update">Nach Updates suchen</button>
      </div>
      <div class="setting-row">
        <div><b>Update-Log</b><p class="hint">Alle Neuerungen im Tagebuch</p></div>
        <button class="btn small" id="set-log">📖 Öffnen</button>
      </div>
    </section>
    </div>`;
  $('#theme-toggle', view).addEventListener('click', () => { toggleTheme(); render(); });
  view.querySelectorAll('[data-font]').forEach((b) => b.addEventListener('click', () => {
    document.documentElement.dataset.font = b.dataset.font;
    try { localStorage.setItem('familie.font', b.dataset.font); } catch { /* privat */ }
    render();
  }));
  const push = $('#set-push', view); if (push) push.addEventListener('click', enablePush);
  const prof = $('#set-profile', view); if (prof) prof.addEventListener('click', openEditProfile);
  const card = $('#set-card', view); if (card) card.addEventListener('click', () => openTrainerCard(state.me));
  const pairBtn = $('#set-pair', view); if (pairBtn) pairBtn.addEventListener('click', openPairCreate);
  $('#set-tone', view).addEventListener('click', openNotifyTonePicker);
  $('#set-privacy', view).addEventListener('click', openPrivacySettings);
  $('#set-update', view).addEventListener('click', checkForUpdate);
  $('#set-log', view).addEventListener('click', () => openDiary(0));
  $('#set-map', view).addEventListener('click', async () => {
    const on = !mapEnabled();
    lsSet('familie.mapOn', on);
    if (!on && locShareOn()) { lsSet('familie.locShare', false); stopLocWatch(); await sb.from('user_locations').delete().eq('user_id', state.me.id); }
    render();
    toast(on ? 'Karte ist jetzt im Menü 🗺️' : 'Karte ausgeblendet');
  });
  const mapRows = $('#set-map-rows', view);
  if (mapRows) bindMapSettings(mapRows, () => { if (state.tab === 'einstellungen') render(); });
  $('#set-hsv', view).addEventListener('click', () => { lsSet('familie.hsvOn', !hsvEnabled()); render(); });
  const badgeBtn = $('#set-badge', view);
  if (badgeBtn) badgeBtn.addEventListener('click', () => { lsSet('familie.badgeOn', !badgeEnabled()); syncDiaryButton(); render(); });
  $('#set-nav', view).addEventListener('click', () => setNavMode(getNavMode() === 'tabs' ? 'x' : 'tabs'));
}

/* -------------------------------------------------------------------------
 * Update-Prüfung
 * ---------------------------------------------------------------------- */

/** Alten Service Worker abmelden, Zwischenspeicher leeren und die neue Version frisch laden. */
async function hardRefresh(version) {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (window.caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  } catch { /* weiter mit Neuladen */ }
  const url = new URL(location.href);
  url.searchParams.set('v', version || String(Date.now()));
  setTimeout(() => location.replace(url.toString()), 400);
}

async function fetchRemoteVersion() {
  const res = await fetch(`config.js?check=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('offline');
  const m = (await res.text()).match(/version:\s*'([^']*)'/);
  return m ? m[1] : null;
}

/** Leise im Hintergrund prüfen: Gibt es eine neue Version, wackelt der Pokéball. */
async function pollForUpdate() {
  try {
    const remote = await fetchRemoteVersion();
    const available = Boolean(remote && CFG.version && remote !== CFG.version);
    const btn = $('#update-btn');
    btn.classList.toggle('has-update', available);
    btn.title = available ? 'Neues Update – antippen zum Installieren' : 'App ist aktuell';
    btn.setAttribute('aria-label', btn.title);
  } catch { /* offline – später erneut */ }
}

async function checkForUpdate() {
  const btn = $('#update-btn');
  if (btn.classList.contains('busy')) return;
  btn.classList.add('busy');
  try {
    const remote = await fetchRemoteVersion();
    if (remote && remote !== CFG.version) {
      // Text sofort ganz zeigen und kurz stehen lassen – sonst lädt die App neu, bevor er fertig getippt ist
      toast('✨ Neue Version gefunden! Wird installiert …', null, { instant: true, ms: 8000 });
      lsSet('familie.justUpdated', Date.now());
      await new Promise((r) => setTimeout(r, 1600));
      await hardRefresh(remote);
      return;
    }
    if (state.me) await refreshAll();
    toast('Alles aktuell ✓');
  } catch {
    toast('Update-Prüfung fehlgeschlagen – bist du online?');
  } finally {
    btn.classList.remove('busy');
  }
}

/* -------------------------------------------------------------------------
 * Platzhalter
 * ---------------------------------------------------------------------- */

function renderPlaceholder(view, icon, title, text) {
  view.innerHTML = emptyStateHtml(`${title}: ${text}`, { icon });
}

/* -------------------------------------------------------------------------
 * Kalender (Pokédex-Stil)
 *  – Monatsraster, Tag antippen → Tagesübersicht, nochmal tippen → neuer Termin
 *  – Termine: Titel, Ort, ganztägig / Zeitpunkt / Zeitraum (auch mehrtägig),
 *    Beschreibung, Hinweise (wie Apple + benutzerdefiniert), Einladungen
 *  – Farbe + Sprite zeigen, für wen der Termin gilt: Er / Sie / beide
 * ---------------------------------------------------------------------- */

const GENDER_COLORS = { m: '#3b78d8', w: '#e0568c', both: '#8a5bd6' };
const GENDER_NAMES = { m: 'Er', w: 'Sie', both: 'Beide' };
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

// Kurze, einstimmige Fassungen der Spielmotive. Tonhöhe als MIDI-Note, Länge in Taktschritten.
const ALARM_TONES = {
  center: { name: 'Pokémon-Center · Heilmelodie', step: .11, notes: [[71,4],[71,4],[71,2],[68,2],[76,8]] },
  gear: { name: 'HeartGold & SoulSilver · Pokégear-Anruf', step: .035, notes: [[78,1.4],[82,.8],[78,1],[82,1],[78,1.4],[82,1],[78,1.4],[82,1],[78,1.4],[82,3]] },
  cgear: { name: 'Schwarz & Weiß · Viso-Caster', step: .1, notes: [[83,1],[78,1],[83,1],[90,2],[78,1],[80,1],[82,1],[83,1],[87,3]] },
  capture: { name: 'Johto · Pokémon gefangen', step: .105, notes: [[71,2],[69,2],[68,2],[69,2],[71,2],[71,2],[71,4],[73,2],[73,2],[73,4],[71,2],[71,2],[71,4]] },
  item: { name: 'Hoenn · Item erhalten', step: .135, notes: [[80,3],[75,1],[80,1],[75,1],[82,2],[82,2],[82,2],[80,5]] },
  badge: { name: 'Hoenn · Orden erhalten', step: .095, notes: [[82,3],[77,1],[77,8],[81,.5],[82,2],[83,2],[84,3],[79,1],[79,7.5],[83,.5],[84,4],[86,8]] },
};
let alarmAudio;
let alarmGain;
function enableAlarmAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return;
  if (!alarmAudio) {
    alarmAudio = new Audio();
    // iOS schaltet Web-Audio erst frei, wenn innerhalb eines Antippens etwas abgespielt wird
    try { const src = alarmAudio.createBufferSource(); src.buffer = alarmAudio.createBuffer(1, 1, 22050); src.connect(alarmAudio.destination); src.start(0); } catch { /* egal */ }
  }
  if (alarmAudio.state !== 'running') return alarmAudio.resume().catch(() => {});
}
document.addEventListener('click', () => {
  if (state.me && (!alarmAudio || alarmAudio.state !== 'running')) enableAlarmAudio();
}, { capture: true });
function stopAlarmSound() {
  if (alarmGain) { alarmGain.disconnect(); alarmGain = null; }
}
function playAlarm(id, repeats = 1) {
  setAudioSession('auto');
  enableAlarmAudio();
  if (!alarmAudio || !Object.hasOwn(ALARM_TONES, id)) return;
  stopAlarmSound();
  const tone = ALARM_TONES[id];
  alarmGain = alarmAudio.createGain();
  alarmGain.gain.value = .09;
  alarmGain.connect(alarmAudio.destination);
  let at = alarmAudio.currentTime + .04;
  for (let i = 0; i < repeats; i++) {
    for (const [note, length] of tone.notes) {
      const osc = alarmAudio.createOscillator(), env = alarmAudio.createGain();
      const end = at + tone.step * length;
      osc.type = 'triangle';
      osc.frequency.value = 440 * 2 ** ((note - 69) / 12);
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(1, at + .012);
      env.gain.linearRampToValueAtTime(0, end - .012);
      osc.connect(env).connect(alarmGain);
      osc.start(at); osc.stop(end);
      osc.onended = () => { osc.disconnect(); env.disconnect(); };
      at = end;
    }
    at += .7;
  }
}
const rungAlarms = new Map();
function checkAlarms() {
  if (!state.me || document.hidden || 'privacyPending' in document.documentElement.dataset) return;
  const now = Date.now();
  for (const [key, t] of rungAlarms) if (now - t > 120000) rungAlarms.delete(key);
  for (const ev of state.events) {
    const tone = ev.reminders.find(r => Object.hasOwn(ALARM_TONES, r.tone))?.tone;
    if (!tone || (ev.ownerId !== state.me.id && myInvite(ev)?.status !== 'accepted')) continue;
    for (const occ of occurrenceStarts(ev, now - 60000, now)) {
      const key = ev.id + '/' + occ.getTime();
      if (rungAlarms.has(key)) continue;
      rungAlarms.set(key, now);
      playAlarm(tone, 5);
      document.getElementById('ringing-alarm')?.remove();
      const button = document.createElement('button');
      button.id = 'ringing-alarm';
      button.className = 'btn primary';
      button.textContent = '⏰ ' + ev.title + ' · Wecker ausschalten';
      button.onclick = () => { stopAlarmSound(); button.remove(); };
      document.body.append(button);
    }
  }
}
setInterval(checkAlarms, 1000);
document.addEventListener('visibilitychange', checkAlarms);

/* ---- Benachrichtigungston (Einstellungen) ------------------------------
 * Spielt in der geöffneten App, sobald ein Banner erscheint. Auf dem iPhone
 * bleibt er stumm, wenn das Handy auf lautlos steht (Audio-Sitzung „ambient“).
 * Alles wird live erzeugt – keine Tondateien. */
const nt = (notes, step, wave = 'square') => ({ notes, step, wave });
const NOTIFY_TONES = {
  pika: { name: '⚡ Pika!', voice: [[.13, 820, 980, 'i', 0], [.26, 960, 620, 'a', 1]] },
  pikapi: { name: '⚡ Pika-pi!', voice: [[.11, 840, 980, 'i', 0], [.14, 940, 760, 'a', 1], [.24, 900, 1060, 'i', 1]] },
  pikachu: { name: '⚡ Pikachu!', voice: [[.1, 820, 960, 'i', 0], [.12, 930, 800, 'a', 1], [.34, 860, 600, 'u', 2]] },
  center: { name: '💗 Pokémon-Center', ...nt(ALARM_TONES.center.notes, .09, 'triangle') },
  levelup: { name: '⬆️ Level-Up', ...nt([[74, 1], [74, 1], [74, 1], [79, 4]], .07) },
  item: { name: '🎁 Item erhalten', ...nt(ALARM_TONES.item.notes, .11, 'triangle') },
  pokeball: { name: '🔴 Pokéball wackelt', ball: true },
  spotted: { name: '❗ Trainer entdeckt dich', ...nt([[88, 1], [0, .3], [95, 2.5]], .06) },
  dex: { name: '📕 Pokédex-Piep', ...nt([[93, 1], [0, .6], [93, 1], [0, .6], [100, 2]], .05) },
  pc: { name: '💻 PC einschalten', ...nt([[79, 1], [84, 1], [88, 1], [91, 3]], .06, 'triangle') },
  gear: { name: '📞 Pokégear-Anruf', ...nt(ALARM_TONES.gear.notes, .035, 'triangle') },
  cgear: { name: '📡 Viso-Caster', ...nt(ALARM_TONES.cgear.notes, .08, 'triangle') },
  evolve: { name: '✨ Entwicklung', ...nt([[72, 1], [76, 1], [79, 1], [84, 1], [88, 1], [91, 1], [96, 4]], .05, 'triangle') },
  potion: { name: '🧪 Trank benutzt', ...nt([[84, .6], [88, .6], [91, .6], [96, .6], [91, .6], [96, 3]], .05, 'sine') },
  select: { name: '▶️ Menü-Auswahl', ...nt([[86, 1.2], [93, 2]], .045) },
};
const NOTIFY_DEFAULT = 'pika';
function notifyToneId() {
  const id = lsGet('familie.notifyTone', NOTIFY_DEFAULT);
  return id === 'off' || Object.hasOwn(NOTIFY_TONES, id) ? id : NOTIFY_DEFAULT;
}
function setAudioSession(type) {
  try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch { /* älteres iOS */ }
}
/** Stimme aus Sägezahn + zwei Formantfiltern – klingt nach einer kleinen Pokémon-Stimme. */
function voiceSyllable(ctx, out, at, [dur, f0a, f0b, vowel, cons]) {
  const F = { i: [380, 2600], a: [850, 1450], u: [420, 1000] }[vowel];
  const osc = ctx.createOscillator(); osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(f0a, at);
  osc.frequency.exponentialRampToValueAtTime(f0b, at + dur);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(1, at + .015);
  env.gain.setValueAtTime(1, at + dur * .6);
  env.gain.exponentialRampToValueAtTime(.001, at + dur);
  osc.connect(env);
  F.forEach((f, i) => {
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 6;
    const g = ctx.createGain(); g.gain.value = i ? .9 : 1.4;
    env.connect(bp).connect(g).connect(out);
  });
  if (cons) { // „k“ bzw. „ch“: kurzes Rauschen vor der Silbe
    const len = Math.floor(ctx.sampleRate * (cons === 2 ? .06 : .025));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = cons === 2 ? 3500 : 1800;
    const g = ctx.createGain(); g.gain.value = .5;
    src.connect(hp).connect(g).connect(out); src.start(at - len / ctx.sampleRate);
  }
  osc.start(at); osc.stop(at + dur + .02);
  return at + dur;
}
function blip(ctx, out, at, freq, dur, wave = 'square', vol = 1) {
  const osc = ctx.createOscillator(), env = ctx.createGain();
  osc.type = wave; osc.frequency.value = freq;
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(vol, at + .008);
  env.gain.linearRampToValueAtTime(0, at + dur - .005);
  osc.connect(env).connect(out); osc.start(at); osc.stop(at + dur);
}
function playNotifyTone(id = notifyToneId()) {
  if (id === 'off' || !Object.hasOwn(NOTIFY_TONES, id)) return;
  setAudioSession('ambient');
  enableAlarmAudio();
  const ctx = alarmAudio;
  if (!ctx) return;
  // Nach dem Aufwecken (resume) ist der Kontext erst einen Moment später bereit – dann spielen
  if (ctx.state !== 'running') { ctx.resume().then(() => { if (ctx.state === 'running') renderNotifyTone(ctx, id); }).catch(() => {}); return; }
  renderNotifyTone(ctx, id);
}
function renderNotifyTone(ctx, id) {
  const tone = NOTIFY_TONES[id];
  const out = ctx.createGain();
  out.gain.value = tone.voice ? .22 : tone.wave === 'square' ? .045 : .08;
  out.connect(ctx.destination);
  let at = ctx.currentTime + .05;
  if (tone.voice) tone.voice.forEach((s) => { at = voiceSyllable(ctx, out, at, s) + .015; });
  else if (tone.ball) {
    for (let i = 0; i < 3; i++) { blip(ctx, out, at, 180, .05, 'square', .9); blip(ctx, out, at + .06, 140, .05, 'square', .7); at += .32; }
    blip(ctx, out, at, 1568, .08, 'square', .6); blip(ctx, out, at + .08, 2093, .25, 'square', .6); at += .35;
  } else {
    for (const [note, len] of tone.notes) {
      const dur = tone.step * len;
      if (note) blip(ctx, out, at, 440 * 2 ** ((note - 69) / 12), dur, tone.wave);
      at += dur;
    }
  }
  setTimeout(() => out.disconnect(), (at - ctx.currentTime + .3) * 1000);
}
function openNotifyTonePicker() {
  const cur = notifyToneId();
  const opts = [['off', '🔕 Kein Ton'], ...Object.entries(NOTIFY_TONES).map(([k, t]) => [k, t.name])];
  openModal(`<div class="modal-head"><h2>Benachrichtigungston</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <p class="hint">Antippen zum Anhören und Auswählen. Der Ton spielt bei neuen Benachrichtigungen, solange die App offen ist und dein Handy nicht auf lautlos steht.</p>
    <div class="tone-list" role="radiogroup" aria-label="Benachrichtigungston">
      ${opts.map(([k, n]) => `<button type="button" class="tone-pick${k === cur ? ' on' : ''}" data-tone="${k}" role="radio" aria-checked="${k === cur}"><span>${esc(n)}</span><i aria-hidden="true">${k === cur ? '✓' : '▶'}</i></button>`).join('')}
    </div>
    <div class="modal-actions"><button type="button" class="btn primary" data-close>Fertig</button></div>`, {
    onMount(modal) {
      modal.querySelectorAll('[data-tone]').forEach((b) => b.addEventListener('click', () => {
        lsSet('familie.notifyTone', b.dataset.tone);
        modal.querySelectorAll('[data-tone]').forEach((x) => {
          const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); x.querySelector('i').textContent = on ? '✓' : '▶';
        });
        playNotifyTone(b.dataset.tone);
        if (state.tab === 'einstellungen') render();
      }));
    },
  });
}

const REMINDERS_TIMED = [
  ['none', 'Ohne'], ['o:0', 'Zum Zeitpunkt des Ereignisses'], ['o:5', '5 Minuten vorher'], ['o:10', '10 Minuten vorher'],
  ['o:15', '15 Minuten vorher'], ['o:30', '30 Minuten vorher'], ['o:60', '1 Stunde vorher'], ['o:120', '2 Stunden vorher'],
  ['o:1440', '1 Tag vorher'], ['o:2880', '2 Tage vorher'], ['o:10080', '1 Woche vorher'], ['d:0', 'Am Tag selbst'], ['d:1', '1 Tag vorher'],
  ['d:2', '2 Tage vorher'], ['d:7', '1 Woche vorher'], ['d:custom', 'Tage vorher zur Uhrzeit …'], ['custom', 'Datum und Uhrzeit …'],
];
const REMINDERS_ALLDAY = [
  ['none', 'Ohne'], ['d:0', 'Am Tag selbst'], ['d:1', '1 Tag vorher'], ['d:2', '2 Tage vorher'],
  ['d:7', '1 Woche vorher'], ['d:custom', 'Tage vorher zur Uhrzeit …'], ['custom', 'Datum und Uhrzeit …'],
];
const specToValue = (r) => (r.k === 'offset' ? `o:${r.m}` : r.k === 'day' ? ([0, 1, 2, 7].includes(Number(r.d)) ? `d:${r.d}` : 'd:custom') : 'custom');
function reminderLabel(r, allDay) {
  const base = reminderLabelBase(r, allDay);
  return Array.isArray(r.days) && r.days.length ? `${base} · nur ${r.days.map((d) => WEEKDAYS[d - 1]).join(', ')}` : base;
}
function reminderLabelBase(r, allDay) {
  if (Object.hasOwn(ALARM_TONES, r.tone)) return ALARM_TONES[r.tone].name;
  if (r.k === 'custom') return `Am ${formatDateTime(r.at)} Uhr`;
  if (r.k === 'day') {
    const days = Number(r.d);
    return `${days === 0 ? 'Am Tag selbst' : days === 1 ? '1 Tag vorher' : days > 0 ? days + ' Tage vorher' : Math.abs(days) + ' Tage danach'} um ${r.h || '09:00'} Uhr`;
  }
  const v = specToValue(r);
  const hit = (allDay ? REMINDERS_ALLDAY : REMINDERS_TIMED).find(([k]) => k === v)
    || REMINDERS_TIMED.find(([k]) => k === v) || REMINDERS_ALLDAY.find(([k]) => k === v);
  if (!hit) return '';
  return r.k === 'day' ? `${hit[1]} um ${r.h || '09:00'} Uhr` : hit[1];
}

/* ---- Daten ------------------------------------------------------------ */

function mapEvent(r) {
  return {
    hasPhotos: Boolean(r.has_photos),
    id: r.id, ownerId: r.owner_id, title: r.title, location: r.location || '', description: r.description || '',
    allDay: Boolean(r.all_day), startAt: r.start_at, endAt: r.end_at,
    reminders: Array.isArray(r.reminders) ? r.reminders : [], createdAt: r.created_at, updatedAt: r.updated_at,
    kind: r.kind || 'event', assignees: r.assignees || [], recurrence: r.recurrence || null,
    exdates: (r.exdates || []).map((x) => Date.parse(x)),
    needsDone: r.needs_done !== false,
    attachedNotes: r.attached_notes || [], notesRevision: r.notes_revision || 0,
  };
}
async function loadEventNoteChecks() {
  const checks = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const rows = must(await sb.from('event_note_checks').select('*').eq('checked', true)
      .order('event_id').order('occ').order('note_id').order('item_index').range(offset, offset + pageSize - 1));
    checks.push(...rows);
    if (rows.length < pageSize) return checks;
  }
}
async function loadEvents() {
  const [ev, inv, com, done, checks] = await Promise.all([
    sb.from('events').select('*').order('start_at', { ascending: true }),
    sb.from('event_invites').select('*'),
    sb.from('event_comments').select('*').order('created_at', { ascending: true }),
    sb.from('event_done').select('*'),
    loadEventNoteChecks(),
  ]);
  state.events = must(ev).map(mapEvent);
  state.invites = must(inv).map((r) => ({ eventId: r.event_id, userId: r.user_id, status: r.status, respondedAt: r.responded_at, createdAt: r.created_at }));
  state.eventComments = must(com).map((r) => ({ id: r.id, eventId: r.event_id, authorId: r.author_id, body: r.body, createdAt: r.created_at }));
  state.eventDone = new Map(must(done).map((r) => [`${r.event_id}|${Date.parse(r.occ)}`, { by: r.done_by, at: r.done_at }]));
  state.eventNoteChecks = checks;
  state.eventsLoaded = true;
}
const invitesOf = (ev) => state.invites.filter((i) => i.eventId === ev.id);
const myInvite = (ev) => state.me && state.invites.find((i) => i.eventId === ev.id && i.userId === state.me.id);
const isTodo = (ev) => ev.kind === 'todo';
const doneInfo = (ev) => (state.eventDone ? state.eventDone.get(`${ev.id}|${Date.parse(ev.occ || ev.startAt)}`) : null);
/** Darf ich die Erinnerung abhaken? (zuständig – oder Ersteller, wenn niemand ausgewählt ist) */
const todoResponsible = (ev) => state.me && (ev.assignees.length ? ev.assignees.includes(state.me.id) : ev.ownerId === state.me.id);

/** Für wen gilt der Eintrag? Erinnerung: Zuständige · Termin: Ersteller + alle, die zugesagt haben */
function eventPeople(ev) {
  const ids = isTodo(ev)
    ? (ev.assignees.length ? ev.assignees : [ev.ownerId])
    : [ev.ownerId, ...invitesOf(ev).filter((i) => i.status === 'accepted').map((i) => i.userId)];
  return [...new Set(ids)].map(userById).filter(Boolean);
}
function eventGenders(ev) {
  const g = new Set(eventPeople(ev).map((u) => u.gender));
  return ['m', 'w'].filter((x) => g.has(x));
}
function eventColor(ev) {
  const g = eventGenders(ev);
  return GENDER_COLORS[g.length > 1 ? 'both' : g[0] || 'both'];
}
function participantSprites(people, context, cls = '') {
  return [...new Set(people.map((u) => figureImg(u, context, cls)))].join('');
}
const eventHeads = (ev, cls = 'ev-head') => participantSprites(eventPeople(ev), 'head', cls);
const eventSprites = (ev) => participantSprites(eventPeople(ev), 'event', 'ev-sprite');

function calendarLegendHeads(gender) {
  const people = state.users.filter((u) => u.gender === gender);
  return participantSprites(people.length ? people : [{ gender }], 'head');
}

/** Ende für die Tagesberechnung (ein Termin bis 0:00 zählt nicht mehr zum Folgetag) */
const evStartDay = (ev) => startOfDay(new Date(ev.startAt));
const evEndDay = (ev) => {
  const e = Date.parse(ev.endAt);
  return startOfDay(new Date(e > Date.parse(ev.startAt) ? e - 1000 : e));
};
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDay = (a, b) => a.getTime() === b.getTime();

/* ---- Wiederholungen ----------------------------------------------------- */

const REPEAT_PRESETS = {
  daily: { u: 'day', n: 1 }, weekly: { u: 'week', n: 1 }, biweekly: { u: 'week', n: 2 }, monthly: { u: 'month', n: 1 },
};
function repeatPreset(rec) {
  if (!rec) return 'none';
  if (rec.weekdays) return 'weekdays';
  const hit = Object.entries(REPEAT_PRESETS).find(([, p]) => p.u === rec.u && p.n === (rec.n || 1));
  return hit ? hit[0] : 'custom';
}
function recurrenceLabel(rec) {
  if (!rec) return '';
  const n = rec.n || 1;
  const base = rec.weekdays ? rec.weekdays.map(d => WEEKDAYS[d - 1]).join(', ') : rec.u === 'day' ? (n === 1 ? 'Täglich' : `Alle ${n} Tage`)
    : rec.u === 'week' ? (n === 1 ? 'Wöchentlich' : n === 2 ? 'Alle 14 Tage' : `Alle ${n} Wochen`)
    : (n === 1 ? 'Monatlich' : `Alle ${n} Monate`);
  return rec.until ? `${base} bis ${new Date(`${rec.until}T12:00:00`).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric' })}` : base;
}
/** i-tes Vorkommen (gleiche Uhrzeit, Monatsende wird abgeschnitten wie in der Datenbank) */
function shiftOcc(base, rec, i) {
  const n = (rec.n || 1) * i;
  const h = base.getHours(), mi = base.getMinutes(), se = base.getSeconds();
  if (rec.u === 'day') return new Date(base.getFullYear(), base.getMonth(), base.getDate() + n, h, mi, se);
  if (rec.u === 'week') return new Date(base.getFullYear(), base.getMonth(), base.getDate() + 7 * n, h, mi, se);
  const y = base.getFullYear(), m = base.getMonth() + n;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(base.getDate(), last), h, mi, se);
}
/** Beginnzeiten aller Vorkommen, die das Zeitfenster [from, to] berühren */
function occurrenceStarts(ev, from, to) {
  const s = Date.parse(ev.startAt), dur = Date.parse(ev.endAt) - s;
  if (!ev.recurrence) return s <= to && s + dur >= from ? [new Date(s)] : [];
  const base = new Date(s);
  const until = ev.recurrence.until ? new Date(`${ev.recurrence.until}T23:59:59`).getTime() : Infinity;
  const out = [];
  if (ev.recurrence.weekdays) {
    const firstDay = new Date(Math.max(s, from - dur));
    const day = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate(), 12);
    while (true) {
      const occ = new Date(day.getFullYear(), day.getMonth(), day.getDate(), base.getHours(), base.getMinutes(), base.getSeconds(), base.getMilliseconds());
      const t = occ.getTime();
      if (t > to || t > until) break;
      if (t >= s && t + dur >= from && ev.recurrence.weekdays.includes(day.getDay() || 7) && !ev.exdates.includes(t)) out.push(occ);
      day.setDate(day.getDate() + 1);
    }
    return out;
  }
  for (let i = 0; i < 4000; i++) {
    const o = shiftOcc(base, ev.recurrence, i);
    const t = o.getTime();
    if (t > to || t > until) break;
    if (t + dur < from || ev.exdates.includes(t)) continue;
    out.push(o);
  }
  return out;
}
/** Ein Vorkommen als eigenes Objekt (alle Felder der Serie, aber mit eigener Zeit) */
function instanceOf(ev, occ) {
  const dur = Date.parse(ev.endAt) - Date.parse(ev.startAt);
  return { ...ev, startAt: occ.toISOString(), endAt: new Date(occ.getTime() + dur).toISOString(), occ: occ.toISOString(), seriesStart: ev.startAt };
}
function instancesInRange(from, to, filter = () => true) {
  const f = from.getTime(), t = to.getTime();
  return state.events.filter(filter).flatMap((ev) => occurrenceStarts(ev, f, t).map((o) => instanceOf(ev, o)));
}
function instanceById(id, occ) {
  const ev = state.events.find((e) => e.id === id);
  if (!ev) return null;
  return occ ? instanceOf(ev, new Date(occ)) : (ev.recurrence ? nextInstance(ev) || instanceOf(ev, new Date(ev.startAt)) : instanceOf(ev, new Date(ev.startAt)));
}
function nextInstance(ev) {
  const now = Date.now();
  const list = occurrenceStarts(ev, now, now + 400 * 86400e3);
  return list.length ? instanceOf(ev, list[0]) : null;
}

function eventTimeText(ev, short = false) {
  const s = new Date(ev.startAt), e = new Date(ev.endAt);
  const sd = evStartDay(ev), ed = evEndDay(ev);
  const dateFmt = (d) => d.toLocaleDateString('de-DE', short ? { day: 'numeric', month: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'numeric' });
  if (ev.allDay) return sameDay(sd, ed) ? `${dateFmt(sd)} · ganztägig` : `${dateFmt(sd)} – ${dateFmt(ed)} · ganztägig`;
  if (s.getTime() === e.getTime()) return `${dateFmt(s)}, ${formatTimeOnly(ev.startAt)}`;
  if (sameDay(sd, ed)) return `${dateFmt(s)}, ${formatTimeOnly(ev.startAt)} – ${formatTimeOnly(ev.endAt)}`;
  return `${dateFmt(s)}, ${formatTimeOnly(ev.startAt)} – ${dateFmt(e)}, ${formatTimeOnly(ev.endAt)}`;
}
/** Uhrzeit-Anzeige an einem bestimmten Tag */
function eventTimeOnDay(ev, day) {
  if (ev.allDay) return 'ganztags';
  const sd = evStartDay(ev), ed = evEndDay(ev);
  if (!sameDay(sd, day) && !sameDay(ed, day)) return 'ganztags';
  if (!sameDay(sd, day)) return `bis ${formatTimeOnly(ev.endAt)}`;
  return formatTimeOnly(ev.startAt);
}
function eventsOnDay(day) {
  const t = day.getTime();
  return instancesInRange(day, new Date(addDays(day, 1).getTime() - 1))
    .filter((ev) => evStartDay(ev).getTime() <= t && evEndDay(ev).getTime() >= t)
    .sort((a, b) => (b.allDay - a.allDay) || Date.parse(a.startAt) - Date.parse(b.startAt));
}

/* ---- Feiertage (bundesweit + Hamburg) -------------------------------- */

function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
const holidayCache = new Map();
/*
 * Deutscher Feiertagskalender
 *   kind: 'legal'    – gesetzlicher Feiertag in Hamburg (bzw. bundesweit)
 *         'regional' – gesetzlicher Feiertag nur in anderen Bundesländern
 *         'church'   – kirchlicher Feiertag/Gedenktag (evangelisch, katholisch oder beide)
 *         'custom'   – üblicher Tag ohne gesetzlichen Status (Heiligabend, Silvester …)
 */
function holidaysOf(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const e = easterSunday(y);
  const D = (m, d) => new Date(y, m - 1, d);
  // 4. Advent = letzter Sonntag vor dem 25.12.
  const xmas = D(12, 25);
  const advent4 = addDays(xmas, -(xmas.getDay() === 0 ? 7 : xmas.getDay()));
  const advent1 = addDays(advent4, -21);
  // Buß- und Bettag = letzter Mittwoch vor dem 23.11.
  const nov23 = D(11, 23);
  const bussTag = addDays(nov23, -(((nov23.getDay() - 3 + 7) % 7) || 7));
  // Erntedank = erster Sonntag im Oktober
  const oct1 = D(10, 1);
  const erntedank = addDays(oct1, (7 - oct1.getDay()) % 7);
  const list = [
    [D(1, 1), 'Neujahr', 'Neujahr', 'legal', 'bundesweit', '🎆'],
    [D(1, 6), 'Heilige Drei Könige', '3 Könige', 'regional', 'gesetzlich in BW, BY, ST · katholisch', '👑'],
    [D(3, 8), 'Internationaler Frauentag', 'Frauentag', 'regional', 'gesetzlich in BE, MV', '💐'],
    [addDays(e, -48), 'Rosenmontag', 'Rosenmo.', 'custom', 'Karneval – kein gesetzlicher Feiertag', '🎭'],
    [addDays(e, -46), 'Aschermittwoch', 'Aschermi.', 'church', 'Beginn der Fastenzeit · katholisch & evangelisch', '✝️'],
    [addDays(e, -7), 'Palmsonntag', 'Palmso.', 'church', 'katholisch & evangelisch', '🌿'],
    [addDays(e, -3), 'Gründonnerstag', 'Gründo.', 'church', 'katholisch & evangelisch', '🍞'],
    [addDays(e, -2), 'Karfreitag', 'Karfreitag', 'legal', 'bundesweit', '✝️'],
    [addDays(e, -1), 'Karsamstag', 'Karsa.', 'church', 'katholisch & evangelisch', '🕯️'],
    [e, 'Ostersonntag', 'Ostern', 'legal', 'gesetzlich in BB · bundesweit gefeiert', '🐣'],
    [addDays(e, 1), 'Ostermontag', 'Ostermo.', 'legal', 'bundesweit', '🐰'],
    [D(5, 1), 'Tag der Arbeit', '1. Mai', 'legal', 'bundesweit', '🌷'],
    [addDays(e, 39), 'Christi Himmelfahrt', 'Himmelf.', 'legal', 'bundesweit', '☁️'],
    [addDays(e, 49), 'Pfingstsonntag', 'Pfingsten', 'legal', 'gesetzlich in BB · bundesweit gefeiert', '🕊️'],
    [addDays(e, 50), 'Pfingstmontag', 'Pfingstmo.', 'legal', 'bundesweit', '🕊️'],
    [addDays(e, 60), 'Fronleichnam', 'Fronleichn.', 'regional', 'gesetzlich in BW, BY, HE, NW, RP, SL · katholisch', '🌼'],
    [D(8, 15), 'Mariä Himmelfahrt', 'Mariä Himmelf.', 'regional', 'gesetzlich im SL und in Teilen BYs · katholisch', '🌸'],
    [D(9, 20), 'Weltkindertag', 'Kindertag', 'regional', 'gesetzlich in TH', '🧸'],
    [erntedank, 'Erntedankfest', 'Erntedank', 'church', 'katholisch & evangelisch', '🌾'],
    [D(10, 3), 'Tag der Deutschen Einheit', 'Einheit', 'legal', 'bundesweit', '🇩🇪'],
    [D(10, 31), 'Reformationstag', 'Reformation', 'legal', 'gesetzlich in HH, BB, HB, MV, NI, SN, ST, SH, TH · evangelisch', '📜'],
    [D(11, 1), 'Allerheiligen', 'Allerheil.', 'regional', 'gesetzlich in BW, BY, NW, RP, SL · katholisch', '🕯️'],
    [D(11, 2), 'Allerseelen', 'Allerseelen', 'church', 'katholisch', '🕯️'],
    [D(11, 11), 'Martinstag', 'St. Martin', 'church', 'Laternenumzüge · katholisch & evangelisch', '🏮'],
    [addDays(advent1, -14), 'Volkstrauertag', 'Volkstrauert.', 'church', 'Gedenktag', '🕊️'],
    [bussTag, 'Buß- und Bettag', 'Buß- & Bettag', 'regional', 'gesetzlich in SN · evangelisch', '🙏'],
    [addDays(advent1, -7), 'Totensonntag', 'Totenso.', 'church', 'Ewigkeitssonntag · evangelisch (katholisch: Christkönig)', '🕯️'],
    [advent1, '1. Advent', '1. Advent', 'church', 'katholisch & evangelisch', '🕯️'],
    [addDays(advent1, 7), '2. Advent', '2. Advent', 'church', 'katholisch & evangelisch', '🕯️'],
    [D(12, 6), 'Nikolaus', 'Nikolaus', 'church', 'katholisch & evangelisch', '🎅'],
    [addDays(advent1, 14), '3. Advent', '3. Advent', 'church', 'katholisch & evangelisch', '🕯️'],
    [advent4, '4. Advent', '4. Advent', 'church', 'katholisch & evangelisch', '🕯️'],
    [D(12, 24), 'Heiligabend', 'Heiligabend', 'custom', 'kein gesetzlicher Feiertag', '🎄'],
    [D(12, 25), '1. Weihnachtsfeiertag', '1. Weihn.', 'legal', 'bundesweit', '🎁'],
    [D(12, 26), '2. Weihnachtsfeiertag', '2. Weihn.', 'legal', 'bundesweit', '⭐'],
    [D(12, 31), 'Silvester', 'Silvester', 'custom', 'kein gesetzlicher Feiertag', '🎇'],
  ];
  const rank = { legal: 0, regional: 1, custom: 2, church: 3 };
  const map = new Map();
  for (const [d, name, short, kind, note, emoji] of list) {
    const k = d.getTime();
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ name, short, kind, note, emoji, legal: kind === 'legal' });
  }
  for (const arr of map.values()) arr.sort((a, b) => rank[a.kind] - rank[b.kind]);
  holidayCache.set(y, map);
  return map;
}
/** Alle Feiertage eines Tages (wichtigster zuerst) */
const holidaysOn = (day) => holidaysOf(day.getFullYear()).get(day.getTime()) || [];
const holidayOn = (day) => holidaysOn(day)[0] || null;
const HOLIDAY_KIND = { legal: 'Gesetzlicher Feiertag', regional: 'Feiertag in anderen Bundesländern', church: 'Kirchlicher Feiertag', custom: 'Kein gesetzlicher Feiertag' };

/* ---- Feiertage & HSV kompakt auf Start ------------------------------ */

/** Bereich auf Start für einen Tag (nur Heute / Morgen / Nächste 7 Tage) */
function daySection(day) {
  const today = startOfDay(new Date());
  const diff = Math.round((day - today) / 86400e3);
  const weekEnd = addDays(today, 8); // nächste 7 Tage
  if (diff === 0) return 'heute';
  if (diff === 1) return 'morgen';
  if (diff > 1 && day < weekEnd) return 'woche';
  return null;
}
function compactStartItems() {
  const out = [];
  const today = startOfDay(new Date());
  for (let i = 0; i < 8; i++) {
    const d = addDays(today, i);
    const sec = daySection(d);
    if (sec) for (const h of holidaysOn(d)) out.push({ sec, genKey: 'hol', t: d.getTime(), html: holidayRowHtml(d, h) });
  }
  if (hsvEnabled() && state.hsv) {
    for (const m of state.hsv) {
      const k = new Date(m.kickoff);
      const sec = daySection(startOfDay(k));
      if (!sec) continue;
      if (m.finished && sec !== 'heute') continue;
      out.push({ sec, genKey: 'hsv', t: k.getTime(), html: hsvRowHtml(m) });
    }
  }
  return out;
}
function holidayRowHtml(d, h) {
  const date = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
  return `<button type="button" class="mini-row mini-hol k-${h.kind}" data-hol="${esc(h.name)}" title="${esc(h.note)}"><span class="mini-ico">${h.emoji || '🎉'}</span><span class="mini-when">${esc(date)}</span><span class="mini-what">${esc(h.name)}</span></button>`;
}
function hsvRowHtml(m) {
  const k = new Date(m.kickoff);
  const sameDayToday = startOfDay(k).getTime() === startOfDay(new Date()).getTime();
  const when = sameDayToday ? formatTimeOnly(m.kickoff) : `${k.toLocaleDateString('de-DE', { weekday: 'short' })} ${formatTimeOnly(m.kickoff)}`;
  const icon = m.isHome ? m.homeIcon : m.awayIcon;
  const crest = icon ? `<img src="${esc(icon)}" alt="HSV" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('i'),{className:'hsv-diamond'}))">` : '<i class="hsv-diamond"></i>';
  const vs = m.isHome ? `vs. ${hsvShort(m.away)}` : `@ ${hsvShort(m.home)}`;
  return `<button type="button" class="mini-row mini-hsv" data-hsv="${esc(m.id)}"><span class="mini-ico">${crest}</span><span class="mini-when">${esc(when)}</span><span class="mini-what">${esc(vs)}${m.finished && m.result ? ` · ${esc(m.result)}` : ''}</span></button>`;
}

/* ---- HSV-Spielplan ---------------------------------------------------- */

const HSV_KEY = 'familie.hsv';
const hsvEnabled = () => lsGet('familie.hsvOn', true) !== false;
function loadHsv(force = false) {
  const cached = lsGet(HSV_KEY, null);
  if (cached && Array.isArray(cached.matches)) state.hsv = cached.matches;
  if (!force && cached && Date.now() - cached.at < 3 * 3600e3) return Promise.resolve();
  if (state.hsvLoading) return state.hsvLoading;
  state.hsvLoading = sb.functions.invoke('hsv', { body: {} })
    .then((r) => {
      if (r.error || !r.data || !Array.isArray(r.data.matches)) return;
      state.hsv = r.data.matches;
      lsSet(HSV_KEY, { at: Date.now(), matches: state.hsv });
      if ((state.tab === 'kalender' || state.tab === 'start') && !document.querySelector('.modal-backdrop')) render();
    })
    .catch(() => {})
    .finally(() => { state.hsvLoading = null; });
  return state.hsvLoading;
}
function hsvOnDay(day) {
  if (!hsvEnabled() || !state.hsv) return [];
  const t = day.getTime();
  return state.hsv.filter((m) => startOfDay(new Date(m.kickoff)).getTime() === t);
}
const hsvOpponent = (m) => (m.isHome ? m.away : m.home);
const hsvTitle = (m) => `${m.home} – ${m.away}`;
function hsvShort(name) {
  return String(name).replace(/^(1\. |FC |SV |VfL |VfB |TSG |SC |SG |SpVgg |FSV |Borussia |Eintracht |Hertha )/, '').replace(/ (FC|04|05|1846|1899|1900|1907|1910|09)$/, '').slice(0, 14);
}

function openHsvMatch(id) {
  const m = (state.hsv || []).find((x) => String(x.id) === String(id));
  if (!m) return;
  const when = new Date(m.kickoff).toLocaleString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const crest = (url, name) => url ? `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : `<span class="hsv-crest-fallback">${esc(name.slice(0, 1))}</span>`;
  openModal(
    `<div class="hsv-detail">
      <div class="hsv-head">
        <span class="hsv-tag">⚽ ${esc(m.league)}${m.round ? ` · ${esc(m.round)}` : ''}</span>
        <button class="icon-btn" data-close aria-label="Schließen">✕</button>
      </div>
      <div class="hsv-vs">
        <div class="hsv-team">${crest(m.homeIcon, m.home)}<b>${esc(m.home)}</b></div>
        <div class="hsv-score">${m.finished && m.result ? esc(m.result) : 'vs.'}</div>
        <div class="hsv-team">${crest(m.awayIcon, m.away)}<b>${esc(m.away)}</b></div>
      </div>
      <div class="ev-rows">
        <div class="ev-row"><span>🕒</span><b>${esc(when)} Uhr</b></div>
        <div class="ev-row"><span>🏟️</span><b>${m.isHome ? 'Heimspiel' : 'Auswärtsspiel'}${m.stadium ? ` · ${esc(m.stadium)}` : ''}${m.city ? `, ${esc(m.city)}` : ''}</b></div>
        ${m.finished ? '' : '<p class="hint">Anstoßzeiten können sich ändern, bis die Spiele endgültig terminiert sind – der Kalender aktualisiert sich automatisch.</p>'}
      </div>
    </div>`,
    { cls: 'hsv-modal' }
  );
}

/** Kurze Erklärungen zu Herkunft und Geschichte der Feiertage */
const HOLIDAY_INFO = {
  'Neujahr': 'Seit Papst Innozenz XII. 1691 beginnt das Jahr offiziell am 1. Januar. Die Römer feierten den Jahresbeginn schon zu Ehren des Gottes Janus – daher der Name Januar.',
  'Heilige Drei Könige': 'Erinnert an die Sterndeuter aus dem Osten, die dem Jesuskind Gold, Weihrauch und Myrrhe brachten. Sternsinger schreiben dazu den Segen „C+M+B“ an die Türen – „Christus mansionem benedicat“.',
  'Internationaler Frauentag': 'Entstand 1911 aus der Frauenbewegung, die für Wahlrecht und gleiche Rechte kämpfte. Berlin machte ihn 2019 als erstes Bundesland zum Feiertag, Mecklenburg-Vorpommern folgte 2023.',
  'Rosenmontag': 'Höhepunkt des Karnevals vor Beginn der Fastenzeit. Der Name kommt vermutlich vom rheinischen „rasen“ (toben) – und hat mit Rosen wenig zu tun.',
  'Aschermittwoch': 'Beginn der 40-tägigen Fastenzeit vor Ostern. Im Gottesdienst wird ein Aschekreuz auf die Stirn gezeichnet – als Zeichen von Vergänglichkeit und Umkehr.',
  'Palmsonntag': 'Erinnert an den Einzug Jesu in Jerusalem, bei dem ihm die Menschen mit Palmzweigen zujubelten. Mit ihm beginnt die Karwoche.',
  'Gründonnerstag': 'Gedenken an das letzte Abendmahl Jesu mit seinen Jüngern. „Grün“ kommt wohl vom alten Wort „greinen“ (weinen) – traditionell isst man trotzdem gern etwas Grünes.',
  'Karfreitag': 'Gedenktag der Kreuzigung Jesu. „Kar“ kommt vom althochdeutschen „kara“ – Klage, Trauer. Er ist einer der stillen Feiertage, an denen z. B. Tanzveranstaltungen verboten sind.',
  'Karsamstag': 'Tag der Grabesruhe Jesu zwischen Karfreitag und Ostern. In der Nacht zum Sonntag wird mit der Osternacht und dem Osterfeuer die Auferstehung gefeiert.',
  'Ostersonntag': 'Das wichtigste Fest des Christentums: die Auferstehung Jesu. Ostern ist der erste Sonntag nach dem ersten Frühlingsvollmond – darum wandert es jedes Jahr.',
  'Ostermontag': 'Zweiter Osterfeiertag. Er erinnert an die Emmaus-Jünger, denen der auferstandene Jesus begegnete. Als freier Tag ist er in ganz Deutschland gesetzlich.',
  'Tag der Arbeit': 'Geht auf Streiks der Arbeiterbewegung für den Achtstundentag zurück (Chicago, 1886). In Deutschland ist der 1. Mai seit 1933 gesetzlicher Feiertag.',
  'Christi Himmelfahrt': '40 Tage nach Ostern: Jesus kehrt zu Gott zurück in den Himmel. Seit dem 19. Jahrhundert auch als „Vatertag“ mit Bollerwagen-Touren bekannt.',
  'Pfingstsonntag': '50 Tage nach Ostern (griechisch „pentekoste“ = der fünfzigste). Gefeiert wird die Ausgießung des Heiligen Geistes – gilt als Geburtstag der Kirche.',
  'Pfingstmontag': 'Zweiter Pfingstfeiertag. In vielen Regionen gibt es Pfingstmärkte und Ausflüge – der klassische Start in die Sommersaison.',
  'Fronleichnam': 'Katholisches Fest der Eucharistie seit dem 13. Jahrhundert. „Fron“ heißt Herr, „lichnam“ Leib – also „Leib des Herrn“. Typisch sind Prozessionen durch geschmückte Straßen.',
  'Mariä Himmelfahrt': 'Katholisches Fest der Aufnahme Marias in den Himmel, als Glaubenssatz seit 1950. Traditionell werden Kräuterbüschel gesegnet.',
  'Weltkindertag': 'Von den Vereinten Nationen angeregt, um auf Kinderrechte aufmerksam zu machen. Thüringen hat ihn 2019 als einziges Bundesland zum Feiertag gemacht.',
  'Erntedankfest': 'Dank für die Ernte des Jahres – ein uralter Brauch. Kirchen werden mit Feldfrüchten geschmückt; gefeiert wird meist am ersten Sonntag im Oktober.',
  'Tag der Deutschen Einheit': 'Erinnert an die Wiedervereinigung am 3. Oktober 1990, elf Monate nach dem Mauerfall. Er ist der einzige Feiertag, der durch Bundesrecht festgelegt ist.',
  'Reformationstag': 'Am 31. Oktober 1517 veröffentlichte Martin Luther seine 95 Thesen – der Beginn der Reformation. In Hamburg ist er seit 2018 gesetzlicher Feiertag.',
  'Allerheiligen': 'Gedenken an alle Heiligen, seit dem 9. Jahrhundert am 1. November. Viele Familien besuchen und schmücken an diesem Tag die Gräber ihrer Angehörigen.',
  'Allerseelen': 'Katholischer Gedenktag für alle Verstorbenen. Lichter auf den Gräbern – die „Seelenlichter“ – sollen an sie erinnern.',
  'Martinstag': 'Erinnert an den heiligen Martin von Tours, der seinen Mantel mit einem frierenden Bettler teilte. Kinder ziehen mit Laternen durch die Straßen, dazu gibt es Martinsgans.',
  'Volkstrauertag': 'Gedenktag für die Opfer von Krieg und Gewaltherrschaft, eingeführt nach dem Ersten Weltkrieg. Er liegt zwei Sonntage vor dem 1. Advent.',
  'Buß- und Bettag': 'Evangelischer Tag der Besinnung und Umkehr, immer der Mittwoch vor dem Totensonntag. Bundesweit frei bis 1994 – er wurde gestrichen, um die Pflegeversicherung zu finanzieren. Nur Sachsen hat ihn behalten.',
  'Totensonntag': 'Evangelischer Gedenktag für die Verstorbenen (Ewigkeitssonntag), 1816 vom preußischen König eingeführt. Er ist der letzte Sonntag des Kirchenjahres.',
  '1. Advent': '„Advent“ heißt Ankunft – die Vorbereitungszeit auf Weihnachten beginnt. Der Adventskranz wurde 1839 in Hamburg von Johann Hinrich Wichern erfunden!',
  '2. Advent': 'Die zweite Kerze am Adventskranz brennt. Die vier Kerzen stehen für die vier Wochen bis Weihnachten.',
  '3. Advent': 'Der Sonntag „Gaudete“ – freut euch! In manchen Kirchen wird die dritte Kerze in Rosa entzündet.',
  '4. Advent': 'Der letzte Adventssonntag: alle vier Kerzen brennen, Weihnachten steht vor der Tür.',
  'Nikolaus': 'Erinnert an Bischof Nikolaus von Myra (4. Jh.), der heimlich Gaben an Bedürftige verteilte. Daher stellen Kinder am Vorabend ihre Stiefel vor die Tür.',
  'Heiligabend': 'Der Abend vor Christi Geburt. In Deutschland ist die Bescherung am Abend des 24. üblich – ein Brauch, den Martin Luther mit dem „Christkind“ bekannt machte.',
  '1. Weihnachtsfeiertag': 'Fest der Geburt Jesu. Der 25. Dezember ist seit dem 4. Jahrhundert Weihnachtstag – nahe an der Wintersonnenwende, wenn das Licht zurückkehrt.',
  '2. Weihnachtsfeiertag': 'Auch Stephanstag – zur Erinnerung an Stephanus, den ersten christlichen Märtyrer. Ein Tag für Familienbesuche.',
  'Silvester': 'Benannt nach Papst Silvester I., der am 31. Dezember 335 starb. Mit Feuerwerk und Lärm sollten früher böse Geister vertrieben werden.',
};

/* ---- Ansichten: Monat / Woche / Tag --------------------------------- */

const CAL_VIEWS = [['day', 'Tag'], ['week', 'Woche'], ['month', 'Monat']];

function calState() {
  if (!state.calDay) {
    const t = startOfDay(new Date());
    state.calMonth = new Date(t.getFullYear(), t.getMonth(), 1);
    state.calDay = t;
  }
  if (!state.calView) state.calView = lsGet('familie.calView', 'month');
}
const weekStartOf = (d) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));

/* ---- Aufgaben im Kalender: als schmale Markierung, die Termine nie ganz verdeckt ---- */

/** Zeitpunkt einer Aufgabe im Kalender: Deadline, sonst ein bewusst gesetzter Zeitpunkt (offene/zeitlose Aufgaben nicht) */
function taskCalPoint(m) {
  if (isInfo(m) || m.openEnded) return null;
  if (m.deleteAt && Date.parse(m.deleteAt) <= Date.now()) return null;
  if (m.deadlineAt) return { at: new Date(m.deadlineAt), kind: 'deadline' };
  if (m.eventAt && (m.endAt || Date.parse(m.eventAt) > Date.parse(m.createdAt) + 5 * 60e3)) {
    const s = new Date(m.eventAt), e = m.endAt ? new Date(m.endAt) : null;
    // „Ganzer Tag“ (0:00–23:59) gehört in die Ganztags-Zeile, nicht ins Zeitraster
    const whole = s.getHours() === 0 && s.getMinutes() === 0 && e && e.getHours() === 23 && e.getMinutes() >= 59;
    return { at: s, kind: whole ? 'allday' : 'start' };
  }
  return null;
}
function tasksInRange(from, to) {
  const f = from.getTime(), t = to.getTime();
  return state.messages.map((m) => ({ m, p: taskCalPoint(m) }))
    .filter((x) => x.p && x.p.at.getTime() >= f && x.p.at.getTime() <= t)
    .sort((a, b) => a.p.at - b.p.at || (URGENCY_RANK[a.m.urgency] ?? 2) - (URGENCY_RANK[b.m.urgency] ?? 2));
}
const taskDone = (m) => Boolean(m.closedAt || m.doneBy);
const tasksOnDay = (day) => tasksInRange(day, new Date(addDays(day, 1).getTime() - 1));
function taskRowHtml(x) {
  const m = x.m;
  return `<button type="button" class="day-task u-${esc(m.urgency)}${taskDone(m) ? ' is-done' : ''}" data-task="${esc(m.id)}">
    <span class="day-task-ball">${ballSvg(urgencyInfo(m.urgency).ball, 22)}</span>
    <span class="day-ev-time">${esc(x.p.kind === 'allday' ? 'ganztags' : formatTimeOnly(x.p.at.toISOString()))}</span>
    <span class="day-ev-main"><b>${taskDone(m) ? '✓ ' : ''}${esc(m.title)}</b><small>${x.p.kind === 'deadline' ? '⏳ Deadline' : x.p.kind === 'allday' ? '📋 Ganzer Tag' : '🕒 Beginn'} · ${esc(urgencyLabel(m.urgency))}${m.assignees.length ? ` · für ${esc(m.assignees.map((id) => (id === state.me.id ? 'dich' : nameOf(id, '?'))).join(' & '))}` : ''}</small></span>
  </button>`;
}

function weekHtml(weekStart, month, today) {
  const weekEnd = addDays(weekStart, 6);
  const evs = instancesInRange(weekStart, new Date(addDays(weekStart, 7).getTime() - 1))
    .filter((ev) => evStartDay(ev) <= weekEnd && evEndDay(ev) >= weekStart)
    .sort((a, b) => evStartDay(a) - evStartDay(b) || (evEndDay(b) - evStartDay(b)) - (evEndDay(a) - evStartDay(a)) || Date.parse(a.startAt) - Date.parse(b.startAt));
  // Spuren vergeben, damit mehrtägige Termine durchgehend in einer Zeile liegen
  const lanes = [];
  const laneOf = new Map();
  for (const ev of evs) {
    const s = Math.max(0, Math.round((evStartDay(ev) - weekStart) / 86400e3));
    const e = Math.min(6, Math.round((evEndDay(ev) - weekStart) / 86400e3));
    let l = lanes.findIndex((last) => last < s);
    if (l < 0) { l = lanes.length; lanes.push(-1); }
    lanes[l] = e;
    laneOf.set(ev, { l, s, e });
  }
  const MAX = 3;
  let html = '';
  for (let i = 0; i < 7; i++) {
    const day = addDays(weekStart, i);
    const cls = ['cal-cell'];
    if (day.getMonth() !== month) cls.push('other');
    if (sameDay(day, today)) cls.push('today');
    if (state.calDay && sameDay(day, state.calDay)) cls.push('selected');
    if (i >= 5) cls.push('weekend');
    const hol = holidayOn(day);
    if (hol) cls.push(hol.legal ? 'holiday' : hol.kind === 'regional' ? 'holiday-regional' : 'holiday-soft');
    const games = hsvOnDay(day);
    const here = evs.filter((ev) => { const p = laneOf.get(ev); return p.s <= i && p.e >= i; });
    let bars = '';
    for (let l = 0; l < MAX; l++) {
      const ev = here.find((x) => laneOf.get(x).l === l);
      if (!ev) { bars += '<span class="cal-bar no-ev"></span>'; continue; }
      const p = laneOf.get(ev);
      const realStart = sameDay(evStartDay(ev), day), realEnd = sameDay(evEndDay(ev), day);
      const label = realStart || i === 0;
      const span = p.e - i + 1;
      const done = isTodo(ev) && doneInfo(ev);
      bars += `<span class="cal-bar${realStart ? ' b-start' : ''}${realEnd ? ' b-end' : ''}${isTodo(ev) ? ' todo' : ''}${done ? ' done' : ''}" style="--c:${eventColor(ev)}">${label
        ? `<span class="cal-bar-label" style="--span:${span}">${isTodo(ev) ? '<i class="bar-bell">🔔</i>' : eventHeads(ev, 'bar-head')}<span>${esc(ev.title)}</span></span>` : ''}</span>`;
    }
    const more = here.filter((ev) => laneOf.get(ev).l >= MAX).length;
    const tasks = tasksOnDay(day);
    const pins = tasks.length ? `<span class="cal-tasks">${tasks.slice(0, 3).map((x) => `<i class="u-${esc(x.m.urgency)}${taskDone(x.m) ? ' done' : ''}">${ballSvg(urgencyInfo(x.m.urgency).ball, 11)}</i>`).join('')}${tasks.length > 3 ? `<b>+${tasks.length - 3}</b>` : ''}</span>` : '';
    html += `<button type="button" class="${cls.join(' ')}" data-day="${day.getTime()}" aria-label="${esc(day.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }))}${hol ? `, ${esc(hol.name)}` : ''}${games.length ? ', HSV-Spiel' : ''}${here.length ? `, ${here.length} Einträge` : ''}">
      <span class="cal-num">${day.getDate()}${hol ? `<em class="cal-hol">${esc(hol.short)}</em>` : ''}</span>
      <span class="cal-bars">${bars}</span>
      ${more ? `<span class="cal-more">+${more}</span>` : ''}
      ${pins}
      ${games.map((g) => `<span class="cal-hsv${g.isHome ? ' home' : ''}">⚽ ${esc(formatTimeOnly(g.kickoff))}</span>`).join('')}
    </button>`;
  }
  return html;
}

function dayRowHtml(ev, day) {
  const inv = myInvite(ev);
  const done = isTodo(ev) && doneInfo(ev);
  return `<button type="button" class="day-ev${isTodo(ev) ? ' is-todo' : ''}${done ? ' is-done' : ''}" data-event="${esc(ev.id)}" data-occ="${esc(ev.occ || '')}" style="--c:${eventColor(ev)}">
    <span class="day-ev-heads">${isTodo(ev) ? '<span class="todo-bell">🔔</span>' : eventHeads(ev)}</span>
    <span class="day-ev-time">${esc(eventTimeOnDay(ev, day))}</span>
    <span class="day-ev-main"><b>${done ? '✓ ' : ''}${esc(ev.title)}</b>${ev.location ? `<small>📍 ${esc(ev.location)}</small>` : ''}${ev.recurrence ? `<small>🔁 ${esc(recurrenceLabel(ev.recurrence))}</small>` : ''}</span>
    ${inv && inv.status === 'pending' ? '<span class="day-ev-badge">Einladung</span>' : ''}
  </button>`;
}

function dayPanelHtml() {
  const day = state.calDay;
  const list = eventsOnDay(day);
  const hols = holidaysOn(day);
  const games = hsvOnDay(day);
  const tasks = tasksOnDay(day);
  const label = day.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `<section class="cal-info">
    <div class="cal-info-head"><span class="cal-info-tag">INFO</span><span>${esc(label)}</span></div>
    <div class="cal-info-body">
      ${hols.map((h) => `<div class="day-hol k-${h.kind}"><span>${h.emoji}</span><b>${esc(h.name)}</b><small>${esc(HOLIDAY_KIND[h.kind])} · ${esc(h.note)}</small>${HOLIDAY_INFO[h.name] ? `<p class="day-hol-info">${esc(HOLIDAY_INFO[h.name])}</p>` : ''}</div>`).join('')}
      ${games.map((g) => `<button type="button" class="day-hsv${g.isHome ? ' home' : ''}" data-hsv="${esc(g.id)}">
        <span class="day-hsv-ball">⚽</span>
        <span class="day-ev-time">${esc(formatTimeOnly(g.kickoff))}</span>
        <span class="day-ev-main"><b>${esc(hsvTitle(g))}</b><small>${esc(g.league)}${g.round ? ` · ${esc(g.round)}` : ''} · ${g.isHome ? 'Heimspiel' : 'Auswärts'}${g.finished && g.result ? ` · ${esc(g.result)}` : ''}</small></span>
      </button>`).join('')}
      ${list.length ? list.map((ev) => dayRowHtml(ev, day)).join('') : (games.length || tasks.length ? '' : '<p class="cal-empty">Keine Termine an diesem Tag.</p>')}
      ${tasks.length ? `<div class="day-tasks"><div class="kind-head kh-task"><span class="kh-ico">${ballSvg('poke', 18)}</span><span>Aufgaben</span><span class="kh-n">${tasks.length}</span></div>${tasks.map(taskRowHtml).join('')}</div>` : ''}
      <button type="button" class="cal-add" id="cal-add">＋ Termin am ${esc(day.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }))}</button>
    </div>
  </section>`;
}

/** Zeitraster für Tag/Woche: Termine als Blöcke, Überschneidungen nebeneinander */
function layoutBlocks(blocks) {
  blocks.sort((a, b) => a.s - b.s || b.e - a.e);
  let cluster = [], end = -Infinity;
  const flush = () => {
    const cols = [];
    for (const b of cluster) {
      let i = cols.findIndex((e) => e <= b.s);
      if (i < 0) { i = cols.length; cols.push(0); }
      cols[i] = b.e;
      b.col = i;
    }
    for (const b of cluster) b.cols = cols.length;
    cluster = [];
  };
  for (const b of blocks) {
    if (cluster.length && b.s >= end) { flush(); end = -Infinity; }
    cluster.push(b);
    end = Math.max(end, b.e);
  }
  if (cluster.length) flush();
  return blocks;
}

/** Sichtbarer Stundenbereich im Zeitraster: vom frühesten bis zum spätesten Eintrag (Termine, Aufgaben, HSV) */
function calHourRange(days, inst) {
  if (state.calFull) return [0, 24];
  let lo = 24, hi = 0;
  const take = (s, e, ds) => {
    lo = Math.min(lo, Math.max(0, Math.floor((s - ds) / 3600e3)));
    hi = Math.max(hi, Math.min(24, Math.ceil((e - ds) / 3600e3)));
  };
  for (const d of days) {
    const ds = d.getTime(), de = addDays(d, 1).getTime();
    for (const ev of inst) {
      if (ev.allDay || !sameDay(evStartDay(ev), evEndDay(ev))) continue;
      const s = Date.parse(ev.startAt), e = Math.max(Date.parse(ev.endAt), s + 15 * 60e3);
      if (s < de && e > ds) take(Math.max(s, ds), Math.min(e, de), ds);
    }
    for (const g of hsvOnDay(d)) { const s = Date.parse(g.kickoff); take(s, Math.min(s + 115 * 60e3, de), ds); }
    for (const x of tasksOnDay(d)) { if (x.p.kind === 'allday') continue; const t = x.p.at.getTime(); take(t - 15 * 60e3, t + 30 * 60e3, ds); }
  }
  if (lo >= hi) return [8, 18];             // nichts mit Uhrzeit → Tagesbereich
  if (hi - lo < 4) { lo = Math.max(0, Math.min(lo, hi - 4)); hi = Math.min(24, lo + 4); }   // mindestens 4 Stunden
  return [lo, hi];
}

function timeGridHtml(days) {
  const H = state.calView === 'day' ? 52 : 42;
  const today = startOfDay(new Date());
  const from = days[0], to = new Date(addDays(days[days.length - 1], 1).getTime() - 1);
  const inst = instancesInRange(from, to);
  // Freie Stunden vor dem frühesten und nach dem spätesten Eintrag der Ansicht wegkürzen
  const [h0, h1] = calHourRange(days, inst);
  state.calRange = [h0, h1];
  const off = h0 * H;
  const head = days.map((d) => {
    const hol = holidayOn(d);
    return `<button type="button" class="tg-dayhead${sameDay(d, today) ? ' today' : ''}${hol && hol.legal ? ' holiday' : ''}" data-goday="${d.getTime()}">
      <span>${WEEKDAYS[(d.getDay() + 6) % 7]}</span><b>${d.getDate()}</b></button>`;
  }).join('');
  const allDay = days.map((d) => {
    const t = d.getTime();
    const items = inst.filter((ev) => (ev.allDay || evStartDay(ev) < evEndDay(ev)) && evStartDay(ev).getTime() <= t && evEndDay(ev).getTime() >= t);
    const hols = holidaysOn(d).filter((h) => h.kind !== 'church' || state.calView === 'day');
    return `<div class="tg-allday-cell">
      ${hols.map((h) => `<span class="tg-chip hol k-${h.kind}">${h.emoji} ${esc(state.calView === 'day' ? h.name : h.short)}</span>`).join('')}
      ${tasksOnDay(d).filter((x) => x.p.kind === 'allday').map((x) => `<button type="button" class="tg-chip task u-${esc(x.m.urgency)}" data-task="${esc(x.m.id)}">${ballSvg(urgencyInfo(x.m.urgency).ball, 11)} ${esc(x.m.title)}</button>`).join('')}
      ${items.map((ev) => `<button type="button" class="tg-chip${isTodo(ev) ? ' todo' : ''}${isTodo(ev) && doneInfo(ev) ? ' done' : ''}" data-event="${esc(ev.id)}" data-occ="${esc(ev.occ)}" style="--c:${eventColor(ev)}">${isTodo(ev) ? '🔔 ' : ''}${esc(ev.title)}</button>`).join('')}
    </div>`;
  }).join('');
  const cols = days.map((d) => {
    const ds = d.getTime(), de = addDays(d, 1).getTime();
    const blocks = inst
      .filter((ev) => !ev.allDay && Date.parse(ev.startAt) < de && Date.parse(ev.endAt) > ds && sameDay(evStartDay(ev), evEndDay(ev)))
      .map((ev) => ({ ev, s: Math.max(Date.parse(ev.startAt), ds), e: Math.min(Math.max(Date.parse(ev.endAt), Date.parse(ev.startAt) + 15 * 60e3), de) }));
    for (const g of hsvOnDay(d)) {
      const s = Date.parse(g.kickoff);
      blocks.push({ hsv: g, s, e: Math.min(s + 115 * 60e3, de) });
    }
    layoutBlocks(blocks);
    const html = blocks.map((b) => {
      const top = ((b.s - ds) / 3600e3) * H - off;
      const height = Math.max(20, ((b.e - b.s) / 3600e3) * H - 2);
      const pos = `top:${top}px;height:${height}px;left:calc(${(b.col / b.cols) * 100}% + 1px);width:calc(${100 / b.cols}% - 3px)`;
      if (b.hsv) {
        return `<button type="button" class="tg-block hsv${b.hsv.isHome ? ' home' : ''}" data-hsv="${esc(b.hsv.id)}" style="${pos}">
          <b>⚽ ${esc(state.calView === 'day' ? hsvTitle(b.hsv) : 'HSV')}</b><small>${esc(formatTimeOnly(b.hsv.kickoff))}</small></button>`;
      }
      const ev = b.ev;
      const done = isTodo(ev) && doneInfo(ev);
      return `<button type="button" class="tg-block${height < 34 ? ' short' : ''}${isTodo(ev) ? ' todo' : ''}${done ? ' done' : ''}" data-event="${esc(ev.id)}" data-occ="${esc(ev.occ)}" style="${pos};--c:${eventColor(ev)}">
        <b>${isTodo(ev) ? '🔔 ' : ''}${esc(ev.title)}</b>
        <small>${esc(formatTimeOnly(ev.startAt))}${ev.endAt !== ev.startAt ? `–${esc(formatTimeOnly(ev.endAt))}` : ''}${state.calView === 'day' && ev.location ? ` · 📍 ${esc(ev.location)}` : ''}</small>
        ${state.calView === 'day' ? `<span class="tg-heads">${eventHeads(ev, 'bar-head')}</span>` : ''}
      </button>`;
    }).join('');
    // Aufgaben: schmale Markierung rechts mit Linie über die Spalte – Termine darunter bleiben sichtbar
    const marks = tasksOnDay(d).filter((x) => x.p.kind !== 'allday').map((x, i, arr) => {
      const top = ((x.p.at - ds) / 3600e3) * H - off;
      const near = arr.slice(0, i).filter((y) => Math.abs(y.p.at - x.p.at) < 30 * 60e3).length; // dicht beieinander → leicht versetzt
      const m = x.m;
      return `<span class="tg-task-line u-${esc(m.urgency)}" style="top:${top}px"></span><button type="button" class="tg-task u-${esc(m.urgency)}${taskDone(m) ? ' done' : ''}" data-task="${esc(m.id)}" style="top:${top}px;--k:${near}" title="${esc(m.title)}">
        <span class="tg-task-pin">${ballSvg(urgencyInfo(m.urgency).ball, 14)}</span>${state.calView === 'day' ? `<span class="tg-task-text">${x.p.kind === 'deadline' ? '⏳' : '🕒'} ${esc(formatTimeOnly(x.p.at.toISOString()))} · ${esc(m.title)}</span>` : ''}
      </button>`;
    }).join('');
    const nowH = (Date.now() - ds) / 3600e3;
    const now = sameDay(d, today) && nowH >= h0 && nowH <= h1 ? `<span class="tg-now" style="top:${nowH * H - off}px"></span>` : '';
    return `<div class="tg-col${sameDay(d, today) ? ' today' : ''}" data-colday="${ds}" style="height:${(h1 - h0) * H}px">${html}${marks}${now}</div>`;
  }).join('');
  const hours = Array.from({ length: h1 - h0 }, (_, i) => `<span style="top:${i * H}px">${String(h0 + i).padStart(2, '0')}:00</span>`).join('');
  const fold = (from, toH, where) => `<button type="button" class="tg-fold ${where}" data-tg-full="1">${state.calFull ? '▴ Freie Stunden ausblenden' : `⋯ ${String(from).padStart(2, '0')}:00–${String(toH).padStart(2, '0')}:00 frei · antippen zum Zeigen`}</button>`;
  return `<div class="tg tg-${state.calView}" style="--H:${H}px;--n:${days.length}">
    <div class="tg-head"><span class="tg-gutter"></span>${head}</div>
    <div class="tg-allday"><span class="tg-gutter">ganzt.</span>${allDay}</div>
    <div class="tg-scroll" id="tg-scroll">
      ${h0 > 0 || state.calFull ? fold(0, h0, 'top') : ''}
      <div class="tg-body"><div class="tg-hours" style="height:${(h1 - h0) * H}px">${hours}</div><div class="tg-cols">${cols}</div></div>
      ${h1 < 24 && !state.calFull ? fold(h1, 24, 'bottom') : ''}
    </div>
  </div>`;
}

function calTitle() {
  const d = state.calDay;
  if (state.calView === 'month') return state.calMonth.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  if (state.calView === 'day') return d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
  const ws = weekStartOf(d), we = addDays(ws, 6);
  return `${ws.getDate()}.${ws.getMonth() !== we.getMonth() ? ` ${ws.toLocaleDateString('de-DE', { month: 'short' })}` : ''} – ${we.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}`;
}

function renderCalendar(view) {
  if (!state.me) { view.innerHTML = ''; return; }
  if (!state.eventsLoaded) {
    view.innerHTML = loaderHtml('Kalender wird geladen …');
    loadEvents().then(render).catch((e) => toast(e.message));
    return;
  }
  calState();
  if (hsvEnabled() && !state.hsvRequested) { state.hsvRequested = true; loadHsv(); }
  const today = startOfDay(new Date());
  let body;
  if (state.calView === 'month') {
    const m = state.calMonth;
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const gridStart = addDays(first, -((first.getDay() + 6) % 7));
    const last = new Date(m.getFullYear(), m.getMonth() + 1, 0);
    const weeks = Math.ceil((((first.getDay() + 6) % 7) + last.getDate()) / 7);
    let grid = '';
    for (let w = 0; w < weeks; w++) grid += weekHtml(addDays(gridStart, w * 7), m.getMonth(), today);
    body = `<div class="cal-week">${WEEKDAYS.map((d, i) => `<span${i >= 5 ? ' class="weekend"' : ''}>${d}</span>`).join('')}</div>
      <div class="cal-grid cal-swipe" id="cal-grid">${grid}</div>`;
  } else {
    const days = state.calView === 'day' ? [state.calDay] : Array.from({ length: 7 }, (_, i) => addDays(weekStartOf(state.calDay), i));
    body = `<div class="cal-swipe">${timeGridHtml(days)}</div>`;
  }
  view.innerHTML = `<div class="cal-page">
    <div class="cal-dex">
      <div class="cal-head">
        <button type="button" class="cal-nav" data-shift="-1" aria-label="Zurück">◀</button>
        <h2 class="cal-title">${esc(calTitle())}</h2>
        <button type="button" class="cal-nav" data-shift="1" aria-label="Weiter">▶</button>
      </div>
      <div class="cal-views" role="tablist">${CAL_VIEWS.map(([k, l]) => `<button type="button" role="tab" class="cal-view-btn${state.calView === k ? ' active' : ''}" data-view="${k}" aria-selected="${state.calView === k}">${l}</button>`).join('')}</div>
      ${body}
      <div class="cal-foot">
        <span class="cal-legend">${['m', 'w', 'both'].map((g) => `<span style="--c:${GENDER_COLORS[g]}">${g === 'both' ? calendarLegendHeads('m') + calendarLegendHeads('w') : calendarLegendHeads(g)}${GENDER_NAMES[g]}</span>`).join('')}<span class="leg-todo">🔔 Erinnerung</span><span class="leg-task">${ballSvg('poke', 12)} Aufgabe</span>${hsvEnabled() ? '<span class="leg-hsv">⚽ HSV</span>' : ''}<span class="leg-hol">Feiertag</span></span>
        <button type="button" class="cal-today" id="cal-today">Heute</button>
      </div>
    </div>
    <button type="button" class="cal-add" id="cal-alarm">⏰ Pokégear-Wecker stellen</button>
    ${state.calView === 'month' ? dayPanelHtml() : `<button type="button" class="cal-add cal-add-solo" id="cal-add">＋ Termin am ${esc(state.calDay.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }))}</button>`}
  </div>`;

  view.querySelectorAll('[data-shift]').forEach((b) => b.addEventListener('click', () => shiftCal(Number(b.dataset.shift))));
  view.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
    state.calView = b.dataset.view;
    lsSet('familie.calView', state.calView);
    if (state.calView === 'month') state.calMonth = new Date(state.calDay.getFullYear(), state.calDay.getMonth(), 1);
    render();
  }));
  $('#cal-today', view).addEventListener('click', () => {
    const t = startOfDay(new Date());
    state.calMonth = new Date(t.getFullYear(), t.getMonth(), 1);
    state.calDay = t;
    render();
  });
  view.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => {
    const d = new Date(Number(b.dataset.day));
    if (state.calDay && sameDay(d, state.calDay)) { openEventForm({ day: d }); return; } // zweites Tippen → neuer Termin
    state.calDay = d;
    if (d.getMonth() !== state.calMonth.getMonth()) state.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    render();
  }));
  view.querySelectorAll('[data-goday]').forEach((b) => b.addEventListener('click', () => {
    state.calDay = new Date(Number(b.dataset.goday));
    state.calView = 'day';
    lsSet('familie.calView', 'day');
    render();
  }));
  // Leere Stelle im Zeitraster antippen → neuer Termin zu dieser Stunde
  view.querySelectorAll('[data-colday]').forEach((col) => col.addEventListener('click', (e) => {
    if (e.target.closest('[data-event],[data-hsv],[data-task]')) return;
    const H = state.calView === 'day' ? 52 : 42;
    const y = e.clientY - col.getBoundingClientRect().top;
    const hour = Math.max(0, Math.min(23, (state.calRange ? state.calRange[0] : 0) + Math.floor(y / H)));
    openEventForm({ day: new Date(Number(col.dataset.colday)), hour });
  }));
  $('#cal-alarm', view).onclick = () => openEventForm({ kind: 'alarm', day: state.calDay });
  const addBtn = $('#cal-add', view);
  if (addBtn) addBtn.addEventListener('click', () => openEventForm({ day: state.calDay }));
  view.querySelectorAll('[data-event]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openEventDetail(b.dataset.event, b.dataset.occ || null); }));
  view.querySelectorAll('[data-hsv]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openHsvMatch(b.dataset.hsv); }));
  view.querySelectorAll('[data-task]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openMessageDetail(b.dataset.task); }));
  // Zeitraster: zur passenden Uhrzeit scrollen
  const sc = $('#tg-scroll', view);
  if (sc) {
    const H = state.calView === 'day' ? 52 : 42;
    const showsToday = state.calView === 'day' ? sameDay(state.calDay, today) : sameDay(weekStartOf(state.calDay), weekStartOf(today));
    const [h0, h1] = state.calRange || [0, 24];
    const nowH = new Date().getHours();
    // gekürzt: von oben beginnen (außer „jetzt“ liegt heute mitten im Bereich) · ganzer Tag: wie bisher
    const target = state.calFull ? (showsToday ? nowH - 1 : 7) : (showsToday && nowH > h0 && nowH < h1 ? nowH - 1 : h0);
    sc.scrollTop = Math.max(0, (target - h0) * H);
  }
  view.querySelectorAll('[data-tg-full]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); state.calFull = !state.calFull; render(); }));
  // Wischen wechselt Monat / Woche / Tag
  const sw = $('.cal-swipe', view);
  let sx = null, sy = null;
  sw.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  sw.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftCal(dx < 0 ? 1 : -1);
  });
}

function shiftCal(n) {
  if (state.calView === 'month') {
    const m = state.calMonth;
    state.calMonth = new Date(m.getFullYear(), m.getMonth() + n, 1);
    const sel = state.calDay;
    if (!sel || sel.getMonth() !== state.calMonth.getMonth() || sel.getFullYear() !== state.calMonth.getFullYear()) {
      const t = startOfDay(new Date());
      state.calDay = t.getMonth() === state.calMonth.getMonth() && t.getFullYear() === state.calMonth.getFullYear() ? t : state.calMonth;
    }
  } else {
    state.calDay = addDays(state.calDay, n * (state.calView === 'week' ? 7 : 1));
    state.calMonth = new Date(state.calDay.getFullYear(), state.calDay.getMonth(), 1);
  }
  render();
}

/* ---- Termin / Erinnerung anlegen & bearbeiten ----------------------- */

const toDateInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function reminderRowHtml(allDay, spec = null) {
  const opts = allDay ? REMINDERS_ALLDAY : REMINDERS_TIMED;
  const v = spec ? specToValue(spec) : 'none';
  return `<div class="rem-row">
    <select class="rem-sel" aria-label="Hinweis">${opts.map(([k, l]) => `<option value="${k}"${k === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
    <label class="rem-days"${v === 'd:custom' ? '' : ' hidden'}>Tage vorher
      <input type="number" class="rem-d dt" min="-365" max="365" step="1" value="${Number(spec?.d) || 0}" aria-label="Tage vor dem jeweiligen Vorkommen">
    </label>
    <input type="time" class="rem-h dt" value="${esc(spec && spec.k === 'day' && spec.h ? spec.h : '09:00')}"${v.startsWith('d:') ? '' : ' hidden'} aria-label="Uhrzeit des Hinweises">
    <input type="datetime-local" class="rem-at dt"${spec && spec.k === 'custom' ? ` value="${toLocalInput(new Date(spec.at))}"` : ' hidden'} aria-label="Hinweis am">
    <button type="button" class="rem-del" aria-label="Hinweis entfernen">✕</button>
    <div class="rem-wd" hidden><span>an:</span>${WEEKDAYS.map((label, i) => `<label class="rem-wd-day"><input type="checkbox" value="${i + 1}"${!Array.isArray(spec?.days) || spec.days.includes(i + 1) ? ' checked' : ''}><span>${label}</span></label>`).join('')}</div>
  </div>`;
}

function repeatFieldHtml(rec) {
  const p = repeatPreset(rec);
  return `<div class="field rep-field"><span>Wiederholen</span>
    <select name="rep" class="rem-sel">
      ${[['none', 'Nie'], ['daily', 'Täglich'], ['weekly', 'Wöchentlich'], ['weekdays', 'An ausgewählten Wochentagen'], ['biweekly', 'Alle 14 Tage'], ['monthly', 'Monatlich'], ['custom', 'Benutzerdefiniert …']]
        .map(([k, l]) => `<option value="${k}"${k === p ? ' selected' : ''}>${l}</option>`).join('')}
    </select>
    <fieldset class="rep-days"${p === 'weekdays' ? '' : ' hidden'}><legend>Wochentage</legend>
      ${WEEKDAYS.map((label, i) => `<label><input type="checkbox" name="weekday" value="${i + 1}"${rec?.weekdays?.includes(i + 1) ? ' checked' : ''}>${label}</label>`).join('')}
    </fieldset>
    <div class="rep-custom"${p === 'custom' ? '' : ' hidden'}>alle
      <input type="number" name="repN" min="1" max="365" value="${rec && p === 'custom' ? rec.n : 2}" inputmode="numeric">
      <select name="repU" class="rem-sel">${[['day', 'Tage'], ['week', 'Wochen'], ['month', 'Monate']].map(([k, l]) => `<option value="${k}"${rec && rec.u === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
    </div>
    <div class="rep-end"${p === 'none' ? ' hidden' : ''}>
      <select name="repEnd" class="rem-sel"><option value="never"${rec && rec.until ? '' : ' selected'}>♾️ Ohne Ende – läuft, bis du es löschst</option><option value="until"${rec && rec.until ? ' selected' : ''}>📅 Endet am …</option></select>
      <input type="date" name="repUntil" class="dt"${rec && rec.until ? ` value="${rec.until}"` : ' hidden'}>
    </div>
  </div>`;
}

/** Bei wiederkehrenden Einträgen: nur dieser oder alle folgenden? */
function askSeriesScope(ev, action) {
  if (!ev.recurrence) return Promise.resolve('all');
  const first = Date.parse(ev.occ || ev.startAt) <= Date.parse(ev.seriesStart || ev.startAt);
  return dsChoose(`Das ist ein wiederkehrender ${isTodo(ev) ? 'Eintrag' : 'Termin'}. Was möchtest du ${action}?`, [
    { label: `Nur diesen (${new Date(ev.occ || ev.startAt).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })})`, value: 'one' },
    { label: first ? 'Die ganze Serie' : 'Diesen und alle folgenden', value: 'following' },
    { label: 'Abbrechen', value: null },
  ]);
}

async function deleteEventFlow(inst, after) {
  const scope = await askSeriesScope(inst, 'löschen');
  if (!scope) return;
  if (scope === 'all' && !(await dsAsk(`„${inst.title}“ wirklich löschen?${isTodo(inst) ? '' : ' Eingeladene sehen den Termin dann auch nicht mehr.'}`, { yes: 'Löschen', danger: true }))) return;
  try {
    if (scope === 'one') must(await sb.rpc('event_exclude', { p_event: inst.id, p_occ: inst.occ }));
    else if (scope === 'following') must(await sb.rpc('event_split', { p_event: inst.id, p_occ: inst.occ }));
    else must(await sb.from('events').delete().eq('id', inst.id));
    await loadEvents().catch(() => {});
    if (after) after();
    render();
    toast(scope === 'one' ? '🗑️ Dieser Termin wurde entfernt.' : scope === 'following' ? '🗑️ Dieser und alle folgenden wurden entfernt.' : '🗑️ Gelöscht.');
  } catch (ex) { toast(ex.message); }
}

async function editEventFlow(inst, before) {
  const scope = await askSeriesScope(inst, 'bearbeiten');
  if (!scope) return;
  if (before) before();
  openEventForm({ event: inst, scope });
}

function openEventForm({ day = null, event = null, kind = null, hour = null, scope = 'all', fromInfo = null } = {}) {
  const ev = event;
  const todo = (ev ? ev.kind : kind) === 'todo';
  const tone = ev?.reminders.find(r => Object.hasOwn(ALARM_TONES, r.tone))?.tone;
  const alarm = kind === 'alarm' || Boolean(tone);
  const now = new Date();
  // Aus einer Info: Titel, Text, Zeitpunkt und Personen übernehmen
  const info = !ev && fromInfo ? fromInfo : null;
  let infoAllDay = false, infoStart = null, infoEnd = null;
  if (info) {
    const s0 = info.eventAt ? new Date(info.eventAt) : null;
    const e0 = info.endAt ? new Date(info.endAt) : null;
    const meaningful = s0 && (e0 || Date.parse(info.eventAt) > Date.parse(info.createdAt) + 5 * 60e3) && (e0 || s0).getTime() > now.getTime() - 3600e3;
    if (meaningful) {
      infoStart = s0;
      infoEnd = e0 && e0 > s0 ? e0 : new Date(s0.getTime() + 3600e3);
      infoAllDay = s0.getHours() === 0 && s0.getMinutes() === 0 && (!e0 || (e0.getHours() === 23 && e0.getMinutes() >= 59));
    }
  }
  const base = day || (infoStart ? startOfDay(infoStart) : startOfDay(new Date()));
  let start, end;
  if (ev) { start = new Date(ev.startAt); end = new Date(ev.endAt); } else if (infoStart) { start = infoStart; end = infoEnd; } else {
    const h = hour != null ? hour : sameDay(base, startOfDay(now)) ? Math.min(now.getHours() + 1, 23) : 10;
    start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, 0);
    end = new Date(start.getTime() + 3600e3);
  }
  // Erinnerungen sind immer ganztägig – die Uhrzeit kommt über den Hinweis
  const allDay = todo ? true : ev ? ev.allDay : infoStart ? infoAllDay : false;
  const infoPeople = info ? [...new Set([info.authorId, ...info.assignees])].filter((id) => id !== state.me.id) : [];
  const invited = ev ? invitesOf(ev).map((i) => i.userId) : infoPeople;
  const infoDesc = info ? [info.description, `– aus der Info von ${nameOf(info.authorId, '?')} (${formatDateTime(info.createdAt)})`].filter(Boolean).join('\n\n') : '';
  const others = state.users.filter((u) => u.id !== state.me.id);
  const rems = ev && ev.reminders.length ? ev.reminders : [todo ? { k: 'day', d: 0, h: '09:00' } : null];
  // „Nur dieser“: aus der Serie lösen → ohne Wiederholung
  const rec = ev && scope !== 'one' ? ev.recurrence : null;
  const noun = alarm ? 'Wecker' : todo ? 'Erinnerung' : 'Termin';

  openModal(
    `<div class="modal-head ev-form-head"><h2>${ev ? `${noun} bearbeiten` : alarm ? 'Pokégear-Wecker stellen' : todo ? 'Neue Erinnerung' : 'Neuer Termin'}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
     ${info ? `<div class="ds-say static from-info"><span class="ds-say-name">Aus Info</span><p class="ds-say-text">Titel, Text${infoStart ? ', Zeit' : ''} und Personen habe ich aus „${esc(info.title)}“ übernommen. Prüfe kurz alles und tippe auf „Anlegen“.</p></div>` : ''}
     ${ev && ev.recurrence ? `<p class="hint scope-hint">🔁 ${scope === 'one' ? 'Du änderst nur diesen einen Termin – er wird aus der Serie gelöst.' : 'Du änderst diesen und alle folgenden Termine der Serie.'}</p>` : ''}
     <form class="form" id="ev-form" novalidate>
       ${todo ? assigneePickerHtml('Für wen?', ev ? ev.assignees : [state.me.id]) : ''}
       ${alarm ? `<label class="field"><span>Weckmelodie</span><select name="tone" class="rem-sel">${Object.entries(ALARM_TONES).map(([id, t]) => `<option value="${id}"${tone === id ? ' selected' : ''}>${t.name}</option>`).join('')}</select></label>
       <button type="button" class="btn small" id="alarm-preview">♫ Anhören</button>
       <p class="hint">Die Melodie spielt in der geöffneten App nach dem ersten Antippen. Bei geschlossener App erhältst du mit aktivierten Push-Mitteilungen den Benachrichtigungston deines Geräts.</p>` : ''}
       <label class="field"><span>Titel</span><input name="title" maxlength="120" required placeholder="${todo ? 'z. B. Blumen gießen' : 'z. B. Zahnarzt'}" value="${esc(ev ? ev.title : info ? info.title : alarm ? 'Pokégear-Wecker' : '')}"></label>
       ${todo ? '' : `<label class="field"><span>Ort</span><input name="location" maxlength="200" placeholder="optional" value="${esc(ev ? ev.location : '')}"></label>`}
       <label class="field"><span>Beschreibung</span><textarea name="description" maxlength="4000" placeholder="optional">${esc(ev ? ev.description : infoDesc)}</textarea></label>
       ${photoPickerHtml()}
       <div class="toggle-row"${todo || alarm ? ' hidden' : ''}><span>Ganztägig</span>${switchToggle('allDay', allDay)}</div>
       ${todo ? '<p class="hint tight">🔔 Erinnerungen gelten für den ganzen Tag. Wann du erinnert wirst, stellst du unten beim Hinweis ein – eine Uhrzeit kannst du auch in Titel oder Beschreibung schreiben.</p>' : ''}
       <div class="ev-times">
         <label class="field"><span id="ev-start-label">${alarm ? 'Weckzeit' : todo ? 'Am / ab' : 'Beginn'}</span><input name="start" class="dt" type="${allDay ? 'date' : 'datetime-local'}" value="${allDay ? toDateInput(start) : toLocalInput(start)}"></label>
         <label class="field" id="ev-end-field"${alarm ? ' hidden' : ''}><span id="ev-end-label">${todo ? 'Bis' : 'Ende'}</span><input name="end" class="dt" type="${allDay ? 'date' : 'datetime-local'}" value="${allDay ? toDateInput(end) : toLocalInput(end)}"></label>
       </div>
       ${repeatFieldHtml(rec)}
       ${!alarm ? `<details class="attachment-picker">
         <summary>Notizen einbetten</summary>
         <div class="toggle-row live-toggle"><span>✏️ Zur Bearbeitung freigeben</span>${switchToggle('eventNotesLive', Boolean(ev?.attachedNotes?.some((n) => n.live)))}</div>
         <p class="hint">An: alle sehen den aktuellen Stand und können die Notiz bearbeiten – Häkchen gelten dann für die Notiz selbst. Aus: die Notiz wird fest eingebettet, und bei jeder Wiederholung beginnt eine neue Checkliste.</p>
         ${(ev?.attachedNotes || []).map(n => attachmentChoice('keepEventNote', n.id, n.title || 'Ohne Überschrift', true)).join('')}
         ${state.notes.map(n => attachmentChoice('eventNote', n.id, n.title || 'Ohne Überschrift')).join('')}
         ${!state.notes.length && !ev?.attachedNotes.length ? '<p class="hint">Lege zuerst unter Notizen eine Liste an.</p>' : ''}
       </details>` : ''}
       ${!todo && others.length ? `<div class="field"><span>Einladen</span>
         <div class="ev-invite">${others.map((u) => `<label class="ev-inv" style="--c:${GENDER_COLORS[u.gender] || GENDER_COLORS.both}">
           <input type="checkbox" name="invite" value="${esc(u.id)}"${invited.includes(u.id) ? ' checked' : ''}>
           <span>${figureImg(u, 'head')}${esc(u.firstName)}</span></label>`).join('')}</div>
         <p class="hint">Eingeladene bekommen die Einladung auf ihr Dashboard. Nach der Zusage gelten die Hinweise auch für sie.</p>
       </div>` : ''}
       <div class="field"${alarm ? ' hidden' : ''}><span>Hinweise</span>
         <div class="rem-list" id="rem-list">${rems.map((r) => reminderRowHtml(allDay, r)).join('')}</div>
         <button type="button" class="btn small rem-add" id="rem-add">＋ Hinweis</button>
         <p class="hint">${todo ? 'Hinweise kommen als Benachrichtigung an alle, für die die Erinnerung ist.' : 'Hinweise kommen als Benachrichtigung der App – für dich und alle, die zugesagt haben.'}</p>
       </div>
       <p class="hint" id="repeat-reminder-hint"${rec ? '' : ' hidden'}>Die Hinweise gelten bei jeder Wiederholung. Ein frei gewähltes Datum wird als Abstand zum ersten Tag übernommen und bei jedem weiteren Vorkommen zur gleichen Uhrzeit erinnert.</p>
       <button type="button" class="btn small" id="ev-push">🔔 Handy-Benachrichtigungen aktivieren</button>
       <p class="error" id="ev-error"></p>
       <div class="modal-actions">
         ${ev ? '<button type="button" class="btn danger" id="ev-delete">Löschen</button>' : ''}
         <button type="button" class="btn" data-close>Abbrechen</button>
         <button type="submit" class="btn primary">${ev ? 'Speichern' : 'Anlegen'}</button>
       </div>
     </form>`,
    {
      onMount: (modal, close) => {
        const form = $('#ev-form', modal);
        const photos = mountPhotoPicker(form, ev?.hasPhotos ? readCardPhotos('event', ev.id) :
          info?.hasPhotos ? readCardPhotos('message', info.id) : []);
        if (alarm) $('#alarm-preview', modal).onclick = () => playAlarm(form.elements.tone.value);
        $('#ev-push', modal).onclick = enablePush;
        const remList = $('#rem-list', modal);
        const isAllDay = () => form.elements.allDay.checked;
        const readStart = () => {
          const v = form.elements.start.value;
          if (!v) return null;
          return isAllDay() ? new Date(`${v}T00:00:00`) : new Date(v);
        };
        const syncCustomMax = () => {
          const s = readStart();
          remList.querySelectorAll('.rem-at').forEach((i) => { if (s) i.max = toLocalInput(isAllDay() ? new Date(s.getFullYear(), s.getMonth(), s.getDate(), 23, 59) : s); });
        };
        const syncRows = () => {
          remList.querySelectorAll('.rem-row').forEach((row) => {
            row.querySelector('.rem-at').hidden = row.querySelector('.rem-sel').value !== 'custom';
            row.querySelector('.rem-h').hidden = !row.querySelector('.rem-sel').value.startsWith('d:');
            row.querySelector('.rem-days').hidden = row.querySelector('.rem-sel').value !== 'd:custom';
            row.querySelector('.rem-del').hidden = remList.children.length <= 1;
            // Wiederholung an Wochentagen: Hinweis gilt an den angehakten Tagen (nur die gewählten Wochentage stehen zur Wahl)
            const wd = row.querySelector('.rem-wd');
            const chosen = form.elements.rep.value === 'weekdays' ? [...form.querySelectorAll('[name=weekday]:checked')].map((i) => i.value) : [];
            wd.hidden = chosen.length < 2 || row.querySelector('.rem-sel').value === 'none';
            wd.querySelectorAll('.rem-wd-day').forEach((l) => { l.hidden = !chosen.includes(l.querySelector('input').value); });
          });
          $('#rem-add', modal).hidden = remList.children.length >= 6;
          syncCustomMax();
        };
        // Wiederholen
        const syncRepeat = () => {
          const v = form.elements.rep.value;
          $('#repeat-reminder-hint', modal).hidden = v === 'none';
          $('.rep-days', modal).hidden = v !== 'weekdays';
          $('.rep-custom', modal).hidden = v !== 'custom';
          $('.rep-end', modal).hidden = v === 'none';
          form.elements.repUntil.hidden = form.elements.repEnd.value !== 'until';
          // Wiederholung: „Bis/Ende“ gilt nur für das einzelne Vorkommen – das Ende der Serie steht unten
          const recurring = v !== 'none';
          if (!alarm) {
            $('#ev-start-label', modal).textContent = recurring ? (todo ? 'Ab' : 'Erstes Mal') : (todo ? 'Am / ab' : 'Beginn');
            $('#ev-end-label', modal).textContent = recurring ? (todo ? 'Bis (jeweils)' : 'Ende (jeweils)') : (todo ? 'Bis' : 'Ende');
            if (todo) $('#ev-end-field', modal).hidden = recurring;
            if (todo && recurring) form.elements.end.value = form.elements.start.value;
          }
          if (!form.elements.repUntil.hidden && !form.elements.repUntil.value) {
            const s = readStart() || base;
            form.elements.repUntil.value = toDateInput(new Date(s.getFullYear(), s.getMonth() + 3, s.getDate()));
          }
        };
        form.elements.rep.addEventListener('change', () => { syncRepeat(); syncRows(); });
        form.elements.start.addEventListener('change', () => { if (todo && form.elements.rep.value !== 'none') form.elements.end.value = form.elements.start.value; });
        syncRepeat();
        form.querySelectorAll('[name=weekday]').forEach((i) => i.addEventListener('change', syncRows));
        form.elements.repEnd.addEventListener('change', syncRepeat);
        form.elements.allDay.addEventListener('change', () => {
          const s = readStart() || base;
          const eRaw = form.elements.end.value;
          const e = eRaw ? (form.elements.end.type === 'date' ? new Date(`${eRaw}T00:00:00`) : new Date(eRaw)) : s;
          const ad = isAllDay();
          form.elements.start.type = ad ? 'date' : 'datetime-local';
          form.elements.end.type = ad ? 'date' : 'datetime-local';
          if (ad) { form.elements.start.value = toDateInput(s); form.elements.end.value = toDateInput(e); } else {
            const st = new Date(s.getFullYear(), s.getMonth(), s.getDate(), 10, 0);
            form.elements.start.value = toLocalInput(st);
            form.elements.end.value = toLocalInput(new Date(Math.max(st.getTime() + 3600e3, new Date(e.getFullYear(), e.getMonth(), e.getDate(), 11, 0).getTime())));
          }
          lastVal.start = form.elements.start.value; lastVal.end = form.elements.end.value;
          const n = remList.children.length;
          remList.innerHTML = Array.from({ length: n }, () => reminderRowHtml(ad)).join('');
          syncRows();
        });
        // iOS „Zurücksetzen“ im Datums-Rad leert das Feld – dann den letzten Wert wiederherstellen
        const lastVal = { start: form.elements.start.value, end: form.elements.end.value };
        const keepFilled = (name) => {
          const el = form.elements[name];
          if (el.value) { lastVal[name] = el.value; return; }
          const other = form.elements[name === 'start' ? 'end' : 'start'].value;
          el.value = lastVal[name] && (lastVal[name].length === other.length || !other) ? lastVal[name] : other;
          lastVal[name] = el.value;
        };
        ['start', 'end'].forEach((name) => {
          form.elements[name].addEventListener('blur', () => keepFilled(name));
          form.elements[name].addEventListener('change', () => { if (!form.elements[name].value) keepFilled(name); });
        });
        form.elements.end.addEventListener('change', () => { if (form.elements.end.value) lastVal.end = form.elements.end.value; });
        form.elements.start.addEventListener('change', () => {
          const s = readStart();
          if (!s) return;
          lastVal.start = form.elements.start.value;
          const eRaw = form.elements.end.value;
          const e = eRaw ? (isAllDay() ? new Date(`${eRaw}T00:00:00`) : new Date(eRaw)) : null;
          if (!e || e < s) form.elements.end.value = isAllDay() ? toDateInput(s) : toLocalInput(new Date(s.getTime() + 3600e3));
          syncCustomMax();
        });
        remList.addEventListener('change', (e) => {
          if (e.target.classList.contains('rem-sel')) {
            const row = e.target.closest('.rem-row');
            const at = row.querySelector('.rem-at');
            if (e.target.value === 'custom' && !at.value) {
              const s = readStart() || new Date();
              at.value = toLocalInput(new Date(s.getTime() - 3600e3));
            }
            syncRows();
          }
        });
        remList.addEventListener('click', (e) => {
          const del = e.target.closest('.rem-del');
          if (del) { del.closest('.rem-row').remove(); syncRows(); }
        });
        $('#rem-add', modal).addEventListener('click', () => {
          remList.insertAdjacentHTML('beforeend', reminderRowHtml(isAllDay()));
          syncRows();
        });
        syncRows();
        const delBtn = $('#ev-delete', modal);
        if (delBtn) delBtn.addEventListener('click', () => deleteEventFlow(ev, close));
        if (!ev && !isIos) form.elements.title.focus();

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const err = $('#ev-error', modal);
          err.textContent = '';
          const title = form.elements.title.value.trim();
          if (!title) { err.textContent = 'Bitte einen Titel angeben.'; return; }
          const ad = isAllDay();
          keepFilled('start'); keepFilled('end');
          const sv = form.elements.start.value, evv = form.elements.end.value;
          if (!sv || !evv) { err.textContent = 'Bitte Beginn und Ende angeben.'; return; }
          const s = ad ? new Date(`${sv}T00:00:00`) : new Date(sv);
          const en = alarm ? new Date(s) : ad ? new Date(`${evv}T23:59:59`) : new Date(evv);
          if (en < s) { err.textContent = 'Das Ende liegt vor dem Beginn.'; return; }
          const selectedStart = new Date(s);
          // Wiederholung
          let recurrence = null;
          const rv = form.elements.rep.value;
          if (rv !== 'none') {
            recurrence = rv === 'custom'
              ? { u: form.elements.repU.value, n: Math.max(1, Math.min(365, Number(form.elements.repN.value) || 1)) }
              : { ...REPEAT_PRESETS[rv] };
            if (rv === 'weekdays') {
              const weekdays = [...form.querySelectorAll('[name=weekday]:checked')].map(input => Number(input.value));
              if (!weekdays.length) { err.textContent = 'Wähle mindestens einen Wochentag.'; return; }
              recurrence = { u: 'week', n: 1, weekdays };
              let offset = 0;
              while (!weekdays.includes(((s.getDay() + offset) % 7) || 7)) offset++;
              en.setDate(en.getDate() + offset);
              s.setDate(s.getDate() + offset);
            }
            if (form.elements.repEnd.value === 'until') {
              if (!form.elements.repUntil.value) { err.textContent = 'Bitte angeben, wann die Wiederholung endet.'; return; }
              if (new Date(`${form.elements.repUntil.value}T23:59:59`) < s) { err.textContent = 'Das Ende der Wiederholung liegt vor dem Beginn.'; return; }
              recurrence.until = form.elements.repUntil.value;
            }
          }
          const reminders = [];
          for (const row of remList.querySelectorAll('.rem-row')) {
            const v = row.querySelector('.rem-sel').value;
            if (v === 'none') continue;
            if (v === 'custom') {
              const at = row.querySelector('.rem-at').value;
              if (!at) { err.textContent = 'Bitte für den benutzerdefinierten Hinweis Datum und Uhrzeit wählen.'; return; }
              const atD = new Date(at);
              if (atD > (ad ? en : s)) { err.textContent = ad ? 'Ein Hinweis darf nicht nach dem Tag liegen.' : 'Ein Hinweis darf nicht nach dem Beginn liegen.'; return; }
              if (recurrence) {
                const dayNumber = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
                reminders.push({ k: 'day', d: dayNumber(selectedStart) - dayNumber(atD), h: at.slice(11, 16) });
              } else reminders.push({ k: 'custom', at: atD.toISOString() });
            } else if (v.startsWith('o:')) reminders.push({ k: 'offset', m: Number(v.slice(2)) });
            else if (v.startsWith('d:')) {
              const days = v === 'd:custom' ? Number(row.querySelector('.rem-d').value) : Number(v.slice(2));
              if (!Number.isInteger(days) || Math.abs(days) > 365) { err.textContent = 'Bitte einen gültigen Tagesabstand bis 365 Tage eingeben.'; return; }
              reminders.push({ k: 'day', d: days, h: (row.querySelector('.rem-h').value || '09:00').slice(0, 5) });
            }
          }
          // Hinweise nur an bestimmten Wochentagen
          if (recurrence?.weekdays && recurrence.weekdays.length > 1) {
            let idx = 0;
            for (const row of remList.querySelectorAll('.rem-row')) {
              if (row.querySelector('.rem-sel').value === 'none') continue;
              const days = [...row.querySelectorAll('.rem-wd-day input:checked')].map((i) => Number(i.value)).filter((d) => recurrence.weekdays.includes(d));
              if (!days.length) { err.textContent = 'Wähle für jeden Hinweis mindestens einen Wochentag.'; return; }
              if (reminders[idx] && days.length < recurrence.weekdays.length) reminders[idx].days = days.sort();
              idx++;
            }
          }
          if (alarm) {
            if (s <= new Date() && !recurrence) { err.textContent = 'Wähle eine Weckzeit in der Zukunft.'; return; }
            reminders.splice(0, reminders.length, { k: 'offset', m: 0, tone: form.elements.tone.value });
          }
          const unique = [...new Map(reminders.map((r) => [JSON.stringify(r), r])).values()];
          const invitees = [...form.querySelectorAll('[name=invite]:checked')].map((i) => i.value);
          const assignees = [...form.querySelectorAll('[name=assignee]:checked')].map((i) => i.value);
          if (todo && !assignees.length) { err.textContent = 'Bitte auswählen, für wen die Erinnerung ist.'; return; }
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            // Serie: „nur dieser“ → Vorkommen ausnehmen + Einzeltermin; „dieser und folgende“ (nicht der erste) → Serie teilen + neue Serie
            const split = ev?.recurrence && (scope === 'one' || (scope === 'following' && Date.parse(ev.occ) > Date.parse(ev.seriesStart)));
            const targetId = split ? null : ev?.id || null;
            const row = must(await sb.rpc('save_event_with_notes', {
              p_notes_revision: ev?.notesRevision || 0,
              p_notes: !alarm ? [
                ...[...form.querySelectorAll('[name=keepEventNote]:checked')].map(input => ({ keep: input.value, live: Boolean(form.elements.eventNotesLive?.checked) })),
                ...[...form.querySelectorAll('[name=eventNote]:checked')].map(input => {
                  const note = state.notes.find(n => n.id === input.value);
                  const live = Boolean(form.elements.eventNotesLive?.checked);
                  return { note_id: note.id, updated_at: note.updatedAt, check_count: live ? 0 : snapshotNote(note).note_checks.length, live };
                }),
              ] : (ev?.attachedNotes || []).map(note => ({ keep: note.id })),
              p_photos: await photos.read(), p_split_id: split ? ev.id : null, p_split_occ: split ? ev.occ : null, p_single: scope === 'one',
              p_id: targetId, p_title: title, p_location: todo ? '' : form.elements.location.value,
              p_description: form.elements.description.value.trim(), p_all_day: ad,
              p_start: s.toISOString(), p_end: en.toISOString(), p_reminders: unique, p_invitees: todo ? [] : invitees,
              p_kind: todo ? 'todo' : 'event', p_assignees: todo ? assignees : [], p_recurrence: recurrence,
            }));
            const saved = mapEvent(row);
            if (!alarm && form.elements.eventNotesLive?.checked) {
              const ids = [...form.querySelectorAll('[name=eventNote]:checked')].map((i) => i.value)
                .concat((saved.attachedNotes || []).map((n) => n.source).filter(Boolean));
              if (ids.length) await shareLiveNotes([...new Set(ids)], [state.me.id, ...(todo ? assignees : invitees)]);
            }
            if (info && state.me && !readOf(info)) { await markInfo(info); }
            await loadEvents().catch(() => {});
            const fresh = targetId ? invitees.filter((id) => !invited.includes(id)) : invitees;
            if (todo || fresh.length || ev) invokeQuiet({ action: 'event', eventId: saved.id, invited: fresh, changed: Boolean(ev) });
            close();
            state.calDay = startOfDay(s);
            state.calMonth = new Date(s.getFullYear(), s.getMonth(), 1);
            render();
            if (ev) toast(todo ? '🔔 Erinnerung gespeichert.' : '📅 Termin gespeichert.');
            else catchAnimation(alarm ? 'Wecker gestellt!' : todo ? 'Erinnerung gesetzt!' : fresh.length ? 'Termin & Einladung raus!' : 'Termin eingetragen!');
          } catch (ex) {
            err.textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

/* ---- Termin ansehen -------------------------------------------------- */

const INVITE_STATUS = { pending: '⏳ Eingeladen – Antwort offen', accepted: '✅ Zugesagt', declined: '❌ Abgesagt' };

function eventDetailHtml(ev) {
  const owner = userById(ev.ownerId);
  const mine = ev.ownerId === state.me.id;
  const inv = myInvite(ev);
  const todo = isTodo(ev);
  const done = todo && doneInfo(ev);
  const comments = state.eventComments.filter((c) => c.eventId === ev.id);
  const people = eventPeople(ev);
  const gname = GENDER_NAMES[eventGenders(ev).length > 1 ? 'both' : eventGenders(ev)[0] || 'both'];
  return `<div class="ev-detail${todo ? ' is-todo' : ''}" style="--c:${eventColor(ev)}">
    <div class="ev-banner">
      <div class="ev-banner-sprites">${eventSprites(ev)}</div>
      <div class="ev-banner-text">
        <span class="ev-tag">${ev.reminders.some(r => Object.hasOwn(ALARM_TONES, r.tone)) ? '⏰ POKÉGEAR-WECKER' : todo ? '🔔 ERINNERUNG' : '📅 TERMIN'} · ${esc(gname)}</span>
        <h2>${done ? '✓ ' : ''}${esc(ev.title)}</h2>
      </div>
      <button class="icon-btn" data-close aria-label="Schließen">✕</button>
    </div>
    <div class="ev-rows">
      <div class="ev-row"><span>🕒</span><b>${esc(eventTimeText(ev))}</b></div>
      ${ev.recurrence ? `<div class="ev-row"><span>🔁</span><b>${esc(recurrenceLabel(ev.recurrence))}</b></div>` : ''}
      ${ev.location ? `<div class="ev-row"><span>📍</span><b>${esc(ev.location)}</b></div>` : ''}
      ${ev.description ? `<div class="ev-row"><span>📝</span><p>${esc(ev.description)}</p></div>` : ''}
      ${cardPhotosHtml('event', ev)}
      <div class="ev-row"><span>👤</span><div class="ev-people">
        ${todo ? `<div>Für ${people.map((u) => esc(u.id === state.me.id ? 'dich' : u.firstName)).join(' & ')} <small>· von ${esc(owner ? owner.firstName : '?')}</small></div>`
          : `<div>${owner ? esc(fullName(owner)) : 'Unbekannt'} <small>· Ersteller</small></div>
        ${invitesOf(ev).map((i) => { const u = userById(i.userId); return `<div>${esc(u ? fullName(u) : '?')} <small>· ${INVITE_STATUS[i.status]}</small></div>`; }).join('')}`}
      </div></div>
      ${done ? `<div class="ev-row"><span>✅</span><b>Erledigt von ${esc(nameOf(done.by, 'jemandem'))} · ${esc(formatDateTime(done.at))} Uhr</b></div>` : ''}
      ${ev.reminders.length ? `<div class="ev-row"><span>🔔</span><div class="ev-people">${ev.reminders.map((r) => `<div>${esc(reminderLabel(r, ev.allDay))}</div>`).join('')}
        <small class="hint">${ev.recurrence ? 'Gilt bei jeder Wiederholung. ' : ''}${todo ? 'Gilt für alle, für die die Erinnerung ist.' : mine || (inv && inv.status === 'accepted') ? 'Gilt auch für dich.' : 'Gilt nur für den Ersteller und alle, die zugesagt haben.'}</small></div></div>` : ''}
    </div>
    ${ev.attachedNotes.map((note, i) => attachedNoteHtml(ev, note, i, 'event')).join('')}
    ${todo && ev.needsDone && todoResponsible(ev) ? `<div class="ev-answer"><span>${done ? 'Schon erledigt.' : eventNotesIncomplete(ev) ? 'Erst alle Listenpunkte abhaken.' : 'Noch offen.'}</span>
      <div class="ev-answer-btns"><button type="button" class="btn ${done ? '' : 'primary'}" data-todo-toggle="${done ? '0' : '1'}"${!done && eventNotesIncomplete(ev) ? ' disabled' : ''}>${done ? '↩️ Wieder öffnen' : '✓ Erledigt'}</button></div></div>` : ''}
    ${inv ? `<div class="ev-answer">
      ${inv.status === 'pending' ? '<span>Du bist eingeladen:</span>' : `<span>${INVITE_STATUS[inv.status]}</span>`}
      <div class="ev-answer-btns">
        ${inv.status !== 'accepted' ? `<button type="button" class="btn primary" data-respond="1">✅ Zusagen</button>` : ''}
        ${inv.status !== 'declined' ? `<button type="button" class="btn" data-respond="0">❌ Absagen</button>` : ''}
      </div>
    </div>` : ''}
    <div class="ev-comments">
      <h3>Kommentare</h3>
      ${comments.length ? comments.map((c) => { const u = userById(c.authorId); const own = c.authorId === state.me.id; return `<div class="comment${own ? ' own' : ''}">
        <span class="c-head"><b>${esc(u ? u.firstName : '?')}</b> · <span>${esc(relative(c.createdAt))}</span>${own ? ` <button class="c-del" data-del-ev-comment="${esc(c.id)}" aria-label="Kommentar löschen">✕</button>` : ''}</span>
        <p>${esc(c.body)}</p></div>`; }).join('') : '<p class="hint">Noch keine Kommentare.</p>'}
      <form class="comment-form" id="ev-comment-form">
        <input name="body" maxlength="1000" placeholder="Kommentar schreiben …" autocomplete="off" aria-label="Kommentar">
        <button class="btn small primary" type="submit">Senden</button>
      </form>
    </div>
    ${mine ? '<div class="modal-actions"><button type="button" class="btn danger" id="ev-del">Löschen</button><button type="button" class="btn primary" id="ev-edit">✏️ Bearbeiten</button></div>' : ''}
  </div>`;
}

function openEventById(id, occ = null) {
  const go = () => (state.events.some((e) => e.id === id) ? openEventDetail(id, occ) : toast('Diesen Eintrag gibt es nicht mehr.'));
  if (state.eventsLoaded) go(); else loadEvents().then(go).catch((e) => toast(e.message));
}

function eventNoteChecks(ev, note) {
  const occ = Date.parse(ev.occ || ev.startAt);
  const rows = state.eventNoteChecks.filter(c => c.event_id === ev.id && Date.parse(c.occ) === occ && c.note_id === note.id);
  const checked = new Set(rows.filter(c => c.checked).map(c => c.item_index));
  return Array.from({ length: note.checkCount }, (_, i) => checked.has(i));
}
function eventNotesIncomplete(ev) {
  return ev.attachedNotes.some(note => eventNoteChecks(ev, note).includes(false));
}
async function toggleTodoDone(inst, done) {
  if (!(await confirmStep(done ? `„${inst.title}“ als erledigt abhaken?` : `„${inst.title}“ wieder öffnen?`, done ? 'Ja, erledigt' : 'Ja, öffnen'))) return false;
  try {
    must(await sb.rpc('set_event_done', { p_event: inst.id, p_occ: inst.occ || inst.startAt, p_done: done }));
    await loadEvents().catch(() => {});
    render();
    if (done) catchAnimation('Erledigt!');
    return true;
  } catch (ex) { toast(ex.message); return false; }
}

function openEventDetail(id, occ = null) {
  const first = instanceById(id, occ);
  if (!first) return;
  if (markEvCommentsSeen(id) && state.tab === 'start') render();
  const occKey = first.occ;
  openModal(eventDetailHtml(first), {
    cls: 'ev-modal',
    onMount: (modal, close) => {
      const current = () => instanceById(id, occKey);
      const bind = () => {
        const cur = current();
        if (!cur) { close(); return; }
        modal.querySelectorAll('.task-note').forEach((el, i) => {
          const note = cur.attachedNotes[i];
          bindAttachedNote(el, { checks: eventNoteChecks(cur, note) }, note, 0, async (index, checked) => {
            must(await sb.rpc('check_event_note_item', {
              p_event: cur.id, p_occ: cur.occ || cur.startAt, p_note: note.id, p_index: index, p_checked: checked,
            }));
            await loadEvents();
            refresh();
          }, isTodo(cur) ? todoResponsible(cur) && !doneInfo(cur) : cur.ownerId === state.me.id || myInvite(cur)?.status === 'accepted');
        });
        const edit = $('#ev-edit', modal);
        if (edit) edit.addEventListener('click', () => editEventFlow(cur, close));
        const del = $('#ev-del', modal);
        if (del) del.addEventListener('click', () => deleteEventFlow(cur, close));
        modal.querySelectorAll('[data-respond]').forEach((b) => b.addEventListener('click', () => respondEvent(cur.id, b.dataset.respond === '1', b)));
        modal.querySelectorAll('[data-todo-toggle]').forEach((b) => b.addEventListener('click', async () => {
          if (await toggleTodoDone(cur, b.dataset.todoToggle === '1')) refresh();
        }));
        modal.querySelectorAll('[data-del-ev-comment]').forEach((b) => b.addEventListener('click', async () => {
          try {
            must(await sb.from('event_comments').delete().eq('id', b.dataset.delEvComment));
            state.eventComments = state.eventComments.filter((c) => c.id !== b.dataset.delEvComment);
            refresh();
          } catch (ex) { toast(ex.message); }
        }));
        const form = $('#ev-comment-form', modal);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const body = form.elements.body.value.trim();
          if (!body) return;
          form.querySelector('button').disabled = true;
          try {
            const row = must(await sb.from('event_comments').insert({ event_id: cur.id, body }).select().single());
            state.eventComments.push({ id: row.id, eventId: row.event_id, authorId: row.author_id, body: row.body, createdAt: row.created_at });
            invokeQuiet({ action: 'eventComment', commentId: row.id });
            refresh();
            $('#ev-comment-form input', modal).focus();
          } catch (ex) { toast(ex.message); form.querySelector('button').disabled = false; }
        });
      };
      const refresh = () => {
        const cur = current();
        if (!cur) { close(); return; }
        markEvCommentsSeen(id);
        const expanded = [...modal.querySelectorAll('[data-attachment][open]')].map(el => el.dataset.attachment);
        modal.innerHTML = eventDetailHtml(cur);
        modal.querySelectorAll('[data-attachment]').forEach(el => { el.open = expanded.includes(el.dataset.attachment); });
        bind();
      };
      modal.addEventListener('event-remote', refresh);
      bind();
    },
  });
}

async function respondEvent(id, accept, btn) {
  const ev = state.events.find((e) => e.id === id);
  if (!(await confirmStep(`${accept ? 'Zusagen' : 'Absagen'}${ev ? ` für „${ev.title}“` : ''}?`, accept ? 'Ja, zusagen' : 'Ja, absagen'))) return;
  if (btn) btn.disabled = true;
  try {
    const r = must(await sb.rpc('respond_event', { p_event: id, p_accept: accept }));
    const i = state.invites.find((x) => x.eventId === id && x.userId === state.me.id);
    if (i) { i.status = r.status; i.respondedAt = r.responded_at; }
    invokeQuiet({ action: 'eventResponse', eventId: id });
    toast(accept ? '✅ Zugesagt – der Termin steht jetzt auch in deinem Kalender.' : '❌ Abgesagt.');
    render();
    document.querySelectorAll('.modal.ev-modal').forEach((m) => m.dispatchEvent(new Event('event-remote')));
  } catch (e) {
    toast(e.message);
    if (btn) btn.disabled = false;
  }
}

/* ---- Termine & Erinnerungen auf der Startseite ----------------------- */

/** In welchen Start-Bereich gehört ein Termin-Vorkommen? (null = nicht auf Start) */
function eventSection(ev, now = new Date()) {
  const t = now.getTime();
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1), dayAfter = addDays(today, 2);
  const weekEnd = addDays(today, 8); // nächste 7 Tage
  const s = Date.parse(ev.startAt), e = Date.parse(ev.endAt);
  const sd = evStartDay(ev).getTime(), ed = evEndDay(ev).getTime();
  if (e < t && !(ev.allDay && ed >= today.getTime())) return null;      // vorbei
  if (sd < today.getTime() && ed >= tomorrow.getTime()) return 'laufend'; // läuft über mehrere Tage
  if (sd <= today.getTime() && ed >= today.getTime()) return 'heute';
  if (s >= tomorrow.getTime() && s < dayAfter.getTime()) return 'morgen';
  if (s >= dayAfter.getTime() && s < weekEnd.getTime()) return 'woche';
  return null;
}

/** Erinnerung: nach Tag einsortiert; Überfälliges bleibt unter „Heute“, bis es erledigt ist */
function todoSection(inst) {
  const today = startOfDay(new Date());
  const d = evStartDay(inst).getTime(), ed = evEndDay(inst).getTime();
  if (d < today.getTime() && ed < today.getTime()) return 'heute'; // überfällig
  if (d <= today.getTime()) return 'heute';
  const diff = Math.round((d - today.getTime()) / 86400e3);
  if (diff === 1) return 'morgen';
  if (diff < 8) return 'woche';
  return null;
}

/** Alles aus dem Kalender, was auf Start gehört (je Serie das nächste Vorkommen) */
function startEventItems() {
  const today = startOfDay(new Date());
  const out = [];
  for (const ev of state.events) {
    if (isTodo(ev) && ev.needsDone) {
      const list = occurrenceStarts(ev, addDays(today, -60).getTime(), addDays(today, 8).getTime()).map((o) => instanceOf(ev, o))
        .filter((i) => !doneInfo(i));
      const overdue = list.filter((i) => evEndDay(i) < today).pop();
      const next = list.find((i) => evEndDay(i) >= today);
      for (const i of [overdue, next]) {
        if (!i) continue;
        const sec = todoSection(i);
        if (sec) out.push({ ev: i, sec, overdue: i === overdue });
      }
    } else {
      const list = occurrenceStarts(ev, addDays(today, -40).getTime(), addDays(today, 8).getTime()).map((o) => instanceOf(ev, o));
      const seen = new Set();
      for (const i of list) {
        const sec = eventSection(i);
        if (!sec || (ev.recurrence && seen.size)) continue; // Serien: nur das nächste Vorkommen
        seen.add(sec);
        out.push({ ev: i, sec });
      }
    }
  }
  return out;
}

/** Termin als schmale Karte (Ticket-Kante links in Personenfarbe) – Antippen öffnet die Details */
function eventCardHtml(ev, { overdue = false } = {}) {
  if (startLayout() === 'cards') return eventBigCardHtml(ev, overdue);
  if (isTodo(ev)) return todoCardHtml(ev, overdue);
  const inv = myInvite(ev);
  const comments = state.eventComments.filter((c) => c.eventId === ev.id).length;
  const pendingOthers = invitesOf(ev).filter((i) => i.status === 'pending').length;
  const sameDayEv = sameDay(evStartDay(ev), evEndDay(ev));
  const time = ev.allDay ? 'ganztags'
    : sameDayEv ? `${slimWhen(ev.startAt)}${ev.endAt !== ev.startAt ? `–${formatTimeOnly(ev.endAt)}` : ''}`
    : `${slimWhen(ev.startAt)} → ${slimWhen(ev.endAt)}`;
  return `<article class="slim ev-slim" data-event-card="${esc(ev.id)}" data-occ="${esc(ev.occ || '')}" tabindex="0" role="button" style="--c:${eventColor(ev)}">
    <span class="sl-ico sl-heads">${eventHeads(ev, 'sl-head')}</span>
    <div class="sl-main">
      <div class="sl-top"><span class="sl-time">${esc(time)}</span><b class="sl-title">${esc(ev.title)}</b></div>
      ${ev.location || ev.recurrence || (inv && inv.status === 'accepted') || (pendingOthers && ev.ownerId === state.me.id) ? `<div class="sl-meta">
        ${ev.location ? `<span>📍 ${esc(ev.location)}</span>` : ''}
        ${ev.recurrence ? '<span>🔁</span>' : ''}
        ${inv && inv.status === 'accepted' ? '<span>✅ zugesagt</span>' : ''}
        ${pendingOthers && ev.ownerId === state.me.id ? `<span>⏳ ${pendingOthers} offen</span>` : ''}
      </div>` : ''}
    </div>
    <span class="sl-flags">${evUnread(ev) ? `<span class="sl-flag new" title="Neue Kommentare">💬<b>${evUnread(ev)}</b></span>` : ''}</span>
  </article>`;
}

/** Erinnerung mit Erledigt-Knopf als schmale Karte */
function todoCardHtml(ev, overdue) {
  const people = eventPeople(ev);
  const exp = todoExpiry(ev);
  let pill;
  if (exp) pill = `<span class="sl-time exp">⌛ <span data-left-short="${esc(exp.at)}">${esc(timeLeftShort(exp.at))}</span></span>`;
  else if (overdue) pill = `<span class="sl-time over">überfällig · ${esc(evStartDay(ev).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }))}</span>`;
  else if (ev.allDay) pill = `<span class="sl-time">${isTodayIso(ev.startAt) ? 'heute' : esc(evStartDay(ev).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' }))}</span>`;
  else pill = `<span class="sl-time">${esc(slimWhen(ev.startAt))}</span>`;
  return `<article class="slim todo-slim${overdue ? ' overdue' : ''}${exp ? ' expiring' : ''}" data-event-card="${esc(ev.id)}" data-occ="${esc(ev.occ || '')}" tabindex="0" role="button" style="--c:${eventColor(ev)}">
    <span class="sl-ico sl-bell" aria-hidden="true">🔔</span>
    <div class="sl-main">
      <div class="sl-top">${pill}<b class="sl-title">${esc(ev.title)}</b></div>
      <div class="sl-meta"><span class="sl-who">${people.map((u) => `${headImg(u)}${esc(u.id === state.me.id ? 'Du' : u.firstName)}`).join(' & ')}</span>${ev.recurrence ? '<span>🔁</span>' : ''}</div>
    </div>
    ${todoResponsible(ev) ? `<button type="button" class="todo-check" data-todo-done="${esc(ev.id)}" data-occ="${esc(ev.occ || ev.startAt)}" aria-label="Erledigt">✓</button>` : '<span class="sl-flags"></span>'}
  </article>`;
}

function invitationCardsHtml() {
  if (!state.me) return '';
  const now = Date.now();
  const list = state.invites.filter((i) => i.userId === state.me.id && i.status === 'pending')
    .map((i) => state.events.find((e) => e.id === i.eventId))
    .filter((ev) => ev && (ev.recurrence ? nextInstance(ev) : Date.parse(ev.endAt) > now))
    .map((ev) => (ev.recurrence ? nextInstance(ev) : ev));
  if (!list.length) return '';
  return `<section class="invites">${list.map((ev) => {
    const owner = userById(ev.ownerId);
    return `<article class="invite-card" style="--c:${eventColor(ev)}">
      <div class="invite-top"><span class="invite-stamp">📨 EINLADUNG</span><span>von ${esc(owner ? owner.firstName : '?')}</span></div>
      <button type="button" class="invite-main" data-event-card="${esc(ev.id)}">
        <span class="invite-heads">${eventHeads(ev, 'ev-card-head')}</span>
        <span><b>${esc(ev.title)}</b><small>🕒 ${esc(eventTimeText(ev))}${ev.recurrence ? ` · 🔁 ${esc(recurrenceLabel(ev.recurrence))}` : ''}${ev.location ? ` · 📍 ${esc(ev.location)}` : ''}</small></span>
      </button>
      <div class="invite-btns">
        <button type="button" class="btn primary" data-invite-accept="${esc(ev.id)}">✅ Zusagen</button>
        <button type="button" class="btn" data-invite-decline="${esc(ev.id)}">❌ Absagen</button>
      </div>
    </article>`;
  }).join('')}</section>`;
}

function bindEventCards(view) {
  view.querySelectorAll('[data-event-card]').forEach((el) => {
    const open = () => openEventDetail(el.dataset.eventCard, el.dataset.occ || null);
    el.addEventListener('click', (e) => { if (!e.target.closest('[data-todo-done]')) open(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
  view.querySelectorAll('[data-todo-done]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const inst = instanceById(b.dataset.todoDone, b.dataset.occ);
    if (inst) toggleTodoDone(inst, true);
  }));
  view.querySelectorAll('[data-invite-accept]').forEach((b) => b.addEventListener('click', () => respondEvent(b.dataset.inviteAccept, true, b)));
  view.querySelectorAll('[data-invite-decline]').forEach((b) => b.addEventListener('click', () => respondEvent(b.dataset.inviteDecline, false, b)));
}

/* -------------------------------------------------------------------------
 * Notizen
 *  – eigene & gemeinsame Notizen (ein-/ausklappbar)
 *  – Überschrift, formatierter Text (Farbe, fett, unterstrichen, Aufzählung)
 *  – mit dem Finger malen
 *  – Briefpapier als Hintergrund
 *  – oben am Bildschirm: „Hochladen“, danach „Benachrichtigen“
 * ---------------------------------------------------------------------- */

const NOTE_COLORS = [
  { c: '#26262b', name: 'Schwarz' }, { c: '#d63b3b', name: 'Rot' }, { c: '#2f6fd8', name: 'Blau' },
  { c: '#2e9e55', name: 'Grün' }, { c: '#e8772e', name: 'Orange' }, { c: '#8a45c4', name: 'Lila' },
];

/* ---- Briefpapier (eigene Muster, angelehnt an die Briefe aus Platin) ---- */

const svgTile = (w, h, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'>${body}</svg>`)}")`;

const PAPERS = [
  { key: 'schlicht', name: 'Schlicht', frame: '#e9e2cf', sheet: '#fffdf6', line: '#d8e3f0', tile: svgTile(20, 20, "<circle cx='10' cy='10' r='1.4' fill='#cfc4a6'/>") },
  { key: 'wiese', name: 'Wiesenbrief', frame: '#8fd16a', sheet: '#f6fdee', line: '#cfe9bb', tile: svgTile(40, 40,
    "<path d='M6 40C7 30 4 24 2 18M6 40C8 31 12 27 15 22M24 40c1-9-2-15-5-20M24 40c2-8 6-12 10-15M34 40c0-6 1-9 4-13' stroke='#3f9a3a' stroke-width='2.4' fill='none' stroke-linecap='round'/><circle cx='30' cy='10' r='3' fill='#f7e15a'/><circle cx='12' cy='6' r='2' fill='#fff'/>") },
  { key: 'flamme', name: 'Flammenbrief', frame: '#f6a04d', sheet: '#fff7ee', line: '#f6d8bd', tile: svgTile(40, 40,
    "<path d='M12 36c-6-4-6-11-1-16 0 4 2 5 3 5-1-6 3-10 6-12-1 5 3 8 3 13 1-1 2-3 2-5 4 5 3 12-3 15z' fill='#e2462a'/><path d='M15 35c-2-2-2-6 1-8 0 2 1 3 2 3 0-3 2-5 3-6 0 3 2 4 2 7 0 2-2 4-4 5z' fill='#ffd23f'/><circle cx='33' cy='8' r='2' fill='#ffd23f'/>") },
  { key: 'blase', name: 'Blasenbrief', frame: '#7cc6f0', sheet: '#f1f9ff', line: '#c8e3f6', tile: svgTile(40, 40,
    "<circle cx='11' cy='12' r='7' fill='#e8f6ff' stroke='#3b8fd0' stroke-width='1.6'/><circle cx='8.5' cy='9.5' r='2' fill='#fff'/><circle cx='29' cy='28' r='5' fill='#e8f6ff' stroke='#3b8fd0' stroke-width='1.4'/><circle cx='27.5' cy='26.5' r='1.4' fill='#fff'/><circle cx='31' cy='9' r='2.5' fill='none' stroke='#3b8fd0' stroke-width='1.2'/>") },
  { key: 'bluete', name: 'Blütenbrief', frame: '#f6b8d2', sheet: '#fff6fa', line: '#f5d5e2', tile: svgTile(40, 40,
    "<g transform='translate(12 12)'><circle r='4' cx='0' cy='-5' fill='#f07aa8'/><circle r='4' cx='5' cy='0' fill='#f07aa8'/><circle r='4' cx='0' cy='5' fill='#f07aa8'/><circle r='4' cx='-5' cy='0' fill='#f07aa8'/><circle r='2.6' fill='#ffe066'/></g><g transform='translate(30 30) scale(.65)'><circle r='4' cx='0' cy='-5' fill='#fff'/><circle r='4' cx='5' cy='0' fill='#fff'/><circle r='4' cx='0' cy='5' fill='#fff'/><circle r='4' cx='-5' cy='0' fill='#fff'/><circle r='2.6' fill='#ffb347'/></g>") },
  { key: 'tunnel', name: 'Tunnelbrief', frame: '#a98564', sheet: '#fbf6f0', line: '#e5d6c6', tile: svgTile(40, 40,
    "<path d='M3 14l6-7 9 2 3 8-7 6-9-2z' fill='#7d5d42' stroke='#5c4230' stroke-width='1.2'/><path d='M24 30l5-6 8 1 2 7-6 5-7-2z' fill='#8e6c4f' stroke='#5c4230' stroke-width='1.2'/><circle cx='30' cy='9' r='2' fill='#5c4230'/>") },
  { key: 'stahl', name: 'Stahlbrief', frame: '#a9b1bc', sheet: '#f7f8fa', line: '#dde2e8', tile: svgTile(40, 40,
    "<rect x='1' y='1' width='38' height='38' fill='none' stroke='#7d8794' stroke-width='1'/><circle cx='7' cy='7' r='2.6' fill='#e4e8ee' stroke='#59626e' stroke-width='1.2'/><circle cx='33' cy='33' r='2.6' fill='#e4e8ee' stroke='#59626e' stroke-width='1.2'/><path d='M14 26l12-12' stroke='#59626e' stroke-width='1.6'/>") },
  { key: 'herz', name: 'Herzbrief', frame: '#f58fa8', sheet: '#fff5f7', line: '#f7d3dc', tile: svgTile(40, 40,
    "<path d='M12 18c-6-4-8-7-8-10a4 4 0 0 1 8-1 4 4 0 0 1 8 1c0 3-2 6-8 10z' fill='#e23d6b'/><path d='M30 34c-4-3-6-5-6-7a3 3 0 0 1 6-1 3 3 0 0 1 6 1c0 2-2 4-6 7z' fill='#fff'/>") },
  { key: 'schnee', name: 'Schneebrief', frame: '#b9e1f5', sheet: '#f8fcff', line: '#d9ebf6', tile: svgTile(40, 40,
    "<g stroke='#4aa3d6' stroke-width='1.6' stroke-linecap='round'><path d='M12 4v16M5 8l14 8M5 16l14-8'/><path d='M30 24v10M25.7 26.5l8.6 5M25.7 31.5l8.6-5' stroke='#fff'/></g>") },
  { key: 'stern', name: 'Sternbrief', frame: '#33407a', sheet: '#f7f7ff', line: '#d9dbf2', tile: svgTile(40, 40,
    "<path d='M12 4l2.4 5 5.6.8-4 3.9 1 5.5-5-2.6-5 2.6 1-5.5-4-3.9 5.6-.8z' fill='#ffd84a'/><circle cx='31' cy='29' r='1.8' fill='#fff'/><circle cx='34' cy='12' r='1.2' fill='#cfd6ff'/><circle cx='22' cy='35' r='1' fill='#fff'/>") },
  { key: 'luft', name: 'Luftbrief', frame: '#9fd8f3', sheet: '#fbfeff', line: '#d6eef9', tile: svgTile(40, 40,
    "<path d='M6 16a5 5 0 0 1 9-3 4 4 0 0 1 7 2 3.5 3.5 0 0 1 0 7H8a4 4 0 0 1-2-6z' fill='#fff'/><path d='M24 32l8-4-8-4 2 4z' fill='#e85d4a'/>") },
  { key: 'mosaik', name: 'Mosaikbrief', frame: '#f2d16b', sheet: '#fffdf3', line: '#efe3b7', tile: svgTile(40, 40,
    "<rect x='2' y='2' width='16' height='16' fill='#e85d4a'/><rect x='22' y='2' width='16' height='16' fill='#4aa3d6'/><rect x='2' y='22' width='16' height='16' fill='#57b46a'/><rect x='22' y='22' width='16' height='16' fill='#fff7d6'/>") },
  { key: 'ziegel', name: 'Ziegelbrief', frame: '#c9654a', sheet: '#fff8f4', line: '#f0d5ca', tile: svgTile(40, 20,
    "<rect width='40' height='20' fill='#b4523a'/><path d='M0 .5h40M0 10h40M20 0v10M0 10v10M40 10v10' stroke='#e8c4b4' stroke-width='1.4'/>") },
];
const paperByKey = (k) => PAPERS.find((p) => p.key === k) || PAPERS[0];
function paperStyle(key) {
  const p = paperByKey(key);
  return `--frame:${p.frame};--sheet:${p.sheet};--line:${p.line};--tile:${p.tile}`;
}

/* ---- Daten ------------------------------------------------------------ */

function mapNote(r) {
  return {
    hasPhotos: Boolean(r.has_photos),
    id: r.id, ownerId: r.owner_id, title: r.title || '', content: r.content || '',
    drawing: Array.isArray(r.drawing) ? r.drawing : [], paper: r.paper || 'schlicht',
    sharedWith: r.shared_with || [], updatedAt: r.updated_at, updatedBy: r.updated_by, createdAt: r.created_at,
  };
}
async function loadNotes() {
  state.notes = must(await sb.from('notes').select('*').order('updated_at', { ascending: false })).map(mapNote);
  state.notesLoaded = true;
}
const isShared = (n) => n.sharedWith.length > 0;
const noteParticipants = (n) => [n.ownerId, ...n.sharedWith];

/** Nur harmlose Formatierungen behalten (fett, unterstrichen, Farbe, Listen, Zeilen) */
function sanitizeNoteHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  const ALLOWED = new Set(['B', 'STRONG', 'U', 'I', 'EM', 'UL', 'OL', 'LI', 'BR', 'DIV', 'P', 'SPAN', 'FONT']);
  const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i;
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE || !ALLOWED.has(child.tagName)) {
        if (child.nodeType === Node.ELEMENT_NODE && !/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED)$/.test(child.tagName)) {
          walk(child);
          child.replaceWith(...child.childNodes);
        } else child.remove();
        continue;
      }
      const color = child.tagName === 'FONT' ? child.getAttribute('color') : child.style && child.style.color;
      const checklist = child.tagName === 'UL' && child.hasAttribute('data-checklist');
      const checked = child.tagName === 'LI' && child.dataset.checked === 'true';
      for (const a of [...child.attributes]) child.removeAttribute(a.name);
      if (checklist) child.setAttribute('data-checklist', '');
      if (checked && child.parentElement?.matches('ul[data-checklist]')) child.dataset.checked = 'true';
      if (color && COLOR.test(color.trim())) {
        if (child.tagName === 'FONT') child.setAttribute('color', color.trim());
        else child.style.color = color.trim();
      }
      walk(child);
    }
  };
  walk(tpl.content);
  return tpl.innerHTML;
}
function drawNoteStroke(ctx, s, w) {
  if (!s.p.length) return;
  ctx.save();
  ctx.globalCompositeOperation = s.e ? 'destination-out' : 'source-over';
  ctx.strokeStyle = s.c || '#000';
  ctx.lineWidth = s.w * w;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(s.p[0][0] * w, s.p[0][1] * w);
  if (s.p.length === 1) ctx.lineTo(s.p[0][0] * w + 0.1, s.p[0][1] * w);
  for (let i = 1; i < s.p.length; i++) ctx.lineTo(s.p[i][0] * w, s.p[i][1] * w);
  ctx.stroke();
  ctx.restore();
}

const CHECK_ITEM = 'ul[data-checklist] > li';

function snapshotNote(note) {
  const template = document.createElement('template');
  template.innerHTML = sanitizeNoteHtml(note.content);
  return {
    attached_note: { title: note.title, content: template.innerHTML, paper: note.paper, drawing: note.drawing, source: note.source || note.id, ...(note.hasPhotos ? { photoSource: note.id } : {}) },
    note_checks: [...template.content.querySelectorAll(CHECK_ITEM)].map((li) => li.dataset.checked === 'true'),
  };
}

/** ⋯-Menü im Notiz-Editor */
function openNoteMoreMenu({ hasId, history, make }) {
  const items = [
    { key: 'info', label: 'Info', icon: ballSvg('master', 30), cls: 'cm-info' },
    { key: 'meldung', label: 'Aufgabe', icon: ballSvg('poke', 30), cls: 'cm-msg' },
    { key: 'termin', label: 'Termin', icon: `<img src="${asset('img/menu/cal.png')}" alt="" class="cm-cal">`, cls: 'cm-event' },
    { key: 'erinnerung', label: 'Erinnerung', icon: '<span class="cm-bell">🔔</span>', cls: 'cm-todo' },
  ];
  openModal(`<div class="modal-head"><h2>Notiz</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="note-more">
      <button type="button" class="note-more-hist" data-more="history"${hasId ? '' : ' disabled'}><span>🕘</span><span><b>Verlauf</b><small>${hasId ? 'Letzte Änderungen ansehen und wiederherstellen' : 'Erst nach dem Hochladen verfügbar'}</small></span></button>
      <div class="note-more-title">Daraus machen</div>
      <div class="note-more-grid">${items.map((it) => `<button type="button" class="cm-btn ${it.cls}" data-make="${it.key}"><span class="cm-icon">${it.icon}</span><span class="cm-text"><b>${it.label}</b></span></button>`).join('')}</div>
      <p class="hint">Titel und Text werden übernommen. Bei Aufgabe und Erinnerung wird die Notiz fest eingebettet.</p>
    </div>`, {
    cls: 'note-more-modal',
    onMount: (modal, close) => modal.addEventListener('click', (e) => {
      const h = e.target.closest('[data-more="history"]');
      if (h) { close(); history(); return; }
      const m = e.target.closest('[data-make]');
      if (m) { close(); make(m.dataset.make); }
    }),
  });
}

/** Aus einer Notiz eine Info, Aufgabe, einen Termin oder eine Erinnerung machen */
function makeFromNote(note, kind) {
  if (!note) return;
  const text = noteText(note);
  const fill = (sel) => {
    const f = document.querySelector(sel);
    if (!f) return null;
    if (f.elements.title && !f.elements.title.value) f.elements.title.value = note.title || '';
    if (f.elements.description && !f.elements.description.value) f.elements.description.value = text.slice(0, 3900);
    return f;
  };
  const embed = (f, name, boxSel) => {
    const i = f && f.querySelector(`input[name=${name}][value="${note.id}"]`);
    if (!i) return;
    i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true }));
    const box = boxSel ? f.querySelector(boxSel) : i.closest('details');
    if (box) box.open = true;
  };
  if (kind === 'info') { openNewMessage('info'); fill('#msg-form'); }
  else if (kind === 'meldung') { openNewMessage('normal'); embed(fill('#msg-form'), 'attachedNote', '#attach-note-box'); }
  else if (kind === 'termin') { openEventForm({ day: startOfDay(new Date()) }); fill('#ev-form'); }
  else if (kind === 'erinnerung') { openEventForm({ day: startOfDay(new Date()), kind: 'todo' }); embed(fill('#ev-form'), 'eventNote'); }
}

/** Verlauf einer Notiz: die letzten 2 Fassungen mit Zeit und Person – „Wiederherstellen“ übernimmt sie in den Editor */
async function openNoteHistory(noteId, onRestore) {
  const r = await sb.from('note_versions').select('*').eq('note_id', noteId).order('saved_at', { ascending: false }).limit(2);
  if (r.error) { toast(r.error.message); return; }
  const cur = state.notes.find((n) => n.id === noteId);
  const plain = (html) => { const d = document.createElement('div'); d.innerHTML = sanitizeNoteHtml((html || '').replace(/<\/?(div|p|li|ul|ol)\b[^>]*>|<br\s*\/?>/gi, ' $&')); return d.textContent.replace(/\s+/g, ' ').trim(); };
  const row = (v, i, current = false) => `<div class="hist-row${current ? ' current' : ''}">
      <div class="hist-head"><b>${current ? 'Aktuell' : i === 0 ? 'Vorherige Fassung' : 'Davor'}</b>
        <small>${esc(formatDateTime(current ? v.updatedAt : v.edited_at))} Uhr · ${esc(nameOf(current ? v.updatedBy : v.edited_by, 'unbekannt'))}</small></div>
      <p class="hist-text"><b>${esc(v.title || 'Ohne Überschrift')}</b> – ${esc(plain(v.content).slice(0, 220)) || '<i>(leer)</i>'}</p>
      ${current ? '' : `<button type="button" class="btn small" data-restore="${i}">↩️ Diese Fassung wiederherstellen</button>`}
    </div>`;
  openModal(`<div class="modal-head"><h2>Verlauf</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="hist">
      <p class="hint">Die letzten zwei Änderungen werden aufgehoben – falls mal etwas schiefgeht.</p>
      ${cur ? row(cur, -1, true) : ''}
      ${r.data.length ? r.data.map((v, i) => row(v, i)).join('') : '<p class="hint">Noch keine früheren Fassungen.</p>'}
    </div>`, {
    onMount: (modal, close) => modal.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-restore]');
      if (!b) return;
      if (!(await dsAsk('Diese Fassung in die Notiz übernehmen? Danach „Hochladen“ tippen, um sie zu speichern.', { yes: 'Übernehmen' }))) return;
      close();
      onRestore(r.data[Number(b.dataset.restore)]);
    }),
  });
}

/** „Zur Bearbeitung freigegebene“ Einbettung: die aktuelle Notiz (falls für mich sichtbar) */
const liveNoteOf = (note) => (note && note.live ? state.notes.find((n) => n.id === (note.source || note.photoSource)) || null : null);
/** Anzahl der Abhak-Punkte in der eingebetteten Kopie (für die Zuordnung der Häkchen) */
function snapCheckCount(note) {
  const t = document.createElement('template');
  t.innerHTML = sanitizeNoteHtml(note.content || '');
  return t.content.querySelectorAll(CHECK_ITEM).length;
}
/** Freigegebene Notizen mit den beteiligten Personen teilen (nur der Besitzer der Notiz kann einladen) */
async function shareLiveNotes(noteIds, userIds) {
  for (const id of noteIds) {
    const n = state.notes.find((x) => x.id === id);
    if (!n || n.ownerId !== state.me.id) continue;
    const add = userIds.filter((u) => u && u !== n.ownerId && !n.sharedWith.includes(u));
    if (!add.length) continue;
    const r = await sb.from('notes').update({ shared_with: [...n.sharedWith, ...add] }).eq('id', id);
    if (r.error) toast(r.error.message);
  }
  await loadNotes().catch(() => {});
}

/** Hat sich die Original-Notiz seit dem Einbetten geändert? */
function noteOutdated(note, sourceId) {
  const src = state.notes.find((n) => n.id === sourceId);
  if (!src) return false;
  const snap = snapshotNote(src).attached_note;
  return snap.content !== note.content || (snap.title || '') !== (note.title || '');
}
/** Feste Einbettung erneuern: neuer Inhalt, Häkchen bleiben bei gleichen Punkten erhalten */
async function refreshMessageNote(m, index, silent = false) {
  const old = m.attachedNotes[index];
  const src = state.notes.find((n) => n.id === attachedNoteSource(old));
  if (!src) { if (!silent) toast('Die Original-Notiz ist nicht mehr verfügbar.'); return; }
  if (!silent && !(await dsAsk('Die eingebettete Notiz durch den aktuellen Stand ersetzen? Häkchen bei gleichen Punkten bleiben erhalten.', { yes: 'Aktualisieren' }))) return;
  const items = (html) => { const t = document.createElement('template'); t.innerHTML = sanitizeNoteHtml(html || ''); return [...t.content.querySelectorAll(CHECK_ITEM)].map((li) => li.textContent.trim()); };
  const offset = m.attachedNotes.slice(0, index).reduce((n, x) => n + snapCheckCount(x), 0);
  const oldItems = items(old.content);
  const oldChecks = m.checks.slice(offset, offset + oldItems.length);
  const done = new Map();
  oldItems.forEach((txt, i) => { if (oldChecks[i]) done.set(txt, (done.get(txt) || 0) + 1); });
  const snap = snapshotNote(src);
  const newChecks = items(snap.attached_note.content).map((txt) => {
    const n = done.get(txt) || 0;
    if (n) { done.set(txt, n - 1); return true; }
    return false;
  });
  const checks = [...m.checks.slice(0, offset), ...newChecks, ...m.checks.slice(offset + oldItems.length)];
  const note = { ...snap.attached_note, ...(old.photoSource ? { photoSource: old.photoSource } : {}) };
  try {
    const row = must(await sb.rpc('refresh_message_note', { p_message: m.id, p_revision: m.editRevision, p_index: index, p_note: note, p_checks: checks }));
    upsertMessage(mapMessage(row));
    refreshMessageDetail(m.id);
    if (!silent) toast('🔄 Notiz aktualisiert – abhaken geht weiterhin, bearbeiten nicht.');
    return true;
  } catch (e) { if (!silent) toast(e.message); return false; }
}

/** Nach dem Hochladen einer Notiz: alle festen Einbettungen (Aufgaben, Termine, Erinnerungen) nachziehen */
async function syncFixedEmbeds(noteId) {
  let n = 0;
  for (const m of state.messages) {
    for (let i = 0; i < m.attachedNotes.length; i++) {
      const cur = state.messages.find((x) => x.id === m.id);
      const note = cur.attachedNotes[i];
      if (note.live || attachedNoteSource(note) !== noteId || !noteOutdated(note, noteId)) continue;
      if (await refreshMessageNote(cur, i, true)) n++;
    }
  }
  const src = state.notes.find((x) => x.id === noteId);
  for (const ev of state.events || []) {
    for (const note of ev.attachedNotes || []) {
      if (note.live || attachedNoteSource(note) !== noteId || !src || !noteOutdated(note, noteId)) continue;
      const snap = snapshotNote(src);
      const r = await sb.rpc('refresh_event_note', { p_event: ev.id, p_attachment: note.id, p_title: snap.attached_note.title, p_content: snap.attached_note.content, p_check_count: snap.note_checks.length });
      if (!r.error) n++;
    }
  }
  if (n) { await loadEvents().catch(() => {}); toast(`🔄 ${n} eingebettete Notiz${n === 1 ? '' : 'en'} aktualisiert.`); }
}

/** Original-Notiz einer eingebetteten Kopie (neu: „source“; ältere: Foto-Quelle oder eindeutiger Titel) */
function attachedNoteSource(note) {
  const id = note.source || note.photoSource;
  if (id) return state.notes.some((n) => n.id === id) ? id : null;
  const same = state.notes.filter((n) => (n.title || '') === (note.title || '') && note.title);
  return same.length === 1 ? same[0].id : null;
}

function attachedNoteHtml(m, note, index, kind = 'message') {
  const source = attachedNoteSource(note);
  const live = liveNoteOf(note);
  const shown = live || note;
  const who = live && live.updatedBy ? nameOf(live.updatedBy, '') : '';
  return `<details class="guide-entry task-attachment${live ? ' is-live' : ''}" data-attachment="note-${index}">
    <summary>${ballSvg('poke', 16)}<span>${esc(shown.title || 'Notiz')}</span>${note.live ? '<span class="live-tag">✏️ freigegeben</span>' : '<span class="live-tag fixed">🔒 fest</span>'}</summary>
    ${live ? `<small class="hint live-meta">Aktueller Stand · zuletzt bearbeitet ${esc(formatDateTime(live.updatedAt))} Uhr${who ? ` von ${esc(who)}` : ''}</small>` : note.live ? '<small class="hint live-meta">Freigegeben – du siehst die eingebettete Fassung, weil die Notiz nicht mit dir geteilt ist.</small>' : ''}
    <section class="note-paper task-note" style="${esc(paperStyle(shown.paper))}"><div class="note-sheet">
      <div class="note-text">${sanitizeNoteHtml(shown.content)}</div>
      <canvas class="note-canvas" aria-hidden="true"></canvas>
    </div></section>${cardPhotosHtml(kind, { id: m.id, hasPhotos: note.photoSource }, note.slot || index + 1)}
    ${kind === 'message' && !note.live && source && state.me && m.authorId === state.me.id && noteOutdated(note, source)
      ? `<div class="note-refresh-row"><small class="hint">📝 Die Original-Notiz wurde geändert.</small><button type="button" class="btn small primary" data-note-refresh="${index}">🔄 Auf neuesten Stand bringen</button></div>` : ''}
    <div class="note-jump-row">
      <small class="hint">${live ? 'Freigegeben: Was du hier schreibst oder abhakst, ändert die Notiz selbst.' : 'Hier kannst du nur abhaken. Ändert jemand die Original-Notiz, wird sie hier automatisch nachgezogen.'}</small>
      ${live ? '<button type="button" class="btn small primary note-write" data-note-write>✏️ Hier schreiben</button>' : ''}
      ${source ? `<button type="button" class="btn small note-jump" data-note-jump="${esc(source)}">📝 Zur Notiz</button>` : note.live ? '' : '<small class="hint">Die Original-Notiz ist für dich nicht verfügbar.</small>'}
    </div></details>`;
}

function bindAttachedNote(el, m, note, offset, saveCheck = null, canCheck = null) {
  const live = liveNoteOf(note);
  if (live) {
    // Freigegeben: Häkchen gehören zur Notiz selbst – für alle gleich, die sie sehen
    const canvasL = el.querySelector('canvas');
    if (Array.isArray(live.drawing) && live.drawing.length) {
      const width = 800;
      const maxY = live.drawing.reduce((y, st) => (st.p || []).reduce((a, pt) => Math.max(a, pt[1]), y), 0);
      canvasL.width = width; canvasL.height = Math.min(16000, Math.ceil(width * maxY) + 32);
      live.drawing.forEach((st) => drawNoteStroke(canvasL.getContext('2d'), st, width));
    } else canvasL.hidden = true;
    // ✏️ Hier schreiben: Text direkt in der Aufgabe/Erinnerung/im Termin bearbeiten → speichert in die Notiz
    const details = el.closest('.task-attachment');
    const writeBtn = details && details.querySelector('[data-note-write]');
    const textBox = el.querySelector('.note-text');
    if (writeBtn && textBox) writeBtn.addEventListener('click', async () => {
      if (!textBox.isContentEditable) {
        textBox.querySelectorAll('.task-check').forEach((c) => c.remove());
        textBox.contentEditable = 'true';
        textBox.classList.add('inline-edit');
        textBox.focus();
        writeBtn.textContent = '💾 Speichern';
        return;
      }
      writeBtn.disabled = true;
      try {
        must(await sb.from('notes').update({ content: sanitizeNoteHtml(textBox.innerHTML) }).eq('id', live.id));
        await loadNotes();
        toast('💾 In der Notiz gespeichert.');
        if (m.id && state.messages.some((x) => x.id === m.id)) refreshMessageDetail(m.id);
        document.querySelectorAll('.modal.ev-modal').forEach((x) => x.dispatchEvent(new Event('event-remote')));
        syncFixedEmbeds(live.id);
      } catch (e) { toast(e.message); writeBtn.disabled = false; }
    });
    el.querySelectorAll(CHECK_ITEM).forEach((li, position) => {
      const check = document.createElement('button');
      check.type = 'button'; check.className = 'task-check'; check.setAttribute('role', 'checkbox');
      const checked = li.dataset.checked === 'true';
      check.setAttribute('aria-checked', String(checked));
      check.setAttribute('aria-label', li.textContent.trim() || 'Listenpunkt');
      li.prepend(check);
      li.addEventListener('click', async (event) => {
        if (event.target.closest(CHECK_ITEM) !== li || check.disabled || textBox?.isContentEditable) return;
        check.disabled = true;
        try {
          const t = document.createElement('template');
          t.innerHTML = sanitizeNoteHtml(live.content);
          const item = t.content.querySelectorAll(CHECK_ITEM)[position];
          if (!item) throw new Error('Die Notiz wurde inzwischen geändert.');
          if (checked) delete item.dataset.checked; else item.dataset.checked = 'true';
          must(await sb.from('notes').update({ content: t.innerHTML }).eq('id', live.id));
          await loadNotes();
          if (m.id && state.messages.some((x) => x.id === m.id)) refreshMessageDetail(m.id);
          document.querySelectorAll('.modal.ev-modal').forEach((x) => x.dispatchEvent(new Event('event-remote')));
        } catch (error) { check.disabled = false; toast(error.message); }
      });
    });
    return;
  }
  const canvas = el.querySelector('canvas');
  if (Array.isArray(note.drawing) && note.drawing.length) {
    const strokes = note.drawing.filter((s) => Array.isArray(s?.p) && s.p.every((pt) => Array.isArray(pt) && pt.every(Number.isFinite)));
    const width = 800;
    const maxY = strokes.reduce((y, s) => s.p.reduce((a, pt) => Math.max(a, pt[1]), y), 0);
    canvas.width = width;
    canvas.height = Math.min(16000, Math.ceil(width * maxY) + 32);
    strokes.forEach((s) => drawNoteStroke(canvas.getContext('2d'), s, width));
  } else canvas.hidden = true;
  el.querySelectorAll(CHECK_ITEM).forEach((li, position) => {
    const index = offset + position;
    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'task-check';
    check.setAttribute('role', 'checkbox');
    const checked = m.checks[index] === true;
    li.dataset.checked = String(checked);
    check.setAttribute('aria-checked', String(checked));
    check.setAttribute('aria-label', li.textContent.trim() || 'Listenpunkt');
    check.disabled = canCheck === null ? !isResponsible(m) || Boolean(m.closedAt || m.doneBy) : !canCheck;
    li.prepend(check);
    li.addEventListener('click', async (event) => {
      if (event.target.closest(CHECK_ITEM) !== li || check.disabled) return;
      check.disabled = true;
      try {
        if (saveCheck) {
          await saveCheck(position, !checked);
          return;
        }
        must(await sb.rpc('check_card_item', { p_message: m.id, p_revision: m.editRevision, p_index: index, p_checked: !checked }));
        const row = must(await sb.from('messages').select('*').eq('id', m.id).single());
        upsertMessage(mapMessage(row));
        if (el.isConnected) refreshMessageDetail(m.id);
      } catch (error) {
        check.disabled = false;
        toast(error.message);
      }
    });
  });
}

function noteText(n) {
  const d = document.createElement('div');
  d.innerHTML = sanitizeNoteHtml(n.content.replace(/<\/?(div|p|li|ul|ol)\b[^>]*>|<br\s*\/?>/gi, ' $&'));
  return d.textContent.replace(/\s+/g, ' ').trim();
}

/* ---- Liste ------------------------------------------------------------ */

function noteCardHtml(n) {
  const text = noteText(n);
  const who = n.updatedBy ? userById(n.updatedBy) : null;
  const people = noteParticipants(n).map(userById).filter(Boolean);
  return `<button type="button" class="note-card" data-note="${esc(n.id)}" style="${esc(paperStyle(n.paper))}">
    <span class="note-card-sheet">
      <span class="note-card-title">${esc(n.title || 'Ohne Überschrift')}</span>
      <span class="note-card-text">${esc(text.slice(0, 160)) || (n.drawing.length ? '✏️ Zeichnung' : '<i>leer</i>')}</span>
      <span class="note-card-meta">
        <span>✎ <span data-rel="${esc(n.updatedAt)}">${esc(relative(n.updatedAt))}</span>${who ? ` · ${esc(who.firstName)}` : ''}${n.drawing.length && text ? ' · ✏️' : ''}</span>
        ${isShared(n) ? `<span class="note-people">${people.map((u) => `<span class="dot" style="--c:${esc(u.color)}" title="${esc(u.firstName)}"></span>`).join('')}</span>` : ''}
      </span>
    </span>
  </button>`;
}

function renderNotes(view) {
  if (!state.me) { view.innerHTML = ''; return; }
  if (!state.notesLoaded) {
    view.innerHTML = loaderHtml('Notizen werden geladen …');
    loadNotes().then(render).catch((e) => toast(e.message));
    return;
  }
  const open = lsGet('familie.noteSections', { eigene: true, gemeinsam: true });
  const pref = { view: 'tiles', sort: 'recent', ...lsGet('familie.noteView', {}) };
  const q = (state.noteQuery || '').toLowerCase();
  const sorter = pref.sort === 'az'
    ? (a, b) => (a.title || 'zzz').localeCompare(b.title || 'zzz', 'de')
    : pref.sort === 'paper' ? (a, b) => a.paper.localeCompare(b.paper) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    : (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  const match = (n) => !q || (n.title || '').toLowerCase().includes(q) || noteText(n).toLowerCase().includes(q);
  const own = state.notes.filter((n) => !isShared(n) && match(n)).sort(sorter);
  const shared = state.notes.filter((n) => isShared(n) && match(n)).sort(sorter);
  const cardFn = pref.view === 'list' ? noteRowHtml : pref.view === 'letters' ? noteLetterHtml : noteCardHtml;
  const gridCls = pref.view === 'list' ? 'note-rows' : pref.view === 'letters' ? 'note-letters' : 'note-grid';
  const section = (key, title, list, empty) => `<section class="msg-section note-section${open[key] ? ' open' : ''}" data-sec="${key}">
    <button type="button" class="section-head" data-sec-toggle="${key}" aria-expanded="${Boolean(open[key])}">
      <span class="section-title">${title}</span><span class="section-count">${list.length}</span>
      <span class="section-chevron" aria-hidden="true">▾</span>
    </button>
    ${open[key] ? (list.length ? `<div class="${gridCls}">${list.map(cardFn).join('')}</div>` : `<p class="hint note-empty">${q ? 'Nichts gefunden.' : empty}</p>`) : ''}
  </section>`;
  const views = [['tiles', '▦', 'Kacheln'], ['list', '☰', 'Liste'], ['letters', '✉️', 'Briefe']];
  view.innerHTML = `<div class="notes">
    <div class="note-bar">
      <input class="note-search" type="search" placeholder="🔍 Notizen durchsuchen …" value="${esc(state.noteQuery || '')}" aria-label="Notizen durchsuchen">
      <div class="note-views" role="radiogroup" aria-label="Ansicht">${views.map(([k, ico, l]) => `<button type="button" class="nv-btn${pref.view === k ? ' on' : ''}" data-note-view="${k}" role="radio" aria-checked="${pref.view === k}" title="${l}"><span>${ico}</span><small>${l}</small></button>`).join('')}</div>
      <label class="note-sort"><span>Sortieren</span><select id="note-sort">
        <option value="recent"${pref.sort === 'recent' ? ' selected' : ''}>Zuletzt bearbeitet</option>
        <option value="az"${pref.sort === 'az' ? ' selected' : ''}>Titel A–Z</option>
        <option value="paper"${pref.sort === 'paper' ? ' selected' : ''}>Briefpapier</option>
      </select></label>
    </div>
    ${section('eigene', 'Eigene Notizen', own, 'Noch keine eigenen Notizen. Tippe auf ＋.')}
    ${section('gemeinsam', 'Gemeinsame Notizen', shared, 'Lade in einer Notiz jemanden ein – dann erscheint sie hier.')}
  </div>`;
  view.querySelectorAll('[data-sec-toggle]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.secToggle;
    open[k] = !open[k];
    lsSet('familie.noteSections', open);
    render();
  }));
  view.querySelectorAll('[data-note]').forEach((b) => b.addEventListener('click', () => openNoteEditor(b.dataset.note)));
  view.querySelectorAll('[data-note-view]').forEach((b) => b.addEventListener('click', () => { lsSet('familie.noteView', { ...pref, view: b.dataset.noteView }); render(); }));
  $('#note-sort', view).addEventListener('change', (e) => { lsSet('familie.noteView', { ...pref, sort: e.target.value }); render(); });
  const search = $('.note-search', view);
  search.addEventListener('input', () => {
    state.noteQuery = search.value;
    const pos = search.selectionStart;
    render();
    const again = $('.note-search');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  });
}

/** Ansicht „Liste“: schmale Zeile im Briefpapier */
function noteRowHtml(n) {
  const text = noteText(n);
  const who = n.updatedBy ? userById(n.updatedBy) : null;
  return `<button type="button" class="note-row" data-note="${esc(n.id)}" style="${esc(paperStyle(n.paper))}">
    <span class="note-row-tab" aria-hidden="true"></span>
    <span class="note-row-main"><b>${esc(n.title || 'Ohne Überschrift')}</b><small>${esc(text.slice(0, 90)) || (n.drawing.length ? '✏️ Zeichnung' : 'leer')}</small></span>
    <span class="note-row-meta"><span data-rel="${esc(n.updatedAt)}">${esc(relative(n.updatedAt))}</span>${who ? `<small>${esc(who.firstName)}</small>` : ''}${isShared(n) ? '<small>👥</small>' : ''}</span>
  </button>`;
}
/** Ansicht „Briefe“: großer Brief mit mehr Text */
function noteLetterHtml(n) {
  const text = noteText(n);
  const who = n.updatedBy ? userById(n.updatedBy) : null;
  return `<button type="button" class="note-letter" data-note="${esc(n.id)}" style="${esc(paperStyle(n.paper))}">
    <span class="note-letter-sheet">
      <span class="note-letter-head"><b>${esc(n.title || 'Ohne Überschrift')}</b>${isShared(n) ? '<small>👥 gemeinsam</small>' : ''}</span>
      <span class="note-letter-text">${esc(text.slice(0, 420)) || (n.drawing.length ? '✏️ Zeichnung' : '<i>leer</i>')}</span>
      <span class="note-card-meta"><span>✎ ${esc(formatDateTime(n.updatedAt))} Uhr${who ? ` · ${esc(who.firstName)}` : ''}</span></span>
    </span>
  </button>`;
}

function openNoteById(id) {
  const go = () => (state.notes.some((n) => n.id === id) ? openNoteEditor(id) : toast('Diese Notiz gibt es nicht mehr.'));
  if (state.notesLoaded) go(); else loadNotes().then(go).catch((e) => toast(e.message));
}

/* ---- Editor ----------------------------------------------------------- */

// Für die bisherige Familie bleiben auch noch nicht gesendete Entwürfe verfügbar.
const draftKey = (id) => state.me.familyId === 1
  ? `familie.noteDraft.${id || 'neu'}`
  : `familie.noteDraft.${state.me.id}.${id || 'neu'}`;

function openNoteEditor(id = null) {
  const note = id ? state.notes.find((n) => n.id === id) : null;
  if (id && !note) return;
  const mine = !note || note.ownerId === state.me.id;
  // Arbeitskopie (ggf. aus einem lokalen Entwurf)
  const base = note || { title: '', content: '', drawing: [], paper: 'schlicht', sharedWith: [], updatedAt: null };
  let draft = lsGet(draftKey(id), null);
  if (draft && note && draft.base !== note.updatedAt) draft = null; // inzwischen anderswo geändert
  const work = {
    title: draft ? draft.title : base.title,
    content: draft ? draft.content : base.content,
    drawing: draft ? draft.drawing : [...base.drawing],
    paper: draft ? draft.paper : base.paper,
    sharedWith: draft ? draft.sharedWith : [...base.sharedWith],
  };
  let noteId = id;
  let baseUpdatedAt = note ? note.updatedAt : null;
  let dirty = Boolean(draft) || !note;
  let uploaded = false;
  let mode = 'text';
  let color = NOTE_COLORS[0].c;
  let penWidth = 3;
  let eraser = false;

  const metaHtml = () => {
    const n = noteId && state.notes.find((x) => x.id === noteId);
    if (!n) return 'Neue Notiz – noch nicht hochgeladen';
    const who = n.updatedBy && userById(n.updatedBy);
    return `Zuletzt bearbeitet: ${formatDateTime(n.updatedAt)} Uhr${who ? ` von ${who.firstName}` : ''}`;
  };
  const peopleHtml = () => {
    const people = [mine ? state.me.id : (note ? note.ownerId : state.me.id), ...work.sharedWith].map(userById).filter(Boolean);
    return work.sharedWith.length
      ? `👥 Gemeinsam mit ${people.filter((u) => u.id !== state.me.id).map((u) => esc(u.firstName)).join(', ')}`
      : '🔒 Nur für dich';
  };

  openModal(
    `<header class="note-topbar">
       <button type="button" class="note-tb-btn" id="note-close" aria-label="Zurück">‹</button>
       <span class="note-tb-title">Notiz</span>
       <button type="button" class="note-tb-btn upload" id="note-upload">⬆️ Hochladen</button>
       <button type="button" class="note-tb-btn notify" id="note-notify" disabled aria-label="Benachrichtigen" title="Benachrichtigen">🔔</button>
       <button type="button" class="note-tb-btn more" id="note-more" aria-label="Mehr: Verlauf und daraus machen">⋯</button>
     </header>
     <div class="note-editor">
       <input class="note-title" id="note-title" maxlength="120" placeholder="Überschrift" value="${esc(work.title)}">
       <div class="note-meta"><span id="note-meta">${esc(metaHtml())}</span> · <span id="note-people">${peopleHtml()}</span></div>
       ${photoPickerHtml()}
       <div class="note-tools" role="toolbar" aria-label="Werkzeuge">
         <div class="seg" role="group" aria-label="Eingabe">
           <button type="button" class="tool active" data-mode="text" title="Tastatur">⌨️</button>
           <button type="button" class="tool" data-mode="draw" title="Mit dem Finger malen">✏️</button>
         </div>
         <div class="colors" role="group" aria-label="Farbe">${NOTE_COLORS.map((c, i) => `<button type="button" class="swatch-dot${i === 0 ? ' active' : ''}" data-color="${c.c}" style="--c:${c.c}" title="${c.name}" aria-label="${c.name}"></button>`).join('')}</div>
         <div class="tool-group text-tools">
           <button type="button" class="tool" data-cmd="bold" title="Fett"><b>B</b></button>
           <button type="button" class="tool" data-cmd="underline" title="Unterstreichen"><u>U</u></button>
           <button type="button" class="tool" data-check-tool aria-label="Checkliste" title="Checkliste · Alt+Enter zum Abhaken" aria-pressed="false">☑</button>
           <button type="button" class="tool" data-cmd="insertUnorderedList" title="Aufzählung">•≡</button>
           <button type="button" class="tool" data-uncheck-all title="Alle Haken entfernen" aria-label="Alle Haken entfernen" disabled>↺</button>
           <button type="button" class="tool" data-delete-checked title="Abgehakte löschen" aria-label="Abgehakte löschen" disabled>🧹</button>
         </div>
         <div class="tool-group draw-tools" hidden>
           <button type="button" class="tool active" data-width="3" title="Dünn">✎</button>
           <button type="button" class="tool" data-width="8" title="Dick">🖌️</button>
           <button type="button" class="tool" data-eraser title="Radierer">🧽</button>
           <button type="button" class="tool" data-undo title="Rückgängig">↶</button>
         </div>
         <div class="tool-group">
           <button type="button" class="tool" data-camera title="Bilder hinzufügen oder Foto aufnehmen" aria-label="Bilder">📷<span class="tool-badge" id="photo-badge" hidden></span></button>
           <button type="button" class="tool" data-paper title="Briefpapier">📄</button>
           ${mine ? '<button type="button" class="tool" data-invite title="Einladen">👥</button>' : ''}
           <button type="button" class="tool" data-delete title="${mine ? 'Löschen' : 'Verlassen'}">${mine ? '🗑️' : '🚪'}</button>
         </div>
       </div>
       <div class="note-paper" id="note-paper" style="${esc(paperStyle(work.paper))}">
         <div class="note-sheet" id="note-sheet">
           <div class="note-text" id="note-text" contenteditable="true" spellcheck="true" data-placeholder="Schreib los …">${sanitizeNoteHtml(work.content)}</div>
           <canvas class="note-canvas" id="note-canvas"></canvas>
         </div>
       </div>
     </div>`,
    {
      full: true,
      cls: 'note-modal',
      dismissible: false,
      onMount: (modal, close) => {
        const $m = (sel) => $(sel, modal);
        // Ganzer Hintergrund im Briefpapier
        const paintPaper = () => modal.setAttribute('style', paperStyle(work.paper));
        paintPaper();
        // Tastatur (iPhone): Editor auf den sichtbaren Bereich verkleinern und die Schreibstelle sichtbar halten
        const vv = window.visualViewport;
        const backdrop = modal.closest('.modal-backdrop');
        const editorEl = $m('.note-editor');
        const keepCaretVisible = () => {
          const sel = document.getSelection();
          if (!sel.rangeCount || !modal.contains(sel.anchorNode)) return;
          let r = sel.getRangeAt(0).getBoundingClientRect();
          if (!r.height) { const el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement; r = el.getBoundingClientRect(); }
          const box = editorEl.getBoundingClientRect();
          const below = r.bottom - (box.bottom - 48);
          const above = box.top + 60 - r.top;
          if (below > 0) editorEl.scrollTop += below;
          else if (above > 0) editorEl.scrollTop -= above;
        };
        const fitViewport = () => {
          if (!vv || !modal.isConnected) return;
          const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
          backdrop.style.top = `${vv.offsetTop}px`;
          backdrop.style.height = `${vv.height}px`;
          backdrop.style.bottom = 'auto';
          modal.classList.toggle('kb-open', kb > 80);
          requestAnimationFrame(keepCaretVisible);
        };
        if (vv) {
          vv.addEventListener('resize', fitViewport);
          vv.addEventListener('scroll', fitViewport);
          new MutationObserver(() => { if (!modal.isConnected) { vv.removeEventListener('resize', fitViewport); vv.removeEventListener('scroll', fitViewport); } })
            .observe($('#modal-root'), { childList: true });
        }
        const titleEl = $m('#note-title');
        const textEl = $m('#note-text');
        textEl.addEventListener('input', () => requestAnimationFrame(keepCaretVisible));
        textEl.addEventListener('focus', () => setTimeout(keepCaretVisible, 350));
        textEl.addEventListener('keyup', (e) => { if (e.key === 'Enter') keepCaretVisible(); });
        const sheet = $m('#note-sheet');
        const canvas = $m('#note-canvas');
        const ctx = canvas.getContext('2d');
        const btnUp = $m('#note-upload');
        const btnNotify = $m('#note-notify');

        const syncButtons = () => {
          btnUp.disabled = !dirty;
          btnUp.textContent = dirty ? '⬆️ Hochladen' : '✓ Hochgeladen';
          btnNotify.disabled = !(uploaded && !dirty && work.sharedWith.length + (mine ? 0 : 1) > 0);
        };
        const saveDraft = () => lsSet(draftKey(noteId), { ...work, base: baseUpdatedAt });
        const markDirty = () => {
          dirty = true;
          uploaded = false;
          btnNotify.textContent = '🔔';
          syncButtons();
          clearTimeout(markDirty.t);
          markDirty.t = setTimeout(saveDraft, 400);
        };

        const notePhotos = (n) => n?.hasPhotos ? readCardPhotos('note', n.id) : [];
        const photoBadge = () => {
          const n = modal.querySelectorAll('.photo-thumbs .photo-thumb').length;
          const badge = $m('#photo-badge');
          badge.hidden = !n; badge.textContent = n;
        };
        const photos = mountPhotoPicker(modal, draft?.photos ?? notePhotos(note), (values) => {
          work.photos = values;
          markDirty();
          setTimeout(photoBadge, 50);
        });
        setTimeout(photoBadge, 800);
        // 📷 in der Werkzeugleiste: Bild auswählen oder Foto aufnehmen
        const pickPhotos = async () => {
          const choice = await dsChoose('Bilder zur Notiz:', [
            { label: '🖼️ Bild auswählen', value: 'pick' },
            { label: '📸 Foto aufnehmen', value: 'camera' },
            { label: 'Abbrechen', value: null },
          ]);
          if (!choice) return;
          const input = $m('.card-photo-picker input[type=file]');
          if (choice === 'camera') input.setAttribute('capture', 'environment'); else input.removeAttribute('capture');
          input.click();
        };
        if (draft?.photos) work.photos = draft.photos;

        /* Zeichnen */
        const ratio = () => window.devicePixelRatio || 1;
        const sizeCanvas = () => {
          const w = sheet.clientWidth;
          const maxY = work.drawing.reduce((m, s) => s.p.reduce((mm, pt) => Math.max(mm, pt[1]), m), 0) * w;
          sheet.style.minHeight = `${Math.max(window.innerHeight * 0.62, maxY + 160)}px`;
          const h = sheet.scrollHeight;
          canvas.width = Math.round(w * ratio());
          canvas.height = Math.round(h * ratio());
          canvas.style.height = `${h}px`;
          redraw();
        };
        function redraw() {
          const w = sheet.clientWidth;
          ctx.setTransform(ratio(), 0, 0, ratio(), 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          work.drawing.forEach((s) => drawNoteStroke(ctx, s, w));
        }
        let current = null;
        const pos = (e) => {
          const r = canvas.getBoundingClientRect();
          const w = sheet.clientWidth;
          return [Math.round(((e.clientX - r.left) / w) * 10000) / 10000, Math.round(((e.clientY - r.top) / w) * 10000) / 10000];
        };
        canvas.addEventListener('pointerdown', (e) => {
          if (mode !== 'draw') return;
          e.preventDefault();
          canvas.setPointerCapture(e.pointerId);
          const w = sheet.clientWidth;
          current = { c: color, w: Math.round(((eraser ? 22 : penWidth) / w) * 10000) / 10000, p: [pos(e)] };
          if (eraser) current.e = 1;
          work.drawing.push(current);
          drawNoteStroke(ctx, current, w);
        });
        canvas.addEventListener('pointermove', (e) => {
          if (!current) return;
          e.preventDefault();
          const p = pos(e);
          const last = current.p[current.p.length - 1];
          const w = sheet.clientWidth;
          if (Math.hypot((p[0] - last[0]) * w, (p[1] - last[1]) * w) < 1.5) return;
          current.p.push(p);
          // inkrementell zeichnen
          drawNoteStroke(ctx, { ...current, p: [last, p] }, w);
          if (p[1] * w > sheet.clientHeight - 80) sizeCanvas();
        });
        const endStroke = () => {
          if (!current) return;
          current = null;
          markDirty();
        };
        canvas.addEventListener('pointerup', endStroke);
        canvas.addEventListener('pointercancel', endStroke);

        const setMode = (m) => {
          mode = m;
          modal.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
          $m('.text-tools').hidden = m !== 'text';
          $m('.draw-tools').hidden = m !== 'draw';
          sheet.classList.toggle('drawing', m === 'draw');
          textEl.contentEditable = m === 'text' ? 'true' : 'false';
          if (m === 'draw') textEl.blur();
        };

        /* Text */
        try { document.execCommand('styleWithCSS', false, false); } catch { /* egal */ }
        // Knöpfe zeigen an, ob fett/unterstrichen/Aufzählung gerade aktiv ist
        const selectionElement = () => {
          const node = document.getSelection().focusNode;
          return node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        };
        const syncFormatState = () => {
          if (mode !== 'text' || !textEl.contains(document.getSelection().anchorNode)) return;
          const inChecklist = Boolean(selectionElement()?.closest('ul[data-checklist]'));
          $m('[data-check-tool]').setAttribute('aria-pressed', String(inChecklist));
          $m('[data-check-tool]').classList.toggle('active', inChecklist);
          modal.querySelectorAll('[data-cmd]').forEach((b) => {
            let on = false;
            try { on = document.queryCommandState(b.dataset.cmd) && !(inChecklist && b.dataset.cmd === 'insertUnorderedList'); } catch { /* egal */ }
            b.classList.toggle('active', on);
          });
        };
        document.addEventListener('selectionchange', syncFormatState);
        new MutationObserver(() => { if (!modal.isConnected) document.removeEventListener('selectionchange', syncFormatState); })
          .observe($('#modal-root'), { childList: true });
        const selectedList = () => {
          const selection = document.getSelection();
          const node = selection.anchorNode;
          const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
          return element?.closest('ul') || element?.children[selection.anchorOffset]?.closest('ul');
        };
        const showHistory = () => openNoteHistory(noteId, (v) => {
          // wiederhergestellte Fassung in den Editor übernehmen
          titleEl.value = v.title || ''; work.title = titleEl.value;
          textEl.innerHTML = sanitizeNoteHtml(v.content || ''); work.content = textEl.innerHTML;
          markDirty();
          syncCheckBar();
        });
        // ⋯ oben rechts: Verlauf und „Daraus machen“ (Reihenfolge wie auf dem Dashboard)
        $m('#note-more').addEventListener('click', () => openNoteMoreMenu({
          hasId: Boolean(noteId),
          history: showHistory,
          make: async (kind) => {
            if (!noteId || dirty) { await dsSay('Lade die Notiz zuerst hoch – dann kann ich daraus etwas machen.'); return; }
            finish();
            makeFromNote(state.notes.find((n) => n.id === noteId), kind);
          },
        }));
        // Leiste für abgehakte Listenpunkte: alle Haken entfernen oder Abgehaktes löschen
        // Abgehakte Punkte: ↺ alle Haken entfernen · 🧹 abgehakte löschen (Symbole in der Werkzeugleiste)
        const syncCheckBar = () => {
          const done = textEl.querySelectorAll(`${CHECK_ITEM}[data-checked="true"]`).length;
          $m('[data-uncheck-all]').disabled = !done;
          $m('[data-delete-checked]').disabled = !done;
          $m('[data-delete-checked]').title = done ? `${done} abgehakte löschen` : 'Abgehakte löschen';
        };
        const checkAction = async (kind) => {
          const items = textEl.querySelectorAll(`${CHECK_ITEM}[data-checked="true"]`);
          if (!items.length) return;
          if (kind === 'uncheck') items.forEach((li) => delete li.dataset.checked);
          else {
            if (!(await dsAsk(`${items.length} abgehakte${items.length === 1 ? 'n Punkt' : ' Punkte'} löschen?`, { yes: 'Löschen', danger: true }))) return;
            items.forEach((li) => { const list = li.parentElement; li.remove(); if (list && !list.querySelector('li')) list.remove(); });
          }
          work.content = textEl.innerHTML;
          markDirty();
          syncCheckBar();
        };
        const toggleNoteItem = (item) => {
          item.dataset.checked = String(item.dataset.checked !== 'true');
          work.content = textEl.innerHTML;
          markDirty();
          syncCheckBar();
        };
        syncCheckBar();
        textEl.addEventListener('click', (event) => {
          const item = event.target.closest(CHECK_ITEM);
          if (mode === 'text' && item && event.clientX < item.getBoundingClientRect().left) toggleNoteItem(item);
        });
        textEl.addEventListener('keydown', (event) => {
          const item = selectionElement()?.closest(CHECK_ITEM);
          if (mode === 'text' && item && event.altKey && event.key === 'Enter') {
            event.preventDefault();
            toggleNoteItem(item);
          }
        });
        textEl.addEventListener('input', (event) => {
          if (event.inputType === 'insertParagraph') {
            const item = selectionElement()?.closest(CHECK_ITEM);
            if (item) delete item.dataset.checked;
          }
          work.content = textEl.innerHTML;
          markDirty();
          syncCheckBar();
          if (sheet.scrollHeight > canvas.clientHeight + 4) sizeCanvas();
        });
        textEl.addEventListener('paste', (e) => {
          e.preventDefault();
          const txt = (e.clipboardData || window.clipboardData).getData('text/plain');
          document.execCommand('insertText', false, txt);
        });
        titleEl.addEventListener('input', () => { work.title = titleEl.value; markDirty(); });

        /* Werkzeugleiste */
        const tools = $m('.note-tools');
        // Fokus im Text behalten, wenn Knöpfe getippt werden
        tools.addEventListener('pointerdown', (e) => { if (mode === 'text' && e.target.closest('[data-cmd],[data-color],[data-check-tool]')) e.preventDefault(); });
        tools.addEventListener('click', (e) => {
          const b = e.target.closest('button');
          if (!b) return;
          if (b.dataset.mode) { setMode(b.dataset.mode); return; }
          if (b.dataset.color) {
            color = b.dataset.color;
            eraser = false;
            modal.querySelectorAll('[data-color]').forEach((x) => x.classList.toggle('active', x === b));
            modal.querySelectorAll('[data-eraser]').forEach((x) => x.classList.remove('active'));
            if (mode === 'text') { document.execCommand('foreColor', false, color); work.content = textEl.innerHTML; markDirty(); }
            return;
          }
          if (b.hasAttribute('data-uncheck-all')) { checkAction('uncheck'); return; }
          if (b.hasAttribute('data-delete-checked')) { checkAction('delete'); return; }
          if (b.hasAttribute('data-camera')) { pickPhotos(); return; }
          if (b.hasAttribute('data-check-tool')) {
            if (!textEl.contains(document.getSelection().anchorNode)) textEl.focus();
            let list = selectedList();
            if (!list || !textEl.contains(list)) {
              const previous = new Set(textEl.querySelectorAll('ul'));
              document.execCommand('insertUnorderedList');
              list = selectedList() || [...textEl.querySelectorAll('ul')].find((ul) => !previous.has(ul));
            }
            if (list && textEl.contains(list)) {
              list.toggleAttribute('data-checklist');
              syncFormatState();
              list.querySelectorAll(':scope > li').forEach((li) => delete li.dataset.checked);
              work.content = textEl.innerHTML;
              markDirty();
              syncCheckBar();
            }
            return;
          }
          if (b.dataset.cmd) {
            if (!textEl.contains(document.getSelection().anchorNode)) textEl.focus();
            document.execCommand(b.dataset.cmd, false, null);
            work.content = textEl.innerHTML;
            markDirty();
            syncFormatState();
            return;
          }
          if (b.dataset.width) {
            penWidth = Number(b.dataset.width);
            eraser = false;
            modal.querySelectorAll('[data-width],[data-eraser]').forEach((x) => x.classList.toggle('active', x === b));
            return;
          }
          if (b.hasAttribute('data-eraser')) {
            eraser = !eraser;
            modal.querySelectorAll('[data-width]').forEach((x) => x.classList.toggle('active', !eraser && Number(x.dataset.width) === penWidth));
            b.classList.toggle('active', eraser);
            return;
          }
          if (b.hasAttribute('data-undo')) {
            if (work.drawing.length) { work.drawing.pop(); redraw(); markDirty(); }
            return;
          }
          if (b.hasAttribute('data-paper')) { pickPaper(); return; }
          if (b.hasAttribute('data-invite')) { pickPeople(); return; }
          if (b.hasAttribute('data-delete')) { removeNote(); }
        });

        const pickPaper = () => openModal(
          `<div class="modal-head"><h2>Briefpapier</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
           <div class="paper-grid">${PAPERS.map((p) => `<button type="button" class="paper-opt${p.key === work.paper ? ' active' : ''}" data-key="${p.key}" style="${esc(paperStyle(p.key))}">
             <span class="paper-prev"><span></span></span><span class="paper-name">${esc(p.name)}</span></button>`).join('')}</div>`,
          {
            onMount: (m2, close2) => m2.addEventListener('click', (e) => {
              const o = e.target.closest('[data-key]');
              if (!o) return;
              work.paper = o.dataset.key;
              $m('#note-paper').setAttribute('style', paperStyle(work.paper));
              paintPaper();
              markDirty();
              close2();
            }),
          }
        );

        const pickPeople = () => {
          const others = state.users.filter((u) => u.id !== state.me.id);
          if (!others.length) { toast('Es gibt noch niemanden zum Einladen.'); return; }
          openModal(
            `<div class="modal-head"><h2>Einladen</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
             <p class="hint">Eingeladene sehen und bearbeiten die Notiz. Sie wird dann zu einer gemeinsamen Notiz.</p>
             <div class="invite-list">${others.map((u) => `<label class="invite-row" style="${colorVars(u.color)}">
               <input type="checkbox" value="${esc(u.id)}" ${work.sharedWith.includes(u.id) ? 'checked' : ''}>
               <span class="mini-photo">${avatarHtml(u)}</span><span>${esc(fullName(u))}</span></label>`).join('')}</div>
             <div class="modal-actions"><button type="button" class="btn primary" id="invite-ok">Übernehmen</button></div>`,
            {
              onMount: (m2, close2) => $('#invite-ok', m2).addEventListener('click', () => {
                work.sharedWith = [...m2.querySelectorAll('input:checked')].map((i) => i.value);
                $m('#note-people').innerHTML = peopleHtml();
                markDirty();
                close2();
                toast(work.sharedWith.length ? '👥 Eingeladen – wird beim Hochladen übernommen.' : '🔒 Wieder nur für dich – wird beim Hochladen übernommen.');
              }),
            }
          );
        };

        const finish = () => { close(); render(); };
        const removeNote = async () => {
          if (!noteId) {
            if (!(await dsAsk('Diese neue Notiz verwerfen?', { yes: 'Verwerfen', danger: true }))) return;
            try { localStorage.removeItem(draftKey(null)); } catch { /* egal */ }
            finish();
            return;
          }
          if (!(await dsAsk(mine ? 'Diese Notiz für alle löschen?' : 'Diese gemeinsame Notiz verlassen? Du siehst sie dann nicht mehr.', { yes: mine ? 'Löschen' : 'Verlassen', danger: true }))) return;
          try {
            if (mine) must(await sb.from('notes').delete().eq('id', noteId));
            else must(await sb.rpc('leave_note', { p_note: noteId }));
            state.notes = state.notes.filter((n) => n.id !== noteId);
            try { localStorage.removeItem(draftKey(noteId)); } catch { /* egal */ }
            toast(mine ? '🗑️ Notiz gelöscht.' : '🚪 Notiz verlassen.');
            finish();
          } catch (ex) { toast(ex.message); }
        };

        btnUp.addEventListener('click', async () => {
          work.title = titleEl.value.trim();
          work.content = sanitizeNoteHtml(textEl.innerHTML);
          btnUp.disabled = true;
          btnUp.textContent = '⏳ Lädt …';
          try {
            const payload = { title: work.title, content: work.content, drawing: work.drawing, paper: work.paper };
            const selected = await photos.read();
            if (!work.title && !noteText(work) && !work.drawing.length && !selected.length) throw Error('Die Notiz ist noch leer.');
            if (work.photos) payload.photos_input = selected;
            if (mine) payload.shared_with = work.sharedWith;
            let row;
            if (!noteId) {
              row = must(await sb.from('notes').insert(payload).select().single());
              try { localStorage.removeItem(draftKey(null)); } catch { /* egal */ }
            } else {
              const cur = must(await sb.from('notes').select('updated_at, updated_by').eq('id', noteId).maybeSingle());
              if (!cur) throw new Error('Die Notiz wurde inzwischen gelöscht.');
              if (cur.updated_at !== baseUpdatedAt && cur.updated_by !== state.me.id) {
                const who = userById(cur.updated_by);
                if (!(await dsAsk(`${who ? who.firstName : 'Jemand'} hat die Notiz inzwischen geändert. Mit deiner Version überschreiben?`, { yes: 'Überschreiben', danger: true }))) {
                  dirty = true; syncButtons(); return;
                }
              }
              row = must(await sb.from('notes').update(payload).eq('id', noteId).select().single());
            }
            const n = mapNote(row);
            upsertBy(state.notes, n, true);
            state.notes.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
            noteId = n.id;
            baseUpdatedAt = n.updatedAt;
            try { localStorage.removeItem(draftKey(noteId)); } catch { /* egal */ }
            delete work.photos;
            clearTimeout(markDirty.t);
            dirty = false;
            uploaded = true;
            $m('#note-meta').textContent = metaHtml();
            syncButtons();
            catchAnimation('Hochgeladen!');
            if (isShared(n) || !mine) toast('Jetzt kannst du die anderen benachrichtigen.');
            syncFixedEmbeds(n.id);
          } catch (ex) {
            toast(ex.message);
            dirty = true;
            syncButtons();
          }
        });

        btnNotify.addEventListener('click', async () => {
          btnNotify.disabled = true;
          try {
            await invokeOrThrow({ action: 'note', noteId });
            btnNotify.textContent = '✓🔔';
            uploaded = false;
            toast('🔔 Die anderen wurden benachrichtigt.');
          } catch (ex) {
            toast(ex.message);
            btnNotify.disabled = false;
          }
        });

        $m('#note-close').addEventListener('click', async () => {
          if (dirty && (titleEl.value.trim() || noteText({ content: textEl.innerHTML }) || work.drawing.length || work.photos)) {
            if (!(await dsAsk('Noch nicht hochgeladen. Trotzdem schließen? Der Entwurf bleibt auf diesem Handy gespeichert.', { yes: 'Schließen', no: 'Weiter schreiben' }))) return;
            saveDraft();
          }
          finish();
        });

        // Live-Änderung von anderen übernehmen, wenn hier nichts Ungespeichertes ist
        modal.addEventListener('note-remote', () => {
          const n = state.notes.find((x) => x.id === noteId);
          if (!n || dirty || n.updatedAt === baseUpdatedAt) return;
          photos.reset(notePhotos(n));
          Object.assign(work, { title: n.title, content: n.content, drawing: [...n.drawing], paper: n.paper, sharedWith: [...n.sharedWith] });
          baseUpdatedAt = n.updatedAt;
          titleEl.value = n.title;
          textEl.innerHTML = sanitizeNoteHtml(n.content);
          $m('#note-paper').setAttribute('style', paperStyle(n.paper));
          modal.setAttribute('style', paperStyle(n.paper));
          $m('#note-meta').textContent = metaHtml();
          $m('#note-people').innerHTML = peopleHtml();
          sizeCanvas();
          toast('📝 Die Notiz wurde gerade von jemand anderem aktualisiert.');
        });

        const onResize = () => sizeCanvas();
        window.addEventListener('resize', onResize);
        new MutationObserver(() => { if (!modal.isConnected) window.removeEventListener('resize', onResize); })
          .observe($('#modal-root'), { childList: true });
        requestAnimationFrame(sizeCanvas);
        syncButtons();
        if (!id && !isIos) titleEl.focus();
      },
    }
  );
}

/* -------------------------------------------------------------------------
 * Board der Schande
 *  – Kreidetafel mit Polaroids der Trainer, darunter die Striche (bis 10)
 *  – Strafkatalog (Vorlagen müssen von allen beglaubigt werden)
 *  – Bestrafen → Urteil (weiß/gold) · Strafe für den Bestraften (schwarz/rot/gold)
 * ---------------------------------------------------------------------- */

const STRIKE_VALUES = [0.5, 1, 2];
const FINE_STRIKES = 10;
const STRIKE_STATUS = {
  pending: '⏳ vorläufig – wartet auf Anerkennung',
  appealed: '⚖️ Einspruch eingelegt',
  withdrawn: '🕊️ zurückgezogen',
};
const HISTORY_LABELS = {
  given: 'Urteil verkündet', acknowledged: 'Anerkannt', appealed: 'Einspruch eingelegt',
  upheld: 'Neu bewertet', forced: 'Durchgeboxt – rechtskräftig', withdrawn: 'Zurückgezogen',
};

function mapStrike(r) {
  return {
    id: r.id,
    userId: r.user_id,
    givenBy: r.given_by,
    messageId: r.message_id,
    value: Number(r.value) || 1,
    title: r.title || 'Strich',
    description: r.description || '',
    reason: r.reason || '',
    status: r.status || 'active',
    final: Boolean(r.final),
    appealText: r.appeal_text || '',
    verdictText: r.verdict_text || '',
    acknowledgedAt: r.acknowledged_at,
    hasPhotos: Boolean(r.has_photos),
    hasPhoto: Boolean(r.has_photo),
    ruleId: r.rule_id || null,
    history: Array.isArray(r.history) ? r.history : [],
    createdAt: r.created_at,
  };
}
function mapRule(r) {
  return {
    hasPhotos: Boolean(r.has_photos),
    id: r.id, title: r.title, description: r.description || '', value: Number(r.value) || 1,
    createdBy: r.created_by, approvedBy: r.approved_by || [], approvedAt: r.approved_at, createdAt: r.created_at, icon: r.icon || null,
  };
}
function mapFine(r) {
  return {
    id: r.id, userId: r.user_id, confirmedBy: r.confirmed_by || [], settledAt: r.settled_at, createdAt: r.created_at,
    confirmations: Array.isArray(r.confirmations) ? r.confirmations : [],
  };
}
function upsertBy(list, item, front = false) {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item; else if (front) list.unshift(item); else list.push(item);
}

function strikeWord(v) {
  return `${fmtNum(v)} ${Number(v) === 1 ? 'Strich' : 'Striche'}`;
}
function strikeStatusLabel(s) {
  if (s.status === 'active') return s.final ? '🔨 durchgeboxt – rechtskräftig' : '✓ anerkannt – rechtskräftig';
  return STRIKE_STATUS[s.status] || s.status;
}
function nameOf(id, fallback = 'Unbekannt') {
  const u = id && userById(id);
  return u ? u.firstName : fallback;
}

/* ---- Motive ---------------------------------------------------------- */

/** Goldener Ring mit grünen Juwelen – fürs Vergeben und Urteilen */
function judgeEmblem(size = 74) {
  const spokes = [0, 90, 180, 270].map((a) =>
    `<path transform="rotate(${a} 50 50)" d="M50 4 57 20 50 16 43 20Z" fill="url(#jg)" stroke="#8a6410" stroke-width="1"/>`).join('');
  const gems = [[50, 14], [86, 50], [50, 86], [14, 50]].map(([x, y]) =>
    `<circle cx="${x}" cy="${y}" r="5" fill="#3fc070" stroke="#0e5c33" stroke-width="1.6"/><circle cx="${x - 1.5}" cy="${y - 1.6}" r="1.4" fill="#c9f7d9"/>`).join('');
  return `<svg class="judge-emblem" viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true">
    <defs><linearGradient id="jg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff4c2"/><stop offset=".45" stop-color="#e3b93c"/><stop offset="1" stop-color="#9c7414"/></linearGradient></defs>
    ${spokes}
    <circle cx="50" cy="50" r="36" fill="none" stroke="url(#jg)" stroke-width="7"/>
    <circle cx="50" cy="50" r="36" fill="none" stroke="#8a6410" stroke-width="1" opacity=".6"/>
    <path d="M50 14Q63 50 50 86Q37 50 50 14Z M14 50Q50 63 86 50Q50 37 14 50Z" fill="none" stroke="url(#jg)" stroke-width="3.5"/>
    <circle cx="50" cy="50" r="9" fill="#f4f4ef" stroke="#a9a9a2" stroke-width="2"/>
    <circle cx="50" cy="50" r="3.6" fill="#3fc070"/>${gems}
  </svg>`;
}

function judgeHeadHtml(title, sub = '', closable = true) {
  return `<div class="judge-head">
    ${judgeEmblem()}
    <div class="judge-titles"><span class="judge-sub">${esc(sub || 'Gericht der Familie')}</span><h2>${esc(title)}</h2></div>
    ${closable ? '<button class="icon-btn" data-close aria-label="Schließen">✕</button>' : ''}
  </div>`;
}

/* ---- Bilderset für den Strafkatalog (selbst gezeichnet, Pokémon-Stil) ---- */

const _O = 'stroke="#2b2b2b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"';
function _potion(x, y, s, c) {
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <path d="M22 2h6v4h-6" fill="#cfd3dc"/><rect x="10" y="0" width="12" height="7" rx="2" fill="#cfd3dc"/>
    <rect x="12" y="7" width="8" height="5" fill="#eef0f5"/>
    <rect x="2" y="12" width="28" height="38" rx="9" fill="#efe8f7"/>
    <path d="M2 41h28a9 9 0 0 1-9 9H11a9 9 0 0 1-9-9z" fill="${c}"/>
    <rect x="7" y="22" width="18" height="11" rx="2" fill="#fff"/><path d="M16 24.5v6M13 27.5h6" stroke="${c}"/>
    <path d="M7 17v3" stroke="#fff" stroke-width="2.5"/></g>`;
}
const BOARD_ICONS = {
  trank: ['Leerer Trank', `${_potion(16, 7, 1, '#9b59d0')}<path d="M54 30c3 4 4 6 4 8a4 4 0 0 1-8 0c0-2 1-4 4-8z" fill="#bfe3ff"/>`],
  traenke: ['Leere Tränke', `${_potion(0, 26, 0.6, '#9b59d0')}${_potion(41, 26, 0.6, '#e85fa5')}${_potion(19, 14, 0.82, '#f39c34')}`],
  deponitox: ['Deponitox (Müll)', `<path d="M30 14c-6-4-10-3-12 0 3 2 7 2 12 0zM34 14c6-4 10-3 12 0-3 2-7 2-12 0z" fill="#5d9447"/>
    <path d="M12 56c-4-14 2-30 14-34h12c12 4 18 20 14 34z" fill="#7bb661"/><path d="M26 22c-2-4 0-8 6-8s8 4 6 8" fill="#7bb661"/>
    <path d="M44 47l6-2 1 5-6 1z" fill="#c9a26b"/>
    <ellipse cx="25" cy="38" rx="4.5" ry="5.5" fill="#fff"/><circle cx="26" cy="39" r="2.4" fill="#2b2b2b"/>
    <ellipse cx="39" cy="38" rx="4.5" ry="5.5" fill="#fff"/><circle cx="38" cy="39" r="2.4" fill="#2b2b2b"/>
    <path d="M20 31l8 3M44 31l-8 3" fill="none"/><path d="M24 48q8 5 16 0" fill="none"/><path d="M30 49.6v3h4v-3" fill="#fff"/>`],
  smogon: ['Smogon (Gestank)', `<circle cx="11" cy="20" r="6" fill="#c7b5e0"/><circle cx="55" cy="48" r="5" fill="#c7b5e0"/><circle cx="52" cy="16" r="4" fill="#c7b5e0"/>
    <circle cx="32" cy="37" r="20" fill="#9c6cc9"/><circle cx="21" cy="27" r="3" fill="#b996dd"/><circle cx="44" cy="49" r="3.5" fill="#b996dd"/>
    <path d="M24 12q2-3 0-6M32 12q2-3 0-6M40 12q2-3 0-6" fill="none" stroke="#7a9a3a"/>
    <path d="M23 35q4-3 8 0M35 35q4-3 8 0" fill="none"/><path d="M26 42q6 5 12 0z" fill="#fff"/>`],
  chaos: ['Chaos-Wirbel', `<path d="M8 12q24-6 48 0q-6 10-16 14q6 6-2 12q4 6-4 10q2 6-4 8q-2-6 0-8q-8-2-6-8q-8-4-2-10q-12-4-14-18z" fill="#c4ccd6"/>
    <path d="M14 16q18 4 36 0M21 26q12 3 21 0M25 36q8 2 13 0M28 45q4 1 7 0" fill="none"/>
    <path d="M3 34l6-2 1 6 4 2-1 4-8-3z" fill="#e85b5b"/><rect x="50" y="30" width="7" height="10" rx="1.5" fill="#f2c14e" transform="rotate(20 53 35)"/><path d="M47 52l8-2 1 7-8 1z" fill="#fff"/>`],
  klo: ['Karpador im Klo', `<ellipse cx="40" cy="18" rx="13" ry="12" fill="#e7ecf1"/><rect x="8" y="12" width="15" height="22" rx="3" fill="#f4f6f8"/>
    <path d="M12 34h48q0 14-14 18v6H28v-6q-16-4-16-18z" fill="#f4f6f8"/><ellipse cx="36" cy="34" rx="22" ry="5" fill="#9fd3f0"/>
    <path d="M37 22l2-5 3 4 3-4 1 5" fill="#f5c542"/><path d="M29 34q0-12 11-12t11 12z" fill="#f08a3c"/>
    <circle cx="37" cy="28" r="2.8" fill="#fff"/><circle cx="37.6" cy="28.4" r="1.2" fill="#2b2b2b"/><circle cx="46" cy="31" r="2" fill="#fff"/>
    <path d="M18 28q-4-4-2-8M56 26q4-2 4-6" fill="none" stroke="#9fd3f0"/>`],
  waesche: ['Wäscheberg', `<path d="M11 30q3-13 14-9q6-9 15-2q11-4 13 11z" fill="#fff"/><path d="M28 21q6-7 13-1v10H28z" fill="#e94b4b"/>
    <path d="M46 26l7 10-4 3-6-6z" fill="#5aa0e6"/><path d="M8 30h48l-5 26H13z" fill="#d9a55b"/>
    <path d="M10 38h44M12 46h40M22 31l2 25M32 31v25M42 31l-2 25" fill="none" stroke="#9a6a2e" stroke-width="2"/>
    <rect x="6" y="27" width="52" height="6" rx="3" fill="#c48a3f"/>`],
  sleimok: ['Sleimok (Sauerei)', `<ellipse cx="32" cy="57" rx="27" ry="4.5" fill="#7d55a3"/>
    <path d="M8 56q-2-10 6-14q-2-12 10-16q6-12 16-6q12 0 12 12q10 4 6 14q4 4 0 10z" fill="#9b6bc4"/>
    <path d="M18 57v3M45 57v4" stroke="#7d55a3" stroke-width="4"/>
    <circle cx="27" cy="34" r="3.8" fill="#fff"/><circle cx="27.5" cy="34.5" r="1.6" fill="#2b2b2b"/><circle cx="40" cy="34" r="3.8" fill="#fff"/><circle cx="39.5" cy="34.5" r="1.6" fill="#2b2b2b"/>
    <path d="M25 44q8 7 17 0z" fill="#3b2450"/>`],
  geschirr: ['Dreckiges Geschirr', `<path d="M8 48v4a22 7 0 0 0 44 0v-4M8 42v4a22 7 0 0 0 44 0v-4" fill="#e6eaee"/>
    <ellipse cx="30" cy="36" rx="22" ry="7" fill="#fff"/><path d="M8 36v4a22 7 0 0 0 44 0v-4" fill="#eef1f4"/>
    <ellipse cx="30" cy="36" rx="14" ry="4" fill="#eef1f4"/><path d="M22 35q4-3 7 0t7 0" fill="none" stroke="#c0392b" stroke-width="3"/>
    <path d="M56 8v44M53 8v7M59 8v7M53 15q3 3 6 0" fill="none"/>
    <path d="M17 26q2-3 0-6M25 24q2-3 0-6M33 26q2-3 0-6" fill="none" stroke="#7a9a3a"/>`],
  relaxo: ['Relaxo (Faulpelz)', `<path d="M12 24l2-11 9 7zM46 24l-2-11-9 7z" fill="#2f6f79"/><circle cx="29" cy="39" r="22" fill="#2f6f79"/>
    <path d="M13 41q0-14 16-14t16 14q0 11-16 12t-16-12z" fill="#efe2c4"/>
    <path d="M19 39h7M32 39h7" fill="none"/><path d="M24 46q5 3 10 0" fill="none"/><path d="M25 46.6l1 2 1-1.4M31 46.6l1 1.4 1-2" fill="#fff" stroke-width="1.5"/>
    <path d="M46 6h8l-8 9h8M54 21h5l-5 6h5" fill="none" stroke="#4a7fc1"/>`],
  beere: ['Krümel & Reste', `<path d="M32 15q-10-8-16 0q8 6 16 0zM32 15q8-10 16-4q-6 8-16 4z" fill="#5fae4e"/>
    <path d="M32 17c-14 0-22 10-22 22s10 19 22 19 22-8 22-19q0-4-2-8a5 5 0 0 1-6-6 5 5 0 0 1-4-6q-4-2-10-2z" fill="#e2483d"/>
    <circle cx="24" cy="36" r="1.4" fill="#ffd9a8" stroke="none"/><circle cx="32" cy="44" r="1.4" fill="#ffd9a8" stroke="none"/><circle cx="40" cy="38" r="1.4" fill="#ffd9a8" stroke="none"/><circle cx="26" cy="48" r="1.4" fill="#ffd9a8" stroke="none"/>
    <circle cx="55" cy="22" r="1.8" fill="#e2483d"/><circle cx="59" cy="31" r="1.4" fill="#e2483d"/><path d="M17 38q0-8 6-12" stroke="#fff" fill="none"/>`],
  schuh: ['Schuhe im Weg', `<path d="M6 46h52v6a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill="#fff"/>
    <path d="M8 46q0-14 6-20l12 2q4 8 14 10l14 4q4 2 4 4z" fill="#e94b4b"/>
    <path d="M23 31l4 3M27 29l4 4M31 31l3 3" fill="none" stroke="#fff" stroke-width="2"/><path d="M30 41q9 4 22 4" stroke="#fff" stroke-width="3" fill="none"/>
    <path d="M12 60q4 3 9 0M30 61q4 2 8 0" fill="none" stroke="#8b5a2b" stroke-width="2.5"/>`],
  licht: ['Licht brennt', `<path d="M32 2v5M11 11l4 4M53 11l-4 4M4 28h6M54 28h6" fill="none" stroke="#f5c542"/>
    <path d="M32 9a16 16 0 0 0-10 28q3 3 3 8h14q0-5 3-8a16 16 0 0 0-10-28z" fill="#fde68a"/>
    <path d="M34 15l-8 14h6l-3 10 9-15h-6z" fill="#f5b700" stroke-width="1.8"/>
    <rect x="24" y="45" width="16" height="11" rx="2" fill="#b8bfc9"/><path d="M24 50h16" fill="none"/><path d="M28 56h8v3h-8z" fill="#8a929c"/>`],
  handy: ['Handy am Tisch', `<rect x="18" y="6" width="28" height="52" rx="5" fill="#3b4a5a"/><rect x="21.5" y="12" width="21" height="38" rx="2" fill="#bfe3ff" stroke-width="1.5"/>
    <circle cx="32" cy="31" r="7" fill="#fff"/><path d="M25 31a7 7 0 0 1 14 0z" fill="#e3350d"/><path d="M25 31h14" fill="none"/><circle cx="32" cy="31" r="2" fill="#fff"/>
    <circle cx="46" cy="9" r="7" fill="#e3350d"/><path d="M46 5.5v4M46 12.4v.1" stroke="#fff" stroke-width="2.4"/>`],
  kaputt: ['Kaputt gemacht', `<g transform="rotate(-18 32 26)"><path d="M8 28a24 24 0 0 1 48 0z" fill="#e3350d"/><path d="M8 28h48" fill="none"/></g>
    <path d="M8 38h20a5 5 0 0 0 8 0h20a24 24 0 0 1-48 0z" fill="#fff"/>
    <path d="M14 48l6-3 2 5M43 51l4-5 3 3" fill="none"/>
    <path d="M52 8l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5zM10 6l1 2.6 2.6 1-2.6 1-1 2.6-1-2.6-2.6-1 2.6-1z" fill="#f5c542" stroke-width="1.5"/>`],
  pokeball: ['Pokéball', `<circle cx="32" cy="32" r="24" fill="#fff"/><path d="M8 32a24 24 0 0 1 48 0z" fill="#e3350d"/><path d="M8 32h48" fill="none"/>
    <circle cx="32" cy="32" r="7.5" fill="#fff"/><circle cx="32" cy="32" r="3" fill="#fff"/>`],
};
const BOARD_ICON_GUESS = [
  [/mehrere|flaschen|tr(ä|ae)nke/i, 'traenke'], [/flasche|trank/i, 'trank'], [/m(ü|ue)ll|abfall/i, 'deponitox'],
  [/chaos|unordnung|durcheinander/i, 'chaos'], [/klo|toilette|wc/i, 'klo'], [/w(ä|ae)sche/i, 'waesche'],
  [/geschirr|teller|tasse|sp(ü|ue)l/i, 'geschirr'], [/schuh/i, 'schuh'], [/licht|lampe/i, 'licht'], [/handy|telefon|tablet/i, 'handy'],
  [/stink|gestank|pups|geruch/i, 'smogon'], [/dreck|sauerei|schmutz|kleckern|matsch/i, 'sleimok'],
  [/faul|schlaf|pennen|rumliegen/i, 'relaxo'], [/essen|kr(ü|ue)mel|snack|reste/i, 'beere'], [/kaputt|zerbrochen/i, 'kaputt'],
];
/** Bild eines Grundes: selbst gewählt, sonst passend zum Titel geraten ('none' = bewusst keins) */
function ruleIconKey(rule, title = rule?.title) {
  if (rule?.icon === 'none') return null;
  if (rule?.icon && BOARD_ICONS[rule.icon]) return rule.icon;
  return (BOARD_ICON_GUESS.find(([re]) => re.test(title || '')) || [])[1] || null;
}
function boardIconSvg(key, cls = 'board-ico') {
  const ico = key && BOARD_ICONS[key];
  return ico ? `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true"><g ${_O}>${ico[1]}</g></svg>` : '';
}
function strikeIconKey(s) {
  return ruleIconKey(state.rules.find((r) => r.id === s.ruleId), s.title);
}
function iconChoicesHtml(name, selected) {
  return `<div class="icon-pick">
    <label class="icon-opt"><input type="radio" name="${name}" value=""${!selected ? ' checked' : ''}><span><i class="icon-auto">✨</i><small>Automatisch</small></span></label>
    ${Object.entries(BOARD_ICONS).map(([k, [label]]) => `<label class="icon-opt"><input type="radio" name="${name}" value="${k}"${selected === k ? ' checked' : ''}><span>${boardIconSvg(k)}<small>${esc(label)}</small></span></label>`).join('')}
    <label class="icon-opt"><input type="radio" name="${name}" value="none"${selected === 'none' ? ' checked' : ''}><span><i class="icon-auto">🚫</i><small>Kein Bild</small></span></label>
  </div>`;
}
function openRuleIconPicker(rule) {
  openModal(`${judgeHeadHtml('Bild wählen', rule.title)}
    <form class="form" id="icon-form">
      ${iconChoicesHtml('icon', rule.icon || '')}
      <p class="hint">„Automatisch“ sucht ein passendes Bild zum Titel aus.</p>
      <div class="modal-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="submit" class="btn judge-btn">Übernehmen</button></div>
    </form>`, {
    cls: 'judge',
    onMount: (modal, close) => {
      const form = $('#icon-form', modal);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = form.querySelector('[type=submit]'); btn.disabled = true;
        try {
          upsertBy(state.rules, mapRule(must(await sb.rpc('set_rule_icon', { p_rule: rule.id, p_icon: form.elements.icon.value }))));
          close(); render();
        } catch (ex) { toast(ex.message); btn.disabled = false; }
      });
    },
  });
}

const SCALES_SVG = `<svg class="scales" viewBox="0 0 48 40" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
  <path d="M24 4v32M14 36h20M8 10h32M24 4l-2 6h4z"/><circle cx="24" cy="4" r="1.6" fill="currentColor"/>
  <path d="M8 10 2 24h12L8 10zM40 10l-6 14h12L40 10z"/><path d="M2 24a6 4 0 0 0 12 0M34 24a6 4 0 0 0 12 0"/></svg>`;

/* ---- Kreidestriche --------------------------------------------------- */

/**
 * Strichliste in Kreide. Alles oberhalb von `burnFrom` wird eingebrannt (Animation).
 * Jede Linie endet bei einem Wert (1, 2, … bzw. x,5 für den halben Strich).
 */
function tallySvg(value, burnFrom = null) {
  const v = Math.min(Number(value) || 0, FINE_STRIKES);
  const whole = Math.floor(v);
  const half = v % 1 !== 0;
  const lines = [];
  const x0 = (g) => 8 + g * 64;
  const draw = (i, frac) => {
    const g = Math.floor(i / 5), k = i % 5;
    let d;
    if (k < 4) {
      const x = x0(g) + k * 11 + (i % 2 ? 1 : -1);
      d = `M${x} ${44 - 38 * frac} L${x + (k % 2 ? 1.5 : -1)} 46`;
    } else {
      const sx = x0(g) - 6, sy = 38, ex = x0(g) + 40, ey = 10;
      d = `M${sx} ${sy} L${sx + (ex - sx) * frac} ${sy + (ey - sy) * frac}`;
    }
    lines.push({ d, end: i + frac });
  };
  for (let i = 0; i < whole; i++) draw(i, 1);
  if (half) draw(whole, 0.5);
  const from = burnFrom == null ? Infinity : Math.max(0, Math.min(burnFrom, v));
  let n = 0;
  const burnDelay = new Map();
  for (const l of lines) if (l.end > from) burnDelay.set(l, 0.35 + 0.55 * n++);
  const delay = (l) => `--bd:${burnDelay.get(l).toFixed(2)}s`;
  return `<svg class="tally" viewBox="0 0 132 52" aria-label="${fmtNum(v)} Striche">
    <g class="scorch">${lines.map((l) => `<path d="${l.d}"${burnDelay.has(l) ? ` class="burn-scorch" style="${delay(l)}"` : ''}/>`).join('')}</g>
    <g class="embers">${lines.filter((l) => burnDelay.has(l)).map((l) => `<path class="e1" d="${l.d}" style="${delay(l)}"/><path class="e2" d="${l.d}" style="${delay(l)}"/>`).join('')}</g>
    <g filter="url(#chalk)" stroke="#f3f1e7" stroke-width="3.6" stroke-linecap="round" fill="none">${lines.map((l) =>
      burnDelay.has(l) ? `<path class="burn" pathLength="1" d="${l.d}" style="${delay(l)}"/>` : `<path d="${l.d}"/>`).join('')}</g>
  </svg>`;
}

const CHALK_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <filter id="chalk" x="-10%" y="-10%" width="120%" height="120%">
    <feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="4" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="2.6" result="d"/>
    <feComposite in="d" in2="n" operator="in" result="c"/>
    <feMerge><feMergeNode in="d"/><feMergeNode in="c"/></feMerge>
  </filter>
  <filter id="ember" filterUnits="userSpaceOnUse" x="-20" y="-20" width="172" height="92"><feGaussianBlur stdDeviation="2.4"/></filter></defs></svg>`;

/* ---- Einbrennen: neue Striche beim ersten Betreten des Boards ---------- */

const BURN_KEY = 'familie.burned';
const burning = new Set(); // läuft gerade (falls neu gezeichnet wird)

/** Liefert die Striche, die auf diesem Gerät noch nicht eingebrannt wurden, und merkt sie sich. */
let burnIntro = null; // Striche, deren Ankündigung gerade angezeigt wird

/**
 * Neue Striche, die auf diesem Handy noch nicht eingebrannt wurden.
 * Beim Öffnen des Boards erscheint zuerst eine Textbox – erst danach brennt die Animation.
 */
function takeFreshStrikes() {
  // Solange eine Urteils-/Strafmeldung offen ist, warten – sonst verpasst man die Animation
  if (!state.boardLoaded || verdictOpen) return { fresh: [], paused: false };
  const visible = state.strikes.filter((s) => s.status !== 'withdrawn');
  const seen = lsGet(BURN_KEY, null);
  if (!Array.isArray(seen)) {
    // Erster Start mit dieser Version: Bestehendes nicht animieren
    lsSet(BURN_KEY, visible.map((s) => s.id));
    return { fresh: [], paused: false };
  }
  const seenSet = new Set(seen);
  const fresh = visible.filter((s) => !seenSet.has(s.id) || burning.has(s.id));
  const waiting = fresh.filter((s) => !burning.has(s.id));
  if (waiting.length && !burnIntro) {
    burnIntro = waiting.map((s) => s.id);
    setTimeout(() => announceBurn(waiting), 80);
  }
  return { fresh, paused: Boolean(burnIntro) };
}

function announceBurn(list) {
  const pages = list.map((s) => {
    const who = s.userId === state.me.id ? 'Du hast' : `${nameOf(s.userId)} hat`;
    return `${who} ${strikeWord(s.value)} bekommen – „${s.title}“${s.status !== 'active' ? ' (noch vorläufig)' : ''}.`;
  });
  pages.push(list.length > 1 ? 'Die Striche werden jetzt in die Tafel eingebrannt …' : 'Der Strich wird jetzt in die Tafel eingebrannt …');
  dsSay('', { speaker: 'Board der Schande', pages }).then(() => {
    const seenSet = new Set(lsGet(BURN_KEY, []));
    for (const id of burnIntro || []) {
      seenSet.add(id);
      burning.add(id);
      setTimeout(() => burning.delete(id), 6000);
    }
    lsSet(BURN_KEY, [...seenSet].slice(-500));
    burnIntro = null;
    const board = document.querySelector('.board.burn-paused');
    if (board) board.classList.remove('burn-paused');
  });
}

/* ---- Zählen ------------------------------------------------------------ */

function settledFines(userId) {
  return state.fines.filter((f) => f.userId === userId && f.settledAt).length;
}
function strikeSum(userId, pred = (s) => s.status !== 'withdrawn') {
  return state.strikes.filter((s) => s.userId === userId && pred(s)).reduce((a, s) => a + s.value, 0);
}
/** Striche auf der Tafel = alle vergebenen − 10 je bezahlter Strafe */
function boardOpen(userId) {
  return Math.max(0, strikeSum(userId) - FINE_STRIKES * settledFines(userId));
}
/** Davon rechtskräftig (Voraussetzung fürs Bezahlen) */
function boardActive(userId) {
  return strikeSum(userId, (s) => s.status === 'active') - FINE_STRIKES * settledFines(userId);
}

/* ---- Board ----------------------------------------------------------- */

function openFine(userId) {
  return state.fines.find((f) => f.userId === userId && !f.settledAt);
}

function polaroidHtml(u, i, freshValue = 0) {
  const open = boardOpen(u.id);
  const over = Math.max(0, open - FINE_STRIKES);
  const pending = strikeSum(u.id, (s) => s.status === 'pending' || s.status === 'appealed');
  const rot = [-4, 3, -2, 5, -3][i % 5];
  const fine = open >= FINE_STRIKES ? openFine(u.id) : null;
  const confirmed = fine ? fine.confirmedBy : [];
  const payable = boardActive(u.id) >= FINE_STRIKES;
  return `<div class="pin-col${freshValue ? ' burning' : ''}">
    <button type="button" class="polaroid" style="--rot:${rot}deg;${colorVars(u.color)}" data-dossier="${esc(u.id)}" aria-label="Akte von ${esc(u.firstName)}">
      <span class="pin" aria-hidden="true"></span>
      <span class="photo">${avatarHtml(u)}</span>
      <span class="caption">${esc(u.firstName)}</span>
    </button>
    <div class="tally-wrap">
      ${tallySvg(open, freshValue ? open - freshValue : null)}
      ${freshValue ? `<span class="burn-plus" aria-hidden="true">+${fmtNum(freshValue)}</span>` : ''}
    </div>
    <div class="chalk count">${fmtNum(Math.min(open, FINE_STRIKES))} / ${FINE_STRIKES}${over ? ` <span class="over">+${fmtNum(over)} warten</span>` : ''}</div>
    ${pending ? `<div class="chalk pending">davon ${fmtNum(pending)} vorläufig</div>` : ''}
    ${open >= FINE_STRIKES ? `<div class="fine-box">
      <div class="fine-head">💶 10 € fällig!</div>
      ${!payable ? '<div class="chalk small">Bezahlen geht, sobald alle 10 Striche rechtskräftig sind.</div>' : `
      <div class="fine-confirm">${state.users.map((x) => `<span class="${confirmed.includes(x.id) ? 'ok' : ''}">${confirmed.includes(x.id) ? '✓' : '○'} ${esc(x.firstName)}</span>`).join('')}</div>
      ${confirmed.includes(state.me.id) ? '<div class="chalk small">Warte auf die anderen …</div>'
        : `<button type="button" class="btn small chalk-btn" data-fine="${esc(u.id)}">Bezahlung bestätigen</button>`}`}
    </div>` : ''}
  </div>`;
}

function ruleHtml(r) {
  const pendingRule = !r.approvedAt;
  const iApproved = r.approvedBy.includes(state.me.id);
  const mine = r.createdBy === state.me.id;
  return `<li class="rule${pendingRule ? ' proposal' : ''}">
    <div class="rule-top"><button type="button" class="rule-ico" data-rule-icon="${esc(r.id)}" aria-label="Bild für „${esc(r.title)}“ wählen">${boardIconSvg(ruleIconKey(r)) || '<span class="rule-ico-add">＋</span>'}</button><b>${esc(r.title)}</b><span class="rule-value">${strikeWord(r.value)}</span></div>
    ${r.description ? `<p>${esc(r.description)}</p>` : ''}
    ${cardPhotosHtml('rule', r)}
    ${pendingRule ? `<div class="rule-meta">Eingereicht von ${esc(nameOf(r.createdBy))} · beglaubigt ${r.approvedBy.length}/${state.users.length}
        (${state.users.map((u) => `${r.approvedBy.includes(u.id) ? '✓' : '○'} ${esc(u.firstName)}`).join(', ')})</div>
      <div class="rule-actions">
        ${iApproved ? '' : `<button type="button" class="btn small shame-btn" data-approve="${esc(r.id)}">✓ Beglaubigen</button>`}
        <button type="button" class="btn small shame-btn ghost" data-reject="${esc(r.id)}">${mine ? 'Zurückziehen' : '✕ Ablehnen'}</button>
      </div>` : ''}
  </li>`;
}

function logRowHtml(s) {
  return `<li><button type="button" class="log-row status-${esc(s.status)}" data-strike="${esc(s.id)}">
    <span class="log-who">${esc(nameOf(s.userId))}</span>
    <span class="log-what">${esc(s.title)}${s.hasPhoto ? ' 📷' : ''}</span>
    <span class="log-val">${s.status === 'withdrawn' ? '<s>' : ''}${strikeWord(s.value)}${s.status === 'withdrawn' ? '</s>' : ''}</span>
    <span class="log-meta">${esc(strikeStatusLabel(s))} · ${esc(formatDate(new Date(s.createdAt)))}</span>
  </button></li>`;
}

function renderBoard(view) {
  if (!state.me) { view.innerHTML = ''; return; }
  const users = [...state.users].sort((a, b) => a.firstName.localeCompare(b.firstName, 'de'));
  const approved = state.rules.filter((r) => r.approvedAt);
  const proposals = state.rules.filter((r) => !r.approvedAt);
  const toApprove = proposals.filter((r) => !r.approvedBy.includes(state.me.id)).length;
  const showAll = view.dataset.logAll === '1';
  const log = showAll ? state.strikes : state.strikes.slice(0, 12);
  const { fresh, paused } = takeFreshStrikes();
  const freshOf = (id) => fresh.filter((s) => s.userId === id).reduce((a, s) => a + s.value, 0);
  view.innerHTML = `${CHALK_DEFS}
  <div class="board shame${paused ? ' burn-paused' : ''}">
    <div class="court-divider" aria-hidden="true"><span>◆</span></div>
    <div class="shame-slate">
      <img class="shame-art top" src="img/court/board-oben.jpg" alt="">
      <div class="pins${fresh.length ? ' has-burn' : ''}">${users.map((u, i) => polaroidHtml(u, i, freshOf(u.id))).join('')}</div>
      <div class="doom-divider" aria-hidden="true"><i></i></div>
      <p class="board-note">Bei ${FINE_STRIKES} Strichen werden 10 € fällig. Erst wenn alle die Zahlung bestätigen, wird die Tafel geleert. Im Trainerpass bleiben die Striche erhalten.</p>
      ${toApprove ? `<button type="button" class="chalk-link" data-goto="katalog">⚖️ ${toApprove} ${toApprove === 1 ? 'Grund wartet' : 'Gründe warten'} auf deine Beglaubigung</button>` : ''}
      <img class="shame-art bottom" src="img/court/board-unten.jpg" alt="">
    </div>

    <section class="shame-sec" id="katalog">
      <div class="shame-sec-head"><h3>Strafkatalog</h3>
        <button type="button" class="shame-outline" id="rule-new">＋ Grund einreichen</button></div>
      ${proposals.length ? `<h4 class="shame-label">Zur Beglaubigung</h4><ul class="rules">${proposals.map(ruleHtml).join('')}</ul>` : ''}
      ${approved.length ? `<h4 class="shame-label">Rechtskräftig</h4><ul class="rules">${approved.map(ruleHtml).join('')}</ul>`
        : '<p class="hint">Noch keine beglaubigten Gründe. Reiche den ersten ein – alle müssen ihn beglaubigen.</p>'}
    </section>

    <section class="shame-sec" id="protokoll">
      <div class="shame-sec-head"><h3>Protokoll</h3></div>
      <p class="hint">Tippe auf einen Eintrag oder ein Polaroid – dort steht alles mit Datum und Uhrzeit.</p>
      ${log.length ? `<ul class="log">${log.map(logRowHtml).join('')}</ul>` : '<p class="hint">Noch keine Striche. Erstaunlich.</p>'}
      ${!showAll && state.strikes.length > log.length ? '<button type="button" class="shame-outline small" id="log-all">Alle anzeigen</button>' : ''}
    </section>
    <button type="button" class="punish-field" id="punish-btn">${SCALES_SVG}<span class="punish-label">Bestrafen</span></button>
  </div>`;

  $('#punish-btn', view).addEventListener('click', openPunishForm);
  $('#rule-new', view).addEventListener('click', openRuleForm);
  const all = $('#log-all', view);
  if (all) all.addEventListener('click', () => { view.dataset.logAll = '1'; render(); });
  view.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () =>
    document.getElementById(b.dataset.goto).scrollIntoView({ behavior: 'smooth' })));
  view.querySelectorAll('[data-rule-icon]').forEach((b) => b.addEventListener('click', () => { const rule = state.rules.find((x) => x.id === b.dataset.ruleIcon); if (rule) openRuleIconPicker(rule); }));
  view.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', () => ruleAction('approve_rule', b)));
  view.querySelectorAll('[data-reject]').forEach((b) => b.addEventListener('click', () => ruleAction('reject_rule', b)));
  view.querySelectorAll('[data-strike]').forEach((b) => b.addEventListener('click', () => openStrikeDetail(b.dataset.strike)));
  view.querySelectorAll('[data-fine]').forEach((b) => b.addEventListener('click', () => confirmFine(b.dataset.fine, b)));
  view.querySelectorAll('[data-dossier]').forEach((b) => b.addEventListener('click', () => openDossier(b.dataset.dossier)));
}

async function ruleAction(fn, btn) {
  const id = btn.dataset.approve || btn.dataset.reject;
  if (fn === 'reject_rule' && !(await dsAsk('Diesen Vorschlag wirklich verwerfen?', { yes: 'Verwerfen', danger: true }))) return;
  btn.disabled = true;
  try {
    const r = must(await sb.rpc(fn, { p_rule: id }));
    if (fn === 'reject_rule') state.rules = state.rules.filter((x) => x.id !== id);
    else {
      upsertBy(state.rules, mapRule(r));
      toast(r.approved_at ? '⚖️ Beglaubigt – der Grund ist jetzt rechtskräftig.' : '✓ Beglaubigt – es fehlen noch weitere Stimmen.');
    }
    render();
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
  }
}

async function confirmFine(userId, btn) {
  const u = userById(userId);
  if (!(await dsAsk(`Bestätigst du, dass ${u ? u.firstName : 'die Person'} die 10 € bezahlt hat?`, { yes: 'Bezahlt', no: 'Noch nicht' }))) return;
  btn.disabled = true;
  try {
    const f = mapFine(must(await sb.rpc('confirm_fine', { p_user: userId })));
    upsertBy(state.fines, f, true);
    if (f.settledAt) {
      await loadUsers();
      toast('🧽 Bezahlt – 10 Striche wurden von der Tafel gewischt (im Trainerpass bleiben sie).');
    } else {
      toast('💶 Bestätigt – jetzt müssen die anderen noch bestätigen.');
      invokeQuiet({ action: 'board', event: 'fine' });
    }
    render();
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
  }
}

/** Push auslösen, ohne bei Fehlern zu stören */
function invokeQuiet(body) {
  sb.functions.invoke('push', { body }).catch(() => {});
}

/* ---- Neuer Grund (Vorlage) ------------------------------------------- */

function valuePickerHtml(name, selected = 1) {
  return `<div class="value-pick">${STRIKE_VALUES.map((v) => `<label class="value-opt">
    <input type="radio" name="${name}" value="${v}" ${v === selected ? 'checked' : ''}><span>${strikeWord(v)}</span></label>`).join('')}</div>`;
}

function openRuleForm() {
  openModal(
    `${judgeHeadHtml('Neuer Grund', 'Gesetzesvorschlag')}
     <form class="form" id="rule-form">
       <label class="field"><span>Titel</span><input name="title" maxlength="60" required placeholder="z. B. Geschirr stehen lassen"></label>
       <label class="field"><span>Beschreibung</span><textarea name="description" maxlength="500" placeholder="Was genau ist der Verstoß?"></textarea></label>
       ${photoPickerHtml()}
       <div class="field"><span>Wertigkeit</span>${valuePickerHtml('value')}</div>
       <details class="icon-details"><summary>🖼️ Bild für den Katalog (optional)</summary>${iconChoicesHtml('icon', '')}</details>
       <p class="hint">Der Grund ist erst rechtskräftig und in der Schnellauswahl, wenn alle ihn beglaubigt haben.</p>
       <p class="error" id="rule-error"></p>
       <div class="modal-actions">
         <button type="button" class="btn" data-close>Abbrechen</button>
         <button type="submit" class="btn judge-btn">⚖️ Zur Beglaubigung einreichen</button>
       </div>
     </form>`,
    {
      cls: 'judge',
      onMount: (modal, close) => {
        const form = $('#rule-form', modal);
        const photos = mountPhotoPicker(form);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            const r = mapRule(must(await sb.rpc('propose_rule_with_photos', {
              p_photos: await photos.read(),
              p_title: form.elements.title.value, p_description: form.elements.description.value, p_value: Number(form.elements.value.value),
            })));
            const icon = form.elements.icon.value;
            upsertBy(state.rules, icon ? mapRule(must(await sb.rpc('set_rule_icon', { p_rule: r.id, p_icon: icon }))) : r);
            close();
            render();
            if (r.approvedAt) toast('⚖️ Der Grund ist rechtskräftig.');
            else { toast('📜 Eingereicht – wartet auf die Beglaubigung durch alle.'); invokeQuiet({ action: 'board', event: 'rule', ruleId: r.id }); }
          } catch (ex) {
            $('#rule-error', modal).textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

/* ---- Bestrafen (Urteil fällen) --------------------------------------- */

const PHOTO_LIMIT = 4;

function photoPickerHtml() {
  return `<div class="field card-photo-picker">
    <label class="photo-pick"><span>📷 Bilder hinzufügen</span><input type="file" accept="image/*" multiple></label>
    <small class="photo-status hint" role="status"></small>
    <button type="button" class="btn small photo-skip" hidden>Auswahl verwerfen</button><div class="photo-thumbs"></div>
  </div>`;
}

async function readCardPhotos(kind, id, slot = 0) {
  const row = must(await sb.from('card_photos').select('photos').eq(kind + '_id', id).eq('slot', slot).maybeSingle());
  return row?.photos || [];
}

function showPhoto(data, label) {
  openModal(`<div class="modal-head"><h2>${esc(label)}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <img class="photo-full" alt="${esc(label)}">`, { onMount: (modal) => { modal.querySelector('.photo-full').src = data; } });
}

function photoThumbs(root, photos, remove) {
  root.replaceChildren();
  photos.forEach((data, index) => {
    const label = `Bild ${index + 1} von ${photos.length}`;
    const item = document.createElement('div');
    const view = document.createElement('button');
    view.type = 'button';
    view.className = 'photo-thumb';
    const img = new Image();
    img.alt = label + ' vergrößern';
    img.src = data;
    view.append(img);
    view.onclick = () => showPhoto(data, label);
    item.append(view);
    if (remove) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'photo-remove';
      del.textContent = '×';
      del.setAttribute('aria-label', `Bild ${index + 1} entfernen`);
      del.onclick = () => remove(index);
      item.append(del);
    }
    root.append(item);
  });
}

function guidePhotosHtml(card) {
  return cardPhotosHtml('message', card, 0, card.inHandbook && !card.description.trim());
}

function cardPhotosHtml(kind, card, slot = 0, slideshow = false) {
  return card.hasPhotos ? `<card-photos data-kind="${kind}" data-id="${esc(card.id)}" data-slot="${slot}"${slideshow ? ' data-slideshow' : ''}></card-photos>` : '';
}

function showGuideSlides(root, photos) {
  root.replaceChildren();
  if (!photos.length) return;
  const image = new Image();
  image.draggable = false;
  root.append(image);
  if (photos.length === 1) {
    image.src = photos[0];
    image.alt = 'Bild zur Anleitung';
    return;
  }

  root.insertAdjacentHTML('beforeend', `<div class="guide-slide-nav">
    <button type="button" class="btn small" aria-label="Vorheriges Bild">◀</button>
    <span aria-live="polite" aria-atomic="true"></span>
    <button type="button" class="btn small" aria-label="Nächstes Bild">▶</button></div>`);
  const count = root.querySelector('[aria-live]');
  const [prev, next] = root.querySelectorAll('button');
  let index = Math.min(Number(root.dataset.slide) || 0, photos.length - 1);
  function display(step) {
    index = (index + step + photos.length) % photos.length;
    root.dataset.slide = String(index);
    image.src = photos[index];
    image.alt = `Bild ${index + 1} von ${photos.length}`;
    count.textContent = image.alt;
  }
  prev.onclick = () => display(-1);
  next.onclick = () => display(1);
  root.onkeydown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    display(event.key === 'ArrowLeft' ? -1 : 1);
  };
  let startX;
  image.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    startX = event.clientX;
    image.setPointerCapture(event.pointerId);
  };
  image.onpointercancel = () => { startX = undefined; };
  image.onpointerup = (event) => {
    if (startX === undefined || !event.isPrimary) return;
    const distance = event.clientX - startX;
    startX = undefined;
    if (Math.abs(distance) >= 40) display(distance < 0 ? 1 : -1);
  };
  display(0);
}

customElements.define('card-photos', class extends HTMLElement {
  connectedCallback() {
    this.className = this.hasAttribute('data-slideshow') ? 'guide-slides' : 'photo-thumbs';
    this.observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        this.observer.disconnect();
        this.load();
      }
    });
    this.observer.observe(this);
  }
  disconnectedCallback() { this.observer?.disconnect(); }
  async load() {
    try {
      const photos = await readCardPhotos(this.dataset.kind, this.dataset.id, Number(this.dataset.slot));
      if (!this.isConnected) return;
      if (this.hasAttribute('data-slideshow')) showGuideSlides(this, photos);
      else photoThumbs(this, photos);
    } catch {
      this.innerHTML = '<button type="button" class="btn small">Bilder erneut laden</button>';
      this.firstElementChild.onclick = () => this.load();
    }
  }
});

// Auswahl und Komprimierung abschließen, bevor das Formular gespeichert wird.
function mountPhotoPicker(root, initial = [], changed = () => {}) {
  const picker = root.querySelector('.card-photo-picker');
  const input = picker.querySelector('input');
  const status = picker.querySelector('.photo-status');
  const thumbs = picker.querySelector('.photo-thumbs');
  const skip = picker.querySelector('.photo-skip');
  let photos = [];
  let initialFailed = false;
  let generation = 0;
  let error = '';
  let busy = false;
  let pending;
  function refresh() {
    status.textContent = error || (busy ? 'Bilder werden geladen …' : `${photos.length} von ${PHOTO_LIMIT} Bildern`);
    input.disabled = busy || initialFailed || photos.length >= PHOTO_LIMIT;
    skip.hidden = !error || initialFailed;
    photoThumbs(thumbs, photos, busy ? null : (i) => {
      photos.splice(i, 1);
      error = '';
      changed([...photos]);
      refresh();
    });
  }
  skip.onclick = () => { error = ''; refresh(); };
  function reset(values) {
    const current = ++generation;
    initialFailed = false;
    busy = true;
    error = '';
    refresh();
    pending = Promise.resolve(values).then((result) => {
      if (current === generation) photos = [...result];
    }, () => {
      if (current !== generation) return;
      initialFailed = true;
      error = 'Bilder konnten nicht geladen werden. Bitte die Karte erneut öffnen.';
    }).finally(() => { if (current === generation) { busy = false; refresh(); } });
  }
  reset(initial);
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    if (!files.length) return;
    if (files.length + photos.length > PHOTO_LIMIT) {
      error = `Bitte insgesamt höchstens ${PHOTO_LIMIT} Bilder auswählen.`;
      refresh();
      return;
    }
    busy = true;
    error = '';
    refresh();
    pending = (async () => {
      const added = [];
      for (const file of files) {
        let data = await compressImage(file, 1100, 0.72);
        if (data.length > 600000) data = await compressImage(file, 840, 0.58);
        if (data.length > 600000) throw Error();
        added.push(data);
      }
      photos.push(...added);
      changed([...photos]);
    })().catch(() => {
      error = 'Bild konnte nicht gelesen werden. Bitte ein anderes Bild wählen.';
    }).finally(() => { busy = false; refresh(); });
  });
  return {
    reset,
    async read() {
      await pending;
      if (error) throw Error(error);
      return [...photos];
    },
  };
}

async function compressImage(file, max = 1100, quality = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    let data = c.toDataURL('image/jpeg', quality);
    if (data.length > 1_400_000) data = c.toDataURL('image/jpeg', 0.5);
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openPunishForm() {
  let others = state.users.filter((u) => u.id !== state.me.id);
  if (!others.length) {
    await loadUsers().catch(() => {});
    others = state.users.filter((u) => u.id !== state.me.id);
  }
  const rules = state.rules.filter((r) => r.approvedAt);
  if (!others.length) { toast('Es gibt noch niemanden, den du bestrafen könntest.'); return; }
  openModal(
    `<div class="court-hero">
       <img class="court-art" src="img/court/urteil-kopf.jpg" alt="">
       <div class="court-titles"><span class="court-kicker">Familiengericht</span><h2>Urteil<br>fällen</h2></div>
       <button type="button" class="court-x" data-close aria-label="Schließen">✕</button>
     </div>
     <div class="court-divider" aria-hidden="true"><span>✦</span></div>
     <form class="court-form" id="punish-form">
       <h3 class="court-h">Angeklagt</h3>
       <div class="court-defendants" role="radiogroup" aria-label="Angeklagt">${others.map((u, i) => `<label class="court-def" style="${colorVars(u.color)}">
         <input type="radio" name="user" value="${esc(u.id)}"${i === 0 ? ' checked' : ''}>
         <span class="cdf-photo">${avatarHtml(u)}</span>
         <b>${esc(u.firstName)}</b></label>`).join('')}</div>
       <h3 class="court-h">Vergehen</h3>
       ${rules.length ? `<div class="court-rules">${rules.map((r) => `<label class="court-rule">
          <input type="radio" name="rule" value="${esc(r.id)}">
          <span class="cr-ico">${boardIconSvg(ruleIconKey(r))}</span>
          <span class="cr-t"><b>${esc(r.title)}</b>${r.description ? `<small>${esc(r.description)}</small>` : ''}</span>
          <em>${fmtNum(r.value)}</em>
          <i class="cr-check" aria-hidden="true"></i></label>`).join('')}</div>`
         : '<p class="hint">Noch keine beglaubigten Gründe. Reiche zuerst einen im Strafkatalog ein.</p>'}
       <h3 class="court-h">Begründung</h3>
       <div class="card-photo-picker court-reason">
         <textarea name="reason" maxlength="500" required placeholder="Was ist passiert?"></textarea>
         <label class="court-cam" aria-label="Bilder hinzufügen"><svg viewBox="0 0 32 28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 9a3 3 0 0 1 3-3h4l2-3h7l2 3h2a3 3 0 0 1 3 3v6M3 9v12a3 3 0 0 0 3 3h13"/><circle cx="14.5" cy="15" r="5"/><path d="M26 19v8M22 23h8" stroke-linecap="round"/></svg><input type="file" accept="image/*" multiple></label>
         <small class="photo-status hint" role="status"></small>
         <button type="button" class="btn small photo-skip" hidden>Auswahl verwerfen</button><div class="photo-thumbs"></div>
       </div>
       <p class="error" id="punish-error"></p>
       <button type="submit" class="court-btn" ${rules.length ? '' : 'disabled'}>${SCALES_SVG}<span>Urteil fällen</span></button>
     </form>`,
    {
      full: true,
      cls: 'court',
      onMount: (modal, close) => {
        const form = $('#punish-form', modal);
        const photos = mountPhotoPicker(form);
        const err = $('#punish-error', modal);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const rule = form.elements.rule && (form.querySelector('[name=rule]:checked') || {}).value;
          const reason = form.elements.reason.value.trim();
          if (!rule) { err.textContent = 'Bitte ein Vergehen aus dem Strafkatalog wählen.'; return; }
          if (!reason) { err.textContent = 'Bitte begründen, warum du den Strich jetzt vergibst.'; return; }
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            const userId = form.elements.user.value;
            const s = mapStrike(must(await sb.rpc('give_strike_with_photos', { p_user: userId, p_rule: rule, p_reason: reason, p_photos: await photos.read() })));
            upsertBy(state.strikes, s, true);
            invokeQuiet({ action: 'strike', event: 'given', strikeId: s.id });
            close();
            render();
            toast(`⚖️ Urteil verkündet: ${strikeWord(s.value)} für ${nameOf(userId)} – wartet auf Anerkennung.`);
          } catch (ex) {
            err.textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

/* ---- Fotos ----------------------------------------------------------- */

const photoCache = new Map();
async function loadStrikePhoto(id, img) {
  try {
    if (!photoCache.has(id)) {
      const row = must(await sb.from('strike_photos').select('data').eq('strike_id', id).maybeSingle());
      photoCache.set(id, row ? row.data : null);
    }
    const data = photoCache.get(id);
    if (data) { img.src = data; img.closest('.evidence').hidden = false; }
  } catch { /* ohne Foto weiter */ }
}
function evidenceHtml(s) {
  if (s.hasPhotos) return cardPhotosHtml('strike', s);
  return s.hasPhoto ? `<figure class="evidence" hidden><img alt="Beweisfoto" data-photo="${esc(s.id)}"><figcaption>Beweisfoto</figcaption></figure>` : '';
}
function mountEvidence(root) {
  root.querySelectorAll('[data-photo]').forEach((img) => loadStrikePhoto(img.dataset.photo, img));
}

/* ---- Aufgabe für den Bestraften -------------------------------------- */

let verdictOpen = false;
const snoozedAppeals = new Set();

function checkVerdicts() {
  if (!state.me || verdictOpen || $('#modal-root').children.length) return;
  const mine = state.strikes
    .filter((s) => s.userId === state.me.id && (s.status === 'pending' || (s.status === 'active' && !s.acknowledgedAt)))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
  if (mine) { openPunishment(mine); return; }
  const appeal = state.strikes.find((s) => s.givenBy === state.me.id && s.status === 'appealed' && !snoozedAppeals.has(s.id));
  if (appeal) openJudgement(appeal);
}

function openPunishment(s) {
  verdictOpen = true;
  const judge = nameOf(s.givenBy, 'Das Board');
  const forced = s.status === 'active' && s.final;
  const canAppeal = !forced && !s.final && s.givenBy;
  const again = s.history.some((h) => h.type === 'upheld');
  openModal(
    `<div class="doom-sky"><img src="img/court/strafe-kopf.jpg" alt=""></div>
     <div class="doom-body">
       <p class="doom-kicker">${forced ? 'Das Urteil ist rechtskräftig' : again ? 'Dein Einspruch wurde abgewiesen' : `${esc(judge)} hat dich bestraft`}</p>
       <h2 class="doom-title">Verurteilt!</h2>
       <div class="doom-value"><b>+${fmtNum(s.value)}</b><span>${Number(s.value) === 1 ? 'Strich' : 'Striche'}</span></div>
       <div class="doom-divider" aria-hidden="true"><i></i></div>
       <div class="doom-card">
         <div class="doom-label">Verstoß</div>
         <div class="doom-offense">${strikeIconKey(s) ? `<span class="doom-ico">${boardIconSvg(strikeIconKey(s))}</span>` : ''}<div><h3>${esc(s.title)}</h3>${s.description ? `<p>${esc(s.description)}</p>` : ''}</div></div>
         <hr>
         <div class="doom-label">Begründung von ${esc(judge)}</div>
         <p class="doom-reason">${esc(s.reason)}</p>
         ${s.verdictText ? `<hr><div class="doom-label">${forced ? 'Urteil (ohne weiteren Einspruch)' : 'Neues Urteil'}</div><p class="doom-reason">${esc(s.verdictText)}</p>` : ''}
         ${evidenceHtml(s)}
       </div>
       ${forced ? '<p class="doom-note">🔨 Durchgeboxt – ein weiterer Einspruch ist nicht möglich.</p>' : ''}
       <form class="doom-appeal" id="appeal-form" hidden>
         <label class="field"><span>Dein Einspruch</span>
           <textarea name="text" maxlength="1000" required placeholder="Erkläre dich …"></textarea></label>
         <p class="error" id="appeal-error"></p>
         <div class="doom-actions">
           <button type="button" class="btn doom-ghost" id="appeal-cancel">Zurück</button>
           <button type="submit" class="btn doom-btn">Einspruch einreichen</button>
         </div>
       </form>
       <div class="doom-actions" id="hell-main">
         ${canAppeal ? `<button type="button" class="btn doom-ghost" id="appeal-open">${SCALES_SVG}<span>Einspruch einlegen</span></button>` : ''}
         <button type="button" class="btn doom-btn" id="ack">${forced ? 'Hinnehmen' : 'Strich anerkennen'}</button>
       </div>
     </div>
     <div class="doom-foot" aria-hidden="true"><img src="img/court/strafe-fuss.jpg" alt=""></div>`,
    {
      dismissible: false,
      full: true,
      cls: 'hell',
      onMount: (modal, close) => {
        mountEvidence(modal);
        const done = () => { verdictOpen = false; close(); render(); };
        const form = $('#appeal-form', modal);
        const main = $('#hell-main', modal);
        const openBtn = $('#appeal-open', modal);
        if (openBtn) openBtn.addEventListener('click', () => { form.hidden = false; main.hidden = true; form.elements.text.focus(); });
        $('#appeal-cancel', modal).addEventListener('click', () => { form.hidden = true; main.hidden = false; });
        $('#ack', modal).addEventListener('click', async (e) => {
          e.target.disabled = true;
          try {
            upsertBy(state.strikes, mapStrike(must(await sb.rpc('acknowledge_strike', { p_strike: s.id }))));
            invokeQuiet({ action: 'strike', event: 'acknowledged', strikeId: s.id });
            await loadUsers().catch(() => {});
            renderProfileButton();
            done();
          } catch (ex) {
            toast(ex.message);
            e.target.disabled = false;
          }
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const text = form.elements.text.value.trim();
          if (!text) { $('#appeal-error', modal).textContent = 'Bitte den Einspruch begründen.'; return; }
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            upsertBy(state.strikes, mapStrike(must(await sb.rpc('appeal_strike', { p_strike: s.id, p_text: text }))));
            invokeQuiet({ action: 'strike', event: 'appealed', strikeId: s.id });
            done();
            toast(`⚖️ Einspruch eingereicht – ${judge} muss neu entscheiden.`);
          } catch (ex) {
            $('#appeal-error', modal).textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

/* ---- Einspruch prüfen (Urheber) -------------------------------------- */

function openJudgement(s) {
  verdictOpen = true;
  const who = nameOf(s.userId);
  openModal(
    `${judgeHeadHtml('Einspruch', `${who} widerspricht deinem Urteil`, false)}
     <div class="judge-case">
       <div class="case-row"><span>Verstoß</span><b>${esc(s.title)} · ${strikeWord(s.value)}</b></div>
       <div class="case-row"><span>Deine Begründung</span><p>„${esc(s.reason)}“</p></div>
       ${s.verdictText ? `<div class="case-row"><span>Dein letztes Urteil</span><p>„${esc(s.verdictText)}“</p></div>` : ''}
       <div class="case-row appeal"><span>Einspruch von ${esc(who)}</span><p>„${esc(s.appealText)}“</p></div>
       ${evidenceHtml(s)}
     </div>
     <form class="form" id="judge-form">
       <div class="field"><span>Dein Urteil</span>
         <div class="verdicts">
           <label class="verdict"><input type="radio" name="decision" value="withdraw"><span><b>🕊️ Zurückziehen</b><small>Dem Einspruch wird stattgegeben, der Strich entfällt.</small></span></label>
           <label class="verdict"><input type="radio" name="decision" value="uphold"><span><b>⚖️ Neu bewerten</b><small>Strich bleibt (ggf. mit anderer Wertigkeit). ${esc(who)} kann erneut Einspruch einlegen.</small></span></label>
           <label class="verdict force"><input type="radio" name="decision" value="force"><span><b>🔨 Durchboxen</b><small>Der Strich ist sofort rechtskräftig – kein weiterer Einspruch.</small></span></label>
         </div>
       </div>
       <div class="field" id="new-value" hidden><span>Wertigkeit</span>${valuePickerHtml('value', s.value)}</div>
       <label class="field"><span>Urteilsbegründung</span>
         <textarea name="text" maxlength="500" placeholder="Begründe dein Urteil"></textarea></label>
       <p class="error" id="judge-error"></p>
       <div class="modal-actions">
         <button type="button" class="btn" id="judge-later">Später</button>
         <button type="submit" class="btn judge-btn">⚖️ Urteil verkünden</button>
       </div>
     </form>`,
    {
      dismissible: false,
      cls: 'judge',
      onMount: (modal, close) => {
        mountEvidence(modal);
        const form = $('#judge-form', modal);
        const err = $('#judge-error', modal);
        let later = false;
        $('#judge-later', modal).addEventListener('click', () => {
          later = true;
          // Bis zum nächsten Start der App nicht erneut zeigen
          snoozedAppeals.add(s.id);
          verdictOpen = false;
          close();
        });
        form.addEventListener('change', () => {
          $('#new-value', modal).hidden = form.elements.decision.value !== 'uphold';
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (later) return;
          const decision = form.elements.decision.value;
          const text = form.elements.text.value.trim();
          if (!decision) { err.textContent = 'Bitte ein Urteil wählen.'; return; }
          if (decision !== 'withdraw' && !text) { err.textContent = 'Bitte das Urteil begründen.'; return; }
          const btn = form.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            const r = mapStrike(must(await sb.rpc('decide_strike', {
              p_strike: s.id, p_decision: decision, p_text: text || null,
              p_value: decision === 'uphold' ? Number(form.elements.value.value) : null,
            })));
            upsertBy(state.strikes, r);
            invokeQuiet({ action: 'strike', event: 'decided', strikeId: s.id });
            verdictOpen = false;
            close();
            render();
            toast(decision === 'withdraw' ? '🕊️ Strich zurückgezogen.' : decision === 'force' ? '🔨 Durchgeboxt – der Strich ist rechtskräftig.' : '⚖️ Neues Urteil verkündet.');
          } catch (ex) {
            err.textContent = ex.message;
            btn.disabled = false;
          }
        });
      },
    }
  );
}

/* ---- Akte eines Strichs (lückenlos mit Zeitstempeln) ------------------ */

const HISTORY_ICONS = { given: '⚖️', acknowledged: '✓', appealed: '📣', upheld: '⚖️', forced: '🔨', withdrawn: '🕊️' };

function timelineHtml(s) {
  const entries = [...s.history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!entries.length) entries.push({ type: 'given', by: s.givenBy, at: s.createdAt, text: s.reason });
  return `<ol class="timeline">${entries.map((h, i) => `<li class="tl-${esc(h.type)}">
    <span class="tl-dot" aria-hidden="true">${HISTORY_ICONS[h.type] || '•'}</span>
    <div class="tl-body">
      <div class="tl-head"><b>${esc(HISTORY_LABELS[h.type] || h.type)}</b> · ${esc(nameOf(h.by, 'System'))}</div>
      <time datetime="${esc(h.at)}">${esc(formatDateTime(h.at))} Uhr</time>
      ${h.type === 'given' && i === 0 ? `<div class="tl-extra">Vergehen: ${esc(s.title)}${s.description ? ` – ${esc(s.description)}` : ''}</div>` : ''}
      ${h.value != null ? `<div class="tl-extra">Wertigkeit: ${strikeWord(h.value)}</div>` : ''}
      ${h.text ? `<p>„${esc(h.text)}“</p>` : ''}
      ${h.type === 'given' && i === 0 && s.hasPhoto ? '<div class="tl-extra">📷 Beweisfoto angehängt (unten)</div>' : ''}
    </div>
  </li>`).join('')}</ol>`;
}

function openStrikeDetail(id) {
  const s = state.strikes.find((x) => x.id === id);
  if (!s) return;
  const msg = s.messageId && state.messages.find((m) => m.id === s.messageId);
  openModal(
    `${judgeHeadHtml(s.title, `Akte · ${nameOf(s.userId)}`)}
     <div class="judge-case">
       <div class="case-grid">
         <div><span>Bestraft</span><b>${esc(nameOf(s.userId))}</b></div>
         <div><span>Vergeben von</span><b>${esc(nameOf(s.givenBy, 'automatisch'))}</b></div>
         <div><span>Wertigkeit</span><b>${strikeWord(s.value)}</b></div>
         <div><span>Status</span><b>${esc(strikeStatusLabel(s))}</b></div>
       </div>
       ${s.description ? `<div class="case-row"><span>Verstoß</span><p>${esc(s.description)}</p></div>` : ''}
       ${msg ? `<div class="case-row"><span>Zur Aufgabe</span><p>${esc(msg.title)}</p></div>` : ''}
       <div class="case-row"><span>Verlauf</span>${timelineHtml(s)}</div>
       ${evidenceHtml(s)}
     </div>`,
    { cls: 'judge', onMount: (modal) => mountEvidence(modal) }
  );
}

/** Alle Striche und Bezahlungen einer Person */
function openDossier(userId) {
  const u = userById(userId);
  if (!u) return;
  const list = state.strikes.filter((s) => s.userId === userId);
  const fines = state.fines.filter((f) => f.userId === userId);
  const total = strikeSum(userId);
  openModal(
    `${judgeHeadHtml(u.firstName, 'Strafregister')}
     <div class="judge-case">
       <div class="case-grid">
         <div><span>Trainerpass</span><b>${strikeWord(total)}</b></div>
         <div><span>Auf der Tafel</span><b>${fmtNum(Math.min(boardOpen(userId), FINE_STRIKES))} / ${FINE_STRIKES}</b></div>
         <div><span>Bezahlt</span><b>${settledFines(userId)} × 10 €</b></div>
         <div><span>Zurückgezogen</span><b>${list.filter((s) => s.status === 'withdrawn').length}</b></div>
       </div>
       ${list.length ? `<ul class="dossier">${list.map((s) => `<li><button type="button" class="dossier-row status-${esc(s.status)}" data-strike="${esc(s.id)}">
           <span class="d-title">${esc(s.title)}${s.hasPhoto ? ' 📷' : ''}</span>
           <span class="d-val">${s.status === 'withdrawn' ? `<s>${strikeWord(s.value)}</s>` : strikeWord(s.value)}</span>
           <span class="d-meta">${esc(formatDateTime(s.createdAt))} · von ${esc(nameOf(s.givenBy, 'automatisch'))} · ${esc(strikeStatusLabel(s))}</span>
         </button></li>`).join('')}</ul>` : '<p class="hint">Eine weiße Weste – noch keine Striche.</p>'}
       ${fines.length ? `<div class="case-row"><span>Strafen</span><ol class="timeline">${fines.map((f) => `<li class="tl-${f.settledAt ? 'acknowledged' : 'appealed'}">
           <span class="tl-dot" aria-hidden="true">💶</span>
           <div class="tl-body"><div class="tl-head"><b>10 € ${f.settledAt ? 'bezahlt' : 'fällig'}</b></div>
             ${f.confirmations.map((c) => `<div class="tl-extra">✓ bestätigt von ${esc(nameOf(c.by))} · <time>${esc(formatDateTime(c.at))} Uhr</time></div>`).join('')}
             ${f.settledAt ? `<div class="tl-extra">🧽 Von der Tafel gewischt · <time>${esc(formatDateTime(f.settledAt))} Uhr</time></div>` : ''}
           </div></li>`).join('')}</ol></div>` : ''}
     </div>`,
    {
      cls: 'judge',
      onMount: (modal, close) => {
        modal.querySelectorAll('[data-strike]').forEach((b) => b.addEventListener('click', () => {
          close();
          openStrikeDetail(b.dataset.strike);
        }));
      },
    }
  );
}

/* -------------------------------------------------------------------------
 * Tagebuch (wie das Reisetagebuch aus Platin): Willkommen & Update-Log
 *  blau für Trainer, rosa für Trainerinnen
 * ---------------------------------------------------------------------- */

const APP_VERSION = '2.0.14';
const CHANGELOG = [
  {
    version: '2.0.14', date: '2026-12-22', title: 'Erinnerungen, die ankommen',
    intro: 'Benachrichtigungen kommen jetzt zuverlässiger an.',
    items: [
      { only: 'sih', text: '🔔 Jede Person bekommt ihre Blutdruck-Erinnerung einzeln – klappt die Zustellung nicht, versucht es die App in der nächsten Minute erneut' },
      '📲 Ist die Anmeldung für Benachrichtigungen am Handy abgelaufen, erneuert die App sie beim Öffnen automatisch',
      { only: 'sih', text: '🧪 In den Blutdruck-Einstellungen siehst du, wer wie viele Geräte angemeldet hat – mit „Test-Benachrichtigung senden“ prüfst du, ob sie wirklich ankommen' },
      { only: 'sih', text: '🔕 Bekommt dein Handy keine Erinnerungen, zeigt die Blutdruck-Karte einen Hinweis zum Einschalten' },
    ],
  },
  {
    version: '2.0.13', date: '2026-12-22', title: 'Deponitox & leere Tränke',
    intro: 'Feinschliff am Familiengericht – mit eigenem Bilderset.',
    items: [
      '🧢 Beim Urteil fällen siehst du wieder die Trainer der Angeklagten – einfach antippen',
      '🧪 Neues Bilderset für den Strafkatalog: leere Tränke, Deponitox, Karpador im Klo, Relaxo, Sleimok und mehr',
      '🖼️ Tippe im Strafkatalog auf das Bild eines Grundes, um ein anderes auszuwählen – oder gar keins',
    ],
  },
  {
    version: '2.0.12', date: '2026-12-22', title: 'Das Familiengericht in neuem Gewand',
    intro: 'Board der Schande, Urteil und Strafe sehen jetzt aus wie gemalt.',
    items: [
      '⚖️ Board der Schande: dunkle Tafel mit Polaroids, Kreidestrichen und Bergen – darunter der Strafkatalog mit Bildchen',
      '🌿 „Urteil fällen“ im hellen Familiengericht: Angeklagte wählen, Vergehen antippen, kurz begründen – fertig',
      '🌘 „Verurteilt!“ – der Strafbildschirm in Schwarz, Blutrot und Gold, mit Einspruch oder Anerkennen',
    ],
  },
  {
    version: '2.0.11', date: '2026-12-14', title: 'Protokoll als PDF',
    intro: 'Für den nächsten Arzttermin.',
    items: [
      { only: 'sih', text: '📄 Das Blutdruck-Tagebuch lässt sich als PDF teilen oder speichern – kurz und übersichtlich: Datum, Uhrzeit, Blutdruck (farbig) und Tätigkeit' },
    ],
  },
  {
    version: '2.0.10', date: '2026-12-12', title: 'Situation bei jeder Messung',
    intro: 'Damit sich nachvollziehen lässt, wann der Blutdruck steigt.',
    items: [
      { only: 'sih', text: '📝 Bei jeder Messung kurz festhalten, was gerade los ist – antippen (z. B. „Nach dem Essen“, „Stress“) und in eigenen Worten' },
      { only: 'sih', text: '🔍 Neuer Vergleich nach Situation im Verlauf: Höchstwert, Durchschnitt und Farben je Situation' },
      { only: 'sih', text: '✏️ Die Situation lässt sich bei älteren Messungen nachträglich ergänzen und steht auch im Bericht für die Ärztin' },
    ],
  },
  {
    version: '2.0.9', date: '2026-12-12', title: 'Blutdruck-Protokoll',
    intro: 'Eine vorübergehende Hilfe für die Zeit mit Schwangerschaftshochdruck.',
    items: [
      { only: 'sih', text: '🩺 Blutdruck-Protokoll auf dem Dashboard: Messungen um 9, 13, 17 und 21 Uhr – mit Erinnerung 10 Minuten vorher' },
      { only: 'sih', text: '📋 Vor jeder Messung: So misst du richtig – mit 5-Minuten-Ruhe und 1-Minute-Pause zwischen den zwei Messungen' },
      { only: 'sih', text: '➕ Außerplanmäßig messen, wenn sich etwas komisch anfühlt' },
      { only: 'sih', text: '🚦 Einordnung nach Grenzwerten (135/85 · 140/90 · 160/110), Warnzeichen-Abfrage und sofortige Benachrichtigung der Familie bei roten Werten' },
      { only: 'sih', text: '📈 Verlauf mit Kurve, Höchstwerten und farbigem Tagebuch – alles bleibt gespeichert und lässt sich für Arzttermine teilen' },
    ],
  },
  {
    version: '2.0.8', date: '2026-12-11', title: 'Alles schön mittig',
    intro: 'Feinschliff an der Karte.',
    items: [
      '🎯 Alle Symbole auf der Karte sitzen jetzt genau mittig in ihren Knöpfen (Zahnrad, Zoom, Deutschland-Karte, Fußball)',
      '🧮 Der Galileo-Rechner hat eine neue Überschrift – mit der Entfernung groß und gut lesbar ganz oben',
    ],
  },
  {
    version: '2.0.7', date: '2026-12-11', title: 'Aussetzer zählen immer',
    intro: 'Kleine Korrektur am Durchhalte-Zähler.',
    items: [
      { only: 'karte', text: '⏸️ Eingetragene Aussetzer werden jetzt auch für die Zeit vor Dezember abgezogen – zusätzlich zur Pauschale' },
      { only: 'karte', text: '🤒 Die Krankschreibung vom 14.08. bis 30.10.2026 (Meniskusriss) ist eingetragen' },
    ],
  },
  {
    version: '2.0.6', date: '2026-12-11', title: 'Flüssige Karte',
    intro: 'Die Karte lässt sich jetzt viel geschmeidiger bedienen.',
    items: [
      '✋ Ziehen ist flüssig: Die Karte wird größer vorgemalt und beim Verschieben nicht mehr ständig neu gezeichnet – mit Schwung beim Loslassen',
      '🤏 Mit zwei Fingern rein- und rauszoomen – genau an der Stelle, wo deine Finger sind',
      '➕ ＋/− zoomen sanft, am Computer geht auch das Mausrad',
      '🗺️ Neuer Knopf: ganz Deutschland auf einen Blick',
      '🌲 Bäume und Wellen bleiben beim Verschieben an ihrem Platz',
    ],
  },
  {
    version: '2.0.5', date: '2026-12-11', title: 'Seit Juni 2024',
    intro: 'Der Durchhalte-Zähler zählt jetzt die ganze Zeit.',
    items: [
      { only: 'karte', text: '💪 Durchgehalten zählt jetzt ab Mitte Juni 2024' },
    ],
  },
  {
    version: '2.0.4', date: '2026-12-11', title: 'Bessere Stadtkarten',
    intro: 'Die Stadtansicht ist genauer und zuverlässiger geworden.',
    items: [
      '🌊 Meer und Küste in der Stadtansicht kommen jetzt direkt aus OpenStreetMap – keine Häuser mehr im Wasser',
      '🏞️ Große Seen und Wälder werden richtig gefüllt',
      '⚡ Weniger Daten: ohne Fuß- und Radwege lädt die Stadt schneller und sieht aufgeräumter aus',
      '🔁 Ist der Kartenserver gerade überlastet, versucht es die App automatisch noch einmal',
      { only: 'karte', text: '📟 Der Wiedersehens-Countdown ist kompakter – „Schon … Tage durchgehalten“ steht jetzt direkt unter dem Spruch' },
    ],
  },
  {
    version: '2.0.3', date: '2026-12-11', title: 'Über Land',
    intro: 'Kleine Korrektur an der Karte.',
    items: [
      '🛣️ Die Autobahnen führen jetzt über Land und nicht mehr quer übers Wasser – z. B. Kiel–Flensburg über Neumünster und Schleswig',
    ],
  },
  {
    version: '2.0.2', date: '2026-12-11', title: 'Aufgeräumt',
    intro: 'Die Einstellungen sind jetzt sortiert – und die Karte ist übersichtlicher.',
    items: [
      '⚙️ Einstellungen in Kategorien: Darstellung, Benachrichtigungen, Konto, Kalender, Karte sowie App & Datenschutz',
      '🗺️ Alles rund um die Karte (Standort teilen, Wo bin ich?, Zuhause) steckt jetzt im ⚙️ auf der Karte und unter Einstellungen → Karte – die Knöpfe unter der Karte sind weg',
      '⌖ auf der Karte sucht dich, wenn du noch nicht geortet bist',
      { only: 'karte', text: '📟 Kleines Wiedersehens-Gadget auf dem Dashboard – antippen öffnet die Karte' },
      { only: 'karte', text: '⏸️ Aussetzer statt nur Urlaub: Urlaub, krank oder Pause eintragen – auch nachträglich' },
    ],
  },
  {
    version: '2.0.1', date: '2026-12-11', title: 'Mehr Karte',
    intro: 'Die Karte ist größer geworden – und lässt sich jetzt frei erkunden.',
    items: [
      '🏘️ Viel mehr Orte: Neben den Städten sind jetzt auch kleine Ortschaften als Punkte eingezeichnet – beim Reinzoomen tauchen immer mehr auf',
      '🛣️ Die großen Autobahnen sind als Routen im Spiel-Stil eingezeichnet',
      '✋ Die Karte lässt sich mit dem Finger verschieben und mit ＋/− zoomen – ⌖ bringt dich zurück zu dir',
      '🗺️ Die Karte hat im Menü jetzt eine Kachel im grünen Stil',
      '📡 Standort teilen bleibt dauerhaft an: Der Standort wird gesendet, solange die App offen ist – auch wenn die Karte gerade nicht offen ist',
      { only: 'karte', text: '💬 Neue Wiedersehens-Sprüche – passend dazu, wie lange es noch dauert („Morgen ist es wieder soweit!“)' },
      { only: 'karte', text: '🏖️ Urlaub eintragen: Im Urlaub pausiert der Durchhalte-Zähler und der Pokégear zeigt „Urlaub“' },
    ],
  },
  {
    version: '2.0.0', date: '2026-12-10', title: 'Die Karte',
    intro: 'Großes Update! Im Menü gibt es jetzt die Karte – eine kleine Regionskarte wie im Spiel, auf der ihr seht, in welchem Ort eure Trainer gerade unterwegs sind.',
    items: [
      'Neu: 🗺️ Karte – selbst gemalt im Spiel-Stil mit Meer, Wäldern, Gebirgen, Städten als roten Kästen und Routen',
      'Die Trainer stehen an ihrem Ort, z. B. „Jan · in Kiel“ – kein Stadtplan, nur wo ungefähr jemand ist',
      '📍 Wo bin ich? zeigt dich selbst, 🔍 Näher ran zoomt auf eure Gegend, 🏠 legt das Zuhause der Familie fest',
      '🏙️ In die Stadt gehen: Tippe auf eine Stadt oder einen Trainer – dann siehst du Straßen, Parks, Wasser und Häuschen im Pokémon-Stil',
      '📏 Die Entfernung zwischen euch steht direkt unter der Karte – und ⚽ rechnet sie in Fußballfelder, Pikachus und Wailords um',
      '📡 Standort teilen ist freiwillig und auf ca. 100 m gerundet – ausschalten löscht ihn sofort',
      'Die Karte schaltest du unter Einstellungen → Karte ein oder aus',
      { only: 'karte', text: '📟 Pokégear-Wiedersehen: Countdown bis Freitag mit Spruch des Tages – Abfahrt und Ankunft unter ⚙️ einstellbar' },
      { only: 'karte', text: '🏅 Durchgehalten: Wie viele Tage Trennung schon tapfer überstanden sind – mit Orden alle paar Wochen' },
      '🎵 Benachrichtigungston: 15 Pokémon-Töne zur Auswahl, von „Pika!“ bis Pokémon-Center (Einstellungen → Benachrichtigungston)',
      'Eingebettete Notizen: freigegebene kann man direkt in der Aufgabe oder im Termin beschreiben, feste werden automatisch nachgezogen',
    ],
  },
  {
    version: '1.3.5', date: '2026-12-01', title: 'Wiederholen ohne Ende',
    items: [
      'Wiederholungen laufen standardmäßig „♾️ ohne Ende“ – bis du sie löschst oder später ein Ende setzt',
      'Wiederkehrende Erinnerungen: nur noch „Ab“ – kein verwirrendes „Bis“-Feld mehr',
      'Wiederkehrende Termine: „Erstes Mal“ und „Ende (jeweils)“ – das Ende der Serie stellst du darunter ein',
    ],
  },
  {
    version: '1.3.4', date: '2026-12-01', title: 'Hinweise nach Wochentag',
    items: [
      'Wiederholung an ausgewählten Wochentagen: Jeder Hinweis kann für bestimmte dieser Tage gelten',
      'Zum Beispiel Montag um 7:00 und Mittwoch & Freitag um 9:00 – einfach mehrere Hinweise anlegen',
    ],
  },
  {
    version: '1.3.3', date: '2026-12-01', title: 'Aufgeräumter Notiz-Editor',
    items: [
      '⋯ oben rechts: Verlauf ansehen und daraus eine Info, Aufgabe, einen Termin oder eine Erinnerung machen',
      'Titel und Text werden übernommen – bei Aufgabe und Erinnerung wird die Notiz direkt eingebettet',
      '📷 in der Werkzeugleiste: Bild auswählen oder Foto aufnehmen',
      '↺ und 🧹 in der Werkzeugleiste: alle Haken entfernen oder Abgehaktes löschen',
      'Benachrichtigen ist jetzt ein 🔔 – oben ist mehr Platz',
    ],
  },
  {
    version: '1.3.2', date: '2026-12-01', title: 'Briefe in allen Farben',
    intro: 'Deine Notizen bekommen mehr Ansichten, ganze Briefpapier-Hintergründe – und fest eingebettete Listen lassen sich auf den neuesten Stand bringen.',
    items: [
      'Notizen: Ansichten ▦ Kacheln, ☰ Liste und ✉️ Briefe – dazu Sortierung und Suche',
      'Im Editor ist jetzt der ganze Hintergrund im gewählten Briefpapier',
      'Beim Schreiben rutscht die aktuelle Zeile automatisch über die Tastatur',
      'Fest eingebettete Notiz geändert? Wer die Aufgabe erstellt hat, bringt sie mit „🔄 Auf neuesten Stand bringen“ in die Aufgabe – Häkchen bleiben erhalten, die anderen können weiterhin nur abhaken',
    ],
  },
  {
    version: '1.3.1', date: '2026-12-01', title: 'Notizen mit Gedächtnis',
    intro: 'Eingebettete Notizen kannst du jetzt freigeben – und jede Notiz merkt sich ihre letzten Fassungen.',
    items: [
      'Beim Einbetten in Aufgaben und Erinnerungen: Regler „✏️ Zur Bearbeitung freigeben“',
      'Freigegeben: alle sehen immer den aktuellen Stand, können abhaken und über „Zur Notiz“ bearbeiten',
      'Fest (🔒): die Notiz bleibt, wie sie beim Einbetten war – nur abhaken',
      'Notizen zeigen, wann und von wem sie zuletzt bearbeitet wurden',
      'Neu: 🕘 Verlauf – die letzten zwei Fassungen ansehen und bei Bedarf wiederherstellen',
      'Abhak-Listen: „Alle Haken entfernen“ und „Abgehakte löschen“ mit einem Tipp',
      'Aufgaben: „Automatisch löschen“ steht von selbst auf der Deadline',
    ],
  },
  {
    version: '1.3.0', date: '2026-12-01', title: 'Willkommen im Dashboard!',
    intro: 'Aus START wird dein DASHBOARD – aufgeräumt wie nie: Vergangenes wandert in Bills PC, und die Pokémon-Überschriften strahlen wieder in voller Pracht.',
    items: [
      '„Start“ heißt jetzt „Dashboard“ – oben, im Menü und in der Reiterleiste',
      'Neu: das Archiv im Stil der PC-Boxen – eine Box pro Monat, mit ◀ ▶ oder Wischen blättern',
      'Im Archiv: erledigte und vergangene Aufgaben, Infos, Termine und Erinnerungen – mit Suche über alle Boxen',
      '„Vergangen“ verschwindet vom Dashboard – dort steht nur noch, was ansteht',
      'Handbuch, Archiv und Filter als drei Knöpfe in einer Reihe',
      'Gelb-blaue Überschriften mit kräftiger Kontur und Logo-Schatten – nichts wird mehr abgeschnitten',
      'Fehler behoben: Kalender und Hinweise funktionieren wieder (die Datenbank war nach einem Update nicht auf dem neuen Stand)',
    ],
  },
  { version: '1.2.9', date: '2026-11-27', title: 'Deine Checkliste geht wieder auf Tour!',
    intro: 'Pack deine Notizen direkt in eine Erinnerung und schicke dein Team an den passenden Wochentagen los.',
    items: ['Mehrere Notizen mit Checklisten, Zeichnungen und Bildern lassen sich in Erinnerungen einbetten. Deine eigene Beschreibung hat weiterhin Platz.',
      'Hake die Listenpunkte gemeinsam ab. Jede Wiederholung erhält ihre eigene offene Liste, während die vorherigen Häkchen gespeichert bleiben.',
      'Hinweise beziehen sich auf jedes Vorkommen der Serie. Auch bisher fest eingestellte Datums-Hinweise wiederholen sich zur passenden Uhrzeit.',
      'Über die Handy-Benachrichtigung öffnest du die zugehörige Erinnerung mit der Checkliste dieses Tages.'],
  },
  { version: '1.2.8', date: '2026-11-24', title: 'Dein Pokégear gibt den Weckruf!',
    intro: 'Montags früh auf die Route, samstags ausschlafen? Dein Pokégear kennt jetzt deine Trainingstage.',
    items: ['Wähle aus sechs Weckmelodien, vom Klang des Pokémon-Centers bis zum Viso-Caster aus Schwarz und Weiß. Im Kalender kannst du jeden Ton vorhören.',
      'Termine, Erinnerungen und Wecker lassen sich an mehreren frei gewählten Wochentagen wiederholen.',
      'Der ursprüngliche Ei-Pass ist im zugehörigen Familien-Team und in der Party wieder da.'],
  },
  { version: '1.2.7', date: '2026-11-22', title: 'Tierpässe wachsen mit!',
    intro: 'Ein neues Foto vom Familienliebling? Öffne seinen Pass in der Teamübersicht oder in der Party und tippe auf „Haustier bearbeiten“.',
    items: ['Familienmitglieder können Name, Geburtstag und Foto ihrer Tiere ändern. Beim Speichern ohne neues Foto bleibt das bisherige Bild erhalten.',
      'Die bestehenden Kaninchenpässe werden bei hinterlegter Familienzuordnung mit ihren ursprünglichen Passnummern und Memos übernommen.'],
  },
  { version: '1.2.6', date: '2026-11-22', title: 'Dein Haustier bekommt einen Pokémon-Pass!',
    intro: 'Jetzt ziehen deine eigenen Tiere ins Team ein. Ihr findet ihre Pässe in der Übersicht und in der Party.',
    items: ['Unter Team → Haustier hinzufügen genügen ein Name und auf Wunsch Geburtstag und Foto.',
      'Entferne gleichfarbige Hintergründe direkt auf deinem Gerät. In der Vorschau kannst du weitere Flächen antippen oder das Original wiederherstellen.',
      'Beim Einstieg siehst du den Datenschutzhinweis mit Kontakt zum Betreiber. Unter Einstellungen → Datenschutz kannst du ihn erneut lesen und deine Einwilligung widerrufen.'],
  },
  {
    version: '1.2.5', date: '2026-11-22', title: 'Datenschutz für dein Trainer-Team',
    intro: 'Beim Öffnen erfährst du, wer deinen Trainerpass, eure Karten und geteilte Bilder sehen kann. Du entscheidest, ob du den Familienbereich nutzen möchtest.',
    items: [
      'Lies den Datenschutzhinweis vor dem Einstieg. Deine Einwilligung gehört zu deinem Konto. Unter Menü → Einstellungen → Datenschutz kannst du den Hinweis erneut lesen und die Einwilligung widerrufen.',
      'Die beiden Kaninchen und das Ei erscheinen in der Übersicht und in der Party ihrer eigenen Familie.',
    ],
  },
  {
    version: '1.2.4', date: '2026-11-21', title: 'Ein eigenes Team für jede Familie!',
    intro: 'Pikachu ist dabei! Ob du das überraschte Gesicht aus dem Anime liebst oder mit den Pixeln vom Nintendo DS aufgewachsen bist – jetzt kannst du mit deinem Lieblings-Pikachu im Trainerpass ins Familienabenteuer starten.',
    items: [
      'Gib beim Erstellen deines Trainerpasses einen neuen Familien-Code ein, um dein eigenes Team zu gründen. Teile den Code oder den Einladungslink unter Team → Einladen. Wer denselben Code verwendet, kommt zu euch.',
      'Jede Familie hat ihren eigenen Kalender, ihre Aufgaben und ihr Trainer-Handbuch. Einladungen und Erinnerungen gehen an das jeweilige Team. Eure bisherigen Trainerpässe und Karten gehören weiterhin zu eurer Familie.',
      'Beim ersten Einrichten und unter Profil bearbeiten können Trainer und Trainerinnen zwischen ihrer Trainerfigur, Anime-Pikachu und DS-Pikachu wählen. Auf Aufgaben und Terminen begleitet euch Pikachu mit passenden Spielsprites.',
      'Im Trainer-Handbuch reicht für eine Bildanleitung ein Titel mit Foto. Ein einzelnes Bild erscheint groß, durch mehrere Bilder kannst du wischen. Ergänzt du eine Beschreibung, erscheinen die Bilder als antippbare Vorschau.',
    ],
  },
  {
    version: '1.2.3', date: '2026-11-21', title: 'Das Trainer-Handbuch ist da!',
    intro: 'Eine Einkaufsliste, ein Foto vom richtigen Beutel Pokémon-Futter und die Anleitung fürs Füttern – das passt jetzt alles in eine Aufgabe! So hat der nächste Trainer gleich zur Hand, was er braucht.',
    items: [
      'Euer Familienwissen bekommt einen festen Platz. Wähle auf Start unter ＋ eine Info, gib ihr einen Titel und speichere sie im Trainer-Handbuch. Über die Lupe findest du sie anhand von Titel oder Text wieder.',
      'Im Handbuch hat jede Anleitung eine schmale Titelzeile. Tippe auf ein Vorschaubild, um es zu vergrößern, oder auf den Titel für die ganze Karte. Beim Schließen bleibt deine Suche erhalten.',
      'Alle Familienmitglieder können Anleitungen bearbeiten, auch direkt aus einer verlinkten Aufgabe. Wer eine Anleitung überarbeitet, aktualisiert sie damit für alle Aufgaben, die darauf verweisen.',
      'In Notizen kannst du neben Aufzählungen auch Checklisten schreiben. Tippe auf den Kreis vor einem Eintrag, um ihn abzuhaken.',
      'Eine Aufgabe kann mehrere Notizen, Info-Karten und Anleitungen enthalten. Deine eigene Beschreibung bleibt sichtbar. Die Anhänge öffnest du einzeln über ihre Titelzeilen.',
      'Eingebettete Notizen sind Kopien mit Formatierung, Zeichnungen und Bildern. Zuständige haken Listenpunkte direkt in der Aufgabe gemeinsam ab. Sind alle Punkte erledigt, können sie die Aufgabe abschließen.',
      'Bis zu vier Bilder passen auf Aufgaben, Infos, Anleitungen, Notizen, Termine und Erinnerungen sowie auf Regeln und Urteile im Board der Schande. Ein Tipp aufs Bild zeigt es in Großansicht.',
      'Eigene Aufgaben kannst du nachträglich bearbeiten, auch die Zuständigen und Anhänge. Setzt oder verschiebst du dabei eine Deadline, bleiben mindestens zwei Stunden Zeit. Änderst du nur den Text, bleibt die bestehende Frist gültig.',
      'Im Tages- und Wochenkalender sind freie Stunden vor dem ersten und nach dem letzten Eintrag eingeklappt. Ein Tipp zeigt den ganzen Tag. Ganztägige Aufgaben haben ihren Platz in der Ganztagszeile.',
      'Auf der Startseite erkennst du ausstehende Rückmeldungen am Schild „Rückmeldung“. Bei einem angedrohten Strich steht ein 😈 dabei. Zeiten für den nächsten Tag sind mit „morgen“ beschriftet, ganztägige Zeiträume mit „ganztags“.',
      'Nimm deinen Trainerpass mit an den PC! Unter Menü → Einstellungen → Am PC anmelden bekommst du am Handy einen Einmal-Code. Wähle am zweiten Gerät „Ich habe schon ein Konto“ und gib den Code innerhalb von zehn Minuten ein.',
    ],
  },
  {
    version: '1.2.2', date: '2026-11-19', title: 'Fünf Schriftstile für dein Abenteuer!',
    intro: 'Was für ein Sprung durch die Generationen! Heute knackige Game-Boy-Pixel, morgen der moderne Switch-Look? Dazu kommen die schlanke 3DS-Schrift und der vertraute Nintendo-DS-Stil. Und jetzt wird’s geheimnisvoll: Mit Icognito verwandeln sich deine Buchstaben in Augensymbole!',
    items: [
      'Öffne Menü → Einstellungen → Schriftart und wechsle zwischen Game Boy, Nintendo DS, 3DS, Switch und Icognito – jede mit Vorschau.',
      'Game Boy: die echte Pixelschrift aus Rot/Blau und Gold/Silber – inklusive Umlaute',
      'Icognito: alle Buchstaben aus der Icognito-Tabelle nachgezeichnet',
      'Die gelb-blauen Pokémon-Überschriften bleiben in jeder Schrift gleich',
      'Dein Gerät merkt sich deinen Favoriten.',
    ],
  },
  {
    version: '1.2.1', date: '2026-11-19', title: 'Einheitliche Popups',
    items: [
      'Das Popup einer Aufgabe sieht jetzt aus wie das eines Termins – mit Trainer-Sprite und Farbe nach Dringlichkeit',
      'Neue Kommentare werden nur noch den anderen angezeigt – und verschwinden, sobald du sie geöffnet hast',
      'Auch Termine zeigen jetzt ungelesene Kommentare an',
      'Der Knopf „In Kalender“ bei Aufgaben ist weg – Aufgaben stehen ja schon im Kalender',
      'Beschreibungen stehen nur noch im Popup – die Karten auf START bleiben schlank',
    ],
  },
  {
    version: '1.2.0', date: '2026-11-19', title: 'Pokédex-Liste & Sammelkarten',
    intro: 'START hat zwei Ansichten bekommen – wähle oben unter „Ansicht & Filter“, wie du deine Einträge sehen willst. Dazu: Aufgaben statt Meldungen, Aufgaben im Kalender und ganztägige Erinnerungen.',
    items: [
      'Zwei Ansichten für START: 📋 Pokédex-Liste (schmal) und 🃏 Sammelkarten (groß)',
      'Antippen öffnet immer das Detail-Popup – kein Ausklappen mehr',
      '„Meldung“ heißt jetzt „Aufgabe“',
      'Kalender und Aufgaben stehen auf START getrennt – Aufgaben nach Dringlichkeit',
      'Alles auf- und zuklappbar: Bereiche, Gruppen und das Filter-Menü',
      'Filter nach Art: Aufgaben, Infos, Termine, Erinnerungen, HSV, Feiertage',
      'Heute steht die Uhrzeit im Vordergrund',
      'Aufgaben erscheinen im Kalender – als kleine Markierung, die Termine nicht verdeckt',
      'Erinnerungen sind ganztägig – die Uhrzeit wählst du beim Hinweis',
      'Infos gelten sofort – ohne Zeitpunkt und Deadline',
      'Update über den Pokéball: Nachricht vollständig und Bestätigung nach dem Neuladen',
    ],
  },
  {
    version: '1.1.2', date: '2026-11-19', title: 'Läuft aus!',
    intro: 'Nichts verpasst mehr seine Frist: Was in den nächsten 12 Stunden ausläuft, steht ganz oben auf START – und du bekommst Bescheid.',
    items: [
      'Neuer Bereich „Läuft aus“ ganz oben – Deadlines, Rückmelde-Fristen und fällige Erinnerungen der letzten 12 Stunden',
      'Mit Countdown und Benachrichtigung, sobald Handlungsbedarf besteht',
      'Neu bei Meldungen: „⚡ Sofort & offen“ – ohne Termin, bleibt unter „Fortlaufend“, bis sie erledigt ist',
      'Offene Meldungen gehen mit oder ohne Rückmeldung',
      'Der Filter auf Start ist jetzt nur noch ein schlichter Knopf',
    ],
  },
  {
    version: '1.1.1', date: '2026-11-19', title: 'Aufgeräumter Start',
    intro: 'START ist jetzt viel übersichtlicher: Kleinkram steht als schmaler Balken, Meldungen sind kompakt – und mit dem Filter bestimmst du selbst, was du siehst.',
    items: [
      'Filter oben auf Start: Personen, HSV und Feiertage an- und abhaken',
      'Sortierung nach Uhrzeit oder nach Person, dann Uhrzeit',
      'Infos erscheinen beim Öffnen der App als Popup – gelesen, ausblenden oder löschen',
      'Aus einer Info direkt einen Termin oder eine Erinnerung machen – alles wird übernommen',
      'Infos, ganztägige Termine und Erinnerungen ohne Erledigt-Knopf als kleiner Balken',
      'Erinnerungen mit Erledigt-Knopf bleiben als Karte, bis sie abgehakt sind',
      'Meldungen kompakt: aufklappen zum Antworten & Kommentieren, „Details“ zeigt alles',
      'Termin-Formular: Datumsfelder bleiben im Rahmen und werden nicht mehr leer',
    ],
  },
  {
    version: '1.1.0', date: '2026-11-19', title: 'Großes Kalender-Update',
    intro: 'Der Kalender kann jetzt Tag, Woche und Monat – und Termine wiederholen sich auf Wunsch von selbst. Neu auf Start: Erinnerungen zum Abhaken.',
    items: [
      'Kalender-Ansichten Tag / Woche / Monat',
      'Tag & Woche zeigen Termine als Zeitblöcke – Überschneidungen nebeneinander',
      'Termine wiederholen: täglich, wöchentlich, 14-tägig, monatlich oder eigener Rhythmus',
      'Bei Serien: nur diesen oder alle folgenden bearbeiten/löschen',
      'Neu: Erinnerungen – für dich oder andere, mit Hinweis, auch wiederkehrend',
      'Erinnerungen bleiben auf Start, bis sie abgehakt sind',
      'Meldungen: oben auswählen, für wen sie sind',
      'Jede Rückmeldung auf Start wird noch einmal bestätigt – keine Fehlklicks mehr',
    ],
  },
  {
    version: '1.0.0.5', date: '2026-11-19', title: 'Nächste 7 Tage',
    items: [
      'Aus „Diese Woche“ wird „Nächste 7 Tage“',
      'Der Bereich reicht immer eine Woche voraus – nicht mehr nur bis Sonntag',
    ],
  },
  {
    version: '1.0.0.4', date: '2026-11-19', title: 'Benachrichtigungen in der App',
    items: [
      'Benachrichtigungen erscheinen jetzt auch oben in der App, während du sie benutzt',
      'Jede Art sieht aus wie ihr Bereich: Meldung, Termin, Notiz, Board der Schande',
      'Antippen bringt dich direkt hin, nach oben wischen blendet sie aus',
      'Hinweise, Erinnerungen und Fristen kommen genauso an',
    ],
  },
  {
    version: '1.0.0.3', date: '2026-11-19', title: 'Hinweise repariert',
    items: [
      'Kalender-Hinweise kommen jetzt zuverlässig als Benachrichtigung',
      'Gilt für dich und alle, die zu einem Termin zugesagt haben',
    ],
  },
  {
    version: '1.0.0.2', date: '2026-11-18', title: 'Rote Zahl am Symbol',
    items: [
      'Zähler am App-Symbol auf dem Home-Bildschirm',
      'Zählt Benachrichtigungen, während die App geschlossen ist',
      'Beim Öffnen zeigt er die Neuigkeiten seit deinem letzten Besuch',
      'Verschwindet, sobald du ins Tagebuch geschaut hast',
      'In den Einstellungen ein- und ausschaltbar',
    ],
  },
  {
    version: '1.0.0.1', date: '2026-11-18', title: 'Was ist passiert?',
    intro: 'Nie mehr etwas verpassen: Oben links neben dem Pokéball wohnt jetzt das Tagebuch.',
    items: [
      'Tagebuch-Knopf oben neben dem Pokéball',
      'Er wackelt und funkelt, wenn in deiner Abwesenheit etwas passiert ist',
      'Seite „Seit deinem letzten Besuch“: alles auf einen Blick',
      'Antippen bringt dich direkt zur Meldung, zum Termin, zur Notiz oder zum Board',
    ],
  },
  {
    version: '1.0', date: '2026-11-18', title: 'Willkommen!',
    intro: 'Unsere Familien-App ist offiziell gestartet! Alles, was in den letzten zwei Tagen entstanden ist, steckt jetzt in Version 1.0. Ab sofort steht hier im Tagebuch, was sich mit jedem Update ändert.',
    items: [
      'Version 1.0 erschienen!',
      'Dialoge sprechen jetzt wie im Spiel – Buchstabe für Buchstabe',
      'Ja/Nein-Fragen mit Auswahlpfeil statt grauer Fenster',
      'Neues per ＋: Info, Meldung oder Termin',
      'Gefangen! – kleine Animation beim Senden',
      'Feiertage mit Erklärung zur Herkunft',
      'Striche werden erst beim Öffnen des Boards eingebrannt',
      'Dieses Tagebuch mit allen Updates',
    ],
  },
  {
    version: '0.7', date: '2026-11-18', title: 'Kalender',
    items: [
      'Kalender im Pokédex-Stil mit Monatsraster',
      'Termine mit Ort, ganztägig, Zeitraum und Hinweisen',
      'Einladungen mit Zu- und Absage auf Start',
      'Feiertage aller Bundesländer und beider Konfessionen',
      'HSV-Spielplan mit Anstoßzeiten',
    ],
  },
  {
    version: '0.6', date: '2026-11-18', title: 'Notizen',
    items: [
      'Eigene und gemeinsame Notizen',
      'Schreiben oder mit dem Finger malen',
      'Briefpapier wie die Briefe aus Platin',
      'Hochladen und die anderen benachrichtigen',
    ],
  },
  {
    version: '0.5', date: '2026-11-18', title: 'Board der Schande',
    items: [
      'Kreidetafel mit Polaroids und Strichlisten',
      'Strafkatalog – beglaubigt von allen',
      'Bestrafen, Einspruch und Urteil',
      'Bei 10 Strichen sind 10 € fällig',
      'Lückenlose Akte mit Zeitstempeln',
    ],
  },
  {
    version: '0.4', date: '2026-11-18', title: 'Meldungen',
    items: [
      'Zeiträume, Deadlines und Erinnerungen',
      'Rückmeldungen und Kommentare',
      'Strich androhen bei Nichterfüllung',
      'Start sortiert nach Heute, Morgen, Woche',
    ],
  },
  {
    version: '0.3', date: '2026-11-18', title: 'Neuer Start',
    items: [
      'Startseite mit Porträts an jeder Meldung',
      'X-Knopf mit DS-Menü – oder Reiter unten',
      'Pokéball holt Updates zuverlässig',
      'Team als Party-Bildschirm mit Level',
    ],
  },
  {
    version: '0.2', date: '2026-11-17', title: 'Pokémon-Look',
    items: [
      'Pixelschrift wie auf dem DS',
      'Dringlichkeit als Poké-, Super-, Hyper- und Meisterball',
      'Trainer-Memo, Hell- und Dunkelmodus',
      'Persönliche Team-Maskottchen haben einen eigenen Platz in der Teamansicht',
    ],
  },
  {
    version: '0.1', date: '2026-11-17', title: 'Abenteuer gestartet',
    items: [
      'Trainerpass für alle',
      'Austausch mit Benachrichtigungen',
      'Läuft als App auf dem iPhone',
    ],
  },
];

function diaryDate(iso) {
  const d = new Date(`${iso}T12:00:00`);
  return {
    date: d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' }),
    weekday: d.toLocaleDateString('de-DE', { weekday: 'long' }),
  };
}

function diaryPageHtml(entry) {
  const { date, weekday } = diaryDate(entry.date);
  return `<div class="diary-page">
    <div class="diary-line diary-head"><span>${esc(date)}</span><span>${esc(weekday)}</span><span class="diary-ver">v${esc(entry.version)}</span></div>
    <div class="diary-line diary-title">${esc(entry.title)}</div>
    ${entry.intro ? `<p class="diary-intro">${esc(entry.intro)}</p>` : ''}
    ${entry.items.filter((t) => typeof t === 'string' || state.familyFeatures?.[t.only]).map((t) => `<div class="diary-line">– ${esc(typeof t === 'string' ? t : t.text)}</div>`).join('')}
    <div class="diary-line"></div><div class="diary-line"></div>
  </div>`;
}

/** Tagebuch öffnen; start = Index im CHANGELOG (0 = neueste Version) */
function openDiary(start = 0, { welcome = false, feed = false } = {}) {
  return new Promise((resolve) => {
    let i = start;
    const PAGES = feed ? [{ feed: true }, ...CHANGELOG] : CHANGELOG;
    const theme = state.me && state.me.gender === 'w' ? 'pink' : 'blue';
    openModal(
      `<div class="diary diary-${theme}">
        <div class="diary-top">
          <span class="diary-label">${welcome ? 'Neu in der App!' : feed ? 'Tagebuch' : 'Tagebuch · Updates'}</span>
          <button class="icon-btn" data-close aria-label="Schließen">✕</button>
        </div>
        <div class="diary-sheet" id="diary-sheet"></div>
        <div class="diary-nav">
          <button type="button" class="diary-btn" data-dir="1" aria-label="Ältere Version">◀ Älter</button>
          <span class="diary-count" id="diary-count"></span>
          <button type="button" class="diary-btn" data-dir="-1" aria-label="Neuere Version">Neuer ▶</button>
        </div>
      </div>`,
      {
        cls: 'diary-modal',
        onMount: (modal, close) => {
          const sheet = $('#diary-sheet', modal);
          const show = () => {
            sheet.innerHTML = PAGES[i].feed ? feedPageHtml() : diaryPageHtml(PAGES[i]);
            sheet.classList.remove('flip'); void sheet.offsetWidth; sheet.classList.add('flip');
            $('#diary-count', modal).textContent = PAGES[i].feed ? 'Neuigkeiten' : `v${PAGES[i].version}`;
            modal.querySelector('[data-dir="1"]').disabled = i >= PAGES.length - 1;
            sheet.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
              close();
              followDiaryLink(JSON.parse(b.dataset.go));
            }));
            modal.querySelector('[data-dir="-1"]').disabled = i <= 0;
          };
          modal.querySelectorAll('[data-dir]').forEach((b) => b.addEventListener('click', () => {
            i = Math.min(PAGES.length - 1, Math.max(0, i + Number(b.dataset.dir)));
            show();
          }));
          let sx = null;
          sheet.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
          sheet.addEventListener('touchend', (e) => {
            if (sx == null) return;
            const dx = e.changedTouches[0].clientX - sx; sx = null;
            if (Math.abs(dx) > 50) { i = Math.min(PAGES.length - 1, Math.max(0, i + (dx < 0 ? 1 : -1))); show(); }
          });
          show();
          new MutationObserver((_, obs) => { if (!modal.isConnected) { obs.disconnect(); resolve(); } })
            .observe($('#modal-root'), { childList: true });
        },
      }
    );
  });
}

/* ---- Seit deinem letzten Besuch ---------------------------------------- */

const AWAY_KEY = 'familie.awayWindow';   // { from, to, ack }
const ACTIVE_KEY = 'familie.lastActive'; // zuletzt aktiv (wird regelmäßig gesetzt)

/** Beim Zurückkehren: Abwesenheitsfenster bestimmen (ungelesene Fenster werden zusammengeführt) */
function markReturn() {
  const now = Date.now();
  const last = lsGet(ACTIVE_KEY, null);
  const prev = lsGet(AWAY_KEY, null);
  if (last && now - last > 60e3) {
    const from = prev && !prev.ack ? Math.min(prev.from, last) : last;
    lsSet(AWAY_KEY, { from, to: now, ack: false });
  } else if (prev && !prev.ack) {
    lsSet(AWAY_KEY, { ...prev, to: now });
  }
  lsSet(ACTIVE_KEY, now);
}
function markActive() { lsSet(ACTIVE_KEY, Date.now()); }
setInterval(() => { if (document.visibilityState === 'visible' && state.me) markActive(); }, 30e3);
window.addEventListener('pagehide', markActive);

/** Alles, was andere im Abwesenheitsfenster getan haben */
function awayFeed() {
  const w = lsGet(AWAY_KEY, null);
  if (!w || !state.me) return { items: [], window: w };
  const me = state.me.id;
  const inWin = (iso) => { const t = Date.parse(iso); return t > w.from && t <= w.to + 5000; };
  const who = (id) => nameOf(id, 'Jemand');
  const items = [];
  const push = (iso, icon, text, go) => { if (iso && inWin(iso)) items.push({ t: Date.parse(iso), icon, text, go }); };
  for (const m of state.messages) {
    if (m.inHandbook) continue;
    if (m.authorId !== me) push(m.createdAt, m.urgency === 'info' ? '🟣' : '📨', `${who(m.authorId)}: ${m.urgency === 'info' ? 'neue Info' : 'neue Aufgabe'} „${m.title}“`, { msg: m.id });
    if (m.doneBy && m.doneBy !== me) push(m.doneAt, '✅', `${who(m.doneBy)} hat „${m.title}“ erledigt`, { msg: m.id });
    for (const r of state.responses.get(m.id) || []) if (r.userId !== me) push(r.createdAt, '✉️', `${who(r.userId)} antwortet „${r.option}“ – ${m.title}`, { msg: m.id });
    for (const c of state.comments.get(m.id) || []) if (c.authorId !== me) push(c.createdAt, '💬', `${who(c.authorId)} kommentiert „${m.title}“`, { msg: m.id });
  }
  for (const s of state.strikes) {
    for (const h of s.history) {
      if (h.by === me) continue;
      const target = s.userId === me ? 'dir' : who(s.userId);
      const txt = {
        given: `${who(h.by)} gibt ${target} ${strikeWord(s.value)}: „${s.title}“`,
        appealed: `${who(h.by)} legt Einspruch ein: „${s.title}“`,
        acknowledged: `${who(h.by)} erkennt den Strich an: „${s.title}“`,
        upheld: `${who(h.by)} bewertet den Strich neu: „${s.title}“`,
        forced: `${who(h.by)} boxt den Strich durch: „${s.title}“`,
        withdrawn: `${who(h.by)} zieht den Strich zurück: „${s.title}“`,
      }[h.type];
      if (txt) push(h.at, '😈', txt, { tab: 'schande' });
    }
  }
  for (const r of state.rules) if (r.createdBy !== me) push(r.createdAt, '⚖️', `${who(r.createdBy)} schlägt einen Strafgrund vor: „${r.title}“`, { tab: 'schande' });
  for (const f of state.fines) for (const c of f.confirmations) if (c.by !== me) push(c.at, '💶', `${who(c.by)} bestätigt die Bezahlung von 10 €`, { tab: 'schande' });
  for (const n of state.notes || []) if (n.updatedBy && n.updatedBy !== me) push(n.updatedAt, '📝', `${who(n.updatedBy)} hat die Notiz „${n.title || 'Ohne Überschrift'}“ bearbeitet`, { note: n.id });
  for (const ev of state.events || []) {
    if (ev.ownerId !== me) {
      if (isTodo(ev)) push(ev.createdAt, '🔔', `${who(ev.ownerId)} setzt eine Erinnerung${ev.assignees.includes(me) ? ' für dich' : ''}: „${ev.title}“`, { tab: 'start' });
      else if (!invitesOf(ev).some((i) => i.userId === me)) push(ev.createdAt, '📅', `${who(ev.ownerId)} trägt einen Termin ein: „${ev.title}“`, { event: ev.id });
      if (Date.parse(ev.updatedAt) - Date.parse(ev.createdAt) > 5000) push(ev.updatedAt, '📅', `${who(ev.ownerId)} ändert den Termin „${ev.title}“`, { event: ev.id });
    }
    for (const i of invitesOf(ev)) {
      if (i.userId === me && ev.ownerId !== me) push(i.createdAt, '📨', `${who(ev.ownerId)} lädt dich ein: „${ev.title}“`, { event: ev.id });
      if (i.userId !== me && i.respondedAt) push(i.respondedAt, i.status === 'accepted' ? '✅' : '❌', `${who(i.userId)} ${i.status === 'accepted' ? 'sagt zu' : 'sagt ab'}: „${ev.title}“`, { event: ev.id });
    }
  }
  for (const c of state.eventComments || []) {
    if (c.authorId === me) continue;
    const ev = state.events.find((e) => e.id === c.eventId);
    if (ev) push(c.createdAt, '💬', `${who(c.authorId)} kommentiert den Termin „${ev.title}“`, { event: ev.id });
  }
  // doppelte (z. B. Termin angelegt + Einladung) zusammenfassen
  const seen = new Set();
  const unique = items.filter((x) => { const k = `${x.text}|${Math.round(x.t / 60000)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  unique.sort((a, b) => a.t - b.t);
  return { items: unique, window: w };
}

/* ---- Zähler am App-Symbol (iOS 16.4+, nur als Home-Bildschirm-App mit Benachrichtigungen) ---- */
const badgeSupported = 'setAppBadge' in navigator;
const badgeEnabled = () => lsGet('familie.badgeOn', true) !== false;
async function setAppBadge(n) {
  try {
    const c = await caches.open('familie-badge');
    await c.put('/badge', new Response(String(n)));
    await c.put('/badge-off', new Response(badgeEnabled() ? '0' : '1'));
  } catch { /* egal */ }
  if (!badgeSupported) return;
  try {
    if (n > 0 && badgeEnabled()) await navigator.setAppBadge(n);
    else await navigator.clearAppBadge();
  } catch { /* nicht erlaubt */ }
}

function syncDiaryButton() {
  const btn = document.getElementById('diary-btn');
  if (!btn) return;
  if (state.me) btn.style.setProperty('--diary-cover', state.me.gender === 'w' ? '#e48aa8' : '#4f8fd8');
  const w = lsGet(AWAY_KEY, null);
  const n = w && !w.ack ? awayFeed().items.length : 0;
  btn.classList.toggle('has-news', n > 0);
  btn.querySelector('.diary-badge').textContent = n > 9 ? '9+' : n ? String(n) : '';
  btn.setAttribute('aria-label', n ? `Tagebuch – ${n} Neuigkeiten seit deinem letzten Besuch` : 'Tagebuch');
  setAppBadge(n);
}

function feedPageHtml() {
  const { items, window: w } = awayFeed();
  const since = w ? new Date(w.from).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  const today = new Date().toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
  const weekday = new Date().toLocaleDateString('de-DE', { weekday: 'long' });
  let lastDay = '';
  const lines = items.map((x) => {
    const d = new Date(x.t);
    const day = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
    const head = day !== lastDay && items.length > 1 ? `<div class="diary-line diary-sub">${esc(day)}</div>` : '';
    lastDay = day;
    return `${head}<button type="button" class="diary-line diary-item" data-go='${esc(JSON.stringify(x.go))}'>
      <span class="diary-time">${esc(formatTimeOnly(d.toISOString()))}</span> ${x.icon} ${esc(x.text)}</button>`;
  }).join('');
  return `<div class="diary-page">
    <div class="diary-line diary-head"><span>${esc(today)}</span><span>${esc(weekday)}</span></div>
    <div class="diary-line diary-title">Seit deinem letzten Besuch</div>
    ${since ? `<div class="diary-line diary-sub">Zuletzt da: ${esc(since)} Uhr</div>` : ''}
    ${lines || '<div class="diary-line">– Nichts Neues. Alles ruhig in der Familie!</div>'}
    <div class="diary-line"></div><div class="diary-line"></div>
  </div>`;
}

/** Tagebuch-Knopf oben: Neuigkeiten + Updates */
function openDiaryFeed() {
  const w = lsGet(AWAY_KEY, null);
  if (w && !w.ack) lsSet(AWAY_KEY, { ...w, ack: true });
  openDiary(0, { feed: true }).then(syncDiaryButton);
  syncDiaryButton();
}

function followDiaryLink(go) {
  if (go.msg) { state.highlight = go.msg; setTab('start'); return; }
  if (go.event) { openEventById(go.event); return; }
  if (go.note) { setTab('notizen'); openNoteById(go.note); return; }
  if (go.tab) setTab(go.tab);
}

/** Beim Start: neue Version einmalig im Tagebuch zeigen */
async function showWhatsNew() {
  const seen = lsGet('familie.seenVersion', null);
  if (seen === APP_VERSION) return false;
  lsSet('familie.seenVersion', APP_VERSION);
  await openDiary(0, { welcome: true });
  return true;
}

/* -------------------------------------------------------------------------
 * Blutdruck-Protokoll (Schwangerschaftshochdruck) – vorübergehend, nur für freigeschaltete Familien.
 * Dokumentations- und Erinnerungshilfe, KEIN Diagnoseinstrument: ärztliche Vorgaben haben Vorrang.
 * ---------------------------------------------------------------------- */

const BP_DEFAULT = {
  active: true, times: ['09:00', '13:00', '17:00', '21:00'], leadMin: 10, person: null, notify: null,
  dueDate: '2027-03-14', clinicPhone: '', meds: '', doctorNotes: '', saved: false,
};
const BP_LEVELS = [
  { label: 'Unter 135/85', short: 'unter 135/85', ico: '🟢',
    text: 'Unter dem Orientierungswert für Messungen zu Hause (135/85). Das ist keine ärztliche Bewertung – ärztliche Vorgaben gehen immer vor.' },
  { label: 'Erhöht', short: 'ab 135/85', ico: '🟡',
    text: 'Ab 135/85 gilt ein zu Hause gemessener Wert als erhöht. Weiter wie geplant messen und die Werte beim nächsten Termin zeigen. Bei Unsicherheit Praxis oder Klinik anrufen.' },
  { label: 'Bluthochdruck-Bereich', short: 'ab 140/90', ico: '🟠',
    text: 'Ab 140/90 liegt der Wert im Bereich, der auch bei ärztlicher Messung als Bluthochdruck gilt. Ärztliche Vorgaben befolgen – im Zweifel heute noch Frauenärztin oder Klinik anrufen.' },
  { label: 'Schwerer Bluthochdruck', short: 'ab 160/110', ico: '🔴',
    text: 'Ab 160 oben oder 110 unten muss das unverzüglich ärztlich abgeklärt werden: Klinik bzw. Kreißsaal anrufen oder hinfahren. Bei starken Beschwerden sofort 112.' },
];
const BP_SYMPTOMS = [
  ['kopf', 'Starke oder anhaltende Kopfschmerzen'],
  ['augen', 'Sehstörungen, Augenflimmern'],
  ['oberbauch', 'Schmerzen im Oberbauch'],
  ['uebelkeit', 'Neue Übelkeit oder Erbrechen'],
  ['atemnot', 'Atemnot'],
];
const BP_SITUATIONS = [
  ['ruhe', '🛋️', 'Entspannt, in Ruhe'],
  ['aufgestanden', '🛏️', 'Kurz nach dem Aufstehen'],
  ['essen', '🍽️', 'Nach dem Essen'],
  ['bewegung', '🚶', 'Nach Bewegung, Treppe, Haushalt'],
  ['stress', '😣', 'Stress oder Aufregung'],
  ['schmerz', '🤕', 'Schmerzen'],
  ['muede', '😴', 'Müde, schlecht geschlafen'],
  ['medi', '💊', 'Kurz nach Medikament'],
  ['kaffee', '☕', 'Kaffee oder schwarzer Tee'],
  ['warm', '🌡️', 'Warm, nach Duschen oder Baden'],
  ['liegen', '🛌', 'Im Liegen gemessen'],
  ['praxis', '🏥', 'In Praxis oder Klinik'],
];
const bpSitOf = (k) => BP_SITUATIONS.find((x) => x[0] === k) || [k, '•', k];
const bpSitText = (r) => [...r.situation.map((k) => `${bpSitOf(k)[1]} ${bpSitOf(k)[2]}`), ...(r.note ? [r.note] : [])].join(' · ');
const BP_EDEMA = { keine: 'Keine', leicht: 'Leicht (wie bisher)', stark: 'Auffällig / plötzlich mehr' };
const BP_MOVES = { normal: 'Wie gewohnt', weniger: 'Weniger als sonst', keine: 'Keine gespürt', unklar: 'Nicht drauf geachtet' };
const BP_UNKNOWN = ['Blut- und Urinwerte', 'Aktuelle Medikation', 'Ärztliche Kontrollintervalle', 'Plazenta- und Wachstumskontrollen', 'Ob eine Präeklampsie ausgeschlossen wurde'];
const BP_HOWTO = [
  ['🪑', '<b>5 Minuten ruhig sitzen</b> – Rücken angelehnt, Füße flach auf dem Boden, Beine nicht übereinanderschlagen.'],
  ['💪', '<b>Manschette am nackten Oberarm</b>, auf Herzhöhe, Arm locker aufgelegt. Passende Manschettengröße, immer derselbe Arm.'],
  ['☕', '<b>30 Minuten vorher</b> kein Kaffee, keine Anstrengung, nicht rauchen. Vorher auf Toilette gehen.'],
  ['🤫', '<b>Während der Messung</b> nicht sprechen und nicht bewegen.'],
  ['2️⃣', '<b>Zweimal messen</b> mit 1–2 Minuten Abstand – beide Werte eintragen.'],
  ['📝', '<b>Ehrlich eintragen</b> – auch „schlechte“ Werte. Nur so kann die Ärztin den Verlauf richtig beurteilen.'],
];
const bpState = { range: 7, tick: null };

function bpOn() { return Boolean(state.familyFeatures?.sih); }
/** Aus einer Erinnerung: die fällige Messung öffnen */
function bpOpenDue() {
  if (!state.bpLoaded) { bpEnsureLoaded(bpOpenDue); return; }
  if (document.querySelector('#modal-root .bp-modal')) return;
  const cur = bpCurrentSlot();
  openBpMeasure({ slotAt: cur ? cur.at : null });
}
async function bpRemoteChange() {
  if (!state.bpLoaded) return;
  await loadBp().catch(() => {});
  if ((state.tab === 'start' || state.tab === 'blutdruck') && !document.querySelector('#modal-root .modal')) render();
}

function mapBpSettings(r) {
  if (!r) return { ...BP_DEFAULT };
  return {
    active: r.active, times: (r.times || []).slice().sort(), leadMin: r.lead_min, person: r.person, notify: r.notify,
    dueDate: r.due_date, clinicPhone: r.clinic_phone || '', meds: r.meds || '', doctorNotes: r.doctor_notes || '', saved: true,
  };
}
function mapBpReading(r) {
  return {
    id: r.id, at: Date.parse(r.measured_at), slotAt: r.slot_at ? Date.parse(r.slot_at) : null,
    m: [[r.sys1, r.dia1, r.pulse1], ...(r.sys2 != null ? [[r.sys2, r.dia2, r.pulse2]] : [])],
    weight: r.weight != null ? Number(r.weight) : null, symptoms: r.symptoms || [], edema: r.edema, movements: r.movements,
    meds: r.meds || '', note: r.note || '', situation: r.situation || [], by: r.created_by,
  };
}
async function loadBp() {
  const [s, r] = await Promise.all([
    sb.from('bp_settings').select('*').maybeSingle(),
    sb.from('bp_readings').select('*').order('measured_at', { ascending: false }).order('id', { ascending: false }).limit(5000),
  ]);
  if (r.error) throw new Error(friendlyError(r.error));
  state.bp = { settings: mapBpSettings(s.error ? null : s.data), readings: (r.data || []).map(mapBpReading) };
  state.bpLoaded = true;
}
function bpEnsureLoaded(then) {
  if (state.bpLoaded) return true;
  if (!state.bpLoading) {
    state.bpLoading = loadBp().then(then).catch((e) => toast(e.message)).finally(() => { state.bpLoading = null; });
  }
  return false;
}

/* --- Auswertung --- */
function bpLevelOf(sys, dia) {
  if (sys >= 160 || dia >= 110) return 3;
  if (sys >= 140 || dia >= 90) return 2;
  if (sys >= 135 || dia >= 85) return 1;
  return 0;
}
/** Höchste Stufe aller Einzelmessungen – kritische Werte werden nie „weggemittelt“ */
function bpLevel(r) { return Math.max(...r.m.map(([s, d]) => bpLevelOf(s, d))); }
function bpMax(r) { return { sys: Math.max(...r.m.map((x) => x[0])), dia: Math.max(...r.m.map((x) => x[1])) }; }
function bpWarnings(r) {
  const w = r.symptoms.map((k) => (BP_SYMPTOMS.find((s) => s[0] === k) || [k, k])[1]);
  if (r.edema === 'stark') w.push('Auffällige Wassereinlagerungen');
  if (r.movements === 'weniger' || r.movements === 'keine') w.push(`Kindsbewegungen: ${BP_MOVES[r.movements]}`);
  return w;
}
function bpUrgent(r) { return bpLevel(r) >= 3 || bpWarnings(r).length > 0; }

function bpDay(ms) { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function bpSsw(ms, due = (state.bp?.settings || BP_DEFAULT).dueDate) {
  const [y, mo, d] = due.split('-').map(Number);
  const lmp = new Date(y, mo - 1, d - 280);
  const days = Math.round((bpDay(ms) - lmp) / 864e5);
  return { w: Math.floor(days / 7), d: ((days % 7) + 7) % 7, days };
}
const bpSswText = (ms) => { const s = bpSsw(ms); return `SSW ${s.w}+${s.d}`; };
const bpTime = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const bpDate = (ms) => new Date(ms).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
const bpVal = (r) => r.m.map(([s, d]) => `${s}/${d}`).join(' · ');

/** Geplante Messtermine eines Tages mit Status */
function bpSlotsOf(dayMs, now = Date.now()) {
  const st = state.bp.settings, day = bpDay(dayMs);
  return st.times.map((t) => {
    const [h, m] = t.split(':').map(Number);
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
    const reading = state.bp.readings.find((r) => r.slotAt === at);
    // Termine vor der allerersten Messung zählen nicht als verpasst (Start des Protokolls)
    const first = state.bp.readings.length ? state.bp.readings[state.bp.readings.length - 1].at : now;
    const status = reading ? 'done' : now < at - 60 * 60e3 ? 'later' : now <= at + 3 * 3600e3 ? 'now' : at < first - 3 * 3600e3 ? 'before' : 'missed';
    return { t, at, reading, status };
  });
}
function bpCurrentSlot(now = Date.now()) {
  if (!state.bp.settings.active) return null;
  return bpSlotsOf(now, now).find((s) => s.status === 'now') || null;
}
function bpNextSlot(now = Date.now()) {
  for (let i = 0; i < 2; i++) {
    const s = bpSlotsOf(now + i * 864e5, now).find((x) => x.at > now && x.status !== 'done');
    if (s) return s;
  }
  return null;
}
function bpIn(ms) {
  const min = Math.max(0, Math.round(ms / 60e3));
  if (min < 60) return `in ${min} Min`;
  const h = Math.floor(min / 60), m = min % 60;
  return `in ${h} Std${m ? ` ${m} Min` : ''}`;
}
function bpBadge(lv, extra = '') {
  const L = BP_LEVELS[lv];
  return `<span class="bp-badge bp-l${lv}${extra}">${L.ico} ${esc(L.label)}</span>`;
}

/* --- Dashboard-Karte --- */
/** Bekommt dieses Gerät die Blutdruck-Erinnerungen? null = ja/egal, sonst Hinweistext */
function bpPushProblem() {
  const st = state.bp?.settings;
  if (!st || !st.active || !state.me) return null;
  if (st.notify && st.notify.length && !st.notify.includes(state.me.id)) return null;
  if (!pushSupported) return isIos ? 'Erinnerungen gehen nur, wenn die App über „Zum Home-Bildschirm“ installiert ist.' : 'Dieses Gerät kann keine Erinnerungen empfangen.';
  if (Notification.permission === 'denied') return 'Mitteilungen sind für die App ausgeschaltet – in den iPhone-Einstellungen unter Mitteilungen erlauben.';
  if (Notification.permission !== 'granted' || state.pushBroken) return 'Auf diesem Gerät sind keine Erinnerungen aktiv.';
  return null;
}
function bpCardHtml({ page = false } = {}) {
  if (!bpOn()) return '';
  if (!bpEnsureLoaded(() => { if (state.tab === 'start' || state.tab === 'blutdruck') render(); })) return '';
  const st = state.bp.settings, now = Date.now();
  const slots = bpSlotsOf(now, now);
  const cur = bpCurrentSlot(now), next = bpNextSlot(now);
  const last = state.bp.readings[0];
  const lastToday = last && bpDay(last.at).getTime() === bpDay(now).getTime();
  const chips = slots.map((s) => {
    const lv = s.reading ? bpLevel(s.reading) : null;
    const ico = { done: '✓', missed: '✗', now: '●', later: '○', before: '–' }[s.status];
    return `<button type="button" class="bp-slot is-${s.status}${lv != null ? ' bp-l' + lv : ''}" data-bp-slot="${s.at}" aria-label="Messung ${s.t} – ${{ done: 'erledigt', missed: 'fehlt', now: 'jetzt dran', later: 'später', before: 'vor Beginn' }[s.status]}">
      <b>${s.t}</b><small>${ico} ${s.reading ? esc(`${bpMax(s.reading).sys}/${bpMax(s.reading).dia}`) : { missed: 'fehlt', now: 'jetzt', later: '', before: '' }[s.status]}</small></button>`;
  }).join('');
  const status = !st.active
    ? '<p class="bp-next">⏸️ Erinnerungen pausiert</p>'
    : cur ? `<p class="bp-next now">🩺 Messung <b>${cur.t} Uhr</b> ist jetzt dran</p>`
      : next ? `<p class="bp-next">Nächste Messung <b>${next.t} Uhr</b> · <span data-bp-in="${next.at}">${bpIn(next.at - now)}</span></p>` : '';
  const lastHtml = last
    ? `<div class="bp-last bp-l${bpLevel(last)}"><span>Zuletzt ${lastToday ? 'heute' : esc(bpDate(last.at))}, ${bpTime(last.at)}</span><b>${esc(bpVal(last))}</b>${bpBadge(bpLevel(last))}${bpWarnings(last).length ? '<span class="bp-badge bp-l3">⚠️ Warnzeichen</span>' : ''}</div>`
    : '<div class="bp-last"><span>Noch keine Messung eingetragen.</span></div>';
  return `<section class="bp-card${page ? ' on-page' : ''}" id="bp-card">
    <div class="bp-head"><span class="bp-ball">${ballSvg('poke', 18)}</span><span class="bp-title">BLUTDRUCK-PROTOKOLL</span><span class="bp-ssw">${esc(bpSswText(now))}</span></div>
    <div class="bp-body">
      ${status}
      ${bpPushProblem() ? `<button type="button" class="bp-pushwarn" data-bp="push">🔕 ${esc(bpPushProblem())} <b>${pushSupported && Notification.permission !== 'denied' ? 'Jetzt aktivieren ›' : 'Mehr ›'}</b></button>` : ''}
      <div class="bp-slots">${chips}</div>
      ${lastHtml}
      <div class="bp-actions">
        <button type="button" class="btn primary" data-bp="measure">🩺 ${cur ? `Jetzt messen (${cur.t})` : 'Messen'}</button>
        <button type="button" class="btn" data-bp="extra">➕ Außerplanmäßig</button>
      </div>
      ${page ? '' : '<button type="button" class="bp-more" data-bp="open">Verlauf & Auswertung ›</button>'}
    </div>
  </section>`;
}
function bindBpCard(root) {
  const card = $('#bp-card', root);
  if (!card) return;
  card.querySelector('[data-bp=measure]').onclick = () => {
    const cur = bpCurrentSlot();
    openBpMeasure({ slotAt: cur ? cur.at : null });
  };
  card.querySelector('[data-bp=extra]').onclick = () => openBpMeasure({ slotAt: null, extra: true });
  const more = card.querySelector('[data-bp=open]');
  if (more) more.onclick = () => setTab('blutdruck');
  const pw = card.querySelector('[data-bp=push]');
  if (pw) pw.onclick = async () => {
    if (pushSupported && Notification.permission !== 'denied') { await enablePush(); render(); } else openBpSettings();
  };
  card.querySelectorAll('[data-bp-slot]').forEach((b) => {
    b.onclick = () => {
      const at = Number(b.dataset.bpSlot);
      const s = bpSlotsOf(at).find((x) => x.at === at);
      if (s.reading) openBpReading(s.reading);
      else if (s.status === 'before') toast('Dieser Termin lag vor dem Start des Protokolls.');
      else if (s.status === 'later') toast(`Die Messung um ${s.t} Uhr ist noch nicht dran – du bekommst vorher eine Erinnerung.`);
      else openBpMeasure({ slotAt: at, late: s.status === 'missed' });
    };
  });
  clearInterval(bpState.tick);
  bpState.tick = setInterval(() => {
    if (!document.getElementById('bp-card')) { clearInterval(bpState.tick); return; }
    if (document.querySelector('#modal-root .bp-modal')) return;
    const el = document.querySelector('[data-bp-in]');
    const cur = bpCurrentSlot();
    // Wechsel des Status (z. B. Messung wird fällig) → Karte neu zeichnen
    const fresh = document.createElement('div'); fresh.innerHTML = bpCardHtml({ page: state.tab === 'blutdruck' });
    const nc = fresh.firstElementChild;
    const old = document.getElementById('bp-card');
    if (old && nc && (old.querySelector('.bp-slots').innerHTML !== nc.querySelector('.bp-slots').innerHTML || Boolean(cur) !== Boolean(old.querySelector('.bp-next.now')))) {
      old.replaceWith(nc); bindBpCard(nc.parentElement);
    } else if (el) el.textContent = bpIn(Number(el.dataset.bpIn) - Date.now());
  }, 30000);
}

/* --- Messung eintragen (Schritt für Schritt) --- */
function openBpMeasure({ slotAt = null, extra = false, late = false } = {}) {
  if (!state.bpLoaded) { bpEnsureLoaded(() => openBpMeasure({ slotAt, extra, late })); return; }
  const st = state.bp.settings;
  const data = { m: [], symptoms: [], edema: null, movements: null, situation: [], note: '' };
  let timer = null;
  const slotLabel = slotAt ? `Geplante Messung ${bpTime(slotAt)} Uhr${late ? ' (nachtragen)' : ''}` : 'Außerplanmäßige Messung';
  const phone = st.clinicPhone ? `<a class="btn" href="tel:${esc(st.clinicPhone.replace(/[^\d+]/g, ''))}">📞 Klinik</a>` : '';
  const emergency = `<div class="bp-emergency"><p><b>Notfall?</b> Bei sehr hohen Werten oder starken Beschwerden nicht warten.</p><div class="bp-call">${phone}<a class="btn danger-solid" href="tel:112">🚑 112</a></div></div>`;

  openModal(`<div class="modal-head"><h2>🩺 Messen</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <p class="bp-sub">${esc(slotLabel)} · ${esc(bpSswText(slotAt || Date.now()))}</p>
    <div class="bp-steps" id="bp-step"></div>`, {
    cls: 'bp-modal',
    onMount(modal, close) {
      const box = $('#bp-step', modal);
      const stopTimer = () => { clearInterval(timer); timer = null; };
      const countdown = (secs, el, done) => {
        stopTimer();
        const end = Date.now() + secs * 1000;
        const step = () => {
          if (!document.body.contains(el)) { stopTimer(); return; }
          const left = Math.max(0, Math.round((end - Date.now()) / 1000));
          el.querySelector('[data-cd]').textContent = `${Math.floor(left / 60)}:${pad2(left % 60)}`;
          el.querySelector('[data-cd-bar]').style.width = `${100 - (left / secs) * 100}%`;
          if (left <= 0) { stopTimer(); done(); }
        };
        step(); timer = setInterval(step, 500);
      };

      const showInfo = () => {
        box.innerHTML = `<div class="bp-howto-box">
            <h3>Für eine richtige Messung</h3>
            <ul class="bp-howto">${BP_HOWTO.map(([i, t]) => `<li><span>${i}</span><p>${t}</p></li>`).join('')}</ul>
          </div>
          ${emergency}
          <p class="hint">Das Protokoll hilft beim Dokumentieren – es ersetzt keine ärztliche Untersuchung. Ärztliche Vorgaben gehen immer vor.</p>
          <div class="modal-actions"><button type="button" class="btn" data-skip>Habe schon 5 Min geruht</button><button type="button" class="btn primary" data-go>Verstanden – Ruhe starten</button></div>`;
        box.querySelector('[data-go]').onclick = showRest;
        box.querySelector('[data-skip]').onclick = () => showInput(0);
      };
      const showRest = () => {
        box.innerHTML = `<div class="bp-timer"><p>Ruhig hinsetzen, entspannen, nicht sprechen.</p><b data-cd>5:00</b><div class="bp-tbar"><span data-cd-bar></span></div><small>Danach die erste Messung.</small></div>
          <div class="modal-actions"><button type="button" class="btn" data-skip>Überspringen</button></div>`;
        box.querySelector('[data-skip]').onclick = () => { stopTimer(); showInput(0); };
        countdown(300, box, () => { navigator.vibrate?.(200); showInput(0); });
      };
      const showInput = (i) => {
        stopTimer();
        const prev = data.m[i] || [];
        box.innerHTML = `<h3 class="bp-mh">${i === 0 ? '1. Messung' : '2. Messung'}</h3>
          <div class="bp-inputs">
            <label><span>Oben <small>systolisch</small></span><input type="number" inputmode="numeric" min="50" max="300" data-f="0" value="${prev[0] ?? ''}" placeholder="120"></label>
            <i>/</i>
            <label><span>Unten <small>diastolisch</small></span><input type="number" inputmode="numeric" min="20" max="200" data-f="1" value="${prev[1] ?? ''}" placeholder="80"></label>
            <label class="pulse"><span>Puls</span><input type="number" inputmode="numeric" min="20" max="250" data-f="2" value="${prev[2] ?? ''}" placeholder="75"></label>
          </div>
          <div id="bp-live"></div>
          <div class="modal-actions">${i === 1 ? '<button type="button" class="btn" data-skip>Ohne 2. Messung weiter</button>' : ''}<button type="button" class="btn primary" data-go>Weiter</button></div>`;
        const ins = [...box.querySelectorAll('input')];
        const live = $('#bp-live', box);
        const read = () => ins.map((x) => (x.value.trim() === '' ? null : Number(x.value)));
        const upd = () => {
          const [s, d] = read();
          if (s && d && s > d && s >= 50 && d >= 20) {
            const lv = bpLevelOf(s, d);
            live.innerHTML = `<div class="bp-live bp-l${lv}">${bpBadge(lv)}${lv >= 3 ? `<p>${esc(BP_LEVELS[3].text)}</p>${emergency}` : ''}</div>`;
          } else live.innerHTML = '';
        };
        ins.forEach((x) => x.addEventListener('input', upd));
        upd();
        setTimeout(() => ins[0].focus(), 50);
        box.querySelector('[data-go]').onclick = () => {
          const [s, d, p] = read();
          if (!s || !d || s < 50 || s > 300 || d < 20 || d > 200) { toast('Bitte beide Werte eintragen (oben und unten).'); return; }
          if (s <= d) { toast('Der obere Wert muss größer als der untere sein – bitte prüfen.'); return; }
          if (p != null && (p < 20 || p > 250)) { toast('Der Puls sieht ungewöhnlich aus – bitte prüfen.'); return; }
          data.m[i] = [s, d, p];
          if (i === 0) showWait(); else showMore();
        };
        const sk = box.querySelector('[data-skip]');
        if (sk) sk.onclick = () => { data.m.length = 1; showMore(); };
      };
      const showWait = () => {
        box.innerHTML = `<div class="bp-timer"><p>Sitzen bleiben, Arm locker lassen.</p><b data-cd>1:00</b><div class="bp-tbar"><span data-cd-bar></span></div><small>Dann die zweite Messung.</small></div>
          <div class="modal-actions"><button type="button" class="btn" data-skip>Ohne 2. Messung weiter</button><button type="button" class="btn primary" data-go>Jetzt 2. Messung</button></div>`;
        box.querySelector('[data-go]').onclick = () => showInput(1);
        box.querySelector('[data-skip]').onclick = () => { stopTimer(); data.m.length = 1; showMore(); };
        countdown(60, box, () => { navigator.vibrate?.(200); showInput(1); });
      };
      const showMore = () => {
        stopTimer();
        const whenDefault = slotAt && late ? slotAt : Date.now();
        const dt = new Date(whenDefault - new Date(whenDefault).getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
        box.innerHTML = `<h3 class="bp-mh">Wie ist gerade die Situation?</h3>
          <p class="hint bp-sit-hint">Kurz festhalten, was vor der Messung los war – so lässt sich später vergleichen, wann der Blutdruck steigt.</p>
          <div class="bp-sits" role="group" aria-label="Situation">${BP_SITUATIONS.map(([k, i, t]) => `<label class="bp-sit"><input type="checkbox" value="${k}"${data.situation.includes(k) ? ' checked' : ''}><span>${i} ${esc(t)}</span></label>`).join('')}</div>
          <label class="field"><span>In eigenen Worten (optional)</span><textarea maxlength="1000" id="bp-note" rows="2" placeholder="z. B. gerade vom Einkaufen zurück, Streit am Telefon, nach dem Mittagsschlaf …">${esc(data.note)}</textarea></label>
          <h3 class="bp-mh">Wie geht es dir?</h3>
          <fieldset class="bp-fs"><legend>Warnzeichen – alles ankreuzen, was gerade zutrifft</legend>
            ${BP_SYMPTOMS.map(([k, t]) => `<label class="bp-check"><input type="checkbox" value="${k}"${data.symptoms.includes(k) ? ' checked' : ''}><span>${esc(t)}</span></label>`).join('')}
          </fieldset>
          <fieldset class="bp-fs"><legend>Kindsbewegungen</legend><div class="bp-radios">
            ${Object.entries(BP_MOVES).map(([k, t]) => `<label><input type="radio" name="bpmv" value="${k}"${data.movements === k ? ' checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div></fieldset>
          <fieldset class="bp-fs"><legend>Wassereinlagerungen (Gesicht, Hände, Beine)</legend><div class="bp-radios">
            ${Object.entries(BP_EDEMA).map(([k, t]) => `<label><input type="radio" name="bped" value="${k}"${data.edema === k ? ' checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div></fieldset>
          <div class="bp-row2">
            <label class="field"><span>Gewicht (kg, optional)</span><input type="number" inputmode="decimal" step="0.1" min="30" max="250" id="bp-weight"></label>
            <label class="field"><span>Gemessen um</span><input type="datetime-local" id="bp-when" value="${dt}"></label>
          </div>
          <label class="field"><span>Medikamente (Name, Dosis, Uhrzeit)</span><input type="text" maxlength="300" id="bp-meds" value="${esc(st.meds)}" placeholder="z. B. nach ärztlicher Verordnung"></label>
          <div class="modal-actions"><button type="button" class="btn" data-back>Zurück</button><button type="button" class="btn primary" data-save>Speichern</button></div>`;
        box.querySelector('[data-back]').onclick = () => {
          data.situation = [...box.querySelectorAll('.bp-sit input:checked')].map((x) => x.value);
          data.note = $('#bp-note', box).value.trim();
          showInput(data.m.length - 1);
        };
        box.querySelector('[data-save]').onclick = save;
      };
      const save = async () => {
        const btn = box.querySelector('[data-save]');
        data.symptoms = [...box.querySelectorAll('.bp-check input:checked')].map((x) => x.value);
        data.situation = [...box.querySelectorAll('.bp-sit input:checked')].map((x) => x.value);
        data.note = $('#bp-note', box).value.trim();
        data.movements = box.querySelector('input[name=bpmv]:checked')?.value || null;
        data.edema = box.querySelector('input[name=bped]:checked')?.value || null;
        const w = $('#bp-weight', box).value.trim();
        const when = Date.parse($('#bp-when', box).value) || Date.now();
        if (when > Date.now() + 5 * 60e3) { toast('Der Zeitpunkt liegt in der Zukunft – bitte prüfen.'); return; }
        const [a, b] = data.m;
        const row = {
          measured_at: new Date(when).toISOString(), slot_at: slotAt ? new Date(slotAt).toISOString() : null,
          sys1: a[0], dia1: a[1], pulse1: a[2], sys2: b ? b[0] : null, dia2: b ? b[1] : null, pulse2: b ? b[2] : null,
          weight: w ? Number(w.replace(',', '.')) : null, symptoms: data.symptoms, edema: data.edema, movements: data.movements,
          meds: $('#bp-meds', box).value.trim() || null, note: data.note || null, situation: data.situation,
        };
        btn.disabled = true;
        try {
          const saved = must(await sb.from('bp_readings').insert(row).select().single());
          const r = mapBpReading(saved);
          state.bp.readings = [r, ...state.bp.readings.filter((x) => x.id !== r.id)].sort((x, y) => (y.at - x.at) || (y.id - x.id));
          if (bpUrgent(r)) sb.functions.invoke('push', { body: { action: 'bpAlert', readingId: r.id } }).catch(() => {});
          showResult(r);
          if (state.tab === 'start' || state.tab === 'blutdruck') render();
        } catch (e) { btn.disabled = false; toast(e.message); }
      };
      const showResult = (r) => {
        const lv = bpLevel(r), warn = bpWarnings(r);
        box.innerHTML = `<div class="bp-result bp-l${lv}">
            <div class="bp-res-vals">${r.m.map(([s, d, p], i) => `<div><small>${i + 1}. Messung</small><b>${s}/${d}</b>${p ? `<span>Puls ${p}</span>` : ''}</div>`).join('')}</div>
            ${bpBadge(lv)}
            <p>${esc(BP_LEVELS[lv].text)}</p>
          </div>
          ${bpSitText(r) ? `<p class="bp-sitline">📝 ${esc(bpSitText(r))}</p>` : ''}
          ${warn.length ? `<div class="bp-warnbox"><b>⚠️ Warnzeichen eingetragen</b><ul>${warn.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p>Warnzeichen können auch dann wichtig sein, wenn der Blutdruck nicht erhöht ist – bitte zeitnah ärztlich abklären lassen (Praxis oder Klinik anrufen).</p></div>` : ''}
          ${lv >= 3 || warn.length ? emergency : ''}
          ${lv >= 3 || warn.length ? '<p class="hint">Die anderen in der Familie bekommen eine Benachrichtigung.</p>' : ''}
          <div class="modal-actions"><button type="button" class="btn primary" data-close>Fertig</button></div>`;
      };
      showInfo();
      modal.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) stopTimer(); });
    },
  });
}

/* --- Einzelne Messung ansehen --- */
function openBpReading(r) {
  const lv = bpLevel(r), warn = bpWarnings(r), by = r.by ? userById(r.by) : null;
  openModal(`<div class="modal-head"><h2>${esc(bpDate(r.at))}, ${bpTime(r.at)}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <p class="bp-sub">${esc(bpSswText(r.at))} · ${r.slotAt ? `geplante Messung ${bpTime(r.slotAt)} Uhr` : 'außerplanmäßig'}${by ? ` · eingetragen von ${esc(by.firstName)}` : ''}</p>
    <div class="bp-result bp-l${lv}">
      <div class="bp-res-vals">${r.m.map(([s, d, p], i) => `<div><small>${i + 1}. Messung</small><b>${s}/${d}</b>${p ? `<span>Puls ${p}</span>` : ''}</div>`).join('')}</div>
      ${bpBadge(lv)}<p>${esc(BP_LEVELS[lv].text)}</p>
    </div>
    ${warn.length ? `<div class="bp-warnbox"><b>⚠️ Warnzeichen</b><ul>${warn.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    <dl class="bp-dl">
      <dt>Kindsbewegungen</dt><dd>${r.movements ? esc(BP_MOVES[r.movements]) : '–'}</dd>
      <dt>Wassereinlagerungen</dt><dd>${r.edema ? esc(BP_EDEMA[r.edema]) : '–'}</dd>
      <dt>Gewicht</dt><dd>${r.weight != null ? esc(String(r.weight).replace('.', ',')) + ' kg' : '–'}</dd>
      <dt>Medikamente</dt><dd>${r.meds ? esc(r.meds) : '–'}</dd>
    </dl>
    <section class="bp-sitbox">
      <div class="bp-sec-head"><h3>📝 Situation</h3><button type="button" class="btn small" data-sit-edit>${bpSitText(r) ? 'Ändern' : 'Ergänzen'}</button></div>
      <div data-sit-view>${bpSitText(r) ? `<p class="bp-sitline">${esc(bpSitText(r))}</p>` : '<p class="hint">Noch nichts eingetragen – kann nachträglich ergänzt werden.</p>'}</div>
    </section>
    <div class="modal-actions"><button type="button" class="btn danger" data-del>Löschen</button><button type="button" class="btn primary" data-close>Schließen</button></div>`, {
    onMount(modal, close) {
      modal.querySelector('[data-sit-edit]').onclick = (ev) => {
        ev.currentTarget.hidden = true;
        const v = modal.querySelector('[data-sit-view]');
        v.innerHTML = `<div class="bp-sits">${BP_SITUATIONS.map(([k, i, t]) => `<label class="bp-sit"><input type="checkbox" value="${k}"${r.situation.includes(k) ? ' checked' : ''}><span>${i} ${esc(t)}</span></label>`).join('')}</div>
          <label class="field"><span>In eigenen Worten</span><textarea maxlength="1000" rows="2" data-sit-note>${esc(r.note)}</textarea></label>
          <div class="modal-actions"><button type="button" class="btn primary" data-sit-save>Situation speichern</button></div>`;
        v.querySelector('[data-sit-save]').onclick = async (e2) => {
          const b = e2.currentTarget; b.disabled = true;
          try {
            const situation = [...v.querySelectorAll('.bp-sit input:checked')].map((x) => x.value);
            const note = v.querySelector('[data-sit-note]').value.trim() || null;
            const saved = mapBpReading(must(await sb.from('bp_readings').update({ situation, note }).eq('id', r.id).select().single()));
            state.bp.readings = state.bp.readings.map((x) => (x.id === saved.id ? saved : x));
            close(); render(); openBpReading(saved);
          } catch (e) { b.disabled = false; toast(e.message); }
        };
      };
      modal.querySelector('[data-del]').onclick = async () => {
        if (!(await dsAsk('Diese Messung wirklich löschen? Sie fehlt dann auch im Bericht für die Ärztin.', { yes: 'Löschen', danger: true }))) return;
        try {
          must(await sb.from('bp_readings').delete().eq('id', r.id));
          state.bp.readings = state.bp.readings.filter((x) => x.id !== r.id);
          close(); render();
        } catch (e) { toast(e.message); }
      };
    },
  });
}

/* --- Seite: Verlauf & Auswertung --- */
function bpRangeReadings(days = bpState.range) {
  const all = state.bp.readings;
  if (!days) return all;
  const from = bpDay(Date.now()).getTime() - (days - 1) * 864e5;
  return all.filter((r) => r.at >= from);
}
function bpStats(list) {
  if (!list.length) return null;
  const maxS = list.reduce((a, r) => (bpMax(r).sys > bpMax(a).sys ? r : a));
  const maxD = list.reduce((a, r) => (bpMax(r).dia > bpMax(a).dia ? r : a));
  const singles = list.flatMap((r) => r.m);
  const avg = (i) => Math.round(singles.reduce((a, x) => a + x[i], 0) / singles.length);
  const pulses = singles.map((x) => x[2]).filter(Boolean);
  const counts = [0, 0, 0, 0];
  list.forEach((r) => counts[bpLevel(r)]++);
  // Planerfüllung: geplante Termine seit der ersten Messung im Zeitraum
  const first = Math.min(...list.map((r) => r.at));
  let due = 0, done = 0;
  for (let d = bpDay(first).getTime(); d <= Date.now(); d += 864e5) {
    bpSlotsOf(d + 3 * 3600e3).forEach((s) => { if (s.status === 'done' || s.status === 'missed') { due++; if (s.status === 'done') done++; } });
  }
  const weights = list.filter((r) => r.weight != null).sort((a, b) => a.at - b.at);
  return {
    n: list.length, maxS, maxD, avgS: avg(0), avgD: avg(1), pulse: pulses.length ? Math.round(pulses.reduce((a, b) => a + b, 0) / pulses.length) : null,
    counts, due, done, warn: list.filter((r) => bpWarnings(r).length).length,
    weight: weights.length ? { first: weights[0].weight, last: weights[weights.length - 1].weight } : null,
  };
}
function bpChartSvg(list) {
  const pts = list.slice().sort((a, b) => a.at - b.at);
  if (pts.length < 2) return '<p class="hint bp-nochart">Für die Kurve braucht es mindestens zwei Messungen.</p>';
  const W = 340, H = 190, L = 30, R = 8, T = 10, B = 22;
  const t0 = pts[0].at, t1 = pts[pts.length - 1].at, span = Math.max(1, t1 - t0);
  const vals = pts.flatMap((r) => [bpMax(r).sys, bpMax(r).dia]);
  const lo = Math.min(50, Math.floor(Math.min(...vals) / 10) * 10 - 10), hi = Math.max(170, Math.ceil(Math.max(...vals) / 10) * 10 + 10);
  const x = (t) => L + ((t - t0) / span) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const COL = ['#3aa655', '#e0b100', '#ef7d10', '#d62f2f'];
  const ref = [[160, '#d62f2f', '160'], [140, '#ef7d10', '140'], [135, '#e0b100', '135'], [110, '#d62f2f', '110'], [90, '#ef7d10', '90'], [85, '#e0b100', '85']];
  const grid = ref.filter(([v]) => v > lo && v < hi).map(([v, c, t]) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${c}" stroke-dasharray="3 3" stroke-width="1" opacity=".55"/><text x="${L - 3}" y="${y(v) + 3}" text-anchor="end" fill="${c}">${t}</text>`).join('');
  const line = (k) => pts.map((r, i) => `${i ? 'L' : 'M'}${x(r.at).toFixed(1)},${y(bpMax(r)[k]).toFixed(1)}`).join('');
  const dots = (k) => pts.map((r) => `<circle cx="${x(r.at).toFixed(1)}" cy="${y(bpMax(r)[k]).toFixed(1)}" r="3.2" fill="${COL[bpLevelOf(k === 'sys' ? bpMax(r).sys : 0, k === 'dia' ? bpMax(r).dia : 0)]}" stroke="#14161c" stroke-width="1"/>`).join('');
  const days = Math.round(span / 864e5);
  const ticks = [t0, t0 + span / 2, t1].map((t) => `<text x="${x(t)}" y="${H - 6}" text-anchor="middle" fill="currentColor" opacity=".7">${new Date(t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}${days < 2 ? ' ' + bpTime(t) : ''}</text>`).join('');
  return `<svg class="bp-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Verlauf der Höchstwerte je Messung">
    ${grid}
    <path d="${line('sys')}" fill="none" stroke="#c0392b" stroke-width="2"/>
    <path d="${line('dia')}" fill="none" stroke="#2f6fd6" stroke-width="2"/>
    ${dots('sys')}${dots('dia')}${ticks}
  </svg>
  <p class="bp-legend"><span class="sw sys"></span>oben (systolisch) <span class="sw dia"></span>unten (diastolisch) · Punkte farbig nach Einordnung · je Messung der höhere Wert</p>`;
}

function bpSitCompareHtml(list) {
  const groups = BP_SITUATIONS.map(([k, i, t]) => ({ k, i, t, items: list.filter((r) => r.situation.includes(k)) })).filter((g) => g.items.length);
  const none = list.filter((r) => !r.situation.length);
  if (!groups.length) {
    return `<section class="bp-sec"><div class="bp-sec-head"><h3>🔍 Vergleich nach Situation</h3></div>
      <p class="hint">Sobald bei den Messungen die Situation angetippt wird (z. B. „Nach dem Essen“ oder „Stress“), erscheint hier ein Vergleich.</p></section>`;
  }
  if (none.length) groups.push({ k: '', i: '➖', t: 'Ohne Angabe', items: none });
  const row = (g) => {
    const top = g.items.reduce((a, r) => (bpLevel(r) > bpLevel(a) || (bpLevel(r) === bpLevel(a) && bpMax(r).sys > bpMax(a).sys) ? r : a));
    const singles = g.items.flatMap((r) => r.m);
    const avg = (j) => Math.round(singles.reduce((a, x) => a + x[j], 0) / singles.length);
    const mxS = Math.max(...g.items.map((r) => bpMax(r).sys)), mxD = Math.max(...g.items.map((r) => bpMax(r).dia));
    const counts = [0, 0, 0, 0]; g.items.forEach((r) => counts[bpLevel(r)]++);
    return `<div class="bp-cmp bp-l${bpLevel(top)}">
      <span class="bp-cmp-name">${g.i} ${esc(g.t)}<small>${g.items.length} Messung${g.items.length === 1 ? '' : 'en'}</small></span>
      <span class="bp-cmp-vals"><b>max ${mxS}/${mxD}</b><small>Ø ${avg(0)}/${avg(1)}</small></span>
      <span class="bp-cmp-dist">${counts.map((c, j) => (c ? `<i class="bp-l${j}" style="flex:${c}"></i>` : '')).join('')}</span>
    </div>`;
  };
  return `<section class="bp-sec">
    <div class="bp-sec-head"><h3>🔍 Vergleich nach Situation</h3></div>
    ${groups.sort((a, b) => Math.max(...b.items.map(bpLevel)) - Math.max(...a.items.map(bpLevel)) || b.items.length - a.items.length).map(row).join('')}
    <p class="hint">Höchstwert und Ø je Situation im gewählten Zeitraum, Farbe nach der höchsten Einordnung. Eine Messung kann zu mehreren Situationen zählen. Nur ein Hinweis auf Zusammenhänge – keine Bewertung.</p>
  </section>`;
}
function renderBp(view) {
  if (!bpOn()) { state.tab = 'start'; render(); return; }
  if (!bpEnsureLoaded(() => { if (state.tab === 'blutdruck') render(); })) { view.innerHTML = '<div class="empty"><p>Lade Blutdruck-Protokoll …</p></div>'; return; }
  const st = state.bp.settings;
  const list = bpRangeReadings();
  const s = bpStats(list);
  const due = st.dueDate.split('-').reverse().join('.');
  const toDue = Math.round((new Date(...st.dueDate.split('-').map((x, i) => Number(x) - (i === 1 ? 1 : 0))) - bpDay(Date.now())) / 864e5);
  const groups = [];
  bpRangeReadings().forEach((r) => {
    const k = bpDay(r.at).getTime();
    let g = groups[groups.length - 1];
    if (!g || g.k !== k) groups.push(g = { k, items: [] });
    g.items.push(r);
  });
  const stat = (lbl, val, sub = '', cls = '') => `<div class="bp-stat ${cls}"><small>${lbl}</small><b>${val}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
  view.innerHTML = `<div class="bp-page">
    <button type="button" class="bp-back" data-bp-back>‹ Dashboard</button>
    ${bpCardHtml({ page: true })}

    <section class="bp-sec bp-info">
      <div class="bp-sec-head"><h3>🏥 Ärztliche Vorgaben & Befunde</h3><button type="button" class="btn small" data-bp-set>⚙️ Einstellungen</button></div>
      ${st.doctorNotes ? `<p class="bp-notes">${esc(st.doctorNotes)}</p>` : `<p class="hint">Noch nichts eingetragen. Ärztliche Vorgaben haben immer Vorrang vor allem, was die App anzeigt.</p>`}
      <details class="bp-unknown"><summary>Noch offen bzw. unbekannt (bitte nicht als unauffällig werten)</summary><ul>${BP_UNKNOWN.map((u) => `<li>${esc(u)}</li>`).join('')}</ul><p class="hint">Sobald etwas bekannt ist, unter ⚙️ bei „Ärztliche Vorgaben & Befunde“ eintragen.</p></details>
      <p class="bp-due">👶 Juna Malou · Termin ${esc(due)} · ${esc(bpSswText(Date.now()))}${toDue > 0 ? ` · noch ${toDue} Tage` : ''}</p>
    </section>

    <section class="bp-sec">
      <div class="bp-sec-head"><h3>📈 Verlauf</h3>
        <div class="bp-range" role="group" aria-label="Zeitraum">${[[1, 'Heute'], [7, '7 Tage'], [30, '30 Tage'], [0, 'Alles']].map(([d, t]) => `<button type="button" data-range="${d}" class="${bpState.range === d ? 'on' : ''}">${t}</button>`).join('')}</div>
      </div>
      ${bpChartSvg(list)}
      ${s ? `<div class="bp-stats">
        ${stat('Höchster oberer Wert', `<span class="bp-t bp-l${bpLevelOf(bpMax(s.maxS).sys, 0)}">${bpMax(s.maxS).sys}</span>`, `${esc(bpDate(s.maxS.at))} ${bpTime(s.maxS.at)}`)}
        ${stat('Höchster unterer Wert', `<span class="bp-t bp-l${bpLevelOf(0, bpMax(s.maxD).dia)}">${bpMax(s.maxD).dia}</span>`, `${esc(bpDate(s.maxD.at))} ${bpTime(s.maxD.at)}`)}
        ${stat('Durchschnitt', `${s.avgS}/${s.avgD}`, 'nur zur Orientierung')}
        ${stat('Puls Ø', s.pulse ?? '–')}
        ${stat('Messungen', s.n, s.due ? `geplant erledigt: ${s.done}/${s.due}` : '')}
        ${stat('Mit Warnzeichen', s.warn, '', s.warn ? 'warn' : '')}
        ${s.weight ? stat('Gewicht', `${String(s.weight.last).replace('.', ',')} kg`, s.weight.first !== s.weight.last ? `${s.weight.last >= s.weight.first ? '+' : ''}${String(Math.round((s.weight.last - s.weight.first) * 10) / 10).replace('.', ',')} kg im Zeitraum` : '') : ''}
      </div>
      <div class="bp-dist">${s.counts.map((c, i) => c ? `<span class="bp-l${i}" style="flex:${c}" title="${esc(BP_LEVELS[i].label)}: ${c}">${c}</span>` : '').join('')}</div>
      <p class="bp-legend">${BP_LEVELS.map((L, i) => `<span class="bp-key bp-l${i}"></span>${esc(L.short)}`).join(' ')}</p>
      <p class="hint">Einzelne hohe Werte zählen immer – sie werden nicht durch den Durchschnitt „ausgeglichen“.</p>` : '<p class="hint">In diesem Zeitraum gibt es noch keine Messungen.</p>'}
    </section>

    ${bpSitCompareHtml(list)}

    <section class="bp-sec">
      <div class="bp-sec-head"><h3>📋 Tagebuch</h3><button type="button" class="btn small" data-bp-export>📤 Für Arzttermin</button></div>
      ${groups.length ? groups.map((g) => `<div class="bp-daygroup"><div class="bp-dayhead">${esc(bpDate(g.k))} <span>${esc(bpSswText(g.k))}</span></div>
        ${g.items.map((r) => { const lv = bpLevel(r), w = bpWarnings(r); return `<button type="button" class="bp-entry bp-l${lv}" data-bp-id="${r.id}">
          <span class="bp-e-time">${bpTime(r.at)}<small>${r.slotAt ? 'geplant' : 'extra'}</small></span>
          <span class="bp-e-vals"><b>${esc(bpVal(r))}</b><small>${r.m.map((x) => x[2]).filter(Boolean).length ? 'Puls ' + r.m.map((x) => x[2]).filter(Boolean).join(' · ') : ''}${r.weight != null ? ` · ${String(r.weight).replace('.', ',')} kg` : ''}</small></span>
          <span class="bp-e-lv">${BP_LEVELS[lv].ico}${w.length ? ' ⚠️' : ''}</span>
          ${bpSitText(r) ? `<span class="bp-e-sit">📝 ${esc(bpSitText(r))}</span>` : ''}</button>`; }).join('')}</div>`).join('') : '<p class="hint">Noch keine Einträge.</p>'}
      <p class="hint">Alle Messungen bleiben gespeichert und können jederzeit für Arzttermine angezeigt oder exportiert werden.</p>
    </section>

    <section class="bp-sec">
      <div class="bp-sec-head"><h3>ℹ️ Richtig messen & Grenzwerte</h3></div>
      <ul class="bp-howto small">${BP_HOWTO.map(([i, t]) => `<li><span>${i}</span><p>${t}</p></li>`).join('')}</ul>
      <div class="bp-levels">${BP_LEVELS.map((L, i) => `<div class="bp-lvrow bp-l${i}"><b>${L.ico} ${esc(L.short)}</b><span>${esc(L.label)}</span></div>`).join('')}</div>
      <p class="hint">Oberer und unterer Wert werden getrennt betrachtet – es reicht, wenn einer der beiden die Grenze erreicht. Warnzeichen (Kopfschmerzen, Sehstörungen, Oberbauchschmerzen, auffällige Wassereinlagerungen, neue Übelkeit, Atemnot, weniger Kindsbewegungen) können auch bei unauffälligem Blutdruck wichtig sein.</p>
    </section>
  </div>`;
  bindBpCard(view);
  view.querySelector('[data-bp-back]').onclick = () => setTab('start');
  view.querySelector('[data-bp-set]').onclick = openBpSettings;
  view.querySelector('[data-bp-export]').onclick = openBpExport;
  view.querySelectorAll('[data-range]').forEach((b) => { b.onclick = () => { bpState.range = Number(b.dataset.range); render(); }; });
  view.querySelectorAll('[data-bp-id]').forEach((b) => {
    b.onclick = () => { const r = state.bp.readings.find((x) => String(x.id) === b.dataset.bpId); if (r) openBpReading(r); };
  });
}

/* --- Einstellungen --- */
function openBpSettings() {
  const st = state.bp.settings;
  const members = state.users || [];
  let times = st.times.slice();
  const timesHtml = () => times.map((t, i) => `<span class="bp-time"><input type="time" value="${t}" data-ti="${i}"><button type="button" class="icon-btn" data-trm="${i}" aria-label="Uhrzeit entfernen">✕</button></span>`).join('');
  openModal(`<div class="modal-head"><h2>⚙️ Blutdruck</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="form">
      <label class="bp-check"><input type="checkbox" id="bps-active"${st.active ? ' checked' : ''}><span><b>Erinnerungen aktiv</b> – ausschalten z. B. während eines Klinikaufenthalts</span></label>
      <div class="field"><span>Messzeiten</span><div class="bp-times" id="bps-times">${timesHtml()}</div><button type="button" class="btn small" id="bps-add">＋ Uhrzeit</button></div>
      <label class="field"><span>Erinnerung vorher</span><select id="bps-lead">${[5, 10, 15].map((m) => `<option value="${m}"${st.leadMin === m ? ' selected' : ''}>${m} Minuten vorher</option>`).join('')}</select></label>
      <fieldset class="field bp-fs"><legend>Erinnerungen bekommen</legend>
        ${members.map((u) => `<label class="bp-check"><input type="checkbox" value="${u.id}" data-notify${!st.notify || st.notify.includes(u.id) ? ' checked' : ''}><span>${esc(u.firstName)} <small class="bp-pstat" data-pstat="${u.id}">prüfe Geräte …</small></span></label>`).join('')}
        <div class="bp-pushtools">
          ${bpPushProblem() ? `<button type="button" class="btn small" id="bps-enable">🔔 Auf diesem Gerät aktivieren</button>` : '<span class="hint">✅ Dieses Gerät ist angemeldet.</span>'}
          <button type="button" class="btn small" id="bps-test">📨 Test-Benachrichtigung senden</button>
        </div>
        <p class="hint" id="bps-testres">Jedes Handy muss die App vom Home-Bildschirm öffnen und Mitteilungen erlauben. Der Test zeigt, wer wirklich erreicht wird.</p></fieldset>
      <label class="field"><span>Errechneter Geburtstermin</span><input type="date" id="bps-due" value="${esc(st.dueDate)}"></label>
      <label class="field"><span>Telefon Klinik / Kreißsaal</span><input type="tel" id="bps-phone" maxlength="40" value="${esc(st.clinicPhone)}" placeholder="für den Anruf-Knopf"></label>
      <label class="field"><span>Medikamente (Vorschlag beim Messen)</span><input type="text" id="bps-meds" maxlength="500" value="${esc(st.meds)}" placeholder="nur nach ärztlicher Verordnung"></label>
      <label class="field"><span>Ärztliche Vorgaben & Befunde</span><textarea id="bps-notes" maxlength="3000" placeholder="z. B. Blutwerte vom …, Urin, Kontrolltermine, Medikation, Präeklampsie ausgeschlossen ja/nein">${esc(st.doctorNotes)}</textarea></label>
    </div>
    <div class="modal-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="button" class="btn primary" id="bps-save">Speichern</button></div>`, {
    onMount(modal, close) {
      const showStatus = async () => {
        try {
          const rows = must(await sb.rpc('bp_push_status'));
          modal.querySelectorAll('[data-pstat]').forEach((el) => {
            const r = rows.find((x) => x.user_id === el.dataset.pstat);
            el.className = `bp-pstat ${r && r.devices && r.consent ? 'ok' : 'bad'}`;
            el.textContent = !r || !r.consent ? '⚠️ Datenschutz noch nicht bestätigt – App öffnen'
              : r.devices ? `📲 ${r.devices} ${r.devices === 1 ? 'Gerät' : 'Geräte'} angemeldet` : '⚠️ kein Gerät angemeldet';
          });
        } catch { modal.querySelectorAll('[data-pstat]').forEach((el) => { el.textContent = ''; }); }
      };
      showStatus();
      const en = $('#bps-enable', modal);
      if (en) en.onclick = async () => { await enablePush(); showStatus(); if (!bpPushProblem()) en.replaceWith(Object.assign(document.createElement('span'), { className: 'hint', textContent: '✅ Dieses Gerät ist angemeldet.' })); };
      $('#bps-test', modal).onclick = async (e) => {
        const b = e.currentTarget; b.disabled = true;
        const out = $('#bps-testres', modal);
        out.textContent = 'Sende …';
        try {
          if (pushSupported && Notification.permission === 'granted') await syncPushSubscription();
          const { results } = must(await sb.functions.invoke('push', { body: { action: 'bpTest' } }));
          out.innerHTML = Object.entries(results).map(([id, r]) => {
            const n = nameOf(id);
            return r.sent ? `✅ ${esc(n)}: an ${r.sent} ${r.sent === 1 ? 'Gerät' : 'Geräte'} geschickt`
              : r.removed ? `⚠️ ${esc(n)}: Anmeldung war abgelaufen – App einmal öffnen, dann erneut testen`
                : r.failed ? `⚠️ ${esc(n)}: Zustellung fehlgeschlagen – später erneut testen`
                  : `⚠️ ${esc(n)}: kein Gerät angemeldet – App vom Home-Bildschirm öffnen und Mitteilungen erlauben`;
          }).join('<br>') || 'Niemand ausgewählt.';
          showStatus();
        } catch (ex) { out.textContent = ex.message; }
        b.disabled = false;
      };
      const tbox = $('#bps-times', modal);
      const sync = () => { times = [...tbox.querySelectorAll('[data-ti]')].map((x) => x.value).filter(Boolean); };
      const redraw = () => {
        tbox.innerHTML = timesHtml();
        tbox.querySelectorAll('[data-trm]').forEach((b) => { b.onclick = () => { sync(); if (times.length <= 1) { toast('Mindestens eine Messzeit.'); return; } times.splice(Number(b.dataset.trm), 1); redraw(); }; });
      };
      redraw();
      $('#bps-add', modal).onclick = () => { sync(); if (times.length >= 8) return; times.push('12:00'); redraw(); };
      $('#bps-save', modal).onclick = async () => {
        sync();
        const uniq = [...new Set(times)].sort();
        const notify = [...modal.querySelectorAll('[data-notify]')].filter((x) => x.checked).map((x) => x.value);
        const row = {
          active: $('#bps-active', modal).checked, times: uniq, lead_min: Number($('#bps-lead', modal).value),
          notify: notify.length === members.length ? null : notify,
          due_date: $('#bps-due', modal).value || BP_DEFAULT.dueDate, clinic_phone: $('#bps-phone', modal).value.trim() || null,
          meds: $('#bps-meds', modal).value.trim() || null, doctor_notes: $('#bps-notes', modal).value.trim() || null,
          person: st.person, updated_at: new Date().toISOString(),
        };
        if (!uniq.length) { toast('Mindestens eine Messzeit.'); return; }
        try {
          const saved = must(await sb.from('bp_settings').upsert(row, { onConflict: 'family_id' }).select().single());
          state.bp.settings = mapBpSettings(saved);
          close(); toast('Gespeichert.'); render();
        } catch (e) { toast(e.message); }
      };
    },
  });
}

/* --- Export für Arzttermine --- */
function bpCsv(list) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Datum', 'Uhrzeit', 'SSW', 'Art', 'Sys 1', 'Dia 1', 'Puls 1', 'Sys 2', 'Dia 2', 'Puls 2', 'Einordnung', 'Warnzeichen', 'Wassereinlagerungen', 'Kindsbewegungen', 'Gewicht kg', 'Medikamente', 'Situation', 'Notiz'];
  const rows = list.slice().sort((a, b) => a.at - b.at).map((r) => {
    const [a, b] = r.m;
    return [new Date(r.at).toLocaleDateString('de-DE'), bpTime(r.at), bpSswText(r.at).replace('SSW ', ''), r.slotAt ? `geplant ${bpTime(r.slotAt)}` : 'außerplanmäßig',
      a[0], a[1], a[2] ?? '', b ? b[0] : '', b ? b[1] : '', b ? b[2] ?? '' : '', BP_LEVELS[bpLevel(r)].label, bpWarnings(r).join(', '),
      r.edema ? BP_EDEMA[r.edema] : '', r.movements ? BP_MOVES[r.movements] : '', r.weight != null ? String(r.weight).replace('.', ',') : '', r.meds, r.situation.map((k) => bpSitOf(k)[2]).join(', '), r.note].map(q).join(';');
  });
  return '﻿' + [head.map(q).join(';'), ...rows].join('\r\n');
}
function bpReport(list) {
  const st = state.bp.settings;
  const s = bpStats(list);
  const lines = [`Blutdruck-Protokoll – Stand ${new Date().toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`,
    `Errechneter Termin: ${st.dueDate.split('-').reverse().join('.')} · aktuell ${bpSswText(Date.now())}`,
    'Diagnose: Schwangerschaftsinduzierte Hypertonie (SIH), festgestellt am 10.12.2026 (26+4 SSW)', ''];
  if (s) {
    lines.push(`Messungen: ${s.n}${s.due ? ` (geplant erledigt ${s.done}/${s.due})` : ''}`,
      `Höchstwert oben: ${bpMax(s.maxS).sys} (${bpDate(s.maxS.at)} ${bpTime(s.maxS.at)}) · unten: ${bpMax(s.maxD).dia} (${bpDate(s.maxD.at)} ${bpTime(s.maxD.at)})`,
      `Durchschnitt: ${s.avgS}/${s.avgD}${s.pulse ? ` · Puls Ø ${s.pulse}` : ''}`,
      `Einordnung: ${BP_LEVELS.map((L, i) => `${L.short}: ${s.counts[i]}`).join(' · ')}`, `Einträge mit Warnzeichen: ${s.warn}`);
    const sits = BP_SITUATIONS.map(([k, , t]) => [t, list.filter((r) => r.situation.includes(k))]).filter(([, l]) => l.length);
    if (sits.length) lines.push('Nach Situation (Höchstwert):', ...sits.map(([t, l]) => `  ${t}: ${l.length}× · max ${Math.max(...l.map((r) => bpMax(r).sys))}/${Math.max(...l.map((r) => bpMax(r).dia))}`));
    lines.push('');
  }
  let day = null;
  list.slice().sort((a, b) => a.at - b.at).forEach((r) => {
    const k = new Date(r.at).toLocaleDateString('de-DE');
    if (k !== day) { day = k; lines.push(`${bpDate(r.at)} (${bpSswText(r.at)})`); }
    const w = bpWarnings(r);
    lines.push(`  ${bpTime(r.at)} ${bpVal(r)}${r.m.some((x) => x[2]) ? ` P ${r.m.map((x) => x[2] || '–').join('/')}` : ''} – ${BP_LEVELS[bpLevel(r)].label}${r.slotAt ? '' : ' (extra)'}${w.length ? ` – ⚠️ ${w.join(', ')}` : ''}${r.weight != null ? ` – ${r.weight} kg` : ''}${r.meds ? ` – Med.: ${r.meds}` : ''}${r.situation.length || r.note ? ` – Situation: ${[...r.situation.map((k) => bpSitOf(k)[2]), ...(r.note ? [r.note] : [])].join(', ')}` : ''}`);
  });
  if (st.doctorNotes) lines.push('', 'Ärztliche Vorgaben & Befunde:', st.doctorNotes);
  lines.push('', 'Hinweis: Selbst gemessene Werte (Oberarm, Heimgerät). Dokumentation, keine Diagnose.');
  return lines.join('\n');
}
/* --- PDF für den Arzttermin (bewusst schlank: Uhrzeit, Blutdruck, Tätigkeit) --- */
let bpPdfLib = null;
function bpLoadPdf() {
  if (!bpPdfLib) {
    bpPdfLib = new Promise((res, rej) => {
      if (window.jspdf) { res(window.jspdf); return; }
      const sc = document.createElement('script');
      sc.src = 'vendor/jspdf.umd.min.js';
      sc.onload = () => (window.jspdf ? res(window.jspdf) : rej(Error('PDF-Modul fehlt')));
      sc.onerror = () => { bpPdfLib = null; rej(Error('PDF-Modul konnte nicht geladen werden – bitte Internet prüfen.')); };
      document.head.append(sc);
    });
  }
  return bpPdfLib;
}
// Standard-PDF-Schrift kann nur Latin-1: Anführungszeichen & Striche ersetzen, Emojis entfernen
const bpPdfTxt = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[„“”]/g, '"').replace(/[‚‘’]/g, "'").replace(/…/g, '...')
  .replace(/[^\x20-\x7e\xa0-\xff]/gu, '').replace(/\s+/g, ' ').trim();
function bpPdf(jspdf, list) {
  const doc = new jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  const M = 15, PW = 210, PH = 297, W = PW - 2 * M;
  const COL = [[58, 166, 85], [224, 177, 0], [239, 125, 16], [214, 47, 47]];
  const BG = [[234, 246, 237], [252, 246, 222], [253, 238, 224], [251, 229, 229]];
  const cols = [{ t: 'Datum', w: 24 }, { t: 'Uhrzeit', w: 16 }, { t: 'Blutdruck', w: 40 }, { t: 'Tätigkeit / Situation', w: W - 80 }];
  const rows = list.slice().sort((a, b) => (a.at - b.at) || (a.id - b.id));
  const dstr = (ms) => new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  let y = M;
  const head = () => {
    doc.setFillColor(214, 47, 47); doc.rect(0, 0, PW, 3, 'F');
    doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
    doc.text('Blutdruck-Protokoll - Janina Wunder', M, M + 2);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(100);
    const span = rows.length ? `${dstr(rows[0].at)} - ${dstr(rows[rows.length - 1].at)}` : 'keine Messungen';
    doc.text(bpPdfTxt(`Zeitraum ${span} · ${rows.length} Messung${rows.length === 1 ? '' : 'en'} · erstellt am ${dstr(Date.now())}`), M, M + 7.5);
    y = M + 13;
    doc.setFillColor(240, 240, 240); doc.rect(M, y, W, 7, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(60);
    let x = M; cols.forEach((c) => { doc.text(bpPdfTxt(c.t), x + 2, y + 4.8); x += c.w; });
    y += 7;
  };
  const foot = () => {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      let x = M; const fy = PH - 10;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90);
      BP_LEVELS.forEach((L, j) => {
        doc.setFillColor(...COL[j]); doc.rect(x, fy - 2.4, 3, 3, 'F');
        const t = bpPdfTxt(L.short); doc.text(t, x + 4.2, fy); x += 4.2 + doc.getTextWidth(t) + 5;
      });
      doc.text(`Seite ${i}/${n}`, PW - M, fy, { align: 'right' });
      doc.text('Selbst gemessen (Oberarm, Heimgerät). Farbe = höchster Einzelwert der Messung. Dokumentation, keine Diagnose.', M, fy + 4);
    }
  };
  head();
  if (!rows.length) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(80);
    doc.text('In diesem Zeitraum wurden keine Messungen eingetragen.', M, y + 8);
  }
  let lastDay = null;
  doc.setLineWidth(0.2);
  rows.forEach((r) => {
    const lv = bpLevel(r);
    const sit = bpPdfTxt([...r.situation.map((k) => bpSitOf(k)[2]), ...(r.note ? [r.note] : [])].join(', ')) || '-';
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
    const lines = doc.splitTextToSize(sit, cols[3].w - 4);
    const bp = r.m.map(([a, b]) => `${a}/${b}`).join('  ·  ');
    const h = Math.max(7, lines.length * 4.2 + 2.8);
    if (y + h > PH - 18) { doc.addPage(); head(); lastDay = null; }
    const day = bpDay(r.at).getTime();
    if (day !== lastDay && lastDay !== null) { doc.setDrawColor(150); doc.line(M, y, M + W, y); }
    doc.setFillColor(...BG[lv]); doc.rect(M + 40, y, cols[2].w, h, 'F');
    doc.setFillColor(...COL[lv]); doc.rect(M + 40, y, 1.6, h, 'F');
    doc.setTextColor(20);
    if (day !== lastDay) { doc.setFont('helvetica', 'bold'); doc.text(dstr(r.at), M + 2, y + 4.8); }
    doc.setFont('helvetica', 'normal'); doc.text(bpTime(r.at), M + 26, y + 4.8);
    doc.setFont('helvetica', 'bold'); doc.text(bpPdfTxt(bp), M + 43.5, y + 4.8);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(40); doc.text(lines, M + 82, y + 4.8);
    doc.setDrawColor(225); doc.line(M + 24, y + h, M + W, y + h);
    lastDay = day; y += h;
  });
  foot();
  return doc.output('blob');
}

function openBpExport() {
  let days = 0;
  openModal(`<div class="modal-head"><h2>📤 Für den Arzttermin</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <p class="hint">Als PDF für die Praxis – oder als Text bzw. Tabelle (CSV für Excel).</p>
    <div class="bp-range" role="group">${[[7, '7 Tage'], [14, '14 Tage'], [30, '30 Tage'], [0, 'Alles']].map(([d, t]) => `<button type="button" data-xr="${d}" class="${d === days ? 'on' : ''}">${t}</button>`).join('')}</div>
    <pre class="bp-report" id="bp-report"></pre>
    <div class="modal-actions"><button type="button" class="btn" id="bp-csv">📊 CSV</button><button type="button" class="btn" id="bp-share">📤 Text</button><button type="button" class="btn primary" id="bp-pdf">📄 PDF</button></div>
    <p class="hint">Die PDF enthält nur Datum, Uhrzeit, Blutdruck (farbig nach Einordnung) und Tätigkeit.</p>`, {
    cls: 'bp-modal',
    onMount(modal) {
      bpLoadPdf().catch(() => {}); // vorab laden, damit „Teilen“ direkt auf den Tipp folgt (iPhone)
      $('#bp-pdf', modal).onclick = async (e) => {
        const btn = e.currentTarget; btn.disabled = true;
        try {
          const lib = await bpLoadPdf();
          const name = `Blutdruck-Protokoll-${new Date().toISOString().slice(0, 10)}.pdf`;
          const file = new File([bpPdf(lib, bpRangeReadings(days))], name, { type: 'application/pdf' });
          let shared = false;
          if (navigator.canShare?.({ files: [file] })) {
            try { await navigator.share({ files: [file], title: 'Blutdruck-Protokoll' }); shared = true; } catch (err) { shared = err?.name === 'AbortError'; }
          }
          if (!shared) {
            const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.target = '_blank'; a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          }
        } catch (err) { toast(err.message); }
        btn.disabled = false;
      };
      const upd = () => {
        $('#bp-report', modal).textContent = bpReport(bpRangeReadings(days));
        modal.querySelectorAll('[data-xr]').forEach((b) => b.classList.toggle('on', Number(b.dataset.xr) === days));
      };
      modal.querySelectorAll('[data-xr]').forEach((b) => { b.onclick = () => { days = Number(b.dataset.xr); upd(); }; });
      upd();
      $('#bp-share', modal).onclick = async () => {
        const text = bpReport(bpRangeReadings(days));
        try {
          if (navigator.share) await navigator.share({ title: 'Blutdruck-Protokoll', text });
          else { await navigator.clipboard.writeText(text); toast('Text kopiert.'); }
        } catch { /* abgebrochen */ }
      };
      $('#bp-csv', modal).onclick = async () => {
        const name = `blutdruck-${new Date().toISOString().slice(0, 10)}.csv`;
        const file = new File([bpCsv(bpRangeReadings(days))], name, { type: 'text/csv' });
        try {
          if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Blutdruck-Protokoll' }); return; }
        } catch { return; }
        const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      };
    },
  });
}

/* -------------------------------------------------------------------------
 * Rendering & Navigation
 * ---------------------------------------------------------------------- */

function render() {
  const view = $('#view');
  $('#tab-title').textContent = TABS[state.tab];
  $('#tab-title').classList.toggle('long', TABS[state.tab].length > 12);
  document.body.classList.toggle('on-schande', state.tab === 'schande'); // Gericht-Look: Papier, Serifenschrift // lange Titel etwas kleiner statt abgeschnitten
  document.title = state.tab === 'start' ? 'Familie' : `${TABS[state.tab]} · Familie`;
  document.querySelectorAll('.tabbar [data-tab]').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('#fab').hidden = !((state.tab === 'start' || state.tab === 'notizen') && state.me);
  $('#fab').setAttribute('aria-label', state.tab === 'notizen' ? 'Neue Notiz' : 'Neue Nachricht');

  if (!configured) {
    view.innerHTML = `<div class="empty"><div class="big">🛠️</div><h2>Noch nicht eingerichtet</h2><p>In <code>config.js</code> fehlen die Supabase-Zugangsdaten. Siehe Anleitung in der README.</p></div>`;
    return;
  }

  syncMapNav();
  if (state.tab === 'karte' && !mapEnabled() && state.featuresLoaded) state.tab = 'einstellungen';
  syncLocWatch();
  switch (state.tab) {
    case 'karte': return renderMap(view);
    case 'blutdruck': return renderBp(view);
    case 'start': return renderAustausch(view);
    case 'einstellungen': return renderSettings(view);
    case 'notizen': return renderNotes(view);
    case 'kalender': return renderCalendar(view);
    case 'schande': return renderBoard(view);
    case 'team': return renderTeam(view);
  }
}

function setTab(tab) {
  tab = TAB_ALIASES[tab] || tab;
  if (!TABS[tab]) return;
  state.tab = tab;
  const url = new URL(location.href);
  url.searchParams.set('tab', tab);
  url.searchParams.delete('msg');
  url.searchParams.delete('note');
  url.searchParams.delete('event');
  url.searchParams.delete('code');
  history.replaceState(null, '', url);
  render();
  window.scrollTo(0, 0);
  // kurzer Bildwechsel wie beim Szenenwechsel im Spiel
  const v = $('#view');
  v.classList.remove('scene-in');
  void v.offsetWidth;
  v.classList.add('scene-in');
}

/* -------------------------------------------------------------------------
 * Daten laden & Live-Updates
 * ---------------------------------------------------------------------- */

async function loadFamilyTeam() {
  const [extras, pets] = await Promise.all([sb.rpc('get_family_team').then(must), sb.from('pets').select('*').order('name').then(must)]);
  state.teamPokemon = pets.map(mapPet);
  state.teamEgg = extras?.egg || null;
  state.familyFeatures = extras?.features || {};
  state.featuresLoaded = true;
  syncMapNav();
}

async function loadUsers() {
  state.users = must(await sb.from('profiles').select('*')).map(mapProfile);
  const me = state.me && userById(state.me.id);
  if (me) state.me = me;
}

// Auch ältere Handbucheinträge und verlinkte Infos über das API-Zeilenlimit hinaus laden.
async function loadMessageRows() {
  const messages = [];
  const pageSize = 500;
  let afterId;
  while (true) {
    let query = sb.from('messages').select('*').order('id').limit(pageSize);
    if (afterId) query = query.gt('id', afterId);
    const rows = must(await query);
    messages.push(...rows.map(mapMessage));
    if (rows.length < pageSize) break;
    afterId = rows[rows.length - 1].id;
  }
  return messages.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

async function loadMessages() {
  const [msgs, resps, comments] = await Promise.all([
    loadMessageRows(),
    sb.from('message_responses').select('*'),
    sb.from('message_comments').select('*').order('created_at', { ascending: true }),
  ]);
  state.messages = msgs;
  refreshHandbook();
  state.responses = new Map();
  for (const r of must(resps)) setResponse(r);
  state.comments = new Map();
  for (const c of must(comments)) addComment(mapComment(c));
  // Gelesene/ausgeblendete Infos (eigene Zeilen)
  const reads = await sb.from('message_reads').select('*');
  state.reads = new Map((reads.error ? [] : reads.data).map((r) => [r.message_id, { readAt: r.read_at, hidden: r.hidden }]));
}

async function loadBoard() {
  const [strikes, rules, fines] = await Promise.all([
    sb.from('strikes').select('*').order('created_at', { ascending: false }),
    sb.from('strike_rules').select('*').order('created_at', { ascending: true }),
    sb.from('fines').select('*').order('created_at', { ascending: false }),
  ]);
  state.strikes = must(strikes).map(mapStrike);
  state.rules = must(rules).map(mapRule);
  state.fines = must(fines).map(mapFine);
  state.boardLoaded = true;
}

async function loadFamilyCode() {
  state.familyCode = must(await sb.rpc('get_family_code'));
}

async function refreshAll() {
  try {
    await Promise.all([loadUsers(), loadFamilyTeam(), loadMessages(), loadBoard(), loadNotes(), loadEvents()]);
    renderProfileButton();
    render();
    checkVerdicts();
    syncDiaryButton();
  } catch (e) {
    toast(e.message);
  }
}

// Termine neu laden (gebündelt, falls mehrere Änderungen gleichzeitig kommen)
let eventsReload = null;
function refreshEvents() {
  clearTimeout(eventsReload);
  eventsReload = setTimeout(async () => {
    await loadEvents().catch(() => {});
    if ((state.tab === 'kalender' || state.tab === 'start') && !document.querySelector('.modal-backdrop:not(.bd-ev-modal)')) render();
    document.querySelectorAll('.modal.ev-modal').forEach((m) => m.dispatchEvent(new Event('event-remote')));
  }, 250);
}

let familyRefreshTimer;
function refreshAfterDeletion() {
  clearTimeout(familyRefreshTimer);
  familyRefreshTimer = setTimeout(async () => {
    await refreshAll();
    refreshMessageDetail();
    document.querySelectorAll('.modal.ev-modal').forEach((m) => m.dispatchEvent(new Event('event-remote')));
    document.querySelector('.modal.note-modal')?.dispatchEvent(new Event('note-remote'));
  }, 150);
}

let channel;
function startRealtime() {
  if (channel) return;
  channel = sb
    .channel('familie')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'family_refresh' }, refreshAfterDeletion)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, ({ new: row }) => {
      const m = mapMessage(row);
      const known = state.messages.some((x) => x.id === m.id);
      upsertMessage(m);
      const author = userById(m.authorId);
      if (!known && !m.inHandbook && state.me && m.authorId !== state.me.id && document.visibilityState === 'visible') {
        if (!pushActive()) showBanner({ title: `${urgencyLabel(m.urgency)}: ${m.title}`, body: author ? fullName(author) : '', tag: m.id, urgency: m.urgency, url: `?tab=start&msg=${m.id}` });
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, ({ new: row }) => {
      const before = state.messages.find((x) => x.id === row.id);
      const m = mapMessage(row);
      upsertMessage(m);
      if (before && !before.doneBy && m.doneBy && state.me && m.authorId === state.me.id) {
        const who = userById(m.doneBy);
        if (!pushActive()) showBanner({ title: `Erledigt: ${m.title}`, body: `${who ? who.firstName : 'Jemand'} hat die Aufgabe als erledigt markiert.`, tag: `done-${m.id}`, urgency: 'info', url: `?tab=start&msg=${m.id}` });
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_responses' }, ({ new: row }) => {
      setResponse(row);
      rerenderMessage(row.message_id);
      const m = state.messages.find((x) => x.id === row.message_id);
      if (m && state.me && m.authorId === state.me.id && row.user_id !== state.me.id && document.visibilityState === 'visible') {
        const u = userById(row.user_id);
        if (!pushActive()) showBanner({ title: `Antwort: ${m.title}`, body: `${u ? u.firstName : 'Jemand'}: ${row.option}`, tag: `resp-${m.id}-${row.user_id}`, urgency: 'info', url: `?tab=start&msg=${m.id}` });
      }
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_comments' }, ({ new: row }) => {
      addComment(mapComment(row));
      rerenderMessage(row.message_id);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, async () => {
      await loadUsers().catch(() => {});
      renderProfileButton();
      if (state.tab === 'team' || state.tab === 'start' || state.tab === 'schande') render();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'strikes' }, ({ new: row }) => {
      upsertBy(state.strikes, mapStrike(row), true);
      if (state.tab === 'schande') render();
      checkVerdicts();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, () => refreshEvents())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_invites' }, () => refreshEvents())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_comments' }, () => refreshEvents())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_done' }, () => refreshEvents())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_note_checks' }, () => refreshEvents())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notes' }, async () => {
      await loadNotes().catch(() => {});
      const ed = document.querySelector('.modal.note-modal');
      if (ed) ed.dispatchEvent(new Event('note-remote'));
      else if (state.tab === 'notizen') render();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_locations' }, async () => {
      if (!state.mapLoaded) return;
      const { data } = await sb.from('user_locations').select('*');
      if (data) { state.locations = data; drawMapMarkers(); }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'family_reunion' }, async () => {
      if (!state.mapLoaded) return;
      await loadMapData().catch(() => {});
      if (state.tab === 'karte' || state.tab === 'start') render();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bp_readings' }, () => bpRemoteChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bp_settings' }, () => bpRemoteChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'strike_rules' }, ({ new: row }) => {
      upsertBy(state.rules, mapRule(row));
      if (state.tab === 'schande') render();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'fines' }, ({ new: row }) => {
      upsertBy(state.fines, mapFine(row), true);
      if (state.tab === 'schande') render();
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') refreshAll();
    });
}

// Countdown-Anzeigen aktualisieren & abgelaufene Nachrichten lokal ausblenden
// Nur Zeitangaben aktualisieren statt alles neu zu zeichnen – sonst springen die Aufgaben
setInterval(() => {
  if (!state.me || (state.tab !== 'start' && state.tab !== 'notizen')) return;
  const expired = state.messages.some((m) => m.deleteAt && Date.parse(m.deleteAt) <= Date.now() && document.getElementById(`msg-${m.id}`));
  if (expired && !$('.modal-backdrop')) { render(); return; }
  document.querySelectorAll('#view [data-rel]').forEach((el) => {
    const t = relative(el.dataset.rel);
    if (el.textContent !== t) el.textContent = t;
  });
  document.querySelectorAll('#view [data-left-short]').forEach((el) => {
    const t = timeLeftShort(el.dataset.leftShort);
    if (el.textContent !== t) el.textContent = t;
  });
  document.querySelectorAll('#view [data-left]').forEach((el) => {
    const t = timeLeft(el.dataset.left);
    if (el.textContent !== t) el.textContent = t;
  });
  // Rutscht etwas in „Läuft aus“ (oder wieder heraus) → neu zeichnen
  if (state.tab === 'start') {
    const sig = expirySignature();
    if (sig !== lastExpirySig) { lastExpirySig = sig; if (!$('.modal-backdrop')) render(); }
  }
}, 30_000);
let lastExpirySig = '';
function expirySignature() {
  const ids = state.messages.filter((m) => expiryOf(m)).map((m) => m.id);
  for (const x of startEventItems()) if (todoExpiry(x.ev)) ids.push(`${x.ev.id}|${x.ev.occ}`);
  return ids.sort().join(',');
}

// iOS beendet Verbindungen im Hintergrund – beim Zurückkehren neu laden
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { stopLocWatch(); if (state.me) markActive(); return; }
  pollForUpdate();
  syncLocWatch();
  if (state.me) {
    sb.rpc('has_privacy_consent').then(({ data, error }) => {
      if (error || !data) { location.reload(); return; }
      markReturn(); refreshAll();
    });
  }
});

/* -------------------------------------------------------------------------
 * Start
 * ---------------------------------------------------------------------- */

async function startApp() {
  markReturn();
  const upd = lsGet('familie.justUpdated', 0);
  if (upd) {
    lsSet('familie.justUpdated', 0);
    if (Date.now() - upd < 120000) setTimeout(() => toast('✅ Update installiert – du hast jetzt die neueste Version!', null, { ms: 6000 }), 900);
  }
  renderProfileButton();
  await Promise.all([loadUsers(), loadMessages(), loadFamilyCode(), loadFamilyTeam(), loadBoard(), loadNotes(), loadEvents()]).catch((e) => toast(e.message));
  if (state.openNote) { const id = state.openNote; state.openNote = null; openNoteById(id); }
  if (state.openEvent) {
    const id = state.openEvent; state.openEvent = null;
    openEventById(id, new URLSearchParams(location.search).get('occ'));
  }
  renderProfileButton();
  render();
  if (state.openBpMeasure) { state.openBpMeasure = false; if (bpOn()) bpOpenDue(); }
  checkVerdicts();
  syncDiaryButton();
  if (hsvEnabled()) { state.hsvRequested = true; loadHsv(); }
  startRealtime();
  syncPushSubscription();
  if (!state.me.gender) openEditProfile();
  else setTimeout(async () => {
    await showWhatsNew();
    if (!state.highlight && !document.querySelector('.modal-backdrop')) showUnreadInfos();
    if (lsGet('familie.introSeen', false)) return;
    lsSet('familie.introSeen', true);
    dsSay('', { speaker: 'Prof. Familie', pages: [
      `Hallo ${state.me.firstName}! Willkommen in der Welt der Familie!`,
      'Auf dem DASHBOARD siehst du alles, was heute, morgen und in den nächsten 7 Tagen ansteht – Aufgaben, Infos und Termine.',
      'Mit dem ＋ unten rechts legst du eine Info, eine Aufgabe oder einen Termin an.',
      'Über den X-Knopf erreichst du Team, Notizen, Kalender und das gefürchtete Board der Schande.',
      'Siehst du ein ?, tippe darauf – dann erkläre ich dir, was es damit auf sich hat. Viel Spaß!',
    ] });
  }, 600);
}

/** Aus einer eingebetteten Notiz (Aufgabe/Erinnerung) zur Original-Notiz springen – dort ist Bearbeiten möglich */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-note-jump]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const id = b.dataset.noteJump;
  document.querySelectorAll('#modal-root .modal-backdrop').forEach((x) => x.remove());
  state.msgDetail = null;
  setTab('notizen');
  openNoteById(id);
}, true);

async function init() {
  $('#fab').addEventListener('click', () => (state.tab === 'notizen' ? openNoteEditor() : openCreateMenu()));
  $('#update-btn').addEventListener('click', checkForUpdate);
  $('#diary-btn').addEventListener('click', () => { if (state.me) openDiaryFeed(); });
  setupMenu();
  darkQuery.addEventListener('change', syncThemeToggle);
  syncThemeToggle();
  pollForUpdate();
  setInterval(pollForUpdate, 5 * 60_000);

  const params = new URLSearchParams(location.search);
  const startTab = TAB_ALIASES[params.get('tab')] || params.get('tab');
  if (TABS[startTab]) state.tab = startTab;
  if (params.get('msg')) state.highlight = params.get('msg');
  if (params.get('note')) state.openNote = params.get('note');
  if (params.get('event')) state.openEvent = params.get('event');
  if (params.get('messen')) state.openBpMeasure = true;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('SW-Registrierung fehlgeschlagen', e));
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (!state.me || 'privacyPending' in document.documentElement.dataset) return;
      if (e.data && e.data.type === 'push') { showBanner(e.data.data); return; }
      if (e.data && e.data.type === 'open-message') {
        const id = String(e.data.id || '');
        if (id.startsWith('note-')) { setTab('notizen'); openNoteById(id.slice(5)); return; }
        if (id.startsWith('event-')) {
          const target = new URL(e.data.url || location.href, location.href);
          openEventById(id.slice(6), target.searchParams.get('occ')); return;
        }
        if (/^(strike|board)-/.test(id)) { setTab('schande'); return; }
        state.highlight = id.replace(/^(done|resp|comment|review|start|frist)-/, '').slice(0, 36);
        setTab('start');
      }
    });
  }

  if (!configured) { delete document.documentElement.dataset.privacyPending; render(); return; }

  sb.auth.onAuthStateChange((_event, session) => { state.session = session; });
  await openAccount();
}

async function openAccount() {
  try {
    state.session = must(await sb.auth.getSession()).session;
    if (!state.session || !must(await sb.rpc('has_privacy_consent'))) await privacyGate();
    if (state.session) {
      const row = must(await sb.from('profiles').select('*').eq('id', state.session.user.id).maybeSingle());
      if (row) state.me = mapProfile(row);
    }
  } catch (e) {
    const screen = privacyScreen('<h1>Familienbereich öffnen</h1><p role="status"></p><button class="btn">Erneut versuchen</button>');
    screen.querySelector('[role=status]').textContent = e.message;
    screen.querySelector('button').onclick = () => { screen.querySelector('button').disabled = true; openAccount(); };
    return;
  }
  delete document.documentElement.dataset.privacyPending;
  $('#privacy-screen').replaceChildren();

  if (!state.me) {
    render();
    if (isIos && !isStandalone) openInstallGuide();
    else openSetup();
    return;
  }

  await startApp();
}

init();
