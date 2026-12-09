// 메일 1회용 확인(백엔드 #1238) — 보내기·초안 보내기·휴지통 비우기는 confirm → (앱 서명 | 서버 토큰) → 본문에 confirmation
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmationOf, nativeErrorCode, nativeSign, confirmErrorText } from '../app/c/[ws]/email/confirm.mjs';
import { serverClient, sampleClient } from '../app/c/[ws]/email/api.mjs';

test('confirmation 모양 — 앱은 {nonce, sig}, 브라우저는 {nonce, token}, 샘플은 없음', () => {
  assert.deepEqual(confirmationOf({ mode: 'native', nonce: 'n1' }, 'ab12'), { nonce: 'n1', sig: 'ab12' });
  assert.deepEqual(confirmationOf({ mode: 'server', nonce: 'n2', token: 't2' }), { nonce: 'n2', token: 't2' });
  assert.equal(confirmationOf({ mode: 'local' }), undefined);
});

test('앱 서명 — 사람이 취소(denied)면 null, 나머지는 코드', async () => {
  assert.equal(nativeErrorCode('denied'), null);
  assert.equal(nativeErrorCode(new Error('unavailable')), 'confirm_unavailable');
  assert.equal(nativeErrorCode('status 404'), 'confirm_expired');
  assert.equal(nativeErrorCode('invalid'), 'confirm_invalid');
  const calls = [];
  assert.equal(await nativeSign('ws1', 'n1', async (cmd, a) => { calls.push([cmd, a]); return 'beef'; }), 'beef');
  assert.deepEqual(calls, [['mail_confirm', { req: { ws: 'ws1', nonce: 'n1' } }]]);
  assert.equal(await nativeSign('ws1', 'n1', async () => { throw 'denied'; }), null);
  await assert.rejects(nativeSign('ws1', 'n1', async () => { throw 'unavailable'; }), (e) => e.code === 'confirm_unavailable');
  // 앱이 띄운 서버를 브라우저 탭으로 연 경우 — 서버는 native를 주지만 invoke를 부르지 않고 앱 전용 안내로 멈춘다(독립 검수 중간 2)
  let called = false;
  await assert.rejects(nativeSign('ws1', 'n1', async () => { called = true; return 'beef'; }, false), (e) => e.code === 'confirm_app_only');
  assert.equal(called, false);
  assert.equal(confirmErrorText({ code: 'confirm_app_only' }, (k) => k, 'email.sendFailed'), 'email.confirmAppOnly');
});

test('오류 문구 — 서버 문구 우선, 앱 실패는 고정 문구, 모르는 코드는 기본 키', () => {
  const L = (k) => `<${k}>`;
  assert.equal(confirmErrorText({ code: 'too_many_recipients', serverMessage: '받는 사람은 50명까지' }, L, 'email.sendFailed'), '받는 사람은 50명까지');
  assert.equal(confirmErrorText({ code: 'confirm_mismatch' }, L, 'email.sendFailed'), '<email.confirmAgain>');
  assert.equal(confirmErrorText({ code: 'confirm_unavailable' }, L, 'email.sendFailed'), '<email.confirmUnavailable>');
  assert.equal(confirmErrorText({ code: 'server', serverMessage: 'x' }, L, 'email.sendFailed'), '<email.sendFailed>');
});

test('서버 본문 — confirm은 op·account+본문, send·draftSend·purge는 confirmation을 싣고 purge는 confirm:"purge"도', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return new Response(JSON.stringify({ ok: true, message: '확인이 만료됐어요' }), { status: 200 }); };
  const c = serverClient('w');
  const conf = { nonce: 'n', token: 't' };
  await c.askConfirm('send', 'a1', { account: 'a1', to: 'x@y.z', subject: 's' });
  await c.send({ account: 'a1', to: 'x@y.z' }, conf);
  await c.draftSend({ account: 'a1', draftId: 'd1' }, conf);
  await c.purge('a1', ['g1'], conf);
  await c.purge('a1', null, conf);
  assert.deepEqual(sent.map(([u, b]) => [u.split('/').pop(), b]), [
    ['confirm', { account: 'a1', to: 'x@y.z', subject: 's', op: 'send' }],
    ['send', { account: 'a1', to: 'x@y.z', confirmation: conf }],
    ['draftSend', { account: 'a1', draftId: 'd1', confirmation: conf }],
    ['purge', { account: 'a1', confirm: 'purge', ids: ['g1'], confirmation: conf }],
    ['purge', { account: 'a1', confirm: 'purge', confirmation: conf }],
  ]);
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'confirm_expired', message: '확인 시간이 지났어요' }), { status: 409 });
  await assert.rejects(c.send({ account: 'a1' }, conf), (e) => e.code === 'confirm_expired' && e.serverMessage === '확인 시간이 지났어요');
});

test('샘플은 서버 확인 없이 local', async () => {
  assert.deepEqual(await sampleClient('ko').askConfirm('send', 'a', {}), { mode: 'local' });
});
