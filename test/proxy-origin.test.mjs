// 리버스 프록시 뒤 요청의 신원 — "프록시를 거친 요청은 이 컴퓨터의 요청이 아니다"(src/proxy-origin.mjs·src/agent-peer.mjs·app/authmsg.mjs).
// 재현(2026-12-05, 맥 상주 :3001 앞의 `tailscale serve` — tailnet 전용 8001):
//  ① tailnet의 다른 기기가 `Host: 127.0.0.1:3001` + `Cookie: argo-device=1`을 붙여 보내자 로그인 없이 /api/me·/api/companies가 200.
//     tailscale serve는 TLS SNI로 길을 고르고 Host는 들어온 값 그대로 뒤 서버에 넘긴다(격리 서버에서도 같은 결과 — GET / 200).
//  ② 정상 사용자의 로그인 복귀(/auth/callback)와 모든 변경은 403 agent_check_failed(PEER_UNKNOWN) — macOS의 Tailscale은 root라 lsof에 안 보인다.
//  ③ /auth/signout은 로그인 없이 열리는데 Host와 무관하게 기기 세션을 지웠다 — ②가 풀리면 원격의 아무나 이 컴퓨터의 Argo를 로그아웃시킨다.
//  ④ 쿠키 세션은 계정을 가리지 않았다 — ②가 풀리면 닿을 수 있는 아무 계정이나 회사를 만들어 주인의 AI 연결·셸로 에이전트를 돌린다.
// 이 파일은 순수 판정을 표로 잠그고, 서버 문턱은 실제 http 서버와 실제 요청으로 잠근다(프로세스 판정을 끈 구성 — Windows 기본과 같은 길).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fake-anon-key';
delete process.env.ARGO_TENANT_OWNER;
const { isLoopbackHost, viaProxy, proxiedLoopbackClaim, remoteViaProxy } = await import('../src/proxy-origin.mjs');
const { denyAgentPeer, denyProxiedLoopback, installAgentPeerGuard, PEER_GUARD_EXEMPT, AGENT_MARK } = await import('../src/agent-peer.mjs');
const { resolveUser, signoutPlan, authText, AUTH_MSG } = await import('../app/authmsg.mjs');
const { remoteLoginAllowed } = await import('../app/remote-owner.mjs');

// 실측에서 뒤 서버가 받은 헤더 모양(값은 예시) — tailscale serve
const TS = { 'x-forwarded-for': '100.87.195.103', 'x-forwarded-host': 'mac.tail0000.ts.net:8001', 'x-forwarded-proto': 'https', 'tailscale-user-login': 'me@example.com' };
const TS_HOST = 'mac.tail0000.ts.net:8001';

test('루프백 Host 판정(순수) — 이 컴퓨터 주소만, 포트는 있어도 없어도, 비슷한 이름은 아니다', () => {
  for (const h of ['127.0.0.1', '127.0.0.1:3001', 'localhost', 'localhost:53999', '[::1]', '[::1]:3001', '::1']) assert.equal(isLoopbackHost(h), true, h);
  for (const h of ['', undefined, null, TS_HOST, '192.168.0.5:3001', '100.86.8.59:3001', 'localhost.evil.example', 'evil.localhost', '127.0.0.1.evil.example', '127.0.0.2', 'localhost:3001:1', ' localhost']) assert.equal(isLoopbackHost(h), false, String(h));
});

test('전달 헤더 판정(순수) — 리버스 프록시가 붙이는 헤더가 하나라도 있으면 프록시를 거친 요청', () => {
  assert.equal(viaProxy(TS), true, 'tailscale serve');
  for (const h of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-server', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'fly-client-ip', 'tailscale-user-login', 'tailscale-headers-info']) {
    assert.equal(viaProxy({ host: 'x', [h]: '1' }), true, h);
  }
  assert.equal(viaProxy({ 'X-Forwarded-For': '1.2.3.4' }), true, '대문자 키(가짜 요청 객체)도 같은 판정');
  // 직접 붙은 브라우저·앱 웹뷰·curl이 보내는 헤더 — 프록시 표시가 아니다. Via는 정방향·디버깅 프록시도 붙여서 넣지 않았다.
  for (const h of [{}, undefined, null, { host: 'localhost:3001', cookie: 'argo-device=1', 'user-agent': 'x', accept: '*/*', 'sec-fetch-site': 'same-origin', origin: 'http://localhost:3001', referer: 'http://localhost:3001/', 'x-requested-with': 'XMLHttpRequest', via: '1.1 proxy', 'x-argo-sync-token': 't', 'x-forward': '1', forwardedx: '1' }]) {
    assert.equal(viaProxy(h), false, JSON.stringify(h));
  }
});

test('두 갈래(순수) — 프록시 + 루프백 Host = 이 컴퓨터를 가장, 프록시 + 다른 Host = 프록시 뒤 원격 사용자, 프록시 아님 = 둘 다 아님', () => {
  assert.equal(proxiedLoopbackClaim({ ...TS, host: '127.0.0.1:3001' }), true);
  assert.equal(proxiedLoopbackClaim({ ...TS, host: 'localhost:3001' }), true);
  assert.equal(proxiedLoopbackClaim({ ...TS, host: TS_HOST }), false);
  assert.equal(proxiedLoopbackClaim({ host: '127.0.0.1:3001' }), false, '직접 붙은 이 컴퓨터의 요청');
  assert.equal(remoteViaProxy({ ...TS, host: TS_HOST }), true);
  assert.equal(remoteViaProxy({ ...TS, host: '127.0.0.1:3001' }), false);
  assert.equal(remoteViaProxy({ ...TS }), true, 'Host 없음 = 이 컴퓨터 주소가 아니다');
  assert.equal(remoteViaProxy({ host: TS_HOST }), false, '전달 헤더가 없으면 프록시 뒤라고 보지 않는다(프로세스 판정 그대로)');
});

// ── 서버 문턱(가짜 요청): 재현 ①을 닫고 ②를 연다 ──
const fakeReq = (method, headers = {}, url = '/api/companies/w/approvals') => ({ method, url, headers, socket: { remoteAddress: '127.0.0.1', remotePort: 51000 + Math.floor(Math.random() * 1000), localAddress: '127.0.0.1', localPort: 3001 }, resume() {} });
const fakeRes = () => { const r = { status: 0, body: '', headersSent: false }; r.writeHead = (s) => { r.status = s; }; r.end = (b) => { r.body = String(b); }; return r; };
const unknown = async () => { throw Object.assign(new Error('peer socket owner not found'), { code: 'PEER_UNKNOWN' }); };
const dap = (req, res, opts = {}) => denyAgentPeer(req, res, { platform: 'darwin', ...opts });

test('재현 ① — 프록시를 거친 요청이 루프백 Host를 내세우면 읽기·변경·신원 마커·정적 자산 모두 421 proxy_loopback_host', () => {
  for (const [method, url] of [['GET', '/api/me'], ['GET', '/api/companies'], ['POST', '/api/companies/w/chat'], ['GET', '/'], ['GET', '/api/ping'], ['GET', '/_next/static/chunks/a.js'], ['GET', '/auth/callback?code=x'], ['POST', '/auth/signout']]) {
    for (const host of ['127.0.0.1:3001', 'localhost:3001', '[::1]:3001']) {
      const res = fakeRes();
      assert.equal(denyProxiedLoopback(fakeReq(method, { ...TS, host, cookie: 'argo-device=1' }, url), res), true, `${method} ${url} ${host}`);
      assert.equal(res.status, 421);
      const body = JSON.parse(res.body);
      assert.equal(body.errorCode, 'proxy_loopback_host');
      assert.match(body.error, /localhost/);
      assert.match(body.error, /Host/, '조치는 프록시 설정(원래 Host 전달)이다');
    }
  }
  const en = fakeRes();
  denyProxiedLoopback(fakeReq('GET', { ...TS, host: '127.0.0.1:3001', cookie: 'argo-lang=en; argo-device=1' }), en);
  assert.match(JSON.parse(en.body).error, /^A request that came through a proxy/, '화면 언어 쿠키를 따른다');
});

test('재현 ①의 반대쪽 — 직접 붙은 이 컴퓨터의 요청과 프록시 뒤 정상 사용자는 이 판정에 걸리지 않는다(응답을 쓰지 않는다)', () => {
  for (const headers of [{ host: '127.0.0.1:3001', cookie: 'argo-device=1' }, { host: 'localhost:3001' }, { ...TS, host: TS_HOST }, { host: TS_HOST }, {}]) {
    const res = fakeRes();
    assert.equal(denyProxiedLoopback(fakeReq('POST', headers), res), false, JSON.stringify(headers));
    assert.equal(res.status, 0);
  }
});

test('재현 ② — 프록시 뒤 원격 사용자의 읽기·변경·로그인 복귀는 상대 프로세스를 판정하지 않고 통과한다(상대는 프록시 프로세스 — 조회 0회)', async () => {
  // 고치기 전: macOS의 Tailscale(root)은 lsof에 안 보여 PEER_UNKNOWN → 403. 조회가 시간 초과되면(바쁜 맥에서 실측) 그 연결의 변경이 전부 막혔다.
  const never = async () => { throw new Error('프록시 뒤 원격 요청은 프로세스를 조회하면 안 된다'); };
  for (const [method, url] of [['POST', '/api/companies/w/chat'], ['DELETE', '/api/companies/w/routines?id=r'], ['GET', '/auth/callback?code=x'], ['GET', '/auth/confirm?token_hash=x'], ['GET', '/api/companies']]) {
    const res = fakeRes();
    assert.equal(await dap(fakeReq(method, { ...TS, host: TS_HOST }, url), res, { classify: never, descendant: never }), false, `${method} ${url}`);
    assert.equal(res.status, 0);
  }
});

test('재현 ②의 경계 — 건너뛰는 조건은 "전달 헤더 + 이 컴퓨터가 아닌 Host" 둘 다다. 하나라도 빠지면 종전대로 판정하고, 판정 실패는 403(fail-closed)', async () => {
  // 전달 헤더 없음(이 컴퓨터에서 직접 붙은 요청의 소유자를 못 찾음 — 보내고 바로 끝난 에이전트 등)
  let res = fakeRes();
  assert.equal(await dap(fakeReq('POST', { host: '127.0.0.1:3001' }), res, { classify: unknown }), true);
  assert.equal(JSON.parse(res.body).errorCode, 'agent_check_failed');
  res = fakeRes();
  assert.equal(await dap(fakeReq('POST', { host: TS_HOST }), res, { classify: unknown }), true, 'Host만 바꾼 직접 연결은 프록시 뒤가 아니다');
  // 전달 헤더가 있어도 루프백 Host면 건너뛰지 않는다(문턱의 421이 먼저지만, 이 함수만 불려도 열리지 않는다)
  res = fakeRes();
  assert.equal(await dap(fakeReq('POST', { ...TS, host: '127.0.0.1:3001' }), res, { classify: unknown }), true);
  assert.equal(JSON.parse(res.body).errorCode, 'agent_check_failed');
  // 직접 붙은 에이전트(자손)는 전달 헤더 없이 Host만 바꿔도 종전대로 403 agent_loopback
  res = fakeRes();
  assert.equal(await dap(fakeReq('POST', { host: TS_HOST }), res, { classify: async () => ({ agent: true, reason: 'descendant', pid: 4242 }) }), true);
  assert.equal(JSON.parse(res.body).errorCode, 'agent_loopback');
});

test('에이전트가 프록시 뒤 원격 요청을 흉내 내면 — 문턱은 지나가지만 기기 표지·기기 세션·게스트 신원은 얻지 못한다(주인 토큰으로 만든 쿠키는 남은 우회 — src/agent-peer.mjs 머리말)', async () => {
  // 같은 계정의 에이전트가 직접 붙어 전달 헤더와 다른 Host를 붙인 모양. 문턱은 프록시 뒤 요청과 구별하지 않는다(헤더는 흉내 낼 수 있다).
  const headers = { ...TS, host: TS_HOST, cookie: 'argo-device=1; argo-guest=1' };
  assert.equal(await dap(fakeReq('POST', headers), fakeRes(), { classify: async () => ({ agent: true, reason: 'descendant', pid: 4242 }) }), false);
  // 그 요청이 받는 신원: Host가 루프백이 아니므로 기기·게스트 신원이 없다 — 표지 쿠키는 재료가 아니다
  assert.equal(isLoopbackHost(headers.host), false, '기기 전용 라우트(/api/device/*·/api/account/claim)의 관문도 같은 판정으로 거절한다');
  assert.deepEqual(resolveUser({ tenant: null, hostLoopback: isLoopbackHost(headers.host), cookieUser: null, deviceUser: { id: 'owner-uid', email: 'o@x' }, guest: true }), { user: null, denied: null });
  // 루프백 Host로 바꾸면 신원은 생기지만 문턱에서 걸린다: 전달 헤더가 있으면 421, 없으면 종전 프로세스 판정
  assert.equal(proxiedLoopbackClaim({ ...headers, host: '127.0.0.1:3001' }), true);
  const res = fakeRes();
  assert.equal(await dap(fakeReq('POST', { host: '127.0.0.1:3001', cookie: 'argo-device=1' }), res, { classify: async () => ({ agent: true, reason: 'descendant', pid: 4242 }) }), true);
  assert.equal(JSON.parse(res.body).errorCode, 'agent_loopback');
});

test('소켓 재사용 — 프록시는 뒤 연결을 여러 사용자의 요청에 다시 쓴다. 건너뛸지는 요청마다 다시 본다(연결에 묶지 않는다)', async () => {
  const socket = { remoteAddress: '127.0.0.1', remotePort: 52001, localAddress: '127.0.0.1', localPort: 3001 };
  let calls = 0;
  const classify = async () => { calls++; throw Object.assign(new Error('x'), { code: 'PEER_UNKNOWN' }); };
  const mk = (headers) => ({ method: 'POST', url: '/api/companies/w/chat', headers, socket, resume() {} });
  assert.equal(await dap(mk({ ...TS, host: TS_HOST }), fakeRes(), { classify }), false, '정상 사용자');
  assert.equal(calls, 0, '프록시 뒤 요청은 조회하지 않는다');
  const res = fakeRes();
  assert.equal(await dap(mk({ host: '127.0.0.1:3001', cookie: 'argo-device=1' }), res, { classify }), true, '같은 연결의 다음 요청이 전달 헤더 없이 루프백을 내세움 — 판정한다');
  assert.equal(JSON.parse(res.body).errorCode, 'agent_check_failed');
  assert.equal(await dap(mk({ ...TS, host: TS_HOST }), fakeRes(), { classify }), false, '다시 정상 사용자 — 앞 요청의 거절이 연결에 남지 않는다');
  assert.equal(calls, 1);
});

// ── 서버 문턱(실제 서버·실제 요청): 프로세스 판정을 꺼도 프록시 판정은 남는다 ──
installAgentPeerGuard({ ARGO_AGENT_PEER_CHECK: 'off' });
const reached = [];
const handler = (req, res) => { reached.push(`${req.method} ${req.url} host=${req.headers.host}`); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); };
const listen = (srv) => new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', () => resolve(srv)); });
const srv = await listen(http.createServer(handler));
const relay = http.createServer(handler); relay[PEER_GUARD_EXEMPT] = true; await listen(relay);
after(() => { srv.close(); relay.close(); });
const send = (server, method, path, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers, agent: false }, (res) => {
    let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  });
  req.on('error', reject); req.end(method === 'POST' ? '{}' : undefined);
});

test('실제 요청 — 프로세스 판정을 끈 구성(ARGO_AGENT_PEER_CHECK=off·Windows 기본)에서도 프록시 + 루프백 Host는 421, 핸들러에 닿지 않는다', async () => {
  assert.equal(process.env[AGENT_MARK], undefined, '전제: 프로세스 판정은 꺼져 있다(표지 env를 심지 않았다)');
  const before = reached.length;
  for (const [method, path] of [['GET', '/api/me'], ['POST', '/api/companies/w/chat'], ['GET', '/api/ping']]) {
    const r = await send(srv, method, path, { ...TS, host: '127.0.0.1:3001', cookie: 'argo-device=1' });
    assert.equal(r.status, 421, `${method} ${path}`);
    assert.equal(JSON.parse(r.body).errorCode, 'proxy_loopback_host');
  }
  assert.equal(reached.length, before, '핸들러에 닿지 않았다');
});

test('실제 요청 — 직접 붙은 요청(전달 헤더 없음)과 프록시 뒤 정상 사용자(전달 헤더 + 프록시 주소 Host)는 그대로 핸들러에 닿는다', async () => {
  const direct = await send(srv, 'POST', '/api/companies/w/chat', { cookie: 'argo-device=1' });
  assert.equal(direct.status, 200);
  const remote = await send(srv, 'POST', '/api/companies/w/chat', { ...TS, host: TS_HOST });
  assert.equal(remote.status, 200);
  assert.ok(reached.some((l) => l === `POST /api/companies/w/chat host=${TS_HOST}`), 'Host는 프록시가 넘긴 값 그대로 핸들러에 간다');
});

test('실제 요청 — 제외 표시된 도구 중계 서버는 이 판정도 받지 않는다(러너 CLI가 부르는 곳, 종전 계약)', async () => {
  const r = await send(relay, 'POST', '/mcp', { ...TS, host: '127.0.0.1:3001' });
  assert.equal(r.status, 200);
});

// ── 신원 결정: 재현 ④를 닫는다 ──
const A = { id: 'owner-uid', email: 'owner@example.com' };
const B = { id: 'other-uid', email: 'other@example.com' };

test('신원 결정(순수) — 루프백은 종전 순서 그대로: 쿠키 세션 > 기기 세션 > 게스트', () => {
  const at = (x) => resolveUser({ tenant: null, hostLoopback: true, ...x });
  assert.deepEqual(at({ cookieUser: B, deviceUser: A, guest: true }), { user: B, denied: null }, '쿠키 세션이 먼저(다른 계정이어도 — 종전 계약 2026-08-06)');
  assert.deepEqual(at({ deviceUser: A, guest: true }), { user: A, denied: null });
  assert.deepEqual(at({ guest: true }), { user: { id: 'local', email: '' }, denied: null });
  assert.deepEqual(at({}), { user: null, denied: null });
});

test('신원 결정(순수) — 원격(비루프백 Host)은 기기·게스트 신원을 받지 못하고, 쿠키 세션은 이 기기의 주인 계정일 때만 통과한다', () => {
  const at = (x) => resolveUser({ tenant: null, hostLoopback: false, ...x });
  assert.deepEqual(at({ cookieUser: A, deviceUser: A }), { user: A, denied: null }, '주인이 다른 화면(휴대폰)에서 로그인');
  assert.deepEqual(at({ cookieUser: B, deviceUser: A }), { user: null, denied: 'remote_owner_only' }, '다른 계정 — 재현 ④');
  assert.deepEqual(at({ cookieUser: B }), { user: null, denied: 'remote_owner_only' }, '주인이 없는 기기(이 컴퓨터에서 로그인한 적 없음)는 원격 접속을 받지 않는다');
  assert.deepEqual(at({ cookieUser: B, guest: true }), { user: null, denied: 'remote_owner_only' }, '게스트 기기도 같다');
  assert.deepEqual(at({ deviceUser: A, guest: true }), { user: null, denied: null }, '쿠키 세션 없이 기기 신원을 받는 길은 없다 — 재현 ①의 신원 쪽 잠금');
  assert.deepEqual(at({ guest: true }), { user: null, denied: null });
});

test('신원 결정(순수) — 워커(테넌트)는 종전 그대로 쿠키 세션만(Host와 무관, 기기·게스트 없음)', () => {
  for (const hostLoopback of [true, false]) {
    assert.deepEqual(resolveUser({ tenant: 'tenant-uid', hostLoopback, cookieUser: B, deviceUser: A, guest: true }), { user: B, denied: null });
    assert.deepEqual(resolveUser({ tenant: 'tenant-uid', hostLoopback, deviceUser: A, guest: true }), { user: null, denied: null });
  }
});

test('원격 로그인 대조 — 방금 만든 세션의 계정이 이 기기의 주인일 때만 쿠키를 준다(/auth/callback·/auth/confirm)', () => {
  const load = (dev) => ({ _load: () => dev });
  assert.equal(remoteLoginAllowed('owner-uid', load({ user: { id: 'owner-uid', email: 'o@x' } })), true);
  assert.equal(remoteLoginAllowed('other-uid', load({ user: { id: 'owner-uid', email: 'o@x' } })), false);
  assert.equal(remoteLoginAllowed('other-uid', load(null)), false, '주인 없는 기기');
  assert.equal(remoteLoginAllowed(undefined, load({ user: { id: 'owner-uid' } })), false, '세션이 없으면 통과가 아니다');
  assert.equal(remoteLoginAllowed('', load({ user: { id: '' } })), false, '빈 id끼리 같다고 통과시키지 않는다');
  assert.equal(remoteLoginAllowed('owner-uid', load({ user: {} })), false, '기기 세션 파일에 계정이 없으면 주인 없음');
});

// ── 로그아웃: 재현 ③을 닫는다 ──
test('로그아웃 범위(순수) — 이 컴퓨터·워커는 종전 그대로, 원격은 그 브라우저의 세션만 끝내고 기기 세션은 건드리지 않는다', () => {
  assert.deepEqual(signoutPlan({ tenant: null, hostLoopback: true }), { scope: 'global', clearDevice: true }, '이 컴퓨터의 로그아웃(종전)');
  assert.deepEqual(signoutPlan({ tenant: null, hostLoopback: false }), { scope: 'local', clearDevice: false }, '원격 — 재현 ③');
  for (const hostLoopback of [true, false]) assert.deepEqual(signoutPlan({ tenant: 'tenant-uid', hostLoopback }), { scope: 'global', clearDevice: false }, '워커(종전)');
});

test('원격 거절 문구 — 두 언어 모두 있고, /login?error= 에 실리는 120자 안에 든다(잘리면 문장이 끊긴다)', () => {
  assert.equal(AUTH_MSG.remote_owner_only.status, 403);
  for (const lang of ['ko', 'en']) {
    const text = authText('remote_owner_only', lang);
    assert.ok(text.length > 20 && text.length <= 120, `${lang}: ${text.length}자`);
  }
  assert.match(authText('remote_owner_only', 'ko'), /원격/);
  assert.match(authText('remote_owner_only', 'en'), /remotely/);
  assert.equal(authText('remote_owner_only', 'fr'), authText('remote_owner_only', 'ko'), '모르는 언어는 ko');
  assert.throws(() => authText('no_such_code', 'ko'), /미등록 코드/);
});
