'use client';
// 루틴 — 크루에게 반복 지시를 예약하고, 원클릭으로 즉시 실행한다.
// 템플릿 원클릭 생성 → 폼 프리필. 실행 결과는 vault 기억으로 남는다.
import { use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import styles from './routines.module.css';
import { Icon, Avatar, Spinner, Skeleton, useScrollLock, ConfirmModal, DropUp, api, imeGuard, timeAgo } from '../../../ui';
import { useLang } from '../../../i18n';
import { detectDevicePaths } from '../../../../src/device-paths.mjs'; // 기기 종속 경로 안내 — 노드 의존 0 순수 모듈
import { onceExpired } from '../../../../src/routine-time.mjs'; // '만료' 판정 — 노드 의존 0 순수 모듈(표시 전용, 상태 쓰기 없음)
import GoalList from './goal-list.jsx'; // 내 하트비트 → 목표 하트비트(목표 하트비트 — 만들기는 에이전트가 대화에서)
import { routineCrewMissing, applyRoutineToggle, routineStateKind, activeRoutineCount, routineFailKind, routinePillView } from './routine-row.mjs';

function scheduleLabel(s, t, DOW) {
  // 복수 시각·요일은 '·'로 이어 기존 라벨 템플릿에 그대로 태운다 (예: 매주 월·수 09:00·18:00)
  const time = (s.times?.length ? s.times : [s.time]).join('·');
  // 예약 시각은 루틴에 각인된 시간대로 뜬다. 지금 보는 사람의 시간대와 **다를 때만** 밝힌다 —
  // 같을 땐 군더더기고, 다를 땐 "왜 그 시각에 오지?"의 답이다(다른 나라에서 만든 루틴·기기 이동).
  let here = null;
  try { here = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* 구형 런타임 — 표기 생략 */ }
  const zone = s.tz && s.tz !== here ? ` (${s.tz})` : '';
  // 1회 예약(크루의 schedule_task로 생기는 형태) — daily로 표기하면 "매일 15:00"으로 거짓 표시된다
  if (s.type === 'once') return t('routines.scheduleOnce', { date: s.date ?? '', time }) + zone;
  // interval(크루 Start-loop) — daily로 흘리면 "매일 "(시각 없음) 거짓 표시가 된다(once와 같은 함정, 검수 MEDIUM)
  if (s.type === 'interval') return t('routines.scheduleInterval', { min: s.everyMinutes ?? '?' });
  if (s.type !== 'weekly') return t('routines.scheduleDaily', { time }) + zone;
  const dow = (s.dows?.length ? s.dows : [s.dow ?? 1]).map((d) => DOW[d]).join('·');
  return t('routines.scheduleWeekly', { dow, time }) + zone;
}

function RoutineNotifications({ ws, form, setForm, t }) {
  const [options, setOptions] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const requestKey = `${ws}:${form.agentSlug}`;
  const loaded = options?.key === requestKey;
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setOptions(null);
    api(`/api/companies/${encodeURIComponent(ws)}/routines/notifications?agentSlug=${encodeURIComponent(form.agentSlug)}`)
      .then((data) => {
        if (cancelled) return;
        if (!Array.isArray(data.channels) || !Array.isArray(data.messengerChannels)) throw new Error('invalid_options');
        setOptions({ ...data, key: requestKey });
        // Only a new, untouched form adopts defaults. Refreshes never replace a saved choice.
        setForm((current) => current?.notificationKey === form.notificationKey && current.agentSlug === form.agentSlug && current.notifications === null
          ? { ...current, notifications: { channels: data.channels.filter((c) => c.ready && ['telegram', 'slack'].includes(c.kind)).map((c) => c.kind) } }
          : current);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [ws, form.agentSlug, form.notificationKey, retry]);

  const selected = form.notifications?.channels ?? [];
  const rooms = loaded ? options.messengerChannels : [];
  const selectedRoom = form.notifications?.msgr;
  const roomKey = (room) => `${room.orgId}:${room.channelId}`;
  const knownRoom = selectedRoom && rooms.some((room) => roomKey(room) === roomKey(selectedRoom));
  const change = (update) => setForm((current) => current ? { ...current, notificationsChanged: true, notifications: update(current.notifications) } : current);
  const unavailable = (reason) => t(`routines.notifications.${['muted', 'not_owned', 'no_channels'].includes(reason) ? reason : 'unavailable'}`);

  return (
    <fieldset style={{ margin: '4px 0', padding: 14, minWidth: 0, border: '1px solid var(--border)', borderRadius: 12, display: 'grid', gap: 10 }}>
      <legend style={{ padding: '0 6px', fontSize: 13, fontWeight: 650 }}>{t('routines.notifications.label')}</legend>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.6 }}>{t('routines.notifications.hint')}</p>
      {form.notifications === undefined ? (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12 }}>{t('routines.notifications.legacy')}</span>
          <button type="button" className="btn sm" disabled={!loaded} onClick={() => change(() => ({
            channels: form.notificationOrigin ? ['msgr'] : options.channels.filter((c) => c.ready && ['telegram', 'slack'].includes(c.kind)).map((c) => c.kind),
            ...(form.notificationOrigin ? { msgr: form.notificationOrigin } : {}),
          }))}>{t('routines.notifications.choose')}</button>
        </div>
      ) : loaded && form.notifications !== null ? (
        <>
          <div style={{ display: 'flex', gap: '8px 18px', flexWrap: 'wrap' }}>
            {['telegram', 'slack', 'msgr'].map((kind) => {
              const channel = options.channels.find((c) => c.kind === kind);
              const checked = selected.includes(kind);
              return <label key={kind} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44, fontSize: 13 }}>
                <input type="checkbox" checked={checked} disabled={!checked && !channel?.ready}
                  onChange={(e) => {
                    const on = e.target.checked;
                    change((current) => ({ ...current, channels: on ? [...current.channels, kind] : current.channels.filter((c) => c !== kind) }));
                  }} />
                <span>{t(`routines.notifications.${kind}`)}{!channel?.ready && <span style={{ display: 'block', fontSize: 11, color: 'var(--fg-3)' }}>{unavailable(channel?.reason)}</span>}</span>
              </label>;
            })}
          </div>
          {selected.includes('msgr') && <label style={{ display: 'grid', gap: 6, fontSize: 12 }}>
            {t('routines.notifications.room')}
            <select aria-label={t('routines.notifications.room')} value={selectedRoom ? roomKey(selectedRoom) : ''}
              style={{ ...selStyle, width: '100%', minWidth: 0, minHeight: 44 }}
              onChange={(e) => {
                const room = rooms.find((r) => roomKey(r) === e.target.value);
                change((current) => ({ ...current, msgr: room ? { orgId: room.orgId, channelId: room.channelId } : undefined }));
              }}>
              <option value="">{t('routines.notifications.roomPlaceholder')}</option>
              {selectedRoom && !knownRoom && <option value={roomKey(selectedRoom)}>{t('routines.notifications.roomUnavailable')}</option>}
              {rooms.map((room) => <option key={roomKey(room)} value={roomKey(room)}>{room.orgName} · {room.name}</option>)}
            </select>
            {selectedRoom && !knownRoom && <span role="status" style={{ color: 'var(--warn)' }}>{t('routines.notifications.roomUnavailableHint')}</span>}
          </label>}
          {selected.length === 0 && <span style={{ fontSize: 12, color: 'var(--fg-2)' }}>{t('routines.notifications.none')}</span>}
        </>
      ) : null}
      {!loaded && (failed ? <div role="alert" style={{ display: 'grid', gap: 8, fontSize: 12 }}>
        <span style={{ color: 'var(--danger)' }}>{t('routines.notifications.loadFail')}</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" onClick={() => setRetry((n) => n + 1)}>{t('routines.notifications.retry')}</button>
          {form.notifications === null && <button type="button" className="btn sm" onClick={() => change(() => ({ channels: [] }))}>{t('routines.notifications.without')}</button>}
        </div>
      </div> : <span role="status" style={{ fontSize: 12, color: 'var(--fg-3)' }}>{t('routines.notifications.loading')}</span>)}
      <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fg-3)', lineHeight: 1.6 }}>{t('routines.notifications.history')}</p>
    </fieldset>
  );
}

export default function Routines({ params }) {
  const { ws } = use(params);
  const { t, lang } = useLang();
  const DOW = [t('routines.dow.sun'), t('routines.dow.mon'), t('routines.dow.tue'), t('routines.dow.wed'), t('routines.dow.thu'), t('routines.dow.fri'), t('routines.dow.sat')];
  const TEMPLATES = [
    { title: t('routines.template1.title'), prompt: t('routines.template1.prompt'), schedule: { type: 'daily', time: '09:00' } },
    { title: t('routines.template2.title'), prompt: t('routines.template2.prompt'), schedule: { type: 'weekly', time: '10:00', dow: 1 } },
    { title: t('routines.template3.title'), prompt: t('routines.template3.prompt'), schedule: { type: 'daily', time: '18:00' } },
  ];
  const [routines, setRoutines] = useState(null);
  const [agents, setAgents] = useState([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false); // 크루 목록을 받았나 — 못 받았으면 '크루 없음'을 단정하지 않는다
  const [pendingIds, setPendingIds] = useState(() => new Set()); // 켜기/끄기·삭제 진행 중인 루틴 id — 누르는 즉시 눌림 표시(F15)
  const [listError, setListError] = useState(''); // 목록 조작(켜기/끄기·삭제) 실패 안내 — 폼 오류와 따로
  const [form, setForm] = useState(null); // {agentSlug,title,prompt,type,time,dow}
  const [saving, setSaving] = useState(false);
  const [refining, setRefining] = useState(false); // AI 설계 확장 진행 중
  const [error, setError] = useState('');
  const [runTarget, setRunTarget] = useState(null); // 실행 팝업 대상 루틴
  const [delTarget, setDelTarget] = useState(null); // 삭제 확인 모달 대상 루틴
  const [nlText, setNlText] = useState(''); // 자연어 한 줄 → 자동 설정 입력
  const [nlBusy, setNlBusy] = useState(false);
  const formSequence = useRef(0);
  const [newTime, setNewTime] = useState('09:00'); // 시각 추가 입력

  // 자연어 → 초안 — 러너가 해석해 폼을 채운다. 결과는 프리필일 뿐, 저장 전 사용자가 검토·수정한다.
  async function applyNl() {
    if (nlBusy || !nlText.trim()) return;
    setNlBusy(true); setError('');
    try {
      const d = await api(`/api/companies/${ws}/routines/parse`, { text: nlText });
      if (d.unsupported) { setError(t('routines.nlTrigger')); return; }
      setForm((f) => ({
        ...f,
        title: d.draft.title || f.title,
        prompt: d.draft.prompt || f.prompt,
        type: d.draft.schedule.type,
        times: d.draft.schedule.times,
        dows: d.draft.schedule.dows ?? f.dows,
        agentSlug: d.draft.agentSlug || f.agentSlug,
      }));
    } catch (e) {
      setError(String(e.message));
    } finally {
      setNlBusy(false);
    }
  }

  function load() {
    // 불러오기 실패(손상 등)를 '루틴 없음'([])으로 붕괴시키지 않는다 — 에러를 표시하고 목록은 미확정으로 둔다.
    api(`/api/companies/${ws}/routines`)
      .then((d) => { setRoutines(d.routines ?? []); setError(''); })
      .catch((e) => { setRoutines(null); setError(String(e?.message || '') || t('routines.loadFail')); });
    api(`/api/companies/${ws}?light=1`).then((d) => { setAgents(d.agents ?? []); setAgentsLoaded(true); }).catch(() => {});
  }
  useEffect(load, [ws]);

  function openForm(tpl) {
    setForm({
      id: null, // null = 생성, 값 있으면 수정 모드
      notificationKey: ++formSequence.current, notifications: null, notificationsChanged: true,
      agentSlug: agents[0]?.slug ?? '',
      title: tpl?.title ?? '',
      prompt: tpl?.prompt ?? '',
      type: tpl?.schedule?.type ?? 'daily',
      times: tpl?.schedule?.times ?? [tpl?.schedule?.time ?? '09:00'],
      dows: tpl?.schedule?.dows ?? [tpl?.schedule?.dow ?? 1],
      everyMinutes: tpl?.schedule?.everyMinutes ?? 30,
      maxRuns: 20, maxUsd: '',
      verifyFiles: '', verifyContains: '', verifyRetries: 2,
    });
  }

  // 기존 루틴을 같은 폼으로 편집 — 저장은 PUT(서버가 편집 가능 필드만 화이트리스트 검증)
  function openEdit(r) {
    setForm({
      id: r.id,
      notificationKey: ++formSequence.current,
      notificationsChanged: false,
      notifications: r.notifications ? { ...r.notifications, channels: [...r.notifications.channels] } : undefined,
      notificationOrigin: r.msgr?.orgId && r.msgr?.channelId ? { orgId: r.msgr.orgId, channelId: r.msgr.channelId } : null,
      agentSlug: r.agentSlug,
      title: r.title,
      prompt: r.prompt,
      type: r.schedule?.type ?? 'daily',
      times: r.schedule?.times ?? [r.schedule?.time ?? '09:00'],
      dows: r.schedule?.dows ?? [r.schedule?.dow ?? 1],
      everyMinutes: r.schedule?.everyMinutes ?? 30,
      maxRuns: r.loop?.maxRuns ?? 20, maxUsd: r.loop?.maxUsd ?? '',
      verifyFiles: (r.verify?.files ?? []).join(', '), verifyContains: r.verify?.contains ?? '', verifyRetries: r.verify?.retries ?? 2,
    });
  }

  async function submitForm(e) {
    e.preventDefault();
    if (saving || !form || form.notifications === null || (form.notifications?.channels.includes('msgr') && !form.notifications.msgr?.channelId)) return;
    setSaving(true); setError('');
    try {
      const body = {
        agentSlug: form.agentSlug, title: form.title, prompt: form.prompt,
        ...(form.notificationsChanged && form.notifications !== undefined ? { notifications: form.notifications } : {}),
        schedule: form.type === 'interval'
          ? { type: 'interval', everyMinutes: Number(form.everyMinutes) } // 시각·요일 미전송 — 편집이 interval을 daily로 조용히 바꾸던 결함(검수 MEDIUM)의 교정
          // 예약 시각은 **보는 사람의 시간대**로 못박아 보낸다(유건 지시 2026-07-28: "한국 사용자는
          // 한국 시간으로"). 안 보내면 서버가 자기 시간대로 해석하는데, 웹·클라우드 경로에선 그게
          // 사용자 시간대가 아니다(UTC 서버면 09:00이 KST 18:00에 터진다).
          : { type: form.type, times: form.times, dows: form.dows.map(Number), tz: Intl.DateTimeFormat().resolvedOptions().timeZone },
        // 루프 상한 — interval에만 보낸다(서버는 다른 타입의 loop를 무시하지만, 보내지 않는 편이 의도가 분명하다)
        ...(form.type === 'interval' ? { loop: { maxRuns: Number(form.maxRuns) || 20, maxUsd: form.maxUsd === '' ? null : Number(form.maxUsd) } } : {}),
        // 완료 조건 — interval(자율 루프)은 자체 판정(LOOP:)이 있어 제외. 빈 입력 = null(조건 없음/삭제).
        ...(form.type !== 'interval' ? {
          verify: form.verifyFiles.trim()
            ? { files: form.verifyFiles.split(',').map((x) => x.trim()).filter(Boolean), contains: form.verifyContains.trim() || null, retries: Number(form.verifyRetries) || 2 }
            : null,
        } : {}),
      };
      if (form.id) {
        const res = await fetch(`/api/companies/${ws}/routines`, {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: form.id, ...body }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || t('routines.saveFail'));
      } else {
        await api(`/api/companies/${ws}/routines`, body);
      }
      setForm(null);
      load();
    } catch (err) {
      const message = String(err.message);
      setError(/notification/i.test(message) ? t('routines.notifications.saveFail') : message);
    } finally {
      setSaving(false);
    }
  }

  const markPending = (id, on) => setPendingIds((cur) => { const next = new Set(cur); if (on) next.add(id); else next.delete(id); return next; });
  // 켜기/끄기 — 누르는 즉시 바뀐 상태로 보이고(낙관 반영) 진행 중엔 눌림 표시, 실패하면 되돌리고 안내한다(F15).
  // 종전: 진행 표시 없이 기다리고, 실패해도 아무 말 없이 load()가 옛 상태를 다시 그렸다.
  async function toggle(r) {
    if (pendingIds.has(r.id)) return;
    const next = !r.enabled;
    setListError(''); markPending(r.id, true);
    setRoutines((cur) => applyRoutineToggle(cur, r.id, next));
    try {
      const res = await fetch(`/api/companies/${ws}/routines`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: r.id, enabled: next }),
      });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw Object.assign(new Error(d?.error || ''), { status: res.status, errorCode: d?.errorCode }); }
      load();
    } catch (e) {
      if (routineFailKind(e) === 'gone') { setListError(t('routines.gone')); load(); } // 이미 지워진 루틴 — 목록을 다시 읽는다(되돌릴 행이 없다)
      else { setRoutines((cur) => applyRoutineToggle(cur, r.id, r.enabled)); setListError(t('routines.toggleFail')); }
    } finally { markPending(r.id, false); }
  }

  function remove(r) { setDelTarget(r); } // window.confirm(Tauri 무동작) 대신 인앱 ConfirmModal
  async function doRemove() {
    const r = delTarget;
    if (!r) return;
    setDelTarget(null); // 모달을 await 전에 닫아 확인 버튼 더블클릭(이중 DELETE) 차단
    setListError(''); markPending(r.id, true);
    try {
      const res = await fetch(`/api/companies/${ws}/routines?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw Object.assign(new Error(d?.error || ''), { status: res.status, errorCode: d?.errorCode }); }
      load();
    } catch (e) {
      if (routineFailKind(e) === 'gone') { setListError(t('routines.gone')); load(); }
      else setListError(t('routines.deleteFail')); // 삭제 실패 — 행은 그대로 남아 있다(지워진 척하지 않는다)
    } finally { markPending(r.id, false); }
  }

  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;

  return (
    <div className={styles.page}>
      {delTarget && (
        <ConfirmModal
          title={t('routines.deleteTitle')}
          description={t('routines.deleteConfirm', { title: delTarget.title })}
          confirmLabel={t('common.delete')}
          tone="danger"
          onConfirm={doRemove}
          onClose={() => setDelTarget(null)}
        />
      )}
      <div className={styles.content}>
      {/* 내 하트비트 — 개인 기능이라 회사 루틴(아래 툴바·템플릿·표)과 섞지 않고 맨 위에 따로. 목표 하트비트(이룰 때까지 확인하고 이루면 꺼짐) 목록만 둔다 —
          일정·메일 알림 하트비트(옛 능동 비서)는 2026-10-13 오피스 완전 분리 때 지웠다. #heartbeat는 예전 링크가 이 자리로 오게 그대로 둔다 */}
      <section id="heartbeat" data-my-heartbeat="" style={{ display: 'grid', gap: 12, scrollMarginTop: 72 /* 붙어 있는 상단 바(56px) 아래로 */ }}>
        <GoalList ws={ws} nameOf={nameOf} />
      </section>
      <div className={styles.toolbar}>
        <span className="microlabel">{t('routines.header')}</span>
        <button className="btn sm" onClick={() => openForm()}>
          <Icon name="plus" size={13} /> {t('routines.createDirect')}
        </button>
      </div>

      {/* 템플릿 — 원클릭 생성 */}
      <div className={styles.templates}>
        {TEMPLATES.map((tpl) => (
          <button key={tpl.title} className="card card-i" style={{ padding: 16, textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 6 }} onClick={() => openForm(tpl)}>
            <div className={styles.templateHead}>
              <span style={{ fontWeight: 700, fontSize: 13 }}>{tpl.title}</span>
              <span className="chip">{scheduleLabel(tpl.schedule, t, DOW)}</span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--fg-2)', lineHeight: 1.55 }}>{tpl.prompt.slice(0, 64)}…</span>
            <span className="microlabel" style={{ marginTop: 4 }}>{t('routines.oneClick')}</span>
          </button>
        ))}
      </div>

      {/* 생성 폼 */}
      {form && (
        <form onSubmit={submitForm} className={`card fade-up ${styles.editor}`} style={{ padding: 18, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="card-title">{form.id ? t('routines.editTitle') : t('routines.createTitle')}</span>
            <button type="button" className="btn sm" onClick={() => setForm(null)}>{t('routines.close')}</button>
          </div>
          {/* 자연어 → 자동 설정 — 말로 쓰면 러너가 주기·시각·지시로 해석해 아래 폼을 채운다(저장 전 수정 가능) */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start', background: 'var(--card-2)', border: '1px dashed var(--border)', borderRadius: 12, padding: '10px 12px' }}>
            <textarea
              value={nlText}
              onChange={(e) => setNlText(e.target.value)}
              placeholder={t('routines.nlPlaceholder')}
              rows={2}
              style={{ flex: '1 1 200px', minWidth: 0, resize: 'vertical', background: 'transparent', border: 0, outline: 'none', fontSize: 12.5, lineHeight: 1.6, minHeight: 38, color: 'var(--fg)' }}
            />
            <button type="button" className="btn sm" disabled={nlBusy || !nlText.trim()} onClick={applyNl} style={{ flex: 'none' }}>
              {nlBusy ? <><Spinner size={11} /> {t('routines.nlParsing')}</> : <><Icon name="bolt" size={12} /> {t('routines.nlApply')}</>}
            </button>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {/* 네이티브 select/타임픽커 대신 앱 공용 DropUp — 브라우저 기본 팝업이 테마와 겉돌던 것 통일(신고 2026-07-25) */}
            <div style={{ display: 'grid', gap: 4 }}>
              <span className="microlabel">{t('routines.crew')}</span>
              <DropUp value={form.agentSlug} width={220} height={34} ariaLabel={t('routines.crew')}
                groups={[{ items: agents.map((a) => ({ value: a.slug, label: `${a.name} — ${a.role}` })) }]}
                onChange={(v) => setForm({ ...form, agentSlug: v })} />
            </div>
            <div style={{ display: 'grid', gap: 4 }}>
              <span className="microlabel">{t('routines.cycle')}</span>
              <DropUp value={form.type} width={110} height={34} ariaLabel={t('routines.cycle')}
                groups={[{ items: [{ value: 'daily', label: t('routines.daily') }, { value: 'weekly', label: t('routines.weekly') }, { value: 'interval', label: t('routines.interval') }] }]}
                onChange={(v) => setForm({ ...form, type: v })} />
            </div>
            <label style={{ display: 'grid', gap: 4, flex: 1, minWidth: 180 }}>
              <span className="microlabel">{t('routines.title')}</span>
              <input suppressHydrationWarning value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder={t('routines.titlePlaceholder')} style={selStyle} {...imeGuard} />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            {form.type === 'weekly' && (
              <div style={{ display: 'grid', gap: 4 }}>
                <span className="microlabel">{t('routines.day')}</span>
                {/* 요일 복수 선택 — 토글 칩. 최소 1개는 남긴다(저장 버튼 가드와 이중 방어) */}
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} role="group" aria-label={t('routines.day')}>
                  {DOW.map((d, i) => {
                    const on = form.dows.map(Number).includes(i);
                    return (
                      <button key={i} type="button" aria-pressed={on}
                        onClick={() => setForm((f) => {
                          const cur = new Set(f.dows.map(Number));
                          cur.has(i) ? cur.delete(i) : cur.add(i);
                          return { ...f, dows: [...cur].sort((a, b) => a - b) };
                        })}
                        className="chip"
                        style={{ cursor: 'pointer', minWidth: 34, justifyContent: 'center', ...(on ? { color: 'var(--primary-strong)', borderColor: 'var(--primary)', fontWeight: 700 } : { color: 'var(--fg-3)' }) }}>
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {form.type === 'interval' && (
              <>
                <label style={{ display: 'grid', gap: 4 }}>
                  <span className="microlabel">{t('routines.intervalEvery')}</span>
                  <input suppressHydrationWarning type="number" min={10} max={1440} step={5} value={form.everyMinutes}
                    onChange={(e) => setForm({ ...form, everyMinutes: e.target.value })} style={{ ...selStyle, width: 110 }} />
                </label>
                {/* 루프 상한 — 회차(1~200)·루프 예산(USD, 비우면 월 예산만). 금액 환산 표시는 하지 않는다(K92) — 입력 단위(USD)만 라벨에 */}
                <label style={{ display: 'grid', gap: 4 }}>
                  <span className="microlabel">{t('routines.loop.maxRuns')}</span>
                  <input suppressHydrationWarning type="number" min={1} max={200} value={form.maxRuns}
                    onChange={(e) => setForm({ ...form, maxRuns: e.target.value })} style={{ ...selStyle, width: 90 }} />
                </label>
                <label style={{ display: 'grid', gap: 4 }} title={t('routines.loop.maxUsdHint')}>
                  <span className="microlabel">{t('routines.loop.maxUsd')}</span>
                  <input suppressHydrationWarning type="number" min={0} step={0.5} value={form.maxUsd} placeholder="—"
                    onChange={(e) => setForm({ ...form, maxUsd: e.target.value })} style={{ ...selStyle, width: 110 }} />
                </label>
              </>
            )}
            {form.type !== 'interval' && (
            <div style={{ display: 'grid', gap: 4 }}>
              <span className="microlabel">{t('routines.time')}</span>
              {/* 시각 복수 — 칩 목록 + 추가. 1개 남으면 삭제 버튼을 감춰 빈 스케줄을 막는다 */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {form.times.map((tm) => (
                  <span key={tm} className="chip mono" style={{ gap: 6 }}>
                    {tm}
                    {form.times.length > 1 && (
                      <button type="button" aria-label={`${tm} ${t('common.delete')}`}
                        onClick={() => setForm((f) => ({ ...f, times: f.times.filter((x) => x !== tm) }))}
                        style={{ border: 0, background: 'none', color: 'var(--fg-3)', cursor: 'pointer', fontSize: 11, padding: 0 }}>✕</button>
                    )}
                  </span>
                ))}
                {/* 시·분 DropUp — 네이티브 타임픽커(테마 밖 팝업) 대체. 분은 00~59 전체(네이티브와 동등 — 5분 단위 축소는 사후 검수 지적) */}
                <DropUp value={newTime.split(':')[0]} width={72} ariaLabel={`${t('routines.time')} — h`}
                  groups={[{ items: Array.from({ length: 24 }, (_, h) => { const v = String(h).padStart(2, '0'); return { value: v, label: v }; }) }]}
                  onChange={(h) => setNewTime(`${h}:${newTime.split(':')[1]}`)} />
                <span className="mono" style={{ color: 'var(--fg-3)', fontSize: 12 }}>:</span>
                <DropUp value={newTime.split(':')[1]} width={72} ariaLabel={`${t('routines.time')} — m`}
                  groups={[{ items: Array.from({ length: 60 }, (_, m) => { const v = String(m).padStart(2, '0'); return { value: v, label: v }; }) }]}
                  onChange={(m) => setNewTime(`${newTime.split(':')[0]}:${m}`)} />
                <button type="button" className="btn sm" disabled={form.times.length >= 8}
                  onClick={() => { if (/^\d{2}:\d{2}$/.test(newTime) && !form.times.includes(newTime)) setForm((f) => ({ ...f, times: [...f.times, newTime].sort() })); }}>
                  <Icon name="plus" size={11} /> {t('routines.addTime')}
                </button>
              </div>
            </div>
            )}
            {form.type !== 'interval' && (
              /* 완료 조건 — 산출물(회사 기억 안 파일)이 실제로 있어야 완료로 친다. 비우면 종전 동작. */
              <div style={{ display: 'grid', gap: 4, gridColumn: '1 / -1' }}>
                <span className="microlabel" title={t('routines.verify.hint')}>{t('routines.verify.label')}</span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input suppressHydrationWarning value={form.verifyFiles}
                    onChange={(e) => setForm({ ...form, verifyFiles: e.target.value })}
                    placeholder={t('routines.verify.filesPlaceholder')} style={{ ...selStyle, minWidth: 'min(260px, 100%)', flex: 1 }} {...imeGuard} />
                  <input suppressHydrationWarning value={form.verifyContains}
                    onChange={(e) => setForm({ ...form, verifyContains: e.target.value })}
                    placeholder={t('routines.verify.containsPlaceholder')} style={{ ...selStyle, width: 180 }} {...imeGuard} />
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', color: 'var(--fg-3)', fontSize: 12 }}>
                    {t('routines.verify.retries')}
                    <input suppressHydrationWarning type="number" min={1} max={3} value={form.verifyRetries}
                      onChange={(e) => setForm({ ...form, verifyRetries: e.target.value })} style={{ ...selStyle, width: 64 }} />
                  </label>
                </div>
              </div>
            )}
          </div>
          <textarea
            value={form.prompt}
            onChange={(e) => setForm({ ...form, prompt: e.target.value })}
            placeholder={t('routines.promptPlaceholder')}
            style={{ width: '100%', minHeight: 90, resize: 'vertical', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 14px', outline: 'none', fontSize: 13, lineHeight: 1.65 }}
          />
          <RoutineNotifications key={form.notificationKey} ws={ws} form={form} setForm={setForm} t={t} />
          {/* 기기 종속 경로 안내(비차단) — 루틴은 클라우드 리더 기기에서 돌고 리더는 옮겨 다닌다.
              특정 컴퓨터의 절대경로가 지시에 박혀 있으면 다른 기기에서 조용히 실행 불가가 된다
              (윈도 실기기 관찰 2026-08-30). 저장은 막지 않는다 — 정직 안내만. */}
          {(() => { const dp = detectDevicePaths(form.prompt); return dp.length ? (
            <p style={{ fontSize: 12, color: 'var(--warn)', margin: '2px 0 0' }}>
              {t('routines.pathWarn', { path: dp[0] })}
            </p>
          ) : null; })()}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className="btn btn-primary sm" disabled={saving || form.notifications === null || (form.notifications?.channels.includes('msgr') && !form.notifications.msgr?.channelId) || !form.title.trim() || !form.prompt.trim() || !form.agentSlug || form.times.length === 0 || (form.type === 'weekly' && form.dows.length === 0)}>
              {saving ? <Spinner size={12} /> : form.id ? t('routines.saveBtn') : t('routines.createBtn')}
            </button>
            {/* 설계 확장 — 한 줄 지시를 목적·단계·산출물·기준이 담긴 설계로(유건 지시 2026-08-05).
                프리필일 뿐 저장은 사용자가 — 실패 시 원문 유지(외부 의존 기능의 폴백 원칙). */}
            <button type="button" className="btn sm" disabled={refining || !form.prompt.trim()}
              title={t('routines.refineHint')}
              onClick={async () => {
                setRefining(true); setError('');
                try {
                  const d = await api(`/api/companies/${ws}/routines/parse`, { text: form.prompt, mode: 'refine', agentSlug: form.agentSlug });
                  if (d?.prompt) setForm((f) => ({ ...f, prompt: d.prompt }));
                } catch (e) {
                  setError(String(e.message || e)); // 원문은 그대로 남는다
                } finally { setRefining(false); }
              }}>
              {refining ? <Spinner size={12} /> : t('routines.refineBtn')}
            </button>
            {error && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{error}</span>}
          </div>
        </form>
      )}

      {/* 루틴 표 */}
      <div className={`card ${styles.list}`}>
        <div className="card-head">
          <span className="card-title"><Icon name="clock" size={14} />{t('routines.registered')}</span>
          <span className="rule" />
          {/* 가동 수에서 만료를 뺀다 — 영영 안 도는 루틴을 세면 집계도 같은 거짓말을 한다 */}
          <span className="pill"><span className="dot" />{t('routines.active', { n: activeRoutineCount(routines, agentsLoaded ? agents : null, onceExpired) })}</span>
        </div>
        {listError && <p role="alert" style={{ margin: '0 20px 10px', fontSize: 12.5, color: 'var(--danger)' }}>{listError}</p>}
        {routines === null ? (
          error
            ? <div style={{ padding: '0 18px 18px', fontSize: 12.5, color: 'var(--danger)' }}>{t('routines.loadFail')}</div>
            : <div style={{ padding: '0 18px 18px' }}><Skeleton h={80} /></div>
        ) : routines.length === 0 ? (
          <p style={{ padding: '2px 20px 18px', color: 'var(--fg-2)', fontSize: 13 }}>
            {t('routines.empty')}
          </p>
        ) : (
          <table className={`table ${styles.table} routine-table`} role="table">
            <colgroup><col /><col style={{ width: 120 }} /><col style={{ width: 175 }} /><col style={{ width: 160 }} /><col style={{ width: 105 }} /><col style={{ width: 170 }} /></colgroup>
            <thead role="rowgroup">
              <tr role="row"><th scope="col">{t('routines.colTitle')}</th><th scope="col">{t('routines.colCrew')}</th><th scope="col">{t('routines.colSchedule')}</th><th scope="col">{t('routines.colLastRun')}</th><th scope="col">{t('routines.colState')}</th><th /></tr>
            </thead>
            <tbody role="rowgroup">
              {routines.map((r) => {
                // 행당 1회 판정 — 셀 3곳 재호출 비용(tz 각인 once당 ~155µs×4)과 호출 간 시계가
                // 경계를 걸쳐 라벨·클래스가 어긋나는 이론적 사각을 함께 제거(#364 검수 LOW).
                const expired = onceExpired(r);
                const crewGone = routineCrewMissing(r, agentsLoaded ? agents : null); // 해고·이름 변경 — 켜도 돌 크루가 없다(F4)
                const pending = pendingIds.has(r.id);
                const state = routineStateKind(r, { crewGone, expired }); // 크루 없는 켜진 루틴은 '가동'이 아니라 '크루 없음으로 멈춤'(UM2)
                const pill = routinePillView(r, { crewGone, expired, pending }); // 크루 없는 루틴은 누를 수 없다·툴팁은 켜짐/꺼짐별(2차 L5)
                return (
                <tr key={r.id} role="row" style={{ cursor: 'default' }}>
                  <td role="cell" className={styles.summary}>
                    <span style={{ fontWeight: 650, display: 'block' }}>{r.title}</span>
                    <span style={{ fontSize: 11.5, color: 'var(--fg-3)', display: 'block', maxWidth: '100%', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }} title={r.prompt}>{r.prompt}</span>
                    <span style={{ fontSize: 11, color: 'var(--fg-3)', display: 'block', marginTop: 4 }}>{t('routines.notifications.label')}: {r.notifications ? (r.notifications.channels.length ? r.notifications.channels.map((kind) => t(`routines.notifications.${kind}`)).join(' · ') : t('routines.notifications.none')) : t('routines.notifications.legacy')}</span>
                  </td>
                  <td role="cell">
                    <span className={styles.mobileLabel} aria-hidden="true">{t('routines.colCrew')}</span>
                    <span className={styles.crew} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5 }}>
                      <Avatar name={nameOf(r.agentSlug)} sm />{nameOf(r.agentSlug)}
                    </span>
                    {crewGone && <span className="chip danger" title={t('routines.crewMissingHint')} style={{ marginTop: 4, fontSize: 10, minHeight: 18, padding: '0 6px', textTransform: 'none' }}>{t('routines.crewMissing')}</span>}
                  </td>
                  <td role="cell" className="mono routine-when" style={{ fontSize: 11.5 }}>
                    <span className={styles.mobileLabel} aria-hidden="true">{t('routines.colSchedule')}</span>
                    {scheduleLabel(r.schedule, t, DOW)}
                    {r.schedule?.type === 'interval' && r.loop && <LoopStatus ws={ws} loop={r.loop} t={t} />}
                    {/* 완료 조건 표식 — 이 루틴은 산출물 검사를 통과해야 완료고, 1회 실행이 최대
                        1+재시도 턴까지 커질 수 있다(검수 LOW-4: 설정만 있고 화면 흔적이 없었다).
                        interval(루프)과는 상호 배타라 LoopStatus 자리와 겹치지 않는다. */}
                    {r.verify?.files?.length > 0 && (
                      <div style={{ marginTop: 4, fontFamily: 'var(--font)' }}>
                        {/* textTransform none — .chip 기본 대문자가 영어 문구를 +50%대로 키워 190px 컬럼을 밀어냈다(검수 MEDIUM-3 실측) */}
                        <span className="chip" title={t('routines.verify.hint')} style={{ fontSize: 10, minHeight: 18, padding: '0 6px', gap: 4, textTransform: 'none' }}>
                          <Icon name="check" size={10} /> {t('routines.verify.badge', { n: r.verify.files.length, r: r.verify.retries ?? 2 })}
                        </span>
                      </div>
                    )}
                  </td>
                  <td role="cell" style={{ fontSize: 11.5, color: 'var(--fg-2)' }}>
                    <span className={styles.mobileLabel} aria-hidden="true">{t('routines.colLastRun')}</span>
                    {r.lastRun ? (
                      <span title={r.lastResult}>
                        {timeAgo(r.lastRun, lang)} {r.lastOk === false ? <span style={{ color: 'var(--danger)' }}>{t('routines.fail')}</span> : t('routines.success')}
                      </span>
                    ) : <span style={{ color: 'var(--fg-3)' }}>{t('routines.neverRun')}</span>}
                    {r.lastNotificationDelivery?.results?.some((d) => d.status !== 'not_selected') && (
                      <div aria-label={t('routines.notifications.delivery')} style={{ display: 'grid', gap: 3, marginTop: 6, fontSize: 11 }}>
                        {r.lastNotificationDelivery.results.filter((d) => d.status !== 'not_selected').map((d) => (
                          <span key={d.kind} style={{ color: ['failed', 'uncertain', 'unavailable'].includes(d.status) ? 'var(--warn)' : 'var(--fg-3)' }}>
                            {t(`routines.notifications.${d.kind}`)} · {t(`routines.notifications.status.${['sent', 'muted', 'unavailable', 'failed', 'uncertain'].includes(d.status) ? d.status : 'uncertain'}`)}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td role="cell">
                    <span className={styles.mobileLabel} aria-hidden="true">{t('routines.colState')}</span>
                    {/* 만료 — 예약 시각이 catch-up 창(4h)까지 지나도록 발화하지 못한 once. '가동'으로
                        두면 영영 안 도는 루틴이 도는 척한다(#354 검수 3R 잔존 집합). 표시 전용 파생
                        판정이라 저장 상태는 건드리지 않는다 — 클릭(끄기)·편집(날짜 수정)·삭제는 그대로. */}
                    {/* 크루가 없는 꺼진 루틴은 켤 수 없다(켜도 돌 크루가 없다) — 편집에서 크루를 바꾸면 다시 켤 수 있다 */}
                    <button className={`pill${state === 'on' ? ' ok' : ''}`} onClick={() => pill.clickable && toggle(r)}
                      disabled={pill.disabled} aria-busy={pending || undefined}
                      style={{ cursor: pill.clickable ? 'pointer' : 'default', opacity: pending ? 0.6 : 1 }}
                      title={pill.titleKey ? t(pill.titleKey) : undefined}>
                      {pending ? <Spinner size={10} /> : <span className="dot" />}{state === 'crewMissing' ? t('routines.crewPaused') : r.enabled ? (expired ? t('routines.expired') : t('routines.on')) : (r.loop?.stoppedReason ? t('routines.loop.resume') : t('routines.off'))}
                    </button>
                  </td>
                  <td role="cell" className={styles.actions}>
                    <span>
                      <button className="btn sm" onClick={() => setRunTarget(r)}><Icon name="play" size={12} /> {t('routines.run')}</button>
                      <button className="btn sm btn-icon" style={{ width: 28 }} onClick={() => openEdit(r)} aria-label={t('routines.editAria')}><Icon name="edit" size={13} /></button>
                      <button className="btn sm btn-icon" style={{ width: 28 }} onClick={() => remove(r)} disabled={pending} aria-label={t('routines.deleteAria')}>{pending ? <Spinner size={11} /> : <Icon name="trash" size={13} />}</button>
                    </span>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      </div>

      {runTarget && (
        <RunPopup ws={ws} routine={runTarget} crewName={nameOf(runTarget.agentSlug)} onClose={() => { setRunTarget(null); load(); }} />
      )}
    </div>
  );
}

/** 루프 진행 — `3/20회` + 상태 칩(사용 금액은 보이지 않는다, K92). 막힘이면 사유와 결재함 안내(결재 카드는 데크에 있다). */
function LoopStatus({ ws, loop, t }) {
  const reason = loop.stoppedReason;
  const key = reason === 'done' ? 'done' : reason === 'blocked' ? 'blocked' : (reason === 'maxRuns' || reason === 'maxUsd') ? 'limit' : reason === 'manual' ? 'manual' : 'running';
  const color = key === 'running' ? 'var(--primary-strong)' : key === 'done' ? 'var(--ok, var(--fg-2))' : key === 'blocked' ? 'var(--danger)' : 'var(--fg-3)';
  return (
    <div style={{ display: 'grid', gap: 3, marginTop: 4, fontFamily: 'var(--font)' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 11, color: 'var(--fg-2)' }}>
        {t('routines.loop.progress', { runs: loop.runs ?? 0, max: loop.maxRuns })}
        <span className="chip" style={{ color, borderColor: color, fontSize: 10, padding: '0 6px', minHeight: 18 }}>{t(`routines.loop.${key}`)}</span>
      </span>
      {key === 'blocked' && (
        <span style={{ fontSize: 11, color: 'var(--fg-2)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <span>{t('routines.loop.blockedHint', { reason: loop.stoppedDetail ?? '' })}</span>
          <Link href={`/c/${ws}`} style={{ color: 'var(--primary-strong)', textDecoration: 'underline' }}>{t('routines.loop.approveInbox')}</Link>
        </span>
      )}
    </div>
  );
}

const selStyle = {
  height: 34, padding: '0 10px', background: 'var(--card-2)',
  border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 13, color: 'var(--fg)',
};

/** 실행 팝업 — 예약 정보 확인 + 즉시 실행. */
function RunPopup({ ws, routine, crewName, onClose }) {
  const { t, lang } = useLang();
  useScrollLock();
  const DOW = [t('routines.dow.sun'), t('routines.dow.mon'), t('routines.dow.tue'), t('routines.dow.wed'), t('routines.dow.thu'), t('routines.dow.fri'), t('routines.dow.sat')];
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');

  async function runNow() {
    setRunning(true); setError('');
    try {
      const r = await api(`/api/companies/${ws}/routines/run`, { id: routine.id });
      setResult(r.reply);
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) {
      setError(String(e.message));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'var(--overlay)', display: 'grid', placeItems: 'center', padding: 24 }} onClick={running ? undefined : onClose}>
      <div className="card fade-up" style={{ width: 'min(560px, 100%)', maxHeight: 'calc(80vh / var(--z, 1))', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span className="card-title"><Icon name="play" size={13} />{routine.title}</span>
          <button className="btn sm" onClick={onClose} disabled={running}>{t('routines.close')}</button>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span className="chip"><span className="dot" />{crewName}</span>
            <span className="chip">{t('routines.scheduled', { s: scheduleLabel(routine.schedule, t, DOW) })}</span>
            {routine.lastRun && <span className="chip">{t('routines.last', { t: timeAgo(routine.lastRun, lang) })}</span>}
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--fg-2)', background: 'var(--card-2)', borderRadius: 10, padding: '10px 14px' }}>{routine.prompt}</p>
          {!result && (
            <button className="btn btn-primary" onClick={runNow} disabled={running} style={{ justifySelf: 'start' }}>
              {running ? <><Spinner /> {t('routines.running')}</> : t('routines.runNow')}
            </button>
          )}
          {error && <p style={{ fontSize: 12.5, color: 'var(--danger)' }}>{error}</p>}
          {result && (
            <div className="card" style={{ background: 'var(--card-2)', padding: '12px 16px' }}>
              <div className="microlabel" style={{ marginBottom: 6 }}>{t('routines.resultTitle')}</div>
              <p style={{ fontSize: 13, whiteSpace: 'pre-wrap', lineHeight: 1.65, maxHeight: 240, overflowY: 'auto' }}>{result}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
