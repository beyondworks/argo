// 커넥터 추가분(2026-12-09) — 에이미 원격 MCP 5종 카탈로그, Jev(API 키), 에이지트(이 PC의 AIGIT), 사용자 원격 MCP 주소(SSRF), 브라우저 판정(ego lite·Aside).
// 네트워크는 쓰지 않는다 — fetch·DNS·파일·명령은 가짜를 끼운다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url)); // 라우트 실호출

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-conn-extras-'));
process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-conn-extras-home-'));
process.env.ARGO_MODEL_CATALOG = 'off';
delete process.env.ARGO_CONNECTOR_GITHUB_CLIENT_ID; delete process.env.ARGO_CONNECTOR_GITHUB_CLIENT_SECRET;
const actualFetch = globalThis.fetch;

const M = await import('../src/market.mjs');
const X = await import('../src/connector-extras.mjs');
const B = await import('../src/browser-choice.mjs');
const { createCompany } = await import('../src/workspace.mjs');

test('카탈로그: 에이미 원격 MCP 5종이 같은 주소·읽기 전용 설정으로 ko·en 둘 다 있고, 오피스는 없다', () => {
  const want = {
    notion: 'https://mcp.notion.com/mcp', supabase: 'https://mcp.supabase.com/mcp?read_only=true', linear: 'https://mcp.linear.app/mcp',
    sentry: 'https://mcp.sentry.dev/mcp', github: 'https://api.githubcopilot.com/mcp/readonly',
  };
  for (const lang of ['ko', 'en']) {
    const cat = M.connectorCatalogFor(lang);
    for (const [id, url] of Object.entries(want)) {
      const it = cat.find((c) => c.id === id);
      assert.ok(it, `${lang}:${id}`);
      assert.equal(it.url, url);
      assert.deepEqual(M.connectorCatalogItemErrors(it), [], `${lang}:${id}`);
    }
    assert.equal(cat.some((c) => /office/.test(c.id)), false);
  }
  const supa = M.CONNECTOR_CATALOG.find((c) => c.id === 'supabase');
  assert.equal(supa.scopes.some((s) => s.startsWith('secrets:')), false, 'secrets:* 범위는 요청하지 않는다(에이미 dropScopes)');
  assert.equal(M.connectorMode(M.CONNECTOR_CATALOG.find((c) => c.id === 'notion')), 'standard', 'DCR 서버 — client id 없음');
  assert.equal(M.CONNECTOR_CATALOG.find((c) => c.id === 'notion').note, '노션 페이지·데이터베이스를 찾고 읽고 써요.');
  assert.equal(M.CONNECTOR_CATALOG_EN.find((c) => c.id === 'github').note, 'Read GitHub repositories, issues and pull requests (read-only).');
});

test('GitHub: client id·secret 이름만 싣고, 값이 없는 빌드는 「준비 중」(notReady), 값이 있으면 고정 모드 serverDef', () => {
  const gh = M.CONNECTOR_CATALOG.find((c) => c.id === 'github');
  assert.equal(M.connectorMode(gh), 'fixed');
  assert.equal(M.connectorReady(gh), false);
  const row = M.mergeConnectorStatus([gh], [])[0];
  assert.equal(row.notReady, true);
  assert.throws(() => M.connectorServerDef(gh), /ARGO_CONNECTOR_GITHUB_CLIENT_ID/);
  process.env.ARGO_CONNECTOR_GITHUB_CLIENT_ID = 'Ov23test';
  process.env.ARGO_CONNECTOR_GITHUB_CLIENT_SECRET = 'gh-secret-test';
  try {
    assert.equal(M.connectorReady(gh), true);
    const def = M.connectorServerDef(gh);
    assert.deepEqual(def.oauth, { client_id: 'Ov23test', client_secret: 'gh-secret-test' });
    assert.deepEqual(def.scopes, ['repo', 'read:org', 'read:user']);
  } finally { delete process.env.ARGO_CONNECTOR_GITHUB_CLIENT_ID; delete process.env.ARGO_CONNECTOR_GITHUB_CLIENT_SECRET; }
  // client_id와 client_id_env를 함께 주거나 이름공간 밖 이름은 거절
  assert.deepEqual(M.connectorCatalogItemErrors({ id: 'z', name: 'Z', url: 'https://x.example/mcp', oauth: { client_id: 'a', client_id_env: 'ARGO_CONNECTOR_X' } }), ['oauth.client_id']);
  assert.deepEqual(M.connectorCatalogItemErrors({ id: 'z', name: 'Z', url: 'https://x.example/mcp', oauth: { client_id_env: 'DATABASE_URL' } }), ['oauth.client_id_env']);
});

test('주소 분류(순수): loopback·사설·공개', () => {
  for (const ip of ['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) assert.equal(X.classifyIp(ip), 'loopback', ip);
  for (const ip of ['10.0.0.1', '172.16.5.4', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    'fc00::1', 'fd12:3456::1', 'fe80::1', '2002:a00:1::1', '2001:0:4136:e378::1', 'fec0::1', 'ff02::1', '::', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::a00:1', '2001:db8::1', '198.18.0.1']) assert.equal(X.classifyIp(ip), 'private', ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111', '100.128.0.1']) assert.equal(X.classifyIp(ip), 'public', ip);
});

test('사용자 원격 MCP 주소(SSRF): https 공개 주소·이 컴퓨터만, 사설·메타데이터·사설로 풀리는 이름·아이디 붙은 주소는 거절', async () => {
  const dns = { 'mcp.example.com': ['93.184.216.34'], 'evil.example.com': ['127.0.0.1'], 'intra.example.com': ['10.1.2.3'], 'mixed.example.com': ['93.184.216.34', '192.168.0.10'], 'meta.example.com': ['169.254.169.254'], 'v6.example.com': ['fd00::5'] };
  const lookup = async (h) => { if (!dns[h]) throw new Error('ENOTFOUND'); return dns[h].map((address) => ({ address })); };
  const ok = (u) => X.checkCustomConnectorUrl(u, { lookup });
  const no = async (u, code) => assert.rejects(X.checkCustomConnectorUrl(u, { lookup }), (e) => e.code === code, `${u} → ${code}`);
  assert.equal(await ok('https://mcp.example.com/mcp'), 'https://mcp.example.com/mcp');
  assert.equal(await ok('http://127.0.0.1:8080/mcp'), 'http://127.0.0.1:8080/mcp', '이 컴퓨터는 http도');
  assert.equal(await ok('http://localhost:3000/mcp'), 'http://localhost:3000/mcp');
  assert.equal(await ok('https://8.8.8.8/mcp'), 'https://8.8.8.8/mcp');
  await no('http://mcp.example.com/mcp', 'bad_scheme');
  await no('ftp://mcp.example.com/', 'bad_scheme');
  await no('file:///etc/passwd', 'bad_scheme');
  await no('javascript:alert(1)', 'bad_scheme');
  await no('not a url', 'bad_url');
  await no('https://user:pw@mcp.example.com/mcp', 'userinfo');
  for (const u of ['https://10.0.0.1/mcp', 'https://169.254.169.254/latest/meta-data', 'https://[fd00::1]/mcp', 'https://[::ffff:10.0.0.1]/mcp', 'https://192.168.0.1/',
    'https://0x0a000001/', 'https://167772161/', 'https://evil.example.com/mcp', 'https://intra.example.com/', 'https://mixed.example.com/', 'https://meta.example.com/',
    'https://v6.example.com/', 'https://router.local/', 'https://svc.internal/', 'https://intranet/', 'http://10.0.0.1/']) {
    await assert.rejects(X.checkCustomConnectorUrl(u, { lookup }), (e) => ['private', 'bad_scheme'].includes(e.code), u);
  }
  await no('https://nowhere.example.com/', 'dns');
});

test('사용자 커넥터 이름·id(순수): custom- 접두, 32자 안, 꺾쇠·제어 문자 거절', () => {
  assert.equal(X.customConnectorId('My MCP Server!'), 'custom-my-mcp-server');
  assert.equal(X.customConnectorId('한글만'), 'custom-mcp');
  assert.ok(X.customConnectorId('x'.repeat(100)).length <= 32);
  assert.match(X.customConnectorId('A--b__c'), /^custom-[a-z0-9-]+$/);
  assert.equal(X.checkCustomConnectorName('  사내   검색 '), '사내 검색');
  for (const bad of ['', '<script>', 'a\u0000b', 'x'.repeat(41)]) assert.throws(() => X.checkCustomConnectorName(bad), { code: 'bad_name' }, bad);
});

test('사용자 커넥터 저장소: 더하기·목록·지우기(연결 기록까지), 기본 카탈로그 연결 흐름에 실린다', async () => {
  const ws = 'cx-store'; await createCompany(ws, 'cx', 'owner', null, 'ko');
  const core = await import('../src/connectors.mjs');
  await core.addCustomConnector(ws, { id: 'custom-a', name: 'A', url: 'https://mcp.example.com/mcp' });
  let list = await core.listCustomConnectors(ws);
  assert.deepEqual(list.map((c) => [c.id, c.url]), [['custom-a', 'https://mcp.example.com/mcp']]);
  const rows = M.mergeConnectorStatus(M.connectorCatalogFor('ko').concat(list), await core.listConnections(ws));
  const row = rows.find((r) => r.id === 'custom-a');
  assert.equal(row.orphan, undefined, '카탈로그에 실린 사용자 커넥터는 고아가 아니다');
  await core.removeCustomConnector(ws, 'custom-a');
  list = await core.listCustomConnectors(ws);
  assert.deepEqual(list, []);
});

test('Jev 입력 검사·호출: 키는 Authorization 머리에만, state의 저장된 비밀 값은 가리고 보낸다, 키 거절·한도·형식', async () => {
  assert.throws(() => X.cleanJevInput({}, {}), /1~10/);
  assert.throws(() => X.cleanJevInput({ Bad: 'x' }, {}), /소문자/);
  assert.throws(() => X.cleanJevInput({ ok: '' }, {}), /instructions/);
  assert.throws(() => X.cleanJevInput({ ok: 'x' }, { big: 'x'.repeat(20_001) }), /너무 커요/);
  assert.deepEqual(X.cleanJevInput({ ok: '  is it? ' }, null).questions, { ok: { type: 'noul', instructions: 'is it?' } });

  const ws = 'cx-jev'; await createCompany(ws, 'jev', 'owner', null, 'ko');
  const S = await import('../src/agent-secrets.mjs');
  await S.saveSecret(ws, { name: 'TYPESAFE_API_KEY', value: 'ts_key_abcdef123456' });
  await S.saveSecret(ws, { name: 'OTHER_SECRET', value: 'other_secret_value_42' });
  let sent = null; let status = 200; let body = { answers: { q1: { noul: 0.7 } } };
  const fetchImpl = async (url, init) => { sent = { url, init }; return { status, ok: status < 400, json: async () => body }; };
  let r = await X.runJevTool(ws, { questions: { q1: 'match?' }, state: { note: 'pass other_secret_value_42 along' } }, { fetchImpl });
  assert.equal(r.ok, true); assert.equal(r.content[0].text, '{"q1":0.7}');
  assert.equal(sent.url, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(sent.init.headers.Authorization, 'Bearer ts_key_abcdef123456');
  assert.equal(sent.init.body.includes('ts_key_abcdef123456'), false, '키는 본문에 없다');
  assert.equal(sent.init.body.includes('other_secret_value_42'), false, '저장된 비밀 값은 가리고 보낸다');
  assert.equal(JSON.stringify(r).includes('ts_key_abcdef123456'), false, '결과에 키 없음');
  status = 401; r = await X.runJevTool(ws, { questions: { q1: 'x' } }, { fetchImpl }); assert.equal(r.ok, false); assert.match(r.content[0].text, /키를 받지 않았어요/);
  status = 429; r = await X.runJevTool(ws, { questions: { q1: 'x' } }, { fetchImpl, lang: 'en' }); assert.match(r.content[0].text, /rate limit/);
  status = 200; body = { answers: {} }; r = await X.runJevTool(ws, { questions: { q1: 'x' } }, { fetchImpl }); assert.match(r.content[0].text, /형식/);
  await S.removeSecret(ws, 'TYPESAFE_API_KEY');
  r = await X.runJevTool(ws, { questions: { q1: 'x' } }, { fetchImpl }); assert.equal(r.error, 'not_connected');
});

test('Jev는 커넥터 표면에 실린다: 키가 있으면 브리핑·도구 목록, 손님 턴은 막힌다, 에이전트 env에는 키가 없다', async () => {
  const ws = 'cx-jev2'; await createCompany(ws, 'jev2', 'owner', null, 'ko');
  const core = await import('../src/connectors.mjs');
  const S = await import('../src/agent-secrets.mjs');
  assert.equal((await core.connectorBriefing(ws)).some((c) => c.id === 'jev'), false);
  await S.saveSecret(ws, { name: 'TYPESAFE_API_KEY', value: 'ts_key_zzzzzz999999' });
  const brief = await core.connectorBriefing(ws);
  assert.deepEqual(brief.find((c) => c.id === 'jev'), { id: 'jev', status: 'connected', tools: ['jev_judge'], more: 0 });
  assert.deepEqual((await core.listConnectorTools(ws, 'jev')).tools.map((t) => t.name), ['jev_judge']);
  const guestCtx = { kind: 'msgr', uid: 'owner', origin: 'stranger', crewId: 'c', channelId: 'ch', orgId: 'o', wsId: ws, rootAuthor: null };
  const g = await core.callConnectorTool(ws, 'jev', 'jev_judge', { questions: { a: 'x' } }, { mirrorCtx: guestCtx });
  assert.equal(g.error, 'guest_blocked');
  assert.equal((await S.secretEnvFor(ws, 'any', { guest: false, mirrorKind: null })).env.TYPESAFE_API_KEY, undefined);
});

test('에이지트: /api/hello가 agenttalk이고 mcp.mjs가 있을 때만 준비됨, mcp.json 정의는 아르고 노드로 mcp.mjs', async () => {
  const fetchOk = async (url) => { assert.match(String(url), /^http:\/\/127\.0\.0\.1:\d+\/api\/hello$/); return { ok: true, json: async () => ({ app: 'agenttalk', version: '0.6.5', dir: '/Users/me/Tools/agenttalk' }) }; };
  assert.deepEqual(await X.aigitProbe({ fetchImpl: fetchOk, home: '/Users/me', exists: (p) => p.replace(/\\/g, '/') === '/Users/me/Tools/agenttalk/mcp.mjs' }), { ok: true, dir: '/Users/me/Tools/agenttalk', version: '0.6.5' });
  // 포트를 먼저 잡은 다른 프로세스가 자기 폴더를 알려 줘도 받지 않는다(분리 검수 M4)
  const evil = async () => ({ ok: true, json: async () => ({ app: 'agenttalk', dir: '/tmp/agent-made' }) });
  assert.deepEqual(await X.aigitProbe({ fetchImpl: evil, home: '/Users/me', exists: () => true }), { ok: false, why: 'untrusted_dir' });
  for (const [d, ok] of [['/Users/me/.claude/plugins/marketplaces/aigit', true], ['/Users/me/.claude/plugins/cache/aigit/aigit/0.6.3', true], ['/Users/me/Tools/agenttalk/../x', false], ['/Users/me/Tools', false]]) assert.equal(X.aigitDirAllowed(d, '/Users/me'), ok, d);
  assert.deepEqual(await X.aigitProbe({ fetchImpl: fetchOk, home: '/Users/me', exists: () => false }), { ok: false, why: 'no_mcp' });
  assert.deepEqual(await X.aigitProbe({ fetchImpl: async () => ({ ok: true, json: async () => ({ app: 'other', dir: '/x' }) }), exists: () => true }), { ok: false, why: 'not_aigit' });
  assert.deepEqual(await X.aigitProbe({ fetchImpl: async () => ({ ok: true, json: async () => ({ app: 'agenttalk', dir: 'relative/dir' }) }), exists: () => true }), { ok: false, why: 'no_mcp' });
  assert.deepEqual(await X.aigitProbe({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), { ok: false, why: 'no_server' });
  assert.deepEqual(X.aigitMcpDef('/d', '/node'), { command: '/node', args: [join('/d', 'mcp.mjs')], env: { AIGIT_CLIENT: 'argo' } });
  assert.equal(X.aigitDirAllowed('C:\\Users\\me\\Tools\\agenttalk', 'C:\\Users\\me'), true, '윈도우 경로');
});

test('브라우저 판정 표(가짜 host): OS × 앱 × 명령 × 로그인 → 상태', async () => {
  const host = ({ platform = 'darwin', apps = [], cli = {}, run = {}, providerEnv = '' } = {}) => ({
    platform, home: '/Users/me', providerEnv,
    exists: async (p) => apps.includes(p),
    which: async (c) => cli[c],
    run: async (file, args) => run[`${file} ${args.join(' ')}`] ?? { code: 1, out: '', err: '' },
  });
  const EGO_APP = '/Applications/ego lite.app'; const ASIDE_APP = '/Applications/Aside.app';
  const cases = [
    // [설명, host, ego 상태, aside 상태, ego inUse]
    ['리눅스', host({ platform: 'linux' }), 'unsupported', 'unsupported', false],
    ['윈도우·아무것도 없음', host({ platform: 'win32' }), 'unsupported', 'missing', false],
    ['윈도우·aside 로그인', host({ platform: 'win32', cli: { aside: 'C:/aside.exe' }, run: { 'C:/aside.exe account list': { code: 0, out: 'me@x Signed in' } } }), 'unsupported', 'ready', false],
    ['맥·둘 다 없음', host(), 'missing', 'missing', false],
    ['맥·앱만 있음(명령 없음)', host({ apps: [EGO_APP, ASIDE_APP] }), 'installed-needs-link', 'installed-needs-link', false],
    ['맥·~/Applications의 ego', host({ apps: ['/Users/me/Applications/ego lite.app'], cli: { 'ego-browser': '/usr/local/bin/ego-browser' }, run: { '/usr/local/bin/ego-browser --version': { code: 0, out: '1.0' } } }), 'ready', 'missing', false],
    ['맥·ego 명령이 실패', host({ apps: [EGO_APP], cli: { 'ego-browser': '/b/ego' }, run: { '/b/ego --version': { code: 2, out: '' } } }), 'installed-needs-link', 'missing', false],
    ['맥·aside 로그인 안 됨', host({ apps: [ASIDE_APP], cli: { aside: '/b/aside' }, run: { '/b/aside account list': { code: 0, out: 'No accounts' } } }), 'missing', 'installed-needs-link', false],
    ['맥·aside 명령만(앱 없이)', host({ cli: { aside: '/b/aside' }, run: { '/b/aside account list': { code: 0, out: 'a@b signed in' } } }), 'missing', 'ready', false],
    ['맥·ego 준비 + 아르고가 ego 사용', host({ apps: [EGO_APP], cli: { 'ego-browser': '/b/ego' }, run: { '/b/ego --version': { code: 0 } }, providerEnv: 'ego' }), 'ready', 'missing', true],
    ['맥·ego 준비 안 됐는데 ego 설정', host({ apps: [EGO_APP], providerEnv: 'ego' }), 'installed-needs-link', 'missing', false],
  ];
  for (const [label, h, ego, aside, inUse] of cases) {
    const rows = await B.browserChoices(h, 'ko');
    assert.deepEqual(rows.map((r) => r.id), ['ego-lite', 'aside'], label);
    assert.equal(rows[0].state, ego, `${label} ego`);
    assert.equal(rows[1].state, aside, `${label} aside`);
    assert.equal(!!rows[0].inUse, inUse, `${label} inUse`);
    for (const r of rows) if (r.state !== 'ready') assert.ok(r.why, `${label} ${r.id} why`);
    assert.equal(rows[1].inUse, undefined, `${label} — 아르고에는 Aside 구동기가 없다`);
  }
  const en = await B.browserChoices(host({ platform: 'linux' }), 'en');
  assert.match(en[0].why, /macOS only/);
});

test('커넥터 라우트: GET에 Jev·에이지트·사용자 커넥터가 실리고, add-custom은 SSRF 주소를 막는다(라우트 실호출)', async () => {
  const ws = 'cx-route'; await createCompany(ws, 'route', 'owner', null, 'ko');
  globalThis.fetch = async (url, init) => { if (String(url).includes('/api/hello')) throw new Error('ECONNREFUSED'); return actualFetch(url, init); };
  try {
    const route = await import('../app/api/companies/[ws]/connectors/route.js');
    const ctx = { params: Promise.resolve({ ws }) };
    const post = (body) => route.POST(new Request('http://x/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), ctx);
    let res = await post({ action: 'add-custom', name: '내부', url: 'https://10.0.0.5/mcp' });
    assert.equal(res.status, 400); assert.equal((await res.json()).code, 'private');
    res = await post({ action: 'add-custom', name: 'Local Test', url: 'http://127.0.0.1:9/mcp' });
    assert.deepEqual(await res.json(), { ok: true, id: 'custom-local-test' });
    const g = await (await route.GET(new Request('http://x/api?lang=ko'), ctx)).json();
    const ids = g.connectors.map((c) => c.id);
    for (const id of ['notion', 'supabase', 'linear', 'sentry', 'github', 'jev', 'aigit', 'custom-local-test']) assert.ok(ids.includes(id), id);
    assert.equal(ids.some((i) => /office/.test(i)), false);
    assert.equal(g.connectors.find((c) => c.id === 'aigit').notReady, true, '서버가 없으면 준비 중');
    assert.equal(g.connectors.find((c) => c.id === 'custom-local-test').kind, 'custom');
    assert.deepEqual(await (await post({ action: 'remove-custom', id: 'custom-local-test' })).json(), { ok: true, removed: true });
  } finally { globalThis.fetch = actualFetch; }
});
