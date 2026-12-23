// codex 계약 검사 — scripts/runner-contract-probe.mjs(핀 승격 관문)와 앱 안의 개별 업데이트(tool-update.mjs)가 같은 검사를 쓴다.
// 검증 계약면과 이유는 그 스크립트 머리 주석. 실자격을 쓰지 않는다(가짜 auth.json + 로컬 가짜 모델).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { scrubServerSecrets } from './shared.mjs';
import { PEER_GUARD_EXEMPT } from '../agent-peer.mjs';

const execP = promisify(execFile);
const REQUEST_MS = 30_000; // app-server 요청 하나의 상한 — 없으면 응답 없는 새 버전에서 검사가 끝나지 않아 업데이트·되돌리기가 앱을 다시 켤 때까지 잠긴다(검수 2026-12-22)

/* ── C1·C2: 실행 표면 ── */
async function probeExecSurface(BIN, check) {
  const v = await execP(BIN, ['--version'], { timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true }).then((r) => r.stdout.trim(), () => '');
  check('C1 version-boot', !!v, v || '바이너리가 부팅하지 않음');
  const help = await execP(BIN, ['exec', '--help'], { timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true }).then((r) => `${r.stdout}\n${r.stderr}`, () => '');
  check('C2 exec-sandbox-flag', /danger-full-access/.test(help), 'externalExec의 --sandbox 값');
  check('C2 exec-json-flag', /--json/.test(help), '작업 과정 단계의 이벤트 출력');
  check('C2 exec-output-flag', /--output-last-message/.test(help), 'externalExec의 응답 회수 경로');
}

/* ── C3: app-server 스키마 계약면 ── */
async function probeSchema(BIN, check, tmp) {
  const out = join(tmp, 'schema');
  const ok = await execP(BIN, ['app-server', 'generate-json-schema', '--out', out], { timeout: 60_000, killSignal: 'SIGKILL', windowsHide: true }).then(() => true, () => false);
  if (!ok) { check('C3 schema-generate', false, 'generate-json-schema 실패'); return; }
  check('C3 schema-generate', true);
  // 메서드·enum 정의는 번들 하나가 아니라 파일들에 나뉘어 있다(ServerRequest.json 등) — 전체를 이어 본다
  let bundle = '';
  for (const n of await readdir(out).catch(() => [])) {
    if (n.endsWith('.json')) bundle += await readFile(join(out, n), 'utf8').catch(() => '');
  }
  for (const m of ['initialize', 'thread/start', 'turn/start', 'thread/resume', 'turn/interrupt',
    'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'account/rateLimits/read']) {
    check(`C3 method:${m}`, bundle.includes(`"${m}"`));
  }
  // 승인 응답 enum — 우리 게이트가 보낼 값. 이름이 바뀌면(denied→decline 같은) 게이트가 무언 fail-closed로만 남는다.
  for (const d of ['accept', 'acceptForSession', 'decline']) check(`C3 decision:${d}`, bundle.includes(`"${d}"`));
}

/* ── C4: 승인 왕복(오프라인 — 목 Responses 모델) ── */
function startMockModel(cmdLine) {
  let calls = 0;
  const sse = (res, type, obj) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`);
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      calls += 1;
      let parsed = null; try { parsed = JSON.parse(body); } catch { /* 무시 */ }
      const first = !(parsed?.input ?? []).some((it) => it?.type === 'function_call_output');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const rid = `resp_${calls}`;
      sse(res, 'response.created', { response: { id: rid } });
      const item = first
        ? { type: 'function_call', id: `fc_${calls}`, call_id: `call_${calls}`, name: 'exec_command', arguments: JSON.stringify({ cmd: cmdLine }) }
        : { type: 'message', id: `msg_${calls}`, role: 'assistant', content: [{ type: 'output_text', text: 'PROBE-DONE' }] };
      sse(res, 'response.output_item.added', { output_index: 0, item });
      sse(res, 'response.output_item.done', { output_index: 0, item });
      sse(res, 'response.completed', { response: { id: rid, output: [item], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } });
      res.end();
    });
  });
  srv[PEER_GUARD_EXEMPT] = true; // 검사받는 CLI(이 서버의 자손)가 부르는 가짜 모델 — 회사 데이터가 없는 서버라 에이전트 판정에서 뺀다(안 빼면 앱 안에서만 검사가 전부 실패)
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, port: srv.address().port })));
}

async function approvalRoundTrip(BIN, tmp, decision, requestMs) {
  const home = join(tmp, `home-${decision}`);
  const work = join(tmp, `work-${decision}`);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(work, { recursive: true });
  // 실자격 불요 — 목 프로바이더는 인증을 검사하지 않는다. 가짜 auth로 실자격 미접촉을 보장한다.
  await writeFile(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'probe-fake', tokens: null }), { mode: 0o600 });
  const { srv, port } = await startMockModel(process.platform === 'win32' ? 'New-Item -ItemType File -Force APPROVAL-PROBE.txt' : 'touch APPROVAL-PROBE.txt');
  await writeFile(join(home, 'config.toml'), `[model_providers.argomock]\nname = "argomock"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\n`);
  const child = spawn(BIN, ['app-server'], { env: { ...scrubServerSecrets(process.env, 'codex'), CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.on('error', () => {}); child.stdin.on('error', () => {}); // 앱 안에서도 돈다 — 죽은 자식의 파이프 오류가 서버를 끄지 않게
  child.on('exit', () => { for (const p of pending.values()) p.rej(new Error('codex app-server exited')); pending.clear(); state.exited = true; });
  let nextId = 1;
  const pending = new Map();
  const state = { approvals: 0, done: false, reply: '' };
  const send = (method, params) => new Promise((res, rej) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); rej(new Error(`codex app-server가 ${method}에 응답하지 않습니다`)); }, requestMs);
    pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
      } else if (m.id !== undefined && m.method) {
        // 서버→클라 요청: 승인이면 지정 결정, 그 외는 빈 수락
        if (/approval/i.test(m.method)) state.approvals += 1;
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: /approval/i.test(m.method) ? { decision } : {} }) + '\n');
      } else if (m.method === 'item/completed' && m.params?.item?.type === 'agentMessage') {
        state.reply = String(m.params.item.text ?? '');
      } else if (m.method === 'turn/completed') state.done = true;
    }
  });
  try {
    await send('initialize', { clientInfo: { name: 'argo-contract-probe', title: 'Argo Probe', version: '0.0.1' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
    const th = await send('thread/start', { cwd: work, approvalPolicy: 'untrusted', sandbox: 'read-only', modelProvider: 'argomock', model: 'probe-1' });
    await send('turn/start', { threadId: th.thread?.id, input: [{ type: 'text', text: 'run the task' }] });
    const t0 = Date.now();
    while (!state.done && !state.exited && Date.now() - t0 < 90_000) await new Promise((r) => setTimeout(r, 250));
  } finally {
    child.kill('SIGKILL'); // 멈춘 프로세스는 일반 종료 신호를 무시할 수 있다
    srv.close();
  }
  const files = await readdir(work).catch(() => []);
  return { ...state, fileCreated: files.includes('APPROVAL-PROBE.txt') };
}

async function probeApproval(BIN, check, tmp, requestMs) {
  const dec = await approvalRoundTrip(BIN, tmp, 'decline', requestMs);
  check('C4 approval-request-arrives', dec.approvals === 1, `승인 요청 ${dec.approvals}건`);
  check('C4 decline-blocks-exec', dec.done && !dec.fileCreated, dec.done ? '' : '턴 미완주');
  check('C4 decline-turn-completes', dec.done && dec.reply === 'PROBE-DONE', '거부 후에도 턴이 정상 종료(모델에 결과 전달)');
  const acc = await approvalRoundTrip(BIN, tmp, 'accept', requestMs);
  check('C4 accept-executes', acc.done && acc.fileCreated, 'accept가 실제 실행(승인=샌드박스 승격)');
}

/** 계약 검사 전부 실행 — 반환 { ok, results:[{ id, ok, detail }] }. 던지지 않는다(예외는 실패 한 줄). onCheck = 진행 출력(스크립트용). */
export async function runCodexContract(bin, { onCheck = null, requestMs = REQUEST_MS } = {}) {
  const results = [];
  const check = (id, ok, detail = '') => { results.push({ id, ok: !!ok, detail }); onCheck?.(id, !!ok, detail); };
  const tmp = await mkdtemp(join(tmpdir(), 'argo-runner-probe-'));
  try {
    await probeExecSurface(bin, check);
    if (results.every((r) => r.ok)) { // 부팅 실패면 이후 검사는 소음 — 조기 종료
      await probeSchema(bin, check, tmp);
      await probeApproval(bin, check, tmp, requestMs);
    }
  } catch (e) {
    check('contract-run', false, String(e?.message ?? e).slice(0, 200));
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
  return { ok: results.length > 0 && results.every((r) => r.ok), results };
}
