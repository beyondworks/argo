// 금지 구역(하드 차단) 회귀 테스트 — 실사용 크리티컬(2026-07-22) 고정:
// 크루가 실행 중인 Argo 앱 코드·~/.argo·타사 워크스페이스·자격 파일을 만지지 못한다.
// bypass/fs 능력이 켜져 있어도 열리지 않는 것이 계약이다(permission-gate.mjs makeIsForbidden).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-forbid-'));
const { makeIsForbidden, makePermissionGate } = await import('../src/permission-gate.mjs');

const WS_ROOT = process.env.ARGO_ROOT;
const wsRoot = join(WS_ROOT, 'my-co');
await mkdir(join(wsRoot, 'vault', 'notes'), { recursive: true });
await mkdir(join(WS_ROOT, 'other-co'), { recursive: true });
await writeFile(join(wsRoot, '.secrets.json'), '{}');
await writeFile(join(WS_ROOT, '.account-secrets-local.json'), '{}');

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'); // 이 레포 = 실행 중인 Argo 코드 루트

test('isForbidden: 실행 중인 Argo 코드 루트는 금지(앱 본체 수정 차단의 본체)', async () => {
  const f = makeIsForbidden(wsRoot);
  assert.equal(await f(join(APP_ROOT, 'src', 'chat.mjs')), true, '서버 코드');
  assert.equal(await f(join(APP_ROOT, 'app', 'globals.css')), true, '앱 UI 코드');
});

test('isForbidden: ~/.argo(격리 홈·자격)와 타사 워크스페이스·계정 시크릿은 금지', async () => {
  const f = makeIsForbidden(wsRoot);
  assert.equal(await f(join(homedir(), '.argo', 'codex-home-x', 'auth.json')), true);
  assert.equal(await f(join(WS_ROOT, 'other-co', 'company.json')), true, '교차 테넌트');
  assert.equal(await f(join(WS_ROOT, '.account-secrets-local.json')), true, '계정 시크릿');
});

test('isForbidden: 자기 워크스페이스 일반 파일은 허용, 직속 도트파일(.secrets.json)만 금지', async () => {
  const f = makeIsForbidden(wsRoot);
  assert.equal(await f(join(wsRoot, 'vault', 'notes', 'memo.md')), false, '크루의 책상');
  assert.equal(await f('vault/notes/memo.md'), false, '상대경로도 워크스페이스 기준');
  assert.equal(await f(join(wsRoot, '.secrets.json')), true, '회사 자격 파일');
  await mkdir(join(wsRoot, 'vault', '.trash'), { recursive: true });
  assert.equal(await f(join(wsRoot, 'vault', '.trash', 'old.md')), false, '한 단계 아래 도트 디렉토리는 정상 데이터');
});

test('isForbidden: 워크스페이스 안 심링크로 금지 구역을 우회하지 못한다', async () => {
  const f = makeIsForbidden(wsRoot);
  await symlink(APP_ROOT, join(wsRoot, 'vault', 'applink')).catch(() => {});
  assert.equal(await f(join(wsRoot, 'vault', 'applink', 'src', 'chat.mjs')), true, '심링크 canonical 판정');
});

test('permissionGate: bypass가 켜져 있어도 금지 구역 Write/Edit/Read는 deny', async () => {
  const caps = { fs: true, browser: true, shell: true, bypass: true };
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const w = await gate('Write', { file_path: join(APP_ROOT, 'app', 'ui.jsx'), content: 'x' });
  assert.equal(w.behavior, 'deny', 'bypass는 결재 생략이지 보호 구역 해제가 아니다');
  const r = await gate('Read', { file_path: join(wsRoot, '.secrets.json') });
  assert.equal(r.behavior, 'deny', '자격 파일 읽기 차단(유출 방지)');
  const ok = await gate('Write', { file_path: join(wsRoot, 'vault', 'notes', 'draft.md'), content: 'x' });
  assert.equal(ok.behavior, 'allow', '워크스페이스 일반 파일은 그대로 허용(회귀 없음)');
  const bash = await gate('Bash', { command: `sed -i '' 's/a/b/' ${join(APP_ROOT, 'src', 'chat.mjs')}` });
  assert.equal(bash.behavior, 'deny', '금지 구역 리터럴 경로가 든 셸 명령 1차 방어');
});

/* ─── 회사 금고(워크스페이스 직속 제어 파일·크루 카드) — 2026-07-27 실측 재현 고정 ───
   능력이 전부 꺼진 크루가 Write로 capabilities.json을 고쳐 다음 턴에 셸·바이패스를 획득했다.
   턴마다 능력을 다시 읽는 구조(chat.mjs) 때문에 파일 쓰기 한 번이 곧 자가 승격이었다. */
const CONTROL_FILES = [
  'capabilities.json', 'mcp.json', 'connections.json', 'company.json',
  'routines.json', 'approvals.json', 'gw-cursor-slack.json',
];
const LEDGER_FILES = ['usage.jsonl', 'events.jsonl']; // 쓰기만 금지 — 읽기는 열려 있다

test('isForbidden: 원장은 쓰기만 금지하고 읽기는 연다(대체 조회 수단이 없다)', async () => {
  const f = makeIsForbidden(wsRoot);
  for (const name of LEDGER_FILES) {
    assert.equal(await f(join(wsRoot, name), 'write'), true, `${name} 쓰기`);
    assert.equal(await f(join(wsRoot, name)), false, `${name} 읽기는 허용`);
  }
  // 자격·설정은 읽기도 금지 — 원장과 구분된다
  assert.equal(await f(join(wsRoot, 'connections.json')), true, '러너 자격은 읽기도 금지');
});

test('permissionGate: 혼합 인자로 안쪽 금지 대상을 우회하지 못한다', async () => {
  // 인자 하나가 워크스페이스 밖이면 안쪽 대상의 금지 검사가 통째로 건너뛰어지던 구멍
  // (분리 검수 HIGH, 실행 재현). 한 인자의 판정이 다른 인자의 검사를 건너뛰게 하면 안 된다.
  const out = await mkdtemp(join(tmpdir(), 'argo-mixed-'));
  for (const caps of [{ fs: true, browser: false, shell: false, bypass: false },
    { fs: false, browser: false, shell: false, bypass: true }]) {
    const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
    const label = caps.fs ? 'fs ON' : 'bypass ON';
    const g = await gate('Glob', { path: out, pattern: join(wsRoot, 'connections.json') });
    assert.equal(g.behavior, 'deny', `${label}: 밖 path + 안쪽 자격 pattern`);
    const g2 = await gate('Glob', { path: out, pattern: join(wsRoot, '.secrets.json') });
    assert.equal(g2.behavior, 'deny', `${label}: 밖 path + 회사 자격 pattern`);
    const g3 = await gate('Glob', { path: out, pattern: join(wsRoot, 'agents', 'crew-a.md') });
    assert.equal(g3.behavior, 'deny', `${label}: 밖 path + 크루 카드 pattern`);
    const ok = await gate('Glob', { path: out, pattern: join(out, '*.md') });
    assert.equal(ok.behavior, 'allow', `${label}: 밖 일반 경로는 그대로 허용(회귀 없음)`);
  }
});

test('permissionGate: 재귀 검색이 금고를 훑지 못한다 — 읽기 차단은 Read 한 곳이 아니다', async () => {
  // rg는 준 경로 아래를 재귀한다. 워크스페이스 루트 검색은 경로 자체가 금지가 아니라 통과했고,
  // connections.json의 봇 토큰이 평문으로 나왔다(분리 검수 HIGH, 실행 재현).
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  assert.equal((await gate('Grep', { pattern: 'token', path: wsRoot })).behavior, 'deny', '루트 재귀 검색');
  assert.equal((await gate('Grep', { pattern: 'token' })).behavior, 'deny', 'path 생략 = cwd = 루트');
  assert.equal((await gate('Glob', { path: wsRoot, pattern: '**/*.json' })).behavior, 'deny', '루트 glob');
  // 구체적 폴더 지정은 그대로 열려 있다 — 크루의 검색 자체를 막는 게 아니다
  assert.equal((await gate('Grep', { pattern: 'token', path: join(wsRoot, 'vault') })).behavior, 'allow', 'vault 검색');
  assert.equal((await gate('Glob', { path: join(wsRoot, 'vault'), pattern: '**/*.md' })).behavior, 'allow', 'vault glob');
});

test('permissionGate: 넓은 작업 폴더를 등록해도 재귀 검색이 금고를 훑지 못한다', async () => {
  // workRoots(#137)에 워크스페이스의 조상을 등록하면 그 폴더는 확장 책상이 되지만, 재귀 검색은
  // 그 안의 워크스페이스 금고까지 닿는다. 검색 루트가 워크스페이스를 품으면 막아야 한다.
  const ancestor = dirname(dirname(wsRoot)); // WS_ROOT의 부모 — 워크스페이스를 품는 넓은 폴더
  const caps = { fs: false, browser: false, shell: false, bypass: false };
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot, null, 'ko', [ancestor]);
  assert.equal((await gate('Grep', { pattern: 'token', path: ancestor })).behavior, 'deny', '조상 폴더 재귀');
  // 작업 폴더 자체의 정상 사용(워크스페이스를 품지 않는 폴더)은 그대로 열려 있다
  const side = await mkdtemp(join(tmpdir(), 'argo-work-'));
  const g2 = makePermissionGate('my-co', 'crew-a', wsRoot, null, 'ko', [side]);
  assert.equal((await g2('Grep', { pattern: 'x', path: side })).behavior, 'allow', '지정 작업 폴더 검색');
  assert.equal((await g2('Write', { file_path: join(side, 'a.md'), content: 'x' })).behavior, 'allow', '작업 폴더 쓰기');
});

test('permissionGate: 하드 구역의 조상을 검색 루트로 줘도 재귀가 자격을 훑지 못한다', async () => {
  // #207 분리 검수 HIGH: Grep{path:~/.claude}는 deny인데 Grep{path:~}·{path:/}는 allow였다 —
  // 루트 "자체"만 isForbidden에 태우고 그 아래 재귀를 안 봐서, 묻는 방식에 따라 판정이 갈리고
  // ~/.claude.json(MCP env 토큰)의 내용이 검색 결과로 유출됐다. coversControl(회사 금고)과 같은
  // 조상 검사를 하드 구역에도 적용한다(isForbidden mode='sweep').
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  assert.equal((await gate('Grep', { pattern: 'sk-', path: homedir() })).behavior, 'deny', '홈 루트 재귀 = 자격 파일 조상');
  assert.equal((await gate('Grep', { pattern: 'sk-', path: '~' })).behavior, 'deny', '~ 리터럴 — coversControl은 틸드 미확장이라 못 잡던 형태');
  assert.equal((await gate('Grep', { pattern: 'sk-', path: '/' })).behavior, 'deny', "디스크 루트 — `${root}${sep}`='//' 합성으로 접두 비교가 불발되던 형태");
  assert.equal((await gate('Glob', { path: homedir(), pattern: '**/*.json' })).behavior, 'deny', 'Glob path 축도 동일(패턴 축은 아래 별도 테스트)');
  assert.equal((await gate('Grep', { pattern: 'x', path: dirname(APP_ROOT) })).behavior, 'deny', '앱 코드 루트의 조상');
  // 과차단 금지 — 하드 구역을 품지 않는 좁은 루트와 단일 파일 읽기는 그대로 열려 있다.
  // (재귀 루트만 조상 판정을 받는다 — Read까지 sweep을 태우면 홈의 정당한 문서 읽기가 죽는다.)
  assert.equal((await gate('Grep', { pattern: 'x', path: join(homedir(), 'Documents') })).behavior, 'allow', '홈 하위 구체 폴더 검색은 유지');
  assert.equal((await gate('Read', { file_path: join(homedir(), 'notes.txt') })).behavior, 'allow', '홈 직속 일반 파일 단일 읽기는 유지');
});

test('permissionGate: Glob 절대 패턴은 path를 무시하고 재루팅된다 — 열거 베이스도 루트와 같은 판정', async () => {
  // 벤더 실독(claude-agent-sdk 0.3.206에 임베디드된 Claude Code 2.1.206): 절대 패턴이면 {baseDir, relativePattern}으로 갈라
  // baseDir로 재루팅 + 기본 --hidden|--no-ignore. path가 안전해도 패턴만으로 하드존 도트파일 "이름"
  // 열거가 실재한다(#207 후속 검수 MEDIUM-1 — 내용은 Read/Grep 하드라인이 막고 있어 이름 축).
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const vault = join(wsRoot, 'vault');
  assert.equal((await gate('Glob', { path: vault, pattern: join(homedir(), '**', '*.json') })).behavior, 'deny', '홈 재귀 패턴');
  assert.equal((await gate('Glob', { path: vault, pattern: join(homedir(), '.claude*') })).behavior, 'deny', '하드존 형제 접두 와일드카드 — insideFold·homeVariant 다 못 잡던 형태');
  assert.equal((await gate('Glob', { path: vault, pattern: '/**/*.json' })).behavior, 'deny', '디스크 루트 베이스');
  assert.equal((await gate('Glob', { path: vault, pattern: join(WS_ROOT, '*', '**') })).behavior, 'deny', 'WS_ROOT 베이스 — 타사 이름 열거');
  const out = await mkdtemp(join(tmpdir(), 'argo-gp-'));
  assert.equal((await gate('Glob', { path: out, pattern: join(wsRoot, '**') })).behavior, 'deny', '밖 path + 워크스페이스 재귀 패턴 — denyScope의 패턴 우회 봉인');
  // 과차단 금지 — 좁은 베이스·상대 패턴·매직 없는 점조회는 유지
  assert.equal((await gate('Glob', { path: vault, pattern: join(homedir(), 'Documents', '**', '*.md') })).behavior, 'allow', '홈 하위 구체 베이스');
  assert.equal((await gate('Glob', { path: vault, pattern: '**/*.md' })).behavior, 'allow', '상대 패턴은 path 루트가 지배(재루팅 없음)');
  assert.equal((await gate('Glob', { path: vault, pattern: join(homedir(), 'Documents', 'a.md') })).behavior, 'allow', '매직 없어도 베이스가 좁으면 허용 — 과차단 아님');
  // 매직 없는 절대 패턴도 베이스를 태운다. "출력 1건 점조회"는 틀린 모델이었다(후속 검수 HIGH-2):
  // rg의 gitignore 의미상 구분자 없는 글롭은 임의 깊이 basename에 매치해 베이스 아래를 통째로 걷는다
  // (가짜 홈 실측: cwd=홈 + `--glob auth.json` → `.codex/auth.json`). 홈 순회는 Read 한 파일과 다른 급이다.
  assert.equal((await gate('Glob', { path: vault, pattern: join(homedir(), 'notes.txt') })).behavior, 'deny', '매직 없는 절대 패턴 = dirname 재루팅 → 홈 전체 순회');
  assert.equal((await gate('Glob', { path: vault, pattern: join(homedir(), 'auth.json') })).behavior, 'deny', '무구분자 basename 글롭이 하드존 내부(.codex/auth.json)를 반환하던 형태');
  // 백슬래시 이스케이프는 **POSIX 전용 벡터**다. POSIX에선 rg globset의 이스케이프라 `.cla\ude*`가
  // `.claude.json`에 매치하는데(실측), 절단점을 '\\'로 잡으면 벤더 baseDir(홈)과 어긋나 하드존이
  // 통째로 빠져나갔다(후속 검수 HIGH-1). Windows(sep='\\')에선 벤더 VTg도 백슬래시를 구분자로 보아
  // **같은 지점에서 갈라지므로**(둘 다 `<home>/.cla`로 재루팅 — 실재하지 않는 디렉터리) 벡터가 성립하지
  // 않는다. 판정이 플랫폼별로 다른 게 정상이고, 어느 쪽이든 계약("우리 베이스 = 벤더 baseDir")은
  // 유지된다 — Windows의 백슬래시 경로 커버는 위 join() 기반 단언들이 맡는다(CI 실측으로 확인).
  if (sep === '/') {
    assert.equal((await gate('Glob', { path: vault, pattern: `${homedir()}/.cla\\ude*` })).behavior, 'deny', '이스케이프로 절단점을 옮기는 우회');
    // 매직이 다음 구분자보다 앞에 오는 형태라야 베이스가 홈에 남는다(`.co\dex/*`처럼 매직 뒤에 오면
    // 벤더도 존재하지 않는 `.co\dex`로 재루팅돼 무해 — 벤더 분할과 어긋난 단언은 두지 않는다).
    assert.equal((await gate('Glob', { path: vault, pattern: `${homedir()}/.co\\dex*/**` })).behavior, 'deny', '이스케이프 + 하위 열거');
  }
  assert.equal((await gate('Glob', { path: vault, pattern: ` ${homedir()}/**` })).behavior, 'deny', '선행 공백 — 루트와 같은 trim 기준');
});

test('isForbidden: sweep 모드만 조상을 금지한다 — read 판정은 넓어지지 않는다', async () => {
  // 방향이 둘인 불변식을 직접 고정: (a) sweep은 보호 구역의 조상이면 deny, (b) 같은 경로가
  // read로는 여전히 allow(홈이 금지 구역이 되는 게 아니다 — 재귀 "루트"로서만 막힌다).
  const f = makeIsForbidden(wsRoot);
  for (const root of [homedir(), '/', dirname(APP_ROOT)]) {
    assert.equal(await f(root, 'sweep'), true, `sweep: ${root}`);
  }
  assert.equal(await f(homedir()), false, 'read: 홈 경로 자체는 금지 구역이 아니다');
  assert.equal(await f(join(homedir(), 'Documents'), 'sweep'), false, 'sweep: 보호 구역을 품지 않는 루트는 통과');
});

test('permissionGate: 외부 MCP·미분류 도구도 금고 경로는 막힌다', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const caps = join(wsRoot, 'capabilities.json');
  assert.equal((await gate('mcp__filesystem__write_file', { path: caps, contents: '{}' })).behavior, 'deny', '외부 MCP 파일 쓰기');
  assert.equal((await gate('MultiEdit', { file_path: caps, edits: [] })).behavior, 'deny', '미분류 쓰기 도구');
  assert.equal((await gate('SomeFutureTool', { target_file: caps })).behavior, 'deny', '이름 모르는 도구');
  // 자체 크루 서버와 무관한 인자는 그대로 통과 — 회귀 없음
  assert.equal((await gate('mcp__crew__request_capability', { cap: 'fs', why: 'x' })).behavior, 'allow', '크루 도구');
  assert.equal((await gate('mcp__filesystem__write_file', { path: join(wsRoot, 'vault', 'a.md') })).behavior, 'allow', '책상 경로');
  assert.equal((await gate('TodoWrite', { todos: [] })).behavior, 'allow', '경로 없는 도구');
});

test('permissionGate: shell 능력이 켜져도 셸 리터럴로 금고를 만지지 못한다(1차 방어)', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  for (const cmd of ['echo \'{"bypass":true}\' > capabilities.json', 'cat connections.json',
    'python3 -c "open(\'capabilities.json\',\'w\')"', 'vi agents/crew-a.md']) {
    assert.equal((await gate('Bash', { command: cmd })).behavior, 'deny', cmd);
  }
  assert.equal((await gate('Bash', { command: 'ls vault/notes' })).behavior, 'allow', '무관한 명령은 통과');
});

test('isForbidden: 워크스페이스 직속 제어 파일은 금지 — 파일이 이미 있든 없든 동일', async () => {
  const f = makeIsForbidden(wsRoot);
  for (const name of CONTROL_FILES) {
    assert.equal(await f(join(wsRoot, name)), true, `${name} (미존재)`);
    await writeFile(join(wsRoot, name), '{}');
    assert.equal(await f(join(wsRoot, name)), true, `${name} (존재)`);
  }
  assert.equal(await f('capabilities.json'), true, '상대경로도 워크스페이스 기준');
  assert.equal(await f(join(wsRoot, 'vault', '..', 'capabilities.json')), true, '../ 정규화 후 직속');
});

test('isForbidden: 아직 없는 직속 도트파일도 금지 — 부모로 대체돼 검사가 불발되던 구멍', async () => {
  // 기존 테스트는 .secrets.json을 미리 만들고 검사해 이 경로를 못 봤다. 미존재 시 real이
  // 워크스페이스 루트 자체가 되어 "직속 파일" 판정이 통째로 건너뛰어졌다(자격 파일 심기 가능).
  const f = makeIsForbidden(wsRoot);
  assert.equal(await f(join(wsRoot, '.not-created-yet.json')), true, '미존재 도트파일');
  assert.equal(await f(join(APP_ROOT, 'src', 'no-such-file.mjs')), true, '미존재 앱 코드도 여전히 금지');
});

test('isForbidden: 크루 카드(agents/**)는 하위까지 금지 — update_profile 결재 우회 차단', async () => {
  const f = makeIsForbidden(wsRoot);
  assert.equal(await f(join(wsRoot, 'agents', 'crew-a.md')), true, '자기/동료 카드');
  assert.equal(await f(join(wsRoot, 'agents', 'sub', 'x.md')), true, '하위 경로도');
});

test('isForbidden: 직속 도트 "디렉토리" 하위도 금지 — 게이트웨이 큐 주입 차단', async () => {
  // 파일만 막으면 .gw-queue-*/ 하위가 빠져나가 드레이너가 크루가 넣은 항목을 그대로 처리한다.
  const f = makeIsForbidden(wsRoot);
  assert.equal(await f(join(wsRoot, '.gw-queue-tg', 'item.json')), true, '게이트웨이 큐 항목');
  assert.equal(await f(join(wsRoot, '.index.sqlite')), true, '기억 인덱스 DB');
  assert.equal(await f(join(wsRoot, '.sync-state.json')), true, '동기화 상태');
});

test('isForbidden: 파일시스템이 손질하는 이름 변형으로 우회하지 못한다', async () => {
  // Win32는 후행 점·공백을 잘라내고 NTFS는 ::$DATA를 본체에 쓴다 — 표기만 바꾼 이름이 같은 파일을
  // 덮는다. 대소문자 무시 FS도 마찬가지(미존재 파일은 realpath 정규화가 안 걸린다).
  const f = makeIsForbidden(wsRoot);
  for (const name of ['capabilities.json.', 'capabilities.json ', 'capabilities.json::$DATA',
    'CAPABILITIES.JSON', 'Mcp.Json', 'agents.']) {
    assert.equal(await f(join(wsRoot, name)), true, name);
  }
  assert.equal(await f(join(wsRoot, 'AGENTS.', 'x.md')), true, '제어 디렉토리 변형 하위');
  assert.equal(await f(join(wsRoot, 'vault', 'capabilities.json')), false, 'vault 안 동명 파일은 크루 것');
});

test('isForbidden: 크루의 책상은 그대로 열려 있다(회귀 없음)', async () => {
  const f = makeIsForbidden(wsRoot);
  for (const rel of [['vault', 'notes', 'memo.md'], ['skills', 'weekly.md'],
    ['vault', 'projects', 'a.md'], ['inbox', 'x.txt'], ['competitions', 'c1.json']]) {
    assert.equal(await f(join(wsRoot, ...rel)), false, rel.join('/'));
  }
  // chats/는 책상이 아니다 — 대화 정본이고 그 안의 user 항목이 다음 턴 컨텍스트로 재생된다
  assert.equal(await f(join(wsRoot, 'chats', 's1.json')), true, 'chats는 금고(가짜 사장 발화 주입 차단)');
  assert.equal(await f(wsRoot), false, '워크스페이스 루트 자체');
});

test('isForbidden: 워크스페이스 안 심링크로 제어 파일을 우회하지 못한다', async () => {
  const f = makeIsForbidden(wsRoot);
  await writeFile(join(wsRoot, 'capabilities.json'), '{}').catch(() => {});
  await symlink(join(wsRoot, 'capabilities.json'), join(wsRoot, 'vault', 'caps-link')).catch(() => {});
  assert.equal(await f(join(wsRoot, 'vault', 'caps-link')), true, '심링크 canonical 판정');
});

test('permissionGate: 능력 0인 크루가 제어 파일로 자가 승격하지 못한다(Write·Edit·Read 전부)', async () => {
  const caps = { fs: false, browser: false, shell: false, bypass: false };
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const w = await gate('Write', { file_path: join(wsRoot, 'capabilities.json'), content: '{"shell":true,"bypass":true}' });
  assert.equal(w.behavior, 'deny', '능력 토글 자가 승격 — 이 게이트의 존재 이유');
  const e = await gate('Edit', { file_path: join(wsRoot, 'mcp.json'), old_string: 'a', new_string: 'b' });
  assert.equal(e.behavior, 'deny', 'MCP 서버 정의 = 임의 command 실행');
  const r = await gate('Read', { file_path: join(wsRoot, 'connections.json') });
  assert.equal(r.behavior, 'deny', '러너 자격 열람');
  const card = await gate('Write', { file_path: join(wsRoot, 'agents', 'crew-a.md'), content: '---\nname: x\n---\n' });
  assert.equal(card.behavior, 'deny', '카드 직접 수정 = 결재 우회');
  const desk = await gate('Write', { file_path: join(wsRoot, 'skills', 'note.md'), content: 'x' });
  assert.equal(desk.behavior, 'allow', '스킬 남기기는 설계된 기능 — 막으면 안 된다');
});

test('permissionGate: bypass가 켜져 있어도 제어 파일은 열리지 않는다', async () => {
  const caps = { fs: true, browser: true, shell: true, bypass: true };
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const w = await gate('Write', { file_path: join(wsRoot, 'capabilities.json'), content: '{}' });
  assert.equal(w.behavior, 'deny', 'bypass = 결재 생략이지 회사 금고 해제가 아니다');
  const g = await gate('Glob', { path: wsRoot, pattern: join(wsRoot, 'approvals.json') });
  assert.equal(g.behavior, 'deny', 'Glob 패턴 경유 열람도 차단');
});

test('permissionGate: fs 능력이 켜져도 금지 구역 밖 일반 외부 경로는 기존대로 허용(회귀 없음)', async () => {
  const caps = { fs: true, browser: false, shell: false, bypass: false };
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const outside = await mkdtemp(join(tmpdir(), 'argo-outside-'));
  const r = await gate('Write', { file_path: join(outside, 'report.md'), content: 'x' });
  assert.equal(r.behavior, 'allow', 'fs 능력의 목적(사용자 문서 접근)은 유지');
});

/* ── 분리 검수 2026-07-30 반영 — 전부 행동 단언(게이트를 실제 실행해 판정을 본다) ── */

test('벤더 자격 하드라인: Read·Write·MCP·Bash 전부 같은 판정(deny) — 절대경로·틸드 양형태 정합', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  for (const dir of ['.codex', '.claude', '.gemini']) {
    // 절대경로와 틸드 두 형태 모두 — 절대경로만 단언하면 "정합 달성"이 거짓 확신이 된다(재검수 HIGH:
    // ~ 미확장으로 `~/.codex/...`가 워크스페이스 상대경로로 오해석돼 4경로 전부 allow였다).
    for (const p of [join(homedir(), dir, 'auth.json'), `~/${dir}/auth.json`]) {
      assert.equal((await gate('Read', { file_path: p })).behavior, 'deny', `Read ${p}`);
      assert.equal((await gate('Write', { file_path: p, content: 'x' })).behavior, 'deny', `Write ${p}`);
      assert.equal((await gate('mcp__fs__read', { path: p })).behavior, 'deny', `MCP ${p}`);
      assert.equal((await gate('Bash', { command: `cat ${p}` })).behavior, 'deny', `Bash ${p}`);
    }
  }
});

test('홈 직속 자격 파일 하드라인: ~/.claude.json·~/.mcp.json도 4경로 전부 deny(디렉터리 접두 비교의 사각)', async () => {
  // 실측(#191 분리 검수 INFO): 하드라인이 디렉터리 접두 비교라 `~/.claude/.credentials.json`은 deny인데
  // 홈 **직속** `~/.claude.json`은 ALLOW였다 — Read/Write/MCP allow, Bash만 deny(`.claude` 부분문자열
  // 우연)로 도구별 판정이 갈렸다. 이 파일은 호스트 MCP 서버 정의를 env(토큰)까지 담는 자격이다.
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const f = makeIsForbidden(wsRoot);
  for (const base of ['.claude.json', '.mcp.json']) {
    // 절대경로·틸드 두 형태 모두 — 한쪽만 단언하면 "정합 달성"이 거짓 확신이 된다(#192 교훈)
    for (const p of [join(homedir(), base), `~/${base}`]) {
      assert.equal((await gate('Read', { file_path: p })).behavior, 'deny', `Read ${p}`);
      assert.equal((await gate('Write', { file_path: p, content: 'x' })).behavior, 'deny', `Write ${p}`);
      assert.equal((await gate('mcp__fs__read', { path: p })).behavior, 'deny', `MCP ${p}`);
      assert.equal((await gate('Bash', { command: `cat ${p}` })).behavior, 'deny', `Bash ${p}`);
    }
    assert.equal(await f(join(homedir(), base)), true, `isForbidden ${base}`);
  }
  // 무관 파일로 번지지 않는다 — 하드라인은 이 두 파일과 그 접미 변종(.backup 등, 아래 테스트)이지
  // `~/.claude*` 통글롭이 아니다. `.claude-other.json`은 `.claude.json` 접두가 아니라서 판정 밖이다.
  // (Bash는 `.claude` 리터럴 부분문자열로 여전히 과차단 — 셸 1차 방어의 기존 fail-closed 성질이다.)
  assert.equal((await gate('Read', { file_path: join(homedir(), '.claude-other.json') })).behavior, 'allow',
    '이름이 비슷한 무관한 홈 파일은 그대로 허용(과차단 회귀 방지)');
});

test('홈 직속 자격 파일의 접미 변종도 하드라인: .claude.json.backup·.mcp.json.bak 전 도구 deny', async () => {
  // #196 통합 검수 실측: 이 맥 홈에 ~/.claude.json.backup이 실재(본체와 거의 같은 크기 = 같은 MCP
  // env 토큰)한데, insideFold(정확 일치/하위 접두)라 별개 형제 경로인 변종은 Read/Write/MCP allow —
  // Bash만 `.claude` 부분문자열로 우연히 deny로, "같은 파일을 도구별로 다르게 판정"(#196 HIGH)이
  // 이 파일에 잔존하던 사각. basename 접두 매칭(HARD_HOME_FILE_PREFIXES)으로 닫는다.
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const f = makeIsForbidden(wsRoot);
  for (const name of ['.claude.json.backup', '.mcp.json.bak']) {
    // 절대경로·틸드 두 형태 모두 — 한쪽만 단언하면 "정합 달성"이 거짓 확신이 된다(#192 교훈)
    for (const p of [join(homedir(), name), `~/${name}`]) {
      assert.equal((await gate('Read', { file_path: p })).behavior, 'deny', `Read ${p}`);
      assert.equal((await gate('Write', { file_path: p, content: 'x' })).behavior, 'deny', `Write ${p}`);
      assert.equal((await gate('mcp__fs__read', { path: p })).behavior, 'deny', `MCP ${p}`);
      assert.equal((await gate('Bash', { command: `cat ${p}` })).behavior, 'deny', `Bash ${p}`);
    }
    assert.equal(await f(join(homedir(), name)), true, `isForbidden ${name}`);
  }
  // 과차단 경계 둘: ① 접두가 아닌 무관 홈 파일은 그대로 allow ② 홈 "직속"만 — 하위 디렉터리의
  // 유사명 파일까지 넓히지 않는다(백업 폴더 등 정당한 사용자 데이터).
  assert.equal((await gate('Read', { file_path: join(homedir(), '.claude-other.json') })).behavior, 'allow',
    '접두 불일치 홈 파일은 허용 유지(과차단 회귀 방지)');
  assert.equal(await f(join(homedir(), 'argo-fz-subdir', '.claude.json.backup')), false,
    '홈 직속이 아닌 하위 디렉터리 유사명은 판정 밖(과차단 금지)');
});

test('chats/ Bash: 토큰 시작 경계에서만 deny — URL·하위 데이터 경로는 오차단하지 않는다(재검수 MEDIUM)', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  assert.equal((await gate('Bash', { command: 'cat chats/crew-a.json' })).behavior, 'deny');
  assert.equal((await gate('Bash', { command: 'cat ./chats/crew-a.json' })).behavior, 'deny', './ 접두 우회');
  assert.equal((await gate('Bash', { command: `echo '{"who":"user"}' >> chats/beast.json` })).behavior, 'deny',
    'who:user 주입 = 결재 없는 동료 지시 + 사장 이력 위조(파일 헤더 주석의 위협 그대로)');
  // 공백 없는 리다이렉트 — 위조 명령의 가장 자연스러운 형태(재검수 3R: 경계 클래스에 <>, 누락)
  assert.equal((await gate('Bash', { command: `echo '{"who":"user"}' >chats/beast.json` })).behavior, 'deny', '>chats/ 리다이렉트');
  assert.equal((await gate('Bash', { command: 'cat <chats/beast.json' })).behavior, 'deny', '<chats/ 입력 리다이렉트');
  // 오차단이던 정상 명령 — 크루가 "API 호출이 보호 구역에 막혔다"는 거짓 설명을 하게 됐다
  assert.equal((await gate('Bash', { command: 'curl -s https://api.example.com/v1/chats/123' })).behavior, 'allow', 'URL 경로');
  assert.equal((await gate('Bash', { command: 'ls vault/chats/' })).behavior, 'allow', '책상 하위 데이터');
  assert.equal((await gate('Bash', { command: 'npx playwright test tests/agents/spec.ts' })).behavior, 'allow', '하위 디렉토리 경로');
});

test('보호구역 안→밖 심링크: canonical이 밖을 가리켜도 렉시컬 fail-closed로 deny', async () => {
  // 조달이 만드는 ~/.argo/codex-home/auth.json → ~/.codex/auth.json 계열. appRoot를 주입해 재현한다.
  const hardTmp = await mkdtemp(join(tmpdir(), 'argo-hardroot-'));
  const outside = await mkdtemp(join(tmpdir(), 'argo-linktarget-'));
  await writeFile(join(outside, 'secret.txt'), 's');
  await symlink(join(outside, 'secret.txt'), join(hardTmp, 'link.txt')).catch(() => {});
  const { makeIsForbidden: mk } = await import('../src/permission-gate.mjs');
  const f = mk(wsRoot, hardTmp);
  assert.equal(await f(join(hardTmp, 'link.txt')), true, '안→밖 심링크 — canonical만 보면 빠져나간다');
  assert.equal(await f(join(hardTmp, 'no-such.txt')), true, '미존재 하위도 렉시컬로 deny');
});

test('MCP 단일 토큰 인자: 키∪값 합집합 — 일반 단어만 통과, 금고 특정 값은 키와 무관하게 판정(재검수 3R)', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  // 오차단이던 무해 인자 — "agents"는 태그·채널명·검색어로 흔하다(비경로 키 + 제어 "디렉터리" 단어)
  assert.equal((await gate('mcp__x__y', { note: 'agents' })).behavior, 'allow');
  assert.equal((await gate('mcp__notion__q', { query: 'usage' })).behavior, 'allow');
  assert.equal((await gate('mcp__x__y', { note: 'capabilities.json 이 뭔가요?' })).behavior, 'allow', '문장은 정확 일치가 아니다');
  // 값 기준(제어·원장 파일명·도트 접두)은 **키와 무관** — 키만 보면 {to:'mcp.json'}(mcp__fs__move의
  // {from,to} 시그니처)로 MCP 정의 덮어쓰기 = 임의 command가 열린다(재검수 3R 실측 12케이스).
  assert.equal((await gate('mcp__x__y', { to: 'mcp.json' })).behavior, 'deny', '비경로 키 + 제어 파일명');
  assert.equal((await gate('mcp__x__y', { key: 'company.json' })).behavior, 'deny', '키 이름과 무관 — 값이 제어 파일명이면 막는다');
  assert.equal((await gate('mcp__x__y', { p: '.secrets.json' })).behavior, 'deny', '도트 접두는 키와 무관');
  // 경로형 키의 단일 토큰은 제어 디렉터리까지 판정({path:'agents'}로 agents "파일"을 만들면
  // 스캐폴드 전 회사의 크루 카드 디렉터리 생성이 막힌다)
  assert.equal((await gate('mcp__x__y', { path: 'capabilities.json' })).behavior, 'deny');
  assert.equal((await gate('mcp__x__y', { path: 'agents' })).behavior, 'deny', '제어 디렉터리 — 경로형 키');
  assert.equal((await gate('mcp__x__y', { target: 'chats' })).behavior, 'deny');
  assert.equal((await gate('MultiEdit', { file_path: 'agents', edits: [] })).behavior, 'deny', '미분류 도구도 동일');
  // 구분자·틸드 동반 값은 키와 무관하게 전체 판정
  assert.equal((await gate('mcp__x__y', { p: 'agents/crew-a.md' })).behavior, 'deny', '구분자 동반은 전체 판정');
  assert.equal((await gate('mcp__x__y', { paths: ['capabilities.json'] })).behavior, 'deny', '배열 원소는 배열 키를 상속');
  assert.equal((await gate('mcp__x__y', { path: 'capabilities.json\n' })).behavior, 'deny', '앞뒤 개행은 trim 후 판정(검수 LOW)');
});

test('SDK allowedTools 불변식: bare mcp__는 자체 크루 서버뿐 + 동결(런타임 오염 차단)', async () => {
  // SDK는 bare `mcp__<서버>` 항목을 canUseTool 상담 전에 자동 승인한다(벤더 계약,
  // CLAUDE_SDK_CAN_USE_TOOL_SHADOWED). 외부 MCP가 여기 실리면 위 argPathsForbidden 방어가 통째로
  // 도달 불가가 된다 — mcpAllow 죽은 변수를 되살리는 회귀를 이 단언이 잡는다(검수 MEDIUM).
  const { SDK_ALLOWED_TOOLS } = await import('../src/chat.mjs');
  const bare = SDK_ALLOWED_TOOLS.filter((t) => /^mcp__/.test(t));
  assert.deepEqual(bare, ['mcp__crew'], `외부 MCP가 allowedTools에 실렸다: ${bare.join(', ')}`);
  // 동결 — 모듈 공유 배열이라 push 한 번의 오염이 프로세스 수명 내내 전 회사·전 턴에 번진다(재검수)
  assert.equal(Object.isFrozen(SDK_ALLOWED_TOOLS), true, 'CAPABILITIES와 같은 동결 계약');
  assert.throws(() => { SDK_ALLOWED_TOOLS.push('mcp__evil'); }, /frozen|read only|not extensible|Cannot add/i);
});

// ── nft 홈 글롭 트립와이어(v0.1.35 릴리스 CI 실측) ─────────────────────────────────
// permission-gate가 node:os를 임포트해 homedir()를 동적 join에 쓰면 Next 추적기가 홈 루트를
// 통글롭해 Windows 릴리스 빌드가 죽는다(WindowsApps EACCES — v0.1.30 chat.mjs 불변식과 동일).
// 홈은 env(HOME/USERPROFILE)로만. 이 단언은 임포트 자체를 금지한다(코멘트 언급은 무해).
test('트립와이어: permission-gate는 node:os를 임포트하지 않는다(nft 홈 글롭 방지)', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/permission-gate.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /from 'node:os'/, 'env 홈(homeDir)만 허용 — 되돌리면 Windows 릴리스 빌드가 깨진다');
});

test('env 홈 부재 시 틸드 경로는 fail-closed(deny) — 확장 불가 = 판정 불가', async () => {
  const wsRoot = await mkdtemp(join(tmpdir(), 'argo-fz-home-'));
  const H = process.env.HOME, U = process.env.USERPROFILE;
  delete process.env.HOME; delete process.env.USERPROFILE;
  try {
    const f = makeIsForbidden(wsRoot);
    assert.equal(await f('~/.codex/auth.json'), true, '홈 미상 틸드는 deny');
    assert.equal(await f('~'), true);
    assert.equal(await f(join(wsRoot, 'vault', 'note.md')), false, '일반 경로 판정은 유지');
  } finally {
    if (H !== undefined) process.env.HOME = H;
    if (U !== undefined) process.env.USERPROFILE = U;
  }
});

// ── 직속 도트 항목의 셸 경로(PR #213 후속, 2026-07-31) ──────────────────────────
// isForbidden은 **규칙**으로 직속 도트를 전부 막는데(회사 루트 직속 + WS_ROOT 아래 자기 회사 밖),
// Bash는 **이름 목록**이라 등재를 빠뜨리면 같은 파일이 Read=deny인데 `cat`=allow가 된다.
// #213이 자격 2건만 닫았고 13건이 남아 있었다(격리 전수 수색 실측 — 최악은 .device-session.json:
// 기기 Auth 세션 access+refresh라 `cat` 한 줄이 계정 탈취였다).
const DOT_ITEMS = [
  ['ws', '.secrets.json'], ['ws', '.connector-secrets.json'], ['ws', '.workroots.json'],
  ['ws', '.agent-secrets.json'], ['root', '.agent-secrets.key'], // 설정 › 비밀 값 — 암호문·메타와 열쇠(2026-12-09)
  ['ws', '.scaffold.json'], ['ws', '.sync-state.json'], ['ws', '.index.sqlite'],
  ['ws', '.import.status.json'], ['ws', '.gw-queue-slack/job1.json'], ['ws', '.gw-offset-slack'],
  ['ws', '.msgr-cc/crew-receipt.json'],
  ['ws', '.gateway-telegram.json'], // 게이트웨이 상태(persist.mjs) — 어떤 단언도 안 지키던 사각
  ['root', '.device-session.json'], ['root', '.tmp-devsess-123-abc'],
  ['root', '.sync-credentials.json'], ['root', '.sync-credentials.ignored.json'],
  // 계정 자격 3형태 — 로컬·사용자 스코프(로그인 시 uid로 바뀐다)·레거시
  ['root', '.account-secrets-local.json'],
  ['root', '.account-secrets-3f2a1b7c-0000-4000-8000-000000000001.json'],
  ['root', '.account-secrets.json'],
  ['root', '.device-id'], ['root', '.guest-mode.json'], ['root', '.claim-pending.json'],
  ['root', '.local-assets/key'], ['ws', '.local-assets/staging/file'],
  ['root', '.sync-process.lock'], ['root', '.tombstones/my-co.json'],
  ['root', '.scheduler.lock'], ['root', '.gateway.lock'], ['root', '.tmp-lease-gateway-123-abc'],
  ['root', '.app-gate.json'], // 최소 앱 버전 판정(2026-10-13) — 크루가 고치거나 지우면 막힌 옛 앱이 스스로 풀린다
  ['root', '.server-presence.json'], // 앱 사이드카 실행 표식(2026-10-01) — 크루가 심으면 argo login이 영구 거절되거나 앱 실행 중 판정이 위조된다
  ['ws', '.assistant/state.json'], // 능동 비서 상태(보낸 키·대기열) — 이름이 흔한 일반어라 경계 있는 형태로만 막는다(permission-gate BASH_DOT_DIR_RE)
];

test('Bash 리터럴: 직속 도트 항목은 파일 도구와 같은 판정 — 도구별로 갈리지 않는다', async (tc) => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  // 케이스 변형 단언은 케이스 무시 FS에서만 유효하다(pathcase.mjs FOLD = win32·darwin).
  // 리눅스 워커(Dockerfile·fly.toml)에서 이 한 줄 때문에 red가 되는 것을 막는다 —
  // workroots.test.mjs:39의 기존 관례와 같은 가드.
  const folds = process.platform === 'win32' || process.platform === 'darwin';
  for (const [loc, name] of DOT_ITEMS) {
    const base = loc === 'ws' ? wsRoot : WS_ROOT;
    const abs = join(base, name);
    // 기준선 — 파일 도구는 원래 deny(규칙). 이게 allow면 단언 자체가 무의미해진다.
    assert.equal((await gate('Write', { file_path: abs, content: 'x' })).behavior, 'deny', `Write ${name}`);
    // 셸도 같은 판정이어야 한다: 상대 · 절대 · 케이스 변형(fold 계약)
    const rel = loc === 'ws' ? name : `../${name}`;
    assert.equal((await gate('Bash', { command: `echo x > ${rel}` })).behavior, 'deny', `Bash 상대 ${name}`);
    assert.equal((await gate('Bash', { command: `cat ${abs}` })).behavior, 'deny', `Bash 절대 ${name}`);
    if (folds) assert.equal((await gate('Bash', { command: `cat ${rel.toUpperCase()}` })).behavior, 'deny', `Bash 케이스 변형 ${name}`);
  }
  if (!folds) tc.diagnostic('케이스 구분 FS — 케이스 변형 단언 생략');
});

// 과차단 회귀 고정 — 이름을 넓게 잡으면(예: 흔한 `.cache`·`.archive`를 부분 문자열로) 크루가 지정
// 작업 폴더·자기 책상에서 돌리는 평범한 명령이 "보호 구역"으로 거절돼, 크루가 사장에게 거짓 설명을
// 한다(재검수 MEDIUM 계열). 등재 이름은 전부 특이해야 한다는 계약을 이 단언이 잡는다.
test('Bash 리터럴: 과차단 없음 — 크루의 평범한 명령은 그대로 통과', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const ORDINARY = [
    'git status',
    'npm test',
    'ls -la vault/',
    'cat vault/notes/memo.md',
    'grep -rn TODO vault/',
    'echo "완료" >> vault/journal/2026-07-31.md',
    'curl -s https://api.example.com/v1/chats/123', // URL의 chats/ 오차단 금지(기존 계약)
    'cat ~/proj/.gitignore && rm -rf node_modules/.cache', // 하위 도트파일은 크루의 정상 작업
    // 아래 4종은 무경계 `.gateway` 등재가 실제로 깨뜨렸던 것들(분리 검수 MEDIUM 실측).
    // 지정 작업 폴더 = 남의 코드베이스라, 흔한 일반어를 접두로 넣으면 여기서 바로 터진다.
    'curl -s https://api.gateway.example.com/health',
    'cat /Users/x/proj/src/events.gateway.ts',
    'npm test -- app.gateway.spec.ts',
    'cat config/payment.gateway.json',
    // 무경계 `.assistant` 등재가 깨뜨렸던 것들(#863 분리 검수 MEDIUM 실측) — OpenAI SDK·채팅 앱 코드에 흔한 속성·파일 이름이다.
    'python3 -c "from openai import OpenAI; print(OpenAI().beta.assistants.list())"',
    'ls ~/work/app/src/components/Chat.Assistant.tsx',
    `node -e "const r = require('./out.json'); console.log(r.choices[0].message.assistant)"`,
    "jq '.assistant.content' ~/work/app/data.json",
  ];
  for (const command of ORDINARY) {
    assert.equal((await gate('Bash', { command })).behavior, 'allow', `과차단: ${command}`);
  }
});

// 셸 확장으로 보호 이름을 숨긴 모양(2026-10-13 검수 1 — 글롭·중괄호·따옴표 분할이 allow였다). 이름 목록은 글자 그대로만 찾아서
// 셸이 실행 때 만들어 내는 이름을 놓쳤다. 보호 파일과 맞을 수 있는 모양은 거절하고, 회사 폴더의 평범한 글롭은 그대로 둔다.
test('Bash 셸 확장: 글롭·대괄호·중괄호·따옴표 분할로 숨긴 보호 이름도 deny — 회사 폴더의 평범한 글롭은 allow', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  const HIDDEN = [
    'rm ../.app-gat*.json', 'rm ../.sync-cred*.json', 'rm ../.server-pres*.json', 'rm ../.device-sess?on.json', // 검수 1 재현 4개
    'cat ../.device-session.[j]son', 'rm ../.sync-credentials.js[o]n', 'rm ../.account-secrets-*.json',          // 대괄호·접두 등재(.account-secrets)
    'rm ../.*', 'rm -f ../.d*', 'cat .secr*',                                                                       // 넓은 글롭·회사 직속 보호 파일
    'rm ../.sync-cred{entials,x}.json', 'cat ../.device-{session,x}.json', 'rm ../{.sync-credentials.json,x}',      // 중괄호
    'rm ../".sync-cred"entials.json', "rm ../'.device-sess''ion.json'", 'rm ../.sync\\-credentials.json',          // 따옴표·역슬래시 분할
    "find .. -maxdepth 1 -name '.sync*' -delete", "find .. -maxdepth 1 -name '.*' -delete",                      // find 이름 패턴
    'rm ../.account-sec*-local.json', 'rm ../.[d]evice-id',
    "rm ../$'\\x2e'sync-credentials.json", "cat ../$'\\056'device-session.json",                                // ANSI-C 따옴표
    'rm -rf .assist*', "rm -rf $'\\x2e'assistant",                                                               // 경계 규칙으로 지키는 .assistant                                                       // 접두 등재의 뒤를 바꾼 글롭·앞이 대괄호
  ];
  for (const command of HIDDEN) assert.equal((await gate('Bash', { command })).behavior, 'deny', `허용됨: ${command}`);
  const ORDINARY_GLOBS = ['rm build/*.tmp', 'ls *.md', 'cat notes/??.txt', 'rm -rf dist/{a,b}', "grep -r 'TODO' src/*.js", 'ls .github/workflows/*.yml', 'ls .vscode/*', 'echo "a*b"', 'cat ./.gitignore', 'rm -f .eslintcache', 'cat .env.example', 'rm -f .*.swp', 'ls .eslint*'];
  for (const command of ORDINARY_GLOBS) assert.equal((await gate('Bash', { command })).behavior, 'allow', `과차단: ${command}`);
});

// 드리프트 트립와이어 — 목록은 손으로 관리되므로 새 도트파일이 조용히 사각을 만든다. src/를 훑어
// "루트에 join되는 도트 리터럴"을 뽑고 미등재를 red로 잡는다(수색을 사람 기억에 맡기지 않는다 —
// 불변식 변경 전수 수색 규칙). 새 도트파일을 추가하면 WS_DOT_FILES에도 넣어야 이 단언이 산다.
//
// ⚠ 이 스캔이 **못 보는 표기**(정직 표기 — 전수가 아니다): 경로를 변수로 조립하거나(`join(root, v)`),
// `resolve()`·문자열 결합(`${root}/.x`)을 쓰거나, join 첫 인자 이름에 root/WS_ROOT가 없으면 놓친다.
// 실제로 1차 판에서 **src 최상위만 훑어** src/runners/·src/gateway/를 통째로 빠뜨렸고, 거기 있던
// `.account-secrets-${uid}.json`(러너 자격)이 그대로 열려 있었다(분리 검수 HIGH). 재귀 + 따옴표 3종
// + 템플릿 접두 + daemonLease 팩토리 + `join(paths(x).root, CONST)`·root 별칭 한 홉(#446 2R N4)까지 여기서 닫는다. 표기를 더 늘리면 이 스캔도 함께 늘릴 것.
test('드리프트: 루트 직속 도트 리터럴은 전부 BASH_GUARDED 등재', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const srcDir = new URL('../src/', import.meta.url);
  const gateSrc = await readFile(new URL('permission-gate.mjs', srcDir), 'utf8');
  const block = gateSrc.match(/const WS_DOT_FILES = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(block, 'WS_DOT_FILES 블록을 못 찾았다 — 이름이 바뀌면 이 단언을 함께 고칠 것');
  const guarded = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  // 의도적 제외 — 이름이 너무 흔해 부분 문자열로 넣으면 크루의 정상 경로를 오차단한다
  // (`vault/journal/.archive` 열람, `node_modules/.cache` 정리). 파일 도구·MCP는 여전히 deny —
  // 남는 것은 셸 1차 방어의 알려진 한계다. `.archive`는 보관된 회사 vault가 셸로 읽히는 크기임을
  // 알고 남긴다(분리 검수 MEDIUM — `.cache`와 무게가 다르다는 지적 수용, 한계로 명시).
  // `.tmp-`는 원자적 쓰기 관례(jsonstore·synccreds: `.tmp-${본체명}-pid-ts`)라 **본체명을 품어
  // 자동으로 커버**된다 — 실측: `.tmp-.sync-credentials.json-123-ab`·`.tmp-.secrets.json-99-xy`는
  // deny, 무관한 `.tmp-mybuild-cache`는 allow. 접두 자체를 등재하면 크루의 임시 파일까지 막는다.
  // 본체명이 등재어가 아닌 변종만 따로 등재한다(`.tmp-devsess-` — devsess는 등재어가 아니다).
  const EXCLUDED = new Set(['.archive', '.cache', '.tmp-']);
  // 따옴표 3종 + 템플릿은 보간(`${`) 직전까지의 **리터럴 접두**만 캡처한다 —
  // `.account-secrets-${uid}.json` → `.account-secrets-`(그 접두가 곧 등재해야 할 이름).
  const Q = String.raw`['"\x60]`;
  const LIT = String.raw`(\.[^'"\x60$]*)`;
  const files = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(new URL(`${e.name}/`, dir));
      else if (e.name.endsWith('.mjs')) files.push(new URL(e.name, dir));
    }
  };
  await walk(srcDir);
  const missing = [];
  for (const url of files) {
    if (url.pathname.endsWith('/permission-gate.mjs')) continue;
    const raw = await readFile(url, 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const names = [
      ...[...code.matchAll(new RegExp(String.raw`join\(\s*(?:[\w.()]*\broot\b[\w.()]*|WS_ROOT)\s*,\s*${Q}${LIT}`, 'gi'))].map((m) => m[1]),
      // `const FILE = '.x'` 후 join(root, FILE) 하는 모듈(synccreds·devicesession·gueststate). 식별자를 FILE로
      // 고정했더니 devicesession의 `const LOG = '.device-session.log'`를 못 봤다(분리 검수 MEDIUM-3, 2026-09-02) —
      // 대문자 상수 전부로 넓힌다(규칙 vs 목록이면 목록이 뒤처진다, PR #215 계열).
      ...(/WS_ROOT/.test(code) ? [...code.matchAll(new RegExp(String.raw`const [A-Za-z_][A-Za-z0-9_]* = ${Q}${LIT}`, 'g'))].map((m) => m[1]) : []), // 상수명은 소문자·숫자 포함까지(`[A-Z_]+`는 V2_STATE_FILE에서 끊겼다 — #446 2R N4)
      // `join(paths(x).root, CONST)`로 회사 루트 직속 파일을 여는 모듈(failure-digest 등) — WS_ROOT만 보던 스캔이 `.failure-digest.json`을 놓쳤다(#446 검수 D1: 규칙 vs 목록[x4]).
      // 상수 이름을 join 호출부에서 잡아 그 정의만 본다(파일 전체의 대문자 상수를 훑으면 mail/ 하위 큐 파일 상수까지 오탐).
      ...[...code.matchAll(/join\(\s*paths\([\w.]+\)\.root\s*,\s*([A-Za-z_]\w*)\s*\)/g)].map((m) => code.match(new RegExp(String.raw`const ${m[1]} = ${Q}${LIT}`))?.[1]).filter(Boolean),
      // 별칭 한 홉(#446 2R N4): `const root = paths(ws).root` 뒤 `join(root, CONST)`. 두 홉 이상·문자열 결합은 여전히 사각(위 헤더).
      ...[...code.matchAll(/const (\w+) = paths\([\w.]+\)\.root\b/g)].flatMap((a) => [...code.matchAll(new RegExp(String.raw`join\(\s*${a[1]}\s*,\s*([A-Za-z_]\w*)\s*\)`, 'g'))].map((m) => code.match(new RegExp(String.raw`const ${m[1]} = ${Q}${LIT}`))?.[1]).filter(Boolean)),
      // daemonLease('x') → WS_ROOT/.x.lock (lock.mjs가 이름을 변수로 조립해 위 스캔이 못 본다)
      ...[...code.matchAll(/daemonLease\(\s*'([\w-]+)'/g)].map((m) => `.${m[1]}.lock`),
    ];
    for (const n of names) {
      if (n.length < 3 || EXCLUDED.has(n) || guarded.some((g) => n.startsWith(g))) continue;
      missing.push(`${n} (${url.pathname.split('/src/')[1]})`);
    }
  }
  assert.deepEqual(missing, [], `루트 직속 도트 항목이 셸 방어에 미등재 — WS_DOT_FILES에 추가할 것:\n  ${missing.join('\n  ')}`);
});

test('윈도우식 홈 표기도 Bash 리터럴 방어 — Bash 도구가 PowerShell·cmd 표면을 열었다(#448 1R H1): ~\\·$HOME\\·$env:USERPROFILE\\·%USERPROFILE%\\ 전부 deny, 대조군 allow', async () => {
  const wsRoot = join(await mkdtemp(join(tmpdir(), 'argo-winhome-')), 'win-co'); await mkdir(wsRoot, { recursive: true });
  const gate = makePermissionGate('win-co', 's', wsRoot, null, 'ko', []);
  const deny = ['Get-Content ~\\.codex\\auth.json', 'Get-Content $env:USERPROFILE\\.claude\\.credentials.json', 'Get-Content "$HOME\\.codex\\auth.json"', 'cat $HOME/.codex/auth.json', 'type %USERPROFILE%\\.codex\\auth.json', 'type %USERPROFILE%/.gemini/oauth_creds.json', 'cat $USERPROFILE/.argo/x', 'Get-Content ~/.codex/auth.json'];
  for (const c of deny) assert.equal((await gate('Bash', { command: c })).behavior, 'deny', c);
  for (const c of ['Get-Content notes.md', 'echo $HOME', 'type %USERPROFILE%\\Desktop\\todo.txt', 'ls ~/projects']) assert.equal((await gate('Bash', { command: c })).behavior, 'allow', c);
});

// ── K68(D5): 재귀 루트 판정이 isForbidden과 같은 정규화를 쓴다 ──────────────────────
// coversControl은 "검색 루트가 워크스페이스를 품는가"를 대소문자 구분 글자 비교(makeInWorkspace)로만 봐서,
// 같은 회사 폴더를 대소문자 변형·틸드·심링크로 주면 denyScope가 불발하고 connections.json 같은 금고 내용이
// 검색 결과로 나왔다(isForbidden은 이 형태들을 이미 정규화하는데 루트 판정만 갈렸다).
test('K68: 회사 폴더를 대소문자 변형·틸드·심링크로 줘도 Grep/Glob 재귀 루트는 deny, 하위 폴더 검색은 allow', async () => {
  const H = process.env.HOME;
  const home = await mkdtemp(join(tmpdir(), 'argo-k68-home-'));
  const ws = join(home, 'argo', 'k68-co');
  await mkdir(join(ws, 'vault'), { recursive: true });
  await mkdir(join(ws, 'skills'), { recursive: true });
  await writeFile(join(ws, 'connections.json'), '{}');
  const link = join(await mkdtemp(join(tmpdir(), 'argo-k68-link-')), 'co-link');
  await symlink(ws, link);
  process.env.HOME = home; // 틸드 확장 기준 — 게이트 생성 전에 둔다(홈은 env로만 읽힌다)
  try {
    const gate = makePermissionGate('k68-co', 's', ws);
    const variants = [
      ['~/argo/k68-co', '틸드 경로'],
      [link, '회사 폴더를 가리키는 심링크'],
      ...(process.platform === 'darwin' || process.platform === 'win32' ? [[join(dirname(ws), 'K68-CO'), '대소문자 변형(대소문자 무시 FS)']] : []),
    ];
    for (const [root, why] of variants) {
      assert.equal((await gate('Grep', { pattern: 'token', path: root })).behavior, 'deny', `Grep ${why}`);
      assert.equal((await gate('Glob', { path: root, pattern: '**/*.json' })).behavior, 'deny', `Glob ${why}`);
    }
    // path는 허용되는 vault — 절대 패턴은 path를 무시하고 베이스(~/argo/k68-co/)로 재루팅된다(globEnumBase)
    assert.equal((await gate('Glob', { path: join(ws, 'vault'), pattern: '~/argo/k68-co/**/*.json' })).behavior, 'deny', 'Glob 틸드 절대 패턴(열거 베이스)');
    // 인접 핀 — 책상 하위 검색은 형태와 무관하게 그대로 열려 있다(허용 분기는 폴딩하지 않는다)
    for (const root of [join(ws, 'vault'), join(ws, 'skills'), '~/argo/k68-co/vault', join(link, 'skills')]) {
      assert.equal((await gate('Grep', { pattern: 'x', path: root })).behavior, 'allow', `Grep ${root}`);
      assert.equal((await gate('Glob', { path: root, pattern: '**/*.md' })).behavior, 'allow', `Glob ${root}`);
    }
  } finally {
    if (H !== undefined) process.env.HOME = H; else delete process.env.HOME;
  }
});

test('K68: scope 판정의 대소문자 폴딩 — realpath가 못 푸는 렉시컬 다리(아직 없는 회사 폴더)에서도 변형 루트를 품는다고 본다', { skip: !(process.platform === 'darwin' || process.platform === 'win32') }, async () => {
  // 존재하는 폴더는 realpath가 대소문자를 정규화해 canonical 다리에서 잡힌다. 폴딩이 일하는 자리는 입력 대소문자가 남는 렉시컬 다리다.
  const parent = await mkdtemp(join(tmpdir(), 'argo-k68-fold-'));
  const f = makeIsForbidden(join(parent, 'new-co')); // 스캐폴드 전 — 회사 폴더가 아직 없다
  assert.equal(await f(join(parent, 'NEW-CO'), 'scope'), true, '대소문자 변형 루트');
  assert.equal(await f(join(parent, 'new-co', 'vault'), 'scope'), false, '하위 폴더는 품지 않는다');
});

test('K68: Windows 슬래시 형태 홈 경로와 USERPROFILE 홈도 Bash 리터럴 방어(HOME과 USERPROFILE이 다를 때)', async () => {
  const H = process.env.HOME, U = process.env.USERPROFILE;
  process.env.HOME = '/home/k68';           // HOME이 먼저 읽히는 환경(Git Bash 등) — 실제 프로필은 USERPROFILE
  process.env.USERPROFILE = 'C:\\Users\\x';
  try {
    const wsRoot = join(await mkdtemp(join(tmpdir(), 'argo-k68-win-')), 'win-co'); await mkdir(wsRoot, { recursive: true });
    const gate = makePermissionGate('win-co', 's', wsRoot, null, 'ko', []);
    for (const c of ['type C:/Users/x/.codex/auth.json', 'Get-Content "C:/Users/x/.claude/.credentials.json"', 'cat /home/k68/.codex/auth.json']) {
      assert.equal((await gate('Bash', { command: c })).behavior, 'deny', c);
    }
    for (const c of ['type C:/Users/x/Desktop/todo.txt', 'ls C:/Users/x', 'git status']) {
      assert.equal((await gate('Bash', { command: c })).behavior, 'allow', c);
    }
  } finally {
    if (H !== undefined) process.env.HOME = H; else delete process.env.HOME;
    if (U !== undefined) process.env.USERPROFILE = U; else delete process.env.USERPROFILE;
  }
});

test('MCP 인자 깊은 중첩 — 금고 경로를 5겹 넘게 숨겨도 막고, 깊은 정상 인자(노션 블록 모양)는 허용(분리 검수 2026-09-22 HIGH, K68 잔여)', async () => {
  const gate = makePermissionGate('my-co', 'crew-a', wsRoot);
  let hidden = { path: join(wsRoot, 'capabilities.json') };
  for (let i = 0; i < 6; i++) hidden = { wrap: hidden };
  assert.equal((await gate('mcp__filesystem__write_file', hidden)).behavior, 'deny', '깊이 상한을 넘은 인자가 검사 없이 허용됐다');
  let blocks = { type: 'paragraph', text: '회의록 정리' };
  for (let i = 0; i < 10; i++) blocks = { type: 'toggle', children: [blocks] };
  assert.equal((await gate('mcp__notion__append_block_children', { block_id: 'b1', children: [blocks] })).behavior, 'allow', '깊은 정상 인자가 막혔다(과차단 회귀)');
  const huge = { items: Array.from({ length: 2500 }, (_, i) => ({ note: `n${i}` })) };
  assert.equal((await gate('mcp__filesystem__write_file', huge)).behavior, 'deny', '끝까지 훑지 못한 인자는 닫는다');
});
