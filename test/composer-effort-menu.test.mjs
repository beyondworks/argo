// 대화 입력창의 추론 강도(노력 수준) — 유건 지시 2026-12-09.
// 화면 문구를 베끼는 대신 **연결**을 잠근다: 메뉴 항목은 src/model-effort.mjs의 effortLevels가 만들고
// (하드코딩 목록 금지), 고른 값은 러너·모델과 같은 저장 경로(PATCH agents/[slug] { effort })로 나가며,
// 강도를 실제로 지원하는 러너에서만 단추가 뜬다("설정했는데 안 먹는" 거짓 컨트롤 방지).
// 자동('') 판정은 **서버가 정한 autoRunnerId**를 따른다 — 클라 폴백 순서를 복제하면 회사 기본 러너가
// 강도 미지원일 때도 단추가 떠서 저장만 되고 턴에 반영되지 않는다(독립 검수 지적 1, 2026-12-09).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_EFFORTS, EFFORT_RUNNERS, effortRunnerSupports, normalizeCrewEffort } from '../src/model-effort.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const COMPOSER = 'app/c/[ws]/crew/[slug]/composer-engine.jsx';
const PAGE = 'app/c/[ws]/crew/[slug]/page.jsx';
const composer = read(COMPOSER);
const page = read(PAGE);

test('강도 선택이 강도 계약(effortLevels)으로 항목을 만든다 — 러너·모델별 목록을 복제하지 않는다', () => {
  assert.match(composer, /import \{ effortLevels, effortRunnerSupports, normalizeCrewEffort \} from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/src\/model-effort\.mjs';/,
    'effortLevels·effortRunnerSupports를 계약 모듈에서 가져와야 한다');
  assert.match(composer, /effortLevels\(effective, sel\.model\)\.map\(/, '메뉴 항목은 해석된 러너·모델의 지원 목록에서 나온다');
  // 강도 이름 목록을 화면에 다시 적으면 계약이 갈라진다
  for (const v of CLAUDE_EFFORTS) {
    assert.doesNotMatch(composer, new RegExp(`['"\`]${v}['"\`]`), `강도 값 리터럴 '${v}' 하드코딩 금지`);
  }
  // 지원 러너 id 목록도 화면이 자기 것으로 들고 있으면 안 된다(세 번째 복제 방지)
  assert.doesNotMatch(composer, /const EFFORT_RUNNERS = \[/, '지원 러너 목록은 계약(src/model-effort.mjs)에만 있어야 한다');
});

test('강도 지원 러너 판정은 계약 한 곳에서만 — 화면·카드가 같은 함수를 쓴다', () => {
  assert.deepEqual(EFFORT_RUNNERS, ['claude', 'claude-api', 'codex']);
  for (const id of EFFORT_RUNNERS) assert.equal(effortRunnerSupports(id), true, `${id}는 강도를 전달한다`);
  for (const id of ['gemini', 'glm', 'kimi', 'deepseek', 'openrouter', 'grok', '', null, undefined]) {
    assert.equal(effortRunnerSupports(id), false, `${String(id)}는 강도 옵션이 없다`);
  }
  assert.match(page, /import \{ effortLevels, effortRunnerSupports, normalizeCrewEffort \}/, '카드·채팅 화면도 같은 계약을 쓴다');
  assert.doesNotMatch(page, /sel\.runner === 'claude-api'/, '러너 id 목록을 화면에 복창하지 않는다');
});

test('입력창이 강도 단추를 실제로 달고, 자동 판정은 서버 autoRunnerId를 따른다', () => {
  assert.match(page, /import \{ RunnerSelect, ModelSelect, EffortSelect, PermissionSelect \} from '\.\/composer-engine';/);
  const bar = page.slice(page.indexOf('<PermissionSelect'), page.indexOf('</form>', page.indexOf('<PermissionSelect')));
  assert.match(bar, /<ModelSelect [^>]*\/>\s*<EffortSelect /, '강도 단추는 모델 바로 옆에');
  assert.match(bar, /<EffortSelect [^>]*autoRunnerId=\{autoRunnerId\}/, '자동 크루의 실제 러너는 서버 판정을 받아야 한다');
  assert.match(bar, /<EffortSelect [^>]*onChange=\{saveRunner\}/, '저장은 러너·모델과 같은 경로(saveRunner)');
  // 컴포넌트 쪽 — 자동('')일 때 클라 추정(PICK_ORDER)으로 판정하지 않는다
  assert.match(composer, /const effective = sel\.runner \|\| autoRunnerId \|\| '';/);
  assert.match(composer, /if \(!effortRunnerSupports\(effective\)\) return null;/);
  const effortFn = composer.slice(composer.indexOf('export function EffortSelect'));
  assert.doesNotMatch(effortFn.slice(0, effortFn.indexOf('DropMenu label')), /PICK_ORDER/, 'EffortSelect가 폴백 순서를 복제하지 않는다');
});

test('고른 강도는 러너·모델과 같은 저장 경로로 나가고, 실패하면 화면을 되돌린다', () => {
  assert.match(composer, /onChange\(\{ \.\.\.sel, effort: v \}\)/, '강도 선택은 onChange(공용 저장 경로)로');
  assert.match(composer, /onChange\(\{ \.\.\.sel, effort: '' \}\)/, "기본(빈 값)으로 되돌리는 항목이 있어야 한다");
  const save = page.slice(page.indexOf('const saveRunner = useCallback'), page.indexOf('}, [ws, slug]);', page.indexOf('const saveRunner = useCallback')));
  assert.match(save, /effort: next\.effort/, 'saveRunner PATCH 본문에 effort가 있어야 한다');
  assert.match(save, /method: 'PATCH'/, '저장은 에이전트 PATCH');
  // 응답을 확인하지 않으면 403·500에서도 화면만 새 값으로 남는다(거짓 저장 상태)
  assert.match(save, /if \(!r\.ok\) throw new Error/, '저장 실패를 성공으로 취급하지 않는다');
  assert.match(save, /if \(selRef\.current === next\) \{ selRef\.current = prev; setSel\(prev\); \}/, '실패 시 되돌리되 더 새로운 선택은 덮지 않는다');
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
  const keys = ['runner.effortLabel', 'runner.effortDefault', ...CLAUDE_EFFORTS.map((v) => `runner.effort.${v}`), 'runner.effort.ultra'];
  for (const k of keys) {
    const line = i18n.split('\n').find((l) => l.trimStart().startsWith(`'${k}':`));
    assert.ok(line, `사전에 '${k}'가 없다`);
    assert.match(line, /'[^']*', '[^']*'\]/, `'${k}'에 ko·en 두 값이 필요하다`);
  }
});
