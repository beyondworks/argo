'use client';
// 홈 — 회사 목록과 생성. 계기판 톤의 조용한 온보딩.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Logo, Icon, Avatar, Spinner, Skeleton, ConfirmModal, api, imeGuard, timeAgo } from './ui';
import { AiConnectionCard, ACCOUNT_WS, anyRunnerUsable, runnerNeedsReconnect } from './runner-connect';
import { useLang } from './i18n';
import { LocalAssetOffer } from './components/LocalAssetImport';
import { homeListView } from './home-list.mjs';
import ArchivedCompaniesCard from './archived-companies'; // 보관한 회사 되돌리기 — 회사가 하나뿐이면 설정이 사라지므로 홈에도 입구(UM3)
import { archivedEntryCount } from './lib/archived-view.mjs';

const FIRST_SYNC_POLL_MS = 3000; // 첫 동기화 중 목록 다시 부르기 간격(로컬 파일 읽기, DB 아님) — 기기 1대 × 분당 20회, 목록이 비어 있고 동기화 중일 때만
const FIRST_SYNC_POLL_MAX_MS = 10 * 60_000; // 상한 — 상태가 굳어도 끝없이 부르지 않는다

export default function Home() {
  const { t, lang } = useLang();
  const router = useRouter();
  const [companies, setCompanies] = useState(null);
  const [name, setName] = useState('');
  const [presets, setPresets] = useState([]);
  const [preset, setPreset] = useState('');
  const [creating, setCreating] = useState(false);
  const [importLocalAssets, setImportLocalAssets] = useState(false);
  const [error, setError] = useState('');
  const [listFailed, setListFailed] = useState(false); // 회사 목록 조회 실패 — 끝없는 해골 대신 오류 + 다시 시도(F13)
  const [listTry, setListTry] = useState(0);
  const [syncing, setSyncing] = useState(false); // 새 기기 첫 동기화 중(/api/companies syncing) — 빈 목록이면 "내려받는 중" + 목록 다시 부르기(2026-10-13 유건 사례)
  const [syncPoll, setSyncPoll] = useState(0); // 다시 부르기 실패도 다음 회차로 넘기는 박자
  const syncPollStart = useRef(0);
  const [archivedCount, setArchivedCount] = useState(0); // 보관한 회사 수 — 1개 이상이면 입구를 보인다(목록을 못 받으면 0 = 입구 없음)
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedMsg, setArchivedMsg] = useState(null); // 되돌리기 결과 안내 — 카드(개수 0이면 사라짐·온보딩↔목록에서 자리가 바뀌어 다시 마운트)가 아니라 홈이 들고 있는다(2차 L2)
  const [pairCode, setPairCode] = useState('');
  const [pairState, setPairState] = useState(''); // '' | 'waiting' | 'done'
  const [pairError, setPairError] = useState('');
  const pairPollRef = useRef(null); // 폴링 setInterval — 언마운트 시 정리해 누수 방지
  // 호스팅 인증(authOn)이면 다른 기기 회사는 계정 동기화로 자동 수신 — 코드 붙여넣기 UI는 authOn=false일 때만
  const [authOn, setAuthOn] = useState(false);
  const [me, setMe] = useState(null); // /api/me = { authOn, user } — 상단바 계정 컨트롤(로그인/로그아웃)의 원천
  // 첫 항해 온보딩 — 회사 0개면 러너 연결 섹션을 보여준다(선택). 회사 생성은 러너와 무관하게
  // 항상 가능하고(유건 지시 2026-07-19: 게이트 제거), 미연결이면 데크 배너가 연결을 안내한다.
  const [acctRunners, setAcctRunners] = useState(null); // 계정 스코프(@account) 러너 상태
  const [runnerNotice, setRunnerNotice] = useState(null); // 러너 없는/끊긴 기존 회사 안내 { ws, name, invalid }
  const [claim, setClaim] = useState(null); // 계정 미연결(주인 없는) 로컬 회사 { count, names, userEmail }
  const [claimAsk, setClaimAsk] = useState(false); // 클레임 확인 모달
  const isGuest = me?.authOn && me?.user?.id === 'local'; // 게스트(로컬 전용) — 상단바에 로그인 CTA
  const onboarding = companies !== null && companies.length === 0;
  const runnerReady = !!acctRunners && anyRunnerUsable(acctRunners);

  useEffect(() => { setImportLocalAssets(false); }, [me?.user?.id]);

  useEffect(() => {
    // lang 의존 — 프리셋 picker 라벨이 UI 언어를 따르고, cmd+/ 전환 시 즉시 갱신된다.
    // stale 가드 — 마운트 직후 ko→en(저장 언어 복원)으로 연쇄 발화할 때 앞선 ko 응답이 늦게
    // 도착하면 en 화면에 한국어 프리셋이 눌러앉는다(응답 역전). 늦은 응답은 버린다.
    let alive = true;
    setListFailed(false);
    api(`/api/companies?lang=${lang}`).then((d) => { if (!alive) return; setCompanies(d.companies); setPresets(d.presets ?? []); setSyncing(!!d.syncing); }).catch(() => { if (alive) setListFailed(true); });
    api('/api/me').then((d) => { if (!alive) return; setMe(d); setAuthOn(!!d.authOn); }).catch(() => {});
    api('/api/archived-companies').then((d) => { if (alive) setArchivedCount(archivedEntryCount(d.items)); }).catch(() => { if (alive) setArchivedCount(0); });
    return () => { alive = false; };
  }, [lang, listTry]);

  // 첫 동기화 중이고 목록이 비어 있으면 짧은 주기로 목록을 다시 부른다 — 회사가 나타나거나 동기화가 끝나면(또는 상한) 멈춘다.
  // 종전에는 마운트 때 한 번만 불러, 동기화가 회사를 다 내려받아도 빈 목록("회사 만들기")에 머물렀다 — 같은 회사를 새로 만들 위험.
  useEffect(() => {
    if (!syncing || !companies || companies.length > 0) { syncPollStart.current = 0; return; }
    if (!syncPollStart.current) syncPollStart.current = Date.now();
    if (Date.now() - syncPollStart.current > FIRST_SYNC_POLL_MAX_MS) { setSyncing(false); return; }
    let alive = true;
    const id = setTimeout(() => {
      api(`/api/companies?lang=${lang}`)
        .then((d) => { if (!alive) return; setCompanies(d.companies); setSyncing(!!d.syncing); setSyncPoll((n) => n + 1); })
        .catch(() => { if (alive) setSyncPoll((n) => n + 1); });
    }, FIRST_SYNC_POLL_MS);
    return () => { alive = false; clearTimeout(id); };
  }, [syncing, companies, lang, syncPoll]);

  // 온보딩 러너 상태 — 카드가 연결/제거 시 쏘는 argo:refresh로 즉시 재판정(연결되면 3단계가 풀린다)
  useEffect(() => {
    if (!onboarding) return;
    let alive = true;
    const load = () => api('/api/account/keys').then((d) => { if (alive) setAcctRunners(d.runners ?? {}); }).catch(() => { if (alive) setAcctRunners({}); });
    load();
    window.addEventListener('argo:refresh', load);
    return () => { alive = false; window.removeEventListener('argo:refresh', load); };
  }, [onboarding]);

  // 기존 회사 러너 점검 — 재로그인·연결 끊김(무효 토큰)을 홈에서 바로 알리고 연결 섹션으로 보낸다
  useEffect(() => {
    if (!companies || companies.length === 0) { setRunnerNotice(null); return; }
    let alive = true;
    Promise.all(companies.map((c) => api(`/api/companies/${c.id}/keys`).then((d) => ({ c, runners: d.runners })).catch(() => null)))
      .then((list) => {
        if (!alive) return;
        const bad = list.filter(Boolean).find((x) => !anyRunnerUsable(x.runners));
        setRunnerNotice(bad ? { ws: bad.c.id, name: bad.c.name, invalid: runnerNeedsReconnect(bad.runners) } : null);
      });
    return () => { alive = false; };
  }, [companies]);

  // 컴포넌트 언마운트(회사 생성으로 페이지 이탈 등) 시 폴링 interval 누수 방지 — 브리프 코드에 없던 보강
  useEffect(() => () => { if (pairPollRef.current) clearInterval(pairPollRef.current); }, []);

  // 클레임 배너 — 실로그인 상태에서 주인 없는(게스트/로컬 시절) 회사가 있으면 계정 귀속을 제안
  useEffect(() => {
    if (!me?.authOn || !me?.user || me.user.id === 'local') { setClaim(null); return; }
    let alive = true;
    api('/api/account/claim')
      .then((d) => { if (alive) setClaim(d.count > 0 ? d : null); })
      .catch(() => { if (alive) setClaim(null); }); // 비루프백 403 등 — 배너 없음이 정상
    return () => { alive = false; };
  }, [me]);

  async function doClaim() {
    setClaimAsk(false);
    try {
      await api('/api/account/claim', {});
      window.location.reload(); // 귀속된 회사 목록 + 동기화 상태 재로드
    } catch (err) { setError(String(err.message)); }
  }

  async function create(e) {
    e.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true); setError('');
    try {
      const { company, firstCrew } = await api('/api/companies', { name, preset, lang });
      // 아하 모먼트 — 프리셋 회사는 첫 크루 채팅으로 직행: 시운전(첫 인사+샘플 산출물)이 눈앞에서 도착한다
      if (onboarding && importLocalAssets) {
        router.replace(`/c/${company.id}/import${firstCrew ? `?firstCrew=${encodeURIComponent(firstCrew)}` : ''}`);
        return;
      }
      router.push(firstCrew ? `/c/${company.id}/crew/${firstCrew}` : `/c/${company.id}`);
    } catch (err) {
      setError(String(err.message)); setCreating(false);
    }
  }

  async function pair(e) {
    e.preventDefault();
    if (!pairCode.trim() || pairState === 'waiting') return;
    setPairError('');
    try {
      await api('/api/pair/accept', { code: pairCode.trim() });
      setPairState('waiting'); setPairCode('');
      // 동기화 첫 사이클이 회사를 내려줄 때까지 폴링 (2초 × 최대 60회 — RunnerRow 관례)
      let n = 0;
      if (pairPollRef.current) clearInterval(pairPollRef.current);
      pairPollRef.current = setInterval(async () => {
        try {
          const d = await api('/api/companies');
          if (d.companies.length > 0) { setCompanies(d.companies); setPairState('done'); clearInterval(pairPollRef.current); pairPollRef.current = null; }
        } catch { /* 다음 틱 재시도 */ }
        if (++n >= 60) { clearInterval(pairPollRef.current); pairPollRef.current = null; setPairState(''); setPairError(t('home.pair.timeout')); }
      }, 2000);
    } catch (err) { setPairError(String(err.message)); }
  }

  // 보관한 회사 — 목록에서 사라진 회사를 되돌린다. 하나뿐인 회사를 보관하면 그 회사의 설정도 함께 사라지므로 홈에 입구를 둔다(UM3).
  // 온보딩(회사 0개)에서는 "내 회사" 구역이 러너 카드 아래 첫 화면 밖이라, 회사 이름 입력 바로 아래에 둔다.
  const archivedEntry = archivedCount > 0 && (
    <div style={{ marginTop: 14 }}>
      <button type="button" className="btn sm" onClick={() => setArchivedOpen((v) => !v)} aria-expanded={archivedOpen}>
        {t('home.archived.entry', { n: archivedCount })}
      </button>
      {archivedOpen && (
        <div style={{ marginTop: 10 }}>
          <ArchivedCompaniesCard existingIds={new Set((companies ?? []).map((c) => c.id))}
            onLoaded={(items) => setArchivedCount(archivedEntryCount(items))}
            onMessage={setArchivedMsg}
            onRestored={() => setListTry((n) => n + 1)} />
        </div>
      )}
    </div>
  );

  return (
    <div className="home-page">
      <header className="topbar" style={{ justifyContent: 'space-between' }}>
        <Logo />
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
          <span className="microlabel" style={{ whiteSpace: 'nowrap' }}>{t('home.tagline')}</span>
          {/* 계정 컨트롤 — 인증 모드(authOn)일 때만. 로그인 상태면 이메일+로그아웃, 아니면 로그인.
              로컬 1인 모드(authOn=false)는 계정 개념이 없어 표시하지 않는다. */}
          {me?.authOn && (
            me.user && me.user.id !== 'local' ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                {me.user.email && (
                  <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)', maxWidth: 180, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {me.user.email}
                  </span>
                )}
                <form action="/auth/signout" method="post" style={{ flex: 'none' }}>
                  <button className="btn sm" title={t('login.signOut')}>{t('login.signOut')}</button>
                </form>
              </span>
            ) : (
              /* 미로그인 + 게스트(로컬 전용) 공통 — 게스트는 로그인하면 클레임 배너로 이어진다 */
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {isGuest && <span className="microlabel" style={{ color: 'var(--fg-3)' }}>{t('home.localOnly')}</span>}
                <Link className="btn sm" href="/login">{t('home.signIn')}</Link>
              </span>
            )
          )}
        </div>
      </header>

      <main className="home-main" style={{ maxWidth: 660, margin: '0 auto', padding: '64px 24px 90px' }}>
        {/* 클레임 — 게스트/로컬 시절 회사를 로그인 계정에 연결(연결 즉시 동기화 시작) */}
        {claim && (
          <div className="card" style={{ padding: '14px 18px', marginBottom: 18, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: 'var(--fg-2)', lineHeight: 1.55 }}>
              {t('home.claimBanner', { n: claim.count })}
            </span>
            <button className="btn btn-primary sm" onClick={() => setClaimAsk(true)} style={{ flex: 'none' }}>
              {t('home.claimBtn')}
            </button>
          </div>
        )}
        {claimAsk && claim && (
          <ConfirmModal
            title={t('home.claimConfirmTitle')}
            description={t('home.claimConfirm', { names: claim.names.join(', '), email: claim.userEmail })}
            confirmLabel={t('home.claimBtn')}
            onConfirm={doClaim}
            onClose={() => setClaimAsk(false)}
          />
        )}
        {runnerNotice && (
          /* 러너 미연결/끊김 안내 — 누르면 그 회사 설정의 러너 연결 섹션으로 직행(?ai=1) */
          /* 폰 폭: 줄바꿈 — 버튼이 카드 밖으로 나가 페이지가 가로로 흔들렸다(UX-A09). 버튼 모양은 데크 배너와 같은 btn-primary */
          <Link href={`/c/${runnerNotice.ws}/settings?ai=1`} className="card card-i fade-up"
            style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '13px 16px', borderColor: 'var(--accent)', marginBottom: 22, minWidth: 0 }}>
            <span style={{ color: 'var(--accent)', display: 'inline-flex' }}><Icon name="bolt" size={15} /></span>
            <span style={{ fontSize: 13, flex: '1 1 200px', minWidth: 0 }}>{t(runnerNotice.invalid ? 'home.runnerReconnect' : 'home.runnerNotice', { name: runnerNotice.name })}</span>
            <span className="btn btn-primary sm" style={{ flex: 'none', maxWidth: '100%' }}>{t('deck.aiKey.cta')}</span>
          </Link>
        )}
        {onboarding && syncing && (
          /* 새 기기 첫 동기화 중 — 회사가 아직 안 내려왔을 뿐이다. 같은 회사를 새로 만들지 않게 먼저 알린다(목록은 위 효과가 다시 부른다) */
          <div role="status" className="card fade-up" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 16px', marginBottom: 22, minWidth: 0 }}>
            <Spinner />
            <span style={{ fontSize: 13, flex: '1 1 200px', minWidth: 0 }}>{t('home.firstSync')}</span>
          </div>
        )}
        <div className="fade-up" style={{ marginBottom: 30 }}>
          <div className="microlabel" style={{ marginBottom: 12 }}>{t('home.boarding')}</div>
          <h1 style={{ fontSize: 26, fontWeight: 750, letterSpacing: '-0.02em', lineHeight: 1.32 }}>
            {t('home.headline1')}<br />{t('home.headline2')}
          </h1>
          <p style={{ fontSize: 14, color: 'var(--fg-2)', marginTop: 10, maxWidth: 440 }}>
            {t('home.desc')}
          </p>
        </div>

        <form onSubmit={create} className="input-bar fade-up" style={{ animationDelay: '0.06s' }}>
          <input suppressHydrationWarning
            placeholder={t('home.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={creating}
            autoFocus
            {...imeGuard}
          />
          <button className="btn btn-primary" disabled={creating || !name.trim()}>
            {creating ? <Spinner /> : <Icon name="plus" size={14} />}
            {t('home.createBtn')}
          </button>
        </form>
        {error && <p style={{ color: 'var(--danger)', marginTop: 10, fontSize: 13 }}>{error}</p>}

        {/* 시작 프리셋 — 고르면 크루 2명 + 아침 브리핑 루틴이 즉시 꾸려진다 (빈 배로도 출항 가능) */}
        <div className="fade-up" style={{ marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', animationDelay: '0.1s' }}>
          <span className="microlabel" style={{ marginRight: 2 }}>{t('home.startCrewLabel')}</span>
          <button type="button" className="chip" onClick={() => setPreset('')}
            style={{ cursor: 'pointer', ...(preset === '' ? { background: 'var(--fg)', color: 'var(--bg)', borderColor: 'var(--fg)' } : {}) }}>
            {t('home.emptyShip')}
          </button>
          {presets.map((p) => (
            <button key={p.key} type="button" className="chip" onClick={() => setPreset(p.key)} title={p.desc}
              style={{ cursor: 'pointer', ...(preset === p.key ? { background: 'var(--fg)', color: 'var(--bg)', borderColor: 'var(--fg)' } : {}) }}>
              {p.label}
            </button>
          ))}
          {preset && (
            <span style={{ fontSize: 11.5, color: 'var(--fg-2)' }}>
              {presets.find((p) => p.key === preset)?.desc}{t('home.morningBriefingIncluded')}
            </span>
          )}
        </div>

        {archivedMsg && ( // 카드가 사라져도(마지막 보관 회사를 되돌림) 남는다 — 자리는 온보딩·목록 어느 쪽이든 같다
          <p role={archivedMsg.ok ? 'status' : 'alert'} style={{ margin: '14px 0 0', fontSize: 12.5, color: archivedMsg.ok ? 'var(--fg-2)' : 'var(--danger)' }}>
            {archivedMsg.text}{archivedMsg.href && <> <Link href={archivedMsg.href} style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}>{t('settings.archived.open')}</Link></>}
          </p>
        )}
        {onboarding && archivedEntry}

        {/* 첫 화면 순서(UX-A06, 2026-10-05): 회사 이름 입력이 첫 행동이라 위로 — 러너 연결(선택)과 가져오기는 그 아래.
            종전엔 러너 카드·가져오기 카드가 먼저 나와 1280×800에서도 입력이 첫 화면 밖(y≈1077)이었다. */}
        {onboarding && (
          /* 첫 항해 — 러너 연결은 선택 단계. 회사 만들기를 막지 않고, 미연결이면 데크 배너가 이어받는다. */
          <div className="fade-up" style={{ display: 'grid', gap: 10, margin: '26px 0 0' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="chip" style={{ color: 'var(--ok)', borderColor: 'currentColor' }}>
                <span className="dot" />{t(me?.authOn ? 'onboard.step1' : 'onboard.step1Local')}
              </span>
              <span className="chip" style={runnerReady ? { color: 'var(--ok)', borderColor: 'currentColor' } : {}}>
                {runnerReady && <span className="dot" />}{t(runnerReady ? 'onboard.step2done' : 'onboard.step2')}
              </span>
              <span className="chip" style={{ color: 'var(--warn)', borderColor: 'currentColor' }}>
                {t('onboard.step3')}
              </span>
            </div>
            {!runnerReady && <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0 }}>{t('onboard.help')}</p>}
            <AiConnectionCard ws={ACCOUNT_WS} accordion />
          </div>
        )}
        {onboarding && <div style={{ marginTop: 16 }}><LocalAssetOffer key={me?.user?.id ?? 'local'} selected={importLocalAssets} onChange={setImportLocalAssets} disabled={creating} /></div>}
        <section style={{ marginTop: 42 }}>
          <div className="microlabel" style={{ marginBottom: 10 }}>{t('home.myCompanies')}</div>
          {homeListView(companies, listFailed) === 'error' ? (
            <div className="empty" role="alert" style={{ display: 'grid', gap: 10, justifyItems: 'center' }}>
              <span>{t('home.listFail')}</span>
              <button type="button" className="btn sm" onClick={() => setListTry((n) => n + 1)}>{t('common.retry')}</button>
            </div>
          ) : companies === null ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <Skeleton h={70} style={{ borderRadius: 16 }} />
              <Skeleton h={70} style={{ borderRadius: 16 }} />
            </div>
          ) : companies.length === 0 ? (
            <div className="empty">{t('home.noCompanies')}</div>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              {companies.map((c, i) => (
                <a
                  key={c.id}
                  href={`/c/${c.id}`}
                  className="card card-i fade-up"
                  style={{ padding: '15px 18px', display: 'flex', alignItems: 'center', gap: 13, animationDelay: `${0.04 * i}s` }}
                >
                  <Avatar name={c.name} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{c.name}</div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)', marginTop: 1 }}>{timeAgo(c.created, lang)}{t('home.createdSuffix')}</div>
                  </div>
                  <span className="chip">{t('nav.crewCount', { n: c.crew })}</span>
                  <span className="chip">{t('home.memoryCount', { n: c.memories })}</span>
                  <span style={{ color: 'var(--fg-3)', display: 'inline-flex' }}><Icon name="arrow" size={15} /></span>
                </a>
              ))}
            </div>
          )}
          {!onboarding && archivedEntry}
        </section>

        {/* M-1 페어링 — 다른 기기의 회사를 연결 코드로 가져온다 (회사가 이미 있어도 추가 연결 가능) */}
        <section style={{ marginTop: 34 }}>
          {authOn ? (
            <p className="microlabel">{t('home.pair.loginMode')}</p>
          ) : (
            <>
              <div className="microlabel" style={{ marginBottom: 8 }}>{t('home.pair.title')}</div>
              <p style={{ fontSize: 12.5, color: 'var(--fg-2)', marginBottom: 10 }}>{t('home.pair.desc')}</p>
              {pairState === 'waiting' ? (
                <p style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}><Spinner size={13} />{t('home.pair.waiting')}</p>
              ) : pairState === 'done' ? (
                <p style={{ fontSize: 13, color: 'var(--fg-2)' }}>{t('home.pair.done')}</p>
              ) : (
                <form onSubmit={pair} className="input-bar">
                  <input suppressHydrationWarning className="mono" style={{ fontSize: 12 }}
                    placeholder={t('home.pair.placeholder')}
                    value={pairCode} onChange={(e) => setPairCode(e.target.value)} {...imeGuard} />
                  <button className="btn" disabled={!pairCode.trim()}>{t('home.pair.btn')}</button>
                </form>
              )}
              {pairError && <p style={{ color: 'var(--danger)', marginTop: 8, fontSize: 12.5 }}>{pairError}</p>}
            </>
          )}
        </section>

        <footer className="microlabel" style={{ marginTop: 70 }}>
          {t('home.footer')}
        </footer>
      </main>
    </div>
  );
}
