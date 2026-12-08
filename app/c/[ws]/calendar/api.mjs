// 캘린더 데이터 어댑터 — Lean Office src/calendar/api.js(읽기 창 캐시·쓰기 뒤 다시 읽기)를 Argo 서버 경로로 옮겼다.
// 부하: 달력을 열거나 읽기 창(한 달 격자·목록 31일)이 바뀔 때 1회 읽기, 저장·삭제 때만 쓰기. 폴링 없음.
// 읽은 창은 화면 메모리에 두고 다시 쓰며(같은 창을 다시 받지 않음), 쓰기 뒤에만 비우고 지금 창을 한 번 다시 읽는다.
//
// ── 백엔드 계약서(/api/companies/{ws}/calendar/<op>) — 오피스 office_event_list / office_event_write와 같은 뜻 ──
// GET  list?from=YYYY-MM-DD&to=YYYY-MM-DD      (한국 날짜 창 [from, to), 최대 400일)
//   → { events: Event[], calendars: Calendar[], accounts: Account[] }
//   Event    = { id, calendar_id, title, note, location, category, all_day, starts_at(ISO), ends_at(ISO),
//                rrule('FREQ=DAILY|WEEKLY|MONTHLY[;INTERVAL=n][;UNTIL=YYYYMMDD]' | null), exdates(['YYYY-MM-DD']), parent_id|null, recur_on('YYYY-MM-DD'|null),
//                crew(에이전트 slug — 에이전트가 만들었거나 마지막에 고친 일정 | null), can_edit(boolean), updated_at }
//              반복 일정은 원본 한 줄로 보낸다(회차는 화면이 편다). '이번만 수정'한 회차는 parent_id + recur_on을 단 별도 줄.
//              조건: 창 끝 전에 시작하고, 반복 없는 일정은 창 시작 뒤에 끝난다. 한 번에 최대 3000건.
//   Calendar = { id, name, kind: 'local'|'google', account(google이면 계정 메일)|null, color(0~7)|null, writable(boolean) }
//              'local' = Argo 안의 내 일정(회사 폴더에 저장, 기기 사이 동기화). google = 연결한 구글 계정의 캘린더마다 한 줄.
//   Account  = { id, provider: 'google', email, status: 'connected'|'reauth'|'error' }  — 여러 계정을 한꺼번에(오피스 메일·캘린더와 같은 다중 계정)
// POST write  { action, data }                  (CSRF 헤더는 api()가 같은 출처 fetch로 보낸다)
//   action 'save'   data = Event(쓰기 칸: id, calendar_id, title, note, location, category, all_day, starts_at, ends_at, rrule, exdates, parent_id, recur_on) → { ok, event }
//                   id가 없던 것이면 만들고 있으면 고친다(upsert). parent_id+recur_on 줄을 저장하면 원본 exdates에 recur_on을 더한다.
//   action 'delete' data = { id }                → { ok }   원본을 지우면 그 원본의 '이번만 수정' 줄도 같이 지운다.
//   action 'skip'   data = { id, day }           → { ok }   반복 원본의 한 회차만 빼기(exdates에 day).
//   action 'split'  data = { id, day, next? }    → { ok, event? }  '이 일정 및 이후' — 원본 UNTIL을 day 전날로 자르고 day 뒤의 수정 줄을 지운다. next가 있으면 새 원본으로 저장.
//   오류: { errorCode: 'calendar_forbidden'|'calendar_invalid'|'calendar_not_found' } (HTTP 403/400/404)
// POST connect { provider: 'google', account?: email } → { authUrl }  — 계정 추가·다시 연결(브라우저 동의 창). 커넥터(gmail·google-calendar)와 같은 인가를 써도 된다.
//
// 서버에 이 경로가 없으면(404) 화면은 빈 달력(공휴일은 보임) + 「캘린더 연결」 안내를 그린다. 주소에 ?sample=1이면 아래 샘플 일정을 메모리에서 읽고 쓴다.
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { kstDay, addDays, mondayOf, allDayRange, parseRule, ruleString } from './model.mjs';

const ERRORS = { calendar_forbidden: 'forbidden', calendar_invalid: 'invalid', calendar_not_found: 'missing' };
export const calError = (e) => {
  if (e?.status === 404 && !e?.data?.errorCode) return 'cal.error.unsupported';
  return `cal.error.${ERRORS[e?.data?.errorCode] ?? ERRORS[e?.message] ?? (e?.status === 403 ? 'forbidden' : 'request')}`;
};

/* ── 서버 부르기 ── */
let ws = '', sample = false;
/** 화면이 바뀐 회사·샘플 여부를 알린다 — 바뀌면 캐시를 비운다. 화면 그리기 중에 부르므로 구독자를 깨우지 않는다(같은 그리기에서 자식이 빈 캐시를 읽는다) */
export function setSource(nextWs, nextSample) {
  if (nextWs === ws && nextSample === sample) return;
  ws = nextWs; sample = nextSample; cache = new Map(); gen++;
}
async function call(op, { query, body } = {}) {
  const url = `/api/companies/${encodeURIComponent(ws)}/calendar/${op}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const res = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data?.errorCode || data?.error || `HTTP ${res.status}`); err.status = res.status; err.data = data; throw err; }
  return data;
}

/* ── 읽기 창 캐시 ── */
let cache = new Map(), version = 0, gen = 0, writing = 0;
const active = new Map(); // 지금 화면에 떠 있는 창(키 → 보는 곳 수) — 쓰기 뒤 이것만 다시 읽는다
const listeners = new Set();
const emit = () => { version++; listeners.forEach((l) => l()); };
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };

async function fetchWindow(key, from, to) {
  const g = gen;
  cache.set(key, { ...cache.get(key), loading: true, error: null });
  emit();
  try {
    const data = sample ? sampleList() : await call('list', { query: { from, to } });
    if (g !== gen) return;
    cache.set(key, { events: data?.events ?? [], calendars: data?.calendars ?? [], accounts: data?.accounts ?? [], loading: false, error: null, missing: false, at: Date.now() });
  } catch (e) {
    if (g !== gen) return;
    // 404 = 이 서버에 캘린더가 아직 없다 — 오류가 아니라 「연결」 안내(빈 달력)
    const missing = e?.status === 404;
    cache.set(key, { events: [], calendars: [], accounts: [], loading: false, error: missing ? null : calError(e), missing });
  }
  emit();
}

/** [from, to) 한국 날짜 창의 일정 — { events, calendars, accounts, loading, error, missing }. 같은 창은 한 번만 읽는다 */
export function useEvents(from, to) {
  const key = `${from}|${to}`;
  useSyncExternalStore(subscribe, () => version, () => version);
  useEffect(() => {
    active.set(key, (active.get(key) ?? 0) + 1);
    if (!cache.has(key)) fetchWindow(key, from, to);
    return () => { const n = active.get(key) - 1; if (n > 0) active.set(key, n); else active.delete(key); };
  }, [key, ws, sample]);
  return cache.get(key) ?? { loading: true };
}

/** 여러 창(연속 월 보기) — fetchWins: 읽어 둘 창, showWins: 그릴 창(이미 읽은 것만 꺼낸다). 반환 { events(id로 한 번씩), calendars, accounts, loading, error, missing } */
export function useEventWindows(fetchWins, showWins) {
  const v = useSyncExternalStore(subscribe, () => version, () => version);
  const keyOf = ([f, t]) => `${f}|${t}`;
  const fkeys = fetchWins.map(keyOf), fsig = fkeys.join(','), ssig = showWins.map(keyOf).join(',');
  useEffect(() => {
    for (const k of fkeys) { active.set(k, (active.get(k) ?? 0) + 1); if (!cache.has(k)) fetchWindow(k, ...k.split('|')); }
    return () => { for (const k of fkeys) { const n = active.get(k) - 1; if (n > 0) active.set(k, n); else active.delete(k); } };
  }, [fsig, ws, sample]);
  return useMemo(() => {
    const byId = new Map();
    for (const k of ssig.split(',')) for (const e of cache.get(k)?.events ?? []) byId.set(e.id, e);
    const wins = fkeys.map((k) => cache.get(k));
    return { events: [...byId.values()], loading: wins.some((w) => !w || w.loading), error: wins.find((w) => w?.error)?.error ?? null };
  }, [ssig, fsig, v]);
}

/** 쓰기 — 실패하면 사전 키를 담은 오류를 던진다. 성공하면 읽은 창을 비우고 보고 있는 창만 다시 읽는다 */
export async function writeEvent(action, data, { refresh = true } = {}) {
  let out;
  writing++;
  try { out = sample ? sampleWrite(action, data) : await call('write', { body: { action, data } }); }
  catch (e) { throw new Error(sample ? `cal.error.${ERRORS[e?.message] ?? 'invalid'}` : calError(e)); }
  finally { writing--; }
  if (refresh) await refreshEvents();
  return out;
}
/** 읽은 창을 비우고 보고 있는 창만 다시 읽는다 */
export async function refreshEvents() {
  cache = new Map(); gen++;
  await Promise.all([...active.keys()].map((k) => fetchWindow(k, ...k.split('|'))));
}
/** 계정 추가·다시 연결 — 동의 주소를 돌려준다(없으면 null) */
export async function connectAccount(account) {
  try { return (await call('connect', { body: { provider: 'google', ...(account ? { account } : {}) } }))?.authUrl ?? null; }
  catch { return null; }
}

/* ── 샘플(?sample=1) — 오피스 data/calendar-sample.js와 같은 모양, Argo의 캘린더 구분(내 일정·구글 계정)으로 ── */
let demo = null;
const SAMPLE_CALENDARS = [
  { id: 'local', name: '', kind: 'local', account: null, color: 0, writable: true },
  { id: 'g:work', name: 'Work', kind: 'google', account: 'me@company.com', color: 3, writable: true },
  { id: 'g:family', name: 'Family', kind: 'google', account: 'me@gmail.com', color: 5, writable: true },
  { id: 'g:holiday', name: 'Team holidays', kind: 'google', account: 'me@company.com', color: 6, writable: false },
];
const SAMPLE_ACCOUNTS = [
  { id: 'a1', provider: 'google', email: 'me@company.com', status: 'connected' },
  { id: 'a2', provider: 'google', email: 'me@gmail.com', status: 'reauth' },
];
function sampleRows() {
  if (demo) return demo;
  const today = kstDay(Date.now()), mon = mondayOf(today);
  const at = (day, time) => new Date(Date.parse(`${day}T${time}:00+09:00`)).toISOString();
  const row = (over) => ({ calendar_id: 'local', crew: null, note: '', location: '', category: '', all_day: false, rrule: null, exdates: [], parent_id: null, recur_on: null, ...over });
  const weekly = row({ id: 'ev-weekly', calendar_id: 'g:work', title: '주간 회의', category: '회의', location: '3층 회의실', starts_at: at(addDays(mon, -21), '10:00'), ends_at: at(addDays(mon, -21), '11:00'), rrule: 'FREQ=WEEKLY', exdates: [addDays(mon, 7)], note: '지난주 결정 확인 → 이번 주 할 일 배분' });
  demo = [
    weekly,
    row({ id: 'ev-weekly-moved', calendar_id: 'g:work', title: '주간 회의(시간 변경)', category: '회의', location: '3층 회의실', starts_at: at(addDays(mon, 8), '14:00'), ends_at: at(addDays(mon, 8), '15:00'), parent_id: 'ev-weekly', recur_on: addDays(mon, 7) }),
    row({ id: 'ev-dentist', title: '치과 예약', category: '개인', starts_at: at(today, '09:30'), ends_at: at(today, '10:00') }),
    row({ id: 'ev-review', calendar_id: 'g:work', crew: 'doyun-researcher', title: '경쟁사 가격 조사 리뷰', category: '회의', starts_at: at(today, '16:00'), ends_at: at(today, '17:00') }),
    row({ id: 'ev-call', calendar_id: 'g:work', title: '파트너 수익 배분 통화', category: '영업', starts_at: at(today, '16:30'), ends_at: at(today, '17:30') }),
    row({ id: 'ev-quote', calendar_id: 'g:work', crew: 'harin-cx', title: '고객 재견적 회신', category: '영업', starts_at: at(addDays(today, 1), '11:00'), ends_at: at(addDays(today, 1), '11:30'), note: '1,800개 기준 단가표로 회신(하린이 메일에서 잡은 일정)' }),
    row({ id: 'ev-dinner', calendar_id: 'g:family', title: '가족 저녁', location: '성수동', starts_at: at(addDays(today, 1), '19:00'), ends_at: at(addDays(today, 1), '21:00') }),
    row({ id: 'ev-partner', calendar_id: 'g:work', title: '파트너 미팅', category: '영업', location: '강남 본사', starts_at: at(addDays(today, 2), '14:00'), ends_at: at(addDays(today, 2), '15:30') }),
    row({ id: 'ev-trip', calendar_id: 'g:work', title: '부산 출장', category: '출장', location: '부산 공장', all_day: true, ...allDayRange(addDays(today, 3), addDays(today, 4)) }),
    row({ id: 'ev-shoot', calendar_id: 'local', crew: 'seon-marketer', title: '스튜디오 촬영', category: '촬영', location: '성수동 스튜디오', starts_at: at(addDays(today, 5), '13:00'), ends_at: at(addDays(today, 5), '18:00') }),
    row({ id: 'ev-card', title: '카드 대금 확인', category: '개인', all_day: true, ...allDayRange(`${today.slice(0, 7)}-25`, `${today.slice(0, 7)}-25`), rrule: 'FREQ=MONTHLY' }),
    row({ id: 'ev-off', calendar_id: 'g:holiday', title: '팀 워크숍', all_day: true, ...allDayRange(addDays(mon, 11), addDays(mon, 11)) }),
  ];
  return demo;
}
const canEdit = (r) => SAMPLE_CALENDARS.find((c) => c.id === r.calendar_id)?.writable !== false;
const shape = (r) => ({ ...r, can_edit: canEdit(r) });
export function sampleList() {
  return { events: sampleRows().map(shape), calendars: SAMPLE_CALENDARS, accounts: SAMPLE_ACCOUNTS };
}
const fail = (code) => { throw new Error(code); };
/** 서버와 같은 뜻으로 — save(upsert)·delete·skip(한 회차 빼기)·split(이 일정 및 이후) */
export function sampleWrite(action, d) {
  const rows = sampleRows(), find = (id) => rows.find((r) => r.id === id);
  const cur = d?.id && find(d.id);
  if (action !== 'save' && !cur) fail('calendar_not_found');
  if (cur && !canEdit(cur)) fail('calendar_forbidden');
  const put = (x) => {
    if (!x.title?.trim() || Date.parse(x.ends_at) <= Date.parse(x.starts_at)) fail('calendar_invalid');
    const next = { ...(find(x.id) ?? { crew: null, exdates: [] }), ...x };
    const i = rows.findIndex((r) => r.id === x.id);
    if (i >= 0) rows[i] = next; else rows.push(next);
    if (next.parent_id && next.recur_on) { const p = find(next.parent_id); if (p && !p.exdates.includes(next.recur_on)) p.exdates = [...p.exdates, next.recur_on]; }
    return next;
  };
  if (action === 'save') return { ok: true, event: shape(put(d)) };
  if (action === 'delete') { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].id === d.id || rows[i].parent_id === d.id) rows.splice(i, 1); return { ok: true }; }
  if (action === 'skip') { if (!cur.exdates.includes(d.day)) cur.exdates = [...cur.exdates, d.day]; return { ok: true }; }
  if (action === 'split') {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].parent_id === cur.id && rows[i].recur_on >= d.day) rows.splice(i, 1);
    cur.exdates = cur.exdates.filter((x) => x < d.day);
    if (d.day <= kstDay(cur.starts_at)) rows.splice(rows.indexOf(cur), 1);
    else cur.rrule = ruleString({ ...parseRule(cur.rrule), until: addDays(d.day, -1) });
    return d.next ? { ok: true, event: shape(put(d.next)) } : { ok: true };
  }
  return fail('calendar_invalid');
}
/** 시험용 — 샘플 메모리를 처음으로 */
export function resetSample() { demo = null; }
