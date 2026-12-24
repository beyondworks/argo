// 대량 삭제 보류(2026-12-23 운영 실측) — 한 회사가 매일 아침 폴더(5,825개, 전체 11,959개의 48.7%)를 비우고 같은 파일로 다시 만들었다. 50% 브레이크에 못 미쳐
// 동기화가 그 사이를 '지웠다'로 읽고 원격 객체를 하나씩 지운 뒤 전부 다시 올렸다(하루 삭제·업로드 각 5,800건 이상, 그동안 클라우드 사본 없음).
// 이제 한 번에 많이 사라지면 원격 삭제를 BULK_DELETE_HOLD_MS 동안 보류한다. 돌아오면 요청 0, 안 돌아오면 그때 지운다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = await mkdtemp(join(tmpdir(), 'argo-sync-hold-'));
process.env.ARGO_ROOT = ROOT;
process.env.ARGO_SYNC = '1';
delete process.env.ARGO_SYNC_ALLOW_MASS_DELETE;

const { syncCompany, _setSyncClientForTest, BULK_DELETE_MIN = 50, BULK_DELETE_HOLD_MS = 120 * 60_000 } = await import('../src/sync.mjs');
const { ensureAccountKey } = await import('../src/accountkey.mjs');
const { sealSecret, openSecretCompat } = await import('../src/secretbox.mjs');
const fakeKeySb = (b64) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { key_b64: b64 }, error: null }) }) }) }) });
await ensureAccountKey(fakeKeySb(Buffer.alloc(32, 9).toString('base64')), 'owner-sync-hold');

const OWNER = 'o';
const h = (b) => createHash('sha1').update(b).digest('hex').slice(0, 16);
const body = (i, tag = '') => Buffer.from(`# 문서 ${i}${tag}\n`);
const wiki = (i) => `vault/projects/wiki/raw/${i}.md`;
const MIN = 60_000;

/** 회사 하나 — 위키 폴더 gone개 + 나머지 keep개. 삭제 비율이 50% 아래라 브레이크는 걸리지 않는다. */
async function setup(ws, gone, keep, extra = []) {
  const root = join(ROOT, ws);
  await mkdir(join(root, 'vault/projects/wiki/raw'), { recursive: true });
  await mkdir(join(root, 'vault/notes'), { recursive: true });
  const files = {}; const store = new Map(); const log = { put: [], del: [], get: [], info: 0 };
  const add = async (rel, b) => { await writeFile(join(root, rel), b); files[rel] = { m: 1000, s: b.length, h: h(b) }; store.set(`${OWNER}/${ws}/${rel}`, sealSecret(b)); };
  for (let i = 0; i < gone; i++) await add(wiki(i), body(i));
  for (let i = 0; i < keep; i++) await add(`vault/notes/${i}.md`, body(i, ' 노트'));
  for (const rel of extra) { await mkdir(join(root, rel, '..'), { recursive: true }); await add(rel, body(rel)); }
  await writeFile(join(root, '.sync-state.json'), JSON.stringify({ files, ts: 1000 }));
  const mk = `${OWNER}/${ws}/__manifest__.json`;
  store.set(mk, sealSecret(Buffer.from(JSON.stringify({ files }))));
  let ver = 1;
  const bucket = {
    async info() { log.info++; return { data: { version: `v${ver}`, size: store.get(mk).length }, error: null }; },
    async download(k) { log.get.push(k); return store.has(k) ? { data: { arrayBuffer: async () => new Uint8Array(store.get(k)).buffer }, error: null } : { data: null, error: { message: 'Object not found', statusCode: '404' } }; },
    async upload(k, blob) { log.put.push(k); store.set(k, Buffer.from(await blob.arrayBuffer())); if (k === mk) ver++; return { error: null }; },
    async remove(ks) { if (log.failDel) return { error: { status: 503, message: 'down' } }; for (const k of ks) { log.del.push(k); store.delete(k); } return { error: null }; },
    async list() { return { data: [] }; },
  };
  _setSyncClientForTest({ storage: { from: () => bucket } });
  const wipe = () => rm(join(root, 'vault/projects/wiki/raw'), { recursive: true });
  const rebuild = async (n = gone, tag = '') => { await mkdir(join(root, 'vault/projects/wiki/raw'), { recursive: true }); for (let i = 0; i < n; i++) await writeFile(join(root, wiki(i)), body(i, i === 0 ? tag : '')); };
  const manifest = () => JSON.parse(openSecretCompat(store.get(mk)).toString()).files;
  const state = async () => JSON.parse(await readFile(join(root, '.sync-state.json'), 'utf8'));
  return { root, store, log, wipe, rebuild, manifest, state, blob: (rel) => store.has(`${OWNER}/${ws}/${rel}`), puts: () => log.put.filter((k) => k !== mk) };
}
/** 시계를 손으로 돌린다 */
async function withClock(fn) {
  const real = Date.now; let now = real(); Date.now = () => now;
  try { await fn((ms) => { now += ms; }); } finally { Date.now = real; }
}

test('폴더를 비웠다가 같은 파일로 다시 만들면 원격 삭제·업로드 0', () => withClock(async (tick) => {
  const c = await setup('rebuild', 60, 80);
  await syncCompany('rebuild', OWNER); // 변화 없는 첫 사이클
  await c.wipe();
  const r = await syncCompany('rebuild', OWNER);
  assert.equal(r.deletedR, 0, '바로 지우지 않는다'); assert.equal(r.deleteHeld, 60);
  tick(14 * MIN); await c.rebuild();
  const r2 = await syncCompany('rebuild', OWNER);
  assert.equal(r2.failed, 0); assert.ok(!r2.deleteHeld);
  assert.deepEqual(c.log.del, []); assert.deepEqual(c.puts(), [], '돌아온 파일을 다시 올리지 않는다');
  assert.equal(Object.keys(c.manifest()).length, 140); assert.equal((await c.state()).deleteHold, undefined, '끝난 보류는 기록에서 지운다');
}));

test('다시 만드는 데 한 시간 넘게 걸려도 지웠다 다시 올리지 않는다(2026-12-24 운영 실측: 일부가 30분을 넘겨, 늦은 것은 약 65분 뒤 돌아왔다)', () => withClock(async (tick) => {
  const c = await setup('slow-rebuild', 60, 80);
  await c.wipe(); await syncCompany('slow-rebuild', OWNER);
  tick(35 * MIN); await c.rebuild(40);
  assert.equal((await syncCompany('slow-rebuild', OWNER)).deleteHeld, 20);
  tick(30 * MIN); await c.rebuild();
  const r = await syncCompany('slow-rebuild', OWNER);
  assert.equal(r.failed, 0); assert.ok(!r.deleteHeld);
  assert.deepEqual(c.log.del, []); assert.deepEqual(c.puts(), []);
}));

test('바뀐 파일만 올린다', () => withClock(async (tick) => {
  const c = await setup('changed', 60, 80);
  await c.wipe(); await syncCompany('changed', OWNER);
  tick(5 * MIN); await c.rebuild(60, ' 고침');
  const r = await syncCompany('changed', OWNER);
  assert.equal(r.pushed, 1); assert.deepEqual(c.log.del, []); assert.equal(c.puts().length, 1);
}));

test('정말 지운 것이면 보류가 끝난 뒤 원격에서도 지운다 — 유휴 확인이 보류를 끝없이 미루지 않는다', () => withClock(async (tick) => {
  const c = await setup('real', 60, 80);
  await syncCompany('real', OWNER); await c.wipe();
  let deleted = 0, at = 0;
  for (let s = 0; s * 1000 < BULK_DELETE_HOLD_MS + 10 * MIN && !deleted; s += 8) { const r = await syncCompany('real', OWNER); if (r.deletedR) { deleted = r.deletedR; at = s; } tick(8000); }
  assert.equal(deleted, 60);
  assert.ok(at * 1000 >= BULK_DELETE_HOLD_MS && at * 1000 <= BULK_DELETE_HOLD_MS + 2 * MIN, `보류 시간 뒤: ${at}초`);
  assert.ok(!c.blob(wiki(0))); assert.equal(Object.keys(c.manifest()).length, 80);
  assert.ok(c.log.info <= BULK_DELETE_HOLD_MS / MIN + 10, `보류 중 확인은 분당 1회 수준: ${c.log.info}`);
}));

test('보류 시각은 동기화 기록에 남아 재시작 뒤에도 이어진다', () => withClock(async (tick) => {
  const c = await setup('restart', 60, 80);
  await c.wipe(); await syncCompany('restart', OWNER);
  const doc = await c.state();
  assert.equal(Object.keys(doc.deleteHold).length, 60);
  assert.equal(doc.files[wiki(0)], undefined, '보류한 파일은 base에 두지 않는다(BULK_DELETE_MIN 불변식)');
  tick(BULK_DELETE_HOLD_MS + MIN);
  assert.equal((await syncCompany('restart', OWNER)).deletedR, 60);
}));

test('일부만 돌아오면 나머지는 자기 시간이 찰 때까지 보류한다', () => withClock(async (tick) => {
  const c = await setup('partial', 60, 80);
  await c.wipe(); await syncCompany('partial', OWNER);
  tick(10 * MIN); await c.rebuild(40);
  const r = await syncCompany('partial', OWNER);
  assert.equal(r.deletedR, 0, '남은 수가 기준보다 적어져도 바로 지우지 않는다'); assert.equal(r.deleteHeld, 20);
  tick(BULK_DELETE_HOLD_MS - 9 * MIN);
  assert.equal((await syncCompany('partial', OWNER)).deletedR, 20);
  assert.ok(c.blob(wiki(0)) && !c.blob(wiki(59)));
}));

test('보류 중이어도 다른 폴더의 낱개 삭제는 바로 전파하고, 같은 폴더의 삭제는 함께 보류한다', () => withClock(async (tick) => {
  const c = await setup('unrelated', 70, 90);
  for (let i = 0; i < 60; i++) await rm(join(c.root, wiki(i)));
  assert.equal((await syncCompany('unrelated', OWNER)).deleteHeld, 60);
  tick(5 * MIN); await rm(join(c.root, 'vault/notes/0.md')); await rm(join(c.root, wiki(60)));
  const r = await syncCompany('unrelated', OWNER);
  assert.equal(r.deletedR, 1); assert.equal(r.deleteHeld, 61);
  assert.ok(!c.blob('vault/notes/0.md')); assert.ok(c.blob(wiki(60)));
  tick(BULK_DELETE_HOLD_MS + MIN);
  assert.equal((await syncCompany('unrelated', OWNER)).deletedR, 61);
}));

test('폴더를 비울 때 다른 폴더의 삭제가 섞여도 그것은 보류하지 않고, 이어지는 낱개 삭제도 묶이지 않는다', () => withClock(async (tick) => {
  const c = await setup('mixed', 60, 90, ['inbox/0.md', 'inbox/1.md', 'inbox/2.md', 'agents/bob.md']);
  await c.wipe(); await rm(join(c.root, 'inbox/0.md')); await rm(join(c.root, 'agents/bob.md'));
  const r = await syncCompany('mixed', OWNER);
  assert.equal(r.deletedR, 2); assert.equal(r.deleteHeld, 60); assert.ok(!c.blob('inbox/0.md') && !c.blob('agents/bob.md'));
  tick(5 * MIN); await rm(join(c.root, 'inbox/1.md'));
  assert.equal((await syncCompany('mixed', OWNER)).deletedR, 1);
  tick(5 * MIN); await c.rebuild(); await rm(join(c.root, 'inbox/2.md'));
  const r2 = await syncCompany('mixed', OWNER);
  assert.equal(r2.deletedR, 1); assert.ok(!r2.deleteHeld);
}));

test('비우는 중을 나눠 봐도 하위 폴더는 같은 폴더로 이어서 보류한다', () => withClock(async (tick) => {
  const subs = Array.from({ length: 30 }, (_, i) => `vault/notes/sub/${i}.md`);
  const c = await setup('split', 60, 70, subs);
  for (let i = 0; i < 60; i++) await rm(join(c.root, `vault/notes/${i}.md`));
  assert.equal((await syncCompany('split', OWNER)).deleteHeld, 60);
  tick(MIN); await rm(join(c.root, 'vault/notes/sub'), { recursive: true });
  const r = await syncCompany('split', OWNER);
  assert.equal(r.deletedR, 0); assert.equal(r.deleteHeld, 90);
}));

test('적은 삭제는 종전대로 바로 전파한다', async () => {
  const c = await setup('small', BULK_DELETE_MIN - 1, 80);
  await c.wipe();
  const r = await syncCompany('small', OWNER);
  assert.equal(r.deletedR, BULK_DELETE_MIN - 1); assert.ok(!r.deleteHeld);
});

test('보류 중 다른 기기가 고친 파일은 종전대로 받아 살린다', () => withClock(async (tick) => {
  const c = await setup('remote-edit', 60, 80);
  await c.wipe(); await syncCompany('remote-edit', OWNER);
  const nb = body(0, ' 다른 기기'); const files = c.manifest(); files[wiki(0)] = { m: 9e12, s: nb.length, h: h(nb) };
  c.store.set(`${OWNER}/remote-edit/${wiki(0)}`, sealSecret(nb)); c.store.set(`${OWNER}/remote-edit/__manifest__.json`, sealSecret(Buffer.from(JSON.stringify({ files }))));
  tick(2 * MIN);
  // 가짜 info 판을 올리지 않았으므로 로컬 변화로 전체 사이클을 부른다
  await writeFile(join(c.root, 'vault/notes/new.md'), 'x');
  const r = await syncCompany('remote-edit', OWNER);
  assert.equal(r.deletedR, 0); assert.equal(r.deleteHeld, 59); assert.ok(existsSync(join(c.root, wiki(0))));
}));

test('보류 중 삭제가 더 생겨도 브레이크에 걸려 멈추지 않는다', () => withClock(async (tick) => {
  const c = await setup('more', 60, 80);
  await c.wipe(); await syncCompany('more', OWNER);
  tick(5 * MIN); for (let i = 0; i < 12; i++) await rm(join(c.root, `vault/notes/${i}.md`));
  await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  const r = await syncCompany('more', OWNER); // 합치면 72/140 — 절반을 넘는다
  assert.equal(r.pushed, 1, '다른 편집은 계속 올라간다'); assert.equal(r.deletedR, 12, '다른 폴더의 적은 삭제는 바로'); assert.equal(r.deleteHeld, 60);
  tick(BULK_DELETE_HOLD_MS + MIN);
  assert.equal((await syncCompany('more', OWNER)).deletedR, 60);
}));

test('보류 중 다른 기기의 삭제로 전체 수가 줄어도 멈추지 않는다', () => withClock(async (tick) => {
  const c = await setup('shrink', 60, 80);
  await c.wipe(); await syncCompany('shrink', OWNER);
  const files = c.manifest(); for (let i = 0; i < 21; i++) { delete files[`vault/notes/${i}.md`]; c.store.delete(`${OWNER}/shrink/vault/notes/${i}.md`); }
  c.store.set(`${OWNER}/shrink/__manifest__.json`, sealSecret(Buffer.from(JSON.stringify({ files }))));
  tick(2 * MIN); await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  assert.equal((await syncCompany('shrink', OWNER)).deletedL, 21);
  tick(2 * MIN); await writeFile(join(c.root, 'vault/notes/71.md'), '고침');
  assert.equal((await syncCompany('shrink', OWNER)).deleteHeld, 60);
  tick(BULK_DELETE_HOLD_MS);
  assert.equal((await syncCompany('shrink', OWNER)).deletedR, 60);
}));

test('보류 중에도 이 기기 파일의 대량 삭제는 남은 파일 기준으로 막는다', () => withClock(async (tick) => {
  const c = await setup('local-brake', 60, 80);
  await c.wipe(); await syncCompany('local-brake', OWNER);
  const files = c.manifest(); for (let i = 0; i < 60; i++) { delete files[`vault/notes/${i}.md`]; c.store.delete(`${OWNER}/local-brake/vault/notes/${i}.md`); }
  c.store.set(`${OWNER}/local-brake/__manifest__.json`, sealSecret(Buffer.from(JSON.stringify({ files }))));
  tick(5 * MIN); await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  await assert.rejects(syncCompany('local-brake', OWNER), /대량 삭제 감지\(로컬 60·원격 0 \/ base 80\)/); // 140으로 나누면 통과해 버린다
  for (let i = 0; i < 80; i++) assert.ok(existsSync(join(c.root, `vault/notes/${i}.md`)));
}));

/** 원격(매니페스트·객체)에서 사라짐 */
const dropRemote = (c, ws, rels) => {
  const files = c.manifest(); for (const rel of rels) { delete files[rel]; c.store.delete(`${OWNER}/${ws}/${rel}`); }
  c.store.set(`${OWNER}/${ws}/__manifest__.json`, sealSecret(Buffer.from(JSON.stringify({ files }))));
};
const wikis = Array.from({ length: 60 }, (_, i) => wiki(i)), notes = (n) => Array.from({ length: n }, (_, i) => `vault/notes/${i}.md`);

test('보류 파일이 원격에서도 함께 사라져도 로컬 브레이크 분모는 남은 파일이다', () => withClock(async (tick) => {
  const c = await setup('both-lost', 60, 80);
  await c.wipe(); await syncCompany('both-lost', OWNER);
  dropRemote(c, 'both-lost', [...wikis, ...notes(60)]);
  tick(5 * MIN); await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  await assert.rejects(syncCompany('both-lost', OWNER), /로컬 60·원격 0 \/ base 80/);
  for (const n of notes(80)) assert.ok(existsSync(join(c.root, n)));
}));

test('보류 파일이 원격에서 사라진 뒤 이 기기에서 많이 지워도 원격 브레이크 분모는 남은 파일이다', () => withClock(async (tick) => {
  const c = await setup('held-gone', 60, 80);
  await c.wipe(); await syncCompany('held-gone', OWNER);
  dropRemote(c, 'held-gone', wikis);
  tick(5 * MIN); for (const n of notes(45)) await rm(join(c.root, n));
  await assert.rejects(syncCompany('held-gone', OWNER), /로컬 0·원격 45 \/ base 80/);
  assert.deepEqual(c.log.del, []);
}));

test('보류 폴더를 못 읽은 사이클에도 로컬 브레이크 분모는 남은 파일이다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => withClock(async (tick) => {
  const c = await setup('walk-fail', 60, 80); const dir = join(c.root, 'vault/projects');
  await c.wipe(); await syncCompany('walk-fail', OWNER);
  dropRemote(c, 'walk-fail', notes(60));
  tick(5 * MIN); await chmod(dir, 0o000);
  try { await assert.rejects(syncCompany('walk-fail', OWNER), /로컬 60·원격 0 \/ base 80/); } finally { await chmod(dir, 0o755); }
  for (const n of notes(80)) assert.ok(existsSync(join(c.root, n)));
}));

test('되돌린 파일은 그사이 다른 기기가 원격에서 지웠어도 로컬에 남고 다시 올라간다', () => withClock(async (tick) => {
  const c = await setup('returned', 60, 80);
  await c.wipe(); await syncCompany('returned', OWNER);
  tick(5 * MIN); await c.rebuild(); dropRemote(c, 'returned', wikis);
  const r = await syncCompany('returned', OWNER);
  assert.equal(r.deletedL, 0); assert.equal(r.pushed, 60);
  for (const w of wikis) assert.ok(existsSync(join(c.root, w)) && c.blob(w));
}));

test('보류 기록이 깨지면 지우지 않고 되살린다', () => withClock(async (tick) => {
  const c = await setup('corrupt', 60, 80);
  await c.wipe(); await syncCompany('corrupt', OWNER);
  const doc = await c.state(); doc.deleteHold = { [wiki(0)]: 'x', '../../etc/x': { at: 1, base: { h: 'x' } } }; await writeFile(join(c.root, '.sync-state.json'), JSON.stringify(doc));
  tick(BULK_DELETE_HOLD_MS + MIN); await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  const r = await syncCompany('corrupt', OWNER);
  assert.equal(r.deletedR, 0); assert.equal(r.pulled, 60); assert.deepEqual(c.log.del, []);
}));

test('해시 없는 옛 기록도 보류했다가 지운다', () => withClock(async (tick) => {
  const c = await setup('legacy', 60, 80);
  const strip = (files) => Object.fromEntries(Object.entries(files).map(([k, v]) => [k, k.includes('/wiki/') ? { m: v.m, s: v.s } : v]));
  const doc = await c.state(); doc.files = strip(doc.files); await writeFile(join(c.root, '.sync-state.json'), JSON.stringify(doc));
  c.store.set(`${OWNER}/legacy/__manifest__.json`, sealSecret(Buffer.from(JSON.stringify({ files: strip(c.manifest()) }))));
  await c.wipe(); assert.equal((await syncCompany('legacy', OWNER)).deleteHeld, 60);
  tick(5 * MIN); await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  const r = await syncCompany('legacy', OWNER); assert.equal(r.pulled, 0, '되살리지 않는다'); assert.equal(r.deleteHeld, 60);
  tick(BULK_DELETE_HOLD_MS); assert.equal((await syncCompany('legacy', OWNER)).deletedR, 60);
}));

test('기록이 보류뿐이어도 다른 기기의 새 시작(epoch)을 만나면 지우지 않는다', () => withClock(async (tick) => {
  const c = await setup('epoch', 60, 80);
  await c.wipe(); await syncCompany('epoch', OWNER);
  const doc = await c.state(); doc.files = {}; await writeFile(join(c.root, '.sync-state.json'), JSON.stringify(doc));
  c.store.set(`${OWNER}/epoch/__manifest__.json`, sealSecret(Buffer.from(JSON.stringify({ epoch: 'new-epoch', files: c.manifest() }))));
  tick(BULK_DELETE_HOLD_MS + MIN); await writeFile(join(c.root, 'vault/notes/70.md'), '고침');
  const r = await syncCompany('epoch', OWNER);
  assert.equal(r.deletedR, 0); assert.deepEqual(c.log.del, []); assert.equal(r.pulled >= 60, true);
}));

test('폴더를 한 번 못 읽어도 보류 기록이 이어진다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => withClock(async (tick) => {
  const c = await setup('unreadable', 60, 80);
  await c.wipe(); await syncCompany('unreadable', OWNER);
  tick(5 * MIN); for (let i = 0; i < 12; i++) await rm(join(c.root, `vault/notes/${i}.md`));
  await writeFile(join(c.root, 'vault/notes/70.md'), '고침'); await syncCompany('unreadable', OWNER);
  tick(MIN); await chmod(join(c.root, 'vault'), 0o000);
  try { await syncCompany('unreadable', OWNER); } finally { await chmod(join(c.root, 'vault'), 0o755); }
  assert.equal(Object.keys((await c.state()).deleteHold).length, 60);
  tick(BULK_DELETE_HOLD_MS + MIN);
  assert.equal((await syncCompany('unreadable', OWNER)).deletedR, 60);
}));

test('보류가 끝난 뒤 지우기가 실패하면 처음부터 다시 기다리지 않는다', () => withClock(async (tick) => {
  const c = await setup('retry', 60, 80);
  await c.wipe(); await syncCompany('retry', OWNER);
  tick(BULK_DELETE_HOLD_MS + MIN); c.log.failDel = true;
  assert.equal((await syncCompany('retry', OWNER)).failed, 60);
  tick(MIN); c.log.failDel = false;
  assert.equal((await syncCompany('retry', OWNER)).deletedR, 60);
}));

test('재봉인 사이클은 미루지 않는다 — 돌아온 파일이 새 봉투로 다시 올라간다', () => withClock(async (tick) => {
  const c = await setup('reseal', 60, 80);
  for (let i = 0; i < 60; i++) c.store.set(`${OWNER}/reseal/${wiki(i)}`, body(i)); // 옛 평문 사본
  await c.wipe(); await syncCompany('reseal', OWNER);
  tick(2 * MIN); await syncCompany('reseal', OWNER, false, { reseal: true });
  tick(2 * MIN); await c.rebuild(); await syncCompany('reseal', OWNER);
  for (let i = 0; i < 60; i++) assert.ok(!c.store.get(`${OWNER}/reseal/${wiki(i)}`).equals(body(i)), `평문 사본 잔존 ${i}`);
}));

test('50% 브레이크는 그대로다', async () => {
  const c = await setup('brake', 90, 60);
  await c.wipe();
  await assert.rejects(syncCompany('brake', OWNER), /대량 삭제 감지/);
  assert.deepEqual(c.log.del, []);
});
