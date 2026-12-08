// 설정 › 비밀 값 API — 에이전트가 명령에서 환경 변수로 쓰는 사용자 비밀 값(유건 2026-12-09). 화면 계약: app/c/[ws]/settings/secrets-card.jsx.
// 값은 이 라우트의 요청·응답 어디에도 실리지 않는다: 추가·바꾸기는 서버가 입력 창(provider — src/secret-input.mjs)을 띄워 값을 직접 받고,
// 응답에는 결과(saved | cancelled | failed)만 싣는다. 목록은 이름·범위·시각·끝 4자(12자 이상일 때만)뿐이다.
import { guardCompany, csrfDenied } from '../../../../auth.mjs';

const lib = () => import('../../../../../src/agent-secrets.mjs');
const input = () => import('../../../../../src/secret-input.mjs');

async function companyLang(ws) {
  const { loadCompany } = await import('../../../../../src/workspace.mjs');
  return (await loadCompany(ws).catch(() => null))?.lang === 'en' ? 'en' : 'ko';
}

export async function GET(_req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  const { listSecrets, listSecretRequests } = await lib();
  const { secretInputProvider } = await input();
  const p = secretInputProvider();
  const av = p.available();
  return Response.json({
    available: !!av.ok, provider: p.id, ...(av.ok ? {} : { why: av.why }),
    secrets: await listSecrets(ws).catch(() => []),
    requests: await listSecretRequests(ws).catch(() => []),
  });
}

/** { action: 'add'|'replace'|'scope'|'remove'|'dismiss-request', name, label?, agent?, scope? }.
    add·replace는 입력 창이 닫힐 때까지 기다린다(최대 5분) — { result }. */
export async function POST(req, { params }) {
  const { ws } = await params;
  // CSRF — 회사 비밀 값을 바꾸는 상태변경이다(connectors·workroots와 같은 계열).
  const csrf = csrfDenied(req); if (csrf) return csrf;
  const denied = await guardCompany(ws); if (denied) return denied;
  const lang = await companyLang(ws);
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: 'bad_json' }, { status: 400 }); }
  const { action, name, label, agent, scope } = body ?? {};
  const m = await lib();
  try {
    if (action === 'add' || action === 'replace') {
      const n = m.checkSecretName(name, lang);
      const slug = typeof agent === 'string' && agent.trim() ? agent.trim() : null;
      // 요청 채우기 — 값이 이미 있고 그 에이전트가 범위 밖이면 창 없이 범위에 더한다(주인이 [넣기]를 눌렀다 = 그 에이전트에게 허락).
      if (action === 'add' && slug && await m.hasSecret(ws, n)) {
        await m.grantSecret(ws, n, slug, lang);
        return Response.json({ result: 'saved', granted: true });
      }
      const { secretInputProvider, askSecretValue } = await input();
      const av = secretInputProvider().available();
      if (!av.ok) return Response.json({ result: 'failed', why: av.why }, { status: 409 });
      let agentName = '';
      if (slug) {
        const { listAgents } = await import('../../../../../src/hub.mjs');
        agentName = (await listAgents(ws).catch(() => [])).find((a) => a.slug === slug)?.name ?? slug;
      }
      const why = slug ? (await m.listSecretRequests(ws).catch(() => [])).find((r) => r.name === n && r.agent === slug)?.why ?? '' : '';
      const out = await askSecretValue({ name: n, label: typeof label === 'string' ? label : '', agentName, why, mode: action, lang }, { signal: req.signal });
      if (out.result !== 'saved') return Response.json({ result: out.result, ...(out.why ? { why: out.why } : {}) });
      try {
        await m.saveSecret(ws, {
          name: n, value: out.value, lang,
          ...(typeof label === 'string' && label.trim() ? { description: label } : {}),
          // 에이전트 요청으로 처음 넣는 값은 그 에이전트만(최소 권한) — 주인이 범위에서 넓힌다. 그냥 추가는 모두(에이미 기본값).
          ...(action === 'add' && slug && !(await m.hasSecret(ws, n)) ? { scope: { kind: 'some', agents: [slug] } } : {}),
        });
      } catch (e) {
        if (e instanceof m.SecretError) return Response.json({ result: 'failed', why: e.code, error: e.message });
        throw e;
      }
      return Response.json({ result: 'saved' });
    }
    if (action === 'scope') { await m.setSecretScope(ws, name, scope, lang); return Response.json({ ok: true }); }
    if (action === 'remove') { const r = await m.removeSecret(ws, name, lang); return Response.json({ ok: true, removed: r.removed }); }
    if (action === 'dismiss-request') { await m.dismissSecretRequest(ws, name, typeof agent === 'string' ? agent : null, lang); return Response.json({ ok: true }); }
    return Response.json({ error: 'unknown_action' }, { status: 400 });
  } catch (e) {
    if (e instanceof m.SecretError) return Response.json({ error: e.message, code: e.code }, { status: 400 });
    // 알 수 없는 오류 — 문구에 값이 실릴 일은 없지만(값은 이 함수 밖에서 이 문구에 섞이지 않는다) 그래도 가린다.
    const { maskSecretValues } = await import('../../../../../src/secret-values.mjs');
    return Response.json({ error: maskSecretValues(String(e?.message || e)).slice(0, 300) }, { status: 500 });
  }
}
