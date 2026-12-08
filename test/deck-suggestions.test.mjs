// 데크 제안(B-2) — 신호별 있음/없음, 순위, 빈 회사, ko/en, 숨김, 캐시 적중/실패, 속성 시험(시드 PRNG ≥500).
// 실행: node --test test/deck-suggestions.test.mjs. 임시 ARGO_ROOT — 실데이터 미접촉. 모델·네트워크 호출 없음.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, utimes } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-suggest-'));
const S = await import('../src/deck-suggestions.mjs');
const { buildSuggestions } = S;
const { createCompany, paths, updateCompany } = await import('../src/workspace.mjs');

const NOW = Date.parse('2026-12-08T03:00:00Z');
const H = 3600_000, D = 24 * H;
const iso = (t) => new Date(t).toISOString();
const agents = [{ slug: 'pepper', name: '페퍼' }, { slug: 'luca', name: '루카' }, { slug: 'mia', name: '미아' }];
const base = { ws: 'co', lang: 'ko', now: NOW, agents, runnerNames: { claude: 'Claude', codex: 'Codex' }, routines: agents.map((a) => ({ id: `r-${a.slug}`, agentSlug: a.slug, enabled: true, lastOk: true })) };
const sig = (list) => list.map((s) => s.signal);

test('빈 회사(에이전트 0) → 빈 목록, 이상한 입력에도 던지지 않는다', () => {
  assert.deepEqual(buildSuggestions({}), []);
  assert.deepEqual(buildSuggestions({ agents: null, events: 'x', approvals: [null, 1], routines: {} }), []);
});

test('조용한 회사(모두 루틴 있음·최근 성공) → 제안 없음', () => {
  const events = agents.map((a) => ({ type: 'turn', slug: a.slug, ok: true, ts: iso(NOW - H) }));
  assert.deepEqual(buildSuggestions({ ...base, events }), []);
});

test('결재 대기: 1시간 넘은 pending만, 가장 오래된 것 하나, 처리된 것·막 올라온 것은 없음', () => {
  const approvals = [
    { id: 'ap-new', slug: 'pepper', status: 'pending', action: '방금', createdAt: iso(NOW - 10 * 60_000) },
    { id: 'ap-old', slug: 'luca', status: 'pending', action: '메일 보내기', createdAt: iso(NOW - 5 * H) },
    { id: 'ap-mid', slug: 'pepper', status: 'pending', action: '파일', createdAt: iso(NOW - 2 * H) },
    { id: 'ap-done', slug: 'pepper', status: 'approved', action: '끝', createdAt: iso(NOW - 9 * H) },
  ];
  const out = buildSuggestions({ ...base, approvals });
  assert.equal(out[0].id, 'approval:ap-old');
  assert.equal(out[0].slug, 'luca');
  assert.match(out[0].title, /루카의 결재 요청/);
  assert.match(out[0].why, /메일 보내기.*5시간째/);
  assert.match(out[0].draft, /메일 보내기/);
  assert.ok(out.length >= 2 && out[1].id === 'approval:ap-mid', '같은 종류는 다른 종류가 없으면 채운다');
  assert.ok(!out.some((s) => s.id === 'approval:ap-new'), '1시간 안 된 결재는 아직 아님');
  assert.ok(!out.some((s) => s.id === 'approval:ap-done'));
});

test('로그인 만료: 마지막 턴이 auth 실패(3일 안) → 연결 다시, 뒤에 성공이 있으면 없음', () => {
  const ev = [{ type: 'turn', slug: 'mia', ok: false, failCode: 'auth_expired', runner: 'codex', gist: '보고서', ts: iso(NOW - 2 * H) }];
  const out = buildSuggestions({ ...base, events: ev });
  assert.equal(out[0].signal, 'auth');
  assert.match(out[0].title, /미아의 Codex 연결/);
  assert.equal(out[0].href, '/c/co/settings');
  const healed = buildSuggestions({ ...base, events: [{ type: 'turn', slug: 'mia', ok: true, ts: iso(NOW - H) }, ...ev] });
  assert.ok(!healed.some((s) => s.signal === 'auth'), '뒤에 성공 턴이 있으면 제안하지 않는다');
  const old = buildSuggestions({ ...base, events: [{ ...ev[0], ts: iso(NOW - 4 * D) }] });
  assert.ok(!old.some((s) => s.signal === 'auth'), '3일 지난 것은 없음');
});

test('selfHealed 선기록(다른 러너로 다시 하는 중)은 마지막 턴으로 보지 않는다', () => {
  const ev = [{ type: 'turn', slug: 'mia', ok: false, selfHealed: true, authLost: true, runner: 'claude', ts: iso(NOW - 60_000) },
    { type: 'turn', slug: 'mia', ok: true, ts: iso(NOW - H) }];
  assert.ok(!buildSuggestions({ ...base, events: ev }).some((s) => s.signal === 'auth'));
});

test('사람이 끈 루틴의 실패는 제안하지 않는다(1회 예약은 실행 뒤 저절로 꺼져도 알린다)', () => {
  const r = { id: 'rx', agentSlug: 'luca', title: '끈 루틴', lastOk: false, lastRun: iso(NOW - H) };
  assert.deepEqual(buildSuggestions({ ...base, routines: [...base.routines, { ...r, enabled: false }] }), []);
  assert.equal(buildSuggestions({ ...base, routines: [...base.routines, { ...r, enabled: false, schedule: { type: 'once' } }] })[0]?.signal, 'routineFailed');
});

test('예산: 청구된 지출이 있는 에이전트가 없으면 이름을 지어내지 않는다', () => {
  const out = buildSuggestions({ ...base, budgetUsd: 10, monthSpentUsd: 9, topSpender: null });
  assert.equal(out[0].signal, 'budget');
  assert.doesNotMatch(out[0].why, /가장 많이 쓴/);
  assert.equal(out[0].slug, 'pepper', '질문을 넣을 대화는 첫 에이전트');
});

test('실패한 일 다시: 24시간 안 실패만, 중단(aborted)은 아님', () => {
  const out = buildSuggestions({ ...base, events: [{ type: 'turn', slug: 'pepper', ok: false, gist: '견적 정리', error: 'x', ts: iso(NOW - 3 * H) }] });
  assert.equal(out[0].signal, 'retry');
  assert.match(out[0].draft, /견적 정리/);
  assert.deepEqual(buildSuggestions({ ...base, events: [{ type: 'turn', slug: 'pepper', ok: false, aborted: true, ts: iso(NOW - H) }] }), []);
  assert.deepEqual(buildSuggestions({ ...base, events: [{ type: 'turn', slug: 'pepper', ok: false, ts: iso(NOW - 2 * D) }] }), []);
});

test('루틴 실패: 7일 안 lastOk:false, 목표 하트비트는 제외', () => {
  const routines = [...base.routines, { id: 'r-x', agentSlug: 'luca', title: '주간 보고', enabled: true, lastOk: false, lastRun: iso(NOW - 6 * H), lastResult: '러너 연결 끊김' },
    { id: 'g-1', kind: 'goal', agentSlug: 'luca', enabled: true, lastOk: false, lastRun: iso(NOW - H) }];
  const out = buildSuggestions({ ...base, routines });
  assert.equal(out.length, 1);
  assert.equal(out[0].signal, 'routineFailed');
  assert.match(out[0].title, /주간 보고/);
  assert.match(out[0].why, /러너 연결 끊김/);
  assert.equal(out[0].href, '/c/co/routines');
});

test('예산: 80% 이상만, 100% 이상이면 맨 위(예산 초과 문안)', () => {
  assert.deepEqual(buildSuggestions({ ...base, budgetUsd: 100, monthSpentUsd: 79 }), []);
  const warn = buildSuggestions({ ...base, budgetUsd: 100, monthSpentUsd: 85, topSpender: 'luca' });
  assert.equal(warn[0].signal, 'budget'); assert.match(warn[0].title, /85%/); assert.equal(warn[0].slug, 'luca');
  const over = buildSuggestions({ ...base, budgetUsd: 100, monthSpentUsd: 120, approvals: [{ id: 'ap-1', slug: 'pepper', status: 'pending', createdAt: iso(NOW - 9 * H) }] });
  assert.equal(over[0].signal, 'budget'); assert.match(over[0].title, /다 써서/);
  assert.equal(over[1].signal, 'approval');
});

test('단종 모델: 입력 models가 있으면 모델 바꾸기, 없는 에이전트는 무시', () => {
  const out = buildSuggestions({ ...base, models: [{ slug: 'mia', wanted: 'gpt-old', runner: 'codex' }, { slug: 'ghost', wanted: 'x', runner: 'claude' }] });
  assert.equal(out.length, 1); assert.equal(out[0].signal, 'model'); assert.match(out[0].why, /gpt-old.*Codex/); assert.equal(out[0].href, '/c/co/crew/mia');
});

test('쉼·루틴 없음: 3일 넘게 쉰 에이전트, 켜진 루틴이 없는 에이전트', () => {
  const routines = [{ id: 'r1', agentSlug: 'pepper', enabled: true }, { id: 'r2', agentSlug: 'luca', enabled: false }];
  const events = [{ type: 'turn', slug: 'pepper', ok: true, ts: iso(NOW - 5 * D) }, { type: 'turn', slug: 'luca', ok: true, ts: iso(NOW - H) }];
  const out = buildSuggestions({ ...base, routines, events });
  assert.deepEqual(sig(out).sort(), ['idle', 'routine', 'routine'].sort());
  assert.match(out.find((s) => s.signal === 'idle').why, /페퍼이\(가\) 5일째/);
});

test('순위: 종류마다 하나 먼저, 점수 순(결재 > 로그인 > 루틴 실패 > 모델 > 다시 > 쉼 > 루틴 없음), 최대 3', () => {
  const out = buildSuggestions({ ...base,
    approvals: [{ id: 'ap-1', slug: 'pepper', status: 'pending', createdAt: iso(NOW - 3 * H) }],
    events: [{ type: 'turn', slug: 'mia', ok: false, failCode: 'auth_expired', ts: iso(NOW - H) }, { type: 'turn', slug: 'luca', ok: false, ts: iso(NOW - H) }],
    routines: [{ id: 'rf', agentSlug: 'pepper', title: 't', enabled: true, lastOk: false, lastRun: iso(NOW - H) }],
    models: [{ slug: 'luca', wanted: 'old', runner: 'claude' }] });
  assert.deepEqual(sig(out), ['approval', 'auth', 'routineFailed']);
  assert.equal(new Set(out.map((s) => s.id)).size, out.length);
});

test('en 문안·숨김(dismissed)', () => {
  const input = { ...base, lang: 'en', approvals: [{ id: 'ap-9', slug: 'pepper', status: 'pending', action: 'Send mail', createdAt: iso(NOW - 2 * H) }] };
  const en = buildSuggestions(input);
  assert.match(en[0].title, /Decide on 페퍼's approval request now\?/);
  assert.match(en[0].why, /waiting 2h/);
  assert.equal(en[0].act, 'Ask why');
  assert.deepEqual(buildSuggestions({ ...input, dismissed: new Set(['approval:ap-9']) }), []);
});

test('화면 대체 규칙과 겹치지 않는 모양 — kind 필드 없음(화면이 자기 문안으로 바꾸지 않게), title·why·act·draft 전부 문자열', () => {
  const out = buildSuggestions({ ...base, routines: [], events: [{ type: 'turn', slug: 'pepper', ok: false, ts: iso(NOW - H) }] });
  for (const s of out) {
    assert.equal(s.kind, undefined);
    for (const k of ['id', 'title', 'why', 'act', 'draft']) assert.equal(typeof s[k], 'string', k);
  }
});

/* ── 속성 시험 ── */
function prng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function randomInput(rnd) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const junk = () => pick([null, undefined, 0, '', 'x', {}, [], NaN, -1, 'not-a-date', { a: 1 }]);
  const nA = Math.floor(rnd() * 8);
  const ags = Array.from({ length: nA }, (_, i) => (rnd() < 0.1 ? junk() : { slug: rnd() < 0.05 ? junk() : `a${i}`, name: rnd() < 0.2 ? junk() : `에이전트${i}` }));
  const t = () => (rnd() < 0.1 ? junk() : iso(NOW - Math.floor(rnd() * 10 * D)));
  const slug = () => (rnd() < 0.1 ? junk() : `a${Math.floor(rnd() * (nA + 2))}`);
  return {
    ws: 'co', lang: pick(['ko', 'en', junk()]), now: NOW, agents: rnd() < 0.05 ? junk() : ags,
    approvals: Array.from({ length: Math.floor(rnd() * 6) }, () => (rnd() < 0.1 ? junk() : { id: rnd() < 0.1 ? junk() : `ap-${Math.floor(rnd() * 99)}`, slug: slug(), status: pick(['pending', 'approved', 'rejected', junk()]), action: rnd() < 0.2 ? junk() : '행동', createdAt: t(), plain: rnd() < 0.2 ? { task: junk() } : undefined })),
    routines: Array.from({ length: Math.floor(rnd() * 6) }, () => (rnd() < 0.1 ? junk() : { id: `r${Math.floor(rnd() * 99)}`, agentSlug: slug(), enabled: rnd() < 0.7, lastOk: pick([true, false, null]), lastRun: t(), title: rnd() < 0.2 ? junk() : '루틴', kind: rnd() < 0.1 ? 'goal' : undefined, lastResult: junk() })),
    events: Array.from({ length: Math.floor(rnd() * 30) }, () => (rnd() < 0.05 ? junk() : { type: pick(['turn', 'turn', 'memory', junk()]), slug: slug(), ok: pick([true, false, undefined]), ts: t(), failCode: pick([undefined, 'auth_expired', 'quota', 'aborted']), aborted: rnd() < 0.1, gist: rnd() < 0.2 ? junk() : '일', runner: pick(['claude', 'codex', junk()]) })),
    budgetUsd: pick([0, 10, 100, junk()]), monthSpentUsd: pick([0, 5, 9, 50, 120, junk()]), topSpender: slug(),
    models: Array.from({ length: Math.floor(rnd() * 3) }, () => ({ slug: slug(), wanted: pick(['old', junk()]), runner: pick(['claude', junk()]) })),
    runnerNames: rnd() < 0.5 ? { claude: 'Claude' } : junk(),
    dismissed: rnd() < 0.3 ? new Set(['approval:ap-1', 'routine:a0']) : junk(),
  };
}

test('속성(800 시드): 3개 이하·던지지 않음·같은 입력 같은 id·id 중복 없음·숨긴 id 없음', () => {
  let nonEmpty = 0;
  for (let seed = 1; seed <= 800; seed += 1) {
    const input = randomInput(prng(seed));
    let a, b;
    assert.doesNotThrow(() => { a = buildSuggestions(input); b = buildSuggestions(input); }, `seed ${seed}`);
    assert.ok(Array.isArray(a) && a.length <= S.MAX_SUGGESTIONS, `seed ${seed}: ${a.length}개`);
    assert.deepEqual(a.map((s) => s.id), b.map((s) => s.id), `seed ${seed}: id가 흔들린다`);
    assert.equal(new Set(a.map((s) => s.id)).size, a.length, `seed ${seed}: id 중복`);
    if (input.dismissed instanceof Set) for (const s of a) assert.ok(!input.dismissed.has(s.id), `seed ${seed}: 숨긴 id가 나왔다`);
    for (const s of a) for (const k of ['title', 'why', 'act', 'draft']) assert.equal(typeof s[k], 'string', `seed ${seed}: ${k}`);
    if (a.length) nonEmpty += 1;
  }
  assert.ok(nonEmpty > 300, `분포: 비지 않은 결과 ${nonEmpty}/800`);
});

/* ── 서버 읽기·캐시·숨김 저장 ── */
async function seedCompany(ws, { agentsN = 3, eventsN = 10 } = {}) {
  await createCompany(ws, '제안사', 'captain');
  await mkdir(paths(ws).agents, { recursive: true });
  for (let i = 0; i < agentsN; i += 1) await writeFile(join(paths(ws).agents, `a${i}.md`), `---\nname: 에이전트${i}\n---\n\n일.\n`);
  const lines = [];
  for (let i = 0; i < eventsN; i += 1) lines.push(JSON.stringify({ ts: iso(Date.now() - (eventsN - i) * 60_000), type: 'turn', slug: `a${i % agentsN}`, ok: i % 7 !== 0, gist: `일 ${i}` }));
  await writeFile(join(paths(ws).root, 'events.jsonl'), `${lines.join('\n')}\n`);
}

test('companySuggestions: 캐시 적중(같은 파일·TTL 안) / 실패(결재 파일 바뀜·TTL 지남·숨김)', async () => {
  const ws = 'sug-cache';
  await seedCompany(ws);
  S._resetSuggestionCacheForTest();
  const first = await S.companySuggestions(ws);
  assert.ok(first.length >= 1 && first.length <= 3);
  await S.companySuggestions(ws);
  assert.deepEqual({ ...S.suggestionStats }, { computes: 1, hits: 1 }, '두 번째는 캐시');
  const { addApproval } = await import('../src/approvals.mjs');
  await addApproval(ws, { slug: 'a0', action: '오래된 결재', reason: 'x' });
  const later = new Date(Date.now() + 1000);
  await utimes(paths(ws).approvals, later, later);
  await S.companySuggestions(ws);
  assert.equal(S.suggestionStats.computes, 2, '결재 파일이 바뀌면 다시 계산');
  await S.companySuggestions(ws, { now: Date.now() + S.CACHE_TTL_MS + 1 });
  assert.equal(S.suggestionStats.computes, 3, 'TTL이 지나면 다시 계산');
  const target = first[0].id;
  await S.dismissSuggestion(ws, target);
  const after = await S.companySuggestions(ws);
  assert.ok(!after.some((s) => s.id === target), '숨긴 제안은 안 나온다');
  assert.equal(S.suggestionStats.computes, 4, '숨김은 캐시를 버린다');
  await assert.rejects(() => S.dismissSuggestion(ws, 'bad id with spaces'), (e) => e.errorCode === 'suggestion_dismiss_invalid');
});

test('회사 언어 en이면 영어 문안', async () => {
  const ws = 'sug-en';
  await seedCompany(ws, { eventsN: 0 });
  await updateCompany(ws, { lang: 'en' });
  S._resetSuggestionCacheForTest();
  const out = await S.companySuggestions(ws);
  assert.ok(out.length > 0);
  assert.match(out[0].title, /Hand .* a recurring task\?/);
});

test('pruneDismissed: 90일 지난 것·형식 밖 id 제거, 300개 상한', () => {
  const ids = { 'approval:ap-1': iso(NOW - 100 * D), 'retry:a:1': iso(NOW - D), 'bad id': iso(NOW) };
  for (let i = 0; i < 400; i += 1) ids[`routine:a${i}`] = iso(NOW - i * 60_000);
  const p = S.pruneDismissed(ids, NOW);
  assert.equal(Object.keys(p).length, 300);
  assert.ok(!('approval:ap-1' in p) && !('bad id' in p));
});
