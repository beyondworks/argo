'use client';
// 데크 위젯 보드 — Aimee `components/Dashboard.tsx`의 Board(2026-11-29 main)를 Argo로 옮겼다
// (유건 2026-12-08 「지금 Aimee 룩 + 위젯 기능을 Argo에 적용」). 에이미와 같은 조작을 하나도 빼지 않는다(규칙 S-8):
//  · 옮기기: 손잡이(⠿)를 끈다 — 다른 위젯은 그대로 있고 놓일 자리가 선으로 보인다(열 가장자리 = 새 열, 위·아래 = 열 안, 줄 사이 = 새 줄).
//  · 키보드: 손잡이에서 Space·Enter로 들고, 화살표로 옮기고, Enter로 놓고, Esc로 되돌린다.
//  · 폭: 열 사이 선을 끈다(두 번 누르면 똑같이). 높이: 위젯 아래 가장자리를 끈다(두 번 누르면 내용만큼).
//  · 메뉴(⋯): 위로 · 아래로 · 높이 원래대로 · 이 줄 폭 똑같이 · 숨기기. 숨긴 위젯은 「위젯 추가」로 되돌린다(지우는 것 없음).
//  · 바뀐 것마다 되돌리기 한 단계(Cmd+Z / Shift+Cmd+Z, 50단계).
// 배치는 이 기기·이 회사마다 localStorage에 둔다(에이미 홈 보드와 같은 방식).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../ui';
import { useLang } from '../../i18n';
import * as L from './board-layout.mjs';

const keyOf = (ws) => `argo.deckBoard.v4.${ws}`; // v4 = 할 일·대기 작업 줄을 더한 4판(2026-12-08). // v3 = 에이전트·쪽지함 카드를 뺀 3판(2026-12-08 표 1) — 옛 배치에 남은 빈 자리 대신 새 기본 배치로 시작

/** 저장된 배치 + 되돌리기. commit(next)은 보이는 판을 바꾸고 저장하고 한 단계를 남긴다. */
export function useDeckBoard(ws) {
  const [rows, setRows] = useState(L.DECK_DEFAULT);
  const now = useRef(L.DECK_DEFAULT);
  const past = useRef([]);
  const future = useRef([]);
  const show = useCallback((next) => {
    now.current = next;
    setRows(next);
    try { localStorage.setItem(keyOf(ws), JSON.stringify(next)); } catch { /* 이번 세션만 */ }
  }, [ws]);
  useEffect(() => {
    let saved = L.DECK_DEFAULT;
    try { saved = L.clean(JSON.parse(localStorage.getItem(keyOf(ws)) ?? 'null'), L.DECK_WIDGETS, L.DECK_DEFAULT); } catch { /* 기본 배치 */ }
    now.current = saved; setRows(saved);
    past.current = []; future.current = [];
  }, [ws]);
  const commit = useCallback((next) => {
    if (L.same(now.current, next)) return;
    past.current = [...past.current.slice(-49), now.current];
    future.current = [];
    show(next);
  }, [show]);
  const undo = useCallback(() => { const p = past.current.pop(); if (!p) return; future.current.push(now.current); show(p); }, [show]);
  const redo = useCallback(() => { const f = future.current.pop(); if (!f) return; past.current.push(now.current); show(f); }, [show]);
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      const el = document.activeElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return; // 글 입력의 되돌리기는 건드리지 않는다
      e.preventDefault();
      (e.shiftKey ? redo : undo)();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);
  const reset = useCallback(() => commit(L.DECK_DEFAULT), [commit]);
  return { rows, commit, reset };
}

/** 끄는 동안 글자가 선택되지 않게 */
function holdText() {
  const b = document.body;
  const prev = b.style.userSelect;
  b.style.userSelect = 'none';
  return () => { b.style.userSelect = prev; };
}

/**
 * widgets: { [id]: { title, render: () => node, keep?: true(숨길 수 없음) } }
 * editing: 배치 편집 — 손잡이·메뉴·높이 막대·열 사이 선이 보이고, 위젯 가장자리가 점선이 된다.
 */
export function Board({ rows: layout, commit, widgets, editing }) {
  const { t } = useLang();
  const box = useRef(null);
  const [live, setLive] = useState(null);
  const [drag, setDrag] = useState(null);
  const [lifted, setLifted] = useState(null);
  const [menuFor, setMenuFor] = useState(null);
  const [say, setSay] = useState('');
  const shown = live ?? layout;
  const title = (id) => widgets[id]?.title ?? id;

  const rel = () => box.current.getBoundingClientRect();
  const gap = () => parseFloat(getComputedStyle(box.current).rowGap) || 12;
  const release = () => document.activeElement?.blur?.();

  useEffect(() => { if (!editing) { setMenuFor(null); setLifted(null); setLive(null); } }, [editing]);
  useEffect(() => {
    if (!menuFor) return;
    const close = (e) => { if (!e.target.closest?.('.board-menu, .board-tool')) setMenuFor(null); };
    const esc = (e) => e.key === 'Escape' && setMenuFor(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc); };
  }, [menuFor]);

  /** 손을 놓을 자리 — 판 좌표 기준. 바뀌는 게 없으면 null. (에이미 target 그대로) */
  const target = (id, px, py) => {
    const b = rel();
    const g = gap();
    const rowEls = [...box.current.querySelectorAll(':scope > .board-row')];
    const none = { drop: null, line: null };
    const make = (drop, line) => (L.same(L.move(layout, id, drop), layout) ? none : { drop, line });
    const hline = (y, x = 0, w = b.width) => ({ x, y: y - 1.5, w, h: 3 });
    const x = px + b.left;
    const y = py + b.top;
    for (let r = 0; r < rowEls.length; r++) {
      const rb = rowEls[r].getBoundingClientRect();
      if (y < rb.top - g / 2) return make({ kind: 'row', row: r }, hline(rb.top - b.top - g / 2));
      if (y > rb.bottom + g / 2) continue;
      const colEls = [...rowEls[r].querySelectorAll(':scope > .board-stack')];
      const row = layout[r];
      for (let c = 0; c < colEls.length; c++) {
        const cb = colEls[c].getBoundingClientRect();
        if (x < cb.left - g / 2 || x > cb.right + g / 2) continue;
        const others = row.map((col) => ({ ...col, items: col.items.filter((it) => it.id !== id) })).filter((col) => col.items.length);
        const canCol = L.fits([...others, { w: 0, items: [{ id }] }]);
        const band = Math.max(24, cb.width * 0.2);
        if (canCol && x < cb.left + band) return make({ kind: 'col', row: r, col: c }, { x: cb.left - b.left - g / 2 - 1.5, y: rb.top - b.top, w: 3, h: rb.height });
        if (canCol && x > cb.right - band) return make({ kind: 'col', row: r, col: c + 1 }, { x: cb.right - b.left + g / 2 - 1.5, y: rb.top - b.top, w: 3, h: rb.height });
        const cards = [...colEls[c].querySelectorAll(':scope > .board-w')];
        let k = cards.findIndex((el) => y < el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
        if (k < 0) k = cards.length;
        if (row.length === 1) return k === 0 ? make({ kind: 'row', row: r }, hline(rb.top - b.top - g / 2)) : make({ kind: 'row', row: r + 1 }, hline(rb.bottom - b.top + g / 2));
        const at = k < cards.length ? cards[k].getBoundingClientRect().top - g / 2 : cards[cards.length - 1].getBoundingClientRect().bottom + g / 2;
        return make({ kind: 'cell', row: r, col: c, index: k }, hline(at - b.top, cb.left - b.left, cb.width));
      }
    }
    const last = rowEls.length ? rowEls[rowEls.length - 1].getBoundingClientRect() : null;
    return make({ kind: 'row', row: layout.length }, hline((last ? last.bottom - b.top : 0) + g / 2));
  };

  const startMove = (id) => (e) => {
    if (e.button) return;
    e.preventDefault();
    release();
    setMenuFor(null);
    const free = holdText();
    const b = rel();
    setDrag({ id, x: e.clientX - b.left, y: e.clientY - b.top, drop: null, line: null });
    // 스크롤 영역 위·아래 끝 가까이에서는 따라 내려간다(가까울수록 빠르게)
    const scroller = box.current.closest('main.content') ?? document.scrollingElement;
    let last = { x: e.clientX, y: e.clientY };
    let raf = 0;
    const place = () => { const bb = rel(); const x = last.x - bb.left; const y = last.y - bb.top; setDrag({ id, x, y, ...target(id, x, y) }); };
    const tick = () => {
      raf = 0;
      const r = scroller.getBoundingClientRect ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
      const top = Math.max(r.top, 0); const bottom = Math.min(r.bottom, window.innerHeight);
      const v = last.y > bottom - 48 ? (last.y - (bottom - 48)) / 3 : last.y < top + 48 ? -((top + 48) - last.y) / 3 : 0;
      if (!v) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += Math.max(-16, Math.min(16, v));
      if (scroller.scrollTop !== before) place();
      raf = requestAnimationFrame(tick);
    };
    const onMove = (ev) => { last = { x: ev.clientX, y: ev.clientY }; place(); if (!raf) raf = requestAnimationFrame(tick); };
    const end = (ev) => {
      if (raf) cancelAnimationFrame(raf);
      free();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('keydown', esc);
      if (ev.type === 'pointerup') {
        const bb = rel();
        const { drop } = target(id, ev.clientX - bb.left, ev.clientY - bb.top);
        if (drop) commit(L.move(layout, id, drop));
      }
      setDrag(null);
    };
    const esc = (ev) => ev.key === 'Escape' && end(ev);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('keydown', esc);
  };

  const where = (rows, id) => {
    const r = rows.findIndex((row) => row.some((c) => c.items.some((i) => i.id === id)));
    const c = rows[r].findIndex((col) => col.items.some((i) => i.id === id));
    const k = rows[r][c].items.findIndex((i) => i.id === id);
    return t('board.where', { r: r + 1, c: c + 1, k: k + 1 });
  };
  const focusGrip = (id) => requestAnimationFrame(() => box.current?.querySelector(`.board-w[data-id="${id}"] .board-tool[aria-pressed]`)?.focus());
  const DIR = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
  const gripKey = (id) => (e) => {
    if (!lifted && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); setLifted(id); setLive(layout); setSay(t('board.lifted', { name: title(id) })); return; }
    if (lifted !== id) return;
    if (DIR[e.key]) { e.preventDefault(); const next = L.step(live ?? layout, id, DIR[e.key]); setLive(next); setSay(where(next, id)); focusGrip(id); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const next = live; setLifted(null); setLive(null); if (next && !L.same(next, layout)) commit(next); setSay(t('board.dropped', { where: where(next ?? layout, id) })); focusGrip(id); }
    else if (e.key === 'Escape') { e.preventDefault(); setLifted(null); setLive(null); setSay(t('board.cancelled')); focusGrip(id); }
  };

  const startCols = (r, k) => (e) => {
    if (e.button) return;
    e.preventDefault(); release();
    const free = holdText();
    const row = box.current.querySelectorAll(':scope > .board-row')[r];
    const unit = (row.getBoundingClientRect().width + gap()) / L.SPAN;
    const x0 = e.clientX;
    let next = layout;
    const onMove = (ev) => setLive((next = L.resizeCols(layout, r, k, Math.round((ev.clientX - x0) / unit))));
    const up = () => { free(); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', up); setLive(null); if (next !== layout) commit(next); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
  };

  const startHeight = (id) => (e) => {
    if (e.button) return;
    e.preventDefault(); release();
    const free = holdText();
    const card = e.currentTarget.parentElement;
    const h0 = card.getBoundingClientRect().height;
    const y0 = e.clientY;
    let next = layout;
    const onMove = (ev) => setLive((next = L.setHeight(layout, id, h0 + ev.clientY - y0)));
    const up = () => { free(); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', up); setLive(null); if (next !== layout) commit(next); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
  };

  const menuItems = (r, cell) => {
    const up = L.step(layout, cell.id, 'up');
    const down = L.step(layout, cell.id, 'down');
    const items = [];
    if (cell.h) items.push({ label: t('board.heightReset'), run: () => commit(L.setHeight(layout, cell.id, undefined)) });
    if (layout[r].length > 1) items.push({ label: t('board.evenRow'), run: () => commit(L.equalCols(layout, r)) });
    items.push({ label: t('board.up'), icon: 'arrowUp', disabled: L.same(up, layout), run: () => commit(up) });
    items.push({ label: t('board.down'), icon: 'arrowDown', disabled: L.same(down, layout), run: () => commit(down) });
    if (!widgets[cell.id]?.keep) items.push({ label: t('board.hide'), icon: 'eyeOff', run: () => commit(L.remove(layout, cell.id)), sep: true });
    return items;
  };

  return (
    <div className={`board${drag ? ' moving' : ''}${editing ? ' editing' : ''}`} ref={box}>
      {shown.map((row, r) => (
        <div key={r} className="board-row">
          {row.map((col, c) => (
            <div key={c} className={`board-stack${col.w > 6 ? ' wide' : ''}`} data-w={col.w} style={{ gridColumn: `span ${col.w}` }}>
              {col.items.map((cell) => (
                <section key={cell.id} data-id={cell.id}
                  className={`board-w${drag?.id === cell.id ? ' dragging' : ''}${lifted === cell.id ? ' lifted' : ''}${cell.h ? ' fixed' : ''}`}
                  style={cell.h ? { height: cell.h } : undefined}>
                  <div className="board-wbody" data-title={title(cell.id)}>{widgets[cell.id]?.render?.() ?? null}</div>
                  {editing && (
                    <span className="board-tools">
                      <button type="button" className="board-tool" aria-label={t('board.grip', { name: title(cell.id) })} aria-pressed={lifted === cell.id} data-tip={t('board.drag')}
                        onPointerDown={startMove(cell.id)} onKeyDown={gripKey(cell.id)} style={{ cursor: 'grab', touchAction: 'none' }}>
                        <Icon name="grip" size={14} strokeWidth={2.6} />
                      </button>
                      <button type="button" className="board-tool" aria-label={t('board.menu', { name: title(cell.id) })} aria-haspopup="menu" aria-expanded={menuFor === cell.id}
                        onClick={() => setMenuFor((m) => (m === cell.id ? null : cell.id))}>
                        <Icon name="more" size={14} strokeWidth={2.6} />
                      </button>
                      {menuFor === cell.id && (
                        <span className="board-menu" role="menu">
                          {menuItems(r, cell).map((it) => (
                            <button key={it.label} type="button" role="menuitem" className={`board-menu-item${it.sep ? ' sep' : ''}`} disabled={it.disabled}
                              onClick={() => { setMenuFor(null); it.run(); }}>
                              {it.icon ? <Icon name={it.icon} size={14} /> : <span style={{ width: 14 }} />}{it.label}
                            </button>
                          ))}
                        </span>
                      )}
                    </span>
                  )}
                  {/* 높이·폭 손잡이는 편집 모드가 아니어도 쓴다(유건 2026-12-09 「모듈 높이 조절도 가능해야함」, Lean Office 첫 화면과 같음) — 손잡이는 카드에 올렸을 때만 보인다 */}
                  {(
                    <span className="board-edge" role="separator" aria-orientation="horizontal" aria-label={t('board.height')} title={t('board.heightTip')}
                      onPointerDown={startHeight(cell.id)} onDoubleClick={() => commit(L.setHeight(layout, cell.id, undefined))} />
                  )}
                </section>
              ))}
            </div>
          ))}
          {row.slice(1).map((_, i) => {
            const k = i + 1;
            const before = row.slice(0, k).reduce((sum, c) => sum + c.w, 0);
            return (
              <span key={`g${k}`} className="board-colgap" role="separator" aria-orientation="vertical" aria-label={t('board.width')} title={t('board.widthTip')}
                style={{ left: `calc((100% + var(--board-gap)) * ${before / L.SPAN} - var(--board-gap) / 2 - 4px)` }}
                onPointerDown={startCols(r, k)} onDoubleClick={() => commit(L.equalCols(layout, r))} />
            );
          })}
        </div>
      ))}
      {drag?.line && <div className="board-drop" style={{ left: drag.line.x, top: drag.line.y, width: drag.line.w, height: drag.line.h }} />}
      {drag && <div className="board-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>{title(drag.id)}</div>}
      <span className="sr-only" aria-live="assertive">{say}</span>
    </div>
  );
}

/** 「위젯 추가」 — 숨긴 위젯 목록. 고르면 맨 아래 새 줄로 돌아온다. */
export function AddWidget({ rows, commit, widgets, onReset }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const hidden = useMemo(() => Object.keys(widgets).filter((id) => !L.ids(rows).includes(id)), [rows, widgets]);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!e.target.closest?.('.board-add')) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className="board-add">
      <button type="button" className="deck-tool" aria-label={t('board.add')} data-tip={t('board.add')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t('board.addShort')}
      </button>
      {open && (
        <span className="board-menu" role="menu" style={{ right: 0, top: 'calc(100% + 6px)' }}>
          {hidden.length === 0 && <span className="board-menu-empty">{t('board.allShown')}</span>}
          {hidden.map((id) => (
            <button key={id} type="button" role="menuitem" className="board-menu-item" onClick={() => { setOpen(false); commit(L.append(rows, id)); }}>
              <Icon name="plus" size={14} />{widgets[id].title}
            </button>
          ))}
          <button type="button" role="menuitem" className="board-menu-item sep" onClick={() => { setOpen(false); onReset(); }}>
            <Icon name="refresh" size={14} />{t('board.reset')}
          </button>
        </span>
      )}
    </span>
  );
}
