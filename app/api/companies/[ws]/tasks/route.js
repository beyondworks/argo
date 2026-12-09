import { taskBoard, addTaskAcks } from '../../../../../src/task-board.mjs';
import { guardCompany, csrfDenied } from '../../../../auth.mjs';

// 백그라운드 작업 패널·업무 현황의 데이터 — 지금 도는 턴(크루별 상태 파일) + 최근 끝난 작업(events, 답변 요약·확인 표시 포함).
// 본체는 src/task-board.mjs(Next 밖 시험용). GET은 아무것도 쓰지 않는다(5초 폴링의 유휴 쓰기 0).
export async function GET(_req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  return Response.json(await taskBoard(ws));
}

const BODY_MAX = 64 * 1024; // id 200개 × 128자에 넉넉한 상한 — 큰 본문은 읽기 전에 거절

/** 확인 표시 — { ack: ['<slug>:<ISO ts>', ...] }(1~200개). 같은 id를 다시 보내면 쓰지 않는다. */
export async function POST(req, { params }) {
  const { ws } = await params;
  const csrf = csrfDenied(req); if (csrf) return csrf;
  const denied = await guardCompany(ws); if (denied) return denied;
  if (Number(req.headers.get('content-length') || 0) > BODY_MAX) return Response.json({ error: '요청 본문이 너무 큽니다', code: 'ACK_TOO_LARGE' }, { status: 413 });
  const text = await req.text().catch(() => '');
  if (text.length > BODY_MAX) return Response.json({ error: '요청 본문이 너무 큽니다', code: 'ACK_TOO_LARGE' }, { status: 413 });
  let body; try { body = JSON.parse(text); } catch { body = null; }
  try {
    const r = await addTaskAcks(ws, body?.ack);
    return Response.json({ ok: true, added: r.added, total: r.total });
  } catch (e) {
    if (e?.code === 'ACK_INVALID') return Response.json({ error: e.message, code: e.code }, { status: 400 });
    if (e?.code === 'ACK_NO_COMPANY') return Response.json({ error: e.message, code: e.code }, { status: 404 });
    return Response.json({ error: '확인 표시를 저장하지 못했습니다', code: 'ACK_WRITE_FAILED' }, { status: 500 });
  }
}
