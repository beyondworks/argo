// 매니페스트 본문 유실 재봉인(2026-12-15 운영 사고): Supabase 프로젝트가 미납으로 끊긴 순간 올린 매니페스트가 info(DB 행)는 최신 판을 가리키는데
// 본문 GET은 'Object not found'라, 옛 판 보류(manifest-stale)에 영구히 걸려 고객 회사(파일 5만 개)의 동기화가 복구 뒤에도 멈췄다.
// 처방(src/sync.mjs MANIFEST_BODY_LOST 주석): '원본은 있는데 받은 것은 없음'이 5번 이상·10분 이상 이어지면 이 기기의 마지막 동기화 기록으로
// 매니페스트를 다시 쓴다(새 epoch, 로컬 삭제 0). 인접 핀: CDN 옛 판 보류는 재봉인하지 않는다 · 기록이 없으면 재봉인하지 않는다.
// ⚠ ARGO_ROOT는 sync.mjs(→workspace.mjs) 동적 임포트보다 먼저.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

const ROOT = await mkdtemp(join(tmpdir(), 'argo-bodylost-'));
process.env.ARGO_ROOT = ROOT;
for (const k of ['ARGO_SYNC_MANIFEST_REUSE', 'ARGO_SYNC_MANIFEST_VERIFY']) delete process.env[k];
const { syncCompany, _setSyncClientForTest, MANIFEST_BODY_LOST_MIN_MS } = await import('../src/sync.mjs');
const { useFakeAccountKey } = await import('./helpers/fake-account-key.mjs');
const { openSecretCompat } = await import('../src/secretbox.mjs');
const restoreKey = await useFakeAccountKey(3, 'o');
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew; // 실패 대기·10분 조건을 시험 안에서 넘긴다
after(() => { Date.now = realNow; restoreKey(); return rm(ROOT, { recursive: true, force: true }); });
afterEach(() => { skew = 0; });

const OWNER = 'o';
const md5 = (b) => createHash('md5').update(b).digest('hex');
const OBJECT_NOT_FOUND = { message: 'Object not found', status: 400, statusCode: '404' };
const MKEY = (ws) => `${OWNER}/${ws}/__manifest__.json`;

/** 가짜 저장소 — lost(k)가 참이면 info는 있다고 하는데 본문 GET은 'Object not found'(운영 사고 모양). staleGet은 CDN 옛 판. */
function storage() {
  const store = new Map();
  const state = {};
  const ops = [];
  const bucket = {
    async download(k) {
      k = k.split('?')[0]; ops.push(`GET ${k}`);
      if (state.lost?.(k)) return { data: null, error: OBJECT_NOT_FOUND };
      const stale = state.staleGet?.(k);
      const b = stale !== undefined ? stale : store.get(k);
      return b ? { data: { arrayBuffer: async () => new Uint8Array(b).buffer }, error: null } : { data: null, error: OBJECT_NOT_FOUND };
    },
    async info(k) {
      k = k.split('?')[0]; ops.push(`INFO ${k}`);
      const b = store.get(k);
      return b ? { data: { etag: `"${md5(b)}"`, version: randomUUID(), size: b.length, lastModified: new Date().toISOString() }, error: null }
        : { data: null, error: OBJECT_NOT_FOUND };
    },
    async upload(k, blob) {
      const b = Buffer.from(await blob.arrayBuffer()); ops.push(`PUT ${k}`);
      store.set(k, b); state.afterUpload?.(k); return { error: null };
    },
    async remove(keys) { for (const k of keys) { ops.push(`DEL ${k}`); store.delete(k); } return { data: [], error: null }; },
    async list() { return { data: [], error: null }; },
  };
  const manifest = (ws) => JSON.parse(openSecretCompat(store.get(MKEY(ws))).toString());
  const puts = (ws) => ops.filter((x) => x === `PUT ${MKEY(ws)}`).length;
  const dels = () => ops.filter((x) => x.startsWith('DEL ')).length;
  return { client: { storage: { from: () => bucket } }, store, state, ops, manifest, puts, dels };
}
async function company(ws, f, n = 3) {
  const dir = join(ROOT, ws, 'vault', 'notes');
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < n; i++) await writeFile(join(dir, `n${i}.md`), `# 노트 ${i}\n`);
  _setSyncClientForTest(f.client);
  const r = await syncCompany(ws, OWNER, false);
  assert.equal(r.failed, 0, '첫 사이클 성공');
  globalThis.__argoManifestKeep?.clear(); // 앱을 다시 켠 기기(운영 사고 — 복구 뒤 재로그인) — 메모리에 둔 매니페스트가 없다
  return dir;
}
/** 6분씩 시계를 넘기며 사이클을 돌린다(실패 대기 최대 5분을 넘긴다). */
async function cycles(ws, n) {
  const out = [];
  for (let i = 0; i < n; i++) { skew += 6 * 60_000; out.push(await syncCompany(ws, OWNER, false)); }
  return out;
}
const localNames = async (dir) => (await readdir(dir)).filter((x) => x.endsWith('.md')).sort();

test('B1 본문 유실이 10분·5번 넘게 이어지면 이 기기 기록으로 매니페스트를 다시 쓴다 — 새 epoch, 로컬·원격 삭제 0, 다음 사이클은 정상', async () => {
  const f = storage(); const ws = 'bl-reseal'; const dir = await company(ws, f);
  const before = f.manifest(ws).files;
  let lost = true;
  f.state.lost = (k) => lost && k === MKEY(ws);
  f.state.afterUpload = (k) => { if (k === MKEY(ws)) lost = false; }; // 새로 쓴 본문은 읽힌다
  const [early] = await cycles(ws, 1);
  assert.equal(early.skipped, 'manifest-stale', '처음에는 종전처럼 보류(옛 판과 구별할 수 없다)');
  assert.equal(f.puts(ws), 1, '보류 중에는 매니페스트를 쓰지 않는다(첫 사이클 1건뿐)');
  const rs = await cycles(ws, 5);
  assert.ok(f.puts(ws) >= 2, `재봉인으로 매니페스트를 다시 썼다: ${JSON.stringify(rs.map((r) => r.skipped ?? 'ran'))}`);
  const m = f.manifest(ws);
  assert.ok(typeof m.epoch === 'string' && m.epoch.length > 4, '새 epoch를 싣는다(다른 기기는 삭제 0으로 합친다)');
  assert.deepEqual(Object.keys(m.files).sort(), Object.keys(before).sort(), '항목은 이 기기 기록 그대로');
  assert.equal(f.dels(), 0, '원격 삭제 0');
  assert.deepEqual(await localNames(dir), ['n0.md', 'n1.md', 'n2.md'], '로컬 삭제 0');
  const next = await cycles(ws, 1);
  assert.equal(next[0].failed, 0); assert.notEqual(next[0].skipped, 'manifest-stale', '다시 쓴 뒤에는 정상 동기화');
  assert.equal(f.dels(), 0);
});

test('B2 장애 중에 고친 파일 — 재봉인 사이클이 올린다', async () => {
  const f = storage(); const ws = 'bl-edit'; const dir = await company(ws, f);
  let lost = true;
  f.state.lost = (k) => lost && k === MKEY(ws);
  f.state.afterUpload = (k) => { if (k === MKEY(ws)) lost = false; };
  await writeFile(join(dir, 'n1.md'), '# 노트 1 — 장애 중에 고침\n');
  await cycles(ws, 7);
  assert.equal(lost, false, '재봉인했다');
  const h = createHash('sha1').update(Buffer.from('# 노트 1 — 장애 중에 고침\n')).digest('hex').slice(0, 16);
  assert.equal(f.manifest(ws).files['vault/notes/n1.md'].h, h, '고친 내용이 원격 항목에 들어갔다');
  assert.equal(await readFile(join(dir, 'n1.md'), 'utf8'), '# 노트 1 — 장애 중에 고침\n', '로컬 고친 내용 그대로');
});

test('B3 CDN 옛 판(본문은 받히지만 MD5가 다름)은 아무리 이어져도 재봉인하지 않는다', async () => {
  const f = storage(); const ws = 'bl-stale'; await company(ws, f);
  const putsBefore = f.puts(ws);
  f.state.staleGet = (k) => (k === MKEY(ws) ? Buffer.from('{"files":{}}') : undefined);
  const rs = await cycles(ws, 8);
  assert.ok(rs.every((r) => r.skipped === 'manifest-stale' || r.skipped === 'retry-backoff'), JSON.stringify(rs.map((r) => r.skipped)));
  assert.equal(f.puts(ws), putsBefore, '덮어쓰지 않는다');
  assert.ok(skew >= MANIFEST_BODY_LOST_MIN_MS, '전제: 10분 넘게 이어졌다');
});

test('B4 이 기기에 동기화 기록이 없으면 다시 쓰지 않는다(무엇이 원격이었는지 모른다)', async () => {
  const f = storage(); const ws = 'bl-nostate'; await company(ws, f);
  const putsBefore = f.puts(ws);
  for (const name of await readdir(join(ROOT, ws))) if (name.startsWith('.sync-state')) await rm(join(ROOT, ws, name), { force: true });
  f.state.lost = (k) => k === MKEY(ws);
  const errs = [];
  for (let i = 0; i < 8; i++) { skew += 6 * 60_000; try { await syncCompany(ws, OWNER, false); } catch (e) { errs.push(String(e.message)); } }
  assert.ok(errs.some((m) => m.includes('동기화 기록이 없어')), `보류 사유가 오류로 남는다(다른 매니페스트 읽기 실패와 같은 실패 대기): ${errs[0] ?? '없음'}`);
  assert.equal(f.puts(ws), putsBefore, '매니페스트를 쓰지 않는다');
  assert.equal(f.dels(), 0);
});

test('B5 재봉인 차례 직전에 원격이 회복됐다(다른 기기가 정상 판을 올림) — 덮지 않고 그 판을 읽는다(분리 검수 M1)', async () => {
  const { sealSecret } = await import('../src/secretbox.mjs');
  const f = storage(); const ws = 'bl-recover'; const dir = await company(ws, f);
  let lost = true;
  f.state.lost = (k) => lost && k === MKEY(ws);
  for (let i = 0; i < 5; i++) { skew += 3 * 60_000; await syncCompany(ws, OWNER, false); } // 5번 보류(15분) — 다음 사이클이 재봉인 차례
  const putsBefore = f.puts(ws);
  const x = Buffer.from('# 다른 기기\n');
  f.store.set(`${OWNER}/${ws}/vault/notes/X.md`, sealSecret(x));
  const files = { ...JSON.parse(openSecretCompat(f.store.get(MKEY(ws))).toString()).files,
    'vault/notes/X.md': { m: Date.now(), s: x.length, h: createHash('sha1').update(x).digest('hex').slice(0, 16) } };
  f.store.set(MKEY(ws), sealSecret(Buffer.from(JSON.stringify({ files, epoch: 'other-epoch' }))));
  lost = false; // 회복
  await cycles(ws, 1);
  const m = f.manifest(ws);
  assert.ok('vault/notes/X.md' in m.files, `다른 기기 항목이 원격에 남는다(재봉인으로 덮지 않음) — PUT ${f.puts(ws) - putsBefore}건`);
  assert.equal(await readFile(join(dir, 'X.md'), 'utf8'), '# 다른 기기\n', '다른 기기 파일을 받았다');
  assert.equal(f.dels(), 0);
});

test('B6 기록이 없어 보류한 회사 — 원격이 회복되면 앱을 다시 켜지 않아도 정상 동기화로 돌아온다(분리 검수 M3)', async () => {
  const f = storage(); const ws = 'bl-norec-recover'; const dir = await company(ws, f);
  for (const name of await readdir(join(ROOT, ws))) if (name.startsWith('.sync-state')) await rm(join(ROOT, ws, name), { force: true });
  let lost = true;
  f.state.lost = (k) => lost && k === MKEY(ws);
  for (let i = 0; i < 8; i++) { skew += 6 * 60_000; try { await syncCompany(ws, OWNER, false); } catch { /* 보류 */ } }
  lost = false;
  const rs = [];
  for (let i = 0; i < 3; i++) { skew += 6 * 60_000; try { rs.push(await syncCompany(ws, OWNER, false)); } catch (e) { rs.push({ err: String(e.message) }); } }
  assert.ok(rs.some((r) => !r.err && !r.skipped && r.failed === 0), `회복 뒤 정상 사이클이 돈다: ${JSON.stringify(rs)}`);
  assert.deepEqual(await localNames(dir), ['n0.md', 'n1.md', 'n2.md'], '로컬 삭제 0');
  assert.equal(f.dels(), 0);
});
