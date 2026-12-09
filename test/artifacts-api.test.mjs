// 아티팩트 API(유건 2026-12-08 「Aimee 참고해서 '아티팩트' 새로 만들어줘.」) — 실제 라우트를 임시 ARGO_ROOT로 부른다.
// 잠그는 것: ① 첨부(upload)·산출물(made) 판정과 크루·팀·대화 제목 ② 제외 규칙(숨김·자격 파일·개발 폴더·임시·_imported·기억 문서·vault 밖)
// ③ 심링크·경로 탈출이 새지 않음 ④ 돌려준 rel은 files 라우트로 그대로 열린다 ⑤ 커서 페이지 ⑥ 표지(폴더·휴지통)는 원본을 건드리지 않고,
// 되풀이해도 같은 결과이며, 사라진 파일의 표지는 쓸 때 정리된다 ⑦ 표지 파일은 기기 사이에 동기화된다(EXCLUDE 밖)
// ⑧ 무작위 vault 500개 성질 시험 ⑨ 2,000개 파일 회사의 목록 시간 측정.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, rm, readdir, lstat, realpath, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { register } from 'node:module';
import { mkdtemp } from './helpers/tmp.mjs';

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-artifacts-api-'));
for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[key]; // 인증 꺼짐 — 로컬 1인 모드
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
globalThis.__argoScheduler = true; globalThis.__argoGateway = true;
const OUTSIDE = await mkdtemp(join(tmpdir(), 'argo-artifacts-outside-'));
await writeFile(join(OUTSIDE, 'secret.txt'), 'outside-secret');

const { createCompany, paths } = await import('../src/workspace.mjs');
const core = await import('../src/artifact-list.mjs');
const route = await import('../app/api/companies/[ws]/artifacts/route.js');
const folders = await import('../app/api/companies/[ws]/artifacts/folders/route.js');
const files = await import('../app/api/companies/[ws]/files/route.js');
const { isSecretNameRel } = await import('../src/secretbox.mjs');

const req = (ws, path, { method = 'GET', body, headers = {} } = {}) => new Request(`http://localhost/api/companies/${ws}${path}`, {
  method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const ctx = (ws) => ({ params: Promise.resolve({ ws }) });
const list = async (ws, q = '') => { const r = await route.GET(req(ws, `/artifacts${q}`), ctx(ws)); return { status: r.status, body: await r.json() }; };
const patch = async (ws, body, headers) => { const r = await route.PATCH(req(ws, '/artifacts', { method: 'PATCH', body, headers }), ctx(ws)); return { status: r.status, body: await r.json() }; };
const mkFolder = async (ws, name, headers) => { const r = await folders.POST(req(ws, '/artifacts/folders', { method: 'POST', body: { name }, headers }), ctx(ws)); return { status: r.status, body: await r.json() }; };
const open = (ws, rel) => files.GET(new Request(`http://localhost/api/companies/${ws}/files?rel=${encodeURIComponent(rel)}`), ctx(ws));
const put = async (ws, rel, body = rel) => { const abs = join(paths(ws).vault, rel); await mkdir(join(abs, '..'), { recursive: true }); await writeFile(abs, body); return abs; };
const sha = async (abs) => createHash('sha256').update(await readFile(abs)).digest('hex');

// ─── 사례 회사 ───
const WS = 'art-co';
await createCompany(WS, '아티팩트', 'owner', null, 'ko');
const P = paths(WS);
await writeFile(join(P.agents, 'nova.md'), '---\nname: 노바\nrole: 리서처\nteam: 마케팅\n---\n# 노바\n');
await writeFile(join(P.agents, 'max.md'), '---\nname: 맥스\nrole: 개발\n---\n# 맥스\n'); // 팀 없음
const KEEP = {
  'files/k1-사진 1.png': 'upload-chat', // 대화 첨부(노바)
  'files/inbox-보고서.pdf': 'upload-plain', // 대화 기록 없는 첨부(텔레그램 수신 등)
  'projects/20261208_리서치/요약 v1.2.md': 'made-chat', // 노바가 만든 것(대화 기록)
  'projects/20261208_리서치/표.xlsx': 'made-plain', // 기록 없는 산출물
  'projects/20261208_리서치/데모.mov': 'made-archive', // 보관 대화(제목 있음)
  'projects/회의/결정.docx': 'made-room', // 회의실에서 맥스가 만든 것
  'files/agent-made.csv': 'made-in-files', // 에이전트가 files/에 만든 것
  'projects/a/b/c/d/깊은 파일.txt': 'nested',
};
for (const rel of Object.keys(KEEP)) await put(WS, rel);
const EXCLUDED = [
  'files/.env', 'files/.env.local', 'projects/x/.env.production', 'projects/x/.hidden/a.png', 'projects/.dot/a.png', 'files/.DS_Store',
  'projects/x/id_rsa', 'projects/x/server.key', 'projects/x/cert.pem', 'projects/x/credentials.json', 'projects/x/service-account-prod.json', 'projects/x/secrets.yaml', 'projects/x/tokens.json',
  'projects/x/node_modules/lib/index.js', 'projects/x/__pycache__/a.pyc', 'projects/x/.git/config', 'projects/x/chrome_profile1/Cookies',
  'projects/x/_tmp_row0.txt', 'projects/x/_build_tmp.pdf', 'files/msgr2-turn/a.png', 'projects/x/보고서..pdf',
  '_imported/report.md', '_imported/unsorted/a.png', 'journal/2026-12-08.md', 'notes/메모.md', 'conversations/2026-12-08T00-00-00.md', 'org/o/rules/a.md', 'misc/a.png',
];
for (const rel of EXCLUDED) await put(WS, rel);
await writeFile(join(P.root, 'stray.png'), 'outside-vault'); // vault 밖(회사 루트)
await symlink(join(OUTSIDE, 'secret.txt'), join(P.vault, 'projects', 'link-out.txt'));
await symlink(OUTSIDE, join(P.vault, 'projects', 'dir-out'));
await symlink(join(P.vault, 'projects', '20261208_리서치', '표.xlsx'), join(P.vault, 'files', 'link-in.xlsx')); // vault 안을 가리켜도 링크는 넣지 않는다(중복·우회 방지)
// 대화 기록
await mkdir(join(P.chats, '.archive'), { recursive: true });
await writeFile(join(P.chats, 'nova.json'), JSON.stringify({ sessionId: null, title: '시장 조사', messages: [
  { who: 'user', text: '이 사진 봐줘', ts: 1000, attachments: [{ rel: 'files/k1-사진 1.png', name: '사진 1.png', mime: 'image/png', isImage: true }] },
  { who: 'crew', text: '요약했어요', ts: 2000, artifacts: ['projects/20261208_리서치/요약 v1.2.md', 'files/agent-made.csv', 'projects/x/server.key', 'files/k1-사진 1.png'] },
] }));
await writeFile(join(P.chats, '.archive', 'nova-1700000000000.json'), JSON.stringify({ title: '지난 데모', messages: [
  { who: 'user', text: '데모 영상 만들어', ts: 500 }, { who: 'crew', text: '완료', ts: 600, artifacts: ['projects/20261208_리서치/데모.mov'] },
] }));
await writeFile(join(P.chats, 'room-main.json'), JSON.stringify({ messages: [
  { who: 'user', text: '회의', ts: 700, attachments: [{ rel: 'files/inbox-보고서.pdf' }] },
  { who: 'max', text: '정리', ts: 800, artifacts: ['projects/회의/결정.docx'] },
] }));
await writeFile(join(P.chats, '.archive', '_room-1700000000001.json'), JSON.stringify({ messages: [
  { who: 'nova', text: '지난 회의 산출', ts: 650, artifacts: ['projects/a/b/c/d/깊은 파일.txt'] },
] })); // 지난 회의(room.mjs MEETING_RE) — 줄의 who가 만든 크루
await writeFile(join(P.chats, 'nova.conflict-dev-1.json'), JSON.stringify({ messages: [{ who: 'crew', ts: 9999, artifacts: ['projects/20261208_리서치/표.xlsx'] }] })); // 충돌 사본은 출처가 아니다

test('사례: 첨부·산출물 판정, 크루·팀·대화 제목', async () => {
  const { status, body } = await list(WS);
  assert.equal(status, 200);
  const by = new Map(body.items.map((it) => [it.rel, it]));
  assert.deepEqual([...by.keys()].sort(), Object.keys(KEEP).sort(), '보이는 것 = 남길 것(제외·링크·vault 밖 0)');
  const a = by.get('files/k1-사진 1.png');
  assert.deepEqual({ s: a.source, slug: a.slug, team: a.team, t: a.threadTitle, kind: a.kind, ext: a.ext, name: a.name }, { s: 'upload', slug: 'nova', team: '마케팅', t: '시장 조사', kind: 'image', ext: 'png', name: 'k1-사진 1.png' }, '뒤 답이 같은 첨부를 산출물로 되짚어도 첨부');
  const m = by.get('projects/20261208_리서치/요약 v1.2.md');
  assert.deepEqual([m.source, m.slug, m.team, m.threadTitle, m.kind], ['made', 'nova', '마케팅', '시장 조사', 'doc']);
  const plainU = by.get('files/inbox-보고서.pdf');
  assert.deepEqual([plainU.source, plainU.slug, plainU.threadTitle, plainU.kind], ['upload', undefined, undefined, 'pdf'], '회의실 첨부 — 누구에게 준 것인지 모른다');
  const plainM = by.get('projects/20261208_리서치/표.xlsx');
  assert.deepEqual([plainM.source, plainM.slug, plainM.kind], ['made', undefined, 'data'], '충돌 사본의 기록은 쓰지 않는다');
  const arch = by.get('projects/20261208_리서치/데모.mov');
  assert.deepEqual([arch.slug, arch.threadTitle, arch.kind], ['nova', '지난 데모', 'video']);
  const room = by.get('projects/회의/결정.docx');
  assert.deepEqual([room.source, room.slug, room.team, room.threadTitle], ['made', 'max', undefined, undefined], '팀 없는 크루는 team 생략');
  assert.equal(by.get('files/agent-made.csv').source, 'made', 'files/라도 에이전트가 만든 기록이면 made');
  const old = by.get('projects/a/b/c/d/깊은 파일.txt');
  assert.deepEqual([old.source, old.slug, old.threadTitle], ['made', 'nova', undefined], '지난 회의 보관의 산출물도 크루 귀속(검수 LOW-3)');
  for (const it of body.items) { assert.equal(typeof it.size, 'number'); assert.ok(it.mtime > 1e12, 'mtime은 ms'); assert.equal(Number.isInteger(it.mtime), true); }
  assert.deepEqual(body.folders, []); assert.equal(body.total, Object.keys(KEEP).length); assert.equal(body.next, undefined);
});

test('사례: 돌려준 rel은 files 라우트로 그대로 열린다(200·원본 바이트), 제외한 것은 이 목록으로 노출되지 않는다', async () => {
  const { body } = await list(WS);
  for (const it of body.items) {
    const r = await open(WS, it.rel);
    assert.equal(r.status, 200, it.rel);
    assert.equal(Buffer.from(await r.arrayBuffer()).toString(), it.rel);
  }
  for (const rel of EXCLUDED) assert.equal(core.listableRel(rel), false, `제외 규칙: ${rel}`);
});

test('사례: 경로 탈출·심링크 — 구역 폴더 자체가 vault 밖 링크여도 들어가지 않는다', async () => {
  const W2 = 'art-link';
  await createCompany(W2, '링크', 'owner', null, 'ko');
  const v = paths(W2).vault;
  await rm(join(v, 'files'), { recursive: true, force: true });
  await symlink(OUTSIDE, join(v, 'files'));
  await mkdir(join(v, 'projects'), { recursive: true });
  await symlink(join(OUTSIDE, 'secret.txt'), join(v, 'projects', 'a.txt'));
  const { body } = await list(W2);
  assert.deepEqual(body.items, []);
  for (const rel of ['files/secret.txt', 'projects/a.txt', 'projects/../../company.json', '../company.json', 'projects/x/../../../etc/hosts', '/etc/hosts', 'projects\\..\\x']) {
    assert.equal(await core.artifactExists(v, rel), false, rel);
    const r = await patch(W2, { rels: [rel], hidden: true });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { updated: [], ignored: [rel] });
  }
});

test('사례: 커서 페이지 — 합치면 전체와 같고 겹치지 않는다, 틀린 커서는 400', async () => {
  const all = (await list(WS)).body.items.map((it) => it.rel);
  for (const limit of [1, 3, 7]) {
    const got = []; let cursor = ''; let pages = 0;
    for (;;) {
      const { body } = await list(WS, `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      got.push(...body.items.map((it) => it.rel)); pages++;
      if (!body.next) break; cursor = body.next;
      assert.ok(pages < 100);
    }
    assert.deepEqual(got, all, `limit=${limit}`);
  }
  const bad = await list(WS, '?cursor=@@@');
  assert.equal(bad.status, 400); assert.equal(bad.body.errorCode, 'artifact_cursor_invalid');
  // 페이지 사이에 새 파일이 생겨도 이미 본 것과 겹치지 않는다(키셋 커서)
  const p1 = (await list(WS, '?limit=2')).body;
  await put(WS, 'projects/new/늦게 생김.png');
  const p2 = (await list(WS, `?limit=100&cursor=${encodeURIComponent(p1.next)}`)).body;
  assert.equal(p2.items.filter((it) => p1.items.some((x) => x.rel === it.rel)).length, 0);
  await rm(join(P.vault, 'projects', 'new'), { recursive: true });
});

test('사례: 표지 — 폴더 만들기·넣기·휴지통·되살리기·빼기, 원본 바이트 불변, 되풀이해도 같음', async () => {
  const rel = 'projects/20261208_리서치/표.xlsx';
  const abs = join(P.vault, rel);
  const before = await sha(abs);
  const c1 = await mkFolder(WS, '  보고  서 ');
  assert.equal(c1.status, 201); assert.equal(c1.body.folder.name, '보고 서'); assert.equal(c1.body.created, true);
  const c2 = await mkFolder(WS, '보고 서');
  assert.equal(c2.status, 200); assert.equal(c2.body.created, false, '같은 이름은 새로 만들지 않는다');
  const c3 = await mkFolder(WS, 'Report'); const c4 = await mkFolder(WS, 'report');
  assert.equal(c3.status, 201); assert.equal(c4.body.created, false, '대소문자만 다른 이름도 같은 폴더'); assert.equal(c4.body.folder.name, 'Report');
  for (const bad of ['', '   ', 'a/b', 'a\\b', '.', '..', 'x'.repeat(61), 'a\u0007b', 42, null]) {
    const r = await mkFolder(WS, bad);
    assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal(r.body.errorCode, 'artifact_folder_name_invalid');
  }
  let r = await patch(WS, { rels: [rel, 'files/없는파일.png', 'notes/메모.md'], folder: '보고 서' });
  assert.deepEqual(r.body, { updated: [rel], ignored: ['files/없는파일.png', 'notes/메모.md'] }, '모르는 rel은 무시하고 알려 준다');
  const tagsFile = join(P.root, core.TAGS_FILE);
  const once = await readFile(tagsFile, 'utf8');
  r = await patch(WS, { rels: [rel], folder: '보고 서' });
  assert.equal(await readFile(tagsFile, 'utf8'), once, '같은 요청을 되풀이해도 표지 파일이 같다');
  let it = (await list(WS)).body.items.find((x) => x.rel === rel);
  assert.equal(it.folder, '보고 서'); assert.equal(it.hidden, undefined);
  r = await patch(WS, { rels: [rel], hidden: true });
  it = (await list(WS)).body.items.find((x) => x.rel === rel);
  assert.equal(it.hidden, true, '휴지통 항목도 목록에 hidden:true로 나온다'); assert.equal(it.folder, '보고 서', '휴지통에 넣어도 폴더 기억');
  r = await patch(WS, { rels: [rel], hidden: false });
  r = await patch(WS, { rels: [rel], folder: null });
  it = (await list(WS)).body.items.find((x) => x.rel === rel);
  assert.equal(it.folder, undefined); assert.equal(it.hidden, undefined);
  assert.deepEqual(JSON.parse(await readFile(tagsFile, 'utf8')).tags, {}, '표지가 비면 항목을 지운다');
  assert.equal(await sha(abs), before, '원본 바이트 불변');
  assert.ok((await lstat(abs)).isFile());
  const unknown = await patch(WS, { rels: [rel], folder: '없는 폴더' });
  assert.equal(unknown.status, 404); assert.equal(unknown.body.errorCode, 'artifact_folder_unknown');
  for (const bad of [{}, { rels: [] }, { rels: [rel] }, { rels: 'x', hidden: true }, { rels: [1], hidden: true }, { rels: [rel], hidden: 'yes' }, { rels: [rel], folder: 3 }, { rels: Array(501).fill(rel), hidden: true }]) {
    const b = await patch(WS, bad);
    assert.equal(b.status, 400, JSON.stringify(bad).slice(0, 60)); assert.equal(b.body.errorCode, 'artifact_patch_invalid');
  }
  const g = (await list(WS)).body;
  assert.deepEqual(g.folders.map((f) => f.name), ['보고 서', 'Report']);
});

test('사례: 사라진 파일의 표지는 다음 쓰기에서 정리된다(주기 작업 없음), 그 전에는 목록에 안 보일 뿐', async () => {
  const gone = 'projects/stale/곧 지움.png';
  await put(WS, gone);
  await patch(WS, { rels: [gone], hidden: true });
  const tagsFile = join(P.root, core.TAGS_FILE);
  assert.ok(JSON.parse(await readFile(tagsFile, 'utf8')).tags[gone]);
  await unlink(join(P.vault, gone));
  assert.equal((await list(WS)).body.items.some((x) => x.rel === gone), false);
  assert.ok(JSON.parse(await readFile(tagsFile, 'utf8')).tags[gone], 'GET은 쓰지 않는다');
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], hidden: true });
  assert.equal(JSON.parse(await readFile(tagsFile, 'utf8')).tags[gone], undefined, '쓸 때 정리');
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], hidden: false });
});

test('사례: CSRF — 다른 사이트에서 온 쓰기는 거절, 표지 파일은 그대로', async () => {
  const tagsFile = join(P.root, core.TAGS_FILE);
  const before = await readFile(tagsFile, 'utf8');
  const x = { 'sec-fetch-site': 'cross-site' };
  assert.equal((await patch(WS, { rels: ['files/inbox-보고서.pdf'], hidden: true }, x)).status, 403);
  assert.equal((await mkFolder(WS, '침입', x)).status, 403);
  assert.equal(await readFile(tagsFile, 'utf8'), before);
});

test('표지 파일을 못 읽거나 깨졌으면 쓰기는 멈추고 빈 값으로 덮지 않는다(검수 HIGH-1), 목록은 빈 표지로 보인다', async () => {
  const tagsFile = join(P.root, core.TAGS_FILE);
  await mkFolder(WS, '보존 폴더');
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], folder: '보존 폴더' });
  const good = await readFile(tagsFile, 'utf8');
  const { chmod } = await import('node:fs/promises');
  await chmod(tagsFile, 0o000);
  try {
    if (process.getuid?.() !== 0) {
      const r = await patch(WS, { rels: ['projects/20261208_리서치/표.xlsx'], hidden: true });
      assert.equal(r.status, 500); assert.equal(r.body.errorCode, 'artifact_failed');
      assert.ok(!/EACCES|\/private|\/tmp|artifact-tags/.test(JSON.stringify(r.body)), '경로·시스템 원문 없음');
      const f = await mkFolder(WS, '새 폴더'); assert.equal(f.status, 500);
      assert.equal((await list(WS)).status, 200, '목록은 뜬다');
    }
  } finally { await chmod(tagsFile, 0o600); }
  assert.equal(await readFile(tagsFile, 'utf8'), good, '권한 오류 뒤에도 그대로');
  const broken = '{"v":1,"folders":[{"name":"보존 폴더"';
  await writeFile(tagsFile, broken); // 깨진 내용(쓰다 만 판)
  const g = await list(WS);
  assert.equal(g.status, 200); assert.deepEqual(g.body.folders, []);
  assert.equal(await readFile(tagsFile, 'utf8'), broken, 'GET은 깨진 파일을 옮기거나 고치지 않는다');
  const r2 = await patch(WS, { rels: ['projects/20261208_리서치/표.xlsx'], hidden: true });
  assert.equal(r2.status, 500); assert.equal(r2.body.errorCode, 'artifact_failed');
  const backups = (await readdir(P.root)).filter((n) => n.startsWith(`${core.TAGS_FILE}.corrupt-`));
  assert.equal(backups.length, 1, '쓰기는 깨진 파일을 .corrupt-로 옮기고 멈춘다(동기화 손상 자가 치유가 타게 — 재검수 LOW-1)');
  assert.equal(await readFile(join(P.root, backups[0]), 'utf8'), broken, '증거 보존');
  await assert.rejects(readFile(tagsFile), { code: 'ENOENT' }, '빈 값으로 덮어쓰지 않았다');
  await rm(join(P.root, backups[0]));
  await writeFile(tagsFile, good);
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], folder: null });
});

test('늦은 정리는 이 기기가 단 표지만 — 다른 기기가 단 표지는 이 기기에 파일이 없어도 남긴다(검수 MEDIUM-2)', async () => {
  const tagsFile = join(P.root, core.TAGS_FILE);
  const cur = JSON.parse(await readFile(tagsFile, 'utf8'));
  cur.tags['projects/큰영상/촬영본.mov'] = { hidden: true, dev: 'other-mac-1234' }; // 다른 기기에만 있는 50MB 넘는 영상
  await writeFile(tagsFile, JSON.stringify(cur));
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], hidden: true });
  const after = JSON.parse(await readFile(tagsFile, 'utf8'));
  assert.deepEqual(after.tags['projects/큰영상/촬영본.mov'], { hidden: true, dev: 'other-mac-1234' });
  const { getDeviceId } = await import('../src/workspace.mjs');
  assert.equal(after.tags['files/inbox-보고서.pdf'].dev, await getDeviceId(), '바꾼 표지에 이 기기를 적는다');
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], hidden: false });
  delete after.tags['projects/큰영상/촬영본.mov'];
  const now = JSON.parse(await readFile(tagsFile, 'utf8')); delete now.tags['projects/큰영상/촬영본.mov']; await writeFile(tagsFile, JSON.stringify(now));
});

test('동기화: 표지 파일은 동기화 대상(EXCLUDE·개발 산출물 밖)이고, 다른 기기가 같은 바이트를 받으면 같은 화면이다', async () => {
  const sync = await import('../src/sync.mjs');
  // 다른 회사 상태 파일(approvals.json)과 같은 취급 — 봉투 키가 없는 사이클은 둘 다 보류, 봉투를 끈 구성에서는 둘 다 올라간다
  assert.equal(sync.EXCLUDE(core.TAGS_FILE), sync.EXCLUDE('approvals.json'));
  const prevEnc = process.env.ARGO_ENC_VAULT; process.env.ARGO_ENC_VAULT = '0';
  try { assert.equal(sync.EXCLUDE(core.TAGS_FILE), false); } finally { if (prevEnc === undefined) delete process.env.ARGO_ENC_VAULT; else process.env.ARGO_ENC_VAULT = prevEnc; }
  assert.equal(sync.isDevArtifactRel(core.TAGS_FILE), false);
  assert.equal(sync.isFileLockedRel(core.TAGS_FILE), true, '동기화가 받은 판을 쓸 때 API와 같은 파일 잠금(.lockd)을 잡는다(검수 MEDIUM-1)');
  // 개발 폴더 목록이 sync.mjs와 같다(한쪽만 바뀌면 red)
  for (const n of ['node_modules', '.git', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache', '.pytest_cache', '.mypy_cache', '.playwright-mcp', 'DerivedData', 'chrome_profile2', 'build', 'dist', 'src', 'Default']) {
    assert.equal(core.isDevSeg(n), sync.isDevArtifactSeg(n), n);
  }
  // 기기 B = 같은 vault + 동기화로 받은 표지 파일 바이트
  const B = 'art-co-b';
  await createCompany(B, '기기B', 'owner', null, 'ko');
  for (const rel of Object.keys(KEEP)) await put(B, rel);
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], folder: 'Report' });
  await writeFile(join(paths(B).root, core.TAGS_FILE), await readFile(join(P.root, core.TAGS_FILE)));
  const a = (await list(WS)).body; const b = (await list(B)).body;
  const pick = (x) => x.items.map((it) => [it.rel, it.folder ?? null, it.hidden ?? false]).sort();
  assert.deepEqual(pick(b), pick(a)); assert.deepEqual(b.folders, a.folders);
  await patch(WS, { rels: ['files/inbox-보고서.pdf'], folder: null });
});

// ─── 성질 시험: 무작위 vault 500개 ───
function mulberry32(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const NAME_PARTS = ['보고서', '사진', 'a', 'B', ' ', '  ', '.', '..', '-', '_', '한글 이름', 'v1.2', '%20', '#', '&', '+', '(1)', '😀', 'é', 'node_modules', '.env', '.git', 'id_rsa', 'credentials', '_tmp_', '_build_tmp.'];
const EXTS = ['', '.png', '.pdf', '.md', '.pem', '.key', '.json', '.mov', '.zip', '.txt', '.env', '.local', '.xlsx'];
function randName(rnd) {
  let s = '';
  const n = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) s += NAME_PARTS[Math.floor(rnd() * NAME_PARTS.length)];
  s += EXTS[Math.floor(rnd() * EXTS.length)];
  s = s.replace(/\//g, '');
  return s === '' || s === '.' || s === '..' ? `x${s}x` : s;
}
const oracleOk = (rel) => {
  const parts = rel.split('/');
  return ['files', 'projects'].includes(parts[0]) && !rel.includes('..') && !rel.includes('\\')
    && parts.every((p) => p && !p.startsWith('.') && p !== 'node_modules' && p !== '.git')
    && !parts.at(-1).startsWith('_tmp_') && !parts.at(-1).startsWith('_build_tmp.') && !isSecretNameRel(rel)
    && !(parts[0] === 'files' && parts[1] === 'msgr2-turn');
};

test('성질: 무작위 vault 500개 — 돌려준 rel은 vault 안·제외 규칙 밖·files 라우트로 열림·중복 없음·빠짐 없음, 표지 조작은 되풀이해도 같고 원본 불변', { timeout: 600_000 }, async () => {
  const W = 'art-prop';
  await createCompany(W, '성질', 'owner', null, 'ko');
  const v = paths(W).vault;
  const tagsFile = join(paths(W).root, core.TAGS_FILE);
  await mkFolder(W, '폴더A'); await mkFolder(W, '폴더 B');
  const rnd = mulberry32(20261208);
  let totalItems = 0; let totalOpened = 0;
  for (let iter = 0; iter < 500; iter++) {
    for (const r of ['files', 'projects', '_imported', 'notes']) await rm(join(v, r), { recursive: true, force: true });
    const expected = new Set();
    const nFiles = 1 + Math.floor(rnd() * 20);
    for (let i = 0; i < nFiles; i++) {
      const root = ['files', 'projects', 'projects', 'files', '_imported', 'notes'][Math.floor(rnd() * 6)];
      const depth = Math.floor(rnd() * 4);
      const segs = [root]; for (let d = 0; d < depth; d++) segs.push(randName(rnd));
      segs.push(randName(rnd));
      const rel = segs.join('/');
      const abs = join(v, ...segs);
      try { await mkdir(join(abs, '..'), { recursive: true }); await writeFile(abs, `c:${rel}`); } catch { continue; } // 같은 이름 파일/폴더 충돌 등은 건너뜀
      if (oracleOk(rel)) expected.add(rel);
      if (rnd() < 0.25) { // 심링크 — vault 밖 파일·폴더, vault 안 파일
        const target = [join(OUTSIDE, 'secret.txt'), OUTSIDE, abs][Math.floor(rnd() * 3)];
        try { await symlink(target, join(abs, '..', `ln-${i}${['', '.png', '.pdf'][i % 3]}`)); } catch { /* 이미 있음 */ }
      }
    }
    // 파일 쓰기 충돌로 나중에 폴더가 된 경로 등을 걸러 실제 일반 파일만 기대값으로
    for (const rel of [...expected]) { try { const st = await lstat(join(v, rel)); if (!st.isFile()) expected.delete(rel); } catch { expected.delete(rel); } }
    // 상위 폴더 이름이 제외 규칙에 걸리면 오라클이 이미 뺐다. 심링크 폴더 아래로는 만들지 않았다.
    const { status, body } = await list(W, '?limit=5000');
    assert.equal(status, 200);
    const rels = body.items.map((it) => it.rel);
    assert.equal(new Set(rels).size, rels.length, `iter ${iter} 중복`);
    const vr = await realpath(v);
    for (const rel of rels) {
      assert.ok(oracleOk(rel), `iter ${iter} 제외 규칙 위반: ${rel}`);
      assert.ok((await realpath(join(v, rel))).startsWith(vr + sep), `iter ${iter} vault 밖: ${rel}`);
      assert.ok(!(await lstat(join(v, rel))).isSymbolicLink(), `iter ${iter} 링크: ${rel}`);
      { const r = await open(W, rel); assert.equal(r.status, 200, `iter ${iter} 안 열림: ${rel}`); totalOpened++; }
    }
    assert.deepEqual([...rels].sort(), [...expected].sort(), `iter ${iter} 빠짐/남음`);
    totalItems += rels.length;
    // 표지 조작 — 해시 전후 불변 + 같은 조작 두 번은 같은 결과
    if (rels.length) {
      const hashes = new Map(); for (const rel of rels) hashes.set(rel, await sha(join(v, rel)));
      const pickN = rels.filter(() => rnd() < 0.5);
      const ops = [{ folder: '폴더A' }, { folder: '폴더 B' }, { folder: null }, { hidden: true }, { hidden: false }, { folder: '폴더A', hidden: true }];
      const op = ops[Math.floor(rnd() * ops.length)];
      const bodyOp = { rels: [...pickN, 'projects/없는/파일.png'], ...op };
      const r1 = await patch(W, bodyOp); assert.equal(r1.status, 200);
      const s1 = await readFile(tagsFile, 'utf8').catch(() => '');
      const r2 = await patch(W, bodyOp);
      assert.deepEqual(r2.body, r1.body); assert.equal(await readFile(tagsFile, 'utf8').catch(() => ''), s1, `iter ${iter} 되풀이 불변`);
      for (const [rel, h] of hashes) assert.equal(await sha(join(v, rel)), h, `iter ${iter} 원본 바뀜: ${rel}`);
      const after = (await list(W, '?limit=5000')).body.items;
      for (const it of after) if (pickN.includes(it.rel)) {
        if ('folder' in op) assert.equal(it.folder ?? null, op.folder, `iter ${iter} folder`);
        if ('hidden' in op) assert.equal(it.hidden ?? false, op.hidden, `iter ${iter} hidden`);
      }
      assert.deepEqual(after.map((x) => x.rel).sort(), [...rels].sort(), '표지는 목록 구성을 바꾸지 않는다');
    }
  }
  console.log(`# 성질 시험: 500 트리, 항목 ${totalItems}개, files 라우트 열기 ${totalOpened}회`);
  assert.ok(totalItems > 1000, '충분한 표본');
});

test('측정: 파일 2,000개 + 대화 40개 회사의 목록 시간(첫 호출·두 번째 호출)', { timeout: 120_000 }, async () => {
  const W = 'art-big';
  await createCompany(W, '큰 회사', 'owner', null, 'ko');
  const rels = [];
  for (let i = 0; i < 2000; i++) {
    const rel = i % 3 === 0 ? `files/up-${i}.png` : `projects/2026120${i % 9}_작업${i % 40}/산출물 ${i}.${['pdf', 'md', 'xlsx', 'png'][i % 4]}`;
    rels.push(rel); await put(W, rel, 'x'.repeat(100));
  }
  for (let c = 0; c < 40; c++) {
    const msgs = [];
    for (let k = 0; k < 50; k++) msgs.push({ who: k % 2 ? 'crew' : 'user', text: 'x'.repeat(200), ts: k, ...(k % 2 ? { artifacts: [rels[(c * 50 + k) % 2000]] } : { attachments: [{ rel: rels[(c * 50 + k) % 2000] }] }) });
    await writeFile(join(paths(W).chats, `crew${c}.json`), JSON.stringify({ title: `대화 ${c}`, messages: msgs }));
  }
  const t0 = performance.now(); const r1 = await list(W, '?limit=5000'); const t1 = performance.now();
  const r2 = await list(W, '?limit=5000'); const t2 = performance.now();
  const r3 = await list(W); const t3 = performance.now();
  assert.equal(r1.body.items.length, 2000); assert.equal(r2.body.items.length, 2000);
  assert.equal(r3.body.items.length, 1000); assert.ok(r3.body.next, '기본 1,000개 넘으면 next');
  const bytes = JSON.stringify(r1.body).length;
  console.log(`# 측정: 첫 호출 ${(t1 - t0).toFixed(0)}ms, 두 번째 ${(t2 - t1).toFixed(0)}ms, 기본 limit ${(t3 - t2).toFixed(0)}ms, 응답 ${(bytes / 1024).toFixed(0)}KB`);
  assert.ok(t1 - t0 < 10_000, '10초 안');
});
