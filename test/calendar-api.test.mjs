// 캘린더 화면 서버(유건 2026-12-09 「좌측 레일에 '캘린더' 만들어서 Aimee & Lean-Office에 적용된 캘린더 형태와 똑같이 구현해줘.」)
// 라우트 /api/companies/[ws]/calendar/[op]를 실제로 불러 「내 일정」(회사 폴더)과 엄격한 가짜 구글 캘린더로 잰다 — 실제 구글은 부르지 않는다.
// 잠그는 것(경우 표):
//  ① 내 일정 — save(upsert)·이번만 수정(원본 exdates)·delete(수정 줄까지)·skip·split(+next), 창 거르기, 400일 상한, 잘못된 값·없는 id
//  ② 구글 — 목록 모양(events·calendars·accounts), 반복 원본 한 줄 + 취소 회차는 exdates + 수정 회차는 parent_id/recur_on, 못 펴는 규칙은 회차를 읽기 전용으로
//  ③ 구글 쓰기 — 만들기·고치기·옮기기(내 일정↔구글), 이번만 수정·skip·split·delete, 읽기 전용 캘린더는 calendar_forbidden
//  ④ 계정 — 만료 계정은 reauth + 기본 캘린더 자리, 요청 제한은 error, 캘린더 범위 없는 계정은 빠진다, google-calendar 커넥터는 다시 묻지 않는다, connect 동의 주소
//  ⑤ 무작위(시드 고정 500회) — 반복 일정에 skip·이번만 수정·split을 섞어도 화면 펼침(이 파일의 expand = 화면 model.mjs와 같은 식)이
//     내 일정은 기준 모델과, 구글은 가짜 구글의 실제 회차와 같다. 계정마다 그 계정 캘린더의 일정만 나온다
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from './helpers/tmp.mjs';
import { startFakeGoogle } from './helpers/fake-google.mjs';

register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-cal-api-'));
const { createCompany, paths } = await import('../src/workspace.mjs');
const { writeJsonAtomic, readJson } = await import('../src/jsonstore.mjs');
const GA = await import('../src/google-account.mjs');
const CAL = await import('../src/calendar.mjs');
const { CONNECTOR_SECRETS_BASE } = await import('../src/connectors.mjs');
const route = await import('../app/api/companies/[ws]/calendar/[op]/route.js');
const emailRoute = await import('../app/api/companies/[ws]/email/[op]/route.js');

const fake = await startFakeGoogle();
GA._setGoogleAccountEndpoints(fake.endpoints);
GA._setGoogleClient({ client_id: fake.clientId, client_secret: fake.clientSecret });
after(async () => { GA._setGoogleAccountEndpoints(); GA._setGoogleClient(undefined); GA.closeGoogleConnects(); await fake.close(); });
const SCOPE_MAIL = 'https://www.googleapis.com/auth/gmail.modify', SCOPE_CAL = 'https://www.googleapis.com/auth/calendar';

const DAY = 86400e3, KST = 9 * 3600e3;
const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
const kstStart = (day) => Date.parse(`${day}T00:00:00Z`) - KST;
const addDays = (day, k) => new Date(Date.parse(`${day}T00:00:00Z`) + k * DAY).toISOString().slice(0, 10);
const at = (day, hm) => new Date(Date.parse(`${day}T${hm}:00+09:00`)).toISOString();

/* 화면 펼침 — app/c/[ws]/calendar/model.mjs(feat/aimee-look e8c65916)의 seriesDays·expand와 같은 식 */
const pad = (x) => String(x).padStart(2, '0');
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
function seriesDays(d0, rule, lo, hi) {
  const out = [], last = rule.until && rule.until < hi ? rule.until : hi;
  if (last < d0) return out;
  if (rule.freq === 'MONTHLY') {
    const [y0, m0, dom] = d0.split('-').map(Number), i0 = y0 * 12 + m0 - 1;
    const [ly, lm] = lo.split('-').map(Number);
    for (let k = Math.max(0, Math.floor((ly * 12 + lm - 1 - i0) / rule.interval)); out.length < 500; k++) {
      const i = i0 + k * rule.interval, y = Math.floor(i / 12), m = (i % 12) + 1;
      if (`${y}-${pad(m)}-01` > last) break;
      if (dom > dim(y, m)) continue;
      const day = `${y}-${pad(m)}-${pad(dom)}`;
      if (day > last) break;
      if (day >= lo) out.push(day);
    }
    return out;
  }
  const step = rule.interval * (rule.freq === 'WEEKLY' ? 7 : 1);
  for (let k = Math.max(0, Math.floor(dayDiff(d0, lo) / step)); out.length < 1000; k++) {
    const day = addDays(d0, k * step);
    if (day > last) break;
    if (day >= lo) out.push(day);
  }
  return out;
}
function expand(rows, from, to) {
  const moved = new Set(rows.filter((r) => r.parent_id && r.recur_on).map((r) => `${r.parent_id}|${r.recur_on}`));
  const out = [];
  for (const r of rows) {
    const s = Date.parse(r.starts_at), e = Date.parse(r.ends_at);
    const rule = r.rrule ? CAL.parseRule(r.rrule) : null;
    if (!rule) { if (s < to && e > from) out.push({ start: s, title: r.title, id: r.id }); continue; }
    const d0 = kstDay(s), ex = new Set(r.exdates ?? []);
    for (const day of seriesDays(d0, rule, kstDay(from - (e - s)), kstDay(to))) {
      if (ex.has(day) || moved.has(`${r.id}|${day}`)) continue;
      const os = s + dayDiff(d0, day) * DAY;
      if (os < to && os + (e - s) > from) out.push({ start: os, title: r.title, id: r.id, occ: day });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.title.localeCompare(b.title));
}

let n = 0;
async function company() { const ws = `co-cal-${++n}`; await createCompany(ws, '캘린더 시험사', 'captain'); return ws; }
async function call(ws, op, body, { query, headers = {} } = {}) {
  const method = body === undefined ? 'GET' : 'POST';
  const req = new Request(`http://x/api/companies/${ws}/calendar/${op}${query ? `?${new URLSearchParams(query)}` : ''}`, method === 'GET' ? { headers } : { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const res = await route[method](req, { params: Promise.resolve({ ws, op }) });
  return { status: res.status, data: await res.json() };
}
const list = (ws, from, to) => call(ws, 'list', undefined, { query: { from, to } });
const write = (ws, action, data) => call(ws, 'write', { action, data });
const row = (o) => ({ calendar_id: 'local', title: '일정', note: '', location: '', category: '', all_day: false, rrule: null, exdates: [], parent_id: null, recur_on: null, ...o });
async function connectCal(ws, email, grant = [SCOPE_CAL]) {
  const r = await call(ws, 'connect', { provider: 'google', account: email });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(new URL(r.data.authUrl).searchParams.get('scope').split(' ').includes(SCOPE_CAL));
  assert.equal(new URL(r.data.authUrl).searchParams.get('login_hint'), email);
  assert.equal((await fetch(fake.authorize(r.data.authUrl, email, { grant }))).status, 200);
  return GA.accountIdOf(email);
}

test('① 내 일정 — 저장·이번만 수정·skip·split·delete, 창 거르기, 상한·잘못된 값', async () => {
  const ws = await company();
  const D = '2026-12-07'; // 월요일
  // 빈 회사 — 내 일정 캘린더 하나, 계정 없음
  const empty = await list(ws, '2026-12-01', '2027-01-01');
  assert.deepEqual(empty.data, { events: [], calendars: [{ id: 'local', name: '', kind: 'local', account: null, color: 0, writable: true }], accounts: [] });
  let r = await write(ws, 'save', row({ id: 'w1', title: '주간 회의', starts_at: at(D, '10:00'), ends_at: at(D, '11:00'), rrule: 'FREQ=WEEKLY' }));
  assert.equal(r.status, 200); assert.equal(r.data.ok, true); assert.equal(r.data.event.id, 'w1'); assert.equal(r.data.event.can_edit, true); assert.equal(r.data.event.crew, null);
  await write(ws, 'save', row({ id: 'one', title: '치과', starts_at: at('2026-12-09', '09:30'), ends_at: at('2026-12-09', '10:00') }));
  await write(ws, 'save', row({ id: 'all', title: '출장', all_day: true, starts_at: new Date(kstStart('2026-12-10')).toISOString(), ends_at: new Date(kstStart('2026-12-12')).toISOString() }));
  // 이번만 수정 — 원본 exdates에 그 날
  await write(ws, 'save', row({ id: 'w1-x', title: '주간 회의(변경)', starts_at: at('2026-12-15', '14:00'), ends_at: at('2026-12-15', '15:00'), parent_id: 'w1', recur_on: '2026-12-14' }));
  const l = await list(ws, '2026-12-01', '2027-01-01');
  assert.deepEqual(l.data.events.map((e) => e.id).sort(), ['all', 'one', 'w1', 'w1-x']);
  const w1 = l.data.events.find((e) => e.id === 'w1');
  assert.deepEqual(w1.exdates, ['2026-12-14']);
  for (const k of ['id', 'calendar_id', 'title', 'note', 'location', 'category', 'all_day', 'starts_at', 'ends_at', 'rrule', 'exdates', 'parent_id', 'recur_on', 'crew', 'can_edit', 'updated_at']) assert.ok(k in w1, `일정에 ${k} 없음`);
  // 창 거르기 — 반복 없는 일정은 창 밖이면 빠지고, 반복 원본은 남는다
  const later = await list(ws, '2027-03-01', '2027-04-01');
  assert.deepEqual(later.data.events.map((e) => e.id), ['w1']);
  // skip
  await write(ws, 'skip', { id: 'w1', day: '2026-12-21' });
  // split 뒤쪽의 '이번만 수정' 줄(1/4 → 1/5)은 split과 함께 사라져야 한다
  await write(ws, 'save', row({ id: 'w1-y', title: '주간 회의(1월 변경)', starts_at: at('2027-01-05', '14:00'), ends_at: at('2027-01-05', '15:00'), parent_id: 'w1', recur_on: '2027-01-04' }));
  // split — 2026-12-28부터 끊고 새 원본(next)
  r = await write(ws, 'split', { id: 'w1', day: '2026-12-28', next: row({ id: 'w2', title: '주간 회의 2', starts_at: at('2026-12-28', '16:00'), ends_at: at('2026-12-28', '17:00'), rrule: 'FREQ=WEEKLY' }) });
  assert.equal(r.status, 200); assert.equal(r.data.event.id, 'w2');
  const after = (await list(ws, '2026-12-01', '2027-02-01')).data.events;
  const occ = expand(after, kstStart('2026-12-01'), kstStart('2027-02-01')).filter((o) => o.title.startsWith('주간'));
  assert.deepEqual(occ.map((o) => `${kstDay(o.start)} ${o.title}`), [
    '2026-12-07 주간 회의', '2026-12-15 주간 회의(변경)', '2026-12-28 주간 회의 2', '2027-01-04 주간 회의 2', '2027-01-11 주간 회의 2', '2027-01-18 주간 회의 2', '2027-01-25 주간 회의 2']);
  assert.equal(after.find((e) => e.id === 'w1').rrule, 'FREQ=WEEKLY;UNTIL=20261227');
  // 첫 회차 이전에서 split — 원본째 사라진다(수정 줄까지)
  await write(ws, 'split', { id: 'w1', day: '2026-12-01' });
  assert.ok(!(await list(ws, '2026-12-01', '2027-02-01')).data.events.some((e) => e.id === 'w1' || e.id === 'w1-x'));
  // delete — 원본을 지우면 이번만 수정 줄도
  await write(ws, 'save', row({ id: 'w3', title: '스탠드업', starts_at: at(D, '09:00'), ends_at: at(D, '09:15'), rrule: 'FREQ=DAILY' }));
  await write(ws, 'save', row({ id: 'w3-x', title: '스탠드업(늦게)', starts_at: at('2026-12-08', '10:00'), ends_at: at('2026-12-08', '10:15'), parent_id: 'w3', recur_on: '2026-12-08' }));
  assert.deepEqual((await write(ws, 'delete', { id: 'w3' })).data, { ok: true });
  assert.ok(!(await list(ws, '2026-12-01', '2027-01-01')).data.events.some((e) => e.id.startsWith('w3')));
  // 오류 계약
  const bad = async (action, data, status, code) => { const x = await write(ws, action, data); assert.equal(x.status, status, `${action} ${JSON.stringify(data)} → ${x.status}`); assert.equal(x.data.errorCode, code); };
  await bad('save', row({ id: 'b', title: '  ', starts_at: at(D, '10:00'), ends_at: at(D, '11:00') }), 400, 'calendar_invalid');
  await bad('save', row({ id: 'b', title: 'x', starts_at: at(D, '11:00'), ends_at: at(D, '10:00') }), 400, 'calendar_invalid');
  await bad('save', row({ id: 'b', title: 'x', starts_at: at(D, '10:00'), ends_at: at(D, '11:00'), rrule: 'FREQ=YEARLY' }), 400, 'calendar_invalid');
  await bad('save', row({ id: 'b/../x', title: 'x', starts_at: at(D, '10:00'), ends_at: at(D, '11:00') }), 400, 'calendar_invalid');
  await bad('save', row({ id: 'b', title: 'x', starts_at: at(D, '10:00'), ends_at: at(D, '11:00'), parent_id: 'nope', recur_on: D }), 404, 'calendar_not_found');
  await bad('delete', { id: 'nope' }, 404, 'calendar_not_found');
  await bad('skip', { id: 'one', day: D }, 400, 'calendar_invalid');
  await bad('frobnicate', { id: 'one' }, 400, 'calendar_invalid');
  assert.equal((await list(ws, '2026-01-01', '2027-02-06')).status, 400, '400일 넘는 창');
  assert.equal((await list(ws, '2026-02-30', '2026-03-05')).status, 400);
  assert.equal((await list(ws, '2026-03-05', '2026-03-05')).status, 400);
  assert.equal((await list(ws, '2026-01-01', '2027-02-05')).status, 200, '정확히 400일은 된다');
  // 파일 위치 — 회사 폴더 calendar/events.json
  const file = await readJson(join(paths(ws).root, 'calendar', 'events.json'), null);
  assert.ok(file.events.some((e) => e.id === 'one'));
  // CSRF·메서드
  assert.equal((await call(ws, 'write', { action: 'delete', data: { id: 'one' } }, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.ok(file.events.some((e) => e.id === 'one'));
  assert.equal((await call(ws, 'write')).status, 405);
  assert.equal((await call(ws, 'nope')).status, 404);
});

function seedGoogle(email) {
  const u = fake.user(email);
  const cal = u.cal.events.get(email);
  const add = (e) => { cal.set(e.id, { status: 'confirmed', organizer: { email, self: true }, ...e }); return e; };
  add({ id: 'single1', summary: '파트너 미팅', start: { dateTime: '2026-12-09T14:00:00+09:00', timeZone: 'Asia/Seoul' }, end: { dateTime: '2026-12-09T15:30:00+09:00', timeZone: 'Asia/Seoul' }, extendedProperties: { private: { argoCategory: '영업', argoCrew: 'harin-cx' } } });
  add({ id: 'allday1', summary: '부산 출장', start: { date: '2026-12-10' }, end: { date: '2026-12-12' } });
  add({ id: 'weekly1', summary: '주간 회의', start: { dateTime: '2026-12-07T10:00:00+09:00', timeZone: 'Asia/Seoul' }, end: { dateTime: '2026-12-07T11:00:00+09:00', timeZone: 'Asia/Seoul' }, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] });
  // 취소 회차(12/14)와 수정 회차(12/21 → 12/22 14시)
  add({ id: 'weekly1_20261214T010000Z', recurringEventId: 'weekly1', status: 'cancelled', originalStartTime: { dateTime: '2026-12-14T10:00:00+09:00' }, start: { dateTime: '2026-12-14T10:00:00+09:00' }, end: { dateTime: '2026-12-14T11:00:00+09:00' } });
  add({ id: 'weekly1_20261221T010000Z', recurringEventId: 'weekly1', summary: '주간 회의(변경)', originalStartTime: { dateTime: '2026-12-21T10:00:00+09:00', timeZone: 'Asia/Seoul' }, start: { dateTime: '2026-12-22T14:00:00+09:00', timeZone: 'Asia/Seoul' }, end: { dateTime: '2026-12-22T15:00:00+09:00', timeZone: 'Asia/Seoul' } });
  // 화면이 못 펴는 규칙(COUNT)
  add({ id: 'count1', summary: '집중 교육', start: { dateTime: '2026-12-08T09:00:00+09:00', timeZone: 'Asia/Seoul' }, end: { dateTime: '2026-12-08T10:00:00+09:00', timeZone: 'Asia/Seoul' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] });
  // 읽기 전용 캘린더
  u.cal.list.set('team#holiday@group.v.calendar.google.com', { id: 'team#holiday@group.v.calendar.google.com', summary: 'Team holidays', accessRole: 'reader', colorId: '6' });
  u.cal.events.set('team#holiday@group.v.calendar.google.com', new Map([['h1', { id: 'h1', status: 'confirmed', summary: '팀 워크숍', start: { date: '2026-12-18' }, end: { date: '2026-12-19' }, organizer: { email: 'team@x', self: false } }]]));
}

test('② 구글 목록 — 모양·반복 원본·취소/수정 회차·못 펴는 규칙·읽기 전용', async () => {
  const ws = await company();
  seedGoogle('cal@corp.com');
  const A = await connectCal(ws, 'cal@corp.com');
  const l = await list(ws, '2026-12-01', '2027-01-01');
  assert.equal(l.status, 200, JSON.stringify(l.data));
  assert.deepEqual(l.data.accounts, [{ id: A, provider: 'google', email: 'cal@corp.com', status: 'connected' }]);
  const cals = l.data.calendars;
  assert.equal(cals[0].id, 'local');
  const main = cals.find((c) => c.name === 'cal@corp.com'), hol = cals.find((c) => c.name === 'Team holidays');
  assert.deepEqual({ ...main, id: undefined }, { id: undefined, name: 'cal@corp.com', kind: 'google', account: 'cal@corp.com', color: 3, writable: true });
  assert.equal(hol.writable, false);
  assert.deepEqual(CAL.parseCalKey(hol.id), { acct: A, calId: 'team#holiday@group.v.calendar.google.com', key: hol.id });
  const ev = Object.fromEntries(l.data.events.map((e) => [e.title, e]));
  assert.equal(ev['파트너 미팅'].category, '영업'); assert.equal(ev['파트너 미팅'].crew, 'harin-cx'); assert.equal(ev['파트너 미팅'].can_edit, true);
  assert.equal(ev['부산 출장'].all_day, true);
  assert.equal(ev['부산 출장'].starts_at, new Date(kstStart('2026-12-10')).toISOString()); assert.equal(ev['부산 출장'].ends_at, new Date(kstStart('2026-12-12')).toISOString());
  assert.equal(ev['주간 회의'].rrule, 'FREQ=WEEKLY'); assert.deepEqual(ev['주간 회의'].exdates, ['2026-12-14']);
  assert.equal(ev['주간 회의(변경)'].parent_id, ev['주간 회의'].id); assert.equal(ev['주간 회의(변경)'].recur_on, '2026-12-21');
  assert.equal(ev['팀 워크숍'].can_edit, false);
  const edu = l.data.events.filter((e) => e.title === '집중 교육');
  assert.equal(edu.length, 3); assert.ok(edu.every((e) => e.rrule === null && e.can_edit === false));
  // 화면 펼침 = 구글의 실제 회차
  const lo = kstStart('2026-12-01'), hi = kstStart('2027-01-01');
  const mine = expand(l.data.events.filter((e) => e.calendar_id === main.id), lo, hi).map((o) => `${o.start}|${o.title}`);
  assert.deepEqual(mine, fake.truth('cal@corp.com', 'cal@corp.com', lo, hi).map((o) => `${o.start}|${o.title}`));
  assert.deepEqual(fake.st.unexpected, []);
});

test('③ 구글 쓰기 — 만들기·고치기·옮기기·이번만 수정·skip·split·delete·읽기 전용', async () => {
  const ws = await company();
  seedGoogle('w@corp.com');
  const A = await connectCal(ws, 'w@corp.com');
  let l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  const main = l.calendars.find((c) => c.name === 'w@corp.com').id, hol = l.calendars.find((c) => c.name === 'Team holidays').id;
  const evs = () => fake.user('w@corp.com').cal.events.get('w@corp.com');
  // 만들기(반복 + 종료일 + 빼는 날)
  let r = await write(ws, 'save', row({ id: 'new-uuid-1', calendar_id: main, title: '스탠드업', category: '회의', starts_at: at('2026-12-07', '09:00'), ends_at: at('2026-12-07', '09:15'), rrule: 'FREQ=DAILY;UNTIL=20261211', exdates: ['2026-12-09'] }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sid = r.data.event.id;
  assert.equal(CAL.parseEventKey(sid).key, main);
  const g = evs().get(CAL.parseEventKey(sid).eventId);
  assert.deepEqual(g.recurrence, ['RRULE:FREQ=DAILY;UNTIL=20261211T145959Z', 'EXDATE:20261209T000000Z']);
  assert.equal(g.start.timeZone, 'Asia/Seoul'); assert.equal(g.extendedProperties.private.argoCategory, '회의');
  const days = () => fake.truth('w@corp.com', 'w@corp.com', kstStart('2026-12-01'), kstStart('2027-01-01')).filter((o) => o.title.startsWith('스탠드업')).map((o) => kstDay(o.start));
  assert.deepEqual(days(), ['2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11']);
  // 고치기 — 반복 끄기(PUT에 recurrence 없음)
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  const back = l.events.find((e) => e.id === sid);
  assert.equal(back.rrule, 'FREQ=DAILY;UNTIL=20261211'); assert.deepEqual(back.exdates, ['2026-12-09']);
  // 이번만 수정(12/10 → 12/10 13시) — 그 회차만 바뀐다
  r = await write(ws, 'save', row({ id: 'x-uuid', calendar_id: main, title: '스탠드업(오후)', starts_at: at('2026-12-10', '13:00'), ends_at: at('2026-12-10', '13:15'), parent_id: sid, recur_on: '2026-12-10' }));
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.event.parent_id, sid); assert.equal(r.data.event.recur_on, '2026-12-10');
  assert.deepEqual(days(), ['2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11']);
  assert.ok(fake.truth('w@corp.com', 'w@corp.com', kstStart('2026-12-10'), kstStart('2026-12-11')).some((o) => o.title === '스탠드업(오후)'));
  // skip 12/8
  assert.deepEqual((await write(ws, 'skip', { id: sid, day: '2026-12-08' })).data, { ok: true });
  assert.deepEqual(days(), ['2026-12-07', '2026-12-10', '2026-12-11']);
  assert.equal((await write(ws, 'skip', { id: sid, day: '2026-12-08' })).data.errorCode, 'calendar_not_found', '이미 뺀 회차');
  // split 12/10 이후 — 그 뒤의 '이번만 수정' 회차(12/10 오후)도 사라진다(떨어진 예외가 남지 않게)
  r = await write(ws, 'save', row({ id: 'x-uuid2', calendar_id: main, title: '스탠드업(11일 늦게)', starts_at: at('2026-12-11', '11:00'), ends_at: at('2026-12-11', '11:15'), parent_id: sid, recur_on: '2026-12-11' }));
  assert.equal(r.status, 200);
  // split 12/11 — UNTIL이 12/10으로
  r = await write(ws, 'split', { id: sid, day: '2026-12-11' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(days(), ['2026-12-07', '2026-12-10']);
  assert.ok(![...evs().values()].some((e) => e.summary === '스탠드업(11일 늦게)' && e.status !== 'cancelled'), 'split 뒤의 수정 회차가 남았다');
  assert.ok([...evs().values()].some((e) => e.summary === '스탠드업(오후)' && e.status !== 'cancelled'), 'split 앞의 수정 회차가 지워졌다');
  // 화면 펼침 = 구글 실제 회차(취소·수정·split을 거친 뒤에도)
  const lo = kstStart('2026-12-01'), hi = kstStart('2027-01-01');
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.deepEqual(expand(l.events.filter((e) => e.calendar_id === main), lo, hi).map((o) => `${o.start}|${o.title}`), fake.truth('w@corp.com', 'w@corp.com', lo, hi).map((o) => `${o.start}|${o.title}`));
  // 고치기 — 제목·종일로
  r = await write(ws, 'save', row({ id: l.events.find((e) => e.title === '파트너 미팅').id, calendar_id: main, title: '파트너 미팅(장소 변경)', location: '본사', starts_at: at('2026-12-09', '15:00'), ends_at: at('2026-12-09', '16:00') }));
  assert.equal(r.status, 200);
  assert.equal(evs().get('single1').summary, '파트너 미팅(장소 변경)'); assert.equal(evs().get('single1').location, '본사');
  assert.equal(evs().get('single1').extendedProperties.private.argoCrew, undefined, '사람이 고친 일정에 에이전트 표지가 남았다');
  // 내 일정 → 구글로 옮기기, 구글 → 내 일정으로 옮기기
  await write(ws, 'save', row({ id: 'loc1', title: '개인 일정', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00') }));
  r = await write(ws, 'save', row({ id: 'loc1', calendar_id: main, title: '개인 일정', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00') }));
  assert.equal(r.status, 200);
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.ok(!l.events.some((e) => e.id === 'loc1'), '옮긴 내 일정이 남았다');
  const moved = l.events.find((e) => e.title === '개인 일정');
  assert.equal(moved.calendar_id, main);
  r = await write(ws, 'save', row({ id: moved.id, calendar_id: 'local', title: '개인 일정', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00') }));
  assert.equal(r.status, 200);
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.deepEqual(l.events.filter((e) => e.title === '개인 일정').map((e) => e.calendar_id), ['local']);
  // 반복 원본을 다른 캘린더로 옮기기는 거절(예외 회차를 잃지 않게)
  await write(ws, 'save', row({ id: 'locr', title: '내 반복', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00'), rrule: 'FREQ=DAILY' }));
  assert.equal((await write(ws, 'save', row({ id: 'locr', calendar_id: main, title: '내 반복', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00'), rrule: 'FREQ=DAILY' }))).data.errorCode, 'calendar_invalid');
  const gw = l.events.find((e) => e.title === '주간 회의');
  assert.equal((await write(ws, 'save', { ...gw, calendar_id: 'local' })).data.errorCode, 'calendar_invalid');
  // 반복 일정의 제목만 고치면 구글 원래 규칙 줄(BYDAY)을 다시 쓰지 않는다
  assert.equal((await write(ws, 'save', { ...gw, title: '주간 회의(이름만)' })).status, 200);
  assert.equal(evs().get('weekly1').recurrence[0], 'RRULE:FREQ=WEEKLY;BYDAY=MO');
  // 읽기 전용 캘린더 — 만들기·지우기 forbidden, 구글에 쓰기 요청이 가지 않는다
  const n0 = fake.st.reqs.filter((q) => q.method !== 'GET').length;
  r = await write(ws, 'save', row({ id: 'h-new', calendar_id: hol, title: 'x', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00') }));
  assert.equal(r.status, 403); assert.equal(r.data.errorCode, 'calendar_forbidden');
  r = await write(ws, 'delete', { id: l.events.find((e) => e.title === '팀 워크숍').id });
  assert.equal(r.data.errorCode, 'calendar_forbidden');
  assert.equal(fake.st.reqs.filter((q) => q.method !== 'GET').length, n0);
  // 없는 캘린더·없는 일정
  assert.equal((await write(ws, 'save', row({ id: 'z', calendar_id: CAL.calKey(A, 'nope@x'), title: 'x', starts_at: at('2026-12-16', '09:00'), ends_at: at('2026-12-16', '10:00') }))).data.errorCode, 'calendar_not_found');
  assert.equal((await write(ws, 'delete', { id: `${main}~doesnotexist` })).data.errorCode, 'calendar_not_found');
  // 다른 회사 계정의 캘린더 키 — 이 회사에서는 없다
  const ws2 = await company();
  assert.equal((await write(ws2, 'delete', { id: sid })).data.errorCode, 'calendar_not_found');
  // delete(반복 원본) — 수정 회차까지 사라진다
  assert.deepEqual((await write(ws, 'delete', { id: sid })).data, { ok: true });
  assert.deepEqual(days(), []);
  assert.deepEqual(fake.st.unexpected, []);
});

test('④ 계정 — 만료는 reauth + 기본 캘린더 자리, 요청 제한은 error, 범위 없는 계정 제외, 커넥터 재사용, 다른 계정 섞임 없음', async () => {
  const ws = await company();
  fake.user('a@cal.com'); fake.user('b@cal.com');
  fake.user('a@cal.com').cal.events.get('a@cal.com').set('ea', { id: 'ea', status: 'confirmed', summary: 'A 일정', start: { dateTime: '2026-12-09T10:00:00+09:00' }, end: { dateTime: '2026-12-09T11:00:00+09:00' } });
  fake.user('b@cal.com').cal.events.get('b@cal.com').set('eb', { id: 'eb', status: 'confirmed', summary: 'B 일정', start: { dateTime: '2026-12-09T10:00:00+09:00' }, end: { dateTime: '2026-12-09T11:00:00+09:00' } });
  const A = await connectCal(ws, 'a@cal.com');
  // b는 google-calendar 커넥터로만 연결돼 있다 — 다시 묻지 않는다
  const t = fake.mint('b@cal.com', [SCOPE_CAL]);
  const file = join(paths(ws).root, CONNECTOR_SECRETS_BASE);
  const s = await readJson(file, {});
  s.servers = { 'google-calendar': { url: 'https://calendarmcp.googleapis.com/mcp/v1', status: 'connected', authRequired: true, client: { client_id: fake.clientId, client_secret: fake.clientSecret }, tokens: { access_token: t.access, refresh_token: t.refresh } } };
  await writeJsonAtomic(file, s);
  // 메일만 받은 계정은 캘린더에 나오지 않는다
  const er = new Request(`http://x/api/companies/${ws}/email/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const st = await (await emailRoute.POST(er, { params: Promise.resolve({ ws, op: 'start' }) })).json();
  await fetch(fake.authorize(st.url, 'mailonly@cal.com', { grant: [SCOPE_MAIL] }));
  let l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.deepEqual(l.accounts.map((a) => `${a.email}:${a.status}`).sort(), ['a@cal.com:connected', 'b@cal.com:connected']);
  for (const e of l.events.filter((x) => x.calendar_id !== 'local')) {
    const acct = CAL.parseCalKey(CAL.parseEventKey(e.id).key).acct;
    assert.equal(e.title, acct === A ? 'A 일정' : 'B 일정', '계정 섞임');
  }
  // 만료(철회) — reauth + 기본 캘린더 자리, 다른 계정은 그대로
  fake.revoke('a@cal.com');
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.equal(l.accounts.find((a) => a.email === 'a@cal.com').status, 'reauth');
  assert.ok(l.calendars.some((c) => c.account === 'a@cal.com' && c.writable === false), '만료 계정의 자리가 없어 다시 연결을 못 누른다');
  assert.ok(l.events.some((e) => e.title === 'B 일정') && !l.events.some((e) => e.title === 'A 일정'));
  // 두 번째 읽기 — 이미 죽은 권한(구글을 부르지 않는 길)에서도 자리가 남는다
  const nReq = fake.st.reqs.filter((q) => q.auth && q.path.startsWith('/calendar')).length;
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.equal(l.accounts.find((a) => a.email === 'a@cal.com').status, 'reauth');
  assert.ok(l.calendars.some((c) => c.account === 'a@cal.com' && c.writable === false), '두 번째 읽기에서 만료 계정 자리가 사라졌다');
  assert.ok(fake.st.reqs.filter((q) => q.auth && q.path.startsWith('/calendar')).length > nReq);
  // 요청 제한 — error, 다른 계정 영향 없음
  fake.st.rate.set('b@cal.com', 9);
  CAL._calendarCacheClear();
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.deepEqual(l.accounts.find((a) => a.email === 'b@cal.com'), { id: GA.accountIdOf('b@cal.com'), provider: 'google', email: 'b@cal.com', status: 'error', retryAfter: 9 });
  fake.st.rate.clear();
  // 다시 연결하면 connected
  await connectCal(ws, 'a@cal.com');
  l = (await list(ws, '2026-12-01', '2027-01-01')).data;
  assert.equal(l.accounts.find((a) => a.email === 'a@cal.com').status, 'connected');
  assert.equal((await call(ws, 'connect', { provider: 'outlook' })).data.errorCode, 'calendar_invalid');
  assert.deepEqual(fake.st.unexpected, []);
});

test('④ 구글 규칙 변환 — 화면이 펼 수 있는 것만 원본으로', () => {
  const f = CAL.fromGoogleRecurrence;
  assert.deepEqual(f(['RRULE:FREQ=WEEKLY;BYDAY=MO'], '2026-12-07'), { rrule: 'FREQ=WEEKLY', exdates: [] });
  assert.equal(f(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'], '2026-12-07'), null);
  assert.equal(f(['RRULE:FREQ=WEEKLY;BYDAY=TU'], '2026-12-07'), null);
  assert.equal(f(['RRULE:FREQ=DAILY;COUNT=3'], '2026-12-07'), null);
  assert.equal(f(['RRULE:FREQ=YEARLY'], '2026-12-07'), null);
  assert.equal(f(['RRULE:FREQ=DAILY', 'RDATE:20261225'], '2026-12-07'), null);
  assert.deepEqual(f(['RRULE:FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=7;UNTIL=20270630T145959Z'], '2026-12-07'), { rrule: 'FREQ=MONTHLY;INTERVAL=2;UNTIL=20270630', exdates: [] });
  assert.deepEqual(f(['RRULE:FREQ=DAILY;UNTIL=20261231', 'EXDATE;VALUE=DATE:20261209,20261210', 'EXDATE;TZID=Asia/Seoul:20261211T090000'], '2026-12-07'), { rrule: 'FREQ=DAILY;UNTIL=20261231', exdates: ['2026-12-09', '2026-12-10', '2026-12-11'] });
  // 왕복 — 화면 규칙 → 구글 줄 → 화면 규칙
  for (const [rule, all] of [['FREQ=DAILY', false], ['FREQ=WEEKLY;INTERVAL=2;UNTIL=20270131', false], ['FREQ=MONTHLY;UNTIL=20271207', true]]) {
    const r = { rrule: rule, all_day: all, starts_at: all ? new Date(kstStart('2026-12-07')).toISOString() : at('2026-12-07', '23:30'), exdates: ['2026-12-21'] };
    const back = f(CAL.toGoogleRecurrence(r), '2026-12-07');
    assert.equal(back.rrule, rule);
  }
});

test('⑤ 무작위(시드 고정 500회) — 반복 일정 skip·이번만 수정·split 뒤 화면 펼침 = 기준(내 일정)·구글 실제 회차', async () => {
  const ws = await company();
  fake.user('prop@cal.com');
  await connectCal(ws, 'prop@cal.com');
  const l0 = (await list(ws, '2026-12-01', '2027-03-01')).data;
  const gcal = l0.calendars.find((c) => c.account === 'prop@cal.com').id;
  let seed = 9122026;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  const lo = kstStart('2026-12-01'), hi = kstStart('2027-03-01');
  const ref = new Map(); // 내 일정 기준 모델: id → { title, start, len, freq, interval, until, ex:Set, moved: Map(day → {start,title}) }
  const refOcc = () => {
    const out = [];
    for (const [, s] of ref) {
      const d0 = kstDay(s.start);
      for (const day of seriesDays(d0, { freq: s.freq, interval: s.interval, until: s.until }, '2026-11-01', '2027-03-01')) {
        if (s.ex.has(day)) continue;
        const m = s.moved.get(day);
        const st = m ? m.start : s.start + dayDiff(d0, day) * DAY;
        if (st < hi && st + s.len > lo) out.push(`${st}|${m ? m.title : s.title}`);
      }
    }
    return out.sort();
  };
  let checks = 0, seriesN = 0;
  const live = { local: [], google: [] };
  for (let step = 0; step < 500; step++) {
    const where = rnd(2) ? 'local' : 'google';
    const cal = where === 'local' ? 'local' : gcal;
    const op = rnd(6);
    if (op === 0 || !live[where].length) {
      const d = addDays('2026-12-01', rnd(40)), freq = ['DAILY', 'WEEKLY', 'MONTHLY'][rnd(3)], interval = 1 + rnd(2);
      const title = `S${++seriesN}`;
      const r = await write(ws, 'save', row({ id: `u-${seriesN}`, calendar_id: cal, title, starts_at: at(d, `${pad(8 + rnd(8))}:00`), ends_at: at(d, `${pad(17)}:00`), rrule: CAL.ruleString({ freq, interval }) }));
      assert.equal(r.status, 200, JSON.stringify(r.data));
      live[where].push({ id: r.data.event.id, title });
      if (where === 'local') ref.set(r.data.event.id, { title, start: Date.parse(r.data.event.starts_at), len: Date.parse(r.data.event.ends_at) - Date.parse(r.data.event.starts_at), freq, interval, until: null, ex: new Set(), moved: new Map() });
      continue;
    }
    const s = live[where][rnd(live[where].length)];
    const l = (await list(ws, '2026-12-01', '2027-03-01')).data;
    const master = l.events.find((e) => e.id === s.id);
    if (!master) { live[where] = live[where].filter((x) => x !== s); ref.delete(s.id); continue; }
    const occ = expand(l.events.filter((e) => e.id === s.id || e.parent_id === s.id), lo, hi).filter((o) => o.id === s.id);
    if (!occ.length) continue;
    const o = occ[rnd(occ.length)];
    if (op === 1) {
      assert.equal((await write(ws, 'skip', { id: s.id, day: o.occ })).status, 200);
      ref.get(s.id)?.ex.add(o.occ);
    } else if (op === 2) {
      const ns = o.start + (rnd(3) - 1) * 3600e3;
      const r = await write(ws, 'save', row({ id: `x-${step}`, calendar_id: cal, title: `${s.title}*`, starts_at: new Date(ns).toISOString(), ends_at: new Date(ns + 1800e3).toISOString(), parent_id: s.id, recur_on: o.occ }));
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const m = ref.get(s.id); if (m) { m.moved.set(o.occ, { start: ns, title: `${s.title}*` }); m.len2 = 1800e3; }
    } else if (op === 3) {
      assert.equal((await write(ws, 'split', { id: s.id, day: o.occ })).status, 200);
      const m = ref.get(s.id);
      if (m) {
        if (o.occ <= kstDay(m.start)) ref.delete(s.id);
        else { m.until = addDays(o.occ, -1); for (const d of [...m.moved.keys()]) if (d >= o.occ) m.moved.delete(d); for (const d of [...m.ex]) if (d >= o.occ) m.ex.delete(d); }
      }
    } else if (op === 4) {
      assert.equal((await write(ws, 'delete', { id: s.id })).status, 200);
      live[where] = live[where].filter((x) => x !== s); ref.delete(s.id);
    }
    // 매 단계 대조 — 내 일정: 기준 모델, 구글: 가짜 구글 실제 회차
    if (op >= 1 && op <= 5) {
      const after = (await list(ws, '2026-12-01', '2027-03-01')).data;
      const mine = expand(after.events.filter((e) => e.calendar_id === 'local'), lo, hi);
      // 이번만 수정 줄은 길이가 30분 — 기준 모델은 시작·제목만 본다
      assert.deepEqual(mine.map((x) => `${x.start}|${x.title}`).sort(), refOcc(), `step ${step} 내 일정 어긋남`);
      const g = expand(after.events.filter((e) => e.calendar_id === gcal), lo, hi).map((x) => `${x.start}|${x.title}`).sort();
      assert.deepEqual(g, fake.truth('prop@cal.com', 'prop@cal.com', lo, hi).map((x) => `${x.start}|${x.title}`).sort(), `step ${step} 구글 어긋남`);
      checks++;
    }
  }
  assert.ok(checks >= 200, `대조 ${checks}회`);
  assert.deepEqual(fake.st.unexpected, []);
});
