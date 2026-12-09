'use client';
// 테마 — 디자인 토큰 세트 전환. <html data-theme>로 적용, localStorage argo-lang과 같은 패턴.
// 새 테마 추가: globals.css에 :root[data-theme='이름'] 토큰 블록 + 아래 THEMES 등록 + i18n 라벨.
import { createContext, useCallback, useContext, useEffect, useState } from 'react';

export const THEMES = [
  'argo', 'argo-light', 'argo-dark', 'calm', 'calm-dark', 'apple', 'apple-dark', 'glass', 'glass-dark',
  'clay', 'porcelain', 'mist', 'frost',
  'cream-pop', 'peach', 'retro', 'sketch',
  'tokyo-night', 'nord', 'everforest', 'dracula', 'monokai', 'rose-pine',
  // VS Code 임포트 (마켓플레이스 팔레트 정밀 이식)
  'codex-gh-light', 'codex-gh-dark', 'enjoyer', 'minimal-light', 'minimal-dark',
  // 중성 회색(유건 지정 2026-08-01). 'graphite'는 **시스템 자동** — argo와 같은 방식으로 다크/라이트를 따라간다.
  'graphite', 'graphite-light', 'graphite-dark',
  // 웜 뉴트럴(메신저 시안 2026-09-03 승인). 'linen'은 시스템 자동, 나머지는 고정. 메신저 앱의 기본값.
  'linen', 'linen-light', 'linen-dark',
  // 에이미 glass 룩(유건 지시 2026-12-08 「지금 Aimee 룩 + 위젯 기능을 Argo에 적용…꽃무늬 로고만 빼고 프라이머리 컬러는 옐로우 계열로」).
  // 'aimee'는 시스템 자동. 스타일은 app/aimee-look.css(Argo 앱만 불러온다 — 메신저는 globals.css만 가져가므로 이 룩이 번지지 않는다).
  'aimee', 'aimee-light', 'aimee-dark',
];
// Argo 앱 전용 테마 — 메신저 스킨 목록에서 뺀다(스타일 파일을 메신저가 불러오지 않는다).
export const ARGO_ONLY_THEMES = ['aimee', 'aimee-light', 'aimee-dark'];
// 기본값 — 그래파이트(시스템 자동). 유건 지시 2026-08-23: 기본 테마를 그래파이트로, 아르고는 선택 가능하게 유지.
// 'argo'만 data-theme 없이(:root 토큰) 렌더되므로 기본값이 바뀌어도 argo 분기는 그대로 둔다.
// 2026-12-08: 에이미 룩 적용(조건 1)으로 기본값을 'aimee'로. 그래파이트는 설정에서 고를 수 있다.
export const DEFAULT_THEME = 'aimee';
const KEY = 'argo-theme';

function apply(theme) {
  const el = document.documentElement;
  if (theme === 'argo') delete el.dataset.theme;
  else el.dataset.theme = theme;
  // 캔버스(기억 그래프)처럼 토큰을 직접 읽는 소비자에게 알림
  window.dispatchEvent(new Event('argo:theme'));
}

const ThemeCtx = createContext(null);

// 글래스 테마 투명도 — 가운데 창(main)·옆 패널(side), 0.4~1. localStorage(기기 편의). CSS는 app/aimee-look.css의 --g-main-a·--g-side-a.
export const GLASS_ALPHA_KEYS = { main: 'argo-glass-main', side: 'argo-glass-side' };
export const GLASS_ALPHA_DEFAULT = 0.82;
export function readGlassAlpha(which) {
  try { const v = Number(localStorage.getItem(GLASS_ALPHA_KEYS[which])); return v >= 0.4 && v <= 1 ? v : GLASS_ALPHA_DEFAULT; } catch { return GLASS_ALPHA_DEFAULT; }
}
export function applyGlassAlpha() {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--g-main-a', String(readGlassAlpha('main')));
  document.documentElement.style.setProperty('--g-side-a', String(readGlassAlpha('side')));
  paintGlassSkin(readGlassSkin());
}
// 글래스 스킨 — 기존 스킨(Calm·Nord…)의 바탕·카드·포인트 색을 글래스 모양에 입힌다(유건 2026-12-08). 값 {code,bg,card,primary}는 localStorage.
const GLASS_SKIN_KEY = 'argo-glass-skin';
// 스킨 색은 --gs-* 이름으로만 둔다. 실제 토큰(--bg·--card…)에 바로 쓰면 테마를 바꿔도 남아 모든 테마를 덮는다(2026-12-08 재현: 글래스 Nord → 그래파이트 → Calm이 전부 Nord 색).
// 글래스 테마에서만 app/aimee-look.css가 html[data-glass-skin]일 때 --gs-*를 토큰으로 옮긴다.
const SKIN_VARS = ['--gs-bg', '--gs-card', '--gs-primary', '--g-main-base', '--g-insight-base', '--bg', '--card', '--lime'];
export function readGlassSkin() { try { const v = JSON.parse(localStorage.getItem(GLASS_SKIN_KEY) || 'null'); return v?.code ? v : null; } catch { return null; } }
function paintGlassSkin(v) {
  const r = document.documentElement; const st = r.style;
  SKIN_VARS.forEach((k) => st.removeProperty(k)); // 옛 판이 남긴 직접 토큰도 함께 지운다
  if (!v) { delete r.dataset.glassSkin; return; }
  r.dataset.glassSkin = v.code;
  st.setProperty('--gs-bg', v.bg);
  st.setProperty('--gs-card', v.card || v.bg);
  st.setProperty('--gs-primary', v.primary || 'var(--lime)');
}
export function setGlassSkin(v) {
  try { if (v) localStorage.setItem(GLASS_SKIN_KEY, JSON.stringify(v)); else localStorage.removeItem(GLASS_SKIN_KEY); } catch { /* 이번 화면에만 */ }
  paintGlassSkin(v);
}
export function setGlassAlpha(which, v) {
  const n = Math.min(1, Math.max(0.4, Number(v)));
  try { localStorage.setItem(GLASS_ALPHA_KEYS[which], String(n)); } catch { /* 저장 실패는 이번 화면에만 적용 */ }
  document.documentElement.style.setProperty(which === 'main' ? '--g-main-a' : '--g-side-a', String(n));
}

// defaultTheme — 앱별 첫 페인트 기본값(메신저는 'linen'). 저장값이 있으면 그것이 이긴다. Argo 앱은 인자 없이 DEFAULT_THEME.
export function ThemeProvider({ children, defaultTheme = DEFAULT_THEME }) {
  const [theme, setThemeState] = useState(defaultTheme);

  useEffect(() => { applyGlassAlpha(); }, []);
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    if (THEMES.includes(saved)) { setThemeState(saved); apply(saved); } else apply(defaultTheme);
  }, [defaultTheme]);

  const setTheme = useCallback((next) => {
    if (!THEMES.includes(next)) return;
    setThemeState(next);
    apply(next);
    try { localStorage.setItem(KEY, next); } catch { /* 사파리 프라이빗 등 */ }
  }, []);

  return <ThemeCtx.Provider value={{ theme, setTheme }}>{children}</ThemeCtx.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeCtx);
  if (!ctx) throw new Error('useTheme은 ThemeProvider 안에서만');
  return ctx;
}
