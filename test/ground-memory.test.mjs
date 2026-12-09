// 그라운드 S2~S4 + 화면 API — 실제 라우트(app/api/companies/[ws]/ground/*)와 엔진(src/ground/*)을 임시 회사 폴더에서 돌린다.
//  ① 결정 후보 → 승인·반려·되돌리기·대체(프로필 반영, 장부 한 줄, 지우지 않음)  ② 두 기기 장부 합치기 성질 시험(무작위 1500열)
//  ③ ground_query 근거·층·판정(원자료는 참고만)  ④ 색인·검색은 vault 파일을 쓰지 않는다(일괄 재업로드 0)  ⑤ 출처 머리말(S2)
//  ⑥ 트리·파일 API(경로 탈출·점 항목·심링크)  ⑦ 회사 금고(크루 파일 쓰기 차단)·동기화(장부는 올리고 색인 캐시는 안 올림)  ⑧ ARGO_GROUND=0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, stat, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';
import { mkdtemp } from './helpers/tmp.mjs';

const ROOT = await mkdtemp(join(tmpdir(), 'argo-ground-'));
process.env.ARGO_ROOT = ROOT;
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
delete process.env.ARGO_TENANT_OWNER; delete process.env.ARGO_GROUND;
process.env.ARGO_ENC_VAULT = '0'; // 전체 암호화 기본 켜짐 + 시험 환경엔 열쇠가 없어 모든 파일이 이번 사이클 제외로 보인다 — 구조 규칙만 본다
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
const { paths } = await import('../src/workspace.mjs');
const D = await import('../src/ground/decisions.mjs');
const S = await import('../src/ground/search.mjs');
const T = await import('../src/ground/tree.mjs');
const { readBossProfile, saveNote } = await import('../src/memory.mjs');
const { EXCLUDE } = await import('../src/sync.mjs');
const { makeIsForbidden } = await import('../src/permission-gate.mjs');
const decRoute = await import('../app/api/companies/[ws]/ground/decisions/route.js');
const treeRoute = await import('../app/api/companies/[ws]/ground/tree/route.js');
const fileRoute = await import('../app/api/companies/[ws]/ground/file/route.js');
const { API_MSG } = await import('../app/apimsg.mjs');

async function seed(ws) {
  const p = paths(ws);
  for (const d of [p.journal, p.notes, join(p.vault, '내 볼트', '계획')]) await mkdir(d, { recursive: true });
  await writeFile(p.company, JSON.stringify({ name: ws, lang: 'ko' }));
  await writeFile(join(p.journal, '2026-12-01-alpha.md'), '# 2026-12-01 alpha 일지\n\n## 10:00 — 견적\n\n지시: 견적서는 부가세 별도로 보내\n\n알겠습니다. 견적서를 부가세 별도로 보냈습니다.\n');
  await writeFile(join(p.notes, '견적-기준.md'), '# 견적 기준\n\n견적서 부가세는 별도 표기한다.\n');
  await writeFile(join(p.vault, '내 볼트', '계획', '분기.md'), '# 분기 계획\n\n인스타 계정 운영 계획\n');
  await writeFile(join(p.vault, '내 볼트', '계획', '표.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return p;
}
const P = (ws) => ({ params: Promise.resolve({ ws }) });
const call = async (route, ws, { method = 'GET', qs = '', body } = {}) => {
  const res = await route[method](new Request(`http://127.0.0.1/x${qs}`, method === 'GET' ? undefined : { method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }), P(ws));
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
};
async function vaultHashes(p) {
  const out = {};
  const walk = async (dir, rel = '') => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(dir, e.name), r);
      else { const s = await stat(join(dir, e.name)); out[r] = `${createHash('sha256').update(await readFile(join(dir, e.name))).digest('hex')}:${s.mtimeMs}`; }
    }
  };
  await walk(p.vault);
  return out;
}

// ── ① 결정 흐름 ─────────────────────────────────────────────────────────
test('결정 — 후보는 프로필을 바꾸지 않고, 승인하면 그 절에 한 줄, 대체·되돌리기는 상태만 바꾸고 장부는 지우지 않는다', async () => {
  const ws = 'g-flow'; await seed(ws);
  const a = await D.proposeDecision(ws, { slug: 'alpha', section: '결정', what: '  견적서는   부가세 별도 ', topic: '견적-부가세', source: { rel: 'journal/2026-12-01-alpha.md', line: 5, quote: '지시: 견적서는 부가세 별도로 보내' } });
  assert.equal(a.item.status, 'pending'); assert.equal(a.item.what, '견적서는 부가세 별도');
  assert.deepEqual((await readBossProfile(ws)).items, [], '후보만으로는 프로필이 바뀌지 않는다');
  assert.equal((await D.proposeDecision(ws, { slug: 'beta', section: '결정', what: '견적서는 부가세 별도' })).duplicate, true, '같은 문장은 다시 쌓지 않는다');
  const g = await call(decRoute, ws, { qs: '?status=pending' });
  assert.equal(g.status, 200); assert.equal(g.body.items.length, 1); assert.equal(g.body.counts.pending, 1);
  assert.deepEqual(g.body.items[0].source, { rel: 'journal/2026-12-01-alpha.md', line: 5, quote: '지시: 견적서는 부가세 별도로 보내', said_at: null });
  const ap = await call(decRoute, ws, { method: 'POST', body: { op: 'approve', id: a.item.id } });
  assert.equal(ap.status, 200); assert.equal(ap.body.item.status, 'confirmed');
  assert.deepEqual((await readBossProfile(ws)).items, [{ section: '결정', text: '견적서는 부가세 별도' }]);
  const b = await D.proposeDecision(ws, { slug: 'alpha', section: '결정', what: '견적서는 부가세 포함', topic: '견적-부가세', replaces: a.item.id });
  await call(decRoute, ws, { method: 'POST', body: { op: 'approve', id: b.item.id, what: '견적서는 부가세 포함(12월부터)' } });
  const all = (await call(decRoute, ws, { qs: '?status=all' })).body.items;
  assert.deepEqual(all.map((d) => [d.what, d.status]), [['견적서는 부가세 포함(12월부터)', 'confirmed'], ['견적서는 부가세 별도', 'superseded']]);
  assert.equal(all[1].supersededBy, b.item.id);
  assert.deepEqual((await readBossProfile(ws)).items, [{ section: '결정', text: '견적서는 부가세 포함(12월부터)' }], '고친 문장으로 확정, 대체된 줄은 빠진다');
  const rv = await call(decRoute, ws, { method: 'POST', body: { op: 'revert', id: b.item.id, reason: '착오' } });
  assert.equal(rv.body.item.status, 'reverted'); assert.equal(rv.body.item.reason, '착오');
  assert.deepEqual((await readBossProfile(ws)).items, [{ section: '결정', text: '견적서는 부가세 별도' }], '새 결정을 되돌리면 옛 결정이 돌아온다');
  // 상태 오류·형식 오류
  for (const [body, code, st] of [
    [{ op: 'reject', id: b.item.id }, 'ground_decision_state', 409],
    [{ op: 'revert', id: b.item.id }, 'ground_decision_state', 409],
    [{ op: 'approve', id: 'gd_nope0000' }, 'ground_decision_not_found', 404],
    [{ op: 'approve', id: '../x' }, 'ground_decision_not_found', 404],
    [{ op: 'delete', id: a.item.id }, 'ground_bad_request', 400],
    [{ op: 'approve', id: b.item.id, what: 'x'.repeat(301) }, 'ground_what_invalid', 400],
    ['not json', 'ground_bad_request', 400],
  ]) {
    const r = await call(decRoute, ws, { method: 'POST', body });
    assert.equal(r.status, st, JSON.stringify(body)); assert.equal(r.body.errorCode, code, JSON.stringify(body));
    assert.ok(API_MSG[code]?.ko && API_MSG[code]?.en, `${code} 사전`);
  }
  const ledger = (await readdir(D.groundDir(ws))).filter((n) => n.startsWith('ledger.'));
  assert.equal(ledger.length, 1, '이 기기의 장부 파일 하나');
  const rows = (await readFile(join(D.groundDir(ws), ledger[0]), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.t), ['approve', 'approve', 'revert'], '장부는 덧붙이기만 한다(실패한 요청은 줄을 남기지 않는다)');
  // 사용자가 손으로 쓴 프로필 줄은 승인·되돌리기가 건드리지 않는다
  const { writeBossProfile } = await import('../src/memory.mjs');
  await writeBossProfile(ws, [...(await readBossProfile(ws)).items, { section: '취향', text: '짧은 보고' }]);
  await call(decRoute, ws, { method: 'POST', body: { op: 'approve', id: b.item.id } });
  assert.deepEqual((await readBossProfile(ws)).items.map((i) => i.text).sort(), ['견적서는 부가세 포함(12월부터)', '짧은 보고'].sort());
  assert.equal((await D.proposeDecision(ws, { slug: 'a', section: '기분', what: 'x' }).catch((e) => e)).errorCode, 'ground_section_invalid');
});

// ── ② 두 기기 합치기 성질 ────────────────────────────────────────────────
function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];

test('성질 — 두 기기의 대기열·장부 1500열: 파일 읽는 순서와 무관하게 같은 상태, 각 결정 상태는 참조 모델(허용 전이만)과 같다', () => {
  for (let s = 0; s < 1500; s++) {
    const r = prng(0x9A0D + s);
    const ids = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => `gd_${String(i).padStart(8, '0')}`);
    const lines = []; let at = 1000;
    ids.forEach((id, i) => lines.push({ file: `queue.${pick(r, ['mac1', 'mac2'])}.jsonl`, idx: i, row: { t: 'propose', id, at: at++, by: 'a', section: '결정', what: id, ...(i && r() < 0.4 ? { replaces: ids[i - 1] } : {}) } }));
    const n = Math.floor(r() * 10);
    for (let k = 0; k < n; k++) lines.push({ file: `ledger.${pick(r, ['mac1', 'mac2'])}.jsonl`, idx: k, row: { t: pick(r, ['approve', 'reject', 'revert']), id: pick(r, ids), at: at + Math.floor(r() * 3) } });
    // 참조 모델: (at, file, idx) 순서로 허용 전이만
    const model = new Map(ids.map((id) => [id, 'pending']));
    for (const { row } of [...lines].filter((l) => l.row.t !== 'propose').sort((a, b) => a.row.at - b.row.at || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.idx - b.idx)) {
      const cur = model.get(row.id);
      const ok = { approve: ['pending', 'reverted'], reject: ['pending'], revert: ['confirmed'] }[row.t];
      if (ok.includes(cur)) model.set(row.id, { approve: 'confirmed', reject: 'rejected', revert: 'reverted' }[row.t]);
    }
    const shuffled = [...lines].sort(() => r() - 0.5);
    const A = D.foldDecisions(lines), B = D.foldDecisions(shuffled);
    assert.deepEqual(B, A, `seq ${s}: 읽는 순서와 무관`);
    for (const d of A) {
      const m = model.get(d.id);
      if (d.status === 'superseded') {
        assert.equal(m, 'confirmed', `seq ${s} ${d.id}: 대체는 확정된 결정에만`);
        assert.ok(['confirmed', 'superseded'].includes(A.find((x) => x.id === d.supersededBy)?.status), `seq ${s}: 대체한 결정은 확정이거나 다시 대체됨(C→B→A 사슬)`);
        assert.equal(model.get(d.supersededBy), 'confirmed', `seq ${s}: 대체한 결정은 장부상 확정`);
      } else assert.equal(d.status, m, `seq ${s} ${d.id}`);
    }
    assert.equal(A.length, ids.length, '후보는 하나도 잃지 않는다');
  }
});

// ── ③ 검색 ──────────────────────────────────────────────────────────────
test('ground_query — 확정·후보 근거에 파일:줄·날짜, 원자료는 참고로만, 승인된 결정이 확정 근거로 오른다, 엇갈림은 최신 먼저', async () => {
  const ws = 'g-query'; await seed(ws);
  const r1 = await S.groundQuery(ws, '견적서 부가세');
  assert.equal(r1.verdict, 'ok');
  const j = r1.evidence.find((e) => e.rel === 'journal/2026-12-01-alpha.md');
  assert.deepEqual({ line: j.line, layer: j.layer, source: j.source, date: j.date }, { line: 5, layer: 'confirmed', source: 'human_original', date: '2026-12-01' }, '일지의 지시 줄은 확정');
  assert.ok(r1.evidence.every((e) => e.layer !== 'raw'), '원자료는 근거가 아니다');
  assert.equal(r1.rawRefs[0]?.rel, 'journal/2026-12-01-alpha.md'); assert.equal(r1.rawRefs[0]?.line, 7, '일지 본문은 원자료 참고');
  assert.equal((await S.groundQuery(ws, '견적서 부가세', { includeRaw: true })).rawRefs.length, 0);
  assert.equal((await S.groundQuery(ws, '화성 탐사 예산')).verdict, 'insufficient_evidence');
  const a = await D.proposeDecision(ws, { slug: 'a', section: '결정', what: '견적서 부가세 별도', topic: 'vat', source: { rel: 'journal/2026-12-01-alpha.md', line: 5, said_at: 1 } });
  const b = await D.proposeDecision(ws, { slug: 'a', section: '결정', what: '견적서 부가세 포함', topic: 'vat', source: { rel: 'notes/x.md', line: 1, said_at: 2 } });
  const pend = await S.groundQuery(ws, '견적서 부가세 포함');
  assert.equal(pend.evidence.find((e) => e.id === b.item.id)?.layer, 'candidate', '대기 중 후보는 후보 층');
  await D.decide(ws, { op: 'approve', id: a.item.id }); await D.decide(ws, { op: 'approve', id: b.item.id });
  const c = await S.groundQuery(ws, '견적서 부가세');
  assert.equal(c.verdict, 'conflict'); assert.deepEqual(c.conflicts[0].latestFirst, [b.item.id, a.item.id]);
  assert.match(S.renderQuery(c), /^verdict: conflict/);
  assert.match(S.renderQuery(c, 'en'), /conflicts \(newest first\)/);
  // 대체로 정리하면 엇갈림이 아니다
  const n = await D.proposeDecision(ws, { slug: 'a', section: '결정', what: '견적서 부가세 포함 확정', topic: 'vat2', replaces: a.item.id });
  await D.decide(ws, { op: 'revert', id: b.item.id }); await D.decide(ws, { op: 'approve', id: n.item.id });
  assert.notEqual((await S.groundQuery(ws, '견적서 부가세')).verdict, 'conflict');
});

test('검색 — FTS5 캐시와 파일 직접 읽기(캐시 끔)가 같은 근거를 돌려준다', async () => {
  const ws = 'g-engine'; await seed(ws);
  const a = await S.groundQuery(ws, '인스타 계정 운영');
  process.env.ARGO_MEMINDEX = '0';
  try {
    const b = await S.groundQuery(ws, '인스타 계정 운영');
    assert.equal(b.engine, 'scan');
    assert.deepEqual(b.evidence.map((e) => `${e.rel}:${e.line}`).sort(), a.evidence.map((e) => `${e.rel}:${e.line}`).sort());
    assert.equal(b.verdict, a.verdict);
  } finally { delete process.env.ARGO_MEMINDEX; }
  assert.equal(a.engine, 'fts5', '이 런타임(node:sqlite)에는 FTS5가 있다');
  assert.equal(a.evidence[0].source, 'external', '가져온 볼트 문서는 외부 출처 후보');
});

// ── ④ vault를 쓰지 않는다 ────────────────────────────────────────────────
test('일괄 재업로드 0 — 색인·검색·트리·결정 목록은 vault 파일의 내용·수정 시각을 하나도 바꾸지 않는다(동기화가 다시 올릴 파일이 생기지 않는다)', async () => {
  const ws = 'g-noupload'; const p = await seed(ws);
  const before = await vaultHashes(p);
  await new Promise((r) => setTimeout(r, 15));
  await S.groundQuery(ws, '견적서 부가세'); await S.groundQuery(ws, '인스타');
  await T.listTree(ws, ''); await T.listTree(ws, '내 볼트/계획');
  await D.listDecisions(ws, { status: 'all' });
  assert.deepEqual(await vaultHashes(p), before);
  assert.equal(EXCLUDE('.index.sqlite.ground'), true, '검색 캐시는 동기화하지 않는다');
  assert.equal(EXCLUDE('.index.sqlite.ground-wal'), true);
  assert.equal(EXCLUDE('ground/ledger.mac-1.jsonl'), false, '장부·대기열은 다른 기기로 간다');
  assert.equal(EXCLUDE('ground/queue.mac-1.jsonl'), false);
});

// ── ⑤ 출처 머리말 ───────────────────────────────────────────────────────
test('S2 — 사용자가 화면에서 쓴 노트는 source: human_original, 정리 결과는 crew_summary, 출처를 안 주면 머리말에 source가 없다', async () => {
  const ws = 'g-src'; await seed(ws);
  const { file: f1 } = await saveNote(ws, '사용자 노트', '내가 정한 규칙', { create: true, source: 'human_original' });
  const t1 = await readFile(f1, 'utf8');
  assert.match(t1, /^---\nupdated: \d{4}-\d{2}-\d{2}\nsource: human_original\nsaid_at: \d{4}-\d{2}-\d{2}T/);
  assert.equal((await T.listTree(ws, 'notes')).entries.find((e) => e.name === '사용자-노트.md')?.layer, 'confirmed');
  const { file: f2 } = await saveNote(ws, '정리 노트', '요약', { merge: true, source: 'crew_summary' });
  assert.match(await readFile(f2, 'utf8'), /\nsource: crew_summary\n/);
  const { file: f3 } = await saveNote(ws, '그냥 노트', '본문', {});
  assert.doesNotMatch(await readFile(f3, 'utf8'), /source:/);
  process.env.ARGO_GROUND = '0';
  try { const { file: f4 } = await saveNote(ws, '꺼짐 노트', '본문', { source: 'human_original' }); assert.doesNotMatch(await readFile(f4, 'utf8'), /source:/, '끄면 종전 머리말'); }
  finally { delete process.env.ARGO_GROUND; }
});

// ── ⑥ 트리·파일 ─────────────────────────────────────────────────────────
test('트리 — 한 폴더씩, 폴더 먼저·이름순, 점 항목 숨김, md에 층·출처, 경로 탈출·심링크 탈출 거절', async () => {
  const ws = 'g-tree'; const p = await seed(ws);
  await writeFile(join(p.vault, '.hidden.md'), 'x');
  await mkdir(join(p.vault, '.obsidian'), { recursive: true });
  const r = await call(treeRoute, ws);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.entries.map((e) => [e.name, e.type]), [['내 볼트', 'dir'], ['journal', 'dir'], ['notes', 'dir']], '한국어 정렬(한글 먼저)');
  assert.equal(r.body.entries[1].count, 1);
  const sub = await call(treeRoute, ws, { qs: `?dir=${encodeURIComponent('내 볼트/계획')}` });
  assert.deepEqual(sub.body.entries.map((e) => [e.name, e.layer, e.source]), [['분기.md', 'candidate', 'external'], ['표.png', null, null]]);
  const j = await call(treeRoute, ws, { qs: '?dir=journal' });
  assert.equal(j.body.entries[0].layer, 'raw');
  for (const qs of ['?dir=..', '?dir=journal/../..', '?dir=.obsidian', '?dir=journal/2026-12-01-alpha.md']) {
    const x = await call(treeRoute, ws, { qs });
    assert.equal(x.status, 400, qs); assert.equal(x.body.errorCode, 'ground_path_invalid', qs);
  }
  assert.equal((await call(treeRoute, ws, { qs: '?dir=없는폴더' })).body.errorCode, 'ground_dir_not_found');
  const out = await mkdtemp(join(tmpdir(), 'argo-ground-out-'));
  await writeFile(join(out, 'secret.txt'), 'outside');
  await symlink(out, join(p.vault, '밖'));
  assert.equal((await call(treeRoute, ws, { qs: `?dir=${encodeURIComponent('밖')}` })).body.errorCode, 'ground_path_invalid', '심링크로 vault 밖을 열지 않는다');
  assert.equal((await call(fileRoute, ws, { qs: `?rel=${encodeURIComponent('밖/secret.txt')}` })).status, 404);
  const png = await call(fileRoute, ws, { qs: `?rel=${encodeURIComponent('내 볼트/계획/표.png')}` });
  assert.equal(png.status, 200); assert.equal(png.headers.get('content-type'), 'image/png'); assert.equal(png.headers.get('x-content-type-options'), 'nosniff');
  await writeFile(join(p.vault, '내 볼트', 'x.html'), '<script>alert(1)</script>');
  const html = await call(fileRoute, ws, { qs: `?rel=${encodeURIComponent('내 볼트/x.html')}` });
  assert.equal(html.headers.get('content-type'), 'application/octet-stream', 'html은 페이지로 열지 않는다');
  assert.match(html.headers.get('content-disposition'), /^attachment;/);
  assert.equal((await call(fileRoute, ws, { qs: '?rel=../company.json' })).status, 404);
});

// ── ⑦ 금고·⑧ 스위치 ─────────────────────────────────────────────────────
test('회사 금고 — 크루는 ground/ 장부·대기열 파일을 직접 쓰지 못한다(승인 위조 차단), vault 노트는 그대로 쓸 수 있다', async () => {
  const ws = 'g-gate'; const p = await seed(ws);
  const forbidden = makeIsForbidden(p.root);
  assert.equal(await forbidden(join(p.root, 'ground', 'ledger.mac-1.jsonl')), true);
  assert.equal(await forbidden(join(p.root, 'ground', 'queue.x.jsonl')), true);
  assert.equal(await forbidden(join(p.root, 'GROUND', 'ledger.x.jsonl')), true, '대소문자 변형');
  assert.equal(await forbidden(join(p.vault, 'notes', 'x.md')), false);
});

test('ARGO_GROUND=0 — 결정 GET은 빈 목록·off, POST는 404 ground_off', async () => {
  const ws = 'g-off'; await seed(ws);
  await D.proposeDecision(ws, { slug: 'a', section: '결정', what: 'x' });
  process.env.ARGO_GROUND = '0';
  try {
    const g = await call(decRoute, ws);
    assert.deepEqual({ n: g.body.items.length, off: g.body.off, p: g.body.counts.pending }, { n: 0, off: true, p: 0 });
    const r = await call(decRoute, ws, { method: 'POST', body: { op: 'approve', id: 'gd_00000000' } });
    assert.equal(r.status, 404); assert.equal(r.body.errorCode, 'ground_off');
  } finally { delete process.env.ARGO_GROUND; }
});
