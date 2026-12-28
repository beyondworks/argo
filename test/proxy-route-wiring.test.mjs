// 원격(비루프백 Host) 신원 규칙이 **실제 라우트에 걸려 있는가** — test/proxy-origin.test.mjs는 순수 판정(resolveUser·signoutPlan·remoteLoginAllowed)을 잠그고,
// 이 파일은 그 판정을 부르는 배선을 잠근다(분리 검수 I-1, 2026-12-05: app/auth.mjs의 hostLoopback·remote_owner_only 분기, /auth/callback·/auth/confirm의
// 주인 대조, /auth/signout의 범위를 되돌려도 시험이 초록이었다).
// 방법: 자식 프로세스마다 인증 켜짐(가짜 Supabase) + 임시 ARGO_ROOT로 실제 라우트 모듈을 불러 부른다. next/headers는 요청(Host·쿠키)을 바꿀 수 있는 대역이다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeSupabase } from './helpers/fake-supabase-http.mjs';
import { childEnv } from './helpers/sync-child.mjs';

const OWNER = 'u-owner';
const OTHER = 'u-other';
const REMOTE = 'mac.tail0000.ts.net:8001';
const LOCAL = '127.0.0.1:3001';
const fakes = [];
const roots = [];
after(async () => { for (const f of fakes) await f.close(); for (const r of roots) await rm(r, { recursive: true, force: true }); });

/** 가짜 Supabase(쿠키·코드 교환이 cookieUser로 풀린다) + 주인(OWNER) 기기 세션과 OWNER 소유 회사 하나를 깐 임시 루트. */
async function setup(cookieUser) {
  const fake = await startFakeSupabase({ plan: 'pro', userId: cookieUser }); fakes.push(fake);
  const session = { access_token: 'h.p.s', refresh_token: 'rt-v', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: cookieUser, email: `${cookieUser}@example.test`, aud: 'authenticated', role: 'authenticated' } };
  const logouts = []; // /auth/v1/logout 요청의 scope — 로그아웃이 끝내는 범위(local = 그 세션만, global = 그 계정의 모든 세션·기기 세션 토큰까지 폐기)
  fake.fault = (req, path) => {
    if (path === '/auth/v1/verify') return { status: 200, body: session }; // /auth/confirm의 verifyOtp
    if (path === '/auth/v1/logout') { logouts.push(new URL(req.url, 'http://fake').searchParams.get('scope') ?? '(없음)'); return { status: 204, body: {} }; }
    return null;
  };
  const root = await mkdtemp(join(tmpdir(), 'argo-proxy-wiring-')); roots.push(root);
  mkdirSync(join(root, 'co-own'), { recursive: true });
  writeFileSync(join(root, 'co-own', 'company.json'), JSON.stringify({ id: 'co-own', name: '주인 회사', ownerId: OWNER }));
  writeFileSync(join(root, '.device-session.json'), JSON.stringify({ url: fake.url, anonKey: 'anon-fixture', access_token: 'dev.p.s', refresh_token: 'rt-dev', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: OWNER, email: `${OWNER}@example.test` } }), { mode: 0o600 });
  writeFileSync(join(root, '.device-id'), 'fixture-mac-0001');
  const ref = new URL(fake.url).hostname.split('.')[0];
  const sbCookie = { [`sb-${ref}-auth-token`]: JSON.stringify(session) };
  return { fake, root, sbCookie, ref, logouts };
}

function runChild(root, fake, body) {
  const env = childEnv(root, { ARGO_AGENT_LINK: '0', ARGO_SYNC: '0', NEXT_PUBLIC_SUPABASE_URL: fake.url, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-fixture', NODE_TEST_CONTEXT: '' });
  delete env.ARGO_TENANT_OWNER;
  const script = `
const { register } = await import('node:module');
register(${JSON.stringify(new URL('./helpers/next-route-stub-resolve.mjs', import.meta.url).href)});
globalThis.__argoScheduler = true; globalThis.__argoGateway = true;
const { NextRequest } = await import('next/server');
const out = {};
${body}
process.stdout.write('\\n@@' + JSON.stringify(out) + '\\n');
process.exit(0);`;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let o = ''; let e = '';
    p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { e += c; });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`timeout\n${e.slice(-1500)}`)); }, 60_000);
    p.on('exit', () => {
      clearTimeout(t);
      const line = o.split('\n').find((l) => l.startsWith('@@'));
      if (!line) return reject(new Error(`no result\n${o.slice(-1500)}\n${e.slice(-2000)}`));
      resolve(JSON.parse(line.slice(2)));
    });
  });
}

// 요청 하나(next/headers 대역에 Host·쿠키를 두고) /api/me와 회사 가드(/api/companies/co-own)를 부른다.
const identityProbe = (host, cookies) => `
globalThis.__argoTestReq = ${JSON.stringify({ host, cookies })};
const me = await import(${JSON.stringify(new URL('../app/api/me/route.js', import.meta.url).href)});
const co = await import(${JSON.stringify(new URL('../app/api/companies/[ws]/route.js', import.meta.url).href)});
const r1 = await me.GET(new Request('http://x/api/me'));
const b1 = await r1.json().catch(() => ({}));
out.me = { status: r1.status, user: b1.user?.id ?? null };
const r2 = await co.GET(new Request('http://x/api/companies/co-own?light=1'), { params: Promise.resolve({ ws: 'co-own' }) });
const b2 = await r2.json().catch(() => ({}));
out.company = { status: r2.status, errorCode: b2.errorCode ?? null };
`;

test('신원 배선 — 원격 Host + 기기 세션만(쿠키 세션 없음): 기기 주인 신원을 받지 못한다(/api/me 신원 없음, 회사 가드 401)', async () => {
  const { fake, root } = await setup(OWNER);
  const r = await runChild(root, fake, identityProbe(REMOTE, { 'argo-device': '1' }));
  assert.deepEqual(r.me, { status: 200, user: null }, '/api/me는 로그인 전에도 200으로 user: null을 준다(미들웨어가 앞에서 막는 화면용)');
  assert.equal(r.company.status, 401);
  assert.equal(r.company.errorCode, 'auth_required');
});

test('신원 배선 — 원격 Host + 주인 계정의 쿠키 세션: 통과(/api/me 200 주인, 회사 200)', async () => {
  const { fake, root, sbCookie } = await setup(OWNER);
  const r = await runChild(root, fake, identityProbe(REMOTE, sbCookie));
  assert.deepEqual(r.me, { status: 200, user: OWNER });
  assert.equal(r.company.status, 200);
});

test('신원 배선 — 원격 Host + 주인이 아닌 계정의 쿠키 세션: /api/me 신원 없음, 회사 가드는 이유 코드 remote_owner_only(403)', async () => {
  const { fake, root, sbCookie } = await setup(OTHER);
  const r = await runChild(root, fake, identityProbe(REMOTE, sbCookie));
  assert.deepEqual(r.me, { status: 200, user: null }, '/api/me는 로그인 전에도 200으로 user: null을 준다(미들웨어가 앞에서 막는 화면용)');
  assert.deepEqual(r.company, { status: 403, errorCode: 'remote_owner_only' });
});

test('신원 배선 — 이 컴퓨터(루프백 Host): 종전 그대로. 쿠키 없으면 기기 주인, 다른 계정 쿠키면 그 계정(순서 계약 2026-08-06)', async () => {
  const a = await setup(OWNER);
  const r1 = await runChild(a.root, a.fake, identityProbe(LOCAL, {}));
  assert.deepEqual(r1.me, { status: 200, user: OWNER });
  assert.equal(r1.company.status, 200);
  const b = await setup(OTHER);
  const r2 = await runChild(b.root, b.fake, identityProbe(LOCAL, b.sbCookie));
  assert.deepEqual(r2.me, { status: 200, user: OTHER });
  assert.deepEqual(r2.company, { status: 403, errorCode: 'company_forbidden' }, '루프백에서는 종전 소유권 판정');
});

// 로그인 복귀 — 실제 라우트에 원격 Host로 code를 넣는다. 결과는 리다이렉트 위치와 세션 쿠키(sb-…-auth-token) 발급 여부.
const callbackProbe = (route, host, url, cookies = {}) => `
globalThis.__argoTestReq = ${JSON.stringify({ host, cookies })};
const route = await import(${JSON.stringify(new URL(`../app/auth/${route}/route.js`, import.meta.url).href)});
const req = new NextRequest(${JSON.stringify(url)}, { headers: { host: ${JSON.stringify(host)}, 'x-forwarded-host': ${JSON.stringify(host)}, 'x-forwarded-proto': 'https', cookie: ${JSON.stringify(Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '))} } });
const res = await route.GET(req);
const loc = res.headers.get('location') || '';
out.status = res.status;
out.path = loc ? new URL(loc).pathname : '';
out.error = loc ? new URL(loc).searchParams.get('error') : null;
out.sessionCookie = res.cookies.getAll().some((c) => /-auth-token(\\.\\d+)?$/.test(c.name) && c.value);
out.deviceMarker = res.cookies.getAll().some((c) => c.name === 'argo-device' && c.value === '1');
`;

for (const [route, url] of [['callback', `https://${REMOTE}/auth/callback?code=c-1`], ['confirm', `https://${REMOTE}/auth/confirm?token_hash=th-1&type=email`]]) {
  test(`로그인 복귀 배선(/auth/${route}) — 원격 Host: 주인 계정은 세션 쿠키를 받고 홈으로, 다른 계정은 쿠키 없이 /login?error=(이유)`, async () => {
    const owner = await setup(OWNER);
    const verifier = { [`sb-${owner.ref}-auth-token-code-verifier`]: JSON.stringify('v-1') };
    const r1 = await runChild(owner.root, owner.fake, callbackProbe(route, REMOTE, url, verifier));
    assert.equal(r1.path, '/', JSON.stringify(r1));
    assert.equal(r1.sessionCookie, true, '주인은 쿠키 세션을 받는다');
    assert.equal(r1.deviceMarker, false, '원격은 기기 표지를 받지 않는다');
    const other = await setup(OTHER);
    const r2 = await runChild(other.root, other.fake, callbackProbe(route, REMOTE, url, verifier));
    assert.equal(r2.path, '/login', JSON.stringify(r2));
    assert.match(r2.error ?? '', /원격/);
    assert.equal(r2.sessionCookie, false, '주인이 아닌 계정에는 쿠키 세션을 주지 않는다');
    assert.ok(existsSync(join(other.root, '.device-session.json')), '기기 세션은 그대로');
  });
}

// 로그아웃 — 같은 출처(Origin = Host) POST, 쿠키 세션을 실어 보낸다(세션이 있어야 Supabase에 로그아웃 요청이 간다). 기기 세션 파일이 남는가, 로그아웃 범위는 무엇인가.
const signoutProbe = (host, cookies = {}) => `
globalThis.__argoTestReq = ${JSON.stringify({ host, cookies })};
const route = await import(${JSON.stringify(new URL('../app/auth/signout/route.js', import.meta.url).href)});
const proto = ${JSON.stringify(host)}.startsWith('127.') ? 'http' : 'https';
const res = await route.POST(new NextRequest(proto + '://' + ${JSON.stringify(host)} + '/auth/signout', { method: 'POST', headers: { host: ${JSON.stringify(host)}, origin: proto + '://' + ${JSON.stringify(host)}, cookie: ${JSON.stringify(Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '))} } }));
out.status = res.status;
out.markerCleared = res.cookies.getAll().some((c) => c.name === 'argo-device' && !c.value);
`;

test('로그아웃 배선(/auth/signout) — 원격 Host는 그 세션만(scope local) 끝내고 기기 세션을 지우지 않는다. 이 컴퓨터에서는 종전대로(전체 종료 + 기기 세션 삭제)', async () => {
  const remote = await setup(OWNER);
  const r1 = await runChild(remote.root, remote.fake, signoutProbe(REMOTE, remote.sbCookie));
  assert.equal(r1.status, 303);
  assert.deepEqual(remote.logouts, ['local'], '원격 로그아웃은 그 세션만 — global이면 같은 계정의 기기 세션 토큰까지 서버에서 폐기되어 컴퓨터의 Argo도 로그아웃된다(재검수 Important)');
  assert.ok(existsSync(join(remote.root, '.device-session.json')), '기기 세션 파일은 그대로');
  assert.equal(r1.markerCleared, false);
  const local = await setup(OWNER);
  const r2 = await runChild(local.root, local.fake, signoutProbe(LOCAL, local.sbCookie));
  assert.deepEqual(local.logouts, ['global'], '이 컴퓨터의 로그아웃은 종전대로 전체 종료');
  assert.equal(r2.status, 303);
  assert.equal(existsSync(join(local.root, '.device-session.json')), false, '이 컴퓨터의 로그아웃은 기기 세션을 지운다(종전)');
  assert.equal(r2.markerCleared, true);
});
