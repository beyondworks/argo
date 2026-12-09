// 그라운드 — 회사 기억의 층·판정 순수 함수(S1). 유건 2026-12-09 「이 기억쪽은 우리 '그라운드' 설계가 그대로 들어가야 하는데」
// 원본: ~/Tools/vault-ontology(Python) vault_onto/query.py doc_layer·shown_layer·게이트 3(근거 부족)·temporal_conflict,
//       text.py norm·strip_josa·key_terms, schema.py STATUSES·SOURCE_LABELS. 판매 제품이라 유건님 볼트 전용 경로는 옮기지 않고
//       아르고 회사 폴더(vault/) 구조에 맞춘 일반 규칙만 둔다.
//
// 층(layer):
//   confirmed(확정) — 사람 원문: 일지의 「지시:」 줄(사용자가 친 말), 사람이 직접 쓴 노트(머리말 source: human_original),
//                     승인으로 확정된 결정이 들어간 사용자 프로필, 조직 문서 미러(서버 정본, 관리자가 쓴다)
//   candidate(후보)  — 크루가 쓴 노트·산출물, 기억 정리(consolidate) 결과, 가져온 외부 문서, 자동 목록(_index.md)
//   raw(원자료)      — 대화·일지 본문, 옛 대화 기록, 동기화 충돌 사본, 첨부 원본
// 상태(status): active · superseded(대체됨) · raw(원자료로 내림 — 결정·규칙으로 쓰지 않는다)
// 판정(verdict): ok · insufficient_evidence(근거 부족) · conflict(엇갈림)
//
// 기본 질의는 확정·후보만 답의 근거로 쓴다. 원자료는 includeRaw일 때만 근거가 된다(그라운드와 같다).
// 머리말이 없는 옛 파일은 고치지 않고 경로 규칙으로 층을 추론한다(일괄 재업로드 0 — 동기화가 파일 전체를 다시 올리지 않게).

export const LAYERS = Object.freeze(['confirmed', 'candidate', 'raw']);
export const STATUSES = Object.freeze(['active', 'superseded', 'raw']);
export const SOURCES = Object.freeze(['human_original', 'crew_summary', 'external']);
export const VERDICTS = Object.freeze(['ok', 'insufficient_evidence', 'conflict']);

/** 끄는 스위치 — ARGO_GROUND=0이면 그라운드 층·도구를 쓰지 않고 종전 동작으로 돌아간다. */
export const groundEnabled = (env = process.env) => env.ARGO_GROUND !== '0';

/** 머리말(--- … ---) 안의 한 줄짜리 key: value만 읽는다(순수). 값의 따옴표는 벗긴다. 머리말이 없으면 {}. */
export function frontmatter(text) {
  const m = String(text ?? '').replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!kv) continue;
    out[kv[1]] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const FIXED_TOP = new Set(['journal', 'notes', 'conversations', 'org', 'projects', 'files']);
const SOURCE_LAYER = { human_original: 'confirmed', crew_summary: 'candidate', external: 'candidate' };

/** 경로 규칙만으로 정한 층과 출처(순수). 머리말이 없는 옛 파일의 기본값이다. rel = vault 기준 '/' 경로. */
export function pathLayer(rel) {
  const r = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const segs = r.split('/');
  const top = segs.length > 1 ? segs[0] : '';
  const base = segs[segs.length - 1] || '';
  if (/\.conflict-[^/]*\.md$/.test(base)) return { layer: 'raw', source: null };          // 동기화 충돌 사본 — 옛 판일 수 있다
  if (r === '_index.md') return { layer: 'candidate', source: 'crew_summary' };          // 자동으로 만든 목록
  if (top === 'journal') {
    if (/^\d{4}-W\d{2}\.md$/.test(base)) return { layer: 'candidate', source: 'crew_summary' }; // 주간 요약(기억 정리 결과)
    return { layer: 'raw', source: null };                                               // 일지 본문(「지시:」 줄은 lineLayer가 따로 확정)
  }
  if (top === 'conversations') return { layer: 'raw', source: null };
  if (top === 'files') return { layer: 'raw', source: null };
  if (top === 'org') return { layer: 'confirmed', source: 'human_original' };            // 조직 규칙 미러 — 서버 정본을 사람이 관리한다
  if (top === 'projects') return { layer: 'candidate', source: 'crew_summary' };
  if (top === 'notes') {
    // 사용자 프로필 포함 — 크루가 쓰거나 고칠 수 있는 자리다. 사용자가 화면에서 쓴 노트만 사람 원문 기록으로 확정이 된다(docLayer humanVerified).
    // 승인된 결정은 프로필 문서가 아니라 결정 장부(src/ground/decisions.mjs)에서 확정 근거로 오른다.
    return { layer: 'candidate', source: 'crew_summary' };
  }
  if (top && !FIXED_TOP.has(top) && !top.startsWith('_') && !top.startsWith('.')) {
    return { layer: 'candidate', source: 'external' };                                   // vault/<볼트명>/… — 가져온 외부 문서
  }
  return { layer: 'candidate', source: null };
}

/** 문서 하나의 층·상태·출처(순수). fm = frontmatter(text). 머리말 source가 경로 추론보다 앞선다.
    단, 일지·옛 대화·충돌 사본·첨부는 머리말이 있어도 원자료다(본문은 사람 원문이 아니다).
    머리말 source: human_original은 주장일 뿐이다 — humanVerified(서버가 사람 원문으로 기록한 본문과 해시가 맞음, src/ground/human.mjs)일 때만
    확정이고, 아니면 크루 글(후보)로 본다(독립 검수 중간-4: 크루가 같은 머리말을 붙여 확정으로 둔갑). */
export function docLayer(rel, fm = {}, { humanVerified = false } = {}) {
  const base = pathLayer(rel);
  let { layer, source } = base;
  let fmSource = SOURCES.includes(fm.source) ? fm.source : null;
  if (fmSource === 'human_original' && !humanVerified) fmSource = 'crew_summary';
  if (fmSource && layer !== 'raw') { layer = SOURCE_LAYER[fmSource]; source = fmSource; }
  let status = layer === 'raw' ? 'raw' : 'active';
  if (fm.status === 'superseded' && layer !== 'raw') status = 'superseded';
  if (fm.status === 'raw') { layer = 'raw'; status = 'raw'; }
  const said = Date.parse(fm.said_at ?? '');
  return { layer, status, source, saidAt: Number.isFinite(said) ? said : null };
}

/** 줄 단위 층 주장(순수) — 일지(journal/<날짜>-<에이전트>.md)의 각 절(「## 시:분 — …」) 바로 아래 첫 글 줄 「지시: …」.
    firstAfterHeader = 그 줄이 절 머리 바로 다음 첫 글 줄인가(답 본문 중간의 「지시:」 줄은 사람 원문이 아니다).
    돌려주는 값은 주장이다: 호출자가 사람 원문 기록(src/ground/human.mjs)과 대조해 맞을 때만 확정으로 쓴다(독립 검수 높음-2 —
    위임·루틴 턴 일지와 답 본문도 같은 모양 줄을 만든다). 반환: { layer: 'confirmed', source: 'human_original', text } 또는 null. */
export function lineLayer(rel, line, { firstAfterHeader = true } = {}) {
  const r = String(rel ?? '');
  if (!firstAfterHeader || !/^journal\/\d{4}-\d{2}-\d{2}-[^/]*\.md$/.test(r)) return null;
  const m = String(line ?? '').match(/^지시:\s*(.+)$/);
  if (!m || !m[1].trim()) return null;
  return { layer: 'confirmed', source: 'human_original', text: m[1].trim() };
}

/** 화면·근거 표시 층(순수) — 크루가 올린 결정이 확정 층 문서에 들어 있어도 사람이 승인하지 않았으면 [후보]로 보인다(그라운드 shown_layer). */
export function shownLayer(layer, { kind, source } = {}) {
  if (layer === 'confirmed' && kind === 'decision' && source === 'crew_summary') return 'candidate';
  return layer;
}

// ── 핵심어(그라운드 text.py와 같은 규칙) ─────────────────────────────────────
const WORD = /[0-9A-Za-z가-힣]+/g;
const HANGUL = /[가-힣]/;
const JOSA = ['으로써', '에서는', '에게서', '으로는', '이라는', '이라고', '라는', '라고', '인가요', '인지', '인가',
  '에서', '에게', '으로', '부터', '까지', '처럼', '보다', '하고', '이랑', '랑', '은', '는', '이', '가',
  '을', '를', '의', '에', '와', '과', '도', '로', '만', '요'];
const STOP = new Set(['무엇', '뭐', '어떻게', '어떤', '알려', '줘', '해줘', '인가', '그리고', '또는', 'the', 'a', 'of', 'and',
  'is', 'what', 'which', '기준', '방식', '정책']);
const QUESTION_WORDS = new Set(['어느', '누가', '누구', '무엇', '무엇으로', '무엇을', '어디', '어디서', '언제', '왜', '어떻게', '얼마',
  '몇', '하나', '뭘', '어떤', '무슨']);
const VERB_END = ['나', '니', '까', '냐', '는가', '을까', '할까', '되나'];
const VERB_FORMS = new Set(['쓰는', '만드는', '하는', '되는', '받는', '보는', '주는', '가는', '오는', '있는', '없는', '쓴', '만든',
  '정한', '하던', '쓰던', '해야', '써야']);

export const norm = (s) => String(s ?? '').normalize('NFC').toLowerCase();

export function stripJosa(w) {
  if (!HANGUL.test(w)) return w;
  for (const j of JOSA) if (w.endsWith(j) && w.length - j.length >= 2) return w.slice(0, -j.length);
  return w;
}

/** 근거 부족 판정용 핵심어(순수) — 조사 뗀 명사 낱말. 의문사·동사꼴·불용어는 뺀다. */
export function keyTerms(question) {
  const out = [];
  for (let w of norm(question).match(WORD) ?? []) {
    if (HANGUL.test(w)) {
      if (QUESTION_WORDS.has(w) || VERB_FORMS.has(w)) continue;
      if (VERB_END.some((e) => w.endsWith(e)) && !w.endsWith('인가') && !w.endsWith('인지')) continue;
      if (w.length === 2 && '은는을를'.includes(w[1])) continue;
      w = stripJosa(w);
    }
    if (STOP.has(w) || w.length < 2) continue;
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/** 검색용 낱말(순수) — 조사를 떼고, 4글자 이상 한글 낱말은 3글자 조각과 앞 2글자를 더한다(그라운드 query_tokens). */
export function queryTokens(text) {
  const out = [];
  for (let w of norm(text).match(WORD) ?? []) {
    if (HANGUL.test(w)) {
      w = stripJosa(w);
      out.push(w);
      if (w.length > 3) { for (let i = 0; i + 3 <= w.length; i++) out.push(w.slice(i, i + 3)); out.push(w.slice(0, 2)); }
    } else if (w.length >= 2 || /^\d+$/.test(w)) out.push(w);
  }
  return [...new Set(out)];
}

// ── 판정(게이트) ─────────────────────────────────────────────────────────
export const GATE = Object.freeze({ minCoverage: 0.6, minEvidence: 2, minSingle: 0.75, minSingleLong: 0.6 });

/** 근거 판정(순수). 그라운드 게이트 3(근거 부족)·temporal_conflict(엇갈림)를 아르고에 맞춰 옮겼다.
    evidence: [{ text, layer, status, source, kind?, topic?, saidAt? }] — 검색 순위 순.
    반환: { verdict, coverage, covered, missing, best, strong, usable, conflicts, selfIngest }.
    - 원자료(raw)와 대체된(superseded) 근거는 includeRaw가 아니면 판정에 쓰지 않는다.
    - 통과: 덮음 ≥ 0.6, 한 근거가 핵심어의 3/4(핵심어 5개 이상이면 0.6) 이상, 그리고 (강한 근거 2개 이상, 또는 1개가 전부 덮음).
    - 엇갈림: 같은 주제(topic)의 확정 결정이 둘 이상이고 말한 시각이 다르다 — 최신 우선으로 보여 줄 대상. */
export function judge(question, evidence = [], { includeRaw = false } = {}) {
  const terms = keyTerms(question);
  const usable = evidence.filter((e) => includeRaw || (e.layer !== 'raw' && e.status !== 'superseded'));
  const per = usable.map((e) => { const t = norm(e.text); return terms.filter((k) => t.includes(k)); });
  const coveredSet = new Set(per.flat());
  const covered = terms.filter((k) => coveredSet.has(k));
  const missing = terms.filter((k) => !coveredSet.has(k));
  const coverage = terms.length ? covered.length / terms.length : 0;
  const thr = terms.length >= 5 ? GATE.minSingleLong : GATE.minSingle;
  const singles = per.map((x) => (terms.length ? x.length / terms.length : 0)).sort((a, b) => b - a);
  const best = singles[0] ?? 0;
  const strong = singles.filter((x) => x >= thr).length;
  const passA = strong >= GATE.minEvidence;
  const passB = strong >= 1 && best >= 1;
  const insufficient = !usable.length || !terms.length || coverage < GATE.minCoverage || best < thr || !(passA || passB);

  const conflicts = [];
  const byTopic = new Map();
  for (const e of usable) {
    if (e.kind !== 'decision' || !e.topic || e.status !== 'active' || e.layer !== 'confirmed') continue;
    if (!byTopic.has(e.topic)) byTopic.set(e.topic, []);
    byTopic.get(e.topic).push(e);
  }
  for (const [topic, list] of [...byTopic].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (new Set(list.map((e) => e.saidAt ?? null)).size >= 2) {
      conflicts.push({ topic, kind: 'active_decisions_differ_in_time', latestFirst: [...list].sort((a, b) => (b.saidAt ?? 0) - (a.saidAt ?? 0)).map((e) => e.id ?? e.text) });
    }
  }
  const selfIngest = usable.length > 0 && usable.every((e) => e.source === 'crew_summary');
  const verdict = insufficient ? 'insufficient_evidence' : conflicts.length ? 'conflict' : 'ok';
  return { verdict, coverage: Math.round(coverage * 100) / 100, covered, missing, best: Math.round(best * 100) / 100, strong, usable: usable.length, conflicts, selfIngest };
}
