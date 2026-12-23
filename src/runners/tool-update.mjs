// 러너 실행기(CLI) 개별 업데이트 — Argo 앱을 업데이트하지 않고 Claude·Codex·Antigravity CLI만 새 버전으로 바꾼다
// (2026-12-22 유건 「앱 업데이트를 하지 않아도 CLI만 개별적으로 업데이트 할 수 있게 해줘」).
//
// 원칙
//  · 사용자가 누를 때만 바꾼다. 벤더 최신을 말없이 따라가지 않는다(2026-08-25 code_mode_host 사고 — codex.mjs CODEX_PIN 주석).
//  · 받은 파일은 공식 배포처의 해시와 대조하고(맥은 벤더 서명 팀까지), 핀을 올릴 때 사람이 돌리던 계약 검사를 이 기기에서 통과한 것만 쓴다.
//  · 버전마다 폴더가 따로라 실패해도 지금 쓰는 버전이 그대로 남고, 도는 턴의 실행 파일을 덮지 않는다. '기본 버전으로'는 표지만 지운다.
//  · Antigravity는 사용자가 설치한 CLI라 벤더의 `agy update`를 대신 실행할 뿐이다(되돌리기 없음).
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec, exists, scrubServerSecrets } from './shared.mjs';
import { CODEX_PIN, codexAssetNameFor, codexHostAssetNameFor, codexToolDirFor, codexInstalledBin } from './codex.mjs';
import { bundledClaudeCli, ensureCliPath, invalidateDetectCache } from './exec.mjs';
import { activeCodex, claudeToolBin, claudeToolDir, cmpTool, readActive, takeRetired, toolsDir, writeActive } from './tool-active.mjs';
import { withDirLock } from '../mutex.mjs';

export const TOOL_IDS = Object.freeze(['claude', 'codex', 'antigravity']);
/** 러너 id → 실행기 id — Claude 구독과 API 키는 같은 실행 파일을 쓴다. */
export const toolOf = (runner) => (runner === 'claude-api' ? 'claude' : TOOL_IDS.includes(runner) ? runner : null);
const MAC_TEAM = { claude: 'Q6L2SF6YDW', codex: '2DC432GLL2' }; // 벤더 코드 서명 팀(동봉본·핀 관리본 실측 2026-12-22)
const isWin = process.platform === 'win32';
const fail = (code, msg) => Object.assign(new Error(msg), { code });

/* ── 지금 쓰는 버전 ── */
/** 앱에 든 Claude 실행기 { bin, version(SDK 꾸러미 버전 0.3.N) } | null. 꾸러미 버전 = 이 앱의 SDK 버전(한 쌍으로 배포된다). */
async function builtinClaude() {
  const bin = await bundledClaudeCli();
  if (!bin) return null;
  try { return { bin, version: String(JSON.parse(await readFile(join(dirname(bin), 'package.json'), 'utf8')).version) }; } catch { return null; }
}
const reverify = new Map(); // `버전|SDK` → { at, p } — 다시 확인은 버전 짝마다, 실패하면 1시간 뒤 다시
const RECHECK_MS = 60 * 60_000;
async function activeClaude(contract) {
  const [e, base] = await Promise.all([readActive('claude'), builtinClaude()]);
  if (!e || !base || cmpTool(e.version, base.version) <= 0 || !(await exists(claudeToolBin(e.version)))) return null;
  if (Array.isArray(e.sdks) && e.sdks.includes(base.version)) return { version: e.version, bin: claudeToolBin(e.version) };
  // 이 Argo의 SDK와는 아직 확인하지 않은 짝이다(앱 업데이트 뒤, 또는 앱과 argo 명령의 SDK가 다를 때) — 계약 검사를 통과할 때까지 앱에 든 실행기로 돈다
  const key = `${e.version}|${base.version}`;
  if (Date.now() - (reverify.get(key)?.at ?? 0) > RECHECK_MS) {
    const p = (async () => {
      const run = contract ?? (await import('./claude-contract.mjs')).runClaudeContract;
      if (!(await run(claudeToolBin(e.version))).ok) return;
      // 확인하는 사이 되돌렸거나 다른 버전으로 바뀌었으면 건드리지 않는다
      await writeActive('claude', (now) => (now?.version === e.version ? { ...now, sdks: [...new Set([...(now.sdks ?? []), base.version])].slice(-8) } : undefined));
    })().catch((err) => console.warn('[argo] Claude 실행기 재확인 실패(앱에 든 버전으로 계속):', err?.message ?? err));
    reverify.set(key, { at: Date.now(), p });
  }
  return null;
}
export const _reverifyForTest = async () => { for (const { p } of reverify.values()) await p; reverify.clear(); };
/** SDK query() 옵션 조각 — 따로 받은 Claude 실행기가 있으면 그것을 쓴다. 호환 러너(glm·kimi·deepseek 등)는 앱에 든 실행기 그대로. 던지지 않는다. */
export async function claudeCliOption(runner, { contract = null } = {}) {
  if (runner !== 'claude' && runner !== 'claude-api') return {};
  try { const a = await activeClaude(contract); return a ? { pathToClaudeCodeExecutable: a.bin } : {}; } catch { return {}; }
}

const versionOf = (out) => /\d+\.\d+\.\d+/.exec(String(out ?? ''))?.[0] ?? null;
// 깨진 실행 파일(ENOEXEC)은 거절이 아니라 동기 예외로 온다 — try로 받아 '버전 모름'으로
async function askVersion(file) { try { return versionOf((await exec(file, ['--version'], { timeout: 30_000 })).stdout); } catch { return null; } }
const agy = async () => (await import('../runners.mjs')).agyCmd(); // 늦은 import — facade 순환 방지

const verMemo = new Map(); // 앱에 든 실행 파일의 --version은 바뀌지 않는다 — 화면마다 프로세스를 띄우지 않게
async function current(id) {
  if (id === 'codex') {
    const a = await activeCodex(CODEX_PIN, codexToolDirFor);
    if (a) return { version: a.version.replace('rust-v', ''), key: a.version, custom: true };
    return { version: CODEX_PIN.replace('rust-v', ''), key: CODEX_PIN, custom: false, installed: !!(await codexInstalledBin()) };
  }
  if (id === 'claude') {
    const base = await builtinClaude();
    const a = await activeClaude();
    const bin = a?.bin ?? base?.bin;
    if (!bin) return { version: null, key: null, custom: false };
    if (!verMemo.has(bin)) { const v = await askVersion(bin); if (v) verMemo.set(bin, v); }
    return { version: verMemo.get(bin) ?? null, key: a?.version ?? base.version, custom: !!a };
  }
  await ensureCliPath();
  const cmd = await agy().catch(() => null);
  return { version: cmd ? await askVersion(cmd.file) : null, key: null, custom: false };
}

/* ── 벤더 최신 버전 ── */
const LATEST_MS = 6 * 60 * 60_000; const LATEST_FAIL_MS = 5 * 60_000;
const latestMemo = (globalThis.__argoToolLatest ??= {});
export function _resetLatestForTest() { for (const k of Object.keys(latestMemo)) delete latestMemo[k]; verMemo.clear(); }
async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'user-agent': 'argo' } });
  if (!r.ok) throw fail('latest_failed', `최신 버전 확인 실패(${r.status})`);
  return r.json();
}
/** 최신 릴리스 { key, version, files:[{ url, name, algo, hash }] } — claude=npm 플랫폼 꾸러미, codex=GitHub 릴리스 자산(본체+host). */
async function fetchLatest(id) {
  if (id === 'claude') {
    const m = await getJson(`https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/latest`);
    const integ = String(m.dist?.integrity ?? '');
    if (!/^\d+\.\d+\.\d+$/.test(m.version) || !integ.startsWith('sha512-')) throw fail('latest_failed', 'Claude 최신 버전 정보에 해시가 없습니다');
    return { key: m.version, version: m.version.replace(/^0\.3\./, '2.1.'), files: [{ name: 'pkg.tgz', url: m.dist.tarball, algo: 'sha512', hash: integ.slice(7), enc: 'base64' }] };
  }
  const rel = await getJson('https://api.github.com/repos/openai/codex/releases/latest');
  if (!/^rust-v\d+\.\d+\.\d+$/.test(rel.tag_name ?? '') || rel.prerelease) throw fail('latest_failed', 'Codex 최신 릴리스 이름을 읽지 못했습니다');
  const files = [codexAssetNameFor(process.platform, process.arch), codexHostAssetNameFor(process.platform, process.arch)].map((name) => {
    const a = (rel.assets ?? []).find((x) => name && x.name === name);
    const hash = /^sha256:([0-9a-f]{64})$/.exec(a?.digest ?? '')?.[1];
    if (!hash) throw fail('latest_failed', `Codex 릴리스에 이 컴퓨터용 파일이나 해시가 없습니다(${name})`);
    return { name, url: `https://github.com/openai/codex/releases/download/${rel.tag_name}/${name}`, algo: 'sha256', hash, enc: 'hex' };
  });
  return { key: rel.tag_name, version: rel.tag_name.replace('rust-v', ''), files };
}
async function latest(id, { force = false } = {}) {
  const c = (latestMemo[id] ??= { at: 0, failAt: 0, value: null, p: null });
  if (!force && ((c.value && Date.now() - c.at < LATEST_MS) || Date.now() - c.failAt < LATEST_FAIL_MS)) return c.value;
  c.p ??= fetchLatest(id).then((v) => { c.value = v; c.at = Date.now(); c.failAt = 0; return v; }, (e) => { c.failAt = Date.now(); throw e; }).finally(() => { c.p = null; });
  return c.p;
}

/* ── 설치 ── */
const RETIRE_MS = 7 * 24 * 60 * 60_000;
async function download(f, dir) {
  const r = await fetch(f.url, { signal: AbortSignal.timeout(600_000) });
  if (!r.ok) throw fail('download_failed', `내려받기 실패(${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (createHash(f.algo).update(buf).digest(f.enc) !== f.hash) throw fail('hash_mismatch', `내려받은 파일의 해시가 맞지 않습니다(${f.name})`);
  const tar = join(dir, f.name);
  await writeFile(tar, buf);
  await exec('tar', ['-xzf', tar, '-C', dir]);
  await rm(tar, { force: true });
}
async function assertSigned(id, bin) {
  if (process.platform !== 'darwin') return;
  await exec('codesign', ['--verify', '--strict', `-R=anchor apple generic and certificate leaf[subject.OU] = "${MAC_TEAM[id]}"`, bin], { timeout: 120_000 })
    .catch(() => { throw fail('signature_failed', '내려받은 실행기의 벤더 서명을 확인하지 못했습니다'); });
}
const checkContract = async (id, bin, contract) => {
  const run = contract ?? (id === 'claude' ? (await import('./claude-contract.mjs')).runClaudeContract : (await import('./codex-contract.mjs')).runCodexContract);
  const c = await run(bin);
  if (!c.ok) throw fail('incompatible', `새 버전이 이 Argo와 맞지 않습니다(${c.results.filter((r) => !r.ok).map((r) => r.id).join(', ')})`);
};
/** 새 버전을 임시 폴더에 풀어 확인까지 끝낸 뒤 버전 폴더로 옮긴다. 이미 받아 둔 버전이면 폴더를 그대로 두고 확인만 다시 한다
    (되돌린 뒤 다시 업데이트 — 지우고 새로 넣으면 아직 도는 턴의 실행 파일이 사라진다). deps는 시험용. */
async function install(id, rel, { onStage, contract, verifySignature = assertSigned }) {
  const dest = id === 'claude' ? claudeToolDir(rel.key) : codexToolDirFor(homedir(), rel.key);
  const main = `${id}${isWin ? '.exe' : ''}`;
  if (await exists(join(dest, '.pin')) && await exists(join(dest, main))) { // .pin = 설치 완료 표시(마지막에 쓴다)
    onStage('check');
    await verifySignature(id, join(dest, main));
    return checkContract(id, join(dest, main), contract);
  }
  await mkdir(toolsDir(), { recursive: true });
  // 받는 도중 앱이 꺼지면 임시 폴더(약 330MB)가 남는다 — 이 실행기의 잠금 안이라 여기 남은 것은 모두 끝난 작업의 것이다
  for (const n of await readdir(toolsDir())) if (n.startsWith(`.staging-${id}-`)) await rm(join(toolsDir(), n), { recursive: true, force: true }).catch(() => {});
  const stage = await mkdtemp(join(toolsDir(), `.staging-${id}-`)); // 같은 볼륨 — 마지막 이동이 이름 바꾸기 한 번이 되게
  try {
    onStage('download');
    for (const f of rel.files) await download(f, stage);
    onStage('verify');
    const ready = join(stage, 'ready');
    await mkdir(ready);
    const names = id === 'claude' ? [[join('package', isWin ? 'claude.exe' : 'claude'), isWin ? 'claude.exe' : 'claude']]
      : rel.files.map((f, i) => [f.name.replace(/\.tar\.gz$/, ''), `${i ? 'codex-code-mode-host' : 'codex'}${isWin ? '.exe' : ''}`]);
    for (const [from, to] of names) {
      if (!(await exists(join(stage, from)))) throw fail('bad_package', `내려받은 꾸러미에 실행 파일이 없습니다(${to})`);
      await rename(join(stage, from), join(ready, to));
      if (!isWin) await chmod(join(ready, to), 0o755);
      await verifySignature(id, join(ready, to));
    }
    const bin = join(ready, names[0][1]);
    onStage('check');
    await checkContract(id, bin, contract);
    await writeFile(join(ready, '.pin'), rel.key); // codex는 앱이 나중에 이 버전을 핀으로 올리면 같은 폴더를 설치 완료로 본다(codex.mjs)
    await rm(dest, { recursive: true, force: true }); // 완료 표시가 없는 반쪽 폴더만 여기 온다
    await rename(ready, dest);
  } finally { await rm(stage, { recursive: true, force: true }).catch(() => {}); }
}

const AGY_FLAGS = ['--add-dir', '--mode', '--sandbox', '--print-timeout', '--model']; // externalExec가 쓰는 플래그
async function updateAgy({ onStage }) {
  await ensureCliPath();
  const cmd = await agy();
  const env = scrubServerSecrets(process.env, 'antigravity');
  onStage('download');
  await exec(cmd.file, ['update'], { timeout: 600_000, maxBuffer: 8e6, env, cwd: tmpdir() }).catch((e) => { throw fail('vendor_update_failed', String(e?.stderr || e?.message || e).replace(/\s+/g, ' ').slice(-200)); });
  onStage('check');
  const r = await exec(cmd.file, ['--help'], { timeout: 30_000 }).catch((e) => e);
  const missing = AGY_FLAGS.filter((f) => !`${r?.stdout ?? ''}${r?.stderr ?? ''}`.includes(f));
  if (missing.length) throw fail('agy_changed', `업데이트된 agy에 Argo가 쓰는 옵션이 없습니다(${missing.join(' ')})`);
}

/** 앱·상주·argo 명령이 같은 폴더를 쓴다 — 업데이트·되돌리기는 한 번에 하나만. 심박이 있어 오래 걸려도 회수되지 않는다. */
const withToolLock = (id, fn) => withDirLock(join(toolsDir(), `.update-${id}.lockd`), fn, { staleMs: 60_000, refreshMs: 10_000, timeoutMs: 3000 })
  .catch((e) => { throw e?.code === 'ELOCKTIMEOUT' ? fail('busy', '다른 Argo가 업데이트하고 있습니다') : e; });

/* ── 작업(버튼 한 번 = 작업 하나) ── */
const jobs = (globalThis.__argoToolJobs ??= {});
/** 업데이트 실행 — 끝까지 기다린다(argo 명령·시험). 화면은 startToolUpdate로 시작하고 상태를 되묻는다. */
export async function updateTool(id, deps = {}) {
  if (!TOOL_IDS.includes(id)) throw fail('unknown_tool', `업데이트할 수 없는 러너: ${id}`);
  if (jobs[id]?.state === 'running') throw fail('busy', '이미 업데이트하고 있습니다');
  const job = (jobs[id] = { state: 'running', stage: 'prepare', at: Date.now() });
  const onStage = (s) => { job.stage = s; deps.onStage?.(s); };
  try {
    const from = await current(id);
    job.from = from.version;
    await mkdir(toolsDir(), { recursive: true });
    // 앱·상주·argo 명령이 같은 폴더를 쓴다 — 한 번에 하나만. 심박이 있어 오래 걸려도 회수되지 않는다
    await withToolLock(id, async () => {
      if (id === 'antigravity') { await updateAgy({ onStage }); return; }
      const rel = deps.release ?? await latest(id, { force: true });
      if (!from.key) throw fail('no_builtin', '앱에 든 실행기를 찾지 못했습니다');
      if (cmpTool(rel.key, from.key) <= 0) return; // 이미 최신
      await install(id, rel, { ...deps, onStage });
      const sdk = id === 'claude' ? (await builtinClaude())?.version : null;
      await writeActive(id, { version: rel.key, at: new Date().toISOString(), ...(sdk ? { sdks: [sdk] } : {}) });
      // 물러난 지 7일이 지난, 이 기능이 받은 버전만 치운다(한 판 약 330MB) — 가장 긴 턴(장시간 작업 6시간)보다 훨씬 뒤다. 이 앱의 핀 폴더는 건드리지 않는다
      for (const v of await takeRetired(id, RETIRE_MS)) if (v !== CODEX_PIN) await rm(id === 'claude' ? claudeToolDir(v) : codexToolDirFor(homedir(), v), { recursive: true, force: true }).catch(() => {});
    });
    invalidateDetectCache();
    job.to = (await current(id)).version;
    Object.assign(job, { state: 'done', changed: job.to !== job.from, at: Date.now() });
    return { from: job.from, to: job.to, changed: job.changed };
  } catch (e) {
    Object.assign(job, { state: 'failed', error: e?.code && /^[a-z_]+$/.test(e.code) ? e.code : 'failed', detail: String(e?.message ?? e).slice(0, 240), at: Date.now() });
    throw e;
  }
}
/** 시작만 하고 돌아온다 — 결과는 toolStatus의 job. after = 성공 뒤 할 일(새 모델 목록 받기). */
export function startToolUpdate(id, { after = null } = {}) {
  if (!TOOL_IDS.includes(id)) throw fail('unknown_tool', `업데이트할 수 없는 러너: ${id}`);
  if (jobs[id]?.state === 'running') return;
  updateTool(id).then(
    () => Promise.resolve(after?.()).catch((e) => console.warn(`[argo] ${id} 실행기는 업데이트됨, 모델 목록 확인 실패: ${e?.message ?? e}`)),
    (e) => console.warn(`[argo] ${id} 실행기 업데이트 실패(지금 버전 유지): ${e?.message ?? e}`),
  );
}
/** 앱이 확인한 기본 버전으로 되돌린다(claude·codex). 받은 파일은 남는다 — 도는 턴이 쓸 수 있다. */
export async function resetTool(id) {
  if (id !== 'claude' && id !== 'codex') throw fail('unknown_tool', '되돌릴 수 없는 러너입니다');
  if (jobs[id]?.state === 'running') throw fail('busy', '업데이트하는 중입니다');
  await withToolLock(id, () => writeActive(id, null));
  delete jobs[id];
  invalidateDetectCache();
}
/** 화면·argo 명령용 상태. 벤더에 닿지 못하면 latest=null(확인 불가 — 최신이라고 말하지 않는다). */
export async function toolStatus(id, { force = false } = {}) {
  const [cur, rel] = await Promise.all([current(id), id === 'antigravity' ? null : latest(id, { force }).catch(() => null)]);
  const base = id === 'claude' ? (await builtinClaude())?.version : id === 'codex' ? CODEX_PIN : null;
  return {
    id, version: cur.version, custom: cur.custom, latest: rel?.version ?? null,
    hasUpdate: !!(rel && cur.key && cmpTool(rel.key, cur.key) > 0),
    selfManaged: id === 'antigravity', // 최신 버전을 미리 알 수 없다 — 누르면 벤더 업데이트를 실행한다
    canUpdate: id === 'antigravity' ? !!cur.version : !!base,
    job: jobs[id] ? { ...jobs[id] } : null,
  };
}
