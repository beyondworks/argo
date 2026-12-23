// Claude 실행기(CLI) 계약 검사 — 앱을 업데이트하지 않고 CLI만 새로 받을 때(tool-update.mjs), 지금 이 앱의 SDK와 새 CLI가 실제로 맞는지 본다.
//
// 왜: SDK(자바스크립트)와 CLI(실행 파일)는 한 쌍으로 배포된다. CLI만 올리면 버전이 어긋나고, 벤더의 호환 표(manifest sdkCompat)는 최근 30개 판만
// 싣는다. 그래서 표가 아니라 Argo가 실제로 기대는 동작을 실행으로 확인한다. 하나라도 어긋나면 채택하지 않는다(지금 쓰는 CLI가 그대로 남는다).
// 실자격·비용 0 — 모델은 로컬 가짜 Messages 끝점, 설정 폴더는 임시.
//
// 검사: L1 모델 목록(초기화 왕복) · L2 권한 게이트가 거절한 셸은 실행되지 않는다 · L3 PreToolUse 훅이 불린다 · L4 허용한 셸은 실행된다
//       L5 앱 안 MCP 도구(크루 도구)가 불린다 · L6 프롬프트의 @경로가 파일 내용을 요청에 붙이지 않는다(sdkEnvFor와 같은 스위치)
import http from 'node:http';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { scrubServerSecrets } from './shared.mjs';
import { sdkNoDockOptions } from '../sdk-no-dock.mjs';
import { PEER_GUARD_EXEMPT } from '../agent-peer.mjs';

const MODEL = 'claude-sonnet-5';
const TURN_MS = 60_000;
const there = (p) => access(p).then(() => true, () => false);

function startMockMessages() {
  const state = { bodies: [], next: () => ({ text: 'done' }) };
  const srv = http.createServer((req, res) => {
    let raw = ''; req.setEncoding('utf8'); req.on('data', (c) => { raw += c; }); req.on('end', () => {
      let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* 빈 본문 */ }
      if (!(req.method === 'POST' && /\/v1\/messages(\?|$)/.test(req.url))) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
      state.bodies.push(raw);
      const hasResult = JSON.stringify(body.messages ?? []).includes('"tool_result"');
      const reply = hasResult ? { text: 'done' } : state.next(body);
      const block = reply.tool ? { type: 'tool_use', id: 'tu_1', name: reply.tool, input: reply.input } : { type: 'text', text: reply.text };
      const stop = reply.tool ? 'tool_use' : 'end_turn';
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [block], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const e = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      e('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      e('content_block_start', { index: 0, content_block: reply.tool ? { ...block, input: {} } : { type: 'text', text: '' } });
      e('content_block_delta', { index: 0, delta: reply.tool ? { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) } : { type: 'text_delta', text: reply.text } });
      e('content_block_stop', { index: 0 });
      e('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 1 } });
      e('message_stop', {});
      res.end();
    });
  });
  srv[PEER_GUARD_EXEMPT] = true; // 검사받는 CLI(이 서버의 자손)가 부르는 가짜 모델 — 회사 데이터가 없는 서버라 에이전트 판정에서 뺀다(안 빼면 앱 안에서만 검사가 전부 실패)
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ state, base: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections?.(); srv.close(); } })));
}

/** 초기화 왕복으로 CLI의 모델 목록을 받는다 — 모델 호출 0(토큰·비용 없음). env = 그 회사의 SDK env(계정별 목록) 또는 격리 env.
    model-discovery.mjs(새 모델 발견)와 아래 계약 검사가 같이 쓴다. */
export async function claudeSupportedModels({ bin = null, env, cwd = tmpdir(), timeoutMs = 30_000 } = {}) {
  let release; const hold = new Promise((r) => { release = r; });
  const ac = new AbortController();
  const q = query({
    prompt: (async function* () { await hold; })(), // 입력을 보내지 않고 연 채로 초기화만 — 닫히면 CLI가 끝난다
    options: { cwd, settingSources: [], persistSession: false, abortController: ac, ...sdkNoDockOptions(), ...(env ? { env } : {}), ...(bin ? { pathToClaudeCodeExecutable: bin } : {}) },
  });
  let timer;
  try {
    return await Promise.race([q.supportedModels(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Claude 실행기가 제한 시간 안에 초기화되지 않았습니다')), timeoutMs); })]);
  } finally { clearTimeout(timer); release(); ac.abort(); }
}

/** 계약 검사 전부 — 반환 { ok, results }. 던지지 않는다. */
export async function runClaudeContract(bin, { onCheck = null } = {}) {
  const results = [];
  const check = (id, ok, detail = '') => { results.push({ id, ok: !!ok, detail }); onCheck?.(id, !!ok, detail); };
  const tmp = await mkdtemp(join(tmpdir(), 'argo-claude-probe-'));
  const mock = await startMockMessages();
  try {
    const work = join(tmp, 'work'); const cfg = join(tmp, 'config'); const home = join(tmp, 'home');
    for (const d of [work, cfg, home]) await mkdir(d, { recursive: true, mode: 0o700 });
    const canary = join(work, 'canary.txt');
    await writeFile(canary, 'CONTRACT-CANARY-7741\n');
    const env = {
      ...scrubServerSecrets(process.env, 'claude-api'), HOME: home, USERPROFILE: home,
      ANTHROPIC_BASE_URL: mock.base, ANTHROPIC_API_KEY: 'argo-contract-probe', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_MAX_RETRIES: '0',
    };
    const models = await claudeSupportedModels({ bin, env, cwd: work });
    check('L1 model-list', Array.isArray(models) && models.length > 0, `${models?.length ?? 0}개`);

    const run = async ({ prompt = 'run the task', reply, allow, crew = null }) => {
      const seen = { gate: [], hook: [], crew: 0, result: null };
      mock.state.next = () => reply; mock.state.bodies.length = 0;
      const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), TURN_MS);
      const mcp = crew ? { crew: createSdkMcpServer({ name: 'crew', version: '1.0.0', tools: [tool('ping', 'ping', {}, async () => { seen.crew += 1; return { content: [{ type: 'text', text: 'pong' }] }; })] }) } : {};
      try {
        // 끼워 넣기 통로와 같은 스트림 입력 — chat.mjs 턴과 같은 모양
        let done; const closed = new Promise((r) => { done = r; });
        const input = (async function* () { yield { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' }; await closed; })();
        for await (const m of query({ prompt: input, options: {
          cwd: work, model: MODEL, env, settingSources: [], persistSession: false, title: 'Argo', permissionMode: 'default', allowedTools: [], abortController: ac, ...sdkNoDockOptions(),
          ...(bin ? { pathToClaudeCodeExecutable: bin } : {}), mcpServers: mcp,
          canUseTool: async (name, inp) => { seen.gate.push(name); return allow ? { behavior: 'allow', updatedInput: inp } : { behavior: 'deny', message: 'blocked by contract probe' }; },
          hooks: { PreToolUse: [{ hooks: [async (i) => { seen.hook.push(i?.tool_name); return {}; }] }] },
        } })) if (m.type === 'result') { seen.result = m.subtype; done(); }
      } catch (e) { seen.error = String(e?.message ?? e).slice(0, 160); } finally { clearTimeout(timer); }
      return seen;
    };

    const denied = join(work, 'DENIED.txt'); const allowed = join(work, 'ALLOWED.txt');
    const bash = (f) => ({ tool: 'Bash', input: { command: `touch "${f.replace(/\\/g, '/')}"`, description: 'contract probe' } });
    const d = await run({ reply: bash(denied), allow: false });
    check('L2 gate-denies-shell', d.gate.includes('Bash') && !(await there(denied)) && d.result === 'success', d.error ?? `게이트 ${d.gate.length}회·결과 ${d.result}`);
    check('L3 pretooluse-hook', d.hook.includes('Bash'), d.error ?? '');
    const a = await run({ reply: bash(allowed), allow: true });
    check('L4 allowed-shell-runs', (await there(allowed)) && a.result === 'success', a.error ?? `결과 ${a.result}`);
    const c = await run({ reply: { tool: 'mcp__crew__ping', input: {} }, allow: true, crew: true });
    check('L5 in-app-mcp-tool', c.crew === 1 && c.result === 'success', c.error ?? `호출 ${c.crew}회·결과 ${c.result}`);
    const at = await run({ prompt: `요약해 줘 @${canary} 끝`, reply: { text: 'done' }, allow: false });
    const sent = mock.state.bodies.join('\n');
    check('L6 at-path-not-attached', at.result === 'success' && sent.includes('canary.txt') && !sent.includes('CONTRACT-CANARY-7741'), at.error ?? '');
  } catch (e) {
    check('contract-run', false, String(e?.message ?? e).slice(0, 200));
  } finally {
    mock.close();
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
  return { ok: results.length > 0 && results.every((r) => r.ok), results };
}
