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
import { readBossProfile, writeBossProfile, BOSS_SECTIONS } from '../memory.mjs';

export const DECISION_STATUSES = Object.freeze(['pending', 'confirmed', 'rejected', 'reverted', 'superseded']);
export const WHAT_MAX = 300;
export const REASON_MAX = 300;
const ID_RE = /^gd_[a-z0-9]{8,32}$/;
const TOPIC_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u;
const FILE_RE = /^(queue|ledger)\.([a-z0-9-]{1,64})\.jsonl$/;

export const groundDir = (wsId) => join(paths(wsId).root, 'ground');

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
    if (row.t === 'approve') { d.status = 'confirmed'; if (row.what) d.what = row.what; }
    else if (row.t === 'reject') d.status = 'rejected';
    else d.status = 'reverted';
    d.decidedAt = row.at;
    if (row.reason) d.reason = row.reason; else delete d.reason;
  }
  // 대체(파생): 확정된 결정이 replaces로 가리키는 확정 결정은 superseded. 사슬(C→B→A)도 차례로.
  for (const d of by.values()) {
    if (d.status !== 'confirmed' || !d.replaces) continue;
    const old = by.get(d.replaces);
    if (old && old.status === 'confirmed' && old.id !== d.id) { old.status = 'superseded'; old.supersededBy = d.id; }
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

/** 프로필을 확정 결정 집합에 맞춘다 — 확정이 아니게 된 결정의 줄은 빼고, 확정된 결정의 줄은 (없으면) 더한다. 사용자가 손으로 쓴 줄은 건드리지 않는다. */
async function syncProfile(wsId, before, after) {
  const { items } = await readBossProfile(wsId);
  let next = [...items];
  const key = (d) => `${d.section}\u0000${d.what}`;
  const nowOn = new Set(after.filter((d) => d.status === 'confirmed').map(key));
  for (const d of before) {
    if (d.status === 'confirmed' && !nowOn.has(key(d))) {
      const i = next.findIndex((x) => x.section === d.section && x.text === d.what);
      if (i >= 0) next.splice(i, 1);
    }
  }
  for (const d of after) {
    if (d.status === 'confirmed' && !next.some((x) => x.section === d.section && x.text === d.what)) next.push({ section: d.section, text: d.what });
  }
  const same = next.length === items.length && next.every((x, i) => x.section === items[i].section && x.text === items[i].text);
  if (!same) await writeBossProfile(wsId, next);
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
    const row = { t: op, id, at: Math.max(now, last + 1), ...(w && op === 'approve' ? { what: w } : {}), ...(r ? { reason: r } : {}) };
    await append(wsId, 'ledger', row);
    const after = foldDecisions([...lines, { file: '~', idx: 0, row }]);
    await syncProfile(wsId, before, after);
    return after.find((x) => x.id === id);
  });
}
