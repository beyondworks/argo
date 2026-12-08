'use client';
// 데크 홈 위젯(2판, 2026-12-08) — 유건님이 보여 주신 에이미 홈(오늘 사용량 링 · 진행 중인 대화 · 일정·할 일·메일 벤토)과
// 같은 구성을 Argo 데이터로 만든다. 카드 머리 = 연한 색 원 아이콘 + 제목 + 오른쪽 칩/이동, 본문은 짧게(규칙 7-13).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Avatar, Icon, Skeleton, api, timeAgo } from '../../ui';
import { useLang } from '../../i18n';
import { RUNNER_LOGO_SVG } from '../../runner-logos.mjs';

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

/** 오늘 사용량 — 러너 구독 한도 창(5시간·7일)의 가장 높은 사용률을 링으로. 러너가 여럿이면 점으로 고른다. */
export function UsageWidget({ ws, limits, notice = null }) {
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
            <span className="wusage-foot"><span className="chip">{RUNNER_LABELS[cur.runner] ?? cur.runner}</span></span>
          )}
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
                <span className="wrow-main one-line"><span className="wrow-title">{name(r.slug)}</span><span className="wrow-sub">{r.gist || r.msg || ''}</span></span>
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

/** 에이전트 — 크루 몇 명과 역할, 영입 이동 */
export function TeamWidget({ ws, agents }) {
  const { t } = useLang();
  if (agents === null) return ( // 불러오는 중 — 「0명·아직 없습니다」로 거짓 빈 상태를 보이지 않는다
    <WCard icon="user" tone="team" title={t('home.team')}><SkelRows n={3} /></WCard>
  );
  return (
    <WCard icon="user" tone="team" title={t('home.team')} aside={<button type="button" className="chip wlink" onClick={() => window.dispatchEvent(new Event('argo:side-search'))}>{agents.length > 3 ? `${t('home.teamCount', { n: 3 })}+` : t('home.teamCount', { n: agents.length })} <Icon name="arrow" size={11} /></button>}>
      {agents.length ? (
        <ul className="wlist">
          {agents.slice(0, 3).map((a) => (
            <li key={a.slug}><Link href={`/c/${ws}/crew/${a.slug}`} className="wrow"><Avatar name={a.name} orb={a.orb} sm /><span className="wrow-main one-line"><span className="wrow-title">{a.name}</span><span className="wrow-sub">{a.role}</span></span></Link></li>
          ))}
        </ul>
      ) : <div className="wempty left"><p>{t('deck.noCrewYet')}</p></div>}
    </WCard>
  );
}

/** 루틴 — 켜진 루틴의 다음 시각 */
export function RoutinesWidget({ ws, agents }) {
  const { t } = useLang();
  const list = useLive(`/api/companies/${ws}/routines`, 0, (x) => x.routines ?? []);
  const on = (list ?? []).filter((r) => r.enabled);
  const name = (slug) => agents.find((a) => a.slug === slug)?.name ?? slug;
  const when = (s) => (s?.times?.length ? s.times.join(' · ') : s?.time ?? '');
  return (
    <WCard icon="clock" tone="routines" title={t('home.routines')}
      aside={<Link href={`/c/${ws}/routines`} className="chip wlink">{on.length > 3 ? `${t('home.routinesCount', { n: 3 })}+` : t('home.routinesCount', { n: on.length })} <Icon name="arrow" size={11} /></Link>}>
      {on.length ? (
        <ul className="wlist">
          {on.slice(0, 3).map((r) => (
            <li key={r.id} className="wrow static"><span className="wrow-time">{when(r.schedule)}</span><span className="wrow-main one-line"><span className="wrow-title">{r.title}</span><span className="wrow-sub">{name(r.agentSlug)}</span></span></li>
          ))}
        </ul>
      ) : <div className="wempty left"><p>{t('home.routinesEmpty')}</p></div>}
    </WCard>
  );
}

/** 쪽지함 — 보낼 차례를 기다리는 쪽지 수 */
export function MailWidget({ ws }) {
  const { t } = useLang();
  const m = useLive(`/api/companies/${ws}/mail`, 30000, (x) => ({ pending: x.pending?.length ?? 0, dead: x.dead?.length ?? 0 }));
  return (
    <WCard icon="mail" tone="mail" title={t('home.mail')}
      aside={<Link href={`/c/${ws}/mail`} className="chip wlink">{t('home.open')} <Icon name="arrow" size={11} /></Link>}>
      {(m?.pending ?? 0) + (m?.dead ?? 0) > 0 ? (
        <div className="wbig"><span className="wbig-num">{m.pending}</span><span className="wbig-label">{t('home.mailPending')}</span>
          {m.dead > 0 && <span className="chip danger" style={{ marginLeft: 'auto' }}>{t('home.mailFailed', { n: m.dead })}</span>}</div>
      ) : <div className="wempty left"><p>{t('home.mailEmpty')}</p></div>}
    </WCard>
  );
}

/** 기억 — 기억 수 + 이번 주 배운 주제 + 최근 세 건(옛 데크의 기억 지표와 최근 기억 표를 하나로) */
export function MemoryWidget({ ws, count, learned, memories }) {
  const { t, lang } = useLang();
  return (
    <WCard icon="memory" tone="memory" title={t('deck.memory')}
      aside={<Link href={`/c/${ws}/vault`} className="chip wlink">{t('home.memoryCount', { n: count ?? 0 })} <Icon name="arrow" size={11} /></Link>}>
      {learned > 0 && <p className="wnote">{t('deck.learnedTopics', { n: learned })}</p>}
      {memories?.length ? (
        <ul className="wlist">
          {memories.slice(0, 3).map((m) => (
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
