// 러너 카탈로그의 암묵적 불변 조건 — 러너 하나를 더하거나 모델을 뺄 때마다 손으로 맞추던 약속을 전 러너·무작위 입력으로 검사한다(2026-12-08 딥시크 추가·단종 정리).
// 새 의존성 없이 시드 고정 의사난수(mulberry32)로 돌린다 — 실패하면 시드와 입력이 메시지에 남아 그대로 재현된다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp } from './helpers/tmp.mjs';

process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-catprop-home-'));
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-catprop-'));
const cat = await import('../src/runners/catalog.mjs');
const { RUNNERS, RUNNER_AUTH, RETIRED_MODEL_ALIASES, isHiddenRunner } = cat;
const { validateOverlay, applyOverlay, normalizeModelId } = await import('../src/runners/catalog-remote.mjs');
const { scrubServerSecrets } = await import('../src/runners/shared.mjs');
const { PICK_ORDER } = await import('../app/runner-usable.mjs');

const SEED = Number(process.env.PROP_SEED ?? 20261208);
const RUNS = Number(process.env.PROP_RUNS ?? 2000);
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const ids = Object.keys(RUNNERS);
const allModelIds = (r) => RUNNERS[r].models.map((m) => m.id);
const randId = () => pick([
  () => pick(allModelIds(pick(ids))), // 실재 id
  () => pick(Object.keys(RETIRED_MODEL_ALIASES[pick(Object.keys(RETIRED_MODEL_ALIASES))])), // 폐기 id
  () => `x/${Math.floor(rnd() * 1e6).toString(36)}${pick(['', ':free', ' ', '\t'])}`, // 모르는 id(공백 포함)
  () => pick(['', '   ', 'toString', '__proto__', 'constructor', 'hasOwnProperty']), // 빈 값·객체 기본 속성 이름
])();

// 발행 스크립트 산출물(옛 앱이 받는 원격 카탈로그) — scripts/gen-model-catalog.mjs는 import하면 파일을 쓰므로 실행해서 읽는다
const repo = fileURLToPath(new URL('..', import.meta.url));
const out = join(await mkdtemp(join(tmpdir(), 'argo-catprop-gen-')), 'model-catalog.json');
execFileSync(process.execPath, [join(repo, 'scripts', 'gen-model-catalog.mjs'), out], { cwd: repo, stdio: 'pipe' });
const doc = JSON.parse(await readFile(out, 'utf8'));

test('P1. 러너 표 세 곳이 같은 러너를 안다 — RUNNERS = RUNNER_AUTH, 자동 선택 순서 = 숨김 아닌 러너', () => {
  assert.deepEqual(Object.keys(RUNNERS).sort(), Object.keys(RUNNER_AUTH).sort());
  assert.deepEqual([...PICK_ORDER].sort(), ids.filter((r) => !isHiddenRunner(r)).sort());
  assert.equal(new Set(PICK_ORDER).size, PICK_ORDER.length, '자동 선택 순서에 중복 없음');
});

test('P2. 러너마다 모델 id는 겹치지 않고, 적힌 ctx는 압축 기준(128,000) 이상의 정수다', () => {
  for (const r of ids) {
    const m = allModelIds(r);
    assert.equal(new Set(m).size, m.length, `${r} 모델 id 중복`);
    for (const x of RUNNERS[r].models) if (x.ctx !== undefined) assert.ok(Number.isInteger(x.ctx) && x.ctx >= 128_000, `${r}/${x.id} ctx ${x.ctx}`);
  }
});

test('P3. 기본 모델 상수는 모두 자기 러너 목록 안에 있다 — 없는 id가 벤더로 나가지 않게', () => {
  const pairs = Object.entries(cat).filter(([k, v]) => /^[A-Z]+_DEFAULT_MODEL$/.test(k) && typeof v === 'string');
  assert.ok(pairs.length >= 6, pairs.map(([k]) => k).join(','));
  for (const [k, v] of pairs) {
    const r = k.replace(/_DEFAULT_MODEL$/, '').toLowerCase();
    assert.ok(RUNNERS[r], `${k}: 러너 ${r} 없음`);
    assert.ok(allModelIds(r).includes(v), `${k}=${v}가 ${r} 목록 밖`);
  }
});

test('P4. 코드 폐기 별칭: 출발 id는 목록 밖, 목적지는 목록 안, 목적지가 다시 별칭이 아니다(1단)', () => {
  for (const [r, map] of Object.entries(RETIRED_MODEL_ALIASES)) {
    for (const [from, { to }] of Object.entries(map)) {
      assert.ok(!allModelIds(r).includes(from), `${r}/${from} 아직 목록에 있음`);
      assert.ok(allModelIds(r).includes(to), `${r}/${to} 목적지 없음`);
      assert.equal(Object.hasOwn(map, to), false, `${r}/${to} 2단 별칭`);
    }
  }
});

test('P5. 원격 카탈로그(옛 앱용): 별칭 목적지는 지금 목록이나 add에 있고, retire한 id를 목적지로 쓰지 않으며, 1단이다', () => {
  assert.ok(validateOverlay(doc), '생성물 스키마 통과');
  for (const [r, spec] of Object.entries(doc.runners)) {
    const known = new Set([...allModelIds(r), ...spec.add.map((m) => m.id)]);
    for (const [from, to] of Object.entries(spec.alias)) {
      assert.ok(known.has(to), `${r}/${from}→${to} 목적지가 옛 앱 목록에 들어가지 않는다`);
      assert.ok(!spec.retire.includes(to), `${r}/${to} retire된 목적지`);
      assert.equal(Object.hasOwn(spec.alias, to), false, `${r}/${to} 2단 별칭`);
    }
    for (const id of spec.retire) assert.ok(!allModelIds(r).includes(id) || spec.add.some((m) => m.id === id), `${r}/${id} retire했는데 코드 목록에 남음`);
  }
});

test(`P6. normalizeModelId는 멱등이고 객체 기본 속성 이름에 흔들리지 않는다 — 무작위 ${RUNS}회(시드 ${SEED})`, () => {
  for (let i = 0; i < RUNS; i += 1) {
    const r = pick(ids); const id = randId();
    const once = normalizeModelId(r, id, null);
    assert.equal(typeof once, 'string', `seed=${SEED} i=${i} ${r} ${JSON.stringify(id)}`);
    assert.equal(normalizeModelId(r, once, null), once, `멱등 아님 seed=${SEED} i=${i} ${r} ${JSON.stringify(id)}`);
    assert.equal(normalizeModelId(r, once, doc), normalizeModelId(r, normalizeModelId(r, once, doc), doc), `원격 포함 멱등 아님 seed=${SEED} i=${i}`);
  }
});

test(`P7. validateOverlay: 모르는 러너 칸은 결과를 바꾸지 않고, 결과는 다시 넣어도 같다(멱등) — 무작위 ${RUNS}회`, () => {
  const strangers = ['nope', 'deepseek-next', 'http', '__proto__', 'constructor'];
  for (let i = 0; i < RUNS; i += 1) {
    const runners = {};
    for (const r of ids) if (rnd() < 0.5) runners[r] = { add: rnd() < 0.5 ? [{ id: `n-${i}`, label: 'n', ...(rnd() < 0.3 ? { free: true } : {}) }] : [], retire: rnd() < 0.5 ? [pick(allModelIds(r)) || 'x'] : [], alias: rnd() < 0.5 ? { [`old-${i}`]: pick(allModelIds(r)) || 'y' } : {} };
    const base = validateOverlay({ schema: 1, runners });
    assert.ok(base, `seed=${SEED} i=${i}`);
    const noisy = { schema: 1, runners: { ...runners } };
    for (const s of strangers) if (rnd() < 0.5) Object.defineProperty(noisy.runners, s, { value: pick([{}, 'bad', null, { add: 'x' }]), enumerable: true, configurable: true, writable: true });
    const withNoise = validateOverlay(noisy);
    assert.deepEqual(withNoise, base, `모르는 러너 칸이 결과를 바꿨다 seed=${SEED} i=${i}`);
    assert.deepEqual(validateOverlay(base), base, `멱등 아님 seed=${SEED} i=${i}`);
    for (const r of Object.keys(base.runners)) assert.ok(Object.hasOwn(RUNNERS, r), `모르는 러너 ${r}가 결과에 남음`);
  }
});

test(`P8. applyOverlay: 기본('') 칸은 항상 남고, add로 되살리지 않은 retire id는 목록에 없으며, id는 겹치지 않는다 — 무작위 ${RUNS}회`, () => {
  for (let i = 0; i < RUNS; i += 1) {
    const r = pick(ids);
    const models = [{ id: '', label: 'default' }, ...RUNNERS[r].models];
    const retire = allModelIds(r).filter(() => rnd() < 0.4);
    const add = [...(rnd() < 0.5 ? [{ id: pick(retire.length ? retire : ['z']), label: 'back' }] : []), ...(rnd() < 0.5 ? [{ id: `new-${i}`, label: 'n' }] : []), ...(rnd() < 0.3 ? [{ id: pick(allModelIds(r)), label: 'dup' }] : [])];
    const ov = validateOverlay({ schema: 1, runners: { [r]: { add, retire, alias: {} } } });
    const list = applyOverlay(r, models, ov);
    const got = list.map((m) => m.id);
    assert.ok(got.includes(''), `기본 칸 사라짐 seed=${SEED} i=${i}`);
    assert.equal(new Set(got).size, got.length, `중복 id seed=${SEED} i=${i} ${got}`);
    for (const id of retire) if (!add.some((m) => m.id === id)) assert.ok(!got.includes(id), `retire ${id}가 남음 seed=${SEED} i=${i}`);
  }
});

test('P9. 자격 변수 격리: 어느 러너로 돌든 남는 제공사 키는 그 러너가 주인인 것뿐이다(모든 러너 × 모든 키)', () => {
  const KEYS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GLM_API_KEY', 'KIMI_API_KEY', 'DEEPSEEK_API_KEY'];
  const OWNERS = { ANTHROPIC_API_KEY: ['claude', 'claude-api'], CLAUDE_CODE_OAUTH_TOKEN: ['claude'], ANTHROPIC_AUTH_TOKEN: ['claude', 'claude-api', 'glm', 'kimi', 'deepseek'], OPENAI_API_KEY: ['codex'], GEMINI_API_KEY: ['gemini'], GOOGLE_API_KEY: ['gemini'], GLM_API_KEY: ['glm'], KIMI_API_KEY: ['kimi'], DEEPSEEK_API_KEY: ['deepseek'] };
  const env = Object.fromEntries(KEYS.map((k) => [k, `v-${k}`]));
  for (const r of ids) {
    const out = scrubServerSecrets(env, r);
    for (const k of KEYS) assert.equal(k in out, OWNERS[k].includes(r), `${r} 턴에 ${k} ${k in out ? '남음' : '사라짐'}`);
  }
});

test('P10. 원격 카탈로그는 v0.1.129까지의 앱이 아는 러너만 싣는다 — 새 러너 칸 하나로 옛 앱이 오버레이 전체를 버리지 않게', () => {
  const OLD = ['claude', 'codex', 'gemini', 'antigravity', 'kimi', 'openrouter', 'grok', 'glm'];
  for (const r of Object.keys(doc.runners)) assert.ok(OLD.includes(r), `옛 앱이 모르는 러너 ${r}`);
});
