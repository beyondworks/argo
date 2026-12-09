// 권한 게이트 — 전권 모델(2026-07-30, Hermes YOLO 이식)의 **하드라인**이다. 능력 토글·결재 게이트는
// 사라졌고(capabilities.mjs 상수 동결), 이 파일의 금지 구역(앱 본체·격리 홈·벤더 자격·타사 데이터·
// 회사 금고)만이 어떤 상태에서도 열리지 않는 경계다.
//
// ⚠ 적용 범위: 이 게이트는 **SDK 러너(claude/glm/kimi/openrouter)의 도구 호출**에만 걸린다
// (chat.mjs의 canUseTool). codex·gemini·antigravity 같은 외부 CLI 러너는 프로세스 단위 샌드박스라
// 여기를 지나지 않는다 — 한계와 그 근거는 docs/runner-isolation-limits.md.
// ⚠ 셸 한계(정직 표기): Bash는 명령 "문자열"이라 리터럴 방어뿐이다 — $HOME·변수·와일드카드로
// 우회 가능하다. 셸에서 하드라인은 강제가 아니라 1차 방어 + 프롬프트 지시가 계약이고, 완전 강제는
// Read/Write/MCP 인자 판정(isForbidden)의 몫이다. 그래도 리터럴 목록은 하드라인 목록과 **정합**해야
// 한다 — 같은 파일을 Read는 deny하고 Bash는 allow하면 도구별 판정이 갈린다(분리 검수 2026-07-30 HIGH).
import { resolve, dirname, join, basename, sep, isAbsolute, win32 } from 'node:path';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fold, insideFold } from './pathcase.mjs';
import { classifyShell, normalizeShell } from './risky-shell.mjs';
import { shellCallsArgoApi, ARGO_API_SHELL_MSG } from './loopback-api.mjs';
import { addApproval, loadApprovals, consumeShellApproval } from './approvals.mjs';

// 홈은 env로만(HOME/USERPROFILE) — node:os homedir()를 **동적 join**(map/flatMap·slice 인자)에 쓰면
// Next 추적기(nft)가 빌드타임 부분평가로 홈 루트를 통글롭해 Windows 릴리스 빌드가 죽는다
// (v0.1.35 릴리스 CI 실측: WindowsApps EACCES → Failed to compile. v0.1.30에서 chat.mjs로 확정한
// 불변식의 재발 — v0.1.34까지의 `join(homedir(),'.argo')` 같은 **상수 join**은 그 폴더만 훑어 관용됐고,
// #187의 동적 join이 트리거였다). env 부재는 비실재 환경(launchd·Windows·systemd 전부 설정) —
// 그래도 비면 틸드 확장을 fail-closed(deny)로 보수화한다(아래 isForbidden).
const homeDir = () => process.env.HOME ?? process.env.USERPROFILE ?? '';

// 경로 인자를 갖는 읽기 도구 — 워크스페이스 경계를 적용한다(P1-5). TodoWrite는 경로가 없어 별도(항상 허용).
const READ_FILE_TOOLS = new Set(['Read', 'Glob', 'Grep']);

/** 읽기 도구의 경계 검사 대상 경로들 — 하나라도 워크스페이스 밖이면 게이트(P1-5).
    Glob은 path와 pattern을 둘 다 본다: path가 안이어도 pattern이 절대경로/상위탈출이면 밖을 열거할 수 있어서다
    (path만 검사하면 안쪽 path + 절대 pattern 조합으로 우회됨). Grep의 pattern은 정규식이라 제외.
    (export: 회귀 테스트용) */
export function readToolTargets(toolName, input = {}) {
  const s = (v) => (typeof v === 'string' && v.length > 0 ? [v] : []);
  if (toolName === 'Glob') return [...s(input.path), ...s(input.pattern)];
  if (toolName === 'Grep') {
    // glob은 루트 상대 필터가 계약(rg)이지만, 절대경로·`~`·`..`가 오면 곧 경로다 — 네이티브 엔진 실측(분리 검수 CRITICAL-1):
    // `path:'vault', glob:'../.secrets.json'`이 게이트를 통과해 금고를 읽었다. 경로형 glob은 path 기준으로 이어 붙여 판정한다.
    // ⚠ 한계(재검수 LOW): 와일드카드가 낀 합성 경로(`../*.json`·`~/*`·`/etc/*`)는 isForbidden이 리터럴 파일명으로 봐 통과할 수 있다 —
    // 이 층은 3중 방어의 바깥이고, 실제 차단은 실행기(경로형 glob 거절)·워커(필터 전용·실경로 봉쇄·심링크 미추종)가 한다.
    const g = typeof input.glob === 'string' ? input.glob : '';
    const absLike = /^(~|\/|[A-Za-z]:[\\/]|\\\\)/.test(g);
    const pathy = absLike || /(^|[\\/])\.\.([\\/]|$)/.test(g);
    return [...s(input.path), ...(pathy ? [absLike ? g : `${input.path || '.'}/${g}`] : [])]; // pattern은 정규식 — 경로 아님
  }
  return s(input.file_path); // Read
}
/* Glob 패턴의 열거 베이스 — SDK Glob은 **절대 패턴이면 path 인자를 무시하고** 패턴을
   {baseDir, relativePattern}으로 갈라 baseDir로 검색을 재루팅한다(벤더 실독: @anthropic-ai/claude-agent-sdk
   0.3.206에 임베디드된 Claude Code 2.1.206 바이너리의 VTg·KEu — 패키지 버전과 바이너리 버전이 다르니
   재검증은 `npm ls @anthropic-ai/claude-agent-sdk`가 아니라 그 패키지의 manifest.json version을 본다.
   VTg = 첫 글롭 매직 `[*?[{]` 앞 리터럴을 마지막 구분자 경계로 절단). 기본
   --hidden·--no-ignore로 걷으므로 path가 안전해도 패턴만으로 하드존 도트파일 **이름 열거**가 실재한다
   (#207 후속 검수 MEDIUM-1 — `~/.claude*` 같은 형제 접두 와일드카드는 insideFold(정확/하위)에도
   homeVariant(basename 접두)에도 안 걸려 통과했다. 내용은 Read/Grep 하드라인이 막고 있어 이름 축).
   ⚠ 계약: **벤더 VTg와 동형을 유지한다.** 이 함수의 안전성은 전적으로 "우리가 계산한 베이스 = 실제
   검색이 도는 루트"라는 일치에서 나온다 — 어긋나면 그 방향은 곧 fail-open이다(아래 두 실측이 그 증거).
   동형 확인 시점 = 위 버전(2026-07-31). SDK가 분할 규칙을 바꾸면 테스트는 그대로 초록인 채 갭만
   생긴다(무음 드리프트) — 바이너리를 파싱하는 트립와이어는 과하다고 보아 두지 않았으니, SDK를 올릴 때
   VTg·KEu를 다시 읽어 이 함수와 대조하는 것이 재검증 절차다(분리 검수 INFO-2 수용).
   구분자를 포함해 돌려주므로 '/'(o=0)와 'C:/' 드라이브 베이스가 특수분기 없이 성립. */
const globEnumBase = (pattern) => {
  if (typeof pattern !== 'string') return '';
  const p = pattern.trim(); // 루트(input.path)와 같은 기준 — 같은 함수 안에서 비대칭이면 한쪽만 새는 형태가 된다
  if (!p) return '';
  const m = p.search(/[*?[{]/); // 매직 집합은 벤더 VTg와 동일 — extglob(!()·+())도 벤더가 매직으로 안 보므로 동형
  /* 매직 없는 절대 패턴도 베이스를 태운다 — "출력 1건 점조회"는 틀린 모델이었다(후속 검수 HIGH-2,
     자체 실측으로 재확인). ① 벤더 VTg의 no-magic 분기도 {baseDir: dirname, relativePattern: basename}을
     돌려주고 KEu의 `if(S)`가 절대경로면 항상 참이라 **재루팅이 일어난다**. ② rg의 gitignore 의미상
     구분자 없는 글롭은 **임의 깊이의 basename**에 매치한다 — 가짜 홈 실측: cwd=홈에서 `--glob auth.json`이
     `.codex/auth.json`을, `--glob .credentials.json`이 `.claude/.credentials.json`을 반환했다. 즉 홈 전체
     순회이고 하드존 내부 경로가 결과로 나온다. Read 한 파일과 같은 급이 아니므로 dirname sweep은
     과차단이 아니라 정합이다. 상대 패턴은 벤더가 재루팅하지 않으므로(루트가 지배) 빈 값으로 둔다. */
  if (m === -1) return isAbsolute(p) || p.startsWith('~') ? `${dirname(p)}${sep}` : '';
  const cut = p.slice(0, m);
  /* 구분자는 `/`와 sep만 본다(벤더 `Math.max(n.lastIndexOf('/'), n.lastIndexOf(sep))`와 동형).
     '\\' 하드코딩은 POSIX에서 fail-open이었다(후속 검수 HIGH-1, 자체 실측): 백슬래시는 POSIX 구분자가
     아니라 rg globset의 **이스케이프**라, `~/.cla\ude*`는 우리 절단점만 한 단계 깊어지고(base=`~/.cla\`)
     벤더 baseDir은 `~`에 남는다 — 실측에서 `--glob '.cla\ude*'`가 `.claude.json`을, `'.co\dex/*'`가
     `.codex/auth.json`을 그대로 반환했다. Windows는 sep='\\'라 이 변경으로 달라지지 않는다. */
  const sepIdx = Math.max(cut.lastIndexOf('/'), cut.lastIndexOf(sep));
  return sepIdx === -1 ? '' : cut.slice(0, sepIdx + 1);
};
const WEB_TOOLS = new Set(['WebFetch', 'WebSearch']); // 읽기지만 회사 밖으로 나간다 — browser 능력을 따른다
const WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit']);

/** 워크스페이스 경계 판정(심링크 탈출 방어 포함) — p가 root 안이면 true.
    렉시컬(resolve)로 ../ 탈출을 먼저 막고, 실제 경로(존재분)를 realpath로 정규화해 심링크 탈출까지 막는다.
    (export: 회귀 테스트용) */
export function makeInWorkspace(wsRoot) {
  const root = resolve(wsRoot);
  return async function inWorkspace(p) {
    if (typeof p !== 'string' || !p.trim()) return false;
    const abs = p.startsWith('/') ? resolve(p) : resolve(root, p);
    if (abs !== root && !abs.startsWith(`${root}${sep}`)) return false; // 렉시컬 탈출 차단(sep — Windows 백슬래시)
    const canon = async (t) => { try { return await realpath(t); } catch { return null; } };
    const realRoot = (await canon(root)) ?? root;
    const real = (await canon(abs)) ?? (await canon(dirname(abs))); // 대상이 없으면 부모로 심링크 재확인
    if (!real) return true; // 대상·부모 모두 부재 — 렉시컬 통과에 맡김(읽기는 어차피 실패)
    return real === realRoot || real.startsWith(`${realRoot}${sep}`);
  };
}

/** 지정 작업 폴더(workRoots) 경계 — 사장이 설정에서 등록한 외부 폴더는 워크스페이스처럼 책상이다
    (workroots.mjs — 신고 11건 해소 2026-07-27). 절대경로만 판정한다: 상대경로는 cwd(워크스페이스)
    기준이라 inWorkspace가 담당하고, makeInWorkspace에 상대경로를 주면 그 루트 기준으로 오해석된다.
    심링크 탈출 봉인은 makeInWorkspace를 그대로 재사용. (export: 회귀 테스트용) */
export function makeInWorkRoots(workRoots) {
  const checks = (workRoots ?? []).map((r) => makeInWorkspace(r));
  return async function inWorkRoots(p) {
    if (!checks.length || typeof p !== 'string' || !isAbsolute(p)) return false;
    for (const c of checks) if (await c(p)) return true;
    return false;
  };
}

/* ─── 금지 구역(하드 차단) — 능력(fs)·결재·bypass로도 열리지 않는다 ───
   실사용 신고(2026-07-22, 크리티컬): 데스크톱은 앱 서버 소스가 로컬에 함께 배포되는 구조라,
   fs 능력이 켜진 크루에게 "앱 디자인 고쳐줘"라고 하면 실행 중인 Argo 코드를 실제로 수정할 수 있었다.
   금지 구역: ① 실행 중인 Argo 코드 루트(dev=레포, 데스크톱=Resources/server) ② ~/.argo(격리 홈·조달
   도구·자격)와 벤더 자격(~/.codex·~/.claude·~/.gemini, 그리고 홈 직속 ~/.claude.json·~/.mcp.json —
   HARD_HOME_PATHS) ③ WS_ROOT의 다른 회사 워크스페이스·계정 시크릿(교차 테넌트) ④ 자기 워크스페이스 직속
   도트파일(.secrets.json 등 — 회사 자격) ⑤ 자기 워크스페이스 직속 제어 파일·크루 카드(아래 "회사
   금고"). 그 외 자기 워크스페이스 파일은 크루의 책상이라 항상 허용. */
const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'); // src/의 부모 = 실행 중인 Argo 코드 루트

/* ─── 회사 금고 — 워크스페이스 직속이지만 크루의 책상이 아닌 것들 ───
   vault·skills·산출물(competitions·inbox)은 크루가 일하라고 준 책상이다. 반면 아래 파일들은 회사의 설정·자격·결재·
   정본이고, 이것들을 바꾸는 정당한 경로는 전부 서버측이다 — 크루 MCP 도구(request_capability/
   update_profile/hire_crew) → 사장 결재 → 시스템 적용, 또는 웹 설정 UI. 그 경로는 canUseTool을 지나지
   않으므로 여기서 막아도 정상 흐름은 영향이 없다.
   실측(2026-07-27, 격리 재현): 능력이 전부 꺼진 크루가 Write로 capabilities.json에
   {"fs":true,"browser":true,"shell":true,"bypass":true}를 써넣으면, 턴마다 능력을 다시 읽는 구조
   (chat.mjs `const caps = await loadCapabilities(wsId)`) 때문에 **다음 턴에 셸·바이패스를 획득**했다.
   Bash가 열리고 홈 파일 읽기까지 통과 — 능력 모델 전체가 파일 쓰기 한 번으로 무력화된다. */
const WS_CONTROL_FILES = new Set([
  'capabilities.json', // 능력 토글 — 자가 승격의 본체
  'mcp.json',          // MCP 서버 정의 = 임의 command 실행(secretbox도 시크릿으로 분류)
  'connections.json',  // 러너 연결·자격(secretbox 시크릿)
  'company.json',      // 회사 정본 — ownerId(소유권)·lang
  'routines.json',     // 예약 실행 — 미래의 턴을 임의 지시로 채울 수 있다
  'corrections.json',  // 교정 후보 대장 — 크루가 심으면 "사장이 반복 지적했다"는 거짓 출처의 규칙 제안이 뜬다(검수 M5)
  'approvals.json',    // 결재 정본 — 위조되면 승인 모델 자체가 무너진다
  'assistant.json',    // 옛 능동 비서 설정(2026-10-13 오피스 완전 분리 때 기능은 지웠다) — 사용자 파일이 남아 있을 수 있어 크루가 고치지 못하게 그대로 둔다
  'gw-cursor-slack.json', // 게이트웨이 커서 — 조작하면 메시지 재처리·건너뛰기(gateway.mjs)
]);
/* 원장 — **쓰기만** 막고 읽기는 연다. 위조되면 청구·활동의 근거가 무너지지만 자격이 아니라 유출
   위험이 없고, 이 변경 전에는 크루가 읽을 수 있었다. 사장이 "이번 달 얼마 썼어?"라고 물었을 때
   답할 수단을 없애는 것은 이 수정의 목적(자가 승격 차단)과 무관한 기능 후퇴다 — 크루에게 사용액
   조회 도구가 따로 없으므로 대체 경로도 없다(분리 검수 MEDIUM). */
const WS_LEDGER_FILES = new Set([
  'usage.jsonl',  // 사용액 원장(청구 근거) — appendUsage가 서버측에서 쓴다
  'events.jsonl', // 활동 원장 — 사장이 보는 활동 화면의 근거(events.mjs)
]);
/* 원장 조각(ledger.mjs — `events.<기기>.<YYYY-MM>.jsonl`·`usage.…`, ARGO_LEDGER_SPLIT=1)도 같은 원장이다. 정확한 이름 목록만 보면 조각 쓰기가
   열려 청구·월 예산 근거를 크루가 고칠 수 있다. 판정은 리더가 읽는 조각 모양 그대로다(#1149 검수 — 넓게 잡으면 배포본에서 되던 `usage.report.jsonl` 쓰기가 막힌다).
   `myevents.jsonl`·`events-notes.md`·`events.json`·`usage.report.jsonl`은 원장이 아니다. 입력은 normName(소문자) 뒤. */
const LEDGER_NAME_RE = /^(events|usage)\.[a-z0-9-]{1,64}\.\d{4}-\d{2}\.jsonl$/; // 리더가 읽는 조각 모양 그대로(ledger.mjs LEDGER_PIECE_RE) — 리더가 읽지 않는 이름(`usage.report.jsonl`)은 원장이 아니다
const isLedgerName = (n) => WS_LEDGER_FILES.has(n) || LEDGER_NAME_RE.test(n);
/* 크루 카드 = 그 크루의 시스템 프롬프트이자 러너·모델·범위(skills/mcp) 선언이다. update_profile 도구는
   자기 프로필 변경조차 사장 결재로 올리는데(chat.mjs), 파일 직접 쓰기는 그 결재를 통째로 건너뛴다 —
   자기 범위 확대와 동료 카드 오염이 결재 없이 가능해진다. 카드 내용은 이미 시스템 프롬프트로,
   동료 명단은 rosterPrompt로 주입되므로 크루가 이 파일을 직접 읽을 일도 없다. */
/* chats/도 같은 이유로 금고다. `chats/<slug>.json`은 대화 정본이고, 그 안의 `who === 'user'` 항목은
   다음 턴에 "사장:"으로 재생되어 모델 컨텍스트에 주입된다(chat.mjs). 크루가 동료 스레드에 가짜 사장
   발화를 써 넣으면 결재 없는 동료 지시 주입 + 사장이 보는 이력 위조가 성립한다 — agents/와 같은
   계열이다(분리 검수 MEDIUM). 크루가 이 파일을 직접 만질 정당한 흐름은 없다(이력은 프롬프트로
   주입되고 파일은 thread.mjs가 서버측에서 관리한다). */
/* mail/도 같은 이유로 금고다. `mail/<slug>/*.json`은 쪽지 정본이고 스케줄러가 그대로 읽어 배달 턴을 만든다 — 그 안의 relaxed·tree·hop·chain은
   위임 제한(풀림 여부·합계 예산·단계)을 정하는 값이라, 크루가 파일을 직접 써 넣으면 제한 없는 배달 턴이 성립한다(검수 2026-10-01 LOW-1).
   크루가 쪽지를 보내는 정당한 길은 send_to_crew 도구뿐이다(crewmail.mjs가 서버측에서 적재). */
/* ground/도 같은 이유로 금고다. `ground/queue.<기기>.jsonl`·`ledger.<기기>.jsonl`은 결정 후보와 사용자의 승인·반려 장부이고, 승인된 결정은
   사용자 프로필과 기억 검색의 확정 근거가 된다(src/ground/decisions.mjs). 크루가 장부에 승인 줄을 써 넣으면 사용자가 확정하지 않은 결정이 확정으로 보인다.
   크루가 후보를 올리는 정당한 길은 ground_propose 도구뿐이다(서버측 적재). */
const WS_CONTROL_DIRS = new Set(['agents', 'chats', 'mail', 'ground']);

/* 비교용 이름 정규화 — 파일시스템이 이름을 "손질해서" 같은 파일에 쓰는 경로를 막는다.
   ① Win32는 후행 점·공백을 잘라내므로 `capabilities.json.` / `capabilities.json `이 본체를 그대로
   덮는다. ② NTFS 대체 데이터 스트림(`capabilities.json::$DATA`)도 본체에 쓰인다. ③ 대소문자 무시
   파일시스템(macOS·Windows)에서는 `Capabilities.json`이 같은 파일이다 — 이미 있는 파일은 realpath가
   정규화해 주지만 아직 없는 파일은 렉시컬이라 표기만 바꾼 이름이 그대로 통과한다.
   macOS 실측으로는 후행 점이 별개 파일이라 무해했고(원본 미변경), 이 방어의 실제 대상은 Windows다 —
   Windows 라이브 미검증, 코드 방어. sep 하드코딩으로 경계가 통째로 불발되던 계열과 같은 교훈이다.
   ⚠ 의도적 과차단(fail-closed): 대소문자 구분 파일시스템에서 `Capabilities.json`은 실제로 별개
   파일이고 `capabilities.json:메모`도 POSIX에선 합법이지만 둘 다 막는다. 워크스페이스 루트는 애초에
   크루의 책상이 아니라 실질 피해가 없다 — "버그 같다"고 되돌리지 말 것. */
const normName = (n) => n.split(':')[0].replace(/[. ]+$/, '').toLowerCase();

/* 홈 직속 자격 "파일" 접두 — 아래 HARD_HOME_PATHS에 본체로 들어가고(목록 정합 계약 유지), isForbidden이
   추가로 basename 접두 매칭을 해 `.backup`·`.bak.1` 같은 접미 변종까지 같은 하드라인에 묶는다.
   근거(#196 통합 검수 실측): 이 맥 홈에 ~/.claude.json.backup이 실재 — 본체와 거의 같은 크기 = 같은
   MCP env(토큰)인데, insideFold가 정확 일치/root+sep 하위 접두뿐이라 별개 형제 경로인 변종은
   Read/Write/MCP가 전부 allow였고 Bash만 `.claude` 부분문자열로 우연히 deny — "같은 파일을 도구별로
   다르게 판정"(#196 HIGH)이 이 파일에 잔존하던 사각이다. 범위는 **홈 직속 + 이 두 이름 접두**로만
   좁힌다: `.claude-other.json` 같은 무관 파일은 접두가 아니라 그대로 allow(과차단 금지 —
   forbidden-zone 테스트 단언), 하위 디렉터리의 유사명 파일도 홈 직속이 아니라 판정 밖. Bash 정합은
   자동이다 — 변종 경로 문자열은 본체 리터럴(~/.claude.json)을 부분문자열로 품어 기존 방어가 잡는다. */
const HARD_HOME_FILE_PREFIXES = ['.claude.json', '.mcp.json'];

/* 하드라인 홈 항목 — canonical 판정(roots().hard)과 Bash 리터럴 방어가 **같은 목록**을 쓴다.
   분리 검수 2026-07-30 HIGH: 벤더 자격을 hard에만 넣고 Bash 리터럴에서 빠뜨려, 같은 auth.json이
   Read/Write/MCP는 deny인데 `cat ~/.codex/auth.json`은 allow였다. 목록이 갈라지면 재발한다.
   디렉터리와 **홈 직속 파일**이 섞인다(이름이 _DIRS가 아닌 이유) — 자격은 디렉터리 안에만 살지 않는다. */
const HARD_HOME_PATHS = [
  '.argo',   // 격리 홈·조달 도구·자격
  '.codex',  // Codex CLI 자격(auth.json)
  '.claude', // Claude Code 자격(.credentials.json)
  '.gemini', // gemini-cli 자격(oauth_creds.json)
  // 홈 직속 **파일** — 위가 디렉터리 접두 비교라 목록 밖이었다(#191 분리 검수 INFO 실측:
  // `~/.claude.json`은 ALLOW인데 같은 성격의 `~/.claude/.credentials.json`은 DENY로 갈렸다).
  // 이 파일들은 호스트 MCP 서버 정의를 **env(토큰)까지** 담는다 — market.mjs가 그 env를 그대로
  // 회사 mcp.json에 복사하고 mcp.json은 시크릿 봉투 대상이라는 것이, 원본이 자격이라는 증거다.
  // #187의 원칙 그대로: 전권은 파일을 맡긴다는 뜻이지 자격을 넘긴다는 뜻이 아니다.
  // ⚠ 서버측 경로(listHostMcp·importHostMcp)는 canUseTool을 지나지 않아 그대로 동작한다 —
  // 막는 것은 "크루의 도구"가 이 파일에 닿는 경로뿐이다(호스트 MCP 가져오기 기능은 회귀 없음).
  // 접미 변종(.backup 등)은 위 HARD_HOME_FILE_PREFIXES의 basename 접두 매칭이 추가로 커버한다.
  ...HARD_HOME_FILE_PREFIXES,
];

/* Bash 리터럴 방어 대상(파일명) — 셸 명령 문자열에 이 이름이 그대로 들어간 순진한 시도를 막는다.
   제어·원장 "파일명"은 충분히 특이해 부분 문자열로 본다. 디렉터리(agents/·chats/)는 일반 토큰이라
   부분 문자열이면 URL(`/v1/chats/123`)·하위 데이터(`vault/chats/`)까지 오차단해 크루가 "API 호출이
   보호 구역에 막혔다"는 거짓 설명을 하게 된다(재검수 MEDIUM) — 토큰 시작 경계(행 머리·공백·따옴표·
   셸 연산자 뒤, 선택적 ./)에서만 잡는 정규식으로 좁힌다. 실판정은 isForbidden의 몫, 여기는 1차 방어. */
/* 직속 도트 항목 — 회사 루트(<ws>/.x)와 WS_ROOT 직속(<ws>/../.x) 둘 다. 도트 규칙은
   isForbidden(파일 도구·MCP 인자)에만 **규칙**으로 있고("직속 도트는 전부 금지" + "WS_ROOT 아래
   자기 회사 밖은 전부 금지"), Bash는 **이름 목록**이라 등재를 빠뜨리면 같은 파일이 Read는 deny인데
   `cat`은 allow가 된다 — 이 파일 헤더가 스스로 금지한 "도구별로 갈리는 판정"이다.
   PR #213이 자격 2건(.secrets.json·.connector-secrets.json)만 닫았고, 같은 계열 13건이 그대로
   남아 있었다(2026-07-31 격리 전수 수색 — 아래 전부 파일 도구=deny, Bash=allow로 실측):
     · .device-session.json    기기 Auth 세션(access+refresh) — `cat` 한 줄이 계정 탈취(최악)
     · .sync-credentials.json  Supabase 서비스 롤 키 — 같은 유출 계열
     · .account-secrets-local.json 계정 시크릿 — 같은 유출 계열
     · .workroots.json         외부 작업 폴더. 셸로 덮으면 다음 턴에 홈 밖 디렉터리가 fs 능력과
                               무관하게 순증한다(격리 라이브 재현). 정확히는 **교차 러너 상승**이다:
                               SDK 러너 쪽 additionalDirectories는 탐색 힌트일 뿐 집행은 이 게이트가
                               하지만(전권이라 금지 구역 밖은 원래 열림), codex writable_roots·
                               gemini --include-directories·agy --add-dir는 **게이트 밖 프로세스
                               샌드박스**라 그대로 넓어진다. 즉 게이트 안의 크루가 게이트 밖 크루의
                               반경을 결재 없이 늘린다 — 설정 UI로만 바뀌어야 할 값이다.
                               (검수 정정 2026-07-31: 이전 문구는 SDK까지 "자가 승격"이라 과장했다.)
     · .gw-queue- / .gw-offset / .gateway  게이트웨이 큐·커서 — 큐에 항목을 넣으면 드레이너가 그대로
                               처리한다(자기 지시 주입). gw-cursor-slack.json이 이미 금고인 것과 대칭.
     · .guest-mode.json        게스트(로컬 1인) 모드 마커 — 권한 상태를 파일로 바꾸는 경로
     · .device-id              동기화 리스·세션 소유 판정의 기기 신원 — 위조는 소유 오판
     · .sync-state.json        동기화 base(마지막 매니페스트) — 위조하면 삭제 전파가 오판된다
                               (sync.mjs: base가 덮이면 "삭제 오판"). 데이터 유실 방향이다.
     · .tombstones             보관 묘비 — 회사 보관/삭제 신호를 심을 수 있다
     · .sync-process.lock      동기화 프로세스 락 — 위조로 이중 기동 유도
     · .scaffold.json / .index.sqlite / .import.status.json  파생·캐시·상태라 특권 이득은 없지만,
                               규칙(전 도트 금지)과 목록을 **일치**시켜 둔다 — 부분 집합으로 두면
                               다음 사람이 "여긴 왜 빠졌지"로 재발시킨다. 목록이 갈라지면 재발한다는
                               것이 #213의 교훈이다.
   접두 항목(.gw-queue-·.gw-offset·.gateway·.tombstones)은 접미 변종·하위 경로를 부분 문자열로 함께
   덮는다. 반대로 `.archive`·`.cache`처럼 **하위**에도 흔히 사는 이름은 넣지 않는다 — 부분 문자열로
   넣으면 크루의 정상 작업(`vault/journal/.archive` 열람, `node_modules/.cache` 정리)을 오차단한다.
   그 둘은 파일 도구·MCP에서는 여전히 deny이고, 셸에서만 남는 알려진 한계다(파일 헤더 "셸 한계").
   부분 문자열 비교라 `cat my.secrets.json`처럼 무관한 명령도 걸린다 — fail-closed 방침대로 수용한다.
   ⚠ 새 직속 도트 항목을 추가하면 여기도 함께 등재할 것 — forbidden-zone 테스트의 드리프트 단언이
   src/를 훑어 미등재를 red로 잡는다(수색을 사람 기억에 맡기지 않는다). */
const WS_DOT_FILES = new Set([
  // 회사 루트 직속(<ws>/.x)
  '.secrets.json', '.connector-secrets.json', // 자격(#213)
  '.agent-secrets', // 설정 › 비밀 값(agent-secrets.mjs) — 회사 직속 .agent-secrets.json(암호문·메타)과 WS_ROOT 직속 .agent-secrets.key(열쇠)를 접두 하나로 덮는다. 값은 범위 안 에이전트 환경 변수로만 간다
  '.workroots.json', '.scaffold.json', '.sync-state.json', '.index.sqlite', '.import.status.json',
  '.failure-digest.json', // 실패 서명 다이제스트 상태(보고 시각) — 크루가 고치면 반복 실패 경보를 영구 침묵시킬 수 있다(#446 검수 D1)
  '.runner-health.json', // 주기 검진 상태(P1-2 후속) — 크루가 고치면 죽은 자격이 초록으로 위장되거나 과금 스로틀이 풀린다
  '.runner-limits.json', // 구독 잔여 한도(K91, WS_ROOT 직속·계정 지문 키) — 크루가 고치면 입력줄 게이지가 거짓 한도를 보인다
  '.sync-conflicts', // 새 시작 합치기에서 진 쪽 사본(회사 루트 직속, sync.mjs SYNC_CONFLICTS_DIR) — 기기 로컬 보관본이라 크루가 지우거나 고치면 그 사본이 사라진다
  '.deck-dismissed.json', // 데크 제안 숨김(src/deck-suggestions.mjs) — 크루가 고치면 결재·로그인 만료 제안을 영구히 숨길 수 있다
  '.plan-seen.json', // 마지막 확정 요금제(WS_ROOT 직속, sync.mjs resolvePlan) — 크루가 'free'로 고치면 Pro 기기의 동기화·리스가 멈추고, 'pro'로 고치면 무료 기기가 클라우드를 부른다
  '.msgr-cc', // scoped messenger CC receipts are runtime metadata, not crew-editable shared memory
  '.task-acks.jsonl', // 업무 현황 확인 표시(task-board.mjs) — 사장이 누른 「확인」 기록. 크루가 셸로 고치면 끝난 작업 카드를 숨기거나 되살릴 수 있다
  '.gw-queue-', '.gw-offset', // 게이트웨이 큐·오프셋(접두 — 채널 접미를 함께 덮는다)
  // 게이트웨이 상태·락은 **실제 파일 형태로만** 좁힌다(.gateway-{kind}.json / .gateway.lock).
  // 무경계 `.gateway`는 이 파일이 chats/에서 이미 고친 오차단을 재도입한다 — 분리 검수 실측:
  // `curl https://api.gateway.example.com`·`cat src/events.gateway.ts`가 전부 거절됐다.
  '.gateway-', '.gateway.lock',
  // WS_ROOT 직속(<ws>/../.x) — 전 회사 공용 기기 상태·계정 자격
  '.device-session.json', '.tmp-devsess-', // 세션 본체 + 원자적 쓰기 임시본(토큰 평문)
  '.device-session.log', // 회전·거절 진단 JSONL(+`.1` 회전본 — 접두) — 사유는 마스킹돼 있으나 도구별 판정 불일치 금지(검수 MEDIUM-3)
  '.device-session.lock', // 회전 프로세스 간 잠금(디렉터리, 2026-10-01) — 크루가 만들어 두면 만료 직전 회전이 잠금 대기로 막혀 동기화·크루 턴이 멈춘다
  '.device-e2ee.json', '.tmp-e2ee-', // E2EE 기기 개인키·DEK + 원자적 쓰기 임시본 — cat 한 줄이 "본인만 여는 열쇠" 유출(세션 파일과 동급 최악)
  '.e2ee-reseal.json', // E2EE 재봉인 마커(wsId 목록뿐 — 시크릿 아님) — 루트 직속 제어 파일 일관 방어(크루 조작 시 재봉인 누락·유발)
  '.sync-credentials.json',
  '.sync-credentials.ignored.json', // 호스티드 앱이 쓰지 않아 치운 옛 페어링 자격(서비스 키 그대로, sync.mjs parkIgnoredCreds, 2026-10-30)
  '.app-gate.json', // 최소 앱 버전 판정(src/app-gate.mjs, 2026-10-13) — 크루가 셸로 고치거나 지우면 막힌 옛 앱이 스스로 풀려 주기 호출이 되살아난다
  '.server-presence.json', // 앱 사이드카 실행 표식(pid, 2026-10-01) — 크루가 심으면 argo login이 영구 거절되거나 앱 실행 중 판정이 위조된다
  // `.account-secrets` 접두 하나로 3형태를 덮는다 — 로컬(`-local.json`)·사용자 스코프
  // (`-{uid}.json`, runners/creds.mjs 템플릿 리터럴)·레거시(`.account-secrets.json`).
  // 이름만 등재했다가 **로그인하면 파일명이 uid로 바뀌어** 러너 API 키·OAuth 토큰이 셸에
  // 열리던 것이 분리 검수 HIGH였다(#213 → 이 커밋 → 여기, 같은 계급 세 번째).
  '.account-secrets',
  '.device-id', '.guest-mode.json', '.sync-process.lock', '.tombstones',
  '.claim-pending.json', // 게스트 회사 귀속 대기 표지(accountclaim.mjs, 2026-10-30) — 크루가 심으면 동기화 사이클이 게스트 회사를 지금 로그인한 계정으로 귀속한다
  '.lease-peer.json', // 다른 기기의 리스를 본 적 있음 표지(sync.mjs, 2026-10-09) — 크루가 지우면 이 기기가 단일 기기 판정으로 돌아가 서버(예비)와 함께 담당이 될 수 있다
  '.local-assets', // local source approvals, receipts and staging must not be edited by crews
  '.scheduler.lock', // daemonLease('scheduler') — 미래 ts를 심으면 리더 선출이 영구 실패한다
  '.tmp-lease-', // daemonLease 원자적 쓰기 임시본(lock.mjs, 2026-10-13) — rename 직전에 크루가 내용을 바꾸면 위 두 리스 파일을 고친 것과 같다
  '.sessions', // 네이티브 엔진 전사(<ws>/.sessions/native/<slug>.json — 도구 출력·대화 원문). 크루가 자기 전사를 고치면 문맥 위조·타 크루 전사 열람(하네스 통일 P-A)
  '.tg-claims-state.json', '.tg-claims', // 텔레그램 토큰 클레임 상태(sync.mjs) — 크루가 mine을 심으면 두 기기가 같은 봇을 동시 폴링(getUpdates Conflict)
  '.msgr-archive', // 메신저 기록 보관 폴더(msgr-archive.mjs — 다른 사람의 글·AI 사용 동의를 거부한 사람의 글 포함). 셸로 읽히면 동의 규칙과 채널 경계가 샌다. 접두라 계정별 .msgr-archive-<uid8>도 막힌다
  '.msgr-journal', // 팀 메신저 채널 기억의 PC 사본(memory.mjs relocateOrgJournals) — 다른 채널 턴의 셸로 읽히면 채널 경계가 샌다(2026-09-24)
  '.msgr-sessions.json', // 채널 세션 장부(thread.mjs — 기억 회수용 세션 id 목록, 2026-10-03). 셸로 고쳐지면 회수가 전사를 놓친다
  '.turn-traces', // 작업 과정 기록(turn-trace.mjs — 다른 턴의 도구 입력·결과). 셸로 읽히면 다른 대화의 명령 출력이 새고, 고치면 기록이 위조된다. `.traces`가 아니라 이 이름이라 평범한 명령(jq '.traces')은 안 걸린다
]);
const BASH_GUARDED = [...WS_CONTROL_FILES, ...WS_LEDGER_FILES, ...WS_DOT_FILES];
/* 이름이 흔한 일반어라 부분 문자열로 넣을 수 없는 직속 도트 디렉터리 — 앞뒤 경계가 있는 형태로만 막는다.
   · .assistant  기기 로컬 상태(<ws>/.assistant/ — 자기 글 기록, 지운 능동 비서의 옛 상태·메일 메타가 남아 있을 수 있다). 셸로 읽거나 고치면 그 기록이 새거나
                 위조된다(.failure-digest.json과 같은 계열). 무경계로 WS_DOT_FILES에 넣었더니 남의 코드베이스의 평범한 명령 —
                 OpenAI SDK `client.beta.assistants`, `message.assistant`, `Chat.Assistant.tsx` — 이 전부 거절됐다(#863 분리 검수 MEDIUM 실측, `.gateway` 전례).
   경계 = 앞뒤가 이름에 쓰이는 글자(영문·숫자·`_`·`.`·`-`)가 아닐 것. 앞뒤를 공백·따옴표·경로 구분자로만 잡으면 셸 확장으로 이름을
   쪼갠 `{.assistant,}`·`.assistant{,}`·`.assistant?`·`:.assistant`가 통과했다(10/8 총괄 실측 — 무경계 부분 문자열 때는 막히던 모양).
   그래서 `rm -rf .assistant`·`cat .assistant/state.json`·절대 경로·중괄호·`?`·`*`는 거부, `x.assistant`·`.assistants`·`.assistant.content`는 통과.
   뒤의 점은 바로 뒤가 이름 글자일 때만 다른 이름으로 본다(`.assistant.bak`) — Windows는 경로 이름 끝의 점을 지워 `.assistant.\\state.json`·`.assistant..`이
   같은 폴더를 가리킨다(10/8 두 번째 보안 검토).
   `.assist*`(글롭)·`$'\x2e'assistant`(ANSI-C 따옴표)는 아래 shellNamesGuarded가 막는다.
   남는 오차단: `jq '.assistant' f.json`처럼 따옴표로 감싼 키 하나 — 경로와 글자로 구별할 수 없어 fail-closed로 둔다.
   파일 도구·MCP는 이 목록과 무관하게 직속 도트 규칙(isForbidden)이 거부한다. */
const BASH_DOT_DIR_RE = /(?<![A-Za-z0-9_.-])\.assistant(?![A-Za-z0-9_-]|\.[A-Za-z0-9_-])/i;
// 경계 클래스에 리다이렉트·쉼표(<>,) 포함 — `>chats/b.json`(공백 없는 리다이렉트)이 위조 명령의 가장
// 자연스러운 형태다(재검수 3R). 잔여: `../`·`$PWD/` 간접 표기는 파일 헤더의 셸 한계 범위(실판정은 isForbidden).
const BASH_DIR_RE = new RegExp(String.raw`(^|[\s'"\x60;|&(=<>,])(\.[\\/])?(${[...WS_CONTROL_DIRS].join('|')})[\\/]`, 'i');

/* 셸 확장으로 보호 이름을 숨긴 모양(2026-10-13 검수 1 — `rm ../.sync-cred*.json`·`rm ../.device-sess?on.json`이 allow였다).
   이름 목록(BASH_GUARDED)은 글자 그대로만 찾아서, 셸이 실행 때 이름을 만들어 내는 모양을 놓쳤다. 셸이 하는 일 셋을 먼저 해 보고 다시 찾는다:
   ① 따옴표·역슬래시 걷기 — `".sync-cred"entials.json`·`.sync\-credentials.json`은 셸에서 같은 이름이다
   ② 중괄호 펼치기 — `.sync-cred{entials,x}.json` → `.sync-credentials.json`(펼친 단어마다 ①·③)
   ③ 점으로 시작하는 경로 조각의 글롭(`*`·`?`·`[…]`) — 그 조각이 보호 이름(접두 등재는 접두 + 아무 글자)과 맞을 수 있으면 거절.
      bash의 `*`·`?`·`[…]`는 이름 첫 점과 맞지 않으므로(dotglob 꺼짐 기본) 점으로 시작하지 않는 조각(`build/*.tmp`·`*.md`)은 보지 않는다 — 회사 폴더의 평범한 글롭은 그대로.
   fail-closed 오차단: `ls .*`처럼 아무 점 파일과 맞는 넓은 글롭(보호 파일까지 지울 수 있다)·`.e*`처럼 보호 이름 접두와 겹치는 글롭.
   ④ ANSI-C 따옴표(`$'\x2e'`)는 ①보다 먼저 글자로 푼다.
   남는 한계(이 함수 밖): 변수로 이름을 조립(`${X}entials.json`)·`grep … | xargs rm`·이름 없이 상위 폴더를 통째로 지우는 `find .. -delete` —
   셸 리터럴 방어로는 판정할 수 없다. 파일 도구·MCP는 이 목록과 무관하게 isForbidden(규칙)이 거부한다. */
const SHELL_SEP = /[\s;|&()<>=\x60]+/; // 쉼표는 나누지 않는다 — 중괄호 펼치기(`{a,b}`)의 구분자다
// ANSI-C 따옴표(`$'\x2e'sync…`)는 셸이 실행 전에 글자로 푼다 — 먼저 같은 방식으로 풀고 나서 따옴표를 걷는다(\xHH·\NNN 8진·\uHHHH)
const ansiC = (s) => s.replace(/\$'((?:[^'\\]|\\.)*)'/g, (_, body) => body
  .replace(/\\x([0-9a-fA-F]{1,2})/g, (__, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/\\u([0-9a-fA-F]{1,4})/g, (__, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/\\([0-7]{1,3})/g, (__, o) => String.fromCharCode(parseInt(o, 8))));
const unquote = (s) => ansiC(s).replace(/['"\\]/g, '');
function expandBraces(word, out = [], budget = { n: 0 }) {
  if (budget.n > 128) { out.push(word); return out; } // 상한 — 적대적으로 긴 펼치기의 비용
  const open = word.indexOf('{');
  const close = open < 0 ? -1 : word.indexOf('}', open);
  if (open < 0 || close < 0) { budget.n++; out.push(word); return out; }
  const inner = word.slice(open + 1, close);
  if (!inner.includes(',')) { budget.n++; out.push(word); return out; } // `{}`·`${X}`는 펼치기가 아니다
  for (const alt of inner.split(',')) expandBraces(word.slice(0, open) + alt + word.slice(close + 1), out, budget);
  return out;
}
function globToRe(seg) {
  let re = '';
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') { const j = seg.indexOf(']', i + 2); if (j < 0) { re += '\\['; continue; } let body = seg.slice(i + 1, j).replace(/\\/g, '\\\\'); if (body[0] === '!') body = `^${body.slice(1)}`; re += `[${body}]`; i = j; }
    else re += c.replace(/[.+^$(){}|\]\\]/g, '\\$&');
  }
  try { return new RegExp(`^${re}$`, 'i'); } catch { return /^.*$/; } // 해석할 수 없는 패턴은 아무것과 맞는다고 본다(fail-closed)
}
const GUARDED_DOT = [...BASH_GUARDED.filter((n) => n.startsWith('.')), '.assistant']; // .assistant는 글자 대조에선 경계 규칙(BASH_DOT_DIR_RE)이지만 글롭 대조에는 이름으로 넣는다(`.assist*`)
const GLOB_PROBES = GUARDED_DOT.flatMap((n) => [n, `${n}x`, `${n}-x.json`, `${n}.json`]);
/* 원장 조각(ledger.mjs)의 셸 대조 — 회사 폴더 **직속**의 조각 이름만 막는다(#1149 검수 Important 1: 넓게 막았더니 `ls *.jsonl`·`ls e*`·`cat vault/data/events.2024.jsonl`처럼
   배포본에서 통과하던 명령이 거절됐다). 옛 두 이름(events.jsonl·usage.jsonl)은 종전대로 BASH_GUARDED 부분 문자열 대조가 맡는다.
   플래그와 무관하게 켠다 — 읽기가 플래그와 상관없이 조각을 합치므로 꺼짐에서도 위조 조각이 활동·월 예산에 섞인다.
   ① 글자: 조각 이름 모양(`<events|usage>.<기기>.<YYYY-MM>.jsonl`, 리더가 읽는 모양 그대로 — 대소문자 무시)
   ② 글롭: 글롭 문자 앞부분이 `events.`·`usage.`를 통째로 덮을 때만(`usage.*.jsonl`·`ev?nts.x.jsonl`·`[e]vents.*`). `e*`·`us*`·`*.jsonl`은 보지 않는다.
   단어가 가리키는 폴더가 회사 폴더일 때만 본다: 경로 없는 이름·`./이름`(크루 셸의 기본 위치가 회사 폴더), 절대·`~`·`..` 경로는 실제로 풀어 회사 폴더와 같을 때.
   하위 폴더(`data/…`)·다른 폴더·변수(`$X/…`)는 보지 않는다. 남는 한계(미룸): 변수 조립·`cd` 뒤 상대 경로·`rm *.jsonl`처럼 이름 없는 글롭(배포본부터). */
const SHELL_PIECE_RE = /^(events|usage)\.[a-z0-9-]{1,64}\.\d{4}-\d{2}\.jsonl$/i;
const LEDGER_HEADS = ['events.', 'usage.'];
/** 글롭 조각의 앞부분이 head(`events.` 등)를 통째로 덮는가 — `*` 전까지의 글자·`?`·`[…]`를 한 글자씩 맞춘다. */
function globCoversHead(seg, head) {
  let i = 0, k = 0;
  while (k < head.length) {
    if (i >= seg.length) return false;
    const c = seg[i];
    if (c === '*') return false; // head를 다 덮기 전에 `*` — `e*`·`events*`는 다른 이름과 구별할 수 없어 보지 않는다
    if (c === '?') { i++; k++; continue; }
    if (c === '[') {
      const j = seg.indexOf(']', i + 2);
      if (j < 0) return false;
      const re = globToRe(seg.slice(i, j + 1));
      if (!re.test(head[k])) return false;
      i = j + 1; k++; continue;
    }
    if (fold(c) !== fold(head[k])) return false;
    i++; k++;
  }
  return true;
}
/** 단어 하나가 회사 폴더(ws) 직속의 원장 조각을 가리키는가. P = 경로 규칙(기본 = 이 OS, win32 = Windows 경로 표기). */
function ledgerWordHit(w, ws, P) {
  const name = w.split(/[\\/]/).pop();
  if (!name) return false;
  const dir = w.slice(0, w.length - name.length).replace(/[\\/]+$/, '');
  let atRoot;
  if (!dir || dir === '.') atRoot = true;
  else if (dir.startsWith('$')) atRoot = false;
  else if (dir === '~' || dir.startsWith('~/') || dir.startsWith('~\\')) atRoot = !!homeDir() && fold(P.resolve(homeDir(), dir.slice(2))) === fold(P.resolve(ws));
  else if (P.isAbsolute(dir) || dir.split(/[\\/]/).includes('..')) atRoot = fold(P.resolve(ws, dir)) === fold(P.resolve(ws));
  else atRoot = false; // 하위 폴더 상대 경로 — 회사 폴더 직속일 수 없다
  if (!atRoot) return false;
  return SHELL_PIECE_RE.test(name) || (/[*?[]/.test(name) && LEDGER_HEADS.some((h) => globCoversHead(name, h)));
}
// Windows 경로 표기 — 드라이브 문자(`D:\`·`D:/`)나 역슬래시가 든 단어. unquote는 역슬래시를 셸 이스케이프로 보고 지우므로(`D:\a\co` → `D:aco`)
// 그 단어는 따옴표만 걷고 path.win32로 따로 푼다(Windows CI run 39902105589 — 절대 경로 위조가 통과했다). 맥·리눅스 판정(위 단어들)은 그대로다.
const WIN_PATH_WORD = /^[A-Za-z]:[\\/]|\\/;
/** 셸 명령(또는 컴퓨터 유즈 입력)이 회사 폴더 직속의 원장 조각을 가리키는가. wsRoot = 그 회사 폴더. (export: 회귀 테스트용) */
export function shellLedgerHit(cmd, wsRoot) {
  const ws = resolve(wsRoot);
  const plain = unquote(String(cmd ?? ''));
  const words = plain.split(SHELL_SEP).filter(Boolean).flatMap((w) => expandBraces(w));
  if (words.some((w) => ledgerWordHit(w, ws, { resolve, isAbsolute }))) return true;
  const winWords = ansiC(String(cmd ?? '')).replace(/['"]/g, '').split(SHELL_SEP).filter((w) => WIN_PATH_WORD.test(w)).flatMap((w) => expandBraces(w));
  return winWords.some((w) => ledgerWordHit(w, wsRoot, win32));
}
export function shellNamesGuarded(cmd) {
  const plain = unquote(String(cmd ?? ''));
  const words = plain.split(SHELL_SEP).filter(Boolean).flatMap((w) => expandBraces(w));
  const literalHit = (t) => BASH_GUARDED.some((n) => fold(t).includes(fold(n))) || BASH_DIR_RE.test(` ${t}`) || BASH_DOT_DIR_RE.test(t);
  if (literalHit(plain) || words.some(literalHit)) return true;
  for (const w of words) {
    for (const seg of w.split('/')) {
      if (!seg.startsWith('.') || !/[*?[]/.test(seg)) continue;
      // 글롭 앞 글자가 보호 이름의 앞부분이면 거절 — 접두 등재(`.account-secrets` → `.account-secrets-local.json`)의 뒤를 바꾼
      // `.account-sec*-local.json`은 예시 이름 대조로는 놓친다. 점 하나뿐인 앞부분(`.*.swp`)은 아래 대조만 본다(평범한 정리 명령)
      const lit = seg.slice(0, seg.search(/[*?[]/));
      if (lit.length >= 2 && GUARDED_DOT.some((n) => fold(n).startsWith(fold(lit)))) return true;
      const re = globToRe(seg);
      if (GLOB_PROBES.some((p) => re.test(p))) return true;
    }
  }
  return false;
}

/** p가 금지 구역인가 — 판정 전 자기 워크스페이스 안(inWorkspace)이 먼저 통과됐다는 전제의 2차 검사.
    canonical(실경로) 기준 — 심링크로 금지 구역을 우회하지 못한다.
    mode='write'면 원장(usage/events.jsonl과 그 조각 — isLedgerName)까지 금지에 포함한다 — 읽기는 열려 있다(WS_LEDGER_FILES).
    mode='sweep'(Grep/Glob 재귀 **루트** 판정)은 읽기 금지에 더해 보호 구역의 **조상**까지 금지한다 —
    검색은 루트 아래를 재귀하므로 루트가 조상이기만 해도 하드 구역 내용이 결과로 흘러나온다(아래 주석).
    (export: 회귀 테스트용) */
export function makeIsForbidden(wsRoot, appRoot = APP_ROOT) {
  const wsAbs = resolve(wsRoot);
  // sep 사용 필수 — Windows resolve()는 백슬래시라 '/' 하드코딩이면 경계 비교가 전부 불발돼
  // 보호가 통째로 무력화된다(검수 MED — workspace.mjs paths()의 v0.1.1 실측과 같은 계열).
  // 허용 분기(자기 워크스페이스 안)는 정확 비교, 금지 구역·타사 판정(deny)은 케이스 폴딩 —
  // 대상·부모 모두 미존재면 real이 렉시컬 폴백(입력 케이스 보존)이라, 폴딩 없인 ~/.ARGO/NS/DEEP 같은
  // 케이스 변형으로 하드 차단 안에 새 하위 트리를 만들 수 있었다(분리 검수 격리 재현 2026-07-28).
  // 폴딩은 deny에만 — 허용에 폴딩하면 허용이 넓어진다(원칙은 pathcase.mjs).
  const inside = (p, root) => p === root || p.startsWith(`${root}${sep}`);
  const canon = async (t) => { try { return await realpath(t); } catch { return null; } };
  /* 아직 없는 경로의 canonical — 조상 중 실재하는 가장 가까운 것을 realpath하고 나머지 구간을 다시
     붙인다. 부모 하나만 보면 중간 디렉토리까지 없을 때(agents/sub/x.md, 스캐폴드 전 회사) 정규화가
     통째로 어긋나 경계 비교가 전부 불발된다 — macOS는 /var→/private/var 심링크라 ARGO_ROOT가
     /var/... 이면 실제로 발생한다(테스트 실측: agents/ 미존재 시 카드 쓰기가 통과했다). */
  const canonDeep = async (t, depth = 0) => {
    const direct = await canon(t);
    if (direct) return direct;
    const parent = dirname(t);
    // 상한 — 적대적으로 긴 미존재 경로가 세그먼트마다 realpath를 유발하는 비용을 막는다(200세그먼트
    // ≈ 7ms 실측). 상한에 닿으면 렉시컬로 떨어지는데, 그건 canonical 정규화를 못 했다는 뜻이라
    // 경계 비교가 느슨해질 수 있다 — 실제 경로는 이 깊이에 한참 못 미친다.
    if (parent === t || depth >= 64) return t; // 루트까지 올라갔다 — 더 볼 조상이 없다
    return join(await canonDeep(parent, depth + 1), basename(t));
  };
  // 비교 기준(루트들)도 canonical로 — macOS /var→/private/var 같은 루트 쪽 심링크 때문에
  // 대상만 realpath하면 경계 비교가 전부 어긋난다(테스트 실측). 1회 계산 후 재사용.
  let rootsP = null;
  const roots = () => (rootsP ??= (async () => {
    const ws = (await canon(wsAbs)) ?? wsAbs;
    // 하드 루트는 **렉시컬(raw)·canonical 두 형태를 모두** 비교 목록에 둔다 — 루트 자체에 심링크
    // 조상이 있으면(/var→/private/var, 정션 홈 Windows 설치) canonical만으론 렉시컬 leg(abs 비교)가
    // 무동작해 "안→밖 심링크"가 빠져나간다(분리 검수 LOW 실측: /tmp 경유 입력이 allow — 이번
    // forbidden-zone 심링크 테스트가 tmpdir에서 그대로 재현했다).
    const hardRaw = [resolve(appRoot), ...(homeDir() ? HARD_HOME_PATHS.map((d) => join(homeDir(), d)) : [])];
    const homeRaw = homeDir() ? resolve(homeDir()) : '';
    return {
      ws,
      parent: dirname(ws), // WS_ROOT — 형제 = 다른 회사, 직속 도트파일 = 계정 시크릿·기기 마커
      // 홈 자체(렉시컬·canonical 두 형태) — 홈 직속 자격 파일 변종(basename 접두) 판정의 기준점.
      // hard 목록과 같은 이유로 두 형태를 다 둔다(정션/심링크 홈에서 한쪽 leg가 무동작하는 계열).
      homes: homeRaw ? [...new Set([homeRaw, (await canon(homeRaw)) ?? homeRaw])] : [],
      // 벤더 자격 디렉터리가 하드라인에 함께 든다(2026-07-30). 전권이 기본이 된 뒤로 이 목록이
      // **유일한** 방어선이라, "~/.argo(격리 홈)는 막는데 그 격리 홈이 빌려 쓰는 원본은 열려 있다"는
      // 비대칭을 남길 수 없다. 실측(분리 검수 M1): fs 능력만으로 ~/.codex/auth.json·
      // ~/.gemini/oauth_creds.json·~/.claude/.credentials.json이 전부 allow였다. 사장이 위임한 것은
      // "문서 접근"인데 얻는 것은 "구독 계정 탈취"라 위임 범위가 어긋난다 — Hermes 하드라인과 같은 논리로,
      // 전권은 파일을 맡긴다는 뜻이지 자격을 넘긴다는 뜻이 아니다.
      hard: [...new Set([
        ...hardRaw, // Bash 리터럴 방어와 같은 목록(정합 계약)
        ...(await Promise.all(hardRaw.map(async (r) => (await canon(r)) ?? r))),
      ])],
    };
  })());
  return async function isForbidden(p, mode = 'read') {
    if (typeof p !== 'string' || !p.trim()) return false;
    // 선행 ~ 확장(재검수 HIGH) — 미확장이면 `~/.codex/...`가 워크스페이스 상대경로로 오해석돼
    // (<ws>/~/.codex) 하드라인이 통째로 열린다. Bash는 셸이 확실히 확장하고(cat ~/.codex/auth.json
    // 실유출 재현), MCP/Read도 소비 측 expanduser가 흔해 같은 형태를 같은 판정으로 묶는다.
    // 틸드인데 홈을 모르면(env 부재) 확장 불가 = 판정 불가 → deny(fail-closed). 미확장 통과는
    // `~/.codex/...`가 워크스페이스 상대경로로 오해석돼 하드라인이 통째로 열리는 방향이라 금지.
    const tilde = p === '~' || p.startsWith('~/') || p.startsWith('~\\');
    if (tilde && !homeDir()) return true;
    const pt = p === '~' ? homeDir() : tilde ? join(homeDir(), p.slice(2)) : p;
    const abs = pt.startsWith('/') ? resolve(pt) : resolve(wsAbs, pt);
    // 대상 자신의 경로를 유지한 채 canonical화한다. 이전처럼 미존재 대상을 부모로 통째 대체하면
    // 대상이 워크스페이스 루트 자체로 판정되어 "직속 파일" 검사가 불발된다 — 존재하지 않는
    // .secrets.json 생성이 그렇게 통과했다(2026-07-27 실측: 기존 테스트는 파일을 미리 만들고
    // 검사해 이 경로를 못 봤다).
    const real = await canonDeep(abs);
    const R = await roots();
    // mode='scope'(coversControl) — 재귀 루트가 자기 워크스페이스를 통째로 품는가(= 금고가 결과로 흘러나온다).
    // 위의 틸드 확장·canonDeep을 그대로 타고 deny 쪽이라 폴딩한다 — 글자 비교만 하면 같은 폴더의 대소문자 변형·
    // 틸드·심링크 루트가 빠져나갔다(K68). canonical·렉시컬 양다리(fail-closed)는 아래 hard 판정과 같은 원칙.
    if (mode === 'scope') return insideFold(R.ws, real) || insideFold(wsAbs, abs);
    if (inside(real, R.ws)) {
      if (real === R.ws) return false; // 워크스페이스 루트 자체
      const rel = real.slice(R.ws.length + 1).split(sep); // sep — Windows 백슬래시
      // 직속 도트 항목은 하위까지 전부 금지. 파일만 막으면 도트 "디렉토리" 하위가 빠져나간다 —
      // .gw-queue-*/(게이트웨이 큐)에 항목을 넣으면 드레이너가 그대로 처리한다(전수 수색 2026-07-27).
      // vault/.trash처럼 직속이 아닌 도트 경로는 여기 걸리지 않는다(크루 책상의 정상 데이터, 통과).
      if (rel[0].startsWith('.')) return true;
      const head = normName(rel[0]); // 후행 점·공백·ADS·대소문자 손질 후 비교
      if (WS_CONTROL_DIRS.has(head)) return true; // agents/** — 크루 카드는 하위까지 전부
      if (rel.length !== 1) return false;
      return WS_CONTROL_FILES.has(head) || (mode === 'write' && isLedgerName(head));
    }
    // 하드 구역은 **렉시컬(abs)과 canonical(real) 둘 다** fail-closed로 본다(2026-07-30).
    // canonical만 보면 "보호 구역 안에 있으면서 밖을 가리키는 심링크"를 놓친다 — 실제로 조달이 만드는
    // ~/.argo/codex-home/auth.json → ~/.codex/auth.json 심링크가 그랬다(격리 재현: isForbidden('~/.argo')
    // =true인데 그 하위 심링크만 false). 반대로 렉시컬만 보면 밖에서 안을 가리키는 심링크를 놓친다.
    // deny 판정은 둘 중 하나만 걸려도 막는 게 맞다 — 허용 분기(정확 비교)와 방향이 반대다.
    for (const r of R.hard) if (insideFold(real, r) || insideFold(abs, r)) return true;
    // 홈 직속 자격 파일의 접미 변종(~/.claude.json.backup·~/.mcp.json.bak 등) — 위 hard 목록의
    // insideFold는 정확 일치/하위 접두뿐이라 접미가 붙은 "형제 파일"이 빠진다. basename 접두로 묶되
    // 홈 **직속**(dirname === 홈)만 본다 — 범위·근거는 HARD_HOME_FILE_PREFIXES 주석. real·abs
    // 양다리(fail-closed)와 deny 쪽 케이스 폴딩은 위 hard 판정과 같은 원칙이다.
    const homeVariant = (cand) => R.homes.some((h) => fold(dirname(cand)) === fold(h)) &&
      HARD_HOME_FILE_PREFIXES.some((pre) => fold(basename(cand)).startsWith(fold(pre)));
    if (homeVariant(real) || homeVariant(abs)) return true;
    // 부수 효과(의도): 자기 워크스페이스의 케이스 변형+미존재 경로는 허용 분기(정확 비교)에서 떨어져
    // 여기 걸린다 — fail-safe 과차단. 메시지가 '타사'라 오해 소지 있으나 허용 확대보다 낫다(검수 LOW 수용).
    if (insideFold(real, R.parent)) return true; // WS_ROOT 아래인데 자기 회사 밖 — 타사 데이터·계정 시크릿
    /* 재귀 루트 판정(mode='sweep') — 여기까지의 검사는 전부 "경로 자신이 보호 구역 안인가"다. 검색 도구는
       루트 **아래를 재귀**하므로 루트가 보호 구역의 **조상**이기만 해도 내용이 결과로 흘러나온다.
       실측(#207 분리 검수 HIGH): Grep{path:~/.claude}는 deny인데 Grep{path:~}·{path:/}는 allow —
       묻는 방식에 따라 판정이 갈리고, ~/.claude.json(MCP env 토큰)의 내용이 검색 결과로 유출됐다.
       coversControl(회사 금고)의 "루트가 워크스페이스를 품는가"와 같은 패턴을 하드 구역·WS_ROOT(타사)에
       적용한 것. 홈 전체·디스크 루트 검색이 막히는 과차단은 의도(fail-closed) — 거절 메시지가 좁힌
       경로로 안내한다(denySweep). insideFold를 못 쓰는 이유: 루트가 '/'면 `${root}${sep}` 접두가 '//'라
       비교가 통째로 불발된다(coversControl이 '/'를 놓친 것과 같은 합성) — 후행 구분자를 깎고 비교한다. */
    if (mode === 'sweep') {
      const covers = (a, r) => { const rr = fold(r).replace(/[\\/]+$/, ''); return fold(a) === rr || fold(a).startsWith(`${rr}${sep}`); };
      // 앵커 = 하드 구역(raw·canonical 양형) + WS_ROOT(타사 전체를 품는 부모 — canonical·렉시컬 양형).
      // 홈 자체는 앵커가 아니어도 된다 — 홈 직속 하드 항목(~/.argo·~/.claude.json 등)이 이미 앵커라
      // 홈(또는 그 조상)을 루트로 주면 그 항목들이 covers에 걸린다.
      // APP_ROOT도 앵커로 **유지**한다(후속 검수 MEDIUM-3, A안): 루트가 허용되면 rg가 앱 소스를 직접
      // 걷어 내용이 결과로 나온다 — 게이트는 rg의 내부 순회를 파일별로 거르지 못하므로, 앵커에서 빼면
      // "앱 코드 읽기 차단"이 조상 검색 한 번에 무력화된다. dev·상주 설치에서 레포의 조상 폴더
      // (~/lean-projects 등) 검색이 막히는 과차단은 fail-closed로 수용 — 거절 문구가 좁힌 경로로 안내한다.
      // 한계(정직 표기): ① 허용 루트 **아래**의 심링크가 하드존을 가리키면 여기서는 못 잡는다 — 트리를
      // 걷지 않는 한 정규화 불가. rg는 기본 심링크 미추종·Glob 도구는 follow 미노출이라 실악용은 좁다.
      // ② 셸 대응물이 없다 — `grep -r ~`는 헤더의 "셸 한계" 계약대로 리터럴 방어만 받는다. 즉
      // ~/.claude.json "내용"의 판정이 도구(deny)와 셸(allow)에서 갈린다 — 목록 정합 계약(파일 리터럴
      // 공유)의 위반은 아니지만 취지의 남은 갭이므로 여기 적어 둔다.
      for (const a of [...R.hard, R.parent, dirname(wsAbs)]) if (covers(a, real) || covers(a, abs)) return true;
    }
    return false;
  };
}

/** 손님 턴 거부 문구 — 크루가 막혔을 때 읽는 유일한 설명이다. 규칙으로 쓰고(도구 목록 열거 금지 — FORBIDDEN_MSG와 같은 이유),
    할 수 있는 길(방 대화로 답하기·주인 결재)을 함께 준다. 없어진 도구를 지시하지 않는다. */
const GUEST_MSG = {
  ko: '이 요청은 주인이 아닌 사람이 했다 — 주인의 파일·셸·웹·연결 계정·브라우저는 쓰지 않는다. 방 대화와 조직 문서만으로 답하라. 주인의 컴퓨터나 계정이 필요한 일이면 그렇다고 한 줄로 답하고 주인에게 직접 부탁하라고 안내하라(주인에게 알릴 필요가 있으면 request_approval을 써도 되지만, 네가 대신 해 주겠다고 약속하지 마라).',
  en: "This request came from someone other than the owner — do not use the owner's files, shell, web, connected accounts or browser. Answer from the room conversation and organization docs only. If the work needs the owner's computer or accounts, say so in one line and suggest asking the owner directly (you may use request_approval to notify the owner, but do not promise to do it yourself).",
};
const FORBIDDEN_MSG = {
  // 목록을 열거하지 않고 **규칙**으로 쓴다 — 차단 대상이 늘 때마다 이 문구가 코드와 어긋나고,
  // 크루는 막혔을 때 이 텍스트만 읽으므로 "그 목록엔 없던데"로 재시도하게 된다(분리 검수 MEDIUM).
  // ⚠ 없어진 도구를 지시하지 않는다 — request_capability는 전권 전환으로 제거됐다(분리 검수 2026-07-30:
  // denyHard마다 크루가 이 문구를 읽으므로, 죽은 도구 지시는 "그 도구가 없는데요" 혼란을 양산한다).
  ko: 'Argo 앱 자체(설치 폴더·서버 코드)와 다른 회사의 데이터, 그리고 이 회사의 설정·자격·결재·원장 파일과 에이전트 카드(agents/)·대화 정본(chats/)은 보호 구역이다. 회사 폴더 바로 아래에 있는 설정 파일들과 `.`으로 시작하는 항목이 전부 여기 해당한다 — 읽기도 쓰기도 막히고, 원장(사용액·활동)만 읽기가 열려 있다. 이 설정들은 파일을 고쳐서가 아니라 도구로 바꾼다 — 도구 설치는 request_tool_install(자동 승인·활동 기록), 프로필·영입은 update_profile/hire_crew로 사용자 결재를 올려라. 네 책상(vault/·skills/·산출물)은 그대로 쓸 수 있다. 앱 개선 요청이면 사용자에게 "설정 → 피드백"으로 전달하라고 안내하라.',
  en: 'The Argo app itself (install folder, server code), other companies’ data, and this company’s settings, credential, approval and ledger files plus agent cards (agents/) and chat threads (chats/) are protected. That means every settings file sitting directly in the company folder and anything starting with `.` — blocked for both reading and writing, except the ledgers (usage, activity) which stay readable. These settings change through tools, not file edits: use request_tool_install for tools (auto-approved, logged to Activity), and update_profile / hire_crew for agent changes, which go to the user for approval. Your desk (vault/, skills/, project output) is unaffected. If the user wants app improvements, point them to Settings → Feedback.',
};

/** SDK 도구 호출의 유일한 게이트(전권 모델) — allowedTools에 없는 도구가 여기로 온다.
    전권은 결재·능력 체크가 없다는 뜻이고, **금지 구역은 예외 없이 차단**한다(실사용 신고 2026-07-22
    크리티컬 — "전권"의 의미는 파일을 맡긴다는 것이지 앱·자격·타사 데이터를 넘긴다는 것이 아니다).
    lang = 거절 메시지 언어. workRoots = 사장이 지정한 외부 작업 폴더 — **이 게이트 판정에는 현재
    미사용**(전권이라 안/밖 경계가 없고, 재귀 판정은 "워크스페이스를 품는가" 하나로 족하다). 소비처는
    codex writable_roots·시스템 프롬프트 주입이며, 파라미터는 호출 계약 유지용(재검수 LOW 정직화). */
/** 객체의 모든 문자열 잎(중첩·배열 포함, 깊이 6) — 게이트 리터럴 방어 입력. */
export const stringLeaves = (v, depth = 0, out = []) => {
  if (depth > 6 || v == null) return out;
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringLeaves(x, depth + 1, out);
  else if (typeof v === 'object') for (const x of Object.values(v)) stringLeaves(x, depth + 1, out);
  return out;
};
/** SDK PreToolUse 훅 — **모든** 도구 호출을 같은 게이트에 태운다. SDK는 기본 권한 모드에서 작업 폴더 안의 **읽기 전용 동작**(Read,
    `cat` 같은 읽기 전용 셸)을 canUseTool에 묻지 않고 허용한다 — 실제 SDK 실측(2026-09-18, 0.3.258): 주인 턴의 금지 구역
    `.connector-secrets.json`이 Read·`cat`으로 모델에 전달됐고 게이트는 한 번도 불리지 않았다. 훅은 그 자동 허용보다 먼저 돈다.
    canUseTool과 **같은 게이트 인스턴스**를 받는다(판정이 두 벌 생기지 않게). 거부만 전달하고 허용은 빈 값 — 이후 흐름(자동 허용·
    canUseTool)은 그대로다(게이트의 허용은 입력을 바꾸지 않는다). 게이트가 던지면 거부(fail-closed) — 훅 오류로 도구가 열리지 않게. */
export function gateHooks(gate, lang = 'ko') {
  const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  return { PreToolUse: [{ hooks: [async (input, toolUseID) => {
    try {
      const d = await gate(input?.tool_name, input?.tool_input ?? {}, { toolUseID: toolUseID ?? input?.tool_use_id ?? null });
      return d?.behavior === 'deny' ? deny(d.message) : {};
    } catch { return deny(FORBIDDEN_MSG[lang === 'en' ? 'en' : 'ko']); }
  }] }] };
}

/** 도구 없는 SDK 호출(순수 생성 — oneshot)의 PreToolUse 훅: 전부 거부. allowedTools: []는 도구를 끄지 않는다(자동 허용 목록일 뿐) —
    같은 실측에서 "외부 글 요약" 단발 호출이 회사 폴더의 금지 구역 토큰까지 Read로 읽었다. 신뢰할 수 없는 원문을 다루는 자리라
    원문에 심은 지시가 곧 자격 유출이 된다. */
export const noToolHooks = (lang = 'ko') => ({ PreToolUse: [{ hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
  permissionDecisionReason: lang === 'en' ? 'This is a text-only call — no tools.' : '도구 없는 호출이다 — 도구를 쓰지 않는다.' } })] }] });

export function makePermissionGate(wsId, slug, wsRoot, from = null, lang = 'ko', workRoots = [], opts = {}) {
  const isForbidden = makeIsForbidden(wsRoot);
  const denyHard = () => ({ behavior: 'deny', message: FORBIDDEN_MSG[lang === 'en' ? 'en' : 'ko'] });
  // Bash 보완 방어 — 명령 문자열에 금지 구역 경로가 리터럴로 들어간 순진한 시도를 차단한다.
  // (셸은 변수·상대경로로 우회 가능한 프로세스 단위 도구 — 완전 차단이 아니라 1차 방어 + 프롬프트
  //  지시가 계약. 파일 헤더의 "셸 한계" 참조.) 목록은 하드라인(HARD_HOME_PATHS)과 공유 — 갈라지면
  // 같은 파일의 도구별 판정이 갈린다(분리 검수 2026-07-30 HIGH).
  // 윈도우식 홈 표기(#448 1R H1): Bash 도구가 PowerShell·cmd 표면을 열어 `~\.codex\auth.json`·`$env:USERPROFILE\…`·`%USERPROFILE%\…`가 실행된다 — 게이트는 셸 무관 리터럴이라 형태를 등재한다(전부 셸이 확실히 확장하는 순진한 시도)
  const winHomeForms = (d) => { const b = d.replace(/\//g, '\\'); return [`~\\${b}`, `$HOME/${d}`, `$HOME\\${b}`, `$env:USERPROFILE\\${b}`, `$env:USERPROFILE/${d}`, `%USERPROFILE%\\${b}`, `%USERPROFILE%/${d}`, `$USERPROFILE/${d}`, `$USERPROFILE\\${b}`]; };
  // 홈 절대경로는 HOME·USERPROFILE 둘 다(K68) — homeDir()는 HOME을 먼저 봐서 두 값이 다른 Windows(Git Bash 등)에선 실제 프로필
  // 경로가 빠졌다. 각각 Windows 슬래시 형태(`C:/Users/x/.codex`)도 둔다 — PowerShell·cmd·Git Bash 모두 받아들이는 표기다.
  const homeLits = [...new Set([process.env.HOME, process.env.USERPROFILE].filter(Boolean))];
  const bashHardLiterals = [APP_ROOT, ...HARD_HOME_PATHS.flatMap((d) => [...homeLits.flatMap((h) => { const j = join(h, d); return [j, j.replace(/\\/g, '/')]; }), `~/${d}`, ...winHomeForms(d)])]; // 틸드 형태 포함(재검수 HIGH — 셸이 확장하는 가장 자연스러운 표기)
  const wsAbs = resolve(wsRoot);

  /* 검색 루트가 금고를 품는가 — Grep/Glob은 준 경로 **아래를 재귀**하므로, 경로 자체가 금지가 아니어도
     그 아래 제어 파일이 걸리면 내용이 그대로 흘러나온다. 실측(분리 검수 HIGH): 워크스페이스 루트에
     `rg "token"`을 걸면 connections.json의 봇 토큰이 평문으로 나왔다 — 즉 "제어 파일 읽기 차단"이
     Read 단일 파일에만 성립하고 Grep 한 번에 무력화됐다. 대표 항목을 실제 판정에 태워 확인한다
     (목록이 늘어도 자동으로 따라온다). 원장은 읽기가 허용이므로 프로브에서 뺀다. */
  const coversControl = async (root) => {
    // 판정은 "검색 루트가 워크스페이스를 통째로 품는가" 하나면 족하다 — 금고는 전부 워크스페이스
    // 직속이므로, 재귀가 금고에 닿는 경우는 루트가 워크스페이스 자신이거나 그 조상일 때뿐이다.
    // 조상까지 봐야 하는 이유: 사장이 홈처럼 넓은 폴더를 작업 폴더(workRoots)로 등록하면 워크스페이스가
    // 그 안에 들어와, 직속만 검사하면 조상 경로에서 들어오는 재귀를 통째로 놓친다.
    // 상대경로는 크루의 cwd(=워크스페이스) 기준 — 서버 프로세스의 cwd로 풀면 엉뚱한 곳을 가리킨다.
    // 판정은 isForbidden(mode='scope')에 맡긴다 — 틸드 확장·실경로 정규화·대소문자 폴딩이 금지 구역 판정과
    // 한 벌이어야 같은 폴더를 다른 표기로 줄 때 두 판정이 갈리지 않는다(K68: 글자 비교라 변형 표기가 빠져나갔다).
    return isForbidden(root, 'scope');
  };
  const denyScope = () => ({ behavior: 'deny', message: lang === 'en'
    ? 'Searching the whole company folder is blocked because it would sweep in settings and credential files. Search a specific folder instead — `vault/` for documents and notes, `skills/` for company skills — and say which folder you searched.'
    : '회사 폴더 전체 검색은 설정·자격 파일까지 훑게 되어 막혀 있다. 구체적인 폴더를 지정해 다시 검색하라 — 문서·기록은 `vault/`, 회사 스킬은 `skills/`. 어느 폴더를 뒤졌는지 밝혀라.' });
  // 재귀 검색이 보호 구역(하드 구역·타사)의 조상에서 들어올 때 — denyScope(회사 금고)와 다른 안내가 필요하다:
  // 크루가 원한 것은 보통 문서 검색이지 회사 폴더가 아니라서, "검색을 좁혀라"가 정확한 대안이다.
  // denyScope처럼 목록을 열거하지 않고 규칙 + 대안으로 쓴다(FORBIDDEN_MSG 주석의 원칙).
  const denySweep = () => ({ behavior: 'deny', message: lang === 'en'
    ? 'That search root is too broad — recursing under it would sweep through protected areas (the Argo app itself, credential and settings files in the home folder, other companies’ data), so it is blocked. Search the specific folder you actually need instead — company documents live in `vault/`, company skills in `skills/`, or name a concrete subfolder (e.g. a documents or project subfolder) — and say which folder you searched.'
    : '검색 루트가 너무 넓다 — 그 아래를 재귀하면 보호 구역(Argo 앱 본체, 홈의 자격·설정 파일, 다른 회사 데이터)까지 훑게 되어 막혀 있다. 실제로 필요한 구체적 폴더를 지정해 다시 검색하라 — 회사 문서·기록은 `vault/`, 회사 스킬은 `skills/`, 그 밖에는 문서 폴더나 프로젝트 폴더의 하위 경로. 어느 폴더를 뒤졌는지 밝혀라.' });

  /* 도구 인자에 든 경로가 금지 구역인가 — 분류표에 없는 도구(SDK 신규 도구, 외부 MCP)가 경로를 들고
     와도 금고를 만지지 못하게 하는 마지막 그물이다. 도구 이름 화이트리스트를 늘려 가는 대신 "어떤
     도구든 금지 구역 경로를 인자로 주면 막는다"는 불변식으로 둔다 — 새 도구가 조용히 통과하지 않는다.
     실측(분리 검수 HIGH): `mcp__filesystem__write_file{path: <ws>/capabilities.json}`이 allow였다.
     인자 표면을 넓혔다(2026-07-30) — 예전엔 ① 얕은 Object.values만 보고 ② `sep`이 든 문자열만 검사해서
     `{paths:[<abs>]}`(배열)·`{args:{path:<abs>}}`(중첩)·`{path:"capabilities.json"}`(상대경로)가 전부
     통과했다(격리 실행 재현). 특히 상대경로가 위험하다 — MCP 서버는 cwd=회사 폴더로 스폰되므로
     `capabilities.json` 한 단어가 실제로 금고를 가리키는데, 같은 입력을 Write는 deny하고 MCP는 allow해
     두 경로의 판정이 갈렸다. */
  // 경로형 키 — 구분자 없는 단일 토큰을 경로 후보로 볼지 결정한다(아래). 값 기준(제어 파일명 목록)은
  // "agents"가 일반 단어이자 제어 디렉터리라 어느 쪽으로 정해도 한쪽이 깨졌다(재검수: 오차단을 풀면
  // {path:'agents'} deny가 사라지는 회귀). 키 기준이면 {note:'agents'} allow와 {path:'agents'} deny가
  // 동시에 성립한다. 배열 원소는 배열을 담은 키를 상속한다({paths:[...]}).
  const PATHY_KEY_RE = /path|file|dir|folder|target|dest|src|source|location/i; // 'name'·'url'은 제외 — 크루 이름·웹 주소 등 비경로 값이 흔하다(과차단 방향 회귀 방지)
  // 비용 상한은 **값 개수**로 두고, 넘으면 닫는다(fail-closed). 전엔 깊이 4를 넘으면 "검사 끝 = 허용"이라
  // {a:{b:{c:{d:{e:{path:'capabilities.json'}}}}}} 한 겹으로 금고 차단이 풀렸다(분리 검수 2026-09-22 HIGH, K68 잔여).
  // 깊이 자체로 막으면 노션 블록처럼 원래 깊은 정상 인자가 막히므로 깊이는 넉넉히(64), 훑은 값 2,000개 초과만 거부한다.
  const ARG_NODE_CAP = 2000, ARG_DEPTH_CAP = 64;
  const argPathsForbidden = async (obj, depth = 0, keyHint = '', budget = { n: 0 }) => {
    if (obj == null) return false;
    if (depth > ARG_DEPTH_CAP) return true; // 판정 불가 = 닫는다
    const entries = Array.isArray(obj) ? obj.map((v) => [keyHint, v]) : Object.entries(obj);
    for (const [k, v] of entries) {
      if (++budget.n > ARG_NODE_CAP) return true; // 적대적으로 큰 인자 트리 — 끝까지 못 훑으면 닫는다
      if (v && typeof v === 'object') { // 배열·중첩 객체도 훑는다(아래 주석)
        if (await argPathsForbidden(v, depth + 1, String(k), budget)) return true;
        continue;
      }
      if (typeof v !== 'string' || !v.trim()) continue;
      // 길이·개행 컷 — 경로가 아닌 값(Write의 content 등)에 realpath 재귀를 태우지 않기 위한 비용
      // 방어다. PATH_MAX(4096)를 넘거나 (trim 후에도) 개행이 든 문자열은 도구 인자로서의 경로가
      // 아니다. 앞뒤 개행만 붙은 경로(`"capabilities.json\n"`)는 trim해 검사한다(분리 검수 LOW).
      if (v.length > 4096) continue;
      const vv = v.trim();
      if (vv.includes('\n')) continue;
      // 구분자 없는 단일 토큰 — (a) 키가 경로형이거나 (b) **값 자체가 금고를 특정**(제어·원장 파일명,
      // 도트 접두)할 때만 경로 후보로 본다. 키만 보면 비경로 키({to:'mcp.json'} — mcp__fs__move의
      // {from,to} 시그니처)로 제어 파일 쓰기가 열리고(재검수 3R: MCP 정의 덮어쓰기 = 임의 command),
      // 값만 보면 제어 디렉터리 단어({note:'agents'})가 오차단된다. 합집합이 정답 — 제어 "디렉터리"
      // (agents·chats)만 키 게이트에 남는다(그것이 오차단을 만든 유일한 값이었다).
      // 구분자(또는 ~) 동반 값은 키와 무관하게 전체 판정을 탄다.
      if (!vv.includes('/') && !vv.includes('\\') && !vv.startsWith('~')) {
        const n = normName(vv);
        const valueHit = n.startsWith('.') || WS_CONTROL_FILES.has(n) || isLedgerName(n);
        if (!valueHit && !PATHY_KEY_RE.test(String(k))) continue;
      }
      if (await isForbidden(vv, 'write')) return true; // 인자는 쓰기일 수 있다 — 넓은 쪽으로 판정
    }
    return false;
  };

  // SDK는 한 도구 호출에 이 게이트를 두 번 부른다(PreToolUse 훅 → canUseTool, 같은 인스턴스). 셸 결재를 한 번 쓴 호출 id를 기억해
  // 두 번째 판정이 "승인이 없다"며 새 카드를 만들지 않게 한다(D28 실측: 승인 사용 29ms 뒤 같은 명령의 새 대기 결재).
  const shellGranted = new Set();
  return async function canUseTool(toolName, input, callOpts = {}) {
    const allow = { behavior: 'allow', updatedInput: input };
    const toolUseID = typeof callOpts === 'string' ? callOpts : callOpts?.toolUseID ?? null; // 훅은 둘째 인자로 id, canUseTool은 옵션으로
    if (toolName === 'TodoWrite') return allow; // 경로 인자가 없다
    // 손님 턴(주인이 아닌 사람이 시킨 메신저 턴, chat.mjs isGuestCtx) — **허용 목록**: TodoWrite와 크루 도구(처리기가 스스로 손님을 본다)뿐.
    // 파일 읽기(주인의 볼트 = 개인 기억, 규칙 9)·쓰기·셸·웹·외부 MCP·브라우저·컴퓨터 유즈·하위 에이전트(Task)까지 전부 거부(규칙 7).
    // 거부 목록이 아니라 허용 목록인 이유: SDK가 새 내장 도구를 들여와도 손님 턴에서는 기본 거부로 닫힌다(하위 에이전트 우회 포함).
    if (opts.guest) {
      if (toolName.startsWith('mcp__crew__') || toolName === 'mcp__crew') return allow;
      return { behavior: 'deny', message: GUEST_MSG[lang === 'en' ? 'en' : 'ko'] };
    }
    // 자체 크루 서버(mcp__crew__*)만 무검사 — 서버측 코드라 게이트를 지날 이유가 없다. 그 외 MCP는
    // 사장이 연결한 임의 서버(파일 쓰기 도구 포함)라 경로 인자를 검사한다.
    if (toolName.startsWith('mcp__')) {
      if (toolName.startsWith('mcp__crew__') || toolName === 'mcp__crew') return allow;
      return (await argPathsForbidden(input)) ? denyHard() : allow;
    }
    // 컴퓨터 유즈(computer_*) — 화면·키보드 채널이라 경로 인자가 없고, 하드라인(앱 본체·~/.argo·벤더 자격)을 통째로 우회할 수 있다
    // (분리 검수 CRITICAL-2 실측: computer_type 'cat ~/.argo/.secrets.json'이 allow). 회사가 명시 옵트인(company.json computerUse)
    // 하지 않으면 deny — 도구 자체도 안 실리지만(chat.mjs) 게이트가 이중으로 막는다. 옵트인이어도 입력 텍스트(type·key)에 하드존
    // 리터럴이 있으면 deny(Bash 리터럴 방어와 같은 목록·같은 폴딩). 셸과 같은 한계(간접 우회 가능)라 1차 방어 + 옵트인 계약이다.
    if (toolName.startsWith('computer_')) {
      if (opts.computerUse !== true) return { behavior: 'deny', message: lang === 'en'
        ? 'Computer use is off for this company — turn it on in company settings (computerUse) to allow screen control.'
        : '이 회사는 컴퓨터 유즈가 꺼져 있습니다 — 회사 설정(computerUse)에서 켜야 화면 조작이 허용됩니다.' };
      // 입력의 모든 문자열 잎(중첩 포함)을 훑는다 — 고정 키 목록은 다른 이름(texts·input·label)으로 우회됐다(4R). 분할 입력·조합키 한 글자씩은 못 막는다 —
      // 실효 통제는 옵트인이고 이 줄은 순진한 시도의 1차 방어다(셸 리터럴 방어와 같은 정직 표기).
      const typed = stringLeaves(input).join(' ');
      if (typed.trim() && (bashHardLiterals.some((r) => fold(typed).includes(fold(r))) || BASH_GUARDED.some((n) => fold(typed).includes(fold(n))) || BASH_DIR_RE.test(typed) || BASH_DOT_DIR_RE.test(typed) || shellNamesGuarded(typed) || shellLedgerHit(typed, wsAbs))) return denyHard();
      return allow;
    }

    if (READ_FILE_TOOLS.has(toolName)) {
      // 파일 읽기(Read/Glob/Grep) — 전권이라 안/밖 구분이 없다. 금지 구역만이 경계다.
      const targets = readToolTargets(toolName, input); // Read=file_path, Grep=path, Glob=path+pattern
      // 금지 구역 검사를 안/밖 불문 **먼저** 전부 돌린다. 예전엔 워크스페이스 안 대상을 continue로
      // 건너뛰고 "전부 안쪽일 때"만 따로 검사했는데, 인자 하나가 밖이면 그 블록을 못 타 안쪽 금지
      // 대상이 미검사로 통과했다 — Glob{path: 밖의 임시디렉토리, pattern: <ws>/connections.json}이
      // fs·bypass에서 allow였다(분리 검수 HIGH, 실행 재현 2026-07-27). 인자가 여러 개인 도구는
      // "한 인자의 판정이 다른 인자의 검사를 건너뛰게 하지 않는다"가 계약이다.
      for (const t of targets) if (await isForbidden(t)) return denyHard();
      // 재귀 도구는 검색 **루트**를 따로 본다. path 생략이면 cwd = 워크스페이스 루트다(그래서 아무
      // 인자 없는 Grep이 금고까지 훑었다). pattern은 루트가 아니라 필터라 위 루프가 맡는다.
      if (toolName === 'Grep' || toolName === 'Glob') {
        const root = typeof input?.path === 'string' && input.path.trim() ? input.path.trim() : wsAbs;
        // sweep(하드 구역 조상)을 coversControl보다 먼저 — 홈·디스크 루트처럼 두 판정에 다 걸리는 루트는
        // "회사 폴더" 안내보다 자격·보호 구역 안내(denySweep)가 정확하다. 워크스페이스 루트 자체는
        // sweep에 안 걸리므로(자기 회사 안은 조상이 아니다) path 생략 기본 경로는 기존 denyScope 그대로.
        // '~' 리터럴·'/' 루트가 coversControl을 빠져나가던 갭(틸드 미확장·`${root}${sep}`='//' 합성)도
        // sweep이 막는다 — isForbidden은 틸드를 확장하고 covers는 후행 구분자를 깎는다.
        if (await isForbidden(root, 'sweep')) return denySweep();
        if (await coversControl(root)) return denyScope();
        // Glob은 패턴의 열거 베이스도 루트와 **같은 판정**을 받는다(globEnumBase 주석 — 절대 패턴은
        // path를 무시하고 베이스로 재루팅되므로, 루트만 검사하면 `pattern: <ws>/**`·`~/**`가 denyScope·
        // sweep을 통째로 우회한다). Grep은 해당 없음 — pattern은 정규식, glob 인자는 루트 상대 필터(rg 계약).
        // 상대 베이스는 실제 재루팅이 없지만(벤더는 절대 패턴만 가른다) 유효 루트 기준으로 해석해 같은
        // 판정에 태운다 — 상위탈출(../) 모양을 능력 유무로 가려 주기보다 fail-closed가 이 파일의 방향이다.
        if (toolName === 'Glob') {
          const base = globEnumBase(input?.pattern);
          if (base) {
            const arg = isAbsolute(base) || base.startsWith('~') ? base
              : resolve(isAbsolute(root) ? resolve(root) : resolve(wsAbs, root), base);
            if (await isForbidden(arg, 'sweep')) return denySweep();
            if (await coversControl(arg)) return denyScope();
          }
        }
      }
      return allow; // 전권 — 금지 구역은 위에서 이미 전건 차단됐다
    }
    if (WEB_TOOLS.has(toolName)) return allow; // 전권 — 웹 도구엔 경로 인자가 없다
    if (WRITE_TOOLS.has(toolName)) {
      const target = input.file_path ?? input.notebook_path ?? '';
      if (await isForbidden(target, 'write')) return denyHard(); // 금지 구역 — 제어 파일·원장·도트파일 포함
      return allow; // 전권 — 금지 구역(위 한 줄)만이 경계다
    }
    if (toolName === 'Bash') {
      const cmd = String(input?.command ?? '');
      if (bashHardLiterals.some((r) => fold(cmd).includes(fold(r)))) return denyHard(); // 리터럴 경로 1차 방어(케이스 폴딩) — 하드라인 목록과 공유(정합 계약)
      // 회사 금고도 같은 수준의 1차 방어를 받는다. 셸은 변수·상대경로로 우회 가능하지만, 그 논리라면
      // 위 줄도 없어야 한다 — 같은 자리에 같은 방어를 두는 것이 일관적이다(분리 검수 MEDIUM).
      // 이게 없으면 shell 능력이 켜진 SDK 크루가 `echo '{"bypass":true}' > capabilities.json` 한 줄로
      // 게이트를 우회한다(실측). 오탐(그 이름을 언급한 정당한 명령 거절)은 fail-closed로 수용한다.
      // 폴딩은 위 줄과 동일 기준(대소문자 무시 FS에서 CAPABILITIES.JSON 우회 차단 — #145 계열).
      if (BASH_GUARDED.some((n) => fold(cmd).includes(fold(n))) || BASH_DIR_RE.test(cmd) || BASH_DOT_DIR_RE.test(cmd) || shellNamesGuarded(cmd) || shellLedgerHit(cmd, wsAbs)) return denyHard(); // 셸 확장(글롭·중괄호·따옴표 분할)으로 숨긴 이름까지
      // 이 컴퓨터의 Argo API(루프백)를 부르는 명령 — 결재 자가 승인·루틴 삭제·주인 직접 턴 열기의 통로였다(PR #916 분리 검수 재현).
      // 모든 턴(주인 턴 포함)에서 거절한다. 주 방어는 서버의 연결 상대 판정(src/agent-peer.mjs) — 이 줄은 이유를 알려 주는 앞단이다.
      if (await shellCallsArgoApi(cmd)) return { behavior: 'deny', message: ARGO_API_SHELL_MSG[lang === 'en' ? 'en' : 'ko'] };
      // 메신저 문맥 턴(주인 턴 포함)의 고위험 셸 명령은 결재를 거친다(D28) — 모델이 request_approval을 부르지 않아도 코드가 카드를 만든다.
      // 승인된 같은 명령(이 크루·이 채널)은 한 번 허용한다. 대기 중이면 새 카드를 만들지 않고 그 결재를 가리킨다.
      if (opts.msgr) {
        const hit = classifyShell(cmd, lang);
        if (hit) {
          const shell = normalizeShell(cmd); const channelId = opts.msgr.channelId ?? null;
          if (toolUseID && shellGranted.has(toolUseID)) { shellGranted.delete(toolUseID); return allow; } // 같은 호출의 두 번째 판정
          if (await consumeShellApproval(wsId, { slug, shell, channelId, work: opts.msgr.link?.work ?? null })) { if (toolUseID) shellGranted.add(toolUseID); return allow; }
          const pending = (await loadApprovals(wsId)).find((a) => a.status === 'pending' && a.slug === slug && a.payload?.shell === shell && (a.msgr?.channelId ?? null) === channelId
            && (!opts.msgr.link || a.scope?.work === opts.msgr.link.work)); // v2 일: 같은 일의 결재만 가리킨다(다른 일·데스크톱 결재는 그 일의 카드가 아니다)
          const item = pending ?? await addApproval(wsId, { slug, ...(from ? { from } : {}),
            action: lang === 'en' ? `Run shell command (${hit.label}): ${shell.slice(0, 200)}` : `셸 명령 실행(${hit.label}): ${shell.slice(0, 200)}`,
            reason: lang === 'en' ? `High-risk command by code rule "${hit.id}" — needs approval before running` : `코드 규칙 "${hit.id}"로 판정한 고위험 명령 — 실행 전 결재가 필요하다`,
            payload: { shell, rule: hit.id }, ...(opts.msgr.channelId ? { msgr: opts.msgr } : {}), ...(opts.msgr.link ? { scope: opts.msgr.link } : {}) }); // v2 일: 범위를 단다(연결부가 v2 승인 요청으로 보낸다)
          return { behavior: 'deny', message: lang === 'en'
            ? `This command is high risk (${hit.label}), so it was sent for approval (${item.id}). Do not run it or work around it. Tell the user you filed an approval and will run it once approved, then end the turn.`
            : `이 명령은 고위험(${hit.label})이라 결재를 올렸다(${item.id}). 실행하거나 다른 명령으로 우회하지 마라. "결재를 올렸고 승인되면 실행하겠다"고 알리고 턴을 마쳐라.` };
        }
      }
      return allow; // 전권 — 리터럴 방어(위 두 줄)가 셸의 하드라인이다
    }
    // 그 외 도구 — 능력 분류 밖(SDK 내장 Task 등). 능력 판정은 여전히 허용 쪽이다(이전 모델도 결재만
    // 걸고 결국 허용했으므로 동작 등가). 다만 **금고는 예외 없다** — 분류표에 없는 도구가 경로를 들고
    // 와도 여기서 막는다. SDK가 파일 쓰기 도구를 새로 노출하면 위 분류에 추가하는 것이 정식 대응이지만,
    // 추가하기 전까지 조용히 통과하던 창을 이 한 줄이 닫는다(분리 검수 HIGH·MEDIUM 공통 지적).
    return (await argPathsForbidden(input)) ? denyHard() : allow;
  };
}
