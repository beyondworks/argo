// 메일 화면 규칙(app/c/[ws]/email/model.mjs) — 유건 2026-12-09 「좌측 레일에 '메일' 만들어서 Aimee & Lean-Office에 적용된 다중 메일 연결 및 메일 인터페이스까지 똑같이 구현해줘.」
// Lean Office test/mail-model.test.mjs가 잠근 규칙 중 화면이 쓰는 것 + 이 화면에서 더한 것(스레드·메일함 개수·고르기·그림 차단)을 행동으로 잠근다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  VIEWS, inView, folderCounts, localSearch, threadOf, mergeList, replyTo, replyAll, replySubject, forwardSubject, quoteBlock, forwardBlock, composeBody,
  splitAttachments, isBlank, htmlToText, linkify, avatarOf, bulkTargets, restoredFolder, pickKeys, pickState, mailDoc, hasRemoteImages, fmtExact, parseAddrs,
} from '../app/c/[ws]/email/model.mjs';
import { EMAIL_DICT, tr } from '../app/c/[ws]/email/dict.mjs';
import { sampleClient } from '../app/c/[ws]/email/api.mjs';
import { sampleMails, sampleAccounts } from '../app/c/[ws]/email/sample.mjs';

const M = (over) => ({ id: 'a.1', gid: '1', account: 'a', folder: 'inbox', labels: ['INBOX'], from: '박지현', addr: 'jihyun@x.example', to: 'me@x.example', subject: '견적', snippet: '1,800개', at: '2026-12-08T10:00:00Z', unread: false, starred: false, ...over });

test('보기 — 안 읽음은 받은편지함의 안 읽은 것만, 별표는 초안 제외, 휴지통 메일은 휴지통에만, 스팸은 어디에도, 계정 고르기', () => {
  assert.equal(inView(M({ unread: true }), 'unread'), true);
  assert.equal(inView(M({ unread: true, folder: 'archive' }), 'unread'), false);
  assert.equal(inView(M({ starred: true, folder: 'drafts' }), 'starred'), false);
  assert.equal(inView(M({ folder: 'trash', starred: true }), 'starred'), false);
  assert.equal(inView(M({ folder: 'trash' }), 'trash'), true);
  assert.equal(inView(M({ folder: 'spam' }), 'inbox'), false);
  assert.equal(inView(M({ labels: ['INBOX', 'SENT'] }), 'sent'), true, '나에게 보낸 메일은 보낸편지함에도');
  assert.equal(inView(M(), 'inbox', 'b'), false, '다른 계정을 고르면 빠진다');
  assert.deepEqual(VIEWS, ['inbox', 'unread', 'starred', 'drafts', 'sent', 'archive', 'trash']);
});

test('메일함 숫자 — 받은편지함·안 읽음은 안 읽은 수, 임시 보관함·별표는 전체 수, 휴지통은 0', () => {
  const ms = [M({ id: '1', unread: true }), M({ id: '2' }), M({ id: '3', folder: 'drafts' }), M({ id: '4', starred: true }), M({ id: '5', folder: 'trash', unread: true })];
  const c = folderCounts(ms);
  assert.equal(c.inbox, 1); assert.equal(c.unread, 1); assert.equal(c.drafts, 1); assert.equal(c.starred, 1); assert.equal(c.trash, 0);
});

test('이 기기 검색 — 낱말이 모두 든 것만, 휴지통 제외, Gmail 검색식은 서버에 맡겨 빈 목록', () => {
  const ms = [M({ id: '1', subject: '10월 납품 견적' }), M({ id: '2', subject: '견적 아님', folder: 'trash' }), M({ id: '3', subject: '회의' })];
  assert.deepEqual(localSearch(ms, '납품 견적'), ['1']);
  assert.deepEqual(localSearch(ms, 'from:박지현'), []);
  assert.deepEqual(localSearch(ms, ''), []);
});

test('스레드 — 같은 계정·같은 threadId를 오래된 것부터, 휴지통 제외, threadId 없으면 한 통', () => {
  const ms = [M({ id: 'a', threadId: 't', at: '2026-12-08T10:00:00Z' }), M({ id: 'b', threadId: 't', at: '2026-12-08T09:00:00Z' }), M({ id: 'c', threadId: 't', account: 'z' }), M({ id: 'd', threadId: 't', folder: 'trash' })];
  assert.deepEqual(threadOf(ms, ms[0]).map((m) => m.id), ['b', 'a']);
  assert.deepEqual(threadOf(ms, M({ id: 'x', threadId: undefined })).map((m) => m.id), ['x']);
});

test('목록 합치기 — 받은 계정의 사라진 메일은 빼고, 보내는 중(busy)은 이 기기 값을 지키고, 검색(append)은 빼지 않는다', () => {
  const cache = [M({ id: 'a.1' }), M({ id: 'a.2', gid: '2' }), M({ id: 'b.1', account: 'b' })];
  const out = mergeList(cache, [M({ id: 'a.1', subject: '새 제목' })], { view: 'inbox', done: new Set(['a']) });
  assert.deepEqual(out.map((m) => m.id).sort(), ['a.1', 'b.1'], '다른 기기에서 보관한 a.2는 빠지고 안 받은 계정 b는 그대로');
  assert.equal(out.find((m) => m.id === 'a.1').subject, '새 제목');
  const kept = mergeList([M({ id: 'a.1', unread: false })], [M({ id: 'a.1', unread: true })], { busy: () => true });
  assert.equal(kept[0].unread, false);
  assert.equal(mergeList(cache, [], { view: 'inbox', done: new Set(['a']), append: true }).length, 3);
});

test('답장·전체 회신·전달 — 받는 사람·참조·제목·인용', () => {
  const m = M({ to: 'me@x.example, kim@y.example' });
  assert.equal(replyTo(m, 'me@x.example'), 'jihyun@x.example');
  assert.equal(replyTo(M({ addr: 'me@x.example', to: 'lee@z.example' }), 'me@x.example'), 'lee@z.example', '내가 보낸 메일에 답장하면 원래 받는 사람에게');
  assert.deepEqual(replyAll(m, 'park@w.example', 'me@x.example'), { to: 'jihyun@x.example', cc: 'kim@y.example, park@w.example' });
  assert.equal(replySubject('Re: 견적'), 'Re: 견적'); assert.equal(replySubject('견적'), 'Re: 견적'); assert.equal(forwardSubject('견적'), 'Fwd: 견적');
  const q = quoteBlock(m, { text: '첫 줄\n둘째 줄' }, 'ko');
  assert.match(q.text, /님이 작성:\n> 첫 줄\n> 둘째 줄$/);
  assert.match(forwardBlock(m, { text: '본문', cc: 'c@x.example' }, 'en').text, /Forwarded message[\s\S]*Cc: c@x\.example[\s\S]*본문$/);
  assert.equal(composeBody({ text: '안녕', quote: q }).text.startsWith('안녕\n\n'), true);
  assert.match(fmtExact('2026-12-08T06:04:00Z', 'ko'), /2026년 12월 8일 \(화\) 오후 3:04/);
});

test('첨부 한도·빈 메일·본문 변환', () => {
  const { attach, over } = splitAttachments([{ size: 2e6 }, { size: 2e6 }, { size: 5e5 }], 3 * 1024 * 1024);
  assert.equal(attach.length, 2); assert.equal(over.length, 1);
  assert.equal(isBlank({ to: '', subject: ' ', text: '' }), true); assert.equal(isBlank({ text: '내용' }), false);
  assert.equal(htmlToText('<p>안녕</p><ul><li>하나</li></ul><a href="https://a.example">링크</a>'), '안녕\n\n- 하나\n\n링크 (https://a.example)');
  assert.deepEqual(linkify('보기: https://a.example/x).').map((p) => p.t), ['text', 'url', 'text']);
  assert.deepEqual(parseAddrs('A <a@x.example>, b@y.example'), ['a@x.example', 'b@y.example']);
  const a = avatarOf('박지현', 'jihyun@x.example');
  assert.equal(a.letter, '박'); assert.ok(a.tone >= 0 && a.tone < 6);
});

test('일괄 선택 — 초안은 별표·보관 없음, 보관함에서는 보관 없음, 휴지통은 꺼내기만', () => {
  const list = [M({ id: '1', unread: true }), M({ id: '2', folder: 'drafts' }), M({ id: '3', starred: true })];
  const b = bulkTargets(list, 'inbox');
  assert.deepEqual(b.read.map((m) => m.id), ['1']);
  assert.deepEqual(b.star.map((m) => m.id), ['1'], '초안·이미 별표는 빠진다');
  assert.deepEqual(b.archive.map((m) => m.id), ['1', '3']);
  assert.deepEqual(bulkTargets(list, 'archive').archive, []);
  const t = bulkTargets([M({ folder: 'trash' })], 'trash');
  assert.equal(t.restore.length, 1); assert.equal(t.trash.length, 0);
  assert.equal(restoredFolder(M({ folder: 'trash', trashedFrom: 'archive' })), 'archive');
  assert.equal(restoredFolder(M({ folder: 'trash', labels: ['SENT'] })), 'sent');
});

test('고르기 — 한 줄씩 넣고 빼고, shift는 마지막 줄부터 범위, 전체 상태', () => {
  const keys = ['a', 'b', 'c', 'd'];
  let s = pickKeys(new Set(), 'b', { keys });
  assert.deepEqual([...s], ['b']);
  s = pickKeys(s, 'd', { keys, anchor: 'b', shift: true });
  assert.deepEqual([...s].sort(), ['b', 'c', 'd']);
  assert.equal(pickState(s, keys), 'some'); assert.equal(pickState(new Set(keys), keys), 'all'); assert.equal(pickState(new Set(), keys), 'none');
});

test('메일 틀 — 스크립트·이동 태그를 걷고, 원격 그림은 「그림 보기」 전까지 막는다', () => {
  // DOMParser가 없는 node — 걷어내기 함수가 부르는 메서드만 흉내 낸 아주 작은 문서
  const fake = (html) => {
    const removed = []; const body = { innerHTML: html.replace(/<script[\s\S]*?<\/script>/g, '') };
    return { querySelectorAll: (sel) => (sel.includes('script') ? [{ remove: () => removed.push('script') }] : []), head: { querySelectorAll: () => [] }, body };
  };
  const doc = mailDoc('<p>안녕</p><script>alert(1)</script><img src="https://t.example/p.png">', { parse: fake });
  assert.doesNotMatch(doc, /<script>alert/);
  assert.match(doc, /img-src data:;/, '기본은 원격 그림 차단');
  assert.match(mailDoc('<p>x</p>', { parse: fake, images: true }), /img-src data: https:;/);
  assert.equal(hasRemoteImages('<img src="https://t.example/p.png">'), true);
  assert.equal(hasRemoteImages('<img src="data:image/png;base64,AA">'), false);
});

test('사전 — 모든 키가 email. 접두사, ko/en 둘 다, 화면·모델이 부르는 키가 전부 있다', () => {
  for (const [k, v] of Object.entries(EMAIL_DICT)) { assert.match(k, /^email\./); assert.ok(Array.isArray(v) && v.length === 2 && v[0] && v[1], k); }
  const used = new Set();
  for (const f of ['../app/c/[ws]/email/page.jsx', '../app/c/[ws]/email/model.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const m of src.matchAll(/(?:L|tr)\((?:lang, )?'(email\.[A-Za-z0-9.]+)'/g)) used.add(m[1]);
  }
  for (const v of VIEWS) used.add(`email.${v}`);
  const missing = [...used].filter((k) => !EMAIL_DICT[k]);
  assert.deepEqual(missing, []);
  assert.equal(tr('en', 'email.results', { n: 3 }), '3 results');
});

test('샘플 — 계정 둘, 메일함마다 메일, 보내기·초안·휴지통·영구 삭제가 메모리에서만 돈다', async () => {
  assert.equal(sampleAccounts().length, 2);
  const ms = sampleMails('ko');
  for (const v of ['inbox', 'drafts', 'sent', 'archive', 'trash']) assert.ok(ms.some((m) => inView(m, v)), v);
  assert.ok(ms.some((m) => m.threadId === 't-quote' && m.folder === 'sent'), '받은 메일과 내 답장이 한 스레드');
  const c = sampleClient('ko');
  const inbox = (await c.list({ account: 'acc-work', folder: 'inbox' })).items;
  assert.ok(inbox.length > 0);
  const { draftId } = await c.draft({ account: 'acc-work', to: 'a@x.example', subject: '초안', text: '내용' });
  assert.ok((await c.list({ account: 'acc-work', folder: 'drafts' })).items.some((m) => m.draftId === draftId));
  await c.send({ account: 'acc-work', to: 'a@x.example', subject: '초안', text: '내용', draftId });
  assert.ok(!(await c.list({ account: 'acc-work', folder: 'drafts' })).items.some((m) => m.draftId === draftId), '보낸 초안은 임시 보관함에서 빠진다');
  assert.equal(await c.trashCount('acc-me'), 1);
  const r = await c.purge('acc-me');
  assert.equal(r.deleted, 1); assert.equal(await c.trashCount('acc-me'), 0);
  const body = await c.read(ms.find((m) => m.gid === 'g-m6'));
  assert.equal(hasRemoteImages(body.html), true, '뉴스레터 샘플은 원격 그림 차단을 보인다');
});

test('화면 — 브라우저 기본 확인 창 없음, 지우기·연결 해제는 확인 창, matchMedia 직접 호출 없음, 기존 쪽지함(/mail)을 건드리지 않는다', () => {
  const src = readFileSync(new URL('../app/c/[ws]/email/page.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /window\.(confirm|prompt)\(/);
  assert.match(src, /<ConfirmModal/);
  assert.doesNotMatch(src, /matchMedia\(/);
  assert.match(src, /\/api\/companies|serverClient\(ws\)/);
  const api = readFileSync(new URL('../app/c/[ws]/email/api.mjs', import.meta.url), 'utf8');
  assert.match(api, /\/api\/companies\/\$\{encodeURIComponent\(ws\)\}\/email/, '쪽지함(/mail) 주소가 아니라 /email');
});
