// 그라운드 — 회사 기억 실제 폴더 트리(한 폴더씩). 엔진 src/ground/tree.mjs. 계약: GET ?dir=<rel> → { dir, entries, truncated }.
import { listTree } from '../../../../../../src/ground/tree.mjs';
import { guardCompany, requestLang } from '../../../../../auth.mjs';
import { apiError, apiErrorFrom } from '../../../../../apimsg.mjs';

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  try {
    return Response.json(await listTree(ws, new URL(req.url).searchParams.get('dir') ?? ''));
  } catch (e) {
    const lang = await requestLang();
    if (e?.errorCode) return apiErrorFrom(e, lang, 400);
    console.error('[argo] 기억 트리 읽기 실패:', e?.code ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('ground_tree_failed', lang);
  }
}
