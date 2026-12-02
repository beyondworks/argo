// argo update · 상주 자동 업데이트(src/cli/update.mjs, 2026-12-01 유건 「서버에서도 명령어로 cli 업데이트, 그리고 아르고 앱 자동 업데이트 기능 넣어줘.」).
// 판단(순수 함수)을 행동으로 잠그고, 끝에서 진짜 install.sh를 가짜 릴리스 서버·가짜 curl/uname/launchctl로 실행해 `argo update`가 버전을 바꾸는지 본다
// (test/install-macos.test.mjs와 같은 방식 — 리눅스·맥 어디서든 맥 갈래를 탄다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, cp, copyFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  autoUpdateEnabled, compareVersions, installKind, planUpdate, decideAutoUpdate, nextCheckDelay, installRetryDelay, autoUpdateStep,
  runningAsService, detachedLaunch, runnerScript, installerEnv, parseRelease, startAutoUpdate, stateFile, runUpdate,
  CHECK_EVERY_MS, RETRY_DEFERRED_MS, CHECK_FAIL_BASE_MS, INSTALL_RETRY_BASE_MS, INSTALL_RETRY_MAX_MS, FIRST_CHECK_MS, UPDATE_LABEL, WINDOWS_INSTALL_CMD,
} from '../src/cli/update.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const H = 3_600_000;
const posix = process.platform !== 'win32';
const CONST_MSG = new Set(['app', 'autoOff', 'autoNotService']); // bin/argo.mjs T.upd에서 함수가 아닌 문구
const msg = new Proxy({}, { get: (_, k) => (typeof k !== 'string' ? undefined : CONST_MSG.has(k) ? `${k}()` : (...a) => `${k}(${a.join('|')})`) }); // 문구 대신 열쇠와 인자를 남긴다
const rel = (version, plat = 'macos-arm64') => ({ version, assets: [`argo-cli-${version}-${plat}.tar.gz`, `argo-server-${version}-linux-x64.tar.gz`, `argo-cli-${version}-windows-x64.zip`] });

test('끄는 장치 — 데스크톱 enabled_from과 같은 뜻(값이 파일보다 앞선다)', () => {
  for (const v of ['0', 'off', 'FALSE', ' no ']) assert.equal(autoUpdateEnabled(v, false), false, v);
  for (const v of ['1', 'on', 'true', 'yes']) assert.equal(autoUpdateEnabled(v, true), true, `${v}는 끄는 파일이 있어도 켠다`);
  assert.equal(autoUpdateEnabled(undefined, false), true, '기본은 켬');
  assert.equal(autoUpdateEnabled(undefined, true), false, '~/.argo/auto-update-off가 있으면 끔');
  assert.equal(autoUpdateEnabled('maybe', true), false, '모르는 값이면 파일을 따른다');
});

test('판 비교 — 숫자 칸으로, v 접두는 무시, 읽을 수 없으면 null', () => {
  assert.equal(compareVersions('0.1.129', '0.1.128'), 1);
  assert.equal(compareVersions('v0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('0.1.128', 'v0.1.128'), 0);
  assert.equal(compareVersions('0.1', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.127', '0.1.128'), -1);
  assert.equal(compareVersions('nightly', '0.1.0'), null);
  assert.deepEqual(parseRelease({ tag_name: 'v0.1.130', assets: [{ name: 'a.tar.gz' }, { browser_download_url: 'https://x/b.zip' }] }), { version: '0.1.130', assets: ['a.tar.gz', 'b.zip'] });
  assert.throws(() => parseRelease({ tag_name: '' }));
});

test('설치 방식 판정 — 앱 argo·단독(맥·리눅스·윈도우)·로컬 서버·저장소·그 밖', () => {
  const has = (...names) => (p) => names.some((n) => p.replace(/\\/g, '/').endsWith(n)); // 윈도우 CI에서는 join이 \\로 잇는다
  const base = { appDir: '/h/.argo-selfhost/app', env: {}, exists: has() };
  assert.equal(installKind({ ...base, env: { ARGO_CLI_APP: '1' }, record: { kind: 'standalone', platform: 'macos-arm64' } }), 'app', '앱 표지가 먼저 — 앱이 스스로 업데이트한다');
  assert.equal(installKind({ ...base, platform: 'linux', record: { kind: 'standalone', platform: 'macos-arm64' } }), 'mac', '기록의 platform으로 가른다');
  assert.equal(installKind({ ...base, platform: 'darwin', record: { kind: 'standalone', platform: 'linux-x64' } }), 'linux');
  assert.equal(installKind({ ...base, platform: 'win32', record: { kind: 'standalone', platform: 'windows-x64' } }), 'windows');
  assert.equal(installKind({ ...base, platform: 'linux', record: null, exists: has('/.git', '/server.js') }), 'dev', '저장소가 먼저');
  assert.equal(installKind({ ...base, platform: 'linux', record: null, exists: has('/server.js') }), 'linux-local', 'install.sh --local 서버 폴더');
  assert.equal(installKind({ ...base, platform: 'darwin', record: null, exists: has('/server.js') }), 'unknown', '맥에는 로컬 서버 설치가 없다');
  assert.equal(installKind({ ...base, platform: 'linux', record: null }), 'unknown');
});

test('argo update 판단 — 설치 방식마다 하는 일', () => {
  const rec = { kind: 'standalone', platform: 'macos-arm64' };
  assert.deepEqual(planUpdate({ kind: 'app', current: '1.0.0', release: rel('2.0.0') }), { action: 'app' });
  assert.equal(planUpdate({ kind: 'dev', current: '1.0.0', release: rel('2.0.0') }).action, 'dev');
  assert.equal(planUpdate({ kind: 'unknown', current: '1.0.0', release: rel('2.0.0') }).action, 'unknown');
  assert.equal(planUpdate({ kind: 'mac', current: '2.0.0', release: rel('2.0.0'), record: rec }).action, 'same');
  assert.equal(planUpdate({ kind: 'mac', current: '3.0.0', release: rel('2.0.0'), record: rec }).action, 'same', '더 새 판(시험판)을 낮추지 않는다');
  assert.equal(planUpdate({ kind: 'mac', current: '1.0.0', release: rel('2.0.0', 'macos-x64'), record: rec }).action, 'missing', '이 기기용 자산이 없으면 설치 스크립트를 부르지 않는다');
  assert.equal(planUpdate({ kind: 'mac', current: '1.0.0', release: rel('2.0.0'), record: rec, check: true }).action, 'available', '--check는 알리기만');
  assert.equal(planUpdate({ kind: 'windows', current: '1.0.0', release: rel('2.0.0') }).action, 'windows', '윈도우는 설치 명령 안내(실행 중인 node.exe가 앱 폴더 안)');
  assert.deepEqual(planUpdate({ kind: 'mac', current: '1.0.0', release: rel('2.0.0'), record: rec }), { action: 'install', latest: '2.0.0', args: [] });
  assert.deepEqual(planUpdate({ kind: 'linux', current: '1.0.0', release: rel('2.0.0') }), { action: 'install', latest: '2.0.0', args: [] });
  assert.deepEqual(planUpdate({ kind: 'linux-local', current: '1.0.0', release: rel('2.0.0') }), { action: 'install', latest: '2.0.0', args: ['--local'] });
});

test('자동 업데이트 판단 — 꺼짐·바꾸지 않는 설치·서비스 아님·같은 판·작업 중·실패 뒤 기다림·설치', () => {
  const f = { enabled: true, kind: 'linux', service: true, current: '1.0.0', release: rel('2.0.0'), busy: false, attempt: null, now: 1e12 };
  assert.deepEqual(decideAutoUpdate({ ...f, enabled: false }), { action: 'skip', reason: 'disabled' });
  for (const kind of ['app', 'dev', 'windows', 'linux-local', 'unknown']) assert.equal(decideAutoUpdate({ ...f, kind }).action, 'skip', kind);
  assert.deepEqual(decideAutoUpdate({ ...f, service: false }), { action: 'skip', reason: 'not_service' }, '손으로 띄운 argo run은 바꾸지 않는다');
  assert.deepEqual(decideAutoUpdate({ ...f, release: rel('1.0.0') }), { action: 'none', reason: 'up_to_date' });
  assert.deepEqual(decideAutoUpdate({ ...f, release: { version: '2.0.0', assets: [] } }), { action: 'none', reason: 'asset_missing' });
  assert.deepEqual(decideAutoUpdate({ ...f, busy: true }), { action: 'defer', reason: 'work_running' });
  assert.deepEqual(decideAutoUpdate({ ...f, busy: true, attempt: { target: '1.5.0', at: 0, tries: 9 } }), { action: 'defer', reason: 'work_running' }, '작업 중이면 얼마가 지나도 끊지 않는다');
  const tried = { target: '2.0.0', at: f.now, tries: 1 };
  assert.equal(decideAutoUpdate({ ...f, attempt: tried, now: f.now + INSTALL_RETRY_BASE_MS - 1 }).action, 'wait', '같은 판 설치가 실패했으면 6시간 기다린다');
  assert.equal(decideAutoUpdate({ ...f, attempt: tried, now: f.now + INSTALL_RETRY_BASE_MS }).action, 'install');
  assert.equal(decideAutoUpdate({ ...f, attempt: { ...tried, target: '1.9.0' } }).action, 'install', '다른 판의 실패 기록은 새 판을 막지 않는다');
  assert.deepEqual(decideAutoUpdate(f), { action: 'install', latest: '2.0.0' });
});

test('요청 예산 — 확인 실패는 30분부터 두 배·6시간 상한, 설치 실패는 6시간부터 두 배·7일 상한', () => {
  assert.equal(nextCheckDelay(0), CHECK_EVERY_MS);
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(nextCheckDelay), [0.5 * H, H, 2 * H, 4 * H, 6 * H, 6 * H]);
  assert.ok([1, 2, 3, 4, 5, 6, 7, 8].map(nextCheckDelay).every((d) => d >= CHECK_FAIL_BASE_MS && d <= CHECK_EVERY_MS));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(installRetryDelay), [6 * H, 12 * H, 24 * H, 48 * H, 96 * H, INSTALL_RETRY_MAX_MS]);
  assert.equal(FIRST_CHECK_MS, 10 * 60_000); assert.equal(CHECK_EVERY_MS, 6 * H); assert.equal(RETRY_DEFERRED_MS, 15 * 60_000);
});

/** autoUpdateStep을 가짜 사실로 돌리는 틀 — 확인 요청 수·설치 시작 수를 센다. */
function harness({ kind = 'linux', service = true, current = '1.0.0', latest = '2.0.0', busy = false, enabled = true, fail = 0, launchThrows = false } = {}) {
  const s = { now: 1e12, fetches: 0, launches: 0, logs: [], attempt: null, busy, enabled, fail };
  const deps = {
    now: () => s.now, enabled: () => s.enabled, kind, service, current, record: { kind: 'standalone', platform: 'linux-x64' }, busy: async () => s.busy,
    fetchLatest: async () => { s.fetches += 1; if (s.fail > 0) { s.fail -= 1; throw new Error('HTTP 503'); } return rel(latest); },
    readAttempt: () => s.attempt, writeAttempt: (a) => { s.attempt = a; },
    launch: async () => { s.launches += 1; if (launchThrows) throw new Error('systemd-run ENOENT'); },
    log: (l) => s.logs.push(l), msg,
  };
  return { s, ctx: {}, step: (ctx) => autoUpdateStep(ctx, deps) };
}

test('자동 업데이트 한 번 — 꺼져 있으면 요청 0, 바꾸지 않는 설치·서비스 아님도 요청 0', async () => {
  const off = harness({ enabled: false });
  assert.equal(await off.step(off.ctx), CHECK_EVERY_MS); assert.equal(await off.step(off.ctx), CHECK_EVERY_MS);
  assert.equal(off.s.fetches, 0); assert.equal(off.s.logs.filter((l) => l.startsWith('autoOff')).length, 1, '꺼짐 안내는 한 번만');
  for (const h of [harness({ kind: 'app' }), harness({ kind: 'dev' }), harness({ kind: 'windows' }), harness({ service: false })]) {
    assert.equal(await h.step(h.ctx), CHECK_EVERY_MS); assert.equal(h.s.fetches + h.s.launches, 0);
  }
});

test('자동 업데이트 한 번 — 같은 판이면 6시간 뒤, 확인 실패는 backoff로 다시(성공하면 초기화)', async () => {
  const same = harness({ latest: '1.0.0' });
  assert.equal(await same.step(same.ctx), CHECK_EVERY_MS); assert.equal(same.s.launches, 0);
  const h = harness({ fail: 3, latest: '1.0.0' });
  const waits = [];
  for (let i = 0; i < 4; i++) { waits.push(await h.step(h.ctx)); h.s.now += waits.at(-1); }
  assert.deepEqual(waits, [0.5 * H, H, 2 * H, CHECK_EVERY_MS], '실패 세 번 뒤 성공하면 평소 간격');
  assert.equal(h.s.fetches, 4, '실패마다 요청 한 번 — 사이에 더 묻지 않는다');
  assert.equal(h.ctx.failures, 0);
});

test('자동 업데이트 한 번 — 작업 중이면 15분마다 다시 보되 다시 묻지 않고, 끝나면 시도를 먼저 적고 설치를 시작한다', async () => {
  const h = harness({ busy: true });
  assert.equal(await h.step(h.ctx), RETRY_DEFERRED_MS); h.s.now += RETRY_DEFERRED_MS;
  assert.equal(await h.step(h.ctx), RETRY_DEFERRED_MS); h.s.now += RETRY_DEFERRED_MS;
  assert.equal(h.s.fetches, 1, '미루는 동안은 받아 둔 판으로 본다(6시간 안에 다시 묻지 않는다)');
  assert.equal(h.s.launches, 0, '작업 중에는 설치하지 않는다');
  assert.equal(h.s.logs.filter((l) => l.startsWith('autoDeferred')).length, 1, '미룸 안내는 판마다 한 번');
  h.s.busy = false;
  assert.equal(await h.step(h.ctx), CHECK_EVERY_MS);
  assert.equal(h.s.launches, 1);
  assert.deepEqual(h.s.attempt, { target: '2.0.0', from: '1.0.0', at: h.s.now, tries: 1 }, '설치 스크립트가 상주를 멈추기 전에 시도를 적는다');
});

test('자동 업데이트 한 번 — 설치 시작이 실패해도 상주는 계속, 같은 판은 기다렸다가 다시(시도 수가 늘어난다)', async () => {
  const h = harness({ launchThrows: true });
  await h.step(h.ctx);
  assert.equal(h.s.launches, 1); assert.match(h.s.logs.at(-1), /^autoLaunchFailed\(systemd-run ENOENT\|6\)$/);
  const w = await h.step(h.ctx);
  assert.ok(w >= 60_000 && w <= CHECK_EVERY_MS); assert.equal(h.s.launches, 1, '기다리는 동안 다시 시작하지 않는다');
  h.s.now += INSTALL_RETRY_BASE_MS; await h.step(h.ctx);
  assert.equal(h.s.launches, 2); assert.equal(h.s.attempt.tries, 2);
});

test('서비스로 도는가 — 리눅스는 cgroup의 argo-cli.service, 맥은 launchd 작업 이름', () => {
  assert.equal(runningAsService({ platform: 'linux', cgroup: () => '0::/user.slice/user-1000.slice/user@1000.service/app.slice/argo-cli.service\n' }), true);
  assert.equal(runningAsService({ platform: 'linux', cgroup: () => '0::/user.slice/user-1000.slice/session-3.scope\n' }), false, 'SSH 셸·tmux에서 손으로 띄운 argo run');
  assert.equal(runningAsService({ platform: 'linux', cgroup: () => { throw new Error('ENOENT'); } }), false);
  assert.equal(runningAsService({ platform: 'darwin', env: { XPC_SERVICE_NAME: 'com.beyondworks.argo-cli' } }), true);
  assert.equal(runningAsService({ platform: 'darwin', env: { XPC_SERVICE_NAME: '0' } }), false);
  assert.equal(runningAsService({ platform: 'win32', env: {} }), false);
});

test('상주 밖에서 설치 — 리눅스는 systemd-run --user 별도 유닛, 맥은 별도 launchd 한 번 작업', () => {
  const env = installerEnv({ appDir: '/home/u/.argo-selfhost/app', env: { HOME: '/home/u', PATH: '/usr/bin:/bin', LANG: 'ko_KR.UTF-8', SECRET_X: 'no' }, execPath: '/home/u/.nvm/v22/bin/node' });
  assert.deepEqual(env, { HOME: '/home/u', PATH: '/home/u/.nvm/v22/bin:/usr/bin:/bin', ARGO_HOME: '/home/u/.argo-selfhost', LANG: 'ko_KR.UTF-8' }, 'node 폴더를 PATH 앞에, 이 설치 폴더를 ARGO_HOME으로, 다른 값은 넘기지 않는다');
  const lin = detachedLaunch({ platform: 'linux', runner: '/home/u/.argo/update/run-update.sh', env, now: 42 });
  assert.equal(lin.steps.length, 1);
  const [cmd, args] = lin.steps[0];
  assert.equal(cmd, 'systemd-run');
  assert.deepEqual(args.slice(0, 4), ['--user', '--unit=argo-cli-update-42', '--collect', '--quiet']);
  assert.ok(args.includes('--setenv=ARGO_HOME=/home/u/.argo-selfhost') && args.includes('--setenv=PATH=/home/u/.nvm/v22/bin:/usr/bin:/bin'));
  assert.deepEqual(args.slice(-2), ['/bin/bash', '/home/u/.argo/update/run-update.sh']);
  const mac = detachedLaunch({ platform: 'darwin', runner: '/Users/u/.argo/update/run-update.sh', env: { ARGO_HOME: '/Users/u/a&b' }, uid: 501, plistFile: '/Users/u/.argo/update/x.plist', log: '/Users/u/.argo/update/update.log' });
  assert.deepEqual(mac.steps.map(([c, a]) => [c, a[0]]), [['launchctl', 'bootout'], ['launchctl', 'bootstrap']]);
  assert.equal(mac.steps[1][1][1], 'gui/501');
  const plist = mac.files[0][1];
  assert.match(plist, new RegExp(`<key>Label</key><string>${UPDATE_LABEL.replace(/\./g, '\\.')}</string>`));
  assert.match(plist, /<key>KeepAlive<\/key><false\/>/, '한 번만 돈다(상주처럼 다시 켜지 않는다)');
  assert.match(plist, /a&amp;b/, 'XML 이스케이프');
  assert.throws(() => detachedLaunch({ platform: 'win32' }));
});

test('실행 파일 — 경로의 작은따옴표·공백이 그대로, 로그로 보내고 설치 스크립트를 실행한다', { skip: !posix }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "argo-upd-run it's-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const installer = join(dir, 'install.sh'), log = join(dir, 'up date.log'), runner = join(dir, 'run.sh');
  await writeFile(installer, '#!/usr/bin/env bash\necho "installer args: $*"\n');
  await writeFile(runner, runnerScript({ installer, args: ['--local'], log }), { mode: 0o700 });
  const r = spawnSync('/bin/bash', [runner], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(await readFile(log, 'utf8'), /installer args: --local/);
});

test('다시 켜진 상주 — 직전 시도한 판이 지금 판이면 완료를 알리고 기록을 지운다, 서비스가 아니면 안내만 하고 타이머를 걸지 않는다', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'argo-upd-start-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ARGO_CLI_HOME: home, ARGO_AUTO_UPDATE: '1', XPC_SERVICE_NAME: 'com.beyondworks.argo-cli' };
  const appDir = join(home, 'app');
  await mkdir(appDir, { recursive: true });
  await writeFile(join(appDir, '.argo-install.json'), JSON.stringify({ kind: 'standalone', platform: 'macos-arm64' }));
  await mkdir(dirname(stateFile(env)), { recursive: true });
  await writeFile(stateFile(env), JSON.stringify({ target: '2.0.0', from: '1.0.0', at: 1, tries: 1 }));
  const logs = [];
  const h = startAutoUpdate({ appDir, current: '2.0.0', msg, log: (l) => logs.push(l), env, platform: 'darwin', busy: async () => false, fetchImpl: () => { throw new Error('no network in test'); }, spawnSync: () => ({ status: 0 }) });
  t.after(() => h?.stop());
  assert.equal(h.kind, 'mac');
  assert.deepEqual(logs, ['autoDone(1.0.0|2.0.0)']);
  assert.ok(!existsSync(stateFile(env)), '성공한 시도 기록은 지운다');
  const logs2 = [];
  assert.equal(startAutoUpdate({ appDir, current: '2.0.0', msg, log: (l) => logs2.push(l), env: { ...env, XPC_SERVICE_NAME: '' }, platform: 'darwin', busy: async () => false }), null);
  assert.deepEqual(logs2, ['autoNotService()']);
  assert.equal(startAutoUpdate({ appDir: join(home, 'nowhere'), current: '2.0.0', msg, log: (l) => logs2.push(l), env, platform: 'darwin', busy: async () => false }), null, '설치 기록 없는 폴더(저장소 등)는 조용히 건너뛴다');
  // 설치 기록은 있지만 ARGO_HOME/app 자리가 아니면 설치 스크립트가 다른 폴더를 바꾸게 되므로 건너뛴다
  const odd = join(home, 'custom-place');
  await mkdir(odd, { recursive: true });
  await writeFile(join(odd, '.argo-install.json'), JSON.stringify({ kind: 'standalone', platform: 'macos-arm64' }));
  assert.equal(startAutoUpdate({ appDir: odd, current: '2.0.0', msg, log: (l) => logs2.push(l), env, platform: 'darwin', busy: async () => false }), null, 'app 폴더가 아니면 건너뛴다');
  // 그 사이 손으로 더 새 판을 올렸어도(시도 2.0.0, 지금 2.1.0) 성공으로 보고 기록을 지운다 — 남겨 두면 매번 「끝나지 않았다」고 알린다
  await writeFile(stateFile(env), JSON.stringify({ target: '2.0.0', from: '1.0.0', at: 1, tries: 1 }));
  const logs3 = [];
  startAutoUpdate({ appDir, current: '2.1.0', msg, log: (l) => logs3.push(l), env, platform: 'darwin', busy: async () => false })?.stop();
  assert.deepEqual(logs3, ['autoDone(1.0.0|2.1.0)']);
  assert.ok(!existsSync(stateFile(env)));
  // 지금 판을 읽지 못하면(package.json 없음·시험판 꼬리표) 완료로 보지 않고 기록을 남긴다
  await writeFile(stateFile(env), JSON.stringify({ target: '2.0.0', from: '1.0.0', at: 1, tries: 1 }));
  for (const cur of [null, '2.0.0-rc1']) {
    const logs4 = [];
    startAutoUpdate({ appDir, current: cur, msg, log: (l) => logs4.push(l), env, platform: 'darwin', busy: async () => false })?.stop();
    assert.ok(!logs4.some((l) => l.startsWith('autoDone')), String(cur));
    assert.ok(existsSync(stateFile(env)), `${cur}: 기록을 지우지 않는다`);
  }
});

test('argo update — 앱 argo는 안내만(요청 없음), 윈도우는 설치 명령, 확인 실패는 종료 코드 1', async () => {
  const out = [], err = [];
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, json: async () => ({ tag_name: 'v2.0.0', assets: rel('2.0.0').assets.map((name) => ({ name })) }) }; };
  assert.equal(await runUpdate({ appDir: '/Applications/Argo.app/Contents/Resources/server', current: '1.0.0', msg, out: (l) => out.push(l), err, env: { ARGO_CLI_APP: '1' }, platform: 'darwin', fetchImpl }), 0);
  assert.equal(calls, 0); assert.deepEqual(out, ['app()']);
  const dir = await mkdtemp(join(tmpdir(), 'argo-upd-win-'));
  try {
    await mkdir(join(dir, 'app'), { recursive: true });
    await writeFile(join(dir, 'app', '.argo-install.json'), JSON.stringify({ kind: 'standalone', platform: 'windows-x64' }));
    out.length = 0;
    assert.equal(await runUpdate({ appDir: join(dir, 'app'), current: '1.0.0', msg, out: (l) => out.push(l), err, env: {}, platform: 'win32', fetchImpl, spawnSync: () => { throw new Error('must not run'); } }), 0);
    assert.deepEqual(out, [`windows(1.0.0|2.0.0|${WINDOWS_INSTALL_CMD})`]);
    assert.equal(await runUpdate({ appDir: join(dir, 'app'), current: '1.0.0', msg, out, err: (l) => err.push(l), env: {}, platform: 'win32', fetchImpl: async () => ({ ok: false, status: 403 }) }), 1);
    assert.deepEqual(err, ['checkFailed(HTTP 403)']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// ─── E2E: 진짜 bin/argo.mjs `update` → 가짜 릴리스 서버의 진짜 install.sh → 맥 갈래 설치 → 버전이 바뀐다 ───
async function e2eFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'argo-update-e2e-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'), base = join(home, '.argo-selfhost'), app = join(base, 'app'), bin = join(root, 'bin'), dl = join(root, 'dl');
  const put = async (file, text, mode) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text, { mode }); };
  // 지금 설치(1.0.0) — 진짜 argo.mjs와 src, 설치 스크립트가 남기는 기록
  await put(join(app, 'package.json'), JSON.stringify({ name: 'argo', version: '1.0.0' }));
  await mkdir(join(app, 'bin'), { recursive: true });
  await copyFile(join(ROOT, 'bin/argo.mjs'), join(app, 'bin/argo.mjs'));
  await cp(join(ROOT, 'src'), join(app, 'src'), { recursive: true });
  await symlink(join(ROOT, 'node_modules'), join(app, 'node_modules'));
  await symlink(process.execPath, join(app, 'node'));
  await put(join(app, '.argo-install.json'), JSON.stringify({ kind: 'standalone', platform: 'macos-arm64', shim: null }));
  // 새 판(2.0.0) 자산 — install-macos 시험과 같은 모양
  const pkg = join(root, 'pkg/argo-cli');
  await mkdir(pkg, { recursive: true });
  await symlink(process.execPath, join(pkg, 'node'));
  await put(join(pkg, 'package.json'), JSON.stringify({ name: 'argo', version: '2.0.0' }));
  await put(join(pkg, 'bin/argo.mjs'), "if(process.argv[2]==='status'){console.log('fixture status 2.0.0');process.exit(0)}console.log('args:'+process.argv.slice(2).join(' '))");
  const name = 'argo-cli-2.0.0-macos-arm64.tar.gz';
  await mkdir(dl, { recursive: true });
  assert.equal(spawnSync('tar', ['-czf', join(dl, name), '-C', join(root, 'pkg'), 'argo-cli']).status, 0);
  await writeFile(join(dl, `${name}.sha256`), `${createHash('sha256').update(await readFile(join(dl, name))).digest('hex')}  ${name}\n`);
  await copyFile(join(ROOT, 'scripts/install.sh'), join(dl, 'install.sh'));
  // 가짜 릴리스 서버 — argo update가 묻는 API와 install.sh
  let apiHits = 0;
  const server = createServer((req, res) => {
    if (req.url === '/api') { apiHits += 1; res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ tag_name: 'v2.0.0', assets: [{ name, browser_download_url: `https://example.invalid/${name}` }] })); }
    if (req.url === '/dl/install.sh') { res.writeHead(200); return res.end(readFileSync(join(dl, 'install.sh'))); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}`;
  // install.sh가 부르는 바깥 명령 — 맥 갈래를 타게 uname·sysctl, 내려받기는 가짜 curl, 상주 없음 launchctl
  const runner = `#!${process.execPath}\n`;
  await put(join(bin, 'uname'), runner + "console.log(process.argv.includes('-m')?'arm64':'Darwin');", 0o755);
  await put(join(bin, 'sysctl'), '#!/bin/sh\necho 1\n', 0o755);
  await put(join(bin, 'launchctl'), '#!/bin/sh\nexit 113\n', 0o755);
  await put(join(bin, 'curl'), runner + `
const fs=require('fs'),path=require('path'),args=process.argv.slice(2);
if(args.some(a=>a.includes('api.github.com'))){console.log(JSON.stringify({assets:[{browser_download_url:'https://example.invalid/${name}'}]},null,1));process.exit(0)}
const out=args[args.indexOf('-o')+1],u=args.find(a=>a.startsWith('https://'));fs.copyFileSync(path.join(${JSON.stringify(dl)},u.split('/').pop()),out);
`, 0o755);
  await mkdir(join(root, 'Applications'), { recursive: true });
  const env = { PATH: [bin, '/usr/bin', '/bin'].join(':'), HOME: home, LANG: 'ko_KR.UTF-8', ARGO_CLI_APP: '0', ARGO_MAC_APP_DIRS: join(root, 'Applications'), ARGO_UPDATE_API: `${url}/api`, ARGO_UPDATE_BASE: `${url}/dl`, SHELL: '/bin/zsh' };
  const argo = (...args) => new Promise((resolve) => {
    const p = spawn(process.execPath, [join(app, 'bin/argo.mjs'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), 90_000);
    p.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  return { root, home, base, app, argo, apiHits: () => apiHits };
}

test('E2E argo update — --check는 알리기만, update는 진짜 install.sh로 1.0.0 → 2.0.0, 다시 하면 최신', { skip: !posix }, async (t) => {
  const f = await e2eFixture(t);
  const c = await f.argo('update', '--check');
  assert.equal(c.status, 0, c.stderr + c.stdout);
  assert.match(c.stdout, /새 버전이 있습니다: 1\.0\.0 → 2\.0\.0/);
  assert.equal(JSON.parse(await readFile(join(f.app, 'package.json'), 'utf8')).version, '1.0.0', '--check는 아무것도 바꾸지 않는다');
  const bad = await f.argo('update', '--now');
  assert.equal(bad.status, 1, '모르는 옵션은 사용법');
  const u = await f.argo('update');
  assert.equal(u.status, 0, u.stderr + u.stdout);
  assert.match(u.stdout, /업데이트합니다: 1\.0\.0 → 2\.0\.0/);
  assert.match(u.stdout, /설치 완료 — argo 명령 \(버전: 2\.0\.0\)/, '설치 스크립트의 출력이 그대로 보인다');
  assert.equal(JSON.parse(await readFile(join(f.app, 'package.json'), 'utf8')).version, '2.0.0');
  assert.deepEqual(JSON.parse(await readFile(join(f.app, '.argo-install.json'), 'utf8')).kind, 'standalone');
  assert.ok(!existsSync(join(f.home, '.argo/update/install.sh')), '받은 설치 스크립트는 지운다');
  assert.equal(f.apiHits(), 2, '확인 요청은 명령마다 한 번(모르는 옵션은 요청 없음)');
  // 새 설치의 argo.mjs(자산의 가짜)는 update를 모른다 — 대신 같은 폴더에 진짜를 다시 두고 최신인지 본다
  await copyFile(join(ROOT, 'bin/argo.mjs'), join(f.app, 'bin/argo.mjs'));
  await cp(join(ROOT, 'src'), join(f.app, 'src'), { recursive: true });
  await symlink(join(ROOT, 'node_modules'), join(f.app, 'node_modules'));
  const again = await f.argo('update');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /최신 버전입니다: 2\.0\.0/);
});

// ─── E2E(리눅스 갈래): runUpdate → 가짜 릴리스 서버의 진짜 install.sh → 로컬 모드·계정 모드 교체 ───
// 바깥 명령(uname·systemctl·loginctl·curl·sleep)은 install-selfhost 시험과 같은 방식의 가짜다. CI(macOS)에서도 리눅스 갈래를 탄다(Windows는 bash가 없어 건너뛴다).
async function linuxFixture(t, { local }) {
  const root = await mkdtemp(join(tmpdir(), 'argo-update-linux-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'), base = join(home, '.argo-selfhost'), app = join(base, 'app'), bin = join(root, 'bin'), nodeDir = join(root, 'nodebin');
  const put = async (file, text, mode) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text, { mode }); };
  const pkgAt = async (dir, version, build) => { await put(join(dir, 'server.js'), '// fixture'); await put(join(dir, 'package.json'), JSON.stringify({ version })); await put(join(dir, '.next/BUILD_ID'), build); };
  await pkgAt(app, '1.0.0', 'old-build');
  await pkgAt(join(root, 'argo-server'), '2.0.0', 'new-build');
  await put(join(root, 'argo-server/bin/argo.mjs'), "if(process.argv[2]==='status'){console.log('fixture status');process.exit(0)}");
  assert.equal(spawnSync('tar', ['-czf', join(root, 'server.tar.gz'), '-C', root, 'argo-server']).status, 0);
  if (local) await put(join(home, '.config/systemd/user/argo.service'), `[Service]\nExecStart=${process.execPath} ${app}/server.js\nWorkingDirectory=${app}\nEnvironment=PORT=41234\nEnvironment=HOSTNAME=127.0.0.1\nEnvironment=ARGO_ROOT=${base}/data/workspaces\n`);
  else await put(join(app, '.argo-install.json'), JSON.stringify({ kind: 'standalone', platform: 'linux-x64', shim: null }));
  await put(join(root, 'state.json'), JSON.stringify({ active: local, enabled: local, cliActive: !local }));
  await mkdir(nodeDir, { recursive: true }); await symlink(process.execPath, join(nodeDir, 'node'));
  const runner = `#!${process.execPath}\n`;
  await put(join(bin, 'uname'), runner + "console.log(process.argv.includes('-m')?'x86_64':'Linux');", 0o755);
  await put(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', 0o755);
  await put(join(bin, 'loginctl'), runner + "console.log('Linger=yes')", 0o755);
  await put(join(bin, 'systemctl'), runner + `
const fs=require('fs'),path=require('path'),root=${JSON.stringify(root)},base=process.env.ARGO_HOME;
const args=process.argv.slice(2).filter(x=>x!=='--user'&&x!=='--quiet');const sf=path.join(root,'state.json'),s=JSON.parse(fs.readFileSync(sf));
fs.appendFileSync(path.join(root,'calls.log'),args.join(' ')+'\\n');
if(args[0]==='show-environment')process.exit(0);
if(args[0]==='is-active')process.exit((args[1]==='argo-cli.service'?s.cliActive:s.active)?0:3);
if(args[0]==='is-enabled')process.exit(s.enabled?0:1);
if(args[1]==='argo-cli.service'){if(args[0]==='stop')s.cliActive=false;if(args[0]==='start')s.cliActive=true;fs.writeFileSync(sf,JSON.stringify(s));process.exit(0)}
if(args[0]==='stop')s.active=false;if(args[0]==='enable')s.enabled=true;
if(args[0]==='start'){s.active=true;const a=path.join(base,'app');s.ping={argo:true,version:JSON.parse(fs.readFileSync(path.join(a,'package.json'))).version,buildId:fs.readFileSync(path.join(a,'.next/BUILD_ID'),'utf8')}}
fs.writeFileSync(sf,JSON.stringify(s));
`, 0o755);
  await put(join(bin, 'curl'), runner + `
const fs=require('fs'),path=require('path'),args=process.argv.slice(2),root=${JSON.stringify(root)};
if(args.some(a=>a.includes('api.github.com')))console.log(JSON.stringify({assets:[{browser_download_url:'https://example.invalid/argo-server-2.0.0-linux-x64.tar.gz'}]}));
else if(args.includes('-o'))fs.copyFileSync(path.join(root,'server.tar.gz'),args[args.indexOf('-o')+1]);
else{const s=JSON.parse(fs.readFileSync(path.join(root,'state.json')));if(!s.active||!s.ping)process.exit(7);console.log(JSON.stringify(s.ping));}
`, 0o755);
  const server = createServer((req, res) => {
    if (req.url === '/api') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ tag_name: 'v2.0.0', assets: [{ name: 'argo-server-2.0.0-linux-x64.tar.gz' }] })); }
    if (req.url === '/dl/install.sh') { res.writeHead(200); return res.end(readFileSync(join(ROOT, 'scripts/install.sh'))); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = { PATH: [bin, '/usr/bin', '/bin'].join(':'), HOME: home, LANG: 'ko_KR.UTF-8', ARGO_CLI_HOME: join(home, '.argo'), ARGO_UPDATE_API: `${url}/api`, ARGO_UPDATE_BASE: `${url}/dl` };
  const out = [], err = [];
  const update = () => runUpdate({ appDir: app, current: '1.0.0', msg, out: (l) => out.push(l), err: (l) => err.push(l), env, platform: 'linux', spawnSync: (c, a, o) => spawnSync(c, a, { ...o, stdio: 'pipe', encoding: 'utf8', timeout: 60_000 }), execPath: join(nodeDir, 'node') });
  return { root, app, update, out, err, calls: () => readFile(join(root, 'calls.log'), 'utf8'), state: async () => JSON.parse(await readFile(join(root, 'state.json'), 'utf8')) };
}

test('E2E argo update — 리눅스 로컬 모드 서버(--local): 웹 서버를 멈추고 교체·신원 확인 뒤 다시 켠다', { skip: !posix }, async (t) => {
  const f = await linuxFixture(t, { local: true });
  assert.equal(await f.update(), 0, f.err.join('\n'));
  assert.deepEqual(f.out, ['installing(1.0.0|2.0.0)']);
  assert.equal(JSON.parse(await readFile(join(f.app, 'package.json'), 'utf8')).version, '2.0.0');
  assert.match(await f.calls(), /stop argo\.service\n(.*\n)*start argo\.service/);
  assert.deepEqual((await f.state()).ping, { argo: true, version: '2.0.0', buildId: 'new-build' });
});

test('E2E argo update — 리눅스 계정 모드: 상주(argo-cli.service)를 멈추고 교체한 뒤 다시 켠다', { skip: !posix }, async (t) => {
  const f = await linuxFixture(t, { local: false });
  assert.equal(await f.update(), 0, f.err.join('\n'));
  assert.equal(JSON.parse(await readFile(join(f.app, 'package.json'), 'utf8')).version, '2.0.0');
  const calls = await f.calls();
  assert.match(calls, /stop argo-cli\.service\n(.*\n)*start argo-cli\.service/);
  assert.doesNotMatch(calls, /(stop|start|enable|daemon-reload)( argo\.service|$)/m, '계정 모드는 웹 서버 유닛을 만지지 않는다(상태만 본다)');
  assert.equal((await f.state()).cliActive, true);
  assert.equal(JSON.parse(await readFile(join(f.app, '.argo-install.json'), 'utf8')).platform, 'linux-x64');
});

test('문구 — update.mjs가 쓰는 열쇠가 bin/argo.mjs T.upd의 ko·en 둘 다에 있다', async () => {
  const src = await readFile(join(ROOT, 'src/cli/update.mjs'), 'utf8');
  const keys = [...new Set([...src.matchAll(/\bmsg\.(\w+)/g)].map((m) => m[1]))];
  const argo = await readFile(join(ROOT, 'bin/argo.mjs'), 'utf8');
  const blocks = [...argo.matchAll(/\n {4}upd: \{\n([\s\S]*?)\n {4}\},/g)].map((m) => m[1]);
  assert.equal(blocks.length, 2, 'ko·en 두 벌');
  for (const b of blocks) for (const k of keys) assert.match(b, new RegExp(`^\\s+${k}: `, 'm'), k);
  for (const k of CONST_MSG) for (const b of blocks) assert.match(b, new RegExp(`^\\s+${k}: ['"]`, 'm'), `${k}는 문구(함수 아님)`);
});
