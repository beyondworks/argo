// 데크 위젯의 순수 규칙(시험이 직접 부른다) — 루틴 상태 점, 할 일 기한 표시.

const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** 오늘 도는 루틴인가 — 매일은 늘, 매주는 요일(dow: 0=일 … 6=토)이 같을 때. 모르는 종류는 매일로 본다 */
export function runsToday(r, now = new Date()) {
  const s = r?.schedule ?? {};
  if (s.type === 'weekly') return Number(s.dow) === now.getDay();
  return true;
}

/**
 * 루틴 상태 점(유건 2026-12-08 「루틴 모듈에 시간 앞에 … 상태 알 수 있는 점」):
 *  fail = 마지막 실행 실패 · next = 오늘 아직 안 돈 시각이 남음 · done = 오늘 돌았고 성공 · later = 오늘은 없음(또는 지난 시각)
 */
export function routineState(r, now = new Date()) {
  if (r?.lastOk === false) return 'fail';
  const times = (r?.schedule?.times?.length ? r.schedule.times : [r?.schedule?.time]).filter(Boolean);
  const today = runsToday(r, now);
  if (today && times.some((t) => t > hm(now))) return 'next';
  const last = r?.lastRun ? new Date(r.lastRun) : null;
  if (today && last && sameDay(last, now) && r.lastOk !== false) return 'done';
  return 'later';
}

/** 다음 시각 순으로(오늘 남은 것 먼저) */
export function sortRoutines(list, now = new Date()) {
  const rank = { fail: 0, next: 1, done: 2, later: 3 };
  const first = (r) => ((r.schedule?.times?.length ? r.schedule.times : [r.schedule?.time]).filter(Boolean).sort()[0] ?? '99:99');
  return [...list].sort((a, b) => rank[routineState(a, now)] - rank[routineState(b, now)] || first(a).localeCompare(first(b)));
}

/** 할 일 기한 표시 — 'over'(지남) · 'today' · 'soon'(3일 안) · null */
export function dueState(due, now = new Date()) {
  if (!due) return null;
  const d = new Date(`${String(due).slice(0, 10)}T23:59:59`);
  if (Number.isNaN(d.getTime())) return null;
  if (d < now) return sameDay(d, now) ? 'today' : 'over';
  if (sameDay(d, now)) return 'today';
  return d - now < 3 * 86_400_000 ? 'soon' : null;
}
