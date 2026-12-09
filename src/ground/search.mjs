// 그라운드 S4 — 회사 기억 근거 검색(에이전트 도구 ground_query). 원본: ~/Tools/vault-ontology vault_onto/query.py(어휘 레인·층·게이트)·index.py(청크·토큰).
// 뜻 검색(벡터)은 뒤로 미루고 FTS5 어휘 검색부터(총괄 결정 2026-12-09).
//
// 캐시: 회사 폴더 `.index.sqlite.ground` — 정본은 vault의 md 파일이고 이건 언제든 버리고 다시 만드는 캐시다(memindex.mjs 3원칙과 같다).
//   이름이 `.index.sqlite`로 시작해 동기화 제외 규칙(sync.mjs EXCLUDE)에 이미 걸린다. 기기마다 자기 캐시를 갖는다.
//   바뀐 파일만 다시 읽는다(mtime·size). vault 파일은 절대 쓰지 않는다 — 색인이 동기화 업로드를 만들지 않는다(일괄 재업로드 0).
// 토큰: 그라운드 tokens()와 같다 — 한글 낱말은 낱말 + 2·3글자 조각, 영문·숫자는 낱말. FTS5 unicode61 표에 공백으로 이어 넣는다.
// FTS5가 없는 런타임(node:sqlite 없음·FTS5 빠짐)은 파일을 직접 읽어 같은 점수 규칙으로 찾는다(느리지만 같은 결과 모양).
import { readdir, stat, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { paths } from '../workspace.mjs';
import { isOrgCopy } from '../vaultdoc.mjs';
import { withLock } from '../mutex.mjs';
import { frontmatter, docLayer, pathLayer, lineLayer, shownLayer, queryTokens, judge, norm, groundEnabled } from './core.mjs';
import { loadHuman, textHash } from './human.mjs';
import { noteBody } from '../memory.mjs';
import { listDecisions } from './decisions.mjs';

const require = createRequire(import.meta.url);
const SCHEMA = '2'; // 2: 사람 원문 주장 칸(claim_human·body_hash) — 확정은 질의 때 사람 원문 기록과 대조한다
const MAX_FILE_BYTES = 512 * 1024;   // 이보다 큰 md는 앞부분만 색인한다
const CHUNK_MAX = 1200;
const WORD = /[0-9A-Za-z가-힣]+/g;
const HANGUL = /[가-힣]/;

/** 색인용 토큰(순수, 그라운드 text.tokens) — 한글 낱말은 낱말 + 2·3글자 조각, 영문·숫자 낱말은 2글자 이상(숫자는 그대로). */
export function indexTokens(text) {
  const out = [];
  for (const w of norm(text).match(WORD) ?? []) {
    if (HANGUL.test(w)) {
      out.push(w);
      for (const n of [2, 3]) for (let i = 0; i + n <= w.length; i++) { const g = w.slice(i, i + n); if (g !== w) out.push(g); }
    } else if (w.length >= 2 || /^\d+$/.test(w)) out.push(w);
  }
  return out;
}

/** md 한 편 → 청크(순수). 제목 줄마다 새 청크, 길면 빈 줄에서 끊는다. 일지의 「지시:」 줄은 따로 한 청크(확정 층).
    반환: [{ line(1부터), text, layer, source }] — layer·source가 null이면 문서 층을 따른다. */
export function chunkDoc(rel, text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let i = 0;
  if (/^﻿?---\s*$/.test(lines[0] ?? '')) { // 머리말은 색인하지 않는다
    for (i = 1; i < lines.length && !/^---\s*$/.test(lines[i]); i++);
    i += 1;
  }
  const out = [];
  let buf = []; // [줄 번호(1부터), 글]
  const flush = () => {
    const t = buf.map((x) => x[1]).join('\n').trim();
    if (t) out.push({ line: buf.find((x) => x[1].trim())[0], text: t, layer: null, source: null }); // 청크의 줄 = 첫 글 줄(빈 줄 아님)
    buf = [];
  };
  let afterHeader = false; // 일지 절 머리(「## 시:분 — …」) 다음 첫 글 줄인가 — 그 줄의 「지시:」만 사람 원문 주장이다
  for (; i < lines.length; i++) {
    const l = lines[i];
    const first = afterHeader && !!l.trim();
    if (/^## /.test(l)) afterHeader = true; else if (l.trim()) afterHeader = false;
    const ll = first ? lineLayer(rel, l, { firstAfterHeader: true }) : null;
    if (ll) { flush(); out.push({ line: i + 1, text: l.trim(), layer: ll.layer, source: ll.source }); continue; }
    if (/^#{1,6}\s/.test(l) || (!l.trim() && buf.map((x) => x[1]).join('\n').length >= CHUNK_MAX)) flush();
    buf.push([i + 1, l]);
  }
  flush();
  return out;
}

/** 이 rel을 기억 검색에 싣는가(순수) — 점 폴더·조직 사본(서버에만 둔다)·메신저 턴 임시 칸은 뺀다. */
export const searchable = (rel) => rel.endsWith('.md') && !rel.split('/').some((s) => s.startsWith('.')) && !isOrgCopy(rel) && !rel.startsWith('files/msgr2-turn/');

async function walk(root, rel = '', out = []) {
  let ents;
  try { ents = await readdir(join(root, rel), { withFileTypes: true }); } catch (e) { if (rel === '') return out; throw e; }
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(root, r, out);
    else if (e.isFile() && searchable(r)) out.push(r);
  }
  return out;
}

let sqliteMod;
function sqlite() {
  if (process.env.ARGO_MEMINDEX === '0') return null;
  if (sqliteMod === undefined) { try { sqliteMod = require('node:sqlite'); } catch { sqliteMod = null; } }
  return sqliteMod;
}

const DDL = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS docs (rel TEXT PRIMARY KEY, mtime_ms REAL, size INTEGER, layer TEXT, status TEXT, source TEXT, said_at REAL, claim_human INTEGER, body_hash TEXT);
CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, rel TEXT, line INTEGER, layer TEXT, source TEXT, text TEXT);
CREATE INDEX IF NOT EXISTS chunks_rel ON chunks(rel);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(tok);
`;

export const indexFile = (wsId) => join(paths(wsId).root, '.index.sqlite.ground');

function openDb(wsId) {
  const m = sqlite();
  if (!m) return null;
  const db = new m.DatabaseSync(indexFile(wsId));
  try {
    db.exec('PRAGMA journal_mode = WAL');
    const ver = (() => { try { return db.prepare("SELECT v FROM meta WHERE k='schema'").get()?.v; } catch { return null; } })();
    if (ver !== SCHEMA) { for (const t of ['docs', 'chunks', 'fts', 'meta']) db.exec(`DROP TABLE IF EXISTS ${t}`); }
    db.exec(DDL);
    db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('schema', ?)").run(SCHEMA);
  } catch (e) { try { db.close(); } catch { /* 이미 닫힘 */ } throw e; }
  return db;
}

async function readDocParts(vault, rel) {
  const st = await stat(join(vault, rel));
  const buf = await readFile(join(vault, rel));
  const text = buf.subarray(0, MAX_FILE_BYTES).toString('utf8');
  const fm = frontmatter(text);
  const d = docLayer(rel, fm); // 사람 원문 확인 전 층(머리말 human_original은 후보로 둔다)
  const claimHuman = fm.source === 'human_original' && pathLayer(rel).layer !== 'raw' && fm.status !== 'raw';
  return { st, text, d, claimHuman, bodyHash: claimHuman ? textHash(noteBody(text)) : null, chunks: chunkDoc(rel, text) };
}

/** 캐시를 디스크와 맞춘다 — 바뀐 파일만 다시 읽는다. 반환: { files, changed }. */
async function refresh(db, wsId) {
  const vault = paths(wsId).vault;
  const rels = await walk(vault);
  const known = new Map(db.prepare('SELECT rel, mtime_ms, size FROM docs').all().map((r) => [r.rel, r]));
  const seen = new Set(rels);
  const work = [];
  for (const rel of rels) {
    let st; try { st = await stat(join(vault, rel)); } catch { continue; }
    const k = known.get(rel);
    if (k && k.mtime_ms === st.mtimeMs && k.size === st.size) continue;
    try { work.push({ rel, ...(await readDocParts(vault, rel)) }); } catch { /* 그새 지워짐 — 다음에 */ }
  }
  const gone = [...known.keys()].filter((r) => !seen.has(r));
  if (!work.length && !gone.length) return { files: rels.length, changed: 0 };
  const delChunks = db.prepare('SELECT id FROM chunks WHERE rel = ?');
  const delFts = db.prepare('DELETE FROM fts WHERE rowid = ?');
  const delC = db.prepare('DELETE FROM chunks WHERE rel = ?');
  const delD = db.prepare('DELETE FROM docs WHERE rel = ?');
  const insD = db.prepare('INSERT OR REPLACE INTO docs (rel, mtime_ms, size, layer, status, source, said_at, claim_human, body_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insC = db.prepare('INSERT INTO chunks (rel, line, layer, source, text) VALUES (?, ?, ?, ?, ?)');
  const insF = db.prepare('INSERT INTO fts (rowid, tok) VALUES (?, ?)');
  const drop = (rel) => { for (const { id } of delChunks.all(rel)) delFts.run(id); delC.run(rel); };
  db.exec('BEGIN');
  try {
    for (const rel of gone) { drop(rel); delD.run(rel); }
    for (const w of work) {
      drop(w.rel);
      insD.run(w.rel, w.st.mtimeMs, w.st.size, w.d.layer, w.d.status, w.d.source, w.d.saidAt, w.claimHuman ? 1 : 0, w.bodyHash);
      for (const c of w.chunks) {
        const id = insC.run(w.rel, c.line, c.layer, c.source, c.text).lastInsertRowid;
        insF.run(id, indexTokens(c.text).join(' '));
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { files: rels.length, changed: work.length + gone.length };
}

const ftsQuote = (t) => `"${t.replace(/"/g, '""')}"`;

/** 같은 점수 규칙(JS) — FTS5가 없을 때와 결정 후보 점수에 쓴다. 겹친 질의 토큰 수(긴 토큰 가중). */
function overlapScore(qtoks, text) {
  const set = new Set(indexTokens(text));
  let s = 0;
  for (const t of qtoks) if (set.has(t)) s += t.length >= 3 ? 1 : 0.5;
  return s;
}

async function candidatesFts(wsId, qtoks, limit) {
  const db = openDb(wsId);
  if (!db) return null;
  try {
    await refresh(db, wsId);
    if (!qtoks.length) return [];
    const rows = db.prepare(`SELECT c.id, c.rel, c.line, c.layer AS clayer, c.text, d.layer, d.status, d.source, d.said_at, d.claim_human, d.body_hash, bm25(fts) AS rank
      FROM fts JOIN chunks c ON c.id = fts.rowid JOIN docs d ON d.rel = c.rel WHERE fts MATCH ? ORDER BY rank LIMIT ?`).all(qtoks.map(ftsQuote).join(' OR '), limit);
    return rows.map((r) => ({ rel: r.rel, line: r.line, text: r.text, claimLine: !!r.clayer, claimHuman: !!r.claim_human, bodyHash: r.body_hash,
      layer: r.layer, source: r.source, status: r.status, saidAt: r.said_at ?? null, score: -r.rank }));
  } finally { try { db.close(); } catch { /* 이미 닫힘 */ } }
}

async function candidatesScan(wsId, qtoks, limit) {
  const vault = paths(wsId).vault;
  const out = [];
  for (const rel of await walk(vault)) {
    let parts; try { parts = await readDocParts(vault, rel); } catch { continue; }
    for (const c of parts.chunks) {
      const score = overlapScore(qtoks, c.text);
      if (score > 0) out.push({ rel, line: c.line, text: c.text, claimLine: !!c.layer, claimHuman: parts.claimHuman, bodyHash: parts.bodyHash,
        layer: parts.d.layer, source: parts.d.source, status: parts.d.status, saidAt: parts.d.saidAt, score });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

const dateOf = (rel, saidAt) => (saidAt ? new Date(saidAt).toISOString().slice(0, 10) : (String(rel).match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? null));
const excerpt = (text, n = 240) => { const t = String(text).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

/** 근거 검색 + 판정. 반환: { verdict, evidence, rawRefs, conflicts, selfIngest, coverage, missing, engine }.
    evidence 항목: { kind: 'doc'|'decision', rel, line, quote, layer(표시 층), source, date, id? } */
export async function groundQuery(wsId, question, { includeRaw = false, includeSuperseded = false, topK = 8 } = {}) {
  const q = String(question ?? '').slice(0, 500);
  const qtoks = queryTokens(q);
  const raw = await withLock(`ground-index:${wsId}`, async () => {
    try { const r = await candidatesFts(wsId, qtoks, 60); if (r) return { rows: r, engine: 'fts5' }; }
    catch (e) {
      if (!/database is locked|busy/i.test(String(e?.message))) { try { await unlink(indexFile(wsId)); } catch { /* 없음 */ } } // 손상 캐시는 버린다(다음에 다시 만든다)
    }
    return { rows: await candidatesScan(wsId, qtoks, 60), engine: 'scan' };
  });
  // 사람 원문 확인 — 주장(일지 지시 줄·머리말 human_original)은 서버가 사람 원문으로 기록한 글과 맞을 때만 확정이다(src/ground/human.mjs)
  const human = await loadHuman(wsId);
  const docs = raw.rows.map(({ claimLine, claimHuman, bodyHash, ...r }) => {
    if (claimLine && human.has(r.rel, r.text.replace(/^지시:\s*/, ''))) return { kind: 'doc', ...r, layer: 'confirmed', source: 'human_original', status: 'active' };
    // 링크 절(## 근거·## 관련)은 해시에 들지 않으므로 문서 확정을 물려받지 않는다(재검수 낮음-5)
    if (claimHuman && bodyHash && human.hasHash(r.rel, bodyHash) && r.layer !== 'raw' && !/^## (근거|관련)(\s|$)/.test(r.text)) return { kind: 'doc', ...r, layer: 'confirmed', source: 'human_original' };
    return { kind: 'doc', ...r };
  });
  const { items } = await listDecisions(wsId, { status: 'all' });
  const decs = items.filter((d) => d.status === 'confirmed' || d.status === 'pending' || (includeSuperseded && d.status === 'superseded'))
    .map((d) => ({ kind: 'decision', id: d.id, rel: d.source?.rel ?? null, line: d.source?.line ?? null, text: `${d.section}: ${d.what}`,
      layer: d.status === 'pending' ? 'candidate' : 'confirmed', source: d.status === 'pending' ? 'crew_summary' : 'human_original',
      status: d.status === 'superseded' ? 'superseded' : 'active', topic: d.topic, saidAt: d.source?.said_at ?? d.decidedAt ?? d.at, score: overlapScore(qtoks, `${d.section} ${d.what}`) * 2 }))
    .filter((d) => d.score > 0);
  const pool = [...decs, ...docs].sort((a, b) => b.score - a.score);
  const usable = pool.filter((e) => (includeRaw || e.layer !== 'raw') && (includeSuperseded || e.status !== 'superseded'));
  const top = usable.slice(0, topK);
  const j = judge(q, top, { includeRaw: true });
  const shape = (e) => ({ kind: e.kind, ...(e.id ? { id: e.id } : {}), rel: e.rel, line: e.line, quote: excerpt(e.text),
    layer: shownLayer(e.layer, { kind: e.kind, source: e.source }), source: e.source ?? null, date: dateOf(e.rel ?? '', e.saidAt) });
  const rawRefs = includeRaw ? [] : pool.filter((e) => e.layer === 'raw' && !(q.length >= 12 && norm(e.text).includes(norm(q)))).slice(0, 3).map(shape);
  return { verdict: j.verdict, evidence: top.map(shape), rawRefs, conflicts: j.conflicts, selfIngest: j.selfIngest, coverage: j.coverage, missing: j.missing, engine: raw.engine };
}

/** 에이전트에게 돌려줄 글(도구 결과). 판정·근거(층·파일:줄·날짜·원문)·원자료 참고를 한눈에. */
export function renderQuery(r, lang = 'ko') {
  const en = lang === 'en';
  const L = { confirmed: en ? 'confirmed' : '확정', candidate: en ? 'candidate' : '후보', raw: en ? 'raw' : '원자료' };
  const V = { ok: 'ok', insufficient_evidence: en ? 'insufficient_evidence — do not state this as fact; say what is missing or ask' : 'insufficient_evidence — 사실처럼 말하지 말고 모자란 것을 말하거나 물어라', conflict: en ? 'conflict — newest confirmed decision wins; mention the change' : 'conflict — 가장 최근 확정 결정을 따르고 바뀐 사실을 함께 말하라' };
  const line = (e, n) => `${n}. [${L[e.layer] ?? e.layer}] ${e.kind === 'decision' ? (en ? 'decision ' : '결정 ') + e.id : `${e.rel}${e.line ? `:${e.line}` : ''}`}${e.date ? ` (${e.date})` : ''} — ${e.quote}`;
  const parts = [`verdict: ${V[r.verdict] ?? r.verdict}`];
  if (r.evidence.length) parts.push((en ? 'evidence:\n' : '근거:\n') + r.evidence.map((e, i) => line(e, i + 1)).join('\n'));
  else parts.push(en ? 'evidence: none' : '근거: 없음');
  if (r.missing?.length && r.verdict === 'insufficient_evidence') parts.push((en ? 'not covered: ' : '덮지 못한 낱말: ') + r.missing.join(', '));
  if (r.conflicts?.length) parts.push((en ? 'conflicts (newest first): ' : '엇갈림(최신 먼저): ') + r.conflicts.map((c) => `${c.topic}: ${c.latestFirst.join(' > ')}`).join('; '));
  if (r.selfIngest) parts.push(en ? 'warning: all evidence is agent-written — check the original source.' : '주의: 근거가 전부 에이전트가 쓴 글이다 — 원문을 확인하라.');
  if (r.rawRefs?.length) parts.push((en ? 'raw records (reference only, not evidence):\n' : '원자료 참고(근거 아님):\n') + r.rawRefs.map((e, i) => line(e, i + 1)).join('\n'));
  return parts.join('\n\n');
}

export { groundEnabled };
