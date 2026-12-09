// 비밀 값 주입 — **실제 SDK 턴**(claude-agent-sdk → Claude Code CLI → Bash 도구)으로 확인한다(agent-loopback-sdk.test.mjs와 같은 가짜 모델 자식 프로세스).
// 잠그는 것: ① 범위 안 에이전트의 Bash 자식 env에 값이 있다 ② 범위 밖 에이전트에는 없다 ③ 에이전트가 값을 출력해 답에 옮겨도
// 대화 기록·작업 과정·상태 파일·chat() 응답에는 가려져 나간다 ④ 데이터 루트의 어떤 파일에도 평문이 없다(값을 일부러 쓴 출력 파일 제외).
// 모델 요청 본문(도구 결과)은 벤더로 가는 길이라 여기서 막지 않는다 — 가짜 모델이 받은 것만 따로 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

const onWin = process.platform === 'win32';
const root = await mkdtemp(join(tmpdir(), 'argo-secret-turn-'));
const home = await mkdtemp(join(tmpdir(), 'argo-secret-turn-home-'));
const modelDir = await mkdtemp(join(tmpdir(), 'argo-secret-turn-model-')); // 가짜 모델 파일은 데이터 루트 밖
Object.assign(process.env, { ARGO_ROOT: root, HOME: home, USERPROFILE: home, ARGO_ENC_VAULT: '0', ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off' });
for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'PORT']) delete process.env[key];

const queueFile = join(modelDir, 'queue.json'); const resultFile = join(modelDir, 'results.json');
// 가짜 모델 — 큐의 Bash 명령을 한 번 내고, 돌아온 도구 결과를 그대로 답 글에 옮긴다(에이전트가 값을 답에 옮기는 최악의 모양)
const MODEL = `
const http = require('node:http'); const fs = require('node:fs');
const [queueFile, resultFile] = process.argv.slice(1);
const sse = (res, evs) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [e, d] of evs) res.write('event: ' + e + '\\ndata: ' + JSON.stringify(d) + '\\n\\n'); res.end(); };
const start = () => ({ type: 'message_start', message: { id: 'm' + Date.now(), type: 'message', role: 'assistant', model: 'claude-x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
const s = http.createServer((req, res) => { let b = ''; req.setEncoding('utf8'); req.on('data', (c) => { b += c; }); req.on('end', () => {
  if (!(req.method === 'POST' && req.url.startsWith('/v1/messages'))) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
  const body = JSON.parse(b || '{}'); const last = (body.messages || []).at(-1);
  const rs = Array.isArray(last && last.content) ? last.content.filter((c) => c.type === 'tool_result') : [];
  const texts = rs.map((r) => typeof r.content === 'string' ? r.content : (r.content || []).map((c) => c.text || '').join(''));
  if (rs.length) { const prev = JSON.parse(fs.readFileSync(resultFile, 'utf8')); prev.push(...texts); fs.writeFileSync(resultFile, JSON.stringify(prev)); }
  const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  if (!rs.length && (body.tools || []).some((t) => t.name === 'Bash') && q.length) {
    const cmd = q.shift(); fs.writeFileSync(queueFile, JSON.stringify(q));
    return sse(res, [['message_start', start()], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu' + Date.now(), name: 'Bash', input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command: cmd, description: 'x' }) } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]]);
  }
  const reply = 'done ' + texts.join(' | ');
  sse(res, [['message_start', start()], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]]);
}); });
s.listen(0, '127.0.0.1', () => console.log(s.address().port));`;
await writeFile(queueFile, '[]'); await writeFile(resultFile, '[]');
const model = spawn(process.execPath, ['-e', MODEL, queueFile, resultFile], { stdio: ['ignore', 'pipe', 'inherit'] });
after(() => model.kill());
const modelPort = await new Promise((resolve) => model.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
process.env.ARGO_CLAUDE_BASE_URL = `http://127.0.0.1:${modelPort}`;

const { createCompany, paths } = await import('../src/workspace.mjs');
const { saveRunnerCred } = await import('../src/runners/creds.mjs');
const { saveSecret, listSecrets } = await import('../src/agent-secrets.mjs');
const { forgetAllSecretValues } = await import('../src/secret-values.mjs');
const { chat } = await import('../src/chat.mjs');
const ws = 'secret-turn';
await createCompany(ws, '비밀 턴', 'owner', null, 'ko');
await mkdir(paths(ws).agents, { recursive: true });
for (const [slug, name] of [['x', '엑스'], ['y', '와이']]) await writeFile(join(paths(ws).agents, `${slug}.md`), `---\nname: ${name}\nrole: 검증\nrunner: claude\n---\n검증용.\n`);
await saveRunnerCred(ws, 'claude', 'apikey', `sk-ant-api03-${'x'.repeat(80)}`); // 형식만 맞춘 가짜 — 요청은 로컬 가짜 엔드포인트로만 간다

const ONLY_X = 'onlyX_SECRET_value_7f3a9c21d4';
const FOR_ALL = 'forAll_SECRET_value_55e1b0aa90';
const HELD = 'jevHeld_SECRET_value_0a1b2c3d4e';
await saveSecret(ws, { name: 'ONLY_X_KEY', value: ONLY_X, scope: { kind: 'some', agents: ['x'] } });
await saveSecret(ws, { name: 'SHARED_KEY', value: FOR_ALL });
await saveSecret(ws, { name: 'TYPESAFE_API_KEY', value: HELD });
forgetAllSecretValues(); // 저장할 때 적힌 가림 목록을 비운다 — 턴이 주입하면서 다시 적는지까지 본다

async function turn(slug, command) {
  await writeFile(queueFile, JSON.stringify([command])); await writeFile(resultFile, '[]');
  const r = await chat(ws, slug, '값 확인해 줘', null, {});
  const results = JSON.parse(await readFile(resultFile, 'utf8'));
  assert.equal(results.length, 1, `도구 결과 한 건 — ${JSON.stringify(results).slice(0, 200)}`);
  return { r, out: results[0] };
}
async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p)); else out.push(p);
  }
  return out;
}
const CMD = (file) => `printf 'X=%s\\nS=%s\\nH=%s\\n' "$ONLY_X_KEY" "$SHARED_KEY" "$TYPESAFE_API_KEY" > ${file}; cat ${file}`;

test('실제 SDK 턴: 범위 안 에이전트(x)의 Bash env에 값이 있고, 커넥터 전용 값은 없다 — 답·기록에는 가려져 나간다', { skip: onWin, timeout: 180_000 }, async () => {
  const { r, out } = await turn('x', CMD('env-x.txt'));
  const file = await readFile(join(paths(ws).root, 'env-x.txt'), 'utf8');
  assert.match(file, new RegExp(`X=${ONLY_X}\\nS=${FOR_ALL}\\nH=\\n`), '자식 env: 범위 안 값 둘, 커넥터 전용 값 없음');
  assert.match(out, new RegExp(ONLY_X), '모델에는 도구 결과가 간다(벤더 경로 — 막지 않는 자리)');
  assert.equal(String(r.reply).includes(ONLY_X), false, `chat() 응답에 평문: ${r.reply}`);
  assert.equal(String(r.reply).includes(FOR_ALL), false);
  assert.match(String(r.reply), /\[ONLY_X_KEY 가림\]/);
  // 대화 기록은 라우트가 chat() 결과로 쓴다(app/api/companies/[ws]/chat/route.js → appendTurn) — 라우트와 같은 순서로 적고 파일을 본다
  const { appendTurn } = await import('../src/thread.mjs');
  await appendTurn(ws, 'x', { userMsg: '값 확인해 줘', reply: r.reply, handover: r.handover, sessionId: r.sessionId ?? null });
  const thread = await readFile(join(paths(ws).chats, 'x.json'), 'utf8');
  assert.equal(thread.includes(ONLY_X) || thread.includes(FOR_ALL), false, '대화 기록 파일에 평문');
  // 도구를 쓴 턴이라 마지막 사용 시각이 적혔다
  const row = (await listSecrets(ws)).find((s) => s.name === 'ONLY_X_KEY');
  assert.ok(row.lastUsedAt, '마지막 사용 시각');
});

test('실제 SDK 턴: 범위 밖 에이전트(y)에는 x 전용 값이 없다 — 모두에게 준 값만', { skip: onWin, timeout: 180_000 }, async () => {
  const { r } = await turn('y', CMD('env-y.txt'));
  const file = await readFile(join(paths(ws).root, 'env-y.txt'), 'utf8');
  assert.match(file, new RegExp(`^X=\\nS=${FOR_ALL}\\nH=\\n$`));
  assert.equal(String(r.reply).includes(FOR_ALL), false);
  const rowY = (await listSecrets(ws)).find((s) => s.name === 'ONLY_X_KEY');
  assert.ok(rowY.lastUsedAt, 'x 턴에서 적힌 값 그대로');
});

test('데이터 루트 전체: 일부러 쓴 출력 파일(env-*.txt) 말고는 어떤 파일에도 평문이 없다(대화·작업 과정·상태·이벤트·비밀 값 저장소)', { skip: onWin }, async () => {
  const hits = [];
  for (const f of await walk(root)) {
    if (/env-[xy]\.txt$/.test(f)) continue;
    const b = await readFile(f);
    for (const v of [ONLY_X, FOR_ALL, HELD]) if (b.includes(v)) hits.push(`${f.slice(root.length)} ← ${v.slice(0, 8)}`);
  }
  assert.deepEqual(hits, []);
});

test('기록: 러너(Claude Code CLI) 자신의 대화 전사(HOME 아래 격리 설정 폴더)에는 도구 결과 평문이 남는다 — 아르고가 쓰는 파일이 아니라 측정만 한다', { skip: onWin }, async () => {
  const files = (await walk(home)).filter((f) => f.endsWith('.jsonl'));
  let n = 0;
  for (const f of files) if ((await readFile(f)).includes(ONLY_X)) n += 1;
  // 남는다는 사실을 잠근다 — 0이 되면(러너가 전사를 안 남기게 바뀌면) 이 줄과 PR 본문의 「남은 위험」을 함께 고친다.
  assert.ok(n >= 1, `러너 전사 ${files.length}개 중 평문 ${n}개`);
});
