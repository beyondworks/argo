// 새 모델 발견 — 연결된 CLI 러너(Claude·Codex·Antigravity)에게 "이 계정에서 쓸 수 있는 모델"을 물어 목록에 더한다(found-models.mjs).
// 모델 호출이 아니라 목록 조회라 토큰·비용이 들지 않는다(실측 2026-12-22: claude 초기화 왕복 0.6~2.5초, `codex debug models`, `agy models`).
//
// 규모: 기기 1대 × 연결된 CLI 러너(최대 4) × 회사마다 12시간에 한 번, 그것도 러너 목록 화면(/api/runners)이 열릴 때만. Argo 서버·DB 호출 0.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec, scrubServerSecrets } from './shared.mjs';
import { codexHome, codexCmd, importCodexAuth, recoverCodexAuth, writeCodexTurnConfig } from './codex.mjs';
import { runnerCredEnv, sdkEnvFor } from './creds.mjs';
import { claudeSupportedModels } from './claude-contract.mjs';
import { claudeCliOption } from './tool-update.mjs';
import { effectiveModels, isKnownModel, resolveTurnModel } from './catalog-remote.mjs';
import { claudeFamily, dropCount, foundEntry, loadFoundModels, saveFoundModels } from './found-models.mjs';

export const DISCOVER_RUNNERS = Object.freeze(['claude', 'claude-api', 'codex', 'antigravity']);
export const DISCOVER_EVERY_MS = 12 * 60 * 60_000;
const RETRY_MS = 30 * 60_000; // 실패(오프라인·미로그인) 뒤 자동 재시도 간격

/** `codex debug models` JSON → 목록(순수). 벤더가 숨긴 것(hide)은 old — 선택지에는 넣지 않되 "있는 모델"로는 친다. */
export function parseCodexModels(stdout) {
  const j = JSON.parse(String(stdout));
  // priority = 벤더가 정한 순서(작을수록 먼저) — 첫 항목이 '자동' 턴의 대체 모델이 된다(goneModelReplacement)
  return (j.models ?? []).toSorted((a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9)).map((m) => ({
    id: m.slug, label: String(m.display_name || m.slug).replace(/(GPT-[\d.]+)-/i, '$1 '), ctx: m.context_window,
    efforts: (m.supported_reasoning_levels ?? []).map((e) => e?.effort ?? e).filter((e) => typeof e === 'string'),
    ...(m.visibility === 'list' ? {} : { old: true }),
  }));
}
/** `agy models` 출력(id<TAB>이름) → 목록(순수). */
export const parseAgyModels = (stdout) => String(stdout).split('\n').flatMap((l) => {
  const m = /^([a-z0-9][a-z0-9.-]*)\t+(.+)$/i.exec(l.trimEnd());
  return m ? [{ id: m[1], label: m[2].trim() }] : [];
});
/** SDK supportedModels() → 목록(순수). 이름은 id에서 만든다 — CLI 표시 이름은 'Default (recommended)' 같은 것이 섞인다. */
export function parseClaudeModels(list) {
  return (list ?? []).flatMap((m) => {
    const id = String(m.resolvedModel || m.value || '');
    const f = claudeFamily(id);
    if (!f) return [];
    return [{ id, label: `${f.family[0].toUpperCase()}${f.family.slice(1)} ${f.v[0]}${f.v[1] ? `.${f.v[1]}` : ''}`, ...(m.overflow || !m.description ? { old: true } : {}) }];
  });
}

async function askCodex(ws) {
  const dir = await mkdtemp(join(tmpdir(), 'argo-codex-models-'));
  let auth = null;
  try {
    // 턴(externalExec)과 같은 격리 — 사용자 ~/.codex 설정(다른 벤더 프록시 등)이 목록에 섞이지 않게 자격만 빌린다
    const cred = await runnerCredEnv(ws, 'codex');
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true, mode: 0o700 });
    auth = await importCodexAuth(cred?.home ? cred.home : await codexHome(), home);
    if (auth.mode === 'none') throw new Error('codex 로그인 없음'); // 로그인 없이 받은 목록은 이 계정 것이 아니다
    await writeCodexTurnConfig(home, null);
    const cmd = await codexCmd();
    const { stdout } = await exec(cmd.file, [...cmd.args, 'debug', 'models'], { cwd: dir, timeout: 45_000, maxBuffer: 32e6, env: { ...scrubServerSecrets(process.env, 'codex'), ...(cred?.env ?? {}), CODEX_HOME: home } });
    return parseCodexModels(stdout);
  } finally {
    await recoverCodexAuth(auth).catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
async function askAgy() {
  const { agyCmd } = await import('../runners.mjs'); // 늦은 import — facade가 이 폴더를 재수출한다(순환 방지)
  const cmd = await agyCmd();
  const { stdout } = await exec(cmd.file, [...cmd.args, 'models'], { cwd: tmpdir(), timeout: 45_000, maxBuffer: 4e6, env: scrubServerSecrets(process.env, 'antigravity') });
  return parseAgyModels(stdout);
}
async function askClaude(ws, runner) {
  const opt = await claudeCliOption(runner);
  return parseClaudeModels(await claudeSupportedModels({ bin: opt.pathToClaudeCodeExecutable ?? null, env: await sdkEnvFor(ws, runner) }));
}
const ASK = { claude: askClaude, 'claude-api': askClaude, codex: askCodex, antigravity: askAgy };

const inflight = (globalThis.__argoModelAsk ??= new Map());
const failedAt = (globalThis.__argoModelAskFail ??= new Map());
/** 지금 묻는다 — 성공하면 저장하고 목록을, 실패하면 던진다. 같은 회사·러너의 동시 요청은 하나로 합친다. */
export function refreshModels(ws, runner, { ask = ASK[runner] } = {}) {
  if (!ask) return Promise.reject(new Error(`모델 목록을 물어볼 수 없는 러너: ${runner}`));
  const key = `${ws}\n${runner}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const gen = dropCount(runner, ws);
    const models = await ask(ws, runner);
    if (dropCount(runner, ws) !== gen) throw new Error('묻는 사이 연결이 바뀌었습니다'); // 옛 계정의 목록 — 버린다
    if (!models.length) throw new Error('CLI가 빈 모델 목록을 돌려줬습니다');
    await saveFoundModels(runner, ws, { at: Date.now(), models });
    failedAt.delete(key);
    return models;
  })().catch((e) => { failedAt.set(key, Date.now()); throw e; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
/** 화면이 열릴 때 — 오래된 목록만 뒤에서 새로 받는다(기다리지 않는다). connected = 이 회사에 연결된 러너 id들. */
export async function refreshStaleModels(ws, connected, { now = Date.now(), ask } = {}) {
  if (process.env.ARGO_MODEL_CATALOG === 'off' || process.env.ARGO_TENANT_OWNER) return [];
  await loadFoundModels();
  const due = DISCOVER_RUNNERS.filter((r) => connected.includes(r)
    && now - (foundEntry(r, ws)?.at ?? 0) > DISCOVER_EVERY_MS && now - (failedAt.get(`${ws}\n${r}`) ?? 0) > RETRY_MS);
  for (const r of due) refreshModels(ws, r, ask ? { ask } : {}).catch((e) => console.warn(`[argo] ${r} 모델 목록 확인 실패(코드 목록으로 계속): ${String(e?.message ?? e).slice(0, 160)}`));
  return due;
}

/** 벤더가 "그 모델은 없다(또는 이 계정에 없다)"고 거절한 원문 — 실측 2026-12-22: codex model_not_found, claude "issue with the selected model", agy "not recognized as a known model". */
export const MODEL_GONE_RE = /model_not_found|not supported when using codex with a chatgpt account|issue with the selected model|not recognized as a known model|model\W.{0,80}\bdoes not exist/i;

const bareId = (id) => String(id ?? '').trim().replace(/\[1m\]$/, '');
/** 모델 id → 계열·버전(순수, 벤더 공통) — 숫자 칸이 버전, 나머지가 계열: gpt-6.1-sol → gpt-sol [6,1], claude-opus-5-6[1m] → claude-opus [5,6],
    gemini-4-carbon-high → gemini-carbon-high [4](사고 수준까지 같은 계열로 본다). 날짜 접미(-20251001)는 뗀다. */
export function modelFamily(id) {
  const parts = bareId(id).replace(/-\d{8}$/, '').split('-');
  const v = parts.filter((x) => /^\d+(\.\d+)*$/.test(x)).flatMap((x) => x.split('.').map(Number));
  return { family: parts.filter((x) => !/^\d+(\.\d+)*$/.test(x)).join('-'), v };
}
const cmpV = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; } return 0; };
/** 사라진 모델의 대체(순수) — **같은 계열의 더 새 버전**(벤더가 숨긴 것 제외)만. 목록에 아직 있거나(다른 원인) 같은 계열 새 버전이 없으면 null —
    다른 계열로 말없이 바꾸지 않는다(그때는 벤더 오류와 '모델을 바꾸세요' 안내가 그대로 나간다). */
export function replacementModel(model, list) {
  if (!list?.length || list.some((m) => bareId(m.id) === bareId(model))) return null;
  const want = modelFamily(model);
  const best = list.filter((m) => !m.old && modelFamily(m.id).family === want.family && cmpV(modelFamily(m.id).v, want.v) > 0)
    .sort((a, b) => cmpV(modelFamily(b.id).v, modelFamily(a.id).v))[0];
  return best ? bareId(best.id) : null;
}
/** 턴이 모델 거절로 실패했을 때의 대체 모델 id | null. 던지지 않는다.
    조건: 벤더가 **이 모델 이름을 들어** 없다고 거절했고, 지금 다시 받은 목록에도 없고, 같은 계열 새 버전이 실제 선택지에 있다.
    (Claude 목록은 주요 모델만 담아 '없음'이 약한 근거다 — 그래서 이름이 든 거절이 주된 근거이고 목록은 대체 모델을 고르는 데 쓴다.)
    auto = 사용자가 고른 모델이 아니라 Argo가 넣은 고정 모델이다(모델 '자동') — 지킬 선택이 없으므로 같은 계열이 없으면 벤더 목록의 첫 모델로 간다.
    signal = 사용자의 정지 — 목록 조회(최대 45초)를 기다리지 않고 바로 null. 조회는 뒤에서 끝나 저장된다. */
export async function goneModelReplacement(ws, runner, model, message, { ask, auto = false, signal = null } = {}) {
  const msg = String(message ?? '');
  const id = bareId(model).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!id || !DISCOVER_RUNNERS.includes(runner) || !MODEL_GONE_RE.test(msg) || !new RegExp(`(?<![\\w.-])${id}(?![\\w-]|\\.\\d)`).test(msg)) return null;
  if (signal?.aborted) return null;
  let onAbort;
  try {
    const stopped = new Promise((r) => { onAbort = () => r(null); signal?.addEventListener('abort', onAbort, { once: true }); });
    const list = await Promise.race([refreshModels(ws, runner, ask ? { ask } : {}), stopped]);
    if (!list) return null;
    const usable = (to) => !!to && effectiveModels(runner, undefined, ws).some((m) => m.id === to);
    const to = replacementModel(model, list);
    if (usable(to)) return to;
    if (!auto || list.some((m) => bareId(m.id) === bareId(model))) return null;
    return list.filter((m) => !m.old).map((m) => bareId(m.id)).find(usable) ?? null;
  } catch { return null; } finally { signal?.removeEventListener('abort', onAbort); }
}
/** 이 기기가 모르는 모델이 지정된 턴 — 목록을 받은 적이 없거나 1시간이 지났을 때만 한 번 물어본다. 아는 모델이면 아무것도 하지 않는다. 던지지 않는다. */
export async function learnModel(ws, runner, model, { ask, waitMs = 10_000 } = {}) {
  if (!model || !DISCOVER_RUNNERS.includes(runner) || process.env.ARGO_MODEL_CATALOG === 'off' || process.env.ARGO_TENANT_OWNER) return;
  if (isKnownModel(runner, model) || resolveTurnModel(runner, { explicit: model, ws }).eff) return;
  const key = `${ws}\n${runner}`;
  if (Date.now() - (foundEntry(runner, ws)?.at ?? 0) < 60 * 60_000 || Date.now() - (failedAt.get(key) ?? 0) < RETRY_MS) return;
  // 턴 시작을 오래 붙잡지 않는다 — 늦으면 이번 턴은 기본 모델(고지 포함)로 가고, 받은 목록은 다음 턴부터 쓴다
  let timer;
  await Promise.race([refreshModels(ws, runner, ask ? { ask } : {}).catch(() => {}), new Promise((r) => { timer = setTimeout(r, waitMs); })]);
  clearTimeout(timer);
}
