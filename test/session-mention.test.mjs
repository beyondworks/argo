// 답 글의 '@이름' 줄 = 세션 메시지(session-mention.mjs, 유건 요청 2026-12-08). 러너와 무관한 글자 규칙이라 파서를 순수 함수로 잠그고,
// 보내기(dispatchMentions)는 세션 메시지 모듈의 턴 실행기를 가짜로 바꿔 "누구에게 몇 번 갔는가"를 센다. 실제 러너 왕복은 -cli·-sdk 파일.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from './helpers/tmp.mjs';
// 작업 공간 루트(WS_ROOT)는 src/workspace.mjs를 처음 불러올 때 고정된다 — src 모듈보다 먼저 임시 루트를 정한다.
// (예전엔 before()에서 정해 시험이 <저장소>/workspaces에 썼고, CI에서 같은 폴더를 쓰는 다른 시험 프로세스와 상태가 섞여 「사슬 상한·중복」이 실패했다)
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-mention-'));
process.env.ARGO_ENC_VAULT = '0';
const { parseMentions, mentionAllowed, mentionPrompt } = await import('../src/session-mention.mjs');

const AG = [
  { slug: 'minsu', name: '민수' }, { slug: 'kim', name: '김' }, { slug: 'kim-minsu', name: '김 민수' },
  { slug: 'jieun', name: '지은' }, { slug: 'bob', name: 'Bob Lee' }, { slug: 'ann', name: 'Ann' },
  { slug: 'dup1', name: '쌍둥이' }, { slug: 'dup2', name: '쌍둥이' },
];
const pm = (t) => parseMentions(t, AG);

test('줄 머리의 @이름만 — 내용은 그 줄 나머지 + 빈 줄 전까지 이어진 줄', () => {
  const r = pm('보고드립니다.\n@민수 이 표 검토해 줄래?\n표: A, B\n\n끝.');
  assert.deepEqual(r.mentions, [{ slug: 'minsu', name: '민수', message: '이 표 검토해 줄래?\n표: A, B' }]);
  assert.deepEqual(r.unknown, []);
});

test('긴 이름 먼저 — 「김 민수」가 「김」보다 먼저, 이름 뒤 구두점은 경계, 공백 3칸 들여쓰기까지', () => {
  assert.deepEqual(pm('@김 민수 확인 부탁').mentions.map((m) => [m.slug, m.message]), [['kim-minsu', '확인 부탁']]);
  assert.deepEqual(pm('@김 확인 부탁').mentions.map((m) => [m.slug, m.message]), [['kim', '확인 부탁']]);
  assert.deepEqual(pm('@민수, 이거 봐 줘').mentions.map((m) => m.message), ['이거 봐 줘']);
  assert.deepEqual(pm('@민수: 이거 봐 줘').mentions.map((m) => m.message), ['이거 봐 줘']);
  assert.deepEqual(pm('   @bob lee hi').mentions.map((m) => [m.slug, m.message]), [['bob', 'hi']], '영문 이름은 대소문자 무시 + 공백 든 이름');
  assert.deepEqual(pm('@KIM-MINSU 슬러그로').mentions.map((m) => m.slug), ['kim-minsu'], 'slug도 된다');
});

test('보내지 않는 것 — 코드 울타리·인용·들여쓰기 4칸·문장 중간·이메일·이름 뒤 다른 글자', () => {
  for (const t of [
    '```\n@민수 코드 안\n```',
    '~~~md\n@민수 물결 울타리 안\n~~~',
    '> @민수 인용',
    '    @민수 들여쓰기 코드',
    '오늘 @민수 님과 이야기했다',
    'mail: a@b.com',
    '@민수님 안녕', // 정확히 일치가 아니다 — 모르는 이름으로 안내
  ]) assert.deepEqual(pm(t).mentions, [], t);
  assert.deepEqual(pm('@민수님 안녕').unknown, [{ name: '민수님', code: 'UNKNOWN' }]);
  assert.deepEqual(pm('```\n@없는사람 x\n```').unknown, [], '울타리 안은 안내도 없다');
  assert.deepEqual(pm('@everyone 회의 시작\n@param x 값\n@전체 확인').unknown, [], '흔한 @말(채팅 관용어·주석 태그)은 모르는 이름 안내를 띄우지 않는다(검수 LOW-7)');
});

test('여러 명·합치기·모르는 이름·겹치는 이름', () => {
  const r = pm('@민수 @지은 같이 봐 줘\n\n@민수 그리고 하나 더\n@누구 이건?\n@쌍둥이 너도');
  assert.deepEqual(r.mentions.map((m) => [m.slug, m.message]), [['minsu', '같이 봐 줘\n\n그리고 하나 더'], ['jieun', '같이 봐 줘']], '같은 상대는 한 통, 처음 나온 순서');
  assert.deepEqual(r.unknown, [{ name: '누구', code: 'UNKNOWN' }, { name: '쌍둥이', code: 'AMBIGUOUS' }]);
  assert.deepEqual(pm('@dup1 slug는 하나라 된다').mentions.map((m) => m.slug), ['dup1']);
  assert.deepEqual(pm('@민수').mentions, [], '내용이 없으면 보내지 않는다');
  assert.deepEqual(pm('@민수\n다음 줄이 내용').mentions.map((m) => m.message), ['다음 줄이 내용']);
});

test('던지지 않는다 — 이상한 입력', () => {
  for (const t of [null, undefined, 42, {}, '@', '@@@', '@\n@', '```', '@'.repeat(5000), '\u0000@민수 x']) assert.doesNotThrow(() => parseMentions(t, AG));
  assert.doesNotThrow(() => parseMentions('@민수 x', null));
  assert.deepEqual(parseMentions('@민수 x', [{ name: '이름만' }, null, { slug: 'minsu', name: '민수' }]).mentions.map((m) => m.slug), ['minsu']);
});

// ── 성질 시험: 무작위 문서 1500개(씨앗 고정). 생성할 때 "보내야 할 것"을 따로 적어 두고 파서 결과와 맞춘다.
function prng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const KNOWN = [['minsu', '민수'], ['jieun', '지은'], ['bob', 'Bob Lee'], ['ann', 'Ann'], ['kim-minsu', '김 민수']];
const WORDS = ['검토', '부탁해', 'the table', '확인', 'ok?', '표 A,B', '오늘 회의', 'numbers 1 2 3', '좋아요!', '다음 단계'];
test('성질 — 1500개 무작위 문서: 줄 머리·울타리 밖·정확한 이름만, 순서 유지, 예외 없음', () => {
  const rnd = prng(20261208);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const text = () => Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(WORDS)).join(' ');
  for (let n = 0; n < 1500; n += 1) {
    const lines = []; const want = new Map();
    const blocks = 1 + Math.floor(rnd() * 7);
    for (let b = 0; b < blocks; b += 1) {
      const kind = Math.floor(rnd() * 8);
      const [slug, name] = pick(KNOWN);
      const shown = rnd() < 0.3 ? name.toUpperCase() : name;
      if (kind === 0) { // 진짜 멘션 + 이어진 줄
        const body = [text()]; if (rnd() < 0.5) body.push(text());
        const punct = pick(['', ',', ':']);
        lines.push(`@${shown}${punct} ${body[0]}`, ...body.slice(1));
        const e = want.get(slug) ?? []; e.push(body.join('\n')); want.set(slug, e);
      } else if (kind === 1) { const f = pick(['```', '~~~', '````']); lines.push(f, `@${shown} ${text()}`, text(), f); }
      else if (kind === 2) lines.push(`> @${shown} ${text()}`);
      else if (kind === 3) lines.push(`${text()} @${shown} ${text()}`);
      else if (kind === 4) lines.push(`${text()} ${pick(['a@b.com', 'x@민수.kr', 'mail@Ann.io'])}`);
      else if (kind === 5) lines.push(`    @${shown} ${text()}`);
      else if (kind === 6) { const [, one] = pick(KNOWN.filter(([s]) => ['minsu', 'jieun', 'ann'].includes(s))); lines.push(`@${one}${pick(['님', 'x', '_', '-a'])} ${text()}`); } // 이름 뒤에 다른 글자 — 정확히 일치가 아니다(공백 든 이름·다른 이름의 앞부분인 이름은 빼고)
      else lines.push(text());
      lines.push(''); // 블록 사이 빈 줄 — 내용 경계
    }
    const doc = lines.join(rnd() < 0.1 ? '\r\n' : '\n');
    let got;
    assert.doesNotThrow(() => { got = parseMentions(doc, AG); }, doc);
    const expect = [...want.entries()].map(([slug, parts]) => [slug, parts.join('\n\n')]);
    assert.deepEqual(got.mentions.map((m) => [m.slug, m.message]), expect, `case ${n}:\n${doc}`);
    assert.ok(got.unknown.every((u) => u.code === 'UNKNOWN' || u.code === 'AMBIGUOUS'));
  }
});
test('성질 — 무작위 글자열 3000개에서 예외 없음, 결과는 늘 같은 모양', () => {
  const rnd = prng(7);
  const ALPH = ['@', '`', '~', '>', ' ', '\n', '\r', '민', '수', 'a', '.', ',', ':', '김', '\t', '＠', '😀', '́'];
  for (let n = 0; n < 3000; n += 1) {
    const s = Array.from({ length: Math.floor(rnd() * 60) }, () => ALPH[Math.floor(rnd() * ALPH.length)]).join('');
    const r = parseMentions(s, AG);
    assert.ok(Array.isArray(r.mentions) && Array.isArray(r.unknown));
    for (const m of r.mentions) assert.ok(AG.some((a) => a.slug === m.slug) && m.message.trim().length > 0);
  }
});

test('보낼 수 있는 턴 — 세션 메시지 도구와 같은 조건 + 손님·목표 회차 제외', () => {
  const ok = { sessCtx: { relaxed: true, tree: 't' }, hop: 0, cap: 4 };
  assert.equal(mentionAllowed(ok), true, '주인 1:1');
  for (const [why, extra] of [
    ['메신저', { mirrorCtx: { kind: 'msgr' } }], ['메신저 규칙', { mirrorCtx: { kind: 'msgr-rules' } }], ['링크 범위·텔레그램', { mirrorCtx: { kind: 'scope' } }],
    ['회의실', { mirrorCtx: { room: 'r' }, source: 'room' }], ['손님', { guest: true }], ['목표 회차', { goalTurn: { id: 'g' } }],
    ['CLI 한 번 실행', { sessCtx: { blocked: true } }], ['경쟁', { source: 'compete' }], ['체험', { source: 'trial' }], ['사슬 끝', { hop: 4 }], ['문맥 없음', { sessCtx: null }],
  ]) assert.equal(mentionAllowed({ ...ok, ...extra }), false, why);
});

test('프롬프트 안내 — ko/en 모두 "@이름으로 줄 시작"과 동료 이름, 동료가 없으면 빈 글', () => {
  const ko = mentionPrompt([{ slug: 'minsu', name: '민수' }], 'ko');
  assert.match(ko, /한 줄을 @이름으로 시작하라/); assert.match(ko, /동료: 민수/);
  const en = mentionPrompt([{ slug: 'minsu', name: '민수' }], 'en');
  assert.match(en, /start a line of your answer with @name/); assert.match(en, /Colleagues: 민수/);
  assert.equal(mentionPrompt([], 'ko'), '');
});

// ── 보내기: 세션 메시지 모듈로 실제 전송(턴 실행기만 가짜)
let sm; let dm; let thread; let paths;
const calls = [];
// 붙잡기 — 이 상대의 턴을 시험이 놓을 때까지 끝내지 않는다(답 기다리는 상태를 시간에 기대지 않고 만든다. CI에서 가짜 턴이 먼저 끝나 기다림 기록이 지워지던 경합)
let hold = null;
const WS = 'mention-a';
before(async () => {
  ({ paths } = await import('../src/workspace.mjs'));
  thread = await import('../src/thread.mjs');
  sm = await import('../src/session-msg.mjs');
  dm = await import('../src/session-mention.mjs');
  await mkdir(paths(WS).agents, { recursive: true });
  await writeFile(paths(WS).company, JSON.stringify({ id: WS, name: WS, lang: 'ko' }));
  for (const [slug, name, extra] of [['a', '알파', ''], ['b', '브라보', ''], ['c', '찰리', ''], ['ext', '외부봇', 'runner: http\n']]) {
    await writeFile(join(paths(WS).agents, `${slug}.md`), `---\nname: ${name}\nrole: 검증\n${extra}---\n${name}\n`);
  }
  sm._setRunTurnForTest(async (ws, slug, prompt, sid, opts) => { calls.push({ slug, prompt, opts }); if (hold?.slug === slug) await hold.p; return { reply: `${slug} 답`, sessionId: sid }; });
});
after(async () => { await rm(process.env.ARGO_ROOT, { recursive: true, force: true }).catch(() => {}); });
beforeEach(async () => { calls.length = 0; await sm._resetForTest(); await mkdir(paths(WS).chats, { recursive: true }); for (const s of ['a', 'b', 'c']) await writeFile(join(paths(WS).chats, `${s}.json`), JSON.stringify({ sessionId: `s-${s}`, messages: [] })); });
const msgs = async (slug) => (await thread.loadThread(WS, slug)).messages;
const root = () => ({ hop: 0, chain: [], sessCtx: { relaxed: true, tree: null } });

test('보내기 — @브라보 줄은 B 세션으로 들어가고 B 답이 A를 깨운다(사슬·예산은 보낸 턴 값)', async () => {
  const r = await dm.dispatchMentions(WS, 'a', '진행 상황입니다.\n@브라보 이 표 검토해 줄래?\n표: 1,2', root());
  assert.deepEqual(r.sent, ['b']);
  await sm._drainForTest();
  assert.deepEqual(calls.map((c) => c.slug), ['b', 'a'], 'B 한 번, 답이 온 뒤 A 한 번');
  assert.match(calls[0].prompt, /동료 에이전트 알파/); assert.match(calls[0].prompt, /이 표 검토해 줄래\?\n표: 1,2/);
  assert.equal(calls[0].opts.hop, 1); assert.equal(calls[0].opts.sessionChain.relaxed, true);
  assert.match(calls[1].prompt, /b 답/);
});

test('보내지 않음 — 자기 자신·외부 봇·건너뛸 상대(도구로 이미 보냄)·한도 0, 모르는 이름은 방에 한 줄', async () => {
  const r = await dm.dispatchMentions(WS, 'a', '@알파 나에게\n\n@외부봇 바깥\n\n@찰리 이미 도구로 보냄\n\n@델타 누구?\n\n@브라보 이건 한도 밖', { ...root(), skip: new Set(['c']), max: 0 });
  assert.deepEqual(r.sent, []);
  assert.deepEqual(r.skipped.sort(), ['a', 'b', 'c']);
  assert.deepEqual(r.unknown, ['외부봇', '델타'], '외부 봇은 보낼 대상이 아니다 — 모르는 이름과 같이 안내');
  await sm._drainForTest();
  assert.equal(calls.length, 0);
  const notes = (await msgs('a')).filter((m) => m.src?.code === 'mention');
  assert.equal(notes.length, 1, '안내는 한 줄');
  assert.match(notes[0].text, /@외부봇, @델타/); assert.equal(notes[0].src.kind, 'session'); assert.equal(notes[0].src.dir, 'notice');
});

test('사슬 상한·중복 — 상한 단계면 보내지 않고 방에 안전 정지 안내, 답을 기다리는 상대에게는 조용히 건너뛴다', async () => {
  const cap = await dm.dispatchMentions(WS, 'a', '@브라보 더', { hop: 4, chain: ['x', 'y', 'z', 'w'], sessCtx: { relaxed: true, tree: null } });
  assert.deepEqual(cap.sent, []);
  assert.match((await msgs('a')).find((m) => m.src?.code === 'cap').text, /안전 정지/);
  let release; hold = { slug: 'c', p: new Promise((r) => { release = r; }) };
  try {
    await sm.sendSessionMessage(WS, { room: 'a', sender: { slug: 'a' }, to: 'c', message: '먼저', hop: 0, chain: [], relaxed: true }); // 답 기다리는 중(찰리 턴을 붙잡아 둔다)
    const dup = await dm.dispatchMentions(WS, 'a', '@찰리 또', root());
    assert.deepEqual(dup.sent, []); assert.deepEqual(dup.skipped, ['c']);
  } finally { release(); hold = null; }
  await sm._drainForTest();
});
