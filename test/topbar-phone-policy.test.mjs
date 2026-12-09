// 폰 폭 상단바 축소 정책 핀 — #340 분리 검수 칩(실 뷰포트 ≤~500px 과적재) 후속.
// 검수 실측: 360px에서 검색 pill 26px·내부 input 0px까지 붕괴(390px에서 31px/0px) — 상단바의
// 축소 불가(flex:none·min-content) 요소가 폭을 전부 소진했다. 정책 = 정보 가치 최저 요소를
// 폰 대역에서 숨기고(시계=폰 OS 상태바에 존재, 버전 도장=설정 앱 업데이트 카드에 존재),
// 스페이서를 접어 남는 폭 전부를 검색에 준다. 업데이트 칩(기능)·작업 도크는 유지한다.
//
// 잠금 방식 — **대표 뷰포트에서 캐스케이드 최종 승자 값 평가** + 배선 핀(클래스 없으면 CSS가
// 죽은 규칙이 된다). "규칙이 존재한다" 단언은 fail-open이었다(#348 분리 검수 실증: 같은 블록
// 뒤에 min-width:0 중복, 더 좁은 후속 블록 오버라이드, 블록을 기본 규칙 앞으로 이동 — 전부
// 초록인 채 라이브에서 pill 96→26px·input 0px 결함이 부활했다). 그래서 각 속성을 소스 순서로
// 걸어 "이 뷰포트에서 마지막에 이기는 선언"을 판정한다(동일 특이도·!important 미사용 가정 —
// 이 시트의 해당 셀렉터들에서 성립). 한계(정직 표기): 소스 수준 평가라 실제 렌더 폭은 못 본다
// — 실동작은 PR 라이브 측정(격리 서버 + 뷰포트 에뮬레이션)이 담당한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// 주석 제거(줄 구조 보존) — display-zoom-layout.test.mjs와 동일 방식. 주석 속 셀렉터·클래스
// 언급이 수집·개수 단언에 잡히지 않게 한다.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^\S\n])\/\/[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '));
}

const css = stripComments(readFileSync(join(ROOT, 'app/globals.css'), 'utf8'));
const layout = stripComments(readFileSync(join(ROOT, 'app/c/[ws]/layout.jsx'), 'utf8'));
const ui = stripComments(readFileSync(join(ROOT, 'app/ui.jsx'), 'utf8'));

// @media (max-width: Npx) 블록을 중괄호 짝 맞추기로 추출 — 정규식 한 방은 중첩 규칙에서 조기 종료한다.
function mediaBlocks(src) {
  const out = [];
  for (const m of src.matchAll(/@media\s*[^{]*max-width:\s*(\d+(?:\.\d+)?)px[^{]*\{/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      i += 1;
    }
    out.push({ px: Number(m[1]), body: src.slice(m.index + m[0].length, i - 1), start: m.index, end: i });
  }
  return out;
}
// 블록 안의 "셀렉터 { 선언 }" 목록
const rulesOf = (body) => [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((r) => ({ sel: r[1].trim(), decls: r[2] }));

const BLOCKS = mediaBlocks(css);

// 뷰포트 W에서의 캐스케이드 최종 승자 값 — 기본 구간(모든 W에 적용)과 max-width:px ≥ W 블록을
// 소스 순서대로 걸어, cls를 포함한 셀렉터의 prop 선언 중 **마지막** 값을 돌려준다.
// (min-width 미디어·특이도·!important는 이 시트의 대상 셀렉터들에 없다 — 새로 들어오면 이 평가기를 넓힌다.)
function effective(cls, prop, W) {
  const segs = [];
  let cursor = 0;
  for (const b of BLOCKS) {
    if (b.start > cursor) segs.push({ applies: true, body: css.slice(cursor, b.start) });
    segs.push({ applies: W <= b.px, body: b.body });
    cursor = b.end;
  }
  segs.push({ applies: true, body: css.slice(cursor) });
  let winner;
  const propRe = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;}]+)`, 'g');
  // 정확 일치(공백 정규화) — 부분문자열 매칭은 fail-open이었다(분리 검수 실증: '.chat-cols' 조회가
  // '.chat-cols > .side-rail' 규칙에도 매칭되어, 폰 열 전환을 레일 셀렉터로 옮기는 변이가 초록).
  // 결합 셀렉터는 조회 문자열도 결합 형태 그대로 넘긴다(예: '.chat-cols > .side-rail').
  // 계약(재검수 R2): 이 평가는 "대상 셀렉터를 정확히 같은 형태로만 겨냥한다"에 기댄다 — 같은 요소를
  // 다른 형태(자손·복합, 예: '.chat-cols .crew-phone-band')로 겨냥하는 규칙을 추가하면 실캐스케이드는
  // 특이도로 갈리는데 이 게이트는 조용히 눈이 먼다. 그런 규칙이 필요해지면 평가기를 먼저 넓혀라.
  const selEq = (s) => s.replace(/\s+/g, ' ').trim() === cls;
  for (const seg of segs) {
    if (!seg.applies) continue;
    for (const r of rulesOf(seg.body)) {
      if (!r.sel.split(',').some(selEq)) continue;
      for (const d of r.decls.matchAll(propRe)) winner = d[1].trim();
    }
  }
  return winner; // 선언 없음 = undefined (초기값/상속 — 호출부에서 의미 판정)
}
const pxOf = (v) => (v == null ? null : Number((String(v).match(/(-?\d+(?:\.\d+)?)px/) ?? [])[1] ?? NaN));

const HIDE = ['.topbar-clock', '.topbar-ver', '.topbar-spacer'];
const phoneBlocks = BLOCKS.filter(
  (b) => rulesOf(b.body).some((r) => /display:\s*none/.test(r.decls) && HIDE.some((h) => r.sel.includes(h))),
);

test('폰 대역 상단바 축소 블록이 정확히 1개, 경계는 폰 구간(480~640px)', () => {
  assert.equal(phoneBlocks.length, 1,
    '상단바 요소를 숨기는 max-width 미디어 블록은 1곳이어야 한다 — 분산되면 경계 불일치로 요소별 소실 폭이 갈라진다');
  const px = phoneBlocks[0].px;
  assert.ok(px >= 480 && px <= 640,
    `경계 ${px}px — 폰 대역(480~640) 밖이다. 640 초과는 태블릿에서 시계·버전이 이유 없이 사라지고, 480 미만은 실측 붕괴 구간(≤500px)을 못 덮는다`);
});

// 대표 뷰포트: 폰 안(360 — 검수 실측 붕괴 지점) / 경계 바로 밖(px+1) — 이하 전부 캐스케이드 승자 기준.
const PHONE_W = 360;
const ABOVE_W = () => phoneBlocks[0].px + 1;

test('숨김 전수 = 시계·버전 도장·스페이서 — 360px에서 display 승자가 none, 경계 밖에선 none 아님', () => {
  for (const h of HIDE) {
    assert.equal(effective(h, 'display', PHONE_W), 'none',
      `${h}: 360px 캐스케이드 승자가 display:none이 아니다 — 고정폭 요소가 살아나면 검색 input이 다시 0px로 붕괴한다(검수 실측). 뒤쪽 규칙 오버라이드·블록 삭제 모두 여기서 잡힌다`);
    const above = effective(h, 'display', ABOVE_W());
    assert.notEqual(above, 'none',
      `${h}: 경계 밖(${ABOVE_W()}px)에서 display 승자가 none — 데스크톱·태블릿에서 요소가 사라진다(인접 행동 침범)`);
  }
});

test('검색 pill 플로어 — 360px min-width 승자 80~200px (입력 폭 보장, 과대 플로어 금지)', () => {
  const v = pxOf(effective('.search-pill', 'min-width', PHONE_W));
  assert.ok(v != null && !Number.isNaN(v),
    '360px에서 .search-pill min-width 승자(px)가 없다 — 긴 크루 이름(제목은 사용자 지정)이 검색을 0px까지 민다');
  assert.ok(v >= 80 && v <= 200,
    `pill 플로어 승자 ${v}px — 80 미만이면 input 사용 불가(#348 검수 실증: 뒤 규칙 min-width:0 주입 시 pill 96→26px 부활), 200 초과면 320~360px 기기에서 플로어 합이 뷰포트를 넘어 가로 스크롤이 재발한다`);
});

test('플로어는 경계 밖에서도 같은 값(96px) — 과대 플로어만 금지(#383 3R 재기준)', () => {
  // 종전 단언은 "경계 밖 <80px(무선언·0 허용)"이었다 — 근거는 #340(데스크톱 플로어가 좁은 유효
  // 뷰포트 가로 넘침을 재발). #383 3R부터 그 넘침은 상단바 접기 기구(fitBar 측정형)가 흡수하고,
  // 반대로 base 0은 접기 트리거를 침묵시켜 입력 0px 붕괴를 만들었다(HIGH-1 순환 — 실측: 유효
  // 990~950 대역, 앱 최소 창폭 960 포함). 그래서 base 플로어를 허용하되 폰 대역과 같은 값으로
  // 고정한다 — 두 대역의 값이 갈라지면 한쪽만 갱신되는 드리프트가 된다.
  const above = pxOf(effective('.search-pill', 'min-width', ABOVE_W()));
  const phone = pxOf(effective('.search-pill', 'min-width', PHONE_W));
  assert.equal(above, phone, `경계 안팎 플로어 불일치(${phone} vs ${above}) — 같은 값이어야 드리프트가 없다`);
  assert.ok(above >= 80 && above <= 200,
    `경계 밖 플로어 ${above}px — 80 미만이면 입력 붕괴 재발, 200 초과면 과대 플로어로 좁은 기기 가로 스크롤`);
});

test('제목 말줄임 — 360px에서 nowrap·hidden·ellipsis·플로어(24~96px) 승자', () => {
  assert.equal(effective('.topbar-title', 'white-space', PHONE_W), 'nowrap',
    '제목 nowrap 승자가 아니다 — 사용자 지정 크루 이름이 상단바를 여러 줄로 감는다');
  assert.equal(effective('.topbar-title', 'overflow', PHONE_W), 'hidden');
  assert.equal(effective('.topbar-title', 'text-overflow', PHONE_W), 'ellipsis');
  const v = pxOf(effective('.topbar-title', 'min-width', PHONE_W));
  assert.ok(v != null && v >= 24 && v <= 96,
    `제목 min-width 승자 ${v}px — 명시 플로어가 없으면 nowrap의 auto 플로어(문자열 전체 폭)가 남아 말줄임이 성립하지 않고, 96 초과면 pill 플로어와 합쳐 좁은 기기에서 넘친다`);
});

test('상단바 패딩 — 360px 승자는 폰 블록 값(14px 계열), 경계 밖 승자는 기본 22px', () => {
  // #348 검수 실증(fail-open M4·M7): 블록을 기본 규칙 앞으로 옮기거나 패딩 선언을 지워도
  // "존재" 단언은 초록이었다 — 승자 값 판정이라야 순서·삭제 변이가 red가 된다.
  assert.match(String(effective('.topbar', 'padding', PHONE_W)), /\b14px\b/,
    '360px 패딩 승자가 폰 값이 아니다 — 블록이 기본 규칙보다 앞이거나 선언이 빠졌다');
  assert.match(String(effective('.topbar', 'padding', ABOVE_W())), /\b22px\b/,
    '경계 밖 패딩 승자가 기본(22px)이 아니다 — 데스크톱 상단바 여백이 변했다');
});

/* ── 배선 핀 — 클래스가 JSX에 실제로 달려 있어야 CSS가 산다 ───────────────── */

test('스페이서 배선 — 표현식 전체 앵커(클래스+flex:1 동시)', () => {
  assert.match(layout, /<div className="topbar-spacer" style=\{\{ flex: 1 \}\} \/>/,
    '스페이서 div에 topbar-spacer가 없으면 폰 블록의 숨김이 죽은 규칙이 되고, 검색이 남는 폭의 절반(스페이서 몫)을 잃는다');
});

test('버전 도장 배선 — 정보성 칩에만 topbar-ver, 기능성 업데이트 칩엔 금지', () => {
  assert.match(layout, /className="chip mono topbar-ver" title=\{t\('topbar\.version'\)\}/,
    '정보성 버전 칩(topbar.version 툴팁이 달린 span)에 topbar-ver가 없다 — 폰에서 안 숨는다');
  const n = (layout.match(/topbar-ver/g) ?? []).length;
  assert.equal(n, 1,
    `layout.jsx의 topbar-ver는 정확히 1곳(정보성 도장)이어야 한다 — ${n}곳: 업데이트 칩(설치 버튼·릴리스 링크)에 붙으면 폰에서 기능이 숨는다`);
});

test('시계 배선 — Clock이 .topbar-clock을 출력하고 상단바에 실제로 얹혀 있다', () => {
  assert.match(ui, /className="topbar-clock"/);
  assert.match(layout, /<Clock \/>/);
});

/* ── 좁은 셸(≤900px) — 크루 컨트롤: topbar 슬롯 → 채팅 위 인라인 밴드 ──────────
   #348 분리 검수 확정 별건 2·3: 슬롯 자식(세션 pill·버튼들)이 전부 flex:none이라 좁은 상단바에서
   검색·도크 위로 흘러넘친다(실측 360px: 검색 input 5지점 전부 "새 대화" 버튼 히트 / 561px에서도
   306px 초과). 경계는 셸 스택(≤900px) 재사용 — 붕괴 대역이 ~650px까지 이어져 560으로는 못 덮는다.
   평가는 위와 같은 캐스케이드 승자 방식 — 동특이도 가정은 "경쟁하는 선언 쌍이 전부 동일 셀렉터끼리"
   라서 성립한다(ID·자손 결합 셀렉터도 자기 자신과만 경쟁하므로 소스 순서 = 실제 캐스케이드). */

const crew = stripComments(readFileSync(join(ROOT, 'app/c/[ws]/crew/[slug]/page.jsx'), 'utf8'));
const compete = stripComments(readFileSync(join(ROOT, 'app/c/[ws]/compete/page.jsx'), 'utf8'));
const room = stripComments(readFileSync(join(ROOT, 'app/c/[ws]/room/page.jsx'), 'utf8'));

test('슬롯·밴드 전환 — 360·900px에서 슬롯 none·밴드 flex 승자, 901px에서 역전', () => {
  for (const W of [360, 900]) {
    assert.equal(effective('#argo-topbar-slot', 'display', W), 'none',
      `${W}px에서 슬롯 display 승자가 none이 아니다 — 축소 불가 컨트롤이 검색·도크를 다시 덮는다(실측: input 5지점 "새 대화" 히트)`);
    assert.equal(effective('.crew-phone-band', 'display', W), 'flex',
      `${W}px에서 밴드 display 승자가 flex가 아니다 — 슬롯을 숨긴 채 밴드가 안 뜨면 세션 상태·카드·새 대화가 화면에서 사라진다`);
  }
  assert.equal(effective('#argo-topbar-slot', 'display', 901), 'flex',
    '901px에서 슬롯 display 승자가 flex가 아니다 — 넓은 화면의 topbar 상주(스티키 밴드 대체) 결정이 무너진다');
  assert.equal(effective('.crew-phone-band', 'display', 901), 'none',
    '901px에서 밴드 display 승자가 none이 아니다 — 슬롯과 밴드가 이중 노출된다');
});

test('슬롯 배선 — layout의 슬롯 div에 인라인 display가 없어야 CSS 숨김이 산다', () => {
  assert.match(layout, /<div id="argo-topbar-slot" \/>/,
    '슬롯 div가 무스타일 형태가 아니다 — 인라인 display:flex가 돌아오면 ≤900px 숨김 규칙이 인라인에 져서 죽은 규칙이 된다');
});

test('밴드 배선 — 주 화면에만 crew-phone-band(임베드 패널은 밴드를 그리지 않는다 — 역할은 패널 헤더로)', () => {
  assert.match(crew, /\{!embedded && \(\s*\n\s*<div className="crew-phone-band"/,
    '크루 페이지 밴드가 주 화면 전용 crew-phone-band가 아니다 — ≤900px에서 컨트롤 수용처가 사라지거나 임베드 패널에 뱃지가 되살아난다');
});

/* ── 폰 폭(≤560px) — 크루 채팅·경쟁 시안 본문: 레일 스택 ──────────────────
   #348 분리 검수 확정 별건 1: 레일 216px 열이 남으면 본문 트랙이 98px로 붕괴하고(실측 360px),
   본문 내부 무템플릿 열은 자식 min-content(212px 실측)로 부풀어 문서 가로 넘침 100px을 만들었다. */

test('본문 그리드 — 360px에서 열 승자 minmax(0, 1fr)(레일 스택), 901px에서 양보 클램프 2열', () => {
  assert.equal(effective('.chat-cols', 'grid-template-columns', 360), 'minmax(0, 1fr)',
    '360px에서 .chat-cols 열 승자가 단일 minmax(0, 1fr)가 아니다 — 레일이 216px 열로 남아 본문이 98px로 붕괴한다(실측)');
  // 양보 클램프 min(216px, 100% - 244px): 배율 2의 좁은 유효 폭에서 고정 216px 레일이 본문 열을
  // 60 CSS px까지 압살하던 것을 방지(#365 — 세 페이지 공통 편입). 244 = 본문 열 바닥 226(카드
  // 최소 가독 180 + 패딩 36 + 테두리 2 + 스크롤바 8) + gap 18. 컨테이너 ≥460은 216 고정과 동일.
  assert.equal(effective('.chat-cols', 'grid-template-columns', 901), 'min(216px, 100% - 244px) minmax(0, 1fr)',
    '901px에서 .chat-cols 열 승자가 양보 클램프 2열이 아니다 — 고정 216px로 롤백되면 배율 2에서 본문이 60px로 압살된다');
});

test('레일 — 360px에서 position 승자 static + 자체 스크롤 상한(vh는 /var(--z) 보정), 901px에서 sticky·무폭', () => {
  const RAIL = '.chat-cols > .side-rail'; // 정확 일치 평가라 결합 셀렉터 그대로 조회
  assert.equal(effective(RAIL, 'position', 360), 'static',
    '360px에서 레일 position 승자가 static이 아니다 — sticky 레일이 스택 흐름을 깬다');
  assert.equal(effective(RAIL, 'position', 901), 'sticky',
    '901px에서 레일 position 승자가 sticky가 아니다 — 데스크톱에서 레일이 스크롤을 따라오지 않는다');
  assert.match(String(effective(RAIL, 'max-height', 360)), /vh\s*\/\s*var\(--z/,
    '360px 레일 max-height 승자가 배율 보정(vh / var(--z)) 꼴이 아니다 — 세션이 많으면 레일이 본문을 밀어낸다(display-zoom 게이트와 한 세트)');
  assert.equal(effective(RAIL, 'overflow-y', 360), 'auto',
    '360px 레일 overflow-y 승자가 auto가 아니다 — 상한을 걸어도 내용이 밖으로 넘친다');
  // 레일 폭은 트랙이 정한다(기본 stretch) — CSS width 선언이 있으면 트랙 양보(min(216px,…)) 시
  // 아이템이 트랙을 넘어 본문 위로 얹힌다(#365 검수 MEDIUM-3 실증). 밴드 안(360px)의 width:auto는
  // 문제없으나 데스크톱(901px)에 width가 있으면 양보가 무효화된다.
  assert.equal(effective(RAIL, 'width', 901), undefined,
    '901px 레일에 CSS width 선언이 있다 — 트랙 양보 클램프(min(216px, 100% - 244px))를 무효화해 배율 2에서 본문 압살이 부활한다');
});

test('밴드 줄바꿈 — 360px flex-wrap 승자 wrap (라벨 합이 가용폭과 정확히 일치, 여유 0)', () => {
  // 분리 검수 모사 측정: 밴드 가용폭 332px(=360 − .content 좌우 14)에서 ko 라벨 합 332px·en 332px —
  // 여유가 0이라 라벨이 한 글자만 길어져도 nowrap이면 넘친다. wrap이 실제 하중을 받는 안전판이다.
  assert.equal(effective('.crew-phone-band', 'flex-wrap', 360), 'wrap',
    '360px 밴드 flex-wrap 승자가 wrap이 아니다 — 긴 역할·영어 라벨에서 밴드가 가로로 넘친다');
});

test('본문 그리드 배선 — 크루(조건)·경쟁·회의실(고정)에 chat-cols, 레일 인라인엔 position 없음', () => {
  // 여는 태그 전체 앵커 — "클래스 존재"만 보면 클래스+인라인 병기 변이에 초록(#361 검수 V1b 실증:
  // 인라인은 스타일시트를 무조건 이기므로 ≤560 규칙이 죽고 정본 갈라짐이 부활). 크루는 embedded
  // 조건 스타일이 필수라 무스타일 형태가 불가 — 대신 비임베드 갈래가 undefined(인라인 없음)임을 잠근다.
  assert.match(crew, /className=\{embedded \? undefined : 'chat-cols'\} style=\{embedded\s*\n\s*\? \{[^\n]*\}\s*\n\s*: undefined\}>/,
    '크루 주 화면 그리드가 "chat-cols + 비임베드 인라인 없음(undefined 갈래)" 형태가 아니다 — 인라인 기하가 돌아오면 폰 규칙이 인라인에 져서 죽는다');
  assert.match(compete, /<div className="chat-cols">/,
    '경쟁 시안 그리드가 무스타일 chat-cols 여는 태그가 아니다 — 인라인 병기는 ≤560 규칙을 죽인다(같은 넘침 실측 360px에서 100px)');
  assert.match(room, /<div className="chat-cols">/,
    '회의실 그리드가 무스타일 chat-cols 여는 태그가 아니다 — 인라인 병기는 정본 갈라짐(이 편입의 목적 자체)을 부활시킨다');
  for (const [name, src] of [['crew', crew], ['compete', compete], ['room', room]]) {
    // tabIndex={-1}(aimee 테마: 접힌 세션 레일을 눌러 :focus-within으로 펼친다, app/aimee-look.css)은 기하와 무관 — 인라인 style 객체가 무position 형태인지만 본다
    assert.match(src, /className="side-rail"(?: tabIndex=\{-1\})? style=\{\{ display: 'grid', gridTemplateColumns: 'minmax\(0, 1fr\)', gap: 4 \}\}/,
      `${name} 레일 인라인이 무position 형태가 아니다 — 인라인 sticky·width가 돌아오면 폰 스택 규칙이 인라인에 진다`);
  }
});

test('본문 내부 열 잠금 — 크루·경쟁 채팅 컬럼의 무템플릿 암묵 열 봉인(minmax + auto 1fr auto)', () => {
  assert.match(crew, /className="chat-body"\s+style=\{\{ width: '100%', display: 'grid', gridTemplateColumns: 'minmax\(0, 1fr\)', gridTemplateRows: 'auto 1fr auto'/,
    '크루 채팅 컬럼 열 잠금이 없다 — 컴포저 min-content(실측 212px)가 암묵 열을 부풀려 360px에서 문서 가로 넘침 100px이 재발한다');
  assert.equal(effective('.chat-body', 'height', 901), '100%', '넓은 화면의 본문 높이는 CSS로 이관한 100%를 유지한다');
  assert.match(compete, /gridTemplateColumns: 'minmax\(0, 1fr\)', gridTemplateRows: 'auto 1fr auto', gap: 12/,
    '경쟁 본문 컬럼 열 잠금이 없다 — 같은 계열 넘침(실측 100px)이 재발한다');
});

test('크루 채팅 컬럼 배치 불변식 — 밴드1·스레드2·컴포저3 명시 gridRow(자동배치 금지)', () => {
  // display:none 아이템은 행이 접히는 게 아니라 그리드 배치에서 빠진다 — 자동배치에 맡기면 밴드가
  // 숨는 주 화면(>900px)에서 스레드·컴포저가 1·2행으로 당겨져 컴포저가 1fr을 먹고 상단으로 떠오른다
  // (분리 검수 실측: 빈 대화 입력바 top 264 vs 정상 798). 행 템플릿 핀만으로는 이 결함이 초록이었다.
  assert.match(crew, /<div className="crew-phone-band"\s*\n\s*style=\{\{ gridRow: 1,/,
    '밴드에 gridRow: 1이 없다 — 자동배치로 되돌아가면 데스크톱 컴포저 상단 부양이 재발한다');
  // 클래스는 「아래로」 단추 자리(has-down, 유건 2026-12-08)를 위해 템플릿 — 행 번호 잠금은 그대로
  assert.match(crew, /className=\{`thread\$\{showDown \? ' has-down' : ''\}`\} ref=\{threadRef\} style=\{\{ gridRow: 2,/,
    '스레드에 gridRow: 2가 없다');
  // 자리별 표현식 앵커 — 개수 단언(=== 2)은 "이전형" 변이에 초록이었다(재검수 MR5 실증:
  // 카드에서 떼어 스레드 레인으로 옮겨도 개수 2 유지 → 그 분기에서 부양 부활 가능).
  assert.match(crew, /className="card card-float" style=\{\{ gridRow: 3, width: '100%', maxWidth: LANE, margin: '12px auto 0'/,
    '읽기 전용 카드(viewing)에 gridRow: 3이 없다 — 아카이브 열람 분기에서 카드가 자동배치로 떠오른다');
  assert.match(crew, /<div style=\{\{ gridRow: 3, width: '100%', maxWidth: LANE, margin: '0 auto', paddingTop: 12/,
    '컴포저 스택에 gridRow: 3이 없다 — 주 분기에서 컴포저 상단 부양이 재발한다(재검수 실측: auto 복귀 시 rows 96px/704px/0px·top 82)');
});

// T6 발견(2026-10-05): 390×844에서 에이전트 대화 입력창이 첫 화면 아래(top 859)에 있었다 — 0.1.95도 같음.
// 원인: 좁은 본문(data-narrow-content, 폰 전부)에서 .chat-cols를 height:auto로 풀고 본문만 화면 높이(100vh−100)로 고정해,
// 레일(최대 26vh)+간격만큼 입력창(본문 맨 아래)이 화면 밖으로 밀렸다.
// 잠그는 행동: 캐스케이드 승자 값으로 좁은 본문의 세로 배치를 계산해, 레일이 상한까지 자라도 본문 바닥(입력창 바닥)이
// 뷰포트 안이고 본문 몫이 입력창(96)+밴드가 들어갈 만큼 남는지. 실제 렌더 값은 격리 서버 측정 캡처(t6-fixes)가 확인한다.
const NARROW = '.content[data-narrow-content] > .chat-cols';
const calcPx = (v, { H, z }) => {
  if (v == null) return null;
  const expr = String(v).trim().replace(/^calc\((.*)\)$/, '$1')
    .replace(/var\(--z,\s*1\)/g, String(z)).replace(/(\d+(?:\.\d+)?)vh/g, (_, n) => String((Number(n) * H) / 100)).replace(/px/g, '');
  if (!/^[\d\s.+\-*/()]+$/.test(expr)) return null;
  return Function(`return (${expr})`)();
};
function narrowChatFit(W, H, z = 1) {
  const pick = (sel, base, prop) => effective(sel, prop, W) ?? effective(base, prop, W); // 결합 셀렉터가 특이도로 이긴다
  const colsH = pick(NARROW, '.chat-cols', 'height');
  const bodyH = pick(`${NARROW} > .chat-body`, '.chat-body', 'height');
  const rows = pick(NARROW, '.chat-cols', 'grid-template-rows');
  const rail = calcPx(effective(`${NARROW} > .side-rail`, 'max-height', W), { H, z });
  const gap = pxOf(effective('.chat-cols', 'gap', W));
  const top = pxOf(effective('.topbar', 'height', W)) + pxOf(String(effective('.content', 'padding', W)).split(/\s+/)[0]);
  let bodyTop; let bodyBottom;
  if (colsH === 'auto') { // 그리드가 내용만큼 — 레일 아래에 본문 고정 높이
    bodyTop = top + rail + gap; bodyBottom = bodyTop + calcPx(bodyH, { H, z });
  } else if (bodyH === '100%' && /^auto\s+minmax\(0,\s*1fr\)$/.test(rows)) { // 고정 높이 그리드의 나머지 행을 채운다
    bodyTop = top + rail + gap; bodyBottom = top + calcPx(colsH, { H, z });
  } else {
    bodyTop = top + rail + gap; bodyBottom = bodyTop + calcPx(bodyH, { H, z });
  }
  return { bodyBottom: bodyBottom * z, bodyShare: (bodyBottom - bodyTop) * z, colsH, bodyH, rail };
}

test('좁은 본문 — 레일이 상한까지 자라도 입력창(본문 바닥)이 첫 화면 안, 본문 몫은 입력창+밴드 이상', () => {
  for (const [W, H] of [[360, 640], [375, 667], [390, 844], [430, 932]]) {
    for (const z of [1, 1.25]) {
      const fit = narrowChatFit(W, H, z);
      assert.ok(Number.isFinite(fit.bodyBottom), `${W}×${H}·배율 ${z}: 세로 배치를 계산하지 못했다 ${JSON.stringify(fit)}`);
      assert.ok(fit.bodyBottom <= H + 1e-6,
        `${W}×${H}·배율 ${z}: 입력창 바닥 ${fit.bodyBottom.toFixed(0)}px > 뷰포트 ${H}px — 첫 화면에서 입력창이 안 보인다(그리드 auto + 본문 화면 높이 고정이 되돌아왔다) ${JSON.stringify(fit)}`);
      assert.ok(fit.bodyShare >= 200 * z,
        `${W}×${H}·배율 ${z}: 본문 몫 ${fit.bodyShare.toFixed(0)}px — 밴드·입력창(96)을 빼면 대화가 거의 안 보인다(레일 상한을 키웠는지 확인)`);
    }
  }
});
