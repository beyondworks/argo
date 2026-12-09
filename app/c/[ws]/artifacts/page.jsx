'use client';
// 아티팩트(유건 2026-12-08 「Aimee 참고해서 '아티팩트' 새로 만들어줘」) — 회사에서 오간 파일(사람이 올린 첨부 + 에이전트가 만든 파일)을 한곳에.
// 에이미 Artifacts 결: 머리 「모든 아티팩트 N개」 + 찾기 + 격자/목록, 카드 = 미리보기 + 이름 + 「출처 · 날짜」.
// 종류·출처·팀·에이전트·기간 거르기는 왼쪽 패널(artifacts-side.jsx)이 주소 인자로 바꾸고, 이 화면은 주소만 읽는다.
// 목록은 서버 GET /api/companies/{ws}/artifacts(백엔드 요청 중). 없으면 「아직 지원하지 않아요」를 보인다.
import { use, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Icon, Skeleton, api, timeAgo, artifactDownload, isTauriApp } from '../../../ui';
import { ArtifactViewer } from '../artifact-chips';
import { useLang } from '../../../i18n';
import { KIND_ICON, kindOf, readFilter, applyFilter, fileUrl, fmtSize } from './model.mjs';

const VIEW_KEY = 'argo-artifacts-view';

export default function ArtifactsPage({ params }) {
  const { ws } = use(params);
  const { t, lang } = useLang();
  const sp = useSearchParams();
  const f = readFilter(sp);
  const [items, setItems] = useState(null); // null = 불러오는 중, false = 서버가 아직 지원 안 함
  const [agents, setAgents] = useState([]);
  const [q, setQ] = useState('');
  const [view, setView] = useState('grid');
  const [open, setOpen] = useState(null); // 크게 보는 그림
  const [doc, setDoc] = useState(null); // 그림 밖 파일 보기 창(rel) — 앱 웹뷰는 window.open·파일 주소 이동을 막으므로 앱에서만 앱 안 창으로 연다(브라우저는 새 탭 — 영상·소리를 바로 재생)

  useEffect(() => { try { const v = localStorage.getItem(VIEW_KEY); if (v === 'list' || v === 'grid') setView(v); } catch { /* 기본 격자 */ } }, []);
  const pickView = (v) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* 이번 화면만 */ } };
  useEffect(() => {
    let live = true;
    api(`/api/companies/${ws}/artifacts`).then((d) => live && setItems(Array.isArray(d.items) ? d.items : [])).catch(() => live && setItems(false));
    api(`/api/companies/${ws}`).then((d) => live && setAgents(d.agents ?? [])).catch(() => {});
    return () => { live = false; };
  }, [ws]);
  useEffect(() => {
    if (!open) return;
    const esc = (e) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);

  const list = useMemo(() => (items ? applyFilter(items, f, { q, agents }) : []), [items, f.kind, f.src, f.team, f.agent, f.period, q, agents]);
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? '';
  const srcLabel = (it) => (it.source === 'made' ? (nameOf(it.slug) || t('art.src.made')) : t('art.src.upload'));
  const when = (it) => timeAgo(Number(it.mtime), lang);
  const title = f.kind ? t(`art.kind.${f.kind}`) : t('art.all');

  return (
    <div className="art-page">
      <div className="art-head">
        <h1 className="art-title">{title}{items ? <span className="art-count">{t('art.count', { n: list.length })}</span> : null}</h1>
        <span style={{ flex: 1 }} />
        <label className="art-search">
          <Icon name="search" size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('art.searchPh')} aria-label={t('art.searchPh')} />
          {q && <button type="button" aria-label={t('art.searchClear')} onClick={() => setQ('')}><Icon name="plus" size={13} style={{ transform: 'rotate(45deg)' }} /></button>}
        </label>
        <div className="art-views" role="group" aria-label={t('art.view')}>
          <button type="button" aria-pressed={view === 'grid'} aria-label={t('art.viewGrid')} data-tip={t('art.viewGrid')} onClick={() => pickView('grid')}><Icon name="grid" size={14} /></button>
          <button type="button" aria-pressed={view === 'list'} aria-label={t('art.viewList')} data-tip={t('art.viewList')} onClick={() => pickView('list')}><Icon name="list" size={14} /></button>
        </div>
      </div>

      {items === null ? (
        <div className="art-grid" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <div key={i} className="art-card skel"><Skeleton h={128} style={{ borderRadius: 12 }} /><Skeleton h={12} w="70%" /><Skeleton h={10} w="40%" /></div>)}</div>
      ) : items === false ? (
        <div className="art-empty"><Icon name="shapes" size={22} /><p className="art-empty-title">{t('art.unsupported')}</p></div>
      ) : !list.length ? (
        <div className="art-empty"><Icon name="shapes" size={22} /><p className="art-empty-title">{items.length ? t('art.noMatch') : t('art.empty')}</p>{!items.length && <p className="art-empty-sub">{t('art.emptyHint')}</p>}</div>
      ) : view === 'grid' ? (
        <div className="art-grid">
          {list.map((it) => { const k = kindOf(it); return (
            <div key={it.rel} className="art-card">
              <button type="button" className="art-thumb" onClick={() => (k === 'image' ? setOpen(it) : isTauriApp() ? setDoc(it.rel) : window.open(fileUrl(ws, it.rel), '_blank', 'noopener'))} aria-label={`${t('art.open')} · ${it.name}`}>
                {k === 'image' ? <img src={fileUrl(ws, it.rel)} alt="" loading="lazy" /> : <span className="art-thumb-icon"><Icon name={KIND_ICON[k]} size={22} /><span className="art-ext">{(it.ext || it.name.split('.').pop() || '').toUpperCase()}</span></span>}
              </button>
              <div className="art-name" title={it.name}>{it.name}</div>
              <div className="art-meta">{[srcLabel(it), when(it)].filter(Boolean).join(' · ')}</div>
              <div className="art-acts">
                {it.slug && <Link href={`/c/${ws}/crew/${it.slug}`} className="art-act" aria-label={t('art.toChat')} data-tip={t('art.toChat')}><Icon name="external" size={13} /></Link>}
                <a href={fileUrl(ws, it.rel, true)} download={it.name} onClick={artifactDownload(fileUrl(ws, it.rel), it.name)} className="art-act" aria-label={t('art.download')} data-tip={t('art.download')}><Icon name="download" size={13} /></a>
              </div>
            </div>
          ); })}
        </div>
      ) : (
        <div className="art-list" role="table" aria-label={t('art.listLabel')}>
          <div className="art-row head" role="row"><span>{t('art.col.name')}</span><span>{t('art.col.kind')}</span><span>{t('art.col.src')}</span><span>{t('art.col.date')}</span><span>{t('art.col.size')}</span><span /></div>
          {list.map((it) => { const k = kindOf(it); return (
            <div key={it.rel} className="art-row" role="row">
              <button type="button" className="art-row-name" onClick={() => (k === 'image' ? setOpen(it) : isTauriApp() ? setDoc(it.rel) : window.open(fileUrl(ws, it.rel), '_blank', 'noopener'))}>
                <Icon name={KIND_ICON[k]} size={15} /><span>{it.name}</span>
              </button>
              <span>{t(`art.kind.${k}`)}</span><span>{srcLabel(it)}</span><span>{when(it)}</span><span>{fmtSize(Number(it.size))}</span>
              <span className="art-row-acts">
                {it.slug && <Link href={`/c/${ws}/crew/${it.slug}`} className="art-act" aria-label={t('art.toChat')} data-tip={t('art.toChat')}><Icon name="external" size={13} /></Link>}
                <a href={fileUrl(ws, it.rel, true)} download={it.name} onClick={artifactDownload(fileUrl(ws, it.rel), it.name)} className="art-act" aria-label={t('art.download')} data-tip={t('art.download')}><Icon name="download" size={13} /></a>
              </span>
            </div>
          ); })}
        </div>
      )}

      {/* 크게 보기는 body로 올린다 — 본문 패널(.content-row)의 블러가 고정 위치의 기준을 패널로 바꿔 패널 안만 덮었다 */}
      {doc && <ArtifactViewer ws={ws} rel={doc} onClose={() => setDoc(null)} />}
      {open && createPortal(
        <div className="art-lightbox" role="dialog" aria-modal="true" aria-label={open.name} onClick={(e) => { if (e.target === e.currentTarget) setOpen(null); }}>
          <figure className="art-lightbox-card">
            <img src={fileUrl(ws, open.rel)} alt={open.name} />
            <figcaption>
              <span className="art-name">{open.name}</span>
              <span className="art-meta">{[srcLabel(open), when(open), fmtSize(Number(open.size))].filter(Boolean).join(' · ')}</span>
              <span style={{ flex: 1 }} />
              <a href={fileUrl(ws, open.rel, true)} download={open.name} onClick={artifactDownload(fileUrl(ws, open.rel), open.name)} className="art-pill"><Icon name="download" size={13} />{t('art.download')}</a>
              <button type="button" className="art-pill" onClick={() => setOpen(null)}>{t('art.close')}</button>
            </figcaption>
          </figure>
        </div>,
        document.body,
      )}
    </div>
  );
}
