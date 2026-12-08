// '@이름' 줄 세션 메시지 — 실제 SDK 턴(claude-agent-sdk)을 로컬 가짜 Messages 엔드포인트로 돌린다(ARGO_CLAUDE_BASE_URL — 실자격·비용 0).
// 엑스의 답에 `@와이 …`가 있으면 와이의 턴이 돌고, 와이의 답이 엑스를 깨운다. 같은 턴에 send_session_message 도구로 와이에게 이미 보냈으면 @줄은 또 보내지 않는다.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

const root = await mkdtemp(join(tmpdir(), 'argo-mention-sdk-'));
const home = await mkdtemp(join(tmpdir(), 'argo-mention-sdk-home-'));
Object.assign(process.env, { ARGO_ROOT: root, HOME: home, USERPROFILE: home, ARGO_ENC_VAULT: '0', ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off' });
for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[key];

let toolFirst = null; let fired = false; let reqs = []; let xReplyBase = 0;
const sse = (res, evs) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [e, d] of evs) res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`); res.end(); };
const start = () => ({ type: 'message_start', message: { id: `m${reqs.length}`, type: 'message', role: 'assistant', model: 'claude-x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
const textReply = (res, text) => sse(res, [['message_start', start()], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]]);
const srv = http.createServer((req, res) => {
  let b = ''; req.setEncoding('utf8'); req.on('data', (c) => { b += c; }); req.on('end', () => {
    if (!(req.method === 'POST' && req.url.startsWith('/v1/messages'))) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
    const body = JSON.parse(b || '{}');
    const system = typeof body.system === 'string' ? body.system : JSON.stringify(body.system ?? '');
    const convo = JSON.stringify(body.messages ?? []);
    if (!(body.tools ?? []).length) return textReply(res, '제목'); // 제목 생성 등 도구 없는 요청
    reqs.push({ system, convo, tools: body.tools.map((t) => t.name) });
    if (system.includes('페르소나-Y')) return textReply(res, '검토 완료');
    if (convo.includes('세션 메시지 답')) return textReply(res, '반영 완료');
    if (toolFirst && !fired) {
      fired = true;
      return sse(res, [['message_start', start()],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'mcp__crew__send_session_message', input: {} } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ to: 'y', message: '도구로 먼저 보냄' }) } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]]);
    }
    if (toolFirst && fired) { // 도구로 보낸 와이의 답이 먼저 도착해(대기가 풀려) DUP로는 막히지 않는 순서를 만든 뒤 @줄을 낸다 — 건너뛰기(skip)만이 막는다
      const until = Date.now() + 20000;
      const wait = async () => {
        const xs = (await loadThread(ws, 'x').catch(() => ({ messages: [] }))).messages;
        if (xs.filter((m) => m.src?.dir === 'reply' && m.src?.from === 'y').length > xReplyBase || Date.now() > until) return textReply(res, '정리했습니다.\n\n@와이 검토해 줘\n자료: 1,2');
        setTimeout(wait, 50);
      };
      return wait();
    }
    return textReply(res, '정리했습니다.\n\n@와이 검토해 줘\n자료: 1,2');
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.ARGO_CLAUDE_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
after(() => srv.close());

const { createCompany, paths } = await import('../src/workspace.mjs');
const { saveRunnerCred } = await import('../src/runners/creds.mjs');
const { chat } = await import('../src/chat.mjs');
const sm = await import('../src/session-msg.mjs');
const { loadThread } = await import('../src/thread.mjs');
const ws = 'mention-sdk';
await createCompany(ws, '멘션 SDK', 'owner', null, 'ko');
await mkdir(paths(ws).agents, { recursive: true });
for (const [slug, name] of [['x', '엑스'], ['y', '와이']]) await writeFile(join(paths(ws).agents, `${slug}.md`), `---\nname: ${name}\nrole: 검증\nrunner: claude\n---\n페르소나-${slug.toUpperCase()}-마커.\n`);
await saveRunnerCred(ws, 'claude', 'apikey', `sk-ant-api03-${'x'.repeat(80)}`);
beforeEach(async () => { await sm._drainForTest(); await sm._resetForTest(); reqs = []; toolFirst = null; fired = false; });
const yIn = async () => (await loadThread(ws, 'y')).messages.filter((m) => m.via === 'session' && m.src?.dir === 'in');

test('SDK — 엑스의 답에 든 `@와이 …` 줄이 와이의 턴을 돌리고, 와이의 답이 엑스를 깨운다', async () => {
  const r = await chat(ws, 'x', '정리하고 와이에게 검토 받아', null, { delegationRelaxed: true });
  assert.match(r.reply, /@와이 검토해 줘/);
  await sm._drainForTest();
  const first = reqs.find((q) => q.system.includes('페르소나-X'));
  assert.match(first.system, /## 동료에게 말 걸기/); assert.match(first.system, /동료: 와이/);
  const yq = reqs.filter((q) => q.system.includes('페르소나-Y'));
  assert.equal(yq.length, 1, '와이 턴 한 번');
  assert.match(yq[0].convo, /검토해 줘\\n자료: 1,2/);
  const ins = await yIn();
  assert.equal(ins.length, 1); assert.equal(ins[0].src.from, 'x');
  const xMsgs = (await loadThread(ws, 'x')).messages;
  assert.equal(xMsgs.find((m) => m.src?.dir === 'reply')?.src.from, 'y');
  assert.equal(xMsgs.at(-1).text, '반영 완료', '와이의 답으로 깨어난 엑스의 답');
});

test('SDK — 같은 턴에 send_session_message 도구로 이미 보낸 상대에게는 @줄을 또 보내지 않는다(와이 턴 1번)', async () => {
  toolFirst = true;
  xReplyBase = (await loadThread(ws, 'x')).messages.filter((m) => m.src?.dir === 'reply' && m.src?.from === 'y').length;
  const before = (await yIn()).length; // 앞 시험이 남긴 줄은 빼고 센다
  await chat(ws, 'x', '와이에게 물어봐', null, { delegationRelaxed: true });
  await sm._drainForTest();
  const ins = (await yIn()).slice(before);
  assert.equal(ins.length, 1, `세션 메시지 1통 — ${ins.length}`);
  assert.match(ins[0].text, /도구로 먼저 보냄/, '도구로 보낸 것만 간다');
  assert.equal(reqs.filter((q) => q.system.includes('페르소나-Y')).length, 1);
});
