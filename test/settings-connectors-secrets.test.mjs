// 설정 › 커넥터·비밀 값(유건 2026-12-09 「설정에 '비밀 값', '커넥터' 추가하고 Aimee랑 똑같이 설정해줘. 비밀 값에는 lean-key 내장 시켜서 붙여주고, 커넥터에 현재 Aimee에 있는 목록 전부 적용해줘. (lean office는 제외)」)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { connectorRows, AIMEE_CONNECTORS } from '../app/c/[ws]/settings/connector-rows.mjs';
import { CONNECTOR_LOGO } from '../app/c/[ws]/connector-logos.mjs';
import { normalizeSecretName, validSecretName, secretDesc, josa } from '../app/c/[ws]/settings/secrets-view.mjs';

test('커넥터 목록 = 에이미 목록(Jev·Notion·Supabase·Linear·Sentry·GitHub·Google), Lean Office 없음, 로고 전부', () => {
  assert.deepEqual(AIMEE_CONNECTORS.map((c) => c.name), ['Jev', 'Notion', 'Supabase', 'Linear', 'Sentry', 'GitHub', 'Google', 'AIGIT', 'Tailscale']); // 에이지트·Tailscale = 유건 2026-12-09 추가
  for (const c of AIMEE_CONNECTORS) assert.ok(/^<svg/.test(CONNECTOR_LOGO[c.id] ?? '') || existsSync(new URL(`../public${c.png}`, import.meta.url)), `${c.id} 로고`);
  const rows = connectorRows([{ id: 'lean-office', status: 'connected' }, { id: 'argo-office', status: 'connected' }], 'ko');
  assert.ok(!rows.some((r) => /office/.test(r.id)), 'Lean Office는 서버가 보내도 빠진다');
});

test('서버가 모르는 줄은 [연결] 없이 준비 중, 서버 줄이 있으면 연결 가능', () => {
  const rows = connectorRows([], 'ko');
  assert.ok(rows.every((r) => r.ready === false && r.status === 'disconnected'));
  const r2 = connectorRows([{ id: 'gmail', status: 'disconnected' }, { id: 'google-calendar', status: 'connected' }], 'en');
  const g = r2.find((r) => r.id === 'google');
  assert.equal(g.ready, true);
  assert.equal(g.status, 'connected', '구글 = gmail·calendar 중 하나라도 연결이면 연결됨');
  assert.equal(g.parts.length, 2);
  assert.match(g.summary, /Gmail/);
  assert.equal(r2.length, AIMEE_CONNECTORS.length, 'gmail·calendar는 구글 줄 안으로 들어가 따로 줄을 만들지 않는다');
});

test('준비 안 된 서버 줄(notReady)은 연결 버튼을 달지 않고, 로그인 만료가 오류·연결됨보다 앞선다', () => {
  const rows = connectorRows([{ id: 'gmail', status: 'disconnected', notReady: true }, { id: 'google-calendar', status: 'disconnected', notReady: true }]);
  assert.equal(rows.find((r) => r.id === 'google').ready, false);
  const r2 = connectorRows([{ id: 'gmail', status: 'error' }, { id: 'google-calendar', status: 'reauth' }]);
  assert.equal(r2.find((r) => r.id === 'google').status, 'reauth');
  const r3 = connectorRows([{ id: 'gmail', status: 'reauth' }, { id: 'google-calendar', status: 'connected' }]);
  assert.equal(r3.find((r) => r.id === 'google').status, 'reauth', '하나가 로그인 만료면 머리 배지도 만료(손볼 것이 먼저)');
});

test('에이미 목록에 없는 서버 줄은 뒤에 붙는다(사라지지 않음)', () => {
  const rows = connectorRows([{ id: 'dropbox', name: 'Dropbox', note: 'x', status: 'disconnected' }]);
  assert.equal(rows.at(-1).id, 'dropbox');
  assert.equal(rows.at(-1).ready, true);
});

test('비밀 값 이름 — 환경변수 이름으로 고치고 검사한다', () => {
  assert.equal(normalizeSecretName('open weather-api key!'), 'OPEN_WEATHER_API_KEY');
  assert.equal(validSecretName('TYPESAFE_API_KEY'), true);
  assert.equal(validSecretName('1KEY'), false);
  assert.equal(validSecretName('K'), false);
  assert.equal(validSecretName(''), false);
});

test('비밀 값 한 줄 설명 — 범위 · 끝 4자 · 마지막 사용 · 설명, 값은 끝 4자를 넘지 않는다', () => {
  const t = (k, v = {}) => ({ 'secrets.tail': `끝 ${v.tail}`, 'secrets.usedAgo': `${v.when}에 씀`, 'secrets.notUsed': '아직 쓰지 않음' }[k]);
  assert.equal(secretDesc({ tail: 'abcd1234', lastUsedAt: 1, description: '날씨' }, { scope: '모든 에이전트', t, ago: () => '3분 전' }), '모든 에이전트 · 끝 1234 · 3분 전에 씀 · 날씨');
  assert.equal(secretDesc({}, { scope: '모든 에이전트', t, ago: () => '' }), '모든 에이전트 · 아직 쓰지 않음');
});

test('조사 — 받침 따라 이/가·을/를, 영문은 읽는 소리', () => {
  assert.equal(josa('카맥', '이', '가'), '카맥이');
  assert.equal(josa('에이미', '이', '가'), '에이미가');
  assert.equal(josa('TYPESAFE_API_KEY', '을', '를'), 'TYPESAFE_API_KEY를');
  assert.equal(josa('TOKEN', '을', '를'), 'TOKEN을');
});

test('비밀 값 화면은 값을 받지 않는다 — 입력 칸은 이름·설명뿐, 값은 lean-key 창(서버)에서', () => {
  const src = readFileSync(new URL('../app/c/[ws]/settings/secrets-card.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /type="password"|name="value"|value: *value/, '값 입력 칸 없음');
  assert.match(src, /action: 'add'/);
  assert.match(src, /<ConfirmModal/, '지우기는 확인 창');
  assert.doesNotMatch(src, /window\.confirm|window\.prompt/);
});

test('브라우저 — ego lite(추천)·Aside 두 줄, 로고 파일이 있고, 서버가 모르면 준비 중', async () => {
  const { browserRows, BROWSERS } = await import('../app/c/[ws]/settings/connector-rows.mjs');
  const { existsSync } = await import('node:fs');
  assert.deepEqual(BROWSERS.map((b) => b.name), ['ego lite', 'Aside']);
  for (const b of BROWSERS) assert.ok(existsSync(new URL(`../public${b.logo}`, import.meta.url)), `${b.logo} 있음`);
  const rows = browserRows(null);
  assert.ok(rows.every((r) => !r.known && !r.ready));
  assert.equal(rows[0].recommended, true);
  const r2 = browserRows([{ id: 'aside', state: 'ready', inUse: true }]);
  assert.equal(r2[1].ready, true); assert.equal(r2[1].inUse, true);
});

test('비밀 값 결과(#1237) — saved·granted·cancelled·too_short·입력 창 없음·서버 문구', async () => {
  const { secretResultView } = await import('../app/c/[ws]/settings/secrets-view.mjs');
  assert.deepEqual(secretResultView({ result: 'saved' }), { ok: true, key: 'secrets.saved' });
  assert.deepEqual(secretResultView({ result: 'saved', granted: true }), { ok: true, key: 'secrets.granted' });
  assert.deepEqual(secretResultView({ result: 'cancelled', why: 'timeout' }), { ok: true, key: 'secrets.cancelled' });
  assert.deepEqual(secretResultView({ result: 'failed', why: 'too_short', error: '값이…' }), { ok: false, key: 'secrets.tooShort' });
  assert.deepEqual(secretResultView({ result: 'failed', why: 'unsupported_os' }), { ok: false, key: 'secrets.noInput' });
  assert.deepEqual(secretResultView({ result: 'failed', why: 'reserved', error: 'PATH은(는) …' }), { ok: false, text: 'PATH은(는) …' });
  assert.deepEqual(secretResultView({ ok: true }), { ok: true }, '범위·지우기 응답은 문구 없음');
});

test('커넥터(#1237) — Tailscale은 API 키 줄·tailnet 표시, 사용자 MCP 서버는 custom 줄', () => {
  const rows = connectorRows([
    { id: 'tailscale', kind: 'api-key', status: 'connected', tailnet: 'example.com' },
    { id: 'jev', kind: 'api-key', status: 'disconnected', notReady: true },
    { id: 'custom-my-mcp', name: 'My MCP', kind: 'custom', custom: true, status: 'disconnected' },
  ]);
  const ts = rows.find((r) => r.id === 'tailscale');
  assert.equal(ts.kind, 'api-key'); assert.equal(ts.tailnet, 'example.com');
  assert.equal(connectorRows([{ id: 'tailscale', kind: 'api-key', status: 'connected', tailnet: '-' }]).find((r) => r.id === 'tailscale').tailnet, '', "'-' = 토큰 자신의 tailnet은 따로 쓰지 않는다");
  assert.equal(rows.find((r) => r.id === 'jev').ready, false, '입력 창이 없는 기기의 Jev는 준비 중');
  const c = rows.at(-1);
  assert.equal(c.id, 'custom-my-mcp'); assert.equal(c.custom, true); assert.equal(c.ready, true);
  assert.equal(rows.filter((r) => r.custom).length, 1, '에이미 목록 줄은 custom이 아니다');
});

test('브라우저(#1237) — 상태 네 가지를 그대로 넘기고 why를 설명으로', async () => {
  const { browserRows } = await import('../app/c/[ws]/settings/connector-rows.mjs');
  const r = browserRows([{ id: 'ego-lite', state: 'installed-needs-link', why: 'ego lite를 한 번 열어…' }, { id: 'aside', state: 'missing' }]);
  assert.equal(r[0].state, 'installed-needs-link'); assert.equal(r[0].summary, 'ego lite를 한 번 열어…'); assert.equal(r[0].ready, false);
  assert.equal(r[1].state, 'missing'); assert.equal(r[1].known, true);
});
