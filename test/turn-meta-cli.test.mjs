// 답 줄 실행 정보(runMeta) — 한 번 실행하고 끝나는 CLI 러너 경로(codex exec 등). chat()째 실행하고 externalExec만 가짜로 끼운다(chat-steer-cli.test.mjs와 같은 로더 훅).
// 잠그는 것: runner = 실제로 돈 러너, model = CLI에 넘긴 모델(카드 모델), 넘긴 모델이 없으면(러너 기본) model을 빼고, CLI는 토큰 수가 없어 usage도 뺀다. ms는 턴 전체 시간.
// 실제 codex가 PATH에 있어도 가려지지 않는다 — 실행 파일을 부르지 않고 externalExec를 바꿔 끼운다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-meta-cli-home-'));
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-meta-cli-'));
process.env.ARGO_CACHE_DIR = join(process.env.ARGO_ROOT, 'cache');
process.env.ARGO_MODEL_CATALOG = process.env.ARGO_NATIVE_RUNNERS = 'off';
const fetchBefore = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('Network disabled in meta CLI test'); };
const calls = [];
globalThis.__metaCliExec = async (args) => { calls.push(args); await new Promise((r) => setTimeout(r, 15)); return '답'; };
const real = new URL('../src/runners.mjs', import.meta.url).href;
const wrapper = `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(real)};
  export const resolveRunner = async () => ({runner:'codex',available:true,fellBack:false});
  export const runnerCredType = async () => 'host'; export const runnerCredEnv = async () => ({});
  export const isBilledRunner = async () => false;
  export const externalExec = (args) => globalThis.__metaCliExec(args);`)}`;
const connectors = `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(new URL('../src/connectors.mjs', import.meta.url).href)}; export const connectorBriefing = async () => [];`)}`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/src/chat.mjs') && specifier === './runners.mjs') return { url: wrapper, shortCircuit: true };
  if (context.parentURL?.endsWith('/src/chat.mjs') && specifier === './connectors.mjs') return { url: connectors, shortCircuit: true };
  return next(specifier, context);
} });
after(() => { hooks.deregister(); globalThis.fetch = fetchBefore; delete globalThis.__metaCliExec; });
const { createCompany, paths } = await import('../src/workspace.mjs');
const { chat } = await import('../src/chat.mjs');
const { RUNNERS } = await import('../src/runners/catalog.mjs');
const { runMetaFields } = await import('../src/thread.mjs');

const CARD_MODEL = RUNNERS.codex.models.find((m) => m.id && !m.gated)?.id;
async function setup(ws, model) {
  await createCompany(ws, 'Meta CLI', 'owner');
  await mkdir(paths(ws).agents, { recursive: true });
  await writeFile(join(paths(ws).agents, 'alpha.md'), `---\nname: Alpha\nrunner: codex\n${model ? `model: ${model}\n` : ''}---\nFixture agent`);
}

test('CLI 턴: 카드 모델이 있으면 runMeta = { runner: codex, model: CLI에 넘긴 모델, ms }, usage 없음', async () => {
  assert.ok(CARD_MODEL, 'codex 목록에 게이트 아닌 모델이 있다');
  const ws = 'meta-cli-1'; await setup(ws, CARD_MODEL); calls.length = 0;
  const r = await chat(ws, 'alpha', '지시', null, { journal: { off: true } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, CARD_MODEL, 'CLI에 넘긴 모델');
  assert.equal(r.runMeta.runner, 'codex');
  assert.equal(r.runMeta.model, CARD_MODEL);
  assert.equal(r.runMeta.usage, undefined);
  assert.ok(Number.isInteger(r.runMeta.ms) && r.runMeta.ms >= 15, `ms=${r.runMeta.ms}`);
  assert.deepEqual(Object.keys(runMetaFields(r.runMeta)).sort(), ['model', 'ms', 'runner']);
});

test('CLI 턴: 카드 모델이 없으면(러너 기본 — 이름을 모름) model을 빼고 runner·ms만', async () => {
  const ws = 'meta-cli-2'; await setup(ws, ''); calls.length = 0;
  const r = await chat(ws, 'alpha', '지시', null, { journal: { off: true } });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].model, `CLI에 넘긴 모델 없음: ${calls[0].model}`);
  assert.deepEqual(Object.keys(runMetaFields(r.runMeta)).sort(), ['ms', 'runner']);
  assert.equal(r.runMeta.runner, 'codex');
});
