// 대화 입력창의 추론 강도(노력 수준) — 유건 지시 2026-12-09.
// 화면 문구를 베끼는 대신 **연결**을 잠근다: 메뉴 항목은 src/model-effort.mjs의 effortLevels가 만들고
// (하드코딩 목록 금지), 고른 값은 러너·모델과 같은 저장 경로(PATCH agents/[slug] { effort })로 나가며,
// 강도를 실제로 지원하는 러너에서만 단추가 뜬다("설정했는데 안 먹는" 거짓 컨트롤 방지).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_EFFORTS, normalizeCrewEffort } from '../src/model-effort.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const COMPOSER = 'app/c/[ws]/crew/[slug]/composer-engine.jsx';
const PAGE = 'app/c/[ws]/crew/[slug]/page.jsx';
const composer = read(COMPOSER);
const page = read(PAGE);

test('강도 선택이 강도 계약(effortLevels)으로 항목을 만든다 — 러너·모델별 목록을 복제하지 않는다', () => {
  assert.match(composer, /import \{ effortLevels, normalizeCrewEffort \} from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/src\/model-effort\.mjs';/,
    'effortLevels를 계약 모듈에서 가져와야 한다');
  assert.match(composer, /effortLevels\(sel\.runner, sel\.model\)\.map\(/, '메뉴 항목은 지금 러너·모델의 지원 목록에서 나온다');
  // 강도 이름 목록을 화면에 다시 적으면 계약이 갈라진다
  for (const v of CLAUDE_EFFORTS) {
    assert.doesNotMatch(composer, new RegExp(`['"\`]${v}['"\`]`), `강도 값 리터럴 '${v}' 하드코딩 금지`);
  }
});

test('입력창이 강도 단추를 실제로 달고 있다 — 만들어 두고 아무도 안 그리는 상태 방지', () => {
  assert.match(page, /import \{ RunnerSelect, ModelSelect, EffortSelect, PermissionSelect \} from '\.\/composer-engine';/);
  const bar = page.slice(page.indexOf('<PermissionSelect'), page.indexOf('</form>', page.indexOf('<PermissionSelect')));
  assert.match(bar, /<ModelSelect [^>]*\/>\s*<EffortSelect /, '강도 단추는 모델 바로 옆에');
  assert.match(bar, /<EffortSelect [^>]*onChange=\{saveRunner\}/, '저장은 러너·모델과 같은 경로(saveRunner)');
});

test('고른 강도는 러너·모델과 같은 저장 경로로 나간다 — 화면 상태만 바꾸고 끝나지 않는다', () => {
  assert.match(composer, /onChange\(\{ \.\.\.sel, effort: v \}\)/, '강도 선택은 onChange(공용 저장 경로)로');
  assert.match(composer, /onChange\(\{ \.\.\.sel, effort: '' \}\)/, "기본(빈 값)으로 되돌리는 항목이 있어야 한다");
  // 크루 화면: saveRunner가 PATCH 본문에 effort를 싣는다(없으면 화면만 바뀌고 저장이 안 된다)
  const save = page.slice(page.indexOf('const saveRunner = useCallback'), page.indexOf('}, [ws, slug]);', page.indexOf('const saveRunner = useCallback')));
  assert.match(save, /effort: next\.effort/, 'saveRunner PATCH 본문에 effort가 있어야 한다');
  assert.match(save, /method: 'PATCH'/, '저장은 에이전트 PATCH');
});

test('강도를 지원하는 러너에서만 단추가 뜬다 — Claude 구독·Claude API·Codex', () => {
  const m = composer.match(/const EFFORT_RUNNERS = \[([^\]]*)\];/);
  assert.ok(m, 'EFFORT_RUNNERS 목록이 있어야 한다');
  const ids = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual(ids, ['claude', 'claude-api', 'codex']);
  assert.match(composer, /const on = EFFORT_RUNNERS\.includes\(sel\.runner\)/, '지정 러너는 목록으로 판정');
  assert.match(composer, /if \(!on\) return null;/, '지원하지 않는 러너에서는 단추를 그리지 않는다');
  // 자동('')은 자동이 고를 러너가 지원할 때만 — 화면에 보이는 러너와 실제 적용이 어긋나지 않게
  assert.match(composer, /!sel\.runner && \(!auto \|\| EFFORT_RUNNERS\.includes\(auto\.id\)\)/);
});

test('저장된 값은 계약대로만 남는다 — 모델별 지원 밖 값은 빈 값으로', () => {
  assert.equal(normalizeCrewEffort('high', 'claude', ''), 'high');
  assert.equal(normalizeCrewEffort('max', 'claude-api', ''), 'max');
  assert.equal(normalizeCrewEffort('ultra', 'codex', 'gpt-6.1-sol'), 'ultra');
  assert.equal(normalizeCrewEffort('ultra', 'codex', 'gpt-5.6-sol'), '', '모델별 지원 목록 밖 값은 버린다');
  assert.equal(normalizeCrewEffort('', 'codex', 'gpt-6.1-sol'), '', '빈 값은 그대로 빈 값(서버 기본을 따른다)');
  // 러너 종류로는 지우지 않는다(effortLevels가 Claude 기본 목록을 돌려준다) — 강도가 없는 러너는
  // 화면이 감춘다(카드 RunnerPicker·입력창 동일). 값을 지우는 건 모델별 지원 목록이 갈릴 때뿐.
  assert.equal(normalizeCrewEffort('high', 'gemini', ''), 'high', '저장값 삭제는 화면 규칙이 아니라 계약이 정한다');
});

test('메뉴가 쓰는 사전 키가 ko·en 두 값을 갖고 있다', () => {
  const i18n = read('app/i18n.jsx');
  const keys = ['runner.effortLabel', 'runner.effortDefault', ...CLAUDE_EFFORTS.map((v) => `runner.effort.${v}`)];
  for (const k of keys) {
    const line = i18n.split('\n').find((l) => l.trimStart().startsWith(`'${k}':`));
    assert.ok(line, `사전에 '${k}'가 없다`);
    assert.match(line, /'[^']*', '[^']*'\]/, `'${k}'에 ko·en 두 값이 필요하다`);
  }
});
