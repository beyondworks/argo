// DeepSeek 러너(2026-12-08 유건 "딥시크 API 연결 추가") — Kimi·GLM과 같은 Anthropic 호환 SDK 배관. 본보기는 Aimee runner-providers.ts(같은 주소에 Claude Code,
// 유건 실사용 확인)와 Orca DeepSeek 계정 칸(키 확인 = GET /user/balance). 벤더 규칙 근거는 https://api-docs.deepseek.com/guides/anthropic_api(2026-12-08 확인).
// 이 파일이 잠그는 것: 카탈로그·연결 방식, 턴 env(주소·키·격리), 키 확인 주소, 실제 Agent SDK 한 턴(엄격 가짜 서버), 원격 카탈로그 옛 앱 호환.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-deepseek-home-'));
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-deepseek-'));
process.env.ARGO_MODEL_CATALOG = 'off';
delete process.env.DEEPSEEK_API_KEY; delete process.env.DEEPSEEK_BASE_URL; delete process.env.DEEPSEEK_OPENAI_BASE_URL;

const { RUNNERS, RUNNER_AUTH, DEEPSEEK_DEFAULT_MODEL, RETIRED_MODEL_ALIASES } = await import('../src/runners/catalog.mjs');
const { validateOverlay, normalizeModelId } = await import('../src/runners/catalog-remote.mjs');
const { createCompany } = await import('../src/workspace.mjs');
const { saveRunnerCred, runnerCredEnv, deepseekEnv, verifyRunnerCred } = await import('../src/runners/creds.mjs');
const { scrubServerSecrets } = await import('../src/runners/shared.mjs');
const { nativeRunnerEnabled } = await import('../src/engine/native-flags.mjs');
const { PICK_ORDER } = await import('../app/runner-usable.mjs');
const { startStrictVendor } = await import('./helpers/strict-vendor.mjs');

const ws = 'ds-co'; await createCompany(ws, '딥시크', '사장', null, 'ko');

test('카탈로그: API 키 전용 SDK 호환 러너, 첫 모델 = 기본 모델 = deepseek-flash, 두 모델 모두 1M', () => {
  const r = RUNNERS.deepseek;
  assert.equal(r.name, 'DeepSeek');
  assert.equal(r.kind, 'sdk-compat', 'Kimi·GLM과 같은 배관(Claude Agent SDK가 호환 주소로)');
  assert.deepEqual(r.models.map((m) => m.id), ['deepseek-flash', 'deepseek-v4-pro']);
  assert.equal(r.models[0].id, DEEPSEEK_DEFAULT_MODEL, '러너 전환 기본값과 모델 없는 카드의 기본값이 같아야 한다');
  for (const m of r.models) assert.equal(m.ctx, 1_000_000, `${m.id} ctx(문서 1M)`);
  assert.deepEqual(RUNNER_AUTH.deepseek.methods, ['apikey'], 'OAuth 없음 — 플랫폼 API 키만');
  assert.equal(RUNNER_AUTH.deepseek.keyUrl, 'https://platform.deepseek.com/api_keys');
  assert.equal(RUNNER_AUTH.deepseek.apikeyPrefix, '', '접두사는 문서에 없어 막지 않는다 — 판정은 /user/balance');
});

test('자동 선택 순서: Kimi 다음, OpenRouter 앞', () => {
  const i = PICK_ORDER.indexOf('deepseek');
  assert.ok(i > PICK_ORDER.indexOf('kimi') && i < PICK_ORDER.indexOf('openrouter'), PICK_ORDER.join(','));
});

test('네이티브 엔진 기본 목록에 없다 — Aimee에서 검증된 SDK 경로로 돈다(네이티브는 실벤더 실증 뒤 승격)', () => {
  assert.equal(nativeRunnerEnabled('deepseek', {}), false);
  assert.equal(nativeRunnerEnabled('deepseek', { ARGO_NATIVE_RUNNERS: 'deepseek' }), true, '옵트인은 된다');
});

test('회사 키의 턴 env: 딥시크 Anthropic 호환 주소 + 저장 키, Anthropic 키·구독 토큰은 비우고 설정 폴더는 회사별 격리', async () => {
  await saveRunnerCred(ws, 'deepseek', 'apikey', 'sk-ds-test');
  const { env } = await runnerCredEnv(ws, 'deepseek');
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'sk-ds-test');
  assert.equal(env.ANTHROPIC_API_KEY, '');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, '', 'Anthropic 구독 토큰이 제3자 턴에 남지 않게');
  assert.equal(env.ENABLE_TOOL_SEARCH, 'false', '도구 검색(deferred tools)은 Anthropic 본가 전용');
  assert.equal(env.CLAUDE_CONFIG_DIR, join(homedir(), '.argo', `claude-config-ws-${ws}`));
});

test('호스트 폴백 deepseekEnv: DEEPSEEK_API_KEY 옵트인, 다른 제공사 키는 지운다', () => {
  process.env.DEEPSEEK_API_KEY = 'sk-host-ds'; process.env.KIMI_API_KEY = 'kimi-host'; process.env.GLM_API_KEY = 'glm-host';
  try {
    const env = deepseekEnv();
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'sk-host-ds');
    assert.match(env.CLAUDE_CONFIG_DIR, /claude-config-hostfb-deepseek$/);
    assert.equal(env.KIMI_API_KEY, undefined, '다른 러너 키 상속 금지');
    assert.equal(env.GLM_API_KEY, undefined);
    assert.equal(scrubServerSecrets(process.env, 'kimi').DEEPSEEK_API_KEY, undefined, '반대 방향 — Kimi 턴에 딥시크 키가 새지 않는다');
    assert.equal(scrubServerSecrets(process.env, 'deepseek').DEEPSEEK_API_KEY, 'sk-host-ds');
  } finally { delete process.env.DEEPSEEK_API_KEY; delete process.env.KIMI_API_KEY; delete process.env.GLM_API_KEY; }
});

test('키 확인: GET /user/balance(읽기 전용, 토큰 안 씀) — 401·403은 무효, 200은 잔액 0이어도 유효', async () => {
  const seen = [];
  let status = 401; let body = '{}';
  const srv = createServer((req, res) => { seen.push({ url: req.url, auth: req.headers.authorization, method: req.method }); res.writeHead(status, { 'content-type': 'application/json' }); res.end(body); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.DEEPSEEK_OPENAI_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.deepEqual(await verifyRunnerCred('deepseek', 'apikey', 'sk-bad'), { ok: false, reason: 'auth' });
    status = 403;
    assert.deepEqual(await verifyRunnerCred('deepseek', 'apikey', 'sk-bad'), { ok: false, reason: 'auth' });
    status = 200; body = JSON.stringify({ is_available: false, balance_infos: [{ currency: 'USD', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }] });
    assert.deepEqual(await verifyRunnerCred('deepseek', 'apikey', 'sk-good'), { ok: true }, '잔액 0은 충전 문제 — 저장을 막지 않는다');
    assert.ok(seen.every((c) => c.method === 'GET' && c.url === '/user/balance'), JSON.stringify(seen));
    assert.equal(seen.at(-1).auth, 'Bearer sk-good');
  } finally { delete process.env.DEEPSEEK_OPENAI_BASE_URL; await new Promise((r) => srv.close(r)); }
});

test('실제 Agent SDK 한 턴(원샷) — 엄격 가짜 딥시크 서버에 기본 모델·저장 키로 가서 답을 받는다', async () => {
  const v = await startStrictVendor({ vendor: 'deepseek' });
  process.env.DEEPSEEK_BASE_URL = v.base;
  try {
    const { runOneShot } = await import('../src/oneshot.mjs');
    const r = await runOneShot(ws, '안녕', { pin: 'deepseek', timeoutMs: 60_000 });
    assert.equal(r.runner, 'deepseek');
    assert.equal(r.text, 'ok');
    const msgs = v.calls.filter((c) => c.url.split('?')[0] === '/v1/messages');
    assert.ok(msgs.length >= 1, '메시지 요청이 딥시크 주소로 갔다');
    for (const c of msgs) {
      assert.equal(c.body.model, 'deepseek-flash');
      assert.equal(c.headers.authorization, 'Bearer sk-ds-test');
      assert.equal(c.headers['x-api-key'], undefined, 'Anthropic 키 헤더로 새지 않는다');
    }
  } finally { delete process.env.DEEPSEEK_BASE_URL; await v.close(); }
});

test('엄격 가짜 딥시크 규칙: 문서 밖 모델·custom 도구·어시스턴트 그림·생각+tool_choice any는 거절, cache_control은 받는다', async () => {
  const v = await startStrictVendor({ vendor: 'deepseek' });
  const post = (body) => fetch(`${v.base}/v1/messages`, { method: 'POST', headers: { authorization: 'Bearer x', 'content-type': 'application/json' }, body: JSON.stringify({ max_tokens: 8, messages: [{ role: 'user', content: 'hi' }], ...body }) }).then((r) => r.status);
  try {
    assert.equal(await post({ model: 'deepseek-flash', system: [{ type: 'text', text: 's', cache_control: { type: 'ephemeral' } }] }), 200, 'cache_control은 무시(거절 아님)');
    assert.equal(await post({ model: 'deepseek-chat' }), 400, '종료된 옛 이름');
    assert.equal(await post({ model: 'deepseek-flash', tools: [{ type: 'custom', name: 'x', input_schema: { type: 'object', properties: {} } }] }), 400);
    assert.equal(await post({ model: 'deepseek-v4-pro', messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }] }] }), 400);
    assert.equal(await post({ model: 'deepseek-flash', thinking: { type: 'enabled' }, tool_choice: { type: 'any' } }), 400);
  } finally { await v.close(); }
});

test('원격 카탈로그: 생성물은 v0.1.129까지의 앱이 아는 러너만 싣고, 새 앱은 모르는 러너 칸을 건너뛴다', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const out = join(await mkdtemp(join(tmpdir(), 'argo-ds-catalog-')), 'model-catalog.json');
  execFileSync(process.execPath, [join(repo, 'scripts', 'gen-model-catalog.mjs'), out], { cwd: repo, stdio: 'pipe' });
  const doc = JSON.parse(await readFile(out, 'utf8'));
  // 옛 앱(≤0.1.129)의 검사 규칙: 모르는 러너 칸이 하나라도 있으면 전체 거절
  const OLD_KNOWN = ['claude', 'codex', 'gemini', 'antigravity', 'kimi', 'openrouter', 'grok', 'glm'];
  const oldValidate = (o) => Object.keys(o.runners).every((rid) => OLD_KNOWN.includes(rid));
  assert.equal(oldValidate(doc), true, `옛 앱이 오버레이 전체를 버리면 폐기 별칭이 모두 사라진다: ${Object.keys(doc.runners).join(',')}`);
  assert.equal(Object.hasOwn(doc.runners, 'deepseek'), false);
  // 새 앱: 모르는 러너 칸(미래 러너)은 건너뛰고 나머지는 그대로 받는다
  const future = { ...doc, runners: { ...doc.runners, 'future-runner': { add: [], retire: [], alias: {} } } };
  const v = validateOverlay(future);
  assert.ok(v, '모르는 러너 칸 하나로 전체를 버리지 않는다');
  assert.equal(Object.hasOwn(v.runners, 'future-runner'), false);
  assert.deepEqual(v.runners.codex.alias, doc.runners.codex.alias);
  assert.equal(validateOverlay({ ...doc, runners: { ...doc.runners, kimi: 'bad' } }), null, '아는 러너의 칸 모양이 틀리면 여전히 전체 거절');
});

test('단종 정리(2026-12-08): 코드 목록에서 뺀 모델은 원격 없이도 대체 모델로 옮긴다', () => {
  const cases = [
    ['gemini', 'gemini-3.5-flash', 'gemini-3.6-flash'], ['gemini', 'gemini-3.7-flash', 'gemini-3.8-flash'],
    ['kimi', 'kimi-k2.6', 'kimi-k3'], ['kimi', 'kimi-k2.7-code', 'kimi-k3'],
    ['openrouter', 'nvidia/nemotron-3-super-120b-a12b:free', 'nvidia/nemotron-3.5-lightning:free'],
  ];
  for (const [rid, from, to] of cases) {
    assert.equal(RUNNERS[rid].models.some((m) => m.id === from), false, `${rid}/${from} 목록에서 빠졌다`);
    assert.ok(RUNNERS[rid].models.some((m) => m.id === to), `${rid}/${to} 목적지는 목록에 있다`);
    assert.equal(normalizeModelId(rid, from, null), to, `${rid}/${from} → ${to}`);
    assert.equal(RETIRED_MODEL_ALIASES[rid][from].to, to);
  }
});

after(() => { /* 서버는 각 시험에서 닫는다 */ });
