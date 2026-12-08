// 회사 기본 모델(2026-12-08 유건 "설정쪽에서 기본 러너와 모델 선택해놓는 기능 넣어줘") — 설정 화면이 PUT /api/companies/:ws { defaultRunner, defaultModel }로 저장하고
// 크루 턴(chat.mjs)·원샷(oneshot.mjs)이 한 곳(catalog-remote resolveTurnModel)에서 고른다.
// 이 파일이 잠그는 것: ① 카드 모델 판정의 종전 동작(회사 기본 없음 = 바꾸기 전 식과 같다) ② 경우 표 칸마다 보낼 모델·고지
// ③ 성질 시험(시드 PRNG 600건) ④ 저장 검증(라우트 실호출) ⑤ 실제 Agent SDK 턴(엄격 가짜 딥시크 서버)에 간 모델.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';
import { mkdtemp } from './helpers/tmp.mjs';

const home = await mkdtemp(join(tmpdir(), 'argo-codm-home-'));
Object.assign(process.env, { ARGO_ROOT: await mkdtemp(join(tmpdir(), 'argo-codm-')), HOME: home, USERPROFILE: home, ARGO_ENC_VAULT: '0', ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off' });
for (const k of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'KIMI_API_KEY', 'GLM_API_KEY']) delete process.env[k];
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
globalThis.__argoScheduler = true; globalThis.__argoGateway = true; // 라우트 임포트가 상주 데몬을 띄우지 않게

const { RUNNERS, RUNNER_AUTH, RETIRED_MODEL_ALIASES, pickRunner } = await import('../src/runners/catalog.mjs');
const { resolveTurnModel, validateCompanyDefaultModel, normalizeModelId, effectiveModels } = await import('../src/runners/catalog-remote.mjs');
const { createCompany, loadCompany, updateCompany, paths } = await import('../src/workspace.mjs');

/** 바꾸기 전 chat.mjs 식 그대로(2026-12-08 feat/deepseek-runner 6655fc4f, src/chat.mjs 1662~1668) — 회사 기본이 없을 때 새 함수가 이것과 같아야 한다. */
function legacy(runner, explicit, fellBack) {
  const wantModel = normalizeModelId(runner, explicit);
  const knownHere = !!(wantModel && effectiveModels(runner).some((m) => m.id === wantModel));
  const effModel = fellBack ? '' : (knownHere ? wantModel : '');
  const modelFallback = (!fellBack && wantModel && !knownHere) ? { wanted: wantModel, runner } : null;
  return { want: wantModel, eff: effModel, modelFallback };
}

// 시드 PRNG(mulberry32) — 실패 재현을 위해 시드를 메시지에 싣는다
const prng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const IDS = Object.keys(RUNNER_AUTH).filter((id) => RUNNERS[id]);
const retiredOf = (rid) => Object.keys(RETIRED_MODEL_ALIASES[rid] ?? {});
/** 무작위 모델 id — 지금 목록·단종 id·모르는 id·다른 러너 id·빈 값 */
const randModel = (rnd, rid) => {
  const k = Math.floor(rnd() * 5);
  const cur = effectiveModels(rid).filter((m) => m.id);
  if (k === 0 && cur.length) return cur[Math.floor(rnd() * cur.length)].id;
  if (k === 1 && retiredOf(rid).length) return retiredOf(rid)[Math.floor(rnd() * retiredOf(rid).length)];
  if (k === 2) return `${rid}-unknown-${Math.floor(rnd() * 9)}`;
  if (k === 3) { const o = IDS[Math.floor(rnd() * IDS.length)]; const m = effectiveModels(o).filter((x) => x.id); return m.length ? m[Math.floor(rnd() * m.length)].id : ''; }
  return '';
};
/** runnerStatus 모양의 가짜(연결 여부만) — pickRunner가 보는 칸 */
const statusOf = (connected) => Object.fromEntries(IDS.map((id) => [id, { company: { connected: connected.has(id), invalid: false, type: RUNNER_AUTH[id].methods[0] } }]));
/** 턴과 같은 순서: pickRunner → resolveTurnModel */
const turn = ({ connected, agentRunner, agentModel, defaultRunner, defaultModel, noCompany = false }) => {
  const r = pickRunner(statusOf(connected), agentRunner || null, null, { defaultRunner: defaultRunner || null });
  return { r, tm: resolveTurnModel(r.runner, { explicit: agentModel, fellBack: !!r.fellBack, defaultRunner: defaultRunner || null, defaultModel, noCompany }) };
};

test('핀: 회사 기본이 없으면 새 판정 = 바꾸기 전 식(카드 러너·모델·폴백 전 경우, 시드 600건)', () => {
  const seed = 20261208; const rnd = prng(seed);
  for (let i = 0; i < 600; i++) {
    const rid = IDS[Math.floor(rnd() * IDS.length)];
    const explicit = randModel(rnd, IDS[Math.floor(rnd() * IDS.length)]);
    const fellBack = rnd() < 0.3;
    const old = legacy(rid, explicit, fellBack);
    for (const company of [{}, { defaultRunner: null, defaultModel: '' }, { defaultRunner: rid === 'claude' ? 'kimi' : 'claude', defaultModel: 'kimi-k3' }]) {
      const now = resolveTurnModel(rid, { explicit, fellBack, ...company });
      assert.deepEqual({ want: now.want, eff: now.eff, modelFallback: now.modelFallback }, old, `seed ${seed} #${i} ${rid} ${explicit} fellBack=${fellBack} ${JSON.stringify(company)}`);
    }
  }
});

test('핀: 카드 모델이 있으면 회사 기본 러너·모델과 무관하게 카드 모델(종전) — 단종 카드 모델은 대체 id, 목록 밖은 기본 + 고지(source 없음)', () => {
  const co = { defaultRunner: 'kimi', defaultModel: 'kimi-k3' };
  assert.equal(resolveTurnModel('claude', { explicit: 'claude-opus-5', ...co }).eff, 'claude-opus-5');
  assert.equal(resolveTurnModel('kimi', { explicit: 'kimi-k2.6', ...co }).eff, 'kimi-k3', '단종 카드 모델');
  assert.deepEqual(resolveTurnModel('kimi', { explicit: 'kimi-nope', ...co }).modelFallback, { wanted: 'kimi-nope', runner: 'kimi' });
});

/* ── 경우 표: 카드(runner?, model?) × 회사(defaultRunner?, defaultModel?) × 기본 러너 연결? × 모델 상태 → 보낼 모델·고지 ── */
const CASES = [
  // [이름, 입력, 기대 runner, 기대 eff, 기대 고지]
  ['C1 카드 비어 있음 · 회사 kimi/kimi-k3 · kimi 연결 · 현행', { connected: ['kimi', 'claude'], defaultRunner: 'kimi', defaultModel: 'kimi-k3' }, 'kimi', 'kimi-k3', null],
  ['C2 카드 비어 있음 · 회사 kimi/kimi-k2.6(단종) · 연결 → 대체 id, 고지 없음(카드 단종 모델과 같은 길)', { connected: ['kimi'], defaultRunner: 'kimi', defaultModel: 'kimi-k2.6' }, 'kimi', 'kimi-k3', null],
  ['C3 카드 비어 있음 · 회사 kimi/모르는 id · 연결 → 러너 기본 + 고지(source company)', { connected: ['kimi'], defaultRunner: 'kimi', defaultModel: 'kimi-zzz' }, 'kimi', '', { wanted: 'kimi-zzz', runner: 'kimi', source: 'company' }],
  ['C4 카드 비어 있음 · 회사 kimi/kimi-k3 · kimi 미연결(claude로) → 회사 모델 안 보냄, 고지 없음', { connected: ['claude'], defaultRunner: 'kimi', defaultModel: 'kimi-k3' }, 'claude', '', null],
  ['C5 카드 비어 있음 · 회사 러너만(모델 빈 값) → 러너 기본', { connected: ['kimi'], defaultRunner: 'kimi', defaultModel: '' }, 'kimi', '', null],
  ['C6 카드 비어 있음 · 회사 러너 없음 + 모델 값만 남음(옛 파일) → 쓰지 않음', { connected: ['claude'], defaultRunner: '', defaultModel: 'claude-opus-5' }, 'claude', '', null],
  ['C7 카드 runner=회사 기본 러너 · model 없음 → 회사 모델', { connected: ['kimi', 'claude'], agentRunner: 'kimi', defaultRunner: 'kimi', defaultModel: 'kimi-k3' }, 'kimi', 'kimi-k3', null],
  ['C8 카드 runner=다른 러너(연결) · model 없음 → 그 러너 기본', { connected: ['kimi', 'claude'], agentRunner: 'claude', defaultRunner: 'kimi', defaultModel: 'kimi-k3' }, 'claude', '', null],
  ['C9 카드 runner=미연결 러너 → 회사 기본 러너로 대체(fellBack) → 회사 모델도 카드 모델도 안 보냄(종전 대체 규칙)', { connected: ['kimi'], agentRunner: 'glm', defaultRunner: 'kimi', defaultModel: 'kimi-k3' }, 'kimi', '', null],
  ['C10 카드 runner 없음 · model 있음(회사 기본 러너 소속) → 카드 모델이 이긴다', { connected: ['claude'], agentModel: 'claude-sonnet-5', defaultRunner: 'claude', defaultModel: 'claude-opus-5' }, 'claude', 'claude-sonnet-5', null],
  ['C11 카드 runner·model 있음 → 카드 모델', { connected: ['claude', 'kimi'], agentRunner: 'claude', agentModel: 'claude-haiku-5-5', defaultRunner: 'claude', defaultModel: 'claude-opus-5' }, 'claude', 'claude-haiku-5-5', null],
  ['C12 카드 model 모르는 id · 회사 모델 현행 → 카드 고지(source 없음), 회사 모델로 바꿔치지 않음', { connected: ['claude'], agentModel: 'claude-nope', defaultRunner: 'claude', defaultModel: 'claude-opus-5' }, 'claude', '', { wanted: 'claude-nope', runner: 'claude' }],
  ['C13 게이트 강등 재시도(noCompany) → 회사 모델 다시 안 고름', { connected: ['kimi'], defaultRunner: 'kimi', defaultModel: 'kimi-k3', noCompany: true }, 'kimi', '', null],
  ['C14 회사 모델이 다른 러너 id(옛 저장) → 러너 기본 + 고지(목록 밖)', { connected: ['kimi'], defaultRunner: 'kimi', defaultModel: 'claude-opus-5' }, 'kimi', '', { wanted: 'claude-opus-5', runner: 'kimi', source: 'company' }],
];
for (const [name, inp, runner, eff, fb] of CASES) {
  test(`경우 표 ${name}`, () => {
    const { r, tm } = turn({ ...inp, connected: new Set(inp.connected) });
    assert.equal(r.runner, runner, '도는 러너');
    assert.equal(tm.eff, eff, '보낼 모델(빈 값 = 러너 기본)');
    assert.deepEqual(tm.modelFallback, fb, '고지');
  });
}

test('성질(시드 PRNG 800건): 보낼 모델은 실제로 도는 러너의 유효 목록 안 · 회사 모델은 다른 러너로 안 샌다 · 유효한 카드 모델은 항상 이긴다', () => {
  const seed = 81208; const rnd = prng(seed);
  let usedCompany = 0; let leakChecks = 0;
  for (let i = 0; i < 800; i++) {
    const connected = new Set(IDS.filter(() => rnd() < 0.4));
    const agentRunner = rnd() < 0.5 ? IDS[Math.floor(rnd() * IDS.length)] : '';
    const agentModel = rnd() < 0.5 ? randModel(rnd, agentRunner || IDS[Math.floor(rnd() * IDS.length)]) : '';
    const defaultRunner = rnd() < 0.7 ? IDS[Math.floor(rnd() * IDS.length)] : '';
    const defaultModel = randModel(rnd, defaultRunner || 'claude');
    const ctx = `seed ${seed} #${i} ${JSON.stringify({ connected: [...connected], agentRunner, agentModel, defaultRunner, defaultModel })}`;
    const { r, tm } = turn({ connected, agentRunner, agentModel, defaultRunner, defaultModel });
    // 1) 보낼 모델은 그 러너 목록 안(빈 값 = 러너 기본)
    assert.ok(tm.eff === '' || effectiveModels(r.runner).some((m) => m.id === tm.eff), `목록 밖 모델이 벤더로: ${tm.eff} → ${r.runner} | ${ctx}`);
    // 2) 회사 모델은 회사 기본 러너가 실제로 돌 때만
    if (tm.source === 'company') { usedCompany += 1; assert.equal(r.runner, defaultRunner, `회사 모델이 다른 러너로 샜다 | ${ctx}`); assert.equal(r.fellBack, false, ctx); }
    if (!agentModel && defaultModel && r.runner !== defaultRunner) { leakChecks += 1; assert.equal(tm.raw, '', `다른 러너에 회사 모델 | ${ctx}`); }
    // 3) 카드 모델이 있으면 항상 카드 모델(대체 턴이 아니고 그 러너에서 유효하면 그대로 나간다)
    if (agentModel) {
      assert.notEqual(tm.source, 'company', ctx);
      const n = normalizeModelId(r.runner, agentModel);
      if (!r.fellBack && effectiveModels(r.runner).some((m) => m.id === n && n)) assert.equal(tm.eff, n, `카드 모델이 졌다 | ${ctx}`);
    }
  }
  assert.ok(usedCompany >= 30 && leakChecks >= 30, `분포가 두 성질을 실제로 시험한다(회사 모델 사용 ${usedCompany}, 누수 검사 ${leakChecks})`);
});

test('저장 검증(순수): 빈 값 통과 · 단종 → 대체 id · 모르는 id·다른 러너 id 거절 · 기본 러너 없이 모델만 거절', () => {
  assert.deepEqual(validateCompanyDefaultModel('kimi', ''), { ok: true, model: '' });
  assert.deepEqual(validateCompanyDefaultModel('', ''), { ok: true, model: '' });
  assert.deepEqual(validateCompanyDefaultModel('kimi', 'kimi-k2.6'), { ok: true, model: 'kimi-k3' });
  assert.deepEqual(validateCompanyDefaultModel('kimi', ' kimi-k3 '), { ok: true, model: 'kimi-k3' });
  assert.deepEqual(validateCompanyDefaultModel('kimi', 'kimi-zzz'), { ok: false, code: 'company_default_model_invalid' });
  assert.deepEqual(validateCompanyDefaultModel('kimi', 'claude-opus-5'), { ok: false, code: 'company_default_model_invalid' });
  assert.deepEqual(validateCompanyDefaultModel('', 'claude-opus-5'), { ok: false, code: 'company_default_model_no_runner' });
  assert.deepEqual(validateCompanyDefaultModel('nope-runner', 'x'), { ok: false, code: 'company_default_model_invalid' });
  assert.deepEqual(validateCompanyDefaultModel('claude', 42), { ok: false, code: 'company_default_model_invalid' });
  assert.deepEqual(validateCompanyDefaultModel('claude', 'toString'), { ok: false, code: 'company_default_model_invalid' }, '객체 기본 속성 이름');
});

/* ── 라우트 실호출(PUT/GET /api/companies/:ws) ── */
const route = await import('../app/api/companies/[ws]/route.js');
const put = async (ws, body, cookie = '') => { const res = await route.PUT(new Request(`http://localhost/api/companies/${ws}`, { method: 'PUT', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }), { params: Promise.resolve({ ws }) }); return { status: res.status, body: await res.json() }; };
const get = async (ws) => (await route.GET(new Request(`http://localhost/api/companies/${ws}?light=1`), { params: Promise.resolve({ ws }) })).json();

test('라우트 PUT/GET: 러너+모델 같이 저장 → GET에 실림 · 단종 id는 대체 id로 저장 · 모르는 id는 400(저장 안 됨) · 러너만 바꾸면 모델 비움', async () => {
  const ws = 'codm-route'; await createCompany(ws, '기본 모델', '사장', null, 'ko');
  let r = await put(ws, { defaultRunner: 'kimi', defaultModel: 'kimi-k2.6' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.company.defaultModel, 'kimi-k3', '단종 id는 대체 id로 저장');
  assert.equal((await get(ws)).company.defaultModel, 'kimi-k3', 'GET이 돌려준다');
  r = await put(ws, { defaultModel: 'kimi-zzz' });
  assert.equal(r.status, 400); assert.equal(r.body.errorCode, 'company_default_model_invalid');
  assert.match(r.body.error, /기본 러너에서 쓸 수 없는 모델/);
  assert.equal((await loadCompany(ws)).defaultModel, 'kimi-k3', '거절된 요청은 저장하지 않는다');
  r = await put(ws, { defaultModel: 'claude-opus-5' });
  assert.equal(r.status, 400, '저장된 러너(kimi) 기준으로 검증 — 다른 러너 모델 거절');
  r = await put(ws, { defaultModel: 'nope' }, 'argo-lang=en');
  assert.equal(r.status, 400);
  r = await put(ws, { defaultRunner: 'claude' });
  assert.equal(r.status, 200);
  assert.equal(r.body.company.defaultRunner, 'claude'); assert.equal(r.body.company.defaultModel, '', '러너가 바뀌고 모델을 안 보내면 옛 러너 모델을 비운다');
  r = await put(ws, { defaultRunner: 'claude', defaultModel: 'claude-opus-5' });
  assert.equal(r.body.company.defaultModel, 'claude-opus-5');
  r = await put(ws, { defaultRunner: 'claude' });
  assert.equal(r.body.company.defaultModel, 'claude-opus-5', '같은 러너를 다시 보내면 모델 유지');
  r = await put(ws, { defaultRunner: 'kimi', defaultModel: '' });
  assert.equal(r.status, 200); assert.equal(r.body.company.defaultModel, '', '화면 방식(러너 변경 + 빈 모델) — 러너 기본');
  r = await put(ws, { defaultRunner: '', defaultModel: 'claude-opus-5' });
  assert.equal(r.status, 400); assert.equal(r.body.errorCode, 'company_default_model_no_runner');
  r = await put(ws, { name: '이름만' });
  assert.equal(r.status, 200); assert.equal(r.body.company.defaultRunner, 'kimi', '무관한 저장은 러너·모델을 건드리지 않는다');
});

test('apimsg: 새 오류 코드 2개는 ko·en 둘 다', async () => {
  const { API_MSG } = await import('../app/apimsg.mjs');
  for (const c of ['company_default_model_invalid', 'company_default_model_no_runner']) {
    assert.equal(API_MSG[c].status, 400); assert.ok(API_MSG[c].ko && API_MSG[c].en, c); assert.notEqual(API_MSG[c].ko, API_MSG[c].en);
  }
});

/* ── 실제 Agent SDK 턴(엄격 가짜 딥시크 서버) ── */
const { startStrictVendor } = await import('./helpers/strict-vendor.mjs');
const { saveRunnerCred } = await import('../src/runners/creds.mjs');
const v = await startStrictVendor({ vendor: 'deepseek' });
process.env.DEEPSEEK_BASE_URL = v.base;
after(async () => { delete process.env.DEEPSEEK_BASE_URL; await v.close(); });
const sdkWs = 'codm-sdk';
await createCompany(sdkWs, '딥시크 회사', '사장', null, 'ko');
await saveRunnerCred(sdkWs, 'deepseek', 'apikey', 'sk-ds-test'); // 가짜 — 요청은 로컬 가짜 서버로만
await mkdir(paths(sdkWs).agents, { recursive: true });
await writeFile(join(paths(sdkWs).agents, 'auto.md'), '---\nname: 자동\nrole: 운영\n---\n# 자동\n러너·모델 미지정 크루.\n');
await writeFile(join(paths(sdkWs).agents, 'carded.md'), '---\nname: 카드\nrole: 운영\nrunner: deepseek\nmodel: deepseek-flash\n---\n# 카드\n모델 지정 크루.\n');
const { chat } = await import('../src/chat.mjs');
const { runOneShot } = await import('../src/oneshot.mjs');
const msgModels = (from) => v.calls.slice(from).filter((c) => c.url.split('?')[0] === '/v1/messages').map((c) => c.body.model);

test('실제 SDK 턴: 카드 미지정 크루는 회사 기본 모델(deepseek-v4-pro)로, 카드 모델 크루는 카드 모델로 간다', async () => {
  await updateCompany(sdkWs, { defaultRunner: 'deepseek', defaultModel: 'deepseek-v4-pro' });
  let from = v.calls.length;
  const a = await chat(sdkWs, 'auto', '안녕', null, {});
  assert.equal(a.modelFallback, undefined);
  const sent = msgModels(from);
  assert.ok(sent.length >= 1, '요청이 갔다');
  assert.deepEqual([...new Set(sent)], ['deepseek-v4-pro'], `이 턴의 모든 요청: ${sent.join(',')}`);
  from = v.calls.length;
  await chat(sdkWs, 'carded', '안녕', null, {});
  const sent2 = msgModels(from);
  assert.deepEqual([...new Set(sent2)], ['deepseek-flash'], `카드 모델이 이긴다: ${sent2.join(',')}`);
});

test('실제 SDK 턴: 저장 뒤 목록 밖이 된 회사 기본 모델은 벤더로 안 가고(엄격 서버가 400을 낼 id) 러너 기본 + modelFallback(source company)', async () => {
  await writeFile(paths(sdkWs).company, JSON.stringify({ ...(await loadCompany(sdkWs)), defaultRunner: 'deepseek', defaultModel: 'deepseek-chat' })); // 종료된 옛 이름 — PUT을 거치지 않은 옛 저장값
  const from = v.calls.length;
  const a = await chat(sdkWs, 'auto', '안녕', null, {});
  assert.deepEqual(a.modelFallback, { wanted: 'deepseek-chat', runner: 'deepseek', source: 'company' });
  const sent = msgModels(from);
  assert.deepEqual([...new Set(sent)], ['deepseek-flash'], `목록 밖 id는 안 나가고 러너 기본으로: ${sent.join(',')}`);
});

test('실제 SDK 원샷(러너 고정 없음): 회사 기본 러너로 돌면 회사 기본 모델, 호출자가 모델을 넘기면 그 값 판정(종전)', async () => {
  await updateCompany(sdkWs, { defaultRunner: 'deepseek', defaultModel: 'deepseek-v4-pro' });
  let from = v.calls.length;
  const r = await runOneShot(sdkWs, '안녕', { timeoutMs: 60_000 });
  assert.equal(r.runner, 'deepseek');
  assert.deepEqual([...new Set(msgModels(from))], ['deepseek-v4-pro']);
  from = v.calls.length;
  await runOneShot(sdkWs, '안녕', { timeoutMs: 60_000, model: 'deepseek-flash' });
  assert.deepEqual([...new Set(msgModels(from))], ['deepseek-flash'], '호출자 모델이 이긴다');
  from = v.calls.length;
  await runOneShot(sdkWs, '안녕', { pin: 'deepseek', timeoutMs: 60_000 });
  assert.deepEqual([...new Set(msgModels(from))], ['deepseek-flash'], 'pin(크루 턴의 요약)은 호출자가 넘긴 모델만 — 회사 기본을 덧붙이지 않는다(종전)');
});

test('실제 SDK 원샷: 회사 기본 모델이 게이트 모델(유료 전용)이면 원샷은 러너 기본으로 — 원샷에는 게이트 강등 재시도가 없다(분리 검수 MEDIUM)', async () => {
  const cat = await import('../src/runners/catalog-remote.mjs');
  cat._resetForTest();
  // 원격 오버레이로 딥시크에 게이트 모델 하나를 더한다 — 엄격 가짜 서버는 이 id를 400으로 거절하므로 새면 원샷이 실패한다
  await cat.loadRemoteCatalog({ fetchImpl: async () => ({ ok: true, json: async () => ({ schema: 1, runners: { deepseek: { add: [{ id: 'deepseek-gated-x', label: 'G', gated: true }] } } }) }), now: Date.now() });
  try {
    assert.equal(cat.effectiveModels('deepseek').find((m) => m.id === 'deepseek-gated-x')?.gated, true, '전제: 게이트 모델이 목록에 있다');
    const saved = await put(sdkWs, { defaultRunner: 'deepseek', defaultModel: 'deepseek-gated-x' });
    assert.equal(saved.status, 200, '게이트 모델도 저장은 된다(크루 턴은 강등 재시도가 있다)');
    const from = v.calls.length;
    const r = await runOneShot(sdkWs, '안녕', { timeoutMs: 60_000 });
    assert.equal(r.runner, 'deepseek');
    assert.deepEqual([...new Set(msgModels(from))], ['deepseek-flash']);
  } finally { cat._resetForTest(); await updateCompany(sdkWs, { defaultModel: '' }); }
});
