// 잠자기(B-4) — 상태 판정·저장, 알림 미루기, 깬 뒤 요약 한 통, 두 기기, 속성 시험(시드 PRNG).
// 실행: node --test test/sleep.test.mjs. 임시 ARGO_ROOT — 실데이터 미접촉. 텔레그램은 fetch 가짜로 가로챈다(실제 발송 0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useFakeAccountKey } from './helpers/fake-account-key.mjs';
await useFakeAccountKey();

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-sleep-'));
const { createCompany, paths, updateCompany, loadCompany } = await import('../src/workspace.mjs');
const { updateConnection } = await import('../src/connections.mjs');
const sleep = await import('../src/sleep.mjs');
const { _pushEventForTest: pushEvent, flushSleepSummary } = await import('../src/gateway.mjs');
const { EXCLUDE } = await import('../src/sync.mjs');

const H = 3600_000;
const NOW = Date.parse('2026-12-08T03:00:00Z');

/* ── 순수: 상태 판정 ── */
test('sleepView: 없음·자는 중(until 없음)·until 미래·until 지남·깬 기록', () => {
  assert.deepEqual(sleep.sleepView({}, NOW), { sleeping: false, since: null, until: null, last: null });
  const s1 = sleep.sleepView({ sleep: { since: new Date(NOW - H).toISOString() } }, NOW);
  assert.equal(s1.sleeping, true); assert.equal(s1.until, null);
  const s2 = sleep.sleepView({ sleep: { since: new Date(NOW - H).toISOString(), until: new Date(NOW + H).toISOString() } }, NOW);
  assert.equal(s2.sleeping, true); assert.equal(s2.until, new Date(NOW + H).toISOString());
  const s3 = sleep.sleepView({ sleep: { since: new Date(NOW - 2 * H).toISOString(), until: new Date(NOW - H).toISOString() } }, NOW);
  assert.equal(s3.sleeping, false, 'until이 지나면 쓰기 없이 깬 것으로 본다');
  assert.deepEqual(s3.last, { since: new Date(NOW - 2 * H).toISOString(), wokeAt: new Date(NOW - H).toISOString() });
  const s4 = sleep.sleepView({ sleep: { lastSince: new Date(NOW - 3 * H).toISOString(), wokeAt: new Date(NOW - H).toISOString() } }, NOW);
  assert.equal(s4.sleeping, false); assert.ok(s4.last);
  assert.equal(sleep.sleepView({ sleep: { since: 'garbage' } }, NOW).sleeping, false, '깨진 값은 깬 것');
});

test('parseSleepBody: 형식·until 과거·30일 초과는 거절, 정상은 통과', () => {
  assert.equal(sleep.parseSleepBody(null, NOW).ok, false);
  assert.equal(sleep.parseSleepBody({ sleeping: 'yes' }, NOW).code, 'sleep_invalid');
  assert.deepEqual(sleep.parseSleepBody({ sleeping: false }, NOW), { ok: true, sleeping: false, until: null });
  assert.deepEqual(sleep.parseSleepBody({ sleeping: true }, NOW), { ok: true, sleeping: true, until: null });
  assert.equal(sleep.parseSleepBody({ sleeping: true, until: new Date(NOW - 1).toISOString() }, NOW).code, 'sleep_until_invalid');
  assert.equal(sleep.parseSleepBody({ sleeping: true, until: NOW + 31 * 24 * H }, NOW).code, 'sleep_until_invalid');
  assert.equal(sleep.parseSleepBody({ sleeping: true, until: NOW + H }, NOW).until, NOW + H);
});

/* ── 저장 ── */
let n = 0;
async function company({ telegram = true, slack = false } = {}) {
  const ws = `sleep-co-${++n}`;
  await createCompany(ws, '잠자기사', 'captain');
  await mkdir(paths(ws).agents, { recursive: true });
  await writeFile(join(paths(ws).agents, 'pepper.md'), '---\nname: 페퍼\n---\n\n비서.\n');
  if (telegram) {
    await updateConnection(ws, 'telegram', { token: `tok-${ws}` });
    await updateConnection(ws, 'telegram', { enabled: true });
    await updateConnection(ws, 'telegram', { chatId: '999' });
  }
  if (slack) {
    await updateConnection(ws, 'slack', { token: `xoxb-${ws}` });
    await updateConnection(ws, 'slack', { enabled: true, channel: 'C1' });
  }
  return ws;
}

async function withFetch(fn) {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: (() => { try { return JSON.parse(opts?.body ?? '{}'); } catch { return {}; } })() });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { 'content-type': 'application/json' } });
  };
  try { await fn(calls); } finally { globalThis.fetch = orig; }
  return calls;
}
const tgSends = (calls) => calls.filter((c) => c.url.includes('api.telegram.org') && c.url.endsWith('/sendMessage'));
const routineEv = (ws, title, extra = {}) => ({ type: 'routine', wsId: ws, routine: { title, agentSlug: 'pepper' }, ok: true, reply: '본문', ...extra }); // 본문에 제목을 넣지 않는다 — 속성 시험이 표지 등장 횟수를 센다

test('setSleep: 켜기 → since 기록, 다시 켜도 since 유지·until만 바뀜, 끄기 → woke·last', async () => {
  const ws = await company();
  const a = await sleep.setSleep(ws, { sleeping: true }, NOW);
  assert.equal(a.view.sleeping, true); assert.equal(a.view.since, new Date(NOW).toISOString()); assert.equal(a.woke, false);
  const b = await sleep.setSleep(ws, { sleeping: true, until: NOW + 5 * H }, NOW + H);
  assert.equal(b.view.since, new Date(NOW).toISOString(), '이미 자는 중이면 since 유지(요약 창의 시작)');
  assert.equal(b.view.until, new Date(NOW + 5 * H).toISOString());
  const c = await sleep.setSleep(ws, { sleeping: false }, NOW + 2 * H);
  assert.equal(c.view.sleeping, false); assert.equal(c.woke, true);
  assert.deepEqual(c.view.last, { since: new Date(NOW).toISOString(), wokeAt: new Date(NOW + 2 * H).toISOString() });
  const d = await sleep.setSleep(ws, { sleeping: false }, NOW + 3 * H);
  assert.equal(d.woke, false, '이미 깬 상태에서 끄기는 woke 아님');
});

/* ── 알림 미루기와 요약 ── */
test('자는 중 루틴 결과 → 텔레그램 0회·미룬 목록 1건, 깨면 요약 1통, 다시 확인해도 0통', async () => {
  const ws = await company();
  await sleep.setSleep(ws, { sleeping: true });
  const during = await withFetch(async () => { await pushEvent(routineEv(ws, '아침 브리핑')); });
  assert.equal(tgSends(during).length, 0, '자는 동안 보내지 않는다');
  assert.ok(sleep.hasDeferred(ws), '미룬 목록에 들어간다');
  assert.ok(EXCLUDE(sleep.SLEEP_DEFERRED_FILE), '미룬 목록은 기기 로컬(동기화 제외)');
  assert.equal(EXCLUDE('company.json'), false, '잠자기 상태(company.json)는 동기화된다');
  await sleep.setSleep(ws, { sleeping: false });
  const after = await withFetch(async () => {
    const r = await flushSleepSummary(ws);
    assert.equal(r.status, 'sent'); assert.equal(r.count, 1);
    assert.equal((await flushSleepSummary(ws)).status, 'empty', '두 번째 확인은 보낼 것이 없다');
  });
  const s = tgSends(after);
  assert.equal(s.length, 1, '요약 한 통');
  assert.match(s[0].body.text, /잠자는 동안 미룬 알림 1건/);
  assert.match(s[0].body.text, /아침 브리핑/);
  assert.equal(sleep.hasDeferred(ws), false, '보낸 뒤 목록은 비었다');
});

test('결재 요청: 자는 중 미룸 → 요약에 "승인 <id>" 회신 안내, 깨기 전에 처리됐으면 (이미 처리됨)', async () => {
  const ws = await company();
  const { addApproval, resolveApproval } = await import('../src/approvals.mjs');
  await sleep.setSleep(ws, { sleeping: true });
  let a1, a2;
  const during = await withFetch(async () => {
    a1 = await addApproval(ws, { slug: 'pepper', action: '메일 보내기', reason: '고객 회신' });
    a2 = await addApproval(ws, { slug: 'pepper', action: '파일 지우기', reason: '정리' });
    await pushEvent({ type: 'approval', wsId: ws, item: a1 });
    await pushEvent({ type: 'approval', wsId: ws, item: a2 });
  });
  assert.equal(tgSends(during).length, 0, '결재 카드도 미룬다');
  await resolveApproval(ws, a2.id, false);
  await sleep.setSleep(ws, { sleeping: false });
  const after = await withFetch(async () => { await flushSleepSummary(ws); });
  const s = tgSends(after);
  assert.equal(s.length, 1);
  assert.ok(s[0].body.text.includes(`승인 ${a1.id}`), '대기 중 결재는 텍스트 회신 안내');
  assert.ok(!s[0].body.text.includes(`승인 ${a2.id}`), '이미 처리된 결재는 회신 안내 없음');
  assert.match(s[0].body.text, /이미 처리됨/);
});

test('until이 지나 저절로 깸 → 다음 알림이 먼저 요약을 보내고 그 알림은 바로 간다(쓰기 없이 깸 판정)', async () => {
  const ws = await company();
  await sleep.setSleep(ws, { sleeping: true, until: Date.now() + 60_000 });
  await withFetch(async () => { await pushEvent(routineEv(ws, '밤 점검')); });
  assert.ok(sleep.hasDeferred(ws));
  await updateCompany(ws, (cur) => ({ sleep: { ...cur.sleep, until: new Date(Date.now() - 1000).toISOString() } })); // 시간이 흐름
  const calls = await withFetch(async () => { await pushEvent(routineEv(ws, '아침 점검')); });
  const s = tgSends(calls);
  assert.equal(s.length, 2, '요약 1 + 새 알림 1');
  assert.match(s[0].body.text, /밤 점검/, '요약이 먼저');
  assert.match(s[1].body.text, /아침 점검/);
  assert.equal(sleep.hasDeferred(ws), false);
});

test('깨어 있으면 종전과 같다 — 루틴 결과 1통, 미룬 목록 없음(회귀)', async () => {
  const ws = await company();
  const calls = await withFetch(async () => { await pushEvent(routineEv(ws, '평소 브리핑')); });
  assert.equal(tgSends(calls).length, 1);
  assert.equal(sleep.hasDeferred(ws), false);
});

test('미루지 않는 것: 결재 후속(approval_followup)·카드 정리·메신저 1:1 알림은 자는 중에도 그대로', async () => {
  const ws = await company();
  await updateCompany(ws, { msgr: { enabled: true, notify: { mode: 'dm' } } });
  await sleep.setSleep(ws, { sleeping: true });
  const dm = [];
  const calls = await withFetch(async () => {
    await pushEvent(routineEv(ws, 'DM 루틴'), { notifyMsgr: async (ev) => { dm.push(ev.type); return true; }, pushMsgr: async () => false });
    await pushEvent({ type: 'approval_followup', wsId: ws, item: { id: 'ap-x', slug: 'pepper', tg: { chatId: '999', messageId: 5 } }, reply: '후속 보고' });
  });
  assert.deepEqual(dm, ['routine'], '메신저 1:1 알림은 메신저 제품 몫 — 미루지 않는다');
  assert.equal(tgSends(calls).length, 1, '결재 후속(사용자가 방금 한 결정의 이어짐)은 보낸다');
  assert.match(tgSends(calls)[0].body.text, /후속 보고/);
});

test('루틴 알림 대상(notifications: telegram) — 자는 중이면 결과 기록이 deferred, 깨면 요약에 들어간다', async () => {
  const ws = await company();
  const { addRoutine, loadRoutines } = await import('../src/routines.mjs');
  const r = await addRoutine(ws, { agentSlug: 'pepper', title: '선택 알림 루틴', prompt: 'x', schedule: { type: 'daily', time: '09:00' }, notifications: { channels: ['telegram'] } });
  const runAt = new Date().toISOString();
  const { editRoutines } = await import('../src/routines.mjs');
  await editRoutines(ws, (list) => { list.find((x) => x.id === r.id).lastRun = runAt; return { save: true }; });
  await sleep.setSleep(ws, { sleeping: true });
  const during = await withFetch(async () => {
    await pushEvent({ type: 'routine', wsId: ws, runAt, routine: { ...r, lastRun: runAt }, ok: true, reply: '결과' });
  });
  assert.equal(tgSends(during).length, 0);
  const rec = (await loadRoutines(ws)).find((x) => x.id === r.id).lastNotificationDelivery;
  assert.deepEqual(rec?.results, [{ kind: 'telegram', status: 'deferred' }]);
  await sleep.setSleep(ws, { sleeping: false });
  const after = await withFetch(async () => { await flushSleepSummary(ws); });
  assert.equal(tgSends(after).length, 1);
  assert.match(tgSends(after)[0].body.text, /선택 알림 루틴/);
});

test('에이전트 일은 계속 돈다 — 자는 중 루틴 실행: 턴이 돌고 lastOk, 알림만 미룸', async () => {
  const ws = await company();
  const { addRoutine, runRoutine, loadRoutines } = await import('../src/routines.mjs');
  const { onNotify } = await import('../src/notify.mjs');
  const r = await addRoutine(ws, { agentSlug: 'pepper', title: '자는 중 루틴', prompt: '점검하라', schedule: { type: 'daily', time: '09:00' } });
  await sleep.setSleep(ws, { sleeping: true });
  let turns = 0;
  const done = [];
  const off = onNotify((ev) => pushEvent(ev).then(() => done.push(ev.type)));
  try {
    const calls = await withFetch(async () => {
      await runRoutine(ws, r.id, { chatFn: async () => { turns += 1; return { reply: '점검 끝', sessionId: null, handover: null }; } });
      for (let i = 0; i < 50 && !done.length; i += 1) await new Promise((res) => setTimeout(res, 10));
    });
    assert.equal(turns, 1, '턴은 돈다');
    assert.equal((await loadRoutines(ws)).find((x) => x.id === r.id).lastOk, true);
    assert.equal(tgSends(calls).length, 0, '알림은 미룸');
    assert.ok(sleep.hasDeferred(ws));
  } finally { off(); }
});

test('두 기기: 잠자기 상태는 company.json으로 따라가고, 미룬 목록은 각 기기에 — 각 항목은 한 번씩만 요약된다', async () => {
  // 기기 B = 같은 회사 상태 사본을 가진 다른 회사 폴더로 흉내(동기화가 company.json을 옮긴 뒤의 모양)
  const wsA = await company(); const wsB = await company();
  await sleep.setSleep(wsA, { sleeping: true });
  const a = await loadCompany(wsA);
  await updateCompany(wsB, { sleep: a.sleep }); // 동기화 도착
  await withFetch(async () => { await pushEvent(routineEv(wsA, 'A의 알림')); await pushEvent(routineEv(wsB, 'B의 알림')); });
  assert.ok(sleep.hasDeferred(wsA) && sleep.hasDeferred(wsB));
  await sleep.setSleep(wsA, { sleeping: false }); // A에서 깸
  const fromA = await withFetch(async () => { await flushSleepSummary(wsA); await flushSleepSummary(wsB); });
  assert.equal(tgSends(fromA).length, 1, 'B는 아직 깬 사실을 모른다(동기화 전) — 보내지 않는다');
  await updateCompany(wsB, { sleep: (await loadCompany(wsA)).sleep }); // 깬 상태 동기화 도착
  const fromB = await withFetch(async () => { await flushSleepSummary(wsB); });
  assert.equal(tgSends(fromB).length, 1, 'B는 자기 기기에서 미룬 것을 한 통으로');
  assert.match(tgSends(fromB)[0].body.text, /B의 알림/);
  assert.doesNotMatch(tgSends(fromB)[0].body.text, /A의 알림/, 'A의 항목은 B 요약에 없다(한 번만)');
});

test('보낼 채널이 없으면 요약을 버리고(앱 활동에만) 목록을 비운다 — 무한 재시도 없음', async () => {
  const ws = await company({ telegram: false });
  await sleep.setSleep(ws, { sleeping: true });
  await pushEvent(routineEv(ws, '갈 곳 없음'));
  assert.ok(sleep.hasDeferred(ws));
  await sleep.setSleep(ws, { sleeping: false });
  const r = await flushSleepSummary(ws);
  assert.equal(r.status, 'no_channel');
  assert.equal(sleep.hasDeferred(ws), false);
});

test('슬랙만 연결 — 루틴·결재는 슬랙 요약 1통', async () => {
  const ws = await company({ telegram: false, slack: true });
  await sleep.setSleep(ws, { sleeping: true });
  await withFetch(async () => { await pushEvent(routineEv(ws, '슬랙 루틴')); });
  await sleep.setSleep(ws, { sleeping: false });
  const calls = await withFetch(async () => { await flushSleepSummary(ws); });
  const posts = calls.filter((c) => c.url.includes('chat.postMessage'));
  assert.equal(posts.length, 1);
  assert.match(posts[0].body.text, /슬랙 루틴/);
});

test('보내기 실패(텔레그램 5xx) → 미룬 목록을 되돌려 두고, 다음 확인 때 한 통으로 보낸다', async () => {
  const ws = await company();
  await sleep.setSleep(ws, { sleeping: true });
  await withFetch(async () => { await pushEvent(routineEv(ws, '실패 후 재시도')); });
  await sleep.setSleep(ws, { sleeping: false });
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, description: 'Bad Gateway' }), { status: 502, headers: { 'content-type': 'application/json' } });
  let r;
  try { r = await flushSleepSummary(ws); } finally { globalThis.fetch = orig; }
  assert.equal(r.status, 'failed');
  assert.ok(sleep.hasDeferred(ws), '아무 데도 안 나갔으면 되돌려 둔다');
  const calls = await withFetch(async () => { assert.equal((await flushSleepSummary(ws)).status, 'sent'); });
  assert.equal(tgSends(calls).length, 1);
  assert.match(tgSends(calls)[0].body.text, /실패 후 재시도/);
  assert.equal(sleep.hasDeferred(ws), false);
});

test('채널별 몫만: 텔레그램만 고른 루틴은 슬랙 요약에 없고, 일반 루틴은 두 채널 모두', async () => {
  const ws = await company({ telegram: true, slack: true });
  const { addRoutine, editRoutines } = await import('../src/routines.mjs');
  const r = await addRoutine(ws, { agentSlug: 'pepper', title: 'TG전용', prompt: 'x', schedule: { type: 'daily', time: '09:00' }, notifications: { channels: ['telegram'] } });
  const runAt = new Date().toISOString();
  await editRoutines(ws, (list) => { list.find((x) => x.id === r.id).lastRun = runAt; return { save: true }; });
  await sleep.setSleep(ws, { sleeping: true });
  await withFetch(async () => {
    await pushEvent({ type: 'routine', wsId: ws, runAt, routine: { ...r, lastRun: runAt }, ok: true, reply: '결과' });
    await pushEvent(routineEv(ws, '공용루틴'));
  });
  await sleep.setSleep(ws, { sleeping: false });
  const calls = await withFetch(async () => { await flushSleepSummary(ws); });
  const tgText = tgSends(calls).map((c) => c.body.text).join('\n');
  const slackText = calls.filter((c) => c.url.includes('chat.postMessage')).map((c) => c.body.text).join('\n');
  assert.match(tgText, /TG전용/); assert.match(tgText, /공용루틴/);
  assert.doesNotMatch(slackText, /TG전용/, '텔레그램만 고른 루틴은 슬랙으로 새지 않는다');
  assert.match(slackText, /공용루틴/);
});

test('요약 문안(순수): en·상한 30줄 넘으면 "그 밖에", dropped 포함 개수', () => {
  const items = Array.from({ length: 35 }, (_, i) => ({ type: 'job', title: `job${i}`, ok: i % 2 === 0 }));
  const en = sleep.sleepSummaryText({ items, dropped: 2 }, { lang: 'en' });
  assert.match(en, /^\[37 notifications held while you were asleep\]/);
  assert.match(en, /7 more/);
  assert.match(en, /\(failed\)/);
  const ko = sleep.sleepSummaryText({ items: [{ type: 'crewmail', slug: 'pepper', from: 'luca', fromName: '루카' }] }, { names: { pepper: '페퍼' } });
  assert.match(ko, /동료 쪽지 · 루카 → 페퍼/);
});

/* ── 속성 시험: 알림은 지금 가거나, 미뤄졌다가 깬 요약에 정확히 한 번 들어간다 ── */
function prng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

test('속성(500 시드): 모든 알림 표지가 전체 발송에 정확히 한 번 — 지금 또는 깬 요약', async () => {
  const ws = await company();
  const CASES = 500;
  let totalEvents = 0, deferredSeen = 0;
  for (let seed = 1; seed <= CASES; seed += 1) {
    const rnd = prng(seed);
    const tokens = [];
    const calls = await withFetch(async () => {
      const steps = 2 + Math.floor(rnd() * 8);
      for (let i = 0; i < steps; i += 1) {
        const r = rnd();
        if (r < 0.2) await sleep.setSleep(ws, { sleeping: true, ...(rnd() < 0.3 ? { until: Date.now() + 3_600_000 } : {}) });
        else if (r < 0.35) await sleep.setSleep(ws, { sleeping: false });
        else if (r < 0.45) await updateCompany(ws, (cur) => (cur.sleep?.since ? { sleep: { ...cur.sleep, until: new Date(Date.now() - 1).toISOString() } } : {})); // until 지남
        else if (r < 0.55) await flushSleepSummary(ws); // 틱
        else {
          const tok = `T${seed}x${i}`;
          tokens.push(tok); totalEvents += 1;
          if (sleep.isSleeping(await loadCompany(ws))) deferredSeen += 1;
          const kind = rnd();
          if (kind < 0.5) await pushEvent(routineEv(ws, tok, { ok: rnd() < 0.8 }));
          else await pushEvent({ type: 'job', wsId: ws, slug: 'pepper', title: tok, ok: true, reply: 'r' });
        }
      }
      await sleep.setSleep(ws, { sleeping: false }); // 끝에 깨우고
      await flushSleepSummary(ws); // 틱 한 번
    });
    const all = tgSends(calls).map((c) => String(c.body.text)).join('\n');
    for (const tok of tokens) {
      const hits = all.split(new RegExp(`${tok}(?!\\d)`)).length - 1;
      assert.equal(hits, 1, `seed ${seed}: ${tok}가 ${hits}번 나갔다`);
    }
    assert.equal(sleep.hasDeferred(ws), false, `seed ${seed}: 깬 뒤 남은 미룬 목록`);
  }
  assert.ok(totalEvents > 1000 && deferredSeen > 200, `분포 확인: 알림 ${totalEvents}건 중 미룸 ${deferredSeen}건`);
});

test('route 배선: POST는 csrf → guard 순서, 깨면 flushSleepSummary 호출', async () => {
  const src = await readFile(new URL('../app/api/companies/[ws]/sleep/route.js', import.meta.url), 'utf8');
  const post = src.slice(src.indexOf('export async function POST('));
  assert.ok(post.indexOf('csrfDenied(req)') < post.indexOf('guardCompany(ws)'));
  assert.match(post, /flushSleepSummary\(ws\)/);
  assert.ok(!existsSync(join(paths('sleep-co-1').root, 'nope')));
});
