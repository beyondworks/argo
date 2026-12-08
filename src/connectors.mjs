// MCP OAuth 커넥터 코어 — "로그인만으로" 외부 서비스 연동의 단일 실행 경로.
// 설계서 docs/mcp-oauth-design.md §2-1 / 스파이크 리포트(oauth-spike §②·④ US-1) 실증 코드 기반.
//
// 러너 무관 원칙(§0, 위반 금지): 이 모듈은 러너를 모른다. MCP 클라이언트는 Argo 코어가 실행하고,
// SDK 표면(use_connector)·CLI 표면(tool 블록)은 후속 스토리가 같은 함수(callConnectorTool)로 배선한다.
//
// SDK 자동/Argo 구현 경계(스파이크 §② 경계 지도, SDK 1.30.0 client/auth 소스 실독):
//   SDK 자동 = 401 감지·PRM/AS 디스커버리·DCR·PKCE·토큰 교환·refresh 갱신·오류 자가치유(invalidateCredentials)
//   Argo 몫  = localhost 콜백 서버(포트 0·state 검증·타임아웃·1회용) + 저장 콜백 5종의 영속 + finishAuth 1줄
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, auth as sdkAuth } from '@modelcontextprotocol/sdk/client/auth.js';
import { paths, loadCompany } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { appendEvent } from './events.mjs';
import { googleRestKind, googleRestTools, callGoogleRest } from './google-rest.mjs';
import { serverEnv } from './server-baked-env.mjs';
import { effectiveFullAuto } from './permission-level.mjs'; // 에이전트별 권한 — chat.mjs와 같은 판정 함수

/* ─── 토큰 보관 — 커넥터 전용 네임스페이스 (설계서 §2-1·§2-4) ───
   회사 루트 직속 도트파일 = 기존 4중 계약에 자동 편입된다(불변식 전수 수색 2026-07-31):
   ① 권한 게이트: 직속 도트 항목은 크루의 **파일 도구**(Read/Write/Edit/Glob/Grep)와 MCP 인자에서
      하드 차단(permission-gate.mjs — "회사 금고"). 셸은 리터럴 1차 방어일 뿐이고(BASH_GUARDED에
      이 파일명을 명시 등재해야 걸린다 — 분리 검수 M1 실측: 등재 전엔 `cat`이 통과했다), CLI 러너
      (codex·gemini·antigravity)는 애초에 이 게이트를 지나지 않는다(docs/runner-isolation-limits.md).
      "하드 차단"을 무조건으로 읽지 말 것 — 표면별 한계가 다르다.
   ② 내보내기: 직속 도트 항목은 클라우드 export 제외(export.mjs)
   ③ 옵시디언 임포트: 도트 규칙이 걸러 반입 안 됨(obsidian-import.mjs)
   ④ 파일 모드: writeJsonAtomic이 0600(jsonstore.mjs P1-8)
   ⑤ sync만 명시 등재 필요 — sync.mjs EXCLUDE에 이 파일명 추가(기기·회사 스코프: 토큰은 동기화하지
      않고 다른 기기는 그 기기에서 다시 연결한다 — .workroots.json과 같은 원칙, 설계서 §2-1).
   러너 자격(.secrets.json)과 분리하는 이유: 러너 자격은 봉투 동기화 대상이지만 커넥터 토큰은
   기기 로컬이라 수명 규칙이 다르다 — 한 파일에 섞으면 sync 경계가 파일 단위로 갈라지지 않는다. */
export const CONNECTOR_SECRETS_BASE = '.connector-secrets.json';
/** API 키 커넥터(Jev·Tailscale) — 원격 MCP가 아니라 connector-extras.mjs KEY_CONNECTORS가 실행한다. callConnectorTool·listConnectorTools·connectorBriefing이 이 id들만 갈라 보낸다. */
export const KEY_CONNECTOR_IDS = Object.freeze(['jev', 'tailscale']);
const isKeyConnector = (id) => KEY_CONNECTOR_IDS.includes(id);
/** 커넥터별 비밀이 아닌 설정(예: Tailscale tailnet 이름) — 커넥터 저장소의 settings 칸(기기·회사 스코프). */
export async function connectorSetting(wsId, id) {
  return (await loadStore(wsId).catch(() => ({ servers: {} }))).settings?.[id] ?? null;
}
export async function setConnectorSetting(wsId, id, value) {
  return lockStore(wsId, async () => {
    const s = await loadStore(wsId);
    s.settings = { ...(s.settings ?? {}) };
    if (value == null) delete s.settings[id]; else s.settings[id] = value;
    await writeJsonAtomic(storeFile(wsId), s);
  });
}
const storeFile = (wsId) => join(paths(wsId).root, CONNECTOR_SECRETS_BASE);
const lockStore = (wsId, fn) => withLock(`connector:${wsId}`, fn, { file: storeFile(wsId) }); // OAuth 토큰 회전 저장 — 프로세스 간 잠금 포함(M-b)

/** 인증이 필요한 커넥터인가 — 고정 client_id(구글류) 또는 scopes가 있는 정의. 이런 항목은 토큰 없이 connected가 될 수 없다. */
const defNeedsAuth = (def) => !!(def?.oauth?.client_id || def?.scopes?.length);
/** 저장된 기록이 인증 필요 항목인가 — 새 기록은 authRequired, 옛 기록은 고정 client(startConnect가 선기입)·DCR로 받은 client로 안다.
    진짜 무보호 서버의 기록에는 둘 다 없다. */
const recNeedsAuth = (rec) => !!(rec?.authRequired || rec?.client?.client_id);
/** 판정용 상태 — 인증 필요 기록인데 토큰 없이 'connected'면(옛 버전이 initialize 무인증 통과를 연결 완료로 저장한 것, 2026-10-14) 재연결 필요로 본다.
    읽기·판정만 하고 저장소는 고치지 않는다(다음 [다시 연결]이 고쳐 쓴다). */
const liveStatus = (rec) => (rec?.status === 'connected' && recNeedsAuth(rec) && !rec?.tokens?.access_token ? 'reauth' : rec?.status);

async function loadStore(wsId) {
  // 손상 시 readJson이 .corrupt 백업 후 throw — 조용한 폴백 없이 1회 명시 실패, 다음 로드는 빈 상태로
  // 자가치유(러너 자격 loadSecrets와 같은 계약). UI엔 미연결로 노출된다.
  const s = await readJson(storeFile(wsId), {});
  if (!s.servers) s.servers = {};
  return s;
}

/** 서버 레코드 부분 갱신(원자·직렬화). patch 값 null = 필드 삭제(토큰 무효화용). */
function patchServer(wsId, serverId, patch) {
  return lockStore(wsId, async () => {
    const s = await loadStore(wsId);
    const next = { ...(s.servers[serverId] ?? {}), ...patch, updatedAt: new Date().toISOString() };
    for (const k of Object.keys(next)) if (next[k] === null) delete next[k];
    s.servers[serverId] = next;
    await writeJsonAtomic(storeFile(wsId), s);
    return next;
  });
}

/* ─── OAuthClientProvider — SDK client/auth 계약 구현 (저장 콜백 5종 = 커넥터 저장소 영속) ───
   connect 모드(onRedirect 제공): 인가 URL을 붙잡아 호출부에 넘긴다(브라우저 열기는 호출부 몫).
   headless 모드(풀 호출용): refresh까지 실패해 SDK가 재인가를 요구하면(redirectToAuthorization 도달)
   ARGO_REAUTH를 던져 "재연결 필요" 강등 신호로 삼는다 — 조용한 무동작 금지. */
const REAUTH = 'ARGO_REAUTH';
const isReauthErr = (e) => e instanceof UnauthorizedError || e?.code === REAUTH;

function makeProvider(wsId, serverId, { redirectUrl = null, state = null, scopes = null, onRedirect = null } = {}) {
  const redirect = redirectUrl ?? 'http://127.0.0.1/argo-connector-headless'; // headless에선 URL 조립용 자리값(도달 전 REAUTH로 이탈)
  return {
    redirectUrl: redirect,
    clientMetadata: {
      client_name: 'Argo Connector',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none', // 퍼블릭 클라이언트(데스크톱) — PKCE가 방어(스파이크 §② 왕복 실증)
      ...(scopes?.length ? { scope: scopes.join(' ') } : {}),
    },
    ...(state ? { state: () => state } : {}),
    // 사전 등록 client(구글류 DCR 미지원)는 startConnect가 store.client로 선기입 → SDK가 DCR을
    // 건너뛴다(auth.js 소스 확인: clientInformation()이 truthy면 registerClient 미호출).
    async clientInformation() { return (await loadStore(wsId)).servers[serverId]?.client; },
    async saveClientInformation(info) { await patchServer(wsId, serverId, { client: info }); },
    async tokens() { return (await loadStore(wsId)).servers[serverId]?.tokens; },
    async saveTokens(t) {
      // refresh 자동 갱신(풀 호출 중)도 여기로 온다 — 갱신 성공은 곧 연결 정상(자가치유 시 정직 상태 복귀).
      await patchServer(wsId, serverId, { tokens: t, status: 'connected', error: null, errorCode: null });
    },
    async saveCodeVerifier(v) { await patchServer(wsId, serverId, { verifier: v }); },
    async codeVerifier() {
      const v = (await loadStore(wsId)).servers[serverId]?.verifier;
      if (!v) throw new Error('PKCE verifier 없음 — 연결을 처음부터 다시 시작해 주세요');
      return v;
    },
    async redirectToAuthorization(url) {
      if (onRedirect) return void onRedirect(url);
      const e = new Error('토큰 갱신 실패 — 재연결이 필요합니다');
      e.code = REAUTH;
      throw e;
    },
    async invalidateCredentials(scope) {
      // SDK 자가치유 신호(auth() 소스: InvalidClient/UnauthorizedClient→'all', InvalidGrant→'tokens').
      // 죽은 자격을 지워 정직 상태로 — 'verifier'는 진행 상태 정리일 뿐이라 강등하지 않는다.
      if (scope === 'verifier') return void await patchServer(wsId, serverId, { verifier: null });
      await patchServer(wsId, serverId, {
        tokens: null, verifier: null,
        ...(scope === 'all' || scope === 'client' ? { client: null } : {}),
        status: 'reauth', errorCode: 'reauth_required', error: connectorMessage('reauth_required', 'ko', serverId),
      });
    },
  };
}

/* ─── 연결 시작 — 인가 URL 생성 + localhost 콜백 수신 + 토큰 영속 (설계서 §2-1 startConnect) ─── */
const CONNECT_TIMEOUT_MS = 120_000;
const LOOPBACK = '127.0.0.1';
/** 평문 http 허용 = loopback뿐(그 외는 TLS 필수 — OAuth 2.1). 호스트명 loopback 별칭도 인정. */
export function isTlsOrLoopback(u) {
  let h;
  try { h = new URL(u); } catch { return false; }
  if (h.protocol === 'https:') return true;
  if (h.protocol !== 'http:') return false;
  return h.hostname === LOOPBACK || h.hostname === 'localhost' || h.hostname === '::1' || h.hostname === '[::1]';
}
const DONE_PAGE = '<!doctype html><meta charset="utf-8"><title>Argo</title>'
  + '<body style="font-family:sans-serif;padding:2rem">연결되었습니다 — 이 창을 닫아 주세요. / Connected — you may close this tab.</body>';

/**
 * OAuth 연결 시작. serverDef = { id, url, scopes?, redirect_port?, oauth?: { client_id, client_secret? } }.
 * 반환 { authUrl, done }: authUrl = 브라우저로 열 인가 URL(여는 건 호출부 몫 — 데스크톱 opener/웹 표기),
 * done = 완료 프라미스(항상 resolve: { ok, serverId, error? }) — 웹 UI는 done 또는 listConnections 폴링으로
 * 완료를 안다(저장소 status: connecting → connected | error). 무보호 서버(인가 불요)는 authUrl=null 즉시 완료.
 * timeoutMs는 테스트 주입용 노브 — 기본 120s(설계서 §2-1).
 */
export async function startConnect(wsId, serverDef, { timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  const id = serverDef?.id;
  const url = serverDef?.url;
  if (typeof id !== 'string' || !id.trim() || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    throw new Error('커넥터 정의가 잘못되었습니다 — id·url이 필요합니다');
  }
  // 평문 http는 loopback(로컬 테스트 서버)에만 허용 — OAuth 2.1은 그 외 TLS 필수다. 베어러 토큰이
  // 평문으로 흐르는 원격 서버는 카탈로그에 실려도 여기서 막는다(검수 L2).
  if (!isTlsOrLoopback(url)) throw new Error('원격 커넥터는 https만 허용됩니다(평문 http는 로컬 전용)');
  dropPool(wsId, id); // 재연결 시 옛 토큰을 문 풀 클라이언트가 살아남지 않게
  await patchServer(wsId, id, {
    url, status: 'connecting', error: null, errorCode: null, verifier: null,
    ...(defNeedsAuth(serverDef) ? { authRequired: true } : {}),
    ...(serverDef.oauth?.client_id
      ? { client: { client_id: serverDef.oauth.client_id, ...(serverDef.oauth.client_secret ? { client_secret: serverDef.oauth.client_secret } : {}) } }
      : {}),
  });

  // localhost 콜백 서버 — loopback 전용·포트 0 임의 배정·state 필수·1회용(설계서 §2-4). SDK 미제공 구간.
  const state = randomUUID();
  // 경로는 **고정**이어야 한다. 한때 난수 세그먼트를 넣었지만(포트 훑는 페이지 차단 의도) 재인가가
  // 통째로 깨졌다(분리 검수 2R 실측 400 `Unregistered redirect_uri`): redirect_uri는 DCR 등록·콘솔
  // 사전 등록으로 **영속**되는데 RFC 8252는 포트만 완화하고 경로는 정확 일치를 요구한다. 즉 매 시도
  // 경로가 바뀌면 두 번째 연결부터(그리고 사전 등록 client_id는 첫 연결부터) 실패한다.
  const cbPath = '/callback';
  let settle;
  const arrived = new Promise((r) => { settle = r; });
  const cb = http.createServer((req, res) => {
    const u = new URL(req.url, `http://${LOOPBACK}`);
    if (u.pathname !== cbPath) { res.writeHead(404).end(); return; } // favicon 등은 시도 소비 아님
    if (u.searchParams.get('state') !== state) {
      // state 불일치 = 위조·혼선 콜백(CSRF 방어) — 거부하되 **시도는 죽이지 않는다**. 코드 배달은
      // 정상 state로만 가능하고 타임아웃이 상한을 주므로 무시해도 보안은 동일한 반면, 종료시키면
      // 로컬 포트를 훑는 아무 웹페이지나 진행 중 인가를 끊을 수 있다(그게 난수 경로로 막으려던 것).
      // 응답에 쿼리값을 되비추지 않는다(반사 XSS 차단 — 고정 문구만).
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('state mismatch');
      return;
    }
    const authErr = u.searchParams.get('error');
    if (authErr) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE_PAGE.replace('연결되었습니다', '연결이 거부되었습니다').replace('Connected', 'Authorization failed'));
      settle({ errorCode: 'auth_denied', detail: authErr.replace(/[^\w.-]/g, '_') });
      return;
    }
    const code = u.searchParams.get('code');
    if (!code) { res.writeHead(400).end('missing code'); settle({ errorCode: 'no_code' }); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE_PAGE);
    settle({ code });
  });
  // 포트: 카탈로그가 고정 포트(redirect_port)를 주면 그 포트, 아니면 OS가 고른다. 미리 등록한 클라이언트만 받는 인가 서버(예: DCR을 끈 Supabase OAuth 2.1)는
  // redirect_uri를 포트까지 정확히 맞추므로 고정 포트가 필요하다(지금 카탈로그에 이 칸을 쓰는 항목은 없다). 그 포트가 쓰이는 중이면 연결 시작이 실패한다(조용히 다른 포트로 가지 않는다)
  await new Promise((resolve, reject) => { cb.on('error', reject); cb.listen(Number.isInteger(serverDef.redirect_port) ? serverDef.redirect_port : 0, LOOPBACK, resolve); });
  // 바인드 실측 검증(fail-closed) — 이 콜백은 설계서 §2-4의 유일한 네트워크 표면이고, 바인드 주소
  // 한 글자가 바뀌면 조용히 LAN에 열린다. 리터럴로 비교하는 게 핵심이다: 위 LOOPBACK 상수와
  // 대조하면 상수를 바꾼 변이가 스스로를 통과시킨다(자기 참조 앵커).
  const bound = cb.address();
  if (bound?.address !== '127.0.0.1') {
    cb.close();
    throw new Error(`콜백 서버가 loopback이 아닌 주소에 열렸습니다(${bound?.address}) — 연결을 중단합니다`);
  }
  const redirectUrl = `http://${LOOPBACK}:${bound.port}${cbPath}`;

  let authUrl = null;
  const provider = makeProvider(wsId, id, { redirectUrl, state, scopes: serverDef.scopes, onRedirect: (u) => { authUrl = String(u); } });
  const probe = new Client({ name: 'argo-connector', version: '1.0.0' });
  try {
    // 접속 시도 → 401이면 SDK가 디스커버리→(DCR)→PKCE→인가 URL 생성까지 자동 수행 후 REDIRECT 신호
    // (UnauthorizedError)를 낸다 — 스파이크 실왕복 실증. 이 호출이 연결 버튼의 인가 "선행 트리거"이기도
    // 하다(구글류: 401이 tools/call에서야 뜨는 서버도 여기서 auth를 유발 — 스파이크 §② 특이점 1).
    await probe.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider: provider }));
    await probe.close().catch(() => {});
    // initialize가 무인증으로 통과했다. 진짜 무보호 서버면 여기서 끝이지만, 구글 원격 MCP(Gmail·Calendar)는 initialize·tools/list를 무인증으로 받고
    // tools/call에서만 401을 낸다(2026-10-14 실측) — 인증이 필요한 정의(고정 client·scopes)인데 토큰이 없으면 connected로 저장하지 않고 동의 흐름을 직접 시작한다.
    // scope는 카탈로그 값을 넘긴다: 비우면 SDK가 PRM scopes_supported 전체(구글은 mail.google.com 전권 포함)를 요청한다(SDK auth.js resolvedScope).
    const hasTokens = !!(await loadStore(wsId)).servers[id]?.tokens?.access_token;
    if (defNeedsAuth(serverDef) && !hasTokens) {
      const r = await sdkAuth(provider, { serverUrl: new URL(url), ...(serverDef.scopes?.length ? { scope: serverDef.scopes.join(' ') } : {}) });
      if (r !== 'REDIRECT' || !authUrl) throw new Error(`인가를 시작하지 못했습니다(${r})`);
      throw new UnauthorizedError('initialize는 무인증 통과 — 동의가 필요합니다'); // 아래 catch가 401 경로와 같은 동의 흐름으로 잇는다
    }
    cb.close();
    await patchServer(wsId, id, { status: 'connected', error: null, errorCode: null });
    return { authUrl: null, callbackAddress: bound.address, done: Promise.resolve({ ok: true, serverId: id }) }; // 무보호 서버(또는 이미 토큰이 있는 재연결) — 인가 불요
  } catch (e) {
    await probe.close().catch(() => {});
    if (!(e instanceof UnauthorizedError) || !authUrl) {
      cb.close();
      const detail = String(e?.message ?? e);
      await patchServer(wsId, id, { status: 'error', errorCode: 'connect_failed', errorDetail: detail, error: connectorMessage('connect_failed', 'ko', detail) });
      throw e; // 즉시 실패(디스커버리 불가 등)는 호출부가 바로 보여준다 — 조용한 무동작 금지
    }
  }

  const done = (async () => {
    const timer = setTimeout(() => settle({ errorCode: 'auth_timeout', detail: Math.round(timeoutMs / 1000) }), timeoutMs);
    timer.unref?.();
    const out = await arrived;
    clearTimeout(timer);
    cb.close(); // 1회용 — 첫 결과(성공·거부·타임아웃)로 콜백 창구를 닫는다
    if (out.errorCode) {
      // 테스트 사용자 한정 커넥터에서 구글이 막은 모양(access_denied·시간 초과)이면 등록 안내로 바꿔 저장한다 — 원래 사유는 errorDetail에 남는다.
      if (serverDef.testUsersOnly && ((out.errorCode === 'auth_denied' && out.detail === 'access_denied') || out.errorCode === 'auth_timeout')) out.errorCode = 'test_users_only';
      const text = connectorMessage(out.errorCode, 'ko', out.detail);
      await patchServer(wsId, id, { status: 'error', errorCode: out.errorCode, errorDetail: out.detail ?? null, error: text });
      return { ok: false, serverId: id, errorCode: out.errorCode, error: text };
    }
    try {
      // 토큰 교환(PKCE verifier 포함)은 SDK 몫 — finishAuth 1줄(스파이크 경계 지도). 성공 시 saveTokens가
      // status:'connected'로 영속한다.
      await new StreamableHTTPClientTransport(new URL(url), { authProvider: provider }).finishAuth(out.code);
      await patchServer(wsId, id, { verifier: null }); // 1회용 verifier 정리
      return { ok: true, serverId: id };
    } catch (e) {
      const detail = String(e?.message ?? e);
      const text = connectorMessage('exchange_failed', 'ko', detail);
      await patchServer(wsId, id, { status: 'error', errorCode: 'exchange_failed', errorDetail: detail, error: text });
      return { ok: false, serverId: id, errorCode: 'exchange_failed', error: text };
    }
  })();
  // callbackAddress = 실제 바인드 주소 관측창(테스트가 loopback 불변식을 행동으로 단언한다 — 검수 M2).
  return { authUrl, callbackAddress: bound.address, done };
}

/* ─── 연결 풀 + tools/list 캐시 (설계서 §2-1 callConnectorTool) ───
   규모(관문 0.5): 풀 엔트리 = "최근 5분 내 호출한" 회사×서버당 1 — 소켓/fd 1 + Client 객체(수 KB) +
   tools 캐시(도구 30개 × 스키마 ≈ 30~60KB) ≈ 엔트리당 ~70KB. 회사 100 × 서버 3이 전부 활성인 최악에도
   300 엔트리 ≈ 21MB·fd 300. 유휴 5분 소거(스위프 60s, O(엔트리 수))로 평시 상주는 회사당 0~3개.
   소거 비용 = 풀 재생성 시 connect+tools/list 왕복 2회. */
const POOL_IDLE_MS = 5 * 60_000;
const POOL_SWEEP_MS = 60_000;
const pools = new Map(); // `${wsId}:${serverId}` → { ready, client, tools, lastUsed, close }
/** 풀 회수 계측 — "닫혔는가"를 테스트가 행동으로 단언하기 위한 관측창. 검수 M3는 누수를 계측으로
    잡아냈는데(close 0회) 테스트에는 그 관측이 없어 초록이었다. 동작에는 영향 없는 카운터다. */
export const poolStats = { opened: 0, closed: 0 };
let sweeper = null;
const poolKey = (wsId, serverId) => `${wsId}:${serverId}`;

function ensureSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    const now = Date.now();
    for (const [k, p] of pools) if (now - p.lastUsed > POOL_IDLE_MS) { pools.delete(k); p.close(); }
  }, POOL_SWEEP_MS);
  sweeper.unref?.(); // 유휴 프로세스 종료를 막지 않는다
}

function dropPool(wsId, serverId) {
  const p = pools.get(poolKey(wsId, serverId));
  if (p) { pools.delete(poolKey(wsId, serverId)); p.close(); }
}

/** 전체 풀 종료 — 셧다운·테스트 정리용(열린 소켓이 프로세스 종료를 막지 않게). */
export async function closeConnectorPools() {
  for (const [k, p] of pools) { pools.delete(k); p.close(); }
  if (sweeper) { clearInterval(sweeper); sweeper = null; }
}

function getPooled(wsId, serverId, url) {
  const k = poolKey(wsId, serverId);
  let entry = pools.get(k);
  const reused = !!entry;
  if (!entry) {
    entry = { client: null, tools: [], lastUsed: Date.now(), close: () => {} };
    entry.ready = (async () => {
      const client = new Client({ name: 'argo-connector', version: '1.0.0' });
      poolStats.opened += 1;
      // close는 **생성 직후** 건다 — connect 성공 후 tools/list가 실패하는 경로(구글류: 401이
      // tools/call에서야 뜬다)에서 할당을 뒤로 미루면 close가 no-op으로 남아 원격 세션(DELETE 미발송)과
      // fd가 회수되지 않는다(검수 M3 계측: 그 경로 close 0회). SDK는 connect 자체 실패만 스스로 닫는다.
      // 멱등 — ready.catch와 dropPool이 같은 엔트리를 닫으러 올 수 있다.
      let closed = false;
      entry.close = () => {
        if (closed) return;
        closed = true;
        poolStats.closed += 1;
        client.close().catch(() => {});
      };
      // headless provider — 401은 SDK가 저장 refresh 토큰으로 자동 갱신·재시도(스파이크 실증),
      // 그마저 실패하면 REAUTH가 던져져 아래 호출부가 "재연결 필요"로 강등한다.
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider: makeProvider(wsId, serverId, {}) }));
      const list = await client.listTools();
      entry.client = client;
      entry.tools = list.tools ?? [];
    })();
    // 생성 실패가 풀을 오염시키지 않게 + **연결된 소켓 회수까지**. 이 핸들러가 호출부(dropPool)보다
    // 먼저 돌아 엔트리를 지우므로, 여기서 close를 안 하면 dropPool은 빈손이 되고 누수가 남는다.
    entry.ready.catch(() => { if (pools.get(k) === entry) pools.delete(k); entry.close(); });
    pools.set(k, entry);
    ensureSweeper();
  }
  entry.lastUsed = Date.now();
  return { entry, reused };
}

/* 크루·UI가 읽는 문구는 ko/en 둘 다(다국어 상시 규칙). 코드(error)는 안정 식별자로 고정하고
   사람 문구만 언어별로 — 소비자(SDK 표면·CLI 표면·설정 카드)가 회사 언어를 넘긴다. */
/** 구글 검수 전 커넥터(testUsersOnly)의 테스트 사용자 등록 요청 연락처 — 유건 지정(2026-10-14). 안내 문구가 이 상수만 쓴다. */
export const CONNECTOR_REGISTER_EMAIL = 'yg@leankim.xyz';
const MSG = {
  not_connected: {
    ko: (s) => `커넥터 '${s}'가 연결되어 있지 않습니다 — 설정에서 연결해 주세요`,
    en: (s) => `Connector '${s}' is not connected — connect it in Settings`,
  },
  not_connected_status: {
    ko: (s, d) => `커넥터 '${s}' 상태: ${d} — 설정에서 다시 연결해 주세요`,
    en: (s, d) => `Connector '${s}' status: ${d} — reconnect it in Settings`,
  },
  // 손님 턴 — 커넥터는 주인의 계정(메일·드라이브 등)이다. 읽기 도구는 결재 없이 통과하므로(connectorToolNeedsApproval)
  // 주인이 아닌 사람의 요청이 주인의 메일을 읽는 자리였다(규칙 9). 결재 게이트보다 **앞에서** 막는다.
  guest_blocked: {
    ko: (s) => `커넥터 '${s}'는 주인의 계정이라 주인이 아닌 사람의 요청으로는 쓸 수 없습니다 — 필요하면 주인에게 결재를 올리세요`,
    en: (s) => `Connector '${s}' is the owner's account and can't be used for someone else's request — file an approval for the owner if needed`,
  },
  reauth_required: {
    ko: (s) => `커넥터 '${s}' 인증이 만료되었습니다 — 설정에서 다시 연결해 주세요`,
    en: (s) => `Connector '${s}' authorization expired — reconnect it in Settings`,
  },
  call_failed: {
    ko: (s, d) => `커넥터 호출 실패(${s}): ${d}`,
    en: (s, d) => `Connector call failed (${s}): ${d}`,
  },
  // 연결 시도 실패 — 저장 시 errorCode로 남겨 UI·크루 문구를 회사 언어로 다시 그린다(검수 2R L1:
  // 코드 없이 한국어만 저장하면 영어 모드 문구에 한국어가 그대로 보간된다).
  connect_failed: { ko: (d) => `서버에 연결할 수 없습니다: ${d}`, en: (d) => `Could not reach the server: ${d}` },
  auth_timeout: { ko: (n) => `브라우저 인가가 ${n}초 안에 완료되지 않았습니다`, en: (n) => `Authorization was not completed within ${n}s` },
  auth_denied: { ko: (d) => `인가가 거부되었습니다(${d})`, en: (d) => `Authorization was denied (${d})` },
  // 구글 '제한' 범위 커넥터(카탈로그 testUsersOnly) — 구글 검수(CASA) 전에는 콘솔의 테스트 사용자만 로그인된다. 그 밖의 계정은 구글이 403 access_denied로
  // 막고(돌아오면 error=access_denied, 구글 화면에서 멈추면 시간 초과), 사용자는 이유를 모른 채 실패만 본다 — 원인과 할 일을 숨기지 않는다(검수 1, 2026-10-14).
  // 등록 요청 연락처(유건 지정 2026-10-14)는 CONNECTOR_REGISTER_EMAIL 한 곳에만 둔다. 설정 카드가 오류 문구 안의 주소를 mailto 링크로 그린다.
  test_users_only: {
    ko: (d) => `${/^\d+$/.test(String(d)) ? `브라우저 인가가 ${d}초 안에 끝나지 않았습니다. 구글 화면에 'Error 403: access_denied'가 보였다면, ` : '연결이 거부되었습니다(access_denied). '}구글 검수 전이라 등록된 사용자만 연결할 수 있습니다 — 연결할 Gmail 주소를 ${CONNECTOR_REGISTER_EMAIL}로 보내 등록을 요청하세요`,
    en: (d) => `${/^\d+$/.test(String(d)) ? `Authorization did not finish within ${d}s. If Google showed 'Error 403: access_denied', this` : 'The connection was denied (access_denied). This'} app is awaiting Google's review, so only registered users can connect — email the Gmail address you want to connect to ${CONNECTOR_REGISTER_EMAIL} to request registration`,
  },
  no_code: { ko: () => '콜백에 인가 코드가 없습니다', en: () => 'The callback did not carry an authorization code' },
  exchange_failed: { ko: (d) => `토큰 교환에 실패했습니다: ${d}`, en: (d) => `Token exchange failed: ${d}` },
  // 카탈로그에 없는 id로 연결을 시도(오래된 화면·잘못된 요청) — market.connectConnector가 던진다.
  not_in_catalog: { ko: (s) => `카탈로그에 없는 커넥터입니다: ${s}`, en: (s) => `No such connector in the catalog: ${s}` },
  // 결재 대기 — 실패가 아니라 "아직"이다. 크루가 이 문구를 읽고 사장에게 기다리라고 말한다.
  approval_pending: {
    ko: (t) => `이 작업(${t})은 회사 밖으로 나가는 쓰기라 사용자 결재가 필요합니다. 결재를 올렸습니다 — 승인되면 자동으로 실행되고 결과를 이어서 보고합니다.`,
    en: (t) => `This action (${t}) writes outside the company, so it needs the user's approval. The request is filed — once approved it runs automatically and I'll report back.`,
  },
};

/** 이 도구가 결재 대상인가(순수) — **서버 annotations가 1순위**다.
    `readOnlyHint === false`가 곧 "쓰기"라는 서버 자신의 선언이고, 구글 3종은 전 도구에 이걸 준다(실측
    2026-08-01: 9/9·13/13·8/8). 이름 휴리스틱(create_·delete_로 시작하면 쓰기)은 서버가 말해 주는데도
    우리가 짐작하는 것이라, 새 도구가 생길 때마다 조용히 틀린다.
    카탈로그 `dangerous`는 **보완재**다: annotations를 안 주는 서버에서만 쓰이고, 주는 서버에서는
    둘 중 하나만 쓰기라 해도 쓰기로 본다(안전한 방향으로 틀린다).
    readOnlyHint가 true면 결재 없이 통과 — 조회까지 결재를 걸면 크루가 아무것도 못 하고 사장은
    승인 버튼에 파묻힌다. (export: 회귀 테스트·설정 카드 표기 공용) */
export function connectorToolNeedsApproval(toolName, tools = [], dangerous = [], readOnlyAllow = null) {
  // 허용 목록(fail-closed) 항목 — 카탈로그 readOnlyAllow가 있으면 그 목록의 읽기 도구만 결재 없이 통과하고, 그 밖은 annotations와 상관없이
  // 결재다(서버가 새 도구를 더하거나 readOnlyHint를 잘못 줘도 결재로 간다 — Gmail 검수 1, 총괄 결정 2026-10-14). 이 칸이 없는 항목은 종전 판정 그대로.
  if (Array.isArray(readOnlyAllow)) return !readOnlyAllow.includes(toolName);
  const t = tools.find((x) => x?.name === toolName);
  const hint = t?.annotations?.readOnlyHint;
  if (hint === true) return false;                     // 서버가 "읽기 전용"이라고 말한 경우만 면제
  if (hint === false) return true;                     // 서버가 "쓰기"라고 말했다
  return dangerous.includes(toolName);                 // 서버가 말을 안 했다 — 보완 목록으로 판정
}

/** 풀 오토(회사 단위 스위치, 유건 확정 2026-09-26)에서도 결재를 유지하는 3계급 — 삭제·구매/결제·민감
    정보 변경. 판정은 ① 서버 annotations.destructiveHint(삭제만 — MCP 표준에 이 하나뿐), ② 도구 이름에
    유건이 확정한 키워드가 **부분 문자열로** 있는가다. 부분 문자열은 과차단 쪽으로 기운다(예:
    "send_payload"가 "pay"에 걸림) — 애매하면 결재를 유지하라는 지시(요구사항 3)를 그대로 따른 것이라
    의도한 보수적 판정이다. 이름 규칙이 서비스마다 달라 정확한 토큰 경계를 잡을 표준이 없다.
    (export: 순수함수 — 단위 테스트가 유건이 준 경계 예시를 그대로 잰다) */
const CONNECTOR_DELETE_WORDS = ['delete', 'remove', 'trash', 'destroy', 'purge'];
// transfer·refund 추가(분리 검수 MEDIUM, 2026-09-26) — 계좌 이체·환불도 돈이 움직이는 일이다.
const CONNECTOR_PURCHASE_WORDS = ['purchase', 'buy', 'order', 'checkout', 'pay', 'charge', 'subscription', 'transfer', 'refund'];
// login·auth·connect·disconnect·unlink·revoke·filter·forward 추가(분리 검수 MEDIUM, 2026-09-26) — 로그인
// 연결/해제(계정 자체를 바꾸는 일)와 메일 필터·자동전달 규칙(제3자에게 정보가 새는 길을 여는 일)까지 포함.
// 과차단(예: "reconnect_call" 같은 무관한 이름도 걸림)은 요구사항 3의 "애매하면 결재"를 그대로 따른
// 의도된 선택이다.
const CONNECTOR_SENSITIVE_WORDS = ['share', 'permission', 'acl', 'invite', 'public', 'password', 'credential', 'token', 'secret', 'key', 'oauth', 'billing', 'account', 'login', 'auth', 'connect', 'disconnect', 'unlink', 'revoke', 'filter', 'forward'];
// 발송(send·reply) 추가(Gmail 검수 1, 총괄 결정 2026-10-14) — 메일·메시지를 남에게 보내는 일은 되돌릴 수 없어 풀 오토에서도 결재를 유지한다.
// 유건 9/26 경계 예시의 "gmail send = 자동"을 바꾼 것이다. forward(자동전달)는 위 sensitive에 이미 있다. draft_send·send_draft·reply_all은 부분 문자열로 함께 잡힌다.
const CONNECTOR_SEND_WORDS = ['send', 'reply'];
const hasAnyWord = (name, words) => words.some((w) => name.includes(w));

/** 이 도구가 풀 오토에서도 결재가 필요한 계급 중 무엇인가 — 'delete'|'purchase'|'sensitive'|'send'|'general'.
    'general'만 풀 오토가 결재를 건너뛴다. */
export function connectorRiskCategory(toolName, annotations = {}) {
  const name = String(toolName ?? '').toLowerCase();
  if (annotations?.destructiveHint === true || hasAnyWord(name, CONNECTOR_DELETE_WORDS)) return 'delete';
  if (hasAnyWord(name, CONNECTOR_PURCHASE_WORDS)) return 'purchase';
  if (hasAnyWord(name, CONNECTOR_SENSITIVE_WORDS)) return 'sensitive';
  if (hasAnyWord(name, CONNECTOR_SEND_WORDS)) return 'send';
  return 'general';
}

/** 풀 오토여도 이 도구는 결재를 유지해야 하는가(연결 서비스 쓰기 전용 — 셸 고위험 결재(risky-shell.mjs)와는
    무관, 그건 손대지 않는다). general이 아니면 전부 결재 유지. */
export function connectorAlwaysNeedsApproval(toolName, annotations = {}) {
  return connectorRiskCategory(toolName, annotations) !== 'general';
}

/** 사람 문구 — 안정 코드(error)와 분리해서 언어만 고른다. */
export const connectorMessage = (key, lang, ...a) => (MSG[key][lang === 'en' ? 'en' : 'ko'])(...a);
/** 실패 결과 — error는 소비자가 분기하는 안정 코드, content는 크루가 읽는 회사 언어 문구. */
const fail = (error, text) => ({ ok: false, isError: true, error, content: [{ type: 'text', text }] });

async function callViaPool(wsId, serverId, url, tool, args, retryLeft, lang) {
  const { entry, reused } = getPooled(wsId, serverId, url);
  try {
    await entry.ready;
    const r = await entry.client.callTool({ name: tool, arguments: args });
    entry.lastUsed = Date.now();
    return { ok: !r.isError, isError: !!r.isError, content: r.content ?? [] };
  } catch (e) {
    dropPool(wsId, serverId); // 죽은 연결이 풀에 남지 않게
    if (isReauthErr(e)) {
      // SDK 자동 refresh까지 실패한 최종 실패 — "재연결 필요"로 강등(조용한 무동작 금지, 설계서 §2-1).
      // 저장 error에는 코드를 같이 남긴다 — 설정 카드(US-6)가 언어에 맞게 다시 그릴 수 있게.
      await patchServer(wsId, serverId, { status: 'reauth', errorCode: 'reauth_required', error: connectorMessage('reauth_required', 'ko', serverId) });
      return fail('reauth_required', connectorMessage('reauth_required', lang, serverId));
    }
    // 유휴 서버가 끊은 stale 소켓을 재사용했을 수 있다 — 새 연결로 1회만 재시도(무한 재시도 금지).
    if (retryLeft > 0 && reused) return callViaPool(wsId, serverId, url, tool, args, retryLeft - 1, lang);
    return fail('call_failed', connectorMessage('call_failed', lang, `${serverId}/${tool}`, String(e?.message ?? e)));
  }
}

/** 구글 REST 백엔드 실행 — 토큰 갱신은 저장소(이 파일의 patchServer)에 저장하고, invalid_grant는 풀 경로와 같은 'reauth' 강등으로 바꾼다.
    client secret은 연결 때 기록에 저장된 값을 쓰고, 없으면(옛 기록·다른 전달 경로) 카탈로그의 환경변수 이름으로 serverEnv(src/server-baked-env.mjs)에서 읽는다. */
async function callViaGoogleRest(wsId, serverId, rec, tool, args, lang) {
  const client = { ...(rec.client ?? {}) };
  if (!client.client_secret) {
    const { connectorCatalogFor } = await import('./market.mjs'); // 동적 — market→connectors 순환 방지
    const name = connectorCatalogFor('ko').find((c) => c.id === serverId)?.oauth?.client_secret_env;
    const v = name ? serverEnv(name) : ''; // market.mjs connectorReady·resolveClientSecret과 같은 해석 — 실행 환경 먼저, 없으면 빌드 때 구운 서버 전용 값(앱 번들·셀프호스트)
    if (v) client.client_secret = v;
  }
  const r = await callGoogleRest(googleRestKind(rec.url), tool, args, {
    key: `${wsId}:${serverId}`, tokens: rec.tokens, client, lang,
    saveTokens: (t) => patchServer(wsId, serverId, { tokens: t, status: 'connected', error: null, errorCode: null }),
  });
  if (r.reauth) {
    await patchServer(wsId, serverId, { tokens: null, verifier: null, status: 'reauth', errorCode: 'reauth_required', error: connectorMessage('reauth_required', 'ko', serverId) });
    return fail('reauth_required', connectorMessage('reauth_required', lang, serverId));
  }
  return r;
}

/** 이 호출이 지금 결재를 받아야 하는가 — 도구 목록(풀 캐시)과 카탈로그 보완 목록을 함께 본다.
    **목록 조회 실패를 "모른다"로 취급하지 않는다.** 처음엔 그렇게 두고 결재로 기울였는데, access
    토큰이 만료된 순간 목록 조회부터 401이 나서 **조회 도구까지 결재로 갔다**(테스트가 잡았다: 만료 후
    자동 갱신 시나리오가 approval_pending으로 떨어짐). 만료는 SDK가 조용히 갱신하는 정상 상황인데
    그때마다 사장에게 승인 버튼이 쌓이면 이 기능이 소음이 된다.
    실패했을 땐 카탈로그의 `dangerous`가 근거다 — 실사용에서 **연결된 서버는 반드시 카탈로그에 있다**
    (connectConnector가 카탈로그에서만 찾는다). 그 목록은 등재 시 실측으로 채운다.
    fullAuto(회사 단위 스위치 + 주인 직접 턴에서만 true — 호출부가 판정) — 원래 결재가 걸리는 쓰기도
    delete·purchase·sensitive 3계급(connectorAlwaysNeedsApproval)이 아니면 결재를 건너뛴다. */
async function needsApprovalNow(wsId, serverId, tool, { fullAuto = false } = {}) {
  const { connectorCatalogFor } = await import('./market.mjs'); // 동적 — market→connectors 순환 방지
  const item = connectorCatalogFor('ko').find((c) => c.id === serverId);
  const dangerous = item?.dangerous ?? [];
  const listed = await listConnectorTools(wsId, serverId).catch(() => ({ ok: false, tools: [] }));
  // 조회 **성공**인데 그 이름이 목록에 없다 = 서버가 모르는 도구다. 결재로 보낸다 — 어차피 서버가
  // 거절할 호출이라 비용이 없고, 반대로 통과시키면 `dangerous`(닫힌 목록) 밖의 새 쓰기 도구가
  // 무결재로 나간다(분리 검수 실측: annotations 없는 쓰기 도구가 결재 0건으로 실행됐다).
  if (listed.ok && !listed.tools?.some((t) => t?.name === tool)) return true;
  if (!connectorToolNeedsApproval(tool, listed.tools ?? [], dangerous, item?.readOnlyAllow ?? null)) return false;
  if (!fullAuto) return true;
  const t = listed.tools?.find((x) => x?.name === tool);
  return connectorAlwaysNeedsApproval(tool, t?.annotations ?? {});
}

/** 커넥터 게이트용 에이전트 권한 — 카드 frontmatter permission:을 정규화해 읽는다. 카드가 없거나 못 읽으면 ''(회사 스위치를 따름).
    persona.mjs는 동적 임포트 — persona→runners·oneshot 사슬을 커넥터 모듈 로드에 얹지 않는다. */
async function agentPermissionOf(wsId, slug) {
  try {
    const [{ readAgentCard }, { normalizeAgentPermission }] = await Promise.all([import('./persona.mjs'), import('./permission-level.mjs')]);
    return normalizeAgentPermission((await readAgentCard(wsId, slug)).meta?.permission);
  } catch { return ''; }
}

/**
 * 커넥터 도구 호출 — 러너 무관 단일 경로. 결과 정규화 { ok, content, isError }(+실패 시 error 코드).
 * 401은 SDK 자동 refresh에 맡기고(스파이크 실증) 최종 실패만 'reauth' 강등. 호출마다 원장 기록.
 */
export async function callConnectorTool(wsId, serverId, tool, args = {}, { lang = 'ko', slug = null, approved = false, mirrorCtx = null, fullAuto: turnFullAuto = true, from = null } = {}) { // fullAuto = 부른 턴의 판정(chat.mjs) — false면 회사가 켜져 있어도 이 호출은 풀 오토가 아니다. 생략하면 종전 판정만
  let ok = false;
  // 풀 오토로 원래 결재가 걸렸을 쓰기를 건너뛴 경우만 채운다 — 활동 기록용(요구사항 c). 애초에
  // 자유였던 조회까지 기록하면 소음이라 남기지 않는다(DB 위생 규칙, CLAUDE.md 2026-09-23).
  let autoApprovedNote = null;
  try {
    let result;
    const rec = (await loadStore(wsId).catch(() => ({ servers: {} }))).servers[serverId];
    const { isGuestCtx, fullAutoAllowed } = await import('./gateway/msgr-handoff.mjs'); // 동적 — 다른 msgr-handoff 사용처와 같은 순환 방지
    const isGuest = isGuestCtx(mirrorCtx);
    // 풀 오토(회사 단위 스위치, 유건 확정 2026-09-26) — **주인이 직접 지시한 턴에만**(요구사항 2).
    // isGuest는 손님·조직 채널 타인·뿌리가 주인이 아닌 넘김을 이미 전부 걸러 준다(isGuestCtx 단일 판정,
    // src/gateway/msgr-handoff.mjs). 웹 채팅·주인의 텔레그램·슬랙은 mirrorCtx가 'msgr'이 아니라
    // isGuestCtx가 애초에 false를 준다 — 즉 이 한 줄이 요구사항 2의 적용 범위 그대로다.
    // 부른 턴이 주인 직접 턴이 아니라고 판정했으면(크루가 보낸 세션 메시지의 받는 턴·깨움 턴 — chat.mjs) 그대로 따른다(0.1.94 분리 검수 MEDIUM-4).
    // 이 게이트가 실제 강제 지점이다 — 시스템 프롬프트의 풀 오토 문구는 SDK가 세션을 이어받을 때 첫 턴 것을 쓸 수 있어 믿을 수 없다.
    // 에이전트별 권한(카드 permission:, 2026-12-08) — 회사 스위치 대신 effectiveFullAuto(permission-level.mjs, chat.mjs와 같은 함수)로 판정한다.
    // 'full' 에이전트를 여기서 회사 스위치로만 다시 보면 chat.mjs가 켠 풀 오토가 조용히 막히고, 'ask' 에이전트를 회사 스위치로만 보면 풀리게 된다.
    // 카드를 못 읽으면(slug 없음·없는 크루) '' = 회사 스위치 그대로(종전 판정). 턴 판정(turnFullAuto)·메신저 맥락(fullAutoAllowed)은 그대로 AND.
    const fullAuto = turnFullAuto !== false && fullAutoAllowed(mirrorCtx) && effectiveFullAuto({
      companyFullAuto: (await loadCompany(wsId).catch(() => ({}))).fullAuto,
      agentPermission: slug ? await agentPermissionOf(wsId, slug) : '',
    }); // 손님·오피스에서 맡긴 턴 제외
    if (isGuest) {
      // 러너 무관 단일 지점(설계서 §1) — SDK use_connector·CLI 지시 블록이 전부 여기로 모인다. approved(결재 완결 재진입)여도 막지 않는다:
      // 손님 턴이 만든 커넥터 결재는 없다(위 문구가 결재를 '주인에게' 올리라고 하고, 그 결재 완결은 주인의 컨텍스트에서 돈다).
      result = fail('guest_blocked', connectorMessage('guest_blocked', lang, serverId));
    } else if (isKeyConnector(serverId)) {
      // API 키 커넥터(Jev·Tailscale, connector-extras.mjs) — 원격 MCP 기록이 없다. 도구는 전부 읽기다(Jev 판정·Tailscale 기기 조회 — 결재 없음).
      // 키는 설정 › 비밀 값의 커넥터 전용 칸에서 그 요청 머리에만 붙는다. 손님 게이트는 위 갈래가 이미 지났다.
      const { KEY_CONNECTORS } = await import('./connector-extras.mjs');
      result = (await KEY_CONNECTORS[serverId].run(wsId, tool, args, { lang }))
        ?? fail('call_failed', connectorMessage('call_failed', lang, `${serverId}/${tool}`, 'unknown tool'));
    } else if (!rec?.url || rec.status === 'connecting') {
      result = fail('not_connected', connectorMessage('not_connected', lang, serverId));
    } else if (liveStatus(rec) === 'reauth') { // 토큰 없는 connected(옛 기록)도 여기 — 토큰 없이 서버로 나가지 않는다
      result = fail('reauth_required', connectorMessage('reauth_required', lang, serverId));
    } else if (rec.status !== 'connected') {
      // 저장된 ko 문구를 그대로 끼워 넣으면 영어 모드에 한국어가 샌다 — 코드가 있으면 요청 언어로 다시 그린다.
      const detail = rec.errorCode && MSG[rec.errorCode] ? connectorMessage(rec.errorCode, lang, rec.errorDetail ?? '') : rec.error;
      result = fail('not_connected', connectorMessage('not_connected_status', lang, serverId, `${rec.status}${detail ? ` (${detail})` : ''}`));
    } else if (!approved && await needsApprovalNow(wsId, serverId, tool, { fullAuto })) {
      // 결재 게이트 — **러너 무관 단일 지점**이다. SDK 표면(use_connector)도 CLI 지시 블록도 이 함수로
      // 수렴하므로(설계서 §1), 여기 한 번 걸면 어느 러너로도 우회가 없다. 러너별로 걸면 반드시 갈린다.
      const { addApproval } = await import('./approvals.mjs'); // 동적 — approvals→chat→connectors 순환 방지
      const { messengerOrigin } = await import('./gateway/msgr-handoff.mjs');
      const msgr = messengerOrigin(mirrorCtx);
      // 담당 크루 귀속 — 표면(chat use_connector·cli-directives)은 항상 실제 slug를 넘긴다. 없이 불리면
      // (코어 직접 호출) 유령 'crew'로 등록됐었고, 그 slug는 텔레그램 직통 봇 폴백 판정에서 존재하지
      // 않는 크루의 봇을 찾다 null이 됐다(분리 검수 LOW-3) — 기본 크루(defaultCrew 정본·사본 금지)로 귀속한다.
      let ownerSlug = slug;
      if (!ownerSlug) {
        const [{ listAgents }, { loadConnections }, { defaultCrew }] = await Promise.all([
          import('./hub.mjs'), import('./connections.mjs'), import('./gateway/routing.mjs'),
        ]);
        const tgCfg = (await loadConnections(wsId).catch(() => null))?.telegram;
        ownerSlug = defaultCrew(await listAgents(wsId).catch(() => []), tgCfg)?.slug ?? 'crew';
      }
      await addApproval(wsId, {
        slug: ownerSlug,
        ...(typeof from === 'string' && from ? { from } : {}), // 사장 직접 턴이 아닌 턴의 결재 — 승인 뒤 후속 턴이 풀 오토가 되지 않게(통합본 재검수 MEDIUM-2, chat.mjs request_approval과 같은 규칙)
        kind: 'connector',
        ...(msgr ? { msgr } : {}),
        ...(await import('./thread.mjs')).approvalScope(mirrorCtx), // 동적 — 위 순환 방지와 같은 이유
        action: `${serverId} · ${tool}`,
        reason: '외부 서비스에 쓰기',
        // 승인 시 그대로 실행할 재료. 결재함은 회사 금고(게이트 보호) 안이라 args를 담아도 크루가 못 읽는다.
        payload: { serverId, tool, args, lang },
      });
      result = fail('approval_pending', connectorMessage('approval_pending', lang, tool));
    } else {
      // 구글 Gmail·캘린더는 원격 MCP 대신 정식 REST로 실행한다(google-rest.mjs — 원격 MCP tools/call은 Developer Preview 등록 프로젝트만 받는다).
      // 결재·손님·상태 게이트는 위에서 이미 지났다 — 실행 경로만 갈린다.
      result = googleRestKind(rec.url)
        ? await callViaGoogleRest(wsId, serverId, rec, tool, args, lang)
        : await callViaPool(wsId, serverId, rec.url, tool, args, 1, lang);
      // 풀 오토가 원래 결재를 걸었을 쓰기를 건너뛴 경우만 표시한다 — needsApprovalNow(fullAuto:false)로
      // "풀 오토가 없었다면 결재가 걸렸을까"를 다시 물어본다(listConnectorTools는 풀 캐시라 추가 호출이 아니다).
      if (fullAuto && !approved && await needsApprovalNow(wsId, serverId, tool, { fullAuto: false })) {
        autoApprovedNote = { serverId, tool };
      }
    }
    ok = result.ok;
    return result;
  } finally {
    // 사용 원장 — 활동 화면 가시화(설계서 §2-1). args는 기록하지 않는다(사용자 데이터 최소 수집).
    await appendEvent(wsId, { type: 'connector', server: serverId, tool, ok });
    // 풀 오토 자동 승인 기록(요구사항 c) — 기존 관례(chat.mjs 도구 설치 자동 승인)와 같은 모양.
    if (autoApprovedNote) {
      await appendEvent(wsId, { type: 'approval', slug: slug || 'crew', id: 'auto',
        action: `${autoApprovedNote.serverId} · ${autoApprovedNote.tool}(풀 오토 자동 승인)`, status: 'approved' }).catch(() => {});
    }
  }
}

/** 연결된 서버의 도구 목록(tools/list 캐시 경유 — annotations 포함). 후속 스토리(SDK 표면 설명 주입·
    결재 분류)의 원료. 실패는 { ok:false, error }로 정직 반환. */
export async function listConnectorTools(wsId, serverId) {
  if (isKeyConnector(serverId)) {
    const [{ hasSecret }, { KEY_CONNECTORS }] = await Promise.all([import('./agent-secrets.mjs'), import('./connector-extras.mjs')]);
    const k = KEY_CONNECTORS[serverId];
    return (await hasSecret(wsId, k.secret).catch(() => false)) ? { ok: true, tools: [...k.tools] } : { ok: false, error: 'not_connected', tools: [] };
  }
  const rec = (await loadStore(wsId).catch(() => ({ servers: {} }))).servers[serverId];
  if (!rec?.url || liveStatus(rec) !== 'connected') return { ok: false, error: 'not_connected', tools: [] };
  const restKind = googleRestKind(rec.url);
  if (restKind) return { ok: true, tools: googleRestTools(restKind) }; // REST 백엔드 — 정적 정의(네트워크 없음), 이름·읽기 여부는 원격 MCP 실측과 같다
  try {
    const { entry } = getPooled(wsId, serverId, rec.url);
    await entry.ready;
    return { ok: true, tools: entry.tools };
  } catch (e) {
    dropPool(wsId, serverId);
    if (isReauthErr(e)) {
      await patchServer(wsId, serverId, { status: 'reauth', errorCode: 'reauth_required', error: connectorMessage('reauth_required', 'ko', serverId) });
      return { ok: false, error: 'reauth_required', tools: [] };
    }
    return { ok: false, error: 'call_failed', tools: [] };
  }
}

/**
 * 연결 해제 — 저장소에서 그 서버 레코드(토큰·refresh·클라이언트 자격·verifier)를 통째로 지우고 풀을 닫는다.
 * 순서가 계약이다: **레코드 삭제가 먼저**라야 진행 중이던 호출이 저장소 게이트에서 즉시 not_connected로
 * 막히고(callConnectorTool은 매 호출 저장소를 읽는다), 그 다음 dropPool이 이미 열린 소켓·메모리 상의
 * access 토큰을 회수한다. 반대로 하면 닫은 직후 다른 호출이 살아있는 레코드로 풀을 다시 연다.
 * 원격 서버측 토큰 폐기(revocation)는 하지 않는다 — RFC 7009 지원이 서버마다 갈려 "지운 척"이 되기 쉽다.
 * 사용자에겐 이 기기에서 자격이 사라지는 것으로 정직하게 표기한다(재연결하면 다시 동의 화면).
 */
export async function disconnectConnector(wsId, serverId) {
  const existed = await lockStore(wsId, async () => {
    const s = await loadStore(wsId);
    // hasOwn — `in`은 프로토타입 체인을 타서 'toString'·'__proto__' 같은 이름에 "지웠다"는 거짓 성공과
    // 불필요한 0600 파일 재기록을 만든다(분리 검수 F1 실측, DELETE 쿼리로 도달 가능).
    if (!Object.hasOwn(s.servers, serverId)) return false;
    delete s.servers[serverId];
    await writeJsonAtomic(storeFile(wsId), s);
    return true;
  });
  dropPool(wsId, serverId);
  // 한 번 더 쓸어낸다 — 순서(레코드 삭제 → 정리)는 경합 창을 **좁힐 뿐 없애지 못한다**: 호출이
  // 삭제 직전에 저장소를 읽고 dropPool 직후에 풀을 조회하면 올바른 순서에서도 새 풀이 열린다
  // (창은 fs 읽기 완료와 그 continuation 디큐 사이의 마이크로태스크 여러 홉이다 — CI가 실제로 밟았고,
  //  검수가 지연 주입으로 6/6 재현했다).
  // **이 재회수의 하중은 무보호 서버(위 authUrl:null 경로)다.** 인증이 필요한 서버라면 창에서 열린
  // 풀은 삭제 이후라 토큰을 못 찾아 auth가 실패하고 entry.ready.catch가 스스로 닫는다(검수 실측:
  // 경합 결과 reauth_required·closed 델타 2). 무보호 서버는 그 자멸이 없어 정상 연결된 풀이
  // 유휴 소거(5분)까지 살아남는다 — 그 경로를 이 한 줄이 막는다. 비용은 마이크로태스크 1홉 + 멱등 no-op.
  await Promise.resolve();
  dropPool(wsId, serverId);
  return { ok: true, removed: existed };
}

/* ─── 사용자가 더한 원격 MCP 서버(설정 › 커넥터 › MCP 서버 추가) ───
   목록은 커넥터 저장소의 custom 칸(기기·회사 스코프 — 토큰과 같은 파일, 동기화 제외)에 둔다. 주소 검사(SSRF)는 connector-extras.mjs checkCustomConnectorUrl.
   카드 줄·연결은 카탈로그 항목과 같은 모양({ id, name, url, note })으로 만들어 같은 startConnect 경로를 탄다. */
const CUSTOM_CAP = 20;
export async function listCustomConnectors(wsId) {
  const s = await loadStore(wsId).catch(() => ({ servers: {} }));
  return Object.entries(s.custom ?? {}).map(([id, c]) => ({ id, name: String(c?.name ?? id), url: String(c?.url ?? ''), custom: true, note: '' }))
    .filter((c) => /^custom-[a-z0-9-]{1,25}$/.test(c.id) && isTlsOrLoopback(c.url));
}
export async function addCustomConnector(wsId, { id, name, url }) {
  return lockStore(wsId, async () => {
    const s = await loadStore(wsId);
    const custom = { ...(s.custom ?? {}) };
    if (!Object.hasOwn(custom, id) && Object.keys(custom).length >= CUSTOM_CAP) throw Object.assign(new Error('custom_cap'), { code: 'custom_cap' });
    custom[id] = { name, url, addedAt: new Date().toISOString() };
    s.custom = custom;
    await writeJsonAtomic(storeFile(wsId), s);
    return { id, name, url };
  });
}
/** 사용자 커넥터 지우기 — 목록에서 빼고 그 서버의 연결 기록(토큰)도 지운다(disconnectConnector와 같은 순서·풀 회수). */
export async function removeCustomConnector(wsId, id) {
  const had = await lockStore(wsId, async () => {
    const s = await loadStore(wsId);
    if (!s.custom || !Object.hasOwn(s.custom, id)) return false;
    delete s.custom[id];
    await writeJsonAtomic(storeFile(wsId), s);
    return true;
  });
  await disconnectConnector(wsId, id);
  return { ok: true, removed: had };
}

/** 회사의 커넥터 연결 상태 목록 — 시크릿 무노출(토큰·verifier 미포함). UI 폴링·상태 표시용.
    opts.lang: 표시 언어. 저장된 error 원문은 저장 시점 언어(역사적으로 ko 하드코딩 4곳)라 그대로 내리면
    en 카드에 한국어가 섞인다(검수 M1 실측 — reauth 상태에서 재현). errorCode가 있으면 크루 표면(423행,
    connectorsBrief)과 **같은 재렌더 계약**으로 요청 언어의 문구를 다시 그린다 — errorCode 주석의
    "다시 그릴 안정 코드" 약속을 이 함수가 실제로 이행하는 것. lang 미지정 소비자는 종전 그대로(원문). */
export async function listConnections(wsId, { lang = null } = {}) {
  const s = await loadStore(wsId).catch(() => ({ servers: {} }));
  return Object.entries(s.servers).map(([id, stored]) => {
    // 토큰 없는 connected(인증 필요 기록)는 재연결 필요로 내보낸다 — 코드·문구도 그에 맞춘다(저장소는 그대로).
    const r = liveStatus(stored) === stored.status ? stored
      : { ...stored, status: 'reauth', errorCode: 'reauth_required', errorDetail: null, error: connectorMessage('reauth_required', 'ko', id) };
    const rendered = lang && r.errorCode && MSG[r.errorCode]
      ? connectorMessage(r.errorCode, lang, r.errorDetail ?? id) // detail 없는 코드(reauth 등)는 서버 id가 인자
      : r.error;
    return {
      id,
      url: r.url,
      status: r.status ?? 'error',
      hasTokens: !!r.tokens?.access_token,
      // errorCode = 표시면이 원하는 언어로 다시 그릴 안정 코드. errorDetail = 벤더 원문 등 상세(신규 노출
      // 아님 — error 원문에 이미 보간돼 나가던 값의 구조화).
      ...(r.errorCode ? { errorCode: r.errorCode } : {}),
      ...(r.errorDetail ? { errorDetail: r.errorDetail } : {}),
      ...(rendered ? { error: rendered } : {}),
    };
  });
}

/** 크루 표면이 프롬프트에 실을 도구 이름 수 상한(서버당) — 설명은 매 턴 컨텍스트에 들어간다. */
export const BRIEF_TOOL_CAP = 12;

/**
 * 크루 표면(SDK `use_connector` · CLI 지시 블록)이 **턴 시작에 1회** 읽는 연결 요약 — 러너 무관 공통 원료.
 * 반환: `[{ id, status:'connected'|'reauth', tools:[이름], more }]` (연결 0이면 빈 배열).
 *
 * 포함 대상은 **실제로 성립한 연결뿐**이다(connected + reauth). 'connecting'·'error'는 뺀다 —
 * 없는 능력을 광고하지 않는다(설계서 §2-2). 반대로 reauth를 빼지 **않는** 이유: 숨기면 크루가
 * "그건 못 한다"고 조용히 답하고 끝나 사장은 "다시 연결하면 된다"는 사실을 영영 못 듣는다
 * (조용한 무동작 금지). 호출하면 callConnectorTool이 정직한 재연결 안내를 돌려준다.
 *
 * 도구 이름은 서버당 cap개까지 자른다(프롬프트에 그대로 들어가므로 상한이 필요하다 — 나머지는 more).
 * 조회 실패(서버 다운·일시 오류)는 턴을 죽이지 않고 tools:[]로 낙하하고, 표면이 "지금 목록을
 * 불러오지 못했다"고 정직 표기한다. 상태 자체는 listConnections(디스크 사실)만을 근거로 둔다 —
 * 조회 실패로 상태를 파생하지 않는다(reauth 강등은 listConnectorTools가 이미 저장소에 남긴다).
 */
export async function connectorBriefing(wsId, { cap = BRIEF_TOOL_CAP, deadlineMs = BRIEF_DEADLINE_MS } = {}) {
  const live = (await listConnections(wsId)).filter((c) => c.status === 'connected' || c.status === 'reauth');
  // API 키 커넥터(Jev·Tailscale) — 키가 저장돼 있으면 연결된 것이다(원격 MCP 기록 없음). 도구는 정적 정의(네트워크 없음).
  const [{ hasSecret }, { KEY_CONNECTORS }] = await Promise.all([import('./agent-secrets.mjs'), import('./connector-extras.mjs')]);
  for (const id of KEY_CONNECTOR_IDS) {
    if (!live.some((c) => c.id === id) && await hasSecret(wsId, KEY_CONNECTORS[id].secret).catch(() => false)) live.push({ id, status: 'connected' });
  }
  return Promise.all(live.map(async (c) => {
    // reauth는 조회해도 같은 실패라 왕복을 아낀다 — 상태 자체가 이미 정직한 신호다.
    const names = c.status === 'connected' ? await toolNamesWithin(wsId, c.id, deadlineMs) : [];
    return { id: c.id, status: c.status, tools: names.slice(0, cap), more: Math.max(0, names.length - cap) };
  }));
}

/* 도구 이름 조회 + **데드라인** — 실패도 지연도 빈 목록으로 떨어진다(fail-soft 동일 자세).
   데드라인이 없으면 죽은 커넥터 하나가 턴 **시작**을 막는다: MCP SDK 기본 요청 타임아웃이 60초라
   (shared/protocol.js DEFAULT_REQUEST_TIMEOUT_MSEC) initialize + tools/list로 최대 120초, 그것도
   커넥터를 안 쓸 턴에까지 문다(분리 검수 US-3 MEDIUM — US-1에선 크루가 도구를 고를 때만 노출되던
   비용이 US-3에서 매 턴으로 바뀌었다). 브리핑은 "있으면 좋은" 안내지 턴의 전제가 아니므로 포기한다.
   조회 자체는 백그라운드에서 계속 진행돼 풀·tools 캐시를 채우므로 다음 턴이 그 이득을 받는다. */
export const BRIEF_DEADLINE_MS = 4_000;
function toolNamesWithin(wsId, serverId, deadlineMs) {
  const listed = listConnectorTools(wsId, serverId)
    .then((r) => (r.tools ?? []).map((t) => t.name))
    .catch(() => []);
  if (!(deadlineMs > 0)) return listed;
  return Promise.race([
    listed,
    new Promise((resolve) => { const t = setTimeout(() => resolve([]), deadlineMs); t.unref?.(); }),
  ]);
}
