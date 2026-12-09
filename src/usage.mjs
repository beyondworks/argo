// 토큰 사용량 — 턴마다 usage.jsonl에 append, 대시보드용 집계를 제공한다.
// 효율 지표(팩트 기준): ① 캐시 적중률(높을수록 같은 맥락을 싸게 재사용 — 캐시 읽기는 정가의 ~1/10)
// ② 턴당 비용. 입력≫출력은 에이전트 작업의 정상 형태(근거를 읽고 짧게 생성)다.
import { appendFile } from 'node:fs/promises';
import { ledgerAppendPath, readLedgerLines } from './ledger.mjs'; // 파일 위치(옛 usage.jsonl 또는 기기·월 조각)의 단일 관문

/** SDK result 메시지의 usage를 한 줄로 기록. kind: 'chat' | 'hire' | 'delegate'(from=위임한 크루) | 'assistant'(옛 능동 비서 기록 — work: 그 일의 이름, fail: 실패 종류. 2026-10-13 기능을 지운 뒤에는 새로 쓰지 않는다). */
export async function appendUsage(wsId, { kind, slug, from, runner, model, usage, costUsd, ms, tools, billed, work, fail }) {
  if (!usage) return;
  const row = {
    ts: new Date().toISOString(),
    kind, slug: slug ?? '',
    ...(from ? { from } : {}),
    ...(runner ? { runner } : {}), // 러너 명시 기록 — 모델명 파싱 대신 이 값이 정본
    ...(model ? { model } : {}),
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheCreate: usage.cache_creation_input_tokens ?? 0,
    costUsd: costUsd ?? null,
    // 청구 여부 — 턴 시점의 사실을 **양방향 명시 각인**한다(검수 2026-07-27 HIGH-3):
    // true=API 키 턴(실지출), false=구독 턴. 각인된 행은 이후 자격을 바꿔도 안 변한다 —
    // 달 중간 구독 전환 시 이미 나간 금액이 증발하고 예산 상한이 리셋되는 역방향 오표시 차단.
    // 필드 없는 레거시 행만 rowBilled의 현재-자격 휴리스틱이 판정한다(시간이 갈수록 적용 0 수렴).
    ...(billed === false ? { billed: false } : billed === true ? { billed: true } : {}),
    ms: ms ?? null,
    ...(tools && Object.keys(tools).length ? { tools } : {}),
    ...(typeof work === 'string' && work ? { work } : {}),
    ...(typeof fail === 'string' && fail ? { fail } : {}),
  };
  try {
    await appendFile(await ledgerAppendPath(wsId, 'usage', row.ts), `${JSON.stringify(row)}\n`);
  } catch { /* 기록 실패가 턴을 막으면 안 된다 */ }
}

/** 행의 러너 도출(순수) — 명시 runner 필드가 정본, 없는 구행은 모델명에서 폴백.
    (monthCostByRunner에 있던 규칙을 승격 — 청구 판정이 행 단위로 이 값을 쓴다.) */
export function rowRunner(r) {
  if (r.runner) return String(r.runner);
  const m = String(r.model ?? '');
  if (m.includes(':')) return m.split(':')[0];
  if (/^glm/i.test(m)) return 'glm';
  return 'claude';
}

/** 행 단위 청구 판정(순수) — **이 판정이 모든 금액 표면의 단일 진실이다** (2026-07-27 확정).
    billedMap = { 러너id: 현재 자격이 apikey인가 } (billing.mjs가 만든다).
    - billed === false 행(구독 턴 명시)은 항상 비청구.
    - map이 있으면: 그 행의 러너가 **지금 API 키로 연결돼 있을 때만** 청구로 본다.
      과거 행의 표지 유무에 기대지 않는다 — v0.1.29의 "옛 행은 청구로 본다"는 소급 보수가
      구독 전용 회사에 잔존 금액을 계속 표시하는 신고를 낳았다(실사용 2026-07-26·27).
      자격이 없거나 모르는 러너는 비청구(돈이 나갈 경로가 없다) — 오해 방향으로 죽지 않는다.
    - map이 없으면(구 경로·테스트): 이전 동작 유지. 프로덕션 소비자는 billing.mjs를 통해서만
      집계를 쓰도록 트립와이어가 강제한다. */
export const rowBilled = (r, billedMap) =>
  r.billed === false ? false
  : r.billed === true ? true // 턴 시점 각인이 최우선 — 자격 전환에도 과거 실지출은 불변(HIGH-3)
  : !billedMap ? true : billedMap[rowRunner(r)] === true;

/** 기기 로컬 날짜 'YYYY-MM-DD'(ts 없음·깨진 값은 '') — "오늘"·"이번 달" 경계의 단일 정본. 앱 서버(사이드카·상주)는 사용자 PC에서
    돌고 행의 ts는 UTC ISO라, toISOString 경계면 한국은 오전 9시에 날이 바뀌고 1일 0~9시 턴이 지난달·월 예산에 잡혔다(K40). */
const localDay = (at) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function readRows(wsId) {
  try {
    return (await readLedgerLines(wsId, 'usage')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; /* 아직 기록 없음 */ }
}

/** 활동 피드 — 모든 턴(대화·위임·루틴·메신저·영입)을 최신순으로. */
export async function readActivity(wsId, limit = 60) {
  const rows = await readRows(wsId);
  // costUsd는 내보내지 않는다 — 소비자 0건 실측(검수 2026-07-27 LOW-7). 활동 피드에 금액이
  // 필요해지면 billing.mjs 게이트를 태워야 한다(원값 노출은 단일 판정 밖의 표면을 만든다).
  return rows.slice(-limit).reverse().map((r) => ({
    ts: r.ts, kind: r.kind, slug: r.slug, from: r.from ?? null,
    ms: r.ms ?? null, output: r.output ?? 0,
  }));
}

/** 위임 이력 — 그래프 크루↔크루 엣지·활동 피드의 원천. 최신순. */
export async function readDelegations(wsId, limit = 30) {
  const rows = await readRows(wsId);
  return rows
    .filter((r) => r.kind === 'delegate' && r.from && r.slug)
    .slice(-limit)
    .reverse()
    .map((r) => ({ ts: r.ts, from: r.from, to: r.slug, ms: r.ms ?? null }));
}

export async function readUsageSummary(wsId, billedMap) {
  const rows = await readRows(wsId);

  const today = localDay(Date.now());
  const month = today.slice(0, 7);
  // subTurns = 구독(OAuth) 연결로 돈 턴. SDK는 이런 턴에도 정가 상당액을 리포트하지만 **청구되지 않는다** —
  // 그대로 더해 보여주면 "구독료 안인지 추가 청구인지 헷갈린다"가 된다(실사용 신고 2026-07-26).
  // 금액에서 빼고 개수만 세어, 화면이 "얼마 나갔다"와 "구독으로 썼다"를 구분해 말할 수 있게 한다.
  // 청구/구독 판정은 rowBilled(단일 진실 — 현재 자격 기준) 하나만 쓴다.
  // uncounted = 청구되는데 금액을 모르는 턴(CLI 러너·네이티브 엔진은 costUsd: null) — 추정하지 않고 개수만 센다(D4).
  const agg = () => ({ turns: 0, input: 0, output: 0, cacheRead: 0, cacheCreate: 0, costUsd: 0, hasCost: false, subTurns: 0, uncounted: 0 });
  const sum = { today: agg(), month: agg(), total: agg() };
  // 오늘 러너별 — 데크 「오늘 사용량」이 한도 없는 러너(API 키)도 러너 로고 목록으로 보인다(유건 2026-12-08 「여러 모델 썼으면 어떻게 띄울거야?」). 더하기만 하는 필드
  const byRunner = {};
  for (const r of rows) {
    const keys = ['total'];
    const day = localDay(r.ts);
    if (day.startsWith(month)) keys.push('month');
    if (day === today) keys.push('today');
    if (day === today && r.runner) {
      const b = (byRunner[r.runner] ??= { turns: 0, tokens: 0, costUsd: 0, hasCost: false, subTurns: 0 });
      b.turns += 1; b.tokens += (r.input ?? 0) + (r.output ?? 0);
      if (!rowBilled(r, billedMap)) b.subTurns += 1;
      else if (typeof r.costUsd === 'number') { b.costUsd += r.costUsd; b.hasCost = true; }
    }
    for (const key of keys) {
      const s = sum[key];
      s.turns += 1;
      s.input += r.input; s.output += r.output;
      s.cacheRead += r.cacheRead; s.cacheCreate += r.cacheCreate;
      if (!rowBilled(r, billedMap)) s.subTurns += 1;
      else if (typeof r.costUsd === 'number') { s.costUsd += r.costUsd; s.hasCost = true; }
      else s.uncounted += 1;
    }
  }
  const enrich = (s) => ({
    ...s,
    contextTotal: s.input + s.cacheRead + s.cacheCreate,           // 모델이 읽은 전체 맥락
    cacheHitRate: s.input + s.cacheRead > 0 ? s.cacheRead / (s.input + s.cacheRead) : 0, // 효율 ①
    inPerOut: s.output > 0 ? (s.input + s.cacheRead + s.cacheCreate) / s.output : 0,     // 출력 1토큰당 읽은 맥락
    // 효율 ② — 분모는 금액이 잡힌 청구 턴만(구독·미집계 턴이 섞이면 낮게 보이던 K41). hasCost면 분모 ≥ 1.
    costPerTurn: s.hasCost ? s.costUsd / (s.turns - s.subTurns - s.uncounted) : null,
  });
  return { today: { ...enrich(sum.today), byRunner }, month: enrich(sum.month), total: enrich(sum.total) };
}

/** 크루 1명의 누적 통계 — 카드 패널 "상세 정보"의 원천. */
export async function agentStats(wsId, slug, billedMap) {
  const rows = (await readRows(wsId)).filter((r) => r.slug === slug);
  const s = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheCreate: 0, costUsd: 0, hasCost: false, ms: 0, msCount: 0 };
  const tools = {};
  for (const r of rows) {
    s.turns += 1;
    s.input += r.input ?? 0; s.output += r.output ?? 0;
    s.cacheRead += r.cacheRead ?? 0; s.cacheCreate += r.cacheCreate ?? 0;
    if (rowBilled(r, billedMap) && typeof r.costUsd === 'number') { s.costUsd += r.costUsd; s.hasCost = true; }
    if (typeof r.ms === 'number') { s.ms += r.ms; s.msCount += 1; }
    for (const [k, v] of Object.entries(r.tools ?? {})) tools[k] = (tools[k] ?? 0) + v;
  }
  const topTools = Object.entries(tools).sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([name, count]) => ({ name: name.replace(/^mcp__/, '').replace(/__/g, '·'), count }));
  return {
    turns: s.turns,
    contextTotal: s.input + s.cacheRead + s.cacheCreate, // 읽은 맥락
    output: s.output,                                     // 생성
    costUsd: s.hasCost ? s.costUsd : null,
    avgMs: s.msCount ? Math.round(s.ms / s.msCount) : null,
    topTools,
  };
}

/** 이번 달 크루별 인건비 — 급여 대장(데크). 비용 큰 순. */
export async function monthCostByCrew(wsId, billedMap) {
  const month = localDay(Date.now()).slice(0, 7);
  const by = {};
  for (const r of await readRows(wsId)) {
    if (!localDay(r.ts).startsWith(month) || !r.slug) continue;
    const b = (by[r.slug] ??= { slug: r.slug, costUsd: 0, turns: 0, hasCost: false });
    b.turns += 1;
    if (rowBilled(r, billedMap) && typeof r.costUsd === 'number') { b.costUsd += r.costUsd; b.hasCost = true; }
  }
  return Object.values(by).sort((a, b) => b.costUsd - a.costUsd);
}

/** 이번 달 러너별 사용량 — 설정 러너 카드 표시용. 러너 도출은 rowRunner(정본). */
export async function monthCostByRunner(wsId, billedMap) {
  const month = localDay(Date.now()).slice(0, 7);
  const by = {};
  for (const r of await readRows(wsId)) {
    if (!localDay(r.ts).startsWith(month)) continue;
    const runner = rowRunner(r);
    const b = (by[runner] ??= { turns: 0, costUsd: 0, hasCost: false });
    b.turns += 1;
    if (rowBilled(r, billedMap) && typeof r.costUsd === 'number') { b.costUsd += r.costUsd; b.hasCost = true; }
  }
  return by;
}

/** 이번 달 사용량 — { costUsd, subTurns }.
    ⚠ costUsd는 **실제로 청구되는 턴만** 더한다(판정 = rowBilled 단일 진실 — 현재 자격 기준).
    구독(OAuth) 연결은 SDK가 정가 상당액을 리포트하지만 그 돈이 청구되지는 않는다 —
    그대로 표시하면 "구독료 안인지 추가 청구인지 헷갈린다"가 된다(실사용 신고 2026-07-26·27). */
export async function monthCost(wsId, billedMap) {
  const month = localDay(Date.now()).slice(0, 7);
  let costUsd = 0, subTurns = 0;
  for (const r of await readRows(wsId)) {
    if (!localDay(r.ts).startsWith(month)) continue;
    if (!rowBilled(r, billedMap)) { subTurns += 1; continue; }
    if (typeof r.costUsd === 'number') costUsd += r.costUsd;
  }
  return { costUsd, subTurns };
}
