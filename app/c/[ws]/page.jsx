'use client';
// 데크 — 아르고호 계기판. 좌: 본 계기(메트릭·영입·기억·차트), 우: 보조 계기 레일(기억 그래프·명판·토큰).
import { use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Avatar, Icon, Orb, Bars, Dial, Num, Spinner, Skeleton, useScrollLock, InputModal, api, imeGuard, timeAgo, tsFromRel } from '../../ui';
import { Graph2D } from './graph2d'; // 데크 별자리도 기억 페이지와 같은 2D 그래프(유건 지시 2026-08-21: 옛 3D 잔존 지적)
import { keepSide } from './split.mjs'; // 주 화면 이동은 현재 ?side=(옆에 열기 패널)를 유지 — 생 router.push는 패널을 닫는다
import { subscribeSearch } from './search-bus.mjs'; // 상단 검색 받기(UL10)
import { anyRunnerUsable, runnerNeedsReconnect, usableRunnerNames, onlyHiddenConnected } from '../../runner-connect';
import { runnersAuthLost, runnerAuthRenewedAt } from '../../runner-usable.mjs'; // 다른 러너는 되지만 한 러너의 로그인이 만료된 경우(데크 배너)
import { useLang } from '../../i18n';
import { failureReason } from '../../lib/error-text.mjs'; // 실패 이유 — 빈 이유·브라우저 원문 없이(UL5)
import { approvalExpandDefault, approvalOwnerMayDecide } from '../../lib/approval-display.mjs';
import styles from './deck.module.css';
import { Board, AddWidget, useDeckBoard } from './board.jsx'; // 데크 위젯 보드(에이미 보드, 2026-12-08)
import { installDeckMock } from './deck-mock.mjs'; // 시안용 ?mock=1(개발 서버 전용)
import { UsageWidget, TasksWidget, RoutinesWidget, MemoryWidget, RecentActivity, TodoWidget, QueueWidget } from './deck-widgets.jsx';
import { SleepButton, AwaySummary, ApprovalQueue, Suggestions } from './deck-side.jsx';
import { useTheme } from '../../theme';
import { tidy as tidyRows } from './board-layout.mjs';
import { gistLabel } from '../../lib/gist-display.mjs'; // 메신저 머리말을 뗀 요약(UX-A08)
import { nameplateOwner } from '../../lib/nameplate-owner.mjs'; // 명패 사용자 줄 — 기본값 'captain'을 그대로 보이지 않는다(M10)
import { linkedPercent, learnedThisWeek } from '../../../src/deck-metrics.mjs'; // 데크 지표 셈법 — 에이전트 상태 도구(argo_status)가 같은 함수로 같은 숫자를 낸다

export default function Deck({ params }) {
  const { ws } = use(params);
  installDeckMock(ws); // 개발 서버 + ?mock=1일 때만(운영 빌드에서는 아무것도 안 한다)
  const { t, lang } = useLang();
  const HIRE_STAGES = [t('deck.hireStage1'), t('deck.hireStage2'), t('deck.hireStage3')];
  const router = useRouter();
  const [data, setData] = useState(null);
  const [docs, setDocs] = useState(null);
  const [prompt, setPrompt] = useState('');
  const [hireName, setHireName] = useState('');
  const [hireTeam, setHireTeam] = useState('');
  const [hireOpts, setHireOpts] = useState(false);
  const [hiring, setHiring] = useState(false);
  const [stage, setStage] = useState(0);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(false); // 배치 편집(에이미 보드)
  const { theme } = useTheme();
  const glass = String(theme).startsWith('aimee'); // 글래스(에이미 룩) 테마 — 생산성에 안 닿는 카드는 뺀다(유건 2026-12-08)
  const board = useDeckBoard(ws);
  const hireRef = useRef(null); // 사이드바 '크루 추가'가 포커스+깜빡 대상으로 삼는 입력창



  function load() {
    api(`/api/companies/${ws}`).then(setData).catch((e) => setError(String(e.message)));
    api(`/api/companies/${ws}/vault`).then((d) => setDocs(d.docs)).catch(() => setDocs([]));
  }
  useEffect(load, [ws]);

  useEffect(() => {
    const unsubscribe = subscribeSearch(window, setQ);
    window.addEventListener('argo:refresh', load);
    return () => {
      unsubscribe();
      window.removeEventListener('argo:refresh', load);
    };
  }, [ws]);

  useEffect(() => {
    if (!hiring) return;
    const t = setInterval(() => setStage((s) => Math.min(s + 1, HIRE_STAGES.length - 1)), 9000);
    return () => clearInterval(t);
  }, [hiring]);

  // 사이드바 '크루 추가' → 이 입력창으로 스크롤·포커스 + 하이라이트 깜빡 (새로고침 대신).
  // 같은 페이지는 argo:hire 이벤트로, 다른 페이지에서 넘어온 경우는 sessionStorage 플래그로.
  useEffect(() => {
    const focusHire = () => {
      const el = hireRef.current;
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.querySelector('input')?.focus();
      el.classList.remove('blink-focus');
      void el.offsetWidth; // 리플로우로 애니메이션 재시작
      el.classList.add('blink-focus');
      clearTimeout(blinkT);
      blinkT = setTimeout(() => el.classList.remove('blink-focus'), 1600);
    };
    let pending, blinkT;
    try {
      if (sessionStorage.getItem('argo:hire')) { sessionStorage.removeItem('argo:hire'); pending = setTimeout(focusHire, 140); }
    } catch { /* 프라이빗 모드 */ }
    const onHire = () => { try { sessionStorage.removeItem('argo:hire'); } catch { /* noop */ } focusHire(); };
    window.addEventListener('argo:hire', onHire);
    return () => { window.removeEventListener('argo:hire', onHire); clearTimeout(pending); clearTimeout(blinkT); };
  }, []);

  async function hire(e) {
    e.preventDefault();
    if (!prompt.trim() || hiring) return;
    setHiring(true); setStage(0); setError('');
    try {
      await api(`/api/companies/${ws}/agents`, { prompt, name: hireName, team: hireTeam });
      setPrompt(''); setHireName(''); setHireOpts(false);
      load();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (err) {
      setError(String(err.message));
    } finally {
      setHiring(false);
    }
  }

  const stats = data?.stats;
  const agents = (data?.agents ?? []).filter(
    (a) => !q || `${a.name} ${a.role} ${a.expertise.join(' ')}`.toLowerCase().includes(q)
  );
  const memories = (data?.memories ?? []).filter((m) => !q || m.title.toLowerCase().includes(q));
  const lastTs = data?.memories?.[0] ? (tsFromRel(data.memories[0].rel) ?? data.memories[0].mtime) : null;
  // 연결된 기억 비율 — 셈법 설명은 src/deck-metrics.mjs linkedPercent(에이전트 상태 도구와 같은 함수)
  const linkedPct = linkedPercent(stats);

  // 위젯 — 지금 데크의 블록을 그대로 하나씩 감싼다(마크업 변경 없음). 배치·끌기·크기 조절은 board.jsx(에이미 보드).
  const metricSkel = <Skeleton h={150} style={{ borderRadius: 18 }} />;
  const agentsAll = data?.agents ?? [];
  const widgets = {
    usage: { title: t('home.usage'), render: () => <UsageWidget ws={ws} limits={data?.limits} usage={data?.usage} notice={glass ? <AiKeyBanner ws={ws} agents={agentsAll} inline /> : null} /> },
    tasks: { title: t('home.tasks'), render: () => <TasksWidget ws={ws} agents={agentsAll} /> },
    routines: { title: t('home.routines'), render: () => <RoutinesWidget ws={ws} agents={agentsAll} /> },
    todos: { title: t('home.todo'), render: () => <TodoWidget ws={ws} /> }, // 유건 2026-12-08 「모듈에 '대기 작업', '할 일' 추가」
    queue: { title: t('home.queue'), render: () => <QueueWidget ws={ws} agents={agentsAll} /> },
    memory: { title: t('deck.memory'), render: () => (glass ? <MemoryWidget ws={ws} count={data?.memoryCount} learned={learnedThisWeek(docs)} memories={memories} /> : stats ? (
                <div className="metric card invert fade-up">
                  <div className="metric-top">
                    <span className="microlabel">{t('deck.memory')}</span>
                    <span className="chip">{t('deck.todayPlus', { n: stats.today })}</span>
                  </div>
                  <Num value={data.memoryCount} unit={t('common.count')} size={40} />
                  <div className="metric-sub">{t('deck.notesJournal', { notes: stats.notes, conv: stats.conversations })}</div>
                  <div className="metric-sub2">
                    {(() => { // 복리 신호 — 쓸수록 회사가 배우고 있다는 걸 보여준다
                      const learned = learnedThisWeek(docs);
                      return learned > 0 ? t('deck.learnedTopics', { n: learned }) : (lastTs ? t('deck.lastRecorded', { t: timeAgo(lastTs, lang) }) : t('deck.noRecordYet'));
                    })()}
                  </div>
                </div>
    ) : metricSkel) },
    crew: { title: t('deck.crew'), render: () => (stats ? (
                <div className="metric card fade-up" style={{ animationDelay: '0.04s' }}>
                  <div className="metric-top">
                    <span className="microlabel">{t('deck.crew')}</span>
                    <span className="chip"><span className="dot" />{t('deck.standby')}</span>
                  </div>
                  <Num value={data.agents.length} unit={t('common.people')} />
                  <div className="metric-sub">{t('deck.allStandby')}</div>
                  <div className="metric-sub2">{t('deck.hireByPrompt')}</div>
                </div>
    ) : metricSkel) },
    links: { title: t('deck.linkDensity'), render: () => (stats ? (
                <div className="metric card fade-up" style={{ animationDelay: '0.08s', alignItems: 'center' }}>
                  <div className="metric-top" style={{ width: '100%' }}>
                    <span className="microlabel">{t('deck.linkDensity')}</span>
                    <span className="chip">{t('deck.linksPair', { n: stats.links })}</span>
                  </div>
                  <Dial value={linkedPct} label={t('deck.linked')} />
                </div>
    ) : metricSkel) },
    mix: { title: t('deck.composition'), render: () => (stats ? (
                <div className="metric card fade-up" style={{ animationDelay: '0.12s' }}>
                  <div className="metric-top">
                    <span className="microlabel">{t('deck.composition')}</span>
                    <span className="chip">{t('deck.vault')}</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, marginTop: 6 }}>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 5 }}>
                        <span style={{ fontWeight: 600 }}>{t('deck.conversations')}</span>
                        <span className="mono" style={{ color: 'var(--fg-2)' }}>{stats.conversations}</span>
                      </div>
                      <div className="meter"><div className="meter-track"><div className="meter-fill" style={{ width: `${data.memoryCount ? (stats.conversations / data.memoryCount) * 100 : 0}%` }} /></div></div>
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 5 }}>
                        <span style={{ fontWeight: 600 }}>{t('deck.notes')}</span>
                        <span className="mono" style={{ color: 'var(--fg-2)' }}>{stats.notes}</span>
                      </div>
                      <div className="meter"><div className="meter-track"><div className="meter-fill" style={{ width: `${data.memoryCount ? (stats.notes / data.memoryCount) * 100 : 0}%` }} /></div></div>
                    </div>
                  </div>
                </div>
    ) : metricSkel) },
    recent: { title: t('deck.recentMemory'), render: () => (
          <div className={`card ${styles.memoryCard}`} style={{ overflow: 'hidden' }}>
            <div className="card-head">
              <span className="card-title"><Icon name="doc" size={14} />{t('deck.recentMemory')}</span>
              <span className="rule" />
              <Link href={`/c/${ws}/vault`} className="btn sm">{t('deck.allMemory')}</Link>
            </div>
            {data === null ? (
              <div style={{ padding: '0 18px 18px' }}><Skeleton h={90} /></div>
            ) : memories.length === 0 ? (
              <p style={{ padding: '2px 20px 18px', color: 'var(--fg-2)', fontSize: 13 }}>
                {q ? t('deck.noMemoryMatch') : t('deck.noMemoryYet')}
              </p>
            ) : (
              <table role="table" className={`table ${styles.memoryTable}`}>
                <thead role="rowgroup">
                  <tr role="row"><th role="columnheader">{t('deck.colTitle')}</th><th role="columnheader" style={{ width: 100 }}>{t('deck.colType')}</th><th role="columnheader" style={{ width: 76 }}>{t('deck.colLinks')}</th><th role="columnheader" style={{ width: 92 }}>{t('deck.colTime')}</th></tr>
                </thead>
                <tbody role="rowgroup">
                  {memories.map((m) => (
                    <tr role="row" key={m.rel} onClick={() => router.push(keepSide(`/c/${ws}/vault?doc=${encodeURIComponent(m.rel)}`, window.location.search))}>
                      <td role="cell" className={styles.memoryTitle} style={{ fontWeight: 600, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{m.title}</td>
                      <td role="cell" data-label={t('deck.colType')}><span className="pill"><span className="dot" />{m.dir === 'notes' ? t('deck.typeNote') : t('deck.typeConversation')}</span></td>
                      <td role="cell" data-label={t('deck.colLinks')} className="mono" style={{ fontSize: 12 }}>{m.deg > 0 ? m.deg : '—'}</td>{/* 해석 후 차수 — 다이얼·그래프와 같은 셈법(깨진·자기 링크는 0) */}
                      <td role="cell" data-label={t('deck.colTime')} className="mono" style={{ color: 'var(--fg-3)', fontSize: 11.5 }}>{timeAgo(tsFromRel(m.rel) ?? m.mtime, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
    ) },
    daily: { title: t('deck.dailyMemory'), render: () => (
          <div className="card">
            <div className="card-head" style={{ alignItems: 'flex-start' }}>
              <div>
                <span className="card-title">{t('deck.dailyMemory')}</span>
                <div className="microlabel" style={{ marginTop: 3 }}>{t('deck.last14days')}</div>
              </div>
              {stats && (
                <div style={{ display: 'flex', gap: 24, textAlign: 'right' }}>
                  <div>
                    <div className="microlabel">{t('deck.total')}</div>
                    <div className="num" style={{ fontSize: 19 }}>{data.memoryCount}</div>
                  </div>
                  <div>
                    <div className="microlabel">{t('deck.links')}</div>
                    <div className="num" style={{ fontSize: 19 }}>{stats.links}</div>
                  </div>
                </div>
              )}
            </div>
            <div style={{ padding: '6px 20px 16px' }}>
              {stats ? <Bars data={stats.daily} /> : <Skeleton h={100} />}
            </div>
          </div>
    ) },
    graph: { title: t('deck.constellation'), render: () => (
          <div className="card" style={{ padding: '15px 18px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="card-title">{t('deck.constellation')}</span>
              {/* 크게 보기 = 기억 페이지의 그래프 탭(같은 렌더러·같은 인터랙션) — 별도 모달 유지 안 함 */}
              <button className="chip" onClick={() => router.push(keepSide(`/c/${ws}/vault`, window.location.search))} style={{ cursor: 'pointer' }}>{t('deck.viewLarge')}</button>
            </div>
            {docs === null || data === null ? (
              <Skeleton h={200} style={{ margin: '8px 0' }} />
            ) : (
              <div style={{ height: 220, margin: '4px -6px 0' }}>
                <Graph2D docs={docs} agents={data.agents} compact onSelectDoc={(rel) => router.push(keepSide(`/c/${ws}/vault?doc=${encodeURIComponent(rel)}`, window.location.search))} />
              </div>
            )}
            <p className="microlabel" style={{ textAlign: 'center', padding: '2px 0 6px' }}>
              {docs && data
                ? t('deck.nodesMemories', { nodes: 1 + new Set(data.agents.map((a) => a.team).filter(Boolean)).size + data.agents.length + docs.length, mem: docs.length })
                : ''}
            </p>
          </div>
    ) },
    nameplate: { title: t('deck.nameplateTitle'), render: () => <Nameplate company={data?.company} userName={data?.userName} memoryCount={data?.memoryCount} links={stats?.links} crew={data?.agents?.length} /> },
    tokens: { title: t('deck.token'), render: () => <TokenPanel usage={data?.usage} /> },
  };

  // 글래스 테마 위젯 목록 — 사장님이 할 행동으로 이어지는 것만(유건 2026-12-08 「실질적으로 생산성에 도움 안되는 것들은 이 테마에서 제외하자」).
  // 뺀 것: 명패(내부 키 노출)·토큰(사용량과 겹침)·에이전트 수(에이전트 위젯과 겹침)·기억 연결·구성·일별 기억·별자리(기억 화면에 있음).
  // 다른 테마는 종전 카드를 그대로 고를 수 있다.
  const GLASS_ONLY = ['usage', 'tasks', 'routines', 'memory', 'todos', 'queue']; // 에이전트·쪽지함은 뺐다(유건 2026-12-08 표 1)
  const shownWidgets = glass ? Object.fromEntries(Object.entries(widgets).filter(([id]) => GLASS_ONLY.includes(id))) : widgets;
  const boardRows = glass ? tidyRows(board.rows.map((r) => r.map((c) => ({ ...c, items: c.items.filter((i) => GLASS_ONLY.includes(i.id)) })).filter((c) => c.items.length))) : board.rows;
  const hour = new Date().getHours();
  const greet = t(hour < 5 ? 'home.greetNight' : hour < 12 ? 'home.greetMorning' : hour < 18 ? 'home.greetAfternoon' : 'home.greetEvening');

  return (
    <div className="deck-page deck-home">
      {/* ── 가운데 열: 인사말 · 위젯 보드 · 아래 큰 입력(에이미 홈과 같은 자리) ── */}
      <div className="deck-main">
        <div className="deck-head">
          <h1 className="deck-title">{greet}</h1>
          <span className="deck-date">{new Date().toLocaleDateString(lang === 'en' ? 'en-US' : 'ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })}</span>
          <span style={{ flex: 1 }} />
          <button type="button" className={`deck-tool${editing ? ' on' : ''}`} aria-pressed={editing} aria-label={t('board.edit')} data-tip={editing ? t('board.editDone') : t('board.edit')} onClick={() => setEditing((v) => !v)}>
            {editing ? t('board.doneShort') : t('board.editShort')}
          </button>
          <AddWidget rows={boardRows} commit={board.commit} widgets={shownWidgets} onReset={board.reset} />
          {glass && <SleepButton ws={ws} />}{/* 에이미 「잠자기」(표 2 B-4) */}
        </div>

        {!glass && <AiKeyBanner ws={ws} agents={data?.agents ?? []} />}{/* 글래스는 「오늘 사용량」 안에서 말한다(띠 배너 대신 주인 위젯, 규칙 7-9) */}
          {/* 검색 결과 — 데크엔 크루 목록이 없어 맞는 크루가 있어도 아무것도 안 보였다(UX-A03). 맞는 크루를 바로 열 수 있게.
              맨 위에 둔다(UL8): 지표 4장·크루 영입 아래(1100×700에서 top 523)에 있으면 입력해도 첫 화면에 아무 반응이 안 보였다. 링크는 keepSide를 지나 옆 패널이 닫히지 않는다 */}
          {data && q && agents.length === 0 && (
            <p role="status" className="card fade-up" style={{ margin: 0, padding: '12px 14px', color: 'var(--fg-2)', fontSize: 13 }}>{t('deck.noCrewMatch')}</p>
          )}
          {data && q && agents.length > 0 && (
            <div className="card fade-up" role="region" aria-label={t('deck.searchCrew', { n: agents.length })} style={{ padding: '12px 14px', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 6 }}>
              <span className="microlabel">{t('deck.searchCrew', { n: agents.length })}</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {agents.slice(0, 12).map((a) => {
                  const href = `/c/${ws}/crew/${a.slug}`;
                  return (
                    <Link key={a.slug} href={href} className="chip" style={{ textDecoration: 'none', textTransform: 'none', gap: 6 }}
                      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); router.push(keepSide(href, window.location.search)); }}>
                      <Avatar name={a.name} sm />{a.name}{a.role ? ` · ${a.role}` : ''}
                    </Link>
                  );
                })}
              </div>
            </div>
          )}
        <Board rows={boardRows} commit={board.commit} widgets={shownWidgets} editing={editing} />

        {/* 큰 입력 — 에이전트 영입(데크의 일 시작점). 에이미의 「Ask Aimee —」 자리 */}
        <div className="deck-ask">
          <form ref={hireRef} onSubmit={hire} className={`input-bar ${styles.hireForm}`}>
            <span className={styles.hireIcon}><Orb size={56} index={4} className="ask-orb" /></span>{/* 검정 페이드 원(유건 2026-12-08 「Ask Argo 앞에 넣어보고」) */}
            <input suppressHydrationWarning
              placeholder={t('home.askPlaceholder')}
              aria-label={t('deck.hirePlaceholder')}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={hiring}
              {...imeGuard}
            />
            <button className="btn btn-primary" disabled={hiring || !prompt.trim()}>
              {hiring ? <Spinner /> : <Icon name="plus" size={14} />}
              {t('deck.hireBtn')}
            </button>
          </form>
          {/* 아래 한 줄은 늘 같은 높이(30px) — 글을 쓰기 시작해도 줄이 사라지지 않아 입력이 바닥으로 밀리지 않는다(유건 2026-12-08
              「글 쓰면 아래 예시 없어지면서 바닥으로 내려가는 인터페이스 별로」). 비었을 때 = 예시, 쓰는 중 = 이름·팀(숨은 「옵션」 대신 그 자리에서 보인다
              — 「옵션이 이름이랑 팀 설정인데 숨어 있어서 좀 햇갈릴 수 있겠어」), 영입 중 = 진행 단계. */}
          <div className="ask-sub">
            {hiring ? (
              <span className="ask-sub-label">{t('deck.hiringStage', { stage: HIRE_STAGES[stage] })}</span>
            ) : !prompt.trim() ? (
              <>
                <span className="ask-sub-label">{t('deck.hireExamples')}</span>
                {[t('deck.hireEx1'), t('deck.hireEx2'), t('deck.hireEx3')].map((ex) => (
                  <button key={ex} type="button" className="chip" style={{ cursor: 'pointer' }}
                    onClick={() => { setPrompt(ex); hireRef.current?.querySelector('input')?.focus(); }}>
                    {ex}
                  </button>
                ))}
              </>
            ) : (
              <>
                <label className="ask-field"><span>{t('home.askName')}</span>
                  <input suppressHydrationWarning placeholder={t('home.askNameHint')} value={hireName} onChange={(e) => setHireName(e.target.value)} {...imeGuard} />
                </label>
                <TeamField value={hireTeam} onChange={setHireTeam} teams={[...new Set((data?.agents ?? []).map((a) => a.team).filter(Boolean))]} />
              </>
            )}
          </div>
          {error && <p style={{ fontSize: 13, color: 'var(--danger)', padding: '0 4px', margin: 0 }}>{error}</p>}
        </div>
      </div>

      {/* ── 오른쪽 열: 회사 · 결재 대기 · 아침 조회 · 최근 활동(에이미 홈 오른쪽 열과 같은 순서) ── */}
      <aside className="deck-insight" aria-label={t('home.insight')}>
        <div className="insight-head">
          <Orb size={44} index={1} className="insight-orb orb-ink" />{/* 검정 페이드 원(유건 2026-12-08 「우측 패널 Lean Studio 앞에도 똑같이」) */}
          <span className="wrow-main"><span className="insight-name">{data?.company?.name ?? ''}</span>
            <span className="wrow-sub">{data ? t('home.crewSummary', { n: agentsAll.length }) : <Skeleton h={10} w={120} />}</span></span>
        </div>
        {glass ? (<>
          {/* 3판(유건 2026-12-08 표 1·2): 자리 비운 사이(잠자기와 한 묶음) · 결재 대기(그 자리에서 처리) · 제안. 아침 조회·최근 활동은 이 둘로 바꿨다 */}
          <AwaySummary ws={ws} />
          <ApprovalQueue ws={ws} agents={agentsAll} />
          <Suggestions ws={ws} agents={agentsAll} />
        </>) : (<>
        <section className="insight-sec">
          <h2 className="insight-title"><Icon name="check" size={15} />{t('deck.approvalsTitle')}</h2>
          <ApprovalsCard ws={ws} agents={agentsAll} />
          <p className="insight-empty only-when-alone">{t('home.approvalsEmpty')}</p>
        </section>
        <section className="insight-sec brief">
          <h2 className="insight-title"><Icon name="clock" size={15} />{t('home.briefTitle')}</h2>
          <MorningBrief ws={ws} agents={agentsAll} />
        </section>
        <section className="insight-sec">
          <h2 className="insight-title"><Icon name="pulse" size={15} />{t('home.activity')}</h2>
          <RecentActivity ws={ws} agents={agentsAll} />
        </section>
        </>)}
      </aside>
    </div>
  );
}

/** 팀 칸 — 브라우저 기본 드롭다운(datalist) 대신 테마 메뉴(유건 2026-12-08 「드롭박스 스타일이나 화살표 스타일…신경 써」).
    직접 써도 되고, 있는 팀을 고를 수도 있다. 메뉴는 입력 위로 뜬다(입력이 화면 바닥에 있어서). */
function TeamField({ value, onChange, teams }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', away); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [open]);
  const shown = teams.filter((tm) => !value || tm.toLowerCase().includes(value.toLowerCase()));
  return (
    <div className="ask-field team" ref={box}>
      <span>{t('home.askTeam')}</span>
      <input suppressHydrationWarning placeholder={t('home.askTeamHint')} value={value} onFocus={() => setOpen(true)}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }} {...imeGuard} aria-expanded={open} aria-haspopup="listbox" />
      {teams.length > 0 && (
        <button type="button" className="ask-field-chev" aria-label={t('home.askTeam')} onClick={() => setOpen((v) => !v)}>
          <span style={{ display: 'inline-flex', transition: 'transform 0.16s', transform: open ? 'rotate(180deg)' : 'none' }}><Icon name="chevron" size={13} strokeWidth={2} /></span>
        </button>
      )}
      {open && shown.length > 0 && (
        <span className="board-menu ask-menu" role="listbox">
          {shown.map((tm) => (
            <button key={tm} type="button" role="option" aria-selected={tm === value} className="board-menu-item" onClick={() => { onChange(tm); setOpen(false); }}>
              {tm === value ? <Icon name="check" size={14} /> : <span style={{ width: 14 }} />}{tm}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

/** AI 러너 배너 — 쓸 수 있는 러너가 하나도 없으면(첫 실행·재로그인·연결 끊김) 데크 상단에 안내.
    Claude만 보던 옛 판정은 Codex 등 다른 러너 연결자에게 오경보를 냈다(실사용 신고) — 러너 전체 판정으로 교체.
    클릭 시 설정의 러너 연결 섹션으로 직행(?ai=1 딥링크), 연결 직후 argo:refresh로 자동 소거. */
function AiKeyBanner({ ws, agents = [], inline = false }) {
  const { t, lang } = useLang();
  // 외부 에이전트(카드 runner: http)만 있는 회사 — "연결된 AI가 없다"는 반쪽 사실이라 에이전트 이름·인원으로 갈라 말한다(유건 2026-09-08)
  const router = useRouter();
  const [state, setState] = useState(null); // null(양호·로딩) | 'missing' | 'invalid'(끊김 — 재연결) | 'authLost'(다른 러너는 되지만 한 러너의 로그인 만료)
  const [lostNames, setLostNames] = useState(''); // authLost일 때 만료된 러너 이름(Claude 등)
  useEffect(() => {
    let alive = true;
    const check = () => api(`/api/companies/${ws}/keys`).then((k) => {
      if (!alive) return;
      if (anyRunnerUsable(k.runners)) {
        // 쓸 수 있는 러너가 있어도, 연결해 둔 러너의 최근 턴이 로그인 만료로 실패했으면 말한다(2026-10-13 사례 — 다른 러너가 대신 답해 이 배너가 뜨지 않았다).
        // 활동 조회 1건(로컬 파일, DB 아님) — 데크를 열 때·argo:refresh 때만(폴 없음).
        return api(`/api/companies/${ws}/activity`).then((d) => {
          if (!alive) return;
          const renewed = Object.fromEntries(Object.entries(k.runners ?? {}).map(([id, r]) => [id, runnerAuthRenewedAt(r)])); // 다시 로그인한 시각 — 그 전 만료 기록은 무시(#980 LOW-2)
          const lost = runnersAuthLost(d.events, renewed).filter((id) => k.runners?.[id]?.company?.connected || k.runners?.[id]?.hostAuthed);
          setLostNames(lost.map((id) => k.runners?.[id]?.name || id).join(', '));
          setState(lost.length ? 'authLost' : null);
        });
      }
      // 연결된 것이 숨김 러너(gemini)뿐 — "하나도 연결 안 됨"은 사실과 달라(재검수 MEDIUM-5) 제공 종료 안내로 갈라 보인다
      else setState(onlyHiddenConnected(k.runners) ? 'retired' : runnerNeedsReconnect(k.runners) ? 'invalid' : 'missing');
    }).catch(() => { /* 상태 확인 실패 — 오경보 대신 침묵 */ });
    check();
    window.addEventListener('argo:refresh', check);
    return () => { alive = false; window.removeEventListener('argo:refresh', check); };
  }, [ws]);
  if (!state) return null;
  const msg = state === 'authLost' ? t('deck.runner.authLost', { names: lostNames }) : t(state === 'retired' ? 'deck.runner.retired' : state === 'invalid' ? 'deck.runner.reconnect' : 'deck.runner.banner');
  const go = () => router.push(keepSide(`/c/${ws}/settings?ai=1`, window.location.search));
  // 위젯 안 짧은 안내(글래스 「오늘 사용량」) — 같은 판정·같은 문구, 카드 테두리 없이
  if (inline) return (
    <div className="wnotice" role="status"><p>{msg}</p><button type="button" className="btn btn-primary sm" onClick={go}>{t('deck.aiKey.cta')}</button></div>
  );
  // 테두리·아이콘 = 테마 액센트 — 경고색 고정 링이 테마와 무관하게 튀던 것 교정(유건 지시 2026-07-19)
  return (
    <div className="card fade-up runner-banner" style={{ padding: '13px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderColor: 'var(--accent)' }}>
      <span style={{ color: 'var(--accent)', display: 'inline-flex' }}><Icon name="bolt" size={15} /></span>
      <span style={{ fontSize: 13, flex: '1 1 200px', minWidth: 0 }}>{state === 'authLost' ? t('deck.runner.authLost', { names: lostNames }) : t(state === 'retired' ? 'deck.runner.retired' : state === 'invalid' ? 'deck.runner.reconnect' : 'deck.runner.banner')}</span>
      <button className="btn btn-primary sm" style={{ flex: 'none' }} onClick={() => router.push(keepSide(`/c/${ws}/settings?ai=1`, window.location.search))}>
        {t('deck.aiKey.cta')}
      </button>
    </div>
  );
}

/** 결재함 — 크루가 올린 대기 결재. 승인/거절 즉시 반영, 실행 결과는 해당 크루 대화에 쌓인다. */
function ApprovalsCard({ ws, agents }) {
  const { t } = useLang();
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState('');
  const [failMsg, setFailMsg] = useState(''); // 승인·거절 실패 안내(F8: 실패해도 아무 말이 없었다)

  function load() {
    api(`/api/companies/${ws}/approvals`).then((d) => setItems(d.approvals)).catch(() => setItems([]));
  }
  useEffect(load, [ws]);
  useEffect(() => {
    window.addEventListener('argo:refresh', load);
    const t = setInterval(load, 20000); // 크루 턴 중에 올라오는 결재를 놓치지 않게 저속 폴
    return () => { window.removeEventListener('argo:refresh', load); clearInterval(t); };
  }, [ws]);

  const pending = (items ?? []).filter((a) => a.status === 'pending');
  if (!pending.length) return null;
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;

  async function resolve(id, approve) {
    setBusy(id); setFailMsg('');
    try {
      await api(`/api/companies/${ws}/approvals`, { id, approve });
    } catch (e) {
      // 실패 안내 + 다시 읽기 — 이미 다른 창구에서 처리됐으면 목록에서 빠지고, 아니면 버튼이 그대로 남아 다시 누를 수 있다
      setFailMsg(t('deck.approvalFail', { msg: failureReason(e, t) }));
    } finally {
      setBusy('');
      load();
    }
  }

  return (
    <div className="card fade-up" style={{ padding: '16px 18px' }}>
      <div className="card-head">
        <span className="microlabel">{t('deck.approvalsTitle')}</span>
        <span className="rule" />
        <span className="chip"><span className="dot" />{t('deck.pending', { n: pending.length })}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10, marginTop: 12 }}>
        {pending.map((a) => (
          <div key={a.id} className="row" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Avatar name={nameOf(a.slug)} size={26} />
            <Link href={`/c/${ws}/crew/${a.slug}`} title={t('deck.approvalOpen')}
              style={{ flex: 1, minWidth: 0, color: 'inherit', textDecoration: 'none' }}>
              {/* 쉬운 문장화 — 크루가 목적·할 일·필요한 것을 채웠으면 할 일을 머리글로, 목적을 부제로(폴백: 원래 action/reason).
                  분리 검수 H-1: plain이 있어도 실제 실행될 명령이 안 보이면 안 된다 — plain.task 아래에 action을 항상 흐린 작은 글씨로. */}
              <div style={{ fontSize: 12.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                {a.plain?.task || a.action}
              </div>
              {a.plain?.task && <div style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--fg-3)', marginTop: 1 }}>{a.action}</div>}
              <div style={{ fontSize: 11.5, color: 'var(--fg-2)', marginTop: 2 }}>
                {nameOf(a.slug)}{a.from ? ` (${t('deck.approvalFrom', { name: nameOf(a.from) })})` : ''}
                {a.plain?.purpose ? ` · ${a.plain.purpose}` : (a.reason ? ` · ${a.reason}` : '')}
              </div>
            </Link>
            {/* 고위험 표지는 제목 글자 뒤가 아니라 버튼 바로 왼쪽 고정 칸 — 제목이 두 줄로 넘으면 표지가 버튼보다 위로 떠
                열이 어긋났다(제보 2026-09-27 "결재함에 버튼 열 왜 안 맞아"). */}
            {approvalExpandDefault(a) && <span className="chip danger" style={{ flex: 'none' }}>{t('chat.approval.highBadge')}</span>}
            {busy === a.id ? <Spinner /> : !approvalOwnerMayDecide(a) ? (
              // 조직 관리자가 정하는 고위험 결재 — 여기서 누르면 서버가 항상 거절한다(F8). 버튼 대신 누가 정하는지를 알린다
              <span className="chip" title={t('deck.approvalAdminOnlyHint')} style={{ flex: 'none', textTransform: 'none' }}>{t('deck.approvalAdminOnly')}</span>
            ) : (
              <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                <button className="btn sm btn-primary" disabled={!!busy} onClick={() => resolve(a.id, true)}>{t('deck.approve')}</button>
                <button className="btn sm" disabled={!!busy} onClick={() => resolve(a.id, false)}>{t('deck.reject')}</button>
              </div>
            )}
          </div>
        ))}
      </div>
      {failMsg && <p role="alert" style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--danger)' }}>{failMsg}</p>}
    </div>
  );
}



const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k` : String(n));

/** 토큰 계기 — 입력/출력·캐시 적중률·턴당 비용.
    팩트: 에이전트 작업은 입력(맥락)≫출력이 정상. 효율 = ①캐시 적중률(캐시 읽기는 정가의 ~1/10) ②턴당 비용. */
/** 아침 조회 — 출근하면 책상 위 보고서. 최근 16시간의 일과 결재 대기를 한 장으로(모델 호출 없음). */
function MorningBrief({ ws, agents }) {
  const { t, lang } = useLang();
  const [ev, setEv] = useState(null);
  const [pending, setPending] = useState(0);
  const [mailDead, setMailDead] = useState(0); // 배달 실패한 쪽지 — 있을 때만 쪽지함으로 잇는 단추(레일·기본 위젯에서 쪽지함을 뺀 대신, 유건 2026-12-08)
  useEffect(() => {
    api(`/api/companies/${ws}/mail`).then((d) => setMailDead(d.dead?.length ?? 0)).catch(() => {});
    api(`/api/companies/${ws}/activity`).then((d) => setEv(d.events ?? [])).catch(() => setEv([]));
    api(`/api/companies/${ws}/approvals`).then((d) => setPending((d.approvals ?? []).filter((a) => (a.status ?? 'pending') === 'pending').length)).catch(() => {});
  }, [ws]);
  if (!ev) return null;
  const since = Date.now() - 16 * 3600_000;
  const recent = ev.filter((e) => new Date(e.ts).getTime() > since);
  const turns = recent.filter((e) => e.type === 'turn' && e.ok !== false);
  const errors = recent.filter((e) => e.ok === false);
  const learned = recent.filter((e) => e.type === 'memory' && e.ok !== false);
  if (!recent.length && !pending && !mailDead) return null; // 보고할 게 없으면 조용히 — 노이즈 금지
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug ?? '';
  return (
    <div className="card fade-up" style={{ padding: '14px 18px', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}>
      <div className="card-head" style={{ padding: 0, border: 'none' }}>
        <span className="microlabel">{t('deck.brief.title')}</span>
        <span className="rule" />
        <span className="microlabel">{t('deck.brief.window')}</span>
      </div>
      {/* 글래스: 숫자 칸 대신 한 문장 + 오류가 있을 때만 단추(유건 2026-12-08 「다 있을 필요 있는지 고민해봐」 — 결재 대기는 바로 위 결재함과 중복이라 뺐다) */}
      <div className="brief-line">
        <p>{t('home.briefLine', { turns: turns.length, learned: learned.length })}</p>
        {(errors.length > 0 || mailDead > 0) && (
          <span className="brief-errs">
            {errors.length > 0 && <Link href={`/c/${ws}/activity`} className="chip danger brief-err">{t('home.briefErrors', { n: errors.length })} <Icon name="arrow" size={11} /></Link>}
            {mailDead > 0 && <Link href={`/c/${ws}/mail`} className="chip danger brief-err">{t('home.mailDead', { n: mailDead })} <Icon name="arrow" size={11} /></Link>}
          </span>
        )}
      </div>
      <div className="brief-stats" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12.5 }}>
        <span><b className="mono">{turns.length}</b> {t('deck.brief.turns')}</span>
        <span><b className="mono">{learned.length}</b> {t('deck.brief.learned')}</span>
        <span style={errors.length ? { color: 'var(--danger)' } : { color: 'var(--fg-3)' }}><b className="mono">{errors.length}</b> {t('deck.brief.errors')}</span>
        <span style={pending ? { fontWeight: 650 } : { color: 'var(--fg-3)' }}><b className="mono">{pending}</b> {t('deck.brief.pending')}</span>
      </div>
      {turns.slice(0, 3).reverse().map((e, i) => (
        <div key={i} style={{ fontSize: 12, color: 'var(--fg-2)', display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)', flex: 'none', width: 56 }}>{timeAgo(new Date(e.ts).getTime(), lang)}</span>
          <span style={{ fontWeight: 600, flex: 'none' }}>{nameOf(e.slug)}</span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{gistLabel(e.gist, t)}</span>
        </div>
      ))}
    </div>
  );
}

function TokenPanel({ usage }) {
  const { t } = useLang();
  if (!usage) return <Skeleton h={170} style={{ borderRadius: 18 }} />;
  const u = usage.today.turns > 0 ? usage.today : usage.total;
  const scope = usage.today.turns > 0 ? t('deck.scope.today') : t('deck.scope.total');
  if (usage.total.turns === 0) {
    return (
      <div className="card" style={{ padding: '15px 18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="card-title">{t('deck.token')}</span>
          <span className="microlabel">{t('deck.tokenUsage')}</span>
        </div>
        <p style={{ fontSize: 12.5, color: 'var(--fg-3)', marginTop: 8 }}>
          {t('deck.tokenPending')}
        </p>
      </div>
    );
  }
  const hit = Math.round(u.cacheHitRate * 100);
  return (
    <div className="card" style={{ padding: '15px 18px 14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span className="card-title">{t('deck.token')}</span>
        <span className="chip">{t('deck.turnsScope', { scope, n: u.turns })}</span>
      </div>

      {/* 입력(맥락) / 출력(생성) — 입력≫출력이 정상 형태 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10 }}>
        <div>
          <div className="microlabel">{t('deck.in')}</div>
          <div className="num" style={{ fontSize: 21 }}>{fmtTok(u.contextTotal)}</div>
        </div>
        <div>
          <div className="microlabel">{t('deck.out')}</div>
          <div className="num" style={{ fontSize: 21 }}>{fmtTok(u.output)}</div>
        </div>
      </div>

      {/* 효율 ① 캐시 적중률 */}
      <div style={{ marginTop: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 5 }}>
          <span style={{ fontWeight: 600 }}>{t('deck.cacheHitRate')}</span>
          <span className="mono" style={{ color: 'var(--fg-2)' }}>{hit}%</span>
        </div>
        <div className="meter"><div className="meter-track"><div className="meter-fill" style={{ width: `${hit}%` }} /></div></div>
        <div className="metric-sub2" style={{ marginTop: 4 }}>{t('deck.cacheHint')}</div>
      </div>

      {/* 효율 ② — 형태 지표 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 5, marginTop: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, borderBottom: '1px dashed var(--border-soft)', paddingBottom: 5 }}>
          <span className="microlabel">{t('deck.contextPerOutput')}</span>
          <span className="mono" style={{ fontSize: 11 }}>{u.inPerOut.toFixed(0)} : 1</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <span className="microlabel">{t('deck.cumulative')}</span>
          <span className="mono" style={{ fontSize: 11 }}>
            {fmtTok(usage.total.contextTotal)} in · {fmtTok(usage.total.output)} out
          </span>
        </div>
      </div>
      <div className="metric-sub2" style={{ marginTop: 8 }}>
        {t('deck.shapeHint')}
      </div>
    </div>
  );
}

/** 명판 — 선박 제원판. 회사의 스펙을 계기판 명판처럼. */
function Nameplate({ company, userName, memoryCount, links, crew }) {
  const { t } = useLang();
  // 엔진 = 실제 연결된 러너 이름 — 'Claude Agent SDK' 하드코딩은 Gemini만 연결한 사용자에게
  // "클로드로 도는 건가" 혼란을 줬다(실사용 신고 2026-07-20). 연결 직후 argo:refresh로 즉시 갱신.
  const [engines, setEngines] = useState(null); // null = 로딩
  const wsId = company?.id;
  useEffect(() => {
    if (!wsId) return;
    let alive = true;
    const pull = () => api(`/api/companies/${wsId}/keys`)
      .then((k) => { if (alive) setEngines(usableRunnerNames(k.runners)); })
      .catch(() => {});
    pull();
    window.addEventListener('argo:refresh', pull);
    return () => { alive = false; window.removeEventListener('argo:refresh', pull); };
  }, [wsId]);
  if (!company) return <Skeleton h={150} style={{ borderRadius: 18 }} />;
  const rows = [
    [t('deck.nameplate.unit'), company.id],
    [t('deck.nameplate.captain'), nameplateOwner(company.owner, userName)],
    [t('deck.nameplate.commissioned'), String(company.created ?? '').slice(0, 10)],
    [t('deck.nameplate.crew'), `${crew ?? 0}`],
    [t('deck.nameplate.vault'), t('deck.nameplate.vaultVal', { n: memoryCount ?? 0, links: links ?? 0 })],
    [t('deck.nameplate.engine'), engines === null ? '—' : (engines.join(' · ') || t('deck.nameplate.engineNone'))],
  ];
  return (
    <div className="card" style={{ padding: '15px 18px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <span className="card-title">{company.name}</span>
        <span className="microlabel">{t('deck.snArgo')}</span>
      </div>
      {/* minmax(0,1fr) — 기본 auto 트랙은 min-content까지 자라, nowrap 값(등록번호·엔진 목록)이 행 전체를 카드 밖으로
          밀어냈다(제보 2026-08-21 2회째: 값 span의 minWidth:0만으로는 트랙 자체의 성장을 못 막는다) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 5 }}>
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, borderBottom: '1px dashed var(--border-soft)', paddingBottom: 5 }}>
            <span className="microlabel" style={{ flex: 'none' }}>{k}</span>
            {/* minWidth:0 — flex 자식은 기본 min-width:auto라 nowrap 값이 줄지 않고 카드를 뚫는다(제보 2026-08-21: 등록번호·선장 이메일) */}
            <span className="mono" title={v} style={{ fontSize: 11, textAlign: 'right', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{v}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
        <span className="barcode" aria-hidden="true" />
        <span className="microlabel">{t('deck.sailTogether')}</span>
      </div>
    </div>
  );
}
