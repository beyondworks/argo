// 설정·크루 카드 가로 탭 — 순수 판정(resolveTab) + 소스 구간 불변식(카드마다 정확히 한 탭, 딥링크 → 탭, 다단 배치, i18n).
// JSX 배선은 구간 불변식으로만 잠긴다(argo-graph-empty-sky 교훈) — 여기서는 "탭 pane 안에 정확히 한 번"을 센다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveTab } from '../app/tabs-state.mjs';

const load = (p) => readFile(new URL(p, import.meta.url), 'utf8');

test('resolveTab — ?tab= > 저장값 > 기본, 목록 밖 값은 조용히 다음 후보로', () => {
  const ids = ['general', 'ai', 'danger'];
  assert.equal(resolveTab({ query: 'ai', stored: 'danger', ids, fallback: 'general' }), 'ai');
  assert.equal(resolveTab({ query: null, stored: 'danger', ids, fallback: 'general' }), 'danger');
  assert.equal(resolveTab({ query: 'nope', stored: 'zzz', ids, fallback: 'general' }), 'general', '둘 다 목록 밖 → 기본');
  assert.equal(resolveTab({ query: undefined, stored: null, ids, fallback: 'gone' }), 'general', '기본조차 목록 밖 → 첫 탭');
  assert.equal(resolveTab({ query: 42, stored: {}, ids, fallback: 'general' }), 'general', '문자열 아닌 값 무시');
});

/** pane 별 본문 추출 — `data-tab-pane="<id>"` 컨테이너 시작부터 다음 pane(또는 끝)까지 */
function panes(src, ids) {
  const out = {};
  for (const id of ids) {
    const re = new RegExp(`data-tab-pane="${id}"`, 'g');
    const m = [...src.matchAll(re)];
    assert.equal(m.length, 1, `pane ${id}는 정확히 한 번`);
    const start = m[0].index;
    const rest = src.slice(start + 1);
    const next = rest.search(/data-tab-pane="/);
    out[id] = next === -1 ? src.slice(start) : src.slice(start, start + 1 + next);
  }
  return out;
}

test('설정 — 카드 20개가 정확히 한 탭에만, 순서는 작은 카드 → 전폭(.wide)', async () => {
  const src = await load('../app/c/[ws]/settings/page.jsx');
  const ids = ['general', 'ai', 'connections', 'connectors', 'secrets', 'devices', 'danger']; // 커넥터·비밀 값 탭(유건 2026-12-09 「설정에 '비밀 값', '커넥터' 추가하고 Aimee랑 똑같이」)
  assert.match(src, /const SETTINGS_TABS = \['general', 'ai', 'connections', 'connectors', 'secrets', 'devices', 'danger'\];/);
  // 주소에 탭이 없으면 늘 일반부터(유건 2026-12-09) — 마지막 탭 기억 대신 'general'. 딥링크(?tab=·?ai=)는 그대로
  assert.match(src, /useRememberedTab\('argo-settings-tab', SETTINGS_TABS, 'general', wantTab \|\| 'general'\)/, '딥링크 또는 일반');
  assert.match(src, /const wantTab = sp\.get\('ai'\) \? 'ai' : sp\.get\('tab'\);/, '?ai= 딥링크는 AI 탭, ?tab=은 그 탭');
  // 스크롤 딥링크는 탭 활성화로 대체했다. 남은 하나는 #해시(사이드바 「휴지통」 → ?tab=devices#trash)로 지정한 카드로만 내려가는 것 — 탭을 먼저 바꾼 뒤(유건 2026-12-09)
  assert.equal((src.match(/scrollIntoView/g) ?? []).length, 1, '스크롤 딥링크는 해시 지정 카드 하나뿐');
  assert.match(src, /window\.location\.hash\.slice\(1\)[\s\S]{0,200}document\.getElementById\(id\)[\s\S]{0,60}scrollIntoView/, '해시로 지정한 카드로만 내려간다');
  const p = panes(src, ids);
  const cards = {
    general: ["onSubmit={saveName}", "t('settings.spec')", '<LanguageCard />', '<CrewLanguageCard', '<ZoomCard />', '<FullAutoCard', '<ThemeCard />', '<LocalAssetImport'],
    ai: ['<AiConnectionCard'],
    connections: ['<NotifyChannelsCard', 'kind="telegram"', 'kind="slack"', '<MsgrCard'], // MsgrCard = 팀 메신저 조직 파견(브리지 합류 2026-09-06), NotifyChannelsCard = 알림 받을 메신저 체크박스(유건 결정 2026-09-15)
    connectors: ['<ConnectorsCard', '<BrowsersCard'], // 브라우저 = ego lite·Aside(2026-12-09)
    secrets: ['<SecretsCard'],
    devices: ['<DevicesCard', '<UpdateCard />', '<SystemPermissionsCard />', '<TerminalCommandCard />', '<ExportCard', '<TrashCard', '<WorkRootsCard', '<SyncCard', '<E2eeCard />', '<ImportCard'],
    danger: ["t('settings.archive.title')", '<ArchivedCompaniesCard'], // 보관한 회사 되돌리기(F14, 2026-10-05)
  };
  for (const [id, list] of Object.entries(cards)) {
    for (const c of list) {
      const inPane = ids.filter((k) => p[k].includes(c));
      assert.deepEqual(inPane, [id], `${c} → ${id} 탭에만`);
    }
  }
  assert.equal(Object.values(cards).flat().length, 28, '카드 목록 점검용 상수(20 카드 + 회사 정보·제원·보관 = 24 항목, 풀 오토 모드 카드 2026-09-26 추가, 터미널 명령 argo 카드 2026-10-01 추가)');
  // 행 묶음: 변동이 큰 카드(연결·커넥터·외부 폴더·동기화·E2EE·가져오기·테마·AI)는 혼자 한 행 — 이웃을 늘리지 않는다
  const rows = src.split('<div className="cardrow">').slice(1).map((chunk) => chunk.slice(0, chunk.indexOf('\n      </div>\n') === -1 ? undefined : chunk.indexOf('\n      </div>\n')));
  // form도 className="card"로 센다. 메신저 일시 중단 삼항(`pv.msgrCard === 'waitlist' ? <MsgrWaitlistCard /> : <MsgrCard …>`)은 한 번에 하나만 그리므로 출시 알림 카드는 세지 않는다(0.1.113)
  const cardCount = (chunk) => (chunk.replace(/\? <MsgrV2Card[^>]*\/> :/, '?:').replace(/\? <MsgrWaitlistCard[^>]*\/> :/, '?:').match(/<[A-Z][A-Za-z0-9]+Card\b|<ConnectionCard\b|className="card"/g) ?? []).length;
  for (const solo of ['<NotifyChannelsCard', 'kind="telegram"', 'kind="slack"', '<MsgrCard', '<ConnectorsCard', '<WorkRootsCard', '<SyncCard', '<E2eeCard />', '<ImportCard', '<SecretsCard', '<BrowsersCard', '<FullAutoCard', '<ThemeCard />', '<AiConnectionCard', '<TerminalCommandCard />']) {
    const row = rows.find((r) => r.includes(solo)); assert.ok(row, `${solo}는 row 안`);
    assert.equal(cardCount(row), 1, `${solo} 행에는 카드 하나`);
  }
  // 짝지은 행: 회사 정보+제원(2), 언어·크루 언어·배율(3), 기기·업데이트·권한(3), 내보내기·보관함(2)
  assert.equal(cardCount(rows.find((r) => r.includes('onSubmit={saveName}'))), 1, '회사 정보 한 행 — 제원 카드는 뺐다(유건 2026-12-08 「제원 빼」)');
  assert.equal(cardCount(rows.find((r) => r.includes('<LanguageCard />'))), 2, '언어(화면 언어 + 에이전트 응답 언어를 한 카드로 합침, 유건 2026-12-08 「언어카드 하나에 에이전트 응답 언어까지 합쳐」)·배율 한 행');
  assert.equal(cardCount(rows.find((r) => r.includes('<DevicesCard'))), 3, '기기·업데이트·권한 한 행');
  assert.equal(cardCount(rows.find((r) => r.includes('<ExportCard'))), 2, '내보내기·보관함 한 행');
  assert.match(src, /<Tabs label=\{t\('settings\.tab\.label'\)\} value=\{tab\} onChange=\{setTab\} className="settings-tabs"/, '공용 Tabs 배선');
  // pane 게이트: `{tab === 'x' && (` 바로 뒤에 같은 id의 pane — 조건과 pane을 묶어 잠근다(검수 변이: 조건 id 바꿈·false && 앞세움이 초록이었다)
  for (const id of ids) assert.match(src, new RegExp(`\\{tab === '${id}' && \\(\\n\\s*<div className="cardcols" data-tab-pane="${id}">`), `${id} 게이트 = pane`);
  assert.equal((src.match(/\{tab === '/g) ?? []).length, 7, '탭 조건은 정확히 7개(false && 같은 앞세움 없음)');
  assert.equal((src.match(/<div className="cardcols" data-tab-pane="/g) ?? []).length, 7, '탭 본문 7개 전부 행 묶음(.cardcols > .cardrow)');
  assert.equal((src.match(/<div className="cardrow">/g) ?? []).length, 23, '행 수: 커넥터 2(커넥터·브라우저)·비밀 값 1(2026-12-09), 일반 5(회사정보·언어묶음·풀오토·테마·가져오기)·AI 2(기본 러너·모델 2026-12-08 「설정쪽에서 기본 러너와 모델 선택해놓는 기능」)·연결 4(알림 받을 메신저·텔레그램·슬랙·메신저)·기기 7(터미널 명령 argo 한 행 추가)·위험 2(보관한 회사 되돌리기 2026-10-05)');
  assert.doesNotMatch(src, /gridColumn: '1 \/ -1'/, '카드 안 전폭 인라인 잔재 없음(행이 폭을 정한다)');
  assert.doesNotMatch(src, /function Section\(/, '옛 Section 래퍼 제거');
});

test('크루 카드 — 구간 11개가 탭 4개에 정확히 한 번(하트비트 탭은 2026-10-13 능동 비서와 함께 지움), 모달 고정 높이 + 푸터 고정', async () => {
  const src = await load('../app/c/[ws]/crew/[slug]/page.jsx');
  const ids = ['overview', 'ability', 'style', 'link'];
  assert.match(src, /const CARD_TABS = \['overview', 'ability', 'style', 'link'\];/);
  assert.doesNotMatch(src, /AssistantSection|tab === 'assistant'/, '하트비트(옛 비서) 탭 없음');
  assert.match(src, /useRememberedTab\('argo-card-tab', CARD_TABS, 'overview'\)/);
  for (const id of ids) assert.match(src, new RegExp(`\\{tab === '${id}' && \\(<div data-tab-pane="${id}"`), `${id} 게이트 = pane`);
  assert.equal((src.match(/\{tab === '/g) ?? []).length, 4, '탭 조건은 정확히 4개');
  assert.match(src, /t\('chat\.card\.saveRaw'\)/, '푸터 저장 버튼은 원문 저장임을 라벨로 명시');
  const p = panes(src, ids);
  const sections = {
    overview: ["t('chat.recentWork')", "t('chat.card.engine')", '<StatsBlock'],
    ability: ["t('chat.card.scopeSkills')", "t('chat.card.scopeMcp')", "t('chat.card.mcpCliWarn')"],
    style: ["t('chat.card.rules')", "t('chat.boss.title')"],
    link: ["t('chat.tg.title')", "t('settings.conn.pairCodeLabel')", "t('chat.card.raw')"],
  };
  for (const [id, list] of Object.entries(sections)) for (const c of list) assert.deepEqual(ids.filter((k) => p[k].includes(c)), [id], `${c} → ${id}`);
  assert.match(src, /className="card card-float fade-up crew-card-modal" style=\{\{ width: 'min\(680px, 100%\)', height: 'calc\(86vh \/ var\(--z, 1\)\)'/, '모달 높이 고정(maxHeight 아님)');
  // 푸터(저장·편집·해고)는 스크롤 본문 밖 — 마지막 pane 닫힘 뒤에 온다
  const footer = src.indexOf("{t('chat.editInfo')}");
  const lastPaneClose = src.lastIndexOf('</div>)}', footer);
  assert.ok(lastPaneClose !== -1 && lastPaneClose < footer, '푸터는 pane 밖');
  assert.match(src, /overflowY: 'auto' \}\}>\n\s*\{tab === 'overview'/, '본문 스크롤 컨테이너 안에 pane');
  assert.match(src, /\{ id: 'ability', label: t\('chat\.card\.tab\.ability'\), count: profile\.skills\.length \+ profile\.mcp\.length \|\| undefined \}/, '스킬 탭 개수(옛 능력, 유건 2026-12-09 이름 변경)');
  assert.match(src, /<div className="crew-card-main">\n\s*<Tabs label=\{t\('chat\.card\.tab\.label'\)\}/, '구획 메뉴는 본문 왼쪽(유건 2026-12-09 「팝업 좌측에 메뉴 정렬 방식으로 개선」)');
});

test('공용 Tabs — ui.jsx 정의·크루 서랍과 같은 룩의 CSS·다단 배치·i18n ko/en', async () => {
  const ui = await load('../app/ui.jsx');
  assert.match(ui, /export function Tabs\(\{ tabs, value, onChange, label, className = '' \}\)/);
  // 하이드레이션: 초기값은 쿼리/기본만(localStorage 미접근), 저장값은 useEffect에서 — 서버 HTML과 첫 클라 렌더가 같다
  assert.match(ui, /useState\(\(\) => resolveTab\(\{ query: queryTab, stored: null, ids, fallback \}\)\)/, '초기 렌더는 저장값을 읽지 않는다');
  assert.match(ui, /useEffect\(\(\) => \{\n\s*if \(queryTab && ids\.includes\(queryTab\)\) \{ setTabState\(queryTab\); return; \}[^\n]*\n\s*let stored = null;\n\s*try \{ stored = localStorage\.getItem\(key\); \}/, '저장값은 마운트 뒤, 딥링크 우선');
  assert.match(ui, /role="tablist"/); assert.match(ui, /role="tab" className="tab" aria-selected=\{value === tb\.id\} data-tone=\{tb\.tone \|\| undefined\}/);
  assert.match(ui, /export function useRememberedTab\(key, ids, fallback, queryTab\)/);
  assert.match(ui, /try \{ localStorage\.setItem\(key, id\); \} catch/, '저장 실패 무시');
  const css = await load('../app/globals.css');
  assert.match(css, /\.tabbar \{[^}]*overflow-x: auto;[^}]*\}/, '좁은 폭 가로 스크롤');
  assert.match(css, /\.tabbar \.tab\[aria-selected="true"\] \{ background: var\(--card-2\); color: var\(--fg\); \}/, '활성 탭 룩 = 크루 서랍 탭');
  assert.match(css, /\.crew-tab\.active \{ background: var\(--card-2\); color: var\(--fg\); \}/, '크루 서랍 탭 룩 유지(동일 값)');
  assert.match(css, /\.tabbar \.tab\[data-tone="danger"\]\[aria-selected="true"\] \{ color: var\(--danger\); \}/);
  // 행 묶음 배치 — 행 안 stretch로 바닥 정렬, 폭이 좁으면 auto-fit으로 접힘
  assert.match(css, /\.cardcols \{ display: grid; gap: 14px; \}/);
  assert.doesNotMatch(css, /\.cardcols \.row\b|\.cols \.row\b/, '목록 행(.row)과 이름 충돌 금지 — 행 사이 가는 선(실측)');
  assert.match(css, /\.cardrow \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(min\(300px, 100%\), 1fr\)\); gap: 14px; align-items: stretch; \}/);
  assert.doesNotMatch(ui, /export function Cols\(/, 'JS 측정형 배치 없음(순수 CSS)');
  const i18n = await load('../app/i18n.jsx');
  for (const k of ['settings.general', 'settings.capabilities', 'settings.connections', 'settings.danger', 'settings.ai.section', 'settings.devices.section']) assert.doesNotMatch(i18n, new RegExp(`'${k.replace(/\./g, '\\.')}':`), `${k} 고아 키 제거(Section 래퍼와 함께)`);
  for (const k of ['settings.tab.general', 'settings.tab.ai', 'settings.tab.connections', 'settings.tab.connectors', 'settings.tab.secrets', 'settings.tab.devices', 'settings.tab.danger', 'settings.tab.label', 'chat.card.tab.overview', 'chat.card.tab.ability', 'chat.card.tab.style', 'chat.card.tab.link', 'chat.card.tab.label', 'chat.card.abilityEmpty', 'chat.card.saveRaw']) {
    const m = i18n.match(new RegExp(`'${k.replace(/\./g, '\\.')}': \\['([^']+)', '([^']+)'\\]`));
    assert.ok(m, `${k} ko/en 등록`);
    assert.doesNotMatch(m[2], /[가-힣]/, `${k} 영어에 한글 없음`);
  }
});
