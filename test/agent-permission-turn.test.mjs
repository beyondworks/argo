// 에이전트별 권한(카드 permission:, 유건 요청 2026-12-08) — 실제 SDK 턴(가짜 Messages 엔드포인트) + 실제 커넥터(OAuth 테스트 서버)로 잠근다.
// fullauto-owner-direct.test.mjs와 같은 틀이다. 여기서 잠그는 것:
//  ① 경우 표 24칸 — permission(''·ask·full) × 회사 풀 오토(켜짐·꺼짐) × 턴 종류(주인 직접·쪽지 배달=위임) × 행동(일반 쓰기·발송=고위험)
//     → 결재가 걸리는가(발송이 서버에 닿았는가 + 결재함에 새 줄이 생겼는가)를 실제 chat()/crewmailTurn() 턴으로 본다
//  ② 커넥터 게이트 단독 — 'full' 카드는 회사가 꺼져 있어도 주인 직접 호출을 통과시키고(변이 검사 대상), 손님·오피스 맥락·고위험은 그대로 막는다
//  ③ 러너·모델 — PATCH로 바꾼 모델은 진행 중인 턴이 아니라 다음 턴부터, 목록 밖 모델·연결 안 된 러너는 기본 모델·연결된 러너로 돌고 고지를 싣는다
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

const root = await mkdtemp(join(tmpdir(), 'argo-perm-turn-'));
const home = await mkdtemp(join(tmpdir(), 'argo-perm-turn-home-'));
Object.assign(process.env, { ARGO_ROOT: root, HOME: home, USERPROFILE: home, ARGO_ENC_VAULT: '0', ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off' });
for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[key];

// 가짜 모델 — 크루별(페르소나 마커) 첫 도구 요청에 한 번 지정한 도구를 부르고, 그 뒤엔 'done'. 요청마다 model을 남긴다.
let plan = {}; const firedBy = new Set(); const reqs = []; let onFire = null;
const sse = (res, evs) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [e, d] of evs) res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`); res.end(); };
const start = () => ({ type: 'message_start', message: { id: `m${reqs.length}`, type: 'message', role: 'assistant', model: 'claude-x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
const textReply = (res, text) => sse(res, [['message_start', start()], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]]);
const srv = http.createServer((req, res) => {
  req.setEncoding('utf8'); let b = ''; req.on('data', (c) => { b += c; }); req.on('end', async () => {
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
    const body = JSON.parse(b || '{}');
    const system = typeof body.system === 'string' ? body.system : JSON.stringify(body.system ?? '');
    if (!(body.tools ?? []).length) return textReply(res, 'title');
    const who = (/페르소나-([A-Z])-마커/.exec(system)?.[1] ?? '?').toLowerCase();
    reqs.push({ who, model: body.model, messages: JSON.stringify(body.messages ?? []) });
    const fire = plan[who] && !firedBy.has(who) ? plan[who] : null;
    if (fire) {
      firedBy.add(who);
      if (onFire) await onFire(who); // 진행 중인 턴 한가운데에서 카드를 바꾸는 시험용
      return sse(res, [['message_start', start()],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `tu-${who}-${reqs.length}`, name: fire.name, input: {} } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(fire.input) } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]]);
    }
    return textReply(res, 'done');
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.ARGO_CLAUDE_BASE_URL = `http://127.0.0.1:${srv.address().port}`;

const { createCompany, paths, updateCompany } = await import('../src/workspace.mjs');
const { saveRunnerCred } = await import('../src/runners/creds.mjs');
const { chat } = await import('../src/chat.mjs');
const { startConnect, callConnectorTool, closeConnectorPools } = await import('../src/connectors.mjs');
const { loadApprovals } = await import('../src/approvals.mjs');
const { crewmailTurn } = await import('../src/scheduler.mjs');
const { updateAgentMeta } = await import('../src/persona.mjs');
const { startOauthTestServer, UPDATE_NOTE_DEMO } = await import('./helpers/oauth-test-server.mjs');

const ws = 'perm-turn';
await createCompany(ws, '권한 검수', 'owner', null, 'ko');
const p = paths(ws);
await mkdir(p.agents, { recursive: true });
const card = (name, mark, extra = '') => `---\nname: ${name}\nrole: 검증\nrunner: claude\n${extra}---\n페르소나-${mark}-마커.\n`;
for (const [slug, name, mark] of [['x', '엑스', 'X'], ['a', '알파', 'A'], ['m', '엠', 'M'], ['r', '알', 'R'], ['f', '에프', 'F']]) await writeFile(join(p.agents, `${slug}.md`), card(name, mark));
await saveRunnerCred(ws, 'claude', 'apikey', `sk-ant-api03-${'x'.repeat(80)}`); // 형식만 맞춘 가짜 — 요청은 로컬 가짜 엔드포인트로만 간다

const s = await startOauthTestServer({ extraTools: [UPDATE_NOTE_DEMO] }); // send_mail_demo(발송 = 고위험)는 기본 도구
after(async () => { await closeConnectorPools(); await s.close(); srv.close(); });
const ID = 'demo-perm';
const { authUrl, done } = await startConnect(ws, { id: ID, url: s.mcpUrl, scopes: ['spike.read', 'spike.write'] });
{ const r1 = await fetch(authUrl, { redirect: 'manual' }); await fetch(new URL(r1.headers.get('location'))); }
assert.equal((await done).ok, true, '사전 조건: 커넥터 연결');

const USE = (tool, to) => ({ name: 'mcp__crew__use_connector', input: { server: ID, tool, args: { to, body: 'hi' } } });
const hits = (tool) => s.counters.toolCalls[tool] ?? 0;
const reset = (next) => { plan = next; firedBy.clear(); reqs.length = 0; onFire = null; };
const snap = async () => new Set((await loadApprovals(ws)).map((x) => x.id));
const newer = async (ids) => (await loadApprovals(ws)).filter((x) => !ids.has(x.id));

// 기대값 — 이 PR이 정하는 규칙 그대로: 고위험은 언제나 결재, 주인 직접 턴이 아니면 결재, 그 밖은 'full'→자동, 'ask'→결재, ''→회사 스위치
const expectApproval = ({ perm, company, kind, action }) => action === 'high' || kind !== 'owner' || !(perm === 'full' || (perm === '' && company));
const CASES = [];
for (const perm of ['', 'ask', 'full']) for (const company of [true, false]) for (const kind of ['owner', 'delegated']) for (const action of ['normal', 'high']) CASES.push({ perm, company, kind, action });

for (const c of CASES) {
  const want = expectApproval(c);
  test(`경우 표 — permission='${c.perm}' · 회사 풀 오토 ${c.company ? '켜짐' : '꺼짐'} · ${c.kind === 'owner' ? '주인 직접 턴' : '쪽지 배달(위임) 턴'} · ${c.action === 'high' ? '발송(고위험)' : '일반 쓰기'} → ${want ? '결재' : '결재 없이 실행'}`, async () => {
    await updateAgentMeta(ws, 'x', { permission: c.perm });
    await updateCompany(ws, { fullAuto: c.company });
    const tool = c.action === 'high' ? 'send_mail_demo' : 'update_note_demo';
    reset({ x: USE(tool, `${c.perm || 'none'}-${c.company}-${c.kind}@example.com`) });
    const before = hits(tool); const ap0 = await snap();
    if (c.kind === 'owner') await chat(ws, 'x', '보내 줘', null, {});
    else await crewmailTurn(ws, 'x', { id: `m-${CASES.indexOf(c)}`, from: 'a', fromName: '알파', kind: 'to', message: '보내 줘', hop: 1, chain: ['a'] }, { from: 'a', hop: 1, chain: ['a'] });
    assert.ok(firedBy.has('x'), '전제: 가짜 모델이 도구를 불렀다');
    const ap = await newer(ap0);
    if (want) {
      assert.equal(hits(tool), before, '결재 전에 서버에 닿았다');
      assert.equal(ap.length, 1, '결재가 한 건 올라가야 한다');
      assert.equal(ap[0].slug, 'x'); assert.equal(ap[0].kind, 'connector');
    } else {
      assert.equal(hits(tool), before + 1, '결재 없이 실행돼야 한다');
      assert.equal(ap.length, 0, '결재가 생겼다');
    }
  });
}

test('게이트 단독 — "full" 카드는 회사가 꺼져 있어도 주인 직접 호출(턴 판정 생략)을 통과시킨다 / 같은 상태에서 카드 없는 slug·"" 카드는 결재', async () => {
  await updateCompany(ws, { fullAuto: false });
  await updateAgentMeta(ws, 'x', { permission: 'full' });
  await updateAgentMeta(ws, 'a', { permission: '' });
  const before = hits('update_note_demo'); const ap0 = await snap();
  const ok = await callConnectorTool(ws, ID, 'update_note_demo', { to: 'gate-full@example.com', body: 'x' }, { slug: 'x' });
  assert.equal(ok.ok, true, `"full" 카드가 게이트에서 막혔다(${ok.error})`);
  assert.equal(hits('update_note_demo'), before + 1);
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'gate-a@example.com', body: 'x' }, { slug: 'a' })).error, 'approval_pending');
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'gate-none@example.com', body: 'x' }, { slug: 'no-such-crew' })).error, 'approval_pending', '없는 카드는 회사 스위치(꺼짐)를 따라야 한다');
  assert.equal((await newer(ap0)).length, 2);
});

test('게이트 단독 — "ask" 카드는 회사가 켜져 있어도 결재, 호출부가 턴 판정 false를 넘기면 "full"이어도 결재', async () => {
  await updateCompany(ws, { fullAuto: true });
  await updateAgentMeta(ws, 'x', { permission: 'ask' });
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'ask@example.com', body: 'x' }, { slug: 'x' })).error, 'approval_pending');
  await updateAgentMeta(ws, 'x', { permission: 'full' });
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'turnfalse@example.com', body: 'x' }, { slug: 'x', fullAuto: false })).error, 'approval_pending', '턴 판정(false)을 카드가 뒤집었다');
});

test('게이트 단독 — "full" 카드여도 손님 맥락은 guest_blocked, 오피스에서 맡긴 맥락은 결재, 발송은 결재', async () => {
  await updateCompany(ws, { fullAuto: false });
  await updateAgentMeta(ws, 'x', { permission: 'full' });
  const guestCtx = { kind: 'msgr', uid: 'owner-uid', origin: 'someone-else' };
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'g@example.com', body: 'x' }, { slug: 'x', mirrorCtx: guestCtx })).error, 'guest_blocked');
  const ownerCtx = { kind: 'msgr', orgId: 'org-1', channelId: 'ch-1', crewId: 'crew-1', uid: 'owner-uid', wsId: ws, origin: 'owner-uid', hop: 0 };
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'own@example.com', body: 'x' }, { slug: 'x', mirrorCtx: ownerCtx })).ok, true, '대조군: 주인의 메신저 직접 턴은 통과');
  assert.equal((await callConnectorTool(ws, ID, 'update_note_demo', { to: 'off@example.com', body: 'x' }, { slug: 'x', mirrorCtx: { ...ownerCtx, office: true } })).error, 'approval_pending', '오피스 맥락이 "full"로 풀렸다');
  const sent = hits('send_mail_demo');
  assert.equal((await callConnectorTool(ws, ID, 'send_mail_demo', { to: 'hr@example.com', body: 'x' }, { slug: 'x' })).error, 'approval_pending', '발송이 "full"로 풀렸다');
  assert.equal(hits('send_mail_demo'), sent);
});

// ── 러너·모델 ─────────────────────────────────────────────────────────────────────────────
test('모델 변경은 다음 턴부터 — 턴 한가운데에서 PATCH와 같은 함수(updateAgentMeta)로 모델을 바꿔도 그 턴의 나머지 요청은 원래 모델, 다음 턴은 새 모델', async () => {
  await updateCompany(ws, { fullAuto: false });
  await writeFile(join(p.agents, 'm.md'), card('엠', 'M', 'model: claude-opus-5\n'));
  reset({ m: USE('update_note_demo', 'model-turn@example.com') }); // 도구 왕복 하나(회사 꺼짐 → 결재 대기 결과) — 후속 요청이 같은 턴에 생긴다
  onFire = async (who) => { if (who === 'm') await updateAgentMeta(ws, 'm', { model: 'claude-fable-5' }); };
  const r1 = await chat(ws, 'm', '첫 턴', null, {});
  const t1 = reqs.filter((q) => q.who === 'm').map((q) => q.model);
  assert.ok(t1.length >= 2, `전제: 도구 결과 뒤 후속 요청까지 있어야 한다(${t1.length})`);
  assert.deepEqual([...new Set(t1)], ['claude-opus-5'], `진행 중인 턴이 바뀐 모델로 갈아탔다: ${t1.join(',')}`);
  reset({});
  await chat(ws, 'm', '다음 턴', r1.sessionId ?? null, {});
  const t2 = reqs.filter((q) => q.who === 'm').map((q) => q.model);
  assert.ok(t2.length >= 1);
  assert.deepEqual([...new Set(t2)], ['claude-fable-5'], `다음 턴이 새 모델로 돌지 않았다: ${t2.join(',')}`);
});

test('목록 밖(폐기·오타) 모델 — 턴은 기본 모델로 돌고 modelFallback 고지를 싣는다', async () => {
  await writeFile(join(p.agents, 'm.md'), card('엠', 'M', 'model: claude-no-such-model-9\n'));
  reset({});
  const r = await chat(ws, 'm', '모델 확인', null, {});
  assert.deepEqual(r.modelFallback, { wanted: 'claude-no-such-model-9', runner: 'claude-api' }); // API 키 자격 = Claude API(2026-12-09 분리)
  const models = reqs.filter((q) => q.who === 'm').map((q) => q.model);
  assert.ok(models.length >= 1 && models.every((m) => m && m !== 'claude-no-such-model-9'), `목록 밖 모델이 그대로 나갔다: ${models.join(',')}`);
});

test('연결 안 된 러너 — 카드 러너(codex)가 연결돼 있지 않으면 연결된 러너(claude)로 돌고 fellBack 고지, 카드 모델은 쓰지 않는다', async () => {
  await writeFile(join(p.agents, 'r.md'), '---\nname: 알\nrole: 검증\nrunner: codex\nmodel: gpt-5.5\n---\n페르소나-R-마커.\n');
  reset({});
  const r = await chat(ws, 'r', '러너 확인', null, {});
  assert.equal(r.fellBack?.from, 'codex'); assert.equal(r.fellBack?.to, 'claude-api'); assert.equal(r.fellBack?.reason, 'unavailable');
  assert.equal(r.modelFallback, undefined, '러너 대체 턴은 모델 고지를 따로 싣지 않는다(종전 계약)');
  const models = reqs.filter((q) => q.who === 'r').map((q) => q.model);
  assert.ok(models.length >= 1 && models.every((m) => m && !/gpt/.test(m)), `다른 러너의 모델이 claude로 나갔다: ${models.join(',')}`);
});

// ── 이어 가는 세션의 바로잡는 줄(faNote) — 분리 검수 LOW(2026-12-08) ─────────────────────────
const NOTE = '이 턴에는 적용되지 않는다';
const lastMsgs = (who) => reqs.filter((q) => q.who === who).map((q) => q.messages).join('\n');
test('이어 가는 세션 — "full"로 돈 세션을 ""(회사 꺼짐)로 되돌린 다음 턴에 바로잡는 줄이 붙고, 처음부터 ""인 세션(종전 기본)에는 붙지 않는다', async () => {
  await updateCompany(ws, { fullAuto: false });
  // 대조군 — 기본 카드·회사 꺼짐: 이어 가는 턴의 글이 종전 그대로(바로잡는 줄 없음)
  await updateAgentMeta(ws, 'f', { permission: '' });
  reset({});
  const c1 = await chat(ws, 'f', '하나', null, {});
  assert.ok(c1.sessionId, '전제: 세션이 남는다');
  reset({});
  await chat(ws, 'f', '둘', c1.sessionId, {});
  assert.ok(!lastMsgs('f').includes(NOTE), '기본 세션에 바로잡는 줄이 붙었다(종전 동작 변경)');
  // 'full'로 한 턴 → ''로 되돌림 → 같은 세션 이어 가기
  await updateAgentMeta(ws, 'f', { permission: 'full' });
  reset({});
  const r1 = await chat(ws, 'f', '풀 오토 턴', c1.sessionId, {});
  assert.ok(!lastMsgs('f').includes(NOTE), '풀 오토 턴에는 붙지 않는다');
  await updateAgentMeta(ws, 'f', { permission: '' });
  reset({});
  await chat(ws, 'f', '되돌린 뒤', r1.sessionId, {});
  assert.ok(lastMsgs('f').includes(NOTE), '"full" 세션을 되돌린 턴에 바로잡는 줄이 없다');
  // 'ask'는 세션 기록 없이도(재시작 뒤 포함) 붙는다
  await updateAgentMeta(ws, 'f', { permission: 'ask' });
  reset({});
  await chat(ws, 'f', '승인 받기', c1.sessionId, {});
  assert.ok(lastMsgs('f').includes(NOTE), '"ask" 턴에 바로잡는 줄이 없다');
});
