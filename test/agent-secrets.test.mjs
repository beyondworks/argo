// 설정 › 비밀 값(src/agent-secrets.mjs·secret-values.mjs·secret-input.mjs) — 저장·범위·주입 판정·가림·입력 창 provider·API 라우트.
// 속성 시험은 시드 고정 의사난수(의존성 없음)로 500회 이상 — 주입 집합 = 기준 모델, 이름 판정 = 기준 규칙, 가림 = 모든 자리.
// 실제 입력 창은 띄우지 않는다(맥 two 보이는 시험 창 금지) — 가짜 provider를 끼운다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from './helpers/tmp.mjs';
import { register } from 'node:module';
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url)); // 라우트 실호출 — next/headers ESM 확장자 해석(agent-permission.test.mjs와 같은 관례)

const root = await mkdtemp(join(tmpdir(), 'argo-secrets-'));
process.env.ARGO_ROOT = root;
process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-secrets-home-'));
process.env.ARGO_MODEL_CATALOG = 'off';

const S = await import('../src/agent-secrets.mjs');
const V = await import('../src/secret-values.mjs');
const I = await import('../src/secret-input.mjs');
const { createCompany, paths, WS_ROOT } = await import('../src/workspace.mjs');
const ws = 'sec-co'; await createCompany(ws, '비밀', '사장', null, 'ko');

const VALUE = 'fake_live_ZZtopSecretValue_9081726354';

/** 시드 고정 의사난수(mulberry32). */
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
async function allFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await allFiles(p)); else out.push(p);
  }
  return out;
}

test('이름 규칙: 대문자 시작·대문자/숫자/밑줄 2~64자, 시스템·러너·아르고 이름은 거절', () => {
  for (const ok of ['STRIPE_API_KEY', 'AB', 'X9', 'OPENWEATHER_KEY', 'A'.padEnd(64, 'B'), 'TYPESAFE_API_KEY', 'DATABASE_URL', 'STRIPE_SECRET_KEY']) assert.equal(S.isValidSecretName(ok), true, ok);
  for (const bad of ['', 'A', 'a_key', '1KEY', '_KEY', 'KEY-1', 'KEY 1', 'A'.padEnd(65, 'B'), 'ÄKEY']) assert.throws(() => S.checkSecretName(bad), { code: 'bad_name' }, bad);
  for (const r of ['GIT_SSH_COMMAND', 'GIT_CONFIG_COUNT', 'SSL_CERT_FILE', 'OPENAI_BASE_URL', 'OPENROUTER_API_KEY', 'JAVA_TOOL_OPTIONS', 'PATH', 'HOME', 'NODE_OPTIONS', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
    'GLM_API_KEY', 'KIMI_API_KEY', 'DEEPSEEK_API_KEY', 'RESPONSES_TOKEN', 'ARGO_WIRE', 'ARGO_ROOT', 'SUPABASE_SERVICE_ROLE_KEY', 'PORT', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
    'DYLD_INSERT_LIBRARIES', 'LD_PRELOAD', 'HTTPS_PROXY', 'NEXT_PUBLIC_X', 'MCP_TOKEN', 'ENABLE_TOOL_SEARCH']) assert.throws(() => S.checkSecretName(r), { code: 'reserved' }, r);
});

test('값 규칙: 한 줄·6자 이상·16KB 이하, 앞뒤 공백 제거', () => {
  assert.equal(S.checkSecretValue('  abcdef  '), 'abcdef');
  assert.throws(() => S.checkSecretValue('abc'), { code: 'too_short' });
  assert.throws(() => S.checkSecretValue('abc\ndef'), { code: 'bad_value' });
  assert.throws(() => S.checkSecretValue(''), { code: 'bad_value' });
  assert.throws(() => S.checkSecretValue('x'.repeat(16_385)), { code: 'too_long' });
});

test('범위 정리: some + 빈 목록 = 아무도 못 씀(fail-closed), 잘못된 slug는 버린다', () => {
  assert.deepEqual(S.cleanSecretScope({ kind: 'some', agents: [] }), { kind: 'some', agents: [] });
  assert.deepEqual(S.cleanSecretScope({ kind: 'some', agents: ['a', 'a', 'Bad Slug', '../x', 'b-1'] }), { kind: 'some', agents: ['a', 'b-1'] });
  assert.deepEqual(S.cleanSecretScope(null), { kind: 'all' });
  assert.deepEqual(S.cleanSecretScope({ kind: 'weird' }), { kind: 'all' });
  assert.equal(S.inSecretScope({ scope: { kind: 'some', agents: [] } }, 'a'), false);
  assert.equal(S.inSecretScope({ scope: { kind: 'some', agents: ['a'] } }, null), false, 'slug 없는 호출은 some을 못 쓴다');
});

test('저장: 파일에는 암호문만(평문 0), 열쇠는 회사 폴더 밖 0600, 목록에는 값 없음·끝 4자는 12자 이상만', async () => {
  await S.saveSecret(ws, { name: 'STRIPE_API_KEY', value: VALUE, description: '결제 시험', scope: { kind: 'some', agents: ['x'] } });
  await S.saveSecret(ws, { name: 'SHORT_ONE', value: 'abcdefgh' });
  const raw = await readFile(join(paths(ws).root, S.AGENT_SECRETS_BASE), 'utf8');
  assert.equal(raw.includes(VALUE), false, '평문이 파일에 있다');
  assert.equal(raw.includes('abcdefgh'), false);
  const keyPath = join(WS_ROOT, S.AGENT_SECRETS_KEY_BASE);
  if (process.platform !== 'win32') { // 윈도우에는 POSIX 파일 모드가 없다(늘 666으로 보인다)
    assert.equal(((await stat(keyPath)).mode & 0o777).toString(8), '600');
    assert.equal(((await stat(join(paths(ws).root, S.AGENT_SECRETS_BASE))).mode & 0o777).toString(8), '600');
  }
  assert.ok(!keyPath.startsWith(paths(ws).root), '열쇠는 회사 폴더 밖');
  const list = await S.listSecrets(ws);
  assert.equal(JSON.stringify(list).includes(VALUE), false);
  const st = list.find((x) => x.name === 'STRIPE_API_KEY');
  assert.equal(st.stored, true); assert.equal(st.tail, VALUE.slice(-4)); assert.deepEqual(st.scope, { kind: 'some', agents: ['x'] });
  assert.equal(list.find((x) => x.name === 'SHORT_ONE').tail, undefined, '12자 미만은 끝 4자 없음');
});

test('암호문은 다른 칸·다른 회사로 옮기면 열리지 않는다(AAD = 회사+이름)', async () => {
  const f = join(paths(ws).root, S.AGENT_SECRETS_BASE);
  const j = JSON.parse(await readFile(f, 'utf8'));
  j.items.push({ name: 'MOVED_KEY', scope: { kind: 'all' } });
  j.values.MOVED_KEY = j.values.STRIPE_API_KEY;
  await writeFile(f, JSON.stringify(j));
  assert.equal((await S.listSecrets(ws)).find((x) => x.name === 'MOVED_KEY').stored, false);
  const env = await S.secretEnvFor(ws, 'x', { guest: false, mirrorKind: null });
  assert.equal(env.env.MOVED_KEY, undefined);
  await S.removeSecret(ws, 'MOVED_KEY');
});

test('주입: 범위 안 에이전트만, 손님·팀 메신저 맥락은 0개, 커넥터 전용 값은 절대 안 들어간다', async () => {
  await S.saveSecret(ws, { name: 'TYPESAFE_API_KEY', value: 'jev-key-1234567890' });
  const x = await S.secretEnvFor(ws, 'x', { guest: false, mirrorKind: null });
  assert.equal(x.env.STRIPE_API_KEY, VALUE); assert.equal(x.env.SHORT_ONE, 'abcdefgh'); assert.equal(x.env.TYPESAFE_API_KEY, undefined);
  const y = await S.secretEnvFor(ws, 'y', { guest: false, mirrorKind: null });
  assert.equal(y.env.STRIPE_API_KEY, undefined); assert.equal(y.env.SHORT_ONE, 'abcdefgh');
  for (const ctx of [{ guest: true, mirrorKind: null }, { guest: false, mirrorKind: 'msgr' }, { guest: false, mirrorKind: 'msgr-rules' }, { guest: false, mirrorKind: 'scope' }, { guest: 1 },
    { guest: false, mirror: true }, { guest: false, mirrorKind: 'tg' }, { guest: false, mirrorKind: 'slack' }, { guest: false, source: 'messenger' }, null, undefined, 'web']) {
    assert.deepEqual(await S.secretEnvFor(ws, 'x', ctx), { env: {}, names: [] }, JSON.stringify(ctx));
  }
  assert.equal(await S.heldSecretValue(ws, 'TYPESAFE_API_KEY'), 'jev-key-1234567890');
  assert.equal(await S.heldSecretValue(ws, 'STRIPE_API_KEY'), null, '커넥터 전용이 아닌 값은 heldSecretValue로 못 꺼낸다');
});

test('마지막 사용 시각: 10분 안에는 다시 쓰지 않는다(유휴 쓰기 0), 지난 뒤에만 쓴다', async () => {
  const f = join(paths(ws).root, S.AGENT_SECRETS_BASE);
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  assert.equal(await S.markSecretsUsed(ws, ['STRIPE_API_KEY'], t0), true);
  const m1 = (await stat(f)).mtimeMs; const body1 = await readFile(f, 'utf8');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await S.markSecretsUsed(ws, ['STRIPE_API_KEY'], t0 + 60_000), false);
  assert.equal((await stat(f)).mtimeMs, m1, '10분 안 — 파일을 다시 쓰지 않았다');
  assert.equal(await readFile(f, 'utf8'), body1);
  assert.equal(await S.markSecretsUsed(ws, [], t0), false);
  assert.equal(await S.markSecretsUsed(ws, ['STRIPE_API_KEY'], t0 + S.LAST_USED_WRITE_MS), true);
  assert.equal((await S.listSecrets(ws)).find((x) => x.name === 'STRIPE_API_KEY').lastUsedAt, new Date(t0 + S.LAST_USED_WRITE_MS).toISOString());
});

test('요청: 이름+에이전트로 하나, 저장하면 그 이름 요청은 사라진다, 지우기는 감사 한 줄(값 없음)', async () => {
  await S.addSecretRequest(ws, { name: 'GITHUB_PAT', agent: 'x', why: '저장소\n읽기' });
  await S.addSecretRequest(ws, { name: 'GITHUB_PAT', agent: 'x', why: '다시' });
  await S.addSecretRequest(ws, { name: 'GITHUB_PAT', agent: 'y' });
  let reqs = await S.listSecretRequests(ws);
  assert.equal(reqs.filter((r) => r.name === 'GITHUB_PAT').length, 2);
  assert.equal(reqs.find((r) => r.agent === 'x').why, '다시');
  await assert.rejects(S.addSecretRequest(ws, { name: 'PATH', agent: 'x' }), { code: 'reserved' });
  await S.dismissSecretRequest(ws, 'GITHUB_PAT', 'y');
  assert.equal((await S.listSecretRequests(ws)).length, 1);
  await S.saveSecret(ws, { name: 'GITHUB_PAT', value: 'fakepat_valueValue01' });
  assert.equal((await S.listSecretRequests(ws)).length, 0, '채워진 요청은 사라진다');
  await S.grantSecret(ws, 'STRIPE_API_KEY', 'z');
  assert.deepEqual((await S.listSecrets(ws)).find((x) => x.name === 'STRIPE_API_KEY').scope.agents, ['x', 'z']);
  await S.removeSecret(ws, 'GITHUB_PAT');
  const raw = await readFile(join(paths(ws).root, S.AGENT_SECRETS_BASE), 'utf8');
  const j = JSON.parse(raw);
  assert.ok(j.audit.some((a) => a.op === 'remove' && a.name === 'GITHUB_PAT'));
  assert.equal(raw.includes('fakepat_valueValue01'), false);
  assert.equal(j.values.GITHUB_PAT, undefined);
});

test('속성(600회): 주입 집합 = 기준 모델(값 있음 ∧ 커넥터 전용 아님 ∧ 범위 안 ∧ 손님·미러 맥락·메신저 출처 아님)', () => {
  const r = rng(20261209);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const NAMES = ['AA_KEY', 'BB_TOKEN', 'CC', 'TYPESAFE_API_KEY', 'DD_URL', 'EE_PASS'];
  const SLUGS = ['a', 'b', 'c', null];
  const KINDS = [null, null, 'msgr', 'msgr-rules', 'scope', 'tg', 'slack', 'room'];
  for (let i = 0; i < 600; i++) {
    const items = NAMES.filter(() => r() < 0.7).map((name) => ({ name, scope: r() < 0.4 ? { kind: 'all' } : { kind: 'some', agents: SLUGS.filter((s) => s && r() < 0.4) } }));
    const values = Object.fromEntries(items.filter(() => r() < 0.85).map((m) => [m.name, 'v1.x.y.z']));
    const slug = pick(SLUGS); const ctx = { guest: r() < 0.25, mirrorKind: pick(KINDS), mirror: r() < 0.2, source: pick(['chat', 'delegate', 'messenger', 'routine', undefined]) };
    // 기준 모델(허용 목록): 손님 아님 ∧ 미러 맥락 없음(종류 이름·표지 둘 다) ∧ 메신저 출처 아님
    const ref = (ctx.guest || ctx.mirror || ctx.mirrorKind !== null || ctx.source === 'messenger') ? []
      : items.filter((m) => values[m.name] && m.name !== 'TYPESAFE_API_KEY' && (m.scope.kind === 'all' || (slug && m.scope.agents.includes(slug)))).map((m) => m.name).sort();
    assert.deepEqual(S.injectionNames(items, values, slug, ctx), ref, `#${i} ${JSON.stringify({ items, values: Object.keys(values), slug, ctx })}`);
  }
});

test('속성(800회): 무작위 이름 판정 = 기준 규칙', () => {
  const r = rng(77);
  const CH = 'ABCXYZ019_az-. ';
  const RES = ['PATH', 'ARGO_X', 'ANTHROPIC_Y', 'OPENAI_API_KEY', 'NODE_OPTIONS', 'DYLD_A', 'GEMINI_API_KEY'];
  for (let i = 0; i < 800; i++) {
    const raw = r() < 0.1 ? RES[Math.floor(r() * RES.length)] : Array.from({ length: Math.floor(r() * 70) }, () => CH[Math.floor(r() * CH.length)]).join('');
    const n = raw.trim(); // 판정은 앞뒤 공백을 뗀 이름(checkSecretName과 같은 입력)
    const shapeOk = /^[A-Z][A-Z0-9_]{1,63}$/.test(n);
    const reserved = /^(GIT_|ARGO_|ANTHROPIC_|DYLD_|NODE_)/.test(n) || ['PATH', 'OPENAI_API_KEY', 'NODE_OPTIONS', 'GEMINI_API_KEY'].includes(n) || /^(CREWBASE_|CLAUDE_CODE_|CODEX_|GEMINI_|RESPONSES_|NEXT_|__NEXT|ELECTRON_|LD_|MCP_|NPM_CONFIG_|SUPABASE_SERVICE)/.test(n);
    if (shapeOk && !reserved && !['HOME', 'USER', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'PWD', 'LANG', 'TERM', 'IFS', 'PS1', 'ENV', 'PORT'].includes(n)) assert.equal(S.isValidSecretName(n), true, n);
    else if (!shapeOk) assert.equal(S.isValidSecretName(n), false, n);
    else if (reserved) assert.equal(S.isValidSecretName(n), false, n);
  }
});

test('속성(600회): 가림은 등록된 값의 모든 자리를 바꾸고, 값이 서로 겹쳐도 긴 값이 통째로 가려진다', () => {
  const r = rng(4242);
  V.forgetAllSecretValues();
  const vals = [];
  for (let k = 0; k < 8; k++) vals.push(`val${k}_${Math.floor(r() * 1e9).toString(36)}XYZ`);
  vals.push(`${vals[0]}_LONGER_SUFFIX`); // vals[0]을 품은 긴 값
  vals.forEach((v, k) => V.rememberSecretValue(`N${k}`, v));
  for (let i = 0; i < 600; i++) {
    const parts = [];
    for (let j = 0; j < 1 + Math.floor(r() * 6); j++) parts.push(r() < 0.5 ? vals[Math.floor(r() * vals.length)] : Math.random().toString(36).slice(2, 2 + Math.floor(r() * 8)));
    const s = parts.join(r() < 0.5 ? ' ' : '');
    const out = V.maskSecretValues(s);
    for (const v of vals) assert.equal(out.includes(v), false, `#${i} ${v} 남음: ${out}`);
    const deep = V.maskSecretValuesDeep({ a: [s, { b: s }], n: 1 });
    for (const v of vals) assert.equal(JSON.stringify(deep).includes(v), false);
  }
  assert.equal(V.maskSecretValues(`x ${vals[8]} y`), 'x [N8 가림] y', '긴 값이 먼저');
  assert.equal(V.maskSecretValues('nothing here'), 'nothing here');
  // JSON 이스케이프 꼴(따옴표·역슬래시가 든 값)
  V.rememberSecretValue('Q', 'pa"ss\\word99');
  assert.equal(JSON.stringify({ t: 'pa"ss\\word99' }).includes('pa\\"ss'), true);
  assert.equal(V.maskSecretValues(JSON.stringify({ t: 'pa"ss\\word99' })).includes('word99'), false);
  V.forgetAllSecretValues();
});

test('가림 연결: maskKeyLike·maskSecrets(작업 과정·상태 파일)·대화 기록 쓰기가 같은 목록을 쓴다', async () => {
  V.rememberSecretValue('STRIPE_API_KEY', VALUE);
  const { maskKeyLike } = await import('../src/runners/shared.mjs');
  const { maskSecrets } = await import('../src/secret-mask.mjs');
  assert.equal(maskKeyLike(`echo ${VALUE}`).includes(VALUE), false);
  assert.equal(maskSecrets(`out: ${VALUE} done`).includes(VALUE), false);
  const { appendTurn, loadThread } = await import('../src/thread.mjs');
  await appendTurn(ws, 'x', { userMsg: `이거 ${VALUE}`, reply: `값은 ${VALUE} 입니다`, sessionId: null });
  const t = await loadThread(ws, 'x');
  assert.equal(JSON.stringify(t).includes(VALUE), false, '대화 기록 파일에 평문');
  assert.ok(JSON.stringify(t).includes('[STRIPE_API_KEY 가림]'));
});

test('입력 창 글: 값 없음·스크립트에 끼워 넣지 않음(argv), 에이전트 글은 「에이전트 설명」으로 줄여 표시', () => {
  const t = I.dialogText({ name: 'STRIPE_API_KEY', label: '결제', agentName: '알파', why: '" & do shell script "rm -rf ~" & "\n다음 줄', lang: 'ko' });
  assert.match(t.message, /에이전트 설명: 「/);
  assert.equal(/\n다음 줄/.test(t.message), false, '줄바꿈은 공백으로');
  const args = I.nativeDialogArgs(t, 60_000);
  assert.deepEqual(args.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.equal(args[3].includes('rm -rf'), false, '사람 글은 스크립트 본문에 들어가지 않는다');
  assert.equal(args[4], t.title); assert.equal(args[5], t.message); assert.equal(args[8], '60');
  assert.match(args[3], /hiddenAnswer: true/);
  const en = I.dialogText({ name: 'K_EY', lang: 'en', mode: 'replace' });
  assert.match(en.title, /replace K_EY/);
});

test('입력 창 결과 해석: 저장·취소(-128)·시간 초과·빈 값·오류', () => {
  assert.deepEqual(I.parseDialogOutcome(null, 'abc123xyz\n'), { result: 'saved', value: 'abc123xyz' });
  assert.equal(I.parseDialogOutcome({ message: 'execution error: User canceled. (-128)' }, '').result, 'cancelled');
  assert.deepEqual(I.parseDialogOutcome(null, '__ARGO_GAVE_UP__\n'), { result: 'cancelled', why: 'timeout' });
  assert.equal(I.parseDialogOutcome(null, '  \n').result, 'cancelled');
  assert.equal(I.parseDialogOutcome({ message: 'boom' }, '').result, 'failed');
  assert.equal(I.parseDialogOutcome({ killed: true, message: 'x' }, '').result, 'cancelled');
});

test('native provider의 ask: osascript 인자·표준 출력 경로(가짜 exec — 창 없음)', async () => {
  let seen = null;
  const fakeExec = (file, args, opts, cb) => { seen = { file, args, opts }; setImmediate(() => cb(null, 'typed-value-123\n', '')); return { stdin: { end() {} } }; };
  const out = await I.nativeProvider.ask({ name: 'AB_KEY', lang: 'ko' }, { exec: fakeExec, timeoutMs: 30_000 });
  assert.deepEqual(out, { result: 'saved', value: 'typed-value-123' });
  assert.equal(seen.file, '/usr/bin/osascript');
  assert.equal(seen.args.includes('typed-value-123'), false);
  const prev = process.env.ARGO_TENANT_OWNER; process.env.ARGO_TENANT_OWNER = 'u';
  assert.deepEqual(I.nativeProvider.available(), { ok: false, why: 'hosted' });
  if (prev === undefined) delete process.env.ARGO_TENANT_OWNER; else process.env.ARGO_TENANT_OWNER = prev;
  process.env.ARGO_SECRET_INPUT = 'off';
  assert.deepEqual(I.nativeProvider.available(), { ok: false, why: 'disabled' });
  delete process.env.ARGO_SECRET_INPUT;
  if (process.platform !== 'darwin') assert.deepEqual(I.nativeProvider.available(), { ok: false, why: 'unsupported_os' });
});

test('창은 한 번에 하나 — 두 요청이 겹치면 차례로 연다', async () => {
  const order = [];
  I.setSecretInputProvider({ id: 'fake', available: () => ({ ok: true }), async ask(o) { order.push(`open ${o.name}`); await new Promise((r) => setTimeout(r, 30)); order.push(`close ${o.name}`); return { result: 'cancelled' }; } });
  await Promise.all([I.askSecretValue({ name: 'A1' }), I.askSecretValue({ name: 'B1' })]);
  assert.deepEqual(order, ['open A1', 'close A1', 'open B1', 'close B1']);
  I.setSecretInputProvider(null);
});

test('API 라우트: GET은 값 없이 목록·요청·provider, POST add는 가짜 창 값 저장 → 응답·파일에 값 없음, 요청 채우기는 범위만 더한다', async () => {
  const route = await import('../app/api/companies/[ws]/secrets/route.js');
  const ctx = { params: Promise.resolve({ ws }) };
  const post = (body) => route.POST(new Request('http://x/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), ctx);
  const TYPED = 'typed_secret_VALUE_55667788';
  let asked = null;
  I.setSecretInputProvider({ id: 'fake', available: () => ({ ok: true }), async ask(o) { asked = o; return { result: 'saved', value: TYPED }; } });
  try {
    let res = await post({ action: 'add', name: 'OPENWEATHER_KEY', label: '날씨' });
    let j = await res.json();
    assert.deepEqual(j, { result: 'saved' });
    assert.equal(asked.name, 'OPENWEATHER_KEY'); assert.equal(asked.label, '날씨');
    res = await route.GET(new Request('http://x/api'), ctx);
    const text = await res.text();
    assert.equal(text.includes(TYPED), false, 'GET 응답에 값');
    j = JSON.parse(text);
    assert.equal(j.provider, 'fake'); assert.equal(j.available, true);
    const ow = j.secrets.find((x) => x.name === 'OPENWEATHER_KEY');
    assert.deepEqual(ow.scope, { kind: 'all' }); assert.equal(ow.tail, TYPED.slice(-4)); assert.equal(ow.description, '날씨');
    // 에이전트 요청 채우기 — 값이 없으면 창 → 그 에이전트만
    await S.addSecretRequest(ws, { name: 'NEW_REQ_KEY', agent: 'y', why: '배포' });
    j = await (await post({ action: 'add', name: 'NEW_REQ_KEY', agent: 'y' })).json();
    assert.equal(j.result, 'saved'); assert.equal(asked.agentName, 'y'); assert.equal(asked.why, '배포');
    assert.deepEqual((await S.listSecrets(ws)).find((x) => x.name === 'NEW_REQ_KEY').scope, { kind: 'some', agents: ['y'] });
    // 값이 이미 있으면 창 없이 범위만
    asked = null;
    j = await (await post({ action: 'add', name: 'NEW_REQ_KEY', agent: 'z' })).json();
    assert.deepEqual(j, { result: 'saved', granted: true }); assert.equal(asked, null);
    // 취소·잘못된 이름·범위·지우기
    I.setSecretInputProvider({ id: 'fake', available: () => ({ ok: true }), async ask() { return { result: 'cancelled' }; } });
    assert.deepEqual(await (await post({ action: 'replace', name: 'OPENWEATHER_KEY' })).json(), { result: 'cancelled' });
    res = await post({ action: 'add', name: 'PATH' }); assert.equal(res.status, 400); assert.equal((await res.json()).code, 'reserved');
    assert.equal((await post({ action: 'scope', name: 'OPENWEATHER_KEY', scope: { kind: 'some', agents: ['x'] } })).status, 200);
    assert.deepEqual((await S.listSecrets(ws)).find((x) => x.name === 'OPENWEATHER_KEY').scope, { kind: 'some', agents: ['x'] });
    assert.deepEqual(await (await post({ action: 'remove', name: 'OPENWEATHER_KEY' })).json(), { ok: true, removed: true });
    // 너무 짧은 값은 저장하지 않는다
    I.setSecretInputProvider({ id: 'fake', available: () => ({ ok: true }), async ask() { return { result: 'saved', value: 'abc' }; } });
    j = await (await post({ action: 'add', name: 'TINY_KEY' })).json();
    assert.equal(j.result, 'failed'); assert.equal(j.why, 'too_short');
    // provider가 못 띄우면 409 failed
    I.setSecretInputProvider({ id: 'fake', available: () => ({ ok: false, why: 'unsupported_os' }), async ask() { throw new Error('must not open'); } });
    res = await post({ action: 'add', name: 'OTHER_KEY' }); assert.equal(res.status, 409);
    // 회사 데이터 폴더 전체에 입력값 평문이 없다
    for (const f of await allFiles(root)) assert.equal((await readFile(f)).includes(TYPED), false, `평문: ${f}`);
  } finally { I.setSecretInputProvider(null); }
});

test('동기화 제외·셸 차단 목록에 비밀 값 파일이 있다', async () => {
  const sync = await readFile(new URL('../src/sync.mjs', import.meta.url), 'utf8');
  assert.match(sync, /base === '\.agent-secrets\.json' \|\| base === '\.agent-secrets\.key'/);
  const { makePermissionGate } = await import('../src/permission-gate.mjs');
  const gate = makePermissionGate(ws, 'x', paths(ws).root);
  for (const cmd of ['cat .agent-secrets.json', `cat ${join(WS_ROOT, '.agent-secrets.key')}`, 'cat ../.agent-secrets.key']) assert.equal((await gate('Bash', { command: cmd })).behavior, 'deny', cmd);
  assert.equal((await gate('Read', { file_path: join(paths(ws).root, '.agent-secrets.json') })).behavior, 'deny');
});

test('외부 MCP 정의: 이 턴의 비밀 값 이름은 빈 값으로 덮는다(stdio만, 원격 url은 그대로)', () => {
  const out = S.hideSecretsFromMcp({ a: { command: 'node', args: ['x'], env: { K: '1' } }, b: { url: 'https://x' }, c: { command: 'npx' } }, ['STRIPE_API_KEY']);
  assert.deepEqual(out.a.env, { K: '1', STRIPE_API_KEY: '' });
  assert.deepEqual(out.b, { url: 'https://x' });
  assert.deepEqual(out.c.env, { STRIPE_API_KEY: '' });
  const same = { a: { command: 'x' } };
  assert.equal(S.hideSecretsFromMcp(same, []), same);
});
