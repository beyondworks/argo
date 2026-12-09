// 데크 위젯 보드의 배치 규칙 — 순수 함수만. Aimee `src/renderer/src/lib/dashLayout.ts`(2026-11-29 main)를 그대로 옮겼다
// (유건 2026-12-08 「지금 Aimee 룩 + 위젯 기능을 Argo에 적용」). 바꾼 것은 위젯 이름표(MIN)와 저장본 검사(clean)뿐이다.
// 판: 줄(rows) → 열(12분의 몇, 한 줄 최대 4열) → 열 안에 위에서부터 쌓인 위젯. 그리기·끌기는 board.jsx가 한다.

export const SPAN = 12;
export const MAX_COLS = 4;
export const MAX_H = 1200;
export const STEP_H = 8;

/** 위젯마다 가장 좁은 폭(12분의 몇)과 가장 낮은 높이(px). 모르는 위젯은 FALLBACK. */
export const MIN = {
  memory: { w: 3, h: 150 }, // 글래스: 기억 수+최근 세 건(MemoryWidget) crew: { w: 3, h: 150 }, links: { w: 3, h: 150 }, mix: { w: 3, h: 150 },
  usage: { w: 4, h: 240 }, tasks: { w: 5, h: 240 }, team: { w: 3, h: 168 }, routines: { w: 3, h: 168 }, mailbox: { w: 3, h: 168 },
  recent: { w: 4, h: 140 }, daily: { w: 4, h: 160 }, todos: { w: 3, h: 168 }, queue: { w: 4, h: 168 },
  graph: { w: 3, h: 220 }, nameplate: { w: 3, h: 180 }, tokens: { w: 3, h: 96 },
};
const FALLBACK = { w: 4, h: 120 };
const minOf = (id) => MIN[id] ?? FALLBACK;
export const minW = (id) => minOf(id).w;
export const minH = (id) => minOf(id).h;
const colMin = (c) => Math.max(...c.items.map((i) => minW(i.id)));

export const ids = (rows) => rows.flatMap((r) => r.flatMap((c) => c.items.map((i) => i.id)));

/** n개 열의 폭: 되도록 고르게, 각자 최소 폭 이상, 합 12. */
export function evenWidths(cols) {
  const mins = cols.map(colMin);
  const base = Math.floor(SPAN / cols.length);
  const ws = cols.map((_, k) => base + (k < SPAN - base * cols.length ? 1 : 0));
  for (let k = 0; k < ws.length; k++)
    while (ws[k] < mins[k]) {
      let give = -1;
      for (let j = 0; j < ws.length; j++) if (j !== k && ws[j] > mins[j] && (give < 0 || ws[j] > ws[give])) give = j;
      if (give < 0) break;
      ws[give]--;
      ws[k]++;
    }
  return ws;
}

/** 이 열들이 한 줄에 들어가는가(열 수와 최소 폭). */
export const fits = (cols) => cols.length <= MAX_COLS && cols.reduce((s, c) => s + colMin(c), 0) <= SPAN;

/** 빈 열·줄을 버리고, 위젯이 여럿인 외톨이 열은 줄로 나누고, 폭을 맞춘다. */
export function tidy(rows) {
  const out = [];
  for (const row of rows) {
    const cols = row.filter((c) => c.items.length);
    if (!cols.length) continue;
    if (cols.length === 1 && cols[0].items.length > 1) {
      for (const it of cols[0].items) out.push([{ w: SPAN, items: [it] }]);
      continue;
    }
    if (cols.length === 1) {
      out.push([{ w: SPAN, items: cols[0].items }]);
      continue;
    }
    const sum = cols.reduce((s, c) => s + c.w, 0);
    const ok = sum === SPAN && cols.every((c) => c.w >= colMin(c));
    const ws = ok ? cols.map((c) => c.w) : evenWidths(cols);
    out.push(cols.map((c, k) => ({ ...c, w: ws[k] })));
  }
  return out;
}

const reEven = (cols) => {
  if (!cols.length) return cols;
  const ws = evenWidths(cols);
  return cols.map((c, k) => ({ ...c, w: ws[k] }));
};
const without = (rows, id) => rows.map((r) => r.map((c) => ({ ...c, items: c.items.filter((i) => i.id !== id) })));
/** 숨기기 — 판에서만 뺀다(지우는 것 없음, 「위젯 추가」로 되돌린다). */
export function remove(rows, id) {
  const next = without(rows, id);
  return tidy(next.map((r) => (r.some((c) => !c.items.length) ? reEven(r.filter((c) => c.items.length)) : r)));
}
/** 다시 놓기 — 맨 아래 새 줄, 전체 폭. */
export const append = (rows, id) => [...rows, [{ w: SPAN, items: [{ id }] }]];

/** 옮기기. drop = {kind:'row',row} 새 줄 | {kind:'col',row,col} 새 열 | {kind:'cell',row,col,index} 열 안. 번호는 옮기기 전 판 기준. */
export function move(rows, id, drop) {
  const cell = rows.flatMap((r) => r.flatMap((c) => c.items)).find((i) => i.id === id);
  if (!cell) return rows;
  const marked = rows.map((r) => r.map((c) => ({ w: c.w, items: [...c.items] })));
  if (drop.kind === 'row') marked.splice(drop.row, 0, [{ w: SPAN, items: ['here'] }]);
  else if (drop.kind === 'col') marked[drop.row]?.splice(drop.col, 0, { w: 0, items: ['here'] });
  else marked[drop.row]?.[drop.col]?.items.splice(drop.index, 0, 'here');
  const placed = marked.map((r) => {
    const cols = r.map((c) => ({ w: c.w, items: c.items.flatMap((i) => (i === 'here' ? [cell] : i.id === id ? [] : [i])) }));
    const changed = r.some((c) => c.w === 0) || cols.some((c) => !c.items.length);
    const kept = cols.filter((c) => c.items.length);
    return changed ? reEven(kept) : kept;
  });
  return tidy(placed);
}

/** 한 줄의 k-1열과 k열 경계를 delta(12분의 몇)만큼 옮긴다(합·최소 폭 유지). */
export function resizeCols(rows, r, k, delta) {
  const row = rows[r];
  if (!row || k <= 0 || k >= row.length) return rows;
  const a = row[k - 1];
  const b = row[k];
  const d = Math.max(colMin(a) - a.w, Math.min(b.w - colMin(b), Math.round(delta)));
  if (!d) return rows;
  return rows.map((x, i) => (i === r ? x.map((c, j) => (j === k - 1 ? { ...c, w: c.w + d } : j === k ? { ...c, w: c.w - d } : c)) : x));
}
export const equalCols = (rows, r) => rows.map((row, i) => (i === r ? reEven(row) : row));

export const snapH = (id, h) => Math.min(MAX_H, Math.max(minH(id), Math.round(h / STEP_H) * STEP_H));
/** 높이 정하기(8px 단위, 최소~1200) 또는 지우기(undefined = 내용만큼). */
export function setHeight(rows, id, h) {
  const v = h === undefined ? undefined : snapH(id, h);
  return rows.map((r) => r.map((c) => ({ ...c, items: c.items.map((i) => (i.id === id ? (v === undefined ? { id } : { id, h: v }) : i)) })));
}

export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 키보드 한 칸: ↑↓는 열 안에서, 끝이면 위·아래 줄로. ←→는 옆 열로(없으면 자리가 될 때 새 열). */
export function step(rows, id, dir) {
  const r = rows.findIndex((row) => row.some((c) => c.items.some((i) => i.id === id)));
  if (r < 0) return rows;
  const c = rows[r].findIndex((col) => col.items.some((i) => i.id === id));
  const col = rows[r][c];
  const k = col.items.findIndex((i) => i.id === id);
  const alone = rows[r].length === 1 && col.items.length === 1;
  if (dir === 'up') {
    if (k > 0) return move(rows, id, { kind: 'cell', row: r, col: c, index: k - 1 });
    if (alone) return r > 0 ? move(rows, id, { kind: 'row', row: r - 1 }) : rows;
    return move(rows, id, { kind: 'row', row: r });
  }
  if (dir === 'down') {
    if (k < col.items.length - 1) return move(rows, id, { kind: 'cell', row: r, col: c, index: k + 2 });
    if (alone) return r < rows.length - 1 ? move(rows, id, { kind: 'row', row: r + 2 }) : rows;
    return move(rows, id, { kind: 'row', row: r + 1 });
  }
  const to = dir === 'left' ? c - 1 : c + 1;
  if (to >= 0 && to < rows[r].length) return move(rows, id, { kind: 'cell', row: r, col: to, index: rows[r][to].items.length });
  if (alone) return rows;
  const others = rows[r].map((x) => (x === col ? { ...x, items: x.items.filter((i) => i.id !== id) } : x)).filter((x) => x.items.length);
  if (!fits([...others, { w: 0, items: [{ id }] }])) return rows;
  return move(rows, id, { kind: 'col', row: r, col: dir === 'left' ? 0 : rows[r].length });
}

/** 저장본 검사 — 아는 위젯만, 한 번씩, 높이는 8px 단위로. 어긋나면 fallback. (에이미 HomeBoard clean과 같은 규칙) */
export function clean(raw, known, fallback) {
  try {
    if (!Array.isArray(raw)) return fallback;
    const seen = new Set();
    const rows = [];
    for (const r of raw) {
      if (!Array.isArray(r)) continue;
      const cols = [];
      for (const c of r) {
        const items = Array.isArray(c?.items) ? c.items : [];
        const cells = items
          .filter((i) => typeof i?.id === 'string' && known.includes(i.id) && !seen.has(i.id) && seen.add(i.id))
          .map((i) => (typeof i.h === 'number' ? { id: i.id, h: snapH(i.id, i.h) } : { id: i.id }));
        if (cells.length) cols.push({ w: Number(c.w) || SPAN, items: cells });
      }
      if (cols.length) rows.push(cols);
    }
    return rows.length ? tidy(rows) : fallback;
  } catch {
    return fallback;
  }
}

/** 데크 기본 배치(2판) — 유건님이 보여 주신 에이미 홈 벤토(오늘 사용량 5 | 진행 중인 대화 7, 그 아래 일정·할 일·메일 4·4·4)와
    같은 비율을 Argo 위젯으로. 옛 데크 지표·기억 위젯은 「위젯 추가」에서 다시 놓을 수 있다(숨김일 뿐 지우지 않음). */
export const DECK_DEFAULT = [
  [{ w: 5, items: [{ id: 'usage', h: 232 }] }, { w: 7, items: [{ id: 'tasks', h: 232 }] }],
  // 에이전트(왼쪽 패널과 같은 목록)·쪽지함(대부분 빈 카드)은 뺐다 — 유건 2026-12-08 「표 1은 권장안대로」. 기억은 North Star 핵심이라 남긴다.
  [{ w: 6, items: [{ id: 'routines', h: 216 }] }, { w: 6, items: [{ id: 'memory', h: 216 }] }],
  // 할 일 · 대기 작업(유건 2026-12-08 「모듈에 '대기 작업', '할 일' 추가」, 에이미 홈 할 일·대기 작업)
  [{ w: 5, items: [{ id: 'todos', h: 232 }] }, { w: 7, items: [{ id: 'queue', h: 232 }] }],
];
export const DECK_WIDGETS = ['usage', 'tasks', 'routines', 'memory', 'todos', 'queue', 'crew', 'links', 'mix', 'recent', 'daily', 'graph', 'nameplate', 'tokens'];
