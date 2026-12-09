// 러너를 추가할 때 함께 고쳐야 하는 **화면 배선**을 잠근다.
// PICK_ORDER(자동 선택 순서)는 이미 잠겨 있었지만 RUNNER_ORDER(설정·온보딩 렌더 목록)는
// 무방비였다 — grok을 추가하고 여기를 빠뜨려 "코드는 다 있는데 카드가 안 뜨는" 상태가
// 분리 검수에서 적발됐다(2026-08-03). 빌드·타입·기존 테스트 전부 초록이었다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RUNNER_AUTH, isHiddenRunner } from '../src/runners/catalog.mjs';

const src = await readFile(new URL('../app/runner-connect.jsx', import.meta.url), 'utf8');
const order = JSON.parse(
  (src.match(/const RUNNER_ORDER = (\[[^\]]*\]);/) ?? [])[1].replace(/'/g, '"'),
);

test('RUNNER_ORDER ↔ RUNNER_AUTH(숨김 제외) — 목록에 없는 러너는 화면에서 유령이 되고, 숨김 러너는 화면에 떠선 안 된다', () => {
  assert.deepEqual([...order].sort(), Object.keys(RUNNER_AUTH).filter((id) => !isHiddenRunner(id)).sort());
});

test('이름표도 함께 — 이름이 없으면 카드 제목이 빈칸으로 뜬다', () => {
  const names = src.match(/const RUNNER_NAMES = \{([^}]*)\}/)[1];
  for (const id of Object.keys(RUNNER_AUTH)) assert.match(names, new RegExp(`(\\b|')${id}'?:`), `${id} 이름표 누락`);
});

test('활동·대화·데크 위젯·로고·추론 강도 — claude-api 포함 모든 표시 러너가 이름표·로고·추론 강도 칸을 갖는다', async () => {
  const visible = Object.keys(RUNNER_AUTH).filter((id) => !isHiddenRunner(id));
  for (const rel of ['../app/c/[ws]/activity/page.jsx', '../app/c/[ws]/crew/[slug]/page.jsx', '../app/c/[ws]/deck-widgets.jsx']) {
    const body = await readFile(new URL(rel, import.meta.url), 'utf8');
    const labels = body.match(/const RUNNER_LABELS = \{([^}]*)\}/)?.[1] ?? '';
    for (const id of visible) assert.match(labels, new RegExp(`(\\b|')${id}'?:`), `${rel} ${id} 이름표 누락`);
  }
  const { RUNNER_LOGO_SVG } = await import('../app/runner-logos.mjs');
  for (const id of visible) assert.ok(RUNNER_LOGO_SVG[id], `runner-logos.mjs ${id} 로고 누락`);
  const crewPage = await readFile(new URL('../app/c/[ws]/crew/[slug]/page.jsx', import.meta.url), 'utf8');
  assert.match(crewPage, /sel\.runner === 'claude-api'/, 'claude-api 크루도 카드에서 추론 강도 선택 가능');
});
