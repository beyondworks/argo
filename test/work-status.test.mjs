// 업무 현황·결재 대기(유건 2026-12-09 「좌측 패널 상단에 '결재 대기'는 눌러도 안들어가지는데 확인 해주고, lean-office에 있는 '업무 현황'을 '결재 대기' 아래에 넣고 … 아르고 에이전트들이 작업하는 현황 실시간으로 확인 가능한 상태」)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBoard, byKstDay, placeKey } from '../app/c/[ws]/status/model.mjs';

const NOW = Date.parse('2026-12-09T01:00:00Z');
const agents = [{ slug: 'doyun', name: '도윤' }, { slug: 'harin', name: '하린' }, { slug: 'seon', name: '세온' }];

test('일하는 중·확인 필요·기다림이 겹치지 않고, 요약 숫자는 묶음 카드 수와 같다', () => {
  const tasks = {
    running: [{ slug: 'doyun', name: '도윤', stage: 'web', detail: 'x', source: 'chat', steps: [{ stage: 'web' }], ts: NOW }, { slug: 'harin', stage: 'approval', source: 'routine', steps: [] }],
    recent: [{ ts: '2026-12-08T23:00:00Z', slug: 'seon', ok: true, gist: '보고서', source: 'room', type: 'turn' }],
  };
  const approvals = [{ id: 'a1', slug: 'harin', action: 'rm', status: 'pending' }, { id: 'a2', slug: 'seon', status: 'approved' }];
  const b = buildBoard(tasks, approvals, agents, { now: NOW });
  assert.deepEqual(b.working.map((x) => x.slug), ['doyun'], '결재에 걸린 하린은 일하는 중에서 빠진다');
  assert.deepEqual(b.waiting.map((x) => x.slug), ['harin']);
  assert.deepEqual(b.idle.map((x) => x.slug), ['seon']);
  assert.equal(b.stats.working, b.working.length);
  assert.equal(b.stats.waiting, b.waiting.length);
  assert.equal(b.stats.idle, 1); assert.equal(b.stats.agents, 3); assert.equal(b.stats.withSteps, 1);
  assert.equal(b.working[0].place, 'status.place.chat');
  assert.equal(b.conclusions.length, 1); assert.equal(b.conclusions[0].name, '세온');
});

test('결론 본문은 답 요약(answer) 우선, 서버가 확인한 것(acked)은 빠진다', () => {
  const tasks = { running: [], recent: [{ ts: '2026-12-08T20:00:00Z', slug: 'doyun', gist: '지시', answer: '답 요약' }, { ts: '2026-12-08T21:00:00Z', slug: 'seon', gist: '다른 일', acked: true }] };
  const b = buildBoard(tasks, [], agents, { now: NOW });
  assert.deepEqual(b.conclusions.map((c) => c.body), ['답 요약']);
});

test('결론은 24시간 안의 끝난 일만, 확인한 것은 빠진다', () => {
  const tasks = { running: [], recent: [{ ts: '2026-12-07T00:00:00Z', slug: 'seon', gist: '옛 일' }, { ts: '2026-12-08T20:00:00Z', slug: 'doyun', gist: '새 일' }] };
  const b = buildBoard(tasks, [], agents, { now: NOW });
  assert.deepEqual(b.conclusions.map((c) => c.body), ['새 일']);
  const b2 = buildBoard(tasks, [], agents, { now: NOW, acked: new Set([b.conclusions[0].id]) });
  assert.equal(b2.conclusions.length, 0);
});

test('날별 묶음은 KST 날짜, 오래된 날이 위', () => {
  const d = byKstDay([{ ts: '2026-12-08T16:00:00Z' }, { ts: '2026-12-08T14:00:00Z' }]);
  assert.deepEqual(d.map((x) => x.day), ['2026-12-08', '2026-12-09'], 'UTC 16시 = KST 다음 날 1시');
  assert.equal(placeKey('room'), 'status.place.room'); assert.equal(placeKey(undefined), 'status.place.chat');
});

test('왼쪽 패널 — 결재 대기는 결재 화면으로(데크 #approvals 아님), 바로 아래 업무 현황', () => {
  const src = readFileSync(new URL('../app/c/[ws]/layout.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /href=\{L\(`\/c\/\$\{ws\}#approvals`\)\}/, '데크 해시로 가던 링크 없음');
  const a = src.indexOf("L(`/c/${ws}/approvals`)"), s = src.indexOf("L(`/c/${ws}/status`)");
  assert.ok(a > 0 && s > a, '결재 대기 다음 줄이 업무 현황');
  assert.ok(readFileSync(new URL('../app/c/[ws]/approvals/page.jsx', import.meta.url), 'utf8').includes('<ApprovalQueue'));
  const page = readFileSync(new URL('../app/c/[ws]/status/page.jsx', import.meta.url), 'utf8');
  assert.match(page, /visibilitychange/, '탭이 가려지면 읽기를 멈춘다');
  assert.match(page, /const EVERY = 5000;/);
});
