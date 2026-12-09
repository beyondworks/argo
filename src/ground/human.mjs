// 그라운드 — 사람 원문 기록(독립 검수 높음-2·중간-4, 2026-12-09). 「확정」 층은 사람이 직접 한 말만이어야 한다.
// 일지의 「지시:」 줄이나 머리말 source: human_original은 글 모양일 뿐이라 크루가 같은 모양을 쓰면 확정으로 둔갑한다
// (위임·루틴 턴도 지시 줄을 남기고, 답 본문·노트에 같은 줄을 넣을 수 있다). 그래서 서버가 사람 원문을 쓰는 순간에
// 그 글의 해시를 회사 금고 ground/human.<기기>.jsonl에 적고, 층 판정은 이 기록과 맞는 글만 확정으로 본다.
// ground/는 권한 게이트의 금고 폴더라 크루가 기록을 만들 수 없다. 기기마다 자기 파일에만 덧붙인다(동기화 충돌 사본 없음).
// 기록이 없는 옛 일지·노트는 경로 층(일지 = 원자료, 노트 = 후보)으로 내려간다 — 확인할 수 없는 것을 확정이라 하지 않는다.
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { getDeviceId } from '../workspace.mjs';
import { deviceSlug } from '../ledger.mjs';
import { groundDir } from './paths.mjs';
import { norm } from './core.mjs';

const FILE_RE = /^human\.([a-z0-9-]{1,64})\.jsonl$/;

/** 글 해시(순수) — 공백 정리·NFC·소문자 뒤 sha256 앞 32자. */
export const textHash = (text) => createHash('sha256').update(norm(String(text ?? '')).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 32);
const key = (rel, h) => `${String(rel).replace(/\\/g, '/')}\u0000${h}`;

/** 사람 원문 한 건 기록 — rel은 vault 기준 경로, text는 그 파일에서 다시 찾을 글(일지 지시 줄의 본문 또는 노트 본문). */
/** kind: 'line'(일지 지시 줄 — 그 파일에 쌓인다) · 'doc'(노트 본문 — 경로마다 마지막 판만 인정, 재검수 낮음-4: 사용자가 고쳐 버린 옛 판으로 되돌려도 확정이 아니다). */
export async function recordHuman(wsId, rel, text, kind = 'line') {
  if (!String(text ?? '').trim()) return;
  const dev = deviceSlug(await getDeviceId().catch(() => 'device'));
  const dir = groundDir(wsId);
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, `human.${dev}.jsonl`), `${JSON.stringify({ at: Date.now(), rel: String(rel).replace(/\\/g, '/'), h: textHash(text), ...(kind === 'doc' ? { k: 'doc' } : {}) })}\n`, { mode: 0o600 });
}

/** 기록 전부 → 판정 함수. has(rel, text) = 그 파일의 그 글이 사람 원문으로 기록됐는가. */
export async function loadHuman(wsId) {
  const dir = groundDir(wsId);
  const names = await readdir(dir).then((n) => n.filter((x) => FILE_RE.test(x)), () => []);
  const set = new Set();
  const docLast = new Map(); // rel → { at, h } — 노트 본문은 마지막 판만
  for (const n of names) {
    for (const l of (await readFile(join(dir, n), 'utf8').catch(() => '')).split('\n')) {
      if (!l.trim()) continue;
      try {
        const r = JSON.parse(l);
        if (typeof r?.rel !== 'string' || typeof r?.h !== 'string') continue;
        if (r.k === 'doc') { const cur = docLast.get(r.rel); if (!cur || (r.at ?? 0) >= cur.at) docLast.set(r.rel, { at: r.at ?? 0, h: r.h }); }
        else set.add(key(r.rel, r.h));
      } catch { /* 반쯤 쓴 줄 */ }
    }
  }
  const relNorm = (rel) => String(rel).replace(/\\/g, '/');
  return {
    has: (rel, text) => set.has(key(rel, textHash(text))), // 일지 지시 줄
    hasHash: (rel, h) => docLast.get(relNorm(rel))?.h === h, // 노트 본문(마지막 판)
    size: set.size + docLast.size,
  };
}
