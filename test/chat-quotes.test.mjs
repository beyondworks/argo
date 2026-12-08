// 1:1 대화 인용(quotes) — 유건 2026-12-08 「'빨간펜' 기능 빼고 하이라이트 하면 '인용' 버튼 뜨면서 거기서 내용 적으면 채팅창에 차곡차곡 쌓이게 해줘. 한 번에 인용 보낼 수 있도록.」
// 잠그는 것:
//  ① 라우트 검사 — 형식이 틀린 quotes는 400 + errorCode(표시 언어 문구), 러너를 부르지 않고 스레드에 쓰지 않는다.
//  ② 지시문 — 서버가 만든 글 = 화면이 지금 합쳐 보내는 글(바이트 동일, 회사 언어 머리). 둘 다 보내도 머리는 한 번.
//  ③ 저장 모양 — 사장 줄 text = 지시문, quotes·typed 구조 필드. 인용이 없는 옛 경로는 줄 모양·지시문이 종전 그대로.
//  ④ 읽기 — GET이 옛 줄·새 줄이 섞인 스레드를 그대로 돌려주고, 동기화 병합이 quotes를 보존한다.
//  ⑤ 성질 시험 — 무작위 quotes 600건(시드 고정): 검사는 규격 안 입력만 받고, 지시문은 인용을 빠뜨리지 않고 순서를 지키며 던지지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-quotes-'));
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; // 인증 off — 로컬 1인 모드로 라우트가 가드를 지난다
register(new URL('./helpers/chat-route-stub.mjs', import.meta.url));
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
const stub = await import('./helpers/chat-route-stub.mjs');
const route = await import('../app/api/companies/[ws]/chat/route.js');
const { parseQuotes, composeQuoted, quotesBlock } = await import('../src/chat-quotes.mjs');
const { paths } = await import('../src/workspace.mjs');
const { loadThread } = await import('../src/thread.mjs');
const { mergeThread } = await import('../src/sync.mjs');

// 화면이 지금 합치는 글(app/c/[ws]/crew/[slug]/page.jsx send()·quotesBlock — feat/aimee-look) 그대로 옮긴 기대값. src를 되비추지 않는다.
const HEAD = { ko: '아래 인용한 부분에 대해:', en: 'About the quoted parts below:' };
function legacyMerged(items, typed, lang = 'ko') {
  const quoted = items.length ? `${HEAD[lang]}\n\n${items.map((a, j) => `${j + 1}. > ${a.quote}${a.note ? `\n   → ${a.note}` : ''}`).join('\n\n')}` : '';
  return quoted ? (typed ? `${quoted}\n\n${typed}` : quoted) : typed;
}

async function seed(ws, lang = 'ko') {
  const p = paths(ws);
  await mkdir(p.chats, { recursive: true }); await mkdir(join(p.root, 'agents'), { recursive: true });
  await writeFile(join(p.root, 'company.json'), JSON.stringify({ name: ws, lang }));
  await writeFile(join(p.root, 'agents', 'alpha.md'), '---\nname: 알파\nrole: 검증\nrunner: claude\n---\n검증용.\n');
  stub.state.calls.length = 0; stub.state.fail = null;
}
const P = (ws) => ({ params: Promise.resolve({ ws }) });
async function post(ws, body) {
  const res = await route.POST(new Request('http://127.0.0.1/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), P(ws));
  return { status: res.status, body: await res.json() };
}
const threadFile = (ws) => join(paths(ws).chats, 'alpha.json');
const userLines = async (ws) => (await loadThread(ws, 'alpha')).messages.filter((m) => m.who === 'user');

// ── ① 검사 ──────────────────────────────────────────────────────────────
test('라우트 검사 — 형식이 틀린 quotes는 400 + errorCode, 러너·스레드에 닿지 않는다', async () => {
  await seed('q-bad');
  const ok = { text: '좋은 문장' };
  const cases = [
    ['문자열', 'abc', 'chat_quotes_invalid'],
    ['객체', { text: 'a' }, 'chat_quotes_invalid'],
    ['숫자', 3, 'chat_quotes_invalid'],
    ['21개', Array.from({ length: 21 }, () => ok), 'chat_quotes_too_many'],
    ['text 없음', [{ note: 'n' }], 'chat_quotes_invalid'],
    ['text 공백만', [{ text: ' \n\t ' }], 'chat_quotes_invalid'],
    ['text 숫자', [{ text: 5 }], 'chat_quotes_invalid'],
    ['text 4001자', [{ text: 'a'.repeat(4001) }], 'chat_quote_too_long'],
    ['note 1001자', [{ text: 'a', note: 'n'.repeat(1001) }], 'chat_quote_too_long'],
    ['note 숫자', [{ text: 'a', note: 1 }], 'chat_quotes_invalid'],
    ['fromMsgTs 문자열', [{ text: 'a', fromMsgTs: '1733' }], 'chat_quotes_invalid'],
    ['fromMsgTs 음수', [{ text: 'a', fromMsgTs: -1 }], 'chat_quotes_invalid'],
    ['fromMsgTs 소수', [{ text: 'a', fromMsgTs: 1.5 }], 'chat_quotes_invalid'],
    ['모르는 키', [{ text: 'a', quote: 'a' }], 'chat_quotes_invalid'],
    ['항목 null', [null], 'chat_quotes_invalid'],
    ['항목 배열', [['a']], 'chat_quotes_invalid'],
    ['둘째 항목만 틀림', [ok, { text: '' }], 'chat_quotes_invalid'],
  ];
  for (const [name, quotes, code] of cases) {
    const r = await post('q-bad', { slug: 'alpha', message: '본문', quotes });
    assert.equal(r.status, 400, name);
    assert.equal(r.body.errorCode, code, name);
    assert.ok(r.body.error && typeof r.body.error === 'string', `${name} — 사람 문구`);
  }
  const r = await post('q-bad', { slug: 'alpha', message: 7, quotes: [ok] });
  assert.equal(r.status, 400, 'quotes와 함께 온 message는 문자열이어야 한다');
  assert.equal(r.body.errorCode, 'chat_quotes_invalid');
  assert.equal((await post('q-bad', { slug: 'alpha', message: '  ' })).status, 400, 'quotes 없는 빈 글은 종전처럼 400');
  assert.equal((await post('q-bad', { slug: 'alpha', message: '', quotes: [] })).status, 400, '빈 인용 목록 + 빈 글도 종전처럼 400');
  assert.equal(stub.state.calls.length, 0, '러너를 부르지 않는다');
  await assert.rejects(readFile(threadFile('q-bad')), /ENOENT/, '스레드 파일을 쓰지 않는다');
});

test('라우트 검사 — 경계값(20개·4000자·1000자·ts 0·null 필드)은 받는다', async () => {
  await seed('q-edge');
  const quotes = Array.from({ length: 20 }, (_, i) => ({ text: i === 0 ? 'a'.repeat(4000) : `인용 ${i}`, note: i === 1 ? 'n'.repeat(1000) : null, fromMsgTs: i === 2 ? 0 : null }));
  const r = await post('q-edge', { slug: 'alpha', message: '', quotes });
  assert.equal(r.status, 200);
  const [line] = await userLines('q-edge');
  assert.equal(line.quotes.length, 20);
  assert.deepEqual(line.quotes[2], { text: '인용 2', fromMsgTs: 0 }, 'null 필드는 저장하지 않는다');
  assert.equal(line.quotes[1].note.length, 1000);
});

// ── ② 지시문 · ③ 저장 ──────────────────────────────────────────────────
test('지시문 — 서버가 만든 글이 화면이 합쳐 보내던 글과 같고, 저장 줄에 quotes·typed가 붙는다', async () => {
  await seed('q-ok');
  const items = [{ quote: '첫 문단의 결론 > 요약', note: '근거를 더 적어 줘' }, { quote: 'second part', note: '' }];
  const quotes = [{ text: items[0].quote, note: `  ${items[0].note} `, fromMsgTs: 1733650000000 }, { text: items[1].quote, note: '' }];
  const r = await post('q-ok', { slug: 'alpha', message: '  이 두 곳을 고쳐 줘 ', quotes });
  assert.equal(r.status, 200);
  const expected = legacyMerged(items, '이 두 곳을 고쳐 줘');
  assert.equal(stub.state.calls[0].prompt, expected, '러너 입력 = 옛 화면이 합친 글(바이트 동일)');
  assert.equal(stub.state.calls[0].opts.ownerSeat, 'desktop', '서버 표지는 그대로');
  const [line] = await userLines('q-ok');
  assert.equal(line.text, expected, '스레드 text = 지시문(맥락·동기화·메신저는 종전처럼 text만 읽는다)');
  assert.equal(line.typed, '이 두 곳을 고쳐 줘');
  assert.deepEqual(line.quotes, [{ text: items[0].quote, note: '근거를 더 적어 줘', fromMsgTs: 1733650000000 }, { text: 'second part' }], '코멘트는 앞뒤 공백을 자르고 비면 뺀다');
  assert.equal(line.awaiting, undefined);
  assert.deepEqual(r.body.userMsg, { text: expected, typed: '이 두 곳을 고쳐 줘', quotes: line.quotes }, '응답이 저장 모양을 돌려준다(낙관 사본 맞추기)');
  assert.equal(r.body.reply, 'alpha 답변');
});

test('지시문 — 인용만(입력 글 없음)·회사 언어 en·둘 다 보낸 경우 머리를 한 번만', async () => {
  await seed('q-only');
  let r = await post('q-only', { slug: 'alpha', quotes: [{ text: '이 줄', note: '왜?' }] });
  assert.equal(r.status, 200, 'message 없이 인용만 보내도 된다');
  assert.equal(stub.state.calls[0].prompt, legacyMerged([{ quote: '이 줄', note: '왜?' }], ''));
  assert.equal((await userLines('q-only'))[0].typed, '');

  await seed('q-en', 'en');
  r = await post('q-en', { slug: 'alpha', message: 'fix these', quotes: [{ text: 'line one' }] });
  assert.equal(stub.state.calls[0].prompt, legacyMerged([{ quote: 'line one' }], 'fix these', 'en'), '회사 언어 en이면 en 머리');

  await seed('q-both');
  const items = [{ quote: 'A > B', note: '메모' }, { quote: '둘째' }];
  const quotes = items.map((a) => ({ text: a.quote, ...(a.note ? { note: a.note } : {}) }));
  r = await post('q-both', { slug: 'alpha', message: legacyMerged(items, '본문 지시'), quotes });
  assert.equal(stub.state.calls[0].prompt, legacyMerged(items, '본문 지시'), '합친 글 + quotes — 머리가 두 번 들어가지 않는다');
  assert.equal((await userLines('q-both'))[0].typed, '본문 지시');
  r = await post('q-both', { slug: 'alpha', message: legacyMerged(items, '두 번째', 'en'), quotes });
  assert.equal(stub.state.calls[1].prompt, legacyMerged(items, '두 번째', 'ko'), '화면 언어 en 머리로 합쳐 와도 한 번만, 회사 언어(ko) 머리로');
  r = await post('q-both', { slug: 'alpha', message: legacyMerged(items, ''), quotes });
  assert.equal(stub.state.calls[2].prompt, legacyMerged(items, ''), '머리만 합쳐 온 글');
});

test('옛 경로 — quotes 없이 합친 글을 보내면 종전 그대로(지시문 = message.trim(), 줄 모양 동일, 응답에 userMsg 없음)', async () => {
  await seed('q-legacy');
  const merged = legacyMerged([{ quote: '옛 인용', note: '옛 코멘트' }], '옛 본문');
  for (const quotes of [undefined, null, []]) { // 빈 배열 = 인용 없음(화면이 늘 목록을 실어 보내도 보통 글은 종전 그대로)
    const r = await post('q-legacy', { slug: 'alpha', message: `\n${merged}  `, ...(quotes !== undefined ? { quotes } : {}) });
    assert.equal(r.status, 200);
    assert.equal(r.body.userMsg, undefined);
  }
  assert.deepEqual(stub.state.calls.map((c) => c.prompt), [merged, merged, merged]);
  for (const line of await userLines('q-legacy')) {
    assert.deepEqual(Object.keys(line).sort(), ['text', 'ts', 'turnId', 'who'], '옛 줄 모양(인용 필드 없음)');
    assert.equal(line.text, merged);
  }
});

test('멈춤 — 인용과 함께 온 "멈춰"는 중단 명령이 아니라 지시다(인용 없는 "멈춰"는 종전처럼 중단)', async () => {
  await seed('q-stop');
  await post('q-stop', { slug: 'alpha', message: '멈춰', quotes: [{ text: '이 부분' }] });
  assert.equal(stub.state.calls.length, 1, '러너로 간다');
  const r = await post('q-stop', { slug: 'alpha', message: '멈춰' });
  assert.equal(stub.state.calls.length, 1, '인용 없는 멈춤은 러너를 부르지 않는다');
  assert.match(r.body.reply, /중단/);
});

test('실패 턴 — 러너가 실패해도 사장 줄에 quotes·typed가 남는다', async () => {
  await seed('q-fail');
  stub.state.fail = Object.assign(new Error('러너 실패'), { failCode: 'X' });
  const r = await post('q-fail', { slug: 'alpha', message: '고쳐 줘', quotes: [{ text: '틀린 줄' }] });
  assert.equal(r.status, 500); assert.equal(r.body.saved, true);
  const [line] = await userLines('q-fail');
  assert.equal(line.failed, '러너 실패');
  assert.deepEqual(line.quotes, [{ text: '틀린 줄' }]);
  assert.equal(line.typed, '고쳐 줘');
  assert.equal(line.text, legacyMerged([{ quote: '틀린 줄' }], '고쳐 줘'));
});

// ── ④ 읽기 ──────────────────────────────────────────────────────────────
test('GET — 옛 줄과 인용 줄이 섞인 스레드를 그대로 돌려주고, 동기화 병합이 quotes를 보존한다', async () => {
  await seed('q-mix');
  const old = [{ who: 'user', text: '옛 질문', ts: 1000 }, { who: 'crew', text: '옛 답', ts: 1001, handover: null }];
  await writeFile(threadFile('q-mix'), JSON.stringify({ sessionId: null, messages: old }));
  await post('q-mix', { slug: 'alpha', message: '새 질문', quotes: [{ text: '옛 답', fromMsgTs: 1001 }] });
  const res = await route.GET(new Request('http://127.0.0.1/c?slug=alpha'), P('q-mix'));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.messages.slice(0, 2), old, '옛 줄은 바뀌지 않는다');
  const fresh = body.messages[2];
  assert.equal(fresh.who, 'user'); assert.deepEqual(fresh.quotes, [{ text: '옛 답', fromMsgTs: 1001 }]); assert.equal(fresh.typed, '새 질문');
  assert.equal(body.messages[3].who, 'crew');
  // 다른 기기 사본(옛 줄만)과 병합 — 새 줄의 구조 필드가 살아남는다
  const local = Buffer.from(await readFile(threadFile('q-mix')));
  const remote = Buffer.from(JSON.stringify({ sessionId: null, messages: old }));
  for (const prefer of ['local', 'remote']) {
    const merged = JSON.parse(mergeThread(local, remote, prefer).toString('utf8'));
    assert.equal(merged.messages.length, 4, prefer);
    assert.deepEqual(merged.messages[2].quotes, fresh.quotes, prefer);
  }
});

// ── ⑤ 성질 시험 ──────────────────────────────────────────────────────────
function mulberry32(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const ALPHA = ['가', '나', '한', '글', 'a', 'Z', '0', ' ', '\n', '\t', '>', '→', '.', '1', '😀', '“', '　', '-', '#', '`'];
function gen(rnd) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const str = (max) => { const n = Math.floor(rnd() * max); let s = ''; for (let i = 0; i < n; i += 1) s += pick(ALPHA); return s; };
  const sized = (limit) => { const r = rnd(); if (r < 0.05) return 'x'.repeat(limit + 1); if (r < 0.1) return 'x'.repeat(limit); if (r < 0.15) return '한'.repeat(limit - 1) + '😀'; return str(40); }; // 😀는 2단위 — limit+1
  // clean = 규격 안 값만 만드는 회차(받는 쪽도 고르게 탄다) — 길이는 경계(정확히 상한)까지
  const item = (clean) => {
    if (clean) {
      const o = { text: (rnd() < 0.1 ? 'x'.repeat(4000) : '') || `${pick(ALPHA.filter((c) => c.trim()))}${str(40)}` };
      const nr = rnd(); if (nr < 0.3) o.note = rnd() < 0.1 ? 'n'.repeat(1000) : str(30); else if (nr < 0.4) o.note = null; else if (nr < 0.5) o.note = '';
      const fr = rnd(); if (fr < 0.3) o.fromMsgTs = Math.floor(rnd() * 2e12); else if (fr < 0.4) o.fromMsgTs = null; else if (fr < 0.45) o.fromMsgTs = 0;
      return o;
    }
    const r = rnd();
    if (r < 0.03) return pick([null, 'text', 3, ['a'], true]);
    const o = {};
    const tr = rnd();
    o.text = tr < 0.05 ? undefined : tr < 0.1 ? 42 : tr < 0.15 ? '  \n ' : sized(4000);
    if (o.text === undefined) delete o.text;
    const nr = rnd();
    if (nr < 0.3) { /* 없음 */ } else if (nr < 0.4) o.note = null; else if (nr < 0.45) o.note = 7; else if (nr < 0.55) o.note = ''; else o.note = sized(1000);
    const fr = rnd();
    if (fr < 0.5) { /* 없음 */ } else if (fr < 0.6) o.fromMsgTs = null; else if (fr < 0.75) o.fromMsgTs = Math.floor(rnd() * 2e12); else o.fromMsgTs = pick([-1, 1.5, '1', 2 ** 53, NaN, 0]);
    if (rnd() < 0.03) o.extra = 1;
    return o;
  };
  const lr = rnd();
  if (lr < 0.04) return pick([undefined, 'x', {}, 5]);
  const n = lr < 0.08 ? 0 : lr < 0.13 ? 21 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 20);
  const clean = rnd() < 0.5;
  return Array.from({ length: n }, () => item(clean));
}
// 규격(독립 구현 — src를 되비추지 않는다)
function inSpec(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) return false;
  return raw.every((it) => it && typeof it === 'object' && !Array.isArray(it)
    && Object.keys(it).every((k) => k === 'text' || k === 'note' || k === 'fromMsgTs')
    && typeof it.text === 'string' && it.text.trim() !== '' && it.text.length <= 4000
    && (it.note == null || (typeof it.note === 'string' && it.note.length <= 1000))
    && (it.fromMsgTs == null || (Number.isInteger(it.fromMsgTs) && it.fromMsgTs >= 0 && it.fromMsgTs <= Number.MAX_SAFE_INTEGER)));
}

test('성질 시험 — 무작위 600건: 검사는 규격 안 입력만 받고, 지시문은 인용을 빠뜨리지 않고 순서를 지키며 던지지 않는다', (t) => {
  const rnd = mulberry32(20261208);
  let accepted = 0, rejected = 0;
  for (let i = 0; i < 600; i += 1) {
    const raw = gen(rnd);
    const snapshot = JSON.stringify(raw ?? null);
    const r = parseQuotes(raw);
    assert.equal(r.ok, inSpec(raw), `#${i} 검사 판정 = 규격 (${snapshot.slice(0, 120)})`);
    assert.equal(JSON.stringify(raw ?? null), snapshot, `#${i} 입력을 고치지 않는다`);
    if (!r.ok) { rejected += 1; assert.match(r.code, /^chat_quote/); continue; }
    accepted += 1;
    assert.equal(r.quotes.length, raw.length, `#${i} 개수 보존`);
    const typed = rnd() < 0.3 ? '' : `지시 ${i}\n> 둘째 줄`;
    for (const lang of ['ko', 'en']) {
      const items = r.quotes.map((q) => ({ quote: q.text, note: q.note }));
      const { prompt, typed: t1 } = composeQuoted(typed, r.quotes, lang);
      assert.equal(prompt, legacyMerged(items, typed, lang), `#${i} ${lang} 지시문 = 화면 합친 글`);
      assert.equal(t1, typed);
      // 빠뜨림·순서 — 항목 j의 "j+1. > 인용"이 앞 항목 뒤에서 차례로 나온다
      let at = HEAD[lang].length;
      r.quotes.forEach((q, j) => {
        const k = prompt.indexOf(`${j + 1}. > ${q.text}`, at);
        assert.ok(k >= at, `#${i} ${lang} 인용 ${j + 1} 순서대로 있음`);
        at = k + `${j + 1}. > `.length + q.text.length;
        if (q.note) { assert.ok(prompt.startsWith(`\n   → ${q.note}`, at), `#${i} 코멘트가 인용 바로 뒤`); at += `\n   → `.length + q.note.length; }
      });
      // 합친 글을 다시 보내도(둘 다 보냄) 머리는 한 번 — 어느 언어 머리로 합쳐 와도
      for (const from of ['ko', 'en']) {
        const again = composeQuoted(legacyMerged(items, typed, from), r.quotes, lang);
        assert.equal(again.prompt, prompt, `#${i} ${from}→${lang} 중복 없음`);
        assert.equal(again.typed, typed);
      }
    }
  }
  t.diagnostic(`accepted=${accepted} rejected=${rejected}`);
  assert.ok(accepted >= 150 && rejected >= 150, `받음 ${accepted} · 거절 ${rejected} — 양쪽을 고르게 탄다`);
});

test('quotesBlock — 머리 문구는 화면 사전(chat.quote.msgHead)과 같은 글', () => {
  assert.equal(quotesBlock([{ text: 'a' }], 'ko'), '아래 인용한 부분에 대해:\n\n1. > a');
  assert.equal(quotesBlock([{ text: 'a', note: 'b' }], 'en'), 'About the quoted parts below:\n\n1. > a\n   → b');
});
