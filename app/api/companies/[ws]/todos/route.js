// 홈 모듈 「할 일」·「대기 작업」(유건 2026-12-08 「모듈에 '대기 작업', '할 일' 추가.」) — 엔진은 src/todos.mjs.
// GET  → { items }  (?removed=1이면 지운 항목만 — 되돌리기용)
// POST → 화면 api()가 POST만 쓴다. op: add·done·edit(준 칸만)·remove(표시만)·restore → { ok, item }
import { listTodos, applyTodoOp } from '../../../../../src/todos.mjs';
import { guardCompany, requestLang, csrfDenied } from '../../../../auth.mjs';
import { apiError, apiErrorFrom } from '../../../../apimsg.mjs';

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  const removed = new URL(req.url).searchParams.get('removed') === '1';
  try {
    return Response.json({ items: await listTodos(ws, { removed }) });
  } catch (e) {
    // 손상 — 빈 목록으로 붕괴시키지 않는다(readJson이 손상본을 .corrupt-로 옮기고 던진다, 루틴 목록과 같다)
    console.error('[argo] 할 일 읽기 실패:', e?.code ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('todos_load_failed', await requestLang());
  }
}

export async function POST(req, { params }) {
  try {
    const csrf = csrfDenied(req); if (csrf) return csrf;
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    let body;
    try { body = await req.json(); } catch { return apiError('todo_bad_request', await requestLang()); }
    const item = await applyTodoOp(ws, body);
    return Response.json({ ok: true, item });
  } catch (e) {
    const lang = await requestLang();
    if (e?.errorCode) return apiErrorFrom(e, lang, 400); // 입력 검사·없는 항목 — 사전 문구
    // 내부 오류(손상 파일·잠금 시간 초과·디스크) — 원문(경로·손상본 이름)을 내리지 않고 500 + 사전 문구, 원문은 서버 로그에만
    console.error('[argo] 할 일 저장 실패:', e?.code ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('todos_save_failed', lang);
  }
}
