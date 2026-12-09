'use client';
// 아티팩트 화면의 왼쪽 패널 — 에이전트 목록 자리에 「폴더 · 종류 · 거르기」(에이미 Artifacts 왼쪽 열, 설정 화면이 설정 메뉴를 두는 방식과 같음).
// 고른 값은 주소 인자(?kind=·src=·team=·agent=·period=)로만 들고, 화면(artifacts/page.jsx)이 읽는다.
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Icon } from '../../ui';
import { useLang } from '../../i18n';
import { KINDS, KIND_ICON, PERIODS, readFilter } from './artifacts/model.mjs';

export default function ArtifactsSide({ ws, agents = [] }) {
  const { t } = useLang();
  const sp = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const f = readFilter(sp);
  const href = (patch) => {
    const u = new URLSearchParams(sp?.toString() ?? '');
    for (const [k, v] of Object.entries(patch)) { if (v === '' || v === 0 || v == null) u.delete(k); else u.set(k, String(v)); }
    const s = u.toString();
    return `${pathname}${s ? `?${s}` : ''}`;
  };
  const teams = [...new Set(agents.map((a) => a.team).filter(Boolean))];
  const pick = (k) => (e) => router.replace(href({ [k]: e.target.value }), { scroll: false });
  return (
    <div className="side-art-menu">
      <div className="side-group">{t('art.folders')}</div>
      <Link href={href({ kind: '' })} className={`nav-item${!f.kind ? ' active' : ''}`} scroll={false}><Icon name="grid" size={16} /> {t('art.all')}</Link>

      <div className="side-group">{t('art.kinds')}</div>
      <Link href={href({ kind: '' })} className={`nav-item${!f.kind ? ' active' : ''}`} scroll={false}><Icon name="grid" size={16} /> {t('art.kind.all')}</Link>
      {KINDS.map((k) => (
        <Link key={k} href={href({ kind: k })} className={`nav-item${f.kind === k ? ' active' : ''}`} scroll={false}><Icon name={KIND_ICON[k]} size={16} /> {t(`art.kind.${k}`)}</Link>
      ))}

      <div className="side-group">{t('art.filter')}</div>
      <label className="side-art-field"><span>{t('art.f.src')}</span>
        <select value={f.src} onChange={pick('src')}><option value="">{t('art.any')}</option><option value="upload">{t('art.src.upload')}</option><option value="made">{t('art.src.madeAll')}</option></select>
      </label>
      <label className="side-art-field"><span>{t('art.f.team')}</span>
        <select value={f.team} onChange={pick('team')}><option value="">{t('art.any')}</option>{teams.map((x) => <option key={x} value={x}>{x}</option>)}</select>
      </label>
      <label className="side-art-field"><span>{t('art.f.agent')}</span>
        <select value={f.agent} onChange={pick('agent')}><option value="">{t('art.any')}</option>{agents.map((a) => <option key={a.slug} value={a.slug}>{a.name}</option>)}</select>
      </label>
      <label className="side-art-field"><span>{t('art.f.period')}</span>
        <select value={String(f.period)} onChange={pick('period')}>{PERIODS.map((d) => <option key={d} value={d}>{d ? t('art.period.days', { n: d }) : t('art.period.all')}</option>)}</select>
      </label>
    </div>
  );
}
