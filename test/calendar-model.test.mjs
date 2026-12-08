// 캘린더(유건 2026-12-09 「좌측 레일에 '캘린더' 만들어서 Aimee & Lean-Office에 적용된 캘린더 형태와 똑같이 구현해줘.」)
// 모델 행동 — Lean Office calendar/model.js와 같은 계산(주·월 칸, 반복 전개, 겹침 배치, 줄 쌓기, 끌기 시각, 공휴일)과 Argo에서 더한 것(색·폼·샘플 쓰기).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../app/c/[ws]/calendar/model.mjs';
import { sampleList, sampleWrite, resetSample, calError } from '../app/c/[ws]/calendar/api.mjs';
import { CAL_DICT, calT, holidayName } from '../app/c/[ws]/calendar/dict.mjs';

test('월 격자 — 그달 1일이 든 주의 월요일부터 42칸, 주는 월요일 시작', () => {
  const g = M.monthGrid('2026-12-15');
  assert.equal(g.length, 42);
  assert.equal(g[0], '2026-11-30', '2026-12-01은 화요일 → 앞 월요일 11-30');
  assert.equal(M.weekday(g[0]), 0);
  assert.equal(g[41], '2027-01-10');
  assert.deepEqual(M.weekDays('2026-12-09'), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
  assert.equal(M.addMonths('2026-12-31', 1), '2027-01-01');
  assert.equal(M.dayDiff('2026-12-30', '2027-01-02'), 3);
});

test('기간 이동 — 월 ±1달, 주 ±7일, 일 ±1일, 목록 ±30일', () => {
  assert.equal(M.shift('month', '2026-12-09', -1), '2026-11-01');
  assert.equal(M.shift('week', '2026-12-09', 1), '2026-12-16');
  assert.equal(M.shift('day', '2026-12-09', -1), '2026-12-08');
  assert.equal(M.shift('list', '2026-12-09', 1), '2027-01-08');
  const [from, to] = M.windowOf('month', '2026-12-09');
  assert.equal(from, '2026-11-29'); assert.equal(to, '2027-01-12');
});

test('반복 전개 — 매주·매월(없는 날 건너뜀)·UNTIL·exdates·이번만 수정한 회차', () => {
  const at = (d, t) => new Date(Date.parse(`${d}T${t}:00+09:00`)).toISOString();
  const weekly = { id: 'w', title: '주간', starts_at: at('2026-12-01', '10:00'), ends_at: at('2026-12-01', '11:00'), rrule: 'FREQ=WEEKLY;UNTIL=20261229', exdates: ['2026-12-15'] };
  const moved = { id: 'm', title: '주간(변경)', starts_at: at('2026-12-09', '14:00'), ends_at: at('2026-12-09', '15:00'), parent_id: 'w', recur_on: '2026-12-08' };
  const occ = M.expand([weekly, moved], M.kstStart('2026-11-01'), M.kstStart('2027-01-31'));
  const days = occ.map((o) => o.occ ?? M.kstDay(o.start));
  assert.deepEqual(days, ['2026-12-01', '2026-12-09', '2026-12-22', '2026-12-29'], '12-08은 수정 회차로 옮겨지고 12-15는 빠지고 UNTIL 뒤는 없다');
  assert.equal(occ[0].series.id, 'w');
  assert.equal(occ[1].series, null, '수정한 회차는 한 건짜리');
  assert.deepEqual(M.seriesDays('2026-01-31', { freq: 'MONTHLY', interval: 1, until: null }, '2026-01-01', '2026-05-31'), ['2026-01-31', '2026-03-31', '2026-05-31'], '31일이 없는 달은 건너뛴다');
  assert.equal(M.ruleString({ freq: 'WEEKLY', interval: 2, until: '2026-12-31' }), 'FREQ=WEEKLY;INTERVAL=2;UNTIL=20261231');
  assert.deepEqual(M.parseRule('FREQ=WEEKLY;INTERVAL=2;UNTIL=20261231'), { freq: 'WEEKLY', interval: 2, until: '2026-12-31' });
  assert.equal(M.parseRule('FREQ=YEARLY'), null, '모르는 규칙은 null');
});

test('겹침 배치 — 겹치는 시간 일정은 열을 나누고, 이어지지 않으면 새 무리', () => {
  const pos = M.layoutDay([{ key: 'a', start: 540, end: 600 }, { key: 'b', start: 570, end: 630 }, { key: 'c', start: 600, end: 660 }, { key: 'd', start: 700, end: 720 }]);
  assert.deepEqual(pos.get('a'), { col: 0, cols: 2 });
  assert.deepEqual(pos.get('b'), { col: 1, cols: 2 });
  assert.deepEqual(pos.get('c'), { col: 0, cols: 2 }, 'a가 끝난 열을 다시 쓴다');
  assert.deepEqual(pos.get('d'), { col: 0, cols: 1 }, '겹침이 끊기면 혼자');
});

test('줄 쌓기 — 먼저 시작하고 긴 막대가 위 줄, 겹치지 않으면 같은 줄', () => {
  const lanes = M.packLanes([{ key: 'x', a: 0, b: 2 }, { key: 'y', a: 1, b: 1 }, { key: 'z', a: 3, b: 6 }, { key: 'w', a: 0, b: 6 }]);
  assert.equal(lanes.get('w'), 0);
  assert.equal(lanes.get('x'), 1);
  assert.equal(lanes.get('y'), 2);
  assert.equal(lanes.get('z'), 1, 'x와 겹치지 않아 같은 줄');
});

test('끌기 시각 — 15분 단위로 붙고, 하루 밖으로 나가지 않는다', () => {
  const H = 48;
  assert.equal(M.dropMinute(H * 10, H, 0, 60), 600, '10시 자리 = 600분');
  assert.equal(M.dropMinute(H * 10 + 5, H, 0, 60), 600, '7.5분 아래(6.25분)는 앞 15분 칸에 붙는다');
  assert.equal(M.dropMinute(H * 10 + 12, H, 0, 60), 615);
  assert.equal(M.dropMinute(H * 10, H, 30, 60), 570, '블록 안 잡은 자리(30분)만큼 빼서 시작');
  assert.equal(M.dropMinute(-200, H, 0, 60), 0);
  assert.equal(M.dropMinute(H * 30, H, 0, 90), 1350, '끝이 자정을 넘지 않게');
  const o = { start: M.localAt('2026-12-09', '10:00'), end: M.localAt('2026-12-09', '11:30') };
  const d = M.draftOf({ ...o, id: 'e', title: 't', all_day: false });
  const moved = M.movedDraft(d, o, { start: M.localAt('2026-12-10', '14:15') });
  assert.equal(moved.startDay, '2026-12-10'); assert.equal(moved.startTime, '14:15'); assert.equal(moved.endTime, '15:45', '길이는 그대로');
  assert.equal(M.movedDraft(d, o, { days: 2 }).startDay, '2026-12-11');
});

test('폼 — 빈 폼·저장값·종일 범위·저장 못 하는 이유', () => {
  const d = M.blankDraft({ day: '2026-12-09', min: 23 * 60 + 30, id: 'n1' });
  assert.equal(d.startTime, '23:30'); assert.equal(d.endTime, '23:59', '하루를 넘기지 않는다');
  assert.equal(M.problem(d), 'cal.error.title');
  const all = M.rowOf({ ...d, title: ' 출장 ', all_day: true, endDay: '2026-12-10' });
  assert.equal(all.title, '출장');
  assert.equal(all.starts_at, '2026-12-08T15:00:00.000Z', '종일 = 한국 자정');
  assert.equal(all.ends_at, '2026-12-10T15:00:00.000Z', '끝날 다음 날 자정까지');
  assert.equal(M.problem({ ...d, title: 'x', startTime: '10:00', endTime: '09:00', endDay: '2026-12-09' }), 'cal.error.time');
  assert.equal(M.problem({ ...d, title: 'x', freq: 'DAILY', until: '2026-12-01' }), 'cal.error.until');
});

test('공휴일 — 쉬는 날은 off, 기념일은 아님, 대체공휴일 이름', () => {
  assert.deepEqual(M.holidaysOn('2026-12-25'), [{ name: '크리스마스', off: true }]);
  assert.equal(M.holidaysOn('2026-12-24')[0].off, false, '크리스마스 이브는 기념일');
  assert.deepEqual(M.holidaysOn('2026-12-09'), []);
  const t = calT((k) => k, 'en');
  assert.equal(holidayName('쉬는 날 삼일절', t), 'Substitute holiday: Independence Movement Day');
  assert.equal(holidayName('새 공휴일', t), '새 공휴일', '사전에 없는 이름은 원본 그대로');
});

test('색 — 캘린더(서버 color 우선)·분류·에이전트, 정할 값이 없으면 null', () => {
  const cals = [{ id: 'g:work', color: 3 }, { id: 'local', color: null }];
  assert.equal(M.colorIndex({ calendar_id: 'g:work' }, 'calendar', cals), 3);
  assert.equal(M.colorIndex({ calendar_id: 'local' }, 'calendar', cals), M.hashIndex('k:local', 8));
  assert.equal(M.colorIndex({ category: '' }, 'category'), null);
  assert.equal(M.colorIndex({ crew: null }, 'agent'), null);
  assert.equal(M.colorIndex({ crew: 'doyun' }, 'agent'), M.colorIndex({ crew: 'doyun' }, 'agent'), '같은 에이전트 = 같은 색');
});

test('연속 월 보기 — 홀수 주 수, 가장 많이 보이는 달', () => {
  assert.deepEqual(M.weekFit(700, 124), { n: 5, h: 140 });
  assert.deepEqual(M.weekFit(500, 124), { n: 3, h: 166 }, '4주가 들어가도 홀수(3)로');
  assert.equal(M.dominantMonth('2026-11-30', 0, 100, 500), '2026-12');
});

test('샘플 쓰기 — 저장·이번만 빼기·이후 자르기·읽기 전용 캘린더 거절', () => {
  resetSample();
  const first = sampleList();
  assert.ok(first.events.length >= 10 && first.calendars.length >= 3 && first.accounts.length >= 2, '다중 계정 샘플');
  const n = first.events.length;
  sampleWrite('save', { id: 'new', calendar_id: 'local', title: '새 일정', starts_at: '2026-12-09T01:00:00Z', ends_at: '2026-12-09T02:00:00Z', exdates: [] });
  assert.equal(sampleList().events.length, n + 1);
  sampleWrite('skip', { id: 'ev-weekly', day: '2026-12-21' });
  assert.ok(sampleList().events.find((e) => e.id === 'ev-weekly').exdates.includes('2026-12-21'));
  assert.throws(() => sampleWrite('delete', { id: 'ev-off' }), /calendar_forbidden/, '읽기 전용(팀 휴일) 캘린더');
  assert.throws(() => sampleWrite('save', { id: 'x', title: '', starts_at: '2026-12-09T01:00:00Z', ends_at: '2026-12-09T02:00:00Z' }), /calendar_invalid/);
  sampleWrite('delete', { id: 'new' });
  assert.equal(sampleList().events.length, n);
  resetSample();
});

test('오류 키 — 서버가 경로 자체가 없으면(404) 미지원, 권한 거절은 forbidden', () => {
  assert.equal(calError({ status: 404 }), 'cal.error.unsupported');
  assert.equal(calError({ status: 403, data: { errorCode: 'calendar_forbidden' } }), 'cal.error.forbidden');
  assert.equal(calError({ status: 500 }), 'cal.error.request');
});

test('사전 — 모든 cal.* 키가 ko·en 둘 다, 화면에서 쓰는 키는 사전에 있다', () => {
  for (const [k, v] of Object.entries(CAL_DICT)) assert.ok(Array.isArray(v) && v.length === 2 && v[0] && v[1], `${k} ko/en`);
  const page = readFileSync(new URL('../app/c/[ws]/calendar/page.jsx', import.meta.url), 'utf8');
  const used = [...page.matchAll(/T\('(cal\.[A-Za-z.]+)'/g)].map((m) => m[1]);
  for (const k of used) assert.ok(CAL_DICT[k], `${k} 사전에 있음`);
  assert.doesNotMatch(page, /window\.(confirm|prompt)\(/);
  assert.doesNotMatch(page, /matchMedia\(/, '선호 묻기는 app/prefers.mjs 한 곳');
});

test('CSS — 왼쪽 색 띠 없음, hover는 (hover: hover) 안', () => {
  const css = readFileSync(new URL('../app/c/[ws]/calendar/calendar.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /border-left:\s*[2-9]px/, '두꺼운 왼쪽 테두리 없음');
  assert.doesNotMatch(css, /inset\s+[2-9]px\s+0\s+0/, '왼쪽 안쪽 그림자 띠 없음');
  const outside = css.replace(/@media \(hover: hover\) \{[^\n]*\}\s*\}/g, '');
  assert.doesNotMatch(outside, /:hover/, ':hover는 (hover: hover) 안에만');
});
