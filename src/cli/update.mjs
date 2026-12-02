// argo update · 상주 자동 업데이트(2026-12-01 유건 「서버에서도 명령어로 cli 업데이트, 그리고 아르고 앱 자동 업데이트 기능 넣어줘.」).
// 업데이트 방법은 하나다 — 그 설치 방식의 공식 설치 스크립트(install.sh)를 다시 실행한다. 해시 확인·롤백·상주 멈춤/재시작·작업 중 거부는
// 설치 스크립트에 이미 있으니 여기서 다시 만들지 않는다. 이 파일은 "지금 새 판이 있나, 이 설치는 무엇으로 바꾸나, 지금 바꿔도 되나"만 정한다.
// 자동 업데이트의 정책은 데스크톱 셸과 같은 뜻이다(src-tauri/src/auto_update_policy.rs): 첫 확인은 시작 10분 뒤, 그다음 6시간마다,
// 실행 중인 작업(src/turn-abort.mjs 등록부·단발 실행·신선한 턴 상태 파일 — app/api/app-busy와 같은 셋)이 있으면 15분 뒤 다시 본다,
// ARGO_AUTO_UPDATE=0(off·false·no) 또는 ~/.argo/auto-update-off 파일이면 끈다.
// 이 파일은 src의 다른 모듈을 정적으로 import하지 않는다(argo update는 로그인·회사 없이 돈다). 시험: test/cli-update.test.mjs
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { appInstalled, cliHome } from './env.mjs';
import { launchdOncePlist, userBusEnv } from './service.mjs';

export const RELEASE_REPO = 'beyondworks/argo-agent';
const RELEASE_API = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;
const DOWNLOAD_BASE = `https://github.com/${RELEASE_REPO}/releases/latest/download`;
// 시험·사내 미러용 — 기본은 공식 릴리스(install.ps1의 ARGO_INSTALL_API와 같은 자리)
export const releaseApi = (env = process.env) => env.ARGO_UPDATE_API || RELEASE_API;
export const downloadBase = (env = process.env) => env.ARGO_UPDATE_BASE || DOWNLOAD_BASE;
export const WINDOWS_INSTALL_CMD = `irm https://github.com/${RELEASE_REPO}/releases/latest/download/install.ps1 | iex`;

// 데스크톱 셸과 같은 값(auto_update_policy.rs FIRST_CHECK·CHECK_EVERY·RETRY_DEFERRED)
export const FIRST_CHECK_MS = 10 * 60_000;
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
export const RETRY_DEFERRED_MS = 15 * 60_000;
// 확인 요청이 실패하면(네트워크·403/429·5xx) 30분부터 두 배씩, 6시간을 넘지 않게 — 실패도 요청 수에 넣는다(실패 때 더 자주 묻지 않는다: 하루 최대 7번)
export const CHECK_FAIL_BASE_MS = 30 * 60_000;
// 같은 판의 설치가 실패하면(설치 스크립트가 거부·롤백) 6시간부터 두 배씩, 7일을 넘지 않게 — 내려받기(수십~수백 MB)를 실패할 때마다 되풀이하지 않는다
export const INSTALL_RETRY_BASE_MS = 6 * 60 * 60_000;
export const INSTALL_RETRY_MAX_MS = 7 * 24 * 60 * 60_000;
export const UPDATE_LABEL = 'com.beyondworks.argo-cli-update';

/** 끄는 장치 — 데스크톱 enabled_from과 같은 뜻. 값이 0·off·false·no면 끔, 1·on·true·yes면 켬(파일이 있어도), 그 밖이면 끄는 파일이 있을 때 끔. */
export function autoUpdateEnabled(envValue, offFile) {
  const v = envValue == null ? null : String(envValue).trim().toLowerCase();
  if (['0', 'off', 'false', 'no'].includes(v)) return false;
  if (['1', 'on', 'true', 'yes'].includes(v)) return true;
  return !offFile;
}
/** 끄는 파일 자리 — 데스크톱과 같은 ~/.argo/auto-update-off, ARGO_CLI_HOME을 따로 준 서버는 그 폴더의 같은 이름도 본다. */
export const offFiles = (env = process.env) => [...new Set([join(homedir(), '.argo', 'auto-update-off'), join(cliHome(env), 'auto-update-off')])];

/** 판 비교 — '0.1.128'·'v0.1.128'. 숫자 칸만 비교하고(1.2.10 > 1.2.9) 읽을 수 없으면 null. */
export function compareVersions(a, b) {
  const parse = (v) => { const m = String(v ?? '').trim().replace(/^v/i, '').match(/^(\d+(?:\.\d+)*)$/); return m ? m[1].split('.').map(Number) : null; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
/** 설치 스크립트가 프로그램 폴더에 남긴 기록(src/cli/uninstall.mjs standaloneRecord와 같은 파일). */
export const installRecord = (appDir) => { const r = readJson(join(appDir, '.argo-install.json')); return r?.kind === 'standalone' ? r : null; };

/** 이 argo는 무엇으로 바꾸나.
    app — 데스크톱 앱에 든 argo(앱이 스스로 업데이트한다) · mac/linux/windows — 설치 스크립트로 넣은 단독 설치(기록의 platform으로 가른다)
    linux-local — install.sh --local 서버 폴더(기록 없음, server.js 있음) · dev — 저장소에서 직접 실행 · unknown — 그 밖(바꾸지 않는다) */
export function installKind({ appDir, env = process.env, platform = process.platform, execPath = process.execPath, exists = existsSync, record = installRecord(appDir) } = {}) {
  if (appInstalled({ repoRoot: appDir, env, platform, execPath })) return 'app';
  if (record) {
    const p = String(record.platform ?? '');
    if (p.startsWith('macos-')) return 'mac';
    if (p.startsWith('linux-')) return 'linux';
    if (p.startsWith('windows-')) return 'windows';
    return { darwin: 'mac', linux: 'linux', win32: 'windows' }[platform] ?? 'unknown';
  }
  if (exists(join(appDir, '.git'))) return 'dev';
  if (platform === 'linux' && exists(join(appDir, 'server.js'))) return 'linux-local';
  return 'unknown';
}

/** 설치 스크립트가 이 설치에 내려받을 자산 이름 — 최신 릴리스에 없으면 설치 스크립트가 거절하므로 먼저 본다. */
export function assetName(kind, version, record) {
  if (kind === 'mac') return `argo-cli-${version}-${record?.platform}.tar.gz`;
  if (kind === 'linux' || kind === 'linux-local') return `argo-server-${version}-linux-x64.tar.gz`;
  if (kind === 'windows') return `argo-cli-${version}-windows-x64.zip`;
  return null;
}

/** GitHub releases/latest 응답 → { version, assets } */
export function parseRelease(json) {
  const version = String(json?.tag_name ?? '').trim().replace(/^v/i, '');
  if (!version || compareVersions(version, version) === null) throw new Error('release has no version');
  const assets = (Array.isArray(json?.assets) ? json.assets : []).map((a) => a?.name || String(a?.browser_download_url ?? '').split('/').pop()).filter(Boolean);
  return { version, assets };
}

export async function fetchLatest({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  const res = await fetchImpl(releaseApi(env), { headers: { 'user-agent': 'argo-cli', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseRelease(await res.json());
}

/** 그 릴리스의 install.sh를 받아 둔다(설치 스크립트 자체는 해시 파일이 없다 — 사용자가 curl … | bash로 받는 것과 같은 출처). */
export async function downloadInstaller({ dir, env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 60_000 } = {}) {
  const res = await fetchImpl(`${downloadBase(env)}/install.sh`, { headers: { 'user-agent': 'argo-cli' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`install.sh HTTP ${res.status}`);
  const text = await res.text();
  if (!text.startsWith('#!/usr/bin/env bash')) throw new Error('install.sh looks wrong (not a bash script)');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'install.sh');
  writeFileSync(file, text, { mode: 0o700 });
  return file;
}

/** argo update 한 번의 판단(순수) — 반환 { action, latest? }
    app · dev · unknown: 안내만 / same: 최신 / missing: 이 설치용 자산이 아직 없음 / available: --check라 알리기만 / windows: 설치 명령 안내 / install: 설치 스크립트 실행 */
export function planUpdate({ kind, current, release, check = false, record = null }) {
  if (kind === 'app') return { action: 'app' };
  const latest = release?.version;
  if (kind === 'dev' || kind === 'unknown') return { action: kind, latest };
  const cmp = compareVersions(latest, current);
  if (cmp === null || cmp <= 0) return { action: 'same', latest };
  if (!release.assets.includes(assetName(kind, latest, record))) return { action: 'missing', latest };
  if (check) return { action: 'available', latest };
  if (kind === 'windows') return { action: 'windows', latest };
  return { action: 'install', latest, args: kind === 'linux-local' ? ['--local'] : [] };
}

/** 확인 요청이 연달아 실패한 수 → 다음 확인까지. 0이면 평소 간격. */
export const nextCheckDelay = (failures) => (failures > 0 ? Math.min(CHECK_FAIL_BASE_MS * 2 ** (failures - 1), CHECK_EVERY_MS) : CHECK_EVERY_MS);
/** 같은 판을 tries번 설치 시도했는데 아직 그 판이 아니다 → 다음 시도까지. */
export const installRetryDelay = (tries) => Math.min(INSTALL_RETRY_BASE_MS * 2 ** Math.max(0, tries - 1), INSTALL_RETRY_MAX_MS);

/** 상주 자동 업데이트 판단(순수). 순서가 곧 우선순위다(데스크톱 decide와 같은 틀):
    1) 꺼져 있으면 skip  2) 앱·저장소·윈도우·로컬 서버 등 이 상주가 바꾸지 않는 설치면 skip  3) 서비스로 등록하지 않은 argo run이면 skip
    (설치 스크립트는 등록된 상주만 멈췄다 다시 켠다 — 손으로 띄운 argo run은 바뀐 폴더에서 새·옛 모듈을 섞어 읽는다)
    4) 새 판이 없으면 none  5) 이 설치용 자산이 아직 없으면 none  6) 같은 판 설치가 실패했으면 그 뒤 기다림(wait)
    7) 실행 중인 작업이 있으면 defer(시간과 상관없이 끊지 않는다)  8) install. */
export function decideAutoUpdate({ enabled, kind, service, current, release, record = null, busy, attempt = null, now }) {
  if (!enabled) return { action: 'skip', reason: 'disabled' };
  if (kind !== 'mac' && kind !== 'linux') return { action: 'skip', reason: `kind_${kind}` };
  if (!service) return { action: 'skip', reason: 'not_service' };
  const latest = release?.version;
  const cmp = compareVersions(latest, current);
  if (cmp === null || cmp <= 0) return { action: 'none', reason: 'up_to_date' };
  if (!release.assets.includes(assetName(kind, latest, record))) return { action: 'none', reason: 'asset_missing' };
  if (attempt?.target === latest && attempt.tries > 0) {
    const until = attempt.at + installRetryDelay(attempt.tries);
    if (now < until) return { action: 'wait', reason: 'install_failed_before', until };
  }
  if (busy) return { action: 'defer', reason: 'work_running' };
  return { action: 'install', latest };
}

/** 이 프로세스가 `argo service install`로 등록한 상주인가. 리눅스: 내 cgroup이 argo-cli.service, 맥: launchd가 넣는 작업 이름. */
export function runningAsService({ platform = process.platform, env = process.env, cgroup = () => readFileSync('/proc/self/cgroup', 'utf8') } = {}) {
  if (platform === 'darwin') return env.XPC_SERVICE_NAME === 'com.beyondworks.argo-cli';
  if (platform === 'linux') { try { return /\/argo-cli\.service$/m.test(cgroup()); } catch { return false; } }
  return false;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
/** 상주 밖에서 돌 실행 파일 — 로그를 남기고 설치 스크립트를 실행한다. */
export function runnerScript({ installer, args = [], log }) {
  return `#!/bin/bash\n# Argo 자동 업데이트 — 상주(argo run) 밖에서 설치 스크립트를 실행한다(설치 스크립트가 상주를 멈추고 다시 켠다). argo가 만든 파일입니다.\nexec >${shq(log)} 2>&1\necho "[argo] auto update $(date)"\nexec /bin/bash ${shq(installer)}${args.map((a) => ` ${shq(a)}`).join('')}\n`;
}

/** 설치 스크립트에 넘길 환경 — 이 설치 폴더(ARGO_HOME/app)를 바꾸게, 상주 유닛의 PATH에 없는 node(nvm 등)도 찾게. */
export function installerEnv({ appDir, env = process.env, execPath = process.execPath }) {
  // PATH 구분자는 ':' — 설치 스크립트는 bash(맥·리눅스)에서만 돈다
  const out = { HOME: env.HOME || homedir(), PATH: [dirname(execPath), env.PATH || '/usr/local/bin:/usr/bin:/bin'].join(':'), ARGO_HOME: dirname(appDir) };
  for (const k of ['ARGO_CLI_HOME', 'ARGO_MAC_APP_DIRS', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) if (env[k]) out[k] = env[k]; // ARGO_MAC_APP_DIRS — 이 프로세스에 그 값이 있을 때만(손으로 실행한 argo update·시험). 상주 유닛 env에는 기록하지 않는다
  return out;
}

/** 상주 밖에서 설치를 시작하는 명령 — 리눅스는 systemd-run --user의 별도 유닛(상주 cgroup 밖이라 상주를 멈춰도 같이 죽지 않는다),
    맥은 별도 launchd 작업(한 번만 실행). 반환: 차례로 부를 [cmd, args] 목록과 써 둘 파일. */
export function detachedLaunch({ platform, runner, env, uid, now, plistFile, log }) {
  if (platform === 'linux') {
    const setenv = Object.entries(env).map(([k, v]) => `--setenv=${k}=${v}`);
    return { files: [], steps: [['systemd-run', ['--user', `--unit=argo-cli-update-${now}`, '--collect', '--quiet', ...setenv, '/bin/bash', runner]]] };
  }
  if (platform === 'darwin') {
    const plist = launchdOncePlist({ label: UPDATE_LABEL, program: ['/bin/bash', runner], env, log });
    return { files: [[plistFile, plist]], steps: [['launchctl', ['bootout', `gui/${uid}/${UPDATE_LABEL}`], { ignoreStatus: true }], ['launchctl', ['bootstrap', `gui/${uid}`, plistFile]]] };
  }
  throw new Error(`auto update is not supported on ${platform}`);
}

export const stateFile = (env = process.env) => join(cliHome(env), 'update', 'auto-update.json');
export const updateDir = (env = process.env) => join(cliHome(env), 'update');

/** 자동 업데이트 한 번 — 다음 확인까지 기다릴 시간(ms)을 돌려준다. 바깥 사실은 deps로 받는다(시험). ctx는 호출 사이에 이어지는 메모리 상태. */
export async function autoUpdateStep(ctx, deps) {
  const { now, enabled, kind, service, current, record, busy, fetchLatest: latestFn, readAttempt, writeAttempt, launch, log, msg } = deps;
  const t = now();
  if (!enabled()) { if (!ctx.saidOff) { ctx.saidOff = true; log(msg.autoOff); } return CHECK_EVERY_MS; }
  ctx.saidOff = false;
  if ((kind !== 'mac' && kind !== 'linux') || !service) return CHECK_EVERY_MS; // 바꾸지 않는 설치 — 시작 때 한 번 알렸다(startAutoUpdate)
  if (!ctx.release || t - ctx.checkedAt >= CHECK_EVERY_MS) {
    try { ctx.release = await latestFn(); ctx.checkedAt = t; ctx.failures = 0; }
    catch (e) {
      ctx.failures = (ctx.failures ?? 0) + 1;
      const wait = nextCheckDelay(ctx.failures);
      log(msg.autoCheckFailed(String(e?.message || e).slice(0, 200), Math.round(wait / 60_000)));
      return wait;
    }
  }
  const attempt = readAttempt();
  const d = decideAutoUpdate({ enabled: true, kind, service, current, release: ctx.release, record, busy: await busy(), attempt, now: t });
  if (d.action === 'defer') { if (ctx.deferredFor !== ctx.release.version) { ctx.deferredFor = ctx.release.version; log(msg.autoDeferred(ctx.release.version)); } return RETRY_DEFERRED_MS; }
  if (d.action === 'wait') return Math.max(60_000, Math.min(d.until - t, CHECK_EVERY_MS));
  if (d.action !== 'install') return CHECK_EVERY_MS;
  // 시도를 먼저 적는다 — 설치 스크립트가 이 상주를 멈추므로, 다시 켜진 상주가 성공(판이 바뀜)·실패(그대로)를 이 기록으로 안다
  const tries = attempt?.target === d.latest ? (attempt.tries ?? 0) + 1 : 1;
  writeAttempt({ target: d.latest, from: current, at: t, tries });
  log(msg.autoStarting(current, d.latest));
  try { await launch(); }
  catch (e) { log(msg.autoLaunchFailed(String(e?.message || e).slice(0, 300), Math.round(installRetryDelay(tries) / 3_600_000))); }
  return CHECK_EVERY_MS;
}

/** argo run(상주)이 부른다 — 타이머만 걸고 바로 돌아온다. 실패해도 상주에는 영향이 없다(모든 예외를 안내 한 줄로 삼킨다). */
export function startAutoUpdate({ appDir, current, msg, log = console.log, env = process.env, platform = process.platform, busy, fetchImpl = globalThis.fetch, spawnSync, uid = process.getuid?.(), firstCheckMs = FIRST_CHECK_MS }) {
  const record = installRecord(appDir);
  const kind = installKind({ appDir, env, platform, record });
  const service = runningAsService({ platform, env });
  const enabled = () => autoUpdateEnabled(env.ARGO_AUTO_UPDATE, offFiles(env).some((f) => existsSync(f)));
  const sf = stateFile(env);
  const readAttempt = () => readJson(sf);
  const writeAttempt = (a) => { mkdirSync(dirname(sf), { recursive: true, mode: 0o700 }); writeFileSync(sf, JSON.stringify(a), { mode: 0o600 }); };
  // 다시 켜진 상주 — 지금 판이 직전 시도한 판이거나 더 새 판(그 사이 손으로 올림)이면 성공했다(기록을 지운다)
  const last = readAttempt();
  const vs = compareVersions(current, last?.target); // 지금 판을 읽지 못하면 null — 성공으로 보지 않는다(null >= 0은 참이다)
  if (last?.target && vs !== null && vs >= 0) { log(msg.autoDone(last.from, current)); rmSync(sf, { force: true }); }
  else if (last?.target && enabled()) log(msg.autoLastFailed(last.target, join(updateDir(env), 'update.log')));
  if (kind !== 'mac' && kind !== 'linux') return null; // 앱·저장소·윈도우·로컬 서버는 조용히(이 상주가 바꾸지 않는다)
  if (basename(appDir) !== 'app') return null; // 설치 스크립트는 ARGO_HOME/app만 바꾼다 — 다른 폴더의 설치는 손대지 않는다(argo update의 oddPlace와 같은 조건)
  if (!service) { log(msg.autoNotService); return null; }
  const launch = async () => {
    const dir = updateDir(env);
    const installer = await downloadInstaller({ dir, env, fetchImpl });
    const log2 = join(dir, 'update.log');
    const runner = join(dir, 'run-update.sh');
    writeFileSync(runner, runnerScript({ installer, log: log2 }), { mode: 0o700 }); chmodSync(runner, 0o700);
    const plan = detachedLaunch({ platform, runner, env: installerEnv({ appDir, env }), uid, now: Date.now(), plistFile: join(dir, `${UPDATE_LABEL}.plist`), log: log2 });
    for (const [f, text] of plan.files) writeFileSync(f, text, { mode: 0o600 });
    for (const [cmd, args, opt] of plan.steps) {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, env: platform === 'linux' ? userBusEnv(env, uid, existsSync) : env }); // 걸린 systemd-run·launchctl이 상주를 붙잡지 않게 30초 상한 // su·sudo 셸처럼 bus 주소가 없어도 사용자 systemd에 닿게
      if (!opt?.ignoreStatus && r.status !== 0) throw new Error(`${cmd} ${r.error?.code ?? `exit ${r.status}`}: ${String(r.stderr ?? '').trim().slice(0, 200)}`);
    }
  };
  const ctx = {};
  let timer = null;
  const tick = async () => {
    let wait = CHECK_EVERY_MS;
    try { wait = await autoUpdateStep(ctx, { now: Date.now, enabled, kind, service, current, record, busy, fetchLatest: () => fetchLatest({ env, fetchImpl }), readAttempt, writeAttempt, launch, log, msg }); }
    catch (e) { log(msg.autoCheckFailed(String(e?.message || e).slice(0, 200), Math.round(wait / 60_000))); }
    timer = setTimeout(tick, wait); timer.unref?.();
  };
  timer = setTimeout(tick, firstCheckMs); timer.unref?.();
  return { stop: () => clearTimeout(timer), kind };
}

/** `argo update [--check]` — 반환: 종료 코드. 설치는 공식 설치 스크립트를 그대로 실행한다(사람이 보는 터미널에 출력). */
export async function runUpdate({ appDir, current, check = false, msg, out = console.log, err = console.error, env = process.env, platform = process.platform, fetchImpl = globalThis.fetch, spawnSync, execPath = process.execPath }) {
  const record = installRecord(appDir);
  const kind = installKind({ appDir, env, platform, record });
  if (kind === 'app') { out(msg.app); return 0; }
  let release;
  try { release = await fetchLatest({ env, fetchImpl }); }
  catch (e) { err(msg.checkFailed(String(e?.message || e).slice(0, 200))); return 1; }
  const plan = planUpdate({ kind, current, release, check, record });
  const v = plan.latest;
  switch (plan.action) {
    case 'dev': out(msg.dev(current, v)); return 0;
    case 'unknown': out(msg.unknown(current, v)); return 0;
    case 'same': out(msg.same(current)); return 0;
    case 'missing': out(msg.missing(current, v)); return 0;
    case 'available': out(msg.available(current, v)); return 0;
    case 'windows': out(msg.windows(current, v, WINDOWS_INSTALL_CMD)); return 0;
    default: break;
  }
  if (basename(appDir) !== 'app') { err(msg.oddPlace(appDir)); return 1; } // 설치 스크립트는 ARGO_HOME/app만 바꾼다 — 다른 폴더를 바꾸지 않게
  out(msg.installing(current, v));
  let installer;
  try { installer = await downloadInstaller({ dir: updateDir(env), env, fetchImpl }); }
  catch (e) { err(msg.checkFailed(String(e?.message || e).slice(0, 200))); return 1; }
  const r = spawnSync('/bin/bash', [installer, ...plan.args], { stdio: 'inherit', env: { ...env, ...installerEnv({ appDir, env, execPath }) } });
  rmSync(installer, { force: true });
  if (r.status !== 0) { err(msg.installFailed(r.status ?? r.error?.code ?? '?')); return r.status || 1; }
  return 0;
}
