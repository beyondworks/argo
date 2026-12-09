// 홈 모듈 할 일(todos.json) 두 기기 병합 — 실제 syncCompany를 가짜 저장소로 돌린다(assistant-sync.test.mjs와 같은 틀).
// 두 기기가 같은 base에서 각각 항목을 더하고 고친 뒤(양쪽 변경 = 충돌) 한 사이클을 돌리면:
//  로컬 파일과 원격 사본이 같은 병합본이 되고, 양쪽이 더한 항목이 모두 남고, 같은 항목은 늦게 고친 쪽이 이긴다.
// 종전 기타 JSON 분기(파일 통째 LWW)였다면 한쪽 기기가 더한 항목이 사라진다 — 이 시험이 그 회귀를 막는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp } from './helpers/tmp.mjs';

const root = await mkdtemp(join(tmpdir(), 'argo-todos-sync-'));
process.env.ARGO_ROOT = root;
process.env.HOME = await mkdtemp(join(tmpdir(), 'argo-todos-sync-home-'));
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://selfhost.local';
process.env.SUPABASE_SERVICE_ROLE_KEY = randomBytes(20).toString('hex');
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
delete process.env.ARGO_TENANT_OWNER;
const { syncCompany, _setSyncClientForTest } = await import('../src/sync.mjs');
const { ensureAccountKey } = await import('../src/accountkey.mjs');
const { openSecretCompat, sealSecret } = await import('../src/secretbox.mjs');
const { listTodos } = await import('../src/todos.mjs');
await ensureAccountKey({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { key_b64: randomBytes(32).toString('base64') } }) }) }) }) }, 'owner-todos-sync');
const hash = (buf) => createHash('sha1').update(buf).digest('hex').slice(0, 16);
const meta = (buf, m = 1000) => ({ m, s: buf.length, h: hash(buf) });

async function setup(ws, { local = {}, state = {}, remote = {} } = {}) {
  await mkdir(join(root, ws), { recursive: true });
  await writeFile(join(root, ws, 'company.json'), JSON.stringify({ name: ws }));
  for (const [rel, buf] of Object.entries(local)) {
    await mkdir(dirname(join(root, ws, rel)), { recursive: true });
    await writeFile(join(root, ws, rel), buf);
  }
  await writeFile(join(root, ws, '.sync-state.json'), JSON.stringify({ files: state }));
  const manifestKey = `owner/${ws}/__manifest__.json`;
  const store = new Map([[manifestKey, Buffer.from(JSON.stringify({ files: Object.fromEntries(Object.entries(remote).map(([rel, buf]) => [rel, meta(buf, Date.now() + 100000)])) }))]]);
  for (const [rel, buf] of Object.entries(remote)) store.set(`owner/${ws}/${rel}`, sealSecret(buf)); // 원격 blob은 봉투(다른 기기가 올린 모양)
  const bucket = {
    async download(key) {
      const data = store.get(key);
      return data ? { data: { arrayBuffer: async () => Uint8Array.from(data).buffer } } : { error: { message: 'Object not found', status: 400, statusCode: '404' } };
    },
    async upload(key, blob) { store.set(key, Buffer.from(await blob.arrayBuffer())); return {}; },
    async remove(keys) { for (const key of keys) store.delete(key); return {}; },
  };
  _setSyncClientForTest({ storage: { from: () => bucket } });
  return { store };
}

const it = (id, over = {}) => ({ id, kind: 'todo', text: id, done: false, createdAt: 1000, updatedAt: 1000, ...over });
const doc = (items) => Buffer.from(JSON.stringify({ v: 1, items }, null, 2));

test('두 기기 동시 편집 — 한 사이클 뒤 로컬·원격이 같은 병합본, 양쪽이 더한 항목 모두 남고 늦은 편집이 이긴다', async () => {
  const ws = 'todos-merge';
  const now = Date.now();
  const base = doc([it('td_base', { createdAt: now, updatedAt: now })]);
  const mine = doc([
    it('td_base', { createdAt: now, updatedAt: now + 10, text: '이 기기가 고침' }),
    it('td_mine', { createdAt: now + 1, updatedAt: now + 1 }),
  ]);
  const theirs = doc([
    it('td_base', { createdAt: now, updatedAt: now + 20, done: true, doneAt: now + 20 }),
    it('td_theirs', { createdAt: now + 2, updatedAt: now + 2, kind: 'queue' }),
  ]);
  const { store } = await setup(ws, { local: { 'todos.json': mine }, state: { 'todos.json': meta(base) }, remote: { 'todos.json': theirs } });
  const r = await syncCompany(ws, 'owner');
  assert.equal(r.failed, 0); assert.equal(r.merged, 1, '병합 분기를 탔다'); assert.equal(r.conflicts, 0, '통째 LWW 충돌 분기가 아니다');
  const localNow = await readFile(join(root, ws, 'todos.json'));
  const remoteNow = openSecretCompat(store.get(`owner/${ws}/todos.json`));
  assert.equal(localNow.toString(), Buffer.from(remoteNow).toString(), '로컬과 원격이 같은 병합본으로 수렴');
  const items = JSON.parse(localNow).items;
  assert.deepEqual(items.map((x) => x.id), ['td_base', 'td_mine', 'td_theirs'], '양쪽이 더한 항목 모두 남는다');
  assert.equal(items[0].done, true, '같은 항목은 늦게 고친 쪽(다른 기기의 끝냄)이 이긴다');
  assert.equal(items[0].text, 'td_base');
  assert.equal((await listTodos(ws)).length, 3, '엔진이 병합본을 그대로 읽는다');
  const r2 = await syncCompany(ws, 'owner');
  assert.equal(r2.failed, 0); assert.equal(r2.merged, 0); assert.equal(r2.pushed + r2.pulled, 0, '수렴 뒤 다음 사이클은 쓰지 않는다');
});

test('한쪽만 바뀌면 — 병합하지 않고 종전대로 받기만 한다', async () => {
  const ws = 'todos-pull';
  const base = doc([it('td_a')]);
  const theirs = doc([it('td_a'), it('td_b', { createdAt: 1001, updatedAt: 1001 })]);
  await setup(ws, { local: { 'todos.json': base }, state: { 'todos.json': meta(base) }, remote: { 'todos.json': theirs } });
  const r = await syncCompany(ws, 'owner');
  assert.equal(r.failed, 0); assert.equal(r.merged, 0); assert.equal(r.pulled, 1);
  assert.deepEqual(await readFile(join(root, ws, 'todos.json')), theirs);
});
