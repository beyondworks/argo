// 회의실 — 사장 + 여러 크루가 한 방에서 대화한다(맥락 공유가 눈에 보이는 곳).
// @멘션한 크루가 답하고, 뒤 순서 크루는 앞 크루의 발언을 보고 보탠다. 회의 내용은 각 턴의 일지로 회사 기억이 된다.
import { mkdir, readFile, writeFile, readdir, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { runLimited } from './run-limited.mjs';
import { paths, loadCompany } from './workspace.mjs';
import { userDisplayName } from './user-name.mjs'; // 회의실 참조 쪽지의 보낸 사람 이름(T5) — 화자 표지(USER)는 '사용자' 고정
import { listAgents } from './hub.mjs';
import { chat } from './chat.mjs';
import { setTurnStatus, clearTurnStatus, getTurnStatus } from './turn-status.mjs';
import { pickLiveTrace, traceSummaries } from './turn-trace.mjs';
import { maskKeyLike } from './runners/shared.mjs';
import { updateIndex } from './memory.mjs';
import { withLock } from './mutex.mjs';
import { writeJsonAtomic, readJson, salvageFromCorrupt } from './jsonstore.mjs';
import { CC_MAX, sendCrewMail } from './crewmail.mjs';
import { resetStamp, resumeStamp } from './reset-stamp.mjs';
import { loadPins, activePin } from './workroots.mjs';
import { monthCost } from './billing.mjs'; // 반응 라운드 착수 전 예산 게이트(검수 MEDIUM-1)
import { ROOM_USER_SPEAKER as USER } from './legacy-terms.mjs'; // 회의 화자 표지 '사용자' — 1:1 카드(via-summary)가 이 줄을 읽는다(옛 기록의 화자는 legacy-terms가 같이 읽는다)
import { LIMITS as LINK_LIMITS } from '../packages/agent-link/contract/v1.mjs'; // 회의방 상한(약속 v1.1)
import { DELEGATION_LIMITS, limitsFor, isRelaxedStored, resetDelegationLimit, newTree } from './delegation-limits.mjs'; // 위임 상한 표 — 이어받기 인원·반응 라운드 상한(데스크톱 회의실 6명·4라운드, 메신저 회의방 3명·2라운드)

const file = (wsId) => join(paths(wsId).chats, 'room-main.json');
// sync가 chats/room-main.json을 쓸 때 쓰는 락 키(thread:ws:room-main)와 동일하게 맞춘다 —
// 동기화 풀과 로컬 회의 쓰기가 같은 파일을 경쟁할 때 상호배제되도록(락 키가 다르면 배제 실패).
const rkey = (wsId) => `thread:${wsId}:room-main`;
// 프로세스 간 잠금 포함 — 동기화(sync.mjs guarded)가 같은 `<room-main.json>.lockd`를 잡는다. 회의 보관·이름 편집도 이 방 파일의 잠금 하나로 직렬화한다(thread.mjs와 같은 방식).
const lockRoom = (wsId, fn) => withLock(rkey(wsId), fn, { file: file(wsId) });
// 회의 아카이브 접두사 — 크루 slug는 [a-z0-9-]라 '_'를 못 쓰므로, 크루 세션 아카이브와 절대 겹치지 않는다
const MEETING_RE = /^_room-\d+\.json$/;

/** 회의 작업 폴더 — 크루 고정 폴더(.workroots.json pins)와 **같은 저장소·검증·API**를 쓴다(유건 지시 2026-09-02:
    회의실도 크루 채팅과 같은 컴포넌트·계약). 키 '@room'은 크루 슬러그([a-z0-9-])와 절대 겹치지 않는다(입력 초안
    키 '@room'과 같은 이름공간 규약). 회의 단위 저장(room-main.json 필드)을 택하지 않은 이유: 방 파일은 기기 간
    동기화되는데 경로는 기기 고유값이라, 맥에서 고른 폴더가 윈도우에서 "지금 일할 곳"으로 뜬다 — pins는 그 이유로
    이미 동기화에서 빠져 있다(sync.mjs EXCLUDE). 고정은 크루 핀처럼 사장이 풀기 전까지 유지된다(회의 마치기로
    풀리지 않는다 — 회의마다 다시 고르게 하는 것이 2026-07-31 신고의 재연). 회의록에는 그 폴더를 남긴다. */
export const ROOM_FOLDER_SLUG = '@room';
const oneLine = (p) => String(p ?? '').replace(/[\r\n]+/g, ' '); // 개행 든 경로가 가짜 지시줄이 되지 않게(chat.mjs와 동일)
/** 이 턴의 회의 폴더 — **한 번만 재서** 발언자 전원이 같은 스냅샷을 본다(도중에 풀어도 이 턴은 일관).
    stale = 고정은 있는데 지금 검증을 못 넘는 경로(외장 디스크 분리·삭제·등록 해제 직후) — 조용히 빼면 사장은 크루가
    그 폴더에서 일한 줄 안다. 호출부가 방에 알린다.
    pin은 **원문 그대로**(개행 미접기) — chat 옵션으로 넘어가 activeFolders가 등록 폴더와 대조하는 값이라 접으면 개행 든
    폴더가 매치 실패로 조용히 빠진다. 사람·프롬프트에 보이는 자리(folderLine·회의록·시스템 줄)가 각자 oneLine으로 접는다
    (2R 검수 LOW-A — 새 소비처를 만들 때 이 규약을 지켜라). */
export async function roomFolder(wsId) {
  const raw = oneLine((await loadPins(wsId))[ROOM_FOLDER_SLUG]);
  const pin = raw ? await activePin(wsId, ROOM_FOLDER_SLUG) : '';
  return { pin, stale: raw && !pin ? raw : '' };
}

export async function loadRoom(wsId) {
  // 회의 대화는 유실이 치명적 — 손상을 조용히 빈 방으로 리셋하지 않고 throw로 드러낸다(readJson).
  const room = await readJson(file(wsId), { messages: [] });
  // 파일이 아예 없을 때만(= 손상 격리 직후) 손상본에서 건져 **화면에만** 되돌린다 — 손상 후 다음
  // 로드부터 영구히 "빈 회의실"이 되던 유실 경로(신고 2026-07-25)의 복구.
  // 파일이 있으면(회의 마치기로 비운 정상 상태 포함) 건드리지 않는다 — 유령 부활 차단(검수 CRITICAL-1).
  // 파일 쓰기는 하지 않는다 — 동기화 self-heal이 원격 완전본으로 되살릴 기회를 남긴다(검수 CRITICAL-2).
  if (!room.messages?.length) {
    const s = await salvageFromCorrupt(file(wsId), 'messages').catch(() => null);
    if (s) return { ...room, messages: s.items, salvagedFrom: s.from };
  }
  return room;
}

async function saveRoom(wsId, room) {
  await writeJsonAtomic(file(wsId), room);
}

/** (2026-12-08부터 회의 턴·라우트가 쓰지 않는다 — 스위치를 없앴다. 옛 방 파일·동기화 병합의 읽기 호환으로만 남긴다.)
    회의실 위임 제한 스위치 — true = 켜짐(기본: 이어받기 3명·반응 2라운드·크루 간 위임 2회), false = 사용자가 이 회의에서 푼 상태.
    회의실 파일(room-main.json) 안의 한 필드(delegationLimit)로 둔다 — 회의마다 따로: 마치기·새 회의는 켜짐으로 시작하고(resetDelegationLimit),
    보관 회의를 열면 그 회의가 가졌던 값이 돌아온다(보관본이 방 파일 통째라 필드를 들고 간다). 동기화는 크루 스레드와 같은 병합(thread.mjs setDelegationLimit 주석).
    진행 중 턴이 있어도 쓸 수 있다 — 진행 중인 턴은 시작 시점의 값으로 끝까지 가고, 다음 턴부터 새 값이다. */
export async function setRoomDelegationLimit(wsId, on) {
  return lockRoom(wsId, async () => {
    const room = await loadRoom(wsId);
    const want = on !== false;
    if (want === !isRelaxedStored(room)) return { limit: want }; // 이미 그 상태면 쓰지 않는다
    room.delegationLimit = want; // 다시 켤 때도 명시적 true(thread.mjs와 같은 이유)
    await saveRoom(wsId, room);
    return { limit: want };
  });
}

/** 지난 회의 목록 — "회의 마치기"로 적재된 방들(최신순). 회의실 좌측 레일의 원천. */
export async function listArchivedMeetings(wsId) {
  const dir = join(paths(wsId).chats, '.archive');
  let names = [];
  try {
    names = (await readdir(dir)).filter((n) => MEETING_RE.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    try {
      const r = JSON.parse(await readFile(join(dir, n), 'utf8'));
      const first = (r.messages ?? []).find((m) => m.who === 'user');
      out.push({
        id: n,
        ts: Number(n.match(/^_room-(\d+)\.json$/)[1]),
        count: r.messages?.length ?? 0,
        title: r.title ?? null,  // 사장이 붙인 회의명(있으면 레일에서 topic 대신 표시) — 채팅 세션과 동일 규약
        pinned: r.pinned === true, // 고정 회의 — 레일 상단에 최근순으로 묶인다
        open: r.open === true,     // 진행 중 — '새 회의'로 넘긴 회의(회의록 없음). 전환 대상이라 레일 최상단
        topic: String(first?.text ?? '').replace(/@\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 42),
      });
    } catch { /* 깨진 보관본은 건너뛴다 */ }
  }
  // 진행 중 먼저(전환 대상), 그다음 고정, 그 안에서 최근순 — 뒤 두 단은 채팅 세션 레일과 동일 정렬
  return out.sort((a, b) => (b.open ? 1 : 0) - (a.open ? 1 : 0) || (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.ts - a.ts);
}

export async function readArchivedMeeting(wsId, id) {
  if (!MEETING_RE.test(id)) throw new Error('잘못된 회의 id');
  return JSON.parse(await readFile(join(paths(wsId).chats, '.archive', id), 'utf8'));
}

/** 회의명 편집 — 보관 회의 파일에 title 기록(레일 표시는 title 우선, 없으면 topic). 채팅 renameSession과 동일 계약. */
export async function renameMeeting(wsId, id, title) {
  if (!MEETING_RE.test(id)) throw new Error('잘못된 회의 id');
  return lockRoom(wsId, async () => {
    const f = join(paths(wsId).chats, '.archive', id);
    const r = JSON.parse(await readFile(f, 'utf8'));
    const clean = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (clean) r.title = clean; else delete r.title;
    await writeJsonAtomic(f, r);
    return { id, title: r.title ?? null };
  });
}

/** 회의 고정/해제 — 보관 회의 파일에 pinned 기록. 채팅 setPinned와 동일 계약. */
export async function setMeetingPinned(wsId, id, pinned) {
  if (!MEETING_RE.test(id)) throw new Error('잘못된 회의 id');
  return lockRoom(wsId, async () => {
    const f = join(paths(wsId).chats, '.archive', id);
    const r = JSON.parse(await readFile(f, 'utf8'));
    if (pinned) r.pinned = true; else delete r.pinned;
    await writeJsonAtomic(f, r);
    return { id, pinned: r.pinned === true };
  });
}

/** 진행 중 턴 게이트 — 새 회의·전환·마치기는 크루가 발언하는 동안 거절한다(409 ROOM_BUSY). 세 동작 모두
    sid를 올려 도는 턴의 발언을 무효화하므로(pushRoomMsg sid 불일치 → 버림, 개인 스레드 기록도 건너뜀),
    화면 잠금(busy||serverBusy)만으론 8초 폴링 창의 다른 탭·API 직행이 그 발언을 유실시킨다(#391 MEDIUM-2는
    UI 잠금까지). 판정은 getRoomTurn의 2분 신선 창 하나 — 크래시 잔재 마커는 길어야 2분 뒤 풀린다. */
async function assertRoomIdle(wsId) {
  if (!await getRoomTurn(wsId)) return;
  const e = new Error('발언이 진행 중입니다 — 끝난 뒤 다시 시도해 주세요.'); // 라우트는 apiError('room_busy')로 표시 언어 본문을 다시 그린다
  e.code = 'ROOM_BUSY';
  throw e;
}

/** 보관본 쓰기 — 마치기(open 없음)와 진행 중 보관(open:true)이 같은 파일 규약(.archive/_room-<ts>.json)을 쓴다.
    같은 ms의 연속 보관은 ts를 1씩 올려 피한다 — 이름이 겹치면 앞 회의를 덮어써 유실이다. 반환: 파일명.
    알려진 한계: 회피는 **한 기기 안에서만** 성립한다 — 두 기기가 같은 ms에 보관하면 같은 이름이 클라우드에서
    LWW로 겹친다(종전 endMeeting은 회피 자체가 없었으므로 순개선, 확률은 낮다 — 분리 검수 LOW-3).
    now — 시각 주입(export: 회귀 테스트용 — 충돌 회피를 결정적으로 재현). 제품 경로는 인자 없이 부른다. */
const fileExists = (f) => access(f).then(() => true, () => false);
export async function archiveRoomFile(wsId, room, { open = false, now = Date.now() } = {}) {
  const dir = join(paths(wsId).chats, '.archive');
  let ts = now;
  while (await fileExists(join(dir, `_room-${ts}.json`))) ts += 1;
  await writeJsonAtomic(join(dir, `_room-${ts}.json`), open ? { ...room, open: true } : room);
  return `_room-${ts}.json`;
}

/** 회의 마치기 — 회의록을 일지(vault/journal)로 남겨 회사 기억으로 적재하고, 방은 보관 후 비운다(회의 1건 = 적재 1건). */
export async function endMeeting(wsId) {
  return lockRoom(wsId, () => endMeetingLocked(wsId));
}
async function endMeetingLocked(wsId) {
  await assertRoomIdle(wsId);
  const room = await loadRoom(wsId);
  if (!room.messages?.length) return { archived: false };
  const agents = await listAgents(wsId);
  const nameOf = (slug) => agents.find((x) => x.slug === slug)?.name ?? slug;
  const p = paths(wsId);
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const hm = now.toTimeString().slice(0, 5).replace(':', '');
  const topic = String(room.messages[0]?.text ?? '').replace(/@\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || '안건 미기재';
  // 시스템 줄(참조·루프·폴더 안내)은 참석자가 아니다 — 'system'이 참석자로 찍히던 기존 결함(분리 검수 LOW-1).
  const attendees = [...new Set(room.messages.filter((m) => m.who !== 'user' && m.who !== 'system').map((m) => nameOf(m.who)))];
  // 작업 폴더 — 이 회의의 턴이 **실제로 쓴** 폴더(사장 발언의 workFolder 각인). 마치기 시점의 고정 값이 아니다:
  // 폴더 없이 다 하고 직전에 고정했거나 못 찾은 폴더면 적지 않는다(분리 검수 MEDIUM-2). 도중에 바꿨으면 전부.
  const used = [...new Set(room.messages.filter((m) => m.who === 'user' && m.workFolder).map((m) => oneLine(m.workFolder)))];
  const md = `# ${day} 회의록 — ${topic}

참석: ${USER}${attendees.length ? `, ${attendees.join(', ')}` : ''}${used.length ? `\n작업 폴더: ${used.join(', ')}` : ''}

${room.messages.map((m) => `**${m.who === 'user' ? USER : nameOf(m.who)}**: ${String(m.text).trim()}${m.attachments?.length ? `\n> 첨부: ${m.attachments.map((a) => 'vault/' + a.rel).join(', ')}` : ''}${m.artifacts?.length ? `\n> 산출물: ${m.artifacts.map((a) => 'vault/' + a).join(', ')}` : ''}`).join('\n\n')}
`;
  // 같은 분 안에 두 번 마치면(다시 열기→마치기, 짧은 회의 연속) HHMM 이름이 같아 앞 회의록이 **덮였다**(격리 실측
  // 2026-09-02: DELETE 2회가 같은 journal/…-1953.md를 반환, 파일엔 뒤 회의만). 회의록은 vault/journal 일지 = 회사 기억이라
  // 유실이 곧 기억 유실. 주제 노트(saveNote create)·옵시디언 임포트(reserve)와 같은 접미 규칙(-2, -3)으로 빈 이름을 잡되,
  // 판정은 exists 검사가 아니라 배타 생성(wx — 이름 기준 원자 연산, 심링크 선점도 EEXIST)으로 한다: 동기화 풀이 먼저
  // 내려놓은 같은 이름을 **여기서** 덮지 않는다(반대 방향 — pull이 방금 쓴 회의록을 덮는 경로 — 는 sync.mjs의 기존
  // 동작으로 이 변경 범위 밖). 최종 이름에 직접 쓰므로 tmp→rename 원자성은 없다(종전과 동급 — 배타 생성은 최종
  // 이름에 걸려야 성립해 writeFileAtomic으로 대체 불가). 초 단위 시각으로 바꾸지 않는 이유: 같은 초 재발 가능 +
  // 일지 파일명 규약(HHMM)과 어긋난다.
  await mkdir(p.journal, { recursive: true });
  const stem = `${day}-회의록-${hm}`;
  let journalName = `${stem}.md`;
  for (let n = 2; ; n += 1) {
    try { await writeFile(join(p.journal, journalName), md, { flag: 'wx' }); break; }
    catch (e) {
      // EEXIST 외(EACCES·ENOSPC 등)는 그대로 던진다 — 삼키면 무한 루프이고, 회의실 락(withLock 체인)이 영원히 settle
      // 되지 않아 그 회사의 마치기·다시 열기·회의 턴이 프로세스 수명 내내 멈춘다(분리 검수가 EACCES로 실증).
      if (e?.code !== 'EEXIST') throw e;
      // 상한 — 어떤 결함(접미 미증가 등)이든 매달리지 않고 예외로 끝나게. 같은 분에 회의록 999개는 사용이 아니다.
      if (n > 999) throw new Error(`회의록 이름을 잡지 못했습니다 — journal/에 ${stem} 계열이 999개 이상`);
      journalName = `${stem}-${n}.md`;
    }
  }
  await updateIndex(wsId).catch(() => {});
  await archiveRoomFile(wsId, room);
  // sid 증가 — 진행 중이던 runRoomTurn의 잔여 발언이 빈 방에 유령으로 남지 않도록 무효화한다
  // resetAt — 크루 채팅의 '새 대화'와 같은 tombstone(검수 MEDIUM-2: 회의실도 isThread라 같은
  // union 병합을 타는데 각인이 없어, '회의 마치기'가 동기화로 되살아났다 — 실측 재현).
  // 산식은 src/reset-stamp.mjs(벽시계 미사용 — 시계 앞선 기기가 남의 메시지를 자르는 것 방지).
  await saveRoom(wsId, { messages: [], ...resetStamp(room), ...resetDelegationLimit(), sid: (room.sid ?? 0) + 1 });
  return { archived: true, journal: `journal/${journalName}` };
}

/** 새 회의 — 지금 회의를 **마치지 않고**(회의록 없음) '진행 중'으로 보관한 뒤 방을 비운다(유건 요청 2026-09-02:
    "기존 회의와 별개로 새 회의를 추가"). 마치기와의 차이는 회의록 한 줄뿐 — 보관본에 open:true 표식을 남겨
    레일이 '진행 중'으로 구분하고, 전환(reopenMeeting)으로 되돌린다. 비움 각인(resetStamp)·sid 증가는
    endMeeting과 같은 계약이라 **이 경로는** 동기화 병합(mergeThread)에 새 의미가 없다(전환 경로의 각인은
    reopenMeeting 참조 — 거기는 새 규칙이 있다). 빈 방이면 아무것도 안 한다. */
export async function parkMeeting(wsId) {
  return lockRoom(wsId, async () => {
    await assertRoomIdle(wsId);
    const room = await loadRoom(wsId);
    if (!room.messages?.length) return { parked: false };
    await archiveRoomFile(wsId, room, { open: true });
    await saveRoom(wsId, { messages: [], ...resetStamp(room), ...resetDelegationLimit(), sid: (room.sid ?? 0) + 1 });
    return { parked: true };
  });
}

/** 회의 열기·전환 — 보관된 회의를 현재 방으로 되돌려 이어서 대화한다(실사용 요청 2026-07-26). 마친 회의든
    진행 중 보관본이든 같은 원시다(레일에서 어느 회의를 눌러도 같은 동작).

    설계 결정 3가지:
    1. **현재 방이 비어 있지 않으면 진행 중으로 자동 보관한다**(회의록 없음). 종전엔 409로 거절하고 "먼저
       마치기"를 안내했는데, 그 근거는 "자동으로 마치면 사장이 의도하지 않은 일지 적재가 생긴다"였다 —
       진행 중 보관은 일지를 남기지 않으므로 그 우려가 없고, 새 회의 분기(2026-09-02)의 '전환'과 경로가 하나가 된다.
    2. **보관본을 먼저 읽고(검증), 현재 방을 보관하고, 방을 쓰고, 그다음 보관본을 지운다.** 순서를 뒤집으면
       쓰기 실패 시 회의가 증발한다. 이 순서면 최악이 "레일에 중복 표시"(눈에 보이고 복구 가능) — 오차를
       비파괴 방향으로 낸다.
    3. **sid를 올린다.** 빈 방에서 돌던 잔여 턴의 발언이 되살린 회의에 유령으로 끼어들지 않게
       (endMeeting과 같은 이유). 발언이 도는 중이면 게이트(assertRoomIdle)가 먼저 거절한다.
    4. **자르는 지점(cutTs)을 현재 방에서 물려받는다.** 되살림 각인(resumedAt)만 남기면 mergeThread가 자르기를
       통째로 끄는데, 상대 기기가 아직 든 전환 직전 방 사본(= 방금 보관한 회의)이 union으로 되살아나 새 회의에
       섞인다(분리 검수 HIGH-1 재현: 2건 → 4건). mergeThread는 되살림이 최신일 때 되살린 쪽은 지키고 상대 쪽만
       이 cutTs로 자른다(src/sync.mjs). 산식은 resetStamp와 같다(보관한 회의의 마지막 ts+1, 직전 값 후퇴 금지) —
       빈 방에서 열 때도 직전 비움의 cutTs가 이어져, 마치기가 아직 원격에 안 간 창에서도 옛 회의가 안 돌아온다.

    알려진 한계: 마칠 때 남긴 일지(회의록)는 그대로 둔다. 다시 마치면 회의록이 하나 더 쌓인다(같은 분이면
    -2 접미 — endMeetingLocked) — 일지는 append-only 기록이라 "두 번 마쳤다"는 사실 자체가 맞고, 지우는 건
    기억 유실이라 안 한다.
    두 기기가 8초 동기화 창 안에서 동시에 전환하면 나중 각인이 이겨 먼저 전환한 쪽의 회의가 방에서 밀리고
    그 보관본은 이미 지워진 뒤라 회의록 없이 사라질 수 있다(크루 이어가기의 같은 창과 동급 — 미해결, 표기). */
export async function reopenMeeting(wsId, id) {
  return lockRoom(wsId, async () => {
    await assertRoomIdle(wsId);
    const archived = await readArchivedMeeting(wsId, id); // 없으면 여기서 throw — 방을 건드리기 전이다
    if (!archived?.messages?.length) throw new Error('비어 있는 보관 회의는 열 수 없습니다.');
    const cur = await loadRoom(wsId);
    const parked = !!cur.messages?.length;
    if (parked) await archiveRoomFile(wsId, cur, { open: true }); // 지금 회의는 진행 중으로 — 회의록 없음(결정 1)
    // 되살림 각인 — 없으면 endMeeting·parkMeeting이 남긴 **원격 tombstone**이 이겨 되살린 회의가 다음 병합에서
    // 통째로 잘린다(분리 검수 2R HIGH-1 재현: 2건 → 0건). 곧바로 보관본을 지우므로 그 회의는 회의록 md 말고
    // 어디에도 남지 않는다. 크루의 resumeSession과 같은 대칭 계약.
    delete archived.resetAt;
    delete archived.cutTs; // 보관본의 옛 자르기 지점 정리 — thread.mjs resumeSession과 같은 이유(방어적 — 게이트가 먼저 걸려 현재 무행동)
    delete archived.open;  // 진행 중 표식은 보관본의 것 — 현재 방으로 오면 의미가 없다(다시 보관될 때 새로 판정)
    // cutTs = 현재 방 기준(결정 4) — 보관본의 옛 값이 아니라 지금 보관한 회의를 자르는 지점
    await saveRoom(wsId, { ...archived, resumedAt: resumeStamp(cur), cutTs: resetStamp(cur).cutTs, sid: (cur.sid ?? 0) + 1 });
    await rm(join(paths(wsId).chats, '.archive', id), { force: true }).catch(() => {}); // 실패해도 유실 아님(중복 표시)
    return { reopened: true, parked, messages: archived.messages.length };
  });
}

/** 사장 발언 1건 → 멘션된 크루가 순서대로 응답(상한 없음 — 부른 만큼 턴 비용, 인원·순서는 방의 안내 줄로 표기). 멘션 없으면 첫 크루. */
// 락 안에서 방을 읽어 sid가 맞을 때만 메시지 추가. sid 불일치(회의 마침)면 false — 발언을 버린다.
async function pushRoomMsg(wsId, msg, expectSid) {
  return lockRoom(wsId, async () => {
    const room = await loadRoom(wsId);
    if (expectSid !== undefined && (room.sid ?? 0) !== expectSid) return false;
    room.messages.push(msg);
    await saveRoom(wsId, room);
    return true;
  });
}

/** 연쇄 상한(켜짐) — delegate·crewmail과 같은 표(delegation-limits.mjs)에서 나온다. 회의실 릴레이도 같은 규칙을 따른다. */
export const HOP_MAX = DELEGATION_LIMITS.on.relay - 1; // 켜짐 이어받기 3명 = 앞사람 + HOP_MAX단. 풀린 방의 값은 delegation-limits 표(parseRoomDirectives의 relayMax)

// 멘션의 @ 앞 경계 — **배제**로 정의한다. 걸러야 할 건 이메일 로컬파트뿐인데(lean8kim@gmail.com),
// 허용 문자를 나열하면 따옴표·꺾쇠·콜론 뒤의 정상 멘션("@비스트"님 · <@비스트> · 담당:@비스트)이
// 통째로 빠지고, 그 경우 unknown도 안 서서 **엉뚱한 크루가 답한다**(2R 검수에서 실측된 과교정).
// 룩비하인드는 폭이 0이라 '@a,@b'처럼 붙어 있어도 다음 매치가 앞 문자를 다시 쓴다.
const NOT_EMAIL = '(?<![A-Za-z0-9_.+\\-])';

/** 회의실 라우팅 지시 파서 — 사장이 **방을 떠나지 않고** to·cc·hop·loop를 건다
    (유건 지시 2026-07-28: "회의실이 아니라 그룹채팅 개념. 이 공간을 벗어나지 않고 멘션을 통해서
    to/cc/hop/loop 기능으로 업무가 가능해야 한다").
    의미는 크루 쪽지(crewmail)와 **같은 것**을 쓴다 — 사장이 익힐 규칙이 한 벌이어야 한다.

      @이름              to   이번 턴에 방에서 답한다
      @전체 / @all       to   전 크루
      @A > @B            hop  A가 답한 뒤 그 답을 물고 B가 잇는다(최대 HOP_MAX단)
      cc @이름           cc   방에선 말하지 않고 참조 사본만 받는다(다음 자기 턴에 읽음 — 쪽지 cc와 동일)
      loop 30분 @이름 …  loop 그 지시를 N분 주기 루틴으로 등록

    순수 함수(단위 테스트용). 못 알아본 멘션은 unknown으로 돌려준다 — 조용히 무시하면
    사장은 지시가 먹은 줄 안다(무증상 실패가 가장 비싸다). */
export function parseRoomDirectives(text, agents = [], { relayMax = DELEGATION_LIMITS.on.relay } = {}) { // relayMax = 이어받기 최대 인원(위임 제한 표 — 풀린 방은 6)
  const norm = (s) => String(s ?? '').normalize('NFC').toLowerCase().trim(); // 한글 NFC/NFD 방어
  const index = new Map();
  for (const a of agents) { index.set(norm(a.slug), a); index.set(norm(a.name), a); }
  // 멘션에 붙는 부호는 이름의 일부가 아니다. 닫는 따옴표·괄호에서 **자른다** — 후행 제거만으로는
  // `"@비스트"님`처럼 부호 뒤에 조사가 붙은 형태(`비스트"님`)를 못 푼다. 크루 이름엔 이 부호가 없다.
  const clean = (tok) => String(tok)
    .replace(/^@/, '')
    .split(/["'“”‘’<>()[\]{}「」『』]/)[0]
    .replace(/[.,!?:;·]+$/, '');

  // 멘션이 **아닌** @ — 크루 이름엔 점·슬래시·역슬래시가 없다. 이메일 도메인(gmail.com)과
  // 스코프 패키지(types/node)를 여기서 버린다. unknown에도 넣지 않는다 — 사장이 오타 낸 게
  // 아니라 애초에 멘션이 아니었으므로, 안내를 띄우면 그게 잡음이다(분리 검수 HIGH-1).
  const notAMention = (c) => /[./\\]/.test(c);

  const unknown = [];
  /** 토큰을 크루로 풀어 into에 담는다. 반환: 'all' | 'ok' | 'unknown' | 'skip' */
  const take = (tok, into) => {
    // **원문 먼저, 자른 것은 그다음.** 크루 이름은 사장이 자유 입력이라 괄호·따옴표가 들어갈 수
    // 있고(노바(백엔드) · O'Brien), 회의실 멘션 드롭다운은 slug가 아니라 그 **이름을 넣는다**.
    // 자른 값만 조회하면 앱이 제안한 이름을 앱이 "명단에 없다"고 답한다(4R 검수 실측).
    const raw = String(tok).replace(/^@/, '');
    const c = clean(tok);
    if (/^(all|전체)$/i.test(c)) return 'all';
    if (notAMention(raw)) return 'skip';
    const a = index.get(norm(raw)) ?? index.get(norm(c));
    if (!a) { if (!unknown.includes(c)) unknown.push(c); return 'unknown'; }
    if (!into.some((x) => x.slug === a.slug)) into.push(a);
    return 'ok';
  };

  // 코드블록은 파싱 전에 걷어낸다 — 붙여넣은 코드의 @Override·@media가 멘션으로 읽히면,
  // 안내가 끼어들거나(잡음) 유효 멘션이 없을 때 아무도 답하지 않는다(무응답 회귀).
  let rest = String(text ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');

  // ① loop — **문두에서만** 잡는다. 문장 중간의 "반복"은 그냥 낱말이지 지시가 아니다.
  let loop = null;
  // 경계는 \b가 아니라 전방탐색이다 — 한글(분·시간)은 \w가 아니라서 \b가 성립하지 않고,
  // 그러면 단위 그룹이 통째로 버려져 "2시간"이 2분이 된다(실측 후 수정). 긴 단위를 먼저 시도한다.
  const loopM = rest.match(/^\s*(?:loop|루프|반복)\s+(\d+)\s*(분|시간|mins|min|hrs|hr|m|h)?(?=[\s@]|$)\s*/i);
  if (loopM) {
    const n = Number(loopM[1]);
    const isHour = /^(시간|h|hr|hrs)$/i.test(loopM[2] ?? '');
    loop = { everyMinutes: isHour ? n * 60 : n };
    rest = rest.slice(loopM[0].length);
  }

  // ② cc — 'cc @a @b' / '참조 @a, @b'. 먼저 걷어내야 아래 to 수집에 섞이지 않는다.
  const cc = [];
  let ccAll = false; // 'cc @전체' — 호출부가 전 크루로 펼친다(상한은 거기서)
  rest = rest.replace(/(?:^|\s)(?:cc|참조)[:\s]+((?:@\S+[\s,]*)+)/gi, (_m, group) => {
    for (const tok of group.match(/@\S+/g) ?? []) {
      // 'all'을 버리면 "cc @전체 공유"가 통째로 사라지고, unknown도 안 서서 중단 게이트에도
      // 안 걸려 **첫 크루 한 명이 답해버린다**(분리 검수 MEDIUM-1 — 무증상 오배정).
      if (take(tok, cc) === 'all') ccAll = true;
    }
    return ' ';
  });

  // ③ hop — '@A > @B > @C'. 체인은 하나만 인정한다(여러 갈래 릴레이는 방에서 읽히지 않는다).
  const relay = [];
  rest = rest.replace(new RegExp(`${NOT_EMAIL}@[^\\s@]+(?:\\s*(?:>|→|->)\\s*@[^\\s@]+)+`, 'g'), (m) => {
    if (relay.length) return ' '; // 두 번째 체인은 무시 — 아래 unknown이 아니라 의도적 단순화
    for (const tok of m.match(/@[^\s@]+/g) ?? []) take(tok, relay);
    return ' ';
  });

  // ④ 남은 멘션 = to.
  const to = [];
  let allCall = false;
  for (const m of rest.matchAll(new RegExp(`${NOT_EMAIL}@([^\\s@]+)`, 'g'))) {
    if (take(m[1], to) === 'all') allCall = true;
  }

  // relayDropped — 연쇄 상한에 걸려 잘린 뒷사람들. 호출부가 이름으로 밝힌다(cc의 '제외' 안내와 같은 규칙 —
  // 조용히 자르면 "부른 크루 모두 발언" 안내와 모순된다, 분리 검수 LOW-1).
  return { loop, cc, ccAll, relay: relay.slice(0, relayMax), relayDropped: relay.slice(relayMax), to, allCall, unknown };
}

/** 회의실 턴 진행 마커 — 크루 채팅의 상태 파일 계약(turn-status.mjs)을 슬러그 'room-main'으로 그대로 쓴다.
    없으면 회의실 화면의 '회의 중' 표시가 **자기 탭의 POST 대기**뿐이라, 안건을 올리고 다른 페이지에 갔다
    돌아오면 서버에서 턴이 돌고 있어도 화면은 멈춘 것처럼 보였다(유건 실사용 제보 2026-09-02).
    부수 효과: 상주 재배포 IDLE 게이트(chats/*.status.json)에 회의실 턴도 잡힌다. */
export const ROOM_TURN_SLUG = 'room-main'; // 크루 slug 예약어(slug.mjs RESERVED_SLUG_RE) 안 — 영입·반입 문이 같은 이름의 크루를 거절한다
// 같은 방의 동시 턴(탭 2개·API 직접 호출)은 마커 하나를 공유한다 — 먼저 끝난 턴이 지우면 뒤 턴이 도는 동안
// 다음 하트비트(≤30초)까지 표시가 꺼진다(분리 검수 MEDIUM-1, 1/100 축소 모형 실측). 프로세스 내 참조
// 카운트로 마지막 턴만 지운다. 크로스 프로세스 동시 턴은 남지만 ≤30초 자가 치유.
const ROOM_TURNS = new Map(); // wsId → 진행 중 턴 수
// wsId → 마지막 마커 detail('발언자|다음…'). 하트비트는 파일을 **다시 읽지 않고** 이 값을 쓴다 — 읽고 나서 쓰는
// 구조는 그 사이에 끼어든 인계·다른 쓰기를 되돌리고(#393 검수 LOW-1: 1ms 주기 2% 부활), 윈도우에서는 비원자
// 쓰기와 겹친 읽기가 빈 값을 돌려줘 발언자를 지웠다(CI windows-latest 실사고 2026-09-02). 발언자 갱신은 반드시
// 래퍼가 넘겨주는 mark()로 — 파일 직접 쓰기는 다음 하트비트가 덮는다.
const ROOM_MARK = new Map();
/** heartbeatMs — 턴이 도는 동안 마커 ts를 주기 갱신한다. 크루 상태 파일은 스트리밍·도구 이벤트마다 갱신되지만
    'memory'처럼 이벤트가 없는 단계가 2분을 넘기면 마커가 낡아 **턴이 살아 있는데 표시가 꺼진다**
    (격리 실측 2026-09-02: memory 단계 99초 무갱신). 하트비트는 프로세스가 살아 있음 자체의 신호라 단계와
    무관하고, 프로세스가 죽으면 멈춰 2분 뒤 만료된다(고아 방어). unref — 프로세스 종료를 잡지 않는다. */
export async function withRoomTurnStatus(wsId, fn, { heartbeatMs = 30_000 } = {}) {
  ROOM_TURNS.set(wsId, (ROOM_TURNS.get(wsId) ?? 0) + 1);
  if (!ROOM_MARK.has(wsId)) ROOM_MARK.set(wsId, ''); // 겹친 두 번째 턴은 현재 발언자를 지우지 않는다
  // 틱은 직렬화 + alive 게이트 — 해제(finally) 직후 **진행 중이던 틱**이 마커를 되살리면 화면이 2분간
  // 거짓 '회의 중'이 된다. 하중은 `await tick`(진행 중 틱을 기다린 뒤 지움)에 있다 — 분리 검수 HIGH-1이
  // 지연 주입으로 확정 red를 실증했고, 테스트는 heartbeatMs:1 × 40회 반복으로 잠근다.
  let alive = true; let tick = Promise.resolve();
  // 마커 쓰기는 **한 체인(tick)으로 직렬화**하고 실행 시점의 메모리 값을 쓴다 — mark()와 하트비트가 따로 쓰면
  // 오래된 스냅샷을 든 쓰기가 나중에 착지해 최신 발언자를 되돌린다(1ms 주기 실측 5회 중 4회 red).
  const write = () => setTurnStatus(wsId, ROOM_TURN_SLUG, 'room', ROOM_MARK.get(wsId) ?? '');
  const mark = async (detail) => { ROOM_MARK.set(wsId, detail); tick = tick.then(write).catch(() => {}); await tick; };
  const beat = () => (alive ? write() : undefined); // 메모리 값 — 파일 읽기 없음
  await mark(ROOM_MARK.get(wsId));
  // 하트비트는 체인에 **최대 1개만** 대기 — 쓰기(fs 왕복)보다 짧은 주기에서 무한히 쌓이면 mark()가 자기 차례를
  // 영원히 기다린다(1ms 주기 테스트에서 6분 정지 실측). 운영 30초 주기엔 무관하지만 구조로 막는다.
  let queued = false;
  const hb = setInterval(() => {
    if (queued) return;
    queued = true;
    tick = tick.then(() => { queued = false; return beat(); }).catch(() => { queued = false; });
  }, heartbeatMs);
  hb.unref?.();
  try { return await fn(mark); }
  finally {
    alive = false; clearInterval(hb); await tick; // 진행 중 틱 완료 후에만 해제
    const left = (ROOM_TURNS.get(wsId) ?? 1) - 1;
    if (left > 0) ROOM_TURNS.set(wsId, left);
    else { ROOM_TURNS.delete(wsId); ROOM_MARK.delete(wsId); await clearTurnStatus(wsId, ROOM_TURN_SLUG); } // 마지막 턴만 — 성공·실패·중단 모두
  }
}
/** 회의실 턴 진행 여부(화면 복원용) = 마커가 2분 안에 갱신됐는가, 단일 판정. 하트비트(30초)가 긴 발언을
    덮으므로 발언자 상태로 이어 판정하는 폴백은 두지 않는다 — 두면 크래시로 남은 마커 + 무관한 개인 채팅
    턴이 최대 30분 거짓 '회의 중'을 만든다(분리 검수 HIGH-2: 3/10/25/29분 전 마커 전부 ACTIVE 실측). */
export async function getRoomTurn(wsId) {
  const s = await getTurnStatus(wsId, ROOM_TURN_SLUG);
  if (!s) return null;
  // detail = '발언자|다음1,다음2'. 발언 크루의 상태 파일(크루 채팅이 스트리밍하는 stage·detail·partial)은
  // **표시 보강**일 뿐 — 진행 판정은 위 마커 하나다(단일 판정 유지). 방에서도 "지금 무엇을 하며 무엇을
  // 쓰고 있는지"가 보이게(유건 2026-09-02 "보는 재미"). 발언이 끝나면 chat()이 상태 파일을 지워 partial이
  // 비고, 완성 말풍선이 정본이 된다.
  const raw = String(s.detail || '');
  // v2(동시 발언) 마커 = JSON {v:2, round, rounds, total, active[], queue[], done[], failed[]} — 발언자가 여럿이라 문자열 한 줄로는
  // 못 싣는다. 구형 '발언자|다음|인원'은 릴레이·이전 프로세스 마커 호환으로 그대로 해석한다.
  const v2 = raw.startsWith('{') ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : null;
  if (v2 && v2.v === 2) return roomTurnV2(wsId, s, v2);
  const [slug = '', rest = '', totalRaw = ''] = raw.split('|');
  const total = Number(totalRaw) || null; // 구형 마커(두 구간)는 null — 화면이 인원 표시를 생략한다
  // 출처 게이트 — 같은 크루의 다른 턴(개인 채팅·루틴·경쟁)이 같은 상태 파일을 쓰면 남의 문장이 발언으로 뜬다
  // (#393 검수 MEDIUM-2 프로브). source==='room'일 때만 채택, 미상(구형 파일)은 비채택(fail-closed).
  const cur = slug ? await getTurnStatus(wsId, slug) : null;
  const live = cur?.source === 'room' ? cur : null;
  return {
    active: true, slug: slug || null, startedAt: s.startedAt,
    queue: rest.split(',').filter(Boolean),
    stage: live?.stage ?? null, detail: live?.detail ?? '', partial: live?.partial ?? '',
    ...(live ? roomTraceGlance(wsId, slug, live.traceId) : {}),
    total, // 발언 인원(마커 세 번째 구간) — done = total − 남은 큐 − 발언 중 1
  };
}

/** 발언 카드의 작업 과정 한눈 보기 — 회의실 턴(source 'room')의 기록에서 최근 6단계 제목만(입력 120자·결과 없음). 발언자 8명 × 약 1KB.
    펼치면 화면이 /trace로 전체를 받는다. 출처가 회의실이 아닌 기록(같은 크루의 1:1·루틴)은 싣지 않는다 — 남의 단계가 발언 카드에 섞이지 않게. */
export function roomTraceGlance(wsId, slug, pointer) {
  const t = pickLiveTrace(wsId, slug, { want: pointer, source: 'room' });
  if (!t || (pointer && t.id !== pointer)) return {}; // 출처는 pickLiveTrace가 거른다(source 'room')
  return { trace: { id: t.id, n: t.size, steps: t.tail(6).map((s) => ({ i: s.i, kind: s.kind, name: s.name, status: s.status, input: s.input.slice(0, 120), t: s.t, ms: s.ms, glance: true, ...(s.kind === 'think' ? { result: String(s.result ?? '').slice(0, 120) } : {}) })) } };
}

/** v2 마커 → 화면 계약. speakers[] = 발언자별 {slug, state, stage, detail, partial, thought, startedAt}. state: speaking|queued|failed(끝난 크루는 말풍선이 정본 — done은 수만).
    발언 중인 크루의 상태 파일(source==='room'만 채택 — 개인 채팅·루틴이 겹치면 남의 문장이 발언으로 뜬다)로 단계·문장·사고를 보강한다.
    slug/queue/total/done도 함께 실어 구형 소비자(진행 줄)가 그대로 돈다. */
async function roomTurnV2(wsId, s, m) {
  const active = Array.isArray(m.active) ? m.active : [];
  const queue = Array.isArray(m.queue) ? m.queue : [];
  const done = Array.isArray(m.done) ? m.done : [];
  const failed = Array.isArray(m.failed) ? m.failed : [];
  const live = await Promise.all(active.map(async (slug) => {
    const cur = await getTurnStatus(wsId, slug);
    const ok = cur?.source === 'room' ? cur : null;
    return { slug, state: 'speaking', stage: ok?.stage ?? null, detail: ok?.detail ?? '', partial: ok?.partial ?? '', thought: ok?.thought ?? '', startedAt: ok?.startedAt ?? null, ...(ok ? roomTraceGlance(wsId, slug, ok.traceId) : {}) };
  }));
  const speakers = [
    ...live,
    ...queue.map((slug) => ({ slug, state: 'queued' })),
    ...failed.map((slug) => ({ slug, state: 'failed' })),
  ];
  const first = live[0];
  return {
    active: true, v: 2, round: m.round ?? 1, rounds: m.rounds ?? 1, startedAt: s.startedAt,
    slug: first?.slug ?? null, queue, total: m.total ?? null, done: done.length,
    stage: first?.stage ?? null, detail: first?.detail ?? '', partial: first?.partial ?? '',
    speakers,
  };
}

/** 동시 발언 상한 — Claude 러너는 크루마다 CLI 프로세스를 띄우므로 무제한이면 12명 회의가 노트북을 눌러 앉힌다. env로 조정. */
export const ROOM_CONCURRENCY = Math.min(16, Math.max(1, Number(process.env.ARGO_ROOM_CONCURRENCY) || 8)); // 1~16으로 클램프 — =100이면 프로세스 100개(검수 LOW)
export async function runRoomTurn(wsId, text, attachments = [], { rounds = 2, concurrency = ROOM_CONCURRENCY } = {}) {
  return withRoomTurnStatus(wsId, async (mark) => {
    // saved — 사장 발언이 방에 저장된 **뒤** 난 오류에 표식을 단다. 라우트가 오류 바디에 싣고, 화면은 이
    // 값으로 "입력창에 되돌릴지"를 가른다: 저장됐으면 되돌리지 않는다(되돌리면 방과 입력창에 같은 안건이
    // 나란히 남아 Enter 한 번에 두 번 적립·과금 — 분리 검수 #392 HIGH-1 실측), 저장 전 실패(크루 0명 등)면
    // 되돌린다(안 그러면 폴링이 낙관 말풍선까지 지워 글이 완전히 사라진다). chat 라우트의 {error, saved} 계약과 동형.
    const state = { saved: false };
    try { return await runRoomCore(fileRoomEnv(wsId), text, attachments, state, mark, { rounds, concurrency }); }
    catch (e) { if (state.saved && e && typeof e === 'object') e.saved = true; throw e; }
  });
}

/** 데스크톱 회의실의 바깥(저장소·참여자) — 워크스페이스의 chats/room-main.json과 그 회사의 에이전트 명단. 회의 실행기(runRoomCore)는
    이 객체로만 방을 읽고 쓴다. 메신저 v2 회의방은 같은 모양의 다른 객체를 넘긴다(src/meeting-room.mjs — 저장소는 메모리, 참여자는 방의 내 에이전트·외부 봇).
    필드: wsId(위임 미러 필터), participants(), folder(), company(), begin(안건 msg) → {sid}, push(msg, sid) → bool, load() → room,
    speak(a, prompt, opts) → chat 결과, record(a, turn), overBudget() → bool, directives(cc·loop 처리 여부), mirrorDelegations(위임 미러 수집 여부),
    meeting(있으면 회의방 상한 — 아래 runRoomCore 주석). */
export function fileRoomEnv(wsId) {
  return {
    wsId,
    participants: () => listAgents(wsId),
    folder: () => roomFolder(wsId),
    company: () => loadCompany(wsId).catch(() => ({})),
    begin: (msg) => lockRoom(wsId, async () => {
      const room = await loadRoom(wsId);
      const sid = room.sid ?? 0;
      room.messages.push(msg);
      await saveRoom(wsId, room);
      return { sid };
    }),
    push: (msg, sid) => pushRoomMsg(wsId, msg, sid),
    load: () => loadRoom(wsId),
    speak: (a, prompt, opts) => chat(wsId, a.slug, prompt, null, opts),
    async record(a, turn) {
      const { appendTurn } = await import('./thread.mjs');
      await appendTurn(wsId, a.slug, { ...turn, sessionId: null, via: 'room' })
        .catch((e) => console.error(`[argo] 회의실 스레드 기록 실패(${wsId}/${a.slug}):`, e.message));
    },
    async overBudget() {
      // 예산 게이트(검수 MEDIUM-1) — chat()의 월 한도 검사는 누적 이벤트를 읽는 TOCTOU라, 동시 발언에서는 첫 웨이브 전원이 기록 전에
      // 통과해 한도를 최대 concurrency턴 초과할 수 있다. 라운드 경계마다 한 번 더 본다.
      const { budgetUsd = 0 } = await loadCompany(wsId).catch(() => ({}));
      return budgetUsd > 0 && (await monthCost(wsId).catch(() => ({ costUsd: 0 }))).costUsd >= budgetUsd;
    },
    directives: true,
    mirrorDelegations: true,
    meeting: null,
  };
}

/** 회의방 상한(메신저 v2 A+ — 2026-10-19 유건 승인 설계 "상한 설계"). env.meeting이 있을 때만 걸린다 — 데스크톱 회의실은 종전 그대로.
    rounds 2 고정(풀림 4 안 씀), 참가자 S≤5, 질문 1번당 에이전트 글 S×R≤10, 위임 0(발언 옵션은 env.speak가 정한다), cc·loop 없음. */
export const MEETING_LIMITS = Object.freeze({ speakers: LINK_LIMITS.meetingAgents, rounds: LINK_LIMITS.meetingRounds, posts: LINK_LIMITS.posts }); // 값의 정본 = 약속 v1.1 LIMITS(5·2·10)

/** 회의 실행기 — 데스크톱 회의실과 메신저 회의방이 같이 쓴다. env = fileRoomEnv(wsId) 모양(바깥), state.saved = 안건 저장 뒤 표식, mark = 진행 마커.
    env.meeting = { signal } 이면 회의방 모드: 위 MEETING_LIMITS, 풀림 무시, 취소 신호가 서면 새 발언을 시작하지 않는다(진행 중 발언은 env.speak가 끊는다).
    참여자의 kind === 'bot'(외부 봇)은 이름으로 직접 부를 때만 발언한다 — @전체·멘션 없음 폴백·반응 라운드에 끼지 않는다(봇 글이 다른 봇을 깨우지 않게). */
export async function runRoomCore(env, text, attachments = [], state = {}, mark = async () => {}, { rounds = 2, concurrency = ROOM_CONCURRENCY, noMentionAll = false } = {}) {
  const meeting = env.meeting ?? null;
  const signal = meeting?.signal ?? null;
  const all = await env.participants();
  const agents = all.filter((a) => a.kind !== 'bot'); // 에이전트(@전체·폴백·반응 라운드 대상)
  const callable = meeting ? all : agents; // 이름으로 부를 수 있는 참여자 — 봇은 회의방에서만
  if (!agents.length && !(meeting && callable.length)) throw new Error('아직 에이전트가 없습니다. 데크에서 먼저 영입해 주세요.');
  // 회의 작업 폴더 — 턴 시작에 **한 번** 재서(roomFolder) 발언자 전원이 같은 값을 받는다. 사장 발언에 그 값을
  // 각인해(workFolder) 회의록이 "이 회의가 실제로 쓴 폴더"를 적게 한다 — 마치기 시점의 고정 값은 그 회의가 쓴
  // 폴더가 아닐 수 있다(폴더 없이 다 하고 직전에 고정·사라진 폴더 — 분리 검수 MEDIUM-2 실측).
  const { pin: folder, stale: staleFolder } = await env.folder();
  // 사장 발언 추가 + 현재 세션 sid 확보(이후 발언은 이 sid가 유지될 때만 기록)
  const agendaTs = Date.now(); // 이 턴의 안건 메시지 식별 — 반응 라운드 트랜스크립트가 창 밖으로 밀려도 선두에 고정한다(검수 HIGH-2)
  // 위임 상한 — 데스크톱 회의실은 늘 크루 대화 상한(6명·4라운드·안전 정지 30턴, 2026-12-08 스위치 없앰 — 옛 방 파일의 delegationLimit은 읽지 않는다). 메신저 회의방은 종전 켜짐
  const begun = await env.begin({ who: 'user', text, ts: agendaTs, ...(attachments.length ? { attachments } : {}), ...(folder ? { workFolder: folder } : {}) });
  const sid = begun.sid;
  const relaxed = !meeting;
  state.saved = true; // 여기서부터의 실패는 "안건은 저장됨" — 화면이 입력을 되돌리지 않게(runRoomTurn 주석)

  const lim = limitsFor(relaxed, { room: true });
  const roomTree = lim.relaxed ? newTree({ kind: 'room' }) : null; // 이 회의 턴(사용자 메시지 하나)의 합계 예산 — 모든 발언자·모든 라운드가 같은 객체를 쓴다(위임 동료 턴·쪽지 배달 턴 합계 30) // 회의실 문맥 — 켜짐 3명·2라운드, 풀림 6명·4라운드(+ 발언 크루의 위임 상한은 chat이 같은 표로)
  const dir = parseRoomDirectives(text, callable, { relayMax: lim.relay });
  const { lang = 'ko' } = await env.company();
  const en = lang === 'en';
  const sys = (kind, body) => env.push({ who: 'system', kind, text: body, ts: Date.now() }, sid);
  const loadRoomNow = () => env.load();
  const aborted = () => signal?.aborted === true;
  let posts = 0; // 회의방: 이 질문에서 방에 남긴 참여자 글 수(MEETING_LIMITS.posts)
  const wsId = env.wsId; // 아래 cc·loop(데스크톱 전용)·위임 미러 필터가 쓴다

  // 못 알아본 멘션은 먼저 알린다 — 조용히 넘기면 사장은 지시가 먹은 줄 안다.
  if (dir.unknown.length) {
    await sys('unknown', en
      ? `No agent named ${dir.unknown.map((u) => `@${u}`).join(', ')}. Available: ${agents.map((a) => a.slug).join(', ')}`
      : `@${dir.unknown.join(', @')} 는 에이전트 명단에 없습니다. 가능한 이름: ${agents.map((a) => a.slug).join(', ')}`);
    // 부른 이름을 하나도 못 풀었으면 여기서 멈춘다. "멘션 없으면 첫 크루" 폴백에 걸리면
    // 사장이 지목하지도 않은 크루가 답하고, 오타는 그 답에 묻혀 안 보인다.
    if (!dir.to.length && !dir.relay.length && !dir.cc.length && !dir.allCall && !dir.loop) {
      return { replies: [], room: await loadRoomNow() };
    }
  }

  // 회의방에는 반복(루틴 등록)·참조(쪽지 = 다른 크루 턴)가 없다 — 회의방 위임 0과 같은 이유(질문 1번이 방 밖 턴을 만들지 않게). 조용히 버리지 않고 알린다.
  if (!env.directives && (dir.loop || dir.cc.length || dir.ccAll)) {
    await sys('unsupported', en
      ? 'Loops and CC are not available in this room — use them in the Argo app meeting room.'
      : '반복·참조는 이 방에서 쓸 수 없습니다 — Argo 앱의 회의실에서 써 주세요.');
    if (dir.loop) return { replies: [], room: await loadRoomNow() };
    dir.cc = []; dir.ccAll = false;
  }

  // ── loop — 주기 루틴으로 등록하고 이번 턴은 발언 없이 끝낸다(등록과 실행을 섞지 않는다).
  if (dir.loop) {
    const target = dir.relay[0] ?? dir.to[0] ?? (dir.allCall ? agents[0] : null);
    if (!target) {
      await sys('loop', en ? 'Mention the agent who should run the loop (e.g. loop 30m @slug ...).' : '루프를 돌 에이전트를 함께 멘션해 주세요 (예: 반복 30분 @슬러그 ...).');
      return { replies: [], room: await loadRoomNow() };
    }
    // 파서와 같은 패턴이어야 한다 — 어긋나면 지시문에 "반복 30분"이 남아 루틴이 자기를 또 등록하려 든다
    const prompt = text.replace(/^\s*(?:loop|루프|반복)\s+\d+\s*(?:분|시간|mins|min|hrs|hr|m|h)?(?=[\s@]|$)\s*/i, '').trim();
    try {
      const { addRoutine } = await import('./routines.mjs');
      const r = await addRoutine(wsId, {
        agentSlug: target.slug,
        title: (prompt.replace(/@\S+/g, '').trim() || (en ? 'Room loop' : '회의실 루프')).slice(0, 60),
        prompt, schedule: { type: 'interval', everyMinutes: dir.loop.everyMinutes },
        loop: { maxRuns: 20 }, // 자율 루프 기본 상한 — 회차마다 LOOP 판정으로 스스로 끝내고, 20회에서 자동 정지
      });
      await sys('loop', en
        ? `Loop registered — @${target.slug} every ${r.schedule.everyMinutes} min, up to ${r.loop?.maxRuns ?? 20} runs. Manage it in Routines.`
        : `루프 등록 — @${target.slug}, ${r.schedule.everyMinutes}분마다, 최대 ${r.loop?.maxRuns ?? 20}회. 관리는 '루틴' 화면에서.`);
    } catch (e) {
      // 간격 하한(10분) 등 검증 실패 — 사유를 방에 그대로 돌려준다
      await sys('loop', en ? `Loop not registered: ${String(e.message || e)}` : `루프 등록 실패: ${String(e.message || e)}`);
    }
    return { replies: [], room: await loadRoomNow() };
  }

  // ── cc — 방에서 말하지 않는다. 회의 발언을 참조 사본으로 우편함에 넣는다.
  //    **비용 주의**: 참조받은 크루는 조용히 읽는 게 아니라 스케줄러가 배달하며 자기 턴을 새로
  //    태운다(scheduler.mjs — 쪽지 1건 = LLM 턴 1회). "cc"라는 말이 싸 보여서 사장이 그 비용을
  //    인지하기 어렵기 때문에 crewmail의 CC_MAX를 여기에도 건다(분리 검수 MEDIUM-2).
  //    회의실 cc는 수신자마다 쪽지를 따로 만들어 crewmail 내부 상한 검사에 걸리지 않는다.
  const speaking = [...dir.to, ...dir.relay]; // 방에서 이미 말하는 크루는 참조 쪽지까지 또 태우지 않는다
  const ccTargets = dir.ccAll ? agents.filter((a) => !speaking.some((x) => x.slug === a.slug)) : dir.cc;
  if (ccTargets.length) {
    const bossName = (await userDisplayName(wsId).catch(() => null)) ?? (en ? 'the user' : '사용자'); // 쪽지 보낸 사람 칸만 이름 — 회의 대화·회의록의 화자는 '사용자' 고정(M1)
    const capped = ccTargets.slice(0, CC_MAX);
    const dropped = ccTargets.slice(CC_MAX); // 누가 빠졌는지 이름으로 밝힌다 — 숫자만으론 확인할 길이 없다
    const ok = [];
    for (const a of capped) {
      try {
        await sendCrewMail(wsId, {
          from: 'captain', fromName: bossName, fromRole: 'captain',
          to: a.slug, kind: 'cc',
          message: en ? `(Room) ${text}` : `(회의실) ${text}`,
        });
        ok.push(a);
      } catch (e) { console.warn(`[argo] 회의실 참조 전달 실패(${a.slug}):`, e.message); }
    }
    if (ok.length) {
      // 잘렸으면 반드시 말한다 — 참조가 조용히 빠지면 사장은 전달된 줄 안다
      const cut = dropped.length ? (en ? ` (not CC'd: ${dropped.map((a) => a.name).join(', ')} — CC limit ${CC_MAX})` : ` (제외: ${dropped.map((a) => a.name).join(', ')} — 참조는 ${CC_MAX}명까지)`) : '';
      await sys('cc', en
        ? `CC → ${ok.map((a) => a.name).join(', ')} — they pick this up on their own next turn.${cut}`
        : `참조 → ${ok.map((a) => a.name).join(', ')} — 각자 다음 턴에 읽습니다(방에서는 발언하지 않습니다).${cut}`);
    }
  }

  // ── 발언자 결정. relay(hop)면 그 순서 그대로, @전체면 전원, 아니면 멘션한 크루 전원(멘션 없으면 첫 크루).
  // 이름 멘션 3명 상한(.slice(0, 3))은 해제했다(유건 지시 2026-09-02 — 회의실 개선 2/6). 부른 만큼 턴 비용이
  // 곱해지는 것은 그대로라, 아래 'speakers' 안내 줄이 인원·순서를 방에 정직하게 남긴다. 릴레이 상한(HOP_MAX)은 별개.
  let speakers = dir.relay.length
    ? dir.relay
    : dir.allCall || (noMentionAll && !dir.to.length) ? agents : (dir.to.length ? dir.to : (agents[0] ? [agents[0]] : [])); // noMentionAll: 메신저 회의방(서버가 고른 참가자 전원) — 데스크톱은 종전대로 첫 크루
  const isRelay = dir.relay.length > 0;
  // 참조만 지시했으면 여기서 끝 — 참조만 돌리려던 문장에 엉뚱한 크루가 답하지 않게.
  if (!speakers.length || (ccTargets.length && !dir.to.length && !dir.relay.length && !dir.allCall)) {
    return { replies: [], room: await loadRoomNow() };
  }
  // 회의방 참가자 상한(S≤5) — 넘으면 앞 5명만, 빠진 사람은 이름으로 밝힌다(릴레이 절단 안내와 같은 규칙).
  if (meeting && speakers.length > MEETING_LIMITS.speakers) {
    const cut = speakers.slice(MEETING_LIMITS.speakers);
    speakers = speakers.slice(0, MEETING_LIMITS.speakers);
    await sys('cap', en
      ? `Up to ${MEETING_LIMITS.speakers} speak per message — not included: ${cut.map((a) => a.name).join(', ')}`
      : `한 번에 ${MEETING_LIMITS.speakers}명까지 발언합니다 — 제외: ${cut.map((a) => a.name).join(', ')}`);
  }
  // 릴레이가 연쇄 상한에 잘렸으면 누가 빠졌는지 밝힌다 — cc의 '제외' 안내와 같은 규칙(조용히 자르면 아래
  // 인원 안내가 부른 사람보다 적은 이유를 사장이 알 길이 없다).
  if (dir.relayDropped?.length) {
    const names = dir.relayDropped.map((a) => a.name).join(', ');
    // 풀린 방은 상한(6명)에 닿은 것이라 "이어서 지시하면 계속"을 안내한다(켜짐은 종전 문구 그대로)
    await sys('relay', en
      ? `Relay stops at ${lim.relay} — not included: ${names}${lim.relaxed ? ' — send the next message to continue with them.' : ''}`
      : `이어받기는 ${lim.relay}명까지 — 제외: ${names}${lim.relaxed ? ' — 이어서 지시하면 제외된 에이전트부터 계속합니다.' : ''}`);
  }
  // ── 실행 방식. 릴레이(@A > @B)는 앞사람 답을 출발점으로 삼는 계약이라 순차. 그 외 2명 이상은 **동시 발언**
  // (유건 결정 2026-09-06: 12명 순차가 15~30분 — 동시 호출 비용은 각자 답하나 동시에 답하나 같다). 동시 발언은 앞사람
  // 답을 읽고 보태던 "듣고 말하기"를 잃으므로 **반응 라운드**(rounds=2 기본)가 대신한다 — 전원이 1라운드 발언을 읽고
  // 동의·반박·보완을 동시에. 사장이 빠른 의견 수집만 원하면 rounds:1(입력창 토글).
  const isParallel = !isRelay && speakers.length > 1;
  const doRound2 = isParallel && rounds >= 2; // 반응 라운드 사용 여부(입력창 토글) — 몇 라운드까지는 아래 maxRounds(위임 제한 표)
  const maxRounds = doRound2 ? (meeting ? Math.min(lim.rounds, MEETING_LIMITS.rounds) : lim.rounds) : 1; // 켜짐 2(1라운드+반응 1), 풀림 4 — 풀림은 보탤 말이 있는 한에서만 이어진다(전원 "추가 의견 없음"이면 거기서 끝)
  // 발언 인원·순서 안내 — 2명 이상일 때만(1명은 답 자체가 곧 표시). 상한을 없앤 대가는 턴 비용이라 "몇 명이
  // 어떤 방식으로 답하는지"를 발언 시작 전에 방에서 본다(참조·릴레이 절단 안내가 있으면 그 다음 줄). 시스템 줄은
  // 크루 프롬프트 트랜스크립트에서 빠지는 기존 규약.
  if (speakers.length > 1) {
    const names = speakers.map((a) => a.name).join(', ');
    await sys('speakers', isRelay
      ? (en ? `${speakers.length} speak in turn — ${names}` : `${speakers.length}명 발언 — ${names} 순`)
      : (en
        ? `${speakers.length} speak at once — ${names}${doRound2 ? ' · then a reaction round' : ''}`
        : `${speakers.length}명 동시 발언 — ${names}${doRound2 ? ' · 이어서 반응 라운드' : ''}`));
  }

  const nameOf = (slug) => agents.find((x) => x.slug === slug)?.name ?? slug;
  // 발언자 수 × 이미지 첨부 = 크루 수만큼 이미지 토큰이 곱해진다(검수 LOW — 이미지는 턴마다 임베드).
  // 앞 3명까지만 임베드하고 이후 발언자는 경로 노트로 받는다 — 파일은 vault/files에 있으니 필요한
  // 크루는 Read로 열람 가능. 이름 멘션 상한 해제(2026-09-02) 뒤로는 @전체뿐 아니라 이름 멘션 4명째부터도
  // 이 캡이 실제로 걸린다(test/room-speakers.test.mjs가 잠근다).
  const IMG_EMBED_MAX = 3;
  const attFor = (i) => (i >= IMG_EMBED_MAX && attachments.some((x) => x.isImage)
    ? attachments.map((x) => (x.isImage ? { ...x, isImage: false } : x))
    : attachments);
  // 이 턴만의 식별자 — sid는 회의 세션이라 턴마다 같다. 같은 방에서 턴이 겹치면(탭 2개·API 직접
  // 호출) 키가 완전히 같아져 서로의 위임 이벤트를 주워 담는다(분리 검수 MEDIUM-3).
  const turnId = `${sid}-${Math.random().toString(36).slice(2, 8)}`;
  // 회의 작업 폴더를 못 찾으면 알린다(스냅샷은 턴 시작에 1회) — 시스템 줄은 크루 프롬프트에서 제외되는 기존 규약이라
  // 대화를 오염하지 않는다.
  if (staleFolder) {
    await sys('folder', en
      ? `Work folder not found on this device: ${staleFolder} — proceeding without it (each agent's own default). Unpin it or reconnect the folder.`
      : `작업 폴더를 이 기기에서 찾을 수 없습니다: ${staleFolder} — 폴더 없이 진행합니다(각자 기본 위치). 고정을 풀거나 폴더를 다시 연결해 주세요.`);
  }
  // 트랜스크립트 아래 한 줄 — 뒤 순서·릴레이 크루도 같은 폴더를 본다. 강제는 commonDirectives의 "지금 일할 폴더"가 한다.
  // oneLine — 개행 든 폴더명이 "사장:" 가짜 줄을 만든다(commonDirectives와 같은 접기, 분리 검수 MEDIUM-1 실측).
  const folderLine = folder ? `\n작업 폴더: ${oneLine(folder)} — 사용자가 이 회의에 지정한 폴더다. 파일 작업은 여기서 하고, 동료 에이전트도 같은 폴더를 본다(위임받은 동료 포함).` : '';
  const replies = [];
  // 최신 트랜스크립트 — 순차(릴레이)는 매 발언 직전, 동시 발언은 라운드 시작에 한 번(전원이 같은 대화를 본다).
  // 시스템 안내(참조·루프·오타 멘션)는 사람에게 주는 줄이라 프롬프트에서 뺀다 — 크루가 답할 대상이 아니다.
  // keep — 창 크기. 릴레이·1라운드는 20건(종전). 2라운드는 1라운드 발언 **전부**가 한 창에 들어가야 하는 계약이라 인원에서 파생하고,
  // 위임 미러(방 메시지로 쌓인다)가 창을 밀어내도 이 턴의 안건은 선두에 고정한다 — 실측(검수 HIGH-2): 22명·위임 포함 13명에서
  // 2라운드 프롬프트에 안건이 없었다.
  const transcriptNow = async ({ keep = 20, pinAgenda = false } = {}) => {
    const all = (await loadRoomNow()).messages.filter((m) => m.who !== 'system');
    let win = all.slice(-keep);
    if (pinAgenda) {
      const agenda = all.find((m) => m.who === 'user' && m.ts === agendaTs);
      if (agenda && !win.includes(agenda)) win = [agenda, ...win];
    }
    return win
    // 첨부 경로 규약은 chat.mjs 스레드 맥락과 동일 문자열 — 후속 턴에서 "아까 그 파일"이 경로로
    // 이어진다(검수 M1: 이게 없으면 1턴 첨부를 2턴 크루가 못 찾는다 — 랜덤 접두 파일명이라 탐색 불가).
    // 산출물 노트 — 앞 크루가 이 회의에서 만든 파일 경로. 없으면 릴레이(@A > @B)의 B가 A의 답변 텍스트에만 의존해
    // 경로를 받는다(분리 검수 LOW-2). 첨부 노트·회의록 `> 산출물:` 줄과 같은 vault/ 접두 규약.
    .map((m) => `${m.who === 'user' ? USER : nameOf(m.who)}: ${String(m.text).replace(/\s+/g, ' ').slice(0, 400)}${m.attachments?.length ? ` (첨부, Read로 열람: ${m.attachments.map((a) => 'vault/' + a.rel).join(', ')})` : ''}${m.artifacts?.length ? ` (산출물, Read로 열람: ${m.artifacts.map((a) => 'vault/' + a).join(', ')})` : ''}`)
    .join('\n');
  };
  const promptFor = (a, i, transcript, round) => round >= 2
    ? `지금 회의실에 있다 — 사용자와 동료 에이전트가 함께 보는 방이다. 방금 동료 ${speakers.length - 1}명과 네가 같은 안건에 동시에 답했다.

## 회의 대화 (최근 — 마지막에 ${round === 2 ? '1라운드' : `${round - 1}라운드`} 발언들이 있다)
${transcript}${folderLine}

## 지시 — 반응 라운드
동료들의 ${round === 2 ? '1라운드' : `${round - 1}라운드`} 발언을 읽고 "${a.name}"로서 **동의·반박·보완**을 말하라.
- 누구의 어떤 말에 반응하는지 이름을 들어 밝혀라(예: "미나의 둘째 안은 …").
- 이미 나온 말을 반복하지 마라. 네 전문성으로 새로 보태는 것만, 5줄 이내.
- 정말 보탤 것이 없으면 "추가 의견 없음" 한 줄만 답하라.`
    : `지금 회의실에 있다 — 사용자와 동료 에이전트가 함께 보는 방이다.

## 회의 대화 (최근)
${transcript}${folderLine}

## 지시
사용자의 마지막 발언에 "${a.name}"로서 답하라.
- **실제 작업을 요청받았으면 이 턴에서 바로 실행하라.** "~하겠다 / 라우팅하겠다 / 착수하겠다" 같은 계획·약속으로 끝내지 마라 — 사용자는 답을 지금 기다린다.
- 동료의 전문(검수·리뷰·다른 분야)이 필요하면 **말로만 "맡기겠다"고 하지 말고 delegate 도구(to=동료 slug, task=구체 지시)로 실제로 위임해** 그 동료의 결과를 받아 네 답에 통합하고, 어느 동료 작업인지 밝혀라.
- 확정 정보가 부족하면 되묻기만 하고 멈추지 말고, 합리적 가정을 명시한 뒤 그 방향으로 **실제 산출물/검토 결과까지 만들어** 답하라.
- 단순 논의·의견이면 동료가 이미 말한 건 반복 말고 네 전문성으로 간결히 보태라(이 경우엔 5줄 이내).${
      isParallel
        ? `\n- 동료 ${speakers.length - 1}명이 **같은 안건에 동시에** 답하고 있다 — 남이 다룰 만한 일반론은 짧게, 네 전문 분야의 몫에 집중하라.${doRound2 ? ' 이어지는 반응 라운드에서 서로의 답을 보고 보탤 기회가 있다.' : ''}`
        : ''
    }${
      isRelay && i > 0
        ? `\n- **이어받기(릴레이)**: 사용자가 "${speakers[i - 1].name} → ${a.name}" 순서를 지정했다. 바로 앞 ${speakers[i - 1].name}의 답을 출발점으로 삼아 네 몫을 이어서 완성하라 — 처음부터 다시 하지 말고, 앞 결과의 무엇을 받아 무엇을 더했는지 밝혀라.`
        : ''
    }${
      isRelay && i < speakers.length - 1
        ? `\n- 네 답 다음에는 ${speakers[i + 1].name}이(가) 이어받는다. 넘길 것을 분명히 남겨라.`
        : ''
    }`;

  /** 발언 한 건 — 위임 미러 수집 → chat() → 위임 결과·답변을 방에 적재 → 개인 스레드 기록. 반환 {live, reply}.
      live=false는 회의가 마쳐졌다는 뜻(남은 발언을 빈 방에 남기지 않는다). chat() 실패는 그대로 던진다(호출부가 방에 남긴다). */
  const speakOne = async (a, i, prompt, round) => {
    // 위임을 방 안에서 보이게 한다 — 지금까지 크루가 회의 중 delegate하면 그 대화는 상대 크루의
    // **개인 채팅 스레드**에만 적재되고 방엔 최종 답만 왔다. 사장 눈에는 "각자 다른 창으로 흩어졌다
    // 돌아오는" 것으로 보인다(유건 지시 2026-07-28의 핵심 불만). 텔레그램 그룹이 쓰던 위임 미러
    // (gateway.mjs delegate 이벤트)와 같은 방식을 인앱 회의실에도 건다.
    // mirrorCtx로 **이 발언의 위임만** 받는다 — 동시에 도는 다른 발언·다른 턴의 위임이 섞이지 않게.
    const mirrorCtx = { room: `${turnId}:${a.slug}:${i}:${round}` };
    const mirrored = [];
    let off = () => {};
    if (env.mirrorDelegations) {
      const { onNotify } = await import('./notify.mjs');
      off = onNotify((ev) => {
        if (ev?.type === 'delegate' && ev.wsId === wsId && ev.ctx?.room === mirrorCtx.room) mirrored.push(ev);
      });
    }
    let r;
    try {
      // 첨부는 발언 크루 전원에게 전달 — chat()이 attNote로 프롬프트에 싣고 파일은 vault/files에 이미 있다.
      // 반응 라운드는 첨부를 다시 보내지 않는다 — 1라운드 트랜스크립트에 `(첨부, Read로 열람: vault/…)` 경로가 이미 실려 있고,
      // 이미지를 또 임베드하면 이미지 토큰이 인원×2로 곱해진다(검수 MEDIUM-2 실측).
      const att = round >= 2 ? [] : attFor(i);
      r = await env.speak(a, prompt, { source: 'room', attachments: att, mirrorCtx, workFolder: folder, delegationRelaxed: lim.relaxed, delegationTree: roomTree }); // 풀린 회의는 발언 크루의 위임 도구·안내문·위임받은 동료 턴까지 같은 상한을 쓴다
    } finally {
      // emitNotify는 마이크로태스크로 핸들러를 돌린다 — 턴 종료 직후 한 틱 양보해야 마지막 위임을 놓치지 않는다
      await new Promise((res) => setTimeout(res, 0));
      off();
    }
    // 위임 결과를 **답변보다 먼저** 방에 남긴다 — 실제 일어난 순서(위임 → 그걸 반영한 답)와 같게.
    for (const ev of mirrored) {
      if (meeting && posts >= MEETING_LIMITS.posts) return { live: false, reply: r.reply }; // 회의방 글 상한
      const live = await env.push({
        who: ev.to, text: ev.reply, ts: Date.now(),
        via: { from: ev.from, fromName: ev.fromName, task: String(ev.task ?? '').slice(0, 200) },
        ...(ev.artifacts?.length ? { artifacts: ev.artifacts } : {}), // 위임받은 크루가 만든 파일도 방에서 바로 — chat.mjs delegate 이벤트가 싣는다
      }, sid);
      if (!live) return { live: false, reply: r.reply }; // 회의가 마쳐졌다
      posts += 1;
    }
    // artifacts를 **방 메시지에도** 싣는다 — 지금까지 개인 스레드(appendTurn)에만 기록돼 회의실에선 크루가 만든 파일을
    // 볼 수도 갈 수도 없었다(유건 요청 2026-09-02). 없으면 필드 자체를 안 쓴다(thread.mjs appendTurn과 같은 규약 — 스레드 비대화 방지).
    // round — 반응 라운드 발언은 화면이 "반응"으로 구분한다(1라운드는 필드 없음 — 구형 메시지와 같은 모양).
    // noAdd — 반응 라운드의 "추가 의견 없음"(프롬프트가 지정한 한 줄)은 말풍선 대신 접힌 칩으로(12명이면 같은 줄 12개 — 검수 LOW).
    const noAdd = round >= 2 && NO_ADD_RE.test(String(r.reply ?? ''));
    if (meeting && (posts >= MEETING_LIMITS.posts || aborted())) return { live: false, reply: r.reply }; // 회의방 글 상한·취소 — 남기지 않고 끝낸다
    // traceId — 이 발언의 작업 과정(turn-trace, 이 기기에만 저장). 방 줄은 동기화되지만 다른 기기엔 기록 파일이 없어 답만 보인다.
    const live = await env.push({ who: a.slug, text: r.reply, ts: Date.now(), ...(round >= 2 ? { round } : {}), ...(noAdd ? { noAdd: true } : {}), ...(r.artifacts?.length ? { artifacts: r.artifacts } : {}), ...(r.traceId ? { traceId: r.traceId } : {}) }, sid);
    if (!live) return { live: false, reply: r.reply }; // 회의가 마쳐졌다 — 남은 발언을 빈 방에 남기지 않는다
    posts += 1;
    // ponytail: 회의실 턴을 크루 개인 스레드에 기록한다 — 마지막 남은 비대칭(루틴 #157 교훈).
    // 안 하면 회의에서 시킨 일이 개인 채팅에 안 보이고 이어가기가 안 된다(유건 제보 2026-08-08).
    await env.record(a, { userMsg: prompt, reply: r.reply, handover: r.handover, artifacts: r.artifacts, traceId: r.traceId });
    replies.push({ slug: a.slug, name: a.name, reply: r.reply, ...(round >= 2 ? { round } : {}), ...(r.artifacts?.length ? { artifacts: r.artifacts } : {}) }); // 화면의 폴백 경로(room 스냅샷 부재)도 칩을 잃지 않게
    return { live: true, reply: r.reply, noAdd };
  };
  const failLine = async (a, e) => {
    // 발언 실패를 **방에 남긴다** — 오류는 POST 호출 탭에만 돌아가므로, 안건을 올리고 다른 페이지로 간
    // 사장에게는 방이 그냥 조용해져 "멈췄다"로 보였다(실사용 제보 2026-09-02 계열 — 격리 실측: 401 실패 190초
    // 뒤 방에 흔적 0). 시스템 줄(sys)은 크루 프롬프트 트랜스크립트에서 제외되는 기존 규약이라 대화를 오염하지 않는다.
    const msg = maskKeyLike(String(e?.message || e).replace(/\s+/g, ' ')).slice(0, 200); // 방 스레드는 동기화·회의록 적재 대상 — 키 모양은 가린다
    await sys('error', en ? `${a.name} could not respond: ${msg}` : `${a.name} 발언 실패: ${msg}`).catch(() => {});
  };

  if (!isParallel) {
    // ── 순차(릴레이·1명) — 종전 그대로. 마커 detail = '발언자|다음1,다음2|인원' (getRoomTurn이 해석). j가 범위 밖이면 발언자 빈 값 = 마무리 중.
    // 세 번째 구간 = 이 턴의 발언 인원 — 화면이 "3/12 발언 완료"를 계산한다. 앞 두 구간 해석은 그대로(구형 호환).
    const markerFor = (j) => (speakers[j] ? `${speakers[j].slug}|${speakers.slice(j + 1).map((s) => s.slug).join(',')}|${speakers.length}` : `||${speakers.length}`); // 마무리 중에도 인원은 남긴다 — "N/N명"이 마지막에 사라지지 않게(검수 LOW-2)
    for (const [i, a] of speakers.entries()) {
      if (aborted()) break; // 회의방 취소 — 다음 발언을 시작하지 않는다
      // 매 발언 직전 최신 트랜스크립트 — 뒤 크루는 앞 크루의 답을 보고 겹치지 않게 보탠다(릴레이 계약).
      const prompt = promptFor(a, i, await transcriptNow(), 1);
      let out;
      try {
        await mark(markerFor(i)); // 발언자|다음 순서 — 화면 복원·발언 큐의 앵커(래퍼의 mark — 하트비트와 같은 값을 공유)
        out = await speakOne(a, i, prompt, 1);
        // 발언이 끝나는 **즉시** 다음 발언자로 넘긴다 — chat()이 크루 상태 파일을 지운 뒤 답변 적재·스레드 기록·
        // 다음 프롬프트 조립이 끝날 때까지 마커만 옛 발언자로 남으면, 화면에 완성 답변 아래 "페퍼 · 시동 거는 중"이
        // 다시 뜬다(격리 실측 2026-09-02 shot-1). 마지막 발언자면 빈 값 → 종전 '회의 중' 줄로 마무리.
        await mark(markerFor(i + 1));
      } catch (e) {
        await failLine(a, e);
        // 인원 안내가 약속한 N명 중 아직 차례가 안 온 크루를 밝힌다 — 실패로 루프가 끊기면 뒷사람은 말없이 빠지는데,
        // "N명 발언" 안내가 있는 지금은 그 침묵이 곧 거짓 약속이다(분리 검수 MEDIUM-2). 다시 부르면 이어간다.
        const rest = speakers.slice(i + 1).map((x) => x.name);
        if (rest.length) {
          await sys('skipped', en
            ? `Did not get to: ${rest.join(', ')} — mention them again to continue.`
            : `차례가 오지 않은 에이전트: ${rest.join(', ')} — 다시 부르면 이어갑니다.`).catch(() => {});
        }
        throw e; // 호출 탭의 오류 표시 계약은 그대로
      }
      if (!out.live) break; // 회의가 마쳐졌다
    }
    return { replies, room: await loadRoomNow() };
  }

  // ── 동시 발언. 마커 v2 = JSON(발언자별 상태) — 화면이 발언 카드를 사람 수만큼 그린다. 상한(concurrency)까지 동시에 시작하고
  // 넘치면 큐에서 차례로. 한 명의 실패가 나머지를 멈추지 않는다(실패는 방에 줄로 남고 마커 failed에 표시). 전원 실패만 던진다.
  const st = { v: 2, round: 1, rounds: maxRounds, total: speakers.length, active: [], queue: speakers.map((a) => a.slug), done: [], failed: [] };
  const push = () => mark(JSON.stringify(st));
  const runRound = async (round) => {
    // 반응 라운드에는 외부 봇이 끼지 않는다 — 봇은 사람이 부른 1라운드에만 답한다(봇 글이 봇을 다시 깨우지 않게, 봇 턴 상한)
    const who = round >= 2 ? speakers.filter((a) => a.kind !== 'bot') : speakers;
    if (!who.length) return { results: [], ended: false };
    const transcript = round >= 2
      ? await transcriptNow({ keep: Math.max(20, speakers.length * 2 + 8), pinAgenda: true }) // 직전 라운드 전부 + 안건 고정
      : await transcriptNow(); // 라운드 시작 스냅샷 — 전원이 같은 대화를 본다
    st.round = round; st.active = []; st.queue = who.map((a) => a.slug); st.done = []; st.failed = [];
    await push();
    let ended = false;
    const results = await runLimited(who, concurrency, async (a, i) => {
      if (ended || aborted()) return { live: false };
      st.queue = st.queue.filter((x) => x !== a.slug); st.active.push(a.slug); await push();
      try {
        const out = await speakOne(a, i, promptFor(a, i, transcript, round), round);
        st.active = st.active.filter((x) => x !== a.slug); st.done.push(a.slug); await push();
        if (!out.live) ended = true;
        return out;
      } catch (e) {
        st.active = st.active.filter((x) => x !== a.slug); st.failed.push(a.slug); await push();
        await failLine(a, e);
        throw e;
      }
    });
    return { results, ended };
  };
  const r1 = await runRound(1);
  if (!r1.results.some((r) => r.ok)) throw r1.results[0].e; // 전원 실패 — 호출 탭의 오류 표시 계약(안건은 저장됨)
  if (r1.ended) return { replies, room: await loadRoomNow() }; // 회의가 마쳐졌다
  if (doRound2) {
    // 반응 라운드 — 켜짐은 1번(종전 그대로), 풀린 방은 maxRounds까지 반복한다. 다음 라운드는 **직전 라운드에서 누군가 실제로 보탰을 때만**
    // 간다(전원 "추가 의견 없음"이거나 전원 실패면 거기서 끝 — 같은 말을 되풀이하는 호출 0).
    let last = r1;
    for (let round = 2; round <= maxRounds; round += 1) {
      if (round > 2 && !last.results.some((r) => r.ok && r.v?.live && !r.v.noAdd)) return { replies, room: await loadRoomNow() };
      if (aborted() || (meeting && posts >= MEETING_LIMITS.posts)) return { replies, room: await loadRoomNow() }; // 회의방 취소·글 상한
      // 예산 게이트(검수 MEDIUM-1) — 라운드 경계마다 한 번 더 본다(env.overBudget 주석): 넘었으면 반응 라운드를 접고 방에 남긴다.
      if (await env.overBudget()) {
        await sys('round', en ? 'Reaction round skipped — monthly spend limit reached.' : '반응 라운드 생략 — 월 지출 한도에 도달했습니다.');
        return { replies, room: await loadRoomNow() };
      }
      await sys('round', round === 2
        ? (en ? 'Reaction round — everyone replies to the first round.' : '반응 라운드 — 1라운드 발언에 서로 답합니다.')
        : (en ? `Reaction round — everyone replies to round ${round - 1}.` : `반응 라운드 — ${round - 1}라운드 발언에 서로 답합니다.`));
      last = await runRound(round); // 실패는 줄로 남는다 — 앞 라운드 답이 이미 있으므로 던지지 않는다
      if (last.ended) return { replies, room: await loadRoomNow() }; // 회의가 마쳐졌다
    }
    // 풀린 방이 상한 라운드까지 갔는데도 보탤 말이 남아 있으면 말없이 끊지 않고 알린다(켜짐은 종전처럼 조용히 끝)
    if (lim.relaxed && maxRounds > 2 && last.results.some((r) => r.ok && r.v?.live && !r.v.noAdd)) {
      await sys('round', en
        ? `Reaction rounds stopped at the limit (${maxRounds} rounds) — send a message to keep going.`
        : `반응 라운드가 상한(${maxRounds}라운드)에 닿아 여기서 멈춥니다 — 더 이어가려면 이어서 말씀해 주세요.`);
    }
  }
  return { replies, room: await loadRoomNow() };
}

/** 반응 라운드 "보탤 것 없음" 판정 — 프롬프트가 지정한 한 줄(ko) + 영어 회사 크루가 낼 법한 동의어. 화면이 칩으로 접는다. */
export const NO_ADD_RE = /^\s*[\[(]?\s*(추가 의견 없음|no further (comment|comments|opinion)|nothing to add)\s*[\])]?\.?\s*$/i;

/** 동시 실행 상한 — 정의는 run-limited.mjs(크루 우편 동시 배달과 공유). 재수출로 기존 소비자를 지킨다. */
export { runLimited } from './run-limited.mjs';
