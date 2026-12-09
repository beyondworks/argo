// 홈 모듈 「할 일」·「대기 작업」 API — 유건 2026-12-08 「모듈에 '대기 작업', '할 일' 추가.」
// 실제 라우트(app/api/companies/[ws]/todos/route.js)의 GET·POST를 부른다. 경우 표(PR 본문)의 칸마다 시험 이름이 하나씩 있다.
//  ① 추가·끝냄·되돌림·지움(표시)·되살림  ② 검사 오류(400 + errorCode)  ③ 모르는 id(404)  ④ 상한
//  ⑤ 동시 추가(한 프로세스 Promise.all·두 프로세스)  ⑥ 상태 그대로인 동작은 쓰지 않음  ⑦ 손상 파일  ⑧ CSRF
//  ⑨ 성질 시험 — 시드 고정 무작위 동작 열 600개(동시 묶음 포함)를 참조 모델과 대조
//  ⑩ 두 기기 병합(mergeTodos) — 합집합·항목별 LWW·교환·멱등(무작위 600쌍)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { register } from 'node:module';
import { mkdtemp } from './helpers/tmp.mjs';

const ROOT = await mkdtemp(join(tmpdir(), 'argo-todos-'));
process.env.ARGO_ROOT = ROOT;
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; // 인증 off — 로컬 1인 모드로 가드를 지난다
delete process.env.ARGO_TENANT_OWNER;
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
const route = await import('../app/api/companies/[ws]/todos/route.js');
const { paths } = await import('../src/workspace.mjs');
const T = await import('../src/todos.mjs');
const { isFileLockedRel, EXCLUDE, isTodosRel } = await import('../src/sync.mjs');

async function seed(ws, { agents = ['alpha'] } = {}) {
  const p = paths(ws);
  await mkdir(p.agents, { recursive: true });
  await writeFile(p.company, JSON.stringify({ name: ws, lang: 'ko' }));
  for (const a of agents) await writeFile(join(p.agents, `${a}.md`), `---\nname: ${a}\nrole: 검증\n---\n`);
}
const P = (ws) => ({ params: Promise.resolve({ ws }) });
async function post(ws, body, headers = {}) {
  const res = await route.POST(new Request('http://127.0.0.1/x', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }), P(ws));
  return { status: res.status, body: await res.json() };
}
async function get(ws, qs = '') {
  const res = await route.GET(new Request(`http://127.0.0.1/x${qs}`), P(ws));
  return { status: res.status, body: await res.json() };
}
const fileOf = (ws) => T.todosFile(ws);
const rawItems = async (ws) => JSON.parse(await readFile(fileOf(ws), 'utf8')).items;

// ── ① 기본 흐름 ─────────────────────────────────────────────────────────
test('추가 — todo(기한)·queue(대상 에이전트)가 약속한 모양으로 돌아오고 GET에 보인다', async () => {
  const ws = 'td-add'; await seed(ws);
  const a = await post(ws, { op: 'add', kind: 'todo', text: '  견적서 보내기  ', due: '2026-12-31' });
  assert.equal(a.status, 200); assert.equal(a.body.ok, true);
  const it = a.body.item;
  assert.match(it.id, /^td_[a-z0-9]{20}$/);
  assert.deepEqual({ kind: it.kind, text: it.text, done: it.done, due: it.due }, { kind: 'todo', text: '견적서 보내기', done: false, due: '2026-12-31' }, '글은 앞뒤 공백을 자른다');
  assert.ok(Number.isFinite(it.createdAt)); assert.equal('doneAt' in it, false); assert.equal('slug' in it, false); assert.equal('updatedAt' in it, false, '병합용 내부 값은 내리지 않는다');
  const q = await post(ws, { op: 'add', kind: 'queue', text: '시장 조사', slug: 'alpha' });
  assert.equal(q.status, 200); assert.equal(q.body.item.slug, 'alpha'); assert.equal('due' in q.body.item, false);
  const q2 = await post(ws, { op: 'add', kind: 'queue', text: '대상 없음', slug: '' });
  assert.equal(q2.status, 200); assert.equal('slug' in q2.body.item, false, '빈 slug는 없음과 같다');
  const g = await get(ws);
  assert.equal(g.status, 200);
  assert.deepEqual(g.body.items.map((x) => x.text), ['견적서 보내기', '시장 조사', '대상 없음']);
  assert.deepEqual(g.body.items[0], it);
});

test('끝냄·되돌림 — done:true는 doneAt을 달고 done:false는 지운다, 끝낸 항목은 목록에 남는다', async () => {
  const ws = 'td-done'; await seed(ws);
  const { body: { item } } = await post(ws, { op: 'add', kind: 'todo', text: 'a' });
  const d = await post(ws, { op: 'done', id: item.id, done: true });
  assert.equal(d.status, 200); assert.equal(d.body.item.done, true); assert.ok(d.body.item.doneAt >= item.createdAt);
  assert.equal((await get(ws)).body.items.length, 1, '끝낸 항목도 GET에 남는다(화면 「끝낸 항목 N개 보기」)');
  const u = await post(ws, { op: 'done', id: item.id, done: false });
  assert.equal(u.status, 200); assert.equal(u.body.item.done, false); assert.equal('doneAt' in u.body.item, false);
  assert.equal('doneAt' in (await rawItems(ws))[0], false, '파일에서도 doneAt이 빠진다');
});

test('지움(표시)·되살림 — GET 기본에서 빠지고 ?removed=1에 보이며, restore로 그대로 돌아온다', async () => {
  const ws = 'td-remove'; await seed(ws);
  const { body: { item } } = await post(ws, { op: 'add', kind: 'queue', text: '나중에', slug: 'alpha', due: '2027-01-02' });
  await post(ws, { op: 'done', id: item.id, done: true });
  const r = await post(ws, { op: 'remove', id: item.id });
  assert.equal(r.status, 200); assert.ok(r.body.item.removedAt);
  assert.deepEqual((await get(ws)).body.items, []);
  const gone = await get(ws, '?removed=1');
  assert.equal(gone.body.items.length, 1); assert.equal(gone.body.items[0].id, item.id); assert.ok(gone.body.items[0].removedAt);
  assert.equal((await rawItems(ws)).length, 1, '파일에는 남아 있다(영구 삭제 아님)');
  const back = await post(ws, { op: 'restore', id: item.id });
  assert.equal(back.status, 200); assert.equal('removedAt' in back.body.item, false);
  const live = (await get(ws)).body.items;
  assert.equal(live.length, 1);
  assert.deepEqual({ ...live[0], doneAt: 0 }, { id: item.id, kind: 'queue', text: '나중에', done: true, doneAt: 0, due: '2027-01-02', slug: 'alpha', createdAt: item.createdAt }, '되살린 항목은 지우기 전 그대로(끝냄 상태 포함)');
  assert.deepEqual((await get(ws, '?removed=1')).body.items, []);
});

// ── ② 검사 오류 ─────────────────────────────────────────────────────────
test('검사 — 형식이 틀린 요청은 400 + errorCode + 사람 문구, 파일을 만들거나 바꾸지 않는다', async () => {
  const ws = 'td-bad'; await seed(ws);
  const cases = [
    ['모르는 op', { op: 'update' }, 'todo_op_invalid'],
    ['op 없음', { kind: 'todo', text: 'a' }, 'todo_op_invalid'],
    ['배열 본문', [], 'todo_op_invalid'],
    ['null 본문', null, 'todo_op_invalid'],
    ['종류 밖', { op: 'add', kind: 'note', text: 'a' }, 'todo_kind_invalid'],
    ['종류 없음', { op: 'add', text: 'a' }, 'todo_kind_invalid'],
    ['글 공백만', { op: 'add', kind: 'todo', text: ' \n\t ' }, 'todo_text_invalid'],
    ['글 없음', { op: 'add', kind: 'todo' }, 'todo_text_invalid'],
    ['글 숫자', { op: 'add', kind: 'todo', text: 5 }, 'todo_text_invalid'],
    ['글 501자', { op: 'add', kind: 'todo', text: 'a'.repeat(501) }, 'todo_text_invalid'],
    ['기한 없는 날', { op: 'add', kind: 'todo', text: 'a', due: '2026-02-30' }, 'todo_due_invalid'],
    ['기한 13월', { op: 'add', kind: 'todo', text: 'a', due: '2026-13-01' }, 'todo_due_invalid'],
    ['기한 한 자리', { op: 'add', kind: 'todo', text: 'a', due: '2026-1-1' }, 'todo_due_invalid'],
    ['기한 시각 포함', { op: 'add', kind: 'todo', text: 'a', due: '2026-12-01T00:00:00Z' }, 'todo_due_invalid'],
    ['기한 숫자', { op: 'add', kind: 'todo', text: 'a', due: 20261201 }, 'todo_due_invalid'],
    ['없는 에이전트', { op: 'add', kind: 'queue', text: 'a', slug: 'ghost' }, 'todo_agent_not_found'],
    ['경로 탈출 slug', { op: 'add', kind: 'queue', text: 'a', slug: '../company' }, 'todo_agent_not_found'],
    ['slug 숫자', { op: 'add', kind: 'queue', text: 'a', slug: 7 }, 'todo_agent_not_found'],
    ['done 문자열', { op: 'done', id: 'td_x', done: 'true' }, 'todo_bad_request'],
    ['done 없음', { op: 'done', id: 'td_x' }, 'todo_bad_request'],
  ];
  for (const [name, body, code] of cases) {
    const r = await post(ws, body);
    assert.equal(r.status, 400, name);
    assert.equal(r.body.errorCode, code, name);
    assert.ok(typeof r.body.error === 'string' && r.body.error, `${name} — 사람 문구`);
  }
  const bad = await post(ws, '{not json');
  assert.equal(bad.status, 400); assert.equal(bad.body.errorCode, 'todo_bad_request');
  await assert.rejects(stat(fileOf(ws)), { code: 'ENOENT' }, '거절된 요청은 파일을 만들지 않는다');
  const ok500 = await post(ws, { op: 'add', kind: 'todo', text: 'b'.repeat(500), due: '2028-02-29' });
  assert.equal(ok500.status, 200, '경계값 — 500자·윤년 2월 29일은 받는다');
});

test('새 오류 코드는 ko·en 둘 다 사전에 있다', async () => {
  const { API_MSG } = await import('../app/apimsg.mjs');
  for (const c of ['todo_op_invalid', 'todo_bad_request', 'todo_kind_invalid', 'todo_text_invalid', 'todo_due_invalid', 'todo_agent_not_found', 'todo_limit', 'todo_not_found', 'todos_load_failed', 'todos_save_failed']) {
    assert.ok(API_MSG[c]?.ko && API_MSG[c]?.en, c);
  }
  assert.equal(API_MSG.todo_not_found.status, 404);
});

// ── ③ 모르는 id ─────────────────────────────────────────────────────────
test('모르는 id — done·remove·restore 모두 404 todo_not_found, 지운 항목의 done도 404', async () => {
  const ws = 'td-404'; await seed(ws);
  const { body: { item } } = await post(ws, { op: 'add', kind: 'todo', text: 'a' });
  for (const body of [{ op: 'done', id: 'td_nope', done: true }, { op: 'remove', id: 'td_nope' }, { op: 'restore', id: 'td_nope' }, { op: 'remove' }, { op: 'remove', id: '../x' }, { op: 'remove', id: 5 }]) {
    const r = await post(ws, body);
    assert.equal(r.status, 404, JSON.stringify(body)); assert.equal(r.body.errorCode, 'todo_not_found');
  }
  await post(ws, { op: 'remove', id: item.id });
  const r = await post(ws, { op: 'done', id: item.id, done: true });
  assert.equal(r.status, 404, '지운 항목은 되살린 뒤에 끝낸다');
});

test('고치기(op edit) — 준 칸만 바뀌고 id·createdAt·done은 그대로, updatedAt만 앞으로 간다', async () => {
  const ws = 'td-edit'; await seed(ws, { agents: ['alpha', 'beta'] });
  const { body: { item: td } } = await post(ws, { op: 'add', kind: 'todo', text: '견적서', due: '2026-12-31' });
  const { body: { item: q } } = await post(ws, { op: 'add', kind: 'queue', text: '조사', slug: 'alpha' });
  await post(ws, { op: 'done', id: td.id, done: true });
  const u0 = (await rawItems(ws)).find((x) => x.id === td.id).updatedAt;
  const r1 = await post(ws, { op: 'edit', id: td.id, text: '  견적서 다시  ' });
  assert.equal(r1.status, 200);
  assert.deepEqual({ ...r1.body.item, doneAt: undefined }, { ...td, text: '견적서 다시', done: true, doneAt: undefined }, '글만 바뀐다(add 모양 그대로)');
  assert.ok((await rawItems(ws)).find((x) => x.id === td.id).updatedAt > u0, 'updatedAt이 앞으로 간다');
  const r2 = await post(ws, { op: 'edit', id: td.id, due: '' });
  assert.equal('due' in r2.body.item, false, '빈 기한은 기한을 지운다');
  assert.equal((await post(ws, { op: 'edit', id: td.id, due: '2027-01-05' })).body.item.due, '2027-01-05');
  assert.equal((await post(ws, { op: 'edit', id: q.id, slug: 'beta' })).body.item.slug, 'beta');
  assert.equal('slug' in (await post(ws, { op: 'edit', id: q.id, slug: null })).body.item, false, 'null 대상은 대상을 지운다');
  // 종류에 안 맞는 칸·형식 오류·없는 항목
  for (const [body, code, st] of [
    [{ op: 'edit', id: td.id, slug: 'alpha' }, 'todo_bad_request', 400],
    [{ op: 'edit', id: q.id, due: '2027-01-05' }, 'todo_bad_request', 400],
    [{ op: 'edit', id: td.id }, 'todo_bad_request', 400],
    [{ op: 'edit', id: td.id, text: '' }, 'todo_text_invalid', 400],
    [{ op: 'edit', id: td.id, text: 'z'.repeat(501) }, 'todo_text_invalid', 400],
    [{ op: 'edit', id: td.id, due: '2027-02-29' }, 'todo_due_invalid', 400],
    [{ op: 'edit', id: q.id, slug: 'ghost' }, 'todo_agent_not_found', 400],
    [{ op: 'edit', id: 'td_nope', text: 'a' }, 'todo_not_found', 404],
    [{ op: 'edit', text: 'a' }, 'todo_not_found', 404],
  ]) {
    const r = await post(ws, body);
    assert.equal(r.status, st, JSON.stringify(body)); assert.equal(r.body.errorCode, code, JSON.stringify(body));
  }
  await post(ws, { op: 'remove', id: q.id });
  const rr = await post(ws, { op: 'edit', id: q.id, text: 'x' });
  assert.equal(rr.status, 404, '지운 항목은 되돌린 뒤에 고친다');
  // 같은 값으로 고치기는 쓰지 않는다
  const before = await readFile(fileOf(ws), 'utf8'); const m0 = (await stat(fileOf(ws))).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await post(ws, { op: 'edit', id: td.id, text: '견적서 다시', due: '2027-01-05' })).status, 200);
  assert.equal(await readFile(fileOf(ws), 'utf8'), before); assert.equal((await stat(fileOf(ws))).mtimeMs, m0, '바뀐 것이 없으면 쓰지 않는다');
});

// ── ④ 상한 ─────────────────────────────────────────────────────────────
test('상한 — 지우지 않은 항목 1000개면 추가·되살림이 400 todo_limit, 하나 지우면 다시 된다', async () => {
  const ws = 'td-cap'; await seed(ws);
  const now = Date.now();
  const items = Array.from({ length: T.TODO_MAX_ACTIVE }, (_, i) => ({ id: `td_cap${i}`, kind: 'todo', text: `t${i}`, done: i % 2 === 0, createdAt: now + i, updatedAt: now + i }));
  items.push({ id: 'td_gone', kind: 'todo', text: 'gone', done: false, createdAt: now, updatedAt: now, removedAt: now });
  await writeFile(fileOf(ws), JSON.stringify({ v: 1, items }));
  const r = await post(ws, { op: 'add', kind: 'todo', text: 'over' });
  assert.equal(r.status, 400); assert.equal(r.body.errorCode, 'todo_limit');
  const rr = await post(ws, { op: 'restore', id: 'td_gone' });
  assert.equal(rr.status, 400); assert.equal(rr.body.errorCode, 'todo_limit');
  assert.equal((await rawItems(ws)).length, T.TODO_MAX_ACTIVE + 1, '거절은 파일을 바꾸지 않는다');
  assert.equal((await post(ws, { op: 'remove', id: 'td_cap0' })).status, 200);
  assert.equal((await post(ws, { op: 'add', kind: 'todo', text: 'fits' })).status, 200);
});

test('오래 지운 항목 정리 — 30일 넘은 지운 표시는 다음 쓰기에서 빠지고, 30일 안은 남는다', async () => {
  const ws = 'td-prune'; await seed(ws);
  const now = Date.now();
  const old = now - T.REMOVED_KEEP_MS - 1000;
  await writeFile(fileOf(ws), JSON.stringify({ v: 1, items: [
    { id: 'td_old', kind: 'todo', text: 'old', done: false, createdAt: old, updatedAt: old, removedAt: old },
    { id: 'td_recent', kind: 'todo', text: 'recent', done: false, createdAt: now - 1000, updatedAt: now - 1000, removedAt: now - 1000 },
  ] }));
  await post(ws, { op: 'add', kind: 'todo', text: 'x' });
  assert.deepEqual((await rawItems(ws)).map((i) => i.id).sort(), ['td_recent', (await get(ws)).body.items[0].id].sort());
});

// ── ⑤ 동시 추가 ─────────────────────────────────────────────────────────
test('동시 추가 — 한 프로세스에서 60건을 Promise.all로 보내도 하나도 잃지 않고 id가 모두 다르다', async () => {
  const ws = 'td-conc'; await seed(ws);
  const rs = await Promise.all(Array.from({ length: 60 }, (_, i) => post(ws, { op: 'add', kind: i % 2 ? 'todo' : 'queue', text: `n${i}`, ...(i % 3 === 0 ? { slug: 'alpha' } : {}) })));
  assert.ok(rs.every((r) => r.status === 200));
  const items = (await get(ws)).body.items;
  assert.equal(items.length, 60);
  assert.equal(new Set(items.map((i) => i.id)).size, 60);
  assert.deepEqual(items.map((i) => i.text).sort(), Array.from({ length: 60 }, (_, i) => `n${i}`).sort());
});

test('동시 추가 — 두 프로세스(앱 사이드카·CLI 모양)가 같은 파일에 25건씩 더해도 50건이 모두 남는다', async () => {
  const ws = 'td-xproc'; await seed(ws);
  const mod = new URL('../src/todos.mjs', import.meta.url).href; // file:// URL — 윈도에서 import(D:\…)는 ERR_UNSUPPORTED_ESM_URL_SCHEME
  const child = (tag) => new Promise((resolve, reject) => {
    const code = `const T = await import(${JSON.stringify(mod)}); await Promise.all(Array.from({ length: 25 }, (_, i) => T.addTodo(${JSON.stringify(ws)}, { kind: 'todo', text: '${tag}' + i })));`;
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ARGO_ROOT: ROOT }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(err))));
  });
  await Promise.all([child('A'), child('B')]);
  const items = await rawItems(ws);
  assert.equal(items.length, 50);
  assert.equal(new Set(items.map((i) => i.id)).size, 50);
});

// ── ⑥ 쓰지 않는 경우 ────────────────────────────────────────────────────
test('쓰기 없음 — GET은 파일을 만들지 않고, 같은 done 값·이미 지운 항목 지우기·지우지 않은 항목 되살리기는 파일을 바꾸지 않는다', async () => {
  const ws = 'td-nowrite'; await seed(ws);
  assert.deepEqual((await get(ws)).body.items, []);
  await assert.rejects(stat(fileOf(ws)), { code: 'ENOENT' }, 'GET은 파일을 만들지 않는다');
  const { body: { item } } = await post(ws, { op: 'add', kind: 'todo', text: 'a' });
  const before = await readFile(fileOf(ws), 'utf8');
  const m0 = (await stat(fileOf(ws))).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  for (const body of [{ op: 'done', id: item.id, done: false }, { op: 'restore', id: item.id }]) assert.equal((await post(ws, body)).status, 200);
  await post(ws, { op: 'remove', id: item.id });
  const afterRemove = await readFile(fileOf(ws), 'utf8');
  await new Promise((r) => setTimeout(r, 20));
  const m1 = (await stat(fileOf(ws))).mtimeMs;
  assert.equal((await post(ws, { op: 'remove', id: item.id })).status, 200, '두 번 지우기는 그대로 성공');
  assert.equal(await readFile(fileOf(ws), 'utf8'), afterRemove);
  assert.equal((await stat(fileOf(ws))).mtimeMs, m1, '두 번째 지우기는 쓰지 않는다');
  assert.notEqual(afterRemove, before);
  assert.ok(m0 <= m1);
});

// ── ⑦ 손상 ─────────────────────────────────────────────────────────────
test('손상 파일 — GET은 빈 목록이 아니라 500 todos_load_failed, 손상본은 .corrupt-로 보관된다', async () => {
  const ws = 'td-corrupt'; await seed(ws);
  await writeFile(fileOf(ws), '{"v":1,"items":[{"id":');
  const g = await get(ws);
  assert.equal(g.status, 500); assert.equal(g.body.errorCode, 'todos_load_failed');
  const { readdir } = await import('node:fs/promises');
  assert.ok((await readdir(paths(ws).root)).some((n) => n.startsWith('todos.json.corrupt-')));
});

test('형식 밖 항목 — 동기화로 들어온 깨진 항목·중복 id는 건너뛰고 나머지를 보인다', async () => {
  const ws = 'td-shape'; await seed(ws);
  const now = Date.now();
  await writeFile(fileOf(ws), JSON.stringify({ v: 1, items: [
    null, 'x', { id: 'td_a', kind: 'note', text: 'bad kind', createdAt: now, updatedAt: now },
    { id: 'td_b', kind: 'todo', text: 'old', done: false, createdAt: now, updatedAt: now },
    { id: 'td_b', kind: 'todo', text: 'new', done: false, createdAt: now, updatedAt: now + 5 },
  ] }));
  assert.deepEqual((await get(ws)).body.items.map((i) => i.text), ['new']);
});

test('내부 오류 — 손상 파일에 POST하면 400 원문이 아니라 500 todos_save_failed, 경로·손상본 이름을 내리지 않는다', async () => {
  const ws = 'td-corrupt-post'; await seed(ws);
  await writeFile(fileOf(ws), '{"v":1,"items":[');
  const r = await post(ws, { op: 'add', kind: 'todo', text: 'a' });
  assert.equal(r.status, 500); assert.equal(r.body.errorCode, 'todos_save_failed');
  assert.doesNotMatch(r.body.error, /corrupt|todos\.json|\//);
});

test('없는 회사 — 쓰기는 유령 회사 폴더·todos.json을 만들지 않는다(인증 off라 가드가 회사를 안 보는 경우)', async () => {
  const ws = 'td-ghost';
  const r = await post(ws, { op: 'add', kind: 'todo', text: 'a' });
  assert.equal(r.status, 500); assert.equal(r.body.errorCode, 'todos_save_failed');
  await assert.rejects(stat(paths(ws).root), { code: 'ENOENT' });
});

// ── ⑧ CSRF ─────────────────────────────────────────────────────────────
test('CSRF — 다른 사이트에서 온 POST(Sec-Fetch-Site: cross-site)는 403, 파일을 바꾸지 않는다', async () => {
  const ws = 'td-csrf'; await seed(ws);
  const r = await post(ws, { op: 'add', kind: 'todo', text: 'evil' }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(r.status, 403);
  await assert.rejects(stat(fileOf(ws)), { code: 'ENOENT' });
  assert.equal((await post(ws, { op: 'add', kind: 'todo', text: 'ok' }, { 'sec-fetch-site': 'same-origin' })).status, 200);
});

test('동기화 배선 — todos.json은 동기화 대상이고, 동기화가 같은 파일 잠금을 잡으며, 병합 분기에 걸린다', () => {
  assert.equal(EXCLUDE('todos.json'), EXCLUDE('routines.json'), '다른 회사 사용자 자료(routines.json)와 같은 판정 — 키가 없으면 둘 다 이번 사이클 불가시');
  const prev = process.env.ARGO_ENC_VAULT;
  process.env.ARGO_ENC_VAULT = '0'; // 전체 봉인 스위치를 끄면 키 없이도 판정이 보인다
  try { assert.equal(EXCLUDE('todos.json'), false); } finally { if (prev === undefined) delete process.env.ARGO_ENC_VAULT; else process.env.ARGO_ENC_VAULT = prev; }
  assert.equal(isFileLockedRel('todos.json'), true);
  assert.equal(isTodosRel('todos.json'), true);
  for (const rel of ['x/todos.json', 'todos.json.lockd', 'chats/todos.json']) assert.equal(isTodosRel(rel), false, rel);
});

// ── ⑨ 성질 시험 ─────────────────────────────────────────────────────────
function prng(seed) { // mulberry32 — 새 의존성 없음, 시드 고정
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (rnd, xs) => xs[Math.floor(rnd() * xs.length)];
// 기대값은 손으로 적은 표 — src의 검사 함수를 되비추지 않는다
const DUES = [[undefined, true], ['', true], ['2026-12-09', true], ['2028-02-29', true], ['2027-02-29', false], ['2026-04-31', false], ['26-01-01', false], ['2026-00-10', false]];
const TEXTS = [['a', 'a'], ['  할 일  ', '할 일'], ['x'.repeat(500), 'x'.repeat(500)], ['', null], ['   ', null], ['y'.repeat(501), null]];
const SLUGS = [[undefined, true], ['alpha', true], ['beta', true], ['ghost', false], ['../alpha', false]];

test('성질 — 시드 고정 무작위 동작 열 600개(동시 묶음 포함): 최종 상태 = 참조 모델, 항목 유실 0, id 유일, 파일은 늘 올바른 JSON', async () => {
  const SEQS = 600;
  let ops = 0;
  for (let s = 0; s < SEQS; s++) {
    const rnd = prng(0xA11CE + s);
    const ws = `td-prop-${s}`; await seed(ws, { agents: ['alpha', 'beta'] });
    const model = new Map(); // id → { kind, text, due, slug, done, removed }
    const steps = 1 + Math.floor(rnd() * 8);
    for (let k = 0; k < steps; k++) {
      // 한 묶음 = 1~5개 동작을 Promise.all로 동시에. 같은 묶음의 고치기 동작은 서로 다른 id만 건드린다(결과가 순서와 무관해야 모델과 비교된다).
      const n = 1 + Math.floor(rnd() * 5);
      const used = new Set();
      const batch = [];
      for (let j = 0; j < n; j++) {
        const r = rnd();
        const ids = [...model.keys()].filter((id) => !used.has(id));
        if (r < 0.45 || !ids.length) {
          const [due, dueOk] = pick(rnd, DUES); const [text, textOut] = pick(rnd, TEXTS); const [slug, slugOk] = pick(rnd, SLUGS);
          const kind = rnd() < 0.9 ? pick(rnd, ['todo', 'queue']) : 'memo';
          const expect = kind === 'memo' ? 'todo_kind_invalid' : textOut == null ? 'todo_text_invalid' : !dueOk ? 'todo_due_invalid' : !slugOk ? 'todo_agent_not_found' : 'ok';
          batch.push({ body: { op: 'add', kind, text, due, slug }, expect, add: { kind, text: textOut, due: due || null, slug: slug || null } });
        } else if (r < 0.92) {
          const id = rnd() < 0.08 ? 'td_unknown' : pick(rnd, ids); used.add(id);
          const op = pick(rnd, ['done', 'undone', 'remove', 'restore', 'edit', 'edit']);
          const m = model.get(id);
          if (op === 'edit') {
            // 고치기 — text·due·slug를 각각 반반 확률로 싣는다. 서버 검사 순서(빈 본문 → 글 → 기한 → 대상 형식 → 대상 존재 → 항목 → 종류)를 모델이 그대로 따른다.
            const body = { op: 'edit', id }; const ch = {};
            let textOut, dueOk = true, slugOk = true;
            if (rnd() < 0.5) { const [t, o] = pick(rnd, TEXTS); body.text = t; textOut = o; ch.text = true; }
            if (rnd() < 0.5) { const [d, ok] = pick(rnd, DUES); body.due = d; dueOk = ok; if (d !== undefined) ch.due = true; }
            if (rnd() < 0.5) { const [sl, ok] = pick(rnd, SLUGS); body.slug = sl; slugOk = ok; if (sl !== undefined) ch.slug = true; }
            const expect = !Object.keys(ch).length ? 'todo_bad_request' : ch.text && textOut == null ? 'todo_text_invalid'
              : !dueOk ? 'todo_due_invalid' : !slugOk ? 'todo_agent_not_found' : (!m || m.removed) ? 'todo_not_found'
              : (ch.due && body.due !== '' && m.kind !== 'todo') || (ch.slug && body.slug !== '' && m.kind !== 'queue') ? 'todo_bad_request' : 'ok';
            batch.push({ body, expect, id, op, edit: { text: ch.text ? textOut : undefined, due: ch.due ? (body.due || null) : undefined, slug: ch.slug ? (body.slug || null) : undefined } });
            continue;
          }
          const body = op === 'done' || op === 'undone' ? { op: 'done', id, done: op === 'done' } : { op, id };
          const expect = !m ? 'todo_not_found' : (body.op === 'done' && m.removed) ? 'todo_not_found' : 'ok';
          batch.push({ body, expect, id, op });
        } else {
          batch.push({ body: { op: pick(rnd, ['update', 'purge', undefined]) }, expect: 'todo_op_invalid' });
        }
      }
      const res = await Promise.all(batch.map((b) => post(ws, b.body)));
      ops += batch.length;
      for (let j = 0; j < batch.length; j++) {
        const b = batch[j], r = res[j];
        const tag = `seq ${s} step ${k} op ${JSON.stringify(b.body).slice(0, 80)}`;
        if (b.expect !== 'ok') { assert.equal(r.body.errorCode, b.expect, tag); assert.ok(r.status === 400 || r.status === 404, tag); continue; }
        assert.equal(r.status, 200, `${tag} ${JSON.stringify(r.body)}`);
        if (b.add) { assert.ok(!model.has(r.body.item.id), `${tag}: id 중복`); model.set(r.body.item.id, { ...b.add, done: false, removed: false }); continue; }
        const m = model.get(b.id);
        if (b.op === 'edit') { for (const k of ['text', 'due', 'slug']) if (b.edit[k] !== undefined) m[k] = b.edit[k]; continue; }
        if (b.op === 'done') m.done = true; else if (b.op === 'undone') m.done = false; else if (b.op === 'remove') m.removed = true; else m.removed = false;
      }
      // 매 묶음 뒤 — 파일이 있으면 올바른 JSON이고, 모델과 항목 수·내용이 같다
      let doc = { items: [] };
      try { doc = JSON.parse(await readFile(fileOf(ws), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      assert.equal(doc.items.length, model.size, `seq ${s} step ${k}: 항목 유실·중복 없음`);
      assert.equal(new Set(doc.items.map((i) => i.id)).size, doc.items.length, 'id 유일');
      for (const it of doc.items) {
        const m = model.get(it.id); assert.ok(m, `모델에 없는 항목 ${it.id}`);
        assert.deepEqual({ kind: it.kind, text: it.text, due: it.due ?? null, slug: it.slug ?? null, done: it.done, removed: !!it.removedAt, doneAt: !!it.doneAt },
          { kind: m.kind, text: m.text, due: m.due, slug: m.slug, done: m.done, removed: m.removed, doneAt: m.done }, `seq ${s} step ${k} ${it.id}`);
      }
    }
    const live = (await get(ws)).body.items, gone = (await get(ws, '?removed=1')).body.items;
    assert.equal(live.length + gone.length, model.size);
    assert.deepEqual(live.map((i) => i.id).sort(), [...model].filter(([, m]) => !m.removed).map(([id]) => id).sort());
  }
  assert.ok(ops >= 1500, `동작 수 ${ops}`);
});

// ── ⑩ 두 기기 병합 ─────────────────────────────────────────────────────
const item = (id, over = {}) => ({ id, kind: 'todo', text: id, done: false, createdAt: 1000, updatedAt: 1000, ...over });
const buf = (items) => Buffer.from(JSON.stringify({ v: 1, items }));
const merged = (a, b, now = 5000) => JSON.parse(T.mergeTodos(buf(a), buf(b), now).toString()).items;

test('병합 — 두 기기가 각각 더한 항목은 모두 남고, 같은 항목은 updatedAt이 늦은 쪽이 이긴다', () => {
  const base = item('td_base');
  const A = [base, item('td_a', { createdAt: 1100, updatedAt: 1100 }), { ...base }];
  const B = [{ ...base, done: true, doneAt: 1500, updatedAt: 1500 }, item('td_b', { createdAt: 1200, updatedAt: 1200 })];
  const m = merged(A, B);
  assert.deepEqual(m.map((i) => i.id), ['td_base', 'td_a', 'td_b']);
  assert.equal(m[0].done, true, '늦은 편집(B의 끝냄)이 이긴다');
  const r = merged([{ ...base, removedAt: 2000, updatedAt: 2000 }], [{ ...base, text: '고침', updatedAt: 1800 }]);
  assert.equal(r[0].removedAt, 2000, '지움(표시)은 그보다 이른 편집에 되살아나지 않는다');
  const back = merged([{ ...base, removedAt: 2000, updatedAt: 2000 }], [{ ...base, updatedAt: 2500 }]);
  assert.equal('removedAt' in back[0], false, '더 늦은 되살림이 이긴다');
  const later = merged([{ ...base, removedAt: 2000, updatedAt: 2000 }], [{ ...base, done: true, doneAt: 2100, updatedAt: 2100 }]);
  assert.equal('removedAt' in later[0], false, '정한 동작(머리 주석): 지운 뒤 다른 기기가 더 늦게 고치면 그 편집이 이겨 항목이 다시 보인다 — 사라지는 쪽보다 안전');
  assert.equal(later[0].done, true);
});

test('병합 — 한쪽이 깨진 JSON이면 다른 쪽을 그대로 쓴다(빈 목록으로 덮지 않는다)', () => {
  const good = buf([item('td_a')]);
  assert.deepEqual(T.mergeTodos(Buffer.from('{bad'), good), good);
  assert.deepEqual(T.mergeTodos(good, Buffer.from('{bad')), good);
});

test('병합 성질 — 무작위 600쌍: 교환(a∪b = b∪a)·멱등(a∪a = a)·결합, id 합집합 보존, 각 id는 가장 늦은 판', () => {
  const rnd = prng(0xBEEF);
  const gen = () => {
    const n = Math.floor(rnd() * 12);
    return Array.from({ length: n }, () => {
      const id = `td_${Math.floor(rnd() * 15)}`;
      const t = 1000 + Math.floor(rnd() * 50); // 같은 시각이 자주 나오게 — 동률 처리도 시험
      const o = item(id, { createdAt: 1000 + Number(id.slice(3)), updatedAt: t, done: rnd() < 0.5, text: `v${Math.floor(rnd() * 3)}` });
      if (rnd() < 0.3) o.removedAt = t;
      return o;
    });
  };
  const canon = (xs) => JSON.stringify(xs);
  for (let i = 0; i < 600; i++) {
    const a = gen(), b = gen(), c = gen();
    const ab = merged(a, b), ba = merged(b, a);
    assert.equal(canon(ab), canon(ba), `교환 ${i}`);
    assert.equal(canon(merged(ab, ab)), canon(ab), `멱등 ${i}`);
    assert.equal(canon(merged(merged(a, b), c)), canon(merged(a, merged(b, c))), `결합 ${i}`);
    const ids = new Set([...a, ...b].map((x) => x.id));
    assert.deepEqual(new Set(ab.map((x) => x.id)), ids, `합집합 ${i}`);
    for (const x of ab) {
      const maxT = Math.max(...[...a, ...b].filter((y) => y.id === x.id).map((y) => y.updatedAt));
      assert.equal(x.updatedAt, maxT, `가장 늦은 판 ${i} ${x.id}`);
    }
  }
});
