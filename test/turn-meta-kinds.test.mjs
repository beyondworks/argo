// 답 줄의 실행 정보(runner·model·usage·ms)와 작업 과정 요약의 종류별 수(kinds) — 유건 2026-12-08 「챗 UI를 이렇게 만들어 … 어려운거 아니잖아 Aimee 코드 가져다 쓰면 되는걸?」
// 화면(feat/aimee-look)은 이 필드가 있으면 답 아래 "DeepSeek/deepseek-v4-pro · 3초 · 보냄 1.2k · 받음 40"과 "명령 1개 · 파일 1개 읽음"을 그리고, 없으면 그 줄을 뺀다('N단계').
// 이 파일이 잠그는 것:
//  ① 실제 1:1 라우트 POST → 실제 Agent SDK 턴(엄격 가짜 딥시크 서버): 저장된 답 줄과 응답에 실제로 답한 러너·보낸 모델·토큰·시간
//     — 카드 러너가 연결 안 됨(대체 실행), 카드 모델이 목록 밖(기본 모델로 강등), 네이티브 엔진 옵트인 경우까지
//  ② 작업 과정 index의 kinds — 실제 턴(Read 도구 1회)과 옛 index 줄(kinds 없음) 호환
//  ③ 분류기 표 시험(Aimee toolKind와 같은 판정) + 성질 시험(시드 PRNG 800건): 합 = 단계 수, 0 키 없음, 던지지 않음
//  ④ runMetaFields 정리 규칙과 동기화 병합(mergeThread)이 새 필드를 보존하는지
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';
import { mkdtemp } from './helpers/tmp.mjs';

const home = await mkdtemp(join(tmpdir(), 'argo-turnmeta-home-'));
Object.assign(process.env, { ARGO_ROOT: await mkdtemp(join(tmpdir(), 'argo-turnmeta-')), HOME: home, USERPROFILE: home, ARGO_ENC_VAULT: '0', ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off' });
for (const k of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'KIMI_API_KEY', 'GLM_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k];
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
globalThis.__argoScheduler = true; globalThis.__argoGateway = true; // 라우트 임포트가 상주 데몬을 띄우지 않게

const T = await import('../src/turn-trace.mjs');
const { runMetaFields, loadThread } = await import('../src/thread.mjs');
const { usageInOut } = await import('../src/chat.mjs');
const { mergeThread } = await import('../src/sync.mjs');
const { createCompany, paths } = await import('../src/workspace.mjs');
const { saveRunnerCred } = await import('../src/runners/creds.mjs');
const { startStrictVendor } = await import('./helpers/strict-vendor.mjs');

const prng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/* ── ③ 분류기 ── */
test('분류기 표: Aimee toolKind와 같은 판정(SDK·네이티브·codex 이름)', () => {
  const cases = [
    [{ kind: 'think', name: '' }, 'think'],
    [{ kind: 'tool', name: 'Bash' }, 'command'],
    [{ kind: 'tool', name: 'Read' }, 'read'],
    [{ kind: 'tool', name: 'Glob' }, 'search'],
    [{ kind: 'tool', name: 'Grep' }, 'search'],
    [{ kind: 'tool', name: 'LS' }, 'search'],
    [{ kind: 'tool', name: 'WebFetch' }, 'web'],
    [{ kind: 'tool', name: 'WebSearch' }, 'web'],
    [{ kind: 'tool', name: 'Write' }, 'write'],
    [{ kind: 'tool', name: 'Edit' }, 'write'],
    [{ kind: 'tool', name: 'MultiEdit' }, 'write'],
    [{ kind: 'tool', name: 'NotebookEdit' }, 'write'],
    [{ kind: 'tool', name: 'memory_search' }, 'memory'],
    [{ kind: 'tool', name: 'mcp__aimee__memory_write' }, 'memory'],
    [{ kind: 'tool', name: 'mcp__crew__delegate' }, 'tool'],
    [{ kind: 'tool', name: 'mcp__crew__use_connector' }, 'tool'],
    [{ kind: 'tool', name: 'mcp__claude_ai_Notion__notion-search' }, 'tool'], // MCP는 이름에 search가 있어도 도구(Aimee contract mcp → tool)
    [{ kind: 'task', name: 'Task' }, 'tool'],
    [{ kind: 'task', name: 'Agent' }, 'tool'],
    [{ kind: 'task', name: 'TodoWrite' }, 'tool'],
    [{ kind: 'task', name: 'Claude Code' }, 'tool'], // 텍스트 모드 러너의 한 단계(chat.mjs traceRec.task)
    [{ kind: 'tool', name: 'goal_checkin' }, 'tool'],
    [{ kind: 'tool', name: 'browser_navigate' }, 'web'], // 네이티브 브라우저 도구 — Aimee 이름 정규식(browse)
    [{ kind: 'tool', name: 'browser_snapshot' }, 'web'],
    [{ kind: 'tool', name: 'computer_click' }, 'tool'],
    [{ kind: 'tool', name: 'shell' }, 'command'],
    [{ kind: 'tool', name: 'apply_patch' }, 'write'],
    [{ kind: 'tool', name: 'view_file' }, 'read'],
    [{ kind: 'tool', name: 'find_files' }, 'search'],
    [{ kind: 'tool', name: 'tool' }, 'tool'],
    [{}, 'tool'], [null, 'tool'], ['Bash', 'tool'], [{ kind: 'tool', name: 42 }, 'tool'],
  ];
  for (const [step, want] of cases) assert.equal(T.stepKind(step), want, JSON.stringify(step));
  // codex 항목 → 공통 이름(codexItemTool) → 종류: 러너가 달라도 같은 줄
  const viaCodex = (item) => { const t = T.codexItemTool(item); return T.stepKind({ kind: t.kind ?? 'tool', name: t.name }); };
  assert.equal(viaCodex({ type: 'command_execution', command: 'ls' }), 'command');
  assert.equal(viaCodex({ type: 'file_change', changes: [{ path: 'a.md', kind: 'add' }] }), 'write');
  assert.equal(viaCodex({ type: 'web_search', query: 'x' }), 'web');
  assert.equal(viaCodex({ type: 'mcp_tool_call', server: 's', tool: 't' }), 'tool');
  assert.equal(viaCodex({ type: 'todo_list', items: [] }), 'tool');
});

test('kindCounts: 0 키는 빼고, 빈 목록·배열이 아니면 null', () => {
  assert.deepEqual(T.kindCounts([{ kind: 'think' }, { kind: 'tool', name: 'Bash' }, { kind: 'tool', name: 'Bash' }, { kind: 'tool', name: 'Read' }]), { think: 1, command: 2, read: 1 });
  assert.equal(T.kindCounts([]), null);
  assert.equal(T.kindCounts(null), null);
  assert.equal(T.kindCounts({ length: 3 }), null);
});

test('성질 시험(시드 800건): 종류 합 = 단계 수, 0 키 없음, 아는 키만, 던지지 않음', () => {
  const seed = 20261208; const rnd = prng(seed);
  const NAMES = ['Bash', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Write', 'Edit', 'NotebookEdit', 'memory_get', 'mcp__crew__delegate', 'mcp__x__memory_put', 'Task', 'TodoWrite', 'browser_click', 'computer_key', 'weird', '', '__proto__', 'constructor', 'toString', 'mcp__', 'mcp____'];
  const junk = () => [null, undefined, 0, 'x', [], { kind: 'think' }, { kind: 7, name: {} }][Math.floor(rnd() * 7)];
  for (let i = 0; i < 800; i++) {
    const len = Math.floor(rnd() * 40);
    const steps = Array.from({ length: len }, () => {
      const r = rnd();
      if (r < 0.15) return { kind: 'think', name: '', result: 'x' };
      if (r < 0.25) return junk();
      if (r < 0.35) return { kind: 'task', name: NAMES[Math.floor(rnd() * NAMES.length)] };
      const nm = rnd() < 0.2 ? rnd().toString(36).slice(2) : NAMES[Math.floor(rnd() * NAMES.length)];
      return { kind: 'tool', name: nm };
    });
    let k;
    assert.doesNotThrow(() => { k = T.kindCounts(steps); }, `seed ${seed} #${i}`);
    if (!len) { assert.equal(k, null); continue; }
    const sum = Object.values(k).reduce((a, b) => a + b, 0);
    assert.equal(sum, len, `seed ${seed} #${i} 합 ${sum} ≠ ${len}`);
    for (const [key, v] of Object.entries(k)) {
      assert.ok(T.STEP_KINDS.includes(key), `모르는 키 ${key}`);
      assert.ok(Number.isInteger(v) && v > 0, `0 키 ${key}=${v}`);
    }
  }
});

/* ── ④ 정리 규칙·병합 ── */
test('runMetaFields: 이상한 값은 그 필드만 빼고, 없으면 빈 객체(옛 줄 모양 그대로)', () => {
  assert.deepEqual(runMetaFields(undefined), {});
  assert.deepEqual(runMetaFields({ runner: 'deepseek', model: 'deepseek-flash', usage: { in: 10, out: 2 }, ms: 1234.4 }), { runner: 'deepseek', model: 'deepseek-flash', usage: { in: 10, out: 2 }, ms: 1234 });
  assert.deepEqual(runMetaFields({ runner: '', model: '  ', usage: { in: 0, out: 0 }, ms: -1 }), {});
  assert.deepEqual(runMetaFields({ runner: 'codex', usage: { in: 'a', out: 1 }, ms: NaN }), { runner: 'codex' });
  assert.deepEqual(runMetaFields({ runner: 'x'.repeat(201) }), {});
  assert.deepEqual(usageInOut({ input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 7 }), { in: 125, out: 7 });
  assert.equal(usageInOut({ input_tokens: 0, output_tokens: 0 }), null);
  assert.equal(usageInOut(null), null);
});

test('동기화 병합: 새 필드가 붙은 답 줄은 양쪽 어디서 와도 그대로, 옛 줄과 섞여도 개수 그대로', () => {
  const crewNew = { who: 'crew', text: '답', ts: 2, runner: 'deepseek', model: 'deepseek-flash', usage: { in: 3, out: 1 }, ms: 900 };
  const L = { messages: [{ who: 'user', text: '질문', ts: 1 }, crewNew] };
  const R = { messages: [{ who: 'user', text: '질문', ts: 1 }, { who: 'crew', text: '옛 답', ts: 0.5 }] };
  for (const prefer of ['local', 'remote']) {
    const m = JSON.parse(mergeThread(Buffer.from(JSON.stringify(L)), Buffer.from(JSON.stringify(R)), prefer).toString());
    assert.equal(m.messages.length, 3);
    assert.deepEqual(m.messages.find((x) => x.text === '답'), crewNew);
  }
});

/* ── ①② 실제 라우트 + Agent SDK 턴 ── */
const READ_FILE = 'vault/notes/meta.md';
const v = await startStrictVendor({
  vendor: 'deepseek',
  sse: true, // Agent SDK는 스트리밍으로 묻는다 — JSON 답이면 비스트리밍으로 다시 물어 토큰 수가 0으로 남는다(실측)
  reply: (body, n) => {
    const hasResult = (body.messages ?? []).some((m) => Array.isArray(m.content) && m.content.some((c) => c?.type === 'tool_result'));
    const wantsRead = JSON.stringify(body.messages ?? '').includes('READ-ME') && (body.tools ?? []).some((t) => t.name === 'Read');
    const base = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model, usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 7 } };
    if (wantsRead && !hasResult) return { ...base, content: [{ type: 'tool_use', id: `tu_${n}`, name: 'Read', input: { file_path: join(paths('tm-co').root, READ_FILE) } }], stop_reason: 'tool_use' };
    return { ...base, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' };
  },
});
process.env.DEEPSEEK_BASE_URL = v.base;
after(async () => { delete process.env.DEEPSEEK_BASE_URL; await v.close(); });
const ws = 'tm-co';
await createCompany(ws, '메타 회사', '사장', null, 'ko');
await saveRunnerCred(ws, 'deepseek', 'apikey', 'sk-ds-test'); // 가짜 — 요청은 로컬 가짜 서버로만. 연결된 러너는 딥시크 하나
await mkdir(paths(ws).agents, { recursive: true });
await mkdir(join(paths(ws).root, 'vault', 'notes'), { recursive: true });
await writeFile(join(paths(ws).root, READ_FILE), '메타 노트\n');
const card = (slug, fm) => writeFile(join(paths(ws).agents, `${slug}.md`), `---\nname: ${slug}\nrole: 검증\n${fm}---\n# ${slug}\n검증 크루.\n`);
await card('pro', 'runner: deepseek\nmodel: deepseek-v4-pro\n');
await card('fb', 'runner: kimi\nmodel: kimi-k3\n'); // 카드 러너(kimi)는 연결 안 됨 → 딥시크로 대체
await card('bad', 'runner: deepseek\nmodel: deepseek-nope\n'); // 목록 밖 모델 → 러너 기본(deepseek-flash)으로
await card('nat', 'runner: deepseek\n');
const route = await import('../app/api/companies/[ws]/chat/route.js');
const post = async (slug, message) => {
  const res = await route.POST(new Request('http://127.0.0.1/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, message }) }), { params: Promise.resolve({ ws }) });
  return { status: res.status, body: await res.json() };
};
const lastCrew = async (slug) => (await loadThread(ws, slug)).messages.filter((m) => m.who === 'crew').at(-1);
const sentModels = (from) => [...new Set(v.calls.slice(from).filter((c) => c.url.split('?')[0] === '/v1/messages').map((c) => c.body.model))];
const checkMeta = (obj, { runner, model, calls = 1 }, where) => {
  assert.equal(obj.runner, runner, `${where} runner`);
  assert.equal(obj.model, model, `${where} model`);
  assert.ok(Number.isInteger(obj.ms) && obj.ms > 0, `${where} ms=${obj.ms}`);
  assert.deepEqual(obj.usage, { in: 120 * calls, out: 7 * calls }, `${where} usage (가짜 서버: 호출당 보냄 120 = 입력 100 + 캐시 읽기 20, 받음 7 — 벤더 호출 ${calls}번)`);
};

test('실제 SDK 턴(라우트 POST): 카드 러너·모델 그대로 — 답 줄과 응답에 deepseek / deepseek-v4-pro / 토큰 / 시간', async () => {
  const from = v.calls.length;
  const r = await post('pro', '안녕');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.reply, 'ok');
  assert.deepEqual(sentModels(from), ['deepseek-v4-pro'], '실제로 보낸 모델');
  checkMeta(r.body, { runner: 'deepseek', model: 'deepseek-v4-pro' }, '응답');
  const m = await lastCrew('pro');
  checkMeta(m, { runner: 'deepseek', model: 'deepseek-v4-pro' }, '답 줄');
  assert.deepEqual({ runner: m.runner, model: m.model, usage: m.usage, ms: m.ms }, { runner: r.body.runner, model: r.body.model, usage: r.body.usage, ms: r.body.ms }, '응답 = 저장값');
});

test('실제 SDK 턴: 카드 러너(kimi)가 연결 안 됨 → 대체로 답한 deepseek와 그 기본 모델이 기록된다(fellBack과 함께)', async () => {
  const from = v.calls.length;
  const r = await post('fb', '안녕');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fellBack?.to, 'deepseek');
  assert.deepEqual(sentModels(from), ['deepseek-flash']);
  checkMeta(r.body, { runner: 'deepseek', model: 'deepseek-flash' }, '응답');
  checkMeta(await lastCrew('fb'), { runner: 'deepseek', model: 'deepseek-flash' }, '답 줄');
});

test('실제 SDK 턴: 목록 밖 카드 모델 → 실제로 보낸 기본 모델(deepseek-flash)이 기록된다(modelFallback과 함께)', async () => {
  const from = v.calls.length;
  const r = await post('bad', '안녕');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.modelFallback, { wanted: 'deepseek-nope', runner: 'deepseek' });
  assert.deepEqual(sentModels(from), ['deepseek-flash']);
  checkMeta(r.body, { runner: 'deepseek', model: 'deepseek-flash' }, '응답');
  const m = await lastCrew('bad');
  checkMeta(m, { runner: 'deepseek', model: 'deepseek-flash' }, '답 줄');
  assert.deepEqual(m.modelFallback, { wanted: 'deepseek-nope', runner: 'deepseek' });
});

test('실제 SDK 턴 + 도구 1회: traces 요약에 kinds { read: 1 }, 옛 index 줄(kinds 없음)은 { n, ms, ok }만', async () => {
  const r = await post('pro', 'READ-ME 노트를 읽어 줘');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.traceId, '작업 과정 기록이 저장됐다');
  checkMeta(r.body, { runner: 'deepseek', model: 'deepseek-v4-pro', calls: 2 }, '도구 턴 응답'); // 도구 부름 + 도구 결과 뒤 답 = 벤더 호출 2번의 합
  const sum = r.body.traces[r.body.traceId];
  assert.equal(sum.n, 1, JSON.stringify(sum));
  assert.deepEqual(sum.kinds, { read: 1 });
  // GET도 같은 요약
  const g = await (await route.GET(new Request(`http://127.0.0.1/c?slug=pro`), { params: Promise.resolve({ ws }) })).json();
  assert.deepEqual(g.traces[r.body.traceId].kinds, { read: 1 });
  // 옛 index 줄: kinds 키를 지우고 다시 읽는다 — 요약에 kinds가 없다(화면은 'N단계')
  const idxFile = join(paths(ws).root, T.TRACE_DIR, 'pro', 'index.json');
  const idx = JSON.parse(await readFile(idxFile, 'utf8'));
  delete idx.items[r.body.traceId].kinds;
  idx.items[r.body.traceId].kinds_bad = 1;
  await writeFile(idxFile, JSON.stringify(idx));
  await new Promise((res) => setTimeout(res, 20)); // mtime 캐시가 바뀐 파일을 보게
  const old = await T.traceSummaries(ws, 'pro', [r.body.traceId]);
  assert.deepEqual(Object.keys(old[r.body.traceId]).sort(), ['ms', 'n', 'ok']);
});

test('네이티브 엔진(옵트인 deepseek): 답 줄에 deepseek / 기본 모델 / 누적 토큰', async () => {
  process.env.ARGO_NATIVE_RUNNERS = 'deepseek';
  try {
    const from = v.calls.length;
    const r = await post('nat', '안녕');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(sentModels(from), ['deepseek-flash']);
    checkMeta(r.body, { runner: 'deepseek', model: 'deepseek-flash' }, '응답');
    checkMeta(await lastCrew('nat'), { runner: 'deepseek', model: 'deepseek-flash' }, '답 줄');
  } finally { process.env.ARGO_NATIVE_RUNNERS = 'off'; }
});
