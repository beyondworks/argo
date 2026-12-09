'use client';
// 설정 — 회사 정보 수정, 제원, 위험 구역(보관).
import { Suspense, use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Tabs, useRememberedTab, Icon, Avatar, Spinner, Skeleton, DangerModal, ConfirmModal, api, imeGuard, isTauriApp, artifactDownload, openBillingPortal, openFolderDialog, isFolderDialogBroken, FOLDER_DIALOG_EVENT } from '../../../ui';
import { useLang, adjustZoom } from '../../../i18n';
import { failureReason, responseError } from '../../../lib/error-text.mjs'; // 실패 이유 — 빈 이유·브라우저 원문 없이(UL5)
import { useTheme, THEMES, readGlassAlpha, setGlassAlpha, GLASS_ALPHA_DEFAULT, readGlassSkin, setGlassSkin } from '../../../theme';
import { AiConnectionCard, fieldStyle, usableRunnerNames } from '../../../runner-connect';
import { useAppUpdate } from '../../../use-app-update';
import { MOVE_REQUIRED } from '../../../update-location.mjs';
import LocalAssetImport from '../../../components/LocalAssetImport';
import { accountPlan, trialBadgeState } from '../../../../src/entitlement.mjs';

// Argo Messenger 받기 — 맥·윈도우 설치파일만 걸던 것을 앱 스토어·Play까지 있는 안내 페이지 한 곳으로(CX-12). 오피스 진입 버튼(CX-13)은 오피스가 비공개라 뺐다(유건 2026-10-10).
import { msgrGetLink, msgrPausedView, linkStatusView, msgrCardView, runtimeWaitingKey, runtimeAction, pausedLabelKey, personalCardView, msgrSetupReason, msgrRuntimeBesideSetup, pauseSoon, tabReturnDue } from './msgr-card.mjs';
import { keepChoices, togglePick, pickReady, hereSlugs, sameAsActive, FREE_AGENT_LIMIT } from './keep-choices.mjs'; // 무료 계정이 유지할 에이전트를 고른다(2026-10-12 제보)
import MsgrArchiveSection from './msgr-archive-section';
import { waitlistArchiveLine } from './msgr-archive-view.mjs'; // 출시 알림 카드의 '옮겨진 메신저 기록' 한 줄 // 메신저 기록 옮기기 진행·완료·다시 받기(0.1.113)
import ArchivedCompaniesCard from '../../../archived-companies'; // 보관한 회사 되돌리기 — 홈에도 같은 카드(UM3)
import { FolderField, ImportCard } from '../import-card'; // 옵시디언 가져오기 — 기억 화면 「기억 설정」 탭과 같이 쓴다(2026-12-08)
import { trashFailKind } from './trash-fail.mjs'; // 보관함 항목이 이미 사라졌는지(2차 M3)
import { saveWithRevert } from './save-revert.mjs'; // 저장 실패면 되돌린다(F9)
import { syncErrorView } from './sync-error.mjs'; // 동기화 원문 → 사용자 문구(F10)
import { listView } from '../../../lib/list-view.mjs'; // 조회 실패 ≠ 비어 있음(F12)

const CONTACT = process.env.NEXT_PUBLIC_ARGO_CONTACT || '';
// 설정 탭 — 각 카드는 정확히 한 탭에만 속한다(test/tabs-layout). 렌더 순서: 작은 카드 → 전폭(.wide) 카드.
// 연결 탭의 아르고 메신저(알림 받을 메신저의 '아르고 메신저' 칸·메신저 연결 카드)를 뺀다(유건 2026-12-09 「연결쪽에 '아르고 메신저' 빼버리고」). 코드는 두고 이 값만 바꾸면 돌아온다.
const SETTINGS_MSGR = false;
const SETTINGS_TABS = ['general', 'ai', 'connections', 'connectors', 'secrets', 'devices', 'danger']; // 커넥터·비밀 값 = 에이미 설정과 같은 두 탭(유건 2026-12-09)
import { checkoutUrl } from './checkout-link.mjs';
import { connectorRows, browserRows } from './connector-rows.mjs'; // 에이미 커넥터 목록 × 서버 줄(유건 2026-12-09)
import { CONNECTOR_LOGO } from '../connector-logos.mjs';
import SecretsCard from './secrets-card'; // 비밀 값 — 운영체제 입력 창(유건 2026-12-09, #1237)
import { openAuthUrl } from './connector-open.mjs'; // 커넥터 인가 창 — 앱에서는 시스템 브라우저(2026-10-28 제보)
import { gistLabel } from '../../../lib/gist-display.mjs'; // 메신저 머리말을 뗀 요약(UX-A08)
import { nameplateOwner } from '../../../lib/nameplate-owner.mjs'; // 명패 사용자 줄 — 기본값 'captain'을 그대로 보이지 않는다(M10)
const LS_MONTHLY = process.env.NEXT_PUBLIC_LS_CHECKOUT_MONTHLY || '';
const LS_YEARLY = process.env.NEXT_PUBLIC_LS_CHECKOUT_YEARLY || '';

export default function SettingsPage({ params }) {
  return (
    <Suspense>
      <Settings params={params} />
    </Suspense>
  );
}

function Settings({ params }) {
  const { ws } = use(params);
  const { t, lang } = useLang();
  const router = useRouter();
  const [data, setData] = useState(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  // 탭 — 딥링크 ?ai=1(데크/홈의 "연결하기")은 AI 연결 탭을, ?tab=<id>는 그 탭을 연다. 그 외엔 마지막 탭(localStorage) → 일반.
  const sp = useSearchParams();
  const wantTab = sp.get('ai') ? 'ai' : sp.get('tab');
  const { theme: curTheme } = useTheme();
  const glassLook = String(curTheme ?? '').startsWith('aimee'); // 에이미 룩에서만 러너를 연결됨·미연결로 묶는다
  // 주소에 탭이 없으면 늘 「일반」부터(유건 2026-12-09 「설정 페이지로 이동하면 '일반'부터 보여야하는데 항상 기기데이터부터 열리네」) — 마지막 탭 기억은 쓰지 않는다
  const [tab, setTab] = useRememberedTab('argo-settings-tab', SETTINGS_TABS, 'general', wantTab || 'general');
  useEffect(() => { window.dispatchEvent(new CustomEvent('argo:settings-tab', { detail: tab })); }, [tab]);
  // 이미 설정 화면에 있을 때 주소의 탭이 바뀌면(사이드바 「휴지통」 → ?tab=devices#trash) 그 탭으로 옮긴다 — 전에는 처음 열 때만 읽어 탭이 그대로였다(유건 2026-12-09 「휴지통 누르면 이동이 안 됨」)
  useEffect(() => { if (wantTab && SETTINGS_TABS.includes(wantTab)) setTab(wantTab); }, [wantTab]);
  // #trash 같은 자리 표지 — 탭 내용이 그려진 뒤 그 카드로 내린다(Next 링크의 해시 이동은 카드가 아직 없으면 놓친다)
  useEffect(() => {
    const go = () => { const id = window.location.hash.slice(1); if (!id) return; let n = 0; const tick = () => { const el = document.getElementById(id); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); else if (n++ < 20) setTimeout(tick, 100); }; tick(); };
    go(); window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, [tab, sp]);
  // 메신저 중단 스위치 — 연결 탭을 열 때 이관 상태 GET 한 번(서버가 스위치 RPC를 10분 캐시하고 동시 요청은 한 번으로 묶는다). 켜지면 메신저 항목을 화면에서 뺀다(msgrPausedView)
  const [msgrPaused, setMsgrPaused] = useState(null); // null = 아직 모름(카드 자리를 비운다), 응답·실패 뒤 true/false
  const [msgrArchive, setMsgrArchive] = useState(null); // 같은 응답 — 출시 알림 카드의 '옮겨진 메신저 기록' 한 줄(waitlistArchiveLine)
  useEffect(() => { setMsgrPaused(null); setMsgrArchive(null); }, [ws]);
  useEffect(() => {
    if (!SETTINGS_MSGR || tab !== 'connections' || msgrPaused !== null) return; // 메신저를 안 그리면 이관 상태도 묻지 않는다 // 한 번 알면 탭을 오가도 다시 묻지 않는다
    let live = true;
    api(`/api/companies/${ws}/msgr-archive`).then((d) => { if (live) { setMsgrPaused(d?.paused === true); setMsgrArchive(d ?? null); } }).catch(() => { if (live) setMsgrPaused(false); }); // 실패 = 모름 → main과 같은 카드
    return () => { live = false; };
  }, [ws, tab, msgrPaused]);
  const pv = msgrPausedView(msgrPaused, { known: msgrPaused !== null, v2: msgrArchive?.v2 === true }); // v2 = 새 메신저 연결(옛 브리지 꺼짐) — 옛 카드 대신 새 메신저 안내

  useEffect(() => {
    api(`/api/companies/${ws}`).then((d) => {
      setData(d);
      setName(d.company?.name ?? '');
    }).catch(() => setData({}));
    // 의존은 ws뿐 — lang을 넣으면 cmd+/ 언어 전환이 재조회를 일으켜 **입력 중이던 회사 이름을
    // 서버값으로 되돌린다**(분리 검수 LOW). lang 의존은 원래 예산 원화 재포맷용이었는데 그 입력이
    // 사라졌다(2026-08-19) — 남은 의존은 회귀만 만든다.
  }, [ws]);

  async function saveName(e) {
    e.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true); setMsg('');
    try {
      // 월 지출 한도 입력 제거(유건 지시 2026-08-19) — 이름만 저장한다. 기존 budgetUsd 값은
      // 서버에 그대로 남고(삭제 아님) 이 PUT이 건드리지 않는다.
      await fetch(`/api/companies/${ws}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      }).then(async (r) => { if (!r.ok) throw new Error((await r.json()).error); });
      window.dispatchEvent(new Event('argo:refresh'));
      setMsg(t('settings.saved'));
    } catch (e2) {
      setMsg(String(e2.message));
    } finally {
      setSaving(false);
    }
  }

  // 명판 '엔진' = 실제 연결 러너 — 데크 명판과 같은 단일 진실(usableRunnerNames). 연결/해제 시 argo:refresh로 갱신.
  const [engines, setEngines] = useState(null);
  useEffect(() => {
    let alive = true;
    const pull = () => api(`/api/companies/${ws}/keys`)
      .then((k) => { if (alive) setEngines(usableRunnerNames(k.runners)); })
      .catch(() => {});
    pull();
    window.addEventListener('argo:refresh', pull);
    return () => { alive = false; window.removeEventListener('argo:refresh', pull); };
  }, [ws]);

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveErr, setArchiveErr] = useState('');
  async function archive() {
    setArchiving(true); setArchiveErr('');
    const r = await fetch(`/api/companies/${ws}`, { method: 'DELETE' }).catch(() => null);
    if (r?.ok) { router.push('/'); return; }
    // 실패 응답을 보지 않고 홈으로 가던 것(K72) — 보관이 안 됐는데 된 것처럼 보였다. 모달을 닫고 카드에 알린다.
    setArchiving(false); setArchiveOpen(false); setArchiveErr(t('settings.archive.failed'));
  }

  const c = data?.company;
  const rows = c && [
    [t('deck.nameplate.unit'), c.id],
    [t('deck.nameplate.captain'), nameplateOwner(c.owner, data?.userName)],
    [t('deck.nameplate.commissioned'), String(c.created ?? '').slice(0, 10)],
    [t('deck.nameplate.crew'), `${data.agents?.length ?? 0}`],
    [t('deck.nameplate.vault'), t('settings.nameplate.vaultVal', { n: data.memoryCount ?? 0, links: data.stats?.links ?? 0 })],
    [t('deck.nameplate.engine'), engines === null ? '—' : (engines.join(' · ') || t('deck.nameplate.engineNone'))],
    [t('settings.nameplate.runtime'), t('settings.nameplate.runtimeVal')],
  ];

  return (
    <div className="settings-page" style={{ display: 'grid', gap: 16, maxWidth: 1060, margin: '0 auto', width: '100%' }}>
      <span className="microlabel settings-head">{t('settings.head')}</span>
      <h1 className="settings-tab-title">{t(`settings.tab.${tab}`)}</h1>

      <Tabs label={t('settings.tab.label')} value={tab} onChange={setTab} className="settings-tabs" tabs={[
        { id: 'general', label: t('settings.tab.general') },
        { id: 'ai', label: t('settings.tab.ai') },
        { id: 'connections', label: t('settings.tab.connections') },
        { id: 'connectors', label: t('settings.tab.connectors') },
        { id: 'secrets', label: t('settings.tab.secrets') },
        { id: 'devices', label: t('settings.tab.devices') },
        { id: 'danger', label: t('settings.tab.danger'), tone: 'danger' },
      ]} />

      {tab === 'general' && (
      <div className="cardcols" data-tab-pane="general">
      <div className="cardrow">
      <form onSubmit={saveName} className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span className="card-title">{t('settings.companyInfo')}</span>
        <label style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0, gap: 5 }}>
          <span className="microlabel">{t('settings.companyName')}</span>
          <input suppressHydrationWarning
            value={name}
            onChange={(e) => setName(e.target.value)}
            {...imeGuard}
            style={{ minWidth: 0, width: '100%', height: 36, padding: '0 12px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 13.5 }}
          />
        </label>
        {/* 회사 기본 러너(K1, 유건 지시 2026-08-08) — 크루에 러너 미지정 시 이 러너부터 시도.
            연결된 러너가 2개 미만이면 스스로 렌더하지 않는다(선택의 의미가 없다).
            즉시 저장이라 이 폼의 submit(회사 이름 저장)과 무관하다. */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 'auto', paddingTop: 10 }}>
          <button className="btn btn-primary sm" disabled={saving || !name.trim()}>
            {saving ? <Spinner size={12} /> : t('settings.save')}
          </button>
          <span style={{ fontSize: 12, color: msg === t('settings.saved') ? 'var(--fg-2)' : 'var(--danger)' }}>{msg}</span>
        </div>
      </form>
      <div className="card settings-spec" style={{ padding: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <span className="card-title">{t('settings.spec')}</span>
          <span className="microlabel">{t('deck.snArgo')}</span>
        </div>
        {!rows ? <Skeleton h={130} /> : (
          <div style={{ display: 'grid', gap: 5 }}>
            {rows.map(([k, v]) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, borderBottom: '1px dashed var(--border-soft)', paddingBottom: 5 }}>
                <span className="microlabel">{k}</span>
                <span className="mono" style={{ fontSize: 11 }}>{v}</span>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
          <span className="barcode" aria-hidden="true" />
          <span className="microlabel">{t('deck.sailTogether')}</span>
        </div>
      </div>
      </div>
      <div className="cardrow">
      {/* 화면 언어 + 에이전트 응답 언어를 한 카드로(유건 2026-12-08 「언어카드 하나에 에이전트 응답 언어까지 합쳐」) */}
      <div className="card lang-merged">
        <LanguageCard />
        <CrewLanguageCard ws={ws} sysLang={data?.company?.lang} />
      </div>
      <ZoomCard />
      </div>
      <div className="cardrow"><FullAutoCard ws={ws} /></div>
      <div className="cardrow"><ThemeCard /></div>
      <div className="cardrow"><LocalAssetImport key={ws} ws={ws} /></div>
      </div>
      )}

      {tab === 'ai' && (
      <div className="cardcols" data-tab-pane="ai">
      <div className="cardrow"><DefaultEngineCard ws={ws} /></div>
      <div className="cardrow"><AiConnectionCard ws={ws} accordion grouped={glassLook} /></div>
      </div>
      )}

      {tab === 'connections' && (
      <div className="cardcols" data-tab-pane="connections">
      <div className="cardrow"><NotifyChannelsCard ws={ws} showMsgr={SETTINGS_MSGR && pv.showMsgrNotify} /></div>
      {SETTINGS_MSGR && <div className="cardrow">{pv.msgrCard === 'pending' ? null : pv.msgrCard === 'v2' ? <MsgrV2Card ws={ws} archive={msgrArchive} /> : pv.msgrCard === 'waitlist' ? <MsgrWaitlistCard archive={msgrArchive} /> : <MsgrCard ws={ws} agents={data?.agents ?? []} />}</div>}
      <div className="cardrow">
      <ConnectionCard ws={ws} kind="telegram" title={t('activity.telegram')}
        help={t('settings.conn.tgHelp')}
        agents={data?.agents ?? []} />
      </div>
      <div className="cardrow">
      <ConnectionCard ws={ws} kind="slack" title={t('activity.slack')}
        help={t('settings.conn.slackHelp')}
        agents={data?.agents ?? []} />
      </div>
      </div>
      )}

      {tab === 'connectors' && (
      <div className="cardcols" data-tab-pane="connectors">
      <div className="cardrow"><ConnectorsCard ws={ws} /></div>
      <div className="cardrow"><BrowsersCard ws={ws} /></div>
      </div>
      )}

      {tab === 'secrets' && (
      <div className="cardcols" data-tab-pane="secrets">
      <div className="cardrow"><SecretsCard ws={ws} agents={data?.agents ?? []} /></div>
      </div>
      )}

      {tab === 'devices' && (
      <div className="cardcols" data-tab-pane="devices">
      <div className="cardrow">
      <DevicesCard ws={ws} />
      <UpdateCard />
      <SystemPermissionsCard />
      </div>
      <div className="cardrow"><TerminalCommandCard /></div>
      <div className="cardrow">
      <ExportCard ws={ws} />
      <TrashCard ws={ws} />
      </div>
      <div className="cardrow"><WorkRootsCard ws={ws} /></div>
      <div className="cardrow"><SyncCard ws={ws} /></div>
      <div className="cardrow"><E2eeCard /></div>
      <div className="cardrow"><ImportCard ws={ws} /></div>
      </div>
      )}

      {tab === 'danger' && (
      <div className="cardcols" data-tab-pane="danger">
      <div className="cardrow">
      <div className="card" style={{ padding: 18, borderColor: 'var(--danger)', display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' }}>
          <span className="card-title" style={{ color: 'var(--danger)' }}>{t('settings.archive.title')}</span>
          <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: '6px 0 0' }}>
            {t('settings.archive.pathPrefix')}
            <span className="mono" style={{ fontSize: 11 }}> workspaces/.archive/</span>
            {t('settings.archive.pathSuffix')} {t('settings.archive.restoreHint')}
          </p>
        </div>
        <button className="btn sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)', flex: 'none' }} onClick={() => setArchiveOpen(true)}>
          <Icon name="trash" size={13} /> {t('settings.archive.btn')}
        </button>
        {archiveErr && <p role="alert" style={{ flexBasis: '100%', fontSize: 12, color: 'var(--danger)', margin: 0 }}>{archiveErr}</p>}
      </div>
      </div>
      <div className="cardrow"><ArchivedCompaniesCard /></div>
      </div>
      )}

      <div style={{ display: 'flex', gap: 14, fontSize: 11.5, color: 'var(--fg-3)', padding: '6px 2px 4px' }}>
        <Link href="/legal" style={{ color: 'inherit' }}>{t('legal.link')}</Link>
        {CONTACT && <a href={`mailto:${CONTACT}?subject=${encodeURIComponent(t('legal.feedbackSubject'))}`} style={{ color: 'inherit' }}>{t('legal.feedback')}</a>}
      </div>

      {archiveOpen && (
        <DangerModal
          title={t('settings.archive.title')}
          description={t('settings.archive.desc')}
          requireText={data?.company?.name ?? ''}
          phraseKey="danger.phrase.archive"
          confirmLabel={t('settings.archive.btn')}
          busy={archiving}
          onConfirm={archive}
          onClose={() => setArchiveOpen(false)}
        />
      )}
    </div>
  );
}

/** 언어 선택 — 각 옵션 라벨은 언제나 그 언어 자신으로 표기(국제 관례). 단축키 안내 포함. */
function LanguageCard() {
  const { lang, t, setLang } = useLang();
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  const kbd = isMac ? '⌘ + /' : 'Ctrl + /';
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.language')}</span>
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.language.desc')}</p>
      <div style={{ display: 'flex', gap: 8 }}>
        {[['ko', '한국어'], ['en', 'English']].map(([code, label]) => (
          <button
            key={code}
            className="chip"
            onClick={() => setLang(code)}
            aria-pressed={lang === code}
            style={{
              cursor: 'pointer', padding: '6px 16px', fontSize: 12.5,
              ...(lang === code ? { background: 'var(--fg)', color: 'var(--bg)', borderColor: 'var(--fg)' } : {}),
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 'auto', paddingTop: 10 }}>
        <span className="microlabel">{t('settings.language.shortcut')}</span>
        <span className="kbd mono" style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px' }}>{kbd}</span>
      </div>
    </div>
  );
}

/** 표시 배율 — 현재 배율 표시 + 조절 버튼(PR #334 후속: 단축키만으론 되돌릴 길을 화면에서 못 찾는다).
    로직은 전역 단축키(cmd +·−·0)와 같은 adjustZoom 하나를 공유하고, 단축키로 바뀔 때도
    argo:zoom 이벤트를 받아 현재값 표시가 따라온다. */
function ZoomCard() {
  const { t } = useLang();
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const read = () => setZoom(parseFloat(document.documentElement.style.zoom) || 1);
    read(); // 마운트 시 zoomBoot(layout.jsx)가 적용해 둔 값 반영
    window.addEventListener('argo:zoom', read);
    return () => window.removeEventListener('argo:zoom', read);
  }, []);
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  const mod = isMac ? '⌘' : 'Ctrl';
  // .chip은 flex 컨테이너라 textAlign이 자식(글리프)을 못 가운데 놓는다 — 글리프가 왼쪽에 붙던
  // 레이아웃 틀어짐(유건 제보 2026-08-31, 실측 leftGap 1px vs rightGap 24.5px)의 원인. justifyContent가 정답.
  const btn = { cursor: 'pointer', width: 34, padding: '6px 0', fontSize: 13, justifyContent: 'center' };
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.zoom')}</span>
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.zoom.desc')}</p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button className="chip" style={btn} aria-label={t('settings.zoom.out')} onClick={() => adjustZoom(-0.1)}>−</button>
        <span className="mono" style={{ fontSize: 13, minWidth: 44, textAlign: 'center' }} aria-live="polite">{Math.round(zoom * 100)}%</span>
        <button className="chip" style={btn} aria-label={t('settings.zoom.in')} onClick={() => adjustZoom(0.1)}>+</button>
        <button className="chip" style={{ cursor: 'pointer', padding: '6px 14px', fontSize: 12.5 }} onClick={() => adjustZoom(null)}>{t('settings.zoom.auto')}</button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 'auto', paddingTop: 10, flexWrap: 'wrap' }}>
        <span className="microlabel">{t('settings.zoom.shortcut')}</span>
        {[`${mod} +`, `${mod} −`, `${mod} 0`].map((k) => (
          <span key={k} className="kbd mono" style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px' }}>{k}</span>
        ))}
      </div>
    </div>
  );
}

/** 풀 오토 모드 — 회사 단위 스위치(유건 확정 2026-09-26), 기본 꺼짐. 저장은 company.json(credSync·
    computerUse와 같은 관례 — PUT /api/companies/[ws], 서버가 불리언만 통과시킨다). company.json은
    이미 크루 셸 쓰기 금지 목록(permission-gate.mjs WS_CONTROL_FILES)에 있어 이 필드도 같은 가드를
    받는다 — 크루가 이 파일을 직접 고쳐 스스로 켤 수 없다. */
function FullAutoCard({ ws }) {
  const { t } = useLang();
  const [value, setValue] = useState(null); // null = 로딩
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    api(`/api/companies/${ws}`).then((d) => setValue(d.company?.fullAuto === true)).catch(() => {});
  }, [ws]);
  async function save(next) {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const r = await fetch(`/api/companies/${ws}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullAuto: next }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || t('settings.fullAuto.saveErr'));
      setValue(next);
    } catch (e) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }
  return (
    <div className="card" style={{ padding: 18, display: 'grid', gap: 8 }}>
      <span className="card-title">{t('settings.fullAuto.title')}</span>
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.fullAuto.desc')}</p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 10 }}>
        {value === null ? <Skeleton h={18} w={90} /> : (
          <>
            <span className={value ? 'pill ok' : 'pill'}>{value ? t('settings.fullAuto.on') : t('settings.fullAuto.off')}</span>
            <button type="button" className="btn sm" disabled={busy} onClick={() => save(!value)}>
              {busy ? <Spinner size={12} /> : value ? t('settings.fullAuto.turnOff') : t('settings.fullAuto.turnOn')}
            </button>
          </>
        )}
      </div>
      {err && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{err}</span>}
    </div>
  );
}

/** 크루 응답 언어 — 시스템(크루 생성) 언어. 화면 언어(argo-lang)와 별개로 회사 단위(company.lang) 저장.
    크루 답변·페르소나·기억이 이 언어를 따른다(백엔드 chat.mjs가 회사 lang을 강제). */
function CrewLanguageCard({ ws, sysLang }) {
  const { t } = useLang();
  const [cur, setCur] = useState(sysLang === 'en' ? 'en' : 'ko');
  const [err, setErr] = useState('');
  useEffect(() => { setCur(sysLang === 'en' ? 'en' : 'ko'); }, [sysLang]);
  // 저장 실패면 이전 값으로 되돌리고 안내한다(F9 — 실패해도 화면은 바뀐 값이었다)
  const pick = async (code) => {
    if (code === cur) return;
    setErr('');
    const ok = await saveWithRevert({ prev: cur, next: code, apply: setCur,
      save: async (v) => (await fetch(`/api/companies/${ws}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: v }) })).ok });
    if (ok) window.dispatchEvent(new Event('argo:refresh'));
    else setErr(t('settings.saveFailReverted'));
  };
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.crewLanguage')}</span>
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.crewLanguage.desc')}</p>
      <div style={{ display: 'flex', gap: 8 }}>
        {[['ko', '한국어'], ['en', 'English']].map(([code, label]) => (
          <button
            key={code}
            className="chip"
            onClick={() => pick(code)}
            aria-pressed={cur === code}
            style={{
              cursor: 'pointer', padding: '6px 16px', fontSize: 12.5,
              ...(cur === code ? { background: 'var(--fg)', color: 'var(--bg)', borderColor: 'var(--fg)' } : {}),
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {err && <span role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>{err}</span>}
    </div>
  );
}

/** 테마 스와치 — 각 테마의 캔버스/카드/프라이머리 토큰을 그대로 보여주는 미니 프리뷰. */
const THEME_SWATCHES = {
  // 등록을 빠뜨리면 칩의 색 점이 **빈 원**으로 나온다(실사용 지적 2026-08-01) — 새 테마를 넣을 때 함께.
  graphite: ['#f0f0f0', '#202020', '#1a1a1a'],   // 자동 — 밝은 판·어두운 판을 함께 보여 시스템 따라감을 드러낸다
  'graphite-light': ['#f0f0f0', '#ffffff', '#1a1a1a'],
  'graphite-dark': ['#202020', '#252525', '#ededed'],
  linen: ['#e9e6df', '#1f1e1b', '#e8e400'],   // 자동 — 그레이지 판·차콜 판 + 옐로 마크
  'linen-light': ['#e9e6df', '#fbfaf7', '#1f1e1b'],
  'linen-dark': ['#1f1e1b', '#2a2926', '#ececea'],
  argo: ['#e3e5d6', '#e9ebdd', '#22241c'],
  calm: ['#eff1f4', '#f8f9fb', '#5a6b8c'],
  'calm-dark': ['#1b1e24', '#22262e', '#8098bd'],
  apple: ['#f5f5f7', '#ffffff', '#0071e3'],
  'apple-dark': ['#161617', '#2c2c2e', '#0a84ff'],
  glass: ['#c9d8f2', '#eef3fb', '#0071e3'],
  'glass-dark': ['#1c1c1e', '#39393d', '#0a84ff'],
  clay: ['#ede6d4', '#f6f1e3', '#176862'],
  porcelain: ['#ededeb', '#f6f6f4', '#3478f6'],
  mist: ['#b9c6cd', '#eef3f2', '#5e8b7e'],
  frost: ['#0b0d12', '#2a303c', '#3e82f7'],
  'cream-pop': ['#faf3e8', '#191919', '#ec6bb8'],
  peach: ['#fbeee1', '#fffaf2', '#e2795e'],
  retro: ['#efe3d0', '#f7edda', '#f05423'],
  sketch: ['#fbf7e4', '#fdfaec', '#e9c93a'],
  'tokyo-night': ['#1a1b26', '#292e42', '#7aa2f7'],
  nord: ['#2e3440', '#434c5e', '#88c0d0'],
  everforest: ['#2d353b', '#3d484d', '#a7c080'],
  dracula: ['#282a36', '#44475a', '#bd93f9'],
  monokai: ['#2d2a2e', '#403e41', '#ffd866'],
  'rose-pine': ['#191724', '#26233a', '#c4a7e7'],
  // VS Code 임포트 (마켓플레이스 팔레트 정밀 이식)
  'codex-gh-light': ['#ffffff', '#f6f8fa', '#28a745'],
  'codex-gh-dark': ['#0d1117', '#010409', '#238636'],
  enjoyer: ['#f5f5f5', '#eeeeee', '#818181'],
  'minimal-light': ['#fafafa', '#ffffff', '#007acc'],
  'minimal-dark': ['#2e3440', '#373d48', '#81a1c1'],
};

// 아르고 시그니처 = 라이트/다크/시스템 3-모드. 나머지 테마는 "다른 스킨"으로 분리(모드 토글과 중복 제거).
// 기본 패밀리 3종(그래파이트=기본, 아르고=시그니처, 리넨=메신저 기본) × 모드 3종(시스템/라이트/다크). 패밀리 코드: 시스템 자동은
// 접미 없음, 고정은 -light/-dark. 다른 스킨(목록)은 패밀리 밖이라 모드 세그먼트가 적용되지 않는다.
const FAMILIES = [['aimee', 'settings.family.aimee'], ['graphite', 'settings.family.graphite'], ['argo', 'settings.family.argo'], ['linen', 'settings.family.linen']];
const MODE_SUFFIX = [['', 'settings.mode.system'], ['-light', 'settings.mode.light'], ['-dark', 'settings.mode.dark']];
const FAMILY_CODES = FAMILIES.flatMap(([f]) => MODE_SUFFIX.map(([sfx]) => `${f}${sfx}`));
const ARGO_CODES = FAMILY_CODES;
/** 글래스 테마 투명도 조절바 — 에이미 설정 「가운데 창 투명도」「옆 패널 투명도」와 같은 줄 구성(유건 2026-12-08). */
function GlassRange({ which }) {
  const { t } = useLang();
  const [v, setV] = useState(GLASS_ALPHA_DEFAULT);
  useEffect(() => { setV(readGlassAlpha(which)); }, [which]);
  const set = (n) => { setV(n); setGlassAlpha(which, n); };
  return (
    <div className="glass-range">
      <div>
        <div className="glass-range-title">{t(`settings.glass.${which}`)}</div>
        <p className="glass-range-desc">{t(`settings.glass.${which}.desc`)}</p>
      </div>
      <div>
        <input type="range" min={0.4} max={1} step={0.02} value={v} onChange={(e) => set(Number(e.target.value))} aria-label={t(`settings.glass.${which}`)} />
        <div className="glass-range-ticks">
          <button type="button" onClick={() => set(0.4)}>{t('settings.glass.more')}</button>
          <button type="button" onClick={() => set(GLASS_ALPHA_DEFAULT)}>{t('settings.glass.reset')}</button>
          <button type="button" onClick={() => set(1)}>{t('settings.glass.less')}</button>
        </div>
      </div>
    </div>
  );
}

function ThemeCard() {
  const { theme, setTheme } = useTheme();
  const { t } = useLang();
  const skins = THEMES.filter((c) => !ARGO_CODES.includes(c));
  // 현재 패밀리·모드 — 패밀리 밖 스킨이면 둘 다 비선택(세그먼트가 거짓 표시를 하지 않게)
  const family = FAMILIES.map(([f]) => f).find((f) => theme === f || theme.startsWith(`${f}-`)) ?? null;
  const mode = family ? theme.slice(family.length) : null;
  // 글래스 테마에서 스킨을 고르면 테마를 바꾸지 않고 그 스킨의 바탕·카드·포인트 색을 글래스 모양에 입힌다(유건 2026-12-08 「원래 있던 스킨 선택해도 베리에이션 되어야 한다고」).
  // 어두운 바탕 스킨이면 글래스 다크로, 밝은 바탕이면 글래스 라이트로 맞춘다. 같은 칩을 다시 누르면 기본 글래스로 돌아간다.
  const [glassSkin, setGlassSkinState] = useState(null);
  useEffect(() => { setGlassSkinState(readGlassSkin()?.code ?? null); }, []);
  const pickGlassSkin = (code) => {
    if (glassSkin === code) { setGlassSkin(null); setGlassSkinState(null); return; }
    const [bg, card, primary] = THEME_SWATCHES[code] ?? [];
    if (!bg) return;
    const hex = bg.replace('#', ''); const lum = (parseInt(hex.slice(0, 2), 16) * 0.299 + parseInt(hex.slice(2, 4), 16) * 0.587 + parseInt(hex.slice(4, 6), 16) * 0.114) / 255;
    setGlassSkin({ code, bg, card, primary });
    setGlassSkinState(code);
    setTheme(lum < 0.5 ? 'aimee-dark' : 'aimee-light');
  };
  const segBtn = (on) => ({
    cursor: 'pointer', border: 0, borderRadius: 999, padding: '6px 18px', fontSize: 12.5, fontWeight: 600,
    background: on ? 'var(--primary)' : 'transparent', color: on ? 'var(--primary-fg)' : 'var(--fg-2)', transition: 'background 0.15s, color 0.15s',
  });
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 모드 — 시스템/라이트/다크 세그먼트 (아르고 시그니처 테마의 밝기) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
        <span className="card-title">{t('settings.mode')}</span>
        <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.mode.desc')}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div role="group" aria-label={t('settings.family')}
            style={{ display: 'inline-flex', flexWrap: 'wrap', maxWidth: '100%', gap: 3, alignSelf: 'flex-start', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 20, padding: 3 }}>
            {FAMILIES.map(([f, label]) => (
              <button key={f} onClick={() => setTheme(`${f}${mode ?? ''}`)} aria-pressed={family === f} style={segBtn(family === f)}>{t(label)}</button>
            ))}
          </div>
          <div role="group" aria-label={t('settings.mode')}
            style={{ display: 'inline-flex', flexWrap: 'wrap', maxWidth: '100%', gap: 3, alignSelf: 'flex-start', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 20, padding: 3 }}>
            {MODE_SUFFIX.map(([sfx, label]) => (
              <button key={sfx} onClick={() => setTheme(`${family ?? 'graphite'}${sfx}`)} aria-pressed={family != null && mode === sfx} style={segBtn(family != null && mode === sfx)}>{t(label)}</button>
            ))}
          </div>
        </div>
      </div>
      {family === 'aimee' && <GlassRange which="main" />}
      {family === 'aimee' && <GlassRange which="side" />}
      {/* 다른 스킨 — 아르고 대신 다른 색 테마 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
        <span className="card-title">{t('settings.theme.skin')}</span>
        <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t(family === 'aimee' ? 'settings.theme.skin.descGlass' : 'settings.theme.skin.desc')}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {/* 글래스 기본 색으로 돌아가는 칩(유건 2026-12-08 「그냥 오리지널 스킨을 하나 추가해둬」) — 스킨 색을 지우고 시스템 밝기 글래스로 */}
          {family === 'aimee' && (
            <button key="original" className="chip" aria-pressed={glassSkin === null}
              onClick={() => { setGlassSkin(null); setGlassSkinState(null); setTheme('aimee'); }}
              style={{ cursor: 'pointer', padding: '6px 16px', fontSize: 12.5, textTransform: 'none', letterSpacing: 0, height: 'auto', minHeight: 28,
                ...(glassSkin === null ? { background: 'var(--fg)', color: 'var(--bg)', borderColor: 'var(--fg)' } : {}) }}>
              <span aria-hidden="true" style={{ display: 'inline-flex', gap: 2, marginRight: 6 }}>
                {['#ebeae6', '#ffffff', '#eef26b'].map((c, i) => <span key={i} style={{ width: 8, height: 8, borderRadius: 999, background: c, border: '1px solid var(--border-soft)' }} />)}
              </span>
              <span>{t('settings.theme.original')}</span>
            </button>
          )}
          {skins.map((code) => {
            const [bg, card, primary] = THEME_SWATCHES[code] ?? [];
            return (
              <button
                key={code}
                className="chip"
                onClick={() => (family === 'aimee' ? pickGlassSkin(code) : setTheme(code))}
                aria-pressed={family === 'aimee' ? glassSkin === code : theme === code}
                style={{
                  cursor: 'pointer', padding: '6px 16px', fontSize: 12.5, textTransform: 'none', letterSpacing: 0,
                  maxWidth: '100%', height: 'auto', minHeight: 28, whiteSpace: 'normal', textAlign: 'left', overflowWrap: 'anywhere',
                  ...((family === 'aimee' ? glassSkin === code : theme === code) ? { background: 'var(--fg)', color: 'var(--bg)', borderColor: 'var(--fg)' } : {}),
                }}
              >
                <span aria-hidden="true" style={{ display: 'inline-flex', gap: 2, marginRight: 6 }}>
                  {[bg, card, primary].map((c, i) => (
                    <span key={i} style={{ width: 8, height: 8, borderRadius: 999, background: c, border: '1px solid var(--border-soft)' }} />
                  ))}
                </span>
                <span style={{ minWidth: 0 }}>{t(`settings.theme.${code}`)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}


/** 회사 데이터 내보내기 — 지정 폴더로 복사(백업·이사·보관. A갈래 신고 대응 2026-07-28).
    자격 파일(.secrets·connections·mcp)·심링크는 제외된다 — 정책 정본은 src/export.mjs. */
function ExportCard({ ws }) {
  const { t } = useLang();
  const [dest, setDest] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { target, files }
  const [err, setErr] = useState('');

  async function doExport(e) {
    e.preventDefault();
    if (busy || !dest.trim()) return;
    setBusy(true); setErr(''); setResult(null);
    try {
      const r = await api(`/api/companies/${ws}/export`, { dest: dest.trim() });
      setResult(r);
    } catch (ex) {
      const key = `settings.workroots.err.${String(ex.message || '')}`; // 목적지 검증 코드 공유(workroots 재사용)
      const mapped = t(key);
      setErr(mapped === key ? t('settings.export.err') : mapped);
    } finally { setBusy(false); }
  }

  return (
    <div className="card" style={{ padding: 18, display: 'grid', gap: 8, alignContent: 'start' }}>
      <span className="card-title">{t('settings.export.title')}</span>
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.export.desc')}</p>
      <form onSubmit={doExport} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <FolderField value={dest} onChange={setDest} placeholder={t('settings.export.placeholder')}
          pickTitle={t('settings.export.pickTitle')} disabled={busy} />
        <button className="btn" type="submit" disabled={busy || !dest.trim()} style={{ flex: 'none' }}>{busy ? <Spinner /> : t('settings.export.run')}</button>
      </form>
      {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: 0 }}>{err}</p>}
      {result && (
        <p style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>
          {t('settings.export.done', { n: result.files })}
          <span className="mono" style={{ fontSize: 10.5, display: 'block', overflowWrap: 'anywhere' }}>{result.target}</span>
        </p>
      )}
      <p style={{ fontSize: 11, color: 'var(--fg-3)', margin: '2px 0 0', lineHeight: 1.6 }}>{t('settings.export.note')}</p>
    </div>
  );
}


/** 보관함 — 삭제된 대화(회사 전체)를 모아 복구·영구삭제. 삭제=chats/.trash/로 이동(비파괴). */
function TrashCard({ ws }) {
  const { t, lang } = useLang();
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState('');            // 처리 중 항목 id
  const [purgeTarget, setPurgeTarget] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false); // 조회 실패 — '비어 있습니다'로 보이지 않게(F12)
  const [actionErr, setActionErr] = useState('');     // 복구·영구 삭제 실패 안내(F12 — 무표시였다)
  const load = useCallback(() => {
    setLoadFailed(false);
    api(`/api/companies/${ws}/trash`).then((d) => setItems(d.items ?? [])).catch(() => { setItems(null); setLoadFailed(true); });
  }, [ws]);
  useEffect(load, [load]);
  async function restore(it) {
    setBusy(it.id); setActionErr('');
    try { await api(`/api/companies/${ws}/trash`, { id: it.id }); load(); }
    catch (e) {
      // 항목이 이미 사라졌으면(다른 곳에서 복구·삭제) 다시 눌러도 같은 결과 — 안내하고 목록을 다시 읽어 그 항목을 뺀다(2차 M3)
      if (trashFailKind(e) === 'gone') { setActionErr(failureReason(e, t)); load(); }
      else setActionErr(t('settings.trash.restoreFail', { msg: failureReason(e, t) }));
    } finally { setBusy(''); }
  }
  async function doPurge() {
    const it = purgeTarget; setPurgeTarget(null);
    if (!it) return;
    setBusy(it.id); setActionErr('');
    try {
      const r = await fetch(`/api/companies/${ws}/trash?id=${encodeURIComponent(it.id)}`, { method: 'DELETE' });
      if (!r.ok) throw responseError(r, await r.json().catch(() => ({})), lang); // 오류 코드·상태를 실어 failureReason이 상태별 문구를 고른다
      load();
    } catch (e) {
      if (trashFailKind(e) === 'gone') { setActionErr(failureReason(e, t)); load(); }
      else setActionErr(t('settings.trash.purgeFail', { msg: failureReason(e, t) }));
    } finally { setBusy(''); }
  }
  const view = listView(items, loadFailed);
  return (
    <div id="trash" className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.trash')}{items?.length ? ` · ${items.length}` : ''}</span>
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.trash.desc')}</p>
      {view === 'error' ? (
        <span role="alert" style={{ fontSize: 12.5, color: 'var(--danger)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {t('settings.trash.loadFail')}
          <button type="button" className="btn sm" onClick={load}>{t('common.retry')}</button>
        </span>
      ) : view === 'loading' ? <Skeleton h={40} /> : view === 'empty' ? (
        <span style={{ fontSize: 12.5, color: 'var(--fg-3)' }}>{t('settings.trash.empty')}</span>
      ) : (
        <div style={{ display: 'grid', gap: 6 }}>
          {items.map((it) => (
            <div key={it.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', border: '1px solid var(--border-soft)', borderRadius: 10, minWidth: 0 }}>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.title || gistLabel(it.gist, t) || t('chat.sessions.untitled')}</span>
                <span className="nav-sub">{it.crew} · {new Date(it.ts).toLocaleDateString('sv-SE')} · {t('chat.sessions.msgs', { n: it.count })}</span>
              </span>
              <button type="button" className="btn sm" style={{ flex: 'none' }} disabled={busy === it.id} onClick={() => restore(it)}>
                {busy === it.id ? <Spinner size={11} /> : t('settings.trash.restore')}
              </button>
              <button type="button" className="btn sm" style={{ flex: 'none', color: 'var(--danger)', borderColor: 'var(--danger)' }} disabled={busy === it.id} onClick={() => setPurgeTarget(it)}>
                {t('settings.trash.purge')}
              </button>
            </div>
          ))}
        </div>
      )}
      {actionErr && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--danger)' }}>{actionErr}</p>}
      {purgeTarget && (
        <ConfirmModal
          title={t('settings.trash.purgeTitle')}
          description={t('settings.trash.purgeConfirm')}
          confirmLabel={t('settings.trash.purge')}
          tone="danger"
          onConfirm={doPurge}
          onClose={() => setPurgeTarget(null)}
        />
      )}
    </div>
  );
}



/** 외부 작업 폴더 — 사장이 지정한 폴더를 크루의 확장 책상으로 연다(fs 능력과 독립 — "전부"가 아니라
    "이 폴더만" 여는 더 좁은 위임). 기기 로컬(경로는 기기 고유값 — 동기화 안 됨). 실사용 신고 최다
    클러스터(홈 밖 경로 차단, 11건) 해소. 검증·보안 경계는 src/workroots.mjs가 정본. */
/** 로그인만으로 붙는 외부 서비스(커넥터) — 카탈로그 × 이 회사 연결 상태.
    "연결"은 브라우저 동의 창을 열고 **끝나기를 기다리지 않는다**(사용자가 구글에서 로그인하는 동안
    응답이 막히면 화면이 죽은 것처럼 보인다). 완료는 목록을 다시 읽어 상태로 관측한다 — 코어와 같은 계약. */
/** 팀 메신저 — 이 회사 크루를 조직에 등록(파견)/해제하고 허용 범위를 고른다. 조직·채널·메시지는 메신저 앱이 다룬다.
    데이터는 /api/companies/[ws]/msgr(기기 세션 JWT로 Supabase msgr_crews에 씀). 기본 허용 범위는 '나만'(부록 H — 정책 테이블 전까지 가장 좁게). */
/** 알림 받을 메신저 — 아르고 메신저·텔레그램·슬랙 체크박스(연결된 것만 활성). 체크한 메신저로 크루 알림 전부가 간다(유건 결정 2026-09-15: 방·종류 선택 없음).
    연결됨/켜짐 판정은 라우트가 notifyChannelState(src/msgr-notify.mjs)로 내려준다 — 카드는 계산하지 않는다(검수 #537 HIGH-3).
    켜진 채 연결이 끊긴 경우(로그아웃·파견 0)는 해제만 가능하게 남긴다(검수 MEDIUM-3). 저장 중엔 세 줄 모두 잠가 연타 경쟁을 막는다(LOW-1). */
function NotifyChannelsCard({ ws, showMsgr = true }) {
  const { t } = useLang();
  const [st, setSt] = useState(null); // { signedIn, channels: { msgr|telegram|slack: { connected, on } } }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(() => api(`/api/companies/${ws}/msgr/notify`).then(setSt).catch(() => setSt({ signedIn: false, channels: {} })), [ws]);
  useEffect(() => { load(); }, [load]);
  if (st === null) return <div className="card" style={{ padding: 18 }}><Skeleton h={32} /></div>;
  const ch = (k) => st.channels?.[k] ?? { connected: false, on: false };
  const rows = [
    // 메신저 일시 중단 동안에는 아르고 메신저 줄을 뺀다(showMsgr false — 저장된 값은 그대로라 다시 열리면 돌아온다)
    ...(showMsgr ? [{ kind: 'msgr', label: t('settings.notify.ch.msgr'), ...ch('msgr'), why: !st.signedIn ? t('settings.notify.why.msgrLogin') : t('settings.notify.why.msgrBridge') }] : []),
    { kind: 'telegram', label: t('settings.notify.ch.telegram'), ...ch('telegram'), why: t('settings.notify.why.notConnected') },
    { kind: 'slack', label: t('settings.notify.ch.slack'), ...ch('slack'), why: t('settings.notify.why.notConnected') },
  ];
  const toggle = async (r) => {
    setBusy(true); setErr('');
    try { setSt(await api(`/api/companies/${ws}/msgr/notify`, { kind: r.kind, on: !r.on })); }
    catch { setErr(t('settings.notify.err.save')); }
    finally { setBusy(false); }
  };
  return (
      <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span className="card-title">{t('settings.notify.title')}</span>
        <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.7 }}>{t('settings.notify.help')}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
          {rows.map((r) => {
            const can = r.connected || r.on; // 연결이 끊겼어도 켜져 있으면 끌 수는 있어야 한다
            return (
              <label key={r.kind} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, opacity: can ? 1 : 0.5, cursor: can ? 'pointer' : 'not-allowed' }} title={r.connected ? undefined : r.why}>
                <input type="checkbox" checked={r.on} disabled={!can || busy} onChange={() => toggle(r)} />
                <span>{r.label}</span>
                {!r.connected && <span style={{ fontSize: 11, color: 'var(--fg-3)' }}>· {r.why}</span>}
              </label>
            );
          })}
        </div>
        {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: 0 }}>{err}</p>}
      </div>
  );
}

/** 메신저 일시 중단 동안 'Argo 메신저 연결' 카드 자리 — 제목 한 줄과 '메신저 출시 알림 받기' 단추 하나(설명·칩·응답 상태·조직 선택·이관 영역 없음, 유건 2026-10-16). */
function MsgrWaitlistCard({ archive = null }) {
  const { t } = useLang();
  const link = msgrGetLink(true);
  const line = waitlistArchiveLine(archive); // 옮겨진 메신저 기록 한 줄 — 보관 폴더를 다시 찾을 곳(검수 1 지적 1, 유건 승인 2026-10-16)
  const openFolder = () => import('@tauri-apps/plugin-opener').then((m) => m.revealItemInDir(`${line.dir}/README.md`)).catch(() => {});
  return (
    <div className="card msgr-waitlist" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <span className="card-title">{t('settings.msgr.titlePaused')}</span>
      <div><a className="btn sm" href={link.href} target="_blank" rel="noopener noreferrer">{t(link.labelKey)}</a></div>
      {line && <div className="msgr-archive-line" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--fg-2)' }}>
        <span>{t('settings.msgr.archiveLine')}</span>
        {isTauriApp()
          ? <button type="button" className="btn sm" onClick={openFolder}>{t('settings.msgrArchive.open')}</button>
          : <span className="mono" style={{ overflowWrap: 'anywhere', color: 'var(--fg-1)' }}>{line.dir}</span>}{/* 브라우저는 폴더를 열 수 없어 경로만 */}
      </div>}
    </div>
  );
}

/** 새 메신저 연결(agent-link, 옛 브리지 꺼짐 — 0.1.115부터 기본)일 때 'Argo 메신저 연결' 카드 자리 — 옛 브리지의 조직 등록·응답 상태 대신
    새 메신저에서 이 컴퓨터로 바로 연결된다는 안내와 '메신저 받기' 하나(2026-10-28 제보, msgrPausedView 'v2'). */
function MsgrV2Card({ ws, archive = null }) {
  const { t } = useLang();
  const link = msgrGetLink(false);
  const line = waitlistArchiveLine(archive); // 옮겨진 메신저 기록 한 줄 — 출시 알림 카드와 같은 자리(보관 폴더를 다시 찾을 곳)
  const openFolder = () => import('@tauri-apps/plugin-opener').then((m) => m.revealItemInDir(`${line.dir}/README.md`)).catch(() => {});
  // 연결부의 실제 상태(기기 폐기·러너 0개·무료 쉼 — 2026-10-28 운영 제보). 정상은 제목 줄 표지만, 문제일 때만 안내 한 줄 + 단추 하나(MsgrCard 응답 상태 칸과 같은 모양)
  const lv = linkStatusView(archive?.link);
  const dot = lv?.tone === 'ok' ? 'var(--ok)' : lv?.tone === 'warn' ? 'var(--warn)' : 'var(--border)';
  const actionBtn = lv?.action === 'login' ? <Link className="btn sm" href="/login">{t('home.signIn')}</Link>
    : lv?.action === 'runners' ? <Link className="btn sm" href={`/c/${ws}/settings?tab=ai`}>{t('settings.msgr.link.toRunners')}</Link>
      : lv?.action === 'update' ? <Link className="btn sm" href={`/c/${ws}/settings?tab=devices#settings-update`}>{t('settings.update.check')}</Link>
        : null;
  return (
    <div className="card msgr-v2" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span className="card-title" style={{ minWidth: 0 }}>{t('settings.msgr.title')}</span>
        {lv && <span className="chip msgr-link-chip" data-state={archive.link.state}><span className="dot" style={{ background: dot }} />{t(lv.chip)}</span>}
      </div>
      {lv?.line && (
        <section className="msgr-runtime msgr-link-state" aria-live="polite">
          <div>
            <span className="microlabel">{t('settings.msgr.link.title')}</span>
            <p>{t(lv.line)}</p>
          </div>
          {actionBtn}
        </section>
      )}
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.7 }}>{t('settings.msgr.v2Line')}</p>
      <div><a className="btn sm" href={link.href} target="_blank" rel="noopener noreferrer">{t(link.labelKey)}</a></div>
      {line && <div className="msgr-archive-line" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--fg-2)' }}>
        <span>{t('settings.msgr.archiveLine')}</span>
        {isTauriApp()
          ? <button type="button" className="btn sm" onClick={openFolder}>{t('settings.msgrArchive.open')}</button>
          : <span className="mono" style={{ overflowWrap: 'anywhere', color: 'var(--fg-1)' }}>{line.dir}</span>}
      </div>}
    </div>
  );
}

function MsgrCard({ ws, agents }) {
  const { t } = useLang();
  const [st, setSt] = useState(null); // { signedIn, orgs:[{id,name,role}], crews:[등록 행] }
  const [orgId, setOrgId] = useState('');
  const [activating, setActivating] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState(''); // 무료 4명 교체 안내(연결 결과)
  const [confirm, setConfirm] = useState(null); // 교체 미리 알림 { scope, slugs, victims } — 유지할 에이전트 고르기를 못 쓸 때(옛 서버·Pro 판정 실패)만의 종전 확인
  const [msgrPaused, setMsgrPaused] = useState(false); // 메신저 중단 스위치 — 이관 영역이 읽은 값(새 호출 없음). 켜지면 '메신저 받기' 대신 '출시 알림 받기'(msgrGetLink)
  const onArchiveState = useCallback((d) => setMsgrPaused(d?.paused === true), []);
  const getLink = msgrGetLink(msgrPaused);
  const [keep, setKeep] = useState(null); // 유지할 에이전트 고르기 { scope, slots, picked, victims } — 무료 한도에서 사람이 고른다(2026-10-12)
  const load = useCallback(() => api(`/api/companies/${ws}/msgr`)
    .then((d) => { setSt(d); setOrgId((cur) => cur && d.orgs?.some((o) => o.id === cur) ? cur : (d.orgs?.[0]?.id ?? '')); })
    .catch(() => { setSt({ signedIn: false, orgs: [], crews: [] }); setErr(t('settings.msgr.err.load')); }), [ws, t]);
  useEffect(() => { load(); }, [load]);
  // 탭으로 돌아오면 다시 읽는다(앱↔메신저 연결 감사 D4) — 메신저에서 조직을 만들거나 로그인하고 돌아온 사람에게 옛 판정('다른 계정으로 로그인'만) 대신
  //   지금 상태(이유 'pending' + [지금 연결] 등)를 보인다. 보일 때만·5초 안 중복 접기(tabReturnDue). 주기 호출 없음.
  const lastBack = useRef(0);
  useEffect(() => {
    const onBack = () => {
      const now = Date.now();
      if (!tabReturnDue({ visible: document.visibilityState === 'visible', now, last: lastBack.current })) return;
      lastBack.current = now;
      load();
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => { document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack); };
  }, [load]);
  // 곧 연결(D3)을 처음 본 시각 — 2분 상한(msgrCardView SOON_CAP_MS). 풀리면 지워 다시 곧 연결이면 처음부터 센다. 8초 폴이 다시 그려 상한이 지나면 종전 문구로 바뀐다
  const rawSoon = pauseSoon(st);
  const [soonSince, setSoonSince] = useState(null);
  useEffect(() => { setSoonSince((s) => (rawSoon ? (s ?? Date.now()) : null)); }, [rawSoon]);
  const view = msgrCardView({ st, orgId, agents, soonSince }); // 서버 응답 → 카드 판정 한 곳(msgr-card.mjs) — 폴 조건과 문구가 같은 판정을 쓴다(UL7)
  useEffect(() => {
    if (!view.polling) return; // 개인 공간만 쓰는 사용자는 폴이 안 돈다 — 문구도 '다시 확인' 단추로 안내(폴을 늘리지 않는다: DB·서버 부하)
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [view.polling, load]);
  const regOf = (slug) => st?.crews?.find((r) => r.org_id === orgId && r.slug === slug && r.status === 'active');
  const rowOf = (slug) => st?.crews?.find((r) => r.org_id === orgId && r.slug === slug); // 행이 없으면 해제가 아니라 메신저에 올라간 적 없음(유건 제보 2026-09-17: 한 번도 안 올라간 크루가 '파견 해제됨'으로 보였다)
  const { regCount, personalCount, chip, showRuntime } = view; // personalCount = 개인 공간(조직 없음)에 연결된 크루 수 — 조직이 없어도 연결 상태를 보인다(CX-12)
  const missing = agents.filter((a) => !regOf(a.slug));
  const org = st?.orgs?.find((o) => o.id === orgId);
  const policyLine = org?.policy ? t('settings.msgr.policy.summary', { allow: t(`settings.msgr.allow.${org.policy.allow_default}`) + (org.policy.allow_locked ? t('settings.msgr.policy.locked') : ''), approver: t(`settings.msgr.policy.approver.${org.policy.approval_high_by ?? 'admin'}`), memory: (org.policy.crew_memory_default === false ? t('settings.msgr.policy.memory.off') : t('settings.msgr.policy.memory.on')) + (org.policy.crew_memory_locked ? t('settings.msgr.policy.locked') : '') }) : '';

  const personalView = personalCardView({ st, agents, soon: view.soon }); // 조직이 없는 사용자의 개인 공간 줄(검수 스택 화면 4차)
  const setupWhy = msgrSetupReason({ st }); // 메신저에 내 에이전트가 하나도 없을 때 이유·할 일(2026-10-13 사례) — 있으면 '첫 응답을 기다리는 중' 대신 이것을 보인다
  const runtimeToo = msgrRuntimeBesideSetup({ st, setupWhy }); // 브리지가 켜졌는데 막혔으면 실행기 상태(원인 문구)도 함께(검수 2 MEDIUM-2)
  // 연결 한 곳 — 조직 카드(scope { orgId })와 개인 공간 카드(scope { personal: true })가 같은 길. 무료 4명이 차 있으면 서버가 미리 알린 멈출 에이전트를
  // 먼저 보이고 확인을 받는다(교체 뒤 같은 단추를 다시 누르면 방금 멈춘 에이전트와 다시 바뀌는 것을 미리 알 수 있게). 미리 알림 실패·빈 목록이면 종전대로 바로 연결.
  async function connectAgents(scope, slugs, confirmed = false) {
    if (!slugs.length || activating) return;
    setActivating(true); setErr(''); setNote('');
    try {
      if (!confirmed) {
        const p = await api(`/api/companies/${ws}/msgr`, { preview: true, slugs }).catch(() => null);
        if (p?.victims?.length) { // 자리가 모자라다 — 하나씩 연결하며 서버가 교체하게 두면 매번 목록 끝 4명만 남는다(제보). 사람이 유지할 묶음을 고른다
          if (await openKeep(scope, slugs)) return;
          setConfirm({ scope, slugs, victims: p.victims }); return; // 고르기를 못 열면(옛 서버·조회 실패) 종전 확인
        }
      }
      setConfirm(null); setKeep(null);
      const r = await api(`/api/companies/${ws}/msgr`, { ...scope, activate: true, slugs });
      if (r?.swapped?.length) setNote(t('settings.msgr.swapped', { names: r.swapped.join(', ') }));
      await load();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) {
      setConfirm(null);
      setErr(e.message || t('settings.msgr.err.activate'));
      load().catch(() => {}); // 거절돼도 넣은 행은 멈춤으로 남는다 — 줄 표기('멈춤 · …')를 서버 상태로(#945 분리 검수 3차)
    } finally { setActivating(false); }
  }
  // 유지할 에이전트 고르기 열기 — 이 범위(조직 카드 = 이 회사 에이전트 전부, 개인 공간 = 개인 행이 있는 에이전트)와 내 다른 회사 에이전트. 열었으면 true
  async function openKeep(scope, wanted = []) {
    const d = await api(`/api/companies/${ws}/msgr`, { keepList: true }).catch(() => null);
    if (!d?.ok || d.plan === 'pro' || d.plan === 'trial') return false; // Pro는 한도가 없다 — 종전 연결
    // 개인 공간은 행을 새로 넣지 않는다(미러가 만든다) — 연결·멈춤 개인 행이 있는 에이전트만 연결하려는 대상이 된다(분리 검수 M1, 사람이 해제한 available은 묶어 켜지 않는다)
    const add = scope.personal ? wanted.filter((s) => personalView.rows.some((r) => r.slug === s && (r.row?.status === 'active' || r.row?.status === 'paused'))) : wanted;
    const { slots, picked } = keepChoices({ rows: d.rows, uid: d.uid, ws, wanted: add, agents, limit: FREE_AGENT_LIMIT });
    setConfirm(null); setKeep({ scope, slots, picked, add });
    return true;
  }
  async function saveKeep() {
    if (!keep || activating || !pickReady(keep.picked, keep.slots)) return;
    setActivating(true); setErr(''); setNote('');
    try {
      const r = await api(`/api/companies/${ws}/msgr`, { ...keep.scope, keep: [...keep.picked], add: keep.add ?? [] }); // add = 이 조직에 행을 새로 만들 대상(연결 흐름에서만 — '바꾸기'는 새 등록을 만들지 않는다, 분리 검수 L2)
      if (r?.unavailable) { // 서버에 아직 고르기 함수가 없다 — 종전 확인으로(고른 이 회사 에이전트를 연결)
        const slugs = hereSlugs(keep.picked, ws).filter((s) => !keep.slots.find((x) => x.key === `${ws}:${s}`)?.active);
        setKeep(null);
        if (slugs.length) await connectAgents(keep.scope, slugs, true);
        return;
      }
      setKeep(null); if (!r?.result?.pro) setNote(t('settings.msgr.keep.saved')); // Pro면 서버가 할 일 없음({pro:true}) — 바꿨다고 말하지 않는다(분리 검수 L4)
      await load();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) {
      setErr(e.message || t('settings.msgr.err.activate'));
    } finally { setActivating(false); }
  }
  async function openKeepNow(scope) {
    if (activating) return;
    setActivating(true); setErr(''); setNote('');
    try { if (!(await openKeep(scope))) { await load(); setErr(t('settings.msgr.keep.err.load')); } } finally { setActivating(false); }
  }
  async function activateOrg() {
    if (!orgId || !missing.length) return;
    return connectAgents({ orgId }, missing.map((agent) => agent.slug));
  }
  const swapConfirmEl = confirm && (
    <div className="msgr-swapconfirm" role="alertdialog" aria-live="polite" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      <p style={{ fontSize: 12, color: 'var(--fg-1)', margin: 0, flex: '1 1 240px', lineHeight: 1.6 }}>{t('settings.msgr.swap.confirm', { names: confirm.victims.join(', ') })}</p>
      <button type="button" className="btn btn-primary sm" disabled={activating} onClick={() => connectAgents(confirm.scope, confirm.slugs, true)}>{t('settings.msgr.swap.go')}</button>
      <button type="button" className="btn sm" disabled={activating} onClick={() => setConfirm(null)}>{t('common.cancel')}</button>
    </div>
  );

  const keepEl = keep && (
    <section className="msgr-keep" role="group" aria-labelledby="msgr-keep-title">
      <div>
        <span className="card-title" id="msgr-keep-title" style={{ fontSize: 13 }}>{t('settings.msgr.keep.title', { limit: Math.min(FREE_AGENT_LIMIT, keep.slots.length) })}</span>
        <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: '4px 0 0', lineHeight: 1.6 }}>{t('settings.msgr.keep.help', { limit: FREE_AGENT_LIMIT })}</p>
      </div>
      <ul className="msgr-crews" role="list">
        {keep.slots.map((s) => { const on = keep.picked.has(s.key); const full = !on && keep.picked.size >= FREE_AGENT_LIMIT; return (
          <li key={s.key} className={`msgr-crew${on ? ' on' : ''}`}>
            <label className="row" style={{ cursor: full ? 'not-allowed' : 'pointer', opacity: full ? 0.55 : 1 }}>
              <input type="checkbox" checked={on} disabled={activating || full} onChange={() => setKeep((k) => k && { ...k, picked: togglePick(k.picked, s.key, FREE_AGENT_LIMIT) })} />
              <span className="who"><span className="name">{s.name}</span>{!s.here && <span className="role">{t('settings.msgr.keep.other', { ws: s.ws })}</span>}</span>
              {s.paused && <span className="state"><span className="dot" aria-hidden="true" />{t('settings.msgr.keep.paused')}</span>}
            </label>
          </li>); })}
      </ul>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)', flex: '1 1 auto' }}>{t('settings.msgr.keep.picked', { n: keep.picked.size, limit: Math.min(FREE_AGENT_LIMIT, keep.slots.length) })}</span>
        <button type="button" className="btn btn-primary sm" disabled={activating || !pickReady(keep.picked, keep.slots) || sameAsActive(keep.picked, keep.slots)} onClick={saveKeep}>{activating ? <Spinner size={12} /> : t('common.save')}</button>
        <button type="button" className="btn sm" disabled={activating} onClick={() => setKeep(null)}>{t('common.cancel')}</button>
      </div>
    </section>
  );
  const keepOpenBtn = (scope) => st?.pauseReason === 'limit' && !keep && (
    <div style={{ display: 'flex' }}><button type="button" className="btn sm" disabled={activating} onClick={() => openKeepNow(scope)}>{t('settings.msgr.keep.open')}</button></div>
  ); // 무료 한도로 멈춘 에이전트가 있으면 언제든 다시 고른다(4명 안에서 몇 번이든)

  async function reconnectBridge() {
    if (reconnecting) return;
    setReconnecting(true); setErr('');
    try {
      const result = await api(`/api/companies/${ws}/msgr`, { reconnect: true });
      if (result.runtime) setSt((current) => current ? { ...current, runtime: result.runtime } : current);
      setTimeout(load, 1200);
    } catch (e) {
      setErr(e.message || t('settings.msgr.err.reconnect'));
    } finally { setReconnecting(false); }
  }

  const runtime = st?.runtime;
  const runtimeCopy = runtime?.state === 'alive'
    ? t('settings.msgr.runtime.alive', { s: Math.max(0, Math.round((Date.now() - runtime.lastTs) / 1000)) })
    : runtime?.state === 'login' ? t('settings.msgr.runtime.login')
      : runtime?.state === 'owner' ? t('settings.msgr.runtime.owner')
        : runtime?.state === 'company' ? t('settings.msgr.runtime.company')
          : runtime?.state === 'noCrews' ? t('settings.msgr.runtime.noCrews')
            : runtime?.state === 'reconnecting' ? t('settings.msgr.runtime.reconnecting')
            : runtime?.state === 'offline' ? t('settings.msgr.runtime.offline')
              : t(runtimeWaitingKey(view.polling));
  const [rechecking, setRechecking] = useState(false);
  async function recheck() { if (rechecking) return; setRechecking(true); try { await load(); } finally { setRechecking(false); } } // 폴이 없는 때의 수동 확인(UL7)
  const action = runtime ? runtimeAction(runtime.state, { polling: view.polling }) : null; // 상태별 단추 하나(2차 L6)
  const runtimeButton = action === 'login' ? (
    <Link className="btn sm" href="/login">{t('home.signIn')}</Link>
  ) : action === 'reconnect' ? (
    <button type="button" className="btn sm" disabled={reconnecting} onClick={reconnectBridge}>{reconnecting ? <Spinner size={12} /> : t('settings.msgr.runtime.reconnect')}</button>
  ) : action === 'recheck' ? (
    <button type="button" className="btn sm" disabled={rechecking} onClick={recheck}>{rechecking ? <Spinner size={12} /> : t('settings.msgr.runtime.recheck')}</button>
  ) : null;

  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span className="card-title" style={{ minWidth: 0 }}>{t('settings.msgr.title')}</span>
        {st?.signedIn && <span className="chip" title={t(chip === 'personal' ? 'settings.msgr.connection.personalHelp' : 'settings.msgr.connection.statusHelp', { n: chip === 'personal' ? personalCount : regCount })}>
          <span className="dot" style={{ background: chip === 'notConnected' ? 'var(--border)' : 'var(--ok)' }} />{t(chip === 'connected' ? 'settings.msgr.connection.connected' : chip === 'personal' ? 'settings.msgr.connection.personal' : 'settings.msgr.connection.notConnected')}
        </span>}
      </div>
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.7 }}>{t('settings.msgr.downloadHelp')}</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <a className="btn sm" href={getLink.href} target="_blank" rel="noopener noreferrer">{t(getLink.labelKey)}</a>
      </div>
      <MsgrArchiveSection ws={ws} onState={onArchiveState} />
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.7 }}>{t('settings.msgr.help')}</p>
      {st === null && <Skeleton h={44} />}
      {st && !st.signedIn && <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: 0, flex: '1 1 240px' }}>{t('settings.msgr.notSignedIn')}</p>
        <Link className="btn sm" href="/login">{t('home.signIn')}</Link>
      </div>}
      {/* 이 기기가 로그인한 계정 — 메신저 앱의 계정과 같아야 에이전트가 나타난다(사이드바 계정 표시와 같은 전체 주소) */}
      {st?.signedIn && !!st.email && <p className="msgr-account" style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0 }}>{t('settings.msgr.account')} <span className="mono" style={{ color: 'var(--fg-1)', overflowWrap: 'anywhere' }}>{st.email}</span></p>}
      {setupWhy && (
        <section className="msgr-runtime" aria-live="polite">
          <div>
            <span className="microlabel">{t('settings.msgr.setup.title')}</span>
            <p>{t(`settings.msgr.setup.${setupWhy.reason}`, { email: st.email || t('settings.msgr.setup.thisAccount') })}</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 'none' }}>{/* flex: none — .msgr-runtime > div의 min-width: 0이 단추 묶음까지 줄여 단추가 상자 밖으로 나갔다 */}
            {setupWhy.action === 'login'
              ? <Link className="btn sm" href="/login">{t('settings.msgr.setup.switch')}</Link>
              : <button type="button" className="btn btn-primary sm" disabled={reconnecting} onClick={reconnectBridge}>{reconnecting ? <Spinner size={12} /> : t('settings.msgr.setup.connect')}</button>}
            {setupWhy.reason === 'pending' && <Link className="btn sm" href={`/c/${ws}/settings?tab=devices#settings-update`}>{t('settings.update.check')}</Link>}{/* 기기·데이터 탭의 앱 업데이트 카드로(같은 화면 ?tab= 이동 — useRememberedTab) */}
          </div>
        </section>
      )}
      {st?.signedIn && !st.orgs?.length && <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: 0 }}>{personalCount ? t('settings.msgr.personalOnly', { n: personalCount }) : t('settings.msgr.noOrg')}</p>}
      {/* 실행기 연결 상태 — 개인 공간도 이 기기의 실행기가 답한다. 조직이 없어도 보인다(CX-12: 조직 블록 안에만 있어 숨었다) */}
      {showRuntime && !st.orgs?.length && runtimeToo && (
        <section className={`msgr-runtime${runtime?.state === 'alive' ? ' on' : ''}`} aria-live="polite">
          <div>
            <span className="microlabel">{t('settings.msgr.runtime.title')}</span>
            <p>{runtimeCopy}</p>
          </div>
          {runtimeButton}
        </section>
      )}
      {/* 개인 공간만 쓰는 사용자 — 연결 안 된(멈춤·해제) 개인 행이 있을 때만 줄과 연결(조직 카드와 같은 줄·단추·연결 길, 검수 스택 화면 4차) */}
      {personalView.show && (<>
        <section className="msgr-connection" aria-labelledby="msgr-personal-title">
          <div>
            <span className="microlabel" id="msgr-personal-title">{t('settings.msgr.personal.title')}</span>
            <p>{t('settings.msgr.personal.status', { n: personalView.connected, m: personalView.missing.length })}</p>
          </div>
          <button type="button" className="btn btn-primary sm" disabled={activating} onClick={() => connectAgents({ personal: true }, personalView.missing)}>
            {activating ? <Spinner size={12} /> : t('settings.msgr.connection.addMissing', { n: personalView.missing.length })}
          </button>
        </section>
        {swapConfirmEl}
        {keepEl}
        {keepOpenBtn({ personal: true })}
        <section className="msgr-roster" aria-labelledby="msgr-personal-roster-title">
          <div className="msgr-roster-head">
            <div>
              <span className="microlabel" id="msgr-personal-roster-title">{t('settings.msgr.roster.title')}</span>
              <p>{t('settings.msgr.personal.rosterHelp')}</p>
            </div>
            <span className="chip">{t('settings.msgr.personal.count', { n: personalView.connected, total: agents.length })}</span>
          </div>
          <ul className="msgr-crews" role="list">
            {personalView.rows.map(({ slug, row, labelKey }) => { const a = agents.find((x) => x.slug === slug); const on = row?.status === 'active'; return (
              <li key={slug} className={`msgr-crew${on ? ' on' : ''}`}>
                <div className="row">
                  <Avatar name={a.name} sm />
                  <span className="who"><span className="name">{a.name}</span><span className="role">{a.role}</span></span>
                  <span className="state" title={t(labelKey)}><span className="dot" aria-hidden="true" />{t(labelKey)}</span>
                </div>
              </li>
            ); })}
          </ul>
        </section>
      </>)}
      {st?.signedIn && !!st.orgs?.length && (<>
        <div className="msgr-orgbar">
          <label>
            <span className="microlabel">{t('settings.msgr.org')}</span>
            <select className="input" value={orgId} onChange={(e) => { setOrgId(e.target.value); setKeep(null); setConfirm(null); }}>
              {st.orgs.map((o) => <option key={o.id} value={o.id}>{o.name} · {t(`role.${o.role}`)}</option>)}
            </select>
          </label>
          <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)' }}>{t('settings.msgr.count', { n: regCount, total: agents.length })}</span>
        </div>
        {!agents.length && <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: 0 }}>{t('settings.msgr.noCrews')}</p>}
        {!!agents.length && <>
          {runtimeToo && <section className={`msgr-runtime${runtime?.state === 'alive' ? ' on' : ''}`} aria-live="polite">
            <div>
              <span className="microlabel">{t('settings.msgr.runtime.title')}</span>
              <p>{runtimeCopy}</p>
            </div>
            {runtimeButton}
          </section>}
          <section className="msgr-connection" aria-labelledby="msgr-connection-title">
            <div>
              <span className="microlabel" id="msgr-connection-title">{t('settings.msgr.connection.title')}</span>
              <p>{regCount ? t('settings.msgr.connection.partial', { n: regCount, total: agents.length }) : t('settings.msgr.connection.empty')}</p>
              <p className="subnote">{t('settings.msgr.connection.channelNote')}</p>
            </div>
            {!!missing.length && <button type="button" className="btn btn-primary sm" disabled={activating} onClick={activateOrg}>
              {activating ? <Spinner size={12} /> : t(regCount ? 'settings.msgr.connection.addMissing' : 'settings.msgr.connection.activate', { n: missing.length })}
            </button>}
          </section>
          {swapConfirmEl}
          {keepEl}
          {keepOpenBtn({ orgId })}
          <section className="msgr-roster" aria-labelledby="msgr-roster-title">
            <div className="msgr-roster-head">
              <div>
                <span className="microlabel" id="msgr-roster-title">{t('settings.msgr.roster.title')}</span>
                <p>{t('settings.msgr.roster.help')}</p>
              </div>
              <span className="chip">{t('settings.msgr.count', { n: regCount, total: agents.length })}</span>
            </div>
            <ul className="msgr-crews" role="list">
              {agents.map((a) => { const reg = regOf(a.slug); const row = rowOf(a.slug); const off = row?.status === 'paused' ? t(pausedLabelKey(st?.pauseReason, { soon: view.soon })) : t(row ? 'settings.msgr.notRegistered' : 'settings.msgr.notInMessenger'); /* 멈춤(무료 한도)은 해제와 다르게(화면 검수 B) */ return (
                <li key={a.slug} className={`msgr-crew${reg ? ' on' : ''}`}>
                  <div className="row">
                    <Avatar name={a.name} sm />
                    <span className="who"><span className="name">{a.name}</span><span className="role">{a.role}</span></span>
                    <span className="state" title={reg ? t('settings.msgr.registered') : off}>
                      <span className="dot" aria-hidden="true" />{reg ? `${t('settings.msgr.registered')} · ${t(`settings.msgr.allow.${reg.allow}`)}` : off}
                    </span>
                  </div>
                </li>
              ); })}
            </ul>
          </section>
        </>}
        <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: 0, lineHeight: 1.7 }}>{t('settings.msgr.manage')}</p>
        <details className="msgr-fine">
          <summary><span className="microlabel">{t('settings.msgr.policy')}</span><span>{t('settings.msgr.fine.summary')}</span></summary>
          {policyLine && <p>{policyLine}</p>}
          <p>{t('settings.msgr.tierNote')}</p>
          <p>{t('settings.msgr.policyNote')}</p>
        </details>
      </>)}
      {note && <p role="status" style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0 }}>{note}</p>}
      {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: 0 }}>{err}</p>}
    </div>
  );
}

// 오류 문구 안의 이메일 주소를 mailto 링크로 — 구글 검수 전 커넥터의 등록 요청 연락처(서버 문구 connectors.mjs CONNECTOR_REGISTER_EMAIL)를 눌러 바로 메일을 쓰게 한다.
// 주소를 여기 다시 적지 않는다(한 곳에만). 다른 오류 문구는 주소가 없어 글 그대로다.
const EMAIL_IN_TEXT = /([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/;
function withMailto(text) {
  return String(text).split(EMAIL_IN_TEXT).map((part, i) => (i % 2
    ? <a key={i} href={`mailto:${part}`} style={{ color: 'inherit', textDecoration: 'underline' }}>{part}</a>
    : part));
}

// 커넥터 — 에이미 설정 › 커넥터와 같은 줄(유건 2026-12-09). 연결 안 된 줄 = 로고·이름·한 줄 설명·[연결],
// 연결된 줄과 여러 서비스를 묶은 줄(구글) = 접힌 머리(로고·이름·상태 배지·›)를 누르면 아래에 자세히가 열린다.
// 서버가 연결 방법을 모르는 줄은 [연결] 대신 「준비 중」(누르면 오류가 나는 거짓 버튼 금지). 목록·병합은 connector-rows.mjs.
function ConnectorLogo({ id, name, png }) {
  if (png) return <img className="conn-logo app-tile" src={png} alt="" width={24} height={24} aria-hidden="true" />; // 앱 아이콘 그대로(에이지트)
  const svg = CONNECTOR_LOGO[id];
  if (id === 'jev' && svg) return <span className="conn-logo app-tile" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
  if (svg) return <span className="conn-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
  return <span className={`conn-logo${name ? ' letter' : ' blank'}`} aria-hidden="true">{name ? name.trim().charAt(0).toUpperCase() : null}</span>;
}

function ConnStateBadge({ status }) {
  const { t } = useLang();
  if (status === 'connected') return <span className="set-badge ok">{t('settings.connectors.status.connected')}</span>;
  if (status === 'reauth') return <span className="set-badge bad">{t('settings.connectors.expired')}</span>;
  if (status === 'error') return <span className="set-badge bad">{t('settings.connectors.status.error')}</span>;
  if (status === 'connecting') return <span className="set-badge">{t('settings.connectors.status.connecting')}</span>;
  return null;
}

function ConnectorsCard({ ws }) {
  const { t, lang } = useLang();
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [waiting, setWaiting] = useState('');
  const [open, setOpen] = useState({});
  const [note, setNote] = useState('');
  const [tsOpen, setTsOpen] = useState(false); // Tailscale — tailnet 칸을 펼친 뒤 입력 창을 연다(#1237)
  const [tailnet, setTailnet] = useState('');
  const [adding, setAdding] = useState(false); // MCP 서버 추가(#1237 add-custom)
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [removing, setRemoving] = useState(null);

  // ?lang = UI 언어 — 서버 줄의 문구(note·오류)를 화면 언어로 받는다(2026-08-29 실측: en 화면에 ko 문구가 섞임).
  const load = useCallback(() => api(`/api/companies/${ws}/connectors?lang=${lang}`)
    // 로드 실패를 "연결할 게 없음"과 구분한다 — 에이미 목록은 그대로 그리고, 연결 버튼만 「준비 중」으로 둔다.
    .then((d) => setRows(d.connectors ?? []))
    .catch(() => { setRows([]); setErr(t('settings.connectors.err.load')); }), [ws, t, lang]);
  useEffect(() => { load(); }, [load]);

  // 동의 창이 떠 있는 동안만 짧게 폴링 — 인가는 다른 창에서 끝나므로 이 화면은 알 길이 없다.
  useEffect(() => {
    if (!waiting) return undefined;
    const iv = setInterval(load, 2500);
    const stop = setTimeout(() => setWaiting(''), 180_000); // 코어 인가 타임아웃과 같은 지평
    return () => { clearInterval(iv); clearTimeout(stop); };
  }, [waiting, load]);
  useEffect(() => {
    if (waiting && rows?.find((r) => r.id === waiting)?.status === 'connected') setWaiting('');
  }, [rows, waiting]);

  // API 키 줄(Jev·Tailscale)은 서버가 입력 창을 띄우고 닫힐 때까지 기다린다 — { ok, result: saved|cancelled, warning? }
  async function act(id, action, extra = {}) {
    if (busy) return false;
    setBusy(id); setErr(''); setNote('');
    try {
      const d = await api(`/api/companies/${ws}/connectors`, { id, action, ...extra });
      if (d.result === 'saved') setNote(d.warning || t('settings.connectors.saved'));
      else if (d.result === 'cancelled') setNote(t('settings.connectors.cancelled'));
      else if (action === 'add-custom') setNote(t('settings.connectors.added'));
      if (action === 'connect' && d.authUrl) {
        // 앱 웹뷰는 window.open을 무시한다 — 시스템 브라우저로 연다(connector-open.mjs, 2026-10-28 제보)
        const opened = await openAuthUrl(d.authUrl, { tauri: isTauriApp(), openUrl: (u) => import('@tauri-apps/plugin-opener').then((m) => m.openUrl(u)), windowOpen: (...a) => window.open(...a) });
        if (opened) setWaiting(id);
        else setErr(t('login.openFailed'));
      }
      await load();
      return true;
    } catch (e) {
      setErr(String(e.message));
      return false;
    } finally { setBusy(''); }
  }

  const view = rows === null ? null : connectorRows(rows, lang);
  const keyKind = view?.find((r) => r.id === busy)?.kind === 'api-key';
  const removeBtn = (x) => x.custom && (
    <button type="button" className="icon-pill" aria-label={t('settings.connectors.removeOf', { name: x.name })} title={t('settings.connectors.remove')} disabled={!!busy}
      onClick={(e) => { e.stopPropagation(); setRemoving(x); }}>
      <Icon name="trash" size={14} />
    </button>
  );
  // 한 서비스(서버 줄)의 [연결]·[다시 연결]·[연결 끊기]
  const partButton = (p, primary) => (p.notReady ? <span className="set-badge">{t('settings.connectors.soon')}</span>
    : p.status === 'connected'
      ? <button type="button" className="btn sm pill ghost" disabled={busy === p.id} onClick={() => act(p.id, 'disconnect')}>{busy === p.id ? <Spinner size={12} /> : <><Icon name="unplug" size={12} /> {t('settings.connectors.disconnect')}</>}</button>
      : <button type="button" className={`btn sm pill${primary ? ' btn-primary' : ''}`} disabled={busy === p.id} onClick={() => (p.id === 'tailscale' ? setTsOpen((v) => !v) : act(p.id, 'connect'))} aria-expanded={p.id === 'tailscale' ? tsOpen : undefined}>{busy === p.id ? <Spinner size={12} /> : <><Icon name="plug" size={12} /> {t(p.status === 'reauth' ? 'settings.connectors.reconnect' : 'settings.connectors.connect')}</>}</button>);

  return (
    <>
    <div className="card set-card conn-card">
      {view === null && <div className="set-row"><Skeleton h={40} /></div>}
      {view?.map((x) => {
        const fold = x.status !== 'disconnected' || (x.ready && x.parts.length > 1); // 연결 수단이 없는 묶음 줄은 펼칠 것이 없다 — 「준비 중」 한 줄
        if (!fold) return (
          <div key={x.id} className="set-row conn-row" data-connector={x.id}>
            <ConnectorLogo id={x.id} name={x.name} png={x.png} />
            <div className="set-row-text">
              <div className="set-row-title">{x.name}{x.beta && <span className="set-badge">{t('settings.connectors.beta')}</span>}</div>
              <div className="set-row-desc">{x.summary}</div>
              {x.error && <div className="set-row-desc tone-danger">{withMailto(x.error)}</div>}
              {x.id === 'tailscale' && tsOpen && (
                <form className="conn-key-form" onSubmit={(e) => { e.preventDefault(); act('tailscale', 'connect', { tailnet: tailnet.trim() }).then((ok) => { if (ok) setTsOpen(false); }); }}>
                  <input className="set-input" value={tailnet} placeholder="example.com" aria-label={t('settings.connectors.tailnet')}
                    onChange={(e) => setTailnet(e.target.value)} {...imeGuard} />
                  <div className="set-row-desc">{busy === 'tailscale' ? t('settings.connectors.keyWaiting') : `${t('settings.connectors.tailnet')} · ${t('settings.connectors.keyHelp')}`}</div>
                  <div className="conn-key-foot">
                    <button type="button" className="btn sm pill ghost" disabled={busy === 'tailscale'} onClick={() => setTsOpen(false)}>{t('common.cancel')}</button>
                    <button type="submit" className="btn sm pill btn-primary" disabled={!!busy}>{busy === 'tailscale' ? <Spinner size={12} /> : <><Icon name="key" size={12} /> {t('settings.connectors.openWindow')}</>}</button>
                  </div>
                </form>
              )}
            </div>
            <div className="set-row-ctl">
              {!(x.id === 'tailscale' && tsOpen) && (x.ready ? partButton(x.parts.find((p) => !p.notReady), false) : <span className="set-badge">{t('settings.connectors.soon')}</span>)}
              {removeBtn(x)}
            </div>
          </div>
        );
        const isOpen = !!open[x.id];
        const dangerous = x.parts.reduce((n, p) => n + (p.dangerous?.length ?? 0), 0);
        return (
          <div key={x.id} className={`set-row conn-row conn-fold${isOpen ? ' open' : ''}`} data-connector={x.id}>
            <div className="conn-head" role="button" tabIndex={0} aria-expanded={isOpen} aria-controls={`conn-detail-${x.id}`}
              aria-label={t('settings.connectors.more', { name: x.name })}
              onClick={() => setOpen((o) => ({ ...o, [x.id]: !o[x.id] }))}
              onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); setOpen((o) => ({ ...o, [x.id]: !o[x.id] })); } }}>
              <ConnectorLogo id={x.id} name={x.name} png={x.png} />
              <div className="set-row-text">
                <div className="set-row-title">
                  {x.name}
                  {x.parts.filter((p) => p.status === 'connected').length > 1 && <span className="conn-count">{t('settings.connectors.services', { n: x.parts.filter((p) => p.status === 'connected').length })}</span>}
                  <ConnStateBadge status={x.status} />
                  {x.beta && <span className="set-badge">{t('settings.connectors.beta')}</span>}
                </div>
                <div className="set-row-desc">{x.summary}{x.tailnet && ` · ${t('settings.connectors.tailnetOf', { name: x.tailnet })}`}</div>
              </div>
              {removeBtn(x)}
              <Icon name="chevronRight" size={16} className="conn-chevron" />
            </div>
            {isOpen && (
              <div id={`conn-detail-${x.id}`} className="conn-detail">
                <div className="conn-sec">
                  <div className="conn-sec-h">{t('settings.connectors.serviceList')}</div>
                  <ul className="conn-accounts">
                    {(x.parts.length ? x.parts : []).map((p) => (
                      <li key={p.id} className="conn-account">
                        <span className="conn-account-id">{p.name ?? p.id}</span>
                        <ConnStateBadge status={p.notReady ? 'disconnected' : p.status} />
                        <span className="conn-account-end">{partButton(p, false)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                {dangerous > 0 && <p className="conn-sec-note">{t('settings.connectors.approvalNote', { n: dangerous })}</p>}
                {x.error && <p className="conn-sec-note tone-danger">{withMailto(x.error)}</p>}
              </div>
            )}
          </div>
        );
      })}
      {view && (
        <div className="set-row conn-row" data-connector-add>
          {/* 로고 칸은 비워 둔다 — 글자가 다른 줄과 같은 자리에서 시작한다(에이미 에드나 M15) */}
          <span className="conn-logo blank" aria-hidden="true" />
          <div className="set-row-text">
            <div className="set-row-title">{t('settings.connectors.addMcp')}</div>
            <div className="set-row-desc">{t('settings.connectors.addMcpDesc')}</div>
            {adding && (
              <form className="conn-key-form" onSubmit={(e) => {
                e.preventDefault();
                act('__add', 'add-custom', { name: mcpName.trim(), url: mcpUrl.trim() }).then((ok) => { if (ok) { setAdding(false); setMcpName(''); setMcpUrl(''); } });
              }}>
                <div className="secret-add-fields">
                  <input className="set-input" autoFocus value={mcpName} placeholder={t('settings.connectors.addMcpName')} aria-label={t('settings.connectors.addMcpName')}
                    onChange={(e) => setMcpName(e.target.value)} {...imeGuard} />
                  <input className="set-input mono" type="url" value={mcpUrl} placeholder="https://mcp.example.com/mcp" aria-label={t('settings.connectors.addMcpUrl')}
                    onChange={(e) => setMcpUrl(e.target.value)} {...imeGuard} />
                </div>
                <div className="conn-key-foot">
                  <button type="button" className="btn sm pill ghost" onClick={() => { setAdding(false); setMcpName(''); setMcpUrl(''); }}>{t('common.cancel')}</button>
                  <button type="submit" className="btn sm pill btn-primary" disabled={!!busy || !mcpName.trim() || !/^https?:\/\//i.test(mcpUrl.trim())}>{t('settings.connectors.add')}</button>
                </div>
              </form>
            )}
          </div>
          {!adding && <div className="set-row-ctl"><button type="button" className="btn sm pill" onClick={() => setAdding(true)}><Icon name="plus" size={12} /> {t('settings.connectors.add')}</button></div>}
        </div>
      )}
      {(waiting || err || note || keyKind) && (
        <div className="set-row set-row-foot">
          {keyKind && <span className="set-row-desc">{t('settings.connectors.keyWaiting')}</span>}
          {waiting && <span className="set-row-desc">{t('settings.connectors.waiting')}</span>}
          {note && !keyKind && <span className="set-row-desc">{note}</span>}
          {err && <span className="set-row-desc tone-danger">{err}</span>}
        </div>
      )}
    </div>
      {/* 확인 창은 카드 밖 — 카드의 backdrop-filter가 position:fixed의 기준이 되어 창이 카드 안에 갇힌다 */}
      {removing && (
        <ConfirmModal title={t('settings.connectors.removeTitle', { name: removing.name })} description={t('settings.connectors.removeDesc')} confirmLabel={t('settings.connectors.remove')}
          busy={busy === removing.id} onClose={() => setRemoving(null)}
          onConfirm={() => act(removing.id, 'remove-custom').then(() => setRemoving(null))} />
      )}
    </>
  );
}

// 브라우저 — 에이미 커넥터 아래 「브라우저」 묶음(유건 2026-12-09 「커넥터에 어사이드 이고라이트까지 추가해줘」).
// 서버(/api/companies/{ws}/browsers)가 상태를 주면 준비됨·사용 중을 달고, 아직 없으면 줄마다 「준비 중」.
function BrowsersCard({ ws }) {
  const { t, lang } = useLang();
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let live = true;
    api(`/api/companies/${ws}/browsers?lang=${lang}`).then((d) => { if (live) setRows(d?.browsers ?? []); }).catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [ws, lang]);
  const view = browserRows(rows, lang);
  return (
    <div className="set-group">
      <h2 className="set-h">{t('settings.browsers.title')}</h2>
      <div className="card set-card">
        {view.map((b) => (
          <div key={b.id} className="set-row conn-row" data-browser={b.id}>
            <img className="conn-logo app-tile" src={b.logo} alt="" width={24} height={24} aria-hidden="true" />
            <div className="set-row-text">
              <div className="set-row-title">
                {b.name}
                {b.recommended && <span className="set-badge accent">{t('settings.browsers.recommended')}</span>}
                {b.ready && <span className="set-badge ok">{t('settings.browsers.ready')}</span>}
                {b.inUse && <span className="set-badge">{t('settings.browsers.inUse')}</span>}
                {b.state === 'missing' && <span className="set-badge">{t('settings.browsers.missing')}</span>}
                {b.state === 'installed-needs-link' && <span className="set-badge warn">{t('settings.browsers.needsLink')}</span>}
                {b.state === 'unsupported' && <span className="set-badge">{t('settings.browsers.unsupported')}</span>}
              </div>
              <div className="set-row-desc">{b.summary}</div>
            </div>
            {!b.known && <div className="set-row-ctl"><span className="set-badge">{t('settings.connectors.soon')}</span></div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function WorkRootsCard({ ws }) {
  const { t } = useLang();
  const [roots, setRoots] = useState(null);
  const [max, setMax] = useState(8);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    // 로드 실패를 빈 목록과 구분 — "없습니다"로 보이면 일시 장애가 데이터 소실처럼 읽힌다(분리 검수 LOW)
    api(`/api/companies/${ws}/workroots`).then((d) => { setRoots(d.roots); setMax(d.max); })
      .catch(() => { setRoots([]); setErr(t('settings.workroots.err.load')); });
  }, [ws]);

  async function mutate(body) {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const d = await api(`/api/companies/${ws}/workroots`, body);
      setRoots(d.roots);
      if (body.add) setInput('');
    } catch (e) {
      // 서버는 코드만 반환(K7 계열 예방) — 여기서 i18n 매핑. 미등록 코드는 일반 문구로.
      const key = `settings.workroots.err.${String(e.message || '')}`;
      const mapped = t(key);
      setErr(mapped === key ? t('settings.workroots.err.invalid') : mapped);
    } finally { setBusy(false); }
  }

  return (
    <div className="card" style={{ padding: 18, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="card-title">{t('settings.workroots.title')}</span>
        <span className="chip">{t('settings.workroots.deviceLocal')}</span>
      </div>
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.workroots.desc')}</p>
      {roots === null ? <Skeleton h={60} /> : (
        <>
          {roots.length === 0 && <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: '4px 0' }}>{t('settings.workroots.empty')}</p>}
          {roots.map((r) => (
            <div key={r} className="row" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 8px' }}>
              <span className="mono" style={{ flex: 1, minWidth: 0, fontSize: 11.5, overflowWrap: 'anywhere' }}>{r}</span>
              <button className="btn" onClick={() => mutate({ remove: r })} disabled={busy} style={{ fontSize: 11.5 }}>
                {t('settings.workroots.remove')}
              </button>
            </div>
          ))}
          {roots.length < max && (
            <form onSubmit={(e) => { e.preventDefault(); if (input.trim()) mutate({ add: input.trim() }); }}
              style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
              <FolderField value={input} onChange={setInput} placeholder={t('settings.workroots.placeholder')}
                pickTitle={t('settings.workroots.pickTitle')} disabled={busy} />
              <button className="btn" type="submit" disabled={busy || !input.trim()} style={{ flex: 'none' }}>{busy ? <Spinner /> : t('settings.workroots.add')}</button>
            </form>
          )}
          {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: '2px 0 0' }}>{err}</p>}
          <p style={{ fontSize: 11, color: 'var(--fg-3)', margin: '6px 0 0', lineHeight: 1.6 }}>{t('settings.workroots.runnerNote')}</p>
        </>
      )}
    </div>
  );
}

/** 시스템 권한 — 데스크톱(Tauri) 전용 안내 카드. 외부 작업 폴더로 크루가 데스크톱·문서·외장
    디스크를 만질 때 OS가 막는 두 갈래를 다룬다: macOS는 TCC(폴더 접근은 첫 접근 시 OS가 묻고,
    전체 디스크 접근은 앱이 직접 요청 불가 — 시스템 설정 딥링크만 가능), Windows는 '제어된 폴더
    액세스'(랜섬웨어 방지)가 쓰기를 조용히 차단한다(실신고: 외장 SSD·문서 폴더). 권한 상태
    실조회는 macOS API가 필요해 후속 — 1차는 안내·딥링크만(2026-07-28 스펙). */
function SystemPermissionsCard() {
  const { t } = useLang();
  // 'mac' | 'win' | null(웹·리눅스 — 카드 자체를 렌더하지 않음). SSR 불일치 방지로 마운트 후 판별.
  const [os, setOs] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!isTauriApp()) return; // 감지는 ui.jsx 단일 출처(use-app-update의 inTauri와 동일 식 — 중복 방지)
    if (/Mac/.test(navigator.platform)) setOs('mac');
    else if (/Win/.test(navigator.platform)) setOs('win');
  }, []);
  if (!os) return null;

  // 설정 딥링크는 http(s)가 아니라 layout의 링크 브리지를 안 탄다 — opener를 직접 호출.
  // openUrl은 async — 스코프 거부·OS 실패가 rejection으로 오므로 catch로 표면화(분리 검수 M2:
  // 이미 막혀서 온 사용자에게 무반응이 최악). capabilities/default.json의 딥링크 허용 목록과 한 쌍.
  const open = (url) => {
    setErr('');
    Promise.resolve(window.__TAURI__?.opener?.openUrl(url))
      .catch(() => setErr(t('settings.perms.openErr')));
  };

  return (
    <div className="card" style={{ padding: 18, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="card-title">{t('settings.perms.title')}</span>
        <span className="chip">{os === 'mac' ? 'macOS' : 'Windows'}</span>
      </div>
      {os === 'mac' ? (
        <>
          <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.perms.mac.desc')}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" onClick={() => open('x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders')}>
              {t('settings.perms.mac.filesBtn')}
            </button>
            <button type="button" className="btn sm" onClick={() => open('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')}>
              {t('settings.perms.mac.fdaBtn')}
            </button>
          </div>
          <p style={{ fontSize: 11, color: 'var(--fg-3)', margin: '2px 0 0', lineHeight: 1.6 }}>{t('settings.perms.mac.fdaNote')}</p>
        </>
      ) : (
        <>
          <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.perms.win.desc')}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" onClick={() => open('windowsdefender://ransomwareprotection')}>
              {t('settings.perms.win.securityBtn')}
            </button>
          </div>
          <p style={{ fontSize: 11, color: 'var(--fg-3)', margin: '2px 0 0', lineHeight: 1.6 }}>{t('settings.perms.win.note')}</p>
        </>
      )}
      {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: '2px 0 0' }}>{err}</p>}
    </div>
  );
}

/** 설정 섹션 — 대시 룰 헤더 + 2열 등고 그리드(내용이 하나면 전체 폭). */


/** 메신저 연결 카드 — 토큰은 서버에만 저장(화면은 마스킹), 가동 토글로 게이트웨이 시작/중지. */
function ConnectionCard({ ws, kind, title, help, agents }) {
  const { t } = useLang();
  const [conn, setConn] = useState(null);
  const [gw, setGw] = useState(null);
  // 실행 리더 여부 — 크레덴셜은 전 기기에 동기화되지만 폴러는 리더 한 기기만 돈다.
  // 팔로워에서 "중지"로 보이면 연결이 안 된 걸로 오해한다(유건 지적) → "대기"로 구분 표시.
  const [leader, setLeader] = useState(true);
  const [token, setToken] = useState('');
  const [channel, setChannel] = useState('');
  const [crew, setCrew] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  function load() {
    api(`/api/companies/${ws}/connections`).then((d) => {
      const c = d.connections[kind];
      setConn(c); setGw(d.gateway?.[kind] ?? null);
      setLeader(d.sync?.on ? !!d.sync.leader : true);
      setChannel(c.channel ?? ''); setCrew(c.defaultCrew ?? '');
    }).catch(() => setConn({}));
  }
  useEffect(load, [ws]);

  // 가동 중엔 폴러 하트비트를 8초마다 — "연동 안 됨"이 화면에서 바로 보인다
  useEffect(() => {
    if (!conn?.enabled) return;
    const t = setInterval(() => {
      api(`/api/companies/${ws}/connections`).then((d) => {
        setGw(d.gateway?.[kind] ?? null);
        setLeader(d.sync?.on ? !!d.sync.leader : true);
      }).catch(() => {});
    }, 8000);
    return () => clearInterval(t);
  }, [ws, kind, conn?.enabled]);

  async function save(enabled) {
    setSaving(true); setMsg('');
    try {
      const d = await api(`/api/companies/${ws}/connections`, {
        kind, token, enabled, defaultCrew: crew, ...(kind === 'slack' ? { channel } : {}),
      });
      setConn(d.connections[kind]);
      setToken('');
      setMsg(enabled ? t('settings.conn.enabling') : t('settings.conn.stopped'));
    } catch (e) {
      setMsg(String(e.message));
    } finally {
      setSaving(false);
    }
  }

  const on = conn?.enabled;
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span className="card-title" style={{ minWidth: 0 }}>
          {title}{t('settings.conn.suffix')}
          {conn?.botUsername && <span className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)', marginLeft: 7 }}>{conn.botUsername}</span>}
        </span>
        <span className="chip">
          {on
            ? (leader ? <><span className="dot" />{t('settings.conn.on')}</> : <><span className="dot" style={{ background: 'var(--warn)' }} />{t('settings.conn.onStandby')}</>)
            : t('settings.conn.off')}
          {(kind === 'telegram' ? conn?.chatId : conn?.paired) ? t('settings.conn.pairedSuffix') : ''}
        </span>
      </div>
      {on && !leader ? (
        // 팔로워 — 폴러는 리더 기기에서 돈다. "중지"처럼 보이지 않게 승계 대기임을 명시.
        <div style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--fg-2)' }}>
          <span style={{ width: 6, height: 6, borderRadius: 999, background: 'currentColor' }} aria-hidden="true" />
          {t('settings.conn.gwFollower')}
        </div>
      ) : on && gw && (
        <div style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 6, color: gw.alive ? 'var(--ok)' : gw.holder === 'other' ? 'var(--tg-remote)' : gw.holder === 'pending' ? 'var(--warn)' : gw.error ? 'var(--danger)' : 'var(--warn)' }}>
          <span style={{ width: 6, height: 6, borderRadius: 999, background: 'currentColor' }} aria-hidden="true" />
          {gw.alive
            ? t('settings.conn.gwAlive', { s: Math.max(0, Math.round((Date.now() - gw.lastTs) / 1000)) })
            : gw.holder === 'other' // 토큰 단위 소유 — 다른 기기가 받는 중(파랑). 오류가 아니라 정상 분담
              ? t('settings.conn.gwOtherDevice', { device: gw.holderDevice || '' })
              : gw.holder === 'pending' // 클레임 판정 전 — 정상 과도 상태(주황), 오류 아님(재검수 MEDIUM-C)
                ? t('settings.conn.gwClaimPending')
              : gw.error
                ? t('settings.conn.gwError', { msg: String(gw.error).slice(0, 80) })
                : t('settings.conn.gwWaiting')}
        </div>
      )}
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{help}</p>
      <label style={{ display: 'grid', gap: 5 }}>
        <span className="microlabel">{t('settings.conn.token')}{conn?.hasToken ? ` · ${t('settings.conn.tokenSaved')} ${conn.token}` : ''}</span>
        <input suppressHydrationWarning type="password" value={token} onChange={(e) => setToken(e.target.value)}
          placeholder={conn?.hasToken ? t('settings.conn.tokenPlaceholder') : (kind === 'telegram' ? t('settings.conn.telegramPlaceholder') : t('settings.conn.slackPlaceholder'))} style={fieldStyle} />
      </label>
      {/* 페어링 코드 — 봇에 먼저 말건 사람이 주인이 되는 것을 막는다. 사장이 이 코드를 봇에 보내야 연결된다. */}
      {kind === 'telegram' && on && conn?.hasToken && !conn?.chatId && conn?.pairCode && (
        <div style={{ display: 'grid', gap: 5, padding: '10px 12px', borderRadius: 10, background: 'var(--card-2)', border: '1px solid var(--border)' }}>
          <span className="microlabel">{t('settings.conn.pairCodeLabel')}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono" style={{ fontSize: 22, letterSpacing: 4, fontWeight: 600, color: 'var(--accent, var(--fg))' }}>{conn.pairCode}</span>
            <button type="button" className="btn sm" style={{ flex: 'none' }}
              onClick={() => navigator.clipboard?.writeText(conn.pairCode).catch(() => {})}>{t('common.copy')}</button>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--fg-2)', lineHeight: 1.5 }}>{t('settings.conn.pairCodeHelp')}</span>
        </div>
      )}
      {/* 게이트웨이는 선택 사항 안내 — #307·#312 이후 결재 요청(버튼 콜백 포함)·브리핑이 페어링된
          크루 직통 봇으로도 배달된다(gateway.mjs telegramBriefingDest('approval')·직통 봇 폴러의
          handleApprovalCallback 공용 처리). 이전의 "직통 봇으로는 결재가 오지 않습니다" 경고(#306)는
          #307 머지로 거짓이 됐는데 제거가 이월됐었다(실사용 혼란 2026-08-28: 게이트웨이가 필수로 읽혀
          직통 봇 토큰을 옮겨야 하는지 물음). 직통 봇이 있고 게이트웨이가 미가동일 때만 보인다. */}
      {kind === 'telegram' && !(on && conn?.hasToken && conn?.chatId)
        && Object.values(conn?.agents ?? {}).some((a) => a?.hasToken && a?.paired && a?.gwOwnerMatch !== false) && (
        // gwOwnerMatch — 배달·확정이 회사 사장 봇 기준(H1·C1)이므로 안내 조건도 같은 기준(분리 검수 C4:
        // 타인이 페어링한 봇만 있는 회사에서 "배달됩니다"가 거짓이던 조합 차단)
        <span style={{ fontSize: 11.5, color: 'var(--fg-2)', lineHeight: 1.5 }}>{t('settings.conn.gatewayOptional')}</span>
      )}
      {kind === 'slack' && (
        <label style={{ display: 'grid', gap: 5 }}>
          <span className="microlabel">{t('settings.conn.channel')}</span>
          <input suppressHydrationWarning value={channel} onChange={(e) => setChannel(e.target.value)} placeholder={t('settings.conn.channelPlaceholder')} style={fieldStyle} />
        </label>
      )}
      {/* 슬랙 페어링 코드 — 채널에 이 코드를 보낸 사람이 사장으로 고정된다(그 전엔 봇이 지시를 실행하지 않음) */}
      {kind === 'slack' && on && conn?.hasToken && !conn?.paired && conn?.pairCode && (
        <div style={{ display: 'grid', gap: 5, padding: '10px 12px', borderRadius: 10, background: 'var(--card-2)', border: '1px solid var(--border)' }}>
          <span className="microlabel">{t('settings.conn.pairCodeLabelSlack')}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono" style={{ fontSize: 22, letterSpacing: 4, fontWeight: 600, color: 'var(--accent, var(--fg))' }}>{conn.pairCode}</span>
            <button type="button" className="btn sm" style={{ flex: 'none' }}
              onClick={() => navigator.clipboard?.writeText(conn.pairCode).catch(() => {})}>{t('common.copy')}</button>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--fg-2)', lineHeight: 1.5 }}>{t('settings.conn.pairCodeHelpSlack')}</span>
        </div>
      )}
      <label style={{ display: 'grid', gap: 5 }}>
        <span className="microlabel">{t('settings.conn.defaultCrew')}</span>
        <select value={crew} onChange={(e) => setCrew(e.target.value)} style={fieldStyle}>
          <option value="">{t('settings.conn.firstCrew')}</option>
          {agents.map((a) => <option key={a.slug} value={a.slug}>{a.name} — {a.role}</option>)}
        </select>
      </label>
      {kind === 'telegram' && agents.length > 0 && (
        <div style={{ display: 'grid', gap: 6 }}>
          <span className="microlabel">{t('settings.conn.reachable')}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {agents.map((a) => (
              <span key={a.slug} className="chip" title={a.role}>
                @{a.name}{(crew ? a.slug === crew : a.slug === agents[0]?.slug) ? ` · ${t('settings.conn.defaultChip')}` : ''}
              </span>
            ))}
          </div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 'auto', paddingTop: 10 }}>
        <button className="btn btn-primary sm" disabled={saving || (!conn?.hasToken && !token.trim())} onClick={() => save(true)}>
          {saving ? <Spinner size={12} /> : on ? t('settings.conn.saveSettings') : t('settings.conn.on')}
        </button>
        {on && <button className="btn sm" disabled={saving} onClick={() => save(false)}>{t('settings.conn.off')}</button>}
        <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>{msg}</span>
      </div>
    </div>
  );
}

/** 기기 간 동기화 카드 — 회사 폴더가 클라우드에 복제되는 상태를 보이게 한다("보이는 상태" 원칙). */
function SyncCard({ ws }) {
  const { t, lang } = useLang();
  const [sync, setSync] = useState(null);
  const [bill, setBill] = useState(null); // LS 구독 상태(연체·포털) — 없으면 표면 자체가 없다
  // billing 조회가 **실패**했는가(reason='unavailable'). null 하나로 뭉개면 일시 장애가 "계정 없음"으로
  // 읽혀 기기 스코프 plan 폴백이 살아나고(남의 Pro 배지) 결제 표면이 조용히 사라진다 — 분리 검수
  // 2026-08-19 MED-A. 'no-cloud'·'unauthenticated'는 실패가 아니라 **계정이 없는 정상 상태**라 폴백이 옳다.
  const [billLost, setBillLost] = useState(false);
  const [billTry, setBillTry] = useState(0); // 재시도 트리거 — 한 번 실패하면 페이지를 다시 열기 전엔 복구되지 않았다
  const [cred, setCred] = useState(null); // 자격 증명 동기화 토글(company.json credSync) — null = 로딩
  const [credHosted, setCredHosted] = useState(null); // 호스티드면 자격 항상 강제 제외 → 토글 대신 사실 표시
  useEffect(() => {
    const pull = () => api(`/api/companies/${ws}/connections`).then((d) => {
      setSync(d.sync ?? null);
      if (d.credSync !== undefined) setCred(d.credSync !== false); // 15초 폴 — 다른 기기의 토글 변경도 따라온다
      if (d.credHosted !== undefined) setCredHosted(!!d.credHosted);
    }).catch(() => {});
    pull();
    // reconciling=true — 서버가 방금 유실 대사(O2)를 백그라운드로 발사했다는 신호. billing은
    // 폴링이 없어서(1회성 fetch) 잠시 뒤 1회 재조회해야 복구가 리로드 없이 보인다.
    let retry = null;
    const takeBill = (d) => { setBill(d.billing ?? null); setBillLost(d.billing == null && d.reason === 'unavailable'); };
    api('/api/me/billing').then((d) => {
      takeBill(d);
      if (d.reconciling) retry = setTimeout(() => api('/api/me/billing').then(takeBill).catch(() => setBillLost(true)), 8000);
    }).catch(() => setBillLost(true)); // 네트워크·비200도 "못 불러옴"이다 — 계정 없음으로 읽지 않는다
    const iv = setInterval(pull, 15000);
    return () => { clearInterval(iv); if (retry) clearTimeout(retry); };
  }, [ws, billTry]);
  // 결제는 **다른 탭**에서 끝난다(체크아웃은 target=_blank). 돌아온 탭이 그대로면 이미 낸 사람에게
  // 결제 버튼이 계속 보이고, 한 번 더 누르면 LS는 같은 이메일로 두 번째 구독을 만든다 — 대사의
  // 중복 귀속 가드는 귀속만 막지 실제 청구는 못 막는다(분리 검수 2026-08-19 HIGH-2).
  // billing은 폴링이 없고, 유일한 재조회 신호(reconciling 8초)는 대사가 발사된 경우에만 뜬다.
  // 그래서 "탭으로 돌아옴"을 재조회 신호로 쓴다. focus·visibilitychange가 같이 튀므로 5초 안의
  // 중복은 접는다 — 창을 오갈 때마다 LS 대사까지 딸려 가면 안 된다(대사엔 DB 쿨다운이 따로 있다).
  const lastBack = useRef(0);
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastBack.current < 5000) return;
      lastBack.current = now;
      setBillTry((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => { document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack); };
  }, []);
  // 체험 D-day — 동기화를 켠 적 없는 체험자(최대 코호트)도 보여야 해서 sync가 아닌 bill에서 계산.
  // 판정은 trialBadgeState(entitlement.mjs) 단일 원천 — 만료 하한 누락으로 만료자에게 'D-0' 영구
  // 표시되던 회귀(분리 검수 H1)가 그 함수의 테스트로 잠겨 있다.
  // 표시·결제 분기는 **로그인 계정** 기준이다. sync.plan은 이 기기의 동기화 주체(기기 연동 계정)의
  // 것이라, 한 컴퓨터를 여러 사람이 쓰면 남의 플랜이 보인다(실측 2026-08-05: 무료 계정으로 로그인해도
  // 기기 주인이 Pro면 Pro 배지가 뜨고 업그레이드 버튼이 숨겨졌다 — 낼 방법이 사라진다).
  // bill은 /api/me/billing = currentUser() 경유라 계정별이다. 판정은 서버 my_plan()의 plan
  // (bill.effectivePlan)이 먼저다 — 동기화 엔진과 같은 판정. 원시 행(plan·endsAt)만 보면 운영자 부여
  // Pro(granted)·조직 좌석이 Free로 보였다(실측 2026-10-06). 그 값이 없을 때만 원시 행 판정(accountPlan 폴백).
  // 로컬·게스트(bill=null)만 기기값으로 폴백한다 — 그 모드엔 계정이 없다.
  const acctPlan = accountPlan(bill);
  const { active: trialActive, imminent: trialImminent, daysLeft: trialDaysLeft } = trialBadgeState(bill?.trialEndsAt, acctPlan === 'pro' ? 'pro' : bill?.plan); // 서버가 Pro로 판정하면 체험 배지 없음 — 그 밖엔 예전과 같다
  // 폴백은 **계정이 없는 모드에서만**. 조회 실패(billLost)에 기기값을 끼워 넣으면 공용 PC에서 남의
  // 플랜이 그대로 표시·판정에 쓰인다(2026-08-05 실사고와 같은 계열이 null 경로로 살아 있었다).
  const plan = acctPlan ?? (billLost ? null : sync?.plan ?? null);
  // 결제 정보를 못 불러온 상태에서 결제·업그레이드 문구를 띄우면 **이미 구독 중인 사람에게 결제를
  // 유인**한다(분리 검수 MED-B). 못 불러왔다고 말하고 다시 시도할 길만 준다.
  const billLostRow = (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>{t('billing.unavailable')}</span>
      <button type="button" className="btn sm" onClick={() => setBillTry((n) => n + 1)}>{t('billing.retry')}</button>
    </div>
  );
  const mine = sync?.companies?.[ws];
  const purgeAfter = bill?.purgeAfter ?? null; // R4 — Pro면 서버가 이미 null을 준다(추가 plan 체크 불필요)
  return (
    // 와이드 — 이 카드는 상태 줄·결제 표면·내보내기가 겹쳐 세로로 길어지는데 340px 트랙 하나에
    // 갇혀 있었다(유건 지시 2026-08-19). 위험 구역 카드와 같은 방식으로 열 전체를 쓴다.
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="card-title">{t('settings.sync.title')}</span>
        <span style={{ flex: 1 }} />
        {plan === 'pro' ? (
          <span className="pill ok" style={{ flex: 'none' }}>{t('billing.plan.pro')}</span>
        ) : plan === 'trial' || (!plan && trialActive) ? (
          <span className="pill ok" style={{ flex: 'none' }}>
            {trialActive ? t('billing.trialDday', { n: trialDaysLeft }) : t('billing.plan.trial')}
          </span>
        ) : plan === 'free' ? (
          <span className="pill" style={{ flex: 'none' }}>{t('billing.plan.free')}</span>
        ) : null}
        {/* free는 "가동 중/꺼짐" 대신 이 사실을 고정 표시(R3, 2026-09-29) — 동기화 루프가 돌아도
            서버 RLS가 free의 쓰기를 거부해 "가동 중"이 거짓 안심을 준다. 결제 버튼은 아래 본문에. */}
        {plan === 'free' ? (
          <span className="pill" style={{ flex: 'none' }}>{t('settings.sync.freeNote')}</span>
        ) : sync === null ? <Skeleton h={18} w={70} /> : sync.on ? (
          <span className="pill ok" style={{ flex: 'none' }}><span className="dot" />{t('settings.sync.on')}</span>
        ) : (
          <span className="pill" style={{ flex: 'none' }}><span className="dot" />{t('settings.sync.off')}</span>
        )}
      </div>
      {purgeAfter && mine && (
        // R4: Pro가 아닌 사람의 클라우드 사본은 30일 보관 후 삭제. 실제 삭제는 별도 운영 스크립트
        // (scripts/cloud-purge.mjs, 이번엔 자동 실행하지 않음) — 여기는 안내뿐. 내려받는 버튼(CloudExportRow)은
        // 이 카드 안 기존의 단일 렌더 지점(아래, sync.paywalled || plan==='free')을 그대로 가리킨다 —
        // 렌더 지점을 두 곳으로 늘리면 분리 검수 CRITICAL이 잠근 직교 렌더 불변식이 깨진다(test/cloudexport.test.mjs).
        // mine(sync.companies[ws]) 존재 = 이 회사가 동기화를 한 번이라도 한 적 있다 — 클라우드 사본이
        // 있을 가능성의 근사(정확한 존재 확인은 Storage 조회가 필요해 이번 범위에선 근사로 둔다).
        <div style={{ display: 'grid', gap: 4, marginTop: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--danger)' }}>
            {t('billing.purgeNotice', { date: new Date(purgeAfter).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US') })}
          </span>
        </div>
      )}
      {sync?.on ? (
        <div style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--fg-2)' }}>
          <span>{sync.leader ? t('settings.sync.leader') : t('settings.sync.follower')}</span>
          <span>
            {t('settings.sync.last')}: {sync.lastTs ? new Date(sync.lastTs).toLocaleTimeString(lang === 'ko' ? 'ko-KR' : 'en-US') : '—'}
            {/* 카운터는 **있을 때만** 찍는다 — 이번 사이클에 스킵된 회사(free-plan·foreign-owner)의
                항목은 { ts, skipped }뿐이라 mine 존재만 보면 "↑undefined ↓undefined"가 그대로 노출된다. */}
            {mine?.pushed != null ? ` · ↑${mine.pushed} ↓${mine.pulled}` : ''}
            {/* 자격 회수 실행 관측(분리 검수 HIGH-2) — "회수됩니다" 단정 대신 실제 실행된 사이클에 사실 표시 */}
            {mine?.withdrawn ? ` · ${t('settings.sync.credWithdrawn', { n: mine.withdrawn })}` : ''}
          </span>
          {/* 건너뛴 이유(src/sync.mjs syncHeldView) — 회사가 다른 기기로 안 내려오는 원인과 할 일을 문장으로(2026-10-28 고객 C) */}
          <SyncHeldRows held={sync.held} plan={plan} onClaimed={() => api(`/api/companies/${ws}/connections`).then((d) => setSync(d.sync ?? null)).catch(() => {})} />
          {/* 크기 제한을 넘어 동기화하지 않는 파일(src/sync.mjs SYNC_MAX_OBJECT_BYTES) — 실패가 아니라 제외라 빨간 오류 줄이 아니라 안내 줄로 */}
          {mine?.oversize ? (
            <span title={(mine.oversizeRels ?? []).join('\n')} style={{ fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.6 }}>
              {t('settings.sync.oversize', { n: mine.oversize, names: (mine.oversizeRels ?? []).join(', ') + (mine.oversize > (mine.oversizeRels ?? []).length ? ' …' : ''), mb: Math.floor((mine.oversizeLimit ?? 50 * 2 ** 20) / 2 ** 20) })}
            </span>
          ) : null}
          {/* Pro 클라우드 5GiB(src/sync.mjs QUOTA_* 주석) — 80%부터 안내, 가득 차면 새 업로드만 멈춘다(받기·기존 사본은 그대로) */}
          {sync.quota?.warn ? (
            <span style={{ fontSize: 12, color: sync.quota.full ? 'var(--danger)' : 'var(--fg-2)', lineHeight: 1.6 }}>
              {t(sync.quota.full ? 'settings.sync.quotaFull' : 'settings.sync.quotaWarn', {
                used: sync.quota.used == null ? '—' : `${(sync.quota.used / 2 ** 30).toFixed(1)}GB`,
                limit: sync.quota.limit == null ? '5GB' : `${Math.round(sync.quota.limit / 2 ** 30)}GB`,
                pct: Math.min(100, Math.round((sync.quota.ratio ?? 1) * 100)),
              })}
            </span>
          ) : null}
          {sync.paywalled ? (
            // "고장"(lastError)과 "페이월"은 다른 상태 — 여기선 빨간 에러 줄 대신 안내+업그레이드를 보인다.
            <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
              <span style={{ color: 'var(--danger)', fontSize: 12 }}>
                {/* FREE_STATUSES(lsbilling.mjs)와 동기 유지 — 직접 import하면 node:crypto가 클라 번들에 끌려온다 */}
                {['expired', 'unpaid', 'paused'].includes(bill?.status) ? t('billing.cloudPaused') : t('billing.paywall')}
              </span>
              {/* sync.paywalled는 **기기 스코프** 신호다 — billing을 못 불러온 상태에서 이 버튼을 그리면
                  실구독자에게 두 번째 결제를 권하게 된다(분리 검수 MED-B: `bill &&` 요구가 granted 분기에만
                  걸려 있었다). 페이월 문구 자체는 동기화가 실제로 막혔다는 사실이라 그대로 둔다. */}
              {billLost ? billLostRow : <UpgradeButtons />}
            </div>
          ) : sync.lastError ? (
            // 내부 원문(한국어 고정·회사 id) 대신 사용자 문구 + 할 일(F10·UX-A18). 원문은 진단용으로 title에만
            <span role="alert" title={sync.lastError} style={{ color: 'var(--danger)', fontSize: 12, lineHeight: 1.6 }}>
              {(() => { const v = syncErrorView(sync.lastError); return v ? t(v.key, v.vars) : ''; })()}
            </span>
          ) : plan === 'free' ? (
            // 아직 막히진 않았지만(강제 게이트 off 등) free 플랜에 안내 차원으로 노출 — pro면 숨김
            <UpgradeButtons />
          ) : trialActive && !trialImminent ? (
            // 체험 중(D-14~D-4) — 이 구간에 결제 수단이 아예 없었다(실사용 확인 2026-08-05: 신규 계정은
            // plan='trial'이라 free·paywalled·임박 어디에도 안 걸려 버튼이 화면에서 사라졌다).
            // 지금 내겠다는 사람이 낼 수 없는 상태였다. 임박 전이므로 재촉하지 않고 한 줄로만 알린다.
            <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>{t('billing.trialUpgradeHint')}</span>
              <UpgradeButtons />
            </div>
          ) : bill && plan === 'pro' && !bill.hasSub ? (
            // 구독 없이 부여된 Pro(그랜드파더링 등) — 여기가 비어 있어 **결제 진입로가 아예 없었다**
            // `bill &&` 필수(분리 검수 MED-1): bill=null이면 plan이 기기 스코프 sync.plan으로 폴백해
            // (위 `acctPlan ?? sync?.plan`), /api/me/billing이 null을 준 순간 **실구독자에게도**
            // "미리 구독하세요"가 떠 중복 결제를 유인한다. 계정 정보가 없으면 결제 표면도 없다.
            // (실측 2026-08-19: 해당 44계정은 업그레이드 버튼도 포털도 못 본다 = 낼 의사가 있어도 못 낸다).
            // 남은 기간은 ends_at이 있을 때만 보여주고(미설정이면 문구만), 결제는 항상 열어 둔다.
            <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
              <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>
                {bill?.endsAt && Date.parse(bill.endsAt) > Date.now()
                  ? t('billing.grantedUntil', { date: new Date(bill.endsAt).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US') })
                  : t('billing.grantedPro')}
              </span>
              <UpgradeButtons />
            </div>
          ) : billLost ? billLostRow : null}
          {trialImminent && (
            // 체험 종료 임박(3일 이내) — 카드 등록 없이 시작한 사용자에게 여기서 처음 결제를 권한다.
            // 협박이 아니라 안심 화법. 본문은 --fg-2(대비 7.45:1 — --primary-strong 2.11:1은 AA 미달, 검수 MEDIUM).
            <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
              <span style={{ color: 'var(--fg-2)', fontSize: 12, fontWeight: 650 }}>{t('billing.trialEnding')}</span>
              <UpgradeButtons />
            </div>
          )}
          {/* 클라우드 자료 내보내기 — 위 분기 사슬과 **직교**로 렌더한다(분리 검수 CRITICAL 2026-07-28).
              사슬 안에 넣으면 ARGO_ENFORCE_PLAN off 구간의 free 사용자가 lastError 분기(RLS push 거부가
              매 사이클 lastError를 채운다)에 걸려 버튼을 영영 못 본다. 데이터 반환 경로는 동기화 고장
              여부와 무관해야 한다 — "데이터 인질 금지"의 요지.
              2026-10-19: 확정 무료에는 보이지 않는다 — 무료 사본은 정리됐고 서버가 무료 계정의 읽기를 막는다(20261019130100). 무료의 정본은 이 기기다(위 '데이터 내보내기'). */}
          {sync.paywalled && plan !== 'free' && <CloudExportRow />}
          {bill?.status === 'past_due' && bill?.hasSub && (
            // 연체 유예 중 — 차단이 아니라 안내다(LS 던닝이 재시도 중, 유예 소진 시 free 강등).
            // href는 클릭 시점 발급 라우트 — 저장된 포털 URL은 24시간 만료라 렌더 금지(재검수 HIGH).
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
              <span style={{ color: 'var(--danger)', fontSize: 12 }}>{t('billing.pastDue')}</span>
              <a className="btn sm" href="/api/me/billing/portal" onClick={openBillingPortal} target="_blank" rel="noreferrer">{t('billing.managePortal')}</a>
            </div>
          )}
          {plan === 'pro' && bill?.hasSub && bill?.status !== 'past_due' && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {bill?.status === 'cancelled' && bill?.endsAt && (
                // 해지 유예 중 — 언제까지 쓸 수 있는지 보이게(연간 구독은 해를 넘길 수 있어 연도 포함)
                <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>
                  {t('billing.cancelledUntil', { date: new Date(bill.endsAt).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US') })}
                </span>
              )}
              <a style={{ fontSize: 12, color: 'var(--fg-3)', width: 'fit-content' }} href="/api/me/billing/portal" onClick={openBillingPortal} target="_blank" rel="noreferrer">{t('billing.managePortal')}</a>
            </div>
          )}
          <CredSyncRow ws={ws} value={cred} onChange={setCred} hosted={credHosted} />
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          {/* 꺼진 이유가 환경변수면(src/sync.mjs syncOffReason — 앱 사이드카가 부모 env의 ARGO_SYNC=0을 물려받은 2026-10-30 고객 C 추정) 로그인해도 켜지지 않는다는 사실을 먼저 알린다 */}
          {sync?.held?.errorCode === 'env' ? <p style={{ fontSize: 12.5, color: 'var(--fg)', margin: 0, lineHeight: 1.55 }}>{t('settings.sync.offEnv')}</p> : null}
          <p style={{ fontSize: 12.5, color: 'var(--fg-3)', margin: 0, lineHeight: 1.55 }}>{t('settings.sync.offHelp')}</p>
          {plan === 'free' ? (
            // R3(2026-09-29): 동기화를 켠 적 없는 free 사용자도 결제 진입로가 있어야 한다 — 이 자리가
            // 비어 있어 체험을 한 번도 못 겪은 신규 free 계정은 결제 버튼을 볼 방법이 없었다.
            <UpgradeButtons />
          ) : trialImminent ? (
            // 동기화를 안 켠 체험자에게도 임박 안내 — 이들이 가장 큰 코호트(검수 커버리지 질문 → 포함 결정)
            <div style={{ display: 'grid', gap: 6 }}>
              <span style={{ color: 'var(--fg-2)', fontSize: 12, fontWeight: 650 }}>{t('billing.trialEnding')}</span>
              <UpgradeButtons />
            </div>
          ) : trialActive ? (
            // 임박 전 체험 구간 — 위 sync.on 분기와 같은 이유로 결제 경로를 열어 둔다
            <div style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>{t('billing.trialUpgradeHint')}</span>
              <UpgradeButtons />
            </div>
          ) : bill && plan === 'pro' && !bill.hasSub ? (
            // 동기화 OFF 갈래에도 같은 분기 — 카드에 체인이 둘이라 한쪽만 고치면 절반은 계속 못 낸다
            // (규칙: 변경한 코드가 도는 문맥을 먼저 세고 각각 확인, CLAUDE.md 2026-08-19)
            <div style={{ display: 'grid', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>
                {bill?.endsAt && Date.parse(bill.endsAt) > Date.now()
                  ? t('billing.grantedUntil', { date: new Date(bill.endsAt).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US') })
                  : t('billing.grantedPro')}
              </span>
              <UpgradeButtons />
            </div>
          ) : billLost ? billLostRow : null}
        </div>
      )}
    </div>
  );
}

/** 동기화가 회사를 건너뛴 이유 줄들 — SyncCard 안(동기화 켜짐 갈래). 요약은 회사 수만 온다(sync.held, 회사 id 없음).
    · 주인 없는 회사: 문장 + [이 계정에 연결](홈 배너와 같은 /api/account/claim — 루프백·실로그인만 통과, CSRF 검사).
    · 다른 계정 주인·루프 정지·루프 미시작: 문장(할 일 포함).
    · 무료 판정 회사: 계정 요금제가 무료가 아닐 때만(무료면 머리의 '이 기기에만 저장' 알약이 이미 말한다) — Pro 전환 직후 판정 갱신 대기.
    잠금 대기는 lastError(settings.sync.err.otherProcess)가 이미 보여 여기서 다시 쓰지 않는다. */
function SyncHeldRows({ held, plan, onClaimed }) {
  const { t, lang } = useLang();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ask, setAsk] = useState(null); // GET /api/account/claim — 귀속할 회사 이름·계정 이메일(홈 배너와 같은 확인 창)
  if (!held) return null;
  const line = { fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.6 };
  async function openAsk() {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { const d = await api('/api/account/claim'); if (d.count > 0) setAsk(d); else onClaimed?.(); } catch { setFailed(true); } finally { setBusy(false); }
  }
  async function claim() {
    setAsk(null); setBusy(true); setFailed(false);
    try { await api('/api/account/claim', {}); onClaimed?.(); } catch { setFailed(true); } finally { setBusy(false); }
  }
  // 진단 한 줄 — 지금 루프 단계·마지막 사이클·오류 종류·잠금 주인(pid·버전). 고객 문의 때 이 줄 캡처로 원인을 가른다(2026-10-28)
  const phaseLabel = t(`settings.sync.phase.${held.phase}`) || held.phase;
  const diag = [
    `${t('settings.sync.diag.phase')}: ${phaseLabel}`,
    held.lastCycleAt ? `${t('settings.sync.diag.lastCycle')}: ${new Date(held.lastCycleAt).toLocaleTimeString(lang === 'ko' ? 'ko-KR' : 'en-US')}` : null,
    held.errorCode ? `${t('settings.sync.diag.error')}: ${held.errorCode}` : null,
    held.lockWait ? `${t('settings.sync.diag.lock')}: pid ${held.lockPid ?? '?'}${held.lockVer ? ` · v${held.lockVer}` : ''}` : null,
  ].filter(Boolean).join(' · ');
  return (
    <>
      {held.noOwner > 0 && (
        <div style={{ display: 'grid', gap: 6, marginTop: 2 }}>
          <span style={line}>{t('settings.sync.held.noOwner', { n: held.noOwner })}</span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" style={{ width: 'fit-content', whiteSpace: 'nowrap' }} disabled={busy} onClick={openAsk}>
              {busy ? <Spinner size={12} /> : t('settings.sync.held.claim')}
            </button>
            {failed && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{t('settings.sync.held.claimFailed')}</span>}
          </div>
        </div>
      )}
      {ask && (
        <ConfirmModal
          title={t('home.claimConfirmTitle')}
          description={t('home.claimConfirm', { names: ask.names.join(', '), email: ask.userEmail })}
          confirmLabel={t('home.claimBtn')}
          onConfirm={claim}
          onClose={() => setAsk(null)}
        />
      )}
      {held.foreignOwner > 0 && <span style={line}>{t('settings.sync.held.foreignOwner', { n: held.foreignOwner })}</span>}
      {held.freePlan > 0 && plan && plan !== 'free' && <span style={line}>{t('settings.sync.held.freePlan', { n: held.freePlan })}</span>}
      {/* 잠자기에서 깬 직후에도 잠깐 걸릴 수 있어 경고색·단정 대신 안내(검수 Nit) */}
      {held.stalled > 0 && <span style={line}>{t('settings.sync.held.stalled', { m: held.stalled })}</span>}
      {held.notStarted && <span role="alert" style={{ ...line, color: 'var(--danger)' }}>{t('settings.sync.held.notStarted')}</span>}
      <span style={{ fontSize: 11.5, color: 'var(--fg-3)', lineHeight: 1.6 }}>{diag}</span>
    </>
  );
}

/** E2EE(종단간 암호화) 카드 — 회사 데이터까지 "사용자 본인만 여는" 열쇠 구조(설계 정본 E2EE-DESIGN.md).
    상태별 3분기: 꺼짐(켜기+구버전 경고) · 잠김(이 기기 열쇠 대기 — 지문 표시·열쇠 받기·복구 코드) ·
    켜짐(기기 목록·지문 대조 승인·제거). 서버는 공개키·암호문만 나른다 — 복구 코드는 1회 표시 후 소멸. */
function E2eeCard() {
  const { t } = useLang();
  const [st, setSt] = useState(null); // GET /api/me/e2ee
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [recovery, setRecovery] = useState(''); // enable 직후 1회 표시
  const [code, setCode] = useState(''); // 복구 입력
  const [confirmOld, setConfirmOld] = useState(false);
  const [confirm, setConfirm] = useState(null); // { kind: 'approve'|'revoke', deviceId, fp } — 지문 확인 모달
  const pull = useCallback(() => { api('/api/me/e2ee').then(setSt).catch(() => setSt({ available: false })); }, []);
  useEffect(() => { pull(); const iv = setInterval(pull, 15000); return () => clearInterval(iv); }, [pull]);
  async function act(action, extra = {}, label = action) {
    if (busy) return;
    setBusy(label); setErr('');
    try {
      const d = await api('/api/me/e2ee', { action, ...extra });
      if (d.recoveryCode) setRecovery(d.recoveryCode);
      setSt((s) => ({ ...s, ...d, available: true }));
    } catch (e) { setErr(String(e.message || e)); }
    finally { setBusy(''); }
  }
  if (!st?.available) return null; // 로그인-연동 기기 전용 — 없는 환경엔 카드 자체를 안 보인다
  const pending = (st.devices ?? []).filter((d) => !d.hasWrap && !d.isThis);
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="card-title">{t('settings.e2ee.title')}</span>
        <span style={{ flex: 1 }} />
        {st.enabled
          ? (st.hasDek
            ? <span className="pill ok" style={{ flex: 'none' }}><span className="dot" />{t('settings.e2ee.on')}</span>
            : <span className="pill" style={{ flex: 'none' }}><span className="dot" style={{ background: 'var(--warn)' }} />{t('settings.e2ee.locked')}</span>)
          : <span className="pill" style={{ flex: 'none' }}>{t('settings.e2ee.off')}</span>}
      </div>

      {recovery && (
        // 복구 코드 1회 표시 — 서버 어디에도 평문이 없다. 닫으면 다시 볼 수 없음을 명시.
        <div style={{ display: 'grid', gap: 6, padding: '10px 12px', borderRadius: 10, background: 'var(--card-2)', border: '1px solid var(--border)' }}>
          <span className="microlabel">{t('settings.e2ee.recoveryLabel')}</span>
          <span className="mono" style={{ fontSize: 15, letterSpacing: 1, fontWeight: 650, userSelect: 'all' }}>{recovery}</span>
          <span style={{ fontSize: 12, color: 'var(--danger)' }}>{t('settings.e2ee.recoveryOnce')}</span>
          <button type="button" className="btn sm" style={{ width: 'fit-content' }} onClick={() => setRecovery('')}>{t('settings.e2ee.recoverySaved')}</button>
        </div>
      )}

      {!st.enabled && (
        <div style={{ display: 'grid', gap: 8 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fg-2)', lineHeight: 1.6 }}>{t('settings.e2ee.introOff')}</span>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.55 }}>
            <input type="checkbox" checked={confirmOld} onChange={(e) => setConfirmOld(e.target.checked)} style={{ marginTop: 2 }} />
            <span>{t('settings.e2ee.oldDeviceConfirm')}</span>
          </label>
          <button type="button" className="btn sm" disabled={!confirmOld || !!busy} style={{ width: 'fit-content' }} onClick={() => act('enable')}>
            {busy === 'enable' ? <Spinner size={12} /> : t('settings.e2ee.turnOn')}
          </button>
        </div>
      )}

      {st.enabled && !st.hasDek && (
        <div style={{ display: 'grid', gap: 8 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fg-2)', lineHeight: 1.6 }}>
            {t('settings.e2ee.lockedHelp')} <span className="mono" style={{ fontWeight: 700 }}>{st.fingerprint}</span>
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" disabled={!!busy} onClick={() => act('claim')}>
              {busy === 'claim' ? <Spinner size={12} /> : t('settings.e2ee.claim')}
            </button>
            <input suppressHydrationWarning value={code} onChange={(e) => setCode(e.target.value)}
              placeholder={t('settings.e2ee.recoveryPlaceholder')} style={{ ...fieldStyle, maxWidth: 340 }} />
            <button type="button" className="btn sm" disabled={!code.trim() || !!busy} onClick={() => act('recover', { code: code.trim() }, 'recover')}>
              {busy === 'recover' ? <Spinner size={12} /> : t('settings.e2ee.recover')}
            </button>
          </div>
        </div>
      )}

      {st.enabled && st.hasDek && (
        <div style={{ display: 'grid', gap: 6 }}>
          {pending.length > 0 && (
            <span style={{ fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.55 }}>{t('settings.e2ee.approveHint')}</span>
          )}
          {(st.devices ?? []).map((d) => (
            <div key={d.deviceId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, flexWrap: 'wrap' }}>
              <span className="mono" style={{ fontWeight: 650 }}>{d.fingerprint}</span>
              <span style={{ color: 'var(--fg-3)' }} className="mono">{d.deviceId.slice(0, 8)}</span>
              {d.isThis && <span className="pill ok" style={{ flex: 'none' }}>{t('settings.e2ee.thisDevice')}</span>}
              {d.keyMismatch && <span className="pill" style={{ flex: 'none', color: 'var(--danger)' }}>{t('settings.e2ee.keyMismatch')}</span>}
              {!d.hasWrap && !d.isThis && (
                <button type="button" className="btn sm" disabled={!!busy} onClick={() => setConfirm({ kind: 'approve', deviceId: d.deviceId, fp: d.fingerprint })}>
                  {busy === `approve:${d.deviceId}` ? <Spinner size={12} /> : t('settings.e2ee.approve')}
                </button>
              )}
              {!d.hasWrap && !d.isThis && <span style={{ fontSize: 11.5, color: 'var(--warn)' }}>{t('settings.e2ee.waiting')}</span>}
              <span style={{ flex: 1 }} />
              {!d.isThis && (
                <button type="button" className="btn sm" disabled={!!busy} onClick={() => setConfirm({ kind: 'revoke', deviceId: d.deviceId, fp: d.fingerprint })}>
                  {busy === `revoke:${d.deviceId}` ? <Spinner size={12} /> : t('settings.e2ee.revoke')}
                </button>
              )}
            </div>
          ))}
          <span style={{ fontSize: 12, color: 'var(--fg-3)', lineHeight: 1.6 }}>{t('settings.e2ee.onHelp')}</span>
        </div>
      )}

      {err && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{err}</span>}

      {confirm && (
        // 승인 = 지문 대조 확인(SAS의 사람 단계 — 검수 권고), 제거 = 실제 효과의 정직 고지(HIGH-2)
        <ConfirmModal
          title={t(confirm.kind === 'approve' ? 'settings.e2ee.approveConfirmTitle' : 'settings.e2ee.revokeConfirmTitle')}
          description={t(confirm.kind === 'approve' ? 'settings.e2ee.approveConfirmBody' : 'settings.e2ee.revokeConfirmBody', { fp: confirm.fp })}
          confirmLabel={t(confirm.kind === 'approve' ? 'settings.e2ee.approve' : 'settings.e2ee.revoke')}
          tone={confirm.kind === 'revoke' ? 'danger' : 'default'}
          busy={!!busy}
          onConfirm={async () => { const c = confirm; setConfirm(null); await act(c.kind, { deviceId: c.deviceId }, `${c.kind}:${c.deviceId}`); }}
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

/** 자격 증명 동기화 토글 + 정직 고지 — 무엇이 올라가는지(러너 로그인·봇 토큰·MCP env)와 암호화 열쇠가
    어디에 보관되는지를 사실대로 밝힌다(고지 없는 수집 금지 — 2026-08-29 판정). 끄면 서버가 다음 사이클에
    클라우드 사본을 마커로 회수한다(src/sync.mjs noSecrets — 로컬 로그인은 유지, 새 기기만 재연결). */
function CredSyncRow({ ws, value, onChange, hosted }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save(next) {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const r = await fetch(`/api/companies/${ws}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ credSync: next }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || t('settings.sync.credErr'));
      onChange(next);
    } catch (e) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }
  // 호스티드(Argo 클라우드) — 자격은 구조적으로 클라우드에 올라가지 않는다(유건 지시 2026-08-29:
  // 선택권이 아니라 기본). 토글 없이 사실만 보인다. 서비스 모드(셀프호스트=자기 인프라)만 토글 노출.
  if (hosted) {
    return (
      <div style={{ display: 'grid', gap: 6, marginTop: 6, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--fg)' }}>{t('settings.sync.credToggle')}</span>
          <span style={{ flex: 1 }} />
          <span className="pill ok" style={{ flex: 'none' }}>{t('settings.sync.credDeviceOnly')}</span>
        </div>
        <span style={{ fontSize: 12, color: 'var(--fg-3)', lineHeight: 1.6 }}>
          {t('settings.sync.credHostedNote')}{' '}
          <a href="https://argo.ceo/docs#privacy-sync" target="_blank" rel="noreferrer" style={{ color: 'var(--fg-2)' }}>
            {t('settings.sync.credDocs')}
          </a>
        </span>
      </div>
    );
  }
  return (
    <div style={{ display: 'grid', gap: 6, marginTop: 6, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--fg)' }}>{t('settings.sync.credToggle')}</span>
        <span style={{ flex: 1 }} />
        {value === null ? <Skeleton h={18} w={90} /> : (
          <>
            <span className={value ? 'pill ok' : 'pill'} style={{ flex: 'none' }}>
              {value ? t('settings.sync.credOn') : t('settings.sync.credOff')}
            </span>
            <button type="button" className="btn sm" disabled={busy} onClick={() => save(!value)}>
              {busy ? <Spinner size={12} /> : value ? t('settings.sync.credTurnOff') : t('settings.sync.credTurnOn')}
            </button>
          </>
        )}
      </div>
      <span style={{ fontSize: 12, color: 'var(--fg-3)', lineHeight: 1.6 }}>
        {t('settings.sync.credNote')}{' '}
        <a href="https://argo.ceo/docs#privacy-sync" target="_blank" rel="noreferrer" style={{ color: 'var(--fg-2)' }}>
          {t('settings.sync.credDocs')}
        </a>
      </span>
      {value === false && <span style={{ fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.6 }}>{t('settings.sync.credOffHelp')}</span>}
      {err && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{err}</span>}
    </div>
  );
}

/** 클라우드 자료 내보내기 — 체험 만료(free) 사용자가 버튼 한 번으로 클라우드에 동결된 자기 자료를
    ~/Documents/Argo-cloud-export-YYYYMMDD/<회사명>/ 아래로 내려받는다("데이터 인질 금지" 원칙).
    목적지·오너는 서버가 정한다(입력 없음) — 정본은 src/cloudexport.mjs. 자격 파일은 제외된다. */
function CloudExportRow() {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { target, files, failed }
  const [err, setErr] = useState('');

  async function run() {
    if (busy) return; // 서버 in-flight 가드와 이중 방어 — 진행 중 재클릭 무시
    setBusy(true); setErr(''); setResult(null);
    try {
      setResult(await api('/api/me/cloud-export', {}));
    } catch (ex) {
      const key = `settings.cloudExport.err.${String(ex.message || '')}`;
      const mapped = t(key);
      setErr(mapped === key ? t('settings.cloudExport.err') : mapped);
    } finally { setBusy(false); }
  }

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="btn sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : t('settings.cloudExport.run')}</button>
        <span style={{ fontSize: 11.5, color: 'var(--fg-3)' }}>{t('settings.cloudExport.hint')}</span>
      </div>
      {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: 0 }}>{err}</p>}
      {result && (
        <p style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>
          {t('settings.cloudExport.done', { n: result.files })}
          {result.failed > 0 ? ` ${t('settings.cloudExport.partial', { n: result.failed })}` : ''}
          <span className="mono" style={{ fontSize: 10.5, display: 'block', overflowWrap: 'anywhere' }}>{result.target}</span>
        </p>
      )}
    </div>
  );
}

/** 업그레이드 버튼 — /api/me로 user(id/email) 확보 후 LS 체크아웃 링크에 붙인다.
    env 미설정이면 comingSoon, user 미확보(로딩·실패) 중엔 버튼을 렌더하지 않는다(안전). */
function UpgradeButtons() {
  const { t } = useLang();
  const [user, setUser] = useState(null);
  useEffect(() => { api('/api/me').then((d) => setUser(d.user ?? null)).catch(() => {}); }, []);

  if (!LS_MONTHLY && !LS_YEARLY) return <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: 0 }}>{t('billing.comingSoon')}</p>;
  if (!user) return null; // /api/me 미확보 — user_id 없이 링크를 만들지 않는다
  // 게스트(로컬 신원)는 결제를 귀속할 계정이 없다 — 링크 대신 로그인 안내. 이메일은 올바를 때만 붙인다(빈 값·'undefined'면 LS 422, checkout-link.mjs)
  if (!checkoutUrl(LS_MONTHLY || LS_YEARLY, user)) return <p style={{ fontSize: 12, color: 'var(--fg-3)', margin: 0 }}>{t('billing.signInToPay')}</p>;
  const withRef = (base) => checkoutUrl(base, user);
  // 결제 의사 신호(fire-and-forget) — 방금 대사가 "구독 없음"을 확정했어도, 곧 결제할 사용자의
  // 복구(웹훅 유실 시 O2 대사)가 24시간 잠기지 않게 부정 확정 게이트만 해제한다. 실패 무해.
  const intent = (plan) => () => api('/api/me/billing/intent', { plan }).catch(() => {});
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {LS_MONTHLY && (
        <a className="btn btn-primary sm" href={withRef(LS_MONTHLY)} onClick={intent('monthly')} target="_blank" rel="noreferrer">{t('billing.upgradeMonthly')}</a>
      )}
      {LS_YEARLY && (
        <a className="btn sm" href={withRef(LS_YEARLY)} onClick={intent('yearly')} target="_blank" rel="noreferrer">{t('billing.upgradeYearly')}</a>
      )}
    </div>
  );
}

/** 기기 페어링 카드 — 연결 코드를 발급해 다른 기기 홈 화면에 붙여넣으면 이 회사가 그 기기로 내려간다. */
// 앱 업데이트 — Tauri 데스크톱 안에서만 노출. 버튼 하나로 확인 → 다운로드·설치 → 재시작.
// 서명 검증·다운로드는 Rust(updater 플러그인)가 수행, 매니페스트는 argo-agent 릴리스의 latest.json.
function UpdateCard() {
  const { t, lang } = useLang();
  // 상단 뱃지와 동일한 단일 출처(use-app-update) — 네이티브 설치 버전 + Tauri 업데이터.
  const { isApp, current, available, checked, phase, check, install, installError, location } = useAppUpdate();
  const busy = phase === 'checking' || phase === 'installing';
  // 사용자가 누른 확인이 끝난 시각 — 이미 최신이면 누르기 전후 문구가 같아 눌렸는지 알 수 없었다(UX-A19)
  const [userCheckedAt, setUserCheckedAt] = useState(null);
  const userCheck = async () => { await check({ byUser: true }); setUserCheckedAt(Date.now()); };
  const checkedNote = !available && checked && userCheckedAt && phase !== 'error'
    ? ` · ${t('settings.update.checkedAt', { time: new Date(userCheckedAt).toLocaleTimeString(lang === 'ko' ? 'ko-KR' : 'en-US', { hour: '2-digit', minute: '2-digit' }) })}` : '';
  const moveRequired = !!location && MOVE_REQUIRED.has(location.issue); // 옮기기 전에는 설치가 실패한다 — 설치 버튼 대신 최신 설치 파일
  // 웹(상주·셀프호스트) — 자가 설치는 없지만 새 버전 존재를 알리고 갱신 방법을 안내한다
  // (실사용 요청 2026-07-27). 데스크톱과 같은 카드 자리·같은 훅(단일 출처).
  if (!isApp) {
    return (
      <div className="card" id="settings-update" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span className="card-title">{t('settings.update.title')}</span>
        <p style={{ fontSize: 12.5, color: 'var(--fg-2)' }}>
          {t('settings.update.current', { v: current || '—' })}
          {available ? ` · ${t('settings.update.found', { v: available })}` : ''}
          {!available && checked ? ` · ${t('settings.update.none')}` : ''}{checkedNote}
        </p>
        {available && (
          <p style={{ fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.7, margin: 0 }}>{t('settings.update.webHow')}</p>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn sm" onClick={userCheck} disabled={busy}>
            {busy ? <Spinner size={12} /> : null}{t('settings.update.check')}
          </button>
          {available && (
            <a className="btn btn-primary sm" href="https://github.com/beyondworks/argo-agent/releases/latest" target="_blank" rel="noopener noreferrer">
              {t('settings.update.webRelease')}
            </a>
          )}
        </div>
        {phase === 'error' && <p style={{ fontSize: 12, color: 'var(--danger)' }}>{t('settings.update.error')}</p>}
      </div>
    );
  }
  return (
    <div className="card" id="settings-update" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.update.title')}</span>
      <p style={{ fontSize: 12.5, color: 'var(--fg-2)' }}>
        {t('settings.update.current', { v: current || '—' })}
        {available ? ` · ${t('settings.update.found', { v: available })}` : ''}
        {!available && checked ? ` · ${t('settings.update.none')}` : ''}{checkedNote}
      </p>
      {location && <UpdateLocationNote issue={location.issue} path={location.path} />}
      {available && moveRequired ? (
        <a className="btn btn-primary sm" href="https://github.com/beyondworks/argo-agent/releases/latest" target="_blank" rel="noopener noreferrer" style={{ alignSelf: 'flex-start', textDecoration: 'none' }}>
          {t('settings.update.where.download')}
        </a>
      ) : available ? (
        <button type="button" className="btn btn-primary sm" onClick={install} disabled={busy} style={{ alignSelf: 'flex-start' }}>
          {busy ? <Spinner size={12} /> : null}
          {phase === 'installing' ? t('settings.update.installing') : t('settings.update.install', { v: available })}
        </button>
      ) : (
        <button type="button" className="btn sm" onClick={userCheck} disabled={busy || phase === 'ready'} style={{ alignSelf: 'flex-start' }}>
          {busy ? <Spinner size={12} /> : null}{t('settings.update.check')}
        </button>
      )}
      {phase === 'ready' && <p style={{ fontSize: 12, color: 'var(--fg-2)' }}>{t(installError?.reason === 'relaunch' ? 'settings.update.relaunchFail' : 'settings.update.restarting')}</p>}
      {/* 설치 실패 이유는 이 카드의 진행 상태와 상관없이 보인다 — 뱃지에서 실패하고 카드를 나중에 열어도(분리 검수 MEDIUM-1) */}
      {installError && installError.reason !== 'relaunch' ? (
        <p style={{ fontSize: 12, color: 'var(--danger)', lineHeight: 1.6, margin: 0 }}>
          {t('settings.update.fail')}{installError.reason ? ` ${t(`settings.update.fail.${installError.reason}`)}` : ''}
          {installError.raw && <span className="mono" style={{ display: 'block', fontSize: 11, color: 'var(--fg-3)', overflowWrap: 'anywhere' }}>{installError.raw}</span>}
        </p>
      ) : phase === 'error' ? <p style={{ fontSize: 12, color: 'var(--danger)' }}>{t('settings.update.error')}</p> : null}
      <DiagnosticLogsRow />
    </div>
  );
}

/** 진단 로그 폴더 열기 — 데스크톱 앱 카드 안에서만 그린다(웹 :3001에는 로그 파일이 없다). 경로는 Rust가 정한다(diag_log.rs) */
function DiagnosticLogsRow() {
  const { t } = useLang();
  const [err, setErr] = useState('');
  const open = () => {
    setErr('');
    Promise.resolve().then(() => window.__TAURI_INTERNALS__.invoke('open_diagnostic_logs'))
      .catch(() => setErr(t('settings.diag.openErr')));
  };
  return (
    <div data-diag-logs style={{ borderTop: '1px solid var(--border-soft)', marginTop: 4, paddingTop: 12, display: 'grid', gap: 8 }}>
      <span className="microlabel">{t('settings.diag.label')}</span>
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.diag.desc')}</p>
      <button type="button" className="btn sm" onClick={open} style={{ justifySelf: 'start' }}>{t('settings.diag.open')}</button>
      {err && <p role="alert" style={{ fontSize: 11.5, color: 'var(--danger)', margin: 0 }}>{err}</p>}
    </div>
  );
}

/** 맥 설치 위치 안내 — 업데이트가 이 위치에서 저장되지 않는 이유와 옮기는 방법(이유 키는 app/update-location.mjs). 새 버전이 없어도 미리 보인다 */
function UpdateLocationNote({ issue, path }) {
  const { t } = useLang();
  return (
    <div role="note" data-update-location={issue} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', display: 'grid', gap: 6, fontSize: 12.5, lineHeight: 1.6 }}>
      <b style={{ fontSize: 13 }}>{t(issue === 'needs_admin' ? 'settings.update.where.adminTitle' : 'settings.update.where.title')}</b>
      <span style={{ color: 'var(--fg-2)' }}>{t(`settings.update.where.${issue}`)}</span>
      {issue !== 'needs_admin' && <span style={{ color: 'var(--fg-2)' }}>{t('settings.update.where.steps')}</span>}
      {/* translocated 경로는 macOS가 만든 임시 위치(/private/var/folders/…/AppTranslocation/…)라 사용자가 알아볼 수 없어 숨긴다 */}
      {path && issue !== 'translocated' && <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)', overflowWrap: 'anywhere' }}>{t('settings.update.where.path', { path })}</span>}
    </div>
  );
}

function CliCmd({ text, done, onCopy }) {
  const { t } = useLang();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span className="mono" style={{ fontSize: 11, color: 'var(--fg-2)', overflowWrap: 'anywhere', minWidth: 0 }}>{text}</span>
      <button type="button" className="btn sm" onClick={onCopy} style={{ flexShrink: 0 }}>{done ? t('common.copied') : t('settings.cli.copy')}</button>
    </div>
  );
}

// 터미널 명령 argo — 앱을 설치하면 따라온다(맥은 사이드카가 ~/.local/bin/argo를 등록, 윈도우는 설치 프로그램이 PATH 등록). 데스크톱 앱에서만 보인다.
// 셸 설정 파일은 이 카드의 [PATH에 추가] 버튼을 눌렀을 때만 고친다. 남의 argo가 있으면 덮어쓰지 않고 위치와 직접 실행 방법을 보여 준다.
function TerminalCommandCard() {
  const { t } = useLang();
  const [st, setSt] = useState(null); // null = 확인 중, 'hidden' = 이 환경엔 카드 없음
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  const load = useCallback(() => api('/api/cli-install').then(setSt).catch(() => setSt('hidden')), []);
  useEffect(() => { if (isTauriApp()) load(); else setSt('hidden'); }, [load]);
  if (!st || st === 'hidden' || st.status === 'unsupported') return null;

  const act = async (action) => {
    setBusy(true); setErr('');
    try { setSt(await api('/api/cli-install', { action })); }
    catch { setErr(t('settings.cli.error')); }
    setBusy(false);
  };
  const copy = (key, text) => { navigator.clipboard?.writeText(text).catch(() => {}); setCopied(key); setTimeout(() => setCopied(''), 1500); };
  const cmd = (id, text) => <CliCmd key={id} text={text} done={copied === id} onCopy={() => copy(id, text)} />; // 요소를 만드는 일반 함수 — 컴포넌트는 모듈 수준 CliCmd(컴포넌트 안 컴포넌트 정의 금지)
  const small = { fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 };
  const win = st.platform === 'win32';
  const others = st.others ?? [];
  const pathLabel = (o) => o.path;

  let body;
  if (st.status === 'installed') {
    body = (
      <>
        {!(st.pathResult === 'added' || st.pathResult === 'already') && <p style={small}>{win ? t('settings.cli.winOk') : st.pathReady ? t('settings.cli.ok') : t('settings.cli.needPath')}</p>}
        {!win && !st.pathReady && (
          <button type="button" className="btn btn-primary sm" onClick={() => act('path')} disabled={busy} style={{ alignSelf: 'flex-start' }}>
            {busy ? <Spinner size={12} /> : null}{t('settings.cli.addPath')}
          </button>
        )}
        {st.pathResult === 'added' && <p style={small}>{t('settings.cli.pathAdded', { file: st.pathFile })}</p>}
        {st.pathResult === 'already' && <p style={small}>{t('settings.cli.pathAlready')}</p>}
        {st.pathResult === 'manual' && (<><p style={small}>{t('settings.cli.pathManual')}</p>{cmd('line', st.pathLine)}</>)}
        {others.length > 0 && <p style={{ ...small, fontSize: 12 }}>{t('settings.cli.others', { list: others.map(pathLabel).join(', ') })}</p>}
        <p style={{ ...small, fontSize: 12 }}>{t('settings.cli.runDirect')}</p>
        {cmd('run', st.run)}
      </>
    );
  } else if (st.status === 'conflict' || st.status === 'path-skipped') {
    body = (
      <>
        <p style={small}>{st.status === 'path-skipped' ? t('settings.cli.winLong') : t(win ? 'settings.cli.winConflict' : 'settings.cli.conflict')}</p>
        {others.map((o) => cmd(`o-${o.path}`, o.path))}
        <p style={{ ...small, fontSize: 12 }}>{t('settings.cli.conflictRun')}</p>
        {cmd('run', st.run)}
      </>
    );
  } else if (st.status === 'translocated') {
    body = <p style={small}>{t('settings.cli.translocated')}</p>;
  } else if (st.status === 'removed' || st.status === 'missing' || st.status === 'unknown') {
    body = (
      <>
        <p style={small}>{st.status === 'removed' ? t('settings.cli.removed') : st.status === 'missing' ? t('settings.cli.missing') : t('settings.cli.desc')}</p>
        <button type="button" className="btn btn-primary sm" onClick={() => act('install')} disabled={busy} style={{ alignSelf: 'flex-start' }}>
          {busy ? <Spinner size={12} /> : null}{t('settings.cli.install')}
        </button>
      </>
    );
  } else {
    body = <p style={small}>{t('settings.cli.unavailable')}</p>;
  }
  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.cli.title')}</span>
      {st.status !== 'removed' && st.status !== 'missing' && st.status !== 'unknown' && <p style={small}>{t('settings.cli.desc')}</p>}
      {body}
      {!win && st.status === 'installed' && (
        <button type="button" className="btn sm" onClick={() => act('remove')} disabled={busy} style={{ alignSelf: 'flex-start' }}>{t('settings.cli.remove')}</button>
      )}
      {err && <p style={{ fontSize: 12, color: 'var(--danger)', margin: 0 }}>{err}</p>}
    </div>
  );
}

function DevicesCard({ ws }) {
  const { t } = useLang();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  // 호스팅 인증(authOn)이면 계정 동기화로 대체됨 — 셀프호스팅 연결 코드 UI는 authOn=false일 때만
  const [authOn, setAuthOn] = useState(false);
  useEffect(() => { api('/api/me').then((d) => setAuthOn(!!d.authOn)).catch(() => {}); }, []);

  async function generate() {
    setBusy(true); setError(''); setCopied(false);
    try { setCode((await api(`/api/companies/${ws}/devices`, {})).code); }
    catch (e) { setError(String(e.message)); }
    setBusy(false);
  }

  return (
    <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="card-title">{t('settings.devices.title')}</span>
      {authOn ? (
        <p style={{ fontSize: 12.5, color: 'var(--fg-2)' }}>{t('settings.devices.loginMode')}</p>
      ) : (
        <>
          <p style={{ fontSize: 12.5, color: 'var(--fg-2)' }}>{t('settings.devices.desc')}</p>
          {!code ? (
            <button type="button" className="btn btn-primary sm" onClick={generate} disabled={busy} style={{ alignSelf: 'flex-start' }}>
              {busy ? <Spinner size={12} /> : null}{t('settings.devices.generate')}
            </button>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="mono" style={{ fontSize: 11, color: 'var(--fg-2)', wordBreak: 'break-all' }}>
                  {code.slice(0, 26)}…{code.slice(-6)}
                </span>
                <button type="button" className="btn sm"
                  onClick={() => { navigator.clipboard?.writeText(code).catch(() => {}); setCopied(true); }}>
                  {copied ? t('common.copied') : t('common.copy')}
                </button>
              </div>
              <p style={{ fontSize: 11.5, color: 'var(--warn, var(--fg-2))' }}>{t('settings.devices.warn')}</p>
            </>
          )}
          {error && <p style={{ fontSize: 12, color: 'var(--danger)' }}>{error}</p>}
        </>
      )}
    </div>
  );
}

// ponytail: 회사 기본 러너 셀렉터(K1). "크루에 러너 미지정일 때 이 러너부터 시도"
/** 기본 러너·모델 — 러너를 정하지 않은 에이전트가 쓰는 회사 기본값(유건 2026-12-08 「설정쪽에서 기본 러너와 모델 선택해놓는 기능 넣어줘」).
    러너는 PUT { defaultRunner }(서버가 pickRunner에 이미 씀). 모델은 PUT { defaultModel } — 서버 저장은 백엔드 작업(argo-17에 요청). */
function DefaultEngineCard({ ws }) {
  const { t } = useLang();
  const [runners, setRunners] = useState(null);
  const [runner, setRunner] = useState('');
  const [model, setModel] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    const loadRunners = () => api(`/api/runners?ws=${ws}`).then((d) => setRunners(d.runners ?? [])).catch(() => setRunners((cur) => cur ?? []));
    loadRunners();
    api(`/api/companies/${ws}`).then((d) => { setRunner(d.company?.defaultRunner ?? ''); setModel(d.company?.defaultModel ?? ''); }).catch(() => {});
    // 아래 AI 연결 카드에서 러너를 연결·해제하면 바로 다시 읽는다(전에는 화면을 옮겼다 와야 새 러너가 보였다)
    window.addEventListener('argo:runners', loadRunners);
    return () => window.removeEventListener('argo:runners', loadRunners);
  }, [ws]);
  // 저장 뒤 화면 값은 서버 GET 값으로 맞춘다(#1230: 단종 id는 대체 id로 바뀌어 저장된다). 거절이면 서버 문구(errorCode 번역)를 보여 주고 되돌린다.
  const reload = () => api(`/api/companies/${ws}`).then((d) => { setRunner(d.company?.defaultRunner ?? ''); setModel(d.company?.defaultModel ?? ''); }).catch(() => {});
  const put = async (body) => {
    const r = await fetch(`/api/companies/${ws}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) return '';
    const d = await r.json().catch(() => ({}));
    return d.error || t('settings.saveFailReverted');
  };
  const pickRunner = async (v) => {
    setErr(''); setRunner(v); setModel('');
    const e = await put({ defaultRunner: v, defaultModel: '' });
    if (e) setErr(e);
    reload();
  };
  const pickModel = async (v) => {
    setErr(''); setModel(v);
    const e = await put({ defaultModel: v });
    if (e) setErr(e);
    reload();
  };
  const list = (runners ?? []).filter((r) => !r.hidden || r.id === runner);
  const cur = list.find((r) => r.id === runner);
  const models = cur?.models ?? [];
  return (
    <div className="card default-engine">
      <span className="card-title">{t('settings.defaultEngine')}</span>
      <p className="default-engine-desc">{t('settings.defaultEngine.desc')}<br />{t('settings.defaultEngine.costNote')}</p>
      {!runners ? <Skeleton h={40} /> : (
        <div className="default-engine-row">
          <label>
            <span className="microlabel">{t('composer.runner')}</span>
            <select value={runner} onChange={(e) => pickRunner(e.target.value)} style={{ ...fieldStyle, width: '100%' }}>
              <option value="">{t('settings.defaultRunnerAuto')}</option>
              {/* 연결된 러너를 위로(유건 2026-12-09) */}
              {list.filter((r) => r.authed).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              {list.some((r) => !r.authed) && (
                <optgroup label={t('runner.notConnectedHead')}>
                  {list.filter((r) => !r.authed).map((r) => <option key={r.id} value={r.id} disabled>{r.name}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          <label>
            <span className="microlabel">{t('composer.model')}</span>
            <select value={model} disabled={!cur} onChange={(e) => pickModel(e.target.value)} style={{ ...fieldStyle, width: '100%' }}>
              <option value="">{cur ? t('settings.defaultModelAuto') : t('settings.defaultEngine.pickRunnerFirst')}</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
        </div>
      )}
      {err && <span role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>{err}</span>}
    </div>
  );
}

