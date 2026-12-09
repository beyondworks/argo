// 옵시디언 임포트 회귀 테스트 — 계약: ① 원본 볼트 무수정 ② 기존 데이터 불덮기(접미 번호)
// ③ 증류 불가는 미분류 보존+이유 ④ 위키링크는 임포트된 타깃으로 재작성, 모르는 타깃은 원문 보존
// ⑤ 재실행은 변화분만(manifest). 설계 정본: docs/obsidian-import-design.md
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, utimes, symlink, stat, rm } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-obs-'));
process.env.HOME = process.env.USERPROFILE = await mkdtemp(join(tmpdir(), 'argo-obshome-'));
const { classifyVaultEntry, sanitizeSegment, treeSegment, rewriteLinks, importObsidianVault, MAX_FILE_BYTES } = await import('../src/obsidian-import.mjs');

test('classifyVaultEntry: 설계 표의 분류 규칙', () => {
  assert.deepEqual(classifyVaultEntry('.obsidian/app.json'), { dest: 'skip', reason: 'config' });
  assert.deepEqual(classifyVaultEntry('a/.trash/x.md'), { dest: 'skip', reason: 'config' });
  // 들여오는 방향의 시크릿 계약(분리 검수 CRITICAL-1/HIGH-1) — Argo 제어파일 basename은 어디서든 미복사
  assert.deepEqual(classifyVaultEntry('connections.json'), { dest: 'skip', reason: 'sensitive' });
  assert.deepEqual(classifyVaultEntry('deep/otherco/mcp.json'), { dest: 'skip', reason: 'sensitive' });
  assert.deepEqual(classifyVaultEntry('x/company.json'), { dest: 'skip', reason: 'sensitive' });
  assert.deepEqual(classifyVaultEntry('x/capabilities.json'), { dest: 'skip', reason: 'sensitive' });
  assert.equal(classifyVaultEntry('templates/tpl.md').reason, 'template');
  assert.equal(classifyVaultEntry('서식/템플릿/틀.md').reason, 'template');
  assert.equal(classifyVaultEntry('2026-01-05.md').dest, 'journal');
  assert.equal(classifyVaultEntry('daily/2026-01-06 회의.md').dest, 'journal');
  assert.equal(classifyVaultEntry('Projects/계획.md').dest, 'notes');
  assert.equal(classifyVaultEntry('img/photo.PNG').dest, 'files');
  assert.equal(classifyVaultEntry('drawing.canvas').reason, 'unknown-type');
  assert.equal(classifyVaultEntry('big.pdf', MAX_FILE_BYTES + 1).reason, 'too-large');
});

test('sanitizeSegment: 위키링크·경로 위험 문자 제거, 한글·케이스 보존', () => {
  assert.equal(sanitizeSegment('프로젝트 계획'), '프로젝트-계획');
  assert.equal(sanitizeSegment('a/b\\c:d*e?f"g<h>i|j#k^l[m]n'), 'a-b-c-d-e-f-g-h-i-j-k-l-m-n');
  assert.equal(sanitizeSegment('  .hidden  '), 'hidden');
  assert.equal(sanitizeSegment('***'), 'untitled');
  assert.equal(sanitizeSegment('MixedCase v1.2'), 'MixedCase-v1.2');
});

test('rewriteLinks: 별칭·섹션은 타깃 유지에 흡수, 모르는 타깃은 원문 보존', () => {
  const noteMap = new Map([['계획', 'notes/계획'], ['2026-01-05', 'journal/2026-01-05-imported']]);
  const attMap = new Map([['img.png', 'files/imported/img.png'], ['doc.pdf', 'files/imported/doc.pdf']]);
  const out = rewriteLinks(
    '[[계획]] [[계획|별칭]] [[계획#섹션]] [[folder/계획]] [[2026-01-05]] ![[img.png]] [[doc.pdf]] [[없는노트]]',
    { noteMap, attMap, wsId: 'w1' },
  );
  assert.ok(out.includes('[[notes/계획]] [[notes/계획]] [[notes/계획]] [[notes/계획]]'), '별칭·섹션·폴더 경로 전부 새 rel로');
  assert.ok(out.includes('[[journal/2026-01-05-imported]]'));
  assert.ok(out.includes('![img.png](/api/companies/w1/files?rel=files%2Fimported%2Fimg.png)'), '이미지 임베드 → 인라인 렌더 URL');
  assert.ok(out.includes('[doc.pdf](/api/companies/w1/files?rel=files%2Fimported%2Fdoc.pdf)'), '비이미지 첨부 → 링크');
  assert.ok(out.includes('[[없는노트]]'), '미임포트 타깃은 원문 그대로');
  // 괄호 파일명 — encodeURIComponent가 ()를 안 바꿔 md 링크 문법이 깨진다(검수 LOW-1)
  const out2 = rewriteLinks('![[a)b.png]]', { noteMap: new Map(), attMap: new Map([['a)b.png', 'files/imported/a)b.png']]), wsId: 'w1' });
  assert.ok(out2.includes('%29') && !/\([^)]*\)[^)]*\)/.test(out2), `괄호는 %28/%29로: ${out2}`);
});

async function makeSampleVault() {
  const src = await mkdtemp(join(tmpdir(), 'obs-vault-'));
  await mkdir(join(src, '.obsidian'), { recursive: true });
  await writeFile(join(src, '.obsidian', 'app.json'), '{}');
  await mkdir(join(src, 'daily'), { recursive: true });
  await mkdir(join(src, 'Projects'), { recursive: true });
  await mkdir(join(src, 'templates'), { recursive: true });
  await writeFile(join(src, '2026-01-05.md'), '# 일지\n[[프로젝트 계획]] 참고, ![[img.png]]\n');
  await writeFile(join(src, 'daily', '2026-01-06 회의.md'), '# 회의\n');
  await writeFile(join(src, 'Projects', '프로젝트 계획.md'), '# 계획\n[[2026-01-05]]와 [[없는노트]]\n');
  await writeFile(join(src, 'Projects', 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(src, 'templates', 'tpl.md'), '{{date}}\n');
  await writeFile(join(src, 'empty.md'), '   \n');
  await writeFile(join(src, 'drawing.canvas'), '{"nodes":[]}');
  await writeFile(join(src, 'connections.json'), '{"telegram":{"token":"FAKE-토큰"}}'); // 시크릿 미흡입 계약
  await symlink('/etc/hosts', join(src, 'bad.md'));
  // 옛 노트의 mtime — 임포트가 시간을 보존하는지 본다
  const old = new Date('2024-03-01T09:00:00Z');
  await utimes(join(src, 'Projects', '프로젝트 계획.md'), old, old);
  return src;
}

async function makeCompany(ws) {
  const root = join(process.env.ARGO_ROOT, ws);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'company.json'), JSON.stringify({ id: ws, name: '테스트', lang: 'ko' }));
  return root;
}

// 2026-12-09 그라운드 재설계 — 원래 폴더 구조 그대로 vault/<볼트명>/ 아래(유건 「옵시디언 볼트랑 똑같이 워크트리 형태로 만들면 돼.」).
// 옛 평탄화(notes·journal·files·_imported/unsorted) 시험을 같은 불변 조건(원본 무수정·시크릿 미흡입·시간 보존·지운 사본 미부활·덮지 않음·재실행 중복 없음)으로 바꿨다.
test('importObsidianVault: 원래 트리 그대로 + 링크 재작성 + 모든 형식 제자리 + 리포트', async () => {
  const ws = 'imp-co';
  const root = await makeCompany(ws);
  const src = await makeSampleVault();
  const before = (await readdir(src)).length;
  const vname = basename(src);

  const r = await importObsidianVault(ws, src);
  assert.equal(r.root, `vault/${vname}`, '가져온 자리는 볼트 이름 폴더');
  assert.equal(r.journal, 2, '일지 모양 노트 2건(자리는 원래 폴더)');
  assert.equal(r.notes, 3, '프로젝트 계획·템플릿·빈 노트 — 트리에서는 미분류 없이 제자리');
  assert.equal(r.files, 2, '그림·canvas');
  assert.equal(r.unsorted, 0);
  assert.equal(r.skipped, 2, '심링크 + Argo 제어파일(connections.json)');
  assert.ok(r.skippedItems.some((s) => s.reason === 'sensitive'), '시크릿 미흡입이 리포트에 명시');
  assert.deepEqual(r.filesItems.sort(), ['Projects/img.png', 'drawing.canvas'], '첨부로 무엇이 들어오는지 목록 제공(검수 HIGH-1 UI 축)');
  assert.equal(r.configSkipped, 1, '.obsidian');

  const T = (...x) => join(root, 'vault', vname, ...x);
  for (const f of [['2026-01-05.md'], ['daily', '2026-01-06 회의.md'], ['Projects', '프로젝트 계획.md'], ['Projects', 'img.png'], ['templates', 'tpl.md'], ['empty.md'], ['drawing.canvas']]) {
    assert.ok(existsSync(T(...f)), `원래 자리 그대로: ${f.join('/')}`);
  }
  assert.equal(existsSync(join(root, 'vault', 'notes')), false, '평탄화하지 않는다');
  assert.equal(existsSync(join(root, 'vault', 'journal')), false);

  // 링크 재작성 — Argo 렌더러가 여는 vault 기준 경로로, 이미지 임베드는 기억 트리 파일 URL로, 모르는 타깃 보존
  const jText = await readFile(T('2026-01-05.md'), 'utf8');
  assert.ok(jText.includes(`[[${vname}/Projects/프로젝트 계획]]`), `일지 속 노트 링크: ${jText}`);
  assert.ok(jText.includes(`/ground/file?rel=${encodeURIComponent(`${vname}/Projects/img.png`)}`), `이미지 임베드 → 기억 트리 파일 URL: ${jText}`);
  const n1 = T('Projects', '프로젝트 계획.md');
  const nText = await readFile(n1, 'utf8');
  assert.ok(nText.includes(`[[${vname}/2026-01-05]]`));
  assert.ok(nText.includes('[[없는노트]]'), '미임포트 타깃 원문 보존');

  // 그라운드 층 — 가져온 문서는 후보(외부 출처)
  const { pathLayer } = await import('../src/ground/core.mjs');
  assert.deepEqual(pathLayer(`${vname}/Projects/프로젝트 계획.md`), { layer: 'candidate', source: 'external' });

  // 시간 보존 — 옛 노트가 "오늘 갱신"으로 둔갑하지 않는다
  assert.equal((await stat(n1)).mtime.getTime(), new Date('2024-03-01T09:00:00Z').getTime(), '원본 mtime 복원');

  // 리포트 존재 + 원본 무수정 + 시크릿 미흡입
  assert.ok(r.reportRel && existsSync(join(root, r.reportRel)));
  assert.equal((await readdir(src)).length, before, '소스 볼트에 아무것도 안 생겼다');
  async function grepAll(dir, needle) {
    let hit = false;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) hit = hit || await grepAll(f, needle);
      else if (e.isFile()) hit = hit || (await readFile(f, 'utf8').catch(() => '')).includes(needle);
    }
    return hit;
  }
  assert.equal(await grepAll(join(root, 'vault'), 'FAKE-토큰'), false, 'connections.json 내용이 vault 어디에도 없다');

  // 재실행 — 변화분 없음: 전부 already, 새 파일 0
  const r2 = await importObsidianVault(ws, src);
  assert.equal(r2.already, 7, '배치됐던 7건 전부 이미 가져옴');
  assert.equal(r2.journal + r2.notes + r2.files, 0);
  assert.equal(r2.root, r.root, '같은 소스는 같은 자리');

  // 소스만 바뀌고 앱 사본은 그대로 — 새 원본으로 갱신(앱 사본을 고치지 않았으므로 잃는 것이 없다)
  await writeFile(join(src, 'Projects', '프로젝트 계획.md'), '# 계획 v2\n');
  const r3 = await importObsidianVault(ws, src);
  assert.equal(r3.notes, 1);
  assert.equal(await readFile(n1, 'utf8'), '# 계획 v2\n');

  // 소스도 바뀌고 앱 사본도 고침 — 앱 사본은 그대로 두고 옆에 새 사본(덮지 않음)
  await writeFile(n1, '# 앱에서 고친 계획\n');
  await writeFile(join(src, 'Projects', '프로젝트 계획.md'), '# 계획 v3\n');
  const r4 = await importObsidianVault(ws, src);
  assert.equal(await readFile(n1, 'utf8'), '# 앱에서 고친 계획\n', '앱에서 고친 사본은 덮지 않는다');
  assert.equal(await readFile(T('Projects', '프로젝트 계획-2.md'), 'utf8'), '# 계획 v3\n');
  assert.ok(r4.warnings.some((w) => w.reason === 'kept-edited-copy'));

  // 가져온 트리 안에 사용자가 앱에서 먼저 만든 파일과 같은 이름이 나중에 소스에 생기면 — 사용자 파일을 덮지 않고 옆에 새 사본
  await writeFile(T('새노트.md'), '# 앱에서 만든 노트\n');
  await writeFile(join(src, '새노트.md'), '# 볼트의 새 노트\n');
  await importObsidianVault(ws, src);
  assert.equal(await readFile(T('새노트.md'), 'utf8'), '# 앱에서 만든 노트\n');
  assert.equal(await readFile(T('새노트-2.md'), 'utf8'), '# 볼트의 새 노트\n');
});

test('importObsidianVault: 사용자가 지운 임포트 노트는 재실행이 되살리지 않는다(검수 MED-3)', async () => {
  const ws = 'imp-del';
  const root = await makeCompany(ws);
  const src = await mkdtemp(join(tmpdir(), 'obs-del-'));
  await writeFile(join(src, '싫은노트.md'), '# 싫은 내용\n');
  const r1 = await importObsidianVault(ws, src);
  const target = join(root, ...r1.root.split('/'), '싫은노트.md');
  assert.ok(existsSync(target));
  await rm(target); // 사용자가 앱에서 삭제한 상황
  const r2 = await importObsidianVault(ws, src);
  assert.equal(r2.notes, 0, '재복사 없음');
  assert.equal(existsSync(target), false, '부활 없음');
  assert.ok(r2.skippedItems.some((s) => s.reason === 'user-deleted'), '리포트에 이유 안내');
});

test('importObsidianVault: 같은 파일명 노트 여러 벌 — 원래 폴더에 그대로라 맥락이 남는다(검수 MED-4), 같은 이름 볼트·정해진 자리 이름은 겹치지 않는다', async () => {
  const ws = 'imp-idx';
  const root = await makeCompany(ws);
  const src = await mkdtemp(join(tmpdir(), 'obs-idx-'));
  await mkdir(join(src, 'ProjectA'), { recursive: true });
  await mkdir(join(src, 'ProjectB'), { recursive: true });
  await writeFile(join(src, 'ProjectA', 'index.md'), '# A\n');
  await writeFile(join(src, 'ProjectB', 'index.md'), '# B\n');
  const r = await importObsidianVault(ws, src);
  assert.equal(r.notes, 2);
  assert.equal(await readFile(join(root, ...r.root.split('/'), 'ProjectA', 'index.md'), 'utf8'), '# A\n');
  assert.equal(await readFile(join(root, ...r.root.split('/'), 'ProjectB', 'index.md'), 'utf8'), '# B\n');
  // 이미 같은 이름 폴더가 vault에 있으면(사용자가 만든 폴더) 덮지 않고 접미 번호
  const other = join(await mkdtemp(join(tmpdir(), 'obs-dup-')), basename(src));
  await mkdir(other, { recursive: true });
  await writeFile(join(other, 'x.md'), '# 다른 볼트\n');
  const r2 = await importObsidianVault(ws, other);
  assert.equal(r2.root, `${r.root}-2`, '다른 소스의 같은 이름 볼트는 -2');
  // 볼트 이름이 기억의 정해진 자리(notes 등)와 같으면 층이 섞이지 않게 -vault
  const notesVault = join(await mkdtemp(join(tmpdir(), 'obs-res-')), 'notes');
  await mkdir(notesVault, { recursive: true });
  await writeFile(join(notesVault, 'y.md'), '# y\n');
  assert.equal((await importObsidianVault(ws, notesVault)).root, 'vault/notes-vault');
});

test('importObsidianVault: dryRun은 아무것도 쓰지 않는다', async () => {
  const ws = 'imp-dry';
  const root = await makeCompany(ws);
  const src = await makeSampleVault();
  const r = await importObsidianVault(ws, src, { dryRun: true });
  assert.equal(r.dryRun, true);
  assert.equal(r.journal, 2);
  assert.equal(existsSync(join(root, 'vault')), false, '드라이런은 폴더도 안 만든다');
  assert.equal(existsSync(join(root, 'vault', '_imported')), false);
  assert.equal(existsSync(join(root, '.import.status.json')), false, '상태 파일도 안 쓴다');
});

test('importObsidianVault: 소스 안에 Argo 회사 데이터(company.json)가 있으면 통째로 중단(재검수 MEDIUM-A)', async () => {
  const ws = 'imp-wsmk';
  await makeCompany(ws);
  const src = await mkdtemp(join(tmpdir(), 'obs-wsmk-'));
  await writeFile(join(src, '정상노트.md'), '# 노트\n');
  await mkdir(join(src, 'OldArgoBackup', 'workspaces', 'victimco', 'chats'), { recursive: true });
  await writeFile(join(src, 'OldArgoBackup', 'workspaces', 'victimco', 'company.json'), '{"id":"victimco"}');
  await writeFile(join(src, 'OldArgoBackup', 'workspaces', 'victimco', 'chats', 'room.json'), '{"messages":["대외비"]}');
  await assert.rejects(() => importObsidianVault(ws, src), (e) => e.code === 'contains-workspace', '옛 백업·타 설치본 흡입 차단');
  await assert.rejects(() => importObsidianVault(ws, src, { dryRun: true }), (e) => e.code === 'contains-workspace', '드라이런도 동일');
});

test('importObsidianVault: 보호 구역 소스(안·조상 모두)·회사 부재 거부', async () => {
  await makeCompany('imp-guard');
  await assert.rejects(() => importObsidianVault('imp-guard', process.env.ARGO_ROOT), (e) => e.code === 'protected', '자기 데이터 루트 재귀 임포트 차단');
  // 조상 거부(검수 CRITICAL-1) — WS_ROOT를 "포함하는" 폴더를 고르면 타 회사 자격·대화가 통째로
  // 이 회사 vault로 평문 복사된다(격리 재현됨). validateWorkRoot의 조상 허용 예외를 상속하지 않는다.
  const { dirname: dn } = await import('node:path');
  await assert.rejects(() => importObsidianVault('imp-guard', dn(process.env.ARGO_ROOT)), (e) => e.code === 'protected', 'WS_ROOT 조상 임포트 차단');
  await assert.rejects(() => importObsidianVault('imp-guard', '/no/such/vault'), (e) => e.code === 'not-found');
  const src = await mkdtemp(join(tmpdir(), 'obs-nows-'));
  await assert.rejects(() => importObsidianVault('no-such-ws', src), (e) => e.code === 'no-company');
});

test('importObsidianVault: 이름 정리 뒤 같은 대상이 되는 두 원본은 서로 덮지 않고, 원본·앱 사본이 둘 다 바뀐 파일을 여러 번 가져와도 사본이 늘지 않는다(검수 중간-5·낮음-7)', async () => {
  const ws = 'imp-coll';
  const root = await makeCompany(ws);
  const src = await mkdtemp(join(tmpdir(), 'obs-coll-'));
  // 윈도우 NTFS에서 ':'은 대체 데이터 스트림(ADS)이라 일반 파일로 안 생긴다 — 모든 OS에서 허용되면서 treeSegment 결과가 같은 두 이름('a-b.md'·' a-b.md')으로 충돌을 잠근다
  assert.equal(treeSegment('a:b.md'), 'a-b.md');
  assert.equal(treeSegment(' a-b.md'), 'a-b.md');
  await writeFile(join(src, 'a-b.md'), '첫 노트 A\n');
  await writeFile(join(src, ' a-b.md'), '둘째 노트 B\n');
  const r = await importObsidianVault(ws, src);
  const dir = join(root, ...r.root.split('/'));
  const byName = await Promise.all((await readdir(dir)).filter((n) => n.endsWith('.md')).map(async (n) => [n, await readFile(join(dir, n), 'utf8')]));
  assert.deepEqual(byName.map(([, t]) => t).sort(), ['둘째 노트 B\n', '첫 노트 A\n'], '둘 다 남는다');
  // 원본·앱 사본이 둘 다 바뀜 → 옆에 새 사본 1개, 원본이 그대로면 다시 가져와도 더 늘지 않는다 (readdir 순서와 무관하게 실제 배치된 사본을 고른다)
  const x = join(dir, byName.find(([, t]) => t === '첫 노트 A\n')[0]);
  await writeFile(x, '앱에서 고침\n');
  await writeFile(join(src, 'a-b.md'), '원본 v2\n');
  await importObsidianVault(ws, src); await importObsidianVault(ws, src); await importObsidianVault(ws, src);
  const md = (await readdir(dir)).filter((n) => n.endsWith('.md'));
  assert.equal(md.length, 3, `사본은 하나만 늘었다: ${md}`);
});
