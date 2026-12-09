// 아티팩트 목록 규칙(app/c/[ws]/artifacts/model.mjs) — 종류 판정·주소 인자·거르기·찾기
import test from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, readFilter, applyFilter, fmtSize } from '../app/c/[ws]/artifacts/model.mjs';

test('종류: 서버 kind 우선, 없으면 확장자, 모르면 기타', () => {
  assert.equal(kindOf({ name: 'a.PNG' }), 'image');
  assert.equal(kindOf({ name: '보고서.md' }), 'doc');
  assert.equal(kindOf({ name: 'x.xlsx' }), 'data');
  assert.equal(kindOf({ name: 'x.tar.gz' }), 'archive');
  assert.equal(kindOf({ name: 'noext' }), 'other');
  assert.equal(kindOf({ name: 'a.png', kind: 'pdf' }), 'pdf');
  assert.equal(kindOf({ name: 'a.png', kind: 'weird' }), 'image');
});

test('주소 인자: 모르는 값은 버리고 기본은 모두', () => {
  assert.deepEqual(readFilter(new URLSearchParams('kind=image&src=made&period=30&agent=doyun&team=리서치')), { kind: 'image', src: 'made', team: '리서치', agent: 'doyun', period: 30 });
  assert.deepEqual(readFilter(new URLSearchParams('kind=nope&src=x&period=5')), { kind: '', src: '', team: '', agent: '', period: 0 });
});

test('거르기·찾기: 종류·출처·팀(에이전트에서)·기간·이름/에이전트/대화 제목, 새것 먼저', () => {
  const now = Date.UTC(2026, 11, 8);
  const day = 86_400_000;
  const agents = [{ slug: 'doyun', name: '도윤', team: '리서치' }, { slug: 'harin', name: '하린', team: '마케팅' }];
  const items = [
    { rel: 'files/a.png', name: 'a.png', source: 'upload', mtime: now - 40 * day },
    { rel: 'projects/b.md', name: '가격표.md', source: 'made', slug: 'doyun', mtime: now - 2 * day, threadTitle: '경쟁사 비교' },
    { rel: 'projects/c.png', name: 'c.png', source: 'made', slug: 'harin', mtime: now - 1 * day },
  ];
  const f0 = readFilter(new URLSearchParams(''));
  assert.deepEqual(applyFilter(items, f0, { now, agents }).map((x) => x.rel), ['projects/c.png', 'projects/b.md', 'files/a.png']);
  assert.deepEqual(applyFilter(items, { ...f0, kind: 'image' }, { now, agents }).map((x) => x.rel), ['projects/c.png', 'files/a.png']);
  assert.deepEqual(applyFilter(items, { ...f0, src: 'upload' }, { now, agents }).map((x) => x.rel), ['files/a.png']);
  assert.deepEqual(applyFilter(items, { ...f0, team: '리서치' }, { now, agents }).map((x) => x.rel), ['projects/b.md']);
  assert.deepEqual(applyFilter(items, { ...f0, period: 30 }, { now, agents }).map((x) => x.rel), ['projects/c.png', 'projects/b.md']);
  assert.deepEqual(applyFilter(items, f0, { now, agents, q: '하린' }).map((x) => x.rel), ['projects/c.png']);
  assert.deepEqual(applyFilter(items, f0, { now, agents, q: '경쟁사' }).map((x) => x.rel), ['projects/b.md']);
});

test('크기 표시', () => {
  assert.equal(fmtSize(512), '512B');
  assert.equal(fmtSize(2048), '2KB');
  assert.equal(fmtSize(3 * 1024 * 1024), '3.0MB');
  assert.equal(fmtSize(undefined), '');
});
