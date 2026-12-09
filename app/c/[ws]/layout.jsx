'use client';
// 회사 앱셸 — 라벨 사이드바(회사/크루 그룹 + 사용자 footer) + 헤더(타이틀·검색).
import { Suspense, use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { StarMark, ArgoMark, setPickedOrbs, Icon, Avatar, Skeleton, Clock, ArgoSpinner, FeedbackModal, InputModal, DangerModal, api, imeGuard } from '../../ui';
import { createPortal } from 'react-dom';
import { useLang, stageLabel } from '../../i18n';
import { useAppUpdate } from '../../use-app-update';
import { MOVE_REQUIRED } from '../../update-location.mjs';
import UpdateNotes from '../../update-notes';
import { updateNotesBlocked } from '../../update-notes-state.mjs';
import { SplitPane } from './split-pane';
import { parseSide, sideParam, withSide } from './split.mjs';
import { useSplitAlive } from './split-alive';
import { nextCompanyData, brokenCardsOf } from './company-load.mjs';
import BrokenCardsNote from './broken-cards-note';
import ArtifactsSide from './artifacts-side'; // 아티팩트 화면의 왼쪽 패널(폴더·종류·거르기)
import MsgrArchiveNotice from './msgr-archive-notice'; // 메신저 기록을 옮겼다는 안내(0.1.113)
import { watchTopbarContent, fitTopbar, isTopbarOver, TOPBAR_ATTRS } from './topbar-fit.mjs';
import { emitSearch } from './search-bus.mjs'; // 상단 검색 → 데크·활동·기억(UL10)
import { drawerKeyAction, drawerFocusTarget, drawerTabAction, drawerAttrs, drawerEnds } from './drawer.mjs'; // 폰 폭 서랍 Esc·포커스·Tab 순환·dialog 속성(UL9·2차 L4)
import { searchScope } from './search-scope.mjs'; // 검색을 받는 화면에서만 검색 칸(UX-A03)
import { gistLabel } from '../../lib/gist-display.mjs'; // 메신저 머리말을 뗀 요약(UX-A08)
import { nameplateOwner } from '../../lib/nameplate-owner.mjs'; // 회사 이름 아래 줄 — 명패와 같은 표시(저장 값 'captain'은 '—')

const fmtRun = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const fmtDur = (ms) => (ms == null ? '' : ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.round(ms / 1000)}s`);

/** 백그라운드 작업 독 — 지금 도는 턴이 있으면 배지가 켜지고, 패널에서 진행·최근 작업을 본다.
    데이터(running/recent)와 열림 상태는 Shell이 쥔다(2026-09-02 설계 재적용, 피드백 9) — 사이드바
    크루 행의 '작성 중' 표지가 같은 폴·같은 목록을 쓰므로(독 배지와 행 점멸이 항상 함께 켜지고 꺼진다)
    여기서 따로 폴링하지 않는다. */
function TasksDock({ ws, data, open, setOpen }) {
  const { t } = useLang();
  const [, forceTick] = useState(0); // 경과 시간 1초 갱신용

  useEffect(() => {
    if (!open || !(data?.running?.length)) return;
    const t1 = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(t1);
  }, [open, data?.running?.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const running = data?.running ?? [];
  const recent = data?.recent ?? [];
  return (
    <>
      <button className="btn btn-icon" style={{ position: 'relative', flex: 'none' }} onClick={() => setOpen((o) => !o)}
        aria-label={t('tasks.open')} title={t('tasks.title')} aria-expanded={open}>
        <Icon name="tasks" size={15} />
        {running.length > 0 && <span className="tasks-badge" aria-hidden="true" />}
      </button>
      {open && (
        <div className="card tasks-panel" role="dialog" aria-label={t('tasks.title')}>
          <div className="card-head">
            <span className="card-title"><Icon name="tasks" size={13} /> {t('tasks.title')}</span>
            <span className="rule" />
            {running.length > 0 && <span className="chip"><span className="dot" />{t('tasks.running')} {running.length}</span>}
            <button className="btn sm" onClick={() => setOpen(false)}>{t('tasks.close')}</button>
          </div>
          <div className="tasks-list">
            {running.map((r) => (
              <Link key={r.slug} className="task-row" href={`/c/${ws}/crew/${r.slug}`} onClick={() => setOpen(false)}>
                <ArgoSpinner size={14} />
                <span className="t-main">
                  <span className="t-title">{r.name} · {stageLabel(t, r.stage, r.detail)}</span>
                  <span className="t-sub mono">{r.stage === 'runner' ? '' : (r.detail || '')}</span>
                </span>
                <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)', fontVariantNumeric: 'tabular-nums' }}>
                  {fmtRun(Date.now() - r.startedAt)}
                </span>
              </Link>
            ))}
            {running.length === 0 && (
              <div style={{ padding: '14px 12px', fontSize: 12.5, color: 'var(--fg-3)' }}>{t('tasks.emptyRunning')}</div>
            )}
            {recent.length > 0 && (
              <div className="microlabel" style={{ padding: '10px 12px 4px' }}>{t('tasks.recent')}</div>
            )}
            {recent.map((e, i) => (
              <Link key={i} className="task-row" href={e.slug ? `/c/${ws}/crew/${e.slug}` : `/c/${ws}/activity`} onClick={() => setOpen(false)}>
                <span style={{ width: 6, height: 6, borderRadius: 999, flex: 'none', background: e.ok ? 'var(--ok)' : 'var(--danger)' }} aria-hidden="true" />
                <span className="t-main">
                  <span className="t-title">{gistLabel(e.gist, t) || t(`tasks.type.${e.type}`)}</span>
                  <span className="t-sub">
                    {[e.gist ? t(`tasks.type.${e.type}`) : '', e.slug ?? '', e.ok ? '' : t('tasks.failed')].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {e.ms > 0 && <span className="mono t-time" style={{ fontSize: 11, color: 'var(--fg-3)' }}>{fmtDur(e.ms)}</span>}{/* 0초는 뜻 없는 값이라 숨긴다(페퍼 검수 2) */}
              </Link>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

// useSearchParams는 Suspense 경계 안에서 — 정적 프리렌더 bailout(next build 경고)을 막는다(vault 페이지와 동일 패턴)
export default function CompanyShell(props) {
  return (
    <Suspense>
      <Shell {...props} />
    </Suspense>
  );
}

function Shell({ children, params }) {
  const { ws } = use(params);
  const { t, lang } = useLang(); // lang은 상단바 재판정 deps — fitBar 참조
  const pathname = usePathname();
  const onSettings = pathname.endsWith('/settings');
  const onArtifacts = pathname.endsWith('/artifacts');
  const onVault = pathname.endsWith('/vault'); // 기억 화면 — 에이전트 목록 자리에 기억 탐색기(기억 화면이 이 자리로 그려 넣는다, 에이미 기억 결) // 아티팩트 화면 — 에이전트 목록 자리에 폴더·종류·거르기(설정과 같은 방식)
  // 설정 화면이 지금 연 탭 — 설정 화면이 argo:settings-tab 이벤트로 알려 준다(저장값·?tab= 해석은 설정 화면 한 곳에만 둔다)
  const [settingsTab, setSettingsTab] = useState(null);
  useEffect(() => {
    const on = (e) => setSettingsTab(e.detail);
    window.addEventListener('argo:settings-tab', on);
    return () => window.removeEventListener('argo:settings-tab', on);
  }, []);
  // 폰 폭(≤900px) 사이드바 서랍 — 본문 위에 메뉴가 730px 쌓이던 것(UX-A04). 이동하면 닫힌다
  const [sideOpen, setSideOpen] = useState(false);
  useEffect(() => { setSideOpen(false); }, [pathname]);
  // 서랍이 열려 있는 동안(폰 폭에서만): 포커스는 서랍 안으로, Tab은 서랍 안에서 순환, Esc·배경막 클릭은 닫고 포커스를 열기 버튼으로 되돌린다(UL9·2차 L4 — 키보드·화면 낭독기 사용자가 서랍 뒤 본문·상단바로 나갔다).
  // 서랍 속성(role="dialog" aria-modal)과 순환은 폰 폭(≤900px)에서 열렸을 때만 — 데스크톱의 고정 사이드바는 대화상자가 아니라 영향 0. 창이 넓어지면 서랍 상태를 접는다.
  const sideRef = useRef(null);
  const sideToggleRef = useRef(null);
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    // 폰 폭 판정은 CSS가 한다 — 열기 버튼(.side-toggle)이 보이는 폭 = 서랍 폭(globals.css @media). JS에 폭 숫자를 복제하지 않는다(matchMedia 판정은 split-alive 훅 한 곳 — room-side-panel 스위프).
    const sync = () => { const on = !!sideToggleRef.current && getComputedStyle(sideToggleRef.current).display !== 'none'; setPhone(on); if (!on) setSideOpen(false); };
    sync(); window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  const closeDrawer = useCallback(() => { setSideOpen(false); sideToggleRef.current?.focus(); }, []);
  const drawerOn = sideOpen && phone;
  useEffect(() => {
    if (!drawerOn) return;
    drawerFocusTarget(sideRef.current)?.focus();
    const onKey = (e) => {
      if (drawerKeyAction({ key: e.key, open: true, composing: e.isComposing, defaultPrevented: e.defaultPrevented }) === 'close') { closeDrawer(); return; }
      const { first, last } = drawerEnds(sideRef.current);
      const move = drawerTabAction({ key: e.key, open: true, shiftKey: e.shiftKey, active: document.activeElement, first, last, container: sideRef.current });
      if (move) { e.preventDefault(); (move === 'first' ? first : last)?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOn, closeDrawer]);
  const router = useRouter();
  // 좌우 2분할 보조 패널 — 상태는 ?side= 하나. 레이아웃 안의 내부 링크는 전부 withSide를 통과해
  // 주 화면을 옮겨도 패널이 유지된다. 닫기 = side 쿼리 제거.
  const searchParams = useSearchParams();
  const sideStr = searchParams.get('side') || '';
  const side = parseSide(sideStr);
  const curQuery = searchParams.toString();
  const hereWith = (sp) => withSide(`${pathname}${curQuery ? `?${curQuery}` : ''}`, sp);
  const openSide = (spec) => router.replace(hereWith(sideParam(spec)));
  const closeSide = () => router.replace(hereWith(''));
  // 패널 가용 축(실뷰포트 + 표시 배율, split-alive) — 사이드바 진입로(크루 행 '옆에 열기'·cmd+클릭)를 SplitPane과
  // 같은 축으로 게이트한다. SplitPane이 죽은 축에서 null을 그리므로, 게이트 없이 side를 세우면 무언 실패가 된다.
  const splitAlive = useSplitAlive();
  const L = (href) => withSide(href, sideStr); // 내부 링크 — 패널 유지
  // 같은 페이지 재클릭 = 무동작 — 소프트 내비 전환(Link) 후에도 동일 URL 재이동으로 페이지 상태가 리셋되는 것을 막는다.
  // 단 modifier/중클릭(새 탭·새 창)은 브라우저 기본 동작 보존 — 좌클릭만 가로챈다(분리 검수 지적 2026-07-24).
  const navClick = (href) => (e) => {
    if (pathname === href && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) e.preventDefault();
  };
  const [data, setData] = useState(null);
  const [q, setQ] = useState('');
  // 상단바 적재 조절 — **측정형**이다(임계 폭 없음).
  //
  // 종전에는 유효 폭 임계 두 개(1100·900)로 접었는데, 임계는 라벨 길이·언어를 못 따라가는 마법수라
  // 영어 UI·긴 크루 이름에서 겹침이 임계 위로 올라갔다(분리 검수 2R HIGH-2 실측: 영어 1150에서 15px,
  // 긴 라벨 1200에서 43px). 겹침 자체는 슬롯의 자동 최소 폭을 살려 구조적으로 막았지만
  // (globals.css: #argo-topbar-slot에 min-width:0 금지), 그러면 겹침이 **문서 가로 넘침**으로 바뀔 뿐이라
  // (실측: 영어+긴 라벨 유효 952에서 263px) 수용 자체를 폭이 아니라 넘침으로 판정한다.
  //
  // 절차: 가장 넓은 상태에서 시작해 넘치지 않는 첫 단계까지 한 단계씩 접는다(topbar-fit.mjs TOPBAR_STAGES, 2차 검수 M1):
  // 시계·버전·스페이서 → 새 소식 칩 라벨 → 오류 칩 라벨(가장 늦게) → 슬롯을 인라인 밴드로(밴드로 내려 자리가 생기면 칩 라벨은 다시 펼친다).
  // 매번 처음에서 시작하므로 되돌아갈 수 없는 래칫이 생기지 않고, 히스테리시스 장치도 필요 없다. 판정 결과는 루트 속성으로 내려 CSS가 실행한다 —
  // React 상태로 두면 접은 상태를 **동기적으로** 되돌릴 수 없어 처음에서 시작할 수 없다.
  //
  // 배율 인지: scrollWidth/clientWidth는 배율이 적용된 레이아웃 픽셀이라 유효 폭 환산이 필요 없다.
  // @media(max-width:900px)의 슬롯→밴드 전환은 실 뷰포트 축으로 그대로 둔다(둘은 상보).
  const barRef = useRef(null);
  const contentRef = useRef(null);
  const fitBar = useCallback(() => {
    const root = document.documentElement;
    const content = contentRef.current;
    if (content) {
      const style = getComputedStyle(content);
      const available = content.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // Below two readable columns, keep the session list reachable above the chat.
      // Measuring the main area also covers app zoom and an open adjacent pane.
      content.toggleAttribute('data-narrow-content', available < 460);
    }
    const bar = barRef.current;
    if (!bar) return;
    fitTopbar(root, () => isTopbarOver(bar)); // isTopbarOver = scrollWidth(+1 여유) + 마지막 자식이 오른쪽 패딩을 침범하는지(L3)
  }, []);
  useEffect(() => {
    fitBar();
    // 슬롯은 크루 페이지가 포털로 채운다 — 마운트·언어 전환으로 내용 폭이 바뀌므로 크기를 관찰한다.
    // 접는 순간 슬롯이 0이 되어 관찰기가 한 번 더 도는데, 그 회차도 ①에서 다시 시작해 같은 결론에
    // 수렴하므로(최종 크기가 직전 보고값과 같아 재통지 없음) 진동하지 않는다.
    const ro = new ResizeObserver(fitBar);
    if (barRef.current) ro.observe(barRef.current);
    if (contentRef.current) ro.observe(contentRef.current);
    const slot = document.getElementById('argo-topbar-slot');
    if (slot) ro.observe(slot);
    // 칩('새 소식'·'새로 고침 실패')·배지가 생기거나 사라지면 바 크기는 그대로라 위 관찰기가 안 돈다 — 자식 변화를 따로 본다(UM1)
    const stopWatch = watchTopbarContent(barRef.current, fitBar);
    window.addEventListener('resize', fitBar);
    window.addEventListener('argo:zoom', fitBar);
    return () => {
      ro.disconnect(); stopWatch();
      window.removeEventListener('resize', fitBar); window.removeEventListener('argo:zoom', fitBar);
      // 회사 셸 밖으로 나가면 속성도 걷는다(검수 1R LOW-2)
      for (const attr of Object.values(TOPBAR_ATTRS)) document.documentElement.removeAttribute(attr);
    };
  }, [fitBar]);
  // 인증 상태 — 사이드바 하단에 로그인 이메일·로그아웃 노출(로컬 모드면 owner 표기 유지)
  const [me, setMe] = useState(null);
  const [fbOpen, setFbOpen] = useState(false); // 베타 피드백 모달
  useEffect(() => { api('/api/me').then(setMe).catch(() => {}); }, []);

  // 상단 버전 뱃지 — 데스크톱 앱에서는 네이티브 설치 버전 + Tauri 업데이터가 단일 진실(설정 카드와 동일 소스).
  // 새 버전이 있으면 뱃지가 '업데이트'로 바뀌고, 클릭하면 바로 다운로드·설치·재시작한다.
  const { isApp: updIsApp, current: appVersion, versionReady, available: updateVersion, phase: updPhase, install: installUpdate, location: updLocation } = useAppUpdate();
  // 맥에서 응용 프로그램 폴더 밖(DMG·다운로드 폴더·외장 디스크)에서 실행 중이면 설치가 실패한다 — 뱃지는 옮기는 방법이 있는 설정 카드로 보낸다
  const updMoveFirst = !!updLocation && MOVE_REQUIRED.has(updLocation.issue);
  // 뱃지에서 누른 설치가 실패하면(install()이 false) 이유가 보이는 설정 카드로 보낸다 — 뱃지는 실패해도 '업데이트'로 돌아갈 뿐이었다
  const openUpdateCard = () => router.push(L(`/c/${ws}/settings?tab=devices`));
  const onUpdateBadge = async () => { if (await installUpdate() === false) openUpdateCard(); };

  // 크루 안읽음 배지 — 서버 chatTs(chats/<slug>.json mtime) vs 로컬 확인 시각(localStorage argo-seen:{ws}).
  // null = 로드 전(오탐 방지). 처음 보는 크루는 현재 상태를 기준선으로 삼아 설치 직후 전 크루 배지가 켜지지 않게 한다.
  const seenKey = `argo-seen:${ws}`;
  const [seen, setSeen] = useState(null);
  useEffect(() => {
    try { setSeen(JSON.parse(localStorage.getItem(seenKey) || '{}')); } catch { setSeen({}); }
  }, [seenKey]);
  useEffect(() => {
    if (!seen || !data?.agents) return;
    const next = { ...seen };
    let dirty = false;
    for (const a of data.agents) {
      if (a.chatTs == null) continue;
      // 보고 있는 크루는 즉시 확인 처리, 기준선 없는 크루는 지금 상태를 확인으로 기록
      if ((pathname === `/c/${ws}/crew/${a.slug}` || next[a.slug] === undefined) && next[a.slug] !== a.chatTs) {
        next[a.slug] = a.chatTs; dirty = true;
      }
    }
    if (dirty) {
      setSeen(next);
      try { localStorage.setItem(seenKey, JSON.stringify(next)); } catch { /* 프라이빗 모드 — 배지만 부정확 */ }
    }
  }, [data, seen, pathname, ws, seenKey]);

  // 조회 실패 — 진짜 없음(404 company_not_found)만 '찾을 수 없음' 화면, 그 밖(순단·401·500)은 보던 화면을 유지하고
  // 상단바에 '다시 시도'를 띄운다(F3, 2026-10-05: 한 번의 실패로 화면 전체가 '회사를 찾을 수 없습니다'가 됐다).
  const [loadFailed, setLoadFailed] = useState(false);
  const refresh = useCallback(() => {
    api(`/api/companies/${ws}?light=1`)
      .then((d) => { setPickedOrbs(d?.agents); setData(d); setLoadFailed(false); }) // 고른 원 색을 이름만 받는 아바타에도(ui.jsx setPickedOrbs)
      .catch((e) => { setData((prev) => nextCompanyData(prev, e)); setLoadFailed(true); });
  }, [ws]);
  // 팀 이름 변경 — 데크 크루 목록(삭제)에서 옮겨왔다. 그룹 헤더 호버 ✎ → 인앱 InputModal(window.prompt는 Tauri 무동작)
  const [renameTeam, setRenameTeam] = useState(null);
  const [shellNote, setShellNote] = useState(''); // 셸 조작 실패 안내(팀 이름 변경 등) — 상단바 아래 한 줄
  const doRenameTeam = useCallback(async (to) => {
    const from = renameTeam; setRenameTeam(null);
    if (!to?.trim() || to.trim() === from) return;
    // 결과 확인 — 실패를 성공처럼 닫던 결함(검증 추가 항목, 2026-10-05). 실패면 이유를 한 줄로 알린다.
    const r = await fetch(`/api/companies/${ws}/agents`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from, to: to.trim() }) }).catch(() => null);
    if (!r?.ok) setShellNote((await r?.json().catch(() => ({})))?.error || t('deck.renameTeamFail'));
    refresh();
  }, [renameTeam, ws, refresh, t]);

  // 크루 고정/해제 — company.json.crewPinned 갱신 후 재조회. 비파괴·즉시(확인 불필요).
  const togglePin = useCallback(async (slug) => {
    const cur = new Set(data?.company?.crewPinned ?? []);
    cur.has(slug) ? cur.delete(slug) : cur.add(slug);
    const next = [...cur];
    // 낙관적 반영 — 연속 클릭 시 다음 핸들러가 stale 스냅샷을 읽어 이전 핀을 덮는 것을 막는다(lost-update 방지).
    setData((d) => (d?.company ? { ...d, company: { ...d.company, crewPinned: next } } : d));
    try {
      await fetch(`/api/companies/${ws}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ crewPinned: next }),
      });
      refresh();
    } catch { refresh(); /* 실패 시 서버 정본으로 되돌린다 */ }
  }, [ws, data, refresh]);

  useEffect(() => {
    refresh();
    window.addEventListener('argo:refresh', refresh);
    // 주기 재조회 — 루틴·메신저발 턴처럼 이 탭이 모르는 대화 갱신을 안읽음 배지가 잡아내려면 폴이 필요하다(로컬 API라 가볍다)
    const iv = setInterval(refresh, 30000);
    return () => { window.removeEventListener('argo:refresh', refresh); clearInterval(iv); };
  }, [refresh]);

  // 지금 도는 턴(크루별 chats/<slug>.status.json — 작업 독과 같은 /tasks running 목록). 작업 독 배지·패널과
  // 사이드바 크루 행의 '작성 중' 점멸(피드백 9, 2026-09-23 — 2026-09-02 설계 재적용)이 한 폴을 나눠 쓴다.
  // 독이 열려 있으면 3.5초, 닫혀 있으면 **항상 10초**(재검수 LOW, 2026-09-24) — 원 설계는 도는 턴이
  // 있어도 3.5초로 당겼지만, 그러면 독을 안 보는 동안에도(사용자가 관찰하지 않는 상태) 요청 수가
  // 늘어난다. 링 반영이 최대 10초 늦어지는 손해를 감수하고 유휴 폴 빈도를 원래 TasksDock 하나였을
  // 때와 같게 유지한다. 턴이 끝나 목록에서 빠지면 light 재조회를 바로 당긴다 — 답변 도착의 안읽음
  // 점이 그 10초 폴을 기다리지 않게. argo:refresh에도 즉시 당겨, 이 탭에서 보낸 턴의 점멸이 제때 꺼진다.
  const [dockOpen, setDockOpen] = useState(false);
  const [tasks, setTasks] = useState(null);
  const runningRef = useRef(new Set());
  useEffect(() => {
    let alive = true;
    const pull = () => api(`/api/companies/${ws}/tasks`).then((d) => {
      if (!alive) return;
      const now = new Set((d.running ?? []).map((r) => r.slug));
      if ([...runningRef.current].some((s) => !now.has(s))) refresh();
      runningRef.current = now;
      setTasks(d);
    }).catch(() => {});
    pull();
    window.addEventListener('argo:refresh', pull);
    const iv = setInterval(pull, dockOpen ? 3500 : 10000);
    return () => { alive = false; window.removeEventListener('argo:refresh', pull); clearInterval(iv); };
  }, [ws, dockOpen, refresh]);
  const busySet = new Set((tasks?.running ?? []).map((r) => r.slug));

  // 크루 순서 저장 — company.json.crewOrder(slug 배열). 낙관 반영 후 서버 기록(crewPinned과 동일 계약).
  const [dragSlug, setDragSlug] = useState(null);
  const [dropSlug, setDropSlug] = useState(null);
  const saveOrder = useCallback(async (next) => {
    setData((d) => (d?.company ? { ...d, company: { ...d.company, crewOrder: next } } : d));
    try {
      await fetch(`/api/companies/${ws}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ crewOrder: next }),
      });
    } catch { refresh(); /* 실패 시 서버 정본으로 되돌린다 */ }
  }, [ws, refresh]);

  // 크루별 텔레그램 직통 봇 상태 — 연결된 크루는 사이드바에 그린 도트
  const [tgAgents, setTgAgents] = useState({});
  useEffect(() => {
    const load = () => api(`/api/companies/${ws}/connections`).then((d) => {
      const map = {};
      for (const [slug, a] of Object.entries(d.connections?.telegram?.agents ?? {})) {
        // 토큰 단위 소유(2026-09-03): alive=이 기기가 수신 중, holder 'other'=다른 기기가 수신 중 — 색으로 가른다
        if (a.hasToken) { const g = d.gateway?.agents?.[slug]; map[slug] = { alive: !!g?.alive, other: g?.holder === 'other', device: g?.holderDevice ?? '' }; }
      }
      setTgAgents(map);
    }).catch(() => {});
    load();
    window.addEventListener('argo:refresh', load);
    const iv = setInterval(load, 30000);
    return () => { window.removeEventListener('argo:refresh', load); clearInterval(iv); };
  }, [ws]);

  // 헤더 검색 → 페이지가 구독해 목록을 필터링한다.
  useEffect(() => {
    emitSearch(window, q);
  }, [q]);
  useEffect(() => { setQ(''); }, [pathname]);

  // 표시 순서 — crewOrder에 있는 크루가 그 순서대로 앞에, 없는 크루는 기본(이름순) 뒤에. sort는 안정 정렬.
  const orderIdx = new Map((data?.company?.crewOrder ?? []).map((s, i) => [s, i]));
  // 보관한 에이전트는 팀 목록에서 빼고 맨 아래 「보관된 에이전트」에 둔다(유건 2026-12-09)
  const agents = [...(data?.agents ?? [])].filter((a) => !a.archived).sort((a, b) => (orderIdx.get(a.slug) ?? 1e9) - (orderIdx.get(b.slug) ?? 1e9));
  const archivedAgents = (data?.agents ?? []).filter((a) => a.archived);
  // 에이전트 줄 우클릭 메뉴 — 카드 열기·이름 바꾸기·보관·삭제(유건 2026-12-09). 카드·삭제 창은 대화 화면의 것과 같다
  const [crewMenu, setCrewMenu] = useState(null); // { x, y, a }
  const [renameCrew, setRenameCrew] = useState(null);
  const [fireCrew, setFireCrew] = useState(null);
  const [crewBusy, setCrewBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => {
    if (!crewMenu) return;
    const close = () => setCrewMenu(null);
    const key = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', key); window.addEventListener('blur', close); window.addEventListener('resize', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key); window.removeEventListener('blur', close); window.removeEventListener('resize', close); };
  }, [crewMenu]);
  const patchCrew = async (slug, body) => {
    const r = await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || String(r.status));
  };
  const leaveIfOpen = (slug) => { if (pathname === `/c/${ws}/crew/${slug}`) router.push(L(`/c/${ws}`)); };
  const crewMenuItems = (a) => [
    { id: 'card', icon: 'user', label: t('nav.crewMenu.card'), run: () => router.push(L(`/c/${ws}/crew/${a.slug}?card=1`)) },
    { id: 'rename', icon: 'edit', label: t('nav.crewMenu.rename'), run: () => setRenameCrew(a) },
    { id: 'archive', icon: 'archive', label: t('nav.crewMenu.archive'), sep: true, run: async () => { try { await patchCrew(a.slug, { archived: true }); leaveIfOpen(a.slug); refresh(); } catch { /* 다시 읽기로 상태를 맞춘다 */ refresh(); } } },
    { id: 'delete', icon: 'trash', label: t('nav.crewMenu.delete'), danger: true, run: () => setFireCrew(a) },
  ];
  const openCrewMenu = (e, a) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setCrewMenu({ x: e.clientX || r.left + 24, y: e.clientY || r.bottom, a }); };
  const crewMatch = pathname.match(/\/crew\/([^/]+)/);
  const currentCrew = crewMatch && agents.find((a) => a.slug === crewMatch[1]);
  const title = pathname.endsWith('/vault') ? t('nav.memory')
    : pathname.endsWith('/room') ? t('nav.room')
    : pathname.endsWith('/compete') ? t('nav.compete')
    : pathname.endsWith('/routines') ? t('nav.routines')
    : pathname.endsWith('/market') ? t('nav.market')
    : pathname.endsWith('/activity') ? t('nav.activity')
    : pathname.endsWith('/mail') ? t('nav.mail')
    : pathname.endsWith('/settings') ? t('nav.settings')
    : pathname.endsWith('/artifacts') ? t('nav.artifacts')
    : pathname.endsWith('/approvals') ? t('home.pendingTitle')
    : pathname.endsWith('/status') ? t('nav.status')
    : pathname.endsWith('/email') ? t('nav.email')
    : pathname.endsWith('/calendar') ? t('nav.calendar')
    : currentCrew ? currentCrew.name : t('nav.deck');
  // 슬롯 밖 항목(제목·업데이트 칩·버전)이 바뀌면 상자 크기가 안 변해 관찰기가 안 돈다 — 직접 재측정.
  // title 선언 뒤여야 한다(위에 두면 TDZ로 클라이언트 렌더가 통째로 죽는다 — 실측).
  // lang — 2단계에서 슬롯이 display:none이면 RO의 내용 감지가 죽어, 언어 전환(라벨 폭 축소)이
  // 재판정을 못 불러 과접힘이 굳는다(분리 검수 3R MEDIUM-2 실측: en→ko 후 stage 2 고착, 강제
  // 재판정 시 stage 1). 크루 이름 title은 번역 대상이 아니라 title deps로는 안 걸린다.
  useEffect(() => { fitBar(); }, [fitBar, lang, title, appVersion, updateVersion]);
  // 사이드바 크루 — 고정(pin) 크루는 최상단 '고정' 그룹으로, 나머지는 팀별 그룹(팀 없는 크루는 마지막).
  // 고정은 company.json.crewPinned(slug 배열). 아코디언 접힘 상태는 localStorage 유지.
  // 사이드바 검색(유건 2026-12-08 「메인 좌측 패널 돋보기 누르면 검색 가능해야해」) — null = 닫힘. 이름·직무·팀에서 찾고, 찾는 동안은 팀 접힘을 무시한다.
  const [sideQ, setSideQ] = useState(null);
  // 결재 대기 수 · 휴지통 수 — 에이미 사이드바 「결정 대기 N」·「휴지통 N」(유건 2026-12-08 표 2 B-6). 결재는 30초마다, 데크에서 처리하면 바로
  const [pendingN, setPendingN] = useState(0);
  const [trashN, setTrashN] = useState(0);
  useEffect(() => {
    const loadP = () => api(`/api/companies/${ws}/approvals`).then((d) => setPendingN((d.approvals ?? []).filter((a) => (a.status ?? 'pending') === 'pending').length)).catch(() => {});
    const loadT = () => api(`/api/companies/${ws}/trash`).then((d) => setTrashN(d.items?.length ?? 0)).catch(() => {});
    loadP(); loadT();
    const id = setInterval(loadP, 30000);
    const both = () => { loadP(); loadT(); };
    window.addEventListener('argo:approvals', loadP); window.addEventListener('argo:refresh', both);
    return () => { clearInterval(id); window.removeEventListener('argo:approvals', loadP); window.removeEventListener('argo:refresh', both); };
  }, [ws]);
  // 데크 에이전트 카드의 「외 N명」 — 사이드바 검색을 연다(사람 수가 많을 때 찾는 길)
  useEffect(() => { const on = () => setSideQ(''); window.addEventListener('argo:side-search', on); return () => window.removeEventListener('argo:side-search', on); }, []);
  const sideQn = (sideQ ?? '').trim().toLowerCase();
  const listAgents = sideQn ? agents.filter((a) => [a.name, a.role, a.team].some((v) => String(v ?? '').toLowerCase().includes(sideQn))) : agents;
  const pinnedSet = new Set(data?.company?.crewPinned ?? []);
  const pinnedAgents = listAgents.filter((a) => pinnedSet.has(a.slug));
  const rest = listAgents.filter((a) => !pinnedSet.has(a.slug));
  const teams = [...new Set(rest.map((a) => a.team).filter(Boolean))];
  const grouped = [
    ...(pinnedAgents.length ? [['__pinned__', pinnedAgents]] : []),
    ...teams.map((tm) => [tm, rest.filter((a) => a.team === tm)]),
    ['', rest.filter((a) => !a.team)],
  ].filter(([, list]) => list.length > 0);
  const [collapsed, setCollapsed] = useState({});
  useEffect(() => {
    try { setCollapsed(JSON.parse(localStorage.getItem('argo-nav-teams') || '{}')); } catch { /* 손상 시 전부 펼침 */ }
  }, []);
  const toggleTeam = (key) => setCollapsed((c) => {
    const next = { ...c, [key]: !c[key] };
    try { localStorage.setItem('argo-nav-teams', JSON.stringify(next)); } catch { /* 저장 실패해도 동작 */ }
    return next;
  });

  // 회사 메뉴 하나의 정본 — [경로, 아이콘, 이름, 지금 화면인가]. 사이드바와 레일이 함께 쓴다.
  const navMenu = [
    [`/c/${ws}`, 'deck', t('nav.deck'), pathname === `/c/${ws}`],
    [`/c/${ws}/room`, 'user', t('nav.room'), pathname.endsWith('/room')],
    [`/c/${ws}/compete`, 'bolt', t('nav.compete'), pathname.endsWith('/compete')],
    [`/c/${ws}/vault`, 'memory', t('nav.memory'), pathname.endsWith('/vault')],
    [`/c/${ws}/artifacts`, 'shapes', t('nav.artifacts'), pathname.endsWith('/artifacts')], // 유건 2026-12-08 「Aimee 참고해서 '아티팩트' 새로 만들어줘」
    [`/c/${ws}/routines`, 'clock', t('nav.routines'), pathname.endsWith('/routines')],
    [`/c/${ws}/email`, 'mail', t('nav.email'), pathname.endsWith('/email')], // 유건 2026-12-09 「좌측 레일에 '메일' 만들어서 Aimee & Lean-Office에 적용된 다중 메일 연결 및 메일 인터페이스까지 똑같이」
    [`/c/${ws}/calendar`, 'calendar', t('nav.calendar'), pathname.endsWith('/calendar')], // 유건 2026-12-09 「좌측 레일에 '캘린더' 만들어서 … 캘린더 형태와 똑같이」
    [`/c/${ws}/activity`, 'pulse', t('nav.activity'), pathname.endsWith('/activity')],
    [`/c/${ws}/mail`, 'note', t('nav.mail'), pathname.endsWith('/mail')], // 쪽지함 — 봉투는 메일이 쓴다(같은 아이콘 두 개 방지)
    [`/c/${ws}/market`, 'market', t('nav.market'), pathname.endsWith('/market')],
  ];

  return (
    <div className="shell">
      {sideOpen && <div className="side-backdrop" onClick={closeDrawer} aria-hidden="true" />}
      <nav className="look-rail" aria-label={t('nav.company')}>
        <Link href={L(`/c/${ws}`)} onClick={navClick(`/c/${ws}`)} className="look-rail-mark" aria-label={t('nav.deck')} data-tip={t('nav.deck')}>{/* 로고 = 데크로(유건 2026-12-08) */}<ArgoMark size={20} /></Link>
        {/* 레일에서는 쪽지함을 뺀다 — 배달 실패가 있을 때만 데크 아침 조회가 쪽지함으로 이어 준다(유건 2026-12-08). 화면 주소는 그대로 */}
        {navMenu.filter(([href]) => !href.endsWith('/mail') || pathname.endsWith('/mail')).map(([href, icon, label, on]) => (
          <Link key={href} href={L(href)} onClick={navClick(href)} className={`look-rail-btn${on ? ' on' : ''}`} aria-label={label} data-tip={label} aria-current={on ? 'page' : undefined}>
            <Icon name={icon} size={18} />
          </Link>
        ))}
        <span style={{ flex: 1 }} />
        <Link href={L(`/c/${ws}/settings`)} onClick={navClick(`/c/${ws}/settings`)} className={`look-rail-btn${pathname.endsWith('/settings') ? ' on' : ''}`} aria-label={t('nav.settings')} data-tip={t('nav.settings')}>
          <Icon name="settings" size={18} />
        </Link>
      </nav>
      <aside className={`side${sideOpen ? ' open' : ''}${onSettings ? ' on-settings' : ''}${onArtifacts ? ' on-artifacts' : ''}${onVault ? ' on-vault' : ''}`} id="argo-side" ref={sideRef} tabIndex={-1} {...drawerAttrs({ open: sideOpen, phone, label: t('nav.menu') })}>
        <Link href="/" className="nav-item" style={{ gap: 8, marginBottom: 4 }}>
          <span style={{ color: 'var(--fg)', display: 'inline-flex' }}><StarMark size={15} /></span>
          <span className="mono" style={{ fontWeight: 600, fontSize: 13, color: 'var(--fg)', letterSpacing: '0.16em' }}>ARGO</span>
        </Link>

        {/* 패널 머리 — 회사 이름 + 검색(에이미 사이드바 머리 자리, 유건 2026-12-08). 글래스 테마만 보인다(globals.css .side-head) */}
        <div className={`side-head${sideQ !== null ? ' searching' : ''}`}>
          {sideQ === null ? (
            <span className="side-head-name" title={data?.company?.name ?? ''}>{data?.company?.name ?? ''}</span>
          ) : (
            <input className="side-search" autoFocus value={sideQ} placeholder={t('nav.searchCrew')} aria-label={t('nav.searchCrew')}
              onChange={(e) => setSideQ(e.target.value)} {...imeGuard}
              onKeyDown={(e) => { if (e.key === 'Escape') setSideQ(null); }} />
          )}
          <button type="button" className="side-head-btn" aria-label={sideQ === null ? t('nav.search') : t('nav.searchClose')} data-tip={sideQ === null ? t('nav.search') : t('nav.searchClose')}
            aria-expanded={sideQ !== null} onClick={() => setSideQ(sideQ === null ? '' : null)}>
            <Icon name={sideQ === null ? 'search' : 'plus'} size={16} style={sideQ === null ? undefined : { transform: 'rotate(45deg)' }} />
          </button>
        </div>
        {sideQn && !listAgents.length && <p className="side-search-empty">{t('nav.searchNone')}</p>}
        {/* 결재 대기 — 에이미 「결정 대기 N」 줄. 데크 주소(#approvals)로 가던 것은 데크에서 누르면 아무 일도 없었다(유건 2026-12-09 「'결재 대기'는 눌러도 안들어가지는데」) — 결재 목록 화면으로 */}
        <Link href={L(`/c/${ws}/approvals`)} onClick={navClick(`/c/${ws}/approvals`)} className={`nav-item side-pending${pathname.endsWith('/approvals') ? ' active' : ''}`}>
          <Icon name="check" size={15} /><span style={{ flex: 1 }}>{t('home.pendingTitle')}</span>{pendingN > 0 && <span className="side-count">{pendingN}</span>}
        </Link>
        {/* 업무 현황 — Lean Office 업무 현황과 같은 틀, 에이전트가 지금 하는 일을 실시간으로(유건 2026-12-09) */}
        <Link href={L(`/c/${ws}/status`)} onClick={navClick(`/c/${ws}/status`)} className={`nav-item side-pending${pathname.endsWith('/status') ? ' active' : ''}`}>
          <Icon name="gauge" size={15} /><span style={{ flex: 1 }}>{t('nav.status')}</span>
        </Link>
        {/* 가운데만 스크롤 — 위(조직명·결재 대기·업무 현황)와 아래(휴지통·설정)는 고정, 사이에 연한 구분선, 목록 끝은 살짝 흐리게(유건 2026-12-09).
            다른 테마는 .side-scroll이 display: contents라 지금과 같다 */}
        <div className="side-divider" aria-hidden="true" />
        <div className="side-scroll">
        {/* 회사 메뉴 — 다른 테마는 사이드바에, 에이미 룩은 왼쪽 레일(.look-rail)에 그린다(유건 2026-12-08 「왼쪽 레일에는 데크, 회의실, 경쟁시안 등등 현재 메뉴 넣고, 패널에 에이전트 목록 넣으면」).
            두 자리가 같은 목록(navMenu)을 쓰고, 어느 쪽을 보일지는 CSS(app/aimee-look.css)만 정한다. */}
        <div className="side-nav">
          <div className="side-group">{t('nav.company')}</div>
          {navMenu.map(([href, icon, label, on]) => (
            <Link key={href} href={L(href)} onClick={navClick(href)} className={`nav-item${on ? ' active' : ''}`}>
              <Icon name={icon} size={16} /> {label}
            </Link>
          ))}
        </div>

        {/* 설정 화면 메뉴 — 에이미 룩은 에이전트 목록 자리에 설정 탭을 세로로 둔다(유건 2026-12-08 「설정 페이지로 오면 좌측 패널에 에이전트들 있는 위치에 설정 메뉴가 나와야」).
            다른 테마는 CSS가 숨기고 설정 화면 위 탭 줄을 그대로 쓴다. 누르면 ?tab=<id>로 가고 설정 화면이 그 탭을 연다. */}
        {onArtifacts && <Suspense fallback={null}><ArtifactsSide ws={ws} agents={data?.agents ?? []} /></Suspense>}
        {onVault && <div id="argo-side-slot" className="side-slot" />}
        {onSettings && (
          <div className="side-settings-menu" role="tablist" aria-label={t('settings.tab.label')}>
            <div className="side-group">{t('nav.settings')}</div>
            {[['general', 'settings'], ['ai', 'bolt'], ['connections', 'link'], ['connectors', 'plug'], ['secrets', 'key'], ['devices', 'split'], ['danger', 'trash']].map(([id, icon]) => (
              <Link key={id} role="tab" aria-selected={settingsTab === id}
                href={L(`/c/${ws}/settings?tab=${id}`)}
                className={`nav-item${settingsTab === id ? ' active' : ''}${id === 'danger' ? ' tone-danger' : ''}`}>
                <Icon name={icon} size={16} /> {t(`settings.tab.${id}`)}
              </Link>
            ))}
          </div>
        )}

        {data === null && (
          // 로딩 자리 — 실제 에이전트 줄과 같은 모양(원 + 이름·직무 한 줄) 세 줄. 큰 회색 덩어리가 패널 밖으로 넘치던 것(유건 2026-12-08)
          <div className="side-skel" aria-hidden="true">
            {[64, 88, 72].map((w, i) => (
              <span key={i} className="side-skel-row"><Skeleton h={16} w={16} style={{ borderRadius: 999, flex: 'none' }} /><Skeleton h={10} w={`${w}%`} /></span>
            ))}
          </div>
        )}
        {grouped.map(([team, list]) => {
          const key = team || '_none';
          const isCollapsed = !sideQn && !!collapsed[key];
          return (
          <div key={key} className="side-team">
            <div className="side-group-row">
            <button className="side-group" onClick={() => toggleTeam(key)}
              style={{ flex: 1, minWidth: 0, textAlign: 'left', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', background: 'none', border: 0, padding: undefined }}
              aria-expanded={!isCollapsed}>
              <span aria-hidden="true" className="team-chevron" style={{ display: 'inline-flex', transition: 'transform 0.16s cubic-bezier(0.23, 1, 0.32, 1)', transform: isCollapsed ? 'rotate(-90deg)' : 'none' }}><Icon name="chevron" size={12} strokeWidth={2} /></span>{/* 선 쉐브론(유건 2026-12-08 「팀 접히는 화살표는 라인 형태로」 — 채운 ▾ 글자 대신) */}
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {team === '__pinned__' && <Icon name="pin" size={10} style={{ color: 'var(--primary)' }} />}
                {team === '__pinned__' ? t('nav.pinned') : (team || t('nav.crewCount', { n: list.length }))}
              </span>
              {isCollapsed && <span className="mono" style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--fg-3)' }}>{list.length}</span>}
            </button>
            {team && team !== '__pinned__' && (
              <button type="button" className="tm-edit" title={t('deck.renameTeam')} onClick={() => setRenameTeam(team)}><Icon name="edit" size={11} /></button>
            )}
            </div>
            {!isCollapsed && list.map((a) => {
              const href = `/c/${ws}/crew/${a.slug}`;
              const active = pathname === href;
              const pinned = pinnedSet.has(a.slug);
              // 작성 중 — 이 크루의 턴 상태 파일이 신선하다(/tasks running — 작업 독과 같은 목록). 회의실 발언도 chat()을 타므로 잡힌다.
              const busy = busySet.has(a.slug);
              // 안읽음 — 기준선(seen)이 있고 그 뒤에 대화 파일이 갱신됐으면. 보고 있는 크루는 위 효과가 즉시 확인 처리.
              // 작성 중엔 숨긴다 — 그 사이 갱신은 방금 들어온 지시(메신저·루틴)라 '답변 도착'이 아니다. 끝나면 점이 돌아온다.
              const unread = !active && !busy && a.chatTs != null && seen?.[a.slug] !== undefined && a.chatTs > seen[a.slug];
              return (
                // pin 버튼은 <a>의 형제로 둔다 — a 안에 button을 넣으면 hydration mismatch(React #418). div로 감싸 position 기준을 잡는다(세션 레일 .rail-item과 동일 패턴).
                // 행 자체가 드래그 소스/타깃 — 놓으면 끌던 크루가 이 행 앞으로 온다(crewOrder 저장).
                // 드롭은 같은 그룹(고정/팀) 안에서만 허용 — crewOrder는 그룹 내부 순서만 정하므로, 그룹을
                // 가로지르는 드롭은 표시선만 뜨고 반영이 안 되는 거짓 피드백이 된다(분리 검수 지적 2026-07-21).
                // active 클래스(피드백 8, 2026-09-23) — 고정 핀·옆에 열기 버튼은 .nav-item의 형제라 그 안에서만
                // 스코프된 --primary-fg 재정의(graphite·linen 계열 — 활성 배경이 연회색)를 못 받아 배경에 묻혔다.
                // 행 전체에 active를 얹어 globals.css가 같은 변수 재정의를 이 스코프까지 넓힌다.
                <div key={a.slug} className={`crew-row${active ? ' active' : ''}`} draggable
                  onContextMenu={(e) => openCrewMenu(e, a)}
                  onKeyDown={(e) => { if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) openCrewMenu(e, a); }}
                  onDragStart={(e) => { setDragSlug(a.slug); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', a.slug); } catch { /* 구형 브라우저 */ } }}
                  onDragEnd={() => { setDragSlug(null); setDropSlug(null); }}
                  onDragOver={(e) => { if (dragSlug && dragSlug !== a.slug && list.some((x) => x.slug === dragSlug)) { e.preventDefault(); setDropSlug(a.slug); } }}
                  onDragLeave={() => setDropSlug((s) => (s === a.slug ? null : s))}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (!dragSlug || dragSlug === a.slug || !list.some((x) => x.slug === dragSlug)) return;
                    const flat = agents.map((x) => x.slug).filter((s) => s !== dragSlug);
                    flat.splice(flat.indexOf(a.slug), 0, dragSlug);
                    saveOrder(flat);
                    setDragSlug(null); setDropSlug(null);
                  }}
                  style={{ position: 'relative', ...(dragSlug === a.slug ? { opacity: 0.45 } : {}), ...(dropSlug === a.slug && dragSlug ? { boxShadow: 'inset 0 2px 0 var(--primary)' } : {}) }}>
                  <Link href={L(href)} draggable={false}
                    onClick={(e) => {
                      // cmd/ctrl+클릭 = 옆에 열기(새 탭 대신 — 크루 행 한정). 지금 보는 크루는 제외.
                      if (splitAlive && (e.metaKey || e.ctrlKey) && !e.shiftKey && e.button === 0) { e.preventDefault(); if (!active) openSide({ type: 'crew', key: a.slug }); return; }
                      navClick(href)(e);
                    }} className={`nav-item${active ? ' active' : ''}`} style={{ paddingTop: 6, paddingBottom: 6, paddingRight: 52 }}>
                    <span title={busy ? t('nav.writing') : undefined} style={{ position: 'relative', display: 'inline-flex', flex: 'none' }}>
                      <Avatar name={a.name} orb={a.orb} sm />
                      {/* 표지 셋은 자리가 다르다: 아바타를 두르는 링=작성 중(은은한 점멸, globals.css .crew-writing) ·
                          아바타 모서리 점=텔레그램 직통 봇 · 이름 옆 점=답변 도착(안읽음). (피드백 9, 2026-09-23 — 2026-09-02 설계 재적용) */}
                      {busy && <span className="crew-writing" role="img" aria-label={t('nav.writing')} />}
                      {a.slug in tgAgents && (
                        <span title={tgAgents[a.slug].alive ? t('nav.tgConnected') : tgAgents[a.slug].other ? t('nav.tgOtherDevice', { device: tgAgents[a.slug].device }) : t('nav.tgWaiting')} style={{
                          position: 'absolute', right: -1, bottom: -1, width: 7, height: 7, borderRadius: 999,
                          // 초록 꽉 찬 점 = 이 기기가 수신 중 · 파랑 속 빈 원 = 다른 기기가 수신 중(색+모양 이중 표지, 브랜드 테마 색상 유사 대비) ·
                          // 주황 = 연결됐지만 아무도 못 받는 중(유건 지시 2026-09-03)
                          background: tgAgents[a.slug].alive ? 'var(--ok)' : tgAgents[a.slug].other ? 'var(--bg)' : 'var(--warn)',
                          boxShadow: tgAgents[a.slug].other ? '0 0 0 2px var(--tg-remote)' : '0 0 0 2px var(--bg)',
                        }} />
                      )}
                    </span>
                    <span className="crew-text" style={{ minWidth: 0 }}>
                      <span className="crew-name" style={{ display: 'flex', alignItems: 'center', gap: 6, lineHeight: 1.3 }}>
                        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
                        {unread && <span title={t('nav.unread')} aria-label={t('nav.unread')} style={{ flex: 'none', width: 6, height: 6, borderRadius: 999, background: 'var(--primary)' }} />}
                      </span>
                      <span className="nav-sub">{a.role}</span>
                    </span>
                  </Link>
                  {/* 고정 토글 — pinned면 상시 골드, 아니면 행 hover 시 노출(.crew-row:hover .crew-pin). preventDefault로 링크 이동 차단.
                      활성 행 배경이 골드(--primary)라 골드 핀이 묻힌다 — 활성이면 온-골드 전경색(--primary-fg)으로 대비 확보(세션 레일과 동일 규칙, 실사용 신고 2026-07-21). */}
                  {/* 옆에 열기 — 보조 패널에 이 크루 DM. 지금 보는 크루는 비활성(주 화면과 같은 크루를 두 번 열 이유가 없다) */}
                  <button type="button" className="crew-side" disabled={active || !splitAlive}
                    title={active ? t('split.current') : t('split.dual')} aria-label={active ? t('split.current') : t('split.dual')}
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); openSide({ type: 'crew', key: a.slug }); }}
                    style={{ position: 'absolute', right: 28, top: '50%', transform: 'translateY(-50%)', display: 'grid', placeItems: 'center', width: 22, height: 22, border: 0, background: 'transparent', color: active ? 'var(--primary-fg-dim)' : 'var(--fg-3)', cursor: 'pointer', borderRadius: 6 }}>
                    <Icon name="split" size={12} />
                  </button>
                  <button type="button" className={`crew-pin${pinned ? ' pinned' : ''}`}
                    title={pinned ? t('nav.unpin') : t('nav.pin')} aria-label={pinned ? t('nav.unpin') : t('nav.pin')}
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePin(a.slug); }}
                    style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', display: 'grid', placeItems: 'center', width: 22, height: 22, border: 0, background: 'transparent', color: pinned ? (active ? 'var(--primary-fg)' : 'var(--primary)') : (active ? 'var(--primary-fg-dim)' : 'var(--fg-3)'), cursor: 'pointer', borderRadius: 6 }}>
                    <Icon name="pin" size={12} />
                  </button>
                </div>
              );
            })}
          </div>
          );
        })}
        {archivedAgents.length > 0 && !sideQn && (
          <div className="side-team side-archived">
            <div className="side-group-row">
              <button className="side-group" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}
                style={{ flex: 1, minWidth: 0, textAlign: 'left', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', background: 'none', border: 0 }}>
                <span aria-hidden="true" className="team-chevron" style={{ display: 'inline-flex', transform: showArchived ? 'none' : 'rotate(-90deg)', transition: 'transform 0.16s cubic-bezier(0.23, 1, 0.32, 1)' }}><Icon name="chevron" size={10} /></span>
                <span>{t('nav.archivedCrew', { n: archivedAgents.length })}</span>
              </button>
            </div>
            {showArchived && archivedAgents.map((a) => (
              <div key={a.slug} className="agent-row archived-row" onContextMenu={(e) => openCrewMenu(e, a)}>
                <span className="nav-item" style={{ paddingTop: 6, paddingBottom: 6, paddingRight: 70, opacity: 0.7 }}>
                  <Avatar name={a.name} orb={a.orb} sm />
                  <span className="crew-text" style={{ minWidth: 0 }}><span className="crew-name">{a.name}</span><span className="nav-sub">{a.role}</span></span>
                </span>
                <button type="button" className="pill-btn agent-unarchive" onClick={async () => { try { await patchCrew(a.slug, { archived: false }); } catch { /* 다시 읽기 */ } refresh(); }}>{t('nav.crewMenu.unarchive')}</button>
              </div>
            ))}
          </div>
        )}
        {crewMenu && typeof document !== 'undefined' && createPortal(
          <div className="ctx-menu" role="menu" aria-label={crewMenu.a.name} style={{ left: Math.min(crewMenu.x, window.innerWidth - 220), top: Math.min(crewMenu.y, window.innerHeight - 200) }}
            onPointerDown={(e) => e.stopPropagation()}>
            {crewMenuItems(crewMenu.a).filter((it) => !(crewMenu.a.archived && it.id === 'archive')).map((it, k) => (
              <button key={it.id} type="button" role="menuitem" autoFocus={k === 0} className={`ctx-item${it.danger ? ' danger' : ''}${it.sep ? ' sep' : ''}`}
                onClick={() => { setCrewMenu(null); it.run(); }}>
                <Icon name={it.icon} size={14} /><span>{it.label}</span>
              </button>
            ))}
          </div>, document.body)}
        {/* 두 창은 body로 올린다 — 사이드바 판의 backdrop-filter가 고정 위치의 기준 상자가 돼 창이 사이드바 안에 갇혔다(유건 2026-12-09) */}
        {renameCrew && typeof document !== 'undefined' && createPortal(
          <InputModal title={t('nav.crewMenu.renameTitle')} label={t('nav.crewMenu.renameLabel')} defaultValue={renameCrew.name} confirmLabel={t('nav.crewMenu.rename')} busy={crewBusy}
            onConfirm={async (v) => { const name = String(v ?? '').trim(); if (!name || name === renameCrew.name) { setRenameCrew(null); return; } setCrewBusy(true); try { await patchCrew(renameCrew.slug, { name }); setRenameCrew(null); refresh(); } catch { refresh(); } finally { setCrewBusy(false); } }}
            onClose={() => setRenameCrew(null)} />, document.body)}
        {/* 대화 화면 카드의 「삭제」와 같은 창·같은 문구(유건 「카드와 삭제 시에 뜨는 팝업은 동일하게」) */}
        {fireCrew && typeof document !== 'undefined' && createPortal(
          <DangerModal title={t('chat.fireTitle')} description={t('chat.fireDesc')} requireText={fireCrew.name || fireCrew.slug} phraseKey="danger.phrase.fire" confirmLabel={t('chat.fireConfirm')} busy={crewBusy}
            onConfirm={async () => { setCrewBusy(true); try { const r = await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(fireCrew.slug)}`, { method: 'DELETE' }); if (r.ok) { leaveIfOpen(fireCrew.slug); setFireCrew(null); } } finally { setCrewBusy(false); refresh(); window.dispatchEvent(new Event('argo:refresh')); } }}
            onClose={() => setFireCrew(null)} />, document.body)}
        {brokenCardsOf(data) && <BrokenCardsNote broken={brokenCardsOf(data)} onRetry={refresh} />} {/* 못 읽은 크루 카드 — 누르면 파일 위치·다시 읽기(L2·2차 L7) */}
        <Link
          href={L(`/c/${ws}`)}
          className="nav-item side-hire"
          style={{ color: 'var(--fg-3)', fontSize: 12.5 }}
          onClick={(e) => {
            // 새 탭/새 창(cmd·ctrl·shift·중클릭)은 기본 앵커 동작 보존 — 좌클릭만 가로챈다.
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            // 새로고침 대신 — Deck의 크루 추가 입력창으로 스크롤·포커스 + 깜빡.
            e.preventDefault();
            try { sessionStorage.setItem('argo:hire', '1'); } catch { /* 프라이빗 모드 */ }
            if (pathname === `/c/${ws}`) window.dispatchEvent(new Event('argo:hire'));
            else router.push(L(`/c/${ws}`));
          }}
        >
          <Icon name="plus" size={15} /> {t('nav.hire')}
        </Link>
        </div>
        <div className="side-divider" aria-hidden="true" />

        {/* 피드백 — 인앱 모달로 작성 후 서버가 Supabase에 저장(브라우저 안 열림). 클라우드(로그인) 모드에서만. */}
        {me?.authOn && (
          <button
            type="button"
            className="nav-item"
            style={{ marginTop: 'auto', color: 'var(--fg-2)', width: '100%', textAlign: 'left', cursor: 'pointer', background: 'none', border: 0 }}
            onClick={() => setFbOpen(true)}
            title={t('nav.feedback')}
          >
            <Icon name="send" size={15} />
            <span style={{ flex: 1 }}>{t('nav.feedback')}</span>
          </button>
        )}
        {/* 휴지통 — 지운 대화(설정 › 기기·데이터의 보관함). 에이미 사이드바 맨 아래 「휴지통 N」 */}
        <Link href={L(`/c/${ws}/settings?tab=devices#trash`)} className="nav-item side-trash">
          <Icon name="trash" size={15} /><span style={{ flex: 1 }}>{t('nav.trash')}</span>{trashN > 0 && <span className="side-count">{trashN}</span>}
        </Link>
        <Link
          href={L(`/c/${ws}/settings`)}
          onClick={navClick(`/c/${ws}/settings`)}
          className={`nav-item side-settings${pathname.endsWith('/settings') ? ' active' : ''}`}
          style={me?.authOn ? undefined : { marginTop: 'auto' }}
        >
          <Icon name="settings" size={16} /> {t('nav.settings')}
        </Link>
        <div className={`side-footer${me?.authOn ? ' has-auth' : ''}`} style={{ marginTop: 6 }}>
          <Avatar name={data?.company?.name} sm />
          <span style={{ minWidth: 0, flex: 1 }}>
            <span style={{ display: 'block', fontSize: 12.5, fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {data?.company?.name ?? ''}
            </span>
            <span style={{ display: 'block', fontSize: 11, color: 'var(--fg-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {me?.sessionDead
                ? <Link href="/login" title={me.sessionDeadInfo ? `${t('me.sessionDead.title')}\n${t(`me.sessionDead.kind.${me.sessionDeadInfo.kind}`)} (${t('me.sessionDead.raw')}: ${me.sessionDeadInfo.reason})` : t('me.sessionDead.title')} style={{ color: 'var(--danger)', fontWeight: 700 }}>{t('me.sessionDead')}</Link>
                : me?.authOn ? (me.user?.email || '') : (data?.company ? nameplateOwner(data.company.owner) : '') /* 저장 기본값 'captain'을 그대로 보이지 않는다 — 명패와 같은 표시 함수(M10) */}
            </span>
          </span>
          {me?.authOn && (
            <form action="/auth/signout" method="post" style={{ flex: 'none' }}>
              <button className="btn sm" title={t('login.signOut')}>{t('login.signOut')}</button>
            </form>
          )}
        </div>
      </aside>

      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header className="topbar" ref={barRef}>
          {/* 폰 폭에서만 보인다(globals.css .side-toggle) — 사이드바 서랍 열기 */}
          <button type="button" className="btn sm btn-icon side-toggle" ref={sideToggleRef} onClick={() => setSideOpen((v) => !v)}
            aria-label={t('nav.menu')} aria-expanded={sideOpen} aria-controls="argo-side" style={{ flex: 'none' }}>
            <Icon name="menu" size={15} />
          </button>
          <span className="topbar-title" title={title}>{title}</span>
          {/* 페이지별 컨트롤 슬롯 — 크루 채팅이 세션 상태·카드·새 대화를 포털로 꽂는다(스티키 헤더 대체).
              display 포함 전부 CSS(globals #argo-topbar-slot) — 인라인 display가 있으면 좁은 셸(≤900px)의
              숨김 규칙(슬롯→밴드 전환)이 죽는다. 접기 판정은 fitBar(측정형)가 루트 속성으로 내린다. */}
          <div id="argo-topbar-slot" />
          <div className="topbar-spacer" style={{ flex: 1 }} />
          {appVersion && (updateVersion ? (updIsApp ? (
            <button type="button" onClick={updMoveFirst ? openUpdateCard : onUpdateBadge} disabled={updPhase === 'installing'}
              className="chip mono topbar-upd" title={updMoveFirst ? t('settings.update.where.title') : t('topbar.updateTitle', { v: updateVersion })}
              style={{ flex: 'none', fontSize: 10.5, color: 'var(--primary-strong)', borderColor: 'var(--primary)', cursor: updPhase === 'installing' ? 'default' : 'pointer' }}>
              {updPhase === 'installing' ? <ArgoSpinner size={10} /> : <span className="dot" style={{ background: 'var(--primary)' }} aria-hidden="true" />}
              {updPhase === 'installing' ? t('settings.update.installing') : t('topbar.update')}
            </button>
          ) : (
            <a className="chip mono topbar-upd" href="https://github.com/beyondworks/argo-agent/releases/latest" target="_blank" rel="noopener noreferrer"
              title={t('topbar.updateWebTitle', { v: updateVersion })}
              style={{ flex: 'none', fontSize: 10.5, color: 'var(--primary-strong)', borderColor: 'var(--primary)', textDecoration: 'none' }}>
              <span className="dot" style={{ background: 'var(--primary)' }} aria-hidden="true" />
              {t('topbar.updateWeb', { v: updateVersion })}
            </a>
          )) : (
            <span className="chip mono topbar-ver" title={t('topbar.version')} style={{ flex: 'none', fontSize: 10.5, color: 'var(--fg-3)' }}>
              v{appVersion}
            </span>
          ))}
          {loadFailed && data?.company && (
            // 접힌 칩은 아이콘(↻)만 남는다 — 점만 남으면 뜻도 누를 수 있다는 것도 알 수 없었다(2차 M2). 이름은 aria-label이 지킨다
            <button type="button" className="chip topbar-chip topbar-chip-error" onClick={refresh} title={t('shell.reloadFailHint')} aria-label={t('shell.reloadFail')}
              style={{ flex: 'none', cursor: 'pointer', color: 'var(--danger)', borderColor: 'currentColor' }}>
              <span className="dot" aria-hidden="true" /><span className="chip-icon"><Icon name="refresh" size={14} /></span><span className="chip-label">{t('shell.reloadFail')}</span>
            </button>
          )}
          {/* 이번 업데이트 칩 자리 — UpdateNotes가 접힌 안내를 여기에 그린다(덮는 것 없는 자리, UX-A01) */}
          <span id="argo-topbar-notes" style={{ display: 'contents' }} />
          <Clock />
          <TasksDock ws={ws} data={tasks} open={dockOpen} setOpen={setDockOpen} />
          {/* 검색은 받는 화면(데크·활동·기억)에서만 — 다른 화면에선 입력해도 반응이 없던 죽은 칸(UX-A03). 무엇을 찾는지 placeholder로 */}
          {searchScope(pathname, ws) && (
          <label className="search-pill">
            <Icon name="search" size={14} />
            <input suppressHydrationWarning placeholder={t(`search.${searchScope(pathname, ws)}`)} aria-label={t(`search.${searchScope(pathname, ws)}`)} value={q} onChange={(e) => setQ(e.target.value)} />
            {q && (
              <button onClick={() => setQ('')} style={{ color: 'var(--fg-3)', fontSize: 12, fontWeight: 700 }} aria-label={t('common.clear')}>✕</button>
            )}
          </label>
          )}
        </header>

        <div className="content-row">
        <main ref={contentRef} className="content" style={{ width: '100%' }}>
          {/* 이번 업데이트 펼친 카드 자리 — 비어 있으면 높이 0. 카드는 여기서 아래 내용을 밀어낼 뿐 버튼을 덮지 않는다(update-notes.jsx) */}
          <div id="argo-update-notes-slot" />
          {!data?.missing && !data?.loadError && <MsgrArchiveNotice ws={ws} />}
          {shellNote && (
            <p role="alert" style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--danger)', display: 'flex', gap: 8, alignItems: 'center' }}>
              {shellNote}
              <button type="button" className="btn sm" onClick={() => setShellNote('')} aria-label={t('common.close')}>×</button>
            </p>
          )}
          {data?.missing ? (
            <div className="empty" style={{ marginTop: 40 }}>
              {t('shell.notFound')} <Link href="/" style={{ color: 'var(--primary-strong)', fontWeight: 700 }}>{t('shell.backHome')}</Link>
            </div>
          ) : data?.loadError ? (
            // 처음부터 못 받았다 — 없음이 아니라 일시 실패다. 다시 시도와 홈 길을 함께 준다(F3).
            <div className="empty" style={{ marginTop: 40, display: 'grid', gap: 12, justifyItems: 'center' }}>
              <span>{t('shell.loadFail')}</span>
              <span style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-primary sm" onClick={refresh}>{t('common.retry')}</button>
                <Link href="/" className="btn sm" style={{ textDecoration: 'none' }}>{t('shell.backHome')}</Link>
              </span>
            </div>
          ) : children}
        </main>
        {side && !data?.missing && !data?.loadError && (
          <SplitPane ws={ws} side={side} sideStr={sideStr} onClose={closeSide}
            title={side.type === 'crew' ? (agents.find((a) => a.slug === side.key)?.name ?? side.key) : side.key.split('/').pop().replace(/\.md$/, '')}
            subtitle={side.type === 'crew' ? (agents.find((a) => a.slug === side.key)?.role || '') : ''} />
        )}
        </div>
      </div>
      {renameTeam != null && (
        <InputModal title={t('deck.renameTeam')} label={t('deck.renameTeamPrompt', { team: renameTeam })} defaultValue={renameTeam}
          confirmLabel={t('common.save')} onConfirm={doRenameTeam} onClose={() => setRenameTeam(null)} />
      )}
      {fbOpen && <FeedbackModal onClose={() => setFbOpen(false)} />}
      <UpdateNotes current={appVersion} ready={versionReady} isApp={updIsApp}
        blocked={updateNotesBlocked({ data, tasks, dockOpen, fbOpen, renameTeam, updPhase })} />
    </div>
  );
}
