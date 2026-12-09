// 메일 화면 서버(유건 2026-12-09 「좌측 레일에 '메일' 만들어서 Aimee & Lean-Office에 적용된 다중 메일 연결 및 메일 인터페이스까지 똑같이 구현해줘.」)
// 라우트 /api/companies/[ws]/email/[op]를 실제로 불러 엄격한 가짜 구글(test/helpers/fake-google.mjs)로 잰다 — 실제 구글은 부르지 않는다.
// 잠그는 것(경우 표):
//  ① 연결 — start → 동의 → loopback 콜백 → 계정 저장(주소·범위), 여러 계정, 같은 주소 다시 동의(범위 더하기)
//  ② 커넥터 토큰 재사용 — gmail 커넥터를 연결해 둔 사용자는 다시 묻지 않는다. 커넥터를 다른 계정으로 다시 연결하면 옛 계정에 섞이지 않는다
//  ③ op마다 성공·만료→갱신→재시도·철회→expired·429→rate_limited(retryAfter)·범위 없음→scope_needed·없음→not_found·계정 격리
//  ④ 영구 삭제 — confirm 없으면 거절, 전권 범위 없으면 아무것도 지우지 않고 scope_needed, 휴지통에 있는 것만
//  ⑤ 보내기 — From은 계정 주소로 고정, 사람 화면 경로(POST+CSRF)만, 커넥터 도구 표면에는 보내기가 없다
//  ⑥ 토큰 안전 — 임시 루트의 모든 파일(커넥터 금고 제외)·모든 응답·로그에 심어 둔 토큰 값이 0건
//  ⑦ 무작위 계정·op 순서(시드 고정, 600회) — 응답의 메일이 다른 계정의 것과 섞이지 않는다
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { mkdtemp } from './helpers/tmp.mjs';
import { startFakeGoogle } from './helpers/fake-google.mjs';

register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-mail-api-'));
const { createCompany, paths } = await import('../src/workspace.mjs');
const { writeJsonAtomic, readJson } = await import('../src/jsonstore.mjs');
const GA = await import('../src/google-account.mjs');
const { _mailCacheClear } = await import('../src/mail.mjs');
const { CONNECTOR_SECRETS_BASE, callConnectorTool, closeConnectorPools } = await import('../src/connectors.mjs');
const { _setGoogleEndpoints } = await import('../src/google-rest.mjs');
const route = await import('../app/api/companies/[ws]/email/[op]/route.js');

const fake = await startFakeGoogle();
GA._setGoogleAccountEndpoints(fake.endpoints);
_setGoogleEndpoints({ gmail: fake.endpoints.gmail, calendar: fake.endpoints.calendar, token: fake.endpoints.token });
GA._setGoogleClient({ client_id: fake.clientId, client_secret: fake.clientSecret });
const SCOPE_MAIL = 'https://www.googleapis.com/auth/gmail.modify', SCOPE_FULL = 'https://mail.google.com/', SCOPE_CAL = 'https://www.googleapis.com/auth/calendar';

// 로그를 모은다(토큰 검사)
const logs = [];
for (const k of ['log', 'error', 'warn', 'info']) { const o = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); o.apply(console, a); }; }
const bodies = []; // 모든 응답 본문(토큰 검사)

let n = 0;
async function company() {
  const ws = `co-mail-${++n}`;
  await createCompany(ws, '메일 시험사', 'captain');
  return ws;
}
async function call(ws, op, body, { method = body === undefined ? 'GET' : 'POST', query = null, headers = {} } = {}) {
  const url = `http://x/api/companies/${ws}/email/${op}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const req = new Request(url, method === 'GET' ? { headers } : { method, headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const res = await route[method](req, { params: Promise.resolve({ ws, op }) });
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  bodies.push(ct.includes('json') ? JSON.stringify(data) : data.toString('latin1'));
  return { status: res.status, data, headers: res.headers };
}
/** 화면과 같은 흐름 — start → (가짜) 동의 → 콜백. 반환 계정 id */
async function connect(ws, email, { full = false, hint, grant } = {}) {
  const r = await call(ws, 'start', { ...(hint ? { hint } : {}), ...(full ? { full: true } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const cb = fake.authorize(r.data.url, email, { grant });
  const res = await fetch(cb);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /연결되었습니다/);
  const acc = (await call(ws, 'accounts')).data.accounts.find((a) => a.address === email);
  assert.ok(acc, `계정 ${email}이 저장되지 않았다`);
  return acc.id;
}
const storeOf = (ws) => readJson(join(paths(ws).root, CONNECTOR_SECRETS_BASE), {});
/** 화면과 같은 흐름 — confirm 발급(서버 방식 토큰) 뒤 그 op 본문에 confirmation을 실어 부른다 */
async function confirmed(ws, op, body, opts) {
  const c = await call(ws, 'confirm', { op, ...body });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  return call(ws, op, { ...body, confirmation: { nonce: c.data.nonce, token: c.data.token } }, opts);
}

before(() => { fake.st.rate.clear(); });
beforeEach(() => { fake.st.rate.clear(); _mailCacheClear(); });
after(async () => { GA._setGoogleAccountEndpoints(); GA._setGoogleClient(undefined); _setGoogleEndpoints(); GA.closeGoogleConnects(); await closeConnectorPools(); await fake.close(); });

test('① 연결 — 동의 주소 모양(PKCE·offline·include_granted_scopes·loopback), 여러 계정, 같은 주소 다시 동의', async () => {
  const ws = await company();
  const r = await call(ws, 'start', { hint: 'a@corp.com' });
  const u = new URL(r.data.url);
  assert.equal(u.origin + u.pathname, fake.endpoints.auth);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('include_granted_scopes'), 'true');
  assert.equal(u.searchParams.get('login_hint'), 'a@corp.com');
  assert.match(u.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.ok(u.searchParams.get('scope').split(' ').includes(SCOPE_MAIL));
  assert.ok(!u.searchParams.get('scope').split(' ').includes(SCOPE_FULL), '평소 연결에 전권을 요청했다');
  // state가 틀린 콜백은 거절되고 시도는 살아 있다
  const bad = await fetch(`${u.searchParams.get('redirect_uri')}?code=x&state=wrong`);
  assert.equal(bad.status, 400);
  const cb = fake.authorize(r.data.url, 'a@corp.com');
  assert.equal((await fetch(cb)).status, 200);
  const b = await connect(ws, 'b@gmail.com');
  const list = (await call(ws, 'accounts')).data.accounts;
  assert.deepEqual(list.map((a) => a.address).sort(), ['a@corp.com', 'b@gmail.com']);
  for (const a of list) {
    assert.equal(a.status, 'ok'); assert.equal(a.provider, 'google');
    assert.deepEqual(Object.keys(a).sort(), ['address', 'display_name', 'features', 'hosted_domain', 'id', 'provider', 'status']);
    assert.match(a.id, /^g[0-9a-f]{16}$/);
  }
  // 같은 주소로 전권 다시 동의 — 같은 계정 id, 범위가 늘어난다, 옛 own 묶음은 하나로
  const again = await connect(ws, 'b@gmail.com', { full: true, hint: 'b@gmail.com' });
  assert.equal(again, b);
  const acc = (await call(ws, 'accounts')).data.accounts.find((a) => a.id === b);
  assert.equal(acc.features.purge, 'ok');
  const s = await storeOf(ws);
  assert.equal(s.googleAccounts[b].grants.filter((g) => g.kind === 'own').length, 1);
  // config — 클라이언트 id만(secret 없음)
  const cfg = await call(ws, 'config');
  assert.deepEqual(cfg.data, { google: { clientId: fake.clientId, scopes: [SCOPE_MAIL] } });
});

test('① 철회 — 커넥터·다른 회사가 없으면 구글에서 철회, 다른 회사가 같은 계정을 쓰면 하지 않는다, 같은 state 두 번째 콜백은 바로 답한다', async () => {
  const ws = await company(), ws2 = await company();
  const A = await connect(ws, 'solo@corp.com');
  assert.deepEqual((await call(ws, 'disconnect', { account: A })).data, { ok: true, revoked: true });
  assert.ok(fake.st.revoked.includes('solo@corp.com'));
  const B = await connect(ws, 'shared@corp.com');
  await connect(ws2, 'shared@corp.com');
  assert.deepEqual((await call(ws, 'disconnect', { account: B })).data, { ok: true, revoked: false });
  assert.ok(!fake.st.revoked.includes('shared@corp.com'));
  assert.equal((await call(ws2, 'accounts')).data.accounts[0].status, 'ok');
  const r = await call(ws, 'start', {});
  const cb = fake.authorize(r.data.url, 'twice@corp.com');
  assert.equal((await fetch(cb)).status, 200);
  const second = await Promise.race([fetch(cb).then((x) => x.status, () => 'closed'), new Promise((res) => setTimeout(() => res('hang'), 3000))]);
  assert.notEqual(second, 'hang', '두 번째 콜백이 걸려 있다');
});

test('① 저장 위치 — 계정 층은 커넥터 금고와 같은 파일(크루 파일 도구 차단·내보내기 제외·동기화 제외 계약을 그대로 받는다)', async () => {
  assert.equal(GA.GOOGLE_SECRETS_BASE, CONNECTOR_SECRETS_BASE);
  const { readFile: rf } = await import('node:fs/promises');
  assert.match(await rf(new URL('../src/sync.mjs', import.meta.url), 'utf8'), /base === '\.connector-secrets\.json'/);
});

test('① 설정 없음 — client secret이 없으면 config null·start not_configured(503)', async () => {
  const ws = await company();
  GA._setGoogleClient(null);
  try {
    assert.deepEqual((await call(ws, 'config')).data, { google: null });
    const r = await call(ws, 'start', {});
    assert.equal(r.status, 503); assert.equal(r.data.error, 'not_configured');
  } finally { GA._setGoogleClient({ client_id: fake.clientId, client_secret: fake.clientSecret }); }
});

test('② 커넥터 토큰 재사용 — gmail 커넥터 연결자는 다시 묻지 않고, 커넥터를 다른 계정으로 다시 연결하면 섞이지 않는다', async () => {
  const ws = await company();
  fake.addMessage('conn@corp.com', { subject: '커넥터 계정 메일' });
  fake.addMessage('other@corp.com', { subject: '다른 계정 메일' });
  const t = fake.mint('conn@corp.com', [SCOPE_MAIL]);
  const rec = (tk) => ({ url: 'https://gmailmcp.googleapis.com/mcp/v1', status: 'connected', authRequired: true, client: { client_id: fake.clientId, client_secret: fake.clientSecret }, tokens: { access_token: tk.access, refresh_token: tk.refresh, token_type: 'Bearer' } });
  await writeJsonAtomic(join(paths(ws).root, CONNECTOR_SECRETS_BASE), { servers: { gmail: rec(t) } });
  const before = fake.st.reqs.filter((q) => q.path === '/token').length;
  const accs = (await call(ws, 'accounts')).data.accounts;
  assert.equal(accs.length, 1); assert.equal(accs[0].address, 'conn@corp.com'); assert.equal(accs[0].status, 'ok');
  const l = await call(ws, 'list', { account: accs[0].id, folder: 'inbox' });
  assert.equal(l.status, 200);
  assert.deepEqual(l.data.items.map((m) => m.subject), ['커넥터 계정 메일']);
  assert.equal(fake.st.reqs.filter((q) => q.path === '/token').length, before, '토큰을 새로 받았다(다시 묻지 않아야)');
  // 커넥터 행동 고정 — 메일 화면이 쓴 뒤에도 커넥터 도구가 그대로 돈다(결재 없는 읽기 도구)
  const ct = await callConnectorTool(ws, 'gmail', 'search_threads', { query: '' });
  assert.equal(ct.isError, false, JSON.stringify(ct));
  // 커넥터 access 만료 → 메일 화면이 갱신 → 갱신 토큰이 커넥터 기록에 저장되고 커넥터도 그 토큰으로 돈다
  fake.expireAll();
  const l2 = await call(ws, 'list', { account: accs[0].id, folder: 'inbox' });
  assert.equal(l2.status, 200);
  const s1 = await storeOf(ws);
  assert.notEqual(s1.servers.gmail.tokens.access_token, t.access);
  assert.equal(s1.servers.gmail.tokens.refresh_token, t.refresh, 'refresh 토큰을 잃었다');
  assert.equal(s1.servers.gmail.status, 'connected');
  assert.equal((await callConnectorTool(ws, 'gmail', 'search_threads', { query: '' })).isError, false);
  // 커넥터를 다른 계정으로 다시 연결 — 옛 계정(conn)은 그 토큰을 쓰지 않는다(다른 사람 메일이 conn 이름으로 보이면 안 된다)
  const t2 = fake.mint('other@corp.com', [SCOPE_MAIL]);
  await writeJsonAtomic(join(paths(ws).root, CONNECTOR_SECRETS_BASE), { ...s1, servers: { gmail: rec(t2) } });
  const l3 = await call(ws, 'list', { account: accs[0].id, folder: 'inbox' });
  assert.ok(l3.status === 401 || l3.status === 404 || l3.status === 403, `옛 계정이 새 커넥터 토큰으로 읽었다: ${l3.status} ${JSON.stringify(l3.data)}`);
  const accs2 = (await call(ws, 'accounts')).data.accounts;
  const other = accs2.find((a) => a.address === 'other@corp.com');
  assert.ok(other, '새 커넥터 계정이 붙지 않았다');
  assert.ok(!accs2.some((a) => a.address === 'conn@corp.com' && a.status === 'ok'));
  const l4 = await call(ws, 'list', { account: other.id, folder: 'inbox' });
  assert.deepEqual(l4.data.items.map((m) => m.subject), ['다른 계정 메일']);
  // 같은 계정을 메일 화면에서도 동의(own 묶음 + 커넥터 참조) — 끊어도 구글 철회는 하지 않는다(같은 클라이언트 철회는 커넥터까지 끊는다)
  assert.equal(await connect(ws, 'other@corp.com', { hint: 'other@corp.com' }), other.id);
  assert.deepEqual((await storeOf(ws)).googleAccounts[other.id].grants.map((g) => g.kind).sort(), ['connector', 'own']);
  // 메일 화면에서 끊어도 커넥터는 남고(철회 안 함), 다시 붙지 않는다
  const d = await call(ws, 'disconnect', { account: other.id });
  assert.deepEqual(d.data, { ok: true, revoked: false });
  assert.ok(!fake.st.revoked.includes('other@corp.com'), '커넥터가 쓰는 계정을 구글에서 철회했다');
  assert.equal((await call(ws, 'accounts')).data.accounts.length, 0, '끊은 커넥터 계정이 다시 붙었다');
  assert.equal((await storeOf(ws)).servers.gmail.status, 'connected');
  // 끊은 뒤 메일 화면으로 다시 연결(own만) → 다시 끊기 — 이 회사에 커넥터 기록이 살아 있으니 여전히 철회하지 않는다
  const again = await connect(ws, 'other@corp.com');
  assert.deepEqual((await call(ws, 'disconnect', { account: again })).data, { ok: true, revoked: false });
  assert.ok(!fake.st.revoked.includes('other@corp.com'));
});


test('③ op 경우 표 — 성공·만료 갱신·철회·429·범위·없음·격리', async () => {
  const ws = await company();
  const A = await connect(ws, 'alice@corp.com');
  const B = await connect(ws, 'bob@corp.com');
  const LONG = `ANGjdJ${'x_-Y9'.repeat(80)}`; // 실제 attachmentId처럼 수백 자
  const ma = fake.addMessage('alice@corp.com', { subject: '앨리스 1', html: '<p>hi <img src="cid:pic1"></p>', attachments: [{ id: LONG, name: '긴id.bin', type: 'application/octet-stream', data: Buffer.from('L') }, { id: 'att1', name: '견적.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1') }, { id: 'att2', name: 'x.html', type: 'text/html', data: Buffer.from('<script>alert(1)</script>') }] });
  fake.addMessage('alice@corp.com', { subject: '앨리스 별표', labels: ['INBOX', 'STARRED'] });
  fake.addMessage('bob@corp.com', { subject: '밥 1' });
  // list(받은편지함) + 모양
  const la = await call(ws, 'list', { account: A, folder: 'inbox' });
  assert.equal(la.status, 200);
  assert.deepEqual(la.data.items.map((m) => m.subject).sort(), ['앨리스 1', '앨리스 별표']);
  const m1 = la.data.items.find((m) => m.subject === '앨리스 1');
  for (const k of ['id', 'gid', 'account', 'threadId', 'folder', 'labels', 'from', 'addr', 'to', 'subject', 'snippet', 'at', 'unread', 'starred']) assert.ok(k in m1, `메일에 ${k} 없음`);
  assert.equal(m1.id, `${A}.${ma.id}`); assert.equal(m1.folder, 'inbox'); assert.equal(m1.unread, true); assert.equal(m1.addr, 'kim@example.com'); assert.equal(m1.hasAttach, true);
  assert.deepEqual(la.data.ids.length, 2); assert.equal(la.data.next, null);
  // known — 이미 가진 것은 머리를 다시 받지 않는다(ids로 순서만)
  const before = fake.st.reqs.length;
  const lk = await call(ws, 'list', { account: A, folder: 'inbox', known: [ma.id] });
  assert.equal(lk.data.items.length, 1); assert.equal(lk.data.ids.length, 2);
  assert.ok(!fake.st.reqs.slice(before).some((q) => q.path.endsWith(`/messages/${ma.id}`)), 'known 메일의 머리를 다시 받았다');
  // 다른 계정 메일은 섞이지 않는다
  const lb = await call(ws, 'list', { account: B, folder: 'inbox' });
  assert.deepEqual(lb.data.items.map((m) => m.subject), ['밥 1']);
  assert.ok(lb.data.items.every((m) => m.account === B));
  // 다른 계정 id로 앨리스 메일 읽기 → not_found(밥의 메일함에 없다)
  assert.equal((await call(ws, 'read', undefined, { query: { account: B, id: ma.id } })).status, 404);
  // starred·unread·search
  assert.deepEqual((await call(ws, 'list', { account: A, folder: 'starred' })).data.items.map((m) => m.subject), ['앨리스 별표']);
  assert.deepEqual((await call(ws, 'list', { account: A, folder: 'inbox', q: '별표' })).data.items.map((m) => m.subject), ['앨리스 별표']);
  assert.equal((await call(ws, 'list', { account: A, folder: 'bogus' })).status, 400);
  // read — 본문·첨부·cid 그림 없음은 그대로, 첨부 목록
  const rd = await call(ws, 'read', undefined, { query: { account: A, id: ma.id } });
  assert.equal(rd.status, 200);
  assert.equal(rd.data.text, '본문'); assert.match(rd.data.html, /<p>hi/);
  assert.deepEqual(rd.data.attachments.map((a) => a.name), ['긴id.bin', '견적.pdf', 'x.html']);
  const lg = await call(ws, 'attachment', undefined, { query: { account: A, id: ma.id, att: LONG, name: '긴id.bin', type: 'application/octet-stream' } });
  assert.equal(lg.status, 200); assert.equal(lg.data.toString(), 'L');
  for (const k of ['text', 'html', 'cc', 'to', 'messageId', 'references', 'inReplyTo', 'attachments']) assert.ok(k in rd.data, `read에 ${k} 없음`);
  // attachment — pdf는 inline, html은 내려받기(octet-stream), nosniff·sandbox
  const pdf = await call(ws, 'attachment', undefined, { query: { account: A, id: ma.id, att: 'att1', name: '견적.pdf', type: 'application/pdf' } });
  assert.equal(pdf.status, 200); assert.equal(pdf.data.toString(), '%PDF-1');
  assert.equal(pdf.headers.get('content-type'), 'application/pdf'); assert.match(pdf.headers.get('content-disposition'), /^inline/);
  const htm = await call(ws, 'attachment', undefined, { query: { account: A, id: ma.id, att: 'att2', name: 'x.html', type: 'text/html' } });
  assert.equal(htm.headers.get('content-type'), 'application/octet-stream'); assert.match(htm.headers.get('content-disposition'), /^attachment/);
  assert.equal(htm.headers.get('x-content-type-options'), 'nosniff'); assert.match(htm.headers.get('content-security-policy'), /sandbox/);
  // 경로 조각 검사 — '..'·슬래시 id는 구글에 가지 않고 400
  const n0 = fake.st.reqs.length;
  assert.equal((await call(ws, 'read', undefined, { query: { account: A, id: '../profile' } })).status, 400);
  assert.equal((await call(ws, 'attachment', undefined, { query: { account: A, id: ma.id, att: '../../x' } })).status, 400);
  assert.equal(fake.st.reqs.length, n0);
  // flag·star·trash
  assert.deepEqual((await call(ws, 'flag', { account: A, gid: ma.id, patch: { unread: false } })).data, { ok: true });
  assert.ok(!fake.user('alice@corp.com').mail.msgs.get(ma.id).labelIds.includes('UNREAD'));
  await call(ws, 'flag', { account: A, gid: ma.id, patch: { folder: 'archive' } });
  assert.ok(!fake.user('alice@corp.com').mail.msgs.get(ma.id).labelIds.includes('INBOX'));
  await call(ws, 'flag', { account: A, gid: ma.id, patch: { folder: 'inbox' } });
  assert.ok(fake.user('alice@corp.com').mail.msgs.get(ma.id).labelIds.includes('INBOX'));
  assert.equal((await call(ws, 'flag', { account: A, gid: ma.id, patch: { folder: 'trash' } })).status, 400, 'flag로 휴지통에 보냈다');
  await call(ws, 'star', { account: A, gid: ma.id, on: true });
  assert.ok(fake.user('alice@corp.com').mail.msgs.get(ma.id).labelIds.includes('STARRED'));
  await call(ws, 'trash', { account: A, gid: ma.id, on: true });
  assert.ok(fake.user('alice@corp.com').mail.msgs.get(ma.id).labelIds.includes('TRASH'));
  assert.equal((await call(ws, 'trashCount', { account: A })).data.total, 1);
  await call(ws, 'trash', { account: A, gid: ma.id, on: false });
  assert.equal((await call(ws, 'trashCount', { account: A })).data.total, 0);
  // 이미 없는 메일을 휴지통으로 = 성공, 꺼내기는 404
  assert.equal((await call(ws, 'trash', { account: A, gid: 'nope123', on: true })).status, 200);
  assert.equal((await call(ws, 'trash', { account: A, gid: 'nope123', on: false })).status, 404);
  // 만료 → 갱신 → 재시도(응답 성공, 토큰 엔드포인트 1회)
  fake.expireAll();
  const t0 = fake.st.reqs.filter((q) => q.path === '/token').length;
  assert.equal((await call(ws, 'list', { account: A, folder: 'inbox' })).status, 200);
  assert.equal(fake.st.reqs.filter((q) => q.path === '/token').length, t0 + 1);
  // 429 → rate_limited + retryAfter(본문·헤더), 다른 계정은 영향 없음
  fake.st.rate.set('alice@corp.com', 17);
  const rl = await call(ws, 'list', { account: A, folder: 'inbox' });
  assert.equal(rl.status, 429); assert.equal(rl.data.error, 'rate_limited'); assert.equal(rl.data.retryAfter, 17); assert.equal(rl.headers.get('retry-after'), '17');
  assert.equal((await call(ws, 'list', { account: B, folder: 'inbox' })).status, 200);
  fake.st.rate.clear();
  // sync — since 없으면 primed, 바뀐 것만, 계정마다 오류 따로
  const s0 = await call(ws, 'sync', { accounts: [{ account: A, since: null }, { account: B, since: null }] });
  assert.ok(s0.data.results.every((r) => r.primed && /^\d+$/.test(r.historyId)));
  const hA = s0.data.results[0].historyId;
  const nm = fake.addMessage('alice@corp.com', { subject: '새 메일' });
  fake.st.rate.set('bob@corp.com', 5);
  const s1 = await call(ws, 'sync', { accounts: [{ account: A, since: hA }, { account: B, since: s0.data.results[1].historyId }] });
  assert.equal(s1.status, 200);
  assert.deepEqual(s1.data.results[0].changed.map((m) => m.gid), [nm.id]);
  assert.ok(s1.data.results[0].changed.every((m) => m.account === A));
  assert.deepEqual(s1.data.results[1], { account: B, error: 'rate_limited', retryAfter: 5 });
  fake.st.rate.clear();
  // 오래된 since → reset
  fake.user('alice@corp.com').mail.minHistory = 99999;
  assert.equal((await call(ws, 'sync', { accounts: [{ account: A, since: '1' }] })).data.results[0].reset, true);
  fake.user('alice@corp.com').mail.minHistory = 1000;
  assert.equal((await call(ws, 'sync', { accounts: [] })).status, 400);
  // 철회 → expired, 계정 상태 expired, 다른 계정은 그대로
  fake.revoke('bob@corp.com');
  const ex = await call(ws, 'list', { account: B, folder: 'inbox' });
  assert.equal(ex.status, 401); assert.equal(ex.data.error, 'expired');
  const accs = (await call(ws, 'accounts')).data.accounts;
  assert.equal(accs.find((a) => a.id === B).status, 'expired');
  assert.equal(accs.find((a) => a.id === A).status, 'ok');
  // 없는 계정 → not_found
  assert.equal((await call(ws, 'list', { account: 'g0000000000000000', folder: 'inbox' })).status, 404);
  assert.equal((await call(ws, 'list', { account: '../x', folder: 'inbox' })).status, 404);
  // 다른 회사의 계정 id는 이 회사에서 쓸 수 없다
  const ws2 = await company();
  assert.equal((await call(ws2, 'list', { account: A, folder: 'inbox' })).status, 404);
  // 메서드·op
  assert.equal((await call(ws, 'list')).status, 405);
  assert.equal((await call(ws, 'nope', {})).status, 404);
  assert.equal((await call(ws, 'constructor', {})).status, 405);
});

test('③ 범위 없음 — 캘린더만 받은 계정으로 메일 → scope_needed(403), 계정 상태 scope_needed', async () => {
  const ws = await company();
  const r = await call(ws, 'start', {});
  await fetch(fake.authorize(r.data.url, 'calonly@corp.com', { grant: [SCOPE_CAL] }));
  const acc = (await call(ws, 'accounts')).data.accounts[0];
  assert.equal(acc.status, 'scope_needed'); assert.equal(acc.features.calendar, 'ok');
  const l = await call(ws, 'list', { account: acc.id, folder: 'inbox' });
  assert.equal(l.status, 403); assert.equal(l.data.error, 'scope_needed');
});

test('④ 영구 삭제 — confirm 필요, 전권 없으면 지우지 않고 scope_needed, 휴지통에 있는 것만·keep 보존', async () => {
  const ws = await company();
  const A = await connect(ws, 'purge@corp.com');
  const t1 = fake.addMessage('purge@corp.com', { subject: '휴지통1', labels: ['TRASH'] });
  const t2 = fake.addMessage('purge@corp.com', { subject: '휴지통2', labels: ['TRASH'] });
  const live = fake.addMessage('purge@corp.com', { subject: '받은편지' });
  assert.equal((await call(ws, 'purge', { account: A })).status, 400, 'confirm 없이 지웠다');
  const n0 = fake.st.reqs.filter((q) => q.path.endsWith('/batchDelete')).length;
  const s = await call(ws, 'purge', { account: A, confirm: 'purge' });
  assert.equal(s.status, 403); assert.equal(s.data.error, 'scope_needed');
  assert.equal(fake.st.reqs.filter((q) => q.path.endsWith('/batchDelete')).length, n0, '범위 없이 삭제를 시도했다');
  assert.equal(fake.user('purge@corp.com').mail.msgs.size, 3);
  await connect(ws, 'purge@corp.com', { full: true, hint: 'purge@corp.com' });
  // 고른 메일: 휴지통 아닌 것(live)은 지우지 않는다
  const p1 = await confirmed(ws, 'purge', { account: A, confirm: 'purge', ids: [t1.id, live.id] });
  assert.deepEqual(p1.data, { deleted: 1, ids: [t1.id], more: false });
  assert.ok(fake.user('purge@corp.com').mail.msgs.has(live.id));
  // 전체 비우기 — keep은 남긴다
  const t3 = fake.addMessage('purge@corp.com', { subject: '휴지통3', labels: ['TRASH'] });
  const p2 = await confirmed(ws, 'purge', { account: A, confirm: 'purge', keep: [t3.id] });
  assert.deepEqual(p2.data, { deleted: 1, ids: [t2.id], more: false });
  assert.ok(fake.user('purge@corp.com').mail.msgs.has(t3.id) && fake.user('purge@corp.com').mail.msgs.has(live.id));
  assert.equal((await call(ws, 'purge', { account: A, confirm: 'purge', ids: [] })).status, 400);
});

test('⑤ 보내기·초안 — From은 계정 주소로 고정, 헤더 주입 차단, 초안 만들기·고치기·보내기·지우기, CSRF', async () => {
  const ws = await company();
  const A = await connect(ws, 'send@corp.com');
  // 받는 사람 칸에 헤더를 끼우면 주소 목록으로 읽히지 않아 확인부터 거절(400)
  assert.equal((await call(ws, 'confirm', { op: 'send', account: A, to: 'x@y.com\r\nBcc: evil@z.com', text: 'x' })).status, 400);
  const r = await confirmed(ws, 'send', { account: A, from: 'ceo@other.com', to: 'x@y.com', subject: '안녕\r\nX-Evil: 1', text: '본문', attachments: [{ name: 'a.txt', type: 'text/plain', data: Buffer.from('hi').toString('base64') }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sent = [...fake.user('send@corp.com').mail.msgs.values()].find((m) => m.id === r.data.id);
  assert.match(sent._raw, /^From: send@corp\.com\r$/m, 'From이 계정 주소가 아니다');
  assert.ok(!/^Bcc:/m.test(sent._raw) && !/^X-Evil:/m.test(sent._raw), '헤더 주입');
  assert.equal((await call(ws, 'send', { account: A, to: '', text: 'x' })).status, 400);
  // 초안
  const d = await call(ws, 'draft', { account: A, to: 'x@y.com', subject: '초안', text: '...' });
  assert.equal(d.status, 200); assert.ok(d.data.draftId);
  assert.equal((await call(ws, 'draft', { account: A, draftId: d.data.draftId, to: 'x@y.com', subject: '초안2', text: '...' })).data.draftId, d.data.draftId);
  const ld = await call(ws, 'list', { account: A, folder: 'drafts' });
  assert.equal(ld.data.items[0].draftId, d.data.draftId);
  assert.equal((await confirmed(ws, 'draftSend', { account: A, draftId: d.data.draftId })).status, 200);
  const d2 = await call(ws, 'draft', { account: A, to: 'x@y.com', subject: '지울 초안', text: '...' });
  assert.deepEqual((await call(ws, 'draftDelete', { account: A, draftId: d2.data.draftId })).data, { ok: true });
  assert.deepEqual((await call(ws, 'draftDelete', { account: A, draftId: d2.data.draftId })).data, { ok: true }, '이미 없는 초안 지우기는 성공');
  // 너무 큰 첨부 → too_big, 보내지 않는다
  const sentBefore = fake.st.reqs.filter((q) => q.path.endsWith('/messages/send')).length;
  const big = Buffer.alloc(21 * 1024 * 1024).toString('base64');
  assert.equal((await call(ws, 'confirm', { op: 'send', account: A, to: 'x@y.com', text: 'x', attachments: [{ name: 'b', type: 'application/zip', data: big }] })).status, 413, '너무 큰 첨부는 확인 단계에서 거절');
  assert.equal(fake.st.reqs.filter((q) => q.path.endsWith('/messages/send')).length, sentBefore);
  // 요청 제한이면 보내기를 다시 보내지 않는다(두 번 나가지 않게)
  fake.st.rate.set('send@corp.com', 1);
  const rl = await confirmed(ws, 'send', { account: A, to: 'x@y.com', text: 'x' });
  assert.equal(rl.status, 429);
  fake.st.rate.clear();
  // CSRF — 다른 사이트에서 온 POST는 거절
  const x = await call(ws, 'send', { account: A, to: 'x@y.com', text: 'x' }, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(x.status, 403);
});

test('⑤ 에이전트 표면 — 커넥터 도구 목록·실행 어디에도 보내기가 없고, 메일 모듈은 커넥터 표면에 연결되지 않는다', async () => {
  const { googleRestTools } = await import('../src/google-rest.mjs');
  assert.ok(!googleRestTools('gmail').some((t) => /send/.test(t.name)));
  const { readFile: rf } = await import('node:fs/promises');
  const { readdirSync } = await import('node:fs');
  // src/mail.mjs를 부르는 곳은 이 라우트뿐이다(크루 도구·게이트웨이·CLI 지시에 묶이지 않는다)
  const users = [];
  const walk = async (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const f = join(dir, e.name); if (e.isDirectory()) { if (!['node_modules', '.next', 'test'].includes(e.name)) await walk(f); } else if (/\.(m?js|jsx)$/.test(e.name) && /['"](?:\.\.?\/)+(?:src\/)?mail\.mjs['"]/.test(await rf(f, 'utf8'))) users.push(relative(ROOT, f).split(sep).join('/')); } };
  const ROOT = fileURLToPath(new URL('..', import.meta.url)); await walk(join(ROOT, 'src')); await walk(join(ROOT, 'app'));
  assert.deepEqual(users.sort(), ['app/api/companies/[ws]/email/[op]/route.js', 'src/calendar.mjs'].sort());
});

test('⑦ 무작위 계정·op 순서(시드 고정 600회) — 응답의 메일은 언제나 요청한 계정의 것', async () => {
  const ws = await company();
  const emails = ['p1@corp.com', 'p2@corp.com', 'p3@corp.com'];
  const ids = {};
  for (const e of emails) ids[e] = await connect(ws, e);
  const owner = new Map(); // gid → email
  let seed = 20261209;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  for (const e of emails) for (let i = 0; i < 4; i++) owner.set(fake.addMessage(e, { subject: `${e}-${i}`, labels: rnd(2) ? ['INBOX'] : ['INBOX', 'STARRED'] }).id, e);
  const hist = {};
  for (let step = 0; step < 600; step++) {
    const e = emails[rnd(3)], A = ids[e];
    const mine = [...owner].filter(([, o]) => o === e).map(([g]) => g);
    const other = [...owner].filter(([, o]) => o !== e).map(([g]) => g);
    const op = rnd(8);
    if (op === 0) { const m = fake.addMessage(e, { subject: `${e}-n${step}` }); owner.set(m.id, e); continue; }
    if (op === 1) {
      const r = await call(ws, 'list', { account: A, folder: ['inbox', 'starred', 'archive', 'trash'][rnd(4)] });
      assert.equal(r.status, 200);
      for (const m of r.data.items) { assert.equal(m.account, A); assert.equal(owner.get(m.gid), e, `step ${step}: ${e}의 목록에 ${owner.get(m.gid)} 메일`); }
    } else if (op === 2) {
      const r = await call(ws, 'sync', { accounts: emails.map((x) => ({ account: ids[x], since: hist[x] ?? null })) });
      for (const res of r.data.results) {
        const who = emails.find((x) => ids[x] === res.account);
        hist[who] = res.historyId;
        for (const m of res.changed ?? []) { assert.equal(m.account, res.account); assert.equal(owner.get(m.gid), who, `step ${step}: sync 섞임`); }
      }
    } else if (op === 3 && mine.length) {
      const g = mine[rnd(mine.length)];
      const r = await call(ws, 'read', undefined, { query: { account: A, id: g } });
      assert.equal(r.status, 200); assert.equal(owner.get(r.data.gid), e);
    } else if (op === 4 && other.length) {
      // 다른 계정의 메일 id를 내 계정으로 — 읽히면 안 된다
      const g = other[rnd(other.length)];
      assert.equal((await call(ws, 'read', undefined, { query: { account: A, id: g } })).status, 404, `step ${step}: 다른 계정 메일이 읽혔다`);
      assert.equal((await call(ws, 'star', { account: A, gid: g, on: true })).status, 404);
    } else if (op === 5 && mine.length) {
      await call(ws, 'star', { account: A, gid: mine[rnd(mine.length)], on: !!rnd(2) });
    } else if (op === 6 && mine.length) {
      await call(ws, 'trash', { account: A, gid: mine[rnd(mine.length)], on: !!rnd(2) });
    } else if (op === 7) {
      fake.expireAll(); // 아무 때나 만료 — 갱신이 다른 계정 토큰을 가져오지 않는다
    }
  }
  // 저장소의 계정마다 own 묶음 하나, 주소 그대로
  const s = await storeOf(ws);
  for (const e of emails) assert.equal(s.googleAccounts[ids[e]].address, e);
  assert.deepEqual(fake.st.unexpected, []);
});

test('⑥ 토큰 안전 — 파일(커넥터 금고 제외)·응답·로그에 토큰 값 0건, 금고 파일은 0600', async () => {
  const planted = [...fake.st.access.keys(), ...fake.st.refresh.keys(), fake.clientSecret];
  assert.ok(planted.length > 10);
  const hits = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) { await walk(f); continue; }
      const txt = await readFile(f, 'latin1');
      if (e.name === CONNECTOR_SECRETS_BASE) { if (process.platform !== 'win32') assert.equal((await stat(f)).mode & 0o777, 0o600, `${f} 권한`); continue; }
      for (const t of planted) if (txt.includes(t)) hits.push(`${f}: ${t.slice(0, 8)}…`);
    }
  };
  await walk(process.env.ARGO_ROOT);
  for (const b of bodies) for (const t of planted) if (b.includes(t)) hits.push(`응답: ${t.slice(0, 8)}…`);
  for (const l of logs) for (const t of planted) if (l.includes(t)) hits.push(`로그: ${t.slice(0, 8)}…`);
  assert.deepEqual(hits, []);
});
