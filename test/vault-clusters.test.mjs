// 기억 구 묶음 규칙(app/c/[ws]/vault/clusters.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { clustersFromDocs, topicOf, MAX_CLUSTERS, PALETTE } from '../app/c/[ws]/vault/clusters.mjs';

test('주제: 끝 번호를 뗀다', () => {
  assert.equal(topicOf('브랜드 톤 9'), '브랜드 톤');
  assert.equal(topicOf('경쟁사_12'), '경쟁사');
  assert.equal(topicOf('가격 정책 (3)'), '가격 정책');
  assert.equal(topicOf('42'), '42');
  assert.equal(topicOf('회의록'), '회의록');
});

test('묶음: 노트 주제·한 개짜리는 노트로·일지·대화·산출물 폴더, 큰 것부터, 색은 팔레트', () => {
  const docs = [
    { rel: 'notes/a1.md', dir: 'notes', title: '브랜드 톤 1' }, { rel: 'notes/a2.md', dir: 'notes', title: '브랜드 톤 2' }, { rel: 'notes/a3.md', dir: 'notes', title: '브랜드 톤 3' },
    { rel: 'notes/b1.md', dir: 'notes', title: '경쟁사 1' }, { rel: 'notes/b2.md', dir: 'notes', title: '경쟁사 2' },
    { rel: 'notes/c.md', dir: 'notes', title: '외톨이' },
    { rel: 'journal/2026-12-08.md', dir: 'journal', title: '12-08' },
    { rel: 'conversations/x.md', dir: 'conversations', title: 'x' },
  ];
  const projects = [{ rel: 'projects/doyun/a.png', project: 'doyun' }];
  const c = clustersFromDocs(docs, projects);
  assert.deepEqual(c.map((x) => [x.name, x.ids.length]), [['브랜드 톤', 3], ['경쟁사', 2], ['노트', 1], ['대화', 1], ['일지', 1], ['doyun', 1]]);
  assert.equal(c[0].color, PALETTE[0]);
  assert.equal(c[1].color, PALETTE[1]);
});

test('묶음이 많으면 큰 것부터 MAX개, 나머지는 기타 하나로', () => {
  const docs = Array.from({ length: 30 }, (_, i) => [0, 1].map((k) => ({ rel: `notes/t${i}-${k}.md`, dir: 'notes', title: `주제${String.fromCharCode(65 + i)} ${k}` }))).flat();
  const c = clustersFromDocs(docs, []);
  assert.equal(c.length, MAX_CLUSTERS);
  assert.equal(c.at(-1).name, '기타');
  assert.equal(c.reduce((s, x) => s + x.ids.length, 0), 60);
});
