// 에이미 룩(2026-12-08) — ① 다크 토큰 두 자리(고정 aimee-dark, 시스템 자동 aimee+다크)가 같은 값인지,
// ② 룩 파일이 메신저로 번지지 않는지, ③ 데크 위젯 보드의 배치 규칙(에이미 dashLayout 이식)이 에이미와 같은 결과를 내는지 잠근다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../app/c/[ws]/board-layout.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('app/aimee-look.css');

const tokens = (block) => Object.fromEntries([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const blockAfter = (src, head) => {
  const i = src.indexOf(head);
  assert.ok(i >= 0, `${head} 블록이 없다`);
  const open = src.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(open + 1, j);
  }
  throw new Error('닫는 괄호 없음');
};

test('다크 토큰: aimee-dark 고정 블록과 시스템 자동(@media dark) 블록이 같다', () => {
  const fixed = tokens(blockAfter(css, ":root[data-theme='aimee-dark'] {"));
  const media = blockAfter(css, '@media (prefers-color-scheme: dark) {');
  const auto = tokens(blockAfter(media, ":root[data-theme='aimee'] {"));
  assert.ok(Object.keys(fixed).length > 30, '토큰을 못 읽었다');
  assert.deepEqual(auto, fixed);
});

test('프라이머리는 그래파이트(유건 12-08 「그냥 그래파이트로」) — 노랑 값이 남지 않는다', () => {
  assert.doesNotMatch(css, /#fed310|254,\s*211,\s*16/i);
  assert.match(blockAfter(css, ":root[data-theme='aimee'], :root[data-theme='aimee-light'] {"), /--primary:\s*#1a1a1a;/);
});

test('룩 파일은 Argo 앱만 불러오고, 메신저 스킨 목록에서 빠진다', () => {
  assert.match(read('app/layout.jsx'), /import '\.\/aimee-look\.css';/);
  assert.doesNotMatch(read('apps/messenger/src/main.jsx'), /aimee-look/);
  assert.match(read('apps/messenger/src/App.jsx'), /!ARGO_ONLY_THEMES\.includes\(c\)/);
});

test('다른 테마: 레일은 숨고 메뉴 묶음은 상자가 없는 것처럼(globals.css)', () => {
  const g = read('app/globals.css');
  assert.match(g, /\.look-rail \{ display: none; \}/);
  assert.match(g, /\.side-nav \{ display: contents; \}/);
});

// ---- 배치 규칙 ----
const ids = (rows) => rows.map((r) => r.map((c) => `${c.w}:${c.items.map((i) => i.id).join('+')}`));

test('기본 배치(3판)는 5|7, 6|6(루틴·기억)이고 줄마다 폭 합이 12 — 에이전트·쪽지함 카드는 뺐다(유건 2026-12-08 표 1)', () => {
  for (const r of L.DECK_DEFAULT) assert.equal(r.reduce((s, c) => s + c.w, 0), 12);
  assert.deepEqual(ids(L.DECK_DEFAULT), [['5:usage', '7:tasks'], ['6:routines', '6:memory'], ['5:todos', '7:queue']]);
  for (const gone of ['team', 'mailbox']) assert.ok(!L.DECK_WIDGETS.includes(gone), gone);
  for (const id of L.ids(L.DECK_DEFAULT)) assert.ok(L.DECK_WIDGETS.includes(id), id);
});

test('옮기기: 열 오른쪽 끝으로 끌면 새 열 — 폭은 다시 고르게', () => {
  const next = L.move(L.DECK_DEFAULT, 'usage', { kind: 'col', row: 1, col: 3 });
  assert.deepEqual(ids(next), [['12:tasks'], ['4:routines', '4:memory', '4:usage'], ['5:todos', '7:queue']]);
});

test('옮기기: 새 줄로 빼면 원래 줄은 남은 열끼리 고르게', () => {
  const next = L.move(L.DECK_DEFAULT, 'routines', { kind: 'row', row: 0 });
  assert.deepEqual(ids(next), [['12:routines'], ['5:usage', '7:tasks'], ['12:memory'], ['5:todos', '7:queue']]);
});

test('숨기기·다시 놓기 — 지우는 것 없이 맨 아래 새 줄', () => {
  const hidden = L.remove(L.DECK_DEFAULT, 'routines');
  assert.ok(!L.ids(hidden).includes('routines'));
  assert.deepEqual(ids(L.append(hidden, 'graph')).at(-1), ['12:graph']);
});

test('폭 조절은 최소 폭을 지킨다', () => {
  // 5|7 경계를 -3 → 사용량 최소 4칸에 막혀 4|8
  assert.deepEqual(ids(L.resizeCols(L.DECK_DEFAULT, 0, 1, -3))[0], ['4:usage', '8:tasks']);
  // +4 → 진행 중 작업 최소 5칸에 막혀 7|5
  assert.deepEqual(ids(L.resizeCols(L.DECK_DEFAULT, 0, 1, 4))[0], ['7:usage', '5:tasks']);
});

test('높이는 8px 단위·최소~1200, 지우면 내용만큼', () => {
  const h = L.setHeight(L.DECK_DEFAULT, 'routines', 333);
  assert.equal(h[1][0].items[0].h, 336);
  assert.equal(L.setHeight(h, 'routines', undefined)[1][0].items[0].h, undefined);
  assert.equal(L.setHeight(L.DECK_DEFAULT, 'routines', 10)[1][0].items[0].h, L.minH('routines'));
});

test('키보드 한 칸(에이미 step과 같은 결과): → 옆 열 끝에 쌓기, ↑ 맨 윗줄 외톨이 아니면 새 줄로', () => {
  assert.deepEqual(ids(L.step(L.DECK_DEFAULT, 'routines', 'right')).slice(1, 3), [['12:memory'], ['12:routines']]); // 기본 배치 2칸(3판) — 오른쪽 끝 너머는 새 줄
  assert.deepEqual(ids(L.step(L.DECK_DEFAULT, 'usage', 'up')).slice(0, 2), [['12:usage'], ['12:tasks']]);
  // 맨 아래 줄 외톨이가 아래로 가면 그대로(갈 곳 없음)
  const lone = [[{ w: 12, items: [{ id: 'usage' }] }]];
  assert.ok(L.same(L.step(lone, 'usage', 'down'), lone));
});

test('저장본 검사: 모르는 위젯·두 번 놓인 위젯은 버리고, 깨진 값은 기본 배치', () => {
  const raw = [[{ w: 6, items: [{ id: 'memory' }, { id: 'nope' }] }, { w: 6, items: [{ id: 'memory' }, { id: 'crew', h: 201 }] }]]; // 옛 판의 hire·brief 같은 빠진 위젯도 같은 길로 버려진다
  assert.deepEqual(L.clean(raw, L.DECK_WIDGETS, L.DECK_DEFAULT), [[{ w: 6, items: [{ id: 'memory' }] }, { w: 6, items: [{ id: 'crew', h: 200 }] }]]);
  assert.equal(L.clean('x', L.DECK_WIDGETS, L.DECK_DEFAULT), L.DECK_DEFAULT);
  assert.equal(L.clean([[{ w: 12, items: [{ id: 'nope' }] }]], L.DECK_WIDGETS, L.DECK_DEFAULT), L.DECK_DEFAULT);
});
