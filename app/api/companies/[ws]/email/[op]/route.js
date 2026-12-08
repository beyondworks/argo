// 메일 API — 좌측 레일 「메일」 화면 전용(사람 화면 경로). 동작은 src/mail.mjs, 계약은 app/c/[ws]/email/api.mjs 머리 주석.
// 가드: guardCompany(회사 주인) + 바꾸는 요청(POST)은 CSRF(sec-fetch-site) — 서버 전역 agent-peer 가드가 에이전트 프로세스의 직접 호출을 막는다.
// 에이전트의 메일 보내기는 이 경로가 아니라 커넥터 결재 게이트(connectors.mjs)로만 간다. 응답·로그에 토큰을 싣지 않는다.
import { guardCompany, csrfDenied, langFromCookieHeader } from '../../../../../auth.mjs';
import { API_MSG } from '../../../../../apimsg.mjs';

const BODY_MAX = 32 * 1024 * 1024; // 첨부 20MB(base64 ≈ 27MB) + 본문
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

async function failure(e, req) {
  const { GoogleError, scrub } = await import('../../../../../../src/google-account.mjs');
  if (e instanceof GoogleError) {
    const m = API_MSG[`mail_${e.code}`]; // 확인 오류는 사람 문구도 싣는다(화면 언어 — error는 계약대로 코드)
    if (m) return json({ error: e.code, errorCode: `mail_${e.code}`, message: langFromCookieHeader(req?.headers.get('cookie')) === 'en' ? m.en : m.ko }, e.status ?? m.status);
    return json({ error: e.code, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}), ...(Number.isInteger(e.deleted) ? { deleted: e.deleted } : {}) },
      e.status ?? 500, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {});
  }
  console.error('[argo] 메일 처리 실패:', scrub(String(e?.message ?? e)).slice(0, 200)); // 토큰 모양은 가린다
  return json({ error: 'server' }, 500);
}

export async function GET(req, { params }) {
  const { ws, op } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  try {
    const { MAIL_OPS, MAIL_GET_OPS } = await import('../../../../../../src/mail.mjs');
    if (!MAIL_GET_OPS.has(op)) return json({ error: MAIL_OPS[op] ? 'method' : 'not_found' }, MAIL_OPS[op] ? 405 : 404);
    const q = Object.fromEntries(new URL(req.url).searchParams);
    if (op === 'attachment') {
      const a = await MAIL_OPS.attachment(ws, q);
      return new Response(a.buf, { headers: {
        'content-type': a.type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': "sandbox; default-src 'none'",
        'content-disposition': `${a.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      } });
    }
    return json(await MAIL_OPS[op](ws, q));
  } catch (e) { return failure(e, req); }
}

export async function POST(req, { params }) {
  const { ws, op } = await params;
  const csrf = csrfDenied(req); if (csrf) return csrf;
  const denied = await guardCompany(ws); if (denied) return denied;
  try {
    const { MAIL_OPS, MAIL_POST_OPS } = await import('../../../../../../src/mail.mjs');
    if (!MAIL_POST_OPS.has(op)) return json({ error: MAIL_OPS[op] ? 'method' : 'not_found' }, MAIL_OPS[op] ? 405 : 404);
    const raw = await req.text();
    if (raw.length > BODY_MAX) return json({ error: 'too_big' }, 413);
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: 'input' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'input' }, 400);
    return json(await MAIL_OPS[op](ws, body, { lang: langFromCookieHeader(req.headers.get('cookie')) }));
  } catch (e) { return failure(e, req); }
}
