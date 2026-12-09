'use client';
// 데크 홈 위젯(2판, 2026-12-08) — 유건님이 보여 주신 에이미 홈(오늘 사용량 링 · 진행 중인 대화 · 일정·할 일·메일 벤토)과
// 같은 구성을 Argo 데이터로 만든다. 카드 머리 = 연한 색 원 아이콘 + 제목 + 오른쪽 칩/이동, 본문은 짧게(규칙 7-13).
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { keepSide } from './split.mjs';
import { Avatar, Icon, Skeleton, api, timeAgo } from '../../ui';
import { useLang } from '../../i18n';
import { RUNNER_LOGO_SVG } from '../../runner-logos.mjs';
import { routineState, sortRoutines, dueState } from './deck-state.mjs';

const RUNNER_LABELS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', glm: 'GLM', kimi: 'Kimi', deepseek: 'DeepSeek', openrouter: 'OpenRouter', grok: 'Grok' };

/** 위젯 카드 — tone: usage·tasks·team·routines·mail (머리 아이콘 원의 색) */
/** 로딩 줄 — 실제 줄(원 + 글 한 줄)과 같은 모양 */
export function SkelRows({ n = 3 }) {
  return <div className="wskel" aria-hidden="true">{Array.from({ length: n }, (_, i) => <span key={i}><Skeleton h={18} w={18} style={{ borderRadius: 999, flex: 'none' }} /><Skeleton h={10} w={`${[70, 52, 62][i % 3]}%`} /></span>)}</div>;
}

export function WCard({ icon, tone, title, aside, children, className = '' }) {
  return (
    <div className={`wcard ${className}`}>
      <div className="wcard-head">
        <span className={`wcard-icon tone-${tone}`} aria-hidden="true"><Icon name={icon} size={15} /></span>
        <span className="wcard-title">{title}</span>
        {aside && <span className="wcard-aside">{aside}</span>}
      </div>
      <div className="wcard-body">{children}</div>
    </div>
  );
}

function useLive(url, everyMs, pick) {
  const [v, setV] = useState(null);
  useEffect(() => {
    let live = true;
    const load = () => api(url).then((d) => live && setV(pick(d))).catch(() => live && setV((x) => x ?? pick({})));
    load();
    const t = everyMs ? setInterval(load, everyMs) : null;
    window.addEventListener('argo:refresh', load);
    return () => { live = false; if (t) clearInterval(t); window.removeEventListener('argo:refresh', load); };
  }, [url]);
  return v;
}


/** 토큰 수 — 1.2만·3.4K처럼 짧게 */
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));

/** 오늘 사용량 — 러너 구독 한도 창(5시간·7일)의 가장 높은 사용률을 링으로. 러너가 여럿이면 점으로 고른다. */
export function UsageWidget({ ws, limits, usage = null, notice = null }) {
  const { t } = useLang();
  const [i, setI] = useState(0); // 훅은 이른 반환보다 먼저(로딩 → 로딩 끝에서 훅 순서가 바뀌던 것)
  if (limits === undefined) return ( // 회사 정보를 불러오는 중 — 「러너를 연결하면…」 거짓 안내 대신 링 자리
    <WCard icon="pulse" tone="usage" title={t('home.usage')}><div className="wusage"><Skeleton h={140} w={140} style={{ borderRadius: 999 }} /></div></WCard>
  );
  // 여러 러너 — 가장 많이 쓴(한도에 먼저 닿을) 러너가 맨 위·기본 링, 옆 목록에서 눌러 바꾼다(유건 2026-12-08 「여러 모델 썼으면 어떻게 띄울거야?」)
  const peak = (l) => Math.max(...l.windows.map((w) => w.pct));
  const list = (limits ?? []).filter((l) => l?.windows?.length).sort((a, b) => peak(b) - peak(a));
  const cur = list[Math.min(i, list.length - 1)];
  const top = cur ? Math.max(...cur.windows.map((w) => w.pct)) : 0;
  const tone = top >= 95 ? 'danger' : top >= 85 ? 'warn' : 'ink'; // 의미색은 주의가 필요할 때만(규칙 5-7)
  const r = 64, c = 2 * Math.PI * r;
  return (
    <WCard icon="pulse" tone="usage" title={t('home.usage')}
>
      {notice}
      {cur ? (
        <div className="wusage">
          <svg viewBox="0 0 160 160" className="wring" role="img" aria-label={`${RUNNER_LABELS[cur.runner] ?? cur.runner} ${top}%`}>
            <circle cx="80" cy="80" r={r} className="wring-track" />
            <circle cx="80" cy="80" r={r} className={`wring-bar ${tone}`} strokeDasharray={`${(c * Math.min(100, top)) / 100} ${c}`} transform="rotate(-90 80 80)" />
            <text x="80" y="80" className="wring-num" dominantBaseline="central" textAnchor="middle">{top}%</text>
          </svg>
          {list.length > 1 ? (
            <ul className={`wusage-list${list.length > 4 ? ' scroll' : ''}`} role="tablist" aria-label={t('home.usage')}>
              {list.map((l, k) => (
                <li key={l.runner}>
                  <button type="button" role="tab" aria-selected={k === i} className="wusage-row" onClick={() => setI(k)} title={`${RUNNER_LABELS[l.runner] ?? l.runner} ${peak(l)}%`} aria-label={`${RUNNER_LABELS[l.runner] ?? l.runner} ${peak(l)}%`}>
                    {RUNNER_LOGO_SVG[l.runner] && <span className="runner-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: RUNNER_LOGO_SVG[l.runner] }} />}
                    <span className="wusage-name">{RUNNER_LABELS[l.runner] ?? l.runner}</span>
                    <span className="wusage-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, peak(l))}%` }} /></span>
                    <span className="wusage-pct">{peak(l)}%</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            /* 에이미 오늘 사용량 바닥 — 왼쪽 러너 로고, 오른쪽 「구독」 표지(한도 창은 구독 러너에만 있다, 유건 2026-12-08 표 2 B-5) */
            <span className="wusage-foot">
              {RUNNER_LOGO_SVG[cur.runner] ? <span className="runner-logo" aria-label={RUNNER_LABELS[cur.runner] ?? cur.runner} dangerouslySetInnerHTML={{ __html: RUNNER_LOGO_SVG[cur.runner] }} /> : <span className="wusage-name">{RUNNER_LABELS[cur.runner] ?? cur.runner}</span>}
              <span className="chip wusage-sub">{t('home.sub')}</span>
            </span>
          )}
        </div>
      ) : usage?.today ? (
        /* 구독 한도가 없는 러너(API 키 — Claude·DeepSeek 등)만 쓸 때: 오늘 쓴 양을 그대로 보인다(유건 2026-12-09 「러너 연결 되었음에도 뜨지 않음」) */
        <div className="wusage-plain">
          <div className="wbig"><span className="wbig-num">{usage.today.turns ?? 0}</span><span className="wbig-label">{t('home.usageTurns')}</span></div>
          <dl className="wusage-stats">
            <div><dt>{t('home.usageTokens')}</dt><dd>{fmtTokens((usage.today.input ?? 0) + (usage.today.output ?? 0))}</dd></div>
            {usage.today.hasCost && <div><dt>{t('home.usageCost')}</dt><dd>${(usage.today.costUsd ?? 0).toFixed(2)}</dd></div>}
            <div><dt>{t('home.usageMonth')}</dt><dd>{t('home.usageMonthTurns', { n: usage.month?.turns ?? 0 })}</dd></div>
          </dl>
        </div>
      ) : (
        <div className="wempty">
          <p>{t('home.usageEmpty')}</p>
          <Link href={`/c/${ws}/settings?ai=1`} className="btn sm btn-primary">{t('home.connect')}</Link>
        </div>
      )}
    </WCard>
  );
}

/** 진행 중인 작업 — 지금 도는 크루 턴(10초마다), 없으면 지난 작업 수 */
export function TasksWidget({ ws, agents }) {
  const { t, lang } = useLang();
  const d = useLive(`/api/companies/${ws}/tasks`, 10000, (x) => ({ running: x.running ?? [], recent: x.recent ?? [] }));
  const name = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const running = d?.running ?? [];
  return (
    <WCard icon="tasks" tone="tasks" title={t('home.tasks')}
      aside={<Link href={`/c/${ws}/activity`} className="chip wlink">{t('home.tasksCount', { run: running.length > 3 ? '3+' : running.length, today: (d?.recent ?? []).filter((e) => Date.now() - new Date(e.ts) < 86_400_000).length })} <Icon name="arrow" size={11} /></Link>}>
      {running.length ? (
        <ul className="wlist">
          {running.slice(0, 3).map((r) => (
            <li key={`${r.slug}-${r.ts ?? r.started}`}>
              <Link href={`/c/${ws}/crew/${r.slug}`} className="wrow">
                <Avatar name={name(r.slug)} sm />
                <span className="wrow-main"><span className="wrow-line"><span className="wrow-title">{name(r.slug)}</span><span className="wrow-sub">{r.gist || r.detail || r.msg || ''}</span></span>
                  {/* 진행 막대 — 에이미 「진행 중인 대화」의 단계 막대(유건 2026-12-08 표 2 B-3). 끝 단계 수를 모르므로 지금까지 한 단계 수와 걸린 시간만 말하고, 막대는 흐르는 모양 */}
                  <span className="wprog"><span className="wprog-bar" aria-hidden="true"><span /></span><span className="wprog-text">{[r.steps?.length ? t('home.stepsDone', { n: r.steps.length }) : null, r.startedAt ? timeAgo(r.startedAt, lang) : null].filter(Boolean).join(' · ')}</span></span>
                </span>
                <span className="wrow-live"><span className="dot" />{t('tasks.running')}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="wempty left">
          <p>{t('home.tasksEmpty')}</p>
          {(d?.recent?.length ?? 0) > 0 && (
            <Link href={`/c/${ws}/activity`} className="wrow wrow-more">
              <Icon name="arrow" size={13} /><span className="wrow-main"><span className="wrow-title">{t('home.tasksPast')}</span></span>
              <span className="wrow-meta">{d.recent.length}</span>
            </Link>
          )}
          {d?.recent?.[0] && <span className="wrow-sub">{t('home.lastTask', { name: name(d.recent[0].slug), t: timeAgo(d.recent[0].ts, lang) })}</span>}
        </div>
      )}
    </WCard>
  );
}

/** 루틴 — 켜진 루틴의 다음 시각 */
export function RoutinesWidget({ ws, agents }) {
  const { t } = useLang();
  const list = useLive(`/api/companies/${ws}/routines`, 0, (x) => x.routines ?? []);
  const on = sortRoutines((list ?? []).filter((r) => r.enabled));
  const name = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const when = (s) => (s?.times?.length ? s.times.join(' · ') : s?.time ?? '');
  return (
    <WCard icon="clock" tone="routines" title={t('home.routines')}
      aside={<Link href={`/c/${ws}/routines`} className="chip wlink">{on.length > 3 ? `${t('home.routinesCount', { n: 3 })}+` : t('home.routinesCount', { n: on.length })} <Icon name="arrow" size={11} /></Link>}>
      {on.length ? (
        <ul className="wlist">
          {on.slice(0, 3).map((r) => (
            <li key={r.id} className="wrow static">{(() => { const st = routineState(r); return <span className={`rdot ${st}`} role="img" aria-label={t(`home.rstate.${st}`)} data-tip={t(`home.rstate.${st}`)} />; })()}<span className="wrow-time">{when(r.schedule)}</span><span className="wrow-main one-line"><span className="wrow-title">{r.title}</span><span className="wrow-sub">{name(r.agentSlug)}</span></span></li>
          ))}
        </ul>
      ) : <div className="wempty left"><p>{t('home.routinesEmpty')}</p></div>}
    </WCard>
  );
}

/** 기억 — 기억 수 + 이번 주 배운 주제 + 최근 세 건(옛 데크의 기억 지표와 최근 기억 표를 하나로) */
export function MemoryWidget({ ws, count, learned, memories }) {
  const { t, lang } = useLang();
  return (
    <WCard icon="memory" tone="memory" title={t('deck.memory')}
      aside={<Link href={`/c/${ws}/vault`} className="chip wlink">{t('home.memoryChip', { n: count ?? 0 })} <Icon name="arrow" size={11} /></Link>}>
      {learned > 0 && <p className="wnote">{t('deck.learnedTopics', { n: learned })}</p>}
      {memories?.length ? (
        <ul className="wlist">
          {memories.slice(0, 2).map((m) => (
            <li key={m.rel}><Link href={`/c/${ws}/vault?doc=${encodeURIComponent(m.rel)}`} className="wrow"><Icon name="doc" size={14} /><span className="wrow-main"><span className="wrow-title">{m.title}</span></span><span className="wrow-meta">{timeAgo(m.mtime, lang)}</span></Link></li>
          ))}
        </ul>
      ) : <div className="wempty left"><p>{t('deck.noMemoryYet')}</p></div>}
    </WCard>
  );
}

/** 최근 활동 — 오른쪽 열 맨 아래, 다섯 건 */
export function RecentActivity({ ws, agents }) {
  const { t, lang } = useLang();
  const ev = useLive(`/api/companies/${ws}/activity`, 30000, (x) => x.events ?? []);
  const name = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const all = (ev ?? []).filter((e) => e.type === 'turn');
  const list = all.slice(0, 5);
  if (!list.length) return <p className="insight-empty">{t('home.activityEmpty')}</p>;
  return (
    <ul className="insight-list">
      {list.map((e) => (
        <li key={`${e.ts}-${e.slug}`}>
          {/* 활동 카드 — 1줄: 점·이름·시각을 한 선에, 2줄: 내용은 이름 왼쪽 선에 맞춰 아래로(유건 2026-12-08) */}
          <Link href={`/c/${ws}/crew/${e.slug}`} className="activity-card">
            <span className="activity-top">
              <span className={`insight-dot${e.ok === false ? ' bad' : ''}`} aria-hidden="true" />
              <span className="activity-name">{name(e.slug)}</span>
              <span className="activity-time">{timeAgo(e.ts, lang)}</span>
            </span>
            {e.gist && <span className="activity-body">{e.gist}</span>}
          </Link>
        </li>
      ))}
      {all.length > 5 && <li><Link href={`/c/${ws}/activity`} className="wmore insight-more">{t('home.moreActivity')} <Icon name="arrow" size={11} /></Link></li>}
    </ul>
  );
}

/** 할 일·대기 작업 저장소 — GET/POST /api/companies/{ws}/todos(백엔드 요청 중). 없으면 false */
function useTodos(ws) {
  const [items, setItems] = useState(null);
  const load = () => api(`/api/companies/${ws}/todos`).then((d) => setItems(Array.isArray(d.items) ? d.items : [])).catch(() => setItems(false));
  useEffect(() => { load(); window.addEventListener('argo:refresh', load); return () => window.removeEventListener('argo:refresh', load); }, [ws]);
  const send = async (body) => { try { await api(`/api/companies/${ws}/todos`, body); } catch { /* 실패는 다시 읽기로 되돌린다 */ } load(); };
  return { items, send };
}

/** 할 일 — 사장님이 할 일(에이미 「할 일」 결): 원 체크 · 글 · 기한 표지. 아래 한 줄로 바로 적는다 */
export function TodoWidget({ ws }) {
  const { t } = useLang();
  const { items, send } = useTodos(ws);
  const [text, setText] = useState('');
  const open = (items || []).filter((x) => x.kind !== 'queue' && !x.done);
  const add = (e) => { e.preventDefault(); const v = text.trim(); if (!v) return; setText(''); send({ op: 'add', kind: 'todo', text: v }); };
  return (
    <WCard icon="checkSquare" tone="tasks" title={t('home.todo')} aside={items ? <span className="chip wlink">{t('home.countN', { n: open.length })}</span> : null}>
      {items === null ? <SkelRows n={2} /> : items === false ? <div className="wempty left"><p>{t('home.todoUnsupported')}</p></div> : (<>
        <form className="wadd wide" onSubmit={add}><Icon name="plus" size={14} /><input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('home.todoAdd')} aria-label={t('home.todoAdd')} /></form>
        {open.length ? (
          <ul className="wlist">
            {open.slice(0, 4).map((x) => { const d = dueState(x.due); return (
              <li key={x.id} className="wrow static todo-row">
                <button type="button" className="todo-check" aria-label={t('home.todoDone')} onClick={() => send({ op: 'done', id: x.id, done: true })} />
                <span className="wrow-main"><span className="wrow-title">{x.text}</span></span>
                {d && <span className={`chip todo-due ${d}`}>{t(`home.due.${d}`)}</span>}
              </li>
            ); })}
          </ul>
        ) : <div className="wempty left"><p>{t('home.todoEmpty')}</p></div>}
      </>)}
    </WCard>
  );
}

/** 대기 작업 — 나중에 에이전트에게 맡길 일(에이미 「대기 작업」 결, 폴더 자리에 맡길 에이전트). 「맡기기」 = 그 에이전트 대화 입력창에 문장을 넣는다(보내지 않음) */
export function QueueWidget({ ws, agents }) {
  const { t } = useLang();
  const router = useRouter();
  const { items, send } = useTodos(ws);
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  const [showDone, setShowDone] = useState(false);
  const all = (items || []).filter((x) => x.kind === 'queue');
  const open = all.filter((x) => !x.done);
  const done = all.filter((x) => x.done);
  const name = (slug) => agents.find((a) => a.slug === slug)?.name ?? '';
  const add = (e) => { e.preventDefault(); const v = text.trim(); if (!v) return; setText(''); send({ op: 'add', kind: 'queue', text: v, ...(who ? { slug: who } : {}) }); };
  const hand = (x) => { send({ op: 'done', id: x.id, done: true }); router.push(keepSide(`/c/${ws}/crew/${x.slug || agents[0]?.slug}?draft=${encodeURIComponent(x.text)}`, window.location.search)); };
  return (
    <WCard icon="listTodo" tone="routines" title={t('home.queue')} aside={items ? <span className="chip wlink">{t('home.countN', { n: open.length })}</span> : null}>
      {items === null ? <SkelRows n={2} /> : items === false ? <div className="wempty left"><p>{t('home.todoUnsupported')}</p></div> : (<>
        <form className="wadd wide" onSubmit={add}>
          <Icon name="plus" size={14} />
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('home.queueAdd')} aria-label={t('home.queueAdd')} />
          <label className="wadd-who"><Icon name="user" size={13} />
            <select value={who} onChange={(e) => setWho(e.target.value)} aria-label={t('home.queueWho')}>
              <option value="">{t('home.queueAnyone')}</option>
              {agents.map((a) => <option key={a.slug} value={a.slug}>{a.name}</option>)}
            </select>
          </label>
        </form>
        {open.length > 0 && (
          <ul className="wlist">
            {open.slice(0, 4).map((x) => (
              <li key={x.id} className="wrow static">
                <span className="wrow-main one-line"><span className="wrow-title">{x.text}</span>{x.slug && <span className="wrow-sub">{name(x.slug)}</span>}</span>
                {agents.length > 0 && <button type="button" className="chip wlink" onClick={() => hand(x)}>{t('home.queueHand')} <Icon name="arrow" size={11} /></button>}
              </li>
            ))}
          </ul>
        )}
        {done.length > 0 && <button type="button" className="wmore-btn" onClick={() => setShowDone((v) => !v)}>{showDone ? t('home.doneHide') : t('home.doneShow', { n: done.length })}</button>}
        {showDone && (
          <ul className="wlist done">{done.slice(0, 5).map((x) => <li key={x.id} className="wrow static"><span className="wrow-main one-line"><span className="wrow-title">{x.text}</span></span></li>)}</ul>
        )}
      </>)}
    </WCard>
  );
}
