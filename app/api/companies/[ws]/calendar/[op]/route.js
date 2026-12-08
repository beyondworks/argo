// 캘린더 API — 좌측 레일 「캘린더」 화면 전용(사람 화면 경로). 동작은 src/calendar.mjs, 계약은 app/c/[ws]/calendar/api.mjs 머리 주석.
// GET list?from&to · POST write { action, data } · POST connect { provider:'google', account? }. 가드: guardCompany + POST는 CSRF.
// 오류: 계약 오류는 { errorCode, error }(403·400·404), 구글 계정 오류(만료·요청 제한·범위·설정 없음)는 { error, retryAfter? }.
import { guardCompany, csrfDenied } from '../../../../../auth.mjs';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

async function failure(e) {
  const [{ CalendarError }, { GoogleError, scrub }] = await Promise.all([import('../../../../../../src/calendar.mjs'), import('../../../../../../src/google-account.mjs')]);
  if (e instanceof CalendarError) return json({ errorCode: e.code, error: e.code }, e.status);
  if (e instanceof GoogleError) return json({ error: e.code, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) }, e.status ?? 500, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {});
  console.error('[argo] 캘린더 처리 실패:', scrub(String(e?.message ?? e)).slice(0, 200));
  return json({ error: 'server' }, 500);
}

export async function GET(req, { params }) {
  const { ws, op } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  if (op !== 'list') return json({ error: op === 'write' || op === 'connect' ? 'method' : 'not_found' }, op === 'write' || op === 'connect' ? 405 : 404);
  try {
    const { listCalendar } = await import('../../../../../../src/calendar.mjs');
    const q = new URL(req.url).searchParams;
    return json(await listCalendar(ws, { from: q.get('from'), to: q.get('to') }));
  } catch (e) { return failure(e); }
}

export async function POST(req, { params }) {
  const { ws, op } = await params;
  const csrf = csrfDenied(req); if (csrf) return csrf;
  const denied = await guardCompany(ws); if (denied) return denied;
  if (op !== 'write' && op !== 'connect') return json({ error: op === 'list' ? 'method' : 'not_found' }, op === 'list' ? 405 : 404);
  try {
    const raw = await req.text();
    if (raw.length > 1024 * 1024) return json({ errorCode: 'calendar_invalid', error: 'calendar_invalid' }, 413);
    let body;
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ errorCode: 'calendar_invalid', error: 'calendar_invalid' }, 400); }
    const { writeCalendar, connectCalendar } = await import('../../../../../../src/calendar.mjs');
    return json(op === 'write' ? await writeCalendar(ws, body) : await connectCalendar(ws, body));
  } catch (e) { return failure(e); }
}
