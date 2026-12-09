// 에이전트 도움말(src/help) 범위 — 왼쪽 레일 메뉴(app/c/[ws]/layout.jsx navMenu)·사이드바 고정 줄·설정 탭(SETTINGS_TABS)마다
// 그 화면을 다루는 주제가 적어도 하나 있어야 한다(주제 id = 화면 경로, 또는 ko 핵심어에 그 화면 이름, en 핵심어에 영어 이름).
// 새 화면·새 탭을 더하고 도움말을 안 쓰면 이 시험이 빨강이 된다. 아래 변이 시험은 주제 하나를 빼면 실제로 빨강이 되는지 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { TOPICS } = await import('../src/help/topics.mjs');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const LAYOUT = read('../app/c/[ws]/layout.jsx');
const SETTINGS = read('../app/c/[ws]/settings/page.jsx');
const I18N = read('../app/i18n.jsx');

/** i18n 사전에서 [ko, en] — 'key': ['ko', 'en'] 모양만 읽는다 */
function label(key) {
  const m = I18N.match(new RegExp(`'${key.replace(/\./g, '\\.')}': \\[\\s*['"]([^'"]*)['"],\\s*['"]([^'"]*)['"]`));
  assert.ok(m, `i18n에 ${key}가 없다`);
  return { ko: m[1], en: m[2] };
}

/** 레일 메뉴 — navMenu 배열의 [`/c/${ws}/<경로>`, '아이콘', t('<키>'), …] 줄을 그대로 읽는다 */
function railScreens() {
  const block = LAYOUT.slice(LAYOUT.indexOf('const navMenu = ['), LAYOUT.indexOf('];', LAYOUT.indexOf('const navMenu = [')));
  const out = [...block.matchAll(/\[`\/c\/\$\{ws\}(?:\/([\w-]+))?`,\s*'[\w-]+',\s*t\('([\w.]+)'\)/g)]
    .map(([, seg, key]) => ({ where: `레일 ${key}`, id: seg ?? 'deck', ...label(key) }));
  assert.ok(out.length >= 10, `navMenu를 읽지 못했다(${out.length}개)`);
  return out;
}

/** 사이드바 고정 줄 — 결재 대기·업무 현황·휴지통·에이전트 영입(레일 밖에서 여는 화면) */
function sideScreens() {
  const fixed = [['approvals', 'home.pendingTitle'], ['status', 'nav.status'], ['trash', 'nav.trash'], ['agents', 'nav.hire']];
  for (const [, key] of fixed) assert.ok(LAYOUT.includes(`t('${key}')`), `사이드바에 ${key} 줄이 없다 — 목록을 고쳐라`);
  return fixed.map(([id, key]) => ({ where: `사이드바 ${key}`, id, ...label(key) }));
}

/** 설정 탭 — settings/page.jsx의 SETTINGS_TABS 배열 */
function settingsTabs() {
  const m = SETTINGS.match(/const SETTINGS_TABS = \[([^\]]+)\]/);
  assert.ok(m, 'SETTINGS_TABS를 찾지 못했다');
  const ids = [...m[1].matchAll(/'([\w-]+)'/g)].map((x) => x[1]);
  assert.ok(ids.length >= 7, `설정 탭 ${ids.length}개`);
  return ids.map((id) => ({ where: `설정 탭 ${id}`, id, ...label(`settings.tab.${id}`) }));
}

const norm = (s) => String(s).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
/** 이 화면을 다루는 주제가 있나 — id가 같거나, ko·en 핵심어에 화면 이름이 그대로 있다 */
function covered(topics, s) {
  return topics.some((t) => t.id === s.id
    || ((t.ko?.keywords ?? []).some((k) => norm(k) === norm(s.ko)) && (t.en?.keywords ?? []).some((k) => norm(k) === norm(s.en))));
}
function uncovered(topics, screens) {
  return screens.filter((s) => !covered(topics, s)).map((s) => `${s.where}(${s.ko} / ${s.en})`);
}

const SCREENS = () => [...railScreens(), ...sideScreens(), ...settingsTabs()];

test('도움말 범위 — 레일 화면·사이드바 고정 줄·설정 탭마다 그 화면을 다루는 주제가 있다', () => {
  assert.deepEqual(uncovered(TOPICS, SCREENS()), []);
});

test('도움말 범위 — 레일 화면 이름은 주제 본문에도 나온다(어디서 여는지 설명)', () => {
  const all = TOPICS.map((t) => t.ko.body).join('\n');
  for (const s of railScreens()) assert.ok(all.includes(`"${s.ko}"`) || all.includes(s.ko), `${s.where}: 본문에 "${s.ko}"가 없다`);
});

test('변이 — 화면을 맡은 주제를 하나 빼면 범위 시험이 빨강이 된다', () => {
  const screens = SCREENS();
  // 화면마다 그 화면만 맡은 주제를 빼 본다. 다른 주제가 같은 화면을 함께 다루면 빼도 초록이라 건너뛴다.
  let reds = 0;
  for (const s of screens) {
    const owners = TOPICS.filter((t) => covered([t], s));
    if (owners.length !== 1) continue;
    const without = TOPICS.filter((t) => t !== owners[0]);
    assert.ok(uncovered(without, screens).some((x) => x.startsWith(s.where)), `${owners[0].id}를 빼도 ${s.where}가 초록이다`);
    reds += 1;
  }
  assert.ok(reds >= 5, `혼자 맡은 화면이 ${reds}개뿐 — 변이 시험이 너무 약하다`);
  // 꼭 빨강이 나야 하는 대표 사례: 캘린더 주제를 빼면 레일의 캘린더가 빈다.
  const noCal = TOPICS.filter((t) => t.id !== 'calendar');
  assert.ok(uncovered(noCal, screens).some((x) => x.includes('nav.calendar')), '캘린더 주제를 빼도 초록이다');
  // 새 레일 화면을 흉내 내면(도움말 없음) 빨강이다.
  assert.deepEqual(uncovered(TOPICS, [{ where: '레일 nav.fake', id: 'fake-screen', ko: '없는 화면', en: 'No such screen' }]), ['레일 nav.fake(없는 화면 / No such screen)']);
});
