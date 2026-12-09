// 잠자기(방해 금지, B-4) — GET 상태 · POST 켜기/끄기. 판정·저장·요약은 src/sleep.mjs, 미룬 알림의 요약 발송은 gateway.mjs flushSleepSummary.
import { loadCompany } from '../../../../../src/workspace.mjs';
import { sleepView, parseSleepBody, setSleep } from '../../../../../src/sleep.mjs';
import { guardCompany, csrfDenied, requestLang } from '../../../../auth.mjs';
import { apiError, apiErrorFrom } from '../../../../apimsg.mjs';

/** { sleeping, since, until, last } — until이 지났으면 sleeping:false(쓰기 없이 판정). last = 마지막으로 깬 잠 { since, wokeAt } | null */
export async function GET(_req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    return Response.json(sleepView(await loadCompany(ws)));
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 500);
  }
}

/** 본문 { sleeping: true, until? } | { sleeping: false }. 깨면 이 기기에 미룬 알림을 요약 한 통으로 보낸다(응답은 기다리지 않는다). */
export async function POST(req, { params }) {
  try {
    const csrf = csrfDenied(req); if (csrf) return csrf; // 알림을 막는 회사 설정 — 다른 설정 라우트와 같은 CSRF 가드
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const body = parseSleepBody(await req.json().catch(() => null));
    if (!body.ok) return apiError(body.code, await requestLang());
    const { view, woke } = await setSleep(ws, body);
    if (!view.sleeping) {
      // 깼다(또는 이미 깨 있었다) — 미룬 것이 있으면 지금 한 통. 게이트웨이가 아직 안 떴어도 다음 10초 틱·다음 알림이 다시 확인한다.
      import('../../../../../src/gateway.mjs')
        .then((g) => g.flushSleepSummary(ws))
        .catch((e) => console.error('[argo] 잠자기 요약 실패:', e?.message ?? e));
    }
    return Response.json({ ...view, woke });
  } catch (e) {
    return apiErrorFrom(e, await requestLang());
  }
}
