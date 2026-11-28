// Antigravity(agy) 무인 실행의 권한 거절 — 행동 테스트(가짜 agy를 PATH 맨 앞에 두고 externalExec를 실제로 돌린다).
// 제보 2026-11-28: Gemini 4 Neon·Carbon이 출처 확인에 터미널을 쓰려다 agy가 자동 거절 → 답 없이 exit 0 → Argo 「빈 응답」.
// agy 1.5.18 실측: 권한 규칙(--settings permissions.allow/deny)이 있으면 허용은 실행, 거부는 모델에게 돌려줘 끝까지 답한다.
// 분리 검수(2026-11-28): M1 거절 뒤 재시도 금지(첫 실행 부작용이 두 번 난다) · M2 --settings를 모르는 옛 agy엔 넘기지 않는다 · L1 fail-closed를 동작으로.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = await mkdtemp(join(tmpdir(), 'argo-agy-perm-'));
after(() => rm(base, { recursive: true, force: true }));
process.env.HOME = join(base, 'home');
process.env.TMPDIR = join(base, 'tmp');
await mkdir(process.env.HOME, { recursive: true });
await mkdir(process.env.TMPDIR, { recursive: true });
const bin = join(base, 'bin');
await mkdir(bin, { recursive: true });
const log = join(base, 'calls.jsonl');

const { externalExec, agyPermSettings, AGY_PERM_DENIED_RE, _resetAgySettingsCacheForTest } = await import('../src/runners.mjs');
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.FAKE_AGY_LOG = log;

// 가짜 agy — FAKE_AGY_NEED 권한이 --settings 허용·거부 규칙에 없으면 진짜 agy처럼 stderr 한 줄 + 빈 stdout + exit 0.
// 규칙이 있으면 답한다(허용 = 실행 결과, 거부 = 거부를 받고 답함). FAKE_AGY_OLD=1이면 --help에 --settings가 없고, 그 플래그를 받으면
// 옛 agy처럼 "unknown flag"로 exit 1.
const fake = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const old = process.env.FAKE_AGY_OLD === '1';
if (a[0] === '--version') { console.log('fake-agy'); process.exit(0); }
if (a[0] === '--help') { console.log('Usage: agy [flags]\\n  --mode  Set mode\\n  --sandbox  Run in a sandbox' + (old ? '' : '\\n  --settings  Settings for this session only')); process.exit(0); }
const i = a.indexOf('--settings');
if (i >= 0 && old) { process.stderr.write('Error: unknown flag: --settings\\n'); process.exit(1); }
const st = i >= 0 ? JSON.parse(a[i + 1]) : {};
fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ argv: a, settings: st }) + '\\n');
const need = process.env.FAKE_AGY_NEED || '';
const rules = [...(st.permissions?.allow || []), ...(st.permissions?.deny || [])];
process.stderr.write('I1128 21:00:00.000000 12345 main.go:1] glog line\\n');
if (need && !rules.includes(need + '(*)')) {
  process.stderr.write('jetski: no output produced — a tool required the "' + need + '" permission that headless mode cannot prompt for, so it was auto-denied.\\n');
  process.exit(0);
}
const allowed = (st.permissions?.allow || []).includes(need + '(*)');
console.log(need ? (allowed ? 'ran ' + need : 'answered without ' + need) : 'plain answer');
`;
await writeFile(join(bin, 'agy'), fake);
await chmod(join(bin, 'agy'), 0o755);
const cwd = join(base, 'work');
await mkdir(cwd, { recursive: true });

const calls = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const reset = async (env = {}) => {
  await rm(log, { force: true });
  delete process.env.FAKE_AGY_NEED; delete process.env.FAKE_AGY_OLD;
  Object.assign(process.env, env);
  _resetAgySettingsCacheForTest();
};
const run = (caps, extra = {}) => externalExec({ runner: 'antigravity', model: 'gemini-4-carbon-medium', cwd, prompt: '출처를 찾아 줘', timeoutMs: 180_000, caps, ...extra });
const unix = { skip: process.platform === 'win32' };

test('규칙 — 셸 ON은 command 허용, 셸 OFF·caps 없음은 command 거부', () => {
  assert.deepEqual(JSON.parse(agyPermSettings({ shell: true })), { permissions: { allow: ['command(*)'] } });
  assert.deepEqual(JSON.parse(agyPermSettings({ shell: false })), { permissions: { deny: ['command(*)'] } });
  assert.deepEqual(JSON.parse(agyPermSettings(null)), { permissions: { deny: ['command(*)'] } });
});

test('표지 — agy 1.5.18 거절 문구에서 권한 이름을 읽는다', () => {
  const real = 'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)).';
  assert.equal(AGY_PERM_DENIED_RE.exec(real)?.[1], 'command');
  assert.equal(AGY_PERM_DENIED_RE.exec(real.replace('"command"', '"write_file"'))?.[1], 'write_file');
  assert.equal(AGY_PERM_DENIED_RE.exec('timeout waiting for response'), null);
});

test('제보 재현 — 셸 ON 회사에서 모델이 터미널을 쓰면 허용 규칙으로 답한다(빈 응답 아님, 한 번만 실행)', unix, async () => {
  await reset({ FAKE_AGY_NEED: 'command' });
  assert.equal(await run({ fs: true, browser: true, shell: true }), 'ran command');
  const c = await calls();
  assert.equal(c.length, 1);
  assert.ok(!c[0].argv.includes('--sandbox'));
});

test('제보 재현 — 셸 OFF 회사에서 모델이 터미널을 쓰면 거부 규칙을 받고 답한다(샌드박스 유지)', unix, async () => {
  await reset({ FAKE_AGY_NEED: 'command' });
  assert.equal(await run({ fs: true, browser: true, shell: false }), 'answered without command');
  const c = await calls();
  assert.equal(c.length, 1);
  assert.ok(c[0].argv.includes('--sandbox'));
});

test('fail-closed(동작) — readOnly면 셸 ON 회사여도 plan·--sandbox·command 거부', unix, async () => {
  await reset();
  await run({ fs: true, browser: true, shell: true }, { readOnly: true });
  const [c] = await calls();
  assert.ok(c.argv.includes('--sandbox'));
  assert.equal(c.argv[c.argv.indexOf('--mode') + 1], 'plan');
  assert.deepEqual(c.settings.permissions, { deny: ['command(*)'] });
});

test('fail-closed(동작) — caps 없음(oneshot 등)이면 --sandbox·command 거부', unix, async () => {
  await reset();
  await run(null);
  const [c] = await calls();
  assert.ok(c.argv.includes('--sandbox'));
  assert.equal(c.argv[c.argv.indexOf('--mode') + 1], 'accept-edits');
  assert.deepEqual(c.settings.permissions, { deny: ['command(*)'] });
});

test('규칙 밖 권한(작업 폴더 밖 쓰기)으로 빈 턴 — 다시 돌리지 않고 막힌 권한을 알린다(검수 M1: 부작용 두 번 금지)', unix, async () => {
  await reset({ FAKE_AGY_NEED: 'write_file' });
  await assert.rejects(run({ shell: true }), (e) => e.code === 'agy_permission_denied' && e.permission === 'write_file' && /write_file/.test(e.message) && /headless/.test(e.message));
  assert.equal((await calls()).length, 1);
});

test('옛 agy(--settings 모름) — 규칙을 넘기지 않아 평소 턴은 예전처럼 답한다(검수 M2)', unix, async () => {
  await reset({ FAKE_AGY_OLD: '1' });
  assert.equal(await run({ shell: true }), 'plain answer');
  const [c] = await calls();
  assert.ok(!c.argv.includes('--settings'));
});

test('옛 agy에서 터미널 거절 — 「빈 응답」 대신 막힌 권한을 알린다', unix, async () => {
  await reset({ FAKE_AGY_OLD: '1', FAKE_AGY_NEED: 'command' });
  await assert.rejects(run({ shell: true }), (e) => e.code === 'agy_permission_denied' && e.permission === 'command');
  assert.equal((await calls()).length, 1);
});

test('도구 없이 답하는 평소 턴 — 한 번만 실행하고 glog 줄은 답에서 빠진다', unix, async () => {
  await reset();
  assert.equal(await run({ shell: true }), 'plain answer');
  assert.equal((await calls()).length, 1);
});
