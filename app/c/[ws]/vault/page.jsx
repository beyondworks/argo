'use client';
// 기억 — 옵시디언식 워크스페이스(2026-08-21 유건 지시: "옵시디언 레이아웃 그대로 / 가로로 창 여러 개 /
// 한 화면에 패널·내용·그래프 중첩 금지").
// 좌: 파일 트리(풀블리드). 우: **탭이 있는 창(pane)** — 그래프 뷰도 한 탭, 문서도 각각 한 탭.
// 창은 최대 2개를 가로로 나란히(옆에 열기). 창 안에서는 한 번에 한 탭만 보인다(중첩 없음).
// 페이지는 뷰포트 높이에 고정되고 스크롤은 각 패널 안에서만 일어난다.
import { prefersDark, onDarkChange } from '../../../prefers.mjs';
import { Suspense, use, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { createPortal } from 'react-dom';
import { Icon, Markdown, Spinner, Skeleton, DangerModal, api, imeGuard, timeAgo, tsFromRel, resolveWikiRel, artifactDownload, isTauriApp } from '../../../ui';
import { ArtifactViewer } from '../artifact-chips';
import { subscribeSearch } from '../search-bus.mjs'; // 상단 검색 받기(UL10)
import { Graph2D } from '../graph2d'; // 2D 옵시디언식 — 3D 별자리(graphview)는 데크 위젯 전용
import { useLang } from '../../../i18n';
import { sideParam, withSide } from '../split.mjs';
import { useSplitAlive } from '../split-alive';
import styles from './responsive.module.css';
import { dispZoom } from '../zoom-math.mjs'; // 표시 배율 — 커서(뷰포트 px)→CSS px 환산(#334)
import { vaultSaveOutcome, stripFrontmatter } from './vault-doc.mjs';
import { useTheme } from '../../../theme';
import { ImportCard } from '../import-card';
import { MemorySphere, lightCluster } from '../memory-sphere'; // 에이미 기억 구(입자 3D)
import { clustersFromDocs } from './clusters.mjs';
import { GroundTree, useTreeSource } from './ground-tree'; // 실제 폴더 트리(그라운드 S5)
import { isMd, vaultFileUrl } from './ground-tree-calc.mjs';
import { DecisionsView, useDecisionCounts } from './decisions'; // 확인할 결정(그라운드 S6)

const GRAPH_TAB = { id: 'graph', kind: 'graph', root: null };
// 노트 머리의 층 표시 하나(그라운드 S6) — 서버 층 이름 → 화면 문구 키. 모르는 값은 그리지 않는다.
const LAYER_KEY = { confirmed: 'vault.layer.confirmed', candidate: 'vault.layer.candidate', raw: 'vault.layer.raw' };
const MAX_TABS = 10;

export default function VaultPage({ params }) {
  return (
    <Suspense>
      <Vault params={params} />
    </Suspense>
  );
}

function Vault({ params }) {
  const { ws } = use(params);
  const { t, lang } = useLang();
  const initialDoc = useSearchParams().get('doc');
  const router = useRouter();
  // 문서를 보조 패널(split-pane)로 — 주 화면(기억 페이지)은 그대로, ?side=doc:<rel>만 싣는다.
  // 패널 가용 축(실뷰포트 + 표시 배율, split-alive)이 죽었으면 진입로 자체를 넘기지 않는다(null → 행 버튼 미렌더) —
  // SplitPane이 죽은 축에서 null을 그리므로 게이트 없이 side를 세우면 무언 실패(분리 검수 #396 표면 C).
  const splitAlive = useSplitAlive();
  const sideOpen = splitAlive ? (rel) => router.replace(withSide(`${window.location.pathname}${window.location.search}`, sideParam({ type: 'doc', key: rel }))) : null;
  const [docs, setDocs] = useState(null);
  const [projects, setProjects] = useState([]); // 크루 산출물(vault/projects/) — 기억과 별도 축
  const [q, setQ] = useState('');
  const [meta, setMeta] = useState(null); // 회사·크루 — 그래프 크루 연결 토글용
  // 탐색기 툴바 상태(옵시디언): 정렬(수정시각 ↔ 이름)·모두 접기(세대 카운터)·검색 토글
  const [sort, setSort] = useState('mtime');
  const [treeGen, setTreeGen] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const sortDocs = (arr) => (sort === 'name'
    ? [...arr].sort((a, b) => a.title.localeCompare(b.title, 'ko'))
    : [...arr].sort((a, b) => (tsFromRel(b.rel) ?? b.mtime) - (tsFromRel(a.rel) ?? a.mtime)));

  // ── 창(pane)·탭 모델 — 옵시디언 워크스페이스. 창 = { id, tabs:[{id,kind,rel,root}], active }
  const [panes, setPanes] = useState(() => [{
    id: 1,
    tabs: initialDoc ? [GRAPH_TAB, { id: `doc:${initialDoc}`, kind: 'doc', rel: initialDoc }] : [GRAPH_TAB],
    active: initialDoc ? `doc:${initialDoc}` : 'graph',
  }]);
  const [focusPane, setFocusPane] = useState(1); // 마지막으로 만진 창 — 트리 클릭이 여기로 열린다
  const focused = panes.find((p) => p.id === focusPane) ?? panes[0];
  const activeTab = focused?.tabs.find((tb) => tb.id === focused.active) ?? null;
  const activeRel = activeTab?.kind === 'doc' ? activeTab.rel : null;

  /** 탭 열기/활성화 — split이면 두 번째 창에(없으면 만들고), 아니면 포커스 창에. 같은 탭이 있으면 활성화만. */
  function openTab(tab, { split = false } = {}) {
    setPanes((prev) => {
      let target = prev.find((p) => p.id === focusPane) ?? prev[0];
      let next = prev.map((p) => ({ ...p, tabs: [...p.tabs] }));
      if (split) {
        const other = next.find((p) => p.id !== target.id);
        if (other) target = other;
        else { const np = { id: Math.max(...next.map((p) => p.id)) + 1, tabs: [], active: null }; next.push(np); target = np; }
        setFocusPane(target.id);
      }
      const pane = next.find((p) => p.id === target.id);
      if (!pane.tabs.some((tb) => tb.id === tab.id)) {
        if (pane.tabs.length >= MAX_TABS) { // 가장 오래된 비활성 문서 탭부터 밀어낸다
          const i = pane.tabs.findIndex((tb) => tb.kind === 'doc' && tb.id !== pane.active);
          if (i >= 0) pane.tabs.splice(i, 1);
        }
        pane.tabs.push(tab);
      } else if (tab.kind === 'graph') { // 그래프 탭 재열기 = root 갱신
        pane.tabs = pane.tabs.map((tb) => (tb.id === 'graph' ? { ...tb, root: tab.root ?? null } : tb));
      } else if (tab.kind === 'doc' && tab.layer) { // 트리에서 다시 열면 층 표시 갱신
        pane.tabs = pane.tabs.map((tb) => (tb.id === tab.id ? { ...tb, layer: tab.layer } : tb));
      } else if (tab.kind === 'decisions' && tab.initialAll) { // 기록 보기 진입 시 전체 탭으로 전환
        pane.tabs = pane.tabs.map((tb) => (tb.id === tab.id ? { ...tb, initialAll: true } : tb));
      }
      pane.active = tab.id;
      return next;
    });
  }
  const openDoc = (rel, opts) => { if (rel) openTab({ id: `doc:${rel}`, kind: 'doc', rel }, opts); };
  const openGraph = (root = null, opts) => openTab({ ...GRAPH_TAB, root }, opts);
  const openCompose = () => openTab({ id: 'compose', kind: 'compose' });
  function closeTab(paneId, tabId) {
    setPanes((prev) => {
      const next = prev.map((p) => ({ ...p, tabs: [...p.tabs] }));
      const pane = next.find((p) => p.id === paneId);
      if (!pane) return prev;
      const i = pane.tabs.findIndex((tb) => tb.id === tabId);
      if (i < 0) return prev;
      pane.tabs.splice(i, 1);
      if (pane.tabs.length === 0) {
        if (next.length > 1) { const rest = next.filter((p) => p.id !== paneId); setFocusPane(rest[0].id); return rest; }
        pane.tabs.push(GRAPH_TAB); pane.active = 'graph'; return next;
      }
      if (pane.active === tabId) pane.active = pane.tabs[Math.min(i, pane.tabs.length - 1)].id;
      return next;
    });
  }
  const activateTab = (paneId, tabId) => { setFocusPane(paneId); setPanes((prev) => prev.map((p) => (p.id === paneId ? { ...p, active: tabId } : p))); };

  // 트리 패널 폭 — 드래그 핸들로 조절, 기기 로컬 기억(localStorage)
  const [treeW, setTreeW] = useState(300);
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    const saved = Number(localStorage.getItem('argo-vault-tree-w'));
    if (saved >= 220 && saved <= 560) setTreeW(saved);
  }, []);
  useEffect(() => {
    if (!resizing) return;
    const move = (e) => {
      setTreeW(Math.min(560, Math.max(220, (e.clientX - (document.querySelector('.vault-tree')?.getBoundingClientRect().left ?? 0)) / dispZoom())));
    };
    const up = () => { setResizing(false); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, [resizing]);
  useEffect(() => { if (!resizing) localStorage.setItem('argo-vault-tree-w', String(treeW)); }, [treeW, resizing]);

  const [treeBump, setTreeBump] = useState(0); // 기억이 바뀌면 트리(펼친 폴더)·결정 수를 다시 받는다
  function loadDocs(bumpTree = true) {
    return api(`/api/companies/${ws}/vault`)
      .then((d) => { setDocs(d.docs); setProjects(d.projects ?? []); if (bumpTree) setTreeBump((n) => n + 1); })
      .catch(() => setDocs([]));
  }
  useEffect(() => {
    loadDocs(false);
    api(`/api/companies/${ws}`).then(setMeta).catch(() => setMeta({}));
  }, [ws]);

  useEffect(() => {
    return subscribeSearch(window, setQ);
  }, []);

  const [consolidating, setConsolidating] = useState(false);
  const [consolidateMsg, setConsolidateMsg] = useState('');
  async function consolidate() {
    if (consolidating) return;
    setConsolidating(true); setConsolidateMsg('');
    try {
      const r = await api(`/api/companies/${ws}/vault/consolidate`, {});
      setConsolidateMsg(r.notes.length ? t('vault.notesUpdated', { n: r.notes.length }) : t('vault.nothingToConsolidate'));
      await loadDocs();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) {
      setConsolidateMsg(String(e.message));
    } finally {
      setConsolidating(false);
    }
  }

  const visible = (docs ?? []).filter((d) => !q || d.title.toLowerCase().includes(q) || d.excerpt.toLowerCase().includes(q));
  const notes = visible.filter((d) => d.dir === 'notes').sort((a, b) => b.mtime - a.mtime);
  const journals = visible.filter((d) => d.dir === 'journal');
  const convs = visible.filter((d) => d.dir !== 'notes' && d.dir !== 'journal');
  const visibleProjects = (projects ?? []).filter((d) => !q || d.title.toLowerCase().includes(q) || d.project.toLowerCase().includes(q));
  const projectGroups = [];
  {
    const byName = new Map();
    for (const d of visibleProjects) {
      const key = d.project || t('vault.tree.noProject');
      if (!byName.has(key)) { byName.set(key, []); projectGroups.push([key, byName.get(key)]); }
      byName.get(key).push(d);
    }
  }
  // 트리 클릭: 기본 = 포커스 창에서 열기, ⌘/Alt 클릭 = 옆 창에 열기(옵시디언 ⌘클릭 관례)
  const rowOpen = (rel, e) => openDoc(rel, { split: !!(e?.metaKey || e?.altKey) });
  const graphActive = activeTab?.kind === 'graph';

  // ── 에이미 기억 결(유건 2026-12-08 「기억 페이지도 Aimee 디자인으로 적용해줘」) — 글래스 테마만.
  //    탐색기는 왼쪽 패널(에이전트 목록 자리, layout의 #argo-side-slot)로, 본문은 「◎ 기억 N개」 머리 + 그래프가 채우고,
  //    문서·점검·기억 설정은 오른쪽 창의 탭으로 연다(닫으면 그래프만). 다른 테마는 아래 종전 화면 그대로.
  const { theme } = useTheme();
  const glass = String(theme ?? '').startsWith('aimee');
  const [slot, setSlot] = useState(null);
  const [wide, setWide] = useState(false);
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const read = () => { const th = document.documentElement.dataset.theme || ''; setDark(th === 'aimee-dark' || (th === 'aimee' && prefersDark())); };
    read(); const off = onDarkChange(read); window.addEventListener('argo:theme', read);
    return () => { off(); window.removeEventListener('argo:theme', read); };
  }, [theme]);
  const [pickedCluster, setPickedCluster] = useState(null);
  const treeSrc = useTreeSource(ws, treeBump, glass);
  const decCounts = useDecisionCounts(ws, treeBump, glass);
  useEffect(() => {
    if (!glass) { setSlot(null); return; }
    // 레이아웃 재마운트·초기 언어 전환으로 #argo-side-slot DOM 노드가 바뀌면 포털을 새 노드로 다시 붙인다(분리된 노드에 갇히는 현상 방지)
    let cur = null;
    const sync = () => {
      if (cur && cur.isConnected) return;
      const el = document.getElementById('argo-side-slot');
      if (el !== cur) { cur = el; setSlot(el); }
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [glass, lang]);
  if (glass) {
    const pane = panes[0];
    const graphTab = pane.tabs.find((tb) => tb.kind === 'graph') ?? GRAPH_TAB;
    const sideTabs = panes.flatMap((p) => p.tabs).filter((tb) => tb.kind !== 'graph');
    const sideActive = sideTabs.find((tb) => tb.id === pane.active) ?? sideTabs[sideTabs.length - 1] ?? null;
    const paneOf = (tabId) => (panes.find((p) => p.tabs.some((tb) => tb.id === tabId)) ?? pane).id;
    const openSettings = () => openTab({ id: 'settings', kind: 'settings' });
    const clusters = clustersFromDocs(docs ?? [], projects ?? [], { notes: t('vault.tree.notes'), journal: t('vault.tree.journal'), conversations: t('vault.tree.conversations'), other: t('vault.cluster.other') });
    const openCluster = (h) => { setPickedCluster(h); if (h == null || !clusters[h]) return; openTab({ id: `cluster:${clusters[h].key}`, kind: 'cluster', key: clusters[h].key }); };
    const openFile = (rel, size = null) => openTab({ id: `file:${rel}`, kind: 'file', rel, size });
    const openDecisions = (initialAll = false) => openTab({ id: 'decisions', kind: 'decisions', initialAll });
    // 트리 행 열기 — md는 문서 탭(층 표시를 위해 트리 항목의 layer를 싣는다), 그 밖은 파일 페이지
    const treeOpen = (e) => { if (isMd(e.name)) openTab({ id: `doc:${e.rel}`, kind: 'doc', rel: e.rel, layer: e.layer ?? null }); else openFile(e.rel, e.size ?? null); };
    const relOpen = (rel) => { const pj = (projects ?? []).find((d) => d.rel === rel); if (pj?.binary || !isMd(rel)) openFile(rel); else openDoc(rel); };
    const closeAll = () => { setPanes([{ id: 1, tabs: [graphTab], active: 'graph' }]); setFocusPane(1); setWide(false); setPickedCluster(null); };
    const tabTitle = (tb) => (tb.kind === 'cluster' ? (clusters.find((c) => c.key === tb.key)?.name ?? '') : tb.kind === 'file' ? tb.rel.split('/').pop() : tb.kind === 'settings' ? t('vault.settingsTab') : tb.kind === 'decisions' ? t('vault.dec.title') : tb.kind === 'compose' ? t('vault.knowledgeNote') : (docs ?? []).concat(projects ?? []).find((d) => d.rel === tb.rel)?.title ?? tb.rel.split('/').pop());
    const DOTS = ['#8bd17c', '#a78bfa', '#f59e7b', '#5ec8e5', '#f472b6', '#facc15', '#60a5fa', '#34d399'];
    const tree = (
      <div className="vs-tree">
        <div className="vs-head">
          <span className="vs-title">{t('nav.memory')}</span>
          <button className="vs-tb" onClick={() => setSort((x) => (x === 'mtime' ? 'name' : 'mtime'))} aria-label={sort === 'mtime' ? t('vault.sortTime') : t('vault.sortName')} data-tip={sort === 'mtime' ? t('vault.sortTime') : t('vault.sortName')}><Icon name="sort" size={14} /></button>
          <button className="vs-tb" onClick={() => setTreeGen((g) => g + 1)} aria-label={t('vault.collapseAll')} data-tip={t('vault.collapseAll')}><Icon name="collapse" size={14} /></button>
          <button className="vs-tb" onClick={openCompose} aria-label={t('vault.writeNote')} data-tip={t('vault.writeNote')}><Icon name="plus" size={14} /></button>
        </div>
        <label className="vs-search"><Icon name="search" size={13} />
          <input suppressHydrationWarning value={q} onChange={(e) => setQ(e.target.value.toLowerCase())} placeholder={t('vault.searchTree')} aria-label={t('vault.searchTree')} {...imeGuard} />
        </label>
        {consolidateMsg && <p className="vs-msg">{consolidateMsg}</p>}
        <div className="vs-scroll">
          {docs === null ? <Skeleton h={140} /> : (<>
            {q && visible.length === 0 && visibleProjects.length === 0 && <p className="vs-msg">{t('vault.noMemoryMatch')}</p>}
            {decCounts.pending > 0 && (
              <button type="button" className={`row vs-decisions${sideActive?.kind === 'decisions' ? ' active' : ''}`} onClick={() => openDecisions(false)}>
                <span className="vs-dec-dot" aria-hidden="true" />
                <span style={{ flex: 1, minWidth: 0 }}>{t('vault.dec.row')}</span>
                <span className="vs-count">{decCounts.pending}</span>
              </button>
            )}
            {q ? (
              sortDocs([...visible, ...visibleProjects]).map((d) => d.binary
                ? <button key={d.rel} type="button" className="row" style={{ paddingLeft: 21 }} onClick={() => openFile(d.rel)} title={d.rel}><span style={{ minWidth: 0, flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{d.title}</span></button>
                : <FileRow key={d.rel} d={d} active={activeRel === d.rel} onOpen={rowOpen} onSide={null} lang={lang} />)
            ) : (
              <GroundTree ws={ws} mode={treeSrc.mode} root={treeSrc.root} docs={docs} projects={projects} sort={sort} gen={treeGen} bump={treeBump}
                activeKey={sideActive?.id ?? null} onOpen={treeOpen} t={t} />
            )}
            {docs.length === 0 && (projects?.length ?? 0) === 0 && !(treeSrc.mode === 'ground' && treeSrc.root?.length > 0) && <p className="vs-msg">{t('vault.empty')}</p>}
          </>)}
        </div>
        <div className="vs-foot">
          {decCounts.pending === 0 && decCounts.total > 0 && (
            <button type="button" className={`row${sideActive?.kind === 'decisions' ? ' active' : ''}`} onClick={() => openDecisions(true)}><Icon name="checkSquare" size={15} /><span>{t('vault.dec.history')}</span></button>
          )}
          <button className="row" onClick={consolidate} disabled={consolidating} data-tip={t('vault.consolidateHint')}>{consolidating ? <Spinner size={13} /> : <Icon name="bolt" size={15} />}<span>{t('vault.checkup')}</span></button>
          <button className={`row${sideActive?.kind === 'settings' ? ' active' : ''}`} onClick={openSettings}><Icon name="settings" size={15} /><span>{t('vault.settingsTab')}</span></button>
        </div>
      </div>
    );
    return (
      <div className="vg">
        {slot ? createPortal(tree, slot) : null}
        <div className="vg-main">
          <div className="vg-head">
            <Icon name="memory" size={16} />
            <span className="vg-title">{t('nav.memory')}</span>
            <span className="vg-sub">{docs ? t('vault.headCount', { n: docs.length + (projects?.length ?? 0), p: clusters.length }) : ''}</span>
            <button className="vs-tb" onClick={openSettings} aria-label={t('vault.settingsTab')} data-tip={t('vault.settingsTab')}><Icon name="settings" size={14} /></button>
            {graphTab.root && <button className="chip vg-back" onClick={() => openGraph(null)}>{t('graph.backToAll')}</button>}
          </div>
          <div className="vg-graph">
            {docs === null || !meta ? <Skeleton h={320} style={{ margin: 18 }} /> : (
              <MemorySphere clusters={clusters} selected={pickedCluster} dark={dark} onPick={openCluster} label={t('vault.graphTitle')} palette={null} />
            )}
          </div>
        </div>
        {sideActive && (
          <div className={`vg-side${wide ? ' wide' : ''}`}>
            <div className="vg-tabs" role="tablist">
              {sideTabs.map((tb) => (
                <div key={tb.id} role="tab" aria-selected={tb.id === sideActive.id} className={`vg-tab${tb.id === sideActive.id ? ' on' : ''}`} onClick={() => activateTab(paneOf(tb.id), tb.id)} title={tabTitle(tb)}>
                  {tb.kind === 'doc' && <span className="vs-dot" style={{ background: DOTS[Math.abs([...tb.rel].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % DOTS.length] }} aria-hidden="true" />}
                  {tb.kind === 'settings' && <Icon name="settings" size={13} />}
                  {tb.kind === 'cluster' && <span className="vs-dot" style={{ background: clusters.find((c) => c.key === tb.key)?.color }} aria-hidden="true" />}
                  {tb.kind === 'file' && <Icon name="doc" size={13} />}
                  {tb.kind === 'decisions' && <span className="vs-dec-dot" aria-hidden="true" />}
                  <span className="vg-tab-title">{tabTitle(tb)}</span>
                  <button className="vg-tab-x" onClick={(e) => { e.stopPropagation(); closeTab(paneOf(tb.id), tb.id); }} aria-label={t('vault.closeTab')}><Icon name="plus" size={12} style={{ transform: 'rotate(45deg)' }} /></button>
                </div>
              ))}
              <span style={{ flex: 1 }} />
              <button className="vs-tb" onClick={() => setWide((v) => !v)} aria-label={t(wide ? 'vault.narrow' : 'vault.widen')} data-tip={t(wide ? 'vault.narrow' : 'vault.widen')}><Icon name={wide ? 'collapse' : 'external'} size={13} /></button>
              <button className="vs-tb" onClick={closeAll} aria-label={t('vault.closeSide')} data-tip={t('vault.closeSide')}><Icon name="plus" size={14} style={{ transform: 'rotate(45deg)' }} /></button>
            </div>
            <div className="vg-body">
              {sideActive.kind === 'cluster' ? (() => {
                const c = clusters.find((x) => x.key === sideActive.key);
                if (!c) return <p className="vs-msg">{t('vault.noMemoryMatch')}</p>;
                const all = (docs ?? []).concat(projects ?? []);
                return (
                  <div className="vg-cluster">
                    <p className="vg-cluster-head"><span className="vs-dot" style={{ background: c.color }} />{t('vault.clusterHead', { name: c.name, n: c.ids.length })}</p>
                    {c.ids.map((rel) => { const d = all.find((x) => x.rel === rel); if (!d) return null; return (
                      <button key={rel} type="button" className="vg-cluster-item" onClick={() => relOpen(rel)}>
                        <b>{d.title}</b>{d.excerpt ? <span>{d.excerpt}</span> : d.binary ? <span>{fmtSize(d.size)}</span> : null}
                      </button>
                    ); })}
                  </div>
                );
              })() : sideActive.kind === 'file' ? (
                <FileView ws={ws} rel={sideActive.rel} size={sideActive.size ?? null} d={(projects ?? []).find((x) => x.rel === sideActive.rel)} t={t} />
              ) : sideActive.kind === 'decisions' ? (
                <DecisionsView ws={ws} t={t} lang={lang} agents={meta?.agents} initialAll={!!sideActive.initialAll} onOpenSource={(rel) => rel && relOpen(rel)} onChanged={loadDocs} />
              ) : sideActive.kind === 'settings' ? (
                <div className="vg-settings"><ImportCard ws={ws} /></div>
              ) : sideActive.kind === 'compose' ? (
                <ComposeView ws={ws} t={t} onSaved={async (rel) => { await loadDocs(); closeTab(paneOf('compose'), 'compose'); openDoc(rel); window.dispatchEvent(new Event('argo:refresh')); }} onCancel={() => closeTab(paneOf('compose'), 'compose')} />
              ) : (
                <DocView key={sideActive.rel} ws={ws} rel={sideActive.rel} layer={sideActive.layer ?? null} docs={docs} projects={projects} t={t}
                  onOpen={(rel) => openDoc(rel)} onGraph={() => openGraph(sideActive.rel)} onChanged={loadDocs}
                  onDeleted={() => { closeTab(paneOf(sideActive.id), sideActive.id); loadDocs(); }} />
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={styles.page}>
    <div className={`vault-split ${styles.workspace}`}>
      {/* ── 좌: 탐색기 — 옵시디언/VS Code 표준 템플릿: 아이콘 툴바 → 루트 폴더(회사) → 폴더/파일 트리 ── */}
      <div className={`vault-tree ${styles.tree}`} style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', '--tree-width': `${treeW}px` }}>
        <div className="vault-toolbar">
          <button className="tb" onClick={openCompose} title={t('vault.writeNote')} aria-label={t('vault.writeNote')}><Icon name="plus" size={14} /></button>
          <button className="tb" onClick={() => setSort((s) => (s === 'mtime' ? 'name' : 'mtime'))} title={sort === 'mtime' ? t('vault.sortTime') : t('vault.sortName')} aria-label={t('vault.sortTime')}><Icon name="sort" size={14} /></button>
          <button className="tb" onClick={() => setTreeGen((g) => g + 1)} title={t('vault.collapseAll')} aria-label={t('vault.collapseAll')}><Icon name="collapse" size={14} /></button>
          <button className={`tb${searchOpen || q ? ' on' : ''}`} onClick={() => setSearchOpen((v) => !v)} title={t('vault.toggleSearch')} aria-label={t('vault.toggleSearch')}><Icon name="search" size={14} /></button>
          <span style={{ flex: 1 }} />
          <button className={`tb${graphActive ? ' on' : ''}`} onClick={(e) => openGraph(null, { split: !!(e.metaKey || e.altKey) })} title={t('vault.graphTitle')} aria-label={t('vault.graphTitle')}><Icon name="memory" size={14} /></button>
          <button className="tb" onClick={consolidate} disabled={consolidating} title={t('vault.consolidateHint')} aria-label={t('vault.consolidateHint')}>
            {consolidating ? <Spinner size={12} /> : <Icon name="bolt" size={14} />}
          </button>
        </div>
        {(searchOpen || q) && (
          <div style={{ padding: '0 10px 6px', flex: 'none' }}>
            <input suppressHydrationWarning autoFocus value={q} onChange={(e) => setQ(e.target.value.toLowerCase())} placeholder={t('vault.searchTree')} {...imeGuard}
              style={{ width: '100%', height: 26, padding: '0 9px', fontSize: 12, background: 'var(--card-2)', border: '1px solid var(--border-soft)', borderRadius: 6, outline: 'none' }} />
          </div>
        )}
        {consolidateMsg && <span style={{ padding: '0 12px 6px', fontSize: 11.5, color: 'var(--fg-2)', flex: 'none' }}>{consolidateMsg}</span>}
        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 10 }}>
          {docs === null ? (
            <div style={{ padding: '4px 14px' }}><Skeleton h={140} /></div>
          ) : (
            <>
              {q && visible.length === 0 && visibleProjects.length === 0 && (
                <p style={{ padding: '8px 14px', color: 'var(--fg-2)', fontSize: 12.5 }}>{t('vault.noMemoryMatch')}</p>
              )}
              {/* 루트 폴더 = 회사(볼트). 옵시디언의 볼트 루트와 같은 자리. */}
              <Folder key={`root-${treeGen}`} label={meta?.company?.name ?? t('nav.memory')} open gen={treeGen} root>
                <Folder label={t('vault.tree.notes')} open gen={treeGen}>
                  {notes.length === 0 && !q && (docs.length + (projects?.length ?? 0)) > 0 && (
                    <p style={{ padding: '2px 12px 6px', color: 'var(--fg-3)', fontSize: 11.5 }}>{t('vault.notesEmpty')}</p>
                  )}
                  {sortDocs(notes).map((d) => <FileRow key={d.rel} d={d} active={activeRel === d.rel} onOpen={rowOpen} onSide={sideOpen} lang={lang} />)}
                </Folder>
                <Folder label={t('vault.tree.journal')} gen={treeGen}>
                  {sortDocs(journals).map((d) => <FileRow key={d.rel} d={d} active={activeRel === d.rel} onOpen={rowOpen} onSide={sideOpen} lang={lang} />)}
                </Folder>
                <Folder label={t('vault.tree.conversations')} gen={treeGen}>
                  {sortDocs(convs).map((d) => <FileRow key={d.rel} d={d} active={activeRel === d.rel} onOpen={rowOpen} onSide={sideOpen} lang={lang} />)}
                </Folder>
                <Folder label={t('vault.tree.projects')} open gen={treeGen}>
                  {projectGroups.map(([name, files]) => (
                    <Folder key={name} label={splitFolderLabel(name).title} title={name} gen={treeGen}>
                      {files.map((d) => d.binary ? (
                        <a key={d.rel} className="row" download
                          href={`/api/companies/${ws}/files?rel=${encodeURIComponent(d.rel)}&download=1`}
                          onClick={artifactDownload(`/api/companies/${ws}/files?rel=${encodeURIComponent(d.rel)}`, d.rel.split('/').pop())}
                          style={{ textDecoration: 'none', color: 'inherit' }}
                          title={`${fmtSize(d.size)} · ${t('vault.download')}`}>
                          <span style={{ minWidth: 0, flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{d.title}</span>
                          <span className="mono when" style={{ flex: 'none', fontSize: 9.5, color: 'var(--fg-3)' }}>{fmtSize(d.size)} ↓</span>
                        </a>
                      ) : (
                        <FileRow key={d.rel} d={d} active={activeRel === d.rel} onOpen={rowOpen} onSide={sideOpen} lang={lang} />
                      ))}
                    </Folder>
                  ))}
                </Folder>
              </Folder>
              {docs.length === 0 && (projects?.length ?? 0) === 0 && (
                <p style={{ padding: '8px 14px', color: 'var(--fg-2)', fontSize: 12.5 }}>{t('vault.empty')}</p>
              )}
            </>
          )}
        </div>
      </div>

      <div className={`vault-handle${resizing ? ' on' : ''}`} onMouseDown={(e) => { e.preventDefault(); setResizing(true); }} aria-hidden="true" />

      {/* ── 우: 창(pane)들 — 가로 나란히, 각자 탭 스트립 + 본문 ── */}
      <div className={`vault-content ${styles.documents}`} style={{ flex: 1, minWidth: 0, display: 'flex', minHeight: 0 }}>
        {panes.map((pane, pi) => {
          const cur = pane.tabs.find((tb) => tb.id === pane.active) ?? pane.tabs[0];
          const isFocus = pane.id === focusPane;
          return (
            <div key={pane.id} className={`${styles.pane} vault-pane${isFocus ? ' focus' : ''}`} onMouseDown={() => setFocusPane(pane.id)}
              style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', borderLeft: pi > 0 ? '1px solid var(--border-soft)' : 0 }}>
              {/* 탭 스트립 */}
              <div className="vault-tabs">
                {pane.tabs.map((tb) => {
                  const title = tb.kind === 'graph' ? t('vault.graphTitle') : tb.kind === 'compose' ? t('vault.knowledgeNote') : (docs ?? []).concat(projects ?? []).find((d) => d.rel === tb.rel)?.title ?? tb.rel.split('/').pop();
                  return (
                    <div key={tb.id} className={`vault-tab${tb.id === pane.active ? ' active' : ''}`} onClick={() => activateTab(pane.id, tb.id)} title={title} role="tab" aria-selected={tb.id === pane.active}>
                      <span className="vault-tab-title">{title}</span>
                      <button className="vault-tab-x" onClick={(e) => { e.stopPropagation(); closeTab(pane.id, tb.id); }} aria-label={t('vault.closeTab')}>×</button>
                    </div>
                  );
                })}
                <span style={{ flex: 1 }} />
                {cur?.kind === 'doc' && panes.length < 2 && (
                  <button className="btn sm" style={{ padding: '0 8px', marginRight: 6 }} title={t('vault.openSide')} onClick={() => openDoc(cur.rel, { split: true })}>⫿</button>
                )}
              </div>
              {/* 본문 — 한 번에 한 탭 */}
              <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
                {!cur ? null : cur.kind === 'graph' ? (
                  docs === null || !meta ? <Skeleton h={320} style={{ margin: 18 }} /> : (
                    <>
                      {/* 높이: 넓은 화면은 칸을 채우고(100%), 세로로 쌓이는 좁은 폭은 responsive.module.css가 정한 값 */}
                      <Graph2D key={cur.root ?? 'all'} docs={docs} agents={meta.agents ?? []} onSelectDoc={(rel) => openDoc(rel)} focusRel={cur.root} height="var(--vault-graph-h, 100%)" />
                      {cur.root && (
                        <button className="chip" style={{ position: 'absolute', top: 10, left: 12, cursor: 'pointer' }} onClick={() => openGraph(null)}>{t('graph.backToAll')}</button>
                      )}
                    </>
                  )
                ) : cur.kind === 'compose' ? (
                  <ComposeView ws={ws} t={t} onSaved={async (rel) => { await loadDocs(); closeTab(pane.id, 'compose'); openDoc(rel); window.dispatchEvent(new Event('argo:refresh')); }} onCancel={() => closeTab(pane.id, 'compose')} />
                ) : (
                  <DocView key={cur.rel} ws={ws} rel={cur.rel} docs={docs} projects={projects} t={t}
                    onOpen={(rel, e) => openDoc(rel, { split: !!(e?.metaKey || e?.altKey) })}
                    onGraph={() => openGraph(cur.rel, { split: panes.length < 2 })}
                    onChanged={loadDocs}
                    onDeleted={() => { closeTab(pane.id, cur.id); loadDocs(); }} />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
    </div>
  );
}

/** 노트 작성 탭 */
function ComposeView({ ws, t, onSaved, onCancel }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  async function save(e) {
    e.preventDefault();
    if (saving || !title.trim() || !body.trim()) return;
    setSaving(true); setMsg('');
    try {
      const r = await api(`/api/companies/${ws}/vault`, { title, content: body });
      onSaved(r.rel);
    } catch (err) { setMsg(String(err.message)); } finally { setSaving(false); }
  }
  return (
    <form onSubmit={save} style={{ display: 'grid', gap: 10, maxWidth: 860, padding: '24px 36px', overflowY: 'auto', height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span className="card-title">{t('vault.knowledgeNote')}</span>
        <span className="microlabel">{t('vault.autoLinkOnSave')}</span>
      </div>
      <input suppressHydrationWarning className="input-bar" style={{ display: 'block', height: 38, padding: '0 14px', borderRadius: 10, outline: 'none' }}
        placeholder={t('vault.titlePlaceholder')} value={title} onChange={(e) => setTitle(e.target.value)} {...imeGuard} />
      <textarea placeholder={t('vault.bodyPlaceholder')} value={body} onChange={(e) => setBody(e.target.value)}
        style={{ width: '100%', minHeight: 220, resize: 'vertical', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 14px', outline: 'none', fontSize: 13, lineHeight: 1.65 }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button className="btn btn-primary sm" disabled={saving || !title.trim() || !body.trim()}>{saving ? <Spinner size={12} /> : t('vault.saveToMemory')}</button>
        <button type="button" className="btn sm" onClick={onCancel}>{t('vault.cancel')}</button>
        {msg && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{msg}</span>}
      </div>
    </form>
  );
}

/** 문서 탭 — 로드·뷰어·편집·삭제·다운로드·백링크가 한 탭 안에 독립적으로 산다(창 2개에서 서로 다른 문서 가능). */
function DocView({ ws, rel, layer = null, docs, projects, t, onOpen, onGraph, onChanged, onDeleted }) {
  const [content, setContent] = useState('');
  const [version, setVersion] = useState(null); // 열 때 받은 문서 버전 — 저장이 돌려보내 충돌을 판정한다(F6)
  const [conflict, setConflict] = useState(false); // 편집 중 다른 곳에서 바뀌었다 — 새로 불러오기/내 것으로 덮기
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [mutating, setMutating] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    api(`/api/companies/${ws}/vault?rel=${encodeURIComponent(rel)}`)
      .then((d) => { if (live) { setContent(d.content); setVersion(d.version ?? null); } })
      .catch((e) => { if (live) { setContent(t('vault.docUnavailable', { msg: e.message })); setVersion(null); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [ws, rel, reloadKey]);
  const doc = (docs ?? []).find((d) => d.rel === rel);
  const stem = rel.replace(/\.md$/, '');
  const base = stem.split('/').pop();
  const backlinks = (docs ?? []).filter((d) => d.rel !== rel && (d.links ?? []).some((l) => l === stem || l === base || l === doc?.title));
  const dlName = rel.split('/').pop();
  const openWiki = (name) => onOpen(resolveWikiRel(name, docs, projects));
  // 저장 — 열 때 버전(baseVersion)을 보내 서버가 충돌을 판정한다(F6). force = "내 것으로 덮기"를 고른 저장.
  async function saveEdit(force = false) {
    if (mutating) return;
    setMutating(true); setActionMsg('');
    try {
      const r = await fetch(`/api/companies/${ws}/vault`, { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rel, content: draft, ...(version ? { baseVersion: version } : {}), ...(force ? { force: true } : {}) }) });
      const body = await r.json().catch(() => ({}));
      const outcome = vaultSaveOutcome(r.status, body);
      if (outcome === 'conflict') { setConflict(true); return; } // 편집 내용(draft)은 그대로 둔다 — 사용자가 고른다
      if (outcome === 'error') throw new Error(body.error || t('vault.saveFail'));
      setContent(draft); setVersion(body.version ?? null); setEditing(false); setConflict(false); onChanged?.();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) { setActionMsg(String(e.message)); } finally { setMutating(false); }
  }
  // 새로 불러오기 — 내 편집을 버리고 다른 곳에서 바뀐 최신 내용을 연다
  function reloadLatest() { setConflict(false); setEditing(false); setDraft(''); setReloadKey((n) => n + 1); }
  async function removeNote() {
    setMutating(true);
    try {
      await fetch(`/api/companies/${ws}/vault?rel=${encodeURIComponent(rel)}`, { method: 'DELETE' }).then(async (r) => { if (!r.ok) throw new Error((await r.json()).error); });
      setDeleteOpen(false); onDeleted?.();
      window.dispatchEvent(new Event('argo:refresh'));
    } catch (e) { setDeleteOpen(false); setActionMsg(String(e.message)); } finally { setMutating(false); }
  }
  if (loading) return <div style={{ padding: 24 }}><Spinner /></div>;
  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '24px 36px 48px' }}>
      <div className="vault-reader" style={{ maxWidth: 760, margin: '0 auto' }}>
        <div className="vault-reader-bar" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18, flexWrap: 'wrap' }}>
          {LAYER_KEY[layer] && <span className={`vault-layer ${layer}`} data-tip={t(`${LAYER_KEY[layer]}Hint`)}>{t(LAYER_KEY[layer])}</span>}
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)', letterSpacing: '0.03em', flex: '1 1 160px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rel}</span>
          {!editing && (
            <span style={{ display: 'flex', gap: 6, flex: '0 1 auto', minWidth: 0, flexWrap: 'wrap' }}>
              <button className="btn sm" onClick={onGraph} title={t('vault.localGraph')}><Icon name="memory" size={12} /></button>
              <a className="btn sm" download={dlName}
                href={`/api/companies/${ws}/vault?rel=${encodeURIComponent(rel)}&download=1`}
                onClick={artifactDownload(`/api/companies/${ws}/vault?rel=${encodeURIComponent(rel)}&download=1`, dlName)}
                style={{ textDecoration: 'none' }}>
                <Icon name="doc" size={12} /> MD
              </a>
              <button className="btn sm" onClick={() => window.print()} title={t('vault.printHint')}>PDF</button>
              {/* 오피스 내보내기 — 표는 xlsx/csv의 시트·행으로, 본문은 docx의 제목·문단·표로(server: src/office-export.mjs) */}
              {['docx', 'xlsx', 'csv'].map((f) => (
                <a key={f} className="btn sm" download={`${dlName.replace(/\.md$/, '')}.${f}`} style={{ textDecoration: 'none' }}
                  href={`/api/companies/${ws}/vault?rel=${encodeURIComponent(rel)}&format=${f}`}
                  onClick={artifactDownload(`/api/companies/${ws}/vault?rel=${encodeURIComponent(rel)}&format=${f}`, `${dlName.replace(/\.md$/, '')}.${f}`)}
                  title={t(`vault.export.${f}`)}>{f.toUpperCase()}</a>
              ))}
              {doc?.dir === 'notes' && (
                <>
                  <button className="btn sm" onClick={() => { setDraft(content); setEditing(true); }}><Icon name="edit" size={12} /> {t('vault.edit')}</button>
                  <button className="btn sm" onClick={() => setDeleteOpen(true)} disabled={mutating} style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}><Icon name="trash" size={12} /> {t('vault.delete')}</button>
                </>
              )}
            </span>
          )}
        </div>
        {actionMsg && <p style={{ margin: '-6px 0 12px', fontSize: 12, color: 'var(--danger)' }}>{actionMsg}</p>}
        {editing ? (
          <div style={{ display: 'grid', gap: 10 }}>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)}
              style={{ width: '100%', minHeight: 380, resize: 'vertical', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px', outline: 'none', fontSize: 12.5, lineHeight: 1.7, fontFamily: 'var(--mono, monospace)' }} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button className="btn btn-primary sm" onClick={() => saveEdit(false)} disabled={mutating || !draft.trim() || conflict}>{mutating ? <Spinner size={12} /> : t('vault.save')}</button>
              <button className="btn sm" onClick={() => { setEditing(false); setConflict(false); }} disabled={mutating}>{t('vault.cancel')}</button>
              <span className="metric-sub2">{t('vault.saveHint')}</span>
            </div>
            {conflict && (
              <div role="alert" className="card" style={{ padding: '12px 14px', display: 'grid', gap: 8, borderColor: 'var(--warn)' }}>
                <span style={{ fontSize: 12.5 }}>{t('vault.conflict')}</span>
                <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn sm" onClick={reloadLatest} disabled={mutating}>{t('vault.conflictReload')}</button>
                  <button type="button" className="btn sm" onClick={() => saveEdit(true)} disabled={mutating} style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}>{t('vault.conflictOverwrite')}</button>
                </span>
              </div>
            )}
          </div>
        ) : (
          <>
            <Markdown text={stripFrontmatter(content)} onWikiLink={openWiki} wsId={ws} />
            {backlinks.length > 0 && (
              <div className="vault-reader-bar" style={{ marginTop: 28, paddingTop: 14, borderTop: '1px dashed var(--border-soft)' }}>
                <span className="microlabel" style={{ display: 'block', marginBottom: 8 }}>{t('vault.backlinks', { n: backlinks.length })}</span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {backlinks.map((d) => <button key={d.rel} className="wikilink" onClick={(e) => onOpen(d.rel, e)}>{d.title}</button>)}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {deleteOpen && createPortal(
        <DangerModal title={t('vault.deleteTitle')} description={t('vault.deleteDesc')} requireText={doc?.title ?? ''}
          phraseKey="danger.phrase.delete" confirmLabel={t('vault.deleteConfirm')} busy={mutating} onConfirm={removeNote} onClose={() => setDeleteOpen(false)} />, document.body
      )}
    </div>
  );
}

/** 산출물 폴더명 표시 분해 — 크루 규칙 `YYYYMMDD_슬러그_...`에서 날짜를 떼어 우측 칩으로, 언더스코어는 공백으로(표시만). */
function splitFolderLabel(name) {
  const m = /^(\d{4})(\d{2})(\d{2})_(.+)$/.exec(name);
  if (!m) return { title: name.replace(/_/g, ' '), date: null };
  return { title: m[4].replace(/_/g, ' '), date: `${m[2]}-${m[3]}` };
}

/** 폴더 행 — 옵시디언/VS Code 탐색기: 캐럿 + 이름. 카운트·아이콘·칩 없음. gen이 바뀌면(모두 접기) 접힌다(루트 제외). */
function Folder({ label, title, open: initialOpen = false, root = false, gen = 0, icon = null, count = null, dot = null, onHover = null, children }) {
  const [open, setOpen] = useState(root || initialOpen);
  useEffect(() => { if (gen > 0 && !root) setOpen(false); }, [gen, root]);
  return (
    <div>
      <button className={`row${icon ? ' vs-folder' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open} title={title ?? label}
        onMouseEnter={onHover ? () => onHover(true) : undefined} onMouseLeave={onHover ? () => onHover(false) : undefined}>
        {/* 선 쉐브론 — 채운 ▸ 금지(유건 2026-12-08) */}
        <span aria-hidden="true" style={{ display: 'inline-flex', width: 12, flex: 'none', justifyContent: 'center', transform: open ? 'none' : 'rotate(-90deg)', transition: 'transform .12s', color: 'var(--fg-3)' }}><Icon name="chevron" size={12} strokeWidth={2} /></span>
        {icon && <span className="vs-folder-icon" aria-hidden="true"><Icon name={icon} size={15} /></span>}
        <span style={{ minWidth: 0, flex: 1, fontWeight: root ? 600 : 500, color: 'var(--fg)', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{label}</span>
        {count != null && <span className="vs-count">{count}</span>}
        {dot && <span className="vs-dot" style={{ background: dot }} aria-hidden="true" />}
      </button>
      {open && <div className="tree-kids">{children}</div>}
    </div>
  );
}

/** 산출물 파일 페이지 — 그림이면 미리보기, 아니면 종류 표지. 받기·새 탭에서 열기는 여기서(목록에서 바로 받지 않는다) */
function FileView({ ws, rel, size = null, d, t }) {
  const name = rel.split('/').pop();
  const ext = (name.split('.').pop() || '').toLowerCase();
  const isImg = ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext);
  const url = vaultFileUrl(ws, rel, !!d); // files/·projects/·_imported/는 기존 /files 라우트(구서버 호환·PDF 프레임 허용), 그 밖은 /ground/file
  const [viewing, setViewing] = useState(false); // 앱 웹뷰는 새 탭(target=_blank)·window.open을 무시한다 — 앱에서는 앱 안 보기 창으로 연다
  const byteSize = d?.size ?? size;
  return (
    <div className="vg-file">
      {viewing && <ArtifactViewer ws={ws} rel={rel} fileUrl={url} onClose={() => setViewing(false)} />}
      <p className="vg-file-path">{rel}</p>
      <div className="vg-file-acts">
        <a className="vg-pill primary" href={`${url}&download=1`} download onClick={artifactDownload(url, name)}><Icon name="download" size={13} />{t('vault.download')}</a>
        <a className="vg-pill" href={url} target="_blank" rel="noopener noreferrer" onClick={(e) => { if (isTauriApp()) { e.preventDefault(); setViewing(true); } }}><Icon name="external" size={13} />{t('vault.openNewTab')}</a>
      </div>
      <h2 className="vg-file-title">{d?.title ?? name}</h2>
      <p className="vg-file-meta">{[ext.toUpperCase(), byteSize != null ? fmtSize(byteSize) : null, d?.project ?? null].filter(Boolean).join(' · ')}</p>
      {isImg ? <img className="vg-file-img" src={url} alt={name} /> : <div className="vg-file-icon"><Icon name="doc" size={28} /><span>{ext.toUpperCase()}</span></div>}
    </div>
  );
}

const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round((b ?? 0) / 1024))}KB`);

/** 파일 행 — 이름만(옵시디언). 시각은 호버·활성 시만. ⌘/Alt 클릭 = 옆 창에 열기. 캐럿 자리만큼 들여써 폴더 이름과 정렬. */
function FileRow({ d, active, onOpen, onSide, lang }) {
  const { t } = useLang();
  // '옆에 열기'는 <button> 안에 button을 넣을 수 없어 형제로 — 래퍼(.row-wrap)가 position 기준(사이드바 크루 행과 같은 패턴)
  return (
    <div className="row-wrap">
      <button onClick={(e) => onOpen(d.rel, e)} className={`row${active ? ' active' : ''}`} title={d.title} style={{ paddingLeft: 21 }}>
        <span style={{ minWidth: 0, flex: 1, fontWeight: 500, color: 'var(--fg)', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{d.title}</span>
        <span className="mono when" style={{ flex: 'none', fontSize: 9.5, color: 'var(--fg-3)' }}>{timeAgo(tsFromRel(d.rel) ?? d.mtime, lang)}</span>
      </button>
      {onSide && (
        <button type="button" className="row-side" title={t('split.open')} aria-label={t('split.open')} onClick={(e) => { e.stopPropagation(); onSide(d.rel); }}>
          <Icon name="split" size={12} />
        </button>
      )}
    </div>
  );
}
