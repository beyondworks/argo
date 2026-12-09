'use client';
// 데크 홈 위젯(2판, 2026-12-08) — 유건님이 보여 주신 에이미 홈(오늘 사용량 링 · 진행 중인 대화 · 일정·할 일·메일 벤토)과
// 같은 구성을 Argo 데이터로 만든다. 카드 머리 = 연한 색 원 아이콘 + 제목 + 오른쪽 칩/이동, 본문은 짧게(규칙 7-13).
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { keepSide } from './split.mjs';
import { Avatar, Icon, Skeleton, api, timeAgo } from '../../ui';
import { useLang } from '../../i18n';
import { RUNNER_LOGO_SVG } from '../../runner-logos.mjs';
import { routineState, sortRoutines, dueState } from './deck-state.mjs';

const RUNNER_LABELS = { claude: 'Claude', 'claude-api': 'Claude API', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', glm: 'GLM', kimi: 'Kimi', deepseek: 'DeepSeek', openrouter: 'OpenRouter', grok: 'Grok' };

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


/** 토큰 수 — 3.4K·1.2M처럼 짧게 */
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));

/** 오늘 사용량 — 러너마다 한 장, 옆으로 넘기는 캐러셀(유건 2026-12-09 「러너별로 하나씩 쓰고 캐러셀 형태로 넘기면서 볼 수 있게 해줘. (에이미 스타일) 그래프 더 키우고」).
    한 장: 왼쪽 큰 링 — 구독 러너는 남은 사용량(가장 많이 쓴 창 기준), API 러너(한도 없음)는 오늘 쓴 금액.
    오른쪽 — 러너 로고·이름·표지(구독/API), 구독은 5시간·주간 한도마다 막대·사용 %·리셋까지, API는 토큰·금액. 턴 수는 보이지 않는다(유건 「턴제로 나오면 안되고」).
    넘기기: 트랙패드·끌기(스크롤 스냅), 머리 오른쪽 점, ←·→ 키. */
export function UsageWidget({ ws, limits, usage = null, notice = null }) {
  const { t } = useLang();
  const [i, setI] = useState(0); // 훅은 이른 반환보다 먼저
  const track = useRef(null);
  // 연결된 러너 — 쓴 것이 없어도 한 장씩 보인다(유건 2026-12-09 「연결된 러너들 다 보여야 한다고」). AI 연결에서 바꾸면 argo:runners로 다시 읽는다
  const [conn, setConn] = useState(null);
  useEffect(() => {
    const load = () => api(`/api/companies/${ws}/keys`).then((d) => setConn(Object.entries(d.runners ?? {}).filter(([, v]) => v?.company?.connected && !v?.retired).map(([id, v]) => ({ id, type: v.company.type ?? '' })))).catch(() => setConn([]));
    load(); window.addEventListener('argo:runners', load);
    return () => window.removeEventListener('argo:runners', load);
  }, [ws]);
  if (limits === undefined) return ( // 회사 정보를 불러오는 중 — 「러너를 연결하면…」 거짓 안내 대신 링 자리
    <WCard icon="pulse" tone="usage" title={t('home.usage')}><div className="wusage"><Skeleton h={140} w={140} style={{ borderRadius: 999 }} /></div></WCard>
  );
  const peak = (l) => Math.max(...l.windows.map((w) => w.pct));
  const by = usage?.today?.byRunner ?? {};
  const sub = (limits ?? []).filter((l) => l?.windows?.length).sort((a, b) => peak(b) - peak(a))
    .map((l) => ({ runner: l.runner, sub: true, left: Math.max(0, 100 - peak(l)), windows: [...l.windows].sort((x, y) => x.mins - y.mins) }));
  // 한도가 없는 러너 — 연결된 러너(API 키면 금액, 로그인이면 한도 모름) + 연결 목록에 없지만 오늘 청구된 러너
  const order = ['claude', 'claude-api', 'codex', 'gemini', 'antigravity', 'glm', 'kimi', 'deepseek', 'openrouter', 'grok'];
  const rank = (id) => { const n = order.indexOf(id); return n < 0 ? order.length : n; };
  const rest = new Map();
  for (const c of conn ?? []) if (!sub.some((x) => x.runner === c.id)) rest.set(c.id, c.type);
  for (const [id, v] of Object.entries(by)) if (!sub.some((x) => x.runner === id) && !rest.has(id) && v.subTurns < v.turns) rest.set(id, 'apikey');
  const others = [...rest.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([id, type]) => {
    const v = by[id];
    const key = type === 'apikey' || type === '';
    // 구독·로그인(oauth·host) — 남은 사용량은 한도 자료가 있어야 안다. Claude는 이 기기에서 한 번 대화하면 응답에 실려 와 채워진다(runner-limits.mjs)
    if (!key) return { runner: id, sub: true, pending: true, left: null, windows: [{ mins: 300, pct: null }, { mins: 10080, pct: null }] };
    return { runner: id, sub: false, key: true, tokens: v?.tokens ?? 0, cost: v?.hasCost ? v.costUsd : 0 };
  });
  const list = [...sub, ...others];
  const k = Math.min(i, Math.max(0, list.length - 1));
  const r = 64, c = 2 * Math.PI * r;
  const name = (id) => RUNNER_LABELS[id] ?? id;
  const money = (x) => (x.cost != null ? `$${x.cost.toFixed(2)}` : '—');
  const dur = (ms) => {
    const m = Math.max(1, Math.round(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    return d ? (h ? t('home.dur.d', { d, h }) : t('home.dur.dOnly', { d })) : h ? (mm ? t('home.dur.h', { h, m: mm }) : t('home.dur.hOnly', { h })) : t('home.dur.m', { m: mm });
  };
  const winName = (w) => (w.mins === 300 ? t('home.win5h') : w.mins === 10080 ? t('home.winWeek') : w.mins % 1440 === 0 ? t('home.winDays', { n: w.mins / 1440 }) : t('home.winHours', { n: Math.round(w.mins / 60) }));
  const go = (n) => { const el = track.current; if (!el) return; const to = Math.max(0, Math.min(list.length - 1, n)); el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }); setI(to); };
  const onScroll = (e) => { const el = e.currentTarget; const n = Math.round(el.scrollLeft / Math.max(1, el.clientWidth)); if (n !== k) setI(n); };
  const dots = list.length > 1 ? (
    <span className="wdots" role="tablist" aria-label={t('home.usage')}>
      {list.map((x, n) => <button key={x.runner} type="button" role="tab" aria-selected={n === k} className={n === k ? 'on' : ''} aria-label={name(x.runner)} data-tip={name(x.runner)} onClick={() => go(n)} />)}
    </span>
  ) : null;
  const slide = (x) => {
    const left = x.sub && !x.pending ? x.left : 0;
    const tone = x.sub ? (left <= 5 ? 'danger' : left <= 15 ? 'warn' : 'ink') : 'ink'; // 의미색은 한도에 닿을 때만(규칙 5-7)
    return (
      <div key={x.runner} className="wu-slide" role="group" aria-roledescription="slide" aria-label={name(x.runner)}>
        <svg viewBox="0 0 160 160" className="wu-ring" role="img" aria-label={`${name(x.runner)} ${x.sub ? (x.pending ? t('home.limitUnknown') : t('home.usageLeftOf', { n: left })) : money(x)}`}>
          <circle cx="80" cy="80" r={r} className="wring-track" />
          {x.sub && left > 0 && <circle cx="80" cy="80" r={r} className={`wring-bar ${tone}`} strokeDasharray={`${(c * Math.min(100, left)) / 100} ${c}`} transform="rotate(-90 80 80)" />}
          <text x="80" y="74" className="wu-num" dominantBaseline="central" textAnchor="middle">{x.sub ? (x.pending ? '—' : `${left}%`) : money(x)}</text>
          <text x="80" y="106" className="wu-unit" dominantBaseline="central" textAnchor="middle">{x.sub ? t('home.usageLeft') : t('home.usageToday')}</text>
        </svg>
        <div className="wu-info">
          <div className="wu-who">
            {RUNNER_LOGO_SVG[x.runner] ? <span className="runner-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: RUNNER_LOGO_SVG[x.runner] }} /> : null}
            <b>{name(x.runner)}</b>
            <span className="chip wusage-sub">{x.sub ? t('home.subTag') : t('home.api')}</span>
          </div>
          {x.sub ? (<>
            {x.windows.map((w) => (
              <div key={w.mins} className="wu-win">
                <div className="wu-line"><span className="wu-k">{winName(w)}</span><span className="wu-v">{w.pct == null ? '—' : t('home.winUsed', { n: w.pct })}</span></div>
                <span className="wu-bar" aria-hidden="true"><span className={w.pct >= 95 ? 'danger' : w.pct >= 85 ? 'warn' : ''} style={{ width: `${Math.min(100, w.pct ?? 0)}%` }} /></span>
                {w.resetsInMs != null && <span className="wu-reset">{t('home.resetIn', { t: dur(w.resetsInMs) })}</span>}
              </div>
            ))}
            {x.pending && <p className="wu-note">{x.runner === 'claude' || x.runner === 'codex' ? t('home.limitAfterTurn', { name: name(x.runner) }) : t('home.limitUnknown')}</p>}
          </>) : x.key ? (<>
            <div className="wu-line"><span className="wu-k">{t('home.usageTokens')}</span><span className="wu-v">{fmtTokens(x.tokens)}</span></div>
            <div className="wu-line"><span className="wu-k">{t('home.usageCost')}</span><span className="wu-v">{x.cost != null ? money(x) : t('home.usageNoCost')}</span></div>
          </>) : (<>
            <div className="wu-line"><span className="wu-k">{t('home.usageTokens')}</span><span className="wu-v">{fmtTokens(x.tokens)}</span></div>
            <p className="wu-note">{t('home.limitUnknown')}</p>
          </>)}
        </div>
      </div>
    );
  };
  return (
    <WCard icon="pulse" tone="usage" title={t('home.usage')} aside={dots}>
      {notice}
      {list.length ? (
        <div className="wu-track" ref={track} onScroll={onScroll} tabIndex={list.length > 1 ? 0 : -1}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); go(k + 1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); go(k - 1); } }}>
          {list.map(slide)}
        </div>
      ) : (
        <div className="wempty">
          <p>{usage?.today ? t('home.usageNone') : t('home.usageEmpty')}</p>
          {!usage?.today && <Link href={`/c/${ws}/settings?ai=1`} className="btn sm btn-primary">{t('home.connect')}</Link>}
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

/** 할 일·대기 작업 저장소 — GET/POST /api/companies/{ws}/todos(#1234). 없으면 false.
    저장은 회사 폴더 todos.json 하나(기기 간 동기화). 끝냄·지움은 표시만 한다(서버가 지운 지 오래된 것만 정리) — 되돌릴 수 있다. */
function useTodos(ws) {
  const [items, setItems] = useState(null);
  const load = () => api(`/api/companies/${ws}/todos`).then((d) => setItems(Array.isArray(d.items) ? d.items : [])).catch(() => setItems(false));
  useEffect(() => { load(); window.addEventListener('argo:refresh', load); return () => window.removeEventListener('argo:refresh', load); }, [ws]);
  const send = async (body) => { let ok = true; try { await api(`/api/companies/${ws}/todos`, body); } catch (e) { ok = e; } load(); return ok; };
  // 고치기 — 서버 'edit'(백엔드 요청 중)가 없으면 지우고 같은 내용으로 다시 넣는다(끝냄·맡길 에이전트는 유지)
  const edit = async (x, text) => {
    const r = await send({ op: 'edit', id: x.id, text });
    if (r === true) return;
    if (r?.data?.errorCode !== 'todo_op_invalid') return; // 다른 거절(글자 수 등)은 지우지 않는다
    await send({ op: 'remove', id: x.id });
    await send({ op: 'add', kind: x.kind, text, ...(x.slug ? { slug: x.slug } : {}), ...(x.due ? { due: x.due } : {}) });
  };
  return { items, send, edit };
}

/** 할 일·대기 작업의 한 줄 — 마우스를 올리면 수정·삭제(대기 작업은 맡기기도) 알약. 수정은 그 자리 입력칸(Enter 저장·Esc 취소) */
function TaskRow({ x, lead, sub, extra, onEdit, onRemove }) {
  const { t } = useLang();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(x.text);
  const save = () => { const s = v.trim(); setEditing(false); if (s && s !== x.text) onEdit(s); else setV(x.text); };
  return (
    <li className={`wrow static task-row${x.done ? ' is-done' : ''}`}>
      {lead}
      {editing ? (
        <input className="task-edit" autoFocus value={v} onChange={(e) => setV(e.target.value)} aria-label={t('home.taskEdit')}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); save(); } else if (e.key === 'Escape') { setEditing(false); setV(x.text); } }} onBlur={save} />
      ) : (
        <span className="wrow-main one-line"><span className="wrow-title">{x.text}</span>{sub && <span className="wrow-sub">{sub}</span>}</span>
      )}
      {!editing && (
        <span className="task-acts">
          {/* 수정·삭제는 올렸을 때만, 그 왼쪽에 — 맡기기·기한 표지는 늘 줄 끝(유건 2026-12-09 「맡기기 끝에 붙이고」) */}
          {!x.done && <button type="button" className="icon-pill" aria-label={t('home.taskEdit')} data-tip={t('home.taskEdit')} onClick={() => { setV(x.text); setEditing(true); }}><Icon name="edit" size={13} /></button>}
          <button type="button" className="icon-pill" aria-label={t('home.taskRemove')} data-tip={t('home.taskRemove')} onClick={onRemove}><Icon name="trash" size={13} /></button>
          {extra}
        </span>
      )}
    </li>
  );
}

/** 지운 직후 잠깐 「되돌리기」 — 서버가 지움을 표시만 하므로 restore로 살린다 */
function useUndo(send) {
  const [gone, setGone] = useState(null);
  useEffect(() => { if (!gone) return; const id = setTimeout(() => setGone(null), 6000); return () => clearTimeout(id); }, [gone]);
  const remove = (x) => { setGone(x); send({ op: 'remove', id: x.id }); };
  const undo = () => { if (gone) send({ op: 'restore', id: gone.id }); setGone(null); };
  return { gone, remove, undo };
}
function UndoLine({ gone, undo }) {
  const { t } = useLang();
  if (!gone) return null;
  return <div className="task-undo" role="status"><span>{t('home.taskRemoved')}</span><button type="button" className="pill-btn" onClick={undo}>{t('home.taskUndo')}</button></div>;
}

/** 할 일 — 사장님이 할 일(에이미 「할 일」 결): 원 체크 · 글 · 기한 표지. 끝낸 항목은 아래 「끝낸 항목 N개 보기」에서 보고 체크를 다시 눌러 되돌린다 */
export function TodoWidget({ ws }) {
  const { t } = useLang();
  const { items, send, edit } = useTodos(ws);
  const { gone, remove, undo } = useUndo(send);
  const [text, setText] = useState('');
  const [showDone, setShowDone] = useState(false);
  const all = (items || []).filter((x) => x.kind !== 'queue');
  const open = all.filter((x) => !x.done);
  const done = all.filter((x) => x.done);
  const add = (e) => { e.preventDefault(); const v = text.trim(); if (!v) return; setText(''); send({ op: 'add', kind: 'todo', text: v }); };
  const row = (x) => { const d = !x.done && dueState(x.due); return (
    <TaskRow key={x.id} x={x} onEdit={(s) => edit(x, s)} onRemove={() => remove(x)}
      lead={<button type="button" className={`todo-check${x.done ? ' on' : ''}`} aria-pressed={!!x.done} aria-label={x.done ? t('home.todoUndone') : t('home.todoDone')} onClick={() => send({ op: 'done', id: x.id, done: !x.done })}>{x.done && <Icon name="check" size={11} />}</button>}
      extra={d ? <span className={`chip todo-due ${d}`}>{t(`home.due.${d}`)}</span> : null} />
  ); };
  return (
    <WCard icon="checkSquare" tone="tasks" title={t('home.todo')} aside={items ? <span className="chip wlink">{t('home.countN', { n: open.length })}</span> : null}>
      {items === null ? <SkelRows n={2} /> : items === false ? <div className="wempty left"><p>{t('home.todoUnsupported')}</p></div> : (<>
        <form className="wadd wide" onSubmit={add}><Icon name="plus" size={14} /><input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('home.todoAdd')} aria-label={t('home.todoAdd')} /></form>
        {/* 머리·입력칸은 고정, 아래 목록만 스크롤(위아래 살짝 흐리게) — 유건 2026-12-09 「고정될 부분은 고정되고 나머지 내용은 스크롤」 */}
        <div className="wscroll">
          <UndoLine gone={gone} undo={undo} />
          {open.length ? <ul className="wlist">{open.map(row)}</ul> : !showDone && <div className="wempty left"><p>{t('home.todoEmpty')}</p></div>}
          {done.length > 0 && <button type="button" className="wmore-btn" onClick={() => setShowDone((v) => !v)}>{showDone ? t('home.doneHide') : t('home.doneShow', { n: done.length })}</button>}
          {showDone && <ul className="wlist done">{done.map(row)}</ul>}
        </div>
      </>)}
    </WCard>
  );
}

/** 대기 작업 — 나중에 에이전트에게 맡길 일(에이미 「대기 작업」 결, 폴더 자리에 맡길 에이전트). 「맡기기」 = 그 에이전트 대화 입력창에 문장을 넣는다(보내지 않음) */
export function QueueWidget({ ws, agents }) {
  const { t } = useLang();
  const router = useRouter();
  const { items, send, edit } = useTodos(ws);
  const { gone, remove, undo } = useUndo(send);
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  const [showDone, setShowDone] = useState(false);
  const all = (items || []).filter((x) => x.kind === 'queue');
  const open = all.filter((x) => !x.done);
  const done = all.filter((x) => x.done);
  const name = (slug) => agents.find((a) => a.slug === slug)?.name ?? '';
  const add = (e) => { e.preventDefault(); const v = text.trim(); if (!v) return; setText(''); send({ op: 'add', kind: 'queue', text: v, ...(who ? { slug: who } : {}) }); };
  const hand = (x) => { send({ op: 'done', id: x.id, done: true }); router.push(keepSide(`/c/${ws}/crew/${x.slug || agents[0]?.slug}?draft=${encodeURIComponent(x.text)}`, window.location.search)); };
  const row = (x) => (
    <TaskRow key={x.id} x={x} sub={x.slug ? name(x.slug) : ''} onEdit={(s) => edit(x, s)} onRemove={() => remove(x)}
      extra={!x.done && agents.length > 0 ? <button type="button" className="pill-btn" onClick={() => hand(x)}>{t('home.queueHand')}<Icon name="arrow" size={11} /></button> : null} />
  );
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
        <div className="wscroll">
          <UndoLine gone={gone} undo={undo} />
          {open.length > 0 && <ul className="wlist">{open.map(row)}</ul>}
          {done.length > 0 && <button type="button" className="wmore-btn" onClick={() => setShowDone((v) => !v)}>{showDone ? t('home.doneHide') : t('home.doneShow', { n: done.length })}</button>}
          {showDone && <ul className="wlist done">{done.map(row)}</ul>}
        </div>
      </>)}
    </WCard>
  );
}
