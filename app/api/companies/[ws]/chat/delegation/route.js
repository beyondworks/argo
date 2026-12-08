import { listAgents } from '../../../../../../src/hub.mjs';
import { guardCompany, requestLang } from '../../../../../auth.mjs';
import { apiError } from '../../../../../apimsg.mjs';

/** 옛 1:1 위임 제한 스위치 — 스위치는 없어졌다(2026-12-08 유건 「에이전트끼리 대화할 때 '위임 제한' 두지말고」). 이미 설치된 옛 화면이 눌러도 오류가 나지 않게
    요청 검증(400·404)은 그대로 하고, 아무것도 저장하지 않은 채 늘 풀림({ limit: false })으로 답한다. 턴은 이 값을 읽지 않는다(chat 라우트). */
export async function POST(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { slug, limit } = await req.json();
    if (!slug || typeof limit !== 'boolean') return Response.json({ error: 'slug와 limit(true/false)가 필요합니다' }, { status: 400 });
    // 없는 크루 이름으로 빈 스레드 파일이 생기지 않게(slug는 곧 파일 이름)
    if (!(await listAgents(ws)).some((a) => a.slug === slug)) return apiError('crew_card_not_found', await requestLang());
    return Response.json({ limit: false });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 500 });
  }
}
