'use client';
// 크루 채팅 — 스레드 영속(새로고침해도 이어짐), 카드 열람·편집·해고, 실패 시 재시도.
import { isStopCommand } from '../../../../../src/stop-command.mjs';
import { effortLevels, effortRunnerSupports, normalizeCrewEffort } from '../../../../../src/model-effort.mjs';
import { approvalExpandDefault, approvalOwnerMayDecide } from '../../../../lib/approval-display.mjs';
import { splitEnvelope } from './envelope.mjs';
import { inboundKind, crewReplyText } from './inbound-card.mjs';
import { InboundCard } from './inbound-card.jsx';
import { use, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Tabs, useRememberedTab, Avatar, Icon, Markdown, ArgoSpinner, Spinner, Skeleton, DangerModal, ConfirmModal, InputModal, useScrollLock, api, imeGuard } from '../../../../ui';
import { PICK_ORDER } from '../../../../runner-connect';
import { useLang, stageLabel, fmtMsgTime, hasMsg } from '../../../../i18n';
import { uploadAttachments } from '../../../../lib/upload-files.mjs';
import { failureReason } from '../../../../lib/error-text.mjs'; // 실패 이유 — 빈 이유·브라우저 원문 없이(UL5)
import { CrewEditModal } from '../../crew-edit';
import { ArtifactChips } from '../../artifact-chips';
import { useWorkFolder, WorkFolderPopover, WorkFolderRow, WorkFolderButton } from '../../work-folder';
import { RunnerSelect, ModelSelect, EffortSelect, PermissionSelect } from './composer-engine'; // 입력창 아래 권한·모델·강도·러너(에이미 composer-bar 결, 2026-12-08·강도 2026-12-09)
import { useSplitAlive } from '../../split-alive';
import { keepSide, keepSideExcept, sideParam, withSide } from '../../split.mjs';
import { dropUpClamp } from '../../zoom-math.mjs';
import { matchSlash } from '../../slash-match.mjs';
import { useSessionMention, SessionMentionPanel, SessionMsgCard, isSessionCard } from './session-msg.jsx'; // 세션 메시지 — @크루 자동 완성·접힌 카드
import { parseSessionTarget } from './session-msg-parse.mjs';
import { mergePolledThread, makePollApplier, startThreadPolls } from './thread-poll.mjs'; // 두 폴의 같은 반영 경로(F2·F2+)·방을 바꾼 뒤 도착한 응답은 버린다(UL3)
import { isNoRunnerFailure, failCodeKey } from './fail-display.mjs'; // '러너 없음' 실패 → 사전 문구 + 설정 링크(UX-A02)
import { gistLabel } from '../../../../lib/gist-display.mjs'; // 메신저 머리말을 뗀 요약(UX-A08)
import { LiveTrace, TraceSummary } from '../../turn-trace'; // 작업 과정 — 진행 중 단계 목록·답 아래 접힌 기록(회의실과 같은 컴포넌트)
import { mergeTraceDelta, traceQuery, fmtTraceDur } from '../../../../lib/trace-view.mjs';

// 러너 표시명(폴백 안내용) — runner-connect의 RUNNER_NAMES와 동일 값(서버 RUNNERS.name 준거)
const RUNNER_LABELS = { claude: 'Claude', 'claude-api': 'Claude API', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', glm: 'GLM', kimi: 'Kimi', deepseek: 'DeepSeek', openrouter: 'OpenRouter', grok: 'Grok' };

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** 경과 시간 — 1:07 형태. 턴이 도는 동안 1초마다 갱신된다. */
const fmtElapsed = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** 이 드래그가 파일을 싣고 있는가. dragover 단계는 보호 모드라 내용을 못 읽으므로 타입·kind로만 판정한다.
    'Files'만 보면 안 된다 — 맥 데스크톱 셸(WKWebView)은 public.* UTI로 광고하는 경우가 있고,
    dragover에서 preventDefault를 못 하면 drop 이벤트 자체가 발생하지 않아 조용히 실패한다. */
const dragHasFiles = (dt) => {
  const types = [...(dt?.types ?? [])];
  if (types.includes('Files')) return true;
  if ([...(dt?.items ?? [])].some((i) => i.kind === 'file')) return true;
  return types.some((ty) => ty.startsWith('public.') || ty.startsWith('image/') || ty === 'application/x-moz-file');
};

/** 드롭에서 실제 File을 꺼낸다. 맥 화면 캡처 직후 우측 하단 썸네일처럼 아직 디스크에 저장되기 전
    (promise) 드래그는 dataTransfer.files가 비고 items[].getAsFile()로만 잡히므로 두 경로를 모두 훑는다. */
const filesFromTransfer = (dt) => {
  const direct = [...(dt?.files ?? [])].filter(Boolean);
  if (direct.length) return direct;
  return [...(dt?.items ?? [])]
    .filter((i) => i.kind === 'file')
    .map((i) => i.getAsFile())
    .filter(Boolean);
};

/** 채팅 읽기 레인 폭 — 일반 LLM 챗처럼 메시지·컴포저를 중앙 좁은 레인에 담는다(가독성).
    .thread·컴포저·열람바 세 곳이 공유하는 단일 진실. 좁은 화면에선 100%로 안전 폴백. */
const LANE = 'min(768px, 100%)';

/** 인용 묶음 글(quotesBlock 형식: 머리줄 · 「n. > 인용\n   → 코멘트」 · 이어 쓴 말)을 다시 카드로 — 서버 기록·다른 기기처럼
    quotes 필드가 없는 사본도 같은 인용 카드로 보이게(유건 2026-12-08 인용 기능). 형식이 다르면 null(평문 그대로) */
const QUOTE_HEADS = ['아래 인용한 부분에 대해:', 'About the quoted parts below:'];
export function parseQuoted(text) {
  const s = String(text ?? '');
  const head = QUOTE_HEADS.find((h) => s.startsWith(h));
  if (!head) return null;
  const blocks = s.slice(head.length).replace(/^\n+/, '').split(/\n{2,}/);
  const quotes = []; let k = 0;
  for (; k < blocks.length; k++) {
    const m = /^\d+\. > ([\s\S]*?)(?:\n {3}→ ([\s\S]*))?$/.exec(blocks[k]);
    if (!m) break;
    quotes.push({ text: m[1], ...(m[2] ? { note: m[2] } : {}) });
  }
  return quotes.length ? { quotes, typed: blocks.slice(k).join('\n\n') } : null;
}

/** 사장 말풍선 본문 — 외부 앱(인트라넷) 봉투면 지시만 본문으로, 최근 대화·페이지 컨텍스트는 접힌 첨부로 */
function UserText({ text }) {
  const { t } = useLang();
  const env = splitEnvelope(text);
  if (!env) return text;
  return (
    <>
      {env.main}
      {env.parts.map((p, i) => (
        <details key={i} className="env">
          <summary>{p.label ? t('chat.envelope.part', { label: p.label }) : t('chat.envelope.extra')}</summary>
          <pre>{p.text}</pre>
        </details>
      ))}
    </>
  );
}

// embedded = 보조 패널(split-pane) 안에 임베드. 주 화면 라우팅(topbar 포털·/memory 같은 이동 명령·해고 후 데크 이동)은
// 하지 않는다 — 주 화면 URL은 패널이 바꾸면 안 된다. 초안·대기열 localStorage 키는 그대로(같은 크루 = 같은 초안).
// 스레드 렌더 창 — 최근 N건만 DOM에 올리고 위에 '이전 보기'로 늘린다. Markdown은 메시지별 memo지만
// 래퍼·액션 버튼·레이아웃은 건수에 비례해 키 입력마다 다시 도는 비용이었다(652건: 키당 ~130ms → 창 60건).
const THREAD_WINDOW = 60;
const THREAD_STEP = 100;
export default function CrewChat({ params, embedded = false, onClose }) {
  const { ws, slug: slugParam } = use(params);
  // 경로 조각은 **디코딩되지 않은 채** 온다(한글 이름 크루면 '%ED%81%B4…'). 예전엔 이 값을 그대로
  // 목록과 대조해서(a.slug === slug) 영영 못 찾았고, 이름 자리에 퍼센트 문자열이 나왔다 — 해고 확인창이
  // 그 문자열을 그대로 요구해 **버튼이 영원히 비활성**이었다(제보 2026-08-02 재현). URL 인코딩도
  // 섞여 있었다: 원문 보간 7곳 + encodeURIComponent 7곳(후자는 이중 인코딩). 여기서 한 번 풀고,
  // URL을 만들 때마다 한 번씩만 감싼다.
  const slug = useMemo(() => { try { return decodeURIComponent(slugParam); } catch { return slugParam; } }, [slugParam]);
  const { t, lang } = useLang();
  const WAIT_STAGES = [t('chat.waitStage1'), t('chat.waitStage2'), t('chat.waitStage3')];
  const router = useRouter();
  const [agent, setAgent] = useState(null);
  const [thread, setThread] = useState(null); // null = 로딩
  const mtimeRef = useRef(0); // 마지막으로 받은 스레드 파일 mtime — 폴링 dedup(서버가 같으면 본문 생략)
  const [shown, setShown] = useState(THREAD_WINDOW); // 렌더하는 최근 메시지 수 — 긴 대화(650건)를 전부 그리면 키 입력마다 130ms가 걸렸다(실측 2026-08-23)
  const [input, setInput] = useState('');
  // 입력 보존 — 새로고침·페이지 이탈에도 쓰던 내용이 남는다. input 상태를 그대로 따라가므로
  // 전송(setInput(''))이면 자동 삭제된다. 턴 실패 때는 입력을 되돌리지 않는다(아래 send 주석: 실패 턴은
  // 스레드에 failed로 남기고 입력창은 비운 채 둔다 — 되돌리면 "보낸 게 사라졌다"가 된다).
  const draftKey = `argo-draft:${ws}:${slug}`;
  useEffect(() => {
    try { const d = localStorage.getItem(draftKey); if (d) setInput((cur) => cur || d); } catch { /* 사파리 프라이빗 등 — 보존은 부가기능이라 실패해도 무시 */ }
  }, [draftKey]);
  // 데크 「제안」 단추 — ?draft=문장 이 붙어 오면 그 문장을 입력창에 넣는다(보내지는 않음). 주소에서는 바로 지운다(유건 2026-12-08 표 2 B-2)
  useEffect(() => {
    try {
      const u = new URL(window.location.href); const d = u.searchParams.get('draft');
      if (!d) return;
      setInput(d); u.searchParams.delete('draft'); window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
      setTimeout(() => inputRef.current?.focus(), 0);
    } catch { /* 주소 읽기 실패 — 제안 문장만 못 넣는다 */ }
  }, [ws, slug]);
  useEffect(() => {
    try { if (input) localStorage.setItem(draftKey, input); else localStorage.removeItem(draftKey); } catch { /* 저장 불가 환경 — 무시 */ }
  }, [input, draftKey]);
  // 대기열 — 크루가 답하는 동안 보낸 지시를 쌓아 뒀다가 턴이 끝나면 순서대로 보낸다.
  // 입력창을 잠그던 것(disabled={busy})의 대체다: 생각난 걸 적어 두려면 턴이 끝나길 기다려야 했다.
  // 전부 클라이언트 쪽 일이라 러너와 무관하다 — 어떤 엔진을 쓰든 똑같이 동작한다(러너 중립성).
  // **기기 로컬이다**(동기화 대상 아님) — 다른 기기에서 내가 안 보낸 지시가 나가면 안 된다.
  const queueKey = `argo-queue:${ws}:${slug}`;
  const [queue, setQueue] = useState([]);
  useEffect(() => {
    // 복원분은 **잠근 채로** 올린다 — 새로고침·앱 재시작 직후 사장이 보지도 않은 지시가 저 혼자
    // 발사되면 안 된다(대기열은 살아남되 발사는 사장이 "지금 보내기"로). 갓 넣은 대기열은
    // send()가 잠그지 않으므로 평소처럼 턴이 끝나면 자동으로 나간다.
    try { const q = JSON.parse(localStorage.getItem(queueKey) || '[]'); if (Array.isArray(q) && q.length) { setQueue(q); setQueueHeld(true); } } catch { /* 저장 불가·손상 — 대기열은 부가기능이라 조용히 빈 상태로 */ }
  }, [queueKey]);
  useEffect(() => {
    try { if (queue.length) localStorage.setItem(queueKey, JSON.stringify(queue)); else localStorage.removeItem(queueKey); } catch { /* 저장 불가 환경 — 무시 */ }
  }, [queue, queueKey]);
  // 턴이 실패·중단으로 끝나면 대기열을 **잠근다** — 자동 발사 금지. 답이 어긋난 채 쌓인 지시가
  // 줄줄이 나가는 것이 사장에겐 가장 나쁘다. 대기열은 화면에 남고, 사장이 직접 "지금 보내기"를 누른다.
  const [queueHeld, setQueueHeld] = useState(false);
  // 프롬프트 히스토리 — 터미널처럼 ↑/↓로 이전 지시를 다시 불러온다(원천 = 스레드의 사장 메시지라 기기 간에도 이어진다).
  const histIdx = useRef(-1);   // -1 = 탐색 중 아님
  const histStash = useRef(''); // 탐색 시작 시점 입력 보관 — ↓로 끝까지 내려오면 복원
  const inputRef = useRef(null); // textarea 자동 높이 — 값이 어떤 경로로 바뀌든(타이핑·히스토리·초안 복원) 재계산
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (!input) { el.style.height = ''; return; } // 빈 값 = 인라인 제거 → rows=1 자연 높이(수축 보장)
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`; // 최대 ~6줄 — 넘으면 내부 스크롤
  }, [input]);
  const history = useMemo(() => {
    const out = [];
    for (const m of thread ?? []) {
      // via(쪽지·위임·루틴·장시간작업 배달)는 사장이 타이핑한 글이 아니다 — ↑/↓ 히스토리에 실리면
      // 신고("내가 쓴 게 아니거든")와 같은 혼동 표면이 된다(분리 검수 MEDIUM). 실패 턴은 사장 글이 맞으니 유지.
      if (m.who !== 'user' || m.via || m.shared || !String(m.text ?? '').trim()) continue; // shared = cc 기계 조립문(재검수 LOW)
      if (out[out.length - 1] !== m.text) out.push(m.text); // 연속 중복 제거
    }
    return out.slice(-50);
  }, [thread]);
  function onInputKeyDown(e) {
    // imeGuard 병합 — 이 입력은 스프레드 대신 여기서 IME Enter를 막는다({...imeGuard}가 onKeyDown을 덮는 문제)
    if (e.key === 'Enter' && e.nativeEvent.isComposing) { e.preventDefault(); return; }
    if (sm.onKeyDown(e)) return; // '@' 크루 자동 완성이 떠 있으면 Enter·Tab=완성, ↑↓=이동
    // Enter=전송, Shift+Enter=줄바꿈(textarea 기본 동작) — 유건 지시 2026-07-19
    // 단 '/' 커맨더가 떠 있으면 Enter=선택 항목 실행, ↑↓=항목 이동(명령은 크루에게 전송되지 않는다)
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (slashMatches.length) { runSlash(slashMatches[Math.min(slashIdx, slashMatches.length - 1)]); return; }
      send(e); return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (slashMatches.length) {
      e.preventDefault();
      setSlashIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % slashMatches.length : (i - 1 + slashMatches.length) % slashMatches.length));
      return;
    }
    if (e.nativeEvent.isComposing) return; // IME 조합 중엔 개입하지 않는다
    const el = e.target;
    // 쓰던 글이 있으면 ↑/↓는 편집키다 — ↑=맨 앞, ↓=맨 뒤(유건 지시 2026-07-20). 히스토리는 입력창이 빈 상태에서만
    // 시작한다. 단 이미 히스토리를 걷는 중(histIdx≠-1)이면 불러온 글이 채워져 있어도 계속 걸을 수 있어야 한다.
    const navigating = histIdx.current !== -1;
    if (el.value && !navigating) {
      e.preventDefault();
      const pos = e.key === 'ArrowUp' ? 0 : el.value.length;
      el.setSelectionRange(pos, pos);
      return;
    }
    if (!history.length) return;
    // 불러온 지시가 여러 줄이면 그 안에서의 커서 이동이 우선 — 첫 줄(↑)/마지막 줄(↓)에서만 히스토리를 넘긴다
    if (e.key === 'ArrowUp' && el.value.slice(0, el.selectionStart ?? 0).includes('\n')) return;
    if (e.key === 'ArrowDown' && el.value.slice(el.selectionEnd ?? 0).includes('\n')) return;
    e.preventDefault();
    if (e.key === 'ArrowUp') {
      if (histIdx.current === -1) histStash.current = input;
      histIdx.current = Math.min(histIdx.current + 1, history.length - 1);
      setInput(history[history.length - 1 - histIdx.current]);
    } else {
      if (histIdx.current === -1) return;
      histIdx.current -= 1;
      setInput(histIdx.current === -1 ? histStash.current : history[history.length - 1 - histIdx.current]);
    }
  }
  const [busy, setBusy] = useState(false);
  // busy 최신값 — 비동기 흐름(바로 보내기 응답 뒤 등) 안에서 클릭 시점 렌더의 낡은 busy가 아니라 지금 값을 본다.
  const busyRef = useRef(false);
  const [crewMissing, setCrewMissing] = useState(false); // 없는 크루 주소(UX-A07)
  useEffect(() => { busyRef.current = busy; }, [busy]);
  // 바로 보내기(끼워 넣기) 요청 중인 대기열 항목(qid). 대기열 배출 이펙트의 deps에서도 쓰이므로 그보다 먼저(TDZ) 선언한다 —
  // 요청 중에 턴이 끝나면 배출이 같은 항목을 새 턴으로 또 보내지 않게 막는다(응답을 보고 대기열에서 빼거나 남긴다).
  const [steering, setSteering] = useState('');
  const turnMidRef = useRef(null); // 지금 도는 내 턴의 사장 메시지 mid
  const [steerNotice, setSteerNotice] = useState(''); // 바로 보내기를 못 했을 때 대기열 칸 안의 안내(오류 배너가 아니다 — 대기열에 남아 곧 나간다)
  const [stage, setStage] = useState(0);
  const [error, setError] = useState('');
  // 크루 길들이기(F) — 같은 지적 2회째면 "회사 규칙으로 기억할까요?" 제안(사장 결정 대기 목록)
  const [ruleSuggest, setRuleSuggest] = useState(null); // 첫 제안 1건만 표시(심플)
  const loadSuggestions = useCallback(() => {
    fetch(`/api/companies/${ws}/corrections`).then((r) => r.json())
      .then((d) => setRuleSuggest(d.suggestions?.[0] ?? null)).catch(() => {});
  }, [ws]);
  useEffect(() => { loadSuggestions(); }, [loadSuggestions]);
  async function decideRule(action) {
    if (!ruleSuggest) return;
    await fetch(`/api/companies/${ws}/corrections`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: ruleSuggest.id, action }),
    }).catch(() => {});
    loadSuggestions();
  }
  const [cardOpen, setCardOpen] = useState(false);
  // 사이드바 우클릭 「카드 열기」 — ?card=1 이 붙어 오면 이 화면의 카드를 연다. 주소에서는 바로 지운다(유건 2026-12-09)
  useEffect(() => {
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.get('card') !== '1') return;
      setCardOpen(true); u.searchParams.delete('card'); window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
    } catch { /* 주소 읽기 실패 — 카드만 못 연다 */ }
  }, [ws, slug]);
  // '/' 커맨더 데이터 — 사용자 별칭(company.json.aliases) + 회사 스킬(마켓 installedSkills, 첫 사용 시 로드)
  const [aliases, setAliases] = useState([]);
  const [skillCmds, setSkillCmds] = useState(null);
  const [aliasModal, setAliasModal] = useState(false);
  // 러너·모델 — 카드 패널과 채팅 셀렉터가 공유하는 단일 상태. 회사 자격(설정 러너 연결)을 병합한 카탈로그.
  const [runners, setRunners] = useState(null);
  const [autoRunnerId, setAutoRunnerId] = useState(null); // 자동 크루가 실제 받을 러너 — 서버 pickRunner 판정(폴백 순서 복제 금지)
  const [limits, setLimits] = useState([]); // 구독 잔여 한도(회사 API limits) — 입력줄 게이지(K92)
  // 초기 runner는 빈 값 = '자동'. 'claude'를 박으면 카드 로드 실패 시 sel이 초기값에 남고, 이후 강도
  // 변경 한 번이 saveRunner로 runner:'claude'를 PATCH해 **자동 크루가 클로드 고정으로 둔갑**한다
  // (러너 중립성 감사 2026-07-30 — 아래 278행이 경고하던 바로 그 함정).
  // 잔여(검수 LOW-3): 카드 fetch 실패 시 로드 완료 전 저장이 여전히 무방비다 — 이제 빈 값이라
  // '명시 지정이 자동으로 풀리는' 방향(중립·복구 가능)이지만, 뿌리(로드 전 저장 가드)는 후속.
  const [sel, setSel] = useState({ runner: '', model: '', effort: '' });
  // 화면 밖(setSel 경유)에서 바뀐 값까지 즉시 따라가는 거울 — saveRunner가 실패했을 때 "그 사이 더 새로운
  // 선택이 있었는지"를 객체 동일성으로 판정해 되돌리기 범위를 좁힌다(뒤늦은 실패가 최신 선택을 덮지 않게).
  const selRef = useRef(sel);
  useEffect(() => { selRef.current = sel; }, [sel]);
  // 타이틀바 슬롯 — 크루 컨트롤(세션 상태·카드·새 대화)을 topbar에 포털로 꽂는다
  const [slotEl, setSlotEl] = useState(null);
  useEffect(() => { if (!embedded) setSlotEl(document.getElementById('argo-topbar-slot')); }, [embedded]);
  const [crewList, setCrewList] = useState([]); // '옆에 열기' 드롭다운용 — 회사 크루 목록
  // 세션 적재 레일 — 새 대화로 넘긴 이전 대화들이 좌측에 쌓이고, 클릭으로 읽기 전용 열람
  const [sessions, setSessions] = useState([]);
  const [viewing, setViewing] = useState(null); // 보관 세션 id (null = 현재 대화)
  const [archMsgs, setArchMsgs] = useState(null);
  const [renameSess, setRenameSess] = useState(null); // 대화명 편집 모달 대상 세션
  const [threadTitle, setThreadTitle] = useState(null); // 현재(활성) 대화의 사용자 지정 이름
  // 위임 제한 스위치 — 이 대화(활성 스레드)의 값. true = 켜짐(기본), false = 푼 상태, null = 읽는 중. 정본은 서버(스레드 파일 delegationLimit) — 크루를 바꾸면 그 크루 것을 다시 읽는다.
  const [trashSess, setTrashSess] = useState(null);   // 삭제(보관) 확인 모달 대상 세션
  // 우측 드로어 — 백그라운드 작업 / 파일 탭. 채팅 폭은 유지하고 우측에서 덮으며 내려온다.
  const [panelOpen, setPanelOpen] = useState(false);
  // 패널 바깥(본문·입력창 등)을 누르면 닫는다 — 패널 자신과 여닫는 단추는 빼고(유건 2026-12-08 「외부 클릭해서 닫히게」)
  useEffect(() => {
    if (!panelOpen) return;
    const away = (e) => { if (!e.target.closest?.('.crew-drawer, [aria-expanded][data-panel-toggle]')) setPanelOpen(false); };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [panelOpen]);
  const [panelTab, setPanelTab] = useState('tasks'); // 'tasks' | 'files'
  const [panelTasks, setPanelTasks] = useState(null); // /tasks 응답을 이 크루 slug로 필터한 것
  useEffect(() => {
    if (!panelOpen || panelTab !== 'tasks') return;
    let alive = true;
    const pull = () => api(`/api/companies/${ws}/tasks`).then((d) => {
      if (!alive) return;
      setPanelTasks({
        running: (d.running ?? []).filter((r) => r.slug === slug),
        recent: (d.recent ?? []).filter((r) => r.slug === slug),
      });
    }).catch(() => {});
    pull();
    const iv = setInterval(pull, 4000);
    return () => { alive = false; clearInterval(iv); };
  }, [panelOpen, panelTab, ws, slug]);
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (e) => { if (e.key === 'Escape') setPanelOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelOpen]);
  const loadSessions = useCallback(() => {
    api(`/api/companies/${ws}/chat/sessions?slug=${encodeURIComponent(slug)}`)
      .then((d) => setSessions(d.sessions ?? [])).catch(() => {});
  }, [ws, slug]);
  useEffect(loadSessions, [loadSessions]);
  async function openSession(id) {
    resetAnnot(); // 세션을 오가며 빨간펜 상태가 다른 메시지에 유령으로 남지 않게
    wf.close(); // 작업 폴더 팝오버도 — 열람 갔다 오면 리마운트로 되살아나 포커스를 뺏는다
    if (!id) { setViewing(null); setArchMsgs(null); return; }
    try {
      const d = await api(`/api/companies/${ws}/chat/sessions?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`);
      setViewing(id); setArchMsgs(d.messages ?? []);
    } catch (e) { setError(String(e.message)); }
  }
  // 대화 이어가기 — 보관 세션을 활성으로 되살린다(서버가 현재 대화를 자동 보관). 이후 그대로 이어서 지시 가능.
  async function resumeViewing() {
    if (!viewing || busy) return;
    try {
      const r = await api(`/api/companies/${ws}/chat/sessions`, { slug, id: viewing });
      setThread(r.thread?.messages ?? []);
      sessionRef.current = r.thread?.sessionId ?? null;
      setThreadTitle(r.thread?.title ?? null);
      // 이어가는 대화가 가졌던 값
      setViewing(null); setArchMsgs(null); setError(''); resetAnnot();
      loadSessions();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) { setError(String(e.message)); }
  }
  // 대화명 편집 — 보관 세션에 title 기록(레일 표시는 title 우선).
  async function doRenameSess(title) {
    const s = renameSess; setRenameSess(null);
    if (!s) return;
    try {
      const res = await fetch(`/api/companies/${ws}/chat/sessions`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, id: s.id ?? null, title }),
      }).then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || t('chat.sessions.saveFail')); return d; });
      if (!s.id) setThreadTitle(res?.title ?? null); // 현재 대화 — 라벨 즉시 반영
      else loadSessions();
    } catch (e) { setError(String(e.message)); }
  }
  // 세션 삭제(보관) — .archive → .trash 이동. 설정 보관함에서 복구 가능(비파괴).
  async function doTrashSess() {
    const s = trashSess; setTrashSess(null);
    if (!s) return;
    try {
      const r = await fetch(`/api/companies/${ws}/chat/sessions?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || t('chat.sessions.deleteFail')); // 실패를 성공처럼 넘기지 않는다
      if (viewing === s.id) openSession(null); // 열람 중이던 대화를 지웠으면 현재 대화로
      loadSessions();
    } catch (e) { setError(String(e.message)); }
  }
  // 세션 고정/해제 — 보관 세션에 pinned 기록. 고정 세션은 레일 상단에 최근순으로 묶인다(비파괴·즉시, 확인 불필요).
  async function doTogglePin(s) {
    try {
      const r = await fetch(`/api/companies/${ws}/chat/sessions`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, id: s.id, pinned: !s.pinned }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || t('chat.sessions.saveFail'));
      loadSessions();
    } catch (e) { setError(String(e.message)); }
  }
  const sessionRef = useRef(null);
  const endRef = useRef(null);
  const threadRef = useRef(null);   // 스크롤 컨테이너(.thread)
  const pinRef = useRef(null);      // 상단에 붙일 내 메시지의 mid — 전송 직후 1회 소비
  const msgRefs = useRef(new Map()); // mid → DOM 노드
  const atBottomRef = useRef(true);  // 하단 근처면 새 내용을 따라간다. 위로 올려 읽는 중이면 끌어내리지 않는다.
  const [showDown, setShowDown] = useState(false); // 「맨 아래로」 단추 — 한 화면의 1/4쯤(240px) 넘게 올려 읽을 때만 보인다(에이미 .to-bottom, 유건 2026-12-08)
  const spacerRef = useRef(null);    // 하단 여백 — 스크롤 기준(콘텐츠 바닥)에서 이 높이를 뺀다
  // 여백 높이는 "핀 메시지부터 한 화면을 정확히 채울 만큼"만 동적으로 잡는다(스크롤 효과에서 계산).
  // v0.1.21의 고정 100vh + 유지(spacerHold) 방식은 턴이 끝난 뒤 화면 하나 크기의 빈 공간이 남아
  // "스크롤이 무한대로 위로 올라간다"로 나타났다(실사용 신고 2026-07-21) — 필요량 사이징으로 근절.
  const pinMidRef = useRef(null);    // 이번 방문에서 마지막으로 핀 고정한 내 메시지 mid — 여백 계산 기준
  // 여백 높이 사본 — 렌더의 style에 이 값을 넣는다. 조건부 형제(작업 카드)가 사라질 때 React가 여백 div를
  // remount하면 인라인 height가 일순 0이 되고, 그 프레임에 브라우저가 scrollTop을 클램프해 화면이 튄다(실측
  // 858→330). ref 값이 style로 들어가면 remount 프레임에도 마지막 높이로 마운트돼 기하가 끊기지 않는다.
  const spacerHRef = useRef(0);
  // 첨부 — 업로드 즉시 vault/files/에 저장되고, 보내기 전까지 입력바 위에 칩으로 대기한다
  const [att, setAtt] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  // 경과 타이머 — 보낸 순간부터 1초 단위
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(0);
  // 실제 진행 단계 — "작성중" 대신 지금 무엇을 하는지 (기억 탐색/명령 실행/결재 대기)
  const [liveStage, setLiveStage] = useState(null);
  // 작업 과정(turn-trace) — 진행 폴이 늘어난 단계만 보내면(tr·rev) 여기서 번호로 합친다. traceIdx = 이 기기에 저장된 끝난 기록 요약({id: {n, ms, ok}}).
  const [liveTrace, setLiveTrace] = useState(null);
  const liveTraceRef = useRef(null);
  const [traceIdx, setTraceIdx] = useState({});
  const applyStatus = useCallback((st) => {
    const next = st?.trace ? mergeTraceDelta(liveTraceRef.current, st.trace) : null; // 상태가 없거나 기록이 없으면(옛 서버·다른 프로세스 턴) 비운다 — 이전 턴 목록이 남지 않게
    liveTraceRef.current = next; setLiveTrace(next); setLiveStage(st ?? null);
  }, []);

  // 러너 카탈로그 — 회사 자격 병합(?ws=). 회사 키가 있으면 호스트 로그인 없이도 authed=true.
  useEffect(() => { api(`/api/runners?ws=${ws}`).then((d) => { setRunners(d.runners); setAutoRunnerId(d.autoRunnerId ?? null); }).catch(() => setRunners([])); }, [ws]);

  // 러너·모델·강도 저장 — 카드·채팅 공용. 프론트매터 meta에 PATCH(다음 턴부터 적용).
  // 저장이 실패(403 가드·500·끊김)했는데 화면만 새 값으로 남으면 "설정했는데 안 먹는" 거짓 상태가 된다 —
  // 응답 상태를 확인하고 실패하면 되돌린다. 그 사이 더 새로운 선택이 있었으면 그것은 덮지 않는다.
  const saveRunner = useCallback(async (next) => {
    const prev = selRef.current;
    selRef.current = next; setSel(next);
    try {
      const r = await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runner: next.runner, model: next.model, ...(next.effort !== undefined ? { effort: next.effort } : {}) }),
      });
      if (!r.ok) throw new Error(`save ${r.status}`);
      window.dispatchEvent(new Event('argo:refresh'));
    } catch {
      if (selRef.current === next) { selRef.current = prev; setSel(prev); }
    }
  }, [ws, slug]);

  useEffect(() => {
    // alive 가드 — 크루를 오가면 이전 슬러그의 fetch가 취소되지 않고 늦게 도착해 현재 스레드를
    // 통째로 덮어쓴다(setThread는 병합이 아니라 교체). 총괄팀장처럼 스레드가 크고 위임으로 턴이 긴
    // 크루는 in-flight 창이 넓어 "다른 크루 다녀오니 대화가 사라짐"으로 나타났다(실사용 신고 2026-07-20).
    let alive = true;
    setThread(null); setError(''); sessionRef.current = null; setShown(THREAD_WINDOW);
    pinMidRef.current = null; spacerHRef.current = 0; // 대화(크루) 전환 — 이전 대화의 핀·여백을 끌고 오지 않는다
    setCrewMissing(false);
    api(`/api/companies/${ws}?light=1`)
      .then((d) => {
        if (!alive) return;
        const found = d.agents.find((a) => a.slug === slug);
        // 회사 정보를 받았는데 이 크루가 없다(해고·이름 변경·옛 링크) — 있는 척 대화 화면을 열지 않는다(UX-A07). 네트워크 실패는 아래 catch(종전 대체 이름)
        setCrewMissing(!found);
        const a = found ?? { name: slug, role: '' };
        setAgent(a);
        setCrewList(d.agents ?? []);
        setAliases(d.company?.aliases ?? []); // '/' 커맨더 사용자 별칭 — 회사 단위 공유
        setLimits(d.limits ?? []);
        // '' = 미지정(자동) — 'claude'를 박으면 자동 크루가 화면·저장 모두 클로드 고정으로 둔갑(K2 오표시 계열)
        setSel({ runner: a.runner || '', model: a.model || '', effort: a.effort || '' });
      })
      .catch(() => { if (alive) setAgent({ name: slug, role: '' }); });
    api(`/api/companies/${ws}/chat?slug=${encodeURIComponent(slug)}`)
      // status도 첫 로드에 반영 — 온보딩 직행 시 시운전 진행 카드가 8초 폴을 기다리지 않고 바로 보인다
      // 교체가 아니라 병합 — 이 응답보다 먼저 보낸 글(낙관 사본, 첫 로드 전이라 cur엔 그것뿐)이 있으면 지우지 않는다. 늦게 온 응답이
      // 통째로 덮어 보낸 지시가 답변 내내 화면에서 사라졌다(2026-09-29 격리 서버 실측, main도 같음). 서버가 이미 받아 둔 같은 글(awaiting)은 겹치지 않게 뺀다.
      .then((t) => { if (!alive) return; mtimeRef.current = t.mtime ?? 0; setThread((cur) => { const server = t.messages ?? []; const local = cur ?? []; return local.length ? [...server.filter((s) => !(s.awaiting && local.some((l) => l.who === 'user' && l.text === s.text))), ...local] : server; }); sessionRef.current = t.sessionId ?? null; applyStatus(t.status ?? null); setTraceIdx(t.traces ?? {}); setThreadTitle(t.title ?? null); })
      .catch(() => { if (alive) setThread([]); });
    return () => { alive = false; };
  }, [ws, slug]);

  // 콘텐츠 바닥 = scrollHeight − 작업 여백. 하단 판정·추종 모두 이 값을 쓴다 — scrollHeight를 그대로 쓰면
  // 여백(100vh)까지 "바닥"으로 취급해 자동 추종이 실제 대화를 화면 위로 밀어낸다(2026-07-21 "밀려 올라감"의 또 다른 축).
  const contentBottom = (el) => el.scrollHeight - (spacerRef.current?.offsetHeight ?? 0);
  // 하단 근처 여부를 실제 스크롤에서 읽어 둔다 — 사장이 위로 올려 읽는 중이면 새 내용이 와도 끌어내리지 않는다.
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const onScroll = () => { atBottomRef.current = contentBottom(el) - el.scrollTop - el.clientHeight < 80; const far = contentBottom(el) - el.scrollTop - el.clientHeight > 240; setShowDown((v) => (v === far ? v : far)); };
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  // 여백 사이징 — 핀 메시지 상단부터 콘텐츠 끝까지가 한 화면이 되도록 부족분만 여백으로 채운다.
  // 답변이 자라면 여백이 같이 줄어 scrollHeight가 출렁이지 않고, 턴이 끝나도 그 값에 머물러
  // scrollTop 클램프 점프가 없다. 답변이 한 화면을 넘으면 여백 0 — 빈 공간이 남지 않는다.
  // 콜백으로 뺀 이유(피드백 7, 2026-09-23) — 기존엔 아래 효과의 고정 deps(thread·busy·liveStage·viewing)에서만
  // 재계산해서, **컴포저 높이 변화**(입력창 자동 크기·첨부 칩·대기열 스택 등판)로 .thread의 실제 가용 높이
  // (el.clientHeight)가 바뀌는 경우를 놓쳤다 — 그 순간엔 스레드 배열이 안 바뀌니 deps가 안 돌아 여백이
  // 낡은(더 큰) 값에 멈춰 "메시지 아래·입력창 위 큰 빈 공간"으로 보였다. 아래 ResizeObserver 효과가
  // .thread 크기 변화 자체를 관찰해 이 함수를 다시 부른다 — 원인(레이아웃 재계산 누락)을 구조로 닫는다.
  const recalcSpacer = useCallback(() => {
    const el = threadRef.current;
    const spacer = spacerRef.current;
    if (!el || !spacer) return;
    const pinned = pinMidRef.current && msgRefs.current.get(pinMidRef.current);
    const h = pinned && !viewing
      ? Math.max(0, el.clientHeight - (spacer.getBoundingClientRect().top - pinned.getBoundingClientRect().top) - 12)
      : 0;
    spacerHRef.current = h;
    spacer.style.height = `${h}px`;
  }, [viewing]);
  // 스크롤 규율.
  //  ⓪ 여백 사이징 — 위 recalcSpacer.
  //  ① 전송 직후 — 방금 보낸 내 글을 컨테이너 상단에 붙인다. 그 아래 공간에서 작업 과정과 답변이 흐른다.
  //  ② 그 외 — 하단 근처일 때만 따라간다(추종 목표는 콘텐츠 바닥 — 여백으로는 안 내려간다).
  // liveStage.partial이 의존성에 있어야 스트리밍으로 답변이 자라는 동안에도 시야가 따라간다.
  // (이게 빠져 있어 답변이 길어지면 내용이 화면 아래로 밀려 "스크롤이 위에 멈춰 있다"로 보였다 — 2026-07-20 신고)
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    recalcSpacer();
    const pin = pinRef.current && msgRefs.current.get(pinRef.current);
    if (pin) {
      pinRef.current = null;
      atBottomRef.current = false;
      el.scrollTop += pin.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
      return;
    }
    // 추종은 아래 방향으로만 — 핀 위치는 정의상 콘텐츠 바닥보다 아래(여백 구간)라 onScroll이 곧바로
    // atBottom=true가 되는데, 위로도 끌면 턴 갱신마다 핀이 풀려 화면이 위로 튄다(실측 -528px, 2026-07-21 신고 본체).
    if (atBottomRef.current) el.scrollTop = Math.max(el.scrollTop, contentBottom(el) - el.clientHeight);
    // working은 아래에서 선언되는 파생값(busy||liveStage)이라 deps에 못 쓴다(TDZ) — stage/partial이 같은 전환을 잡는다
  }, [thread, busy, liveStage?.partial, liveStage?.stage, liveTrace?.n, viewing, recalcSpacer]); // liveTrace.n — 작업 과정 단계가 늘어도 하단 추종
  // .thread 실제 크기 변화 관찰 — 컴포저(입력창 자동 크기·첨부 칩·대기열 스택)가 자라거나 줄면 그리드 1fr
  // 행인 .thread의 clientHeight가 바뀐다. 위 효과의 deps로는 못 잡는 변화라 별도로 감시한다.
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const ro = new ResizeObserver(recalcSpacer);
    ro.observe(el);
    return () => ro.disconnect();
  }, [recalcSpacer]);
  // 본문 그림이 늦게 그려지면 콘텐츠가 그 높이만큼 자란다(대화창 그림, 2026-10-08 격리 실측: 폴로 온 답의 새 그림이 로드되며 끝 문장이
  // 146px 화면 아래로 밀림) — 위 효과들은 스레드 배열·.thread 크기 변화만 보므로 못 잡는다. load는 버블링하지 않아 캡처로 받고,
  // 추종 규칙은 위와 같다(하단 근처일 때만·아래 방향만). 위로 올려 읽는 중이면 끌어내리지 않는다.
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const onLoad = (e) => {
      if (e.target?.tagName !== 'IMG') return;
      recalcSpacer();
      if (atBottomRef.current) el.scrollTop = Math.max(el.scrollTop, contentBottom(el) - el.clientHeight);
    };
    el.addEventListener('load', onLoad, true);
    return () => el.removeEventListener('load', onLoad, true);
  }, [recalcSpacer]);

  // 폴 응답 반영 — 3초 준실시간 폴과 2.5초 진행 폴이 **같은 경로**를 쓴다(F2+, 2026-10-05: 진행 폴이 본문을 버리고 mtime만
  // 옮겨 성공한 답이 안 붙던 결함). 병합 규칙(실패 표시 반영·미보존 사본 캐리오버·뜻이 같으면 참조 유지)은 thread-poll.mjs.
  const refetchRef = useRef(false); // 내 턴 중 본문을 버린 적이 있다 — 다음 유휴 폴은 mtime 없이 전체를 받는다
  const applyPoll = useMemo(() => makePollApplier({
    isBusy: () => busyRef.current, // 내 턴 중엔 본문을 반영하지 않는다(낙관 사본 보호)
    setStatus: applyStatus,
    setMtime: (m) => { mtimeRef.current = m; },
    setRefetch: (v) => { refetchRef.current = v; },
    mergeThread: (msgs) => setThread((cur) => mergePolledThread(cur, msgs)),
    onApplied: (r) => {
      if (r.sessionId) sessionRef.current = r.sessionId;
      if (r.traces) setTraceIdx((cur) => ({ ...cur, ...r.traces })); // 끝난 턴의 작업 과정 요약 — 이 기기 기록만(다른 기기 답은 요약이 없어 접힌 줄을 그리지 않는다)
      setThreadTitle(r.title ?? null); // 다른 기기에서 바꾼 현재 대화명도 준실시간 반영(검수 LOW) // 다른 기기에서 바꾼 위임 제한도 같은 방식으로
    },
  }), [applyStatus]);

  // 이 크루의 대기 결재 — 대화창에서 바로 승인/거절 (데크 결재함은 백업 창구)
  const [pendings, setPendings] = useState([]);
  const [resolving, setResolving] = useState('');
  useEffect(() => {
    let alive = true;
    const pull = () => api(`/api/companies/${ws}/approvals`)
      .then((d) => { if (alive) setPendings((d.approvals ?? []).filter((a) => a.status === 'pending' && (a.slug === slug || a.from === slug))); })
      .catch(() => {});
    pull();
    const t1 = setInterval(pull, busy ? 2500 : 5000);
    return () => { alive = false; clearInterval(t1); };
  }, [ws, slug, busy]);

  async function resolvePending(id, approve) {
    if (resolving) return;
    setResolving(id);
    try {
      await api(`/api/companies/${ws}/approvals`, { id, approve });
      setPendings((cur) => cur.filter((p) => p.id !== id));
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) {
      setError(String(e.message));
    } finally {
      setResolving('');
    }
  }

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setStage((s) => Math.min(s + 1, WAIT_STAGES.length - 1)), 14000);
    return () => clearInterval(t);
  }, [busy]);

  const working = busy || !!liveStage; // 내가 보낸 턴 + 결재 후속·루틴·메신저발 턴
  useEffect(() => {
    if (!working) { setElapsed(0); return; }
    if (busy) startRef.current = Date.now();
    const tick = () => setElapsed(Date.now() - (busy ? startRef.current : (liveStage?.startedAt ?? Date.now())));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [busy, working, liveStage?.startedAt]);
  // 턴이 끝나면 잔여 한도를 다시 읽는다 — 한도 값은 턴 안에서 저장된다(src/runner-limits.mjs). 첫 로드는 위 light 조회가 한다.
  const wasWorking = useRef(false);
  useEffect(() => {
    if (wasWorking.current && !working) api(`/api/companies/${ws}?light=1`).then((d) => setLimits(d.limits ?? [])).catch(() => {});
    wasWorking.current = working;
  }, [working, ws]);

  // 스레드 폴 두 줄기 — 준실시간 3초(내 턴이 아닐 때) + 진행 단계 2.5초(무언가 도는 중: 내 턴·시운전·루틴·메신저발). 같은 반영기(applyPoll)를 지난다.
  // 서버가 턴 종료 시 상태 파일을 지우므로 status가 null로 돌아오면 진행 폴은 스스로 멎는다. 방(ws·slug)이 바뀌면 정리에서 stop()이 불려
  // 그 전에 나간 요청의 응답은 버려진다(UL3 — 새 방에 이전 방 스레드·진행 카드가 섞이던 것). 판정은 ref로 읽어 타이머는 방이 바뀔 때만 다시 만든다.
  const workingRef = useRef(false);
  workingRef.current = working;
  useEffect(() => startThreadPolls({
    fetchThread: (mtime) => api(`/api/companies/${ws}/chat?slug=${encodeURIComponent(slug)}&mtime=${mtime}${traceQuery(liveTraceRef.current)}`), // 보고 있는 작업 과정의 받은 번호 — 늘어난 단계만 받는다
    apply: applyPoll,
    isBusy: () => busyRef.current, isWorking: () => workingRef.current,
    getMtime: () => mtimeRef.current, shouldRefetch: () => refetchRef.current,
  }), [ws, slug, applyPoll]);

  /** 파일 추가 — 드롭·붙여넣기·클립 버튼 모두 이 관문을 지난다. 업로드 즉시 vault/files/ 저장. */
  async function addFiles(fileList, { announceEmpty = false } = {}) {
    const files = [...(fileList ?? [])].filter(Boolean);
    // 조용한 실패 금지 — 드롭에서 아무것도 못 꺼내면 왜 안 됐는지와 대안을 알려준다(예전엔 무반응이라 "그냥 안 됨"으로 보였다)
    if (!files.length) { if (announceEmpty) setError(t('chat.dropUnreadable')); return; }
    if (uploading) return;
    setUploading(true); setError('');
    try {
      const uploaded = await uploadAttachments(ws, files, lang); // 보내기 전에 파일마다 10MB 확인, 파일마다 요청 하나 — 한도는 app/lib/upload-limit.mjs 한 곳(2차 M3·4차)
      setAtt((cur) => [...cur, ...uploaded].slice(0, 8));
    } catch (err) {
      setError(t('chat.attachFailed', { msg: failureReason(err, t) }));
    } finally {
      setUploading(false);
    }
  }

  // 작업 폴더 바로 열기 — 설정까지 가지 않고 컴포저에서 등록한다(유건 확정 2026-07-28). 훅·팝오버·칩·버튼의 정본은
  // work-folder.jsx이고 회의실과 공용이다(유건 지시 2026-09-02: 같은 컴포넌트·계약). 데스크톱은 네이티브 픽커,
  // 웹은 경로 입력 폼으로 정직 폴백 — 상세는 그 파일 주석. 고정 실패 문구는 스레드 상단 배너(setError)로.
  const wf = useWorkFolder({ ws, slug, onError: (m) => setError(m), onPinned: () => inputRef.current?.focus() });

  async function sendMessage(message, attachments = [], extra = {}) { // extra = { quotes, typed } — 인용(#1226: 서버가 quotes를 따로 저장, 합친 글도 같이 보내 옛 서버와 호환)
    // busyRef(최신값)로 판정 — busy(클로저 값)로 판정하면 "비동기 대기 뒤 다시 호출"하는 경로(옛 지금 보내기)에서 실제 정지를
    // 기다렸다가 호출"하는 경로에서, 이 함수 자체가 busy=true였던 그 렌더의 클로저를 그대로 들고 있어
    // 폴링이 끝나도 늘 true로 보여 조용히 return했다(분리 검수 HIGH, 2026-09-24).
    if (!message || busyRef.current || uploading) return false;
    setError(''); setBusy(true); setStage(0);
    // 낙관적 표시 — 서버는 턴이 끝난 뒤에야 저장하므로(route.js appendTurn) 도중엔 이 사본이 사장 글의 유일한 원본이다.
    // 그래서 실패해도 스레드에서 빼지 않는다. 빼면 글이 어디에도 남지 않고 입력창으로 되돌아가 "보낸 게 사라졌다"가 된다.
    const mid = `s${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    turnMidRef.current = mid; // 이 턴에 끼워 넣은 메시지가 실패 표시를 같이 받는 기준
    setThread((t) => [...(t ?? []), { who: 'user', text: message, mid, ts: Date.now(), ...(attachments.length ? { attachments } : {}), ...(extra.quotes?.length ? { quotes: extra.quotes, typed: extra.typed ?? '' } : {}) }]);
    pinRef.current = mid; // 방금 보낸 글을 화면 상단에 붙인다 — 그 아래로 작업 과정·답변이 흐르도록
    pinMidRef.current = mid; // 여백 계산 기준(핀부터 한 화면) — 다음 전송/대화 전환까지 유지
    try {
      const r = await api(`/api/companies/${ws}/chat`, { slug, message, sessionId: sessionRef.current, attachments, ...(extra.quotes?.length ? { quotes: extra.quotes } : {}) });
      sessionRef.current = r.sessionId;
      setTimeout(loadSuggestions, 4000); // 교정 감지는 응답 뒤 백그라운드로 돈다 — 잠시 후 제안을 당겨온다(검수 M2: 마운트 1회뿐이라 그 턴에 칩이 안 떴다)
      // steerFailed — 턴은 답했지만 끼워 넣은 것을 실은 이어진 실행이 실패했다(서버 appendTurn과 같은 규칙으로 그 줄만 실패 → 재전송 버튼)
      const steerMiss = (m) => m.steerOfMid === mid && r.steerFailed?.texts?.some((x) => String(x).startsWith(m.text));
      setThread((t) => [...t.map((m) => (m.mid === mid ? { ...m, failed: undefined } : steerMiss(m) ? { ...m, failed: r.steerFailed.reason || 'failed' } : m)), { who: 'crew', text: r.reply, handover: r.handover, artifacts: r.artifacts, ts: Date.now(), ...(r.fellBack ? { fellBack: r.fellBack } : {}), ...(r.modelFallback ? { modelFallback: r.modelFallback } : {}), ...(r.traceId ? { traceId: r.traceId } : {}), ...(r.runner ? { runner: r.runner } : {}), ...(r.model ? { model: r.model } : {}), ...(r.usage ? { usage: r.usage } : {}), ...(Number.isFinite(r.ms) ? { ms: r.ms } : {}) }]); // 폴백·모델 강등 안내 즉시 표시(검수 M1)
      if (r.traces) setTraceIdx((cur) => ({ ...cur, ...r.traces })); // 방금 끝난 턴의 작업 과정 — 답 아래 접힌 줄을 바로
      window.dispatchEvent(new Event('argo:refresh'));
      return true;
    } catch (err) {
      // 실패 턴도 서버가 보존한다(route.js가 failed·aborted로 appendTurn) — 로컬 사본에 같은 필드를
      // 붙여 서버 사본과 렌더가 일치하게 한다(사유는 원문, 중단은 별도 aborted — 재검수 MEDIUM: 원문이
      // 우연히 'aborted'여도 오판 없음. 라벨은 렌더 시점에 t()로).
      // 서버 저장이 실패했을 때(unsaved)만 폴링 병합이 이 사본을 캐리오버한다(복제 방지 — 검수 HIGH).
      const failed = err?.data?.failed ?? String(err.message);
      const aborted = (err?.data?.aborted ?? (String(err.message) === '중단됨')) ? { aborted: true, cancellationIncomplete: !!err?.data?.cancellationIncomplete } : {};
      const unsaved = err?.data?.saved === true ? {} : { unsaved: true };
      // 실패 코드·출처(route.js가 code/origin으로 응답) — 서버 보존분(failedCode)과 같은 필드명으로 로컬 사본에도(렌더 일치)
      const coded = err?.data?.code ? { failedCode: err.data.code, ...(err.data.origin ? { failedOrigin: err.data.origin } : {}) } : {};
      // 이 턴에 끼워 넣은 메시지(steerOfMid)도 같은 실패로 표시한다 — 서버(appendTurn)도 같이 표시한다
      const traced = err?.data?.traceId ? { traceId: err.data.traceId } : {}; // 실패·중단 턴도 어디서 멈췄는지 작업 과정으로 본다
      if (err?.data?.traces) setTraceIdx((cur) => ({ ...cur, ...err.data.traces }));
      setThread((cur) => (cur ?? []).map((m) => (m.mid === mid ? { ...m, failed, ...coded, ...aborted, ...unsaved, ...traced } : m.steerOfMid === mid ? { ...m, failed, ...coded, ...aborted, ...unsaved } : m)));
      setQueueHeld(true); // 대기열 자동 전송 중지 — 남겨 두고 사장이 판단한다
      return false;
    } finally {
      setBusy(false);
      applyStatus(null); // 내 턴 종료 — 마지막 partial·진행 중 단계 목록이 완성 답변과 겹쳐 보이지 않게 즉시 내린다(끝난 기록은 답 아래 접힌 줄로)
    }
  }

  async function sendSessionMsg(target, raw) {
    setError('');
    try {
      const r = await api(`/api/companies/${ws}/session-msg`, { room: slug, to: target.to, message: target.message });
      if (r.line) setThread((cur) => [...(cur ?? []), r.line]); // B의 답은 폴링이 카드로 가져온다
      return true;
    } catch (err) {
      setInput(raw); // 보낸 글을 잃지 않게 입력창으로 되돌린다
      const code = err?.data?.code;
      setError(['DUP', 'NOT_FOUND', 'TOO_LONG', 'AMBIGUOUS', 'TREE_CAP'].includes(code) ? t(`chat.session.err.${code}`, { name: target.toName }) : t('chat.session.err.generic', { msg: String(err.message) }));
    }
  }

  async function send(e) {
    e?.preventDefault();
    // 전송 버튼 경로에서도 '/' 커맨더 우선 — '/new' 같은 명령 토큰이 크루에게 전송되지 않게
    if (slashMatches.length) { runSlash(slashMatches[Math.min(slashIdx, slashMatches.length - 1)]); return; }
    const typed = input.trim();
    const quotedItems = annotItems;
    const quoted = quotesBlock(annotItems);
    const message = quoted ? (typed ? `${quoted}\n\n${typed}` : quoted) : typed;
    if (!message) return;
    // 업로드가 끝나기 전에 보내면 그 시점의 att에는 올라가는 중인 파일이 없다 — 첨부 없이 나가고
    // 완료분은 다음 메시지용 칩으로 남는다(사장은 함께 보냈다고 믿는다). 버튼은 disabled로 막혀
    // 있었지만 Enter 경로가 그걸 우회했다(분리 검수 2026-08-03 M-3).
    if (uploading) return;
    const attachments = att;
    histIdx.current = -1; // 히스토리로 불러온 지시를 전송했으면 탐색 위치 초기화
    // `@다른크루 내용` = 세션 메시지 — 이 크루의 턴은 만들지 않으므로 답변 중이어도 대기열을 거치지 않는다(첨부는 아직 싣지 않는다)
    // 인용을 붙였어도 받는 크루는 사람이 친 말(typed)의 맨 앞 @로 가린다 — 합친 글은 인용 머리줄이 앞이라 @를 못 찾았다(독립 검수 낮음). 인용은 뒤에 붙여 함께 보낸다
    const target = !attachments.length ? parseSessionTarget(typed, crewList, slug) : null;
    if (target?.ambiguous) { setError(t('chat.session.err.AMBIGUOUS', { name: target.name })); return; } // 이름이 겹친다 — 입력은 그대로 두고 slug로 고르게
    if (target) { setInput(''); const ok = await sendSessionMsg(quoted ? { ...target, message: `${target.message}\n\n${quoted}` } : target, typed); if (ok && quoted) setAnnotItems([]); return; } // 실패하면 인용 칩은 그대로 남는다
    setInput(''); setAtt([]); if (quoted) setAnnotItems([]);
    if (!attachments.length && isStopCommand(message)) {
      setQueueHeld(true);
      if (working) { await abortTurn(); return; }
    }
    // 답변 중이면 스레드가 아니라 대기열로 간다 — 첨부 칩과 같은 물건이라 ✕로 뗄 수 있다.
    // (uploading은 대기열로 보내지 않는다: 업로드가 안 끝난 첨부가 실려 나간다)
    if (busy) { setQueue((q) => [...q, { qid: `q${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text: message, attachments }]); return; }
    await sendMessage(message, attachments, quotedItems.length ? { quotes: quotedItems.map((a) => ({ text: a.quote, ...(a.note ? { note: a.note } : {}), ...(a.fromMsgTs ? { fromMsgTs: a.fromMsgTs } : {}) })), typed } : {});
  }

  // 대기열 배출 — 턴이 **성공으로** 끝난 뒤에만 다음 지시를 보낸다.
  // 실패·중단이면 queueHeld가 true라 여기서 멈추고 대기열이 화면에 남는다(자동 발사 금지).
  // steering 가드 — 바로 보내기 요청이 도는 사이 턴이 끝나면, 서버가 이미 받은 항목을 여기서 새 턴으로 또 보낸다(중복).
  // 응답을 본 뒤 steerQueued가 대기열에서 빼거나(전달됨) 남긴다(못 받음 → 이 효과가 다시 돌아 평소대로 보낸다).
  useEffect(() => {
    if (busy || uploading || queueHeld || steering || !queue.length) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    sendMessage(next.text, next.attachments ?? []);
    // 잠금은 **여기서만** 풀린다(그리고 "지금 보내기"). 예전엔 sendMessage 진입부에서 풀어,
    // 잠긴 대기열을 두고 사장이 무관한 지시를 하나 보내면 그 턴이 끝나는 순간 대기열 전체가
    // 저 혼자 나갔다(분리 검수 2026-08-03 M-1). 잠금 안내는 busy 중엔 보이지도 않는다.
    // eslint 규칙은 no-undef 단일 게이트(#191)라 deps 경고는 없다 — 의도적으로 busy·queue만 본다
  }, [busy, uploading, queueHeld, steering, queue]);

  // 사장의 정지 버튼 — 진행 중 턴(내 턴·루틴·메신저발 모두)을 멈춘다
  const [aborting, setAborting] = useState(false);
  async function abortTurn() {
    if (aborting) return;
    setQueueHeld(true); // Hold immediately, even when the provider finishes successfully during cancellation.
    setAborting(true);
    try { await api(`/api/companies/${ws}/chat/abort`, { slug, source: busy ? 'chat' : liveStage?.source }); } catch (e) { setError(String(e.message)); }
    finally { setAborting(false); }
  }

  // 바로 보내기(끼워 넣기, 유건 요청 2026-09-29) — 대기열에 둔 지시를 답변을 멈추지 않고 지금 작업 중인 크루에게 전달한다.
  // 서버가 러너별로 싣는다(SDK·네이티브는 다음 모델 호출에, codex app-server는 turn/steer, 한 번 실행하고 끝나는 CLI는
  // 실행 직후 같은 턴에서 이어 실행). 받을 실행이 없으면(steered:false — 이미 끝남) 대기열에 남겨 평소대로 다음 턴으로 간다.
  async function steerQueued(q) {
    if (steering || !busyRef.current) return;
    setSteering(q.qid);
    try {
      const r = await api(`/api/companies/${ws}/chat/steer`, { slug, message: q.text, attachments: q.attachments ?? [] });
      if (r.steered) {
        setQueue((cur) => cur.filter((x) => x.qid !== q.qid));
        // 서버 순서는 원래 지시 → 끼워 넣은 것들 → 답(appendTurn). 응답이 턴의 답보다 늦게 오면 끝에 붙이면 답 뒤로 가므로,
        // 그 턴의 지시(mid)와 앞서 끼워 넣은 줄 바로 뒤에 넣는다(검수 8).
        const mid = turnMidRef.current;
        const steered = { who: 'user', text: q.text, ts: Date.now(), steerOfMid: mid, ...(q.attachments?.length ? { attachments: q.attachments } : {}) };
        setThread((cur) => {
          const list = cur ?? [];
          let at = list.findIndex((m) => m.mid === mid);
          if (at < 0) return [...list, steered];
          while (list[at + 1]?.steerOfMid === mid) at += 1;
          return [...list.slice(0, at + 1), steered, ...list.slice(at + 1)];
        });
      } else { setSteerNotice(t('chat.queue.steerLater')); setTimeout(() => setSteerNotice(''), 6000); } // 무반응 금지 — 받을 실행이 없으면 대기열에 남아 답이 끝난 뒤 나간다
    } catch (e) { setError(String(e.message)); }
    finally { setSteering(''); }
  }

  // 메시지 복사 — 잠깐 "복사됨"으로 바뀌는 피드백
  const [copied, setCopied] = useState(-1);
  function copyMsg(i, text) {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(i);
      setTimeout(() => setCopied((c) => (c === i ? -1 : c)), 1500);
    }).catch(() => {});
  }

  // 분할 패널 가용 여부 — 밴드의 '옆에 열기' 노출 조건(검수 MEDIUM-1). 판정은 SplitPane 렌더·회의실 진입로와
  // 공용 훅(split-alive) 하나 — 실뷰포트 축(CSS @media와 같은 질의의 여집합, 2R LOW-1) + 표시 배율 축.
  // 여기서 따로 판정하면 패널과 진입로의 축이 다시 갈라진다.
  const splitAlive = useSplitAlive();

  // 인용(옛 빨간펜) — 답변 글을 드래그하면 그 자리에 「인용」 단추가 뜨고, 누르면 한 줄 코멘트를 적어 입력창 위에 차곡차곡 쌓는다.
  // 보내기 한 번에 쌓인 인용 + 입력창 글을 함께 보낸다(유건 2026-12-08 「하이라이트 하면 '인용' 버튼 뜨면서 … 한 번에 인용 보낼 수 있도록」).
  const [annotItems, setAnnotItems] = useState([]); // [{quote, note}] — 입력창 위 인용 더미
  const [quotePop, setQuotePop] = useState(null);   // { quote, x, y, writing } — 선택 자리에 뜬 인용 단추·입력
  const [noteDraft, setNoteDraft] = useState('');
  function resetAnnot() { setAnnotItems([]); setQuotePop(null); setNoteDraft(''); }
  useEffect(() => {
    if (viewing) return undefined;
    const onUp = (e) => {
      if (e.target.closest?.('.quote-pop')) return;
      setTimeout(() => {
        const s = window.getSelection?.();
        const text = String(s ?? '').replace(/\s+/g, ' ').trim();
        const node = s?.anchorNode?.parentElement;
        if (!text || !s.rangeCount || !node?.closest?.('.msg-crew .msg-wrap > .card')) { setQuotePop((q) => (q?.writing ? q : null)); return; }
        const r = s.getRangeAt(0).getBoundingClientRect();
        setNoteDraft('');
        const ts = Number(node.closest('.msg-wrap')?.dataset.ts) || null;
        setQuotePop({ quote: text.slice(0, 240), x: r.left + r.width / 2, y: r.top, writing: false, fromMsgTs: ts });
      }, 0);
    };
    const onKey = (e) => { if (e.key === 'Escape') setQuotePop(null); };
    document.addEventListener('mouseup', onUp); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mouseup', onUp); document.removeEventListener('keydown', onKey); };
  }, [viewing]);
  function addAnnot() {
    if (!quotePop?.quote) return;
    setAnnotItems((cur) => [...cur, { quote: quotePop.quote, note: noteDraft.trim(), fromMsgTs: quotePop.fromMsgTs }].slice(0, 12));
    setQuotePop(null); setNoteDraft('');
    window.getSelection?.()?.removeAllRanges?.();
    inputRef.current?.focus();
  }
  /** 쌓인 인용을 메시지 머리로 — 코멘트가 없으면 인용만(본문 지시가 이어진다) */
  function quotesBlock(items) {
    if (!items.length) return '';
    const body = items.map((a, j) => `${j + 1}. > ${a.quote}${a.note ? `\n   → ${a.note}` : ''}`).join('\n\n');
    return `${t('chat.quote.msgHead')}\n\n${body}`;
  }


  async function newChat() {
    if (busy) return;
    // 현재 대화는 서버(resetThread)가 .archive로 적재한 뒤 비우므로 비파괴 — 확인창 없이 바로 새 대화.
    // window.confirm은 Tauri 데스크톱 웹뷰에서 막혀 무동작(버튼이 안 열리던 원인) → 제거. 파괴적 액션만 DangerModal.
    // 결과 확인 — 실패한 DELETE를 성공처럼 비우면 다음 폴이 옛 대화를 되살렸다(검증 추가 항목, 2026-10-05). 실패면 화면을 그대로 두고 안내한다.
    const ok = await fetch(`/api/companies/${ws}/chat?slug=${encodeURIComponent(slug)}`, { method: 'DELETE' }).then((r) => r.ok, () => false);
    if (!ok) { setError(t('chat.newChatFail')); return; }
    setThread([]); sessionRef.current = null; setError(''); setThreadTitle(null); // 새 대화 = 위임 제한 켜짐(서버 resetThread와 같은 규칙)
    setViewing(null); setArchMsgs(null); resetAnnot(); pinMidRef.current = null; spacerHRef.current = 0;
    loadSessions(); // 방금 넘긴 대화가 좌측 레일에 적재된다
  }

  // '/' 커맨더 — 입력이 슬래시 토큰 하나일 때만 발동(문장 속 '/'는 일반 텍스트로 그대로 전송).
  // 클로드코드 커맨더와 같은 문법: 입력창 위로 열리는 세로 드롭업, ↑↓ 이동·Enter 실행(유건 지시 2026-07-21).
  // 후보 = 내장 명령 + 회사 스킬(/스킬명 → 사용 지시 삽입) + 사용자 별칭(/별칭 → 저장된 지시 삽입).
  const SLASH_CMDS = [
    { id: 'new', aliases: ['new', '새대화'], label: t('chat.newChat'), run: () => newChat() },
    { id: 'card', aliases: ['card', '카드'], label: t('chat.card'), run: () => setCardOpen(true) },
    { id: 'panel', aliases: ['panel', '작업', 'files', '파일'], label: t('crew.panel.open'), run: () => setPanelOpen(true) },
    // 주 화면 이동 명령은 패널(embedded)에서는 제공하지 않는다 — 패널이 주 화면 URL을 바꾸면 안 된다.
    // 이동은 keepSide로 — 생 router.push는 ?side=를 떨어뜨려 옆에 열어 둔 보조 패널이 닫힌다(레이아웃 내부 링크 규약과 동일)
    ...(embedded ? [] : [
      { id: 'memory', aliases: ['memory', '기억', 'vault'], label: t('nav.memory'), run: () => router.push(keepSide(`/c/${ws}/vault`, window.location.search)) },
      { id: 'room', aliases: ['room', '회의', '회의실'], label: t('nav.room'), run: () => router.push(keepSide(`/c/${ws}/room`, window.location.search)) },
      { id: 'deck', aliases: ['deck', '데크', 'home'], label: t('nav.deck'), run: () => router.push(keepSide(`/c/${ws}`, window.location.search)) },
    ]),
  ];
  const slashToken = !viewing ? input.match(/^\/(\S*)$/) : null;
  const slashQ = slashToken ? slashToken[1].toLowerCase() : '';
  // 회사 스킬 — 커맨더를 처음 여는 순간 1회 로드(마켓 GET의 installedSkills 재사용)
  useEffect(() => {
    if (!slashToken || skillCmds !== null) return;
    api(`/api/companies/${ws}/market`).then((d) => setSkillCmds(d.installedSkills ?? [])).catch(() => setSkillCmds([]));
  }, [slashToken, skillCmds, ws]);
  // 후보 계산은 회의실 커맨더와 공유하는 순수 매처(slash-match.mjs) — 문법·순서·접두 매칭의 정본은 한 곳
  const slashMatches = slashToken ? matchSlash(input, { builtins: SLASH_CMDS, aliases, skills: skillCmds ?? [], skillInsert: (s) => t('chat.cmd.skillPrefix', { name: s.title }) }) : [];
  const [slashIdx, setSlashIdx] = useState(0);
  useEffect(() => { setSlashIdx(0); }, [slashQ, slashToken?.[0]]);
  const sm = useSessionMention({ input, setInput, crew: crewList, selfSlug: slug, disabled: !!viewing, onPicked: () => inputRef.current?.focus() });
  const slashPanelRef = useRef(null);
  const slashWrapRef = useRef(null);
  const slashNatW = useRef(0);
  const [slashClamp, setSlashClamp] = useState({ shift: 0, maxW: 0 });
  useIsoLayoutEffect(() => {
    if (!slashToken) { setSlashClamp({ shift: 0, maxW: 0 }); slashNatW.current = 0; return; }
    const measure = () => {
      if (!slashWrapRef.current || !slashPanelRef.current) return;
      if (!slashNatW.current) slashNatW.current = slashPanelRef.current.offsetWidth;
      setSlashClamp(dropUpClamp(slashWrapRef.current.getBoundingClientRect(),
        document.documentElement.clientWidth, slashNatW.current));
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('argo:zoom', measure);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('argo:zoom', measure); };
  }, [!!slashToken]);
  function runSlash(cmd) {
    histIdx.current = -1;
    if (cmd.kind === 'builtin') { setInput(''); cmd.run(); }
    else setInput(cmd.insert); // 별칭·스킬 = 지시 텍스트 삽입(바로 전송하지 않는다 — 사장이 덧붙여 보냄)
    inputRef.current?.focus();
  }
  // 별칭 저장/삭제 — company.json.aliases(PUT). 낙관 반영 없이 서버 정본을 다시 받는다(단순 유지).
  async function saveAliases(next) {
    setAliases(next);
    try {
      await fetch(`/api/companies/${ws}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ aliases: next }),
      });
    } catch { /* 실패해도 다음 로드에서 서버 정본으로 복구 */ }
  }

  // 없는 크루 — 회사 없음 화면과 같은 문구·링크 패턴. 입력창을 그리지 않는다(UX-A07: 'nobody에게 지시하기'가 열렸다)
  if (crewMissing) return (
    <div className="empty" style={{ marginTop: 40, display: 'grid', gap: 10, justifyItems: 'center' }}>
      <span>{t('chat.crewMissing')}</span>
      {embedded
        ? <button type="button" className="btn sm" onClick={onClose}>{t('common.close')}</button>
        : <Link href={`/c/${ws}`} style={{ color: 'var(--primary-strong)', fontWeight: 700 }}>{t('chat.crewMissingBack')}</Link>}
    </div>
  );

  return (
    // 세션레일(216, 좌측 원위치) + 채팅 컬럼(나머지 전체). 채팅은 .thread를 컬럼 전체폭으로 두고 안쪽 레인만 중앙정렬 →
    // 스크롤바는 컬럼 우측 끝에 고정되고 메시지는 중앙 레인에 담긴다(가장 LLM다운 형태).
    // embedded(보조 패널): 세션 레일 없이 채팅 컬럼만, 높이는 패널 본문을 가득(패널이 sticky·고정 높이).
    <div className={embedded ? undefined : 'chat-cols'} style={embedded
      ? { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignItems: 'start', height: '100%', minHeight: 0 }
      : undefined}>
      {/* 주 화면 그리드 기하(레일 216px + 본문 열, 높이 calc, marginBottom -70)는 .chat-cols(globals) —
          컨테스트와 공용이고, 폰 폭(≤560px)의 레일 스택 전환을 CSS가 인라인과 싸우지 않고 하기 위함. */}
      {/* 세션 레일 — 대화가 여기 적재된다. 무템플릿 grid는 트랙이 max-content로 자라 긴 제목이 폭을 밀어낸다 — minmax(0,1fr) 고정.
          sticky·폭 216은 .chat-cols > .side-rail(globals) — 폰 폭에서 static·전폭 스택으로 뒤집힌다 */}
      {!embedded && <div className="side-rail" tabIndex={-1} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 4 }}>
        <span className="microlabel" style={{ padding: '2px 6px 4px' }}>
          {t('chat.sessions.title')}{sessions.length ? ` · ${sessions.length + 1}` : ''}
        </span>
        <div className="rail-item" style={{ position: 'relative' }}>
          <button className={`nav-item${!viewing ? ' active' : ''}`} style={{ width: '100%', textAlign: 'left', cursor: 'pointer', paddingRight: 30 }} onClick={() => openSession(null)}>
            <span style={{ minWidth: 0 }}>
              {/* 사장이 이름을 붙였으면 그 이름을 — '현재 대화'는 이름 없을 때의 기본 라벨일 뿐 */}
              <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{threadTitle || t('chat.sessions.current')}</span>
              <span className="nav-sub">{thread?.length ? t('chat.sessions.msgs', { n: thread.length }) : t('chat.newSession')}</span>
            </span>
          </button>
          <span className="rail-actions" style={{ position: 'absolute', right: 5, top: 7, display: 'flex' }}>
            <button type="button" title={t('chat.sessions.rename')} aria-label={t('chat.sessions.rename')}
              onClick={(e) => { e.stopPropagation(); setRenameSess({ id: null, title: threadTitle, gist: '' }); }}
              style={{ display: 'grid', placeItems: 'center', width: 22, height: 22, border: 0, background: 'transparent', color: !viewing ? 'var(--primary-fg)' : 'var(--fg-3)', cursor: 'pointer', borderRadius: 6 }}>
              <Icon name="edit" size={12} />
            </button>
          </span>
        </div>
        {sessions.map((s) => {
          const active = viewing === s.id;
          // 활성 행 배경은 골드(--primary)라 골드 핀이 묻힌다 — 활성이면 온-골드 전경색(--primary-fg)으로 대비 확보.
          // 인라인 색이 .nav-item.active svg CSS를 특이도로 이기므로 여기서 활성 분기해야 실제로 바뀐다.
          const pinColor = active ? 'var(--primary-fg)' : 'var(--primary)';
          const actColor = active ? 'var(--primary-fg)' : 'var(--fg-3)';
          return (
          <div key={s.id} className="rail-item" style={{ position: 'relative' }}>
            <button className={`nav-item${active ? ' active' : ''}`} style={{ width: '100%', textAlign: 'left', cursor: 'pointer', paddingRight: 66 }} onClick={() => openSession(s.id)}>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12.5, fontWeight: 600 }}>
                  {/* 고정 표식 — 상시 노출(hover 아니어도) so 어느 대화가 고정됐는지 한눈에 */}
                  {s.pinned && <Icon name="pin" size={11} style={{ flex: 'none', color: pinColor }} />}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title || gistLabel(s.gist, t) || t('chat.sessions.untitled')}</span>
                </span>
                <span className="nav-sub">{new Date(s.ts).toLocaleDateString('sv-SE')} · {t('chat.sessions.msgs', { n: s.count })}</span>
              </span>
            </button>
            {/* 호버 시 노출 — 고정 토글 / 대화명 편집 / 삭제(보관함으로) */}
            <span className="rail-actions" style={{ position: 'absolute', right: 5, top: 7, display: 'flex', gap: 1 }}>
              <button type="button" title={s.pinned ? t('chat.sessions.unpin') : t('chat.sessions.pin')} aria-label={s.pinned ? t('chat.sessions.unpin') : t('chat.sessions.pin')}
                onClick={(e) => { e.stopPropagation(); doTogglePin(s); }}
                style={{ display: 'grid', placeItems: 'center', width: 22, height: 22, border: 0, background: 'transparent', color: s.pinned ? pinColor : actColor, cursor: 'pointer', borderRadius: 6 }}>
                <Icon name="pin" size={12} />
              </button>
              <button type="button" title={t('chat.sessions.rename')} aria-label={t('chat.sessions.rename')}
                onClick={(e) => { e.stopPropagation(); setRenameSess(s); }}
                style={{ display: 'grid', placeItems: 'center', width: 22, height: 22, border: 0, background: 'transparent', color: actColor, cursor: 'pointer', borderRadius: 6 }}>
                <Icon name="edit" size={12} />
              </button>
              <button type="button" title={t('chat.sessions.delete')} aria-label={t('chat.sessions.delete')}
                onClick={(e) => { e.stopPropagation(); setTrashSess(s); }}
                style={{ display: 'grid', placeItems: 'center', width: 22, height: 22, border: 0, background: 'transparent', color: actColor, cursor: 'pointer', borderRadius: 6 }}>
                <Icon name="trash" size={12} />
              </button>
            </span>
          </div>
          );
        })}
        {sessions.length === 0 && <span style={{ fontSize: 11.5, color: 'var(--fg-3)', padding: '2px 6px', lineHeight: 1.5 }}>{t('chat.sessions.empty')}</span>}
      </div>}
    <div
      // 열 잠금 minmax(0,1fr) — 무템플릿 grid의 암묵 auto 열은 자식 min-content(컴포저 textarea 고유폭
      // 144px + 전송 버튼 등 = 212px 실측)만큼 부풀어, 폰 폭(360px, 본문 트랙 98px)에서 .thread·.empty·
      // .input-bar가 문서 가로 넘침 100px을 만들었다(#350 회의실과 같은 함정 — 한 층 아래).
      // 행은 embedded·주 화면 공통 'auto 1fr auto' + 자식별 명시 gridRow — display:none 아이템은 행이
      // 접히는 게 아니라 그리드 배치에서 아예 빠지므로, 자동배치에 맡기면 밴드가 숨는 주 화면(>900px)에서
      // 스레드·컴포저가 1·2행으로 당겨져 컴포저가 1fr을 먹고 상단으로 떠오른다(분리 검수 실측: 빈 대화
      // 입력바 top 264 vs 정상 798). 명시 배치는 아이템 존재 여부와 무관하게 행을 지킨다.
      className="chat-body"
      style={{ width: '100%', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: 'auto 1fr auto', minHeight: 0, position: 'relative' }}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
    >
      {dragOver && <div className="drop-overlay">{t('chat.dropHere')}</div>}
      {/* 크루 컨트롤은 타이틀바 슬롯으로 — 콘텐츠 위 스티키 밴드 대신 topbar에 상주(테마 무관) */}
      {slotEl && createPortal(
        <>
          <span className="nav-sub" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{agent?.role}</span>
          {sessionRef.current ? (
            <span className="pill ok" style={{ flex: 'none' }}><span className="dot" />{t('chat.sessionOngoing')}</span>
          ) : (
            <span className="pill" style={{ flex: 'none' }}><span className="dot" />{t('chat.newSession')}</span>
          )}
          <button className="btn sm" style={{ flex: 'none' }} onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen} data-panel-toggle>{t('crew.panel.open')}</button>
          <button className="btn sm" style={{ flex: 'none' }} onClick={() => setCardOpen(true)}>{t('chat.card')}</button>
          <button className="btn sm" style={{ flex: 'none' }} onClick={newChat} disabled={busy || !(thread?.length)}>{t('chat.newChat')}</button>
          {/* 슬롯의 '옆에 열기'도 밴드와 같은 게이트 — 패널 사망 축에 표시 배율이 더해져(useSplitAlive) 넓은 셸에서도
              패널이 죽을 수 있다(배율 2 × 1280). 죽은 패널로 보내는 진입로는 무언 실패. */}
          {splitAlive && (
            <SideOpenMenu crews={crewList.filter((c) => c.slug !== slug)}
              onPick={(s) => router.replace(withSide(`${window.location.pathname}${window.location.search}`, sideParam({ type: 'crew', key: s })))} />
          )}
        </>,
        slotEl,
      )}
      {/* 컨트롤 밴드 — embedded(보조 패널): 항상 인라인(패널엔 topbar가 없다). 주 화면: 좁은 셸에서 CSS
          (.crew-phone-band)로 등장해 위 topbar 포털을 대체한다 — 슬롯의 축소 불가 컨트롤들이 검색·도크를
          덮던 것(실측 561px에서도 306px 흘러넘침)의 수용처.
          '옆에 열기'는 **분할 패널이 실제로 살아 있을 때만** 넣는다(안 될 버튼 노출 금지 원칙). 판정 축이
          둘로 갈렸던 것이 검수 MEDIUM-1: 패널 사망은 @media(max-width:899px) = **실뷰포트**인데, 밴드 전환은
          data-narrow-shell = **상단바 넘침 측정**이라, 배율 z>1처럼 실뷰포트는 넓은데 상단바만 넘치는
          상황에서 패널은 살아 있는데 진입로만 사라졌다. splitAlive(실뷰포트 기준)로 그 축을 맞춘다. */}
      {/* 임베드(옆에 열기)에서는 이 밴드를 그리지 않는다 — 역할은 패널 헤더(split-head)가 크루명 옆에 보이고,
          세션·카드·새 대화 뱃지는 패널에서 불필요(유건 2026-09-02). 주 화면 밴드(≤900px 수용처)는 그대로. */}
      {!embedded && (
      <div className="crew-phone-band"
        style={{ gridRow: 1, alignItems: 'center', gap: 8, minWidth: 0, padding: '8px 0 6px' }}>
        <span className="nav-sub" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{agent?.role}</span>
        {sessionRef.current ? (
          <span className="pill ok" style={{ flex: 'none' }}><span className="dot" />{t('chat.sessionOngoing')}</span>
        ) : (
          <span className="pill" style={{ flex: 'none' }}><span className="dot" />{t('chat.newSession')}</span>
        )}
        {!embedded && <button className="btn sm" style={{ flex: 'none' }} onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen} data-panel-toggle>{t('crew.panel.open')}</button>}
        <button className="btn sm" style={{ flex: 'none' }} onClick={() => setCardOpen(true)}>{t('chat.card')}</button>
        <button className="btn sm" style={{ flex: 'none' }} onClick={newChat} disabled={busy || !(thread?.length)}>{t('chat.newChat')}</button>
        {!embedded && splitAlive && (
          <SideOpenMenu crews={crewList.filter((c) => c.slug !== slug)}
            onPick={(s) => router.replace(withSide(`${window.location.pathname}${window.location.search}`, sideParam({ type: 'crew', key: s })))} />
        )}
      </div>
      )}

      <div className={`thread${showDown ? ' has-down' : ''}`} ref={threadRef} style={{ gridRow: 2, overflowY: 'auto', minHeight: 0 }}>
        {/* 안쪽 레인만 중앙정렬 — .thread(스크롤 컨테이너)는 컬럼 전체폭이라 스크롤바가 우측 끝에 고정된다.
            레인 래퍼가 flex 컬럼이어야 메시지 간 gap·유저버블 우측정렬(align-self)이 유지된다(.thread의 flex를 이 레인이 이어받음). */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20, width: '100%', maxWidth: LANE, margin: '0 auto' }}>
        {thread === null && (
          <><Skeleton h={46} w="60%" /><Skeleton h={90} /></>
        )}
        {!viewing && thread?.length === 0 && !busy && (
          <div className="empty fade-up">
            {agent?.tone && <p style={{ marginBottom: 6, color: 'var(--fg-2)' }}>"{agent.tone}"</p>}
            {t('chat.firstPrompt')}
          </div>
        )}
        {(() => { const all = (viewing ? archMsgs : thread) ?? []; const hidden = Math.max(0, all.length - shown); return hidden > 0 && (
          <button type="button" className="btn sm" style={{ alignSelf: 'center' }} onClick={() => setShown((n) => n + THREAD_STEP)}>
            {t('chat.showEarlier', { n: Math.min(hidden, THREAD_STEP), total: hidden })}
          </button>
        ); })()}
        {(() => { const all = (viewing ? archMsgs : thread) ?? []; const base = Math.max(0, all.length - shown); return all.slice(base).map((m, k) => { const i = base + k; return (
          isSessionCard(m) ? <SessionMsgCard key={i} m={m} t={t} ws={ws} /> : inboundKind(m) ? (
            /* 바깥에서 들어온 글(메신저·루틴·쪽지·위임·결재 결과) — 출처 줄 + 앞 2줄 요약 카드, ▾로 본문 전체(inbound-card.jsx) */
            <InboundCard key={i} m={m} wsId={ws} />
          ) : m.who === 'user' ? (
            <div key={i} className="msg-wrap fade-up" style={{ alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '75%' }}
              ref={(el) => { if (!m.mid) return; if (el) msgRefs.current.set(m.mid, el); else msgRefs.current.delete(m.mid); }}>
              <div className="msg-user" style={{ alignSelf: 'auto', maxWidth: '100%', whiteSpace: 'pre-wrap', ...(m.failed ? { opacity: 0.72 } : {}) }}>
                {m.attachments?.length > 0 && (
                  <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: m.text ? 8 : 0 }}>
                    {m.attachments.map((a, j) => a.isImage ? (
                      <img key={j} className="att-thumb" src={`/api/companies/${ws}/files?rel=${encodeURIComponent(a.rel)}`} alt={a.name} />
                    ) : (
                      <span key={j} className="att-chip" style={{ borderColor: 'var(--primary-fg-line)', background: 'transparent', color: 'inherit' }}>
                        <Icon name="clip" size={11} /><span className="name">{a.name}</span>
                      </span>
                    ))}
                  </span>
                )}
                {(() => { const qv = m.quotes?.length ? { quotes: m.quotes, typed: m.typed } : parseQuoted(m.text); return qv ? (<>
                  <span className="msg-quotes">
                    {qv.quotes.map((q, j) => (
                      <span key={j} className="msg-quote"><span className="msg-quote-no">{j + 1}</span><span className="msg-quote-q">{q.text}</span>{q.note && <span className="msg-quote-n">{q.note}</span>}</span>
                    ))}
                  </span>
                  {qv.typed && <UserText text={qv.typed} />}
                </>) : <UserText text={m.text} />; })()}
              </div>
              {/* 실패한 턴 — 글은 스레드에 그대로 두고 사유와 재시도만 붙인다(호버로 숨지 않게 항상 표시) */}
              {m.failed && !viewing && (
                <div className="msg-fail">
                  {/* failed는 코드/원문 — 표시 문구는 여기서 사전(t)으로. 서버 보존분·로컬 사본 공통 */}
                  {/* failedCode(error-class.mjs 표) — 원문 대신 "할 일"을 먼저(불변식 C). 코드 없음/미상·이 버전 사전에 없는 코드는 종전 원문 표시 */}
                  {/* 코드 안내는 행동 지시가 뒤에 오므로 줄바꿈 허용(검수 LOW: EN 한 줄 말줄임이 "switch to an API key in S…"에서 잘림) */}
                  {/* 원문도 말줄임 대신 줄바꿈(최대 3줄) — 한 줄 말줄임이 다음 행동("연결한 뒤 다시 …")을 잘랐다(UX-A02). 전체 원문은 title */}
                  <span className="msg-fail-text" style={{ ...(m.cancellationIncomplete || failCodeKey(m.failedCode, hasMsg) || isNoRunnerFailure(m.failed) ? {} : { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }) }} title={m.failed}>{m.cancellationIncomplete ? t('chat.cancelIncomplete') : m.aborted ? t('chat.aborted') : failCodeKey(m.failedCode, hasMsg) ? t(failCodeKey(m.failedCode, hasMsg), { msg: m.failed }) : isNoRunnerFailure(m.failed) ? t('chat.fail.no_runner') : t('chat.turnFailed', { msg: m.failed })}</span>
                  {!m.aborted && isNoRunnerFailure(m.failed) && (
                    <Link href={`/c/${ws}/settings?ai=1`} className="msg-fail-btn">{t('chat.fail.openAi')}</Link>
                  )}
                  <button type="button" className="msg-fail-btn" disabled={busy || uploading}
                    onClick={() => sendMessage(m.text, m.attachments ?? [])}>{t('chat.resend')}</button>
                </div>
              )}
              {m.failed && m.traceId && <TraceSummary ws={ws} slug={slug} id={m.traceId} sum={traceIdx[m.traceId]} />}
              {/* 보낸 시각 — 조용하게(작은 글씨·옅은 색), 오늘이면 시:분·이전 날짜면 날짜까지(유건 요청 2026-09-21) */}
              {m.ts && <span className="mono msg-time" style={{ fontSize: 10.5, color: 'var(--fg-3)', padding: '0 4px' }}>{fmtMsgTime(lang, m.ts)}</span>}
              <div className="msg-actions">
                <button type="button" onClick={() => copyMsg(i, m.text)}>{copied === i ? t('chat.copied') : t('chat.copy')}</button>
                {!viewing && <button type="button" disabled={busy || uploading} onClick={() => sendMessage(m.text, m.attachments ?? [])}>{t('chat.resend')}</button>}
              </div>
            </div>
          ) : (
            <div key={i} className="msg-crew fade-up">
              <Avatar name={agent?.name} sm />
              <div className="msg-wrap" data-ts={m.ts || undefined}>
                {/* 폴백 투명화(P2) — 크루가 다른 러너로 답한 사실을 그 자리에서 알린다. reason:
                    auth = 인증 실패 자가치유(재연결 안내), unavailable = 지정 러너 미연결/소진. */}
                {m.fellBack && (
                  /* microlabel 금지 — text-transform: uppercase가 러너명을 GROK/CLAUDE로 왜곡한다
                     (기억 그래프 microlabel 함정과 동일 계열, 이번 라이브 검증에서 재발 적발). */
                  <p style={{ margin: '0 0 4px', fontSize: 11.5, color: 'var(--fg-2)' }}>
                    {t(m.fellBack.reason === 'auth' ? 'chat.fellBack.auth' : 'chat.fellBack.unavailable',
                      { from: RUNNER_LABELS[m.fellBack.from] ?? m.fellBack.from, to: RUNNER_LABELS[m.fellBack.to] ?? m.fellBack.to })}
                  </p>
                )}
                {/* 모델 강등 고지(불변식 D) — 지정 모델이 이 러너에 없어 기본 모델로 답한 사실. 종전엔 조용히 강등됐다. */}
                {m.modelFallback && (
                  <p style={{ margin: '0 0 4px', fontSize: 11.5, color: 'var(--fg-2)' }}>
                    {t(m.modelFallback.source === 'company' ? 'chat.modelFallbackCompany' : 'chat.modelFallback', { wanted: m.modelFallback.wanted, runner: RUNNER_LABELS[m.modelFallback.runner] ?? m.modelFallback.runner })}
                  </p>
                )}
                {/* 작업 과정 — 답 위에 접힌 한 줄(Claude Code·Codex처럼 생각·도구 → 답 순서, 유건 2026-12-08). 이 기기에 남은 기록만(traceIdx에 있을 때) */}
                {m.traceId && <TraceSummary ws={ws} slug={slug} id={m.traceId} sum={traceIdx[m.traceId]} />}
                <div className="card" style={{ minWidth: 0, padding: '13px 16px' }}
                  onCopy={(e) => {
                    // ponytail: 다크 모드에서 크루 답변 드래그 복사 → 붙여넣으면 흰 글씨라 안 보임
                    // (제보 2026-08-07 ref a4f29a7d). 렌더된 HTML의 color:white가 실리기 때문.
                    // 선택 텍스트만 plain으로 넘기면 서식이 안 따라간다.
                    const sel = window.getSelection()?.toString();
                    if (sel) { e.clipboardData.setData('text/plain', sel); e.preventDefault(); }
                  }}>
                  {/* 루프 회차 답 끝의 판정 표지(LOOP: …)는 엔진용 — 화면에서만 뺀다(저장·판정 그대로) */}
                  <Markdown text={crewReplyText(all[i - 1], m)} wsId={ws} ver={m.ts} />
                  {m.handover && (
                    <Link className="memo-chip" href={`/c/${ws}/vault?doc=${encodeURIComponent(m.handover.rel)}`}>
                      <Icon name="memory" size={12} />
                      {t('chat.recordedInMemory')}
                      {m.handover.linked?.length > 0 && <span>{t('chat.linkedMemories', { n: m.handover.linked.length })}</span>}
                    </Link>
                  )}
                  {/* 이 턴에 만든 문서 — 만든 자리에서 바로 연다(md=뷰어, 그 외=다운로드).
                      "문서 생성했는데 Finder로 폴더까지 찾아가야 하나요" 고객 신고(2026-07-20)의 근본 대응.
                      눈 토글 = 인라인 미리보기(2026-07-31) — 채팅을 떠나지 않고 그 자리에서 본다. */}
                  {m.artifacts?.length > 0 && <ArtifactChips ws={ws} rels={m.artifacts} />}
                </div>
                {/* 답 아래 한 줄 — 에이미 .msg-actions(복사 · 이 차례 복사 · 러너 · 모델 · 걸린 시간 · 시각), 늘 보인다(유건 2026-12-08 「챗 UI를 이렇게」).
                    러너·모델은 답 기록에 있을 때만(m.runner·m.model — 백엔드가 답 저장 때 남김), 시간은 이 기기 작업 기록 요약에서. */}
                {(() => {
                  const sum = m.traceId ? traceIdx[m.traceId] : null;
                  const ms = Number.isFinite(m.ms) ? m.ms : sum?.ms;
                  const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
                  const meta = [m.runner && (RUNNER_LABELS[m.runner] ?? m.runner), m.model, ms >= 1000 ? fmtTraceDur(t, ms) : null, Number.isFinite(m.usage?.in) ? t('chat.meta.sent', { n: tok(m.usage.in) }) : null, Number.isFinite(m.usage?.out) ? t('chat.meta.recv', { n: tok(m.usage.out) }) : null, m.ts ? fmtMsgTime(lang, m.ts) : null].filter(Boolean).join(' · ');
                  const q = all[i - 1]?.who === 'user' ? (all[i - 1].typed ?? all[i - 1].text ?? '') : '';
                  return (
                    <div className="msg-actions msg-actions-crew">
                      <button type="button" className="msg-act" aria-label={t('chat.copyAnswer')} title={t('chat.copyAnswer')} onClick={() => copyMsg(i, m.text)}>
                        <Icon name={copied === i ? 'check' : 'copy'} size={14} />
                      </button>
                      {q && (
                        <button type="button" className="msg-act" aria-label={t('chat.copyTurn')} title={t('chat.copyTurn')}
                          onClick={() => copyMsg(`t${i}`, `**${t('chat.me')}**\n\n${q}\n\n**${agent?.name ?? ''}**\n\n${m.text}\n`)}>
                          <Icon name={copied === `t${i}` ? 'check' : 'copyTurn'} size={14} />
                        </button>
                      )}
                      {meta && <span className="msg-meta">{meta}</span>}
                    </div>
                  );
                })()}
              </div>
            </div>
          )); }); })()}
        {!viewing && pendings.map((p) => { const high = approvalExpandDefault(p); return (
          <div key={p.id} className="msg-crew fade-up">
            <Avatar name={agent?.name} sm />
            <div className="card" style={{ padding: '13px 16px', minWidth: 0, flex: 1, borderColor: 'var(--accent)' }}>
              <div className="microlabel" style={{ marginBottom: 6, color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 8 }}>
                {p.kind === 'capability' ? t('chat.approval.capTitle') : t('chat.approval.pendingTitle')}
                {/* 고위험 표시 — 메신저 Slip과 같은 신호(재사용한 approvalRisk), 새 판정 없음(분리 검수 M-1) */}
                {high && <span className="chip danger">{t('chat.approval.highBadge')}</span>}
              </div>
              {/* 위임 흐름 표기 — 이 카드가 누구의 결재인지(이 크루가 위임한 동료의 요청 / 위임받아 진행 중) */}
              {p.slug !== slug ? (
                <div style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: '-2px 0 6px' }}>{t('chat.approval.viaDelegate', { name: p.crewName ?? p.slug })}</div>
              ) : p.from ? (
                <div style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: '-2px 0 6px' }}>{t('chat.approval.fromNote', { name: p.fromName ?? p.from })}</div>
              ) : null}
              {/* 쉬운 문장화(유건 확정 2026-09-26) — 크루가 목적·할 일·필요한 것을 채웠으면 그 세 줄을 먼저 보이고
                  원래 action/reason은 "명령 보기" 접힘으로(고위험이면 기본 펼침 — 분리 검수 M-1). 하나도 안 채웠으면(폴백) 기존 카드 그대로. */}
              {p.plain && (p.plain.purpose || p.plain.task || p.plain.need) ? (
                <>
                  {p.plain.purpose && <div style={{ fontSize: 13.5, marginTop: 2 }}><b>{t('chat.approval.plain.purpose')}</b> {p.plain.purpose}</div>}
                  {p.plain.task && <div style={{ fontSize: 13.5, fontWeight: 650, marginTop: 2 }}><b style={{ fontWeight: 650 }}>{t('chat.approval.plain.task')}</b> {p.plain.task}</div>}
                  {p.plain.need && <div style={{ fontSize: 12.5, color: 'var(--fg-2)', marginTop: 2 }}><b>{t('chat.approval.plain.need')}</b> {p.plain.need}</div>}
                  <details open={high} style={{ marginTop: 8 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 11.5, color: 'var(--fg-3)' }}>{t('chat.approval.plain.raw')}</summary>
                    {/* 부가 정보로 보이게 — 고정폭·작게·흐리게(제목처럼 보이지 않게, 분리 검수 LOW) */}
                    <div style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 400, color: 'var(--fg-2)', marginTop: 6 }}>{p.action}</div>
                    {p.reason && <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: '4px 0 0', lineHeight: 1.55 }}>{p.reason}</p>}
                  </details>
                </>
              ) : (
                <>
                  <div style={{ fontSize: 13.5, fontWeight: 650 }}>{p.action}</div>
                  {p.reason && <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: '4px 0 0', lineHeight: 1.55 }}>{p.reason}</p>}
                </>
              )}
              {!approvalOwnerMayDecide(p) ? (
                // 조직 관리자가 정하는 고위험 결재 — 데크 카드와 같은 판정(F8). 여기서 누르면 서버가 항상 거절했다
                <p style={{ margin: '11px 0 0', fontSize: 12, color: 'var(--fg-2)' }}>{t('deck.approvalAdminOnlyHint')}</p>
              ) : (
              <div style={{ display: 'flex', gap: 8, marginTop: 11 }}>
                <button className="btn btn-primary sm" disabled={!!resolving} onClick={() => resolvePending(p.id, true)}>
                  {resolving === p.id ? <Spinner size={12} /> : (p.kind === 'capability' ? t('chat.approval.yes') : t('common.approve'))}
                </button>
                <button className="btn sm" disabled={!!resolving} onClick={() => resolvePending(p.id, false)}>
                  {p.kind === 'capability' ? t('chat.approval.no') : t('common.reject')}
                </button>
              </div>
              )}
            </div>
          </div>
        ); })}
        {!viewing && working && (
          <div className="msg-crew">
            <Avatar name={agent?.name} sm />
            <div className="card" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 9, flex: 1, minWidth: 0 }}>
              {/* 크루가 이미 말한 부분 — 완료를 기다리지 않고 흘러 들어온다(스트리밍 체감) */}
              {/* 생각 — 모델 사고(thinking) 뒤 1500자, 접이식(회의실 발언 카드와 같은 계약 — turn-status thought) */}
              {/* 작업 과정 — 생각·도구·실행 중인 작업이 차례로 쌓인다(Claude Code·Codex처럼). 누르면 입력·결과(앞 20줄 + 더 보기)가 펼쳐진다 */}
              <LiveTrace ws={ws} slug={slug} trace={liveTrace} />
              {/* 기록이 없을 때(옛 서버·다른 프로세스 턴)만 예전 '생각' 접이식 — 기록이 있으면 생각은 위 목록의 단계로 보인다 */}
              {liveStage?.thought && !liveTrace?.steps?.length && (
                <details style={{ marginBottom: 2 }}>
                  <summary style={{ fontSize: 11, color: 'var(--fg-3)', cursor: 'pointer' }}>{t('room.thought')}</summary>
                  <div style={{ fontSize: 12, color: 'var(--fg-3)', whiteSpace: 'pre-wrap', borderLeft: '2px solid var(--border)', paddingLeft: 8, marginTop: 4 }}>{liveStage.thought}</div>
                </details>
              )}
              {liveStage?.partial && (
                <div style={{ color: 'var(--fg-2)', fontSize: 13 }}><Markdown text={liveStage.partial} wsId={ws} /></div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--fg-2)', fontSize: 13, minWidth: 0 }}>
                <ArgoSpinner size={15} />
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {/* 출처 배지 — 회의실 발언(source==='room')임을 밝힌다. 회의실에서 돌던 턴이 1:1 화면에만 사고 과정으로 보여
                      "어디서 뭘 하는지" 어긋나던 것(유건 제보 2026-09-06). 회의가 끝나면 상태 파일과 함께 사라진다. */}
                  {liveStage?.source === 'room' && (
                    <span style={{ fontSize: 10, fontWeight: 650, color: 'var(--primary)', border: '1px solid var(--primary)', borderRadius: 999, padding: '0 6px', marginRight: 7, verticalAlign: 'middle' }}>{t('chat.inRoom')}</span>
                  )}
                  {t('chat.stageEllipsis', { stage: liveStage ? stageLabel(t, liveStage.stage, liveStage.detail) : WAIT_STAGES[stage] })}
                  {liveStage?.detail && liveStage.stage !== 'runner' && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)', marginLeft: 8 }}>{liveStage.detail}</span>
                  )}
                </span>
                <span style={{ flex: 1 }} />
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--fg-3)', fontVariantNumeric: 'tabular-nums', flex: 'none' }}>
                  {fmtElapsed(elapsed)}
                </span>
                <button type="button" className="btn sm" style={{ flex: 'none' }} disabled={aborting} onClick={abortTurn}>
                  {aborting ? <Spinner size={11} /> : t('chat.stop')}
                </button>
              </div>
            </div>
          </div>
        )}
        {error && <p style={{ fontSize: 13, color: 'var(--danger)' }}>{error}</p>}
        {/* 비용 지킴이(리서치 접목 C) — 대화가 길수록 매 턴 지난 대화 전체가 다시 들어가 비용이
            커진다(resumeSession 구조·긴 세션 = 비용 1위 요인). 문턱은 렌더 창(60건)과 정합.
            새 대화는 기존 newChat 재사용 — 비파괴 적재 + vault 기억 승계라 흐름이 끊기지 않는다. */}
        {/* 크루 길들이기 제안 — 판단은 AI(반복 감지), 결정은 사장(기억/넘기기). 채택 = 전 크루 자동 반영 */}
        {!viewing && ruleSuggest && !busy && (
          <div className="fade-up" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--fg-2)', padding: '4px 0' }}>
            <span>{t('chat.ruleSuggest.notice', { n: ruleSuggest.count })} <b style={{ color: 'var(--fg)' }}>“{ruleSuggest.rule}”</b></span>
            <button type="button" className="btn sm btn-primary" style={{ flex: 'none' }} onClick={() => decideRule('adopt')}>{t('chat.ruleSuggest.adopt')}</button>
            <button type="button" className="btn sm" style={{ flex: 'none' }} onClick={() => decideRule('dismiss')}>{t('chat.ruleSuggest.dismiss')}</button>
          </div>
        )}
        {!viewing && (thread?.length ?? 0) >= THREAD_WINDOW && !busy && (
          <div className="fade-up" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--fg-2)', padding: '4px 0' }}>
            <span>{t('chat.longSession.notice', { n: thread.length })}</span>
            <button type="button" className="btn sm" style={{ flex: 'none' }} onClick={newChat}>{t('chat.longSession.newChat')}</button>
          </div>
        )}
        {/* 하단 여백 — 방금 보낸 글을 화면 상단까지 밀어올릴 스크롤 여유. 높이는 스크롤 효과(⓪)가
            "핀부터 한 화면"이 되도록 필요분만 잡는다(고정 100vh 금지 — 빈 공간이 남아 "무한 스크롤" 신고).
            style에 ref 사본을 쓰는 이유는 spacerHRef 선언부 주석 참조(remount 클램프 점프 방지). */}
        {!viewing && <div key="turn-spacer" ref={spacerRef} aria-hidden style={{ flex: 'none', height: spacerHRef.current }} />}
        <div ref={endRef} />
        </div>
      </div>

      {viewing ? (
        <div className="card card-float" style={{ gridRow: 3, width: '100%', maxWidth: LANE, margin: '12px auto 0', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5, color: 'var(--fg-2)' }}>
          <Icon name="doc" size={13} /> {t('chat.sessions.readonly')}
          <span style={{ flex: 1 }} />
          <button className="btn btn-primary sm" disabled={busy} onClick={resumeViewing}>{t('chat.sessions.resume')}</button>
          <button className="btn sm" onClick={() => openSession(null)}>{t('chat.sessions.back')}</button>
        </div>
      ) : (
      // 하단 고정 행(grid auto) — 스레드는 위 1fr 행에서 자체 스크롤되므로 컴포저는 겹침 없이 항상 하단. sticky·스크림 불필요(스크롤 시 입력창 뒤로 콘텐츠가 비치던 버그 제거).
      <div style={{ gridRow: 3, width: '100%', maxWidth: LANE, margin: '0 auto', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8, position: 'relative' }}>
        {/* 맨 아래로 — 입력창 바로 위 가운데. 누르면 대화 끝으로 부드럽게 내려가고, 바닥에 닿으면 사라진다 */}
        {showDown && (
          <button type="button" className="to-bottom" aria-label={t('chat.toBottom')} data-tip={t('chat.toBottom')}
            onClick={() => { const el = threadRef.current; if (!el) return; atBottomRef.current = true; el.scrollTo({ top: contentBottom(el) - el.clientHeight, behavior: 'smooth' }); }}>
            <Icon name="arrowDown" size={16} />
          </button>
        )}
        {(att.length > 0 || uploading) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {att.map((a, i) => (
              <span key={i} className="att-chip">
                <Icon name="clip" size={11} />
                <span className="name">{a.name}</span>
                <button type="button" onClick={() => setAtt((c) => c.filter((_, j) => j !== i))} aria-label={t('common.delete')}>✕</button>
              </span>
            ))}
            {uploading && <span className="att-chip"><Spinner size={11} /> {t('chat.uploading')}</span>}
          </div>
        )}
        {/* '/' 커맨더 드롭업 — 클로드코드 커맨더 문법(입력창 위 세로 목록, ↑↓ 이동·Enter 실행).
            위치 기준은 이 relative 래퍼(입력바). 별칭 행은 ✕로 삭제, 하단 고정 행으로 새 별칭 등록. */}
        <div ref={slashWrapRef} style={{ position: 'relative' }}>
        <SessionMentionPanel sm={sm} t={t} />
        {slashToken && (
          <div ref={slashPanelRef} className="card card-float" role="listbox" style={{
            position: 'absolute', bottom: 'calc(100% + 8px)', left: slashClamp.shift, zIndex: 40,
            minWidth: slashClamp.maxW ? Math.min(320, slashClamp.maxW) : 320,
            maxWidth: slashClamp.maxW ? Math.min(slashClamp.maxW, 480) : undefined, maxHeight: 320, overflowY: 'auto', padding: 6,
            boxShadow: 'var(--shadow-float)',
          }}>
            <div className="microlabel" style={{ padding: '4px 8px 2px' }}>{t('chat.commands')}</div>
            {slashMatches.map((c, i) => (
              <div key={c.key} style={{ position: 'relative' }}>
                <button type="button" role="option" aria-selected={i === slashIdx}
                  onClick={() => runSlash(c)} onMouseEnter={() => setSlashIdx(i)}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                    background: i === slashIdx ? 'var(--card-2)' : 'none', border: 0, borderRadius: 7,
                    cursor: 'pointer', padding: '6px 8px', fontSize: 12.5, color: 'var(--fg)',
                    paddingRight: c.kind === 'alias' ? 30 : 8 }}>
                  <span className="mono" style={{ flex: 'none', fontWeight: 650 }}>/{c.cmd}</span>
                  <span style={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--fg-3)', fontSize: 11.5 }}>{c.desc}</span>
                  {c.kind !== 'builtin' && (
                    <span className="microlabel" style={{ flex: 'none', fontSize: 9 }}>
                      {c.kind === 'skill' ? t('chat.cmd.skills') : t('chat.cmd.aliases')}
                    </span>
                  )}
                </button>
                {c.kind === 'alias' && (
                  <button type="button" title={t('chat.cmd.aliasDelete')} aria-label={t('chat.cmd.aliasDelete')}
                    onClick={(e) => { e.stopPropagation(); saveAliases(aliases.filter((a) => a.cmd !== c.cmd)); }}
                    style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', display: 'grid', placeItems: 'center', width: 20, height: 20, border: 0, background: 'transparent', color: 'var(--fg-3)', cursor: 'pointer', borderRadius: 5, fontSize: 11 }}>
                    ✕
                  </button>
                )}
              </div>
            ))}
            <div style={{ borderTop: '1px solid var(--border-soft)', margin: '4px 2px 2px' }} />
            <button type="button" onClick={() => setAliasModal(true)}
              style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', background: 'none', border: 0, borderRadius: 7, cursor: 'pointer', padding: '6px 8px', fontSize: 12, color: 'var(--fg-2)' }}>
              ＋ {t('chat.cmd.aliasAdd')}
            </button>
          </div>
        )}
        {/* 작업 폴더 팝오버(work-folder.jsx 공용) — 메인 폼과 중첩되면 invalid HTML이라 형제로 둔다.
            '/' 커맨더와 같은 자리(bottom 100%)라 상호 배타 — 커맨더가 떠 있으면 양보한다 */}
        {wf.open && !slashToken && <WorkFolderPopover wf={wf} />}
        {/* 컴포저 스택 — 입력창 위에 쌓이는 "이번 턴의 맥락": 고정 작업 폴더 + 대기 중인 지시.
            전엔 칩이 줄줄이 옆으로 흐르고 안내 문구·버튼이 그 사이에 끼어 읽는 순서가 없었다.
            한 줄에 하나씩, 왼쪽 아이콘 · 가운데 내용 · 오른쪽 조작으로 세로로 세운다. */}
        {(wf.pinned || queue.length > 0) && (
          <div className="composer-stack" aria-label={queue.length ? t('chat.queue.label', { n: queue.length }) : t('chat.workFolder.open')}>
            {/* 고정된 작업 폴더 — 해제 전까지 매 턴 프롬프트에 "지금 일할 폴더"로 들어간다(줄 표시는 work-folder.jsx 공용) */}
            {wf.pinned && <WorkFolderRow wf={wf} />}
            {/* 대기 중인 지시 — 잘못 넣은 것이 말없이 발사되면 안 되므로 떼는 자리를 항상 같이 둔다 */}
            {queue.map((q) => (
              <div key={q.qid} className="row" title={q.text}>
                <span className="lead"><Icon name="arrow" size={13} /></span>
                <span className="name">{q.text}</span>
                {/* 바로 보내기 — 답변 중(내 턴)일 때만. 멈추지 않고 지금 작업 중인 크루에게 전달한다(steerQueued) */}
                {busy && (
                  <button type="button" className="btn sm" style={{ flex: 'none' }} disabled={!!steering}
                    title={t('chat.queue.steerHint')} onClick={() => steerQueued(q)}>
                    {steering === q.qid ? <Spinner size={11} /> : t('chat.queue.steer')}
                  </button>
                )}
                <button type="button" className="act" onClick={() => setQueue((cur) => cur.filter((x) => x.qid !== q.qid))}
                  aria-label={t('chat.queue.remove')} title={t('chat.queue.remove')}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
            {/* 자동 전송이 멈춘 상태(실패·중단 턴 또는 새로고침 복원) — 이유를 적고 사장이 직접 보낸다.
                이 자리가 없으면 대기열은 영영 못 나가고 지우는 것 말고 길이 없다. */}
            {queue.length > 0 && steerNotice && <div className="note"><span className="name">{steerNotice}</span></div>}
            {queue.length > 0 && queueHeld && !busy && (
              <div className="note">
                <span className="name">{t('chat.queue.held')}</span>
                <button type="button" className="btn sm" style={{ flex: 'none' }} onClick={() => setQueueHeld(false)}>{t('chat.queue.sendNow')}</button>
              </div>
            )}
          </div>
        )}
        <form onSubmit={send} className="input-bar chat-input" style={{ background: 'var(--card-2)', alignItems: 'flex-end', borderRadius: 22 }}>
          {annotItems.length > 0 && (
            <div className="quote-stack" aria-label={t('chat.quote.stack')}>
              {annotItems.map((a, j) => (
                <div key={j} className="quote-chip">
                  <span className="quote-chip-q">{a.quote}</span>
                  {a.note && <span className="quote-chip-n">{a.note}</span>}
                  <button type="button" aria-label={t('chat.quote.remove')} onClick={() => setAnnotItems((c) => c.filter((_, k) => k !== j))}><Icon name="plus" size={12} style={{ transform: 'rotate(45deg)' }} /></button>
                </div>
              ))}
            </div>
          )}
          <input hidden multiple type="file" ref={fileRef} onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
          {/* 답변 중에도 입력창을 잠그지 않는다 — 보내면 대기열로 간다(placeholder가 그 사실을 말한다).
              잠가 두던 동안 사장은 생각난 것을 적어 둘 수도, 방향을 틀 수도 없었다. */}
          <textarea suppressHydrationWarning
            ref={inputRef}
            rows={1}
            placeholder={busy ? t('chat.queue.placeholder') : t('chat.inputPlaceholder', { name: agent?.name ?? t('chat.crewFallback') })}
            value={input}
            onChange={(e) => { histIdx.current = -1; setInput(e.target.value); }}
            onKeyDown={onInputKeyDown}
            onPaste={(e) => { if (e.clipboardData?.files?.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }}
            autoFocus
          />
          <button className="btn btn-primary btn-icon" disabled={uploading || (!input.trim() && !annotItems.length)} aria-label={busy ? t('chat.queue.add') : t('chat.send')}>
            <Icon name="send" size={15} />
          </button>
          <div className="composer-tools" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 4, padding: '0 6px', minHeight: 18 }}>
              {/* 폴더·클립 한 묶음(유건 지시 2026-07-28). 순서는 폴더 → 클립.
                  간격의 지배 변수는 gap이 아니라 **버튼 폭**이다(.btn.btn-icon 34px에 아이콘 14px라
                  gap 0이어도 글리프 사이 20px). 그래서 이 둘만 26px로 좁힌다 → 글리프 간격 12px.
                  폴더 아이콘은 translateY(-0.18px) — 클립 잉크가 viewBox 중심보다 0.31단위 위에
                  그려져 있어(실측 cy 11.69 vs 12.0) 박스를 맞춰도 폴더가 내려가 보인다. 그 차이만 상쇄. */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 0, flex: 'none' }}>
                {/* 작업 폴더 열기(work-folder.jsx 공용) — 러너별 한계는 툴팁으로 정직 표기(runnerNote 재사용) */}
                {/* 에이미 composer-bar 순서(유건 2026-12-08): 첨부 → 작업 폴더(이름 보임) → 권한 */}
                <button type="button" className="btn btn-icon sm ce-clip" style={{ border: 0, flex: 'none', width: 30, color: 'var(--fg-2)' }}
                  onClick={() => fileRef.current?.click()} disabled={busy} aria-label={t('chat.attach')} title={t('chat.attach')}>
                  <Icon name="clip" size={15} />
                </button>
                <WorkFolderButton wf={wf} disabled={busy} labeled />
                <PermissionSelect ws={ws} slug={slug} disabled={busy} />
              </div>
            {/* 오른쪽 — 잔여 한도 게이지(이 크루가 쓰는 러너의 구독 한도가 있을 때만, K92) + 모델 버튼 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
              <LimitGauge limit={limits.find((l) => l.runner === (sel.runner || autoRunnerId))} />
              <ModelSelect runners={runners} sel={sel} onChange={saveRunner} disabled={busy} />
              <EffortSelect runners={runners} sel={sel} onChange={saveRunner} disabled={busy} autoRunnerId={autoRunnerId} />
              <RunnerSelect ws={ws} runners={runners} sel={sel} onChange={saveRunner} disabled={busy} />
            </div>
          </div>
          {/* 도구 줄(폴더·첨부·위임·한도·모델)은 입력 카드 안 아래 줄 — 에이미 composer-bar와 같은 자리(2026-12-08).
              다른 테마에서는 CSS가 카드 밖 아래 줄처럼 보이게 한다(globals.css .chat-input). */}
        </form>
        {quotePop && typeof document !== 'undefined' && createPortal(
          <div className={`quote-pop${quotePop.writing ? ' writing' : ''}`} style={{ left: quotePop.x, top: quotePop.y }} onMouseDown={(e) => { if (!quotePop.writing) e.preventDefault(); }}>
            {!quotePop.writing ? (
              <button type="button" className="quote-pop-btn" onClick={() => setQuotePop((q) => ({ ...q, writing: true }))}>
                <Icon name="doc" size={13} />{t('chat.quote')}
              </button>
            ) : (
              <div className="quote-pop-form">
                <span className="quote-pop-q">{quotePop.quote}</span>
                <input autoFocus value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} placeholder={t('chat.quote.notePh')}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addAnnot(); } }} />
                <button type="button" className="quote-pop-add" onClick={addAnnot}>{t('chat.quote.add')}</button>
              </div>
            )}
          </div>, document.body)}
        </div>
      </div>
      )}

      {aliasModal && (
        <AliasModal
          onSave={(cmd, text) => { saveAliases([...aliases.filter((a) => a.cmd !== cmd), { cmd, text }]); setAliasModal(false); }}
          onClose={() => setAliasModal(false)}
        />
      )}

      {cardOpen && (
        <CardPanel
          agent={agent}
          agentName={agent?.name}
          ws={ws}
          slug={slug}
          onEdited={() => api(`/api/companies/${ws}`).then((d) => {
            const a = d.agents.find((x) => x.slug === slug); if (!a) return;
            setAgent(a); setSel({ runner: a.runner || '', model: a.model || '', effort: a.effort || '' });
          }).catch(() => {})}
          runners={runners}
          autoRunnerId={autoRunnerId}
          sel={sel}
          onRunnerChange={saveRunner}
          onClose={() => setCardOpen(false)}
          // 해고 후 데크 복귀 — 옆에 열기 패널(?side=)은 유지하되, 열린 패널이 방금 해고한 이 크루면 떨군다(사라진 크루를
          // 가리키는 패널을 끌고 가지 않게). 다른 크루·문서 패널은 그대로(분리 검수 2026-09-02 별건 — 조건부 처방).
          onFired={() => { window.dispatchEvent(new Event('argo:refresh')); if (embedded) onClose?.(); else router.push(keepSideExcept(`/c/${ws}`, window.location.search, { type: 'crew', key: slug })); }}
        />
      )}

      {panelOpen && (
        <aside className="crew-drawer" role="dialog" aria-label={t('crew.panel.title')}>
          <div className="crew-drawer-tabs">
            <button type="button" className={`crew-tab${panelTab === 'tasks' ? ' active' : ''}`} onClick={() => setPanelTab('tasks')}>{t('crew.panel.tab.tasks')}</button>
            <button type="button" className={`crew-tab${panelTab === 'files' ? ' active' : ''}`} onClick={() => setPanelTab('files')}>{t('crew.panel.tab.files')}</button>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn sm" onClick={() => setPanelOpen(false)}>{t('crew.panel.close')}</button>
          </div>
          <div className="crew-drawer-body">
            {panelTab === 'tasks' && (() => {
              const run = panelTasks?.running ?? [];
              const rec = panelTasks?.recent ?? [];
              if (!run.length && !rec.length) return <div className="crew-drawer-empty">{t('crew.panel.tasks.empty')}</div>;
              return (
                <>
                  {run.map((r) => (
                    <div key={r.slug} className="task-row">
                      <ArgoSpinner size={14} />
                      <span className="t-main">
                        <span className="t-title">{stageLabel(t, r.stage, r.detail)}</span>
                        <span className="t-sub mono">{r.stage === 'runner' ? '' : (r.detail || '')}</span>
                      </span>
                    </div>
                  ))}
                  {rec.length > 0 && <div className="microlabel" style={{ padding: '10px 12px 4px' }}>{t('crew.panel.tasks.recent')}</div>}
                  {rec.map((e, i) => (
                    <Link key={e.ts ?? i} className="task-row" href={`/c/${ws}/activity`}>
                      <span style={{ width: 6, height: 6, borderRadius: 999, flex: 'none', background: e.ok ? 'var(--ok)' : 'var(--danger)' }} aria-hidden="true" />
                      <span className="t-main"><span className="t-title">{gistLabel(e.gist, t) || t(`tasks.type.${e.type}`)}</span></span>
                    </Link>
                  ))}
                </>
              );
            })()}
            {panelTab === 'files' && (() => {
              const files = ((viewing ? archMsgs : thread) ?? []).flatMap((m) => m.attachments ?? []);
              if (!files.length) return <div className="crew-drawer-empty">{t('crew.panel.files.empty')}</div>;
              return (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '6px 8px' }}>
                  {files.map((a, i) => a.isImage ? (
                    <a key={i} href={`/api/companies/${ws}/files?rel=${encodeURIComponent(a.rel)}`} target="_blank" rel="noopener noreferrer">
                      <img className="att-thumb" src={`/api/companies/${ws}/files?rel=${encodeURIComponent(a.rel)}`} alt={a.name} />
                    </a>
                  ) : (
                    <a key={i} className="att-chip" href={`/api/companies/${ws}/files?rel=${encodeURIComponent(a.rel)}`} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>
                      <Icon name="clip" size={11} /><span className="name">{a.name}</span>
                    </a>
                  ))}
                </div>
              );
            })()}
          </div>
        </aside>
      )}

      {renameSess && (
        <InputModal
          title={t('chat.sessions.renameTitle')}
          defaultValue={renameSess.title || renameSess.gist || ''}
          placeholder={t('chat.sessions.renamePh')}
          confirmLabel={t('common.save')}
          onConfirm={doRenameSess}
          onClose={() => setRenameSess(null)}
        />
      )}
      {trashSess && (
        <ConfirmModal
          title={t('chat.sessions.deleteTitle')}
          description={t('chat.sessions.deleteConfirm')}
          confirmLabel={t('chat.sessions.deleteDo')}
          tone="danger"
          onConfirm={doTrashSess}
          onClose={() => setTrashSess(null)}
        />
      )}
    </div>
    </div>
  );
}

/** '/' 커맨더 별칭 등록 — 이름(/명령) + 지시 내용 두 칸. window.prompt 금지(Tauri 웹뷰 무동작) — 인앱 모달. */
function AliasModal({ onSave, onClose }) {
  const { t } = useLang();
  useScrollLock();
  const [cmd, setCmd] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const cmdOk = /^[a-z0-9가-힣_-]{1,24}$/i.test(cmd.trim());
  const submit = () => { if (cmdOk && text.trim()) onSave(cmd.trim().toLowerCase(), text.trim()); };
  const field = { padding: '8px 12px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 13, width: '100%' };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'var(--overlay)', display: 'grid', placeItems: 'center', padding: 24 }} onClick={onClose}>
      <div className="card card-float fade-up" style={{ width: 'min(440px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span className="card-title">{t('chat.cmd.aliasAdd')}</span>
          <span className="rule" />
          <button type="button" className="btn sm" onClick={onClose}>{t('common.close')} ESC</button>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'grid', gap: 12 }}>
          <label style={{ display: 'grid', gap: 5 }}>
            <span style={{ fontSize: 12 }}>{t('chat.cmd.aliasName')}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="mono" style={{ color: 'var(--fg-3)' }}>/</span>
              <input suppressHydrationWarning value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder={t('chat.cmd.aliasNamePh')}
                style={field} autoFocus {...imeGuard} />
            </div>
          </label>
          <label style={{ display: 'grid', gap: 5 }}>
            <span style={{ fontSize: 12 }}>{t('chat.cmd.aliasText')}</span>
            <textarea suppressHydrationWarning value={text} onChange={(e) => setText(e.target.value)} rows={4}
              placeholder={t('chat.cmd.aliasTextPh')} style={{ ...field, resize: 'vertical', fontFamily: 'inherit' }} />
          </label>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn sm" onClick={onClose}>{t('common.cancel')}</button>
            <button type="button" className="btn btn-primary sm" disabled={!cmdOk || !text.trim()} onClick={submit}>{t('common.save')}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 채팅바 모델 메뉴 — 텍스트 버튼("Claude Code · Fable 5") 클릭 시 위로 뜨는 팝오버.
    러너를 그룹 헤더로, 그 아래 모델(기본 포함)을 항목으로. 선택 즉시 저장(다음 턴부터 적용). */
/** '옆에 열기 ▾' — 다른 크루 DM을 보조 패널로. ModelMenu와 같은 드롭다운 룩(card-float). 주 화면 topbar 전용. */
function SideOpenMenu({ crews, onPick }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const panelRef = useRef(null);
  const naturalW = useRef(0); // 패널 자연 폭(CSS px) — 상한 적용 전 1회 실측(상한 걸린 뒤 재측정하면 자연 폭을 잃는다)
  // 좌우 클램프 — 이 메뉴는 상단바 슬롯(왼쪽)에만 있을 땐 오른쪽 여유가 넉넉해 안 뚫렸는데,
  // 밴드(줄바꿈 flex)로 내려오면서 트리거가 오른쪽 끝에 설 수 있게 됐다(분리 검수 2R MEDIUM-1 처방의
  // 부수 노출 — 실측: 배율 2 × 1424에서 패널 right 1441 > clientWidth 1424 → 문서 가로 스크롤 17px).
  // 처방은 DropUp(#359)에서 굳힌 측정형 시프트를 그대로 쓴다. layout effect인 이유도 같다 —
  // useEffect면 클램프 전 자연 폭 프레임이 실제로 문서 폭을 늘린다.
  const [clamp, setClamp] = useState({ shift: 0, maxW: 0 });
  useIsoLayoutEffect(() => {
    if (!open) { setClamp({ shift: 0, maxW: 0 }); naturalW.current = 0; return; }
    const measure = () => {
      if (!boxRef.current || !panelRef.current) return;
      if (!naturalW.current) naturalW.current = panelRef.current.offsetWidth;
      setClamp(dropUpClamp(boxRef.current.getBoundingClientRect(), document.documentElement.clientWidth, naturalW.current));
    };
    measure();
    const away = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    // 열린 채 배율·창 크기가 바뀌면 시프트가 낡아 결함이 되돌아온다(#359 F2와 같은 이유)
    window.addEventListener('resize', measure);
    window.addEventListener('argo:zoom', measure);
    return () => {
      document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc);
      window.removeEventListener('resize', measure); window.removeEventListener('argo:zoom', measure);
    };
  }, [open]);
  return (
    <div ref={boxRef} style={{ position: 'relative', flex: 'none' }}>
      <button type="button" className="btn sm" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" title={t('split.openCrew')}>
        <Icon name="split" size={12} /> {t('split.dual')} <span aria-hidden style={{ display: 'inline-flex' }}><Icon name="chevron" size={12} strokeWidth={2} /></span>
      </button>
      {open && (
        <div ref={panelRef} className="card card-float" role="menu" style={{ position: 'absolute', top: 'calc(100% + 6px)', left: clamp.shift, zIndex: 40, minWidth: 200, maxWidth: clamp.maxW || undefined, maxHeight: 320, overflowY: 'auto', padding: 6, boxShadow: 'var(--shadow-float)' }}>
          {crews.length === 0 && <div style={{ padding: '6px 8px', fontSize: 12, color: 'var(--fg-3)' }}>{t('split.noCrew')}</div>}
          {crews.map((c) => (
            <button key={c.slug} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(c.slug); }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', background: 'none', border: 0, borderRadius: 7, cursor: 'pointer', padding: '6px 8px', fontSize: 12.5, color: 'var(--fg)' }}>
              <Avatar name={c.name} sm />
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}<span className="nav-sub">{c.role}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 잔여 한도 게이지(K92, 유건 지시 2026-09-22) — 입력줄 모델 버튼 옆 작은 막대(두 창 중 높은 사용률). 마우스를 올리거나
    포커스·탭하면 위로 뷰박스: 창별 사용률·리셋까지 남은 시간, 1시간 넘은 값이면 "N시간 전 기준". limit이 없으면(API 키·다른 러너·
    아직 기록 없음) 아무것도 그리지 않는다. 값은 회사 API limits(src/runner-limits.mjs) — 문구 키는 옛 데크 상태 줄(deck.limit.*) 그대로. */
function LimitGauge({ limit }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false); // 클릭(터치)으로 연 것 — 마우스가 나가도 닫지 않는다
  const boxRef = useRef(null);
  const tipId = useId(); // 옆에 열기(분할)로 같은 러너 게이지가 둘 떠도 id가 겹치지 않게
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (!boxRef.current?.contains(e.target)) { setOpen(false); setPinned(false); } };
    const esc = (e) => { if (e.key === 'Escape') { setOpen(false); setPinned(false); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!limit?.windows?.length) return null;
  const name = RUNNER_LABELS[limit.runner] ?? limit.runner;
  const top = Math.max(...limit.windows.map((w) => w.pct));
  const span = (mins) => (mins % 1440 === 0 ? t('deck.limit.days', { n: mins / 1440 }) : t('deck.limit.hours', { n: Math.round(mins / 60) }));
  const reset = (ms) => {
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor(ms / 60_000) % 60;
    if (h >= 24) return t('deck.limit.resetDH', { d: Math.floor(h / 24), h: h % 24 });
    return h ? t('deck.limit.resetHM', { h, m }) : t('deck.limit.resetM', { m: Math.max(1, m) }); // 1시간 미만은 "0시간" 없이 분만, 1분 미만도 "1분 후"
  };
  return (
    <div ref={boxRef} style={{ position: 'relative', flex: 'none' }}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => { if (!pinned) setOpen(false); }}>
      <button type="button" aria-label={`${name} ${t('deck.limit.title')} ${top}%`} aria-describedby={open ? tipId : undefined} aria-expanded={open}
        onFocus={() => setOpen(true)} onBlur={() => { if (!pinned) setOpen(false); }}
        onClick={() => { setPinned(!pinned); setOpen(!pinned); }}
        style={{ display: 'grid', placeItems: 'center', height: 18, padding: '0 4px', background: 'none', border: 0, cursor: 'pointer', borderRadius: 5 }}>
        <span className="meter-track" style={{ display: 'block', flex: 'none', width: 28, height: 6 }}>
          <span className="meter-fill" style={{ width: `${Math.min(top, 100)}%`, ...(top >= 90 ? { background: 'var(--danger)' } : {}) }} />
        </span>
      </button>
      {open && (
        <div id={tipId} role="tooltip" className="card card-float" style={{
          position: 'absolute', bottom: 'calc(100% + 6px)', right: 0, zIndex: 40, minWidth: 200, padding: '8px 10px',
          boxShadow: 'var(--shadow-float)', display: 'grid', gap: 4, fontSize: 11.5, color: 'var(--fg-2)', whiteSpace: 'nowrap' }}>
          <span style={{ fontWeight: 650, color: 'var(--fg)' }}>{name} {t('deck.limit.title')}</span>
          {limit.windows.map((w) => (
            <span key={w.mins} className="mono">
              {span(w.mins)} {w.pct}%{w.resetsInMs != null ? ` · ${reset(w.resetsInMs)}` : ''}
            </span>
          ))}
          {limit.ageMs >= 3_600_000 && <span style={{ color: 'var(--fg-3)' }}>{t('deck.limit.stale', { n: Math.floor(limit.ageMs / 3_600_000) })}</span>}
        </div>
      )}
    </div>
  );
}

function ModelMenu({ ws, runners, sel, onChange, disabled }) {
  const { t, lang } = useLang();
  const [open, setOpen] = useState(false);
  const [entered, setEntered] = useState(false); // 두 프레임 마운트 — scale 0.97→1 진입(끊김 없는 transition)
  const boxRef = useRef(null);
  // 메뉴는 버튼 오른쪽 끝에 붙어 왼쪽으로 열린다 — 열 때 버튼 오른쪽 끝까지의 폭을 재서 그 안에서만 넓어지게 한다
  // (긴 모델 이름이 넓은 화면에서는 한 줄로, 좁은 화면(390)에서는 화면 밖으로 나가지 않고 줄바꿈).
  const [maxW, setMaxW] = useState(null);
  const narrow = maxW != null && maxW < 320;
  useEffect(() => {
    if (!open) { setEntered(false); return; }
    const right = boxRef.current?.getBoundingClientRect().right;
    if (right) setMaxW(Math.max(200, Math.floor(right) - 12));
    const raf = requestAnimationFrame(() => setEntered(true));
    const away = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const cur = runners?.find((r) => r.id === sel.runner);
  const curModel = cur?.models?.find((m) => m.id === sel.model);
  // 미지정(자동) 크루는 서버 pickRunner가 고를 첫 연결 러너를 그대로 보여준다 — 'Claude Code' 폴백은
  // Codex/Gemini만 연결한 사용자에게 오표시였다(K2 실사용 신고 2026-07-20). 로딩 중엔 중립 '…'.
  const auto = !sel.runner ? PICK_ORDER.map((id) => runners?.find((r) => r.id === id)).find((r) => r?.authed) : null;
  const base = (cur?.name ?? (runners === null ? '…' : (auto ? `${t('chat.runnerAuto')} · ${auto.name}` : t('chat.runnerAuto'))));
  // 모델 미선택(레거시 크루)이면 러너 이름만 — "기본" 같은 가짜 항목을 만들지 않는다
  const label = sel.model ? `${base} · ${curModel?.label ?? sel.model}` : base;
  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <button type="button" disabled={disabled || runners === null} onClick={() => setOpen((v) => !v)}
        aria-label={t('chat.engineLabel')} aria-expanded={open}
        style={{ background: 'none', border: 0, cursor: 'pointer', padding: '2px 4px', fontSize: 11.5,
          fontFamily: 'var(--mono)', color: 'var(--fg-3)', transition: 'color 150ms ease-out' }}
        onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--fg)'; }}
        onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--fg-3)'; }}>
        {label} <span aria-hidden style={{ display: 'inline-flex' }}><Icon name="chevron" size={12} strokeWidth={2} /></span>
      </button>
      {open && (
        <div className="card card-float" role="menu" style={{
          position: 'absolute', bottom: 'calc(100% + 6px)', right: 0, zIndex: 40,
          width: 'max-content', minWidth: maxW ? Math.min(230, maxW) : 230, maxWidth: maxW ?? 'calc(100vw - 32px)', maxHeight: 320, overflowY: 'auto', padding: 6,
          boxShadow: 'var(--shadow-float)',
          transformOrigin: 'bottom right',
          transform: entered ? 'scale(1) translateY(0)' : 'scale(0.97) translateY(4px)',
          opacity: entered ? 1 : 0,
          transition: 'transform 160ms cubic-bezier(0.23, 1, 0.32, 1), opacity 160ms cubic-bezier(0.23, 1, 0.32, 1)',
        }}>
          {/* 자동 복귀 항목 — 모델을 한 번 지정하면 자동으로 되돌릴 수 없었다(신고 fc105be0: 카드
              패널(RunnerPicker)엔 자동 옵션이 있는데 이 팝오버에만 없어 발견성이 깨졌다). */}
          {/* {...sel} 스프레드 — runner/model만 바꾸고 effort는 보존(검수 LOW: 통째 교체는 카드
              패널의 추론 강도 표시를 '기본'으로 되돌려 보였다. 저장은 PATCH가 보존해 표시만의 문제). */}
          <button type="button" role="menuitemradio" aria-checked={!sel.runner}
            onClick={() => { onChange({ ...sel, runner: '', model: '', effort: normalizeCrewEffort(sel.effort, '', '') }); setOpen(false); }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
              background: !sel.runner ? 'var(--card-2)' : 'none', border: 0, borderRadius: 7,
              cursor: 'pointer', padding: '6px 8px', fontSize: 12.5, color: 'var(--fg)' }}>
            <span style={{ flex: 1 }}>{t('runner.autoOption')}</span>
            {!sel.runner && <span aria-hidden style={{ fontSize: 11, color: 'var(--fg-2)' }}>✓</span>}
          </button>
          {(runners ?? []).filter((r) => !r.hidden || r.id === sel.runner).map((r) => (
            <div key={r.id} style={{ padding: '2px 0' }}>
              <div className="microlabel" style={{ padding: '4px 8px 2px', color: r.authed ? undefined : 'var(--fg-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>{r.name}{r.retired ? ` — ${t('runner.retired')}` : r.hidden ? '' : r.authed ? '' : ` — ${t('runner.needConnect')}`}</span>
                {/* 연결하러 갈 길 — 흐린 항목만 보고 메뉴를 닫던 것(UX-A16). 홈 러너 배너와 같은 주소 */}
                {!r.authed && !r.retired && !r.hidden && ws && (
                  <Link href={`/c/${ws}/settings?ai=1`} style={{ marginLeft: 'auto', textTransform: 'none', color: 'var(--primary-strong)', textDecoration: 'underline', textUnderlineOffset: 2 }}>{t('runner.connectLink')}</Link>
                )}
              </div>
              {(r.models ?? []).map((m) => {
                const active = sel.runner === r.id && (sel.model || '') === m.id;
                // 미연결 러너의 모델은 선택 불가 — 설정에서 연결(키/OAuth) 후에만 활성화
                return (
                  <button key={`${r.id}:${m.id}`} type="button" role="menuitemradio" aria-checked={active}
                    disabled={!r.authed}
                    onClick={() => { onChange({ ...sel, runner: r.id, model: m.id, effort: normalizeCrewEffort(sel.effort, r.id, m.id) }); setOpen(false); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                      background: active ? 'var(--card-2)' : 'none', border: 0, borderRadius: 7,
                      cursor: r.authed ? 'pointer' : 'not-allowed',
                      padding: '6px 8px', fontSize: 12.5, color: r.authed ? 'var(--fg)' : 'var(--fg-3)',
                      opacity: r.authed ? 1 : 0.55 }}>
                    <span style={{ flex: 1, minWidth: 0 }}>{m.label}</span>
                    {/* 접근권 게이트 모델(gated) — 무료 계정은 턴이 죽으므로 이유를 미리 보여준다 (강등 가드가 받쳐줌) */}
                    {m.gated && <span className="microlabel" title={t('runner.gatedBadge')} style={{ fontSize: 9.5, color: 'var(--fg-3)', whiteSpace: 'nowrap' }}>{t(narrow ? 'runner.gatedBadgeShort' : 'runner.gatedBadge')}</span>}
                    {m.free && <span className="microlabel" title={t('runner.freeBadge')} style={{ fontSize: 9.5, color: 'var(--fg-3)', whiteSpace: 'nowrap' }}>{t(narrow ? 'runner.freeBadgeShort' : 'runner.freeBadge')}</span>}
                    {active && <span aria-hidden style={{ fontSize: 11, color: 'var(--fg-2)' }}>✓</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 러너·모델 셀렉터 — 카드 패널 공용. authed=false 러너는 "— 연결 필요" 접미.
    회사 자격(?ws=)이 반영된 카탈로그라 호스트 로그인이 없어도 회사 키가 있으면 authed=true. */
function RunnerPicker({ runners, sel, onChange, disabled, compact }) {
  const { t } = useLang();
  const cur = runners?.find((r) => r.id === sel.runner);
  const runnerLabel = (r) => r.name + (r.retired ? ` — ${t('runner.retired')}` : r.hidden ? '' : r.authed ? '' : ` — ${t('runner.needConnect')}`);
  // 숨김 러너(gemini)는 선택지에서 뺀다(유건 2026-09-03: 선택 불가로 보일 바엔 숨긴다). 현재 값일 때만 남겨 정직 표기.
  const pickable = (runners ?? []).filter((r) => !r.hidden || r.id === sel.runner);
  const box = {
    height: compact ? 28 : 30,
    padding: compact ? '0 7px' : '0 9px',
    background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8,
    outline: 'none', fontSize: compact ? 11.5 : 12, color: 'var(--fg)',
    fontFamily: 'var(--mono)', maxWidth: compact ? 190 : 260,
  };
  const busy = disabled || runners === null;
  return (
    <>
      <select value={sel.runner} disabled={busy} style={box}
        onChange={(e) => {
          const next = runners?.find((r) => r.id === e.target.value);
          // 러너를 바꾸면 그 러너의 첫 모델을 바로 선택 — "기본" 가짜 항목 없이 항상 실제 모델.
          // 지원되는 effort는 유지하고 모델 전용 값은 해제해 저장값과 화면을 맞춘다.
          const runner = e.target.value, model = next?.models?.[0]?.id ?? '';
          onChange({ ...sel, runner, model, effort: normalizeCrewEffort(sel.effort, runner, model) });
        }}>
        {/* 로딩 폴백으로 가짜 Claude 항목을 만들지 않는다 — '' = 자동(첫 연결 러너) */}
        <option value="">{t('runner.autoOption')}</option>
        {pickable.map((r) => (
          <option key={r.id} value={r.id} disabled={!r.authed}>{runnerLabel(r)}</option>
        ))}
      </select>
      {/* 현재 러너가 미연결(레거시)이면 모델 선택도 잠금 — 설정에서 연결 후 활성화 */}
      <select value={sel.model} disabled={busy || (cur && !cur.authed)} style={box}
        onChange={(e) => onChange({ ...sel, model: e.target.value, effort: normalizeCrewEffort(sel.effort, sel.runner, e.target.value) })}>
        {!sel.model && <option value="" disabled>—</option>}{/* 레거시 미선택 크루 표시용 */}
        {(cur?.models ?? []).map((m) => (
          <option key={m.id} value={m.id}>{m.label}{m.gated ? ` — ${t('runner.gatedBadge')}` : m.free ? ` — ${t('runner.freeBadge')}` : ''}</option>
        ))}
      </select>
      {/* 추론 강도(요청 2026-07-25) — Claude(SDK effort)와 Codex(-c model_reasoning_effort, 실측
          2026-07-26)가 지원한다. Gemini CLI엔 해당 옵션이 없고 GLM·Kimi는 SDK 호환 경로로 타 벤더
          엔드포인트에 붙어 보장되지 않으므로 그 러너를 지정하면 감춘다("설정했는데 안 먹는" 거짓 컨트롤 방지).
          자동('')일 때는 노출하되 툴팁으로 어느 러너에서 적용되는지 밝힌다. */}
      {(effortRunnerSupports(sel.runner) || !sel.runner) && (
        <select value={sel.effort ?? ''} disabled={busy} style={box}
          title={sel.runner ? t('runner.effortLabel') : t('runner.effortAutoHint')}
          aria-label={t('runner.effortLabel')}
          onChange={(e) => onChange({ ...sel, effort: e.target.value })}>
          <option value="">{t('runner.effortDefault')}</option>
          {effortLevels(sel.runner, sel.model).map((v) => <option key={v} value={v}>{t(`runner.effort.${v}`)}</option>)}
        </select>
      )}
    </>
  );
}

/** 카드 패널 — 카드가 곧 시스템 프롬프트. 열람·편집·해고(깃헙식 확인). */
/** 능력 범위 원문 해석 — 백엔드 parseScopeList와 동일 계약(''=전체→null, 'none'=[], csv=목록). */
const parseScopeStr = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (s.toLowerCase() === 'none') return [];
  return s.split(',').map((x) => x.trim()).filter(Boolean);
};

/** 능력 범위 그룹 — 칩 토글(켜짐=사용). 설치 목록이 비면 렌더하지 않는다. */
function ScopeGroup({ label, items, value, onToggle, t, onReset }) {
  const cur = parseScopeStr(value);
  // 설치 목록이 비어도 스코프가 남아 있으면(none·옛 csv) 복구 수단은 보여야 한다 — 이전엔 여기서
  // 통째로 미렌더라 'none' 고착을 화면에서 풀 방법이 없었다(탐색 A3-3, 제보 2026-07-31).
  if (!items.length) {
    if (cur === null) return null;
    return (
      <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
        <span className="microlabel">{label} — {t('chat.card.scopeStale')}</span>
        <button type="button" className="chip" onClick={onReset}>{t('chat.card.scopeReset')}</button>
      </div>
    );
  }
  const ids = items.map((i) => i.id);
  const on = new Set(cur ?? ids);
  return (
    <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
      <span className="microlabel">
        {label} · {on.size}/{items.length}{cur === null ? ` — ${t('chat.card.scopeAll')}` : on.size === 0 ? ` — ${t('chat.card.scopeNone')}` : ` — ${t('chat.card.scopePartialHint')}`}
      </span>
      {/* 알약 대신 목록 + 스크롤(유건 2026-12-09 「스킬은 알약 형태가 아닌 리스트 + 스크롤 형태로 변경」). 줄 = 이름 · 오른쪽 켬/끔 스위치, 누르면 즉시 저장 */}
      <div className="scope-list" role="list">
        {items.map((it) => {
          const active = on.has(it.id);
          return (
            <button key={it.id} type="button" role="switch" className="scope-row" onClick={() => onToggle(it.id, ids)} aria-checked={active}>
              <span className="scope-row-name">{it.title}</span>
              <span className={`scope-switch${active ? ' on' : ''}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

const CARD_TABS = ['overview', 'ability', 'style', 'link']; // 각 구간은 정확히 한 탭(test/tabs-layout)
function CardPanel({ ws, slug, agent, agentName, runners, autoRunnerId, sel, onRunnerChange, onClose, onFired, onEdited }) {
  const [editOpen, setEditOpen] = useState(false); // 이름·역할·팀·러너·모델 — 데크 목록에서 옮겨온 편집
  const { t } = useLang();
  // 탭 5개 — 개요(최근·엔진·상세) / 능력(스킬·MCP) / 방식(규칙·사장 기억) / 비서(능동 비서 설정) / 연결·원문(텔레그램·페어링·원문). 마지막 탭 기억.
  const [tab, setTab] = useRememberedTab('argo-card-tab', CARD_TABS, 'overview');
  useScrollLock();
  const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n ?? 0));
  const [md, setMd] = useState(null);
  const [profile, setProfile] = useState({ recent: [], skills: [], mcp: [] });
  const [scope, setScope] = useState({ skills: '', mcp: '' }); // 카드 능력 범위 원문('' = 전체 사용)
  const [stats, setStats] = useState(null); // { turns, contextTotal, output, costUsd, avgMs, topTools }
  const [ruleInput, setRuleInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [fireOpen, setFireOpen] = useState(false);
  const [firing, setFiring] = useState(false);
  // 기억 카드 — 회사가 아는 사장 (vault/notes/사장-프로필.md)
  const [boss, setBoss] = useState(null); // { items: [{section, text}] }
  const [bossInput, setBossInput] = useState('');
  const [bossSection, setBossSection] = useState('취향');
  // 능력 범위 저장 — 칩 토글 즉시 PATCH(엔진 셀렉터와 동일 관례). 전부 켬=''(전체), 전부 끔='none'.
  async function saveScope(field, next) {
    setScope((s) => ({ ...s, [field]: next }));
    try {
      const r = await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: next }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
    } catch (e) { setMsg(String(e.message)); }
  }
  function toggleScope(field, ids, id) {
    const on = new Set(parseScopeStr(scope[field]) ?? ids);
    if (on.has(id)) on.delete(id); else on.add(id);
    const next = on.size === ids.length ? '' : on.size === 0 ? 'none' : ids.filter((x) => on.has(x)).join(', ');
    saveScope(field, next);
  }
  async function saveBoss(items) {
    try {
      const r = await fetch(`/api/companies/${ws}/boss-profile`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setBoss(d);
    } catch (e) { setMsg(String(e.message)); }
  }
  // 텔레그램 직통 봇 — 이 크루의 개인 연락처
  const [tgBot, setTgBot] = useState(null); // { hasToken, botUsername, paired }
  const [tgAlive, setTgAlive] = useState(false);
  const [tgOther, setTgOther] = useState(null); // 다른 기기가 수신 중이면 그 기기 라벨(토큰 단위 소유), 아니면 null
  const [tgToken, setTgToken] = useState('');
  const [tgBusy, setTgBusy] = useState(false);
  const [tgMsg, setTgMsg] = useState('');

  const loadTg = useCallback(() => {
    api(`/api/companies/${ws}/connections`).then((d) => {
      setTgBot(d.connections?.telegram?.agents?.[slug] ?? { hasToken: false });
      setTgAlive(!!d.gateway?.agents?.[slug]?.alive);
      setTgOther(d.gateway?.agents?.[slug]?.holder === 'other' ? (d.gateway.agents[slug].holderDevice || '') : null); // 다른 기기 수신 중(토큰 단위 소유)
    }).catch(() => {});
  }, [ws, slug]);

  useEffect(() => {
    api(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`)
      .then((d) => {
        setMd(d.md); setStats(d.stats ?? null);
        setProfile({ recent: d.recent ?? [], skills: d.skills ?? [], mcp: d.mcp ?? [] });
        setScope({ skills: d.meta?.skills ?? '', mcp: d.meta?.mcp ?? '' });
      })
      .catch((e) => setMsg(String(e.message)));
    api(`/api/companies/${ws}/boss-profile`).then(setBoss).catch(() => setBoss({ items: [] }));
    loadTg();
    const iv = setInterval(loadTg, 10000);
    return () => clearInterval(iv);
  }, [ws, slug, loadTg]);

  async function tgConnect() {
    if (tgBusy || !tgToken.trim()) return;
    setTgBusy(true); setTgMsg('');
    try {
      const d = await api(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}/telegram`, { token: tgToken });
      setTgBot(d.connections?.telegram?.agents?.[slug] ?? { hasToken: true });
      setTgToken(''); setTgMsg(t('chat.tg.pairHint'));
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) { setTgMsg(String(e.message)); } finally { setTgBusy(false); }
  }
  async function tgDisconnect() {
    if (tgBusy) return;
    setTgBusy(true); setTgMsg('');
    try {
      await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}/telegram`, { method: 'DELETE' });
      setTgBot({ hasToken: false }); setTgAlive(false);
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) { setTgMsg(String(e.message)); } finally { setTgBusy(false); }
  }

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function save(next = md) {
    if (saving || next === null) return;
    setSaving(true); setMsg('');
    try {
      await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ md: next }),
      }).then(async (r) => { if (!r.ok) throw new Error((await r.json()).error); });
      window.dispatchEvent(new Event('argo:refresh'));
      setMsg(t('chat.saved'));
    } catch (e) {
      setMsg(String(e.message));
    } finally {
      setSaving(false);
    }
  }

  // 규칙(## 일하는 방식) — 카드 md에서 파싱해 보여주고, 추가하면 그 섹션에 불릿으로 append 후 즉시 저장
  const rules = (() => {
    const m = (md ?? '').match(/## 일하는 방식\s*\n([\s\S]*?)(?=\n## |$)/);
    return m ? m[1].split('\n').map((l) => l.replace(/^[-*]\s*/, '').trim()).filter((l) => l && !l.startsWith('(')) : [];
  })();
  // 규칙 편집·삭제·순서(유건 지시 2026-09-07 "카드 편집에 자유도") — 서버 PATCH { rules } 한 번으로 섹션 통째 교체(persona.setAgentRules).
  // 원문 md는 서버 응답 뒤 다시 읽는다(로컬에서 섹션을 다시 조립하지 않는다 — 두 곳이 갈리면 규칙이 두 번 붙는다).
  const [ruleEdit, setRuleEdit] = useState(null); // { i, text }
  const moveItem = (arr, i, d) => { const n = [...arr]; const j = i + d; if (j < 0 || j >= n.length) return n; [n[i], n[j]] = [n[j], n[i]]; return n; };
  async function saveRules(next) {
    if (md === null) return;
    setSaving(true); setMsg('');
    try {
      const r = await fetch(`/api/companies/${ws}/agents/${slug}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: next }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `${r.status}`);
      const d = await api(`/api/companies/${ws}/agents/${slug}`); setMd(d.md);
      window.dispatchEvent(new Event('argo:refresh'));
      setMsg(t('chat.saved'));
    } catch (e) { setMsg(String(e.message)); } finally { setSaving(false); setRuleEdit(null); }
  }
  function commitRuleEdit() {
    if (!ruleEdit) return;
    const text = ruleEdit.text.trim();
    if (!text || text === rules[ruleEdit.i]) { setRuleEdit(null); return; }
    saveRules(rules.map((r, j) => (j === ruleEdit.i ? text : r)));
  }
  function addRule() {
    const text = ruleInput.trim();
    if (!text || md === null) return;
    const h = '## 일하는 방식';
    let next;
    const i = md.indexOf(h);
    if (i === -1) {
      next = `${md.trimEnd()}\n\n${h}\n- ${text}\n`;
    } else {
      const rest = md.indexOf('\n## ', i + h.length);
      const end = rest === -1 ? md.length : rest;
      next = `${md.slice(0, end).trimEnd()}\n- ${text}\n${rest === -1 ? '' : md.slice(end)}`;
    }
    setMd(next); setRuleInput('');
    save(next);
  }

  async function fire() {
    setFiring(true);
    // 응답을 확인한다. 예전엔 결과를 안 보고 무조건 나갔다 — 해고가 실패해도 패널이 닫히고 데크로
    // 이동해서, 사용자는 "됐다"고 믿었다가 사이드바에 그대로 있는 크루를 보고 다시 시도했다
    // (실사용 신고 2026-08-02: 해고가 반복 실패). 실패는 실패로 보이게 한다.
    try {
      const r = await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`, { method: 'DELETE' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      onFired();
    } catch (e) {
      setMsg(String(e.message)); setFireOpen(false);
    } finally {
      setFiring(false);
    }
  }

  return (
    // gridTemplateColumns minmax(0,1fr) — grid auto 트랙이 내용 최소 폭으로 늘어나 390px에서 카드가 화면 밖으로 넘쳤다(UX-A05)
    <div style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'var(--overlay)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', placeItems: 'center', padding: 'max(12px, min(24px, 4vw))' }} onClick={onClose}>
      {/* 높이는 탭 내용과 무관하게 고정(86vh) — 탭을 오갈 때 모달이 들썩이지 않는다. 본문만 스크롤, 푸터(저장·편집·해고)는 항상 보인다. */}
      <div className="card card-float fade-up crew-card-modal" style={{ width: 'min(680px, 100%)', height: 'calc(86vh / var(--z, 1))', minWidth: 0, display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}
        role="dialog" aria-modal="true" aria-label={t('chat.cardTitle')}>
        <div className="card-head" style={{ paddingBottom: 10 }}>
          <span className="card-title">{t('chat.cardTitle')}</span>
          <span className="microlabel">{t('chat.systemPromptEq')}</span>
          <span className="rule" />
          <button className="btn sm" onClick={onClose}>{t('common.close')}<span className="kbd-hint"> ESC</span></button>
        </div>
        {/* 구획 메뉴는 왼쪽 세로 줄, 본문은 오른쪽(유건 2026-12-09 「팝업 좌측에 메뉴 정렬 방식으로 개선」). 좁은 화면은 위 가로 줄(CSS) */}
        <div className="crew-card-main">
        <Tabs label={t('chat.card.tab.label')} value={tab} onChange={setTab} className="crew-card-tabs" tabs={[
          { id: 'overview', label: t('chat.card.tab.overview') },
          { id: 'ability', label: t('chat.card.tab.ability'), count: profile.skills.length + profile.mcp.length || undefined },
          { id: 'style', label: t('chat.card.tab.style'), count: rules.length + (boss?.items?.length ?? 0) || undefined },
          { id: 'link', label: t('chat.card.tab.link') },
        ]} />
        <div style={{ padding: '14px 20px 18px', display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0, flex: 1, overflowY: 'auto' }}>
          {tab === 'overview' && (<div data-tab-pane="overview" style={{ display: 'grid', gap: 14 }}>
          {/* 크루 프로필 — 자주 하는 업무 */}
          <div style={{ display: 'grid', gap: 8 }}>
            <span className="microlabel">{t('chat.recentWork')}</span>
            {profile.recent.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--fg-3)' }}>{t('chat.noRecentWork')}</span>
            ) : (
              <div style={{ display: 'grid', gap: 3 }}>
                {profile.recent.slice(0, 5).map((r, i) => (
                  <div key={i} style={{ fontSize: 12, color: 'var(--fg-2)', display: 'flex', gap: 7, alignItems: 'center', minWidth: 0 }}>
                    <span style={{ width: 5, height: 5, borderRadius: 999, flex: 'none', background: r.ok ? 'var(--ok)' : 'var(--danger)' }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{gistLabel(r.gist, t)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* 엔진 — 러너·모델을 카드에서 바로 선택. 채팅 셀렉터와 같은 상태(즉시 저장). */}
          <div style={{ display: 'grid', gap: 7 }}>
            <span className="microlabel">{t('chat.card.engine')}</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
              <RunnerPicker runners={runners} sel={sel} onChange={onRunnerChange} />
            </div>
          </div>
          {/* 상세 정보 — 처리량·토큰·많이 쓴 도구 (usage.jsonl 집계) */}
          <StatsBlock stats={stats} t={t} fmtTok={fmtTok} />
          </div>)}

          {tab === 'ability' && (<div data-tab-pane="ability" style={{ display: 'grid', gap: 12 }}>
            {profile.skills.length === 0 && profile.mcp.length === 0 && (
              <span style={{ fontSize: 12, color: 'var(--fg-3)', lineHeight: 1.6 }}>{t('chat.card.abilityEmpty')}</span>
            )}
            {/* 능력 범위 — 설치는 회사 공용(모든 크루 기본), 크루별로 좁힐 수 있다(유건 지시 2026-07-19).
                칩 토글 = 즉시 저장(엔진 셀렉터와 동일 관례). 전부 켬=''(전체 — 새 설치 자동 포함), 전부 끔='none'. */}
            <ScopeGroup label={t('chat.card.scopeSkills')} items={profile.skills.map((s) => ({ id: s.id, title: s.title }))}
              value={scope.skills} onToggle={(id, ids) => toggleScope('skills', ids, id)} t={t} onReset={() => saveScope('skills', '')} />
            <ScopeGroup label={t('chat.card.scopeMcp')} items={profile.mcp.map((n) => ({ id: n, title: n }))}
              value={scope.mcp} onToggle={(id, ids) => toggleScope('mcp', ids, id)} t={t} onReset={() => saveScope('mcp', '')} />
            {/* 이 크루의 러너가 CLI면 MCP가 안 붙는다 — 설치·스코프 화면에서 미리 알린다(제보 2026-07-31).
                자동(러너 미지정) 크루는 실제 받을 러너(autoRunnerId — 서버 pickRunner 판정)로 본다(검수 L4:
                sel.runner만 보면 자동 크루는 실행 러너가 CLI여도 경고가 영원히 안 떴다). */}
            {/* 판정은 kind가 아니라 **MCP를 실제로 받는가**(r.mcp)로 — codex는 CLI지만 v0.1.41부터
                config.toml로 실제 MCP를 받는다. kind==='cli'로 두면 바로 위 범위 지정 UI 밑에
                "어차피 안 돈다"는 거짓이 함께 뜬다(분리 검수 2026-08-19 MED-C). */}
            {profile.mcp.length > 0 && (runners ?? []).some((r) => r.id === (sel.runner || autoRunnerId) && r.kind === 'cli' && !r.mcp) && (
              <span className="microlabel" style={{ color: 'var(--warn)', lineHeight: 1.5 }}>{t('chat.card.mcpCliWarn')}</span>
            )}
          </div>)}

          {tab === 'style' && (<div data-tab-pane="style" style={{ display: 'grid', gap: 14 }}>
          {/* 규칙 — 카드의 "일하는 방식" 섹션을 그대로 파싱. 추가하면 카드에 불릿으로 붙고 즉시 저장 */}
          <div style={{ display: 'grid', gap: 7 }}>
            <span className="microlabel">{t('chat.card.rules')} · {rules.length}</span>
            {rules.length > 0 && <span style={{ fontSize: 11, color: 'var(--fg-3)' }}>{t('chat.card.rulesHint')}</span>}
            {rules.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--fg-3)' }}>{t('chat.card.noRules')}</span>
            ) : (
              <div style={{ display: 'grid', gap: 2 }}>
                {rules.map((r, i) => (
                  <div key={i} className="rulerow" style={{ fontSize: 12, color: 'var(--fg-2)', display: 'flex', gap: 7, alignItems: 'flex-start', minWidth: 0 }}>
                    <span style={{ color: 'var(--fg-3)', flex: 'none', lineHeight: '24px' }}>{i + 1}.</span>
                    {ruleEdit?.i === i ? (
                      <input suppressHydrationWarning autoFocus value={ruleEdit.text} onChange={(e) => setRuleEdit({ i, text: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commitRuleEdit(); } if (e.key === 'Escape') setRuleEdit(null); }}
                        onBlur={commitRuleEdit}
                        style={{ flex: 1, height: 24, padding: '0 8px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 6, outline: 'none', fontSize: 12 }} />
                    ) : (
                      <span style={{ flex: 1, minWidth: 0, lineHeight: '24px', cursor: 'text' }} onClick={() => setRuleEdit({ i, text: r })} title={t('chat.card.ruleEdit')}>{r}</span>
                    )}
                    <span className="ruletools" style={{ flex: 'none', display: 'inline-flex', gap: 2 }}>
                      <button type="button" className="btn sm" style={{ padding: '0 6px', height: 24, fontSize: 10.5 }} disabled={saving || i === 0} onClick={() => saveRules(moveItem(rules, i, -1))} title={t('chat.card.ruleUp')} aria-label={t('chat.card.ruleUp')}>↑</button>
                      <button type="button" className="btn sm" style={{ padding: '0 6px', height: 24, fontSize: 10.5 }} disabled={saving || i === rules.length - 1} onClick={() => saveRules(moveItem(rules, i, 1))} title={t('chat.card.ruleDown')} aria-label={t('chat.card.ruleDown')}>↓</button>
                      <button type="button" className="btn sm" style={{ padding: '0 8px', height: 24, fontSize: 10.5 }} disabled={saving} onClick={() => saveRules(rules.filter((_, j) => j !== i))} title={t('chat.card.ruleDelete')}>{t('chat.card.ruleDelete')}</button>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <input suppressHydrationWarning value={ruleInput} onChange={(e) => setRuleInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addRule(); } }}
                placeholder={t('chat.card.addRulePh')}
                style={{ flex: 1, height: 30, padding: '0 10px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 12 }} />
              <button className="btn sm" disabled={saving || !ruleInput.trim()} onClick={addRule}>{t('chat.card.add')}</button>
            </div>
          </div>
          {/* 기억 카드 — 회사가 아는 사장. 크루가 대화에서 자동 축적, 여기서 정정("그거 잊어") */}
          <div style={{ display: 'grid', gap: 7 }}>
            <span className="microlabel">{t('chat.boss.title')}{boss?.items?.length ? ` · ${boss.items.length}` : ''}</span>
            {!boss ? <Skeleton h={40} /> : boss.items.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--fg-3)' }}>{t('chat.boss.empty')}</span>
            ) : (
              <div style={{ display: 'grid', gap: 4 }}>
                {boss.items.map((it, i) => (
                  <div key={i} style={{ fontSize: 12, color: 'var(--fg-2)', display: 'flex', gap: 7, alignItems: 'center', minWidth: 0 }}>
                    <span className="chip" style={{ flex: 'none', fontSize: 10 }}>{t(`chat.boss.sec.${it.section}`)}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>{it.text}</span>
                    <button className="btn sm" style={{ flex: 'none', padding: '1px 8px', fontSize: 10.5 }}
                      title={t('chat.boss.forget')}
                      onClick={() => saveBoss(boss.items.filter((_, j) => j !== i))}>
                      {t('chat.boss.forget')}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select value={bossSection} onChange={(e) => setBossSection(e.target.value)}
                style={{ height: 30, padding: '0 8px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 12 }}>
                {['취향', '결정', '금지'].map((s) => <option key={s} value={s}>{t(`chat.boss.sec.${s}`)}</option>)}
              </select>
              <input suppressHydrationWarning value={bossInput} onChange={(e) => setBossInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && bossInput.trim()) { e.preventDefault(); saveBoss([...(boss?.items ?? []), { section: bossSection, text: bossInput.trim() }]); setBossInput(''); } }}
                placeholder={t('chat.boss.addPh')}
                style={{ flex: 1, height: 30, padding: '0 10px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 12 }} />
              <button className="btn sm" disabled={!bossInput.trim()}
                onClick={() => { saveBoss([...(boss?.items ?? []), { section: bossSection, text: bossInput.trim() }]); setBossInput(''); }}>
                {t('chat.card.add')}
              </button>
            </div>
          </div>
          </div>)}

          {tab === 'link' && (<div data-tab-pane="link" style={{ display: 'flex', flexDirection: 'column', gap: 14, flex: 1, minHeight: 0 }}>{/* 원문 편집창이 남는 높이를 채운다(모달 86vh 고정 뒤 아래 여백, 유건 2026-09-14) */}
          {/* 텔레그램 직통 봇 — 이 크루의 개인 연락처. 연결되면 그린 도트 */}
          <div style={{ display: 'grid', gap: 7, padding: '12px 14px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="microlabel">{t('chat.tg.title')}</span>
              {tgBot?.hasToken && (
                <span className="chip" style={{ color: tgAlive ? 'var(--ok)' : tgOther !== null ? 'var(--tg-remote)' : 'var(--warn)', borderColor: 'currentColor' }}>
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: 'currentColor', display: 'inline-block', marginRight: 5 }} />
                  {tgAlive ? t('chat.tg.live') : tgOther !== null ? t('chat.tg.otherDevice', { device: tgOther }) : t('chat.tg.waiting')}
                  {tgBot.paired ? ` · ${t('chat.tg.paired')}` : ''}
                </span>
              )}
              {tgBot?.botUsername && <span className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)' }}>{tgBot.botUsername}</span>}
            </div>
            <p style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('chat.tg.help')}</p>
            {/* 페어링 코드 — 봇에 먼저 말건 사람이 주인이 되는 것 차단. 미페어링 상태에서만 노출 */}
            {tgBot?.hasToken && !tgBot?.paired && tgBot?.pairCode && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <span className="microlabel" style={{ flex: 'none' }}>{t('settings.conn.pairCodeLabel')}</span>
                <span className="mono" style={{ fontSize: 17, letterSpacing: 3, fontWeight: 600 }}>{tgBot.pairCode}</span>
                <button type="button" className="btn sm" style={{ flex: 'none' }}
                  onClick={() => navigator.clipboard?.writeText(tgBot.pairCode).catch(() => {})}>{t('common.copy')}</button>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {tgBot?.hasToken ? (
                <button className="btn sm" disabled={tgBusy} onClick={tgDisconnect}>{t('chat.tg.disconnect')}</button>
              ) : (
                <>
                  <input suppressHydrationWarning type="password" value={tgToken} onChange={(e) => setTgToken(e.target.value)}
                    placeholder={t('chat.tg.placeholder')}
                    style={{ flex: 1, height: 30, padding: '0 10px', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 12 }} />
                  <button className="btn btn-primary sm" disabled={tgBusy || !tgToken.trim()} onClick={tgConnect}>
                    {tgBusy ? <Spinner size={12} /> : t('chat.tg.connect')}
                  </button>
                </>
              )}
              <span style={{ fontSize: 11.5, color: 'var(--fg-2)' }}>{tgMsg}</span>
            </div>
          </div>
          <span className="microlabel">{t('chat.card.raw')}</span>
          {md === null ? (
            <Skeleton h={220} />
          ) : (
            <textarea
              value={md}
              onChange={(e) => setMd(e.target.value)}
              spellCheck={false}
              style={{
                width: '100%', minHeight: 320, flex: 1, resize: 'vertical',
                background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 12,
                padding: '12px 14px', outline: 'none',
                fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.65,
              }}
            />
          )}
          </div>)}
        </div>
        {/* 푸터 — 탭과 무관하게 항상 보인다: 원문 저장·정보 편집·해고 */}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 20px 14px', borderTop: '1px solid var(--border-soft)', flex: 'none', flexWrap: 'wrap' }}>
          {/* 원문(md) 저장 — 규칙·기억 카드·범위는 즉시 저장이라, 이 버튼은 연결·원문 탭의 textarea 편집만 담는다(검수: 라벨로 대상 명시) */}
          {/* 원문 textarea가 있는 연결 탭에서만 — 개요·능력·방식 탭에서 검은 주 버튼이 "저장할 게 있다"로 읽혔다(UX-A12) */}
          {tab !== 'link' ? null : (
          <button className="btn btn-primary sm" onClick={() => save()} disabled={saving || md === null}>
            {saving ? <Spinner size={12} /> : t('chat.card.saveRaw')}
          </button>
          )}
          <span style={{ fontSize: 12, color: msg === t('chat.saved') ? 'var(--fg-2)' : 'var(--danger)' }}>{msg}</span>
          <span style={{ flex: 1 }} />
          <button className="btn sm" onClick={() => setEditOpen(true)}>{t('chat.editInfo')}</button>
          <button className="btn sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={() => setFireOpen(true)}>{t('chat.fire')}</button>
        </div>
      </div>
      {editOpen && agent && (
        <CrewEditModal ws={ws} agent={{ ...agent, slug }} onClose={() => setEditOpen(false)}
          onSaved={() => { setEditOpen(false); onEdited?.(); window.dispatchEvent(new Event('argo:refresh')); }} />
      )}
      {fireOpen && (
        <DangerModal
          title={t('chat.fireTitle')}
          description={t('chat.fireDesc')}
          requireText={agentName || slug}
          phraseKey="danger.phrase.fire"
          confirmLabel={t('chat.fireConfirm')}
          busy={firing}
          onConfirm={fire}
          onClose={() => setFireOpen(false)}
        />
      )}
    </div>
  );
}

/** 상세 정보 — 처리량·토큰·많이 쓴 도구 (usage.jsonl 집계). 카드 개요 탭. 금액은 보이지 않는다(K91). */
function StatsBlock({ stats, t, fmtTok }) {
  return (
          <div style={{ display: 'grid', gap: 8 }}>
            <span className="microlabel">{t('chat.card.stats')}</span>
            {!stats || stats.turns === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--fg-3)' }}>{t('chat.card.noStats')}</span>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                  {[
                    [t('chat.card.turns'), String(stats.turns)],
                    [t('chat.card.tokens'), `${fmtTok(stats.contextTotal)} / ${fmtTok(stats.output)}`],
                    [t('chat.card.avgTime'), stats.avgMs != null ? `${(stats.avgMs / 1000).toFixed(0)}s` : '—'],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <div className="mono" style={{ fontSize: 15, fontWeight: 650 }}>{v}</div>
                      <div className="microlabel" style={{ marginTop: 2 }}>{k}</div>
                    </div>
                  ))}
                </div>
                {stats.topTools?.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                    <span className="microlabel">{t('chat.card.topTools')}</span>
                    {stats.topTools.map((tool) => (
                      <span key={tool.name} className="chip mono" style={{ fontSize: 10.5 }}>{tool.name} ×{tool.count}</span>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
  );
}
