// 캘린더 — 좌측 레일 「캘린더」 화면의 서버 몫. 「내 일정」(회사 폴더에 저장, 기기 사이 동기화)과 연결한 구글 계정의 캘린더를 한 목록으로 준다.
// 요청 원문(2026-12-09)은 PR 본문과 test/calendar-api.test.mjs 머리에 둔다.
//
// 계약(화면 app/c/[ws]/calendar/api.mjs 머리 주석 — 사내 그룹웨어 캘린더의 목록·쓰기와 같은 뜻):
//  - list(from, to) — 한국 날짜 창 [from, to), 최대 400일 → { events, calendars, accounts }. 반복 일정은 원본 한 줄(회차는 화면이 편다),
//    '이번만 수정'한 회차는 parent_id + recur_on을 단 별도 줄. 화면이 펼 수 없는 구글 반복 규칙(COUNT·여러 요일·매년 등)은 그 창의 회차를 구글에서 받아
//    한 건씩 읽기 전용으로 준다.
//  - write { action: save|delete|skip|split, data } — 오류는 calendar_forbidden(403)·calendar_invalid(400)·calendar_not_found(404).
//  - 구글 계정은 메일과 같은 계정 층(google-account.mjs)이고 캘린더 범위(SCOPE.calendar)가 있는 계정만 이 화면에 나온다.
//  - 부하: 화면이 창을 바꿀 때만 list 1회(계정마다 calendarList 1회 — 5분 메모리 캐시 — + 캘린더마다 events.list 1회), 저장·삭제 때만 쓰기. 폴링 없음.
//  - 구글 일정 내용은 저장하지 않는다(볼 때 읽는다). 「내 일정」만 회사 폴더 calendar/events.json에 둔다.
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { googleCaller, googleEndpoint, SCOPE, GoogleError, listGoogleAccounts, startGoogleConnect, ACCOUNT_ID_RE } from './google-account.mjs';
import { mapLimit } from './mail.mjs';

const DAY = 86400e3, KST = 9 * 3600e3;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
const kstStart = (day) => Date.parse(`${day}T00:00:00Z`) - KST;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const iso = (ms) => new Date(ms).toISOString();
const validDay = (d) => DAY_RE.test(String(d ?? '')) && kstDay(kstStart(d)) === d;
export const MAX_WINDOW_DAYS = 400;
export const MAX_EVENTS = 3000;
const DEFAULT_TZ = 'Asia/Seoul';
// 화면 model.mjs RULE과 같다 — 이 모양만 화면이 펼친다
const RULE = /^FREQ=(DAILY|WEEKLY|MONTHLY)(?:;INTERVAL=([1-9]|[1-9][0-9]))?(?:;UNTIL=([0-9]{8}))?$/;
export function parseRule(rrule) {
  const m = RULE.exec(rrule ?? '');
  if (!m) return null;
  return { freq: m[1], interval: Number(m[2] ?? 1), until: m[3] ? `${m[3].slice(0, 4)}-${m[3].slice(4, 6)}-${m[3].slice(6)}` : null };
}
export function ruleString({ freq, interval = 1, until = null }) {
  if (!freq) return null;
  const n = Math.min(99, Math.max(1, Math.floor(Number(interval) || 1)));
  return `FREQ=${freq}${n > 1 ? `;INTERVAL=${n}` : ''}${until ? `;UNTIL=${until.replaceAll('-', '')}` : ''}`;
}

/* ─── 오류 ─── */
export class CalendarError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
const forbidden = () => new CalendarError('calendar_forbidden', 403);
const invalid = () => new CalendarError('calendar_invalid', 400);
const notFound = () => new CalendarError('calendar_not_found', 404);
/** 구글 오류 → 캘린더 계약 오류(만료·요청 제한·범위는 그대로 GoogleError) */
function mapGoogle(e) {
  if (!(e instanceof GoogleError)) return e;
  if (e.code === 'not_found') return notFound();
  if (e.code === 'forbidden') return forbidden();
  if (e.code === 'input') return invalid();
  return e;
}

/* ─── 입력 검사 ─── */
const ID_RE = /^[A-Za-z0-9._~:-]{1,600}$/;
const text = (v, max) => { if (v === undefined || v === null) return ''; if (typeof v !== 'string' || v.length > max) throw invalid(); return v; };
/** 화면이 보낸 일정 행 → 저장값(쓰기 칸만). 틀리면 calendar_invalid */
export function cleanRow(d) {
  if (!d || typeof d !== 'object') throw invalid();
  const id = String(d.id ?? '');
  if (!ID_RE.test(id)) throw invalid();
  const title = text(d.title, 500).trim();
  if (!title) throw invalid();
  const s = Date.parse(d.starts_at), e = Date.parse(d.ends_at);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || e - s > 366 * DAY) throw invalid();
  const rrule = d.rrule === null || d.rrule === undefined || d.rrule === '' ? null : String(d.rrule);
  if (rrule && !parseRule(rrule)) throw invalid();
  const exdates = d.exdates ?? [];
  if (!Array.isArray(exdates) || exdates.length > 1000 || exdates.some((x) => !validDay(x))) throw invalid();
  const parent = d.parent_id ? String(d.parent_id) : null;
  if (parent && !ID_RE.test(parent)) throw invalid();
  const recurOn = d.recur_on ? String(d.recur_on) : null;
  if ((parent && !validDay(recurOn)) || (!parent && recurOn)) throw invalid();
  if (parent && rrule) throw invalid(); // '이번만 수정' 줄은 반복이 없다
  const calendarId = String(d.calendar_id ?? 'local');
  if (!ID_RE.test(calendarId)) throw invalid();
  return {
    id, calendar_id: calendarId, title, note: text(d.note, 20_000), location: text(d.location, 1_000), category: text(d.category, 100),
    all_day: d.all_day === true, starts_at: iso(s), ends_at: iso(e), rrule, exdates: [...new Set(exdates)].sort(), parent_id: parent, recur_on: recurOn,
  };
}

/* ─── 「내 일정」 — 회사 폴더 calendar/events.json ─── */
const localFile = (ws) => join(paths(ws).root, 'calendar', 'events.json');
const lockLocal = (ws, fn) => withLock(`calendar:${ws}`, fn, { file: localFile(ws) });
async function loadLocal(ws) { const s = await readJson(localFile(ws), { events: [] }); if (!Array.isArray(s.events)) s.events = []; return s; }
async function mutateLocal(ws, fn) {
  return lockLocal(ws, async () => { const s = await loadLocal(ws); const out = await fn(s); await writeJsonAtomic(localFile(ws), s); return out; });
}
const LOCAL_CAL = Object.freeze({ id: 'local', name: '', kind: 'local', account: null, color: 0, writable: true });
const localShape = (r) => ({ ...r, calendar_id: 'local', crew: r.crew ?? null, can_edit: true });
/** 창과 겹치는 내 일정 — 반복 원본은 UNTIL 전이면 모두(회차는 화면이 편다) */
function localInWindow(rows, lo, hi) {
  return rows.filter((r) => {
    const s = Date.parse(r.starts_at), e = Date.parse(r.ends_at);
    if (!(s < hi)) return false;
    if (!r.rrule) return e > lo;
    const until = parseRule(r.rrule)?.until;
    return !until || kstStart(addDays(until, 1)) + (e - s) > lo;
  });
}
function localWrite(s, action, d) {
  const rows = s.events;
  const find = (id) => rows.find((r) => r.id === id);
  if (action === 'save') {
    const row = d;
    const prev = find(row.id);
    const next = { ...(prev ?? {}), ...row, calendar_id: 'local', crew: null, updated_at: new Date().toISOString() }; // 사람이 고친 일정 — 에이전트 표지는 지운다
    if (prev) rows[rows.indexOf(prev)] = next; else rows.push(next);
    if (next.parent_id && next.recur_on) {
      const p = find(next.parent_id);
      if (!p) throw notFound();
      if (!p.exdates.includes(next.recur_on)) p.exdates = [...p.exdates, next.recur_on].sort();
    }
    return { ok: true, event: localShape(next) };
  }
  const cur = find(String(d?.id ?? ''));
  if (!cur) throw notFound();
  if (action === 'delete') { s.events = rows.filter((r) => r.id !== cur.id && r.parent_id !== cur.id); return { ok: true }; }
  if (action === 'skip') {
    if (!cur.rrule || !validDay(d.day)) throw invalid();
    if (!cur.exdates.includes(d.day)) cur.exdates = [...cur.exdates, d.day].sort();
    return { ok: true };
  }
  if (action === 'split') {
    if (!cur.rrule || !validDay(d.day)) throw invalid();
    s.events = rows.filter((r) => !(r.parent_id === cur.id && r.recur_on >= d.day));
    cur.exdates = cur.exdates.filter((x) => x < d.day);
    if (d.day <= kstDay(Date.parse(cur.starts_at))) s.events = s.events.filter((r) => r.id !== cur.id && r.parent_id !== cur.id);
    else cur.rrule = ruleString({ ...parseRule(cur.rrule), until: addDays(d.day, -1) });
    return { ok: true };
  }
  throw invalid();
}

/* ─── 구글 캘린더 ─── */
const b64u = (s) => Buffer.from(String(s), 'utf8').toString('base64url');
export const calKey = (acct, calId) => `g.${acct}.${b64u(calId)}`;
export function parseCalKey(id) {
  const m = /^g\.(g[0-9a-f]{16})\.([A-Za-z0-9_-]{1,600})$/.exec(String(id ?? ''));
  if (!m) return null;
  const calId = Buffer.from(m[2], 'base64url').toString('utf8');
  if (!calId || b64u(calId) !== m[2]) return null;
  return { acct: m[1], calId, key: id };
}
export function parseEventKey(id) {
  const s = String(id ?? '');
  const i = s.lastIndexOf('~');
  if (i < 0) return null;
  const cal = parseCalKey(s.slice(0, i));
  const ev = s.slice(i + 1);
  if (!cal || !/^[A-Za-z0-9_-]{1,1024}$/.test(ev)) return null;
  return { ...cal, eventId: ev };
}
const evKey = (ck, gid) => `${ck}~${gid}`;
const C = () => googleEndpoint('calendar');
const enc = encodeURIComponent;

const listCache = new Map(); // `${ws}:${acct}` → { at, items }
const LIST_TTL = 5 * 60_000;
export function _calendarCacheClear() { listCache.clear(); }
async function calendarsOf(ws, acct, call, { fresh = false } = {}) {
  const k = `${ws}:${acct}`;
  const hit = listCache.get(k);
  if (!fresh && hit && Date.now() - hit.at < LIST_TTL) return hit.items;
  const items = [];
  let pageToken = null;
  for (let i = 0; i < 5; i++) {
    const r = await call('GET', `${C()}/users/me/calendarList?${new URLSearchParams({ minAccessRole: 'reader', maxResults: '250', ...(pageToken ? { pageToken } : {}) })}`);
    items.push(...(r.items ?? []).filter((c) => c?.id && !c.hidden && !c.deleted));
    if (!(pageToken = r.nextPageToken)) break;
  }
  listCache.set(k, { at: Date.now(), items });
  return items;
}
const canWrite = (c) => c?.accessRole === 'owner' || c?.accessRole === 'writer';

const UNTIL_RE = /^(\d{8})(T\d{6}Z?)?$/;
function untilDay(v) {
  const m = UNTIL_RE.exec(v);
  if (!m) return null;
  const d = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}`;
  if (m[2]?.endsWith('Z')) return kstDay(Date.parse(`${d}T${m[2].slice(1, 3)}:${m[2].slice(3, 5)}:${m[2].slice(5, 7)}Z`));
  return d;
}
const WD = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const kstWeekday = (day) => (new Date(Date.parse(`${day}T00:00:00Z`)).getUTCDay() + 6) % 7;
function exdateDays(line) {
  const i = line.indexOf(':');
  if (i < 0) return [];
  return line.slice(i + 1).split(',').map((v) => untilDay(v.trim())).filter(Boolean);
}
/** 구글 recurrence 줄 → 화면이 펼 수 있는 { rrule, exdates } | null(못 편다). d0 = 첫 회차 한국 날짜 */
export function fromGoogleRecurrence(lines, d0) {
  const rr = lines.filter((l) => /^RRULE:/i.test(l));
  if (rr.length !== 1 || lines.some((l) => /^(RDATE|EXRULE)/i.test(l))) return null;
  const kv = Object.fromEntries(rr[0].slice(6).split(';').filter(Boolean).map((p) => { const j = p.indexOf('='); return [p.slice(0, j).toUpperCase(), p.slice(j + 1)]; }));
  const freq = kv.FREQ;
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(freq)) return null;
  for (const k of Object.keys(kv)) if (!['FREQ', 'INTERVAL', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'WKST'].includes(k)) return null;
  const interval = kv.INTERVAL === undefined ? 1 : Number(kv.INTERVAL);
  if (!Number.isInteger(interval) || interval < 1 || interval > 99) return null;
  if (kv.BYDAY !== undefined && !(freq === 'WEEKLY' && kv.BYDAY.toUpperCase() === WD[kstWeekday(d0)])) return null;
  if (kv.BYMONTHDAY !== undefined && !(freq === 'MONTHLY' && Number(kv.BYMONTHDAY) === Number(d0.slice(8)))) return null;
  let until = null;
  if (kv.UNTIL !== undefined) { until = untilDay(kv.UNTIL); if (!until) return null; }
  const exdates = [...new Set(lines.filter((l) => /^EXDATE/i.test(l)).flatMap(exdateDays))].sort();
  return { rrule: ruleString({ freq, interval, until }), exdates };
}
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** 화면 규칙 → 구글 recurrence 줄. 회차 시각 = 첫 회차 + n×24시간(한국 날짜 기준, 화면 펼침과 같다) */
export function toGoogleRecurrence(row) {
  const r = parseRule(row.rrule);
  if (!r) return [];
  const s = Date.parse(row.starts_at), d0 = kstDay(s);
  const until = r.until ? (row.all_day ? `;UNTIL=${r.until.replaceAll('-', '')}` : `;UNTIL=${utcStamp(kstStart(addDays(r.until, 1)) - 1000)}`) : '';
  const lines = [`RRULE:FREQ=${r.freq}${r.interval > 1 ? `;INTERVAL=${r.interval}` : ''}${until}`];
  const ex = (row.exdates ?? []).filter((d) => d >= d0);
  if (ex.length) lines.push(row.all_day ? `EXDATE;VALUE=DATE:${ex.map((d) => d.replaceAll('-', '')).join(',')}` : `EXDATE:${ex.map((d) => utcStamp(s + dayDiff(d0, d) * DAY)).join(',')}`);
  return lines;
}

const startMs = (t) => (t?.date ? kstStart(t.date) : Date.parse(t?.dateTime));
/** 구글 일정 → 화면 일정 행 */
function fromGoogle(e, ck, writable) {
  const all = !!e.start?.date;
  const priv = e.extendedProperties?.private ?? {};
  return {
    id: evKey(ck, e.id), calendar_id: ck, title: e.summary ?? '', note: e.description ?? '', location: e.location ?? '', category: priv.argoCategory ?? '',
    all_day: all, starts_at: iso(startMs(e.start)), ends_at: iso(startMs(e.end)), rrule: null, exdates: [], parent_id: null, recur_on: null,
    crew: typeof priv.argoCrew === 'string' && priv.argoCrew ? priv.argoCrew : null,
    can_edit: !!writable && !e.locked && (e.organizer?.self !== false || e.guestsCanModify === true),
    updated_at: e.updated ?? null,
  };
}
/** 구글 events.list(singleEvents=false) 결과 → 화면 행. 못 펴는 반복 원본은 unsupported로 돌려준다(호출부가 회차를 받는다) */
export function assembleGoogle(items, ck, writable) {
  const out = [], masters = new Map(), unsupported = [];
  for (const e of items) {
    if (!e?.id || !e.start || !e.end || e.recurringEventId || e.status === 'cancelled') continue;
    if (Array.isArray(e.recurrence) && e.recurrence.length) {
      const st = startMs(e.start);
      if (!Number.isFinite(st)) continue;
      const rule = fromGoogleRecurrence(e.recurrence, kstDay(st));
      if (!rule) { unsupported.push(e.id); masters.set(e.id, null); continue; }
      const row = { ...fromGoogle(e, ck, writable), rrule: rule.rrule, exdates: rule.exdates };
      masters.set(e.id, row);
      out.push(row);
    } else if (Number.isFinite(startMs(e.start)) && Number.isFinite(startMs(e.end))) out.push(fromGoogle(e, ck, writable));
  }
  for (const e of items) {
    if (!e?.recurringEventId || !e.id) continue;
    const m = masters.get(e.recurringEventId);
    if (m === null) continue; // 못 펴는 원본 — 회차를 따로 받는다
    const orig = e.originalStartTime?.date ? e.originalStartTime.date : e.originalStartTime?.dateTime ? kstDay(Date.parse(e.originalStartTime.dateTime)) : null;
    if (e.status === 'cancelled') { if (m && orig && !m.exdates.includes(orig)) m.exdates = [...m.exdates, orig].sort(); continue; }
    if (!e.start || !e.end || !Number.isFinite(startMs(e.start))) continue;
    const row = fromGoogle(e, ck, writable);
    if (m && orig) { row.parent_id = m.id; row.recur_on = orig; } // 원본이 창 밖이면 단독 일정으로
    out.push(row);
  }
  return { rows: out, unsupported };
}

async function googleList(ws, acct, address, lo, hi) {
  const call = await googleCaller(ws, acct, SCOPE.calendar);
  const cals = await calendarsOf(ws, acct, call);
  const calendars = cals.map((c) => ({ id: calKey(acct, c.id), name: c.summaryOverride ?? c.summary ?? c.id, kind: 'google', account: address,
    color: Number.isFinite(Number(c.colorId)) ? Number(c.colorId) % 8 : null, writable: canWrite(c) }));
  const window = { timeMin: iso(lo), timeMax: iso(hi), singleEvents: 'false', showDeleted: 'false', maxResults: '2500' };
  const perCal = await mapLimit(cals, 3, async (c) => {
    const ck = calKey(acct, c.id);
    const items = [];
    let pageToken = null;
    for (let i = 0; i < 3 && items.length < MAX_EVENTS; i++) {
      const r = await call('GET', `${C()}/calendars/${enc(c.id)}/events?${new URLSearchParams({ ...window, ...(pageToken ? { pageToken } : {}) })}`);
      items.push(...(r.items ?? []));
      if (!(pageToken = r.nextPageToken)) break;
    }
    const { rows, unsupported } = assembleGoogle(items, ck, canWrite(c));
    // 못 펴는 반복 — 이 창의 회차만 받아 한 건씩(읽기 전용). 캘린더마다 원본 20개까지
    const inst = await mapLimit(unsupported.slice(0, 20), 2, async (gid) => {
      const r = await call('GET', `${C()}/calendars/${enc(c.id)}/events/${enc(gid)}/instances?${new URLSearchParams({ timeMin: iso(lo), timeMax: iso(hi), maxResults: '250', showDeleted: 'false' })}`).catch((e) => { if (e?.code === 'not_found') return { items: [] }; throw e; });
      return (r.items ?? []).filter((x) => x?.id && x.start && x.end && x.status !== 'cancelled').map((x) => ({ ...fromGoogle(x, ck, false), can_edit: false }));
    });
    return [...rows, ...inst.flat()];
  });
  return { calendars, events: perCal.flat() };
}

/** list(from, to) → { events, calendars, accounts } */
export async function listCalendar(ws, { from, to } = {}) {
  if (!validDay(from) || !validDay(to) || from >= to || dayDiff(from, to) > MAX_WINDOW_DAYS) throw invalid();
  const lo = kstStart(from), hi = kstStart(to);
  const local = await loadLocal(ws);
  const events = localInWindow(local.events, lo, hi).map(localShape);
  const calendars = [LOCAL_CAL];
  const accounts = [];
  const google = (await listGoogleAccounts(ws)).filter((a) => a.features.calendar !== 'scope_needed');
  const results = await mapLimit(google, 2, async (a) => {
    const placeholder = { id: calKey(a.id, a.address), name: a.address, kind: 'google', account: a.address, color: null, writable: false }; // 만료 계정도 「다시 연결」이 보이게 기본 캘린더 자리 하나
    if (a.features.calendar !== 'ok') return { account: { id: a.id, provider: 'google', email: a.address, status: 'reauth' }, calendars: [placeholder], events: [] };
    try {
      const r = await googleList(ws, a.id, a.address, lo, hi);
      return { account: { id: a.id, provider: 'google', email: a.address, status: 'connected' }, ...r };
    } catch (e) {
      if (!(e instanceof GoogleError)) throw e;
      const status = e.code === 'expired' || e.code === 'scope_needed' ? 'reauth' : 'error';
      return { account: { id: a.id, provider: 'google', email: a.address, status, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) }, calendars: [placeholder], events: [] };
    }
  });
  for (const r of results) { accounts.push(r.account); calendars.push(...r.calendars); events.push(...r.events); }
  return { events: events.slice(0, MAX_EVENTS), calendars, accounts };
}

/* ─── 쓰기 ─── */
async function googleTarget(ws, key) {
  const p = parseCalKey(key);
  if (!p || !ACCOUNT_ID_RE.test(p.acct)) throw notFound();
  const call = await googleCaller(ws, p.acct, SCOPE.calendar).catch((e) => { throw e?.code === 'not_found' ? notFound() : e; });
  const cals = await calendarsOf(ws, p.acct, call);
  let cal = cals.find((c) => c.id === p.calId);
  if (!cal) cal = (await calendarsOf(ws, p.acct, call, { fresh: true })).find((c) => c.id === p.calId);
  if (!cal) throw notFound();
  return { ...p, call, cal, base: `${C()}/calendars/${enc(p.calId)}/events` };
}
const needWrite = (t) => { if (!canWrite(t.cal)) throw forbidden(); };
/** 화면 행 → 구글 일정 본문(시간대: 고칠 때는 원래 값, 새로 만들 때는 한국) */
function googleBody(row, { tz = DEFAULT_TZ, recurrence = true, prev = null } = {}) {
  const body = {
    summary: row.title, description: row.note, location: row.location,
    start: row.all_day ? { date: kstDay(Date.parse(row.starts_at)) } : { dateTime: row.starts_at, timeZone: tz },
    end: row.all_day ? { date: kstDay(Date.parse(row.ends_at)) } : { dateTime: row.ends_at, timeZone: tz },
    extendedProperties: { ...(prev?.extendedProperties ?? {}), private: { ...(prev?.extendedProperties?.private ?? {}), argoCategory: row.category } },
  };
  delete body.extendedProperties.private.argoCrew; // 사람이 고친 일정 — 에이전트 표지는 지운다
  if (row.all_day && body.end.date <= body.start.date) body.end.date = addDays(body.start.date, 1);
  if (recurrence) body.recurrence = toGoogleRecurrence(row);
  return body;
}
/** 반복 원본의 한 회차(한국 날짜 day) — 없으면 null */
async function instanceOn(t, masterId, day) {
  const r = await t.call('GET', `${t.base}/${enc(masterId)}/instances?${new URLSearchParams({ timeMin: iso(kstStart(day) - DAY), timeMax: iso(kstStart(addDays(day, 2))), maxResults: '50', showDeleted: 'false' })}`);
  return (r.items ?? []).find((x) => {
    const o = x.originalStartTime;
    const d = o?.date ? o.date : o?.dateTime ? kstDay(Date.parse(o.dateTime)) : null;
    return d === day && x.status !== 'cancelled';
  }) ?? null;
}

async function saveGoogle(ws, row) {
  const t = await googleTarget(ws, row.calendar_id);
  needWrite(t);
  const ck = t.key;
  const done = (e) => ({ ok: true, event: fromGoogle(e, ck, true) });
  // '이번만 수정' — 원본의 그 회차를 고친다
  if (row.parent_id) {
    const parent = parseEventKey(row.parent_id);
    if (!parent || parent.key !== ck) throw invalid();
    const mine = parseEventKey(row.id);
    const inst = mine && mine.key === ck && mine.eventId !== parent.eventId ? { id: mine.eventId } : await instanceOn(t, parent.eventId, row.recur_on);
    if (!inst) throw notFound();
    const prev = await t.call('GET', `${t.base}/${enc(inst.id)}`);
    const e = await t.call('PATCH', `${t.base}/${enc(inst.id)}?sendUpdates=none`, { body: googleBody(row, { tz: prev.start?.timeZone ?? DEFAULT_TZ, recurrence: false, prev }) });
    return { ok: true, event: { ...fromGoogle(e, ck, true), parent_id: row.parent_id, recur_on: row.recur_on } };
  }
  const mine = parseEventKey(row.id);
  if (mine && mine.key === ck) {
    // 고치기 — 받아서 바꾼 칸만 얹어 통째로 쓴다(반복을 끄는 것도 이 길로: recurrence 칸이 비면 구글이 단일 일정으로 바꾼다)
    const prev = await t.call('GET', `${t.base}/${enc(mine.eventId)}`);
    const next = { ...prev, ...googleBody(row, { tz: prev.start?.timeZone ?? DEFAULT_TZ, prev }) };
    const was = Array.isArray(prev.recurrence) && prev.recurrence.length ? fromGoogleRecurrence(prev.recurrence, kstDay(startMs(prev.start))) : null;
    // 규칙·시작이 그대로면 구글 원래 RRULE 줄(BYDAY·WKST 등)을 지키고 EXDATE만 화면 값으로 바꾼다(분리 검수 낮음 8)
    if (was && was.rrule === row.rrule && startMs(prev.start) === Date.parse(row.starts_at)) next.recurrence = [...prev.recurrence.filter((l) => !/^EXDATE/i.test(l)), ...next.recurrence.filter((l) => /^EXDATE/i.test(l))];
    if (!next.recurrence.length) delete next.recurrence;
    return done(await t.call('PUT', `${t.base}/${enc(mine.eventId)}?sendUpdates=none`, { body: next }));
  }
  // 새로 만들기(다른 캘린더·내 일정에서 옮긴 것 포함 — 옮긴 것은 만든 뒤 원래 것을 지운다)
  // 반복 원본을 다른 캘린더로 옮기는 것은 거절한다 — 이번만 수정 회차를 잃는다(분리 검수 낮음 7)
  if (row.rrule && (mine || (await loadLocal(ws)).events.some((r) => r.id === row.id))) throw invalid();
  const body = googleBody(row);
  if (!body.recurrence.length) delete body.recurrence;
  const created = await t.call('POST', `${t.base}?sendUpdates=none`, { body });
  if (mine) await deleteGoogle(ws, mine.key, mine.eventId).catch(() => {}); // 다른 구글 캘린더에서 옮김
  else if ((await loadLocal(ws)).events.some((r) => r.id === row.id)) await mutateLocal(ws, (s) => { s.events = s.events.filter((r) => r.id !== row.id && r.parent_id !== row.id); }); // 내 일정에서 옮김(있을 때만 쓴다)
  return done(created);
}
async function deleteGoogle(ws, key, eventId) {
  const t = await googleTarget(ws, key);
  needWrite(t);
  await t.call('DELETE', `${t.base}/${enc(eventId)}?sendUpdates=none`);
  return { ok: true };
}

/** write { action, data } → 계약 응답 */
export async function writeCalendar(ws, { action, data } = {}) {
  if (!['save', 'delete', 'skip', 'split'].includes(action) || !data || typeof data !== 'object') throw invalid();
  try {
    if (action === 'save') {
      const row = cleanRow(data);
      if (row.calendar_id === 'local') {
        const g = parseEventKey(row.id);
        if (row.parent_id && parseEventKey(row.parent_id)) throw invalid(); // 구글 원본의 회차를 내 일정에 둘 수 없다
        if (g) {
          if (row.rrule) throw invalid(); // 반복 원본 옮기기 — 구글 예외 회차를 잃는다(분리 검수 낮음 7)
          // 구글에서 내 일정으로 옮김 — 내 일정에 새 id로 만들고 구글 것을 지운다
          const out = await mutateLocal(ws, (s) => localWrite(s, 'save', { ...row, id: randomUUID() }));
          await deleteGoogle(ws, g.key, g.eventId);
          return out;
        }
        return await mutateLocal(ws, (s) => localWrite(s, 'save', row));
      }
      return await saveGoogle(ws, row);
    }
    const id = String(data.id ?? '');
    const g = parseEventKey(id);
    if (!g) {
      if (!ID_RE.test(id)) throw invalid();
      const out = await mutateLocal(ws, (s) => localWrite(s, action, data));
      if (action === 'split' && data.next) return { ...out, ...(await writeCalendar(ws, { action: 'save', data: data.next })) };
      return out;
    }
    if (action === 'delete') return await deleteGoogle(ws, g.key, g.eventId);
    if (!validDay(data.day)) throw invalid();
    const t = await googleTarget(ws, g.key);
    needWrite(t);
    if (action === 'skip') {
      const inst = await instanceOn(t, g.eventId, data.day);
      if (!inst) throw notFound();
      await t.call('DELETE', `${t.base}/${enc(inst.id)}?sendUpdates=none`); // 구글에서 회차 하나 지우기 = 그 회차만 취소
      return { ok: true };
    }
    // split — 이 일정 및 이후: 원본 UNTIL을 day 전날로(첫 회차 이전이면 원본째 지운다). next가 있으면 새 원본으로 저장
    const prev = await t.call('GET', `${t.base}/${enc(g.eventId)}`);
    const st = startMs(prev.start);
    const rule = Array.isArray(prev.recurrence) ? fromGoogleRecurrence(prev.recurrence, kstDay(st)) : null;
    if (!rule) throw invalid();
    // 이 일정 및 이후의 '이번만 수정' 회차를 먼저 지운다(내 일정·화면 샘플과 같은 뜻 — 원본을 잘라도 구글에 떨어진 예외가 남지 않게).
    // 같은 iCalUID로 원본과 예외를 한 번에 받는다(창 없이 그 시리즈만)
    if (prev.iCalUID) {
      const all = await t.call('GET', `${t.base}?${new URLSearchParams({ iCalUID: prev.iCalUID, showDeleted: 'false', maxResults: '2500' })}`);
      const doomed = (all.items ?? []).filter((x) => x.recurringEventId === g.eventId && x.status !== 'cancelled' && x.id && (() => {
        const o = x.originalStartTime; const d = o?.date ? o.date : o?.dateTime ? kstDay(Date.parse(o.dateTime)) : null; return d && d >= data.day;
      })());
      await mapLimit(doomed.slice(0, 500), 3, (x) => t.call('DELETE', `${t.base}/${enc(x.id)}?sendUpdates=none`).catch((e) => { if (e?.code !== 'not_found') throw e; }));
    }
    if (data.day <= kstDay(st)) await t.call('DELETE', `${t.base}/${enc(g.eventId)}?sendUpdates=none`);
    else {
      const row = { all_day: !!prev.start?.date, starts_at: iso(st), rrule: ruleString({ ...parseRule(rule.rrule), until: addDays(data.day, -1) }), exdates: rule.exdates.filter((x) => x < data.day) };
      await t.call('PUT', `${t.base}/${enc(g.eventId)}?sendUpdates=none`, { body: { ...prev, recurrence: toGoogleRecurrence(row) } });
    }
    if (data.next) return { ok: true, ...(await writeCalendar(ws, { action: 'save', data: data.next })) };
    return { ok: true };
  } catch (e) { throw mapGoogle(e); }
}

/** 계정 추가·다시 연결 — 캘린더 범위로 동의 주소 */
export async function connectCalendar(ws, { provider, account } = {}) {
  if (provider !== 'google') throw invalid();
  const { url } = await startGoogleConnect(ws, { scopes: [SCOPE.calendar], hint: typeof account === 'string' ? account : null });
  return { authUrl: url };
}
