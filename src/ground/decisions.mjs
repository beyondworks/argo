// 그라운드 S3 — 결정 대기열·변경 장부. 원본: ~/Tools/vault-ontology vault_onto/gate.py(대기열 gate-queue.jsonl·장부 change-ledger.jsonl,
// approve·reject·revert, 되돌리기는 지우지 않고 상태만 바꾼다) + 그라운드 MCP ground_propose(크루 글은 그대로 확정하지 않는다).
//
// 흐름: 에이전트가 ground_propose로 후보를 올린다(append-only) → 사용자가 화면에서 승인·반려 → 승인하면 사용자 프로필 그 절에 한 줄,
//       장부에 한 줄. 새 결정이 replaces로 옛 결정을 가리키면 옛 결정은 superseded(파생 — 저장하지 않는다. 새 결정을 되돌리면 옛 결정이 돌아온다).
//
// 저장: 회사 폴더 ground/queue.<기기>.jsonl·ground/ledger.<기기>.jsonl — 기기마다 자기 파일에만 덧붙인다.
//   두 기기가 같은 파일을 고치지 않으므로 동기화 충돌 사본이 생기지 않는다(ledger.mjs 원장 조각과 같은 원리). 읽기는 모든 기기 파일을 합친다.
//   ground/는 권한 게이트의 회사 금고 폴더다 — 크루가 파일을 직접 써서 승인을 위조하지 못한다(정당한 길은 ground_propose 도구와 사용자 화면뿐).
// 상태 계산(fold)은 순수 함수다: 줄을 (at, 기기, 파일 안 순서)로 정렬해 차례로 적용하고, 지금 상태에서 허용되지 않는 동작은 건너뛴다.
//   두 기기가 같은 후보를 동시에 승인해도 먼저 온 한 줄만 효력이 있고 결과는 어느 기기에서 계산해도 같다.
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths, getDeviceId } from '../workspace.mjs';
import { deviceSlug } from '../ledger.mjs';
import { withLock } from '../mutex.mjs';
import { codedError } from '../coded-error.mjs';
import { readFile as readText } from 'node:fs/promises';
import { writeBossProfile, BOSS_SECTIONS, BOSS_PROFILE_REL } from '../memory.mjs';
import { writeFileAtomic } from '../jsonstore.mjs';

export const DECISION_STATUSES = Object.freeze(['pending', 'confirmed', 'rejected', 'reverted', 'superseded']);
export const WHAT_MAX = 300;
export const REASON_MAX = 300;
const ID_RE = /^gd_[a-z0-9]{8,32}$/;
const TOPIC_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u;
const FILE_RE = /^(queue|ledger)\.([a-z0-9-]{1,64})\.jsonl$/;

import { groundDir } from './paths.mjs';
export { groundDir };

const MSG = {
  ground_bad_request: '요청 형식이 올바르지 않습니다',
  ground_decision_not_found: '결정을 찾을 수 없습니다',
  ground_decision_state: '지금 상태에서는 할 수 없는 동작입니다',
  ground_what_invalid: `결정 문장은 1~${WHAT_MAX}자여야 합니다`,
  ground_section_invalid: `절은 ${BOSS_SECTIONS.join('·')} 가운데 하나여야 합니다`,
};
const fail = (code) => codedError(code, MSG[code]);

const cleanWhat = (s) => {
  if (typeof s !== 'string') throw fail('ground_what_invalid');
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t || t.length > WHAT_MAX) throw fail('ground_what_invalid');
  return t;
};

/** 줄 전부 → 결정별 상태(순수). lines: [{ file, idx, row }] — file은 'queue.<기기>.jsonl' 같은 이름(정렬 동률 깨기). */
export function foldDecisions(lines) {
  const sorted = [...lines].sort((a, b) => (a.row.at - b.row.at) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.idx - b.idx));
  const by = new Map();
  for (const { row } of sorted) {
    if (row.t === 'propose') {
      if (by.has(row.id)) continue; // 같은 id 두 번(복사된 줄) — 처음 것만
      by.set(row.id, {
        id: row.id, section: row.section, what: row.what, by: { slug: row.by }, at: row.at, status: 'pending',
        source: row.source ?? null, ...(row.topic ? { topic: row.topic } : {}), ...(row.replaces ? { replaces: row.replaces } : {}),
      });
      continue;
    }
    const d = by.get(row.id);
    if (!d) continue; // 아직 모르는 후보(다른 기기 대기열이 늦게 옴) — 건너뛴다. 받은 뒤 다시 계산하면 순서대로 들어간다
    const ok = { approve: ['pending', 'reverted'], reject: ['pending'], revert: ['confirmed'] }[row.t];
    if (!ok || !ok.includes(d.status)) continue;
    if (row.t === 'approve') { d.status = 'confirmed'; if (row.what) d.what = row.what; d.inserted = row.inserted === true; } // inserted = 이 승인이 프로필에 줄을 새로 넣었나(되돌릴 때 그 줄만 뺀다)
    else if (row.t === 'reject') d.status = 'rejected';
    else d.status = 'reverted';
    d.decidedAt = row.at;
    if (row.reason) d.reason = row.reason; else delete d.reason;
  }
  // 대체(파생): 장부상 확정인 결정 Y가 replaces로 가리키는 장부상 확정 결정 X는 superseded. 장부상 확정 집합을 먼저 정한 뒤 판정해
  // 사슬(C→B→A)이 시각·처리 순서와 무관하게 같은 결과가 된다(독립 검수 낮음-8: 기기 시계가 어긋나면 한 번 돌기로는 A가 확정으로 남았다).
  const ledgerOn = new Set([...by.values()].filter((d) => d.status === 'confirmed').map((d) => d.id));
  for (const d of by.values()) {
    if (!ledgerOn.has(d.id) || !d.replaces || d.replaces === d.id || !ledgerOn.has(d.replaces)) continue;
    const old = by.get(d.replaces);
    old.status = 'superseded';
    if (!old.supersededBy || by.get(old.supersededBy).at < d.at) old.supersededBy = d.id;
  }
  return [...by.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
}

async function readAll(wsId) {
  const dir = groundDir(wsId);
  const names = await readdir(dir).then((n) => n.filter((x) => FILE_RE.test(x)).sort(), () => []);
  const lines = [];
  for (const file of names) {
    const text = await readFile(join(dir, file), 'utf8').catch(() => '');
    text.split('\n').forEach((l, idx) => {
      if (!l.trim()) return;
      try {
        const row = JSON.parse(l);
        if (row && typeof row === 'object' && typeof row.id === 'string' && Number.isFinite(row.at) && typeof row.t === 'string') lines.push({ file, idx, row });
      } catch { /* 반쯤 쓴 줄(동기화 도중) — 건너뛴다 */ }
    });
  }
  return lines;
}

async function append(wsId, kind, row) {
  const dev = deviceSlug(await getDeviceId().catch(() => 'device'));
  const dir = groundDir(wsId);
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, `${kind}.${dev}.jsonl`), `${JSON.stringify(row)}\n`, { mode: 0o600 });
}

export async function listDecisions(wsId, { status = 'pending' } = {}) {
  const all = foldDecisions(await readAll(wsId));
  const counts = Object.fromEntries(DECISION_STATUSES.map((s) => [s, 0]));
  for (const d of all) counts[d.status] += 1;
  return { items: status === 'all' ? all : all.filter((d) => d.status === status), counts };
}

/** 후보 올리기(에이전트 도구 ground_propose). source = { rel, line, quote, said_at } — 사람 원문 위치(없어도 된다). */
export async function proposeDecision(wsId, { slug, section, what, topic, replaces, source } = {}, { now = Date.now() } = {}) {
  if (!BOSS_SECTIONS.includes(section)) throw fail('ground_section_invalid');
  const w = cleanWhat(what);
  if (topic != null && topic !== '' && (typeof topic !== 'string' || !TOPIC_RE.test(topic.trim()))) throw fail('ground_bad_request');
  if (replaces != null && replaces !== '' && (typeof replaces !== 'string' || !ID_RE.test(replaces))) throw fail('ground_bad_request');
  let src = null;
  if (source && typeof source === 'object') {
    const rel = typeof source.rel === 'string' ? source.rel.replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 300) : '';
    if (rel && !rel.split('/').includes('..')) {
      src = { rel, line: Number.isInteger(source.line) && source.line > 0 ? source.line : null,
        quote: typeof source.quote === 'string' ? source.quote.slice(0, 500) : '', said_at: Number.isFinite(source.said_at) ? source.said_at : null };
    }
  }
  return withLock(`ground:${wsId}`, async () => {
    const all = foldDecisions(await readAll(wsId));
    // 같은 절·같은 문장의 후보가 이미 대기 중이거나 확정이면 새로 쌓지 않는다(같은 말을 턴마다 다시 올리는 반복 방지)
    const dup = all.find((d) => d.section === section && d.what === w && (d.status === 'pending' || d.status === 'confirmed'));
    if (dup) return { item: dup, duplicate: true };
    if (replaces && !all.some((d) => d.id === replaces)) throw fail('ground_decision_not_found');
    const row = { t: 'propose', id: `gd_${randomUUID().replace(/-/g, '').slice(0, 20)}`, at: now, by: String(slug ?? '').slice(0, 64), section, what: w,
      ...(topic ? { topic: topic.trim() } : {}), ...(replaces ? { replaces } : {}), ...(src ? { source: src } : {}) };
    await append(wsId, 'queue', row);
    return { item: foldDecisions([{ file: 'x', idx: 0, row }])[0], duplicate: false };
  });
}

// ── 사용자 프로필 줄 편집(독립 검수 높음-3) — 파일 전체를 다시 쓰지 않는다. 승인은 그 절에 줄 하나를 덧붙이고, 되돌리기·대체는
//    그 승인이 넣은 줄 하나만 뺀다. 사용자가 손으로 쓴 줄·문단·다른 절·하위 항목은 그대로 둔다.
const bullet = (l) => l.replace(/^\s*[-*]\s+/, '').trim();
function sectionRange(lines, section) {
  const h = lines.findIndex((l) => l.trim() === `## ${section}`);
  if (h < 0) return null;
  let e = h + 1;
  while (e < lines.length && !/^##\s/.test(lines[e])) e++;
  return [h, e];
}
/** 그 절에 같은 글의 줄이 있나(순수). */
export function profileHas(md, section, text) {
  const lines = String(md).split('\n'); const r = sectionRange(lines, section);
  return !!r && lines.slice(r[0] + 1, r[1]).some((l) => /^\s*[-*]\s+/.test(l) && bullet(l) === text);
}
/** 그 절 끝에 「- text」 한 줄(순수). 절이 없으면 파일 끝에 절을 만든다. 「(아직 없음)」 자리표시는 바꾼다. */
export function profileInsert(md, section, text) {
  const lines = String(md).replace(/\n+$/, '').split('\n'); const r = sectionRange(lines, section);
  if (!r) return `${lines.join('\n')}\n\n## ${section}\n- ${text}\n`;
  const body = lines.slice(r[0] + 1, r[1]);
  const ph = body.findIndex((l) => l.trim() === '(아직 없음)'); // 정확히 이 자리표시만 — 괄호로 감싼 사용자 줄은 바꾸지 않는다(재검수 중간-3a)
  if (ph >= 0 && body.every((l, i) => i === ph || !l.trim())) { lines[r[0] + 1 + ph] = `- ${text}`; return `${lines.join('\n')}\n`; }
  let last = r[1] - 1; while (last > r[0] && !lines[last].trim()) last--;
  lines.splice(last + 1, 0, `- ${text}`);
  return `${lines.join('\n')}\n`;
}
/** 그 절에서 같은 글의 줄 하나를 뺀다(순수). 절이 비면 「(아직 없음)」. */
export function profileRemove(md, section, text) {
  const lines = String(md).replace(/\n+$/, '').split('\n'); const r = sectionRange(lines, section);
  if (!r) return `${lines.join('\n')}\n`;
  const i = lines.slice(r[0] + 1, r[1]).findIndex((l) => /^\s*[-*]\s+/.test(l) && bullet(l) === text);
  if (i < 0) return `${lines.join('\n')}\n`;
  lines.splice(r[0] + 1 + i, 1);
  const r2 = sectionRange(lines, section);
  if (!lines.slice(r2[0] + 1, r2[1]).some((l) => l.trim())) lines.splice(r2[0] + 1, 0, '(아직 없음)');
  return `${lines.join('\n')}\n`;
}

const profileFile = (wsId) => join(paths(wsId).vault, ...BOSS_PROFILE_REL.split('/'));
async function readProfile(wsId) {
  try { return await readText(profileFile(wsId), 'utf8'); }
  catch (e) {
    if (e?.code !== 'ENOENT') throw e; // 권한·잠김 같은 읽기 오류에 빈 틀로 덮으면 사용자 줄을 잃는다(재검수 중간-3b) — 그대로 실패
    await writeBossProfile(wsId, []); return readText(profileFile(wsId), 'utf8'); // 아직 없으면 기본 틀(세 절)부터
  }
}

/** 상태가 바뀐 결정의 프로필 줄만 고친다 — 확정이 아니게 된 결정은 그 승인이 넣은 줄만 빼고, 확정이 된 결정은 넣은 줄을 다시 넣는다. */
async function syncProfile(wsId, before, after) {
  const was = new Map(before.map((d) => [d.id, d]));
  let md = await readProfile(wsId);
  const orig = md;
  for (const d of after) {
    const b = was.get(d.id);
    const wasOn = b?.status === 'confirmed', isOn = d.status === 'confirmed';
    if (wasOn && !isOn && b.inserted) md = profileRemove(md, b.section, b.what);
    if (!wasOn && isOn && d.inserted && !profileHas(md, d.section, d.what)) md = profileInsert(md, d.section, d.what);
  }
  if (md !== orig) await writeFileAtomic(profileFile(wsId), md);
}

/** 사용자 화면의 승인·반려·되돌리기. op: approve(what로 고쳐 확정 가능) · reject · revert. */
export async function decide(wsId, { op, id, what, reason } = {}, { now = Date.now() } = {}) {
  if (!['approve', 'reject', 'revert'].includes(op)) throw fail('ground_bad_request');
  if (typeof id !== 'string' || !ID_RE.test(id)) throw fail('ground_decision_not_found');
  const w = what != null && what !== '' ? cleanWhat(what) : null;
  const r = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, REASON_MAX) : '';
  return withLock(`ground:${wsId}`, async () => {
    const lines = await readAll(wsId);
    const before = foldDecisions(lines);
    const d = before.find((x) => x.id === id);
    if (!d) throw fail('ground_decision_not_found');
    const allowed = { approve: ['pending', 'reverted'], reject: ['pending'], revert: ['confirmed'] }[op];
    if (!allowed.includes(d.status)) throw fail('ground_decision_state');
    // 같은 ms 안에 앞 줄보다 늦게 정렬되도록 at은 이 결정의 마지막 줄 시각보다 크게 둔다
    const last = Math.max(d.at, d.decidedAt ?? 0);
    // 승인이면 그 줄이 이미 프로필에 있는지 본다(사용자가 손으로 쓴 같은 줄) — 있으면 넣지 않고(inserted:false) 되돌려도 빼지 않는다
    const inserted = op === 'approve' ? !profileHas(await readProfile(wsId), d.section, w ?? d.what) : undefined;
    const row = { t: op, id, at: Math.max(now, last + 1), ...(w && op === 'approve' ? { what: w } : {}), ...(r ? { reason: r } : {}), ...(op === 'approve' ? { inserted } : {}) };
    await append(wsId, 'ledger', row);
    const after = foldDecisions([...lines, { file: '~', idx: 0, row }]);
    await syncProfile(wsId, before, after);
    return after.find((x) => x.id === id);
  });
}
