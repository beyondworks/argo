// 사용자 선호(움직임 줄이기·시스템 다크) 묻기 — matchMedia 호출을 이 파일 한 곳에 둔다.
// 화면 폭 판정(분할 패널 생존)은 c/[ws]/split-alive.jsx 한 곳이고(test/room-side-panel 단일 축 스위프), 이 파일은 폭을 묻지 않는다.
const mq = (q) => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q) : null);

export const prefersReducedMotion = () => !!mq('(prefers-reduced-motion: reduce)')?.matches;
export const prefersDark = () => !!mq('(prefers-color-scheme: dark)')?.matches;

/** 시스템 다크 바뀜을 듣는다 — 끄는 함수를 돌려준다 */
export function onDarkChange(fn) {
  const m = mq('(prefers-color-scheme: dark)');
  if (!m) return () => {};
  m.addEventListener('change', fn);
  return () => m.removeEventListener('change', fn);
}
