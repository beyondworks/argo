'use client';
// 공용 클라이언트 조각들 — 화면 전체가 같이 쓴다.
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { resolveTab } from './tabs-state.mjs';
import { marked } from 'marked';
import { labelTableCells } from './md-table.mjs';
import { useLang, tr } from './i18n';
import { createPortal } from 'react-dom';
import { dialPercent } from '../src/deck-metrics.mjs'; // 다이얼 글자 = 에이전트 상태 도구가 말하는 % — 한 함수(반올림·0~100 자르기)
import { rewriteVaultHref, vaultImageSrc, vaultFileRel } from '../src/vault-links.mjs'; // 산출물 링크·그림 재작성(순수 — 테스트는 src 쪽)
import { dropUpClamp } from './c/[ws]/zoom-math.mjs'; // 표시 배율(#334) 좌표 환산 계열 — DropUp 패널 클램프
import { errorTextFor } from './apimsg.mjs'; // errorCode → 화면 언어 문구(F11)
import { AUTH_MSG } from './authmsg.mjs';

// SSR에는 layout effect가 없다(서버 렌더 경고) — 클라이언트에서만 "그리기 전" 실행이 필요한
// 팝오버 클램프용 별칭. 서버에서는 useEffect로 동작이 같다(열림은 클라이언트 상호작용에서만 발생).
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

marked.setOptions({ breaks: true, gfm: true });

/* ─── 스크롤 락 — 모달/팝업 열림 동안 body 스크롤 차단(뒷 페이지 간섭·스크롤 체이닝 방지).
   중첩 모달 대비 참조 카운트 — 마지막 하나가 닫힐 때만 원복. ─── */
let _lockCount = 0, _prevOverflow = '';
let _folderDialogCount = 0;
export const OVERLAY_EVENT = 'argo:overlay-state';
export const overlayActive = () => _lockCount > 0 || _folderDialogCount > 0;
const notifyOverlay = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(OVERLAY_EVENT)); };
let _pendingWork = 0;
export const UI_WORK_EVENT = 'argo:ui-work';
export const uiWorkActive = () => _pendingWork > 0;
const notifyWork = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(UI_WORK_EVENT)); };
export function useScrollLock() {
  useEffect(() => {
    if (_lockCount === 0) { _prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
    _lockCount += 1;
    notifyOverlay();
    return () => { _lockCount -= 1; if (_lockCount <= 0) { _lockCount = 0; document.body.style.overflow = _prevOverflow; } notifyOverlay(); };
  }, []);
}

/* ─── 아이콘 (lucide 계열 미니 세트) ─── */
const PATHS = {
  deck: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  split: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM13 4v16',
  memory: 'M12 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM20.2 20.2c2-2 0-7.4-4.5-11.9S5.8 1.8 3.8 3.8s0 7.4 4.5 11.9 9.9 6.5 11.9 4.5zM15.7 15.7c4.5-4.5 6.5-9.9 4.5-11.9s-7.4 0-11.9 4.5-6.5 9.9-4.5 11.9 7.4 0 11.9-4.5z', // 기억 = 원자(lucide atom, 에이미 기억 아이콘) — 종전 네모서리 반짝이는 「AI 기능」 표시로 읽혔다(유건 2026-12-08 「기억 모듈에 아이콘도 좀 더 디자인 감성에 맞는걸로」)
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  send: 'M12 19V5M5 12l7-7 7 7',
  plus: 'M12 5v14M5 12h14',
  back: 'M19 12H5M12 19l-7-7 7-7',
  arrow: 'M5 12h14M12 5l7 7-7 7',
  doc: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  home: 'M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5',
  bolt: 'M13 2 3 14h7l-1 8 10-12h-7z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2',
  market: 'M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 21V13',
  settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  play: 'M6 4l14 8-14 8V4z',
  edit: 'M17 3l4 4L8 20H4v-4L17 3zM14 6l4 4',
  shield: 'M12 3 4.5 6v6c0 4.5 3.2 7.7 7.5 9 4.3-1.3 7.5-4.5 7.5-9V6zM12 9v4M12 16h.01',
  shieldPlain: 'M12 3 4.5 6v6c0 4.5 3.2 7.7 7.5 9 4.3-1.3 7.5-4.5 7.5-9V6z', // 권한 메뉴 — 승인 받기·회사 설정 따름(전체 권한은 느낌표 방패 shield)
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 11v6M14 11v6',
  clip: 'M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  eye: 'M2.1 12S5.5 5.5 12 5.5 21.9 12 21.9 12 18.5 18.5 12 18.5 2.1 12 2.1 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  folder: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z',
  tasks: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  mail: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l9 6 9-6', // 쪽지함
  pin: 'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  sort: 'M3 6h18M6 12h12M10 18h4',          // 탐색기 정렬(옵시디언 툴바)
  check: 'M20 6 9 17l-5-5',                 // 완료 조건 배지(루틴 목록)
  collapse: 'M7 11l5-5 5 5M7 19l5-5 5 5',   // 모두 접기(옵시디언 툴바)
  menu: 'M3 6h18M3 12h18M3 18h18',          // 폰 폭 사이드바 서랍 열기(UX-A04)
  refresh: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5', // 새로 고침(상단바 '새로 고침 실패' 칩이 접혔을 때 — 2차 M2)
  pulse: 'M3 12h4l3-8 4 16 3-8h4',          // 활동 — 경쟁 시안(bolt)과 같은 아이콘이던 것(UX-A17)
  // 데크 위젯 보드(에이미 보드와 같은 루시드 모양, 2026-12-08)
  grip: 'M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  move: 'M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20',
  eyeOff: 'M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.39-1.61M14.12 14.12a3 3 0 1 1-4.24-4.24M2 2l20 20',
  arrowUp: 'M12 19V5M5 12l7-7 7 7',
  arrowDown: 'M12 5v14M19 12l-7 7-7-7',
  chevron: 'M6 9l6 6 6-6',
  chevronRight: 'M9 6l6 6-6 6',
  moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z',
  // 아티팩트(2026-12-08) — lucide 선 아이콘
  checkSquare: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 12l3 3 5-6',
  listTodo: 'M13 5h8M13 12h8M13 19h8M3 17l2 2 4-4M4 4h5v5H4z',
  shapes: 'M8.3 10a.7.7 0 0 1-.6-1.1l3.7-6a.7.7 0 0 1 1.2 0l3.7 6a.7.7 0 0 1-.6 1.1zM3 14h7v7H3zM17.5 14a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 7.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM21 15l-5-5L5 21',
  video: 'M4 6h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM17 10l5-3v10l-5-3',
  music: 'M9 18V5l12-2v13M6 15a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM18 13a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  pdf: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h4',
  code: 'M16 18l6-6-6-6M8 6l-6 6 6 6',
  database: 'M12 3c5 0 9 1.3 9 3s-4 3-9 3-9-1.3-9-3 4-3 9-3zM3 6v12c0 1.7 4 3 9 3s9-1.3 9-3V6M3 12c0 1.7 4 3 9 3s9-1.3 9-3',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  help: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  external: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',                 // 잠자기(lucide moon)
  bulb: 'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4', // 제안(lucide lightbulb)
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
  copyTurn: 'M9 3h6a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01',
  calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', // 캘린더(lucide calendar)
  note: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM7 8h10M7 12h6', // 쪽지함(lucide message-square-text) — 봉투는 메일
  gauge: 'm12 14 4-4M3.34 19a10 10 0 1 1 17.32 0', // 업무 현황(lucide gauge)
  plug: 'M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z', // 커넥터 연결(lucide plug)
  unplug: 'm19 5 3-3M2 22l3-3M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4zM7.5 13.5 10 11M10.5 16.5 13 14M12 6l6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0z', // 연결 끊기(lucide unplug)
  key: 'M2.6 17.4A2 2 0 0 0 2 18.8V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.2a2 2 0 0 0 1.4-.6l.8-.8a6.5 6.5 0 1 0-4-4zM16.5 7.5h.01', // 비밀 값(lucide key-round)
  layout: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z', // 배치 편집(위젯 보드) — 「+」와 같은 결의 단순한 선                  // 접기·펼치기(사이드바 팀 묶음)
};

export function Icon({ name, size = 16, strokeWidth = 1.8, ...rest }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Argo 로고 — 돛(A)과 아래 별. 정본 도형은 랜딩 components/BrandMark.jsx·app/icon.svg와 같은 두 경로(레포 루트 Argo_gold.svg).
    색은 currentColor(그래파이트 등 테마 글자색)를 따른다. viewBox는 도형 둘레만 잘랐다(원본 882 판의 여백 제외). */
export function ArgoMark({ size = 18, tone }) {
  // tone='gold' = 본체 Argo 새틴 골드(앱 아이콘 app/icon.svg·랜딩 BrandMark와 같은 그라디언트). 없으면 글자색.
  const uid = useId().replace(/:/g, '');
  const fill = tone === 'gold' ? `url(#argo-mark-${uid})` : 'currentColor';
  return (
    <svg width={size} height={size} viewBox="91 99 700 700" fill={fill} aria-hidden="true">
      <path d="M787.403 551.11H785.64L511.548 481.243L440.789 204.737L370.106 480.947L95.9297 551.11H93.8965L348.011 111H533.288L787.403 551.11Z" />
      <path d="M477.057 628.072L440.789 770.352L404.561 628.224L262.241 591.804L404.408 555.423L440.789 413.256L477.209 555.575L619.337 591.804L477.057 628.072Z" />
      {tone === 'gold' && (
        <defs>
          <linearGradient id={`argo-mark-${uid}`} x1="440.65" y1="111" x2="440.65" y2="770.352" gradientUnits="userSpaceOnUse">
            <stop stopColor="#D9B866" /><stop offset="0.4" stopColor="#F2D98C" /><stop offset="0.7" stopColor="#C79E4D" /><stop offset="1" stopColor="#997A38" />
          </linearGradient>
        </defs>
      )}
    </svg>
  );
}

/** 브랜드 별 마크 — 채워진 4포인트 스타. */
export function StarMark({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.5 L14.3 9.7 L21.5 12 L14.3 14.3 L12 21.5 L9.7 14.3 L2.5 12 L9.7 9.7 Z" fill="currentColor" />
    </svg>
  );
}

export function Logo({ size = 14 }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--fg)' }}>
      <StarMark size={size + 1} />
      <span className="mono" style={{ fontWeight: 600, fontSize: size, letterSpacing: '0.16em' }}>ARGO</span>
    </span>
  );
}

/** 그라데이션 원(오브) — 가장자리가 부드럽게 퍼지는 구(유건 2026-12-08 레퍼런스 8장, 자료/오브-레퍼런스).
    앞 8색은 레퍼런스 순서 그대로, 뒤 8색은 같은 결로 더한 것. [왼쪽 색, 오른쪽 색, 위쪽 비침(없으면 null)]. */
export const ORBS = [
  // 전부 흑색 그라데이션, 명암·대비만 다르게(유건 2026-12-08 「프로필 뱃지 컬러가 매우매우 고민이다... 전부 흑색 그라데이션으로 넣어볼까?」).
  ['#2A2A2E', '#0B0B0D', null], // 0
  ['#111114', '#2B2B33', null], // 1 잉크(Ask Argo·회사 머리)
  ['#5A5A60', '#111114', null], // 2
  ['#3A3A40', '#000000', null], // 3
  ['#76767C', '#1A1A1E', null], // 4
  ['#1A1A1E', '#4A4A50', null], // 5
  ['#9A9AA0', '#2A2A2E', null], // 6
  ['#444449', '#0E0E10', null], // 7
  ['#0E0E10', '#5E5E64', null], // 8
  ['#66666C', '#000000', null], // 9
  ['#2E2E33', '#7A7A80', null], // 10
  ['#888890', '#0B0B0D', null], // 11
  ['#202024', '#36363C', null], // 12
  ['#B0B0B6', '#33333A', null], // 13
  ['#000000', '#3E3E44', null], // 14
  ['#52525A', '#26262B', null], // 15
];
/** 이름에서 고른 기본 색(늘 같은 이름 = 같은 색). 직접 고른 색(orb 0~15)이 있으면 그것. */
export function orbOf(name, orb) {
  if (Number.isInteger(orb) && orb >= 0 && orb < ORBS.length) return orb;
  let h = 0;
  for (const c of String(name || '?')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  let k = h % ORBS.length; if (k === 1) k = 4; // 잉크는 에이전트에 자동으로 주지 않는다
  return k;
}
export function Orb({ size = 32, index = 1, className = '', style, ...rest }) {
  const [a, b, top] = ORBS[index] ?? ORBS[1];
  return (
    <span aria-hidden="true" {...rest} className={`orb ${className}`.trim()}
      style={{ width: size, height: size, '--orb-a': a, '--orb-b': b, '--orb-top': top ?? 'transparent', ...style }} />
  );
}

// 직접 고른 원 색 — 회사 데이터(agents[].orb)를 셸이 넣어 둔다. 이름만 받는 아바타(회의실·쪽지함 등)도 같은 색을 그리게.
const orbPicked = new Map();
export function setPickedOrbs(agents) { orbPicked.clear(); for (const a of agents ?? []) if (Number.isInteger(a?.orb)) orbPicked.set(a.name, a.orb); }
/** 에이전트 아이콘 — 선명한 단색 도형(유건 2026-12-08 레퍼런스 2차: 자료/에이전트-아이콘-레퍼런스/2차, 분자·덤벨·꽃잎·별표·반원·네 원…).
    배경 칸 없음. 도형 12 × 색 12 — 이름으로 정해지고, 색은 「정보 수정」에서 바꾼다. */
const FACE_BG = ['#3D5AFE', '#5CCB3A', '#FFC21A', '#D62AD0', '#F2665A', '#2F9BEA', '#FF7FBF', '#FF4A1C', '#7A1BD8', '#1E2BFF', '#19C26B', '#FF9F1A'];
const c = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const SHAPES = [
  c(14, 34, 8) + c(30, 24, 8) + c(46, 14, 7) + c(40, 46, 7) + 'M14 34L30 24L46 14M30 24L40 46', // 분자(점 잇기)
  c(18, 18, 11) + c(46, 46, 11) + 'M18 18L46 46',                                              // 덤벨
  'M32 6c5 0 7 8 6 14 5-4 13-5 15 0s-5 10-11 12c5 3 9 10 5 14s-11 0-15-5c-1 6-5 13-10 11s-3-10 0-15c-6 0-14-3-13-8s9-7 15-5c-3-6-2-18 8-18z', // 꽃잎 5
  Array.from({ length: 8 }, (_, k) => { const a = (k * Math.PI) / 4; return c(32 + Math.cos(a) * 17, 32 + Math.sin(a) * 17, 7); }).join(''), // 8꽃잎 고리
  Array.from({ length: 8 }, (_, k) => { const a = (k * Math.PI) / 4; return c(32 + Math.cos(a) * 15, 32 + Math.sin(a) * 15, 9); }).join('') + c(32, 32, 6), // 톱니 고리
  c(20, 20, 9) + c(36, 20, 9) + c(28, 32, 9) + c(44, 36, 9) + c(36, 48, 9) + c(20, 44, 0.1),   // 점 다섯 계단
  'M10 14c8-6 16 2 22 10 6-8 14-16 22-10s-2 14-8 18c6 4 14 12 8 18s-16-2-22-10c-6 8-14 16-22 10s2-14 8-18c-6-4-14-12-8-18z', // 네 잎 X
  'M28 6h8v17l12-12 6 6-12 12h17v8H42l12 12-6 6-12-12v17h-8V41L16 53l-6-6 12-12H5v-8h17L10 15l6-6 12 12z', // 별표
  'M8 8h48a24 24 0 0 1-48 0zM8 34h48a24 24 0 0 1-48 0z',                                       // 반원 둘
  c(20, 20, 12) + c(44, 20, 12) + c(20, 44, 12) + c(44, 44, 12),                               // 네 원
  'M32 4c2 16 12 26 28 28-16 2-26 12-28 28-2-16-12-26-28-28 16-2 26-12 28-28z',                // 네 꼭지 별
  'M32 6c13 0 24 5 24 13S45 32 32 32 8 27 8 19 19 6 32 6zM32 32c13 0 24 5 24 13S45 58 32 58 8 53 8 45s11-13 24-13z', // 타원 둘
];
export function AgentFace({ index = 0, size = 24, shape }) {
  const sh = Number.isInteger(shape) ? shape : Math.floor(index / FACE_BG.length);
  const color = FACE_BG[index % FACE_BG.length];
  const d = SHAPES[sh % SHAPES.length];
  const line = sh <= 1; // 분자·덤벨은 점을 잇는 굵은 선이 있다
  return (
    <svg className="agent-face" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path d={d} fill={color} stroke={line ? color : 'none'} strokeWidth={line ? 8 : 0} strokeLinecap="round" fillRule="nonzero" />
    </svg>
  );
}
export const FACE_COUNT = FACE_BG.length;
/** 아바타 — 다른 테마는 이름 첫 글자, 글래스 테마는 에이전트 얼굴(CSS가 고른다, app/aimee-look.css). 고른 색(orb)은 바탕 색 번호. */
export function Avatar({ name, sm = false, orb }) {
  // 다른 테마는 이름 첫 글자, 글래스 테마는 글자 없는 그라데이션 원(CSS, app/aimee-look.css). 처음 판으로 되돌림(유건 2026-12-08).
  const [a, b, top] = ORBS[orbOf(name, Number.isInteger(orb) ? orb : orbPicked.get(name))];
  return <span className={`avatar${sm ? ' sm' : ''}`} style={{ '--orb-a': a, '--orb-b': b, '--orb-top': top ?? 'transparent' }}><span className="avatar-letter">{(name || '?').slice(0, 1)}</span></span>;
}

/** 아르고 생각중 스피너 — 브랜드 별이 노 젓는 박자로 회전한다(가속-활강). 색은 테마 액센트. */
export function ArgoSpinner({ size = 16 }) {
  const { t } = useLang();
  return (
    <span className="argo-spin" role="status" aria-label={t('ui.inProgress')} style={{ display: 'inline-flex', color: 'var(--accent)' }}>
      <StarMark size={size} />
    </span>
  );
}

export function Dots() {
  const { t } = useLang();
  return (
    <span className="dots" role="status" aria-label={t('ui.inProgress')}>
      <i /><i /><i />
    </span>
  );
}

export function Spinner({ size = 14 }) {
  const { t } = useLang();
  return (
    <svg className="spin" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label={t('ui.loading')}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function Skeleton({ h = 16, w = '100%', style }) {
  return <span className="skeleton" style={{ display: 'block', height: h, width: w, ...style }} />;
}

/** 계기 숫자 카운트업 — 마운트 시 0에서 목표까지 이징. */
export function Num({ value, unit, size = 34, duration = 750, style }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf;
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min((t - t0) / duration, 1);
      setV(Math.round(value * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return (
    <div className="num" style={{ fontSize: size, ...style }}>
      {v}{unit && <small>{unit}</small>}
    </div>
  );
}

/** 도트 매트릭스 차트 — 막대 대신 잉크 도트. 마운트 시 아래에서 위로 점등. */
export function Bars({ data, rows = 8 }) {
  const { t } = useLang();
  const max = Math.max(...data.map((d) => d.count), 1);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => setOn(true)));
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, padding: '0 2px' }}>
      {data.map((d, i) => {
        const filled = d.count === 0 ? 0 : Math.max(Math.round((d.count / max) * rows), 1);
        return (
          <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7, minWidth: 0 }} title={t('ui.barTitle', { date: d.date, n: d.count })}>
            <div style={{ display: 'flex', flexDirection: 'column-reverse', gap: 3 }}>
              {Array.from({ length: rows }, (_, r) => {
                const lit = on && r < filled;
                return (
                  <span key={r} style={{
                    width: 7, height: 7, borderRadius: 2,
                    background: lit ? 'var(--accent)' : 'transparent',
                    border: `1px solid ${lit ? 'var(--accent)' : 'var(--border-soft)'}`,
                    transition: 'background 0.25s, border-color 0.25s',
                    transitionDelay: `${i * 25 + r * 55}ms`,
                  }} />
                );
              })}
            </div>
            <span className="mono" style={{ fontSize: 9, color: 'var(--fg-3)', whiteSpace: 'nowrap' }}>
              {d.date.slice(3)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** 아날로그 다이얼 게이지 — 틱 눈금 + 바늘 스윕 애니메이션. value: 0~100 */
export function Dial({ value, size = 120, label }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setV(Math.min(Math.max(value, 0), 100)), 120);
    return () => clearTimeout(t);
  }, [value]);
  const cx = size / 2, cy = size / 2, r = size / 2 - 8;
  const start = -220, sweep = 260; // 좌하단에서 우하단까지
  const ticks = Array.from({ length: 26 }, (_, i) => {
    const a = ((start + (i / 25) * sweep) * Math.PI) / 180;
    const long = i % 5 === 0;
    return {
      x1: cx + Math.cos(a) * (r - (long ? 8 : 4.5)), y1: cy + Math.sin(a) * (r - (long ? 8 : 4.5)),
      x2: cx + Math.cos(a) * r, y2: cy + Math.sin(a) * r,
      on: (i / 25) * 100 <= v && v > 0,
      delay: i * 28,
    };
  });
  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg width={size} height={size}>
        {ticks.map((t, i) => (
          <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2}
            stroke={t.on ? 'var(--accent)' : 'var(--border-soft)'} strokeWidth={t.on ? 1.5 : 1}
            style={{ transition: 'stroke 0.2s', transitionDelay: `${t.delay}ms` }} />
        ))}
        {/* 바늘 — 3시 방향으로 그려두고 그룹 회전으로 스윕. 회전 원점은 로컬 (0,0)이고 중심 이동은
            SVG 속성 translate(사용자 좌표계)로 한다: 표시 배율(zoom, #334)에서 WebKit(Tauri 웹뷰)은
            svg 내부 요소의 px transform-origin을 배율만큼 한 번 더 곱해 회전 중심이 어긋난다
            (실측 2026-09-02: 배율 2에서 꼬리가 중심에서 (−22.4, +80.2)px — 원점 (60,60)→(120,120) 계산과 일치).
            0은 몇 배를 곱해도 0이라 엔진 무관. CSS transition은 그대로 유지된다. */}
        <g transform={`translate(${cx} ${cy})`}>
          <g style={{
            transform: `rotate(${start + (v / 100) * sweep}deg)`,
            transformOrigin: '0 0',
            transition: 'transform 1s cubic-bezier(0.34, 1.3, 0.4, 1)',
          }}>
            <line x1={0} y1={0} x2={r - 14} y2={0} stroke="var(--accent)" strokeWidth="1.7" strokeLinecap="round" />
          </g>
        </g>
        <circle cx={cx} cy={cy} r="3" fill="var(--accent)" />
      </svg>
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 4, textAlign: 'center' }}>
        <span className="mono" style={{ fontSize: 16, fontWeight: 600 }}>{dialPercent(v)}%</span>
        {label && <span className="microlabel" style={{ display: 'block', marginTop: -2 }}>{label}</span>}
      </div>
    </div>
  );
}

/** 라이브 시계 — 계기판의 모노 타임코드. */
export function Clock() {
  const [now, setNow] = useState('');
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      setNow(`${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="topbar-clock" suppressHydrationWarning>{now}</span>;
}

/** [[위키링크]] → 실제 문서 rel 해석 — 기억 페이지·그래프 모달 두 뷰어가 공유하는 단일 정본
 *  (두 창이 같은 링크에 다르게 반응하면 안 된다 — PR #208 검수 M-3).
 *  [[이름]]은 vault 루트 rel이 아니라 대개 노트 이름이라 .md만 붙이면 404였다.
 *  notes/ 접두 추정(경로 포함이면 그대로) → 파일명 → 제목 순으로 docs+산출물(md만 — 비md는
 *  뷰어(readDoc)가 .md를 강제해 매칭해도 404, 노트 폴백 문구가 더 일관)을 매칭한다.
 *  대소문자 무시하되 반환은 정본 d.rel — macOS ci-FS에선 내용은 열리는데 selected가
 *  rel과 불일치해 편집·삭제 버튼이 사라진다(L-2). 동률은 rel 사전순 첫 항목(L-3, 안정 참조). */
export function resolveWikiRel(name, docs, projects) {
  const bare = String(name).replace(/\.md$/i, '');
  const lower = bare.toLowerCase();
  const guess = bare.includes('/') ? `${bare}.md` : `notes/${bare}.md`;
  const pool = [...(docs ?? []), ...(projects ?? []).filter((p) => !p.binary)];
  const pick = (match) => pool.filter(match).map((d) => d.rel).sort()[0];
  const hit = pick((d) => d.rel.toLowerCase() === guess.toLowerCase())
    ?? pick((d) => d.rel.toLowerCase().endsWith(`/${lower}.md`))
    ?? pick((d) => String(d.title ?? '').toLowerCase() === lower);
  return hit ?? guess;
}

/** 에이전트 응답(마크다운) 렌더 — raw HTML 이스케이프 + 위험 스킴 href 차단.
    wsId를 주면 vault 상대 링크(산출물)는 죽이지 않고 뷰어/다운로드 URL로 재작성한다 —
    크루에게 "경로를 알려라"고 시켜 놓고 그 링크를 '#'로 죽이던 모순 해소(제보 2026-07-30).
    화이트리스트 재작성(rewriteVaultHref)이라 XSS 방어 방향은 그대로다. */
/** 마크다운 렌더 — **memo + useMemo 필수**(실사용 제보 2026-08-07 "채팅 타이핑이 느리다",
    특히 대화가 긴 크루). 채팅 화면은 입력 상태와 메시지 목록이 같은 컴포넌트에 있어 **키 한 타마다
    스레드 전체가 재렌더**된다. 여기서 파싱을 다시 하면 그 비용이 전부 타이핑 지연이 된다 —
    실측(349메시지·크루 168건/117k자 스레드): 1회 전체 렌더 13~15ms(node warm), 웹뷰에선 React
    재조정·DOM 교체가 얹혀 더 크다. text·wsId가 그대로면 파싱도 렌더도 건너뛴다.
    ⚠ 이 memo를 풀거나 내부 계산을 useMemo 밖으로 꺼내면 그 지연이 그대로 돌아온다. */
export const Markdown = memo(function Markdown({ text, onWikiLink, wsId, ver = null }) {
  const [viewing, setViewing] = useState(null); // 크게 보기로 연 그림의 vault rel
  const html = useMemo(() => {
    const escaped = String(text ?? '').replace(/</g, '&lt;');
    let out = marked.parse(escaped);
    out = out.replace(/href="\/\/[^"]*"/gi, 'href="#"'); // 프로토콜 상대(//host) 외부 링크 차단 — 아래 필터는 '/' 시작을 동일출처로 보고 통과시켰다(검수 #690 LOW-2)
    out = out.replace(/href="((?!https?:|#|\/)[^"]*)"/gi, (_, h) => {
      const url = rewriteVaultHref(h, wsId);
      return url ? `href="${url.replace(/"/g, '&quot;')}"` : 'href="#"';
    });
    // 이미지 src는 동일출처("/...")와 vault 산출물 구역 안 그림만 — 크루 답변 속 외부 http/data 이미지는 추적 픽셀·데이터 유출
    // 벡터라 태그째 제거한다. "//evil.com"(프로토콜 상대)도 차단. 구역 안 상대 경로 그림은 files API 주소로 바꿔 대화창에 바로
    // 그린다(제보 2026-10-05: "이미지로 첨부해줘"에 화면이 비었다 — 링크만 살리고 그림은 지우던 비대칭). 구역 안이지만 <img>로
    // 못 그리는 형식(svg·pdf…)은 지우지 않고 파일 링크로 남긴다. 치환은 함수로만 — 주소의 $&·$'가 치환 패턴으로 읽히지 않게.
    out = out.replace(/<img\b[^>]*>/gi, (tag) => {
      const src = /\ssrc="([^"]*)"/i.exec(tag)?.[1] ?? '';
      if (/^\/(?!\/)/.test(src)) return tag;
      const url = vaultImageSrc(src, wsId, ver); // ver = 그 답의 시각 — 덮어쓴 같은 경로도 새 답은 새 그림(vault-links.mjs)
      if (url) return tag.replace(/\ssrc="[^"]*"/i, () => ` src="${url.replace(/&/g, '&amp;')}" class="md-img" loading="lazy" tabindex="0"`);
      const href = rewriteVaultHref(src, wsId);
      if (!href) return '';
      const label = /\salt="([^"]*)"/i.exec(tag)?.[1] || src.split('/').pop();
      return `<a href="${href.replace(/"/g, '&quot;')}">${label}</a>`;
    });
    // 크루가 주는 링크는 항상 새 창 — 대화 흐름을 벗어나지 않는다
    out = out.replace(/<a /gi, '<a target="_blank" rel="noopener noreferrer" ');
    out = out.replace(/\[\[(.+?)\]\]/g, (_, p) => {
      const attr = p.replace(/"/g, '&quot;'); // marked 이스케이프에 의존하지 않고 속성 breakout 자체 차단
      return `<span class="wikilink" data-wiki="${attr}">${p}</span>`;
    });
    return labelTableCells(out);
  }, [text, wsId, ver]);
  // 본문 그림 누르기(또는 Enter·Space) = 크게 보기 — 이 회사 files API가 서빙하는 그림만(같은 출처 다른 그림은 무반응)
  const openImage = (e) => {
    const img = e.target.closest?.('img');
    const rel = img && vaultFileRel(img.getAttribute('src'), wsId);
    if (!rel) return false;
    setViewing(rel);
    return true;
  };
  return (
    <>
      <div
        className="md"
        onClick={(e) => {
          const w = e.target.closest?.('[data-wiki]');
          if (w && onWikiLink) onWikiLink(w.dataset.wiki);
          if (openImage(e)) e.preventDefault(); // 그림을 감싼 링크([![](…)](…))로 항해하지 않는다 — 크게 보기가 이긴다
        }}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && openImage(e)) e.preventDefault(); }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {viewing && <ImageViewer ws={wsId} rel={viewing} onClose={() => setViewing(null)} />}
    </>
  );
});

/** 본문 그림 크게 보기 — 산출물 보기 창(app/c/[ws]/artifact-chips.jsx ArtifactViewer)과 같은 모양·계약: 닫기 버튼·ESC·바깥 클릭으로
    닫고 저장은 창 안 버튼(artifactDownload — 데스크톱 웹뷰는 IPC 저장). 창 전체를 파일로 항해시키지 않는다(2026-09-17 앱이 그림에 갇힌 실사고).
    body로 포털 — 유리 테마의 .card backdrop-filter가 fixed 기준 박스가 돼 창이 말풍선 안에 갇힌다(ArtifactViewer 2차 검수 HIGH-1). */
function ImageViewer({ ws, rel, onClose }) {
  const { t } = useLang();
  useScrollLock();
  useEscapeClose(onClose); // 다른 보기 창 위에 겹쳐 열려도 ESC는 이 창만 닫는다
  const [broken, setBroken] = useState(false);
  const [opened] = useState(() => Date.now()); // 연 시각 — 창은 지금 파일을 보여 준다(저장 버튼이 받는 바이트와 같게). 같은 주소면 문서 안 옛 그림을 재사용한다
  const name = rel.split('/').pop();
  const fileUrl = `/api/companies/${encodeURIComponent(ws)}/files?rel=${encodeURIComponent(rel)}`;
  return createPortal(
    <div className="artifact-viewer" role="dialog" aria-modal="true" aria-label={name} onClick={onClose}>
      <div className="card card-float fade-up" onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span className="card-title" title={rel}>{name}</span>
          <span className="rule" />
          <a className="btn sm" href={`${fileUrl}&download=1`} download={name} onClick={artifactDownload(fileUrl, name)}>{t('vault.download')}</a>
          <button type="button" className="btn sm" onClick={onClose} autoFocus><span>{t('common.close')}<span className="kbd-hint"> ESC</span></span></button>
        </div>
        <div className="artifact-preview large">
          {broken
            ? <div className="ap-note">{t('chat.preview.error')}</div>
            : <div className="ap-body"><img src={`${fileUrl}&v=${opened}`} alt={name} onError={() => setBroken(true)} /></div>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** 보기 창 ESC — 겹쳐 열린 창 중 **맨 위 창만** 닫는다. 창마다 window 캡처 리스너로 ESC를 받아 끝내던 방식은 창이 겹치면 먼저 등록된
    바깥 창이 먼저 받아 안쪽 창과 함께 닫힌다(IMG 1차 검수 LOW — 지금 칩 경로로는 겹치지 않는다: md 칩은 기억 화면으로 가고, 눈 토글 미리보기는
    창이 아니다. 2026-10-09 격리 화면 확인). 캡처 단계에서 맨 위 창이 받아 전파를 끊는 것은 그대로다 — 같은 ESC로 뒤의 패널·메뉴까지
    닫히지 않게. 쓰는 곳: ImageViewer(여기), ArtifactViewer(artifact-chips.jsx). */
const _escLayers = [];
export function useEscapeClose(onClose) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const me = latest;
    _escLayers.push(me);
    const onKey = (e) => {
      if (e.key !== 'Escape' || _escLayers[_escLayers.length - 1] !== me) return;
      e.stopImmediatePropagation();
      me.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); const i = _escLayers.lastIndexOf(me); if (i >= 0) _escLayers.splice(i, 1); };
  }, []);
}

/** 한글 IME 조합 중 Enter가 폼 전송으로 새는 것을 막는다 — 입력에 {...imeGuard} 스프레드. */
export const imeGuard = {
  onKeyDown: (e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); },
};

/** 자기 Enter 처리가 **따로 있는** 입력용 — `{...imeGuardWith(handler)}`.
    스프레드와 명시 onKeyDown을 한 태그에 같이 쓰면 나중에 온 쪽이 앞의 것을 통째로 덮어쓴다.
    실제로 그렇게 죽었다(신고 2026-07-31: 이름을 고치고 Enter를 눌러도 저장이 안 됐다 — 스프레드가
    뒤에 있어 제출 핸들러가 사라졌다). 순서를 규율로 지키는 대신, 합쳐서 넘길 자리를 만들어
    **트랩 자체를 없앤다**(같은 태그에 둘이 공존하면 test/jsx-prop-order가 red). */
export const imeGuardWith = (onKeyDown) => ({
  onKeyDown: (e) => {
    if (e.key === 'Enter' && e.nativeEvent.isComposing) { e.preventDefault(); return; } // 조합 중 Enter는 확정만
    onKeyDown(e);
  },
});

export async function api(path, opts) {
  const work = !!opts;
  if (work) { _pendingWork += 1; notifyWork(); }
  try {
    const res = await fetch(path, opts && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(opts),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // api()는 훅 밖(컴포넌트 외부)에서도 호출되므로 localStorage를 직접 읽는다.
      const lang = (typeof window !== 'undefined' && localStorage.getItem('argo-lang')) || 'ko';
      // errorCode가 있으면 화면 언어 문구로(F11 — 서버가 한국어로 그렸어도 영어 화면엔 영어), 없으면 원문·상태 문구
      const err = new Error(errorTextFor(data, res.status, lang, AUTH_MSG));
      err.data = data; // 에러 바디의 부가 필드(예: chat의 failed·saved)를 호출부가 읽을 수 있게
      err.status = res.status; // 상태별 일반 문구(app/lib/error-text.mjs failureReason)가 읽는다
      throw err;
    }
    return data;
  } finally {
    if (work) { _pendingWork -= 1; notifyWork(); }
  }
}

export function timeAgo(input, lang = 'ko') {
  const t = typeof input === 'number' ? input : Date.parse(input);
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return tr(lang, 'time.justNow');
  if (s < 3600) return tr(lang, 'time.minAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return tr(lang, 'time.hourAgo', { n: Math.floor(s / 3600) });
  return tr(lang, 'time.dayAgo', { n: Math.floor(s / 86400) });
}

/** vault 파일명(2026-07-10T03-50-47-yujin.md)에서 시각을 복원한다. */
export function tsFromRel(rel) {
  const m = rel.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}`) : null;
}

/** 깃헙식 파괴 확인 모달 — 이름을 똑같이 입력 + 확인 문구 입력이 맞아야 실행된다.
 *  (규칙: 해고·회사 보관 등 파괴적 액션은 window.confirm 금지, 항상 이것 사용) */
export function DangerModal({ title, description, requireText, phraseKey = 'danger.phrase.delete', confirmLabel, busy, onConfirm, onClose }) {
  const { t } = useLang();
  useScrollLock();
  const [nameIn, setNameIn] = useState('');
  const [phraseIn, setPhraseIn] = useState('');
  const phrase = t(phraseKey);
  const ok = nameIn === requireText && phraseIn === phrase;

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const field = { height: 34, padding: '0 12px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 13, width: '100%' };
  const titleId = useId(); // 화면 읽기 프로그램이 모달과 제목을 안다(UX-A13)
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'var(--overlay)', display: 'grid', placeItems: 'center', padding: 24 }} onClick={onClose}>
      <div className="card card-float fade-up" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ width: 'min(420px, 100%)', borderColor: 'var(--danger)' }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span id={titleId} className="card-title" style={{ color: 'var(--danger)' }}>{title}</span>
          <span className="rule" />
          <button type="button" className="btn sm" onClick={onClose}><span>{t('common.close')}<span className="kbd-hint"> ESC</span></span></button>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'grid', gap: 12 }}>
          <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.65 }}>{description}</p>
          <label style={{ display: 'grid', gap: 5 }}>
            <span style={{ fontSize: 12 }}>{t('danger.typeName')} <strong className="mono" style={{ fontSize: 11.5 }}>{requireText}</strong></span>
            <input suppressHydrationWarning value={nameIn} onChange={(e) => setNameIn(e.target.value)} style={field} autoFocus />
          </label>
          <label style={{ display: 'grid', gap: 5 }}>
            <span style={{ fontSize: 12 }}>{t('danger.typePhrase')} <strong className="mono" style={{ fontSize: 11.5 }}>{phrase}</strong></span>
            <input suppressHydrationWarning value={phraseIn} onChange={(e) => setPhraseIn(e.target.value)} style={field} />
          </label>
          <button
            className="btn sm"
            disabled={!ok || busy}
            onClick={onConfirm}
            style={{ color: 'var(--danger)', borderColor: 'var(--danger)', justifyContent: 'center', opacity: ok ? 1 : 0.4 }}
          >
            {busy ? <Spinner size={12} /> : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 경량 확인 모달 — 파괴/확정 액션용(타입-투-컨펌 없이). window.confirm 대체(Tauri 데스크톱 웹뷰 호환).
    tone: 'danger'(삭제류) | 'primary'(확정류). */
export function ConfirmModal({ title, description, confirmLabel, tone = 'danger', busy, onConfirm, onClose }) {
  const { t } = useLang();
  useScrollLock();
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const danger = tone === 'danger';
  const titleId = useId();
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'var(--overlay)', display: 'grid', placeItems: 'center', padding: 24 }} onClick={onClose}>
      <div className="card card-float fade-up" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ width: 'min(400px, 100%)', ...(danger ? { borderColor: 'var(--danger)' } : {}) }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span id={titleId} className="card-title" style={danger ? { color: 'var(--danger)' } : undefined}>{title}</span>
          <span className="rule" />
          <button type="button" className="btn sm" onClick={onClose}><span>{t('common.close')}<span className="kbd-hint"> ESC</span></span></button>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'grid', gap: 14 }}>
          <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.65 }}>{description}</p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn sm" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
            <button type="button" className={danger ? 'btn sm' : 'btn btn-primary sm'} disabled={busy} onClick={onConfirm}
              style={danger ? { color: 'var(--danger)', borderColor: 'var(--danger)' } : undefined}>
              {busy ? <Spinner size={12} /> : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 경량 입력 모달 — 텍스트 한 줄 입력(예: 이름 변경). window.prompt 대체(Tauri 데스크톱 웹뷰 호환).
    onConfirm(value)로 트림된 값을 넘긴다. 빈 값이면 확정 불가. */
export function InputModal({ title, label, defaultValue = '', placeholder, confirmLabel, busy, onConfirm, onClose }) {
  const { t } = useLang();
  useScrollLock();
  const [val, setVal] = useState(defaultValue);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const submit = () => { const v = val.trim(); if (v && !busy) onConfirm(v); };
  const field = { height: 34, padding: '0 12px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 13, width: '100%' };
  const titleId = useId();
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'var(--overlay)', display: 'grid', placeItems: 'center', padding: 24 }} onClick={onClose}>
      <div className="card card-float fade-up" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ width: 'min(400px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span id={titleId} className="card-title">{title}</span>
          <span className="rule" />
          <button type="button" className="btn sm" onClick={onClose}><span>{t('common.close')}<span className="kbd-hint"> ESC</span></span></button>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'grid', gap: 12 }}>
          <label style={{ display: 'grid', gap: 5 }}>
            {label && <span style={{ fontSize: 12 }}>{label}</span>}
            <input suppressHydrationWarning value={val} onChange={(e) => setVal(e.target.value)} placeholder={placeholder}
              style={field} autoFocus
              {...imeGuardWith((e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } })} />
          </label>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn sm" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
            <button type="button" className="btn btn-primary sm" disabled={busy || !val.trim()} onClick={submit}>
              {busy ? <Spinner size={12} /> : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 위로 열리는 드롭박스 — 네이티브 <select>는 팝업 방향을 못 정해 하단 배치 화면에서 아래로 열려 잘린다
    (유건 지시 2026-07-21: 입력바 위 컨트롤은 전부 위로 연다). 채팅 ModelMenu와 같은 팝오버 문법.
    groups = [{ label?, items: [{ value, label, disabled?, badge? }] }] — 러너별 optgroup 대응. */
export function DropUp({ value, placeholder = '—', groups, onChange, disabled, width = 210, align = 'left', height = 28, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [entered, setEntered] = useState(false);
  // 위 공간이 패널(최대 300)보다 좁으면 아래로 연다 — 뷰포트 상단에서 항목이 잘려 선택 불가하던
  // 회귀(사후 검수 실측 2026-07-25: 시각 팝업 상단 95px 잘림 → 00~03시 클릭 불가) 방지.
  const [below, setBelow] = useState(false);
  // 좌우 클램프(CSS px) — 패널 폭이 아래로는 minWidth(≥190), 위로는 무상한(라벨 nowrap max-content,
  // #357 검수 실측 404 CSS px)이라 좁은 열·우측 끝 트리거에서 뷰포트를 뚫던 선재 결함(#357 검증
  // 실측: en·1280 배율 2에서 right 1415 > clientWidth 1264) 방지. #350(회의실 멘션)의 min·max 100%
  // 처방은 여기 부적합 — 기준 박스(래퍼)가 좁은 트리거 자체 + shrink-to-fit이라 일반 폭에서 패널이
  // 트리거 폭으로 퇴행한다. 대신 setBelow(상하 뒤집기)와 동형의 열림 시점 실측 시프트.
  const [clamp, setClamp] = useState({ shift: 0, maxW: 0 });
  const boxRef = useRef(null);
  const panelRef = useRef(null);
  const naturalW = useRef(0); // 패널 자연 폭(CSS px) — 상한 적용 전 1회 실측. CSS px는 배율 무관이라 재클램프에 재사용
  // 그리기 전(useIsoLayoutEffect) 실측 — useEffect(그린 뒤)면 클램프 전 자연 폭 프레임이 문서 폭을
  // 실제로 늘린다(분리 검수 F1 실측: 첫 프레임 sw 2202 → 다음 프레임 1502, 클래식 스크롤바에선 깜빡임).
  useIsoLayoutEffect(() => {
    if (!open) { setEntered(false); setClamp({ shift: 0, maxW: 0 }); naturalW.current = 0; return; }
    // 패널 자연 폭을 재고 뷰포트 좌우를 뚫은 만큼 안쪽으로 민다. offsetWidth는 등장 transform
    // (scale 0.97)을 무시한 배치 폭이고, 최초 렌더는 상한 미적용(clamp.maxW 0)이라 자연 폭 그대로다.
    // 재측정(배율·창 크기 변경)은 저장해 둔 자연 폭을 쓴다 — 상한이 걸린 뒤의 offsetWidth를 다시
    // 재면 자연 폭을 잃는다(닫힘 리셋이 다음 열림의 1회 실측을 보장하는 이유이기도 하다).
    const measure = () => {
      if (!boxRef.current || !panelRef.current) return;
      if (!naturalW.current) naturalW.current = panelRef.current.offsetWidth;
      setClamp(dropUpClamp(boxRef.current.getBoundingClientRect(),
        document.documentElement.clientWidth, naturalW.current, align === 'right'));
    };
    measure();
    const raf = requestAnimationFrame(() => setEntered(true));
    const onDown = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    // 열린 채 배율(cmd +/- → argo:zoom)·창 크기가 바뀌면 시프트·상한이 낡아 결함이 되돌아온다
    // (분리 검수 F2 실측: 배율 1→2 전환 시 패널 right 2253 > cw 1264 재발) — 같은 실측으로 재클램프.
    window.addEventListener('resize', measure);
    window.addEventListener('argo:zoom', measure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', measure);
      window.removeEventListener('argo:zoom', measure);
    };
  }, [open, align]);
  const cur = groups.flatMap((g) => g.items).find((i) => i.value === value);
  return (
    /* 축소 규칙 — 래퍼·트리거에 minWidth 0: flex 아이템의 자동 최소치(내용 min-content, 라벨 실측
       148 CSS px)가 좁은 유효 폭(표시 배율 2, 열 106 CSS px)에서 행을 뚫고 문서 가로 넘침을
       만들었다(경쟁 시안 실측 1283>1264 → 1264=1264). 바닥을 없애면 컨테이너가 좁을 때만 flex
       수축이 일하고 라벨은 자체 ellipsis로 줄어든다. 트리거 상한은 종전 그대로 확정 길이
       maxWidth: width — min(width, 100%)처럼 %를 섞으면 shrink-to-fit 래퍼 상대라 intrinsic
       기여를 못 잡아, width보다 긴 라벨에서 래퍼만 max-content로 자라는 보이지 않는 죽은 폭
       (검수 실측 156.5px, 바깥클릭 닫기 오동작 동반)이 생긴다. 일반 폭 레이아웃은 종전과 동일
       (minWidth:0은 선호 크기에 무영향) — 소비자 9곳(경쟁 4·쪽지 1·루틴 4). */
    <div ref={boxRef} style={{ position: 'relative', display: 'inline-flex', minWidth: 0 }}>
      <button type="button" disabled={disabled} aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open}
        onClick={() => { setBelow((boxRef.current?.getBoundingClientRect()?.top ?? Infinity) < 320); setOpen((v) => !v); }}
        className="dropup-btn"
        style={{ height, padding: '0 9px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8,
          fontSize: 12, color: cur ? 'var(--fg)' : 'var(--fg-3)', cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'inline-flex', alignItems: 'center', gap: 7, maxWidth: width, minWidth: 0, opacity: disabled ? 0.55 : 1 }}>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cur?.label ?? placeholder}</span>
        <span aria-hidden style={{ display: 'inline-flex', color: 'var(--fg-3)', flex: 'none', transform: 'rotate(180deg)' }}><Icon name="chevron" size={11} strokeWidth={2} /></span>
      </button>
      {open && (
        <div ref={panelRef} className="card card-float" role="listbox" style={{
          position: 'absolute', [below ? 'top' : 'bottom']: 'calc(100% + 6px)',
          [align === 'right' ? 'right' : 'left']: align === 'right' ? -clamp.shift : clamp.shift, zIndex: 40,
          // min·max 동시 클램프(#350 교훈: min > max면 min이 이겨 클램프 무효) — 실측 전(maxW 0,
          // 불투명 0 프레임)엔 자연 폭 그대로 재고, 실측 후 뷰포트 상한을 건다. 100vw 근사는
          // 스크롤바 폭만큼 새서(실측 1280 vs clientWidth 1264) 상한도 계산부(clientWidth)가 낸다.
          minWidth: clamp.maxW ? Math.min(Math.max(width, 190), clamp.maxW) : Math.max(width, 190),
          maxWidth: clamp.maxW || undefined, maxHeight: 300, overflowY: 'auto', padding: 6,
          boxShadow: 'var(--shadow-float)', transformOrigin: `${below ? 'top' : 'bottom'} ${align}`,
          transform: entered ? 'none' : `scale(0.97) translateY(${below ? -4 : 4}px)`, opacity: entered ? 1 : 0,
          transition: 'transform 160ms cubic-bezier(0.23,1,0.32,1), opacity 160ms cubic-bezier(0.23,1,0.32,1)' }}>
          {groups.map((g, gi) => (
            <div key={g.label ?? gi} style={{ padding: '2px 0' }}>
              {g.label && <div className="microlabel" style={{ padding: '4px 8px 2px' }}>{g.label}</div>}
              {g.items.map((it) => {
                const active = it.value === value;
                return (
                  <button key={String(it.value)} type="button" role="option" aria-selected={active} disabled={it.disabled}
                    onClick={() => { onChange(it.value); setOpen(false); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                      background: active ? 'var(--card-2)' : 'none', border: 0, borderRadius: 7,
                      cursor: it.disabled ? 'not-allowed' : 'pointer', padding: '6px 8px', fontSize: 12.5,
                      color: it.disabled ? 'var(--fg-3)' : 'var(--fg)', opacity: it.disabled ? 0.55 : 1 }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
                    {it.badge && <span className="microlabel" style={{ fontSize: 9.5, color: 'var(--fg-3)' }}>{it.badge}</span>}
                    {active && <span aria-hidden style={{ fontSize: 11, color: 'var(--fg-2)' }}>✓</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 베타 피드백 — 인앱에서 작성하면 서버(/api/feedback)가 Supabase에 저장한다. 브라우저(메일앱)를 열지 않는다. */
/** 가로 탭 바 — 설정·크루 카드 공용(크루 서랍 .crew-tab과 같은 룩). tabs: [{ id, label, count?, tone? }] */
export function Tabs({ tabs, value, onChange, label, className = '' }) {
  return (
    <div className={`tabbar ${className}`.trim()} role="tablist" aria-label={label}>
      {tabs.map((tb) => (
        <button key={tb.id} type="button" role="tab" className="tab" aria-selected={value === tb.id} data-tone={tb.tone || undefined}
          onClick={() => onChange(tb.id)}>
          {tb.label}{tb.count != null && <span className="tab-n">{tb.count}</span>}
        </button>
      ))}
    </div>
  );
}
/** 마지막 탭 기억 — localStorage(기기 편의). 우선순위는 tabs-state.mjs(resolveTab): ?tab= → 저장값 → 기본.
    저장값은 **마운트 뒤**에 적용한다(i18n `argo-lang`·theme와 같은 관례) — 초기 렌더에서 localStorage를 읽으면 서버 HTML(기본 탭)과
    클라 첫 렌더가 달라 하이드레이션 불일치가 난다(분리 검수 실측: 서버가 그린 '일반'이 0.5초 보였다 교체). storage 접근은 전부 try/catch. */
export function useRememberedTab(key, ids, fallback, queryTab) {
  const [tab, setTabState] = useState(() => resolveTab({ query: queryTab, stored: null, ids, fallback }));
  useEffect(() => {
    if (queryTab && ids.includes(queryTab)) { setTabState(queryTab); return; } // 딥링크가 저장값보다 우선(같은 페이지 ?tab= 이동 포함)
    let stored = null;
    try { stored = localStorage.getItem(key); } catch { /* 저장소 차단 — 기본 탭 유지 */ }
    if (stored && ids.includes(stored)) setTabState(stored);
  }, [key, queryTab, ids]);
  const setTab = (id) => { setTabState(id); try { localStorage.setItem(key, id); } catch { /* 저장 실패는 무시 */ } };
  return [tab, setTab];
}

export function FeedbackModal({ onClose }) {
  const { t } = useLang();
  useScrollLock();
  const [text, setText] = useState('');
  const [state, setState] = useState(''); // '' | 'sending' | 'sent' | 'error'
  const [errMsg, setErrMsg] = useState(''); // 서버가 갈라준 실패 사유 — 있으면 제네릭 대신 이걸 보여준다
  // 이 배포가 제보를 공개 이슈로 옮기는가 — 켜져 있을 때만 고지한다(꺼진 배포에선 거짓말이 된다)
  const [publicIssues, setPublicIssues] = useState(false);
  useEffect(() => {
    let live = true;
    fetch('/api/feedback').then((r) => r.json()).then((d) => { if (live) setPublicIssues(!!d.publicIssues); }).catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const send = async () => {
    const v = text.trim();
    if (!v || state === 'sending') return;
    setState('sending');
    try {
      const r = await fetch('/api/feedback', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: v }),
      });
      // 서버가 원인을 갈라준 문구(세션 만료 등)는 그대로 보여준다 — 제네릭 "다시 시도"는
      // 재시도로 안 풀리는 상태(재로그인 필요)를 영원히 숨긴다(실측 2026-08-14).
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || '');
      setState('sent');
      setTimeout(onClose, 1300);
    } catch (e) { setErrMsg(e?.message || ''); setState('error'); }
  };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'var(--overlay)', display: 'grid', placeItems: 'center', padding: 24 }} onClick={onClose}>
      <div className="card card-float fade-up" style={{ width: 'min(440px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <span className="card-title">{t('feedback.title')}</span>
          <span className="rule" />
          <button type="button" className="btn sm" onClick={onClose}><span>{t('common.close')}<span className="kbd-hint"> ESC</span></span></button>
        </div>
        <div style={{ padding: '0 20px 18px', display: 'grid', gap: 12 }}>
          {state === 'sent' ? (
            <p style={{ fontSize: 13, color: 'var(--fg-2)', padding: '14px 2px', textAlign: 'center' }}>{t('feedback.sent')}</p>
          ) : (
            <>
              <p style={{ fontSize: 12.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('feedback.desc')}</p>
              {publicIssues && <p style={{ fontSize: 11.5, color: 'var(--fg-3)', margin: 0, lineHeight: 1.6 }}>{t('feedback.publicNote')}</p>}
              <textarea suppressHydrationWarning value={text} onChange={(e) => setText(e.target.value)} placeholder={t('feedback.placeholder')}
                rows={5} autoFocus {...imeGuard}
                style={{ padding: '10px 12px', background: 'var(--card-2)', border: '1px solid var(--border)', borderRadius: 8, outline: 'none', fontSize: 13, width: '100%', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.6 }} />
              {state === 'error' && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{errMsg || t('feedback.error')}</span>}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" className="btn sm" onClick={onClose} disabled={state === 'sending'}>{t('common.cancel')}</button>
                <button type="button" className="btn btn-primary sm" disabled={state === 'sending' || !text.trim()} onClick={send}>
                  {state === 'sending' ? <Spinner size={12} /> : t('feedback.send')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Tauri 데스크톱 감지 — 분산 복제 방지용 단일 출처(분리 검수 MEDIUM 2026-07-28). */
export const isTauriApp = () => typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || navigator.userAgent.includes('Tauri'));

/** 산출물 다운로드 onClick — 데스크톱 앱은 <a download>가 무동작(WKWebView/WebView2, 실사용 제보
    2026-08-07: "채팅·산출물에서 클릭해도 다운로드 안 됨 — 크루에게 저장을 시켜야 했다")이라
    가로채서 바이트를 IPC로 넘겨 다운로드 폴더에 저장하고, 저장된 파일을 파인더/탐색기에
    하이라이트해 보여준다(reveal = 완료 피드백). 브라우저는 기본 앵커(download 속성)가 담당 —
    핸들러가 아무것도 하지 않고 즉시 반환한다. 앵커 href에 함께 붙는 &download=1은 브라우저
    폴백용(서버가 Content-Disposition: attachment로 응답 — download 속성 유실 상황도 방어). */
// IPC 상한 — 바이트가 JSON 배열로 직렬화되므로 큰 파일은 웹뷰를 얼린다. 넘으면 서버 강제
// 다운로드(&download=1)로 넘긴다: 웹뷰가 못 받으면 못 받는 대로 브라우저 경로가 받는다
// (검수 MEDIUM 2026-08-07 — "무동작"이 "앱 정지"로 바뀌는 실패를 만들지 않는다).
const DOWNLOAD_IPC_CAP = 25 * 1024 * 1024;

/** 결제 포털 열기 — 세션을 가진 이 문맥이 URL을 받아, 외부 URL만 연다.
    앱 웹뷰는 302를 못 따라가고(CSP), 링크를 시스템 브라우저로 넘기면 기기 마커 쿠키가 없어 401이
    된다(둘 다 막다른 길 — 실측 2026-08-19). 실패는 앵커 기본 동작(라우트가 원인 문구로 응답)에 맡긴다. */
export function openBillingPortal(e) {
  e.preventDefault();
  let why = '';
  fetch('/api/me/billing/portal?json=1')
    .then(async (r) => { if (r.ok) return r.json(); why = await r.text().catch(() => ''); return null; }) // 실패 응답의 원인 문구를 그대로 쓴다 — 다시 요청하면 포털을 두 번 발급한다(3차 검수 LOW)
    .then(async (j) => {
      if (!j?.url) return portalFallback(why); // 원인 문구를 보여준다
      if (isTauriApp()) await import('@tauri-apps/plugin-opener').then((m) => m.openUrl(j.url));
      else window.open(j.url, '_blank', 'noopener');
    })
    .catch(() => portalFallback(why));
}
// 앱에서는 창을 라우트로 항해시키지 않는다 — 돌아갈 길이 없는 트랩(2026-09-17 산출물 칩과 같은 모양, 2차 검수 MEDIUM-2). 원인 문구를 받아 안내로.
function portalFallback(text = '') {
  if (!isTauriApp()) { window.location.href = '/api/me/billing/portal'; return; } // 브라우저는 뒤로가기가 있다
  appNotice(text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || tr(noticeLang(), 'notice.billingOpenFail'));
}

// 앱 안내 한 줄 — 페이지 곳곳(칩·기억·설정·결제)에서 부르는 헬퍼라 훅 없이 DOM으로 띄운다. 닫기 버튼·ESC·10초 자동 닫힘.
// 언어는 사전 Provider와 같은 저장값(argo-lang) — <html lang>은 ko 고정이라 영어 사용자에게도 한국어가 떴다(2차 검수 LOW).
const noticeLang = () => { try { return localStorage.getItem('argo-lang') === 'en' ? 'en' : 'ko'; } catch { return 'ko'; } };
function appNotice(text) {
  if (typeof document === 'undefined') return;
  document.getElementById('argo-download-notice')?.remove();
  const box = document.createElement('div');
  box.id = 'argo-download-notice'; box.setAttribute('role', 'alert');
  box.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9999;max-width:min(520px,calc(100vw - 32px));display:flex;gap:12px;align-items:center;padding:10px 12px 10px 16px;border-radius:12px;background:var(--card);color:var(--fg);border:1px solid var(--border);box-shadow:var(--shadow-float);font-size:13px';
  const msg = document.createElement('span');
  msg.textContent = text;
  const close = document.createElement('button');
  close.type = 'button'; close.textContent = tr(noticeLang(), 'common.close'); close.className = 'btn sm';
  const done = () => { box.remove(); window.removeEventListener('keydown', onKey); clearTimeout(timer); };
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  close.onclick = done; window.addEventListener('keydown', onKey);
  const timer = setTimeout(done, 10_000);
  box.append(msg, close); document.body.append(box);
}
function downloadNotice(name, why, url = '') {
  const lang = noticeLang();
  let where = ''; try { where = new URL(url, location.href).searchParams.get('rel') || ''; } catch { /* 경로 없이 안내 */ } // 따를 수 있는 안내 — 파일이 이미 있는 자리(3차 검수)
  appNotice(why === 'too-large'
    ? tr(lang, 'notice.saveTooLarge', { name, where: where || name })
    : tr(lang, 'notice.saveFailed', { name, why: why ? ` (${why.slice(0, 80)})` : '' }));
}

export function artifactDownload(url, name) {
  return async (e) => {
    if (!isTauriApp()) return; // 브라우저 — <a download> 기본 동작 유지
    e.preventDefault();
    // 실패·초과 시 폴백 — **창을 파일 주소로 항해시키지 않는다**(실사고 2026-09-17: 앱 창 전체가 이미지로 바뀌고
    // 닫기·ESC·뒤로가기가 없어 앱을 종료해야만 돌아왔다). 조용한 무동작도 안 된다(검수 MEDIUM) — 닫을 수 있는 안내를 띄운다.
    const fallback = (why = '') => downloadNotice(name, why, url);
    try {
      // no-store — 브라우저 캐시의 옛 바이트를 저장하지 않는다(같은 경로를 덮어쓴 그림·문서 — IMG 1차 검수 MEDIUM, 격리 실측: 기본 fetch는 옛 759B)
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const blob = await r.blob();
      if (blob.size > DOWNLOAD_IPC_CAP) { fallback('too-large'); return; }
      const buf = new Uint8Array(await blob.arrayBuffer());
      const { invoke } = await import('@tauri-apps/api/core');
      const path = await invoke('save_download', { name, data: Array.from(buf) });
      // 저장 위치 공개 — 실패해도 저장 자체는 됐으므로 조용히 무시(구버전 바이너리 등)
      await import('@tauri-apps/plugin-opener').then((m) => m.revealItemInDir(path)).catch(() => {});
    } catch (err) {
      console.error('[argo] 산출물 저장 실패:', err?.message ?? err);
      fallback(String(err?.message ?? err));
    }
  };
}

// 픽커가 한 번 실패하면 앱 전체가 기억한다 — 실패는 기기 단위 사실(구버전 바이너리에 dialog
// 플러그인 부재 등)이라, 카드마다 한 번씩 헛클릭시킬 이유가 없다(분리 검수 LOW-3).
// 성공하면 반드시 되돌린다: 안 내리면 "픽커가 방금 멀쩡히 열렸는데 열 수 없다고 말하는" 거짓말이
// 남는다(재검수 LOW-1) — 이 플래그로 막으려던 바로 그 오류다.
// 이벤트로도 알린다 — 이미 떠 있는 카드들은 마운트 이펙트를 다시 돌지 않아 플래그만으론 안 배운다(재검수 LOW-2).
export const FOLDER_DIALOG_EVENT = 'argo:folder-dialog';
let folderDialogBroken = false;
export const isFolderDialogBroken = () => folderDialogBroken;
function setFolderDialogBroken(v) {
  if (folderDialogBroken === v) return;
  folderDialogBroken = v;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FOLDER_DIALOG_EVENT));
}

/** 네이티브 폴더 대화상자 — 경로 문자열 또는 null(사용자 취소). **실패는 throw한다.**
    취소와 실패를 부르는 쪽이 갈라야 하는 이유: 픽커가 죽은 채(구버전 바이너리엔 dialog
    플러그인이 없다 — v0.1.32 실사고) 경로 입력 폴백까지 감춰버리면 막다른 길이 된다. */
export async function openFolderDialog(title) {
  _folderDialogCount += 1;
  notifyOverlay();
  try {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const dir = await open({ directory: true, multiple: false, title });
    setFolderDialogBroken(false); // 열렸다 = 이 기기에서 픽커는 살아 있다(과거 실패 기록 무효화)
    return typeof dir === 'string' && dir ? dir : null;
  } catch (e) {
    setFolderDialogBroken(true);
    console.warn('[argo] 폴더 픽커 실패:', e?.message ?? e);
    throw e; // 부르는 쪽이 폴백을 열고 **사유를 표시**해야 한다 — 삼키면 v0.1.32 사고 재현
  } finally {
    _folderDialogCount -= 1;
    notifyOverlay();
  }
}
