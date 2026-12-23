// 앱 업데이트 없이 따로 받은 실행기(CLI) 표지 — ~/.argo/tools/active-cli.json. 쓰는 쪽은 tool-update.mjs, 읽는 쪽은 codex.mjs(턴)·tool-update.mjs.
// 표지가 없으면(기본) 모든 경로가 종전과 같다: codex는 앱이 고정한 핀, Claude는 앱에 든 실행 파일.
// 경로는 저장하지 않고 버전에서 만든다 — 표지 파일이 임의의 실행 파일을 가리키지 못하게.
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { exists } from './shared.mjs';
import { writeJsonAtomic } from '../jsonstore.mjs';
import { withFileLock } from '../mutex.mjs';

export const toolsDir = () => join(homedir(), '.argo', 'tools');
const activeFile = () => join(toolsDir(), 'active-cli.json');
const VERSION_RE = /^(?:rust-v)?\d+\.\d+\.\d+$/;
const nums = (v) => String(v ?? '').replace(/^rust-v/, '').split('.').map(Number);
/** 버전 비교(순수) — 'rust-v0.159.3'과 '0.159.3'을 같게 본다. 읽을 수 없는 값은 가장 낮다. */
export function cmpTool(a, b) {
  const ok = (v) => VERSION_RE.test(String(v ?? ''));
  if (!ok(a) || !ok(b)) return (ok(a) ? 1 : 0) - (ok(b) ? 1 : 0);
  const x = nums(a), y = nums(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

const readAll = async () => {
  try { const j = JSON.parse(await readFile(activeFile(), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
};
/** 한 실행기의 표지 | null. version은 형식이 맞을 때만 — 그 밖의 값은 없는 것으로 친다. */
export async function readActive(id) {
  const e = (await readAll())[id];
  return e && typeof e === 'object' && VERSION_RE.test(String(e.version ?? '')) ? e : null;
}
/** 표지 쓰기·지우기(entry=null). 상주·앱·CLI가 같은 파일을 쓰므로 파일 잠금 안에서 읽고 고친다. entry가 함수면 잠금 안의 최신 값을 받아 새 값을
    돌려준다(undefined = 그대로 둔다). 물러난 버전은 retired에 시각과 함께 남긴다 — 폴더는 한참 뒤에만 치운다(도는 턴이 쓸 수 있다). */
export async function writeActive(id, entry) {
  await mkdir(toolsDir(), { recursive: true });
  return withFileLock(activeFile(), async () => {
    const all = await readAll();
    const before = all[id] ?? null;
    const next = typeof entry === 'function' ? entry(before) : entry;
    if (next === undefined) return;
    if (next) all[id] = next; else delete all[id];
    if (before && VERSION_RE.test(String(before.version ?? '')) && before.version !== next?.version) {
      const r = (all.retired ??= {});
      (r[id] ??= {})[before.version] = Date.now();
    }
    if (next && all.retired?.[id]) delete all.retired[id][next.version];
    await writeJsonAtomic(activeFile(), all);
  });
}

/** 물러난 지 ms가 지난 버전들을 꺼낸다(목록에서도 뺀다). */
export async function takeRetired(id, ms) {
  const out = [];
  await withFileLock(activeFile(), async () => {
    const all = await readAll();
    for (const [v, at] of Object.entries(all.retired?.[id] ?? {})) if (VERSION_RE.test(v) && Date.now() - Number(at) > ms) { out.push(v); delete all.retired[id][v]; }
    if (out.length) await writeJsonAtomic(activeFile(), all);
  });
  return out;
}

export const claudeToolDir = (version) => join(toolsDir(), `claude-cli-${version}`);
export const claudeToolBin = (version) => join(claudeToolDir(version), process.platform === 'win32' ? 'claude.exe' : 'claude');

/** 따로 받은 codex를 쓸 차례면 { version, dir } | null. 앱의 핀이 같거나 더 새로우면(앱 업데이트 뒤) 핀이 이긴다. */
export async function activeCodex(pin, dirFor) {
  const e = await readActive('codex');
  if (!e || !/^rust-v/.test(e.version) || cmpTool(e.version, pin) <= 0) return null;
  const dir = dirFor(homedir(), e.version);
  const ok = await exists(join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex'));
  return ok ? { version: e.version, dir } : null;
}
