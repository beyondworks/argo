// 그라운드 — 확인할 결정(에이전트가 ground_propose로 올린 후보)과 승인·반려·되돌리기. 엔진 src/ground/decisions.mjs.
// GET ?status=pending|all → { items, counts } · POST { op: approve|reject|revert, id, what?, reason? } → { ok, item }
// ARGO_GROUND=0이면 GET은 빈 목록 + off:true, POST는 404 ground_off.
import { listDecisions, decide, DECISION_STATUSES } from '../../../../../../src/ground/decisions.mjs';
import { groundEnabled } from '../../../../../../src/ground/core.mjs';
import { guardCompany, requestLang, csrfDenied } from '../../../../../auth.mjs';
import { apiError, apiErrorFrom } from '../../../../../apimsg.mjs';

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  if (!groundEnabled()) return Response.json({ items: [], counts: Object.fromEntries(DECISION_STATUSES.map((s) => [s, 0])), off: true });
  const s = new URL(req.url).searchParams.get('status') || 'pending';
  if (s !== 'all' && !DECISION_STATUSES.includes(s)) return apiError('ground_bad_request', await requestLang());
  try {
    return Response.json(await listDecisions(ws, { status: s }));
  } catch (e) {
    console.error('[argo] 결정 목록 읽기 실패:', e?.code ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('ground_decisions_failed', await requestLang());
  }
}

export async function POST(req, { params }) {
  const lang = await requestLang();
  try {
    const csrf = csrfDenied(req); if (csrf) return csrf;
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    if (!groundEnabled()) return apiError('ground_off', lang);
    let body;
    try { body = await req.json(); } catch { return apiError('ground_bad_request', lang); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('ground_bad_request', lang);
    const item = await decide(ws, body);
    return Response.json({ ok: true, item });
  } catch (e) {
    if (e?.errorCode) return apiErrorFrom(e, lang, 400);
    console.error('[argo] 결정 처리 실패:', e?.code ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('ground_decisions_failed', lang);
  }
}
