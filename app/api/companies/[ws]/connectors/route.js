// 커넥터 API — 로그인만으로 붙는 외부 서비스(설계서 US-6). 설정 화면 전용.
// 목록은 카탈로그 × 이 회사 연결 상태를 병합해 내려주고, 연결은 브라우저 동의 URL을 돌려준다.
// 자격(토큰·client secret)은 listConnections가 애초에 걸러 오므로 이 라우트를 통해 새지 않는다.
// 2026-12-09: 에이미 목록(Notion·Supabase·Linear·Sentry·GitHub — 카탈로그), Jev(API 키 — 값은 입력 창으로만, 응답에 없음), 에이지트(이 PC의 AIGIT 서버),
// 사용자가 더한 원격 MCP 서버(add-custom — 주소 SSRF 검사)를 같은 줄 모양으로 더했다(src/connector-extras.mjs).
import { connectorCatalogFor, connectConnector, mergeConnectorStatus } from '../../../../../src/market.mjs';
import { guardCompany, csrfDenied } from '../../../../auth.mjs';

const say = (lang, ko, en) => (lang === 'en' ? en : ko);

/** Jev·에이지트 줄 — 카탈로그 줄과 같은 모양(id·name·note·status·hasTokens·notReady?·error?) + kind. */
async function extraRows(ws, lang) {
  const [{ hasSecret }, { secretInputProvider }, x, { loadMcp, arbitraryMcpBlocked }] = await Promise.all([
    import('../../../../../src/agent-secrets.mjs'), import('../../../../../src/secret-input.mjs'),
    import('../../../../../src/connector-extras.mjs'), import('../../../../../src/market.mjs'),
  ]);
  const jevOn = await hasSecret(ws, x.JEV_KEY_NAME).catch(() => false);
  const inputOk = secretInputProvider().available().ok;
  const jev = {
    id: 'jev', name: 'Jev', kind: 'api-key', secret: x.JEV_KEY_NAME,
    note: say(lang, 'TypeSafe의 판정 API예요. 에이전트가 "이 상황이 이 조건에 맞을 확률"을 물을 때 써요.', "TypeSafe's judging API: agents ask how likely a situation meets a condition."),
    status: jevOn ? 'connected' : 'disconnected', hasTokens: jevOn,
    ...(!jevOn && !inputOk ? { notReady: true } : {}),
  };
  const mcp = await loadMcp(ws).catch(() => ({ servers: {} }));
  const aigitOn = !!mcp.servers?.[x.AIGIT_ID];
  const blocked = typeof arbitraryMcpBlocked === 'function' ? arbitraryMcpBlocked() : false;
  const probe = blocked ? { ok: false, why: 'hosted' } : await x.aigitProbe();
  const aigit = {
    id: x.AIGIT_ID, name: 'AIGIT', kind: 'local',
    note: say(lang, '이 PC와 SSH로 닿는 PC의 에이전트를 한 방에 모아 대화시켜요.', 'Brings agents on this PC and PCs you reach over SSH into one room to talk.'),
    status: aigitOn ? 'connected' : 'disconnected', hasTokens: false,
    ...(!aigitOn && !probe.ok ? { notReady: true, why: probe.why } : {}),
    ...(aigitOn && !probe.ok && !blocked ? { error: say(lang, '에이지트 서버가 지금 답하지 않아요. 에이지트를 켜 주세요.', 'The AIGIT server is not answering. Start AIGIT.') } : {}),
  };
  const tsOn = await hasSecret(ws, x.TAILSCALE_KEY_NAME).catch(() => false);
  const { connectorSetting } = await import('../../../../../src/connectors.mjs');
  const tailscale = {
    id: x.TAILSCALE_ID, name: 'Tailscale', kind: 'api-key', secret: x.TAILSCALE_KEY_NAME,
    note: say(lang, 'Tailscale로 묶인 내 기기·서버를 에이전트가 찾아 연결해요.', 'Agents find and reach your devices and servers on Tailscale.'),
    status: tsOn ? 'connected' : 'disconnected', hasTokens: tsOn,
    tailnet: (await connectorSetting(ws, x.TAILSCALE_ID).catch(() => null))?.tailnet || '-',
    ...(!tsOn && !inputOk ? { notReady: true } : {}),
  };
  return [jev, tailscale, aigit];
}

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  const { listConnections, listCustomConnectors } = await import('../../../../../src/connectors.mjs');
  // 표시 언어 — 화면이 보내는 UI 언어(?lang)가 1순위다. 카드의 나머지 문구는 전부 t()(UI 언어)를
  // 따르므로 name·note만 회사 언어로 내리면 카드 한 장에 두 언어가 섞인다(실측 2026-08-29:
  // en 모드에 "구글 캘린더" 잔존). 쿼리가 없거나 무효면 기존대로 회사 시스템 언어로 폴백.
  const q = new URL(req.url).searchParams.get('lang');
  let lang = q === 'en' || q === 'ko' ? q : null;
  if (!lang) {
    const { loadCompany } = await import('../../../../../src/workspace.mjs');
    lang = (await loadCompany(ws).catch(() => null))?.lang === 'en' ? 'en' : 'ko';
  }
  const custom = await listCustomConnectors(ws).catch(() => []);
  // lang 동반 — 카탈로그(name·note)만 바꾸고 오류 문구를 원문(ko 하드코딩 저장분)으로 두면 같은 카드에
  // 두 언어가 남는다(검수 M1: en 모드 reauth 카드에서 실측). listConnections가 errorCode로 재렌더한다.
  const rows = mergeConnectorStatus(connectorCatalogFor(lang).concat(custom), await listConnections(ws, { lang }).catch(() => []))
    .map((r) => (custom.some((c) => c.id === r.id) ? { ...r, kind: 'custom', custom: true } : r));
  return Response.json({ connectors: [...rows, ...await extraRows(ws, lang)] });
}

/** 연결/해제. 연결은 **동의 URL만** 돌려준다 — 인가 완료를 기다리면 사용자가 브라우저에서 로그인하는
    동안 응답이 그만큼 막힌다. 완료는 화면이 목록을 다시 읽어 상태로 관측한다(코어와 같은 계약).
    Jev 연결은 비밀 값 입력 창(최대 5분)을 기다린다 — { ok, result }. add-custom { name, url } · remove-custom { id }. */
export async function POST(req, { params }) {
  try {
    const { ws } = await params;
    // CSRF — 외부 서비스에 이 회사를 붙이는 상태변경이다(workroots 라우트와 같은 계열).
    const csrf = csrfDenied(req); if (csrf) return csrf;
    const denied = await guardCompany(ws); if (denied) return denied;
    const body = await req.json();
    const { id, action } = body ?? {};
    const { loadCompany } = await import('../../../../../src/workspace.mjs');
    const lang = (await loadCompany(ws).catch(() => null))?.lang === 'en' ? 'en' : 'ko';
    const x = await import('../../../../../src/connector-extras.mjs');
    const core = await import('../../../../../src/connectors.mjs');

    if (action === 'add-custom') {
      const { assertArbitraryMcpAllowed } = await import('../../../../../src/market.mjs');
      assertArbitraryMcpAllowed(); // 호스팅(다중 사용자) 모드 — 사용자 원격 MCP 금지(기존 addCustomMcp와 같은 관문)
      const name = x.checkCustomConnectorName(body.name, lang);
      const url = await x.checkCustomConnectorUrl(body.url, { lang });
      const cid = x.customConnectorId(name);
      await core.addCustomConnector(ws, { id: cid, name, url });
      return Response.json({ ok: true, id: cid });
    }
    if (typeof id !== 'string' || !id.trim()) return Response.json({ error: say(lang, 'id가 필요합니다', 'id is required') }, { status: 400 });
    if (action === 'remove-custom') {
      if (!/^custom-/.test(id)) return Response.json({ error: 'not_custom' }, { status: 400 });
      return Response.json(await core.removeCustomConnector(ws, id));
    }

    // Jev — 키 입력 창 → 저장 → 확인 호출(키 거절이면 지운다)
    if (id === 'jev') {
      const secrets = await import('../../../../../src/agent-secrets.mjs');
      if (action === 'disconnect') { await secrets.removeSecret(ws, x.JEV_KEY_NAME, lang); return Response.json({ ok: true }); }
      const { secretInputProvider, askSecretValue } = await import('../../../../../src/secret-input.mjs');
      const av = secretInputProvider().available();
      if (!av.ok) return Response.json({ error: say(lang, '이 컴퓨터에서는 키 입력 창을 띄울 수 없어요.', 'This computer cannot show the key input window.'), why: av.why }, { status: 409 });
      const out = await askSecretValue({ name: x.JEV_KEY_NAME, label: 'Jev (TypeSafe) API key', lang, mode: 'add' }, { signal: req.signal });
      if (out.result !== 'saved') return Response.json({ ok: true, result: out.result });
      await secrets.saveSecret(ws, { name: x.JEV_KEY_NAME, value: out.value, description: 'Jev (TypeSafe)', lang });
      try {
        await x.callJev(out.value, x.JEV_CHECK);
      } catch (e) {
        if (e?.kind === 'key') { await secrets.removeSecret(ws, x.JEV_KEY_NAME, lang); return Response.json({ error: x.jevMessage('key', lang) }, { status: 400 }); }
        return Response.json({ ok: true, result: 'saved', warning: x.jevMessage(e?.kind, lang, e?.status) }); // 네트워크·한도 — 키는 두고 알린다
      }
      return Response.json({ ok: true, result: 'saved' });
    }

    // Tailscale — 토큰 입력 창 → 읽기 호출(기기 목록)로 확인 → 통과한 토큰만 저장. tailnet은 비밀이 아닌 설정(기본 '-' = 토큰 자신의 tailnet).
    if (id === x.TAILSCALE_ID) {
      const secrets = await import('../../../../../src/agent-secrets.mjs');
      if (action === 'disconnect') { await secrets.removeSecret(ws, x.TAILSCALE_KEY_NAME, lang); await core.setConnectorSetting(ws, x.TAILSCALE_ID, null); return Response.json({ ok: true }); }
      const tailnet = typeof body.tailnet === 'string' && body.tailnet.trim() ? body.tailnet.trim() : '-';
      if (!x.TAILNET_RE.test(tailnet)) return Response.json({ error: x.tailscaleMessage('bad_input', lang) }, { status: 400 });
      const { secretInputProvider, askSecretValue } = await import('../../../../../src/secret-input.mjs');
      const av = secretInputProvider().available();
      if (!av.ok) return Response.json({ error: say(lang, '이 컴퓨터에서는 토큰 입력 창을 띄울 수 없어요.', 'This computer cannot show the token input window.'), why: av.why }, { status: 409 });
      const out = await askSecretValue({ name: x.TAILSCALE_KEY_NAME, label: 'Tailscale API access token (tskey-api-…)', lang, mode: 'add' }, { signal: req.signal });
      if (out.result !== 'saved') return Response.json({ ok: true, result: out.result });
      try {
        await x.tailscaleListDevices(out.value, tailnet);
      } catch (e) {
        return Response.json({ error: x.tailscaleMessage(e?.kind, lang, e?.status), code: e?.kind === 'key' ? 'auth' : e?.kind }, { status: 400 }); // 확인을 못 지난 토큰은 저장하지 않는다
      }
      await secrets.saveSecret(ws, { name: x.TAILSCALE_KEY_NAME, value: out.value, description: 'Tailscale', lang });
      await core.setConnectorSetting(ws, x.TAILSCALE_ID, { tailnet });
      return Response.json({ ok: true, result: 'saved' });
    }

    // 에이지트 — 이 PC의 AIGIT 서버가 답할 때만 mcp.json에 등록
    if (id === x.AIGIT_ID) {
      const { updateMcp, assertArbitraryMcpAllowed } = await import('../../../../../src/market.mjs');
      if (action === 'disconnect') { await updateMcp(ws, (cfg) => { delete cfg.servers[x.AIGIT_ID]; }); return Response.json({ ok: true }); }
      assertArbitraryMcpAllowed();
      const probe = await x.aigitProbe();
      if (!probe.ok) return Response.json({ error: say(lang, '이 PC에서 에이지트 서버가 답하지 않아요. 에이지트를 설치하고 켠 뒤 다시 연결해 주세요.', 'The AIGIT server is not answering on this PC. Install and start AIGIT, then connect again.'), why: probe.why }, { status: 409 });
      await updateMcp(ws, (cfg) => { cfg.servers[x.AIGIT_ID] = x.aigitMcpDef(probe.dir); });
      return Response.json({ ok: true });
    }

    if (action === 'disconnect') {
      await core.disconnectConnector(ws, id);
      return Response.json({ ok: true });
    }
    const custom = await core.listCustomConnectors(ws).catch(() => []);
    const own = custom.find((c) => c.id === id);
    if (own) await x.checkCustomConnectorUrl(own.url, { lang }); // 연결 직전에 다시 — 추가 뒤 DNS가 바뀌었을 수 있다
    const { authUrl } = await connectConnector(ws, id, { lang, catalog: [...connectorCatalogFor(lang), ...custom] });
    return Response.json({ ok: true, authUrl });
  } catch (e) {
    const { safeError } = await import('../../../../../src/connector-extras.mjs');
    return Response.json({ error: safeError(e?.message || e), ...(e?.code ? { code: e.code } : {}) }, { status: 400 });
  }
}
