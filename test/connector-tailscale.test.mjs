// Tailscale 커넥터(유건 2026-12-09 「아 커넥터에 Tailscale도 추가해줘.」) — 엄격 가짜 Tailscale API 서버로만 시험한다(실호출 없음).
// 가짜 서버 규칙(api.tailscale.com/api/v2 OpenAPI, 2026-12-09 Context7 확인): Bearer 토큰 필수(틀리면 401), GET만(그 밖 405 + 기록),
// 경로는 /api/v2/tailnet/{tailnet}/devices · /api/v2/device/{deviceId}뿐(그 밖 404 + 기록). 응답에는 기기 키 같은 민감 칸을 일부러 싣는다.
// 잠그는 것: 읽기 두 도구만, GET만 나간다, 결과에서 기기 키·토큰이 빠진다, 연결 확인(401/403 → 인증 오류, 저장 안 함), 토큰이 데이터 루트·도구 결과·응답 어디에도 평문으로 없다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));

const root = await mkdtemp(join(tmpdir(), 'argo-tailscale-'));
process.env.ARGO_ROOT = root;
process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-tailscale-home-'));
process.env.ARGO_MODEL_CATALOG = 'off';

const TOKEN = 'faketoken-ts-TEST1-abcdefghijklmnopqrstuvwxyz012345';
const seen = []; const rejected = [];
const DEVICES = [
  { nodeId: 'nAAA111CNTRL', id: '111', name: 'mac-one.tail1234.ts.net', hostname: 'mac-one', addresses: ['100.64.1.1', 'fd7a:115c:a1e0::1'], os: 'macOS', connectedToControl: true, tags: [],
    nodeKey: 'nodekey:SENSITIVE0001', machineKey: 'mkey:SENSITIVE0002', clientConnectivity: { endpoints: ['203.0.113.5:41641'] }, user: 'me@example.com' },
  { nodeId: 'nBBB222CNTRL', id: '222', name: 'vps.tail1234.ts.net', hostname: 'vps', addresses: ['100.64.1.2'], os: 'linux', connectedToControl: false, lastSeen: '2026-12-08T10:00:00Z', tags: ['tag:server'],
    nodeKey: 'nodekey:SENSITIVE0003' },
];
const srv = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  seen.push(`${req.method} ${u.pathname}`);
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.method !== 'GET') { rejected.push(`${req.method} ${u.pathname}`); return json(405, { message: 'method not allowed' }); }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: `invalid token ${req.headers.authorization ?? ''}` }); // 일부러 받은 머리를 되비춘다 — 오류 문구를 싣지 않는지 본다
  let m = /^\/api\/v2\/tailnet\/([^/]+)\/devices$/.exec(u.pathname);
  if (m) return decodeURIComponent(m[1]) === '-' || decodeURIComponent(m[1]) === 'example.com' ? json(200, { devices: DEVICES }) : json(404, { message: 'tailnet not found' });
  m = /^\/api\/v2\/device\/([^/]+)$/.exec(u.pathname);
  if (m) { const d = DEVICES.find((x) => x.nodeId === m[1] || x.id === m[1]); return d ? json(200, d) : json(404, { message: 'device not found' }); }
  rejected.push(`${req.method} ${u.pathname}`);
  json(404, { message: 'not found' });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
after(() => srv.close());
const BASE = `http://127.0.0.1:${srv.address().port}/api/v2`;
// 라우트는 실제 주소를 부른다 — 그 주소만 가짜 서버로 돌린다(그 밖의 외부 호출은 막는다)
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const s = String(url);
  if (s.startsWith('https://api.tailscale.com/api/v2')) return realFetch(BASE + s.slice('https://api.tailscale.com/api/v2'.length), init);
  if (new URL(s).hostname !== '127.0.0.1') throw new Error(`external network blocked: ${s}`);
  return realFetch(url, init);
};
after(() => { globalThis.fetch = realFetch; });

const X = await import('../src/connector-extras.mjs');
const core = await import('../src/connectors.mjs');
const S = await import('../src/agent-secrets.mjs');
const I = await import('../src/secret-input.mjs');
const { createCompany } = await import('../src/workspace.mjs');
const ws = 'ts-co'; await createCompany(ws, 'TS', 'owner', null, 'ko');

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) { const p = join(dir, e.name); if (e.isDirectory()) out.push(...await walk(p)); else out.push(p); }
  return out;
}

test('도구 표면: 읽기 전용 둘뿐(목록·한 대), 쓰기·ACL·키·승인·삭제 도구 없음, 코드에 GET 외 메서드가 없다', async () => {
  assert.deepEqual(X.TAILSCALE_TOOLS.map((t) => t.name), ['tailscale_list_devices', 'tailscale_get_device']);
  for (const t of X.TAILSCALE_TOOLS) assert.equal(t.annotations.readOnlyHint, true);
  const src = await readFile(new URL('../src/connector-extras.mjs', import.meta.url), 'utf8');
  const ts = src.slice(src.indexOf('/* ─── Tailscale'));
  assert.equal(/method:\s*'(POST|PUT|PATCH|DELETE)'/.test(ts), false, 'Tailscale 구간에 쓰기 메서드');
  assert.equal(/\/acl|\/keys|\/authorized|\/routes/.test(ts.replace(/\/\*[\s\S]*?\*\//g, '')), false, 'ACL·키·승인·경로 엔드포인트 없음');
});

test('기기 보기(순수): 기기 키·연결 상세·사용자 메일을 뺀 칸만', () => {
  const v = X.tailscaleDeviceView(DEVICES[0]);
  assert.deepEqual(Object.keys(v).sort(), ['addresses', 'hostname', 'id', 'name', 'online', 'os', 'tags']);
  assert.equal(v.id, 'nAAA111CNTRL'); assert.equal(v.online, true);
  assert.deepEqual(X.tailscaleDeviceView(DEVICES[1]).lastSeen, '2026-12-08T10:00:00Z');
});

test('도구 실행(엄격 가짜 서버): 연결 전엔 not_connected, 연결 뒤 목록·한 대, GET만 나가고 결과에 토큰·기기 키 없음', async () => {
  let r = await X.runTailscaleTool(ws, 'tailscale_list_devices', {}, { base: BASE });
  assert.equal(r.error, 'not_connected');
  await S.saveSecret(ws, { name: 'TAILSCALE_API_KEY', value: TOKEN });
  r = await X.runTailscaleTool(ws, 'tailscale_list_devices', {}, { base: BASE });
  assert.equal(r.ok, true);
  const list = JSON.parse(r.content[0].text).devices;
  assert.deepEqual(list.map((d) => d.hostname), ['mac-one', 'vps']);
  r = await X.runTailscaleTool(ws, 'tailscale_get_device', { deviceId: 'nBBB222CNTRL' }, { base: BASE });
  assert.equal(JSON.parse(r.content[0].text).device.tags[0], 'tag:server');
  for (const out of [r, await X.runTailscaleTool(ws, 'tailscale_list_devices', {}, { base: BASE })]) {
    const t = JSON.stringify(out);
    assert.equal(t.includes(TOKEN), false); assert.equal(/SENSITIVE000/.test(t), false, '기기 키'); assert.equal(t.includes('203.0.113.5'), false); assert.equal(t.includes('me@example.com'), false);
  }
  // 잘못된 입력은 서버로 가지 않는다
  const before = seen.length;
  for (const bad of ['../acl', 'n1/../../keys', '', 'x y', 'a'.repeat(65)]) assert.equal((await X.runTailscaleTool(ws, 'tailscale_get_device', { deviceId: bad }, { base: BASE })).ok, false, bad);
  assert.equal(seen.length, before, '잘못된 id는 요청하지 않는다');
  assert.equal((await X.runTailscaleTool(ws, 'tailscale_delete_device', { deviceId: 'nAAA111CNTRL' }, { base: BASE })).ok, false, '없는 쓰기 도구');
  r = await X.runTailscaleTool(ws, 'tailscale_get_device', { deviceId: 'nZZZ' }, { base: BASE });
  assert.match(r.content[0].text, /찾지 못했어요/);
  assert.deepEqual(rejected, [], `GET·두 경로 밖 요청: ${rejected.join(', ')}`);
  assert.ok(seen.every((x) => x.startsWith('GET ')));
});

test('토큰 거절(401): 도구는 reauth_required + 사람 문구, 서버가 되비춘 머리(토큰)는 결과에 없다', async () => {
  await S.saveSecret(ws, { name: 'TAILSCALE_API_KEY', value: 'faketoken-ts-WRONG-zzzzzzzzzzzzzzzzzzzz' });
  const r = await X.runTailscaleTool(ws, 'tailscale_list_devices', {}, { base: BASE });
  assert.equal(r.error, 'reauth_required');
  assert.match(r.content[0].text, /토큰을 받지 않았어요/);
  assert.equal(JSON.stringify(r).includes('faketoken-ts-WRONG'), false);
  await S.saveSecret(ws, { name: 'TAILSCALE_API_KEY', value: TOKEN });
});

test('커넥터 표면: callConnectorTool(결재 없음·손님 막힘)·브리핑·도구 목록, 에이전트 env에는 토큰 없음, 요청은 이름도 거절', async () => {
  const r = await core.callConnectorTool(ws, 'tailscale', 'tailscale_list_devices', {}, {});
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(JSON.stringify(r).includes(TOKEN), false);
  const g = await core.callConnectorTool(ws, 'tailscale', 'tailscale_list_devices', {}, { mirrorCtx: { kind: 'msgr', uid: 'owner', origin: 'stranger', crewId: 'c', channelId: 'ch', orgId: 'o', wsId: ws } });
  assert.equal(g.error, 'guest_blocked');
  assert.deepEqual((await core.connectorBriefing(ws)).find((c) => c.id === 'tailscale').tools, ['tailscale_list_devices', 'tailscale_get_device']);
  assert.deepEqual((await core.listConnectorTools(ws, 'tailscale')).tools.map((t) => t.name), ['tailscale_list_devices', 'tailscale_get_device']);
  assert.equal((await S.secretEnvFor(ws, 'a', { guest: false, mirrorKind: null })).env.TAILSCALE_API_KEY, undefined);
  assert.ok(S.HELD_FOR_CONNECTORS.includes('TAILSCALE_API_KEY'));
});

test('라우트 연결: 입력 창 → 읽기 호출 확인 → 저장(tailnet 설정), 401이면 인증 오류로 저장하지 않는다, 해제는 토큰·설정을 지운다', async () => {
  const ws2 = 'ts-route'; await createCompany(ws2, 'TS2', 'owner', null, 'ko');
  const route = await import('../app/api/companies/[ws]/connectors/route.js');
  const ctx = { params: Promise.resolve({ ws: ws2 }) };
  const post = (body) => route.POST(new Request('http://x/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), ctx);
  let typed = 'faketoken-ts-BAD-yyyyyyyyyyyyyyyyyyyyyy';
  I.setSecretInputProvider({ id: 'fake', available: () => ({ ok: true }), async ask() { return { result: 'saved', value: typed }; } });
  try {
    let res = await post({ id: 'tailscale', action: 'connect' });
    assert.equal(res.status, 400);
    let j = await res.json();
    assert.equal(j.code, 'auth'); assert.match(j.error, /토큰을 받지 않았어요/);
    assert.equal(await S.hasSecret(ws2, 'TAILSCALE_API_KEY'), false, '확인 못 지난 토큰은 저장하지 않는다');
    assert.equal(JSON.stringify(j).includes(typed), false);
    res = await post({ id: 'tailscale', action: 'connect', tailnet: 'bad tailnet!' }); assert.equal(res.status, 400);
    typed = TOKEN;
    j = await (await post({ id: 'tailscale', action: 'connect', tailnet: 'example.com' })).json();
    assert.deepEqual(j, { ok: true, result: 'saved' });
    assert.deepEqual(await core.connectorSetting(ws2, 'tailscale'), { tailnet: 'example.com' });
    const g = await (await route.GET(new Request('http://x/api?lang=ko'), ctx)).text();
    assert.equal(g.includes(TOKEN), false, 'GET 응답에 토큰');
    const row = JSON.parse(g).connectors.find((c) => c.id === 'tailscale');
    assert.equal(row.status, 'connected'); assert.equal(row.tailnet, 'example.com'); assert.equal(row.note, 'Tailscale로 묶인 내 기기·서버를 에이전트가 찾아 연결해요.');
    const r = await core.callConnectorTool(ws2, 'tailscale', 'tailscale_list_devices', {}, {});
    assert.equal(r.ok, true, '저장한 tailnet으로 부른다');
    assert.deepEqual(await (await post({ id: 'tailscale', action: 'disconnect' })).json(), { ok: true });
    assert.equal(await S.hasSecret(ws2, 'TAILSCALE_API_KEY'), false); assert.equal(await core.connectorSetting(ws2, 'tailscale'), null);
  } finally { I.setSecretInputProvider(null); }
});

test('데이터 루트 전체에 토큰 평문이 없다(비밀 값 저장소·커넥터 저장소·이벤트 기록)', async () => {
  for (const f of await walk(root)) for (const v of [TOKEN, 'faketoken-ts-BAD', 'faketoken-ts-WRONG']) assert.equal((await readFile(f)).includes(v), false, `${f} ← ${v.slice(0, 12)}`);
});
