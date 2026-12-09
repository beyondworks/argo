'use client';
// 입력창 아래 줄 — 권한 · 모델 · 러너를 따로 보이는 선택으로(유건 2026-12-08 「대화창 아래에 권한 설정, 모델 및 러너 선택 가능하게」,
// 견본: 에이미 composer-bar 「전체 권한 · 모델 Claude Opus 5.5 ⌄ · ✳ 러너 Claude Code ⌄」).
// 러너·모델은 종전 ModelMenu와 같은 저장 경로(onChange → saveRunner → 에이전트 PATCH)라 서버가 이미 따른다.
// 권한은 지금 회사 단위 「풀 오토」(PUT /api/companies/:ws { fullAuto })에 잇는다 — 대화별 권한 단계는 백엔드 작업(_ops/아르고/딥시크 러너·모델 정리 README 참고).
import { useEffect, useRef, useState, Fragment } from 'react';
import Link from 'next/link';
import { Icon, Spinner, api } from '../../../../ui';
import { useLang } from '../../../../i18n';
import { normalizeCrewEffort } from '../../../../../src/model-effort.mjs';
import { PICK_ORDER } from '../../../../runner-connect';
import { RUNNER_LOGO_SVG } from '../../../../runner-logos.mjs';

/** 위로 열리는 작은 메뉴 — 바깥 클릭·Esc로 닫힌다 */
function DropMenu({ label, disabled, align = 'right', children, className = '' }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={box} className={`ce-drop ${className}`.trim()}>
      <button type="button" className="ce-btn" disabled={disabled} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
        <Icon name="chevron" size={12} strokeWidth={2} />
      </button>
      {open && (
        <div className={`card card-float ce-menu ${align}`} role="menu" onClick={(e) => { if (e.target.closest('[data-close]')) setOpen(false); }}>
          {children}
        </div>
      )}
    </div>
  );
}

const Logo = ({ id }) => (RUNNER_LOGO_SVG[id]
  ? <span className="runner-logo ce-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: RUNNER_LOGO_SVG[id] }} />
  : null);

/** 러너 선택 — 연결된 러너만 고를 수 있고, 바꾸면 모델은 그 러너 기본으로(빈 값) */
export function RunnerSelect({ ws, runners, sel, onChange, disabled }) {
  const { t } = useLang();
  const auto = !sel.runner ? PICK_ORDER.map((id) => runners?.find((r) => r.id === id)).find((r) => r?.authed) : null;
  const cur = runners?.find((r) => r.id === sel.runner) ?? auto;
  const list = (runners ?? []).filter((r) => !r.hidden || r.id === sel.runner);
  const label = (
    <>
      {cur && <Logo id={cur.id} />}
      <span className="ce-k">{t('composer.runner')}</span>
      <span className="ce-v">{runners === null ? '…' : cur ? cur.name : t('chat.runnerAuto')}{!sel.runner && cur ? ` · ${t('composer.auto')}` : ''}</span>
    </>
  );
  return (
    <DropMenu label={label} disabled={disabled || runners === null}>
      <button type="button" role="menuitemradio" aria-checked={!sel.runner} data-close className="ce-item"
        onClick={() => onChange({ ...sel, runner: '', model: '', effort: normalizeCrewEffort(sel.effort, '', '') })}>
        <span className="ce-item-main">{t('runner.autoOption')}</span>{!sel.runner && <Icon name="check" size={13} />}
      </button>
      {/* 연결된 러너를 위로 모으고, 연결 안 된 러너는 머리말 아래로(유건 2026-12-09 「연결된 러너들이 상단에 모여서 보이게」) */}
      {[list.filter((r) => r.authed), list.filter((r) => !r.authed)].map((group, gi) => group.length > 0 && (
        <Fragment key={gi}>
          {gi === 1 && <div className="ce-label">{t('runner.notConnectedHead')}</div>}
          {group.map((r) => (
            <button key={r.id} type="button" role="menuitemradio" aria-checked={sel.runner === r.id} data-close className="ce-item"
              disabled={!r.authed} onClick={() => onChange({ ...sel, runner: r.id, model: '', effort: normalizeCrewEffort(sel.effort, r.id, '') })}>
              <Logo id={r.id} />
              <span className="ce-item-main">{r.name}</span>
              {!r.authed && !r.hidden && ws && <Link href={`/c/${ws}/settings?ai=1`} className="ce-item-link" onClick={(e) => e.stopPropagation()}>{t('runner.connectLink')}</Link>}
              {sel.runner === r.id && <Icon name="check" size={13} />}
            </button>
          ))}
        </Fragment>
      ))}
    </DropMenu>
  );
}

/** 모델 선택 — 지금 러너(자동이면 자동이 고를 러너)의 모델만 */
export function ModelSelect({ runners, sel, onChange, disabled }) {
  const { t } = useLang();
  const auto = !sel.runner ? PICK_ORDER.map((id) => runners?.find((r) => r.id === id)).find((r) => r?.authed) : null;
  const r = runners?.find((x) => x.id === sel.runner) ?? auto;
  const models = r?.models ?? [];
  const cur = models.find((m) => m.id === sel.model);
  const label = (
    <>
      <span className="ce-k">{t('composer.model')}</span>
      <span className="ce-v">{runners === null ? '…' : cur?.label ?? (sel.model || t('composer.default'))}</span>
    </>
  );
  return (
    <DropMenu label={label} disabled={disabled || runners === null || !r}>
      <button type="button" role="menuitemradio" aria-checked={!sel.model} data-close className="ce-item"
        onClick={() => onChange({ ...sel, runner: sel.runner || '', model: '', effort: normalizeCrewEffort(sel.effort, sel.runner || '', '') })}>
        <span className="ce-item-main">{t('composer.default')}</span>{!sel.model && <Icon name="check" size={13} />}
      </button>
      {models.map((m) => (
        <button key={m.id} type="button" role="menuitemradio" aria-checked={sel.model === m.id} data-close className="ce-item"
          disabled={!r.authed}
          onClick={() => onChange({ ...sel, runner: r.id, model: m.id, effort: normalizeCrewEffort(sel.effort, r.id, m.id) })}>
          <span className="ce-item-main">{m.label}</span>
          {m.free && <span className="ce-badge">{t('runner.freeBadgeShort')}</span>}
          {sel.model === m.id && <Icon name="check" size={13} />}
        </button>
      ))}
    </DropMenu>
  );
}

/** 권한 — 에이전트 단위(#1227: PATCH agents/[slug] { permission }). '' = 회사 풀 오토 따름, 'ask' = 승인 받기, 'full' = 전체 권한.
    서버가 돌려준 값이 실제 저장값이다. 보내기·삭제·결제·민감 설정은 'full'이어도 결재. */
export function PermissionSelect({ ws, slug, disabled }) {
  const { t } = useLang();
  const [perm, setPerm] = useState(null);      // '' | 'ask' | 'full'
  const [company, setCompany] = useState(false); // 회사 풀 오토 — '' 일 때 실제로 어느 쪽인지 보이게
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPerm(null);
    api(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`).then((d) => setPerm(['ask', 'full'].includes(d.permission ?? d.meta?.permission) ? (d.permission ?? d.meta.permission) : '')).catch(() => setPerm(''));
    api(`/api/companies/${ws}`).then((d) => setCompany(d.company?.fullAuto === true)).catch(() => {});
  }, [ws, slug]);
  const save = async (next) => {
    if (busy || next === perm) return;
    setBusy(true);
    const prev = perm; setPerm(next);
    try {
      const r = await fetch(`/api/companies/${ws}/agents/${encodeURIComponent(slug)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ permission: next }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setPerm(prev); else if (typeof d.permission === 'string') setPerm(d.permission);
    } catch { setPerm(prev); } finally { setBusy(false); }
  };
  const effFull = perm === 'full' || (perm === '' && company);
  const label = (
    <>
      {busy ? <Spinner size={12} /> : <Icon name="shield" size={14} />}
      {/* 에이미처럼 지금 적용되는 단계 하나만(「전체 권한」·「승인 받기」). 회사 설정을 따르는지는 메뉴 첫 줄 체크로 보인다 */}
      <span className="ce-v">{perm === null ? '…' : t(effFull ? 'perm.full' : 'perm.ask')}</span>
    </>
  );
  return (
    <DropMenu label={label} disabled={disabled || perm === null} align="left" className={effFull ? 'ce-perm perm-full' : 'ce-perm'}>
      {/* 에이미 권한 메뉴 결 — 구역 이름 · 항목마다 왼쪽 방패 아이콘(전체 권한은 주의색 느낌표 방패) · 제목 + 설명 두 줄 · 고른 것 오른쪽 체크 */}
      <div className="ce-label">{t('perm.title')}</div>
      {[['', 'followCompany'], ['ask', 'ask'], ['full', 'full']].map(([v, k]) => (
        <button key={k} type="button" role="menuitemradio" aria-checked={perm === v} data-close className={`ce-item ce-item-2${v === 'full' ? ' tone-warn' : ''}`} onClick={() => save(v)}>
          <span className="ce-item-icon"><Icon name={v === 'full' ? 'shield' : 'shieldPlain'} size={15} /></span>
          <span className="ce-item-main"><b>{t(`perm.${k}`)}</b><span>{t(`perm.${k}.desc`, { state: t(company ? 'perm.full' : 'perm.ask') })}</span></span>
          {perm === v && <Icon name="check" size={13} />}
        </button>
      ))}
      <p className="ce-note">{t('perm.fullHint')}</p>
    </DropMenu>
  );
}
