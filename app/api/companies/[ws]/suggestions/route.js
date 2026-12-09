// 데크 제안(B-2) — GET 최대 3개 · POST { dismiss: id } 숨김. 규칙·캐시·숨김 저장은 src/deck-suggestions.mjs(모델 호출 없음).
import { companySuggestions, dismissSuggestion } from '../../../../../src/deck-suggestions.mjs';
import { guardCompany, csrfDenied, requestLang } from '../../../../auth.mjs';
import { apiErrorFrom } from '../../../../apimsg.mjs';

/** { suggestions: [{ id, signal, slug, title, why, act, draft, href? }] } — 회사 언어(company.lang)로 쓴 문장. */
export async function GET(_req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    return Response.json({ suggestions: await companySuggestions(ws) });
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 500);
  }
}

/** 숨김 — 같은 id는 다시 보이지 않는다(데이터에 새 사건이 생기면 id가 바뀌어 다시 보인다). 응답은 숨긴 뒤의 목록. */
export async function POST(req, { params }) {
  try {
    const csrf = csrfDenied(req); if (csrf) return csrf;
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const body = await req.json().catch(() => ({}));
    await dismissSuggestion(ws, body?.dismiss);
    return Response.json({ suggestions: await companySuggestions(ws) });
  } catch (e) {
    return apiErrorFrom(e, await requestLang());
  }
}
