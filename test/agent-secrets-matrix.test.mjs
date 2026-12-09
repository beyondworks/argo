// 비밀 값 주입 행렬 — 실행 경로(SDK·네이티브·CLI) × 턴 맥락(웹 주인·메신저 주인·메신저 손님) × 에이전트(범위 안·밖).
// 실제 chat()·주입 코드를 돌리고 벤더 턴(SDK query·네이티브 루프·CLI 실행)만 바꿔 끼워 실행 경로가 받은 env를 본다(msgr-guest-turn.test.mjs와 같은 장치).
// 실제 프로세스 사슬(SDK → CLI → Bash 자식)은 agent-secrets-sdk-turn.test.mjs가 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from './helpers/tmp.mjs';

const root = await mkdtemp(join(tmpdir(), 'argo-secret-matrix-'));
const fixtureHome = join(root, 'home');
await mkdir(fixtureHome, { recursive: true });
process.env.HOME = fixtureHome; process.env.USERPROFILE = fixtureHome;
Object.assign(process.env, { ARGO_ROOT: join(root, 'workspaces'), ARGO_CACHE_DIR: join(root, 'cache'), ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off' });
for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) process.env[key] = '';
const actualFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  if (new URL(String(url)).hostname !== '127.0.0.1') throw new Error('External network disabled in secret-matrix test');
  return actualFetch(url, options);
};

let runner = 'claude'; let seen = null;
globalThis.__secRunner = () => runner;
globalThis.__secTurn = (opts) => { seen = opts; return 'fixture finished'; };
const stubIterator = `const iterator = (async function* () {
    await globalThis.__secTurn(opts.options ?? opts);
    yield {type:'assistant', message:{content:[{type:'text',text:'fixture finished'}]}};
    yield {type:'result', subtype:'success', session_id:'fixture', result:'fixture finished', usage:{input_tokens:1,output_tokens:1}, total_cost_usd:0};
  })(); iterator.interrupt = async () => {}; return iterator;`;
const wrappers = new Map();
for (const [specifier, replacements] of [
  ['./runners.mjs', `export const resolveRunner = async () => ({runner: globalThis.__secRunner(), available:true, fellBack:false});
    export const runnerCredType = async () => 'host'; export const runnerCredEnv = async () => null;
    export const sdkEnvFor = async () => ({ RUNNER_BASE: '1' }); export const isBilledRunner = async () => false;
    export const externalExec = (opts) => globalThis.__secTurn(opts);`],
  ['./connectors.mjs', 'export const connectorBriefing = async () => [];'],
  ['./runners/catalog-remote.mjs', 'export const loadRemoteCatalog = async () => null;'],
  ['./engine/native-query.mjs', `export function nativeQuery(opts) { ${stubIterator} }`],
]) {
  const real = new URL(`../src/${specifier.slice(2)}`, import.meta.url).href;
  wrappers.set(specifier, `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(real)}; ${replacements}`)}`);
}
const sdk = import.meta.resolve('@anthropic-ai/claude-agent-sdk');
wrappers.set('@anthropic-ai/claude-agent-sdk', `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(sdk)};
  export function query(opts) { ${stubIterator} }`)}`);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/src/chat.mjs') && wrappers.has(specifier)) return { url: wrappers.get(specifier), shortCircuit: true };
  return next(specifier, context);
} });

const { chat } = await import('../src/chat.mjs');
const { createCompany, paths } = await import('../src/workspace.mjs');
const { saveSecret } = await import('../src/agent-secrets.mjs');
after(() => { hooks.deregister(); globalThis.fetch = actualFetch; delete globalThis.__secRunner; delete globalThis.__secTurn; });

const OWNER = 'owner-uid'; const GUEST = 'guest-uid';
const ctxOf = (ws, origin) => ({ kind: 'msgr', chatType: 'group', channelKind: 'public', orgId: 'org-1', channelId: 'ch-1', crewId: 'crew-1',
  threadRoot: 1, sourceMsgId: 1, uid: OWNER, wsId: ws, origin, rootAuthor: null, hop: 0, orgSlug: null, channelName: 'general', peers: [], handoffs: [] });

const IN = 'inScope_value_1234567890'; const ALL = 'everyone_value_0987654321'; const HELD = 'heldJev_value_5555555555';
let seq = 0;
async function setup(card) {
  const ws = `secmx-${++seq}`;
  await createCompany(ws, 'Secret matrix', 'owner');
  await mkdir(paths(ws).agents, { recursive: true });
  for (const slug of ['alpha', 'beta']) await writeFile(join(paths(ws).agents, `${slug}.md`), `---\nname: ${slug}\nrunner: ${card}\n---\nQA fixture`);
  await saveSecret(ws, { name: 'ALPHA_ONLY', value: IN, scope: { kind: 'some', agents: ['alpha'] } });
  await saveSecret(ws, { name: 'FOR_ALL', value: ALL });
  await saveSecret(ws, { name: 'TYPESAFE_API_KEY', value: HELD });
  await writeFile(paths(ws).mcp, JSON.stringify({ servers: { ext: { command: process.execPath, args: ['ext-mcp.js'] } } })); // 회사의 제3자 stdio MCP
  return ws;
}
/** 실행 경로가 받은 env — SDK query는 options.env, 네이티브는 opts.env, CLI는 opts.cred.env. */
const envOf = (o) => (o?.cred !== undefined ? (o.cred?.env ?? {}) : (o?.env ?? {}));

const PATHS = [
  { label: 'SDK(claude)', card: 'claude', native: 'off' },
  { label: '네이티브(openrouter)', card: 'openrouter', native: 'openrouter' },
  { label: 'CLI(codex)', card: 'codex', native: 'off' },
];
for (const p of PATHS) {
  test(`${p.label}: 웹 주인 턴 — 범위 안 에이전트는 두 값, 범위 밖은 모두 값만, 커넥터 전용 값은 없다`, async () => {
    runner = p.card; process.env.ARGO_NATIVE_RUNNERS = p.native;
    try {
      const ws = await setup(p.card);
      seen = null; await chat(ws, 'alpha', 'hi', null, {});
      let env = envOf(seen);
      assert.ok(seen, '벤더 턴이 돌았다');
      assert.equal(env.ALPHA_ONLY, IN); assert.equal(env.FOR_ALL, ALL); assert.equal(env.TYPESAFE_API_KEY, undefined);
      if (p.card !== 'codex') assert.equal(env.RUNNER_BASE, '1', '러너 기본 env는 그대로 남는다');
      const ext = (seen.mcpServers ?? {}).ext;
      if (ext) assert.deepEqual([ext.env?.ALPHA_ONLY, ext.env?.FOR_ALL], ['', ''], '외부 MCP 자식은 값을 받지 않는다(빈 값으로 덮음)');
      else assert.fail(`${p.label}: 외부 MCP 정의가 벤더 턴에 없다 — ${Object.keys(seen.mcpServers ?? {}).join(',')}`);
      seen = null; await chat(ws, 'beta', 'hi', null, {});
      env = envOf(seen);
      assert.equal(env.ALPHA_ONLY, undefined, '범위 밖 에이전트'); assert.equal(env.FOR_ALL, ALL); assert.equal(env.TYPESAFE_API_KEY, undefined);
    } finally { process.env.ARGO_NATIVE_RUNNERS = 'off'; }
  });

  test(`${p.label}: 팀 메신저 턴(주인·손님 모두) — 비밀 값 0개`, async () => {
    runner = p.card; process.env.ARGO_NATIVE_RUNNERS = p.native;
    try {
      const ws = await setup(p.card);
      for (const who of [OWNER, GUEST]) {
        seen = null; await chat(ws, 'alpha', 'hi', null, { mirrorCtx: ctxOf(ws, who), source: 'messenger', journal: { off: true } });
        if (p.card === 'codex' && who === GUEST) { assert.equal(seen, null, '손님 CLI 턴은 실행되지 않는다(기존 거절)'); continue; }
        const env = envOf(seen);
        assert.ok(seen, `벤더 턴(${who})`);
        for (const k of ['ALPHA_ONLY', 'FOR_ALL', 'TYPESAFE_API_KEY']) assert.equal(env[k], undefined, `${who} ${k}`);
        assert.equal(Object.values(env).some((v) => [IN, ALL, HELD].includes(v)), false, `${who}: 값이 다른 이름으로도 없다`);
      }
    } finally { process.env.ARGO_NATIVE_RUNNERS = 'off'; }
  });
}

test('CLI 경로: 호스트 로그인(cred null)의 뜻은 그대로 — 비밀 값이 없으면 cred도 null로 넘어간다', async () => {
  runner = 'codex';
  const ws = `secmx-${++seq}`;
  await createCompany(ws, 'No secrets', 'owner');
  await mkdir(paths(ws).agents, { recursive: true });
  await writeFile(join(paths(ws).agents, 'alpha.md'), '---\nname: alpha\nrunner: codex\n---\nQA');
  seen = null; await chat(ws, 'alpha', 'hi', null, {});
  assert.ok(seen); assert.equal(seen.cred, null);
});

test('맥락 없는 메신저 이어 실행(source messenger, 옮긴 방) — 비밀 값 0개', async () => {
  runner = 'claude'; process.env.ARGO_NATIVE_RUNNERS = 'off';
  const ws = await setup('claude');
  seen = null; await chat(ws, 'alpha', 'hi', null, { source: 'messenger' });
  const env = envOf(seen);
  for (const k of ['ALPHA_ONLY', 'FOR_ALL']) assert.equal(env[k], undefined, k);
});
