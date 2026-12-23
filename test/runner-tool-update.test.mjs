// 러너 실행기(CLI) 개별 업데이트와 새 모델 발견(2026-12-22 유건 「앱 업데이트를 하지 않아도 CLI만 개별적으로 업데이트」).
// 경우 표:
//  A 어느 실행 파일로 도나 — 표지 없음=핀 / 더 새 버전=그것 / 핀 이하·파일 없음·이상한 값=핀 / 도구 잠김=핀으로 되돌림
//  B 업데이트 — 성공 / 해시 불일치·계약 실패·꾸러미 이상이면 지금 버전 그대로, 임시 폴더 없음 / 직전 판은 남기고 두 판 전만 치움
//  C Claude — 호환 러너는 앱에 든 것 / 앱 SDK가 바뀌면 다시 확인한 뒤에만 / 되돌리기
//  D 새 모델 — 더하기만·첫 항목 그대로·폐기 id와 옛 모델은 안 되살림·숨긴 모델 제외·강도 단계
//  E 단종 — 벤더 거절 + 새 목록에도 없음일 때만 같은 계열 새 버전으로, 실제 chat() 턴(codex·claude)까지
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, stubRunnerToolDirs } from './helpers/tmp.mjs';

const home = await mkdtemp(join(tmpdir(), 'argo-toolupd-home-'));
process.env.HOME = process.env.USERPROFILE = home;
Object.assign(process.env, { ARGO_ROOT: await mkdtemp(join(tmpdir(), 'argo-toolupd-')), ARGO_ENC_VAULT: '0', ARGO_CACHE_DIR: join(home, 'cache'), ARGO_NATIVE_RUNNERS: 'off', CLAUDE_CODE_MAX_RETRIES: '0', ARGO_MODEL_CATALOG_URL: 'http://127.0.0.1:9/none' });
for (const k of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'ARGO_MODEL_CATALOG', 'ARGO_CODEX_PREFER_PATH', 'ARGO_TENANT_OWNER', 'OPENAI_API_KEY']) delete process.env[k];
await stubRunnerToolDirs(home);

const { CODEX_PIN, codexToolDirFor, codexCmd, codexPinStale, reprovisionCodexCli, codexInstalledBin } = await import('../src/runners/codex.mjs');
const { cmpTool, readActive, takeRetired, writeActive, claudeToolBin, claudeToolDir, toolsDir } = await import('../src/runners/tool-active.mjs');
const { updateTool, resetTool, claudeCliOption, toolOf, _reverifyForTest } = await import('../src/runners/tool-update.mjs');
const { saveFoundModels, dropFoundModels, foundFile, loadFoundModels } = await import('../src/runners/found-models.mjs');
const { parseCodexModels, parseAgyModels, parseClaudeModels, replacementModel, goneModelReplacement, refreshStaleModels, refreshModels, learnModel } = await import('../src/runners/model-discovery.mjs');
const { effectiveModels, resolveTurnModel } = await import('../src/runners/catalog-remote.mjs');
const { RUNNERS } = await import('../src/runners/catalog.mjs');
const { codexModelEffort } = await import('../src/model-effort.mjs');
const win = process.platform === 'win32';
const exe = win ? 'codex.exe' : 'codex';
const pinBin = join(codexToolDirFor(home), exe);
const put = async (dir, name = exe, body = '') => { await mkdir(dir, { recursive: true }); await writeFile(join(dir, name), body); };

test('A 버전 비교와 러너→실행기', () => {
  assert.equal(cmpTool('rust-v0.179.0', 'rust-v0.159.3'), 1);
  assert.equal(cmpTool('0.3.100', '0.3.99'), 1); // 글자 순서가 아니라 숫자
  assert.equal(cmpTool('0.3.290', '0.3.290'), 0);
  assert.equal(cmpTool('../x', '0.0.1'), -1);
  assert.equal(toolOf('claude-api'), 'claude'); assert.equal(toolOf('glm'), null); assert.equal(toolOf('toString'), null);
});

test('A codex는 표지가 없거나 믿을 수 없으면 핀, 더 새 버전이 있으면 그것', async () => {
  assert.equal((await codexCmd()).file, pinBin);
  const dir = codexToolDirFor(home, 'rust-v99.0.0');
  await writeActive('codex', { version: 'rust-v99.0.0' });
  assert.equal((await codexCmd()).file, pinBin, '파일이 없으면 핀');
  await put(dir);
  assert.deepEqual(await codexCmd(), { file: join(dir, exe), args: [], pinned: true });
  assert.equal(await codexInstalledBin(), join(dir, exe));
  assert.equal(await codexPinStale(), false);
  for (const version of ['rust-v0.1.0', CODEX_PIN, '../../evil', '99.0.0', null]) {
    await writeActive('codex', { version });
    assert.equal((await codexCmd()).file, pinBin, `표지 ${version}`);
  }
  await writeFile(join(toolsDir(), 'active-cli.json'), '{깨진');
  assert.equal((await codexCmd()).file, pinBin, '손상된 표지');
});

test('A 업데이트한 codex의 도구가 잠기면 내려받지 않고 핀으로 되돌린다', async () => {
  await writeActive('codex', { version: 'rust-v99.0.0' });
  const real = globalThis.fetch; let fetched = 0; globalThis.fetch = async () => { fetched += 1; throw new Error('no net'); };
  try { assert.equal(await reprovisionCodexCli(), true); } finally { globalThis.fetch = real; }
  assert.equal(fetched, 0);
  assert.equal(await readActive('codex'), null);
  assert.equal((await codexCmd()).file, pinBin);
});

// 로컬 배포 서버 — 실제 내려받기·해시·압축 풀기·폴더 이동을 태운다(계약 검사와 서명만 대역)
const files = new Map();
const dist = http.createServer((req, res) => { const b = files.get(req.url); res.writeHead(b ? 200 : 404); res.end(b); });
await new Promise((r) => dist.listen(0, '127.0.0.1', r));
after(() => dist.close());
const src = await mkdtemp(join(tmpdir(), 'argo-toolupd-src-'));
async function tarball(name, inner, body) {
  const d = await mkdtemp(join(src, 't-'));
  await mkdir(join(d, inner, '..'), { recursive: true }); await writeFile(join(d, inner), body);
  const out = join(d, name); execFileSync('tar', ['-czf', out, '-C', d, inner.split(/[\\/]/)[0]]);
  const buf = await readFile(out); files.set(`/${name}`, buf);
  return { name, url: `http://127.0.0.1:${dist.address().port}/${name}`, algo: 'sha256', hash: createHash('sha256').update(buf).digest('hex'), enc: 'hex' };
}
const codexRelease = async (v) => ({ key: `rust-v${v}`, version: v, files: [await tarball(`codex-${v}.tar.gz`, `codex-${v}`, `main ${v}`), await tarball(`host-${v}.tar.gz`, `host-${v}`, `host ${v}`)] });
const okDeps = { contract: async () => ({ ok: true, results: [{ id: 'x', ok: true }] }), verifySignature: async () => {} };
const leftovers = async () => (await readdir(toolsDir())).filter((n) => n.startsWith('.staging-') || n.endsWith('.lockd'));

test('B 업데이트 성공 — 본체·host가 함께 들어가고 다음 턴부터 그 파일', async () => {
  const stages = [];
  await updateTool('codex', { ...okDeps, release: await codexRelease('90.0.0'), onStage: (s) => stages.push(s) });
  const dir = codexToolDirFor(home, 'rust-v90.0.0');
  assert.equal((await codexCmd()).file, join(dir, exe));
  assert.equal(await readFile(join(dir, exe), 'utf8'), 'main 90.0.0');
  assert.equal(await readFile(join(dir, win ? 'codex-code-mode-host.exe' : 'codex-code-mode-host'), 'utf8'), 'host 90.0.0');
  if (!win) assert.ok((await stat(join(dir, exe))).mode & 0o100);
  assert.deepEqual(stages, ['download', 'verify', 'check']);
  assert.deepEqual(await leftovers(), []);
});

test('B 실패하면 지금 버전 그대로 — 해시·계약·서명·없는 파일', async () => {
  const cases = [
    ['hash_mismatch', async (r) => { r.files[0].hash = '0'.repeat(64); return {}; }],
    ['incompatible', async () => ({ contract: async () => ({ ok: false, results: [{ id: 'C4 decline-blocks-exec', ok: false }] }) })],
    ['signature_failed', async () => ({ verifySignature: async () => { throw Object.assign(new Error('sig'), { code: 'signature_failed' }); } })],
    ['download_failed', async (r) => { r.files[1].url += '-gone'; return {}; }],
  ];
  for (const [code, bend] of cases) {
    const release = await codexRelease('91.0.0'); const extra = await bend(release);
    await assert.rejects(updateTool('codex', { ...okDeps, release, ...extra }), (e) => e.code === code, code);
    assert.equal((await readActive('codex')).version, 'rust-v90.0.0', code);
    assert.ok(!(await readdir(toolsDir())).includes('codex-cli-rust-v91.0.0'), `${code}: 채택하지 않은 폴더가 남지 않는다`);
    assert.deepEqual(await leftovers(), [], code);
  }
});

test('B 물러난 버전은 7일 뒤에만 치운다 — 핀 폴더는 그대로, 더 낮은 판으로는 바꾸지 않는다, 다시 업데이트해도 폴더를 새로 만들지 않는다', async () => {
  await updateTool('codex', { ...okDeps, release: await codexRelease('92.0.0') });
  let names = await readdir(toolsDir());
  for (const v of ['rust-v90.0.0', 'rust-v92.0.0', CODEX_PIN]) assert.ok(names.includes(`codex-cli-${v}`), v);
  const file = join(toolsDir(), 'active-cli.json'); const j = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(j.retired.codex['rust-v90.0.0']); j.retired.codex['rust-v90.0.0'] = Date.now() - 8 * 24 * 3600e3; await writeFile(file, JSON.stringify(j));
  await updateTool('codex', { ...okDeps, release: await codexRelease('93.0.0') });
  names = await readdir(toolsDir());
  assert.ok(!names.includes('codex-cli-rust-v90.0.0')); assert.ok(names.includes('codex-cli-rust-v92.0.0')); assert.ok(names.includes(`codex-cli-${CODEX_PIN}`));
  assert.equal((await updateTool('codex', { ...okDeps, release: await codexRelease('89.0.0') })).changed, false);
  assert.equal((await readActive('codex')).version, 'rust-v93.0.0');
  await resetTool('codex');
  assert.equal((await codexCmd()).file, pinBin);
  const cur = join(codexToolDirFor(home, 'rust-v93.0.0'), exe); const ino = (await stat(cur)).ino; const stages = [];
  await updateTool('codex', { ...okDeps, release: await codexRelease('93.0.0'), onStage: (x) => stages.push(x) });
  assert.equal((await stat(cur)).ino, ino, '도는 턴의 실행 파일을 지우고 새로 넣지 않는다'); assert.deepEqual(stages, ['check']);
  const old = await takeRetired('codex', -1); assert.ok(old.includes('rust-v92.0.0') && !old.includes('rust-v93.0.0'), '다시 쓰는 버전은 치울 목록에서 빠진다');
  await resetTool('codex'); await assert.rejects(resetTool('antigravity'));
});

test('B 새 codex가 요청에 응답하지 않으면 제한 시간 뒤 실패로 끝나고, 업데이트·되돌리기가 다시 된다', { skip: win && '가짜 codex가 셸 스크립트' }, async () => {
  const { runCodexContract } = await import('../src/runners/codex-contract.mjs');
  const mute = `#!/bin/sh
trap '' TERM
case "$1" in --version) echo 'codex-cli 94.0.0'; exit 0;; exec) echo 'danger-full-access --json --output-last-message'; exit 0;; esac
[ "$2" = generate-json-schema ] && exit 0
echo $$ > '${home}/mute-pid'
while :; do read -r _ || exit 0; done
`;
  const release = { key: 'rust-v94.0.0', version: '94.0.0', files: [await tarball('codex-94.tar.gz', 'codex-94', mute), await tarball('host-94.tar.gz', 'host-94', 'host')] };
  let seen;
  await assert.rejects(updateTool('codex', { ...okDeps, release, contract: async (bin) => (seen = await runCodexContract(bin, { requestMs: 300 })) }), (e) => e.code === 'incompatible');
  assert.match(seen.results.at(-1).detail, /initialize에 응답하지 않습니다/);
  const pid = Number(await readFile(join(home, 'mute-pid'), 'utf8')); await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(pid, 0), '멈춘 프로세스가 남지 않는다');
  assert.deepEqual(await leftovers(), []);
  await resetTool('codex'); assert.equal((await codexCmd()).file, pinBin);
});

test('B 받는 도중 앱이 꺼져 남은 임시 폴더는 같은 실행기의 다음 업데이트가 치운다', async () => {
  const mine = join(toolsDir(), '.staging-codex-dead'); const other = join(toolsDir(), '.staging-claude-live');
  await put(mine); await put(other);
  await updateTool('codex', { ...okDeps, release: await codexRelease('94.1.0') });
  const names = await readdir(toolsDir());
  assert.ok(!names.includes('.staging-codex-dead')); assert.ok(names.includes('.staging-claude-live'), '다른 실행기가 받는 중일 수 있다');
  await rm(other, { recursive: true }); await resetTool('codex');
});

test('C Claude — 호환 러너는 앱에 든 것, SDK가 바뀌면 다시 확인한 뒤에만 쓴다', async () => {
  const bin = win ? 'claude.exe' : 'claude';
  assert.deepEqual(await claudeCliOption('claude'), {}, '표지 없음');
  await updateTool('claude', { ...okDeps, release: { key: '0.3.9999', version: '2.1.9999', files: [await tarball('claude.tgz', join('package', bin), 'cli')] } });
  const use = { pathToClaudeCodeExecutable: claudeToolBin('0.3.9999') };
  assert.deepEqual(await claudeCliOption('claude'), use); assert.deepEqual(await claudeCliOption('claude-api'), use);
  for (const r of ['glm', 'kimi', 'deepseek', 'openrouter', 'grok']) assert.deepEqual(await claudeCliOption(r), {}, r);
  const unknownSdk = () => writeActive('claude', (e) => ({ ...e, sdks: ['0.3.1'] })); // 앱 업데이트로 SDK가 바뀐 상태
  await unknownSdk();
  assert.deepEqual(await claudeCliOption('claude', { contract: async () => ({ ok: false }) }), {});
  await _reverifyForTest(); assert.deepEqual(await claudeCliOption('claude', { contract: async () => ({ ok: true }) }), {}, '확인이 끝나기 전에는 앱에 든 것');
  await _reverifyForTest(); assert.deepEqual(await claudeCliOption('claude'), use);
  assert.ok((await readActive('claude')).sdks.includes('0.3.1'), 'SDK가 다른 다른 Argo의 확인을 지우지 않는다');
  // 다시 확인하는 사이 되돌리면 되살아나지 않는다
  await unknownSdk(); let go; const slow = new Promise((r) => { go = r; });
  await claudeCliOption('claude', { contract: async () => { await slow; return { ok: true }; } });
  await resetTool('claude'); go(); await _reverifyForTest();
  assert.equal(await readActive('claude'), null); assert.deepEqual(await claudeCliOption('claude'), {});
  assert.ok(await stat(claudeToolDir('0.3.9999')), '되돌려도 파일은 남는다(도는 턴)');
});

test('D CLI 출력 읽기', () => {
  assert.deepEqual(parseCodexModels(JSON.stringify({ models: [{ slug: 'gpt-7-sol', display_name: 'GPT-7-Sol', visibility: 'list', context_window: 500000, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] }, { slug: 'x', visibility: 'hide' }] })),
    [{ id: 'gpt-7-sol', label: 'GPT-7 Sol', ctx: 500000, efforts: ['low', 'ultra'] }, { id: 'x', label: 'x', ctx: undefined, efforts: [], old: true }]);
  assert.deepEqual(parseAgyModels('Fetching available models...\ngemini-helium-high\tGemini Helium (High)\n'), [{ id: 'gemini-helium-high', label: 'Gemini Helium (High)' }]);
  assert.deepEqual(parseClaudeModels([{ value: 'default', resolvedModel: 'claude-opus-7-1[1m]', displayName: 'Default (recommended)', description: 'd' }, { value: 'claude-mythos-9', description: '' }, { value: 'weird' }]),
    [{ id: 'claude-opus-7-1[1m]', label: 'Opus 7.1' }, { id: 'claude-mythos-9', label: 'Mythos 9', old: true }]);
});

test('D 새 모델은 뒤에 더하기만 — 폐기·옛 모델·숨김·다른 벤더 id는 넣지 않는다', async () => {
  const first = Object.fromEntries(['claude', 'codex', 'antigravity'].map((r) => [r, effectiveModels(r)[0].id]));
  await saveFoundModels('codex', 'w', { at: Date.now(), models: [{ id: 'gpt-7-sol', label: 'GPT-7 Sol', efforts: ['low', 'high', 'ultra', '이상한값'], ctx: 500000 }, { id: 'gpt-5.5' }, { id: 'gpt-hidden', old: true }, { id: 'kimi-code/k3' }, { id: 'gpt-6-sol' }] });
  await saveFoundModels('claude', 'w', { at: Date.now(), models: [{ id: 'claude-opus-7-1[1m]', label: 'Opus 7.1' }, { id: 'claude-opus-4-1' }, { id: 'claude-mythos-9', old: true }, { id: 'claude-saga-1', label: 'Saga 1' }] });
  const added = (r, ws = 'w') => effectiveModels(r, undefined, ws).filter((m) => m.found).map((m) => m.id);
  assert.deepEqual(added('codex'), ['gpt-7-sol']);
  assert.deepEqual(added('claude'), ['claude-opus-7-1', 'claude-saga-1']);
  assert.deepEqual(added('claude-api'), [], '구독 계정의 목록이 API 키 러너에 섞이지 않는다');
  assert.deepEqual([added('codex', 'other'), added('codex', null)], [[], []], '다른 회사에는 보이지 않는다');
  for (const r of Object.keys(first)) assert.equal(effectiveModels(r, undefined, 'w')[0].id, first[r], `${r} 첫 항목(기본값)`);
  assert.equal(effectiveModels('codex', undefined, 'w').length, RUNNERS.codex.models.length + 1, '코드 목록은 빠지지 않는다');
  assert.equal(resolveTurnModel('codex', { explicit: 'gpt-7-sol', ws: 'w' }).eff, 'gpt-7-sol');
  assert.deepEqual(effectiveModels('codex', { runners: { codex: { add: [], retire: ['gpt-7-sol'], alias: {} } } }, 'w').filter((m) => m.found), [], '원격 폐기가 이긴다');
  assert.equal(codexModelEffort('ultra', 'gpt-7-sol'), 'ultra'); assert.equal(codexModelEffort('medium', 'gpt-7-sol'), null);
  assert.equal(codexModelEffort('', 'gpt-6.1-sol'), 'medium', '코드 표는 그대로');
  await writeFile(foundFile(), '{깨진'); await loadFoundModels();
  assert.deepEqual(added('codex'), ['gpt-7-sol'], '손상되면 마지막으로 읽은 값');
  await saveFoundModels('codex', 'w', { at: Date.now(), models: [{ id: 'gpt-7-sol' }] }); await dropFoundModels('codex', 'w');
  assert.deepEqual(added('codex'), [], '연결을 바꾸거나 끊으면 버린다');
});

test('D 자동 새로고침 — 연결된 CLI 러너만, 12시간 안에는 다시 묻지 않고 실패도 30분 쉰다', async () => {
  let n = 0; const ask = async () => { n += 1; return [{ id: 'm-1' }]; };
  assert.deepEqual(await refreshStaleModels('auto', ['codex', 'glm'], { ask }), ['codex']);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await refreshStaleModels('auto', ['codex', 'glm'], { ask }), []); assert.equal(n, 1);
  const bad = async () => { throw new Error('offline'); };
  assert.deepEqual(await refreshStaleModels('auto2', ['codex'], { ask: bad }), ['codex']);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await refreshStaleModels('auto2', ['codex'], { ask: bad }), []);
});

test('D 이 기기가 모르는 모델이 지정된 턴 — 한 번만 물어보고, 아는 모델이면 묻지 않는다', async () => {
  let n = 0; const ask = async () => { n += 1; return [{ id: 'gpt-7-sol' }]; };
  await learnModel('learn', 'codex', 'gpt-6-sol', { ask }); await learnModel('learn', 'glm', 'glm-9', { ask }); await learnModel('learn', 'codex', '', { ask });
  assert.equal(n, 0);
  await learnModel('learn', 'codex', 'gpt-7-sol', { ask }); assert.equal(resolveTurnModel('codex', { explicit: 'gpt-7-sol', ws: 'learn' }).eff, 'gpt-7-sol');
  await learnModel('learn', 'codex', 'gpt-8-sol', { ask }); assert.equal(n, 1, '방금 받은 목록에 없으면 다시 묻지 않는다');
  const t0 = Date.now(); await learnModel('slow', 'codex', 'gpt-7-sol', { ask: () => new Promise((r) => { setTimeout(() => r([{ id: 'gpt-7-sol' }]), 400).unref(); }), waitMs: 30 });
  assert.ok(Date.now() - t0 < 300, '느린 CLI가 턴 시작을 붙잡지 않는다');
  let answer; const late = refreshModels('swap', 'codex', { ask: () => new Promise((r) => { answer = r; }) });
  await dropFoundModels('codex', 'swap'); answer([{ id: 'gpt-7-sol' }]);
  await assert.rejects(late); assert.equal(resolveTurnModel('codex', { explicit: 'gpt-7-sol', ws: 'swap' }).eff, '', '묻는 사이 계정이 바뀌면 옛 목록을 저장하지 않는다');
});

test('E 대체 모델 — 같은 계열의 더 새 버전만, 숨긴 모델·다른 계열·옛 버전으로는 바꾸지 않는다', async () => {
  const M = (...ids) => ids.map((id) => (id.startsWith('~') ? { id: id.slice(1), old: true } : { id }));
  const rows = [
    ['gpt-5.6-sol', M('gpt-7-luna', 'gpt-6.2-sol', 'gpt-7.1-sol'), 'gpt-7.1-sol'],
    ['gpt-6-sol', M('gpt-7-sol', '~gpt-8-sol'), 'gpt-7-sol'],
    ['gpt-6.1-terra', M('gpt-7-luna', '~gpt-5.6-terra', 'gpt-5.6-terra'), null],
    ['gpt-5-sol', M('gpt-7-sol', '~gpt-5-sol'), null], // 숨겼어도 있는 모델 = 다른 원인
    ['gemini-4-carbon-high', M('gemini-5-hydrogen-low', 'gemini-5-carbon-low', 'gemini-5-carbon-high'), 'gemini-5-carbon-high'],
    ['claude-opus-4-7', M('claude-opus-5-6[1m]', 'claude-sonnet-9'), 'claude-opus-5-6'],
    ['claude-opus-4-6[1m]', M('claude-opus-5-6[1m]', 'claude-opus-4-6'), null],
    ['claude-haiku-4-5-20251001', M('claude-haiku-5-5'), 'claude-haiku-5-5'],
    ['gpt-5.6-sol', [], null],
  ];
  for (const [from, list, want] of rows) assert.equal(replacementModel(from, list), want, from);
  let asked = 0; const ask = async () => { asked += 1; return [{ id: 'gpt-7.1-sol' }]; };
  const no = (m) => `The '${m}' model is not supported when using Codex with a ChatGPT account.`;
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-5.6-sol', 'You hit your usage limit', { ask }), null);
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-5.6-sol', no('gpt-9-nova'), { ask }), null, '다른 모델의 거절');
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-5.6-sol', no('gpt-5.6-sol-mini'), { ask }), null, '이름이 앞부분만 같은 모델');
  assert.equal(asked, 0);
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-5.6-sol', no('gpt-5.6-sol'), { ask }), 'gpt-7.1-sol');
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-5.6-sol', no('gpt-5.6-sol'), { ask: async () => { throw new Error('offline'); } }), null);
  // 모델 '자동'(Argo가 넣은 고정 모델) — 같은 계열이 없으면 벤더 순서의 첫 모델. 목록에 남아 있으면(다른 원인) 그대로 실패
  const list = () => parseCodexModels(JSON.stringify({ models: [{ slug: 'gpt-7-luna', visibility: 'list', priority: 4 }, { slug: 'gpt-7-hid', visibility: 'hide', priority: 0 }, { slug: 'gpt-7-sol', visibility: 'list', priority: 1 }] }));
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-6-astra', no('gpt-6-astra'), { ask: list }), null);
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-6-astra', no('gpt-6-astra'), { ask: list, auto: true }), 'gpt-7-sol');
  assert.equal(await goneModelReplacement('e', 'codex', 'gpt-6-astra', no('gpt-6-astra'), { ask: () => [...list(), { id: 'gpt-6-astra', old: true }], auto: true }), null);
  const stop = new AbortController(); setTimeout(() => stop.abort(), 30); const t0 = Date.now();
  assert.equal(await goneModelReplacement('e2', 'codex', 'gpt-5.6-sol', no('gpt-5.6-sol'), { ask: () => new Promise((r) => { setTimeout(() => r([{ id: 'gpt-7.1-sol' }]), 2000).unref(); }), signal: stop.signal }), null);
  assert.ok(Date.now() - t0 < 1000, '정지하면 목록 조회를 기다리지 않는다');
});

/* ── 실제 chat() 턴 ── */
const gone = 'claude-opus-4-7'; const sent = []; let deadKey = false; let firstTool = null; // deadKey — 단종 아닌 모델은 401, firstTool — 거절 전에 도구를 하나 실행하게 하는 응답
const api = http.createServer((req, res) => {
  let raw = ''; req.setEncoding('utf8'); req.on('data', (c) => { raw += c; }); req.on('end', () => {
    if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
    const b = JSON.parse(raw); sent.push(b.model);
    const ran = JSON.stringify(b.messages).includes('"tool_result"');
    if (b.model === gone && !(firstTool && !ran)) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `model: ${gone}` } })); }
    if (deadKey) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); }
    if (!b.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const e = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    e('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const tool = !ran && firstTool;
    if (tool) { e('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tu_1', name: tool.name, input: {} } }); e('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } }); } else { e('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); e('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '답입니다' } }); }
    e('content_block_stop', { index: 0 });
    e('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } }); e('message_stop', {}); res.end();
  });
});
await new Promise((r) => api.listen(0, '127.0.0.1', r));
process.env.ARGO_CLAUDE_BASE_URL = `http://127.0.0.1:${api.address().port}`;
after(() => { api.closeAllConnections?.(); api.close(); });
const { createCompany, paths, updateCompany } = await import('../src/workspace.mjs');
const { saveRunnerCred } = await import('../src/runners/creds.mjs');
const { chat } = await import('../src/chat.mjs');
const { runOneShot } = await import('../src/oneshot.mjs');
async function crew(ws, runner, model, value) {
  await createCompany(ws, ws, 'owner', null, 'ko');
  await writeFile(join(paths(ws).agents, 'pepper.md'), `---\nname: 페퍼\nrole: 비서\nrunner: ${runner}\nmodel: ${model}\n---\n페퍼\n`);
  await saveRunnerCred(ws, runner, 'apikey', value);
}

test('E chat() Claude — 단종 모델은 같은 계열 새 모델로 답하고 머리에 알린다', async () => {
  await crew('gone-c', 'claude-api', gone, `sk-ant-api03-${'x'.repeat(80)}`);
  const r = await chat('gone-c', 'pepper', '안녕', null, {});
  assert.equal(sent[0], gone);
  const to = sent.at(-1); assert.match(to, /^claude-opus-/); assert.notEqual(to, gone);
  assert.match(r.reply, new RegExp(`${gone} 모델을 이 계정에서 쓸 수 없어 ${to.replace(/\\[1m\\]$/, '')} 모델로 대신 답했습니다`)); assert.ok(r.reply.endsWith('답입니다'));
});

test('E chat() Claude — 새 모델 목록을 받는 동안 정지하면 바로 멈추고 다시 돌지 않는다', async () => {
  await crew('gone-s', 'claude-api', gone, `sk-ant-api03-${'x'.repeat(80)}`); sent.length = 0;
  const { interruptTurn } = await import('../src/turn-abort.mjs');
  let ask; const listing = refreshModels('gone-s', 'claude-api', { ask: () => new Promise((r) => { ask = r; }) }); // 같은 회사·러너의 조회는 하나로 합쳐진다 = 느린 조회
  const turn = chat('gone-s', 'pepper', '안녕', null, {}); turn.catch(() => {});
  while (!sent.length) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 1500)); // 거절을 받아 목록을 기다리는 자리까지
  const t0 = Date.now(); await interruptTurn('gone-s', 'pepper');
  await assert.rejects(turn, (e) => e.aborted === true); assert.ok(Date.now() - t0 < 1500);
  ask([{ id: 'claude-opus-5-5' }]); await listing; assert.deepEqual([...new Set(sent)], [gone]);
});

test('E 단발 호출 Claude — 회사 기본 모델이 단종돼도 같은 러너의 새 모델로 한 번 더 돈다', async () => {
  await updateCompany('gone-c', () => ({ defaultRunner: 'claude-api', defaultModel: gone })); sent.length = 0;
  const r = await runOneShot('gone-c', '요약해');
  assert.equal(r.runner, 'claude-api'); assert.equal(r.text, '답입니다');
  assert.equal(sent[0], gone); assert.match(sent.at(-1), /^claude-opus-/); assert.notEqual(sent.at(-1), gone);
});

test('E chat() Claude — 도구를 이미 실행한 턴은 처음부터 다시 돌리지 않는다', async () => {
  await crew('gone-t', 'claude-api', gone, `sk-ant-api03-${'x'.repeat(80)}`);
  firstTool = { name: 'Write', input: { file_path: join(paths('gone-t').vault, 'once.md'), content: 'x' } }; sent.length = 0;
  try { await assert.rejects(chat('gone-t', 'pepper', '파일 하나 만들어', null, {})); } finally { firstTool = null; }
  assert.ok(await stat(join(paths('gone-t').vault, 'once.md')), '도구가 실제로 돌았다');
  assert.deepEqual([...new Set(sent)], [gone], '다른 모델로 다시 돌지 않았다');
});

test('E chat() codex — 한 번만 다시 돌고, 목록에 있는 모델·명령을 이미 실행한 턴은 그대로 실패한다', { skip: win && '가짜 codex가 셸 스크립트' }, async () => {
  const log = join(home, 'codex-log.txt'); const fake = join(codexToolDirFor(home, 'rust-v95.0.0'), 'codex');
  await put(join(fake, '..'), 'codex', `#!/bin/sh
if [ "$1" = debug ]; then echo '{"models":[{"slug":"gpt-7-sol","visibility":"list"},{"slug":"gpt-6-luna","visibility":"list"}]}'; exit 0; fi
if [ "$1" = app-server ]; then exec '${process.execPath}' '${join(home, 'fake-as.cjs')}'; fi
if [ "$1" != exec ]; then echo 'codex-cli 95.0.0'; exit 0; fi
out=''; model=''
while [ $# -gt 0 ]; do case "$1" in --output-last-message) out="$2"; shift;; -m) model="$2"; shift;; esac; shift; done
cat > /dev/null; echo "$model" >> '${log}'
echo '{"type":"thread.started","thread_id":"t"}'
if [ "$model" = gpt-7-sol ]; then printf '코덱스 답' > "$out"; exit 0; fi
if [ -f '${home}/ran' ]; then echo '{"type":"item.completed","item":{"id":"i","type":"command_execution","command":"touch a","aggregated_output":"","exit_code":0,"status":"completed"}}'; fi
echo '{"type":"turn.failed","error":{"message":"The '"'$model'"' model is not supported when using Codex with a ChatGPT account."}}'; exit 1
`);
  await chmod(fake, 0o755); await writeActive('codex', { version: 'rust-v95.0.0' });
  const models = async () => (await readFile(log, 'utf8')).trim().split('\n');
  await crew('gone-x', 'codex', 'gpt-5.6-sol', 'sk-test-codex');
  const r = await chat('gone-x', 'pepper', '안녕', null, {});
  assert.match(r.reply, /gpt-5\.6-sol 모델을 이 계정에서 .*gpt-7-sol 모델로 대신/); assert.ok(r.reply.endsWith('코덱스 답'));
  assert.deepEqual(await models(), ['gpt-5.6-sol', 'gpt-7-sol']);
  await writeFile(log, ''); await crew('gone-y', 'codex', 'gpt-6-luna', 'sk-test-codex');
  await assert.rejects(chat('gone-y', 'pepper', '안녕', null, {})); assert.ok(!(await models()).includes('gpt-7-sol'), '목록에 있는 모델');
  await writeFile(log, ''); await writeFile(join(home, 'ran'), ''); await crew('gone-z', 'codex', 'gpt-5.6-sol', 'sk-test-codex');
  await assert.rejects(chat('gone-z', 'pepper', '안녕', null, {})); assert.ok(!(await models()).includes('gpt-7-sol'), '명령을 이미 실행한 턴');
  // 모델 '자동' — Argo가 넣은 고정 모델이 단종돼도 채팅·단발 호출이 산다. 사용자가 고른 모델이 아니라 안내는 붙이지 않는다
  const auto = 'gpt-6-astra';
  await assert.rejects(runOneShot('gone-x', '요약해')); assert.ok(!(await models()).includes('gpt-7-sol'), '단발 호출도 명령을 실행했으면 다시 돌지 않는다');
  await rm(join(home, 'ran')); await writeFile(log, ''); await crew('gone-a', 'codex', '', 'sk-test-codex');
  assert.equal((await chat('gone-a', 'pepper', '안녕', null, {})).reply, '코덱스 답'); assert.deepEqual(await models(), [auto, 'gpt-7-sol']);
  await writeFile(log, ''); assert.equal((await runOneShot('gone-a', '요약해')).text, '코덱스 답'); assert.deepEqual(await models(), [auto, 'gpt-7-sol']);
  // app-server 엔진(메신저 문맥의 기본) — 같은 판정. 이벤트 모양이 다르다(params.item, commandExecution)
  await writeFile(join(home, 'fake-as.cjs'), `const fs = require('fs'); let model = ''; const o = (x) => console.log(JSON.stringify(x));
require('readline').createInterface({ input: process.stdin }).on('close', () => process.exit(0)).on('line', (l) => { const m = JSON.parse(l);
  if (m.method === 'initialize') o({ id: m.id, result: {} });
  if (m.method === 'thread/start') { model = m.params.model || ''; fs.appendFileSync(${JSON.stringify(log)}, 'as:' + model + '\\n'); o({ id: m.id, result: { thread: { id: 't' } } }); }
  if (m.method !== 'turn/start') return;
  o({ id: m.id, result: { turn: { id: 'u' } } }); o({ method: 'item/completed', params: { item: { id: '0', type: 'userMessage' } } });
  if (model === 'gpt-7-sol') { o({ method: 'item/completed', params: { item: { id: '1', type: 'agentMessage', text: '코덱스 답' } } }); return o({ method: 'turn/completed', params: { turn: { status: 'completed' } } }); }
  if (fs.existsSync(${JSON.stringify(join(home, 'ran'))})) o({ method: 'item/completed', params: { item: { id: '2', type: 'commandExecution', command: 'touch a', status: 'completed' } } });
  o({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: "The '" + model + "' model is not supported when using Codex with a ChatGPT account." } } } });
});`);
  process.env.ARGO_CODEX_ENGINE = 'appserver';
  try {
    for (const run of [async () => (await chat('gone-a', 'pepper', '안녕', null, {})).reply, async () => (await runOneShot('gone-a', '요약해')).text]) {
      await writeFile(log, ''); assert.equal(await run(), '코덱스 답'); assert.deepEqual(await models(), [`as:${auto}`, 'as:gpt-7-sol']);
    }
    await writeFile(join(home, 'ran'), '');
    for (const run of [() => chat('gone-a', 'pepper', '안녕', null, {}), () => runOneShot('gone-a', '요약해')]) {
      await writeFile(log, ''); await assert.rejects(run()); assert.ok(!(await models()).includes('as:gpt-7-sol'), 'app-server에서도 명령을 실행했으면 다시 돌지 않는다');
    }
  } finally { delete process.env.ARGO_CODEX_ENGINE; await rm(join(home, 'ran'), { force: true }); }
  // 러너마다 한 번 — Claude 단종 → 대체 모델도 실패 → Codex로 넘어가 거기서도 단종이면 Codex에서 다시 대체한다
  await saveRunnerCred('gone-a', 'claude-api', 'apikey', `sk-ant-api03-${'x'.repeat(80)}`); await updateCompany('gone-a', () => ({ defaultRunner: 'claude-api', defaultModel: gone }));
  await writeFile(log, ''); sent.length = 0; deadKey = true;
  try { const r2 = await runOneShot('gone-a', '요약해'); assert.equal(r2.runner, 'codex'); assert.equal(r2.text, '코덱스 답'); } finally { deadKey = false; }
  assert.equal(sent[0], gone); assert.notEqual(sent.at(-1), gone); assert.deepEqual(await models(), [auto, 'gpt-7-sol']);
});

test('B 앱 서버와 같은 조건(에이전트 판정 켜짐)에서도 앱에 든 Claude가 계약 검사를 전부 통과한다', async () => {
  // 터미널에서는 통과하고 앱 서버 안에서만 전부 실패했다(2026-12-22 격리 서버 실측) — 가짜 모델 서버가 자식 CLI의 요청을 403으로 거절
  const { installAgentPeerGuard } = await import('../src/agent-peer.mjs');
  const { runClaudeContract } = await import('../src/runners/claude-contract.mjs');
  installAgentPeerGuard();
  const r = await runClaudeContract(null);
  assert.deepEqual(r.results.filter((x) => !x.ok), []);
  assert.equal(r.results.length, 6);
  const src = await readFile(new URL('../src/runners/codex-contract.mjs', import.meta.url), 'utf8'); // codex 실행 파일은 CI에 없어 배선만 본다
  assert.match(src, /srv\[PEER_GUARD_EXEMPT\] = true/);
});
