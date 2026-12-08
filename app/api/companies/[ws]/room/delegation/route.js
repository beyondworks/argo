import { guardCompany } from '../../../../../auth.mjs';

/** 옛 회의실 위임 제한 스위치 — 스위치는 없어졌다(2026-12-08). 옛 화면이 눌러도 오류가 나지 않게 검증(400)만 하고 저장 없이 늘 풀림({ limit: false })으로 답한다.
    회의 턴은 이 값을 읽지 않는다(room.mjs runRoomCore). */
export async function POST(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { limit } = await req.json();
    if (typeof limit !== 'boolean') return Response.json({ error: 'limit(true/false)가 필요합니다' }, { status: 400 });
    return Response.json({ limit: false });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 500 });
  }
}
