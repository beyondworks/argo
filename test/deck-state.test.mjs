// 데크 위젯 규칙(app/c/[ws]/deck-state.mjs) — 루틴 상태 점·정렬·할 일 기한
import test from 'node:test';
import assert from 'node:assert/strict';
import { routineState, sortRoutines, dueState } from '../app/c/[ws]/deck-state.mjs';

const now = new Date(2026, 11, 8, 12, 0); // 화요일 12:00
const r = (o) => ({ enabled: true, schedule: { type: 'daily', time: '09:00' }, lastRun: null, lastOk: null, ...o });

test('루틴 상태: 실패 > 오늘 남음 > 오늘 돎 > 오늘 없음', () => {
  assert.equal(routineState(r({ lastOk: false, schedule: { type: 'daily', time: '18:00' } }), now), 'fail');
  assert.equal(routineState(r({ schedule: { type: 'daily', time: '18:00' } }), now), 'next');
  assert.equal(routineState(r({ lastRun: new Date(2026, 11, 8, 9, 0).toISOString(), lastOk: true }), now), 'done');
  assert.equal(routineState(r({}), now), 'later'); // 09:00이 지났고 오늘 안 돌았음
  assert.equal(routineState(r({ schedule: { type: 'weekly', time: '18:00', dow: 5 } }), now), 'later'); // 금요일만
  assert.equal(routineState(r({ schedule: { type: 'weekly', time: '18:00', dow: 2 } }), now), 'next'); // 화요일
  assert.equal(routineState(r({ schedule: { type: 'daily', times: ['08:00', '20:00'] } }), now), 'next');
});

test('루틴 정렬: 실패 먼저, 그다음 오늘 남은 것, 같은 상태는 이른 시각부터', () => {
  const list = [
    r({ id: 'a', schedule: { type: 'daily', time: '17:00' } }),
    r({ id: 'b', schedule: { type: 'daily', time: '13:30' } }),
    r({ id: 'c', lastOk: false }),
    r({ id: 'd', schedule: { type: 'weekly', time: '10:00', dow: 5 } }),
  ];
  assert.deepEqual(sortRoutines(list, now).map((x) => x.id), ['c', 'b', 'a', 'd']);
});

test('할 일 기한: 지남·오늘·곧·없음', () => {
  assert.equal(dueState('2026-12-07', now), 'over');
  assert.equal(dueState('2026-12-08', now), 'today');
  assert.equal(dueState('2026-12-10', now), 'soon');
  assert.equal(dueState('2026-12-30', now), null);
  assert.equal(dueState('', now), null);
  assert.equal(dueState('nope', now), null);
});
