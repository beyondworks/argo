// 일정 끌어 옮기기 — Lean Office src/calendar/drag.js를 옮겼다. 마우스·펜만(터치는 스크롤과 겹쳐 열지 않는다).
// 월 보기 칩·종일 막대: 놓은 날짜 칸(data-day)과 잡은 날짜 칸의 차이만큼 날을 옮긴다(시각·길이는 그대로).
// 주·일 보기 시간 블록: 놓은 열(data-day)의 놓은 높이로 시작 시각을 15분 단위로 옮긴다(길이는 그대로). 블록은 끄는 동안 칸에 붙어 따라온다.
// 아래 끝 손잡이(.cal-resize): 끝 시각만 15분 단위로 늘이거나 줄인다(에이미·오피스 주 보기와 같은 '늘이기').
// 4px 넘게 움직여야 끌기로 본다(그 아래는 보통 누르기 — 상세 열기). 끌고 놓은 뒤 따라오는 누르기 한 번은 삼킨다. Esc는 취소.
import * as M from './model.mjs';

const MOVE = 4;
const at = (x, y, sel) => document.elementsFromPoint(x, y).find((n) => n.matches?.(sel) && n.dataset.day);

/** 끌 수 있는 일정인가 */
export const canDrag = (o) => !!o && !!o.can_edit;

/** 놓은 뒤 바로 오는 누르기(상세 열기·빈 칸 만들기)를 한 번 삼킨다 — 누르기가 안 오면 다음 틱에 거둔다 */
function swallowClick() {
  const eat = (e) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', eat, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 0);
}

/** 칩·막대·블록에 붙이는 onPointerDown. mode 'day'(날짜 칸으로) | 'time'(시간 열로) | 'resize'(끝 시각만), hour = 한 시간 높이 px.
 *  onMove(o, { days }) | onMove(o, { start }) | onMove(o, { end }) — start·end는 새 시각(ms) */
export function dragStart(o, { mode, hour, onMove }) {
  if (!onMove || !canDrag(o)) return undefined;
  return (e) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    if (mode !== 'resize' && e.target.closest?.('.cal-resize')) return; // 손잡이는 늘이기가 맡는다
    e.stopPropagation();
    const el = mode === 'resize' ? e.currentTarget.closest('.cal-block') : e.currentTarget;
    const sx = e.clientX, sy = e.clientY;
    const cellSel = mode === 'day' ? '.cal-cell' : '.cal-tg-col';
    const from = at(sx, sy, cellSel);
    if (!from || !el) return;
    const fromDay = from.dataset.day, fromRect = from.getBoundingClientRect();
    const startMin = mode !== 'day' ? Math.round((o.start - M.localStart(fromDay)) / 60e3) : 0;
    const grab = mode === 'time' ? ((sy - fromRect.top) / hour) * 60 - startMin : 0; // 블록 안에서 잡은 자리(분)
    let on = false, drop = null, out = null, ghost = null;
    // 끄는 모습은 화면 맨 위에 띄운 복제본(고스트)이 그린다 — 주 줄·시간 열이 넘침을 잘라 원래 칩은 자기 칸 밖으로 나가면 가려진다
    const lift = () => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      ghost = el.cloneNode(true);
      ghost.removeAttribute('id'); ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.add('cal-ghost');
      Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', font: cs.font, color: cs.color });
      document.body.appendChild(ghost);
      el.classList.add('cal-dragging');
    };
    const mark = (cell) => { if (drop === cell) return; drop?.classList.remove('cal-drop'); drop = cell; drop?.classList.add('cal-drop'); };
    const move = (ev) => {
      if (!on && Math.hypot(ev.clientX - sx, ev.clientY - sy) < MOVE) return;
      if (!on) { on = true; lift(); document.body.classList.add(mode === 'resize' ? 'cal-resizing' : 'cal-grabbing'); window.getSelection()?.removeAllRanges(); }
      if (mode === 'day') {
        const cell = at(ev.clientX, ev.clientY, cellSel);
        ghost.style.transform = `translate(${ev.clientX - sx}px, ${ev.clientY - sy}px)`;
        mark(cell ?? null);
        out = cell ? { days: M.dayDiff(fromDay, cell.dataset.day) } : null;
        return;
      }
      if (mode === 'resize') {
        const endMin = Math.max(startMin + M.SNAP, Math.min(1440, Math.round(((ev.clientY - fromRect.top) / hour) * 60 / M.SNAP) * M.SNAP));
        ghost.style.height = `${Math.max(18, ((endMin - startMin) / 60) * hour - 2)}px`;
        out = { end: M.localStart(fromDay) + endMin * 60e3 };
        return;
      }
      const cell = at(ev.clientX, ev.clientY, cellSel);
      if (!cell) return; // 시간 열 밖이면 마지막 자리에 둔다
      const r = cell.getBoundingClientRect(), len = Math.round((o.end - o.start) / 60e3);
      const min = M.dropMinute(ev.clientY - r.top, hour, grab, len);
      ghost.style.transform = `translate(${r.left - fromRect.left}px, ${((min - startMin) / 60) * hour}px)`;
      out = { start: M.localStart(cell.dataset.day) + min * 60e3 };
    };
    const end = (ev, cancel) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', stop); window.removeEventListener('keydown', key);
      el.classList.remove('cal-dragging'); document.body.classList.remove('cal-grabbing', 'cal-resizing'); ghost?.remove(); ghost = null; mark(null);
      if (!on) return;
      swallowClick();
      if (cancel || !out) return;
      if (out.days === 0 || out.start === o.start || out.end === o.end) return; // 제자리
      onMove(o, out);
    };
    const up = (ev) => end(ev, false), stop = (ev) => end(ev, true);
    const key = (ev) => { if (ev.key === 'Escape') end(ev, true); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', stop); window.addEventListener('keydown', key);
  };
}

/** 늘인 일정의 새 폼 값 — 끝 시각만 바꾼다 */
export function resizedDraft(d, end) {
  return { ...d, endDay: M.localDay(end), endTime: M.localTime(end) };
}
