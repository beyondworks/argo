// 기억 탐색기 트리(그라운드 S5) — 옵시디언처럼 실제 폴더 구조 그대로 보이는지 잠근다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalTree, sortEntries, folderLabel, isMd, vaultFileUrl, pendingCount, decisionCounts, decisionAuthor, fmtSaidAt, decisionReplacesText } from '../app/c/[ws]/vault/ground-tree-calc.mjs';

const docs = [
  { rel: 'notes/a.md', title: 'A', mtime: 3 },
  { rel: 'notes/deep/b.md', title: 'B', mtime: 5 },
  { rel: 'journal/2026-12-09-x.md', title: 'J', mtime: 1 },
  { rel: '_imported/MyVault/Projects/p.md', title: 'P', mtime: 2 },
];
const projects = [{ rel: 'projects/20261209_report/out.pdf', title: 'out.pdf', size: 2048, mtime: 4, binary: true }];

test('문서 목록의 경로를 접지 않고 실제 폴더 트리로 만든다(가져온 볼트의 하위 폴더 유지)', () => {
  const { entries } = buildLocalTree(docs, projects);
  assert.deepEqual(sortEntries(entries, 'mtime', { top: true }).map((e) => e.name), ['notes', 'projects', 'journal', '_imported']); // 직전 트리 순서(노트·산출물·일지) 뒤 가져온 볼트
  assert.deepEqual(sortEntries(entries).map((e) => e.name), ['_imported', 'journal', 'notes', 'projects']); // 하위 폴더는 이름순
  const imported = entries.find((e) => e.name === '_imported');
  const vault = imported.entries[0];
  assert.equal(vault.rel, '_imported/MyVault');
  assert.equal(vault.entries[0].rel, '_imported/MyVault/Projects');
  assert.equal(vault.entries[0].entries[0].rel, '_imported/MyVault/Projects/p.md');
  const notes = entries.find((e) => e.name === 'notes');
  assert.equal(notes.count, 2);
  assert.deepEqual(sortEntries(notes.entries).map((e) => `${e.type}:${e.name}`), ['dir:deep', 'file:a.md']);
  const pdf = entries.find((e) => e.name === 'projects').entries[0].entries[0];
  assert.deepEqual([pdf.ext, pdf.size], ['pdf', 2048]);
});

test('같은 rel은 한 번만, 빈 rel은 버린다', () => {
  const { entries } = buildLocalTree([{ rel: 'notes/a.md' }, { rel: 'notes/a.md' }, { rel: '' }, {}], []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entries.length, 1);
  assert.equal(entries[0].count, 1);
});

test('정렬: 폴더 먼저(가나다), 파일은 최근 수정 먼저 또는 이름순, 숨김 파일 제외', () => {
  const list = [
    { name: 'z.md', type: 'file', mtimeMs: 10 }, { name: 'b', type: 'dir' }, { name: 'a.md', type: 'file', mtimeMs: 20 },
    { name: '.obsidian', type: 'dir' }, { name: 'a', type: 'dir' },
  ];
  const sys = [{ name: '_index.md', type: 'file' }, { name: '_index.conflict-Mac-1.md', type: 'file' }, { name: '_imported', type: 'dir' }, { name: 'x.md', type: 'file' }];
  assert.deepEqual(sortEntries(sys, 'name', { top: true }).map((e) => e.name), ['_imported', 'x.md']); // 최상위 시스템 색인은 뺀다
  assert.deepEqual(sortEntries(sys, 'name').map((e) => e.name).length, 4); // 하위 폴더의 같은 이름은 사용자 파일일 수 있어 그대로
  assert.deepEqual(sortEntries(list, 'mtime').map((e) => e.name), ['a', 'b', 'a.md', 'z.md']);
  assert.deepEqual(sortEntries(list, 'name').map((e) => e.name), ['a', 'b', 'a.md', 'z.md']);
  const older = [{ name: 'a.md', type: 'file', mtimeMs: 1 }, { name: 'z.md', type: 'file', mtimeMs: 9 }];
  assert.deepEqual(sortEntries(older, 'mtime').map((e) => e.name), ['z.md', 'a.md']);
  assert.deepEqual(sortEntries(older, 'name').map((e) => e.name), ['a.md', 'z.md']);
});

test('최상위 시스템 폴더만 화면 이름으로, 그 밖은 실제 이름 그대로 + readDoc 규약(.md 소문자만)', () => {
  const t = (k) => `T(${k})`;
  assert.equal(folderLabel('notes', t), 'T(vault.tree.notes)');
  assert.equal(folderLabel('_imported', t), 'T(vault.tree.imported)');
  assert.equal(folderLabel('MyVault', t), 'MyVault');
  assert.ok(isMd('a.md') && !isMd('a.MD') && !isMd('a.pdf') && !isMd(undefined));
});

test('파일 서빙 URL: files/·projects/·_imported/는 /files, 그 밖은 /ground/file', () => {
  assert.equal(vaultFileUrl('w1', 'projects/p1/a.pdf', false), '/api/companies/w1/files?rel=projects%2Fp1%2Fa.pdf');
  assert.equal(vaultFileUrl('w1', 'files/a.pdf', false), '/api/companies/w1/files?rel=files%2Fa.pdf');
  assert.equal(vaultFileUrl('w1', '_imported/V/a.pdf', false), '/api/companies/w1/files?rel=_imported%2FV%2Fa.pdf');
  assert.equal(vaultFileUrl('w1', 'notes/a.png', false), '/api/companies/w1/ground/file?rel=notes%2Fa.png');
  assert.equal(vaultFileUrl('w1', 'custom/a.png', true), '/api/companies/w1/files?rel=custom%2Fa.png');
});

test('확인할 결정 수·총 개수: counts 우선, pending 0이어도 total 유지, 꺼짐·없음은 0', () => {
  assert.equal(pendingCount({ counts: { pending: 3 }, items: [] }), 3);
  assert.deepEqual(decisionCounts({ counts: { pending: 0, confirmed: 2, rejected: 1 } }), { pending: 0, total: 3 });
  assert.deepEqual(decisionCounts({ items: [{ status: 'pending' }, { status: 'confirmed' }] }), { pending: 1, total: 2 });
  assert.deepEqual(decisionCounts({ off: true, counts: { pending: 5, confirmed: 2 } }), { pending: 0, total: 0 });
  assert.deepEqual(decisionCounts(null), { pending: 0, total: 0 });
});

test('결정 제안자 표시 이름: by.name → 에이전트 목록 이름 → slug → 대시', () => {
  const agents = [{ slug: 'edna', name: '에드나' }, { slug: 'pepper', name: '페퍼' }];
  assert.equal(decisionAuthor({ name: '직접이름', slug: 'edna' }, agents), '직접이름');
  assert.equal(decisionAuthor({ slug: 'edna' }, agents), '에드나');
  assert.equal(decisionAuthor({ slug: 'unknown' }, agents), 'unknown');
  assert.equal(decisionAuthor({ slug: '' }, agents), '—');
  assert.equal(decisionAuthor(null, agents), '—');
});

test('근거 원문 시각(epoch ms·문자열)을 YYYY-MM-DD로 표시하고 잘못된 값은 빈 문자열', () => {
  assert.equal(fmtSaidAt(Date.UTC(2026, 11, 8, 12, 30, 0)), '2026-12-08');
  assert.equal(fmtSaidAt('2026-12-08'), '2026-12-08');
  assert.equal(fmtSaidAt('2026-12-08T09:00:00.000Z'), '2026-12-08');
  assert.equal(fmtSaidAt(null), '');
  assert.equal(fmtSaidAt(NaN), '');
  assert.equal(fmtSaidAt('not-a-date'), '');
});

test('replaces는 객체 문장 또는 목록에서 찾은 문장을 돌려주고, 못 찾은 내부 id는 노출하지 않는다', () => {
  const items = [{ id: 'gd_11111111', what: '기존 규칙 문장' }];
  assert.equal(decisionReplacesText(null, items), null);
  assert.equal(decisionReplacesText({ what: '직접 실린 문장' }, items), '직접 실린 문장');
  assert.equal(decisionReplacesText('gd_11111111', items), '기존 규칙 문장');
  assert.equal(decisionReplacesText('gd_99999999', items), '');
});
