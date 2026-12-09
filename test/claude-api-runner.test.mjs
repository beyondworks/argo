// Claude 구독(claude)·API 키(claude-api) 분리 — 유건 2026-12-09 「아 그리고 클로드는 구독도 연결하고 api도 연결할 수 있게 해줘.」
//  ① 둘 동시 연결(한쪽이 다른 쪽을 덮지 않는다)  ② 한쪽 해제  ③ 옛 데이터(claude 칸 apikey·옛 { claude:"key" }) 읽기 이관
//  ④ 옛 판 앱 호환(파일의 claude 칸에 API 키 거울)  ⑤ 자동 선택·대체(카드 claude + 구독 없음 → claude-api, 대신 답함)
//  ⑥ 실행 env(claude-api는 API 키만·격리 설정 폴더·다른 제공사 키 세척)  ⑦ 키 저장 라우트 호환(claude+apikey → claude-api)  ⑧ 모델 목록 공유
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';
import { mkdtemp } from './helpers/tmp.mjs';

const ROOT = await mkdtemp(join(tmpdir(), 'argo-claude-api-'));
process.env.ARGO_ROOT = ROOT;
process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-claude-api-home-')); // 러너 env 조립이 ~/.argo/claude-config-*를 만든다 — 실 홈에 쌓이지 않게
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; delete process.env.ARGO_TENANT_OWNER;
delete process.env.ANTHROPIC_API_KEY; delete process.env.CLAUDE_CODE_OAUTH_TOKEN; delete process.env.ARGO_CLAUDE_BASE_URL;
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
const { paths } = await import('../src/workspace.mjs');
const C = await import('../src/runners/creds.mjs');
const { runnerStatus, resolveRunner } = await import('../src/runners.mjs');
const { pickRunner, RUNNER_AUTH, RUNNERS, isClaudeRunner } = await import('../src/runners/catalog.mjs');
const { effectiveModels, normalizeModelId, resolveTurnModel } = await import('../src/runners/catalog-remote.mjs');
const { detectRunners } = await import('../src/runners/exec.mjs');
const { PICK_ORDER } = await import('../app/runner-usable.mjs');

const OAT = 'sk-ant-oat01-' + 'a'.repeat(40);
const KEY = 'sk-ant-api03-' + 'b'.repeat(40);
async function company(ws) {
  const p = paths(ws);
  await mkdir(p.root, { recursive: true });
  await writeFile(p.company, JSON.stringify({ name: ws, lang: 'ko' }));
  return p;
}
const file = (ws) => join(paths(ws).root, '.secrets.json');
const raw = async (ws) => JSON.parse(await readFile(file(ws), 'utf8'));

test('① 동시 연결 — 구독을 넣어도 API 키가, API 키를 넣어도 구독이 남는다(순서 무관)', async () => {
  for (const order of [['oauth', 'apikey'], ['apikey', 'oauth']]) {
    const ws = `ca-both-${order[0]}`; await company(ws);
    for (const t of order) await C.saveRunnerCred(ws, t === 'oauth' ? 'claude' : 'claude-api', t, t === 'oauth' ? OAT : KEY);
    assert.deepEqual(await C.loadRunnerCred(ws, 'claude'), { type: 'oauth', value: OAT }, order.join('→'));
    assert.deepEqual(await C.loadRunnerCred(ws, 'claude-api'), { type: 'apikey', value: KEY }, order.join('→'));
    const st = await runnerStatus(ws, { forPick: true });
    assert.equal(st.claude.company.type, 'oauth'); assert.equal(st['claude-api'].company.type, 'apikey');
    assert.ok(!st.claude.company.invalid && !st['claude-api'].company.invalid);
  }
});

test('② 한쪽 해제 — claude-api를 지워도 구독은 그대로, 구독을 지워도 API 키는 그대로', async () => {
  const ws = 'ca-clear'; await company(ws);
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT); await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  await C.clearRunnerCred(ws, 'claude-api');
  assert.equal(await C.loadRunnerCred(ws, 'claude-api'), null);
  assert.equal((await C.loadRunnerCred(ws, 'claude'))?.type, 'oauth');
  await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  await C.clearRunnerCred(ws, 'claude');
  assert.equal(await C.loadRunnerCred(ws, 'claude'), null, '구독 해제');
  assert.equal((await C.loadRunnerCred(ws, 'claude-api'))?.value, KEY, 'API 키는 남는다');
  assert.equal((await raw(ws)).runners.claude?.mirrorOf, 'claude-api', '구독을 지우면 옛 판용 거울이 다시 생긴다');
});

test('③ 옛 데이터 — claude 칸의 apikey·옛 { claude:"key" }는 claude-api로 읽히고 구독(claude)으로 보이지 않는다, 파일은 그대로', async () => {
  const ws = 'ca-legacy'; const p = await company(ws);
  await writeFile(file(ws), JSON.stringify({ runners: { claude: { type: 'apikey', value: KEY, savedAt: '2026-10-25T00:00:00Z' } } }));
  const before = await readFile(file(ws), 'utf8');
  assert.equal(await C.loadRunnerCred(ws, 'claude'), null, '구독이 아니다');
  assert.deepEqual(await C.loadRunnerCred(ws, 'claude-api'), { type: 'apikey', value: KEY });
  const st = await runnerStatus(ws, { forPick: true });
  assert.equal(st.claude.company.connected, false);
  assert.equal(st['claude-api'].company.connected, true); assert.equal(st['claude-api'].company.invalid, undefined, '재연결 필요로 보이지 않는다');
  assert.equal(await readFile(file(ws), 'utf8'), before, '읽기만으로 파일을 바꾸지 않는다(되돌릴 일이 없다)');
  const ws2 = 'ca-legacy2'; await company(ws2);
  await writeFile(file(ws2), JSON.stringify({ claude: KEY }));
  assert.deepEqual(await C.loadRunnerCred(ws2, 'claude-api'), { type: 'apikey', value: KEY }, '아주 옛 모양');
  assert.equal(await C.loadRunnerCred(ws2, 'claude'), null);
  // 옛 API 키가 있는 회사에 구독을 붙이면 둘 다 연결된다
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT);
  assert.equal((await C.loadRunnerCred(ws, 'claude'))?.type, 'oauth');
  assert.equal((await C.loadRunnerCred(ws, 'claude-api'))?.value, KEY, '구독을 붙여도 옛 API 키를 잃지 않는다');
  void p;
});

test('④ 옛 판 앱 호환 — claude-api만 있으면 파일의 claude 칸에 같은 API 키(옛 판이 그대로 읽는다), 구독이 있으면 구독', async () => {
  const ws = 'ca-mirror'; await company(ws);
  await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  const r = (await raw(ws)).runners;
  assert.equal(r['claude-api'].value, KEY);
  assert.deepEqual({ type: r.claude.type, value: r.claude.value }, { type: 'apikey', value: KEY }, '옛 판이 읽는 칸');
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT);
  assert.equal((await raw(ws)).runners.claude.type, 'oauth', '구독을 연결하면 옛 판도 구독으로 돈다');
  // 옛 화면·계정 시드가 claude에 API 키를 넣는 경로 — 구독 칸을 덮지 않는다
  await C.saveRunnerCred(ws, 'claude', 'apikey', KEY.replace('b', 'c'));
  assert.equal((await C.loadRunnerCred(ws, 'claude'))?.type, 'oauth', '구독은 그대로');
  assert.equal((await C.loadRunnerCred(ws, 'claude-api'))?.value, KEY.replace('b', 'c'));
});

test('⑤ 자동 선택 — 카드 claude + 구독 없음 + API 키만 → claude-api(대체 아님), 구독 실패면 대신(fellBack), 둘 다 있으면 claude, 순서는 claude 바로 뒤', async () => {
  const ws = 'ca-pick'; await company(ws);
  await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  let st = await runnerStatus(ws, { forPick: true });
  assert.deepEqual(pickRunner(st, 'claude'), { runner: 'claude-api', fellBack: false, available: true }, '구독 칸이 비어 있으면 분리 전처럼 API 키로(대체 아님 — 카드 모델 유지, 매 턴 안내 없음)');
  assert.deepEqual(pickRunner(st, null), { runner: 'claude-api', fellBack: false, available: true }, '자동 크루');
  assert.deepEqual(pickRunner(st, 'claude-api'), { runner: 'claude-api', fellBack: false, available: true });
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT);
  st = await runnerStatus(ws, { forPick: true });
  assert.deepEqual(pickRunner(st, 'claude'), { runner: 'claude', fellBack: false, available: true });
  assert.deepEqual(pickRunner(st, null).runner, 'claude', '자동은 구독 먼저');
  assert.deepEqual(pickRunner(st, 'claude', ['claude']), { runner: 'claude-api', fellBack: true, available: true }, '구독 인증 실패면 API 키로 대신(대신 답함 안내)');
  assert.deepEqual(Object.keys(RUNNER_AUTH).slice(0, 2), ['claude', 'claude-api']);
  assert.deepEqual(PICK_ORDER.slice(0, 2), ['claude', 'claude-api'], '화면 자동 선택 순서도 같다');
  assert.equal(RUNNERS['claude-api'].name, 'Claude API');
  assert.notEqual(RUNNERS['claude-api'].name, RUNNERS.claude.name, '대신 답함 안내가 "Claude 대신 Claude"가 되지 않게');
});

test('⑥ 실행 env — claude-api는 API 키만(구독 토큰 비움)·격리 설정 폴더·다른 제공사 키 세척, claude 구독은 토큰만', async () => {
  const ws = 'ca-env'; await company(ws);
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT); await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  process.env.OPENAI_API_KEY = 'sk-host-openai'; process.env.CLAUDE_CODE_OAUTH_TOKEN = 'host-token';
  try {
    const a = await C.sdkEnvFor(ws, 'claude-api');
    assert.equal(a.ANTHROPIC_API_KEY, KEY); assert.equal(a.CLAUDE_CODE_OAUTH_TOKEN, '');
    assert.equal(a.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');
    assert.ok(a.CLAUDE_CONFIG_DIR, '격리 설정 폴더 — 전사가 ~/.claude에 남지 않는다');
    assert.equal(a.OPENAI_API_KEY, undefined, '다른 제공사 키는 넘기지 않는다');
    const s = await C.sdkEnvFor(ws, 'claude');
    assert.equal(s.CLAUDE_CODE_OAUTH_TOKEN, OAT); assert.equal(s.ANTHROPIC_API_KEY, '');
    assert.equal(a.CLAUDE_CONFIG_DIR, s.CLAUDE_CONFIG_DIR, '같은 격리 폴더 — 구독↔API 키 사이 세션 이어 쓰기');
  } finally { delete process.env.OPENAI_API_KEY; delete process.env.CLAUDE_CODE_OAUTH_TOKEN; }
  // claude-api 자격이 없으면 호스트 로그인으로 몰래 돌지 않는다
  const ws2 = 'ca-env-none'; await company(ws2);
  process.env.ANTHROPIC_API_KEY = 'sk-ant-host'; process.env.CLAUDE_CODE_OAUTH_TOKEN = 'host-token';
  try {
    const n = await C.sdkEnvFor(ws2, 'claude-api');
    assert.ok(!n.ANTHROPIC_API_KEY && !n.CLAUDE_CODE_OAUTH_TOKEN, '호스트 자격 상속 없음');
  } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.CLAUDE_CODE_OAUTH_TOKEN; }
});

test('⑦ 키 저장 라우트 — claude에 API 키를 보내면 claude-api로 저장되고 응답 runner가 claude-api, claude-api에 구독 토큰은 거절', async () => {
  const route = await import('../app/api/companies/[ws]/keys/route.js');
  const ws = 'ca-route'; await company(ws);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200 }); // verifyRunnerCred — 실제 Anthropic에 나가지 않는다
  try {
    const put = (body) => route.PUT(new Request('http://127.0.0.1/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ ws }) });
    const r1 = await (await put({ runner: 'claude', type: 'apikey', value: KEY })).json();
    assert.equal(r1.runner, 'claude-api');
    assert.equal((await C.loadRunnerCred(ws, 'claude-api'))?.value, KEY);
    const r2 = await put({ runner: 'claude-api', type: 'oauth', value: OAT });
    assert.equal(r2.status, 400, 'API 키 러너는 구독 토큰을 받지 않는다');
    const g = await (await route.GET(new Request('http://127.0.0.1/x'), { params: Promise.resolve({ ws }) })).json();
    assert.deepEqual(g.runners['claude-api'].methods, ['apikey']); assert.deepEqual(g.runners.claude.methods, ['oauth']);
    assert.equal(g.runners['claude-api'].name, 'Claude API'); assert.equal(g.runners['claude-api'].hostUsable, false);
  } finally { globalThis.fetch = realFetch; }
});

test('⑧ 모델 — claude-api는 claude와 같은 모델 목록·별칭·추론 강도 판정', () => {
  assert.deepEqual(effectiveModels('claude-api').map((m) => m.id), effectiveModels('claude').map((m) => m.id));
  assert.equal(normalizeModelId('claude-api', 'claude-opus-5-5'), normalizeModelId('claude', 'claude-opus-5-5'));
  const overlay = { runners: { claude: { alias: { 'claude-old-x': 'claude-opus-5-5' } } } }; // 원격 카탈로그의 claude 별칭은 claude-api에도 적용된다
  assert.equal(normalizeModelId('claude-api', 'claude-old-x', overlay), 'claude-opus-5-5');
  assert.ok(isClaudeRunner('claude-api') && isClaudeRunner('claude') && !isClaudeRunner('codex'));
});

test('⑨ 사용량 — claude-api 턴은 따로 찍히고, 분리 전 옛 claude 행(각인 없음)은 구독이 없고 API 키만 있으면 그대로 청구로 남는다', async () => {
  const { billedRunnerMap } = await import('../src/runners.mjs');
  const { rowBilled, rowRunner } = await import('../src/usage.mjs');
  const ws = 'ca-usage'; await company(ws);
  await writeFile(file(ws), JSON.stringify({ runners: { claude: { type: 'apikey', value: KEY } } })); // 분리 전 회사
  let m = await billedRunnerMap(ws);
  assert.equal(m['claude-api'], true);
  assert.equal(rowBilled({ runner: 'claude', costUsd: 1 }, m), true, '분리 전 옛 행은 그대로 청구');
  assert.equal(rowBilled({ runner: 'claude-api', costUsd: 1 }, m), true);
  assert.equal(rowRunner({ runner: 'claude-api' }), 'claude-api', '사용량 행의 러너는 따로');
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT);
  m = await billedRunnerMap(ws);
  assert.equal(m.claude, false, '구독을 연결하면 claude는 구독(분리 전에도 같은 판정)');
  assert.equal(m['claude-api'], true);
});

test('⑩ 독립 검수 HIGH-1 — 호스트 ANTHROPIC_AUTH_TOKEN은 claude-api·claude 턴 env에 상속·누출되지 않는다', async () => {
  const ws = 'ca-auth-tok'; await company(ws);
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT); await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  process.env.ANTHROPIC_AUTH_TOKEN = 'host-proxy-or-other-provider-token';
  try {
    const a = await C.sdkEnvFor(ws, 'claude-api');
    assert.equal(a.ANTHROPIC_AUTH_TOKEN, '', 'claude-api 턴은 호스트 ANTHROPIC_AUTH_TOKEN을 비운다');
    assert.equal(a.ANTHROPIC_API_KEY, KEY);
    const s = await C.sdkEnvFor(ws, 'claude');
    assert.equal(s.ANTHROPIC_AUTH_TOKEN, '', 'claude 구독 턴도 호스트 ANTHROPIC_AUTH_TOKEN을 비운다');
  } finally { delete process.env.ANTHROPIC_AUTH_TOKEN; }
});

test('⑪ 독립 검수 MED-1 — ensureCodexAccess 갱신·takeAccountCred(시드 이동) 뒤에도 claude-api의 옛 판 호환 거울(runners.claude)이 유지된다', async () => {
  // 1) ensureCodexAccess persist
  const ws = 'ca-codex-mirror'; await company(ws);
  const mkJwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
  const expiredCodex = JSON.stringify({ tokens: { access_token: mkJwt(Math.floor(Date.now() / 1000) - 600), refresh_token: 'rt-old' } });
  await C.saveRunnerCred(ws, 'claude-api', 'apikey', KEY);
  await C.saveRunnerCred(ws, 'codex', 'oauth', expiredCodex);
  assert.equal((await raw(ws)).runners.claude?.mirrorOf, 'claude-api', '전제: 거울 있음');
  const nextJwt = mkJwt(Math.floor(Date.now() / 1000) + 3600);
  await C.ensureCodexAccess(ws, { type: 'oauth', value: expiredCodex }, {
    fetchImpl: async () => new Response(JSON.stringify({ access_token: nextJwt, refresh_token: 'rt-new' }), { status: 200 }),
  });
  const afterCodex = (await raw(ws)).runners;
  assert.equal(afterCodex['claude-api']?.value, KEY);
  assert.equal(afterCodex.claude?.mirrorOf, 'claude-api', 'codex 토큰 회전 저장 뒤에도 옛 판 거울이 살아 있다');
  assert.equal(afterCodex.claude?.value, KEY);

  // 2) takeAccountCred via seedRunnerCreds (codex oauth 이동 시 계정 파일의 claude-api 거울 유지)
  const uid = 'ca-seed-uid';
  const scope = C.accountScope(uid);
  await C.saveRunnerCred(scope, 'claude-api', 'apikey', KEY);
  await C.saveRunnerCred(scope, 'codex', 'oauth', expiredCodex);
  const ws2 = 'ca-seed-co'; await company(ws2);
  await C.seedRunnerCreds(ws2, uid);
  const acctRaw = JSON.parse(await readFile(join(ROOT, `.account-secrets-${uid}.json`), 'utf8'));
  assert.equal(acctRaw.runners.codex, undefined, 'codex oauth는 첫 회사로 이동');
  assert.equal(acctRaw.runners['claude-api']?.value, KEY);
  assert.equal(acctRaw.runners.claude?.mirrorOf, 'claude-api', 'takeAccountCred 뒤에도 계정 파일의 옛 판 거울 유지');
});

test('⑫ 독립 검수 MED-2 — 분리 전 defaultRunner:claude + defaultModel + API 키만 연결된 회사는 resolveRunner→resolveTurnModel에서 회사 기본 모델을 유지하고, 구독 연결 시 명시 claude-api 에이전트로 새지 않는다', async () => {
  const ws = 'ca-co-def'; const p = await company(ws);
  await writeFile(p.company, JSON.stringify({ name: ws, lang: 'ko', defaultRunner: 'claude', defaultModel: 'claude-opus-5-5' }));
  await writeFile(file(ws), JSON.stringify({ runners: { claude: { type: 'apikey', value: KEY } } })); // 분리 전 회사(API 키만)
  const res = await resolveRunner(ws, null, { forPick: true });
  assert.equal(res.runner, 'claude-api'); assert.equal(res.fellBack, false);
  const tm = resolveTurnModel(res.runner, { explicit: '', fellBack: !!res.fellBack, defaultRunner: res.defaultRunner, defaultModel: res.defaultModel });
  assert.equal(tm.eff, 'claude-opus-5-5'); assert.equal(tm.source, 'company'); assert.equal(tm.modelFallback, null);
  // 구독까지 둘 다 연결된 상태에서 에이전트가 claude-api를 명시하면 구독 회사 기본 모델이 새지 않는다
  await C.saveRunnerCred(ws, 'claude', 'oauth', OAT);
  const res2 = await resolveRunner(ws, 'claude-api', { forPick: true });
  assert.equal(res2.runner, 'claude-api'); assert.equal(res2.defaultRunner, 'claude');
  const tm2 = resolveTurnModel(res2.runner, { explicit: '', fellBack: !!res2.fellBack, defaultRunner: res2.defaultRunner, defaultModel: res2.defaultModel });
  assert.equal(tm2.eff, ''); assert.equal(tm2.source, '');
});

test('⑬ 독립 검수 MED-3·LOW-2 — detectRunners에 claude-api(installed:true, authed:false)가 있고, 호스트 ANTHROPIC_API_KEY만으로는 claude.authed가 참이 아니다', async () => {
  process.env.ANTHROPIC_API_KEY = KEY;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    const d = await detectRunners(true);
    assert.deepEqual(d['claude-api'], { installed: true, authed: false }, '미연결 시 "미설치"로 오표시되지 않는다');
    assert.equal(d.claude.authed, false, '호스트 API 키만으로는 구독 로그인(claude)으로 판정하지 않는다');
  } finally { delete process.env.ANTHROPIC_API_KEY; }
});
