// 업무 현황 — Lean Office 「업무 현황」(src/pages/WorkStatus.jsx·core/work-board-model.js)과 같은 틀을 Argo 에이전트에 맞춘다
// (유건 2026-12-09 「lean-office에 있는 '업무 현황'을 '결재 대기' 아래에 넣고 … 아르고 에이전트들이 작업하는 현황 실시간으로 확인 가능한 상태」).
// 입력은 이미 있는 API 세 개: /tasks(지금 도는 턴 + 최근 끝난 일), /approvals(결재), /api/companies/{ws}(에이전트 목록).
// 묶음: 요약 칸 3장(일하는 중·확인 필요·연결) → 회신하지 않은 결론(끝난 일, 날별) → 확인이 필요한 일 → 지금 일하는 중 → 다음 지시를 기다리는 에이전트.

const DAY = 86_400_000;
const KST_OFFSET = 9 * 3600_000;

/** 턴 출처 → 자리 이름 키(화면이 번역) */
export function placeKey(source) {
  const s = String(source ?? '');
  if (s === 'room') return 'status.place.room';
  if (s === 'routine') return 'status.place.routine';
  if (s === 'delegate') return 'status.place.delegate';
  if (s === 'compete') return 'status.place.compete';
  return 'status.place.chat';
}

/** KST 날짜(YYYY-MM-DD) */
export function kstDay(ts) {
  const d = new Date(new Date(ts).getTime() + KST_OFFSET);
  return d.toISOString().slice(0, 10);
}

/** 날별 묶음 — 오래된 날이 위, 같은 날 안은 시간순(오피스 byKstDay와 같은 순서) */
export function byKstDay(items) {
  const m = new Map();
  for (const it of [...items].sort((a, b) => new Date(a.ts) - new Date(b.ts))) {
    const k = kstDay(it.ts);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return [...m].map(([day, list]) => ({ day, items: list }));
}

/**
 * @param {{ running?: any[], recent?: any[] }} tasks
 * @param {any[]} approvals
 * @param {{slug:string,name:string,role?:string}[]} agents
 * @param {{ now?: number, acked?: Set<string> }} opt
 */
export function buildBoard(tasks, approvals, agents, { now = Date.now(), acked = new Set() } = {}) {
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug ?? '';
  const running = (tasks?.running ?? []).map((r) => {
    const steps = Array.isArray(r.steps) ? r.steps : [];
    return {
      id: `run:${r.slug}`, slug: r.slug, name: r.name ?? nameOf(r.slug), stage: r.stage ?? 'runner', detail: r.detail ?? '',
      place: placeKey(r.source), steps, startedAt: r.startedAt ?? null, seen: r.ts ?? now,
      partial: String(r.partial ?? '').trim().split('\n').filter(Boolean).slice(-1)[0] ?? '',
    };
  });
  const pending = (approvals ?? []).filter((a) => (a.status ?? 'pending') === 'pending');
  const waitingSlugs = new Set(pending.map((a) => a.slug));
  // 결재에 걸린 에이전트는 「확인이 필요한 일」로 — 오피스처럼 같은 사람이 두 묶음에 겹치지 않게
  const working = running.filter((r) => !waitingSlugs.has(r.slug));
  const waiting = pending.map((a) => ({
    id: `ap:${a.id}`, approvalId: a.id, slug: a.slug, name: nameOf(a.slug), title: a.plain?.task || a.action || '',
    why: a.plain?.purpose || a.reason || '', at: a.createdAt ?? null, raw: a,
  }));
  // 회신하지 않은 결론 = 최근 끝난 일(24시간 안) 중 아직 확인하지 않은 것
  const conclusions = (tasks?.recent ?? [])
    .filter((e) => e.slug && e.ts && now - new Date(e.ts).getTime() < DAY)
    // 본문 = 에이전트 답 요약(answer, 서버 #1235) — 없으면 지시 앞부분(gist). 확인은 서버 표지(acked)와 이 기기 기억을 함께 본다
    .map((e) => ({ id: `${e.slug}:${e.ts}`, ts: e.ts, slug: e.slug, name: nameOf(e.slug), body: e.answer || e.gist || '', ok: e.ok !== false, place: placeKey(e.source), type: e.type, acked: e.acked === true }))
    .filter((c) => !c.acked && !acked.has(c.id));
  const busy = new Set([...running.map((r) => r.slug), ...waitingSlugs]);
  const lastSeen = new Map();
  for (const e of tasks?.recent ?? []) if (e.slug) lastSeen.set(e.slug, Math.max(lastSeen.get(e.slug) ?? 0, new Date(e.ts).getTime()));
  const idle = agents.filter((a) => !busy.has(a.slug)).map((a) => ({ id: `idle:${a.slug}`, slug: a.slug, name: a.name, seen: lastSeen.get(a.slug) ?? null }));
  return {
    working, waiting, idle, conclusions,
    stats: {
      working: working.length, withSteps: working.filter((r) => r.steps.length).length,
      waiting: waiting.length,
      agents: agents.length, idle: idle.length,
    },
  };
}
