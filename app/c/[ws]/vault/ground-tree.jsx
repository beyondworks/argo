'use client';
// 기억 탐색기 — 옵시디언 볼트와 같은 실제 폴더 트리(유건 2026-12-09 「옵시디언 볼트랑 똑같이 워크트리 형태로 만들면 돼.
// 눈에 안 보이는 그라운드 설계만 그 안에 들어가 있으면 됨」).
// - 서버에 그라운드가 있으면 GET ground/tree?dir= 로 폴더를 한 단계씩 받는다(층·원천은 트리에 그리지 않는다 — 안 보이는 설계).
// - 그라운드가 꺼졌거나(off) 옛 서버(404)면 지금 받는 문서 목록(docs·projects)의 rel 경로로 같은 모양의 트리를 만든다.
import { useEffect, useRef, useState } from 'react';
import { Icon, Spinner, api } from '../../../ui';
import { buildLocalTree, sortEntries, folderLabel, isMd, TOP_ICON } from './ground-tree-calc.mjs';

/** 트리 원천 — 'ground'(서버 목록) | 'local'(문서 목록에서 만든 트리) | null(판정 중·비활성) */
export function useTreeSource(ws, bump, enabled = true) {
  const [mode, setMode] = useState(null);
  const [root, setRoot] = useState(null);
  useEffect(() => {
    if (!enabled) { setMode(null); setRoot(null); return; }
    let live = true;
    api(`/api/companies/${ws}/ground/tree?dir=`)
      .then((d) => { if (!live) return; if (d?.off || !Array.isArray(d?.entries)) setMode('local'); else { setMode('ground'); setRoot(d.entries); } })
      .catch(() => { if (live) setMode('local'); });
    return () => { live = false; };
  }, [ws, bump, enabled]);
  return { mode, root };
}

export function GroundTree({ ws, mode, root, docs, projects, sort, gen, bump, activeKey, onOpen, t }) {
  const meta = useRef(new Map()); // rel → 문서 목록의 항목(제목·편집 가능 여부)
  meta.current = new Map((docs ?? []).concat(projects ?? []).map((d) => [d.rel, d]));
  const local = mode === 'local' ? buildLocalTree(docs ?? [], projects ?? []) : null;
  const top = mode === 'ground' ? root : local?.entries;
  if (mode === null || !top) return <div style={{ padding: '6px 10px' }}><Spinner size={13} /></div>;
  return (
    <div role="tree" aria-label={t('nav.memory')}>
      {sortEntries(top, sort, { top: true }).map((e) => <Node key={e.rel} e={e} depth={0} {...{ ws, mode, local, sort, gen, bump, activeKey, onOpen, meta, t }} />)}
    </div>
  );
}

function Node({ e, depth, ws, mode, local, sort, gen, bump, activeKey, onOpen, meta, t }) {
  if (e.type === 'dir') return <Dir {...{ e, depth, ws, mode, local, sort, gen, bump, activeKey, onOpen, meta, t }} />;
  const d = meta.current.get(e.rel);
  const title = d?.title ?? e.name.replace(/\.md$/i, '');
  const key = isMd(e.name) ? `doc:${e.rel}` : `file:${e.rel}`;
  return (
    <button type="button" role="treeitem" className={`row${activeKey === key ? ' active' : ''}`} title={e.rel}
      style={{ paddingLeft: 28 }} onClick={(ev) => onOpen(e, ev)}>{/* 8(행 여백)+12(캐럿)+8(간격) — 옆 폴더 이름과 같은 선 */}
      <span style={{ minWidth: 0, flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{title}</span>
      {!isMd(e.name) && e.ext ? <span className="vs-ext">{e.ext.toUpperCase()}</span> : null}
    </button>
  );
}

function Dir({ e, depth, ws, mode, local, sort, gen, bump, activeKey, onOpen, meta, t }) {
  const [open, setOpen] = useState(false);
  const [kids, setKids] = useState(mode === 'local' ? e.entries ?? [] : null);
  const [err, setErr] = useState('');
  useEffect(() => { if (gen > 0) setOpen(false); }, [gen]); // 모두 접기
  useEffect(() => { if (mode === 'local') setKids(e.entries ?? []); }, [mode, e]);
  useEffect(() => { // 서버 트리 — 펼칠 때 한 단계 받기, 기억이 바뀌면(bump) 펼친 폴더만 다시 받기
    if (mode !== 'ground' || !open) return;
    let live = true;
    api(`/api/companies/${ws}/ground/tree?dir=${encodeURIComponent(e.rel)}`)
      .then((d) => { if (live) { setKids(d.entries ?? []); setErr(''); } })
      .catch((x) => { if (live) setErr(String(x.message)); });
    return () => { live = false; };
  }, [mode, open, ws, e.rel, bump]);
  const label = depth === 0 ? folderLabel(e.name, t) : e.name;
  return (
    <div role="group">
      <button type="button" role="treeitem" aria-expanded={open} className="row vs-folder" title={e.rel} onClick={() => setOpen((v) => !v)}>
        <span aria-hidden="true" className="vs-caret" style={{ transform: open ? 'none' : 'rotate(-90deg)' }}><Icon name="chevron" size={12} strokeWidth={2} /></span>
        {depth === 0 && <span className="vs-folder-icon" aria-hidden="true"><Icon name={TOP_ICON[e.name] ?? 'folder'} size={15} /></span>}
        <span style={{ minWidth: 0, flex: 1, fontWeight: 500, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{label}</span>
        {e.count != null && <span className="vs-count">{e.count}</span>}
      </button>
      {open && (
        <div className="tree-kids">
          {err ? <p className="vs-msg">{err}</p> : kids === null ? <div style={{ padding: '4px 21px' }}><Spinner size={12} /></div>
            : kids.length === 0 ? <p className="vs-msg">{t('vault.folderEmpty')}</p>
            : sortEntries(kids, sort).map((k) => <Node key={k.rel} e={k} depth={depth + 1} {...{ ws, mode, local, sort, gen, bump, activeKey, onOpen, meta, t }} />)}
        </div>
      )}
    </div>
  );
}
