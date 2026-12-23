// 데크 제안(B-2, 2026-12-08 유건 「표 1은 권장안대로 하고, 표 2번도 적용해.」) — 에이전트에게 맡길 만한 다음 일 최대 3개.
//
// 규칙 기반이다 — 모델을 부르지 않는다(사용자 러너 크레딧을 쓰지 않는다. 모델 기반은 비용 결정 뒤 따로).
// 화면 대체 규칙(app/c/[ws]/deck-side.jsx ruleSuggestions: 24시간 안 실패·루틴 없는 에이전트·3일 쉼)에 서버만 아는 신호를 더한다:
//   결재 대기(오래 기다림) · 러너 로그인 만료 · 루틴 실패 · 월 예산 임박 · 단종 모델로 기본 모델 대체 중.
// 순위: 신호 점수(아래 SCORE) → 같은 점수면 최근 것. 종류마다 1개까지 골라 다양하게, 최대 3개.
// id는 같은 데이터면 같다(화면이 숨김을 기억할 수 있게) — 데이터에 새 사건(새 실패 시각 등)이 생기면 id가 바뀌어 다시 보인다.
// 숨김(dismiss): 회사 폴더 .deck-dismissed.json(동기화 대상 — 한 기기에서 숨기면 다른 기기에서도 숨는다, 90일·300개 상한).
// 안전 정지(위임·이어진 턴 상한)는 활동 기록에 남지 않아(chat.mjs는 크루 안내문만 낸다) 신호로 쓰지 않는다.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { paths, loadCompany } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';

export const MAX_SUGGESTIONS = 3;
export const APPROVAL_WAIT_MS = 60 * 60_000;        // 결재가 1시간 넘게 기다리면
export const RETRY_WINDOW_MS = 24 * 60 * 60_000;    // 실패한 일은 24시간 안
export const AUTH_WINDOW_MS = 3 * 24 * 60 * 60_000; // 로그인 만료는 3일 안(그 뒤 성공 턴이 없을 때)
export const ROUTINE_FAIL_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const IDLE_DAYS = 3;
export const BUDGET_WARN = 0.8;
export const CACHE_TTL_MS = 60_000;
export const DISMISS_FILE = '.deck-dismissed.json';
export const DISMISS_KEEP_MS = 90 * 24 * 60 * 60_000;
export const DISMISS_CAP = 300;
export const EVENTS_SCAN = 1000; // 최근 활동 행 — 에이전트별 마지막 턴·실패를 본다

/** 신호 점수 — 클수록 먼저. 사람 손이 필요한 것(결재·로그인·예산 초과) > 고장(루틴·모델) > 다시 하기 > 새 일 제안. */
export const SCORE = Object.freeze({ budgetOver: 95, approval: 90, auth: 85, routineFailed: 70, budget: 65, model: 60, retry: 50, idle: 20, routine: 10 });

const TEXT = Object.freeze({
  'approval.title': ['{name}의 결재 요청을 지금 정할까요?', "Decide on {name}'s approval request now?"],
  'approval.why': ['「{action}」 — {age}째 기다리는 중', '"{action}" — waiting {age}'],
  'approval.act': ['이유 물어보기', 'Ask why'],
  'approval.draft': ['결재 요청 「{action}」이 왜 필요한지, 하지 않으면 어떻게 되는지 세 줄로 설명해 줘.', 'Explain in three lines why the approval request "{action}" is needed and what happens if I decline it.'],
  'auth.title': ['{name}의 {runner} 연결을 다시 할까요?', "Reconnect {name}'s {runner} sign-in?"],
  'auth.why': ['{age} 전 작업이 로그인 만료로 멈췄어요 — 「{gist}」', 'A task stopped {age} ago because the sign-in expired — "{gist}"'],
  'auth.act': ['연결 확인', 'Check connection'],
  'auth.draft': ['로그인을 다시 연결했어. 아까 멈춘 일 「{gist}」을 다시 해 줘.', 'I reconnected the sign-in. Please redo the task that stopped: "{gist}".'],
  'routineFailed.title': ['루틴 「{title}」이 왜 실패했는지 볼까요?', 'Find out why the routine "{title}" failed?'],
  'routineFailed.why': ['{name} · {age} 전 실행 실패 — {detail}', '{name} · run failed {age} ago — {detail}'],
  'routineFailed.act': ['원인 찾기', 'Find the cause'],
  'routineFailed.draft': ['루틴 「{title}」이 마지막 실행에서 실패했어. 원인을 찾고 고칠 방법을 알려 줘.', 'The routine "{title}" failed on its last run. Find the cause and tell me how to fix it.'],
  'budget.title': ['이번 달 지출이 예산의 {pct}%예요. 줄일 방법을 볼까요?', "This month's spending is at {pct}% of the budget. Look at ways to cut it?"],
  'budgetOver.title': ['이번 달 예산을 다 써서 새 작업이 멈췄어요. 어떻게 할까요?', "This month's budget is used up, so new tasks are paused. What should we do?"],
  'budget.why': ['월 예산 대비 {pct}% 사용 — 가장 많이 쓴 에이전트는 {name}', '{pct}% of the monthly budget used — top spender: {name}'],
  'budget.whyNoTop': ['월 예산 대비 {pct}% 사용', '{pct}% of the monthly budget used'],
  'budget.act': ['절약 방법 묻기', 'Ask how to save'],
  'budget.draft': ['이번 달 지출이 예산의 {pct}%야. 남은 기간에 비용을 줄이는 방법을 세 가지로 정리해 줘.', "This month's spending is at {pct}% of the budget. List three ways to cut costs for the rest of the month."],
  'model.title': ['{name}의 모델을 지금 쓸 수 있는 것으로 바꿀까요?', "Switch {name} to a model that's still available?"],
  'model.why': ['{wanted}은(는) {runner}에서 더는 제공되지 않아 기본 모델로 돌고 있어요', '{wanted} is no longer offered on {runner}, so turns use the default model'],
  'model.act': ['모델 바꾸기', 'Change model'],
  'model.draft': ['네 모델 설정({wanted})이 더는 제공되지 않는대. 지금 하는 일에 맞는 모델을 추천해 줘.', 'Your model setting ({wanted}) is no longer offered. Recommend a model that fits your work.'],
  'retry.title': ['{name}의 실패한 일을 다시 시도할까요?', "Retry {name}'s failed task?"],
  'retry.why': ['{age} 전 실패 — 「{gist}」', 'Failed {age} ago — "{gist}"'],
  'retry.act': ['다시 시도', 'Retry'],
  'retry.draft': ['아까 실패한 일 「{gist}」을 다시 해 줘.', 'Please try the failed task again: "{gist}".'],
  'idle.title': ['{name}에게 새 일을 맡겨 볼까요?', 'Give {name} something new to do?'],
  'idle.why': ['{name}이(가) {days}일째 쉬고 있어요', '{name} has been idle for {days} days'],
  'idle.act': ['할 일 묻기', 'Ask for ideas'],
  'idle.draft': ['요즘 회사 상황을 보고 네가 먼저 할 만한 일 세 가지를 제안해 줘.', 'Look at where the company is now and suggest three things you could take on.'],
  'routine.title': ['{name}에게 반복 업무를 맡겨 볼까요?', 'Hand {name} a recurring task?'],
  'routine.why': ['{name}에게 아직 루틴이 없어요', "{name} doesn't have a routine yet"],
  'routine.act': ['루틴 제안 받기', 'Get routine ideas'],
  'routine.draft': ['네 역할에서 매일이나 매주 맡으면 좋을 반복 업무 세 가지를 제안해 줘.', 'Suggest three recurring tasks you could do daily or weekly in your role.'],
});
const t = (lang, key, vars = {}) => TEXT[key][lang === 'en' ? 1 : 0].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const CTRL = new RegExp('[\\u0000-\\u001f\\u007f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+', 'g');
const one = (s, n) => { const v = String(s ?? '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim(); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };
const tsOf = (v) => { const x = typeof v === 'number' ? v : Date.parse(v ?? ''); return Number.isFinite(x) ? x : null; };
const b36 = (n) => Math.max(0, Math.floor(n)).toString(36);
/** 경과 시간 한 낱말 — ko 「3시간」「2일」, en 「3h」「2d」. 1시간 미만은 분. */
export function ageText(msAgo, lang = 'ko') {
  const m = Math.max(0, Math.floor(msAgo / 60_000));
  const [h, d] = [Math.floor(m / 60), Math.floor(m / 1440)];
  if (lang === 'en') return d >= 1 ? `${d}d` : h >= 1 ? `${h}h` : `${Math.max(1, m)}m`;
  return d >= 1 ? `${d}일` : h >= 1 ? `${h}시간` : `${Math.max(1, m)}분`;
}
const isAuthFail = (e) => e.failCode === 'auth_expired' || e.authLost === true || !!e.authFailedRunner;

/** 제안 만들기(순수) — 입력이 같으면 결과가 같다(now 포함). 어떤 모양의 입력에도 던지지 않는다(속성 시험).
    input: { ws, lang, now, agents[{slug,name}], approvals[], routines[], events[](최신순), budgetUsd, monthSpentUsd, topSpender, models[{slug,wanted,runner}], runnerNames{}, dismissed:Set } */
export function buildSuggestions(input = {}) {
  const lang = input.lang === 'en' ? 'en' : 'ko';
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const agents = arr(input.agents).filter((a) => typeof a.slug === 'string' && a.slug);
  const bySlug = new Map(agents.map((a) => [a.slug, a]));
  const nameOf = (slug) => one(bySlug.get(slug)?.name || slug, 40);
  const runnerName = (r) => one(input.runnerNames?.[r] || r, 30);
  const dismissed = input.dismissed instanceof Set ? input.dismissed : new Set();
  const cands = [];
  const add = (kind, score, at, s) => { if (!dismissed.has(s.id)) cands.push({ kind, score, at: at ?? 0, ...s }); };

  // 결재 대기 — 가장 오래 기다린 것 하나(종류마다 1개 규칙이 고른다)
  for (const a of arr(input.approvals)) {
    const at = tsOf(a.createdAt);
    if (a.status !== 'pending' || at == null || now - at < APPROVAL_WAIT_MS || typeof a.id !== 'string') continue;
    const action = one(a.plain?.task || a.action, 60);
    add('approval', SCORE.approval, -at, { id: `approval:${a.id}`, slug: bySlug.has(a.slug) ? a.slug : null,
      title: t(lang, 'approval.title', { name: nameOf(a.slug) }), why: t(lang, 'approval.why', { action, age: ageText(now - at, lang) }),
      act: t(lang, 'approval.act'), draft: t(lang, 'approval.draft', { action }) });
  }

  // 에이전트별 마지막 턴(최신순 입력의 첫 행)
  const lastTurn = new Map();
  for (const e of arr(input.events)) {
    // selfHealed = 다른 러너로 다시 하기 전에 남긴 실패 선기록(chat.mjs) — 그 뒤 결과 행이 정본이라 건너뛴다(다시 하는 동안 거짓 '연결 다시' 제안 방지)
    if (e.type !== 'turn' || typeof e.slug !== 'string' || e.selfHealed === true || lastTurn.has(e.slug)) continue;
    const at = tsOf(e.ts); if (at == null) continue;
    lastTurn.set(e.slug, { e, at });
  }
  for (const [slug, { e, at }] of lastTurn) {
    if (!bySlug.has(slug) || e.ok !== false || e.aborted === true || e.failCode === 'aborted') continue;
    const gist = one(e.gist, 50);
    if (isAuthFail(e) && now - at < AUTH_WINDOW_MS) {
      const runner = String(e.authFailedRunner || e.runner || '');
      add('auth', SCORE.auth, at, { id: `auth:${slug}:${runner}:${b36(at)}`, slug, href: 'settings',
        title: t(lang, 'auth.title', { name: nameOf(slug), runner: runnerName(runner) || (lang === 'en' ? 'runner' : '러너') }),
        why: t(lang, 'auth.why', { age: ageText(now - at, lang), gist }), act: t(lang, 'auth.act'), draft: t(lang, 'auth.draft', { gist }) });
    } else if (!isAuthFail(e) && now - at < RETRY_WINDOW_MS) {
      add('retry', SCORE.retry, at, { id: `retry:${slug}:${b36(at)}`, slug,
        title: t(lang, 'retry.title', { name: nameOf(slug) }), why: t(lang, 'retry.why', { age: ageText(now - at, lang), gist }),
        act: t(lang, 'retry.act'), draft: t(lang, 'retry.draft', { gist }) });
    }
  }

  // 루틴 실패 — 켜진(또는 실행 뒤 저절로 꺼진 1회) 루틴의 마지막 실행이 실패. 목표 하트비트는 자기 끝 알림이 따로 있다
  const routines = arr(input.routines).filter((r) => r.kind !== 'goal');
  for (const r of routines) {
    const at = tsOf(r.lastRun);
    if (r.lastOk !== false || at == null || now - at > ROUTINE_FAIL_WINDOW_MS || !bySlug.has(r.agentSlug) || typeof r.id !== 'string') continue;
    if (r.enabled === false && r.schedule?.type !== 'once') continue; // 사람이 끈 루틴은 제안하지 않는다(1회 예약은 실행 뒤 저절로 꺼진다 — 그 실패는 알린다)
    const title = one(r.title, 40);
    add('routineFailed', SCORE.routineFailed, at, { id: `routine-failed:${r.id}:${b36(at)}`, slug: r.agentSlug, href: 'routines',
      title: t(lang, 'routineFailed.title', { title }), why: t(lang, 'routineFailed.why', { name: nameOf(r.agentSlug), age: ageText(now - at, lang), detail: one(r.lastResult, 60) || '—' }),
      act: t(lang, 'routineFailed.act'), draft: t(lang, 'routineFailed.draft', { title }) });
  }

  // 월 예산 — 80% 이상(100% 이상이면 새 작업이 멈춘 상태라 맨 위)
  const budget = Number(input.budgetUsd), spent = Number(input.monthSpentUsd);
  if (budget > 0 && Number.isFinite(spent) && spent / budget >= BUDGET_WARN) {
    const over = spent >= budget;
    const pct = Math.floor((spent / budget) * 100);
    const top = bySlug.has(input.topSpender) ? input.topSpender : null; // 청구된 지출이 있는 에이전트만 — 없으면 이름을 지어내지 않는다
    const month = new Date(now).toISOString().slice(0, 7);
    add('budget', over ? SCORE.budgetOver : SCORE.budget, now, { id: `budget:${month}:${over ? 100 : 80}`, slug: top ?? agents[0]?.slug ?? null, href: 'settings', // slug = 질문을 넣을 대화(가장 많이 쓴 에이전트, 없으면 첫 에이전트)
      title: over ? t(lang, 'budgetOver.title') : t(lang, 'budget.title', { pct }), why: top ? t(lang, 'budget.why', { pct, name: nameOf(top) }) : t(lang, 'budget.whyNoTop', { pct }),
      act: t(lang, 'budget.act'), draft: t(lang, 'budget.draft', { pct }) });
  }

  // 단종 모델 — 지정한 모델이 러너 목록에서 빠져 기본 모델로 돌고 있다(턴이 modelFallback으로 알리는 것과 같은 판정)
  for (const m of arr(input.models)) {
    if (!bySlug.has(m.slug) || !m.wanted) continue;
    const wanted = one(m.wanted, 40);
    add('model', SCORE.model, 0, { id: `model:${m.slug}:${wanted}`, slug: m.slug, href: 'crew',
      title: t(lang, 'model.title', { name: nameOf(m.slug) }), why: t(lang, 'model.why', { wanted, runner: runnerName(m.runner) }),
      act: t(lang, 'model.act'), draft: t(lang, 'model.draft', { wanted }) });
  }

  // 쉬는 에이전트 — 마지막 턴이 3일 넘게 지났다(기록이 없는 에이전트는 모른다 — 화면 규칙과 같다)
  for (const [slug, { at }] of lastTurn) {
    if (!bySlug.has(slug)) continue;
    const days = Math.floor((now - at) / 86_400_000);
    if (days < IDLE_DAYS) continue;
    add('idle', SCORE.idle, days, { id: `idle:${slug}:${b36(Math.floor(at / 86_400_000))}`, slug,
      title: t(lang, 'idle.title', { name: nameOf(slug) }), why: t(lang, 'idle.why', { name: nameOf(slug), days }),
      act: t(lang, 'idle.act'), draft: t(lang, 'idle.draft') });
  }

  // 루틴 없는 에이전트 — 켜진 루틴(목표 하트비트 포함)이 하나도 없다
  const busy = new Set(arr(input.routines).filter((r) => r.enabled !== false).map((r) => r.agentSlug));
  for (const a of agents) {
    if (busy.has(a.slug)) continue;
    add('routine', SCORE.routine, lastTurn.get(a.slug)?.at ?? 0, { id: `routine:${a.slug}`, slug: a.slug, href: 'routines',
      title: t(lang, 'routine.title', { name: nameOf(a.slug) }), why: t(lang, 'routine.why', { name: nameOf(a.slug) }),
      act: t(lang, 'routine.act'), draft: t(lang, 'routine.draft') });
  }

  cands.sort((x, y) => y.score - x.score || y.at - x.at || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const out = [];
  const usedKinds = new Set();
  for (const c of cands) { if (out.length < MAX_SUGGESTIONS && !usedKinds.has(c.kind)) { usedKinds.add(c.kind); out.push(c); } }
  for (const c of cands) { if (out.length < MAX_SUGGESTIONS && !out.includes(c)) out.push(c); } // 종류가 3개보다 적으면 같은 종류로 채운다
  const ws = typeof input.ws === 'string' ? input.ws : '';
  const hrefOf = (c) => (c.href === 'settings' ? `/c/${ws}/settings` : c.href === 'routines' ? `/c/${ws}/routines` : c.href === 'crew' && c.slug ? `/c/${ws}/crew/${c.slug}` : null);
  // signal = 신호 이름(화면 대체 규칙의 kind와 겹치지 않게 다른 필드 — 화면은 kind가 retry·routine·idle이면 자기 문안을 쓴다)
  return out.map((c) => ({ id: c.id, signal: c.kind, slug: c.slug ?? null, title: c.title, why: c.why, act: c.act, draft: c.draft, ...(hrefOf(c) ? { href: hrefOf(c) } : {}) }));
}

/* ─── 숨김(.deck-dismissed.json, 동기화 대상) ─── */
const dismissFile = (wsId) => join(paths(wsId).root, DISMISS_FILE);
export const SUGGESTION_ID_RE = /^[a-z-]{2,20}:[^\s]{1,160}$/;

async function readDismissed(wsId) {
  const v = await readJson(dismissFile(wsId), null).catch(() => null);
  return v && typeof v.ids === 'object' && v.ids ? v.ids : {};
}

/** 숨김 목록 정리(순수) — 90일 지난 것을 빼고 최신 300개만. */
export function pruneDismissed(ids, now = Date.now()) {
  const rows = Object.entries(ids ?? {}).map(([id, at]) => [id, tsOf(at)]).filter(([id, at]) => SUGGESTION_ID_RE.test(id) && at != null && now - at < DISMISS_KEEP_MS);
  rows.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(rows.slice(0, DISMISS_CAP).map(([id, at]) => [id, new Date(at).toISOString()]));
}

export async function dismissSuggestion(wsId, id, now = Date.now()) {
  if (typeof id !== 'string' || !SUGGESTION_ID_RE.test(id)) throw Object.assign(new Error('invalid suggestion id'), { errorCode: 'suggestion_dismiss_invalid' });
  await withLock(`deck-dismissed:${wsId}`, async () => {
    const ids = await readDismissed(wsId);
    ids[id] = new Date(now).toISOString();
    await writeJsonAtomic(dismissFile(wsId), { ids: pruneDismissed(ids, now) });
  }, { file: dismissFile(wsId), mkParent: false });
  cache.delete(wsId);
}

/* ─── 서버 데이터 읽기 + 캐시 ─── */
const cache = new Map(); // wsId → { key, at, value }
export const suggestionStats = { computes: 0, hits: 0 }; // 시험·측정용
export const _resetSuggestionCacheForTest = () => { cache.clear(); suggestionStats.computes = 0; suggestionStats.hits = 0; };

/** 바뀌면 캐시를 버리는 파일들의 수정 시각 — 결재·루틴·회사 설정·숨김·에이전트 폴더. 활동(턴)은 60초 TTL로만 따라간다(조각 파일이라 stat 대상이 많다). */
async function cacheKey(wsId) {
  const p = paths(wsId);
  const m = await Promise.all([p.company, p.approvals, p.routines, dismissFile(wsId), p.agents].map((f) => stat(f).then((s) => s.mtimeMs, () => 0)));
  return m.join(':');
}

/** 회사 제안 — 캐시(60초 + 관련 파일 수정 시각) 안이면 다시 계산하지 않는다. */
export async function companySuggestions(wsId, { now = Date.now(), ttlMs = CACHE_TTL_MS } = {}) {
  const key = await cacheKey(wsId);
  const hit = cache.get(wsId);
  if (hit && hit.key === key && now - hit.at < ttlMs) { suggestionStats.hits += 1; return hit.value; }
  const value = await computeSuggestions(wsId, now);
  suggestionStats.computes += 1;
  cache.set(wsId, { key, at: now, value });
  return value;
}

async function computeSuggestions(wsId, now) {
  const [{ listAgents }, { loadApprovals }, { loadRoutines }, { readEvents }, { RUNNERS }, catalog] = await Promise.all([
    import('./hub.mjs'), import('./approvals.mjs'), import('./routines.mjs'), import('./events.mjs'), import('./runners/catalog.mjs'), import('./runners/catalog-remote.mjs'),
  ]);
  const company = await loadCompany(wsId);
  const [agents, approvals, routines, events, dismissed] = await Promise.all([
    listAgents(wsId).catch(() => []), loadApprovals(wsId).catch(() => []), loadRoutines(wsId).catch(() => []),
    readEvents(wsId, EVENTS_SCAN).catch(() => []), readDismissed(wsId),
  ]);
  let monthSpentUsd = null, topSpender = null;
  if (Number(company.budgetUsd) > 0) {
    const billing = await import('./billing.mjs');
    const [m, by] = await Promise.all([billing.monthCost(wsId).catch(() => null), billing.monthCostByCrew(wsId).catch(() => [])]);
    monthSpentUsd = m?.costUsd ?? null;
    topSpender = by.find((b) => b.hasCost)?.slug ?? null;
  }
  // 단종 모델 — 모델 목록(원격 덧붙임)을 이 프로세스가 이미 받았을 때만 판정한다(아직이면 새 모델을 단종으로 오판할 수 있다). 네트워크 호출 없음
  const models = [];
  if (catalog.currentOverlay()) {
    for (const a of agents) {
      const runner = a.runner || company.defaultRunner || '';
      if (!RUNNERS[runner]) continue;
      const r = catalog.resolveTurnModel(runner, { explicit: a.model, defaultRunner: company.defaultRunner ?? null, defaultModel: company.defaultModel ?? '', ws: wsId });
      if (r.modelFallback) models.push({ slug: a.slug, wanted: r.modelFallback.wanted, runner });
    }
  }
  const runnerNames = Object.fromEntries(Object.entries(RUNNERS).map(([id, r]) => [id, r.name]));
  return buildSuggestions({ ws: wsId, lang: company.lang, now, agents, approvals, routines, events, budgetUsd: company.budgetUsd, monthSpentUsd, topSpender, models, runnerNames, dismissed: new Set(Object.keys(pruneDismissed(dismissed, now))) });
}
