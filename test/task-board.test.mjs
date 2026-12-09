// 업무 현황(유건 요청 2026-12-09 「lean-office에 있는 '업무 현황'을 '결재 대기' 아래에 넣고 … 아르고 에이전트들이 작업하는 현황 실시간으로 확인 가능한 상태」) — 백엔드 층.
// 여기서 잠그는 것:
//  ① answerSummary(순수) — 가림 → 공백 정리 → 300자(글자 묶음 경계 + '…'). 표 + 시드 고정 무작위 600회(상한·심은 비밀·예외 없음)
//  ② 확인(ack) 저장 — 형식 검사·요청 상한·중복 쓰기 0·7일 보존(쓰기 때만)·파일 상한·두 기기 합집합(sync mergeLedger) + 무작위 연산열 600회를 참조 모델과 대조
//  ③ taskBoard(GET 본체) — recent 최신순(옛 slice(-15).reverse() 버그), answer·acked 칸, 반복 GET의 쓰기 0(회사 폴더 전 파일 mtime 불변)
//  ④ 라우트 GET/POST 모양·csrf·본문 상한
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';

register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url)); // 라우트 실호출 — next/headers ESM 확장자 해석(agent-permission.test.mjs와 같은 관례)

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-task-board-'));
process.env.ARGO_ENC_VAULT = '0';
for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'ARGO_TENANT_OWNER', 'ARGO_LEDGER_SPLIT']) delete process.env[key];

const { answerSummary, turnAnswerField, ANSWER_MAX } = await import('../src/task-answer.mjs');
const tb = await import('../src/task-board.mjs');
const { addTaskAcks, readTaskAcks, parseAcks, pruneAcks, isAckId, taskBoard, ACK_FILE, ACK_TTL_MS, ACK_MAX_ROWS, ACK_MAX_PER_REQUEST, RECENT_MAX } = tb;
const { createCompany, paths } = await import('../src/workspace.mjs');
const { mergeLedger, isLedger, EXCLUDE, isFileLockedRel } = await import('../src/sync.mjs');
const { withFileLock } = await import('../src/mutex.mjs');

function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SEED = 20261209;
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const DAY = 24 * 60 * 60 * 1000;

let seq = 0;
async function company(n = 2) {
  const ws = `taskb-${++seq}`;
  await createCompany(ws, '린', '유건', '11111111-1111-4111-8111-111111111111', 'ko');
  await mkdir(paths(ws).agents, { recursive: true });
  for (let i = 0; i < n; i++) await writeFile(join(paths(ws).agents, `a${i}.md`), `---\nname: 크루${i}\nrole: r\nrunner: claude\n---\n카드\n`);
  return ws;
}
const ackPath = (ws) => join(paths(ws).root, ACK_FILE);

/* ─── ① 답변 요약 ─── */
test('answerSummary 표 — 없음·짧음·공백·메신저 판정 줄·한글·이모지·비밀·경계의 비밀', () => {
  for (const v of [null, undefined, '', '   \n\t ', 'MSGR: done', '\nMSGR: handoff\n']) assert.equal(answerSummary(v), null, `없음: ${JSON.stringify(v)}`);
  assert.equal(answerSummary('정리했습니다'), '정리했습니다');
  assert.equal(answerSummary('  첫 줄\n\n둘째   줄\t끝 '), '첫 줄 둘째 줄 끝');
  assert.equal(answerSummary('완료\nMSGR: done'), '완료', '사용자에게 안 보이는 판정 줄은 뺀다');
  assert.equal(answerSummary(42), '42');
  const ko = answerSummary('가'.repeat(1000));
  assert.equal(ko.length, ANSWER_MAX); assert.ok(ko.endsWith('…')); assert.equal(ko.slice(0, -1), '가'.repeat(ANSWER_MAX - 1));
  assert.equal(answerSummary('가'.repeat(300)), '가'.repeat(300), '정확히 300자는 자르지 않는다');
  const fam = '👨‍👩‍👧‍👦'; // ZWJ 묶음 11 코드 단위
  const em = answerSummary(fam.repeat(100));
  assert.ok(em.length <= ANSWER_MAX); assert.ok(em.endsWith('…'));
  assert.equal(em.slice(0, -1), fam.repeat((em.length - 1) / fam.length), '이모지 묶음 중간에서 자르지 않는다');
  const flag = answerSummary(`${'a'.repeat(298)}🇰🇷🇰🇷`); // 298 + 국기(4단위) — 299 자리에 안 들어가 국기 전체를 뺀다
  assert.equal(flag, `${'a'.repeat(298)}…`);
  assert.doesNotMatch(answerSummary('x'.repeat(298) + '😀'.repeat(5)), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, '짝 잃은 대리 쌍 없음');
  const key = `sk-ant-api03-${'S'.repeat(60)}`;
  assert.equal(answerSummary(`키는 ${key} 입니다`), '키는 sk-*** 입니다');
  // 경계에 걸친 비밀 — 자르기 전에 가리므로 앞 조각도 남지 않는다
  const edge = answerSummary(`${'가'.repeat(285)} ${key} 뒤`);
  assert.doesNotMatch(edge, /SSSS|sk-ant/);
  assert.match(answerSummary('Authorization: Bearer abcdefghijklmnop1234 끝'), /Bearer \*\*\*/);
  assert.match(answerSummary('DATABASE_URL=postgres://u:Pw12345678@h/d'), /\*\*\*/);
  assert.doesNotMatch(answerSummary('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----'), /MIIEow/);
  assert.equal(answerSummary('같은 글', 5), '같은 글');
});

test('turnAnswerField — 링크 범위 턴(evScrub)은 칸 없음, 빈 답도 칸 없음', () => {
  assert.deepEqual(turnAnswerField('답', { gist: '조직 방 지시' }), {});
  assert.deepEqual(turnAnswerField('', null), {});
  assert.deepEqual(turnAnswerField('답', null), { answer: '답' });
});

// 심는 비밀 — 값의 고유한 몸통(BODY)이 출력에 남으면 안 된다
const SECRET_MAKERS = [
  (b) => [`sk-ant-api03-${b}`, b], (b) => [`sk-proj-${b}`, b], (b) => [`ghp_${b.replace(/[^A-Za-z0-9]/g, 'a').slice(0, 36)}`, b.replace(/[^A-Za-z0-9]/g, 'a').slice(0, 36)],
  (b) => [`AKIA${b.toUpperCase().replace(/[^A-Z0-9]/g, 'Q').slice(0, 16)}`, b.toUpperCase().replace(/[^A-Z0-9]/g, 'Q').slice(0, 16)],
  (b) => [`Authorization: Bearer ${b}`, b], (b) => [`password=${b}`, b], (b) => [`OPENAI_API_KEY=${b}`, b],
  (b) => [`postgres://user:${b}@db.example:5432/x`, b], (b) => [`-----BEGIN PRIVATE KEY-----\n${b}\n-----END PRIVATE KEY-----`, b],
  (b) => [`xoxb-${b.replace(/[^A-Za-z0-9-]/g, 'a')}`, b.replace(/[^A-Za-z0-9-]/g, 'a')], (b) => [`"client_secret": "${b}"`, b],
];
const NOISE = ['가', '나', '한글 ', '업무 ', '😀', '👨‍👩‍👧', '🇰🇷', 'é', 'é', ' ', '\n', '\t', '**굵게**', '# 제목\n', '- 항목\n', '`code`', '```\n블록\n```', 'abc ', '…', '​', 'MSGR: done'];
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

test(`속성(시드 ${SEED}, 600회): 요약은 300자를 넘지 않고, 심은 비밀 몸통이 없고, 던지지 않는다`, () => {
  const r = mulberry32(SEED);
  for (let i = 0; i < 600; i++) {
    const parts = []; const bodies = [];
    const n = Math.floor(r() * 60);
    for (let k = 0; k < n; k++) parts.push(pick(r, NOISE).repeat(1 + Math.floor(r() * 20)));
    const secrets = Math.floor(r() * 3);
    for (let s = 0; s < secrets; s++) {
      const body = `Zq${Array.from({ length: 30 + Math.floor(r() * 20) }, () => pick(r, ALNUM)).join('')}9`;
      const [text, mustHide] = pick(r, SECRET_MAKERS)(body);
      bodies.push(mustHide);
      parts.splice(Math.floor(r() * (parts.length + 1)), 0, ` ${text} `);
    }
    const input = parts.join('');
    let out;
    assert.doesNotThrow(() => { out = answerSummary(input); }, `seed=${SEED} i=${i}`);
    assert.ok(out === null || typeof out === 'string', `i=${i}`);
    if (out === null) continue;
    assert.ok(out.length <= ANSWER_MAX, `i=${i} 길이 ${out.length}`);
    assert.doesNotMatch(out, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, `i=${i} 짝 잃은 대리 쌍`);
    assert.doesNotMatch(out, /[\n\t]/, `i=${i} 한 줄`);
    for (const b of bodies) assert.ok(!out.includes(b.slice(0, 12)) && !out.includes(b.slice(-12)), `i=${i} 비밀 조각이 남았다: ${b}`);
  }
});

/* ─── ② 확인 저장 ─── */
const T0 = Date.parse('2026-12-09T00:00:00.000Z');
const idAt = (slug, ms) => `${slug}:${new Date(ms).toISOString()}`;

test('isAckId — 프런트 모양(slug:ISO)만, 경로·공백·긴 값·날짜 아님은 거절', () => {
  for (const ok of ['a0:2026-12-09T00:00:00.000Z', 'crew-1:2026-12-09T01:02:03Z', '서윤:2026-12-09T01:02:03.123+09:00']) assert.equal(isAckId(ok), true, ok);
  for (const bad of ['', 'a0', ':2026-12-09T00:00:00.000Z', 'null:x', 'a/b:2026-12-09T00:00:00Z', '../x:2026-12-09T00:00:00Z', '.dot:2026-12-09T00:00:00Z', 'a b:2026-12-09T00:00:00Z',
    'a:2026-13-45T99:99:99Z', 'a:2026-12-09', `${'a'.repeat(120)}:2026-12-09T00:00:00Z`, 42, null, {}, ['a:2026-12-09T00:00:00Z']]) assert.equal(isAckId(bad), false, JSON.stringify(bad));
});

test('확인 추가 — 추가·중복(쓰기 0)·모르는 id(형식만 맞으면 저장)·잘못된 id(전부 거절, 쓰기 0)·200개 상한', async () => {
  const ws = await company();
  assert.deepEqual([...await readTaskAcks(ws)], [], '파일 없음 = 빈 집합');
  const a = idAt('a0', T0), b = idAt('a1', T0 + 1000);
  let r = await addTaskAcks(ws, [a, b, a], T0);
  assert.deepEqual(r, { added: 2, total: 2, wrote: true });
  const m1 = (await stat(ackPath(ws))).mtimeMs; const body1 = await readFile(ackPath(ws), 'utf8');
  await new Promise((res) => setTimeout(res, 20));
  r = await addTaskAcks(ws, [b, a], T0 + 5000);
  assert.deepEqual(r, { added: 0, total: 2, wrote: false }, '전부 이미 확인 — 쓰지 않는다');
  assert.equal((await stat(ackPath(ws))).mtimeMs, m1); assert.equal(await readFile(ackPath(ws), 'utf8'), body1);
  r = await addTaskAcks(ws, [idAt('nobody', T0)], T0);
  assert.equal(r.added, 1, '아직 동기화 안 된 다른 기기 항목일 수 있어 형식만 본다');
  await assert.rejects(addTaskAcks(ws, [idAt('a0', T0 + 9), '../../etc:2026-12-09T00:00:00Z'], T0), { code: 'ACK_INVALID' });
  assert.equal((await readTaskAcks(ws)).has(idAt('a0', T0 + 9)), false, '하나라도 틀리면 아무것도 안 쓴다');
  for (const bad of [undefined, null, 'a0:2026-12-09T00:00:00Z', [], {}, Array.from({ length: ACK_MAX_PER_REQUEST + 1 }, (_, i) => idAt('a0', T0 + i))]) {
    await assert.rejects(addTaskAcks(ws, bad, T0), { code: 'ACK_INVALID' });
  }
  r = await addTaskAcks(ws, Array.from({ length: ACK_MAX_PER_REQUEST }, (_, i) => idAt('a2', T0 + i)), T0);
  assert.equal(r.added, ACK_MAX_PER_REQUEST, '200개는 받는다');
});

test('보존 — 쓰기 때만, 확인 시각 7일 지난 줄을 걷는다(7일 안은 남긴다). 읽기는 걷지 않는다', async () => {
  const ws = await company();
  await addTaskAcks(ws, [idAt('a0', T0)], T0);
  await addTaskAcks(ws, [idAt('a0', T0 + 1)], T0 + 6 * DAY);
  assert.equal((await readTaskAcks(ws)).size, 2);
  const before = await readFile(ackPath(ws), 'utf8');
  await readTaskAcks(ws); // 읽기만 — 8일이 지나도 파일은 그대로(걷기는 쓰기 때만)
  assert.equal(await readFile(ackPath(ws), 'utf8'), before);
  await addTaskAcks(ws, [idAt('a0', T0 + 2)], T0 + 7 * DAY + 1);
  const left = await readTaskAcks(ws);
  assert.equal(left.has(idAt('a0', T0)), false, '7일 지난 확인은 걷힌다');
  assert.equal(left.has(idAt('a0', T0 + 1)), true, '1일 된 확인은 남는다');
  assert.equal(left.has(idAt('a0', T0 + 2)), true);
});

test('파일 상한 — 최근 확인 2000줄만 남긴다', () => {
  const m = new Map(Array.from({ length: ACK_MAX_ROWS + 50 }, (_, i) => [idAt('a0', T0 + i), T0 + i]));
  const p = pruneAcks(m, T0 + ACK_MAX_ROWS + 50);
  assert.equal(p.size, ACK_MAX_ROWS);
  assert.equal(p.has(idAt('a0', T0 + 49)), false); assert.equal(p.has(idAt('a0', T0 + 50)), true);
});

test('두 기기 합집합 — `.task-acks.jsonl`은 동기화 대상이고 원장처럼 줄 합집합으로 합쳐진다', async () => {
  assert.equal(isLedger(ACK_FILE), true); assert.equal(EXCLUDE(ACK_FILE), false, '기기 로컬 제외 목록에 없다(동기화된다)');
  const A = await company(); const B = await company();
  await addTaskAcks(A, [idAt('a0', T0), idAt('a1', T0)], T0);
  await addTaskAcks(B, [idAt('a1', T0), idAt('a0', T0 + 5)], T0 + 10);
  const merged = mergeLedger(await readFile(ackPath(A)), await readFile(ackPath(B)));
  assert.deepEqual([...parseAcks(merged.toString('utf8')).keys()].sort(), [idAt('a0', T0), idAt('a0', T0 + 5), idAt('a1', T0)].sort());
  assert.equal(parseAcks(merged.toString('utf8')).get(idAt('a1', T0)), T0 + 10, '같은 id가 두 줄이면 늦은 확인 시각');
  await writeFile(ackPath(A), merged); // 합친 파일 위에 다시 써도 깨지지 않는다
  const r = await addTaskAcks(A, [idAt('a1', T0 + 7)], T0 + 20);
  assert.equal(r.total, 4);
  assert.equal(parseAcks('깨진 줄\n{"id":"x","at":"y"}\n{"id":"a0:2026-12-09T00:00:00Z","at":"2026-12-09T00:00:00Z"}\n').size, 1, '깨진 줄은 건너뛴다');
});

test(`속성(시드 ${SEED + 1}, 600 연산): 무작위 추가·시간 흐름·기기 합치기 뒤 확인 집합 = 참조 모델, 7일 안의 확인은 걷히지 않는다`, async () => {
  const r = mulberry32(SEED + 1);
  const devs = [await company(), await company()];
  const model = [new Map(), new Map()]; // id → 확인 시각(참조 모델: 쓰기 때만 7일 걷기)
  const pool = Array.from({ length: 40 }, (_, i) => idAt(`a${i % 5}`, T0 + i * 1000));
  let now = T0;
  const modelPrune = (m) => { for (const [id, at] of m) if (at < now - ACK_TTL_MS) m.delete(id); };
  for (let op = 0; op < 600; op++) {
    now += Math.floor(r() * DAY * 0.8);
    const d = Math.floor(r() * 2);
    const kind = r();
    if (kind < 0.7) {
      const ids = Array.from({ length: 1 + Math.floor(r() * 5) }, () => pick(r, pool));
      const fresh = [...new Set(ids)].filter((id) => !model[d].has(id));
      const res = await addTaskAcks(devs[d], ids, now);
      if (fresh.length) { for (const id of fresh) model[d].set(id, now); modelPrune(model[d]); }
      assert.equal(res.wrote, fresh.length > 0, `op=${op} 쓰기 여부`);
    } else if (kind < 0.85) {
      // 동기화 충돌 합치기(두 파일 줄 합집합을 양쪽에) — 모델: 합집합, 같은 id는 늦은 시각
      const bufs = await Promise.all(devs.map((ws) => readFile(ackPath(ws)).catch(() => Buffer.from(''))));
      const merged = mergeLedger(bufs[0], bufs[1]);
      for (const ws of devs) await writeFile(ackPath(ws), merged);
      const u = new Map(model[0]); for (const [id, at] of model[1]) if (!(u.get(id) >= at)) u.set(id, at);
      model[0] = new Map(u); model[1] = new Map(u);
    } else {
      await readTaskAcks(devs[d]); // 읽기는 아무것도 바꾸지 않는다
    }
    for (const k of [0, 1]) {
      const got = parseAcks(await readFile(ackPath(devs[k]), 'utf8').catch(() => ''));
      assert.deepEqual([...got.keys()].sort(), [...model[k].keys()].sort(), `op=${op} dev=${k} 집합`);
      for (const [id, at] of model[k]) if (at >= now - ACK_TTL_MS) assert.ok(got.has(id), `op=${op} 7일 안의 확인이 사라졌다: ${id}`);
    }
  }
});

test('크루 셸 방어 — 셸 명령이 `.task-acks.jsonl`을 건드리면 걸리고, 비슷한 평범한 이름은 통과', async () => {
  const { shellNamesGuarded } = await import('../src/permission-gate.mjs');
  assert.equal(shellNamesGuarded('cat .task-acks.jsonl'), true);
  assert.equal(shellNamesGuarded('echo x > ../ws/.task-acks.jsonl'), true);
  assert.equal(shellNamesGuarded('cat notes/task-acks.md'), false);
});

test('동기화와 같은 잠금 — sync가 `<회사>/.task-acks.jsonl` 잠금을 쥔 동안 확인 추가는 기다렸다가 sync가 쓴 내용 위에 더한다', async () => {
  assert.equal(isFileLockedRel(ACK_FILE), true, 'sync guarded()가 이 파일을 잠그고 재확인한다');
  const ws = await company();
  await addTaskAcks(ws, [idAt('a0', T0)], T0);
  const syncPath = join(paths(ws).root, ACK_FILE); // sync.mjs relFull(rel)과 같은 경로 = 같은 `<file>.lockd`
  let pending;
  await withFileLock(syncPath, async () => {
    pending = addTaskAcks(ws, [idAt('a1', T0)], T0 + 1);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal((await readTaskAcks(ws)).has(idAt('a1', T0)), false, '잠금 안에서는 아직 쓰지 않았다');
    await writeFile(syncPath, `${JSON.stringify({ id: idAt('remote', T0), at: new Date(T0).toISOString() })}\n${await readFile(syncPath, 'utf8')}`); // 다른 기기 줄을 받아 씀
  });
  await pending;
  assert.deepEqual([...await readTaskAcks(ws)].sort(), [idAt('a0', T0), idAt('a1', T0), idAt('remote', T0)].sort(), '받은 줄과 새 확인이 모두 남는다');
});

test('회사 없음·잘못된 회사 id — POST는 폴더를 만들지 않고 ACK_NO_COMPANY, 읽기는 빈 집합', async () => {
  await assert.rejects(addTaskAcks('no-such-co', [idAt('a0', T0)], T0), { code: 'ACK_NO_COMPANY' });
  await assert.rejects(addTaskAcks('../bad', [idAt('a0', T0)], T0), { code: 'ACK_NO_COMPANY' });
  assert.equal((await readdir(process.env.ARGO_ROOT)).includes('no-such-co'), false, '유령 회사 폴더 없음');
  assert.equal((await readTaskAcks('../bad')).size, 0);
  assert.deepEqual(await taskBoard('../bad'), { running: [], recent: [] }, '옛 라우트처럼 빈 값(500 아님)');
});

/* ─── ③ taskBoard ─── */
async function walkMtimes(dir, out = {}) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walkMtimes(p, out); else out[p] = (await stat(p)).mtimeMs;
  }
  return out;
}

test('taskBoard — recent는 최신 15개(최신순), answer·acked 칸, 반복 GET은 회사 폴더 어떤 파일도 쓰지 않는다', async () => {
  const ws = await company(3);
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const e = { ts: new Date(T0 + i * 60_000).toISOString(), type: i % 10 === 3 ? 'memory' : 'turn', slug: `a${i % 3}`, source: 'deck', gist: `지시 ${i}`, ok: i !== 38, ms: 100 };
    if (i === 39) e.answer = `완료 sk-ant-api03-${'L'.repeat(40)} ${'나'.repeat(400)}`; // 옛 판·다른 기기가 가리지 않고 남긴 줄이어도 응답에서 가리고 자른다
    if (i === 37) e.answer = '보고서 정리 끝';
    rows.push(JSON.stringify(e));
  }
  await writeFile(join(paths(ws).root, 'events.jsonl'), `${rows.join('\n')}\n`);
  await addTaskAcks(ws, [idAt('a1', T0 + 37 * 60_000)], Date.now());
  const before = await walkMtimes(paths(ws).root);
  let board;
  for (let k = 0; k < 5; k++) board = await taskBoard(ws);
  assert.deepEqual(await walkMtimes(paths(ws).root), before, '반복 GET — 회사 폴더 파일 mtime·목록 불변(유휴 쓰기 0)');
  const { recent, running } = board;
  assert.deepEqual(running, []);
  assert.equal(recent.length, RECENT_MAX);
  assert.equal(recent[0].ts, new Date(T0 + 39 * 60_000).toISOString(), '첫 항목이 가장 최근 턴이다(옛 slice(-15).reverse()는 200줄 창의 오래된 쪽)');
  for (let i = 1; i < recent.length; i++) assert.ok(recent[i - 1].ts > recent[i].ts, '최신순');
  assert.ok(!recent.some((e) => e.type === 'memory'));
  assert.ok(recent[0].answer.length <= ANSWER_MAX); assert.doesNotMatch(recent[0].answer, /LLLL/);
  const r37 = recent.find((e) => e.ts === new Date(T0 + 37 * 60_000).toISOString());
  assert.equal(r37.answer, '보고서 정리 끝'); assert.equal(r37.acked, true); assert.equal(r37.gist, '지시 37');
  const r38 = recent.find((e) => e.ts === new Date(T0 + 38 * 60_000).toISOString());
  assert.equal('answer' in r38, false, '답이 없으면 칸 없음(화면은 gist)'); assert.equal('acked' in r38, false); assert.equal(r38.ok, false);
  assert.deepEqual(Object.keys(r38).sort(), ['gist', 'ms', 'ok', 'slug', 'source', 'ts', 'type'], '종전 칸 그대로');
});

/* ─── ④ 라우트 ─── */
test('라우트 GET/POST /api/companies/[ws]/tasks — 모양·csrf·검사·본문 상한, POST 뒤 GET에 acked', async () => {
  const ws = await company(1);
  await writeFile(join(paths(ws).root, 'events.jsonl'), `${JSON.stringify({ ts: '2026-12-09T03:00:00.000Z', type: 'turn', slug: 'a0', gist: 'g', ok: true, answer: '답' })}\n`);
  const route = await import('../app/api/companies/[ws]/tasks/route.js');
  const ctx = { params: Promise.resolve({ ws }) };
  const post = (body, headers = {}) => route.POST(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }), ctx);
  let res = await post({ ack: ['a0:2026-12-09T03:00:00.000Z'] }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(res.status, 403, 'cross-site 거절');
  assert.equal((await readTaskAcks(ws)).size, 0);
  res = await post({ ack: ['a0:2026-12-09T03:00:00.000Z'] }, { 'sec-fetch-site': 'same-origin' });
  assert.equal(res.status, 200); assert.deepEqual(await res.json(), { ok: true, added: 1, total: 1 });
  res = await post({ ack: ['a0:2026-12-09T03:00:00.000Z'] });
  assert.deepEqual(await res.json(), { ok: true, added: 0, total: 1 }, '중복 — 쓰지 않음');
  for (const bad of [{ ack: ['nope'] }, { ack: 'a0:2026-12-09T03:00:00.000Z' }, {}, 'not json', { ack: Array.from({ length: 201 }, (_, i) => `a0:2026-12-09T03:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`) }]) {
    res = await post(bad);
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 60)); assert.equal((await res.json()).code, 'ACK_INVALID');
  }
  res = await route.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ ack: ['a0:2026-12-09T03:00:00.000Z'] }) }), { params: Promise.resolve({ ws: 'no-such-co' }) });
  assert.equal(res.status, 404);
  res = await post(JSON.stringify({ ack: ['a0:2026-12-09T03:00:00.000Z'], pad: 'x'.repeat(70 * 1024) }));
  assert.equal(res.status, 413);
  const g = await (await route.GET(new Request('http://x'), ctx)).json();
  assert.deepEqual(g.recent, [{ ts: '2026-12-09T03:00:00.000Z', type: 'turn', slug: 'a0', ok: true, ms: null, gist: 'g', source: null, answer: '답', acked: true }]);
});
