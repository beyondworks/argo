// 설정 › 커넥터 › 브라우저 — ego lite·Aside 준비 상태(보기 전용, src/browser-choice.mjs). 화면 계약: connector-rows.mjs browserRows.
// 이 컴퓨터의 앱·명령을 보는 판정이라 회사 데이터는 읽지 않지만, 다른 설정 API와 같은 관문(guardCompany)을 지난다.
// 결과는 10초 동안 프로세스 안에 둔다 — 화면을 다시 그릴 때마다 aside account list를 띄우지 않게(에이미 list 10초 캐시와 같은 값).
import { guardCompany } from '../../../../auth.mjs';

let cache = null; // { at, lang, rows }

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  const q = new URL(req.url).searchParams.get('lang');
  const lang = q === 'en' ? 'en' : 'ko';
  if (cache && cache.lang === lang && Date.now() - cache.at < 10_000) return Response.json({ browsers: cache.rows });
  const { browserChoices } = await import('../../../../../src/browser-choice.mjs');
  const rows = await browserChoices(undefined, lang).catch(() => []);
  cache = { at: Date.now(), lang, rows };
  return Response.json({ browsers: rows });
}
