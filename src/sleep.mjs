// 잠자기(방해 금지) — 데크의 잠자기 단추(B-4, 2026-12-08 유건 「표 1은 권장안대로 하고, 표 2번도 적용해.」)의 서버 상태.
//
// 무엇: 잠자는 동안 사용자에게 가는 알림(텔레그램·슬랙의 결재 요청·루틴 결과·장시간 작업·동료 쪽지·받은 서류함)을 보내지 않고 미뤘다가,
//       깨면 미룬 것을 **한 번의 요약**으로 보낸다. 에이전트 일(턴·루틴·결재 등록)은 그대로 돈다 — 알림 배달만 미룬다.
// 저장:
//  - 상태 = company.json의 sleep { since, until } (회사 설정과 같은 자리 — 동기화로 다른 기기에도 간다. 충돌은 company.json의 기존 규칙(원격 정본)).
//    깨면 { wokeAt, lastSince }만 남긴다. until이 지나면 쓰지 않고 읽을 때 깬 것으로 본다(sleepView) — 깨우기용 주기 쓰기 없음.
//  - 미룬 알림 = 회사 폴더의 .gateway-sleep-deferred.json(기기 로컬 — 동기화 EXCLUDE '.gateway' 접두, 크루 셸 차단 '.gateway-' 접두).
//    알림은 그 이벤트가 난 기기의 게이트웨이가 보내므로(gateway.mjs "1회 발생 = 1회 발송") 미룬 목록도 그 기기에 둔다.
//    한 항목은 넣을 때 한 번, 꺼낼 때(takeDeferred) 파일째 비워서 한 번 — 같은 항목이 두 요약에 들어가지 않는다.
// 메신저(아르고 메신저)로 가는 알림은 여기서 미루지 않는다 — 메신저는 별도 제품이고(본체·메신저 발행 분리), 요약 문안·푸시 미루기는 메신저 쪽 변경이 필요하다.
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { paths, updateCompany } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';

export const SLEEP_DEFERRED_FILE = '.gateway-sleep-deferred.json';
export const SLEEP_MAX_MS = 30 * 24 * 60 * 60_000; // until 상한 30일 — 잘못 넣은 먼 미래 값이 알림을 영영 막지 않게
export const DEFERRED_CAP = 1000; // 미룬 항목 상한 — 넘으면 가장 오래된 것부터 개수만 남긴다(dropped)
/** 미룰 수 있는 알림 종류 — 텔레그램·슬랙으로 나가는 브리핑·결재 카드. 결재 후속(approval_followup)·카드 정리(approval_resolved)·
    그룹 위임 미러(delegate)는 사용자가 방금 한 행동·대화의 이어짐이라 미루지 않는다. */
export const SLEEP_DEFERRABLE = Object.freeze(['approval', 'routine', 'job', 'crewmail', 'inbox']);

const deferredFile = (wsId) => join(paths(wsId).root, SLEEP_DEFERRED_FILE);
const lockKey = (wsId) => `sleep-deferred:${wsId}`;
const lockDeferred = (wsId, fn) => withLock(lockKey(wsId), fn, { file: deferredFile(wsId) });

const ms = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
};
const iso = (t) => (t == null ? null : new Date(t).toISOString());

/** 화면·판정이 보는 상태(순수) — { sleeping, since, until, last }. until이 지났으면 깬 것(쓰기 없이). last = 마지막으로 깬 잠 { since, wokeAt }. */
export function sleepView(company, now = Date.now()) {
  const s = company?.sleep;
  const since = ms(s?.since);
  const until = ms(s?.until);
  if (since != null && (until == null || until > now)) return { sleeping: true, since: iso(since), until: iso(until), last: null };
  if (since != null) return { sleeping: false, since: null, until: null, last: { since: iso(since), wokeAt: iso(until) } }; // until이 지나 저절로 깸
  const lastSince = ms(s?.lastSince), wokeAt = ms(s?.wokeAt);
  return { sleeping: false, since: null, until: null, last: lastSince != null && wokeAt != null ? { since: iso(lastSince), wokeAt: iso(wokeAt) } : null };
}

export const isSleeping = (company, now = Date.now()) => sleepView(company, now).sleeping;

/** POST 본문 검증(순수) — { ok, sleeping, until } | { ok:false, code }. until은 ISO 문자열 또는 ms 숫자, 지금보다 뒤·30일 안. */
export function parseSleepBody(body, now = Date.now()) {
  if (!body || typeof body !== 'object' || typeof body.sleeping !== 'boolean') return { ok: false, code: 'sleep_invalid' };
  if (!body.sleeping) return { ok: true, sleeping: false, until: null };
  if (body.until == null || body.until === '') return { ok: true, sleeping: true, until: null };
  const until = ms(body.until);
  if (until == null || until <= now || until - now > SLEEP_MAX_MS) return { ok: false, code: 'sleep_until_invalid' };
  return { ok: true, sleeping: true, until };
}

/** 잠자기 켜기·끄기 — company.json 잠금 안에서. 이미 자는 중에 다시 켜면 since는 그대로(요약 창의 시작), until만 바꾼다.
    반환 { view, woke } — woke = 이번 호출로 깼는가(요약을 보낼 때). */
export async function setSleep(wsId, { sleeping, until = null }, now = Date.now()) {
  let woke = false;
  const company = await updateCompany(wsId, (cur) => {
    const v = sleepView(cur, now);
    if (sleeping) return { sleep: { since: v.sleeping ? v.since : iso(now), until: iso(until) } };
    woke = v.sleeping;
    if (v.sleeping) return { sleep: { lastSince: v.since, wokeAt: iso(now) } };
    return { sleep: v.last ? { lastSince: v.last.since, wokeAt: v.last.wokeAt } : null }; // 이미 깸(until 지남 포함) — 남은 since를 정리
  });
  return { view: sleepView(company, now), woke };
}

/* ─── 미룬 알림 목록(기기 로컬) ─── */

const CTRL = new RegExp('[\\u0000-\\u001f\\u007f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+', 'g'); // 줄바꿈·제어·양방향 제어 문자(approvals.mjs와 같은 집합)
const clip = (s, n) => { const t = String(s ?? '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** 알림 이벤트 → 미룬 항목(순수). 요약 한 줄에 필요한 것만 — 본문 전체(크루 보고)는 싣지 않는다(앱 활동·대화에 이미 있다). */
export function deferredEntry(event, now = Date.now(), { channels } = {}) {
  const e = { type: String(event?.type ?? ''), at: iso(now) };
  if (e.type === 'approval') Object.assign(e, { slug: event.item?.slug ?? null, approvalId: event.item?.id ?? null, action: clip(event.item?.plain?.task || event.item?.action, 80) });
  else if (e.type === 'routine') Object.assign(e, { slug: event.routine?.agentSlug ?? null, title: clip(event.routine?.title, 60), ok: event.ok !== false, ...(event.phase ? { phase: String(event.phase) } : {}) });
  else if (e.type === 'job') Object.assign(e, { slug: event.slug ?? null, title: clip(event.title, 60), ok: event.ok !== false });
  else if (e.type === 'crewmail') Object.assign(e, { slug: event.slug ?? null, from: event.from ?? null, fromName: event.fromName ? clip(event.fromName, 40) : null });
  else if (e.type === 'inbox') Object.assign(e, { slug: event.slug ?? null, title: clip(event.file, 60) });
  if (channels) e.channels = [...channels];
  return e;
}

export const hasDeferred = (wsId) => existsSync(deferredFile(wsId));

async function readDeferred(wsId) {
  const v = await readJson(deferredFile(wsId), null).catch(() => null); // 손상은 readJson이 .corrupt 백업 — 알림 요약이라 빈 목록으로 진행
  return v && Array.isArray(v.items) ? { items: v.items, dropped: Number(v.dropped) || 0 } : { items: [], dropped: 0 };
}

/** 미룬 항목 하나 넣기 — 상한을 넘으면 오래된 것부터 개수로만 남긴다. */
export async function deferNotice(wsId, entry) {
  return lockDeferred(wsId, async () => {
    const cur = await readDeferred(wsId);
    cur.items.push(entry);
    const over = cur.items.length - DEFERRED_CAP;
    if (over > 0) { cur.items.splice(0, over); cur.dropped += over; }
    await writeJsonAtomic(deferredFile(wsId), cur);
    return cur.items.length + cur.dropped;
  });
}

/** 미룬 목록을 꺼내고 파일을 지운다(한 번만 꺼내진다). 없으면 { items: [], dropped: 0 }. */
export async function takeDeferred(wsId) {
  if (!hasDeferred(wsId)) return { items: [], dropped: 0 };
  return lockDeferred(wsId, async () => {
    const cur = await readDeferred(wsId);
    await rm(deferredFile(wsId), { force: true });
    return cur;
  });
}

/** 보내기 전 단계에서 실패했을 때 되돌려 넣는다(아무 데도 안 나갔을 때만 — 일부라도 나갔으면 되돌리지 않는다: 두 번 요약 금지). */
export async function restoreDeferred(wsId, taken) {
  if (!taken?.items?.length && !taken?.dropped) return;
  await lockDeferred(wsId, async () => {
    const cur = await readDeferred(wsId);
    const items = [...taken.items, ...cur.items];
    const over = Math.max(0, items.length - DEFERRED_CAP);
    await writeJsonAtomic(deferredFile(wsId), { items: items.slice(over), dropped: cur.dropped + (taken.dropped ?? 0) + over });
  });
}

/* ─── 깬 뒤 요약 한 통(순수) ─── */

const T = {
  head: ['[잠자는 동안 미룬 알림 {n}건]', '[{n} notifications held while you were asleep]'],
  approval: ['결재 요청 · {who}: {action}', 'Approval request · {who}: {action}'],
  approvalReply: ['  → "승인 {id}" 또는 "거절 {id}"로 회신', '  → Reply "승인 {id}" (approve) or "거절 {id}" (reject)'],
  approvalDone: ['  (이미 처리됨)', '  (already handled)'],
  routine: ['루틴 · {title}', 'Routine · {title}'],
  job: ['장시간 작업 · {title}', 'Long task · {title}'],
  crewmail: ['동료 쪽지 · {from} → {to}', 'Agent mail · {from} → {to}'],
  inbox: ['받은 서류함 · {title}', 'Inbox · {title}'],
  failed: [' (실패)', ' (failed)'],
  more: ['그 밖에 {n}건', '{n} more'],
  tail: ['자세한 내용은 아르고 앱의 활동·대화에서 볼 수 있습니다.', 'See the Argo app (Activity and chats) for details.'],
};
const tr = (lang, k, vars = {}) => T[k][lang === 'en' ? 1 : 0].replace(/\{(\w+)\}/g, (_, v) => String(vars[v] ?? ''));
export const SUMMARY_LINES_MAX = 30;

/** 요약 본문 — names: slug → 이름, pending: 아직 대기 중인 결재 id 집합(없으면 모두 대기로 본다). 항목 수 = items + dropped. */
export function sleepSummaryText({ items = [], dropped = 0 } = {}, { lang = 'ko', names = {}, pending = null } = {}) {
  const name = (s) => names[s] ?? s ?? '';
  const lines = [tr(lang, 'head', { n: items.length + dropped })];
  let shown = 0;
  for (const it of items) {
    if (shown >= SUMMARY_LINES_MAX) break;
    shown += 1;
    const fail = it.ok === false ? tr(lang, 'failed') : '';
    if (it.type === 'approval') {
      lines.push(`· ${tr(lang, 'approval', { who: name(it.slug), action: it.action ?? '' })}`);
      if (it.approvalId) lines.push(pending && !pending.has(it.approvalId) ? tr(lang, 'approvalDone') : tr(lang, 'approvalReply', { id: it.approvalId }));
    } else if (it.type === 'routine') lines.push(`· ${tr(lang, 'routine', { title: it.title ?? '' })}${fail}`);
    else if (it.type === 'job') lines.push(`· ${tr(lang, 'job', { title: it.title ?? '' })}${fail}`);
    else if (it.type === 'crewmail') lines.push(`· ${tr(lang, 'crewmail', { from: it.fromName ?? name(it.from), to: name(it.slug) })}`);
    else if (it.type === 'inbox') lines.push(`· ${tr(lang, 'inbox', { title: it.title ?? '' })}`);
    else lines.push(`· ${it.type}`);
  }
  const rest = items.length - shown + dropped;
  if (rest > 0) lines.push(`· ${tr(lang, 'more', { n: rest })}`);
  lines.push('', tr(lang, 'tail'));
  return lines.join('\n');
}
