'use client';
// 캘린더 — Lean Office src/calendar/Calendar.jsx와 에이미 OfficeCalendar.tsx(같은 화면을 에이미 결로 옮긴 것)를 Argo로 옮겼다.
// 유건 2026-12-09 「좌측 레일에 '캘린더' 만들어서 Aimee & Lean-Office에 적용된 캘린더 형태와 똑같이 구현해줘.」
// 왼쪽 레일(만들기 · 작은 월 달력 · 캘린더 목록(계정별, 색·켜고 끄기) · 함께 보기(공휴일)), 오른쪽 큰 달력(오늘 · ‹ › · 기간 제목 · 보기 · 색).
// 월 보기는 주 단위로 위아래로 이어진다(멈추면 주 경계에 붙고, 제목은 가장 많이 보이는 달). 주·일 보기는 시간 격자 + 지금 선, 빈 칸을 누르면 빠른 만들기.
// 일정은 끌어서 옮기고(월: 날짜, 주·일: 15분 단위), 주·일 블록 아래 끝을 끌면 늘인다. 반복 일정은 범위(이 일정만·이후·모두)를 묻는다.
// 오피스에서 뺀 것: 조직·참석자·공개 범위·거래처·할 일 기한 겹쳐 보기·카드·칸반·표 보기(Argo에 같은 개념이 없다). 에이미도 보드 보기·거래처·참석자는 뺐다.
// 데이터: api.mjs(계약서는 그 파일 맨 위). 서버가 없으면(404) 빈 달력 + 「캘린더 연결」, ?sample=1이면 샘플 일정.
import { Suspense, use, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon, Avatar, Spinner, ConfirmModal, api, isTauriApp } from '../../../ui';
import { useLang } from '../../../i18n';
import { prefersReducedMotion } from '../../../prefers.mjs';
import * as M from './model.mjs';
import { dragStart, resizedDraft } from './drag.mjs';
import { useEvents, useEventWindows, writeEvent, refreshEvents, setSource, connectAccount } from './api.mjs';
import { calT, holidayName } from './dict.mjs';
import './calendar.css';

const HOUR = 48, MAX_LANES = 3;
const VIEWS = ['month', 'week', 'day', 'list'];
const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `ev-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const pref = (key, fallback) => { try { const v = localStorage.getItem(`argo-cal-${key}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } };
const setPref = (key, value) => { try { localStorage.setItem(`argo-cal-${key}`, JSON.stringify(value)); } catch { /* 이번 화면만 */ } };

/* ── 글자 — 날짜·시각은 Intl, 문구는 사전 ── */
function useCal() {
  const { t, lang } = useLang();
  const T = useMemo(() => calT(t, lang), [t, lang]);
  const locale = lang === 'en' ? 'en-US' : 'ko-KR';
  const fmtDay = (day, opts) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', ...opts });
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const whenText = (o) => (o.all_day ? T('cal.allDay') : `${fmtTime(o.start)} – ${fmtTime(o.end)}`);
  return { T, lang, locale, fmtDay, fmtTime, whenText };
}

function useNow(ms = 60_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}
/** 좁은 폭(767px 이하) — 창 폭이 아니라 이 화면 상자의 폭으로 판정(matchMedia는 공용 파일 두 곳만 부른다) */
function useNarrow(ref) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth <= 767));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return narrow;
}

export default function CalendarPage({ params }) {
  return <Suspense fallback={null}><Calendar params={params} /></Suspense>;
}

function Calendar({ params }) {
  const { ws } = use(params);
  const { T, locale, fmtDay } = useCal();
  const sp = useSearchParams();
  const sample = sp.get('sample') === '1';
  setSource(ws, sample);
  const box = useRef(null);
  const phone = useNarrow(box), now = useNow();
  const today = M.localDay(now);
  const [view, setViewState] = useState('month');
  const [colorBy, setColorBy] = useState('calendar');
  const [off, setOff] = useState(() => new Set());
  useEffect(() => { setViewState(pref('view', 'month')); setColorBy(pref('color', 'calendar')); setOff(new Set(pref(`off:${ws}`, []))); }, [ws]);
  const setView = (v) => { setViewState(v); setPref('view', v); };
  const [anchor, setAnchor] = useState(today);
  const [rail, setRail] = useState(false);
  const [quick, setQuick] = useState(null), [sheet, setSheet] = useState(null), [ask, setAsk] = useState(null), [dayList, setDayList] = useState(null);
  const [toast, setToast] = useState(null);
  const [agents, setAgents] = useState([]);
  useEffect(() => { api(`/api/companies/${ws}`).then((d) => setAgents(d?.agents ?? [])).catch(() => {}); }, [ws]);
  const say = (text, undo) => setToast({ text, undo, at: Date.now() });
  useEffect(() => { if (!toast) return undefined; const id = setTimeout(() => setToast(null), toast.undo ? 6000 : 3200); return () => clearTimeout(id); }, [toast]);
  const fail = (e) => say(T(e?.message || 'cal.error.request'));

  // 연속 월 보기로 '이 날로 가라'는 신호 — 오늘·작은 달력에서만. 스크롤로 바뀐 기준 날짜는 되돌려 스크롤하지 않는다
  const [jump, setJump] = useState(() => ({ day: today, seq: 0 }));
  const jumpTo = (d) => { if (view !== 'month') setAnchor(d); setJump((j) => ({ day: d, seq: j.seq + 1 })); };
  const toggle = (id) => { const next = new Set(off); if (next.has(id)) next.delete(id); else next.add(id); setOff(next); setPref(`off:${ws}`, [...next]); };

  const [from, to] = M.windowOf(view === 'list' ? 'list' : view, anchor);
  const data = useEvents(from, to);
  const calendars = data.calendars ?? [];
  const accounts = data.accounts ?? [];
  const occ = useMemo(() => (data.events ? M.expand(data.events, M.kstStart(from) - 86400e3, M.kstStart(to) + 86400e3).filter((o) => !off.has(o.calendar_id ?? 'local')) : []), [data.events, off, from, to]);
  const holidays = !off.has('holidays');
  const writableCals = calendars.length ? calendars.filter((c) => c.writable !== false) : [{ id: 'local', kind: 'local', writable: true }];
  const calName = (id) => { const c = calendars.find((x) => x.id === id); return !c || c.kind === 'local' ? T('cal.cal.local') : c.name; };
  const agentName = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const colorOf = (o) => M.colorIndex(o, colorBy, calendars);

  const open = (o) => setSheet({ occ: o });
  const create = (at) => {
    const base = at ?? { day: anchor === today ? today : anchor, min: anchor === today ? Math.min(23 * 60, (new Date(now).getHours() + 1) * 60) : 9 * 60 };
    const draft = M.blankDraft({ ...base, cal: writableCals[0]?.id ?? 'local', id: newId() });
    if (at) setQuick(draft); else setSheet({ draft });
  };
  const go = (dir) => setAnchor(M.shift(view, anchor, dir));
  const pickDay = (d, v) => { if (v) { setAnchor(d); setView(v); } jumpTo(d); setRail(false); };
  const [vis, setVis] = useState(null);
  const onMonth = (m, lo, hi) => { setVis(m); setAnchor((a) => [jump.day, today, a].find((d) => d >= lo && d <= hi) ?? `${m}-01`); };
  const monthVis = view === 'month' && vis ? `${vis}-01` : null;

  /** 끌어 옮기기·늘리기 — 상세 패널의 저장과 같은 값으로 쓴다. 반복 일정은 범위를 묻고, 한 건은 바로 저장하고 '되돌리기'를 준다 */
  const moveEvent = async (o, how) => {
    const before = M.draftOf(o);
    const row = M.rowOf(how.end != null ? resizedDraft(before, how.end) : M.movedDraft(before, o, how));
    if (o.series) { setAsk({ kind: 'save', occ: o, row }); return; }
    const full = (r) => ({ ...r, exdates: o.exdates ?? [], parent_id: o.parent_id, recur_on: o.recur_on, rrule: o.parent_id ? null : r.rrule });
    try { await writeEvent('save', full(row)); say(T('cal.moved'), () => writeEvent('save', full(M.rowOf(before))).catch(fail)); } catch (e) { fail(e); }
  };
  const props = { items: occ, today, now, colorOf, holidays, phone, onOpen: open, onCreate: create, onMove: phone ? undefined : moveEvent, agentName };

  const periodTitle = () => {
    const a = monthVis ?? anchor;
    if (view === 'day') return fmtDay(a, { year: phone ? undefined : 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
    if (view === 'week') { const w = M.weekDays(a); return new Intl.DateTimeFormat(locale, { year: phone ? undefined : 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).formatRange(new Date(`${w[0]}T00:00:00Z`), new Date(`${w[6]}T00:00:00Z`)); }
    if (view === 'list') { const [x, y] = M.windowOf('list', a); return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).formatRange(new Date(`${x}T00:00:00Z`), new Date(`${M.addDays(y, -1)}T00:00:00Z`)); }
    return fmtDay(a, { year: 'numeric', month: 'long' });
  };

  return (
    <div ref={box} className={`cal${phone ? ' phone' : ''}${rail ? ' rail-open' : ''}`}>
      <aside className="cal-rail" aria-label={T('cal.rail')}>
        <button type="button" className="btn btn-primary cal-create" onClick={() => { setRail(false); create(); }}><Icon name="plus" size={14} />{T('cal.create')}</button>
        <MiniMonth anchor={monthVis ?? anchor} on={view === 'month' ? jump.day : anchor} today={today} holidays={holidays} onPick={(d) => pickDay(d)} />
        <CalendarList calendars={calendars} accounts={accounts} off={off} toggle={toggle} missing={data.missing && !sample} ws={ws} />
      </aside>
      {rail && <div className="cal-scrim" onClick={() => setRail(false)} />}
      <section className="cal-main">
        <div className="cal-bar">
          {phone && <button type="button" className="cal-icon" aria-label={T('cal.rail')} aria-expanded={rail} onClick={() => setRail(!rail)}><Icon name="menu" size={16} /></button>}
          <button type="button" className="btn sm cal-pill" onClick={() => (view === 'month' ? jumpTo(today) : setAnchor(today))}>{T('cal.today')}</button>
          {view !== 'month' && <span className="cal-nav">
            <button type="button" className="cal-icon" aria-label={T('cal.prev')} onClick={() => go(-1)}><Icon name="chevronRight" size={15} style={{ transform: 'rotate(180deg)' }} /></button>
            <button type="button" className="cal-icon" aria-label={T('cal.next')} onClick={() => go(1)}><Icon name="chevronRight" size={15} /></button>
          </span>}
          <h2 className="cal-title" aria-live="polite">{periodTitle()}</h2>
          {sample && <span className="cal-badge" title={T('cal.sampleNote')}>{T('cal.sample')}</span>}
          {data.loading && <span className="cal-dim" role="status">{T('cal.loading')}</span>}
          {data.error && <span className="cal-err" role="alert">{T(data.error)} <button type="button" className="cal-link" onClick={() => refreshEvents().catch(() => {})}>{T('cal.retry')}</button></span>}
          <span className="cal-tools">
            <Dropdown label={T('cal.view')} value={view} options={VIEWS.map((v) => ({ value: v, label: T(`cal.v.${v}`) }))} onChange={setView} />
            <Dropdown label={T('cal.colorBy')} value={colorBy} options={['calendar', 'category', 'agent'].map((v) => ({ value: v, label: T(`cal.c.${v}`) }))} onChange={(k) => { setColorBy(k); setPref('color', k); }} />
            {phone && <button type="button" className="cal-icon" aria-label={T('cal.create')} onClick={() => create()}><Icon name="plus" size={16} /></button>}
          </span>
        </div>
        <div className={`cal-body v-${view}`}>
          {view === 'month' && <ScrollMonth {...props} off={off} start={anchor} jump={jump} onMonth={onMonth} onDay={(d, v) => (v ? pickDay(d, v) : (setAnchor(d), setDayList(d)))} />}
          {(view === 'week' || view === 'day') && <TimeGrid {...props} days={view === 'week' ? M.weekDays(anchor) : [anchor]} onDay={(d) => pickDay(d, 'day')} />}
          {view === 'list' && <ListView {...props} from={from} to={to} calName={calName} />}
        </div>
      </section>
      {dayList && <DayModal day={dayList} {...props} calName={calName} onClose={() => setDayList(null)} onOpen={(o) => { setDayList(null); open(o); }} />}
      {quick && <QuickCreate draft={quick} calName={calName} onClose={() => setQuick(null)} onMore={(d) => { setQuick(null); setSheet({ draft: d }); }} onSaved={() => say(T('cal.saved'))} onFail={fail} />}
      {sheet && <EventSheet key={sheet.occ?.key ?? sheet.draft?.id} init={sheet} calendars={writableCals} calName={calName} agentName={agentName} onClose={() => setSheet(null)} onAsk={setAsk} onSaved={() => say(T('cal.saved'))} onFail={fail} />}
      {ask && <AskScope ask={ask} onClose={() => setAsk(null)} onDone={(k) => { setAsk(null); setSheet(null); say(T(k === 'delete' ? 'cal.deleted' : 'cal.saved')); }} onFail={fail} />}
      {toast && <div className="cal-toast" role="status"><span>{toast.text}</span>{toast.undo && <button type="button" className="cal-link" onClick={() => { const u = toast.undo; setToast(null); u(); }}>{T('cal.undo')}</button>}</div>}
    </div>
  );
}

/* ── 작은 드롭다운(보기·색) — 오피스 Dropdown·에이미 Select와 같은 알약 단추 + 띄운 목록 ── */
function Dropdown({ label, value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key); };
  }, [open]);
  const cur = options.find((o) => o.value === value);
  return (
    <span className="cal-dd" ref={ref}>
      <button type="button" className="btn sm cal-pill" aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${cur?.label ?? ''}`} onClick={() => setOpen((v) => !v)}>
        <span className="cal-dd-label">{label}</span>{cur?.label}<Icon name="chevron" size={12} />
      </button>
      {open && <div className="cal-dd-menu" role="listbox" aria-label={label}>
        {options.map((o) => <button key={o.value} type="button" role="option" aria-selected={o.value === value} className="cal-dd-item" onClick={() => { onChange(o.value); setOpen(false); }}>
          <span>{o.label}</span>{o.value === value && <Icon name="check" size={13} />}
        </button>)}
      </div>}
    </span>
  );
}

/* ── 왼쪽 레일 ── */
function MiniMonth({ anchor, on, today, holidays, onPick }) {
  const { T, fmtDay } = useCal();
  const [month, setMonth] = useState(anchor);
  useEffect(() => { setMonth(anchor); }, [anchor]);
  const grid = M.monthGrid(month), cur = M.monthOf(month);
  return (
    <div className="cal-mini">
      <div className="cal-mini-head">
        <strong>{fmtDay(month, { year: 'numeric', month: 'long' })}</strong>
        <button type="button" className="cal-icon sm" aria-label={T('cal.prevMonth')} onClick={() => setMonth(M.addMonths(month, -1))}><Icon name="chevronRight" size={13} style={{ transform: 'rotate(180deg)' }} /></button>
        <button type="button" className="cal-icon sm" aria-label={T('cal.nextMonth')} onClick={() => setMonth(M.addMonths(month, 1))}><Icon name="chevronRight" size={13} /></button>
      </div>
      <div className="cal-mini-grid">
        {grid.slice(0, 7).map((d) => <span key={d} className="cal-mini-wd" aria-hidden="true">{fmtDay(d, { weekday: 'narrow' })}</span>)}
        {grid.map((d) => {
          const red = holidays && M.holidaysOn(d).some((h) => h.off);
          return <button key={d} type="button" className={`cal-mini-day${M.monthOf(d) !== cur ? ' out' : ''}${d === today ? ' today' : ''}${d === on ? ' on' : ''}${red || M.weekday(d) === 6 ? ' red' : ''}`}
            aria-label={fmtDay(d, { month: 'long', day: 'numeric', weekday: 'long' })} aria-current={d === today ? 'date' : undefined} onClick={() => onPick(d)}>{Number(d.slice(8))}</button>;
        })}
      </div>
    </div>
  );
}

/** 캘린더 목록 — 내 일정 + 연결한 계정마다 그 계정의 캘린더(에이미 「계정 제목 · 캘린더 줄」). 줄 앞 네모는 그 캘린더 색 */
function CalendarList({ calendars, accounts, off, toggle, missing, ws }) {
  const { T } = useCal();
  const local = calendars.filter((c) => c.kind !== 'google');
  const groups = new Map();
  for (const c of calendars.filter((x) => x.kind === 'google')) groups.set(c.account ?? '', [...(groups.get(c.account ?? '') ?? []), c]);
  const color = (c) => (Number.isInteger(c.color) ? c.color % M.EV_COLORS : M.hashIndex(`k:${c.id}`, M.EV_COLORS));
  const row = (c, label, plain = false) => {
    const on = !off.has(c.id);
    return <button key={c.id} type="button" role="checkbox" aria-checked={on} className="cal-check" onClick={() => toggle(c.id)} style={plain ? undefined : { '--ev': `var(--ev-${color(c)})` }}>
      <span className={`cal-box${plain ? ' plain' : ''}`} aria-hidden="true">{on && <Icon name="check" size={11} strokeWidth={2.4} />}</span><span className="cal-check-text">{label}</span>
    </button>;
  };
  const connect = async (account) => {
    const url = await connectAccount(account);
    if (url) {
      if (isTauriApp()) import('@tauri-apps/plugin-opener').then((m) => m.openUrl(url)).catch(() => window.open(url, '_blank', 'noopener'));
      else window.open(url, '_blank', 'noopener');
    } else window.location.href = `/c/${ws}/settings?tab=connectors`;
  };
  return <>
    <section className="cal-cals">
      <h4>{T('cal.calendars')}</h4>
      {(local.length ? local : [{ id: 'local', kind: 'local', color: 0 }]).map((c) => row(c, T('cal.cal.local')))}
      {[...groups].map(([acct, list]) => {
        const a = accounts.find((x) => x.email === acct);
        return <div key={acct} className="cal-acct">
          <h4 className="cal-account" title={acct}>{acct}</h4>
          {a && a.status !== 'connected' && <p className="cal-why">{T('cal.account.expired')} · <button type="button" className="cal-link" onClick={() => connect(acct)}>{T('cal.account.reconnect')}</button></p>}
          {list.map((c) => row(c, c.name))}
        </div>;
      })}
      {missing
        ? <div className="cal-connect"><strong>{T('cal.connect.title')}</strong><p>{T('cal.connect.body')}</p><button type="button" className="btn sm cal-pill" onClick={() => connect()}><Icon name="plug" size={13} />{T('cal.connect.go')}</button></div>
        : <button type="button" className="cal-add" onClick={() => connect()}><Icon name="plus" size={13} />{T('cal.connect.add')}</button>}
    </section>
    <section className="cal-cals">
      <h4>{T('cal.overlays')}</h4>
      {row({ id: 'holidays' }, T('cal.holidays'), true)}
    </section>
  </>;
}

/* ── 칩 — 일정 색은 연한 면(막대)·점(시간 일정). 왼쪽 색 띠는 쓰지 않는다 ── */
const evStyle = (i) => (i == null ? undefined : { '--ev': `var(--ev-${i})` });
function Chip({ o, colorOf, onOpen, bar, compact, onMove, agentName }) {
  const { fmtTime, whenText } = useCal();
  const color = colorOf(o);
  const label = `${o.title}, ${whenText(o)}`;
  return (
    <button type="button" className={`cal-chip${bar ? ' bar' : ''}${color == null ? ' neutral' : ''}`} style={evStyle(color)} aria-label={label} title={label}
      onClick={(e) => { e.stopPropagation(); onOpen(o); }} onPointerDown={dragStart(o, { mode: 'day', onMove })}>
      {!bar && <span className="cal-dot" />}
      {!bar && !compact && <span className="cal-chip-time">{fmtTime(o.start)}</span>}
      {o.crew && <span className="cal-agent" title={agentName?.(o.crew)}><Avatar name={agentName?.(o.crew) ?? o.crew} sm /></span>}
      <span className="cal-chip-title">{o.title}</span>
    </button>
  );
}

function DateHead({ day, today, holidays, onClick, small }) {
  const { T, fmtDay } = useCal();
  const hs = holidays ? M.holidaysOn(day) : [];
  const red = hs.some((h) => h.off) || M.weekday(day) === 6;
  return <span className="cal-date">
    <button type="button" className={`cal-num${day === today ? ' today' : ''}${red ? ' red' : ''}`} aria-label={fmtDay(day, { month: 'long', day: 'numeric', weekday: 'long' })} onClick={(e) => { e.stopPropagation(); onClick?.(day); }}>{small ?? Number(day.slice(8))}</button>
    {hs.map((h) => <small key={h.name} className={`cal-holi${h.off ? ' off' : ''}`}>{holidayName(h.name, T)}</small>)}
  </span>;
}

/* ── 월 보기 ── */
/** 한 주(7칸) — 배경 칸(누르면 만들기·좁은 폭은 하루 목록) + 날짜 머리 + 줄(lane)에 놓은 칩, 넘치면 '+n개 더' */
function WeekRow({ week, cur, items, today, colorOf, holidays, phone, onOpen, onCreate, onDay, onMove, agentName, style, firsts = false }) {
  const { T, fmtDay } = useCal();
  const segs = [];
  for (const o of items) {
    const [a, b] = M.spanOf(o);
    if (b < week[0] || a > week[6]) continue;
    const bar = M.isBar(o);
    segs.push({ key: o.key, o, bar, a: Math.max(0, M.dayDiff(week[0], a)), b: bar ? Math.min(6, M.dayDiff(week[0], b)) : Math.max(0, M.dayDiff(week[0], a)) });
  }
  const lanes = M.packLanes(segs);
  const hidden = week.map((_, i) => segs.filter((s) => lanes.get(s.key) >= MAX_LANES && s.a <= i && i <= s.b).length);
  return (
    <div className="cal-week" style={style}>
      <div className="cal-wbg">
        {week.map((d) => <button key={d} type="button" tabIndex={-1} aria-hidden="true" data-day={d} className={`cal-cell${M.monthOf(d) !== cur ? ' out' : ''}`} onClick={() => (phone ? onDay(d) : onCreate({ day: d, allDay: true }))} />)}
      </div>
      <div className="cal-wfg">
        {week.map((d, i) => <div key={d} className={`cal-mdate${M.monthOf(d) !== cur ? ' out' : ''}`} style={{ gridColumn: i + 1 }}><DateHead day={d} today={today} holidays={holidays && !phone} small={firsts && !phone && d.endsWith('-01') ? fmtDay(d, { month: 'short', day: 'numeric' }) : undefined} onClick={(x) => (phone ? onDay(x) : onDay(x, 'day'))} /></div>)}
        {phone ? week.map((d, i) => {
          const here = segs.filter((s) => s.a <= i && i <= s.b);
          return here.length > 0 && <span key={d} className="cal-dots" style={{ gridColumn: i + 1, gridRow: 2 }} aria-label={T('cal.nItems', { n: here.length })}>
            {here.slice(0, 4).map((s) => { const c = colorOf(s.o); return <span key={s.key} className={`cal-dot${c == null ? ' neutral' : ''}`} style={evStyle(c)} />; })}
          </span>;
        }) : segs.filter((s) => lanes.get(s.key) < MAX_LANES).map((s) => (
          <div key={s.key} className="cal-slot" style={{ gridColumn: `${s.a + 1} / ${s.b + 2}`, gridRow: lanes.get(s.key) + 2 }}><Chip o={s.o} bar={s.bar} colorOf={colorOf} onOpen={onOpen} onMove={onMove} agentName={agentName} /></div>
        ))}
        {!phone && hidden.map((n, i) => n > 0 && <button key={i} type="button" className="cal-more" style={{ gridColumn: i + 1, gridRow: MAX_LANES + 2 }} onClick={() => onDay(week[i])}>{T('cal.more', { n })}</button>)}
      </div>
    </div>
  );
}
function WeekHead({ week, phone }) {
  const { fmtDay } = useCal();
  return <div className="cal-mhead" aria-hidden="true">{week.map((d) => <span key={d} className={M.weekday(d) === 6 ? 'red' : ''}>{fmtDay(d, { weekday: phone ? 'narrow' : 'short' })}</span>)}</div>;
}

/** 연속 월 보기 — 앞뒤 10년(주)을 한 줄로 두고 보이는 주 근처(앞뒤 BUF주)만 그린다. 주 높이는 보이는 높이를 홀수 주로 나눈 값이라
 *  멈춤(scroll-snap)과 '가운데 주'가 모두 주 경계에 붙는다. 일정은 스크롤이 멈춘 뒤 보이는 주의 달 격자 창만 읽는다(api.mjs 창 캐시 재사용). */
const SPAN = 520, BUF = 4, SETTLE = 160;
function ScrollMonth({ off, start, jump, onMonth, phone, ...props }) {
  const { fmtDay } = useCal();
  const ref = useRef(null);
  const [base, setBase] = useState(() => M.addDays(M.mondayOf(start), -SPAN * 7));
  const total = SPAN * 2 + 1;
  const [fit, setFit] = useState(null);
  const [top, setTop] = useState(SPAN), [settled, setSettled] = useState(null), [month, setMonth] = useState(M.monthOf(start));
  const pos = useRef(null);
  const want = useRef({ day: start, smooth: false }), seen = useRef(jump.seq);
  const reduce = useMemo(() => prefersReducedMotion(), []);

  useLayoutEffect(() => {
    const el = ref.current;
    const measure = () => setFit((f) => { const next = M.weekFit(el.clientHeight, phone ? 58 : 124); return f && f.n === next.n && f.h === next.h ? f : next; });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone]);
  if (jump.seq !== seen.current) { seen.current = jump.seq; want.current = { day: jump.day, smooth: true }; }
  useLayoutEffect(() => { if (fit && ref.current && pos.current != null && !want.current) ref.current.scrollTop = pos.current * fit.h; }, [fit]);
  const [goal, setGoal] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current, w = want.current;
    if (!fit || !el || !w) return;
    const i = M.dayDiff(base, M.mondayOf(w.day)) / 7;
    if (i < BUF * 2 || i > total - BUF * 2) { setBase(M.addDays(M.mondayOf(w.day), -SPAN * 7)); return; }
    const ti = i - (fit.n - 1) / 2;
    w.far ??= reduce || !w.smooth || Math.abs(ti - el.scrollTop / fit.h) > fit.n * 3;
    if (goal !== ti || (w.far && top !== ti)) { setGoal(ti); if (w.far) setTop(ti); return; }
    want.current = null;
    if (w.far) { el.scrollTop = ti * fit.h; sync(); } else el.scrollTo({ top: ti * fit.h, behavior: 'smooth' });
  });
  const frame = useRef(0), idle = useRef(0);
  const sync = () => {
    const el = ref.current;
    if (!el || !fit) return;
    const st = el.scrollTop, i = Math.floor(st / fit.h);
    pos.current = st / fit.h;
    setTop(i);
    setMonth(M.dominantMonth(base, st, fit.h, fit.n * fit.h));
    clearTimeout(idle.current);
    idle.current = setTimeout(() => { setSettled(i); if (!want.current) setGoal(null); }, SETTLE);
  };
  const onScroll = () => { if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; sync(); }); };
  useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(idle.current); }, []);

  const n = fit?.n ?? 5, h = fit?.h ?? 124;
  useEffect(() => { if (settled != null) onMonth(month, M.addDays(base, settled * 7), M.addDays(base, (settled + n) * 7 - 1)); }, [month, settled, base, n]);
  const i0 = Math.max(0, Math.min(top, goal ?? top) - BUF), i1 = Math.min(total - 1, Math.max(top, goal ?? top) + n + BUF);
  const fetchWins = useMemo(() => (settled == null ? [] : M.weekWindows(base, Math.max(0, settled - 1), Math.min(total - 1, settled + n))), [base, settled, n]);
  const showWins = useMemo(() => M.weekWindows(base, i0, i1), [base, i0, i1]);
  const data = useEventWindows(fetchWins, showWins);
  const lo = M.addDays(base, i0 * 7), hi = M.addDays(base, (i1 + 1) * 7);
  const occ = useMemo(() => M.expand(data.events, M.kstStart(lo) - 86400e3, M.kstStart(hi) + 86400e3).filter((o) => !off.has(o.calendar_id ?? 'local')), [data.events, off, lo, hi]);
  const weeks = [];
  for (let i = i0; i <= i1; i++) { const d0 = M.addDays(base, i * 7); weeks.push([i, Array.from({ length: 7 }, (_, k) => M.addDays(d0, k))]); }
  return (
    <div className="cal-month scroll">
      <WeekHead week={weeks[0][1]} phone={phone} />
      <div ref={ref} className="cal-mscroll" tabIndex={0} aria-label={fmtDay(`${month}-01`, { year: 'numeric', month: 'long' })} onScroll={onScroll}>
        <div className="cal-mtrack" style={{ height: total * h }}>
          {weeks.map(([i, week]) => <WeekRow key={week[0]} week={week} cur={month} {...props} items={occ} phone={phone} firsts style={{ top: i * h, height: h }} />)}
        </div>
      </div>
    </div>
  );
}

/* ── 주·일 보기 ── */
function TimeGrid({ days, items, today, now, colorOf, holidays, onOpen, onCreate, onDay, onMove, agentName }) {
  const { T, lang, fmtDay, whenText } = useCal();
  const scroll = useRef(null);
  const cols = { gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` };
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = Math.max(0, (new Date().getHours() - 1.5) * HOUR); }, [days.length]);
  const bars = [], timed = days.map(() => []);
  for (const o of items) {
    const [a, b] = M.spanOf(o);
    if (b < days[0] || a > days.at(-1)) continue;
    if (M.isBar(o)) { bars.push({ key: o.key, o, a: Math.max(0, M.dayDiff(days[0], a)), b: Math.min(days.length - 1, M.dayDiff(days[0], b)) }); continue; }
    days.forEach((d, i) => {
      const s0 = M.localStart(d), s1 = M.localStart(M.addDays(d, 1));
      if (o.start < s1 && o.end > s0) timed[i].push({ o, key: o.key, start: Math.max(0, (o.start - s0) / 60e3), end: Math.min(1440, (o.end - s0) / 60e3) });
    });
  }
  const lanes = M.packLanes(bars), laneN = Math.max(1, ...[...lanes.values()].map((n) => n + 1));
  const slot = (e, d) => {
    const r = e.currentTarget.getBoundingClientRect();
    onCreate({ day: d, min: Math.min(23 * 60 + 30, Math.floor(((e.clientY - r.top) / HOUR) * 2) * 30) });
  };
  const nowMin = (now - M.localStart(M.localDay(now))) / 60e3;
  return (
    <div className="cal-tg">
      <div className="cal-tg-head" style={cols}>
        <span />
        {days.map((d) => <div key={d} className={`cal-tg-day${d === today ? ' is-today' : ''}`}>
          <small>{fmtDay(d, { weekday: 'short' })}</small>
          <DateHead day={d} today={today} holidays={holidays} onClick={onDay} />
        </div>)}
      </div>
      <div className="cal-tg-all" style={{ ...cols, gridTemplateRows: `repeat(${laneN}, 24px)` }}>
        <small className="cal-tg-label" style={{ gridRow: `1 / ${laneN + 1}` }}>{T('cal.allDay')}</small>
        {days.map((d, i) => <button key={d} type="button" tabIndex={-1} aria-hidden="true" data-day={d} className="cal-cell" style={{ gridColumn: i + 2, gridRow: `1 / ${laneN + 1}` }} onClick={() => onCreate({ day: d, allDay: true })} />)}
        {bars.map((s) => <div key={s.key} className="cal-slot" style={{ gridColumn: `${s.a + 2} / ${s.b + 3}`, gridRow: lanes.get(s.key) + 1 }}><Chip o={s.o} bar colorOf={colorOf} onOpen={onOpen} onMove={onMove} agentName={agentName} /></div>)}
      </div>
      <div ref={scroll} className="cal-tg-scroll">
        <div className="cal-tg-grid" style={{ ...cols, height: 24 * HOUR }}>
          <div className="cal-hours">{Array.from({ length: 23 }, (_, h) => <small key={h} style={{ top: (h + 1) * HOUR }}>{new Date(2000, 0, 1, h + 1).toLocaleTimeString(lang === 'en' ? 'en-US' : 'ko-KR', { hour: 'numeric' })}</small>)}</div>
          {days.map((d, i) => {
            const pos = M.layoutDay(timed[i]);
            return <div key={d} className="cal-tg-col" data-day={d} onClick={(e) => slot(e, d)}>
              {timed[i].map((x) => {
                const { col, cols: n } = pos.get(x.key), color = colorOf(x.o), short = x.end - x.start < 45;
                const resize = onMove && x.o.can_edit && x.end === (x.o.end - M.localStart(d)) / 60e3; // 끝이 이 칸 안에 있는 블록만 늘린다
                return <button key={x.key} type="button" className={`cal-block${color == null ? ' neutral' : ''}${short ? ' short' : ''}`} style={{ top: (x.start / 60) * HOUR, height: Math.max(18, ((x.end - x.start) / 60) * HOUR - 2), left: `${(col / n) * 100}%`, width: `calc(${100 / n}% - 3px)`, ...(evStyle(color) ?? {}) }}
                  aria-label={`${x.o.title}, ${whenText(x.o)}`} onClick={(e) => { e.stopPropagation(); onOpen(x.o); }} onPointerDown={dragStart(x.o, { mode: 'time', hour: HOUR, onMove })}>
                  <strong>{x.o.crew && <span className="cal-agent"><Avatar name={agentName?.(x.o.crew) ?? x.o.crew} sm /></span>}{x.o.title}</strong>
                  <small>{whenText(x.o)}{x.o.location && !short ? ` · ${x.o.location}` : ''}</small>
                  {resize && <span className="cal-resize" aria-hidden="true" onPointerDown={dragStart(x.o, { mode: 'resize', hour: HOUR, onMove })} onClick={(e) => e.stopPropagation()} />}
                </button>;
              })}
              {d === today && <span className="cal-now" style={{ top: (nowMin / 60) * HOUR }} aria-hidden="true" />}
            </div>;
          })}
        </div>
      </div>
    </div>
  );
}

/* ── 목록·하루 목록 ── */
function Row({ o, colorOf, onOpen, calName, agentName }) {
  const { whenText } = useCal();
  const color = colorOf(o);
  const where = [calName(o.calendar_id ?? 'local'), o.location].filter(Boolean).join(' · ');
  return (
    <button type="button" className="cal-row" onClick={() => onOpen(o)}>
      <span className={`cal-dot${color == null ? ' neutral' : ''}`} style={evStyle(color)} />
      <span className="cal-row-main">
        <span className="cal-row-top"><span className="cal-row-when">{whenText(o)}</span><span className="cal-row-title">{o.title}</span></span>
        {where && <small>{where}</small>}
      </span>
      {o.crew && <span className="cal-agent" title={agentName?.(o.crew)}><Avatar name={agentName?.(o.crew) ?? o.crew} sm /></span>}
    </button>
  );
}
function ListView({ items, from, to, today, holidays, onOpen, colorOf, calName, agentName }) {
  const { T, fmtDay } = useCal();
  const days = M.byDay(items, from, to);
  if (!days.length) return <p className="cal-empty">{T('cal.listEmpty')}</p>;
  return <div className="cal-list">
    {days.map(([d, list]) => {
      const hs = holidays ? M.holidaysOn(d) : [], red = hs.some((h) => h.off) || M.weekday(d) === 6;
      return <section key={d} className="cal-list-day">
        <h3 className={red ? 'red' : ''}>{fmtDay(d, { month: 'long', day: 'numeric', weekday: 'short' })}{d === today && <span className="cal-badge">{T('cal.today')}</span>}{hs.map((h) => <small key={h.name} className={`cal-holi${h.off ? ' off' : ''}`}>{holidayName(h.name, T)}</small>)}</h3>
        {list.map((o) => <Row key={o.key} o={o} colorOf={colorOf} onOpen={onOpen} calName={calName} agentName={agentName} />)}
      </section>;
    })}
  </div>;
}

/* ── 띄운 창 — 가운데 모달·오른쪽 패널(오피스 Modal·Sheet와 같은 틀, Argo 카드 면) ── */
function Modal({ title, width = 420, onClose, footer, children }) {
  const titleId = useId();
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="cal-overlay" onClick={onClose}>
    <div className="card card-float cal-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ width: `min(${width}px, 100%)` }} onClick={(e) => e.stopPropagation()}>
      <div className="cal-modal-head"><strong id={titleId}>{title}</strong></div>
      <div className="cal-modal-body">{children}</div>
      {footer && <div className="cal-modal-foot">{footer}</div>}
    </div>
  </div>;
}
function Sheet({ title, onClose, footer, children }) {
  const { T } = useCal();
  const titleId = useId();
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="cal-overlay sheet" onClick={onClose}>
    <aside className="card card-float cal-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
      <div className="cal-modal-head"><strong id={titleId}>{title}</strong><button type="button" className="btn sm cal-pill" onClick={onClose}>{T('cal.close')}</button></div>
      <div className="cal-sheet-body">{children}</div>
      {footer && <div className="cal-modal-foot">{footer}</div>}
    </aside>
  </div>;
}

function DayModal({ day, items, colorOf, holidays, onOpen, onCreate, onClose, calName, agentName }) {
  const { T, fmtDay } = useCal();
  const list = M.byDay(items, day, M.addDays(day, 1))[0]?.[1] ?? [];
  const hs = holidays ? M.holidaysOn(day) : [];
  return <Modal title={fmtDay(day, { month: 'long', day: 'numeric', weekday: 'long' })} onClose={onClose}
    footer={<><button type="button" className="btn sm cal-pill" onClick={onClose}>{T('cal.close')}</button><button type="button" className="btn btn-primary sm cal-pill" onClick={() => { onClose(); onCreate({ day, allDay: false, min: 9 * 60 }); }}><Icon name="plus" size={13} />{T('cal.create')}</button></>}>
    {hs.length > 0 && <p className="cal-day-holi">{hs.map((h) => <span key={h.name} className={`cal-holi${h.off ? ' off' : ''}`}>{holidayName(h.name, T)}</span>)}</p>}
    {list.length ? <div className="cal-list tight">{list.map((o) => <Row key={o.key} o={o} colorOf={colorOf} onOpen={onOpen} calName={calName} agentName={agentName} />)}</div> : <p className="cal-empty">{T('cal.dayEmpty')}</p>}
  </Modal>;
}

function QuickCreate({ draft, calName, onClose, onMore, onSaved, onFail }) {
  const { T, fmtDay, fmtTime } = useCal();
  const [d, setD] = useState(draft), [busy, setBusy] = useState(false);
  const formId = useId();
  const save = async (e) => {
    e.preventDefault();
    if (busy || M.problem(d)) return;
    setBusy(true);
    try { await writeEvent('save', M.rowOf(d)); onClose(); onSaved(); } catch (err) { onFail(err); } finally { setBusy(false); }
  };
  const date = fmtDay(d.startDay, { month: 'long', day: 'numeric', weekday: 'short' });
  const when = d.all_day ? `${date} · ${T('cal.allDay')}` : `${date} · ${fmtTime(M.localAt(d.startDay, d.startTime))} – ${fmtTime(M.localAt(d.endDay, d.endTime))}`;
  return <Modal title={T('cal.quick')} width={400} onClose={onClose} footer={<>
    <button type="button" className="btn sm cal-pill ghost" onClick={() => onMore(d)}>{T('cal.details')}</button>
    <span className="cal-spacer" />
    <button type="button" className="btn sm cal-pill" onClick={onClose}>{T('cal.cancel')}</button>
    <button type="submit" form={formId} className="btn btn-primary sm cal-pill" disabled={busy || !d.title.trim()}>{busy ? <Spinner size={12} /> : T('cal.save')}</button></>}>
    <form id={formId} className="cal-quick" onSubmit={save}>
      <input className="cal-input big" autoFocus maxLength={200} value={d.title} placeholder={T('cal.titleHint')} aria-label={T('cal.f.title')} onChange={(e) => setD({ ...d, title: e.target.value })} />
      <p className="cal-dim">{when}</p>
      <p className="cal-dim">{calName(d.cal)}</p>
    </form>
  </Modal>;
}

/** 일정 상세·만들기 오른쪽 패널 */
function EventSheet({ init, calendars, calName, agentName, onClose, onAsk, onSaved, onFail }) {
  const { T, fmtDay } = useCal();
  const o = init.occ ?? null, series = o?.series ?? null;
  const [d, setD] = useState(() => (o ? M.draftOf(o) : init.draft));
  const [busy, setBusy] = useState(false);
  const formId = useId(), listId = useId();
  const canEdit = !o || o.can_edit !== false;
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const err = M.problem(d);
  const cals = calendars.map((c) => ({ id: c.id, label: c.kind === 'local' ? T('cal.cal.local') : `${c.name}${c.account ? ` · ${c.account}` : ''}` }));
  if (o?.calendar_id && !cals.some((c) => c.id === o.calendar_id)) cals.push({ id: o.calendar_id, label: calName(o.calendar_id) });

  const submit = async (e) => {
    e.preventDefault();
    if (busy || err || !canEdit) return;
    if (series) { onAsk({ kind: 'save', occ: o, row: M.rowOf(d) }); return; }
    setBusy(true);
    try {
      const row = M.rowOf(d);
      await writeEvent('save', o ? { ...row, exdates: o.exdates ?? [], parent_id: o.parent_id, recur_on: o.recur_on, rrule: o.parent_id ? null : row.rrule } : row);
      onSaved(); onClose();
    } catch (x) { onFail(x); } finally { setBusy(false); }
  };
  const title = !o ? T('cal.new') : canEdit ? T('cal.edit') : T('cal.view.title');
  return <Sheet title={title} onClose={onClose} footer={<>
    {o && canEdit && <button type="button" className="btn sm cal-pill cal-del" onClick={() => onAsk({ kind: 'delete', occ: o })}><Icon name="trash" size={13} />{T('cal.delete')}</button>}
    <span className="cal-spacer" />
    <button type="button" className="btn sm cal-pill" onClick={onClose}>{canEdit ? T('cal.cancel') : T('cal.close')}</button>
    {canEdit && <button type="submit" form={formId} className="btn btn-primary sm cal-pill" disabled={busy || !!err}>{busy ? <Spinner size={12} /> : T('cal.save')}</button>}</>}>
    {o?.crew && <div className="cal-by"><Avatar name={agentName(o.crew)} sm /><span>{T('cal.byAgent', { name: agentName(o.crew) || T('cal.agent') })}</span></div>}
    {!canEdit && <p className="cal-note">{T('cal.readOnly')}</p>}
    <form id={formId} className="cal-form" onSubmit={submit}>
      <fieldset disabled={!canEdit}>
        <label className="cal-field"><span>{T('cal.f.title')}</span><input className="cal-input" maxLength={200} value={d.title} placeholder={T('cal.titleHint')} onChange={(e) => set({ title: e.target.value })} /></label>
        <label className="cal-switch"><input type="checkbox" role="switch" checked={d.all_day} onChange={(e) => set({ all_day: e.target.checked })} /><span className="cal-switch-track" aria-hidden="true" /><span>{T('cal.allDay')}</span></label>
        <div className="cal-when">
          <label className="cal-field"><span>{T('cal.f.start')}</span><span className="cal-dt"><input type="date" className="cal-input" value={d.startDay} onChange={(e) => { const v = e.target.value; if (!v) return; const by = M.dayDiff(d.startDay, v); set({ startDay: v, endDay: M.addDays(d.endDay, by) }); }} />{!d.all_day && <input type="time" className="cal-input" value={d.startTime} onChange={(e) => e.target.value && set({ startTime: e.target.value })} />}</span></label>
          <label className="cal-field"><span>{T('cal.f.end')}</span><span className="cal-dt"><input type="date" className="cal-input" value={d.endDay} onChange={(e) => e.target.value && set({ endDay: e.target.value })} />{!d.all_day && <input type="time" className="cal-input" value={d.endTime} onChange={(e) => e.target.value && set({ endTime: e.target.value })} />}</span></label>
        </div>
        {!o?.parent_id && <div className="cal-repeat">
          <label className="cal-field"><span>{T('cal.f.repeat')}</span><select className="cal-input" value={d.freq} onChange={(e) => set({ freq: e.target.value })}>{['', 'DAILY', 'WEEKLY', 'MONTHLY'].map((f) => <option key={f} value={f}>{T(`cal.r.${f || 'none'}`, { w: fmtDay(d.startDay, { weekday: 'long' }), n: Number(d.startDay.slice(8)) })}</option>)}</select></label>
          {d.freq && <>
            <label className="cal-field"><span>{T('cal.f.interval')}</span><span className="cal-int"><input type="number" className="cal-input" min={1} max={99} value={d.interval} onChange={(e) => set({ interval: Math.min(99, Math.max(1, Number(e.target.value) || 1)) })} /><span className="cal-dim">{T(`cal.unit.${d.freq}`)}</span></span></label>
            <label className="cal-field"><span>{T('cal.f.until')}</span><input type="date" className="cal-input" value={d.until} min={d.startDay} onChange={(e) => set({ until: e.target.value })} /></label>
          </>}
        </div>}
        <label className="cal-field"><span>{T('cal.f.calendar')}</span><select className="cal-input" value={d.cal} disabled={!!o} onChange={(e) => set({ cal: e.target.value })}>{cals.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        <label className="cal-field"><span>{T('cal.f.category')}</span><input className="cal-input" maxLength={40} list={listId} value={d.category} placeholder={T('cal.categoryHint')} onChange={(e) => set({ category: e.target.value })} /><datalist id={listId}>{T('cal.categoryPicks').split(',').map((c) => <option key={c} value={c} />)}</datalist></label>
        <label className="cal-field"><span>{T('cal.f.location')}</span><input className="cal-input" maxLength={200} value={d.location} onChange={(e) => set({ location: e.target.value })} /></label>
        <label className="cal-field"><span>{T('cal.f.note')}</span><textarea className="cal-input area" rows={4} maxLength={4000} value={d.note} onChange={(e) => set({ note: e.target.value })} /></label>
      </fieldset>
      {canEdit && err && d.title.trim() && <p className="cal-err" role="alert">{T(err)}</p>}
    </form>
  </Sheet>;
}

/** 반복 일정 수정·삭제 범위 묻기 / 한 건 삭제 확인 — 한 건 삭제는 ConfirmModal(window.confirm 금지), 반복은 범위 고르기 창 */
function AskScope({ ask, onClose, onDone, onFail }) {
  const { T } = useCal();
  const { kind, occ, row } = ask, series = occ.series;
  const [scope, setScope] = useState('one'), [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      if (kind === 'delete' && !series) await writeEvent('delete', { id: occ.id });
      else if (kind === 'delete') {
        if (scope === 'one') await writeEvent('skip', { id: series.id, day: occ.occ });
        else if (scope === 'all') await writeEvent('delete', { id: series.id });
        else await writeEvent('split', { id: series.id, day: occ.occ });
      } else if (scope === 'one') await writeEvent('save', { ...row, id: newId(), rrule: null, parent_id: series.id, recur_on: occ.occ });
      else if (scope === 'following') await writeEvent('split', { id: series.id, day: occ.occ, next: { ...row, id: newId() } });
      else { // 모든 일정 — 이 회차에서 옮긴 만큼 원본 시작을 옮긴다(길이는 새 값)
        const delta = Date.parse(row.starts_at) - occ.start, s = Date.parse(series.starts_at) + delta, len = Date.parse(row.ends_at) - Date.parse(row.starts_at);
        await writeEvent('save', { ...row, id: series.id, starts_at: new Date(s).toISOString(), ends_at: new Date(s + len).toISOString(), exdates: series.exdates ?? [] });
      }
      onDone(kind);
    } catch (e) { onFail(e); setBusy(false); }
  };
  if (kind === 'delete' && !series) return <ConfirmModal title={T('cal.deleteOne')} description={`${occ.title} — ${T('cal.deleteBody')}`} confirmLabel={T('cal.delete')} busy={busy} onConfirm={run} onClose={onClose} />;
  const title = T(kind === 'delete' ? 'cal.deleteRepeat' : 'cal.saveRepeat');
  return <Modal title={title} width={400} onClose={onClose} footer={<>
    <span className="cal-spacer" />
    <button type="button" className="btn sm cal-pill" onClick={onClose}>{T('cal.cancel')}</button>
    <button type="button" className={`btn sm cal-pill${kind === 'delete' ? ' cal-del' : ' btn-primary'}`} disabled={busy} onClick={run}>{busy ? <Spinner size={12} /> : T(kind === 'delete' ? 'cal.delete' : 'cal.save')}</button></>}>
    <div className="cal-scope" role="radiogroup" aria-label={title}>
      {['one', 'following', 'all'].map((k) => <label key={k} className="cal-radio"><input type="radio" name="scope" checked={scope === k} onChange={() => setScope(k)} /><span>{T(`cal.scope.${k}`)}</span></label>)}
    </div>
  </Modal>;
}
