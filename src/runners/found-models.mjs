// CLI가 알려 준 모델 목록 보관 — ~/.argo/cache/runner-models.json. 받는 쪽은 model-discovery.mjs, 쓰는 쪽은 catalog-remote.mjs(유효 목록).
// 왜: 새 모델이 나올 때마다 코드 목록(catalog.mjs)을 고쳐 앱을 발행해야 했다. 벤더 CLI가 이 계정에서 쓸 수 있는 모델을 스스로 알려 주므로 그것을 더한다.
// 코드 목록이 정본이고 여기 것은 **더하기만** 한다(빼지 않는다 — 계정·CLI 버전에 따라 목록이 달라, 없다고 단종은 아니다).
import { mkdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '../jsonstore.mjs';
import { withFileLock } from '../mutex.mjs';
import { setFoundEfforts } from '../model-effort.mjs';

export const foundFile = () => join(process.env.ARGO_CACHE_DIR || join(homedir(), '.argo', 'cache'), 'runner-models.json');
let mem = { mtime: 0, runners: {} };

const okId = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,119}$/.test(v); // '/'가 든 id는 받지 않는다(사용자가 CLI에 붙인 다른 벤더 모델)
/** 저장 모양 정리(순수) — 모양이 틀린 항목은 버린다. */
export function cleanModels(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).flatMap((m) => {
    if (!m || !okId(m.id) || seen.has(m.id)) return [];
    seen.add(m.id);
    const ctx = Number(m.ctx);
    return [{
      id: m.id, label: String(m.label ?? '').trim().slice(0, 80) || m.id, ...(m.old ? { old: true } : {}),
      ...(Array.isArray(m.efforts) && m.efforts.length ? { efforts: m.efforts.map(String).slice(0, 10) } : {}),
      ...(Number.isFinite(ctx) && ctx >= 8000 ? { ctx } : {}),
    }];
  });
}
function applyEfforts() {
  const out = {};
  for (const e of Object.values(mem.runners.codex ?? {})) for (const m of e.models ?? []) if (m.efforts) out[m.id] = m.efforts;
  setFoundEfforts(out);
}

/** 디스크에서 읽어 메모리에 올린다 — 다른 프로세스(앱·상주·argo 명령)가 새로 받았으면 그것도. 던지지 않는다. ARGO_MODEL_CATALOG=off면 읽지 않는다. */
export async function loadFoundModels() {
  if (process.env.ARGO_MODEL_CATALOG === 'off') return;
  try {
    const m = (await stat(foundFile())).mtimeMs;
    if (m === mem.mtime) return;
    const j = JSON.parse(await readFile(foundFile(), 'utf8'));
    const runners = {};
    for (const [r, scopes] of Object.entries(j?.v === 1 && j.runners ? j.runners : {})) {
      runners[r] = Object.fromEntries(Object.entries(scopes ?? {}).map(([ws, e]) => [ws, { at: Number(e?.at) || 0, models: cleanModels(e?.models) }]));
    }
    mem = { mtime: m, runners };
    applyEfforts();
  } catch { /* 없음·손상 — 코드 목록 그대로 */ }
}
/** 한 러너·회사의 목록을 바꿔 쓴다. */
export async function saveFoundModels(runner, ws, entry) {
  await mkdir(dirname(foundFile()), { recursive: true });
  await withFileLock(foundFile(), async () => {
    let j = null; try { j = JSON.parse(await readFile(foundFile(), 'utf8')); } catch { /* 첫 저장 */ }
    if (j?.v !== 1 || !j.runners) j = { v: 1, runners: {} };
    (j.runners[runner] ??= {})[ws] = { at: entry.at, models: cleanModels(entry.models) };
    await writeJsonAtomic(foundFile(), j);
  });
  mem.mtime = 0; await loadFoundModels();
}
/** 연결을 바꾸거나 끊은 회사·러너의 목록을 버린다 — 옛 계정의 모델이 남지 않게(creds.mjs). 던지지 않는다. */
const drops = new Map(); // 회사·러너별 버린 횟수 — 묻는 사이 계정이 바뀌면 옛 응답을 저장하지 않는다(model-discovery refreshModels)
export const dropCount = (runner, ws) => drops.get(`${ws}\n${runner}`) ?? 0;
export async function dropFoundModels(runner, ws) {
  drops.set(`${ws}\n${runner}`, dropCount(runner, ws) + 1);
  try {
    await loadFoundModels();
    if (!foundEntry(runner, ws)) return;
    await withFileLock(foundFile(), async () => {
      const j = JSON.parse(await readFile(foundFile(), 'utf8'));
      if (j?.runners?.[runner]) { delete j.runners[runner][ws]; await writeJsonAtomic(foundFile(), j); }
    });
    mem.mtime = 0; await loadFoundModels();
  } catch { /* 다음 새로고침이 덮는다 */ }
}
export const foundEntry = (runner, ws) => (Object.hasOwn(mem.runners, runner) && Object.hasOwn(mem.runners[runner], ws) ? mem.runners[runner][ws] : null);

/** Claude id의 계열·버전(순수) — 'claude-opus-5-6[1m]' → { family:'opus', v:[5,6] }. 날짜 접미(-20251001)는 뗀다. */
export function claudeFamily(id) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(String(id ?? ''));
  return m ? { family: m[1], v: [Number(m[2]), Number(m[3] ?? 0)] } : null;
}
const newer = (a, b) => a[0] - b[0] || a[1] - b[1];

/** 선택지에 더할 모델(순수) — 코드 목록·폐기 목록(blocked)에 없는 것만.
    Claude CLI는 옛 모델까지 길게 알려 준다. 코드 목록이 일부러 뺀 옛 모델이 되살아나지 않게, 아는 계열은 코드 목록보다 **새 버전**만, 모르는 계열은
    CLI가 주요 모델로 소개한 것(설명이 있고 '더 보기'로 접지 않은 것 — model-discovery가 old로 표시)만 더한다. */
export function modelsToAdd(runner, ws, codeModels, blocked = () => false) {
  // 이 회사·이 자격이 받은 목록만 — 다른 회사 계정(또는 Claude 구독↔API 키)의 모델이 섞이면 고른 뒤 거절된다. 회사를 모르면 더하지 않는다.
  const list = ws ? foundEntry(runner, ws)?.models : null;
  if (!list?.length) return [];
  if (runner === 'claude-api') runner = 'claude'; // 아래 버전 규칙은 같다
  const bare = (id) => (runner === 'claude' ? id.replace(/\[1m\]$/, '') : id);
  const have = new Set((codeModels ?? []).map((m) => bare(m.id)));
  const top = {};
  if (runner === 'claude') for (const m of codeModels ?? []) { const f = claudeFamily(m.id); if (f && (!top[f.family] || newer(f.v, top[f.family]) > 0)) top[f.family] = f.v; }
  const out = [];
  for (const m of list) {
    const id = bare(m.id);
    if (have.has(id) || blocked(id)) continue;
    if (runner !== 'claude' && m.old) continue; // 벤더가 목록에서 숨긴 모델
    if (runner === 'claude') {
      const f = claudeFamily(id);
      if (!f || (top[f.family] ? newer(f.v, top[f.family]) <= 0 : m.old)) continue;
    }
    have.add(id);
    out.push({ id, label: m.label, found: true, ...(m.efforts ? { efforts: m.efforts } : {}), ...(m.ctx ? { ctx: m.ctx } : {}) });
  }
  return out;
}
