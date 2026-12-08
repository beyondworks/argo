// 루틴 스케줄러 — 첫 API 호출 시 1회 기동, 매분 전체 워크스페이스의 due 루틴을 실행.
// (nodejs 런타임 라우트에서만 로드되므로 node: 임포트가 안전하다. P1에서 워커로 분리)
import { listCompanyIds } from './hub.mjs';
import { loadRoutines, runRoutine, isDue, recordMissedSlots } from './routines.mjs';
import { CATCHUP_MS } from './routine-time.mjs';
import { isGoal, claimGoal } from './goal-time.mjs'; // 목표 하트비트 선점 — 다음 확인 시각을 실행 전에 옮긴다
import { deliverCrewMail, mailPrompt } from './crewmail.mjs';
import { emitNotify } from './notify.mjs';
import { chat } from './chat.mjs';
import { mirrorCtxFromOrigin, msgrJournal } from './gateway/msgr-handoff.mjs'; // 쪽지 수신 턴의 요청자 사슬(손님 판정 재료)
import { msgrCrewIdBySlug, crewMemoryForMail } from './gateway/msgr.mjs';
const briefingCtx = async (...a) => (await import('./gateway.mjs')).briefingCtx(...a); // 지연 로딩 — 무거운 게이트웨이 모듈은 메신저 밖 쪽지 배달 때만 불러온다(routines.mjs의 briefingCtx 호출과 같은 방식) // 쪽지 수신 크루의 메신저 id — 결재 카드·회신이 수신 크루 이름으로 붙는다
import { readAgentCard } from './persona.mjs';
import { resolveRunner, isCliTurn, runnerCredType } from './runners.mjs';
import { appendTurn } from './thread.mjs';
import { DELEGATION_LIMITS, getTree, isRelaxedStored } from './delegation-limits.mjs'; // 풀린 쪽지의 합계 예산·시작 대화방 스위치(배달 직전 재판정)
import { consolidateBacklog, rollupJournals } from './consolidate.mjs';
import { runHealthChecks } from './runner-health.mjs';
import { runFailureDigest } from './failure-digest.mjs';
import { daemonLease } from './lock.mjs';
import { isCloudLeader, companySyncedSince, syncRunsElsewhere } from './sync.mjs';
import { writeJsonAtomic, readJson } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { paths } from './workspace.mjs';
import { join } from 'node:path';

const CONSOLIDATE_AT = '04:00'; // 새벽 정리 — 사람 뇌의 수면 정리처럼
const CONSOLIDATE_UNTIL_HOUR = 8; // 야간 루프 마감(로컬 08:00) — 그 뒤엔 낮 크루 턴과 러너를 나눠 쓰지 않는다
// 하루 1회 실행 스탬프 — 정각(hhmm===) 일치는 그 1분에 기기가 수면·앱 종료면 그날 정리가 영영 스킵된다.
// "04:00 이후 첫 틱에 아직 오늘 안 돌았으면 실행"으로 캐치업한다(랩탑 현실 대응).
const RUN_STAMP = (wsId) => join(paths(wsId).vault, '.consolidate-run.json');

// 재시도 정책 — 일시적 실패(요청 한도 429·네트워크·LLM JSON 파싱)로 그날 정리가 통째로 날아가던 것을
// 유계 재시도로 회수한다. 무계 재시도는 금지: 워터마크가 성공 후에만 전진하므로 영속적 실패(러너
// 미연결·잔액 0)는 같은 입력으로 같은 실패를 반복한다 — 상한 없이 되돌리면 60초 폴마다 무한
// 재시도가 된다(2026-07-27 검수에서 실증돼 철회한 설계). 상한 4회 + 지수 백오프로 하루 최대
// 3회 재시도, 그 뒤엔 오늘을 포기하고 내일 새 스탬프로 재개한다.
export const CONSOLIDATE_RETRY_MS = [5, 20, 60].map((m) => m * 60_000); // 1·2·3차 실패 후 대기
export const CONSOLIDATE_MAX_ATTEMPTS = CONSOLIDATE_RETRY_MS.length + 1;

/** 지금 기억 정리를 돌릴지 판정(순수) — 돌린다면 **선점으로 기록할 스탬프**, 아니면 null.
    핵심: 선점 시점에 nextRetryAt을 미래로 써둔다. 그래서 실패해도 되돌릴 필요가 없고
    (스탬프는 하루 안에서 단조 전진), 겹친 리더가 그 스탬프를 읽으면 백오프 창에 걸려 스킵한다
    — claimRoutine의 "실행 직전 선점" 성질을 유지하면서 재시도만 얻는다.
    (export: 회귀 테스트용 — 스케줄러 콜백은 단위로 태울 수 없다) */
export function planConsolidate(st, nowMs, today) {
  const s = st ?? {};
  const day = s.day ?? '';
  // 미래 스탬프 — 하루 이내는 기기 간 시계 어긋남으로 보고 양보한다. 그보다 먼 미래는 오염이며,
  // 그대로 두면 정리가 영구 비활성화되고 스스로 못 빠져나온다 → 새 날처럼 재개한다.
  if (day > today) {
    const farFuture = new Date(nowMs + 2 * 86_400_000).toISOString().slice(0, 10);
    if (day <= farFuture) return null;
  }
  const attempt = (n) => ({
    day: today,
    attempts: n,
    // 마지막 시도엔 다음 예약이 없다 — 오늘은 여기서 종료(내일 새 날 분기로 재개)
    nextRetryAt: n < CONSOLIDATE_MAX_ATTEMPTS ? new Date(nowMs + CONSOLIDATE_RETRY_MS[n - 1]).toISOString() : null,
    done: false,
  });
  if (day !== today) return attempt(1);    // 새 날(또는 오염된 먼 미래) — 1차 시도
  if (s.done) return null;                 // 오늘 이미 성공
  const n = Math.min(CONSOLIDATE_MAX_ATTEMPTS, Math.max(0, Math.floor(Number(s.attempts) || 0))); // 오염(음수·소수·NaN) 흡수 — RETRY_MS 인덱스 이탈이 틱 전체를 죽인다
  if (n >= CONSOLIDATE_MAX_ATTEMPTS) return null;                 // 오늘 시도 소진
  if (s.nextRetryAt && nowMs < Date.parse(s.nextRetryAt)) return null; // 백오프 대기 중
  return attempt(n + 1);
}

/** 루프 진행 중 스탬프 연장 — 야간 루프는 청크(≤10분+복구 3분)마다 nextRetryAt을 지금+15분으로 밀어, 다른 기기가 리더가 되거나 앱이
    재기동돼도 "재시도 가능"으로 읽지 않는다(검수 MEDIUM-3: 선점+5분 스탬프가 4시간 루프 중 만료돼 두 번째 루프 → 워터마크 되감기·중복 과금). */
export async function bumpConsolidateClaim(wsId, nowMs, today) {
  return withLock(`consolidate:${wsId}`, async () => {
    let cur = {};
    try { cur = await readJson(RUN_STAMP(wsId), {}); } catch { return; }
    if ((cur.day ?? '') !== today || cur.done) return;
    await writeJsonAtomic(RUN_STAMP(wsId), { ...cur, nextRetryAt: new Date(nowMs + 15 * 60_000).toISOString() });
  });
}

/** 실행 직전 선점 — 락 안에서 읽고 판정하고 쓴다(claimRoutine과 같은 원칙). 반환 = 쓴 스탬프 또는 null. */
export async function claimConsolidate(wsId, nowMs, today) { // export: 회귀 테스트용(스탬프 실제 기록 여부)
  return withLock(`consolidate:${wsId}`, async () => {
    let st = {};
    try { st = await readJson(RUN_STAMP(wsId), {}); } catch { /* 부재/손상 — 오늘 미실행으로 간주 */ }
    const next = planConsolidate(st, nowMs, today);
    if (!next) return null;
    await writeJsonAtomic(RUN_STAMP(wsId), next);
    return next;
  });
}

/** 성공 마킹 — CAS: 스탬프가 아직 오늘 것일 때만 쓴다. RUN_STAMP는 vault 안이라 기기 간 동기화
    대상이고, 자정을 넘겼거나 다른 기기가 새 날 스탬프를 올렸으면 덮어쓰면 안 된다.
    (기기 간 완전 상호배제는 sync의 리스 CAS 몫 — 여기선 마지막 쓰기의 오염만 막는다.) */
export async function markConsolidateDone(wsId, today) { // export: 회귀 테스트용(CAS·attempts 보존)
  return withLock(`consolidate:${wsId}`, async () => {
    let cur = {};
    try { cur = await readJson(RUN_STAMP(wsId), {}); } catch { return; }
    if ((cur.day ?? '') !== today) return;
    await writeJsonAtomic(RUN_STAMP(wsId), { ...cur, done: true, nextRetryAt: null });
  });
}

// 실행 직전 lastRun 선점(원자적 CAS) — 리더 교체·클라우드 리스 45s 지연으로 두 리더가 겹치는 창에서
// 같은 루틴을 각자 실행(이중 과금)하는 것을 막는다. withLock으로 같은 프로세스의 동시 클레임을 직렬화하고,
// 락 안에서 isDue를 재확인해 이미 이 분에 선점된 루틴이면 스킵한다. writeJsonAtomic으로 부분 쓰기 오염을 막는다.
// (기기 간 완전 상호배제는 sync.mjs의 클라우드 리스 CAS 몫 — 여기선 "실행 직전 lastRun 선점"으로 방어한다.)
export async function claimRoutine(wsId, routineId, now) { // export: 회귀 테스트용(두 기기가 같은 파일을 볼 때 한 번만 선점 — goal-heartbeat 시험)
  return withLock(`routines:${wsId}`, async () => {
    const file = paths(wsId).routines;
    let routines;
    try {
      routines = await readJson(file, []); // 손상 시 throw → 아래서 스킵(빈 배열로 덮어써 루틴을 지우지 않는다)
    } catch {
      return false; // 부재/손상 — 이번 주기 스킵, 다음 주기 재시도
    }
    const r = routines.find((x) => x.id === routineId);
    if (!r || !isDue(r, now)) return false; // 락 안 재확인 — 다른 워커가 이미 lastRun을 선점했으면 isDue=false
    if (isGoal(r)) { if (!claimGoal(r, now)) return false; } // 목표 하트비트 — lastRun과 함께 다음 확인 시각·하루 회차·할 일(claim)을 먼저 적는다(같은 회차 두 번 방지)
    else r.lastRun = now.toISOString(); // 선점 마킹 — 경쟁 워커가 이 파일을 다시 읽으면 isDue=false로 걸러진다
    await writeJsonAtomic(file, routines);
    return true;
  }, { file: paths(wsId).routines }); // 프로세스 간 잠금 — routines.mjs(addRoutine·patchRoutine…)와 같은 `<routines.json>.lockd`. 없으면 앱 스케줄러의 선점 쓰기가 CLI가 추가한 루틴을 낡은 목록으로 덮었다(독립 검수 #800 MEDIUM-1)
}

// 진행 중인 기억 정리 — SDK 경로엔 타임아웃이 없어 실행이 백오프(5분)를 넘길 수 있고, 그러면
// 다음 폴이 2차를 선점해 **같은 워크스페이스에서 동시 실행**된다(검수 2026-07-27 HIGH-2:
// consolidate·memory에 락이 없어 LLM 이중 호출·saveNote lost update·워터마크 경쟁). 이 프로세스
// 안의 겹침은 여기서 막고, 기기 간은 리스(isCloudLeader)가 담당한다.
const consolidating = new Set();
const mailDelivering = new Set(); // 회사별 우편 배달 in-flight — 틱 겹침 시 이중 진입 차단(HIGH-4)
const healthChecking = new Set(); // 러너 검진 in-flight(회사별) — 틱 겹침 시 중복 벤더 호출 방지
const digestLastRun = new Map(); // 실패 서명 다이제스트 — 회사별 마지막 실행(시간당 1회, 프로세스 내)
export const DIGEST_TICK_MS = 60 * 60_000;
// `${wsId}/${routineId}` → 시작 시각(ms). 같은 루틴의 실행 겹침 차단(검수 LOW-5). Set이 아니라
// Map인 이유: SDK 러너 턴에는 상한이 없어(수동 정지 핸들뿐, CLI만 cliTimeoutMs 자가 회복) 영영
// 안 끝나는 실행이 가드를 영구 점유하면 그 루틴이 '가동' 표시인 채 다시는 발화하지 않는다(검수
// MEDIUM-2 — LOW-3이 없앤 좀비의 재림). 상한을 넘긴 항목은 stale로 무시해 자가 치유한다 —
// 그 시점의 겹침 위험은 가드 이전 동작과 같다(무방비가 아니라 원상 복귀).
const ROUTINE_STALE_MS = CATCHUP_MS; // isDue의 catch-up 상한과 동일 — 이보다 오래 걸린 실행은 어차피 인접 슬롯이 유실된다(#364 검수: 선언을 임포트로 사실화)
const routineRunning = new Map();

/** due 루틴 실행 — fire-and-forget(LLM 턴을 틱에서 기다리지 않는다). 같은 루틴이 아직 실행 중이면
    (완료 조건 재시도 포함 수 분) 이번 틱은 **선점 없이** 스킵한다 — claimRoutine의 lastRun 선점은
    슬롯 단위라 인접 시각(times:['09:00','09:05'])에서 09:00 실행이 끝나기 전 09:05 슬롯이 due가
    되면 겹쳐 돌 수 있었다(검수 LOW-5 결정적 확인). 스킵된 슬롯은 소비되지 않았으므로 실행이 끝난
    다음 틱이 catch-up으로 자연 회수한다 — 단 catch-up 상한(4h) 안에서만: 그보다 오래 걸린 실행의
    인접 슬롯은 유실된다(가드 이전엔 겹쳐서라도 돌았다 — 의도된 트레이드, 검수 LOW-4 명시).
    가드는 루틴별 — 다른 루틴의 동시 실행은 막지 않는다.
    (export: 회귀 테스트용 — 틱 콜백은 단위로 태울 수 없다. runFn 주입=테스트 전용) */
const orphanLogged = new Set(); // `${wsId}/${routineId}` — 크루 없는 루틴 건너뜀 로그는 프로세스당 한 번

/** 깨어난 시각 — 기동(모듈 로드) 또는 잠자기·멈춤에서 돌아온 첫 틱. 놓친 회차 판정은 그 뒤에 끝난 동기화 사이클이 있어야 한다
    (companySyncedSince). 잠자기 동안 프로세스는 살아 있어 기동 시각만 보면 깨기 전 동기화 결과로 통과해 버린다 — 깨어난 직후 첫 틱과
    첫 동기화 사이클의 순서는 정해져 있지 않다. 판정: 60초 틱 사이 벽시계 간격이 RESUME_GAP_MS를 넘으면 그 틱이 새 깨어난 시각.
    (export: 회귀 테스트용 — 순수 함수, state를 고친다) */
export const RESUME_GAP_MS = 3 * 60_000;
export function noteSchedulerTick(state, nowMs, gapMs = RESUME_GAP_MS) {
  if (state.lastTick && nowMs - state.lastTick > gapMs) state.since = nowMs;
  state.lastTick = nowMs;
  return state.since;
}
const awake = { since: Date.now(), lastTick: 0 };
let missedGateDeferNoted = false; // 판정 보류(다른 프로세스가 동기화) 로그는 프로세스당 한 번 — 틱마다 쓰면 로그만 쌓인다

export async function runDueRoutines(wsId, now, { runFn = runRoutine, awakeSince = awake.since } = {}) {
  // 크루 카드가 없는 루틴(이 수정 전에 해고된 크루 등)은 실행하지 않는다 — 돌리면 "없는 크루" 실패 알림만 간다(F4).
  // 끄지는 않는다: 새 기기에서 동기화가 routines.json을 카드보다 먼저 받는 순간에도 이 판정이 돌아, 끄면 그 상태가 다른 기기로 퍼진다.
  // 끄는 것은 해고(removeAgentCard → disableRoutinesForCrew)라는 사람의 행동에서만 한다. 화면은 '크루 없음'으로 표시한다.
  const orphan = (slug) => readAgentCard(wsId, slug).then(() => false, (e) => e?.code === 'NOT_FOUND');
  const routines = await loadRoutines(wsId);
  // 놓친 회차(catch-up 창 4h를 넘겨 isDue가 다시는 발화하지 않는 슬롯) — 활동 기록·알림에 남기고 다음 실행이 대화 기록에 한 줄을 남긴다.
  // 실행 판정보다 먼저: 같은 틱에 다음 회차가 due면 그 실행이 바로 이 기록을 남긴다. 새로 놓친 회차가 없으면 쓰기·잠금 0(유휴 틱).
  // 실패는 실행을 막지 않는다(기록은 부가 — 루틴 실행이 본 흐름).
  // 동기화가 켜진 기기는 깨어난 뒤 그 회사의 동기화 사이클을 한 번 끝낸 뒤에만 판정한다(검수 MEDIUM): 그 전의 routines.json은 다른 기기가 그동안
  // 실행한 lastRun을 모르는 낡은 사본일 수 있다 — 그 회차를 '꺼져 있어 건너뛰었다'로 알리게 되고, missed 쓰기가 로컬 수정 시각을 최신으로 만들어
  // json 충돌 처리(최근 수정 시각이 이김)가 낡은 사본으로 원격을 덮는다. 미뤄도 잃는 것은 없다 — 판정 기간(7일) 안이면 다음 틱이 남긴다.
  // 같은 데이터 루트를 다른 프로세스가 동기화하면 이 프로세스에는 사이클 결과가 쌓이지 않아 그동안 판정을 미룬다 — 조용히 미루지 않게 프로세스당 한 번 알린다.
  if (companySyncedSince(wsId, awakeSince)) {
    await recordMissedSlots(wsId, routines, now, { hasCrew: async (slug) => !(await orphan(slug)) })
      .catch((e) => console.error(`[argo] 놓친 루틴 회차 기록 실패(${wsId}):`, e.message));
  } else if (!missedGateDeferNoted && syncRunsElsewhere()) {
    missedGateDeferNoted = true;
    console.log('[argo] 놓친 루틴 회차 판정 보류: 같은 데이터 루트를 다른 프로세스가 동기화하고 있어 이 프로세스는 회사 사본이 최신인지 알 수 없습니다 — 이 프로세스가 동기화를 맡을 때까지 놓친 회차를 기록하지 않습니다(루틴 실행은 그대로, 이 안내는 프로세스당 한 번)');
  }
  for (const r of routines) {
    if (!isDue(r, now)) continue;
    const key = `${wsId}/${r.id}`;
    if (await orphan(r.agentSlug)) {
      if (!orphanLogged.has(key)) { orphanLogged.add(key); console.warn(`[argo] 루틴 건너뜀(${key}): 에이전트 "${r.agentSlug}" 카드가 없습니다`); }
      continue;
    }
    const startedAt = routineRunning.get(key);
    if (startedAt != null && now.getTime() - startedAt < ROUTINE_STALE_MS) continue;
    // 실행 직전 lastRun을 원자적으로 선점 — 실패(이미 이 주기에 실행됨)면 스킵해 이중 실행을 막는다
    if (!(await claimRoutine(wsId, r.id, now))) continue;
    console.log(`[argo] 루틴 실행: ${wsId}/${r.title}`);
    const stamp = now.getTime();
    routineRunning.set(key, stamp);
    runFn(wsId, r.id, { scheduled: true }) // scheduled — 선점을 거친 실행이라는 표지(목표 하트비트는 이 길로만 돈다)
      .catch((e) => console.error(`[argo] 루틴 실패 ${r.id}:`, e.message))
      // CAS 삭제 — stale 무시 후 새 실행이 시작된 상태에서 옛 실행이 뒤늦게 끝나며 새 항목을 지우면
      // 그 새 실행이 무방비가 된다. 자기 스탬프일 때만 지운다.
      .finally(() => { if (routineRunning.get(key) === stamp) routineRunning.delete(key); });
  }
}

/** 회사 1건의 러너 검진 발사(fire-and-forget) — 틱에서 떼어낸 이유: 인라인이면 배선 테스트가
    "소스에 문자열이 있다"까지만 볼 수 있어 죽은 코드(if(false))·가드 즉시 해제 변이를 놓친다
    (#380 분리 검수 실증). 반환은 발사 여부(테스트용) — 실행 자체는 기다리지 않는다.
    (export: 회귀 테스트용 — runFn 주입도 테스트 전용) */
export function tickHealthCheck(cid, { runFn = runHealthChecks, inflight = healthChecking } = {}) {
  if (inflight.has(cid)) return false; // 틱 겹침 중복 벤더 호출 방지(가드는 실행 완료까지 유지)
  inflight.add(cid);
  runFn(cid)
    .catch((e) => console.error(`[argo] 러너 검진 오류(${cid}):`, e.message))
    .finally(() => inflight.delete(cid));
  return true;
}

/** 실패 서명 다이제스트 틱 — 시간당 1회(프로세스 내 스로틀), 읽기 전용·벤더 호출 0. 반환 = 실행 여부. */
export function tickFailureDigest(cid, { runFn = runFailureDigest, now = Date.now(), lastRun = digestLastRun, intervalMs = DIGEST_TICK_MS } = {}) {
  if (now - (lastRun.get(cid) ?? 0) < intervalMs) return false;
  lastRun.set(cid, now);
  runFn(cid, { now }).catch((e) => console.error(`[argo] 실패 다이제스트 오류(${cid}):`, e.message));
  return true;
}

/** 풀린 쪽지의 시작 대화방이 지금도 풀려 있는가 — 읽기 실패·모르는 시작점은 false(제한). origin은 합계 예산이 들고 있다({kind:'chat', slug} | {kind:'room'}). */
async function treeOriginRelaxed(cid, origin) {
  try {
    if (origin?.kind === 'room') { const { loadRoom } = await import('./room.mjs'); return isRelaxedStored(await loadRoom(cid)); }
    if (origin?.kind === 'chat' && origin.slug) { const { getDelegationLimit } = await import('./thread.mjs'); return !(await getDelegationLimit(cid, origin.slug)); }
  } catch { /* 읽기 실패 — 제한으로 */ }
  return false;
}

/** 쪽지 배달 턴 한 통 — 스케줄러가 deliverCrewMail에 넘기는 실행기. 메신저발이면 그 채널 문맥, 메신저 밖이면 배달 브리핑의 목적지 범위(briefingCtx)로 돈다.
    (export: 목적지 기준 붙여넣기 행동 테스트 — test/shared-dest-context.test.mjs) */
export async function crewmailTurn(cid, slug, msg, opts) {
  // 사장이 보낸 쪽지(쪽지 API·회의실 참조 — fromRole 'captain', 크루 도구는 이 표지를 넣지 않는다)의 배달 턴은 사장 직접 턴 — from 없이 돈다.
  // 사장 판정을 from 문자열('captain')로 하면 slug가 captain인 크루의 쪽지가 사장으로 둔갑한다(최종 재검수 MEDIUM-1). 프롬프트(mailPrompt)는 msg를 그대로 쓴다.
  if (msg.fromRole === 'captain') opts = { ...opts, from: null };
  // 수신 크루의 유효 러너 판정 — CLI 러너(codex/gemini/antigravity) 턴에는 send_to_crew가
  // 없어 회신 안내가 없는 도구 지시가 된다(분리 검수 MEDIUM 2026-07-28). chat.mjs의 해석
  // (meta.runner → resolveRunner 폴백)과 같은 경로로 근사한다 — chat()이 턴 시점에 재해석
  // 하므로 그 사이 러너 상태가 바뀌면 어긋날 수 있으나, 판정 실패·경합의 기본값은 안내
  // 유지(hasTools:true)라 최악도 기존 동작과 같다.
  let hasTools = true;
  try {
    const { meta } = await readAgentCard(cid, slug);
    const resolved = await resolveRunner(cid, (meta.runner ?? '').toLowerCase() || null);
    hasTools = !isCliTurn(resolved.runner, await runnerCredType(cid, resolved.runner)); // gemini API 키(네이티브)는 도구 있음
  } catch { /* 크루 카드·러너 상태 읽기 실패 — 기본값 유지, 실행은 chat()이 판단 */ }
  // 풀린 쪽지 — 배달 **직전에** 다시 판정한다: ① 합계 예산(tree)을 이 프로세스가 아는가(모르면 제한 — fail-closed) ② 이 풀림을 켠 대화방(시작 대화·회의)이
  // 아직 풀려 있는가(사용자가 그 사이 다시 걸었으면 이미 쌓인 풀린 쪽지도 제한 상태로 배달한다 — 유건 2026-10-01). 메신저발은 스위치 밖.
  const tree = msg.relaxed === true && !msg.msgr ? getTree(msg.tree) : null;
  const relaxed = !!tree && await treeOriginRelaxed(cid, tree.origin);
  // 풀린 쪽지가 재판정에서 제한으로 떨어졌다면(다시 걸었거나 예산 id를 모름) 켜짐 규칙으로 도는데, hop 1·2 쪽지는 켜짐에서도 위임·쪽지 도구가 남아
  // 합계 예산 밖에서 턴을 더 만든다(재검수 2026-10-01 LOW-1: 최대 12턴). 그래서 켜짐 단계 상한까지 hop을 올려 배달한다 — 도구 없음·회신 안내 없음, 더 퍼지지 않는다.
  if (msg.relaxed === true && !msg.msgr && !relaxed) {
    const hop = Math.max(opts.hop ?? msg.hop ?? 0, DELEGATION_LIMITS.on.hop);
    opts = { ...opts, hop }; msg = { ...msg, hop };
  }
  const prompt = mailPrompt(msg, 'ko', { hasTools, relaxed });
  // 메신저에서 시작된 쪽지면 수신 턴도 그 채널 문맥으로(결재·후속 위임이 채널로 미러) — crewId는 수신 크루의 메신저 id
  const mirrorCtx = crewmailMirrorCtx(cid, slug, msg); // 요청자 사슬(손님 판정 재료)을 잇는다 — crewmailMirrorCtx 주석
  if (mirrorCtx?.kind === 'msgr') { const mem = await crewMemoryForMail(mirrorCtx.crewId, mirrorCtx.channelId).catch(() => undefined); if (mem !== undefined) mirrorCtx.orgMemory = mem; } // 서버 기억(규칙) — 쪽지 턴도(검수 #691 M1)
  const t = await chat(cid, slug, prompt, null, { from: opts.from, hop: opts.hop, chain: opts.chain, source: 'crewmail', ...(mirrorCtx ? { mirrorCtx, ...(msg.msgr ? { journal: msgrJournal(msg.msgr.orgId, msg.msgr.channelId, msg.msgr.memoryOff) } : msg.link?.memoryOff === true ? { journal: { off: true } } : {}) } : await briefingCtx(cid, 'crewmail', slug).then((c) => (c ? { mirrorCtx: c } : {}))), ...(relaxed ? { delegationRelaxed: true, delegationTree: tree } : {}) }); // 위임 제한을 푼 대화방에서 시작된 쪽지의 배달 턴은 같은 상한을 이어 받는다(메신저발 제외) // 메신저 밖 쪽지: 배달 브리핑이 공유 목적지로 나가면 그 범위 맥락만 // 메신저발 쪽지의 배달 턴 = 그 채널의 규칙·기억 정책(검수 M-3)
  // 스레드 기록 실패는 무증상으로 삼키지 않는다(분리 검수 MEDIUM — 비용은 나갔는데 화면에 없음)
  await appendTurn(cid, slug, { userMsg: prompt, reply: t.reply, handover: t.handover, sessionId: null, via: 'crewmail', artifacts: t.artifacts, contextScope: t.contextScope, runMeta: t.runMeta })
    .catch((e) => console.error(`[argo] 에이전트 우편 스레드 기록 실패(${cid}/${slug}):`, e.message));
  // 배달 알림 — pushEvent의 crewmail 분기(텔레그램 문안)와 짝(재검 N1 보류 해소). 슬랙은
  // 타입 게이트로 좁혀져 이 이벤트에 반응하지 않는다(과거 event.routine TypeError 경로).
  emitNotify({ type: 'crewmail', wsId: cid, slug, from: msg.from, fromName: msg.fromName, kind: msg.kind, reply: t.reply, id: msg.id, message: msg.message, msgr: msg.msgr ?? null });
}

/** 쪽지 수신 턴의 메신저 맥락 — 메신저에서 시작된 쪽지면 수신 턴도 그 채널 문맥으로(결재·후속 위임이 채널로 미러).
    요청자 사슬(uid·origin·rootAuthor·guest)을 **먼저 펼친다**(mirrorCtxFromOrigin) — 빠지면 손님 사슬(손님 B → 크루 X → 쪽지 → 크루 Y)이
    Y에서 주인 턴으로 되살아나거나(승격), 판정이 맥락을 몰라 주인의 쪽지까지 손님이 된다. 수신 쪽 사실(수신 크루 id·채널 이름)은 뒤에서 덮는다.
    메신저 밖 쪽지는 null. (export: 회귀 테스트용 — 배달 콜백은 ensureScheduler 안의 익명 함수라 직접 돌릴 수 없다) */
export function crewmailMirrorCtx(cid, slug, msg) {
  // 메신저 v2 일에서 보낸 쪽지: 같은 link 범위로 배달한다 — owner 표지가 없으면 손님(isGuestCtx, fail-closed). 결재도 그 일의 범위를 단다
  if (msg.link?.kind === 'link') return { kind: 'scope', scope: { kind: 'link', work: msg.link.work ?? null, room: msg.link.room ?? null, owner: msg.link.owner === true, ...(msg.link.memoryOff === true ? { memoryOff: true } : {}), ...(msg.link.spaceKind ? { space: msg.link.space ?? null, spaceKind: msg.link.spaceKind } : {}), relayed: true } }; // 공간 = 일지 칸, relayed = 전해 받은 일(배달 턴·그 결재 후속은 팀 방 일지 0·방 단위 회수 — link-memory.mjs)
  return msg.msgr?.channelId ? { ...mirrorCtxFromOrigin(msg.msgr), kind: 'msgr', orgId: msg.msgr.orgId, channelId: msg.msgr.channelId, threadRoot: msg.msgr.threadRoot ?? null,
    crewId: msgrCrewIdBySlug(cid, slug, msg.msgr.orgId) ?? null, orgSlug: msg.msgr.orgSlug ?? null, channelName: msg.msgr.channelName ?? '' } : null;
}

/** 틱이 부르는 일 — 기본값이 곧 실제 배선이다. 테스트만 가짜를 넘겨 "어느 일을 리더 게이트 안팎에서 부르는가"를 행동으로 잠근다
    (test/scheduler-tick-wiring.test.mjs). 소스 문자열 단언은 변이(`null &&`·죽은 코드)에 초록이라 게이트가 아니다(Argo CLAUDE.md 인접 회귀 방지 2). */
const TICK_JOBS = { listCompanyIds, runDueRoutines, deliverCrewMail, tickHealthCheck, tickFailureDigest, claimConsolidate, consolidateBacklog, rollupJournals, markConsolidateDone, bumpConsolidateClaim };

/** 스케줄러 틱 한 번 — ensureScheduler의 60초 setInterval 본문을 그대로 옮긴 것. 주입(jobs·now·cloudLeader)은 테스트 전용이다.
    본문은 아래 이름 그대로 부르도록 jobs를 같은 이름으로 펼친다 — 기존 배선 앵커(crewmail·runner-health·failure-digest·consolidate 테스트)가 같은 문장을 본다. */
export async function schedulerTick(lease, { jobs = TICK_JOBS, now: nowAt = null, cloudLeader: leaderAt = null } = {}) {
  const { listCompanyIds, runDueRoutines, deliverCrewMail, tickHealthCheck, tickFailureDigest, claimConsolidate, consolidateBacklog, rollupJournals, markConsolidateDone, bumpConsolidateClaim } = jobs;
  noteSchedulerTick(awake, Date.now()); // 깨어남 판정은 리스와 무관하게 매 틱 — 리더가 아닐 때 잠들었다 깨어나 리더가 돼도 깨어난 시각을 안다
  // 프로세스 단위 단일 실행(daemonLease)은 틱 전체의 전제. 기기 간 단일 실행(isCloudLeader)은
  // **루틴·기억 정리에만** 건다 — 크루 우편함(mail/)은 동기화 제외 기기 로컬 큐(sync.mjs EXCLUDE)라
  // 비리더 기기에서 발신된 쪽지는 그 기기만 배달할 수 있다. 클라우드 리더 게이트를 우편에까지 걸면
  // 비리더 발신분이 attempts 0인 채 영영 미배달(dead-letter로도 못 감)되는 무증상 소실이 된다
  // (architect 검증 2026-07-28). 기기 간 이중 배달은 큐가 로컬이라 구조적으로 불가하고, 같은 기기
  // 안의 중복은 daemonLease + .claimed rename 선점이 이미 막는다.
  if (!lease.isLeader()) return;
  const cloudLeader = leaderAt ?? isCloudLeader();
  try {
    // 틱은 회사 id만 쓴다 — listCompanies()는 크루·기억 md 전체를 파싱해 60초 폴에 비싸고,
    // 우편 배달이 비리더 기기에서도 돌게 되면서(위) 그 비용이 전 기기로 번진다(분리 검수 LOW-1).
    const companyIds = await listCompanyIds();
    const now = nowAt ?? new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const cid of companyIds) {
      // 회사별 오류 격리 — loadRoutines는 손상 routines.json에 의도적으로 throw한다. 틱 단위
      // catch뿐이면 회사 하나의 손상이 뒤 회사 전부의 루틴·우편·정리를 매분 굶긴다(검수 MEDIUM-1).
      try {
        if (cloudLeader) await runDueRoutines(cid, now);
        // 크루 우편 배달 — 비동기 쪽지(send_to_crew)를 수신 크루의 새 턴으로. 회사당 틱 상한은
        // crewmail이 강제. **await 금지**(분리 검수 HIGH-4): LLM 턴을 틱에서 기다리면 다른 회사의
        // 루틴·기억 정리가 밀리고 틱이 겹쳐 이중 배달 조건이 된다 — 루틴과 같은 fire-and-forget +
        // 회사별 in-flight 가드(consolidating 패턴).
        if (!mailDelivering.has(cid)) {
          mailDelivering.add(cid);
          deliverCrewMail(cid, (slug, msg, opts) => crewmailTurn(cid, slug, msg, opts))
            .catch((e) => console.error(`[argo] 에이전트 우편 배달 오류(${cid}):`, e.message))
            .finally(() => mailDelivering.delete(cid));
        }
        // 러너 주기 건강 검진(P1-2 후속) — fire-and-forget. 자체 스로틀(30분·과금 러너 6시간)이
        // 있어 매 틱 호출해도 실제 벤더 호출은 드물다. cloudLeader 게이트 안에 두는 이유: 기기마다
        // 돌면 같은 자격에 대한 과금 검증이 기기 수만큼 곱해진다(#378 검수 지적의 확대판).
        if (cloudLeader) tickHealthCheck(cid);
        // 실패 서명 다이제스트 — 같은 오류가 24h에 N회 반복되면 활동 한 줄(서명당 하루 1회). 검진과 같은 이유로 리더만(기기 수만큼 곱하지 않게).
        if (cloudLeader) tickFailureDigest(cid);
        if (cloudLeader && hhmm >= CONSOLIDATE_AT) {
          const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
          // 진행 중이면 시도 횟수를 태우지 않고 그냥 넘긴다(선점 자체를 하지 않는다)
          const claimed = consolidating.has(cid) ? null : await claimConsolidate(cid, now.getTime(), today);
          if (claimed) {
            consolidating.add(cid);
            const nth = `${claimed.attempts}/${CONSOLIDATE_MAX_ATTEMPTS}회차`;
            console.log(`[argo] 기억 정리: ${cid} (${nth})`);
            // 재시도는 consolidate부터 다시 탄다 — 워터마크가 성공 후에만 전진하므로 이미 정제된
            // 구간은 조기 반환(LLM 호출 0)이고, rollup은 주간 블록 중복 append를 자체 차단한다.
            // 야간 루프 — 잔량 소진·밤당 7MB·08:00·청구 러너 5청크 중 먼저 닿는 것까지 청크를 연속 정리
            const deadline = new Date(now.getFullYear(), now.getMonth(), now.getDate(), CONSOLIDATE_UNTIL_HOUR, 0, 0).getTime();
            consolidateBacklog(cid, { deadlineMs: Math.max(deadline, now.getTime() + 60_000), onChunk: () => bumpConsolidateClaim(cid, Date.now(), today) }) // 08:00 뒤 캐치업이면 최소 1청크
              .then((r) => console.log(`[argo] 기억 정리 끝: ${cid} 청크 ${r.chunks}·${Math.round(r.bytes / 1024)}KB·노트 ${r.notes.length} (${r.stoppedBy})`))
              .then(() => rollupJournals(cid)) // 정제가 소화한 일지만 주간으로 접힌다
              .then(() => markConsolidateDone(cid, today))
              .catch((e) => console.error(
                `[argo] 기억 정리 실패 ${cid} (${nth}, 다음 재시도 ${claimed.nextRetryAt ?? '없음 — 오늘은 종료'}):`, e.message))
              .finally(() => consolidating.delete(cid));
          }
        }
      } catch (e) {
        console.error(`[argo] 스케줄러 회사 처리 실패(${cid}):`, e.message);
      }
    }
  } catch (e) {
    console.error('[argo] 스케줄러 오류:', e.message);
  }
}

export function ensureScheduler() {
  if (globalThis.__argoScheduler) return;
  globalThis.__argoScheduler = true;
  const lease = daemonLease('scheduler'); // Next 멀티 워커에서도 실행 주체는 하나만
  console.log('[argo] 루틴 스케줄러 시작 (60s 폴)');
  setInterval(() => schedulerTick(lease), 60_000); // 오류 처리 범위는 종전 콜백과 같다 — 회사별·틱 단위 try가 schedulerTick 안에 그대로 있다
}
