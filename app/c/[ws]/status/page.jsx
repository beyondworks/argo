'use client';
// 업무 현황 — Lean Office 업무 현황(src/pages/WorkStatus.jsx)과 같은 순서·카드: 요약 칸 3장 → 회신하지 않은 결론 → 확인이 필요한 일 → 지금 일하는 중 → 다음 지시를 기다리는 에이전트.
// 유건 2026-12-09 「lean-office에 있는 '업무 현황'을 '결재 대기' 아래에 넣고 해당 페이지에서 업무 현황 lean-office랑 똑같이 확인 가능하도록 적용해줘.(아르고 에이전트들이 작업하는 현황 실시간으로 확인 가능한 상태)」.
// 갱신: 화면이 보이는 동안 5초마다 /tasks·/approvals를 읽는다(로컬 파일 읽기 — 외부 DB 호출 없음). 탭이 가려지면 멈춘다.
// 결론 「확인」은 지금 이 기기에만 남는다(서버 저장은 백엔드 작업 — 요청함). 6초 안에 되돌릴 수 있다(오피스와 같음).
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Icon, Avatar, Skeleton, api, timeAgo } from '../../../ui';
import { useLang, stageLabel } from '../../../i18n';
import { buildBoard, byKstDay } from './model.mjs';
import { ApprovalQueue } from '../deck-side';

const EVERY = 5000;
const ACK_KEY = (ws) => `argo-status-acked:${ws}`;
const readAcked = (ws) => { try { return new Set(JSON.parse(localStorage.getItem(ACK_KEY(ws)) || '[]')); } catch { return new Set(); } };
const writeAcked = (ws, set) => { try { localStorage.setItem(ACK_KEY(ws), JSON.stringify([...set].slice(-400))); } catch { /* 이번 화면만 */ } };

function Steps({ steps, open, onToggle, t }) {
  return <>
    <div className="wb-prog"><span className="wb-stepn">{t('status.steps', { n: steps.length })}</span></div>
    <button type="button" className="wb-more" aria-expanded={open} onClick={onToggle}>{t(open ? 'status.hideSteps' : 'status.showSteps')}<Icon name="chevron" size={12} className={open ? 'wb-up' : ''} /></button>
    {open && <ol className="wb-steps">{steps.slice(-12).map((x, i, arr) => <li key={i} className={`wb-s ${i === arr.length - 1 ? 'doing' : 'done'}`}>
      <span className="wb-ico" aria-hidden="true">{i === arr.length - 1 ? null : <Icon name="check" size={10} />}</span>
      <span className="wb-st">{stageLabel(t, x.stage, x.detail)}</span>
    </li>)}</ol>}
  </>;
}

export default function StatusPage({ params }) {
  const { ws } = use(params);
  const { t, lang } = useLang();
  const [tasks, setTasks] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [agents, setAgents] = useState([]);
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(true);
  const [opened, setOpened] = useState(() => new Set());
  const [acked, setAcked] = useState(() => new Set());
  const [undo, setUndo] = useState(null); // { ids, timer }
  const [older, setOlder] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => { setAcked(readAcked(ws)); }, [ws]);
  useEffect(() => { api(`/api/companies/${ws}`).then((d) => setAgents(d?.agents ?? [])).catch(() => {}); }, [ws]);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [tk, ap] = await Promise.all([api(`/api/companies/${ws}/tasks`), api(`/api/companies/${ws}/approvals`).catch(() => ({ approvals: [] }))]);
      setTasks(tk); setApprovals(ap?.approvals ?? []); setErr(false);
    } catch { setErr(true); } finally { setBusy(false); }
  }, [ws]);
  useEffect(() => {
    load();
    let id = null;
    const start = () => { if (!id) { id = setInterval(load, EVERY); setLive(true); } };
    const stop = () => { if (id) { clearInterval(id); id = null; setLive(false); } };
    const vis = () => (document.hidden ? stop() : (load(), start()));
    start();
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('argo:refresh', load); window.addEventListener('argo:approvals', load);
    const clock = setInterval(() => tick((n) => n + 1), 15000); // 「n초 전 갱신」 글자만 다시 그린다
    return () => { stop(); clearInterval(clock); document.removeEventListener('visibilitychange', vis); window.removeEventListener('argo:refresh', load); window.removeEventListener('argo:approvals', load); };
  }, [load]);

  const board = useMemo(() => (tasks ? buildBoard(tasks, approvals, agents, { acked }) : null), [tasks, approvals, agents, acked]);
  const toggle = (id) => setOpened((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // 확인 — 바로 줄을 빼고, 6초 되돌리기 창이 지나면 서버에 한 번 쓴다(POST /tasks {ack}, 기기 사이 동기화). 서버가 없으면 이 기기 기억만
  const flushAck = (ids) => { if (ids?.length) api(`/api/companies/${ws}/tasks`, { ack: ids.slice(0, 200) }).catch(() => {}); };
  const ack = (ids) => {
    const next = new Set(acked); ids.forEach((i) => next.add(i)); setAcked(next); writeAcked(ws, next);
    if (undo?.timer) clearTimeout(undo.timer);
    const all = [...(undo?.ids ?? []), ...ids];
    const timer = setTimeout(() => { setUndo(null); flushAck(all); }, 6000);
    setUndo({ ids: all, timer });
  };
  // 화면을 떠날 때 되돌리기 창이 남아 있으면 기다리지 않고 쓴다(오피스 work-status-ack와 같은 동작)
  const undoRef = useRef(null); undoRef.current = undo;
  useEffect(() => () => { const u = undoRef.current; if (u) { clearTimeout(u.timer); flushAck(u.ids); } }, [ws]);
  const undoAck = () => {
    if (!undo) return;
    const next = new Set(acked); undo.ids.forEach((i) => next.delete(i)); setAcked(next); writeAcked(ws, next);
    clearTimeout(undo.timer); setUndo(null);
  };
  const clockText = (ts) => new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' }).format(new Date(ts));
  const dayText = (day) => new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ko-KR', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Seoul' }).format(new Date(`${day}T12:00:00+09:00`));
  const ago = (v) => (v ? timeAgo(typeof v === 'number' ? v : new Date(v).getTime(), lang) : '');

  const head = (
    <div className="ws-title-row">
      <div><h1 className="ws-h1">{t('nav.status')}</h1><p className="ws-sub">{t('status.sub')}</p></div>
      <div className="wb-tools">
        <span className={`wb-live${live ? ' on' : ''}`} title={t(live ? 'status.liveTip' : 'status.pausedTip')}><span className="wb-live-dot" aria-hidden="true" />{t(live ? 'status.live' : 'status.paused')}</span>
        <button type="button" className="btn sm pill" onClick={load} disabled={busy}><Icon name="refresh" size={13} />{t('status.refresh')}</button>
      </div>
    </div>
  );
  if (!board) return <div className="ws-page">{head}{err ? <p className="ws-sub tone-danger">{t('status.loadFail')}</p> : <div className="ws-stats">{[0, 1, 2].map((i) => <Skeleton key={i} h={96} />)}</div>}</div>;

  const { working, waiting, idle, conclusions, stats } = board;
  const SHOWN = 8;
  const rest = older ? 0 : Math.max(0, conclusions.length - SHOWN);
  const rows = rest ? conclusions.slice(-SHOWN) : conclusions;
  const tiles = [
    { k: 'working', n: stats.working, sub: t('status.tile.workingSub', { n: stats.withSteps }) },
    { k: 'waiting', n: stats.waiting, tone: stats.waiting ? 'warn' : '', sub: t('status.tile.waitingSub') },
    { k: 'agents', n: stats.agents - stats.idle, total: stats.agents, sub: t('status.tile.agentsSub', { n: stats.idle }) },
  ];
  return (
    <div className="ws-page">
      {head}
      {err && <p className="ws-sub tone-danger" role="alert">{t('status.loadFail')}</p>}
      <div className="ws-stats" role="status">
        {tiles.map((c) => (
          <div key={c.k} className="ws-tile">
            <span className="ws-tile-label">{t(`status.tile.${c.k}`)}</span>
            <span className={`ws-tile-num${c.tone ? ` wb-${c.tone}` : ''}`}>{c.n}{c.total != null && <small> / {c.total}</small>}</span>
            <span className="ws-tile-sub">{c.sub}</span>
          </div>
        ))}
      </div>

      {conclusions.length > 0 && (
        <section className="wb-sec" aria-labelledby="wb-h-con">
          <div className="wb-h-row"><h2 id="wb-h-con" className="wb-h">{t('status.h.conclusions')}<span className="wb-n">{conclusions.length}</span></h2>
            {conclusions.length > 1 && <button type="button" className="btn sm pill" onClick={() => ack(conclusions.map((c) => c.id))}>{t('status.ackAll')}</button>}</div>
          {rest > 0 && <button type="button" className="wb-more" onClick={() => setOlder(true)}>{t('status.older', { n: rest })}<Icon name="chevron" size={12} /></button>}
          {byKstDay(rows).map((d) => (
            <div key={d.day} className="wb-c-day">
              <h3 className="wb-c-date">{dayText(d.day)}</h3>
              <ul className="wb-cs">{d.items.map((c) => (
                <li key={c.id} className="wb-c">
                  <time className="wb-c-time" dateTime={c.ts}>{clockText(c.ts)}</time>
                  <div className="wb-c-main">
                    <div className="wb-c-who"><Link href={`/c/${ws}/crew/${c.slug}`} className="wb-c-name">{c.name}</Link><span className={`set-badge${c.ok ? '' : ' bad'}`}>{c.ok ? t(c.place) : t('status.failed')}</span></div>
                    <p className="wb-c-body">{c.body || t('status.noText')}</p>
                  </div>
                  <button type="button" className="btn sm pill wb-c-ack" onClick={() => ack([c.id])}><Icon name="check" size={13} />{t('status.ack')}</button>
                </li>
              ))}</ul>
            </div>
          ))}
          {undo && <div className="wb-undo" role="status"><span>{t('status.undoText', { n: undo.ids.length })}</span><button type="button" className="btn sm pill" onClick={undoAck}>{t('status.undo')}</button></div>}
        </section>
      )}
      {!conclusions.length && undo && <div className="wb-undo" role="status"><span>{t('status.undoText', { n: undo.ids.length })}</span><button type="button" className="btn sm pill" onClick={undoAck}>{t('status.undo')}</button></div>}

      {waiting.length > 0 && (
        <section className="wb-sec ws-approvals">{/* 확인이 필요한 일 = 결재 대기 — 결재 화면과 같은 카드(승인·거절이 여기서 바로 된다) */}<ApprovalQueue ws={ws} agents={agents} /></section>
      )}

      <section className="wb-sec" aria-labelledby="wb-h-work">
        <h2 id="wb-h-work" className="wb-h">{t('status.h.working')}<span className="wb-n">{working.length}</span></h2>
        {working.length ? (
          <div className="wb-grid">{working.map((c) => (
            <article key={c.id} className="wb-card">
              <header className="wb-head"><span className="wb-dot on" aria-hidden="true" /><b className="clamp" title={c.name}>{c.name}</b></header>
              <div className="wb-tags"><span className="set-badge">{t(c.place)}</span>{c.startedAt && <span className="wb-since">{t('status.since', { t: ago(c.startedAt) })}</span>}</div>
              <h3 className="wb-title">{stageLabel(t, c.stage, c.detail)}</h3>
              {c.partial && <p className="wb-ask">{c.partial}</p>}
              {c.steps.length > 0 && <Steps steps={c.steps} open={opened.has(c.id)} onToggle={() => toggle(c.id)} t={t} />}
              <footer className="wb-foot"><span>{t('status.updated', { t: ago(c.seen) })}</span><span aria-hidden="true">·</span><Link href={`/c/${ws}/crew/${c.slug}`} className="wb-log">{t('status.openChat')}</Link></footer>
            </article>
          ))}</div>
        ) : <p className="ws-sub">{t('status.noWorking')}</p>}
      </section>

      {idle.length > 0 && (
        <section className="wb-sec" aria-labelledby="wb-h-idle">
          <h2 id="wb-h-idle" className="wb-h">{t('status.h.idle')}<span className="wb-n">{idle.length}</span></h2>
          <div className="wb-chips">{idle.map((c) => (
            <Link key={c.id} href={`/c/${ws}/crew/${c.slug}`} className="wb-chip"><Avatar name={c.name} sm /><span className="clamp">{c.name}</span>{c.seen && <small>{ago(c.seen)}</small>}</Link>
          ))}</div>
        </section>
      )}
    </div>
  );
}
