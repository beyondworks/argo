import { loadRoom, runRoomTurn, endMeeting, getRoomTurn } from '../../../../../src/room.mjs';
import { traceSummaries } from '../../../../../src/turn-trace.mjs';
import { guardCompany, requestLang } from '../../../../auth.mjs';
import { apiError } from '../../../../apimsg.mjs';

export const maxDuration = 800; // 여러 크루 발언 — 호스티드(Vercel Pro) 함수 상한 800(chat 라우트와 같은 값)

/** 방 말풍선의 작업 과정 요약 — 발언 크루별 이 기기 기록 index에서 {n, ms, ok}만(다른 기기에서 온 발언은 빠진다 = 답만 보인다). 키는 `${slug}/${id}`. */
async function roomTraces(ws, messages = []) {
  const bySlug = new Map();
  for (const m of messages ?? []) if (m?.traceId && m.who && m.who !== 'user') bySlug.set(m.who, [...(bySlug.get(m.who) ?? []), m.traceId]);
  const out = {};
  await Promise.all([...bySlug].map(async ([slug, ids]) => {
    const got = await traceSummaries(ws, slug, ids).catch(() => ({}));
    for (const [id, v] of Object.entries(got)) out[id] = v;
  }));
  return out;
}

export async function GET(_req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  // turn — 진행 중 마커(화면이 페이지 복귀 때 '회의 중' 표시를 복원). 없으면 null.
  const [room, turn] = await Promise.all([loadRoom(ws), getRoomTurn(ws)]);
  return Response.json({ ...room, delegationLimit: false, turn, traces: await roomTraces(ws, room.messages) }); // 위임 제한 스위치 없음(2026-12-08) — 옛 화면이 옛 저장값으로 「위임 제한」을 그리지 않게 늘 풀림
}

/** 회의 마치기 — 회의록을 vault 일지로 적재하고 방을 비운다(대화는 chats/.archive/에 보관).
    진행 중 턴이 있으면 409 — 마치기가 도는 발언을 가로지르면 남은 발언이 방·개인 스레드 어디에도 남지 않는다.
    화면 잠금(disabled)만으로는 얇다(다른 탭·직접 호출·잠금이 풀리는 창 — #393 검수 MEDIUM-1). 판정은 코어
    assertRoomIdle **하나**(방 락 안 — 락 밖 사전 체크는 락 대기 중 시작된 턴을 못 본다), 응답은 apiError('room_busy')로
    새 회의·전환(sessions 라우트)과 같은 표시 언어·errorCode 계약. */
export async function DELETE(_req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    return Response.json(await endMeeting(ws));
  } catch (e) {
    if (e?.code === 'ROOM_BUSY') { const lang = await requestLang(); return apiError('room_busy', lang); }
    return Response.json({ error: String(e.message || e) }, { status: 400 });
  }
}

export async function POST(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { message, attachments: rawAtt, rounds: rawRounds } = await req.json();
    if (!message?.trim()) return Response.json({ error: 'message가 필요합니다' }, { status: 400 });
    // 첨부는 업로드 API가 발급한 vault/files/ 상대경로만 신뢰한다(경로 탈출 차단 — chat 라우트와 동일 규칙)
    const attachments = (Array.isArray(rawAtt) ? rawAtt : [])
      .filter((a) => typeof a?.rel === 'string' && a.rel.startsWith('files/') && !a.rel.includes('..'))
      .map((a) => ({ rel: a.rel, name: String(a.name ?? ''), mime: String(a.mime ?? ''), isImage: !!a.isImage }))
      .slice(0, 8);
    const rounds = rawRounds === 1 || rawRounds === '1' ? 1 : 2; // 반응 라운드 기본 켜짐(유건 결정 2026-09-06) — 입력창 토글이 1을 보낸다
    return Response.json(await runRoomTurn(ws, message.trim(), attachments, { rounds }));
  } catch (e) {
    // saved — 안건이 방에 저장된 뒤의 실패인지(runRoomTurn 표식). 화면은 미저장일 때만 입력을 되돌린다(chat 라우트 계약과 동형).
    return Response.json({ error: String(e.message || e), saved: e?.saved === true }, { status: 500 });
  }
}
