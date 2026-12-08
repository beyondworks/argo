// 턴 작업 과정 기록(trace) — 답이 나오기 전까지 "생각·도구·실행 중인 작업"이 차례로 쌓여 보이고(Claude Code·Codex처럼),
// 끝난 뒤에도 답 아래 접힌 '작업 과정'으로 다시 볼 수 있게 한다(유건 요청 2026-10-09).
//
// 계약(설계 메모 요약 — 바꾸면 화면·저장·폴링이 같이 바뀐다):
//  · 턴 하나 = trace 하나. 논리 턴 제어 객체(turn-abort withTurnControl의 control)에 붙어 재시도 프레임은 같은 trace에 이어 쌓이고,
//    같은 크루의 다른 턴(루틴·회의실·메신저)·위임받은 동료 턴은 다른 trace다 — 크루당 하나인 상태 파일이 섞이던 문제를 여기서 끊는다.
//  · 진행 중에는 메모리(globalThis 등록부)에만 있다 — 디스크 쓰기 0. 끝나면 저장 대상 출처(1:1 'chat'·회의실 'room')만
//    <ws>/.turn-traces/<slug>/<id>.json 한 번 + index.json 한 줄. 이 기기에만 둔다(sync EXCLUDE·diff 불가시).
//  · 턴당 200KB 상한(디스크에 쓰는 압축 JSON 그대로 잰다), 에이전트별 최근 100턴 그리고 30일 보존(저장할 때마다 + 서버 시작 때와 하루 한 번 전체 정리).
//  · 입력·결과·생각은 기록기에 넣을 때 가린다(maskSecrets) — 저장본·폴링·화면은 가린 값만 본다.
//  · 폴링은 수정 번호(v)가 커진 단계의 보기(input 300자·결과 앞 20줄)만, 합계 32KB 상한. 전체는 펼칠 때 따로 받는다.
import { readdir, rm, rmdir, stat, mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { paths } from './workspace.mjs';
import { sanitizeFileSlug } from './slug.mjs';
import { writeJsonAtomic, readJsonLenient } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { maskSecrets as maskFull, isSecretName } from './secret-mask.mjs';
import { stageForTool, detailForTool } from './turn-status.mjs';

export const TRACE_DIR = '.turn-traces'; // 회사 루트 직속 도트 — 권한 게이트 WS_DOT_FILES·sync EXCLUDE가 같은 이름을 본다
export const TRACE_CAP_BYTES = 204_800; // 턴당 저장 상한 200KB(유건 확정)
export const TRACE_KEEP_TURNS = 100; // 에이전트별 최근 100턴
export const TRACE_KEEP_DAYS = 30; // 그리고 30일
export const PREVIEW_LINES = 20; // 결과 앞 20줄 + 'N줄 더 보기'(유건 확정)
export const POLL_BUDGET_BYTES = 32_768; // 진행 폴 한 번에 싣는 단계 보기 합계 상한
export const MAX_STEPS = 1000; // 턴당 단계 수 상한(넘으면 수만 센다)
export const PERSIST_SOURCES = new Set(['chat', 'room']); // 끝난 뒤 보존하는 출처 — 1:1 대화·회의실(유건 범위)
const INPUT_STORE = 8000; // 단계 입력 저장 상한(Write 본문 같은 큰 인자만 잘린다 — 명령·경로·인자는 이 안에 다 들어온다)
const RESULT_STORE = 16_000; // 단계 결과 저장 상한(글자)
const RESULT_STORE_LINES = 400;
const THINK_STORE = 4000;
const MEM_BUDGET = 400_000; // 턴당 메모리 보관 글자 예산 — 넘으면 이후 단계는 입력·생각 500자, 결과 앞 20줄만(병렬 회의 8명 × 긴 턴의 메모리 방어)
const TIGHT_TEXT = 500; // 예산을 넘긴 뒤 입력·생각·요약 조각 상한(shrinkTrace의 500자와 같은 값)
const VIEW_INPUT = 300;
const VIEW_RESULT_CHARS = 1500;

/* ─── 가림 ─── */
// 규칙 본체는 main의 src/secret-mask.mjs(#904 — 이 기록의 첫 보안 반영 1e9333bd 규칙을 옮기고 선형으로 고친 것) 하나만 쓴다. 상태 파일 요약(turn-status)·작업 과정 기록이
// 같은 함수를 지나 판정이 갈리지 않는다. 여기는 **상한 가림**만 더한다.
// 상한 가림(3차 보안 검토 — 창 가림을 없앴다): 원문 전체를 secret-mask로 가린 뒤 상한으로 자른다. secret-mask는 호출자가 길이를 묶는 것이 전제라, 입력이 64KB를
// 넘을 때만 64KB 앞의 마지막 공백에서 자르고 가린다(main turn-status masked()와 같은 방식 — 공백에서 자르면 토큰은 통째로 있거나 없고, 끝나지 않은 따옴표·PEM은 입력
// 끝까지 가린다). 저장 상한(최대 16,000자)은 64KB보다 훨씬 작아, 앞 글이 가림으로 줄어도 잘린 자리 근처는 출력에 닿지 않는다(당겨지는 양 ≤ 상한).
// 시험: test/turn-trace-redos.test.mjs(경계 노출 대조·옛 규칙 대조·공격 입력 200ms).
export { isSecretName };
const MASK_INPUT_MAX = 65_536;
const WS_CH = /\s/;
/** 단계 글 가리기 — 전체를 가린 뒤 limit으로 자른다(입력은 64KB에서 공백 기준으로 묶는다). */
export function maskSecrets(s, limit = Infinity) {
  if (s == null) return '';
  let str = String(s);
  if (str.length > MASK_INPUT_MAX) {
    let cut = MASK_INPUT_MAX;
    while (cut > 0 && !WS_CH.test(str[cut])) cut -= 1;
    str = str.slice(0, cut);
  }
  const out = maskFull(str);
  return Number.isFinite(limit) ? out.slice(0, limit) : out;
}

/* ─── 글 다듬기 ─── */
/** 줄 수 — indexOf로 한 번 훑는다(큰 결과에서 split 배열을 만들지 않는다). */
const lineCount = (s) => {
  const t = String(s ?? '');
  if (!t) return 0;
  let n = 1; let i = -1;
  while ((i = t.indexOf('\n', i + 1)) >= 0) n += 1;
  return n;
};
/** 앞 n줄 미리보기(순수) — { text, lines(원래 줄 수), more(남은 줄 수) }. 300줄 → 20줄 + more 280. */
export function previewLines(text, n = PREVIEW_LINES, maxChars = Infinity) {
  const s = String(text ?? '');
  if (!s) return { text: '', lines: 0, more: 0 };
  const all = s.split('\n');
  let head = all.slice(0, n).join('\n');
  if (head.length > maxChars) head = `${head.slice(0, maxChars)}…`;
  return { text: head, lines: all.length, more: Math.max(0, all.length - n) };
}
const clip = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);
function clipLines(s, maxLines, maxChars) {
  const all = s.split('\n');
  let out = all.length > maxLines ? all.slice(0, maxLines).join('\n') : s;
  if (out.length > maxChars) out = out.slice(0, maxChars);
  return { text: out, cut: out.length < s.length };
}

/** 도구 입력 → 가린 표시 글(가린 뒤 limit으로 자른다). */
function maskInput(name, input, limit = INPUT_STORE) {
  const t = inputText(name, input);
  return maskSecrets(t, limit) + (t.length > limit ? '…' : '');
}

/** 도구 입력 → 표시 글(순수). 셸 명령은 명령 그대로, 나머지는 '키: 값' 줄 — 명령·경로·인자를 전부 보인다. */
export function inputText(name, input) {
  if (input == null) return '';
  if (typeof input === 'string') return input;
  if (typeof input !== 'object') return String(input);
  const cmd = typeof input.command === 'string' ? input.command : Array.isArray(input.command) ? input.command.join(' ') : null;
  if (cmd != null && /^(Bash|shell|exec)$/i.test(name)) {
    const rest = Object.entries(input).filter(([k]) => k !== 'command' && k !== 'description');
    return [`$ ${capVal(cmd)}`, ...rest.map(([k, v]) => `${k}: ${capVal(typeof v === 'string' ? v : JSON.stringify(v))}`)].join('\n');
  }
  return Object.entries(input).map(([k, v]) => `${k}: ${capVal(typeof v === 'string' ? v : JSON.stringify(v))}`).join('\n');
}
// 값 하나가 수 MB(Write 본문)여도 표시 글을 다 만들지 않는다 — maskSecrets가 어차피 64KB에서 묶으므로 그보다 조금 넉넉히(같은 공백 기준 자르기가 그 안에서 일어나게).
const capVal = (v) => { const t = String(v ?? ''); return t.length > MASK_INPUT_MAX * 2 ? t.slice(0, MASK_INPUT_MAX * 2) : t; };

/** 도구 결과(문자열 또는 블록 배열) → 글(순수). 이미지는 자리표시만. */
export function resultText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => {
      if (b == null) return '';
      if (typeof b === 'string') return b;
      if (b.type === 'text') return String(b.text ?? '');
      if (b.type === 'image') return '[image]';
      if (b.type === 'resource' && b.resource?.text) return String(b.resource.text);
      return JSON.stringify(b);
    }).filter(Boolean).join('\n');
  }
  if (typeof content === 'object' && Array.isArray(content.content)) return resultText(content.content);
  return JSON.stringify(content);
}

/** 옛 단계 요약(상태 파일·활동 이벤트 — 이벤트는 기기 간 동기화된다)을 만들 입력 조각(순수). detailForTool이 보는 키만 골라 **가린 뒤** 넘긴다 —
    원문 그대로 만들면 명령 앞 48자에 든 Bearer·키·URL 비밀번호가 events.jsonl에 남는다(보안 검토 2026-10-09). 큰 본문(Write content)은 들고 있지 않는다. */
const DETAIL_KEYS = ['file_path', 'pattern', 'command', 'description', 'url', 'query', 'to'];
export function detailInput(input, cap = 2000) {
  if (!input || typeof input !== 'object') return {};
  const out = {};
  for (const k of DETAIL_KEYS) {
    const v = Array.isArray(input[k]) ? input[k].join(' ') : input[k];
    if (typeof v === 'string') out[k] = maskSecrets(v, cap); // 가린 뒤 자른다(경계에 걸친 비밀이 남지 않게)
  }
  return out;
}
const detSize = (det) => Object.values(det).reduce((n, v) => n + v.length, 0);
/** 도구 한 줄 요약(가림 적용) — 상태 파일 detail·옛 단계 요약이 같은 함수를 쓴다. */
export const safeDetail = (name, input, opts) => maskSecrets(detailForTool(name, detailInput(input), opts));

const TASK_TOOLS = /^(Task|Agent|TodoWrite)$/;
const kindOf = (name) => (TASK_TOOLS.test(name) ? 'task' : 'tool');

/* ─── 등록부(진행 중 trace) ─── */
const LIVE = (globalThis.__argoLiveTraces ??= new Map()); // 'ws:slug' → Map(id → 기록기) — 라우트 번들 사본끼리 공유(turn-abort와 같은 방식)
const liveKey = (wsId, slug) => `${wsId}:${slug}`;
const newId = (now) => `tr${now.toString(36)}${randomBytes(4).toString('hex')}`;
export const TRACE_ID_RE = /^tr[a-z0-9]{6,12}[0-9a-f]{8}$/;

/** 턴 기록기를 만든다. persist=false면 끝나도 파일을 쓰지 않는다(진행 중 보기만). */
export function createTrace({ wsId, slug, source = 'chat', persist = PERSIST_SOURCES.has(source), now = Date.now } = {}) {
  const startedAt = now();
  const id = newId(startedAt);
  const steps = [];
  const byTool = new Map(); // 도구 id → 단계
  let rev = 0; let dropped = 0; let memUsed = 0; let ended = null; let model = null; let finished = null;
  const at = () => now() - startedAt;
  const charge = (s) => { memUsed += s.length; };
  const overBudget = () => memUsed > MEM_BUDGET;
  // 예산을 넘긴 뒤에는 결과만이 아니라 입력·생각·요약 조각도 줄인다(검수 2026-10-09: 13KB Write 1000개가 입력만으로 9.9MB를 들고 있었다)
  const inputCap = () => (overBudget() ? TIGHT_TEXT : INPUT_STORE);
  const detCap = () => (overBudget() ? TIGHT_TEXT : 2000);
  const setInput = (st, nm, input) => { st.input = maskInput(nm, input, inputCap()); st._det = detailInput(input, detCap()); charge(st.input); memUsed += detSize(st._det); };
  const push = (st) => {
    if (steps.length >= MAX_STEPS) { dropped += 1; return null; }
    st.i = steps.length + dropped; st.v = ++rev;
    steps.push(st);
    return st;
  };
  const touch = (st) => { st.v = ++rev; };
  const storeResult = (st, raw, isError) => {
    // 끝 줄바꿈은 줄 수에 넣지 않는다(seq 300 → 300줄, 301줄 아님). trimEnd는 한 번 훑기 — `\s+$` 정규식은 공백 덩어리 뒤 글자가 오면 제곱으로 느려진다.
    const text = String(raw ?? '').trimEnd();
    st.lines = lineCount(text); // 원래 줄 수(가림 전 글로 센다 — 줄 수는 비밀이 아니다)
    const lim = overBudget() ? { lines: PREVIEW_LINES, chars: VIEW_RESULT_CHARS } : { lines: RESULT_STORE_LINES, chars: RESULT_STORE };
    const masked = maskSecrets(text, lim.chars); // 저장 상한까지만 가린다(큰 외부 글 방어)
    const c = clipLines(masked, lim.lines, lim.chars);
    st.result = c.text; st.cut = c.cut || text.length > lim.chars;
    charge(st.result);
    st.status = isError ? 'err' : 'ok';
  };

  const rec = {
    id, wsId, slug, source, startedAt, persist,
    /** 생각 한 덩어리(모델이 준 사고 요약). 빈 글은 무시. */
    think(text, { parent = null } = {}) {
      const s = String(text ?? '').trim();
      if (!s || ended) return null;
      const lim = overBudget() ? TIGHT_TEXT : THINK_STORE;
      const body = maskSecrets(s, lim) + (s.length > lim ? '…' : ''); charge(body);
      return push({ id: null, kind: 'think', name: '', input: '', result: body, lines: lineCount(body), cut: body.length < s.length, status: 'ok', t: at(), ms: 0, parent });
    },
    /** 도구(또는 하위 작업) 시작. 같은 id가 다시 오면 입력만 갱신한다(codex item.started → item.completed). */
    toolStart({ id: toolId = null, name, input, parent = null, kind = null } = {}) {
      if (ended) return null;
      const nm = String(name ?? 'tool');
      if (toolId && byTool.has(toolId)) { const st = byTool.get(toolId); if (input !== undefined) { setInput(st, nm, input); touch(st); } return st; }
      if (steps.length >= MAX_STEPS) { dropped += 1; return null; } // 상한을 넘은 단계는 수만 센다 — 입력을 가리는 일도 하지 않는다
      const st = push({ id: toolId, kind: kind ?? kindOf(nm), name: nm, input: '', result: '', lines: 0, cut: false, status: 'run', t: at(), ms: 0, parent, _det: {} }); // _det = 가린 요약용 조각(원문은 들고 있지 않는다)
      setInput(st, nm, input);
      if (toolId) byTool.set(toolId, st);
      return st;
    },
    /** 도구 끝 — 결과·오류를 짝지은 단계에 싣는다. 짝이 없으면(시작을 못 본 결과) 새 단계로. */
    toolEnd(toolId, { result = '', isError = false, name = 'tool', input, ms = null } = {}) {
      if (ended) return null;
      let st = toolId ? byTool.get(toolId) : null;
      if (!st) st = rec.toolStart({ id: toolId, name, input });
      if (!st) return null;
      storeResult(st, resultText(result), isError);
      st.ms = Number.isFinite(ms) ? ms : Math.max(0, at() - st.t);
      touch(st);
      return st;
    },
    /** 텍스트 모드 러너처럼 단계가 하나뿐인 실행 — 시작을 남기고 끝낼 함수를 돌려준다. */
    task(name) {
      const st = rec.toolStart({ name, kind: 'task' });
      return (ok = true) => { if (st && st.status === 'run') { st.status = ok ? 'ok' : 'err'; st.ms = Math.max(0, at() - st.t); touch(st); } };
    },
    setModel(m) { if (m) model = String(m); },
    get rev() { return rev; },
    get size() { return steps.length + dropped; },
    get ended() { return ended; },
    /** 끝나면 이 기기에 남는 기록인가(저장 대상 출처 + 단계 1개 이상) — chat()이 traceId를 결과·오류에 실을지 정한다. */
    get kept() { return !!(persist && wsId && slug && steps.length); },
    /** 옛 소비자(상태 파일·활동 이벤트)용 짧은 궤적 — 마지막 n개 도구 단계 { t, stage, detail }. 40개에서 멈추던 step()을 대신한다. */
    compact(n = 40) {
      const tools = steps.filter((s) => s.kind !== 'think');
      return tools.slice(-n).map((s) => ({ t: s.t, stage: stageForTool(s.name), detail: maskSecrets(detailForTool(s.name, s._det ?? {})) }));
    },
    get toolCount() { return steps.filter((s) => s.kind !== 'think').length + dropped; },
    /** 폴링 보기 — v > since인 단계만, 보기 합계 budget 바이트까지. rev는 실은 마지막 단계의 v(못 실은 것은 다음 폴). */
    view(since = 0, budget = POLL_BUDGET_BYTES) {
      const fresh = steps.filter((s) => s.v > since).sort((a, b) => a.v - b.v);
      const out = []; let used = 0; let last = since; let more = false;
      for (const s of fresh) {
        const v = stepView(s);
        const sz = Buffer.byteLength(JSON.stringify(v));
        if (out.length && used + sz > budget) { more = true; break; }
        out.push(v); used += sz; last = s.v;
      }
      return { id, source, startedAt, rev: last, n: steps.length + dropped, dropped, steps: out, more, ended: !!ended };
    },
    /** 최근 n단계 보기(회의실 발언 카드 한눈 보기). */
    tail(n = 6) { return steps.slice(-n).map(stepView); },
    /** 저장 모양(가린 값만 — _det 제외). */
    data() {
      return {
        v: 1, id, slug, source, startedAt, endedAt: ended?.at ?? null, ms: ended ? ended.at - startedAt : at(), ok: ended ? ended.ok : null,
        aborted: !!ended?.aborted, model, rev, n: steps.length + dropped, dropped, capped: false,
        steps: steps.map(({ _det, v, ...s }) => s),
      };
    },
    /** 끝 — 돌던 단계를 닫고(중단이면 stop), 저장 대상이면 파일·index를 쓰고 보존 정리. 두 번 불러도 한 번만. */
    finish({ ok = true, aborted = false } = {}) {
      if (finished) return finished;
      ended = { at: now(), ok: !!ok && !aborted, aborted: !!aborted };
      for (const s of steps) if (s.status === 'run') { s.status = aborted ? 'stop' : ok ? 'ok' : 'err'; s.ms = Math.max(0, ended.at - startedAt - s.t); s.v = ++rev; }
      const m = LIVE.get(liveKey(wsId, slug)); m?.delete(id); if (m && !m.size) LIVE.delete(liveKey(wsId, slug));
      // 단계가 하나도 없는 턴(모델 호출 전 실패 등)은 남기지 않는다 — '0단계' 기록은 볼 것이 없고 디스크만 쓴다
      finished = persist && wsId && slug && steps.length ? saveTrace(wsId, slug, rec.data()).catch((e) => { console.warn(`[argo] 작업 과정 저장 실패(${wsId}/${slug}): ${String(e?.message ?? e).slice(0, 160)}`); return null; }) : Promise.resolve(null);
      return finished;
    },
  };
  if (wsId && slug) {
    const k = liveKey(wsId, slug);
    if (!LIVE.has(k)) LIVE.set(k, new Map());
    LIVE.get(k).set(id, rec);
  }
  return rec;
}

/** 단계 → 폴링 보기(순수). 입력 앞 300자·결과 앞 20줄(1,500자). */
export function stepView(s) {
  const p = previewLines(s.result, PREVIEW_LINES, VIEW_RESULT_CHARS);
  return {
    i: s.i, id: s.id ?? null, kind: s.kind, name: s.name, status: s.status, t: s.t, ms: s.ms, parent: s.parent ?? null,
    input: clip(s.input ?? '', VIEW_INPUT), inputLen: (s.input ?? '').length,
    result: p.text, lines: s.lines || p.lines, cut: !!s.cut,
  };
}

/** 같은 크루의 진행 중 trace 목록(최신 시작 먼저). */
export function liveTraces(wsId, slug) {
  return [...(LIVE.get(liveKey(wsId, slug))?.values() ?? [])].sort((a, b) => b.startedAt - a.startedAt);
}
/** 화면이 볼 trace 고르기 — 보고 있던 id(want)가 살아 있으면 그대로(두 턴이 번갈아 상태 파일을 써도 화면이 튀지 않게), 아니면 상태 파일이 가리키는 것(pointer), 그다음 최신.
    source를 주면 그 출처의 기록만 고른다 — 1:1 화면에 같은 크루의 메신저·루틴 턴 단계가, 회의실 카드에 1:1 단계가 섞이지 않게. */
export function pickLiveTrace(wsId, slug, { want = null, pointer = null, source = null } = {}) {
  const m = LIVE.get(liveKey(wsId, slug));
  if (!m?.size) return null;
  const fits = (t) => !!t && (!source || t.source === source);
  if (want && fits(m.get(want))) return m.get(want);
  if (pointer && fits(m.get(pointer))) return m.get(pointer);
  return liveTraces(wsId, slug).find(fits) ?? null;
}

/* ─── 디스크(끝난 trace) ─── */
const dirOf = (wsId, slug) => join(paths(wsId).root, TRACE_DIR, sanitizeFileSlug(slug));
const fileOf = (wsId, slug, id) => join(dirOf(wsId, slug), `${id}.json`);
const indexOf = (wsId, slug) => join(dirOf(wsId, slug), 'index.json');

/** 200KB 상한으로 줄이기(순수) — 오래된 결과부터 앞 20줄 → 입력 500자 → 생각 500자 → 본문 비우기 → 가운데 단계 제거.
    크기는 저장할 때 쓰는 직렬화(압축 JSON — serializeTrace) 그대로 잰다. 전체를 한 번 재고, 단계별 바이트를 한 번씩 잰 뒤에는 바뀐 단계의 차이만 더하고 뺀다 —
    단계마다 전체를 다시 직렬화하면 단계 수 × 크기라 1000단계 턴의 저장이 수십 초 서버를 멈췄다(검수 2026-10-09: 13KB Write 1000개 32.7초). */
const jsonBytes = (x) => Buffer.byteLength(JSON.stringify(x));
export const serializeTrace = (d) => JSON.stringify(d);
export function shrinkTrace(data, cap = TRACE_CAP_BYTES) {
  if (jsonBytes(data) <= cap) return data;
  const d = { ...data, steps: data.steps.map((s) => ({ ...s })), capped: true };
  // 압축 JSON에서 전체 = 단계 없는 머리 + 단계들 + 사이 쉼표(정확히 같다 — 머리의 "steps":[] 안에 단계가 그대로 들어간다)
  let head = jsonBytes({ ...d, steps: [] });
  const sz = d.steps.map(jsonBytes);
  let sum = sz.reduce((a, b) => a + b, 0);
  const total = () => head + sum + Math.max(0, d.steps.length - 1);
  const passes = [
    (s) => { if (s.kind !== 'think' && s.result && lineCount(s.result) > PREVIEW_LINES) { s.result = previewLines(s.result, PREVIEW_LINES, VIEW_RESULT_CHARS).text; s.cut = true; return true; } return false; },
    (s) => { if (s.input?.length > 500) { s.input = `${s.input.slice(0, 500)}…`; return true; } return false; },
    (s) => { if (s.kind === 'think' && s.result?.length > 500) { s.result = `${s.result.slice(0, 500)}…`; s.cut = true; return true; } return false; },
    (s) => { if (s.input || s.result) { s.input = ''; s.result = ''; s.cut = true; return true; } return false; },
  ];
  for (const pass of passes) {
    for (let i = 0; i < d.steps.length; i += 1) {
      if (!pass(d.steps[i])) continue;
      const nb = jsonBytes(d.steps[i]); sum += nb - sz[i]; sz[i] = nb;
      if (total() <= cap) return d;
    }
  }
  // 그래도 넘으면(단계 제목만으로 상한을 넘는 극단) 가운데부터 뺀다 — 처음과 끝이 가장 쓸모 있다.
  while (d.steps.length > 2 && total() > cap) {
    const mid = Math.floor(d.steps.length / 2);
    d.steps.splice(mid, 1); sum -= sz.splice(mid, 1)[0];
    d.dropped = (d.dropped ?? 0) + 1; head = jsonBytes({ ...d, steps: [] });
  }
  return d;
}

/** 기록 폴더는 주인만(0700) — 다른 계정이 같은 기기를 쓰는 경우의 방어. 이미 있던 폴더도 맞춘다(Windows는 무시). */
async function ensurePrivateDir(wsId, slug) {
  const top = join(paths(wsId).root, TRACE_DIR);
  for (const d of [top, dirOf(wsId, slug)]) {
    await mkdir(d, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await chmod(d, 0o700).catch(() => {});
  }
}

/** 끝난 trace 저장 + index 한 줄 + 보존 정리. 같은 크루의 index 갱신은 프로세스 안에서 한 줄로 세운다. */
export async function saveTrace(wsId, slug, data, { now = Date.now } = {}) {
  if (!TRACE_ID_RE.test(String(data?.id ?? ''))) throw new Error('bad trace id');
  const body = shrinkTrace(data);
  await ensurePrivateDir(wsId, slug);
  await writeJsonAtomic(fileOf(wsId, slug, data.id), serializeTrace(body)); // 상한을 잰 직렬화 그대로 쓴다(들여쓰기 2칸으로 쓰면 디스크 파일이 200KB를 넘었다). 파일 0600(writeJsonAtomic)
  await withLock(`trace-index:${wsId}:${sanitizeFileSlug(slug)}`, async () => {
    const idx = await readJsonLenient(indexOf(wsId, slug), null);
    const items = idx && typeof idx.items === 'object' && idx.items ? idx.items : {};
    const kinds = kindCounts(data.steps); // 줄이기 전 단계로 센다(200KB 상한이 가운데 단계를 빼도 종류 수는 그대로). 1000단계를 넘어 수만 센 단계(dropped)는 종류를 몰라 빠진다 — 합 ≤ n
    items[data.id] = { n: body.n, ms: body.ms, ok: body.ok, at: body.endedAt ?? now(), source: body.source, ...(kinds ? { kinds } : {}) };
    const kept = await pruneTraces(dirOf(wsId, slug), items, { now });
    await writeJsonAtomic(indexOf(wsId, slug), { v: 1, items: kept });
  });
  return body;
}

/** 보존 정리 — 최근 100턴 그리고 30일. 파일 목록 기준(index에 없는 고아 파일도 같은 규칙). 반환: 남긴 index 항목. */
async function pruneTraces(dir, items, { now = Date.now } = {}) {
  // 지우는 대상은 이 모듈이 만든 이름(trace id)만 — 폴더에 다른 파일이 있어도 건드리지 않는다
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json') && TRACE_ID_RE.test(n.slice(0, -5)));
  const rows = await Promise.all(names.map(async (n) => {
    const id = n.slice(0, -5);
    const at = items[id]?.at ?? (await stat(join(dir, n)).then((s) => s.mtimeMs, () => 0));
    return { id, n, at };
  }));
  rows.sort((a, b) => b.at - a.at);
  const cutoff = now() - TRACE_KEEP_DAYS * 86_400_000;
  const keep = new Set(); const drop = [];
  for (const [i, r] of rows.entries()) {
    if (i < TRACE_KEEP_TURNS && r.at >= cutoff) keep.add(r.id); else drop.push(r);
  }
  await Promise.all(drop.map((r) => rm(join(dir, r.n), { force: true }).catch(() => {})));
  return Object.fromEntries(Object.entries(items).filter(([id]) => keep.has(id)));
}

/** 전체 보존 정리 — 모든 회사의 모든 크루 기록 폴더에 같은 규칙(100턴·30일). 새 기록을 저장할 때만 정리하면 쉬는·해고한 크루의 기록이
    30일을 넘어 남는다(검수 2026-10-09) — 서버 시작 때와 하루 한 번 돈다(instrumentation-node). 남은 기록이 없으면 index와 빈 폴더도 지운다.
    지우는 것은 이 모듈이 만든 이름(trace id 파일·index.json)뿐이고, 폴더는 비었을 때만 지운다. 반환: 지운 기록 파일 수. */
export async function pruneAllTraces({ now = Date.now } = {}) {
  const { listCompanyIds } = await import('./hub.mjs'); // hub는 무거운 모듈이라 정리 때만 불러온다
  let removed = 0;
  for (const wsId of await listCompanyIds().catch(() => [])) {
    const top = join(paths(wsId).root, TRACE_DIR);
    const slugs = (await readdir(top, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && e.name === sanitizeFileSlug(e.name) && e.name);
    for (const { name } of slugs) {
      const dir = join(top, name);
      await withLock(`trace-index:${wsId}:${name}`, async () => {
        const before = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json') && TRACE_ID_RE.test(n.slice(0, -5))).length;
        const idx = await readJsonLenient(join(dir, 'index.json'), null);
        const items = idx && typeof idx.items === 'object' && idx.items ? idx.items : {};
        const kept = await pruneTraces(dir, items, { now });
        const after = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json') && TRACE_ID_RE.test(n.slice(0, -5))).length;
        removed += before - after;
        if (!after) {
          await rm(join(dir, 'index.json'), { force: true }).catch(() => {});
          IDX_CACHE.delete(join(dir, 'index.json'));
          await rmdir(dir).catch(() => {}); // 다른 파일이 있으면 그대로 둔다
        } else if (Object.keys(kept).length !== Object.keys(items).length) {
          await writeJsonAtomic(join(dir, 'index.json'), { v: 1, items: kept });
        }
      }).catch(() => {});
    }
  }
  return removed;
}

/** 끝난 trace 읽기(이 기기 파일). 없으면 null. */
export async function readTrace(wsId, slug, id) {
  if (!TRACE_ID_RE.test(String(id ?? ''))) return null;
  return readJsonLenient(fileOf(wsId, slug, id), null);
}

/** 이 기기의 trace 요약 — ids 중 저장된 것만 { id: { n, ms, ok } }. 다른 기기의 traceId는 없으므로 빠진다(=답만 보인다). */
const IDX_CACHE = (globalThis.__argoTraceIdxCache ??= new Map()); // index 경로 → { mtimeMs, items } — 회의실 2.5초 폴이 같은 파일을 매번 파싱하지 않게
async function indexItems(wsId, slug) {
  const f = indexOf(wsId, slug);
  const st = await stat(f).catch(() => null);
  if (!st) { IDX_CACHE.delete(f); return {}; }
  const hit = IDX_CACHE.get(f);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.items;
  const idx = await readJsonLenient(f, null);
  const items = idx && typeof idx.items === 'object' && idx.items ? idx.items : {};
  if (IDX_CACHE.size > 200) IDX_CACHE.clear();
  IDX_CACHE.set(f, { mtimeMs: st.mtimeMs, items });
  return items;
}
export async function traceSummaries(wsId, slug, ids) {
  const want = [...new Set((ids ?? []).filter((x) => TRACE_ID_RE.test(String(x))))];
  if (!want.length) return {};
  const items = await indexItems(wsId, slug);
  return Object.fromEntries(want.filter((id) => items[id]).map((id) => {
    const k = cleanKinds(items[id].kinds); // 옛 index 줄(kinds 없음)은 그대로 { n, ms, ok } — 화면은 'N단계'로 그린다
    return [id, { n: items[id].n, ms: items[id].ms, ok: items[id].ok, ...(k ? { kinds: k } : {}) }];
  }));
}

/* ─── 단계 종류 — Aimee 작업 묶음 요약(renderer/lib/format.ts toolKind·summarizeWork)과 같은 분류 ───
   화면의 접힌 줄 "명령 2개 · 파일 1개 읽음 · 생각"이 이 수를 그린다(유건 요청 2026-12-08 「Aimee 코드 가져다 쓰면 되는걸?」).
   Aimee 규칙: 생각 = think, memory_* = memory, 하위 작업·MCP 도구 = tool, 그 밖은 이름으로(Bash=command, Read=read, Glob·Grep=search,
   WebFetch·WebSearch=web, Write·Edit·NotebookEdit=write), 모르는 이름은 Aimee의 이름 정규식 순서 그대로. */
export const STEP_KINDS = ['think', 'command', 'read', 'search', 'web', 'write', 'memory', 'tool'];
const EXACT_KIND = {
  Bash: 'command', Read: 'read', Glob: 'search', Grep: 'search', LS: 'search',
  WebFetch: 'web', WebSearch: 'web', Write: 'write', Edit: 'write', MultiEdit: 'write', NotebookEdit: 'write',
};
/** 단계 하나의 종류(순수) — STEP_KINDS 중 하나. 어떤 값이 와도 던지지 않는다. */
export function stepKind(step) {
  if (!step || typeof step !== 'object') return 'tool';
  if (step.kind === 'think') return 'think';
  const name = typeof step.name === 'string' ? step.name : '';
  const bare = name.startsWith('mcp__') ? name.split('__').slice(2).join('__') : name; // mcp__서버__도구 → 도구(기억 도구 판정용)
  if (/^memory_/.test(bare)) return 'memory'; // Aimee 노드 기억 도구와 같은 이름 규칙
  if (step.kind === 'task' || /^(agent|goal)_/.test(name)) return 'tool'; // 하위 작업(Task·Agent·TodoWrite)·자체 도구 — Aimee contract agent → tool
  if (Object.hasOwn(EXACT_KIND, name)) return EXACT_KIND[name];
  if (name.startsWith('mcp__')) return 'tool'; // Aimee contract mcp → tool
  const n = name.toLowerCase();
  if (/(bash|shell|exec|command|run|terminal)/.test(n)) return 'command';
  if (/(web|fetch|browse|search_web)/.test(n)) return 'web';
  if (/(grep|glob|search|find|ls|list)/.test(n)) return 'search';
  if (/(read|view|cat|open)/.test(n)) return 'read';
  if (/(write|edit|patch|apply|create|delete|multiedit)/.test(n)) return 'write';
  return 'tool';
}
/** 단계 목록 → 종류별 수(순수). 0인 키는 넣지 않고, 하나도 없으면 null. */
export function kindCounts(steps) {
  if (!Array.isArray(steps)) return null;
  const out = {};
  for (const s of steps) { const k = stepKind(s); out[k] = (out[k] ?? 0) + 1; }
  return Object.keys(out).length ? out : null;
}
/** index에서 읽은 kinds 다듬기 — 아는 키·양의 정수만(손상된 index가 화면에 이상한 값을 넘기지 않게). */
function cleanKinds(k) {
  if (!k || typeof k !== 'object') return null;
  const out = {};
  for (const key of STEP_KINDS) if (Number.isInteger(k[key]) && k[key] > 0) out[key] = k[key];
  return Object.keys(out).length ? out : null;
}

/* ─── 러너별 매핑 ─── */
/** SDK 모양 메시지 하나를 기록기에 싣는다(순수 + 기록기 부작용) — Claude Agent SDK와 네이티브 엔진이 같은 모양을 낸다.
    assistant: thinking 블록 → 생각, tool_use → 도구 시작(입력 전부). user: tool_result → 그 도구의 결과(tool_use_id로 짝).
    parent_tool_use_id가 있으면 하위 에이전트(Task) 안의 단계다. */
export function recordSdkMessage(trace, msg) {
  if (!trace || !msg) return;
  const parent = msg.parent_tool_use_id ?? null;
  const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
  if (msg.type === 'assistant') {
    if (msg.error) return; // SDK가 API 오류를 싣는 합성 메시지 — 크루의 생각·도구가 아니다(chat.mjs said와 같은 규칙)
    for (const b of content) {
      if (b?.type === 'thinking' && typeof b.thinking === 'string') trace.think(b.thinking, { parent });
      else if (b?.type === 'tool_use') trace.toolStart({ id: b.id ?? null, name: b.name, input: b.input ?? {}, parent });
    }
    if (msg.message?.model) trace.setModel(msg.message.model);
  } else if (msg.type === 'user') {
    for (const b of content) {
      if (b?.type === 'tool_result') trace.toolEnd(b.tool_use_id ?? null, { result: b.content, isError: !!b.is_error });
    }
  }
}

/** codex 항목 → 공통 도구 이름·입력(순수). exec JSONL(snake_case)과 app-server(camelCase) 둘 다 받는다.
    이름은 SDK 도구 이름에 맞춘다(Bash·Edit·WebSearch·mcp__서버__도구) — 러너가 달라도 화면 표기·단계 코드가 같게(러너 중립). */
export function codexItemTool(item) {
  const t = String(item?.type ?? '');
  if (t === 'command_execution' || t === 'commandExecution') return { name: 'Bash', input: { command: item.command ?? '' } };
  if (t === 'file_change' || t === 'fileChange') {
    const changes = (item.changes ?? []).map((c) => ({ path: c?.path ?? '', kind: typeof c?.kind === 'string' ? c.kind : c?.kind?.type ?? '' }));
    return { name: 'Edit', input: { file_path: changes.map((c) => c.path).join(', '), ...(changes.length > 1 || changes[0]?.kind ? { changes: changes.map((c) => `${c.kind ? `${c.kind} ` : ''}${c.path}`).join('\n') } : {}) } };
  }
  if (t === 'mcp_tool_call' || t === 'mcpToolCall') return { name: `mcp__${item.server ?? 'mcp'}__${item.tool ?? 'tool'}`, input: item.arguments ?? {} };
  if (t === 'web_search' || t === 'webSearch') return { name: 'WebSearch', input: { query: item.query ?? item.action?.query ?? '' } };
  if (t === 'dynamicToolCall') return { name: String(item.tool ?? 'tool'), input: item.arguments ?? {} };
  if (t === 'todo_list' || t === 'plan') return { name: 'TodoWrite', kind: 'task', input: t === 'plan' ? { plan: item.text ?? '' } : { todos: (item.items ?? []).map((x) => `${x?.completed ? '[x]' : '[ ]'} ${x?.text ?? ''}`).join('\n') } };
  if (t === 'collab_tool_call' || t === 'collabAgentToolCall') return { name: 'Agent', kind: 'task', input: { tool: item.tool ?? '', prompt: item.prompt ?? '' } };
  return null;
}
function codexItemResult(item) {
  const t = String(item?.type ?? '');
  if (t === 'command_execution' || t === 'commandExecution') {
    const out = item.aggregated_output ?? item.aggregatedOutput ?? '';
    const code = item.exit_code ?? item.exitCode;
    return { result: out, isError: (Number.isFinite(code) && code !== 0) || item.status === 'failed' || item.status === 'declined', ms: item.durationMs ?? null };
  }
  if (t === 'mcp_tool_call' || t === 'mcpToolCall') {
    if (item.error) return { result: String(item.error?.message ?? JSON.stringify(item.error)), isError: true, ms: item.durationMs ?? null };
    return { result: resultText(item.result?.content ?? item.result ?? ''), isError: item.status === 'failed', ms: item.durationMs ?? null };
  }
  if (t === 'file_change' || t === 'fileChange') return { result: (item.changes ?? []).map((c) => c?.diff || `${typeof c?.kind === 'string' ? c.kind : c?.kind?.type ?? ''} ${c?.path ?? ''}`.trim()).join('\n'), isError: item.status === 'failed' || item.status === 'declined' };
  if (t === 'dynamicToolCall') return { result: resultText(item.contentItems ?? ''), isError: item.success === false, ms: item.durationMs ?? null };
  if (t === 'todo_list') return { result: (item.items ?? []).map((x) => `${x?.completed ? '[x]' : '[ ]'} ${x?.text ?? ''}`).join('\n'), isError: false };
  if (t === 'plan') return { result: String(item.text ?? ''), isError: false };
  if (t === 'web_search' || t === 'webSearch') return { result: '', isError: false };
  return { result: '', isError: item?.status === 'failed' };
}

/** codex 이벤트 하나를 기록기에 싣는다. exec JSONL({type:'item.started'|'item.updated'|'item.completed', item})과
    app-server 알림({method:'item/started'|'item/completed', params:{item}}) 둘 다. onText(text) = 크루가 이미 말한 글(쓰는 중인 답). */
export function recordCodexEvent(trace, ev, { onText } = {}) {
  if (!trace || !ev) return;
  const kind = ev.type ?? (ev.method ? String(ev.method).replace('/', '.') : '');
  const item = ev.item ?? ev.params?.item;
  if (!item || !/^item\.(started|updated|completed)$/.test(kind)) return;
  const done = kind === 'item.completed';
  const t = String(item.type ?? '');
  if (t === 'reasoning') {
    if (!done) return;
    const text = typeof item.text === 'string' ? item.text : [...(item.summary ?? []), ...(item.content ?? [])].filter((x) => typeof x === 'string').join('\n');
    trace.think(text);
    return;
  }
  if (t === 'agent_message' || t === 'agentMessage') { if (done && typeof item.text === 'string' && item.text.trim()) onText?.(item.text.trim()); return; }
  const tool = codexItemTool(item);
  if (!tool) return;
  const id = item.id ? `codex:${item.id}` : null;
  trace.toolStart({ id, name: tool.name, input: tool.input, kind: tool.kind ?? null });
  if (done) {
    const r = codexItemResult(item);
    trace.toolEnd(id, { result: r.result, isError: r.isError, name: tool.name, ms: r.ms ?? null });
  }
}
