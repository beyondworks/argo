// 그라운드 S1 — 층·판정 순수 함수(src/ground/core.mjs). 원본 시험: ~/Tools/vault-ontology tests/test_layers.py LayerRuleTest·
// test_crew_summary_decision_not_confirmed 사례를 아르고 회사 폴더(vault/) 경로로 옮기고, 판정 게이트는 성질 시험으로 잠근다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/ground/core.mjs';

test('층 — 경로 규칙(머리말 없는 옛 파일): 일지·옛 대화·충돌 사본·첨부는 원자료, 주간 요약·노트·산출물·가져온 문서는 후보, 조직 문서는 확정', () => {
  const L = (rel) => G.pathLayer(rel).layer;
  assert.equal(L('journal/2026-12-09-alpha.md'), 'raw');
  assert.equal(L('journal/2026-W49.md'), 'candidate');
  assert.equal(L('conversations/old.md'), 'raw');
  assert.equal(L('notes/견적-기준.conflict-mac2-1765000000.md'), 'raw');
  assert.equal(L('files/report.md'), 'raw');
  assert.equal(L('notes/견적-기준.md'), 'candidate');
  assert.equal(L('notes/사장-프로필.md'), 'candidate', '옛 프로필은 크루가 바로 적었다 — 사람 원문이 아니다');
  assert.equal(L('projects/site/README.md'), 'candidate');
  assert.equal(L('org/acme/rules/휴가.md'), 'confirmed');
  assert.equal(L('_index.md'), 'candidate');
  assert.equal(L('내 볼트/프로젝트/계획.md'), 'candidate');
  assert.equal(G.pathLayer('내 볼트/프로젝트/계획.md').source, 'external', '가져온 볼트 폴더는 외부 출처');
  assert.equal(G.pathLayer('_ground/queue-mac.jsonl').source, null, '내부 폴더는 외부 문서가 아니다');
  assert.equal(L('journal\\2026-12-09-alpha.md'), 'raw', '윈도우 구분자도 같은 판정');
});

test('층 — 머리말 source가 경로 추론보다 앞서고, 원자료 경로는 머리말로 올라가지 않는다', () => {
  assert.deepEqual(G.docLayer('notes/a.md', { source: 'human_original', said_at: '2026-12-09T01:00:00Z' }, { humanVerified: true }),
    { layer: 'confirmed', status: 'active', source: 'human_original', saidAt: Date.parse('2026-12-09T01:00:00Z') });
  assert.equal(G.docLayer('notes/a.md', { source: 'human_original' }).layer, 'candidate', '사람 원문 기록과 맞지 않는 머리말은 주장일 뿐 — 크루 글로 본다(검수 중간-4)');
  assert.equal(G.docLayer('notes/a.md', { source: 'human_original' }).source, 'crew_summary');
  assert.equal(G.docLayer('notes/a.md', { source: 'crew_summary' }).layer, 'candidate');
  assert.equal(G.docLayer('notes/a.md', { source: 'external' }).layer, 'candidate');
  assert.equal(G.docLayer('notes/a.md', { source: 'boss' }).layer, 'candidate', '모르는 source는 무시');
  assert.equal(G.docLayer('journal/2026-12-09-a.md', { source: 'human_original' }).layer, 'raw', '일지 본문은 사람 원문이 아니다');
  assert.equal(G.docLayer('notes/a.md', { status: 'superseded' }).status, 'superseded');
  assert.deepEqual(G.docLayer('notes/a.md', { status: 'raw', source: 'human_original' }, { humanVerified: true }).layer, 'raw', '되돌린 문서는 원자료로 내린다');
  assert.equal(G.docLayer('notes/a.md', { said_at: 'not-a-date' }).saidAt, null);
});

test('줄 층 주장 — 일지 절 머리 바로 아래 첫 「지시:」 줄만, 본문 중간·다른 문서·회의록은 주장하지 않는다', () => {
  assert.deepEqual(G.lineLayer('journal/2026-12-09-alpha.md', '지시: 견적은 부가세 별도로 보내'), { layer: 'confirmed', source: 'human_original', text: '견적은 부가세 별도로 보내' });
  assert.equal(G.lineLayer('journal/2026-12-09-alpha.md', '지시: 본문 중간', { firstAfterHeader: false }), null, '답 본문의 지시 줄은 사람 원문이 아니다(검수 높음-2)');
  assert.equal(G.lineLayer('journal/2026-12-09-alpha.md', '요청: 위임 글'), null, '위임·루틴 턴의 요청 줄');
  assert.equal(G.lineLayer('journal/2026-12-09-alpha.md', '답: 알겠습니다'), null);
  assert.equal(G.lineLayer('journal/2026-12-09-alpha.md', '지시:   '), null);
  assert.equal(G.lineLayer('journal/2026-W49.md', '지시: x'), null, '주간 요약 안의 지시 줄은 크루가 옮긴 글');
  assert.equal(G.lineLayer('notes/a.md', '지시: x'), null);
  assert.equal(G.lineLayer('journal/2026-12-09-회의록-1430.md', '**사용자**: 시안 3개'), null, '회의록 발언 줄은 크루 발언 안에서 같은 모양을 만들 수 있어 주장하지 않는다');
});

test('표시 층 — 크루가 올린 결정은 확정 문서 안이어도 [후보], 사람 원문 결정·다른 종류는 그대로(그라운드 shown_layer 사례)', () => {
  assert.equal(G.shownLayer('confirmed', { kind: 'decision', source: 'crew_summary' }), 'candidate');
  assert.equal(G.shownLayer('confirmed', { kind: 'decision', source: 'human_original' }), 'confirmed');
  assert.equal(G.shownLayer('raw', { kind: 'decision', source: 'crew_summary' }), 'raw');
  assert.equal(G.shownLayer('candidate', { kind: 'decision', source: 'human_original' }), 'candidate');
  assert.equal(G.shownLayer('confirmed', { kind: 'rule', source: 'crew_summary' }), 'confirmed');
  assert.equal(G.shownLayer('confirmed'), 'confirmed');
});

test('머리말 — 한 줄 key: value만, 따옴표 벗김, BOM·CRLF 허용, 없으면 {}', () => {
  assert.deepEqual(G.frontmatter('﻿---\r\nsource: "human_original"\r\nsaid_at: 2026-12-09\r\n---\r\n# 제목'), { source: 'human_original', said_at: '2026-12-09' });
  assert.deepEqual(G.frontmatter('# 제목\nsource: x'), {});
  assert.deepEqual(G.frontmatter('---\nsource: crew_summary\n---'), { source: 'crew_summary' });
});

test('핵심어 — 조사·의문사·동사꼴·불용어를 뺀다(그라운드 key_terms와 같은 규칙)', () => {
  // 대조값은 원본 Python(vault_onto.text key_terms·query_tokens)을 2026-12-09에 직접 돌린 출력 그대로다.
  const GOLD = [
    ['견적서는 부가세를 어떻게 처리하나', ['견적서', '부가세'], ['견적서', '부가세', '어떻게', '처리하나', '처리하', '리하나', '처리']],
    ['누가 인스타 계정을 관리하는 기준', ['인스타', '계정', '관리하'], ['누가', '인스타', '계정', '관리하', '기준']],
    ['API 키는 어디', ['api'], ['api', '키는', '어디']],
    ['브랜드디자인', ['브랜드디자인'], ['브랜드디자인', '브랜드', '랜드디', '드디자', '디자인', '브랜']],
    ['견적서를', ['견적서'], ['견적서']],
  ];
  for (const [q, kt, qt] of GOLD) { assert.deepEqual(G.keyTerms(q), kt, q); assert.deepEqual(G.queryTokens(q), qt, q); }
});

const ev = (text, over = {}) => ({ text, layer: 'confirmed', status: 'active', source: 'human_original', ...over });

test('판정 — ok·근거 부족·엇갈림 기본 사례', () => {
  const q = '견적서 부가세 처리';
  assert.equal(G.judge(q, [ev('견적서는 부가세 별도로 처리한다')]).verdict, 'ok', '강한 근거 1개가 전부 덮음');
  assert.equal(G.judge(q, []).verdict, 'insufficient_evidence');
  assert.equal(G.judge(q, [ev('견적서 양식')]).verdict, 'insufficient_evidence', '덮음 부족');
  // 강한 근거가 1개뿐이고 그 근거가 핵심어를 전부 덮지 못하면(3/4) 다른 근거가 나머지를 덮어도 근거 부족 — 강한 근거 2개면 통과
  const q4 = '견적서 부가세 계약 마감';
  assert.equal(G.judge(q4, [ev('견적서 부가세 계약'), ev('마감')]).verdict, 'insufficient_evidence');
  assert.equal(G.judge(q4, [ev('견적서 부가세 계약'), ev('부가세 계약 마감')]).verdict, 'ok');
  assert.equal(G.judge(q, [ev('견적서는 부가세 별도로 처리한다', { layer: 'raw', status: 'raw' })]).verdict, 'insufficient_evidence', '원자료는 기본 판정에 안 쓴다');
  assert.equal(G.judge(q, [ev('견적서는 부가세 별도로 처리한다', { layer: 'raw', status: 'raw' })], { includeRaw: true }).verdict, 'ok');
  assert.equal(G.judge(q, [ev('견적서는 부가세 별도로 처리한다', { status: 'superseded' })]).verdict, 'insufficient_evidence', '대체된 근거는 안 쓴다');
  const d1 = ev('견적서 부가세 별도 처리', { kind: 'decision', topic: 'quote-vat', saidAt: 1, id: 'gd_1' });
  const d2 = ev('견적서 부가세 포함 처리', { kind: 'decision', topic: 'quote-vat', saidAt: 2, id: 'gd_2' });
  const j = G.judge(q, [d1, d2]);
  assert.equal(j.verdict, 'conflict'); assert.deepEqual(j.conflicts[0].latestFirst, ['gd_2', 'gd_1'], '최신 우선');
  assert.equal(G.judge(q, [d1, { ...d2, layer: 'candidate' }]).verdict, 'ok', '후보 결정은 엇갈림에 세지 않는다');
  assert.equal(G.judge(q, [ev('견적서 부가세 처리', { source: 'crew_summary', layer: 'candidate' })]).selfIngest, true, '근거가 전부 크루 요약이면 자기섭취 경고');
});

function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];

test('성질 — 무작위 근거 2000묶음: 원자료·대체 근거를 더해도 기본 판정은 바뀌지 않고, 근거를 더하면 덮음은 줄지 않으며, ok면 덮음 ≥ 0.6', () => {
  const WORDS = ['견적서', '부가세', '계약', '휴가', '인스타', '계정', '배포', '서버', '디자인', '마감'];
  for (let s = 0; s < 2000; s++) {
    const r = prng(0x6A0D + s);
    const q = Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick(r, WORDS)).join(' ');
    const mk = () => ev(Array.from({ length: Math.floor(r() * 5) }, () => pick(r, WORDS)).join(' '), {
      layer: pick(r, ['confirmed', 'candidate', 'raw']), status: pick(r, ['active', 'active', 'superseded']), source: pick(r, ['human_original', 'crew_summary', 'external']) });
    const base = Array.from({ length: Math.floor(r() * 5) }, mk).filter((e) => e.layer !== 'raw' && e.status !== 'superseded');
    const noise = Array.from({ length: 1 + Math.floor(r() * 3) }, mk).map((e) => (r() < 0.5 ? { ...e, layer: 'raw', status: 'raw' } : { ...e, status: 'superseded' }));
    const a = G.judge(q, base), b = G.judge(q, [...noise, ...base]);
    assert.equal(b.verdict, a.verdict, `seq ${s}: 원자료·대체 근거는 기본 판정을 바꾸지 않는다`);
    const more = G.judge(q, [...base, mk()].filter((e) => e.layer !== 'raw' && e.status !== 'superseded'));
    assert.ok(more.coverage >= a.coverage, `seq ${s}: 근거를 더하면 덮음이 줄지 않는다`);
    if (a.verdict !== 'insufficient_evidence') assert.ok(a.coverage >= 0.6 && a.usable > 0, `seq ${s}`);
    assert.ok(G.VERDICTS.includes(a.verdict));
  }
});

test('성질 — 층 판정은 늘 정해진 값 안이고, 원자료 경로는 어떤 머리말로도 확정이 되지 않는다(무작위 3000경로)', () => {
  const TOPS = ['journal', 'notes', 'conversations', 'org', 'projects', 'files', '내볼트', '_ground', '.hidden', ''];
  const NAMES = ['2026-12-09-a.md', '2026-W49.md', 'x.md', 'x.conflict-m-1.md', '_index.md', 'a/b.md'];
  for (let s = 0; s < 3000; s++) {
    const r = prng(0xBEEF + s);
    const top = pick(r, TOPS), rel = top ? `${top}/${pick(r, NAMES)}` : pick(r, NAMES);
    const fm = { source: pick(r, [undefined, ...G.SOURCES, 'junk']), status: pick(r, [undefined, 'active', 'superseded', 'raw']) };
    const d = G.docLayer(rel, fm, { humanVerified: r() < 0.5 });
    assert.ok(G.LAYERS.includes(d.layer) && G.STATUSES.includes(d.status), rel);
    if (G.pathLayer(rel).layer === 'raw') assert.equal(d.layer, 'raw', `${rel}: 원자료 경로는 머리말로 올라가지 않는다`);
    if (d.layer === 'raw') assert.equal(d.status, 'raw');
    if (fm.status === 'raw') assert.equal(d.layer, 'raw');
  }
});
