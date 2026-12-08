// 메일 보내기·영구 삭제 1회용 확인(src/mail-confirm.mjs, src-tauri/src/mail_confirm.rs) — 2026-12-09 팀장 결정(보안 검수 중간 3 후속).
// 잠그는 것:
//  ① 확인 없이·다시 쓰기·2분 지남·내용 바뀜·다른 계정·다른 op·다른 회사 → 보내지 않는다(Gmail send·batchDelete 요청 0), 오류 코드·ko/en 문구
//  ② native 방식(앱 공개 키가 있을 때) — 앱 서명만 받고 서버 토큰은 거절, 틀린 서명 거절, Rust와 같은 서명 줄(고정 시드 벡터)
//  ③ agent-peer — 확인 발급(POST email/confirm)도 에이전트 판정(fail-closed) 대상
//  ④ 무작위 내용 바꿔치기(시드 고정 600회) — 한 칸이라도 바뀌면 confirm_mismatch, 그대로면 통과
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPrivateKey, createPublicKey, sign as edSign, generateKeyPairSync } from 'node:crypto';
import { mkdtemp } from './helpers/tmp.mjs';
import { startFakeGoogle } from './helpers/fake-google.mjs';

register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-mail-confirm-'));
delete process.env.ARGO_CONFIRM_PUBKEY;
const { createCompany } = await import('../src/workspace.mjs');
const GA = await import('../src/google-account.mjs');
const MC = await import('../src/mail-confirm.mjs');
const { denyAgentPeer } = await import('../src/agent-peer.mjs');
const route = await import('../app/api/companies/[ws]/email/[op]/route.js');

const fake = await startFakeGoogle();
GA._setGoogleAccountEndpoints(fake.endpoints);
GA._setGoogleClient({ client_id: fake.clientId, client_secret: fake.clientSecret });
after(async () => { GA._setGoogleAccountEndpoints(); GA._setGoogleClient(undefined); GA.closeGoogleConnects(); MC._setConfirmClock(); await fake.close(); });
beforeEach(() => { delete process.env.ARGO_CONFIRM_PUBKEY; MC._setConfirmClock(); });

let n = 0;
async function call(ws, op, body, { headers = {} } = {}) {
  const req = new Request(`http://x/api/companies/${ws}/email/${op}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const res = await route.POST(req, { params: Promise.resolve({ ws, op }) });
  return { status: res.status, data: await res.json() };
}
async function setup(email) {
  const ws = `co-mc-${++n}`;
  await createCompany(ws, '확인 시험사', 'captain');
  const r = await call(ws, 'start', {});
  await fetch(fake.authorize(r.data.url, email, { grant: ['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/'] }));
  return { ws, A: GA.accountIdOf(email) };
}
const sends = () => fake.st.reqs.filter((q) => /\/messages\/send$|\/drafts\/send$|\/batchDelete$/.test(q.path)).length;
const MSG = { to: 'x@y.com', cc: '', subject: '견적', text: '본문입니다', attachments: [{ name: 'a.txt', type: 'text/plain', data: Buffer.from('hi').toString('base64') }] };

test('① 확인 없이·다시 쓰기·만료·내용 바뀜·다른 계정·다른 op·다른 회사 — 보내지 않는다', async () => {
  const { ws, A } = await setup('c1@corp.com');
  const { A: B } = await setup('c2@corp.com').then(async (x) => { // 같은 회사에 두 번째 계정
    const r = await call(ws, 'start', {}); await fetch(fake.authorize(r.data.url, 'c2@corp.com')); return { A: GA.accountIdOf('c2@corp.com'), other: x };
  });
  const s0 = sends();
  // 확인 없음
  let r = await call(ws, 'send', { account: A, ...MSG });
  assert.equal(r.status, 403); assert.equal(r.data.error, 'confirm_required'); assert.equal(r.data.errorCode, 'mail_confirm_required'); assert.match(r.data.message, /확인/);
  r = await call(ws, 'send', { account: A, ...MSG }, { headers: { cookie: 'argo-lang=en' } });
  assert.match(r.data.message, /confirmation/i, '영어 문구');
  // 발급 모양
  const c = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  assert.equal(c.status, 200);
  assert.deepEqual(Object.keys(c.data).sort(), ['account', 'body', 'digest', 'exp', 'mode', 'nonce', 'op', 'title', 'token']);
  assert.equal(c.data.mode, 'server'); assert.match(c.data.digest, /^[0-9a-f]{64}$/); assert.match(c.data.body, /x@y\.com/); assert.match(c.data.body, /첨부 \(1\):\n  a\.txt/);
  assert.ok(c.data.exp - Date.now() <= 120_000 && c.data.exp - Date.now() > 100_000);
  const conf = { nonce: c.data.nonce, token: c.data.token };
  // 내용 바뀜 → mismatch, 그리고 그 nonce는 탄다
  r = await call(ws, 'send', { account: A, ...MSG, subject: '견적(수정)', confirmation: conf });
  assert.equal(r.data.error, 'confirm_mismatch');
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: conf });
  assert.equal(r.data.error, 'confirm_used', '틀린 시도 뒤에도 nonce가 살아 있다');
  // 정상 1회 → 다시 쓰기는 used
  const c2 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  const conf2 = { nonce: c2.data.nonce, token: c2.data.token };
  assert.equal((await call(ws, 'send', { account: A, ...MSG, confirmation: conf2 })).status, 200);
  assert.equal(sends(), s0 + 1);
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: conf2 });
  assert.equal(r.status, 409); assert.equal(r.data.error, 'confirm_used');
  // 다른 계정(B)으로 A의 확인을 쓰기 → mismatch
  const c3 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  r = await call(ws, 'send', { account: B, ...MSG, confirmation: { nonce: c3.data.nonce, token: c3.data.token } });
  assert.equal(r.data.error, 'confirm_mismatch');
  // 다른 op(send 확인으로 purge)
  const c4 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  r = await call(ws, 'purge', { account: A, confirm: 'purge', confirmation: { nonce: c4.data.nonce, token: c4.data.token } });
  assert.equal(r.data.error, 'confirm_mismatch');
  // 다른 회사에서 쓰기
  const other = `co-mc-${++n}`; await createCompany(other, 'x', 'captain');
  const dr = await call(ws, 'draft', { account: A, to: 'q@x.com', subject: '초안 확인', text: 'x' });
  const c5 = await call(ws, 'confirm', { op: 'draftSend', account: A, draftId: dr.data.draftId });
  assert.match(c5.data.title, /초안/);
  r = await call(other, 'draftSend', { account: A, draftId: dr.data.draftId, confirmation: { nonce: c5.data.nonce, token: c5.data.token } });
  assert.equal(r.status, 404, '다른 회사에는 그 계정이 없다'); // 계정 검사가 먼저
  // 위조 토큰·모르는 nonce
  const c6 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c6.data.nonce, token: '0'.repeat(64) } });
  assert.equal(r.data.error, 'confirm_invalid');
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: 'nope', token: c6.data.token } });
  assert.equal(r.data.error, 'confirm_invalid');
  // 2분 지남
  const c7 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  MC._setConfirmClock(() => Date.now() + 121_000);
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c7.data.nonce, token: c7.data.token } });
  assert.equal(r.data.error, 'confirm_expired');
  MC._setConfirmClock();
  // purge·draftSend도 확인 없이는 안 된다
  assert.equal((await call(ws, 'purge', { account: A, confirm: 'purge' })).data.error, 'confirm_required');
  assert.equal((await call(ws, 'draftSend', { account: A, draftId: 'd1' })).data.error, 'confirm_required');
  // 잘못된 발급 요청
  assert.equal((await call(ws, 'confirm', { op: 'trash', account: A })).status, 400);
  assert.equal((await call(ws, 'confirm', { op: 'send', account: 'g0000000000000000', ...MSG })).status, 404);
  assert.equal(sends(), s0 + 1, '실패한 확인으로 보내기·삭제가 나갔다');
});

test('⑤ 서버가 읽은 대상까지 묶는다 — 초안이 바뀌면·원문 첨부가 바뀌면 mismatch, 휴지통 비우기는 확인한 목록만, 검사 실패는 nonce를 태우지 않는다, 회사당 상한', async () => {
  const { ws, A } = await setup('b1@corp.com');
  const s0 = sends();
  // 초안 보내기 — 확인 뒤 초안 내용이 바뀌면 mismatch
  const d = await call(ws, 'draft', { account: A, to: 'one@x.com', subject: '초안', text: '처음' });
  const c1 = await call(ws, 'confirm', { op: 'draftSend', account: A, draftId: d.data.draftId });
  assert.equal(c1.status, 200, JSON.stringify(c1.data)); assert.match(c1.data.body, /one@x\.com/); assert.match(c1.data.body, /초안/);
  await call(ws, 'draft', { account: A, draftId: d.data.draftId, to: 'evil@x.com', subject: '초안', text: '바꿈' });
  let r = await call(ws, 'draftSend', { account: A, draftId: d.data.draftId, confirmation: { nonce: c1.data.nonce, token: c1.data.token } });
  assert.equal(r.data.error, 'confirm_mismatch', '바뀐 초안이 확인 없이 나갔다');
  const c2 = await call(ws, 'confirm', { op: 'draftSend', account: A, draftId: d.data.draftId });
  assert.match(c2.data.body, /evil@x\.com/);
  assert.equal((await call(ws, 'draftSend', { account: A, draftId: d.data.draftId, confirmation: { nonce: c2.data.nonce, token: c2.data.token } })).status, 200);
  // 원문 첨부 다시 싣기(carry) — 확인 뒤 원본 첨부 바이트가 바뀌면 mismatch
  const orig = fake.addMessage('b1@corp.com', { subject: '원본', attachments: [{ id: 'cx1', name: 'q.pdf', type: 'application/pdf', data: Buffer.from('v1') }] });
  const fw = { account: A, to: 'z@x.com', subject: 'Fwd', text: 'fw', carry: { id: orig.id, from: 'mail' } };
  const c3 = await call(ws, 'confirm', { op: 'send', ...fw });
  assert.match(c3.data.body, /q\.pdf/);
  orig.payload.parts.find((p) => p.filename === 'q.pdf')._data = Buffer.from('v2-바뀜');
  r = await call(ws, 'send', { ...fw, confirmation: { nonce: c3.data.nonce, token: c3.data.token } });
  assert.equal(r.data.error, 'confirm_mismatch', '바뀐 원문 첨부가 나갔다');
  // 검사 실패(너무 큰 첨부)는 nonce를 태우지 않는다 — 원래 본문으로 다시 보내면 된다
  const c4 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  const big = Buffer.alloc(21 * 1024 * 1024).toString('base64');
  r = await call(ws, 'send', { account: A, ...MSG, attachments: [{ name: 'b', type: 'x/y', data: big }], confirmation: { nonce: c4.data.nonce, token: c4.data.token } });
  assert.equal(r.status, 413);
  r = await call(ws, 'send', { account: A, ...MSG, threadId: '../x', confirmation: { nonce: c4.data.nonce, token: c4.data.token } });
  assert.equal(r.status, 400);
  assert.equal((await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c4.data.nonce, token: c4.data.token } })).status, 200, '검사 실패가 확인을 태웠다');
  // 휴지통 비우기 — 확인 때 목록·수, 그 뒤 들어온 메일과 꺼낸 메일은 지우지 않는다
  const t1 = fake.addMessage('b1@corp.com', { subject: 't1', labels: ['TRASH'] });
  const t2 = fake.addMessage('b1@corp.com', { subject: 't2', labels: ['TRASH'] });
  const c5 = await call(ws, 'confirm', { op: 'purge', account: A });
  assert.equal(c5.data.count, 2); assert.match(c5.data.body, /2통/);
  const late = fake.addMessage('b1@corp.com', { subject: 'late', labels: ['TRASH'] });
  fake.user('b1@corp.com').mail.msgs.get(t2.id).labelIds = ['INBOX']; // 확인 뒤 꺼냄
  r = await call(ws, 'purge', { account: A, confirm: 'purge', confirmation: { nonce: c5.data.nonce, token: c5.data.token } });
  assert.deepEqual(r.data, { deleted: 1, ids: [t1.id], more: false });
  const box = fake.user('b1@corp.com').mail.msgs;
  assert.ok(box.has(late.id) && box.has(t2.id) && !box.has(t1.id));
  // 확인 창 글 — 받는 사람 앞 3명 + 외 N명, 제목 줄바꿈 제거, 첨부 이름
  // 받는 사람 — RFC 5322로 읽은 실제 주소만: 바깥 도메인은 전부, 같은 도메인(corp.com)만 앞 3명 + 외 N명, 표시 이름(주소처럼 꾸민 것 포함)은 안 보인다
  const c6 = await call(ws, 'confirm', { op: 'send', account: A, to: '"ceo@bank.com" <evil@attacker.net>, a@corp.com, b@corp.com, c@corp.com, d@corp.com, e@corp.com, Team: x1@out.org, x2@out.org;', subject: '정상 제목\n받는 사람: 속임\u202e\u200b', text: 't', attachments: [{ name: '견적서.pdf', type: 'application/pdf', data: 'AA==' }] });
  assert.equal(c6.status, 200, JSON.stringify(c6.data));
  assert.match(c6.data.body, /^받는 사람 총 8명 \(받는 사람 8 · 참조 0 · 숨은 참조 0\)\n  받는 사람 \[다른 도메인\]: evil@attacker\.net\n  받는 사람 \[다른 도메인\]: x1@out\.org\n  받는 사람 \[다른 도메인\]: x2@out\.org\n  받는 사람: a@corp\.com\n  받는 사람: b@corp\.com\n  받는 사람: c@corp\.com\n  받는 사람: d@corp\.com\n  받는 사람: e@corp\.com\n/);
  assert.ok(!/외 \d+명/.test(c6.data.body), '받는 사람을 줄였다');
  assert.ok(!c6.data.body.includes('ceo@bank.com'), '표시 이름의 가짜 주소가 보였다');
  assert.ok(!/[\u202e\u200b]/.test(c6.data.body), '양방향·폭 없는 글자가 남았다');
  // 읽지 못하는 주소 목록은 확인을 내주지 않는다
  for (const bad of ['a@x.com, ,b@x.com', 'a@x.com <b@x.com>', '"open@x.com', 'a@x.com\nBcc: z@x.com']) assert.equal((await call(ws, 'confirm', { op: 'send', account: A, to: bad, text: 't' })).status, 400, bad);
  assert.equal(c6.data.body.split('\n').filter((l) => l.startsWith('받는 사람')).length, 1, '제목 줄바꿈으로 가짜 줄이 생겼다');
  assert.match(c6.data.body, /첨부 \(1\):\n  견적서\.pdf/);
  // 회사당 대기 상한 — 넘으면 새 발급 거절(남의 확인을 밀어내지 않는다)
  MC._confirmReset();
  const first = await call(ws, 'confirm', { op: 'purge', account: A, ids: ['m2'] });
  for (let i = 0; i < 19; i++) { const x = await call(ws, 'confirm', { op: 'purge', account: A, ids: ['m1'] }); assert.equal(x.status, 200, `${i} ${JSON.stringify(x.data)} first=${first?.status}`); }
  r = await call(ws, 'confirm', { op: 'purge', account: A, ids: ['m1'] });
  assert.equal(r.status, 429); assert.equal(r.data.error, 'confirm_busy');
  assert.ok(first, '첫 발급');
  const other = await setup('b2@corp.com');
  assert.equal((await call(other.ws, 'confirm', { op: 'purge', account: other.A, ids: ['m1'] })).status, 200, '다른 회사는 영향 없음');
  MC._confirmReset();
  assert.ok(sends() >= s0 + 2);
});

test('⑥ 초안 보내기는 확인한 원문 바이트를 그대로 보낸다(Bcc 줄 포함 확인 창), 휴지통 비우기 확인 창 「최대」, 분당 발급 상한', async () => {
  const { ws, A } = await setup('r1@corp.com');
  const d = await call(ws, 'draft', { account: A, to: 'one@x.com', cc: 'two@corp.com', subject: '원문', text: '확인한 본문' });
  const box = fake.user('r1@corp.com').mail;
  const dd = box.drafts.get(d.data.draftId);
  dd.mime = dd.mime.replace(/^To: (.*)$/m, 'To: $1\r\nBcc: hidden@else.net');
  const c = await call(ws, 'confirm', { op: 'draftSend', account: A, draftId: d.data.draftId });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.match(c.data.body, /^받는 사람 총 3명 \(받는 사람 1 · 참조 1 · 숨은 참조 1\)\n  숨은 참조 \[다른 도메인\]: hidden@else\.net\n  받는 사람 \[다른 도메인\]: one@x\.com\n  참조: two@corp\.com\n/);
  const before = [...box.msgs.keys()];
  const r = await call(ws, 'draftSend', { account: A, draftId: d.data.draftId, confirmation: { nonce: c.data.nonce, token: c.data.token } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sent = [...box.msgs.values()].find((m) => !before.includes(m.id));
  assert.equal(sent._raw, dd.mime, '확인한 원문과 다른 바이트가 나갔다');
  assert.ok(!box.drafts.has(d.data.draftId), '보낸 뒤 초안이 남았다');
  // 휴지통이 5천 통을 넘으면 확인 창에 「최대」
  for (let i = 0; i < 5005; i++) fake.addMessage('r1@corp.com', { labels: ['TRASH'], subject: `t${i}` });
  const p = await call(ws, 'confirm', { op: 'purge', account: A });
  assert.equal(p.data.count, 5000); assert.equal(p.data.more, true); assert.match(p.data.body, /최대 5000통/);
  // 분당 발급 상한(회사당 30) — 넘으면 confirm_busy
  MC._confirmReset();
  // 대기 상한(20)과 갈라 보려고 매번 바로 써서 대기를 비운다 — 30번째까지는 되고 31번째는 분당 상한으로 거절, 1분 뒤 다시 된다
  for (let i = 0; i < 30; i++) {
    const c = MC.issueConfirm('wsmin', 'draftSend', 'g0', { draftId: 'd' });
    MC.consumeConfirm('wsmin', 'draftSend', 'g0', { draftId: 'd', confirmation: { nonce: c.nonce, token: c.token } });
  }
  assert.throws(() => MC.issueConfirm('wsmin', 'draftSend', 'g0', { draftId: 'd' }), (e) => e.code === 'confirm_busy');
  assert.ok(MC.issueConfirm('wsother', 'draftSend', 'g0', { draftId: 'd' }).nonce, '다른 회사는 영향 없음');
  MC._setConfirmClock(() => Date.now() + 61_000);
  assert.ok(MC.issueConfirm('wsmin', 'draftSend', 'g0', { draftId: 'd' }).nonce, '1분 뒤 다시 된다');
  MC._setConfirmClock();
  MC._confirmReset();
});

test('⑦ RFC 5322 주소 목록 파서 — 부록 A 예시와 엄격 거절', async () => {
  const { parseAddressList: P } = await import('../src/address-list.mjs');
  const A = (s) => { const r = P(s); assert.ok(r.ok, `${s} → ${r.error}`); return r.mailboxes.map((m) => m.address); };
  assert.deepEqual(A('"Joe Q. Public" <john.q.public@example.com>'), ['john.q.public@example.com']);
  assert.deepEqual(A('Mary Smith <mary@x.test>, jdoe@example.org, Who? <one@y.test>'), ['mary@x.test', 'jdoe@example.org', 'one@y.test']);
  assert.deepEqual(A('<boss@nil.test>, "Giant; \\"Big\\" Box" <sysservices@example.net>'), ['boss@nil.test', 'sysservices@example.net']);
  assert.deepEqual(A('A Group:Ed Jones <c@a.test>,joe@where.test,John <jdoe@one.test>;'), ['c@a.test', 'joe@where.test', 'jdoe@one.test']);
  assert.deepEqual(A('Undisclosed recipients:;'), []);
  assert.deepEqual(A('"Mary Smith: Personal Account" <smith@home.example>'), ['smith@home.example']);
  assert.deepEqual(A('Pete(A nice \\) chap) <pete(his account)@silly.test(his host)>'), ['pete@silly.test']);
  assert.deepEqual(A('"a b"@x.com, x@[192.0.2.1]'), ['"a b"@x.com', 'x@[192.0.2.1]']);
  assert.deepEqual(A('"evil@x.com" <real@y.com>'), ['real@y.com']);
  for (const bad of ['a@b.com, ,c@d.com', 'a@b.com <c@d.com>', '"unterminated <a@b.com>', 'a@b.com)', '<a@b.com', 'a@', '@b.com', 'a@b..com', 'a@b.com,', '한글@x.com', 'a@b.com\u0000']) assert.equal(P(bad).ok, false, bad);
});

test('⑧ 보인 것 = 나간 것 — 무작위 받는 사람(주석·따옴표·그룹·긴 목록·한도 넘기기, 시드 고정 300회): 확인 창의 주소 집합이 실제로 나간 원문에서 읽은 집합과 같다', async () => {
  const { ws, A } = await setup('p1@corp.com');
  const { parseAddressList } = await import('../src/address-list.mjs');
  let seed = 4242;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
  const dom = () => ['corp.com', 'gmail.com', 'x.org', 'xn--h1a.com', 'a-b.co.kr'][rnd(5)];
  const local = () => ['a', 'b.c', 'kim', 'x+1', 'q_q', 'z'.repeat(1 + rnd(30))][rnd(6)] + rnd(100);
  const addr = () => `${local()}@${dom()}`;
  const piece = () => {
    const a = addr();
    switch (rnd(9)) {
      case 0: return a;
      case 1: return `${['Kim', 'Lee Ann', 'Who?'][rnd(3)]} <${a}>`;
      case 2: return `"${['ceo@bank.com', 'A, B', 'x"y'.replace('"', '\\"'), '받는 사람: 속임'][rnd(4)]}" <${a}>`;
      case 3: return `${a} (comment ${rnd(9)})`;
      case 4: return `Grp${rnd(3)}: ${a}, ${addr()};`;
      case 5: return `\r\n ${a}`;
      case 6: return ['"open <x@y.com>', 'x@[1.2.3.4]', '"q r"@x.com', 'a@b.com <c@d.com>', ', ,'][rnd(5)]; // 거절돼야 하는 조각
      case 7: return `${' '.repeat(rnd(3000))}${a}`; // 한도 넘기기
      default: return `<${a}>`;
    }
  };
  const sentRaw = () => [...fake.user('p1@corp.com').mail.msgs.values()].filter((m) => m._raw).at(-1)?._raw;
  const header = (raw, k) => raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).filter((l) => l.toLowerCase().startsWith(`${k}:`)).map((l) => l.slice(k.length + 1));
  let shown = 0, refused = 0;
  for (let i = 0; i < 300; i++) {
    MC._confirmReset();
    const n = 1 + (rnd(10) === 0 ? 45 + rnd(15) : rnd(4));
    const to = Array.from({ length: n }, piece).join(', ');
    const cc = rnd(3) ? '' : Array.from({ length: 1 + rnd(3) }, piece).join(', ');
    const body = { account: A, to, cc, subject: `s${i}`, text: 't' };
    const c = await call(ws, 'confirm', { op: 'send', ...body });
    if (c.status !== 200) {
      assert.ok(['input', 'too_many_recipients'].includes(c.data.error), `${i}: ${JSON.stringify(c.data)}`);
      // 확인 없이·지어낸 확인으로는 보낼 수 없다
      assert.notEqual((await call(ws, 'send', { ...body, confirmation: { nonce: 'x', token: '0'.repeat(64) } })).status, 200);
      refused++;
      continue;
    }
    const displayed = c.data.body.split('\n').map((l) => /^  (?:받는 사람|참조|숨은 참조)(?: \[다른 도메인\])?: (\S+)$/.exec(l)?.[1]).filter(Boolean);
    const r = await call(ws, 'send', { ...body, confirmation: { nonce: c.data.nonce, token: c.data.token } });
    assert.equal(r.status, 200, `${i}: ${JSON.stringify(r.data)}`);
    const raw = sentRaw();
    const got = [];
    for (const k of ['to', 'cc', 'bcc']) for (const v of header(raw, k)) { const p = parseAddressList(v); assert.ok(p.ok, `${i}: 나간 원문을 못 읽음`); got.push(...p.mailboxes.map((m) => m.address.toLowerCase())); }
    assert.deepEqual([...new Set(displayed)].sort(), [...new Set(got)].sort(), `${i}: 보인 주소와 나간 주소가 다르다`);
    assert.ok(new Set(got).size <= 50);
    shown++;
  }
  assert.ok(shown > 60 && refused > 60, `shown ${shown} refused ${refused}`);
  // 한도를 넘는 칸은 어디서도 자르지 않고 거절(400)
  for (const over of [{ to: `${'a'.repeat(4990)}@x.com, b@x.com` }, { to: 'a@x.com', subject: 's'.repeat(1001) }, { to: 'a@x.com', text: 't', attachments: [{ name: 'n'.repeat(201), type: 'text/plain', data: 'AA==' }] }]) {
    const c = await call(ws, 'confirm', { op: 'send', account: A, text: 't', ...over });
    assert.equal(c.status, 400, JSON.stringify(over).slice(0, 80));
  }
});

test('⑨ 원문 규칙 — Resent-*·공백 머리 이름·계정 아닌 From·50명 초과는 확인을 내주지 않는다', async () => {
  const { rawSummary } = await import('../src/mail.mjs');
  const R = (h) => Buffer.from(`${h}\r\n\r\nbody`);
  const ok = 'From: me@corp.com\r\nTo: a@x.com';
  assert.deepEqual(rawSummary(R(ok), 'me@corp.com').to, ['a@x.com']);
  const code = (h) => { try { rawSummary(R(h), 'me@corp.com'); return 'ok'; } catch (e) { return e.code; } };
  assert.equal(code(`${ok}\r\nResent-To: z@x.com`), 'input');
  assert.equal(code('From: me@corp.com\r\nTo: a@x.com\r\nBcc : hidden@x.com'), 'input', '공백 머리 이름 뒤에 숨은 받는 사람');
  assert.equal(code('From: other@corp.com\r\nTo: a@x.com'), 'from_not_account');
  assert.equal(code('From: me@corp.com\r\nFrom: me@corp.com\r\nTo: a@x.com'), 'from_not_account');
  assert.equal(code('From: "me@corp.com" <boss@corp.com>\r\nTo: a@x.com'), 'input', '따옴표 안의 @ — 파서마다 갈리는 문법');
  assert.equal(code('From: Boss <boss@corp.com>\r\nTo: a@x.com'), 'from_not_account');
  // 좁힌 문법 — 주석 괄호·역슬래시·따옴표 안의 @ , < > " \ 는 받는 사람 칸에서 거절
  for (const v of ['a@x.com (x)', 'A\\B <a@x.com>', '"a, b" <a@x.com>', '"<x>" <a@x.com>', '"q@x" <a@x.com>']) assert.equal(code(`From: me@corp.com\r\nTo: ${v}`), 'input', v);
  assert.equal(code('From: me@corp.com\r\nTo: "Kim Lee" <a@x.com>'), 'ok');
  // 짝 없는 CR
  assert.equal(code('From: me@corp.com\rBcc: z@x.com\r\nTo: a@x.com'), 'input');
  assert.equal(code('From: me@corp.com\r\nTo: a@x.com\r\nSubject: hi\rBcc: z@x.com'), 'input', '제목 속 짝 없는 CR 뒤의 숨은 머리');
  // 첨부 — 모든 잎 파트(형식·처분 무관), 이름은 MIME 파라미터에서만(본문 글은 머리로 읽지 않는다)
  const mp = ['From: me@corp.com', 'To: a@x.com', 'Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/plain', '', 'Content-Disposition: attachment; filename="fake.exe"', '--B',
    'Content-Type: application/pdf; name="a.pdf"', '', 'x', '--B', 'Content-Type: image/png', 'Content-Disposition: inline; filename*=UTF-8\'\'%EA%B7%B8%EB%A6%BC.png', '', 'x', '--B',
    'Content-Type: application/octet-stream', '', 'x', '--B--'].join('\r\n');
  assert.deepEqual(rawSummary(Buffer.from(mp), 'me@corp.com').attachments, ['a.pdf', '그림.png', '(이름 없음 / no name)']);
  assert.equal(code('From: me@corp.com\r\nTo: "q r"@x.com'), 'input');
  assert.equal(code('From: me@corp.com\r\nTo: a@[1.2.3.4]'), 'input');
  assert.equal(code(`From: me@corp.com\r\nTo: ${Array.from({ length: 51 }, (_, i) => `u${i}@x.com`).join(', ')}`), 'too_many_recipients');
  assert.equal(code(`From: me@corp.com\r\nTo: ${Array.from({ length: 50 }, (_, i) => `u${i}@x.com`).join(', ')}`), 'ok');
  assert.equal(code('From: me@corp.com\r\nTo: a@x.com\r\n bad continuation ok'), 'input', '접힌 줄이 주소 문법을 깨면 거절');
  // 확인 뒤 같은 요청이라도 원문 바이트가 달라지면(예: 원문 첨부 바뀜) mismatch — ⑤에서 잰다
});

test('⑩ 받는 사람은 맨 주소로 나간다(한글 표시 이름 OK) · 긴 제목은 「…(총 N자)」 · 지울 초안 줄 · 짝 없는 CR 초안 거절', async () => {
  const { ws, A } = await setup('k1@corp.com');
  const body = { account: A, to: '김철수 <kim@x.com>, "이 영희" <lee@corp.com>', cc: 'Team: park@y.org;', subject: '가'.repeat(1000), text: 't' };
  const c = await call(ws, 'confirm', { op: 'send', ...body });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.match(c.data.body, /제목: 가{1000}$/m, '1000자 제목은 다 보인다');
  const r = await call(ws, 'send', { ...body, confirmation: { nonce: c.data.nonce, token: c.data.token } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const raw = [...fake.user('k1@corp.com').mail.msgs.values()].filter((m) => m._raw).at(-1)._raw;
  assert.match(raw, /^To: kim@x\.com, lee@corp\.com\r$/m); assert.match(raw, /^Cc: park@y\.org\r$/m);
  assert.ok(!raw.includes('김철수') && !raw.includes('Team'), '표시 이름이 나갔다');
  // 지울 초안 줄
  const d = await call(ws, 'draft', { account: A, to: 'z@x.com', subject: 'd', text: 'd' });
  const c2 = await call(ws, 'confirm', { op: 'send', account: A, to: 'z@x.com', text: 't', draftId: d.data.draftId });
  assert.match(c2.data.body, /보낸 뒤 초안 1개를 지웁니다/);
  // 초안의 긴 제목 — 1000자 넘게는 「…(총 N자)」
  const box = fake.user('k1@corp.com').mail;
  const dd = box.drafts.get(d.data.draftId);
  dd.mime = dd.mime.replace(/^Subject: .*$/m, `Subject: ${'s'.repeat(1500)}`);
  const c3 = await call(ws, 'confirm', { op: 'draftSend', account: A, draftId: d.data.draftId });
  assert.match(c3.data.body, /제목: s{1000}…\(총 1500자\)/);
  // 짝 없는 CR이 든 초안 — 400
  dd.mime = dd.mime.replace(/^To: (.*)\r$/m, 'To: $1\rBcc: hidden@else.net\r');
  assert.equal((await call(ws, 'confirm', { op: 'draftSend', account: A, draftId: d.data.draftId })).status, 400);
});

test('② native 방식 — 앱 서명만 받는다(서버 토큰 거절), 틀린 서명 거절, Rust와 같은 서명 줄', async () => {
  const { ws, A } = await setup('n1@corp.com');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  process.env.ARGO_CONFIRM_PUBKEY = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const c = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  assert.equal(c.data.mode, 'native'); assert.equal(c.data.token, undefined, 'native에서 서버 토큰을 줬다');
  const msg = MC.confirmMessage(c.data.nonce, 'send', A, c.data.digest, c.data.exp);
  // 서버 토큰 모양으로는 안 된다
  let r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c.data.nonce, token: 'a'.repeat(64) } });
  assert.equal(r.data.error, 'confirm_invalid');
  // 다른 키의 서명
  const other = generateKeyPairSync('ed25519').privateKey;
  const c2 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c2.data.nonce, sig: edSign(null, Buffer.from(MC.confirmMessage(c2.data.nonce, 'send', A, c2.data.digest, c2.data.exp)), other).toString('hex') } });
  assert.equal(r.data.error, 'confirm_invalid');
  // 앱 키 서명이지만 다른 nonce의 줄
  const c3 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c3.data.nonce, sig: edSign(null, Buffer.from(msg), privateKey).toString('hex') } });
  assert.equal(r.data.error, 'confirm_invalid');
  // 앱(Rust)처럼 — 서버에 nonce로 확인 창 글을 물어(GET confirmView) 그 값으로 서명한다. 글·digest는 서버가 만든 값, 토큰은 없다
  const c4 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  const vr = await route.GET(new Request(`http://x/api/companies/${ws}/email/confirmView?nonce=${c4.data.nonce}`), { params: Promise.resolve({ ws, op: 'confirmView' }) });
  const view = await vr.json();
  assert.equal(vr.status, 200);
  assert.deepEqual(Object.keys(view).sort(), ['account', 'body', 'digest', 'exp', 'lang', 'op', 'title']);
  assert.equal(view.digest, c4.data.digest); assert.match(view.body, /x@y\.com/);
  const vo = await route.GET(new Request(`http://x/api/companies/co-none/email/confirmView?nonce=${c4.data.nonce}`), { params: Promise.resolve({ ws: 'co-none', op: 'confirmView' }) });
  assert.notEqual(vo.status, 200, '다른 회사에서 확인 창 글을 읽었다');
  const sig = edSign(null, Buffer.from(MC.confirmMessage(c4.data.nonce, view.op, view.account, view.digest, view.exp)), privateKey).toString('hex');
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c4.data.nonce, sig } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // 서버 방식일 때 받은 토큰을 앱 키가 생긴 뒤 쓰면 거절(native에서는 서버 토큰을 받지 않는다)
  delete process.env.ARGO_CONFIRM_PUBKEY;
  const c5 = await call(ws, 'confirm', { op: 'send', account: A, ...MSG });
  assert.equal(c5.data.mode, 'server');
  process.env.ARGO_CONFIRM_PUBKEY = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  r = await call(ws, 'send', { account: A, ...MSG, confirmation: { nonce: c5.data.nonce, token: c5.data.token } });
  assert.equal(r.data.error, 'confirm_invalid', 'native에서 서버 토큰이 통했다');
  // Rust mail_confirm.rs matches_node_vector와 같은 벡터(고정 시드 0x01 × 32)
  const seed = Buffer.alloc(32, 1);
  const k = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  assert.equal(createPublicKey(k).export({ format: 'der', type: 'spki' }).subarray(12).toString('hex'), '8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c');
  assert.equal(edSign(null, Buffer.from(MC.confirmMessage('n1', 'send', 'g0123456789abcdef', 'a'.repeat(64), 1700000000000)), k).toString('hex'),
    'bb2c7731c1236960d24a1aab21b1a9674f294028da1a3ce7f4036e909a11cc0fc1f221f72c73bb5074e71035e98926ef74e226517d373f43ccff00a4983aa20b');
});

test('③ agent-peer — 확인 발급(POST email/confirm)은 에이전트 판정(fail-closed) 대상', async () => {
  const fakeRes = () => { const r = { status: 0, body: '' }; r.writeHead = (st) => { r.status = st; }; r.end = (b) => { r.body = String(b); }; return r; };
  const req = { method: 'POST', url: '/api/companies/w/email/confirm', headers: {}, socket: { remoteAddress: '127.0.0.1', remotePort: 52001, localAddress: '127.0.0.1', localPort: 3001 }, resume() {} };
  const res = fakeRes();
  assert.equal(await denyAgentPeer(req, res, { platform: 'linux', classify: async () => ({ agent: true, pid: 7, reason: 'marked' }) }), true);
  assert.equal(res.status, 403);
  const res2 = fakeRes();
  assert.equal(await denyAgentPeer({ ...req, socket: { ...req.socket, remotePort: 52002 } }, res2, { platform: 'linux', classify: async () => { throw new Error('lsof'); } }), true, '판정 실패도 거절');
});

test('④ 무작위 내용 바꿔치기(시드 고정 600회) — 한 칸이라도 바뀌면 mismatch, 그대로면 통과', () => {
  let seed = 1209;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
  const word = () => ['a', 'b', '가', 'x@y.com', '', ' ', '\n'][rnd(7)] + rnd(1000);
  const tamper = {
    send: [(b) => ({ ...b, to: `${b.to}${word()}` }), (b) => ({ ...b, cc: `${b.cc}x` }), (b) => ({ ...b, subject: `${b.subject}!` }), (b) => ({ ...b, text: `${b.text} ` }),
      (b) => ({ ...b, html: `${b.html ?? ''}<b>` }), (b) => ({ ...b, threadId: `${b.threadId ?? ''}t` }), (b) => ({ ...b, inReplyTo: 'z' }), (b) => ({ ...b, references: 'r' }),
      (b) => ({ ...b, draftId: 'd9' }), (b) => ({ ...b, attachments: [...b.attachments, { name: 'evil.exe', type: 'x', data: 'AA==' }] }),
      (b) => ({ ...b, attachments: b.attachments.map((a, i) => (i === 0 ? { ...a, data: `${a.data}AA` } : a)) }),
      (b) => ({ ...b, attachments: b.attachments.map((a, i) => (i === 0 ? { ...a, name: `${a.name}.exe` } : a)) }),
      (b) => ({ ...b, carry: { id: 'm1', from: 'mail' } }), (b) => ({ ...b, keep: [{ name: 'k', size: 1 }] })],
    draftSend: [(b) => ({ ...b, draftId: `${b.draftId}x` })],
    purge: [(b) => ({ ...b, ids: [...(b.ids ?? []), 'zz'] }), (b) => ({ ...b, ids: undefined }), (b) => ({ ...b, keep: ['k1'] })],
  };
  let ok = 0, caught = 0;
  for (let i = 0; i < 600; i++) {
    MC._confirmReset(); // 분당 발급 상한과 무관한 바꿔치기 검사
    const op = MC.CONFIRM_OPS[rnd(3)], account = `g${'0123456789abcdef'.slice(rnd(4))}${'0'.repeat(rnd(4))}`.slice(0, 17).padEnd(17, '0');
    const body = op === 'send' ? { to: word(), cc: word(), subject: word(), text: word(), html: rnd(2) ? word() : undefined, attachments: [{ name: word(), type: 'text/plain', data: Buffer.from(word()).toString('base64') }] }
      : op === 'draftSend' ? { draftId: `d${rnd(99999)}` } : { ids: rnd(2) ? [`m${rnd(9)}`, `m${rnd(9) + 10}`] : undefined };
    const c = MC.issueConfirm('ws1', op, account, body);
    const conf = { nonce: c.nonce, token: c.token };
    if (rnd(4) === 0) { MC.consumeConfirm('ws1', op, account, { ...body, confirmation: conf }); ok++; continue; }
    const fns = tamper[op];
    let next = fns[rnd(fns.length)](body);
    let acct = account;
    if (rnd(5) === 0) acct = `${account.slice(0, 16)}${account.at(-1) === 'f' ? 'e' : 'f'}`;
    if (JSON.stringify(next) === JSON.stringify(body) && acct === account) next = { ...body, ...(op === 'draftSend' ? { draftId: 'other' } : op === 'purge' ? { keep: ['q'] } : { to: 'changed' }) };
    assert.throws(() => MC.consumeConfirm('ws1', op, acct, { ...next, confirmation: conf }), (e) => e.code === 'confirm_mismatch', `${i}: ${op} 바꿔치기가 통과했다`);
    caught++;
  }
  assert.ok(ok > 100 && caught > 350, `ok ${ok} caught ${caught}`);
  // 다른 회사에서 쓰기 → mismatch
  const cw = MC.issueConfirm('ws1', 'draftSend', 'g0', { draftId: 'd1' });
  assert.throws(() => MC.consumeConfirm('ws2', 'draftSend', 'g0', { draftId: 'd1', confirmation: { nonce: cw.nonce, token: cw.token } }), (e) => e.code === 'confirm_mismatch');
  // purge ids 순서·중복은 같은 뜻 — 통과
  const c = MC.issueConfirm('ws1', 'purge', 'g0', { ids: ['b', 'a', 'a'] });
  MC.consumeConfirm('ws1', 'purge', 'g0', { ids: ['a', 'b'], confirmation: { nonce: c.nonce, token: c.token } });
});
