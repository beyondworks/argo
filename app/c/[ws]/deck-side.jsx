'use client';
// 데크 오른쪽 열(3판, 2026-12-08 유건 「표 1은 권장안대로 하고, 표 2번도 적용해」) — 에이미 홈 오른쪽 열 구성.
//  · 자리 비운 사이(잠자기와 한 묶음, B-4): 내가 없던 동안 한 일을 한 줄로. 보고할 것이 없으면 숨는다.
//  · 결재 대기(B-1): 카드마다 무엇을·누가·왜 + 그 자리에서 승인·거절(알약 단추).
//  · 제안(B-2): 에이전트에게 맡길 만한 다음 일. 단추를 누르면 그 문장이 그 에이전트 대화 입력창에 들어간다(보내지는 않음).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon, Spinner, api, timeAgo } from '../../ui';
import { useLang } from '../../i18n';
import { keepSide } from './split.mjs';
import { approvalExpandDefault, approvalOwnerMayDecide } from '../../lib/approval-display.mjs';

const read = (k) => { try { return JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { return null; } };
const write = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* 이번 세션만 */ } };

/** 잠자기 — 이 기기에서의 방해 금지 표시. 서버 쪽 알림 미루기는 백엔드 일(요청함). 켜면 since, 끄면 woke(요약 창의 시작)로 남긴다. */
export function useSleep(ws) {
  const key = `argo.sleep.${ws}`;
  const [s, setS] = useState(null);
  useEffect(() => { setS(read(key)); }, [key]);
  const toggle = () => {
    const now = Date.now();
    if (s?.since) { write(`argo.woke.${ws}`, { since: s.since, at: now }); write(key, null); setS(null); }
    else { const v = { since: now }; write(key, v); setS(v); }
    window.dispatchEvent(new Event('argo:sleep'));
  };
  return { sleeping: !!s?.since, since: s?.since ?? null, toggle };
}

export function SleepButton({ ws }) {
  const { t } = useLang();
  const { sleeping, toggle } = useSleep(ws);
  return (
    <button type="button" className={`deck-tool deck-sleep${sleeping ? ' on' : ''}`} aria-pressed={sleeping} onClick={toggle}
      data-tip={sleeping ? t('home.sleepWakeTip') : t('home.sleepTip')}>
      <Icon name="moon" size={13} />{sleeping ? t('home.sleepOn') : t('home.sleep')}
    </button>
  );
}

/** 마지막으로 데크를 본 시각 — 「자리 비운 사이」의 시작. 화면을 떠날 때 적는다. */
function useLastSeen(ws) {
  const key = `argo.lastSeen.${ws}`;
  const [since] = useState(() => (typeof window === 'undefined' ? null : read(key)));
  useEffect(() => {
    const mark = () => write(key, Date.now());
    const vis = () => { if (document.visibilityState === 'hidden') mark(); };
    window.addEventListener('pagehide', mark); document.addEventListener('visibilitychange', vis);
    return () => { mark(); window.removeEventListener('pagehide', mark); document.removeEventListener('visibilitychange', vis); };
  }, [key]);
  return since;
}

/** 자리 비운 사이 — 잠자기 중이면 「잠자는 동안」, 깬 지 12시간 안이면 잠든 때부터, 아니면 마지막으로 본 때부터(최대 16시간). */
export function AwaySummary({ ws }) {
  const { t } = useLang();
  const lastSeen = useLastSeen(ws);
  const [sleep, setSleep] = useState(null);
  const [ev, setEv] = useState(null);
  useEffect(() => {
    const sync = () => { const s = read(`argo.sleep.${ws}`); const w = read(`argo.woke.${ws}`); setSleep({ s, w: w && Date.now() - w.at < 12 * 3600_000 ? w : null }); };
    sync(); window.addEventListener('argo:sleep', sync);
    api(`/api/companies/${ws}/activity`).then((d) => setEv(d.events ?? [])).catch(() => setEv([]));
    return () => window.removeEventListener('argo:sleep', sync);
  }, [ws]);
  if (!ev || !sleep) return null;
  const floor = Date.now() - 16 * 3600_000;
  const from = Math.max(floor, sleep.s?.since ?? sleep.w?.since ?? lastSeen ?? floor);
  const recent = ev.filter((e) => new Date(e.ts).getTime() > from);
  const turns = recent.filter((e) => e.type === 'turn' && e.ok !== false).length;
  const learned = recent.filter((e) => e.type === 'memory' && e.ok !== false).length;
  const errors = recent.filter((e) => e.ok === false).length;
  if (!sleep.s && !turns && !learned && !errors) return null; // 보고할 것이 없으면 조용히
  return (
    <section className="insight-sec">
      <h2 className="insight-title"><Icon name="moon" size={15} />{t(sleep.s ? 'home.whileAsleep' : 'home.whileAway')}</h2>
      <div className="dside-card">
        <p className="dside-line">{turns || learned ? t('home.awayLine', { turns, learned }) : t('home.awayNothing')}</p>
        {errors > 0 && <Link href={`/c/${ws}/activity`} className="dside-pill danger">{t('home.briefErrors', { n: errors })} <Icon name="arrow" size={11} /></Link>}
      </div>
    </section>
  );
}

/** 결재 대기 — 에이미 「결정 대기」 카드 결. 실제로 실행될 명령은 항상 보인다(분리 검수 H-1). */
export function ApprovalQueue({ ws, agents }) {
  const { t, lang } = useLang();
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState('');
  const [fail, setFail] = useState('');
  const load = () => api(`/api/companies/${ws}/approvals`).then((d) => setItems(d.approvals ?? [])).catch(() => setItems([]));
  useEffect(() => {
    load();
    const id = setInterval(load, 20000); // 크루 턴 중에 올라오는 결재를 놓치지 않게 저속 폴(종전 결재함과 같은 주기)
    window.addEventListener('argo:refresh', load);
    return () => { clearInterval(id); window.removeEventListener('argo:refresh', load); };
  }, [ws]);
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const pending = (items ?? []).filter((a) => (a.status ?? 'pending') === 'pending');
  async function resolve(id, approve) {
    setBusy(id); setFail('');
    try { await api(`/api/companies/${ws}/approvals`, { id, approve }); }
    catch (e) { setFail(t('deck.approvalFail', { msg: String(e?.message ?? e) })); }
    finally { setBusy(''); load(); window.dispatchEvent(new Event('argo:approvals')); }
  }
  return (
    <section className="insight-sec" id="approvals">
      <h2 className="insight-title"><Icon name="check" size={15} />{t('home.pendingTitle')}{pending.length > 0 && <span className="insight-count">{pending.length}</span>}</h2>
      {items === null ? null : !pending.length ? <p className="insight-empty">{t('home.approvalsEmpty')}</p> : (
        <div className="dside-list">
          {pending.map((a) => (
            <div key={a.id} className="dside-card dcard">
              <div className="dcard-kind">{t('home.approvalKind')}{approvalExpandDefault(a) && <span className="dcard-high">{t('chat.approval.highBadge')}</span>}</div>
              <Link href={`/c/${ws}/crew/${a.slug}`} className="dcard-title">{a.plain?.task || a.action}</Link>
              <div className="dcard-meta">{[nameOf(a.slug), a.from ? t('deck.approvalFrom', { name: nameOf(a.from) }) : null, a.createdAt ? timeAgo(new Date(a.createdAt).getTime(), lang) : null].filter(Boolean).join(' · ')}</div>
              {(a.plain?.purpose || a.reason) && <p className="dcard-why">{a.plain?.purpose || a.reason}</p>}
              {a.plain?.task && <code className="dcard-cmd">{a.action}</code>}
              <div className="dcard-acts">
                {busy === a.id ? <Spinner /> : !approvalOwnerMayDecide(a) ? (
                  <span className="dside-pill" title={t('deck.approvalAdminOnlyHint')}>{t('deck.approvalAdminOnly')}</span>
                ) : (<>
                  <button type="button" className="dside-pill primary" disabled={!!busy} onClick={() => resolve(a.id, true)}>{t('deck.approve')}</button>
                  <button type="button" className="dside-pill" disabled={!!busy} onClick={() => resolve(a.id, false)}>{t('deck.reject')}</button>
                </>)}
              </div>
            </div>
          ))}
        </div>
      )}
      {fail && <p role="alert" className="dside-fail">{fail}</p>}
    </section>
  );
}

/** 제안 규칙 — 서버 제안(/suggestions)이 없을 때 지금 데이터만으로 만든다(모델 호출 없음). 최대 3건. */
export function ruleSuggestions({ events, routines, agents, now = Date.now() }) {
  const out = [];
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const failed = events.find((e) => e.type === 'turn' && e.ok === false && now - new Date(e.ts).getTime() < 86_400_000 && e.slug);
  if (failed) out.push({ id: `retry-${failed.slug}-${failed.ts}`, /* 멈춘 시각까지 — 취소한 뒤 새로 멈추면 다시 제안 */ kind: 'retry', slug: failed.slug, name: nameOf(failed.slug), gist: failed.gist ?? '' });
  const busy = new Set((routines ?? []).filter((r) => r.enabled).map((r) => r.agentSlug));
  const free = agents.find((a) => !busy.has(a.slug));
  if (free) out.push({ id: `routine-${free.slug}`, kind: 'routine', slug: free.slug, name: free.name });
  const last = new Map();
  for (const e of events) if (e.type === 'turn' && e.slug) last.set(e.slug, Math.max(last.get(e.slug) ?? 0, new Date(e.ts).getTime()));
  const idle = agents.map((a) => ({ a, days: Math.floor((now - (last.get(a.slug) ?? 0)) / 86_400_000) })).filter((x) => x.days >= 3 && last.has(x.a.slug)).sort((x, y) => y.days - x.days)[0];
  if (idle) out.push({ id: `idle-${idle.a.slug}`, kind: 'idle', slug: idle.a.slug, name: idle.a.name, days: idle.days });
  return out.slice(0, 3);
}

export function Suggestions({ ws, agents }) {
  const { t } = useLang();
  const router = useRouter();
  const [list, setList] = useState(null);
  const [fromServer, setFromServer] = useState(false);
  // 「취소」로 뺀 화면 규칙 제안 — 이 기기에만 기억(서버 제안은 서버가 숨김을 기억한다)
  const HID = `argo-sug-hidden:${ws}`;
  const hidden = () => { try { return new Set(JSON.parse(localStorage.getItem(HID) || '[]')); } catch { return new Set(); } };
  useEffect(() => {
    let live = true;
    (async () => {
      const server = await api(`/api/companies/${ws}/suggestions`).then((d) => d.suggestions).catch(() => null);
      if (Array.isArray(server)) { if (live) { setFromServer(true); setList(server.slice(0, 3)); } return; }
      const [events, routines] = await Promise.all([
        api(`/api/companies/${ws}/activity`).then((d) => d.events ?? []).catch(() => []),
        api(`/api/companies/${ws}/routines`).then((d) => d.routines ?? []).catch(() => []),
      ]);
      if (live) { const h = hidden(); setList(ruleSuggestions({ events, routines, agents }).filter((x) => !h.has(x.id))); }
    })();
    return () => { live = false; };
  }, [ws, agents.length]);
  if (!list) return null;
  const view = (s) => s.kind === 'retry' ? { title: t('sug.retry.title'), why: `${s.name} · ${s.gist || t('sug.retry.why')}`, act: t('sug.retry.act'), draft: t('sug.retry.act') }
    : s.kind === 'routine' ? { title: t('sug.routine.title'), why: t('sug.routine.why', { name: s.name }), act: t('sug.routine.act'), href: `/c/${ws}/routines` }
    : s.kind === 'idle' ? { title: t('sug.idle.title'), why: t('sug.idle.why', { name: s.name, n: s.days }), act: t('sug.idle.act'), draft: t('sug.idle.act') }
    : { title: s.title, why: s.why, act: s.act, draft: s.draft }; // 서버 제안
  // 취소 — 카드를 바로 빼고, 서버 제안이면 서버에 숨김을 남긴다(응답이 숨긴 뒤 목록). 실패해도 화면에서는 뺀 채로 둔다
  const dismiss = (s) => {
    setList((l) => (l ?? []).filter((x) => x.id !== s.id));
    if (fromServer) { api(`/api/companies/${ws}/suggestions`, { dismiss: s.id }).then((d) => { if (Array.isArray(d?.suggestions)) setList(d.suggestions.slice(0, 3)); }).catch(() => {}); return; }
    try { const h = hidden(); h.add(s.id); localStorage.setItem(HID, JSON.stringify([...h].slice(-100))); } catch { /* 이번 화면만 */ }
  };
  const go = (s, v) => {
    // 회사 안 이동 — 열어 둔 보조 패널(side)을 데려간다(생 router.push는 패널을 닫았다, split.mjs keepSide)
    if (v.href) return router.push(keepSide(v.href, window.location.search));
    router.push(keepSide(`/c/${ws}/crew/${s.slug}?draft=${encodeURIComponent(v.draft ?? v.act)}`, window.location.search));
  };
  return (
    <section className="insight-sec">
      <h2 className="insight-title"><Icon name="bulb" size={15} />{t('home.sugTitle')}{list.length > 0 && <span className="insight-count">{list.length}</span>}</h2>
      {!list.length ? <p className="insight-empty">{t('home.sugEmpty')}</p> : (
        <div className="dside-list">
          {list.map((s) => { const v = view(s); return (
            <div key={s.id} className="dside-card dcard">
              <div className="dcard-title static">{v.title}</div>
              <p className="dcard-why">{v.why}</p>
              <div className="dcard-acts">
                <button type="button" className="dside-pill" onClick={() => go(s, v)}>{v.act}</button>
                {/* 취소 — 이 제안을 목록에서 뺀다(유건 2026-12-09 「우측 제안 쪽에 카드에는 '취소' 버튼도 넣어줘」) */}
                <button type="button" className="dside-pill ghost" onClick={() => dismiss(s)}>{t('sug.dismiss')}</button>
              </div>
            </div>
          ); })}
        </div>
      )}
    </section>
  );
}
