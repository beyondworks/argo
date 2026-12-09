// 업무 현황(app/c/[ws]/status) 데이터 — GET /api/companies/{ws}/tasks의 본체. 라우트는 인증 계층(next/headers)에 묶여 Next 밖 시험이 못 여니 판정을 코어에 둔다.
// running = 지금 도는 턴(크루별 상태 파일), recent = 최근 끝난 작업(events). recent 항목에는 두 칸이 붙는다:
//  · answer — 그 턴의 답변 요약. 턴이 끝날 때 chat.mjs가 활동 이벤트에 함께 적는다(answerSummary). 5초 폴링마다 대화 파일을 다시 읽지 않는다 —
//    recent가 이미 읽는 events 줄에 실려 있어 읽는 파일 수가 늘지 않는다.
//  · acked — 주인이 「확인」을 누른 항목. 회사 폴더 직속 `.task-acks.jsonl`에 남긴다:
//      - 기기 간 동기화: `.jsonl`이라 sync.mjs가 원장처럼 줄 합집합으로 합친다(isLedger·mergeLedger) — 두 기기의 확인이 합쳐진다.
//      - 크루 쓰기 금지: 회사 폴더 직속 도트 파일은 권한 게이트가 크루의 읽기·쓰기를 막는다(permission-gate.mjs 직속 도트 항목).
//      - 보존: 확인한 시각(at) 기준 7일. 쓰기 때만 오래된 줄을 걷어 낸다(주기 작업 없음). 화면은 24시간 안의 항목만 그리므로 7일이면 넉넉하다.
//      - 동기화 잠금: sync.mjs isFileLockedRel에 이 파일을 넣어, 받기·병합이 같은 `<file>.lockd` 안에서 쓰고 사이에 바뀌면 미룬다(다음 주기에 합집합).
//      - 상한: 요청당 200개, 파일은 쓰기 직후 최신 2000줄(두 기기가 따로 걷은 뒤 합집합이면 잠시 그 두 배까지 — 다음 쓰기에서 다시 걷는다). 같은 id를 다시 확인하면 쓰지 않는다(유휴 쓰기 0). 읽기(GET)는 쓰지 않는다.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './workspace.mjs';
import { listAgents } from './hub.mjs';
import { getTurnStatus } from './turn-status.mjs';
import { answerSummary } from './task-answer.mjs';
import { readEvents } from './events.mjs';
import { withLock } from './mutex.mjs';
import { writeFileAtomic } from './jsonstore.mjs';

/* ─── 확인(ack) 저장 ─── */
export const ACK_FILE = '.task-acks.jsonl';
export const ACK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ACK_MAX_PER_REQUEST = 200;
export const ACK_MAX_ROWS = 2000;
export const ACK_ID_MAX = 128;
// id = `${slug}:${ts}`(프런트 model.mjs가 recent 항목의 slug·ts로 만든다). slug에는 ':'·공백·경로 구분자가 없고 '.'으로 시작하지 않는다. ts는 ISO 8601.
const ACK_ID_RE = /^([^\s:/\\.][^\s:/\\]{0,79}):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))$/;
export const isAckId = (id) => typeof id === 'string' && id.length <= ACK_ID_MAX && ACK_ID_RE.test(id) && Number.isFinite(Date.parse(id.slice(id.indexOf(':') + 1)));
export const ackIdOf = (item) => (item?.slug && item?.ts ? `${item.slug}:${item.ts}` : null);
const ackFile = (wsId) => join(paths(wsId).root, ACK_FILE);

/** 파일 글 → Map(id → 확인 시각 ms)(순수). 깨진 줄·모르는 모양은 건너뛴다. 같은 id가 여러 줄이면(두 기기 합집합) 늦은 시각. */
export function parseAcks(text) {
  const m = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let row; try { row = JSON.parse(line); } catch { continue; }
    const at = Date.parse(row?.at);
    if (!isAckId(row?.id) || !Number.isFinite(at)) continue;
    if (!(m.get(row.id) >= at)) m.set(row.id, at);
  }
  return m;
}

/** 보존 규칙(순수) — 확인 시각이 now-7일보다 이른 줄을 걷고, 그래도 상한을 넘으면 최근 확인 순으로 상한만 남긴다. 7일 안의 줄은 상한에 걸릴 때만 빠진다. */
export function pruneAcks(map, now = Date.now(), { ttlMs = ACK_TTL_MS, maxRows = ACK_MAX_ROWS } = {}) {
  const live = [...map].filter(([, at]) => at >= now - ttlMs);
  if (live.length > maxRows) live.sort((a, b) => b[1] - a[1]).length = maxRows;
  return new Map(live);
}

const serialize = (map) => [...map].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([id, at]) => JSON.stringify({ id, at: new Date(at).toISOString() })).join('\n') + (map.size ? '\n' : '');

/** 확인한 id 집합 — 읽기만(쓰지 않는다). 파일이 없거나 못 읽으면 빈 집합. */
export async function readTaskAcks(wsId) {
  try {
    return new Set(parseAcks(await readFile(ackFile(wsId), 'utf8')).keys());
  } catch {
    return new Set(); // 파일 없음·못 읽음·잘못된 회사 id(paths가 던진다) — 업무 현황은 확인 표시 없이 그린다(옛 라우트처럼 500 대신 빈 값)
  }
}

/** 확인 추가 — 잘못된 id가 하나라도 있으면 아무것도 쓰지 않고 code 'ACK_INVALID'로 던진다. 새 id가 없으면(전부 이미 확인) 쓰지 않는다.
    쓸 때만 7일 보존·상한을 적용해 파일을 통째로 바꾼다(원자적 쓰기, 프로세스 간 잠금). 돌려주는 값: { added, total, wrote }. */
export async function addTaskAcks(wsId, ids, now = Date.now()) {
  if (!Array.isArray(ids) || !ids.length || ids.length > ACK_MAX_PER_REQUEST || !ids.every(isAckId)) {
    throw Object.assign(new Error('ack는 형식이 맞는 id(slug:ISO시각) 1~200개 배열이어야 합니다'), { code: 'ACK_INVALID' });
  }
  let file;
  try { file = ackFile(wsId); } catch { file = null; }
  if (!file || !existsSync(paths(wsId).root)) throw Object.assign(new Error('회사를 찾을 수 없습니다'), { code: 'ACK_NO_COMPANY' }); // 없는 회사에 유령 폴더를 만들지 않는다(인증 꺼진 로컬 모드는 guardCompany가 존재를 안 본다)
  return withLock(`task-acks:${wsId}`, async () => {
    const text = await readFile(file, 'utf8').catch((e) => { if (e?.code === 'ENOENT') return ''; throw e; });
    const cur = parseAcks(text);
    const fresh = [...new Set(ids)].filter((id) => !cur.has(id));
    if (!fresh.length) return { added: 0, total: cur.size, wrote: false };
    for (const id of fresh) cur.set(id, now);
    const next = pruneAcks(cur, now);
    await writeFileAtomic(file, serialize(next));
    return { added: fresh.filter((id) => next.has(id)).length, total: next.size, wrote: true };
  }, { file, mkParent: false });
}

/* ─── 업무 현황 ─── */
export const RECENT_MAX = 15;
/** GET /tasks 본문. 읽는 파일: 크루 카드·상태 파일(종전) + events(종전) + 확인 파일 1개(작음). 쓰기 0. */
export async function taskBoard(wsId) {
  const agents = await listAgents(wsId).catch(() => []);
  const running = (await Promise.all(
    agents.map(async (a) => {
      const s = await getTurnStatus(wsId, a.slug);
      return s ? { slug: a.slug, name: a.name, ...s } : null;
    }),
  )).filter(Boolean);

  const [events, acks] = await Promise.all([readEvents(wsId, 200).catch(() => []), readTaskAcks(wsId)]);
  const recent = events
    .filter((e) => ['turn', 'routine', 'consolidate'].includes(e.type))
    // readEvents는 최신순이다 — 최신 15개는 앞쪽이다. 옛 라우트의 slice(-15).reverse()는 200줄 창의 **가장 오래된** 15개를 집었다
    // (크루 카드 recentTurnsOf가 고친 버그 #211 K와 같은 모양 — 업무 현황이 '실시간'이려면 최신이어야 한다).
    .slice(0, RECENT_MAX)
    .map((e) => {
      const id = ackIdOf(e);
      return {
        ts: e.ts, type: e.type, slug: e.slug ?? null, ok: e.ok !== false,
        ms: e.ms ?? null, gist: e.gist ?? e.title ?? '', source: e.source ?? null,
        ...(typeof e.answer === 'string' && e.answer ? { answer: answerSummary(e.answer) ?? undefined } : {}), // 저장 때 이미 가리고 잘랐다 — 옛 판·다른 기기가 쓴 줄도 같은 상한을 지나게 한 번 더
        ...(id && acks.has(id) ? { acked: true } : {}),
      };
    });

  return { running, recent };
}
